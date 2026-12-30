import sys
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from hx47_resident import audit


class Resident(unittest.TestCase):
    def test_partial_and_mixed(self):
        lines=['HX47T1 7 80 1','BEGIN 42 2']
        for layer in range(40):
            stamp=f'epoch=42 layer={layer}'
            lines.append(f'HX47P arm=7 {stamp} rows=2 slots=80 cache=1 evictions=0 hits=2 bytes=0 kernel_ns=12 wait_us=1 gpu_us=2')
            lines.append(f'HX47D {stamp} row=0 seed=0 hit=1 fallback=0 a=3 b=7 bytes=0 q8=1')
            for i in [3,7]:
                lines.append(f'HX47R {stamp} row=0 rank={i} id={i} unequal=0 max_abs=0 rel_l2=0')
            lines.append(f'HX47D {stamp} row=1 seed=0 hit=0 fallback=1 a=-1 b=-1 bytes=0 q8=1')
            for row in [0,1]:
                lines.append(f'ROUTE {layer} {row} '+' '.join(f'{i}:{i}:3f800000' for i in range(8)))
        text='\n'.join(lines+['END 42',''])
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'trial'
            p.write_text(text)
            data=audit(p)
            self.assertEqual((data['compared'],data['fallback'],data['layers_with_hits']),(80,40,40))
            for broken in [text[:-7],text.replace('id=3 ','id=2 ',1),
                           text.replace('hits=2','hits=1',1),text.replace('a=3 b=7','a=3 b=3',1)]:
                p.write_text(broken)
                with self.assertRaises(ValueError):
                    audit(p)


if __name__ == '__main__':
    unittest.main()
