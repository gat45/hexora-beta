"""HX64 isolated CPH2747 A/B. No backup recovery or replacement."""
import argparse
import base64
import json
import math
from pathlib import Path
import re
import shlex
import socket
import statistics
import subprocess
import time
import urllib.request
import uuid

from hx64_window import expected_window
import cache_oracle as co

BASE = "k3p70"
MATRIX = [BASE] + [f"k{k}p{p}" for k in (2,3,4,5) for p in (60,65,70,75,80)
                   if (k,p) != (3,70)]
TRACES = ("HEXORA_ROUTE_TRACE", "HEXORA_HX47_TRACE_FILE", "HEXORA_PAGER_TRACE")


def settings(mode, profile, tag):
    co.require(mode in MATRIX, "unknown mode")
    env = dict(HEXORA_CONTEXT_SIZE=16384, HEXORA_HX64_MODE=2 if profile else 1,
               HEXORA_HX64_K=mode[1], HEXORA_DRAFT_P_MIN="0."+mode[3:])
    if profile:
        env.update(HEXORA_WARM_PROFILE=1, LLAMA_MOE_CHUNK_TRACE=1)
        for key in TRACES:
            env[key] = f"/data/user/0/{co.PKG}/files/{tag}-{key}"
    return env


def validate(resp, expected, mode, profile, window):
    result = co.validate_tokens(resp, 128)
    t = result["timings"]
    co.require(t.get("draft_accounting_version") == 2 and math.isfinite(t["predicted_ms"]),
               "requires v2 timing")
    if expected is not None:
        co.require(result["tokens"] == expected["tokens"] and result["model"] == expected["model"],
                   "token or model divergence")
    h = t["hx64"]
    co.require(h["profile"] is profile and not h["failures"] and h["context"] == 16384
               and h["window"] == window and h["cap"] == int(mode[1])
               and abs(h["p_min"] - int(mode[3:])/100) < .00001, "configuration or mixed batch")
    result["native_tps"] = 128000 / t["predicted_ms"]
    result["acceptance"] = t["draft_n_accepted"] / t["draft_n"]
    if profile:
        co.require(h["missing_io"] == 0, "missing I/O telemetry")
        buckets = {}
        for kind, label in enumerate(("plain","verify","replay")):
            co.require(h["calls"][kind][7] == 0, "unsupported width")
            for width in range(1,7):
                n = h["calls"][kind][width]
                if not n:
                    continue
                host, sync, wait, size = (h[key][kind][width] for key in
                                           ("decode_us","sync_us","wait_ns","bytes"))
                co.require(min(host,sync,wait,size) >= 0, "counter reset")
                buckets[f"{label}_{width}"] = dict(n=n, target_ms=(host+sync)/1000/n,
                    sync_ms=sync/1000/n, io_wait_ms=wait/1e6/n, read_bytes=size/n)
        co.require(sum(h["calls"][1]) == t["draft_steps"] and
                   sum(h["calls"][2]) == t["draft_checkpoint_restores"], "incomplete graph capture")
        result["graphs"] = buckets
    return result


def campaign(modes):
    for phase in ("profile", "speed"):
        for rep in range(6):
            for mode in (modes if rep % 2 == 0 else modes[::-1]):
                yield phase, rep, mode


def summarize(totals, fixed=None):
    rows = {}
    for key, values in totals.items():
        phase, mode = key.split("/")
        ref = totals[phase+"/"+BASE]["validated"]
        v = values["validated"]
        co.require(len(v) == len(ref) == 60, "incomplete campaign")
        window = expected_window(int(mode[1]), fixed)
        same = window == expected_window(3, fixed)
        rows[key] = dict(window=window, same_window_as_baseline=same, n=len(v), validated_median=statistics.median(v),
                         native_median=statistics.median(values["native"]),
                         paired_gain_pct=statistics.median(100*(a/b-1) for a,b in zip(v,ref)) if same else None)
    return rows


def run(args):
    adb = [args.adb, "-s", args.serial]

    def call(*cmd, data=None):
        return subprocess.run(adb + list(cmd), input=data, capture_output=True,
                              check=True, timeout=90).stdout

    def app(cmd):
        return call("shell", "run-as " + co.PKG + " sh -c " + shlex.quote(cmd))

    def pid():
        value = call("shell", "pidof", co.PKG + ":qwen").decode().strip()
        co.require(value.isdigit(), "expected one engine PID")
        return value

    co.require(call("shell", "getprop", "ro.product.model").strip() == b"CPH2747", "device")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=False)
    reference = {}
    totals = {}
    graphs = {}
    stages = {}
    modes = MATRIX if args.full else [BASE,"k2p70","k4p70","k5p70"]
    if args.baseline_only:
        modes = [BASE]
    for phase, rep, mode in campaign(modes):
        dest = out / phase / str(rep) / mode
        dest.mkdir(parents=True)
        tag = "hx64-" + uuid.uuid4().hex
        profile = phase == "profile"
        env = settings(mode, profile, tag)
        raw = "".join(f"{k}={v}\n" for k,v in env.items()).encode()
        encoded = base64.b64encode(raw).decode("ascii")
        traces = ["files/" + tag + "-" + k for k in TRACES] if profile else []
        port = None
        for path in [co.ENV, *traces]:
            app(f"test ! -e {path} && test ! -L {path}")
        call("shell", "am", "force-stop", co.PKG)
        owned = False
        try:
            app(f"set -Ce; umask 077; test ! -L {co.ENV}; printf %s {encoded} | base64 -d > {co.ENV}")
            owned = True
            co.require(app("cat "+co.ENV).replace(b"\r\n",b"\n") == raw, "env mismatch")
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            candidate = str(sock.getsockname()[1])
            sock.close()
            call("forward", "--no-rebind", "tcp:" + candidate, "tcp:8080")
            port = candidate
            co.require(port.isdigit(), "adb forward")
            call("shell", "am", "start", "-n", co.PKG + "/.MainActivity")
            for _ in range(240):
                try:
                    key = app("cat files/backend/qwen_api.key").decode().strip().splitlines()[-1]
                    auth = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
                    base = "http://127.0.0.1:" + port
                    with urllib.request.urlopen(urllib.request.Request(base + "/health", headers=auth),
                                                timeout=2) as res:
                        if res.status == 200:
                            break
                except (OSError, IndexError, subprocess.CalledProcessError):
                    pass
                time.sleep(.5)
            else:
                raise TimeoutError("engine startup")
            process = pid()
            offsets = [int(app("if test -f "+p+"; then wc -c < "+p+"; else echo 0; fi")) for p in traces]
            for i in [4,0,1,2,3,5,6,7,8,9]:
                body = dict(prompt=co.PROMPTS[i], n_predict=128, temperature=0, seed=42,
                            stream=False, return_tokens=True, cache_prompt=False, ignore_eos=True)
                req = urllib.request.Request(base + "/completion", json.dumps(body).encode(), auth)
                with urllib.request.urlopen(req, timeout=300) as res:
                    resp = json.load(res)
                (dest / f"p{i}.json").write_text(json.dumps(resp))
                co.require(pid() == process and resp["prompt"] == body["prompt"], "PID/prompt")
                result = validate(resp, reference.get(i), mode, profile, expected_window(int(mode[1]), args.window))
                reference.setdefault(i, result)
                if profile:
                    captures = []
                    for j, p in enumerate(traces):
                        encoded = app(f"tail -c +{offsets[j]+1} {p} | base64")
                        chunk = base64.b64decode(re.sub(rb"\s+", b"", encoded))
                        offsets[j] += len(chunk)
                        (dest / f"p{i}-{j}.trace").write_bytes(chunk)
                        captures.append(chunk.decode("utf-8", "replace"))
                    result["oracle"] = co.audit(*captures, cold=False)
                    t = result["timings"]
                    h = t["hx64"]
                    for field in ("draft_us","sample_us","restore_us","trim_us"):
                        stages.setdefault(mode+"/"+field, []).append(h[field]/1000)
                    stages.setdefault(mode+"/logical_step_ms", []).append(t["draft_step_ms_avg"])
                    for name, row in result["graphs"].items():
                        group = graphs.setdefault(mode+"/"+name, {"calls":0})
                        group["calls"] += row["n"]
                        for field in ("target_ms","sync_ms","io_wait_ms","read_bytes"):
                            group[field] = group.get(field,0) + row[field]*row["n"]
                (dest / f"p{i}-metrics.json").write_text(json.dumps(result))
                bucket = totals.setdefault(phase + "/" + mode, {"validated": [], "native": []})
                bucket["validated"].append(result["validated_tps"])
                bucket["native"].append(result["native_tps"])
                print(phase, rep, mode, i, result["validated_tps"], result["native_tps"], flush=True)
        finally:
            call("shell", "am", "force-stop", co.PKG)
            if owned and app("cat "+co.ENV).replace(b"\r\n",b"\n") == raw:
                app("rm -- "+co.ENV)
            for path in traces:
                app("rm -f -- "+path)
            if port and port.isdigit():
                call("forward", "--remove", "tcp:"+port)
    for group in graphs.values():
        for key in ("target_ms","sync_ms","io_wait_ms","read_bytes"):
            group[key] /= group["calls"]
    report = dict(weighted_means_per_call=graphs,
                  median_request_ms={k.replace("_us","_ms"):statistics.median(v) for k,v in stages.items()})
    (out/"profile.json").write_text(json.dumps(report, indent=2))
    summary = summarize(totals, args.window)
    (out/"summary.json").write_text(json.dumps(summary, indent=2))
    print(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--window", type=int, default=None, help="Require a fixed W instead of K2=80, K3-5=76")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--full", action="store_true")
    group.add_argument("--baseline-only", action="store_true")
    run(parser.parse_args())
