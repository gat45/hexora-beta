"""Paired *device measurements*, independent of the cache-policy simulation."""
import json
import math
from pathlib import Path
from statistics import median
import sys
from hx47_compare import check
from hx47_replay import read_capture

SIZES = (32,80,160)
ARMS = ("htp","serial","parallel","oracle")


def compare_sizes(paths):
    check(len(paths)==3, "need 32, 80 and 160 manifests")
    batches = [json.loads(p.read_text()) for p in paths]
    check(batches[0] and len(set(map(len,batches)))==1, "unpaired trials")
    rates = {size:{a:[] for a in ARMS[:-1]} for size in SIZES}
    records = {size:[] for size in SIZES}
    used = set()
    for trial in zip(*batches):
        ref = trial[0]["htp"]
        check(ref["case"] and len(ref["tokens"])>1, "incomplete trial")
        routes = None
        for size,path,group in zip(SIZES,paths,trial):
            for arm in ARMS:
                r = group[arm]
                check(r["ok"] is True and r["dflash2"] is True, "failed run or missing DFlash2")
                for k in ("case","tokens","target_rows"):
                    check(r[k]==ref[k],"nonmatching "+k)
                file = (path.parent/r["log"]).resolve()
                check(file not in used, "repeated capture")
                used.add(file)
                c = read_capture(file)
                check((c["arm"],c["slots"],c["multi"])==(arm,size,1), "arm, capacity or policy")
                check(c["widths"]==r["target_rows"],"missing target batches")
                if routes is None:
                    routes=c["routes"]
                check(routes==c["routes"],"router rank, position or weight differs")
                if arm=="oracle":
                    check(c["profile"]["unequal"]==0,"numerical oracle differs")
                    continue
                us = r["decode_us"]
                check(math.isfinite(us) and us>0,"invalid native decode time")
                rates[size][arm].append((len(r["tokens"])-1)*1e6/us)
                if arm=="parallel":
                    records[size].append(c["profile"])

    def gain(x,y):
        return median(100*(a/b-1) for a,b in zip(x,y))

    result = {}
    for size,series in rates.items():
        result[size] = dict(
            trials=len(records[size]),
            instrumented_median_tps={a:median(v) for a,v in series.items()},
            parallel_vs_32_pct=gain(series["parallel"],rates[32]["parallel"]),
            parallel_vs_htp_pct=gain(series["parallel"],series["htp"]),
            parallel_vs_serial_pct=gain(series["parallel"],series["serial"]),
            parallel_totals={k:sum(r[k] for r in records[size])
                             for k in ("hits","cross","evictions","bytes","kernel_ns","wait_us")})
    return result


if __name__=="__main__":
    print(json.dumps(compare_sizes([Path(x) for x in sys.argv[1:]]),indent=2))
