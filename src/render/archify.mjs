// Runs the official Archify CLI (pinned in scripts/setup.mjs) and applies the two
// SpartanAtlas additions to its output: official provider icons, the project mark
// and the viewer adjustments in viewer.mjs.

import { execFileSync, spawn } from 'node:child_process';
import { childEnv } from '../util/child-env.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adjustViewer } from './viewer.mjs';
import { injectMarkers, addMarkerList } from './diagram-findings.mjs';
import { scriptSrcOf } from './csp.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ARCHIFY_PIN = { version: '3.3.4', tag: 'v3.3.4', commit: '0bca221f87be336615c56f1e93dcb16a038e5ec7', repo: 'https://github.com/tt-a1i/archify' };

export function archifyPath() {
  const fromEnv = process.env.SPARTANATLAS_ARCHIFY;
  if (fromEnv) return resolve(fromEnv);
  return join(REPO_ROOT, 'vendor', 'archify', 'archify', 'bin', 'archify.mjs');
}

export function runArchify(args, { allowFailure = false } = {}) {
  const bin = archifyPath();
  if (!existsSync(bin)) {
    const e = new Error(`Archify was not found at ${bin}. Run "npm run setup" first, or set SPARTANATLAS_ARCHIFY to archify/bin/archify.mjs.`);
    e.code = 'SPARTANATLAS_NO_ARCHIFY';
    throw e;
  }
  try {
    const stdout = execFileSync(process.execPath, [bin, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      // Keep rendering offline: Archify otherwise checks for its own updates.
      env: childEnv({ ARCHIFY_UPDATE_CHECK_DISABLED: '1' }),
    });
    return { ok: true, stdout };
  } catch (err) {
    if (allowFailure) return { ok: false, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
    const e = new Error(`archify ${args[0]} failed:\n${err.stdout ?? ''}${err.stderr ?? ''}`.trim());
    e.code = 'SPARTANATLAS_ARCHIFY_FAILED';
    throw e;
  }
}

const MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * The same call as runArchify, without blocking, so several diagrams can be laid out
 * at once. Same arguments, same environment, same results and the same errors.
 * `signal` (an AbortSignal) stops the engine: the promise then rejects with code
 * SPARTANATLAS_ARCHIFY_STOPPED.
 */
export function runArchifyAsync(args, { allowFailure = false, signal } = {}) {
  const bin = archifyPath();
  if (!existsSync(bin)) {
    const e = new Error(`Archify was not found at ${bin}. Run "npm run setup" first, or set SPARTANATLAS_ARCHIFY to archify/bin/archify.mjs.`);
    e.code = 'SPARTANATLAS_NO_ARCHIFY';
    return Promise.reject(e);
  }
  return new Promise((done, failed) => {
    const stopped = () => { const e = new Error(`archify ${args[0]} was stopped.`); e.code = 'SPARTANATLAS_ARCHIFY_STOPPED'; return e; };
    if (signal?.aborted) { failed(stopped()); return; }
    const child = spawn(process.execPath, [bin, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Keep rendering offline: Archify otherwise checks for its own updates.
      env: childEnv({ ARCHIFY_UPDATE_CHECK_DISABLED: '1' }),
    });
    const out = []; const err = []; let size = 0; let over = false; let settled = false;
    const take = (list) => (chunk) => { size += chunk.length; if (size > MAX_OUTPUT) { over = true; child.kill('SIGKILL'); } else list.push(chunk); };
    child.stdout.on('data', take(out));
    child.stderr.on('data', take(err));
    const stop = () => { child.kill('SIGTERM'); };
    signal?.addEventListener('abort', stop, { once: true });
    const finish = (status, spawnError) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', stop);
      const stdout = Buffer.concat(out).toString('utf8'); const stderr = Buffer.concat(err).toString('utf8');
      if (signal?.aborted) { failed(stopped()); return; }
      if (status === 0 && !spawnError && !over) { done({ ok: true, stdout }); return; }
      if (allowFailure) { done({ ok: false, stdout, stderr }); return; }
      const e = new Error(`archify ${args[0]} failed:\n${stdout}${stderr}`.trim());
      e.code = 'SPARTANATLAS_ARCHIFY_FAILED';
      failed(e);
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (status) => finish(status, null));
  });
}

const SIGIL = /<g aria-hidden="true" data-semantic-sigil="[^"]*" class="[^"]*" transform="translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)">[\s\S]*?<\/g>/;
export const ICON_SIZE = 20;

/**
 * Replace Archify's generic corner symbol with the official icon for every
 * component that has one. Components without an icon keep Archify's symbol and
 * their readable type label. Returns { html, replaced: Set<componentId> }.
 */
export function injectIcons(html, iconsByComponent) {
  const replaced = new Set();
  let out = html;
  for (const [cid, { svg, title }] of iconsByComponent) {
    const open = new RegExp(`<g id="node-${cid}" `, 'g');
    let m;
    const positions = [];
    while ((m = open.exec(out))) positions.push(m.index);
    for (const pos of positions.reverse()) {
      const head = out.slice(0, pos);
      const tail = out.slice(pos);
      const sm = SIGIL.exec(tail);
      // Only accept a symbol that belongs to this node (before the next node group).
      const next = tail.indexOf('<g id="node-', 1);
      if (!sm || (next !== -1 && sm.index > next)) continue;
      const [x, y] = [Number(sm[1]), Number(sm[2])];
      const href = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
      const image = `<image data-spartanatlas-icon="${title.replace(/"/g, '&quot;')}" aria-hidden="true" x="${x}" y="${y}" width="${ICON_SIZE}" height="${ICON_SIZE}" preserveAspectRatio="xMidYMid meet" href="${href}"/>`;
      out = head + tail.slice(0, sm.index) + image + tail.slice(sm.index + sm[0].length);
      replaced.add(cid);
    }
  }
  return { html: out, replaced };
}

/** Add the SpartanAtlas mark as the page icon and record the generator. */
export function brandPage(html, { pngPath, generator, description }) {
  let out = html.replace(/<link rel="icon"[^>]*>/gi, '');
  const tags = [];
  if (pngPath && existsSync(pngPath)) {
    tags.push(`<link rel="icon" type="image/png" href="data:image/png;base64,${readFileSync(pngPath).toString('base64')}">`);
  }
  tags.push(`<meta name="generator" content="${generator}">`);
  if (description && !/<meta name="description"/i.test(out)) {
    tags.push(`<meta name="description" content="${description.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`);
  }
  return out.replace(/<head>/i, `<head>\n${tags.join('\n')}`);
}

/**
 * @param o.markersByComponent optional Map component id -> security marker, drawn on the resource
 * @param o.markerEntries      optional [{ name, typeLabel, href, marker }] listed beside the diagram
 * @param o.profile            optional provider profile for the marker wording (the default provider's when left out)
 */
/**
 * Give a rendered page a Content-Security-Policy, as every other page has. The engine's
 * output is not edited: one <meta> is added to the head, after everything else is in
 * place, naming each inline script of the page by its SHA-256. Nothing may be loaded
 * from anywhere. The page embeds its fonts and pictures (data:) and makes its picture
 * downloads in memory (blob:), so those two are allowed for fonts and images only.
 */
export function withPolicy(html) {
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; ${scriptSrcOf(html)}`;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const at = /<meta charset="[^"]*">/i.exec(html);
  if (!at) { const e = new Error('The rendered page has no <meta charset>, so its content security policy cannot be placed.'); e.code = 'SPARTANATLAS_ARCHIFY_CHECK_FAILED'; throw e; }
  return `${html.slice(0, at.index + at[0].length)}\n${meta}${html.slice(at.index + at[0].length)}`;
}

export async function renderWithArchify({ irPath, htmlPath, iconsByComponent, brandPng, generator, description, backLink, markersByComponent = null, markerEntries = [], profile, signal }) {
  const validate = await runArchifyAsync(['validate', 'architecture', irPath, '--quality', 'showcase', '--json'], { allowFailure: true, signal });
  if (!validate.ok) {
    const e = new Error(`Archify rejected the diagram input:\n${validate.stdout}${validate.stderr ?? ''}`);
    e.code = 'SPARTANATLAS_ARCHIFY_INVALID';
    throw e;
  }
  await runArchifyAsync(['render', 'architecture', irPath, htmlPath, '--quality', 'showcase'], { signal });
  const rendered = readFileSync(htmlPath, 'utf8');
  const { html: withIcons, replaced } = injectIcons(rendered, iconsByComponent);
  // Without markers the page is exactly what it was before markers existed.
  const withMarkers = markersByComponent?.size ? addMarkerList(injectMarkers(withIcons, markersByComponent, profile).html, markerEntries, profile) : withIcons;
  writeFileSync(htmlPath, withPolicy(adjustViewer(brandPage(withMarkers, { pngPath: brandPng, generator, description }), { backLink })));
  const check = await runArchifyAsync(['check', htmlPath, '--json'], { allowFailure: true, signal });
  let report = null;
  try { report = JSON.parse(check.stdout); } catch { /* reported below */ }
  if (!check.ok || !report?.ok) {
    const e = new Error(`Archify output check failed for ${htmlPath}:\n${check.stdout}`);
    e.code = 'SPARTANATLAS_ARCHIFY_CHECK_FAILED';
    throw e;
  }
  return { replaced, check: report };
}
