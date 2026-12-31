import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { JsonStore } from '../src/store.mjs';
import { ToolRegistry } from '../src/tools.mjs';
import { indexRag, searchRag, ragStatus, clearRag } from '../src/rag.mjs';
import { gitRemote } from '../src/git.mjs';
import { addMemory } from '../src/memory.mjs';

const noAdb = { devices: async () => [], available: async () => ({ ok: false, reason: 'test sans adb' }) };

test('RAG complet : index fichiers + notes/memoire, recherche citee, statut, clear', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-rag-'));
  try {
    const docs = path.join(dir, 'docs');
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, 'cuisine.md'), 'La recette de la tarte aux pommes utilise des pommes et du sucre.', 'utf8');
    fs.writeFileSync(path.join(docs, 'android.md'), 'Android 16 apporte des changements de confidentialite et de permissions.', 'utf8');
    fs.writeFileSync(path.join(docs, 'image.png'), Buffer.from([0, 1, 2, 3, 0, 255]));
    const store = new JsonStore(path.join(dir, 'store'));
    store.write('notes', [{ id: 'n1', text: 'Penser a activer le mode avion pour economiser la batterie.' }]);
    addMemory(store, { text: 'je prefere le the vert', source: 'test' });
    const out = indexRag(store, { paths: [docs], includeApp: true });
    assert.match(out, /document\(s\)/);
    const hitFood = searchRag(store, 'tarte pommes sucre', { topK: 3 });
    assert.match(hitFood, /cuisine\.md/);
    const hitNote = searchRag(store, 'mode avion batterie', { topK: 5 });
    assert.match(hitNote, /note:n1/);
    const hitMem = searchRag(store, 'the vert', { topK: 5 });
    assert.match(hitMem, /memory:/);
    assert.match(searchRag(store, 'quantique inexistant'), /Abstention|Aucun resultat/i);
    assert.match(ragStatus(store), /Index RAG : \d+ document/);
    assert.match(ragStatus(store), /cuisine\.md/);
    assert.match(searchRag(store, 'permissions', { source: 'android.md' }), /android\.md/);

    // Rafraichir le contenu applicatif sans paths ne doit pas perdre les fichiers indexes.
    indexRag(store, { includeApp: true });
    assert.match(searchRag(store, 'tarte pommes sucre', { topK: 3 }), /cuisine\.md/);
    assert.match(ragStatus(store), /Racines : .*docs/);

    // Extraits identiques (notes dupliquees) : un seul resultat rendu.
    store.write('notes', [
      { id: 'n1', text: 'Penser a activer le mode avion pour economiser la batterie.' },
      { id: 'n2', text: 'Penser a activer le mode avion pour economiser la batterie.' },
    ]);
    indexRag(store, { includeApp: true });
    const deduped = searchRag(store, 'mode avion batterie', { topK: 5 });
    assert.match(deduped, /RAG 1 resultat/);
    clearRag(store);
    assert.match(ragStatus(store), /vide/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Git local : status/log/diff via registre ; connecteur GitHub/GitLab', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-git-'));
  const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
  try {
    if (hasGit) {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo);
      const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      git('config', 'commit.gpgsign', 'false');
      fs.writeFileSync(path.join(repo, 'README.md'), 'bonjour git\n', 'utf8');
      git('add', 'README.md');
      git('commit', '-q', '-m', 'initial commit');
      fs.appendFileSync(path.join(repo, 'README.md'), 'ligne ajoutee\n');
      const store = new JsonStore(path.join(dir, 'store'));
      const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
      const st = await tools.execute('git_status', { repo });
      assert.equal(st.ok, true, st.text);
      assert.match(st.text, /README\.md/);
      const log = await tools.execute('git_log', { repo, limit: 5 });
      assert.equal(log.ok, true, log.text);
      assert.match(log.text, /initial commit/);
      const diff = await tools.execute('git_diff', { repo });
      assert.equal(diff.ok, true, diff.text);
      assert.match(diff.text, /ligne ajoutee/);
      const br = await tools.execute('git_branches', { repo });
      assert.equal(br.ok, true, br.text);
    }
    const fakeFetch = async (url) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify(url.includes('gitlab')
        ? { id: 1, name: 'proj' }
        : [{ number: 3, title: 'Bug', state: 'open' }]),
    });
    const out = await gitRemote({ provider: 'github', action: 'issues', owner: 'a', repo: 'b' }, { fetchImpl: fakeFetch });
    assert.match(out, /#3 Bug/);
    const gl = await gitRemote({ provider: 'gitlab', action: 'repo', project: 'grp/proj' }, { fetchImpl: fakeFetch });
    assert.match(gl, /proj/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Registre : outils RAG/Git/materiel/logs/autonomie declares et confirmations', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexora-tools-'));
  try {
    const store = new JsonStore(path.join(dir, 'store'));
    const tools = new ToolRegistry({ store, adb: noAdb, toolkit: false, bridge: false, dataDir: dir });
    const rows = await tools.list();
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    for (const id of ['rag_index', 'rag_search', 'rag_status', 'rag_clear', 'git_status', 'git_log',
      'git_diff', 'git_show', 'git_branches', 'git_remote', 'git_clone', 'hardware_full', 'logs_full',
      'automation_list', 'automation_add', 'automation_delete']) {
      assert.ok(byId[id], `outil ${id} enregistre`);
    }
    assert.equal(byId.rag_clear.confirm, true);
    assert.equal(byId.git_clone.confirm, true);
    assert.equal(byId.automation_add.confirm, true);
    const add = await tools.execute('automation_add', { name: 'veille', prompt: 'verifie les logs', interval_minutes: 30 });
    assert.equal(add.ok, true, add.text);
    const list = await tools.execute('automation_list', {});
    assert.match(list.text, /veille/);
    const del = await tools.execute('automation_delete', { id: add.text.match(/a_[a-z0-9]+/)[0] });
    assert.equal(del.ok, true, del.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
