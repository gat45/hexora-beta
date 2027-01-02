import { setupProfiler } from './hx60.mjs';
import { LiveTextBuffer, latestRequest } from './critical-path.mjs';
const $ = (s) => document.querySelector(s);

// Jeton d'installation (injecté dans l'URL au chargement par MainActivity, mémorisé localement).
const HEXORA_TOKEN = (() => {
  try {
    const fromHash = new URLSearchParams(location.hash.replace(/^#/, '')).get('token');
    const fromUrl = new URLSearchParams(location.search).get('token');
    const token = fromHash || fromUrl;
    if (token) {
      localStorage.setItem('hexora.token', token);
      // Retire le jeton du hash ET de la query (?token=...) sans perdre les autres paramètres.
      try {
        const u = new URL(location.href);
        u.searchParams.delete('token');
        const hash = new URLSearchParams(u.hash.replace(/^#/, ''));
        hash.delete('token');
        u.hash = hash.toString() ? `#${hash.toString()}` : '';
        history.replaceState(null, '', u.pathname + (u.search || '') + (u.hash || ''));
      } catch {
        history.replaceState(null, '', location.pathname);
      }
      return token;
    }
    return localStorage.getItem('hexora.token') || '';
  } catch { return ''; }
})();
function authHeaders(extra = {}) {
  const h = { ...extra };
  if (HEXORA_TOKEN) h.Authorization = `Bearer ${HEXORA_TOKEN}`;
  return h;
}
function authUrl(url) {
  if (!HEXORA_TOKEN) return url;
  return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(HEXORA_TOKEN);
}

const state = {
  sessions: [],
  sessionId: null,
  session: null,
  provider: localStorage.getItem('hexora.provider') || 'qwen4',
  providers: {},
  streaming: false,
  pending: null,
  view: 'chat',
  abort: null,
  tts: localStorage.getItem('hexora.tts') === '1',
  attachment: null,
  mode: ['LOCAL', 'INTERNET', 'AUTO'].includes(localStorage.getItem('hexora.mode')) ? localStorage.getItem('hexora.mode') : 'LOCAL',
  agentId: localStorage.getItem('hexora.agent') || 'agent_default',
  agents: [],
  skills: [],
  activeSkillIds: [],
  connectors: [],
  editingSkillId: null,
  editingAgentId: null,
};

// ---------- utilitaires ----------
function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Texte d'un message : chaine, ou liste {text, image_url} quand une image est jointe. */
function messageText(content) {
  if (Array.isArray(content)) return content.filter((c) => c && c.type === 'text').map((c) => c.text || '').join('\n');
  return String(content ?? '');
}

function mdToHtml(src) {
  const blocks = [];
  let text = escapeHtml(src).replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, _lang, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|\W)\*([^*\n]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const lines = text.split('\n');
  let html = '';
  let inList = false;
  for (const line of lines) {
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${li[1]}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    if (h) { html += `<h${h[1].length}>${h[2]}</h${h[1].length}>`; continue; }
    if (!line.trim()) continue;
    html += `<p>${line}</p>`;
  }
  if (inList) html += '</ul>';
  return html.replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
}

function deadlineSignal(controller, ms) {
  // WebView versions without AbortSignal.any/timeout retain the explicit abort.
  if (typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]);
  }
  return controller.signal;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: authHeaders({ 'Content-Type': 'application/json', ...(opts.headers || {}) }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg += ` : ${(await res.json()).error}`; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

// ---------- SSE ----------
async function streamPost(path, body, onEvent, signal) {
  const res = await fetch(path, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    signal,
  });
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || !res.body || !ctype.includes('text/event-stream')) {
    const t = await res.text().catch(() => '');
    let detail = t.slice(0, 300);
    try {
      const j = JSON.parse(t);
      if (j && j.error) detail = String(j.error);
    } catch {}
    throw new Error(`HTTP ${res.status}${detail ? ` : ${detail}` : ''}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let sawDone = false;
  try {
  outer: for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    if (buf.length > 2_000_000) throw new Error('Flux SSE : trame trop volumineuse');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (payload === '[DONE]') { sawDone = true; break outer; }
        let event;
        try { event = JSON.parse(payload); } catch { throw new Error('Flux SSE : JSON invalide'); }
        if (!event || typeof event.type !== 'string') throw new Error('Flux SSE : événement invalide');
        onEvent(event);
      }
    }
  }
  if (!sawDone) throw new Error('Flux SSE interrompu : marqueur [DONE] absent.');
  } finally {
    try { await reader.cancel(); } catch { /* socket déjà fermée */ }
    reader.releaseLock();
  }
}

// ---------- rendu chat ----------
const messagesEl = $('#messages');
let live = null; // {turn, textEl, bubbleEl, toolsEl, buffer, cards:Map}
let liveFrame = null;
function flushLiveText(final = true) {
  if (liveFrame !== null) cancelAnimationFrame(liveFrame);
  liveFrame = null;
  if (!live) return;
  const changed = final ? live.buffer.finish() : live.buffer.flush();
  if (changed) scrollBottom();
}
function scheduleLiveText() {
  if (liveFrame !== null) return;
  liveFrame = requestAnimationFrame(() => { liveFrame = null; flushLiveText(false); });
}
let sessionEpoch = 0;
let refreshEpoch = 0;

function scrollBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function hideEmpty() {
  const empty = $('#empty-state');
  if (empty) empty.remove();
}

function addUserBubble(text, index = null, isLast = false, hasImage = false) {
  const el = document.createElement('div');
  el.className = 'msg user';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  const txt = document.createElement('div');
  txt.innerHTML = escapeHtml(hasImage ? `${text}\n🖼 image jointe` : text).replace(/\n/g, '<br>');
  bubble.appendChild(txt);
  if (index != null) {
    const actions = document.createElement('div');
    actions.className = 'msg-actions';
    const editBtn = document.createElement('button');
    editBtn.textContent = 'Modifier';
    editBtn.onclick = () => startEdit(el, index, text);
    actions.appendChild(editBtn);
    if (isLast) {
      const retry = document.createElement('button');
      retry.textContent = 'Régénérer';
      retry.onclick = () => regenerate();
      actions.appendChild(retry);
    }
    bubble.appendChild(actions);
  }
  el.appendChild(bubble);
  messagesEl.appendChild(el);
  scrollBottom();
}

function renderMetrics(node, m = {}) {
  const fmt = (v, digits) => Number.isFinite(Number(v)) && v !== null && v !== undefined && Number(v) >= 0
    ? Number(v).toLocaleString('fr-FR', { maximumFractionDigits: digits }) : '—';
  const has = (v) => v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0;
  const parts = [
    'Décodage ' + fmt(m.decode_tps, 2) + ' tok/s',
    'Validés ' + fmt(m.validated_tps, 2) + ' tok/s',
    'Préfill ' + fmt(m.prefill_tps, 2) + ' tok/s',
    'TTFT ' + fmt(m.ttft_ms, 0) + ' ms',
  ];
  if (has(m.sse_tps)) parts.push('SSE visible ' + fmt(m.sse_tps, 2) + ' tok/s');
  if (has(m.end_to_end_tps)) parts.push('Bout en bout ' + fmt(m.end_to_end_tps, 2) + ' tok/s');
  if (has(m.draft_proposals) || has(m.draft_accepted) || has(m.draft_steps)) {
    parts.push(`DFlash2 ${fmt(m.draft_accepted, 0)}/${fmt(m.draft_proposals, 0)} acceptés`);
    if (has(m.draft_steps)) parts.push(`${fmt(m.draft_steps, 0)} pas`);
    if (has(m.draft_rollbacks)) parts.push(fmt(m.draft_rollbacks, 0) +
      (m.draft_accounting_version === 2 ? ' propositions refusées' : ' rollback (ancien compteur)'));
    if (has(m.draft_replay_rows)) parts.push(fmt(m.draft_replay_rows, 0) + ' lignes rejouées');
    if (has(m.draft_checkpoint_restores)) parts.push(fmt(m.draft_checkpoint_restores, 0) + ' restaurations');
    if (has(m.draft_verify_rows)) parts.push(`${fmt(m.draft_verify_rows, 0)} lignes`);
    if (has(m.draft_step_ms)) parts.push(`draft ${fmt(m.draft_step_ms, 1)} ms/pas`);
  }
  const fields = ['decode_tps', 'validated_tps', 'sse_tps', 'end_to_end_tps', 'prefill_tps', 'ttft_ms',
    'draft_proposals', 'draft_steps', 'draft_accepted', 'draft_rollbacks', 'draft_verify_rows', 'draft_step_ms'];
  if (!fields.some((k) => has(m[k]))) return null;
  const d = document.createElement('div');
  d.className = 'msg-metrics muted';
  d.textContent = parts.join(' · ');
  return d;
}

function addAssistantBubble(text, { streaming = false, canRegenerate = false, metrics = null } = {}) {
  const el = document.createElement('div');
  el.className = 'msg assistant';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  const role = document.createElement('div');
  role.className = 'role';
  role.textContent = 'HEXORA';
  const md = document.createElement('div');
  md.className = 'md';
  md.innerHTML = mdToHtml(text);
  bubble.appendChild(role);
  bubble.appendChild(md);
  if (metrics) {
    const mnode = renderMetrics(null, metrics);
    if (mnode) bubble.appendChild(mnode);
  }
  if (streaming) {
    const cur = document.createElement('span');
    cur.className = 'muted';
    cur.textContent = '…';
    bubble.appendChild(cur);
  } else {
    const actions = document.createElement('div');
    actions.className = 'msg-actions';
    const copy = document.createElement('button');
    copy.textContent = 'Copier';
    copy.onclick = () => navigator.clipboard?.writeText(text).catch(() => {});
    actions.appendChild(copy);
    if (canRegenerate) {
      const regen = document.createElement('button');
      regen.textContent = 'Régénérer';
      regen.onclick = () => regenerate();
      actions.appendChild(regen);
    }
    bubble.appendChild(actions);
  }
  el.appendChild(bubble);
  messagesEl.appendChild(el);
  scrollBottom();
  return el;
}

function addError(text) {
  const el = document.createElement('div');
  el.className = 'error-bubble';
  el.textContent = text;
  messagesEl.appendChild(el);
  scrollBottom();
}

function toolDisplayName(toolId) {
  const id = String(toolId || '');
  if (id.startsWith('mcp_')) {
    const rest = id.replace(/^mcp_m[^_]*_/, '');
    return `MCP · ${rest}`;
  }
  return id;
}

function makeToolCard(toolId, args, status = 'running', result = '', durationMs = null) {
  const card = document.createElement('div');
  card.className = 'tool-card';
  const statusLabel = { running: 'en cours', ok: 'ok', err: 'échec', cancelled: 'annulé' }[status] || status;
  card.innerHTML = `
    <div class="tool-head">
      <span class="tool-id">${escapeHtml(toolDisplayName(toolId))}</span>
      <span class="tool-status ${status}">${statusLabel}${durationMs != null ? ` · ${durationMs} ms` : ''}</span>
    </div>
    <div class="tool-args"></div>
    <div class="tool-result"></div>`;
  card.querySelector('.tool-args').textContent = JSON.stringify(args || {});
  const resEl = card.querySelector('.tool-result');
  const setResult = (text) => {
    resEl.textContent = text || '';
    const shot = String(text || '').match(/\/files\/screenshots\/([\w.-]+\.png)/);
    if (shot) {
      const img = document.createElement('img');
      img.className = 'shot';
      img.alt = 'Capture ecran';
      img.src = authUrl(`/files/screenshots/${shot[1]}`);
      resEl.appendChild(img);
    }
  };
  setResult(result);
  card._update = (st, text, ms) => {
    const badge = card.querySelector('.tool-status');
    badge.className = `tool-status ${st}`;
    badge.textContent = `${({ running: 'en cours', ok: 'ok', err: 'échec', cancelled: 'annulé' }[st] || st)}${ms != null ? ` · ${ms} ms` : ''}`;
    if (text != null) setResult(text);
  };
  return card;
}

function ensureLive() {
  if (live) return live;
  hideEmpty();
  const turn = document.createElement('div');
  turn.className = 'turn';
  turn.innerHTML = `
    <div class="status-line" hidden></div>
    <div class="msg assistant" style="display:none"><div class="bubble"><div class="role">HEXORA</div><div class="md"></div></div></div>
    <div class="live-text"></div>
    <div class="tools-slot"></div>`;
  messagesEl.appendChild(turn);
  live = {
    turn,
    statusEl: turn.querySelector('.status-line'),
    bubbleEl: turn.querySelector('.msg.assistant'),
    textEl: turn.querySelector('.md'),
    toolsEl: turn.querySelector('.tools-slot'),
    buffer: new LiveTextBuffer(turn.querySelector('.md'), mdToHtml),
    cards: new Map(),
  };
  return live;
}

function handleEvent(e) {
  if (e.type === 'session') {
    state.sessionId = e.id;
    $('#session-title').textContent = e.title || '';
    return;
  }
  if (e.type === 'status') {
    const l = ensureLive();
    if (l.statusEl) { l.statusEl.hidden = false; l.statusEl.textContent = e.message || ''; }
    scrollBottom();
    return;
  }
  if (e.type === 'text') {
    const l = ensureLive();
    l.buffer.append(e.text);
    l.bubbleEl.style.display = '';
    scheduleLiveText();
    return;
  }
  if (e.type === 'tool_start') {
    const l = ensureLive();
    const card = makeToolCard(e.toolId, e.args, 'running');
    l.cards.set(e.id, card);
    l.toolsEl.appendChild(card);
    scrollBottom();
    return;
  }
  if (e.type === 'tool_end') {
    const l = ensureLive();
    const card = l.cards.get(e.id) || makeToolCard(e.toolId || 'outil', {}, 'running');
    if (!l.cards.has(e.id)) l.toolsEl.appendChild(card);
    card._update(e.ok ? 'ok' : (e.cancelled ? 'cancelled' : 'err'), e.text || '', e.durationMs);
    l.cards.set(e.id, card);
    scrollBottom();
    return;
  }
  if (e.type === 'confirmation') {
    state.pending = e;
    renderConfirm();
    return;
  }
  if (e.type === 'done') {
    flushLiveText();
    if (state.pending) { state.pending = null; renderConfirm(); }
    if (live && live.bubbleEl) {
      const old = live.bubbleEl.querySelector('.msg-metrics');
      if (old) old.remove();
      const mnode = renderMetrics(null, e.metrics || {});
      if (mnode) live.bubbleEl.querySelector('.bubble')?.appendChild(mnode);
    }
    live = null;
    if (e.message) speakText(e.message);
    return;
  }
  if (e.type === 'error') {
    flushLiveText();
    live = null;
    state.streamError = e.message || 'Erreur inconnue';
    addError(e.message || 'Erreur inconnue');
  }
}

function syncAgentUi() {
  const busy = Boolean(state.streaming);
  const pending = Boolean(state.pending);
  const bar = $('#agent-progress');
  if (bar) {
    bar.hidden = !(busy || pending);
    bar.classList.toggle('pending', pending);
    bar.title = pending ? 'Action sensible en attente de confirmation' : (busy ? 'Hexora travaille…' : '');
    bar.setAttribute('aria-label', bar.title);
  }
  const appbar = document.querySelector('.appbar');
  if (appbar) {
    appbar.classList.toggle('busy', busy && !pending);
    appbar.classList.toggle('pending', pending);
  }
}

function renderConfirm() {
  const slot = $('#confirm-slot');
  if (state.pendingTimer) { clearInterval(state.pendingTimer); state.pendingTimer = null; }
  slot.innerHTML = '';
  syncAgentUi();
  if (!state.pending) return;
  const p = state.pending;
  const card = document.createElement('div');
  card.className = 'confirm-card';
  card.setAttribute('role', 'alertdialog');
  card.setAttribute('aria-label', 'Action sensible à confirmer');
  card.innerHTML = `
    <div class="text">
      <span class="label"><span>⚠ Action sensible</span><span class="ttl"></span></span>
      <span class="desc">${escapeHtml(p.description || p.toolId)}</span>
      <span class="meta">${escapeHtml([
        p.actionClass ? `classe ${p.actionClass}` : '',
        p.skills && p.skills.length ? `skills: ${p.skills.join(', ')}` : '',
        p.mcpServerName ? `MCP · ${p.mcpServerName}` : '',
        p.packageName ? `package ${p.packageName}` : '',
        p.policyConfirm ? 'confirmation imposée par règle package' : '',
      ].filter(Boolean).join(' · '))}</span>
    </div>
    <div class="actions">
      <button type="button" class="btn primary" data-act="yes">Confirmer</button>
      <button type="button" class="btn ghost" data-act="no">Annuler</button>
    </div>`;
  const ttlEl = card.querySelector('.ttl');
  const tickTtl = () => {
    if (!p.expiresAt) { ttlEl.textContent = ''; return; }
    const left = Math.max(0, Math.ceil((Number(p.expiresAt) - Date.now()) / 1000));
    ttlEl.textContent = left > 0 ? `expire dans ${left} s` : 'expirée';
  };
  tickTtl();
  if (p.expiresAt) state.pendingTimer = setInterval(tickTtl, 1000);
  card.querySelector('[data-act="yes"]').onclick = () => decide(true);
  card.querySelector('[data-act="no"]').onclick = () => decide(false);
  slot.appendChild(card);
}

async function decide(approve) {
  if (!state.sessionId || state.streaming) return;
  state.pending = null;
  renderConfirm();
  await runStream(`/api/sessions/${state.sessionId}/confirm`, { approve });
}

function updateComposer() {
  $('#send-btn').disabled = state.streaming;
  $('#input').disabled = state.streaming;
  $('#stop-btn').hidden = !state.streaming;
  syncAgentUi();
}

function stopStream() {
  if (!state.abort) return;
  state.abort.abort();
}

async function refreshSession() {
  const id = state.sessionId;
  if (!id) return false;
  const epoch = sessionEpoch, request = ++refreshEpoch;
  try {
    const s = await api(`/api/sessions/${id}`);
    if (state.sessionId !== id || s.id !== id || epoch !== sessionEpoch || request !== refreshEpoch) return false;
    state.session = s;
    state.activeSkillIds = Array.isArray(s.activeSkillIds) ? s.activeSkillIds : [];
    renderActiveSkills();
    if (state.view === 'chat') renderSessionMessages(s);
    return true;
  } catch { return false; }
}

async function runStream(path, body) {
  const ac = new AbortController();
  state.abort = ac;
  state.streaming = true;
  if (state.view === 'chat') enginePoll.cancel();
  state.streamError = '';
  updateComposer();
  live = null;
  let aborted = false;
  let caughtError = false;
  try {
    await streamPost(path, body, handleEvent, ac.signal);
  } catch (err) {
    if (err?.name === 'AbortError') aborted = true;
    else { caughtError = true; addError(`Erreur : ${err.message}`); }
  } finally {
    state.abort = null;
    state.streaming = false;
    flushLiveText();
    live = null;
    updateComposer();
    if (aborted) addError('Génération arrêtée.');
    await refreshSession().catch(() => {});
    loadSessions().catch(() => {});
  }
  return !aborted && !caughtError && !state.streamError;
}

async function regenerate() {
  if (!state.sessionId || state.streaming) return;
  const users = [...messagesEl.querySelectorAll('.msg.user')];
  const lastUser = users[users.length - 1];
  if (lastUser) {
    while (lastUser.nextSibling) lastUser.nextSibling.remove();
  } else {
    messagesEl.innerHTML = '';
    live = null;
  }
  await runStream(`/api/sessions/${state.sessionId}/regenerate`, {});
}

function startEdit(el, index, oldText) {
  if (state.streaming || !state.sessionId) return;
  const bubble = el.querySelector('.bubble');
  bubble.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'edit-box';
  const ta = document.createElement('textarea');
  ta.value = oldText;
  const row = document.createElement('div');
  row.className = 'row';
  const cancel = document.createElement('button');
  cancel.className = 'btn ghost';
  cancel.textContent = 'Annuler';
  cancel.onclick = () => renderSessionMessages(state.session);
  const save = document.createElement('button');
  save.className = 'btn primary';
  save.textContent = 'Enregistrer & renvoyer';
  save.onclick = async () => {
    const val = ta.value.trim();
    if (!val) return;
    const prevSession = state.session ? JSON.parse(JSON.stringify(state.session)) : null;
    for (let n = el; n; ) {
      const next = n.nextElementSibling;
      n.remove();
      n = next;
    }
    const ok = await runStream(`/api/sessions/${state.sessionId}/edit`, { index, text: val });
    if (!ok) {
      // Si l'edition a echoue, on restaure l'etat serveur (ou le snapshot local si refresh impossible).
      const refreshed = await refreshSession();
      if (!refreshed && prevSession) {
        state.session = prevSession;
        renderSessionMessages(prevSession);
      }
    }
  };
  row.append(cancel, save);
  box.append(ta, row);
  bubble.append(box);
  ta.focus();
}

async function ensureSession() {
  if (state.sessionId) return state.sessionId;
  const created = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ provider: state.provider, agentId: state.agentId }) });
  sessionEpoch++;
  state.sessionId = created.id;
  state.session = created;
  state.activeSkillIds = Array.isArray(created.activeSkillIds) ? created.activeSkillIds : [];
  renderActiveSkills();
  return created.id;
}

function updateModeBtn() {
  const b = $('#mode-btn');
  if (!b) return;
  const labels = { LOCAL: '🔒 LOCAL', INTERNET: '🌐 INTERNET', AUTO: '⚡ AUTO' };
  b.textContent = labels[state.mode] || state.mode;
  b.classList.toggle('mode-on', state.mode !== 'LOCAL');
}
function cycleMode() {
  const order = ['LOCAL', 'INTERNET', 'AUTO'];
  state.mode = order[(order.indexOf(state.mode) + 1) % order.length];
  localStorage.setItem('hexora.mode', state.mode);
  updateModeBtn();
}

function renderAttachmentChip() {
  const el = $('#attachment-chip');
  if (!el) return;
  if (!state.attachment) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const att = state.attachment;
  const info = att.kind === 'image' ? `🖼 ${escapeHtml(att.name)} (image)` : `📎 ${escapeHtml(att.name)} (${att.text.length} car.)`;
  el.hidden = false;
  el.innerHTML = `<span>${info}</span><button type="button" title="Retirer">✕</button>`;
  el.querySelector('button').onclick = () => { state.attachment = null; renderAttachmentChip(); };
}

async function sendMessage(text) {
  const raw = String(text || '').trim();
  const att = state.attachment;
  if ((!raw && !att) || state.streaming) return;
  if (state.pending) {
    await decide(/^(confirmer|oui|ok)$/i.test(raw));
    return;
  }
  const clean = raw || (att && att.kind === 'image' ? 'Décris cette image.' : 'Analyse la pièce jointe.');
  const body = { text: clean, provider: state.provider, mode: state.mode };
  let shown = clean;
  if (att) {
    if (att.kind === 'image') {
      body.image = att.image;
      shown = `${clean}\n🖼 ${att.name}`;
    } else {
      body.text = `${clean}\n\n[Pièce jointe : ${att.name}]\n${att.text}`;
      shown = `${clean}\n📎 ${att.name}`;
    }
    state.attachment = null;
    renderAttachmentChip();
  }
  hideEmpty();
  addUserBubble(shown);
  let id;
  try {
    id = await ensureSession();
  } catch (e) {
    addError(`Message non envoyé : ${e.message}`);
    return;
  }
  await runStream(`/api/sessions/${id}/messages`, body);
}

/** Redimensionne une image (max 768 px, JPEG 0.85) comme l'assistant hybride OP15, pour image_url. */
function fileToResizedDataUrl(file, maxDim = 768, quality = 0.85) {
  return new Promise((resolve, reject) => {
    if (!file || !file.size) return reject(new Error('fichier vide'));
    if (file.size > 20 * 1024 * 1024) return reject(new Error('image trop volumineuse (max 20 Mo)'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image illisible')); };
    img.src = url;
  });
}

// ---------- historique ----------
function renderPlanCard(session) {
  const plan = session.task?.plan || [];
  if (!plan.length) return;
  const icons = { done: '✅', running: '⏳', failed: '❌', skipped: '⏭', pending: '○' };
  const card = document.createElement('div');
  card.className = 'card plan-card';
  card.innerHTML = `
    <div class="title-row">
      <div class="title">Plan de la tâche</div>
      <button type="button" class="pin-btn" data-act="edit-plan">Modifier</button>
    </div>
    <ol class="plan-steps">${plan.map((p) => `<li class="plan-step ${escapeHtml(p.status || 'pending')}">${icons[p.status] || '○'} ${escapeHtml(p.title)}${p.note ? ` <span class="muted">— ${escapeHtml(p.note)}</span>` : ''}</li>`).join('')}</ol>
    ${session.task?.planNote ? `<div class="muted">Replan : ${escapeHtml(session.task.planNote)}</div>` : ''}`;
  card.querySelector('[data-act="edit-plan"]').onclick = async () => {
    const current = plan.map((p) => `${p.title} [${p.status || 'pending'}]`).join('\n');
    const edited = prompt('Plan (une étape par ligne, suffixe [pending|running|done|failed] optionnel) :', current);
    if (edited == null) return;
    const steps = edited.split(/\r?\n/).map((line) => {
      const m = line.match(/^(.*?)\s*\[(pending|running|done|failed|skipped)\]\s*$/i);
      return m ? { title: m[1].trim(), status: m[2].toLowerCase() } : { title: line.trim(), status: 'pending' };
    }).filter((s) => s.title);
    try {
      await api(`/api/sessions/${state.sessionId}/plan`, { method: 'POST', body: JSON.stringify({ steps, note: 'Plan modifié manuellement' }) });
      await refreshSession();
    } catch (e) { alert(e.message); }
  };
  messagesEl.appendChild(card);
}

function renderSessionMessages(session) {
  flushLiveText();
  messagesEl.innerHTML = '';
  live = null;
  state.pending = null;
  const callInfo = new Map();
  for (const m of session.messages || []) {
    if (m.role === 'assistant' && m.tool_calls) {
      for (const tc of m.tool_calls) {
        callInfo.set(tc.id, { toolId: tc.function?.name || 'outil', args: safeParse(tc.function?.arguments) });
      }
    }
  }
  if (!(session.messages || []).some((m) => m.role === 'user' || (m.role === 'assistant' && m.content))) {
    renderEmptyState();
  }
  const list = session.messages || [];
  let lastUser = -1;
  let lastAssistant = -1;
  list.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
    if (m.role === 'assistant' && m.content) lastAssistant = i;
  });
  const plan = session.task?.plan;
  if (Array.isArray(plan) && plan.length) renderPlanCard(session);
  list.forEach((m, i) => {
    if (m.role === 'user') addUserBubble(messageText(m.content), i, i === lastUser, Array.isArray(m.content) && m.content.some((c) => c?.type === 'image_url'));
    else if (m.role === 'assistant' && m.content) addAssistantBubble(m.content, { canRegenerate: i === lastAssistant && !session.pending, metrics: m.metrics || null });
    else if (m.role === 'tool') {
      const info = callInfo.get(m.tool_call_id) || { toolId: 'outil', args: {} };
      const err = String(m.content || '').startsWith('ERREUR');
      messagesEl.appendChild(makeToolCard(info.toolId, info.args, err ? 'err' : 'ok', m.content || ''));
    }
  });
  if (session.pending) {
    state.pending = {
      toolId: session.pending.call?.toolId,
      description: session.pending.description,
      args: session.pending.call?.args,
    };
  }
  renderConfirm();
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

function renderEmptyState() {
  messagesEl.innerHTML = `
    <div class="empty-state" id="empty-state">
      <div class="empty-orb"></div>
      <h1>Que puis-je faire pour toi ?</h1>
      <p>L'agent lit l'écran Android, tape, saisit du texte, lance des apps et mémorise tes préférences. Les actions sensibles demandent ta confirmation.</p>
      <div class="suggestions">
        <button class="suggestion" data-text="Lis l'écran actuel et décris ce qui est affiché.">Lis l'écran actuel</button>
        <button class="suggestion" data-text="Retiens que je préfère les réponses courtes en français.">Retiens une préférence</button>
        <button class="suggestion" data-text="Ouvre l'application Paramètres.">Ouvre les Paramètres</button>
      </div>
    </div>`;
  bindSuggestions();
}

function bindSuggestions() {
  messagesEl.querySelectorAll('.suggestion').forEach((b) => {
    b.onclick = () => sendMessage(b.dataset.text);
  });
}

async function loadSessions() {
  state.sessions = await api('/api/sessions');
  const list = $('#session-list');
  list.innerHTML = '';
  for (const s of state.sessions) {
    const item = document.createElement('div');
    item.className = `session-item${s.id === state.sessionId ? ' active' : ''}`;
    item.innerHTML = `
      <span class="name">${escapeHtml(s.title || 'Conversation')}</span>
      ${s.pending ? '<span class="badge">à confirmer</span>' : ''}
      <button class="del" title="Supprimer">✕</button>`;
    item.onclick = () => openSession(s.id);
    item.querySelector('.del').onclick = async (ev) => {
      ev.stopPropagation();
      await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
      if (state.sessionId === s.id) newChat();
      await loadSessions();
    };
    list.appendChild(item);
  }
}

async function openSession(id) {
  if (state.streaming) return;
  const epoch = ++sessionEpoch;
  const session = await api(`/api/sessions/${id}`);
  if (epoch !== sessionEpoch || state.streaming || session.id !== id) return;
  state.sessionId = session.id;
  state.session = session;
  state.activeSkillIds = Array.isArray(session.activeSkillIds) ? session.activeSkillIds : [];
  renderActiveSkills();
  if (session.provider && state.providers[session.provider]) {
    state.provider = session.provider;
    $('#provider-select').value = session.provider;
    localStorage.setItem('hexora.provider', session.provider);
  }
  $('#session-title').textContent = session.title || '';
  switchView('chat');
  updateEnginePill();
  loadEngines().catch(() => {});
  renderSessionMessages(session);
  loadSessions().catch(() => {});
}

function newChat() {
  if (state.streaming) return;
  sessionEpoch++;
  state.sessionId = null;
  state.session = null;
  state.pending = null;
  state.activeSkillIds = [];
  renderActiveSkills();
  renderConfirm();
  $('#session-title').textContent = '';
  renderEmptyState();
  switchView('chat');
  loadSessions().catch(() => {});
}

// ---------- vues ----------
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
}
function openDrawer() {
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}

function switchView(view) {
  if (state.view !== view) enginePoll.cancel();
  state.view = view;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  const mainTabs = ['chat', 'automations', 'screen'];
  document.querySelectorAll('.tabbar-item').forEach((t) => {
    t.classList.toggle('active', mainTabs.includes(view) ? t.dataset.tab === view : t.dataset.tab === 'more');
  });
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  $('#view-title').textContent = { performance: 'Performances', chat: 'Hexora', op15: 'OP15', notes: 'Notes', photo: 'Photo & retouche', tools: 'Outils', memory: 'Mémoire', automations: 'Missions', engines: 'Moteurs & IA', connectors: 'Connecteurs', agents: 'Agents & compétences', screen: 'Écran du téléphone' }[view] || view;
  if (view === 'screen') startMirror(); else stopMirror();
  if (view === 'op15') startOp15(); else stopOp15();
  if (view === 'notes') loadNotes().catch((e) => alert(e.message));
  if (view === 'tools') loadTools().catch((e) => alert(e.message));
  if (view === 'memory') { loadMemory().catch((e) => alert(e.message)); loadAppCards().catch((e) => alert(e.message)); }
  if (view === 'automations') loadAutomations().catch((e) => alert(e.message));
  if (view === 'agents') loadAgents().catch((e) => alert(e.message));
  if (view === 'connectors') {
    loadConnectors().catch((e) => alert(e.message));
    loadGmailStatus().catch(() => {});
    loadMcpServers().catch(() => {});
  }
  if (view === 'engines') {
    loadEngines().catch((e) => alert(e.message));
    loadModelsView().catch((e) => alert(e.message));
  } else {
    stopModelPolling();
  }
}

// ---------- Notes locales ----------
async function loadNotes() {
  const notes = await api('/api/notes');
  const list = $('#notes-list');
  if (!list) return;
  list.innerHTML = '';
  if (!notes.length) list.innerHTML = '<div class="muted">Aucune note. Ajoute-en une ou demande à l\'agent « prends une note … ».</div>';
  for (const n of notes) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="grow">
        <div class="summary">${escapeHtml(n.text)}</div>
        <div class="meta">${new Date(n.createdAt).toLocaleString('fr-FR')} · #${escapeHtml(n.id)}</div>
      </div>
      <button class="btn ghost sm" title="Supprimer">✕</button>`;
    card.querySelector('button').onclick = async () => {
      await api(`/api/notes/${encodeURIComponent(n.id)}`, { method: 'DELETE' });
      loadNotes().catch(() => {});
    };
    list.appendChild(card);
  }
}

// ---------- Photo & retouche (canvas, sans dependance) ----------
let photoImg = null;
let photoRot = 0;
let photoFlip = false;

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image illisible'));
    img.src = src;
  });
}

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('lecture du fichier impossible'));
    r.readAsDataURL(file);
  });
}

function photoFilterString() {
  const b = Number($('#photo-bright')?.value || 0);
  const c = Number($('#photo-contrast')?.value || 0);
  const s = Number($('#photo-sat')?.value ?? 100);
  const g = $('#photo-gray')?.checked ? 100 : 0;
  return `brightness(${100 + b}%) contrast(${100 + c}%) saturate(${s}%) grayscale(${g}%)`;
}

function renderPhoto() {
  if (!photoImg) return;
  const canvas = $('#photo-canvas');
  if (!canvas) return;
  const swap = photoRot % 2 === 1;
  const w = photoImg.naturalWidth, h = photoImg.naturalHeight;
  const cw = swap ? h : w, ch = swap ? w : h;
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.filter = photoFilterString();
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((photoRot * Math.PI) / 2);
  if (photoFlip) ctx.scale(-1, 1);
  ctx.drawImage(photoImg, -w / 2, -h / 2);
  ctx.restore();
}

function syncPhotoLabels() {
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  set('#photo-bright-val', $('#photo-bright')?.value || '0');
  set('#photo-contrast-val', $('#photo-contrast')?.value || '0');
  set('#photo-sat-val', $('#photo-sat')?.value || '100');
}

async function preparePhoto(file) {
  if (!file || !file.size) throw new Error('fichier vide');
  if (file.size > 20 * 1024 * 1024) throw new Error('photo trop volumineuse (max 20 Mo)');
  const raw = await readFileDataUrl(file);
  let img = await loadImageEl(raw);
  const maxDim = 1024;
  if (Math.max(img.naturalWidth, img.naturalHeight) > maxDim) {
    const scale = maxDim / Math.max(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    img = await loadImageEl(c.toDataURL('image/jpeg', 0.92));
  }
  photoImg = img;
  photoRot = 0;
  photoFlip = false;
  $('#photo-bright').value = '0';
  $('#photo-contrast').value = '0';
  $('#photo-sat').value = '100';
  $('#photo-gray').checked = false;
  syncPhotoLabels();
  $('#photo-canvas').hidden = false;
  $('#photo-empty').hidden = true;
  $('#photo-controls').hidden = false;
  $('#photo-actions').hidden = false;
  $('#photo-rotate').hidden = false;
  $('#photo-flip').hidden = false;
  $('#photo-status').textContent = `Image ${img.naturalWidth}×${img.naturalHeight} px chargée — ${file.name}`;
  renderPhoto();
}

function photoDataUrl() {
  const canvas = $('#photo-canvas');
  return canvas ? canvas.toDataURL('image/jpeg', 0.92) : null;
}

// ---------- Gmail OAuth (UI) ----------
async function loadGmailStatus() {
  const st = await api('/api/gmail/status');
  const pill = $('#gmail-pill');
  if (pill) {
    pill.textContent = st.connected ? `connecté${st.email ? ` · ${st.email}` : ''}` : (st.configured ? 'configuré, non connecté' : 'non configuré');
    pill.className = `pill ${st.connected ? 'ok' : st.configured ? '' : 'err'}`;
  }
  const cid = $('#gmail-client-id');
  if (cid && document.activeElement !== cid) cid.value = cid.value || '';
  const ruri = $('#gmail-redirect-uri');
  if (ruri && document.activeElement !== ruri) ruri.value = st.redirectUri || '';
  const msg = $('#gmail-status');
  if (msg) msg.textContent = `Redirect URI à autoriser dans Google Cloud : ${st.redirectUri}`;
}

async function saveGmailConfig() {
  const body = {
    clientId: $('#gmail-client-id').value.trim(),
    clientSecret: $('#gmail-client-secret').value.trim(),
    redirectUri: $('#gmail-redirect-uri').value.trim(),
  };
  if (!body.clientId) { alert('Client ID requis'); return; }
  await api('/api/gmail/config', { method: 'POST', body: JSON.stringify(body) });
  $('#gmail-client-secret').value = '';
  await loadGmailStatus();
  const msg = $('#gmail-status');
  if (msg) msg.textContent = 'Réglages Gmail enregistrés. Clique sur Connecter Gmail.';
}

async function connectGmail() {
  try {
    const st = await api('/api/gmail/status');
    if (!st.configured) { alert('Renseigne le Client ID et le Client Secret puis Enregistrer.'); return; }
    const { url } = await api('/api/gmail/auth?json=1');
    window.open(url, '_blank', 'noopener');
  } catch (e) { alert(e.message); }
}

async function loadPolicyPackages() {
  try {
    const p = await api('/api/policy/packages');
    const en = $('#pkg-allow-enabled');
    const list = $('#pkg-allow-list');
    const st = $('#pkg-allow-status');
    if (en) en.checked = Boolean(p.allowlistEnabled);
    if (list && document.activeElement !== list) list.value = (p.allowedPackages || []).join(', ');
    if (st) st.textContent = p.allowlistEnabled ? `Allowlist active (${(p.allowedPackages || []).length} package(s))` : 'Allowlist inactive : tous les packages sont autorisés';
    const cdpEn = $('#cdp-enabled'); const cdpUrl = $('#cdp-url'); const cdpSt = $('#cdp-status');
    if (cdpEn) cdpEn.checked = Boolean(p.cdpEnabled);
    if (cdpUrl && document.activeElement !== cdpUrl) cdpUrl.value = p.cdpUrl || 'http://127.0.0.1:9222';
    if (cdpSt) cdpSt.textContent = p.cdpEnabled ? `CDP actif sur ${p.cdpUrl || 'http://127.0.0.1:9222'}` : 'CDP désactivé (opt-in)';
    const rulesEl = $('#pkg-rules');
    if (rulesEl && document.activeElement !== rulesEl) rulesEl.value = Object.keys(p.packageRules || {}).length ? JSON.stringify(p.packageRules, null, 0) : '';
  } catch { /* ignore */ }
}

async function savePolicyPackages() {
  let packageRules = {};
  const rawRules = ($('#pkg-rules')?.value || '').trim();
  if (rawRules) {
    try { packageRules = JSON.parse(rawRules); } catch { alert('Règles par package : JSON invalide'); return; }
    if (!packageRules || typeof packageRules !== 'object' || Array.isArray(packageRules)) { alert('Règles par package : objet JSON attendu'); return; }
  }
  const body = {
    allowlistEnabled: Boolean($('#pkg-allow-enabled')?.checked),
    allowedPackages: ($('#pkg-allow-list')?.value || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
    cdpEnabled: Boolean($('#cdp-enabled')?.checked),
    cdpUrl: ($('#cdp-url')?.value || '').trim() || 'http://127.0.0.1:9222',
    packageRules,
  };
  try {
    const p = await api('/api/policy/packages', { method: 'POST', body: JSON.stringify(body) });
    const st = $('#pkg-allow-status');
    if (st) st.textContent = p.allowlistEnabled ? `Allowlist active (${p.allowedPackages.length} package(s))` : 'Allowlist inactive';
    const cdpSt = $('#cdp-status');
    if (cdpSt) cdpSt.textContent = p.cdpEnabled ? `CDP actif sur ${p.cdpUrl}` : 'CDP désactivé (opt-in)';
  } catch (e) { alert(e.message); }
}

async function loadConnectors() {
  await loadPolicyPackages();
  const data = await api('/api/connectors');
  state.connectors = Array.isArray(data.connectors) ? data.connectors : [];
  const okCount = state.connectors.filter((c) => c.ok).length;
  const total = state.connectors.length;
  const pill = $('#conn-health-text');
  if (pill) pill.textContent = `🔌 ${okCount}/${total}`;
  const list = $('#connectors-list');
  if (!list) return;
  list.innerHTML = '';
  if (!state.connectors.length) list.innerHTML = '<div class="muted">Aucun connecteur détecté.</div>';
  for (const c of state.connectors) {
    const card = document.createElement('div');
    card.className = 'card';
    const caps = (c.capabilities || []).slice(0, 6).join(', ');
    card.innerHTML = `
      <div class="grow">
        <div class="summary">${c.ok ? '●' : '○'} ${escapeHtml(c.label)} <span class="pill">${escapeHtml(c.kind || '')}</span></div>
        <div class="meta${c.ok ? ' ok' : ' err'}">${escapeHtml(c.state || '')}${c.detail ? ` · ${escapeHtml(String(c.detail).slice(0, 160))}` : ''}</div>
        ${caps ? `<div class="meta">${escapeHtml(caps)}</div>` : ''}
      </div>`;
    list.appendChild(card);
  }
}

async function toggleMcpToolsDetail(card, s, box) {
  if (!box.hidden) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = 'Chargement…';
  try {
    const d = await api(`/api/mcp/servers/${encodeURIComponent(s.id)}/tools`);
    box.innerHTML = '';
    if (!d.tools || !d.tools.length) { box.textContent = 'Aucun outil enregistré.'; return; }
    for (const t of d.tools) {
      const row = document.createElement('div');
      row.className = 'meta';
      row.textContent = `${t.actionClass || 'read'} · ${t.name}${t.confirm ? ' · confirmation' : ''}`;
      if (!t.confirm) {
        const btn = document.createElement('button');
        btn.className = 'btn ghost sm';
        btn.textContent = 'Tester';
        btn.onclick = async () => {
          const raw = prompt(`Arguments JSON pour ${t.name}`, '{}');
          if (raw === null) return;
          let args = {};
          try { args = JSON.parse(raw || '{}'); } catch { alert('JSON invalide'); return; }
          btn.disabled = true;
          try {
            const r = await api(`/api/mcp/servers/${encodeURIComponent(s.id)}/test`, { method: 'POST', body: JSON.stringify({ tool: t.name, args }) });
            alert(`${r.ok ? 'OK' : 'ERREUR'} (${r.durationMs ?? '?'} ms) :\n${String(r.text || r.error || '').slice(0, 1200)}`);
          } catch (e) { alert(e.message); }
          finally { btn.disabled = false; }
        };
        row.appendChild(document.createTextNode(' '));
        row.appendChild(btn);
      }
      box.appendChild(row);
    }
  } catch (e) { box.textContent = `Erreur : ${e.message}`; }
}

async function loadMcpServers() {
  const servers = await api('/api/mcp/servers');
  const list = $('#mcp-list');
  if (!list) return;
  list.innerHTML = '';
  if (!servers.length) list.innerHTML = '<div class="muted">Aucun serveur MCP sortant configuré.</div>';
  for (const s of servers) {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.flexDirection = 'column';
    card.innerHTML = `
      <div style="display:flex;width:100%;gap:8px;align-items:center">
        <div class="grow">
          <div class="title">${escapeHtml(s.name)} <span class="muted">${escapeHtml(s.url)}</span></div>
          <div class="meta${s.error ? ' err' : ' ok'}">${s.tools.length} outil(s)${s.error ? ` · erreur : ${escapeHtml(s.error)}` : ' · connecté'}</div>
        </div>
        <button class="btn ghost sm" data-act="refresh" title="Rafraîchir">↻</button>
        <button class="btn ghost sm" data-act="detail" title="Détail outils">▾</button>
        <button class="btn ghost sm" data-act="del" title="Supprimer">✕</button>
      </div>
      <div class="mcp-tools-detail" hidden style="width:100%"></div>`;
    const box = card.querySelector('.mcp-tools-detail');
    card.querySelector('[data-act="detail"]').onclick = () => toggleMcpToolsDetail(card, s, box);
    card.querySelector('[data-act="refresh"]').onclick = async () => {
      try { await api(`/api/mcp/servers/${encodeURIComponent(s.id)}/refresh`, { method: 'POST' }); await loadMcpServers(); await loadConnectors().catch(() => {}); }
      catch (e) { alert(e.message); }
    };
    card.querySelector('[data-act="del"]').onclick = async () => {
      await api(`/api/mcp/servers/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      loadMcpServers().catch(() => {});
      loadConnectors().catch(() => {});
    };
    list.appendChild(card);
  }
}

function renderActiveSkills() {
  const el = $('#active-skills');
  if (!el) return;
  el.innerHTML = '';
  const ids = Array.isArray(state.activeSkillIds) ? state.activeSkillIds : [];
  el.hidden = ids.length === 0;
  for (const id of ids) {
    const sk = state.skills.find((s) => s.id === id);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip skill-chip active';
    chip.title = 'Retirer ce skill de la session';
    chip.textContent = `Skill · ${sk ? sk.name : id} ×`;
    chip.onclick = async () => {
      const next = ids.filter((x) => x !== id);
      try {
        if (state.sessionId) {
          const r = await api(`/api/sessions/${state.sessionId}/skills`, { method: 'POST', body: JSON.stringify({ ids: next }) });
          state.activeSkillIds = r.activeSkillIds || next;
        } else state.activeSkillIds = next;
        renderActiveSkills();
      } catch (e) { alert(e.message); }
    };
    el.appendChild(chip);
  }
  if (ids.length) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'chip';
    add.textContent = '＋ Skill';
    add.onclick = () => switchView('agents');
    el.appendChild(add);
  }
}

// ---------- OP15 : tableau de bord materiel + terminal ----------
let op15Timer = null;
let op15Busy = false;

function stopOp15() {
  if (op15Timer) {
    clearInterval(op15Timer);
    op15Timer = null;
  }
  op15Busy = false;
}

function startOp15() {
  stopOp15();
  loadOp15();
  op15Timer = setInterval(() => {
    if (state.view === 'op15' && !document.hidden) loadOp15();
  }, 8000);
}

async function loadPlatformCard() {
  const el = $('#platform-card');
  if (!el) return;
  try {
    const p = await api('/api/platform/state');
    const thermal = p.thermal?.maxTempC != null ? `${Number(p.thermal.maxTempC).toFixed(1)} °C` : '—';
    const mem = p.memory?.availableMb != null ? `${p.memory.availableMb} Mo libres` : '—';
    const policy = p.policy || {};
    el.innerHTML = `
      <div class="dash-top"><span class="dash-label">Plateforme · DeviceModel</span>
        <button type="button" class="btn ghost sm" id="platform-tick-btn">Soin plateforme</button></div>
      <div class="dash-value">${escapeHtml(p.states?.platform || 'inconnu')} <span class="dash-unit">${escapeHtml(p.states?.thermal || '')} · ${escapeHtml(p.states?.memory || '')}</span></div>
      <div class="dash-sub">Qwen4 : ${escapeHtml(p.states?.qwen || '?')} · bridge : ${escapeHtml(p.states?.bridge || '?')} · thermique max : ${escapeHtml(thermal)} · ${escapeHtml(mem)}<br>
      Politique : génération ${policy.allowGeneration === false ? 'refusée' : 'autorisée'}${policy.maxTokens ? ` (max ${policy.maxTokens} tokens)` : ''}${policy.allowVision === false ? ' · vision coupée' : ''}${policy.reasons?.length ? ` · ${escapeHtml(policy.reasons.join(', '))}` : ''}</div>`;
    const btn = $('#platform-tick-btn');
    if (btn) btn.onclick = async () => {
      btn.disabled = true;
      try {
        const r = await api('/api/platform/tick', { method: 'POST' });
        el.querySelector('.dash-sub').textContent = `Tick : ${(r.actions || []).map((a) => `${a.action}${a.ok ? ' ok' : ''}`).join(', ') || 'aucune action'}`;
        setTimeout(() => loadPlatformCard().catch(() => {}), 1500);
      } catch (e) { el.querySelector('.dash-sub').textContent = `Erreur tick : ${e.message}`; }
      finally { btn.disabled = false; }
    };
  } catch (e) {
    el.textContent = `Plateforme indisponible : ${e.message}`;
  }
}

async function loadOp15() {
  if (op15Busy) return;
  op15Busy = true;
  try {
    const res = await fetch(authUrl('/api/op15/status'));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderOp15(data);
    await loadPlatformCard().catch(() => {});
    const err = $('#op15-error');
    if (err) err.hidden = true;
  } catch (e) {
    const err = $('#op15-error');
    if (err) { err.hidden = false; err.textContent = e.message; }
  } finally {
    op15Busy = false;
  }
}

function fmtGb(kb) { return (Number(kb || 0) / 1048576).toFixed(1); }
function fmtUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${d ? `${d}j ` : ''}${h}h ${m}m`;
}
function barClass(pct) { return pct >= 85 ? 'err' : pct >= 65 ? 'warn' : ''; }
function tempClass(t) { return t >= 60 ? 'err' : t >= 45 ? 'warn' : ''; }

function renderOp15(d) {
  const dev = d.device || {};
  const root = d.root || {};
  const cpu = d.cpu || {};
  const gpu = d.gpu || {};
  const npu = d.npu || {};
  const mem = d.memory || {};
  const load = d.load || {};
  const bat = d.battery || {};
  const modelEl = $('#op15-model');
  if (modelEl) modelEl.textContent = `OP15 · ${dev.model || 'OnePlus 15'}`;
  const subEl = $('#op15-sub');
  if (subEl) subEl.textContent = `Android ${dev.android || '?'} · ROM ${dev.rom || '?'} · ${dev.soc || dev.platform || ''} · maj ${new Date(d.collectedAt).toLocaleTimeString('fr-FR')}`;
  const badge = $('#op15-root-badge');
  if (badge) {
    badge.textContent = root.available ? 'root uid 0' : 'sans root';
    badge.className = `pill ${root.available ? 'ok' : 'err'}`;
  }

  const cpuPct = cpu.usagePercent;
  const clusters = (cpu.clusters || []).map((c) => {
    const pct = c.maxMhz ? Math.min(100, Math.round((c.avgMhz / c.maxMhz) * 100)) : 0;
    return `<div class="cluster">
      <div class="cluster-row"><span>${escapeHtml(c.policy)} · ${c.cores.length} cœurs</span><span>${c.avgMhz} / ${c.maxMhz} MHz</span></div>
      <div class="bar ${barClass(pct)}"><i style="width:${pct}%"></i></div>
    </div>`;
  }).join('');

  const npuDev = (npu.relevant && npu.relevant.length ? npu.relevant : npu.devfreq || []).filter((f) => f.name && !/kgsl-3d0|gpu/i.test(f.name)).slice(0, 3);
  const npuProp = (npu.props || []).find((p) => /hexagon|htp/i.test(p));
  const npuText = npuDev.length
    ? npuDev.map((f) => `${f.name}: ${f.curMhz ?? '?'}${f.maxMhz ? ` / ${f.maxMhz}` : ''} MHz${f.loadPercent != null ? ` · ${f.loadPercent}%` : ''}`).join('<br>')
    : (npuProp ? escapeHtml(npuProp) : '');

  const memPct = mem.usedPercent || 0;
  const batPct = bat.level != null ? bat.level : 0;
  // La fréquence n'est pas une charge : ne pas fabriquer un pourcentage de charge GPU.
  const gpuPct = gpu.busyPercent != null ? gpu.busyPercent : null;
  const gpuFreqPct = gpu.freqMhz != null && gpu.maxMhz ? Math.round((gpu.freqMhz / gpu.maxMhz) * 100) : null;

  const storage = (d.storage || []).map((s) => {
    const pct = Math.min(100, Math.max(0, Number(s.usedPercent) || 0));
    return `<div class="cluster">
      <div class="cluster-row"><span>${escapeHtml(s.label || s.mount)} <span class="muted">${escapeHtml(s.mount)}${s.readOnly ? ' · lecture seule' : ''}</span></span><span>${fmtSize(s.usedKb)} / ${fmtSize(s.totalKb)} · ${pct.toFixed(0)} %</span></div>
      <div class="bar ${barClass(pct)}"><i style="width:${pct}%"></i></div>
    </div>`;
  }).join('');
  const dataSto = (d.storage || []).find((s) => s.mount === '/data') || (d.storage || [])[0];

  const procs = d.processes || [];
  const topRss = procs.length ? Math.max(1, procs[0].rssKb) : 1;
  const procRows = procs.map((p) => {
    const pct = Math.max(2, Math.round((p.rssKb / topRss) * 100));
    return `<div class="proc-row">
      <div class="proc-info"><span class="proc-name">${escapeHtml(p.name)}</span><span class="proc-mem">${p.rssMb} Mo</span></div>
      <div class="bar proc-bar"><i style="width:${pct}%"></i></div>
      <button class="proc-kill" data-pid="${p.pid}" data-name="${escapeHtml(p.name)}" title="Arrêter cette application (force-stop)">✕</button>
    </div>`;
  }).join('');

  const cards = [
    `<div class="dash-card">
      <div class="dash-top"><span class="dash-label">CPU</span><span class="dash-unit">${cpu.cores?.length || 0} cœurs</span></div>
      <div class="dash-value">${cpuPct != null ? `${cpuPct.toFixed(1)}<span class="dash-unit"> %</span>` : '—'}</div>
      ${cpuPct != null ? `<div class="bar ${barClass(cpuPct)}"><i style="width:${cpuPct}%"></i></div>` : ''}
      ${clusters || '<div class="dash-sub">Fréquences indisponibles</div>'}
    </div>`,
    `<div class="dash-card">
      <div class="dash-top"><span class="dash-label">GPU</span><span class="dash-unit">${escapeHtml(gpu.model || 'Adreno')}</span></div>
      <div class="dash-value">${gpu.freqMhz != null ? `${gpu.freqMhz}<span class="dash-unit"> MHz</span>` : '—'}</div>
      ${gpuPct != null ? `<div class="bar ${barClass(gpuPct)}"><i style="width:${gpuPct}%"></i></div>` : ''}
      <div class="dash-sub">${gpu.maxMhz ? `max ${gpu.maxMhz} MHz${gpuFreqPct != null ? ` (fréq. ${gpuFreqPct}%)` : ''} · ` : ''}charge ${gpu.busyPercent != null ? `${gpu.busyPercent}%` : '— (non exposée)'}${gpu.tempC != null ? ` · ${gpu.tempC} °C` : ''}</div>
    </div>`,
    `<div class="dash-card">
      <div class="dash-top"><span class="dash-label">NPU / HTP</span><span class="dash-unit">Hexagon</span></div>
      <div class="dash-value" style="font-size:15px">${escapeHtml((npu.summary || 'Hexagon HTP v81').split(' · ')[0])}</div>
      <div class="dash-sub">${escapeHtml(npu.summary || '')}${npuText ? `<br>${npuText}` : ''}</div>
    </div>`,
    `<div class="dash-card span-2">
      <div class="dash-top"><span class="dash-label">RAM · consommateurs</span><span class="dash-unit">${memPct}% · ${fmtGb(mem.usedKb)} / ${fmtGb(mem.totalKb)} Go</span></div>
      <div class="bar ${barClass(memPct)}"><i style="width:${Math.min(100, memPct)}%"></i></div>
      <div class="dash-sub">dispo ${fmtGb(mem.availableKb)} Go${mem.swapTotalKb ? ` · swap ${fmtGb(mem.swapTotalKb - mem.swapFreeKb)}/${fmtGb(mem.swapTotalKb)} Go` : ''} · ✕ = arrêt de l'application (force-stop)</div>
      <div class="proc-list">${procRows || '<div class="dash-sub">Processus indisponibles.</div>'}</div>
    </div>`,
    `<div class="dash-card">
      <div class="dash-top"><span class="dash-label">Charge</span><span class="dash-unit">${fmtUptime(load.uptimeSec)}</span></div>
      <div class="dash-value">${Number(load.l1 || 0).toFixed(2)}</div>
      <div class="dash-sub">load 1m / 5m / 15m : ${Number(load.l1 || 0).toFixed(2)} · ${Number(load.l5 || 0).toFixed(2)} · ${Number(load.l15 || 0).toFixed(2)}</div>
    </div>`,
    `<div class="dash-card">
      <div class="dash-top"><span class="dash-label">Batterie</span><span class="dash-unit">${escapeHtml(bat.status || '')}</span></div>
      <div class="dash-value">${bat.level != null ? `${bat.level}<span class="dash-unit"> %</span>` : '—'}</div>
      <div class="bar ${bat.level != null && bat.level <= 15 ? 'err' : ''}"><i style="width:${batPct}%"></i></div>
      <div class="dash-sub">${bat.tempC != null ? `${bat.tempC} °C` : 'temp —'}${bat.voltageMv ? ` · ${(bat.voltageMv / 1000).toFixed(2)} V` : ''}</div>
    </div>`,
    `<div class="dash-card span-2">
      <div class="dash-top"><span class="dash-label">Root / système</span><span class="pill ${root.available ? 'ok' : 'err'}">${root.available ? (root.id || 'uid 0') : 'non disponible'}</span></div>
      <div class="dash-sub">
        Magisk : ${escapeHtml(root.magisk || '—')}<br>
        SELinux : ${escapeHtml(root.selinux || '—')} · noyau ${escapeHtml(root.kernel || '—')}<br>
        ${d.rootUsed ? 'Sonde exécutée en root (su).' : 'Sonde exécutée sans root.'}
      </div>
    </div>`,
    storage ? `<div class="dash-card span-2">
      <div class="dash-top"><span class="dash-label">Stockage · partitions</span><span class="dash-unit">${dataSto ? `/data ${Math.min(100, Number(dataSto.usedPercent) || 0).toFixed(0)} %` : ''}</span></div>
      ${storage}
    </div>` : '',
  ];
  const dash = $('#op15-dash');
  if (dash) {
    dash.innerHTML = cards.join('');
    dash.querySelectorAll('.proc-kill').forEach((b) => {
      b.onclick = () => killProc(Number(b.dataset.pid), b.dataset.name, b);
    });
  }

  const tempsEl = $('#op15-temps');
  if (tempsEl) {
    const list = d.thermal || [];
    const max = d.maxTempC;
    const top = list.slice(0, 3);
    const chip = (t) => `<span class="temp-chip ${tempClass(t.tempC)}">${escapeHtml(t.type)} · ${t.tempC} °C</span>`;
    tempsEl.classList.toggle('clickable', list.length > 0);
    tempsEl.innerHTML = `
      <div class="dash-top">
        <span class="dash-label">Températures · les plus chaudes</span>
        <span class="pill ${max == null ? '' : max >= 60 ? 'err' : max >= 45 ? '' : 'ok'}">max ${max != null ? `${max} °C` : '—'}</span>
      </div>
      <div class="temp-chips">${top.length ? top.map(chip).join('') : '<span class="dash-sub">Aucune zone thermique lisible.</span>'}</div>
      ${list.length > 3 ? `<div class="temp-toggle">${tempsExpanded ? '▴ Masquer la liste' : `▾ Voir les ${list.length} zones thermiques`}</div>` : ''}
      <div class="temp-full" ${tempsExpanded ? '' : 'hidden'}>
        <div class="temp-chips">${list.map(chip).join('')}</div>
      </div>`;
    tempsEl.onclick = () => {
      if (list.length <= 3) return;
      tempsExpanded = !tempsExpanded;
      const full = tempsEl.querySelector('.temp-full');
      const toggle = tempsEl.querySelector('.temp-toggle');
      if (full) full.hidden = !tempsExpanded;
      if (toggle) toggle.textContent = tempsExpanded ? '▴ Masquer la liste' : `▾ Voir les ${list.length} zones thermiques`;
    };
  }
}

async function killProc(pid, name, btn) {
  if (!pid || !name) return;
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const res = await fetch('/api/op15/kill', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ pid, name }),
    });
    const data = await res.json().catch(() => ({ error: 'réponse invalide' }));
    if (!res.ok || data.ok === false) throw new Error(data.error || 'échec');
    await loadOp15();
  } catch (e) {
    alert(`Impossible d'arrêter ${name} : ${e.message}`);
    if (btn) { btn.disabled = false; btn.textContent = old || '✕'; }
  }
}

const termHistory = [];
let termHistIdx = -1;
let tempsExpanded = false;

function fmtSize(kb) {
  const n = Number(kb || 0);
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} Go`;
  if (n >= 1024) return `${Math.round(n / 1024)} Mo`;
  return `${Math.max(0, Math.round(n))} Ko`;
}

async function runTerm(cmd) {
  const clean = String(cmd || '').trim();
  if (!clean) return;
  const out = $('#term-out');
  const root = $('#term-root')?.checked;
  const btn = $('#term-run');
  out.textContent += `${out.textContent ? '\n' : ''}$ ${clean}\n`;
  termHistory.push(clean);
  termHistIdx = termHistory.length;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/op15/terminal', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ cmd: clean, root }),
    });
    const data = await res.json().catch(() => ({ error: 'réponse invalide' }));
    if (!data.ok) throw new Error(data.error || 'échec');
    out.textContent += `${data.output || '(aucune sortie)'}\n[${data.root ? 'root' : 'shell'} · ${data.durationMs} ms]\n`;
  } catch (e) {
    out.textContent += `[erreur] ${e.message}\n`;
  } finally {
    if (btn) btn.disabled = false;
    out.scrollTop = out.scrollHeight;
  }
}

let mirrorTimer = null;
let mirrorBusy = false;

function stopMirror() {
  if (mirrorTimer) {
    clearInterval(mirrorTimer);
    mirrorTimer = null;
  }
  mirrorBusy = false;
}

function refreshMirror(manual = false) {
  if (state.view !== 'screen' || document.hidden || mirrorBusy) return;
  const auto = $('#mirror-auto');
  if (!manual && auto && !auto.checked) return;
  const img = $('#screen-mirror');
  if (!img) return;
  mirrorBusy = true;
  img.src = authUrl(`/api/screen/frame?t=${Date.now()}`);
}

function startMirror() {
  stopMirror();
  const img = $('#screen-mirror');
  if (img) {
    img.onload = () => {
      mirrorBusy = false;
      const st = $('#mirror-status');
      if (st) st.textContent = `En direct — ${new Date().toLocaleTimeString('fr-FR')} (${img.naturalWidth}×${img.naturalHeight})`;
    };
    img.onerror = () => {
      mirrorBusy = false;
      const st = $('#mirror-status');
      if (st) st.textContent = 'Capture indisponible (adb / appareil).';
    };
  }
  refreshMirror(true);
  mirrorTimer = setInterval(() => refreshMirror(false), 1200);
}

const enginePoll = latestRequest();
function loadEngines() {
  const full = state.view === 'engines';
  const provider = state.provider;
  if (!full && (state.streaming || document.hidden)) return Promise.resolve();
  const path = full ? '/api/engines' : '/api/engines?scope=chat&provider=' + encodeURIComponent(provider);
  return enginePoll.run(full ? 'full' : 'chat:' + provider,
    signal => api(path, { signal }), data => {
      if (full && state.view !== 'engines') return;
      if (!full && (state.view === 'engines' || state.provider !== provider || state.streaming)) return;
      if (full) {
        state.engines = data.engines || [];
        renderEngines();
      } else {
        state.engines = (state.engines || []).filter(e => e.key !== provider).concat(data.engines || []);
        updateEnginePill();
      }
    }, full ? 45000 : 5000);
}
function renderEngines() {
  const list = $('#engines-list');
  if (list) {
    list.innerHTML = '';
    const icons = { qwen4: '🧠', hexora: '🔹', op15: '⚡', op15_toolkit: '🧩', aicore: '✨', aiunit: '🔷', mobiinfer_shared: '💾' };
    const kinds = { engine: 'Moteur local', oem: 'OEM / Toolkit', 'on-device': 'Pont Android', storage: 'Stockage partagé (même disque)' };
    for (const e of state.engines) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="eng-icon">${icons[e.key] || '•'}</div>
        <div class="grow">
          <div class="title">${escapeHtml(e.label)}</div>
          <div class="desc">${escapeHtml(e.detail || '')}</div>
          <div class="meta${e.ok ? ' ok' : ''}">${escapeHtml(kinds[e.kind] || e.kind)} · ${e.ok ? 'en ligne' : 'indisponible'}${e.baseUrl ? ` · ${escapeHtml(e.baseUrl)}` : ''}${e.latencyMs != null ? ` · ${e.latencyMs} ms` : ''}</div>
        </div>`;
      list.appendChild(card);
    }
  }
  updateEnginePill();
}

// ---------- Modèles MobiInfer : catalogue + téléchargement ----------
const modelState = { root: '', freeBytes: null, models: [], job: null };
let modelPollTimer = null;
let modelPollEpoch = 0;
let modelRequest = null;

function fmtBytes(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(1)} Go`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(0)} Mo`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} Ko`;
  return `${Math.round(v)} o`;
}
function fmtDuration(sec) {
  if (sec == null) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
function jobIsActive(job) {
  return Boolean(job && ['preparing', 'downloading', 'verifying'].includes(job.status));
}
function stopModelPolling() {
  if (modelPollTimer !== null) { clearInterval(modelPollTimer); modelPollTimer = null; }
  modelPollEpoch++;
  modelRequest?.abort();
  modelRequest = null;
}
function applyModelPolling() {
  if (state.view === 'engines' && jobIsActive(modelState.job)) {
    if (modelPollTimer === null) modelPollTimer = setInterval(() => { refreshModelJob(); }, 1500);
  } else if (modelPollTimer !== null) {
    stopModelPolling();
  }
}
async function loadModelsView() {
  if (state.view !== 'engines' || modelRequest) return;
  const epoch = modelPollEpoch;
  const ac = new AbortController();
  modelRequest = ac;
  try {
    const data = await api('/api/models/catalog', { signal: deadlineSignal(ac, 15000) });
    if (epoch !== modelPollEpoch || state.view !== 'engines') return;
    modelState.root = data.root || '';
    modelState.freeBytes = data.freeBytes;
    modelState.models = data.models || [];
    modelState.job = data.job || null;
    applyModelState();
    applyModelPolling();
  } catch (e) {
    if (!ac.signal.aborted) throw e;
  } finally { if (modelRequest === ac) modelRequest = null; }
}
async function refreshModelJob() {
  if (state.view !== 'engines' || document.hidden || modelRequest) return;
  const epoch = modelPollEpoch;
  const ac = new AbortController();
  modelRequest = ac;
  let reload = false;
  try {
    const { job } = await api('/api/models/download', { signal: deadlineSignal(ac, 15000) });
    if (epoch !== modelPollEpoch || state.view !== 'engines') return;
    const wasActive = jobIsActive(modelState.job);
    modelState.job = job || null;
    reload = Boolean(modelState.job?.status === 'completed' && wasActive);
    applyModelState();
    applyModelPolling();
  } catch { /* prochain tick */ }
  finally { if (modelRequest === ac) modelRequest = null; }
  if (reload && state.view === 'engines') await loadModelsView().catch(() => {});
}
function applyModelState() {
  const info = $('#models-storage-info');
  if (info) info.textContent = `Dossier : ${modelState.root || '/sdcard/HexoraModels'} · espace libre : ${fmtBytes(modelState.freeBytes)} · les fichiers déjà présents sont vérifiés et réutilisés`;
  renderModelJob();
  renderModelsCatalog();
}
async function startModelDownload(id) {
  const m = modelState.models.find((x) => x.id === id);
  if (!m) return;
  const needed = Math.max(0, m.totalBytes - (Number(m.installedBytes) || 0));
  if (modelState.freeBytes != null && modelState.freeBytes < needed + 128 * 1024 * 1024) {
    alert(`Espace insuffisant : ${fmtBytes(needed)} requis, ${fmtBytes(modelState.freeBytes)} libres sur ${modelState.root}.`);
    return;
  }
  if (!confirm(`Télécharger ${m.name} (${fmtBytes(m.totalBytes)}) ?\n\nTéléchargement long (plusieurs Go) sur ton réseau, vers ${modelState.root}/${m.id}. Reprise et vérification SHA-256 automatiques.`)) return;
  try {
    const r = await api('/api/models/download', { method: 'POST', body: JSON.stringify({ id }) });
    modelState.job = r.job;
    applyModelState();
    applyModelPolling();
  } catch (e) { alert(e.message); }
}
async function modelDownloadControl(action) {
  try {
    const r = await api(`/api/models/download/${action}`, { method: 'POST', body: '{}' });
    if (r && r.job) modelState.job = r.job;
    applyModelState();
    applyModelPolling();
    if (action !== 'pause') setTimeout(() => loadModelsView().catch(() => {}), 1200);
  } catch (e) { alert(e.message); }
}
function renderModelJob() {
  const box = $('#models-job');
  if (!box) return;
  const job = modelState.job;
  if (!job) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.style.display = 'flex';
  const labels = { preparing: 'Préparation', downloading: 'Téléchargement', verifying: 'Vérification', paused: 'En pause', completed: 'Terminé', cancelled: 'Annulé', error: 'Erreur' };
  const pct = Number(job.percent) || 0;
  let detail = `${fmtBytes(job.downloadedBytes)} / ${fmtBytes(job.totalBytes)} (${pct}%)`;
  if (job.status === 'downloading' && job.speedBps) detail += ` · ${fmtBytes(job.speedBps)}/s`;
  if (job.etaSeconds != null && jobIsActive(job)) detail += ` · reste ~${fmtDuration(job.etaSeconds)}`;
  if (job.currentFile && jobIsActive(job)) detail += ` · ${job.currentFile}`;
  if (job.fileCount) detail += ` · ${Math.min(job.fileIndex || 0, job.fileCount)}/${job.fileCount} fichiers`;
  if (job.error) detail += ` · ${job.error}`;
  box.innerHTML = `
    <div class="model-job-head"><strong>${escapeHtml(job.modelId)}</strong><span class="pill">${labels[job.status] || escapeHtml(job.status)}</span></div>
    <div class="model-progress"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>
    <div class="desc">${escapeHtml(detail)}</div>
    <div class="meta">${escapeHtml(job.dest || '')}${job.manifestSource ? ` · manifeste ${escapeHtml(job.manifestSource)}` : ''}</div>
    <div class="row-btns" id="model-job-btns"></div>`;
  const btns = box.querySelector('#model-job-btns');
  const add = (label, cls, fn) => {
    const b = document.createElement('button');
    b.className = `btn ${cls}`;
    b.textContent = label;
    b.onclick = fn;
    btns.appendChild(b);
  };
  if (jobIsActive(job)) {
    add('Pause', 'ghost', () => modelDownloadControl('pause'));
    add('Annuler', 'ghost', () => modelDownloadControl('cancel'));
  } else if (job.status === 'paused') {
    add('Reprendre', 'primary', () => startModelDownload(job.modelId));
    add('Annuler', 'ghost', () => modelDownloadControl('cancel'));
  } else if (job.status === 'error') {
    add('Réessayer', 'primary', () => startModelDownload(job.modelId));
    add('Fermer', 'ghost', () => { modelState.job = null; applyModelState(); });
  } else if (job.status === 'cancelled') {
    add('Fermer', 'ghost', () => { modelState.job = null; applyModelState(); });
  }
}
function renderModelsCatalog() {
  const list = $('#models-catalog');
  if (!list) return;
  list.innerHTML = '';
  const job = modelState.job;
  const active = jobIsActive(job);
  for (const m of modelState.models) {
    const card = document.createElement('div');
    card.className = 'card model-dl-card';
    const isThisJob = job && job.modelId === m.id;
    let stateText;
    if (isThisJob && active) stateText = `Téléchargement ${Number(job.percent) || 0}%`;
    else if (isThisJob && job.status === 'paused') stateText = `En pause à ${Number(job.percent) || 0}%`;
    else if (isThisJob && job.status === 'error') stateText = 'Erreur (voir ci-dessus)';
    else if (m.complete) stateText = 'Installé ✓';
    else if (m.installed) stateText = `Partiel (${fmtBytes(m.installedBytes)})`;
    else stateText = 'Non téléchargé';
    card.innerHTML = `
      <div class="eng-icon">🧠</div>
      <div class="grow">
        <div class="title">${escapeHtml(m.name)}</div>
        <div class="desc">${escapeHtml(m.note || '')}</div>
        <div class="meta${m.complete ? ' ok' : ''}">${escapeHtml(m.id)} · ${fmtBytes(m.totalBytes)} · ${escapeHtml(stateText)}</div>
      </div>`;
    const btn = document.createElement('button');
    btn.className = 'btn primary';
    if (m.complete) {
      btn.textContent = 'Installé';
      btn.disabled = true;
    } else if (active && isThisJob) {
      btn.textContent = 'En cours';
      btn.disabled = true;
    } else if (active && !isThisJob) {
      btn.textContent = 'Occupé';
      btn.disabled = true;
    } else if (isThisJob && job.status === 'paused') {
      btn.textContent = 'Reprendre';
      btn.onclick = () => startModelDownload(m.id);
    } else {
      btn.textContent = 'Télécharger';
      btn.onclick = () => startModelDownload(m.id);
    }
    card.appendChild(btn);
    list.appendChild(card);
  }
}

function updateEnginePill() {
  const sel = (state.engines || []).find((e) => e.key === state.provider);
  const label = $('#engine-label');
  const dot = $('#health-dot');
  if (!label || !dot) return;
  if (!sel) {
    label.textContent = state.provider ? 'moteur…' : 'moteur';
    dot.className = 'dot';
    return;
  }
  const short = sel.key === 'qwen4' ? 'Qwen4' : sel.key === 'hexora' ? 'Hexora Q40'
    : sel.key === 'op15' ? 'OP15' : sel.key === 'custom' ? 'Perso' : (sel.label || sel.key);
  label.textContent = `${short} ${sel.ok ? 'actif' : 'hors ligne'}`;
  dot.className = `dot ${sel.ok ? 'ok' : 'err'}`;
}

async function loadAutomations() {
  const items = await api('/api/automations');
  const list = $('#automations-list');
  list.innerHTML = '';
  if (!items.length) list.innerHTML = '<div class="muted">Aucune routine. Cree une automatisation ci-dessus.</div>';
  for (const a of items) {
    const card = document.createElement('div');
    card.className = 'card auto-card';
    const next = a.nextRunAt ? new Date(a.nextRunAt).toLocaleString('fr-FR') : '-';
    const last = a.lastRunAt ? new Date(a.lastRunAt).toLocaleString('fr-FR') : 'jamais';
    const pending = a.pendingApproval;
    const stateLabel = { running: 'en cours', waiting_user: 'attente toi', error: 'erreur', idle: 'prête' }[a.state] || a.state || 'idle';
    card.innerHTML = `
      <div class="grow">
        <div class="title">${escapeHtml(a.name)} <span class="${a.enabled ? 'badge-ok' : 'muted'}">${a.enabled ? 'active' : 'en pause'}</span> <span class="pill ${a.state === 'error' ? 'err' : (a.state === 'waiting_user' ? '' : 'ok')}">${escapeHtml(stateLabel)}</span></div>
        <div class="desc">${escapeHtml(a.prompt)}</div>
        <div class="meta">toutes les ${a.intervalMinutes} min · moteur ${escapeHtml(a.provider)} · validation ${a.requireApproval !== false ? 'requise' : 'auto'}${a.silent ? ' · silencieux' : ''} · dernier: ${last} · prochain: ${a.enabled ? next : '-'}</div>
        ${pending ? `<div class="summary"><b>Validation requise</b> — demandé ${new Date(pending.requestedAt).toLocaleString('fr-FR')}
          <div class="row"><button class="btn primary" data-act="approve">Valider</button><button class="btn ghost" data-act="refuse">Refuser</button></div></div>` : ''}
        ${a.lastResult ? `<div class="summary">Dernier resultat : ${escapeHtml(a.lastResult)}</div>` : ''}
        <div class="row">
          <button class="btn ghost" data-act="run">Lancer maintenant</button>
          <button class="btn ghost" data-act="toggle">${a.enabled ? 'Mettre en pause' : 'Activer'}</button>
          ${a.lastSessionId ? '<button class="btn ghost" data-act="open">Ouvrir la session</button>' : ''}
          <button class="btn ghost" data-act="del">Supprimer</button>
        </div>
      </div>`;
    card.querySelector('[data-act="run"]').onclick = async () => {
      card.querySelector('[data-act="run"]').textContent = '...';
      try {
        const res = await api(`/api/automations/${a.id}/run`, { method: 'POST' });
        if (res.sessionId) { await loadAutomations(); await openSession(res.sessionId); }
      } catch (e) { alert(e.message); }
    };
    const approveBtn = card.querySelector('[data-act="approve"]');
    if (approveBtn) approveBtn.onclick = async () => {
      approveBtn.disabled = true;
      try {
        const res = await api(`/api/automations/${a.id}/validate`, { method: 'POST', body: JSON.stringify({ approve: true }) });
        await loadAutomations();
        if (res && res.sessionId) await openSession(res.sessionId);
      } catch (e) { alert(e.message); approveBtn.disabled = false; }
    };
    const refuseBtn = card.querySelector('[data-act="refuse"]');
    if (refuseBtn) refuseBtn.onclick = async () => {
      refuseBtn.disabled = true;
      try {
        await api(`/api/automations/${a.id}/validate`, { method: 'POST', body: JSON.stringify({ approve: false }) });
        await loadAutomations();
      } catch (e) { alert(e.message); refuseBtn.disabled = false; }
    };
    card.querySelector('[data-act="toggle"]').onclick = async () => {
      await api(`/api/automations/${a.id}`, { method: 'POST', body: JSON.stringify({ enabled: !a.enabled }) });
      loadAutomations().catch(() => {});
    };
    card.querySelector('[data-act="del"]').onclick = async () => {
      await api(`/api/automations/${a.id}`, { method: 'DELETE' });
      loadAutomations().catch(() => {});
    };
    const openBtn = card.querySelector('[data-act="open"]');
    if (openBtn) openBtn.onclick = () => openSession(a.lastSessionId);
    list.appendChild(card);
  }
}

async function loadTools() {
  const [tools, journal] = await Promise.all([api('/api/tools'), api('/api/tools/journal')]);
  const list = $('#tools-list');
  list.innerHTML = '';
  const groupOf = (t) => {
    const id = t.id || '';
    if (id.startsWith('op15_toolkit')) return 'OP15 Toolkit (API 8766)';
    if (id.startsWith('tk_')) return 'OP15 Toolkit · outils natifs';
    if (t.source === 'mcp' || t.kind === 'mcp') return `MCP · ${t.mcpServerName || t.mcpServerId || 'serveur'}`;
    if (id.startsWith('root_')) return 'Root (su / Magisk)';
    if (id.startsWith('oem_')) return 'OEM (ColorOS / OnePlus)';
    if (id.startsWith('aicore_')) return 'IA locale — AICore / Gemini Nano';
    if (id.startsWith('aiunit_')) return 'IA locale — AI Unit (com.oplus.aiunit)';
    if (id.startsWith('web_')) return 'Recherche Web';
    if (id.startsWith('android_')) return 'Android (adb)';
    if (id.startsWith('memory_')) return 'Mémoire';
    if (id === 'device_shell' || id === 'cli_run') return 'Shell borné / CLI';
    if (id.startsWith('note_')) return 'Notes';
    return 'Harnais';
  };
  const order = ['Harnais', 'M?moire', 'Notes', 'Android (adb)', 'Shell born? / CLI', 'Root (su / Magisk)', 'OEM (ColorOS / OnePlus)', 'IA locale ? AICore / Gemini Nano', 'IA locale ? AI Unit (com.oplus.aiunit)', 'Recherche Web', 'OP15 Toolkit (API 8766)', 'OP15 Toolkit ? outils natifs'];
  const byGroup = new Map();
  for (const t of tools) {
    const g = groupOf(t);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(t);
  }
  for (const group of [...order, ...[...byGroup.keys()].filter((g) => !order.includes(g))]) {
    const items = byGroup.get(group);
    if (!items || !items.length) continue;
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = `${group} · ${items.filter((t) => t.enabled && t.available).length}/${items.length}`;
    list.appendChild(title);
    for (const t of items) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="grow">
          <div class="title-row">
            <div class="title">${escapeHtml(t.id)} <span class="pill">${escapeHtml(t.actionClass || 'act_reversible')}</span> <span class="pill">${escapeHtml(t.source || t.kind || 'builtin')}</span>${t.confirm ? ' <span class="pill">UI only</span>' : ''}${t.mcpServerName ? ` <span class="pill">MCP · ${escapeHtml(t.mcpServerName)}</span>` : ''}</div>
            <button class="pin-btn${t.pinned ? ' active' : ''}" title="${t.pinned ? 'Ne plus épingler' : 'Épingler (toujours proposé au modèle)'}">${t.pinned ? '★' : '☆'}</button>
          </div>
          <div class="desc">${escapeHtml(t.description)}</div>
          <div class="meta${t.available ? '' : ' err'}">${escapeHtml(t.kind)} · ${t.available ? 'disponible' : `indisponible (${escapeHtml(t.reason || '')})`}</div>
        </div>
        <label class="switch"><input type="checkbox" ${t.enabled ? 'checked' : ''} /><span></span></label>`;
      card.querySelector('.pin-btn').onclick = async () => {
        await api(`/api/tools/${t.id}`, { method: 'POST', body: JSON.stringify({ pinned: !t.pinned }) });
        loadTools().catch(() => {});
      };
      card.querySelector('input').onchange = async (ev) => {
        await api(`/api/tools/${t.id}`, { method: 'POST', body: JSON.stringify({ enabled: ev.target.checked }) });
        loadTools().catch(() => {});
      };
      list.appendChild(card);
    }
  }
  const jl = $('#journal-list');
  jl.innerHTML = '';
  if (!journal.length) {
    jl.innerHTML = '<div class="muted">Aucun appel d\'outil enregistré pour l\'instant.</div>';
  }
  for (const j of journal) {
    const card = document.createElement('div');
    card.className = 'card journal-item';
    const date = new Date(j.time).toLocaleString('fr-FR');
    card.innerHTML = `
      <div class="grow">
        <div class="title">${escapeHtml(j.toolId)} <span class="${j.ok ? 'badge-ok' : 'badge-err'}">${j.ok ? 'ok' : 'échec'}</span> · ${j.durationMs} ms</div>
        <div class="meta">${escapeHtml(date)}</div>
        <div class="summary">${escapeHtml(j.summary || '')}</div>
      </div>`;
    jl.appendChild(card);
  }
}

async function loadMemory() {
  const items = await api('/api/memory');
  const list = $('#memory-list');
  list.innerHTML = '';
  if (!items.length) list.innerHTML = '<div class="muted">Aucun souvenir enregistré.</div>';
  for (const m of items) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="grow">
        <div class="summary">${escapeHtml(m.text)}</div>
        <div class="meta">source=${escapeHtml(m.source || '?')} · ${new Date(m.createdAt).toLocaleString('fr-FR')}</div>
      </div>
      <button class="btn ghost" title="Retirer">✕</button>`;
    card.querySelector('button').onclick = async () => {
      await api(`/api/memory/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
      loadMemory().catch(() => {});
    };
    list.appendChild(card);
  }
}

async function loadAppCards() {
  const list = $('#appcards-list');
  if (!list) return;
  const items = await api('/api/app-cards');
  list.innerHTML = '';
  if (!items.length) list.innerHTML = '<div class="muted">Aucune carte d\'application.</div>';
  for (const c of items) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="grow">
        <div class="title">${escapeHtml(c.package)}${c.builtin ? ' · intégrée' : ''}</div>
        <div class="desc">${escapeHtml(c.note)}</div>
      </div>
      <button class="btn ghost" title="${c.builtin ? 'Carte intégrée (réinitialisable)' : 'Supprimer'}">✕</button>`;
    card.querySelector('button').onclick = async () => {
      await api(`/api/app-cards/${encodeURIComponent(c.package)}`, { method: 'DELETE' });
      loadAppCards().catch(() => {});
    };
    list.appendChild(card);
  }
}

// ---------- fournisseurs / santé ----------
async function loadHealth() {
  try {
    const h = await api('/api/health');
    const adbTxt = h.adb?.ok ? `adb ${h.adb.devices.length} appareil(s)` : 'adb indisponible';
    $('#health-text').textContent = `backend ok · ${adbTxt}`;
  } catch {
    $('#health-text').textContent = 'backend injoignable';
  }
}

async function loadProviders() {
  state.providers = await api('/api/providers');
  const sel = $('#provider-select');
  sel.innerHTML = '';
  for (const [key, p] of Object.entries(state.providers)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = p.label || key;
    sel.appendChild(opt);
  }
  if (!state.providers[state.provider]) state.provider = Object.keys(state.providers)[0] || 'qwen4';
  sel.value = state.provider;
  const autoSel = $('#auto-provider');
  if (autoSel) {
    const prev = autoSel.value;
    autoSel.innerHTML = '';
    for (const [key, p] of Object.entries(state.providers)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = p.label || key;
      autoSel.appendChild(opt);
    }
    if (state.providers[prev]) autoSel.value = prev;
    else autoSel.value = state.provider;
  }
}

async function testProvider() {
  const dlg = $('#settings-dialog');
  const key = dlg.dataset.key;
  const out = $('#settings-test');
  out.textContent = 'Test en cours...';
  try {
    const r = await api(`/api/providers/${key}/test`, { method: 'POST' });
    out.textContent = r.ok
      ? `OK HTTP ${r.status} en ${r.latencyMs} ms — ${String(r.body || '').slice(0, 120)}`
      : `ECHEC ${r.status || ''} ${r.error || ''} (${r.endpoint || ''})`;
  } catch (e) {
    out.textContent = `Erreur test : ${e.message}`;
  }
}

async function onProviderChange() {
  const value = $('#provider-select').value;
  enginePoll.cancel();
  state.provider = value;
  updateEnginePill();
  localStorage.setItem('hexora.provider', value);
  if (state.sessionId) {
    try { await api(`/api/sessions/${state.sessionId}/model`, { method: 'POST', body: JSON.stringify({ provider: value }) }); } catch {}
  }
  await loadEngines().catch(() => {});
}

function openSettings() {
  const key = state.provider;
  const p = state.providers[key];
  if (!p) return;
  const fields = $('#settings-fields');
  const field = (label, name, value, type = 'text', extra = '') => `
    <label class="field">${label}
      <input data-name="${name}" type="${type}" value="${escapeHtml(value ?? '')}" ${extra} />
    </label>`;
  const check = (label, name, checked) => `
    <label class="field row"><span>${label}</span><input data-name="${name}" type="checkbox" ${checked ? 'checked' : ''} /></label>`;
  fields.innerHTML =
    field('Libellé', 'label', p.label) +
    field('URL de base (…/v1)', 'baseUrl', p.baseUrl) +
    field('Modèle', 'model', p.model) +
    field('Clé API (laisser vide pour changer)', 'apiKey', '', 'password') +
    field('max_tokens', 'maxTokens', p.maxTokens, 'number') +
    check('Tool calling natif', 'supportsTools', p.supportsTools) +
    check('Vision (image_url)', 'supportsVision', p.supportsVision) +
    check('Streaming SSE', 'stream', p.stream) +
    check('enable_thinking=false (Qwen3.5/OP15)', 'thinkingKwarg', p.thinkingKwarg);
  const dlg = $('#settings-dialog');
  dlg.dataset.key = key;
  $('#settings-test').textContent = '';
  dlg.showModal();
}

async function saveSettings() {
  const dlg = $('#settings-dialog');
  const key = dlg.dataset.key;
  const body = {};
  dlg.querySelectorAll('[data-name]').forEach((el) => {
    if (el.type === 'checkbox') body[el.dataset.name] = el.checked;
    else if (el.dataset.name === 'maxTokens') body.maxTokens = Number(el.value) || 768;
    else if (el.dataset.name === 'apiKey') { if (el.value.trim()) body.apiKey = el.value.trim(); }
    else body[el.dataset.name] = el.value;
  });
  try {
    await api(`/api/providers/${key}`, { method: 'POST', body: JSON.stringify(body) });
    dlg.close();
    await loadProviders();
    await loadHealth();
  } catch (e) {
    alert(e.message);
  }
}

// ---------- événements ----------
function autoGrow() {
  const ta = $('#input');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
}

// ---------- voix (Web Speech API du navigateur) ----------
let recog = null;

function updateSpeakBtn() {
  const b = $('#speak-btn');
  if (b) b.setAttribute('aria-pressed', String(Boolean(state.tts)));
}

function speakText(text) {
  if (!state.tts) return;
  try {
    const clean = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#*`_>]/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .slice(0, 1200);
    if (!('speechSynthesis' in window)) {
      // WebView Android : pas de Web Speech API, lecture par le TTS natif du téléphone.
      api('/api/oem/speak', { method: 'POST', body: JSON.stringify({ text: clean }) }).catch(() => {});
      return;
    }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = 'fr-FR';
    speechSynthesis.speak(u);
  } catch {}
}

function toggleSpeak() {
  state.tts = !state.tts;
  localStorage.setItem('hexora.tts', state.tts ? '1' : '0');
  updateSpeakBtn();
  if (!state.tts && 'speechSynthesis' in window) speechSynthesis.cancel();
}

let micBusy = false;
async function toggleMic() {
  if (micBusy) return;
  const btn = $('#mic-btn');
  const input = $('#input');
  micBusy = true;
  btn?.setAttribute('aria-pressed', 'true');
  try {
    // STT natif Android via le pont (SpeechRecognizer), fonctionne dans la WebView.
    // 12 s : laisse le temps de commencer à parler (l'ancien délai de 6 s coupait trop tôt).
    const res = await api('/api/oem/listen', { method: 'POST', body: JSON.stringify({ language: 'fr-FR', timeout_ms: 12000 }) });
    if (res && res.ok && res.text) {
      const base = (input?.value || '').trim();
      if (input) {
        input.value = base ? `${base} ${res.text}` : res.text;
        autoGrow();
        input.focus();
      }
    } else if (res && res.text && /Aucune parole/i.test(res.text)) {
      if (input) input.placeholder = 'Aucune parole reconnue — réessaie et parle plus près du micro.';
      const btnEl = $('#mic-btn');
      if (btnEl) btnEl.title = res.text;
    } else {
      alert((res && (res.error || res.text)) || 'Aucune parole reconnue');
    }
  } catch (e) {
    alert(`Micro indisponible : ${e.message}`);
  } finally {
    micBusy = false;
    btn?.setAttribute('aria-pressed', 'false');
  }
}

// ---------- Agents multiples & compétences (skills) ----------
function renderAgentSelect() {
  const sel = $('#agent-select');
  if (!sel) return;
  const list = state.agents.length ? state.agents : [{ id: 'agent_default', name: 'Hexora' }];
  if (!list.some((a) => a.id === state.agentId)) state.agentId = list[0].id;
  sel.innerHTML = list.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('');
  sel.value = state.agentId;
  sel.onchange = async () => {
    state.agentId = sel.value;
    localStorage.setItem('hexora.agent', state.agentId);
    if (state.sessionId) {
      try { await api(`/api/sessions/${state.sessionId}/agent`, { method: 'POST', body: JSON.stringify({ agentId: state.agentId }) }); }
      catch (e) { alert(e.message); }
    }
  };
}

function renderAgentsLists() {
  const agentsList = $('#agents-list');
  const skillsList = $('#skills-list');
  if (agentsList) {
    agentsList.innerHTML = '';
    for (const a of state.agents) {
      const card = document.createElement('div');
      card.className = 'card';
      const skills = (a.skills || []).map((id) => state.skills.find((s) => s.id === id)?.name || id).join(', ');
      card.innerHTML = `
        <div class="grow">
          <div class="summary">${escapeHtml(a.name)} ${a.builtin ? '<span class="pill">défaut</span>' : ''}</div>
          <div class="meta">${escapeHtml(a.description || '')} · ${escapeHtml(a.mode || 'LOCAL')} · ${escapeHtml(a.provider || 'qwen4')}</div>
          ${a.allowedTools && a.allowedTools.length ? `<div class="meta">Outils : ${escapeHtml(a.allowedTools.join(', '))}</div>` : ''}
          ${skills ? `<div class="meta">Compétences : ${escapeHtml(skills)}</div>` : ''}
        </div>
        <button class="btn ghost sm" data-use title="Utiliser cet agent dans le chat">Utiliser</button>
        <button class="btn ghost sm" data-edit title="Modifier">✎</button>
        ${a.builtin ? '' : '<button class="btn ghost sm" data-del title="Supprimer">✕</button>'}`;
      card.querySelector('[data-edit]').onclick = () => {
        state.editingAgentId = a.id;
        $('#agent-name').value = a.name || '';
        $('#agent-desc').value = a.description || '';
        $('#agent-provider').value = a.provider || 'qwen4';
        $('#agent-mode').value = a.mode || 'LOCAL';
        $('#agent-prompt').value = a.systemPrompt || '';
        $('#agent-tools').value = (a.allowedTools || []).join(', ');
        const wanted = new Set(a.skills || []);
        [...($('#agent-skills')?.options || [])].forEach((o) => { o.selected = wanted.has(o.value); });
        const submit = $('#agent-form button[type="submit"]');
        if (submit) submit.textContent = "Mettre à jour l'agent";
        $('#agent-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      card.querySelector('[data-use]').onclick = async () => {
        state.agentId = a.id;
        localStorage.setItem('hexora.agent', state.agentId);
        renderAgentSelect();
        if (state.sessionId) {
          try { await api(`/api/sessions/${state.sessionId}/agent`, { method: 'POST', body: JSON.stringify({ agentId: a.id }) }); }
          catch (e) { alert(e.message); }
        }
        switchView('chat');
      };
      const del = card.querySelector('[data-del]');
      if (del) del.onclick = async () => {
        try { await api(`/api/agents/${encodeURIComponent(a.id)}`, { method: 'DELETE' }); await loadAgents(); }
        catch (e) { alert(e.message); }
      };
      agentsList.appendChild(card);
    }
  }
  if (skillsList) {
    skillsList.innerHTML = '';
    if (!state.skills.length) skillsList.innerHTML = '<div class="muted">Aucune compétence. Crée-en une ci-dessus.</div>';
    for (const s of state.skills) {
      const card = document.createElement('div');
      card.className = 'card';
      const tools = (s.allowedTools || []).slice(0, 6).join(', ');
      const conns = (s.connectors || []).join(', ');
      card.innerHTML = `
        <div class="grow">
          <div class="summary">${escapeHtml(s.name)} ${s.builtin ? '<span class="pill">prédéfini</span>' : ''} ${s.enabled === false ? '<span class="pill">off</span>' : ''}</div>
          <div class="meta">${escapeHtml(s.description || '')}</div>
          ${s.whenToUse ? `<div class="meta">Quand : ${escapeHtml(s.whenToUse)}</div>` : ''}
          ${tools ? `<div class="meta">Outils : ${escapeHtml(tools)}</div>` : ''}
          ${conns ? `<div class="meta">Connecteurs : ${escapeHtml(conns)}</div>` : ''}
          ${s.policy && (s.policy.maxSteps || s.policy.mode) ? `<div class="meta">Policy : ${s.policy.maxSteps ? `max ${s.policy.maxSteps} étapes` : ''}${s.policy.mode ? ` · ${s.policy.mode}` : ''}</div>` : ''}
          <div class="meta">${escapeHtml((s.systemAddendum || s.instructions || '').slice(0, 160))}</div>
        </div>
        <button class="btn ghost sm" data-use title="Activer ce skill dans le chat">Utiliser</button>
        <button class="btn ghost sm" data-edit title="Modifier">✎</button>
        <button class="btn ghost sm" data-del title="Supprimer">✕</button>`;
      card.querySelector('[data-edit]').onclick = () => {
        state.editingSkillId = s.id;
        $('#skill-name').value = s.name || '';
        $('#skill-desc').value = s.description || '';
        $('#skill-when').value = s.whenToUse || '';
        $('#skill-instructions').value = s.systemAddendum || s.instructions || '';
        $('#skill-tools').value = (s.allowedTools || []).join(', ');
        $('#skill-connectors').value = (s.connectors || []).join(', ');
        $('#skill-steps').value = s.policy?.maxSteps || '';
        $('#skill-mode').value = s.policy?.mode || '';
        const submit = $('#skill-form button[type="submit"]');
        if (submit) submit.textContent = 'Mettre à jour';
        $('#skill-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      card.querySelector('[data-use]').onclick = async () => {
        try {
          const next = [...new Set([...(state.activeSkillIds || []), s.id])];
          if (!state.sessionId) await ensureSession();
          const r = await api(`/api/sessions/${state.sessionId}/skills`, { method: 'POST', body: JSON.stringify({ ids: next }) });
          state.activeSkillIds = r.activeSkillIds || next;
          if (r.warnings && r.warnings.length) alert(`Skill activé avec avertissements connecteurs : ${r.warnings.map((w) => `${w.skill}: ${w.connector}`).join(', ')}`);
          renderActiveSkills();
          switchView('chat');
        } catch (e) { alert(e.message); }
      };
      card.querySelector('[data-del]').onclick = async () => {
        try { await api(`/api/skills/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); await loadAgents(); }
        catch (e) { alert(e.message); }
      };
      skillsList.appendChild(card);
    }
  }
}

async function loadProcedures() {
  const list = $('#procedures-list');
  if (!list) return;
  const procs = await api('/api/procedures');
  list.innerHTML = '';
  if (!procs.length) { list.innerHTML = '<div class="muted">Aucune macro enregistrée (une macro est créée après une tâche réussie avec ≥ 2 étapes).</div>'; return; }
  for (const p of procs) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="grow">
        <div class="summary">${escapeHtml(p.goal || p.id)}</div>
        <div class="meta">${p.steps.length} étapes · ${p.uses || 1} utilisation(s)${p.steps.some((s) => s.sensitive) ? ' · étapes sensibles (confirmation requise)' : ''}</div>
        <div class="meta">${escapeHtml(p.steps.map((s) => s.toolId).join(' → '))}</div>
      </div>
      <button class="btn ghost sm" data-replay title="Rejouer la macro sans LLM">Rejouer</button>`;
    card.querySelector('[data-replay]').onclick = async () => {
      try {
        let r = await api(`/api/procedures/${encodeURIComponent(p.id)}/replay`, { method: 'POST', body: JSON.stringify({}) });
        if (r.needsConfirm) {
          const listTxt = (r.sensitive || []).map((x) => `${x.index + 1}. ${x.description}`).join('\n');
          if (!confirm(`Cette macro contient ${r.sensitive.length} étape(s) sensible(s) :\n${listTxt}\n\nConfirmer leur exécution ?`)) return;
          r = await api(`/api/procedures/${encodeURIComponent(p.id)}/replay`, { method: 'POST', body: JSON.stringify({ approve: true }) });
        }
        if (r.sessionId) await openSession(r.sessionId);
        if (!r.ok && r.error) alert(r.error);
      } catch (e) { alert(e.message); }
    };
    list.appendChild(card);
  }
}

async function loadAgents() {
  loadProcedures().catch(() => {});
  const [agents, skills] = await Promise.all([api('/api/agents'), api('/api/skills')]);
  state.agents = Array.isArray(agents) ? agents : [];
  state.skills = Array.isArray(skills) ? skills : [];
  renderAgentSelect();
  renderAgentsLists();
  const providerSel = $('#agent-provider');
  if (providerSel) {
    const current = providerSel.value;
    const keys = Object.keys(state.providers || {});
    const list = keys.length ? keys : ['qwen4'];
    providerSel.innerHTML = list.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml((state.providers[k] && state.providers[k].label) || k)}</option>`).join('');
    if (list.includes(current)) providerSel.value = current;
  }
  const skillSel = $('#agent-skills');
  if (skillSel) {
    const selected = new Set([...skillSel.selectedOptions].map((o) => o.value));
    skillSel.innerHTML = state.skills.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    [...skillSel.options].forEach((o) => { o.selected = selected.has(o.value); });
  }
}

function initAgentsUI() {
  const agentForm = $('#agent-form');
  if (agentForm) agentForm.onsubmit = async (ev) => {
    ev.preventDefault();
    const name = ($('#agent-name')?.value || '').trim();
    if (!name) return;
    const skillIds = [...($('#agent-skills')?.selectedOptions || [])].map((o) => o.value);
    const tools = ($('#agent-tools')?.value || '').split(',').map((x) => x.trim()).filter(Boolean);
    try {
      const payload = {
        name,
        description: ($('#agent-desc')?.value || '').trim(),
        provider: $('#agent-provider')?.value || state.provider,
        mode: $('#agent-mode')?.value || 'LOCAL',
        systemPrompt: ($('#agent-prompt')?.value || '').trim(),
        allowedTools: tools,
        skills: skillIds,
      };
      let a;
      if (state.editingAgentId) {
        a = await api(`/api/agents/${encodeURIComponent(state.editingAgentId)}`, { method: 'PATCH', body: JSON.stringify(payload) });
        state.editingAgentId = null;
      } else {
        a = await api('/api/agents', { method: 'POST', body: JSON.stringify(payload) });
        state.agentId = a.id;
        localStorage.setItem('hexora.agent', state.agentId);
      }
      agentForm.reset();
      const submit = agentForm.querySelector('button[type="submit"]');
      if (submit) submit.textContent = "Créer l'agent";
      await loadAgents();
    } catch (e) { alert(e.message); }
  };
  const skillForm = $('#skill-form');
  if (skillForm) skillForm.onsubmit = async (ev) => {
    ev.preventDefault();
    const name = ($('#skill-name')?.value || '').trim();
    if (!name) return;
    try {
      const steps = Number($('#skill-steps')?.value);
      const mode = ($('#skill-mode')?.value || '').trim();
      const connectors = ($('#skill-connectors')?.value || '').split(',').map((x) => x.trim()).filter(Boolean);
      const allowedTools = ($('#skill-tools')?.value || '').split(',').map((x) => x.trim()).filter(Boolean);
      const body = {
        name,
        description: ($('#skill-desc')?.value || '').trim(),
        whenToUse: ($('#skill-when')?.value || '').trim(),
        instructions: ($('#skill-instructions')?.value || '').trim(),
        systemAddendum: ($('#skill-instructions')?.value || '').trim(),
        allowedTools,
        connectors,
        policy: { maxSteps: Number.isFinite(steps) && steps > 0 ? steps : null, mode: mode || null, confirm: 'inherit' },
      };
      if (state.editingSkillId) {
        await api(`/api/skills/${encodeURIComponent(state.editingSkillId)}`, { method: 'PATCH', body: JSON.stringify(body) });
        state.editingSkillId = null;
      } else {
        await api('/api/skills', { method: 'POST', body: JSON.stringify(body) });
      }
      const submit = skillForm.querySelector('button[type="submit"]');
      if (submit) submit.textContent = 'Créer la compétence';
      skillForm.reset();
      await loadAgents();
    } catch (e) { alert(e.message); }
  };
  const refresh = $('#agents-refresh');
  if (refresh) refresh.onclick = () => loadAgents().catch((e) => alert(e.message));
  const procRefresh = $('#procedures-refresh');
  if (procRefresh) procRefresh.onclick = () => loadProcedures().catch((e) => alert(e.message));
  loadAgents().catch(() => {});
  loadProcedures().catch(() => {});
}

function init() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => { switchView(t.dataset.view); closeDrawer(); };
  });
  $('#menu-btn').onclick = openDrawer;
  $('#drawer-close').onclick = closeDrawer;
  $('#drawer-backdrop').onclick = closeDrawer;
  document.querySelectorAll('.tabbar-item').forEach((t) => {
    t.onclick = () => {
      if (t.dataset.tab === 'more') { openDrawer(); return; }
      switchView(t.dataset.view);
      closeDrawer();
    };
  });
  const moreBtn = $('#more-btn');
  const composerExtra = $('#composer-extra');
  if (moreBtn && composerExtra) {
    moreBtn.onclick = () => {
      const open = composerExtra.hidden;
      composerExtra.hidden = !open;
      moreBtn.setAttribute('aria-expanded', String(open));
      moreBtn.textContent = open ? '＋ Moins' : '＋ Plus';
    };
  }
  $('#engine-pill').onclick = () => { switchView('engines'); };
  $('#engines-refresh').onclick = () => { loadEngines().catch((e) => alert(e.message)); loadModelsView().catch((e) => alert(e.message)); };
$('#models-refresh').onclick = () => loadModelsView().catch((e) => alert(e.message));
  $('#mode-btn').onclick = cycleMode;
  updateModeBtn();
  initAgentsUI();
  const connRefresh = $('#connectors-refresh');
  if (connRefresh) connRefresh.onclick = () => { loadConnectors().catch((e) => alert(e.message)); loadMcpServers().catch(() => {}); loadGmailStatus().catch(() => {}); };
  const pkgSave = $('#pkg-allow-save');
  if (pkgSave) pkgSave.onclick = () => savePolicyPackages();
  const cdpSave = $('#cdp-save');
  if (cdpSave) cdpSave.onclick = () => savePolicyPackages();
  const cdpTest = $('#cdp-test');
  if (cdpTest) cdpTest.onclick = async () => {
    const st = $('#cdp-status');
    if (st) st.textContent = 'Test CDP…';
    try {
      const r = await api('/api/policy/cdp/test', { method: 'POST' });
      if (st) st.textContent = r.ok ? `CDP OK — ${r.tabs.length} onglet(s) : ${r.tabs.slice(0, 3).map((t) => t.title || t.url).join(' | ')}` : `CDP indisponible : ${r.error}`;
    } catch (e) { if (st) st.textContent = `CDP indisponible : ${e.message}`; }
  };
  const connPill = $('#conn-health');
  if (connPill) connPill.onclick = () => switchView('connectors');
  loadConnectors().catch(() => {});
  document.querySelectorAll('.chip[data-quick]').forEach((c) => {
    c.onclick = () => {
      const q = c.dataset.quick === 'screen'
        ? "Utilise android_screenshot pour capturer l'écran actuel, puis décris ce qui est affiché."
        : c.dataset.quick === 'ui'
          ? "Utilise android_ui pour lire l'écran actuel et résume ce qui est affiché."
          : c.dataset.quick === 'web'
            ? "Utilise web_research pour rechercher les dernières actualités sur Android 16, puis synthétise en citant [SOURCE n]."
            : "Utilise android_launch pour ouvrir com.android.settings (Paramètres Android).";
      switchView('chat');
      sendMessage(q);
    };
  });
  $('#new-chat').onclick = newChat;
  const overlayBtn = $('#overlay-toggle');
  let overlayOn = false;
  const paintOverlay = () => {
    if (!overlayBtn) return;
    overlayBtn.textContent = overlayOn ? '🪟 Mode flottant : ON' : '🪟 Mode flottant';
    overlayBtn.classList.toggle('primary', overlayOn);
  };
  paintOverlay();
  if (overlayBtn) overlayBtn.onclick = async () => {
    overlayBtn.disabled = true;
    try {
      const res = await api('/api/oem/overlay', { method: 'POST', body: JSON.stringify({ enable: !overlayOn }) });
      overlayOn = res.active === true;
      paintOverlay();
      if (res.text && !overlayOn && !/desactive/i.test(res.text)) alert(res.text);
    } catch (e) {
      alert(`Mode flottant : ${e.message}`);
    } finally {
      overlayBtn.disabled = false;
    }
  };
  $('#provider-select').onchange = onProviderChange;
  $('#btn-settings').onclick = openSettings;
  $('#settings-save').onclick = saveSettings;
  $('#settings-close').onclick = () => $('#settings-dialog').close();
  $('#settings-test-btn').onclick = testProvider;
  $('#stop-btn').onclick = stopStream;
  $('#mic-btn').onclick = toggleMic;
  $('#speak-btn').onclick = toggleSpeak;
  updateSpeakBtn();
  $('#attach-btn').onclick = () => $('#file-input').click();
  const mirrorImg = $('#screen-mirror');
  if (mirrorImg) mirrorImg.onclick = () => refreshMirror(true);
  const mirrorAuto = $('#mirror-auto');
  if (mirrorAuto) mirrorAuto.onchange = () => refreshMirror(true);

  // OP15 : terminal + rafraichissement manuel
  const termOut = $('#term-out');
  if (termOut) termOut.textContent = 'Prêt — commandes exécutées sur le téléphone via adb (root coché = su).\n';
  $('#op15-refresh').onclick = () => loadOp15();
  $('#gmail-save').onclick = () => saveGmailConfig().catch((e) => alert(e.message));
  $('#gmail-connect').onclick = connectGmail;
  $('#gmail-disconnect').onclick = async () => {
    await api('/api/gmail/disconnect', { method: 'POST' }).catch(() => {});
    loadGmailStatus().catch(() => {});
  };
  $('#mcp-add').onclick = async () => {
    const name = $('#mcp-name').value.trim();
    const url = $('#mcp-url').value.trim();
    const headers = $('#mcp-headers').value.trim();
    if (!name || !url) { alert('Nom et URL MCP requis'); return; }
    try {
      const r = await api('/api/mcp/servers', { method: 'POST', body: JSON.stringify({ name, url, headers: headers || undefined }) });
      if (r.error) alert(`Serveur ajouté mais erreur de connexion : ${r.error}`);
      $('#mcp-name').value = '';
      $('#mcp-url').value = '';
      $('#mcp-headers').value = '';
      await loadMcpServers();
    } catch (e) { alert(e.message); }
  };
  $('#term-clear').onclick = () => { if (termOut) termOut.textContent = 'Prêt.\n'; };
  $('#term-form').onsubmit = (ev) => {
    ev.preventDefault();
    const inp = $('#term-input');
    const cmd = inp.value;
    inp.value = '';
    runTerm(cmd);
  };
  document.querySelectorAll('#term-presets .chip').forEach((b) => {
    b.onclick = () => runTerm(b.dataset.cmd);
  });
  $('#term-input').addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowUp') {
      if (termHistIdx > 0) { termHistIdx--; ev.target.value = termHistory[termHistIdx] || ''; }
      ev.preventDefault();
    } else if (ev.key === 'ArrowDown') {
      if (termHistIdx < termHistory.length - 1) { termHistIdx++; ev.target.value = termHistory[termHistIdx] || ''; }
      else { termHistIdx = termHistory.length; ev.target.value = ''; }
      ev.preventDefault();
    }
  });
  $('#file-input').onchange = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name || '')) {
      try {
        const image = await fileToResizedDataUrl(file, 768, 0.85);
        state.attachment = { kind: 'image', name: file.name, image };
        renderAttachmentChip();
      } catch (e) {
        alert(`Image illisible : ${e.message}`);
      }
      return;
    }
    if (file.size > 200000) { alert('Fichier trop volumineux (max 200 Ko).'); return; }
    const text = await file.text();
    state.attachment = { kind: 'text', name: file.name, text: text.slice(0, 20000) };
    renderAttachmentChip();
  };
  $('#appcard-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const pkg = $('#appcard-pkg').value.trim();
    const note = $('#appcard-note').value.trim();
    if (!pkg || !note) return;
    try {
      await api('/api/app-cards', { method: 'POST', body: JSON.stringify({ package: pkg, note }) });
      $('#appcard-pkg').value = '';
      $('#appcard-note').value = '';
      await loadAppCards();
    } catch (e) { alert(e.message); }
  };

  $('#auto-refresh').onclick = () => loadAutomations().catch((e) => alert(e.message));
  $('#auto-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const name = $('#auto-name').value.trim();
    const prompt = $('#auto-prompt').value.trim();
    const intervalMinutes = Number($('#auto-interval').value) || 60;
    const provider = $('#auto-provider').value || state.provider;
    const requireApproval = $('#auto-approval') ? $('#auto-approval').checked : true;
    const silent = $('#auto-silent') ? $('#auto-silent').checked : false;
    if (!name || !prompt) return;
    try {
      await api('/api/automations', { method: 'POST', body: JSON.stringify({ name, prompt, intervalMinutes, provider, requireApproval, silent }) });
      $('#auto-name').value = '';
      $('#auto-prompt').value = '';
      if ($('#auto-silent')) $('#auto-silent').checked = false;
      await loadAutomations();
    } catch (e) { alert(e.message); }
  };

  $('#composer').onsubmit = (ev) => {
    ev.preventDefault();
    const input = $('#input');
    const text = input.value;
    if ((!text.trim() && !state.attachment) || state.streaming) return;
    input.value = '';
    autoGrow();
    sendMessage(text);
  };
  $('#input').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  $('#input').addEventListener('input', autoGrow);

  $('#tools-refresh').onclick = () => loadTools().catch((e) => alert(e.message));
  $('#journal-clear').onclick = async () => {
    await api('/api/tools/journal', { method: 'DELETE' });
    loadTools().catch(() => {});
  };
  $('#notes-refresh').onclick = () => loadNotes().catch((e) => alert(e.message));
  $('#notes-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const inp = $('#notes-input');
    if (!inp.value.trim()) return;
    await api('/api/notes', { method: 'POST', body: JSON.stringify({ text: inp.value.trim() }) });
    inp.value = '';
    loadNotes().catch(() => {});
  };

  // Photo & retouche
  $('#photo-pick').onclick = () => $('#photo-input').click();
  $('#photo-input').onchange = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try { await preparePhoto(file); } catch (e) { alert(e.message); }
  };
  $('#photo-take').onclick = () => $('#photo-camera').click();
  $('#photo-camera').onchange = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try { await preparePhoto(file); } catch (e) { alert(e.message); }
  };
  ['photo-bright', 'photo-contrast', 'photo-sat'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => { syncPhotoLabels(); renderPhoto(); });
  });
  const grayEl = $('#photo-gray');
  if (grayEl) grayEl.onchange = renderPhoto;
  $('#photo-rotate').onclick = () => { photoRot = (photoRot + 1) % 4; renderPhoto(); };
  $('#photo-flip').onclick = () => { photoFlip = !photoFlip; renderPhoto(); };
  $('#photo-download').onclick = () => {
    const url = photoDataUrl();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `hexora-retouche-${Date.now()}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    $('#photo-status').textContent = 'Image retouchée téléchargée.';
  };
  $('#photo-ocr').onclick = async () => {
    const url = photoDataUrl();
    if (!url) return;
    const out = $('#photo-ocr-out');
    const btn = $('#photo-ocr');
    if (out) { out.hidden = false; out.textContent = 'OCR en cours (ML Kit on-device)…'; }
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/ocr', { method: 'POST', body: JSON.stringify({ image: url }) });
      if (!res.ok) throw new Error(res.error || 'OCR impossible');
      if (out) out.textContent = res.text;
      $('#photo-status').textContent = `OCR terminé (${res.text.length} caractères reconnus).`;
    } catch (e) {
      if (out) out.textContent = `Erreur OCR : ${e.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  $('#photo-send').onclick = () => {
    const url = photoDataUrl();
    if (!url) return;
    state.attachment = { kind: 'image', name: 'retouche.jpg', image: url };
    renderAttachmentChip();
    switchView('chat');
    sendMessage('Analyse cette image retouchée et décris-la.');
  };

  $('#memory-refresh').onclick = () => loadMemory().catch((e) => alert(e.message));
  $('#memory-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const input = $('#memory-input');
    if (!input.value.trim()) return;
    await api('/api/memory', { method: 'POST', body: JSON.stringify({ text: input.value.trim() }) });
    input.value = '';
    loadMemory().catch(() => {});
  };

  bindSuggestions();
  hideEmpty(); // s'assure que l'état vide initial est reconstruit proprement
  renderEmptyState();
  Promise.all([loadHealth(), loadProviders(), loadSessions()]).then(() => loadEngines()).catch(() => {});
  setInterval(() => {
    if (document.hidden || state.streaming) return;
    loadHealth();
    if (state.view === 'chat') loadEngines().catch(() => {});
  }, 20000);
  setupProfiler();
  const startView = new URLSearchParams(location.search).get('view');
  if (startView && ['performance', 'chat', 'op15', 'tools', 'memory', 'automations', 'engines', 'connectors', 'agents', 'screen', 'notes', 'photo'].includes(startView)) switchView(startView);
}

init();
