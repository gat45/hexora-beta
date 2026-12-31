/**
 * Correctif DNS pour le backend embarque Android : Node fetch utilise getaddrinfo,
 * mais Android n'expose pas /etc/resolv.conf. On resout via un Resolver c-ares
 * (UDP direct) en utilisant les DNS du telephone si detectables, sinon des DNS publics.
 * Actif uniquement en mode pont embarque (HEXORA_DEVICE_BRIDGE=1) ou HEXORA_DNS_FIX=1.
 */
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

function run(cmd, args, timeout = 1200) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

function discoverServers() {
  const out = [];
  const add = (s) => {
    const v = String(s || '').trim();
    if (!v || out.includes(v)) return;
    if (!/^[0-9a-fA-F:.]+$/.test(v)) return;
    out.push(v);
  };
  for (const s of String(process.env.HEXORA_DNS_SERVERS || '').split(/[\s,]+/)) add(s);
  for (const prop of ['net.dns1', 'net.dns2', 'net.dns3']) add(run('/system/bin/getprop', [prop]) || run('getprop', [prop]));
  const conn = run('/system/bin/dumpsys', ['connectivity'], 2500) || run('dumpsys', ['connectivity'], 2500);
  for (const m of conn.matchAll(/DnsAddresses:\s*\[([^\]]+)\]/g)) {
    for (const part of m[1].split(',')) add(part.replace(/^\s*\/?/, '').trim());
  }
  for (const s of ['192.168.1.254', '1.1.1.1', '8.8.8.8', '9.9.9.9']) add(s);
  return out;
}

export function installDnsFix({ servers, force = false } = {}) {
  if (globalThis.__hexoraDnsFix) return globalThis.__hexoraDnsFix;
  if (!force && process.env.HEXORA_DEVICE_BRIDGE !== '1' && process.env.HEXORA_DNS_FIX !== '1') {
    return { installed: false, servers: [] };
  }
  const list = Array.isArray(servers) && servers.length ? servers.map(String) : discoverServers();
  const resolver = new dns.promises.Resolver({ timeout: 3500, tries: 2 });
  resolver.setServers(list);
  const originalLookup = dns.lookup.bind(dns);
  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  const cache = new Map();
  dns.lookup = function lookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    options = options || {};
    if (typeof hostname !== 'string' || !hostname || ipv4.test(hostname) || hostname === 'localhost' || hostname.endsWith('.local')) {
      return originalLookup(hostname, options, callback);
    }
    const ttlMs = options.ttl ? Math.max(1000, Number(options.ttl)) : 60000;
    const hit = cache.get(hostname);
    if (hit && hit.expires > Date.now()) {
      const reply = () => {
        if (options.all) callback(null, hit.addrs.map((address) => ({ address, family: 4 })));
        else callback(null, hit.addrs[0], 4);
      };
      return queueMicrotask(reply);
    }
    resolver.resolve4(hostname).then((addrs) => {
      if (!addrs || !addrs.length) throw new Error('aucun A');
      cache.set(hostname, { addrs, expires: Date.now() + ttlMs });
      if (options.all) callback(null, addrs.map((address) => ({ address, family: 4 })));
      else callback(null, addrs[0], 4);
    }).catch(() => originalLookup(hostname, options, callback));
  };
  globalThis.__hexoraDnsFix = { installed: true, servers: list };
  return globalThis.__hexoraDnsFix;
}

export const dnsFix = installDnsFix();

function curlBinary() {
  for (const p of ['/system/bin/curl', '/system/xbin/curl', '/vendor/bin/curl']) {
    if (fs.existsSync(p)) return p;
  }
  return 'curl';
}

function parseHeaderFile(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  const blocks = raw.split(/\r?\n\r?\n/).filter((b) => /^HTTP\//m.test(b));
  const block = blocks.length ? blocks[blocks.length - 1] : raw;
  const headers = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return headers;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function parseHeaderText(raw) {
  const blocks = String(raw || '').split(/\r?\n\r?\n/).filter((b) => /^HTTP\//m.test(b));
  const block = blocks.length ? blocks[blocks.length - 1] : String(raw || '');
  const headers = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return headers;
}

function makeCurlResponse(text, headers) {
  const status = Number((headers && headers.__status) || 0) || 0;
  const hdrs = { ...headers };
  delete hdrs.__status;
  const ok = status >= 200 && status < 300;
  const bytes = Buffer.from(text, 'utf8');
  const headersObj = {
    get: (name) => {
      const v = hdrs[String(name).toLowerCase()];
      return v === undefined ? null : v;
    },
    has: (name) => Object.prototype.hasOwnProperty.call(hdrs, String(name).toLowerCase()),
  };
  return {
    ok, status, statusText: '', headers: headersObj,
    body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }),
    text: async () => text,
    json: async () => JSON.parse(text),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

/** Fetch externe via curl root a travers le pont natif (le curl du backend uid app n'a pas de DNS). */
async function bridgeCurlFetch(url, init = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  const headers = init.headers || {};
  const body = init.body;
  const base = String(process.env.NATIVE_BRIDGE_URL || '').replace(/\/+$/, '');
  const token = process.env.NATIVE_BRIDGE_TOKEN || '';
  const hdrFile = `/data/local/tmp/hexora_curl_${Date.now()}_${Math.random().toString(36).slice(2)}.hdr`;
  const parts = ['/system/bin/curl', '-sS', '--compressed', '--max-time', '15',
    '-X', shq(method), '-D', shq(hdrFile), '-w', shq('\n__HEXORA_HTTP__%{http_code}')];
  if (init.redirect === 'manual') parts.push('--max-redirs', '0');
  else parts.push('-L', '--max-redirs', '5');
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) parts.push('-H', shq(`${k}: ${v}`));
  }
  const hasBody = body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD';
  let cmd;
  if (hasBody) {
    const b64 = Buffer.from(typeof body === 'string' ? body : Buffer.isBuffer(body) ? body : String(body)).toString('base64');
    parts.push('--data-binary', '@-');
    cmd = `printf %s ${shq(b64)} | base64 -d | ${parts.join(' ')}`;
  } else {
    cmd = parts.join(' ');
  }
  cmd += `; echo; echo __HDR_BEGIN__; cat ${shq(hdrFile)} 2>/dev/null; echo __HDR_END__; rm -f ${shq(hdrFile)}`;
  const r = await globalThis.fetch(`${base}/root/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hexora-Token': token },
    body: JSON.stringify({ cmd }),
    signal: AbortSignal.timeout(25000),
  });
  const raw = await r.text();
  if (!r.ok) throw new TypeError(`fetch failed: bridge HTTP ${r.status}`);
  if (/^(Erreur su :|Commande interrompue)/.test(raw)) throw new TypeError(`fetch failed: ${raw.slice(0, 120)}`);
  const hbegin = raw.lastIndexOf('__HDR_BEGIN__');
  const hend = raw.lastIndexOf('__HDR_END__');
  let before = raw;
  let hdrRaw = '';
  if (hbegin >= 0) {
    before = raw.slice(0, hbegin).replace(/\r?\n$/, '');
    hdrRaw = hend > hbegin ? raw.slice(hbegin + '__HDR_BEGIN__'.length, hend) : '';
  }
  const m = before.match(/\n?__HEXORA_HTTP__(\d{3})\s*$/);
  let status = 0;
  let text = before;
  if (m) {
    status = Number(m[1]);
    text = before.slice(0, before.length - m[0].length);
  }
  const hdrs = parseHeaderText(hdrRaw);
  hdrs.__status = status;
  const parsed = makeCurlResponse(text, hdrs);
  if (method === 'HEAD') parsed.body = null;
  return parsed;
}

/** Fetch via le stack reseau Android (BridgeService /net/fetch), comme le navigateur Android. */
async function bridgeNetFetch(url, init = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  const headers = { ...(init.headers || {}) };
  const body = init.body;
  const base = String(process.env.NATIVE_BRIDGE_URL || '').replace(/\/+$/, '');
  const token = process.env.NATIVE_BRIDGE_TOKEN || '';
  const payload = {
    url: String(url), method, headers,
    followRedirects: init.redirect !== 'manual',
    timeoutMs: 15000,
  };
  if (body !== undefined && body !== null) {
    payload.bodyBase64 = Buffer.from(typeof body === 'string' ? body : Buffer.isBuffer(body) ? body : String(body)).toString('base64');
  }
  const r = await globalThis.fetch(`${base}/net/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hexora-Token': token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000),
  });
  const raw = await r.text();
  if (!r.ok) throw new TypeError(`fetch failed: bridge net HTTP ${r.status}`);
  let data;
  try { data = JSON.parse(raw); } catch { throw new TypeError('fetch failed: reponse bridge invalide'); }
  if (data.error) throw new TypeError(`fetch failed: ${data.error}`);
  const bytes = Buffer.from(String(data.bodyBase64 || ''), 'base64');
  const text = bytes.toString('utf8');
  const status = Number(data.status) || 0;
  const hdrs = data.headers && typeof data.headers === 'object' ? data.headers : {};
  const headersObj = {
    get: (name) => {
      const v = hdrs[String(name).toLowerCase()];
      return v === undefined ? null : v;
    },
    has: (name) => Object.prototype.hasOwnProperty.call(hdrs, String(name).toLowerCase()),
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: headersObj,
    body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }),
    text: async () => text,
    json: async () => JSON.parse(text),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

/** Fetch via le navigateur/stack Android ou /system/bin/curl pour les URLs externes. */
export function curlFetch(url, init = {}) {
  if (process.env.HEXORA_DEVICE_BRIDGE === '1' && process.env.NATIVE_BRIDGE_URL && process.env.NATIVE_BRIDGE_TOKEN) {
    return bridgeNetFetch(url, init);
  }
  const method = String(init.method || 'GET').toUpperCase();
  const headers = init.headers || {};
  const body = init.body;
  const headerFile = path.join(os.tmpdir(), `hexora_curl_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}.hdr`);
  const args = ['-sS', '--compressed', '--max-time', '30', '-X', method, '-D', headerFile, '-w', '\n__HEXORA_HTTP__%{http_code}'];
  if (method === 'HEAD') args.push('-I');
  if (init.redirect === 'manual') args.push('--max-redirs', '0');
  else args.push('-L', '--max-redirs', '5');
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) args.push('-H', `${k}: ${v}`);
  }
  if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') args.push('--data-binary', '@-');
  args.push(String(url));
  return new Promise((resolve, reject) => {
    const cp = spawn(curlBinary(), args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    let size = 0;
    let aborted = false;
    const timer = setTimeout(() => { aborted = true; try { cp.kill(); } catch {} }, 32000);
    cp.stdout.on('data', (d) => {
      size += d.length;
      if (size > 8 * 1024 * 1024) { aborted = true; try { cp.kill(); } catch {} return; }
      out.push(d);
    });
    cp.stderr.on('data', (d) => err.push(d));
    cp.on('error', (e) => { clearTimeout(timer); try { fs.unlinkSync(headerFile); } catch {} reject(new TypeError(`fetch failed: ${e.message}`)); });
    cp.on('close', (code) => {
      clearTimeout(timer);
      const hdrs = parseHeaderFile(headerFile);
      try { fs.unlinkSync(headerFile); } catch {}
      if (aborted) return reject(new TypeError('fetch failed: timeout/aborted'));
      if (code !== 0) return reject(new TypeError(`fetch failed: curl rc=${code} ${Buffer.concat(err).toString('utf8').slice(0, 200)}`));
      let text = Buffer.concat(out).toString('utf8');
      let status = 0;
      const m = text.match(/\n__HEXORA_HTTP__(\d{3})$/);
      if (m) { status = Number(m[1]); text = text.slice(0, m.index); }
      if (!status) status = Number((Object.entries(hdrs).find(([k]) => k.startsWith(':')) || [])[1] || 0) || 0;
      const ok = status >= 200 && status < 300;
      const headersObj = {
        get: (name) => {
          const v = hdrs[String(name).toLowerCase()];
          return v === undefined ? null : v;
        },
        has: (name) => Object.prototype.hasOwnProperty.call(hdrs, String(name).toLowerCase()),
      };
      const bytes = Buffer.from(text, 'utf8');
      const stream = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
      resolve({
        ok, status, statusText: '', headers: headersObj, body: stream,
        text: async () => text,
        json: async () => JSON.parse(text),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      });
    });
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
      const buf = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body : String(body);
      cp.stdin.end(buf);
    } else cp.stdin.end();
  });
}

/** Resolution DNS via le resolver Android (pont /net/dns) ou dns natif hors appareil. */
export async function resolveHostIps(host) {
  const base = String(process.env.NATIVE_BRIDGE_URL || '').replace(/\/+$/, '');
  const token = process.env.NATIVE_BRIDGE_TOKEN || '';
  if (process.env.HEXORA_DEVICE_BRIDGE === '1' && base && token) {
    const r = await globalThis.fetch(`${base}/net/dns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hexora-Token': token },
      body: JSON.stringify({ host: String(host) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { const e = new Error(`bridge dns HTTP ${r.status}`); e.code = 'ENOTFOUND'; throw e; }
    const data = await r.json().catch(() => ({}));
    if (data.error) { const e = new Error(data.error); e.code = 'ENOTFOUND'; throw e; }
    return (data.addresses || []).filter(Boolean).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  }
  return dns.promises.lookup(String(host), { all: true, verbatim: true });
}

/** Fetch externe : curl sur Android embarque, fetch natif ailleurs ou pour localhost. */
export function externalFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : (input && input.url) || String(input);
  let host = '';
  try { host = new URL(url).hostname; } catch { return globalThis.fetch(input, init); }
  const local = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  const device = process.env.HEXORA_DEVICE_BRIDGE === '1' || process.env.HEXORA_DNS_FIX === '1';
  if (local || !device || !/^https?:/i.test(url) || process.env.HEXORA_CURL_FETCH === '0') {
    return globalThis.fetch(input, init);
  }
  return curlFetch(url, init);
}
