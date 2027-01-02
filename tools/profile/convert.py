"""Convertit des traces JSONL (backend/Android/natif) en trace Chrome/Perfetto."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from schema import read_jsonl, write_chrome


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", required=True, help="sortie .trace.json (Chrome Trace Event Format)")
    ap.add_argument("--summary", help="resume JSON optionnel")
    ap.add_argument("inputs", nargs="+", help="fichiers .jsonl")
    args = ap.parse_args(argv)
    events, warnings = read_jsonl(args.inputs)
    summary = write_chrome(events, args.out)
    summary["warnings"] = warnings
    if args.summary:
        Path(args.summary).write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 1 if warnings else 0


if __name__ == "__main__":
    sys.exit(main())
