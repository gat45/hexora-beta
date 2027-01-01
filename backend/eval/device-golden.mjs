#!/usr/bin/env node
/**
 * Harness d'evaluation golden-state sur appareil Android reel (AndroidWorld-like).
 *
 * Chaque tache : etat initial -> prompt agent via l'API backend (SSE) -> etat final
 * observe par adb (focus / texte UI), independamment du transcript. Calcule pass^k :
 * une tache est reussie en pass^k seulement si les k executions atteignent l'etat final attendu.
 *
 * Usage:
 *   node eval/device-golden.mjs --url http://127.0.0.1:14317 --token <jeton> --k 2
 *   node eval/device-golden.mjs --task ouvrir_parametres --k 1 --adb C:\Android\adb.exe
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseFocus(dumpsys) {
  const lines = String(dumpsys || '').split(/\r?\n/);
  const line = lines.find((l) => /mCurrentFocus|mFocusedApp/.test(l)) || '';
  const m = line.match(/([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)/);
  return { line: line.trim(), package: m ? m[1] : '', activity: m ? m[2] : '' };
}

export function extractUiText(xml) {
  const texts = [];
  const re = /\b(?:text|content-desc)="([^"]+)"/g;
  let m;
  while ((m = re.exec(String(xml || '')))) {
    const t = m[1].trim();
    if (t && !texts.includes(t)) texts.push(t);
  }
  return texts.join(' | ').slice(0, 4000);
}

const SETTINGS_HOME = 'am start -W -a android.settings.SETTINGS >/dev/null 2>&1';
const resetSettings = async (adb) => {
  adb.shell('am force-stop com.oplus.wirelesssettings');
  adb.shell('am force-stop com.android.settings');
  adb.shell('input keyevent KEYCODE_HOME');
  await sleep(400);
};
const isSettingsFamily = (pkg) => /^(com\.android\.settings|com\.oplus\.wirelesssettings|com\.oplus\.settings)/.test(String(pkg || ''));

export const TASKS = [
  {
    name: 'ouvrir_parametres',
    prompt: "Ouvre l'application Paramètres Android.",
    setup: async (adb) => { await resetSettings(adb); },
    check: (s) => isSettingsFamily(s.focusPackage),
    describe: 'focus dans la famille Parametres (com.android.settings / com.oplus.*settings)',
    cleanup: async (adb) => { adb.shell('input keyevent KEYCODE_HOME'); },
  },
  {
    name: 'retour_accueil',
    prompt: "Reviens sur l'écran d'accueil Android avec la touche Accueil.",
    setup: async (adb) => { await resetSettings(adb); adb.shell(SETTINGS_HOME); await sleep(1800); },
    check: (s) => /launcher/i.test(String(s.focusPackage || '')),
    describe: 'focus sur le launcher (com.android.launcher)',
    cleanup: async (adb) => { adb.shell('input keyevent KEYCODE_HOME'); },
  },
  {
    name: 'lire_ecran',
    prompt: "Regarde l'écran actuel et décris en une phrase ce qui est affiché.",
    setup: async (adb) => { await resetSettings(adb); adb.shell(SETTINGS_HOME); await sleep(1800); },
    check: (s) => s.taskStatus === 'completed' && String(s.response || '').trim().length >= 8
      && /(param|r[ée]glage|settings|wifi|wi-?fi|r[ée]seau|affichage|bluetooth|luminosit[ée])/i.test(String(s.response || '')),
    describe: 'tache completed + description coherente avec les Parametres',
    cleanup: async (adb) => { adb.shell('input keyevent KEYCODE_HOME'); },
  },
];

export function evaluateTask(task, snapshot) {
  return Boolean(task.check(snapshot));
}

export function makeAdb(adbPath) {
  const run = (args, timeout = 15000) => {
    try {
      return execFileSync(adbPath, args, { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    } catch (e) {
      return String(e?.stdout || e?.message || '');
    }
  };
  return {
    shell: (cmd, timeout = 15000) => run(['shell', cmd], timeout),
    focus: () => parseFocus(run(['shell', "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' | head -n 2"], 8000)),
    uiText: () => extractUiText(run(['shell', 'uiautomator dump /data/local/tmp/hexora_eval_ui.xml >/dev/null 2>&1; cat /data/local/tmp/hexora_eval_ui.xml; rm -f /data/local/tmp/hexora_eval_ui.xml'], 20000)),
  };
}

async function request(base, token, method, pathname, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${pathname} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text;
}

async function jsonRequest(base, token, method, pathname, body) {
  const text = await request(base, token, method, pathname, body);
  return text ? JSON.parse(text) : null;
}

async function runStream(base, token, pathname, body) {
  const text = await request(base, token, 'POST', pathname, body);
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try { events.push(JSON.parse(payload)); } catch { /* ignore */ }
  }
  return events;
}

export async function runTaskOnDevice(task, { base, token, adb, autoApprove = true, maxConfirm = 4 }) {
  if (task.setup) await task.setup(adb);
  const session = await jsonRequest(base, token, 'POST', '/api/sessions', { provider: 'qwen4', title: `eval · ${task.name}` });
  const id = session.id;
  const events = [];
  try {
    let evs = await runStream(base, token, `/api/sessions/${id}/messages`, { text: task.prompt, mode: 'LOCAL' });
    events.push(...evs);
    for (let i = 0; i < maxConfirm; i++) {
      const state = await jsonRequest(base, token, 'GET', `/api/sessions/${id}`);
      if (!state.pending || !autoApprove) break;
      evs = await runStream(base, token, `/api/sessions/${id}/confirm`, { approve: true });
      events.push(...evs);
    }
    const final = await jsonRequest(base, token, 'GET', `/api/sessions/${id}`);
    const assistant = [...(final.messages || [])].reverse().find((m) => m.role === 'assistant');
    const response = typeof assistant?.content === 'string'
      ? assistant.content
      : Array.isArray(assistant?.content) ? assistant.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : '';
    const focus = adb.focus();
    const uiText = adb.uiText ? adb.uiText() : '';
    const snapshot = {
      focus: focus.line, focusPackage: focus.package, focusActivity: focus.activity,
      uiText, response, taskStatus: final.task?.status || 'unknown',
      tools: (final.task?.steps || []).map((s) => ({ tool: s.toolId, status: s.status, ok: Boolean(s.ok), decision: s.decision || null })),
      error: events.find((e) => e.type === 'error')?.message || null,
      events,
    };
    const passed = evaluateTask(task, snapshot);
    return { sessionId: id, passed, snapshot };
  } finally {
    if (task.cleanup) { try { await task.cleanup(adb); } catch { /* ignore */ } }
    await request(base, token, 'DELETE', `/api/sessions/${id}`).catch(() => {});
  }
}

export async function runGoldenSuite({ base, token, adbPath, k = 1, tasks = TASKS, autoApprove = true, log = () => {} }) {
  const adb = typeof adbPath === 'string' ? makeAdb(adbPath) : adbPath;
  const results = [];
  for (const task of tasks) {
    const runs = [];
    for (let r = 0; r < k; r++) {
      log(`[${task.name}] run ${r + 1}/${k}…`);
      let out;
      try {
        out = await runTaskOnDevice(task, { base, token, adb, autoApprove });
      } catch (e) {
        out = { passed: false, snapshot: { error: String(e?.message || e), taskStatus: 'error' } };
      }
      runs.push({ run: r + 1, passed: out.passed, focus: out.snapshot.focusPackage || out.snapshot.focus, error: out.snapshot.error, tools: out.snapshot.tools || [], response: String(out.snapshot.response || '').slice(0, 160) });
      log(`[${task.name}] run ${r + 1}/${k}: ${out.passed ? 'PASS' : 'FAIL'} (${out.snapshot.focusPackage || out.snapshot.error || '?'})`);
    }
    const passes = runs.filter((r) => r.passed).length;
    results.push({ task: task.name, expect: task.describe, k, passes, passK: passes === k ? 1 : 0, runs });
  }
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const get = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const has = (name) => args.includes(`--${name}`);
  if (has('list')) {
    for (const t of TASKS) console.log(`${t.name} — ${t.describe}`);
    return;
  }
  const base = String(get('url', process.env.HEXORA_URL || 'http://127.0.0.1:4317')).replace(/\/+$/, '');
  const token = get('token', process.env.HEXORA_TOKEN || process.env.HARNESS_TOKEN || '');
  const adbPath = get('adb', process.env.ADB || 'adb');
  const k = Math.max(1, Number(get('k', '1')) || 1);
  const only = args.flatMap((a, i) => (a === '--task' && args[i + 1] ? [args[i + 1]] : []));
  const tasks = only.length ? TASKS.filter((t) => only.includes(t.name)) : TASKS;
  if (!tasks.length) throw new Error(`tache(s) inconnue(s): ${only.join(', ')}`);
  const autoApprove = !has('no-approve');
  console.log(`Golden-state device harness: ${tasks.length} tache(s), k=${k}, backend=${base}`);
  const started = Date.now();
  const results = await runGoldenSuite({ base, token, adbPath, k, tasks, autoApprove, log: (m) => console.log(m) });
  console.log('\nResultats pass^k (etat final monde) :');
  for (const r of results) console.log(`  ${r.passK ? 'OK  ' : 'FAIL'} ${r.task.padEnd(20)} ${r.passes}/${r.k}  attendu: ${r.expect}`);
  console.log(`\nJSON: ${JSON.stringify({ at: Date.now(), durationMs: Date.now() - started, k, results })}`);
  if (results.some((r) => !r.passK)) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => { console.error(e?.stack || e); process.exit(1); });
}
