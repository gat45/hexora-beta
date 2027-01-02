import os, json, pathlib, sys, tempfile, unittest, subprocess
CAP=pathlib.Path(__file__).with_name('capture.py')
class TestCapture(unittest.TestCase):
    def run_fixture(self,model,mode,pid=None):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d); fake=root/'adb'; out=root/'out'
            fake.write_text('#!/usr/bin/env python3\nimport sys,pathlib\na=sys.argv[3:]\nif a[:2]==["shell","getprop"]:\n print('+repr(model)+' if a[-1]=="ro.product.model" else "SM8850")\nelif a[:2]==["shell","ps"]: print("PID NAME\\n42 com.hexora.harness:qwen")\nelif a[0]=="pull": pathlib.Path(a[-1]).write_bytes(b"fixture")\nelif a[:2]==["shell","perfetto"] and "-c" in a: sys.stdin.read()\n')
            fake.chmod(0o700)
            cmd=[sys.executable,str(CAP),'--adb',str(fake),'--serial','fixture','--build','fixture','--output',str(out),'--mode',mode]
            if pid:cmd+=['--pid',str(pid)]
            r=subprocess.run(cmd,capture_output=True,text=True)
            return r.returncode,json.loads((out/'manifest.json').read_text())
    def test_wrong_device(self):
        rc,m=self.run_fixture('WRONG','discover');self.assertNotEqual(rc,0)
        self.assertEqual(len(m['commands']),1)
    def test_discovery(self):
        rc,m=self.run_fixture('CPH2747','discover');self.assertEqual(rc,0);self.assertEqual(m['status'],'DISCOVERY_ONLY')
    def test_invalid_pid(self):
        rc,m=self.run_fixture('CPH2747','simpleperf',99);self.assertNotEqual(rc,0);self.assertFalse(any(c['name']=='record' for c in m['commands']))
    def test_trace_flow(self):
        rc,m=self.run_fixture('CPH2747','simpleperf',42);self.assertEqual(rc,0);self.assertIn('perf.data',m['files'])
    def test_perfetto_flow(self):
        rc,m=self.run_fixture('CPH2747','perfetto');self.assertEqual(rc,0);self.assertIn('profile.perfetto-trace',m['files'])
if __name__=='__main__':unittest.main()
