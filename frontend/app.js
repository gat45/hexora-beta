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
  abort: null,
  tts: localStorage.getItem('hexora.tts') === '1',
  attachment: null,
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
async function streamPost(path, body, onEvent, signal) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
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

function addUserBubble(text, index = null, isLast = false) {
  const el = document.createElement('div');
  el.className = 'msg user';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  const txt = document.createElement('div');
  txt.innerHTML = escapeHtml(text).replace(/\n/g, '<br>');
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

function addAssistantBubble(text, { streaming = false, canRegenerate = false } = {}) {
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
  const setResult = (text) => {
    resEl.textContent = text || '';
    const shot = String(text || '').match(/\/files\/screenshots\/([\w.-]+\.png)/);
    if (shot) {
      const img = document.createElement('img');
      img.className = 'shot';
      img.alt = 'Capture ecran';
      img.src = `/files/screenshots/${shot[1]}`;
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
    if (e.message) speakText(e.message);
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
  state.pending = null;
  renderConfirm();
  await runStream(`/api/sessions/${state.sessionId}/confirm`, { approve });
}

function updateComposer() {
  $('#send-btn').disabled = state.streaming;
  $('#input').disabled = state.streaming;
  $('#stop-btn').hidden = !state.streaming;
}

function stopStream() {
  if (!state.abort) return;
  state.abort.abort();
}

async function refreshSession() {
  if (!state.sessionId) return;
  try {
    const s = await api(`/api/sessions/${state.sessionId}`);
    state.session = s;
    if (state.view === 'chat') renderSessionMessages(s);
  } catch {}
}

async function runStream(path, body) {
  const ac = new AbortController();
  state.abort = ac;
  state.streaming = true;
  updateComposer();
  live = null;
  let aborted = false;
  try {
    await streamPost(path, body, handleEvent, ac.signal);
  } catch (err) {
    if (err?.name === 'AbortError') aborted = true;
    else addError(`Erreur : ${err.message}`);
  } finally {
    state.abort = null;
    state.streaming = false;
    live = null;
    updateComposer();
    if (aborted) addError('Génération arrêtée.');
    await refreshSession();
    loadSessions().catch(() => {});
  }
}

async function regenerate() {
  if (!state.sessionId || state.streaming) return;
  for (let el = messagesEl.lastElementChild; el; ) {
    const prev = el.previousElementSibling;
    if (el.classList.contains('msg') && el.classList.contains('user')) break;
    el.remove();
    el = prev;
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
    for (let n = el; n; ) {
      const next = n.nextElementSibling;
      n.remove();
      n = next;
    }
    await runStream(`/api/sessions/${state.sessionId}/edit`, { index, text: val });
  };
  row.append(cancel, save);
  box.append(ta, row);
  bubble.append(box);
  ta.focus();
}

async function ensureSession() {
  if (state.sessionId) return state.sessionId;
  const created = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ provider: state.provider }) });
  state.sessionId = created.id;
  state.session = created;
  return created.id;
}

function renderAttachmentChip() {
  const el = $('#attachment-chip');
  if (!el) return;
  if (!state.attachment) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = `<span>📎 ${escapeHtml(state.attachment.name)} (${state.attachment.text.length} car.)</span><button type="button" title="Retirer">✕</button>`;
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
  const clean = raw || 'Analyse la pièce jointe.';
  let outgoing = clean;
  let shown = clean;
  if (att) {
    outgoing = `${clean}\n\n[Pièce jointe : ${att.name}]\n${att.text}`;
    shown = `${clean}\n📎 ${att.name}`;
    state.attachment = null;
    renderAttachmentChip();
  }
  hideEmpty();
  addUserBubble(shown);
  const id = await ensureSession();
  await runStream(`/api/sessions/${id}/messages`, { text: outgoing, provider: state.provider });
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
  const list = session.messages || [];
  let lastUser = -1;
  let lastAssistant = -1;
  list.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
    if (m.role === 'assistant' && m.content) lastAssistant = i;
  });
  list.forEach((m, i) => {
    if (m.role === 'user') addUserBubble(m.content || '', i, i === lastUser);
    else if (m.role === 'assistant' && m.content) addAssistantBubble(m.content, { canRegenerate: i === lastAssistant && !session.pending });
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
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
}
function openDrawer() {
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  $('#view-title').textContent = { chat: 'NEXUS', tools: 'Outils', memory: 'Mémoire', automations: 'Automatisations', engines: 'Moteurs & IA', screen: 'Écran du téléphone' }[view] || view;
  if (view === 'screen') startMirror(); else stopMirror();
  if (view === 'tools') loadTools().catch((e) => alert(e.message));
  if (view === 'memory') { loadMemory().catch((e) => alert(e.message)); loadAppCards().catch((e) => alert(e.message)); }
  if (view === 'automations') loadAutomations().catch((e) => alert(e.message));
  if (view === 'engines') loadEngines().catch((e) => alert(e.message));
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

function refreshMirror() {
  if (state.view !== 'screen' || mirrorBusy) return;
  const auto = $('#mirror-auto');
  if (auto && !auto.checked) return;
  const img = $('#screen-mirror');
  if (!img) return;
  mirrorBusy = true;
  img.src = `/api/screen/frame?t=${Date.now()}`;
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
  refreshMirror();
  mirrorTimer = setInterval(refreshMirror, 1200);
}

async function loadEngines() {
  const data = await api('/api/engines');
  state.engines = data.engines || [];
  const list = $('#engines-list');
  if (list) {
    list.innerHTML = '';
    const icons = { qwen4: '🧠', op15: '⚡', op15_toolkit: '🧩', aicore: '✨', aiunit: '🔷' };
    const kinds = { engine: 'Moteur local', oem: 'OEM / Toolkit', 'on-device': 'Pont Android' };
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

function updateEnginePill() {
  const sel = (state.engines || []).find((e) => e.key === state.provider);
  const label = $('#engine-label');
  const dot = $('#health-dot');
  if (!label || !dot) return;
  if (!sel) {
    label.textContent = state.provider ? 'moteur…' : 'moteur';
    return;
  }
  const short = sel.key === 'qwen4' ? 'Qwen4' : sel.key === 'op15' ? 'OP15' : (sel.label || sel.key);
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
    card.innerHTML = `
      <div class="grow">
        <div class="title">${escapeHtml(a.name)} <span class="${a.enabled ? 'badge-ok' : 'muted'}">${a.enabled ? 'active' : 'en pause'}</span></div>
        <div class="desc">${escapeHtml(a.prompt)}</div>
        <div class="meta">toutes les ${a.intervalMinutes} min · moteur ${escapeHtml(a.provider)} · dernier: ${last} · prochain: ${a.enabled ? next : '-'}</div>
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
  const groupOf = (id) => {
    if (id.startsWith('op15_toolkit')) return 'OP15 Toolkit (API 8766)';
    if (id.startsWith('android_')) return 'Android (adb)';
    if (id.startsWith('memory_')) return 'Mémoire';
    if (id === 'device_shell') return 'Shell (optionnel)';
    return 'Harnais';
  };
  const order = ['Harnais', 'Mémoire', 'Android (adb)', 'OP15 Toolkit (API 8766)', 'Shell (optionnel)'];
  const byGroup = new Map();
  for (const t of tools) {
    const g = groupOf(t.id);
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
            <div class="title">${escapeHtml(t.id)}${t.confirm ? ' · confirmation' : ''}</div>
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
  state.provider = value;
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
  if (!state.tts || !('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const clean = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#*`_>]/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .slice(0, 1200);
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

function toggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    alert('Reconnaissance vocale non supportee par ce navigateur (utilise Chrome/Edge sur localhost ou HTTPS).');
    return;
  }
  if (recog) {
    recog.stop();
    recog = null;
    $('#mic-btn').setAttribute('aria-pressed', 'false');
    return;
  }
  recog = new SR();
  recog.lang = 'fr-FR';
  recog.interimResults = true;
  recog.continuous = false;
  recog.onresult = (ev) => {
    let t = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) t += ev.results[i][0].transcript;
    $('#input').value = t;
    autoGrow();
  };
  const end = () => {
    recog = null;
    $('#mic-btn').setAttribute('aria-pressed', 'false');
  };
  recog.onend = end;
  recog.onerror = end;
  recog.start();
  $('#mic-btn').setAttribute('aria-pressed', 'true');
}

function init() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => { switchView(t.dataset.view); closeDrawer(); };
  });
  $('#menu-btn').onclick = openDrawer;
  $('#drawer-close').onclick = closeDrawer;
  $('#drawer-backdrop').onclick = closeDrawer;
  $('#engine-pill').onclick = () => { switchView('engines'); };
  $('#engines-refresh').onclick = () => loadEngines().catch((e) => alert(e.message));
  document.querySelectorAll('.chip').forEach((c) => {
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
  if (mirrorImg) mirrorImg.onclick = refreshMirror;
  const mirrorAuto = $('#mirror-auto');
  if (mirrorAuto) mirrorAuto.onchange = refreshMirror;
  $('#file-input').onchange = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > 200000) { alert('Fichier trop volumineux (max 200 Ko).'); return; }
    const text = await file.text();
    state.attachment = { name: file.name, text: text.slice(0, 20000) };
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
    if (!name || !prompt) return;
    try {
      await api('/api/automations', { method: 'POST', body: JSON.stringify({ name, prompt, intervalMinutes, provider }) });
      $('#auto-name').value = '';
      $('#auto-prompt').value = '';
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
  setInterval(() => { loadHealth(); if (state.view === 'chat') loadEngines().catch(() => {}); }, 20000);
  const startView = new URLSearchParams(location.search).get('view');
  if (startView && ['chat', 'tools', 'memory', 'automations', 'engines', 'screen'].includes(startView)) switchView(startView);
}

init();
