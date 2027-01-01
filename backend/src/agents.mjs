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

export function ensureSkills(store) {
  const list = store.read('skills', []);
  return Array.isArray(list) ? list : [];
}
export function listSkills(store) { return ensureSkills(store); }
export function getSkill(store, id) { return ensureSkills(store).find((s) => s && s.id === id) || null; }

function buildSkill(input, base = {}) {
  const name = str(input.name ?? base.name, 60);
  if (!name) bad('Nom de competence requis');
  return {
    id: base.id || `sk_${randomUUID().slice(0, 8)}`,
    name,
    description: str(input.description ?? base.description, 240),
    instructions: str(input.instructions ?? base.instructions, 8000),
    allowedTools: input.allowedTools !== undefined ? idList(input.allowedTools, 120) : idList(base.allowedTools, 120),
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

export function agentContext(store, agentId) {
  const agents = ensureAgents(store);
  const agent = agents.find((a) => a && a.id === agentId) || agents.find((a) => a.id === DEFAULT_AGENT_ID);
  const skills = ensureSkills(store).filter((s) => s && s.enabled !== false && Array.isArray(agent?.skills) && agent.skills.includes(s.id));
  return { agent, skills };
}
