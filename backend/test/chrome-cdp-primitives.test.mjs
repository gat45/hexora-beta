import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHarness } from '../src/server.mjs';
import { seedPresets, listSkills } from '../src/agents.mjs';
import { JsonStore } from '../src/store.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-cdp-'));
const fakeAdb = {
  available: async () => ({ ok: true }), devices: async () => ['x'],
  rootAvailable: async () => true,
  rootShell: async (cmd) => 'Enforcing\navc: denied { read } for pid=123 scontext=u:r:untrusted_app tcontext=u:r:magisk',
  shell: async () => '', userShell: async () => '',
  launch: async (p) => `launched ${p}`,
};
async function listen(server) { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${server.address().port}`; }

test('presets skills produit seed une seule fois', () => {
  const store = new JsonStore(tmp());
  const first = seedPresets(store);
  assert.ok(first.some((s) => s.id === 'skill_chrome_ui'));
  assert.ok(first.some((s) => s.id === 'skill_msgr_read'));
  assert.ok(first.some((s) => s.id === 'skill_msgr_reply'));
  assert.ok(first.some((s) => s.id === 'skill_ig_read'));
  assert.equal(first.find((s) => s.id === 'skill_msgr_reply').policy.confirm, 'always');
  // suppression puis re-seed : ne ressuscite pas
  const without = first.filter((s) => s.id !== 'skill_ig_read');
  store.write('skills', without);
  const second = seedPresets(store);
  assert.ok(!second.some((s) => s.id === 'skill_ig_read'));
  assert.equal(listSkills(store).length, without.length);
});

test('CDP Chrome opt-in + audit AVC + engine_restart enregistre', async () => {
  let newCalls = 0;
  const cdp = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/json/list') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify([{ id: 't1', type: 'page', title: 'Exemple', url: 'https://example.com', webSocketDebuggerUrl: 'ws://mock/t1' }]));
    }
    if (u.pathname === '/json/new') {
      newCalls++;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ id: 't2', title: 'Nouveau', url: u.searchParams.get('') || 'https://opened.test' }));
    }
    res.statusCode = 404; res.end('no');
  });
  const cdpUrl = await listen(cdp);
  const h = createHarness({ dataDir: tmp(), toolkit: false, bridge: false, adb: fakeAdb, token: '', completeImpl: async () => ({ content: 'ok', toolCalls: [] }) });
  await h.pluginsReady;
  const base = await listen(h.server);
  try {
    const skills = await (await fetch(`${base}/api/skills`)).json();
    assert.ok(skills.some((s) => s.id === 'skill_chrome_ui' && s.builtin));
    // CDP desactive par defaut
    const tabsOff = await h.tools.execute('chrome_cdp_tabs', {});
    assert.equal(tabsOff.ok, false);
    assert.match(tabsOff.text, /desactive/);
    // activer CDP opt-in
    const p = await (await fetch(`${base}/api/policy/packages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cdpEnabled: true, cdpUrl }) })).json();
    assert.equal(p.cdpEnabled, true);
    assert.equal(p.allowlistEnabled, false, 'les autres champs de policy sont preserves');
    const test = await (await fetch(`${base}/api/policy/cdp/test`, { method: 'POST' })).json();
    assert.equal(test.ok, true);
    assert.equal(test.tabs.length, 1);
    const tabs = await h.tools.execute('chrome_cdp_tabs', {});
    assert.equal(tabs.ok, true);
    assert.match(tabs.text, /Exemple/);
    const open = await h.tools.execute('chrome_cdp_open', { url: 'https://opened.test' });
    assert.equal(open.ok, true);
    assert.equal(newCalls, 1);
    assert.match(open.text, /t2/);
    // AVC audit fixed primitive
    const avc = await h.tools.execute('avc_audit', { limit: 10 });
    assert.equal(avc.ok, true);
    assert.match(avc.text, /Enforcing/);
    assert.match(avc.text, /avc: denied/);
    const rows = await h.tools.list();
    assert.equal(rows.find((r) => r.id === 'engine_restart').confirm, true);
    assert.equal(rows.find((r) => r.id === 'chrome_cdp_tabs').actionClass, 'read');
    // CDP eval via WebSocket mocke (Runtime.evaluate)
    const prevWS = globalThis.WebSocket;
    try {
      globalThis.WebSocket = class FakeWS {
        constructor(url) { this.url = url; this.listeners = {}; queueMicrotask(() => this.emit('open', {})); }
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
        emit(type, ev) { for (const fn of (this.listeners[type] || [])) fn(ev); }
        send(raw) {
          const m = JSON.parse(raw);
          queueMicrotask(() => this.emit('message', { data: JSON.stringify({ id: m.id, result: { result: { value: `eval:${m.method}:${m.params.expression}` } } }) }));
        }
        close() {}
      };
      const evalRes = await h.tools.execute('chrome_cdp_eval', { expression: 'document.title' });
      assert.equal(evalRes.ok, true);
      assert.match(evalRes.text, /Runtime\.evaluate:document\.title/);
    } finally { globalThis.WebSocket = prevWS; }
  } finally { h.server.close(); cdp.close(); }
});
