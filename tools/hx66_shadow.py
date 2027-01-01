#!/usr/bin/env python3
"""HX66-A1 corrected shadow CPU models (offline, no engine change).

Fixes: explicit DFlash2 verify phase vs single decode vs prompt prefill; EMA computed
on complete chronology and reset per request; explicit ema_ready; train-only outlier
thresholds, outliers removed from train only (test kept intact); temporal holdout,
leave-one-prompt-out (LOPO), leak test helpers, naive causal baselines; optional RT2
route-trace analysis.

Usage: hx66_shadow.py <logcat> [--json] [--phase verify|single|prompt|all]
                      [--robust] [--slow-ms N] [--route-trace FILE]
"""
import json, math, re, statistics, sys


def parse(path):
    rows = []
    with open(path, encoding="utf-8", errors="ignore") as fh:
        lines = fh.readlines()
    last_prefill = None
    last_decode = None
    request = 0
    order = 0
    for line in lines:
        if "[moe-ssd]" not in line:
            continue
        body = line.split("[moe-ssd]", 1)[1].strip()
        m = re.match(r"(prefill|decode) #(\d+) tok=(\d+)", body)
        if not m:
            continue
        label, idx, tok = m.group(1), int(m.group(2)), int(m.group(3))
        def f(name):
            mm = re.search(r"\b" + name + r"=(-?[0-9.]+)", body)
            return float(mm.group(1)) if mm else None
        span, miss, iv = f("span"), f("miss"), f("interval_ms")
        if span != 1 or miss is None or iv is None or tok < 1:
            continue
        if label == "prefill":
            if last_prefill is not None and idx != last_prefill + 1:
                request += 1
            last_prefill = idx
        else:
            if last_decode is not None and idx != last_decode + 1:
                request += 1
            last_decode = idx
        phase = "prompt" if tok > 4 else ("verify" if tok > 1 else "single")
        rows.append({"order": order, "request": request, "kind": phase,
                     "native_label": label, "index": idx, "tok": tok,
                     "miss": miss, "interval_ms": iv})
        order += 1
    return rows


def causal_rows(rows):
    """Features known BEFORE each step; EMA over full chronology, reset per request."""
    out = []
    for req in sorted({r["request"] for r in rows}):
        ema = None
        prev_miss = 0.0
        prev_iv = None
        for r in [x for x in rows if x["request"] == req]:
            out.append({"row": r, "tok": r["tok"], "ema": ema if ema is not None else 0.0,
                        "ema_ready": 1.0 if ema is not None else 0.0,
                        "prev_miss": prev_miss,
                        "prev_iv": prev_iv if prev_iv is not None else 0.0,
                        "prev_iv_ready": 1.0 if prev_iv is not None else 0.0})
            prev_miss = r["miss"]
            prev_iv = r["interval_ms"]
            ema = r["miss"] if ema is None else 0.75 * ema + 0.25 * r["miss"]
    return sorted(out, key=lambda x: x["row"]["order"])


def _solve(X, Y):
    n, p = len(X), len(X[0]) + 1
    if n < p + 2:
        return None
    A = [[1.0] + list(x) for x in X]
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
    co = [0.0] * p
    for i in reversed(range(p)):
        co[i] = (v[i] - sum(M[i][c] * co[c] for c in range(i + 1, p))) / M[i][i]
    return co


def _pred(co, x):
    return co[0] + sum(c * v for c, v in zip(co[1:], x))


def metrics(err):
    ae = sorted(abs(e) for e in err)
    if not ae:
        return {"n": 0}
    return {"n": len(ae),
            "rmse": math.sqrt(statistics.mean(e * e for e in err)),
            "mae": statistics.mean(ae),
            "p95": ae[min(len(ae) - 1, int(0.95 * len(ae)))]}


def detect(actual, pred, threshold):
    tp = fp = fn = tn = 0
    for a, p in zip(actual, pred):
        if p >= threshold and a >= threshold:
            tp += 1
        elif p >= threshold:
            fp += 1
        elif a >= threshold:
            fn += 1
        else:
            tn += 1
    prec = tp / (tp + fp) if tp + fp else None
    rec = tp / (tp + fn) if tp + fn else None
    spec = tn / (tn + fp) if tn + fp else None
    f1 = 2 * prec * rec / (prec + rec) if prec is not None and rec is not None and prec + rec else None
    return {"threshold_ms": threshold, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": prec, "recall": rec, "specificity": spec, "f1": f1}


def fit_eval(rows, train_mask, test_mask, slow_ms=None):
    train = [r for r in rows if train_mask(r)]
    test = [r for r in rows if test_mask(r)]
    ytr = [r["interval_ms"] for r in train]
    yte = [r["interval_ms"] for r in test]
    out = {"n_train": len(train), "n_test": len(test)}
    # explain model: tok + miss observed
    X = [(r["tok"], r["miss"]) for r in train]
    co = _solve(X, ytr) if train else None
    if co is None:
        out["explain"] = {"error": "insufficient or singular train"}
    else:
        out["explain"] = {"coef": {"const": co[0], "per_tok": co[1], "per_miss": co[2]},
                          "train_error": metrics([_pred(co, x) - y for x, y in zip(X, ytr)]),
                          "holdout_error": metrics([_pred(co, (r["tok"], r["miss"])) - r["interval_ms"] for r in test])}
    # causal features
    feats = causal_rows(rows)
    train_f = [f for f in feats if train_mask(f["row"])]
    test_f = [f for f in feats if test_mask(f["row"])]
    def cx(f):
        return (f["tok"], f["ema"], f["prev_miss"], f["prev_iv"])
    names = ["tok", "prev_miss_ema", "prev_miss", "prev_interval"]
    co = _solve([cx(f) for f in train_f], [f["row"]["interval_ms"] for f in train_f]) if train_f else None
    if co is None:
        out["causal"] = {"error": "insufficient or singular train"}
    else:
        pred_tr = [_pred(co, cx(f)) for f in train_f]
        pred_te = [_pred(co, cx(f)) for f in test_f]
        out["causal"] = {
            "features": names,
            "coef": {k: v for k, v in zip(["const"] + names, co)},
            "train_error": metrics([p - f["row"]["interval_ms"] for p, f in zip(pred_tr, train_f)]),
            "holdout_error": metrics([p - f["row"]["interval_ms"] for p, f in zip(pred_te, test_f)]),
        }
        if test_f:
            thr = slow_ms if slow_ms is not None else sorted(ytr)[min(len(ytr) - 1, int(0.90 * len(ytr)))]
            out["causal"]["slow_detection"] = detect([f["row"]["interval_ms"] for f in test_f], pred_te, thr)
    # naive causal baselines
    med = statistics.median(ytr) if ytr else 0.0
    baselines = {"median": [med] * len(test_f)}
    # persistence / interval EMA (known before step; first step fallback train median)
    pers, ivema = [], []
    prev_map = {}
    for f in feats:
        r = f["row"]
        key = r["request"]
        p = prev_map.get(key)
        pers.append(p["iv"] if p else med)
        ivema.append(p["ema"] if p else med)
        e = r["interval_ms"] if not p else 0.75 * p["ema"] + 0.25 * r["interval_ms"]
        prev_map[key] = {"iv": r["interval_ms"], "ema": e}
    tf_set = {id(f["row"]) for f in test_f}
    p_map = {id(f["row"]): (pers[i], ivema[i]) for i, f in enumerate(feats)}
    actual_te = [f["row"]["interval_ms"] for f in test_f]
    for name, vals in (("persistence", [p_map[id(f["row"])][0] for f in test_f]),
                       ("interval_ema", [p_map[id(f["row"])][1] for f in test_f])):
        out.setdefault("baselines", {})[name] = {"holdout_error": metrics([p - a for p, a in zip(vals, actual_te)])}
    out.setdefault("baselines", {})["median"] = {"value": med, "holdout_error": metrics([b - a for b, a in zip(baselines["median"], actual_te)])}
    # persistent state for leak test API
    return out


def make_splits(rows, train_mask, test_mask, robust=False, slow_ms=None):
    """Outliers computed on train only; removed from train only when robust."""
    train = [r for r in rows if train_mask(r)]
    if robust and len(train) >= 4:
        ivs = sorted(r["interval_ms"] for r in train)
        q1, q3 = ivs[len(ivs) // 4], ivs[(3 * len(ivs)) // 4]
        hi = q3 + 3 * (q3 - q1)
        outliers = [r for r in train if r["interval_ms"] > hi]
    else:
        outliers = []
    kept_out = {id(r) for r in outliers}
    return fit_eval(rows, lambda r: train_mask(r) and id(r) not in kept_out,
                    test_mask, slow_ms), len(outliers)


def leave_one_prompt_out(rows, robust=False, slow_ms=None):
    reqs = sorted({r["request"] for r in rows})
    if len(reqs) < 2:
        return {"error": "need at least 2 requests"}
    errs, actual, pred, slow = [], [], [], []
    per = []
    for q in reqs:
        rep, _ = make_splits(rows, lambda r, q=q: r["request"] != q, lambda r, q=q: r["request"] == q,
                             robust=robust, slow_ms=slow_ms)
        if "holdout_error" not in rep.get("causal", {}):
            continue
        per.append({"request": q, "n": rep["n_test"], "mae": rep["causal"]["holdout_error"]["mae"],
                    "rmse": rep["causal"]["holdout_error"]["rmse"]})
        # recompute predicted values for aggregation
        tr = [r for r in rows if r["request"] != q]
        te = [r for r in rows if r["request"] == q]
        feats = causal_rows(rows)
        tf = [f for f in feats if f["row"]["request"] != q]
        tef = [f for f in feats if f["row"]["request"] == q]
        co = _solve([(f["tok"], f["ema"], f["prev_miss"], f["prev_iv"]) for f in tf],
                    [f["row"]["interval_ms"] for f in tf]) if tf else None
        if co is None:
            continue
        for f in tef:
            p = _pred(co, (f["tok"], f["ema"], f["prev_miss"], f["prev_iv"]))
            pred.append(p); actual.append(f["row"]["interval_ms"]); errs.append(p - f["row"]["interval_ms"])
    if not actual:
        return {"error": "insufficient LOPO folds"}
    ytr = [r["interval_ms"] for r in rows]
    thr = slow_ms if slow_ms is not None else sorted(ytr)[min(len(ytr) - 1, int(0.90 * len(ytr)))]
    return {"folds": per, "error": metrics(errs), "slow_detection": detect(actual, pred, thr)}


def parse_rt2(path):
    epochs = {}
    with open(path, encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if not line.startswith("RT2 "):
                continue
            p = line.split()
            try:
                ep, layer, rows_n, nused = map(int, p[1:5])
                phase = p[6]
                ids = list(map(int, p[7:]))
            except Exception:
                continue
            if rows_n * nused != len(ids) or any(e < 0 or e >= 256 for e in ids):
                continue
            epochs.setdefault((ep, phase), []).append(set(ids))
    return epochs


def rt2_report(path):
    ep = parse_rt2(path)
    verify = sorted((k, v) for k, v in ep.items() if k[1] == "VERIFY")
    stats = []
    prev = None
    for (ep, phase), layers in verify:
        all_ids = set().union(*layers)
        new = len(all_ids - prev) if prev is not None else len(all_ids)
        stats.append({"epoch": ep, "layers": len(layers), "unique": len(all_ids), "new_vs_prev": new})
        prev = all_ids
    return {"verify_epochs": len(stats), "stats": stats[:50],
            "mean_unique": statistics.mean(s["unique"] for s in stats) if stats else None,
            "mean_new": statistics.mean(s["new_vs_prev"] for s in stats) if stats else None}


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    path = args[0]
    phase = args[args.index("--phase") + 1] if "--phase" in args else "verify"
    slow_ms = float(args[args.index("--slow-ms") + 1]) if "--slow-ms" in args else None
    robust = "--robust" in args
    route = args[args.index("--route-trace") + 1] if "--route-trace" in args else None
    all_rows = parse(path)
    rows = [r for r in all_rows if phase == "all" or r["kind"] == phase]
    if len(rows) < 4:
        raise SystemExit("insufficient steps")
    # temporal split by order (middle half)
    half = len(rows) // 2
    idx = {id(r): i for i, r in enumerate(rows)}
    temporal, n_out = make_splits(rows, lambda r: idx[id(r)] < half, lambda r: idx[id(r)] >= half,
                                  robust=robust, slow_ms=slow_ms)
    rep = {"steps": len(rows), "phase": phase, "requests": len({r["request"] for r in rows}),
           "classes": sorted({r["kind"] for r in rows}), "tok_range": [min(r["tok"] for r in rows), max(r["tok"] for r in rows)],
           "outliers_train": n_out, "temporal": temporal,
           "lopo": leave_one_prompt_out(rows, robust=robust, slow_ms=slow_ms)}
    if route:
        rep["route_trace"] = rt2_report(route)
    if "--json" in args:
        print(json.dumps(rep, indent=2))
    else:
        print(json.dumps(rep, indent=2))


if __name__ == "__main__":
    main()
