"""Validate a single native HX47T1 oracle capture, with stage probes enabled."""
import json
import math
import sys
from pathlib import Path
from hx47_replay import read_capture
from hx47_compare import check

STAGES = ('gate', 'up', 'silu_probe', 'swiglu', 'down')


def audit(path):
    capture = read_capture(path)
    check(capture['arm'] == 'oracle' and 2 in capture['widths'], 'need full oracle and rows=2')
    expected = []
    actual = []
    q8, variants = set(), set()
    gate_modes, paired = set(), []
    layers = [dict(rows=0, exact_inputs=0, silu_after_exact_gate=0,
                   swiglu_after_exact_inputs=0, down_after_exact_inputs=0,
                   **dict.fromkeys(STAGES, 0)) for _ in range(40)]
    first = None
    stats = {s: dict(unequal=0, ulp=0, nrel=0., max_abs=0., rel_l2=0.) for s in STAGES}
    for line in Path(path).read_text().splitlines():
        if line.startswith('BEGIN '):
            _, epoch, rows = line.split()
            expected.extend((int(epoch), l, r, s) for l in range(40)
                            for r in range(int(rows)) for s in STAGES)
        elif line.startswith('HX47S '):
            d = dict(x.split('=',1) for x in line.split()[1:])
            s = d['stage']
            key = (int(d['epoch']), int(d['layer']), int(d['row']), s)
            check(len(actual)<len(expected) and key==expected[len(actual)], 'missing or unordered stage')
            actual.append(key)
            q8.add(int(d['q8']))
            unequal = int(d['unequal'])
            variants.add(int(d.get('hvx_silu', '0')))
            nr = int(d.get('gate_nr', '0'))
            gate_modes.add(nr)
            if nr and s in ('gate', 'up'):
                check(all(k in d for k in ('control','recovered','regressed')), 'missing Gate/Up control')
                old, fixed, new = (int(d[k]) for k in ('control','recovered','regressed'))
                check(0 <= fixed <= old <= 4096 and 0 <= new <= 4096-old and
                      old-fixed+new == unequal, 'inconsistent Gate/Up control')
                if old or unequal:
                    paired.append(dict(epoch=key[0], layer=key[1], row=key[2], stage=s,
                                       control=old, recovered=fixed, regressed=new, remaining=unequal))
            layer = layers[key[1]]
            layer[s] += unequal
            if s == 'gate':
                layer['rows'] += 1
                gate_exact = unequal == 0
            elif s == 'up':
                inputs_exact = gate_exact and unequal == 0
                layer['exact_inputs'] += inputs_exact
            elif s == 'silu_probe':
                layer['silu_after_exact_gate'] += gate_exact and unequal > 0
            elif inputs_exact and unequal:
                layer[s + '_after_exact_inputs'] += 1
            rank, index = int(d['rank']), int(d['index'])
            width = 2048 if s=='down' else 512
            check(0 <= unequal <= 8*width and
                  ((0<=rank<8 and 0<=index<width) if unequal else rank==index==-1), 'invalid sample')
            check(all(math.isfinite(float(d[k])) for k in ('ref','gpu')), 'nonfinite sample')
            if unequal and first is None:
                first = d
            for k in stats[s]:
                v = int(d[k]) if k in ('ulp','unequal') else float(d[k])
                check(math.isfinite(v) and v>=0, 'bad metric')
                stats[s][k] = stats[s][k]+v if k=='unequal' else max(stats[s][k],v)
    check(actual==expected and len(q8)==1 and q8 <= {0,1}, 'incomplete stages or mixed Q8')
    check(stats['down']['unequal']==capture['profile']['unequal'], 'down disagrees with HX47O')
    check(variants == {0} or (variants == {1} and q8 == {1}), 'invalid or mixed SiLU mode')
    check(gate_modes == {0} or (gate_modes == {1} and q8 == {1}), 'invalid or mixed Gate mode')
    return dict(gate_nr=gate_modes.pop(), paired=paired, layers=layers, hvx_silu=variants.pop(), q8=q8.pop(), records=len(actual), stages=stats, first=first,
                profile=capture['profile'], exact=first is None)


if __name__ == '__main__':
    result = audit(sys.argv[1])
    print(json.dumps(result, indent=2))
    sys.exit(0 if result['exact'] else 2)
