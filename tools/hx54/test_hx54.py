import unittest
import hx54 as h


def fixture(case):
    off=case in h.OFF
    top=' '.join(f'{i}:{16-i}' for i in range(16))
    lines=[f'G {case} 1 {int(off)} 1 {int(case=="T2")}']
    for i in range(32):
        if i:
            lines.append(f'E {i+2}')
        if i==15 and not off:
            lines += ['P 35 1 0.8 0 1','D 15 0 999',f'L 15 999 15 0 33 {top}',
                      'V 15 1 0 1 1 0 34','R 15 34 34','E 99','D 15 0 999',
                      f'L 15 999 15 1 34 {top}','V 15 1 0 1 0 1 34']
        else:
            lines.append(f'L {i} -1 {i} 0 {i} {top}')
        lines.append(f'C {i} {i} {i+20}')
    return '\n'.join(lines)


class Tests(unittest.TestCase):
    def test_matrix(self):
        for case in h.CASES:
            result,_=h.parse(fixture(case),case,list(range(32)))
            self.assertEqual(len(result['commits']),32)
            self.assertEqual(len(result['restores']),int(case not in h.OFF))
            self.assertEqual(h.config(case)['HEXORA_NO_PROPOSALS'],str(int(case in h.OFF)))
            self.assertEqual(h.config(case)['HEXORA_HX47_BENCH']=='htp',case in h.GRAPH)
            self.assertEqual(h.config(case)['LLAMA_SPEC_IO_ADAPTIVE'],'0')
            self.assertEqual(h.config(case)['LLAMA_SPEC_FIXED_PLAN'],'1')

    def test_divergence(self):
        a=h.parse(fixture('T0'),'T0',list(range(32)))[0]
        b=h.parse(fixture('T0'),'T0',list(range(32)))[0]
        for c in (a,b):
            c['model']='q4'
            c['commits'][12]['routes']=[[0]*8 for _ in range(40)]
        b['commits'][12]['routes'][39][2]=6
        b['commits'][14]['hash']=50
        b['commits'][15]['sample']=1778
        delta=h.compare(a,b)
        self.assertEqual((delta['routes']['layer'],delta['hash']['index'],delta['sample']['index']),(39,14,15))

    def test_legacy_zero(self):
        info,_=h.parse(fixture('T1'),'T1',list(range(32)))
        t=dict(draft_steps=1,draft_verify_rows=1,draft_zero_steps=1)
        result=h.reconcile(info,t)
        self.assertEqual((result['rollback_rows'],result['all_rejected_rows']),(0,2))
        with self.assertRaises(ValueError):
            h.reconcile(info,dict(t,draft_steps=2))

    def test_bad_trace(self):
        for case,old,new in [('T7','0.8','0.7'),('T2','G T2 1 0 1 1','G T2 1 0 1 0'),
                             ('T0','C 15 15','C 15 16'),('T1','R 15 34','R 14 34'),
                             ('T1','V 15 1 0 1','V 15 1 0 0'),('T5','E 4','M 4 0 2 4 5')]:
            with self.assertRaises(ValueError):
                h.parse(fixture(case).replace(old,new),case,list(range(32)))

    def test_l39(self):
        rows=[f'RT2 {e} {l} 1 8 1 DECODE 0 1 2 3 4 5 6 7'
              for e in (1,2,3) for l in range(40) if e==3 or l==39]
        self.assertEqual(h.routes('\n'.join(rows))[1],[3])
        with self.assertRaises(ValueError):
            h.routes('\n'.join(rows[:-1]))

    def test_no_proposals(self):
        resp=dict(tokens=list(range(32)),tokens_predicted=32,stop=True,truncated=False,stop_type='limit',
                  model='q4',generation_settings={'speculative.types':'draft-dflash','temperature':0,'seed':42},
                  timings=dict(predicted_n=32,cache_n=0,predicted_ms=3000))
        h.hx.validate_tokens(resp,32,no_proposals=True)
        resp['timings']['draft_steps']=1
        with self.assertRaises(ValueError):
            h.hx.validate_tokens(resp,32,no_proposals=True)


if __name__=='__main__':
    unittest.main()
