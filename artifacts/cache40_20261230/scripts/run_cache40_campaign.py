import subprocess, time, urllib.request, json, re, os, statistics, shutil
ADB = r'C:\Program Files\platform-tools\adb.exe'
S = '3B15BK0067A00000'
HTOK = open(r'E:\temp\opencode\token.txt').read().strip()
BASE = 'http://127.0.0.1:8790'
ENVREL = 'files/debug_env.properties'
RJP = 'files/models/qwen4-35b-a3b-q40/models/runtime.json'
RUNTIME = '/data/user/0/com.hexora.harness/files/models/qwen4-35b-a3b-q40/models/runtime.json'
OUT = r'I:\hexora\hexora-harness\artifacts\cache40_20261230'
JNI = r'I:\hexora\hexora-harness\android-app\app\src\main\jniLibs\arm64-v8a'
APK = r'I:\hexora\hexora-harness\android-app\app\build\outputs\apk\debug\app-debug.apk'
os.makedirs(OUT, exist_ok=True)

def adb(*a, t=240):
    p = subprocess.run([ADB, '-s', S, *a], capture_output=True, timeout=t)
    return p.stdout.decode('utf-8','replace') + p.stderr.decode('utf-8','replace')
def sh(c, t=30):
    return adb('shell', c, t=t)
def install_cap(cap):
    src = rf'I:\hexora\reverse-mobiinfer-0.5.15\analysis\p0_cache40_{cap}\*.so'
    for f in os.listdir(os.path.dirname(src)):
        if f.endswith('.so'):
            shutil.copy2(os.path.join(os.path.dirname(src), f), os.path.join(JNI, f))
    subprocess.run(['cmd','/c', r'cd /d I:\hexora\hexora-harness\android-app && gradlew.bat :app:assembleDebug --console=plain'], capture_output=True, timeout=240)
    r = subprocess.run([ADB,'-s',S,'install','-r',APK], capture_output=True, timeout=120)
    print('installed', cap, r.stdout.decode('utf-8','replace').strip().splitlines()[-1:], flush=True)

COMMON = ['LLAMA_MOE_GLOBAL_POOL=0','LLAMA_MOE_CHUNK_POOL_SHARE_SLOTS=0','LLAMA_MOE_GLOBAL_SPARE_SLOTS=0',
          'LLAMA_MOE_MATMUL_SPLIT=0','LLAMA_MOE_DSP_SLOT_MAP_STAGE2=0','LLAMA_MOE_DECODE_SPLIT_OVERLAP=0',
          'LLAMA_MOE_SHARED_PF_DEC_POOL=0','LLAMA_MOE_LOOKAHEAD_PREFETCH=0','LLAMA_MOE_PREFETCH_REFRESH=0',
          'HEXORA_ALLOC_FNV=off','HEXORA_OPENCL=1','HEXORA_HX45=mix62']
ARMS = ['htp','gpu','serial','parallel','oracle']
PROMPT = 'Compte de 1 a 20 en francais, separes par des virgules.'
NP = 32
SEED = 42

def bat_temp():
    try:
        o = sh('dumpsys battery')
        m = re.search(r'temperature:\s*(-?\d+)', o)
        return int(m.group(1))/10.0 if m else None
    except Exception:
        return None
def mem_avail_kb():
    try:
        o = sh('cat /proc/meminfo')
        m = re.search(r'MemAvailable:\s+(\d+) kB', o)
        return int(m.group(1)) if m else None
    except Exception:
        return None
def battery_power_uv_ua():
    try:
        v = int(sh('cat /sys/class/power_supply/battery/voltage_now').strip().splitlines()[-1])
        c = int(sh('cat /sys/class/power_supply/battery/current_now').strip().splitlines()[-1])
        return v, c
    except Exception:
        return None, None

def run_arm(arm, cache, cap):
    env = COMMON + ['HEXORA_HX47_BENCH='+arm, 'HEXORA_HX47_CACHE='+cache]
    sh('am force-stop com.hexora.harness'); time.sleep(1)
    subprocess.run([ADB,'-s',S,'shell','run-as com.hexora.harness sh -c "cat > '+RJP+'"'],input=b'{"prefetch":0,"cache_slots":132}',capture_output=True,timeout=30)
    subprocess.run([ADB,'-s',S,'shell','run-as com.hexora.harness sh -c "cat > '+ENVREL+'"'],input=('\n'.join(env)+'\n').encode(),capture_output=True,timeout=30)
    sh('am start -n com.hexora.harness/.MainActivity')
    subprocess.run([ADB,'-s',S,'forward','tcp:8790','tcp:8790']); subprocess.run([ADB,'-s',S,'forward','tcp:8080','tcp:8080'])
    ready = False
    for i in range(90):
        try:
            s = urllib.request.urlopen(urllib.request.Request(BASE+'/qwen/status',headers={'X-Hexora-Token':HTOK}),timeout=3).read().decode('utf-8','replace')
            if 'port 8080' in s: ready = True; break
        except Exception: pass
        time.sleep(0.5)
    if not ready:
        stop_arm(); return {'ok': False, 'error': 'not_ready'}
    key = sh('run-as com.hexora.harness cat files/backend/qwen_api.key').strip().splitlines()[-1].strip()
    temp0 = bat_temp(); mem0 = mem_avail_kb(); v0, c0 = battery_power_uv_ua()
    sh('logcat -c')
    body = json.dumps({'prompt':PROMPT,'n_predict':NP,'temperature':0,'seed':SEED,'stream':False,'return_tokens':True,'cache_prompt':False}).encode()
    resp = None
    try:
        rq = urllib.request.Request('http://127.0.0.1:8080/completion', data=body,
            headers={'Content-Type':'application/json','Authorization':'Bearer '+key}, method='POST')
        resp = json.loads(urllib.request.urlopen(rq, timeout=300).read().decode('utf-8','replace'))
    except Exception as e:
        stop_arm(); return {'ok': False, 'error': repr(e)}
    temp1 = bat_temp(); mem1 = mem_avail_kb(); v1, c1 = battery_power_uv_ua()
    time.sleep(0.8)
    lc = sh('logcat -d -v time')
    lines = lc.splitlines()
    ev = [l for l in lines if 'HX47P' in l]
    ep = {}
    for l in ev:
        m = re.search(r'HX47P (.*)', l)
        if not m: continue
        d = dict(re.findall(r'(\w+)=([^\s]+)', m.group(1)))
        ep.setdefault(int(d['epoch']), []).append(d)
    target_rows = []
    coverage_ok = True
    for e in sorted(ep):
        ds = ep[e]
        layers = sorted(int(x['layer']) for x in ds)
        rows = sorted(set(int(x['rows']) for x in ds))
        if len(ds) != 40 or layers != list(range(40)) or len(rows) != 1:
            coverage_ok = False
        target_rows.append(rows[0] if rows else -1)
    t = resp.get('timings', {})
    rec = {
        'ok': bool(coverage_ok and t.get('predicted_n',0) > 0 and not any('step-error' in l or 'HX47 drained' in l for l in lines)),
        'coverage_ok': coverage_ok,
        'case': f'P2-cold-seed{SEED}-n{NP}',
        'tokens': resp.get('tokens', []),
        'n_predict': NP,
        'predicted_n': t.get('predicted_n'),
        'predicted_ms': t.get('predicted_ms'),
        'predicted_per_second_native': t.get('predicted_per_second'),
        'validated_tps_Nminus1': (len(resp.get('tokens',[]))-1)*1000.0/t['predicted_ms'] if t.get('predicted_ms') else None,
        'prompt_ms': t.get('prompt_ms'),
        'prompt_per_second': t.get('prompt_per_second'),
        'draft_n': t.get('draft_n'), 'draft_accepted': t.get('draft_n_accepted'),
        'draft_steps': t.get('draft_steps'), 'draft_verify_rows': t.get('draft_verify_rows'),
        'draft_rollback_rows': t.get('draft_rollback_rows'),
        'draft_zero_steps': t.get('draft_zero_steps'),
        'draft_partial_steps': t.get('draft_partial_steps'),
        'draft_full_steps': t.get('draft_full_steps'),
        'decode_us': int(round(t.get('predicted_ms', 0)*1000)),
        'dflash2': t.get('draft_n', 0) > 0,
        'target_rows': target_rows,
        'epochs': len(ep),
        'hx47p_lines': len(ev),
        'hx47o_lines': sum(1 for l in lines if 'HX47O' in l),
        'step_errors': sum(1 for l in lines if 'step-error' in l),
        'drained': sum(1 for l in lines if 'HX47 drained' in l),
        'battery_temp_c': [temp0, temp1],
        'mem_avail_kb': [mem0, mem1],
        'batt_uv': [v0, v1], 'batt_ua': [c0, c1],
        'content_preview': resp.get('content','')[:80],
    }
    if arm == 'oracle':
        oo = [l for l in lines if 'HX47O' in l]
        un=[]; ma=[]; rl=[]
        for l in oo:
            m1=re.search(r'unequal=(\d+)',l); m2=re.search(r'max_abs=([0-9.eE+-]+)',l); m3=re.search(r'rel_l2=([0-9.eE+-]+)',l)
            if m1: un.append(int(m1.group(1)))
            if m2: ma.append(float(m2.group(1)))
            if m3: rl.append(float(m3.group(1)))
        rec['oracle_rows'] = len(oo)
        rec['oracle_unequal_sum'] = sum(un)
        rec['oracle_rows_unequal'] = sum(1 for x in un if x > 0)
        rec['oracle_max_abs'] = max(ma) if ma else None
        rec['oracle_max_rel_l2'] = max(rl) if rl else None
    logname = f'log_{cap}_{cache}_{arm}.log'
    armrec = {'case': rec['case'], 'tokens': rec['tokens'], 'ok': rec['ok'], 'dflash2': rec['dflash2'],
              'target_rows': rec['target_rows'], 'decode_us': rec['decode_us'], 'log': logname}
    if not rec['ok']:
        # keep log for audit but mark invalid
        open(os.path.join(OUT, logname), 'w', encoding='utf-8').write('\n'.join(lines))
        stop_arm()
        rec['log'] = logname
        return rec
    open(os.path.join(OUT, logname), 'w', encoding='utf-8').write('\n'.join(lines))
    rec['_manifest_arm'] = armrec
    stop_arm()
    return rec

def stop_arm():
    sh('su -mm -c "rm -f '+RUNTIME+'"'); sh('run-as com.hexora.harness rm -f '+ENVREL); sh('am force-stop com.hexora.harness')

allraw = {}
for cap in [32, 80, 160]:
    install_cap(cap)
    for cache in ['single','multi']:
        manifest = []
        trial = {}
        raw = {}
        for arm in ARMS:
            rec = None
            for attempt in range(2):
                rec = run_arm(arm, cache, cap)
                if rec.get('ok'):
                    break
                print('  retry', cap, cache, arm, 'attempt', attempt, rec.get('error'), rec.get('step_errors'), flush=True)
                time.sleep(1)
            raw[arm] = rec
            print(f'{cap} {cache} {arm} ok={rec.get("ok")} cov={rec.get("coverage_ok")} tps_nat={rec.get("predicted_per_second_native")} n={rec.get("predicted_n")} ep={rec.get("epochs")} rows={rec.get("target_rows")[:4]} tok={rec.get("tokens")[:6] if rec.get("tokens") else None} err={rec.get("step_errors")} oracle_ma={rec.get("oracle_max_abs")}', flush=True)
            if not rec.get('ok'):
                print('  invalid', rec.get('error'), rec.get('step_errors'), rec.get('log'), flush=True)
            elif '_manifest_arm' in rec:
                trial[arm] = rec['_manifest_arm']
        if len(trial) == 5:
            manifest.append(trial)
        open(os.path.join(OUT, f'raw_{cap}_{cache}.json'), 'w', encoding='utf-8').write(json.dumps(raw, indent=2))
        open(os.path.join(OUT, f'manifest_{cap}_{cache}.json'), 'w', encoding='utf-8').write(json.dumps(manifest, indent=2))
        allraw[f'{cap}_{cache}'] = raw
print('DONE', flush=True)
