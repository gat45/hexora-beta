import json, re, subprocess, sys, time, urllib.request, urllib.error, statistics
from pathlib import Path
sys.path.insert(0, r"I:\hexora\hexora-hx64w\tools")
import hx64_campaign as c
ADB = r"C:\Android\adb.exe"; SER = "3B15BK0067A00000"
APK = r"I:\temps\app-debug-hx84-oppoll.apk"
OFFICIAL = r"E:\temp\opencode\hexora-current-official.apk"
OUT = Path(r"I:\temps\hx84-oppoll-cp2747-20270102"); OUT.mkdir(exist_ok=True)
URL = "http://127.0.0.1:18080"

def adb(*args, timeout=120):
    p = subprocess.run([ADB, "-s", SER, *args], capture_output=True, encoding="utf-8", errors="replace", timeout=timeout)
    return p.stdout.strip(), p.stderr.strip(), p.returncode

def root(cmd, timeout=30):
    return adb("shell", "su -c " + "'" + cmd.replace("'", "'\\''") + "'", timeout=timeout)[0]

def http(method, url, body=None, headers=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, str(e)

def qwen_ticks():
    p = root("pidof com.hexora.harness:qwen").strip()
    if not p.isdigit(): return None
    st = root("cat /proc/%s/stat" % p)
    try:
        end = st.rfind(")")
        f = st[end + 1:].split()
        return int(f[11]) + int(f[12])  # utime + stime (fields 14/15)
    except Exception:
        return None

def qpid():
    p = root("pidof com.hexora.harness:qwen").strip()
    return p if p.isdigit() else ""

initial_prop = ""
print("initial prop", repr(initial_prop), flush=True)
c.stop()
for p in (18080, 18790, 14317):
    try: adb("forward", "--remove", f"tcp:{p}")
    except Exception: pass
adb("install", "-r", APK, timeout=180)
default = b'{"draft_n_max":3,"draft_p_min":0.7}'
cur = c.read(c.CFG)
if cur != default: c.install(c.CFG, default, cur)
if c.read(c.DEBUG_ENV) is not None: c.app("rm -f " + c.DEBUG_ENV)
adb("forward", "tcp:18080", "tcp:8080")

def run_mode(mode):
    c.stop()
    root("setprop debug.mobiinfer.htp_poll %d" % mode)
    time.sleep(0.3)
    since = adb("shell", "date", "+%s.%3N")[0]
    adb("shell", "am", "start", "-n", c.PKG + "/.MainActivity")
    ok = False
    for i in range(80):
        st, _ = http("GET", URL + "/health", timeout=2)
        if st == 200: ok = True; break
        time.sleep(1)
    if not ok: raise RuntimeError("no health mode %d" % mode)
    log = adb("logcat", "-d", "-T", since, "-v", "raw")[0]
    wait_lines = [l[-180:] for l in log.splitlines() if "HTP response wait:" in l]
    key = c.app("cat " + c.FILES + "/backend/qwen_api.key").splitlines()[-1].strip()
    auth = {"Authorization": "Bearer " + key}
    # warmup
    http("POST", URL + "/completion", dict(prompt="Reply with OK", n_predict=1, temperature=0, seed=42, stream=False, cache_prompt=False), auth, 60)
    time.sleep(0.3)
    pid = qpid()
    t0 = qwen_ticks(); wall0 = time.time()
    temp0 = root("cat /sys/class/thermal/thermal_zone0/temp").strip()
    rows = []
    for idx in range(10):
        body = dict(prompt=c.PROMPTS[idx], n_predict=128, temperature=0, seed=42,
                    stream=False, cache_prompt=False, return_tokens=True, ignore_eos=True)
        t_start = time.time()
        st, raw = http("POST", URL + "/completion", body, auth, 180)
        wall = time.time() - t_start
        resp = json.loads(raw)
        tm = c.token_metrics(resp, 128, strict=True, require_hx64=False)
        rows.append({"prompt_index": idx, "validated_tps": tm["validated_tps"], "native_tps": tm["native_tps"],
                     "tokens_sha256": tm["tokens_sha256"], "predicted_ms": resp["timings"]["predicted_ms"],
                     "wall_s": round(wall, 4), "draft_n": resp["timings"].get("draft_n"),
                     "draft_n_accepted": resp["timings"].get("draft_n_accepted"),
                     "draft_steps": resp["timings"].get("draft_steps")})
        print("mode", mode, "prompt", idx, round(tm["validated_tps"], 3), flush=True)
    wall1 = time.time(); t1 = qwen_ticks()
    temp1 = root("cat /sys/class/thermal/thermal_zone0/temp").strip()
    cpu_s = (t1 - t0) / 100.0 if (t0 is not None and t1 is not None) else None
    wall_s = wall1 - wall0
    res = {
        "mode": mode, "oem_prop": adb("shell", "getprop", "debug.mobiinfer.htp_poll")[0],
        "log_lines": wait_lines, "pid": pid, "rows": rows,
        "validated_tps_median": statistics.median(r["validated_tps"] for r in rows),
        "native_tps_median": statistics.median(r["native_tps"] for r in rows),
        "wall_decode_s": round(wall_s, 3),
        "qwen_cpu_ticks_delta": None if t0 is None or t1 is None else t1 - t0,
        "qwen_cpu_seconds": None if cpu_s is None else round(cpu_s, 3),
        "qwen_cpu_cores_avg": None if cpu_s is None else round(cpu_s / wall_s, 3),
        "thermal_zone0_before": temp0, "thermal_zone0_after": temp1,
    }
    (OUT / f"oppoll_{mode}.json").write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
    print("MODE", mode, "median", round(res["validated_tps_median"], 3), "cpu_cores", res["qwen_cpu_cores_avg"],
          "cpu_s", res["qwen_cpu_seconds"], "wall_s", res["wall_decode_s"], "log", wait_lines[-1:] if wait_lines else None, flush=True)
    c.stop()
    return res

results = []
for mode in (0, 1, 2):
    results.append(run_mode(mode))

hashes = {r["prompt_index"]: r["tokens_sha256"] for r in results[0]["rows"]}
identical = all({r["prompt_index"]: r["tokens_sha256"] for r in res["rows"]} == hashes for res in results)
summary = {"method": "CPH2747, APK hx82+hx84 engine (OPPOLL prop 0/1/2), K3 p_min=0.70 W=76, 10 prompts, 128 tokens, T=0 seed=42, cache_prompt=false",
           "modes": [{k: v for k, v in r.items() if k != "rows"} for r in results],
           "tokens_hashes_identical_all_modes": identical}
(OUT / "oppoll_summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
print(json.dumps(summary, indent=2, ensure_ascii=False))
# restore prop and official apk
if initial_prop:
    root("setprop debug.mobiinfer.htp_poll %s" % initial_prop)
else:
    root("setprop debug.mobiinfer.htp_poll ''")
for p in (18080, 18790, 14317):
    try: adb("forward", "--remove", f"tcp:{p}")
    except Exception: pass
c.stop()
adb("install", "-r", OFFICIAL, timeout=240)
print("restored official; prop now", repr(adb("shell", "getprop", "debug.mobiinfer.htp_poll")[0]), flush=True)
