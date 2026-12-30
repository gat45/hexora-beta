import sys
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from hx47_cache_compare import paired
from hx47_compare import ARMS, compare, trace


def fixture(arm):
    lines = []
    for epoch, rows in [(44, 1), (45, 2)]:
        for layer in range(40):
            key = f"epoch={epoch} layer={layer}"
            lines.append(f"HX47P arm={ARMS.index(arm)+1} {key} rows={rows} window_us=3 wait_us=1 gpu_us=2 bytes=0 kernel_ns={int(arm != 'htp')}")
            if arm == "oracle":
                for row in range(rows):
                    lines.append(f"HX47O {key} row={row} unequal=0 max_abs=0 rel_l2=0")
    return lines


class Tests(unittest.TestCase):
    def test_bad_trace(self):
        lines = fixture("parallel")
        for bad in (lines[1:], lines + lines[:1], lines + ["step-error"]):
            with self.assertRaises(ValueError):
                trace("parallel", bad, [1, 2])
        with self.assertRaises(ValueError):
            trace("serial", lines, [1, 2])
        with self.assertRaises(ValueError):
            trace("oracle", fixture("oracle")[:-1], [1, 2])

    def test_cache_pair(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for cache in [0,1]:
                trial = {}
                for arm in ARMS:
                    log = f"{cache}-{arm}"
                    lines = []
                    for line in fixture(arm):
                        if line.startswith("HX47P") and arm != "htp":
                            n = (8 if arm in ("gpu","oracle") else 2)*(2 if "rows=2" in line else 1)
                            hits = cache if "epoch=45" in line else 0
                            line = line.replace("bytes=0", f"bytes={(n-hits)*1769472}")
                            line += f" cache={cache} hits={hits} cross={hits} evictions=0 slots=32"
                        lines.append(line)
                    (root / log).write_text("\n".join(lines))
                    trial[arm] = dict(case="fixture", tokens=[1,2,3], dflash2=True,
                                      ok=True, decode_us=200000, log=log, target_rows=[1,2])
                (root / str(cache)).write_text(json.dumps([trial]))
            result = paired(root/"0",root/"1")
            self.assertEqual(result["parallel"]["multi_cross_epoch_hits"],40)
            self.assertAlmostEqual(result["parallel"]["read_reduction_pct"],100/6)
            bad = root/"1-parallel"
            bad.write_text(bad.read_text().replace("cross=1", "cross=4", 1))
            with self.assertRaises(ValueError):
                paired(root/"0",root/"1")

    def test_compare(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            trial = {}
            for arm in ARMS:
                (root / arm).write_text("\n".join(fixture(arm)))
                trial[arm] = dict(case="fixture", tokens=[1, 2, 3], dflash2=True,
                                  ok=True, decode_us=200000, log=arm, target_rows=[1, 2])
            p = root / "runs.json"
            p.write_text(json.dumps([trial]))
            result = compare(p)
            self.assertTrue(result["exact_routed_oracle"])
            self.assertEqual(result["measured_tps"]["htp"], 10)
            o = root / "oracle"
            o.write_text(o.read_text().replace("unequal=0", "unequal=1", 1))
            self.assertFalse(compare(p)["exact_routed_oracle"])
            trial["gpu"]["tokens"][-1] += 1
            p.write_text(json.dumps([trial]))
            with self.assertRaises(ValueError):
                compare(p)


if __name__ == "__main__":
    unittest.main()
