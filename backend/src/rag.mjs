/**
 * RAG local complet : index persistant de fichiers/dossiers + memoire/notes/preuves/sessions,
 * recherche lexicale BM25 avec citations de source et lignes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { memoryTokens } from './memory.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.gradle', '.cxx', 'build', '__pycache__', '.cache']);
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.mp3', '.mp4', '.mkv', '.webm',
  '.wav', '.ogg', '.flac', '.zip', '.gz', '.7z', '.rar', '.apk', '.so', '.dll', '.exe', '.bin', '.gguf', '.safetensors',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.jar', '.class', '.o', '.a', '.dex', '.ttf', '.woff', '.woff2']);
const MAX_CHUNKS = 12000;

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const EXPORTED = (text, source) => ({
  source,
  text: text.length > 1200 ? `${text.slice(0, 1200)}…` : text,
});

function tokenizeFeatured(text) {
  const raw = norm(text).split(/[^a-z0-9_]+/).filter((w) => w.length > 1);
  return raw.filter((w) => !STOPISH.has(w));
}
const STOPISH = new Set(['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'au', 'aux', 'et', 'ou', 'que', 'qui',
  'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa',
  'ses', 'ce', 'cet', 'cette', 'ces', 'est', 'sont', 'etre', 'ai', 'as', 'a', 'dans', 'sur', 'pour', 'avec', 'sans',
  'par', 'en', 'y', 'ne', 'pas', 'plus', 'moins', 'the', 'is', 'are', 'of', 'to', 'in', 'and', 'for', 'with', 'my',
  'i', 'an', 'on', 'at', 'it', 'this', 'that']);

export function chunkText(text, size = 1200, overlap = 180) {
  const clean = String(text || '').replace(/\r\n/g, '\n');
  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + size);
    if (end < clean.length) {
      const cut = clean.lastIndexOf('\n', end);
      if (cut > start + size * 0.5) end = cut + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) {
      const line = clean.slice(0, start).split('\n').length;
      chunks.push({ text: piece, line });
    }
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

function fileText(file, maxBytes) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size === 0) return null;
  const ext = path.extname(file).toLowerCase();
  if (SKIP_EXT.has(ext)) return null;
  const len = Math.min(stat.size, maxBytes);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, len, 0); } finally { fs.closeSync(fd); }
  if (buf.includes(0)) return null;
  return { text: buf.toString('utf8'), mtime: stat.mtimeMs, size: stat.size };
}

function collectFiles(root, out, limits, depth = 0) {
  if (out.length >= limits.maxFiles || depth > 12) return;
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (out.length >= limits.maxFiles) return;
    if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(root, ent.name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) collectFiles(full, out, limits, depth + 1);
    else if (st.isFile()) out.push(full);
  }
}

function virtualDocs(store) {
  const docs = [];
  const add = (source, text) => {
    if (text && String(text).trim()) docs.push({ source, kind: 'app', text: String(text) });
  };
  for (const n of Array.isArray(store.read('notes', [])) ? store.read('notes', []) : []) add(`note:${n.id}`, n.text);
  for (const m of Array.isArray(store.read('memory', [])) ? store.read('memory', []) : []) add(`memory:${m.id}`, m.text);
  for (const e of Array.isArray(store.read('evidence', [])) ? store.read('evidence', []) : []) {
    add(`evidence:${e.id}`, [e.claim, e.note, e.source && `source=${e.source}`, `statut=${e.status}`].filter(Boolean).join(' | '));
  }
  const cp = store.read('mission_checkpoint', null);
  if (cp && typeof cp === 'object') add('mission:checkpoint', Object.entries(cp).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n'));
  const sessions = store.read('sessions', []);
  const list = Array.isArray(sessions) ? sessions : (sessions && typeof sessions === 'object' ? Object.values(sessions) : []);
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    const txt = msgs.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m) => `${m.role}: ${m.content}`).join('\n');
    if (txt) add(`session:${s.id || s.title || 'sans_id'}`, txt);
  }
  return docs;
}

export function indexRag(store, { paths = [], includeApp = true, maxFiles = 200, maxBytes = 256 * 1024 } = {}) {
  const prev = store.read('rag_index', null) || { version: 1, docs: [], roots: [] };
  const sep = Array.isArray(paths) ? paths : String(paths || '').split(/[\n,;]+/);
  const roots = sep.map((p) => String(p || '').trim()).filter(Boolean);
  const limits = { maxFiles: Math.max(1, Math.min(2000, Number(maxFiles) || 200)) };
  const perFile = Math.max(4096, Math.min(1024 * 1024, Number(maxBytes) || 256 * 1024));
  // Sans nouveau chemin, on conserve les fichiers deja indexes : rag_index sans paths
  // rafraichit uniquement le contenu applicatif au lieu de perdre les racines precedentes.
  const carryFiles = roots.length ? [] : (Array.isArray(prev.docs) ? prev.docs.filter((d) => d && d.kind === 'file') : []);
  const docs = [...carryFiles];
  const skipped = [];
  const files = [];
  for (const root of roots) {
    let st;
    try { st = fs.statSync(root); } catch { skipped.push(`${root} (introuvable/illisible)`); continue; }
    if (st.isDirectory()) collectFiles(root, files, limits);
    else if (st.isFile()) files.push(root);
  }
  for (const f of files) {
    try {
      const got = fileText(f, perFile);
      if (!got) { skipped.push(`${f} (binaire/ignore)`); continue; }
      const chunks = chunkText(got.text);
      if (!chunks.length) { skipped.push(`${f} (vide)`); continue; }
      docs.push({ source: path.normalize(f), kind: 'file', mtime: got.mtime, size: got.size, chunks });
    } catch (e) {
      skipped.push(`${f} (${e.message})`);
    }
  }
  if (includeApp) {
    for (const v of virtualDocs(store)) {
      const chunks = chunkText(v.text);
      if (chunks.length) docs.push({ source: v.source, kind: v.kind, chunks });
    }
  }
  // Dedupe par source en gardant le plus recent.
  const bySource = new Map();
  for (const d of docs) bySource.set(d.source, d);
  const merged = [];
  let totalChunks = 0;
  for (const d of bySource.values()) {
    if (totalChunks + d.chunks.length > MAX_CHUNKS) { skipped.push(`${d.source} (limite de chunks)`); continue; }
    merged.push(d);
    totalChunks += d.chunks.length;
  }
  const index = {
    version: 1,
    updatedAt: Date.now(),
    roots: roots.length ? [...new Set(roots)] : [...new Set(prev.roots || [])],
    docs: merged,
    stats: { docs: merged.length, chunks: totalChunks, skipped: skipped.length },
    skipped: skipped.slice(0, 30),
  };
  store.write('rag_index', index);
  const lines = [
    `Index RAG : ${index.stats.docs} document(s), ${index.stats.chunks} chunk(s), ${index.stats.skipped} ignore(s).`,
    roots.length ? `Racines ajoutees : ${roots.join(', ')}` : 'Aucun dossier fichier ajoute (contenu applicatif seulement).',
    skipped.length ? `Ignores : ${skipped.slice(0, 10).join(' ; ')}` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

export function ragStatus(store) {
  const idx = store.read('rag_index', null);
  if (!idx || !Array.isArray(idx.docs) || !idx.docs.length) {
    return 'Index RAG vide. Utiliser rag_index pour indexer des dossiers et/ou le contenu applicatif (notes, memoire, preuves, sessions).';
  }
  const chunks = idx.docs.reduce((n, d) => n + (d.chunks?.length || 0), 0);
  const kinds = {};
  for (const d of idx.docs) kinds[d.kind || 'file'] = (kinds[d.kind || 'file'] || 0) + 1;
  const files = idx.docs.filter((d) => d.kind === 'file').slice(0, 60).map((d) => `- ${d.source} (${d.chunks.length} chunk(s))`);
  return [
    `Index RAG : ${idx.docs.length} document(s), ${chunks} chunk(s), maj ${new Date(idx.updatedAt || 0).toISOString()}.`,
    `Types : ${Object.entries(kinds).map(([k, v]) => `${k}=${v}`).join(', ')}`,
    idx.roots?.length ? `Racines : ${idx.roots.join(', ')}` : 'Racines : (aucune)',
    files.length ? `Fichiers:\n${files.join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

export function clearRag(store) {
  store.write('rag_index', { version: 1, updatedAt: Date.now(), roots: [], docs: [], stats: { docs: 0, chunks: 0, skipped: 0 }, skipped: [] });
  return 'Index RAG vide.';
}

export function searchRag(store, query, { topK = 8, source = '' } = {}) {
  const idx = store.read('rag_index', null);
  const docs = Array.isArray(idx?.docs) ? idx.docs : [];
  const qTokens = tokenizeFeatured(query);
  if (!qTokens.length) return 'Requete vide ou sans mot significatif.';
  if (!docs.length) return 'Index RAG vide : lancer rag_index avant rag_search.';
  const filter = String(source || '').trim().toLowerCase();
  const records = [];
  for (const d of docs) {
    if (filter && !String(d.source || '').toLowerCase().includes(filter)) continue;
    for (const c of d.chunks || []) {
      const tokens = tokenizeFeatured(c.text);
      if (!tokens.length) continue;
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      records.push({ source: d.source, kind: d.kind, line: c.line || 1, text: c.text, tf, len: tokens.length });
    }
  }
  if (!records.length) return `Aucun document ne correspond au filtre source="${source}" (index de ${docs.length} document(s)).`;
  const N = records.length;
  const avgdl = records.reduce((n, r) => n + r.len, 0) / N || 1;
  const df = new Map();
  for (const t of qTokens) {
    let n = 0;
    for (const r of records) if (r.tf.has(t)) n++;
    df.set(t, n);
  }
  const k1 = 1.5, b = 0.75;
  const qFull = norm(query).replace(/\s+/g, ' ').trim();
  let scored = [];
  for (const r of records) {
    let score = 0;
    for (const t of qTokens) {
      const f = r.tf.get(t) || 0;
      if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * r.len / avgdl));
    }
    if (score <= 0) continue;
    if (qFull && norm(r.text).replace(/\s+/g, ' ').includes(qFull)) score += 2.5;
    scored.push({ ...r, score });
  }
  scored.sort((a, b2) => b2.score - a.score || a.source.localeCompare(b2.source));
  // Dedoublonne les extraits identiques (notes/sessions dupliquees, memes fichiers copies)
  // avant de limiter a topK : une recherche ne doit pas rendre deux fois le meme passage.
  const maxHits = Math.max(1, Math.min(20, Number(topK) || 8));
  const seenText = new Set();
  const top = [];
  for (const hit of scored) {
    const key = norm(hit.text).replace(/\s+/g, ' ').trim();
    if (seenText.has(key)) continue;
    seenText.add(key);
    top.push(hit);
    if (top.length >= maxHits) break;
  }
  if (!top.length) {
    return `Aucun resultat pour "${query}" dans ${N} chunk(s) / ${docs.length} document(s) (abstention, ne pas inventer).`;
  }
  const out = top.map((h, i) => {
    const excerpt = h.text.replace(/\s+/g, ' ').trim().slice(0, 480);
    return `[${i + 1}] ${h.source}:${h.line} (score=${h.score.toFixed(2)})\n${excerpt}${h.text.length > 480 ? '…' : ''}`;
  });
  return `RAG ${top.length} resultat(s) sur ${N} chunk(s) :\n${out.join('\n')}`;
}
