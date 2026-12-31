"""HX57 prototype: cost model, thermal/phase arbiter and expert split policy.

Offline prototype only (not wired to the engine). Inspired by memoirMd
governor/cost_model.py + state.py and ToRc predictive-moe-governor.md.
Historical constants are examples to recalibrate on CPH2747.
"""
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence

MIN_MEM_KIB = 768 * 1024


class StopCampaign(RuntimeError):
    """Thermal/memory guard: stop the current experiment."""


@dataclass
class HardwareState:
    thermal_status: int = 0          # PowerManager.THERMAL_STATUS_*
    peak_temp_c: float = 45.0
    prime_cores: int = 2
    performance_cores: int = 6
    prime_freq_mhz: float = 3000.0
    perf_freq_mhz: float = 2500.0
    gpu_available: bool = True
    gpu_busy: float = 0.0            # 0..1
    htp_busy: float = 0.0            # 0..1
    ddr_gbs: float = 32.0
    ufs_latency_ms: float = 1.0
    mem_available_kib: int = 8_000_000

    def guard(self) -> None:
        if self.thermal_status >= 3:
            raise StopCampaign(f"thermal_status={self.thermal_status}")
        if self.mem_available_kib < MIN_MEM_KIB:
            raise StopCampaign(f"MemAvailable={self.mem_available_kib} KiB")

    def allowed_cpu_cores(self) -> int:
        self.guard()
        if self.thermal_status >= 2:
            return 1
        return max(1, self.prime_cores)

    def gpu_allowed(self) -> bool:
        self.guard()
        return self.gpu_available and self.thermal_status < 2 and self.gpu_busy < 0.90


@dataclass
class BackendCalibration:
    bw_gbs: float = 32.4
    c_par_op_s: float = 204e-6
    ops_per_token: float = 730.0
    samples: int = 0
    driver: Optional[str] = None
    thermal: Optional[str] = None


class CostModel:
    """Two-term model: tps = 1 / (bytes/bw_eff + n_ops*c_par_op).

    Calibration is isolated per backend and reset when driver/thermal context
    changes (memoirMd governor/cost_model.py). Values must be recalibrated on
    CPH2747 before any prediction is trusted.
    """

    ALPHA = 0.35

    def __init__(self) -> None:
        self.backends: Dict[str, BackendCalibration] = {}

    def state(self, backend: str) -> BackendCalibration:
        if backend not in self.backends:
            self.backends[backend] = BackendCalibration()
        return self.backends[backend]

    def calibrate(self, backend: str, measured_tps: float, weight_gb: float,
                  driver: Optional[str] = None, thermal: Optional[str] = None,
                  n_ops: Optional[float] = None) -> BackendCalibration:
        if measured_tps <= 0 or weight_gb <= 0:
            raise ValueError("measured_tps and weight_gb must be > 0")
        st = self.state(backend)
        if ((driver is not None and st.driver is not None and driver != st.driver) or
                (thermal is not None and st.thermal is not None and thermal != st.thermal)):
            st.samples = 0
            st.bw_gbs = BackendCalibration.bw_gbs
            st.c_par_op_s = BackendCalibration.c_par_op_s
        a = 1.0 if st.samples == 0 else self.ALPHA
        implied_bw = measured_tps * weight_gb
        st.bw_gbs = round((1 - a) * st.bw_gbs + a * implied_bw, 3)
        if n_ops and n_ops > 0:
            t_total = 1.0 / measured_tps
            c_new = max(0.0, t_total / n_ops)
            st.c_par_op_s = round((1 - a) * st.c_par_op_s + a * c_new, 12)
            st.ops_per_token = float(n_ops)
        st.samples += 1
        if driver is not None:
            st.driver = driver
        if thermal is not None:
            st.thermal = thermal
        return st

    def predict_tps(self, backend: str, weight_gb: float,
                    kv_gb_per_token: float = 0.0, ctx_tokens: int = 4096,
                    n_ops: Optional[float] = None) -> float:
        st = self.state(backend)
        if not st.bw_gbs or st.bw_gbs <= 0:
            return 0.0
        if n_ops is None:
            total_gb = weight_gb + kv_gb_per_token * ctx_tokens
            t = total_gb / st.bw_gbs if total_gb > 0 else 0.0
        else:
            t = (kv_gb_per_token * ctx_tokens / st.bw_gbs) + n_ops * st.c_par_op_s
        return round(1.0 / t, 3) if t > 0 else 0.0


@dataclass
class ExpertCost:
    rank: int
    bytes: int
    compute_ms: Dict[str, float] = field(default_factory=dict)
    hot_on: Sequence[str] = ()
    transfer_ms: Dict[str, float] = field(default_factory=dict)

    def time_ms(self, device: str, hw: HardwareState, model: CostModel) -> float:
        cal = model.state(device)
        read_ms = 0.0
        if device not in self.hot_on:
            gb = self.bytes / 1e9
            bw = max(1.0, hw.ddr_gbs if device == "cpu" else cal.bw_gbs)
            read_ms = gb / bw * 1000.0 + hw.ufs_latency_ms
        transfer = self.transfer_ms.get(device, 0.0) if device in ("gpu", "cpu") else 0.0
        compute = self.compute_ms.get(device, float("inf"))
        wait = 0.0
        if device == "htp":
            wait = hw.htp_busy * 5.0
        elif device == "gpu":
            wait = hw.gpu_busy * 5.0
        sync = 0.5 if device != "htp" else 0.0
        return read_ms + transfer + compute + wait + sync


@dataclass
class Assignment:
    devices: Dict[int, str]          # rank -> device
    estimated_ms: float
    changed: bool


class Scheduler:
    """Dynamic disjoint expert split with hysteresis/dwell time."""

    def __init__(self, model: Optional[CostModel] = None,
                 hysteresis: float = 0.04, min_dwell: int = 2,
                 margin_tau: float = 0.05) -> None:
        self.model = model or CostModel()
        self.hysteresis = hysteresis
        self.min_dwell = min_dwell
        self.margin_tau = margin_tau
        self.previous: Dict[int, str] = {}
        self.dwell = 0

    @staticmethod
    def costs_for(expert: ExpertCost, hw: HardwareState, model: CostModel,
                  allowed_cpu: int) -> Dict[str, float]:
        devs = ["htp"]
        if hw.gpu_allowed():
            devs.append("gpu")
        if allowed_cpu > 0:
            devs.append("cpu")
        return {d: expert.time_ms(d, hw, model) for d in devs}

    def assign(self, experts: Sequence[ExpertCost], hw: HardwareState,
               force: bool = False) -> Assignment:
        hw.guard()
        allowed_cpu = hw.allowed_cpu_cores()
        ranked: List[tuple] = []
        chosen: Dict[int, str] = {}
        for ex in experts:
            costs = self.costs_for(ex, hw, self.model, allowed_cpu)
            dev = min(costs, key=lambda d: (costs[d], {"htp": 0, "gpu": 1, "cpu": 2}[d]))
            chosen[ex.rank] = dev
            ranked.append(costs[dev])

        def total(sel: Dict[int, str]) -> float:
            t = 0.0
            for ex in experts:
                c = self.costs_for(ex, hw, self.model, allowed_cpu)
                t += c.get(sel.get(ex.rank, "htp"), float("inf"))
            return t

        new_total = total(chosen)
        old_total = total(self.previous) if self.previous else float("inf")
        changed = chosen != self.previous
        emergency = hw.thermal_status >= 2
        keep_old = (bool(self.previous) and not force and not emergency and
                    self.dwell < self.min_dwell)
        improve = new_total < old_total * (1.0 - self.hysteresis)
        if keep_old or (self.previous and not emergency and not improve):
            chosen, new_total, changed = dict(self.previous), old_total, False
        if changed:
            self.previous = dict(chosen)
            self.dwell = 0
        else:
            self.dwell += 1
        return Assignment(devices=chosen, estimated_ms=round(new_total, 3),
                          changed=changed)

    def margin_decision(self, margin: float) -> str:
        """Below noise floor, recompute authoritative reference (never guess)."""
        return "reference_recompute" if margin < self.margin_tau else "accept"


def combine_partials(partials: Sequence[tuple]) -> List[float]:
    """Deterministic fixed-order sum of (rank, values) expert partial outputs."""
    ordered = sorted(partials, key=lambda p: p[0])
    if not ordered:
        return []
    width = len(ordered[0][1])
    out = [0.0] * width
    for _, vals in ordered:
        if len(vals) != width:
            raise ValueError("partial width mismatch")
        for i, v in enumerate(vals):
            out[i] += v
    return out
