import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

root = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/"tools"))
from hx47_replay import read_capture, replay


class CaptureTest(unittest.TestCase):
    def test_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            exe = d/"fixture"
            subprocess.run([os.environ.get("CXX","c++"), "-std=c++17","-I"+str(root/"src"),
                            str(root/"tests/hx47-trace-fixture.cpp"),"-o",str(exe)],check=True)
            for mode in ("parallel","oracle"):
                subprocess.run([exe,d/mode,mode],check=True)
            path = d/"parallel"
            original = path.read_bytes()
            self.assertEqual(subprocess.run([exe,path,"parallel"],capture_output=True).returncode,2)
            self.assertEqual(original,path.read_bytes())
            cap = read_capture(path)
            oracle = read_capture(d/"oracle")
            self.assertEqual([int(line.split()[1]) for line in original.splitlines()
                              if line.startswith(b"BEGIN ")], [4,6,7,9])
            self.assertEqual(len(cap["routes"]), 40*7)
            self.assertEqual(cap["widths"],[1,2,2,2])
            report = replay(cap,oracle,dict(ok=True,dflash2=True,target_rows=cap["widths"]))
            self.assertTrue(report["native_cache_verified"])
            self.assertEqual(report["oracle"]["unequal"],0)
            self.assertEqual(set(report["replay_6_plus_2"]),{32,80,160})
            self.assertEqual(sum(report["replay_6_plus_2"][32]["bytes_by_layer"]),cap["profile"]["bytes"])
            for bad in (original[:-7], original.replace(b"0:255:",b"1:255:",1),
                        original.replace(b"3e000000",b"7fc00000",1),
                        original.replace(b"ROUTE 39 0",b"ROUTE 38 0",1)):
                (d/"bad").write_bytes(bad)
                with self.assertRaises(ValueError):
                    read_capture(d/"bad")
            with self.assertRaises(ValueError):
                replay(cap,oracle,dict(ok=True,dflash2=True,target_rows=[2]))
            oracle["routes"][0]="different"
            with self.assertRaises(ValueError):
                replay(cap,oracle)


if __name__=="__main__":
    unittest.main()
