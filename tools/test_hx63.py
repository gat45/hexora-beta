import unittest
from collections import Counter
import hx63 as h


class Trial(unittest.TestCase):
    def test_schedule(self):
        counts = Counter((phase, mode) for phase, rep, mode in h.campaign()
                         for _ in h.co.PROMPTS)
        self.assertEqual(len(counts), 8)
        self.assertEqual(set(counts.values()), {60})

    def test_profiles(self):
        for phase, rep, mode in h.campaign():
            for q in (1, 2, 4):
                env, cfg = h.settings(mode, q, phase == "profile", "sample")
                self.assertEqual(cfg["cache_slots"] + cfg["prefetch"], 132)
                self.assertEqual(cfg["prefetch"], q if mode in ("ufs","both") else 0)
                self.assertEqual(env["HEXORA_HX63_ENTROPY"], mode in ("entropy","both"))
                for key in h.TRACES:
                    self.assertEqual(key in env, phase == "profile")

    def test_oracle(self):
        rt, hx = "", ""
        for layer in range(40):
            rt += (f"RT2 5 {layer} 1 8 1 DEC 0 1 2 3 4 5 6 7\n"
                   f"L 5 {layer} 1 8 1 1 8 4 4 DEC f f f0\n"
                   f"S 5 {layer} DEC 1 1 132 80 8 0 0 4 ff\n")
            hx += (f"HX47W epoch=5 layer={layer} window=1 managed=1 rows=1 "
                   "unique=8 miss=4 bytes=10 wall_ns=10 pread_ns=8\n")
        self.assertEqual(h.co.audit(rt,hx,"budget=84")["events"], 40)
        for bad in (hx.replace("miss=4","miss=3",1), hx.splitlines(True)[0]):
            with self.assertRaises(ValueError):
                h.co.audit(rt,bad,"budget=84")

    def test_tokens(self):
        t = dict(predicted_n=128, predicted_ms=1000, cache_n=0, draft_accounting_version=2,
                 draft_n=3, draft_n_accepted=0, draft_rollback_rows=3, draft_verify_rows=4,
                 draft_replay_rows=1, draft_checkpoint_restores=1, draft_steps=1,
                 draft_zero_steps=1, draft_partial_steps=0, draft_full_steps=0)
        resp = dict(tokens=list(range(128)), timings=t, model="fixture", stop=True,
                    truncated=False, stop_type="limit", tokens_predicted=128,
                    generation_settings={"speculative.types":"draft-dflash","temperature":0,"seed":42})
        ref = h.validate(resp,None)
        self.assertEqual(ref["validated_tps"],127)
        with self.assertRaises(ValueError):
            h.validate(dict(resp,tokens=[1]*128),ref)
        t["draft_rollback_rows"] = 0
        with self.assertRaises(ValueError):
            h.validate(resp,ref)


if __name__ == "__main__":
    unittest.main()
