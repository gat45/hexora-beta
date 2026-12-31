import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { complete } from '../src/providers.mjs';
import { JsonStore } from '../src/store.mjs';
import { createHarness } from '../src/server.mjs';

function sseResponse(chunks) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        await new Promise((r) => setTimeout(r, 4));
        controller.enqueue(enc.encode(chunk));
      }
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream };
}

test('SSE : TTFT apres un espace initial + metriques validees et DFlash2', async () => {
  const lines = [
    { choices: [{ delta: { content: ' ' } }] },
    { choices: [{ delta: { content: 'Bonjour' } }] },
    {
      choices: [{ delta: {}, finish_reason: 'stop' }],
      timings: {
        predicted_n: 32,
        predicted_ms: 2000,
        predicted_per_second: 16,
        prompt_n: 43,
        prompt_ms: 1600,
        prompt_per_second: 26.875,
        draft_n: 26,
        draft_n_accepted: 7,
        draft_steps: 23,
        draft_rollback_rows: 2,
        draft_verify_rows: 26,
        draft_verify_rows_max: 5,
        draft_step_ms_avg: 48.5,
      },
    },
    { choices: [], usage: { completion_tokens: 8, prompt_tokens: 43 } },
  ];
  const chunks = lines.map((o) => `data: ${JSON.stringify(o)}\n\n`);
  chunks.push('data: [DONE]\n\n');
  const fakeFetch = async () => sseResponse(chunks);
  const provider = {
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-les-hexagon.gguf',
    supportsTools: false,
    stream: true,
    temperature: 0.6,
  };
  const deltas = [];
  const out = await complete(provider, [{ role: 'user', content: 'dis bonjour' }], [], (d) => deltas.push(d), { fetchImpl: fakeFetch });
  assert.equal(out.content, ' Bonjour');
  assert.deepEqual(deltas, [' ', 'Bonjour']);
  assert.equal(typeof out.metrics.ttft_ms, 'number');
  assert.ok(out.metrics.ttft_ms > 0, 'TTFT doit etre enregistre malgre un espace initial');
  assert.equal(out.metrics.decode_tps, 16);
  assert.equal(out.metrics.prefill_tps, 26.875);
  assert.equal(out.metrics.validated_tps, 15.5);
  assert.equal(out.metrics.predicted_n, 32);
  assert.equal(out.metrics.predicted_ms, 2000);
  assert.equal(out.metrics.draft_proposals, 26);
  assert.equal(out.metrics.draft_accepted, 7);
  assert.equal(out.metrics.draft_steps, 23);
  assert.equal(out.metrics.draft_rollbacks, 2);
  assert.equal(out.metrics.draft_verify_rows, 26);
  assert.equal(out.metrics.draft_step_ms, 48.5);
  assert.ok(out.metrics.end_to_end_tps > 0);
  assert.ok(out.metrics.sse_tps > 0);
});

test('HTTP /api/engines expose aussi Hexora Q40 (8081)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-engines-'));
  const store = new JsonStore(dir);
  const originalFetch = globalThis.fetch;
  const harness = createHarness({
    dataDir: dir,
    frontendDir: path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'frontend'),
    adb: { devices: async () => [], available: async () => ({ ok: false, reason: 'test sans adb' }) },
    toolkit: false,
    bridge: false,
  });
  await new Promise((resolve) => harness.server.listen(0, '127.0.0.1', resolve));
  const { port } = harness.server.address();
  const base = `http://127.0.0.1:${port}`;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith(base)) return originalFetch(url, init);
    if (/:(8080|8081|8899)\//.test(u)) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'test-model' }] }) };
    }
    if (/:8766\//.test(u)) return { ok: true, status: 200, text: async () => 'ok' };
    if (/:8790\//.test(u)) return { ok: false, status: 503, text: async () => 'off', json: async () => ({}) };
    return originalFetch(url, init);
  };
  try {
    const data = await (await originalFetch(`${base}/api/engines`)).json();
    const hexora = data.engines.find((e) => e.key === 'hexora');
    assert.ok(hexora, 'Hexora Q40 doit apparaitre dans /api/engines');
    assert.equal(hexora.ok, true);
    assert.match(hexora.baseUrl, /:8081\/v1$/);
    assert.ok(data.engines.find((e) => e.key === 'qwen4'));
    assert.ok(data.engines.find((e) => e.key === 'op15'));
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve) => harness.server.close(resolve));
  }
});

test('DFlash2 v2 conserve refus totaux, rejeux et restaurations dans le flux', async () => {
  const timings = {draft_n:3,draft_n_accepted:0,draft_rollback_rows:3,draft_verify_rows:4,
    draft_zero_steps:1,draft_partial_steps:0,draft_full_steps:0,draft_replay_rows:1,
    draft_checkpoint_restores:1,draft_accounting_version:2};
  const chunks = [`data: ${JSON.stringify({choices:[{delta:{content:'ok'}}],timings})}\n\n`, 'data: [DONE]\n\n'];
  const r = await complete({baseUrl:'http://127.0.0.1:8080/v1',model:'test',stream:true},
    [{role:'user',content:'test'}],[],()=>{},{fetchImpl:async()=>sseResponse(chunks)});
  const m = r.metrics;
  assert.deepEqual([m.draft_accounting_version,m.draft_accepted,m.draft_rollbacks,
    m.draft_verify_rows,m.draft_zero_steps,m.draft_replay_rows,m.draft_checkpoint_restores],
    [2,0,3,4,1,1,1]);
});
