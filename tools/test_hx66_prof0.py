import unittest
import hx66_prof0 as p


class Tests(unittest.TestCase):
    def test_event_size_and_roundtrip(self):
        self.assertEqual(p.EVENT_STRUCT.size, 40)
        r = p.RingBuffer(4)
        for i in range(3):
            r.push(1000 + i, "HX66_IO_END", "VERIFY", 7, 2, 42, 0, 5, 3, 4096, 0)
        blob = r.dump()
        d = p.RingBuffer.load(blob)
        self.assertEqual(d["lost"], 0)
        self.assertEqual(len(d["events"]), 3)
        e = d["events"][1]
        self.assertEqual((e["ts_ns"], e["type"], e["layer"], e["expert"], e["value"]),
                         (1001, "HX66_IO_END", 7, 42, 4096))
        self.assertEqual(e["request_id"], 5)

    def test_ring_overflow_counts_lost_and_keeps_newest(self):
        r = p.RingBuffer(4)
        for i in range(7):
            r.push(i, "HX66_READY", "VERIFY", 0, 0, i, 0, 1, 1, 0, 0)
        d = p.RingBuffer.load(r.dump())
        self.assertEqual(d["lost"], 3)
        self.assertEqual([e["ts_ns"] for e in d["events"]], [3, 4, 5, 6])

    def test_volume_budget_and_dedup(self):
        v = p.volume(None, records_per_event=12, layers=40, experts=8, rows=4)
        self.assertEqual(v["records_per_step"], 15360)
        self.assertEqual(v["ring_capacity_events"], 4 * 1024 * 1024 // 40)
        self.assertTrue(v["within_budget"])
        light = p.volume(None, records_per_event=1, layers=40, experts=8, rows=4)
        self.assertEqual(light["records_per_step"], 1280)
        self.assertEqual(v["overflow_per_full_step"], 0)
        small = p.volume(None, records_per_event=12, layers=40, experts=8, rows=4, ring_mib=0.25)
        self.assertGreater(small["overflow_per_full_step"], 0)

    def test_all_twelve_events_defined(self):
        self.assertEqual(len(p.EVENT_TYPES), 12)
        self.assertEqual(len(set(p.EVENT_TYPES)), 12)
        self.assertEqual(set(p.MODES), {"HX-P0_OFF", "HX-P1_LIGHT", "HX-P2_TRACE", "HX-P3_ORACLE"})


if __name__ == "__main__":
    unittest.main()
