"""Schema unifie des traces Hexora (JSONL) et conversion Chrome Trace Event Format."""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Iterable

SCHEMA = "hexora.trace.v1"
LAYERS = [
    "GENESIS", "ANDROID", "VOICE", "NEXUS", "BACKEND", "MOBIINFER",
    "MOE", "CPU", "GPU", "NPU", "MEMORY", "STORAGE",
]
PHASES = ["cpu", "wait", "accel", "io", "alloc"]
ACCEL_LAYERS = ["GPU", "NPU", "MEMORY", "STORAGE"]


def validate_event(event: dict) -> list[str]:
    errors: list[str] = []
    if not isinstance(event, dict):
        return ["event is not an object"]
    if event.get("schema") != SCHEMA:
        errors.append("schema must be " + SCHEMA)
    if event.get("layer") not in LAYERS:
        errors.append("invalid layer: " + str(event.get("layer")))
    if event.get("phase") not in PHASES:
        errors.append("invalid phase: " + str(event.get("phase")))
    for key in ("ts_ns", "dur_ns"):
        val = event.get(key)
        if not isinstance(val, (int, float)) or isinstance(val, bool) or not math.isfinite(val) or val < 0:
            errors.append(f"invalid {key}")
    if not event.get("name"):
        errors.append("missing name")
    if event.get("ph", "X") not in ("X", "i"):
        errors.append("invalid ph")
    return errors


def read_jsonl(paths: Iterable[str | Path]) -> tuple[list[dict], list[str]]:
    events: list[dict] = []
    warnings: list[str] = []
    for source_index, raw_path in enumerate(paths):
        p = Path(raw_path)
        if not p.exists():
            warnings.append(f"missing trace file: {p}")
            continue
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        for lineno, line in enumerate(lines, 1):
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                if lineno == len(lines):
                    warnings.append(f"{p.name}:{lineno}: truncated tail ignored")
                else:
                    warnings.append(f"{p.name}:{lineno}: invalid JSON ignored")
                continue
            errs = validate_event(ev)
            if errs:
                warnings.append(f"{p.name}:{lineno}: " + "; ".join(errs))
                continue
            # File namespace: independent emitters restart their local counters.
            ev["trace_source"] = f"{source_index}:{p.name}"
            events.append(ev)
    return events, warnings


def _synthetic_pid(layer: str, base: int = 900000) -> int:
    return base + LAYERS.index(layer) if layer in LAYERS else base + 99


def to_chrome(events: Iterable[dict], separate_accel: bool = True) -> list[dict]:
    out: list[dict] = []
    seen_tracks: set[tuple[int, int, str]] = set()
    seen_processes: dict[int, str] = {}
    lane_ids: dict[tuple, int] = {}
    for ev in events:
        layer = ev["layer"]
        phase = ev["phase"]
        pid = int(ev.get("pid", 0))
        tid = int(ev.get("tid", 0))
        original_pid, original_tid = pid, tid
        source = str(ev.get("trace_source", ""))
        name = str(ev["name"])
        track = str(ev.get("track") or layer)
        if separate_accel and (layer in ACCEL_LAYERS or phase == "accel"):
            pid = _synthetic_pid(layer)
            lane_key = (pid, source, original_pid, original_tid, track)
            tid = lane_ids.setdefault(lane_key, len(lane_ids) + 1)
        if pid not in seen_processes:
            seen_processes[pid] = layer if pid >= 900000 else f"pid:{pid}"
            out.append({
                "ph": "M", "name": "process_name", "pid": pid, "tid": 0,
                "args": {"name": seen_processes[pid]},
            })
        key = (pid, tid, track)
        if key not in seen_tracks:
            seen_tracks.add(key)
            out.append({
                "ph": "M", "name": "thread_name", "pid": pid, "tid": tid,
                "args": {"name": track},
            })
        args = dict(ev.get("args") or {})
        args.update({
            "layer": layer, "phase": phase, "track": track,
            "span_id": ev.get("span_id", 0), "parent_id": ev.get("parent_id", 0),
            "trace_source": source, "original_pid": original_pid, "original_tid": original_tid,
        })
        chrome = {
            "name": name,
            "cat": f"{layer}/{phase}",
            "ph": ev.get("ph", "X"),
            "pid": pid,
            "tid": tid,
            "ts": float(ev["ts_ns"]) / 1000.0,
            "args": args,
        }
        if chrome["ph"] == "X":
            chrome["dur"] = float(ev["dur_ns"]) / 1000.0
        out.append(chrome)
    return out


def write_chrome(events: Iterable[dict], out_path: str | Path) -> dict:
    events = list(events)
    chrome = to_chrome(events)
    Path(out_path).write_text(json.dumps(chrome, ensure_ascii=False), encoding="utf-8")
    counts: dict[str, int] = {}
    for ev in events:
        counts[ev["layer"]] = counts.get(ev["layer"], 0) + 1
    return {"events": len(events), "chrome_entries": len(chrome), "layers": counts}


def load_events(path: str | Path) -> list[dict]:
    p = Path(path)
    if p.suffix == ".jsonl":
        events, _ = read_jsonl([p])
        return events
    data = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(data, dict):
        data = data.get("traceEvents", [])
    events = []
    for item in data:
        if item.get("ph") == "M":
            continue
        args = item.get("args") or {}
        layer = args.get("layer")
        phase = args.get("phase")
        if not layer or not phase:
            cat = str(item.get("cat", ""))
            if "/" in cat:
                layer, phase = cat.split("/", 1)
            else:
                layer, phase = "CPU", "cpu"
        events.append({
            "schema": SCHEMA,
            "span_id": args.get("span_id", 0), "parent_id": args.get("parent_id", 0),
            "pid": args.get("original_pid", item.get("pid", 0)),
            "tid": args.get("original_tid", item.get("tid", 0)),
            "trace_source": args.get("trace_source", ""),
            "layer": layer, "phase": phase, "track": args.get("track", ""),
            "name": item.get("name", ""), "ph": item.get("ph", "X"),
            "ts_ns": float(item.get("ts", 0)) * 1000.0,
            "dur_ns": float(item.get("dur", 0)) * 1000.0,
            "args": {k: v for k, v in args.items() if k not in ("layer", "phase", "track", "span_id", "parent_id", "trace_source", "original_pid", "original_tid")},
        })
    return events
