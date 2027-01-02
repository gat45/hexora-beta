"""Audit Simpleperf folded stacks weighted by CPU cycles (not wall time)."""
import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

HTP_LEAVES = frozenset({
    "ggml_hexagon_session::flush_pending(bool, bool)",
    "dspqueue_read_noblock.cfi",
    "ggml_backend_hexagon_synchronize_checked(ggml_backend*)",
})

def analyze(text, expected_cycles=None):
    leaves, threads, inclusive = Counter(), Counter(), Counter()
    count = total = 0
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            stack, number = line.rsplit(" ", 1)
            weight = int(number)
            frames = stack.split(";")
            if weight <= 0 or not all(frames):
                raise ValueError()
        except ValueError as e:
            raise ValueError(f"invalid folded row {lineno}") from e
        count += 1
        total += weight
        threads[frames[0]] += weight
        leaves[frames[-1]] += weight
        for frame in set(frames[1:]):
            inclusive[frame] += weight
    if not total or (expected_cycles is not None and total != expected_cycles):
        raise ValueError(f"cycle sum mismatch: {total}; expected {expected_cycles}")
    def rank(counter, limit=15):
        return [{"symbol": k, "cycles": v, "pct": round(v * 100 / total, 4)}
                for k, v in counter.most_common(limit)]
    selected = sum(leaves[k] for k in HTP_LEAVES)
    return {"unit": "CPU cycles (sample periods), not time",
            "rows": count, "cycles": total,
            "threads": rank(threads), "exclusive_leaf": rank(leaves),
            "inclusive_nonadditive": rank(inclusive),
            "selected_htp_leaf_cycles": selected,
            "selected_htp_leaf_pct": round(selected * 100 / total, 4)}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folded", type=Path)
    parser.add_argument("--expected-cycles", type=int)
    args = parser.parse_args()
    raw = args.folded.read_bytes()
    result = analyze(raw.decode("utf-8-sig"), args.expected_cycles)
    result["sha256"] = hashlib.sha256(raw).hexdigest()
    print(json.dumps(result, indent=2, ensure_ascii=False))

if __name__ == "__main__":
    main()
