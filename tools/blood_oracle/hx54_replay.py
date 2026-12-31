"""Independent HX54 trace adapter for the Blood verifier.

Reads raw hx54.trace + p4.json, checks ordering and token identity without
importing hx54.py or cache_oracle.py, then feeds every copy, verification,
restore and the aggregate counters to the Blood oracle (main.blood types 6-9).
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

from replay import Replay


def need(ok, msg):
    if not ok:
        raise ValueError(msg)


def parse_trace(text, tokens, case=None):
    emitted = []
    gate_seen = False
    plans = 0
    commits = 0
    proposals = []
    samples = {}
    pending = None
    copies = {}
    attempts = []
    restores = 0
    checkpoints = 0
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line:
            continue
        parts = line.split()
        k, p = parts[0], parts[1:]
        try:
            if k == 'G':
                need(len(p) == 5, 'bad gate')
                c, seq, no_prop, crc, opencl = p
                need(c == (case or c) and all(x in ('0', '1') for x in (no_prop, crc, opencl)),
                     'gate flags')
                need(not gate_seen or int(seq) > 0, 'gate sequence')
                gate_seen = True
            elif k == 'P':
                need(len(p) == 5, 'bad plan')
                pos, n, threshold, ext, shrunk = map(float, p)
                need(pos >= 0 and n >= 1 and 0 <= threshold <= 1 and
                     0 <= ext <= 1 and shrunk in (0.0, 1.0), 'plan bounds')
                plans += 1
            elif k == 'E':
                need(len(p) == 1 and int(p[0]) >= 0, 'bad epoch')
            elif k == 'D':
                need(len(p) == 3, 'bad draft')
                i, j, t = map(int, p)
                need(i == commits and j == len(proposals), 'draft index drift')
                proposals.append(t)
            elif k == 'L':
                need(len(p) == 5 + 16, 'bad logits width')
                i, d, t, replay, h = map(int, p[:5])
                need(i not in samples and i >= commits, 'logit row repeated')
                top = []
                for s in p[5:]:
                    idx, val = s.split(':')
                    top.append((int(idx), float(val)))
                need(len({a for a, _ in top}) == 16 and
                     all(math.isfinite(b) for _, b in top) and
                     all(top[j][1] >= top[j + 1][1] for j in range(15)) and
                     replay in (0, 1), 'bad logits')
                samples[i] = dict(sample=t, draft=d)
            elif k == 'V':
                need(len(p) == 7, 'bad verify')
                i, n, m, r, ck, replay, kv = map(int, p)
                need(i == commits and n == len(proposals) > 0 and 0 <= m <= n and
                     r == n - m and ck in (0, 1) and replay in (0, 1) and kv >= 0 and
                     pending is None, 'verify mismatch')
                need(set(range(i, i + m + 1)) <= set(samples), 'verify logits')
                need(all(samples[i + j]['sample'] == proposals[j] for j in range(m)),
                     'credited draft differs')
                emitted.append((f'line{lineno} V', 7, n, m, r, ck, replay, kv, m + 1))
                attempts.append(dict(i=i, n=n, m=m, r=r, ck=ck))
                if ck:
                    checkpoints += 1
                    pending = (i, kv)
                proposals.clear()
            elif k == 'R':
                need(len(p) == 3, 'bad restore')
                i, kv, actual = map(int, p)
                need(pending == (i, kv) and kv >= 0 and actual >= 0, 'restore pairing')
                emitted.append((f'line{lineno} R', 8, 1, kv, actual))
                restores += 1
                pending = None
                samples.clear()
            elif k == 'C':
                need(len(p) == 3, 'bad commit')
                i, t, kv = map(int, p)
                need(i == commits and i < len(tokens) and tokens[i] == t and
                     i in samples and samples[i]['sample'] == t and pending is None,
                     'commit/HTTP mismatch')
                samples.pop(i)
                commits += 1
            elif k == 'M':
                need(len(p) == 5, 'bad copy')
                e, l, n, a, b = map(int, p)
                need((e, l, n) not in copies, 'duplicate copy')
                need(0 <= a <= 0xffffffffffffffff and 0 <= b <= 0xffffffffffffffff,
                     'copy hash range')
                copies[(e, l, n)] = a
                emitted.append((f'line{lineno} M', 6, a & 0xffffffff, a >> 32,
                                b & 0xffffffff, b >> 32))
            else:
                raise ValueError('unknown event ' + k)
        except (ValueError, TypeError) as exc:
            raise ValueError(f'line {lineno}: {exc}') from exc
    need(gate_seen, 'missing gate')
    need(commits == len(tokens), 'incomplete tokens')
    need(not samples and not proposals and pending is None, 'unfinished evidence')
    matched = sum(a['m'] for a in attempts)
    rejected = sum(a['r'] for a in attempts)
    proposals_total = sum(a['n'] for a in attempts)
    zero = sum(a['m'] == 0 for a in attempts)
    full = sum(a['r'] == 0 for a in attempts)
    partial = len(attempts) - zero - full
    emitted.append(('summary', 9, len(tokens), commits, len(attempts),
                    proposals_total, matched, rejected, zero, partial, full,
                    checkpoints, restores, len(copies), 0))
    return dict(rows=emitted, tokens=len(tokens), commits=commits, plans=plans,
                steps=len(attempts), proposals=proposals_total, matched=matched,
                rejected=rejected, zero_steps=zero, partial_steps=partial,
                full_steps=full, checkpoints=checkpoints, restores=restores,
                copies=len(copies))


def check_folder(folder, exe, case=None):
    folder = Path(folder)
    trace_bytes = (folder / 'hx54.trace').read_bytes()
    response_bytes = (folder / 'p4.json').read_bytes()
    response = json.loads(response_bytes)
    tokens = response['tokens']
    need(all(type(x) is int and x >= 0 for x in tokens), 'invalid tokens')
    parsed = parse_trace(trace_bytes.decode('utf-8'), tokens, case)
    replay = Replay()
    for label, *row in parsed['rows']:
        replay.emit(f'{folder.name} {label}', *row)
    replay.check(exe)
    parsed['case'] = case or 'auto'
    parsed['evidence'] = dict(
        trace_sha256=hashlib.sha256(trace_bytes).hexdigest(),
        response_sha256=hashlib.sha256(response_bytes).hexdigest())
    parsed['claim'] = 'trace_format_and_arithmetic_consistent'
    parsed['verdict'] = 'Bounded'
    parsed['scope'] = ['copy equality', 'verify arithmetic', 'restore pairing',
                       'aggregate counters', 'commit/HTTP token identity']
    parsed['not_checked'] = ['cross-run token determinism', 'logit closeness',
                             'io-adaptive timing cause', 'KV contents']
    return parsed


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('directory', type=Path)
    cli.add_argument('--exe', type=Path, default=Path(__file__).with_name('oracle'))
    cli.add_argument('--campaign', action='store_true',
                     help='check every r*-T* folder of a campaign')
    args = cli.parse_args()
    if args.campaign:
        folders = sorted(p for p in args.directory.glob('r*-T*') if p.is_dir())
        need(folders, 'no run folders')
    else:
        folders = [args.directory]
    rows = []
    for folder in folders:
        case = folder.name.split('-')[-1] if args.campaign else None
        if not (folder / 'hx54.trace').is_file() or not (folder / 'p4.json').is_file():
            continue
        row = check_folder(folder, args.exe, case)
        rows.append(dict(run=folder.name, **{k: v for k, v in row.items() if k != 'rows'}))
    need(rows, 'no HX54 evidence')
    print(json.dumps(dict(runs=len(rows), rows=rows)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
