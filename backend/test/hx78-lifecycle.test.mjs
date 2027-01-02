/** HX78 regression tests: PASS means corrected host behavior. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Agent } from '../src/agent.mjs';
import { JsonStore } from '../src/store.mjs';
import { complete } from '../src/providers.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hx78-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const store = new JsonStore(dir);
  return {store, agent: new Agent({store, tools:{}})};
}
const deferred = () => { let resolve; const promise = new Promise(r=>resolve=r); return {promise,resolve}; };
function ui() {
  const el = {style:{}, classList:{toggle(){},remove(){},add(){}}, setAttribute(){}};
  let timer = 0; const frames = new Map();
  const active = new Map();
  const c = vm.createContext({
    localStorage:{getItem:()=>null,setItem(){}},
    location:{hash:'',search:''},URLSearchParams,URL,TextDecoder,AbortController,AbortSignal,
    document:{querySelector:()=>el,querySelectorAll:()=>[],hidden:false},
    setInterval(fn){const id=++timer;active.set(id,fn); return id},
    clearInterval(id){active.delete(id)},requestAnimationFrame(fn){const id=++timer;frames.set(id,fn);return id},cancelAnimationFrame(id){frames.delete(id)},console,active
  });
  const src = fs.readFileSync(path.join(root,'frontend/app.js'),'utf8')
    .replace(/^import .*\r?\n/gm,'').replace(/\binit\(\);\s*$/,'');
  vm.runInContext(src,c);
  return {c, active, frames, run:s=>vm.runInContext(s,c)};
}

test('A01: deleted idle sessions release tombstones and cannot resurrect', t=>{
  const {agent,store}=fixture(t);
  const sessions=Object.fromEntries(Array.from({length:512},(_,i)=>['s'+i,{id:'s'+i}]));
  store.write('sessions',sessions);
  for (const id of Object.keys(sessions)) assert.equal(agent.deleteSession(id),true);
  assert.equal(Object.keys(agent.sessions()).length,0);
  assert.equal(agent._active.size,0);
  assert.equal(agent._deleted.size,0);
  assert.equal(agent.save({id:"s0"}),false);
});

test('A02: late save cannot overwrite newer provider setting', t=>{
  const {agent}=fixture(t);
  const s=agent.createSession();
  const late=agent.getSession(s.id);
  const different=['qwen4','hexora','op15','custom'].find(p=>p!==s.provider && agent.setModel(s.id,p));
  assert.ok(different);
  assert.equal(agent.getSession(s.id).provider,different);
  assert.equal(agent.save(late),false);
  assert.equal(agent.getSession(s.id).provider,different);
});

test('A03: 24k context budget rejects single oversized turn', t=>{
  const {agent}=fixture(t);
  const msg={role:'user',content:'x'.repeat(100000)};
  assert.throws(()=>agent.trimContext([msg]),/budget/);
});

test('A04: corrupt store refuses fallback and overwrite',t=>{
  const {store}=fixture(t);
  fs.writeFileSync(store.file('sessions'),'{"old":');
  assert.throws(()=>store.read('sessions',{}),/Stockage illisible/);
  assert.throws(()=>store.write('sessions',{new:{id:'new'}}),/Stockage illisible/);
  assert.equal(fs.readFileSync(store.file('sessions'),'utf8'),'{"old":');
});

test('S01: SSE producer bounds simulated slow consumer queue',()=>{
  const text=fs.readFileSync(path.join(root,'backend/src/server.mjs'),'utf8');
  const fn=vm.runInNewContext('('+text.slice(text.indexOf('function sseStart('),text.indexOf('function sseEnd(')).trim()+')',{Buffer});
  let writes=0,bytes=0;
  const res={writableLength:0,writeHead(){},write(v){writes++;bytes+=Buffer.byteLength(v);this.writableLength=bytes;return false;},destroy(){this.destroyed=true}};
  const emit=fn(res);
  for(let i=0;i<100;i++)emit({type:'text',text:'x'.repeat(4096)});
  assert.equal(res.destroyed,true);
  assert.ok(writes<100 && bytes<=256*1024);
});

test('U01: frontend releases reader after DONE',async()=>{
  const {c,run}=ui();
  let cancelled=0;
  const stream=new ReadableStream({start(ctl){ctl.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));},cancel(){cancelled++}});
  c.fetch=async()=>({ok:true,headers:{get:()=> 'text/event-stream'},body:stream});
  await run("streamPost('/fixture',{},()=>{},undefined)");
  assert.equal(stream.locked,false);
  assert.equal(cancelled,1);
});

test('U02: frontend rejects malformed SSE JSON',async()=>{
  const {c,run}=ui();
  c.fetch=async()=>({ok:true,headers:{get:()=> 'text/event-stream'},body:new ReadableStream({start(ctl){
    ctl.enqueue(new TextEncoder().encode('data: {bad}\n\ndata: [DONE]\n\n'));ctl.close();
  }})});
  c.events=[];
  await assert.rejects(run("streamPost('/fixture',{},v=>events.push(v),undefined)"),/JSON invalide/);
  assert.equal(c.events.length,0);
});

test('U03: late refresh cannot replace newer conversation',async()=>{
  const {c,run}=ui(); const old=deferred();
  c.old=old.promise;
  run("api=()=>old; renderActiveSkills=()=>{}; renderSessionMessages=()=>{}; state.sessionId='A'");
  const pending=run("refreshSession()");
  run("state.sessionId='B'; state.session={id:'B'}");
  old.resolve({id:'A'});
  await pending;
  assert.equal(run("state.sessionId"),'B');
  assert.equal(run("state.session.id"),'B');
});

test('U04: model polling remains stopped after leaving engines view',async()=>{
  const {c,run,active}=ui(); const late=deferred();c.late=late.promise;
  run("api=()=>late; applyModelState=()=>{}; state.view='engines'");
  const p=run("loadModelsView()");
  run("state.view='chat'; stopModelPolling()");
  late.resolve({job:{status:'downloading'}});
  await p;
  assert.equal(run("state.view"),'chat');
  assert.equal(active.size,0);
});

test('U05: polling ticks are single-flight',async()=>{
  const {c,run,active}=ui();
  let calls=0;
  c.pending=()=>{calls++;return new Promise(()=>{})};
  run("api=pending; state.view='engines'; modelState.job={status:'downloading'}; applyModelPolling()");
  const tick=[...active.values()][0];
  tick();tick();tick();
  assert.equal(calls,1);
  run("stopModelPolling()");
});

test('P01: provider rejects extraBody before strict request',async()=>{
  let captured;
  const provider={baseUrl:'http://fixture.invalid',model:'fixture',strictQ40:true,maxTokens:128,temperature:.7,
    extraBody:{max_tokens:99999},stream:false,supportsTools:false};
  await assert.rejects(complete(provider,[{role:'user',content:'x'}],[],()=>{}, {fetchImpl:async(_url,init)=>{
    captured=JSON.parse(init.body);
    return new Response(JSON.stringify({choices:[{message:{content:'ok'},finish_reason:'stop'}]}),{status:200});
  }}),/extraBody interdit/);
  assert.equal(captured,undefined);
});

test('U06: 100 fragments are coalesced into one frame',()=>{
  const {run,frames}=ui();
  run("let cost=0; const fakeLive={text:'',bubbleEl:{style:{}},textEl:{}}; ensureLive=()=>{live=fakeLive;return fakeLive}; scrollBottom=()=>{}; mdToHtml=x=>{cost+=x.length;return x};");
  run("for(let i=0;i<100;i++)handleEvent({type:'text',text:'x'.repeat(100)})");
  assert.equal(run("fakeLive.text.length"),10000);
  assert.equal(frames.size,1);
  run("flushLiveText()");
  assert.equal(run("cost"),10000);
});



test('A05: small session change writes only a compact journal delta', t=>{
  const {agent,store}=fixture(t);
  const messages=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'h'.repeat(25000)}));
  store.write('sessions',{big:{id:'big',provider:'qwen4',messages,_revision:0}});
  const before=fs.statSync(store.file('sessions')).size;
  assert.ok(before>1000000);
  const s=agent.getSession('big');
  s.title='renamed';
  assert.equal(agent.save(s),true);
  const journal=store.journalFile('sessions');
  const written=fs.existsSync(journal)?fs.statSync(journal).size:0;
  assert.ok(written>0 && written<16384,`journal=${written}`);
  assert.equal(fs.statSync(store.file('sessions')).size,before);
  const saved=store.read('sessions',{})['big'];
  assert.equal(saved.title,'renamed');
  assert.equal(saved.messages.length,40);
  assert.equal(agent.deleteSession('big'),true);
  assert.equal(store.read('sessions',{})['big'],undefined);
});

test('A03: token budget accounts Unicode, tool calls and images', t=>{
  const {agent}=fixture(t);
  assert.throws(()=>agent.trimContext([{role:'user',content:'\u6f22'.repeat(10000)}]),/budget/);
  const tool={role:'assistant',content:'',tool_calls:Array.from({length:20},()=>({function:{name:'x',arguments:'a'.repeat(5000)}}))};
  assert.throws(()=>agent.trimContext([tool]),/budget/);
  const img={role:'user',content:Array.from({length:30},()=>({type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}))};
  assert.throws(()=>agent.trimContext([img]),/budget/);
  const ok=agent.trimContext([{role:'user',content:'bonjour'}]);
  assert.equal(ok.length,1);
});

test('HX88: frontend accepts CRLF split between chunks',async()=>{
  const {c,run}=ui();
  c.events=[];
  c.fetch=async()=>new Response(new ReadableStream({start(ctl){
    for(const s of ['data: {"type":"text","text":"ok"}\r','\n\r','\ndata: [DONE]\r\n\r','\n']){
      ctl.enqueue(new TextEncoder().encode(s));
    }
    ctl.close();
  }}),{headers:{'content-type':'text/event-stream'}});
  await run("streamPost('/fixture',{},v=>events.push(v),undefined)");
  assert.equal(c.events[0].text,'ok');
});
