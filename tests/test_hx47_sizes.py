from pathlib import Path
import json
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
from hx47_sizes import compare_sizes, ARMS, SIZES


class Sizes(unittest.TestCase):
    def test_paired(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths=[]
            for size in SIZES:
                d=Path(tmp)/str(size)
                d.mkdir()
                trial={}
                for arm,idx in zip(ARMS,(1,3,4,5)):
                    lines=[f"HX47T1 {idx} {size} 1","BEGIN 2 2"]
                    for layer in range(40):
                        n = 0 if idx==1 else 16 if idx==5 else 4
                        lines.append(f"HX47P arm={idx} epoch=2 layer={layer} rows=2 window_us=2 wait_us=1 gpu_us=1 bytes={1769472*n} kernel_ns={n} slots={size} hits=0 cross=0 evictions=0 cache=1")
                        if idx==5:
                            for row in (0,1):
                                lines.append(f"HX47O epoch=2 layer={layer} row={row} unequal=0 max_abs=0 rel_l2=0")
                        for row in (0,1):
                            v=" ".join(f"{i}:{i}:3e000000" for i in range(8*row,8*row+8))
                            lines.append(f"ROUTE {layer} {row} {v}")
                    (d/arm).write_text("\n".join(lines+["END 2",""]))
                    trial[arm]=dict(case="fixture",tokens=[1,2,3],ok=True,dflash2=True,
                                    decode_us=100000 if arm=="parallel" and size==160 else 200000,
                                    target_rows=[2],log=arm)
                paths.append(d/"runs.json")
                paths[-1].write_text(json.dumps([trial]))
            self.assertEqual(compare_sizes(paths)[160]["parallel_vs_32_pct"],100)
            oracle=paths[-1].parent/"oracle"
            oracle.write_text(oracle.read_text().replace("unequal=0","unequal=1",1))
            with self.assertRaises(ValueError):
                compare_sizes(paths)


if __name__=="__main__":
    unittest.main()
