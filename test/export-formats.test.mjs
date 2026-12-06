// The Visio (.vsdx), Word (.docx), SVG, PNG and JSON exports.
// Every name, address and "secret" in these tests is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';
import { findBrowser } from '../src/report/pdf.mjs';
import { readZipEntries } from '../src/util/zip.mjs';
import { buildScene, MAX_SHAPES_PER_PAGE, MAX_OUTSIDE_SHAPES, cleanText, escXml } from '../src/export/diagram-scene.mjs';
import { toVsdx, visioPageNames } from '../src/export/vsdx.mjs';
import { toDrawio } from '../src/export/drawio.mjs';
import { buildDocx, documentModel, toDocx, heading, para, bullets, table, pageBreak, DOCX_PROVIDER_TEXT, MAX_DOCX_CELL_CHARS } from '../src/export/docx.mjs';
import { toSvgPages, pageSlug, svgToPng, pngSize, pngScale, localIcons, PNG_MAX_SIDE } from '../src/export/image.mjs';
import { exportObject, toExportJson, EXPORT_SCHEMA } from '../src/export/json.mjs';
import { EXPORT_FORMATS } from '../src/cli/export-formats.mjs';
import { toCsv } from '../src/export/csv.mjs';
import { xmlSafe } from '../src/export/xlsx.mjs';
import { buildTables } from '../src/export/tables.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const OPTS = { title: 'Atlas Outfitters estate', generator: 'SpartanAtlas test' };
const SUB = '00000000-0000-0000-0000-000000000000';
const RG = `/subscriptions/${SUB}/resourceGroups/rg-fiction`;

function load(relative) {
  const text = readFileSync(join(ROOT, relative), 'utf8');
  return { graph: normalizeAzureInventory(text, { sourcePath: relative }), inventory: JSON.parse(text) };
}
function fromInventory(inventory, sourcePath = 'fixtures/built.json') {
  return { graph: normalizeAzureInventory(JSON.stringify(inventory, null, 2), { sourcePath }), inventory };
}
const GOV = load('examples/azure-governance/inventory.json');
const EMPTY = load('test/fixtures/empty-inventory.json');

// ---------------------------------------------------------------- a strict XML checker
// Elements, attributes, text and the XML declaration. It fails on unbalanced tags,
// unquoted or repeated attributes, a raw "&" or "<" where one is not allowed, and
// characters XML 1.0 forbids.

const NAME = '[A-Za-z_][A-Za-z0-9_.:-]*';
const ENTITY_OK = /&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)/;
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const decode = (s) => s.replace(/&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);/g, (m, e) => (
  { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e] ?? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))));

function parseXml(text, label = 'xml') {
  const fail = (message, at) => { throw new Error(`${label}: ${message} at offset ${at}: ${JSON.stringify(text.slice(Math.max(0, at - 30), at + 50))}`); };
  if (ILLEGAL.test(text)) fail('a character XML 1.0 forbids', text.search(ILLEGAL));
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const declaration = /^<\?xml [^?]*\?>\s*/.exec(text);
  if (declaration) i = declaration[0].length;
  const openTag = new RegExp(`<(${NAME})`, 'y');
  const attribute = new RegExp(`\\s+(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'y');
  const tagEnd = /\s*(\/?)>/y;
  const closeTag = new RegExp(`</(${NAME})\\s*>`, 'y');
  while (i < text.length) {
    if (text[i] !== '<') {
      let next = text.indexOf('<', i);
      if (next < 0) next = text.length;
      const chunk = text.slice(i, next);
      if (ENTITY_OK.test(chunk)) fail('a raw "&" in text', i + chunk.search(ENTITY_OK));
      if (stack.length === 1 && chunk.trim()) fail('text outside the root element', i);
      stack[stack.length - 1].text += decode(chunk);
      i = next;
      continue;
    }
    closeTag.lastIndex = i;
    const close = closeTag.exec(text);
    if (close) {
      const open = stack.pop();
      if (stack.length === 0 || open.name !== close[1]) fail(`</${close[1]}> does not close <${open?.name}>`, i);
      i = closeTag.lastIndex;
      continue;
    }
    openTag.lastIndex = i;
    const open = openTag.exec(text);
    if (!open) fail('not a tag', i);
    const element = { name: open[1], attrs: {}, children: [], text: '' };
    i = openTag.lastIndex;
    for (;;) {
      attribute.lastIndex = i;
      const a = attribute.exec(text);
      if (!a) break;
      const value = a[2] ?? a[3];
      if (Object.hasOwn(element.attrs, a[1])) fail(`attribute ${a[1]} is repeated`, i);
      if (ENTITY_OK.test(value)) fail(`a raw "&" in attribute ${a[1]}`, i);
      element.attrs[a[1]] = decode(value);
      i = attribute.lastIndex;
    }
    tagEnd.lastIndex = i;
    const end = tagEnd.exec(text);
    if (!end) fail(`<${element.name}> is not closed, or has an unquoted attribute`, i);
    i = tagEnd.lastIndex;
    if (stack.length === 1 && root.children.length) fail('a second root element', i);
    stack[stack.length - 1].children.push(element);
    if (!end[1]) stack.push(element);
  }
  if (stack.length !== 1) fail(`<${stack[stack.length - 1].name}> is never closed`, text.length);
  if (root.children.length !== 1) fail('no root element', 0);
  return root.children[0];
}
const all = (element, name, out = []) => {
  for (const c of element.children) { if (c.name === name) out.push(c); all(c, name, out); }
  return out;
};
const textOf = (element) => element.text + element.children.map(textOf).join('');

/** Open an OPC package and check what every OPC consumer relies on. Returns { names, xml(name), part(name) }. */
function openPackage(buffer, label) {
  const zip = readZipEntries(buffer);
  const names = zip.names();
  assert.equal(new Set(names).size, names.length, `${label}: no entry is repeated`);
  for (const n of names) assert.ok(!n.startsWith('/') && !n.split('/').includes('..') && !n.includes('\\'), `${label}: entry name ${n} is a plain relative path`);
  const xmlNames = names.filter((n) => /\.(xml|rels)$/.test(n));
  const parsed = new Map(xmlNames.map((n) => [n, parseXml(zip.read(n).toString('utf8'), `${label}:${n}`)]));

  // Content types: every part has one, and every override names a part that exists.
  const types = parsed.get('[Content_Types].xml');
  assert.ok(types, `${label}: has [Content_Types].xml`);
  const defaults = new Map(all(types, 'Default').map((d) => [d.attrs.Extension.toLowerCase(), d.attrs.ContentType]));
  const overrides = new Map(all(types, 'Override').map((o) => [o.attrs.PartName, o.attrs.ContentType]));
  for (const part of overrides.keys()) assert.ok(names.includes(part.slice(1)), `${label}: content type override ${part} names a part in the package`);
  for (const n of names) {
    if (n === '[Content_Types].xml') continue;
    assert.ok(overrides.has(`/${n}`) || defaults.has(n.split('.').pop().toLowerCase()), `${label}: ${n} has a content type`);
  }

  // Relationships: every target exists, IDs are unique in each part, nothing points outside the package.
  const rels = new Map();
  for (const n of names.filter((x) => x.endsWith('.rels'))) {
    const dir = n.replace(/_rels\/[^/]+$/, '');
    const ids = new Set();
    for (const r of all(parsed.get(n), 'Relationship')) {
      assert.ok(!ids.has(r.attrs.Id), `${label}: ${n} repeats ${r.attrs.Id}`);
      ids.add(r.attrs.Id);
      assert.equal(r.attrs.TargetMode, undefined, `${label}: ${n} has no external relationship`);
      const target = join('/', dir, r.attrs.Target).slice(1).split('\\').join('/');
      assert.ok(names.includes(target), `${label}: ${n} -> ${r.attrs.Target} resolves to a part (${target})`);
    }
    rels.set(n, all(parsed.get(n), 'Relationship').map((r) => r.attrs));
  }
  assert.ok(rels.has('_rels/.rels'), `${label}: has the package relationships`);
  return { names, rels, overrides, xml: (n) => parsed.get(n), raw: (n) => zip.read(n), text: () => xmlNames.map((n) => zip.read(n).toString('utf8')).join('\n') };
}

/** Parse a .vsdx into pages of shapes and connects, checking the structure on the way. */
function readVsdx(buffer, label = 'vsdx') {
  const pkg = openPackage(buffer, label);
  assert.equal(pkg.overrides.get('/visio/document.xml'), 'application/vnd.ms-visio.drawing.main+xml');
  assert.equal(pkg.overrides.get('/visio/pages/pages.xml'), 'application/vnd.ms-visio.pages+xml');
  assert.equal(pkg.rels.get('_rels/.rels').find((r) => r.Target === 'visio/document.xml').Type, 'http://schemas.microsoft.com/visio/2010/relationships/document');
  const doc = pkg.xml('visio/document.xml');
  assert.equal(doc.name, 'VisioDocument');
  assert.equal(doc.attrs.xmlns, 'http://schemas.microsoft.com/office/visio/2012/main');
  assert.ok(all(doc, 'StyleSheet').some((s) => s.attrs.ID === '0'), `${label}: style sheet 0 exists, because every shape names it`);
  const index = pkg.xml('visio/pages/pages.xml');
  const pageRels = new Map(pkg.rels.get('visio/pages/_rels/pages.xml.rels').map((r) => [r.Id, r]));
  const pages = all(index, 'Page').map((p, i) => {
    assert.equal(p.attrs.ID, String(i));
    const rel = pageRels.get(all(p, 'Rel')[0].attrs['r:id']);
    assert.equal(rel.Type, 'http://schemas.microsoft.com/visio/2010/relationships/page');
    assert.match(rel.Target, /^page\d+\.xml$/, 'page parts have fixed names');
    assert.equal(pkg.overrides.get(`/visio/pages/${rel.Target}`), 'application/vnd.ms-visio.page+xml');
    const cells = Object.fromEntries(all(p, 'Cell').map((c) => [c.attrs.N, Number(c.attrs.V)]));
    const content = pkg.xml(`visio/pages/${rel.Target}`);
    assert.equal(content.name, 'PageContents');
    const shapes = all(content, 'Shape').map((s) => {
      const direct = Object.fromEntries(s.children.filter((c) => c.name === 'Cell').map((c) => [c.attrs.N, c.attrs.V]));
      const section = (n) => s.children.find((c) => c.name === 'Section' && c.attrs.N === n);
      const data = Object.fromEntries((section('Property')?.children ?? []).map((row) => [row.attrs.N, row.children.find((c) => c.attrs.N === 'Value').attrs.V]));
      const labels = Object.fromEntries((section('Property')?.children ?? []).map((row) => [row.attrs.N, row.children.find((c) => c.attrs.N === 'Label').attrs.V]));
      const user = Object.fromEntries((section('User')?.children ?? []).map((row) => [row.attrs.N, row.children.find((c) => c.attrs.N === 'Value').attrs.V]));
      const text = s.children.find((c) => c.name === 'Text');
      assert.ok(section('Geometry'), `${label}: shape ${s.attrs.ID} has a geometry`);
      for (const [k, v] of Object.entries(direct)) if (!['FillForegnd', 'LineColor', 'TextBkgnd', 'Relationships'].includes(k)) assert.ok(Number.isFinite(Number(v)), `${label}: cell ${k} of shape ${s.attrs.ID} is a number (${v})`);
      return { id: s.attrs.ID, name: s.attrs.Name, cells: direct, data, labels, user, text: text ? textOf(text) : '', oneD: direct.BeginX !== undefined };
    });
    const ids = new Set(shapes.map((s) => s.id));
    assert.equal(ids.size, shapes.length, `${label}: shape IDs are unique on page ${p.attrs.Name}`);
    const connects = all(content, 'Connect').map((c) => c.attrs);
    for (const c of connects) {
      assert.ok(ids.has(c.FromSheet) && ids.has(c.ToSheet), `${label}: a connect names shapes on its page`);
      assert.ok(shapes.find((s) => s.id === c.FromSheet).oneD, `${label}: a connect starts at a 1-D shape`);
    }
    // Nothing is placed outside the page.
    for (const s of shapes.filter((x) => !x.oneD)) {
      const x = Number(s.cells.PinX);
      const y = Number(s.cells.PinY);
      assert.ok(x - Number(s.cells.Width) / 2 >= -0.001 && x + Number(s.cells.Width) / 2 <= cells.PageWidth + 0.001, `${label}: shape ${s.name} is inside the page width`);
      assert.ok(y - Number(s.cells.Height) / 2 >= -0.001 && y + Number(s.cells.Height) / 2 <= cells.PageHeight + 0.001, `${label}: shape ${s.name} is inside the page height`);
    }
    return { name: p.attrs.Name, width: cells.PageWidth, height: cells.PageHeight, shapes, connects };
  });
  assert.ok(pages.length >= 1);
  return { pkg, pages };
}

function readDocx(buffer, label = 'docx') {
  const pkg = openPackage(buffer, label);
  assert.equal(pkg.overrides.get('/word/document.xml'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml');
  const doc = pkg.xml('word/document.xml');
  const body = doc.children.find((c) => c.name === 'w:body');
  const paragraphs = all(body, 'w:p').map((p) => ({
    style: all(p, 'w:pStyle')[0]?.attrs['w:val'] ?? null,
    text: all(p, 'w:t').map((t) => t.text).join(''),
  }));
  const tables = all(body, 'w:tbl').map((t) => all(t, 'w:tr').map((r) => all(r, 'w:tc').map((c) => all(c, 'w:t').map((x) => x.text).join(''))));
  const instructions = [...all(doc, 'w:instrText'), ...all(pkg.xml('word/footer1.xml'), 'w:instrText')].map((i) => i.text.trim());
  return { pkg, doc, body, paragraphs, tables, instructions, text: paragraphs.map((p) => p.text).join('\n') };
}

// ---------------------------------------------------------------- fixtures

// One resource whose name, group and tags try everything: markup, quotes, control
// characters, a lone surrogate, a spreadsheet formula, a field instruction and a path.
const HOSTILE_NAME = 'vm "one" <b>&amp; \'two\' ]]> <Text><Shape>\u0001\u000B\uD800 =HYPERLINK("http:evil.example","x") ..\\..\\etc\\passwd';
const HOSTILE_GROUP = 'rg <fiction> & "co" { HYPERLINK "http://evil.example" }';
const HOSTILE = fromInventory({
  format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB },
  resources: [
    { id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-one`, name: HOSTILE_NAME, type: 'Microsoft.Compute/virtualMachines', location: 'westus3', resourceGroup: HOSTILE_GROUP, subscriptionId: SUB, tags: { 'a<b': '=cmd|calc', path: '..\\..\\windows' } },
    { id: `${RG}/providers/Microsoft.Storage/storageAccounts/stfiction`, name: '<svg onload=alert(1)>', type: 'Microsoft.Storage/storageAccounts', location: 'westus3', resourceGroup: HOSTILE_GROUP, subscriptionId: SUB },
  ],
}, 'fixtures/hostile.json');
const HOSTILE_SHOWN = cleanText(HOSTILE_NAME).replace(/[\n\t]+/g, ' ').trim();

const SECRETS = ['FictToken-9f8e7d6c5b4a3f2e1d0c', 'FictKey0123456789abcdefFictKey0123456789abcdef==', 'FictPassw0rd-Hunter2'];
const SECRET = fromInventory({
  format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB },
  resources: [
    { id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-secret`, name: 'vm-secret', type: 'Microsoft.Compute/virtualMachines', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB,
      tags: { apiToken: SECRETS[0], note: `DefaultEndpointsProtocol=https;AccountKey=${SECRETS[1]}`, owner: 'fictionadmin' },
      properties: { osProfile: { adminUsername: 'fictionadmin', adminPassword: SECRETS[2] } } },
    { id: `${RG}/providers/Microsoft.Storage/storageAccounts/stsecret`, name: `Password=${SECRETS[2]}`, type: 'Microsoft.Storage/storageAccounts', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB },
  ],
}, 'fixtures/secrets.json');

function largeInventory(count) {
  const kinds = [['Microsoft.Compute/virtualMachines', 'vm'], ['Microsoft.Storage/storageAccounts', 'st'], ['Microsoft.KeyVault/vaults', 'kv'], ['Microsoft.Network/publicIPAddresses', 'pip'], ['Microsoft.Logic/workflows', 'logic']];
  const resources = Array.from({ length: count }, (_, i) => {
    const [type, prefix] = kinds[i % kinds.length];
    const name = `${prefix}-fiction-${String(i).padStart(4, '0')}`;
    return { id: `${RG}/providers/${type}/${name}`, name, type, location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB };
  });
  return fromInventory({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB }, resources }, 'fixtures/large.json');
}

// ---------------------------------------------------------------- the layout

test('scene: the governance sample gives an overview, a topology page and one page per resource group', () => {
  const scene = buildScene(GOV.graph, OPTS);
  const groups = GOV.graph.groups.map((g) => g.name).sort();
  assert.deepEqual(scene.pages.map((p) => p.name), ['Overview', 'Network topology', ...groups]);
  for (const page of scene.pages) {
    assert.ok(page.width > 0 && page.height > 0);
    const byId = new Map(page.shapes.map((s) => [s.id, s]));
    assert.equal(byId.size, page.shapes.length);
    for (const s of page.shapes) {
      assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= page.width && s.y + s.h <= page.height, `${page.name}: ${s.title} is on the page`);
      if (s.parent !== null) {
        const p = byId.get(s.parent);
        assert.ok(p.kind === 'container' && s.x >= p.x && s.y >= p.y + p.headerH && s.x + s.w <= p.x + p.w && s.y + s.h <= p.y + p.h, `${page.name}: ${s.title} is inside its container`);
      }
    }
    // No two resources overlap.
    const boxes = page.shapes.filter((s) => s.kind === 'resource');
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${page.name}: ${a.title} and ${b.title} do not overlap`);
      }
    }
    for (const c of page.connectors) assert.ok(byId.has(c.from) && byId.has(c.to) && c.label, `${page.name}: a connector joins two shapes and says what it is`);
  }
  // Every resolved resource is drawn on its group's page, with its shape data.
  const web = scene.pages.find((p) => p.name === 'rg-prod-web');
  const vm = web.shapes.find((s) => s.title === 'vm-web-01');
  const data = Object.fromEntries(vm.data.map((d) => [d.key, d.value]));
  assert.match(data.resourceId, /\/resourceGroups\/rg-prod-web\/providers\/Microsoft\.Compute\/virtualMachines\/vm-web-01$/);
  assert.equal(data.type, 'microsoft.compute/virtualmachines');
  assert.equal(data.group, 'rg-prod-web');
  assert.equal(data.region, 'westus3');
  assert.ok(vm.lines.includes('Virtual machine'), 'a shape is labelled with its name and its type');
  assert.ok(web.connectors.some((c) => c.label === 'uses network interface'), 'a connector is labelled with the relationship');
  assert.deepEqual(buildScene(GOV.graph, OPTS), scene, 'the layout is deterministic');
});

test('scene: nothing to draw still gives one page that says so', () => {
  const scene = buildScene(EMPTY.graph, OPTS);
  assert.deepEqual(scene.pages.map((p) => p.name), ['Overview']);
  assert.ok(scene.pages[0].shapes.some((s) => s.lines.includes('There are no resources in this export.')));
  assert.equal(buildScene({ format: 'spartanatlas.graph/v1', sources: [], nodes: [], edges: [], groups: [] }).pages.length, 1);
});

test('scene: a large resource group is split into pages that say what they hold', () => {
  const { graph } = largeInventory(450);
  const scene = buildScene(graph, OPTS);
  assert.equal(scene.maxShapes, MAX_SHAPES_PER_PAGE);
  assert.deepEqual(scene.pages.map((p) => p.name), ['rg-fiction (1 of 3)', 'rg-fiction (2 of 3)', 'rg-fiction (3 of 3)']);
  const drawn = new Set();
  scene.pages.forEach((page, i) => {
    const resources = page.shapes.filter((s) => s.kind === 'resource');
    assert.ok(resources.length <= MAX_SHAPES_PER_PAGE, `${page.name}: at most ${MAX_SHAPES_PER_PAGE} resources`);
    for (const r of resources) { assert.ok(!drawn.has(r.nodeId), 'no resource is drawn twice'); drawn.add(r.nodeId); }
    assert.match(page.notes[0], new RegExp(`^Part ${i + 1} of 3: resources \\d+ to \\d+ of 450\\. A page holds at most ${MAX_SHAPES_PER_PAGE} so it stays readable\\.$`));
    assert.ok(page.shapes.some((s) => s.role === 'page-note' && s.lines[0] === page.notes[0]), 'the note is drawn on the page');
    assert.ok(page.shapes.some((s) => s.role === 'group' && s.title === 'rg-fiction (450 resources)'), 'the group box gives the full count');
    assert.ok(page.width < 3200, `${page.name} wraps instead of growing sideways (${page.width}px)`);
  });
  assert.equal(drawn.size, 450, 'every resource is on exactly one page');

  // A smaller cap gives more pages; a cap is never less than one.
  assert.equal(buildScene(graph, { ...OPTS, maxShapes: 100 }).pages.length, 5);
  assert.equal(buildScene(largeInventory(3).graph, { ...OPTS, maxShapes: 0 }).pages.length, 1);
});

test('scene: many groups split the overview, and links to parts that are not drawn are counted, not dropped silently', () => {
  // 12 groups with a cap of 5: three overview pages.
  const resources = Array.from({ length: 12 }, (_, i) => ({
    id: `/subscriptions/${SUB}/resourceGroups/rg-${i}/providers/Microsoft.Storage/storageAccounts/st${i}`, name: `st${i}`, type: 'Microsoft.Storage/storageAccounts', location: 'westus3', resourceGroup: `rg-${i}`, subscriptionId: SUB,
  }));
  const many = fromInventory({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB }, resources });
  const names = buildScene(many.graph, { ...OPTS, maxShapes: 5 }).pages.map((p) => p.name);
  assert.deepEqual(names.slice(0, 3), ['Overview (1 of 3)', 'Overview (2 of 3)', 'Overview (3 of 3)']);

  // A virtual machine and its disks in a group split in two: the page says which links are not drawn.
  const vm = { id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-a`, name: 'vm-a', type: 'Microsoft.Compute/virtualMachines', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB,
    properties: { storageProfile: { dataDisks: Array.from({ length: 6 }, (_, i) => ({ lun: i, managedDisk: { id: `${RG}/providers/Microsoft.Compute/disks/disk-${i}` } })) } } };
  const disks = Array.from({ length: 6 }, (_, i) => ({ id: `${RG}/providers/Microsoft.Compute/disks/disk-${i}`, name: `disk-${i}`, type: 'Microsoft.Compute/disks', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB }));
  const linked = fromInventory({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB }, resources: [vm, ...disks] });
  assert.equal(linked.graph.edges.filter((e) => e.kind === 'disk').length, 6);
  const parts = buildScene(linked.graph, { ...OPTS, maxShapes: 4 }).pages;
  assert.equal(parts.length, 2);
  const drawn = parts.reduce((n, p) => n + p.connectors.length, 0);
  const counted = parts.flatMap((p) => p.notes).map((n) => /^(\d+) links? to resources on the other pages/.exec(n)).filter(Boolean).reduce((n, m) => n + Number(m[1]), 0);
  assert.ok(counted > 0, 'a page says how many links it does not draw');
  assert.equal(drawn + counted / 2, 6, 'every link is either drawn or counted on both pages it would join');
  assert.ok(MAX_OUTSIDE_SHAPES >= 10);
});

// ---------------------------------------------------------------- Visio

test('vsdx: the package has every required part, each part is well-formed XML, and types and relationships resolve', () => {
  const buffer = toVsdx(GOV.graph, OPTS);
  assert.equal(buffer.subarray(0, 2).toString('latin1'), 'PK');
  const { pkg, pages } = readVsdx(buffer);
  for (const required of ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'visio/document.xml', 'visio/_rels/document.xml.rels', 'visio/pages/pages.xml', 'visio/pages/_rels/pages.xml.rels', 'visio/pages/page1.xml']) {
    assert.ok(pkg.names.includes(required), `has ${required}`);
  }
  assert.ok(!pkg.names.some((n) => /vba|macro|\.bin$|media\//i.test(n)), 'no macro, binary or media part');
  const scene = buildScene(GOV.graph, OPTS);
  assert.deepEqual(pages.map((p) => p.name), scene.pages.map((p) => p.name), 'the same pages as the layout (and as the draw.io export)');
  assert.equal(textOf(all(pkg.xml('docProps/core.xml'), 'dc:title')[0]), OPTS.title);
  assert.equal(textOf(all(pkg.xml('docProps/core.xml'), 'dc:creator')[0]), OPTS.generator);
  assert.deepEqual(toVsdx(GOV.graph, OPTS), buffer, 'the file is reproducible');
});

test('vsdx: shapes carry name, type and shape data; connectors are labelled and glued; groups are containers', () => {
  const { pages } = readVsdx(toVsdx(GOV.graph, OPTS));
  const scene = buildScene(GOV.graph, OPTS);
  pages.forEach((page, i) => {
    const want = scene.pages[i];
    assert.equal(page.shapes.filter((s) => !s.oneD).length, want.shapes.length, `${page.name}: one 2-D shape per box`);
    assert.equal(page.shapes.filter((s) => s.oneD).length, want.connectors.length, `${page.name}: one 1-D shape per link`);
    assert.equal(page.connects.length, want.connectors.length * 2, `${page.name}: each connector is glued at both ends`);
    assert.ok(Math.abs(page.width - want.width / 96) < 0.001 && Math.abs(page.height - want.height / 96) < 0.001, 'page size in inches');
  });
  const web = pages.find((p) => p.name === 'rg-prod-web');
  const vm = web.shapes.find((s) => s.text.startsWith('vm-web-01'));
  assert.equal(vm.text, 'vm-web-01\nVirtual machine\nStandard_D4s_v5');
  assert.match(vm.data.resourceId, /virtualMachines\/vm-web-01$/);
  assert.equal(vm.labels.resourceId, 'Resource ID');
  assert.equal(vm.data.type, 'microsoft.compute/virtualmachines');
  assert.equal(vm.data.region, 'westus3');
  assert.equal(vm.data.group, 'rg-prod-web');
  assert.equal(vm.data.status, 'In this inventory');

  const link = web.shapes.find((s) => s.oneD && s.text === 'uses network interface');
  assert.ok(link, 'a connector is labelled with the relationship');
  assert.equal(link.data.Kind, 'network-interface');
  const glue = web.connects.filter((c) => c.FromSheet === link.id);
  assert.deepEqual(glue.map((c) => [c.FromCell, c.FromPart, c.ToCell, c.ToPart]), [['BeginX', '9', 'PinX', '3'], ['EndX', '12', 'PinX', '3']]);
  assert.equal(link.cells.EndArrow, '4');

  const group = web.shapes.find((s) => /^rg-prod-web \(\d+ resources\)$/.test(s.text));
  assert.equal(group.user.msvStructureType, 'Container');
  assert.match(group.cells.Relationships ?? '0', /^0$/);
  const network = pages.find((p) => p.name === 'Network topology');
  const subnet = network.shapes.find((s) => s.text.startsWith('snet-web'));
  assert.equal(subnet.user.msvStructureType, 'Container');
  assert.equal(subnet.data.type, 'microsoft.network/virtualnetworks/subnets');
  // A member names its container in the Relationships formula, and the container names its members.
  const xml = readVsdx(toVsdx(GOV.graph, OPTS)).pkg.raw(`visio/pages/page${pages.indexOf(web) + 1}.xml`).toString('utf8');
  assert.match(xml, new RegExp(`<Shape ID="${vm.id}"[^>]*>(?:(?!</Shape>).)*<Cell N="Relationships" V="0" F="SUM\\(DEPENDSON\\(4,Sheet\\.\\d+!SheetRef\\(\\)\\)\\)"/>`, 's'));
  assert.match(xml, new RegExp(`<Shape ID="${group.id}"[^>]*>(?:(?!</Shape>).)*<Cell N="Relationships" V="0" F="SUM\\(DEPENDSON\\(1,Sheet\\.\\d+!SheetRef\\(\\)`, 's'));
});

test('vsdx: hostile names stay text, and never reach a part name', () => {
  const { pkg, pages } = readVsdx(toVsdx(HOSTILE.graph, { title: 'T <&> "t"', generator: 'G' }), 'hostile vsdx');
  assert.deepEqual(pkg.names.filter((n) => n.startsWith('visio/pages/page')), ['visio/pages/pages.xml', 'visio/pages/page1.xml']);
  const page = pages[0];
  assert.ok(page.shapes.some((s) => s.text.startsWith(HOSTILE_SHOWN)), 'the name is shown as written, minus characters XML forbids');
  assert.ok(page.shapes.some((s) => s.text.startsWith('<svg onload=alert(1)>')));
  assert.ok(page.shapes.some((s) => s.data.group === HOSTILE_GROUP));
  assert.equal(all(pkg.xml('visio/pages/page1.xml'), 'Shape').length, page.shapes.length);
  assert.equal(textOf(all(pkg.xml('docProps/core.xml'), 'dc:title')[0]), 'T <&> "t"');
  assert.doesNotMatch(pkg.text(), /Hyperlink|TargetMode/, 'no hyperlink section and no external relationship');
  // Page names are legal and unique.
  assert.deepEqual(visioPageNames(['a'.repeat(40), 'a'.repeat(40), '', 'x\ny']), ['a'.repeat(31), `${'a'.repeat(27)} (2)`, 'Page-3', 'x y']);
});

test('vsdx: a large graph is split over pages and each page says so', () => {
  const { pages } = readVsdx(toVsdx(largeInventory(450).graph, OPTS), 'large vsdx');
  assert.deepEqual(pages.map((p) => p.name), ['rg-fiction (1 of 3)', 'rg-fiction (2 of 3)', 'rg-fiction (3 of 3)']);
  for (const page of pages) {
    assert.ok(page.shapes.filter((s) => s.data.type && !s.oneD).length <= MAX_SHAPES_PER_PAGE);
    assert.ok(page.shapes.some((s) => /^Part \d of 3: resources \d+ to \d+ of 450\./.test(s.text)), 'the note is in the file');
  }
});

// ---------------------------------------------------------------- Word

test('docx builder: title page, contents field, heading styles, lists, tables, footer and properties', () => {
  const buffer = buildDocx({
    title: 'Fiction estate', subtitle: 'A test document', generator: 'SpartanAtlas test',
    meta: [['Scope', 'everything'], ['Empty', ''], ['Count', 3]],
    sections: [
      { heading: 'First', level: 1, blocks: [para('Hello\nworld'), bullets(['one', 'two']), heading('Inner', 2), table([{ label: 'Name', width: 2 }, 'Count'], [['a', 1], ['b', null], [true, 'x'.repeat(MAX_DOCX_CELL_CHARS + 50)]]), pageBreak(), 'A plain string is a paragraph'] },
      { heading: 'Second', level: 7, blocks: [para('note', { style: 'note' }), table([], [])] },
      null,
    ],
  });
  const d = readDocx(buffer, 'builder docx');
  for (const required of ['word/document.xml', 'word/styles.xml', 'word/settings.xml', 'word/numbering.xml', 'word/footer1.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml', 'docProps/app.xml']) {
    assert.ok(d.pkg.names.includes(required), `has ${required}`);
  }
  assert.deepEqual(d.paragraphs.filter((p) => p.style === 'Title').map((p) => p.text), ['Fiction estate']);
  assert.deepEqual(d.paragraphs.filter((p) => p.style === 'Subtitle').map((p) => p.text), ['A test document']);
  assert.ok(d.text.includes('Scope: everything') && d.text.includes('Count: 3') && !d.text.includes('Empty:'));
  assert.deepEqual(d.paragraphs.filter((p) => /^Heading\d$/.test(p.style ?? '')).map((p) => [p.style, p.text]), [['Heading1', 'First'], ['Heading2', 'Inner'], ['Heading3', 'Second']]);
  // The styles the document names exist, and headings have outline levels for the contents field.
  const styles = d.pkg.xml('word/styles.xml');
  const ids = new Set(all(styles, 'w:style').map((s) => s.attrs['w:styleId']));
  for (const p of d.paragraphs) if (p.style) assert.ok(ids.has(p.style), `style ${p.style} is defined`);
  assert.ok(ids.has('AtlasTable'));
  assert.deepEqual(all(styles, 'w:outlineLvl').map((o) => o.attrs['w:val']), ['0', '1', '2']);
  // Contents: a TOC field with the headings as its current result.
  assert.deepEqual(d.instructions, ['TOC \\o "1-3" \\u', 'PAGE', 'NUMPAGES']);
  assert.deepEqual(d.paragraphs.filter((p) => /^TOC\d$/.test(p.style ?? '') && p.text).map((p) => [p.style, p.text]), [['TOC1', 'First'], ['TOC2', 'Inner'], ['TOC3', 'Second']]);
  const fields = all(d.doc, 'w:fldChar').map((f) => f.attrs['w:fldCharType']);
  assert.deepEqual(fields, ['begin', 'separate', 'end']);
  // Lists, line breaks and the table.
  assert.deepEqual(d.paragraphs.filter((p) => p.style === 'ListBullet').map((p) => p.text), ['one', 'two']);
  assert.equal(all(d.body, 'w:br').filter((b) => !b.attrs['w:type']).length, 1, 'a line break inside a paragraph');
  assert.equal(all(d.body, 'w:br').filter((b) => b.attrs['w:type'] === 'page').length, 3, 'after the title page, after the contents, and the one asked for');
  assert.equal(d.tables.length, 1, 'a table without columns is left out');
  assert.deepEqual(d.tables[0].slice(0, 3), [['Name', 'Count'], ['a', '1'], ['b', '']]);
  assert.equal(d.tables[0][3][0], 'yes');
  assert.equal(d.tables[0][3][1].length, MAX_DOCX_CELL_CHARS);
  assert.match(d.tables[0][3][1], /\[\.\.\.cut: see the Excel or JSON export for the full text\]$/);
  assert.equal(all(d.body, 'w:tblHeader').length, 1, 'the header row repeats on each page');
  const grid = all(d.body, 'w:gridCol').map((g) => Number(g.attrs['w:w']));
  assert.ok(grid.length === 2 && grid.every((w) => w >= 400) && grid.reduce((a, b) => a + b, 0) <= 9638, 'the columns fit the page');
  // Footer with page numbers, on every page but the title page.
  const footer = d.pkg.xml('word/footer1.xml');
  assert.match(all(footer, 'w:t').map((t) => t.text).join(''), /^Fiction estate {2}\| {2}SpartanAtlas testPage 1 of 1$/);
  assert.equal(all(d.body, 'w:footerReference').length, 1);
  assert.equal(all(d.body, 'w:titlePg').length, 1);
  // Properties.
  const core = d.pkg.xml('docProps/core.xml');
  assert.equal(textOf(all(core, 'dc:title')[0]), 'Fiction estate');
  assert.equal(textOf(all(core, 'dc:subject')[0]), 'A test document');
  assert.equal(textOf(all(core, 'dc:creator')[0]), 'SpartanAtlas test');
  assert.equal(all(core, 'dcterms:created').length, 0, 'no date unless one is given, so the file is reproducible');
  assert.equal(all(readDocx(buildDocx({ title: 't', date: '2026-01-02T03:04:05Z' })).pkg.xml('docProps/core.xml'), 'dcterms:created')[0].text, '2026-01-02T03:04:05Z');
  assert.deepEqual(buildDocx({ title: 't', sections: [{ heading: 'h', blocks: [para('p')] }] }), buildDocx({ title: 't', sections: [{ heading: 'h', blocks: [para('p')] }] }));

  assert.throws(() => buildDocx({ title: 't', sections: [{ heading: 'h', blocks: [{ type: 'video' }] }] }), /unknown block type "video"/);
  assert.throws(() => buildDocx({ title: 't', logo: { data: Buffer.from('<svg/>') } }), /PNG or JPEG/);
});

test('docx builder: a PNG logo is embedded as a picture on the title page', () => {
  // A 1x1 PNG.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const d = readDocx(buildDocx({ title: 't', logo: { data: png, width: 120 } }), 'logo docx');
  assert.ok(d.pkg.names.includes('word/media/logo.png'));
  assert.deepEqual(d.pkg.raw('word/media/logo.png'), png);
  assert.equal(all(d.body, 'a:blip')[0].attrs['r:embed'], 'rIdLogo');
  assert.ok(d.pkg.rels.get('word/_rels/document.xml.rels').some((r) => r.Id === 'rIdLogo' && r.Target === 'media/logo.png'));
});

test('docx: the documentation of the governance sample has every section, from the same tables as the other exports', () => {
  const model = documentModel(GOV.graph, GOV.inventory, OPTS);
  assert.equal(model.title, OPTS.title);
  assert.deepEqual(model.sections.map((s) => s.heading), ['About this document', 'What was read', 'Subscriptions and resource groups', 'Resource inventory', 'Network summary', 'Findings', 'Role assignments', 'Cost summary']);
  assert.equal(documentModel(GOV.graph, GOV.inventory, {}).title, DOCX_PROVIDER_TEXT.documentTitle);

  const d = readDocx(toDocx(GOV.graph, GOV.inventory, OPTS), 'governance docx');
  const h2 = d.paragraphs.filter((p) => p.style === 'Heading2').map((p) => p.text);
  // One inventory table per resource group that has resources.
  for (const g of GOV.graph.groups.filter((x) => x.members.length)) {
    assert.ok(h2.some((t) => t.startsWith(`${g.name} (`)), `a heading for ${g.name}`);
  }
  const tableWith = (...head) => d.tables.find((t) => head.every((h) => t[0].includes(h)));
  const inventory = d.tables.filter((t) => t[0][0] === 'Name' && t[0].includes('Type') && t[0].includes('Region'));
  const listed = inventory.flatMap((t) => t.slice(1).map((r) => r[0]));
  assert.equal(listed.length, GOV.graph.nodes.filter((n) => n.status === 'resolved').length, 'every resource is listed once');
  assert.ok(listed.includes('vm-web-01'));
  const findings = tableWith('Severity', 'Certainty', 'Title');
  assert.equal(findings.length - 1, GOV.graph.findings.length);
  assert.equal(findings[1][0], 'High', 'most severe first');
  assert.ok(tableWith('Role', 'Scope kind').length - 1 === GOV.graph.permissions.length);
  assert.ok(tableWith('Virtual network', 'Subnet'), 'the network summary');
  assert.ok(tableWith('Service', 'Currency', 'Amount'), 'the cost summary, because this inventory has cost');
  const coverage = tableWith('Part', 'Result');
  assert.ok(coverage.some((r) => r[0] === 'Resources' && /^Read: \d+ records\.$/.test(r[1])));
  assert.match(d.text, /Configured connectivity is not verified reachability\./);
  assert.match(d.text, /A part that was denied, unavailable or not requested is not a clean result/);
  assert.doesNotMatch(d.text, /\b(SOX|ISO 27001|NIST|SOC 2)\b/, 'no compliance claims');
  assert.deepEqual(toDocx(GOV.graph, GOV.inventory, OPTS), toDocx(GOV.graph, GOV.inventory, OPTS), 'the file is reproducible');
});

test('docx: an inventory without governance or cost says what was not read instead of showing a clean result', () => {
  const small = load('examples/azure-vm-subnet/inventory.json');
  const d = readDocx(toDocx(small.graph, small.inventory, OPTS), 'small docx');
  const headings = d.paragraphs.filter((p) => p.style === 'Heading1').map((p) => p.text);
  assert.ok(!headings.includes('Cost summary'), 'no cost section without cost');
  assert.ok(headings.includes('Role assignments') && headings.includes('Findings'));
  assert.match(d.text, /No role assignments are recorded in this inventory\. "What was read" says whether they were requested/);
  const coverage = d.tables.find((t) => t[0][0] === 'Part');
  assert.ok(coverage.some((r) => r[0] === 'Discovery' && /role assignments\) was not requested/.test(r[1])), 'governance is shown as not requested');
  const counts = d.tables.find((t) => t[0][1] === 'Count');
  assert.ok(counts.some((r) => r[0] === 'Role assignments' && r[1] === 'Not read'), 'role assignments are shown as not read, never as 0');
  assert.match(d.text, /The finding counts cover only what was read\./);
  // Nothing at all.
  const empty = readDocx(toDocx(EMPTY.graph, EMPTY.inventory, OPTS), 'empty docx');
  assert.ok(empty.paragraphs.some((p) => p.style === 'Heading1' && p.text === 'What was read'));
});

test('docx: hostile names stay text; no hyperlink, field or external reference comes from inventory data', () => {
  const d = readDocx(toDocx(HOSTILE.graph, HOSTILE.inventory, { title: 'T <&> "t" { HYPERLINK "http://evil.example" }', generator: 'G' }), 'hostile docx');
  assert.ok(d.tables.some((t) => t.some((r) => r[0] === cleanText(HOSTILE_NAME))), 'the name is in the inventory table as written, minus characters XML forbids');
  assert.ok(d.paragraphs.some((p) => p.style === 'Heading2' && p.text.startsWith(HOSTILE_GROUP)));
  assert.deepEqual(d.instructions, ['TOC \\o "1-3" \\u', 'PAGE', 'NUMPAGES'], 'only the fixed fields exist');
  assert.equal(all(d.doc, 'w:hyperlink').length, 0);
  assert.equal(all(d.doc, 'w:fldSimple').length, 0);
  const raw = d.pkg.text();
  assert.doesNotMatch(raw, /TargetMode|<w:hyperlink|attachedTemplate|altChunk|oleObject/);
  for (const rel of d.pkg.rels.get('word/_rels/document.xml.rels')) assert.match(rel.Target, /^(styles|settings|numbering|footer1)\.xml$/);
  assert.equal(textOf(all(d.pkg.xml('docProps/core.xml'), 'dc:title')[0]), 'T <&> "t" { HYPERLINK "http://evil.example" }');
});

// ---------------------------------------------------------------- SVG and PNG

test('svg: one self-contained picture per page, well-formed, with no script and no outside reference', () => {
  const pages = toSvgPages(GOV.graph, OPTS);
  const scene = buildScene(GOV.graph, OPTS);
  assert.deepEqual(pages.map((p) => p.name), scene.pages.map((p) => p.name));
  assert.deepEqual(pages.map((p) => p.file).slice(0, 3), ['01-overview', '02-network-topology', '03-rg-hub-monitor']);
  for (const p of pages) {
    assert.match(p.file, /^\d{2,}-[a-z0-9-]+$/, 'file names are a number and a slug');
    const root = parseXml(p.svg, `svg:${p.file}`);
    assert.equal(root.name, 'svg');
    assert.equal(root.attrs.xmlns, 'http://www.w3.org/2000/svg');
    assert.equal(root.attrs.width, String(p.width));
    assert.equal(root.attrs.viewBox, `0 0 ${p.width} ${p.height}`);
    // The only URI in the file is the SVG namespace.
    assert.deepEqual(p.svg.match(/https?:\/\/[^\s"'<>)]+/g), ['http://www.w3.org/2000/svg'], p.file);
    assert.doesNotMatch(p.svg, /<script|<style|<foreignObject|<iframe|@import|javascript:|\son[a-z]+\s*=|xlink:href|<use\b|<!DOCTYPE|<!ENTITY/i, p.file);
    for (const m of p.svg.matchAll(/\b(?:href|src)="([^"]*)"/g)) assert.match(m[1], /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/, 'an href is an embedded icon only');
    for (const m of p.svg.matchAll(/url\(([^)]*)\)/g)) assert.match(m[1], /^#arrow(-start)?$/, 'url() names a marker in the same file');
    assert.equal(all(root, 'line').length, scene.pages[pages.indexOf(p)].connectors.length);
  }
  const web = pages.find((p) => p.name === 'rg-prod-web');
  const texts = all(parseXml(web.svg), 'text').map((t) => t.text);
  assert.ok(texts.includes('vm-web-01') && texts.includes('Virtual machine') && texts.includes('uses network interface'));
  assert.ok(all(parseXml(web.svg), 'title').some((t) => /Resource ID: .*vm-web-01\nType: microsoft\.compute\/virtualmachines/.test(t.text)), 'the tooltip carries the shape data');
  assert.deepEqual(toSvgPages(GOV.graph, OPTS).map((p) => p.svg), pages.map((p) => p.svg), 'deterministic');
  assert.equal(pageSlug('../../Etc/Passwd <x>'), 'etc-passwd-x');
  assert.equal(pageSlug('///'), 'page');
});

test('svg: hostile names are escaped and never become markup or a file name', () => {
  const pages = toSvgPages(HOSTILE.graph, { title: 'T <&> "t"', generator: 'G' });
  assert.deepEqual(pages.map((p) => p.file), ['01-rg-fiction-co-hyperlink-http-evil-example']);
  const root = parseXml(pages[0].svg, 'hostile svg');
  assert.equal(all(root, 'script').length + all(root, 'b').length + all(root, 'Shape').length + all(root, 'image').length, 0);
  assert.equal(all(root, 'svg').length, 0, 'no nested svg element from a name');
  assert.ok(all(root, 'title').some((t) => t.text.includes(HOSTILE_SHOWN)), 'the full name is in the tooltip, as text');
  assert.ok(all(root, 'text').some((t) => t.text.startsWith('<svg onload=alert(1)>')));
  assert.ok(pages[0].svg.includes('&lt;svg onload=alert(1)&gt;'));
  assert.doesNotMatch(pages[0].svg.replace('http://www.w3.org/2000/svg', ''), /href=/);
  assert.equal(escXml('a\u0001<b>&"\n'), 'a&lt;b&gt;&amp;&quot;&#10;');
});

test('svg: icons are embedded only from a local package, and only as data URIs', () => {
  assert.equal(localIcons(join(tmpdir(), 'no-such-icon-package.zip')), null, 'no package, no icons, no error');
  const iconOf = (shape) => (shape.type === 'microsoft.compute/virtualmachines' ? 'data:image/svg+xml;base64,PHN2Zy8+' : null);
  const web = toSvgPages(GOV.graph, { ...OPTS, iconOf }).find((p) => p.name === 'rg-prod-web');
  const images = all(parseXml(web.svg), 'image');
  assert.equal(images.length, 2, 'one per virtual machine on the page');
  for (const i of images) assert.equal(i.attrs.href, 'data:image/svg+xml;base64,PHN2Zy8+');
});

test('png: without a browser the export fails clearly and writes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-png-test-'));
  try {
    const [page] = toSvgPages(GOV.graph, OPTS);
    const out = join(dir, 'x.png');
    assert.throws(() => svgToPng(page.svg, out, { width: page.width, height: page.height, browser: null }), (e) => {
      assert.equal(e.code, 'SPARTANATLAS_NO_BROWSER');
      assert.match(e.message, /No Chrome, Edge or Chromium found to render the PNG\. Install one, or set SPARTANATLAS_BROWSER to its path\./);
      return true;
    });
    assert.ok(!existsSync(out));
    // A browser that cannot run is a failure with its own code, and leaves no file.
    assert.throws(() => svgToPng(page.svg, out, { width: page.width, height: page.height, browser: join(dir, 'not-a-browser') }), (e) => e.code === 'SPARTANATLAS_PNG_FAILED' && /did not write the PNG/.test(e.message));
    assert.ok(!existsSync(out));
    assert.throws(() => svgToPng(page.svg, out, { browser: process.execPath }), /needs the width and height/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(pngScale(1000, 800), 2);
  assert.equal(pngScale(10000, 800), 1.6, 'a very wide picture is rendered at a smaller scale');
  assert.ok(pngScale(10000, 800) * 10000 <= PNG_MAX_SIDE);
  assert.equal(pngSize(Buffer.from('not a png, but long enough to be checked')), null);
});

const BROWSER = findBrowser();
test('png: the local browser renders a page at 2x', { skip: !BROWSER && 'no Chrome, Edge or Chromium on this machine', timeout: 180_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-png-test-'));
  try {
    const page = toSvgPages(GOV.graph, OPTS).find((p) => p.name === 'rg-prod-web');
    const out = join(dir, 'page.png');
    const r = svgToPng(page.svg, out, { width: page.width, height: page.height, browser: BROWSER });
    const bytes = readFileSync(out);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
    assert.deepEqual(pngSize(bytes), { width: page.width * 2, height: page.height * 2 });
    assert.deepEqual([r.width, r.height, r.scale], [page.width * 2, page.height * 2, 2]);
    assert.ok(bytes.length > 20000, `a real picture, not a blank one (${bytes.length} bytes)`);
    assert.equal(bytes.subarray(bytes.length - 8, bytes.length - 4).toString('latin1'), 'IEND');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- JSON

test('json: one versioned file with the graph and the tables', () => {
  const text = toExportJson(GOV.graph, GOV.inventory, { ...OPTS, selection: null });
  const data = JSON.parse(text);
  assert.equal(EXPORT_SCHEMA, 'spartanatlas.export/v1');
  assert.deepEqual(Object.keys(data), ['schema', 'title', 'generator', 'source', 'selection', 'redaction', 'graph', 'tables']);
  assert.equal(data.schema, EXPORT_SCHEMA);
  assert.equal(data.title, OPTS.title);
  assert.equal(data.selection, null);
  assert.deepEqual(data.source, { inventoryFormat: 'spartanatlas.azure-inventory/v1', retrievedAt: GOV.inventory.retrievedAt, graphFormat: 'spartanatlas.graph/v1' });
  assert.equal(data.redaction.marker, SECRET_MARK);
  assert.deepEqual(data.graph, JSON.parse(JSON.stringify(GOV.graph)), 'a graph without secrets is exported unchanged');
  assert.deepEqual(data.tables.slice(0, 2).map((t) => t.name), ['Summary', 'Resources']);
  const resources = data.tables.find((t) => t.slug === 'resources');
  assert.equal(resources.rows.length, GOV.graph.nodes.length);
  assert.deepEqual(Object.keys(resources.rows[0]), resources.columns.map((c) => c.key), 'every row has every column, in order');
  assert.ok(resources.columns.every((c) => c.key && c.label));
  assert.equal(toExportJson(GOV.graph, GOV.inventory, { ...OPTS, selection: null }), text, 'deterministic');
  assert.ok(text.endsWith('}\n'));
  // The schema file documents exactly these top-level keys.
  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'spartanatlas-export.schema.json'), 'utf8'));
  assert.equal(schema.$id, EXPORT_SCHEMA);
  assert.equal(schema.properties.schema.const, EXPORT_SCHEMA);
  assert.deepEqual(schema.required, Object.keys(data));
  assert.deepEqual(exportObject(EMPTY.graph, EMPTY.inventory, OPTS).graph.nodes, []);
});

// ---------------------------------------------------------------- selection, secrets

test('selection applies to every format: what was not selected is in none of them', () => {
  const { graph, problems } = selectGraph(GOV.graph, { group: 'rg-prod-web' });
  assert.deepEqual(problems, []);
  const kept = new Set(graph.nodes.map((n) => n.name));
  // A name that is part of a kept resource's ID (the network of a kept subnet) is legitimately still there.
  const keptIds = graph.nodes.map((n) => String(n.nativeId ?? n.id).toLowerCase()).join('\n');
  const dropped = GOV.graph.nodes.map((n) => n.name).filter((n) => !kept.has(n) && !keptIds.includes(n.toLowerCase()) && ![...kept].some((k) => k.includes(n)) && /^[a-z]+-[a-z0-9-]{4,}$/.test(n));
  assert.ok(dropped.length > 5 && kept.has('vm-web-01'));
  const outputs = new Map();
  outputs.set('vsdx', readVsdx(toVsdx(graph, OPTS)).pkg.text());
  outputs.set('docx', readDocx(toDocx(graph, GOV.inventory, OPTS)).pkg.text());
  outputs.set('svg', toSvgPages(graph, OPTS).map((p) => p.svg).join('\n'));
  outputs.set('json', toExportJson(graph, GOV.inventory, { ...OPTS, selection: 'resource group rg-prod-web' }));
  for (const [format, text] of outputs) {
    assert.ok(text.includes('vm-web-01'), `${format} holds the selection`);
    for (const name of dropped) assert.ok(!text.includes(name), `${format} must not contain ${name}, which was not selected`);
  }
  assert.equal(JSON.parse(outputs.get('json')).selection, 'resource group rg-prod-web');
  assert.equal(JSON.parse(outputs.get('json')).graph.selection.resources, graph.selection.resources);
  // Pages: the selected group only (plus the topology page when it has a network).
  const names = buildScene(graph, OPTS).pages.map((p) => p.name).filter((n) => n !== 'Network topology' && n !== 'Overview');
  assert.ok(names.includes('rg-prod-web'));
  // The Word document lists the selection and says that context resources are left out of the inventory.
  const d = readDocx(toDocx(graph, GOV.inventory, OPTS));
  assert.match(d.text, new RegExp(`This document covers a selection of the inventory: ${graph.selection.resources} resources`));
});

test('no format ever carries a secret value', () => {
  const outputs = new Map();
  outputs.set('vsdx', readVsdx(toVsdx(SECRET.graph, OPTS)).pkg.text());
  outputs.set('docx', readDocx(toDocx(SECRET.graph, SECRET.inventory, OPTS)).pkg.text());
  outputs.set('svg', toSvgPages(SECRET.graph, OPTS).map((p) => p.svg).join('\n'));
  outputs.set('json', toExportJson(SECRET.graph, SECRET.inventory, OPTS));
  outputs.set('scene', JSON.stringify(buildScene(SECRET.graph, OPTS)));
  for (const [format, text] of outputs) {
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `${format} must not contain ${secret}`);
    assert.doesNotMatch(text, /AccountKey=Fict|Password=Fict/i, format);
    assert.ok(text.includes(SECRET_MARK.replace(/&/g, '&amp;')) || text.includes(SECRET_MARK), `${format} marks where a value was removed`);
    assert.ok(text.includes('vm-secret'), `${format} keeps what is not secret`);
  }
  const data = JSON.parse(outputs.get('json'));
  assert.ok(data.redaction.replacedInGraph >= 1, 'the JSON says that values were replaced in the graph');
  assert.ok(data.graph.nodes.some((n) => n.name === SECRET_MARK), 'a secret-looking name is replaced in the graph too');
  assert.equal(cleanText(`AccountKey=${SECRETS[1]}`), SECRET_MARK);
});

// ---------------------------------------------------------------- the command line

function cli(args, env = {}) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 300_000, env: { ...process.env, ...env } });
}

test('cli: export --format writes each new format, narrowed by the selection options', { timeout: 300_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-formats-'));
  try {
    assert.deepEqual(EXPORT_FORMATS, ['xlsx', 'csv', 'drawio', 'vsdx', 'docx', 'svg', 'png', 'json']);
    const r = cli(['export', join('examples', 'azure-governance', 'inventory.json'), '--format', 'vsdx,docx,svg,json', '--resource-group', 'rg-prod-web', '--plain-shapes', '--out', dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(dir).sort(), ['inventory-rg-prod-web.docx', 'inventory-rg-prod-web.json', 'inventory-rg-prod-web.vsdx', 'svg']);
    assert.match(r.stdout, /inventory-rg-prod-web\.vsdx \(Visio drawing, \d+ pages?/);
    assert.match(r.stdout, /Values that look like secrets are not shown/);
    const pages = readVsdx(readFileSync(join(dir, 'inventory-rg-prod-web.vsdx'))).pages;
    assert.ok(pages.some((p) => p.name === 'rg-prod-web') && !pages.some((p) => p.name === 'rg-hub-monitor'));
    assert.ok(readDocx(readFileSync(join(dir, 'inventory-rg-prod-web.docx'))).paragraphs.some((p) => p.style === 'Title' && /resource group rg-prod-web/.test(p.text)));
    const data = JSON.parse(readFileSync(join(dir, 'inventory-rg-prod-web.json'), 'utf8'));
    assert.equal(data.schema, EXPORT_SCHEMA);
    assert.equal(data.selection, 'resource group rg-prod-web');
    const svgs = readdirSync(join(dir, 'svg'));
    assert.ok(svgs.length >= 1 && svgs.every((f) => /^\d{2}-[a-z0-9-]+\.svg$/.test(f)));
    for (const f of svgs) parseXml(readFileSync(join(dir, 'svg', f), 'utf8'), f);

    const bad = cli(['export', join('examples', 'azure-governance', 'inventory.json'), '--format', 'pptx', '--out', dir]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--format must be xlsx, csv, drawio, vsdx, docx, svg, png, json or all/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: png without a browser exits with code 4 and a clear message; as part of "all" it is only reported', { timeout: 300_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-formats-'));
  const noBrowser = { SPARTANATLAS_BROWSER: join(dir, 'no-such-browser') };
  try {
    const r = cli(['export', join('examples', 'azure-vm-subnet', 'inventory.json'), '--format', 'png,svg', '--out', join(dir, 'a')], noBrowser);
    assert.equal(r.status, 4, r.stderr);
    assert.match(r.stdout, /PNG not written: No Chrome, Edge or Chromium found to render the PNG\./);
    assert.ok(readdirSync(join(dir, 'a', 'svg')).length >= 1, 'the SVG pictures are still written');
    assert.ok(!existsSync(join(dir, 'a', 'png')), 'no empty png folder is left behind');

    const every = cli(['export', join('examples', 'azure-vm-subnet', 'inventory.json'), '--format', 'all', '--out', join(dir, 'b')], noBrowser);
    assert.equal(every.status, 0, every.stderr);
    // With no --format there is no PNG at all, so no browser is looked for and nothing is said about one.
    const plain = cli(['export', join('examples', 'azure-vm-subnet', 'inventory.json'), '--out', join(dir, 'c')], noBrowser);
    assert.equal(plain.status, 0, plain.stderr);
    assert.doesNotMatch(plain.stdout, /PNG/);
    assert.ok(existsSync(join(dir, 'c', 'svg')) && existsSync(join(dir, 'c', 'inventory.vsdx')) && !existsSync(join(dir, 'c', 'png')), 'the default writes every format except PNG');
    assert.match(every.stdout, /PNG not written: No Chrome/);
    for (const f of ['inventory.xlsx', 'inventory.drawio', 'inventory.vsdx', 'inventory.docx', 'inventory.json', 'csv', 'svg']) assert.ok(existsSync(join(dir, 'b', f)), `all writes ${f}`);
    assert.ok(!existsSync(join(dir, 'b', 'png')), 'no empty png folder is left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- review fixes (fix round 1)

test('CR-10 docx: child records are listed apart, never as "outside the selection" when nothing was selected', () => {
  const LZ = load('examples/azure-landing-zone/inventory.json');
  const children = LZ.graph.nodes.filter((n) => n.status === 'resolved' && n.details?.childRecord === true);
  assert.ok(children.length > 0, 'the sample holds child records');
  assert.equal(LZ.graph.selection ?? null, null, 'nothing is selected');
  const d = readDocx(toDocx(LZ.graph, LZ.inventory, OPTS), 'landing zone docx');
  assert.doesNotMatch(d.text, /outside the selection (is|are) not listed here/, 'no selection is in force, so nothing is outside it');
  const heading = d.paragraphs.find((p) => p.style === 'Heading2' && p.text.startsWith('Child and instance records'));
  assert.equal(heading?.text, `Child and instance records (${children.length})`);
  const table = d.tables.find((t) => t[0].join('|') === 'Name|Type|Belongs to|Resource group');
  assert.ok(table, 'the child records have their own table');
  assert.equal(table.length, 1 + children.length, 'one row per child record');
  const byId = new Map(LZ.graph.nodes.map((n) => [n.id, n]));
  for (const c of children) {
    const row = table.find((r) => r[0] === cleanText(c.name));
    assert.ok(row, `${c.name} is listed`);
    assert.equal(row[2], c.details.childOf ? cleanText(byId.get(c.details.childOf).name) : '', `${c.name} names the resource it belongs to`);
  }
  // No group table counts or lists a child record as one of its resources.
  const groupTotal = d.paragraphs.filter((p) => p.style === 'Heading2' && /\(\d+ resources?\)$/.test(p.text)).reduce((s, p) => s + Number(/\((\d+) resources?\)$/.exec(p.text)[1]), 0);
  assert.equal(groupTotal, LZ.graph.nodes.filter((n) => n.status === 'resolved').length - children.length);
});

test('CR-11 docx: same-named resource groups in two subscriptions get one table each, with their own resources only', () => {
  const SUB2 = '11111111-1111-1111-1111-111111111111';
  const res = (sub, name) => ({ id: `/subscriptions/${sub}/resourceGroups/rg-plain/providers/Microsoft.Storage/storageAccounts/${name}`, name, type: 'Microsoft.Storage/storageAccounts', location: 'westus3', resourceGroup: 'rg-plain', subscriptionId: sub });
  const TWO = fromInventory({
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture',
    subscriptions: [{ id: SUB, name: 'Fiction One' }, { id: SUB2, name: 'Fiction Two' }],
    resources: [res(SUB, 'stonea'), res(SUB, 'stoneb'), res(SUB, 'stonec'), res(SUB2, 'sttwoa')],
  }, 'fixtures/two-subscriptions.json');
  const d = readDocx(toDocx(TWO.graph, TWO.inventory, OPTS), 'two subscriptions docx');
  const headings = d.paragraphs.filter((p) => p.style === 'Heading2' && p.text.startsWith('rg-plain')).map((p) => p.text);
  assert.equal(headings.length, 2, 'one block per subscription');
  assert.ok(headings.some((h) => /\(3 resources\)$/.test(h)) && headings.some((h) => /\(1 resource\)$/.test(h)), headings.join(' | '));
  assert.notEqual(headings[0], headings[1], 'the headings tell the two groups apart');
  const tables = d.tables.filter((t) => t[0][0] === 'Name' && t.slice(1).some((r) => /^st(one|two)/.test(r[0])) && t[0].includes('Region'));
  const names = tables.map((t) => t.slice(1).map((r) => r[0]).sort());
  assert.deepEqual(names.sort((a, b) => b.length - a.length), [['stonea', 'stoneb', 'stonec'], ['sttwoa']]);
});

test('CR-35 csv: the characters the Excel export removes are removed from CSV too', () => {
  const dirty = 'a\u0000b\u0001c\u000Bd\u000Ce\u001Ff￾g￿h\uD800i';
  const csv = toCsv({ name: 'T', columns: [{ key: 'v', label: 'V\u0000' }], rows: [{ v: dirty }, { v: '\u0000=1+1' }, { v: 'tab\there, "quoted"\r\nnext line' }] });
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(csv, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿\uD800-\uDFFF]/);
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'V');
  assert.equal(lines[1], 'abcdefghi');
  assert.equal(lines[1], xmlSafe(dirty), 'the same text as the Excel export keeps');
  assert.equal(lines[2], "'=1+1", 'a formula hidden behind a removed character is still guarded');
  assert.ok(csv.includes('"tab\there, ""quoted""\r\nnext line"'), 'tab, CR and LF stay, quoted');
  // The file a user gets: written from an inventory whose tag holds such characters.
  const tags = buildTables(HOSTILE.graph, HOSTILE.inventory, OPTS).map((t) => toCsv(t)).join('');
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(tags, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/);
});

test('security F11 drawio: a tooltip holds inventory text as text, HTML-escaped like the label', () => {
  const EVIL = '<img src=x onerror=alert(1)>';
  const nic = `${RG}/providers/Microsoft.Network/networkInterfaces/nic-one`;
  const LINKED = fromInventory({
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB },
    resources: [
      { id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-one`, name: `${EVIL} vm`, type: 'Microsoft.Compute/virtualMachines', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB, properties: { networkProfile: { networkInterfaces: [{ id: nic }] } } },
      { id: nic, name: `${EVIL} nic`, type: 'Microsoft.Network/networkInterfaces', location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB },
    ],
  }, 'fixtures/linked-hostile.json');
  assert.ok(LINKED.graph.edges.length >= 1, 'the fixture has a link, so a connector with a tooltip');
  const root = parseXml(toDrawio(LINKED.graph, OPTS), 'hostile drawio');
  const withTooltip = all(root, 'object').filter((o) => o.attrs.tooltip !== undefined);
  assert.ok(withTooltip.length >= 1, 'a connector carries a tooltip');
  // attrs are XML-decoded once by the parser: what is left is what draw.io renders as HTML.
  for (const o of withTooltip) {
    assert.doesNotMatch(o.attrs.tooltip, /<|>/, `no markup in a tooltip: ${o.attrs.tooltip}`);
    assert.ok(o.attrs.tooltip.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the name is still shown, as text');
  }
});
