"""Run one HX59 trial on the CPH2747 with exclusive temporary configuration.

Reads /completion raw response, captures qwen logcat, and pulls the optional
HEXORA_HX47_TOP8 trace. Refuses existing debug_env.properties/runtime.json and stops
the app on exit. Never deploys libraries.
"""
import argparse, json, re, shlex, socket, subprocess, sys, time, urllib.request, uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
from cache_oracle import (PKG, PROMPTS, build_env, is_adb_crash,
                          is_adb_transport_error, validate_tokens)  # noqa

ENVREL = 'files/debug_env.properties'
RUNTIME = 'files/models/qwen4-35b-a3b-q40/models/runtime.json'


def arm_env(arm, gate, silu, slots, top8_path=None, extra=()):
    if slots < 80 or slots > 320:
        raise ValueError('40-layer resident trial requires a build with 80..320 slots')
    base = dict(HEXORA_CPU_MOE='off', HEXORA_OPENCL='1', HEXORA_HX45='mix62',
                HEXORA_DRAFT_P_MIN='0.65',
                HEXORA_HX47_STAGES='0', HEXORA_HX47_Q8='0',
                HEXORA_HX47_BENCH='htp', HEXORA_HX47_HVX_GATE='0',
                HEXORA_HX47_HVX_SILU='0', HEXORA_HX59='off')
    if arm == 'reference':
        d = dict(base)
    elif arm == 'oracle':
        d = dict(base, HEXORA_HX47_Q8='1', HEXORA_HX47_HVX_GATE=str(gate),
                 HEXORA_HX47_HVX_SILU=str(silu),
                 HEXORA_HX47_BENCH='resident_oracle', HEXORA_HX59='oracle')
    elif arm == 'htp':
        d = dict(base, HEXORA_HX59='baseline')
    elif arm == 'gpu':
        d = dict(base, HEXORA_HX47_Q8='1', HEXORA_HX47_HVX_GATE=str(gate),
                 HEXORA_HX47_HVX_SILU=str(silu),
                 HEXORA_HX47_BENCH='resident', HEXORA_HX59='bench')
    elif arm == 'old_gpu':
        d = dict(base, HEXORA_HX47_Q8='0', HEXORA_HX47_BENCH='parallel',
                 HEXORA_HX47_CACHE='multi', HEXORA_HX59='off')
    elif arm == 'old_gpu_q8':
        d = dict(base, HEXORA_HX47_Q8='1', HEXORA_HX47_HVX_GATE=str(gate),
                 HEXORA_HX47_HVX_SILU=str(silu),
                 HEXORA_HX47_BENCH='parallel', HEXORA_HX59='off')
    else:
        raise ValueError(arm)
    if top8_path:
        d['HEXORA_HX47_TOP8'] = top8_path
    over = [f'{k}={v}' for k, v in d.items()] + list(extra)
    env = build_env('c0', over)
    # Speed arms carry no trace/profiler instrumentation. Oracle/reference use
    # only the TOP8 oracle trace, never speed instrumentation.
    drop = {'HEXORA_ROUTE_TRACE', 'HEXORA_HX47_TRACE_FILE', 'HEXORA_PAGER_TRACE',
            'LLAMA_MOE_CHUNK_TRACE', 'HEXORA_WARM_PROFILE'}
    if arm not in ('reference', 'oracle'):
        drop.update({'HEXORA_HX47_TOP8'})
    env = [e for e in env if e.split('=', 1)[0] not in drop]
    return env


def check_slots(expected, text, trace):
    pattern = r'^HX47T1 [0-9]+ (\d+) ' if trace else r'HX59B [^\n]*?\bslots=(\d+)\b'
    actual = [int(x) for x in re.findall(pattern,text)]
    if not actual or set(actual) != {expected}:
        raise ValueError(f'expected compiled HX47_CACHE_SLOTS={expected}, observed {set(actual)}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--arm', required=True, choices=['reference', 'oracle', 'htp',
                                                     'gpu', 'old_gpu', 'old_gpu_q8'])
    ap.add_argument('--prompt', type=int, default=4)
    ap.add_argument('--gate', type=int, choices=[0, 1], default=0)
    ap.add_argument('--silu', type=int, choices=[0, 1], default=0)
    ap.add_argument('--slots', type=int, default=160)
    ap.add_argument('--n-predict', type=int, default=32)
    ap.add_argument('--adb', default=r'C:\Android\adb.exe')
    ap.add_argument('--serial', default='3B15BK0067A00000')
    ap.add_argument('--token-file', type=Path,
                    default=Path(r'I:\hexora\hexora-hx54\.tmp\token.txt'))
    ap.add_argument('--env', action='append', default=[])
    args = ap.parse_args()
    token = args.token_file.read_text().strip()
    adb = [args.adb, '-s', args.serial]
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    if (out / (args.arm + '.json')).exists():
        raise FileExistsError(str(out / (args.arm + '.json')))
    uid = uuid.uuid4().hex
    top8_rel = f'files/hx59-{uid}.hxt'
    top8_abs = f'/data/user/0/{PKG}/{top8_rel}'
    env = arm_env(args.arm, args.gate, args.silu, args.slots,
                  top8_abs if args.arm in ('reference', 'oracle') else None,
                  args.env)
    with (out / (args.arm + '.requested.json')).open('x',encoding='utf-8') as f:
        json.dump(env,f,indent=2)

    def run(cmd, data=None, timeout=90, check=True):
        cp = subprocess.run(adb + cmd, input=data,
                            stdin=subprocess.DEVNULL if data is None else None,
                            capture_output=True, timeout=timeout, check=False)
        if check and cp.returncode != 0:
            raise subprocess.CalledProcessError(cp.returncode, cmd, cp.stdout, cp.stderr)
        return cp.stdout

    def app(cmd, data=None, timeout=60):
        # v32 adb has no shell -T/-n; use plain shell and DEVNULL for reads.
        shell = ['shell', 'run-as ' + PKG + ' sh -c ' + shlex.quote(cmd)]
        return run(shell, data=data, timeout=timeout)

    def free_port():
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
        s.close()
        return port

    def retry(fn, *a, **k):
        # Never kill/restart the shared ADB server: another task may be using it.
        last = None
        for i in range(8):
            try:
                return fn(*a, **k)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as e:
                last = e
                time.sleep(0.5 * (i + 1))
        raise last

    def app_read(cmd):
        return retry(app, cmd)

    def stop():
        try:
            run(['shell', 'am', 'force-stop', PKG], check=False, timeout=30)
        except Exception:
            pass

    def wait_qwen_exit(timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            try:
                if not run(['shell', 'pidof', PKG + ':qwen'], check=False, timeout=15).strip():
                    return True
            except Exception:
                pass
            time.sleep(0.25)
        return False

    created = []
    forwards = []
    tmp_files = []
    trace_done = False
    try:
        stop()
        if not wait_qwen_exit(5.0):
            raise RuntimeError('previous :qwen did not exit')
        runtime = json.dumps({'cache_slots': 132, 'prefetch': 0, 'refresh': 0,
                              'ready': 1, 'shared_pf_dec_pool': False,
                              'prefill_dec_ram_hit': False},
                             separators=(',', ':')).encode()
        for rel, data in ((RUNTIME, runtime),
                          (ENVREL, ('\n'.join(env) + '\n').encode())):
            # No overwrite or renaming of user configuration. Install via an
            # exclusive hard link from an app-private, unique staging file.
            stage = rel + '.trial-' + uid
            cmd = (f"set -e; umask 077; set -C; cat > {stage}; "
                   f"ln {stage} {rel}; rm {stage}")
            tmp_files.append(stage)
            app(cmd, data=data)
            created.append((rel,data))
            got = app_read('cat ' + rel)
            if got.replace(b'\r\n', b'\n') != data.replace(b'\r\n', b'\n'):
                raise RuntimeError('config mismatch ' + rel)
        bridge_port = str(free_port())
        run(['forward', 'tcp:' + bridge_port, 'tcp:8790'])
        forwards.append(bridge_port)
        server_port = str(free_port())
        run(['forward', 'tcp:' + server_port, 'tcp:8080'])
        forwards.append(server_port)
        bridge = 'http://127.0.0.1:' + bridge_port
        server = 'http://127.0.0.1:' + server_port
        start_time = retry(run, ['shell', 'date', '+%s.%3N']).decode().strip()
        if not re.fullmatch(r'\d+\.\d{3}', start_time):
            raise RuntimeError('bad device clock ' + start_time)
        retry(run, ['shell', 'am', 'start', '-n', PKG + '/.MainActivity'])
        ready = False
        for _ in range(300):
            try:
                req = urllib.request.Request(bridge + '/qwen/status',
                                             headers={'X-Hexora-Token': token})
                if b'port 8080' in urllib.request.urlopen(req, timeout=3).read():
                    ready = True
                    break
            except OSError:
                pass
            time.sleep(0.5)
        if not ready:
            raise TimeoutError('qwen not ready')
        for rel,data in created:
            if app_read('cat ' + rel).replace(b'\r\n',b'\n') != data:
                raise RuntimeError('runtime drift ' + rel)
        pid = run(['shell', 'pidof', PKG + ':qwen']).decode().strip()
        if not pid.isdigit():
            raise RuntimeError('missing :qwen pid: ' + pid)
        key = app_read('cat files/backend/qwen_api.key').decode().strip().splitlines()[-1].strip()
        body = dict(prompt=PROMPTS[args.prompt], n_predict=args.n_predict,
                    temperature=0, seed=42, stream=False, return_tokens=True,
                    cache_prompt=False)
        req = urllib.request.Request(server + '/completion',
                                     data=json.dumps(body).encode(),
                                     headers={'Content-Type': 'application/json',
                                              'Authorization': 'Bearer ' + key})
        raw = urllib.request.urlopen(req, timeout=300).read()
        resp = json.loads(raw.decode('utf-8', 'replace'))
        (out / (args.arm + '.json')).write_bytes(raw)
        time.sleep(0.7)
        log = retry(run, ['shell', 'logcat', '-d', '--pid=' + pid, '-T', start_time,
                          '-v', 'threadtime'], timeout=60).decode('utf-8', 'replace')
        # Keep the raw qwen logcat; hx59 summary parses HX59B frames from it.
        (out / (args.arm + '.log')).write_text(log, encoding='utf-8')
        if args.arm in ('reference', 'oracle'):
            trace = app_read('cat ' + top8_rel).replace(b'\r\n', b'\n')
            name = 'reference.hxt' if args.arm == 'reference' else 'oracle.hxt'
            (out / name).write_bytes(trace)
            trace_done = bool(trace)
        meta = dict(arm=args.arm, prompt=args.prompt,
                    prompt_text=PROMPTS[args.prompt], gate=args.gate,
                    silu=args.silu, slots=args.slots, pid=pid,
                    tokens=resp.get('tokens', []),
                    timings=resp.get('timings', {}),
                    response_tokens_predicted=resp.get('tokens_predicted'),
                    log_bytes=len(log), top8_bytes=len(trace) if trace_done else 0)
        try:
            meta['validated'] = validate_tokens(resp, args.n_predict)
            cache = re.findall(r'HX39 (?:initial|resized) cache=(\d+)',log)
            if not cache or int(cache[-1]) != 132:
                raise ValueError(f'expected effective MoE cache 132, observed {cache}')
            meta['effective_cache_slots'] = int(cache[-1])
            if args.arm in ('reference','oracle','htp','gpu'):
                check_slots(args.slots, trace.decode().splitlines()[0] if trace_done else log, trace_done)
        except Exception as e:
            meta['validate_error'] = str(e)
        (out / (args.arm + '.meta.json')).write_text(json.dumps(meta, indent=2), encoding='utf-8')
        print(json.dumps({k: meta[k] for k in ('arm', 'prompt', 'gate', 'silu',
                                               'slots', 'timings', 'validated')
                          if k in meta}, indent=2), flush=True)
        if 'validate_error' in meta:
            raise ValueError(meta['validate_error'])
        return 0
    finally:
        stop()
        errors = []
        if not wait_qwen_exit():
            errors.append('process still running, temporary files retained')
        else:
            for rel,data in created:
                try:
                    if app_read('cat ' + rel).replace(b'\r\n',b'\n') != data:
                        raise ValueError('changed file retained')
                    app('rm ' + rel)
                except Exception as exc:
                    errors.append(f'{rel}: {exc}')
            for rel in tmp_files + ([top8_rel] if trace_done else []):
                try:
                    app('rm -f ' + rel)
                except Exception as exc:
                    errors.append(str(exc))
        for port in forwards:
            try:
                run(['forward','--remove','tcp:' + port], timeout=30)
            except Exception as exc:
                errors.append(str(exc))
        if errors:
            raise RuntimeError('cleanup failed: ' + ', '.join(errors))


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:
        print('ERROR', type(e).__name__, str(e), file=sys.stderr)
        sys.exit(1)
