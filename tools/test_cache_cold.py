import json
from pathlib import Path
import unittest
from unittest.mock import patch
import tempfile
import cache_oracle as c


class Cold(unittest.TestCase):
    def test_schedule(self):
        jobs = list(c.plan())
        self.assertEqual(len(jobs), 420)
        self.assertEqual(set(jobs), {(r,p,k) for r in range(6)
                                     for p in range(10) for k in c.CASES})
        self.assertEqual(c.settings('C1')['LLAMA_MOE_LOOKAHEAD_MOMENTUM'], '0')
        with self.assertRaises(ValueError):
            c.settings('C6')

    def test_evidence(self):
        for case, bits in c.CASES.items():
            log = 'HTP v81 DFlash2 decode-cache: on cache=160\n'
            log += ('lookahead-prefetch: on depth=2\nadaptive-lookahead: enabled=1 configured=2 effective=2\n'
                    if bits[0]=='1' else 'lookahead-prefetch: off\n')
            log += 'lookahead-momentum: enabled='+bits[1]+'\n'
            for bit, line in zip(bits[2:], ['shared-pf-pool: active routes=40',
                                            'prefetch-refresh: enabled=1',
                                            'decode-protection: enabled=1']):
                if bit=='1':
                    log += line+'\n'
            self.assertEqual(c.active(case, log), bits)
            with self.assertRaises(ValueError):
                c.active(case, log.replace('DFlash2',''))

    def test_campaign(self):
        def fake(args):
            self.assertFalse(args.persistent)
            return [dict(model='test', tokens=[int(args.prompts)]*32)]
        with tempfile.TemporaryDirectory() as tmp, patch.object(c, 'cmd_capture', side_effect=fake) as run:
            args = c.argparse.Namespace(out=str(Path(tmp)/'dry'), cases=','.join(c.CASES),
                protection_flag='LLAMA_MOE_TEST_PROTECT', serial='fake', token_file='fake',
                n_predict=32, execute=True)
            c.campaign(args)
            self.assertEqual(len({call.args[0].out for call in run.call_args_list}), 420)
            args.out = str(Path(tmp)/'bad')
            run.side_effect = lambda a: [dict(model='test', tokens=[a.case])]
            with self.assertRaisesRegex(ValueError, 'divergence'):
                c.campaign(args)
            self.assertFalse((Path(args.out)/'complete.json').exists())

    def test_archived(self):
        root = Path(__file__).resolve().parents[1]/'artifacts/cache_oracle_20261230/routes_pager_persistent'
        if not root.is_dir():
            self.skipTest('archived captures unavailable')
        for i in range(10):
            base = root/f'p{i}'
            resp = json.loads(base.with_suffix('.json').read_bytes())
            c.validate_tokens(resp, 32)
            resp['tokens'].pop()
            with self.assertRaises(ValueError):
                c.validate_tokens(resp, 32)
            rt = base.with_suffix('.txt').read_text()
            hx = base.with_suffix('.hx47log').read_text()
            a = c.audit(rt,hx,'',cold=False)
            self.assertEqual(len(a['layers']),40)
            with self.assertRaises(ValueError):
                c.audit(rt,hx+hx,'',cold=False)


if __name__ == '__main__':
    unittest.main()
