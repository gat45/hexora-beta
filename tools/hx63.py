"""HX63 isolated CPH2747 A/B. No backup recovery or replacement."""
import argparse
import base64
import hashlib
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

import cache_oracle as co

MODES = ("fixed", "entropy", "ufs", "both")
TRACES = ("HEXORA_ROUTE_TRACE", "HEXORA_HX47_TRACE_FILE", "HEXORA_PAGER_TRACE")


def settings(mode, q, profile, tag):
    entropy = mode in ("entropy", "both")
    ufs = mode in ("ufs", "both")
    depth = q if ufs else 0
    env = dict(item.split("=", 1) for item in co.build_env("c0"))
    for name in TRACES:
        del env[name]
        if profile:
            env[name] = f"/data/user/0/{co.PKG}/files/{tag}-{name}"
    env.update(HEXORA_HX63_ENTROPY=int(entropy), HEXORA_HX63_UFS=depth,
               LLAMA_MOE_LOOKAHEAD_PREFETCH=int(ufs), LLAMA_MOE_PREFETCH_MAX_ROWS=4,
               LLAMA_MOE_PREFETCH_READ=depth, LLAMA_MOE_PREFETCH_QUEUE=q,
               LLAMA_MOE_PREFETCH_WORKERS=q, LLAMA_MOE_CHUNK_TRACE=int(profile),
               HEXORA_WARM_PROFILE=int(profile), LLAMA_SPEC_ADAPTIVE=0,
               LLAMA_SPEC_FIXED_PLAN=0, LLAMA_SPEC_IO_ADAPTIVE=0,
               LLAMA_SPEC_ADAPTIVE_LEN=0, HEXORA_DRAFT_P_MIN="0.70")
    runtime = json.loads(co.build_runtime("c0", 132 - depth))
    runtime.update(prefetch=depth, draft_n_max=3, draft_p_min=.70, spec_io_adaptive=False)
    return env, runtime


def validate(resp, expected):
    result = co.validate_tokens(resp, 128)
    t = result["timings"]
    co.require(t.get("draft_accounting_version") == 2 and math.isfinite(t["predicted_ms"]),
               "requires v2 timing")
    if expected is not None:
        co.require(result["tokens"] == expected["tokens"] and result["model"] == expected["model"],
                   "token or model divergence")
    result["native_tps"] = 128000 / t["predicted_ms"]
    return result


def campaign():
    for phase in ("profile", "speed"):
        for rep in range(6):
            for mode in (MODES if rep % 2 == 0 else MODES[::-1]):
                yield phase, rep, mode


def run(args):
    adb = [args.adb, "-s", args.serial]

    def call(*cmd, data=None):
        return subprocess.run(adb + list(cmd), input=data, capture_output=True,
                              check=True, timeout=90).stdout

    def app(cmd):
        return call("shell", "run-as " + co.PKG + " sh -c " + shlex.quote(cmd))

    def same_config(got, data):
        return got.replace(b"\r\n", b"\n") == data.replace(b"\r\n", b"\n")

    def read_optional(path):
        present = app(f"if test -e {path}; then echo 1; else echo 0; fi").strip()
        co.require(present in (b"0", b"1"), "config existence probe")
        return app("cat " + path).replace(b"\r\n", b"\n") if present == b"1" else None

    def write_file(path, data):
        b64 = base64.b64encode(data).decode("ascii")
        if not b64:
            app(f": > {path}")
            return
        for i in range(0, len(b64), 400):
            chunk = b64[i:i+400]
            redir = ">" if i == 0 else ">>"
            app(f"umask 077; printf %s {chunk} | base64 -d {redir} {path}")

    def stop_app():
        call("shell", "am", "force-stop", co.PKG)
        for _ in range(20):
            if not call("shell", "pidof", co.PKG + ":qwen").strip():
                return
            time.sleep(.25)

    def restore(originals):
        for path, data in originals.items():
            if data is None:
                app("rm -f -- " + path)
            else:
                write_file(path, data)
                co.require(same_config(app("cat " + path), data), "original config restore")

    def pid():
        value = call("shell", "pidof", co.PKG + ":qwen").decode().strip()
        co.require(value.isdigit(), "expected one engine PID")
        return value

    co.require(call("shell", "getprop", "ro.product.model").strip() == b"CPH2747", "device")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=False)
    reference = {}
    totals = {}
    originals = {path: read_optional(path) for path in (co.ENV, co.RUNTIME)}
    (out / "original-configs.json").write_text(json.dumps({
        path: (None if data is None else {
            "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        for path, data in originals.items()}, indent=2))
    try:
        for phase, rep, mode in campaign():
            if rep >= args.reps or phase not in args.phases or mode not in args.modes:
                continue
            dest = out / phase / str(rep) / mode
            dest.mkdir(parents=True)
            tag = "hx63-" + uuid.uuid4().hex
            profile = phase == "profile"
            env, runtime = settings(mode, args.q, profile, tag)
            configs = {co.ENV: "".join(f"{k}={v}\n" for k,v in env.items()).encode(),
                       co.RUNTIME: json.dumps(runtime).encode()}
            traces = ["files/" + tag + "-" + k for k in TRACES] if profile else []
            port = None
            for path in traces:
                app(f"test ! -e {path} && test ! -L {path}")
            stop_app()
            try:
                for path, data in configs.items():
                    write_file(path, data)
                    co.require(same_config(app("cat " + path), data), "config changed")
                sock = socket.socket()
                sock.bind(("127.0.0.1", 0))
                port = str(sock.getsockname()[1])
                sock.close()
                call("forward", "tcp:" + port, "tcp:8080")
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
                log = call("shell", "logcat", "-d", "--pid=" + process).decode(errors="replace")
                depth = runtime["prefetch"]
                co.require(re.search(r"MoE memory plan:.*\bW=132\b", log),
                           "MoE window budget 132 not confirmed")
                co.require(re.search(r"expert configuration: cache=\d+ prefetch=" + str(depth) + r"\b", log),
                           "prefetch not confirmed")
                if depth:
                    co.require(f"HX63 UFS reads={depth} jobs={depth} workers={depth}" in log, "UFS budget")
                offsets = [int(app("if test -f "+p+"; then wc -c < "+p+"; else echo 0; fi")) for p in traces]
                for i in [4,0,1,2,3,5,6,7,8,9]:
                    body = dict(prompt=co.PROMPTS[i], n_predict=128, temperature=0, seed=42,
                                stream=False, return_tokens=True, cache_prompt=False, ignore_eos=True)
                    req = urllib.request.Request(base + "/completion", json.dumps(body).encode(), auth)
                    with urllib.request.urlopen(req, timeout=300) as res:
                        resp = json.load(res)
                    (dest / f"p{i}.json").write_text(json.dumps(resp))
                    co.require(pid() == process and resp["prompt"] == body["prompt"], "PID/prompt")
                    result = validate(resp, reference.get(i))
                    reference.setdefault(i, result)
                    if i == 4 and env["HEXORA_HX63_ENTROPY"]:
                        log = call("shell", "logcat", "-d", "--pid=" + process)
                        co.require(b"HX63 entropy active" in log, "inactive selector/cache counters")
                    if profile:
                        captures = []
                        for j, p in enumerate(traces):
                            encoded = app(f"tail -c +{offsets[j]+1} {p} | base64")
                            chunk = base64.b64decode(re.sub(rb"\s+", b"", encoded))
                            offsets[j] += len(chunk)
                            (dest / f"p{i}-{j}.trace").write_bytes(chunk)
                            captures.append(chunk.decode("utf-8", "replace"))
                        result["oracle"] = co.audit(*captures, cold=False)
                    (dest / f"p{i}-metrics.json").write_text(json.dumps(result))
                    bucket = totals.setdefault(phase + "/" + mode, {"validated": [], "native": []})
                    bucket["validated"].append(result["validated_tps"])
                    bucket["native"].append(result["native_tps"])
                    print(phase, rep, mode, i, result["validated_tps"], result["native_tps"], flush=True)
            finally:
                stop_app()
                restore(originals)
                for path in traces:
                    app("rm -f -- " + path)
                if port and port.isdigit():
                    call("forward", "--remove", "tcp:" + port)
    finally:
        stop_app()
        restore(originals)
    summary = {k: dict(n=len(v["validated"]),
                       median=statistics.median(v["validated"]),
                       minimum=min(v["validated"]),
                       median_native=statistics.median(v["native"]),
                       minimum_native=min(v["native"])) for k, v in totals.items()}
    (out / "summary.json").write_text(json.dumps(summary, indent=2))
    print(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--q", type=int, choices=[1,2,4], default=2)
    parser.add_argument("--reps", type=int, choices=range(1,7), default=6)
    parser.add_argument("--phases", default="profile,speed")
    parser.add_argument("--modes", default=",".join(MODES))
    args = parser.parse_args()
    args.phases = {p for p in args.phases.split(",") if p}
    if not args.phases <= {"profile", "speed"}:
        parser.error("invalid --phases")
    args.modes = {m for m in args.modes.split(",") if m}
    if not args.modes <= set(MODES):
        parser.error("invalid --modes")
    run(args)
