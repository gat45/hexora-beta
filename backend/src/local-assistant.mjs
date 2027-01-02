import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'http://127.0.0.1:8790';
export function embedded() {
  return process.env.NATIVE_BRIDGE_URL === origin && Boolean(process.env.NATIVE_BRIDGE_TOKEN);
}

async function native(path, body, signal) {
  if (!embedded()) throw new Error('Pont Android local indisponible.');
  const r = await fetch(origin + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: { 'X-Hexora-Token': process.env.NATIVE_BRIDGE_TOKEN, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), signal,
  });
  if (!r.ok) throw new Error('Pont Android indisponible (HTTP ' + r.status + ').');
  return r.text();
}

// La clé de l'API 8080 est créée par le processus Android pendant le démarrage.
export async function ensureQwen(signal, call = native, wait = sleep) {
  const timeout = AbortSignal.timeout(120000);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  limit.throwIfAborted();
  let state = await call('/qwen/status', undefined, limit);
  if (!/^prêt\b/iu.test(state)) {
    await call('/qwen/start', {}, limit); // ensureStarted est sérialisé par QwenEngineHost
    do {
      limit.throwIfAborted();
      state = await call('/qwen/status', undefined, limit);
      if (/^(erreur|échec|empoisonne|modèle invalide|défaillant|arrêt)/iu.test(state))
        throw new Error('Démarrage Qwen4 impossible. Vérifier le moteur dans Hexora.');
      if (!/^prêt\b/iu.test(state)) await wait(750, undefined, { signal: limit });
    } while (!/^prêt\b/iu.test(state));
  }
}

// Grammaire fermée : normalisation de surface seulement, pas de mots-clés dans le texte libre.
// Ne pas enlever les négations, citations, ponctuation interne ni les compléments d'objet.
function normalize(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-').replace(/\s+/gu, ' ')
    .trim().replace(/[?.! ]+$/u, '').trim();
}
const prefix = /^(?:(?:s'il te plait|s'il vous plait),? )?(?:(?:quelle est|quel est|quelles sont|quels sont|combien de|donne[- ]moi|dis[- ]moi|montre[- ]moi|affiche|indique[- ]moi|verifie|consulte) )?/u;
const article = /^(?:la |le |les |ma |mon |mes |un |une |l'|d')/u;
const handset = / (?:de mon telephone|du telephone|de ce telephone|de mon smartphone|du smartphone|de mon oneplus(?: 15)?|du oneplus(?: 15)?|de mon appareil|de l'appareil)$/u;
const aliases = new Map(Object.entries({
  'batterie': 'battery', 'niveau de batterie': 'battery', 'niveau de la batterie': 'battery',
  'pourcentage de batterie': 'battery', 'pourcentage de la batterie': 'battery', 'charge restante': 'battery',
  'niveau de charge': 'battery', 'niveau de charge de la batterie': 'battery',
  'etat de charge': 'charge', 'statut de charge': 'charge', 'batterie en charge': 'charge',
  'temperature': 'temperature', 'temperature de la batterie': 'temperature', 'temperature de ma batterie': 'temperature', 'temperature batterie': 'temperature',
  'ram': 'ram', 'ram disponible': 'ram', 'ram libre': 'ram', 'ram dispo': 'ram', 'memoire vive': 'ram', 'memoire vive disponible': 'ram',
  'memoire disponible en ram': 'ram', 'ram totale': 'ramTotal', 'memoire vive totale': 'ramTotal',
  'swap': 'swap', 'swap disponible': 'swap', 'utilisation du swap': 'swap',
  'diagnostic': 'diagnostic', 'etat': 'clarifyState', 'etat du telephone': 'diagnostic', 'diagnostic materiel': 'diagnostic',
  'etat thermique': 'thermalStatus', 'niveau thermique': 'thermalStatus', 'statut thermique': 'thermalStatus',
  'thermique': 'oemThermal', 'marge thermique': 'oemThermal', 'headroom thermique': 'oemThermal',
  'zones thermiques': 'zones', 'capteurs thermiques': 'zones', 'temperatures des capteurs': 'zones', 'temperatures': 'zones',
  'modele': 'clarifyModel', 'modele du telephone': 'device', 'modele de telephone': 'device', 'version': 'clarifyVersion',
  'version android': 'android', 'version d\'android': 'android', 'version coloros': 'coloros', 'version de coloros': 'coloros',
  'capacites ia oem': 'aiunit', 'statut ai unit': 'aiunit', 'ai unit': 'aiunit', 'statut aiunit': 'aiunit',
  'disponibilite traduction coloros': 'aiunit', 'statut traduction coloros': 'aiunit',
  'presence aicore': 'aicorePackage', 'aicore installe': 'aicorePackage', 'installation aicore': 'aicorePackage',
  'soc': 'soc', 'processeur': 'soc', 'puce': 'soc', 'plateforme materielle': 'platform',
  'memoire': 'clarifyMemory', 'memoire libre': 'clarifyMemory', 'memoire disponible': 'clarifyMemory',
  'stockage': 'noStorage', 'stockage libre': 'noStorage', 'espace disque': 'noStorage', 'espace de stockage': 'noStorage',
  'temperature cpu': 'clarifySensor', 'temperature du cpu': 'clarifySensor', 'temperature du processeur': 'clarifySensor',
  'temperature gpu': 'clarifySensor', 'temperature du gpu': 'clarifySensor', 'temperature npu': 'clarifySensor', 'temperature du npu': 'clarifySensor',
}));
const diagKinds = new Set(['battery', 'charge', 'temperature', 'ram', 'ramTotal', 'swap', 'diagnostic', 'thermalStatus', 'zones']);
const propKinds = Object.freeze({ device: ['ro.product.model', 'Modèle Android'], android: ['ro.build.version.release', 'Version Android'],
  coloros: ['ro.build.version.oplusrom', 'Version ColorOS'], soc: ['ro.soc.model', 'SoC'], platform: ['ro.board.platform', 'Plateforme matérielle'] });
const clarification = Object.freeze({
  clarifyState: 'Quel état veux-tu consulter : diagnostic du téléphone, état thermique ou charge de la batterie ?',
  clarifyModel: 'Parles-tu du modèle du téléphone ou du modèle de langage ?',
  clarifyVersion: 'Veux-tu la version Android ou la version ColorOS ?',
  clarifyMemory: 'Parles-tu de RAM (mémoire vive) ou de stockage interne ?',
  noStorage: 'Le stockage interne n’est pas mesuré par ce panneau. La RAM et le swap sont distincts.',
  clarifySensor: 'Le capteur du composant demandé n’est pas identifié de façon fiable. Demande « zones thermiques » pour lire les capteurs accessibles.',
  task: 'Ajoute le texte après les deux-points, par exemple « Résume : … ».',
});
function noun(key) {
  const cleaned = key.replace(prefix, '').replace(article, '');
  const base = cleaned.replace(handset, '');
  if (base !== cleaned && base === 'modele') return 'device';
  if (base !== cleaned && base === 'etat') return 'diagnostic';
  return aliases.get(cleaned) ?? aliases.get(base);
}
export function classifyLocal(text) {
  // Le contenu à transformer reste intact, y compris les accents et les instructions citées.
  const task = /^\s*([^:\r\n]{1,32}):\s*([\s\S]*)$/u.exec(text);
  const actions = { resume: 'summarize', 'resume ce texte': 'summarize', corrige: 'proofread', 'corrige ce texte': 'proofread', reformule: 'rewrite', 'reformule ce texte': 'rewrite', genere: 'generate' };
  const directive = task && /[?.!]\s*$/u.test(task[1]) ? '' : normalize(task ? task[1] : text);
  if (Object.hasOwn(actions, directive)) {
    if (!task || !task[2].trim()) return { kind: 'clarify', answer: clarification.task };
    return { kind: 'aicore', action: actions[directive], text: task[2].trim() };
  }
  const key = normalize(text);
  if (/^(?:bonjour|salut|bonsoir|merci)$/u.test(key)) return { kind: 'greeting', answer: key === 'merci' ? 'Avec plaisir.' : 'Bonjour ! Je peux lire la batterie, la RAM et les mesures thermiques ou les informations Android.' };
  if (/^(?:est-ce que )?(?:mon |le |ce )?(?:telephone|smartphone|oneplus(?: 15)?) (?:chauffe|surchauffe)(?:-t-il)?$/u.test(key) || /^mon telephone chauffe$/u.test(key))
    return { kind: 'diag', fields: ['temperature', 'thermalStatus'] };
  if (/^combien (?:de batterie|de pourcentage de batterie) (?:me reste-t-il|reste-t-il)$/u.test(key)) return { kind: 'diag', fields: ['battery'] };
  if (/^(?:combien de (?:ram|memoire vive) (?:me reste-t-il|reste-t-il)|combien (?:ai-je|j'ai) de ram disponible)$/u.test(key)) return { kind: 'diag', fields: ['ram'] };
  if (/^(?:est-ce que )?(?:ma |la )?batterie (?:est en charge|charge|se recharge)$/u.test(key)) return { kind: 'diag', fields: ['charge'] };
  const kind = noun(key);
  if (diagKinds.has(kind)) return { kind: 'diag', fields: [kind] };
  if (kind === 'oemThermal') return { kind: 'thermal' };
  if (kind === 'aiunit' || /^(?:est-ce que )?(?:ai unit|aiunit) est installe$/u.test(key)) return { kind: 'aiunit' };
  if (kind === 'aicorePackage' || /^(?:aicore est-il installe|est-ce que aicore est installe)$/u.test(key)) return { kind: 'aicorePackage' };
  if (Object.hasOwn(propKinds, kind)) return { kind: 'property', property: kind };
  if (Object.hasOwn(clarification, kind)) return { kind: 'clarify', answer: clarification[kind] };
  // Deux mesures explicites peuvent partager un unique échantillon. Jamais de fragment reconnu seul.
  const choices = key.split(/ ou /u);
  if (choices.length === 2 && choices.every(k => diagKinds.has(noun(k))))
    return { kind: 'clarify', answer: 'Quelle mesure veux-tu consulter ? Tu peux aussi demander les deux avec « et ».' };
  const parts = key.split(/ et /u);
  if (parts.length === 2) {
    const fields = parts.map(noun);
    if (fields.every(k => diagKinds.has(k))) return { kind: 'diag', fields: [...new Set(fields)] };
  }
  return { kind: 'unknown' };
}

const validNonnegative = n => Number.isSafeInteger(n) && n >= 0;
const validTemp = n => Number.isFinite(n) && n >= -50 && n <= 200 && n !== -0.1;
const thermalNames = ['aucune restriction', 'léger', 'modéré', 'sévère', 'critique', 'urgence', 'arrêt imminent'];
const chargeNames = { 1: 'inconnu', 2: 'en charge', 3: 'en décharge', 4: 'pas en charge', 5: 'pleine' };
const missing = label => label + ' : mesure indisponible.';
const mib = kb => Math.round(kb / 1024) + ' Mio';
function measurement(data, field) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  switch (field) {
    case 'battery': return Number.isInteger(d.battery_level) && d.battery_level >= 0 && d.battery_level <= 100 ? 'Batterie : ' + d.battery_level + ' %' : missing('Batterie');
    case 'charge': return Number.isInteger(d.battery_status) && Object.hasOwn(chargeNames, d.battery_status) ? 'État de charge : ' + chargeNames[d.battery_status] : missing('État de charge');
    case 'temperature': return validTemp(d.battery_temp_c) ? 'Température de la batterie : ' + d.battery_temp_c + ' °C (ce n’est pas la température du SoC ou du boîtier).' : missing('Température de la batterie');
    case 'ram': return validNonnegative(d.mem_available_kb) ? 'RAM disponible : ' + mib(d.mem_available_kb) : missing('RAM disponible');
    case 'ramTotal': return validNonnegative(d.mem_total_kb) && d.mem_total_kb > 0 ? 'RAM totale (rapportée par Android) : ' + mib(d.mem_total_kb) : missing('RAM totale');
    case 'swap': return validNonnegative(d.swap_total_kb) && validNonnegative(d.swap_free_kb) && d.swap_free_kb <= d.swap_total_kb ? 'Swap : ' + mib(d.swap_total_kb - d.swap_free_kb) + ' utilisés / ' + mib(d.swap_total_kb) : missing('Swap');
    case 'thermalStatus': return Number.isInteger(d.thermal_status) && Object.hasOwn(thermalNames, d.thermal_status) ? 'Niveau thermique Android : ' + d.thermal_status + ' (' + thermalNames[d.thermal_status] + ')' : missing('Niveau thermique Android');
    case 'zones': {
      const zones = Array.isArray(d.thermal_zones) ? d.thermal_zones.slice(0, 24).filter(z => z && typeof z.type === 'string' && z.type.trim() && validTemp(z.temp_c)) : [];
      return zones.length ? 'Capteurs accessibles (noms Android/OEM, pas d’attribution CPU/GPU/NPU supposée) :\n' + zones.map(z => z.type.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 96) + ' : ' + z.temp_c + ' °C').join('\n') : missing('Zones thermiques');
    }
    default: throw new Error('Mesure inconnue.');
  }
}
function diagnostics(data, fields) {
  const all = ['battery', 'charge', 'temperature', 'ram', 'ramTotal', 'swap', 'thermalStatus'];
  return [...new Set(fields.flatMap(f => f === 'diagnostic' ? all : [f]))].map(f => measurement(data, f)).join('\n');
}
function checkQwenResources(d) {
  if (!d || !Number.isInteger(d.thermal_status) || d.thermal_status < 0 || d.thermal_status >= 2 ||
      !validNonnegative(d.mem_available_kb) || d.mem_available_kb < 800 * 1024 ||
      (d.thermal_zones !== undefined && (!Array.isArray(d.thermal_zones) ||
        d.thermal_zones.some(z => !z || !validTemp(z.temp_c) || z.temp_c >= 62))))
    throw new Error('Mesures absentes ou pression thermique/mémoire trop élevée pour Qwen4.');
}

// Admission single-flight pour le panneau local uniquement. Pas de nouveau modèle ni de file d'attente.
// Le moteur partagé et le verrou de génération natif restent propriétaires de leur cycle de vie.
let inferenceInFlight = false;
export async function localAnswer({ text, engine = 'auto' }, call = native, { signal } = {}) {
  const input = typeof text === 'string' ? text.trim() : '';
  if (!input || input.length > 4096 || !['auto', 'qwen4'].includes(engine))
    throw new Error('Demande invalide (1 à 4096 caractères).');
  const timeout = AbortSignal.timeout(engine === 'qwen4' ? 240000 : 80000);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const request = async (path, body, active = limit) => { active.throwIfAborted(); const r = await call(path, body, active); active.throwIfAborted(); return r; };
  const json = async (path, body) => JSON.parse(await request(path, body));
  const result = (source, answer, escalation = null) => {
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('Réponse locale vide.');
    return { source, answer: answer.trim(), escalation };
  };
  const clarify = answer => result('Routeur local', answer);
  const offer = answer => result('Routeur local', answer, 'qwen4');
  limit.throwIfAborted();
  const route = classifyLocal(input);
  // Même le bouton Qwen4 ne charge pas de modèle pour une mesure connue ou une demande ambiguë.
  if (route.kind === 'greeting' || route.kind === 'clarify') return clarify(route.answer);
  if (route.kind === 'diag') return result('Android', diagnostics(await json('/diag/sample'), route.fields));
  if (route.kind === 'thermal') {
    const raw = await request('/oem/thermal');
    if (!/^Statut thermique \(PowerManager\) : [0-6] \(/u.test(raw)) return result('OEM', missing('Statut thermique'));
    return result('OEM', raw.replace(/(Prévision thermique à 10 s : )NaN\b/u, '$1indisponible'));
  }
  if (route.kind === 'aiunit') {
    const d = await json('/aiunit/status');
    const presence = v => v === true ? 'paquet visible' : v === false ? 'paquet non détecté' : 'inconnu';
    return result('OEM', 'AI Unit : ' + presence(d?.aiunitInstalled) + '\nTraduction ColorOS : ' + presence(d?.translateInstalled) + '\nPanneau PROCESS_TEXT résolu : ' + (d?.processTextResolver === true ? 'oui' : d?.processTextResolver === false ? 'non' : 'inconnu') + '\nInférence directe et traduction hors ligne non démontrées.');
  }
  if (route.kind === 'aicorePackage') {
    const d = await json('/health');
    const detected = d?.aicorePackage === true ? 'paquet visible' : d?.aicorePackage === false ? 'paquet non détecté' : 'inconnu';
    return result('Android', 'AICore : ' + detected + '. Disponibilité de l’inférence non vérifiée; aucune génération lancée.');
  }
  if (route.kind === 'property') {
    const [key, label] = propKinds[route.property];
    const value = (await request('/oem/getprop', { key })).trim();
    return result('OEM', !value || value.length > 128 || /[\r\n\u0000-\u001f]/u.test(value) || /^(?:\(propriete vide\)|cle vide|erreur)/iu.test(value) ? missing(label) : label + ' : ' + value);
  }
  if (engine === 'auto' && route.kind === 'unknown')
    return offer('Cette demande dépasse le routage déterministe. Aucun modèle n’a été sollicité. Tu peux préciser la demande ou choisir Qwen4.');
  if (inferenceInFlight) throw new Error('Une demande modèle du panneau local est déjà en cours.');
  inferenceInFlight = true;
  try {
    if (engine === 'qwen4') {
      checkQwenResources(await json('/diag/sample'));
      await ensureQwen(limit, request);
      // Le chargement peut changer fortement la mémoire et la température. Refuser la génération si nécessaire.
      checkQwenResources(await json('/diag/sample'));
      const r = await json('/qwen/complete', { prompt: input, max_tokens: 512, temperature: 0.6 });
      if (r?.ok !== true) throw new Error('Génération Qwen4 indisponible.');
      return result('Qwen4', r.text);
    }
    try {
      const r = await json('/aicore/' + route.action, route.action === 'generate' ? { prompt: route.text } : { text: route.text });
      if (r?.state === 'OK' && typeof r.text === 'string' && r.text.trim()) return result('AICore', r.text);
    } catch { limit.throwIfAborted(); }
    return offer('AICore indisponible ou réponse vide. Qwen4 n’a pas été sollicité. Tu peux choisir Qwen4 explicitement.');
  } finally { inferenceInFlight = false; }
}
