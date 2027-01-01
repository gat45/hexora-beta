"""Read-only replay of ten instrumented prompts. No adb, no writeback."""
import argparse
import json
from pathlib import Path
from statistics import median

from cache_oracle import audit, require, validate_tokens


def profile(folder):
    rows = []
    for i in range(10):
        base = folder / f'p{i}'
        data = json.loads(base.with_suffix('.json').read_bytes())
        result = validate_tokens(data, 32)
        report = audit(*(base.with_suffix(ext).read_text() for ext in
                         ('.txt', '.hx47log', '.pagerlog')), cold=False)
        require(len(report['layers']) == 40, f'incomplete P{i}')
        timing = result['timings']
        rows.append(dict(prompt=i, layers=40,
                         validated_tps=result['validated_tps'],
                         proposed=timing['draft_n'], accepted=timing['draft_n_accepted'],
                         rejected=timing['draft_n'] - timing['draft_n_accepted'],
                         rollback_reported=timing['draft_rollback_rows'],
                         accounting_version=timing.get('draft_accounting_version', 1),
                         replay_rows=timing.get('draft_replay_rows'),
                         **{k: sum(layer[k] for layer in report['layers'])
                            for k in ('miss','bytes','pread_ns','wall_ns')}))
    return dict(source='instrumented replay', prompts=rows,
                median_validated_tps=median(r['validated_tps'] for r in rows),
                totals={k: sum(r[k] for r in rows) for k in
                        ('miss','bytes','pread_ns','wall_ns','proposed','accepted','rejected',
                         'rollback_reported')})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    print(json.dumps(profile(parser.parse_args().folder), indent=2))
