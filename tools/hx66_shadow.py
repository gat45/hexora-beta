#!/usr/bin/env python3
"""HX66 shadow CPU cost model offline (no engine modification).
Parse logcat [moe-ssd] step lines with interval_ms/tok/miss/span=1, fit
T_ms = c0 + c1*tok + c2*miss, report fit and temporal holdout errors.
Usage: python tools/hx66_shadow.py <logcat.txt> [--json]
"""
import json, math, re, statistics, sys


def parse(path):
    rows = []
    for line in open(path, encoding="utf-8", errors="ignore"):
        if "[moe-ssd]" not in line:
            continue
        body = line.split("[moe-ssd]", 1)[1].strip()
        m = re.match(r"(prefill|decode) #(\d+) tok=(\d+)", body)
        if not m:
            continue
        tok = int(m.group(3))
        def f(name):
            mm = re.search(r"\b" + name + r"=(-?[0-9.]+)", body)
            return float(mm.group(1)) if mm else None
        span = f("span")
        miss = f("miss")
        iv = f("interval_ms")
        if span == 1 and miss is not None and iv is not None and 1 <= tok <= 4:
            rows.append((tok, miss, iv))
    return rows


def fit(rows):
    x = statistics.mean(r[0] for r in rows)
    y = statistics.mean(r[1] for r in rows)
    z = statistics.mean(r[2] for r in rows)
    a = [r[0] - x for r in rows]
    b = [r[1] - y for r in rows]
    c = [r[2] - z for r in rows]
    dot = lambda u, v: math.fsum(i * j for i, j in zip(u, v))
    det = dot(a, a) * dot(b, b) - dot(a, b) ** 2
    if det <= 1e-9:
        return None
    u = (dot(a, c) * dot(b, b) - dot(b, c) * dot(a, b)) / det
    v = (dot(b, c) * dot(a, a) - dot(a, c) * dot(a, b)) / det
    c0 = z - u * x - v * y
    errs = [abs(u * r[0] + v * r[1] + c0 - r[2]) for r in rows]
    errs.sort()
    return {
        "n": len(rows), "const": c0, "per_tok": u, "per_miss": v,
        "rmse": math.sqrt(statistics.mean(e * e for e in
                          (u * r[0] + v * r[1] + c0 - r[2] for r in rows))),
        "mae": statistics.mean(errs),
        "p95": errs[min(len(errs) - 1, int(0.95 * len(errs)))],
    }


def main():
    path = sys.argv[1]
    rows = parse(path)
    if len(rows) < 8:
        raise SystemExit("insufficient steps")
    half = len(rows) // 2
    report = {"steps": len(rows), "apparent": fit(rows), "holdout": fit(rows[:half]),
              "step_ms": {"median": statistics.median(r[2] for r in rows),
                          "p95": sorted(r[2] for r in rows)[min(len(rows) - 1, int(0.95 * len(rows)))]}}
    # holdout error from first-half model on second half
    f = fit(rows[:half])
    if f:
        te = [abs(f["const"] + f["per_tok"] * r[0] + f["per_miss"] * r[1] - r[2]) for r in rows[half:]]
        te.sort()
        report["holdout_error"] = {"n": len(te), "mae": statistics.mean(te), "p95": te[min(len(te) - 1, int(0.95 * len(te)))]}
    if "--json" in sys.argv:
        print(json.dumps(report, indent=2))
    else:
        print("steps", report["steps"], "apparent", {k: round(v, 2) for k, v in report["apparent"].items()})
        print("holdout_coef", {k: round(v, 2) for k, v in report["holdout"].items()})
        print("holdout_error", {k: round(v, 2) for k, v in report["holdout_error"].items()})


if __name__ == "__main__":
    main()
