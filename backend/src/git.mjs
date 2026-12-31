/**
 * Connecteurs Git :
 *  - Git local (CLI git sur le telephone via root/Termux, ou git local hote pour les tests) ;
 *  - API GitHub / GitLab (lecture depots, issues, PR/MR, fichiers, commits) avec token optionnel.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { externalFetch } from './netfix.mjs';

const execFileAsync = promisify(execFile);
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function looksLikeLocalRepo(repo) {
  try {
    return fs.existsSync(path.join(repo, '.git')) || (fs.existsSync(path.join(repo, 'HEAD')) && fs.existsSync(path.join(repo, 'objects')));
  } catch {
    return false;
  }
}

/** Execute git dans un depot local (sur l'hote ou sur le telephone via root bridge). */
export async function gitLocal(adb, repo, args, { timeout = 15000 } = {}) {
  if (!repo) throw new Error('depot git requis (parametre repo ou HEXORA_GIT_REPO)');
  const cleanArgs = (Array.isArray(args) ? args : []).map(String);
  if (looksLikeLocalRepo(repo)) {
    try {
      const { stdout, stderr } = await execFileAsync('git', ['-C', repo, ...cleanArgs], {
        timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
      });
      return (stdout + (stderr ? `\n${stderr}` : '')).trim();
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('git introuvable sur cet hote (installer git ou utiliser le mode root Termux)');
      throw new Error((e.stderr || e.message || '').toString().trim().slice(0, 1500));
    }
  }
  if (!adb || process.env.HEXORA_DEVICE_BRIDGE !== '1') throw new Error(`depot introuvable ou git local indisponible : ${repo}`);
  const cmd = `export PATH=/data/data/com.termux/files/usr/bin:$PATH; cd ${shq(repo)} && git --no-pager ${cleanArgs.map(shq).join(' ')}`;
  const out = await adb.rootShell(cmd, { timeout: timeout + 4000 });
  if (/not found|No such file or directory/i.test(out) && !/fatal:|git version/i.test(out)) {
    throw new Error(`git indisponible dans le shell root : ${out.slice(0, 300)}`);
  }
  return String(out || '').trim();
}

export async function gitClone(adb, url, dest, { timeout = 60000, depth = 0 } = {}) {
  const cleanUrl = String(url || '').trim();
  const target = String(dest || '').trim();
  if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(cleanUrl)) throw new Error('URL git invalide (https/http/ssh uniquement)');
  if (!target || target.includes('\0')) throw new Error('destination requise');
  const args = ['clone'];
  if (Number(depth) > 0) args.push('--depth', String(Math.min(100, Math.trunc(Number(depth)))));
  args.push('--', cleanUrl, target);
  if (looksLikeLocalRepo(path.dirname(target)) || fs.existsSync(path.dirname(target))) {
    try {
      const { stdout, stderr } = await execFileAsync('git', args, { timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
      return (stdout + (stderr ? `\n${stderr}` : '')).trim() || `Clone OK dans ${target}`;
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error((e.stderr || e.message || '').toString().trim().slice(0, 1500));
    }
  }
  if (!adb || process.env.HEXORA_DEVICE_BRIDGE !== '1') throw new Error('git clone necessite git local ou le pont root Android');
  const cmd = `export PATH=/data/data/com.termux/files/usr/bin:$PATH; ${['git', ...args].map(shq).join(' ')}`;
  return String(await adb.rootShell(cmd, { timeout: timeout + 5000 }) || '').trim();
}

function encPath(p) {
  return String(p || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

/** Connecteur GitHub/GitLab en lecture (repos/issues/PR/fichiers/commits). */
export async function gitRemote(opts = {}, { fetchImpl = externalFetch } = {}) {
  const provider = String(opts.provider || 'github').toLowerCase();
  const action = String(opts.action || 'repo').toLowerCase();
  const owner = String(opts.owner || '').trim();
  const repo = String(opts.repo || '').trim();
  const project = String(opts.project || '').trim() || (owner && repo ? `${owner}/${repo}` : '');
  const number = opts.number !== undefined && opts.number !== null ? String(opts.number).replace(/[^0-9]/g, '') : '';
  const ref = String(opts.ref || '').trim();
  const filePath = String(opts.path || '').trim();
  const perPage = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const token = provider === 'gitlab'
    ? (opts.token || process.env.GITLAB_TOKEN || process.env.GL_TOKEN || '')
    : (opts.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '');
  let url = '';
  const headers = { 'User-Agent': 'Hexora-Harness/1.0', Accept: 'application/json' };
  if (provider === 'github') {
    if (!owner || !repo) throw new Error('owner et repo requis pour GitHub');
    const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
    if (action === 'repo') url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    else if (action === 'issues') url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=${encodeURIComponent(opts.state || 'open')}&per_page=${perPage}`;
    else if (action === 'issue') { if (!number) throw new Error('number requis'); url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`; }
    else if (action === 'pulls') url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${encodeURIComponent(opts.state || 'open')}&per_page=${perPage}`;
    else if (action === 'pull') { if (!number) throw new Error('number requis'); url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`; }
    else if (action === 'file') { if (!filePath) throw new Error('path requis'); url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encPath(filePath)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`; }
    else if (action === 'commits') url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?per_page=${perPage}${ref ? `&sha=${encodeURIComponent(ref)}` : ''}`;
    else if (action === 'search') { if (!opts.query) throw new Error('query requis'); url = `${base}/search/repositories?q=${encodeURIComponent(opts.query)}&per_page=${perPage}`; }
    else throw new Error('action GitHub invalide (repo|issues|issue|pulls|pull|file|commits|search)');
    headers.Accept = action === 'file' ? 'application/vnd.github.raw+json' : 'application/vnd.github+json';
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (provider === 'gitlab') {
    if (!project) throw new Error('project (ou owner+repo) requis pour GitLab');
    const pid = encodeURIComponent(project);
    const base = (process.env.GITLAB_API_URL || 'https://gitlab.com/api/v4').replace(/\/+$/, '');
    if (action === 'repo') url = `${base}/projects/${pid}`;
    else if (action === 'issues') url = `${base}/projects/${pid}/issues?state=${encodeURIComponent(opts.state || 'opened')}&per_page=${perPage}`;
    else if (action === 'issue') { if (!number) throw new Error('number requis'); url = `${base}/projects/${pid}/issues/${number}`; }
    else if (action === 'pulls') url = `${base}/projects/${pid}/merge_requests?state=${encodeURIComponent(opts.state || 'opened')}&per_page=${perPage}`;
    else if (action === 'pull') { if (!number) throw new Error('number requis'); url = `${base}/projects/${pid}/merge_requests/${number}`; }
    else if (action === 'file') { if (!filePath) throw new Error('path requis'); url = `${base}/projects/${pid}/repository/files/${encodeURIComponent(filePath)}/raw?ref=${encodeURIComponent(ref || 'main')}`; }
    else if (action === 'commits') url = `${base}/projects/${pid}/repository/commits?per_page=${perPage}${ref ? `&ref_name=${encodeURIComponent(ref)}` : ''}`;
    else if (action === 'search') { if (!opts.query) throw new Error('query requis'); url = `${base}/projects?search=${encodeURIComponent(opts.query)}&per_page=${perPage}`; }
    else throw new Error('action GitLab invalide (repo|issues|issue|pulls|pull|file|commits|search)');
    if (token) headers['PRIVATE-TOKEN'] = token;
  } else {
    throw new Error('provider git distant invalide (github|gitlab)');
  }
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`Git API HTTP ${res.status} : ${text.slice(0, 300)}`);
  if (action === 'file' && !text.trim().startsWith('{') && !text.trim().startsWith('[')) return text;
  let data;
  try { data = JSON.parse(text); } catch { return text; }
  if (Array.isArray(data)) {
    return data.map((x, i) => {
      if (x.title) return `[${i + 1}] #${x.number ?? x.iid ?? '?'} ${x.title} (${x.state || ''}) ${x.html_url || x.web_url || ''}`.trim();
      if (x.commit || x.sha) return `[${i + 1}] ${x.sha ? x.sha.slice(0, 10) : (x.id || '').slice(0, 10)} ${(x.commit?.message || x.title || x.message || '').split('\n')[0]}`;
      return `[${i + 1}] ${x.full_name || x.path_with_namespace || x.name || JSON.stringify(x).slice(0, 120)}`;
    }).join('\n');
  }
  if (action === 'file' && data && typeof data === 'object') {
    if (typeof data.content === 'string' && data.encoding === 'base64') return Buffer.from(data.content, 'base64').toString('utf8');
    return JSON.stringify(data, null, 2);
  }
  return JSON.stringify(data, null, 2);
}
