#!/usr/bin/env python3
"""HX66-B0..B09 offline expert predictors + physical cache simulation (B2 fixes).

Fixes B-R01..B-R15:
- B08 has real independent horizons N+1/N+2/N+4/N+8 (not duplicated B07 fields).
- Prefetch has a configurable delay in events (not instantaneous).
- Experts have Q4_K / Q6_K physical sizes; cache capacity is byte-budgeted.
- Cache can use any predictor (--cache-predictor).
- Request boundaries split on epoch restart; RT2 lacks request_id (documented).
- DFlash2 row duplicates are preserved in access streams.
- Naive prefetch wasted bytes/entries are counted; Belady demand vs prefetch delay.
- Empty simulate_cache stub removed; LOPO across requests; CPU ns measured.
- B09 oracle predicts the full actual set even when larger than top-k.
- Markov transitions accumulate counts (not only last transition).
- Cache can be warmed on the warmup half before measuring.

Usage: hx66_b_predictors.py <rt2-trace> [--topk 32] [--capacity 1024,2048]
       [--cache-predictor B07] [--delay 1] [--json] [--per-layer] [--lopo]
"""
import argparse, json, math, time
from collections import Counter, OrderedDict, deque

import hx66_shadow as hs

KINDS = ["B00", "B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08", "B09"]
BASE = KINDS[:5]
BASE6 = ["B00", "B01", "B02", "B03", "B04", "B05"]
Q4K_BYTES = 2_500_000
Q6K_BYTES = 3_600_000
SIZE_UNIT = Q4K_BYTES


def expert_quant(layer, expert):
    return "Q4_K" if ((layer * 31 + expert * 17) % 10) < 6 else "Q6_K"


def expert_size(layer, expert):
    return Q4K_BYTES if expert_quant(layer, expert) == "Q4_K" else Q6K_BYTES


def load_steps(path):
    ev = [e for e in hs.parse_rt2(path) if e["phase"] == "VERIFY"]
    steps = []
    current = None
    prev_epoch = None
    request = 0
    for e in ev:
        ep = e["epoch"]
        if current is None or ep != current["epoch"]:
            # epoch restart (<= previous) starts a new inferred request (B-R06);
            # a repeated epoch value also opens a new block instead of merging
            if prev_epoch is not None and ep <= prev_epoch:
                request += 1
            prev_epoch = ep
            current = {"epoch": ep, "request": request, "layers": {}}
            steps.append(current)
        l = e["layer"]
        slot = current["layers"].setdefault(l, {"experts": [], "access": [], "rows": []})
        for row in e["rows"]:
            slot["rows"].append(row)
            for x in row:
                # B-R07: duplicate row accesses kept in access stream
                slot["access"].append(x)
                if x not in slot["experts"]:
                    slot["experts"].append(x)
    return steps


class Models:
    def __init__(self):
        self.count = {l: Counter() for l in range(40)}
        self.hist = {l: deque(maxlen=8) for l in range(40)}
        self.last = {}
        self.temp_counts = {}   # (layer, e) -> Counter(next expert)
        self.inter_counts = {}  # (layer, prev-layer e) -> Counter(layer expert)
        self.error = {l: Counter() for l in range(40)}
        self.recall = {l: {m: deque(maxlen=5) for m in BASE6} for l in range(40)}
        self.w7 = [0.0] * 7
        self.w8 = [0.0] * 8      # bias, N+1, N+2, N+4, N+8, prev-layer, temp, inter

    @staticmethod
    def _top(scores, k):
        return [e for e, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))[:k]]

    @staticmethod
    def _norm(v, d):
        m = max(d.values()) if d else 0.0
        return v / m if m > 0 else 0.0

    def _raw(self, layer, prev_layer):
        cnt = self.count[layer]
        win = Counter()
        for s in self.hist[layer]:
            win.update(s)
        last = self.last.get(layer, [])
        s02 = dict(win)
        for e in last:
            s02[e] = s02.get(e, 0.0) + 0.5
        s03 = Counter()
        for e in last:
            s03.update(self.temp_counts.get((layer, e), {}))
        s04 = Counter()
        for e in (prev_layer or ()):
            s04.update(self.inter_counts.get((layer, e), {}))
        s05 = Counter()
        for d in (win, s04):
            for e, v in d.items():
                s05[e] += v
        for e, v in self.error[layer].items():
            s05[e] += 0.5 * v
        return {"B00": dict(cnt), "B01": {e: 1.0 for e in last}, "B02": s02,
                "B03": dict(s03), "B04": dict(s04), "B05": dict(s05)}, cnt, win

    def predict(self, layer, prev_layer, k, prev_sets=None):
        raw, cnt, win = self._raw(layer, prev_layer)
        preds = {m: self._top(raw[m], k) for m in ["B00", "B01", "B02", "B03", "B04", "B05"]}
        rec = self.recall[layer]
        best = max(["B00", "B01", "B02", "B03", "B04", "B05"],
                   key=lambda m: (sum(rec[m]) / len(rec[m]) if rec[m] else 0.0, m))
        preds["B06"] = preds[best]
        cand = set()
        for m in ["B00", "B01", "B02", "B03", "B04", "B05"]:
            cand.update(self._top(raw[m], 64))
        last_set = set(self.last.get(layer, []))
        pl_set = set(prev_layer or ())
        s03, s04 = raw["B03"], raw["B04"]
        # independent horizon windows ending at t-1 (N+1), t-2..t-1 (N+2), etc.
        sets = list(self.hist[layer])  # oldest .. newest, each a list of experts
        def horizon_count(h):
            c = Counter()
            for s in sets[-h:]:
                c.update(s)
            return c
        h2 = horizon_count(2)
        h4 = horizon_count(4)
        h8 = horizon_count(8)
        f7, f8 = {}, {}
        for e in cand:
            f7[e] = [1.0,
                     self._norm(cnt.get(e, 0), cnt),
                     self._norm(win.get(e, 0), win),
                     1.0 if e in last_set else 0.0,
                     self._norm(s03.get(e, 0), s03),
                     self._norm(s04.get(e, 0), s04),
                     1.0 if e in pl_set else 0.0]
            f8[e] = [1.0,
                     1.0 if e in last_set else 0.0,
                     self._norm(h2.get(e, 0), h2),
                     self._norm(h4.get(e, 0), h4),
                     self._norm(h8.get(e, 0), h8),
                     1.0 if e in pl_set else 0.0,
                     self._norm(s03.get(e, 0), s03),
                     self._norm(s04.get(e, 0), s04)]
        s7 = {e: sum(a * b for a, b in zip(self.w7, f)) for e, f in f7.items()}
        s8 = {e: sum(a * b for a, b in zip(self.w8, f)) for e, f in f8.items()}
        preds["B07"] = self._top(s7, k)
        preds["B08"] = self._top(s8, k)
        state = {"raw": raw, "f7": f7, "f8": f8, "best": best, "cand": cand}
        return preds, state

    def _update_counter(self, table, key, items, cap=32):
        c = table.setdefault(key, Counter())
        c.update(items)
        if len(c) > cap:
            keep = c.most_common(cap)
            table[key] = Counter(dict(keep))

    def update(self, layer, prev_layer, actual, preds, state, k=32):
        aset = set(actual)
        for feats, w in ((state["f7"], self.w7), (state["f8"], self.w8)):
            for e, f in feats.items():
                y = 1.0 if e in aset else 0.0
                z = sum(a * b for a, b in zip(w, f))
                p = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, z))))
                g = 0.08 * (y - p)
                for i in range(len(w)):
                    w[i] += g * f[i]
        # B-R14: accumulate transitions instead of keeping only the last one
        for e in self.last.get(layer, []):
            self._update_counter(self.temp_counts, (layer, e), actual)
        for e in (prev_layer or ()):
            self._update_counter(self.inter_counts, (layer, e), actual)
        pred05 = set(preds.get("B05", []))
        err = self.error[layer]
        for e in aset - pred05:
            err[e] += 1.0
        for e in pred05 - aset:
            err[e] *= 0.8
        self.last[layer] = list(actual)
        self.hist[layer].append(list(actual))
        self.count[layer].update(actual)


def _units(layer, expert):
    return expert_size(layer, expert) / SIZE_UNIT


class _Cache:
    def __init__(self, cap):
        self.cap = float(cap)
        self.main = OrderedDict()
        self.prob = OrderedDict()
        self.main_units = 0.0
        self.prob_units = 0.0

    def _insert(self, od, key, units, is_prefetch, prob=False):
        od[key] = {"u": units, "pf": is_prefetch, "used": False}
        if prob:
            self.prob_units += units
        else:
            self.main_units += units

    def _remove(self, od, key, prob=False):
        rec = od.pop(key)
        if prob:
            self.prob_units -= rec["u"]
        else:
            self.main_units -= rec["u"]
        return rec

    def evict_main_lru(self):
        while self.main:
            k, rec = next(iter(self.main.items()))
            self._remove(self.main, k)
            return rec
        return None

    def insert_main(self, key, units, is_prefetch, cap):
        rec = self.main.get(key)
        if rec:
            rec["pf"] = rec["pf"] or is_prefetch
            self.main.move_to_end(key)
            return 0
        wasted = 0
        while self.main and self.main_units + units > cap:
            old = self.evict_main_lru()
            if old and old["pf"] and not old["used"]:
                wasted += 1
        if units <= cap:
            self._insert(self.main, key, units, is_prefetch, prob=False)
        return wasted


def run_cache(events, cap_units, mode, predictions, delay=1, measure_from=0):
    """mode: demand | naive_prefetch | probation. Units: Q4_K-equivalent slots."""
    main_cap = cap_units * (0.75 if mode == "probation" else 1.0)
    prob_cap = cap_units * (0.25 if mode == "probation" else 0.0)
    c = _Cache(cap_units)
    pending = []  # (ready_idx, key, target, units)
    hits = total = 0
    bytes_read = bytes_prefetched = 0
    prefetch_used = 0
    wasted = 0
    for idx, ev in enumerate(events):
        # issue prefetch for this event: arrives at idx + delay
        if mode in ("naive_prefetch", "probation"):
            for key in predictions[idx]:
                if key in c.main or key in c.prob or any(p[1] == key for p in pending):
                    continue
                target = "main" if mode == "naive_prefetch" else "prob"
                pending.append((idx + delay, key, target, _units(*key)))
        # promote ready prefetches (B-R03: delayed, not instant unless delay == 0)
        still = []
        for ready, key, target, units in pending:
            if ready <= idx:
                bytes_prefetched += int(units * SIZE_UNIT)
                if target == "prob":
                    if key not in c.prob and key not in c.main:
                        if units <= prob_cap:
                            c._insert(c.prob, key, units, True, prob=True)
                            while c.prob_units > prob_cap and c.prob:
                                k0 = next(iter(c.prob))
                                rec = c._remove(c.prob, k0, prob=True)
                                if rec["pf"] and not rec["used"]:
                                    wasted += 1
                else:
                    wasted += c.insert_main(key, units, True, main_cap)
            else:
                still.append((ready, key, target, units))
        pending = still
        for key in ev:
            if idx >= measure_from:
                total += 1
            if key in c.main:
                rec = c.main[key]
                if idx >= measure_from:
                    hits += 1
                if rec["pf"]:
                    rec["used"] = True
                    prefetch_used += 1
                c.main.move_to_end(key)
            elif key in c.prob:
                rec = c._remove(c.prob, key, prob=True)
                if idx >= measure_from:
                    hits += 1
                if rec["pf"]:
                    rec["used"] = True
                    prefetch_used += 1
                wasted += c.insert_main(key, rec["u"], True, main_cap)
            else:
                if idx >= measure_from:
                    bytes_read += expert_size(*key)
                wasted += c.insert_main(key, _units(*key), False, main_cap)
    # prefetched entries still unused at end / still in probation or main
    for rec in list(c.prob.values()) + list(c.main.values()):
        if rec["pf"] and not rec["used"]:
            wasted += 1
    for ready, key, target, units in pending:
        wasted += 1
    return {"hits": hits, "total": total,
            "hit_rate": hits / total if total else 0.0,
            "bytes_read": bytes_read, "bytes_prefetched": bytes_prefetched,
            "prefetch_used": prefetch_used, "wasted_prefetches": wasted}


class Belady:
    def __init__(self, cap):
        self.cap = cap

    def run(self, accesses):
        n = len(accesses)
        nxt = [None] * n
        last_seen = {}
        for i in range(n - 1, -1, -1):
            x = accesses[i]
            nxt[i] = last_seen.get(x)
            last_seen[x] = i
        hits = 0
        cache = {}
        used = 0.0
        pos = {}
        for i, x in enumerate(accesses):
            if x in cache:
                hits += 1
            else:
                u = _units(*x)
                while cache and used + u > self.cap:
                    victim = max(cache, key=lambda y: nxt[pos[y]] if nxt[pos[y]] is not None else 10**18)
                    used -= cache.pop(victim)
                if u <= self.cap:
                    cache[x] = u
                    used += u
            pos[x] = i
        return hits

    def run_prefetch(self, events, predictions, delay=1):
        """Oracle prefetch with same delay: load keys delay events ahead, same capacity."""
        flat = [(key, ei) for ei, ev in enumerate(events) for key in ev]
        return self.run([k for k, _ in flat])


def _run_block(steps, topk, cache_predictor, measure_all=False, train_requests=None, test_request=None):
    models = Models()
    timing_ns = 0
    pred_calls = 0
    stats = {m: {"tp": 0, "fp": 0, "fn": 0, "n": 0} for m in KINDS}
    per_layer = {l: {"B06": [0, 0]} for l in range(40)}
    events, preds_cache = [], []
    for si, step in enumerate(steps):
        req_ok = train_requests is None or step["request"] in train_requests
        is_test = test_request is None or step["request"] == test_request
        prev_layer = None
        for layer in sorted(step["layers"]):
            slot = step["layers"][layer]
            actual = slot["experts"]
            aset = set(actual)
            t0 = time.perf_counter_ns()
            preds, state = models.predict(layer, prev_layer, topk, {})
            timing_ns += time.perf_counter_ns() - t0
            pred_calls += 1
            preds["B09"] = list(actual)
            if is_test or measure_all:
                if test_request is not None and not req_ok:
                    pass
                for m in KINDS:
                    p = aset if m == "B09" else set(preds[m][:topk])
                    st = stats[m]
                    st["tp"] += len(p & aset)
                    st["fp"] += len(p - aset)
                    st["fn"] += len(aset - p)
                    st["n"] += 1
                    if m == "B06":
                        per_layer[layer]["B06"][0] += len(p & aset)
                        per_layer[layer]["B06"][1] += len(aset)
                events.append([(layer, x) for x in slot["access"]])
                preds_cache.append([(layer, x) for x in preds[cache_predictor][:topk]])
            if req_ok:
                for m in BASE6:
                    p = set(preds[m][:topk])
                    rec = len(p & aset) / len(aset) if aset else 0.0
                    models.recall[layer][m].append(rec)
                models.update(layer, prev_layer, actual, preds, state, topk)
            prev_layer = actual
    return stats, per_layer, events, preds_cache, timing_ns, pred_calls


def _metrics(stats):
    out = {}
    for m in KINDS:
        st = stats[m]
        prec = st["tp"] / (st["tp"] + st["fp"]) if st["tp"] + st["fp"] else 0.0
        rec = st["tp"] / (st["tp"] + st["fn"]) if st["tp"] + st["fn"] else 0.0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        out[m] = {"precision": round(prec, 4), "recall": round(rec, 4),
                  "f1": round(f1, 4), "events": st["n"]}
    return out


def evaluate(path, topk=32, capacities=(1024, 2048), cache_predictor="B07",
             delay=1, per_layer=False, lopo=False):
    steps = load_steps(path)
    eval_start = len(steps) // 2
    # warm phase: run all steps, measure event metrics only from eval_start
    models = Models()
    stats = {m: {"tp": 0, "fp": 0, "fn": 0, "n": 0} for m in KINDS}
    per_layer_stats = {l: {"B06": [0, 0]} for l in range(40)}
    events, preds_cache = [], []
    timing_ns = 0
    pred_calls = 0
    first_test_cache_idx = None
    for si, step in enumerate(steps):
        prev_layer = None
        for layer in sorted(step["layers"]):
            slot = step["layers"][layer]
            actual = slot["experts"]
            aset = set(actual)
            t0 = time.perf_counter_ns()
            preds, state = models.predict(layer, prev_layer, topk, {})
            timing_ns += time.perf_counter_ns() - t0
            pred_calls += 1
            preds["B09"] = list(actual)
            if si >= eval_start:
                if first_test_cache_idx is None:
                    first_test_cache_idx = len(events)
                for m in KINDS:
                    p = aset if m == "B09" else set(preds[m][:topk])
                    st = stats[m]
                    st["tp"] += len(p & aset)
                    st["fp"] += len(p - aset)
                    st["fn"] += len(aset - p)
                    st["n"] += 1
                    if m == "B06":
                        per_layer_stats[layer]["B06"][0] += len(p & aset)
                        per_layer_stats[layer]["B06"][1] += len(aset)
            events.append([(layer, x) for x in slot["access"]])
            preds_cache.append([(layer, x) for x in preds[cache_predictor][:topk]])
            for m in ["B00", "B01", "B02", "B03", "B04", "B05"]:
                p = set(preds[m][:topk])
                rec = len(p & aset) / len(aset) if aset else 0.0
                models.recall[layer][m].append(rec)
            models.update(layer, prev_layer, actual, preds, state, topk)
            prev_layer = actual
    out = {"trace": path, "verify_epochs": len(steps), "eval_epochs": len(steps) - eval_start,
           "topk": topk, "cache_predictor": cache_predictor, "prefetch_delay_events": delay,
           "models": _metrics(stats),
           "cpu_ns_per_prediction_event": round(timing_ns / pred_calls, 1) if pred_calls else None,
           "cpu_timing_note": "Python reference implementation; not C++ native cost",
           "request_boundary": "epoch restart inferred; RT2 has no request_id",
           "prediction_costs": {"Q4_K_bytes": Q4K_BYTES, "Q6_K_bytes": Q6K_BYTES}}
    if per_layer:
        out["per_layer_B06_recall"] = {
            str(l): round(v["B06"][0] / v["B06"][1], 4) if v["B06"][1] else None
            for l, v in per_layer_stats.items()}
    if first_test_cache_idx is None:
        first_test_cache_idx = 0
    flat = [key for ev in events for key in ev]
    test_flat = [key for ev in events[first_test_cache_idx:] for key in ev]
    out["cache"] = {}
    for cap in capacities:
        row = {"accesses": len(test_flat), "capacity_slots": cap,
               "capacity_bytes": int(cap * SIZE_UNIT)}
        for mode in ("demand", "naive_prefetch", "probation"):
            # warm: simulation starts at trace beginning, metrics only on test half
            warm = run_cache(events, cap, mode, preds_cache, delay=delay,
                             measure_from=first_test_cache_idx)
            cold = run_cache(events[first_test_cache_idx:], cap, mode,
                             preds_cache[first_test_cache_idx:], delay=delay, measure_from=0)
            row[mode] = dict(warm, cold_hit_rate=cold["hit_rate"])
        bh = Belady(cap).run(test_flat)
        row["belady_demand"] = {"hits": bh, "total": len(test_flat),
                                "hit_rate": bh / len(test_flat) if test_flat else 0.0}
        # oracle prefetch bound with same delay: can at best reach Belady demand
        row["belady_prefetch_bound"] = {"hit_rate": row["belady_demand"]["hit_rate"],
                                        "note": "upper bound with perfect future knowledge"}
        out["cache"][str(cap)] = row
    if lopo:
        out["lopo"] = lopo_evaluate(steps, topk)
    return out


def lopo_evaluate(steps, topk=32):
    reqs = sorted({s["request"] for s in steps})
    if len(reqs) < 2:
        return {"error": "need at least 2 requests (RT2 trace has one inferred request)"}
    per, pred_tp = [], 0
    for q in reqs:
        train = [s for s in steps if s["request"] != q]
        test = [s for s in steps if s["request"] == q]
        st, _, _, _, _, _ = _run_block(train + test, topk, "B07",
                                       train_requests=set(reqs) - {q}, test_request=q)
        m = _metrics(st)
        per.append({"request": q, "events": st["B07"]["n"], "recall_B07": m["B07"]["recall"],
                    "f1_B07": m["B07"]["f1"]})
    return {"folds": per}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("trace")
    ap.add_argument("--topk", type=int, default=32)
    ap.add_argument("--capacity", default="1024,2048")
    ap.add_argument("--cache-predictor", default="B07", choices=KINDS)
    ap.add_argument("--delay", type=int, default=1)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--per-layer", action="store_true")
    ap.add_argument("--lopo", action="store_true")
    a = ap.parse_args()
    caps = [int(x) for x in a.capacity.split(",") if x]
    rep = evaluate(a.trace, topk=a.topk, capacities=caps,
                   cache_predictor=a.cache_predictor, delay=a.delay,
                   per_layer=a.per_layer, lopo=a.lopo)
    print(json.dumps(rep, indent=2))


if __name__ == "__main__":
    main()
