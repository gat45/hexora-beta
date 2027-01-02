"""Régression des dix captures archivées à la racine du dépôt."""
import unittest
from pathlib import Path
from hx91 import plan, run, CAPS


class HX91(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = run(Path(__file__).resolve().parents[1] /
                         'artifacts/cache_oracle_20261230/routes')

    def test_controls(self):
        r = self.result
        self.assertEqual((r['records'],r['requests']), (8880,97400))
        self.assertEqual([r['uniform'][c] for c in (64,76,88,96)],
                         [16046,13972,12516,11874])

    def test_budget(self):
        for row in self.result['rows']:
            self.assertEqual(len(row['widths']),40)
            self.assertEqual(sum(row['widths']),3040)
            self.assertTrue(all(c in CAPS for c in row['widths']))
        self.assertEqual(self.result['rows'][0]['widths'],[76]*40)
        self.assertEqual(self.result['adaptive'],13392)

    def test_ties(self):
        self.assertEqual(plan([[dict.fromkeys(CAPS,1) for _ in range(40)]]),[76]*40)


if __name__ == '__main__':
    unittest.main()
