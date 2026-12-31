import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHarness } from '../src/server.mjs';
import { parseFocus, extractUiText, TASKS, evaluateTask, runGoldenSuite } from '../eval/device-golden.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-golden-dev-'));
const noAdb = { available: async () => ({ ok: false, reason: 'test' }), devices: async () => [] };

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

test('golden-state : parseFocus et extractUiText', () => {
  const f = parseFocus("  mCurrentFocus=Window{abc u0 com.android.settings/com.android.settings.Settings}\n  mFocusedApp=ActivityRecord{x}");
  assert.equal(f.package, 'com.android.settings');
  assert.equal(f.activity, 'com.android.settings.Settings');
  const xml = '<node text="Réseaux" bounds="[0,0][10,10]"/><node text="" content-desc="Wi-Fi" /><node text="Réseaux" />';
  const txt = extractUiText(xml);
  assert.match(txt, /Réseaux/);
  assert.match(txt, /Wi-Fi/);
  assert.equal((txt.match(/Réseaux/g) || []).length, 1, 'deduplication');
});

test('golden-state : evaluateTask verifie l etat final du monde, pas le transcript', () => {
  const open = TASKS.find((t) => t.name === 'ouvrir_parametres');
  assert.equal(evaluateTask(open, { focusPackage: 'com.android.settings' }), true);
  assert.equal(evaluateTask(open, { focusPackage: 'com.android.launcher', response: 'Paramètres ouverts' }), false);
  const home = TASKS.find((t) => t.name === 'retour_accueil');
  assert.equal(evaluateTask(home, { focusPackage: 'com.oplus.launcher' }), true);
  assert.equal(evaluateTask(home, { focusPackage: 'com.android.settings' }), false);
  const read = TASKS.find((t) => t.name === 'lire_ecran');
  assert.equal(evaluateTask(read, { taskStatus: 'completed', response: "L'écran des paramètres Android est affiché." }), true);
  assert.equal(evaluateTask(read, { taskStatus: 'blocked', response: 'Les paramètres...' }), false);
  assert.equal(evaluateTask(read, { taskStatus: 'completed', response: 'ok' }), false);
});

test('golden-state harness : pass^k sur backend SSE avec etat final simule', async () => {
  const h = createHarness({
    dataDir: tmp(), toolkit: false, bridge: false, adb: noAdb, token: '',
    completeImpl: async (_provider, _messages, _tools, onDelta) => {
      const text = 'Les paramètres sont ouverts.';
      onDelta?.(text);
      return { content: text, toolCalls: [], tokensPerSecond: 10 };
    },
  });
  await h.pluginsReady;
  const base = await listen(h.server);
  const fakeAdb = {
    shell: () => '',
    focus: () => ({ line: 'mCurrentFocus=com.android.settings/.Settings', package: 'com.android.settings', activity: '.Settings' }),
    uiText: () => 'Paramètres | Réseaux',
  };
  try {
    const tasks = [{
      name: 'tache_test', prompt: 'ouvre', describe: 'focus settings',
      setup: async () => {}, cleanup: async () => {},
      check: (s) => s.focusPackage === 'com.android.settings' && s.taskStatus === 'completed',
    }];
    const results = await runGoldenSuite({ base, token: '', adbPath: fakeAdb, k: 2, tasks });
    assert.equal(results.length, 1);
    assert.equal(results[0].passes, 2);
    assert.equal(results[0].passK, 1);
    assert.equal(results[0].runs.length, 2);
  } finally {
    h.server.close();
  }
});
