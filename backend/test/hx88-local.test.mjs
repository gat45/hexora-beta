import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { complete } from '../src/providers.mjs';
import { Agent } from '../src/agent.mjs';
import { JsonStore } from '../src/store.mjs';

const provider = { baseUrl:'http://127.0.0.1:8899/v1', model:'local', stream:true, supportsTools:true };
const frame = delta => 'data: '+JSON.stringify({choices:[{delta}]})+'\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';
function run(body, onDelta=()=>{}, signal) {
  return complete(provider, [], [], onDelta, {signal,fetchImpl:async()=>new Response(body)});
}
test('visible text survives nested tags split between events and UTF-8 bytes', async()=>{
  const text = ['Été <th','ink>x<think>y</th','ink>z</think>',' ici < 2'];
  const bytes = Buffer.from(text.map(content=>frame({content})).join('')+done);
  const parts=[];
  const ret=await run(new ReadableStream({start(c){
    for(const byte of bytes)c.enqueue(Uint8Array.of(byte));
    c.close();
  }}),x=>parts.push(x));
  assert.equal(parts.join(''),'Été  ici < 2');
  assert.equal(ret.content,parts.join(''));
});
test('hidden reasoning is excluded from non-streamed local answers', async()=>{
  const r=await complete({...provider,stream:false},[],[],()=>{}, {fetchImpl:async()=>
    Response.json({choices:[{message:{content:'<think>x</think>ok'}}]})});
  assert.equal(r.content,'ok');
});
test('reject an unclosed block before accepting a tool', async()=>{
  await assert.rejects(run(frame({content:'<think>private',tool_calls:[
    {index:0,id:'1',function:{name:'tool',arguments:'{}'}}]})+done),/incomplet/i);
});
test('native tool arguments are preserved', async()=>{
  const r=await run(frame({tool_calls:[{index:0,id:'1',function:{name:'tool',arguments:'{"x":"<think>"}'}}]})+done);
  assert.equal(r.toolCalls[0].args.x,'<think>');
});
test('EOF before DONE is invalid', async()=>{
  await assert.rejects(run(frame({content:'abc'})),/DONE/);
});
test('error event followed by DONE is still an error', async()=>{
  await assert.rejects(run('data: {"error":{"message":"bad"}}\n\n'+done),/erreur/i);
});
test('oversized unterminated SSE frame is rejected',async()=>{
  await assert.rejects(run('data: '+'x'.repeat(2100000)),/volumineuse/);
});
test('abort interrupts an idle body even with an injected transport',{timeout:2000},async()=>{
  const ctl=new AbortController();
  let stopped=false;
  const body=new ReadableStream({cancel(){stopped=true;}});
  const timer=setTimeout(()=>ctl.abort(),20);
  try {await assert.rejects(run(body,()=>{},ctl.signal),{name:'AbortError'});}
  finally {clearTimeout(timer);}
  assert.ok(stopped);
});

function fixture(t, completeImpl) {
  const dir=mkdtempSync(join(tmpdir(),'hx88-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const agent=new Agent({store:new JsonStore(dir),tools:{availableForModel:async()=>[],get:()=>null},completeImpl,maxSteps:3});
  const session=agent.createSession();
  session.messages.push({role:'user',content:'Bonjour'});
  agent.ensureTask(session).deadline=Date.now()+10000;
  const events=[];
  return {agent,session,events,start:()=>agent.loop(session,e=>events.push(e),new AbortController().signal)};
}
test('a stream that exposed text cannot be replayed after ECONNRESET',async t=>{
  let calls=0;
  const f=fixture(t,async(p,m,tools,emit)=>{calls++;emit('début');throw Error('ECONNRESET');});
  await f.start();
  assert.equal(calls,1);
  assert.equal(f.events.filter(e=>e.type==='text').length,1);
});
test('blank model response never completes a task',async t=>{
  const f=fixture(t,async()=>({content:'  ',toolCalls:[]}));
  await f.start();
  assert.equal(f.session.task.status,'blocked');
  assert.ok(!f.events.some(e=>e.type==='done'));
});
test('critical decision shares generation deadline and cannot dispatch after expiration',async t=>{
  const old=process.env.HEXORA_NDGUARD;
  process.env.HEXORA_NDGUARD='on';
  t.after(()=>{if(old===undefined)delete process.env.HEXORA_NDGUARD;else process.env.HEXORA_NDGUARD=old;});
  let dispatched=false;
  const signals=[];
  const f=fixture(t,async(p,m,tools,emit,opts)=>{
    signals.push(opts.signal);
    if(signals.length===2)f.session.task.deadline=Date.now()-1;
    return {content:'',toolCalls:[{id:'id',toolId:'example',args:{}}]};
  });
  f.agent.isCriticalCall=()=>true;
  f.agent.processCalls=async()=>{dispatched=true;return {state:'paused'};};
  await f.start();
  assert.equal(signals.length,2);
  assert.equal(dispatched,false);
  assert.equal(signals[0],signals[1]);
});

test('real HTTP loopback: reject partial status and preserve split SSE', {timeout:3000}, async t=>{
  const {createServer}=await import('node:http');
  let status=206;
  const server=createServer((req,res)=>{
    req.resume();
    res.writeHead(status,{'content-type':'text/event-stream'});
    res.write(frame({content:'<thi'}));
    res.end(frame({content:'nk>x</think>bonjour'})+done);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const local={...provider,model:'qwen4',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
  await assert.rejects(complete(local,[],[]),/206/);
  status=200;
  assert.equal((await complete(local,[],[])).content,'bonjour');
});
test('high thermal pressure suppresses transport retry without suppressing the first call',async t=>{
  const {clearPlatformCache}=await import('../src/platform.mjs');
  clearPlatformCache();
  t.mock.method(globalThis,'fetch',async()=>Response.json({status:'ok',thermal_status:3}));
  t.after(clearPlatformCache);
  let count=0;
  const f=fixture(t,async(p,m,tools,emit,opts)=>{
    count++;
    assert.equal(opts.retry503,false);
    assert.equal(p.maxTokens,512);
    throw Error('HTTP 503 : retry');
  });
  await f.start();
  assert.equal(count,1);
  assert.ok(f.events.some(e=>e.type==='error' && /503/.test(e.message)));
});
test('no transport retry if the remaining budget cannot pay for backoff', async t=>{
  let count=0;
  const f=fixture(t,async()=>{count++;throw Error('HTTP 503');});
  f.session.task.deadline=Date.now()+1000;
  await f.start();
  assert.equal(count,1);
  assert.ok(!f.events.some(e=>e.type==='status' && /tentative/.test(e.message)));
});
test('cancel from a callback discards later deltas in the same chunk',async()=>{
  const ctl=new AbortController();
  const seen=[];
  await assert.rejects(run(frame({content:'a'})+frame({content:'b'})+done,
    delta=>{seen.push(delta);ctl.abort();},ctl.signal),{name:'AbortError'});
  assert.deepEqual(seen,['a']);
});
test('streamed error must not echo its raw data',async()=>{
  await assert.rejects(run('data: {private\n\n'+done),e=>!e.message.includes('private'));
});
test('no replay of 503 inside a provider managed by the agent',async()=>{
  let count=0;
  await assert.rejects(complete(provider,[],[],()=>{}, {retry503:false,
    fetchImpl:async()=>{count++;return new Response('retry',{status:503});}}),/503/);
  assert.equal(count,1);
});
test('no false success for a JSON response carrying both error and content',async()=>{
  await assert.rejects(complete({...provider,stream:false},[],[],()=>{}, {fetchImpl:async()=>
    Response.json({error:'failed',choices:[{message:{content:'ok'}}]})}),/Erreur moteur/);
});
