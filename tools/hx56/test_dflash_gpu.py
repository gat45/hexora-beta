"""Smoke A/B DFlash2 HTP vs GPUOpenCL pour le build fork HX56.

Prerequis : APK experimental HX56 installe sur l'appareil (libs fork + libggml-opencl,
sans libOpenCL embarquee), runtime.json avec draft_n_max=3 et draft_p_min=0.70.
Le script bascule uniquement HEXORA_HX56_GPU_DRAFT dans debug_env.properties,
redemarre l'application, lance les memes prompts dans les deux modes, compare les
tokens et les timings, puis restaure le fichier d'environnement d'origine.

Exemple :
  python -B -X utf8 tools/hx56/test_dflash_gpu.py \\
      --adb C:\\Android\\adb.exe --serial 3B15BK0067A00000 \\
      --out E:\\temp\\opencode\\hx56-smoke
"""

import argparse
import base64
import hashlib
import json
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PKG = "com.hexora.harness"
ACTIVITY = ".MainActivity"
MODEL = "qwen4-les-hexagon.gguf"

PROMPTS = [
    ("numbers", "Écris les nombres de 1 à 30 séparés par des espaces, sans autre texte."),
    ("sky", "Explique en trois phrases pourquoi le ciel est bleu."),
    ("calc", "Calcule 17 × 23 puis ajoute 19. Réponds avec le détail du calcul."),
]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--adb", default=r"C:\Android\adb.exe")
    ap.add_argument("--serial", default="3B15BK0067A00000")
    ap.add_argument("--port", type=int, default=18080, help="port hote forwarde vers 8080")
    ap.add_argument("--out", type=Path, required=True, help="dossier de sortie neuf")
    ap.add_argument("--reps", type=int, default=2)
    ap.add_argument("--max-tokens", type=int, default=96)
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--modes", default="gpu,htp", help="gpu,htp ou gpu,htp")
    ap.add_argument("--keep-mode", action="store_true",
                    help="ne pas restaurer debug_env.properties ni redemarrer a la fin")
    ap.add_argument("--wait-seconds", type=int, default=120)
    args = ap.parse_args()

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    if not modes or any(m not in ("gpu", "htp") for m in modes):
        ap.error("--modes attend gpu, htp ou gpu,htp")
    if args.reps < 1 or args.max_tokens < 1:
        ap.error("--reps et --max-tokens doivent etre >= 1")
    if args.out.exists():
        ap.error(f"dossier de sortie deja present : {args.out}")
    args.out.mkdir(parents=True)

    adb_base = [args.adb, "-s", args.serial]

    def run(cmd, timeout=60, **kw):
        return subprocess.run(cmd, capture_output=True, text=True, errors="replace",
                              timeout=timeout, **kw)

    def adb(*shell_args, timeout=60, **kw):
        return run(adb_base + list(shell_args), timeout=timeout, **kw)

    def sh(command, timeout=60):
        return adb("shell", command, timeout=timeout)

    def get_health():
        try:
            with urllib.request.urlopen(
                    f"http://127.0.0.1:{args.port}/health", timeout=2) as response:
                return response.read().decode("utf-8", "replace")
        except Exception as exc:  # noqa: BLE001 - sonde de sante
            return f"ERR {exc!r}"

    def read_env():
        existed = sh(f"run-as {PKG} sh -c 'test -f files/debug_env.properties && echo 1 || echo 0'"
                     ).stdout.strip() == "1"
        text = ""
        if existed:
            result = sh(f"run-as {PKG} sh -c 'cat files/debug_env.properties 2>/dev/null'")
            text = result.stdout.replace("\r\n", "\n")
        return existed, text

    def write_env(text):
        encoded = base64.b64encode(text.encode("utf-8")).decode("ascii")
        command = (f"run-as {PKG} sh -c 'printf %s {encoded} | "
                   f"base64 -d > files/debug_env.properties'")
        result = sh(command)
        if result.returncode != 0:
            raise RuntimeError(f"ecriture debug_env impossible : {result.stdout} {result.stderr}")

    def remove_env():
        sh(f"run-as {PKG} rm -f files/debug_env.properties")

    def env_for_mode(original, mode):
        lines = [line for line in original.splitlines()
                 if not line.startswith("HEXORA_HX56_GPU_DRAFT=")]
        if mode == "gpu":
            lines.append("HEXORA_HX56_GPU_DRAFT=1")
        return "\n".join(lines) + ("\n" if lines else "")

    def restart_and_wait(timeout):
        adb("logcat", "-c", timeout=30)
        adb("shell", f"am force-stop {PKG}", timeout=30)
        time.sleep(2)
        adb("shell", "input keyevent KEYCODE_HOME", timeout=30)
        adb("shell", f"am start -W -n {PKG}/{ACTIVITY}", timeout=60)
        for _ in range(timeout):
            time.sleep(1)
            state = get_health()
            if '"ok"' in state or '"status":"ok"' in state:
                return state
        raise RuntimeError(f"moteur non sain apres {timeout}s : {get_health()}")

    def read_key():
        result = sh(f"run-as {PKG} cat files/backend/qwen_api.key")
        key = result.stdout.strip()
        if not key:
            raise RuntimeError("cle API Qwen absente")
        return key

    def request_json(path, payload=None, timeout=180):
        headers = {"Content-Type": "application/json"}
        if KEY[0]:
            headers["Authorization"] = f"Bearer {KEY[0]}"
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(f"http://127.0.0.1:{args.port}{path}", data=body,
                                     headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8", "replace"))

    KEY = [None]
    original_exists, original_env = read_env()
    runtime_path = sh(f"run-as {PKG} sh -c 'find files -name runtime.json 2>/dev/null | head -1'"
                      ).stdout.strip()
    runtime_text = (sh(f"run-as {PKG} cat {runtime_path}").stdout.strip()
                    if runtime_path else "")
    print(f"debug_env initial : {original_env!r}", flush=True)
    print(f"runtime.json      : {runtime_text or '(absent)'}", flush=True)

    all_rows = []
    evidence = {}
    warmups = {}
    restored = False
    try:
        forward = adb("forward", f"tcp:{args.port}", "tcp:8080", timeout=30)
        if forward.returncode != 0:
            raise RuntimeError(f"adb forward impossible : {forward.stdout} {forward.stderr}")

        for mode in modes:
            print(f"=== mode {mode}", flush=True)
            write_env(env_for_mode(original_env, mode))
            restart_and_wait(args.wait_seconds)
            KEY[0] = read_key()
            warm = request_json("/v1/chat/completions", {
                "model": MODEL,
                "messages": [{"role": "user", "content": "2+2=? Réponds uniquement par le résultat."}],
                "max_tokens": 32,
                "temperature": args.temperature,
            }, timeout=180)
            warmups[mode] = {
                "content": warm["choices"][0]["message"]["content"],
                "tok_s": warm.get("timings", {}).get("predicted_per_second"),
            }
            print("warmup", warmups[mode], flush=True)

            for rep in range(args.reps):
                for index, (name, prompt) in enumerate(PROMPTS):
                    started = time.time()
                    response = request_json("/v1/chat/completions", {
                        "model": MODEL,
                        "messages": [{"role": "user", "content": prompt}],
                        "max_tokens": args.max_tokens,
                        "temperature": args.temperature,
                    }, timeout=300)
                    wall = time.time() - started
                    content = response["choices"][0]["message"]["content"]
                    timings = response.get("timings", {})
                    usage = response.get("usage", {})
                    row = {
                        "mode": mode,
                        "rep": rep,
                        "prompt": name,
                        "prompt_index": index,
                        "content": content,
                        "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
                        "wall_s": round(wall, 3),
                        "prompt_tokens": usage.get("prompt_tokens"),
                        "completion_tokens": usage.get("completion_tokens"),
                        "prompt_ms": timings.get("prompt_ms"),
                        "predicted_ms": timings.get("predicted_ms"),
                        "tok_s": timings.get("predicted_per_second"),
                        "draft_n": timings.get("draft_n"),
                        "draft_n_accepted": timings.get("draft_n_accepted"),
                        "draft_steps": timings.get("draft_steps"),
                        "draft_full_steps": timings.get("draft_full_steps"),
                        "draft_partial_steps": timings.get("draft_partial_steps"),
                        "draft_zero_steps": timings.get("draft_zero_steps"),
                        "draft_verify_rows": timings.get("draft_verify_rows"),
                        "draft_step_ms_avg": timings.get("draft_step_ms_avg"),
                    }
                    all_rows.append(row)
                    print(f"{mode} rep{rep} {name}: n={row['completion_tokens']} "
                          f"tok/s={row['tok_s']:.2f} draft={row['draft_n_accepted']}/{row['draft_n']} "
                          f"steps={row['draft_steps']} sha={row['sha256']}", flush=True)

            log = adb("logcat", "-d", "-s", "minicpm-v:*", timeout=60).stdout
            log_path = args.out / f"logcat-{mode}.txt"
            log_path.write_text(log, encoding="utf-8")
            evidence[mode] = {
                "hx56_requested": "HX56 requested draft=GPUOpenCL target=HTP0" in log,
                "opencl_model_buffer": "OpenCL model buffer size" in log,
                "htp_model_buffer": "HTP0 model buffer size" in log,
                "opencl_device": "using device GPUOpenCL" in log,
                "htp_device": "using device HTP0" in log,
                "wire_abi_8": "host/skel wire ABI negotiated: abi=8" in log,
                "worker_failed": "worker failed" in log or "expert id is out of range" in log,
                "log": str(log_path),
            }
    finally:
        try:
            if not args.keep_mode:
                if original_exists:
                    write_env(original_env)
                else:
                    remove_env()
                forward = adb("forward", f"tcp:{args.port}", "tcp:8080", timeout=30)
                if forward.returncode == 0:
                    try:
                        restart_and_wait(min(args.wait_seconds, 90))
                        restored = True
                    except Exception as exc:  # noqa: BLE001 - restauration best effort
                        print(f"restauration : moteur non relance ({exc})", file=sys.stderr,
                              flush=True)
        except Exception as exc:  # noqa: BLE001
            print(f"restauration impossible : {exc}", file=sys.stderr, flush=True)

    result = {
        "modes": modes,
        "reps": args.reps,
        "max_tokens": args.max_tokens,
        "temperature": args.temperature,
        "runtime_json": runtime_text,
        "original_debug_env": original_env,
        "restored_original_env": restored if not args.keep_mode else None,
        "warmups": warmups,
        "evidence": evidence,
        "rows": all_rows,
    }
    (args.out / "results.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=== synthese", flush=True)
    if len(modes) == 2:
        by_mode = {mode: [row for row in all_rows if row["mode"] == mode] for mode in modes}
        for name, _ in PROMPTS:
            gpu = [row for row in by_mode["gpu"] if row["prompt"] == name]
            htp = [row for row in by_mode["htp"] if row["prompt"] == name]
            if not gpu or not htp:
                continue
            same = len({row["content"] for row in gpu + htp}) == 1
            g_tps = statistics.median(row["tok_s"] for row in gpu)
            h_tps = statistics.median(row["tok_s"] for row in htp)
            print(f"{name}: tokens identiques={same} mediane tok/s "
                  f"gpu={g_tps:.2f} htp={h_tps:.2f} "
                  f"ecart={(g_tps / h_tps - 1) * 100:+.1f}%", flush=True)
    else:
        for mode in modes:
            for name, _ in PROMPTS:
                rows = [row for row in all_rows if row["mode"] == mode and row["prompt"] == name]
                if rows:
                    print(f"{mode} {name}: mediane tok/s="
                          f"{statistics.median(row['tok_s'] for row in rows):.2f}", flush=True)
    print(f"resultats : {args.out / 'results.json'}", flush=True)

    if any(item.get("worker_failed") for item in evidence.values()):
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
