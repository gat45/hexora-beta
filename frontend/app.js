const $ = (s) => document.querySelector(s);

const state = {
  sessions: [],
  sessionId: null,
  session: null,
  provider: localStorage.getItem('hexora.provider') || 'qwen4',
  providers: {},
  streaming: false,
  pending: null,
  view: 'chat',
};

// ---------- utilitaires ----------
function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg += ` : ${(await res.json()).error}`; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

// ---------- SSE ----------
async function streamPost(path, body, onEvent) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${t.slice(0, 200)}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try { onEvent(JSON.parse(payload)); } catch {}
      }
    }
  }
}

// ---------- rendu chat ----------
const messagesEl = $('#messages');
let live = null; // {turn, textEl, bubbleEl, toolsEl, text, cards:Map}

function scrollBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function hideEmpty() {
  const empty = $('#empty-state');
  if (empty) empty.remove();
}

function addUserBubble(text) {
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = `<div class="bubble">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`;
  messagesEl.appendChild(el);
  scrollBottom();
}

function addAssistantBubble(text, streaming = false) {
  const el = document.createElement('div');
  el.className = 'msg assistant';
  el.innerHTML = `<div class="bubble"><div class="role">HEXORA</div><div class="md"></div>${streaming ? '<span class="muted">…</span>' : ''}</div>`;
  el.querySelector('.md').innerHTML = mdToHtml(text);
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

function makeToolCard(toolId, args, status = 'running', result = '', durationMs = null) {
  const card = document.createElement('div');
  card.className = 'tool-card';
  const statusLabel = { running: 'en cours', ok: 'ok', err: 'échec', cancelled: 'annulé' }[status] || status;
  card.innerHTML = `
    <div class="tool-head">
      <span class="tool-id">${escapeHtml(toolId)}</span>
      <span class="tool-status ${status}">${statusLabel}${durationMs != null ? ` · ${durationMs} ms` : ''}</span>
    </div>
    <div class="tool-args"></div>
    <div class="tool-result"></div>`;
  card.querySelector('.tool-args').textContent = JSON.stringify(args || {});
  const resEl = card.querySelector('.tool-result');
  if (result) resEl.textContent = result;
  card._update = (st, text, ms) => {
    const badge = card.querySelector('.tool-status');
    badge.className = `tool-status ${st}`;
    badge.textContent = `${({ running: 'en cours', ok: 'ok', err: 'échec', cancelled: 'annulé' }[st] || st)}${ms != null ? ` · ${ms} ms` : ''}`;
    if (text != null) resEl.textContent = text;
  };
  return card;
}

function ensureLive() {
  if (live) return live;
  hideEmpty();
  const turn = document.createElement('div');
  turn.className = 'turn';
  turn.innerHTML = `
    <div class="msg assistant" style="display:none"><div class="bubble"><div class="role">HEXORA</div><div class="md"></div></div></div>
    <div class="live-text"></div>
    <div class="tools-slot"></div>`;
  messagesEl.appendChild(turn);
  live = {
    turn,
    bubbleEl: turn.querySelector('.msg.assistant'),
    textEl: turn.querySelector('.md'),
    toolsEl: turn.querySelector('.tools-slot'),
    text: '',
    cards: new Map(),
  };
  return live;
}

function handleEvent(e) {
  if (e.type === 'session') {
    state.sessionId = e.id;
    $('#session-title').textContent = e.title || '';
    loadSessions().catch(() => {});
    return;
  }
  if (e.type === 'text') {
    const l = ensureLive();
    l.text += e.text;
    l.bubbleEl.style.display = '';
    l.textEl.innerHTML = mdToHtml(l.text);
    scrollBottom();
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
    if (state.pending) { state.pending = null; renderConfirm(); }
    live = null;
    if (e.message && !state.session?.messages?.length) {}
    loadSessions().catch(() => {});
    return;
  }
  if (e.type === 'error') {
    addError(e.message || 'Erreur inconnue');
  }
}

function renderConfirm() {
  const slot = $('#confirm-slot');
  slot.innerHTML = '';
  if (!state.pending) return;
  const p = state.pending;
  const card = document.createElement('div');
  card.className = 'confirm-card';
  card.innerHTML = `
    <div class="text">
      <span class="label">Confirmation requise</span>
      <span class="desc">${escapeHtml(p.description || p.toolId)}</span>
    </div>
    <div class="actions">
      <button class="btn primary" data-act="yes">Confirmer</button>
      <button class="btn ghost" data-act="no">Annuler</button>
    </div>`;
  card.querySelector('[data-act="yes"]').onclick = () => decide(true);
  card.querySelector('[data-act="no"]').onclick = () => decide(false);
  slot.appendChild(card);
}

async function decide(approve) {
  if (!state.sessionId || state.streaming) return;
  const pending = state.pending;
  state.pending = null;
  renderConfirm();
  state.streaming = true; updateComposer();
  live = null;
  ensureLive();
  try {
    await streamPost(`/api/sessions/${state.sessionId}/confirm`, { approve }, handleEvent);
  } catch (err) {
    addError(`Erreur confirmation : ${err.message}`);
    if (pending) { state.pending = pending; renderConfirm(); }
  } finally {
    state.streaming = false;
    live = null;
    updateComposer();
    loadSessions().catch(() => {});
  }
}

function updateComposer() {
  $('#send-btn').disabled = state.streaming;
  $('#input').disabled = state.streaming;
}

async function ensureSession() {
  if (state.sessionId) return state.sessionId;
  const created = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ provider: state.provider }) });
  state.sessionId = created.id;
  state.session = created;
  return created.id;
}

async function sendMessage(text) {
  const clean = String(text || '').trim();
  if (!clean || state.streaming) return;
  if (state.pending) {
    await decide(/^(confirmer|oui|ok)$/i.test(clean));
    return;
  }
  hideEmpty();
  addUserBubble(clean);
  state.streaming = true;
  updateComposer();
  live = null;
  try {
    const id = await ensureSession();
    await streamPost(`/api/sessions/${id}/messages`, { text: clean, provider: state.provider }, handleEvent);
  } catch (err) {
    addError(`Erreur : ${err.message}`);
  } finally {
    state.streaming = false;
    live = null;
    updateComposer();
    loadSessions().catch(() => {});
  }
}

// ---------- historique ----------
function renderSessionMessages(session) {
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
  for (const m of session.messages || []) {
    if (m.role === 'user') addUserBubble(m.content || '');
    else if (m.role === 'assistant' && m.content) addAssistantBubble(m.content);
    else if (m.role === 'tool') {
      const info = callInfo.get(m.tool_call_id) || { toolId: 'outil', args: {} };
      const err = String(m.content || '').startsWith('ERREUR');
      messagesEl.appendChild(makeToolCard(info.toolId, info.args, err ? 'err' : 'ok', m.content || ''));
    }
  }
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
  const session = await api(`/api/sessions/${id}`);
  state.sessionId = session.id;
  state.session = session;
  if (session.provider && state.providers[session.provider]) {
    state.provider = session.provider;
    $('#provider-select').value = session.provider;
    localStorage.setItem('hexora.provider', session.provider);
  }
  $('#session-title').textContent = session.title || '';
  switchView('chat');
  renderSessionMessages(session);
  loadSessions().catch(() => {});
}

function newChat() {
  if (state.streaming) return;
  state.sessionId = null;
  state.session = null;
  state.pending = null;
  renderConfirm();
  $('#session-title').textContent = '';
  renderEmptyState();
  switchView('chat');
  loadSessions().catch(() => {});
}

// ---------- vues ----------
function switchView(view) {
  state.view = view;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  $('#view-title').textContent = { chat: 'Chat', tools: 'Outils', memory: 'Mémoire' }[view] || view;
  if (view === 'tools') loadTools().catch((e) => alert(e.message));
  if (view === 'memory') loadMemory().catch((e) => alert(e.message));
}

async function loadTools() {
  const [tools, journal] = await Promise.all([api('/api/tools'), api('/api/tools/journal')]);
  const list = $('#tools-list');
  list.innerHTML = '';
  for (const t of tools) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="grow">
        <div class="title">${escapeHtml(t.id)}${t.confirm ? ' · confirmation' : ''}</div>
        <div class="desc">${escapeHtml(t.description)}</div>
        <div class="meta${t.available ? '' : ' err'}">${escapeHtml(t.kind)} · ${t.available ? 'disponible' : `indisponible (${escapeHtml(t.reason || '')})`}</div>
      </div>
      <label class="switch"><input type="checkbox" ${t.enabled ? 'checked' : ''} /><span></span></label>`;
    card.querySelector('input').onchange = async (ev) => {
      await api(`/api/tools/${t.id}`, { method: 'POST', body: JSON.stringify({ enabled: ev.target.checked }) });
      loadTools().catch(() => {});
    };
    list.appendChild(card);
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

// ---------- fournisseurs / santé ----------
async function loadHealth() {
  try {
    const h = await api('/api/health');
    $('#health-dot').className = 'dot ok';
    const adbTxt = h.adb?.ok ? `adb ${h.adb.devices.length} appareil(s)` : 'adb indisponible';
    $('#health-text').textContent = `backend ok · ${adbTxt}`;
  } catch {
    $('#health-dot').className = 'dot err';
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
}

async function onProviderChange() {
  const value = $('#provider-select').value;
  state.provider = value;
  localStorage.setItem('hexora.provider', value);
  if (state.sessionId) {
    try { await api(`/api/sessions/${state.sessionId}/model`, { method: 'POST', body: JSON.stringify({ provider: value }) }); } catch {}
  }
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
    check('Streaming SSE', 'stream', p.stream) +
    check('enable_thinking=false (Qwen3.5/OP15)', 'thinkingKwarg', p.thinkingKwarg);
  const dlg = $('#settings-dialog');
  dlg.dataset.key = key;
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

function init() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => switchView(t.dataset.view);
  });
  $('#new-chat').onclick = newChat;
  $('#provider-select').onchange = onProviderChange;
  $('#btn-settings').onclick = openSettings;
  $('#settings-save').onclick = saveSettings;

  $('#composer').onsubmit = (ev) => {
    ev.preventDefault();
    const input = $('#input');
    const text = input.value;
    if (!text.trim() || state.streaming) return;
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
  Promise.all([loadHealth(), loadProviders(), loadSessions()]).catch(() => {});
  setInterval(loadHealth, 15000);
}

init();
