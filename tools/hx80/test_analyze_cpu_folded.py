import unittest
from analyze_cpu_folded import analyze

class TestFolded(unittest.TestCase):
    def test_inclusive_not_double_counted(self):
        r = analyze("thread;parent;parent;leaf 10\nthread;parent;other 5\nother;abc 5", 20)
        self.assertEqual(r["cycles"], 20)
        self.assertEqual(r["inclusive_nonadditive"][0]["cycles"], 15)
        self.assertEqual(sum(x["cycles"] for x in r["exclusive_leaf"]), 20)

    def test_htp_leaf_union(self):
        r = analyze("t;ggml_hexagon_session::flush_pending(bool, bool);dspqueue_read_noblock.cfi 30\nt;ggml_hexagon_session::flush_pending(bool, bool) 20\nt;elsewhere 50", 100)
        self.assertEqual(r["selected_htp_leaf_pct"], 50)
        self.assertEqual(r["selected_htp_leaf_cycles"], 50)

    def test_invalid_and_wrong_sum(self):
        for text in ("", "t; 1", "t -1", "t 1.5", "t nope"):
            with self.assertRaises(ValueError):
                analyze(text)
        with self.assertRaises(ValueError):
            analyze("t;f 5", 6)

if __name__ == "__main__":
    unittest.main()
