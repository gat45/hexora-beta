"""HX90 : analyse hors appareil, sans modification de la configuration."""
import argparse
import json
import re
from pathlib import Path
from cache_oracle import parse_trace, run_lru


def geometry(log):
    def unique(pattern):
        values = set(re.findall(pattern, log))
        if len(values) > 1:
            raise ValueError("plusieurs configurations dans la capture")
        return next(iter(values), None)

    cfg = unique(r'expert configuration: cache=(\d+) prefetch=(\d+)')
    plan = unique(r'W=(\d+) \(cache=(\d+) \+ prefetch=(\d+)\)')
    if not (cfg or plan):
        raise ValueError("largeur ambiguë")
    cache, pf = map(int, cfg or plan[1:])
    if plan and tuple(map(int, plan)) != (cache + pf, cache, pf):
        raise ValueError("plan et configuration incompatibles")
    return dict(cache=cache, prefetch=pf, plan_w=cache + pf,
                slot_mib_rounded=unique(r'\bslot=([0-9.]+)MiB'),
                physical_avg=unique(r'\bphys_avg_W=(\d+)'))


def layout(banks):
    # llama-moe-layout.h : expert_bank_key::bytes(1), une entrée par banque.
    sizes = [0] * 40
    for layer, raw, packed, align in banks:
        if (any(type(x) is not int for x in (layer, raw, packed, align))
                or not 0 <= layer < 40 or min(raw, packed) < 0
                or max(raw, packed) == 0 or align <= 0):
            raise ValueError("banque invalide")
        sizes[layer] += (max(raw, packed) + align - 1) // align * align
    if not all(sizes) or sum(sizes) >= 2**63:
        raise ValueError("layout incomplet ou trop grand")
    return sizes


def replay(trace, sizes):
    layers, info = parse_trace(trace)
    epochs = [r['epoch'] for r in layers[0]]
    if len(epochs) < 2 or epochs != list(range(epochs[0], epochs[0]+len(epochs))):
        raise ValueError("époques manquantes")
    if any([r['epoch'] for r in layer] != epochs for layer in layers):
        raise ValueError("couches désynchronisées")
    if any(not r['req'] or len(r['req']) > 76 or not r['window']
           for layer in layers for r in layer):
        raise ValueError("fournir une séquence fenêtre seule")
    # Premier segment pour choisir les capacités. Évaluer sur la suite uniquement.
    cut = len(epochs) // 2
    caps = (76, 80, 84, 88, 92, 96)
    train, test = [], []
    for layer in layers:
        seq = [r['req'] for r in layer]
        train.append({})
        test.append({})
        for cap in (56, *caps):
            misses = run_lru(seq, cap)[2]
            train[-1][cap] = sum(misses[:cut])
            test[-1][cap] = sum(misses[cut:])
    def score(widths):
        return dict(misses=sum(t[w] for t, w in zip(test, widths)),
                    delta_nominal_bytes=sum((w-76)*b for w,b in zip(widths,sizes)))
    # Échanger 20 places entre deux couches. Coût nominal jamais positif.
    choices = [(0, -1, -1)]
    for i, t in enumerate(train):
        for j, u in enumerate(train):
            if i != j and sizes[i] <= sizes[j] and all(
                    len(r['req']) <= 56 for r in layers[j][:cut]):
                choices.append((t[76]-t[96]+u[76]-u[56], i, j))
    gain, i, j = max(choices)
    widths = [76]*40
    if gain > 0:
        widths[i], widths[j] = 96, 56
        if any(len(r['req']) > 56 for r in layers[j][cut:]):
            raise ValueError("capacité insuffisante sur la validation")
    return dict(**info, slot_bytes=sum(sizes), train_epochs=cut,
                uniform_cache={c: score([c]*40) for c in caps},
                redistribution=dict(widths=widths, **score(widths)),
                model="LRU froid, sans prélecture simulée. Défauts logiques seulement.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log', type=Path)
    parser.add_argument('--banks', type=Path)
    parser.add_argument('--trace', type=Path)
    args = parser.parse_args()
    result = geometry(args.log.read_text())
    if args.trace and not args.banks:
        parser.error("--banks requis")
    if args.banks:
        sizes = layout(json.loads(args.banks.read_text()))
        result['slot_bytes'] = sum(sizes)
        if args.trace:
            if result['cache'] != 76:
                parser.error("témoin cache 76 requis")
            result['simulation'] = replay(args.trace.read_text(), sizes)
    print(json.dumps(result, indent=2, ensure_ascii=False))
