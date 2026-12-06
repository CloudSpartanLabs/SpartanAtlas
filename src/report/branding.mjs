// Branding of reports and documents: the reader's own organisation name, logo,
// accent colour and classification label, shown next to (never instead of) a small
// "Generated with SpartanAtlas" line. With nothing given, every page looks as before.
//
// Safety rules kept here:
//   - a logo is a file on this computer: nothing is fetched, and an address is refused
//   - its type is decided by its first bytes, never by its name; a name that claims
//     another type is refused
//   - PNG, JPEG and GIF are embedded as they are, as a data: URI in an <img>
//   - SVG is parsed, checked against a short allow-list of drawing elements and
//     attributes, and written out again from what was understood. Anything else
//     (scripts, event handlers, foreignObject, links, external or data: references,
//     styles, entities, processing instructions) refuses the whole file
//   - sizes are capped before a file is read into memory
//   - an error names the path the user typed and the reason, never file content
//   - the accent colour is a six-digit hex value and nothing else, and is only used
//     where it stays readable

import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';
import { localConfig, insideDir, outsideFolderText } from '../util/local-config.mjs';

export const LOGO_MAX_BYTES = 512 * 1024;
export const SVG_MAX_BYTES = 200 * 1024;
export const ORGANIZATION_MAX = 120;
export const CLASSIFICATION_MAX = 80;
export const DEFAULT_CLASSIFICATION = 'Confidential – contains infrastructure details';
export const DEFAULT_ACCENT = '#5ed6b4';
export const GENERATED_WITH = 'Generated with SpartanAtlas';
/** The dark colour of the cover band and the white of a page: what an accent must be readable on. */
const COVER_DARK = '#111c2e';
const PAGE_LIGHT = '#ffffff';
const MIN_CONTRAST = 4.5;
/** Enough for a line or a bar, which is seen and not read (WCAG 1.4.11). */
const LINE_CONTRAST = 3;

export class BrandingError extends Error {
  constructor(message) { super(message); this.name = 'BrandingError'; this.code = 'SA_BRANDING'; }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------------------------------------------------------------- raster images

/** PNG, JPEG or GIF by the first bytes: { type, mime, width, height }, or null for anything else. */
export function detectImage(data) {
  if (!Buffer.isBuffer(data) || data.length < 10) return null;
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && data.subarray(12, 16).toString('latin1') === 'IHDR') {
    return { type: 'png', mime: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 0xff) return null;
      const marker = data[i + 1];
      if (marker === 0xff) { i += 1; continue; }
      const size = data.readUInt16BE(i + 2);
      if (size < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'jpeg', mime: 'image/jpeg', width: data.readUInt16BE(i + 7), height: data.readUInt16BE(i + 5) };
      i += 2 + size;
    }
    return null;
  }
  const sig = data.subarray(0, 6).toString('latin1');
  if (sig === 'GIF87a' || sig === 'GIF89a') return { type: 'gif', mime: 'image/gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  return null;
}

// ---------------------------------------------------------------- SVG

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const SVG_ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'text', 'tspan']);
const SVG_TEXT_ELEMENTS = new Set(['title', 'desc', 'text', 'tspan']);
const SVG_ATTRIBUTES = new Set([
  'id', 'class', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'dx', 'dy', 'width', 'height', 'viewBox', 'points',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-opacity', 'fill-opacity', 'fill-rule', 'clip-rule', 'opacity', 'transform', 'gradientUnits', 'gradientTransform', 'spreadMethod',
  'offset', 'stop-color', 'stop-opacity', 'clip-path', 'clipPathUnits', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor',
  'dominant-baseline', 'letter-spacing', 'preserveAspectRatio', 'xmlns', 'xmlns:xlink', 'version', 'role', 'aria-label', 'aria-hidden', 'focusable',
]);
/** Attributes that may point at a gradient or clip path in the same file, as url(#id) and nothing else. */
const SVG_PAINT_REFERENCES = new Set(['fill', 'stroke', 'clip-path']);
const SVG_LIMITS = { elements: 2000, depth: 24, attributeChars: 60000 };
const ENTITY = /&(?:amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/g;
const TAG = /^<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z_][A-Za-z0-9_:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/;
const ATTRIBUTE = /\s+([A-Za-z_][A-Za-z0-9_:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;

const entitiesOk = (s) => !s.replace(ENTITY, '').includes('&');

function attributeProblem(name, value) {
  if (!SVG_ATTRIBUTES.has(name)) return `the attribute "${name.slice(0, 40)}" is not allowed`;
  if (name === 'xmlns') return value === SVG_NS ? null : 'an unexpected namespace';
  if (name === 'xmlns:xlink') return value === XLINK_NS ? null : 'an unexpected namespace';
  if (value.length > SVG_LIMITS.attributeChars) return `the attribute "${name}" is too long`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return `the attribute "${name}" holds control characters`;
  if (!entitiesOk(value)) return `the attribute "${name}" holds an entity that is not allowed`;
  // Entities could spell a forbidden word, so the checks below run on the decoded text too.
  const decoded = value.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff))).replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff))).replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[n]);
  for (const text of [value, decoded]) {
    if (/url\s*\(/i.test(text)) {
      if (!(SVG_PAINT_REFERENCES.has(name) && /^url\(#[A-Za-z_][A-Za-z0-9_.-]*\)$/.test(text.trim()))) return `the attribute "${name}" refers to something outside the drawing`;
    }
    if (/[<>\\]|javascript|data\s*:|https?\s*:|file\s*:|\/\/|expression|@import|&#/i.test(text.replace(ENTITY, ''))) return `the attribute "${name}" holds a reference or code`;
  }
  return null;
}

/**
 * Check an SVG against the allow-list and write it out again.
 * @returns {{ ok: true, svg: string, width: number|null, height: number|null } | { ok: false, error: string }}
 */
export function sanitizeSvg(input) {
  let text = String(input ?? '');
  const refuse = (error) => ({ ok: false, error });
  if (Buffer.byteLength(text, 'utf8') > SVG_MAX_BYTES) return refuse(`it is larger than ${Math.round(SVG_MAX_BYTES / 1024)} KB`);
  if (text.includes('\u0000') || text.includes('\ufffd')) return refuse('it is not plain UTF-8 text');
  text = text.replace(/^\ufeff/, '').trim();
  // One XML declaration at the very start is the only thing allowed before the root element.
  text = text.replace(/^<\?xml\s+version\s*=\s*["']1\.[01]["'](?:\s+encoding\s*=\s*["'][Uu][Tt][Ff]-8["'])?(?:\s+standalone\s*=\s*["'](?:yes|no)["'])?\s*\?>\s*/, '');
  if (/<\?/.test(text)) return refuse('it holds a processing instruction');
  if (/<!\[CDATA\[/i.test(text)) return refuse('it holds a CDATA section');
  if (/<!(?!--)/.test(text)) return refuse('it holds a DOCTYPE or an entity declaration');
  // Comments are dropped. An unfinished comment refuses the file.
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  if (text.includes('<!--')) return refuse('it holds an unfinished comment');

  const out = [];
  const stack = [];
  let elements = 0;
  let size = { width: null, height: null };
  let i = 0;
  let rootClosed = false;
  while (i < text.length) {
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const chunk = text.slice(i, next < 0 ? text.length : next);
      i = next < 0 ? text.length : next;
      if (!chunk.trim()) continue;
      const parent = stack[stack.length - 1];
      if (!parent || !SVG_TEXT_ELEMENTS.has(parent)) return refuse('it holds text outside a title, a description or a text element');
      if (chunk.includes('>') || !entitiesOk(chunk)) return refuse('it holds text with characters that are not allowed');
      out.push(chunk.replace(/\s+/g, ' '));
      continue;
    }
    const m = TAG.exec(text.slice(i, i + SVG_LIMITS.attributeChars + 4096));
    if (!m) return refuse('it holds markup that could not be read as plain SVG');
    i += m[0].length;
    const [, closing, name, rawAttrs, selfClosing] = m;
    if (!SVG_ELEMENTS.has(name)) return refuse(`the element "${name.slice(0, 40)}" is not allowed`);
    if (rootClosed) return refuse('it holds more than one root element');
    if (closing) {
      if (rawAttrs.trim() || selfClosing || stack.pop() !== name) return refuse('its elements are not closed in order');
      out.push(`</${name}>`);
      if (!stack.length) rootClosed = true;
      continue;
    }
    if (!stack.length && name !== 'svg') return refuse('its root element is not svg');
    if (stack.length && name === 'svg') return refuse('it holds an svg element inside another');
    if (++elements > SVG_LIMITS.elements) return refuse('it holds too many elements');
    const attrs = [];
    const seen = new Set();
    ATTRIBUTE.lastIndex = 0;
    for (let a = ATTRIBUTE.exec(rawAttrs); a; a = ATTRIBUTE.exec(rawAttrs)) {
      const attr = a[1];
      const value = a[2] ?? a[3] ?? '';
      if (seen.has(attr)) return refuse(`the attribute "${attr.slice(0, 40)}" is given twice`);
      seen.add(attr);
      const problem = attributeProblem(attr, value);
      if (problem) return refuse(problem);
      if (!stack.length && (attr === 'width' || attr === 'height')) { const n = Number.parseFloat(value); if (Number.isFinite(n) && n > 0) size = { ...size, [attr]: n }; }
      attrs.push(` ${attr}="${value.replace(/"/g, '&quot;')}"`);
    }
    if (!stack.length && !seen.has('xmlns')) attrs.unshift(` xmlns="${SVG_NS}"`);
    out.push(`<${name}${attrs.join('')}${selfClosing ? '/' : ''}>`);
    if (!selfClosing) {
      stack.push(name);
      if (stack.length > SVG_LIMITS.depth) return refuse('its elements are nested too deeply');
    } else if (!stack.length) rootClosed = true;
  }
  if (stack.length || !rootClosed) return refuse('its root element is missing or not closed');
  return { ok: true, svg: out.join(''), ...size };
}

// ---------------------------------------------------------------- the logo file

const EXTENSION_TYPE = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.jpe': 'jpeg', '.gif': 'gif', '.svg': 'svg' };

/**
 * Read a logo from a file on this computer.
 * @returns {{ type: 'png'|'jpeg'|'gif'|'svg', mime, dataUri, bytes: Buffer, width, height }}
 * @throws BrandingError with the path as typed and the reason; never with file content
 */
export function loadLogo(path, { cwd = process.cwd() } = {}) {
  const shown = String(path ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
  const bad = (reason) => { throw new BrandingError(`The logo ${shown ? `"${shown}" ` : ''}cannot be used: ${reason}.`); };
  if (typeof path !== 'string' || !path.trim()) bad('no file was named');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path) || /^data:/i.test(path)) bad('it must be the path of a file on this computer; nothing is fetched from a network');
  if (path.includes('\u0000')) bad('the path is not valid');
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const claimed = EXTENSION_TYPE[extname(abs).toLowerCase()];
  if (!claimed) bad('its name must end in .png, .jpg, .jpeg, .gif or .svg');
  let stat;
  try { stat = statSync(abs); } catch { bad('the file was not found or cannot be read'); }
  if (!stat.isFile()) bad('it is not a file');
  if (stat.size === 0) bad('the file is empty');
  if (stat.size > LOGO_MAX_BYTES) bad(`it is larger than ${Math.round(LOGO_MAX_BYTES / 1024)} KB`);
  let bytes;
  try { bytes = readFileSync(abs); } catch { bad('the file was not found or cannot be read'); }
  if (bytes.length > LOGO_MAX_BYTES) bad(`it is larger than ${Math.round(LOGO_MAX_BYTES / 1024)} KB`);

  const image = detectImage(bytes);
  if (image) {
    if (image.type !== claimed) bad(`its name says ${claimed.toUpperCase()} but its content is ${image.type.toUpperCase()}`);
    if (!(image.width > 0 && image.height > 0 && image.width <= 10000 && image.height <= 10000)) bad('its dimensions could not be read or are too large');
    return { type: image.type, mime: image.mime, dataUri: `data:${image.mime};base64,${bytes.toString('base64')}`, bytes, width: image.width, height: image.height };
  }
  if (claimed !== 'svg') bad(`its name says ${claimed.toUpperCase()} but its content is not a ${claimed.toUpperCase()} image`);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { bad('it is not plain UTF-8 text'); }
  const res = sanitizeSvg(text);
  if (!res.ok) bad(`it is not a plain SVG drawing (${res.error}). Only simple shapes, paths, gradients and text are accepted; use a PNG or JPEG instead`);
  const clean = Buffer.from(res.svg, 'utf8');
  return { type: 'svg', mime: 'image/svg+xml', dataUri: `data:image/svg+xml;base64,${clean.toString('base64')}`, bytes: clean, width: res.width, height: res.height };
}

// ---------------------------------------------------------------- accent colour

const luminance = (hex) => {
  const channel = (i) => { const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
};
/** WCAG contrast ratio of two #rrggbb colours. */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// OKLab (Björn Ottosson, 2020): a colour space where a step in lightness looks like the same
// step at every hue, so a colour can be made lighter or darker and still look like itself.
const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
function hexToOklab(hex) {
  const [r, g, b] = [0, 1, 2].map((i) => toLinear(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const t = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * t, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * t, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * t];
}
function oklabToRgb([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const t = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * t, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * t, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * t];
}
const inGamut = (rgb) => rgb.every((v) => v >= -0.0005 && v <= 1.0005);
const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, fromLinear(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, '0')).join('')}`;
/** The colour with another lightness: same hue, and as much of its colourfulness as that lightness can show. */
function withLightness([, A, B], L) {
  let lo = 0; let hi = 1;
  if (inGamut(oklabToRgb([L, A, B]))) lo = 1;
  else for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (inGamut(oklabToRgb([L, A * mid, B * mid]))) lo = mid; else hi = mid; }
  return rgbToHex(oklabToRgb([L, A * lo, B * lo]));
}
/**
 * The nearest lighter (on a dark background) or darker (on a light one) version of a colour
 * that reaches `ratio` against `background`. The colour itself when it already does.
 */
export function readableVariant(hex, background, ratio = MIN_CONTRAST) {
  if (contrastRatio(hex, background) >= ratio) return hex;
  const lab = hexToOklab(hex);
  const lighter = luminance(background) < 0.18;
  let from = lab[0]; let to = lighter ? 1 : 0;
  for (let i = 0; i < 24; i++) { const mid = (from + to) / 2; if (contrastRatio(withLightness(lab, mid), background) >= ratio) to = mid; else from = mid; }
  return withLightness(lab, to);
}

/**
 * Check an accent colour and work out the version each surface needs. Any six-digit colour
 * is usable: text on the dark cover gets a lighter version of it when the colour itself
 * would not read there, text on a white page a darker one. Lines and bars keep the exact
 * colour wherever it can be seen (3:1), since they are not read.
 * @returns {{ ok: false, warning } | { ok: true, value, onDark, onLight, forDark, forLight, lineDark, lineLight, warning: null }}
 *   value      the colour as given, '#rrggbb'
 *   onDark     the colour as given reads as text on the dark cover band
 *   onLight    the colour as given reads as text on a white page
 *   forDark    the colour for text on the cover (HTML and PDF): 4.5:1 or better
 *   forLight   the colour for text on a white page (Word headings): 4.5:1 or better
 *   lineDark, lineLight  the colour for lines on each: the colour as given when it reaches 3:1
 */
export function checkAccent(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!/^#[0-9a-fA-F]{6}$/.test(text)) return { ok: false, warning: 'The accent colour must be a six-digit hex value such as #0f766e. The default colour is used.' };
  const value = text.toLowerCase();
  const forDark = readableVariant(value, COVER_DARK);
  const forLight = readableVariant(value, PAGE_LIGHT);
  return {
    ok: true, value, onDark: forDark === value, onLight: forLight === value, forDark, forLight,
    lineDark: contrastRatio(value, COVER_DARK) >= LINE_CONTRAST ? value : forDark,
    lineLight: contrastRatio(value, PAGE_LIGHT) >= LINE_CONTRAST ? value : forLight,
    warning: null,
  };
}

// ---------------------------------------------------------------- putting it together

const plain = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Check what the user gave and read the logo.
 * @param given { organization?, logo?, accent?, classification? }  (logo: a path)
 * @returns {{ branding: null | { organization, logo, accent, classification }, warnings: string[] }}
 *   branding is null when nothing usable was given. accent is null or the result of checkAccent.
 * @throws BrandingError for a logo that cannot be used
 */
export function resolveBranding(given = {}, { cwd = process.cwd() } = {}) {
  const warnings = [];
  const organization = plain(given.organization, ORGANIZATION_MAX) || null;
  const classification = plain(given.classification, CLASSIFICATION_MAX) || null;
  const logo = given.logo ? loadLogo(given.logo, { cwd }) : null;
  let accent = null;
  if (given.accent !== undefined && given.accent !== null && given.accent !== '') {
    const res = checkAccent(given.accent);
    if (res.warning) warnings.push(res.warning);
    if (res.ok) accent = res;
  }
  if (logo && (logo.type === 'svg' || logo.type === 'gif')) warnings.push(`The logo is ${logo.type === 'svg' ? 'an SVG' : 'a GIF'}: HTML, PDF and Markdown show it. A Word document needs a PNG or JPEG logo, so the .docx shows the name only.`);
  if (!organization && !classification && !logo && !accent) return { branding: null, warnings };
  return { branding: { organization, logo, accent, classification }, warnings };
}

let active = null;
/** Set the branding every report written by this process uses. Null clears it. */
export function setBranding(branding) { active = branding ?? null; }
/** The branding in force, or null. */
export const activeBranding = () => active;

/**
 * Branding for a command line: the options given, over the `branding` block of the
 * configuration file (the one named with --config or in SPARTANATLAS_CONFIG, else
 * spartanatlas.config.json in the current folder). A configuration that cannot be
 * read only costs the branding, with a warning; a bad logo or option is an error.
 * @returns {{ branding, warnings: string[] }}
 */
export function brandingFromOptions(values = {}, { cwd = process.cwd(), env = process.env } = {}) {
  const warnings = [];
  let fromFile = {};
  let baseDir = cwd;
  const local = localConfig(values, { cwd, env });
  if (local?.warning) warnings.push(local.warning);
  if (local?.config) {
    const c = local.config;
    const b = c.branding && typeof c.branding === 'object' && !Array.isArray(c.branding) ? c.branding : {};
    const text = (v) => (typeof v === 'string' && v.trim() ? v : undefined);
    fromFile = { organization: text(b.organisation) ?? text(b.organization), logo: text(b.logo), accent: text(b.accent), classification: text(b.classification) };
    baseDir = local.baseDir;
  }
  const cli = {
    organization: values.organization ?? values.organisation,
    logo: values.logo,
    accent: values.accent,
    classification: values.classification,
  };
  // A logo named in the file is relative to the file; one named on the command line, to the current folder.
  // A logo option that cannot be used is an error. One from the file only costs the logo, with a warning:
  // a configuration is shared between commands, and most of them should still run.
  let logoPath = cli.logo;
  if (!logoPath && fromFile.logo) {
    logoPath = isAbsolute(fromFile.logo) ? fromFile.logo : resolve(baseDir, fromFile.logo);
    try {
      if (local.implicit && !insideDir(baseDir, logoPath)) throw new BrandingError(outsideFolderText(local.shown, 'branding.logo'));
      loadLogo(logoPath, { cwd });
    } catch (err) {
      if (!(err instanceof BrandingError)) throw err;
      warnings.push(`${err.message.replace(logoPath, fromFile.logo)} The configuration's logo is left out.`);
      logoPath = undefined;
    }
  }
  const res = resolveBranding({
    organization: cli.organization ?? fromFile.organization,
    logo: logoPath,
    accent: cli.accent ?? fromFile.accent,
    classification: cli.classification ?? fromFile.classification,
  }, { cwd });
  return { branding: res.branding, warnings: [...warnings, ...res.warnings] };
}

// ---------------------------------------------------------------- HTML pieces
// Used by the report shells. With no branding each returns exactly what the shell wrote before.

/** The brand line at the top of a cover. `tagline` is the page's own line under the SpartanAtlas name. */
export function brandCoverHtml(branding, iconDataUri, tagline) {
  const own = `${iconDataUri ? `<img src="${iconDataUri}" alt="" width="48" height="48">` : ''}<span><span class="brand-name">SpartanAtlas</span><span class="brand-tag">${tagline}</span></span>`;
  if (!branding?.organization && !branding?.logo) return `<p class="brand">${own}</p>`;
  const logo = branding.logo ? `<img class="org-logo" src="${branding.logo.dataUri}" alt="">` : '';
  const name = branding.organization ? `<span><span class="brand-name">${esc(branding.organization)}</span></span>` : '';
  return `<p class="brand branded">${logo}${name}<span class="brand-by">${iconDataUri ? `<img src="${iconDataUri}" alt="" width="20" height="20">` : ''}<span>${GENERATED_WITH}</span></span></p>`;
}

/** The classification label of a page: the user's, or the default. */
export const classificationLabel = (branding) => branding?.classification || DEFAULT_CLASSIFICATION;

/** The label as the sentence that opens the note on the cover. */
export function classificationSentence(branding) {
  const label = classificationLabel(branding);
  return /[.!?]$/.test(label) ? label : `${label}.`;
}

/** Extra CSS for a branded page. Empty with no branding. Only fixed text and a checked hex colour go in. */
export function brandCss(branding) {
  if (!branding) return '';
  const out = [];
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v) ? v : null);
  // Labels on the cover are text: they get the version of the colour that reads there. The cover line and the
  // rule beside each fact are not text: they keep the colour as given when it differs and can be seen.
  const accent = hex(branding.accent?.forDark);
  const line = hex(branding.accent?.lineDark);
  const lineOnWhite = hex(branding.accent?.lineLight);
  if (accent) out.push(`  :root { --accent: ${accent}; }`);
  if (accent && line && line !== accent) {
    out.push(`  .cover-band::after { background: linear-gradient(90deg, ${line}, #2a9d8f 55%, transparent); }`);
    out.push(`  .group-banner::before { background: ${line}; }`);
  }
  // The rule beside each fact under the cover stands on the white of the page.
  if (accent && lineOnWhite && lineOnWhite !== accent) out.push(`  .cover-meta div { border-left-color: ${lineOnWhite}; }`);
  if (branding.organization || branding.logo) {
    out.push('  .brand.branded { flex-wrap: wrap; }');
    out.push('  .brand.branded img.org-logo { width: auto; height: 3rem; max-width: 14rem; object-fit: contain; background: #fff; padding: 0.25rem 0.4rem; border-radius: 0.4rem; }');
    out.push('  .brand-by { margin-left: auto; display: flex; align-items: center; gap: 0.4rem; font-size: 0.72rem; color: #9fb3cc; }');
    out.push('  .brand.branded .brand-by img { width: 1.25rem; height: 1.25rem; border-radius: 0.3rem; }');
    out.push('  @media print { .brand.branded img.org-logo { width: auto; height: 16mm; max-width: 70mm; } .brand.branded .brand-by img { width: 5mm; height: 5mm; } .brand-by { font-size: 8pt; } }');
  }
  return out.length ? `${out.join('\n')}\n` : '';
}
