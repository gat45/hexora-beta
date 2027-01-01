import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';
import { createHarness } from '../src/server.mjs';
import { createSkill, updateSkill, listSkills } from '../src/agents.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-sk-'));
const noAdb = { available: async () => ({ ok: false, reason: 'test' }), devices: async () => [] };
async function listen(server) { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${server.address().port}`; }

test('skills v2 : champs whenToUse/systemAddendum/connectors/policy et PATCH partiel', () => {
  const store = new JsonStore(tmp());
  const sk = createSkill(store, {
    name: 'Lecture écran', whenToUse: 'Avant toute action UI',
    instructions: 'Utilise android_ui puis vérifie.',
    connectors: ['bridge', 'mcp:srv1'], allowedTools: ['android_ui', 'android_*'],
    policy: { maxSteps: 6, mode: 'LOCAL', confirm: 'always' },
  });
  assert.equal(sk.whenToUse, 'Avant toute action UI');
  assert.equal(sk.systemAddendum, 'Utilise android_ui puis vérifie.');
  assert.deepEqual(sk.connectors, ['bridge', 'mcp:srv1']);
  assert.deepEqual(sk.policy, { maxSteps: 6, mode: 'LOCAL', confirm: 'always' });
  const upd = updateSkill(store, sk.id, { enabled: false });
  assert.equal(upd.enabled, false);
  assert.equal(upd.systemAddendum, 'Utilise android_ui puis vérifie.');
  assert.deepEqual(upd.allowedTools, ['android_ui', 'android_*']);
  assert.equal(listSkills(store)[0].policy.maxSteps, 6);
});

test('skills session : union toolsAllow, addendum borné, connecteur manquant ignoré, maxSteps', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  for (const id of ['tool_alpha', 'tool_beta', 'tool_gamma']) {
    tools.register({ id, description: 't', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => 'ok' });
  }
  const sk1 = createSkill(store, { name: 'S1', systemAddendum: 'A'.repeat(600), allowedTools: ['tool_alpha'] });
  const sk2 = createSkill(store, { name: 'S2', systemAddendum: 'B'.repeat(600), allowedTools: ['tool_beta'], connectors: ['mcp:absent'] });
  const sk3 = createSkill(store, { name: 'S3', systemAddendum: 'Court', allowedTools: ['tool_beta'] });
  const seen = [];
  const agent = new Agent({
    store, tools,
    completeImpl: async (_p, messages, avail) => {
      seen.push({ messages, avail });
      return { content: 'ok', toolCalls: [] };
    },
  });
  const s = agent.createSession({ provider: 'qwen4' });
  const res = agent.setSkills(s.id, [sk1.id, sk2.id, sk3.id]);
  assert.deepEqual(res.activeSkillIds.sort(), [sk1.id, sk2.id, sk3.id].sort());
  assert.ok(res.warnings.some((w) => w.skillId === sk2.id && w.connector === 'mcp:absent'));
  await agent.runMessage(s.id, 'Bonjour', () => {});
  const sys = seen[0].messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  assert.ok(sys.includes('S1'));
  assert.ok(!sys.includes('S2'), 'skill avec connecteur manquant non injecté');
  assert.ok(sys.includes('S3'));
  const addendumPart = sys.slice(sys.indexOf('[COMPETENCES ACTIVES'));
  assert.ok(addendumPart.length < 1200, 'addendum skills borné');
  const ids = seen[0].avail.map((t) => t.id);
  assert.ok(ids.includes('tool_alpha'));
  assert.ok(ids.includes('tool_beta'));
  assert.ok(!ids.includes('tool_gamma'), 'outil hors union toolsAllow filtré');

  // policy.maxSteps=1 : une seule étape modèle puis blocage
  let calls = 0;
  const sk4 = createSkill(store, { name: 'Une etape', policy: { maxSteps: 1 }, allowedTools: [] });
  const agent2 = new Agent({
    store, tools,
    completeImpl: async () => { calls++; return { content: '', toolCalls: [{ id: `c${calls}`, toolId: 'tool_alpha', args: {} }] }; },
  });
  const s2 = agent2.createSession({ provider: 'qwen4' });
  agent2.setSkills(s2.id, [sk4.id]);
  const ev = [];
  await agent2.runMessage(s2.id, 'fais', (e) => ev.push(e));
  assert.equal(calls, 1);
  assert.equal(agent2.getSession(s2.id).task.status, 'blocked');
  assert.ok(ev.some((e) => e.type === 'error' && /Plafond de 1/.test(e.message)));
});

test('connecteurs + MCP refresh/détail/test (outil sensible refusé)', async () => {
  let calls = 0;
  const mcp = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const m = JSON.parse(raw || '{}');
      const send = (result) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
      if (m.method === 'tools/list') return send({ tools: [
        { name: 'lire', description: 'lire test', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }, annotations: { readOnlyHint: true } },
        { name: 'ecrire', description: 'ecrire test', inputSchema: { type: 'object', properties: {} } },
      ] });
      if (m.method === 'tools/call') { calls++; return send({ content: [{ type: 'text', text: `ok ${m.params.name} ${JSON.stringify(m.params.arguments)}` }] }); }
      return send({});
    });
  });
  const mcpUrl = await listen(mcp);
  const h = createHarness({
    dataDir: tmp(), toolkit: false, bridge: false, adb: noAdb, token: '',
    completeImpl: async () => ({ content: 'ok', toolCalls: [] }),
  });
  await h.pluginsReady;
  const base = await listen(h.server);
  try {
    const created = await (await fetch(`${base}/api/mcp/servers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'mock', url: mcpUrl }) })).json();
    assert.equal(created.tools, 2);
    const conns = await (await fetch(`${base}/api/connectors`)).json();
    const mc = conns.connectors.find((c) => c.id === `mcp:${created.id}`);
    assert.ok(mc && mc.ok && mc.capabilities.length === 2);
    const refreshed = await (await fetch(`${base}/api/mcp/servers/${created.id}/refresh`, { method: 'POST' })).json();
    assert.equal(refreshed.tools.length, 2);
    const details = await (await fetch(`${base}/api/mcp/servers/${created.id}/tools`)).json();
    assert.equal(details.tools.length, 2);
    assert.equal(details.tools.find((t) => t.name === 'lire').actionClass, 'read');
    assert.equal(details.tools.find((t) => t.name === 'ecrire').confirm, true);
    const testRead = await (await fetch(`${base}/api/mcp/servers/${created.id}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: 'lire', args: { q: 'x' } }) })).json();
    assert.equal(testRead.ok, true);
    assert.match(testRead.text, /ok lire/);
    assert.equal(calls, 1);
    const testWrite = await fetch(`${base}/api/mcp/servers/${created.id}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: 'ecrire', args: {} }) });
    assert.equal(testWrite.status, 400);
    assert.equal(calls, 1, 'outil sensible non appele par le test');
    const del = await fetch(`${base}/api/mcp/servers/${created.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  } finally {
    h.server.close(); mcp.close();
  }
});
