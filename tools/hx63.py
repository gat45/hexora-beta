"""HX63 isolated CPH2747 A/B. No backup recovery or replacement."""
import argparse
import json
import math
from pathlib import Path
import re
import shlex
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

    def app(cmd, data=None):
        return call("shell", "-T", "run-as " + co.PKG + " sh -c " + shlex.quote(cmd), data=data)

    def pid():
        value = call("shell", "pidof", co.PKG + ":qwen").decode().strip()
        co.require(value.isdigit(), "expected one engine PID")
        return value

    co.require(call("shell", "getprop", "ro.product.model").strip() == b"CPH2747", "device")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=False)
    reference = {}
    totals = {}
    for phase, rep, mode in campaign():
        dest = out / phase / str(rep) / mode
        dest.mkdir(parents=True)
        tag = "hx63-" + uuid.uuid4().hex
        profile = phase == "profile"
        env, runtime = settings(mode, args.q, profile, tag)
        configs = {co.ENV: "".join(f"{k}={v}\n" for k,v in env.items()).encode(),
                   co.RUNTIME: json.dumps(runtime).encode()}
        owned = {}
        traces = ["files/" + tag + "-" + k for k in TRACES] if profile else []
        port = None
        # Reject any existing config, including dangling links. Never walk backup paths.
        for path in [*configs, *traces]:
            app(f"test ! -e {path} && test ! -L {path}")
        call("shell", "am", "force-stop", co.PKG)
        try:
            for path, data in configs.items():
                app(f"set -Ce; umask 077; test ! -L {path}; cat > {path}", data)
                owned[path] = data
                co.require(app("cat " + path) == data, "config changed")
            port = call("forward", "tcp:0", "tcp:8080").decode().strip()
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
            co.require(re.search(r"expert configuration: cache=" + str(132-depth) + r" prefetch=" + str(depth) + r"\b", log),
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
                        chunk = app(f"tail -c +{offsets[j]+1} {p}")
                        offsets[j] += len(chunk)
                        (dest / f"p{i}-{j}.trace").write_bytes(chunk)
                        captures.append(chunk.decode())
                    result["oracle"] = co.audit(*captures, cold=False)
                (dest / f"p{i}-metrics.json").write_text(json.dumps(result))
                totals.setdefault(phase + "/" + mode, []).append(result["validated_tps"])
                print(phase, rep, mode, i, result["validated_tps"], flush=True)
        finally:
            call("shell", "am", "force-stop", co.PKG)
            for path, data in owned.items():
                if app("cat " + path) == data:
                    app("rm -- " + path)
            for path in traces:
                app("rm -f -- " + path)
            if port and port.isdigit():
                call("forward", "--remove", "tcp:" + port)
    summary = {k: dict(n=len(v), median=statistics.median(v), minimum=min(v)) for k,v in totals.items()}
    (out / "summary.json").write_text(json.dumps(summary, indent=2))
    print(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--q", type=int, choices=[1,2,4], default=2)
    run(parser.parse_args())
