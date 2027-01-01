import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.mjs';
import { ToolRegistry, runCliArgv } from '../src/tools.mjs';
import { Agent } from '../src/agent.mjs';
import { createHarness } from '../src/server.mjs';
import { createSkill } from '../src/agents.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-cli-'));
const noAdb = { available: async () => ({ ok: false, reason: 'test' }), devices: async () => [] };
const fakeAdb = {
  available: async () => ({ ok: true }), devices: async () => ['x'],
  launch: async (pkg) => `launched ${pkg}`,
};
async function listen(server) { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${server.address().port}`; }

test('cli_run : argv structure, allowlist binaire, sortie bornee, pas de shell string', async () => {
  assert.throws(() => runCliArgv('getprop ro.build'), /argv/);
  assert.throws(() => runCliArgv(['sh', '-c', 'rm -rf /']), /binaire non autorise/);
  assert.throws(() => runCliArgv(['echo', 'a\nb']), /argument CLI invalide/);
  const prev = process.env.HEXORA_CLI_ALLOW_EXTRA;
  process.env.HEXORA_CLI_ALLOW_EXTRA = 'node';
  try {
    const r = await runCliArgv([process.execPath, '-e', 'console.log("cli-ok")'], { timeoutMs: 5000 });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /cli-ok/);
    const r2 = await runCliArgv([process.execPath, '-e', 'console.log("x".repeat(40000))'], { timeoutMs: 5000 });
    assert.equal(r2.truncated, true);
    assert.ok(r2.stdout.length <= 32768);
  } finally {
    if (prev === undefined) delete process.env.HEXORA_CLI_ALLOW_EXTRA; else process.env.HEXORA_CLI_ALLOW_EXTRA = prev;
  }
  // outil enregistre + classé read, sans confirmation
  const store = new JsonStore(tmp());
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: store.dir });
  const rows = await tools.list();
  const row = rows.find((r) => r.id === 'cli_run');
  assert.ok(row);
  assert.equal(row.actionClass, 'read');
  assert.equal(row.source, 'root');
  const bad = await tools.execute('cli_run', { argv: ['sh', '-c', 'id'] });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /non autorise/);
});

test('allowlist packages : gate launch + API policy + sources /api/tools', async () => {
  const store = new JsonStore(tmp());
  const tools = new ToolRegistry({ store, adb: fakeAdb, toolkit: false, bridge: false, dataDir: store.dir });
  assert.equal(tools.policy().allowlistEnabled, false);
  tools.setPolicy({ allowlistEnabled: true, allowedPackages: ['com.android.settings', 'bad package; rm'] });
  assert.deepEqual(tools.policy().allowedPackages, ['com.android.settings']);
  const ok = await tools.execute('android_launch', { package: 'com.android.settings' });
  assert.equal(ok.ok, true);
  const blocked = await tools.execute('android_launch', { package: 'com.evil.app' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /hors allowlist/);

  const h = createHarness({ dataDir: tmp(), toolkit: false, bridge: false, adb: fakeAdb, token: '', completeImpl: async () => ({ content: 'ok', toolCalls: [] }) });
  await h.pluginsReady;
  const base = await listen(h.server);
  try {
    const p = await (await fetch(`${base}/api/policy/packages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlistEnabled: true, allowedPackages: ['com.android.settings'] }) })).json();
    assert.equal(p.allowlistEnabled, true);
    assert.deepEqual(p.allowedPackages, ['com.android.settings']);
    const rows = await (await fetch(`${base}/api/tools`)).json();
    assert.ok(rows.every((r) => typeof r.source === 'string' && typeof r.actionClass === 'string'));
    assert.equal(rows.find((r) => r.id === 'android_ui').source, 'android');
  } finally { h.server.close(); }
});

test('confirmation : evenement contextualise (actionClass, skill active)', async () => {
  const dir = tmp();
  const store = new JsonStore(dir);
  const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
  tools.register({ id: 'tap_confirm', description: 'd', kind: 'device-action', actionClass: 'act_consequential', confirm: true, params: {}, execute: async () => 'ok' });
  const sk = createSkill(store, { name: 'Skill UI', instructions: 'Verifie avant de taper.' });
  const agent = new Agent({ store, tools, completeImpl: async () => ({ content: '', toolCalls: [{ id: 'c1', toolId: 'tap_confirm', args: {} }] }) });
  const s = agent.createSession({ provider: 'qwen4' });
  agent.setSkills(s.id, [sk.id]);
  const ev = [];
  await agent.runMessage(s.id, 'tape', (e) => ev.push(e));
  const conf = ev.find((e) => e.type === 'confirmation');
  assert.ok(conf);
  assert.equal(conf.actionClass, 'act_consequential');
  assert.deepEqual(conf.skills, ['Skill UI']);
});
