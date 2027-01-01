"""Reproduce HX77 harness defects on host, without ADB or an actual device.
PASS means the old defect is observed, not that it is fixed.
"""
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import hx64_campaign as h
from test_hx64_campaign import LOG, STEP, SUMMARY, response


class HX77Witness(unittest.TestCase):
    def test_k1_rejected_before_device(self):
        args = SimpleNamespace(cmd="profile", prompt_index=0, n_max=1,
                               p_min=.7, max_tokens=128, window=76,
                               oracle=False, build="fixture", out=None)
        with patch.object(h, "adb") as adb:
            with self.assertRaisesRegex(ValueError, "invalid modes"):
                h.run(args)
            adb.assert_not_called()
        with self.assertRaisesRegex(ValueError, "unsupported draft cap"):
            h.expected_window(1, 76)

    def test_checkpoint_accepts_invalid_measurement(self):
        meta = dict(build="declared-not-measured", window=76, oracle=False)
        plan = [("speed", 0, 3, .7, [0])]
        row = dict(prompt_index=0, model="fixture", tokens_sha256="not-a-hash",
                   native_tps=-12, validated_tps=-12, timings={})
        sess = dict(phase="speed", rep=0, startup=dict(n_max=3,p_min=.7,window=76),
                    requests=[row])
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"checkpoint.json"
            p.write_text(json.dumps(dict(meta=meta,sessions=[sess])))
            doc, refs = h.restore_state(p, meta, plan)
            self.assertEqual(doc["sessions"][0]["requests"][0]["validated_tps"], -12)
            self.assertEqual(refs[0], ("fixture","not-a-hash"))

    def test_startup_crosses_two_lifetimes(self):
        stale = "old process n_max=3 p_min=0.70 cache=76"
        fresh = "new process n_max=3 p_min=0.70 W=84"
        self.assertEqual(h.startup(stale+"\n"+fresh, 3, .7, 76)["window"], 76)
        with self.assertRaises(ValueError):
            h.startup(fresh, 3, .7, 76)

    def test_stop_before_config_preflight(self):
        args = SimpleNamespace(oracle=False, window=76)
        with patch.object(h, "stop") as stop, patch.object(h, "read", return_value=b"{bad json"):
            with self.assertRaises(json.JSONDecodeError):
                h.session(["fake","fake"], args, "speed",0,3,.7,[0],{})
            stop.assert_called_once()

    def test_chat_hash_type_not_checked(self):
        chat = dict(model="fixture", choices=[dict(finish_reason="length",
                    message=dict(content="visible text"))],
                    usage=dict(completion_tokens=128),
                    timings=dict(predicted_n=128,predicted_ms=1000))
        row = h.token_metrics_chat(chat,128)
        self.assertFalse(row["token_id_hash"])
        refs = {0:(row["model"],row["tokens_sha256"])}
        # A digest with a different namespace is accepted as identical.
        h.check_reference(refs,0,dict(row,token_id_hash=True))
        self.assertNotIn("generation_settings",chat)

    def test_negative_telemetry_accepted(self):
        line = STEP.replace("miss=12","miss=-12").replace("interval_ms=128.1","interval_ms=-1")
        report = h.parse_profile_logcat(line+"\n"+SUMMARY)
        self.assertEqual(report["warnings"],[])
        self.assertEqual(report["groups"]["verify_candidate"]["misses"],-12)
        self.assertGreater(report["groups"]["verify_candidate"]["cache_hit_pct"],100)

    def test_pf_inconsistent_clamped(self):
        report = h.parse_profile_logcat(LOG.replace("pf_used=61","pf_used=160"))
        self.assertEqual(report["warnings"],[])
        self.assertEqual(report["lookahead"]["pf_hit_pct"],100)
        self.assertEqual(report["lookahead"]["pf_used"],160)

    def test_duplicate_field_last_wins(self):
        self.assertEqual(h.fields("miss=12 miss=99")["miss"],99)

    def test_identical_steps_disappear(self):
        # Warmup and separate requests can emit the same raw counter line.
        log = STEP+"\n"+STEP.replace("#3","#4")+"\n"+STEP+"\n"+SUMMARY
        report = h.parse_profile_logcat(log)
        self.assertEqual(len(report["steps"]),2)
        self.assertEqual(report["duplicates"],1)

    def test_missing_native_contract_accepted(self):
        raw = response()
        self.assertNotIn("draft_accounting_version",raw["timings"])
        self.assertNotIn("hx64",raw["timings"])
        self.assertEqual(h.token_metrics(raw,128)["validated_tps"],127)

    def test_boolean_timing_accepted(self):
        raw = response()
        raw["timings"]["predicted_ms"] = True
        self.assertEqual(h.token_metrics(raw,128)["validated_tps"],127000)


if __name__ == "__main__":
    unittest.main()
