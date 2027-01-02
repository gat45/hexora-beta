"""Capture du profil attente Hexora : Perfetto (sched/blocked/freq/binder) + timeline accel."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

try:
    from .capture_cpu import PKG, TRACE_FILES, convert_dir
except ImportError:
    from capture_cpu import PKG, TRACE_FILES, convert_dir


def perfetto_config(duration_s: int = 20, buffer_kb: int = 16384) -> str:
    return f"""buffers {{
  size_kb: {buffer_kb}
  fill_policy: RING_BUFFER
}}
data_sources {{
  config {{
    name: "linux.ftrace"
    ftrace_config {{
      ftrace_events: "sched/sched_switch"
      ftrace_events: "sched/sched_waking"
      ftrace_events: "sched/sched_blocked_reason"
      ftrace_events: "power/cpu_frequency"
      ftrace_events: "power/cpu_idle"
      ftrace_events: "binder/binder_transaction"
      ftrace_events: "binder/binder_transaction_received"
      ftrace_events: "fence/sync_wait_start"
      ftrace_events: "fence/sync_wait_end"
      ftrace_events: "kgsl/kgsl_gpu_activity"
      ftrace_events: "dmabuf_heap/dma_heap_stat"
      atrace_categories: "sched freq idle am wm gfx view binder_driver input res dalvik"
      atrace_apps: "{PKG}"
      buffer_size_kb: 4096
      drain_period_ms: 250
    }}
  }}
}}
data_sources {{
  config {{
    name: "linux.process_stats"
    process_stats_config {{
      scan_all_processes_on_start: true
      proc_stats_poll_ms: 1000
    }}
  }}
}}
data_sources {{
  config {{
    name: "linux.sys_stats"
    sys_stats_config {{
      stat_period_ms: 1000
      stat_counters: STAT_CPU_TIMES
      stat_counters: STAT_FORK_COUNT
      meminfo_period_ms: 1000
      meminfo_counters: MEMINFO_MEM_AVAILABLE
      meminfo_counters: MEMINFO_MEM_FREE
      meminfo_counters: MEMINFO_BUFFERS
      meminfo_counters: MEMINFO_CACHED
      meminfo_counters: MEMINFO_SHMEM
      meminfo_counters: MEMINFO_SWAP_FREE
      vmstat_period_ms: 1000
      vmstat_counters: VMSTAT_PGFAULT
      vmstat_counters: VMSTAT_PGMAJFAULT
      vmstat_counters: VMSTAT_PSWPIN
      vmstat_counters: VMSTAT_PSWPOUT
    }}
  }}
}}
duration_ms: {int(duration_s) * 1000}
flush_period_ms: 5000
write_into_file: true
"""


def build_commands(adb: str, serial: str, package: str, duration_s: int) -> list[dict]:
    base = [adb] + (["-s", serial] if serial else [])
    return [
        {"label": "enable_trace_marker",
         "cmd": base + ["shell", "run-as", package, "sh", "-c",
                        "mkdir -p files/trace && touch files/trace/enabled"]},
        {"label": "push_config",
         "cmd": base + ["push", "perfetto_wait.pbtxt", "/data/local/tmp/hexora_wait.pbtxt"]},
        {"label": "perfetto_record",
         "cmd": base + ["shell", "perfetto", "--txt", "-c", "/data/local/tmp/hexora_wait.pbtxt",
                        "-o", "/data/local/tmp/hexora_wait.perfetto-trace"]},
        {"label": "pull_perfetto",
         "cmd": base + ["pull", "/data/local/tmp/hexora_wait.perfetto-trace", "hexora_wait.perfetto-trace"]},
        {"label": "meminfo_snapshot",
         "cmd": base + ["shell", "sh", "-c",
                        "cat /proc/meminfo; echo ---; cat /proc/vmstat; echo ---; cat /proc/self/fdinfo/* 2>/dev/null | head -200"]},
        {"label": "disable_trace_marker",
         "cmd": base + ["shell", "run-as", package, "sh", "-c", "rm -f files/trace/enabled"]},
    ]


def run_commands(commands: list[dict], out_dir: Path, timeout: int = 120) -> list[dict]:
    results = []
    for item in commands:
        cmd = list(item["cmd"])
        if item["label"] == "push_config":
            cfg = out_dir / "perfetto_wait.pbtxt"
            cmd[cmd.index("perfetto_wait.pbtxt")] = str(cfg)
        if item["label"] == "pull_perfetto":
            cmd[-1] = str(out_dir / "hexora_wait.perfetto-trace")
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 60)
        if item["label"] == "meminfo_snapshot":
            (out_dir / "mem_snapshot.txt").write_text(proc.stdout, encoding="utf-8")
        results.append({"label": item["label"], "rc": proc.returncode,
                        "stdout": proc.stdout.strip()[:400] if item["label"] == "meminfo_snapshot" else "",
                        "stderr": proc.stderr.strip()[:300]})
    return results


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--adb", default=shutil.which("adb") or "adb")
    ap.add_argument("--serial", default="")
    ap.add_argument("--package", default=PKG)
    ap.add_argument("--duration", type=int, default=20)
    ap.add_argument("--out-dir", default=".")
    ap.add_argument("--trace-out", default="hexora_wait.trace.json")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--from-dir", help="convertit un dossier de JSONL deja collecte")
    args = ap.parse_args(argv)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.from_dir:
        summary = convert_dir(Path(args.from_dir), Path(args.trace_out))
        print(json.dumps(summary, indent=2))
        return 0

    config = perfetto_config(args.duration)
    (out_dir / "perfetto_wait.pbtxt").write_text(config, encoding="utf-8")
    commands = build_commands(args.adb, args.serial, args.package, args.duration)
    manifest = {
        "profile": "wait",
        "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "package": args.package,
        "duration_s": args.duration,
        "accelerator_tracks": ["CPU", "GPU", "NPU", "MEMORY", "STORAGE"],
        "commands": commands,
        "artifacts": ["hexora_wait.perfetto-trace", "perfetto_wait.pbtxt", "mem_snapshot.txt", "hexora_wait.trace.json"],
    }
    if args.dry_run:
        print(json.dumps({"manifest": manifest, "config": config}, indent=2))
        return 0

    results = run_commands(commands, out_dir, timeout=args.duration + 60)
    summary = convert_dir(out_dir, Path(args.trace_out))
    manifest["results"] = results
    manifest["summary"] = summary
    (out_dir / "wait_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"results": results, "summary": summary}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
