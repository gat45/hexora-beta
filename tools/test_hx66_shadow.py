import math
import tempfile
import unittest
from pathlib import Path
import hx66_shadow as h


def line(kind, idx, tok, miss, iv, span=1):
    return (f"[moe-ssd] {kind} #{idx} tok={tok} used=8 layers=40 miss={miss} hit=1 "
            f"bytes=10MiB interval_ms={iv} span={span}\n")


class TestHX66Shadow(unittest.TestCase):
    def make(self, n=60):
        text = []
        for i in range(n):
            tok = 2 + (i % 3)
            miss = 10 + (i * 7) % 40
            iv = 60 + 4 * tok + 1.0 * miss + (i % 5) * 0.1
            text.append(line("prefill" if i % 2 else "decode", i + 1, tok, miss, round(iv, 2)))
        return "".join(text)

    def test_parse_kinds_and_span(self):
        text = line("prefill", 1, 3, 20, 100.0) + line("decode", 2, 1, 5, 80.0) + \
               line("prefill", 3, 2, 4, 99.0, span=2)
        rows = h.parse_text(text) if hasattr(h, "parse_text") else None
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.log"
            p.write_text(text, encoding="utf-8")
            rows = h.parse(str(p))
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["kind"], "verify")
        self.assertEqual(rows[1]["kind"], "single")

    def test_report_metrics_and_causal(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.log"
            p.write_text(self.make(), encoding="utf-8")
            rows = h.parse(str(p))
        rep = h.report(rows)
        self.assertEqual(rep["steps"], 60)
        self.assertIn("rmse", rep["holdout"]["error"])
        self.assertIn("holdout_error", rep["causal"])
        self.assertIn("slow_detection", rep["causal"])
        self.assertLess(rep["holdout"]["error"]["rmse"], 1.0)
        self.assertLess(rep["causal"]["holdout_error"]["mae"], 25.0)

    def test_singular_returns_error_not_crash(self):
        rows = [{"order": i, "kind": "verify", "tok": 2, "miss": 10, "interval_ms": 100.0,
                 "label": "prefill", "index": i} for i in range(10)]
        rep = h.report(rows)
        self.assertIn("error", rep["holdout"])
        self.assertIn("error", rep["causal"])

    def test_robust_filters_outlier(self):
        rows = [{"order": i, "kind": "verify", "tok": 2, "miss": 10 + i % 3,
                 "interval_ms": 100.0 + i % 2, "label": "prefill", "index": i} for i in range(40)]
        rows[5]["interval_ms"] = 10000.0
        rep = h.report(rows, robust=True)
        self.assertEqual(rep["outliers"], 1)
        self.assertEqual(rep["kept"], 39)


if __name__ == "__main__":
    unittest.main()
