// Ne retenir que le préfixe ambigu d'une balise entre deux fragments.
export function localOutput() {
  let pending = '';
  let depth = 0;
  return {
    push(text) {
      const input = pending + text;
      pending = '';
      let visible = '';
      for (let i = 0; i < input.length;) {
        const pos = input.indexOf('<', i);
        if (!depth) visible += input.slice(i, pos < 0 ? input.length : pos);
        if (pos < 0) break;
        const tag = input.slice(pos, pos + 8).toLowerCase();
        if (tag.startsWith('<think>')) {
          depth++;
          i = pos + 7;
        } else if (tag === '</think>') {
          if (!depth) throw new Error('Balise de réflexion inattendue');
          depth--;
          i = pos + 8;
        } else if ('<think>'.startsWith(tag) || '</think>'.startsWith(tag)) {
          pending = input.slice(pos);
          break;
        } else {
          if (!depth) visible += '<';
          i = pos + 1;
        }
      }
      return visible;
    },
    finish() {
      if (depth) throw new Error('Bloc de réflexion incomplet');
      return pending;
    },
  };
}
