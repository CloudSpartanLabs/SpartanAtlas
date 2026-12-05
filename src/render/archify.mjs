// Runs the official Archify CLI (pinned in scripts/setup.mjs) and applies the two
// SpartanAtlas additions to its output: official provider icons, the project mark
// and the viewer adjustments in viewer.mjs.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adjustViewer } from './viewer.mjs';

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
      env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: '1' },
    });
    return { ok: true, stdout };
  } catch (err) {
    if (allowFailure) return { ok: false, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
    const e = new Error(`archify ${args[0]} failed:\n${err.stdout ?? ''}${err.stderr ?? ''}`.trim());
    e.code = 'SPARTANATLAS_ARCHIFY_FAILED';
    throw e;
  }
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

export function renderWithArchify({ irPath, htmlPath, iconsByComponent, brandPng, generator, description, backLink }) {
  const validate = runArchify(['validate', 'architecture', irPath, '--quality', 'showcase', '--json'], { allowFailure: true });
  if (!validate.ok) {
    const e = new Error(`Archify rejected the diagram input:\n${validate.stdout}${validate.stderr ?? ''}`);
    e.code = 'SPARTANATLAS_ARCHIFY_INVALID';
    throw e;
  }
  runArchify(['render', 'architecture', irPath, htmlPath, '--quality', 'showcase']);
  const rendered = readFileSync(htmlPath, 'utf8');
  const { html: withIcons, replaced } = injectIcons(rendered, iconsByComponent);
  writeFileSync(htmlPath, adjustViewer(brandPage(withIcons, { pngPath: brandPng, generator, description }), { backLink }));
  const check = runArchify(['check', htmlPath, '--json'], { allowFailure: true });
  let report = null;
  try { report = JSON.parse(check.stdout); } catch { /* reported below */ }
  if (!check.ok || !report?.ok) {
    const e = new Error(`Archify output check failed for ${htmlPath}:\n${check.stdout}`);
    e.code = 'SPARTANATLAS_ARCHIFY_CHECK_FAILED';
    throw e;
  }
  return { replaced, check: report };
}
