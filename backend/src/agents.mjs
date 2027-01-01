import { randomUUID } from 'node:crypto';

export const DEFAULT_AGENT_ID = 'agent_default';
export const MODES = ['LOCAL', 'INTERNET', 'AUTO'];

const str = (v, n) => String(v ?? '').trim().slice(0, n);
const idList = (v, max = 80) => (Array.isArray(v) ? v : String(v ?? '').split(','))
  .map((x) => String(x || '').trim()).filter(Boolean).slice(0, max);

function bad(message) { throw Object.assign(new Error(message), { status: 400 }); }

export function ensureAgents(store) {
  let list = store.read('agents', []);
  if (!Array.isArray(list)) list = [];
  if (!list.some((a) => a && a.id === DEFAULT_AGENT_ID)) {
    list.unshift({
      id: DEFAULT_AGENT_ID, name: 'Hexora', description: 'Agent Android généraliste (configuration par défaut).',
      provider: 'qwen4', mode: 'LOCAL', systemPrompt: '', skills: [], allowedTools: [],
      enabled: true, builtin: true, createdAt: Date.now(), updatedAt: Date.now(),
    });
    store.write('agents', list);
  }
  return list;
}

export function listAgents(store) { return ensureAgents(store); }
export function getAgent(store, id) { return ensureAgents(store).find((a) => a && a.id === id) || null; }

function buildAgent(input, base = {}) {
  const name = str(input.name ?? base.name, 60);
  if (!name) bad('Nom d agent requis');
  const mode = MODES.includes(input.mode) ? input.mode : (MODES.includes(base.mode) ? base.mode : 'LOCAL');
  return {
    id: base.id || `ag_${randomUUID().slice(0, 8)}`,
    name,
    description: str(input.description ?? base.description, 240),
    provider: str(input.provider ?? base.provider, 40) || 'qwen4',
    mode,
    systemPrompt: str(input.systemPrompt ?? base.systemPrompt, 6000),
    skills: input.skills !== undefined ? idList(input.skills, 30) : idList(base.skills, 30),
    allowedTools: input.allowedTools !== undefined ? idList(input.allowedTools, 120) : idList(base.allowedTools, 120),
    enabled: input.enabled !== undefined ? input.enabled !== false : (base.enabled !== false),
    builtin: Boolean(base.builtin),
    createdAt: base.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

export function createAgent(store, input = {}) {
  if (listAgents(store).length >= 50) bad('Limite de 50 agents atteinte');
  const agent = buildAgent(input || {});
  const list = ensureAgents(store);
  list.push(agent);
  store.write('agents', list);
  return agent;
}

export function updateAgent(store, id, input = {}) {
  const list = ensureAgents(store);
  const idx = list.findIndex((a) => a && a.id === id);
  if (idx < 0) return null;
  const updated = buildAgent(input || {}, list[idx]);
  list[idx] = updated;
  store.write('agents', list);
  return updated;
}

export function deleteAgent(store, id) {
  if (id === DEFAULT_AGENT_ID) bad('L agent par defaut ne peut pas etre supprime');
  const list = ensureAgents(store);
  const idx = list.findIndex((a) => a && a.id === id);
  if (idx < 0) return false;
  list.splice(idx, 1);
  store.write('agents', list);
  return true;
}

export const BUILTIN_SKILLS = [
  {
    id: 'skill_chrome_ui', name: 'Chrome UI', description: 'Naviguer dans Chrome par l UI Android (ouvrir URL, chercher, cliquer, scroller, onglets) avec vérification.',
    whenToUse: "Ouvrir une page, faire une recherche ou cliquer dans Chrome",
    systemAddendum: "Dans Chrome : privilégie android_ui et android_tap_ref (refs stables). Vérifie le package com.android.chrome et le texte attendu après chaque action. Utilise web_fetch pour lire une page publique si l arbre UI est pauvre. Jamais de mot de passe, paiement ou envoi sans confirmation explicite; arrête-toi sur captcha/2FA.",
    allowedTools: ['android_launch', 'android_open_url', 'android_ui', 'android_ui_marks', 'android_tap_ref', 'android_input', 'android_key', 'android_swipe', 'app_card', 'web_fetch', 'web_search'],
    connectors: ['bridge'], policy: { maxSteps: 12, mode: 'LOCAL', confirm: 'inherit' }, builtin: true,
  },
  {
    id: 'skill_msgr_read', name: 'Messenger · lecture', description: 'Ouvrir Messenger, lire la dernière conversation et résumer — sans envoyer de message.',
    whenToUse: "Lire / résumer une conversation Messenger",
    systemAddendum: "Ouvre com.facebook.orca via android_launch. Observe avec android_ui, ouvre la conversation demandée par refs, lis les messages visibles et résume. N envoie RIEN, ne modifie rien; si login/2FA/captcha ou conversation introuvable, explique et arrête.",
    allowedTools: ['android_launch', 'android_ui', 'android_ui_marks', 'android_tap_ref', 'android_key', 'android_swipe', 'app_card'],
    connectors: ['bridge'], policy: { maxSteps: 10, mode: 'LOCAL', confirm: 'inherit' }, builtin: true,
  },
  {
    id: 'skill_msgr_reply', name: 'Messenger · réponse', description: 'Préparer une réponse Messenger ; envoi uniquement après confirmation utilisateur.',
    whenToUse: "Répondre à une conversation Messenger avec confirmation avant envoi",
    systemAddendum: "Ouvre com.facebook.orca, trouve la conversation, vérifie le destinataire à l écran, saisis le brouillon avec android_input. L envoi est une action sensible : demande/attends la confirmation utilisateur avant de taper Envoyer. Ensuite vérifie le message dans l arbre UI.",
    allowedTools: ['android_launch', 'android_ui', 'android_ui_marks', 'android_tap_ref', 'android_input', 'android_key', 'android_swipe', 'app_card'],
    connectors: ['bridge'], policy: { maxSteps: 12, mode: 'LOCAL', confirm: 'always' }, builtin: true,
  },
  {
    id: 'skill_ig_read', name: 'Instagram · lecture', description: 'Ouvrir Instagram, lire le feed ou les DM visibles et résumer — sans like, follow, DM ni publication.',
    whenToUse: "Lire / résumer le feed ou les messages Instagram",
    systemAddendum: "Ouvre com.instagram.android via android_launch. Observe avec android_ui, navigue par refs vers la zone demandée, lis seulement ce qui est visible et résume. Aucune action sociale (like, follow, commentaire, DM, publication); si login/checkpoint/captcha, arrête et rends la main.",
    allowedTools: ['android_launch', 'android_ui', 'android_ui_marks', 'android_tap_ref', 'android_key', 'android_swipe', 'app_card'],
    connectors: ['bridge'], policy: { maxSteps: 10, mode: 'LOCAL', confirm: 'inherit' }, builtin: true,
  },
];

/** Ajoute les skills produit une seule fois (ne ressuscite pas un skill supprime). */
export function seedPresets(store) {
  if (store.read('skills_seeded', false)) return ensureSkills(store);
  const list = ensureSkills(store);
  for (const preset of BUILTIN_SKILLS) {
    if (!list.some((s) => s && s.id === preset.id)) list.push(buildSkill(preset, { builtin: true, id: preset.id }));
  }
  store.write('skills', list);
  store.write('skills_seeded', true);
  return list;
}

export function ensureSkills(store) {
  const list = store.read('skills', []);
  return Array.isArray(list) ? list : [];
}
export function listSkills(store) { return ensureSkills(store); }
export function getSkill(store, id) { return ensureSkills(store).find((s) => s && s.id === id) || null; }

function buildPolicy(input, base = {}) {
  const p = (input && typeof input === 'object') ? input : {};
  const b = (base && typeof base === 'object') ? base : {};
  const rawSteps = Number(p.maxSteps ?? b.maxSteps);
  const maxSteps = Number.isFinite(rawSteps) && rawSteps > 0 ? Math.max(1, Math.min(20, Math.floor(rawSteps))) : null;
  const mode = MODES.includes(p.mode) ? p.mode : (MODES.includes(b.mode) ? b.mode : null);
  const confirm = ['inherit', 'always'].includes(p.confirm) ? p.confirm : (['inherit', 'always'].includes(b.confirm) ? b.confirm : 'inherit');
  return { maxSteps, mode, confirm };
}

function buildSkill(input, base = {}) {
  const name = str(input.name ?? base.name, 60);
  if (!name) bad('Nom de competence requis');
  return {
    id: base.id || `sk_${randomUUID().slice(0, 8)}`,
    name,
    description: str(input.description ?? base.description, 240),
    whenToUse: str(input.whenToUse ?? base.whenToUse, 300),
    instructions: str(input.instructions ?? input.systemAddendum ?? base.instructions ?? base.systemAddendum, 8000),
    systemAddendum: str(input.systemAddendum ?? input.instructions ?? base.systemAddendum ?? base.instructions, 8000),
    allowedTools: input.allowedTools !== undefined ? idList(input.allowedTools, 120) : idList(base.allowedTools, 120),
    connectors: input.connectors !== undefined ? idList(input.connectors, 30) : idList(base.connectors, 30),
    policy: buildPolicy(input.policy, base.policy),
    builtin: Boolean(base.builtin),
    enabled: input.enabled !== undefined ? input.enabled !== false : (base.enabled !== false),
    createdAt: base.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

export function createSkill(store, input = {}) {
  const list = ensureSkills(store);
  if (list.length >= 100) bad('Limite de 100 competences atteinte');
  const skill = buildSkill(input || {});
  list.push(skill);
  store.write('skills', list);
  return skill;
}

export function updateSkill(store, id, input = {}) {
  const list = ensureSkills(store);
  const idx = list.findIndex((s) => s && s.id === id);
  if (idx < 0) return null;
  list[idx] = buildSkill(input || {}, list[idx]);
  store.write('skills', list);
  return list[idx];
}

export function deleteSkill(store, id) {
  const list = ensureSkills(store);
  const idx = list.findIndex((s) => s && s.id === id);
  if (idx < 0) return false;
  list.splice(idx, 1);
  store.write('skills', list);
  // Retire la reference des agents.
  const agents = ensureAgents(store);
  let changed = false;
  for (const a of agents) {
    if (Array.isArray(a.skills) && a.skills.includes(id)) { a.skills = a.skills.filter((x) => x !== id); changed = true; }
  }
  if (changed) store.write('agents', agents);
  return true;
}

/** Motif exact, ou prefixe termine par `*` (ex: android_*). */
export function matchesToolPatterns(toolId, patterns) {
  if (!Array.isArray(patterns) || !patterns.length) return true;
  return patterns.some((p) => p === '*' || (p.endsWith('*') ? String(toolId).startsWith(p.slice(0, -1)) : p === toolId));
}

/** Connecteurs requis : bridge, qwen4, gmail, mcp:<serverId>. */
export function skillConnectorsAvailable(store, skill, { bridge = true } = {}) {
  const warnings = [];
  const mcp = Array.isArray(store.read('mcp_servers', [])) ? store.read('mcp_servers', []) : [];
  for (const c of (skill?.connectors || [])) {
    const id = String(c);
    if (id === 'bridge') { if (!bridge) warnings.push('bridge'); }
    else if (id === 'qwen4') { /* verifie par platform au runtime */ }
    else if (id === 'gmail') warnings.push('gmail (configuration OAuth requise)');
    else if (id.startsWith('mcp:')) {
      const sid = id.slice(4);
      if (!mcp.some((s) => s && s.id === sid)) warnings.push(id);
    } else warnings.push(id);
  }
  return warnings;
}

export function agentContext(store, agentId, sessionSkillIds = null) {
  const agents = ensureAgents(store);
  const agent = agents.find((a) => a && a.id === agentId) || agents.find((a) => a.id === DEFAULT_AGENT_ID);
  const wanted = Array.isArray(sessionSkillIds) ? sessionSkillIds : (Array.isArray(agent?.skills) ? agent.skills : []);
  const skills = ensureSkills(store).filter((s) => s && s.enabled !== false && wanted.includes(s.id));
  return { agent, skills };
}

export function collectToolAllowlists(agent, skills) {
  const out = [];
  const add = (arr) => { for (const x of (Array.isArray(arr) ? arr : [])) if (x && !out.includes(x)) out.push(x); };
  add(agent?.allowedTools);
  for (const s of (skills || [])) add(s.allowedTools);
  return out;
}

export function sessionPolicy(skills, agent) {
  let maxSteps = null;
  let mode = null;
  let confirm = 'inherit';
  for (const s of (skills || [])) {
    const p = s.policy || {};
    if (p.maxSteps) maxSteps = maxSteps === null ? p.maxSteps : Math.min(maxSteps, p.maxSteps);
    if (p.mode && !mode) mode = p.mode;
    if (p.confirm === 'always') confirm = 'always';
  }
  if (!mode && MODES.includes(agent?.mode)) mode = agent.mode;
  return { maxSteps, mode, confirm };
}
