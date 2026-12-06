// Exports: tables, CSV, the ZIP writer, the Excel workbook and the draw.io file.
// Every name, address and "secret" in these tests is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';
import { readZipEntries } from '../src/util/zip.mjs';
import { zipSync, crc32 } from '../src/util/zip-write.mjs';
import { buildTables, tableSlug } from '../src/export/tables.mjs';
import { toCsv, writeCsvSet, CSV_BOM } from '../src/export/csv.mjs';
import { writeXlsx, sheetNames, MAX_CELL_CHARS } from '../src/export/xlsx.mjs';
import { toDrawio } from '../src/export/drawio.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OPTS = { title: 'Atlas Outfitters estate', generator: 'SpartanAtlas test' };

function load(relative) {
  const text = readFileSync(join(ROOT, relative), 'utf8');
  return { graph: normalizeAzureInventory(text, { sourcePath: relative }), inventory: JSON.parse(text) };
}
const GOV = load('examples/azure-governance/inventory.json');
const ENTERPRISE = load('examples/azure-enterprise/inventory.json');
const SMALL = load('examples/azure-vm-subnet/inventory.json');
const EMPTY = load('test/fixtures/empty-inventory.json');

const tableOf = (tables, name) => tables.find((t) => t.name === name);
const GOV_TABLES = buildTables(GOV.graph, GOV.inventory, OPTS);

// ---------------------------------------------------------------- a strict XML checker
// Small on purpose: elements, attributes, text and the XML declaration. It fails on
// unbalanced tags, unquoted or repeated attributes, a raw "&" or "<" where one is
// not allowed, and characters XML 1.0 forbids.

const NAME = '[A-Za-z_][A-Za-z0-9_.:-]*';
const ENTITY_OK = /&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)/;
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/;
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

test('the XML checker used by these tests rejects malformed XML', () => {
  assert.equal(parseXml('<?xml version="1.0"?>\n<a b="1 &amp; 2"><c/>t &lt; u</a>').attrs.b, '1 & 2');
  for (const bad of ['<a><b></a>', '<a b=1/>', '<a b="x & y"/>', '<a>x & y</a>', '<a b="1" b="2"/>', '<a/><b/>', '<a>', '<a b="<"/>', '<a>\u0001</a>']) {
    assert.throws(() => parseXml(bad), undefined, bad);
  }
});

// ---------------------------------------------------------------- CSV

test('CSV: quoting, CRLF line ends, byte order mark and the header row', () => {
  const csv = toCsv({
    name: 'T',
    columns: [{ key: 'a', label: 'Name, full' }, { key: 'b', label: 'Note' }, { key: 'n', label: 'Count', type: 'number' }],
    rows: [
      { a: 'plain', b: 'say "hi"', n: 3 },
      { a: 'two\nlines', b: 'x,y', n: 0 },
      { a: null, b: undefined, n: -4.5 },
      { a: 'café ✓', b: 'cr\rhere', n: 12 },
    ],
  });
  assert.ok(csv.startsWith(CSV_BOM), 'starts with a UTF-8 byte order mark');
  assert.equal(Buffer.from(csv, 'utf8').subarray(0, 3).toString('hex'), 'efbbbf');
  assert.equal(csv.slice(1), [
    '"Name, full",Note,Count',
    'plain,"say ""hi""",3',
    '"two\nlines","x,y",0',
    ',,-4.5',
    'café ✓,"cr\rhere",12',
    '',
  ].join('\r\n'));
  assert.ok(csv.endsWith('\r\n'));
  // Every line end outside a quoted field is CRLF.
  assert.equal(csv.replace(/"[^"]*"/g, '').replace(/\r\n/g, '').search(/[\r\n]/), -1);
});

test('CSV: text that a spreadsheet would run as a formula gets a leading apostrophe; numbers stay numbers', () => {
  const rows = [
    { v: '=1+1' }, { v: '+SUM(A1)' }, { v: '-2+3' }, { v: '@cmd' }, { v: '\tTab' }, { v: '\rcr' },
    { v: '=HYPERLINK("http://example.invalid","x")' }, { v: -5 }, { v: 42 }, { v: 'safe=1' }, { v: '-5' },
  ];
  const lines = toCsv({ name: 'T', columns: [{ key: 'v', label: 'V' }], rows }).slice(1).split('\r\n');
  assert.deepEqual(lines.slice(1, 5), ["'=1+1", "'+SUM(A1)", "'-2+3", "'@cmd"]);
  assert.equal(lines[5], "'\tTab");
  assert.equal(lines[6], '"\'\rcr"');
  assert.equal(lines[7], '"\'=HYPERLINK(""http://example.invalid"",""x"")"');
  assert.equal(lines[8], '-5', 'a real negative number is not text');
  assert.equal(lines[9], '42');
  assert.equal(lines[10], 'safe=1');
  assert.equal(lines[11], "'-5", 'a string that starts with a minus sign is text');
});

test('CSV: writeCsvSet writes one file per table and returns the paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-csv-'));
  try {
    const paths = writeCsvSet(join(dir, 'nested', 'out'), GOV_TABLES, { prefix: 'atlas' });
    assert.equal(paths.length, GOV_TABLES.length);
    assert.deepEqual(paths.map((p) => basename(p)), GOV_TABLES.map((t) => `atlas-${tableSlug(t.name)}.csv`));
    assert.ok(paths.map((p) => basename(p)).includes('atlas-role-assignments.csv'));
    for (const [i, p] of paths.entries()) assert.equal(readFileSync(p, 'utf8'), toCsv(GOV_TABLES[i]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- ZIP

test('ZIP: CRC-32 of the standard check string', () => {
  assert.equal(crc32('123456789'), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32('The quick brown fox jumps over the lazy dog'), 0x414fa339);
});

test('ZIP: what zipSync writes, readZipEntries reads back', () => {
  const big = 'SpartanAtlas '.repeat(5000);
  const binary = Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 7919) % 256));
  const entries = [
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl\\worksheets\\sheet1.xml', data: big },
    { name: 'docs/naïve – résumé.txt', data: 'accented name' },
    { name: 'empty.txt', data: '' },
    { name: 'bin/data.bin', data: binary },
  ];
  const zip = zipSync(entries);
  const reader = readZipEntries(zip);
  assert.deepEqual(reader.names(), ['[Content_Types].xml', 'xl/worksheets/sheet1.xml', 'docs/naïve – résumé.txt', 'empty.txt', 'bin/data.bin']);
  assert.equal(reader.read('xl/worksheets/sheet1.xml').toString('utf8'), big);
  assert.equal(reader.read('docs/naïve – résumé.txt').toString('utf8'), 'accented name');
  assert.equal(reader.read('empty.txt').length, 0);
  assert.ok(reader.read('bin/data.bin').equals(binary));
  assert.ok(zip.length < big.length, 'repetitive content is deflated');

  // Local header of the first entry: signature, UTF-8 flag, fixed time stamp, CRC.
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt16LE(6) & 0x0800, 0x0800);
  assert.equal(zip.readUInt16LE(10), 0);
  assert.equal(zip.readUInt16LE(12), 0x0021, '1980-01-01');
  assert.equal(zip.readUInt32LE(14), crc32('<Types/>'));
  // Every central directory entry carries the CRC of the content it names.
  const eocd = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocd), 0x06054b50);
  assert.equal(zip.readUInt16LE(eocd + 10), entries.length);
  let p = zip.readUInt32LE(eocd + 16);
  for (const name of reader.names()) {
    assert.equal(zip.readUInt32LE(p), 0x02014b50);
    assert.equal(zip.readUInt32LE(p + 16), crc32(reader.read(name)), name);
    assert.equal(zip.readUInt32LE(p + 24), reader.read(name).length, name);
    p += 46 + zip.readUInt16LE(p + 28) + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
});

test('ZIP: output is reproducible, dates are optional, and bad input is refused clearly', () => {
  const entries = [{ name: 'a.txt', data: 'alpha' }, { name: 'b/c.txt', data: Buffer.from('beta') }];
  assert.ok(zipSync(entries).equals(zipSync(entries)));
  const dated = zipSync([{ name: 'a.txt', data: 'alpha', date: new Date(Date.UTC(2026, 11, 5, 13, 30, 20)) }]);
  assert.equal(dated.readUInt16LE(12), ((2026 - 1980) << 9) | (12 << 5) | 5);
  assert.equal(dated.readUInt16LE(10), (13 << 11) | (30 << 5) | 10);
  assert.throws(() => zipSync([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }]), /duplicate/);
  assert.throws(() => zipSync([{ name: '', data: 'x' }]), /name/);
  assert.throws(() => zipSync([{ name: 'a' }]), /data/);
  assert.throws(() => zipSync(Array.from({ length: 65536 }, (_, i) => ({ name: `f${i}`, data: '' }))), /65,535/);
  assert.equal(readZipEntries(zipSync([])).names().length, 0);
});

// ---------------------------------------------------------------- tables

test('tables: Summary and Resources always come first; empty tables are left out', () => {
  assert.deepEqual(GOV_TABLES.map((t) => t.name), ['Summary', 'Resources', 'Links', 'Findings', 'Role assignments', 'Network', 'Resource groups', 'Subscriptions', 'Tags', 'Policy assignments', 'Policy definitions', 'Policy exemptions', 'Security score', 'Security plans', 'Role definitions', 'Locks', 'Access matrix', 'Cost', 'Cost by service', 'Cost totals', 'Cost history']);
  for (const t of GOV_TABLES) {
    assert.ok(t.description, `${t.name} has a description`);
    assert.equal(new Set(t.columns.map((c) => c.key)).size, t.columns.length, `${t.name} column keys are unique`);
    for (const c of t.columns) assert.ok(c.label && ['string', 'number', 'date'].includes(c.type), `${t.name}.${c.key}`);
    for (const row of t.rows) for (const k of Object.keys(row)) assert.ok(t.columns.some((c) => c.key === k), `${t.name}: row key ${k} has a column`);
  }
  const empty = buildTables(EMPTY.graph, EMPTY.inventory, OPTS);
  assert.deepEqual(empty.map((t) => t.name), ['Summary', 'Resources']);
  assert.equal(tableOf(empty, 'Resources').rows.length, 0);
  // Without the inventory the tables are still built, from the graph alone.
  const noInventory = buildTables(GOV.graph, undefined, OPTS);
  assert.equal(tableOf(noInventory, 'Resources').rows.length, tableOf(GOV_TABLES, 'Resources').rows.length);
  assert.equal(tableSlug('Role assignments'), 'role-assignments');
  assert.equal(tableSlug('  '), 'table');
});

test('tables: row order is deterministic', () => {
  assert.deepEqual(buildTables(GOV.graph, GOV.inventory, OPTS), GOV_TABLES);
  const shuffled = { ...GOV.graph, nodes: [...GOV.graph.nodes].reverse(), edges: [...GOV.graph.edges].reverse() };
  const again = buildTables(shuffled, GOV.inventory, OPTS);
  for (const name of ['Resources', 'Links', 'Tags']) assert.deepEqual(tableOf(again, name).rows, tableOf(GOV_TABLES, name).rows, name);
});

test('tables: the Summary says what was read and that secrets are never included', () => {
  const rows = new Map(tableOf(GOV_TABLES, 'Summary').rows.map((r) => [r.item, r.value]));
  assert.equal(rows.get('Title'), 'Atlas Outfitters estate');
  assert.equal(rows.get('Generated by'), 'SpartanAtlas test');
  assert.equal(rows.get('Inventory retrieved at'), '2026-12-05T00:00:00Z');
  assert.equal(rows.get('Source'), 'examples/azure-governance/inventory.json');
  assert.match(rows.get('Discovery scope: management group'), /^Atlas Outfitters \(/);
  assert.match(rows.get('Discovery scope: subscriptions'), /Atlas Outfitters Production \(11111111-/);
  assert.match(rows.get('Discovery scope: subscriptions'), /Atlas Outfitters Shared Services \(22222222-/);
  assert.equal(rows.get('Resources'), 46);
  assert.equal(rows.get('Unresolved references (not in this inventory)'), 0);
  assert.equal(rows.get('Links'), GOV.graph.edges.length);
  assert.equal(rows.get('Inferred links'), GOV.graph.edges.filter((e) => e.derivation === 'inferred').length);
  assert.equal(rows.get('Resource groups'), 7);
  assert.equal(rows.get('Subscriptions'), 2);
  assert.equal(rows.get('Findings'), GOV.graph.findings.length);
  assert.equal(rows.get('Findings: high severity'), GOV.graph.findings.filter((f) => f.severity === 'high').length);
  assert.equal(rows.get('Role assignments'), 7);
  assert.equal(rows.get('Discovery: Azure Advisor recommendations'), 'Read: 4 records.');
  assert.equal(rows.get('Secrets'), 'Secret values are never included.');
});

test('tables: the Summary explains what discovery could not read', () => {
  const graph = {
    ...GOV.graph,
    discovery: {
      sections: {
        resources: { status: 'ok', count: 1 },
        policy: { status: 'denied', message: 'The account cannot read policy states.' },
        security: { status: 'unavailable', message: 'Defender for Cloud returned no assessments.' },
        advisor: { status: 'empty' },
        containers: { status: 'error', message: 'The request timed out.' },
      },
    },
  };
  const rows = new Map(tableOf(buildTables(graph, GOV.inventory, OPTS), 'Summary').rows.map((r) => [r.item, r.value]));
  assert.equal(rows.get('Discovery: Resources'), 'Read: 1 record.');
  assert.match(rows.get('Discovery: Azure Policy compliance'), /^Not read: .*refused.* The account cannot read policy states\.$/);
  assert.match(rows.get('Discovery: Defender for Cloud assessments'), /^Not available: .*Defender for Cloud returned no assessments\.$/);
  assert.equal(rows.get('Discovery: Azure Advisor recommendations'), 'Read: nothing was returned.');
  assert.match(rows.get('Discovery: Management groups, subscriptions and resource groups'), /^Not read: the read failed\. The request timed out\.$/);
  assert.match(rows.get('Discovery: Role assignments'), /^Not requested/);
  // An inventory with no sections at all says so in one line.
  const small = new Map(tableOf(buildTables(SMALL.graph, SMALL.inventory), 'Summary').rows.map((r) => [r.item, r.value]));
  assert.match(small.get('Discovery'), /not requested/);
  assert.equal(small.get('Discovery scope: resource group'), 'rg-atlas-demo');
});

test('tables: Resources carries key facts, addresses, tags and counts', () => {
  const resources = tableOf(GOV_TABLES, 'Resources');
  assert.equal(resources.rows.length, GOV.graph.nodes.filter((n) => n.status === 'resolved').length);
  const row = (name) => resources.rows.find((r) => r.name === name);
  const vm = row('vm-web-01');
  assert.equal(vm.type, 'Virtual machine');
  assert.equal(vm.nativeType, 'microsoft.compute/virtualmachines');
  assert.equal(vm.category, 'Compute');
  assert.equal(vm.subscription, 'Atlas Outfitters Production');
  assert.equal(vm.subscriptionId, '11111111-1111-1111-1111-111111111111');
  assert.equal(vm.resourceGroup, 'rg-prod-web');
  assert.equal(vm.region, 'westus3');
  assert.equal(vm.size, 'Standard_D4s_v5');
  assert.equal(vm.os, 'Linux');
  assert.equal(vm.privateIp, '10.1.1.10');
  assert.equal(vm.publicIp, '203.0.113.31', 'through its network interface');
  assert.match(vm.keyFacts, /^Size: Standard_D4s_v5; Operating system: Linux; /);
  assert.equal(vm.tags, 'env=prod; owner=web-team; costCenter=CC-2001');
  assert.equal(vm.inSelection, 'yes');
  assert.equal(vm.linksOut, GOV.graph.edges.filter((e) => e.from.endsWith('/virtualmachines/vm-web-01')).length);
  assert.equal(vm.linksIn, GOV.graph.edges.filter((e) => e.to.endsWith('/virtualmachines/vm-web-01')).length);
  assert.ok(vm.findings >= 2, 'Advisor and Defender for Cloud both name it');
  assert.ok(['High', 'Medium'].includes(vm.highestSeverity));
  assert.equal(vm.resourceId, '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prod-web/providers/Microsoft.Compute/virtualMachines/vm-web-01');
  assert.equal(row('vm-web-02').publicIp, '', 'no public address of its own');
  assert.equal(row('pip-lb-web').publicIp, '203.0.113.30');
  assert.equal(row('vnet-prod').address, '10.1.0.0/16');
  assert.equal(row('snet-web').address, '10.1.1.0/24');
  assert.equal(row('disk-old-data').state, 'Unattached');
  assert.equal(row('afw-hub').privateIp, '10.0.1.4');
  assert.equal(row('afw-hub').subscription, 'Atlas Outfitters Shared Services');
  for (const r of resources.rows) for (const k of ['linksOut', 'linksIn', 'findings']) assert.equal(typeof r[k], 'number');
});

test('tables: Links says what crosses a group or a subscription and what each link rests on', () => {
  const links = tableOf(GOV_TABLES, 'Links');
  assert.equal(links.rows.length, GOV.graph.edges.length);
  const peering = links.rows.find((r) => r.fromName === 'vnet-prod' && r.toName === 'vnet-hub');
  assert.equal(peering.relationship, 'is peered with');
  assert.equal(peering.crossesResourceGroup, 'yes');
  assert.equal(peering.crossesSubscription, 'yes');
  assert.equal(peering.basis, 'Stated by a field');
  assert.equal(peering.targetStatus, 'resolved');
  assert.equal(peering.sourceField, 'properties.virtualNetworkPeerings[0].properties.remoteVirtualNetwork.id');
  assert.equal(typeof peering.line, 'number');
  assert.match(peering.toId, /^\/subscriptions\/22222222-.*\/virtualNetworks\/vnet-hub$/);
  const nextHop = links.rows.find((r) => r.fromName === 'rt-prod' && r.toName === 'afw-hub');
  assert.match(nextHop.basis, /^Inferred: The route names its next hop by IP address \(10\.0\.1\.4\)/);
  const sameGroup = links.rows.find((r) => r.fromName === 'vm-web-01' && r.toName === 'nic-vm-web-01');
  assert.equal(sameGroup.crossesResourceGroup, 'no');
  assert.equal(sameGroup.crossesSubscription, 'no');
  const crossGroup = links.rows.find((r) => r.fromName === 'nic-vm-web-01' && r.toName === 'snet-web');
  assert.equal(crossGroup.crossesResourceGroup, 'yes');
  assert.equal(crossGroup.crossesSubscription, 'no');
  // A reference to something outside the inventory is flagged.
  const enterprise = tableOf(buildTables(ENTERPRISE.graph, ENTERPRISE.inventory), 'Links');
  const unresolved = ENTERPRISE.graph.nodes.filter((n) => n.status === 'unresolved').length;
  assert.equal(enterprise.rows.some((r) => r.targetStatus === 'not in inventory'), unresolved > 0);
});

test('tables: Findings are sorted by severity, then source, and say who reported them', () => {
  const findings = tableOf(GOV_TABLES, 'Findings');
  assert.equal(findings.rows.length, GOV.graph.findings.length);
  const order = ['High', 'Medium', 'Low', 'Info'];
  const ranks = findings.rows.map((r) => order.indexOf(r.severity));
  assert.ok(ranks.every((r) => r >= 0));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  for (let i = 1; i < findings.rows.length; i++) {
    if (findings.rows[i].severity === findings.rows[i - 1].severity) assert.ok(findings.rows[i - 1].source.localeCompare(findings.rows[i].source, 'en') <= 0);
  }
  const advisor = findings.rows.find((r) => r.title === 'Right-size or shut down underutilized virtual machines');
  assert.equal(advisor.certainty, 'Reported by Azure Advisor');
  assert.equal(advisor.source, 'Azure Advisor');
  assert.equal(advisor.kind, 'Recommendation');
  assert.equal(advisor.category, 'Cost');
  assert.equal(advisor.resourceName, 'vm-web-01');
  assert.equal(advisor.resourceType, 'Virtual machine');
  assert.equal(advisor.resourceGroup, 'rg-prod-web');
  assert.equal(advisor.subscription, 'Atlas Outfitters Production');
  assert.equal(advisor.sourceField, 'resourceId');
  assert.ok(findings.rows.some((r) => r.certainty === 'Reported by Defender for Cloud'));
  assert.ok(findings.rows.some((r) => r.certainty === 'Reported by Azure Policy' && r.kind === 'Compliance'));
  for (const r of findings.rows) assert.match(r.certainty, /^(Reported by .+|Potential \(read from configuration\))$/);
});

test('tables: role assignments, network, resource groups, subscriptions and tags', () => {
  const roles = tableOf(GOV_TABLES, 'Role assignments');
  assert.equal(roles.rows.length, 7);
  const secrets = roles.rows.find((r) => r.role === 'Key Vault Secrets User');
  assert.equal(secrets.principalResource, 'id-web (Managed identity)');
  assert.equal(secrets.scopeKind, 'resource');
  assert.equal(secrets.scopeName, 'kv-prod-atlas');
  assert.match(secrets.scopeId, /\/vaults\/kv-prod-atlas$/);
  assert.deepEqual([...new Set(roles.rows.map((r) => r.scopeKind))], ['management group', 'subscription', 'resource group', 'resource']);
  assert.equal(roles.rows.find((r) => r.scopeKind === 'management group').scopeName, 'Atlas Outfitters');

  const network = tableOf(GOV_TABLES, 'Network');
  const web = network.rows.find((r) => r.item === 'Subnet' && r.subnet === 'snet-web');
  assert.equal(web.virtualNetwork, 'vnet-prod');
  assert.equal(web.address, '10.1.1.0/24');
  assert.equal(web.networkSecurityGroup, 'nsg-web');
  assert.equal(web.routeTable, 'rt-prod');
  assert.equal(web.connectedResources, 3);
  assert.equal(web.resourceGroup, 'rg-prod-network');
  const prod = network.rows.find((r) => r.item === 'Virtual network' && r.virtualNetwork === 'vnet-prod');
  assert.equal(prod.address, '10.1.0.0/16');
  assert.equal(prod.peeredWith, 'vnet-hub');
  assert.equal(prod.subscription, 'Atlas Outfitters Production');
  const firewall = network.rows.find((r) => r.resource === 'afw-hub');
  assert.equal(firewall.item, 'Azure Firewall');
  assert.equal(firewall.virtualNetwork, 'vnet-hub');
  assert.equal(firewall.subnet, 'AzureFirewallSubnet');
  assert.equal(firewall.usedBy, 'rt-prod');
  assert.equal(network.rows.find((r) => r.resource === 'pip-vm-web-01').ipAddress, '203.0.113.31');
  assert.equal(network.rows.find((r) => r.resource === 'pip-vm-web-01').usedBy, 'nic-vm-web-01');

  const groups = tableOf(GOV_TABLES, 'Resource groups');
  assert.equal(groups.rows.length, 7);
  const sandbox = groups.rows.find((r) => r.name === 'rg-prod-sandbox');
  assert.deepEqual(sandbox, { name: 'rg-prod-sandbox', subscription: 'Atlas Outfitters Production', region: 'westus3', resources: 0, tags: '', empty: 'yes' });
  assert.deepEqual(groups.rows.find((r) => r.name === 'rg-prod-web'), { name: 'rg-prod-web', subscription: 'Atlas Outfitters Production', region: 'westus3', resources: 12, tags: 'env=prod', empty: 'no' });
  assert.deepEqual(groups.rows.filter((r) => r.empty === 'yes').map((r) => r.name), ['rg-prod-sandbox']);

  const subscriptions = tableOf(GOV_TABLES, 'Subscriptions');
  assert.deepEqual(subscriptions.rows, [
    { name: 'Atlas Outfitters Production', id: '11111111-1111-1111-1111-111111111111', managementGroupPath: 'Atlas Outfitters > Workloads', resourceGroups: 5, resources: 31 },
    { name: 'Atlas Outfitters Shared Services', id: '22222222-2222-2222-2222-222222222222', managementGroupPath: 'Atlas Outfitters > Platform', resourceGroups: 2, resources: 15 },
  ]);

  const tags = tableOf(GOV_TABLES, 'Tags');
  assert.deepEqual(tags.rows.find((r) => r.tagName === 'env' && r.tagValue === 'shared'), { tagName: 'env', tagValue: 'shared', resources: 12 });
  assert.deepEqual(tags.rows.map((r) => `${r.tagName}=${r.tagValue}`), [...tags.rows.map((r) => `${r.tagName}=${r.tagValue}`)].sort((a, b) => a.localeCompare(b, 'en')));
});

test('tables: a graph narrowed to one resource group marks the neighbours it brought along', () => {
  const part = splitByGroup(GOV.graph).find((p) => p.group.name === 'rg-prod-web');
  const tables = buildTables(part.graph, GOV.inventory, OPTS);
  const resources = tableOf(tables, 'Resources');
  assert.equal(resources.rows.filter((r) => r.inSelection === 'yes').length, 12);
  assert.ok(resources.rows.some((r) => r.inSelection === 'no' && r.name === 'snet-web'));
  const summary = new Map(tableOf(tables, 'Summary').rows.map((r) => [r.item, r.value]));
  assert.equal(summary.get('Resources'), 12);
  assert.equal(summary.get('Linked resources outside the selection'), resources.rows.length - 12);
  assert.equal(summary.get('Resource groups'), 1);
  assert.equal(tableOf(tables, 'Resource groups').rows.length, 1);
});

// ---------------------------------------------------------------- Excel workbook

function workbook(buffer) {
  const zip = readZipEntries(buffer);
  const parts = new Map(zip.names().map((n) => [n, zip.read(n).toString('utf8')]));
  const xml = new Map([...parts].map(([n, text]) => [n, parseXml(text, n)]));
  const names = all(xml.get('xl/workbook.xml'), 'sheet').map((s) => s.attrs.name);
  const strings = all(xml.get('xl/sharedStrings.xml'), 'si').map((si) => all(si, 't').map((t) => t.text).join(''));
  const sheets = names.map((name, i) => {
    const root = xml.get(`xl/worksheets/sheet${i + 1}.xml`);
    const rows = all(root, 'row').map((row) => new Map(row.children.map((c) => {
      const v = c.children.find((x) => x.name === 'v')?.text;
      return [c.attrs.r.replace(/\d+$/, ''), { type: c.attrs.t, style: c.attrs.s, value: c.attrs.t === 's' ? strings[Number(v)] : Number(v), raw: v }];
    })));
    return { name, root, rows };
  });
  return { zip, parts, xml, names, strings, sheets };
}
const columnLetter = (i) => { let n = i + 1; let s = ''; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return s; };

test('xlsx: the workbook has every required part and each part is well-formed XML', () => {
  const book = workbook(writeXlsx(GOV_TABLES, OPTS));
  const required = ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml'];
  for (const name of required) assert.ok(book.parts.has(name), name);
  assert.equal(book.zip.names()[0], '[Content_Types].xml');
  assert.equal(book.sheets.length, GOV_TABLES.length);
  for (let i = 1; i <= GOV_TABLES.length; i++) assert.ok(book.parts.has(`xl/worksheets/sheet${i}.xml`));
  assert.equal(book.parts.size, required.length + GOV_TABLES.length, 'nothing else is in the package');

  // Content types and relationships name every part that exists, and nothing else.
  const overrides = all(book.xml.get('[Content_Types].xml'), 'Override').map((o) => o.attrs.PartName.slice(1));
  assert.deepEqual([...overrides].sort(), [...book.parts.keys()].filter((n) => !n.endsWith('.rels') && n !== '[Content_Types].xml').sort());
  const rels = all(book.xml.get('xl/_rels/workbook.xml.rels'), 'Relationship');
  for (const r of rels) assert.ok(book.parts.has(`xl/${r.attrs.Target}`), r.attrs.Target);
  for (const r of all(book.xml.get('_rels/.rels'), 'Relationship')) assert.ok(book.parts.has(r.attrs.Target), r.attrs.Target);
  const relIds = new Map(rels.map((r) => [r.attrs.Id, r.attrs.Target]));
  all(book.xml.get('xl/workbook.xml'), 'sheet').forEach((s, i) => {
    assert.equal(relIds.get(s.attrs['r:id']), `worksheets/sheet${i + 1}.xml`);
    assert.equal(s.attrs.sheetId, String(i + 1));
  });

  // Document properties: the generator, never a person.
  const core = book.xml.get('docProps/core.xml');
  assert.equal(all(core, 'dc:creator')[0].text, 'SpartanAtlas test');
  assert.equal(all(core, 'cp:lastModifiedBy')[0].text, 'SpartanAtlas test');
  assert.equal(all(core, 'dc:title')[0].text, 'Atlas Outfitters estate');
  assert.equal(all(book.xml.get('docProps/app.xml'), 'Application')[0].text, 'SpartanAtlas test');
});

test('xlsx: sheet names are legal and unique, and the Summary sheet comes first', () => {
  const book = workbook(writeXlsx([...GOV_TABLES].reverse(), OPTS));
  assert.equal(book.names[0], 'Summary');
  assert.deepEqual([...book.names].sort(), GOV_TABLES.map((t) => t.name).sort());
  const names = sheetNames([
    'Role assignments', 'role assignments', 'A/B\\C:D*E?F[G]H', '', "'quoted'", 'History',
    'A very long table name that goes well past the limit', 'A very long table name that goes well past the limit',
  ]);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, 'unique without regard to case');
  for (const n of names) {
    assert.ok(n.length >= 1 && n.length <= 31, n);
    assert.doesNotMatch(n, /[[\]:*?/\\]/, n);
    assert.doesNotMatch(n, /^'|'$/, n);
    assert.notEqual(n.toLowerCase(), 'history');
  }
  assert.equal(names[0], 'Role assignments');
  assert.equal(names[1], 'role assignments (2)');
  assert.equal(names[2], 'A B C D E F G H');
  const many = workbook(writeXlsx([{ name: 'Same', columns: [{ key: 'a', label: 'A' }], rows: [] }, { name: 'Same', columns: [{ key: 'a', label: 'A' }], rows: [] }]));
  assert.deepEqual(many.names, ['Same', 'Same (2)']);
  assert.equal(workbook(writeXlsx([])).sheets.length, 1, 'a workbook always has a sheet');
});

test('xlsx: header row, frozen pane, filter, column widths, shared strings and number cells', () => {
  const book = workbook(writeXlsx(GOV_TABLES, OPTS));
  let stringCells = 0;
  for (const [i, sheet] of book.sheets.entries()) {
    const table = GOV_TABLES[i];
    assert.equal(sheet.name, table.name);
    assert.equal(sheet.rows.length, table.rows.length + 1, `${table.name}: one row per record plus the header`);
    // Header: the column labels, in the bold white-on-blue style.
    table.columns.forEach((c, k) => {
      const cell = sheet.rows[0].get(columnLetter(k));
      assert.equal(cell.value, c.label);
      assert.equal(cell.type, 's');
      assert.equal(cell.style, '1');
    });
    const last = `${columnLetter(table.columns.length - 1)}${table.rows.length + 1}`;
    assert.equal(all(sheet.root, 'dimension')[0].attrs.ref, `A1:${last}`);
    assert.equal(all(sheet.root, 'autoFilter')[0].attrs.ref, `A1:${last}`);
    const pane = all(sheet.root, 'pane')[0].attrs;
    assert.deepEqual([pane.ySplit, pane.topLeftCell, pane.state], ['1', 'A2', 'frozen']);
    const cols = all(sheet.root, 'col');
    assert.equal(cols.length, table.columns.length);
    for (const c of cols) assert.ok(Number(c.attrs.width) >= 8 && Number(c.attrs.width) <= 70, `${table.name}: width ${c.attrs.width}`);
    // Element order matters to Excel.
    assert.deepEqual(sheet.root.children.map((c) => c.name), ['dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'autoFilter', 'pageMargins']);
    // Every cell holds what the table holds, as a number or as a shared string.
    table.rows.forEach((row, r) => {
      table.columns.forEach((c, k) => {
        const cell = sheet.rows[r + 1].get(columnLetter(k));
        const value = row[c.key];
        if (value === '' || value === null || value === undefined) { assert.equal(cell, undefined); return; }
        if (typeof value === 'number') { assert.equal(cell.type, undefined, 'numbers have no type attribute'); assert.equal(cell.value, value); } else { assert.equal(cell.type, 's'); assert.equal(cell.value, value); }
      });
    });
    for (const row of sheet.rows) for (const cell of row.values()) if (cell.type === 's') stringCells++;
  }
  const sst = book.xml.get('xl/sharedStrings.xml');
  assert.equal(Number(sst.attrs.count), stringCells, 'count is the number of string cells');
  assert.equal(Number(sst.attrs.uniqueCount), book.strings.length);
  assert.equal(new Set(book.strings).size, book.strings.length, 'each string is stored once');
  for (const sheet of book.sheets) for (const row of sheet.rows) for (const cell of row.values()) if (cell.type === 's') assert.ok(Number(cell.raw) < book.strings.length);

  // The header style is bold white text on the brand colour.
  const styles = book.xml.get('xl/styles.xml');
  const xfs = all(styles, 'cellXfs')[0].children;
  const header = xfs[1].attrs;
  const font = all(styles, 'fonts')[0].children[Number(header.fontId)];
  assert.ok(font.children.some((c) => c.name === 'b'));
  assert.equal(font.children.find((c) => c.name === 'color').attrs.rgb, 'FFFFFFFF');
  assert.equal(all(all(styles, 'fills')[0].children[Number(header.fillId)], 'fgColor')[0].attrs.rgb, 'FF1B2A44');
  assert.equal(Number(all(styles, 'cellXfs')[0].attrs.count), xfs.length);
  assert.equal(Number(all(styles, 'fills')[0].attrs.count), all(styles, 'fills')[0].children.length);
  // Severity cells are filled; long text wraps.
  const findings = book.sheets.find((s) => s.name === 'Findings');
  const fills = new Set(findings.rows.slice(1).map((row) => `${row.get('A').value}:${row.get('A').style}`));
  assert.ok(fills.has('High:3') && fills.has('Medium:4') && fills.has('Low:5'), [...fills].join(' '));
  const keyFactsColumn = columnLetter(GOV_TABLES[1].columns.findIndex((c) => c.key === 'keyFacts'));
  assert.ok(book.sheets[1].rows.slice(1).some((row) => row.get(keyFactsColumn)?.style === '2'), 'long key facts wrap');
});

test('xlsx: nothing is ever a formula, and awkward text is stored safely', () => {
  const long = 'x'.repeat(40000);
  const table = {
    name: 'Awkward',
    columns: [{ key: 'a', label: 'A & <B> "C"' }, { key: 'n', label: 'N', type: 'number' }],
    rows: [
      { a: '=1+1', n: 1 }, { a: '+SUM(A1:A9)', n: 2.5 }, { a: '-2+3', n: -7 }, { a: '@cmd', n: 0 },
      { a: 'bell\u0007 nul\u0000 esc\u001b ok\ttab', n: Number.NaN }, { a: 'line one\r\nline two', n: Infinity },
      { a: long, n: 1e21 }, { a: 'a < b && c > "d" \'e\'', n: 3 }, { a: '_x0041_ stays text', n: 4 },
      { a: 'lone \uD83D surrogate, pair 😀', n: 5 }, { a: true, n: 6 }, { a: '', n: 7 }, { a: '  padded  ', n: 8 },
    ],
  };
  const buffer = writeXlsx([table], OPTS);
  const book = workbook(buffer);
  for (const [name, text] of book.parts) {
    assert.doesNotMatch(text, /<f[\s>/]/, `${name} has no formula element`);
    assert.doesNotMatch(text, /t="(str|e|b|inlineStr)"/, `${name} uses shared strings only`);
  }
  const cells = book.sheets[0].rows.map((row) => row.get('A'));
  assert.equal(cells[0].value, 'A & <B> "C"');
  assert.deepEqual(cells.slice(1, 5).map((c) => [c.type, c.value]), [['s', '=1+1'], ['s', '+SUM(A1:A9)'], ['s', '-2+3'], ['s', '@cmd']]);
  assert.equal(cells[5].value, 'bell nul esc ok\ttab', 'control characters are removed, tabs kept');
  assert.equal(cells[6].value, 'line one\nline two');
  assert.equal(cells[6].style, '2', 'a cell with a line break wraps');
  assert.equal(cells[7].value.length, MAX_CELL_CHARS);
  assert.match(cells[7].value, /^x+… \[truncated: longer than a spreadsheet cell can hold\]$/);
  assert.equal(cells[8].value, 'a < b && c > "d" \'e\'');
  assert.equal(cells[9].value, '_x005F_x0041_ stays text', 'Excel shows this as _x0041_');
  assert.equal(cells[10].value, 'lone  surrogate, pair 😀');
  assert.equal(cells[11].value, 'yes');
  assert.equal(cells[12], undefined, 'an empty string is an empty cell');
  assert.equal(cells[13].value, '  padded  ');
  assert.match(book.parts.get('xl/sharedStrings.xml'), /xml:space="preserve"/);
  const numbers = book.sheets[0].rows.map((row) => row.get('B'));
  assert.deepEqual(numbers.slice(1, 5).map((c) => [c.type, c.value]), [[undefined, 1], [undefined, 2.5], [undefined, -7], [undefined, 0]]);
  assert.equal(numbers[5].type, 's', 'NaN is not a number a spreadsheet can hold');
  assert.equal(numbers[6].type, 's');
  assert.equal(numbers[7].value, 1e21);
  // Reproducible unless a date is asked for.
  assert.ok(buffer.equals(writeXlsx([table], OPTS)));
  assert.doesNotMatch(book.parts.get('docProps/core.xml'), /dcterms:created/);
  const dated = workbook(writeXlsx([table], { ...OPTS, date: '2026-12-05T10:00:00Z' }));
  assert.equal(all(dated.xml.get('docProps/core.xml'), 'dcterms:created')[0].text, '2026-12-05T10:00:00Z');
});

// ---------------------------------------------------------------- secrets

const SUB = '33333333-3333-3333-3333-333333333333';
const RG = `/subscriptions/${SUB}/resourceGroups/rg-fiction`;
const SECRETS = ['Fict10nal!Pass', 'Fict10nalPwd9', 'Fict10nalAccountKey00', 'tok-Fict10nal-123', 'Fict10nalSharedKey', 'Fict10nalGroupSecret', 'Fict10nalSasSig'];
const SECRET_INVENTORY = {
  format: 'spartanatlas.azure-inventory/v1',
  provider: 'azure',
  source: 'fixture',
  scope: { subscriptionId: SUB, subscriptionName: 'Fictional Secrets Subscription', tags: { deployToken: 'tok-Fict10nal-123' } },
  retrievedAt: '2026-12-05T00:00:00Z',
  containers: {
    resourceGroups: [{ id: RG, name: 'rg-fiction', subscriptionId: SUB, location: 'westus3', tags: { clientSecret: 'Fict10nalGroupSecret', env: 'test' } }],
  },
  resources: [
    {
      id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-fiction`, name: 'vm-fiction', type: 'Microsoft.Compute/virtualMachines',
      location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB,
      tags: { owner: '=cmd|calc', apiToken: 'tok-Fict10nal-123', note: 'Server=tcp:sql.example.invalid;Password=Fict10nalPwd9;' },
      properties: {
        hardwareProfile: { vmSize: 'Standard_B2s' },
        osProfile: { computerName: 'vm-fiction', adminUsername: 'fictionadmin', adminPassword: 'Fict10nal!Pass' },
        storageProfile: { osDisk: { osType: 'Linux' } },
      },
    },
    {
      id: `${RG}/providers/Microsoft.Web/sites/app-fiction`, name: 'app-fiction', type: 'Microsoft.Web/sites',
      location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB, kind: 'app',
      properties: {
        siteConfig: {
          connectionStrings: [{ name: 'db', connectionString: 'Server=tcp:sql.example.invalid;User ID=app;Password=Fict10nalPwd9;' }],
          appSettings: [{ name: 'STORAGE', value: 'DefaultEndpointsProtocol=https;AccountName=stfiction;AccountKey=Fict10nalAccountKey00==' }],
        },
        sasUrl: 'https://stfiction.blob.core.windows.net/c?sv=2024&sig=Fict10nalSasSig',
      },
    },
    {
      id: `${RG}/providers/Microsoft.Network/connections/cn-fiction`, name: 'cn-fiction', type: 'Microsoft.Network/connections',
      location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB,
      properties: { connectionType: 'IPsec', sharedKey: 'Fict10nalSharedKey', connectionStatus: 'Connected' },
    },
  ],
  governance: {
    advisor: [{
      id: `${RG}/providers/Microsoft.Web/sites/app-fiction/providers/Microsoft.Advisor/recommendations/1`,
      resourceId: `${RG}/providers/Microsoft.Web/sites/app-fiction`, category: 'Security', impact: 'High',
      problem: 'Rotate the key', solution: 'The setting holds AccountKey=Fict10nalAccountKey00== in plain text',
    }],
  },
  sections: { advisor: { status: 'denied', message: 'Call failed for https://example.invalid/x?sv=1&sig=Fict10nalSasSig' } },
};

test('no export ever carries a secret value', () => {
  const text = JSON.stringify(SECRET_INVENTORY, null, 2);
  const graph = normalizeAzureInventory(text, { sourcePath: 'fixtures/secrets.json' });
  const tables = buildTables(graph, SECRET_INVENTORY, OPTS);
  const outputs = new Map();
  for (const t of tables) outputs.set(`csv:${t.name}`, toCsv(t));
  const zip = readZipEntries(writeXlsx(tables, OPTS));
  for (const name of zip.names()) outputs.set(`xlsx:${name}`, zip.read(name).toString('utf8'));
  outputs.set('drawio', toDrawio(graph, OPTS));
  outputs.set('drawio (no icons)', toDrawio(graph, { ...OPTS, azureShapes: false }));
  outputs.set('tables', JSON.stringify(tables));
  for (const [name, output] of outputs) {
    for (const secret of SECRETS) assert.ok(!output.includes(secret), `${name} must not contain ${secret}`);
    assert.doesNotMatch(output, /AccountKey=|Password=|sig=Fict/i, name);
  }
  // The place of a removed value is marked, and harmless neighbours are kept.
  const resources = outputs.get('csv:Resources');
  assert.ok(resources.includes(`apiToken=${SECRET_MARK}`));
  assert.ok(resources.includes(`note=${SECRET_MARK}`));
  assert.ok(resources.includes('fictionadmin'));
  assert.ok(resources.includes("'=cmd|calc") || resources.includes('owner==cmd|calc'), 'the tag value is still there as text');
  assert.ok(outputs.get('csv:Resource groups').includes(`clientSecret=${SECRET_MARK}; env=test`));
  assert.ok(outputs.get('csv:Tags').includes(SECRET_MARK));
  assert.ok(outputs.get('csv:Findings').includes(SECRET_MARK), 'a secret quoted in a finding is removed');
  assert.ok(outputs.get('csv:Summary').includes(`deployToken=${SECRET_MARK}`));
  assert.match(outputs.get('csv:Summary'), /Discovery: Azure Advisor recommendations,Not read: .*\[secret: value not shown\]/);
  assert.ok(outputs.get('xlsx:xl/sharedStrings.xml').includes(SECRET_MARK));
  // The workbook holds the injection attempt as text, and no formula.
  const sheets = [...outputs].filter(([n]) => n.startsWith('xlsx:xl/worksheets/'));
  for (const [name, xml] of sheets) assert.doesNotMatch(xml, /<f[\s>/]/, name);
});

// ---------------------------------------------------------------- draw.io

function drawing(xml) {
  const root = parseXml(xml, 'drawio');
  assert.equal(root.name, 'mxfile');
  const pages = root.children.map((diagram) => {
    assert.equal(diagram.name, 'diagram');
    const model = diagram.children[0];
    assert.equal(model.name, 'mxGraphModel');
    const cells = [];
    for (const child of model.children[0].children) {
      const wrapped = child.name === 'object' || child.name === 'UserObject';
      const cell = wrapped ? child.children[0] : child;
      assert.equal(cell.name, 'mxCell');
      const geometry = cell.children.find((c) => c.name === 'mxGeometry');
      cells.push({
        id: wrapped ? child.attrs.id : cell.attrs.id,
        label: wrapped ? child.attrs.label : cell.attrs.value,
        data: wrapped ? child.attrs : {},
        ...cell.attrs,
        geometry: geometry && { x: Number(geometry.attrs.x), y: Number(geometry.attrs.y), w: Number(geometry.attrs.width), h: Number(geometry.attrs.height), relative: geometry.attrs.relative },
      });
    }
    return { name: diagram.attrs.name, id: diagram.attrs.id, cells, byId: new Map(cells.map((c) => [c.id, c])) };
  });
  return { root, pages };
}

/** The structural rules every page must meet. */
function checkPages(xml) {
  const { root, pages } = drawing(xml);
  assert.ok(pages.length >= 1);
  assert.equal(Number(root.attrs.pages), pages.length);
  assert.equal(new Set(pages.map((p) => p.name)).size, pages.length, 'page names are unique');
  assert.equal(new Set(pages.map((p) => p.id)).size, pages.length, 'page ids are unique');
  for (const page of pages) {
    const where = `page "${page.name}"`;
    assert.equal(page.byId.size, page.cells.length, `${where}: every id is unique`);
    for (const c of page.cells) assert.ok(c.id, `${where}: every cell has an id`);
    assert.deepEqual([page.cells[0].id, page.cells[0].parent], ['0', undefined], `${where}: root cell 0`);
    assert.deepEqual([page.cells[1].id, page.cells[1].parent], ['1', '0'], `${where}: layer cell 1`);
    const vertices = page.cells.filter((c) => c.vertex === '1');
    const edges = page.cells.filter((c) => c.edge === '1');
    assert.equal(vertices.length + edges.length + 2, page.cells.length, `${where}: every cell is a vertex or an edge`);
    for (const v of vertices) {
      assert.ok(page.byId.has(v.parent), `${where}: ${v.id} has a parent on this page`);
      const g = v.geometry;
      assert.ok(g && [g.x, g.y, g.w, g.h].every(Number.isFinite) && g.w > 0 && g.h > 0, `${where}: ${v.id} has a geometry`);
      assert.match(v.style, /html=1/, `${where}: ${v.id} uses an HTML label`);
      assert.match(v.style, /whiteSpace=wrap/, `${where}: ${v.id} wraps its label`);
    }
    for (const e of edges) {
      assert.equal(page.byId.get(e.source)?.vertex, '1', `${where}: ${e.id} starts at a cell on this page`);
      assert.equal(page.byId.get(e.target)?.vertex, '1', `${where}: ${e.id} ends at a cell on this page`);
      assert.notEqual(e.source, e.target);
      assert.match(e.style, /edgeStyle=orthogonalEdgeStyle/);
      assert.equal(e.geometry?.relative, '1');
      assert.ok(e.label, `${where}: ${e.id} has a label`);
    }
    // Cells that share a parent never overlap, and a child stays inside its container.
    const siblings = new Map();
    for (const v of vertices) { if (!siblings.has(v.parent)) siblings.set(v.parent, []); siblings.get(v.parent).push(v); }
    for (const [parent, list] of siblings) {
      const box = page.byId.get(parent).geometry;
      for (const [i, a] of list.entries()) {
        if (box) {
          assert.ok(a.geometry.x >= 0 && a.geometry.y >= 0 && a.geometry.x + a.geometry.w <= box.w && a.geometry.y + a.geometry.h <= box.h, `${where}: ${a.id} fits inside ${parent}`);
        }
        for (const b of list.slice(i + 1)) {
          const apart = a.geometry.x + a.geometry.w <= b.geometry.x || b.geometry.x + b.geometry.w <= a.geometry.x
            || a.geometry.y + a.geometry.h <= b.geometry.y || b.geometry.y + b.geometry.h <= a.geometry.y;
          assert.ok(apart, `${where}: ${a.id} and ${b.id} overlap`);
        }
      }
    }
    assert.ok(vertices.some((v) => /^<b>Legend<\/b>/.test(v.label)), `${where}: has a legend`);
    assert.ok(vertices.some((v) => /^Generated by .+ from .+\. Edit freely: this is a copy\.$/.test(v.label)), `${where}: has the footer`);
  }
  return pages;
}

test('drawio: the governance sample gives an overview, a topology page and one page per resource group', () => {
  const xml = toDrawio(GOV.graph, OPTS);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<mxfile /);
  assert.doesNotMatch(xml, /<diagram[^>]*>[A-Za-z0-9+/=]{40,}<\/diagram>/, 'pages are not compressed');
  const pages = checkPages(xml);
  assert.deepEqual(pages.map((p) => p.name), ['Overview', 'Network topology', 'rg-hub-monitor', 'rg-hub-network', 'rg-prod-app', 'rg-prod-data', 'rg-prod-network', 'rg-prod-sandbox', 'rg-prod-web']);
  assert.equal(pages.length, GOV.graph.groups.length + 2);
  const page = (name) => pages.find((p) => p.name === name);
  const cell = (p, label) => p.cells.find((c) => c.vertex === '1' && c.label?.startsWith(`<b>${label}</b>`));
  const footer = pages[0].cells.find((c) => c.label?.startsWith('Generated by'));
  assert.equal(footer.label, 'Generated by SpartanAtlas test from examples/azure-governance/inventory.json. Edit freely: this is a copy.');

  // Overview: a swimlane per subscription, a box per group, an arrow per pair of linked groups.
  const overview = page('Overview');
  const production = overview.cells.find((c) => c.label === 'Atlas Outfitters Production (5 resource groups)');
  assert.match(production.style, /^swimlane;/);
  const web = cell(overview, 'rg-prod-web');
  assert.equal(web.label, '<b>rg-prod-web</b><br>12 resources<br>westus3');
  assert.equal(web.parent, production.id);
  assert.equal(web.data.resourceGroup, 'rg-prod-web');
  assert.equal(web.data.subscription, 'Atlas Outfitters Production');
  assert.equal(cell(overview, 'rg-prod-sandbox').label, '<b>rg-prod-sandbox</b><br>0 resources<br>westus3');
  const memberOf = new Map(GOV.graph.groups.flatMap((g) => g.members.map((m) => [m, g.name])));
  const crossing = GOV.graph.edges.filter((e) => memberOf.get(e.from) !== memberOf.get(e.to));
  const pairs = new Set(crossing.map((e) => [memberOf.get(e.from), memberOf.get(e.to)].sort().join('|')));
  const arrows = overview.cells.filter((c) => c.edge === '1');
  assert.equal(arrows.length, pairs.size);
  assert.equal(arrows.reduce((n, a) => n + Number(a.data.links), 0), crossing.length, 'every cross-group link is counted once');
  for (const a of arrows) assert.match(a.label, /^\d+ links?$/);
  const hubToProd = arrows.find((a) => [a.data.from, a.data.to].sort().join('|') === 'rg-hub-network|rg-prod-network');
  assert.match(hubToProd.style, /startArrow=block/, 'links run both ways between the two network groups');
  assert.match(hubToProd.data.detail, /vnet-prod is peered with vnet-hub/);

  // A group page: resources sit inside their subnet, the rest by category, neighbours apart.
  const network = page('rg-prod-network');
  const group = network.cells.find((c) => c.label === 'rg-prod-network (9 resources)');
  assert.match(group.style, /^swimlane;/);
  const vnet = cell(network, 'vnet-prod');
  assert.match(vnet.style, /^swimlane;/);
  assert.equal(vnet.label, '<b>vnet-prod</b> &#183; Virtual network &#183; 10.1.0.0/16');
  assert.equal(vnet.parent, group.id);
  const subnet = cell(network, 'snet-web');
  assert.equal(subnet.parent, vnet.id);
  assert.equal(subnet.label, '<b>snet-web</b> &#183; Subnet &#183; 10.1.1.0/24');
  assert.equal(subnet.data.type, 'microsoft.network/virtualnetworks/subnets');
  const others = network.cells.find((c) => /^Other resource groups \(\d+\)$/.test(c.label ?? ''));
  assert.match(others.style, /dashed=1/);
  const nic = cell(network, 'nic-vm-web-01');
  assert.equal(nic.parent, others.id);
  assert.match(nic.label, /<br>in rg-prod-web$/);
  assert.ok(network.cells.some((c) => c.edge === '1' && c.source === nic.id && c.target === subnet.id && c.label === 'connects to subnet'));
  const categories = network.cells.filter((c) => c.parent === group.id && c.id !== vnet.id).map((c) => c.label);
  assert.deepEqual(categories, ['Networking (2)', 'Security (3)']);

  const webPage = page('rg-prod-web');
  const vm = cell(webPage, 'vm-web-01');
  assert.equal(vm.label, '<b>vm-web-01</b><br>Virtual machine<br>Standard_D4s_v5');
  assert.match(vm.style, /shape=image;.*image=img\/lib\/azure2\/compute\/Virtual_Machine\.svg;/);
  assert.match(vm.style, /verticalLabelPosition=bottom/);
  assert.deepEqual(
    { resourceId: vm.data.resourceId, type: vm.data.type, resourceGroup: vm.data.resourceGroup, subscription: vm.data.subscription, region: vm.data.region },
    { resourceId: '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prod-web/providers/Microsoft.Compute/virtualMachines/vm-web-01', type: 'microsoft.compute/virtualmachines', resourceGroup: 'rg-prod-web', subscription: 'Atlas Outfitters Production', region: 'westus3' },
  );
  const usesNic = webPage.cells.find((c) => c.edge === '1' && c.source === vm.id && c.target === cell(webPage, 'nic-vm-web-01').id);
  assert.equal(usesNic.label, 'uses network interface');
  assert.equal(usesNic.data.basis, 'Stated by a field');
  assert.match(usesNic.data.sourceField, /properties\.networkProfile\.networkInterfaces\[0\]\.id \(line \d+\)/);
  assert.doesNotMatch(usesNic.style, /dashed=1/);
  assert.match(usesNic.data.tooltip, /^vm-web-01 uses network interface nic-vm-web-01\. /);
  assert.equal(cell(page('rg-prod-sandbox'), 'rg-prod-sandbox'), undefined);
  assert.ok(page('rg-prod-sandbox').cells.some((c) => c.label === 'No resources in this resource group.'));

  // An inferred link is dashed and keeps its reason.
  const routes = network.cells.find((c) => c.edge === '1' && c.data.kind === 'next-hop');
  assert.match(routes.style, /dashed=1/);
  assert.match(routes.data.basis, /^Inferred: The route names its next hop by IP address/);
  assert.equal(routes.data.sourceField.replace(/ \(line \d+\)/, ''), 'rt-prod: properties.routes[0].properties.nextHopIpAddress');

  // Topology: both networks with their subnets, the peering as one two-headed arrow, gateway and firewall in their subnets.
  const topology = page('Network topology');
  const hub = cell(topology, 'vnet-hub');
  assert.equal(hub.label, '<b>vnet-hub</b> &#183; Virtual network &#183; 10.0.0.0/16 &#183; in rg-hub-network');
  const prodNet = cell(topology, 'vnet-prod');
  const peerings = topology.cells.filter((c) => c.edge === '1' && c.data.kind === 'peering');
  assert.equal(peerings.length, 1);
  assert.deepEqual([peerings[0].source, peerings[0].target].sort(), [hub.id, prodNet.id].sort());
  assert.match(peerings[0].style, /startArrow=block/);
  assert.match(peerings[0].data.sourceField, /vnet-hub: .*; vnet-prod: |vnet-prod: .*; vnet-hub: /);
  assert.equal(topology.cells.filter((c) => c.vertex === '1' && c.data.type === 'microsoft.network/virtualnetworks/subnets').length, 6);
  assert.equal(cell(topology, 'GatewaySubnet').parent, hub.id);
  assert.equal(cell(topology, 'vgw-hub').parent, cell(topology, 'GatewaySubnet').id);
  assert.equal(cell(topology, 'afw-hub').parent, cell(topology, 'AzureFirewallSubnet').id);
  for (const name of ['cn-headquarters', 'lgw-headquarters', 'privatelink.blob.core.windows.net', 'link-prod']) assert.ok(cell(topology, name), name);
  const kinds = new Set(topology.cells.filter((c) => c.edge === '1').map((c) => c.data.kind));
  for (const k of ['peering', 'gateway', 'local-gateway', 'dns-link']) assert.ok(kinds.has(k), k);
  assert.equal(cell(topology, 'vm-web-01'), undefined, 'machines are not part of the topology page');
});

test('drawio: output is deterministic, and the Azure icons can be turned off', () => {
  const xml = toDrawio(GOV.graph, OPTS);
  assert.equal(toDrawio(GOV.graph, OPTS), xml);
  const reloaded = load('examples/azure-governance/inventory.json');
  assert.equal(toDrawio(reloaded.graph, OPTS), xml);
  assert.equal(toDrawio(GOV.graph, { ...OPTS, azureShapes: true }), xml, 'icons are on by default');
  const plain = toDrawio(GOV.graph, { ...OPTS, azureShapes: false });
  assert.doesNotMatch(plain, /img\/lib\/azure2|shape=image/);
  const pages = checkPages(plain);
  const vm = pages.find((p) => p.name === 'rg-prod-web').cells.find((c) => c.label?.startsWith('<b>vm-web-01</b>'));
  assert.match(vm.style, /^rounded=1;.*fillColor=#DBEAFE;strokeColor=#2563EB;/);
  // Only icon files from the short list of certain names are ever used.
  const used = new Set([...xml.matchAll(/image=img\/lib\/azure2\/([A-Za-z_/]+\.svg)/g)].map((m) => m[1]));
  const certain = ['compute/Virtual_Machine.svg', 'networking/Virtual_Networks.svg', 'networking/Network_Interfaces.svg', 'networking/Network_Security_Groups.svg', 'networking/Public_IP_Addresses.svg', 'networking/Load_Balancers.svg', 'networking/Firewalls.svg', 'networking/Virtual_Network_Gateways.svg', 'storage/Storage_Accounts.svg', 'compute/Disks.svg', 'security/Key_Vaults.svg', 'databases/SQL_Server.svg', 'databases/SQL_Database.svg', 'identity/Managed_Identities.svg', 'networking/Route_Tables.svg', 'networking/Private_Endpoint.svg', 'networking/DNS_Zones.svg', 'networking/Subnet.svg'];
  assert.ok(used.size > 5);
  for (const u of used) assert.ok(certain.includes(u), u);
});

test('drawio: the large enterprise sample is drawn quickly, without overlaps', () => {
  const started = Date.now();
  const xml = toDrawio(ENTERPRISE.graph, { title: 'Meridian Freight', generator: 'SpartanAtlas test' });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5000, `took ${elapsed} ms`);
  const pages = checkPages(xml);
  assert.equal(pages.length, ENTERPRISE.graph.groups.length + 2);
  // Every resource is on its own group's page, and every unresolved reference is drawn dashed somewhere.
  for (const g of ENTERPRISE.graph.groups) {
    const page = pages.find((p) => p.name === g.name);
    const ids = new Set(page.cells.map((c) => c.data?.resourceId).filter(Boolean));
    for (const m of g.members) assert.ok(ids.has(ENTERPRISE.graph.nodes.find((n) => n.id === m).nativeId), `${g.name}: ${m}`);
  }
  for (const n of ENTERPRISE.graph.nodes.filter((x) => x.status === 'unresolved')) {
    const cells = pages.flatMap((p) => p.cells.filter((c) => c.data?.resourceId === n.nativeId).map((c) => ({ c, p })));
    assert.ok(cells.length >= 1, `${n.name} is drawn`);
    for (const { c, p } of cells) {
      assert.match(c.style, /dashed=1/);
      assert.match(p.byId.get(c.parent).label, /^Not in this inventory/);
      for (const e of p.cells.filter((x) => x.edge === '1' && (x.source === c.id || x.target === c.id))) assert.match(e.style, /dashed=1/);
    }
  }
});

test('drawio: one very large resource group stays a readable grid', () => {
  const resources = Array.from({ length: 150 }, (_, i) => {
    const kinds = [['Microsoft.Compute/virtualMachines', 'vm'], ['Microsoft.Storage/storageAccounts', 'st'], ['Microsoft.KeyVault/vaults', 'kv'], ['Microsoft.Network/publicIPAddresses', 'pip'], ['Microsoft.Logic/workflows', 'logic']];
    const [type, prefix] = kinds[i % kinds.length];
    const name = `${prefix}-fiction-${String(i).padStart(3, '0')}`;
    return { id: `${RG}/providers/${type}/${name}`, name, type, location: 'westus3', resourceGroup: 'rg-fiction', subscriptionId: SUB };
  });
  const inventory = { format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB }, resources };
  const graph = normalizeAzureInventory(JSON.stringify(inventory), { sourcePath: 'fixtures/large.json' });
  const pages = checkPages(toDrawio(graph, OPTS));
  assert.deepEqual(pages.map((p) => p.name), ['rg-fiction']);
  const page = pages[0];
  const nodes = page.cells.filter((c) => c.data?.type);
  assert.equal(nodes.length, 150);
  const group = page.cells.find((c) => c.label === 'rg-fiction (150 resources)');
  assert.ok(group.geometry.w < 3000, `the page wraps instead of growing sideways (${group.geometry.w}px wide)`);
  for (const band of page.cells.filter((c) => c.parent === group.id)) {
    const columns = new Set(page.cells.filter((c) => c.parent === band.id).map((c) => c.geometry.x));
    assert.ok(columns.size <= 8, `${band.label}: at most 8 columns`);
  }
});

test('drawio: no groups, no resources, one resource, and awkward names', () => {
  // Nothing at all.
  const empty = checkPages(toDrawio(EMPTY.graph, OPTS));
  assert.deepEqual(empty.map((p) => p.name), ['Overview']);
  assert.ok(empty[0].cells.some((c) => c.label === 'There are no resources in this export.'));
  assert.equal(checkPages(toDrawio({ format: 'spartanatlas.graph/v1', sources: [], nodes: [], edges: [], groups: [] })).length, 1);

  // Resources but no groups: everything goes on one page.
  const ungrouped = { ...SMALL.graph, groups: [], containers: [] };
  const flat = checkPages(toDrawio(ungrouped, OPTS));
  assert.deepEqual(flat.map((p) => p.name), ['Network topology', 'Resources']);
  assert.equal(flat[1].cells.filter((c) => c.data?.status === 'In this inventory').length, SMALL.graph.nodes.filter((n) => n.status === 'resolved').length);
  assert.equal(flat[1].cells.filter((c) => c.data?.status === 'Not in this inventory').length, SMALL.graph.nodes.filter((n) => n.status === 'unresolved').length);

  // One resource, with a name that needs escaping everywhere.
  const name = 'vm "one" <b>&amp; \'two\'';
  const inventory = {
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: SUB },
    resources: [{ id: `${RG}/providers/Microsoft.Compute/virtualMachines/vm-one`, name, type: 'Microsoft.Compute/virtualMachines', location: 'westus3', resourceGroup: 'rg <fiction> & "co"', subscriptionId: SUB }],
  };
  const graph = normalizeAzureInventory(JSON.stringify(inventory), { sourcePath: 'fixtures/one & only.json' });
  const xml = toDrawio(graph, { title: 'A <title> & "more"', generator: 'Spartan<Atlas> & "test"' });
  const single = checkPages(xml);
  assert.deepEqual(single.map((p) => p.name), ['rg <fiction> & "co"']);
  const vm = single[0].cells.find((c) => c.data?.type);
  assert.equal(vm.label, '<b>vm "one" &lt;b&gt;&amp;amp; \'two\'</b><br>Virtual machine', 'the name is text inside the HTML label, not markup');
  assert.equal(vm.data.resourceGroup, 'rg <fiction> & "co"');
  assert.equal(single[0].cells.filter((c) => c.edge === '1').length, 0);
  assert.ok(single[0].cells.some((c) => c.label === 'Generated by Spartan&lt;Atlas&gt; &amp; "test" from fixtures/one &amp; only.json. Edit freely: this is a copy.'));

  // A narrowed graph: the neighbours a group's links name are drawn apart from the group.
  const part = splitByGroup(GOV.graph).find((p) => p.group.name === 'rg-prod-app');
  const narrowed = checkPages(toDrawio(part.graph, OPTS));
  assert.deepEqual(narrowed.map((p) => p.name), ['rg-prod-app']);
  const outside = narrowed[0].cells.find((c) => /^Other resource groups/.test(c.label ?? ''));
  assert.ok(narrowed[0].cells.some((c) => c.parent === outside.id && c.label.startsWith('<b>snet-app</b>')));

  // Two groups with the same name in two subscriptions get two distinct pages.
  const twin = structuredClone(SMALL.graph);
  twin.groups.push({ ...twin.groups[0], id: `${twin.groups[0].id}-twin`, account: 'aaaaaaaa-1111-2222-3333-444444444444', members: [] });
  const twins = checkPages(toDrawio(twin, OPTS));
  assert.equal(new Set(twins.map((p) => p.name)).size, twins.length);
  assert.equal(twins.filter((p) => p.name.startsWith('rg-atlas-demo')).length, 2);
});
