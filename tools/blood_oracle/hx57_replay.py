"""Blood adapter for HX57 offline split decisions (main.blood type 10).

Input is a JSON list (file or stdin) of decisions:
  n_experts, n_htp, n_gpu, n_cpu, thermal_status, gpu_allowed, cpu_cores.
No scheduler import: the production scheduler is checked as an untrusted SUT.
"""
import argparse
import json
from pathlib import Path
import sys

from replay import Replay


def check_decisions(decisions, exe):
    oracle = Replay()
    for i, d in enumerate(decisions):
        need_keys = ('n_experts', 'n_htp', 'n_gpu', 'n_cpu',
                     'thermal_status', 'gpu_allowed', 'cpu_cores')
        if any(k not in d for k in need_keys):
            raise ValueError(f'decision {i}: missing field')
        oracle.emit('decision %d' % i, 10,
                    int(d['n_experts']), int(d['n_htp']), int(d['n_gpu']),
                    int(d['n_cpu']), int(d['thermal_status']),
                    int(bool(d['gpu_allowed'])), int(d['cpu_cores']))
    oracle.check(exe)
    return dict(decisions=len(decisions), claim='split_bounds_and_thermal_guard',
                verdict='Bounded',
                scope=['expert partition', 'thermal/gpu/cpu bounds'],
                not_checked=['cost optimality', 'dwell/hysteresis sequence',
                             'deterministic partial sum'])


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('path', nargs='?', type=Path)
    cli.add_argument('--exe', type=Path, default=Path(__file__).with_name('oracle'))
    args = cli.parse_args()
    raw = args.path.read_text() if args.path else sys.stdin.read()
    data = json.loads(raw)
    if not isinstance(data, list):
        raise ValueError('expected JSON list')
    print(json.dumps(check_decisions(data, args.exe)))


if __name__ == '__main__':
    main()
