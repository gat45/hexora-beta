import { randomUUID } from 'node:crypto';
import { complete as defaultComplete, loadProviders } from './providers.mjs';
import { searchMemory } from './tools.mjs';

const PENDING_TTL_MS = 120_000;
const MAX_STEPS = 12;

/**
 * Agent loop backend :
 * - sessions persistantes (messages au format OpenAI + pending) ;
 * - boucle modele -> outils -> modele bornee ;
 * - toute action sensible est suspendue a une confirmation explicite (reprise SSE apres decision) ;
 * - memoire locale injectee dans le contexte.
 */
export class Agent {
  constructor({ store, tools, completeImpl = defaultComplete, maxSteps = MAX_STEPS }) {
    this.store = store;
    this.tools = tools;
    this.completeImpl = completeImpl;
    this.maxSteps = maxSteps;
  }

  sessions() {
    return this.store.read('sessions', {});
  }

  saveSessions(all) {
    this.store.write('sessions', all);
  }

  save(session) {
    session.updatedAt = Date.now();
    const all = this.sessions();
    all[session.id] = session;
    this.saveSessions(all);
  }

  listSessions() {
    return Object.values(this.sessions())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        provider: s.provider,
        updatedAt: s.updatedAt,
        messageCount: s.messages.length,
        pending: Boolean(s.pending),
      }));
  }

  getSession(id) {
    return this.sessions()[id] || null;
  }

  createSession({ title = 'Nouvelle conversation', provider = 'qwen4' } = {}) {
    const providers = loadProviders(this.store);
    const session = {
      id: `s_${randomUUID().slice(0, 8)}`,
      title,
      provider: providers[provider] ? provider : 'qwen4',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      pending: null,
    };
    this.save(session);
    return session;
  }

  deleteSession(id) {
    const all = this.sessions();
    if (!all[id]) return false;
    delete all[id];
    this.saveSessions(all);
    return true;
  }

  setModel(sessionId, provider) {
    const session = this.getSession(sessionId);
    const providers = loadProviders(this.store);
    if (!session || !providers[provider]) return false;
    session.provider = provider;
    this.save(session);
    return true;
  }

  buildMessages(session) {
    const messages = [];
    messages.push({
      role: 'system',
      content:
        'Tu es Hexora Harness, agent Android autonome. Tu reponds en francais, concis. ' +
        'Utilise les outils disponibles pour agir sur le telephone (lire l\'ecran avec android_ui avant de taper) ' +
        'ou la memoire. Les actions sensibles demandent une confirmation a l\'utilisateur.',
    });
    const lastUser = [...session.messages].reverse().find((m) => m.role === 'user')?.content || '';
    const hits = searchMemory(this.store.read('memory', []), lastUser).slice(0, 5);
    if (hits.length) {
      messages.push({
        role: 'system',
        content: 'Memoire locale pertinente :\n' + hits.map((h) => `- ${h.text}`).join('\n'),
      });
    }
    for (const m of session.messages) {
      const clean = { role: m.role, content: m.content ?? '' };
      if (m.tool_calls) clean.tool_calls = m.tool_calls;
      if (m.tool_call_id) clean.tool_call_id = m.tool_call_id;
      messages.push(clean);
    }
    return messages;
  }

  /** Envoie un message utilisateur et diffuse les evenements SSE. Retourne l'id de session. */
  async runMessage(sessionId, text, emit, opts = {}) {
    let session = sessionId ? this.getSession(sessionId) : null;
    if (!session) session = this.createSession({ provider: opts.provider });
    if (opts.provider) this.setModel(session.id, opts.provider);
    session = this.getSession(session.id);

    const clean = String(text ?? '').trim();
    if (!clean) {
      emit({ type: 'error', message: 'Message vide.' });
      return session.id;
    }
    if (session.pending) {
      if (/^(confirmer|oui|ok)$/i.test(clean)) {
        await this.confirm(session.id, true, emit);
        return session.id;
      }
      if (/^(annuler|non)$/i.test(clean)) {
        await this.confirm(session.id, false, emit);
        return session.id;
      }
      emit({ type: 'error', message: 'Une action est en attente de confirmation. Reponds Confirmer ou Annuler.' });
      return session.id;
    }

    session.messages.push({ role: 'user', content: clean });
    if (!session.title || session.title === 'Nouvelle conversation') session.title = clean.slice(0, 48);
    this.save(session);
    emit({ type: 'session', id: session.id, title: session.title, provider: session.provider });
    await this.loop(session, emit);
    return session.id;
  }

  /** Confirme ou annule l'action en attente, puis reprend la boucle (meme flux SSE). */
  async confirm(sessionId, approve, emit) {
    const session = this.getSession(sessionId);
    if (!session) {
      emit({ type: 'error', message: 'Session introuvable.' });
      return;
    }
    const pending = session.pending;
    if (!pending) {
      emit({ type: 'error', message: 'Aucune action en attente.' });
      return;
    }
    session.pending = null;
    const call = pending.call;
    const expired = Date.now() > pending.expiresAt;
    if (!approve || expired) {
      const msg = expired ? 'Action expiree (annulee).' : "Action annulee par l'utilisateur.";
      session.messages.push({ role: 'tool', tool_call_id: call.id, content: msg });
      this.save(session);
      emit({ type: 'tool_end', id: call.id, toolId: call.toolId, ok: false, cancelled: true, text: msg, durationMs: 0 });
    } else {
      emit({ type: 'tool_start', id: call.id, toolId: call.toolId, args: call.args, approved: true });
      const result = await this.tools.execute(call.toolId, call.args, { sessionId: session.id });
      session.messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: result.ok ? result.text : `ERREUR: ${result.text}`,
      });
      this.save(session);
      emit({ type: 'tool_end', id: call.id, toolId: call.toolId, ok: result.ok, text: result.text, durationMs: result.durationMs });
    }
    const state = await this.processCalls(session, pending.remaining || [], emit);
    this.save(session);
    if (state === 'paused') return;
    await this.loop(session, emit);
  }

  async processCalls(session, calls, emit) {
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const tool = this.tools.get(call.toolId);
      emit({ type: 'tool_start', id: call.id, toolId: call.toolId, args: call.args });
      if (tool?.confirm) {
        session.pending = {
          call,
          remaining: calls.slice(i + 1),
          description: this.tools.describe(call.toolId, call.args),
          expiresAt: Date.now() + PENDING_TTL_MS,
        };
        this.save(session);
        emit({
          type: 'confirmation',
          id: call.id,
          toolId: call.toolId,
          args: call.args,
          description: session.pending.description,
          expiresAt: session.pending.expiresAt,
        });
        return 'paused';
      }
      const result = await this.tools.execute(call.toolId, call.args, { sessionId: session.id });
      session.messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: result.ok ? result.text : `ERREUR: ${result.text}`,
      });
      emit({ type: 'tool_end', id: call.id, toolId: call.toolId, ok: result.ok, text: result.text, durationMs: result.durationMs });
    }
    return 'continue';
  }

  async loop(session, emit) {
    const providers = loadProviders(this.store);
    const provider = providers[session.provider] || providers.qwen4;
    for (let step = 0; step < this.maxSteps; step++) {
      const tools = await this.tools.availableForModel();
      const messages = this.buildMessages(session);
      let streamed = '';
      let result;
      try {
        result = await this.completeImpl(provider, messages, tools, (delta) => {
          streamed += delta;
          emit({ type: 'text', text: delta });
        });
      } catch (e) {
        emit({ type: 'error', message: `Erreur moteur (${session.provider}) : ${e.message}` });
        this.save(session);
        return;
      }
      const calls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
      if (calls.length) {
        session.messages.push({
          role: 'assistant',
          content: result.content || '',
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.toolId, arguments: JSON.stringify(c.args || {}) },
          })),
        });
        const state = await this.processCalls(session, calls, emit);
        this.save(session);
        if (state === 'paused') return;
        continue;
      }
      const text = result.content || streamed || 'Reponse vide';
      session.messages.push({ role: 'assistant', content: text });
      this.save(session);
      emit({ type: 'done', message: text, tokensPerSecond: result.tokensPerSecond || null, usage: result.usage || null });
      return;
    }
    emit({ type: 'error', message: `Plafond de ${this.maxSteps} etapes atteint sans reponse finale.` });
    this.save(session);
  }
}
