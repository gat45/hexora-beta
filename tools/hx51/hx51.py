"""HX51. Host supervisor over real Hexora capture boundaries. No graph mutation."""
import argparse
import contextlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import cache_oracle as hx
from blood_oracle.replay import Replay

VERIFIER = HERE.parent/'blood_oracle'/'oracle'

MODES = ('htp', 'cpu71', 'gpu62')
# hx47.hpp reads these before graph construction. GPU parallel uses arm 4.
COMMON = dict(HEXORA_CPU_MOE='off', HEXORA_OPENCL='0', HEXORA_HX45='off',
              HEXORA_HX47_BENCH='off', HEXORA_HX47_Q8='0')
ENV = [COMMON, dict(COMMON, HEXORA_CPU_MOE='mix71'),
       dict(COMMON, HEXORA_OPENCL='1', HEXORA_HX45='serial62',
            HEXORA_HX47_BENCH='parallel')]
LOCKED = [[0 if i==j else -1 for j in range(3)] for i in range(3)]


def need(condition, reason):
    if not condition:
        raise ValueError(reason)


def blood(rows):
    for row in rows:
        need(all(type(v) is int and -1 <= v <= 10**12 for v in row), 'bad Blood input')
    text = ''.join(' '.join(map(str,row))+'\n' for row in rows)
    out = subprocess.run([str(HERE/'hx51')], input=text, capture_output=True,
                         check=True, timeout=10, text=True)
    parsed = [list(map(int,l.split())) for l in out.stdout.splitlines()]
    need(len(parsed)==len(rows), 'incomplete Blood verdict')
    return parsed


def temporal(costs, edges=LOCKED):
    """One contiguous phase/epoch. No implicit switching or missing-cost imputation."""
    need(len(costs)==40 and len(edges)==3 and all(len(r)==3 for r in costs+edges),
         'expected 40x3 costs and 3x3 edges')
    need(all(edges[i][i]==0 for i in range(3)), 'nonzero self edge')
    result, = blood([[2]+sum(edges,[])+sum(costs,[])])
    need(len(result)==41 and result[0]>=0 and all(0<=i<3 for i in result[1:]), 'no path')
    path = result[1:]
    terms = [costs[i][k] for i,k in enumerate(path)]
    terms += [edges[a][b] for a,b in zip(path,path[1:])]
    need(min(terms)>=0 and sum(terms)==result[0], 'invalid path cost')
    return dict(us=result[0], path=[MODES[i] for i in path])


def read_profile(base, cold):
    response = json.loads(base.with_suffix('.json').read_bytes())
    valid = hx.validate_tokens(response, 32)
    trace = base.with_suffix('.txt').read_text()
    log = base.with_suffix('.hx47log').read_text()
    pager = base.with_suffix('.pagerlog').read_text()
    audit = hx.audit(trace, log, pager, cold=cold)
    passes = {}
    for line in log.splitlines():
        if line.startswith('HX47W '):
            d = {k:int(v) for k,v in re.findall(r'(\w+)=(-?\d+)',line)}
            if d['window']:
                need(d['wall_ns']>=0 and d['pread_ns']>=0, 'negative time')
                passes.setdefault(d['epoch'],{})[d['layer']] = d['wall_ns']
    raw = []
    for epoch, layers in sorted(passes.items()):
        if set(layers)=={39}:
            continue
        need(set(layers)==set(range(40)), 'incomplete timed pass')
        raw.append([layers[i] for i in range(40)])
    need(raw, 'no complete timed pass')
    # This is demand service only. Do not charge overlapping preads twice.
    return dict(audit=audit, demand_ns=raw, timings=valid['timings'],
                validated_tps=valid['validated_tps']), response


def replay(root):
    independent = Replay()
    for i in range(10):
        independent.prompt(root/f'p{i}')
    independent.check(VERIFIER)
    profiles = [read_profile(root/f'p{i}',False)[0] for i in range(10)]
    passes = [row for p in profiles for row in p['demand_ns']]
    # Same integer recurrence in ns for archived HTP-only demand windows.
    results = blood([[2]+sum(LOCKED,[])+[x for ns in row for x in (ns,-1,-1)]
                     for row in passes])
    need(all(r==[sum(row)]+[0]*40 for r,row in zip(results,passes)), 'timing mismatch')
    return dict(prompts=len(profiles), passes=len(passes), scope='demand_only',
                measured=['htp'], total_demand_ns=sum(r[0] for r in results),
                isolated_l39=sum(p['audit']['isolated_l39_events'] for p in profiles),
                layers_ns=[sum(row[i] for row in passes) for i in range(40)],
                misses=sum(l['miss'] for p in profiles for l in p['audit']['layers']),
                validated_tokens=sum(p['timings']['predicted_n'] for p in profiles))


def evidence(mode, native, profiler):
    cpu = re.search(r'HX47 joined_n layer=0 epoch=\d+ keep=7 cpu_n=1\b', native)
    gpu = {int(l) for l in re.findall(r'HX47P arm=4 epoch=\d+ layer=(\d+) ',profiler+'\n'+native)}
    if mode==0:
        need(not re.search(r'HX47 (joined|kick|launch enter)|HX47P arm=[2-9]',native+'\n'+profiler),
             'reference contains mixed work')
    elif mode==1:
        need(cpu and not gpu, 'no CPU 7+1 evidence')
    else:
        need(not cpu and gpu==set(range(40)), 'incomplete GPU parallel evidence')


def identity(resp):
    return resp['model'], resp['prompt'], tuple(resp['tokens'])


def p75(values):
    return sorted(values)[math.ceil(.75*len(values))-1]


class Supervisor:
    """One calibration per prompt, cold C0, single device and invocation."""
    def __init__(self):
        self.samples = {}
        self.blocked = set()
        self.previous = 0

    def observe(self, context, mode, ref, trial):
        if identity(ref[1]) != identity(trial[1]):
            self.blocked.add(mode)
            raise ValueError(f'{MODES[mode]} token/model divergence, trial disqualified')
        # Full request time (including prompt), never summed with profiler rows.
        def elapsed(pair):
            t = pair[0]['timings']
            need(t['prompt_ms']>0 and t['predicted_ms']>0,'no native timing')
            return math.ceil(1000*(t['prompt_ms']+t['predicted_ms']))
        hist = self.samples.setdefault(context,[[],[],[]])
        hist[mode].append(elapsed(trial))
        del hist[mode][:-6]

    def decide(self, context, thermal, mem):
        times = self.samples.get(context,[[],[],[]])
        costs = [p75(v) if len(v)>=3 and i not in self.blocked else -1
                 for i,v in enumerate(times)]
        start = time.perf_counter_ns()
        try:
            verdict, = blood([[1,thermal,mem,self.previous,*costs]])
            need(len(verdict)==1 and verdict[0] in range(3), 'bad verdict')
            choice = verdict[0]
            need(choice==0 or (costs[0]>0 and costs[choice]>0), 'unqualified route')
            error = None
        except (ValueError,OSError,subprocess.SubprocessError) as exc:
            choice, error = 0, str(exc)
        return dict(choice=MODES[choice],p75_us=costs,thermal=thermal,mem_kib=mem,
                    error=error,decision_us=(time.perf_counter_ns()-start)//1000)


def sensors(args):
    def measure(command, pattern):
        r = subprocess.run([args.adb,'-s',args.serial,'shell',*command],
                           capture_output=True,text=True,timeout=10,check=True)
        m = re.search(pattern,r.stdout)
        return int(m[1]) if m else -1
    return (measure(['dumpsys','thermalservice'],r'(?i)thermal status:\s*(\d+)'),
            measure(['cat','/proc/meminfo'],r'MemAvailable:\s*(\d+)'))


def capture(args, pi, mode, dest):
    opts = SimpleNamespace(adb=args.adb,serial=args.serial,token_file=args.token_file,
                           case='C0',profile='c0',n_predict=32,persistent=False,
                           prompts=str(pi),out=dest,env=[f'{k}={v}' for k,v in ENV[mode].items()])
    with contextlib.redirect_stdout(sys.stderr):
        hx.cmd_capture(opts)
    base = dest/f'p{pi}'
    evidence(mode,(dest/'qwen.log').read_text(),base.with_suffix('.hx47log').read_text())
    independent = Replay()
    independent.prompt(base,'C0')
    independent.check(VERIFIER)
    sample = read_profile(base,True)
    need(sample[1]['prompt']==hx.PROMPTS[pi], 'wrong prompt')
    return sample


def run(args):
    need(VERIFIER.is_file() and (HERE/'hx51').is_file(), 'build both Blood executables')
    root = args.out
    root.mkdir(exist_ok=False,parents=True)
    policy = Supervisor()
    def log(item):
        with (root/'hx51.jsonl').open('a') as fp:
            fp.write(json.dumps(item)+'\n')
    for pi in args.prompts:
        ref_id = None
        policy.previous = 0
        for turn in range(args.rounds):
            thermal,mem = sensors(args)
            key = (pi,thermal,mem//262144)
            plan = policy.decide(key,thermal,mem)
            calibrate = turn<3 and 0<=thermal<3 and mem>=786432
            selected = MODES.index(plan['choice'])
            order = [0,1,2] if calibrate else ([selected,0] if selected else [0])
            if calibrate:
                order = order[turn:]+order[:turn]
            log(dict(prompt=pi,turn=turn,plan=plan,order=order))
            trials = {}
            comparable = True
            for mode in order:
                status,available = sensors(args)
                if (pi,status,available//262144)!=key or available<786432:
                    comparable = False
                if mode and (not comparable or status<0 or status>=3):
                    continue
                dest = root/f'p{pi}-r{turn}-{MODES[mode]}'
                try:
                    sample = capture(args, pi, mode, dest)
                except Exception as exc:
                    log(dict(failed=dest.name, error=type(exc).__name__))
                    raise
                trials[mode] = sample
                after,free = sensors(args)
                comparable &= (pi,after,free//262144)==key and free>=786432
                times = sample[0]['timings']
                log(dict(path=dest.name,before=[status,available],after=[after,free],
                         validated_tps=sample[0]['validated_tps'], prompt_ms=times['prompt_ms'],
                         predicted_ms=times['predicted_ms']))
            reference = trials[0]
            if ref_id is None:
                ref_id = identity(reference[1])
            need(identity(reference[1])==ref_id,'HTP baseline drift')
            for mode,trial in trials.items():
                if identity(trial[1]) != ref_id:
                    log(dict(divergence=MODES[mode],turn=turn,prompt=pi))
                    raise ValueError('candidate rejected, stop before publishing tokens')
            if comparable:
                for mode,trial in trials.items():
                    policy.observe(key,mode,reference,trial)
            policy.previous = selected if selected in trials and comparable else 0
            log(dict(prompt=pi,turn=turn,paired=comparable,verified=list(trials),
                     selected=MODES[policy.previous]))
            # Only reference IDs leave this diagnostic, after comparison.
            print(json.dumps(dict(prompt=pi,turn=turn,tokens=reference[1]['tokens'],
                                  selected=MODES[policy.previous])),flush=True)


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='command',required=True)
    commands.add_parser('replay').add_argument('root',type=Path)
    commands.add_parser('plan').add_argument('matrix',type=Path)
    live = commands.add_parser('device')
    live.add_argument('--adb',default='adb')
    live.add_argument('--serial',required=True)
    live.add_argument('--token-file',required=True)
    live.add_argument('--out',type=Path,required=True)
    live.add_argument('--prompts',type=int,nargs='+',choices=range(10),default=list(range(10)))
    live.add_argument('--rounds',type=int,default=4)
    args = parser.parse_args()
    if args.command=='replay':
        print(json.dumps(replay(args.root)))
    elif args.command=='plan':
        print(json.dumps(temporal(**json.loads(args.matrix.read_bytes()))))
    else:
        need(args.rounds>=4 and len(set(args.prompts))==len(args.prompts),'bad experiment')
        run(args)


if __name__=='__main__':
    main()
