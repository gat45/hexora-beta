import tempfile
import unittest
from pathlib import Path
import hx66_b_predictors as b


def rt2(epoch, layer, experts, phase="VERIFY"):
    # rows_n=1, nused=len(experts)
    return f"RT2 {epoch} {layer} 1 {len(experts)} 0 {phase} " + " ".join(map(str, experts)) + "\n"


def trace(prompts=4):
    out = []
    for ep in range(1, prompts + 1):
        for layer in range(40):
            out.append(rt2(ep, layer, [(layer * 7 + ep * 3 + i) % 256 for i in range(8)]))
    return "".join(out)


class Tests(unittest.TestCase):
    def test_parse_and_identity(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace(2), encoding="utf-8")
            steps = b.load_steps(str(p))
        self.assertEqual(len(steps), 2)
        self.assertEqual(len(steps[0][1]), 40)
        self.assertTrue(all(isinstance(k, int) for k in steps[0][1]))

    def test_causal_future_invariance(self):
        def run(last_sets):
            m = b.Models()
            m.k = 8
            preds = []
            for ep in range(4):
                prev = None
                for layer in range(4):
                    actual = last_sets(ep, layer)
                    pr, st = m.predict(layer, prev, 8, {})
                    preds.append((ep, layer, {k: list(v) for k, v in pr.items()}))
                    for base in b.BASE:
                        rec = len(set(pr[base]) & set(actual)) / len(actual) if actual else 0.0
                        m.recall[layer][base].append(rec)
                    m.update(layer, prev, actual, pr, st, 8)
                    prev = actual
            return preds
        a = run(lambda ep, layer: [(layer * 7 + ep * 3 + i) % 64 for i in range(8)])
        c = run(lambda ep, layer: [(layer * 7 + ep * 3 + i) % 64 for i in range(8)] if ep < 3
                else [255 - i for i in range(8)])
        # predictions made before epoch 3 are identical ; epoch 3 sees the past only
        self.assertEqual([x for x in a if x[0] < 3], [x for x in c if x[0] < 3])
        self.assertEqual([x for x in a if x[0] == 3 and x[1] == 0],
                         [x for x in c if x[0] == 3 and x[1] == 0])

    def test_b09_oracle_and_cache_bounds(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace(6), encoding="utf-8")
            r = b.evaluate(str(p), topk=8, capacities=(128,))
        self.assertEqual(r["models"]["B09"]["precision"], 1.0)
        self.assertEqual(r["models"]["B09"]["recall"], 1.0)
        row = r["cache"]["128"]
        self.assertEqual(row["demand"]["total"], row["belady_oracle"]["total"])
        self.assertGreaterEqual(row["belady_oracle"]["hit_rate"], row["demand"]["hit_rate"])

    def test_belady_optimal_on_known_sequence(self):
        seq = [0, 1, 2, 0, 1, 2, 0, 1, 2]
        # capacity 2, optimal: 0m 1m 2m(evict 1) 0h 1m(evict 0) 2h 0m(evict 2) 1h 2m = 3 hits
        self.assertEqual(b.Belady(2).run(seq), 3)

    def test_cache_equal_capacity(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.txt"
            p.write_text(trace(6), encoding="utf-8")
            r = b.evaluate(str(p), topk=8, capacities=(128,))
        row = r["cache"]["128"]
        for m in ("demand", "naive_prefetch", "probation", "belady_oracle"):
            self.assertEqual(row[m]["total"], row["demand"]["total"])


if __name__ == "__main__":
    unittest.main()
