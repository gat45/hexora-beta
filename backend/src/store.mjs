import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { trace } from './trace.mjs';

/**
 * Persistance JSON atomique (ecriture via fichier .tmp puis rename).
 *
 * Les modifications ponctuelles passent par `update()` : un journal JSONL
 * n'ecrit que le delta (session modifiee, message ajoute) au lieu de
 * reserialiser tout l'historique. `read()` rejoue le journal sur la base ;
 * le journal est compacte dans la base quand il depasse un seuil.
 */
export class JsonStore {
  constructor(dir) {
    this.dir = dir;
    this.journalMaxBytes = 512 * 1024;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(name) {
    return path.join(this.dir, `${name}.json`);
  }

  journalFile(name) {
    return path.join(this.dir, `${name}.json.journal`);
  }

  _readBase(name, fallback) {
    let raw;
    try {
      raw = fs.readFileSync(this.file(name), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return structuredClone(fallback);
      throw new Error('Stockage illisible : ' + name, { cause: error });
    }
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new Error('Stockage illisible : ' + name, { cause: error });
    }
  }

  _validateBase(name) {
    try {
      JSON.parse(fs.readFileSync(this.file(name), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Stockage illisible : ' + name, { cause: error });
    }
  }

  _replay(name, state) {
    let raw;
    try {
      raw = fs.readFileSync(this.journalFile(name), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return state;
      throw new Error('Stockage illisible : ' + name, { cause: error });
    }
    if (!raw) return state;
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (error) {
        // Un crash peut laisser une derniere ligne tronquee : elle est ignoree.
        if (i === lines.length - 1) break;
        throw new Error('Stockage illisible : ' + name, { cause: error });
      }
      if (!state || typeof state !== 'object') state = {};
      if (entry.op === 'del') {
        delete state[entry.key];
      } else if (entry.op === 'set') {
        state[entry.key] = entry.value;
      } else if (entry.op === 'patch') {
        const current = state[entry.key] && typeof state[entry.key] === 'object' ? state[entry.key] : {};
        const next = { ...current };
        if (entry.del) for (const key of entry.del) delete next[key];
        if (entry.set) Object.assign(next, entry.set);
        if (entry.append) {
          for (const [key, items] of Object.entries(entry.append)) {
            if (!Array.isArray(items)) continue;
            next[key] = (Array.isArray(current[key]) ? current[key] : []).concat(items);
          }
        }
        state[entry.key] = next;
      }
    }
    return state;
  }

  read(name, fallback) {
    return trace.withSync('store.read ' + name, { layer: 'BACKEND', phase: 'io', args: { key: name } }, () => {
      const base = this._readBase(name, fallback);
      return this._replay(name, base);
    });
  }

  write(name, value) {
    return trace.withSync('store.write ' + name, { layer: 'BACKEND', phase: 'io', args: { key: name } }, () => {
    const target = this.file(name);
    const tmp = `${target}.${randomUUID()}.tmp`;
    // A corrupted existing file must not be silently replaced.
    this._validateBase(name);
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, target);
      fs.rmSync(this.journalFile(name), { force: true });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    });
  }

  /**
   * Applique des operations ponctuelles via le journal append-only.
   * ops: {op:'set',key,value} | {op:'del',key}
   *    | {op:'patch',key,set,del,append:{messages:[...]}}
   * Retourne true si le journal a ete compacte dans la base.
   */
  update(name, ops) {
    if (!Array.isArray(ops) || !ops.length) return false;
    return trace.withSync('store.update ' + name, { layer: 'BACKEND', phase: 'io', args: { key: name, ops: ops.length } }, () => {
    this._validateBase(name);
    const journal = this.journalFile(name);
    const payload = ops.map((o) => JSON.stringify(o)).join('\n') + '\n';
    const fd = fs.openSync(journal, 'a', 0o600);
    try {
      fs.writeSync(fd, payload, null, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    let size = 0;
    try { size = fs.statSync(journal).size; } catch { /* ignore */ }
    if (size > this.journalMaxBytes) {
      const compacted = this.read(name, {});
      this.write(name, compacted);
      return true;
    }
    return false;
    });
  }
}
