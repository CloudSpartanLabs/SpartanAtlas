// Picture exports of the diagrams: SVG written by SpartanAtlas itself, and PNG made
// by rendering that SVG in a Chromium-based browser already on the machine (the
// same one that prints the PDF reports), in headless mode.
//
// The pictures show the same pages as the draw.io and Visio exports
// (src/export/diagram-scene.mjs), one file per page.
//
// An SVG is self-contained: no script, no style sheet, no font and no link to
// anything outside the file. The only URI in it is the SVG namespace. Icons are
// embedded only when the caller passes a local icon package (see localIcons).
// Every text has passed through redact() and is XML-escaped.

import { spawnSync } from 'node:child_process';
import { childEnv } from '../util/child-env.mjs';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { findBrowser, makeProfileDir, removeProfileDir } from '../report/pdf.mjs';
import { openIconPackage } from '../render/icons.mjs';
import { defaultProfile } from '../providers/registry.mjs';
import { buildScene, escXml } from './diagram-scene.mjs';

const FONT = "'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const CHAR_W = 0.56;        // rough width of one character, as a share of the font size
const ICON = 22;

const n2 = (v) => String(Math.round(Number(v) * 100) / 100);

/** Shorten text to what fits in `width` pixels at `size`, ending in an ellipsis. */
function fit(text, width, size, bold = false) {
  const max = Math.max(3, Math.floor(width / (size * CHAR_W * (bold ? 1.06 : 1))));
  const chars = [...String(text)];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

function textLines(x, y, lines, { size, color, anchor = 'start', italic = false, lineHeight = 1.3 }) {
  return lines.map((l, i) => (
    `<text x="${n2(x)}" y="${n2(y + i * size * lineHeight)}" font-size="${size}" fill="${color}" text-anchor="${anchor}"`
    + `${l.bold ? ' font-weight="700"' : ''}${italic ? ' font-style="italic"' : ''}>${escXml(l.text)}</text>`
  )).join('');
}

const tooltip = (shape) => {
  const lines = [shape.title, ...shape.lines, ...(shape.data ?? []).map((d) => `${d.label}: ${d.value}`)].filter(Boolean);
  return lines.length ? `<title>${escXml(lines.join('\n'))}</title>` : '';
};

function containerSvg(s) {
  const st = s.style ?? {};
  const size = st.fontSize ?? 12;
  const dash = st.dashed ? ' stroke-dasharray="6 4"' : '';
  const heading = fit([s.title, ...s.lines].filter(Boolean).join('  |  '), s.w - 20, size, true);
  const band = st.headerFill
    ? `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.headerH}" fill="${st.headerFill}" stroke="${st.stroke}" stroke-width="1.25"/>`
    : '';
  return `<g>${tooltip(s)}`
    + `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="3" fill="${st.fill ?? '#FFFFFF'}" stroke="${st.stroke ?? '#475569'}" stroke-width="1.25"${dash}/>`
    + band
    + textLines(s.x + 10, s.y + s.headerH / 2 + size * 0.36, [{ text: heading, bold: true }], { size, color: st.text ?? '#0F172A' })
    + '</g>';
}

function resourceSvg(s, iconOf) {
  const st = s.style ?? {};
  const size = st.fontSize ?? 11;
  const dash = st.dashed ? ' stroke-dasharray="4 3"' : '';
  const icon = iconOf ? iconOf(s) : null;
  const pad = 8;
  const textW = s.w - 2 * pad - (icon ? ICON + 6 : 0);
  const lines = [{ text: fit(s.title, textW, size, true), bold: true }, ...s.lines.map((l) => ({ text: fit(l, textW, size) }))];
  const lineH = size * 1.3;
  const top = s.y + (s.h - lines.length * lineH) / 2 + size * 0.95;
  const cx = icon ? s.x + pad + ICON + 6 + textW / 2 : s.x + s.w / 2;
  return `<g>${tooltip(s)}`
    + `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="6" fill="${st.fill ?? '#FFFFFF'}" stroke="${st.stroke ?? '#475569'}" stroke-width="1"${dash}/>`
    + (icon ? `<image x="${s.x + pad}" y="${n2(s.y + (s.h - ICON) / 2)}" width="${ICON}" height="${ICON}" href="${icon}"/>` : '')
    + textLines(cx, top, lines, { size, color: st.text ?? '#0F172A', anchor: 'middle' })
    + '</g>';
}

function textSvg(s) {
  const st = s.style ?? {};
  const size = st.fontSize ?? 11;
  const boxed = s.role === 'legend';
  const lines = [...(s.title ? [{ text: s.title, bold: true }] : []), ...s.lines.map((l) => ({ text: fit(l, s.w - (boxed ? 24 : 0), size, st.bold), bold: st.bold }))];
  let out = boxed ? `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="5" fill="${st.fill}" stroke="${st.stroke}"/>` : '';
  let y = s.y + (boxed ? 8 : (s.h - lines.length * size * 1.3) / 2) + size * 0.95;
  const x = s.x + (boxed ? 12 : 0);
  if (boxed && s.swatches?.length) {
    // The legend's second line is the list of categories: draw it as coloured squares with labels.
    out += textLines(x, y, [lines[0]], { size, color: st.text });
    y += size * 1.6;
    let sx = x;
    for (const w of s.swatches) {
      out += `<rect x="${n2(sx)}" y="${n2(y - size * 0.85)}" width="${size}" height="${size}" rx="2" fill="${w.fill}" stroke="${w.stroke}"/>`
        + `<text x="${n2(sx + size + 4)}" y="${n2(y)}" font-size="${size}" fill="${st.text}">${escXml(w.label)}</text>`;
      sx += size + 4 + w.label.length * size * 0.62 + 16;
    }
    y += size * 1.6;
    return out + textLines(x, y, lines.slice(2), { size, color: st.text, lineHeight: 1.45 });
  }
  return out + textLines(x, y, lines, { size, color: st.text ?? '#0F172A', italic: st.italic });
}

/**
 * One scene page as an SVG document.
 * @param page    a page of buildScene()
 * @param opts    { title?, iconOf? }: iconOf(shape) returns a data: URI for a resource's icon, or null
 * @returns {string}
 */
export function pageToSvg(page, { title, iconOf } = {}) {
  const w = page.width;
  const h = page.height;
  const boxes = page.shapes.filter((s) => s.kind === 'container').map(containerSvg);
  const texts = page.shapes.filter((s) => s.kind === 'text').map(textSvg);
  const resources = page.shapes.filter((s) => s.kind === 'resource').map((s) => resourceSvg(s, iconOf));
  const lines = page.connectors.map((c) => (
    `<line x1="${n2(c.x1)}" y1="${n2(c.y1)}" x2="${n2(c.x2)}" y2="${n2(c.y2)}" stroke="#475569" stroke-width="1.2"`
    + `${c.dashed ? ' stroke-dasharray="6 4"' : ''} marker-end="url(#arrow)"${c.both ? ' marker-start="url(#arrow-start)"' : ''}>`
    + `<title>${escXml((c.data ?? []).map((d) => `${d.label}: ${d.value}`).join('\n') || c.label)}</title></line>`
  ));
  const labels = page.connectors.filter((c) => c.label).map((c) => {
    const size = 10;
    const tw = c.label.length * size * CHAR_W + 8;
    const t = c.labelT ?? 0.5;
    const mx = c.x1 + (c.x2 - c.x1) * t;
    const my = c.y1 + (c.y2 - c.y1) * t;
    return `<rect x="${n2(mx - tw / 2)}" y="${n2(my - 8)}" width="${n2(tw)}" height="15" rx="3" fill="#FFFFFF" fill-opacity="0.92"/>`
      + `<text x="${n2(mx)}" y="${n2(my + 3.5)}" font-size="${size}" fill="#334155" text-anchor="middle">${escXml(c.label)}</text>`;
  });
  const name = [title, page.name].filter(Boolean).join(' - ');
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${escXml(FONT)}" role="img">`
    + `<title>${escXml(name)}</title>`
    + '<defs>'
    + '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#475569"/></marker>'
    + '<marker id="arrow-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="#475569"/></marker>'
    + '</defs>'
    + `<rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF"/>`
    // Containers first, then the links, then the resources and labels, so a link never covers a name.
    + `<g>${boxes.join('')}</g><g>${texts.join('')}</g><g fill="none">${lines.join('')}</g><g>${resources.join('')}</g><g>${labels.join('')}</g>`
    + '</svg>\n';
}

/** File-name part for a page: "rg-prod-web (2 of 3)" -> "rg-prod-web-2-of-3". Never empty, never a path. */
export function pageSlug(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'page';
}

/**
 * The graph as SVG pictures, one per page.
 * @param graph  a SpartanAtlas graph, already narrowed to what should be drawn
 * @param opts   { title, generator, maxShapes?, iconOf? }
 * @returns {Array<{ name, file, width, height, svg }>} file: a name made only of a number and a slug
 */
export function toSvgPages(graph, opts = {}) {
  const scene = buildScene(graph, opts);
  const digits = String(scene.pages.length).length;
  return scene.pages.map((page, i) => ({
    name: page.name,
    file: `${String(i + 1).padStart(Math.max(2, digits), '0')}-${pageSlug(page.name)}`,
    width: page.width,
    height: page.height,
    notes: page.notes,
    svg: pageToSvg(page, { title: scene.title, iconOf: opts.iconOf }),
  }));
}

// ---------------------------------------------------------------- icons (optional, local only)

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Where `npm run setup` puts the icon package the user downloaded. */
export const DEFAULT_ICON_PACKAGE = iconPackagePath(defaultProfile());
/** The place of a provider's icon package under the repository, or null when the provider has none. */
export function iconPackagePath(profile) {
  return profile.icons.packagePath.length ? join(REPO_ROOT, ...profile.icons.packagePath) : null;
}

const SAFE_SVG = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;

/**
 * Icons from a local package, for pageToSvg's iconOf. Returns null when there is no
 * package at `path`, so the pictures are drawn with labelled boxes only. Nothing is
 * downloaded. An icon is embedded as a data: URI in an <image>, where a browser
 * runs no script and loads nothing else.
 */
export function localIcons(path, profile = defaultProfile()) {
  if (path === undefined) path = iconPackagePath(profile);
  let pack = null;
  try { pack = path ? openIconPackage(path) : null; } catch { pack = null; }
  if (!pack) return null;
  const cache = new Map();
  return (shape) => {
    const rel = shape?.type ? profile.icons.iconOf(shape.type) : null;
    if (!rel || shape.role === 'unresolved') return null;
    if (!cache.has(rel)) {
      let uri = null;
      try {
        const buf = pack.lookup(rel);
        if (buf && buf.length < 200000 && SAFE_SVG.test(buf.toString('utf8', 0, 600))) uri = `data:image/svg+xml;base64,${buf.toString('base64')}`;
      } catch { uri = null; }
      cache.set(rel, uri);
    }
    return cache.get(rel);
  };
}

// ---------------------------------------------------------------- PNG

export const PNG_TIMEOUT_MS = 120000;
export const PNG_SCALE = 2;
/** The longest side, in device pixels, a screenshot is asked for. Larger pictures use a smaller scale. */
export const PNG_MAX_SIDE = 16000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Is this buffer a PNG file? Returns its pixel size, or null. */
export function pngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE) || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** The scale a picture of this size is rendered at: 2x, or less when 2x would be too large for a browser to capture. */
export function pngScale(width, height, wanted = PNG_SCALE) {
  const most = PNG_MAX_SIDE / Math.max(width, height, 1);
  return Math.max(0.25, Math.min(wanted, Math.floor(most * 100) / 100));
}

/** The browser arguments for one screenshot. */
export function screenshotArgs(htmlPath, pngPath, profileDir, { width, height, scale }) {
  return [
    '--headless=new', `--user-data-dir=${profileDir}`,
    '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--metrics-recording-only',
    '--disable-component-update', '--disable-default-apps', '--mute-audio', '--hide-scrollbars',
    '--run-all-compositor-stages-before-draw', '--virtual-time-budget=5000',
    `--force-device-scale-factor=${scale}`, `--window-size=${Math.ceil(width)},${Math.ceil(height)}`,
    `--screenshot=${pngPath}`, pathToFileURL(htmlPath).href,
  ];
}

/**
 * Render an SVG to a PNG file with the local browser. Throws with a readable
 * message and a code (SPARTANATLAS_NO_BROWSER, SPARTANATLAS_PNG_TIMEOUT,
 * SPARTANATLAS_PNG_FAILED) on failure; the SVG is not touched.
 * @returns {{ browser, pngPath, scale, width, height }} width and height in PNG pixels
 */
export function svgToPng(svg, pngPath, { width, height, browser = findBrowser(), scale = PNG_SCALE, timeoutMs = PNG_TIMEOUT_MS } = {}) {
  if (!browser) {
    const e = new Error('No Chrome, Edge or Chromium found to render the PNG. Install one, or set SPARTANATLAS_BROWSER to its path. The SVG holds the same picture and needs no browser to write.');
    e.code = 'SPARTANATLAS_NO_BROWSER';
    throw e;
  }
  if (!(width > 0) || !(height > 0)) throw new Error('svgToPng needs the width and height of the picture.');
  const used = pngScale(width, height, scale);
  rmSync(pngPath, { force: true });
  const work = mkdtempSync(join(tmpdir(), 'spartanatlas-png-'));
  const profile = makeProfileDir();
  let r;
  try {
    const htmlPath = join(work, 'picture.html');
    // A page that holds only the picture, may load nothing, and runs no script.
    writeFileSync(htmlPath, '<!doctype html><html><head><meta charset="utf-8">'
      + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'
      + '<style>html,body{margin:0;padding:0;background:#fff;overflow:hidden}svg{display:block}</style></head><body>'
      + String(svg).replace(/^\s*<\?xml[^>]*\?>\s*/, '')
      + '</body></html>');
    r = spawnSync(browser, screenshotArgs(htmlPath, pngPath, profile, { width, height, scale: used }), {
      encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      env: childEnv(),
    });
    if (!r.error) {
      const until = Date.now() + 5000;
      while (Date.now() < until && !(existsSync(pngPath) && statSync(pngPath).size > 0)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  } finally {
    removeProfileDir(profile);
    rmSync(work, { recursive: true, force: true });
  }
  const size = existsSync(pngPath) ? pngSize(readFileSync(pngPath)) : null;
  if (r.error || !size) {
    const timedOut = r.error?.code === 'ETIMEDOUT';
    const why = timedOut ? ` It did not finish within ${Math.round(timeoutMs / 1000)} seconds.`
      : r.error ? ` ${r.error.message}` : r.status ? ` Exit code ${r.status}.` : '';
    const tail = r.stderr ? `\n${r.stderr.trim().split(/\r?\n/).slice(-3).join('\n')}` : '';
    rmSync(pngPath, { force: true });
    const e = new Error(`The browser (${browser}) did not write the PNG.${why}${tail}`);
    e.code = timedOut ? 'SPARTANATLAS_PNG_TIMEOUT' : 'SPARTANATLAS_PNG_FAILED';
    throw e;
  }
  return { browser, pngPath, scale: used, width: size.width, height: size.height };
}
