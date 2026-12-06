// Content-Security-Policy for pages that run a script of their own. The policy names
// each inline script by its SHA-256, so nothing else can run: not a script that came in
// through inventory text, and no inline event handler. A <script type="application/json">
// block is data, not a script, and needs no entry.

import { createHash } from 'node:crypto';

/** The CSP source for one inline script: 'sha256-…' over the exact text between its tags. */
export const scriptHash = (body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const RUNS = /^(?:|module|(?:text|application)\/(?:javascript|ecmascript))$/i;

/**
 * The hash sources of every inline script of a page that a browser would run, in page
 * order, each once. Throws when a script is loaded from somewhere (src=): such a page
 * cannot be allowed by hashes, and no page written here should have one.
 */
export function inlineScriptHashes(html) {
  const out = [];
  for (const m of html.matchAll(SCRIPT)) {
    const attrs = m[1] ?? '';
    if (/\ssrc\s*=/i.test(attrs)) throw new Error('A page must not load a script from a file or an address.');
    const type = /\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!RUNS.test((type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim())) continue;
    const h = scriptHash(m[2]);
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

/** `script-src` with the hashes of the page's own inline scripts ('none' when it has no script). */
export const scriptSrcOf = (html) => { const h = inlineScriptHashes(html); return `script-src ${h.length ? h.join(' ') : "'none'"}`; };
