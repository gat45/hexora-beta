"""Simulation LRU, 160 chunks nominaux. Aucune allocation matérielle."""
import json
from pathlib import Path
import hx91


def simulate(root):
    previous = hx91.CAPS
    try:
        hx91.CAPS = (55, 76, 97)
        result = hx91.run(root)
        # Figer la décision avant p5, sans réallocation pour p5 à p9.
        widths = result['rows'][5]['widths']
        for row in result['rows'][5:]:
            costs, _, _ = hx91.profile(root / f"p{row['prompt']}.txt")
            row['fixed'] = sum(t[c] for t,c in zip(costs,widths))
    finally:
        hx91.CAPS = previous
    for row in result['rows']:
        chunks = [(c+8)//21 for c in row['widths']]
        if sum(chunks) != 160 or any(k not in (3,4,5) for k in chunks):
            raise ValueError('budget de chunks invalide')
        row['chunks'] = chunks
    return result


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]/'artifacts/cache_oracle_20261230/routes'
    print(json.dumps(simulate(root)))
