import http from 'node:http';
import './netfix.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from './store.mjs';
import { Adb } from './adb.mjs';
import { ToolRegistry, BUILTIN_APP_CARDS } from './tools.mjs';
import { Agent } from './agent.mjs';
import { trace } from './trace.mjs';
globalThis.__hexoraTrace = trace;
import { collectOp15Status, runTerminal, killProcess } from './op15.mjs';
import { loadProviders, publicProvider, DEFAULT_PROVIDERS } from './providers.mjs';
import { inspectSharedModels, summarizeSharedModels } from './shared-models.mjs';
import { catalogWithState, getDownloadJob, startModelDownload, pauseModelDownload, cancelModelDownload } from './model-download.mjs';
import { addMemory, searchMemory, formatMemoryHits, memoryCoverage, normalizeMemoryItems } from './memory.mjs';
import { samplePlatform, tickPlatform, clearPlatformCache } from './platform.mjs';
import { listAgents, createAgent, updateAgent, deleteAgent, listSkills, createSkill, updateSkill, deleteSkill, getAgent, DEFAULT_AGENT_ID, skillConnectorsAvailable, seedPresets } from './agents.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const FRONTEND_DIR = path.join(ROOT, 'frontend');
const DEFAULT_DATA_DIR = path.join(ROOT, 'data');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req, maxBytes = 8_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks = [];
    req.on('data', (c) => {
      if (rejected) return;
      size += c.length;
      if (size > maxBytes) {
        rejected = true;
        const err = new Error('corps trop volumineux');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (rejected) return;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON invalide'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sseStart(res) {
  const tr = globalThis.__hexoraTrace;
  const span = tr?.span ? tr.span('sse.stream', { layer: 'BACKEND', phase: 'io', args: {} }) : { end() {}, addArgs() {} };
  let frames = 0;
  let bytes = 0;
  res.on?.('close', () => span.end({ status: res.statusCode, frames, bytes }));
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  return (event) => {
    if (res.writableEnded || res.destroyed) return;
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    // Synchronous emitter: bound queued bytes; close rather than drop events or
    // retain arbitrary output when a client stops reading.
    if (res.writableLength + Buffer.byteLength(frame) > 256 * 1024) {
      span.end({ aborted: true, status: res.statusCode, frames, bytes });
      res.destroy();
      return;
    }
    frames += 1;
    bytes += Buffer.byteLength(frame);
    res.write(frame);
  };
}

function sseEnd(res) {
  if (res.writableEnded || res.destroyed) return;
  res.write('data: [DONE]\n\n');
  res.end();
}

/**
 * Construit le harnais complet (backend + service du frontend) sans l'ecouter,
 * pour les tests et le demarrage.
 */
export function oemState(key,s) {
  if(key==='aicore') return {ok:s.state==='AVAILABLE' && s.code===3,
    detail:'ML Kit · '+(s.state || 'État inconnu')+' · génération à vérifier'};
  return {ok:s.directInferenceAvailable===true,
    detail:'AI Unit '+(s.aiunitInstalled?'installée':'non détectée')+
      ' · inférence directe '+(s.directInferenceAvailable?'disponible':'indisponible')+
      ' · ColorOS Traduction '+(s.translateInstalled?'installé':'non détecté')+
      ' · extraction '+(s.translationExtractionAvailable?'disponible':'non confirmée')};
}

export function createHarness(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || DEFAULT_DATA_DIR;
  const store = new JsonStore(dataDir);
  seedPresets(store);
  const adb = options.adb || new Adb({ adb: process.env.ADB || undefined, deviceId: process.env.DEVICE_ID || '' });
  const allowShell = options.allowShell ?? process.env.ALLOW_SHELL === '1';
  const tools = new ToolRegistry({ store, adb, allowShell, dataDir: store.dir, toolkit: options.toolkit !== false });
  const pluginsReady = tools.loadPlugins(path.join(ROOT, 'plugins'));
  const agent = new Agent({ store, tools, completeImpl: options.completeImpl });
  const token = options.token ?? process.env.HARNESS_TOKEN ?? '';
  const frontendDir = options.frontendDir || FRONTEND_DIR;

  const handleHttp = async (req, res) => {
    let pathname = '';
    try {
      const url = new URL(req.url, 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
      const method = req.method || 'GET';
      if (pathname.startsWith('/api/') || pathname === '/mcp') {
        const startedAt = Date.now();
        res.on('finish', () => {
          // Journal d exploitation : methode, route, code, duree (jamais de jeton ni de corps).
          if (pathname === '/api/health' && res.statusCode < 400) return;
          console.log(`[${new Date().toISOString()}] http ${method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
        });
      }

      if (pathname === '/mcp') {
        if (token) {
          const auth = req.headers.authorization || '';
          const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (url.searchParams.get('token') || '');
          if (supplied !== token) return sendJson(res, 401, { error: 'token requis' });
        }
        if (method === 'GET') return sendJson(res, 200, { name: 'hexora-harness', mcp: 'streamable-http', stateless: true, endpoint: '/mcp', protocol: 'JSON-RPC 2.0', spec: '2026-07-28' });
        if (method !== 'POST') return sendJson(res, 405, { error: 'POST JSON-RPC attendu' });
        return await handleMcp(req, res, { tools });
      }

      if (pathname.startsWith('/api/')) {
        // Le retour OAuth vient du navigateur (sans jeton) : il est protege par le parametre state a usage unique.
        const oauthReturn = method === 'GET' && pathname === '/api/gmail/callback';
        if (token && !oauthReturn) {
          const auth = req.headers.authorization || '';
          const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (url.searchParams.get('token') || '');
          if (supplied !== token) return sendJson(res, 401, { error: 'token requis' });
        }
        return await handleApi({ req, res, url, pathname, method, store, tools, agent, adb, token });
      }

      // Fichiers de captures produits par les outils (proteges par le jeton si actif).
      if (pathname.startsWith('/files/screenshots/')) {
        if (token) {
          const auth = req.headers.authorization || '';
          const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (url.searchParams.get('token') || '');
          if (supplied !== token) return sendJson(res, 401, { error: 'token requis' });
        }
        const name = path.basename(pathname);
        const file = path.join(store.dir, 'screenshots', name);
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'fichier introuvable' });
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return fs.createReadStream(file).pipe(res);
      }

      if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { error: 'methode non autorisee' });
      // Frontend statique (SPA : toute route inconnue renvoie index.html).
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let file = path.resolve(frontendDir, rel);
      if (!file.startsWith(path.resolve(frontendDir))) return sendJson(res, 403, { error: 'interdit' });
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(frontendDir, 'index.html');
      const data = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(data);
    } catch (e) {
      console.error(`[${new Date().toISOString()}] error ${req.method || ''} ${pathname || req.url || ''}: ${String(e?.stack || e?.message || e).slice(0, 600)}`);
      if (!res.headersSent) sendJson(res, Number(e?.status) || 500, { error: e.message });
      else if (!res.writableEnded) res.end();
    }
  };

  const handler = (req, res) => {
    let path0 = '/';
    try { path0 = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { /* ignore */ }
    const method0 = req.method || 'GET';
    return trace.withAsync(`http ${method0} ${path0}`, {
      layer: 'BACKEND', phase: 'cpu', args: { method: method0, path: path0 },
    }, async (span) => {
      res.on('finish', () => span.addArgs({ status: res.statusCode }));
      return handleHttp(req, res);
    });
  };
  const server = http.createServer(handler);
  return { server, agent, tools, store, adb, pluginsReady };
}

let op15Cache = { at: 0, data: null };
let healthCache = { at: 0, val: null };

async function handleApi({ req, res, url, pathname, method, store, tools, agent, adb, token }) {
  // --- sante ---
  if (method === 'GET' && pathname === '/api/health') {
    const now = Date.now();
    if (!healthCache.val || now - healthCache.at > 1000) {
      const adbState = await adb.available();
      healthCache = { at: now, val: { ok: adbState.ok, reason: adbState.reason, devices: await adb.devices() } };
    }
    return sendJson(res, 200, {
      ok: true,
      node: process.version,
      adb: healthCache.val,
      providers: Object.keys(loadProviders(store)),
      time: Date.now(),
    });
  }

  // --- OP15 : tableau de bord materiel (CPU/NPU/RAM/GPU/charge/temperature/root) + terminal ---
  if (method === 'GET' && pathname === '/api/op15/status') {
    const now = Date.now();
    if (op15Cache.data && now - op15Cache.at < 3000) return sendJson(res, 200, op15Cache.data);
    try {
      const data = await collectOp15Status(adb);
      op15Cache = { at: Date.now(), data };
      return sendJson(res, 200, data);
    } catch (e) {
      return sendJson(res, 503, { error: `OP15 indisponible : ${e.message}` });
    }
  }
  if (method === 'POST' && pathname === '/api/op15/terminal') {
    const body = await readJson(req);
    try {
      const out = await runTerminal(adb, body.cmd, body.root === true);
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && pathname === '/api/op15/kill') {
    const body = await readJson(req);
    try {
      const out = await killProcess(adb, body.pid, body.name);
      op15Cache = { at: 0, data: null };
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // --- miroir ecran telephone (capture PNG a la demande, affichee en boucle par le frontend) ---
  if (method === 'GET' && pathname === '/api/screen/frame') {
    try {
      const png = await adb.screencap();
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': png.length });
      return res.end(png);
    } catch (e) {
      return sendJson(res, 503, { error: `Capture indisponible : ${e.message}` });
    }
  }

  // --- etat des moteurs (MobiInfer Qwen4, OP15 HTP, OP15 Toolkit, ponts Android) ---
  if (method === 'GET' && pathname === '/api/engines') {
    const providers = loadProviders(store);
    const engines = [];
    for (const key of ['qwen4', 'hexora', 'op15']) {
      const p = providers[key];
      const startedAt = Date.now();
      try {
        const headers = p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {};
        const r = await fetch(`${String(p.baseUrl).replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(2500) });
        const txt = await r.text();
        let models = [];
        try { models = (JSON.parse(txt).data || []).map((m) => m.id); } catch {}
        engines.push({
          key, label: p.label || key, kind: 'engine',
          ok: r.ok, status: r.status, latencyMs: Date.now() - startedAt, baseUrl: p.baseUrl,
          detail: r.ok ? `modèle ${models.join(', ') || p.model}` : txt.slice(0, 140),
        });
      } catch (e) {
        const optional = key === 'hexora' || key === 'op15';
        const code = e?.cause?.code || e?.message || 'injoignable';
        engines.push({
          key, label: p.label || key, kind: 'engine', optional,
          ok: false, latencyMs: Date.now() - startedAt, baseUrl: p.baseUrl,
          detail: optional ? `non lancé (optionnel) — ${code}` : code,
        });
      }
    }
    const tkUrl = (process.env.OP15_TOOLKIT_URL || 'http://127.0.0.1:8766').replace(/\/+$/, '');
    try {
      const r = await fetch(`${tkUrl}/health`, { signal: AbortSignal.timeout(1500) });
      engines.push({ key: 'op15_toolkit', label: 'OP15 Toolkit (API 8766)', kind: 'oem', ok: r.ok, detail: `HTTP ${r.status}`, baseUrl: tkUrl });
    } catch (e) {
      engines.push({ key: 'op15_toolkit', label: 'OP15 Toolkit (API 8766)', kind: 'oem', ok: false, detail: 'injoignable — lance l app OP15 Toolkit pour activer son API', baseUrl: tkUrl });
    }
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    const bridgeH = () => (process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {});
    try {
      const r = await fetch(`${bridge}/qwen/telemetry`, { headers: bridgeH(), signal: AbortSignal.timeout(1200) });
      if (r.ok) {
        const tel = await r.json();
        const gpuLabel = tel?.gpu?.label;
        const q = engines.find((e) => e.key === 'qwen4');
        if (q && gpuLabel) q.detail = `${q.detail} — Configuration GPU (activité non vérifiée) : ${gpuLabel}`;
        if (q && Array.isArray(tel?.debug_env_warnings) && tel.debug_env_warnings.length) {
          q.detail += ` — ${tel.debug_env_warnings[0]}`;
        }
      }
    } catch { /* pont ou telemetry indisponible : pas bloquant */ }
    for (const [key, label, bridgePath] of [
      ['aicore', 'AICore / Gemini Nano', '/aicore/status'],
      ['aiunit', 'AI Unit (com.oplus.aiunit)', '/aiunit/status'],
    ]) {
      try {
        const r = await fetch(bridge+bridgePath,{headers:bridgeH(),signal:AbortSignal.timeout(key==='aicore'?16500:2500)});
        const status = r.ok ? await r.json() : {};
        engines.push({key,label,kind:'on-device',baseUrl:bridge,...oemState(key,status)});
      } catch {
        engines.push({
          key, label, kind: 'on-device', ok: false, baseUrl: bridge,
          detail: `pont natif non joignable (${bridge}) — outils geres par l agent des que l app Android expose ${bridgePath}`,
        });
      }
    }
    try {
      const shared = inspectSharedModels();
      engines.push({
        key: 'mobiinfer_shared', label: 'Modèles partagés MobiInfer (même disque)', kind: 'storage',
        ok: shared.accessible, baseUrl: shared.roots[0]?.path || '',
        detail: shared.accessible
          ? `${summarizeSharedModels(shared)} — lus en root sans copie`
          : (shared.hint || 'dossier des modèles du clone inaccessible'),
      });
    } catch (e) {
      engines.push({ key: 'mobiinfer_shared', label: 'Modèles partagés MobiInfer (même disque)', kind: 'storage', ok: false, detail: e.message });
    }
    return sendJson(res, 200, { engines, adb: await adb.available() });
  }

  // --- modèles MobiInfer partagés (même disque, lecture root sans copie) ---
  if (method === 'GET' && pathname === '/api/shared-models') {
    return sendJson(res, 200, inspectSharedModels());
  }

  // --- catalogue + téléchargement des modèles MobiInfer (ModelScope/HuggingFace, SHA256SUMS) ---
  if (method === 'GET' && pathname === '/api/models/catalog') {
    return sendJson(res, 200, catalogWithState());
  }
  if (method === 'GET' && pathname === '/api/models/download') {
    return sendJson(res, 200, { job: getDownloadJob() });
  }
  if (method === 'POST' && pathname === '/api/models/download') {
    try {
      const body = await readJson(req);
      const job = startModelDownload(String(body.id || ''));
      return sendJson(res, 200, { ok: true, job });
    } catch (e) {
      return sendJson(res, e.status || 400, { error: e.message, code: e.code || 'DOWNLOAD_ERROR' });
    }
  }
  if (method === 'POST' && pathname === '/api/models/download/pause') {
    return sendJson(res, 200, { ok: true, job: pauseModelDownload() });
  }
  if (method === 'POST' && pathname === '/api/models/download/cancel') {
    return sendJson(res, 200, { ok: true, job: cancelModelDownload() });
  }

  // --- fournisseurs ---
  if (method === 'GET' && pathname === '/api/providers') {
    const providers = loadProviders(store);
    return sendJson(res, 200, Object.fromEntries(Object.entries(providers).map(([k, v]) => [k, publicProvider(v)])));
  }
  const provMatch = pathname.match(/^\/api\/providers\/([A-Za-z0-9_-]+)$/);
  if (method === 'POST' && provMatch) {
    const key = provMatch[1];
    if (!DEFAULT_PROVIDERS[key]) return sendJson(res, 404, { error: 'fournisseur inconnu' });
    const body = await readJson(req);
    const saved = store.read('providers', {});
    const current = { ...DEFAULT_PROVIDERS[key], ...(saved[key] || {}) };
    const allowed = ['label', 'baseUrl', 'model', 'apiKey', 'supportsTools', 'supportsVision', 'stream', 'thinkingKwarg', 'maxTokens'];
    for (const field of allowed) {
      if (body[field] !== undefined) current[field] = body[field];
    }
    if (typeof current.maxTokens !== 'number' || current.maxTokens < 1) current.maxTokens = 768;
    saved[key] = current;
    store.write('providers', saved);
    return sendJson(res, 200, publicProvider(current));
  }
  const provTestMatch = pathname.match(/^\/api\/providers\/([A-Za-z0-9_-]+)\/test$/);
  if (method === 'POST' && provTestMatch) {
    const providers = loadProviders(store);
    const p = providers[provTestMatch[1]];
    if (!p) return sendJson(res, 404, { error: 'fournisseur inconnu' });
    const startedAt = Date.now();
    try {
      const resModels = await fetch(`${String(p.baseUrl).replace(/\/+$/, '')}/models`, {
        headers: p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : undefined,
        signal: AbortSignal.timeout(4000),
      });
      const txt = (await resModels.text()).slice(0, 400);
      return sendJson(res, 200, {
        ok: resModels.ok,
        status: resModels.status,
        latencyMs: Date.now() - startedAt,
        body: txt,
        endpoint: p.baseUrl,
      });
    } catch (e) {
      const cause = e?.cause?.code || e?.message || 'fetch failed';
      return sendJson(res, 200, { ok: false, status: 0, latencyMs: Date.now() - startedAt, error: cause, endpoint: p.baseUrl });
    }
  }

  // --- agents & competences (skills) ---
  if (method === 'GET' && pathname === '/api/agents') return sendJson(res, 200, listAgents(store));
  if (method === 'POST' && pathname === '/api/agents') {
    try { return sendJson(res, 201, createAgent(store, await readJson(req))); }
    catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
  }
  const agentMatch = pathname.match(/^\/api\/agents\/([A-Za-z0-9_-]+)$/);
  if (agentMatch) {
    const id = agentMatch[1];
    if (method === 'PATCH' || method === 'PUT') {
      try {
        const updated = updateAgent(store, id, await readJson(req));
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'agent introuvable' });
      } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
    }
    if (method === 'DELETE') {
      try { return deleteAgent(store, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'agent introuvable' }); }
      catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
    }
  }
  if (method === 'GET' && pathname === '/api/skills') return sendJson(res, 200, listSkills(store));
  if (method === 'POST' && pathname === '/api/skills') {
    try { return sendJson(res, 201, createSkill(store, await readJson(req))); }
    catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
  }
  const skillMatch = pathname.match(/^\/api\/skills\/([A-Za-z0-9_-]+)$/);
  if (skillMatch) {
    const id = skillMatch[1];
    if (method === 'PATCH' || method === 'PUT') {
      try {
        const updated = updateSkill(store, id, await readJson(req));
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'competence introuvable' });
      } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
    }
    if (method === 'DELETE') return deleteSkill(store, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'competence introuvable' });
  }

  // --- sessions ---
  if (method === 'GET' && pathname === '/api/sessions') {
    return sendJson(res, 200, agent.listSessions());
  }
  if (method === 'POST' && pathname === '/api/sessions') {
    const body = await readJson(req);
    const ag = body.agentId ? getAgent(store, body.agentId) : null;
    const session = agent.createSession({
      provider: body.provider || ag?.provider || 'qwen4',
      title: body.title || 'Nouvelle conversation',
      agentId: ag ? ag.id : (body.agentId || DEFAULT_AGENT_ID),
      mode: body.mode || ag?.mode,
    });
    return sendJson(res, 201, session);
  }
  const agentSessionMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/agent$/);
  if (method === 'POST' && agentSessionMatch) {
    const body = await readJson(req);
    return agent.setAgent(agentSessionMatch[1], body.agentId)
      ? sendJson(res, 200, { ok: true, agentId: body.agentId })
      : sendJson(res, 400, { error: 'session ou agent invalide' });
  }
  const skillsSessionMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/skills$/);
  if (skillsSessionMatch) {
    if (method === 'GET') {
      const s = agent.getSession(skillsSessionMatch[1]);
      return s ? sendJson(res, 200, { activeSkillIds: Array.isArray(s.activeSkillIds) ? s.activeSkillIds : [] }) : sendJson(res, 404, { error: 'session introuvable' });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const r = agent.setSkills(skillsSessionMatch[1], body.ids ?? body.activeSkillIds ?? []);
      return r ? sendJson(res, 200, { ok: true, ...r }) : sendJson(res, 404, { error: 'session introuvable' });
    }
  }
  const sessionMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)$/);
  if (sessionMatch) {
    const id = sessionMatch[1];
    if (method === 'GET') {
      const s = agent.getSession(id);
      return s ? sendJson(res, 200, s) : sendJson(res, 404, { error: 'session introuvable' });
    }
    if (method === 'DELETE') {
      return agent.deleteSession(id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'session introuvable' });
    }
  }
  const modelMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/model$/);
  if (method === 'POST' && modelMatch) {
    const body = await readJson(req);
    return agent.setModel(modelMatch[1], body.provider)
      ? sendJson(res, 200, { ok: true, provider: body.provider })
      : sendJson(res, 400, { error: 'session ou fournisseur invalide' });
  }
  const sseRun = async (fn) => {
    const emit = sseStart(res);
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      await trace.withAsync('nexus.sseRun', { layer: 'NEXUS', phase: 'cpu', args: {} }, () => fn(emit, ac.signal));
    } catch (e) {
      if (!ac.signal.aborted) emit({ type: 'error', message: String(e?.message || e) });
    } finally {
      // Toujours terminer par [DONE], y compris sur exception/abort, pour que le frontende sorte proprement.
      sseEnd(res);
    }
  };
  const msgMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/messages$/);
  if (method === 'POST' && msgMatch) {
    const body = await readJson(req);
    return sseRun((emit, signal) => agent.runMessage(msgMatch[1], body.text, emit, { provider: body.provider, image: body.image, mode: body.mode, deadlineMs: body.deadline_ms, signal }));
  }
  const confirmMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/confirm$/);
  if (method === 'POST' && confirmMatch) {
    const body = await readJson(req);
    return sseRun((emit, signal) => agent.confirm(confirmMatch[1], body.approve === true, emit, { signal }));
  }
  const regenMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/regenerate$/);
  if (method === 'POST' && regenMatch) {
    return sseRun((emit, signal) => agent.regenerate(regenMatch[1], emit, { signal }));
  }
  const editMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/edit$/);
  if (method === 'POST' && editMatch) {
    const body = await readJson(req);
    return sseRun((emit, signal) => agent.editMessage(editMatch[1], Number(body.index), body.text, emit, { signal }));
  }
  if (method === 'POST' && pathname === '/api/sessions/confirm') {
    const body = await readJson(req);
    return sseRun((emit, signal) => agent.confirm(body.sessionId, body.approve === true, emit, { signal }));
  }
  // Plan-and-execute : edition/replanification du plan stocke hors prompt.
  const planMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/plan$/);
  if (method === 'POST' && planMatch) {
    const body = await readJson(req);
    if (agent.isSessionActive(planMatch[1])) return sendJson(res, 409, { error: 'session en cours' });
    const s = agent.getSession(planMatch[1]);
    if (!s) return sendJson(res, 404, { error: 'session introuvable' });
    const plan = agent.setPlan(s, body.steps ?? body.plan ?? body.text ?? [], body.note || '');
    agent.addTrace(s, { type: 'plan_update', steps: plan.length, source: 'ui' });
    if (!agent.save(s)) return sendJson(res, 409, { error: "session modifiée" });
    return sendJson(res, 200, { ok: true, plan });
  }

  // --- missions / automatisations / routines ---
  if (method === 'GET' && pathname === '/api/automations') {
    return sendJson(res, 200, store.read('automations', []));
  }
  if (method === 'POST' && pathname === '/api/automations') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    const prompt = String(body.prompt || '').trim();
    const intervalMinutes = Math.max(1, Number(body.intervalMinutes) || 60);
    if (!name || !prompt) return sendJson(res, 400, { error: 'name et prompt requis' });
    const list = store.read('automations', []);
    const rec = {
      id: `a_${Date.now().toString(36)}`,
      name,
      prompt,
      provider: body.provider || 'qwen4',
      intervalMinutes,
      enabled: body.enabled !== false,
      requireApproval: body.requireApproval !== false,
      silent: body.silent === true,
      notify: body.notify !== false,
      state: 'idle',
      pendingApproval: null,
      createdAt: Date.now(),
      nextRunAt: Date.now() + intervalMinutes * 60000,
      lastRunAt: null,
      lastResult: '',
      lastStatus: '',
      lastError: '',
    };
    list.push(rec);
    store.write('automations', list);
    return sendJson(res, 201, rec);
  }
  const autoValidateMatch = pathname.match(/^\/api\/automations\/([A-Za-z0-9_-]+)\/validate$/);
  if (method === 'POST' && autoValidateMatch) {
    const body = await readJson(req);
    const list = store.read('automations', []);
    const a = list.find((x) => x.id === autoValidateMatch[1]);
    if (!a) return sendJson(res, 404, { error: 'automatisation introuvable' });
    const pending = a.pendingApproval;
    if (!pending) return sendJson(res, 409, { error: 'aucune execution en attente de validation' });
    if (body.approve !== true) {
      a.pendingApproval = null;
      a.lastRunAt = Date.now();
      a.lastResult = 'Execution refusee par l utilisateur';
      store.write('automations', list);
      return sendJson(res, 200, { ok: true, refused: true });
    }
    a.pendingApproval = null;
    store.write('automations', list);
    const result = await runAutomationNow({ store, agent }, a.id);
    return result ? sendJson(res, 200, result) : sendJson(res, 404, { error: 'automatisation introuvable' });
  }
  const autoMatch = pathname.match(/^\/api\/automations\/([A-Za-z0-9_-]+)$/);
  if (autoMatch && (method === 'POST' || method === 'DELETE')) {
    const list = store.read('automations', []);
    const idx = list.findIndex((a) => a.id === autoMatch[1]);
    if (idx < 0) return sendJson(res, 404, { error: 'automatisation introuvable' });
    if (method === 'DELETE') {
      list.splice(idx, 1);
      store.write('automations', list);
      return sendJson(res, 200, { ok: true });
    }
    const body = await readJson(req);
    const a = list[idx];
    if (body.enabled !== undefined) a.enabled = Boolean(body.enabled);
    if (body.name !== undefined && String(body.name).trim()) a.name = String(body.name).trim();
    if (body.prompt !== undefined && String(body.prompt).trim()) a.prompt = String(body.prompt).trim();
    if (body.intervalMinutes !== undefined) a.intervalMinutes = Math.max(1, Number(body.intervalMinutes) || a.intervalMinutes);
    if (body.provider !== undefined && loadProviders(store)[body.provider]) a.provider = body.provider;
    if (body.requireApproval !== undefined) a.requireApproval = Boolean(body.requireApproval);
    if (body.silent !== undefined) a.silent = Boolean(body.silent);
    if (body.notify !== undefined) a.notify = Boolean(body.notify);
    if (body.runNow) {
      a.nextRunAt = 0;
    }
    store.write('automations', list);
    return sendJson(res, 200, a);
  }
  const autoRunMatch = pathname.match(/^\/api\/automations\/([A-Za-z0-9_-]+)\/run$/);
  if (method === 'POST' && autoRunMatch) {
    const result = await runAutomationNow({ store, agent }, autoRunMatch[1]);
    return result ? sendJson(res, 200, result) : sendJson(res, 404, { error: 'automatisation introuvable' });
  }

  // --- plateforme : DeviceModel + politique + self-care borne ---
  if (method === 'GET' && pathname === '/api/platform/state') {
    return sendJson(res, 200, await samplePlatform({ force: url.searchParams.get('force') === '1' }));
  }
  if (method === 'POST' && pathname === '/api/platform/tick') {
    return sendJson(res, 200, await tickPlatform({ force: true }));
  }
  if (method === 'GET' && pathname === '/api/debug/mem') {
    const mem = process.memoryUsage();
    const sessions = store.read('sessions', {});
    const list = sessions && typeof sessions === 'object' ? Object.values(sessions) : [];
    return sendJson(res, 200, {
      time: Date.now(), uptimeSec: Math.round(process.uptime()),
      rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, arrayBuffers: mem.arrayBuffers,
      sessions: list.length,
      totalMessages: list.reduce((n, s) => n + (Array.isArray(s.messages) ? s.messages.length : 0), 0),
      episodes: (store.read('episodes', []) || []).length,
      procedures: (store.read('procedures', []) || []).length,
      automations: (store.read('automations', []) || []).length,
    });
  }
  // --- procedures / macros rejouables sans LLM (ExecDroid light) ---
  if (method === 'GET' && pathname === '/api/procedures') {
    return sendJson(res, 200, store.read('procedures', []));
  }
  const procRunMatch = pathname.match(/^\/api\/procedures\/([A-Za-z0-9_-]+)\/run$/);
  if (method === 'POST' && procRunMatch) {
    const body = await readJson(req).catch(() => ({}));
    return sseRun((emit, signal) => agent.runProcedure(procRunMatch[1], emit, { sessionId: body.sessionId, provider: body.provider, confirmSensitive: body.approve === true, signal }));
  }
  const procReplayMatch = pathname.match(/^\/api\/procedures\/([A-Za-z0-9_-]+)\/replay$/);
  if (method === 'POST' && procReplayMatch) {
    const body = await readJson(req).catch(() => ({}));
    const events = [];
    try {
      const result = await agent.runProcedure(procReplayMatch[1], (e) => events.push(e), { sessionId: body.sessionId, provider: body.provider, confirmSensitive: body.approve === true });
      if (!result) return sendJson(res, 404, { ok: false, error: 'macro introuvable', events: events.slice(-30) });
      return sendJson(res, 200, { ...result, events: events.slice(-30) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e?.message || e), events: events.slice(-30) });
    }
  }

  // --- policy allowlist packages ---
  if (method === 'GET' && pathname === '/api/policy/packages') {
    return sendJson(res, 200, tools.policy());
  }
  if (method === 'POST' && pathname === '/api/policy/packages') {
    const body = await readJson(req);
    try { return sendJson(res, 200, tools.setPolicy(body)); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (method === 'POST' && pathname === '/api/policy/cdp/test') {
    try { return sendJson(res, 200, { ok: true, url: tools.policy().cdpUrl, tabs: await tools.cdpTabs() }); }
    catch (e) { return sendJson(res, 200, { ok: false, url: tools.policy().cdpUrl, error: e.message }); }
  }

  // --- outils ---
  if (method === 'GET' && pathname === '/api/tools') {
    await tools.refreshToolkit().catch(() => {});
    return sendJson(res, 200, await tools.list());
  }
  if (method === 'POST' && pathname === '/api/toolkit/refresh') {
    const count = await tools.refreshToolkit(true);
    return sendJson(res, 200, { ok: true, count });
  }
  const toolMatch = pathname.match(/^\/api\/tools\/([A-Za-z0-9_-]+)$/);
  if (method === 'POST' && toolMatch) {
    const body = await readJson(req);
    let ok = false;
    if (body.enabled !== undefined) ok = tools.setEnabled(toolMatch[1], Boolean(body.enabled)) || ok;
    if (body.pinned !== undefined) ok = tools.setPinned(toolMatch[1], Boolean(body.pinned)) || ok;
    return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'outil inconnu' });
  }
  if (method === 'GET' && pathname === '/api/tools/journal') {
    return sendJson(res, 200, tools.journal());
  }
  if (method === 'DELETE' && pathname === '/api/tools/journal') {
    tools.clearJournal();
    return sendJson(res, 200, { ok: true });
  }

  // --- cartes d'applications (Droidrun app cards) ---
  if (method === 'GET' && pathname === '/api/app-cards') {
    const custom = store.read('app_cards', {});
    const merged = {};
    for (const [k, v] of Object.entries({ ...BUILTIN_APP_CARDS, ...custom })) {
      merged[k] = { package: k, note: v, builtin: !(k in custom) && k in BUILTIN_APP_CARDS };
    }
    return sendJson(res, 200, Object.values(merged).sort((a, b) => a.package.localeCompare(b.package)));
  }
  if (method === 'POST' && pathname === '/api/app-cards') {
    const body = await readJson(req);
    const pkg = String(body.package || '').trim();
    const note = String(body.note || '').trim();
    if (!pkg || !note) return sendJson(res, 400, { error: 'package et note requis' });
    const cards = store.read('app_cards', {});
    cards[pkg] = note.slice(0, 2000);
    store.write('app_cards', cards);
    return sendJson(res, 201, { package: pkg, note: cards[pkg], builtin: false });
  }
  const cardMatch = pathname.match(/^\/api\/app-cards\/([^/]+)$/);
  if (method === 'DELETE' && cardMatch) {
    const pkg = decodeURIComponent(cardMatch[1]);
    const cards = store.read('app_cards', {});
    delete cards[pkg];
    store.write('app_cards', cards);
    return sendJson(res, 200, { ok: true });
  }

  // --- OCR on-device via le pont natif de l'app (ML Kit Text Recognition, sans OP15) ---
  if (method === 'POST' && pathname === '/api/ocr') {
    const body = await readJson(req);
    const image = String(body.image || body.imageBase64 || '');
    if (!image) return sendJson(res, 400, { ok: false, error: 'image requise' });
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    try {
      const r = await fetch(`${bridge}/ocr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {}),
        },
        body: JSON.stringify({ imageBase64: image }),
        signal: AbortSignal.timeout(30000),
      });
      const txt = await r.text();
      if (!r.ok) throw new Error(`pont natif HTTP ${r.status}: ${txt.slice(0, 200)}`);
      return sendJson(res, 200, { ok: true, text: txt });
    } catch (e) {
      return sendJson(res, 503, { ok: false, error: e.message });
    }
  }

  // --- STT natif via le pont (SpeechRecognizer Android) pour le bouton micro ---
  if (method === 'POST' && pathname === '/api/oem/listen') {
    const body = await readJson(req);
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    const timeout = Math.max(1500, Math.min(30000, Number(body.timeout_ms) || 6000));
    try {
      const r = await fetch(`${bridge}/oem/listen`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {}),
        },
        body: JSON.stringify({ timeout_ms: timeout, language: body.language || 'fr-FR' }),
        signal: AbortSignal.timeout(timeout + 8000),
      });
      const txt = (await r.text()).trim();
      if (!r.ok) return sendJson(res, 502, { ok: false, error: `pont natif HTTP ${r.status}`, text: txt });
      const bad = /^(Erreur|Permission micro|Reconnaissance vocale|Aucune parole)/i.test(txt);
      return sendJson(res, 200, { ok: !bad, text: txt, error: bad ? txt : '' });
    } catch (e) {
      return sendJson(res, 503, { ok: false, error: `STT indisponible : ${e.message}`, text: '' });
    }
  }

  // --- TTS natif via le pont : la WebView Android n'expose pas speechSynthesis ---
  if (method === 'POST' && pathname === '/api/oem/speak') {
    const body = await readJson(req);
    const text = String(body.text || '').trim().slice(0, 1200);
    if (!text) return sendJson(res, 400, { ok: false, error: 'texte vide' });
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    try {
      const r = await fetch(`${bridge}/oem/speak`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {}),
        },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(200000),
      });
      const txt = (await r.text()).trim();
      const ok = r.ok && /^Texte lu/.test(txt);
      return sendJson(res, 200, { ok, text: txt, error: ok ? '' : txt });
    } catch (e) {
      return sendJson(res, 503, { ok: false, error: `TTS indisponible : ${e.message}` });
    }
  }

  // --- mode flottant (orbe + panneau commande/micro/TTS) ---
  if (method === 'POST' && pathname === '/api/oem/overlay') {
    const body = await readJson(req);
    const enable = body.enable === true || String(body.enable).toLowerCase() === 'true';
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    try {
      const r = await fetch(`${bridge}/oem/overlay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {}),
        },
        body: JSON.stringify({ enable, expand: body.expand === true || String(body.expand).toLowerCase() === 'true' }),
        signal: AbortSignal.timeout(15000),
      });
      const txt = (await r.text()).trim();
      if (!r.ok) return sendJson(res, 502, { ok: false, error: txt || `pont natif HTTP ${r.status}`, text: txt });
      const active = /\b(actif|active)\b/i.test(txt) && !/Permission|non observee|non confirme|demande/i.test(txt);
      return sendJson(res, 200, { ok: true, active, text: txt });
    } catch (e) {
      return sendJson(res, 503, { ok: false, error: `Mode flottant indisponible : ${e.message}` });
    }
  }

  // --- notes locales : GET/POST /api/notes, DELETE /api/notes/:id ---
  if (method === 'GET' && pathname === '/api/notes') {
    return sendJson(res, 200, store.read('notes', []).slice().reverse());
  }
  if (method === 'POST' && pathname === '/api/notes') {
    const body = await readJson(req);
    const text = String(body.text || '').trim();
    if (!text) return sendJson(res, 400, { error: 'texte vide' });
    const notes = store.read('notes', []);
    const rec = { id: `n_${Date.now().toString(36)}`, text: text.slice(0, 4000), createdAt: Date.now() };
    notes.push(rec);
    store.write('notes', notes);
    return sendJson(res, 201, rec);
  }
  const noteDel = pathname.match(/^\/api\/notes\/([A-Za-z0-9_-]+)$/);
  if (method === 'DELETE' && noteDel) {
    const notes = store.read('notes', []);
    const next = notes.filter((n) => n.id !== noteDel[1]);
    store.write('notes', next);
    return sendJson(res, 200, { ok: true });
  }

  // --- memoire structuree (faits horodates, supersession, provenance, abstention) ---
  if (method === 'GET' && pathname === '/api/memory') {
    const all = normalizeMemoryItems(store.read('memory', []));
    const q = (url.searchParams.get('q') || '').trim();
    const asOf = url.searchParams.get('as_of') || undefined;
    const includeHistory = url.searchParams.get('include_history') === '1' || url.searchParams.get('include_history') === 'true';
    const activeOnly = url.searchParams.get('active') === '1' || url.searchParams.get('active') === 'true';
    const kind = url.searchParams.get('kind') || undefined;
    if (q) {
      const hits = searchMemory(all, q, { asOf, includeHistory, kind });
      return sendJson(res, 200, { hits, coverage: memoryCoverage(all), formatted: formatMemoryHits(hits, { query: q, coverage: memoryCoverage(all), includeHistory }) });
    }
    let filtered = all;
    if (activeOnly) filtered = filtered.filter((m) => m.active !== false && !m.supersededBy);
    if (asOf) {
      const at = Date.parse(asOf);
      if (Number.isFinite(at)) filtered = filtered.filter((m) => m.validFrom <= at && (m.validTo === null || at < m.validTo));
    }
    if (kind) filtered = filtered.filter((m) => m.kind === kind.toLowerCase());
    return sendJson(res, 200, filtered.slice().reverse());
  }
  if (method === 'POST' && pathname === '/api/memory') {
    const body = await readJson(req);
    const text = String(body.text || '').trim();
    if (!text) return sendJson(res, 400, { error: 'texte vide' });
    try {
      const rec = addMemory(store, {
        text,
        key: body.key,
        kind: body.kind || 'fact',
        source: body.source || 'utilisateur',
        validFrom: body.valid_from ?? body.validFrom,
        sessionId: body.session_id ?? body.sessionId,
        subject: body.subject,
        predicate: body.predicate,
        value: body.value,
      });
      return sendJson(res, 201, rec);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }
  const memMatch = pathname.match(/^\/api\/memory\/([A-Za-z0-9_-]+)$/);
  if (method === 'DELETE' && memMatch) {
    const items = store.read('memory', []).filter((m) => m.id !== memMatch[1]);
    store.write('memory', items);
    return sendJson(res, 200, { ok: true });
  }

  // --- Gmail OAuth2 ---
  if (method === 'GET' && pathname === '/api/gmail/status') {
    return sendJson(res, 200, tools.gmail.status());
  }
  if (method === 'POST' && pathname === '/api/gmail/config') {
    const body = await readJson(req);
    const patch = {};
    if (body.clientId !== undefined) patch.clientId = String(body.clientId).trim();
    if (body.clientSecret !== undefined && String(body.clientSecret).trim()) patch.clientSecret = String(body.clientSecret).trim();
    if (body.redirectUri !== undefined && String(body.redirectUri).trim()) patch.redirectUri = String(body.redirectUri).trim();
    tools.gmail.save(patch);
    return sendJson(res, 200, tools.gmail.status());
  }
  if (method === 'GET' && pathname === '/api/gmail/auth') {
    try {
      if (url.searchParams.get('json') === '1') return sendJson(res, 200, { url: tools.gmail.authUrl() });
      res.writeHead(302, { Location: tools.gmail.authUrl() });
      return res.end();
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }
  if (method === 'GET' && pathname === '/api/gmail/callback') {
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    // Avec jeton (app Android), le navigateur externe n'est pas authentifie : page simple au lieu de l'interface.
    const page = (message) => {
      const safe = String(message).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Hexora</title><p>${safe}</p>`);
    };
    try {
      if (!code) throw new Error(url.searchParams.get('error') || 'code OAuth absent');
      await tools.gmail.exchange(code, state);
      if (token) return page('Gmail connecté. Tu peux revenir dans Hexora.');
      res.writeHead(302, { Location: '/?view=engines&gmail=ok' });
      return res.end();
    } catch (e) {
      if (token) return page(`Connexion Gmail échouée : ${e.message}`);
      res.writeHead(302, { Location: `/?view=engines&gmail=error&msg=${encodeURIComponent(e.message)}` });
      return res.end();
    }
  }
  if (method === 'POST' && pathname === '/api/gmail/disconnect') {
    return sendJson(res, 200, tools.gmail.disconnect());
  }

  // --- Connecteurs (surface unifiee : bridge, qwen4, gmail, MCP) ---
  if (method === 'GET' && pathname === '/api/connectors') {
    const list = [];
    const bridgeUrl = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    const bridgeH = process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {};
    let bridgeOk = false, bridgeDetail = '';
    if (tools.useBridge) {
      try {
        const r = await fetch(`${bridgeUrl}/health`, { headers: bridgeH, signal: AbortSignal.timeout(1200) });
        bridgeOk = r.ok;
        bridgeDetail = bridgeOk ? 'pont natif 8790 joignable' : `HTTP ${r.status}`;
      } catch (e) { bridgeDetail = String(e?.cause?.code || e?.message || e).slice(0, 120); }
    } else bridgeDetail = 'pont natif desactive (mode test)';
    list.push({ id: 'bridge', label: 'Bridge natif Android', kind: 'device', ok: bridgeOk, state: bridgeOk ? 'ok' : 'down', detail: bridgeDetail, capabilities: ['android_ui', 'oem', 'root', 'ui_marks'] });
    let qwenOk = false; let qwenDetail = '';
    try {
      const r = await fetch('http://127.0.0.1:8080/health', { signal: AbortSignal.timeout(1200) });
      qwenOk = r.ok && /"status"\s*:\s*"ok"/i.test(await r.text());
      qwenDetail = qwenOk ? 'Qwen4 8080 pret' : `HTTP ${r.status}`;
    } catch (e) { qwenDetail = String(e?.cause?.code || e?.message || e).slice(0, 120); }
    list.push({ id: 'qwen4', label: 'Moteur Qwen4 local', kind: 'engine', ok: qwenOk, state: qwenOk ? 'ok' : 'down', detail: qwenDetail, capabilities: ['chat', 'vision'] });
    let gmail = { connected: false, configured: false };
    try { gmail = tools.gmail.status(); } catch { /* ignore */ }
    list.push({ id: 'gmail', label: 'Connecteur Gmail', kind: 'oauth', ok: Boolean(gmail.connected), state: gmail.connected ? 'connected' : (gmail.configured ? 'configured' : 'off'), detail: gmail.connected ? (gmail.email || 'connecte') : (gmail.configured ? 'configure, non connecte' : 'non configure'), capabilities: ['gmail_search', 'gmail_send'] });
    for (const s of tools.mcpServersStatus()) {
      list.push({ id: `mcp:${s.id}`, label: `MCP · ${s.name}`, kind: 'mcp', ok: !s.error && s.tools.length > 0, state: s.error ? 'error' : (s.tools.length ? 'ok' : 'empty'), detail: s.error || `${s.tools.length} outil(s)`, capabilities: s.tools, serverId: s.id });
    }
    return sendJson(res, 200, { ok: list.every((c) => c.ok || c.kind === 'oauth'), at: Date.now(), connectors: list });
  }

  // --- MCP sortant (serveurs externes) ---
  if (method === 'GET' && pathname === '/api/mcp/servers') {
    await tools.refreshMcp().catch(() => {});
    return sendJson(res, 200, tools.mcpServersStatus());
  }
  if (method === 'POST' && pathname === '/api/mcp/servers') {
    const body = await readJson(req);
    try {
      const rec = await tools.addMcpServer({ name: body.name, url: body.url, headers: body.headers });
      return sendJson(res, 201, rec);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }
  const mcpSrvMatch = pathname.match(/^\/api\/mcp\/servers\/([A-Za-z0-9_-]+)$/);
  if (method === 'DELETE' && mcpSrvMatch) {
    return tools.removeMcpServer(mcpSrvMatch[1]) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'serveur MCP inconnu' });
  }
  const mcpRefreshMatch = pathname.match(/^\/api\/mcp\/servers\/([A-Za-z0-9_-]+)\/refresh$/);
  if (method === 'POST' && mcpRefreshMatch) {
    const r = await tools.mcpRefreshServer(mcpRefreshMatch[1]).catch((e) => ({ error: e.message }));
    return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: 'serveur MCP inconnu' });
  }
  const mcpToolsMatch = pathname.match(/^\/api\/mcp\/servers\/([A-Za-z0-9_-]+)\/tools$/);
  if (method === 'GET' && mcpToolsMatch) {
    const r = tools.mcpServerDetails(mcpToolsMatch[1]);
    return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: 'serveur MCP inconnu' });
  }
  const mcpTestMatch = pathname.match(/^\/api\/mcp\/servers\/([A-Za-z0-9_-]+)\/test$/);
  if (method === 'POST' && mcpTestMatch) {
    const body = await readJson(req).catch(() => ({}));
    try { return sendJson(res, 200, await tools.testMcpTool(mcpTestMatch[1], body.tool, body.args || {})); }
    catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }

  return sendJson(res, 404, { error: `route inconnue : ${method} ${pathname}` });
}

/** Façade MCP (Streamable HTTP, JSON-RPC 2.0) : expose les outils du harnais aux clients MCP. */
async function handleMcp(req, res, { tools }) {
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const id = body?.id ?? null;
  const method = body?.method;
  const ok = (result) => sendJson(res, 200, { jsonrpc: '2.0', id, result });
  const fail = (code, message) => sendJson(res, 200, { jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'notifications/initialized' || (id === null && method?.startsWith('notifications/'))) {
    res.writeHead(202);
    return res.end();
  }
  if (method === 'initialize') {
    return ok({
      // Stateless Streamable HTTP (MCP 2026-07-28) : aucun Mcp-Session-Id requis, handshake optionnel.
      protocolVersion: body.params?.protocolVersion || '2026-07-28',
      capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
      serverInfo: { name: 'hexora-harness', version: '1.1.0' },
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'resources/list') return ok({ resources: [] });
  if (method === 'prompts/list') {
    return ok({ prompts: [
      { name: 'lire_ecran', description: 'Lire l ecran Android et resumer ce qui est affiche' },
      { name: 'resume_mission', description: 'Resumer l etat d une mission/automatisation' },
    ] });
  }
  if (method === 'tools/list') {
    const list = await tools.list();
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const q = String(params.query || '').trim().toLowerCase();
    const rawLimit = Number(params.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : null;
    const offset = Math.max(0, Number(params.cursor) || 0);
    const filtered = list.filter((t) => t.enabled && t.available).filter((t) => !q || `${t.id} ${t.description || ''}`.toLowerCase().includes(q));
    const page = limit ? filtered.slice(offset, offset + limit) : filtered.slice(offset);
    const next = limit && offset + limit < filtered.length ? String(offset + limit) : null;
    return ok({
      tools: page.map((t) => ({
        name: t.id,
        description: t.description + (t.confirm ? ' [action sensible : confirmation utilisateur requise dans l app, non executable via MCP]' : ''),
        annotations: { readOnlyHint: t.actionClass === 'read', destructiveHint: t.confirm === true },
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Object.entries(t.params || {}).map(([k, v]) => [k, { type: v.type || 'string', description: v.description || '' }]),
          ),
          required: Object.entries(t.params || {}).filter(([, v]) => v.required).map(([k]) => k),
        },
      })),
      ...(next ? { nextCursor: next } : {}),
    });
  }
  if (method === 'tools/call') {
    await tools.refreshToolkit().catch(() => {});
    const name = body.params?.name;
    const args = body.params?.arguments && typeof body.params.arguments === 'object' ? body.params.arguments : {};
    const tool = tools.get(name);
    if (!tool) return fail(-32602, `Outil inconnu : ${name}`);
    if (tool.confirm) {
      return ok({
        content: [{
          type: 'text',
          text: `Action sensible (${name}) refusee via MCP : effectue-la depuis l'interface Hexora ou l'agent avec confirmation utilisateur.`,
        }],
        isError: true,
      });
    }
    const clean = { ...args };
    delete clean.__confirmed;
    const t0 = Date.now();
    const result = await tools.execute(name, clean, { mcp: true });
    console.log(`[${new Date().toISOString()}] mcp ${name} ${result.ok ? 'ok' : 'err'} ${Date.now() - t0}ms${result.ok ? '' : ` : ${String(result.text || '').slice(0, 180)}`}`);
    return ok({
      content: [{ type: 'text', text: result.ok ? result.text : `ERREUR: ${result.text}` }],
      isError: !result.ok,
    });
  }
  return fail(-32601, `Methode non supportee : ${method}`);
}

/** Automatisations en cours, par magasin : une generation peut durer plus que la periode du ticker (30 s). */
const runningAutomations = new WeakMap();

/** Applique une mise a jour sur l'etat relu du disque, pour ne pas ecraser une modification concurrente. */
function patchAutomation(store, id, patch) {
  const list = store.read('automations', []);
  const cur = list.find((x) => x.id === id);
  if (!cur) return;
  Object.assign(cur, patch);
  store.write('automations', list);
}

/** Execute une automatisation tout de suite (cree une session dediee, retourne le resume). */
export async function runAutomationNow(harness, id) {
  const { store } = harness;
  const a = store.read('automations', []).find((x) => x.id === id);
  if (!a) return null;
  if (!runningAutomations.has(store)) runningAutomations.set(store, new Set());
  const running = runningAutomations.get(store);
  if (running.has(id)) return { ok: false, busy: true, sessionId: '', text: '', error: 'automatisation deja en cours', pending: false };
  running.add(id);
  try {
    return await executeAutomation(harness, a);
  } finally {
    running.delete(id);
  }
}

async function notifyMission(a, text, isError = false) {
  if (a.notify === false) return;
  if (a.silent === true && !isError) return;
  try {
    const bridge = (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
    await fetch(`${bridge}/oem/notify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.NATIVE_BRIDGE_TOKEN ? { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN } : {}),
      },
      body: JSON.stringify({
        title: `Mission · ${String(a.name || 'Hexora').slice(0, 60)}`,
        text: String(text || (isError ? 'Échec de la mission' : 'Mission terminée')).replace(/\s+/g, ' ').slice(0, 180),
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch { /* notification optionnelle */ }
}

async function executeAutomation({ store, agent }, a) {
  patchAutomation(store, a.id, { state: 'running', lastStatus: 'running', lastError: '' });
  // Purge : conserve au plus 40 sessions d'automatisation (les plus anciennes supprimees).
  try {
    const autoSessions = agent.listSessions().filter((s) => String(s.title || '').startsWith('Auto · ')).sort((x, y) => x.updatedAt - y.updatedAt);
    while (autoSessions.length >= 40) {
      const oldest = autoSessions.shift();
      if (oldest) agent.deleteSession(oldest.id);
    }
  } catch { /* ignore */ }
  const session = agent.createSession({ provider: a.provider || 'qwen4', title: `Auto · ${a.name}` });
  let text = '';
  let error = '';
  let pending = false;
  await agent.runMessage(
    session.id,
    a.prompt,
    (e) => {
      if (e.type === 'text') text += e.text;
      else if (e.type === 'error') error = e.message;
      else if (e.type === 'confirmation') pending = true;
    },
    { provider: a.provider },
  );
  const now = Date.now();
  const lastResult = (error || text || (pending ? 'Action en attente de confirmation' : '')).slice(0, 300);
  const state = error ? 'error' : (pending ? 'waiting_user' : 'idle');
  patchAutomation(store, a.id, {
    lastRunAt: now,
    nextRunAt: now + (a.intervalMinutes || 60) * 60000,
    lastResult,
    lastSessionId: session.id,
    pendingApproval: null,
    state,
    lastStatus: error ? 'error' : (pending ? 'waiting_user' : 'ok'),
    lastError: error ? String(error).slice(0, 200) : '',
  });
  await notifyMission(a, lastResult, Boolean(error || pending));
  return { ok: !error, sessionId: session.id, text: text.slice(0, 1000), error, pending };
}

/** Lance les automatisations dont l'echeance est passee (appele par le ticker ou a la demande). */
export async function runDueAutomations(harness) {
  const list = harness.store.read('automations', []);
  const now = Date.now();
  const due = list.filter((a) => a.enabled && (a.nextRunAt || 0) <= now);
  for (const a of due) {
    try {
      if (a.requireApproval !== false) {
        if (a.pendingApproval) continue;
        patchAutomation(harness.store, a.id, {
          pendingApproval: { requestedAt: now, prompt: a.prompt, provider: a.provider || 'qwen4' },
          nextRunAt: now + (a.intervalMinutes || 60) * 60000,
          lastResult: 'En attente de validation utilisateur',
          lastStatus: 'waiting_user',
          state: 'waiting_user',
        });
        await notifyMission(a, 'En attente de validation utilisateur', true);
        continue;
      }
      await runAutomationNow(harness, a.id);
    } catch (e) {
      console.error(`[automation] ${a.name} : ${e.message}`);
      // Avance l'echeance pour eviter une boucle de retry toutes les 30 s.
      try {
        const now = Date.now();
        patchAutomation(harness.store, a.id, {
          lastRunAt: now,
          nextRunAt: now + (a.intervalMinutes || 60) * 60000,
          lastResult: `Erreur : ${e.message}`.slice(0, 300),
          lastStatus: 'error',
          state: 'error',
          lastError: String(e.message || e).slice(0, 200),
        });
        await notifyMission(a, `Erreur : ${e.message}`, true);
      } catch { /* ignore */ }
    }
  }
  return due.length;
}

/** Reprise au boot du BotRunner : une mission restee 'running' est relancee proprement. */
export function recoverMissions(harness) {
  const list = harness.store.read('automations', []);
  let changed = 0;
  const now = Date.now();
  for (const a of list) {
    if (a && a.enabled && (a.state === 'running' || a.lastStatus === 'running')) {
      a.state = 'idle';
      a.lastStatus = 'interrupted';
      a.lastResult = 'Mission interrompue par redemarrage : reprise planifiee';
      a.nextRunAt = Math.min(Number(a.nextRunAt) || now, now);
      changed++;
    }
  }
  if (changed) harness.store.write('automations', list);
  return changed;
}

export function startAutomationRunner(harness, periodMs = 30000) {
  recoverMissions(harness);
  // Tick immediat au boot (missions dues + reprise apres crash), puis cadence periodique.
  runDueAutomations(harness).catch((e) => console.error(`[automation] ${e.message}`));
  const timer = setInterval(() => {
    runDueAutomations(harness).catch((e) => console.error(`[automation] ${e.message}`));
  }, periodMs);
  timer.unref?.();
  return timer;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4317);
  const host = process.env.HOST || '127.0.0.1';
  const harness = createHarness();
  await harness.pluginsReady;
  await harness.tools.refreshToolkit().catch(() => {});
  // Outils des serveurs MCP enregistres : sans cela ils manquent apres un redemarrage. Non bloquant.
  harness.tools.refreshMcp().catch(() => {});
  const timer = startAutomationRunner(harness);
  harness.server.listen(port, host, () => {
    console.log(`Hexora Harness backend + frontend : http://${host}:${port}`);
  });
  process.on('SIGINT', () => { clearInterval(timer); harness.server.close(() => process.exit(0)); });
  process.on('SIGTERM', () => { clearInterval(timer); harness.server.close(() => process.exit(0)); });
}
