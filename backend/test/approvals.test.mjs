import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createHarness, runDueAutomations } from '../src/server.mjs';

const noAdb = { devices: async () => [], available: async () => ({ ok: false, reason: 'test sans adb' }) };

test('automatisations : rien ne sexecute sans validation utilisateur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-approval-'));
  let runs = 0;
  const fakeComplete = async (provider, messages, tools, onDelta) => {
    runs++;
    onDelta('OK auto');
    return { content: 'OK auto', toolCalls: [], tokensPerSecond: 5 };
  };
  const harness = createHarness({
    dataDir: dir,
    frontendDir: path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'frontend'),
    adb: noAdb, toolkit: false, bridge: false, completeImpl: fakeComplete,
  });
  await new Promise((resolve) => harness.server.listen(0, '127.0.0.1', resolve));
  const { port } = harness.server.address();
  const base = `http://127.0.0.1:${port}`;
  const json = (p, method = 'GET', body) => fetch(`${base}${p}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    return Array.isArray(data) ? data : { status: r.status, ...data };
  });
  try {
    const auto = await json('/api/automations', 'POST', { name: 'routine valider', prompt: 'dis bonjour', intervalMinutes: 5, provider: 'qwen4' });
    assert.equal(auto.status, 201);
    assert.equal(auto.requireApproval, true, 'validation requise par defaut');
    // Echeance atteinte : demande en attente, aucune execution.
    harness.store.write('automations', harness.store.read('automations', []).map((a) => ({ ...a, nextRunAt: 0 })));
    await runDueAutomations(harness);
    assert.equal(runs, 0, 'aucune execution automatique sans validation');
    let list = await json('/api/automations');
    assert.ok(list[0].pendingApproval, 'demande de validation creee');
    assert.match(list[0].lastResult, /attente de validation/i);
    // Refus : rien execute, demande effacee.
    const refused = await json(`/api/automations/${auto.id}/validate`, 'POST', { approve: false });
    assert.equal(refused.ok, true);
    assert.equal(refused.refused, true);
    assert.equal(runs, 0);
    list = await json('/api/automations');
    assert.equal(list[0].pendingApproval, null);
    // Nouvelle echeance puis validation : execution.
    harness.store.write('automations', harness.store.read('automations', []).map((a) => ({ ...a, nextRunAt: 0 })));
    await runDueAutomations(harness);
    assert.equal(runs, 0);
    const approved = await json(`/api/automations/${auto.id}/validate`, 'POST', { approve: true });
    assert.equal(approved.ok, true);
    assert.equal(runs, 1, 'execution apres validation');
    assert.match(approved.text, /OK auto/);
    list = await json('/api/automations');
    assert.equal(list[0].pendingApproval, null);
    assert.match(list[0].lastResult, /OK auto/);
    // Outil agent automation_add force la validation.
    const toolRes = await harness.tools.execute('automation_add', { name: 'agent', prompt: 'surveille', interval_minutes: 15 });
    assert.equal(toolRes.ok, true);
    const withAgent = (await json('/api/automations')).find((a) => a.name === 'agent');
    assert.ok(withAgent);
    assert.equal(withAgent.requireApproval, true);
  } finally {
    await new Promise((resolve) => harness.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
