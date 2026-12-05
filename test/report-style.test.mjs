// Static checks on the report's markup and print styles: tables must fit the page,
// the cover and summary pages exist, and the page loads nothing from the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { detailsPage } from '../src/report/details-page.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const ICON = 'data:image/png;base64,iVBORw0KGgo=';

function render(opts = {}) {
  const text = readFileSync(join(ROOT, 'examples', 'azure-subscription', 'inventory.json'), 'utf8');
  const graph = normalizeAzureInventory(text, { sourcePath: 'examples/azure-subscription/inventory.json' });
  return detailsPage({ graph, inventory: JSON.parse(text), title: 'Report "T" </style>', subtitle: 'S', generator: 'test', iconDataUri: ICON, ...opts });
}
const css = (html) => html.match(/<style>([\s\S]*?)<\/style>/)[1];
const printCss = (html) => css(html).slice(css(html).indexOf('@media print'));

test('report CSS never forbids wrapping, and every table has a fixed layout', () => {
  const html = render();
  assert.doesNotMatch(css(html), /nowrap/i);
  assert.doesNotMatch(printCss(html), /white-space:\s*pre(;|\s|})/);
  assert.match(css(html), /table\s*\{[^}]*table-layout:\s*fixed/);
  assert.match(css(html), /code\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(css(html), /min-width:\s*(\d{3,}px|[2-9]\d+rem)/, 'no minimum width wider than a page');
  // Every data table declares its column widths.
  const tables = html.match(/<table[^>]*>(<colgroup>)?/g);
  assert.ok(tables.length > 20);
  for (const t of tables) assert.ok(t.endsWith('<colgroup>'), t);
});

test('report has a cover, an executive summary and contents with page breaks for print', () => {
  const html = render();
  assert.match(html, /<header class="cover"[\s\S]*SpartanAtlas[\s\S]*Confidential – contains infrastructure details/);
  assert.match(html, new RegExp(`<img src="${ICON.replace(/[+/]/g, '\\$&')}"`));
  for (const label of ['Resources', 'Resource groups', 'Links', 'Secrets hidden']) assert.match(html, new RegExp(`<span class="stat-label">${label}</span>`));
  assert.match(html, /<h2 id="exec-h">Executive summary<\/h2>/);
  assert.match(html, /<th scope="row">Secrets<\/th>/);
  assert.match(html, /class="bars"/);
  assert.match(html, /<h2 id="toc-h">Contents<\/h2>/);
  assert.match(html, /class="leader"/);
  assert.match(printCss(html), /\.cover\s*\{[^}]*break-after:\s*page/);
  assert.match(printCss(html), /\.group\s*\{[^}]*break-before:\s*page/);
  assert.match(printCss(html), /\.res-top\s*\{[^}]*break-inside:\s*avoid/);
  assert.match(printCss(html), /h2, h3, h4[^{]*\{[^}]*break-after:\s*avoid/);
  assert.match(html, /<section class="resource cat-(compute|network|storage|security|identity|data|integration|management|other)"/);
});

test('the running header escapes the title so it cannot close the style element', () => {
  const html = render();
  assert.equal(html.match(/<\/style>/g).length, 1);
  assert.match(printCss(html), /@top-left \{ content: "Report \\"T\\" \\3C \/style>"/);
});

test('the report loads nothing from the network', () => {
  const html = render();
  for (const [, url] of html.matchAll(/<(?:link|script|img)\b[^>]*\b(?:src|href)="([^"]*)"/g)) assert.match(url, /^data:/, url);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(css(html), /url\(|@import|@font-face/i);
});
