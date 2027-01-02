"""Compare deux traces (Nexus-Hexora baseline vs Hexora-Beta candidat) par couche."""
from __future__ import annotations

import argparse
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

try:
    from .schema import LAYERS, load_events
except ImportError:
    from schema import LAYERS, load_events


def _percentile(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    pos = (len(ordered) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(ordered) - 1)
    frac = pos - lo
    return ordered[lo] * (1 - frac) + ordered[hi] * frac


def summarize(events: list[dict], key_fields: tuple[str, ...]) -> dict[tuple, dict]:
    groups: dict[tuple, list[float]] = defaultdict(list)
    for ev in events:
        key = tuple(ev.get(f, "") for f in key_fields)
        groups[key].append(float(ev.get("dur_ns", 0)) / 1_000_000.0)
    out = {}
    for key, vals in groups.items():
        out[key] = {
            "count": len(vals),
            "total_ms": round(sum(vals), 4),
            "p50_ms": round(_percentile(vals, 0.50), 4),
            "p95_ms": round(_percentile(vals, 0.95), 4),
            "max_ms": round(max(vals), 4),
        }
    return out


def compare_traces(baseline: list[dict], candidate: list[dict], threshold_pct: float = 20.0,
                   min_count: int = 3) -> dict:
    base_layers = summarize(baseline, ("layer",))
    cand_layers = summarize(candidate, ("layer",))
    base_spans = summarize(baseline, ("layer", "name", "phase"))
    cand_spans = summarize(candidate, ("layer", "name", "phase"))

    def mk_rows(base: dict, cand: dict) -> list[dict]:
        rows = []
        keys = set(base) | set(cand)
        for key in sorted(keys, key=lambda k: tuple(str(x) for x in k)):
            b = base.get(key) or {}
            c = cand.get(key) or {}
            bp95 = b.get("p95_ms", 0.0)
            cp95 = c.get("p95_ms", 0.0)
            delta = None
            if b and c and bp95 > 0:
                delta = round((cp95 - bp95) / bp95 * 100.0, 2)
            rows.append({
                "key": list(key),
                "baseline": b,
                "candidate": c,
                "p95_delta_pct": delta,
                "total_delta_ms": round(c.get("total_ms", 0.0) - b.get("total_ms", 0.0), 4),
            })
        return rows

    def classify(rows: list[dict]) -> tuple[list[dict], list[dict]]:
        regressions, improvements = [], []
        for row in rows:
            if not row["baseline"] or not row["candidate"]:
                continue
            if min(row["baseline"].get("count", 0), row["candidate"].get("count", 0)) < min_count:
                continue
            delta = row["p95_delta_pct"]
            if delta is None:
                continue
            if delta >= threshold_pct:
                regressions.append(row)
            elif delta <= -threshold_pct:
                improvements.append(row)
        regressions.sort(key=lambda r: -(r["p95_delta_pct"] or 0))
        improvements.sort(key=lambda r: (r["p95_delta_pct"] or 0))
        return regressions, improvements

    span_rows = mk_rows(base_spans, cand_spans)
    regressions, improvements = classify(span_rows)
    return {
        "metric": "scoped wall durations, not exclusive CPU; compare only matched workload and build provenance",
        "threshold_pct": threshold_pct,
        "min_count": min_count,
        "layers": mk_rows(base_layers, cand_layers),
        "spans": sorted(span_rows, key=lambda r: -(r["candidate"].get("total_ms", 0.0)))[:80],
        "regressions": regressions,
        "improvements": improvements,
    }


def to_markdown(report: dict, title: str = "Comparaison Hexora-Beta vs Nexus-Hexora") -> str:
    lines = [f"# {title}", "", "Durées de spans (temps écoulé), pas temps CPU exclusif. Comparer uniquement à charge et provenance identiques.", "", "## Par couche", "",
             "| Couche | Base n | Base p50 ms | Base p95 ms | Candidat n | Candidat p50 ms | Candidat p95 ms | Delta p95 |",
             "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for row in report["layers"]:
        layer = row["key"][0]
        b, c = row["baseline"], row["candidate"]
        delta = row["p95_delta_pct"]
        delta_s = "n/a" if delta is None else f"{delta:+.1f} %"
        lines.append(
            f"| {layer} | {b.get('count', 0)} | {b.get('p50_ms', 0):.3f} | {b.get('p95_ms', 0):.3f} | "
            f"{c.get('count', 0)} | {c.get('p50_ms', 0):.3f} | {c.get('p95_ms', 0):.3f} | {delta_s} |"
        )
    lines += ["", "## Regressions p95", ""]
    if not report["regressions"]:
        lines.append("Aucune regression classée au seuil (couverture et effectifs à vérifier).")
    else:
        lines += ["| Couche | Span | Phase | Base p95 ms | Candidat p95 ms | Delta |",
                  "|---|---|---|---:|---:|---:|"]
        for row in report["regressions"][:30]:
            layer, name, phase = row["key"]
            lines.append(f"| {layer} | {name} | {phase} | {row['baseline']['p95_ms']:.3f} | "
                         f"{row['candidate']['p95_ms']:.3f} | {row['p95_delta_pct']:+.1f} % |")
    lines += ["", "## Ameliorations p95", ""]
    if not report["improvements"]:
        lines.append("Aucune amelioration classée au seuil (couverture et effectifs à vérifier).")
    else:
        lines += ["| Couche | Span | Phase | Base p95 ms | Candidat p95 ms | Delta |",
                  "|---|---|---|---:|---:|---:|"]
        for row in report["improvements"][:20]:
            layer, name, phase = row["key"]
            lines.append(f"| {layer} | {name} | {phase} | {row['baseline']['p95_ms']:.3f} | "
                         f"{row['candidate']['p95_ms']:.3f} | {row['p95_delta_pct']:+.1f} % |")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--baseline", required=True, help="trace Nexus-Hexora (.trace.json ou .jsonl)")
    ap.add_argument("--candidate", required=True, help="trace Hexora-Beta")
    ap.add_argument("--out", help="rapport JSON")
    ap.add_argument("--md", help="rapport Markdown")
    ap.add_argument("--threshold", type=float, default=20.0, help="seuil regression p95 en %%")
    ap.add_argument("--min-count", type=int, default=3)
    args = ap.parse_args(argv)
    report = compare_traces(load_events(args.baseline), load_events(args.candidate),
                            args.threshold, args.min_count)
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    md = to_markdown(report)
    if args.md:
        Path(args.md).write_text(md, encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    sys.exit(main())
