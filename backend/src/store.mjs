import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Persistance JSON atomique (ecriture via fichier .tmp puis rename). */
export class JsonStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(name) {
    return path.join(this.dir, `${name}.json`);
  }

  read(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return structuredClone(fallback);
      throw new Error('Stockage illisible : ' + name, { cause: error });
    }
  }

  write(name, value) {
    const target = this.file(name);
    const tmp = `${target}.${randomUUID()}.tmp`;
    // A corrupted existing file must not be silently replaced.
    try { JSON.parse(fs.readFileSync(target, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Stockage illisible : ' + name, { cause: error }); }
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, target);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
}
