#!/usr/bin/env python3
"""Mesure reproductible du debit Qwen4 128 jetons sur CPH2747 (com.hexora.harness).

Ecrit runtime.json de facon sure (base64, jamais de guillemets casses), relance
l'application, attend /health puis envoie 1 warmup + N mesures via l'API locale
127.0.0.1:8080 (forward adb tcp:18080). Les valeurs de debit viennent des
timings du serveur (predicted_per_second), pas du temps mur.

Presets:
  FORCED3 -> {"draft_n_max":3,"draft_p_min":0.70} (config Hexora actuelle)
  ADAPTIVE -> {} (defauts officiels: adaptatif n_base=5/n_max_cap=6, p_min 0.30/0.25)
  KEEP -> ne touche pas runtime.json
un argument brut JSON est aussi accepte.
"""
import base64
import json
import subprocess
import sys
import time
import urllib.request

ADB = r"C:\Android\adb.exe"
SERIAL = "3B15BK0067A00000"
PKG = "com.hexora.harness"
MODELS = f"/data/user/0/{PKG}/files/models/qwen4-35b-a3b-q40/models"
CFG = MODELS + "/runtime.json"
LOG = MODELS + "/runtime.log"
KEY = f"/data/user/0/{PKG}/files/backend/qwen_api.key"
BASE = "http://127.0.0.1:18080"
PROMPT = "Explain in detail how a CPU executes a program, step by step."

PRESETS = {
    "FORCED3": '{"draft_n_max":3,"draft_p_min":0.70}',
    "ADAPTIVE": "{}",
}


def adb(args, timeout=60):
    r = subprocess.run([ADB, "-s", SERIAL] + args, capture_output=True, text=True,
                       timeout=timeout, errors="replace")
    return (r.stdout + r.stderr).strip()


def su(cmd, timeout=60):
    return adb(["shell", f"su -c '{cmd}'"], timeout=timeout)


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


def chat(key, prompt, max_tokens):
    body = {"model": "qwen4-les-hexagon.gguf",
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens, "temperature": 0.0, "stream": False}
    req = urllib.request.Request(BASE + "/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json",
                                          "Authorization": "Bearer " + key}, method="POST")
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=300) as f:
        return round(time.time() - t0, 2), json.loads(f.read().decode("utf-8", "replace"))


def main():
    label = sys.argv[1] if len(sys.argv) > 1 else "mesure"
    cfg_arg = sys.argv[2] if len(sys.argv) > 2 else "KEEP"
    reps = int(sys.argv[3]) if len(sys.argv) > 3 else 3
    cfg = PRESETS.get(cfg_arg, cfg_arg)
    if cfg != "KEEP":
        b64 = base64.b64encode(cfg.encode()).decode()
        su(f"echo {b64} | base64 -d > {CFG}")
        print("runtime.json =", su(f"cat {CFG}"))
    adb(["shell", "am", "force-stop", PKG])
    time.sleep(1)
    adb(["shell", "am", "start", "-n", PKG + "/.MainActivity"])
    adb(["forward", "tcp:18080", "tcp:8080"])
    ok, info = wait_health()
    print("ready", ok, info)
    if not ok:
        print(su(f"tail -40 {LOG}"))
        return
    log = su(f"cat {LOG}")
    for line in log.splitlines()[:20]:
        if any(k in line for k in ("n_max=", "adaptive spec", "io-adaptive")):
            print("CFG:", line)
    key = su(f"cat {KEY}").splitlines()[-1].strip()
    dt, _ = chat(key, "Reply with OK", 1)
    print("warm_s", dt)
    time.sleep(2)
    rows = []
    for i in range(reps):
        dt, d = chat(key, PROMPT, 128)
        tm = d.get("timings", {})
        row = {"i": i, "wall_s": dt, "predicted_ms": tm.get("predicted_ms"),
               "tok_s": tm.get("predicted_per_second"), "draft_n": tm.get("draft_n"),
               "accepted": tm.get("draft_n_accepted")}
        print(json.dumps(row))
        rows.append(row)
        time.sleep(1)
    log2 = su(f"cat {LOG}")
    for line in log2.splitlines()[-120:]:
        if "io-adaptive plans" in line or "draft acceptance" in line:
            print("LOG:", line)


if __name__ == "__main__":
    main()
