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

function diagnostics(data) {
  const fields = [];
  if (Number.isInteger(data.battery_level) && data.battery_level >= 0 && data.battery_level <= 100)
    fields.push('Batterie ' + data.battery_level + ' %');
  if (Number.isFinite(data.battery_temp_c) && data.battery_temp_c !== -0.1)
    fields.push('Température batterie ' + data.battery_temp_c + ' °C');
  if (Number.isFinite(data.mem_available_kb) && data.mem_available_kb >= 0)
    fields.push('RAM disponible ' + Math.round(data.mem_available_kb / 1024) + ' Mio');
  if (Number.isInteger(data.thermal_status) && data.thermal_status >= 0)
    fields.push('Niveau thermique Android ' + data.thermal_status);
  if (!fields.length) throw new Error('Mesures indisponibles.');
  return fields.join('\n');
}

// Adaptateur optionnel. Aucun téléchargement, aucune URL ni instruction d'outil fournie par le client.
async function smallModel(text, signal) {
  const r = await fetch('http://127.0.0.1:8791/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.HEXORA_SMALL_TOKEN },
    body: JSON.stringify({ model: 'LFM2.5-350M', stream: false, max_tokens: 256, temperature: 0,
      messages: [{ role: 'system', content: 'Réponds en français. Tu ne peux effectuer aucune action.' },
        { role: 'user', content: text }] }),
  });
  if (!r.ok) throw new Error('Petit modèle local indisponible.');
  return (await r.json()).choices?.[0]?.message?.content;
}

export async function localAnswer({ text, engine = 'auto' }, call = native, small = smallModel) {
  const input = typeof text === 'string' ? text.trim() : '';
  if (!input || input.length > 4096 || !['auto', 'qwen4'].includes(engine))
    throw new Error('Demande invalide (1 à 4096 caractères).');
  const limit = AbortSignal.timeout(engine === 'qwen4' ? 240000 : 80000);
  const json = async (path, body) => JSON.parse(await call(path, body, limit));
  const result = (source, answer) => {
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('Réponse locale vide.');
    return { source, answer: answer.trim() };
  };
  if (engine === 'qwen4') {
    const d = await json('/diag/sample');
    if (!Number.isInteger(d.thermal_status) || d.thermal_status < 0 || d.thermal_status >= 2 ||
        !Number.isFinite(d.mem_available_kb) || d.mem_available_kb < 800 * 1024 ||
        d.thermal_zones?.some(z => z.temp_c >= 62))
      throw new Error('Mesures absentes ou pression thermique/mémoire trop élevée pour Qwen4.');
    await ensureQwen(limit, call);
    const r = await json('/qwen/complete', { prompt: input, max_tokens: 512, temperature: 0.6 });
    if (r.ok !== true) throw new Error('Génération Qwen4 indisponible.');
    return result('Qwen4', r.text);
  }
  const key = input.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[?.! ]+$/, '');
  if (/^(?:(?:quelle est|quel est|donne moi|affiche) )?(?:(?:ma|la|le|mon) )?(?:batterie|niveau de batterie|temperature|ram(?: disponible)?|memoire|diagnostic|etat du telephone|mon telephone chauffe|telephone chauffe)$/.test(key))
    return result('Android', diagnostics(await json('/diag/sample')));
  if (key === 'thermique') return result('OEM', await call('/oem/thermal', undefined, limit));
  const task = /^(résume|resume|corrige|reformule)\s*:\s*([\s\S]+)$/iu.exec(input);
  const action = task ? ({ corrige: 'proofread', reformule: 'rewrite' }[task[1].toLowerCase()] || 'summarize') : 'generate';
  try {
    const r = await json('/aicore/' + action, task ? { text: task[2] } : { prompt: input });
    if (r.state === 'OK' && r.text?.trim()) return result('AICore', r.text);
  } catch { /* Une erreur de service ne constitue pas une demande de démarrage de Qwen4. */ }
  if (process.env.HEXORA_SMALL_TOKEN && !limit.aborted)
    return result('LFM2.5-350M', await small(input, limit));
  throw new Error('AICore indisponible ou réponse vide. Qwen4 n’a pas été sollicité.');
}
