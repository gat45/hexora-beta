"""Usage : python Verifier_Hexora_68.py p1_decisive_abba6_20261230.json"""
import json,re,statistics as st,sys,hashlib
from pathlib import Path
src=Path(sys.argv[1]).read_bytes()
print("SHA256",hashlib.sha256(src).hexdigest())
data=json.loads(src)['sessions']
valid={}; dup=0
for x in data:
    if not all((x.get(k) or {}).get("ok") for k in ("cold","warm")):
        print("Excluded",x["index"]);continue
    for k in ("cold","warm"):
        z=x[k]; l=z["log"]; key=(x["rep"],x["group"],k)
        assert key not in valid
        def timing(label):
            rows=[m.groups() for t in l["raw_lines"] if (m:=re.search(r'\|\s*'+label+r' =\s*([\d.]+) ms /\s*(\d+) tokens .*?([\d.]+) tokens per second',t))]
            assert len(rows)==1
            return list(map(float,rows[0]))
        p,np,_=timing("prompt eval time")
        d,nd,t=timing("eval time")
        assert np==43 and nd==64 and t==z["decode_tps_natif"] and abs(64000/d-t)<0.006
        dup+=int(l['eval_ms']==l['prompt_eval_ms'])
        valid[key]=(t,p,d,z["ttft_ms"],z["total_ms"],z["telemetry_delta"]["expert_wait_ns"]/1e6,z["freq_stats"]["gpu_temp_mc_mean"]/1000)
print("duplicated eval_ms",dup,"of",len(valid))
assert len(valid)==48
for k in ("cold","warm"):
    for g in "NVCM":
        pairs=[(valid[i,g,k],valid[i,"N",k]) for i in range(6)]
        print(k,g,"tok/s prompt_ms decode_ms TTFT_ms total_ms wait_ms gpu_C",*[round(st.mean(a[j] for a,b in pairs),3) for j in range(7)])
        if g=="N":continue
        for j in [0,1,2,4]:
            diff=[a[j]-b[j] for a,b in pairs]
            avg=st.mean(diff); half=2.570582*st.stdev(diff)/6**.5
            print("delta",j,"mean CI95",*[round(t,3) for t in (avg,avg-half,avg+half)],"pairs",*[round(t,3) for t in diff])
