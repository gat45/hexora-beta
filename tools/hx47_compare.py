"""Compare single-request traces. Never infer validated tokens from SSE events."""
import json
import math
import re
import sys
from pathlib import Path
from statistics import median

ARMS = ("htp", "gpu", "serial", "parallel", "oracle")


def check(ok, why):
    if not ok:
        raise ValueError(why)


def trace(arm, lines, expected, cache=None):
    events, diffs = {}, {}
    for line in lines:
        check(not re.search(r"step-error|HX47 drained|invalid batch flight", line), line)
        m = re.search(r"\bHX47([PO]) ", line)
        if not m:
            continue
        d = dict(re.findall(r"(\w+)=([^\s]+)", line[m.end():]))
        key = (int(d["epoch"]), int(d["layer"]))
        if m[1] == "P":
            check(int(d["arm"]) == ARMS.index(arm)+1, "wrong arm")
            check(key not in events, "duplicate profile")
            events[key] = {k: int(d[k]) for k in ("rows", "window_us", "wait_us", "gpu_us", "bytes", "kernel_ns")}
            if cache is not None and arm != "htp":
                check(int(d["cache"]) == cache, "wrong cache policy")
                q = events[key]
                q.update({k: int(d[k]) for k in ("hits", "cross", "evictions", "slots")})
                requests = q["rows"] * (8 if arm in ("gpu", "oracle") else 2)
                check(q["cross"] <= q["hits"] <= requests, "invalid cache reuse")
                check(q["bytes"] == (requests-q["hits"])*1769472, "record accounting")
                check(q["evictions"] <= requests-q["hits"], "invalid evictions")
                check(cache or not q["cross"], "cross-epoch hit in single-layer run")
            check((events[key]["kernel_ns"] > 0) == (arm != "htp"), "missing GPU events or contaminated HTP reference")
            check(all(v >= 0 for v in events[key].values()), "invalid counters")
        else:
            slot = key + (int(d["row"]),)
            check(slot not in diffs, "duplicate oracle")
            diffs[slot] = (int(d["unequal"]), float(d["max_abs"]), float(d["rel_l2"]))
            check(all(math.isfinite(x) and x >= 0 for x in diffs[slot]), "invalid diff")
    check(expected and 2 in expected and all(x in (1, 2) for x in expected), "missing rows=2")
    epochs = sorted({k[0] for k in events})
    check(len(epochs) == len(expected), "missing or extra target batches")
    wanted = {(e, layer): n for e,n in zip(epochs, expected) for layer in range(40)}
    check({k:v["rows"] for k,v in events.items()} == wanted, "incomplete layer coverage")
    result = {k: sum(d[k] for d in events.values()) for k in ("wait_us", "gpu_us", "window_us", "bytes", "kernel_ns")}
    if cache is not None and arm != "htp":
        slots = {v["slots"] for v in events.values()}
        check(len(slots)==1 and 2 <= min(slots) <= 320, "slot capacity")
        result["slots"] = min(slots)
        for k in ("hits", "cross", "evictions"):
            result[k] = sum(v[k] for v in events.values())
    if arm == "oracle":
        check(set(diffs) == {(e,l,r) for (e,l),n in wanted.items() for r in range(n)}, "missing oracle")
        result["unequal"] = sum(x[0] for x in diffs.values())
        result["max_abs"] = max(x[1] for x in diffs.values())
        result["max_rel_l2"] = max(x[2] for x in diffs.values())
    else:
        check(not diffs, "unexpected oracle")
    return result


def compare(path, cache=None):
    trials = json.loads(path.read_text())
    check(trials, "no trials")
    rates = {a: [] for a in ARMS[:-1]}
    reports = []
    for trial in trials:
        check(set(trial) == set(ARMS), "need five arms")
        ref = trial["htp"]
        check(len(ref["tokens"]) > 1 and ref["case"], "empty reference")
        for arm in ARMS:
            r = trial[arm]
            check(r["case"] == ref["case"] and r["tokens"] == ref["tokens"], "case or validated tokens differ")
            check(r["dflash2"] is True and r["ok"] is True, "failed run or draft disabled")
            stats = trace(arm, (path.parent / r["log"]).read_text().splitlines(), r["target_rows"], cache)
            reports.append(dict(arm=arm, **stats))
            if arm != "oracle":
                us = r["decode_us"]
                check(math.isfinite(us) and us > 0, "invalid decode duration")
                rates[arm].append((len(r["tokens"])-1)*1e6/us)
    exact = all(x["unequal"] == 0 for x in reports if x["arm"] == "oracle")
    speed = {a: median(v) for a,v in rates.items()}
    return dict(exact_routed_oracle=exact, trials=len(trials), profiles=reports,
                measured_tps=speed, relative_pct_vs_htp={a:100*(v/speed["htp"]-1) for a,v in speed.items()})


if __name__ == "__main__":
    report = compare(Path(sys.argv[1]))
    print(json.dumps(report, indent=2))
    sys.exit(0 if report["exact_routed_oracle"] else 2)
