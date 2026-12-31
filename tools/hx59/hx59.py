"""HX59 read-only trial auditor. Never deploy a library or change device state."""
import argparse
import json
import math
from pathlib import Path
import re
import statistics
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from cache_oracle import require, validate_tokens

# Device parity gate: routes and validated tokens must be identical; GPU rank
# outputs are bounded against HTP because Adreno FP32 cannot reproduce Hexagon
# QF32 guard bits bit-for-bit. Limits are recorded with every trial.
MAX_ABS = 1e-2
MAX_REL_L2 = 5e-3


def configs(gate=0,silu=0):
    base=dict(HEXORA_CPU_MOE='off',HEXORA_OPENCL='1',HEXORA_HX45='mix62',
              HEXORA_HX47_STAGES='0',HEXORA_HX47_Q8='0',HEXORA_HX47_BENCH='htp',
              HEXORA_HX47_HVX_GATE='0',HEXORA_HX47_HVX_SILU='0',HEXORA_HX59='off')
    candidate=dict(base,HEXORA_HX47_Q8='1',HEXORA_HX47_HVX_GATE=str(gate),
                   HEXORA_HX47_HVX_SILU=str(silu))
    return dict(reference=base,
                oracle=dict(candidate,HEXORA_HX47_BENCH='resident_oracle',HEXORA_HX59='oracle'),
                htp=dict(base,HEXORA_HX59='baseline'),
                gpu=dict(candidate,HEXORA_HX47_BENCH='resident',HEXORA_HX59='bench'))


def response(root,arm):
    raw=json.loads((root/(arm+'.json')).read_bytes())
    valid=validate_tokens(raw,32)
    require(math.isfinite(valid['validated_tps']) and valid['validated_tps']>0,'bad speed')
    require(raw['prompt'] and raw['model'],'missing model or prompt')
    return (raw['prompt'],raw['model'],valid['tokens']),valid['validated_tps']


def summary(log,arm,profile):
    frames=[]
    last=-1
    for line in log.splitlines():
        require(not re.search(r'HX47[PSDR] |step-error|HX59 stale|HX47 drained',line),'instrumented or failed run')
        if 'HX59B ' not in line:
            continue
        d={k:int(v) for k,v in re.findall(r'(\w+)=(\d+)',line.split('HX59B ',1)[1])}
        require(d['arm']==arm and d['layers']==40 and d['rows'] in (1,2)
                and d['epoch']>last and d['slots']==profile['slots'],'bad speed frame')
        last=d['epoch']
        require(0<=d['pairs']<=40*d['rows'],'impossible hit count')
        require((d['gate_nr'],d['hvx_silu'])==((profile['gate_nr'],profile['hvx_silu'])
                if arm==6 else (0,0)),'kernel drift')
        frames.append((d['rows'],d['pairs']))
    require(any(n==2 for n,_ in frames),'missing DFlash2')
    return frames


def trial(root,fork,measure=False):
    sys.path.insert(0,str(fork/'tools'))
    from hx47_replay import read_capture
    from hx47_resident import audit
    reference=read_capture(root/'reference.hxt')
    require(reference['arm']=='htp','expected HTP reference')
    profile=audit(root/'oracle.hxt')
    require(profile['arm']=='7' and profile['hx59']==profile['q8']==1
            and profile['slots']==reference['slots'] and profile['bytes']==0,'wrong GPU mode')
    routes=(root/'oracle.hxt').read_text().splitlines()
    require([s for s in routes if s.startswith('ROUTE ')]==reference['routes']
            and [int(s.split()[2]) for s in routes if s.startswith('BEGIN ')]==reference['widths'],
            'different routes, coefficients or batch sizes')
    ref,_=response(root,'reference')
    require(response(root,'oracle')[0]==ref,'reference token mismatch')
    require(profile['layers_with_hits']==40 and profile['dual_batches']>0 and
            profile['compared']==2*profile['splits'],'incomplete GPU oracle coverage')
    max_abs=float(profile['max_abs']); max_rel=float(profile['max_rel_l2'])
    require(math.isfinite(max_abs) and math.isfinite(max_rel) and
            0.0<=max_abs<=MAX_ABS and 0.0<=max_rel<=MAX_REL_L2,
            'GPU oracle outside tolerance: max_abs=%r max_rel_l2=%r' % (max_abs,max_rel))
    profile=dict(profile,gate_mode='token_route_tolerance',
                 max_abs_limit=MAX_ABS,max_rel_l2_limit=MAX_REL_L2,
                 bit_exact=(profile['unequal']==0))
    if not measure:
        return profile
    rates={}
    expected=[]
    for line in routes:
        if line.startswith('BEGIN '):
            expected.append([int(line.split()[2]),0])
        if line.startswith('HX47D '):
            expected[-1][1]+=int(dict(x.split('=') for x in line.split()[1:])['hit'])
    exp_htp=[(n,0) for n,h in expected]
    exp_gpu=[(n,h) for n,h in expected]
    frames={}
    trajectory={}
    for arm,code in [('htp',1),('gpu',6)]:
        key,rates[arm]=response(root,arm)
        require(key==ref,'different prompt, model or validated tokens')
        frames[arm]=summary((root/(arm+'.log')).read_text(encoding='utf-8',errors='replace'),code,profile)
    require(frames['htp']==exp_htp,'HTP speed frames differ from reference')
    # With the token/route tolerance gate, a non-bit-exact GPU can change DFlash2
    # draft segmentation while validated tokens stay identical. Record the drift
    # explicitly and still require a valid GPU run with rows=2 and GPU pairs.
    trajectory['htp_matches_oracle']=True
    trajectory['gpu_matches_oracle']=frames['gpu']==exp_gpu
    require(any(n==2 for n,_ in frames['gpu']),'gpu speed missing DFlash2')
    require(sum(h for _,h in frames['gpu'])>0,'gpu speed produced zero pairs')
    return dict(profile=profile,validated_tps=rates,
                gain_pct=100*(rates['gpu']/rates['htp']-1),
                speed_frames={'htp':frames['htp'],'gpu':frames['gpu'],
                              'oracle':exp_gpu},
                trajectory=trajectory)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['config','audit','compare'])
    parser.add_argument('folders',type=Path,nargs='*')
    parser.add_argument('--fork',type=Path)
    parser.add_argument('--gate',type=int,choices=[0,1],default=0)
    parser.add_argument('--silu',type=int,choices=[0,1],default=0)
    args=parser.parse_args()
    if args.action=='config':
        settings=configs(args.gate,args.silu)
        print(json.dumps({arm:settings[arm] for arm in ('reference','oracle')},indent=2))
        return
    require(args.fork and args.folders,'provide --fork and capture directories')
    require(len({p.resolve() for p in args.folders})==len(args.folders),'duplicate folder')
    trials=[trial(p,args.fork,args.action=='compare') for p in args.folders]
    require(len({(t.get('profile',t)['slots'],t.get('profile',t)['gate_nr'],
                  t.get('profile',t)['hvx_silu']) for t in trials})==1,'mixed builds or variants')
    result=dict(trials=trials)
    if args.action=='audit':
        settings=configs(trials[0]['gate_nr'],trials[0]['hvx_silu'])
        result['speed_settings']={k:settings[k] for k in ('htp','gpu')}
    if args.action=='compare':
        result['median_paired_gain_pct']=statistics.median(t['gain_pct'] for t in trials)
    print(json.dumps(result,indent=2))


if __name__=='__main__':
    main()
