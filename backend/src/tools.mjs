import fs from 'node:fs';
import path from 'node:path';
import { Adb } from './adb.mjs';

const MAX_RESULT = 8000;
const truncate = (s, n = MAX_RESULT) => (s.length > n ? `${s.slice(0, n)}… [tronqué]` : s);

/**
 * Registre d'outils : chaque outil declare description, parametres, confirmation requise,
 * type, disponibilite reelle et execution. Persiste l'activation et le journal.
 */
export class ToolRegistry {
  constructor({ store, adb = new Adb(), allowShell = false, dataDir }) {
    this.store = store;
    this.adb = adb;
    this.allowShell = allowShell;
    this.dataDir = dataDir;
    this.tools = new Map();
    this.registerBuiltins();
  }

  register(tool) {
    this.tools.set(tool.id, tool);
  }

  disabled() {
    return new Set(this.store.read('tool-controls', { disabled: [] }).disabled || []);
  }

  setEnabled(toolId, enabled) {
    if (!this.tools.has(toolId)) return false;
    const set = this.disabled();
    if (enabled) set.delete(toolId);
    else set.add(toolId);
    this.store.write('tool-controls', { disabled: [...set] });
    return true;
  }

  async list() {
    const disabled = this.disabled();
    const rows = [];
    for (const tool of this.tools.values()) {
      let avail = { ok: true, reason: '' };
      try {
        avail = tool.available ? await tool.available() : avail;
      } catch (e) {
        avail = { ok: false, reason: e.message };
      }
      rows.push({
        id: tool.id,
        description: tool.description,
        kind: tool.kind,
        confirm: Boolean(tool.confirm),
        params: tool.params || {},
        enabled: !disabled.has(tool.id),
        available: avail.ok,
        reason: avail.reason || '',
      });
    }
    return rows;
  }

  /** Sous-ensemble propose au modele : actifs + disponibles. */
  async availableForModel() {
    const disabled = this.disabled();
    const out = [];
    for (const tool of this.tools.values()) {
      if (disabled.has(tool.id)) continue;
      let avail = { ok: true };
      try {
        avail = tool.available ? await tool.available() : avail;
      } catch (e) {
        avail = { ok: false, reason: e.message };
      }
      if (avail.ok) out.push(tool);
    }
    return out;
  }

  get(toolId) {
    return this.tools.get(toolId) || null;
  }

  validate(tool, args) {
    for (const [name, spec] of Object.entries(tool.params || {})) {
      if (spec.required && (args[name] === undefined || args[name] === null || args[name] === '')) {
        return `Parametre requis manquant : ${name}`;
      }
    }
    return null;
  }

  describe(toolId, args) {
    const pretty = Object.entries(args || {})
      .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`)
      .join(', ');
    return `${toolId}(${pretty})`;
  }

  journal() {
    return this.store.read('journal', []);
  }

  clearJournal() {
    this.store.write('journal', []);
  }

  record(entry) {
    const all = [entry, ...this.journal()].slice(0, 200);
    this.store.write('journal', all);
  }

  /** Execute un outil, journalise le resultat, retourne {ok, text, durationMs}. */
  async execute(toolId, args, ctx = {}) {
    const started = Date.now();
    const tool = this.get(toolId);
    const fail = (text) => {
      const res = { ok: false, text, durationMs: Date.now() - started };
      this.record({ time: Date.now(), toolId, ok: false, durationMs: res.durationMs, summary: truncate(text, 200) });
      return res;
    };
    if (!tool) return fail(`Outil inconnu : ${toolId}`);
    if (this.disabled().has(toolId)) return fail(`Outil desactive : ${toolId}`);
    if (tool.available) {
      const avail = await tool.available().catch((e) => ({ ok: false, reason: e.message }));
      if (!avail.ok) return fail(`Outil indisponible : ${toolId} — ${avail.reason}`);
    }
    const invalid = this.validate(tool, args || {});
    if (invalid) return fail(invalid);
    try {
      const text = truncate(String((await tool.execute(args || {}, ctx)) ?? ''));
      const res = { ok: true, text, durationMs: Date.now() - started };
      this.record({ time: Date.now(), toolId, ok: true, durationMs: res.durationMs, summary: truncate(text.replace(/\s+/g, ' '), 200) });
      return res;
    } catch (e) {
      return fail(`Echec ${toolId} : ${e.message}`);
    }
  }

  registerBuiltins() {
    const adbAvail = () => this.adb.available();

    this.register({
      id: 'memory_add',
      description: 'Enregistre un souvenir durable sur l\'utilisateur ou une preference (stockage local).',
      kind: 'memory',
      confirm: false,
      params: { text: { type: 'string', description: 'Texte du souvenir', required: true } },
      execute: async ({ text }) => {
        const items = this.store.read('memory', []);
        const rec = { id: `m_${Date.now().toString(36)}`, text: String(text), source: 'modele', createdAt: Date.now() };
        items.push(rec);
        this.store.write('memory', items);
        return `Souvenir enregistre (#${rec.id}) : ${rec.text}`;
      },
    });

    this.register({
      id: 'memory_search',
      description: 'Recherche dans les souvenirs locaux.',
      kind: 'memory',
      confirm: false,
      params: { query: { type: 'string', description: 'Mots a rechercher', required: true } },
      execute: async ({ query }) => {
        const hits = searchMemory(this.store.read('memory', []), query).slice(0, 10);
        return hits.length ? hits.map((h) => `#${h.id} ${h.text}`).join('\n') : 'Aucun souvenir correspondant.';
      },
    });

    this.register({
      id: 'list_tools',
      description: 'Liste les outils disponibles sur ce harnais (diagnostic).',
      kind: 'diagnostic',
      confirm: false,
      params: {},
      execute: async () => (await this.list())
        .filter((t) => t.enabled && t.available)
        .map((t) => `${t.id}${t.confirm ? ' [confirmation]' : ''} — ${t.description}`)
        .join('\n'),
    });

    this.register({
      id: 'android_ui',
      description: 'Lit l\'arbre d\'accessibilite de l\'ecran Android courant (textes, descriptions, ids, coordonnees). A utiliser avant de taper. Retourne un JSON compact.',
      kind: 'device-read',
      confirm: false,
      params: {},
      available: adbAvail,
      execute: async () => {
        const nodes = await this.adb.uiTree();
        return JSON.stringify(nodes.slice(0, 80));
      },
    });

    this.register({
      id: 'android_screenshot',
      description: 'Capture l\'ecran Android et enregistre un PNG cote harnais. Retourne le chemin du fichier.',
      kind: 'device-read',
      confirm: false,
      params: {},
      available: adbAvail,
      execute: async () => {
        const dir = path.join(this.dataDir, 'screenshots');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `shot-${Date.now()}.png`);
        const buf = await this.adb.screencap();
        fs.writeFileSync(file, buf);
        return `Capture enregistree : ${file} (${buf.length} octets)`;
      },
    });

    this.register({
      id: 'android_tap',
      description: 'Tape sur un element de l\'ecran : soit par texte/description (text), soit par coordonnees (x, y).',
      kind: 'device-action',
      confirm: true,
      params: {
        text: { type: 'string', description: 'Texte ou description de l\'element a taper' },
        x: { type: 'number', description: 'Coordonnee X (si pas de text)' },
        y: { type: 'number', description: 'Coordonnee Y (si pas de text)' },
      },
      available: adbAvail,
      execute: async ({ text, x, y }) => {
        if (text) {
          const node = await this.adb.findByText(text);
          if (!node) throw new Error(`element introuvable a l'ecran : ${text}`);
          await this.adb.tap(node.center[0], node.center[1]);
          return `Tap sur "${node.text || node.desc || node.id}" a (${node.center[0]}, ${node.center[1]}).`;
        }
        const nx = Number(x);
        const ny = Number(y);
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error('fournir text ou x,y');
        await this.adb.tap(nx, ny);
        return `Tap a (${Math.round(nx)}, ${Math.round(ny)}).`;
      },
    });

    this.register({
      id: 'android_input',
      description: 'Saisit du texte dans le champ actif de l\'ecran Android.',
      kind: 'device-action',
      confirm: true,
      params: { text: { type: 'string', description: 'Texte a saisir', required: true } },
      available: adbAvail,
      execute: async ({ text }) => {
        await this.adb.inputText(text);
        return `Texte saisi (${String(text).length} caracteres).`;
      },
    });

    this.register({
      id: 'android_key',
      description: 'Envoie une touche Android : back, home, enter, tab, delete, up, down, left, right, recent.',
      kind: 'device-action',
      confirm: true,
      params: { key: { type: 'string', description: 'Nom de la touche', required: true } },
      available: adbAvail,
      execute: async ({ key }) => {
        await this.adb.key(key);
        return `Touche ${key} envoyee.`;
      },
    });

    this.register({
      id: 'android_launch',
      description: 'Lance une application Android par son nom de package (ex: com.android.settings).',
      kind: 'device-action',
      confirm: true,
      params: { package: { type: 'string', description: 'Package Android', required: true } },
      available: adbAvail,
      execute: async ({ package: pkg }) => {
        const out = await this.adb.launch(pkg);
        return `Lancement de ${pkg}.\n${String(out).slice(0, 300)}`;
      },
    });

    this.register({
      id: 'device_shell',
      description: 'Execute une commande shell Android non root via adb shell (desactive par defaut).',
      kind: 'shell',
      confirm: true,
      params: { cmd: { type: 'string', description: 'Commande shell', required: true } },
      available: async () => {
        if (!this.allowShell) return { ok: false, reason: 'ALLOW_SHELL=1 requis' };
        return adbAvail();
      },
      execute: async ({ cmd }) => truncate(String(await this.adb.shell(String(cmd)))),
    });
  }
}

export function searchMemory(items, query) {
  const words = String(query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  if (!words.length) return [];
  return items
    .map((item) => {
      const text = item.text.toLowerCase();
      const score = words.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0);
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);
}
