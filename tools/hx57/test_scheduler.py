import unittest
from scheduler import (BackendCalibration, CostModel, ExpertCost, HardwareState,
                       Scheduler, StopCampaign, combine_partials)


class Tests(unittest.TestCase):
    def test_cost_model_two_terms_and_isolation(self):
        m = CostModel()
        st = m.calibrate("htp", 10.0, 10.0, driver="d1", thermal="cool", n_ops=100)
        self.assertEqual(st.samples, 1)
        self.assertAlmostEqual(st.bw_gbs, 100.0, places=2)
        self.assertGreater(m.predict_tps("htp", 10.0), 0)
        dec = m.predict_tps("htp", 10.0, kv_gb_per_token=0.001, ctx_tokens=1024, n_ops=100)
        self.assertGreater(dec, 0)
        self.assertEqual(m.state("gpu").samples, 0)
        # driver context change resets calibration, EMA otherwise accumulates
        st = m.calibrate("htp", 10.0, 10.0, driver="d2", thermal="cool", n_ops=100)
        self.assertEqual(st.samples, 1)
        st = m.calibrate("htp", 10.0, 10.0, driver="d2", thermal="cool", n_ops=100)
        self.assertEqual(st.samples, 2)

    def test_thermal_and_memory_guard(self):
        hw = HardwareState(thermal_status=2, prime_cores=2)
        self.assertEqual(hw.allowed_cpu_cores(), 1)
        self.assertFalse(hw.gpu_allowed())
        with self.assertRaises(StopCampaign):
            HardwareState(thermal_status=3).guard()
        with self.assertRaises(StopCampaign):
            HardwareState(mem_available_kib=500 * 1024).guard()

    def test_dynamic_split_respects_gpu_and_cpu_caps(self):
        hw = HardwareState(thermal_status=0, gpu_available=True, gpu_busy=0.1)
        exps = [ExpertCost(rank=r, bytes=1_000_000_000,
                           compute_ms={"htp": 10, "gpu": 3, "cpu": 6},
                           transfer_ms={"gpu": 1, "cpu": 1}) for r in range(8)]
        s = Scheduler()
        a = s.assign(exps, hw, force=True)
        self.assertEqual(set(a.devices), set(range(8)))
        self.assertTrue(all(d == "gpu" for d in a.devices.values()))
        hw2 = HardwareState(thermal_status=2)
        a2 = s.assign(exps, hw2, force=True)
        self.assertNotIn("gpu", a2.devices.values())
        self.assertTrue(set(a2.devices.values()) <= {"htp", "cpu"})
        self.assertEqual(hw2.allowed_cpu_cores(), 1)

    def test_hysteresis_and_dwell(self):
        hw = HardwareState()
        exps = [ExpertCost(rank=0, bytes=1_000_000_000,
                           compute_ms={"htp": 10, "gpu": 20})]
        s = Scheduler(hysteresis=0.04, min_dwell=2)
        a = s.assign(exps, hw, force=True)
        first = dict(a.devices)
        # big speed-up below hysteresis threshold stays on old device during dwell
        exps[0].compute_ms["gpu"] = 9.9
        a2 = s.assign(exps, hw)
        self.assertEqual(a2.devices, first)
        a3 = s.assign(exps, hw)
        self.assertEqual(a3.devices, first)
        s.dwell = s.min_dwell
        exps[0].compute_ms["gpu"] = 1.0
        a4 = s.assign(exps, hw)
        self.assertTrue(a4.changed)
        self.assertEqual(a4.devices[0], "gpu")

    def test_margin_guard_and_deterministic_combine(self):
        s = Scheduler(margin_tau=0.05)
        self.assertEqual(s.margin_decision(0.0025), "reference_recompute")
        self.assertEqual(s.margin_decision(0.222), "accept")
        a = combine_partials([(2, [1.0, 2.0]), (0, [0.5, 0.5]), (1, [1.5, 1.0])])
        b = combine_partials([(0, [0.5, 0.5]), (1, [1.5, 1.0]), (2, [1.0, 2.0])])
        self.assertEqual(a, b)
        self.assertEqual(a, [3.0, 3.5])
        with self.assertRaises(ValueError):
            combine_partials([(0, [1.0]), (1, [1.0, 2.0])])


if __name__ == "__main__":
    unittest.main()
