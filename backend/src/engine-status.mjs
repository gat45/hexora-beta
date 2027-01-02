// Lightweight /models probe only. No native telemetry, OEM probes or ADB.
export const CHAT_ENGINES = Object.freeze(['qwen4', 'hexora', 'op15']);
export async function probeEngine(key, provider, fetchImpl = fetch) {
  const startedAt = Date.now();
  try {
    const headers = provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {};
    const response = await fetchImpl(`${String(provider.baseUrl).replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(2500) });
    const text = await response.text();
    let models = [];
    try { models = (JSON.parse(text).data || []).map(m => m.id); } catch {}
    return { key, label: provider.label || key, kind: 'engine', ok: response.ok, status: response.status,
      latencyMs: Date.now() - startedAt, baseUrl: provider.baseUrl,
      detail: response.ok ? `modèle ${models.join(', ') || provider.model}` : text.slice(0, 140) };
  } catch (error) {
    const optional = key === 'hexora' || key === 'op15';
    const code = error?.cause?.code || error?.message || 'injoignable';
    return { key, label: provider.label || key, kind: 'engine', optional, ok: false,
      latencyMs: Date.now() - startedAt, baseUrl: provider.baseUrl,
      detail: optional ? `non lancé (optionnel) — ${code}` : code };
  }
}
export async function chatEngineStatus(providers, key, fetchImpl = fetch) {
  if (!CHAT_ENGINES.includes(key) || !Object.hasOwn(providers, key)) return { engines: [], scope: 'chat' };
  return { engines: [await probeEngine(key, providers[key], fetchImpl)], scope: 'chat' };
}
