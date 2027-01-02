import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Trace multilcouche Hexora (schema v1, JSONL).
 * Active uniquement si HEXORA_TRACE_DIR pointe un dossier contenant le
 * marqueur `enabled` (ecrit par les scripts tools/profile).
 * Desactivee, chaque span est un no-op sans allocation notable.
 */
export const SCHEMA = 'hexora.trace.v1';
export const LAYERS = [
  'GENESIS', 'ANDROID', 'VOICE', 'NEXUS', 'BACKEND', 'MOBIINFER',
  'MOE', 'CPU', 'GPU', 'NPU', 'MEMORY', 'STORAGE',
];

const als = new AsyncLocalStorage();
const state = {
  dir: process.env.HEXORA_TRACE_DIR || '',
  file: '',
  fd: null,
  enabled: false,
  lastCheckNs: 0n,
  seq: 1,
};

function nowNs() {
  return process.hrtime.bigint();
}

function refresh() {
  if (!state.dir) return false;
  const now = nowNs();
  if (now - state.lastCheckNs < 250_000_000n) return state.enabled;
  state.lastCheckNs = now;
  try {
    const on = fs.existsSync(path.join(state.dir, 'enabled'));
    if (on && !state.enabled) {
      state.file = path.join(state.dir, 'backend.trace.jsonl');
      try { fs.mkdirSync(state.dir, { recursive: true }); } catch { /* ignore */ }
      try { state.fd = fs.openSync(state.file, 'a', 0o600); } catch { state.fd = null; }
    } else if (!on && state.enabled) {
      state.enabled = false;
      if (state.fd !== null) { try { fs.closeSync(state.fd); } catch { /* ignore */ } state.fd = null; }
      return false;
    }
    state.enabled = on && state.fd !== null;
  } catch {
    state.enabled = false;
  }
  return state.enabled;
}

function parentId() {
  const store = als.getStore();
  return store && store.spanId ? store.spanId : 0;
}

function writeEvent(event) {
  if (state.fd === null) return;
  try {
    fs.writeSync(state.fd, JSON.stringify(event) + '\n', null, 'utf8');
  } catch {
    // Le profiling ne doit jamais casser l'application.
  }
}

const NOOP_SPAN = { id: 0, end() {}, addArgs() {}, setLayer() {} };

function mkSpan(name, meta = {}) {
  if (!refresh()) return NOOP_SPAN;
  const id = state.seq++;
  const tsNs = Number(nowNs());
  const layer = meta.layer || 'BACKEND';
  const phase = meta.phase || 'cpu';
  const args = { ...(meta.args || {}) };
  const base = {
    schema: SCHEMA,
    span_id: id,
    parent_id: parentId(),
    pid: process.pid,
    tid: 0,
    layer,
    phase,
    track: meta.track || '',
    name: String(name),
  };
  let ended = false;
  return {
    id,
    addArgs(extra) { if (extra && typeof extra === 'object') Object.assign(args, extra); },
    setLayer(next) { base.layer = next || base.layer; },
    end(extra) {
      if (ended) return;
      ended = true;
      if (extra && typeof extra === 'object') Object.assign(args, extra);
      const dur = Math.max(0, Number(nowNs()) - tsNs);
      writeEvent({ ...base, ts_ns: tsNs, dur_ns: dur, ph: 'X', args });
    },
  };
}

export const trace = {
  layers: LAYERS,
  enabled: refresh,
  span(name, meta = {}) { return mkSpan(name, meta); },
  instant(name, meta = {}) {
    if (!refresh()) return;
    const layer = meta.layer || 'BACKEND';
    const phase = meta.phase || 'cpu';
    writeEvent({
      schema: SCHEMA, span_id: 0, parent_id: parentId(),
      pid: process.pid, tid: 0, layer, phase, track: meta.track || '',
      name: String(name), ts_ns: Number(nowNs()), dur_ns: 0, ph: 'i',
      args: { ...(meta.args || {}) },
    });
  },
  /** Execute une fonction synchrone ou asynchrone sous un span parent (AsyncLocalStorage). */
  withAsync(name, meta, fn) {
    if (!refresh()) return fn(NOOP_SPAN);
    const span = mkSpan(name, meta);
    const store = { spanId: span.id, parent: als.getStore() };
    return als.run(store, async () => {
      try {
        const result = await fn(span);
        const usage = result && typeof result === 'object' ? {
          ok: true,
          ...(Number.isFinite(result.usage?.prompt_tokens) ? { prompt_tokens: result.usage.prompt_tokens } : {}),
          ...(Number.isFinite(result.usage?.completion_tokens) ? { completion_tokens: result.usage.completion_tokens } : {}),
          ...(Number.isFinite(result.tokensPerSecond) ? { tps: result.tokensPerSecond } : {}),
        } : undefined;
        span.end(usage);
        return result;
      } catch (error) {
        span.end({ ok: false, error: String(error?.message || error).slice(0, 200) });
        throw error;
      }
    });
  },
  withSync(name, meta, fn) {
    if (!refresh()) return fn();
    const span = mkSpan(name, meta);
    const store = { spanId: span.id, parent: als.getStore() };
    try {
      return als.run(store, () => fn(span));
    } catch (error) {
      span.end({ ok: false, error: String(error?.message || error).slice(0, 200) });
      throw error;
    } finally {
      span.end();
    }
  },
  flush() {
    if (state.fd !== null) { try { fs.fsyncSync(state.fd); } catch { /* ignore */ } }
  },
  close() {
    if (state.fd !== null) { try { fs.closeSync(state.fd); } catch { /* ignore */ } state.fd = null; }
    state.enabled = false;
  },
};
