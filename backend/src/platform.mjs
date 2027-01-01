/**
 * PlatformSense / PlatformPolicy / PlatformActuate : modele unifie appareil + runtime.
 * Agrege le pont natif (/diag/sample, /qwen/*) et l'API locale Qwen4 en un DeviceModel
 * stable, avec politiques de generation (thermique, memoire, bridge, moteur).
 */
let cache = { at: 0, value: null };

const bridgeBase = () => (process.env.NATIVE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
const qwenBase = () => (process.env.HEXORA_QWEN_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const bridgeHeaders = (extra = {}) => {
  const h = { ...extra };
  if (process.env.NATIVE_BRIDGE_TOKEN) h['X-Hexora-Token'] = process.env.NATIVE_BRIDGE_TOKEN;
  return h;
};

async function jsonFetch(url, opts = {}, timeoutMs = 3500) {
  try {
    const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: r.ok, status: r.status, text, data };
  } catch (e) {
    return { ok: false, status: 0, text: String(e?.cause?.code || e?.message || e), data: null };
  }
}

function buildPolicy({ thermalState, memPressure, bridgeOk, qwenOk, caps }) {
  const reasons = [];
  let allowGeneration = true;
  let maxTokens = null;
  let allowVision = true;
  let allowHeavy = true;
  if (thermalState === 'critical') {
    allowGeneration = false; allowVision = false; allowHeavy = false; maxTokens = 0; reasons.push('thermal_critical');
  } else if (thermalState === 'hot') {
    // Le throttling severe ne doit pas tronquer les reponses d'agent a 256 jetons (relances couteuses) :
    // on garde 512 jetons, vision/campagnes lourdes coupees.
    maxTokens = 512; allowVision = false; allowHeavy = false; reasons.push('thermal_hot');
  } else if (thermalState === 'warm') {
    maxTokens = 768; reasons.push('thermal_warm');
  }
  if (memPressure === 'critical') {
    allowGeneration = false; allowVision = false; allowHeavy = false; maxTokens = 0; reasons.push('memory_critical');
  } else if (memPressure === 'high') {
    allowVision = false; allowHeavy = false; reasons.push('memory_high');
    if (maxTokens === null || maxTokens > 512) maxTokens = 512;
  } else if (memPressure === 'medium') {
    reasons.push('memory_medium');
  }
  if (!bridgeOk) { caps.ui = false; caps.root = false; caps.vision = false; reasons.push('bridge_down'); }
  if (!qwenOk) reasons.push('qwen_down');
  return { allowGeneration, maxTokens, allowVision, allowHeavy, reasons };
}

export async function samplePlatform({ force = false } = {}) {
  const now = Date.now();
  if (!force && cache.value && now - cache.at < 2000) return cache.value;

  const [diagRes, qwenHealth, qwenTel] = await Promise.all([
    jsonFetch(`${bridgeBase()}/diag/sample`, { headers: bridgeHeaders() }, 2500),
    jsonFetch(`${qwenBase()}/health`, {}, 1500),
    jsonFetch(`${bridgeBase()}/qwen/telemetry`, { headers: bridgeHeaders() }, 1500),
  ]);
  const bridgeOk = diagRes.ok && Boolean(diagRes.data);
  const diag = diagRes.data || {};
  const qwenData = qwenHealth.data || {};
  const qwenOk = qwenHealth.ok && String(qwenData.status || '').toLowerCase() === 'ok';
  const thermal = {
    androidStatus: Number(diag.thermal_status ?? 0),
    headroom10s: Number(diag.thermal_headroom_10s ?? 0),
    maxTempC: Array.isArray(diag.thermal_zones)
      ? diag.thermal_zones.reduce((m, z) => Math.max(m, Number(z.temp_c) || 0), 0)
      : null,
  };
  // Seuils Android : 0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown.
  // On ne bloque la generation qu'en critique reel (status >= 4 ou zone >= 80 C) pour eviter
  // les faux refus sur un pic transitoire d'une zone (le throttling severe reste "hot", borne).
  let thermalState = 'normal';
  if (thermal.androidStatus >= 4 || (thermal.maxTempC && thermal.maxTempC >= 80)) thermalState = 'critical';
  else if (thermal.androidStatus >= 2 || (thermal.maxTempC && thermal.maxTempC >= 62)) thermalState = 'hot';
  else if (thermal.androidStatus >= 1 || (thermal.maxTempC && thermal.maxTempC >= 50)) thermalState = 'warm';

  const memAvailableKb = Number(diag.mem_available_kb ?? 0);
  const memAvailableMb = memAvailableKb ? Math.round(memAvailableKb / 1024) : null;
  let memPressure = 'normal';
  if (memAvailableMb !== null) {
    if (memAvailableMb < 400) memPressure = 'critical';
    else if (memAvailableMb < 800) memPressure = 'high';
    else if (memAvailableMb < 1200) memPressure = 'medium';
  }
  const caps = {
    bridge: bridgeOk,
    ui: bridgeOk,
    root: bridgeOk,
    qwen: qwenOk,
    qwenApi: qwenOk,
    vision: Boolean(qwenOk),
    aicore: true,
    aiunit: true,
  };
  const policy = buildPolicy({ thermalState, memPressure, bridgeOk, qwenOk, caps });
  const qwenState = qwenOk ? 'ready' : (bridgeOk ? 'down' : 'unknown');
  const value = {
    at: now,
    ok: bridgeOk,
    identity: { platform: 'CPH2747', oem: 'ColorOS', android: '16' },
    states: {
      qwen: qwenState,
      bridge: bridgeOk ? 'ok' : 'down',
      thermal: thermalState,
      memory: memPressure,
      platform: policy.allowGeneration ? (policy.reasons.length ? 'degraded' : 'ok') : 'blocked',
    },
    compute: {
      qwen: qwenOk, qwenState,
      telemetry: qwenTel.ok ? (qwenTel.text || '').slice(0, 800) : '',
      poisons: /poison|stopped|error/i.test(`${qwenHealth.text} ${qwenTel.text}`) ? true : false,
    },
    memory: {
      availableMb: memAvailableMb,
      freeMb: diag.mem_free_kb ? Math.round(Number(diag.mem_free_kb) / 1024) : null,
      totalMb: diag.mem_total_kb ? Math.round(Number(diag.mem_total_kb) / 1024) : null,
      zramUsedMb: diag.zram?.zram_used_kb ? Math.round(Number(diag.zram.zram_used_kb) / 1024) : null,
      pressure: memPressure,
      appPssKb: diag.pss_kb ?? null,
      fds: diag.fds ?? null,
      threads: diag.threads ?? null,
    },
    thermal,
    caps,
    policy,
    bridge: { ok: bridgeOk, status: diagRes.status, url: bridgeBase() },
    qwen: { ok: qwenOk, status: qwenHealth.status, health: (qwenHealth.text || '').slice(0, 300), url: qwenBase() },
  };
  cache = { at: now, value };
  return value;
}

/** Actions correctives de premier niveau (self-care borne). */
export async function tickPlatform({ force = true } = {}) {
  const state = await samplePlatform({ force });
  const actions = [];
  if (state.bridge.ok && !state.caps.qwen) {
    const r = await jsonFetch(`${bridgeBase()}/qwen/start`, {
      method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json' }), body: '{}',
    }, 25000);
    actions.push({ action: 'qwen_start', ok: r.ok, detail: (r.text || '').slice(0, 200) });
  }
  if (state.states.thermal === 'critical' && state.caps.qwen) {
    // Frein thermique : on n'arrete le moteur que si l'utilisateur l'a demande via applyStop.
    actions.push({ action: 'shed_load_recommended', applied: false, reason: 'thermal_critical' });
  }
  return { state, actions, changed: actions.some((a) => a.ok) };
}

export function clearPlatformCache() { cache = { at: 0, value: null }; }
