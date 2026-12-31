import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-bank-')); }
const noAdb = { devices: async () => [], available: async () => ({ ok: false, reason: 'test sans adb' }) };

test('plan-and-execute : plan explicite stocke, trace et replan', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  let step = 0;
  const agent = new Agent({ store, tools, completeImpl: async () => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 'p1', toolId: 'plan_update', args: { steps: JSON.stringify([{ title: 'Lire écran', status: 'running' }, { title: 'Ouvrir paramètres', status: 'pending' }]) } }] };
    return { content: 'Plan terminé.', toolCalls: [] };
  } });
  const sid = await agent.runMessage('', 'Ouvre les paramètres', () => {});
  const s = agent.getSession(sid);
  assert.equal(s.task.plan.length, 2);
  assert.equal(s.task.plan[0].title, 'Lire écran');
  assert.equal(s.task.plan[0].status, 'running');
  assert.ok(s.task.trace.some((t) => t.type === 'plan_update'));
  assert.equal(s.messages.at(-1).content, 'Plan terminé.');
  // edition/replan cote API agent (utilise par la route /plan)
  const updated = agent.setPlan(s, [{ title: 'Lire écran', status: 'done' }, { title: 'Ouvrir paramètres', status: 'failed' }, { title: 'Réessayer', status: 'pending' }], 'replan');
  assert.equal(updated.length, 3);
  assert.equal(updated[0].status, 'done');
  assert.equal(updated[1].status, 'failed');
});

test('tool classes + lectures paralleles : deux reads independants sans attendre l un l autre', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  let active = 0;
  let maxActive = 0;
  for (const id of ['z_read_a', 'z_read_b']) {
    tools.register({
      id, description: 'lecture test', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {},
      execute: async () => { active++; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 80)); active--; return `ok:${id}`; },
    });
  }
  let step = 0;
  const agent = new Agent({ store, tools, completeImpl: async () => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 'a', toolId: 'z_read_a', args: {} }, { id: 'b', toolId: 'z_read_b', args: {} }] };
    return { content: 'Fait.', toolCalls: [] };
  } });
  const t0 = Date.now();
  const sid = await agent.runMessage('', 'lis les deux', () => {});
  const elapsed = Date.now() - t0;
  const s = agent.getSession(sid);
  assert.equal(maxActive, 2, 'les lectures ont bien tourne en parallele');
  assert.ok(elapsed < 300, `temps ${elapsed}ms doit rester borne (overhead compris)`);
  const toolMsgs = s.messages.filter((m) => m.role === 'tool');
  assert.deepEqual(toolMsgs.map((m) => m.tool_call_id), ['a', 'b']);
  assert.match(toolMsgs[0].content, /ok:z_read_a/);
  const rows = await tools.list();
  assert.equal(rows.find((r) => r.id === 'z_read_a').actionClass, 'read');
  assert.equal(rows.find((r) => r.id === 'plan_update').actionClass, 'draft');
  assert.equal(rows.find((r) => r.id === 'note_delete').actionClass, 'act_consequential');
});

test('verification post-action UI : relecture android_ui apres android_tap', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: true, dataDir: dir });
  let uiReads = 0;
  tools.register({
    id: 'android_tap', description: 'tap test', kind: 'device-action', actionClass: 'act_reversible', confirm: false,
    params: { x: { type: 'number' }, y: { type: 'number' } }, execute: async () => 'tap ok',
  });
  tools.register({
    id: 'android_ui', description: 'ui test', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {},
    execute: async () => { uiReads++; return 'UI: Paramètres'; },
  });
  let step = 0;
  const agent = new Agent({ store, tools, completeImpl: async () => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 't1', toolId: 'android_tap', args: { x: 10, y: 20 } }] };
    return { content: 'Tap vérifié.', toolCalls: [] };
  } });
  const sid = await agent.runMessage('', 'tape', () => {});
  const s = agent.getSession(sid);
  assert.equal(uiReads, 1);
  const tapStep = s.task.steps.find((x) => x.toolId === 'android_tap');
  assert.equal(tapStep.verified, true);
  assert.match(tapStep.afterUi, /Paramètres/);
  assert.ok(s.task.trace.some((t) => t.type === 'verify'));
});

test('bank agent Android locale : scenarios pass^k (k=3)', async () => {
  const scenarios = [
    { name: 'lire_ecran', prompt: 'Lis l ecran', expect: /Ecran/ },
    { name: 'ouvrir_parametres', prompt: 'Ouvre les parametres', expect: /Parametres/ },
  ];
  const K = 3;
  const results = [];
  for (const sc of scenarios) {
    let passes = 0;
    for (let run = 0; run < K; run++) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-bank-'));
      try {
        const store = new JsonStore(dir);
        const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
        tools.register({ id: 'android_ui_test', description: 'ui', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => 'Ecran: NEXUS' });
        tools.register({ id: 'android_launch_test', description: 'launch', kind: 'device-action', actionClass: 'act_reversible', confirm: false, params: { pkg: { type: 'string', required: true } }, execute: async ({ pkg }) => `lance:${pkg}` });
        let step = 0;
        const agent = new Agent({ store, tools, completeImpl: async () => {
          step++;
          if (step === 1) {
            return { content: '', toolCalls: sc.name === 'lire_ecran'
              ? [{ id: '1', toolId: 'android_ui_test', args: {} }]
              : [{ id: '1', toolId: 'android_launch_test', args: { pkg: 'com.android.settings' } }] };
          }
          return { content: sc.name === 'lire_ecran' ? 'Ecran: NEXUS' : 'Parametres ouverts', toolCalls: [] };
        } });
        const ev = [];
        const sid = await agent.runMessage('', sc.prompt, (e) => ev.push(e));
        const s = agent.getSession(sid);
        const ok = s.task.status === 'completed' && ev.some((e) => e.type === 'done') && sc.expect.test(s.messages.at(-1).content);
        if (ok) passes++;
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    results.push({ scenario: sc.name, k: K, passes, passK: passes === K ? 1 : 0 });
  }
  assert.equal(results.length, 2);
  for (const r of results) {
    assert.equal(r.passes, K, `${r.scenario} doit passer ${K}/${K}`);
    assert.equal(r.passK, 1);
  }
});
