import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Pont adb minimal : appareils, shell, parsing de l'arbre uiautomator (principe Droidrun / Mobile MCP). */
export class Adb {
  constructor({ adb = 'adb', deviceId = '' } = {}) {
    this.adb = adb;
    this.deviceId = deviceId;
  }

  args(list) {
    return this.deviceId ? ['-s', this.deviceId, ...list] : list;
  }

  async run(list, { timeout = 15000, binary = false } = {}) {
    const { stdout } = await execFileAsync(this.adb, this.args(list), {
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      encoding: binary ? 'buffer' : 'utf8',
    });
    return stdout;
  }

  async devices() {
    try {
      const out = await this.run(['devices'], { timeout: 5000 });
      return out
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((p) => p.length >= 2 && p[1] === 'device')
        .map((p) => p[0]);
    } catch {
      return [];
    }
  }

  async available() {
    const devices = await this.devices();
    if (!devices.length) return { ok: false, reason: 'aucun appareil adb connecte' };
    if (this.deviceId && !devices.includes(this.deviceId)) {
      return { ok: false, reason: `appareil ${this.deviceId} introuvable (${devices.join(', ')})` };
    }
    return { ok: true, reason: '' };
  }

  shell(cmd) {
    return this.run(['shell', cmd]);
  }

  async screencap() {
    return this.run(['exec-out', 'screencap', '-p'], { binary: true, timeout: 20000 });
  }

  /** Arbre d'accessibilite simplifie : [{index,text,desc,id,clickable,bounds,center}] */
  async uiTree() {
    await this.run(['shell', 'uiautomator dump /sdcard/hexora_ui.xml'], { timeout: 15000 }).catch(() => '');
    const xml = await this.run(['exec-out', 'cat /sdcard/hexora_ui.xml'], { timeout: 15000 });
    const nodes = [];
    const re = /<node\b([^>]*)\/?>/g;
    let m;
    while ((m = re.exec(xml))) {
      const attrs = m[1];
      const get = (name) => {
        const mm = attrs.match(new RegExp(`${name}="([^"]*)"`));
        return mm ? decodeXml(mm[1]) : '';
      };
      const text = get('text');
      const desc = get('content-desc');
      const id = get('resource-id');
      const clickable = get('clickable') === 'true';
      const bounds = get('bounds');
      if (!text && !desc && !id && !clickable) continue;
      const b = bounds.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
      const rect = b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : [0, 0, 0, 0];
      nodes.push({
        index: nodes.length,
        text,
        desc,
        id,
        clickable,
        bounds: rect,
        center: [Math.round((rect[0] + rect[2]) / 2), Math.round((rect[1] + rect[3]) / 2)],
      });
    }
    return nodes;
  }

  async findByText(query) {
    const q = String(query || '').toLowerCase();
    if (!q) return null;
    const nodes = await this.uiTree();
    return (
      nodes.find((n) => n.text.toLowerCase() === q) ||
      nodes.find((n) => n.desc.toLowerCase() === q) ||
      nodes.find((n) => n.id.toLowerCase() === q) ||
      nodes.find((n) => n.text.toLowerCase().includes(q) || n.desc.toLowerCase().includes(q))
    );
  }

  tap(x, y) {
    return this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  inputText(text) {
    const escaped = String(text).replace(/ /g, '%s').replace(/(["\\$`])/g, '\\$1');
    return this.shell(`input text "${escaped}"`);
  }

  key(name) {
    const map = { back: 4, home: 3, enter: 66, tab: 61, delete: 67, escape: 111, up: 19, down: 20, left: 21, right: 22, recent: 187 };
    const keycode = /^\d+$/.test(String(name)) ? Number(name) : map[String(name).toLowerCase()];
    if (!code(keycode)) return Promise.reject(new Error(`touche inconnue : ${name}`));
    return this.shell(`input keyevent ${keycode}`);
  }

  launch(pkg) {
    const clean = String(pkg).replace(/[^A-Za-z0-9._]/g, '');
    if (!clean) return Promise.reject(new Error('package invalide'));
    return this.shell(`monkey -p ${clean} -c android.intent.category.LAUNCHER 1`);
  }
}

function code(v) {
  return Number.isInteger(v);
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#10;/g, '\n')
    .replace(/&amp;/g, '&');
}
