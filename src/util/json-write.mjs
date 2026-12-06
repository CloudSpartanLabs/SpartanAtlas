// Writes a value as indented JSON to a file, piece by piece. The bytes are exactly
// those of JSON.stringify(value, null, 2) followed by a line break.
//
// Why not JSON.stringify: it builds the whole text as one string. For the graph or the
// JSON export of a very large inventory that is several hundred megabytes held in memory
// at once, and past the longest string the JavaScript engine allows (about 500 million
// characters) it fails with "Invalid string length". Here only one small part is text at
// any moment, so the size of the file is limited by the disk, not by that.

import { openSync, writeSync, closeSync } from 'node:fs';

const INDENT = '  ';
const SPLIT_DEPTH = 3; // objects and lists are opened this deep; what is below is written in one piece
const FLUSH_CHARS = 1 << 20;

const plain = (v) => v !== null && typeof v === 'object' && typeof v.toJSON !== 'function';

/** The pieces of JSON.stringify(value, null, 2), in order. */
export function* jsonPieces(value, depth = 0) {
  if (!plain(value) || depth >= SPLIT_DEPTH) {
    const text = JSON.stringify(value, null, 2);
    // Nested lines move right by the depth they are written at. A JSON string holds no raw line break.
    yield text === undefined ? undefined : depth === 0 ? text : text.replaceAll('\n', `\n${INDENT.repeat(depth)}`);
    return;
  }
  const pad = INDENT.repeat(depth + 1);
  const isList = Array.isArray(value);
  let any = false;
  const keys = isList ? value.keys() : Object.keys(value);
  for (const key of keys) {
    let first = true;
    for (const piece of jsonPieces(value[key], depth + 1)) {
      let text = piece;
      if (first) {
        first = false;
        // As JSON.stringify does: in an object a value that has no JSON form is left out, in a list it is null.
        if (text === undefined) { if (!isList) break; text = 'null'; }
        yield `${any ? ',' : isList ? '[' : '{'}\n${pad}${isList ? '' : `${JSON.stringify(key)}: `}`;
        any = true;
      }
      yield text;
    }
  }
  yield any ? `\n${INDENT.repeat(depth)}${isList ? ']' : '}'}` : isList ? '[]' : '{}';
}

/** Write JSON.stringify(value, null, 2) + "\n" to `path` without building it as one string. */
export function writeJsonFile(path, value) {
  const fd = openSync(path, 'w');
  try {
    let held = [];
    let size = 0;
    const flush = () => { if (held.length) writeSync(fd, held.join('')); held = []; size = 0; };
    for (const piece of jsonPieces(value)) {
      if (piece === undefined) continue; // a top value with no JSON form: JSON.stringify gives undefined, nothing to write
      held.push(piece);
      size += piece.length;
      if (size >= FLUSH_CHARS) flush();
    }
    held.push('\n');
    flush();
  } finally {
    closeSync(fd);
  }
}
