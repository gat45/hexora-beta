import os
import json
from pathlib import Path
import tempfile
import unittest
from hx59 import trial, summary, configs


class Audit(unittest.TestCase):
    def test_summary(self):
        p=dict(slots=160,gate_nr=1,hvx_silu=0)
        line='HX59B arm=6 epoch=2 rows=2 layers=40 pairs=5 slots=160 gate_nr=1 hvx_silu=0'
        self.assertEqual(summary(line,6,p),[(2,5)])
        for bad in [line+'\n'+line,'HX47P test\n'+line,line.replace('pairs=5','pairs=81'),
                    line.replace('rows=2','rows=1'),line.replace('gate_nr=1','gate_nr=0')]:
            with self.assertRaises(ValueError):
                summary(bad,6,p)
        self.assertEqual(configs(1,0)['oracle']['HEXORA_HX47_BENCH'],'resident_oracle')
        self.assertLessEqual(0.005, 5e-3)

    @unittest.skipUnless(os.environ.get('HX59_FORK'),'point HX59_FORK at Mobiinfer-Fix')
    def test_paired_trial(self):
        fork=Path(os.environ['HX59_FORK']).resolve()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            data=dict(model='fixture',prompt='P4',tokens=list(range(32)),stop=True,truncated=False,
                      stop_type='limit',tokens_predicted=32,
                      generation_settings={'speculative.types':'draft-dflash','temperature':0,'seed':42},
                      timings=dict(cache_n=0,predicted_n=32,predicted_ms=3100,draft_n=12,draft_steps=12,
                                   draft_verify_rows=12,draft_n_accepted=4,draft_rollback_rows=8))
            for arm in configs():
                (root/(arm+'.json')).write_text(json.dumps(data))
            for arm,code in [('htp',1),('gpu',6)]:
                (root/(arm+'.log')).write_text(''.join(
                    f'HX59B arm={code} epoch={e} rows=2 layers=40 pairs={80 if e==2 and code==6 else 0} slots=80 gate_nr=0 hvx_silu=0\n'
                    for e in [1,2]))
            for arm,code in [('reference',1),('oracle',7)]:
                lines=[f'HX47T1 {code} 80 1']
                for e in (1,2):
                    lines.append(f'BEGIN {e} 2')
                    for l in range(40):
                        stamp=f'epoch={e} layer={l}'
                        k=12 if code==7 and e==2 else 0
                        lines.append(f'HX47P arm={code} {stamp} rows=2 window_us=5 wait_us=1 gpu_us=2 kernel_ns={k} bytes=0 hits={4 if k else 0} slots=80 evictions=0 cache=1')
                        if code==7:
                            for r in range(2):
                                seed=int(e==1 and not r)
                                hit=int(e==2)
                                a=0 if hit or seed else -1
                                b=1 if hit or seed else -1
                                lines.append(f'HX47D {stamp} row={r} seed={seed} hit={hit} fallback={1-hit} a={a} b={b} bytes=0 q8=1 hx59=1 seed_bytes={3538944*seed} quant_ns={hit if not r else 0} transfer_ns=0 gate_nr=0 hvx_silu=0')
                                if hit:
                                    for j in (0,1):
                                        lines.append(f'HX47R {stamp} row={r} rank={j} id={j} unequal=0 max_abs=0 rel_l2=0')
                        for r in range(2):
                            lines.append(f'ROUTE {l} {r} '+' '.join(f'{j}:{j}:3e000000' for j in range(8)))
                    lines.append(f'END {e}')
                (root/(arm+'.hxt')).write_text('\n'.join(lines)+'\n')
            self.assertEqual(trial(root,fork,True)['gain_pct'],0)
            # Non-bit-exact but inside the published tolerance is accepted.
            p=root/'oracle.hxt'; old=p.read_text()
            p.write_text(old.replace('unequal=0 max_abs=0 rel_l2=0',
                                     'unequal=17 max_abs=0.004 rel_l2=0.002',1))
            r=trial(root,fork,True)
            self.assertEqual(r['gain_pct'],0)
            self.assertFalse(r['profile']['bit_exact'])
            self.assertEqual(r['profile']['gate_mode'],'token_route_tolerance')
            p.write_text(old)
            # Draft trajectory drift is accepted and recorded if tokens match.
            g=(root/'gpu.log').read_text(); (root/'gpu.log').write_text(g.replace('pairs=80','pairs=79',1))
            r=trial(root,fork,True)
            self.assertFalse(r['trajectory']['gpu_matches_oracle'])
            self.assertEqual(r['gain_pct'],0)
            (root/'gpu.log').write_text(g)
            for name,before,after in [('gpu.json','[0, 1','[7, 1'),
                                      ('oracle.hxt','max_abs=0','max_abs=0.02'),
                                      ('oracle.hxt','rel_l2=0','rel_l2=0.006'),
                                      ('oracle.hxt','seed_bytes=3538944','seed_bytes=0'),
                                      ('gpu.log','pairs=80','pairs=81'),('oracle.hxt','3e000000','3e000001')]:
                p=root/name
                old=p.read_text()
                p.write_text(old.replace(before,after,1))
                with self.assertRaises(ValueError):
                    trial(root,fork,True)
                p.write_text(old)


class RuntimeContract(unittest.TestCase):
    def test_capacity_is_compiled(self):
        from device_trial import check_slots
        check_slots(160, 'HX47T1 7 160 1', True)
        check_slots(80, 'HX59B arm=6 slots=80 gate_nr=1', False)
        for text in ['', 'HX59B slots=32', 'HX59B slots=80\nHX59B slots=160']:
            with self.assertRaises(ValueError):
                check_slots(80, text, False)

    def test_replay_accounting(self):
        from cache_oracle import validate_accounting
        t = dict(draft_n=4, draft_n_accepted=1, draft_rollback_rows=3,
                 draft_verify_rows=6, draft_replay_rows=2, draft_checkpoint_restores=1,
                 draft_steps=2, draft_zero_steps=1, draft_partial_steps=1, draft_full_steps=0)
        validate_accounting(t)
        for k in ('draft_verify_rows','draft_rollback_rows','draft_zero_steps'):
            with self.assertRaises(ValueError):
                validate_accounting({**t, k:0})
