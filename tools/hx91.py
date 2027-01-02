"""Rejeu HX91, cache froid par prompt, préremplissage conservé."""
from pathlib import Path
import json
import sys
from cache_oracle import parse_trace, run_lru

CAPS = range(64, 97, 4)
BASE = 76


def profile(path):
    layers, info = parse_trace(path.read_text())
    epochs = [r['epoch'] for r in layers[0]]
    if epochs != list(range(epochs[0], epochs[0]+len(epochs))):
        raise ValueError('époques manquantes')
    costs = []
    total = 0
    for layer in layers:
        if [r['epoch'] for r in layer] != epochs:
            raise ValueError('trace incomplète')
        seq = [r['req'] for r in layer]
        window = [i for i,r in enumerate(layer) if r['window']]
        if not window or any(not seq[i] or len(seq[i]) > min(CAPS) for i in window):
            raise ValueError('fenêtre invalide')
        total += sum(len(seq[i]) for i in window)
        costs.append({c:sum(m[i] for i in window) for c in CAPS
                      for m in [run_lru(seq,c)[2]]})
    return costs,total,info['records']


def plan(train):
    # Programmation dynamique. À égalité, minimiser les changements.
    dp = {0:(0,0,[])}
    for i in range(40):
        scores = {c:sum(t[i][c] for t in train) for c in CAPS}
        nxt = {}
        for used,(loss,delta,widths) in dp.items():
            for c in CAPS:
                if used+c+min(CAPS)*(39-i)>40*BASE:
                    continue
                candidate = loss+scores[c],delta+abs(c-BASE),widths+[c]
                if used+c not in nxt or candidate<nxt[used+c]:
                    nxt[used+c] = candidate
        dp = nxt
    return dp[40*BASE][2]


def run(root):
    data = [profile(root/f'p{i}.txt') for i in range(10)]
    costs = [d[0] for d in data]
    uniform = {c:sum(t[c] for p in costs for t in p) for c in CAPS}
    rows = []
    for i,p in enumerate(costs):
        w = plan(costs[:i]) if i else [BASE]*40
        rows.append(dict(prompt=i,base=sum(t[BASE] for t in p),
                         adaptive=sum(t[c] for t,c in zip(p,w)),widths=w))
    return dict(records=sum(d[2] for d in data),requests=sum(d[1] for d in data),
                uniform=uniform,adaptive=sum(r['adaptive'] for r in rows),rows=rows)


if __name__ == '__main__':
    print(json.dumps(run(Path(sys.argv[1])),indent=2))
