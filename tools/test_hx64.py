import unittest
from collections import Counter
import hx64 as h


class Trial(unittest.TestCase):
    def test_schedule(self):
        counts = Counter((phase, mode) for phase, rep, mode in h.campaign(h.MATRIX)
                         for _ in h.co.PROMPTS)
        self.assertEqual(len(counts), 40)
        self.assertEqual(set(counts.values()), {60})
        self.assertEqual(sum(counts.values()), 2400)

    def test_modes(self):
        for phase, rep, mode in h.campaign(h.MATRIX):
            env = h.settings(mode,phase == "profile","trial")
            self.assertEqual(env["HEXORA_CONTEXT_SIZE"],16384)
            self.assertEqual(int(env["HEXORA_HX64_K"]),int(mode[1]))
            self.assertEqual(float(env["HEXORA_DRAFT_P_MIN"]),int(mode[3:])/100)
            for key in h.TRACES:
                self.assertEqual(key in env, phase == "profile")

    def test_paired(self):
        v = {"speed/k3p70":dict(native=[10]*60, validated=[10]*60),
             "speed/k2p70":dict(native=[12]*60, validated=[12]*60)}
        self.assertIsNone(h.summarize(v)["speed/k2p70"]["paired_gain_pct"])
        self.assertAlmostEqual(h.summarize(v,76)["speed/k2p70"]["paired_gain_pct"],20)
        v["speed/k2p70"]["validated"].pop()
        with self.assertRaises(ValueError):
            h.summarize(v)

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
        hx = dict(profile=True, failures=0, context=16384, cap=3, window=76,
                  p_min=.7, missing_io=0)
        t["hx64"] = hx
        for key in ("calls","decode_us","sync_us","wait_ns","bytes"):
            hx[key] = [[0]*8 for _ in range(3)]
        hx["calls"][1][4] = hx["calls"][2][2] = 1
        hx["decode_us"][1][4] = 45000
        hx["sync_us"][1][4] = 10000
        hx["wait_ns"][1][4] = 8000000
        def check(r, expected=None):
            return h.validate(r, expected, h.BASE, True, 76)
        ref = check(resp)
        self.assertEqual(ref["validated_tps"],127)
        self.assertEqual(ref["native_tps"],128)
        self.assertEqual(ref["graphs"]["verify_4"]["target_ms"],55)
        self.assertEqual(ref["graphs"]["verify_4"]["io_wait_ms"],8)
        with self.assertRaises(ValueError):
            check(dict(resp,tokens=[1]*128),ref)
        for key, value in (("cap",4),("failures",1),("window",152),("missing_io",1)):
            with self.assertRaises(ValueError):
                check(dict(resp,timings=dict(t,hx64=dict(hx,**{key:value}))))
        hx["calls"][2][2] = 0
        with self.assertRaises(ValueError):
            check(resp)


if __name__ == "__main__":
    unittest.main()
