import contextlib
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import hx64_campaign as h

STEP = "[moe-ssd] prefill #3 tok=4 layers=40 miss=12 hit=33 bytes=20MiB interval_ms=128.1 span=1 pfhit=0"
SUMMARY = """[moe-ssd] adaptive-lookahead-summary: enabled=1 pf_pub=100 pf_used=61 pf_wasted=39 (pf_hit=61.0%)
[moe-ssd] decode-split-summary: layers=40 split=21 io=34.5ms wait_b=24.2ms hidden=10.3ms"""
LOG = STEP+"\n"+SUMMARY


def response(prompt="p"):
    return dict(prompt=prompt,model="fixture",tokens=list(range(128)),tokens_predicted=128,stop=True,
                truncated=False,stop_type="limit",generation_settings=dict(temperature=0,seed=42),
                timings=dict(predicted_n=128,predicted_ms=1000,cache_n=0,
                             draft_accounting_version=2,draft_n=1,draft_n_accepted=1,
                             draft_rollback_rows=0,draft_verify_rows=1,draft_replay_rows=0,
                             draft_checkpoint_restores=0,draft_steps=0,draft_zero_steps=0,
                             draft_partial_steps=0,draft_full_steps=0,
                             hx64=dict(window=76,cap=3,p_min=0.7)))


class TestHX64(unittest.TestCase):
    def test_summary(self):
        r=h.parse_profile_logcat(LOG)
        self.assertEqual(r["warnings"],[])
        self.assertEqual(r["lookahead"],dict(pf_pub=100,pf_used=61,pf_wasted=39,pf_hit_pct=61))
        self.assertEqual(r["split"]["wait_b"],24.2)

    def test_empty_marker(self):
        self.assertIn("empty marker",h.parse_profile_logcat("[moe-ssd]")["warnings"])

    def test_missing(self):
        r=h.parse_profile_logcat(STEP.replace("miss=12",""))
        self.assertIsNone(r["lookahead"]["pf_used"])
        self.assertTrue(r["warnings"])
        self.assertFalse(r["steps"])

    def test_duplicate(self):
        self.assertEqual(len(h.parse_profile_logcat(STEP+"\n"+LOG)["steps"]),1)
        steps = h.parse_profile_logcat(STEP+"\n"+LOG.replace("hit=33","hit=32"))["steps"]
        self.assertEqual(len(steps),2)
        self.assertEqual(steps[0]["epoch"],0)
        self.assertEqual(steps[1]["epoch"],1)

    def test_prompt_and_decode(self):
        lines = [STEP.replace("#3 tok=4","#2 tok=95"), STEP.replace("prefill #3 tok=4","decode #3 tok=1"),LOG]
        self.assertEqual([x["kind"] for x in h.parse_profile_logcat("\n".join(lines))["steps"]],
                         ["prompt","single","verify_candidate"])

    def test_fit(self):
        data=[dict(span=1,kind="verify_candidate",tok=i,miss=j,interval_ms=60+3*i+j)
              for i in [2,3,4] for j in [5,10]]
        self.assertAlmostEqual(h.fit(data)["per_tok"],3)
        self.assertIn("error",h.fit(data[:2]*3))

    def test_adb_failure(self):
        with patch.object(h.subprocess,"run",return_value=SimpleNamespace(returncode=1)):
            with self.assertRaises(RuntimeError):
                h.adb("shell","test")

    def test_tokens(self):
        r=h.token_metrics(response(),128)
        self.assertEqual(len(r["tokens_sha256"]),64)
        self.assertEqual((r["native_tps"],r["validated_tps"]),(128,127))
        self.assertEqual(r["draft_steps"],0)
        with self.assertRaises(ValueError):
            h.check_reference({0:(r["model"],r["tokens_sha256"],True)},0,
                              h.token_metrics(dict(response(),tokens=[0]*128),128))

    def test_schedule(self):
        plan=list(h.schedule([(3,.70),(2,.70)],["speed"],6,list(range(10))))
        self.assertEqual(plan[0][2],plan[3][2])
        self.assertNotEqual(plan[0][-1][0],plan[2][-1][0])
        self.assertEqual(sum(len(s[-1]) for s in plan),120)

    def test_resume(self):
        with tempfile.TemporaryDirectory() as d:
            f=Path(d)/"out"
            f.write_text('{"meta":{"schema":0},"sessions":[]}')
            with self.assertRaises(ValueError):
                h.restore_state(f,{"schema":3},[])
            f.write_text("{")
            with self.assertRaises(ValueError):
                h.restore_state(f,{},[])

    def test_zero_publications(self):
        r=h.parse_profile_logcat(LOG.replace("pf_pub=100 pf_used=61 pf_wasted=39",
                                            "pf_pub=0 pf_used=0 pf_wasted=0"))
        self.assertEqual(r["lookahead"]["pf_pub"],0)
        self.assertNotIn("pf_hit_pct",r["lookahead"])
        self.assertEqual(r["groups"]["verify_candidate"]["misses"],12)

    def test_existing_env(self):
        with patch.object(h,"read",return_value=b"user"),patch.object(h,"install") as change,patch.object(h,"adb",return_value="CPH2747"):
            with self.assertRaisesRegex(ValueError,"preserved"):
                h.run(SimpleNamespace(cmd="profile",prompt_index=0,n_max=3,p_min=.7,max_tokens=128,
                                      window=76,oracle=False,build="x",out=None))
            change.assert_not_called()

    def test_restore_failure(self):
        state={h.CFG:b"original"}
        def write(path,data,expected):
            self.assertEqual(state.get(path),expected)
            state[path]=data
        with patch.object(h,"read",side_effect=state.get),patch.object(h,"install",side_effect=write):
            with self.assertRaises(TimeoutError):
                with h.temporary(h.CFG,b"trial"),h.temporary(h.DEBUG_ENV,b"test"):
                    raise TimeoutError()
        self.assertEqual(state[h.CFG],b"original")
        self.assertIsNone(state[h.DEBUG_ENV])

    def test_wrong_window(self):
        with self.assertRaises(ValueError):
            h.startup("n_max=3 p_min=0.70 W=152",3,.7,76)

    def test_oracle_and_campaign(self):
        route,native="",""
        for layer in range(40):
            route += (f"RT2 5 {layer} 1 8 1 DEC 0 1 2 3 4 5 6 7\n"
                      f"L 5 {layer} 1 8 1 1 8 4 4 DEC f f f0\n"
                      f"S 5 {layer} DEC 1 1 76 76 8 0 0 4 ff\n")
            native += (f"HX47W epoch=5 layer={layer} window=1 managed=1 rows=1 "
                       "unique=8 miss=4 bytes=10 wall_ns=10 pread_ns=8\n")
        with self.assertRaises(ValueError):
            h.oracle.audit(route,native.splitlines()[0],"",cold=False)
        files={h.CFG:b'{"draft_n_max":2,"draft_p_min":0.65,"other":true}'}
        original=files[h.CFG]
        def install(path,data,expected):
            self.assertEqual(files.get(path),expected)
            files[path]=data
        def chunk(path,offset):
            for key,content in zip(h.TRACE,[route,native,"budget=84"]):
                if path.endswith(key):
                    return content,offset+len(content)
            raise AssertionError(path)
        def adb(*args,**kw):
            if args[0]=="forward":
                return "1234"
            if args[0]=="logcat":
                self.assertIn("--pid=42",args)
                return LOG
            if args[1]=="getprop":
                return "CPH2747"
            if args[1]=="date":
                return "1234567890.123"
            if args[1]=="pidof":
                return "42"
            return ""
        def app(s):
            if "runtime.log" in s:
                return "n_max=3 p_min=0.70 W=76"
            if "prefs" in s:
                return '<map><string name="device_token">test</string></map>'
            if "wc -c" in s:
                return "0"
            return "test"
        calls=[]
        def post(url,body,headers):
            if url.endswith("/qwen/stop"):
                return "arr\u00eat termin\u00e9 [gen=1 pid=42] : gen=1 pid=42 OK (stopLocalApi, unload)"
            if body.get("n_predict")==128:
                calls.append(body["prompt"])
                return json.dumps(response(body["prompt"]))
        with tempfile.TemporaryDirectory() as d,contextlib.ExitStack() as stack:
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            for name,fn in dict(adb=adb,app=app,post=post,start=lambda url:None,read=files.get,
                                install=install,trace_chunk=chunk).items():
                stack.enter_context(patch.object(h,name,fn))
            args=SimpleNamespace(cmd="campaign",nmax=[3],pmin=[.70],window=76,phase="both",
                                 reps=6,oracle=True,build="fake",max_tokens=128,out=Path(d)/"r.json")
            h.run(args)
            h.run(args)
            doc=json.loads(args.out.read_text())
            pf=doc["summary"]["profile/3/0.7"]["session_totals_including_warmup"]
            self.assertEqual(pf,dict(pf_pub=600,pf_used=366,pf_wasted=234,pf_hit_pct=61))
            self.assertEqual(len(calls),120)
            self.assertEqual(len(doc["sessions"]),12)
            self.assertEqual(doc["summary"]["speed/3/0.7"]["n"],60)
            self.assertEqual(files[h.CFG],original)
            self.assertIsNone(files[h.DEBUG_ENV])
            self.assertEqual(sum(r["oracle"]["events"] for s in doc["sessions"][:6]
                                 for r in s["requests"]),2400)


if __name__=="__main__":
    unittest.main()
