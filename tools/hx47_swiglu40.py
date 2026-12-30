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
    q8 = set()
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
    return dict(q8=q8.pop(), records=len(actual), stages=stats, first=first,
                profile=capture['profile'], exact=first is None)


if __name__ == '__main__':
    result = audit(sys.argv[1])
    print(json.dumps(result, indent=2))
    sys.exit(0 if result['exact'] else 2)
