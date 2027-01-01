import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-pr-'));
const noAdb = { available: async () => ({ ok: false, reason: 'test' }), devices: async () => [] };
const fgAdb = {
  available: async () => ({ ok: true }), devices: async () => ['x'],
  foreground: async () => 'mCurrentFocus=com.test/com.test.Main',
};
const reply = (content) => ({ content, toolCalls: [] });

test('règles package : confirmOn dynamique + quota horaire anti-boucle', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: fgAdb, toolkit: false, bridge: false, dataDir: dir });
  let actions = 0;
  tools.register({ id: 'android_tap_policy', description: 'd', kind: 'device-action', actionClass: 'act_reversible', confirm: false, params: {}, execute: async () => { actions++; return 'tap'; } });
  tools.setPolicy({ packageRules: { 'com.test': { maxActionsPerHour: 2, confirmOn: ['tap'] } } });
  assert.equal(tools.policy().packageRules['com.test'].maxActionsPerHour, 2);
  const gate = await tools.checkPackageAction({ toolId: 'android_tap_policy', args: {} }, { consume: false });
  assert.equal(gate.pkg, 'com.test');
  assert.equal(gate.requiresConfirm, true);
  // 2 actions autorisées puis quota bloqué
  assert.equal((await tools.execute('android_tap_policy', {})).ok, true);
  assert.equal((await tools.execute('android_tap_policy', {})).ok, true);
  const third = await tools.execute('android_tap_policy', {});
  assert.equal(third.ok, false);
  assert.match(third.text, /quota horaire atteint/);
  assert.equal(actions, 2);

  // Agent : confirmOn force une confirmation même si l'outil n'a pas confirm:true
  const h = new JsonStore(tmp());
  const t2 = new ToolRegistry({ store: h, adb: fgAdb, toolkit: false, bridge: false, dataDir: h.dir });
  let calls = 0;
  t2.register({ id: 'android_tap_agent', description: 'd', kind: 'device-action', actionClass: 'act_reversible', confirm: false, params: {}, execute: async () => { calls++; return 'tap ok'; } });
  t2.setPolicy({ packageRules: { 'com.test': { confirmOn: ['tap'] } } });
  const agent = new Agent({ store: h, tools: t2, completeImpl: async () => ({ content: '', toolCalls: [{ id: 'c1', toolId: 'android_tap_agent', args: {} }] }) });
  const s = agent.createSession({ provider: 'qwen4' });
  const ev = [];
  await agent.runMessage(s.id, 'tape', (e) => ev.push(e));
  const conf = ev.find((e) => e.type === 'confirmation');
  assert.ok(conf && conf.policyConfirm === true && conf.packageName === 'com.test');
  assert.equal(calls, 0);
  await agent.confirm(s.id, true, () => {});
  assert.equal(calls, 1);
});

test('anti-boucle : un même outil appelé plus de 8 fois dans un tour est bloqué', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  let executed = 0;
  tools.register({ id: 'loop_read', description: 'r', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => { executed++; return 'x'; } });
  let n = 0;
  const agent = new Agent({
    store, tools,
    completeImpl: async () => ({ content: '', toolCalls: [{ id: `c${++n}`, toolId: 'loop_read', args: { n } }] }),
  });
  const s = agent.createSession({ provider: 'qwen4' });
  const ev = [];
  await agent.runMessage(s.id, 'boucle', (e) => ev.push(e));
  assert.equal(executed, 8);
  assert.ok(ev.some((e) => e.type === 'error' && /Boucle d outils/.test(e.message)));
  assert.equal(agent.getSession(s.id).task.status, 'blocked');
});

test('macro : inclut les étapes sensibles, rejeu exige confirmSensitive', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  let runs = 0;
  tools.register({ id: 'macro_read', description: 'r', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => 'lu' });
  tools.register({ id: 'macro_send', description: 's', kind: 'device-action', actionClass: 'act_consequential', confirm: true, params: {}, execute: async () => { runs++; return 'envoye'; } });
  let step = 0;
  const agent = new Agent({
    store, tools,
    completeImpl: async () => {
      step++;
      if (step === 1) return { content: '', toolCalls: [{ id: 'r1', toolId: 'macro_read', args: {} }, { id: 's1', toolId: 'macro_send', args: {} }] };
      return reply('termine');
    },
  });
  const s = agent.createSession({ provider: 'qwen4' });
  await agent.runMessage(s.id, 'lis et envoie', () => {});
  assert.ok(agent.getSession(s.id).pending, 'envoi en attente de confirmation');
  await agent.confirm(s.id, true, () => {});
  await agent.runMessage(s.id, 'suite', () => {}).catch(() => {});
  // Attend une reponse finale si le tour precedent etait encore en pause apres confirm
  const procs = store.read('procedures', []);
  const proc = procs.find((p) => p.steps.some((x) => x.toolId === 'macro_send'));
  assert.ok(proc, 'procedure enregistree avec etape sensible');
  assert.equal(proc.steps.find((x) => x.toolId === 'macro_send').sensitive, true);
  const before = runs;
  const ev1 = [];
  const r1 = await agent.runProcedure(proc.id, (e) => ev1.push(e), {});
  assert.equal(r1.needsConfirm, true);
  assert.equal(runs, before, 'aucune execution sensible sans confirmation');
  assert.ok(ev1.some((e) => e.type === 'macro_confirm_required'));
  const ev2 = [];
  const r2 = await agent.runProcedure(proc.id, (e) => ev2.push(e), { confirmSensitive: true });
  assert.equal(r2.ok, true);
  assert.equal(runs, before + 1, 'etape sensible rejouee apres confirmation assistee');
  assert.ok(ev2.some((e) => e.type === 'done'));
});
