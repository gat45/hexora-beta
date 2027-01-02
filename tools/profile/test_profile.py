"""Tests hote du profiling multicouche Hexora (sans ADB ni appareil)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import schema
import compare
import flamegraph
import capture_cpu
import capture_wait


def ev(layer, name, ts_ns, dur_ns, phase="cpu", pid=10, tid=1, span_id=1, parent_id=0, **args):
    return {
        "schema": schema.SCHEMA, "span_id": span_id, "parent_id": parent_id,
        "pid": pid, "tid": tid, "layer": layer, "phase": phase, "track": "",
        "name": name, "ts_ns": ts_ns, "dur_ns": dur_ns, "ph": "X", "args": args,
    }


def sample_events():
    return [
        ev("ANDROID", "bridge.handle", 1_000_000, 5_000_000, span_id=1),
        ev("MOBIINFER", "completion", 1_500_000, 4_000_000, pid=20, span_id=2, parent_id=1, tokens=16),
        ev("MOE", "moe.process", 2_000_000, 1_000_000, pid=20, tid=2, span_id=3, parent_id=2),
        ev("STORAGE", "storage.readv_span", 2_200_000, 600_000, pid=20, tid=3, phase="io", span_id=4, parent_id=3),
        ev("GPU", "adreno.kernel", 2_400_000, 200_000, pid=30, tid=4, phase="accel", span_id=5, parent_id=3),
    ]


class ProfileTests(unittest.TestCase):
    def test_schema_validate_and_reject_bad(self):
        ok = sample_events()[0]
        self.assertEqual(schema.validate_event(ok), [])
        bad = dict(ok, layer="NOPE", dur_ns=-1, phase="weird")
        self.assertGreaterEqual(len(schema.validate_event(bad)), 3)
        self.assertTrue(schema.validate_event(dict(ok, dur_ns=True)))

    def test_jsonl_roundtrip_and_chrome_accel_lanes(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "in.jsonl"
            p.write_text("\n".join(json.dumps(e) for e in sample_events()) + "\n{trunc", encoding="utf-8")
            events, warnings = schema.read_jsonl([p])
            self.assertEqual(len(events), 5)
            self.assertTrue(any("truncated tail" in w for w in warnings))
            chrome = schema.to_chrome(events)
            meta = [e for e in chrome if e.get("ph") == "M" and e["name"] == "process_name"]
            names = {m["args"]["name"] for m in meta}
            self.assertIn("STORAGE", names)
            self.assertIn("GPU", names)
            gpu = next(e for e in chrome if e["name"] == "adreno.kernel")
            self.assertGreaterEqual(gpu["pid"], 900000)
            self.assertAlmostEqual(gpu["dur"], 200.0)
            self.assertEqual(gpu["args"]["layer"], "GPU")

    def test_compare_detects_regression_and_improvement(self):
        base = [ev("BACKEND", "http", 1_000_000, 10_000_000, span_id=i, pid=i) for i in range(4)]
        base += [ev("MOE", "moe.process", 1_000_000, 2_000_000, span_id=100 + i, pid=99) for i in range(4)]
        cand = [ev("BACKEND", "http", 1_000_000, 25_000_000, span_id=i, pid=i) for i in range(4)]
        cand += [ev("MOE", "moe.process", 1_000_000, 1_000_000, span_id=100 + i, pid=99) for i in range(4)]
        report = compare.compare_traces(base, cand, threshold_pct=20, min_count=3)
        reg = {(r["key"][0], r["key"][1]): r for r in report["regressions"]}
        imp = {(r["key"][0], r["key"][1]): r for r in report["improvements"]}
        self.assertIn(("BACKEND", "http"), reg)
        self.assertIn(("MOE", "moe.process"), imp)
        self.assertGreater(reg[("BACKEND", "http")]["p95_delta_pct"], 100)
        md = compare.to_markdown(report)
        self.assertIn("Regressions p95", md)
        self.assertIn("BACKEND", md)

    def test_flamegraph_svg_and_folded(self):
        with tempfile.TemporaryDirectory() as d:
            svg = Path(d) / "cpu.svg"
            folded = Path(d) / "cpu.folded"
            events = sample_events()
            text = flamegraph.render_svg(events, title="test")
            self.assertIn("<svg", text)
            self.assertIn("completion", text)
            self.assertIn("adreno.kernel", text)
            n = flamegraph.write_folded(events, folded)
            self.assertGreater(n, 0)
            content = folded.read_text(encoding="utf-8")
            self.assertIn("completion", content)
            self.assertIn("storage.readv_span", content)

    def test_capture_commands_and_perfetto_config(self):
        cmds = capture_cpu.build_commands("adb", "SER", "com.hexora.harness", "4242", 15)
        labels = [c["label"] for c in cmds]
        self.assertEqual(labels[0], "enable_trace_marker")
        self.assertIn("simpleperf", cmds[1]["cmd"])
        self.assertIn("atrace", cmds[2]["cmd"])
        wait_cmds = capture_wait.build_commands("adb", "SER", "com.hexora.harness", 15)
        self.assertTrue(any(c["label"] == "perfetto_record" for c in wait_cmds))
        cfg = capture_wait.perfetto_config(15)
        for needle in ("sched_blocked_reason", "kgsl/kgsl_gpu_activity", "dmabuf_heap/dma_heap_stat",
                       "MEMINFO_MEM_AVAILABLE", "VMSTAT_PGFAULT", "duration_ms: 15000"):
            self.assertIn(needle, cfg)

    def test_convert_cli(self):
        import convert
        with tempfile.TemporaryDirectory() as d:
            inp = Path(d) / "a.jsonl"
            out = Path(d) / "a.trace.json"
            inp.write_text("\n".join(json.dumps(e) for e in sample_events()), encoding="utf-8")
            rc = convert.main(["--out", str(out), str(inp)])
            self.assertEqual(rc, 0)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertTrue(any(e.get("name") == "moe.process" for e in data))


if __name__ == "__main__":
    unittest.main()
