import sys
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from hx47_swiglu40 import audit, STAGES


class Oracle(unittest.TestCase):
    def test_rows(self):
        lines=['HX47T1 5 80 1','BEGIN 1 2']
        for l in range(40):
            stamp=f'epoch=1 layer={l}'
            lines.append(f'HX47P arm=5 {stamp} rows=2 window_us=3 wait_us=1 gpu_us=4 bytes=0 kernel_ns=12 cache=1 slots=80 hits=16 cross=0 evictions=0')
            for r in range(2):
                for s in STAGES:
                    lines.append(f'HX47S {stamp} row={r} q8=1 stage={s} unequal=0 rank=-1 index=-1 ref=0 gpu=0 max_abs=0 rel_l2=0 ulp=0 nrel=0')
                lines.append(f'HX47O {stamp} row={r} unequal=0 max_abs=0 rel_l2=0')
            for r in range(2):
                lines.append(f'ROUTE {l} {r} '+' '.join(f'{i}:{i}:3f800000' for i in range(8)))
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'trace'
            raw='\n'.join(lines+['END 1',''])
            p.write_text(raw)
            self.assertEqual(audit(p)['records'],400)
            p.write_text(raw.replace('unequal=0 rank=-1 index=-1','unequal=1 rank=3 index=7',1))
            self.assertEqual(audit(p)['first']['stage'],'gate')
            self.assertEqual(audit(p)['layers'][0]['exact_inputs'], 1)
            variant = raw.replace('q8=1','q8=1 hvx_silu=1')
            p.write_text(variant.replace('stage=silu_probe unequal=0 rank=-1 index=-1',
                                         'stage=silu_probe unequal=1 rank=0 index=0',1))
            self.assertEqual(audit(p)['layers'][0]['silu_after_exact_gate'], 1)
            self.assertFalse(audit(p)['exact'])
            paired = raw.replace('q8=1','q8=1 gate_nr=1 control=0 recovered=0 regressed=0')
            fixed = paired.replace('control=0 recovered=0','control=2 recovered=2',1)
            p.write_text(fixed)
            self.assertEqual(audit(p)['paired'][0]['recovered'], 2)
            for bad in [fixed.replace('recovered=2','recovered=1',1),
                        paired.replace('gate_nr=1','gate_nr=0',1),variant.replace('hvx_silu=1','hvx_silu=0',1),
                        variant.replace('q8=1','q8=0'),raw.replace('HX47S','lost',1),raw.replace('q8=1','q8=0',1),
                        raw.replace('ulp=0','ulp=-1',1),raw[:-7]]:
                p.write_text(bad)
                with self.assertRaises(ValueError):
                    audit(p)
