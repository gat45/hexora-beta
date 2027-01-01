/** Host-only witnesses. PASS means defect reproduced on the audited revision. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Agent } from '../../../backend/src/agent.mjs';
import { JsonStore } from '../../../backend/src/store.mjs';
import { complete } from '../../../backend/src/providers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hx78-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const store = new JsonStore(dir);
  return {store, agent: new Agent({store, tools:{}})};
}
const deferred = () => { let resolve; const promise = new Promise(r=>resolve=r); return {promise,resolve}; };
function ui() {
  const el = {style:{}, classList:{toggle(){},remove(){},add(){}}, setAttribute(){}};
  let timer = 0;
  const active = new Map();
  const c = vm.createContext({
    localStorage:{getItem:()=>null,setItem(){}},
    location:{hash:'',search:''},URLSearchParams,URL,TextDecoder,AbortController,
    document:{querySelector:()=>el,querySelectorAll:()=>[],hidden:false},
    setInterval(fn){const id=++timer;active.set(id,fn); return id},
    clearInterval(id){active.delete(id)},console,active
  });
  const src = fs.readFileSync(path.join(root,'frontend/app.js'),'utf8')
    .replace(/^import .*\n/m,'').replace(/\binit\(\);\s*$/,'');
  vm.runInContext(src,c);
  return {c, active, run:s=>vm.runInContext(s,c)};
}

test('A01: deleted idle sessions leave 512 permanent tombstones', t=>{
  const {agent,store}=fixture(t);
  const sessions=Object.fromEntries(Array.from({length:512},(_,i)=>['s'+i,{id:'s'+i}]));
  store.write('sessions',sessions);
  for (const id of Object.keys(sessions)) assert.equal(agent.deleteSession(id),true);
  assert.equal(Object.keys(agent.sessions()).length,0);
  assert.equal(agent._active.size,0);
  assert.equal(agent._deleted.size,512);
});

test('A02: late save overwrites newer provider setting', t=>{
  const {agent}=fixture(t);
  const s=agent.createSession();
  const late=agent.getSession(s.id);
  const different=['qwen4','hexora','op15','custom'].find(p=>p!==s.provider && agent.setModel(s.id,p));
  assert.ok(different);
  assert.equal(agent.getSession(s.id).provider,different);
  assert.equal(agent.save(late),true);
  assert.equal(agent.getSession(s.id).provider,s.provider);
});

test('A03: 24k context budget not enforced for single oversized turn', t=>{
  const {agent}=fixture(t);
  const msg={role:'user',content:'x'.repeat(100000)};
  assert.equal(agent.trimContext([msg])[0].content.length,100000);
});

test('A04: corrupt store read silently returns fallback then permits overwrite',t=>{
  const {store}=fixture(t);
  fs.writeFileSync(store.file('sessions'),'{"old":');
  assert.deepEqual(store.read('sessions',{}),{});
  store.write('sessions',{new:{id:'new'}});
  assert.deepEqual(store.read('sessions',{}),{new:{id:'new'}});
});

test('S01: SSE producer ignores write(false) for 100 subsequent events',()=>{
  const text=fs.readFileSync(path.join(root,'backend/src/server.mjs'),'utf8');
  const fn=vm.runInNewContext('('+text.slice(text.indexOf('function sseStart('),text.indexOf('function sseEnd(')).trim()+')');
  let writes=0,bytes=0;
  const emit=fn({writeHead(){},write(v){writes++;bytes+=Buffer.byteLength(v);return false;}});
  for(let i=0;i<100;i++)emit({type:'text',text:'x'.repeat(4096)});
  assert.equal(writes,100);
  assert.ok(bytes>409600);
});

test('U01: frontend leaves reader locked and uncancelled after DONE',async()=>{
  const {c,run}=ui();
  let cancelled=0;
  const stream=new ReadableStream({start(ctl){ctl.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));},cancel(){cancelled++}});
  c.fetch=async()=>({ok:true,headers:{get:()=> 'text/event-stream'},body:stream});
  await run("streamPost('/fixture',{},()=>{},undefined)");
  assert.equal(stream.locked,true);
  assert.equal(cancelled,0);
});

test('U02: frontend swallows malformed SSE JSON and reports success',async()=>{
  const {c,run}=ui();
  c.fetch=async()=>({ok:true,headers:{get:()=> 'text/event-stream'},body:new ReadableStream({start(ctl){
    ctl.enqueue(new TextEncoder().encode('data: {bad}\n\ndata: [DONE]\n\n'));ctl.close();
  }})});
  c.events=[];
  await run("streamPost('/fixture',{},v=>events.push(v),undefined)");
  assert.equal(c.events.length,0);
});

test('U03: late refresh replaces session data with old conversation',async()=>{
  const {c,run}=ui(); const old=deferred();
  c.old=old.promise;
  run("api=()=>old; renderActiveSkills=()=>{}; renderSessionMessages=()=>{}; state.sessionId='A'");
  const pending=run("refreshSession()");
  run("state.sessionId='B'; state.session={id:'B'}");
  old.resolve({id:'A'});
  await pending;
  assert.equal(run("state.sessionId"),'B');
  assert.equal(run("state.session.id"),'A');
});

test('U04: model polling is restarted after leaving engines view',async()=>{
  const {c,run,active}=ui(); const late=deferred();c.late=late.promise;
  run("api=()=>late; applyModelState=()=>{}; state.view='engines'");
  const p=run("loadModelsView()");
  run("state.view='chat'; stopModelPolling()");
  late.resolve({job:{status:'downloading'}});
  await p;
  assert.equal(run("state.view"),'chat');
  assert.equal(active.size,1);
});

test('U05: polling ticks overlap requests while first remains unresolved',async()=>{
  const {c,run,active}=ui();
  let calls=0;
  c.pending=()=>{calls++;return new Promise(()=>{})};
  run("api=pending; state.view='engines'; modelState.job={status:'downloading'}; applyModelPolling()");
  const tick=[...active.values()][0];
  tick();tick();tick();
  assert.equal(calls,3);
  run("stopModelPolling()");
});

test('P01: provider extraBody bypasses strict 128 max_tokens cap',async()=>{
  let captured;
  const provider={baseUrl:'http://fixture.invalid',model:'fixture',strictQ40:true,maxTokens:128,temperature:.7,
    extraBody:{max_tokens:99999},stream:false,supportsTools:false};
  await complete(provider,[{role:'user',content:'x'}],[],()=>{}, {fetchImpl:async(_url,init)=>{
    captured=JSON.parse(init.body);
    return new Response(JSON.stringify({choices:[{message:{content:'ok'},finish_reason:'stop'}]}),{status:200});
  }});
  assert.equal(captured.max_tokens,99999);
});

test('U06: 100 fragments reprocess 505000 characters for 10000 characters of output',()=>{
  const {run}=ui();
  run("let cost=0; const fakeLive={text:'',bubbleEl:{style:{}},textEl:{}}; ensureLive=()=>fakeLive; scrollBottom=()=>{}; mdToHtml=x=>{cost+=x.length;return x};");
  run("for(let i=0;i<100;i++)handleEvent({type:'text',text:'x'.repeat(100)})");
  assert.equal(run("fakeLive.text.length"),10000);
  assert.equal(run("cost"),505000);
});

test('A05: saving small session rewrites unrelated large history',t=>{
  const {agent,store}=fixture(t);
  const a=agent.createSession(),b=agent.createSession();
  a.messages=[{role:'user',content:'x'.repeat(1000000)}];agent.save(a);
  const before=fs.statSync(store.file('sessions')).size;
  const orig=store.write.bind(store);let serialized=0;
  store.write=(key,value)=>{serialized=Buffer.byteLength(JSON.stringify(value,null,2));orig(key,value)};
  b.title='small change';
  agent.save(b);
  assert.ok(serialized>=1000000);
  assert.ok(before>=1000000);
});
