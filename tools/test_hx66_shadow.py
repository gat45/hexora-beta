import tempfile
import unittest
from pathlib import Path
import hx66_shadow as h


def line(label, idx, tok, miss, iv, span=1):
    return (f"[moe-ssd] {label} #{idx} tok={tok} used=8 layers=40 miss={miss} hit=1 "
            f"bytes=10MiB interval_ms={iv} span={span}\n")


def corpus(prompts=3, steps=12):
    out = []
    idx = 1
    for q in range(prompts):
        for i in range(steps):
            tok = 2 + (i % 3)
            miss = 10 + (i * 7 + q) % 30
            iv = 60 + 4 * tok + 1.0 * miss + (i % 4) * .1
            label = "prefill"
            out.append(line(label, idx, tok, miss, round(iv, 2)))
            idx += 1
        idx += 1  # request boundary gap
    return "".join(out)


class Tests(unittest.TestCase):
    def test_phase_and_request_split(self):
        txt = corpus(3, 12) + line("decode", 0, 1, 3, 90.0) + line("prefill", 1, 30, 2, 500.0)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(txt, encoding="utf-8")
            rows = h.parse(str(p))
        self.assertEqual({r["kind"] for r in rows}, {"verify", "single", "prompt"})
        self.assertEqual(len({r["request"] for r in rows if r["kind"] == "verify"}), 3)
        self.assertEqual(sum(1 for r in rows if r["kind"] == "prompt"), 1)

    def test_ema_state_not_zero_marker_and_chronology(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i, "tok": 2, "miss": 0.0 if i == 0 else 5.0, "interval_ms": 100.0 + i}
                for i in range(5)]
        f = h.causal_rows(rows)
        self.assertEqual(f[0]["ema_ready"], 0.0)
        self.assertEqual(f[1]["ema_ready"], 1.0)
        self.assertEqual(f[1]["ema"], 0.0)          # previous miss was really 0
        self.assertEqual(f[2]["prev_miss"], 5.0)

    def test_robust_keeps_test_outliers(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i, "tok": 2, "miss": 10 + i % 3, "interval_ms": 100.0 + (i % 2)}
                for i in range(40)]
        rows[5]["interval_ms"] = 10000.0   # outlier in train half
        rows[30]["interval_ms"] = 9000.0   # outlier in test half
        rep, nout = h.make_splits(rows, lambda r: r["order"] < 20, lambda r: r["order"] >= 20, robust=True)
        self.assertEqual(nout, 1)
        self.assertEqual(rep["n_test"], 20)  # test outlier preserved

    def test_leak_invariance(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i, "tok": 2 + i % 2, "miss": 10 + i % 5, "interval_ms": 100.0 + i}
                for i in range(12)]
        f1 = h.causal_rows(rows)
        f2 = h.causal_rows(rows[:6] + [dict(r, interval_ms=r["interval_ms"] + 5000, miss=r["miss"] + 99) for r in rows[6:]])
        self.assertEqual([x for x in f1[:6]], [x for x in f2[:6]])
        # future change must not alter earlier feature rows at all
        self.assertNotEqual(f1[7]["prev_miss"], f2[7]["prev_miss"])

    def test_lopo_and_baselines(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(corpus(3, 12), encoding="utf-8")
            rows = h.parse(str(p))
        rep = h.fit_eval(rows, lambda r: r["request"] != 0, lambda r: r["request"] == 0)
        self.assertIn("holdout_error", rep["causal"])
        self.assertIn("baselines", rep)
        self.assertIn("persistence", rep["baselines"])
        lopo = h.leave_one_prompt_out(rows)
        self.assertIn("error", lopo)
        self.assertIn("slow_detection", lopo)

    def test_singular_and_rt2(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i, "tok": 2, "miss": 10, "interval_ms": 100.0} for i in range(10)]
        rep = h.fit_eval(rows, lambda r: r["order"] < 5, lambda r: r["order"] >= 5)
        self.assertIn("error", rep["causal"])
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "r.txt"
            p.write_text("RT2 1 0 1 8 1 VERIFY 0 1 2 3 4 5 6 7\nRT2 2 0 2 8 1 VERIFY 0 1 2 3 4 5 6 8 0 1 2 3 4 5 6 9\n")
            rr = h.rt2_report(str(p))
        self.assertEqual(rr["verify_epochs"], 2)
        self.assertEqual(rr["stats"][1]["new_vs_prev"], 2)


if __name__ == "__main__":
    unittest.main()
