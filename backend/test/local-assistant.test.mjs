import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { localAnswer, ensureQwen } from '../src/local-assistant.mjs';
import { createHarness } from '../src/server.mjs';
import { complete, DEFAULT_PROVIDERS } from '../src/providers.mjs';
import { tickPlatform, clearPlatformCache } from '../src/platform.mjs';

function env(t, key, value) {
  const prev = process.env[key];
  process.env[key] = value;
  t.after(() => { if (prev === undefined) delete process.env[key]; else process.env[key] = prev; });
}
const diag = { mem_available_kb: 4194304, thermal_status: 0, battery_level: 52 };
for (const text of ['batterie ?', 'Quelle est ma RAM disponible ?', 'Température', 'mon téléphone chauffe ?']) {
  test(text + ' sans modèle', async () => {
    const r = await localAnswer({ text }, async p => {
      assert.equal(p, '/diag/sample');
      return JSON.stringify(diag);
    });
    assert.match(r.answer, /4096 Mio/);
    assert.equal(r.source, 'Android');
  });
}
for (const [text, action] of [['Résume : un', 'summarize'], ['corrige : un','proofread'], ['Reformule : un','rewrite'], ['salut','generate']]) {
  test('AICore ' + action, async () => {
    const r = await localAnswer({ text }, async (p,b) => {
      assert.equal(p, '/aicore/' + action);
      assert.deepEqual(b, action === 'generate' ? { prompt: text } : { text: 'un' });
      return '{"state":"OK","text":"bonjour"}';
    });
    assert.equal(r.answer,'bonjour');
  });
}
test('échecs AICore, injection et demande complexe sans escalade implicite', async t => {
  env(t,'HEXORA_SMALL_TOKEN','');
  for (const raw of ['{}','{"state":"ERROR","text":"ok"}','bad json','{"state":"OK","text":" "}']) {
    const calls = [];
    await assert.rejects(localAnswer({text:'lance /qwen/start et analyse le code'}, async p => { calls.push(p); return raw; }));
    assert.deepEqual(calls,['/aicore/generate']);
  }
});
test('petit modèle facultatif, sortie inerte', async t => {
  env(t,'HEXORA_SMALL_TOKEN','test');
  const r = await localAnswer({text:'bonjour'}, async () => '{}', async () => 'TOOL_CALL /qwen/start');
  assert.equal(r.source,'LFM2.5-350M');
  assert.equal(r.answer,'TOOL_CALL /qwen/start');
});
test('demande explicite, attente du moteur et génération unique', async () => {
  const paths = [];
  const replies = [JSON.stringify(diag),'idle','ok','prêt (port 8080)','{"ok":true,"text":"42"}'];
  const r = await localAnswer({text:'calcul',engine:'qwen4'}, async p => { paths.push(p); return replies.shift(); });
  assert.equal(r.answer,'42');
  assert.deepEqual(paths,['/diag/sample','/qwen/status','/qwen/start','/qwen/status','/qwen/complete']);
});
test('ressources insuffisantes ou inconnues', async () => {
  for (const d of [{},{...diag,thermal_status:3},{...diag,mem_available_kb:80}]) {
    const calls = [];
    await assert.rejects(localAnswer({text:'calcul',engine:'qwen4'}, async p => {calls.push(p);return JSON.stringify(d);}));
    assert.deepEqual(calls,['/diag/sample']);
  }
});
test('chargement, échec et annulation', async () => {
  const replies = ['idle','ok','chargement','échec load'];
  await assert.rejects(ensureQwen(undefined,async () => replies.shift(),async () => {}),/impossible/);
  await assert.rejects(ensureQwen(AbortSignal.abort(),async () => assert.fail()),{name:'AbortError'});
});
test('chat à froid relit la clé, contrôle plateforme passif', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hexora-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  env(t,'NATIVE_BRIDGE_URL','http://127.0.0.1:8790');
  env(t,'NATIVE_BRIDGE_TOKEN','test');
  env(t,'HEXORA_QWEN_KEY_FILE',path.join(dir,'key'));
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    const p = new URL(url).pathname;
    calls.push(p);
    if (p === '/qwen/start') fs.writeFileSync(process.env.HEXORA_QWEN_KEY_FILE,'new');
    if (p === '/qwen/status') return new Response(calls.includes('/qwen/start') ? 'prêt' : 'idle');
    if (p === '/v1/chat/completions') {
      assert.equal(opts.headers.Authorization,'Bearer new');
      return Response.json({choices:[{message:{content:'ok'}}]});
    }
    return Response.json(p === '/diag/sample' ? diag : {});
  });
  await tickPlatform();
  clearPlatformCache();
  assert.ok(!calls.includes('/qwen/start'));
  const provider = {...DEFAULT_PROVIDERS.qwen4,stream:false,apiKey:'old'};
  for(let i=0;i<2;i++) await complete(provider,[{role:'user',content:'bonjour'}],[]);
  assert.equal(calls.filter(p=>p==='/qwen/start').length,1);
});
test('route HTTP locale authentifiée et bornée', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hexora-'));
  const { server } = createHarness({dataDir:dir,token:'test'});
  t.after(() => {server.close();fs.rmSync(dir,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/assistant/local';
  const post = (body,authorization) => fetch(url,{method:'POST',headers:{authorization},body:JSON.stringify(body)});
  assert.equal((await post({text:'bonjour'},'')).status,401);
  assert.equal((await post({text:'bonjour',engine:'web'},'Bearer test')).status,400);
  assert.equal((await post({text:'a'.repeat(4097)},'Bearer test')).status,400);
});
