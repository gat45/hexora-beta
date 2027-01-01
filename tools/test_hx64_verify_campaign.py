"""Offline harness integration only. Synthetic timings must never be published."""
import base64
import contextlib
import io
import json
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import hx64 as h


class Campaign(unittest.TestCase):
    def test_device_protocol(self):
        state = {}
        traces = {}
        calls = []
        def adb(command, **kw):
            cmd = command[3:]
            val = b""
            if cmd[0] == "forward":
                pass
            elif cmd[1] == "getprop":
                val = b"CPH2747"
            elif cmd[1] == "pidof":
                val = b"42"
            elif cmd[1] == "am":
                pass
            else:
                shell = cmd[1]
                self.assertNotIn("runtime.json", shell)
                self.assertNotIn("backup", shell)
                if "printf %s" in shell:
                    payload = shell.split("printf %s ")[1].split()[0]
                    self.assertNotIn("env",state)
                    state["env"] = base64.b64decode(payload)
                    traces.clear()
                elif "cat files/backend" in shell:
                    val = b"fake"
                elif "cat files/debug" in shell:
                    val = state["env"]
                elif "tail -c" in shell:
                    offset, name = re.search(r"tail -c \+(\d+) (\S+)",shell).groups()
                    val = base64.b64encode(traces[name][int(offset)-1:])
                elif "rm -- files/debug" in shell:
                    del state["env"]
                elif not any(key in shell for key in ("test !", "wc -c", "rm -f --")):
                    raise AssertionError(shell)
                elif "wc -c" in shell:
                    val = b"0"
            return SimpleNamespace(stdout=val)

        @contextlib.contextmanager
        def request(req,timeout):
            if req.full_url.endswith("/health"):
                yield SimpleNamespace(status=200)
                return
            data = json.loads(req.data)
            env = dict(row.split("=",1) for row in state["env"].decode().splitlines())
            profile = env["HEXORA_HX64_MODE"] == "2"
            calls.append((profile,data["prompt"]))
            if profile:
                rt, hx = "", ""
                for l in range(40):
                    rt += (f"RT2 5 {l} 1 8 1 DEC 0 1 2 3 4 5 6 7\n"
                           f"L 5 {l} 1 8 1 1 8 4 4 DEC f f f0\n"
                           f"S 5 {l} DEC 1 1 76 76 8 0 0 4 ff\n")
                    hx += (f"HX47W epoch=5 layer={l} window=1 managed=1 rows=1 "
                           "unique=8 miss=4 bytes=10 wall_ns=10 pread_ns=8\n")
                for key, raw in zip(h.TRACES,(rt,hx,"budget=84\n")):
                    name = "files/" + env[key].split("/")[-1]
                    traces[name] = traces.get(name,b"") + raw.encode()
            metrics = dict(profile=profile, failures=0, context=16384, cap=int(env["HEXORA_HX64_K"]),
                           window=80 if env["HEXORA_HX64_K"]=="2" else 76, p_min=float(env["HEXORA_DRAFT_P_MIN"]), missing_io=0,
                           draft_us=1,sample_us=2,restore_us=0,trim_us=4)
            for key in ("calls","decode_us","sync_us","wait_ns","bytes"):
                metrics[key] = [[0]*8 for _ in range(3)]
            metrics["calls"][1][2] = 1
            metrics["decode_us"][1][2] = 100
            t = dict(predicted_n=128,predicted_ms=1000,cache_n=0,draft_accounting_version=2,
                     draft_n=1,draft_n_accepted=1,draft_rollback_rows=0,draft_verify_rows=1,
                     draft_replay_rows=0,draft_checkpoint_restores=0,draft_steps=1,draft_zero_steps=0,
                     draft_partial_steps=0,draft_full_steps=1,hx64=metrics,draft_step_ms_avg=1)
            resp = dict(tokens=list(range(128)),timings=t,model="fixture",stop=True,prompt=data["prompt"],
                        truncated=False,stop_type="limit",tokens_predicted=128,
                        generation_settings={"speculative.types":"draft-dflash","temperature":0,"seed":42})
            yield io.StringIO(json.dumps(resp))

        with tempfile.TemporaryDirectory() as tmp, patch.object(h.subprocess,"run",adb), \
                patch.object(h.urllib.request,"urlopen",request), contextlib.redirect_stdout(io.StringIO()):
            out = Path(tmp)/"trial"
            h.run(SimpleNamespace(adb="mock",serial="fake",out=out,full=False,baseline_only=False,window=None))
            summary = json.loads((out/"summary.json").read_text())
            self.assertEqual(summary["speed/k2p70"]["window"],80)
            self.assertIsNone(summary["speed/k2p70"]["paired_gain_pct"])
            self.assertEqual(summary["speed/k3p70"]["window"],76)
            self.assertEqual(len(calls),480)
            self.assertEqual(sum(p for p,_ in calls),240)
            self.assertNotIn("env",state)
            self.assertEqual(len(json.loads((out/"summary.json").read_text())),8)
            graphs = json.loads((out/"profile.json").read_text())["weighted_means_per_call"]
            self.assertEqual(graphs["k3p70/verify_2"]["calls"],60)


if __name__ == "__main__":
    unittest.main()

