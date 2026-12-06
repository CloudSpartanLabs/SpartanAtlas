// What this program prints goes to a terminal, and names in an inventory are not
// ours: a name can hold an escape sequence that clears the screen, changes colours or
// the window title, or a carriage return that overwrites the line before it.

// C0 controls except line feed and tab, DEL, the C1 controls, and the two Unicode line separators.
// (Built from code points, so this file itself holds no control character.)
const RANGES = [[0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029]];
const CONTROL = new RegExp(`[${RANGES.map(([from, to]) => `${String.fromCodePoint(from)}-${String.fromCodePoint(to)}`).join('')}]`, 'g');

/**
 * Text that is safe to print: every control character is written out as \uXXXX, so it
 * is seen and does nothing. Line feeds and tabs stay. JSON stays the same JSON: inside
 * a JSON string \uXXXX is that character, and JSON never has a control character anywhere else.
 */
export function terminalSafe(text) {
  return typeof text === 'string' ? text.replace(CONTROL, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) : text;
}

/** Make every string written to these streams safe to print. Bytes (a Buffer) pass unchanged. */
export function guardTerminal(streams = [process.stdout, process.stderr]) {
  for (const stream of streams) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => write(terminalSafe(chunk), ...rest);
  }
}
