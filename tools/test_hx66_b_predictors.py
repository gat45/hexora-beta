import tempfile
import unittest
from pathlib import Path
import hx66_b_predictors as b


def rt2(epoch, layer, rows, phase="VERIFY"):
    flat = [x for row in rows for x in row]
    nused = len(rows[0])
    return (f"RT2 {epoch} {layer} {len(rows)} {nused} 0 {phase} "
            + " ".join(map(str, flat)) + "\n")


def trace(epochs=4, layers=4):
    if isinstance(epochs, int):
        epochs = list(range(1, epochs + 1))
    out = []
    for ei, ep in enumerate(epochs):
        for layer in range(layers):
            rows = [[(layer * 7 + ei * 3 + i) % 16 for i in range(4)],
                    [(layer * 7 + ei * 3 + 5 + i) % 16 for i in range(4)]]
            out.append(rt2(ep, layer, rows))
    return "".join(out)


class Tests(unittest.TestCase):
    def test_parse_identity_and_duplicate_rows(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(rt2(1, 5, [[1, 2, 1], [2, 3, 4]]), encoding="utf-8")
            steps = b.load_steps(str(p))
        slot = steps[0]["layers"][5]
        self.assertEqual(slot["access"], [1, 2, 1, 2, 3, 4])  # duplicates kept
        self.assertEqual(slot["experts"], [1, 2, 3, 4])       # unique identities
        self.assertEqual(slot["rows"], [[1, 2, 1], [2, 3, 4]])

    def test_request_split_on_epoch_restart(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace([1, 2, 1, 2], layers=1), encoding="utf-8")
            steps = b.load_steps(str(p))
        self.assertEqual([s["request"] for s in steps], [0, 0, 1, 1])

    def test_causal_future_invariance(self):
        def run(last_sets):
            m = b.Models()
            preds = []
            for ep in range(4):
                prev = None
                for layer in range(4):
                    actual = last_sets(ep, layer)
                    pr, st = m.predict(layer, prev, 8, {})
                    preds.append((ep, layer, {k: list(v) for k, v in pr.items()}))
                    for base in b.BASE6:
                        rec = len(set(pr[base]) & set(actual)) / len(actual) if actual else 0.0
                        m.recall[layer][base].append(rec)
                    m.update(layer, prev, actual, pr, st, 8)
                    prev = actual
            return preds
        a = run(lambda ep, layer: [(layer * 7 + ep * 3 + i) % 64 for i in range(8)])
        c = run(lambda ep, layer: [(layer * 7 + ep * 3 + i) % 64 for i in range(8)] if ep < 3
                else [255 - i for i in range(8)])
        self.assertEqual([x for x in a if x[0] < 3], [x for x in c if x[0] < 3])
        self.assertEqual([x for x in a if x[0] == 3 and x[1] == 0],
                         [x for x in c if x[0] == 3 and x[1] == 0])

    def test_b08_real_horizons_not_redundant(self):
        m = b.Models()
        actual = [[1, 2, 3, 4] for _ in range(8)]
        prev = None
        for ep in range(8):
            setp = [(ep + i) % 10 for i in range(4)] if ep != 5 else [1, 2, 3, 4]
            pr, st = m.predict(0, prev, 4, {})
            last_st = st
            m.update(0, prev, setp, pr, st, 4)
            prev = setp
        self.assertEqual(len(m.w8), 8)
        self.assertTrue(all(len(f) == 8 for f in last_st["f8"].values()))
        self.assertTrue(all(len(f) == 7 for f in last_st["f7"].values()))
        # f8 contains normalised N+2/N+4/N+8 horizon frequencies
        e = next(iter(last_st["f8"]))
        self.assertNotEqual(last_st["f8"][e][2:5], [0.0, 0.0, 0.0])

    def test_markov_accumulates_transitions(self):
        m = b.Models()
        pr, st = m.predict(0, None, 8, {})
        m.update(0, None, [1, 2], pr, st, 8)
        pr, st = m.predict(0, None, 8, {})
        m.update(0, None, [1, 3], pr, st, 8)
        self.assertEqual(m.temp_counts[(0, 1)][3], 1)
        pr, st = m.predict(0, None, 8, {})
        m.update(0, None, [1, 4], pr, st, 8)
        c = m.temp_counts[(0, 1)]
        self.assertEqual(c[3], 1)   # old transition kept (not overwritten)
        self.assertEqual(c[4], 1)  # new transition accumulated

    def test_sizes_differ_by_quant(self):
        sizes = {b.expert_size(l, e) for l in range(2) for e in range(20)}
        self.assertEqual(sizes, {b.Q4K_BYTES, b.Q6K_BYTES})

    def test_prefetch_delay_not_instant(self):
        ev = [[(0, 1)]]
        pred = [[(0, 1)]]
        instant = b.run_cache(ev, 4, "naive_prefetch", pred, delay=0, measure_from=0)
        delayed = b.run_cache(ev, 4, "naive_prefetch", pred, delay=1, measure_from=0)
        self.assertEqual(instant["hits"], 1)
        self.assertEqual(delayed["hits"], 0)

    def test_naive_wasted_counted(self):
        ev = [[(0, 1)], [(0, 2)], [(0, 3)]]
        pred = [[(0, 9)], [(0, 9)], [(0, 9)]]
        r = b.run_cache(ev, 4, "naive_prefetch", pred, delay=1, measure_from=0)
        self.assertGreater(r["wasted_prefetches"], 0)
        self.assertEqual(r["prefetch_used"], 0)

    def test_b09_oracle_full_even_above_topk(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace(6, layers=2), encoding="utf-8")
            r = b.evaluate(str(p), topk=2, capacities=(32,))
        self.assertEqual(r["models"]["B09"]["recall"], 1.0)
        self.assertEqual(r["models"]["B09"]["precision"], 1.0)

    def test_cache_warm_cold_and_cpu_time(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace(6, layers=2), encoding="utf-8")
            r = b.evaluate(str(p), topk=4, capacities=(16,))
        row = r["cache"]["16"]
        self.assertIn("cold_hit_rate", row["demand"])
        self.assertEqual(row["demand"]["total"], row["belady_demand"]["total"])
        self.assertGreaterEqual(row["belady_demand"]["hit_rate"], row["demand"]["hit_rate"])
        self.assertIsNotNone(r["cpu_ns_per_prediction_event"])
        self.assertFalse(hasattr(b, "simulate_cache"))

    def test_lopo_two_requests_and_single_request(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "m.txt"
            p.write_text(trace([1, 2, 3, 1, 2, 3], layers=2), encoding="utf-8")
            r = b.evaluate(str(p), topk=4, capacities=(16,), lopo=True)
            p2 = Path(d) / "s.txt"
            p2.write_text(trace([1, 2, 3], layers=2), encoding="utf-8")
            r2 = b.evaluate(str(p2), topk=4, capacities=(16,), lopo=True)
        self.assertEqual(len(r["lopo"]["folds"]), 2)
        self.assertIn("error", r2["lopo"])


if __name__ == "__main__":
    unittest.main()
