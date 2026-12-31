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

/** Fetch via /system/bin/curl pour les URLs externes (Android n'a pas de resolv.conf pour Node). */
export function curlFetch(url, init = {}) {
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
