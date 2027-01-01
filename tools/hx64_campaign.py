#!/usr/bin/env python3
"""HX64 : campagne debit/tokens Qwen4 + profilage de la verification HTP.

Sous-commandes :
  profile  : un prompt, 128 jetons, profiler natif officiel active
             (LLAMA_MOE_DECODE_SPLIT_PROFILE=1 + LLAMA_MOE_LOG_EVERY_STEP=1 +
             LLAMA_Q4_IO_TIMING=1), decompte par etape verifiee (tok=2..4),
             resume decode-split, attente UFS exposee, tokens.
  campaign : matrice n_max x p_min a W=76 constant (budget 10000 Mo),
             10 prompts differents x N repetitions, 128 jetons, temperature 0,
             checkpoint JSON apres chaque requete, empreinte des tokens pour
             verifier l'identite entre configs/repetitions.

Exemples :
  python tools/hx64_campaign.py profile --n-max 3 --p-min 0.70 --prompt-index 0
  python tools/hx64_campaign.py campaign --out E:/temp/opencode/hx64_campaign.json --reps 6
  python tools/hx64_campaign.py campaign --out ... --reps 6 --nmax 3 --pmin 0.60,0.65,0.70,0.75,0.80

Le profiler est OFF pendant campaign (retire debug_env.properties au besoin).
"""
import argparse
import base64
import hashlib
import json
import os
import re
import statistics
import subprocess
import sys
import time
import urllib.request

ADB = r"C:\Android\adb.exe"
SERIAL = "3B15BK0067A00000"
PKG = "com.hexora.harness"
FILES = f"/data/user/0/{PKG}/files"
MODELS = FILES + "/models/qwen4-35b-a3b-q40/models"
CFG = MODELS + "/runtime.json"
LOG = MODELS + "/runtime.log"
KEYFILE = FILES + "/backend/qwen_api.key"
DEBUG_ENV = FILES + "/debug_env.properties"
BASE = "http://127.0.0.1:18080"
BRIDGE = "http://127.0.0.1:8790"
TOKEN_PREFS = f"/data/user/0/{PKG}/shared_prefs/hexora_auth.xml"
MODEL = "qwen4-les-hexagon.gguf"

# 10 prompts varies (meme base que cache_oracle, francais/anglais/code/maths).
PROMPTS = [
    "Compte de 1 a 20 en francais, separes par des virgules.",
    "Explique le cycle de l'eau en cinq phrases détaillées.",
    "Écris une fonction Python de tri par insertion et explique son coût.",
    "Raconte en cent mots une expédition au pôle Sud.",
    "Compare en détail une étoile et une planète.",
    "Décris les étapes de fabrication du pain au levain.",
    "Donne vingt villes européennes avec leur pays.",
    "Démontre pas à pas pourquoi la somme des entiers de 1 à n vaut n(n+1)/2.",
    "Imagine un dialogue de dix répliques entre deux astronautes.",
    "Describe in English the four seasons in one hundred words.",
]

PROFILE_ENV = (
    "LLAMA_MOE_DECODE_SPLIT_PROFILE=1\n"
    "LLAMA_MOE_LOG_EVERY_STEP=1\n"
    "LLAMA_Q4_IO_TIMING=1\n"
)


def adb(args, timeout=60):
    r = subprocess.run([ADB, "-s", SERIAL] + args, capture_output=True, text=True,
                       timeout=timeout, errors="replace")
    return (r.stdout + r.stderr).strip()


def su(cmd, timeout=60):
    return adb(["shell", f"su -c '{cmd}'"], timeout=timeout)


def write_file(path, content, append_newline=False):
    data = content.encode() + (b"\n" if append_newline else b"")
    b64 = base64.b64encode(data).decode()
    su(f"echo {b64} | base64 -d > {path}")


def set_runtime(n_max, p_min):
    write_file(CFG, json.dumps({"draft_n_max": int(n_max), "draft_p_min": float(p_min)},
                               separators=(",", ":")))


def wait_health(limit=150):
    t0 = time.time()
    while time.time() - t0 < limit:
        try:
            with urllib.request.urlopen(BASE + "/health", timeout=2) as f:
                if f.status == 200:
                    return True, round(time.time() - t0, 1)
        except Exception:
            pass
        time.sleep(1)
    return False, "timeout"


def restart_app():
    adb(["shell", "am", "force-stop", PKG])
    time.sleep(1)
    adb(["shell", "am", "start", "-n", PKG + "/.MainActivity"])
    adb(["forward", "tcp:18080", "tcp:8080"])
    adb(["forward", "tcp:8790", "tcp:8790"])
    return wait_health()


def api_key():
    return su(f"cat {KEYFILE}").splitlines()[-1].strip()


def bridge_token():
    txt = su(f"cat {TOKEN_PREFS}")
    m = re.search(r'name="device_token">([0-9a-f]+)<', txt)
    return m.group(1) if m else ""


def chat(key, prompt, max_tokens=128, temperature=0.0):
    body = {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens, "temperature": temperature, "stream": False}
    req = urllib.request.Request(BASE + "/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json",
                                          "Authorization": "Bearer " + key}, method="POST")
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=300) as f:
        d = json.loads(f.read().decode("utf-8", "replace"))
    content = (d.get("choices", [{}])[0].get("message", {}) or {}).get("content", "")
    return {"wall_s": round(time.time() - t0, 3), "timings": d.get("timings", {}),
            "usage": d.get("usage", {}), "content": content,
            "content_sha256": hashlib.sha256(content.encode()).hexdigest()[:16],
            "content_chars": len(content)}


def startup_config():
    log = su(f"cat {LOG}")
    out = {}
    for line in log.splitlines()[:20]:
        if "n_max=" in line and "draft_dflash" in line:
            out["spec"] = line.strip()
        if "io-adaptive spec enabled" in line:
            out["io_adaptive"] = line.strip()
    return out


def enable_profile_env():
    b = su(f"base64 {DEBUG_ENV} 2>/dev/null")
    backup = b.strip() if b and "No such file" not in b and "base64:" not in b else None
    write_file(DEBUG_ENV, PROFILE_ENV)
    return backup


def restore_profile_env(backup):
    if backup:
        b64 = backup.strip()
        su(f"echo {b64} | base64 -d > {DEBUG_ENV}")
    else:
        su(f"rm -f {DEBUG_ENV}")


def stop_engine():
    tok = bridge_token()
    req = urllib.request.Request(BRIDGE + "/qwen/stop", data=json.dumps({"wait_ms": 15000}).encode(),
                                 headers={"X-Hexora-Token": tok, "Content-Type": "application/json"},
                                 method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as f:
            return f.read().decode("utf-8", "replace")[:200]
    except Exception as e:
        return f"ERR {e}"


def parse_profile_logcat(text):
    steps = []
    summary = None
    prof = None
    for line in text.splitlines():
        if "[moe-ssd]" not in line:
            continue
        body = line.split("[moe-ssd] ", 1)[1]
        if "decode-split-summary" in body:
            summary = body
        elif "decode-split-profile" in body:
            prof = body
        elif "q4io-round" in body:
            pass
        else:
            m = re.match(r"(prefill|decode) #(\d+) tok=(\d+).*", body)
            if not m:
                continue
            tok = int(m.group(3))
            # n_tokens <= 1 est classe "decode" ; les lots de verification
            # speculative (1 + k lignes) sont classes "prefill" avec tok=2..8.
            if m.group(1) != "prefill" or tok <= 1:
                continue
            def get(name):
                mm = re.search(r"\b" + name + r"=(-?[0-9.]+)", body)
                return float(mm.group(1)) if mm else 0.0
            steps.append({k: get(k) for k in (
                "tok", "interval_ms", "miss", "hit", "bytes", "pread_wall", "pread_sum",
                "install", "readids", "writeids", "pmgmt", "pmgmt_other", "unique/l",
                "pfread", "pfpub", "pfhit", "pfpredict", "usedpf", "pfcached")})
    return steps, summary, prof


def summarize_profile(steps, summary, prof, timings):
    agg = {}
    if steps:
        for k in ("interval_ms", "miss", "hit", "bytes", "pread_wall", "pread_sum", "install", "pmgmt"):
            vals = [s[k] for s in steps]
            agg[k] = {"sum": round(sum(vals), 1), "median": round(statistics.median(vals), 2)}
        from collections import Counter
        agg["steps"] = len(steps)
        agg["tok_hist"] = dict(Counter(int(s["tok"]) for s in steps))
        agg["ms_per_step_median"] = round(statistics.median(s["interval_ms"] for s in steps), 1)
        # ajustement lineaire interval_ms ~ c0 + c1*tok + c2*miss
        try:
            X = [[1.0, s["tok"], s["miss"]] for s in steps]
            Y = [s["interval_ms"] for s in steps]
            n = 3
            A = [[sum(X[i][a] * X[i][b] for i in range(len(X))) for b in range(n)] for a in range(n)]
            B = [sum(X[i][a] * Y[i] for i in range(len(X))) for a in range(n)]
            M = [A[i] + [B[i]] for i in range(n)]
            for i in range(n):
                p = max(range(i, n), key=lambda r: abs(M[r][i]))
                M[i], M[p] = M[p], M[i]
                for r in range(i + 1, n):
                    f = M[r][i] / M[i][i]
                    for c in range(i, n + 1):
                        M[r][c] -= f * M[i][c]
            co = [0.0] * n
            for i in reversed(range(n)):
                co[i] = (M[i][n] - sum(M[i][c] * co[c] for c in range(i + 1, n))) / M[i][i]
            agg["fit_ms"] = {"const": round(co[0], 2), "per_tok": round(co[1], 2),
                             "per_miss": round(co[2], 2)}
        except Exception:
            pass
    out = {"timings": {k: timings.get(k) for k in (
        "prompt_n", "prompt_ms", "prompt_per_second", "predicted_n", "predicted_ms",
        "predicted_per_second", "draft_n", "draft_n_accepted")},
        "steps": agg, "decode_split_summary": summary, "decode_split_profile": prof}
    if summary:
        mm = re.search(r"io=([0-9.]+)ms wait_b=([0-9.]+)ms hidden=([0-9.]+)ms", summary)
        if mm and timings.get("predicted_ms"):
            out["share_of_predicted"] = {
                "io_pct": round(100 * float(mm.group(1)) / timings["predicted_ms"], 1),
                "wait_b_pct": round(100 * float(mm.group(2)) / timings["predicted_ms"], 1),
                "hidden_pct": round(100 * float(mm.group(3)) / timings["predicted_ms"], 1)}
    return out


def cmd_profile(args):
    prompt = PROMPTS[args.prompt_index % len(PROMPTS)]
    set_runtime(args.n_max, args.p_min)
    backup = enable_profile_env()
    try:
        ok, info = restart_app()
        print("ready", ok, info)
        if not ok:
            return 1
        print("startup", json.dumps(startup_config(), ensure_ascii=False))
        adb(["shell", "logcat", "-c"])
        key = api_key()
        chat(key, "Reply with OK", 1)
        adb(["shell", "logcat", "-c"])
        res = chat(key, prompt, args.max_tokens)
        time.sleep(0.5)
        logcat = subprocess.run([ADB, "-s", SERIAL, "logcat", "-d"], capture_output=True,
                                text=True, timeout=60, errors="replace").stdout
        stop_res = stop_engine()
        time.sleep(1)
        logcat2 = subprocess.run([ADB, "-s", SERIAL, "logcat", "-d"], capture_output=True,
                                 text=True, timeout=60, errors="replace").stdout
        steps, summary, prof = parse_profile_logcat(logcat2 if "decode-split-summary" in logcat2 else logcat)
        report = {"config": {"n_max": args.n_max, "p_min": args.p_min},
                  "prompt_index": args.prompt_index, "prompt": prompt,
                  "response": {k: res[k] for k in ("wall_s", "content_sha256", "content_chars")},
                  "stop": stop_res,
                  "profile": summarize_profile(steps, summary, prof, res["timings"])}
        text = json.dumps(report, ensure_ascii=False, indent=1)
        print(text)
        if args.out:
            open(args.out, "w", encoding="utf-8").write(text)
    finally:
        restore_profile_env(backup)
        # laisse l'app pleinement operationnelle et sans profiler
        restart_app()
    return 0


def cmd_campaign(args):
    out = args.out
    results = {"meta": {"n_max_list": args.nmax, "p_min_list": args.pmin, "reps": args.reps,
                        "prompts": len(PROMPTS), "max_tokens": args.max_tokens,
                        "budget_mb": 10000, "context": 16384},
               "requests": []}
    if os.path.exists(out):
        try:
            results = json.load(open(out, encoding="utf-8"))
        except Exception:
            pass
    done = {(r["n_max"], r["p_min"], r["prompt_index"], r["rep"]) for r in results.get("requests", [])}
    # s'assure qu'aucun debug_env ne fausse la mesure de debit
    su(f"rm -f {DEBUG_ENV}")
    configs = [(n, p) for n in args.nmax for p in args.pmin]
    print(f"{len(configs)} configs x {len(PROMPTS)} prompts x {args.reps} reps", flush=True)
    for n, p in configs:
        pending = [(i, r) for i in range(len(PROMPTS)) for r in range(args.reps)
                   if (n, p, i, r) not in done]
        if not pending:
            continue
        set_runtime(n, p)
        ok, info = restart_app()
        if not ok:
            print("ECHEC demarrage", n, p, info, flush=True)
            continue
        startup = startup_config()
        print(f"[{n}/{p}] ready={info} {startup}", flush=True)
        key = api_key()
        chat(key, "Reply with OK", 1)  # warmup hors mesure
        for (i, r) in pending:
            try:
                res = chat(key, PROMPTS[i], args.max_tokens)
            except Exception as e:
                print("ERR requete", n, p, i, r, e, flush=True)
                continue
            tm = res["timings"]
            steps = None
            if tm.get("draft_n_accepted") is not None and tm.get("predicted_n"):
                steps = tm["predicted_n"] - tm.get("draft_n_accepted", 0)
            rec = {"n_max": n, "p_min": p, "prompt_index": i, "rep": r,
                   "time": time.strftime("%Y-%m-%d %H:%M:%S"),
                   "content": res["content"], "content_sha256": res["content_sha256"],
                   "timings": tm, "wall_s": res["wall_s"],
                   "validated_tps": tm.get("predicted_per_second"),
                   "step_ms": round(tm["predicted_ms"] / steps, 1) if steps else None,
                   "accepted_per_step": round(tm["draft_n_accepted"] / steps, 2) if steps else None,
                   "accepted_ratio": round(tm["draft_n_accepted"] / tm["draft_n"], 4) if tm.get("draft_n") else None}
            results["requests"].append(rec)
            results["startup_" + f"{n}_{p}"] = startup
            tmp = out + ".tmp"
            json.dump(results, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
            os.replace(tmp, out)
            print(f"[{n}/{p}] p{i} r{r} {rec['validated_tps']:.2f} tok/s "
                  f"step={rec['step_ms']}ms acc={rec['accepted_per_step']}/step", flush=True)


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("profile")
    p.add_argument("--n-max", type=int, default=3)
    p.add_argument("--p-min", type=float, default=0.70)
    p.add_argument("--prompt-index", type=int, default=0)
    p.add_argument("--max-tokens", type=int, default=128)
    p.add_argument("--out", default="")
    p.set_defaults(fn=cmd_profile)
    c = sub.add_parser("campaign")
    c.add_argument("--out", default=r"E:\temp\opencode\hx64_campaign.json")
    c.add_argument("--nmax", default="2,3,4,5")
    c.add_argument("--pmin", default="0.60,0.65,0.70,0.75,0.80")
    c.add_argument("--reps", type=int, default=6)
    c.add_argument("--max-tokens", type=int, default=128)
    c.set_defaults(fn=cmd_campaign)
    args = ap.parse_args()
    if args.cmd == "campaign":
        args.nmax = [int(x) for x in args.nmax.split(",")]
        args.pmin = [float(x) for x in args.pmin.split(",")]
    sys.exit(args.fn(args) or 0)


if __name__ == "__main__":
    main()
