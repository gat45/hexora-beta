import { setTimeout as delay } from 'node:timers/promises';
import { localOutput } from './local-output.mjs';
import fs from 'node:fs';
import { externalFetch } from './netfix.mjs';
import { trace } from './trace.mjs';

/**
 * Fournisseurs d'inference compatibles OpenAI (/v1/chat/completions).
 * - streaming SSE (llama.cpp/OpenAI) ou reponse en bloc (clone MobiInfer 8080) ;
 * - tool_calls natifs si supportsTools, sinon protocole texte TOOL_CALL ;
 * - enable_thinking=false uniquement pour les fournisseurs qui le demandent (Qwen3.5/OP15).
 */
export const DEFAULT_PROVIDERS = {
  qwen4: {
    label: 'Qwen4 35B (MobiInfer 8080)',
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'qwen4-les-hexagon.gguf',
    apiKey: '',
    supportsTools: false,
    supportsVision: true,
    // L'API locale du moteur Qwen4 (fork MobiInfer) ne répond correctement qu'en streaming SSE.
    // Température 0 (greedy) déclenche un blocage du worker : garder 0.6 par défaut.
    stream: true,
    temperature: 0.6,
    thinkingKwarg: false,
    // 1024 jetons de sortie (le contexte Qwen4 est de 16384) : les longues reponses/plans ne sont plus tronques a 768.
    maxTokens: 1024,
  },
  hexora: {
    label: 'Hexora Q40 (qwen4_serve 8081)',
    baseUrl: 'http://127.0.0.1:8081/v1',
    model: 'qwen4-les-hexagon',
    apiKey: '',
    supportsTools: false,
    supportsVision: false,
    stream: false,
    temperature: 0.6,
    thinkingKwarg: false,
    maxTokens: 128,
    // Contrat strict du moteur Hexora NPU/GPU (integration doc: 128 max, 64 Kio, pas de role tool, pas de redirection).
    strictQ40: true,
  },
  op15: {
    label: 'OP15 HTP (Qwen3.5 4B 8899)',
    baseUrl: 'http://127.0.0.1:8899/v1',
    model: 'local',
    apiKey: '',
    supportsTools: true,
    supportsVision: false,
    stream: true,
    thinkingKwarg: true,
    maxTokens: 768,
  },
  custom: {
    label: 'Personnalise (compatible OpenAI)',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'local',
    apiKey: '',
    supportsTools: true,
    supportsVision: false,
    stream: true,
    thinkingKwarg: false,
    maxTokens: 768,
  },
};

export function loadProviders(store) {
  const saved = store.read('providers', {});
  const out = {};
  for (const [key, def] of Object.entries(DEFAULT_PROVIDERS)) {
    out[key] = { ...def, ...(saved[key] || {}) };
  }
  // Cle API locale Qwen (par processus) partagee via fichier prive du backend.
  if (out.qwen4 && !out.qwen4.apiKey && process.env.HEXORA_QWEN_KEY_FILE) {
    try {
      const key = fs.readFileSync(process.env.HEXORA_QWEN_KEY_FILE, 'utf8').trim();
      if (key) out.qwen4.apiKey = key;
    } catch { /* fichier pas encore cree */ }
  }
  return out;
}

export function publicProvider(p) {
  const { apiKey, ...rest } = p;
  return { ...rest, hasApiKey: Boolean(apiKey) };
}

/** Brief d'outil (registre lean, principe ToolFunnel) : le detail complet est obtenu via tool_docs. */
function brief(text, max = 110) {
  const s = String(text || '').trim();
  const first = s.split(/(?<=\.)\s/)[0] || s;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

function toOpenAiTools(tools) {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.id,
      description: brief(t.description, 140),
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(t.params || {}).map(([k, v]) => [k, { type: v.type || 'string', description: v.description || '' }]),
        ),
        required: Object.entries(t.params || {}).filter(([, v]) => v.required).map(([k]) => k),
      },
    },
  }));
}

function toolProtocolPrompt(tools) {
  return [
    'Tu es un agent Android. Tu peux appeler des outils pour agir sur l\'appareil ou la memoire.',
    'Outils disponibles (un par ligne, format: identifiant(parametres) : resume) :',
    ...tools.map((t) => {
      const params = Object.entries(t.params || {})
        .map(([k, v]) => `${k}${v.required ? '*' : ''}:${v.type || 'string'}`)
        .join(', ');
      return `- ${t.id}(${params})${t.confirm ? ' [confirmation]' : ''} : ${brief(t.description)}`;
    }),
    'Pour le detail complet d\'un outil (parametres, usage), appelle tool_docs avec {"tool_id":"..."} avant de l\'utiliser.',
    'Pour appeler un ou plusieurs outils, reponds UNIQUEMENT par une ou plusieurs lignes :',
    'TOOL_CALL identifiant {"param":"valeur"}',
    'Sans texte autour. Sinon reponds normalement en francais, de facon concise.',
  ].join('\n');
}

const TOOL_LINE = /^\s*TOOL_CALL\s+([A-Za-z0-9_]+)\s+(\{.*)$/;
const XML_TOOL_NOISE = /^\s*(?:<\/?tool_call\b|<function=[A-Za-z0-9_]+>|<\/function>|<parameter=[A-Za-z0-9_]+>|<\/parameter>)/;

/** Extrait le premier objet JSON equilibre a partir de text[0] === '{' (respecte les chaines). */
function extractJsonObject(text) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(0, i + 1);
    }
  }
  return null;
}

function normalizeToolArgs(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
}

/** Variantes tolerantes : `TOOL_CALL nom()` et `<function=nom(arg="val")>` (Qwen smalle). */
function parseLooseToolLine(line) {
  const re = /^\s*(?:TOOL_CALL\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)|(?:<|&lt;)function=([A-Za-z0-9_]+)\s*\(([^)]*)\)?\s*(?:>|&gt;)?)\s*$/i;
  const m = String(line || '').match(re);
  if (!m) return null;
  const section = m[1] ? [m[1], m[2] || ''] : [m[3], m[4] || ''];
  const name = section[0];
  const args = {};
  for (const part of String(section[1]).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const kv = part.match(/^\s*([A-Za-z0-9_*\-]+)\s*[:=]+\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))?\s*$/);
    if (!kv) continue;
    const key = kv[1].replace(/[^A-Za-z0-9_]/g, '');
    if (!key) continue;
    args[key] = kv[2] ?? kv[3] ?? kv[4] ?? '';
  }
  return { name, args };
}

export function parsePromptToolCalls(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const calls = [];
  const kept = [];
  let skipXmlNoise = false;
  for (const line of lines) {
    if (skipXmlNoise) {
      if (XML_TOOL_NOISE.test(line)) continue;
      skipXmlNoise = false;
    }
    const m = line.match(TOOL_LINE);
    if (!m) {
      const loose = parseLooseToolLine(line);
      if (loose) {
        calls.push({ id: `call_${calls.length}_${Date.now().toString(36)}`, toolId: loose.name, args: loose.args });
        continue;
      }
      if (XML_TOOL_NOISE.test(line)) continue;
      kept.push(line);
      continue;
    }
    const jsonText = extractJsonObject(m[2]);
    if (!jsonText) {
      kept.push(line);
      continue;
    }
    let args = null;
    try {
      args = normalizeToolArgs(JSON.parse(jsonText));
    } catch {
      args = null;
    }
    if (!args) {
      // ligne mal formee : ignoree comme appel, conservee en texte
      kept.push(line);
      continue;
    }
    calls.push({ id: `call_${calls.length}_${Date.now().toString(36)}`, toolId: m[1], args });
    const trailing = m[2].slice(jsonText.length).trim();
    if (trailing) {
      if (trailing.includes('<tool_call') || XML_TOOL_NOISE.test(trailing)) {
        // Le modele a colle le debut d'un bloc XML apres le JSON : on ignore ce bruit.
        if (!trailing.includes('</tool_call>')) skipXmlNoise = true;
      } else {
        kept.push(trailing);
      }
    }
  }
  // Repli : certains modeles n'emettent que le format XML Qwen (<function=...>).
  if (!calls.length) {
    const cleaned = String(raw || '');
    const xmlCalls = [];
    const fnRe = /<function=([A-Za-z0-9_]+)>([\s\S]*?)(?=<function=|<\/tool_call>|$)/g;
    for (const fm of cleaned.matchAll(fnRe)) {
      const args = {};
      const body = fm[2].replace(/<\/function>/g, '');
      const pRe = /<parameter=([A-Za-z0-9_]+)>\s*([\s\S]*?)\s*<\/parameter>/g;
      for (const pm of body.matchAll(pRe)) args[pm[1]] = pm[2].trim();
      xmlCalls.push({ id: `call_${xmlCalls.length}_${Date.now().toString(36)}`, toolId: fm[1], args });
    }
    if (xmlCalls.length) {
      const rest = cleaned.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '').trim();
      return { content: rest, calls: xmlCalls };
    }
  }
  return { content: kept.join('\n').trim(), calls };
}

function endpointOf(provider) {
  return `${String(provider.baseUrl || '').replace(/\/+$/, '')}/chat/completions`;
}

function hasImageContent(messages) {
  return (Array.isArray(messages) ? messages : []).some((m) =>
    Array.isArray(m.content) && m.content.some((c) => c && c.type === 'image_url'));
}

/** Charge le projecteur vision Qwen4 a la demande via le pont natif (lazy mmproj). */
async function ensureQwenVisionIfNeeded(provider, messages, signal) {
  if (!hasImageContent(messages)) return;
  if (!String(provider?.baseUrl || '').includes(':8080')) return;
  const base = String(process.env.NATIVE_BRIDGE_URL || '').replace(/\/+$/, '');
  if (!base) return;
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.NATIVE_BRIDGE_TOKEN) headers['X-Hexora-Token'] = process.env.NATIVE_BRIDGE_TOKEN;
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(`${base}/qwen/vision/ensure`, {
        method: 'POST', headers, body: '{}', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000),
      });
      const text = (await r.text()).trim();
      if (r.ok && /^vision (deja )?chargee/i.test(text)) return;
      lastErr = new Error(r.ok ? (text.slice(0, 240) || 'reponse vide') : `HTTP ${r.status} ${text.slice(0, 160)}`);
    } catch (e) {
      lastErr = e;
    }
    signal?.throwIfAborted();
    if (attempt === 1) await delay(600, undefined, { signal });
  }
  throw new Error(`Chargement vision Qwen4 impossible apres 2 essais : ${lastErr?.message || 'inconnu'}. Verifie la memoire libre ou relance Qwen4.`);
}

async function callFetch(fetchImpl, url, init) {
  return trace.withAsync(`provider.fetch ${url.includes(':8080') || /127\.0\.0\.1/.test(url) ? 'local' : 'remote'}`, {
    layer: url.includes(':8080') || /127\.0\.0\.1/.test(url) ? 'MOBIINFER' : 'BACKEND',
    phase: 'wait', args: { url: (() => { try { const u = new URL(url); return u.host + u.pathname; } catch { return 'invalid'; } })() },
  }, () => callFetchInner(fetchImpl, url, init));
}
async function callFetchInner(fetchImpl, url, init) {
  try {
    return await fetchImpl(url, init);
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    const cause = e?.cause?.code || e?.cause?.message || e?.message || 'fetch failed';
    const hint = url.includes(':8080')
      ? ' — Qwen4 tourne sur le telephone : adb forward tcp:8080 tcp:8080 puis relance Local API dans MobiInfer Dev.'
      : url.includes(':8899')
        ? ' — OP15 HTP tourne sur le telephone : adb forward tcp:8899 tcp:8899 puis demarre llama-server.'
        : ' — verifie URL/port du fournisseur dans Reglages.';
    throw new Error(`Moteur injoignable (${url}) : ${cause}.${hint}`);
  }
}

/**
 * Distingue un objet JSON valide (y compris `{}`) d'arguments incomplets/illisibles.
 * Un appel avec `ok:false` ne doit jamais etre execute : le modele doit le reemettre.
 */
export function parseArgs(raw) {
  const text = raw == null ? '' : String(raw).trim();
  if (!text && !(raw && typeof raw === 'object')) return { ok: true, args: {} };
  try {
    const obj = raw && typeof raw === 'object' ? raw : JSON.parse(text);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return {
        ok: true,
        args: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])),
      };
    }
    return { ok: false, args: {}, error: 'objet JSON attendu' };
  } catch (e) {
    return { ok: false, args: {}, error: `JSON invalide (${String(e?.message || e).slice(0, 80)})` };
  }
}

function buildToolCall(index, id, name, rawArguments) {
  const parsed = parseArgs(rawArguments);
  const call = { id: id || `call_${index}`, toolId: name, args: parsed.args };
  if (!parsed.ok) {
    call.argsError = parsed.error;
    call.invalidArgs = true;
    call.rawArgs = String(rawArguments ?? '').slice(0, 240);
  }
  return call;
}

/**
 * Appelle le fournisseur. Retourne {content, toolCalls, usage, durationMs, tokensPerSecond}.
 * onDelta(delta) est appele pour chaque fragment de texte.
 */
export async function complete(provider, messages, tools, onDelta = () => {}, opts = {}) {
  return trace.withAsync('provider.complete', {
    layer: 'BACKEND', phase: 'cpu',
    args: { provider: provider.id || provider.name || '', model: provider.model || '', stream: provider.stream === true },
  }, (span) => completeInner(provider, messages, tools, onDelta, opts).then((r) => {
    span.addArgs({
      ...(Number.isFinite(r?.usage?.prompt_tokens) ? { prompt_tokens: r.usage.prompt_tokens } : {}),
      ...(Number.isFinite(r?.usage?.completion_tokens) ? { completion_tokens: r.usage.completion_tokens } : {}),
      ...(Number.isFinite(r?.tokensPerSecond) ? { tps: r.tokensPerSecond } : {}),
    });
    return r;
  }));
}

async function completeInner(provider, messages, tools, onDelta = () => {}, opts = {}) {
  const fetchImpl = opts.fetchImpl || externalFetch;
  const started = Date.now();
  const promptMode = !provider.supportsTools && tools.length > 0;
  let outbound = promptMode
    ? [{ role: 'system', content: toolProtocolPrompt(tools) }, ...messages]
    : messages.slice();

  const strict = provider.strictQ40 === true;
  const minted = strict ? Math.max(1, Math.min(128, Number(provider.maxTokens) || 128)) : (provider.maxTokens || 768);
  const temp = Number(provider.temperature ?? 0.6);
  const qwen4Provider = /:8080\b/.test(String(provider.baseUrl || '')) || /qwen4/i.test(String(provider.model || ''));
  if (!Number.isFinite(temp) || temp < 0 || temp > 2 || (qwen4Provider && temp <= 0)) {
    throw new Error(qwen4Provider
      ? 'Temperature invalide Qwen4 : valeur > 0 et <= 2 requise (0 refuse par le pont).'
      : 'Temperature invalide : valeur entre 0 et 2 requise.');
  }
  if (strict) {
    // Hexora Q40 n'accepte ni role tool ni gros historique : on adapte au lieu de rejeter brutalement.
    outbound = outbound.map((m) => {
      const content = typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.filter((c) => c && c.type === 'text').map((c) => c.text || '').join('\n')
          : String(m.content ?? '');
      if (m.role === 'tool') {
        return { role: 'user', content: `Resultat outil (${m.tool_call_id || 'outil'}): ${content}` };
      }
      return { role: m.role, content };
    });
    if (!outbound.length) outbound = [{ role: 'user', content: '' }];
    if (outbound.length > 128) {
      const head = outbound[0]?.role === 'system' ? [outbound[0]] : [];
      outbound = [...head, ...outbound.slice(-(128 - head.length))];
    }
    const payloadBytes = () => Buffer.byteLength(JSON.stringify({
      model: provider.model || 'local', messages: outbound, max_tokens: minted, temperature: temp,
    }), 'utf8');
    while (payloadBytes() > 65536 && outbound.length > 1) {
      const drop = outbound[0]?.role === 'system' ? 1 : 0;
      if (drop >= outbound.length - 1) break;
      outbound.splice(drop, 1);
    }
    while (payloadBytes() > 65536) {
      let idx = -1;
      let best = 0;
      for (let i = 0; i < outbound.length; i++) {
        const n = String(outbound[i].content || '').length;
        if (n > best) { best = n; idx = i; }
      }
      if (idx < 0 || best <= 64) break;
      const cut = Math.max(64, Math.floor(best * 0.7));
      outbound[idx] = { ...outbound[idx], content: String(outbound[idx].content).slice(0, cut) };
    }
    if (payloadBytes() > 65536) throw new Error('Contrat Hexora Q40 : charge > 65536 octets apres troncature.');
  }
  const body = {
    model: provider.model || 'local',
    messages: outbound,
    max_tokens: minted,
    temperature: temp,
  };
  if (provider.supportsTools && tools.length) {
    body.tools = toOpenAiTools(tools);
    body.tool_choice = 'auto';
  }
  if (provider.thinkingKwarg) body.chat_template_kwargs = { enable_thinking: false };
  if (provider.extraBody && typeof provider.extraBody === 'object') {
    if (strict && Object.keys(provider.extraBody).length) throw new Error('Contrat Hexora Q40 : extraBody interdit.');
    Object.assign(body, provider.extraBody);
  }
  if (strict && (body.max_tokens > 128 || Buffer.byteLength(JSON.stringify(body), 'utf8') > 65536 ||
      body.tools || body.messages.some(m => m.role === 'tool'))) {
    throw new Error('Contrat Hexora Q40 : charge finale invalide.');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;

  opts.signal?.throwIfAborted();
  await ensureQwenVisionIfNeeded(provider, outbound, opts.signal);
  opts.signal?.throwIfAborted();
  const local = qwen4Provider || /:8899\b/.test(provider.baseUrl || '') || strict;
  const filter = local ? localOutput() : null;

  let content = '';
  let nativeCalls = [];
  let usage = null;
  let timingTps = null;
  let finishReason = null;
  let decodeTps = null;
  let prefillTps = null;
  let ttftMs = null;
  let lastTimings = null;
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const streamStart = clock();
  const pos = (n) => (n !== null && n !== undefined && Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
  const num = (n) => (n !== null && n !== undefined && Number.isFinite(Number(n)) ? Number(n) : null);

  if (provider.stream && !strict) {
    const streamBody = JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } });
    let res = await callFetch(fetchImpl, endpointOf(provider), {
      method: 'POST', headers, body: streamBody, signal: opts.signal,
    });
    if (opts.retry503 !== false && res.status === 503) {
      const firstErr = await res.text().catch(() => '');
      if (/Memory safety limit|Shared MoE prefill pool|retry|temporar|indisponible/i.test(firstErr)) {
        await delay(1800, undefined, { signal: opts.signal });
        res = await callFetch(fetchImpl, endpointOf(provider), {
          method: 'POST', headers, body: streamBody, signal: opts.signal,
        });
        if (!res.ok || !res.body) {
          const errText = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status} : ${errText.slice(0, 300)}`);
        }
      } else {
        throw new Error(`HTTP 503 : ${firstErr.slice(0, 300)}`);
      }
    }
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} : ${errText.slice(0, 300)}`);
    }
    if (res.status === 206) {
      await res.body.cancel().catch(() => {});
      throw new Error('Flux SSE partiel (HTTP 206)');
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const cancel = () => { reader.cancel().catch(() => {}); };
    opts.signal?.addEventListener('abort', cancel, { once: true });
    function publish(text) {
      if (!text) return;
      if (ttftMs === null && text.trim()) ttftMs = Math.round(clock() - streamStart);
      content += text;
      onDelta(text);
    }
    let buffer = '';
    let sawDone = false;
    const callsByIndex = new Map();
    try {
      outer: for (;;) {
        opts.signal?.throwIfAborted();
        const { value, done } = await reader.read();
        opts.signal?.throwIfAborted();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        if (buffer.length > 2_000_000 || lines.some(line => line.length > 2_000_000))
          throw new Error('Flux SSE : trame trop volumineuse');
        for (let li = 0; li < lines.length; li++) {
          opts.signal?.throwIfAborted();
          const line = lines[li];
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;
          if (payload === '[DONE]') {
            for (let ri = li + 1; ri < lines.length; ri++) {
              if (lines[ri].trim()) throw new Error('Flux SSE : donnees apres [DONE]');
            }
            sawDone = true;
            break outer;
          }
          let chunk;
          try {
            chunk = JSON.parse(payload);
          } catch {
            throw new Error('Flux SSE JSON invalide');
          }
          if (!chunk || typeof chunk !== 'object' || chunk.error)
            throw new Error('Erreur moteur dans le flux SSE');
          if (chunk.usage) usage = chunk.usage;
          const t = chunk.timings || {};
          if (Object.keys(t).length) lastTimings = t;
          const d = pos(t.predicted_per_second ?? chunk.tokens_per_second);
          if (d !== null) { decodeTps = d; timingTps = d; }
          const p = pos(t.prompt_per_second) ?? (pos(t.prompt_n) && pos(t.prompt_ms) ? 1000 * pos(t.prompt_n) / pos(t.prompt_ms) : null);
          if (p !== null) prefillTps = p;
          if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (typeof delta.content === 'string' && delta.content) {
            publish(filter ? filter.push(delta.content) : delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const acc = callsByIndex.get(idx) || { id: '', name: '', arguments: '' };
              if (tc.id) acc.id = tc.id;
              if (tc.function?.name) acc.name += tc.function.name;
              if (tc.function?.arguments) acc.arguments += tc.function.arguments;
              callsByIndex.set(idx, acc);
            }
          }
        }
      }
      if (!sawDone) throw new Error('Flux SSE incomplet : marqueur [DONE] absent');
      buffer += decoder.decode();
      if (buffer.trim()) throw new Error('Flux SSE tronque : fragment sans fin de ligne');
      if (filter) publish(filter.finish());
    } finally {
      opts.signal?.removeEventListener('abort', cancel);
      cancel();
      reader.releaseLock();
    }
    nativeCalls = [...callsByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, c]) => c.name)
      .map(([idx, c]) => buildToolCall(idx, c.id, c.name, c.arguments));
  } else {
    const rawBody = JSON.stringify(body);
    let res = await callFetch(fetchImpl, endpointOf(provider), {
      method: 'POST', headers, body: rawBody, signal: opts.signal,
      ...(strict ? { redirect: 'error' } : {}),
    });
    let raw = await res.text();
    if (opts.retry503 !== false && res.status === 503 && /Memory safety limit|Shared MoE prefill pool|retry|temporar|indisponible/i.test(raw)) {
      await delay(1800, undefined, { signal: opts.signal });
      res = await callFetch(fetchImpl, endpointOf(provider), {
        method: 'POST', headers, body: rawBody, signal: opts.signal,
        ...(strict ? { redirect: 'error' } : {}),
      });
      raw = await res.text();
    }
    if (!res.ok || res.status === 206) throw new Error(`HTTP ${res.status} : ${raw.slice(0, 300)}`);
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`Reponse non JSON : ${raw.slice(0, 200)}`);
    }
    if (json?.error) throw new Error('Erreur moteur dans la réponse JSON');
    const message = json?.choices?.[0]?.message;
    if (!message) throw new Error(`Reponse sans choices/message : ${raw.slice(0, 200)}`);
    finishReason = json.choices?.[0]?.finish_reason || null;
    content = typeof message.content === 'string' ? message.content : '';
    if (filter) content = filter.push(content) + filter.finish();
    usage = json.usage || null;
    if (json.timings && typeof json.timings === 'object') lastTimings = json.timings;
    if (json.timings?.predicted_per_second) {
      timingTps = Number(json.timings.predicted_per_second);
      decodeTps = timingTps;
    }
    if (json.timings) {
      const t = json.timings;
      prefillTps = pos(t.prompt_per_second)
        ?? (pos(t.prompt_n) && pos(t.prompt_ms) ? 1000 * pos(t.prompt_n) / pos(t.prompt_ms) : null);
    }
    if (Array.isArray(message.tool_calls)) {
      nativeCalls = message.tool_calls
        .filter((tc) => tc.function?.name)
        .map((tc, i) => buildToolCall(i, tc.id, tc.function.name, tc.function.arguments));
    }
  }

  let toolCalls = nativeCalls;
  const truncated = finishReason === 'length' || finishReason === 'max_tokens';
  // Une sortie tronquee ne doit jamais produire d'action (arguments potentiellement incomplets).
  if (promptMode && !toolCalls.length && !truncated) {
    const parsed = parsePromptToolCalls(content);
    if (parsed.calls.length) {
      toolCalls = parsed.calls;
      content = parsed.content;
    }
  }
  if (truncated) toolCalls = [];
  if (content && (!provider.stream || strict)) onDelta(content);

  const durationMs = Date.now() - started;
  const streamEnd = clock();
  const tm = lastTimings || {};
  const predictedN = num(tm.predicted_n);
  const predictedMs = pos(tm.predicted_ms);
  const promptN = num(tm.prompt_n);
  const promptMs = pos(tm.prompt_ms);
  // Convention harnais : jetons valides apres rollback = (predicted_n - 1) / predicted_ms.
  const validatedTps = predictedN !== null && predictedN > 1 && predictedMs
    ? (predictedN - 1) * 1000 / predictedMs : null;
  const completionTokens = pos(usage?.completion_tokens) ?? predictedN;
  const endToEndTps = completionTokens && durationMs > 0 ? completionTokens * 1000 / durationMs : null;
  const sseDecodeMs = streamEnd - streamStart - (ttftMs ?? 0);
  const sseTps = provider.stream && !strict && completionTokens && sseDecodeMs > 0
    ? completionTokens * 1000 / sseDecodeMs : null;
  let tokensPerSecond = timingTps;
  if (!tokensPerSecond && usage?.completion_tokens && durationMs > 0) {
    tokensPerSecond = usage.completion_tokens / (durationMs / 1000);
  }
  return { content, toolCalls, usage, durationMs, tokensPerSecond, finishReason, truncated,
    metrics: {
      decode_tps: decodeTps,
      validated_tps: validatedTps,
      sse_tps: sseTps,
      end_to_end_tps: endToEndTps,
      prefill_tps: prefillTps,
      ttft_ms: ttftMs,
      predicted_n: predictedN,
      predicted_ms: predictedMs,
      prompt_n: promptN,
      prompt_ms: promptMs,
      draft_proposals: num(tm.draft_n),
      draft_steps: num(tm.draft_steps),
      draft_accepted: num(tm.draft_n_accepted),
      draft_rollbacks: num(tm.draft_rollback_rows),
      draft_accounting_version: num(tm.draft_accounting_version),
      draft_replay_rows: num(tm.draft_replay_rows),
      draft_checkpoint_restores: num(tm.draft_checkpoint_restores),
      draft_zero_steps: num(tm.draft_zero_steps),
      draft_partial_steps: num(tm.draft_partial_steps),
      draft_full_steps: num(tm.draft_full_steps),
      draft_verify_rows: num(tm.draft_verify_rows),
      draft_verify_rows_max: num(tm.draft_verify_rows_max),
      draft_step_ms: pos(tm.draft_step_ms_avg),
    } };
}
