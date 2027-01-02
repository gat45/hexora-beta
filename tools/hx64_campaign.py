"""HX64 CPH2747. Profiler counters belong to one engine lifetime.
Run profile or campaign, or parse a saved PID-filtered log with offline.
No discovery, cleanup or rewriting of backups.
"""
import argparse
import base64
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shlex
import statistics
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET

from hx64_window import expected_window
import cache_oracle as oracle

ADB = r"C:\Android\adb.exe" if os.name == "nt" else "adb"
SERIAL = "3B15BK0067A00000"
PKG = "com.hexora.harness"
FILES = f"/data/user/0/{PKG}/files"
MODELS = FILES + "/models/qwen4-35b-a3b-q40/models"
CFG = MODELS + "/runtime.json"
DEBUG_ENV = FILES + "/debug_env.properties"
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


TRACE = ("HEXORA_ROUTE_TRACE", "HEXORA_HX47_TRACE_FILE", "HEXORA_PAGER_TRACE")
PF = ("pf_pub", "pf_used", "pf_wasted")


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def fields(line):
    out = {}
    for k, v in re.findall(
            r"(?:^|\s)([\w/]+)=(-?\d+(?:\.\d+)?)(?=ms|MiB|\s|$|/|%)", line):
        val = float(v)
        if k in out and out[k] != val:
            raise ValueError("conflicting duplicate field " + k)
        out[k] = val
    return out


def positive_timing(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value > 0)


def fit(rows):
    # Center variables. A zero determinant is not a zero slope.
    data = [(r["tok"], r["miss"], r["interval_ms"]) for r in rows
            if r.get("span") == 1 and r["kind"] == "verify_candidate"]
    if len(data) < 4:
        return {"error": "insufficient single-span samples"}
    x, y, z = [statistics.mean(col) for col in zip(*data)]
    a, b, c = zip(*[(i-x, j-y, k-z) for i,j,k in data])

    def dot(u,v):
        return math.fsum(i*j for i,j in zip(u,v))

    aa, bb, ab = dot(a,a), dot(b,b), dot(a,b)
    det = aa*bb - ab*ab
    if det <= 1e-10*aa*bb:
        return {"error": "singular or ill-conditioned fit"}
    u = (dot(a,c)*bb - dot(b,c)*ab)/det
    v = (dot(b,c)*aa - dot(a,c)*ab)/det
    return dict(n=len(data), const=z-u*x-v*y, per_tok=u, per_miss=v,
                rmse=math.sqrt(statistics.mean((k-u*i-v*j)**2 for i,j,k in zip(a,b,c))))


def parse_profile_logcat(text, n_max=3, *, dedup_identical=True):
    # Native step counters can restart between the warmup and each request of a
    # session (e.g. several decode #0 with different counters).  Keep every
    # real step in its epoch instead of treating a key collision as an error.
    steps, summaries, warnings = [], {}, []
    duplicates = 0
    epochs = {"prefill": 0, "decode": 0}
    current = {}
    last_key = None
    for line in text.splitlines():
        if "[moe-ssd]" not in line:
            continue
        body = line.partition("[moe-ssd]")[2].strip()
        if not body:
            warnings.append("empty marker")
            continue
        try:
            data = fields(body)
        except ValueError as err:
            warnings.append(str(err))
            continue
        for tag in ("adaptive-lookahead-summary", "decode-split-summary", "decode-split-profile"):
            if body.startswith(tag + ":"):
                require(tag not in summaries or summaries[tag] == body, "multiple sessions: "+tag)
                summaries[tag] = body
                break
        m = re.match(r"(prefill|decode) #(\d+)\s", body)
        if not m:
            continue
        name, index = m[1], int(m[2])
        key = (name, index)
        if key in current:
            if dedup_identical and current[key]["raw"] == body and key == last_key:
                duplicates += 1
                continue
            # Same native index after another step or with different counters:
            # new request/epoch, never silently dropped.
            epochs[name] += 1
            for old in [k for k in current if k[0] == name]:
                del current[old]
        if not all(k in data for k in ("tok","interval_ms","hit","miss","bytes","layers","span")):
            warnings.append("incomplete step "+str(key))
            continue
        if data["layers"] != 40 or data["tok"] < 1:
            # Startup stub decode #0 tok=0 layers=1 is emitted before warmup.
            if not (data.get("layers") == 1 and data.get("tok") == 0):
                warnings.append("invalid layer count or width "+str(key))
            continue
        if (not math.isfinite(data["interval_ms"]) or data["interval_ms"] <= 0
                or data["hit"] < 0 or data["miss"] < 0 or data["bytes"] < 0
                or data["layers"] != int(data["layers"]) or data["tok"] != int(data["tok"])
                or data["miss"] != int(data["miss"]) or data["hit"] != int(data["hit"])):
            warnings.append("invalid telemetry "+str(key))
            continue
        kind = ("single" if data["tok"] == 1 else
                "verify_candidate" if data["tok"] <= n_max+1 else "prompt")
        rec = dict(data, kind=kind, index=index, epoch=epochs[name], raw=body)
        current[key] = rec
        steps.append(rec)
        last_key = key
    gaps = []
    for name in ("prefill", "decode"):
        for ep in sorted({r["epoch"] for r in steps if r["raw"].startswith(name)}):
            indexes = sorted(r["index"] for r in steps
                             if r["raw"].startswith(name+" #") and r["epoch"] == ep)
            if indexes and indexes[-1]-indexes[0]+1 != len(indexes):
                # Logcat may drop a few verbose MoE lines under oracle load;
                # native summaries remain authoritative for totals.
                gaps.append(name+" epoch="+str(ep))
    pf_line = summaries.get("adaptive-lookahead-summary", "")
    counters = {}
    for key in PF:
        match = re.search(r"\b"+key+r"=(\d+)\b",pf_line)
        counters[key] = int(match[1]) if match else None
    if None in counters.values():
        warnings.append("missing lookahead summary or counters")
    if counters["pf_pub"] and counters["pf_used"] is not None:
        if counters["pf_used"] > counters["pf_pub"]:
            warnings.append("inconsistent lookahead counters pf_used>pf_pub")
        else:
            counters["pf_hit_pct"] = 100*counters["pf_used"]/counters["pf_pub"]
    split = fields(summaries.get("decode-split-summary",""))
    if not all(k in split for k in ("io","wait_b","hidden")):
        warnings.append("missing decode split counters")
    if not steps:
        warnings.append("missing step telemetry")
    groups = {}
    for kind in ("single","verify_candidate","prompt"):
        group = [r for r in steps if r["kind"] == kind]
        hits = sum(r["hit"] for r in group)
        misses = sum(r["miss"] for r in group)
        groups[kind] = dict(count=len(group), hits=hits, misses=misses,
                            cache_hit_pct=100*hits/(hits+misses) if hits+misses else None,
                            demand_mib_rounded=sum(r["bytes"] for r in group))
    return dict(scope="engine lifetime including warmup", groups=groups, lookahead=counters, split=split,
                summaries=summaries, steps=steps, duplicates=duplicates, warnings=warnings,
                gaps=gaps, fit_ms=fit(steps))


def token_metrics(resp, count, strict=True, require_hx64=False):
    t = resp["timings"]
    ids = resp["tokens"]
    require(len(ids) == t["predicted_n"] == resp["tokens_predicted"] == count and
            all(type(i) is int and i >= 0 for i in ids) and resp["stop_type"] == "limit"
            and not resp["truncated"] and resp["stop"], "incomplete generation")
    cfg = resp["generation_settings"]
    require(cfg["temperature"] == 0 and cfg["seed"] == 42 and t["cache_n"] == 0,
            "non-reproducible request")
    ms = t["predicted_ms"]
    require(positive_timing(ms), "invalid timing")
    if strict:
        require(t.get("draft_accounting_version") == 2,
                "missing draft_accounting_version=2 (strict fork contract)")
        if require_hx64:
            require(isinstance(t.get("hx64"), dict), "missing native hx64 contract")
        oracle.validate_accounting(t)
    elif t.get("draft_accounting_version") == 2:
        oracle.validate_accounting(t)
    digest = hashlib.sha256(json.dumps(ids, separators=(",",":")).encode()).hexdigest()
    return dict(model=resp["model"], tokens_sha256=digest, timings=t,
                token_id_hash=True, native_tps=count*1000/ms,
                validated_tps=(count-1)*1000/ms,
                draft_steps=t.get("draft_steps"), draft_step_ms_avg=t.get("draft_step_ms_avg"))


def token_metrics_chat(resp, count):
    """Official 0.5.16.1 APK exposes only /v1/chat/completions (no token IDs)."""
    t = resp["timings"]
    choice = resp["choices"][0]
    content = choice.get("message", {}).get("content") or ""
    usage = resp.get("usage", {})
    require(choice.get("finish_reason") == "length" and
            usage.get("completion_tokens") == count and t.get("predicted_n") == count and
            content, "incomplete chat generation")
    ms = t["predicted_ms"]
    require(positive_timing(ms), "invalid timing")
    digest = hashlib.sha256(content.encode()).hexdigest()
    return dict(model=resp.get("model", "qwen4-les-hexagon.gguf"), tokens_sha256=digest,
                token_id_hash=False, timings=t, native_tps=count*1000/ms,
                validated_tps=(count-1)*1000/ms,
                draft_steps=t.get("draft_steps"), draft_step_ms_avg=t.get("draft_step_ms_avg"))


def adb(*args, timeout=90):
    # Do not echo commands, config data or authentication material on failure.
    r = subprocess.run([ADB,"-s",SERIAL,*args],capture_output=True,timeout=timeout)
    if r.returncode:
        raise RuntimeError(f"ADB {args[0]} failed (rc={r.returncode})")
    return r.stdout.decode("utf-8","replace").strip()


def app(command):
    return adb("shell","run-as "+PKG+" sh -c "+shlex.quote(command))


def read(path):
    raw = app(f"set -e; test ! -L {path}; if test -f {path}; then base64 {path}; "
              f"else test ! -e {path}; echo ABSENT; fi")
    return None if raw == "ABSENT" else base64.b64decode("".join(raw.split()),validate=True)


def install(path, data, expected):
    require(read(path) == expected, "config changed: "+path)
    if data is None:
        app("rm -- "+path)
    else:
        tmp = path+".hx64-"+uuid.uuid4().hex
        b64 = base64.b64encode(data).decode()
        require(len(b64) < 32000,"config too large")
        app(f"set -Ce; umask 077; printf %s '{b64}' | base64 -d > {tmp} && mv {tmp} {path}")
    require(read(path) == data,"config readback failed")


@contextlib.contextmanager
def temporary(path, value):
    old = read(path)
    if old == value:
        yield
        return
    try:
        install(path,value,old)
        yield
    finally:
        if read(path) != old:
            install(path,old,value)


def stop():
    adb("shell","am","force-stop",PKG)


def start(url):
    adb("shell","am","start","-n",PKG+"/.MainActivity")
    for _ in range(150):
        try:
            with urllib.request.urlopen(url+"/health",timeout=2) as res:
                if res.status == 200:
                    return
        except OSError:
            pass
        time.sleep(1)
    raise TimeoutError("engine startup")


def pid():
    result = adb("shell","pidof",PKG+":qwen")
    require(result.isdigit(),"single engine required")
    return result


def post(url,body,headers):
    req = urllib.request.Request(url,json.dumps(body).encode(),{"Content-Type":"application/json",**headers})
    with urllib.request.urlopen(req,timeout=300) as r:
        return r.read()


@contextlib.contextmanager
def ports():
    import socket
    with contextlib.ExitStack() as stack:
        urls = []
        for port in (8080,8790):
            # ADB 1.0.32 prints nothing for "forward tcp:0" and rejects
            # --no-rebind; pick a free local port and use a plain forward.
            try:
                local = adb("forward","tcp:0","tcp:"+str(port))
            except Exception:
                local = ""
            if not local.isdigit():
                sock = socket.socket()
                sock.bind(("127.0.0.1",0))
                local = str(sock.getsockname()[1])
                sock.close()
                adb("forward","tcp:"+local,"tcp:"+str(port))
            stack.callback(adb,"forward","--remove","tcp:"+local)
            urls.append("http://127.0.0.1:"+local)
        yield urls


def startup(log, k, p, window):
    specs = re.findall(r"\bn_max=(\d+)(?:,\s*n_min=\d+)?[,\s]+p_min=([\d.]+)",log)
    wins = set()
    for line in log.splitlines():
        caches = re.findall(r"\bcache=(\d+)", line)
        if caches:
            wins.update(int(x) for x in caches); continue
        ws = (re.findall(r"io-adaptive spec enabled:.*?\(W=(\d+)\)", line)
              or re.findall(r"decode-split: mode=\w+ active_layers=\d+/\d+ W=(\d+)", line)
              or re.findall(r"\bW=(\d+)\b", line))
        wins.update(int(x) for x in ws)
    spec_set = {(int(a), round(float(b), 6)) for a, b in specs}
    require(specs and wins, "missing effective K, p_min or W")
    require(len(spec_set) == 1 and len(wins) == 1, "conflicting startup lifetimes (K/p_min/W)")
    spec = next(iter(spec_set)); win = next(iter(wins))
    require(spec[0] == k and abs(spec[1] - p) < 1e-5 and win == window,
            "missing or inconsistent effective K, p_min or W")
    return dict(n_max=k,p_min=p,window=window)


def trace_chunk(path, offset):
    raw = app(f"set -e; test -f {path}; tail -c +{offset+1} {path} | base64")
    data = base64.b64decode("".join(raw.split()),validate=True)
    return data.decode(), offset+len(data)


def extend_profile_snapshot(previous, raw):
    """Cumulative PID-filtered logcat snapshots must be append-only.
    A truncated/rotated/changed ring cannot prove the same campaign.
    Preserve all events, including two distinct identical lines.
    """
    current = [line for line in raw.splitlines() if "[moe-ssd]" in line]
    require(len(current) >= len(previous) and current[:len(previous)] == previous,
            "profile logcat lost or reordered history; reject incomplete campaign")
    return current


def session(urls, args, phase, rep, k, p, indexes, reference):
    url, bridge = urls
    profiling = phase == "profile"
    original = read(CFG)
    cfg = json.loads(original) if original is not None else {}
    new = dict(cfg,draft_n_max=k,draft_p_min=p)
    runtime = original if cfg == new else json.dumps(new,separators=(",",":")).encode()
    env = PROFILE_ENV if profiling else ""
    # Fork libs read HEXORA_DRAFT_P_MIN before runtime.json; without this env
    # the app default (0.65) overrides the requested p_min.
    env += f"HEXORA_DRAFT_P_MIN={p:.2f}\n"
    paths = []
    if profiling and args.oracle:
        tag = uuid.uuid4().hex
        for key in TRACE:
            path = FILES+"/hx64-"+tag+"-"+key
            require(read(path) is None,"trace collision")
            paths.append(path)
            env += f"{key}={path}\n"
        env += "HEXORA_WARM_PROFILE=1\nLLAMA_MOE_CHUNK_TRACE=1\n"
    require(read(DEBUG_ENV) is None,"existing debug_env.properties preserved; use isolated test app")
    stop()
    with temporary(CFG,runtime), temporary(DEBUG_ENV,env.encode() if env else None):
        try:
            since = adb("shell","date","+%s.%3N")
            require(re.fullmatch(r"\d+\.\d{3}",since),"device timestamp")
            start(url)
            process = pid()

            def logs():
                return adb("logcat","-d","--pid="+process,"-T",since,"-v","raw")

            config = startup(app("cat "+MODELS+"/runtime.log")+"\n"+logs(),k,p,expected_window(k,args.window))
            auth = {"Authorization":"Bearer "+app("cat "+FILES+"/backend/qwen_api.key").splitlines()[-1]}
            endpoint = "completion"
            try:
                post(url+"/completion",dict(prompt="Reply with OK",n_predict=1,stream=False,cache_prompt=False),auth)
            except urllib.error.HTTPError as err:
                if err.code != 404:
                    raise
                endpoint = "chat"
                post(url+"/v1/chat/completions",dict(
                    model="qwen4-les-hexagon.gguf",
                    messages=[{"role":"user","content":"Reply with OK"}],
                    max_tokens=1,temperature=0,seed=42,stream=False),auth)
            offsets = [int(app(f"if test -f {path}; then wc -c < {path}; else echo 0; fi")) for path in paths]
            rows = []
            prev_moe = []
            for index in indexes:
                t0 = time.monotonic()
                if endpoint == "completion":
                    body = dict(prompt=PROMPTS[index], n_predict=args.max_tokens, temperature=0,
                                seed=42, stream=False, cache_prompt=False, return_tokens=True, ignore_eos=True)
                    resp = json.loads(post(url+"/completion",body,auth))
                    wall = time.monotonic()-t0
                    require(pid()==process and resp["prompt"] == body["prompt"],"PID or prompt changed")
                    row = token_metrics(resp,args.max_tokens,strict=True)
                else:
                    body = dict(model="qwen4-les-hexagon.gguf",
                                messages=[{"role":"user","content":PROMPTS[index]}],
                                max_tokens=args.max_tokens, temperature=0, seed=42,
                                ignore_eos=True, stream=False)
                    resp = json.loads(post(url+"/v1/chat/completions",body,auth))
                    wall = time.monotonic()-t0
                    require(pid()==process,"PID changed")
                    row = token_metrics_chat(resp,args.max_tokens)
                native = row["timings"].get("hx64")
                if native is not None:
                    require(native["window"] == config["window"] and native["cap"] == k
                            and abs(native["p_min"]-p) < 1e-5, "native geometry mismatch")
                check_reference(reference,index,row)
                row.update(prompt_index=index,wall_s=wall)
                if paths:
                    chunks = []
                    for j,path in enumerate(paths):
                        chunk, offsets[j] = trace_chunk(path,offsets[j])
                        chunks.append(chunk)
                    row["oracle"] = oracle.audit(*chunks,cold=False)
                if profiling:
                    prev_moe = extend_profile_snapshot(prev_moe, logs())
                rows.append(row)
                print(phase,rep,k,p,index,row["validated_tps"],flush=True)
            result = dict(phase=phase,rep=rep,startup=config,requests=rows)
            if profiling:
                prefs = ET.fromstring(app("cat /data/user/0/"+PKG+"/shared_prefs/hexora_auth.xml"))
                token = prefs.findtext("./string[@name='device_token']")
                require(token,"missing bridge token")
                raw_stop = post(bridge+"/qwen/stop",{"wait_ms":15000},{"X-Hexora-Token":token})
                stop_reply = (raw_stop.decode("utf-8","replace") if isinstance(raw_stop,(bytes,bytearray)) else str(raw_stop)).strip()
                check_stop(stop_reply, process)
                result["stop"] = dict(pid=process, response=stop_reply)
                for _ in range(20):
                    tail = logs()
                    if "adaptive-lookahead-summary:" in tail and "decode-split-summary:" in tail:
                        break
                    time.sleep(.25)
                prev_moe = extend_profile_snapshot(prev_moe, tail)
                result["profile"] = parse_profile_logcat("\n".join(prev_moe), k, dedup_identical=False)
                print("lookahead",rep,k,p,result["profile"]["lookahead"],flush=True)
            return result
        finally:
            stop()
            for path in paths:
                app("rm -f -- "+path)


def check_stop(reply, process):
    """Identifie l'arret du moteur : confirme, rattache au PID/generation et sans erreur."""
    require(isinstance(reply,str) and reply.startswith("arrêt terminé"),
            "engine stop not confirmed: " + str(reply)[:200])
    require("ERREURS" not in reply, "engine stop reported errors: " + reply[:200])
    require(": " in reply and " OK" in reply, "engine stop cleanup not OK: " + reply[:200])
    if "pid=" in reply:
        require(f"pid={process}" in reply, f"engine stop pid mismatch: {reply[:200]}")
    return reply


def check_reference(reference,index,row):
    sig = (row["model"], row["tokens_sha256"],
           bool(row.get("token_id_hash", False)))
    require(reference.setdefault(index,sig) == sig,
            f"token/model divergence P{index}")


def schedule(modes, phases, reps, indexes):
    for phase in phases:
        for rep in range(reps):
            for k,p in (modes if rep%2 == 0 else modes[::-1]):
                yield phase,rep,k,p,indexes[rep%len(indexes):]+indexes[:rep%len(indexes)]


def save(path,data):
    with tempfile.NamedTemporaryFile(mode="w",dir=path.parent,delete=False,encoding="utf-8") as f:
        json.dump(data,f,ensure_ascii=False,allow_nan=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,path)


def restore_state(path,meta,plan):
    doc = {"meta":meta,"sessions":[]}
    refs = {}
    if path.exists():
        require(meta.get("build") != "unspecified", "resume requires explicit --build identity")
        doc = json.loads(path.read_text(encoding="utf-8"))
        require(doc["meta"] == meta,"checkpoint mismatch; choose a fresh output")
        require(len(doc["sessions"]) <= len(plan),"too many sessions")
        for sess,(phase,rep,k,p,ids) in zip(doc["sessions"],plan):
            require((sess["phase"],sess["rep"],sess["startup"]) ==
                    (phase,rep,dict(n_max=k,p_min=p,window=expected_window(k,meta["window"]))) and
                    [r["prompt_index"] for r in sess["requests"]] == ids,"bad checkpoint order")
            if phase == "profile":
                require(not sess["profile"]["warnings"],"invalid saved profile")
            for row in sess["requests"]:
                tm = row.get("timings")
                require(isinstance(tm, dict) and positive_timing(tm.get("predicted_ms")),
                        "invalid saved timing")
                require(isinstance(row.get("tokens_sha256"), str)
                        and re.fullmatch(r"[0-9a-f]{64}", row["tokens_sha256"]),
                        "invalid saved token digest")
                require(type(tm.get("predicted_n")) is int and tm["predicted_n"] >= 2,
                        "invalid saved token count")
                require(positive_timing(row.get("native_tps"))
                        and positive_timing(row.get("validated_tps")),
                        "invalid saved throughput")
                n = tm["predicted_n"]; ms = tm["predicted_ms"]
                require(abs(row["native_tps"] - n*1000/ms) <= 1e-6*max(1.0, row["native_tps"])
                        and abs(row["validated_tps"] - (n-1)*1000/ms)
                            <= 1e-6*max(1.0, row["validated_tps"]),
                        "saved throughput does not match timings")
                check_reference(refs,row["prompt_index"],row)
                if phase == "profile" and meta["oracle"]:
                    require(len(row["oracle"]["layers"])==40,"incomplete saved oracle")
    return doc,refs



@contextlib.contextmanager
def campaign_lock():
    """Exclusive per-device lease: refuse concurrent campaigns, recover stale locks."""
    path = Path(tempfile.gettempdir()) / ("hx64-campaign-" + re.sub(r"[^A-Za-z0-9_.-]", "_", SERIAL) + ".lock")
    fd = None
    for attempt in range(2):
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.write(fd, (f"{os.getpid()} {time.time():.3f}\n").encode())
            break
        except FileExistsError:
            stale = False
            try:
                parts = path.read_text(encoding="utf-8").split()
                owner = int(parts[0])
                if owner == os.getpid():
                    stale = False
                else:
                    try:
                        os.kill(owner, 0)
                    except PermissionError:
                        stale = False
                    except OSError:
                        stale = True
            except (OSError, ValueError, IndexError):
                # Lock illisible/vide : considere comme perime apres un court delai.
                try:
                    stale = time.time() - path.stat().st_mtime > 5
                except OSError:
                    stale = True
            if stale and attempt == 0:
                try:
                    path.unlink()
                except FileNotFoundError:
                    pass
                continue
            raise RuntimeError("campaign already in progress for device (lock exists): " + str(path))
    if fd is None:
        raise RuntimeError("campaign lock unavailable: " + str(path))
    try:
        yield
    finally:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            parts = path.read_text(encoding="utf-8").split()
            if parts and parts[0] == str(os.getpid()):
                path.unlink()
        except OSError:
            pass


def run(args):
    if args.cmd == "offline":
        report = parse_profile_logcat(Path(args.log).read_text(encoding="utf-8"),args.n_max)
        print(json.dumps(report,indent=2))
        return int(bool(report["warnings"]))
    single = args.cmd == "profile"
    indexes = [args.prompt_index] if single else list(range(10))
    modes = [(args.n_max,args.p_min)] if single else [(k,p) for k in args.nmax for p in args.pmin]
    modes.sort(key=lambda m:m!=(3,.70))
    phases = ["profile"] if single else (["profile","speed"] if args.phase=="both" else [args.phase])
    reps = 1 if single else args.reps
    require(all(i in range(10) for i in indexes) and reps>0 and args.max_tokens>=2,"invalid dimensions")
    require(len(set(modes))==len(modes) and all(1<=k<=5 and 0<=p<=1 for k,p in modes),"invalid modes")
    require(not args.oracle or "profile" in phases,"oracle requires profile phase")
    plan = list(schedule(modes,phases,reps,indexes))
    meta = dict(schema=5,serial=SERIAL,modes=[list(m) for m in modes],phases=phases,reps=reps,
                prompts=PROMPTS,indexes=indexes,max_tokens=args.max_tokens,window=args.window,
                oracle=args.oracle,build=args.build,endpoint="auto")
    path = Path(args.out) if args.out else None
    if path:
        require(not path.is_symlink(),"output symlink refused")
        path.parent.mkdir(parents=True,exist_ok=True)
        doc,reference = restore_state(path,meta,plan)
    else:
        doc,reference = dict(meta=meta,sessions=[]),{}
    pending = plan[len(doc["sessions"]):]
    if pending:
      with campaign_lock():
        require(adb("shell","getprop","ro.product.model")=="CPH2747","wrong device")
        require(read(DEBUG_ENV) is None,"existing debug_env.properties preserved")
        with ports() as urls:
            try:
                for step in pending:
                    result = session(urls,args,*step,reference)
                    if result.get("profile",{}).get("warnings"):
                        if path:
                            save(path.with_name(path.name+".rejected-"+uuid.uuid4().hex),result)
                        raise ValueError(result["profile"]["warnings"])
                    doc["sessions"].append(result)
                    if path:
                        save(path,doc)
            finally:
                start(urls[0])
    summary = {}
    for phase in phases:
        for k,p in modes:
            rows = [r for s in doc["sessions"] if s["phase"]==phase and
                    (s["startup"]["n_max"],s["startup"]["p_min"])==(k,p) for r in s["requests"]]
            summary[f"{phase}/{k}/{p}"] = dict(window=expected_window(k,args.window),n=len(rows),**{
                key:statistics.median(r[key] for r in rows) for key in ("native_tps","validated_tps")})
            if phase == "profile":
                profiles = [s["profile"]["lookahead"] for s in doc["sessions"]
                            if s["phase"] == phase and s["startup"]["n_max"] == k
                            and s["startup"]["p_min"] == p]
                totals = {field:sum(v[field] for v in profiles) for field in PF}
                totals["pf_hit_pct"] = (100*min(totals["pf_pub"],totals["pf_used"])/totals["pf_pub"]
                                        if totals["pf_pub"] else None)
                summary[f"{phase}/{k}/{p}"]["session_totals_including_warmup"] = totals
    doc["summary"] = summary
    if path:
        save(path,doc)
    print(json.dumps(doc if single else summary,indent=2))


def main():
    global ADB,SERIAL
    ap = argparse.ArgumentParser()
    ap.add_argument("--adb",default=ADB)
    ap.add_argument("--serial",default=SERIAL)
    sub = ap.add_subparsers(dest="cmd",required=True)
    offline = sub.add_parser("offline")
    offline.add_argument("log",help="one PID and one session only")
    offline.add_argument("--n-max",type=int,default=3)
    p = sub.add_parser("profile")
    p.add_argument("--n-max",type=int,default=3)
    p.add_argument("--p-min",type=float,default=.70)
    p.add_argument("--prompt-index",type=int,default=0)
    p.add_argument("--out")
    c = sub.add_parser("campaign")
    c.add_argument("--out",required=True)
    c.add_argument("--nmax",type=lambda s:list(map(int,s.split(","))),default="2,3,4,5")
    c.add_argument("--pmin",type=lambda s:list(map(float,s.split(","))),default="0.60,0.65,0.70,0.75,0.80")
    c.add_argument("--phase",choices=["profile","speed","both"],default="both")
    c.add_argument("--reps",type=int,default=6)
    for parser in (c,p):
        parser.add_argument("--oracle",action="store_true")
        parser.add_argument("--max-tokens",type=int,default=128)
        parser.add_argument("--window",type=int,default=None,help="Require fixed W instead of K2=80, K3-5=76")
        parser.add_argument("--build",default="unspecified",help="build/model fingerprint for resume")
    args = ap.parse_args()
    ADB,SERIAL = args.adb,args.serial
    return run(args)


if __name__=="__main__":
    raise SystemExit(main())
