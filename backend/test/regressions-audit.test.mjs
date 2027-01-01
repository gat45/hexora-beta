import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHarness } from '../src/server.mjs';
import { complete, parsePromptToolCalls } from '../src/providers.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-audit-'));
const fakeAdb = () => ({ available: async () => ({ ok: false, reason: 'test' }), devices: async () => [], shell: async () => '', rootShell: async () => '', userShell: async () => '' });
const mk = (o = {}) => createHarness({ dataDir: tmp(), toolkit: false, bridge: false, adb: fakeAdb(), token: '', ...o });
const reply = (content) => ({ content, toolCalls: [] });

test('sessions : un seul tour a la fois par session, suppression annule et ne ressuscite pas', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = mk({ completeImpl: async () => { calls++; await gate; return reply('ok'); } });
  const { id } = h.agent.createSession();
  const ev1 = [];
  const ev2 = [];
  const first = h.agent.runMessage(id, 'premier', (e) => ev1.push(e));
  while (!calls) await new Promise((r) => setImmediate(r));
  const second = h.agent.runMessage(id, 'second', (e) => ev2.push(e));
  await second;
  assert.equal(calls, 1, 'le second message concurrent ne lance pas de seconde inference');
  assert.ok(ev2.some((e) => e.type === 'error'));
  assert.equal(h.agent.deleteSession(id), true);
  release();
  await first;
  assert.equal(h.store.read('sessions', {})[id], undefined, 'la session supprimee ne reapparait pas');
  assert.equal(h.agent.getSession(id), null);
});

test('sessions : deux sessions distinctes progressent en parallele', async () => {
  let calls = 0;
  let releaseAll;
  const gate = new Promise((r) => { releaseAll = r; });
  const h = mk({
    completeImpl: async () => {
      calls++;
      if (calls === 2) releaseAll();
      await Promise.race([gate, new Promise((r) => setTimeout(r, 1500))]);
      return reply('ok');
    },
  });
  const a = h.agent.createSession();
  const b = h.agent.createSession();
  await Promise.all([
    h.agent.runMessage(a.id, 'a', () => {}),
    h.agent.runMessage(b.id, 'b', () => {}),
  ]);
  assert.equal(calls, 2, 'les deux sessions ont bien atteint le modele sans se bloquer');
});

test('sessions : supprimer pendant un tour bloque les ecritures tardives', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let started = false;
  const h = mk({
    completeImpl: async () => { started = true; await gate; return { content: '', toolCalls: [{ id: 'c1', toolId: 'sonde_lente', args: {} }] }; },
  });
  let executed = 0;
  h.tools.register({ id: 'sonde_lente', description: 'd', kind: 'diagnostic', actionClass: 'read', params: {}, execute: async () => { executed++; return 'ok'; } });
  const { id } = h.agent.createSession();
  const running = h.agent.runMessage(id, 'test', () => {});
  while (!started) await new Promise((r) => setImmediate(r));
  h.agent.deleteSession(id);
  release();
  await running;
  assert.equal(executed, 0, 'aucun outil ne doit s executer apres suppression');
  assert.equal(h.store.read('sessions', {})[id], undefined);
});

test('NDGuard : action critique executee seulement si deux decisions concordent', async () => {
  const prev = process.env.HEXORA_NDGUARD;
  process.env.HEXORA_NDGUARD = 'critical';
  try {
    let executed = 0;
    let step = 0;
    const h = mk({
      completeImpl: async () => {
        step++;
        if (step <= 2) return { content: '', toolCalls: [{ id: `c${step}`, toolId: 'action_critique', args: { cible: 'a' } }] };
        return reply('action confirmee');
      },
    });
    h.tools.register({ id: 'action_critique', description: 'd', kind: 'device-action', actionClass: 'act_consequential', confirm: false, params: {}, execute: async () => { executed++; return 'fait'; } });
    const s = h.agent.createSession();
    await h.agent.runMessage(s.id, 'fais', () => {});
    assert.equal(step, 3, 'deux inferences pour la decision critique + reponse finale');
    assert.equal(executed, 1);
    const saved = h.agent.getSession(s.id);
    assert.equal(saved.task.status, 'completed');
    const traces = saved.task.trace.filter((t) => t.type === 'ndguard');
    assert.equal(traces.length, 1);
    assert.equal(traces[0].agree, true);
  } finally {
    if (prev === undefined) delete process.env.HEXORA_NDGUARD; else process.env.HEXORA_NDGUARD = prev;
  }
});

test('NDGuard : deux decisions divergentes bloquent l action critique', async () => {
  const prev = process.env.HEXORA_NDGUARD;
  process.env.HEXORA_NDGUARD = 'critical';
  try {
    let executed = 0;
    let step = 0;
    const h = mk({
      completeImpl: async () => {
        step++;
        const cible = step % 2 === 1 ? 'a' : 'b';
        return { content: '', toolCalls: [{ id: `c${step}`, toolId: 'action_critique', args: { cible } }] };
      },
    });
    h.tools.register({ id: 'action_critique', description: 'd', kind: 'device-action', actionClass: 'act_consequential', confirm: false, params: {}, execute: async () => { executed++; return 'fait'; } });
    const s = h.agent.createSession();
    const ev = [];
    await h.agent.runMessage(s.id, 'fais', (e) => ev.push(e));
    assert.equal(executed, 0, 'aucune execution si les decisions divergent');
    assert.ok(ev.some((e) => e.type === 'status' && /NDGuard/.test(e.message || '')));
    assert.ok(ev.some((e) => e.type === 'error' && /NDGuard/.test(e.message || '')));
    const saved = h.agent.getSession(s.id);
    assert.equal(saved.task.status, 'blocked');
    assert.equal(saved.task.trace.filter((t) => t.type === 'ndguard' && t.agree === false).length, 2);
  } finally {
    if (prev === undefined) delete process.env.HEXORA_NDGUARD; else process.env.HEXORA_NDGUARD = prev;
  }
});

test('parseur prompt : variantes TOOL_CALL nom() et <function=nom(arg="val")>', () => {
  const a = parsePromptToolCalls('TOOL_CALL android_ui()');
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].toolId, 'android_ui');
  assert.deepEqual(a.calls[0].args, {});
  const b = parsePromptToolCalls('<function=android_key(key*:="home")');
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].toolId, 'android_key');
  assert.deepEqual(b.calls[0].args, { key: 'home' });
  const c = parsePromptToolCalls('TOOL_CALL android_tap_ref {"ref":"n34"}');
  assert.equal(c.calls[0].toolId, 'android_tap_ref');
  assert.deepEqual(c.calls[0].args, { ref: 'n34' });
});

test('agent : demande d action sans outil -> relance unique, puis outil reel', async () => {
  let step = 0;
  let executed = 0;
  const h = mk({
    completeImpl: async () => {
      step++;
      if (step === 1) return reply('Je suis déjà sur l\'écran d\'accueil.');
      if (step === 2) return { content: '', toolCalls: [{ id: 'h1', toolId: 'appareil_home', args: {} }] };
      return reply('Fait.');
    },
  });
  h.tools.register({ id: 'appareil_home', description: 'd', kind: 'device-action', actionClass: 'act_reversible', confirm: false, params: {}, execute: async () => { executed++; return 'home ok'; } });
  const s = h.agent.createSession();
  const ev = [];
  await h.agent.runMessage(s.id, "Reviens sur l'écran d'accueil Android", (e) => ev.push(e));
  assert.equal(step, 3, 'réponse sans outil -> relance -> outil -> réponse finale');
  assert.equal(executed, 1);
  const saved = h.agent.getSession(s.id);
  assert.equal(saved.task.trace.filter((t) => t.type === 'action_retry').length, 1);
  assert.equal(saved.messages.at(-1).content, 'Fait.');
});

test('agent : conversation sans demande d action ne relance pas', async () => {
  let step = 0;
  const h = mk({ completeImpl: async () => { step++; return reply('Salut !'); } });
  const s = h.agent.createSession();
  await h.agent.runMessage(s.id, 'Bonjour', () => {});
  assert.equal(step, 1);
  assert.equal(h.agent.getSession(s.id).messages.at(-1).content, 'Salut !');
});

test('arguments incomplets : reponse non streamee marquee invalide, jamais executee', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'sonde_args', arguments: '{"text":' } }] } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const provider = { baseUrl: 'http://fake', model: 'm', apiKey: '', supportsTools: true, stream: false, temperature: 0.6, maxTokens: 128 };
  const out = await complete(provider, [{ role: 'user', content: 'x' }], [{ name: 'sonde_args' }], () => {}, { fetchImpl });
  assert.equal(out.toolCalls.length, 1);
  assert.ok(out.toolCalls[0].argsError, 'argsError attendu');
  assert.match(out.toolCalls[0].argsError, /JSON invalide/);
});

test('arguments incomplets : fragment SSE incomplet marque invalide, objet vide valide', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"sonde_args","arguments":"{\\"text\\":"}}]}}]}',
    '',
    'data: [DONE]',
    '',
  ].join('\n');
  const streamFetch = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const provider = { baseUrl: 'http://fake', model: 'm', apiKey: '', supportsTools: true, stream: true, temperature: 0.6, maxTokens: 128 };
  const out = await complete(provider, [{ role: 'user', content: 'x' }], [{ name: 'sonde_args' }], () => {}, { fetchImpl: streamFetch });
  assert.equal(out.toolCalls.length, 1);
  assert.ok(out.toolCalls[0].argsError);

  const okFetch = async () => new Response(JSON.stringify({
    choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'sonde_args', arguments: '{}' } }] } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const ok = await complete({ ...provider, stream: false }, [{ role: 'user', content: 'x' }], [{ name: 'sonde_args' }], () => {}, { fetchImpl: okFetch });
  assert.equal(ok.toolCalls.length, 1);
  assert.equal(ok.toolCalls[0].argsError, undefined);
  assert.deepEqual(ok.toolCalls[0].args, {});
});

test('agent : arguments invalides bloquent l execution, corrigent au tour suivant ou echouent proprement', async () => {
  // 1) invalide puis valide : aucune execution sur l appel invalide, une seule ensuite.
  let executed = 0;
  let step = 0;
  const seen = [];
  const h1 = mk({
    completeImpl: async (provider, messages) => {
      step++;
      seen.push(messages);
      if (step === 1) return { content: '', toolCalls: [{ id: 'bad', toolId: 'sonde_args', args: {}, argsError: 'JSON invalide' }] };
      if (step === 2) return { content: '', toolCalls: [{ id: 'ok', toolId: 'sonde_args', args: { text: 'x' } }] };
      return reply('fini');
    },
  });
  h1.tools.register({ id: 'sonde_args', description: 'd', kind: 'diagnostic', actionClass: 'read', params: {}, execute: async () => { executed++; return 'ok'; } });
  const s1 = h1.agent.createSession();
  const ev1 = [];
  await h1.agent.runMessage(s1.id, 'fais', (e) => ev1.push(e));
  assert.equal(executed, 1, 'une seule execution, jamais pour l appel invalide');
  assert.equal(step, 3);
  assert.ok(seen[1].some((m) => m.role === 'system' && /JSON invalides/.test(m.content || '')), 'note de correction transmise au modele');
  const s1saved = h1.agent.getSession(s1.id);
  const badTool = s1saved.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'bad');
  assert.ok(badTool && /Arguments illisibles/.test(badTool.content), 'resultat outil erreur pour l appel illisible');

  // 2) deux appels invalides de suite : tache bloquee, aucune execution.
  let exec2 = 0;
  const h2 = mk({
    completeImpl: async () => ({ content: '', toolCalls: [{ id: 'bad', toolId: 'sonde_bad', args: {}, argsError: 'JSON invalide' }] }),
  });
  h2.tools.register({ id: 'sonde_bad', description: 'd', kind: 'diagnostic', actionClass: 'read', params: {}, execute: async () => { exec2++; return 'x'; } });
  const s2 = h2.agent.createSession();
  const ev2 = [];
  await h2.agent.runMessage(s2.id, 'fais', (e) => ev2.push(e));
  assert.equal(exec2, 0);
  assert.ok(ev2.some((e) => e.type === 'error' && /invalides/.test(e.message)));
  assert.equal(h2.agent.getSession(s2.id).task.status, 'blocked');
});
