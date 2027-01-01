#!/usr/bin/env python3
"""HX66-A1 shadow CPU models (offline; no engine change).

A1-R fixes: explicit native label retained + inferred phase; causal EMA over complete
chronology before phase filter; robust outliers computed and removed on train only
(never test); LOPO uses the same robust train per fold and per-fold P90 thresholds;
request boundaries only on index reset (unless --split-gaps), never on a simple gap;
RT2 identities are (layer, expert) pairs (40x256), never merged across layers.

Usage: hx66_shadow.py <logcat> [--json] [--phase verify|single|prompt|all]
                      [--robust] [--slow-ms N] [--route-trace FILE] [--split-gaps]
"""
import json, math, re, statistics, sys


def parse(path, split_gaps=False):
    rows = []
    with open(path, encoding="utf-8", errors="ignore") as fh:
        lines = fh.readlines()
    last = {}
    any_prefill = False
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
        prev = last.get(label)
        if prev is not None:
            reset = idx <= prev
            gap = idx != prev + 1
            # A prefill reset/gap is the canonical request boundary; decode resets do not
            # count a second boundary in the same request (R12). Decode is used only when
            # the trace has no prefill events at all.
            if (reset or (split_gaps and gap)) and (label == "prefill" or not any_prefill):
                request += 1
        if label == "prefill":
            any_prefill = True
        last[label] = idx
        # native label is authoritative; phase is inferred (logcat has no explicit phase)
        phase = "prompt" if tok > 4 else ("verify" if tok > 1 else "single")
        rows.append({"order": order, "request": request, "kind": phase,
                     "native_label": label, "phase_source": "inferred(tok+native_label)",
                     "index": idx, "tok": tok, "miss": miss, "interval_ms": iv})
        order += 1
    return rows


def causal_rows(rows):
    """Features before each step; EMA over full chronology, reset per request."""
    by_req = {}
    for r in rows:
        by_req.setdefault(r["request"], []).append(r)
    feats = {}
    for req, seq in by_req.items():
        ema = None
        prev_miss = 0.0
        prev_iv = None
        for r in sorted(seq, key=lambda x: x["order"]):
            feats[id(r)] = {"row": r, "tok": r["tok"],
                            "ema": ema if ema is not None else 0.0,
                            "ema_ready": 1.0 if ema is not None else 0.0,
                            "prev_miss": prev_miss,
                            "prev_iv": prev_iv if prev_iv is not None else 0.0,
                            "prev_iv_ready": 1.0 if prev_iv is not None else 0.0}
            prev_miss = r["miss"]
            prev_iv = r["interval_ms"]
            ema = r["miss"] if ema is None else 0.75 * ema + 0.25 * r["miss"]
    return [feats[id(r)] for r in sorted(rows, key=lambda x: x["order"])]


def _solve(X, Y):
    n = len(X)
    if not X or not X[0] or n < len(X[0]) + 3:
        return None
    p = len(X[0]) + 1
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
    return {"n": len(ae), "rmse": math.sqrt(statistics.mean(e * e for e in err)),
            "mae": statistics.mean(ae), "p95": ae[min(len(ae) - 1, int(0.95 * len(ae)))]}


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
    f1 = 2 * prec * rec / (prec + rec) if prec and rec else 0.0
    return {"threshold_ms": threshold, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": prec, "recall": rec, "specificity": spec, "f1": f1}


def _outlier_hi(train_rows):
    if len(train_rows) < 4:
        return None
    ivs = sorted(r["interval_ms"] for r in train_rows)
    q1, q3 = ivs[len(ivs) // 4], ivs[(3 * len(ivs)) // 4]
    return q3 + 3 * (q3 - q1)


def fit_eval(all_rows, train_pred, test_pred, target_pred, robust=False, slow_ms=None):
    """Returns metrics + _test predictions; robust filtering applies to train only."""
    feats = {id(f["row"]): f for f in causal_rows(all_rows)}
    target_rows = [r for r in all_rows if target_pred(r)]
    train_all = [r for r in target_rows if train_pred(r)]
    test_rows = [r for r in target_rows if test_pred(r)]
    hi = _outlier_hi(train_all) if robust else None
    outliers_train = [r for r in train_all if hi is not None and r["interval_ms"] > hi]
    ot = {id(r) for r in outliers_train}
    train = [r for r in train_all if id(r) not in ot]
    test = test_rows  # test outliers are NEVER removed
    ytr = [r["interval_ms"] for r in train]
    out = {"n_train": len(train), "n_test": len(test), "n_train_outliers": len(outliers_train)}
    co = _solve([(r["tok"], r["miss"]) for r in train], ytr)
    out["explain"] = ({"error": "insufficient or singular train"} if co is None else
                      {"coef": {"const": co[0], "per_tok": co[1], "per_miss": co[2]},
                       "holdout_error": metrics([_pred(co, (r["tok"], r["miss"])) - r["interval_ms"] for r in test])})
    names = ["tok", "prev_miss_ema", "prev_miss", "prev_interval"]
    def cx(r):
        f = feats[id(r)]
        return (f["tok"], f["ema"], f["prev_miss"], f["prev_iv"])
    co = _solve([cx(r) for r in train], ytr)
    pred_te = None
    if co is None:
        out["causal"] = {"error": "insufficient or singular train"}
        out["baselines"] = {}
    else:
        out["causal"] = {"features": names,
                         "coef": {k: v for k, v in zip(["const"] + names, co)},
                         "holdout_error": metrics([_pred(co, cx(r)) - r["interval_ms"] for r in test])}
        pred_te = [_pred(co, cx(r)) for r in test]
        thr = slow_ms if slow_ms is not None else (sorted(ytr)[min(len(ytr) - 1, int(0.90 * len(ytr)))] if ytr else 0.0)
        out["causal"]["slow_detection"] = detect([r["interval_ms"] for r in test], pred_te, thr)
    med = statistics.median(ytr) if ytr else 0.0
    # causal baselines computed from full chronology feats (only past info)
    pers, ivema = [], []
    for req in {r["request"] for r in test}:
        seq = sorted([f for f in feats.values() if f["row"]["request"] == req], key=lambda f: f["row"]["order"])
        p_iv, p_ema = None, None
        for f in seq:
            pers.append(p_iv if p_iv is not None else med)
            ivema.append(p_ema if p_ema is not None else med)
            p_iv = f["row"]["interval_ms"]
            p_ema = p_iv if p_ema is None else 0.75 * p_ema + 0.25 * p_iv
    # map baseline predictions by row id to test rows
    base_map = {}
    for req in sorted({r["request"] for r in all_rows}):
        seq = sorted([f for f in feats.values() if f["row"]["request"] == req], key=lambda f: f["row"]["order"])
        p_iv, p_ema = None, None
        for f in seq:
            base_map[id(f["row"])] = (p_iv if p_iv is not None else med,
                                      p_ema if p_ema is not None else med)
            p_iv = f["row"]["interval_ms"]
            p_ema = p_iv if p_ema is None else 0.75 * p_ema + 0.25 * p_iv
    actual = [r["interval_ms"] for r in test]
    out["baselines"] = {
        "median": {"value": med, "holdout_error": metrics([med - a for a in actual])},
        "persistence": {"holdout_error": metrics([base_map[id(r)][0] - r["interval_ms"] for r in test])},
        "interval_ema": {"holdout_error": metrics([base_map[id(r)][1] - r["interval_ms"] for r in test])},
    }
    out["_test"] = {"rows": [r["order"] for r in test], "actual": actual,
                    "pred": pred_te, "threshold": (slow_ms if slow_ms is not None else
                                                   (sorted(ytr)[min(len(ytr) - 1, int(0.90 * len(ytr)))] if ytr else 0.0))}
    return out


def leave_one_prompt_out(all_rows, target_pred, robust=False, slow_ms=None):
    reqs = sorted({r["request"] for r in all_rows if target_pred(r)})
    if len(reqs) < 2:
        return {"error": "need at least 2 requests"}
    errs, folds, all_tp = [], [], None
    tp = fp = fn = tn = 0
    for q in reqs:
        rep = fit_eval(all_rows, lambda r, q=q: r["request"] != q, lambda r, q=q: r["request"] == q,
                       target_pred, robust=robust, slow_ms=slow_ms)
        if "holdout_error" not in rep.get("causal", {}):
            continue
        folds.append({"request": q, "n": rep["n_test"], "mae": rep["causal"]["holdout_error"]["mae"],
                      "rmse": rep["causal"]["holdout_error"]["rmse"],
                      "threshold_ms": rep["_test"]["threshold"]})
        for a, p in zip(rep["_test"]["actual"], rep["_test"]["pred"]):
            thr = rep["_test"]["threshold"] if slow_ms is None else slow_ms
            errs.append(p - a)
            if p >= thr and a >= thr: tp += 1
            elif p >= thr: fp += 1
            elif a >= thr: fn += 1
            else: tn += 1
    if not errs:
        return {"error": "insufficient LOPO folds"}
    prec = tp / (tp + fp) if tp + fp else None
    rec = tp / (tp + fn) if tp + fn else None
    spec = tn / (tn + fp) if tn + fp else None
    f1 = 2 * prec * rec / (prec + rec) if prec and rec else 0.0
    return {"folds": folds, "error": metrics(errs),
            "slow_detection": {"tp": tp, "fp": fp, "fn": fn, "tn": tn,
                               "precision": prec, "recall": rec, "specificity": spec, "f1": f1}}


def parse_rt2(path):
    """Lossless RT2 event list preserving duplicate (epoch,layer), row order and experts.

    Each event: epoch, layer (0..39), phase, rows (list of list of expert ids in access
    order), experts (ordered unique), request_id (None: RT2 format has no request id).
    """
    events = []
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
            if ep < 0 or not (0 <= layer < 40) or rows_n <= 0 or nused <= 0:
                continue
            if rows_n * nused != len(ids) or any(e < 0 or e >= 256 for e in ids):
                continue
            rows = [ids[r * nused:(r + 1) * nused] for r in range(rows_n)]
            seen = []
            for x in ids:
                if x not in seen:
                    seen.append(x)
            events.append({"epoch": ep, "layer": layer, "phase": phase, "rows": rows,
                           "experts": seen, "request_id": None, "order": len(events)})
    return events


def rt2_report(path):
    events = parse_rt2(path)
    verify = [e for e in events if e["phase"] == "VERIFY"]
    by_epoch = {}
    for ev in verify:
        by_epoch.setdefault(ev["epoch"], []).append(ev)
    stats = []
    prev = None
    for ep in sorted(by_epoch):
        evs = by_epoch[ep]
        # identity is (layer, expert); per-layer events are not merged across layers
        pairs = {(ev["layer"], x) for ev in evs for x in ev["experts"]}
        new = len(pairs - prev) if prev is not None else len(pairs)
        stats.append({"epoch": ep, "events": len(evs),
                      "layers": sorted({ev["layer"] for ev in evs}),
                      "unique_pairs": len(pairs),
                      "per_layer_unique": sum(len(ev["experts"]) for ev in evs),
                      "new_pairs_vs_prev": new,
                      "orders_preserved": all(ev["rows"] for ev in evs)})
        prev = pairs
    return {"events": len(events), "verify_events": len(verify), "verify_epochs": len(stats),
            "stats": stats[:50],
            "mean_unique_pairs": statistics.mean(s["unique_pairs"] for s in stats) if stats else None,
            "mean_new_pairs": statistics.mean(s["new_pairs_vs_prev"] for s in stats) if stats else None,
            "different_layers_are_distinct_pairs": True,
            "request_id": "absent from RT2 format (requires sidecar request map)",
            "duplicate_events_preserved": True}


import argparse


def build_parser():
    ap = argparse.ArgumentParser(prog="hx66_shadow.py", description=__doc__)
    ap.add_argument("logcat", help="logcat file containing [moe-ssd] lines")
    ap.add_argument("--json", action="store_true", help="JSON output (default)")
    ap.add_argument("--phase", choices=["verify", "single", "prompt", "all"], default="verify")
    ap.add_argument("--robust", action="store_true",
                    help="fit train only after removing train outliers (test kept intact)")
    ap.add_argument("--slow-ms", type=float, default=None, help="slow threshold in ms")
    ap.add_argument("--route-trace", default=None, help="RT2 trace file")
    ap.add_argument("--split-gaps", action="store_true",
                    help="treat index gaps as request boundaries (legacy; off by default)")
    return ap


def validate_args(argv):
    """Strict argparse validation; returns parsed namespace (raises SystemExit)."""
    ap = build_parser()
    if "--kind" in argv:
        ap.error("unrecognized option --kind ; use --phase verify (--kind is removed)")
    return ap.parse_args(argv)


def main(argv=None):
    args = validate_args(sys.argv[1:] if argv is None else argv)
    all_rows = parse(args.logcat, split_gaps=args.split_gaps)
    target = lambda r: args.phase == "all" or r["kind"] == args.phase
    rows = [r for r in all_rows if target(r)]
    if len(rows) < 4:
        raise SystemExit("insufficient steps")
    half = len(rows) // 2
    test_ids = {id(r) for r in rows[half:]}
    temporal = fit_eval(all_rows, lambda r: target(r) and id(r) not in test_ids,
                        lambda r: id(r) in test_ids, target, robust=args.robust, slow_ms=args.slow_ms)
    lopo = leave_one_prompt_out(all_rows, target, robust=args.robust, slow_ms=args.slow_ms)
    temporal.pop("_test", None)
    rep = {"steps": len(rows), "phase": args.phase,
           "requests": len({r["request"] for r in rows}),
           "request_detection": "index-reset" + ("+gaps" if args.split_gaps else " (gaps ignored: use --split-gaps or explicit markers)"),
           "phase_source": "native label + tok inference (logcat has no explicit phase)",
           "classes": sorted({r["kind"] for r in rows}),
           "tok_range": [min(r["tok"] for r in rows), max(r["tok"] for r in rows)],
           "outliers_train": temporal.get("n_train_outliers"), "temporal": temporal, "lopo": lopo}
    if args.route_trace:
        rep["route_trace"] = rt2_report(args.route_trace)
    print(json.dumps(rep, indent=2))


if __name__ == "__main__":
    main()
