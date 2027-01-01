import tempfile
import unittest
from pathlib import Path
import hx66_shadow as h


def line(label, idx, tok, miss, iv, span=1):
    return (f"[moe-ssd] {label} #{idx} tok={tok} used=8 layers=40 miss={miss} hit=1 "
            f"bytes=10MiB interval_ms={iv} span={span}\n")


def corpus(prompts=3, steps=12, reset=True):
    out = []
    for q in range(prompts):
        for i in range(steps):
            tok = 2 + (i % 3)
            miss = 10 + (i * 7 + q) % 30
            iv = 60 + 4 * tok + 1.0 * miss + (i % 4) * .1
            out.append(line("prefill", (i + 1) if reset else (q * steps + i + 1), tok, miss, round(iv, 2)))
    return "".join(out)


class Tests(unittest.TestCase):
    def test_phase_and_request_reset_only(self):
        txt = corpus(3, 12) + line("decode", 1, 1, 3, 90.0) + line("prefill", 1, 30, 2, 500.0)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(txt, encoding="utf-8")
            rows = h.parse(str(p))
        self.assertEqual({r["kind"] for r in rows}, {"verify", "single", "prompt"})
        self.assertEqual(len({r["request"] for r in rows if r["kind"] == "verify"}), 3)

    def test_gap_not_split_without_flag(self):
        txt = line("prefill", 1, 2, 10, 100) + line("prefill", 5, 2, 10, 101) + line("prefill", 6, 2, 10, 102) + line("prefill", 7, 2, 10, 103)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(txt, encoding="utf-8")
            self.assertEqual(len({r["request"] for r in h.parse(str(p))}), 1)
            self.assertEqual(len({r["request"] for r in h.parse(str(p), split_gaps=True)}), 2)

    def test_chronology_before_phase_filter(self):
        txt = line("decode", 1, 1, 7, 80) + line("prefill", 2, 2, 20, 110) + line("prefill", 3, 2, 30, 120) + line("prefill", 4, 2, 40, 130)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(txt, encoding="utf-8")
            rows = h.parse(str(p))
        feats = {f["row"]["order"]: f for f in h.causal_rows(rows)}
        self.assertEqual(feats[0]["ema_ready"], 0.0)
        self.assertEqual(feats[1]["ema_ready"], 1.0)
        self.assertEqual(feats[1]["ema"], 7.0)
        self.assertEqual(feats[1]["prev_miss"], 7.0)

    def test_robust_keeps_test_outliers_same_train_in_lopo(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i, "tok": 2, "miss": 10 + i % 3, "interval_ms": 100.0 + i % 2}
                for i in range(40)]
        rows[5]["interval_ms"] = 10000.0
        rows[30]["interval_ms"] = 9000.0
        rep = h.fit_eval(rows, lambda r: r["order"] < 20, lambda r: r["order"] >= 20,
                         lambda r: True, robust=True)
        self.assertEqual(rep["n_train_outliers"], 1)
        self.assertEqual(rep["n_test"], 20)

    def test_leak_invariance(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i + 1, "tok": 2 + i % 2, "miss": 10 + i % 5, "interval_ms": 100.0 + i}
                for i in range(12)]
        f1 = h.causal_rows(rows)
        f2 = h.causal_rows(rows[:6] + [dict(r, interval_ms=r["interval_ms"] + 5000, miss=r["miss"] + 99) for r in rows[6:]])
        self.assertEqual(f1[:6], f2[:6])
        self.assertNotEqual(f1[7]["prev_miss"], f2[7]["prev_miss"])

    def test_lopo_per_fold_and_threshold(self):
        rows = []
        for q in range(3):
            for i in range(12):
                rows.append({"order": len(rows), "request": q, "kind": "verify",
                             "native_label": "prefill", "index": i + 1, "tok": 2 + i % 3,
                             "miss": 10 + (i * 7 + q) % 30,
                             "interval_ms": 60 + 4 * (2 + i % 3) + 1.0 * (10 + (i * 7 + q) % 30) + (i % 4) * .1})
        lopo = h.leave_one_prompt_out(rows, lambda r: True, robust=True)
        self.assertEqual(len(lopo["folds"]), 3)
        self.assertIn("threshold_ms", lopo["folds"][0])
        self.assertIn("slow_detection", lopo)

    def test_rt2_layer_pairs_not_merged(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "r.txt"
            p.write_text("RT2 1 0 1 8 1 VERIFY 42 1 2 3 4 5 6 7\n"
                         "RT2 1 1 1 8 1 VERIFY 42 1 2 3 4 5 6 7\n"
                         "RT2 2 0 1 8 1 VERIFY 42 1 2 3 4 5 6 7\n"
                         "RT2 2 1 1 8 1 VERIFY 42 1 2 3 4 5 6 8\n")
            rr = h.rt2_report(str(p))
        self.assertEqual(rr["stats"][0]["unique_pairs"], 16)  # (0,42) != (1,42)
        self.assertEqual(rr["stats"][1]["new_pairs_vs_prev"], 1)  # only (1,8) new
        self.assertTrue(rr["different_layers_are_distinct_pairs"])
        self.assertEqual(rr["verify_events"], 4)

    def test_r07_empty_solve(self):
        self.assertIsNone(h._solve([], []))
        self.assertIsNone(h._solve([[]], [1.0]))

    def test_r08_r10_r11_rt2_lossless(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "r.txt"
            p.write_text("RT2 1 0 2 4 1 VERIFY 1 2 1 3 4 5 6 7\n"
                         "RT2 1 0 1 4 1 VERIFY 9 8 7 6\n"
                         "RT2 1 40 1 4 1 VERIFY 1 2 3 4\n")
            ev = h.parse_rt2(str(p))
        self.assertEqual(len(ev), 2)  # duplicate (1,0) preserved, layer 40 rejected
        self.assertEqual(ev[0]["rows"], [[1, 2, 1, 3], [4, 5, 6, 7]])
        self.assertEqual(ev[0]["experts"], [1, 2, 3, 4, 5, 6, 7])
        self.assertIsNone(ev[0]["request_id"])

    def test_r12_single_boundary_per_request(self):
        txt = (line("prefill", 1, 2, 10, 100) + line("prefill", 2, 2, 10, 101) +
               line("decode", 1, 1, 5, 90) + line("decode", 0, 1, 5, 91) +
               line("prefill", 1, 2, 10, 100) + line("prefill", 2, 2, 10, 101))
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.log"; p.write_text(txt, encoding="utf-8")
            rows = h.parse(str(p))
        self.assertEqual(max(r["request"] for r in rows), 1)

    def test_r13_f1_never_none(self):
        self.assertEqual(h.detect([100, 100], [100, 100], 200)["f1"], 0.0)

    def test_r14_robust_coefficients_match_clean_fit(self):
        rows = [{"order": i, "request": 0, "kind": "verify", "native_label": "prefill",
                 "index": i + 1, "tok": 2 + i % 2, "miss": 10 + i % 4,
                 "interval_ms": 80 + 3 * (2 + i % 2) + 1.0 * (10 + i % 4)}
                for i in range(30)]
        rows[0]["interval_ms"] = 9000.0
        rep = h.fit_eval(rows, lambda r: r["order"] < 20, lambda r: r["order"] >= 20,
                         lambda r: True, robust=True)
        clean = [r for r in rows[:20] if id(r) not in {id(rows[0])}]
        feats = {id(f["row"]): f for f in h.causal_rows(rows)}
        X = [(feats[id(r)]["tok"], feats[id(r)]["ema"], feats[id(r)]["prev_miss"], feats[id(r)]["prev_iv"]) for r in clean]
        Y = [r["interval_ms"] for r in clean]
        co = h._solve(X, Y)
        self.assertAlmostEqual(rep["causal"]["coef"]["tok"], co[1], places=6)
        self.assertAlmostEqual(rep["causal"]["coef"]["prev_miss"], co[3], places=6)


    def test_cli_rejects_kind_alias(self):
        with self.assertRaises(SystemExit):
            h.validate_args(["x.log", "--kind", "verify"])
        h.validate_args(["x.log", "--phase", "verify", "--json", "--robust"])
        with self.assertRaises(SystemExit):
            h.validate_args(["x.log", "--bogus"])
        with self.assertRaises(SystemExit):
            h.validate_args(["x.log", "--phase", "nope"])

    def test_lopo_robust_changes_train_and_keeps_test(self):
        rows = []
        for q in range(3):
            for i in range(12):
                rows.append({"order": len(rows), "request": q, "kind": "verify",
                             "native_label": "prefill", "index": i + 1, "tok": 2 + i % 3,
                             "miss": 10 + (i * 7 + q) % 30,
                             "interval_ms": 60 + 4 * (2 + i % 3) + 1.0 * (10 + (i * 7 + q) % 30)})
        rows[3]["interval_ms"] = 5000.0  # outlier in request 0 train fold when q=1,2
        a = h.leave_one_prompt_out(rows, lambda r: True, robust=False)
        b = h.leave_one_prompt_out(rows, lambda r: True, robust=True)
        self.assertNotEqual(a["error"]["mae"], b["error"]["mae"])
        self.assertEqual(sum(f["n"] for f in b["folds"]), len(rows))

if __name__ == "__main__":
    unittest.main()
