"""Replay ordered Qwen4 routes with the exact native Cache::reserve implementation."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile

from hx47_compare import ARMS, check, trace

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ("hits", "cross", "evictions", "bytes")


def read_capture(path):
    raw = Path(path).read_bytes()
    check(raw.endswith(b"\n"), "truncated capture")
    lines = raw.decode("ascii").splitlines()
    magic, arm_id, capacity, policy = lines[0].split()
    check(magic == "HX47T1" and 1 <= int(arm_id) <= 5, "invalid header")
    arm, slots, multi = ARMS[int(arm_id)-1], int(capacity), int(policy)
    check(2 <= slots <= 320 and multi in (0, 1), "invalid configuration")
    layouts = [{} for _ in range(40)]
    inverse = [{} for _ in range(40)]
    stream, counts, widths, routes = [], [], [], []
    last = -1
    # Dedicated stage validator checks HX47S records. Preserve old route reader.
    it = (line for line in lines[1:] if not line.startswith("HX47S "))

    def take():
        line = next(it, None)
        check(line is not None, "incomplete target graph")
        return line

    def event(tag, epoch, layer):
        line = take()
        check(line.startswith(tag + " "), "missing " + tag)
        fields = dict(re.findall(r"(\w+)=([^\s]+)", line))
        check(int(fields["epoch"]) == epoch and int(fields["layer"]) == layer, "event order")
        return fields

    for start in it:
        prefix, epoch, rows = start.split()
        epoch, rows = int(epoch), int(rows)
        check(prefix == "BEGIN" and last < epoch < 2**64 and rows in (1, 2), "bad frame")
        last = epoch
        widths.append(rows)
        for layer in range(40):
            profile = event("HX47P", epoch, layer)
            if arm != "htp":
                check(int(profile["slots"]) == slots, "unexpected capacity")
                counts.append(tuple(int(profile[k]) for k in FIELDS))
            if arm == "oracle":
                for row in range(rows):
                    check(int(event("HX47O", epoch, layer)["row"]) == row, "oracle row")
            values = [epoch, layer, rows]
            for row in range(rows):
                line = take()
                words = line.split()
                check(len(words) == 11 and words[:3] == ["ROUTE", str(layer), str(row)], "route order")
                seen = set()
                for word in words[3:]:
                    logical, physical, bits = word.split(":")
                    i, p = int(logical), int(physical)
                    check(0 <= i < 256 and 0 <= p < 256 and i not in seen, "invalid top eight")
                    check(re.fullmatch("[0-9a-f]{8}", bits) and
                          math.isfinite(struct.unpack(">f", bytes.fromhex(bits))[0]), "invalid weight")
                    check(layouts[layer].setdefault(i, p) == p and
                          inverse[layer].setdefault(p, i) == i, "expert layout changed")
                    seen.add(i)
                    values.append(p)
                routes.append(line)
            stream.append(" ".join(map(str, values)))
        check(take() == f"END {epoch}", "incomplete epoch")
    stats = trace(arm, lines, widths, multi)
    return dict(arm=arm, slots=slots, multi=multi, widths=widths, routes=routes,
                counts=counts, profile=stats, stream="\n".join(stream)+"\n")


def simulate(exe, capture, full, multi):
    result = subprocess.run([str(exe), "full" if full else "split", "multi" if multi else "single"],
                            input=capture["stream"], text=True, capture_output=True, check=True)
    records = [tuple(map(int, row.split())) for row in result.stdout.splitlines()]
    check(len(records) == 40*len(capture["widths"]), "replay length")
    return records


def replay(capture, oracle=None, manifest=None):
    if manifest is not None:
        check(manifest["ok"] is True and manifest["dflash2"] is True and
              manifest["target_rows"] == capture["widths"], "independent target telemetry mismatch")
    if oracle is not None:
        check(oracle["arm"] == "oracle" and oracle["widths"] == capture["widths"] and
              oracle["routes"] == capture["routes"], "oracle routing or weight mismatch")
    arm = capture["arm"]
    out = dict(arm=arm, target_batches=len(capture["widths"]), rows=sum(capture["widths"]),
               rows2_batches=capture["widths"].count(2), profiler=capture["profile"],
               external_dflash2_check=manifest is not None, replay_6_plus_2={})
    ref = oracle if oracle is not None else capture if arm == "oracle" else None
    out["oracle"] = ref["profile"] if ref is not None else None
    with tempfile.TemporaryDirectory() as tmp:
        for size in sorted({32,80,160,capture["slots"]}):
            exe = Path(tmp)/str(size)
            subprocess.run([os.environ.get("CXX","c++"), "-std=c++17", "-O2",
                            "-DHX47_CACHE_SLOTS="+str(size), "-I"+str(ROOT/"src"),
                            str(ROOT/"tools"/"hx47_replay.cpp"), "-o", str(exe)], check=True)
            if size == capture["slots"] and arm != "htp":
                actual = simulate(exe, capture, arm in ("gpu","oracle"), capture["multi"])
                check(actual == capture["counts"], "native profiler disagrees with cache replay")
                out["native_cache_verified"] = True
            if size not in (32,80,160):
                continue
            single, multi = [simulate(exe, capture, False, flag) for flag in (False,True)]
            baseline = sum(x[3] for x in single)
            totals = dict(zip(FIELDS, map(sum,zip(*multi))))
            totals["single_bytes"] = baseline
            totals["saved_pct"] = 100*(1-totals["bytes"]/baseline)
            totals["bytes_by_layer"] = [sum(x[3] for x in multi[l::40]) for l in range(40)]
            out["replay_6_plus_2"][size] = totals
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("--oracle", type=Path)
    parser.add_argument("--telemetry", type=Path, help="independent target_rows, dflash2 and ok JSON")
    args = parser.parse_args()
    report = replay(read_capture(args.capture), read_capture(args.oracle) if args.oracle else None,
                    json.loads(args.telemetry.read_text()) if args.telemetry else None)
    print(json.dumps(report, indent=2))
    if report["oracle"] and report["oracle"]["unequal"]:
        raise SystemExit(2)
