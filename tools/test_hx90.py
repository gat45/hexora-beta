import unittest
from hx90 import geometry, layout, replay


class HX90(unittest.TestCase):
    def test_plan(self):
        for lines in [('W=76', 'W=84 (cache=76 + prefetch=8)'),
                      ('W=84 (cache=76 + prefetch=8)', 'W=76')]:
            self.assertEqual(geometry('\n'.join(lines))['plan_w'], 84)
        for log in ['W=76','W=96 (cache=76 + prefetch=8)']:
            with self.assertRaises(ValueError):
                geometry(log)

    def test_layout(self):
        banks = [[i, 1, 17, 16] for i in range(40)]
        self.assertEqual(sum(layout(banks)), 1280)
        with self.assertRaises(ValueError):
            layout(banks[:-1])

    def test_holdout(self):
        rows = [f'RT {e} {i} 1 1 1 {e%90 if i==0 else 0}'
                for e in range(360) for i in range(40)]
        r = replay('\n'.join(rows), [32]*40)
        self.assertEqual(r['uniform_cache'][76]['misses'], 180)
        self.assertEqual(r['uniform_cache'][96]['delta_nominal_bytes'], 25600)
        self.assertEqual(r['redistribution']['misses'], 0)
        self.assertEqual(r['redistribution']['delta_nominal_bytes'], 0)
        with self.assertRaises(ValueError):
            replay('\n'.join(rows[:-1]), [32]*40)


if __name__ == '__main__':
    unittest.main()
