/** Trace multicouche backend : activation par marqueur, spans JSONL, no-op si desactive. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('trace: JSONL spans with parent context, disabled without marker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-trace-'));
  process.env.HEXORA_TRACE_DIR = dir;
  const mod = await import('../src/trace.mjs?t=' + Date.now());
  const { trace, SCHEMA } = mod;
  // Sans marqueur : no-op
  await trace.withAsync('off', { layer: 'BACKEND', phase: 'cpu' }, async () => {
    const s = trace.span('child.off', { layer: 'BACKEND' });
    s.end();
  });
  assert.equal(fs.existsSync(path.join(dir, 'backend.trace.jsonl')), false);
  // Avec marqueur : ecriture + parent_id
  fs.writeFileSync(path.join(dir, 'enabled'), '1');
  await new Promise((r) => setTimeout(r, 300));
  await trace.withAsync('http GET /api/test', {
    layer: 'BACKEND', phase: 'cpu', args: { method: 'GET', path: '/api/test' },
  }, async (outer) => {
    outer.addArgs({ status: 200 });
    await trace.withAsync('nexus.turn', { layer: 'NEXUS', phase: 'cpu' }, async () => {
      const sx = trace.span('moe.process', { layer: 'MOE', phase: 'cpu', args: { rows: 1 } });
      await new Promise((r) => setTimeout(r, 2));
      sx.end();
    });
  });
  trace.close();
  const lines = fs.readFileSync(path.join(dir, 'backend.trace.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  const events = lines.map((l) => JSON.parse(l));
  for (const e of events) {
    assert.equal(e.schema, SCHEMA);
    assert.ok(Number.isFinite(e.ts_ns) && e.dur_ns >= 0);
    assert.ok(['BACKEND', 'NEXUS', 'MOE'].includes(e.layer));
  }
  const byName = Object.fromEntries(events.map((e) => [e.name, e]));
  assert.equal(byName['http GET /api/test'].args.status, 200);
  assert.equal(byName['nexus.turn'].parent_id, byName['http GET /api/test'].span_id);
  assert.equal(byName['moe.process'].parent_id, byName['nexus.turn'].span_id);
  assert.ok(byName['moe.process'].dur_ns >= 1_000_000);
  fs.rmSync(dir, { recursive: true, force: true });
});
