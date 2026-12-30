"""Two matched five-arm manifests. Reject capacity, batch or token changes."""
import json
from pathlib import Path
from statistics import median
import sys
from hx47_compare import ARMS, check, compare


def paired(single, multi):
    raw = [json.loads(p.read_text()) for p in (single, multi)]
    check(len(raw[0]) == len(raw[1]), "unpaired trials")
    for a,b in zip(*raw):
        for arm in ARMS:
            for field in ("case", "tokens", "target_rows"):
                check(a[arm][field] == b[arm][field], "mismatch " + field)
    reports = [compare(single, 0), compare(multi, 1)]
    slots = {p["slots"] for r in reports for p in r["profiles"] if "slots" in p}
    check(len(slots) == 1, "cache capacity changed")
    result = {"slots": slots.pop(), "paired_trials": len(raw[0]),
              "exact_routed_oracle": all(r["exact_routed_oracle"] for r in reports)}
    for arm in ARMS[:-1]:
        def total(r, key):
            return sum(p.get(key, 0) for p in r["profiles"] if p["arm"] == arm)
        before, after = [total(r, "bytes") for r in reports]
        paired_gains = [100*(a[arm]["decode_us"]/b[arm]["decode_us"]-1) for a,b in zip(*raw)]
        result[arm] = {
            "median_tps_single_multi": [r["measured_tps"][arm] for r in reports],
            "median_paired_gain_pct": median(paired_gains),
            "bytes_single_multi": [before, after],
            "read_reduction_pct": 100*(1-after/before) if before else None,
            "multi_hits": total(reports[1],"hits"),
            "multi_cross_epoch_hits": total(reports[1],"cross"),
            "multi_evictions": total(reports[1],"evictions"),
            "kernel_ns_single_multi": [total(r,"kernel_ns") for r in reports],
            "wait_us_single_multi": [total(r,"wait_us") for r in reports]}
    result["multi_parallel_vs_htp_pct"] = reports[1]["relative_pct_vs_htp"]["parallel"]
    return result


if __name__ == "__main__":
    data = paired(Path(sys.argv[1]), Path(sys.argv[2]))
    print(json.dumps(data, indent=2))
    sys.exit(0 if data["exact_routed_oracle"] else 2)
