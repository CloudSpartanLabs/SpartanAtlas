// Branding (src/report/branding.mjs): the reader's own organisation, logo, accent
// colour and classification label, beside "Generated with SpartanAtlas".
// A logo is a local file whose content must be the image its name says; everything
// that reaches a page is escaped for where it lands.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';

import { LOGO_MAX_BYTES, SVG_MAX_BYTES, ORGANIZATION_MAX, CLASSIFICATION_MAX, DEFAULT_CLASSIFICATION, GENERATED_WITH, BrandingError, detectImage, sanitizeSvg, loadLogo, contrastRatio, checkAccent, resolveBranding, setBranding, activeBranding, brandingFromOptions, brandCss } from '../src/report/branding.mjs';
import { reportShell } from '../src/report/shell.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { summaryReport } from '../src/report/pages.mjs';
import { buildDocx, toDocx, docxBranding } from '../src/export/docx.mjs';
import { normalizeInventory } from '../src/providers/registry.mjs';
import { validateConfig } from '../src/automation/config.mjs';
import { readZipSafe } from '../src/util/zip-read.mjs';
import { assertWellFormed } from './helpers/xml-check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const INV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const text = readFileSync(INV, 'utf8');
const graph = normalizeInventory(text, { sourcePath: INV });
const inventory = JSON.parse(text);

// ---------------------------------------------------------------- small real images, built here

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
function png(width = 4, height = 3) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height, 0x40);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([5, 0, 6, 0, 0, 0, 0, 0x3b])]);
// A JPEG header: SOI, an APP0 segment, then a baseline frame header that carries the size.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x07, 0x00, 0x09, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const SAFE_SVG = '<?xml version="1.0"?><!-- a comment --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs><linearGradient id="g"><stop offset="0" stop-color="#0b6e4f"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect x="4" y="4" width="56" height="56" rx="12" fill="url(#g)"/><circle cx="32" cy="32" r="14" fill="#ffffff"/><text x="10" y="20">Contoso &amp; Co</text></svg>';

const dir = mkdtempSync(join(tmpdir(), 'sa-brand-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const write = (name, data) => { const p = join(dir, name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); return p; };
const refused = (path, pattern, opts) => assert.throws(() => loadLogo(path, opts), (e) => {
  assert.ok(e instanceof BrandingError, `${path}: ${e.stack}`);
  assert.equal(e.code, 'SA_BRANDING');
  if (pattern) assert.match(e.message, pattern);
  return true;
});

// ---------------------------------------------------------------- logo: type by content

test('logo: the type comes from the first bytes, not from the name', () => {
  assert.deepEqual(detectImage(png(40, 30)), { type: 'png', mime: 'image/png', width: 40, height: 30 });
  assert.equal(detectImage(GIF).type, 'gif');
  assert.deepEqual([detectImage(GIF).width, detectImage(GIF).height], [5, 6]);
  const jpeg = detectImage(JPEG);
  assert.equal(jpeg.type, 'jpeg');
  assert.deepEqual([jpeg.width, jpeg.height], [9, 7]);
  for (const other of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<!DOCTYPE html><html></html>', 'BM123456', '%PDF-1.7', 'RIFF0000WEBPVP8 ', '', 'PNG', '\u0089PNG']) assert.equal(detectImage(Buffer.from(other, 'latin1').subarray(0, other.length)), null, other);
  assert.equal(detectImage(png().subarray(0, 12)), null, 'a cut-off PNG is not an image');
  assert.equal(detectImage('not a buffer'), null);
});

test('logo: PNG, JPEG and GIF files are read and embedded as a data URI', () => {
  const p = loadLogo(write('logo.png', png(120, 60)));
  assert.equal(p.type, 'png');
  assert.equal(p.mime, 'image/png');
  assert.deepEqual([p.width, p.height], [120, 60]);
  assert.ok(p.dataUri.startsWith('data:image/png;base64,'));
  assert.deepEqual(Buffer.from(p.dataUri.split(',')[1], 'base64'), png(120, 60));
  assert.equal(loadLogo(write('logo.JPG', JPEG)).type, 'jpeg');
  assert.equal(loadLogo(write('logo.jpeg', JPEG)).mime, 'image/jpeg');
  assert.equal(loadLogo(write('logo.gif', GIF)).type, 'gif');
  // A relative path is read from the folder given, like any local file.
  assert.equal(loadLogo('logo.png', { cwd: dir }).type, 'png');
});

test('logo: a file whose content is not what its name says is refused', () => {
  refused(write('svg-inside.png', SAFE_SVG), /name says PNG but its content is not a PNG image/);
  refused(write('html-inside.png', '<!DOCTYPE html><html><body><script>alert(1)</script></body></html>'), /not a PNG image/);
  refused(write('script-inside.jpg', '<script>alert(1)</script>'), /not a JPEG image/);
  refused(write('png-inside.jpg', png()), /name says JPEG but its content is PNG/);
  refused(write('png-inside.svg', png()), /name says SVG but its content is PNG/);
  refused(write('gif-inside.png', GIF), /name says PNG but its content is GIF/);
  refused(write('text.gif', 'GIF is what the name says'), /not a GIF image/);
  refused(write('binary.svg', Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x81])), /UTF-8|plain SVG/);
});

test('logo: size, kind of file and where it comes from are checked before anything is used', () => {
  refused(write('huge.png', Buffer.concat([png(), Buffer.alloc(LOGO_MAX_BYTES)])), /larger than 512 KB/);
  refused(write('empty.png', ''), /empty/);
  refused(join(dir, 'missing.png'), /not found or cannot be read/);
  mkdirSync(join(dir, 'folder.png'), { recursive: true });
  write('folder.png/inner.txt', 'inner file name must not be listed');
  refused(join(dir, 'folder.png'), /not a file/);
  for (const url of ['https://example.invalid/logo.png', 'http://example.invalid/logo.png', 'file:///etc/hostname.png', 'ftp://example.invalid/a.png', 'data:image/png;base64,AAAA', '//example.invalid/logo.png']) refused(url, /./);
  for (const url of ['https://example.invalid/logo.png', 'data:image/png;base64,AAAA']) refused(url, /nothing is fetched from a network/);
  for (const bad of ['', '   ', null, undefined, 42, {}]) refused(bad, /no file was named/);
  refused(write('logo.bmp', 'BM'), /must end in \.png, \.jpg, \.jpeg, \.gif or \.svg/);
  refused(write('logo', png()), /must end in/);
  refused(write('big.svg', `<svg xmlns="http://www.w3.org/2000/svg">${'<rect/>'.repeat(40000)}</svg>`), /./);
  assert.ok(SVG_MAX_BYTES < LOGO_MAX_BYTES);
});

test('logo: a path that climbs out of the folder is only ever a local image read: no listing, no other content', () => {
  // Files that are not images, reached by traversal: refused by name before they are opened, or by content.
  const secret = write('private/notes.txt', 'TOP-SECRET-CONTENT-7731');
  write('private/creds.png', 'password=TOP-SECRET-CONTENT-7731\nsecond line');
  const cwd = join(dir, 'work');
  mkdirSync(cwd, { recursive: true });
  for (const path of ['../private/notes.txt', '../private', '../private/', '../../../../../../etc/passwd', '/etc/passwd', '/etc', '..', '.', '../private/creds.png', '../private/*.png', '../private/notes.txt\u0000.png']) {
    assert.throws(() => loadLogo(path, { cwd }), (e) => {
      assert.ok(e instanceof BrandingError, `${path}: ${e.message}`);
      assert.ok(!e.message.includes('TOP-SECRET-CONTENT-7731'), 'no file content in the message');
      assert.ok(!e.message.includes('notes.txt') || path.includes('notes.txt'), 'no directory listing in the message');
      assert.ok(!e.message.includes('creds.png') || path.includes('creds.png'));
      assert.ok(!e.message.includes('root:'), 'no content of a system file');
      return true;
    });
  }
  assert.ok(existsSync(secret));
  // A real image outside the folder is read like any other local file: the user named it.
  write('elsewhere/real.png', png(8, 8));
  assert.equal(loadLogo('../elsewhere/real.png', { cwd }).type, 'png');
  // The message shows the path as typed, cut and without control characters.
  assert.throws(() => loadLogo(`${'a'.repeat(500)}\n\u001b[31m.png`, { cwd }), (e) => e.message.length < 400 && !/[\u0000-\u001f]/.test(e.message));
});

// ---------------------------------------------------------------- logo: SVG

const HOSTILE_SVGS = {
  script: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  'script, upper case': '<svg xmlns="http://www.w3.org/2000/svg"><SCRIPT>alert(1)</SCRIPT></svg>',
  'event handler': '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>',
  'event handler on a shape': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" onclick="alert(1)"/></svg>',
  foreignObject: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://example.invalid"/></body></foreignObject></svg>',
  'outside image': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="https://example.invalid/track.png"/></svg>',
  'link': '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect width="1" height="1"/></a></svg>',
  'use of an outside file': '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://example.invalid/x.svg#a"/></svg>',
  'href on a shape': '<svg xmlns="http://www.w3.org/2000/svg"><rect href="https://example.invalid" width="1" height="1"/></svg>',
  'style element': '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://example.invalid/a.css);</style></svg>',
  'style attribute': '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(https://example.invalid/a.png)" width="1" height="1"/></svg>',
  'outside url in fill': '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://example.invalid/a.svg#g)" width="1" height="1"/></svg>',
  'data url in fill': '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(data:image/svg+xml;base64,AAAA)" width="1" height="1"/></svg>',
  'entity declaration': '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>',
  'unknown entity': '<svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>',
  CDATA: '<svg xmlns="http://www.w3.org/2000/svg"><text><![CDATA[<script>alert(1)</script>]]></text></svg>',
  'processing instruction': '<svg xmlns="http://www.w3.org/2000/svg"><?xml-stylesheet href="https://example.invalid/a.css"?><rect width="1" height="1"/></svg>',
  animation: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"><animate attributeName="href" to="javascript:alert(1)"/></rect></svg>',
  set: '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="onmouseover" to="alert(1)"/></svg>',
  iframe: '<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://example.invalid"/></svg>',
  'not svg at all': '<html><body>hello</body></html>',
  'html with an svg inside': '<div><svg xmlns="http://www.w3.org/2000/svg"/></div>',
  'unclosed': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1">',
  'text after the root': '<svg xmlns="http://www.w3.org/2000/svg"/><script>alert(1)</script>',
  'filter with an outside image': '<svg xmlns="http://www.w3.org/2000/svg"><filter id="f"><feImage href="https://example.invalid/a.png"/></filter></svg>',
  'empty': '',
};

test('logo: a hostile SVG is refused, whichever way it tries', () => {
  for (const [name, svg] of Object.entries(HOSTILE_SVGS)) {
    const res = sanitizeSvg(svg);
    assert.equal(res.ok, false, `${name} must be refused`);
    assert.equal(typeof res.error, 'string');
    assert.equal(res.svg, undefined);
    refused(write(`hostile-${name.replace(/[^a-z]+/gi, '-')}.svg`, svg), /./);
  }
});

test('logo: a plain SVG is accepted and written out again from what was understood, never copied', () => {
  const res = sanitizeSvg(SAFE_SVG);
  assert.equal(res.ok, true, res.error);
  assert.deepEqual([res.width, res.height], [64, 64]);
  assert.ok(res.svg.startsWith('<svg '));
  assert.ok(!res.svg.includes('<!--'), 'comments are dropped');
  assert.ok(!res.svg.includes('<?xml'));
  assert.ok(res.svg.includes('fill="url(#g)"'), 'a reference to a gradient of the same file is kept');
  assert.ok(res.svg.includes('Contoso &amp; Co'));
  assertWellFormed(res.svg, 'sanitised svg');
  // What comes out is accepted again and does not change.
  assert.equal(sanitizeSvg(res.svg).svg, res.svg);
  const logo = loadLogo(write('plain.svg', SAFE_SVG));
  assert.equal(logo.type, 'svg');
  assert.equal(Buffer.from(logo.dataUri.split(',')[1], 'base64').toString('utf8'), res.svg);
  assert.ok(logo.dataUri.startsWith('data:image/svg+xml;base64,'));
});

// ---------------------------------------------------------------- accent

test('accent: only a six-digit hex colour is a colour', () => {
  for (const bad of ['red', '#fff', '#12345', '#1234567', '#12345g', '0f766e', 'rgb(1,2,3)', 'url(https://example.invalid)', '#0f766e; } body { display: none', '#0f766e\n} body {', 'var(--x)', '', null, 123456, ['#0f766e']]) {
    const res = checkAccent(bad);
    assert.equal(res.ok, false, String(bad));
    assert.equal(res.value, undefined);
    assert.match(res.warning, /default colour/);
  }
  assert.equal(checkAccent('#0F766E').value, '#0f766e');
  assert.equal(checkAccent(' #0f766e\n').value, '#0f766e', 'space around it is dropped; what is used is the checked value');
});

test('accent: each surface gets a readable version of the colour, and a valid colour never warns', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#ffffff')), 21);
  assert.equal(contrastRatio('#336699', '#336699'), 1);
  const light = checkAccent('#5ed6b4');
  assert.deepEqual([light.ok, light.onDark, light.onLight, light.warning], [true, true, false, null]);
  assert.equal(light.forDark, '#5ed6b4', 'used as given where it already reads');
  assert.notEqual(light.forLight, '#5ed6b4');
  const dark = checkAccent('#0b6e4f');
  assert.deepEqual([dark.ok, dark.onDark, dark.onLight, dark.warning], [true, false, true, null]);
  assert.equal(dark.forLight, '#0b6e4f');
  assert.notEqual(dark.forDark, '#0b6e4f');
  // The two colours the documentation pass tried: both are used, neither warns.
  for (const c of ['#0b5cab', '#5ed6b4', '#808080', '#000000', '#ffffff']) {
    const res = resolveBranding({ accent: c });
    assert.deepEqual(res.warnings, [], c);
    assert.equal(res.branding.accent.value, c);
  }
  // The cover takes the version that reads on it; a line keeps the colour as given when it can be seen there.
  assert.match(brandCss({ accent: light }), /--accent: #5ed6b4/);
  assert.ok(!brandCss({ accent: light }).includes('.cover-band::after'), 'the cover line needs no override when the colour is used as given');
  assert.ok(brandCss({ accent: light }).includes(`.cover-meta div { border-left-color: ${light.lineLight}; }`), 'the rule on the white part of the cover can be seen');
  assert.ok(contrastRatio(light.lineLight, '#ffffff') >= 3);
  const blue = checkAccent('#0b5cab');
  assert.ok(brandCss({ accent: blue }).includes(`--accent: ${blue.forDark}`));
  assert.ok(contrastRatio('#0b5cab', '#111c2e') < 3 && blue.lineDark === blue.forDark, 'too dark to see as a line: the lighter version is used there too');
  const red = checkAccent('#ff0000');
  assert.equal(red.lineDark, '#ff0000');
  assert.ok(brandCss({ accent: red }).includes(`--accent: ${red.forDark}`) && brandCss({ accent: red }).includes('border-left-color: #ff0000') && brandCss({ accent: red }).includes('linear-gradient(90deg, #ff0000,'));
  assert.equal(brandCss(null), '');
  // Word headings are text on white: they take the version that reads there.
  assert.equal(docxBranding({ accent: dark }).accent, '#0b6e4f');
  assert.equal(docxBranding({ accent: light }).accent, light.forLight);
  // Only something that is not a colour warns.
  assert.match(resolveBranding({ accent: 'green' }).warnings.join(' '), /six-digit hex value/);
});

test('accent: over a sweep of hues, saturations and lightness every colour gives readable text on both surfaces', () => {
  const hsl = (h, s, l) => {
    const f = (n) => { const k = (n + h / 30) % 12; const a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
    return `#${f(0)}${f(8)}${f(4)}`;
  };
  const hueOf = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); const max = Math.max(r, g, b); const d = max - Math.min(r, g, b); if (d < 0.08) return null; const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
  const colours = ['#000000', '#ffffff', '#111c2e', '#7f7f7f', '#808080'];
  for (let h = 0; h < 360; h += 10) for (const s of [0, 0.25, 0.6, 1]) for (let l = 0; l <= 1.0001; l += 0.05) colours.push(hsl(h, s, Math.min(1, l)));
  assert.ok(colours.length > 3000);
  let exactOnOne = 0;
  for (const c of colours) {
    const a = checkAccent(c);
    assert.equal(a.ok, true, c);
    assert.equal(a.warning, null, c);
    for (const v of [a.forDark, a.forLight, a.lineDark, a.lineLight]) assert.match(v, /^#[0-9a-f]{6}$/, c);
    assert.ok(contrastRatio(a.forDark, '#111c2e') >= 4.5, `${c} on the cover: ${a.forDark}`);
    assert.ok(contrastRatio(a.forLight, '#ffffff') >= 4.5, `${c} on white: ${a.forLight}`);
    assert.ok(contrastRatio(a.lineDark, '#111c2e') >= 3 && contrastRatio(a.lineLight, '#ffffff') >= 3, c);
    // No more is changed than needed: the result sits just past the threshold, not at white or black.
    if (a.forDark !== c) assert.ok(contrastRatio(a.forDark, '#111c2e') < 4.8, `${c}: ${a.forDark}`);
    if (a.forLight !== c) assert.ok(contrastRatio(a.forLight, '#ffffff') < 4.8, `${c}: ${a.forLight}`);
    if (a.forDark === c || a.forLight === c) exactOnOne++;
    // It is still the same colour: the hue of a colourful input moves by little.
    const h0 = hueOf(c);
    for (const v of [a.forDark, a.forLight]) {
      const h1 = hueOf(v);
      if (h0 !== null && h1 !== null) assert.ok(Math.min(Math.abs(h0 - h1), 360 - Math.abs(h0 - h1)) <= 30, `${c} -> ${v}: hue ${h0.toFixed(0)} -> ${h1.toFixed(0)}`);
    }
    assert.deepEqual(resolveBranding({ accent: c }).warnings, [], c);
  }
  assert.ok(exactOnOne > colours.length / 2);
});

test('branding: nothing given means no branding; text is cut, flattened and never empty', () => {
  assert.deepEqual(resolveBranding({}), { branding: null, warnings: [] });
  assert.deepEqual(resolveBranding({ organization: '   ', classification: '\n\t' }), { branding: null, warnings: [] });
  const res = resolveBranding({ organization: `Contoso\u0000 Outfitters\r\n${'x'.repeat(400)}`, classification: `Internal\u0007 only ${'y'.repeat(200)}`, accent: 'nope' });
  assert.equal(res.branding.organization.length, ORGANIZATION_MAX);
  assert.equal(res.branding.classification.length, CLASSIFICATION_MAX);
  assert.ok(!/[\u0000-\u001f]/.test(res.branding.organization + res.branding.classification));
  assert.equal(res.branding.accent, null);
  assert.equal(res.warnings.length, 1);
  assert.throws(() => resolveBranding({ logo: write('bad-logo.png', '<svg/>') }), BrandingError);
  const svg = resolveBranding({ logo: write('ok.svg', SAFE_SVG) });
  assert.equal(svg.branding.logo.type, 'svg');
  assert.match(svg.warnings.join(' '), /Word/);
});

// ---------------------------------------------------------------- pages

const HOSTILE_ORG = '"><script>alert("org")</script><img src=x onerror=alert(1)>';
const HOSTILE_CLASS = '"; } body { display: none } @import url("https://example.invalid/x.css"); /* <\/style><script>alert(2)</script>';
const shell = (branding) => reportShell({ title: 'Estate', eyebrow: 'Report', subtitle: 'Sub', meta: [['Scope', 'x']], stats: [], body: '<p>body</p>', generator: 'SpartanAtlas test', iconDataUri: 'data:image/png;base64,AAAA', branding });

test('pages: with no branding a report is exactly what it was', () => {
  const plain = shell(null);
  assert.equal(shell(undefined), plain, 'no active branding is the same as none');
  assert.ok(plain.includes('<span class="brand-name">SpartanAtlas</span>'));
  assert.ok(plain.includes(`"${DEFAULT_CLASSIFICATION}"`));
  assert.ok(plain.includes(`<strong>${DEFAULT_CLASSIFICATION}.</strong>`));
  assert.ok(!plain.includes(GENERATED_WITH));
  assert.ok(!plain.includes('brand-by'));
});

test('pages: the organisation and logo sit beside "Generated with SpartanAtlas", never instead of it', () => {
  const logo = loadLogo(write('org.png', png(200, 80)));
  const html = shell({ organization: 'Contoso Managed Services', logo, accent: checkAccent('#5ed6b4'), classification: 'Customer confidential' });
  assert.ok(html.includes('Contoso Managed Services'));
  assert.ok(html.includes(logo.dataUri));
  assert.ok(html.includes(GENERATED_WITH));
  assert.match(html, /@top-left \{ content: "Contoso Managed Services" " · " "Estate"/);
  assert.match(html, /@top-right \{ content: "Customer confidential"/);
  assert.match(html, /@bottom-left \{ content: "Generated with " /);
  assert.ok(html.includes('<strong>Customer confidential.</strong>'));
  assert.ok(!html.includes(DEFAULT_CLASSIFICATION));
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">/);
  assert.ok(!/https?:\/\//.test(html.replace(/http:\/\/www\.w3\.org\/[^"' ]*/g, '')), 'no network reference');
  assert.ok(!/white-space:\s*nowrap/.test(html));
});

test('pages: a hostile organisation name or classification is text everywhere it lands', () => {
  const { branding } = resolveBranding({ organization: HOSTILE_ORG, classification: HOSTILE_CLASS });
  for (const html of [shell(branding), (() => { setBranding(branding); try { return detailsPage({ graph, inventory, generator: 'SpartanAtlas test' }); } finally { setBranding(null); } })()]) {
    assert.ok(!html.includes('<script>alert'), 'no script element');
    assert.ok(!/<img src=x/i.test(html), 'no injected element');
    assert.equal((html.match(/<\/style>/g) ?? []).length, (html.match(/<style[ >]/g) ?? []).length, 'the style element is not closed early');
    assert.ok(html.includes('&lt;script&gt;'));
    // In the running header the text is one CSS string: quotes and "<" are escaped.
    const header = /@top-right \{ content: ("(?:[^"\\\n]|\\.)*");/.exec(html);
    assert.ok(header, 'the classification is one closed CSS string');
    assert.ok(header[1].includes('\\"; } body'));
    assert.ok(!header[1].includes('<'));
    const left = /@top-left \{ content: ("(?:[^"\\\n]|\\.)*") " · "/.exec(html);
    assert.ok(left && !left[1].includes('<'));
  }
  assert.equal(activeBranding(), null);
});

test('pages: every existing report takes the branding through the shell', () => {
  setBranding(resolveBranding({ organization: 'Contoso Managed Services', classification: 'Internal' }).branding);
  try {
    const html = summaryReport({ graph, inventory, generator: 'SpartanAtlas test' });
    assert.ok(html.includes('Contoso Managed Services'));
    assert.ok(html.includes(GENERATED_WITH));
    assert.ok(detailsPage({ graph, inventory, generator: 'SpartanAtlas test' }).includes('Contoso Managed Services'));
  } finally { setBranding(null); }
  assert.ok(!summaryReport({ graph, inventory, generator: 'SpartanAtlas test' }).includes(GENERATED_WITH));
});

// ---------------------------------------------------------------- Word

const docxParts = (buffer) => new Map(readZipSafe(buffer).map((e) => [e.name, e.data]));

test('docx: organisation, classification, accent and a PNG logo are written; the package stays well-formed', () => {
  const logo = loadLogo(write('word.png', png(300, 100)));
  const parts = docxParts(buildDocx({ title: 'Estate', sections: [{ heading: 'One', blocks: ['text'] }], generator: 'SpartanAtlas test', ...docxBranding({ organization: `Contoso & <Sons> "Ltd"`, classification: HOSTILE_CLASS, accent: checkAccent('#0b6e4f'), logo }) }));
  for (const [name, data] of parts) if (/\.(xml|rels)$/.test(name)) assertWellFormed(data.toString('utf8'), name);
  const doc = parts.get('word/document.xml').toString('utf8');
  assert.ok(doc.includes('Contoso &amp; &lt;Sons&gt; &quot;Ltd&quot;'));
  const footer = parts.get('word/footer1.xml').toString('utf8');
  assert.ok(footer.includes('Generated with SpartanAtlas test'));
  assert.ok(footer.includes('Contoso &amp; &lt;Sons&gt;'));
  assert.ok(!footer.includes('<script>'));
  assert.ok(parts.get('word/styles.xml').toString('utf8').includes('0B6E4F'));
  assert.ok([...parts.keys()].some((n) => /^word\/media\/.+\.png$/.test(n)), 'the logo is embedded');
  // An SVG or GIF logo is left out of a Word file; an accent that is not a colour is ignored.
  assert.equal(docxBranding({ logo: loadLogo(write('w.svg', SAFE_SVG)) }).logo, undefined);
  assert.equal(docxBranding({ logo: loadLogo(write('w.gif', GIF)) }).logo, undefined);
  const odd = docxParts(buildDocx({ title: 'Estate', sections: [], generator: 'g', accent: '"/><w:evil/>' }));
  assert.ok(odd.get('word/styles.xml').toString('utf8').includes('1B2A44'));
  assertWellFormed(odd.get('word/styles.xml').toString('utf8'), 'styles');
});

test('docx: with no branding the Word export is byte for byte what it was', () => {
  const plain = toDocx(graph, inventory, { title: 'Estate', generator: 'SpartanAtlas test' });
  assert.deepEqual(toDocx(graph, inventory, { title: 'Estate', generator: 'SpartanAtlas test', branding: null }), plain);
  setBranding(resolveBranding({ organization: 'Contoso Managed Services' }).branding);
  try {
    const branded = toDocx(graph, inventory, { title: 'Estate', generator: 'SpartanAtlas test' });
    assert.notDeepEqual(branded, plain);
    assert.ok(docxParts(branded).get('word/document.xml').toString('utf8').includes('Contoso Managed Services'));
  } finally { setBranding(null); }
});

// ---------------------------------------------------------------- options and configuration

test('options: command-line values win over the configuration; a broken logo there is a warning, here an error', () => {
  const cwd = join(dir, 'cfg');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'logo.png'), png(64, 64));
  writeFileSync(join(cwd, 'spartanatlas.config.json'), JSON.stringify({ schema: 'spartanatlas.config/v1', branding: { organisation: 'From the file', logo: 'logo.png', accent: '#5ed6b4', classification: 'File label' } }));
  const fromFile = brandingFromOptions({}, { cwd, env: {} });
  assert.equal(fromFile.branding.organization, 'From the file');
  assert.equal(fromFile.branding.logo.type, 'png');
  assert.equal(fromFile.branding.classification, 'File label');
  const mixed = brandingFromOptions({ organization: 'From the option', classification: 'Option label' }, { cwd, env: {} });
  assert.equal(mixed.branding.organization, 'From the option');
  assert.equal(mixed.branding.classification, 'Option label');
  assert.equal(mixed.branding.logo.type, 'png');
  assert.equal(brandingFromOptions({ organisation: 'British spelling' }, { cwd: dir, env: {} }).branding.organization, 'British spelling');
  // No file, no options: nothing.
  assert.deepEqual(brandingFromOptions({}, { cwd: dir, env: {} }), { branding: null, warnings: [] });
  // The file's logo is wrong: the rest still applies.
  writeFileSync(join(cwd, 'logo.png'), '<svg/>');
  const broken = brandingFromOptions({}, { cwd, env: {} });
  assert.equal(broken.branding.logo, null);
  assert.equal(broken.branding.organization, 'From the file');
  assert.match(broken.warnings.join(' '), /logo is left out/);
  assert.throws(() => brandingFromOptions({ logo: 'logo.png' }, { cwd, env: {} }), BrandingError);
  // A configuration that is not JSON never stops a command.
  writeFileSync(join(cwd, 'spartanatlas.config.json'), '{ not json');
  assert.match(brandingFromOptions({}, { cwd, env: {} }).warnings.join(' '), /could not be read/);
  // SPARTANATLAS_CONFIG names the file when --config does not.
  const other = write('other/atlas.json', JSON.stringify({ branding: { organization: 'From the environment' } }));
  assert.equal(brandingFromOptions({}, { cwd: dir, env: { SPARTANATLAS_CONFIG: other } }).branding.organization, 'From the environment');
});

test('configuration: accent, classification and rules are known settings and are checked', () => {
  const check = (config) => validateConfig({ schema: 'spartanatlas.config/v1', ...config });
  const errors = (config) => { const res = check(config); return (res.errors ?? res.problems ?? []).map((e) => `${e.path} ${e.message}`).join('\n'); };
  assert.equal(errors({ branding: { organisation: 'Contoso', accent: '#0b6e4f', classification: 'Internal' }, rules: { file: 'rules.json', set: 'storage' } }), '');
  assert.match(errors({ branding: { accent: 'green' } }), /#rrggbb/);
  assert.match(errors({ branding: { accent: '#0b6e4f; }' } }), /#rrggbb/);
  assert.match(errors({ rules: { set: 'storage' } }), /rules\.file/);
  assert.match(errors({ rules: { file: 'https://example.invalid/rules.json' } }), /not an address/);
  assert.match(errors({ rules: { file: 'rules.json', code: 'x' } }), /Unknown setting/);
});

test('command line: branding options reach a report; a bad logo stops with a clear message and writes nothing', () => {
  const out = join(dir, 'cli');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, SPARTANATLAS_CONFIG: '' } });
  const good = run('report', INV, '--type', 'summary', '--html-only', '--out', join(out, 'summary.pdf'), '--organization', 'Contoso <b>Managed</b>', '--logo', write('cli.png', png(64, 64)), '--accent', '#5ed6b4', '--classification', 'Customer confidential');
  assert.equal(good.status, 0, good.stderr);
  const html = readFileSync(join(out, 'summary.html'), 'utf8');
  assert.ok(html.includes('Contoso &lt;b&gt;Managed&lt;/b&gt;'));
  assert.ok(html.includes(GENERATED_WITH));
  assert.ok(html.includes('Customer confidential'));
  assert.ok(html.includes('--accent: #5ed6b4'));
  const bad = run('report', INV, '--type', 'summary', '--html-only', '--out', join(out, 'bad.pdf'), '--logo', write('evil.png', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /name says PNG but its content is not a PNG image/);
  assert.ok(!existsSync(join(out, 'bad.html')));
  const accent = run('report', INV, '--type', 'summary', '--html-only', '--out', join(out, 'accent.pdf'), '--accent', 'javascript:alert(1)');
  assert.equal(accent.status, 0, accent.stderr);
  assert.match(accent.stderr, /six-digit hex value/);
  assert.ok(!readFileSync(join(out, 'accent.html'), 'utf8').includes('javascript:alert'));
  // Nothing given: the page carries no branding line.
  const plain = run('report', INV, '--type', 'summary', '--html-only', '--out', join(out, 'plain.pdf'));
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!readFileSync(join(out, 'plain.html'), 'utf8').includes(GENERATED_WITH));
});
