import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';
import { createHarness } from '../src/server.mjs';
import { listAgents, createAgent, updateAgent, deleteAgent, createSkill, listSkills, deleteSkill, DEFAULT_AGENT_ID } from '../src/agents.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-agents-'));
const noAdb = { available: async () => ({ ok: false, reason: 'test' }), devices: async () => [] };

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

test('agents/skills : CRUD, agent par defaut protege, competences supprimees des agents', () => {
  const store = new JsonStore(tmp());
  const agents = listAgents(store);
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, DEFAULT_AGENT_ID);
  assert.throws(() => deleteAgent(store, DEFAULT_AGENT_ID), /par defaut/);
  const skill = createSkill(store, { name: 'Tri email', description: 'classe', instructions: 'Classe par sujet.' });
  assert.match(skill.id, /^sk_/);
  const agent = createAgent(store, { name: 'Assistant réglages', systemPrompt: 'Tu es spécialisé Android.', skills: [skill.id], allowedTools: 'android_ui, android_*', mode: 'AUTO' });
  assert.match(agent.id, /^ag_/);
  assert.deepEqual(agent.skills, [skill.id]);
  assert.deepEqual(agent.allowedTools, ['android_ui', 'android_*']);
  assert.equal(updateAgent(store, agent.id, { description: 'maj' }).description, 'maj');
  assert.equal(listSkills(store).length, 1);
  assert.equal(deleteSkill(store, skill.id), true);
  assert.deepEqual(listAgents(store).find((a) => a.id === agent.id).skills, []);
  assert.equal(deleteAgent(store, agent.id), true);
  assert.equal(listAgents(store).length, 1);
});

test('agent : prompt agent + skills injectes et outils filtres', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  tools.register({ id: 'kit_read', description: 'r', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => 'r' });
  tools.register({ id: 'other_read', description: 'o', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => 'o' });
  const skill = createSkill(store, { name: 'Réponse courte', instructions: 'Réponds en une seule phrase.' });
  const ag = createAgent(store, { name: 'Concis', systemPrompt: 'Tu es un expert des réglages.', skills: [skill.id], allowedTools: ['kit_*'], mode: 'LOCAL' });
  const seen = [];
  const agent = new Agent({
    store, tools,
    completeImpl: async (_p, messages, avail) => {
      seen.push({ messages, avail });
      return { content: 'ok', toolCalls: [] };
    },
  });
  const s = agent.createSession({ provider: 'qwen4', agentId: ag.id });
  assert.equal(s.agentId, ag.id);
  await agent.runMessage(s.id, 'Bonjour', () => {});
  const sys = seen[0].messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  assert.match(sys, /expert des réglages/);
  assert.match(sys, /Réponds en une seule phrase/);
  const ids = seen[0].avail.map((t) => t.id);
  assert.ok(ids.includes('kit_read'));
  assert.ok(!ids.includes('other_read'));
});

test('HTTP agents/skills : creation, session liee, changement d agent', async () => {
  const h = createHarness({
    dataDir: tmp(), toolkit: false, bridge: false, adb: noAdb, token: '',
    completeImpl: async () => ({ content: 'ok', toolCalls: [] }),
  });
  await h.pluginsReady;
  const base = await listen(h.server);
  try {
    const skill = await (await fetch(`${base}/api/skills`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'S1', instructions: 'Instruit' }) })).json();
    const agent = await (await fetch(`${base}/api/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A1', systemPrompt: 'PromptA', skills: [skill.id] }) })).json();
    assert.equal(agent.name, 'A1');
    const all = await (await fetch(`${base}/api/agents`)).json();
    assert.ok(all.some((a) => a.id === agent.id));
    const created = await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: agent.id }) })).json();
    assert.equal(created.agentId, agent.id);
    const switched = await (await fetch(`${base}/api/sessions/${created.id}/agent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: DEFAULT_AGENT_ID }) })).json();
    assert.equal(switched.ok, true);
    const sess = await (await fetch(`${base}/api/sessions/${created.id}`)).json();
    assert.equal(sess.agentId, DEFAULT_AGENT_ID);
    assert.equal((await fetch(`${base}/api/agents/${DEFAULT_AGENT_ID}`, { method: 'DELETE' })).status, 400);
  } finally {
    h.server.close();
  }
});
