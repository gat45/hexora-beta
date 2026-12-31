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
        hw = HardwareState(ufs_gbs=4, thermal_status=0, gpu_available=True, gpu_busy=0.1)
        exps = [ExpertCost(rank=r, bytes=1_000_000,
                           compute_ms={"htp": 10, "gpu": 3, "cpu": 6},
                           transfer_ms={"gpu": 1, "cpu": 1}) for r in range(8)]
        s = Scheduler()
        a = s.assign(exps, hw, force=True)
        self.assertEqual(set(a.devices), set(range(8)))
        self.assertIn("gpu", a.devices.values())
        hw2 = HardwareState(thermal_status=2, ufs_gbs=4)
        a2 = s.assign(exps, hw2, force=True)
        self.assertNotIn("gpu", a2.devices.values())
        self.assertTrue(set(a2.devices.values()) <= {"htp", "cpu"})
        self.assertEqual(hw2.allowed_cpu_cores(), 1)

    def test_hysteresis_and_dwell(self):
        hw = HardwareState(ufs_gbs=4, ddr_gbs=200)
        exps = [ExpertCost(rank=0, bytes=1_000_000, resident=True,
                           compute_ms={"htp": 10, "gpu": 20})]
        s = Scheduler(expected_ranks=1, hysteresis=0.04, min_dwell=2)
        a = s.assign(exps, hw, force=True)
        first = dict(a.devices)
        # big speed-up below hysteresis threshold stays on old device during dwell
        exps[0].compute_ms["gpu"] = 9.9
        a2 = s.assign(exps, hw)
        self.assertEqual(a2.devices, first)
        a3 = s.assign(exps, hw)
        self.assertEqual(a3.devices, first)
        exps[0].compute_ms["gpu"] = 1.0
        a4 = s.assign(exps, hw)
        self.assertTrue(a4.changed)
        self.assertEqual(a4.devices[0], "gpu")

    def test_margin_guard_and_deterministic_combine(self):
        s = Scheduler(margin_tau=0.05)
        self.assertEqual(s.margin_decision(0.0025), "reference_recompute")
        self.assertEqual(s.margin_decision(0.222), "accept")
        a = combine_partials([(2, [1.0, 2.0]), (0, [0.5, 0.5]), (1, [1.5, 1.0])], expected_ranks=3)
        b = combine_partials([(0, [0.5, 0.5]), (1, [1.5, 1.0]), (2, [1.0, 2.0])], expected_ranks=3)
        self.assertEqual(a, b)
        self.assertEqual(a, [3.0, 3.5])
        with self.assertRaises(ValueError):
            combine_partials([(0, [1.0]), (1, [1.0, 2.0])], expected_ranks=2)


def experts(**costs):
    return [ExpertCost(i, 1000, dict(costs), resident=True) for i in range(8)]


class Regression(unittest.TestCase):
    def test_device_loss_beats_dwell(self):
        for hw in (HardwareState(gpu_available=False), HardwareState(gpu_busy=.95),
                   HardwareState(thermal_status=2)):
            s = Scheduler(min_dwell=100)
            e = experts(htp=100, gpu=1)
            a = s.assign(e, HardwareState())
            self.assertEqual(set(a.devices.values()), {"gpu"})
            a.devices.clear()
            b = s.assign(e, hw)
            self.assertTrue(b.changed)
            self.assertEqual(set(b.devices.values()), {"htp"})
            self.assertEqual(b.estimated_ms, 800)

    def test_unavailable_kernel(self):
        s = Scheduler()
        e = experts(cpu=1)
        s.assign(e, HardwareState())
        with self.assertRaises(StopCampaign):
            s.assign(e, HardwareState(prime_cores=0))
        e[3].compute_ms.clear()
        with self.assertRaises(StopCampaign):
            s.assign(e, HardwareState())

    def test_margin_fails_closed(self):
        for v in (float("nan"), float("inf"), -float("inf"), -.1, 0, .05):
            self.assertEqual(Scheduler(margin_tau=.05).margin_decision(v),
                             "reference_recompute")
        self.assertEqual(Scheduler().margin_decision(100), "reference_recompute")

    def test_coverage(self):
        for ranks in ([], [0], [0]*8, list(range(1, 9)), [False]+list(range(1, 8))):
            with self.assertRaises(ValueError):
                combine_partials([(i, [1]) for i in ranks])
            with self.assertRaises(ValueError):
                Scheduler().assign([ExpertCost(i, 0) for i in ranks], HardwareState())
        with self.assertRaises(ValueError):
            combine_partials([(i, [float("nan")]) for i in range(8)])

    def test_critical_path_and_reduction(self):
        e = experts(htp=1, gpu=1, cpu=1)
        a = Scheduler().assign(e, HardwareState(reduction_ms=.5))
        self.assertEqual(a.estimated_ms, 2.5)
        self.assertEqual(list(a.devices.values()).count("cpu"), 4)
        self.assertEqual(a.finish_ms, dict(htp=2, gpu=2, cpu=2))
        self.assertEqual(Scheduler().assign(e[::-1], HardwareState()).devices, a.devices)

    def test_cpu_lanes_frequency_and_thermal(self):
        e = experts(cpu=1)
        for freq, status, expected in ((3000, 0, 4), (1500, 0, 8), (1500, 2, 16)):
            hw = HardwareState(cpu_reference_mhz=3000, prime_freq_mhz=freq,
                               thermal_status=status)
            self.assertEqual(Scheduler().assign(e, hw).estimated_ms, expected)

    def test_queue_and_fence_once(self):
        hw = HardwareState(queue_ms={"gpu": 3}, sync_ms={"gpu": 2})
        self.assertEqual(Scheduler().assign(experts(gpu=1), hw).estimated_ms, 13)

    def test_shared_ufs_and_overlap(self):
        e = experts(htp=2)
        for ex in e:
            ex.resident = False
            ex.read_ms = 1
        a = Scheduler().assign(e, HardwareState())
        self.assertEqual((a.read_bytes, a.io_ms, a.estimated_ms), (8000, 8, 17))
        e[0].resident = None
        e[0].hot_on = ("gpu",)
        e[0].transfer_ms["htp"] = .5
        a = Scheduler().assign(e, HardwareState())
        self.assertEqual((a.read_bytes, a.estimated_ms), (7000, 16.5))

    def test_physical_slots_and_budget(self):
        hw = HardwareState(chunks_by_layer={0: 2, 1: 2}, chunk_budget=4)
        e = experts(htp=1)
        e[0].slot = 79
        Scheduler().assign(e, hw)
        e[1].slot = 79
        with self.assertRaises(ValueError):
            Scheduler().assign(e, hw)
        e[1].slot = 80
        with self.assertRaises(ValueError):
            Scheduler().assign(e, hw)
        hw.chunk_budget = 3
        with self.assertRaises(StopCampaign):
            hw.guard()

    def test_shared_ddr_floor(self):
        e = experts(htp=1, cpu=1, gpu=1)
        for x in e:
            x.bytes = 10_000_000
        self.assertEqual(Scheduler().assign(e, HardwareState(ddr_gbs=1)).estimated_ms, 80)

    def test_force_and_context(self):
        s = Scheduler(min_dwell=100)
        s.assign(experts(htp=1, gpu=100), HardwareState())
        e = experts(htp=100, gpu=1)
        for kw in (dict(layer=1), dict(phase="prefill"), dict(profile="q4"),
                   dict(force=True)):
            self.assertEqual(set(s.assign(e, HardwareState(), **kw).devices.values()), {"gpu"})

    def test_invalid_inputs(self):
        for hw in (HardwareState(gpu_busy=float("nan")), HardwareState(ddr_gbs=0),
                   HardwareState(queue_ms={"gpu": -1})):
            with self.assertRaises(ValueError):
                hw.guard()
        with self.assertRaises(ValueError):
            Scheduler().assign(experts(htp=float("inf")), HardwareState())
        with self.assertRaises(ValueError):
            Scheduler().assign([ExpertCost(i, 100, {"htp": 1}) for i in range(8)],
                               HardwareState())

    def test_residual_calibration(self):
        m = CostModel()
        for _ in range(2):
            st = m.calibrate("htp", 10, 5, n_ops=100)
            self.assertIsNone(st.c_par_op_s)
            self.assertEqual(m.predict_tps("htp", 5, n_ops=100), 10)
        st = m.calibrate("htp", 10, 5, measured_bw=100, n_ops=100)
        self.assertAlmostEqual(st.c_par_op_s, .0005)
        self.assertAlmostEqual(m.predict_tps("htp", 5, n_ops=100), 10)
        self.assertAlmostEqual(m.predict_tps("htp", 5, n_ops=100, traffic_gb=0), 20)
        e = [ExpertCost(i, 0, ops={"htp": 2}, resident=True) for i in range(8)]
        self.assertAlmostEqual(Scheduler(m).assign(e, HardwareState()).estimated_ms, 8)
        self.assertEqual(m.calibrate("htp", 10, 1, thermal="warm").samples, 1)
        with self.assertRaises(ValueError):
            m.calibrate("htp", 100, 2, measured_bw=1, n_ops=10)

    def test_accelerator_frequency(self):
        hw = HardwareState(gpu_freq_mhz=400, gpu_reference_mhz=800,
                           htp_freq_mhz=1200, htp_reference_mhz=600)
        self.assertEqual(Scheduler().assign(experts(gpu=1), hw).estimated_ms, 16)
        self.assertEqual(Scheduler().assign(experts(htp=1), hw).estimated_ms, 4)
        with self.assertRaises(ValueError):
            HardwareState(gpu_reference_mhz=800).guard()

    def test_independent_partition_oracle(self):
        # Independent dynamic programming over reachable loads, no scheduler helpers.
        import random
        rng = random.Random(57)
        for _ in range(10):
            costs = [[rng.randint(1, 10) for d in range(3)] for i in range(8)]
            loads = {(0, 0, 0)}
            for a, b, c in costs:
                loads = {t for x, y, z in loads
                         for t in ((x+a, y, z), (x, y+b, z), (x, y, z+c))}
            e = [ExpertCost(i, 0, dict(zip(("htp", "gpu", "cpu"), row)),
                            resident=True) for i, row in enumerate(costs)]
            result = Scheduler().assign(e, HardwareState(prime_cores=1))
            self.assertEqual(result.estimated_ms, min(map(max, loads)))

    def test_hot_rank_can_pass_pending_read(self):
        e = [ExpertCost(0, 100, {"htp": 1}, read_ms=10),
             ExpertCost(1, 100, {"htp": 9}, resident=True)]
        result = Scheduler(expected_ranks=2).assign(e, HardwareState())
        self.assertEqual(result.dispatch_order, (1, 0))
        self.assertEqual(result.estimated_ms, 11)
        self.assertEqual(list(result.devices), [0, 1])

    def test_ddr_cannot_precede_ufs(self):
        e = [ExpertCost(0, 10_000_000, {"htp": 1}, read_ms=10)]
        a = Scheduler(expected_ranks=1).assign(e, HardwareState(ddr_gbs=1))
        self.assertEqual(a.estimated_ms, 20)

    def test_calibration_scope(self):
        m = CostModel()
        m.calibrate("gpu", 10, 1, measured_bw=20, n_ops=100,
                    driver="v1", thermal="cool", profile="A")
        s = Scheduler(m, expected_ranks=1)
        e = [ExpertCost(0, 100, resident=True, ops={"gpu": 1})]
        hw = HardwareState(driver="v1", thermal_profile="cool")
        self.assertEqual(s.assign(e, hw, profile="A").devices, {0: "gpu"})
        with self.assertRaises(StopCampaign):
            s.assign(e, hw, profile="B")
        hw.driver = "v2"
        with self.assertRaises(StopCampaign):
            s.assign(e, hw, profile="A")
        hw.driver, hw.thermal_profile = "v1", "warm"
        with self.assertRaises(StopCampaign):
            s.assign(e, hw, profile="A")

    def test_bandwidth_domains_do_not_mix(self):
        m = CostModel()
        m.calibrate("gpu", 10, 1, measured_bw=20, n_ops=100)
        self.assertEqual(m.calibrate("gpu", 5, 1).bw_gbs, 5)

    def test_mapping_requires_explicit_transfer(self):
        e = [ExpertCost(0, 100, {"htp": 1}, hot_on=("gpu",))]
        s = Scheduler(expected_ranks=1)
        with self.assertRaises(StopCampaign):
            s.assign(e, HardwareState())
        e[0].transfer_ms["htp"] = 0
        self.assertEqual(s.assign(e, HardwareState()).read_bytes, 0)

    def test_incomplete_cache_metadata(self):
        e = experts(htp=1)
        e[0].expert_id = 42
        with self.assertRaises(ValueError):
            Scheduler().assign(e, HardwareState())
        e[0].expert_id = None
        e[0].hot_on = ("htp",)
        with self.assertRaises(ValueError):
            Scheduler().assign(e, HardwareState(chunk_budget=0))


if __name__ == "__main__":
    unittest.main()
