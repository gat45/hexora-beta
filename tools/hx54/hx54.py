"""HX54 P4. Single completion per process, no live routing, no speed claims."""
import argparse
import contextlib
import json
import math
from pathlib import Path
import sys
from types import SimpleNamespace

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'hx52'))
import hx52
from hx52 import host,hx,need

CASES=tuple('T'+str(i) for i in range(8))
OFF={'T0','T6'}
TABLE={'T4','T5','T6'}
GRAPH=TABLE|{'T3'}


def config(case):
    need(case in CASES,'unknown test')
    flags=dict(hx52.GUARDED if case in GRAPH else host.COMMON,
               HEXORA_NO_PROPOSALS=str(int(case in OFF)),
               LLAMA_SPEC_IO_ADAPTIVE='0',
               LLAMA_SPEC_FIXED_PLAN='1',
               LLAMA_MOE_VERIFY_CRC='1',LLAMA_MOE_VERIFY_CRC_ONCE='0')
    if case=='T2':
        flags['HEXORA_OPENCL']='1'
    return flags


def parse(text,case,tokens):
    gates=[]; plans=[]; copies={}; attempts=[]; restores=[]; epochs=[]
    samples={}; commits=[]; proposals=[]; pending=None
    epoch=None
    for line in text.splitlines():
        k,*p=line.split()
        if k=='G':
            need(len(p)==5 and p[0]==case and p[2:]==[str(int(case in OFF)),'1',str(int(case=='T2'))],
                 'proposal gate, draft residency or OpenCL context mismatch')
            gates.append(int(p[1]))
        elif k=='E':
            epoch,=map(int,p)
            epochs.append(epoch)
        elif k=='M':
            e,l,n,a,b=map(int,p)
            need(a==b and (e,l,n) not in copies,'HX47 copy changed or duplicated')
            copies[e,l,n]=a
        elif k=='P':
            pos,n,threshold,ext,shrunk=map(float,p)
            if case=='T7':
                need(n==1 and abs(threshold-.8)<1e-6 and ext==0,'fixed plan drift')
            plans.append([pos,n,threshold,ext,shrunk])
        elif k=='D':
            i,j,t=map(int,p)
            need(i==len(commits) and j==len(proposals),'draft index drift')
            proposals.append(t)
        elif k=='L':
            i,d,t,replay,h=map(int,p[:5])
            top=[s.split(':') for s in p[5:]]
            top=[(int(idx),float(v)) for idx,v in top]
            need(len(top)==16 and len({a for a,b in top})==16 and
                 all(math.isfinite(b) for a,b in top) and
                 all(a[1]>=b[1] for a,b in zip(top,top[1:])),'bad logits')
            need(len(commits)<=i and i not in samples,'logit row repeated')
            samples[i]=dict(index=i,epoch=epoch,row=i-len(commits),draft=d,sample=t,
                            replay=replay,hash=h,margin=top[0][1]-top[1][1],top=top)
        elif k=='V':
            i,n,m,r,ck,replay,kv=map(int,p)
            need(i==len(commits) and n==len(proposals)>0 and 0<=m<=n and r==n-m and
                 set(samples)==set(range(i,i+m+1)) and pending is None,'verification mismatch')
            need(all(samples[i+j]['sample']==proposals[j] for j in range(m)),'credited draft differs')
            attempts.append(dict(index=i,epoch=epoch,draft=proposals,matched=m,rejected=r,
                                 checkpoint=ck,replay=replay,kv=kv,logits=list(samples.values())))
            proposals=[]
            if ck:
                pending=(i,kv)
        elif k=='R':
            i,kv,actual=map(int,p)
            need((i,kv)==pending,'checkpoint pairing')
            restores.append([i,kv,actual])
            pending=None
            samples.clear()
        elif k=='C':
            i,t,kv=map(int,p)
            need(i==len(commits) and i<len(tokens) and tokens[i]==t and pending is None
                 and i in samples and samples[i]['sample']==t,'commit/HTTP mismatch')
            commits.append(dict(samples.pop(i),kv=kv))
        else:
            raise ValueError('unknown native event '+line)
    need(gates and len(commits)==len(tokens)==32 and not samples and not proposals and pending is None,
         'incomplete token evidence')
    need((not attempts and not plans) if case in OFF else (attempts and plans),'unexpected draft activity')
    return dict(commits=commits,attempts=attempts,restores=restores,plans=plans,epochs=epochs),copies


def routes(text):
    rows={}
    for line in text.splitlines():
        p=line.split()
        if p[0]!='RT2' or p[5]!='1':
            continue
        e,l,n=map(int,p[1:4])
        need((e,l) not in rows and len(p)==7+n*8,'bad route')
        rows[e,l]=[list(map(int,p[i:i+8])) for i in range(7,len(p),8)]
    full=sorted({e for e,l in rows if l!=39})
    need(full and all((e,l) in rows and len(rows[e,l])==len(rows[e,0])
                      for e in full for l in range(40)),'incomplete pass')
    return rows,full


def reconcile(info,t):
    # The server increments legacy counters only after successful verification.
    done=[v for v in info['attempts'] if not v['checkpoint']]
    counts=dict(steps=len(done),verify_rows=sum(len(v['draft']) for v in done),
                zero_steps=sum(v['matched']==0 for v in done),
                full_steps=sum(v['rejected']==0 for v in done),
                partial_steps=sum(0<v['matched']<len(v['draft']) for v in done),
                rollback_rows=sum(v['rejected'] for v in done if v['matched']))
    for k,n in counts.items():
        need(t.get('draft_'+k,0)==n,'native/HTTP counter drift '+k)
    return dict(counts,all_rejected_rows=sum(v['rejected'] for v in info['attempts']),
                checkpoint_restores=len(info['restores']))


def verify(folder,case):
    base=folder/'p4'
    resp=json.loads(base.with_suffix('.json').read_bytes())
    valid=hx.validate_tokens(resp,32,no_proposals=case in OFF)
    need(resp['prompt']==hx.PROMPTS[4],'wrong P4')
    env=json.loads((folder/'requested.json').read_bytes())
    actual=(folder/'debug_env_actual.txt').read_text().splitlines()
    need(env==actual and all(f'{k}={v}' in env for k,v in config(case).items())
         and hx.PROTECTION+'=0' in env and 'HEXORA_HX54_CASE='+case in env,'environment drift')
    native=(folder/'qwen.log').read_text(encoding='utf8')
    hx.active('C0',native)
    trace=base.with_suffix('.txt').read_text()
    profiler=base.with_suffix('.hx47log').read_text()
    profile=hx.audit(trace,profiler,base.with_suffix('.pagerlog').read_text())
    info,copies=parse((folder/'hx54.trace').read_text(),case,valid['tokens'])
    info['counters']=reconcile(info,valid['timings'])
    oracle=host.Replay()
    blood=oracle.prompt(base,'C0',no_proposals=case in OFF)
    oracle.check(host.VERIFIER)
    rows,full=routes(trace)
    need(info['epochs']==full,'native/RT2 epoch mismatch')
    expected={(e,l,len(rows[e,l])) for e in full for l in range(40) if len(rows[e,l]) in (1,2)}
    need(set(copies)==(expected if case in GRAPH else set()),'HX47 graph coverage')
    if case in TABLE:
        data=(folder/'hx52.trace').read_bytes()
        need((len(data)==524288 and data.endswith(b'\0')) if case=='T4' else b'\0' not in data,'wrong router sink')
        info['router']=hx52.audit(data.rstrip(b'\0').decode(),'0'*169,expected)
    else:
        need(not any(s.startswith('HEXORA_HX52_') for s in env),'unwanted router')
    for attempt in info['attempts']:
        e=attempt['epoch']
        need(e in full and len(rows[e,0])==len(attempt['draft'])+1,'verify/epoch mismatch')
        if case=='T7' and not attempt['replay']:
            need(len(attempt['draft'])==1,'fixed width not applied')
    for c in info['commits']:
        e=c['epoch']
        if e is None:
            need(c['index']==0,'no epoch')
            continue
        c['routes']=[rows[e,l][c['row']] for l in range(40)]
    info.update(model=resp['model'],tokens=valid['tokens'],profile=profile,blood=blood,
                timings=valid['timings'],case=case)
    return info


def compare(a,b):
    need(a['model']==b['model'],'model mismatch')
    diff={}
    for left,right in zip(a.get('attempts',[]),b.get('attempts',[])):
        keys=('index','draft','matched','rejected','checkpoint','replay')
        x,y=({k:v[k] for k in keys} for v in (left,right))
        if x!=y:
            diff['verify']=dict(left=x,right=y)
            break
    for x,y in zip(a['commits'],b['commits']):
        i=x['index']
        for field in ('draft','hash','top','sample','kv','replay'):
            if x[field]!=y[field] and field not in diff:
                diff[field]=dict(index=i,left=x[field],right=y[field])
        if 'routes' in x and 'routes' in y and 'routes' not in diff:
            for l,(u,v) in enumerate(zip(x['routes'],y['routes'])):
                if u!=v:
                    diff['routes']=dict(index=i,layer=l,left=u,right=v)
                    break
        if x['sample']!=y['sample']:
            break
    return diff


def run(args):
    device=args.cmd=='device'
    need(host.VERIFIER.is_file(),'build tools/blood_oracle/oracle first')
    if device:
        args.out.mkdir(parents=True,exist_ok=False)
    first={}; report=[]
    for rep in range(args.repeats):
        ref=None
        order=['T0','T1']+list(CASES[2:][::1 if rep%2==0 else -1])
        for case in order:
            folder=args.out/f'r{rep+1}-{case}'
            if device:
                thermal,mem=host.sensors(args)
                need(0<=thermal<3 and mem>=786432,'thermal or memory guard')
                with contextlib.redirect_stdout(sys.stderr):
                    hx.cmd_capture(SimpleNamespace(adb=args.adb,serial=args.serial,token_file=args.token_file,
                        case='C0',profile='c0',n_predict=32,persistent=False,prompts='4',out=folder,
                        env=[f'{k}={v}' for k,v in config(case).items()],hx54=case,
                        hx52_table='0'*169 if case in TABLE else None))
                (folder/'sensors.json').write_text(json.dumps([[thermal,mem],host.sensors(args)]))
            readings=json.loads((folder/'sensors.json').read_bytes())
            need(len(readings)==2 and all(0<=t<3 and m>=786432 for t,m in readings),'device drift')
            item=verify(folder,case)
            if device:
                (folder/'diagnostic.json').write_text(json.dumps(item))
            first.setdefault(case,item)
            if case=='T0':
                ref=item
            if case=='T1':
                control=item
            row=dict(run=folder.name,vs_T0=compare(ref,item),vs_first=compare(first[case],item),
                     vs_T1=compare(control,item) if case!='T0' else {},
                     steps=len(item['attempts']),restores=len(item['restores']),
                     rejected=sum(v['rejected'] for v in item['attempts']))
            report.append(row)
            print(json.dumps(row),flush=True)
    blocked=any('sample' in row[key] for row in report for key in ('vs_T0','vs_T1','vs_first'))
    print(json.dumps(dict(runs=len(report),divergence=blocked)))
    return 2 if blocked else 0


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    sub=cli.add_subparsers(dest='cmd',required=True)
    for name in ('device','replay'):
        p=sub.add_parser(name)
        p.add_argument('--out',type=Path,required=True)
        p.add_argument('--repeats',type=int,choices=(1,6),default=6)
        if name=='device':
            p.add_argument('--serial',required=True)
            p.add_argument('--adb',default='adb')
            p.add_argument('--token-file',required=True)
    raise SystemExit(run(cli.parse_args()))
