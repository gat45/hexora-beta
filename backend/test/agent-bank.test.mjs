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
    execute: async () => { uiReads++; return uiReads === 1 ? 'UI: Accueil' : 'UI: Paramètres'; },
  });
  let step = 0;
  const agent = new Agent({ store, tools, completeImpl: async () => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: 't1', toolId: 'android_tap', args: { x: 10, y: 20 } }] };
    return { content: 'Tap vérifié.', toolCalls: [] };
  } });
  const sid = await agent.runMessage('', 'tape', () => {});
  const s = agent.getSession(sid);
  assert.equal(uiReads, 2, 'une observation avant + une apres');
  const tapStep = s.task.steps.find((x) => x.toolId === 'android_tap');
  assert.equal(tapStep.verified, true);
  assert.match(tapStep.afterUi, /Paramètres/);
  assert.ok(s.task.trace.some((t) => t.type === 'verify'));
});

test('macro on success : procedure rejouee sans appel LLM', async () => {
  const dir = tempDir();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  let executed = 0;
  tools.register({ id: 'm_read', description: 'r', kind: 'diagnostic', actionClass: 'read', confirm: false, params: {}, execute: async () => { executed++; return 'r'; } });
  tools.register({ id: 'm_write', description: 'w', kind: 'note', actionClass: 'draft', confirm: false, params: {}, execute: async () => { executed++; return 'w'; } });
  let step = 0;
  const agent = new Agent({ store, tools, completeImpl: async () => {
    step++;
    if (step === 1) return { content: '', toolCalls: [{ id: '1', toolId: 'm_read', args: {} }, { id: '2', toolId: 'm_write', args: {} }] };
    return { content: 'ok', toolCalls: [] };
  } });
  const sid = await agent.runMessage('', 'fais les deux', () => {});
  const s = agent.getSession(sid);
  assert.equal(s.task.status, 'completed');
  const proc = (store.read('procedures', []) || []).find((p) => p.steps.length >= 2);
  assert.ok(proc, 'procedure enregistree');
  const before = executed;
  let llmCalled = 0;
  const agent2 = new Agent({ store, tools, completeImpl: async () => { llmCalled++; return { content: 'x', toolCalls: [] }; } });
  const ev = [];
  const res = await agent2.runProcedure(proc.id, (e) => ev.push(e));
  assert.equal(res.ok, true);
  assert.equal(llmCalled, 0, 'macro ne doit pas appeler le LLM');
  assert.equal(executed - before, 2, 'deux etapes rejouees');
  assert.ok(ev.some((e) => e.type === 'tool_end' && e.ok));
  assert.ok(ev.some((e) => e.type === 'done'));
});

test('golden-state : 10 taches locales verifient l etat final (pas le transcript)', async () => {
  const scenarios = [
    ['ouvrir_wifi', 'wifi', 'on'], ['ouvrir_bluetooth', 'bluetooth', 'on'], ['mode_avion', 'airplane', 'on'],
    ['luminosite', 'brightness', '80'], ['volume', 'volume', '30'], ['ouvrir_parametres', 'settings', 'open'],
    ['lire_ecran', 'screen', 'read'], ['notif_off', 'notifications', 'off'], ['rotation', 'rotation', 'locked'],
    ['batterie_saver', 'battery_saver', 'on'],
  ];
  let passed = 0;
  for (const [name, key, value] of scenarios) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-golden-'));
    try {
      const store = new JsonStore(dir);
      const world = {};
      const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
      tools.register({
        id: 'set_device_state', description: 'etat de test', kind: 'test', confirm: false,
        params: { key: { type: 'string', required: true }, value: { type: 'string', required: true } },
        execute: async ({ key: k, value: v }) => { world[k] = v; return `etat ${k}=${v}`; },
      });
      let step = 0;
      const agent = new Agent({ store, tools, completeImpl: async () => {
        step++;
        if (step === 1) return { content: '', toolCalls: [{ id: '1', toolId: 'set_device_state', args: { key, value } }] };
        return { content: 'ok', toolCalls: [] };
      } });
      const sid = await agent.runMessage('', name, () => {});
      const s = agent.getSession(sid);
      const ok = s.task.status === 'completed' && world[key] === value && s.task.steps.some((x) => x.ok && x.status === 'done');
      if (ok) passed++;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  assert.equal(passed, 10, '10/10 taches golden-state reussies');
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
