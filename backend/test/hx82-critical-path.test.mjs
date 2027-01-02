import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveTextBuffer, latestRequest } from '../../frontend/critical-path.mjs';
import { chatEngineStatus } from '../src/engine-status.mjs';

test('stream: incremental text, exact final Markdown once, never raw innerHTML', () => {
  let parses = 0, bytes = 0, html = '';
  const n = { style: {}, ownerDocument: { createTextNode: () => ({data:'', appendData(s) { this.data += s; bytes += s.length; }}) },
    replaceChildren(t) { this.child = t; }, set innerHTML(v) { html = v; } };
  const b = new LiveTextBuffer(n, s => { parses++; return 'render:' + s; });
  const piece = '<&**';
  for(let i=0; i<1024; i++) { b.append(piece); assert.equal(b.flush(), true); }
  assert.equal(html, ''); assert.equal(parses, 0); assert.equal(bytes, 4096);
  assert.equal(n.child.data, piece.repeat(1024));
  assert.equal(b.flush(), false); assert.equal(b.finish(), true);
  assert.equal(html, 'render:' + piece.repeat(1024)); assert.equal(parses, 1);
  assert.equal(b.finish(), false);
});
test('latest poll: shared request, obsolete result ignored, retry possible', async () => {
  const p = latestRequest(); let resolveOld, oldSignal, calls = 0; const applied = [];
  const first = p.run('old', s => { oldSignal = s; calls++; return new Promise(r=>resolveOld=r); }, r=>applied.push(r), 500);
  assert.equal(first,p.run('old',()=>{throw Error('duplicate');},()=>{},500));
  await Promise.resolve();
  const next=p.run('new',async()=> 'new',r=>applied.push(r),500);
  assert.equal(oldSignal.aborted,true);
  await next; resolveOld('old'); await first;
  assert.deepEqual(applied,['new']); assert.equal(calls,1);
  await p.run('new',async()=> 'again',r=>applied.push(r),500);
  assert.deepEqual(applied,['new','again']);
});
test('latest poll: cancellation and deadline ignore obsolete data', async () => {
  const p=latestRequest(); let signal, applied=0;
  const task=p.run('x', s=>{ signal=s; return new Promise(r=>s.addEventListener('abort',()=>r('late'),{once:true})); },()=>applied++,10);
  await task; assert.equal(signal.aborted,true); assert.equal(applied,0);
});
test('chat status only probes selected allowlisted provider', async () => {
  const calls=[];
  const providers={qwen4:{baseUrl:'http://fixture/v1/',apiKey:'fixture-secret'},hexora:{baseUrl:'http://unused'},op15:{baseUrl:'http://unused'},custom:{baseUrl:'http://unused'}};
  const fetcher=async (url,opts)=>{calls.push(url);assert.equal(opts.headers.Authorization,'Bearer fixture-secret');return new Response(JSON.stringify({data:[{id:'m'}]}));};
  const result=await chatEngineStatus(providers,'qwen4',fetcher);
  assert.deepEqual(calls,['http://fixture/v1/models']); assert.equal(result.engines[0].ok,true);
  assert.equal(JSON.stringify(result).includes('fixture-secret'),false);
  assert.deepEqual(await chatEngineStatus(providers,'custom',fetcher),{engines:[],scope:'chat'});
  assert.deepEqual(await chatEngineStatus(providers,'__proto__',fetcher),{engines:[],scope:'chat'});
  assert.equal(calls.length,1);
});

test('HTTP chat scope reaches only selected engine and keeps endpoint authentication', async t => {
  const {createHarness}=await import('../src/server.mjs');
  const {createServer}=await import('node:http');
  const fs=await import('node:fs/promises');
  const os=await import('node:os');
  const path=await import('node:path');
  let calls=[];
  const endpoint=createServer((req,res)=>{
    calls.push(req.url);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'m'}]}));
  });
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hx82-'));
  t.after(async()=>{ await fs.rm(dir,{recursive:true,force:true}); });
  await new Promise(r=>endpoint.listen(0,'127.0.0.1',r));
  t.after(()=>endpoint.close());
  const h=createHarness({dataDir:dir,toolkit:false,token:'fixture-harness',adb:{devices:async()=>[],available:async()=>({ok:false})}});
  await h.pluginsReady;
  const base='http://127.0.0.1:'+endpoint.address().port;
  h.store.write('providers',{qwen4:{baseUrl:base+'/q'},op15:{baseUrl:base+'/o'},hexora:{baseUrl:base+'/h'}});
  await new Promise(r=>h.server.listen(0,'127.0.0.1',r));
  t.after(()=>h.server.close());
  const url='http://127.0.0.1:'+h.server.address().port+'/api/engines?scope=chat&provider=op15';
  assert.equal((await fetch(url)).status,401);
  const r=await fetch(url,{headers:{Authorization:'Bearer fixture-harness'}});
  assert.equal(r.status,200);
  assert.equal((await r.json()).engines[0].key,'op15');
  assert.deepEqual(calls,['/o/models']);
});
