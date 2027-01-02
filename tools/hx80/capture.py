"""HX80 read-only device diagnostics; no engine start/stop, no config writes.
Trace files are created at unique device paths; removal requires matching SHA-256.
Run on the PC with explicit --serial, --package and --output.
"""
import argparse, datetime, hashlib, json, pathlib, re, subprocess, time, uuid

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--adb',default='adb');p.add_argument('--serial',required=True)
    p.add_argument('--package',default='com.hexora.harness')
    p.add_argument('--output',type=pathlib.Path,required=True)
    p.add_argument('--mode',choices=['discover','perfetto','simpleperf'],default='discover')
    p.add_argument('--pid',type=int,help='Exact PID selected from discovery (Simpleperf only)')
    p.add_argument('--seconds',type=int,default=30)
    p.add_argument('--build',required=True,help='Declared APK/build identity, independently verify hashes')
    args=p.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9._:-]+',args.serial) or not re.fullmatch(r'[A-Za-z0-9_.]+',args.package):p.error('invalid identity')
    if not 5<=args.seconds<=120:p.error('seconds must be 5..120')
    if args.mode=='simpleperf' and (not args.pid or args.pid<=0):p.error('explicit --pid required')
    prefix=[args.adb,'-s',args.serial]
    args.output.mkdir(parents=True,exist_ok=False)
    m={'schema':1,'created_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'status':'OPEN','mode':args.mode,'build_declared':args.build,'package':args.package,'seconds':args.seconds,'commands':[],'files':{},'warnings':[]}
    def call(name, *cmd, stdin=None, timeout=30, required=False, stdout_file=True):
        entry={'name':name,'args':list(cmd),'start_ns':time.time_ns()}
        try:
            r=subprocess.run(prefix+list(cmd),input=stdin,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout,check=False)
            entry.update(rc=r.returncode,output_bytes=len(r.stdout))
            if stdout_file:(args.output/(name+'.txt')).write_bytes(r.stdout)
            if r.stderr:(args.output/(name+'.stderr.txt')).write_bytes(r.stderr)
            if required and r.returncode:raise RuntimeError(name+' failed')
            return r.stdout.decode('utf-8','replace')
        except Exception as e:
            entry['error']=str(e);m['warnings'].append(name+': '+str(e))
            if required:raise
            return ''
        finally:
            entry['end_ns']=time.time_ns();m['commands'].append(entry)
    def snap(suffix):
        for name,cmd in {'ram':['cat','/proc/meminfo'],'psi':['cat','/proc/pressure/memory'],'process':['ps','-A','-o','PID,NAME'],'meminfo':['dumpsys','meminfo',args.package],'thermal':['dumpsys','thermalservice'],'diskstats':['cat','/proc/diskstats'],'dmabuf':['dmabuf_dump'],'gpu_freq':['cat','/sys/class/kgsl/kgsl-3d0/gpuclk']}.items():
            call(name+'_'+suffix,'shell',*cmd)
    def pull(remote,local):
        call('pull','pull',remote,str(local),timeout=120,required=True)
        if not local.is_file() or local.stat().st_size==0:raise RuntimeError('missing or empty trace; device file retained')
        remote_sha=call('device_sha256','shell','sha256sum',remote).split()
        with local.open('rb') as stream: local_sha=hashlib.file_digest(stream,'sha256').hexdigest()
        if remote_sha and remote_sha[0]==local_sha:
            call('remove_owned_trace','shell','rm','--',remote,required=True)
        else:
            m['warnings'].append('Device hash missing or different; trace retained on device')
    try:
        model=call('model','shell','getprop','ro.product.model',required=True).strip()
        if model!='CPH2747':raise RuntimeError('wrong device: '+model)
        call('soc','shell','getprop','ro.soc.model',required=True)
        call('android','shell','getprop','ro.build.version.release')
        call('package_paths','shell','pm','path',args.package,required=True)
        call('perfetto_sources','shell','perfetto','--query',timeout=15)
        call('simpleperf_help','shell','simpleperf','record','--help',timeout=15)
        call('atrace_categories','shell','atrace','--list_categories')
        snap('before')
        suffix=uuid.uuid4().hex
        if args.mode=='perfetto':
            config=(pathlib.Path(__file__).with_name('perfetto.pbtxt')).read_text().replace('DURATION_MS',str(args.seconds*1000)).replace('PACKAGE_NAME',args.package)
            (args.output/'effective_perfetto.pbtxt').write_text(config)
            remote='/data/misc/perfetto-traces/hx80-'+suffix+'.perfetto-trace'
            m['device_trace_path']=remote
            call('record','shell','perfetto','--txt','-c','-','-o',remote,stdin=config.encode(),timeout=args.seconds+60,required=True)
            pull(remote,args.output/'profile.perfetto-trace')
        elif args.mode=='simpleperf':
            processes=call('selected_pid','shell','ps','-A','-o','PID,NAME',required=True)
            def validate_pid(text):
                return any(re.fullmatch(r'\s*'+str(args.pid)+r'\s+'+re.escape(args.package)+r'(?::[A-Za-z0-9_.]+)?\s*',line) for line in text.splitlines())
            if not validate_pid(processes):raise RuntimeError('PID not owned by selected package')
            remote='/data/local/tmp/hx80-'+suffix+'.data'
            m['device_trace_path']=remote
            call('record','shell','simpleperf','record','-p',str(args.pid),'-e','task-clock:u','-f','99','-g','--duration',str(args.seconds),'-o',remote,timeout=args.seconds+60,required=True)
            if not validate_pid(call('selected_pid_after','shell','ps','-A','-o','PID,NAME',required=True)):
                m['warnings'].append('PID lost or changed; trace not comparable')
            pull(remote,args.output/'perf.data')
        snap('after')
        m['status']='COLLECTED_REQUIRES_REVIEW' if args.mode!='discover' else 'DISCOVERY_ONLY'
    finally:
        for f in args.output.iterdir():
            if f.is_file():
                with f.open('rb') as stream:m['files'][f.name]={'bytes':f.stat().st_size,'sha256':hashlib.file_digest(stream,'sha256').hexdigest()}
        (args.output/'manifest.json').write_text(json.dumps(m,indent=2,ensure_ascii=False))
if __name__=='__main__':main()
