import test from 'node:test';
import assert from 'node:assert/strict';
import { redditApi } from '../src/reddit.mjs';

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) { prev[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
}

test('Reddit : OAuth manquant -> erreur claire', async () => {
  await withEnv({ REDDIT_ACCESS_TOKEN: undefined, REDDIT_CLIENT_ID: undefined, REDDIT_CLIENT_SECRET: undefined, REDDIT_REFRESH_TOKEN: undefined }, async () => {
    await assert.rejects(() => redditApi({ action: 'search', query: 'android' }, { fetchImpl: async () => { throw new Error('ne doit pas appeler'); } }), /OAuth non configure/);
  });
});

test('Reddit : token + recherche, filtre NSFW et avertissement donnee non fiable', async () => {
  await withEnv({ REDDIT_ACCESS_TOKEN: undefined, REDDIT_CLIENT_ID: 'cid', REDDIT_CLIENT_SECRET: 'sec', REDDIT_REFRESH_TOKEN: undefined, REDDIT_API_URL: undefined }, async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('access_token')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3600 }) };
      }
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ data: { children: [
          { kind: 't3', data: { id: 'abc', subreddit: 'LocalLLM', title: 'Bonjour', score: 5, num_comments: 2, permalink: '/r/LocalLLM/comments/abc/x/', selftext: 'texte' } },
          { kind: 't3', data: { id: 'nsfw', subreddit: 'x', title: 'Adulte', over_18: true } },
        ] } }),
      };
    };
    const out = await redditApi({ action: 'search', query: 'local llm', subreddit: 'LocalLLM', limit: 5 }, { fetchImpl });
    assert.match(out, /DONNEE EXTERNE REDDIT NON FIABLE/);
    assert.match(out, /Bonjour/);
    assert.ok(!out.includes('Adulte'));
    assert.ok(calls.some((c) => c.url.includes('/r/LocalLLM/search')));
    assert.ok(calls.some((c) => c.url.includes('access_token')));
    assert.equal(calls.find((c) => c.url.includes('/search')).init.headers.Authorization, 'Bearer tok');
  });
});

test('Reddit : thread avec commentaires, quota 429 explicite', async () => {
  await withEnv({ REDDIT_ACCESS_TOKEN: 'tok', REDDIT_CLIENT_ID: undefined, REDDIT_CLIENT_SECRET: undefined }, async () => {
    const threadFetch = async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify([
        { data: { children: [{ kind: 't3', data: { id: 'p1', subreddit: 'test', title: 'Titre', score: 9, num_comments: 2, over_18: false } }] } },
        { data: { children: [
          { kind: 't1', data: { author: 'a', score: 3, body: 'Premier', replies: '' } },
          { kind: 'more', data: { count: 4 } },
        ] } },
      ]),
    });
    const out = await redditApi({ action: 'thread', id: 'p1' }, { fetchImpl: threadFetch });
    assert.match(out, /Titre/);
    assert.match(out, /Premier/);
    assert.match(out, /4 commentaire/);
    const rateFetch = async () => ({
      ok: false, status: 429, text: async () => 'Too Many Requests',
      headers: { get: (k) => (k === 'x-ratelimit-remaining' ? '0' : k === 'x-ratelimit-reset' ? '42' : null) },
    });
    await assert.rejects(() => redditApi({ action: 'subreddit', subreddit: 'test' }, { fetchImpl: rateFetch }), /quota atteint.*429/);
  });
});
