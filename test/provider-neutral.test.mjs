// Shared code carries no provider's words (decision D2).
//
// Two guards:
//   1. A scan of the shared source folders for words that belong to one provider.
//      They belong in that provider's profile (src/providers/<name>/profile.mjs), which
//      shared code reaches through src/providers/registry.mjs.
//   2. A small fictional graph of an invented provider, "examplecloud", pushed through
//      the reports, exports, explorer and analysis. Nothing in what comes out may use
//      another provider's words, and the neutral words must be there.
// No adapter for another cloud exists or is implied: the graph is written by hand.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { GRAPH_FORMAT, validateGraph } from '../src/graph/graph.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { providerProfile, providerNames, profileOf, profileShape, normalizeInventory, optionValue, DEFAULT_PROVIDER } from '../src/providers/registry.mjs';
import { GENERIC_PROFILE } from '../src/providers/generic-profile.mjs';
import { summarize } from '../src/analysis/summary.mjs';
import { searchResources } from '../src/analysis/search.mjs';
import { findNodes, dependenciesOf, blastRadius, crossBoundaryLinks, tracePath } from '../src/analysis/trace.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { summaryReport, governanceReport, auditReport, changeReport } from '../src/report/pages.mjs';
import { costReport } from '../src/report/cost-page.mjs';
import { networkPage } from '../src/report/network-page.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { coverageRows, scopeText } from '../src/report/shell.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { toCsv } from '../src/export/csv.mjs';
import { writeXlsx } from '../src/export/xlsx.mjs';
import { toDrawio } from '../src/export/drawio.mjs';
import { buildScene } from '../src/export/diagram-scene.mjs';
import { toSvgPages } from '../src/export/image.mjs';
import { toVsdx } from '../src/export/vsdx.mjs';
import { toDocx } from '../src/export/docx.mjs';
import { toExportJson } from '../src/export/json.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { indexPage } from '../src/render/index-page.mjs';
import { graphToArchify } from '../src/render/archify-ir.mjs';
import { diagramMarkers, markerSentences, markerLegendCard, markerListHtml } from '../src/render/diagram-findings.mjs';
import { readZipSafe } from '../src/util/zip-read.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- 1. the source scan

/** The folders whose code must work for any provider. A folder that does not exist yet is skipped. */
const SHARED_DIRS = ['graph', 'analysis', 'export', 'report', 'render', 'cli', 'snapshot', 'automation', 'server'];

/** Words that belong to one provider. Matched outside comments, in code and in strings. */
const PROVIDER_WORDS = [
  /\bazure/i, /subscription/i, /resource[ -]?groups?/i, /management[ -]?groups?/i, /\btenant/i,
  /\badvisor\b/i, /defender/i, /\bentra\b/i, /microsoft/i,
  /-Governance\b/, /-GovernanceDetail\b/, /-Cost\b/, /-PrincipalNames\b/, /-AllSubscriptions\b/,
];

/**
 * The only places a provider's word may stand in shared code. Each entry is one
 * file (or every file, '*') and the exact text allowed there, with the reason.
 * Adding an entry needs a reason as good as these: the usual fix is a profile lookup.
 */
const ALLOWED = [
  // The kind of an organizational container in graph format v1 (docs/graph-format.md). It is a
  // value of the saved format, not a word shown to anyone: what a reader sees comes from the
  // profile (containerKinds). Renaming it would make every saved graph invalid.
  { file: '*', text: /'management-group'/g, why: 'graph format v1 container kind' },
  // The redactor recognises secret-looking key names of any provider. "subscriptionKey" is such a
  // name (an API key), and has nothing to do with what an account is called.
  { file: 'src/report/facts.mjs', text: /subscriptionkey/g, why: 'a secret key name the redactor must recognise' },
  // Microsoft Edge is a browser that can print a report to PDF. It is not the cloud provider.
  { file: 'src/report/pdf.mjs', text: /'Microsoft', 'Edge'|'Microsoft Edge\.app', 'Microsoft Edge'|'microsoft-edge(-stable)?'/g, why: 'browser names and paths' },
  // XML namespaces of the Visio file format, fixed by that format.
  { file: 'src/export/vsdx.mjs', text: /http:\/\/schemas\.microsoft\.com\/[a-z0-9/]+/g, why: 'Visio (OPC) XML namespaces' },
  { file: 'src/export/docx.mjs', text: /http:\/\/schemas\.microsoft\.com\/[a-z0-9/]+/g, why: 'Word (OOXML) XML namespaces' },
];

/** Source without comments: whole-line and trailing `//` comments, and block comments that start a line. */
function withoutComments(source) {
  return source
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (block) => block.replace(/[^\n]/g, ''))
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n');
}

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : path.endsWith('.mjs') ? [path] : [];
});

test('shared code: no provider words outside comments, except the allow-list', () => {
  const dirs = SHARED_DIRS.map((d) => join(ROOT, 'src', d)).filter((d) => existsSync(d));
  assert.ok(dirs.length >= 6, 'the shared folders are where this test expects them');
  const hits = [];
  const used = new Set();
  for (const file of dirs.flatMap(walk)) {
    const rel = relative(ROOT, file).split(sep).join('/');
    let code = withoutComments(readFileSync(file, 'utf8'));
    for (const [i, rule] of ALLOWED.entries()) {
      if (rule.file !== '*' && rule.file !== rel) continue;
      code = code.replace(rule.text, () => { used.add(i); return ''; });
    }
    code.split('\n').forEach((line, n) => {
      for (const word of PROVIDER_WORDS) {
        const m = word.exec(line);
        if (m) { hits.push(`${rel}:${n + 1}: "${m[0]}" in: ${line.trim().slice(0, 140)}`); break; }
      }
    });
  }
  assert.deepEqual(hits, [], `provider words in shared code. Ask the provider profile instead (src/providers/registry.mjs):\n${hits.join('\n')}`);
  // An entry that no longer matches anything is removed, so the list stays short and true.
  ALLOWED.forEach((rule, i) => assert.ok(used.has(i), `allow-list entry no longer needed: ${rule.why}`));
});

test('shared code imports no provider adapter: it goes through the registry', () => {
  const dirs = SHARED_DIRS.map((d) => join(ROOT, 'src', d)).filter((d) => existsSync(d));
  const hits = [];
  for (const file of dirs.flatMap(walk)) {
    const imports = readFileSync(file, 'utf8').match(/^\s*import\s[^;]*?from\s+'[^']+'/gm) ?? [];
    for (const line of imports) if (/providers\/(?!registry\.mjs)/.test(line)) hits.push(`${relative(ROOT, file)}: ${line.trim().slice(0, 140)}`);
  }
  assert.deepEqual(hits, []);
});

// ---------------------------------------------------------------- the profile contract

test('profiles: every provider profile has the same shape as the generic one', () => {
  assert.deepEqual(providerNames(), ['azure']);
  for (const name of providerNames()) assert.deepEqual(profileShape(providerProfile(name)), profileShape(GENERIC_PROFILE), `${name} and the generic profile have different keys`);
});

test('profiles: a registered name gets its profile, an unknown name the generic one, no name the default', () => {
  assert.equal(providerProfile('azure').name, 'azure');
  assert.equal(providerProfile('AZURE').name, 'azure');
  assert.equal(providerProfile('examplecloud'), GENERIC_PROFILE);
  assert.equal(providerProfile(undefined).name, DEFAULT_PROVIDER);
  assert.equal(profileOf({ sources: [{ provider: 'examplecloud' }], nodes: [] }), GENERIC_PROFILE);
  assert.equal(profileOf({ nodes: [{ id: 'azure:/x', provider: 'azure' }] }).name, 'azure');
  assert.equal(profileOf({ format: 'spartanatlas.azure-inventory/v1' }).name, 'azure');
  assert.equal(profileOf({ format: 'spartanatlas.examplecloud-inventory/v1' }), GENERIC_PROFILE);
  assert.equal(profileOf(GENERIC_PROFILE), GENERIC_PROFILE, 'a profile is returned as it is');
  // The generic profile itself names no provider.
  const words = JSON.stringify(GENERIC_PROFILE, (k, v) => (typeof v === 'function' ? String(v) : v instanceof RegExp ? String(v) : v));
  assert.doesNotMatch(words.replace(/"management-group"/g, ''), /azure|subscription|resource[ -]?group|management[ -]?group|advisor|defender|\bentra\b|microsoft/i);
});

test('profiles: an inventory of a provider without an adapter is refused with a plain message', () => {
  assert.throws(() => normalizeInventory(JSON.stringify({ format: 'spartanatlas.examplecloud-inventory/v1', resources: [] })), /no adapter/);
});

test('command line: --account and --group are the options; a provider\'s own names are aliases of them', () => {
  assert.equal(optionValue({ account: 'a' }, 'account'), 'a');
  assert.equal(optionValue({ subscription: 's' }, 'account'), 's');
  assert.equal(optionValue({ 'resource-group': 'g' }, 'group'), 'g');
  assert.equal(optionValue({ group: 'n', 'resource-group': 'g' }, 'group'), 'n', 'the neutral name wins');
  const help = spawnSync(process.execPath, [join(ROOT, 'bin', 'spartanatlas.mjs'), '--help'], { encoding: 'utf8' }).stdout;
  assert.match(help, /--account <id-or-name>/);
  assert.match(help, /--group <name>/);
  assert.match(help, /--subscription <id-or-name> is --account, and --resource-group <name> is --group/);
  // Both names select the same resources.
  const inv = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'bin', 'spartanatlas.mjs'), 'search', inv, ...args, '--json'], { encoding: 'utf8' });
  const neutral = run('--group', 'rg-prod-web');
  const own = run('--resource-group', 'rg-prod-web');
  assert.equal(neutral.status, 0, neutral.stderr);
  assert.equal(neutral.stdout, own.stdout);
  assert.ok(JSON.parse(neutral.stdout).length > 0);
});

// ---------------------------------------------------------------- 2. the fictional provider

const P = 'examplecloud';
const ev = (field, line) => [{ source: 'src-1', field, pointer: `/${field}`, line }];
const nid = (path) => `${P}:${path}`;

/** A small estate of the invented provider: two accounts, three groups, a network, findings, a role, cost. */
function exampleGraph({ later = false } = {}) {
  const node = (path, type, typeLabel, category, name, account, group, extra = {}) => ({
    id: nid(path), provider: P, nativeId: path, type, typeLabel, category, name, status: 'resolved',
    scope: { account, group, region: 'north-1' }, details: { tags: { team: 'orders' } }, evidence: ev('id', 3), ...extra,
  });
  const nodes = [
    node('/acct-100/orders/instance/web-1', 'examplecloud.compute/instance', 'Instance', 'compute', 'web-1', 'acct-100', 'orders', { details: { size: 'm2', tags: { team: 'orders' } } }),
    node('/acct-100/orders/network/net-1', 'examplecloud.net/network', 'Network', 'network', 'net-1', 'acct-100', 'orders', { role: 'network', details: { addressSpace: '10.0.0.0/16' } }),
    node('/acct-100/orders/network/net-1/segment/front', 'examplecloud.net/segment', 'Segment', 'network', 'front', 'acct-100', 'orders', { role: 'subnet', details: { addressPrefix: '10.0.1.0/24' } }),
    node('/acct-100/orders/address/ip-1', 'examplecloud.net/address', 'Public address', 'network', 'ip-1', 'acct-100', 'orders', { role: 'public-address' }),
    node('/acct-100/orders/gateway/gw-1', 'examplecloud.net/gateway', 'Gateway', 'network', 'gw-1', 'acct-100', 'orders', { role: 'gateway' }),
    node('/acct-200/shared/bucket/logs', 'examplecloud.storage/bucket', 'Bucket', 'storage', 'logs', 'acct-200', 'shared'),
    ...(later ? [node('/acct-200/shared/bucket/archive', 'examplecloud.storage/bucket', 'Bucket', 'storage', 'archive', 'acct-200', 'shared')] : []),
    { id: nid('/acct-300/elsewhere/queue/q-1'), provider: P, nativeId: '/acct-300/elsewhere/queue/q-1', type: 'examplecloud.msg/queue', typeLabel: 'Queue', category: 'integration', name: 'q-1', status: 'unresolved', scope: { account: 'acct-300', group: 'elsewhere', region: null }, details: {}, evidence: [] },
  ];
  const edge = (from, kind, to, extra = {}) => ({ id: `${nid(from)}|${kind}|${nid(to)}`, from: nid(from), to: nid(to), kind, derivation: 'reference', evidence: ev(`links.${kind}`, 9), ...extra });
  const edges = [
    edge('/acct-100/orders/network/net-1', 'contains', '/acct-100/orders/network/net-1/segment/front'),
    edge('/acct-100/orders/instance/web-1', 'subnet', '/acct-100/orders/network/net-1/segment/front'),
    edge('/acct-100/orders/instance/web-1', 'public-ip', '/acct-100/orders/address/ip-1'),
    edge('/acct-100/orders/gateway/gw-1', 'subnet', '/acct-100/orders/network/net-1/segment/front'),
    edge('/acct-100/orders/instance/web-1', 'writes-to', '/acct-200/shared/bucket/logs'),
    edge('/acct-100/orders/instance/web-1', 'sends-to', '/acct-300/elsewhere/queue/q-1', { derivation: 'inferred', reason: 'The name of the queue appears in a setting.' }),
  ];
  const groups = [
    { id: nid('/acct-100/orders'), kind: 'project', provider: P, name: 'orders', account: 'acct-100', members: nodes.filter((n) => n.scope.group === 'orders').map((n) => n.id), evidence: ev('group', 4) },
    { id: nid('/acct-200/shared'), kind: 'project', provider: P, name: 'shared', account: 'acct-200', members: nodes.filter((n) => n.scope.group === 'shared').map((n) => n.id), evidence: ev('group', 5) },
  ];
  const containers = [
    { id: nid('/org/east'), kind: 'management-group', provider: P, nativeId: '/org/east', name: 'East division', parent: null, evidence: ev('containers', 2) },
    { id: nid('/acct-100'), kind: 'account', provider: P, nativeId: '/acct-100', name: 'Ledger', parent: nid('/org/east'), evidence: ev('containers', 2) },
    { id: nid('/acct-200'), kind: 'account', provider: P, nativeId: '/acct-200', name: 'Commons', parent: nid('/org/east'), evidence: ev('containers', 2) },
    { id: nid('/acct-100/orders'), kind: 'group', provider: P, nativeId: '/acct-100/orders', name: 'orders', parent: nid('/acct-100'), region: 'north-1', evidence: ev('containers', 2) },
    { id: nid('/acct-200/shared'), kind: 'group', provider: P, nativeId: '/acct-200/shared', name: 'shared', parent: nid('/acct-200'), region: 'north-1', evidence: ev('containers', 2) },
    { id: nid('/acct-200/empty'), kind: 'group', provider: P, nativeId: '/acct-200/empty', name: 'empty', parent: nid('/acct-200'), region: 'north-1', evidence: ev('containers', 2) },
  ];
  const findings = [
    { id: 'cloudwatcher:1', node: nid('/acct-100/orders/instance/web-1'), target: '/acct-100/orders/instance/web-1', source: 'cloudwatcher', kind: 'recommendation', category: 'Cost', categoryKey: 'cost', severity: 'medium', certainty: 'reported', title: 'Instance is larger than its load needs', detail: 'A smaller size would do.', evidence: ev('findings[0]', 20) },
    { id: 'cloudwatcher:2', node: nid('/acct-200/shared/bucket/logs'), target: '/acct-200/shared/bucket/logs', source: 'cloudwatcher', kind: 'security', category: 'Security', categoryKey: 'security', severity: 'high', certainty: 'reported', title: 'Bucket allows public reads', detail: '', evidence: ev('findings[1]', 24) },
    { id: 'spartanatlas:public-address:web-1', node: nid('/acct-100/orders/instance/web-1'), target: '/acct-100/orders/instance/web-1', source: 'spartanatlas', kind: 'exposure', check: 'public-address', category: 'Public address', severity: 'low', certainty: 'potential', title: 'Instance has a public address', detail: 'It may be intended.', evidence: ev('links.public-ip', 9) },
    { id: 'cloudwatcher:3', node: null, target: '/acct-200/shared', source: 'cloudwatcher', kind: 'compliance', category: 'Tagging', severity: 'info', certainty: 'reported', title: 'Group has no owner tag', detail: '', evidence: ev('findings[2]', 28) },
  ];
  const permissions = [
    { id: 'role:1', principal: { id: 'p-0001', type: 'User', name: 'Ada Example' }, role: 'owner', scope: { id: nid('/acct-100'), nativeId: '/acct-100', kind: 'account' }, evidence: ev('permissions[0]', 30) },
    { id: 'role:2', principal: { id: 'p-0002', type: 'Group' }, role: 'reader', scope: { id: nid('/acct-200/shared'), nativeId: '/acct-200/shared', kind: 'group' }, evidence: ev('permissions[1]', 33) },
    ...(later ? [{ id: 'role:3', principal: { id: 'p-0003', type: 'ServicePrincipal' }, role: 'admin', scope: { id: nid('/org/east'), nativeId: '/org/east', kind: 'management-group' }, evidence: ev('permissions[2]', 36) }] : []),
  ];
  const graph = {
    format: GRAPH_FORMAT,
    sources: [{ id: 'src-1', provider: P, kind: 'fixture', path: 'examplecloud.json', retrievedAt: later ? '2026-12-05T00:00:00Z' : '2026-11-05T00:00:00Z', scope: { container: '/org/east', accounts: [{ id: 'acct-100', name: 'Ledger' }, { id: 'acct-200', name: 'Commons' }] } }],
    nodes, edges, groups, containers, findings, permissions,
    discovery: { sections: { resources: { status: 'ok', count: nodes.length }, containers: { status: 'ok', count: containers.length }, findings: { status: 'ok', count: 3 }, permissions: { status: 'ok', count: permissions.length }, cost: { status: 'ok', count: 2 } } },
    costs: {
      kind: 'actual', period: { name: 'LastMonth', from: '2026-11-01', to: '2026-11-30' },
      accounts: [{ account: 'acct-100', currency: 'EUR', total: 120.5, evidence: ev('cost.accounts[0]', 40) }, { account: 'acct-200', currency: 'EUR', total: 30, evidence: ev('cost.accounts[1]', 41) }],
      items: [
        { node: nid('/acct-100/orders/instance/web-1'), target: '/acct-100/orders/instance/web-1', account: 'acct-100', group: 'orders', service: 'Compute hours', amount: 100.5, currency: 'EUR', evidence: ev('cost.items[0]', 44) },
        { node: nid('/acct-200/shared/bucket/logs'), target: '/acct-200/shared/bucket/logs', account: 'acct-200', group: 'shared', service: 'Object storage', amount: 30, currency: 'EUR', evidence: ev('cost.items[1]', 45) },
      ],
    },
  };
  assert.deepEqual(validateGraph(graph), []);
  const inventory = {
    format: 'spartanatlas.examplecloud-inventory/v1', retrievedAt: graph.sources[0].retrievedAt,
    scope: graph.sources[0].scope, sections: graph.discovery.sections,
    resources: nodes.filter((n) => n.status === 'resolved').map((n) => ({ id: n.nativeId, name: n.name, type: n.type, region: 'north-1', account: n.scope.account, group: n.scope.group, kind: 'standard', tags: n.details.tags ?? {}, properties: { state: 'running', size: n.details.size } })),
  };
  return { graph, inventory };
}

/**
 * Another provider's words. None may appear in anything made from the fictional graph.
 * ("management-group" with a hyphen is the container kind of the graph format, so only the spoken form is checked.)
 */
const FOREIGN = [/azure/i, /subscription/i, /resource[ -]?groups?/i, /management groups?/i, /\bentra\b/i, /advisor/i, /defender/i, /microsoft/i, /-Governance\b/, /-Cost\b/, /-PrincipalNames\b/];

function assertNeutral(name, text, expected = []) {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  assert.ok(s.length > 20, `${name}: there is output to check`);
  for (const word of FOREIGN) {
    const m = word.exec(s);
    assert.equal(m, null, `${name}: "${m?.[0]}" in output made for another provider: …${m ? s.slice(Math.max(0, m.index - 120), m.index + 80) : ''}…`);
  }
  for (const want of expected) assert.match(s, want, `${name}: the neutral wording is used`);
}

/** Every text file of a zip (xlsx, docx, vsdx) as one string. */
const zipText = (buffer) => readZipSafe(buffer).filter((entry) => /\.(xml|rels)$/i.test(entry.name)).map((entry) => Buffer.from(entry.data).toString('utf8')).join('\n');

test('examplecloud: the profile of an unknown provider is the generic one', () => {
  const { graph, inventory } = exampleGraph();
  assert.equal(profileOf(graph), GENERIC_PROFILE);
  assert.equal(profileOf(inventory), GENERIC_PROFILE);
  assert.equal(scopeText(inventory, profileOf(graph)), 'organizational container east, 2 accounts');
  const rows = coverageRows(graph.discovery.sections, { cost: true, profile: profileOf(graph) });
  assertNeutral('coverage rows', rows, [/Organizational containers, accounts and groups/, /Role assignments/]);
});

test('examplecloud: summary and analysis use neutral words and keys', () => {
  const { graph } = exampleGraph();
  const summary = summarize(graph);
  assertNeutral('summarize', summary);
  assert.match(JSON.stringify(summary), /"organizationalContainers":1/, 'the count of containers is under the neutral key');
  assertNeutral('search', searchResources(graph, { text: 'web' }), [/web-1/]);
  const web = findNodes(graph, 'web-1').matches?.[0] ?? findNodes(graph, 'web-1')[0];
  assert.ok(web, 'web-1 is found');
  assertNeutral('dependencies', dependenciesOf(graph, web.id), [/front/]);
  assertNeutral('impact', blastRadius(graph, nid('/acct-100/orders/network/net-1/segment/front')));
  const cross = crossBoundaryLinks(graph);
  assert.equal(cross.crossAccount.length, 1, 'web-1 writes to a bucket in another account');
  assertNeutral('cross-boundary links', cross, [/crossAccount/, /crossGroup/]);
  assertNeutral('path', tracePath(graph, web.id, nid('/acct-200/shared/bucket/logs')));
  const missing = selectGraph(graph, { group: 'no-such-group' });
  assertNeutral('selection problems', missing.problems, [/group/i]);
  const none = selectGraph(graph, { account: 'no-such-account' });
  assertNeutral('selection problems', none.problems, [/account/i]);
});

test('examplecloud: every report is written in neutral words', () => {
  const { graph, inventory } = exampleGraph();
  const cross = crossBoundaryLinks(graph);
  const common = { graph, inventory, generator: 'SpartanAtlas test' };
  assertNeutral('summary report', summaryReport({ ...common, cross }), [/2 accounts/, /Provider services|provider service/, /Role assignments/]);
  assertNeutral('governance report', governanceReport(common), [/Reported by the provider/, /Bucket allows public reads/, /cloudwatcher/]);
  assertNeutral('audit report', auditReport({ ...common, inventoryPath: 'examplecloud.json', inventorySha256: 'ab'.repeat(32) }), [/Read-only provider inventory export/]);
  assertNeutral('cost report', costReport(common), [/By account/, /By group/, /Cost recommendations from provider services/, /EUR/]);
  assertNeutral('network report', networkPage(common), [/net-1/, /front/, /ip-1/]);
  assertNeutral('details report', detailsPage({ ...common, title: 'Example estate', subtitle: 'Everything in it' }), [/web-1/, /Provider type|examplecloud\.compute\/instance/]);
  // The same graph with nothing asked for: every "not requested" hint is neutral too.
  const bare = exampleGraph().graph;
  bare.findings = []; bare.permissions = []; delete bare.costs;
  bare.discovery = { sections: { resources: { status: 'ok', count: 7 } } };
  const bareInv = { ...inventory, sections: bare.discovery.sections };
  assertNeutral('summary report, bare', summaryReport({ graph: bare, inventory: bareInv, cross }));
  assertNeutral('governance report, bare', governanceReport({ graph: bare, inventory: bareInv }), [/not requested/]);
  assertNeutral('audit report, bare', auditReport({ graph: bare, inventory: bareInv }));
  assertNeutral('cost report, bare', costReport({ graph: bare, inventory: bareInv }), [/No cost data in this inventory/]);
});

test('examplecloud: a comparison and its change report are written in neutral words', () => {
  const before = exampleGraph();
  const after = exampleGraph({ later: true });
  // The later inventory starts from another container and reads one account less.
  after.inventory = { ...after.inventory, scope: { container: '/org/west', accounts: [{ id: 'acct-200', name: 'Commons' }] } };
  after.graph.sources[0].scope = after.inventory.scope;
  delete after.graph.discovery.sections.findings;
  const diff = compareSnapshots({ before, after });
  assert.equal(diff.provider, 'generic');
  assertNeutral('comparison', diff, [/different accounts/, /a different starting organizational container/]);
  assert.ok(diff.resources.added.some((n) => n.name === 'archive'));
  assertNeutral('change report', changeReport({ diff, generator: 'SpartanAtlas test' }), [/archive/]);
});

test('examplecloud: every export is written in neutral words and keys', () => {
  const { graph, inventory } = exampleGraph();
  const tables = buildTables(graph, inventory, { generator: 'SpartanAtlas test', title: 'Example estate' });
  assertNeutral('tables', tables, [/"name":"Groups"/, /"name":"Accounts"/, /"account"/, /"group"/]);
  assert.ok(tables.some((t) => t.name === 'Network'), 'the network table is built from node roles, not type names');
  for (const t of tables) assertNeutral(`csv ${t.name}`, `${t.name}\n${toCsv(t)}`);
  assertNeutral('xlsx', zipText(writeXlsx(tables, { title: 'Example estate', generator: 'SpartanAtlas test', date: new Date('2026-12-05T00:00:00Z') })), [/Accounts/]);
  for (const plain of [false, true]) assertNeutral(`drawio${plain ? ', plain shapes' : ''}`, toDrawio(graph, { title: 'Example estate', generator: 'SpartanAtlas test', plainShapes: plain, providerShapes: !plain }), [/web-1/, /orders/]);
  const scene = buildScene(graph, { title: 'Example estate', generator: 'SpartanAtlas test' });
  assertNeutral('diagram scene', scene, [/net-1/]);
  assert.ok(scene.pages.some((p) => JSON.stringify(p).includes('front')), 'the topology is drawn from node roles');
  assertNeutral('svg', toSvgPages(graph, { title: 'Example estate', generator: 'SpartanAtlas test' }).map((p) => p.svg ?? p).map(String).join('\n'), [/web-1/]);
  assertNeutral('vsdx', zipText(toVsdx(graph, { title: 'Example estate', generator: 'SpartanAtlas test', date: new Date('2026-12-05T00:00:00Z') })).replace(/http:\/\/schemas\.microsoft\.com\/[a-z0-9/]+/g, ''), [/web-1/]);
  assertNeutral('docx', zipText(toDocx(graph, inventory, { generator: 'SpartanAtlas test', date: new Date('2026-12-05T00:00:00Z') })).replace(/http:\/\/schemas\.microsoft\.com\/[a-z0-9/]+/g, ''), [/Inventory infrastructure documentation/, /Accounts and groups/]);
  assertNeutral('json export', toExportJson(graph, inventory, { title: 'Example estate', generator: 'SpartanAtlas test' }), [/examplecloud/]);
});

test('examplecloud: the explorer, the index and the diagram input are written in neutral words', () => {
  const { graph } = exampleGraph();
  const explorer = explorerPage({ graph, title: 'Example estate', subtitle: 'Everything in it', generator: 'SpartanAtlas test' });
  assertNeutral('explorer', explorer, [/<label for="f-account">Account<\/label>/, /<label for="f-group">Group<\/label>/, /"words":\{"account":"account"/]);
  const index = indexPage({
    title: 'Example estate', subtitle: 'Two groups', generator: 'SpartanAtlas test', totals: { resources: 6, links: 6, groups: 2 }, profile: profileOf(graph),
    groups: [{ name: 'orders', href: 'orders.html', account: 'Ledger', counts: { resources: 5, links: 4, crossGroupLinks: 1, unresolved: 1, inferred: 1, findings: 2 } }, { name: 'shared', href: 'shared.html', account: 'Commons', counts: { resources: 1, links: 1, crossGroupLinks: 1, unresolved: 0, inferred: 0, findings: 2 } }],
  });
  assertNeutral('index', index, [/across 2 accounts/, />Account</, />Group</]);
  const markers = diagramMarkers(graph);
  const ir = graphToArchify(graph, { output: 'x.html', title: 'Example estate', subtitle: 'Everything in it', iconNote: 'No icons.', markers });
  assertNeutral('diagram input', ir, [/Group orders \(membership only\)/, /Provider inventory export|Fictional sample/, /account acct-100/]);
  const profile = profileOf(graph);
  const marker = [...markers.values()].find((m) => m.reported);
  assert.ok(marker, 'a reported finding is marked');
  assertNeutral('marker sentences', markerSentences(marker, profile).join(' '), [/Reported by cloudwatcher/]);
  assertNeutral('marker legend', markerLegendCard(profile), [/a provider service/]);
  assertNeutral('marker list', markerListHtml([{ name: 'logs', typeLabel: 'Bucket', href: null, marker }], profile), [/a provider service/]);
});
