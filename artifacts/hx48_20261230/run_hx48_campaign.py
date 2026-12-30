import subprocess, time, urllib.request, json, os, sys
ADB=r'C:\Program Files\platform-tools\adb.exe'; S='3B15BK0067A00000'
HTOK=open(r'E:\temp\opencode\token.txt').read().strip()
BASE='http://127.0.0.1:8790'
ENVREL='files/debug_env.properties'
RJP='files/models/qwen4-35b-a3b-q40/models/runtime.json'
RUNTIME='/data/user/0/com.hexora.harness/files/models/qwen4-35b-a3b-q40/models/runtime.json'
OUT=r'I:\hexora\hexora-harness\artifacts\hx48_20261230'
PROMPT='Compte de 1 a 20 en francais, separes par des virgules.'
NP=32; SEED=42
COMMON=['LLAMA_MOE_GLOBAL_POOL=0','LLAMA_MOE_CHUNK_POOL_SHARE_SLOTS=0','LLAMA_MOE_GLOBAL_SPARE_SLOTS=0',
        'LLAMA_MOE_MATMUL_SPLIT=0','LLAMA_MOE_DSP_SLOT_MAP_STAGE2=0','LLAMA_MOE_DECODE_SPLIT_OVERLAP=0',
        'LLAMA_MOE_SHARED_PF_DEC_POOL=0','LLAMA_MOE_LOOKAHEAD_PREFETCH=0','LLAMA_MOE_PREFETCH_REFRESH=0',
        'HEXORA_ALLOC_FNV=off','HEXORA_OPENCL=1','GGML_HEXAGON_PROFILE=1']

def adb(*a,t=300):
    p=subprocess.run([ADB,'-s',S,*a],capture_output=True,timeout=t)
    return p.stdout.decode('utf-8','replace')+p.stderr.decode('utf-8','replace')
def sh(c,t=30): return adb('shell',c,t=t)
def stop():
    sh('su -mm -c "rm -f '+RUNTIME+'"'); sh('run-as com.hexora.harness rm -f '+ENVREL); sh('am force-stop com.hexora.harness')

def run_arm(trial, arm, order_idx):
    tdir=os.path.join(OUT,f'trial-{trial:02d}'); os.makedirs(tdir,exist_ok=True)
    env=list(COMMON)
    if arm!='htp':
        env.append('HEXORA_HX48='+arm)
    trace_dev=None
    if arm!='htp':
        trace_dev=f'/data/user/0/com.hexora.harness/files/hx48_t{trial:02d}_{arm}.trace'
        env.append('HEXORA_HX47_TRACE_FILE='+trace_dev)
    sh('am force-stop com.hexora.harness'); time.sleep(1)
    subprocess.run([ADB,'-s',S,'shell','run-as com.hexora.harness sh -c "cat > '+RJP+'"'],input=b'{"prefetch":0,"cache_slots":132}',capture_output=True,timeout=30)
    subprocess.run([ADB,'-s',S,'shell','run-as com.hexora.harness sh -c "cat > '+ENVREL+'"'],input=('\n'.join(env)+'\n').encode(),capture_output=True,timeout=30)
    if trace_dev:
        sh('run-as com.hexora.harness rm -f files/'+os.path.basename(trace_dev))
    sh('am start -n com.hexora.harness/.MainActivity')
    subprocess.run([ADB,'-s',S,'forward','tcp:8790','tcp:8790']); subprocess.run([ADB,'-s',S,'forward','tcp:8080','tcp:8080'])
    ready=False
    for i in range(100):
        try:
            s=urllib.request.urlopen(urllib.request.Request(BASE+'/qwen/status',headers={'X-Hexora-Token':HTOK}),timeout=3).read().decode('utf-8','replace')
            if 'port 8080' in s: ready=True; break
        except Exception: pass
        time.sleep(0.5)
    lc=sh('logcat -d -v time')
    envlines=[l.split('debug env ')[-1] for l in lc.splitlines() if 'debug env HEXORA_HX48' in l or 'debug env HEXORA_OPENCL' in l]
    if not ready:
        stop(); return {'ok':False,'error':'not_ready','env':envlines}
    key=sh('run-as com.hexora.harness cat files/backend/qwen_api.key').strip().splitlines()[-1].strip()
    body=json.dumps({'prompt':PROMPT,'n_predict':NP,'temperature':0,'seed':SEED,'stream':False,'return_tokens':True,'cache_prompt':False}).encode()
    t0=time.time()
    try:
        rq=urllib.request.Request('http://127.0.0.1:8080/completion',data=body,headers={'Content-Type':'application/json','Authorization':'Bearer '+key},method='POST')
        raw=urllib.request.urlopen(rq,timeout=600).read()
        resp=json.loads(raw.decode('utf-8','replace'))
    except Exception as e:
        lc=sh('logcat -d -v time')
        errs=[l[-200:] for l in lc.splitlines() if 'step-error' in l or 'HX48' in l][:10]
        stop(); return {'ok':False,'error':repr(e),'log_tail':errs,'env':envlines}
    dt=round(time.time()-t0,2)
    time.sleep(1.0)
    open(os.path.join(tdir,arm+'.json'),'w',encoding='utf-8').write(json.dumps(resp,ensure_ascii=False,indent=2))
    info={'ok':True,'wall_s':dt,'env':envlines}
    if arm!='htp':
        p=subprocess.run([ADB,'-s',S,'exec-out','run-as','com.hexora.harness','cat','files/'+os.path.basename(trace_dev)],capture_output=True,timeout=60)
        open(os.path.join(tdir,arm+'.log'),'wb').write(p.stdout)
        txt=p.stdout.decode('utf-8','replace')
        info['HX48P']=txt.count('HX48P'); info['HX48O']=txt.count('HX48O')
        info['log_bytes']=len(p.stdout)
    lc=sh('logcat -d -v time')
    info['log_errors']=[l[-160:] for l in lc.splitlines() if 'step-error' in l][:5]
    t=resp.get('timings',{})
    info['tps']=t.get('predicted_per_second'); info['n']=t.get('predicted_n'); info['rollback']=t.get('draft_rollback_rows')
    info['tokens_len']=len(resp.get('tokens',[]))
    stop()
    print(f'trial {trial:02d} {arm:8s} ok={info["ok"]} tps={info["tps"]} n={info["n"]} wall={dt}s P/O={info.get("HX48P")}/{info.get("HX48O")} env={envlines} err={info["log_errors"]}',flush=True)
    return info

if __name__=='__main__':
    os.makedirs(OUT,exist_ok=True)
    trials=[int(x) for x in sys.argv[1:]] if len(sys.argv)>1 else list(range(1,7))
    meta_path=os.path.join(OUT,'meta.json')
    meta=json.load(open(meta_path,encoding='utf-8')) if os.path.exists(meta_path) else {}
    for tr in trials:
        order=['htp','oracle','parallel'] if tr%2==1 else ['parallel','oracle','htp']
        rec={}
        for idx,arm in enumerate(order):
            rec[arm]=run_arm(tr,arm,idx)
        meta[f'{tr:02d}']=rec
        json.dump(meta,open(meta_path,'w',encoding='utf-8'),indent=2)
    print('DONE',flush=True)
