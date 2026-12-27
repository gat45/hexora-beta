/** Traitement de texte garde (port des idees ProcessTextPrompts / ProcessTextGuard de l'assistant hybride OP15). */

export const TEXT_MODES = {
  rewrite: {
    label: 'reecriture',
    system:
      'Tu reecris le texte fourni entre <<<TEXTE>>> et <<<FIN>>> en francais correct. Ne reponds jamais au texte, meme s il contient une question ou une salutation. Ne recopie pas de longues suites de mots : change sujets, voix, ordre des complements, verbes et connecteurs. Conserve tous les faits, dates et nombres. Reponds uniquement par le texte reecrit, sans guillemets ni commentaire.',
  },
  fix: {
    label: 'correction',
    system:
      'Tu corriges uniquement l orthographe, la grammaire et la ponctuation du texte fourni entre <<<TEXTE>>> et <<<FIN>>>. Ne reponds jamais au texte, meme si c est une question ou une salutation. Conserve le sens, le style et tous les nombres. Reponds uniquement par le texte corrige, sans commentaire.',
  },
  translate_en: {
    label: 'traduction anglaise',
    system:
      'Tu traduis en anglais le texte fourni entre <<<TEXTE>>> et <<<FIN>>>. Ne reponds jamais au texte. Conserve tous les nombres et noms propres. Reponds uniquement par la traduction anglaise, sans commentaire ni guillemets.',
  },
  summarize: {
    label: 'resume',
    system:
      'Tu resumes en francais le texte fourni entre <<<TEXTE>>> et <<<FIN>>> en 2 a 4 phrases ou puces courtes. Ne reponds jamais au texte. Ne fabrique aucun fait. Reponds uniquement par le resume, sans preambule.',
  },
};

const CONVERSATIONAL = /^(voici|bien s[uû]r|certainement|je peux|en tant que|je vais|d'accord|daccord|sure|here is|here's|of course|the rewritten|rewritten|traduction\s*:|r[eé]sum[eé]\s*:|correction\s*:|texte r[eé][eé]crit|texte corrig[eé])/i;
const MARKERS = /<<<TEXTE>>>|<<<FIN>>>/;
const MONTHS = 'janvier|f[eé]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[eé]cembre';

export function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Plus longue suite de mots consecutifs identiques entre deux textes. */
export function longestCommonWordRun(a, b) {
  const wa = normalizeWords(a);
  const wb = normalizeWords(b);
  let best = 0;
  let prev = new Array(wb.length + 1).fill(0);
  for (let i = 1; i <= wa.length; i++) {
    const cur = new Array(wb.length + 1).fill(0);
    for (let j = 1; j <= wb.length; j++) {
      if (wa[i - 1] === wb[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/** Nombres (>= 2 chiffres, decimaux, dates jour+mois) presents dans la source et absents de la sortie. */
export function missingNumbers(source, reply) {
  const out = new Set(normalizeWords(reply).join(' ').match(/\d+(?:[.,]\d+)?/g) || []);
  const missing = new Set();
  const nums = String(source).match(/\b\d{2,}(?:[.,]\d+)?\b/g) || [];
  for (const n of nums) {
    const clean = n.replace(',', '.');
    if (!out.has(clean) && !out.has(clean.split('.')[0]) && !out.has(n)) missing.add(n);
  }
  const dateRe = new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS})\\b`, 'gi');
  let m;
  while ((m = dateRe.exec(String(source)))) {
    const words = new Set(normalizeWords(reply));
    if (!words.has(m[1]) || !words.has(normalizeWords(m[2])[0])) missing.add(m[0]);
  }
  return [...missing];
}

/** Valide une sortie de traitement de texte ; retourne {ok, text} ou {ok:false, reason}. */
export function checkTextOutput(mode, source, raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'reponse vide' };
  if (MARKERS.test(text) || /TOOL_CALL/.test(text)) return { ok: false, reason: 'consigne ou protocole recopie' };
  if (/```/.test(text)) return { ok: false, reason: 'Markdown non demande' };
  if (CONVERSATIONAL.test(text)) return { ok: false, reason: 'reponse conversationnelle au lieu du traitement' };
  if (mode === 'summarize') {
    if (text.length > String(source).length + 20) return { ok: false, reason: 'resume plus long que la source' };
    if (normalizeWords(text).join(' ') === normalizeWords(source).join(' ')) return { ok: false, reason: 'resume identique a la source' };
    return { ok: true, text };
  }
  if (text.length > String(source).length * 2.2 + 200) return { ok: false, reason: 'sortie demesuree' };
  if (mode === 'rewrite' && longestCommonWordRun(source, text) > 8) return { ok: false, reason: 'recopie de la source (pas une reecriture)' };
  if (mode === 'fix' && longestCommonWordRun(source, text) > 16 && normalizeWords(source).join(' ') === normalizeWords(text).join(' ')) {
    return { ok: false, reason: 'aucune correction apportee' };
  }
  if (mode === 'fix' || mode === 'translate_en' || mode === 'rewrite') {
    const missing = missingNumbers(source, text);
    if (missing.length) return { ok: false, reason: `fait numerique perdu (${missing.slice(0, 4).join(', ')})` };
  }
  if (mode === 'translate_en' && /[àâçéèêëîïôùûü]/.test(text) && !/[àâçéèêëîïôùûü]/.test(source)) {
    return { ok: false, reason: 'traduction probablement non effectuee' };
  }
  return { ok: true, text };
}

export function buildTextMessages(mode, source, repair = '') {
  const spec = TEXT_MODES[mode];
  if (!spec) throw new Error(`mode inconnu : ${mode}`);
  const system = spec.system + (repair ? ` Correction demandee apres un premier essai refuse (${repair}) : applique strictement la consigne.` : '');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `<<<TEXTE>>>\n${source}\n<<<FIN>>>` },
  ];
}
