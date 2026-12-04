// Maps JSON Pointer paths to 1-based line numbers in the original JSON text,
// so every graph link can cite the exact line of the field that supports it.

export function escapePointerToken(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function pointerFrom(tokens) {
  return tokens.length === 0 ? '' : '/' + tokens.map(escapePointerToken).join('/');
}

/**
 * Parse JSON text and return { value, lines } where lines is a Map from
 * JSON Pointer to the 1-based line on which that value starts.
 */
export function parseWithLines(text) {
  const value = JSON.parse(text); // authoritative parse and error messages
  const lines = new Map();
  let i = 0;
  let line = 1;

  const ws = () => {
    while (i < text.length) {
      const c = text[i];
      if (c === '\n') { line++; i++; }
      else if (c === ' ' || c === '\t' || c === '\r') i++;
      else break;
    }
  };
  const str = () => {
    const start = i;
    i++; // opening quote
    while (text[i] !== '"') {
      if (text[i] === '\\') i++;
      i++;
    }
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const val = (tokens) => {
    ws();
    lines.set(pointerFrom(tokens), line);
    const c = text[i];
    if (c === '{') {
      i++; ws();
      if (text[i] === '}') { i++; return; }
      for (;;) {
        ws();
        const key = str();
        ws(); i++; // colon
        val([...tokens, key]);
        ws();
        if (text[i] === ',') { i++; continue; }
        i++; return; // closing brace
      }
    }
    if (c === '[') {
      i++; ws();
      if (text[i] === ']') { i++; return; }
      for (let n = 0; ; n++) {
        val([...tokens, n]);
        ws();
        if (text[i] === ',') { i++; continue; }
        i++; return;
      }
    }
    if (c === '"') { str(); return; }
    while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
  };
  val([]);
  return { value, lines };
}

/** Render a pointer like /resources/0/properties/a/0/id as properties.a[0].id relative to a prefix. */
export function fieldPath(tokens) {
  let out = '';
  for (const t of tokens) {
    if (typeof t === 'number') out += `[${t}]`;
    else out += (out ? '.' : '') + t;
  }
  return out;
}
