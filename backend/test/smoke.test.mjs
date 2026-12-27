import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';
import { complete, parsePromptToolCalls } from '../src/providers.mjs';
import { createHarness } from '../src/server.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-harness-'));
}

const noAdb = { devices: async () => [], available: async () => ({ ok: false, reason: 'test sans adb' }) };

test('registre : memoire locale, journal et activation', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, dataDir: dir });
  const res = await tools.execute('memory_add', { text: 'je prefere le cafe' });
  assert.equal(res.ok, true);
  const hits = await tools.execute('memory_search', { query: 'cafe' });
  assert.match(hits.text, /cafe/);
  assert.equal(tools.journal().length, 2);
  assert.equal(tools.journal()[0].toolId, 'memory_search');
  assert.equal(tools.setEnabled('memory_add', false), true);
  const blocked = await tools.execute('memory_add', { text: 'x' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /desactive/);
  const rows = await tools.list();
  assert.equal(rows.find((r) => r.id === 'memory_add').enabled, false);
  // outil adb indisponible sans appareil
  const ui = await tools.execute('android_ui', {});
  assert.equal(ui.ok, false);
  assert.match(ui.text, /indisponible/);
});

test('agent : boucle outil -> resultat -> reponse finale', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, dataDir: dir });
  const seen = [];
  let step = 0;
  const fakeComplete = async (provider, messages, availableTools, onDelta) => {
    seen.push(messages);
    step++;
    if (step === 1) {
      return { content: '', toolCalls: [{ id: 'c1', toolId: 'memory_add', args: { text: 'aime le the' } }], usage: null };
    }
    onDelta('Note prise.');
    return { content: 'Note prise.', toolCalls: [], tokensPerSecond: 12.5 };
  };
  const agent = new Agent({ store, tools, completeImpl: fakeComplete });
  const events = [];
  const sid = await agent.runMessage('', 'Retiens que j aime le the', (e) => events.push(e));
  assert.ok(sid);
  const types = events.map((e) => e.type);
  assert.ok(types.includes('session'));
  assert.ok(types.includes('tool_start'));
  assert.ok(types.includes('tool_end'));
  assert.equal(types.at(-1), 'done');
  assert.equal(events.find((e) => e.type === 'done').tokensPerSecond, 12.5);
  const second = seen[1];
  assert.ok(second.some((m) => m.role === 'tool' && m.tool_call_id === 'c1' && m.content.includes('aime le the')));
  const session = agent.getSession(sid);
  assert.equal(session.messages.at(-1).content, 'Note prise.');
});

test('agent : action sensible suspendue, confirmer puis reprendre', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, dataDir: dir });
  let executed = 0;
  tools.register({
    id: 'danger',
    description: 'action sensible de test',
    kind: 'test',
    confirm: true,
    params: { value: { type: 'string', required: true } },
    execute: async ({ value }) => {
      executed++;
      return `fait:${value}`;
    },
  });
  let step = 0;
  const fakeComplete = async (provider, messages, availableTools, onDelta) => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 'd1', toolId: 'danger', args: { value: 'oui' } }] };
    onDelta('Termine.');
    return { content: 'Termine.', toolCalls: [] };
  };
  const agent = new Agent({ store, tools, completeImpl: fakeComplete });
  const events = [];
  const sid = await agent.runMessage('', 'fais une action sensible', (e) => events.push(e));
  assert.equal(executed, 0);
  const conf = events.find((e) => e.type === 'confirmation');
  assert.ok(conf);
  assert.match(conf.description, /danger/);
  assert.equal(agent.getSession(sid).pending.call.id, 'd1');
  assert.equal(events.some((e) => e.type === 'done'), false);

  const after = [];
  await agent.confirm(sid, true, (e) => after.push(e));
  assert.equal(executed, 1);
  assert.ok(after.some((e) => e.type === 'tool_end' && e.ok === true && e.text === 'fait:oui'));
  assert.equal(after.at(-1).type, 'done');
  assert.equal(agent.getSession(sid).pending, null);
  assert.equal(agent.getSession(sid).messages.at(-1).content, 'Termine.');
});

test('agent : annulation d une action sensible', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, dataDir: dir });
  let executed = 0;
  tools.register({
    id: 'danger2',
    description: 'action sensible',
    kind: 'test',
    confirm: true,
    params: {},
    execute: async () => {
      executed++;
      return 'jamais';
    },
  });
  let step = 0;
  const fakeComplete = async (provider, messages, availableTools, onDelta) => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 'x1', toolId: 'danger2', args: {} }] };
    return { content: 'Ok annule.', toolCalls: [] };
  };
  const agent = new Agent({ store, tools, completeImpl: fakeComplete });
  const sid = await agent.runMessage('', 'action', () => {});
  const after = [];
  await agent.confirm(sid, false, (e) => after.push(e));
  assert.equal(executed, 0);
  assert.ok(after.some((e) => e.type === 'tool_end' && e.cancelled === true));
  assert.equal(after.at(-1).type, 'done');
  assert.ok(agent.getSession(sid).messages.some((m) => m.role === 'tool' && m.content.includes('annulee')));
});

test('protocole texte TOOL_CALL : parsing et fournisseur sans tool-calling', async () => {
  const parsed = parsePromptToolCalls('TOOL_CALL memory_add {"text":"bonjour"}\nTOOL_CALL memory_search {"query":"bonjour"}');
  assert.equal(parsed.calls.length, 2);
  assert.equal(parsed.calls[0].toolId, 'memory_add');
  assert.equal(parsed.content, '');

  let sentBody = null;
  const fakeFetch = async (url, init) => {
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'TOOL_CALL memory_add {"text":"sel"}', tool_calls: [] } }],
          usage: { completion_tokens: 5, prompt_tokens: 10 },
          timings: { predicted_per_second: 9.3 },
        }),
    };
  };
  const provider = {
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-les-hexagon.gguf',
    supportsTools: false,
    stream: false,
  };
  const tools = [{ id: 'memory_add', description: 'ajoute', params: { text: { type: 'string', required: true } } }];
  const out = await complete(provider, [{ role: 'user', content: 'retiens sel' }], tools, () => {}, { fetchImpl: fakeFetch });
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolCalls[0].toolId, 'memory_add');
  assert.equal(out.toolCalls[0].args.text, 'sel');
  assert.equal(out.tokensPerSecond, 9.3);
  assert.equal(sentBody.chat_template_kwargs, undefined, 'pas de chat_template_kwargs pour Qwen4');
  assert.equal(sentBody.tools, undefined, 'pas de tools natifs');
  assert.match(sentBody.messages[0].content, /TOOL_CALL/);
});

test('HTTP : sante, sessions, memoire, SSE et confirmation', async () => {
  const dir = tempDir();
  let step = 0;
  const fakeComplete = async (provider, messages, availableTools, onDelta) => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 'h1', toolId: 'memory_add', args: { text: 'via http' } }] };
    onDelta('Reponse HTTP.');
    return { content: 'Reponse HTTP.', toolCalls: [], tokensPerSecond: 7 };
  };
  const harness = createHarness({
    dataDir: dir,
    frontendDir: path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'frontend'),
    adb: noAdb,
    completeImpl: fakeComplete,
  });
  await new Promise((resolve) => harness.server.listen(0, '127.0.0.1', resolve));
  const { port } = harness.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.adb.ok, false);

    const created = await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'qwen4' }) })).json();
    assert.ok(created.id);

    const sse = await fetch(`${base}/api/sessions/${created.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'bonjour http' }),
    });
    assert.match(sse.headers.get('content-type'), /text\/event-stream/);
    const raw = await sse.text();
    const events = raw
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6))
      .filter((d) => d !== '[DONE]')
      .map((d) => JSON.parse(d));
    assert.ok(events.some((e) => e.type === 'tool_end' && e.ok === true));
    assert.equal(events.at(-1).type, 'done');

    const mem = await (await fetch(`${base}/api/memory`)).json();
    assert.ok(mem.some((m) => m.text === 'via http'));

    const tools = await (await fetch(`${base}/api/tools`)).json();
    assert.ok(tools.some((t) => t.id === 'android_ui' && t.available === false));
  } finally {
    await new Promise((resolve) => harness.server.close(resolve));
  }
});
