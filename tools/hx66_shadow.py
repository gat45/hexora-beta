#!/usr/bin/env python3
"""HX66 shadow CPU models offline (no engine change).

Parses logcat [moe-ssd] step lines. Two models:
  explain : T = c0 + c1*tok + c2*miss (miss observed after step; diagnostic only)
  causal  : T = d0 + d1*tok + d2*prev_miss_ema (all features known before step)
Reports temporal holdout errors and slow-step detection (precision/recall).
Usage: python tools/hx66_shadow.py <logcat.txt> [--json] [--kind verify|single|all]
       [--robust] [--slow-ms N]
"""
import json, math, re, statistics, sys


def parse(path):
    rows = []
    order = 0
    with open(path, encoding="utf-8", errors="ignore") as fh:
        lines = fh.readlines()
    for line in lines:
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

        span, miss, iv = f("span"), f("miss"), f("interval_ms")
        if span != 1 or miss is None or iv is None or tok < 1:
            continue
        kind = "single" if tok == 1 else "verify"
        rows.append({"order": order, "kind": kind, "tok": tok, "miss": miss,
                     "interval_ms": iv, "label": m.group(1), "index": int(m.group(2))})
        order += 1
    return rows


def _fit_linear(X, Y):
    """Least squares with intercept; returns None if singular."""
    n = len(X)
    if n < len(X[0]) + 2:
        return None
    p = len(X[0]) + 1
    A = [[1.0] + list(x) for x in X]
    # normal equations
    M = [[math.fsum(A[i][a] * A[i][b] for i in range(n)) for b in range(p)] for a in range(p)]
    v = [math.fsum(A[i][a] * Y[i] for i in range(n)) for a in range(p)]
    for i in range(p):
        piv = max(range(i, p), key=lambda r: abs(M[r][i]))
        if abs(M[piv][i]) < 1e-9:
            return None
        M[i], M[piv] = M[piv], M[i]
        v[i], v[piv] = v[piv], v[i]
        for r in range(i + 1, p):
            f = M[r][i] / M[i][i]
            for c in range(i, p):
                M[r][c] -= f * M[i][c]
            v[r] -= f * v[i]
    coef = [0.0] * p
    for i in reversed(range(p)):
        coef[i] = (v[i] - sum(M[i][c] * coef[c] for c in range(i + 1, p))) / M[i][i]
    return coef


def _fit(X, Y):
    return _fit_linear(X, Y)


def _metrics(err):
    ae = sorted(abs(e) for e in err)
    n = len(ae)
    if not n:
        return {"n": 0}
    return {"n": n,
            "rmse": math.sqrt(statistics.mean(e * e for e in err)),
            "mae": statistics.mean(ae),
            "p95": ae[min(n - 1, int(0.95 * n))]}


def _predict(coef, x):
    return coef[0] + sum(c * v for c, v in zip(coef[1:], x))


def _ema_features(rows):
    """Causal features known before each step; EMA updated after step."""
    out = []
    ema = 0.0
    prev = 0.0
    prev_iv = 0.0
    for r in rows:
        out.append((r["tok"], ema, prev, prev_iv))
        # update strictly after current step for next step
        prev = r["miss"]
        ema = r["miss"] if ema == 0.0 else 0.75 * ema + 0.25 * r["miss"]
        prev_iv = r["interval_ms"]
    return out


def _detect(coef, test_rows, test_feat, threshold):
    tp = fp = fn = tn = 0
    for r, x in zip(test_rows, test_feat):
        pred_slow = _predict(coef, x) >= threshold
        actual_slow = r["interval_ms"] >= threshold
        if pred_slow and actual_slow:
            tp += 1
        elif pred_slow and not actual_slow:
            fp += 1
        elif actual_slow and not pred_slow:
            fn += 1
        else:
            tn += 1
    prec = tp / (tp + fp) if tp + fp else None
    rec = tp / (tp + fn) if tp + fn else None
    return {"threshold_ms": threshold, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": prec, "recall": rec}


def report(rows, slow_ms=None, robust=False):
    rows = sorted(rows, key=lambda r: r["order"])
    ivs = sorted(r["interval_ms"] for r in rows)
    if len(ivs) >= 4:
        q1 = ivs[len(ivs) // 4]
        q3 = ivs[(3 * len(ivs)) // 4]
        iqr = q3 - q1
        outliers = [r for r in rows if r["interval_ms"] > q3 + 3 * iqr]
    else:
        outliers = []
    kept = [r for r in rows if r not in outliers] if robust else rows
    half = len(kept) // 2
    train, test = kept[:half], kept[half:]

    X = [(r["tok"], r["miss"]) for r in kept]
    Y = [r["interval_ms"] for r in kept]
    coef = _fit(X, Y)
    out = {
        "steps": len(rows), "kept": len(kept), "outliers": len(outliers),
        "robust": robust, "kinds": sorted({r["kind"] for r in rows}),
        "tok_range": [min(r["tok"] for r in rows), max(r["tok"] for r in rows)],
        "step_ms": {"median": statistics.median(ivs) if ivs else None,
                    "p95": ivs[min(len(ivs) - 1, int(0.95 * len(ivs)))] if ivs else None},
    }
    if coef is None:
        out["explain"] = {"error": "insufficient or singular data"}
    else:
        out["explain"] = {"coef": {"const": coef[0], "per_tok": coef[1], "per_miss": coef[2]},
                          "apparent": _metrics([_predict(coef, x) - y for x, y in zip(X, Y)])}
    if len(train) >= 6 and len(test) >= 2:
        xt = [(r["tok"], r["miss"]) for r in train]
        yt = [r["interval_ms"] for r in train]
        coef_t = _fit(xt, yt)
        if coef_t is None:
            out["holdout"] = {"error": "insufficient or singular train"}
        else:
            xe = [(r["tok"], r["miss"]) for r in test]
            ye = [r["interval_ms"] for r in test]
            out["holdout"] = {"coef": {"const": coef_t[0], "per_tok": coef_t[1], "per_miss": coef_t[2]},
                              "error": _metrics([_predict(coef_t, x) - y for x, y in zip(xe, ye)])}
    else:
        out["holdout"] = {"error": "insufficient data"}

    # Causal model: features known before step (tok, prior miss EMA, prev miss, prev interval)
    feats = _ema_features(kept)
    # use first three causal features to avoid dependence on previous interval? include all 4
    if len(train) >= 8 and len(test) >= 2:
        # recompute features per split to avoid using test prefix; for test use history from train
        allx = [x[:3] for x in feats]  # tok, ema, prev_miss
        coef_c = _fit(allx[:half], Y[:half])
        if coef_c is None:
            out["causal"] = {"error": "insufficient or singular train"}
        else:
            pred_c = [_predict(coef_c, x) for x in allx[half:]]
            err_c = [p - y for p, y in zip(pred_c, Y[half:])]
            out["causal"] = {
                "features": ["tok", "prev_miss_ema", "prev_miss"],
                "coef": {"const": coef_c[0], "per_tok": coef_c[1], "per_ema": coef_c[2], "per_prev_miss": coef_c[3]},
                "apparent_error": _metrics([_predict(coef_c, x) - y for x, y in zip(allx[:half], Y[:half])]),
                "holdout_error": _metrics(err_c),
            }
            thr = slow_ms if slow_ms is not None else sorted(Y[:half])[min(len(Y[:half]) - 1, int(0.90 * len(Y[:half])))]
            out["causal"]["slow_detection"] = _detect(coef_c, test, allx[half:], thr)
    else:
        out["causal"] = {"error": "insufficient data"}
    return out


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit("usage: hx66_shadow.py <logcat> [--json] [--kind verify|single|all] [--robust] [--slow-ms N]")
    path = args[0]
    kind = "verify"
    if "--kind" in args:
        kind = args[args.index("--kind") + 1]
    slow_ms = float(args[args.index("--slow-ms") + 1]) if "--slow-ms" in args else None
    robust = "--robust" in args
    rows = parse(path)
    if kind == "verify":
        rows = [r for r in rows if r["kind"] == "verify"]
    elif kind == "single":
        rows = [r for r in rows if r["kind"] == "single"]
    elif kind != "all":
        raise SystemExit("unknown kind")
    if len(rows) < 4:
        raise SystemExit("insufficient steps")
    rep = report(rows, slow_ms=slow_ms, robust=robust)
    rep["filter_kind"] = kind
    if "--json" in args:
        print(json.dumps(rep, indent=2))
    else:
        print("steps", rep["steps"], "kept", rep["kept"], "outliers", rep["outliers"], "kind", kind)
        print("explain", json.dumps(rep.get("explain", {}), default=str))
        print("holdout", json.dumps(rep.get("holdout", {}), default=str))
        print("causal", json.dumps(rep.get("causal", {}), default=str))


if __name__ == "__main__":
    main()
