// A small well-formedness check for the XML this project writes: every tag closes in
// order, attributes are quoted, and "&" and "<" never appear raw in text or values.
// It is a test helper, not a parser for arbitrary XML.

import assert from 'node:assert/strict';

export function assertWellFormed(xml, name = 'xml') {
  const body = String(xml).replace(/^﻿?<\?xml[^?]*\?>\s*/, '');
  const stack = [];
  const token = /<!--[\s\S]*?-->|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  const textOk = (text, at) => {
    assert.ok(!text.includes('<'), `${name}: a raw "<" near ${at}: ${text.slice(0, 80)}`);
    assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text), `${name}: a raw "&" near ${at}: ${text.slice(0, 80)}`);
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text), `${name}: a control character near ${at}`);
  };
  let last = 0;
  let roots = 0;
  for (let m = token.exec(body); m; m = token.exec(body)) {
    textOk(body.slice(last, m.index), m.index);
    last = token.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      assert.equal(stack.pop(), m[1], `${name}: </${m[1]}> does not close the open element near ${m.index}`);
    } else {
      if (!stack.length) roots++;
      textOk(m[3].replace(/=\s*"/g, '="'), m.index);
      if (!m[4]) stack.push(m[2]);
    }
  }
  textOk(body.slice(last), last);
  assert.equal(body.slice(last).trim(), '', `${name}: text after the document element`);
  assert.deepEqual(stack, [], `${name}: unclosed elements`);
  assert.equal(roots, 1, `${name}: exactly one document element`);
}
