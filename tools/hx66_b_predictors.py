#!/usr/bin/env python3
"""HX66-B0..B09 offline expert predictors + cache simulation on RT2 traces.

Strictly causal except B09 (Belady oracle bound). Expert identity is (layer, expert).
Evaluation is temporal: warmup on the first half of VERIFY epochs, metrics on the
second half. RT2 has no request_id, phase is native, timestamps absent; epoch is
used as step and is never merged across restarts (grouped by (phase, epoch)).

Usage: hx66_b_predictors.py <rt2-trace> [--topk N] [--capacity 1024,2048]
                            [--json] [--per-layer]
"""
import argparse, json, math
from collections import Counter, OrderedDict, deque

import hx66_shadow as hs

KINDS = ["B00", "B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08", "B09"]
BASE = KINDS[:5]


def load_steps(path):
    ev = [e for e in hs.parse_rt2(path) if e["phase"] == "VERIFY"]
    by_epoch = {}
    for e in ev:
        by_epoch.setdefault(e["epoch"], []).append(e)
    steps = []
    for ep in sorted(by_epoch):
        evs = sorted(by_epoch[ep], key=lambda x: (x["layer"], x["order"]))
        layers = {}
        for e in evs:
            # ordered unique experts; later duplicate (layer) event is merged causally
            layers.setdefault(e["layer"], [])
            for x in e["experts"]:
                if x not in layers[e["layer"]]:
                    layers[e["layer"]].append(x)
        steps.append((ep, layers))
    return steps


class Models:
    def __init__(self, window=8):
        self.win = window
        self.count = {l: Counter() for l in range(40)}
        self.hist = {l: deque(maxlen=window) for l in range(40)}
        self.last = {}
        self.temp_next = {}       # (layer, expert) -> last next-epoch expert list
        self.inter_next = {}      # (layer, prev_layer_expert) -> last layer expert list
        self.error = {l: Counter() for l in range(40)}
        self.recall = {l: {m: deque(maxlen=5) for m in BASE} for l in range(40)}
        w = [0.0] * 7            # bias + 6 features, online logistic
        self.w = w
        self.w8 = [0.0] * 9      # multi-horizon simulated GPU model

    @staticmethod
    def _top(scores, k):
        return [e for e, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))[:k]]

    def _scores(self, ep, layer, prev_layer, last_step_sets):
        cnt = self.count[layer]
        win = Counter()
        for s in self.hist[layer]:
            win.update(s)
        last = self.last.get(layer, [])
        # B02 sliding frequency
        s02 = dict(win)
        for e in last:
            s02[e] = s02.get(e, 0.0) + 0.5
        # B03 temporal Markov from previous-epoch experts of the same layer
        s03 = Counter()
        for e in last:
            for x in self.temp_next.get((layer, e), ()):
                s03[x] += 1
        # B04 inter-layer Markov from previous layer current-epoch experts
        s04 = Counter()
        for e in prev_layer or ():
            for x in self.inter_next.get((layer, e), ()):
                s04[x] += 1
        # B05 residual correction: base + recurrent actual-minus-predicted correction
        s05 = Counter()
        for d in (win, s04):
            for e, v in d.items():
                s05[e] += v
        for e, v in self.error[layer].items():
            s05[e] += 0.5 * v
        # raw score maps
        raw = {
            "B00": dict(cnt),
            "B01": {e: 1.0 for e in last},
            "B02": s02,
            "B03": dict(s03),
            "B04": dict(s04),
            "B05": dict(s05),
        }
        return raw, cnt, win

    def predict_all(self, ep, layer, prev_layer):
        raw, cnt, win = self._scores(ep, layer, prev_layer, None)
        out = {m: self._top(raw[m], self.k) if False else None for m in []}
        return raw

    def predict(self, layer, prev_layer, k, prev_sets):
        raw, cnt, win = self._scores(0, layer, prev_layer, None)
        preds = {m: self._top(raw[m], k) for m in ["B00", "B01", "B02", "B03", "B04", "B05"]}
        # B06 adaptive: pick base model with best recent recall for this layer
        rec = self.recall[layer]
        best = max(BASE, key=lambda m: (sum(rec[m]) / len(rec[m]) if rec[m] else 0.0, m))
        preds["B06"] = preds[best]
        # B07/B08: shared online logistic ranker over candidate union (top 96)
        cand = set()
        for m in BASE:
            cand.update(self._top(raw[m], 64))
        prev_set = {e: 1.0 for e in self.last.get(layer, [])}
        pl_set = {e: 1.0 for e in (prev_layer or ())}
        s03 = raw["B03"]
        s04 = raw["B04"]
        mx = lambda d: max(d.values()) if d else 1.0
        mn = lambda v, m: v / m
        feats7, feats9 = {}, {}
        older = dict(prev_sets)  # layers -> sets from prior epochs not needed
        for e in cand:
            f = [1.0,
                 mn(cnt.get(e, 0), mx(cnt)),
                 mn(win.get(e, 0), mx(win)),
                 prev_set.get(e, 0.0),
                 pl_set.get(e, 0.0),
                 mn(s03.get(e, 0), mx(s03)),
                 mn(s04.get(e, 0), mx(s04))]
            feats7[e] = f
            feats9[e] = f + [0.5 * prev_set.get(e, 0.0), 0.25 * pl_set.get(e, 0.0)]
        def score(w, f):
            return sum(a * b for a, b in zip(w, f))
        s7 = {e: score(self.w, f) for e, f in feats7.items()}
        s8 = {e: score(self.w8, f) for e, f in feats9.items()}
        preds["B07"] = self._top(s7, k)
        preds["B08"] = self._top(s8, k)
        state = {"raw": raw, "feats7": feats7, "feats9": feats9, "s7": s7, "s8": s8,
                 "best": best, "cand": cand}
        return preds, state

    def update(self, layer, prev_layer, actual, orig_preds, state, k):
        aset = set(actual)
        raw = state["raw"]
        # online logistic updates (labels: candidate in actual)
        for model, feats, w, lr in (("w", state["feats7"], self.w, 0.08),
                                    ("w8", state["feats9"], self.w8, 0.08)):
            for e, f in feats.items():
                y = 1.0 if e in aset else 0.0
                z = sum(a * b for a, b in zip(w, f))
                p = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, z))))
                g = lr * (y - p)
                for i in range(len(w)):
                    w[i] += g * f[i]
        # temporal transitions: previous epoch experts -> current actual
        for e in self.last.get(layer, []):
            self.temp_next[(layer, e)] = list(actual)
        # interlayer transitions: previous layer actual -> this layer actual
        for e in (prev_layer or ()):
            self.inter_next[(layer, e)] = list(actual)
        # residual errors: actual not covered by B05 prediction
        pred05 = set(orig_preds.get("B05", []))
        err = self.error[layer]
        for e in aset - pred05:
            err[e] += 1.0
        for e in pred05 - aset:
            err[e] *= 0.8
        # update windows/counts/last
        self.last[layer] = list(actual)
        self.hist[layer].append(list(actual))
        self.count[layer].update(actual)


class Belady:
    def __init__(self, cap):
        self.cap = cap
        self.cache = set()

    def run(self, accesses):
        n = len(accesses)
        nxt = [None] * n
        last_seen = {}
        for i in range(n - 1, -1, -1):
            x = accesses[i]
            nxt[i] = last_seen.get(x)
            last_seen[x] = i
        hits = 0
        cache = set()
        pos = {}
        for i, x in enumerate(accesses):
            if x in cache:
                hits += 1
            else:
                if len(cache) >= self.cap:
                    victim = max(cache, key=lambda y: nxt[pos[y]] if nxt[pos[y]] is not None else 10**18)
                    cache.remove(victim)
                cache.add(x)
            pos[x] = i
        return hits


def simulate_cache(access_by_layer, preds_by_layer, cap, mode):
    """mode: demand | naive_prefetch | probation | least_stale."""
    main_cap = cap if mode in ("demand", "naive_prefetch") else int(cap * 0.75)
    prob_cap = 0 if mode in ("demand", "naive_prefetch") else cap - main_cap
    main = OrderedDict()
    prob = OrderedDict()
    use_count = Counter()
    hits = prob_hits = miss = 0
    wasted = 0
    for key in access_by_layer:  # ordered (layer, expert) accesses per step encoded in dict order
        pass
    return None


def run_cache(events, cap, mode, predictions):
    """events: list of list of (layer, expert); predictions aligned per event."""
    main = OrderedDict()
    prob = OrderedDict()
    main_cap = cap if mode != "probation" else int(cap * 0.75)
    prob_cap = 0 if mode == "probation" else 0
    if mode == "probation":
        prob_cap = cap - main_cap
    hits = 0
    total = 0
    wasted = 0
    for idx, ev in enumerate(events):
        if mode == "naive_prefetch":
            for key in predictions[idx][:prob_cap if prob_cap else cap // 4]:
                if key in main:
                    main.move_to_end(key)
                else:
                    main[key] = True
                    if len(main) > main_cap:
                        main.popitem(last=False)
        elif mode == "probation":
            for key in predictions[idx][:prob_cap]:
                if key not in main and key not in prob:
                    prob[key] = True
                    if len(prob) > prob_cap:
                        prob.popitem(last=False)
                        wasted += 1
        for key in ev:
            total += 1
            if key in main:
                hits += 1
                main.move_to_end(key)
            elif key in prob:
                hits += 1
                del prob[key]
                main[key] = True
                if len(main) > main_cap:
                    main.popitem(last=False)
            else:
                main[key] = True
                if len(main) > main_cap:
                    main.popitem(last=False)
    return {"hits": hits, "total": total, "hit_rate": hits / total if total else 0.0,
            "wasted_prefetches": wasted}


def evaluate(path, topk=32, capacities=(1024, 2048)):
    steps = load_steps(path)
    models = Models()
    models.k = topk
    eval_start = len(steps) // 2
    # collect predictions and accesses for cache trace (test half only)
    cache_events, cache_preds = [], []
    stats = {m: {"tp": 0, "fp": 0, "fn": 0, "n": 0} for m in KINDS}
    per_layer = {l: {"B06": [0, 0], "B04": [0, 0], "B07": [0, 0], "B09": [0, 0]} for l in range(40)}
    for si, (ep, layers) in enumerate(steps):
        prev_layer = None
        for layer in sorted(layers):
            actual = layers[layer]
            aset = set(actual)
            prev_sets = {}
            # predictions BEFORE this layer (causal): B09 = actual oracle
            preds, state = models.predict(layer, prev_layer, topk, prev_sets)
            preds["B09"] = list(actual)[:len(actual)]
            if si >= eval_start:
                for m in KINDS:
                    p = set(preds[m][:topk])
                    tp = len(p & aset)
                    fp = len(p - aset)
                    fn = len(aset - p)
                    st = stats[m]
                    st["tp"] += tp; st["fp"] += fp; st["fn"] += fn; st["n"] += 1
                    if m in per_layer[layer]:
                        per_layer[layer][m][0] += tp
                        per_layer[layer][m][1] += tp + fn
                # cache trace uses (layer, expert) pairs ordered as actual
                cache_events.append([(layer, x) for x in actual])
                cache_preds.append([(layer, x) for x in preds["B06"][:topk]])
            # update base-model recall for B06 selection
            for m in BASE:
                p = set(preds[m][:topk])
                rec = len(p & aset) / len(aset) if aset else 0.0
                models.recall[layer][m].append(rec)
            models.update(layer, prev_layer, actual, preds, state, topk)
            prev_layer = actual
    out = {"trace": path, "verify_epochs": len(steps), "eval_epochs": len(steps) - eval_start,
           "topk": topk, "models": {}}
    for m in KINDS:
        st = stats[m]
        prec = st["tp"] / (st["tp"] + st["fp"]) if st["tp"] + st["fp"] else 0.0
        rec = st["tp"] / (st["tp"] + st["fn"]) if st["tp"] + st["fn"] else 0.0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        out["models"][m] = {"precision": round(prec, 4), "recall": round(rec, 4),
                            "f1": round(f1, 4), "events": st["n"]}
    out["per_layer_B06_recall"] = {
        str(l): round(v["B06"][0] / v["B06"][1], 4) if v["B06"][1] else None
        for l, v in per_layer.items()}
    # Belady access sequence is the same event stream flattened
    flat = [key for ev in cache_events for key in ev]
    out["cache"] = {}
    for cap in capacities:
        row = {"accesses": len(flat), "capacity_slots": cap}
        for mode in ("demand", "naive_prefetch", "probation"):
            row[mode] = run_cache(cache_events, cap, mode, cache_preds)
        bh = Belady(cap).run(flat)
        row["belady_oracle"] = {"hits": bh, "total": len(flat),
                                "hit_rate": bh / len(flat) if flat else 0.0}
        out["cache"][str(cap)] = row
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("trace")
    ap.add_argument("--topk", type=int, default=32)
    ap.add_argument("--capacity", default="1024,2048")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--per-layer", action="store_true")
    a = ap.parse_args()
    caps = [int(x) for x in a.capacity.split(",") if x]
    rep = evaluate(a.trace, topk=a.topk, capacities=caps)
    if not a.per_layer:
        rep.pop("per_layer_B06_recall", None)
    print(json.dumps(rep, indent=2))


if __name__ == "__main__":
    main()
