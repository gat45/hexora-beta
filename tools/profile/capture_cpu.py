"""Capture du profil CPU Hexora : Simpleperf + atrace + spans JSONL -> trace Chrome."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    from .schema import read_jsonl, write_chrome
except ImportError:
    from schema import read_jsonl, write_chrome

PKG = "com.hexora.harness"
TRACE_FILES = ["android.trace.jsonl", "backend.trace.jsonl", "native.trace.jsonl"]
ATRACE_CATEGORIES = "sched freq idle am wm gfx view binder_driver input res dalvik"


def build_commands(adb: str, serial: str, package: str, pid: str, duration_s: int) -> list[dict]:
    base = [adb] + (["-s", serial] if serial else [])
    return [
        {
            "label": "enable_trace_marker",
            "cmd": base + ["shell", "run-as", package, "sh", "-c",
                           "mkdir -p files/trace && touch files/trace/enabled"],
        },
        {
            "label": "simpleperf_record",
            "cmd": base + ["shell", "simpleperf", "record", "-p", pid,
                           "--call-graph", "fp", "-f", "1000", "-o",
                           "/data/local/tmp/hexora_cpu.perf.data", "--duration", str(duration_s)],
        },
        {
            "label": "atrace",
            "cmd": base + ["shell", "atrace", "-t", str(duration_s), "-b", "16384", ATRACE_CATEGORIES],
        },
        {
            "label": "pull_simpleperf",
            "cmd": base + ["pull", "/data/local/tmp/hexora_cpu.perf.data"],
        },
        {
            "label": "disable_trace_marker",
            "cmd": base + ["shell", "run-as", package, "sh", "-c", "rm -f files/trace/enabled"],
        },
    ]


def run_commands(commands: list[dict], out_dir: Path, timeout: int = 120) -> list[dict]:
    results = []
    for item in commands:
        cmd = list(item["cmd"])
        if item["label"] == "pull_simpleperf":
            cmd.append(str(out_dir / "hexora_cpu.perf.data"))
        if item["label"] == "atrace":
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 30)
            (out_dir / "atrace.txt").write_text(proc.stdout, encoding="utf-8")
            results.append({"label": item["label"], "rc": proc.returncode,
                            "stderr": proc.stderr.strip()[:300]})
            continue
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        results.append({"label": item["label"], "rc": proc.returncode,
                        "stderr": proc.stderr.strip()[:300]})
    return results


def pull_trace_files(adb: str, serial: str, package: str, out_dir: Path) -> list[str]:
    base = [adb] + (["-s", serial] if serial else [])
    pulled = []
    for name in TRACE_FILES:
        proc = subprocess.run(
            base + ["exec-out", "run-as", package, "cat", "files/trace/" + name],
            capture_output=True, timeout=30,
        )
        if proc.returncode == 0 and proc.stdout:
            (out_dir / name).write_bytes(proc.stdout)
            pulled.append(name)
    return pulled


def convert_dir(out_dir: Path, trace_out: Path) -> dict:
    files = [out_dir / name for name in TRACE_FILES if (out_dir / name).exists()]
    events, warnings = read_jsonl(files)
    summary = write_chrome(events, trace_out)
    summary["warnings"] = warnings
    summary["sources"] = [p.name for p in files]
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--adb", default=shutil.which("adb") or "adb")
    ap.add_argument("--serial", default="")
    ap.add_argument("--package", default=PKG)
    ap.add_argument("--pid", default="$(pidof com.hexora.harness:qwen)")
    ap.add_argument("--duration", type=int, default=20)
    ap.add_argument("--out-dir", default=".")
    ap.add_argument("--trace-out", default="hexora_cpu.trace.json")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--from-dir", help="convertit un dossier de JSONL deja collecte")
    args = ap.parse_args(argv)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.from_dir:
        summary = convert_dir(Path(args.from_dir), Path(args.trace_out))
        print(json.dumps(summary, indent=2))
        return 0

    commands = build_commands(args.adb, args.serial, args.package, args.pid, args.duration)
    manifest = {
        "profile": "cpu",
        "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "package": args.package,
        "duration_s": args.duration,
        "commands": commands,
        "atrace_categories": ATRACE_CATEGORIES,
        "artifacts": ["hexora_cpu.perf.data", "atrace.txt", "hexora_cpu.trace.json"],
    }
    if args.dry_run:
        print(json.dumps(manifest, indent=2))
        return 0

    results = run_commands(commands, out_dir, timeout=args.duration + 60)
    pulled = pull_trace_files(args.adb, args.serial, args.package, out_dir)
    summary = convert_dir(out_dir, Path(args.trace_out))
    manifest["results"] = results
    manifest["pulled"] = pulled
    manifest["summary"] = summary
    (out_dir / "cpu_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"results": results, "pulled": pulled, "summary": summary}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
