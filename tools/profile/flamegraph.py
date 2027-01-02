"""Genere un flame graph SVG a partir d'une trace Hexora (spans parent/child)."""
from __future__ import annotations

import argparse
import html
import sys
from collections import defaultdict
from pathlib import Path

try:
    from .schema import LAYERS, load_events
except ImportError:
    from schema import LAYERS, load_events

PALETTE = [
    "#4c78a8", "#f58518", "#e45756", "#72b7b2", "#54a24b", "#eeca3b",
    "#b279a2", "#ff9da6", "#9d755d", "#bab0ac", "#5b8ff9", "#61ddaa",
]


def _filter(events: list[dict], phase: str, layers: set[str] | None) -> list[dict]:
    out = []
    for ev in events:
        if phase != "all" and ev.get("phase") != phase:
            continue
        if layers and ev.get("layer") not in layers:
            continue
        out.append(ev)
    return out


def build_tree(events: list[dict]) -> list[dict]:
    """Only infer nesting on one emitter/process/thread and valid intervals.
    Cross-thread/IPC relations are not CPU stacks. Ambiguous IDs remain roots.
    Weights are aggregate scoped wall durations, never CPU sampling time.
    """
    nodes = []
    by_id = defaultdict(list)
    for idx, ev in enumerate(events):
        if ev.get("ph", "X") != "X" or float(ev.get("dur_ns", 0)) <= 0:
            continue
        lane = (str(ev.get("trace_source", "")), ev.get("pid", 0), ev.get("tid", 0))
        start = float(ev.get("ts_ns", 0))
        dur = float(ev.get("dur_ns", 0))
        node = {
            "idx": idx, "span_id": ev.get("span_id", 0), "parent_id": ev.get("parent_id", 0),
            "name": str(ev.get("name", "")), "layer": ev.get("layer", "CPU"),
            "phase": ev.get("phase", "cpu"), "dur_ns": dur, "start": start, "end": start + dur,
            "lane": lane, "children": [], "self_ns": 0.0,
        }
        nodes.append(node)
        if node["span_id"]:
            by_id[(lane, node["span_id"])].append(node)
    roots = []
    for node in sorted(nodes, key=lambda n: (n["start"], -n["dur_ns"], n["idx"])):
        matches = by_id.get((node["lane"], node["parent_id"]), [])
        parent = matches[0] if node["parent_id"] and len(matches) == 1 else None
        # Strict containment (one strict bound) prevents cycles and ambiguous equal intervals.
        contained = parent and parent is not node and parent["start"] <= node["start"] and node["end"] <= parent["end"] and (parent["start"] < node["start"] or node["end"] < parent["end"])
        # Synchronous sibling scopes cannot overlap. Do not invent exclusive time.
        disjoint = contained and all(c["end"] <= node["start"] or node["end"] <= c["start"] for c in parent["children"])
        if disjoint:
            parent["children"].append(node)
        else:
            roots.append(node)
    for node in nodes:
        node["self_ns"] = max(0.0, node["dur_ns"] - sum(c["dur_ns"] for c in node["children"]))
    return roots


def _subtree_weight(node: dict) -> float:
    node["weight"] = node["self_ns"] + sum(_subtree_weight(c) for c in node["children"])
    return node["weight"]


def render_svg(events: list[dict], width: int = 1400, row_height: int = 18,
               max_depth: int = 48, title: str = "Hexora flame graph") -> str:
    roots = build_tree(events)
    total = sum(_subtree_weight(r) for r in roots)
    if total <= 0:
        return f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="40"><text x="8" y="24">{html.escape(title)} (aucun evenement)</text></svg>'
    rects: list[str] = []

    def draw(node: dict, x: float, y: int, w: float, depth: int) -> None:
        if w < 0.5 or depth > max_depth:
            return
        layer = node["layer"] if node["layer"] in LAYERS else "CPU"
        color = PALETTE[LAYERS.index(layer) % len(PALETTE)]
        dur_ms = node["dur_ns"] / 1_000_000.0
        label = f"{node['name']} ({dur_ms:.2f} ms)"
        max_chars = max(0, int(w / 6.5))
        shown = label if len(label) <= max_chars else (label[:max(0, max_chars - 1)] + "…" if max_chars > 1 else "")
        tip = html.escape(f"{layer}/{node['phase']} {node['name']} {dur_ms:.3f} ms")
        rects.append(
            f'<g><title>{tip}</title><rect x="{x:.2f}" y="{y}" width="{max(w - 0.5, 0.5):.2f}" '
            f'height="{row_height - 1}" fill="{color}" stroke="#1a1a1a" stroke-width="0.3"/>'
            + (f'<text x="{x + 3:.2f}" y="{y + row_height - 5}" font-size="11" '
               f'font-family="monospace" fill="#111">{html.escape(shown)}</text>' if shown else "")
            + "</g>"
        )
        cursor = x
        visible = [c for c in node["children"] if c["weight"] > 0]
        visible.sort(key=lambda c: -c["weight"])
        for child in visible:
            cw = w * child["weight"] / node["weight"] if node["weight"] > 0 else 0
            draw(child, cursor, y + row_height, cw, depth + 1)
            cursor += cw

    max_d = 0
    cursor = 0.0
    for root in roots:
        rw = width * root["weight"] / total
        draw(root, cursor, 0, rw, 0)
        cursor += rw

    def depth_of(n: dict) -> int:
        return 1 + max((depth_of(c) for c in n["children"]), default=0)
    for root in roots:
        max_d = max(max_d, depth_of(root))
    height = min(max_depth, max_d) * row_height + 28
    header = (f'<text x="8" y="16" font-size="12" font-family="sans-serif" fill="#e6e6e6">'
              f'{html.escape(title)} — {len(events)} entrées — {total / 1_000_000.0:.1f} ms agrégées (pas CPU)</text>')
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}">'
        f'<rect width="100%" height="100%" fill="#161b22"/>{header}'
        f'<g transform="translate(0,28)">{"".join(rects)}</g></svg>'
    )


def write_folded(events: list[dict], path: str | Path) -> int:
    roots = build_tree(events)
    totals: dict[str, float] = defaultdict(float)

    def walk(node: dict, stack: list[str]) -> None:
        path_names = stack + [node["name"]]
        totals[";".join(path_names)] += node["self_ns"] / 1_000_000.0
        for child in node["children"]:
            walk(child, path_names)

    for root in roots:
        walk(root, [])
    lines = [f"{k} {v:.3f}" for k, v in sorted(totals.items(), key=lambda kv: -kv[1]) if v > 0]
    Path(path).write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    return len(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("trace", help="trace .trace.json ou .jsonl")
    ap.add_argument("--svg", required=True, help="sortie SVG")
    ap.add_argument("--folded", help="sortie folded stacks")
    ap.add_argument("--phase", default="all", help="cpu | wait | accel | io | alloc | all")
    ap.add_argument("--layers", help="liste de couches separees par des virgules")
    ap.add_argument("--title", default="Hexora flame graph")
    args = ap.parse_args(argv)
    layers = set(args.layers.split(",")) if args.layers else None
    events = _filter(load_events(args.trace), args.phase, layers)
    svg = render_svg(events, title=args.title)
    Path(args.svg).write_text(svg, encoding="utf-8")
    if args.folded:
        write_folded(events, args.folded)
    print(f"{len(events)} spans -> {args.svg}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
