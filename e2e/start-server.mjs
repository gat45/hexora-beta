/**
 * Démarre le backend Hexora pour les tests E2E.
 * Utilise createHarness pour un serveur isolé avec un dataDir temporaire.
 */
import { createHarness } from '../backend/src/server.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-e2e-'));
const noAdb = {
  devices: async () => [],
  available: async () => ({ ok: false, reason: 'e2e sans adb' }),
  screencap: async () => Buffer.alloc(0),
};

const harness = createHarness({
  dataDir,
  adb: noAdb,
  toolkit: false,
  bridge: false,
  // Fake complete pour ne pas dépendre d'un vrai modèle
  completeImpl: async (_provider, messages, _tools, onDelta) => {
    const last = [...messages].reverse().find((m) => m.role === 'user');
    const text = `Réponse E2E à : ${String(last?.content || '').slice(0, 80)}`;
    onDelta?.(text);
    return { content: text, toolCalls: [], tokensPerSecond: 42 };
  },
});

await harness.pluginsReady;
await new Promise((resolve) => harness.server.listen(4317, '127.0.0.1', resolve));
console.log(`E2E server ready on http://127.0.0.1:4317 (data: ${dataDir})`);

process.on('SIGTERM', () => {
  harness.server.close();
  process.exit(0);
});
process.on('SIGINT', () => {
  harness.server.close();
  process.exit(0);
});
