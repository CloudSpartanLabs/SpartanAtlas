// Maps JSON Pointer paths to 1-based line numbers in the original JSON text,
// so every graph link can cite the exact line of the field that supports it.

export function escapePointerToken(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function pointerFrom(tokens) {
  return tokens.length === 0 ? '' : '/' + tokens.map(escapePointerToken).join('/');
}

/**
 * Parse JSON text and return { value, lines } where lines.get(pointer) is the
 * 1-based line on which the value at that JSON Pointer starts (undefined when
 * the text has no such value).
 *
 * The lines are found on demand. An inventory of 50,000 resources has several
 * million values, and a map with an entry for each of them cost more time and
 * memory than everything else that reads the file. So nothing is indexed ahead:
 * a pointer is followed token by token through the text, and where the members
 * of an object or list start is remembered (always for the large ones, such as
 * the list of resources; for the small ones only the most recently used).
 */
export function parseWithLines(text) {
  const value = JSON.parse(text); // authoritative parse and error messages
  return { value, lines: new LineIndex(text) };
}

const QUOTE = 34, BACKSLASH = 92, LBRACE = 123, RBRACE = 125, LBRACKET = 91, RBRACKET = 93, COMMA = 44;
const NEWLINE = 10, SPACE = 32, TAB = 9, RETURN = 13;
const LARGE_MEMBERS = 32; // an object or list with more members than this, or longer than LARGE_CHARS, is remembered for good
const LARGE_CHARS = 8192;
const RECENT_KEPT = 2048; // how many small ones are remembered; a caller walks the file roughly in order

class LineIndex {
  #text;
  #root = null; // { at, line } of the top value
  #large = new Map(); // Map(offset -> members)
  #recent = new Map(); // the same for small objects and lists, most recently used last

  constructor(text) { this.#text = text; }

  /** The 1-based line on which the value at this JSON Pointer starts, or undefined. */
  get(pointer) {
    const text = this.#text;
    if (this.#root === null) {
      let at = 0; let line = 1;
      for (; at < text.length; at++) { const c = text.charCodeAt(at); if (c === NEWLINE) line++; else if (c !== SPACE && c !== TAB && c !== RETURN) break; }
      this.#root = { at, line };
    }
    let { at, line } = this.#root;
    if (pointer === '') return line;
    if (pointer.charCodeAt(0) !== 47) return undefined;
    for (let from = 1; ;) {
      const next = pointer.indexOf('/', from);
      const token = next === -1 ? pointer.slice(from) : pointer.slice(from, next);
      const members = this.#members(at, line);
      if (members === null) return undefined; // not an object or a list: nothing below it
      let n = -1;
      if (members.names === null) {
        // A list: the token is the index as JSON Pointer writes it, without leading zeros.
        if (token.length > 0 && token.length < 10 && /^(0|[1-9]\d*)$/.test(token) && Number(token) * 2 < members.where.length) n = Number(token);
      } else if (members.byName) {
        n = members.byName.get(token) ?? -1;
      } else {
        n = members.names.lastIndexOf(token); // when a name is repeated the last one counts, as for JSON.parse
      }
      if (n === -1) return undefined;
      at = members.where[n * 2];
      line = members.where[n * 2 + 1];
      if (next === -1) return line;
      from = next + 1;
    }
  }

  /** Where each member of the object or list at `at` starts: { names (null for a list), where: [offset, line, ...] }, or null for any other value. */
  #members(at, line) {
    const first = this.#text.charCodeAt(at);
    if (first !== LBRACE && first !== LBRACKET) return null;
    const kept = this.#large.get(at);
    if (kept) return kept;
    let members = this.#recent.get(at);
    if (members) { this.#recent.delete(at); this.#recent.set(at, members); return members; }
    members = membersOf(this.#text, at, line);
    if (members.where.length > LARGE_MEMBERS * 2 || members.end - at > LARGE_CHARS) {
      if (members.names) members.byName = new Map(members.names.map((name, i) => [name, i]));
      this.#large.set(at, members);
    } else {
      if (this.#recent.size >= RECENT_KEPT) this.#recent.delete(this.#recent.keys().next().value);
      this.#recent.set(at, members);
    }
    return members;
  }
}

/**
 * Where each member of the object or list at `start` begins. The text is known
 * to be valid JSON: JSON.parse has accepted it. Member names are kept as JSON
 * Pointer tokens ("~" and "/" escaped), ready to compare with a pointer.
 */
function membersOf(text, start, startLine) {
  let i = start;
  let line = startLine;
  const end = text.length;
  const ws = () => {
    for (; i < end; i++) {
      const c = text.charCodeAt(i);
      if (c === NEWLINE) line++;
      else if (c !== SPACE && c !== TAB && c !== RETURN) break;
    }
  };
  /** Move past the string that starts at i. A JSON string holds no raw line break. */
  const skipString = () => {
    i++; // opening quote
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === QUOTE) break;
      i += c === BACKSLASH ? 2 : 1;
    }
    i++;
  };
  /** Move past the value that starts at i. */
  const skip = () => {
    const first = text.charCodeAt(i);
    if (first === QUOTE) { skipString(); return; }
    if (first !== LBRACE && first !== LBRACKET) {
      for (; i < end; i++) { const c = text.charCodeAt(i); if (c === COMMA || c === RBRACKET || c === RBRACE || c === SPACE || c === NEWLINE || c === TAB || c === RETURN) break; }
      return;
    }
    let open = 0;
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === QUOTE) { skipString(); continue; }
      if (c === NEWLINE) line++;
      else if (c === LBRACE || c === LBRACKET) open++;
      else if (c === RBRACE || c === RBRACKET) { if (--open === 0) { i++; return; } }
      i++;
    }
  };

  const object = text.charCodeAt(i) === LBRACE;
  const names = object ? [] : null;
  const where = [];
  i++; ws();
  const close = object ? RBRACE : RBRACKET;
  if (text.charCodeAt(i) !== close) {
    for (;;) {
      ws();
      if (object) {
        const from = i;
        skipString();
        const raw = text.slice(from + 1, i - 1);
        names.push(escapePointerToken(raw.includes('\\') ? JSON.parse(text.slice(from, i)) : raw));
        ws(); i++; // colon
        ws();
      }
      where.push(i, line);
      skip();
      ws();
      if (text.charCodeAt(i) === COMMA) { i++; continue; }
      break;
    }
  }
  return { names, where, end: i + 1, byName: null };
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
