"""Audit one HX47T1 resident capture. Never infer tokens/s from GPU timings."""
from pathlib import Path
import math
import json
import sys


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def audit(path):
    raw = Path(path).read_bytes()
    check(raw.endswith(b'\n'), 'truncated capture')
    it = iter(raw.decode('ascii').splitlines())
    magic, arm, slots, multi = next(it).split()
    slots = int(slots)
    check(magic == 'HX47T1' and arm in ('6','7') and multi == '1'
          and 2 <= slots <= 320, 'expected resident or resident_oracle')
    last = -1
    seen = set()
    totals = dict(rows=0, splits=0, fallback=0, bytes=0, wait_us=0,
                  kernel_ns=0, unequal=0, max_abs=0., max_rel_l2=0., compared=0)
    unique_before = unique_after = 0
    q8, variants, seeded = set(), set(), set()
    totals.update(seed_bytes=0,quant_ns=0,transfer_ns=0,dual_batches=0)
    layers = set()

    def event(tag):
        fields = next(it, '').split()
        check(fields and fields[0] == tag, 'missing ' + tag)
        d = dict(field.split('=', 1) for field in fields[1:])
        check(int(d['epoch']) == epoch and int(d['layer']) == layer, 'wrong event')
        return d

    for start in it:
        prefix, epoch, n = start.split()
        epoch, n = int(epoch), int(n)
        check(prefix == 'BEGIN' and epoch > last and n in (1,2), 'epoch order')
        last = epoch
        seen.add(n)
        for layer in range(40):
            p = event('HX47P')
            check(p['arm'] == arm and int(p['rows']) == n and int(p['slots']) == slots
                  and p['cache'] == '1' and p['evictions'] == '0', 'profile mismatch')
            expected = []
            omitted = [set() for _ in range(n)]
            logical, required = set(), set()
            hits = loaded = copied = quant = 0
            for row in range(n):
                d = event('HX47D')
                q8.add(int(d['q8']))
                seed, hit, fallback, a, b, size = (int(d[k]) for k in
                    ('seed','hit','fallback','a','b','bytes'))
                check(int(d['row']) == row and (seed,hit,fallback) in
                      ((1,0,1),(0,1,0),(0,0,1)), 'route flags')
                mode = tuple(int(d.get(k,0)) for k in ('hx59','gate_nr','hvx_silu'))
                variants.add(mode)
                check(all(x in (0,1) for x in mode), 'invalid mode')
                if mode[0]:
                    check(d['q8']=='1' and size==0, 'HX59 unexpected weight read')
                    copy, q, tr = (int(d[k]) for k in ('seed_bytes','quant_ns','transfer_ns'))
                    pairs = min(80,slots//2)
                    count = ((layer+1)*pairs)//40-(layer*pairs)//40
                    if seed:
                        # Cold delay: seed may happen on a later visit, but
                        # exactly once per layer, on row 0, before any hit.
                        check(count and row==0 and layer not in seeded and
                              copy==count*2*1769472, 'HX59 seed coverage')
                        seeded.add(layer)
                    else:
                        check(copy==0, 'HX59 unexpected seed copy')
                    if hit:
                        check(layer in seeded, 'HX59 hit before seed')
                    check(q>=0 and tr>=0 and ((hit and arm=='7') or q==tr==0),'HX59 event owner')
                    copied += copy
                    quant += q
                    totals['transfer_ns'] += tr
                else:
                    check((seed and size in (2*1769472,4*1769472)) or
                      (not seed and size == 0), 'unexpected GPU read')
                check((0 <= a < b < 8) if hit or seed else a == b == -1, 'rank pair')
                loaded += size
                hits += hit
                totals['rows'] += 1
                totals['splits'] += hit
                totals['fallback'] += fallback
                if hit:
                    layers.add(layer)
                    omitted[row].update((a,b))
                if hit and arm == '7':
                    for rank in (a,b):
                        r = event('HX47R')
                        check(int(r['row']) == row and int(r['rank']) == rank, 'oracle order')
                        expected.append((row,rank,int(r['id'])))
                        ma, rel = float(r['max_abs']), float(r['rel_l2'])
                        check(all(math.isfinite(x) and x >= 0 for x in (ma,rel))
                              and int(r['unequal']) >= 0, 'bad oracle')
                        totals['compared'] += 1
                        totals['unequal'] += int(r['unequal'])
                        totals['max_abs'] = max(totals['max_abs'], ma)
                        totals['max_rel_l2'] = max(totals['max_rel_l2'], rel)
            check(int(p['bytes']) == loaded and int(p['hits']) == 2*hits, 'GPU accounting')
            totals['seed_bytes'] += copied
            totals['quant_ns'] += quant
            totals['dual_batches'] += hits==2
            if mode[0]:
                check(quant<=int(p['kernel_ns']) and (quant>0)==bool(hits and arm=='7'),
                      'HX59 quantization events')
            check((int(p['kernel_ns']) > 0) == bool((hits or loaded) and not (mode[0] and arm=='6')),
                  'GPU event mismatch')
            if not (hits or loaded or copied):
                check(int(p['gpu_us']) == 0, 'phantom GPU time')
            for k in ('bytes','kernel_ns','wait_us'):
                check(int(p[k]) >= 0, 'negative timing')
                totals[k] += int(p[k])
            for row in range(n):
                route = next(it, '').split()
                check(len(route) == 11 and route[:3] == ['ROUTE',str(layer),str(row)], 'route order')
                ids = [int(x.split(':')[0]) for x in route[3:]]
                check(len(set(ids)) == 8 and min(ids) >= 0 and max(ids) < 256, 'invalid ids')
                logical.update(ids)
                required.update(expert for rank,expert in enumerate(ids) if rank not in omitted[row])
                for i,rank,expert in expected:
                    if i == row:
                        check(ids[rank] == expert, 'wrong expert')
            unique_before += len(logical)
            unique_after += len(required)
        check(next(it, '') == f'END {epoch}', 'partial frame')
    check(2 in seen and len(q8) == 1 and q8 <= {0,1}, 'missing DFlash2 or inconsistent Q8')
    check(len(variants)==1,'mixed variants')
    totals['hx59'],totals['gate_nr'],totals['hvx_silu']=variants.pop()
    totals.update(arm=arm, slots=slots, q8=q8.pop(), layers_with_hits=len(layers),
                  oracle_status=('unmeasured' if not totals['compared'] else
                                 'different' if totals['unequal'] else 'exact_on_hits'))
    # Reconstruct the union from both rows. Oracle always retains the full
    # HTP trajectory. A removed request need not have been a storage miss.
    totals.update(htp_unique_before=unique_before,
                  htp_unique_planned=unique_after if arm == '6' else unique_before,
                  potential_unique_reduction=unique_before-unique_after,
                  potential_unique_pct=100*(unique_before-unique_after)/unique_before)
    return totals


if __name__ == '__main__':
    print(json.dumps(audit(sys.argv[1]), indent=2))
