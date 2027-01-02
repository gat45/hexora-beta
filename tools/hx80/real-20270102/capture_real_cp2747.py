import json, os, re, shutil, subprocess, sys, time, urllib.request, urllib.error, hashlib, zipfile
from pathlib import Path
sys.path.insert(0, r"I:\hexora\hexora-hx64w\tools")
import hx64_campaign as c
sys.path.insert(0, r"I:\hexora\hexora-hx64w\tools\profile")
import schema, flamegraph

ADB = r"C:\Android\adb.exe"
SER = "3B15BK0067A00000"
APK = r"I:\temps\app-debug-hx79-trace.apk"
OFFICIAL = r"E:\temp\opencode\hexora-current-official.apk"
OUT = Path(r"I:\temps\hx80-real-capture-20270102")
URL = "http://127.0.0.1:18080"
BRIDGE = "http://127.0.0.1:18790"
BACK = "http://127.0.0.1:14317"
NDK_SIMPLEPERF = Path(r"C:\Users\videl\AppData\Local\Android\Sdk\ndk\28.2.13676358\simpleperf")

if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)

def adb(*args, timeout=180, text=True):
    p = subprocess.run([ADB, "-s", SER, *map(str, args)], capture_output=True, timeout=timeout)
    if text:
        return p.stdout.decode("utf-8", "replace").strip(), p.stderr.decode("utf-8", "replace").strip(), p.returncode
    return p.stdout, p.stderr, p.returncode

def shell(cmd, root=False, timeout=60):
    if root:
        return adb("shell", "su -c " + shlex_quote(cmd), timeout=timeout)
    return adb("shell", cmd, timeout=timeout)

def shlex_quote(s):
    return "'" + s.replace("'", "'\\''") + "'"

def http(method, url, body=None, headers=None, timeout=90):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, str(e)

def save_json(name, obj):
    (OUT / name).write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")

def snap():
    d = {"time": time.time()}
    qpid = shell("pidof com.hexora.harness:qwen")[0].strip()
    bpid = c.app("cat " + c.FILES + "/backend/backend.pid").strip()
    d["qwen_pid"] = qpid
    d["backend_pid"] = bpid
    for label, pid in (("qwen", qpid), ("backend", bpid)):
        if pid.isdigit():
            io, _, _ = shell("cat /proc/%s/io" % pid, root=True)
            st, _, _ = shell("cat /proc/%s/status" % pid, root=True)
            d[label + "_io"] = io
            for key in ("VmRSS", "VmHWM", "Threads"):
                m = re.search(r"^%s:\s+(\d+)" % key, st, re.M)
                if m: d[label + "_" + key.lower()] = int(m.group(1))
    mem, _, _ = shell("cat /proc/meminfo")
    for key in ("MemAvailable", "MemFree", "Cached", "SwapFree"):
        m = re.search(r"^%s:\s+(\d+)" % key, mem, re.M)
        if m: d[key + "_kb"] = int(m.group(1))
    d["psi_memory"], _, _ = shell("cat /proc/pressure/memory")
    d["psi_cpu"], _, _ = shell("cat /proc/pressure/cpu")
    d["gpu_busy"], _, _ = shell("cat /sys/class/kgsl/kgsl-3d0/gpu_busy_percentage 2>/dev/null")
    d["gpu_clk"], _, _ = shell("cat /sys/class/kgsl/kgsl-3d0/gpuclk 2>/dev/null")
    d["thermal_zone0"], _, _ = shell("cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null")
    d["cpu0_freq"], _, _ = shell("cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq 2>/dev/null")
    disk, _, _ = shell("cat /proc/diskstats")
    d["diskstats_sda"] = [l for l in disk.splitlines() if " sda " in (" " + l + " ")][:4]
    return d

def run_workload(count=4, tokens=32):
    key = c.app("cat " + c.FILES + "/backend/qwen_api.key").splitlines()[-1].strip()
    auth = {"Authorization": "Bearer " + key}
    res = []
    for i in range(count):
        idx = [0, 3, 6, 9][i % 4]
        body = dict(prompt=c.PROMPTS[idx], n_predict=tokens, temperature=0, seed=42,
                    stream=False, cache_prompt=False, return_tokens=True, ignore_eos=True)
        t0 = time.time()
        st, raw = http("POST", URL + "/completion", body, auth, 120)
        dt = time.time() - t0
        item = {"prompt_index": idx, "status": st, "wall_s": round(dt, 4)}
        try:
            o = json.loads(raw)
            tm = o.get("timings", {})
            item.update(tokens=len(o.get("tokens", [])), predicted_n=tm.get("predicted_n"),
                        predicted_ms=tm.get("predicted_ms"), tokens_sha256=hashlib.sha256(bytes(str(o.get("tokens")).encode())).hexdigest()[:16],
                        tps=round(1000 * (tm.get("predicted_n", 0)) / tm.get("predicted_ms", 1), 3) if tm.get("predicted_ms") else None)
        except Exception:
            item["raw_head"] = raw[:120]
        res.append(item)
        print("workload", i, item, flush=True)
    return res

# 0. stop app/old backend and install trace APK
c.stop()
try:
    oldpid = c.app("cat " + c.FILES + "/backend/backend.pid").strip()
    if oldpid.isdigit():
        cmdline, _, _ = shell("cat /proc/%s/cmdline" % oldpid, root=True)
        if "libnode" in cmdline and "server.mjs" in cmdline:
            shell("kill -9 " + oldpid, root=True)
except Exception as e:
    print("old backend cleanup skip", e, flush=True)
shell("pkill -f 'libnode.so ./server.mjs' || true", root=True, timeout=20)
for port in (18080, 18790, 14317):
    try: adb("forward", "--remove", f"tcp:{port}")
    except Exception: pass
print("install", flush=True)
adb("install", "-r", APK, timeout=240)
default = b'{"draft_n_max":3,"draft_p_min":0.7}'
cur = c.read(c.CFG)
if cur != default: c.install(c.CFG, default, cur)
if c.read(c.DEBUG_ENV) is not None: c.app("rm -- " + c.DEBUG_ENV)
c.app("rm -rf " + c.FILES + "/trace; mkdir -p " + c.FILES + "/trace; touch " + c.FILES + "/trace/enabled")
adb("forward", "tcp:18080", "tcp:8080")
adb("forward", "tcp:18790", "tcp:8790")
adb("forward", "tcp:14317", "tcp:4317")
adb("shell", "am", "start", "-n", c.PKG + "/.MainActivity")
ok = False
for i in range(70):
    st, _ = http("GET", URL + "/health", timeout=2)
    if st == 200: ok = True; break
    time.sleep(1)
print("engine health", ok, i + 1, flush=True)
for i in range(30):
    st, raw = http("GET", URL + "/completion", {"prompt": "OK", "n_predict": 1, "stream": False, "cache_prompt": False}, timeout=2)
    # engine status via bridge instead
    bstat, braw = http("GET", BRIDGE + "/qwen/status", timeout=5)
    if braw.startswith("prêt"): break
    time.sleep(1)
print("engine ready status", braw[:80], flush=True)
prefs = c.app("cat /data/user/0/" + c.PKG + "/shared_prefs/hexora_auth.xml")
m = re.search(r'name="device_token">([^<]+)<', prefs)
token = m.group(1) if m else ""
bh = {"X-Hexora-Token": token}
# wait backend with bearer token (bridge token for backend)
bready = False
bstat, braw = 0, ""
for i in range(40):
    st, raw = http("GET", BACK + "/api/health", headers={"Authorization": "Bearer " + token}, timeout=3)
    if st == 200: bready = True; break
    time.sleep(1)
print("backend health", bready, st, raw[:100], flush=True)
if not bready:
    log, _, _ = shell("logcat -d -t 300 | grep -E 'HexoraBridge|backend non-root'", timeout=15)
    (OUT / "backend_start_log.txt").write_text(log, encoding="utf-8")
    sh, _, _ = c.app("cat " + c.FILES + "/backend/launch.sh") if False else ("", "", 0)
    try:
        (OUT / "device_launch.sh").write_text(c.app("cat " + c.FILES + "/backend/launch.sh"), encoding="utf-8")
    except Exception: pass

# capabilities
caps = {"device": shell("getprop ro.product.model")[0], "sdk": shell("getprop ro.build.version.sdk")[0],
        "apk_sha256": hashlib.sha256(Path(APK).read_bytes()).hexdigest(),
        "perfetto_query": shell("perfetto --query --query-raw", timeout=30)[0][:8000],
        "atrace_categories": shell("atrace --list_categories", timeout=30)[0],
        "simpleperf_list": shell("simpleperf list", timeout=30)[0],
        "kgsl_files": shell("ls /sys/class/kgsl/kgsl-3d0", timeout=30)[0],
        "qnn_tools": shell("which qnn-net-run qnn-profile-viewer 2>/dev/null; ls /odm/lib64/AIMotion/libQnn* 2>/dev/null | head", timeout=30)[0],
        "psi_memory": shell("cat /proc/pressure/memory")[0], "psi_cpu": shell("cat /proc/pressure/cpu")[0]}
save_json("capabilities.json", caps)
# exercice backend (sessions + message SSE) pour tracer NEXUS/BACKEND
backend_probe = {}
if bready:
    st, raw = http("POST", BACK + "/api/sessions", {"provider": "qwen4", "title": "HX80 probe"}, {"Authorization": "Bearer " + token}, timeout=15)
    backend_probe["create_session"] = {"status": st, "body": raw[:200]}
    sid = ""
    try: sid = json.loads(raw).get("id", "")
    except Exception: pass
    if sid:
        st, raw = http("POST", BACK + f"/api/sessions/{sid}/messages", {"text": "Reponds uniquement: OK"}, {"Authorization": "Bearer " + token}, timeout=60)
        backend_probe["message"] = {"status": st, "bytes": len(raw), "has_done": "[DONE]" in raw}
    st, raw = http("GET", BACK + "/api/sessions", None, {"Authorization": "Bearer " + token}, timeout=15)
    backend_probe["list_sessions"] = {"status": st, "bytes": len(raw)}
save_json("backend_probe.json", backend_probe)
print("backend probe", backend_probe, flush=True)
base = snap(); save_json("snapshot_before.json", base)
print("baseline qwen pid", base.get("qwen_pid"), "backend pid", base.get("backend_pid"), flush=True)

# 1. CPU profile: simpleperf on :qwen during workload
qpid = base["qwen_pid"]
if not qpid.isdigit():
    print("no qwen pid", flush=True)
cpu_record = None
perf_cmd = f"simpleperf record -p {qpid} --call-graph fp -f 500 -o /data/local/tmp/hexora_cpu.perf.data --duration 18"
cpu_proc = subprocess.Popen([ADB, "-s", SER, "shell", "su -c " + shlex_quote(perf_cmd)],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
time.sleep(1.5)
cpu_work = run_workload(4, 32)
cpu_out, cpu_err = cpu_proc.communicate(timeout=60)
cpu_record = {"cmd": perf_cmd, "rc": cpu_proc.returncode,
              "stdout": cpu_out.decode("utf-8", "replace")[-800:],
              "stderr": cpu_err.decode("utf-8", "replace")[-800:], "workload": cpu_work}
rc, po, pe = adb("pull", "/data/local/tmp/hexora_cpu.perf.data", str(OUT / "simpleperf_qwen.perf.data"), timeout=120)
if rc == 0 and (OUT / "simpleperf_qwen.perf.data").exists():
    cpu_record["perf_data_bytes"] = (OUT / "simpleperf_qwen.perf.data").stat().st_size
print("cpu record", cpu_record["rc"], cpu_record.get("perf_data_bytes"), flush=True)
save_json("cpu_record.json", cpu_record)

# 2. Wait profile: Perfetto during workload
cfg = """buffers { size_kb: 16384 fill_policy: RING_BUFFER }
data_sources { config { name: "linux.ftrace" ftrace_config {
  ftrace_events: "sched/sched_switch"
  ftrace_events: "sched/sched_waking"
  ftrace_events: "sched/sched_blocked_reason"
  ftrace_events: "power/cpu_frequency"
  ftrace_events: "power/cpu_idle"
  ftrace_events: "binder/binder_transaction"
  ftrace_events: "binder/binder_transaction_received"
  ftrace_events: "fence/sync_wait_start"
  ftrace_events: "fence/sync_wait_end"
  ftrace_events: "kgsl/kgsl_gpu_activity"
  ftrace_events: "dmabuf_heap/dma_heap_stat"
  atrace_categories: "sched freq idle am wm gfx view binder_driver input res dalvik"
  atrace_apps: "com.hexora.harness"
  buffer_size_kb: 4096
  drain_period_ms: 250
} } }
data_sources { config { name: "linux.process_stats" process_stats_config { scan_all_processes_on_start: true proc_stats_poll_ms: 1000 } } }
data_sources { config { name: "linux.sys_stats" sys_stats_config {
  stat_period_ms: 1000
  stat_counters: STAT_CPU_TIMES
  stat_counters: STAT_FORK_COUNT
  meminfo_period_ms: 1000
  meminfo_counters: MEMINFO_MEM_AVAILABLE
  meminfo_counters: MEMINFO_MEM_FREE
  meminfo_counters: MEMINFO_BUFFERS
  meminfo_counters: MEMINFO_CACHED
  meminfo_counters: MEMINFO_SHMEM
  meminfo_counters: MEMINFO_SWAP_FREE
  vmstat_period_ms: 1000
  vmstat_counters: VMSTAT_PGFAULT
  vmstat_counters: VMSTAT_PGMAJFAULT
  vmstat_counters: VMSTAT_PSWPIN
  vmstat_counters: VMSTAT_PSWPOUT
} } }
duration_ms: 15000
flush_period_ms: 5000
write_into_file: true
"""
(OUT / "perfetto_wait.pbtxt").write_text(cfg, encoding="utf-8")
adb("push", str(OUT / "perfetto_wait.pbtxt"), "/data/local/tmp/hexora_wait.pbtxt")
shell("mkdir -p /data/misc/perfetto-configs /data/misc/perfetto-traces; cp /data/local/tmp/hexora_wait.pbtxt /data/misc/perfetto-configs/hexora_wait.pbtxt; chmod 644 /data/misc/perfetto-configs/hexora_wait.pbtxt", root=True)
wait_proc = subprocess.Popen([ADB, "-s", SER, "shell",
                              "perfetto --txt -c /data/misc/perfetto-configs/hexora_wait.pbtxt -o /data/misc/perfetto-traces/hexora_wait.perfetto-trace"],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
time.sleep(1.5)
wait_work = run_workload(4, 32)
wait_out, wait_err = wait_proc.communicate(timeout=90)
shell("cp /data/misc/perfetto-traces/hexora_wait.perfetto-trace /data/local/tmp/hexora_wait.perfetto-trace; chmod 644 /data/local/tmp/hexora_wait.perfetto-trace", root=True)
rc, po, pe = adb("pull", "/data/local/tmp/hexora_wait.perfetto-trace", str(OUT / "perfetto_wait.perfetto-trace"), timeout=120)
wait_record = {"cmd": "perfetto --txt -c /data/misc/perfetto-configs/hexora_wait.pbtxt -o /data/misc/perfetto-traces/hexora_wait.perfetto-trace",
               "rc": wait_proc.returncode, "stdout": wait_out.decode("utf-8", "replace")[-500:],
               "stderr": wait_err.decode("utf-8", "replace")[-500:], "workload": wait_work}
if rc == 0 and (OUT / "perfetto_wait.perfetto-trace").exists():
    wait_record["trace_bytes"] = (OUT / "perfetto_wait.perfetto-trace").stat().st_size
print("wait perfetto", wait_record["rc"], wait_record.get("trace_bytes"), flush=True)
save_json("wait_record.json", wait_record)

# 3. stop engine to flush spans, pull JSONL, snapshots
time.sleep(0.5)
st, stop = http("POST", BRIDGE + "/qwen/stop", {"wait_ms": 15000}, bh, 40)
print("stop", st, stop[:160], flush=True)
after = snap(); save_json("snapshot_after.json", after)
for name in ("android.trace.jsonl", "backend.trace.jsonl", "native.trace.jsonl"):
    raw, _, rc = adb("exec-out", "run-as", c.PKG, "cat", c.FILES + "/trace/" + name, timeout=60, text=False)
    if rc == 0 and raw and not raw.startswith(b"cat:"):
        (OUT / name).write_bytes(raw)
        print(name, len(raw), "bytes", flush=True)
    else:
        print(name, "missing", rc, flush=True)
c.app("rm -f " + c.FILES + "/trace/enabled")

# 4. convert spans to trace + folded, stats
trace_files = [OUT / n for n in ("android.trace.jsonl", "backend.trace.jsonl", "native.trace.jsonl") if (OUT / n).exists()]
events, warnings = schema.read_jsonl(trace_files)
summary = schema.write_chrome(events, OUT / "trace.json")
summary["warnings"] = warnings
save_json("trace_summary.json", summary)
# stats per layer/phase
from collections import defaultdict
groups = defaultdict(list)
for e in events:
    groups[(e["layer"], e["phase"])].append(e["dur_ns"] / 1e6)
def pct(vals, q):
    if not vals: return 0.0
    s = sorted(vals); i = min(len(s)-1, int((len(s)-1)*q)); return round(s[i], 3)
stats = []
for (layer, phase), vals in sorted(groups.items()):
    stats.append({"layer": layer, "phase": phase, "count": len(vals), "total_ms": round(sum(vals), 3),
                  "p50_ms": pct(vals, .5), "p95_ms": pct(vals, .95), "max_ms": round(max(vals), 3)})
save_json("real_span_stats.json", stats)
# folded folded for all, cpu, wait
for phase in ("all", "cpu", "wait"):
    ev = [e for e in events if phase == "all" or e["phase"] == phase]
    # write_folded needs file path
    tmp = OUT / f"spans_{phase}.jsonl"
    tmp.write_text("\n".join(json.dumps(e) for e in ev), encoding="utf-8")
    # convert via load_events? use flamegraph on jsonl
    out_folded = OUT / f"spans_{phase}.folded"
    import subprocess as sp
    sp.run([sys.executable, "-B", "-X", "utf8", r"I:\hexora\hexora-hx64w\tools\profile\flamegraph.py",
            str(tmp), "--svg", str(OUT / f"spans_{phase}.svg"), "--folded", str(out_folded),
            "--phase", "all"], check=False, capture_output=True)
    tmp.unlink(missing_ok=True)

# 5. simpleperf folded via NDK stackcollapse + symfs from device maps
if (OUT / "simpleperf_qwen.perf.data").exists():
    maps, _, _ = shell("cat /proc/%s/maps" % qpid, root=True)
    symfs = OUT / "symfs"
    libs = {}
    # extract needed libs from APK
    apk_libs = {}
    with zipfile.ZipFile(APK) as z:
        for n in z.namelist():
            if n.startswith("lib/arm64-v8a/") and n.endswith(".so"):
                apk_libs[os.path.basename(n)] = n
        for line in maps.splitlines():
            parts = line.split()
            if len(parts) >= 6 and "/data/app/" in parts[-1] and ".so" in parts[-1]:
                devpath = parts[-1]
                base = os.path.basename(devpath)
                if base in apk_libs and base not in libs:
                    target = symfs / devpath.lstrip("/")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(apk_libs[base]) as src, open(target, "wb") as dst:
                        dst.write(src.read())
                    libs[base] = devpath
    # also kernel symbols if readable
    kallsyms = OUT / "kallsyms.txt"
    ks, _, _ = shell("cat /proc/kallsyms", root=True, timeout=60)
    if ks: kallsyms.write_text(ks, encoding="utf-8")
    cmd = [sys.executable, "-B", "-X", "utf8", str(NDK_SIMPLEPERF / "stackcollapse.py"),
           "-i", str(OUT / "simpleperf_qwen.perf.data"), "--symfs", str(symfs)]
    if ks: cmd += ["--kallsyms", str(kallsyms)]
    sp_res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    (OUT / "simpleperf.folded").write_text(sp_res.stdout, encoding="utf-8")
    save_json("simpleperf_fold.json", {"cmd": cmd[:4] + ["..."], "rc": sp_res.returncode,
                                        "lines": len(sp_res.stdout.splitlines()),
                                        "stderr": sp_res.stderr[-1000:]})
    print("simpleperf folded", len(sp_res.stdout.splitlines()), "lines rc", sp_res.returncode, flush=True)
    shell("simpleperf report -i /data/local/tmp/hexora_cpu.perf.data -n --children -g callee --max-stack 12 > /data/local/tmp/hexora_cpu_report.txt; chmod 644 /data/local/tmp/hexora_cpu_report.txt", timeout=120)
    adb("pull", "/data/local/tmp/hexora_cpu_report.txt", str(OUT / "simpleperf_report.txt"), timeout=120)

# 6. restore official
for port in (18080, 18790, 14317):
    try: adb("forward", "--remove", f"tcp:{port}")
    except Exception: pass
c.stop()
adb("install", "-r", OFFICIAL, timeout=240)
print("restored official", flush=True)
print("DONE", OUT, flush=True)
