"""HX78 host regressions. No ADB or physical device."""
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import hx64_campaign as h
from test_hx64_campaign import LOG, STEP, SUMMARY, response


class HX78Harness(unittest.TestCase):
    def test_checkpoint_revalidates_measurement(self):
        meta = dict(build="fixture", window=76, oracle=False, max_tokens=128)
        plan = [("speed", 0, 3, .7, [0])]
        row = dict(h.token_metrics(response(),128),prompt_index=0)
        sess = dict(phase="speed", rep=0, startup=dict(n_max=3,p_min=.7,window=76), requests=[row])
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"checkpoint.json"
            def write():
                p.write_text(json.dumps(dict(meta=meta,sessions=[sess])))
            write()
            h.restore_state(p,meta,plan)
            for key, wrong in (("tokens_sha256","invalid"),("native_tps",-12),
                               ("validated_tps",128),("timings",{})):
                old = row[key]; row[key]=wrong; write()
                with self.assertRaises(ValueError):
                    h.restore_state(p,meta,plan)
                row[key]=old

    def test_preflight_does_not_stop(self):
        args = SimpleNamespace(oracle=False, window=76)
        with patch.object(h,"stop") as stop, patch.object(h,"read",return_value=b"{bad json"):
            with self.assertRaises(json.JSONDecodeError):
                h.session(["fake","fake"],args,"speed",0,3,.7,[0],{})
            stop.assert_not_called()

    def test_namespace(self):
        row=h.token_metrics(response(),128)
        reference={}
        h.check_reference(reference,0,row)
        with self.assertRaisesRegex(ValueError,"divergence"):
            h.check_reference(reference,0,dict(row,token_id_hash=False))

    def test_negative_telemetry(self):
        line=STEP.replace("miss=12","miss=-12").replace("interval_ms=128.1","interval_ms=-1")
        result=h.parse_profile_logcat(line+"\n"+SUMMARY)
        self.assertTrue(result["warnings"])
        self.assertEqual(result["groups"]["verify_candidate"]["misses"],0)

    def test_inconsistent_prefetch(self):
        result=h.parse_profile_logcat(LOG.replace("pf_used=61","pf_used=160"))
        self.assertTrue(result["warnings"])
        self.assertNotIn("pf_hit_pct",result["lookahead"])

    def test_duplicate_fields(self):
        self.assertEqual(h.fields("miss=12 miss=12")["miss"],12)
        with self.assertRaisesRegex(ValueError,"conflicting duplicate"):
            h.fields("miss=12 miss=99")

    def test_boolean_timing(self):
        raw=response()
        raw["timings"]["predicted_ms"]=True
        with self.assertRaisesRegex(ValueError,"invalid timing"):
            h.token_metrics(raw,128)

    def test_campaign_lock_conflict_and_stale(self):
        import os, time
        with tempfile.TemporaryDirectory() as d:
            lock = Path(d)/("hx64-campaign-"+h.re.sub(r"[^A-Za-z0-9_.-]","_",h.SERIAL)+".lock")
            with patch.object(h.tempfile,"gettempdir",return_value=d):
                with h.campaign_lock():
                    with self.assertRaisesRegex(RuntimeError,"already in progress"):
                        with h.campaign_lock():
                            pass
                self.assertFalse(lock.exists())
                # stale lock owned by a dead pid is recovered
                lock.write_text("999999 1.0\n")
                with h.campaign_lock():
                    self.assertTrue(lock.exists())

    def test_stop_identification(self):
        ok = "arr\u00eat termin\u00e9 [gen=2 pid=42] : gen=2 pid=42 OK (stopLocalApi, unload)"
        h.check_stop(ok, "42")
        for bad in ("arr\u00eat en cours [gen=2 pid=42]", "arr\u00eat termin\u00e9 [gen=2 pid=99] : gen=2 pid=99 OK",
                    "arr\u00eat termin\u00e9 [gen=2 pid=42] : ERREURS: unload", "erreur"):
            with self.assertRaises(ValueError):
                h.check_stop(bad,"42")


if __name__=="__main__":
    unittest.main()
