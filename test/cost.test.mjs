// Cost: the inventory's optional `cost` section through the graph, the analysis, the
// cost report, exports, search, selection and comparison.
// Only fictional data is used (examples/, test/fixtures and inventories built here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { noCostText, analyzeCosts, costState, costHistory, compareCosts, describePeriod, periodsComparable, nodeCosts, formatAmount, formatMoney, roundMoney } from '../src/analysis/cost.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { costReport } from '../src/report/cost-page.mjs';
import { summaryReport, changeReport } from '../src/report/pages.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { toCsv } from '../src/export/csv.mjs';
import { writeXlsx } from '../src/export/xlsx.mjs';
import { readZipEntries } from '../src/util/zip.mjs';
import { archifyPath } from '../src/render/archify.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join('examples', 'azure-governance', 'inventory.json');
const BASELINE = join('examples', 'azure-governance', 'baseline.json');
const TWO = join('test', 'fixtures', 'two-currency-cost-inventory.json');
const OLD = ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise'].map((n) => join('examples', n, 'inventory.json'));
const US = '11111111-1111-1111-1111-111111111111';
const EU = '22222222-2222-2222-2222-222222222222';

const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
function fromInventory(inventory, path = 'memory/inventory.json') {
  return { graph: normalizeAzureInventory(JSON.stringify(inventory, null, 2), { sourcePath: path }), inventory };
}
const load = (path) => fromInventory(readJson(path), path);
const text = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const sectionOf = (html, heading) => {
  const at = html.search(new RegExp(`<h2[^>]*>${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(at >= 0, `the report has a "${heading}" section`);
  return html.slice(at, html.indexOf('</section>', at));
};
const node = (graph, name) => { const hits = graph.nodes.filter((n) => n.name === name); assert.equal(hits.length, 1, name); return hits[0]; };
const report = (side, opts = {}) => costReport({ ...side, generator: 'test', ...opts });
function cli(args, { cwd = ROOT } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}
function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sa-money-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** Every use of "confirmed" must be a denial, as in the other reports. */
function assertNeverConfirmed(html, name) {
  const plain = text(html);
  for (const m of plain.matchAll(/\bconfirmed\b/gi)) {
    assert.match(plain.slice(Math.max(0, m.index - 30), m.index), /\b(not|never|no|nor)\s+(a\s+|as\s+a\s+|as\s+)?$/i, `${name} calls something confirmed: "…${plain.slice(Math.max(0, m.index - 60), m.index + 40)}…"`);
  }
  assert.doesNotMatch(plain, /\bwill save\b|\bguaranteed\b|\bconfirmed savings\b/i, `${name} promises a saving`);
}

// ---------------------------------------------------------------- normalize and graph

test('normalize: cost rows become graph costs, matched by resource ID without case', () => {
  const { graph } = load(TWO);
  assert.deepEqual(validateGraph(graph), []);
  const c = graph.costs;
  assert.equal(c.kind, 'actual');
  assert.deepEqual(c.period, { name: 'LastMonth', from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(c.accounts.map((a) => [a.account, a.currency, a.total]), [[US, 'USD', 335.5], [EU, 'EUR', 120.25]]);
  assert.equal(c.items.length, 7);
  const of = (name) => c.items.filter((x) => x.node === node(graph, name).id);
  // Lower-case and upper-case IDs both find the resource.
  assert.deepEqual(of('vm-contoso-us').map((x) => [x.service, x.amount, x.currency, x.via]), [['Virtual Machines', 100, 'USD', 'exact'], ['Bandwidth', 5.5, 'USD', 'exact']]);
  assert.deepEqual(of('stcontosous').map((x) => [x.amount, x.via]), [[20, 'exact']]);
  assert.match(of('stcontosous')[0].target, /^\/SUBSCRIPTIONS\//, 'the ID is kept as the billing data wrote it');
  // A database that is not in the inventory is counted with its server.
  assert.deepEqual(of('sql-contoso-us').map((x) => [x.service, x.amount, x.via]), [['SQL Database', 200, 'parent']]);
  assert.match(of('sql-contoso-us')[0].target, /\/databases\/orders$/);
  // A resource that is not in the inventory is kept, with no node.
  const gone = c.items.filter((x) => x.node === null);
  assert.deepEqual(gone.map((x) => [x.target.split('/').pop(), x.amount, x.currency, x.account, x.group]), [['vm-contoso-gone', 10, 'USD', US, 'rg-contoso-us']]);
  assert.equal('via' in gone[0], false);
  // A row without a currency takes its subscription's.
  assert.deepEqual(of('disk-contoso-eu-old').map((x) => [x.amount, x.currency]), [[30.25, 'EUR']]);
  // Evidence points at the cost field in the inventory file.
  for (const x of c.items) {
    assert.match(x.evidence[0].field, /^cost\.resources\[\d+\]\.cost$/);
    assert.ok(Number.isInteger(x.evidence[0].line) && x.evidence[0].line > 0);
  }
  assert.equal(c.accounts[0].evidence[0].field, 'cost.subscriptions[0].total');
  assert.deepEqual(graph.discovery.sections.cost, { status: 'ok', count: 7 });
});

test('normalize: unusable rows are left out, amounts given as text are read, and nothing is invented', () => {
  const inv = readJson(TWO);
  inv.cost.kind = 'Amortized';
  inv.cost.resources = [
    { id: inv.resources[0].id, subscriptionId: US, service: 'Virtual Machines', cost: '12.50', currency: 'usd' },
    { id: inv.resources[0].id, subscriptionId: US, service: 'Broken', cost: 'n/a', currency: 'USD' },
    { id: inv.resources[0].id, subscriptionId: US, service: 'Missing' },
    { id: '', subscriptionId: US, service: 'No resource', cost: 3, currency: 'USD' },
    { id: 'not-a-resource-id', service: 'Odd', cost: 1, currency: 'USD' },
    { id: inv.resources[0].id, service: 'Credit', cost: -2.5, currency: 'USD' },
    null,
  ];
  inv.cost.subscriptions = [{ subscriptionId: US, currency: 'USD', total: 'x' }, { subscriptionId: '00000000-0000-0000-0000-000000000000', total: 4 }];
  const { graph } = fromInventory(inv);
  assert.deepEqual(validateGraph(graph), []);
  assert.equal(graph.costs.kind, 'amortized');
  assert.deepEqual(graph.costs.items.map((x) => [x.service, x.amount, x.currency, x.node !== null]), [['Virtual Machines', 12.5, 'USD', true], ['Odd', 1, 'USD', false], ['Credit', -2.5, 'USD', true]]);
  // No currency anywhere: the code for "no currency", never a guess.
  assert.deepEqual(graph.costs.accounts.map((a) => [a.currency, a.total]), [['XXX', 4]]);
  assert.equal(formatMoney(4, 'XXX'), '4.00 (currency not stated)');
});

test('normalize: a secret in a service name is not carried into the graph', () => {
  const inv = readJson(TWO);
  inv.cost.resources[0].service = 'Endpoint=sb://contoso.example;SharedAccessKey=abcdefghijklmnopqrstuvwxyz0123456789ABCD=';
  const { graph } = fromInventory(inv);
  assert.doesNotMatch(JSON.stringify(graph.costs), /abcdefghijklmnopqrstuvwxyz0123456789ABCD/);
});

test('graph: a costs section is checked like the rest', () => {
  const { graph } = load(TWO);
  const bad = (change) => { const g = clone(graph); change(g.costs); return validateGraph(g).join('\n'); };
  assert.match(bad((c) => { c.items[0].node = 'azure:/nope'; }), /costs\.items\[0\]\.node: unknown node/);
  assert.match(bad((c) => { c.items[0].amount = Number.NaN; }), /costs\.items\[0\]\.amount: must be a finite number/);
  assert.match(bad((c) => { c.items[0].amount = '12'; }), /costs\.items\[0\]\.amount: must be a finite number/);
  assert.match(bad((c) => { delete c.items[0].currency; }), /costs\.items\[0\]\.currency: is required/);
  assert.match(bad((c) => { c.items[0].evidence = []; }), /costs\.items\[0\]\.evidence: needs at least one evidence entry/);
  assert.match(bad((c) => { delete c.items[0].target; }), /costs\.items\[0\]\.target: is required/);
  assert.match(bad((c) => { c.kind = 'forecast'; }), /costs\.kind: must be one of actual, amortized/);
  assert.match(bad((c) => { c.accounts[0].total = null; }), /costs\.accounts\[0\]\.total: must be a finite number/);
  assert.match(bad((c) => { c.history = [{ account: US, from: 'October', to: '2026-10-31', currency: 'USD', total: 1 }]; }), /costs\.history\[0\]\.from: must be a date/);
  assert.match(bad((c) => { c.items = 'none'; }), /costs\.items: must be an array/);
  const g = clone(graph); g.costs = [];
  assert.match(validateGraph(g).join('\n'), /costs: must be an object/);
  const schema = readJson(join('schemas', 'spartanatlas-graph.schema.json'));
  assert.deepEqual(schema.properties.costs.properties.kind.enum, ['actual', 'amortized']);
  assert.equal(schema.required.includes('costs'), false, 'costs is optional');
});

test('older inventories: no cost section, and nothing about them changes', () => {
  for (const path of [...OLD, join('test', 'fixtures', 'two-groups-inventory.json')]) {
    const side = load(path);
    assert.equal('costs' in side.graph, false, `${path}: no costs key`);
    assert.deepEqual(costState(side.graph), { status: 'not-requested', available: false, partial: false, message: null, text: 'Cost was not requested in this discovery run.' });
    assert.equal(nodeCosts(side.graph).size, 0);
    const tables = buildTables(side.graph, side.inventory, {});
    assert.equal(tables.some((t) => /^Cost/.test(t.name)), false, `${path}: no cost sheet`);
    assert.equal(tables[1].columns.some((c) => /cost/i.test(c.key)), false, `${path}: no cost column on Resources`);
    assert.equal(tables[0].rows.some((r) => /cost/i.test(r.item)), false, `${path}: no cost line in the summary sheet`);
    assert.doesNotMatch(text(summaryReport({ ...side, generator: 'test' })), /\bcost\b/i, `${path}: the summary does not mention cost`);
    assert.doesNotMatch(text(detailsPage({ ...side, title: 'T', subtitle: 'S', generator: 'test' })), /Actual cost|Amortized cost/, `${path}: no cost key fact`);
    assert.equal(coverageRows(side.graph.discovery.sections).length, 6, `${path}: the coverage table keeps its six rows`);
    const diff = compareSnapshots({ before: side, after: side });
    assert.equal('cost' in diff, false);
    assert.equal('cost' in diff.summary, false);
    assert.deepEqual(diff.notes, []);
  }
});

// ---------------------------------------------------------------- analysis

test('analysis: the governance sample in numbers', () => {
  const { graph } = load(GOV);
  const c = analyzeCosts(graph, { tag: 'OWNER' });
  assert.equal(c.available, true);
  assert.equal(c.kindText, 'Actual cost');
  assert.deepEqual([c.period.text, c.period.days, c.period.wholeMonth], ['2026-11-01 to 2026-11-30', 30, true]);
  assert.deepEqual(c.currencies, ['USD']);
  assert.deepEqual(c.totals, [{ currency: 'USD', amount: 2235.02, itemized: 2223.02, matched: 2186.53, unmatched: 36.49, notItemized: 12, accounts: 2, resources: 24 }]);
  assert.deepEqual(c.byAccount.map((a) => [a.name, a.amount, a.reported, a.itemized, a.notItemized]), [
    ['Atlas Outfitters Shared Services', 1277.8, 1277.8, 1277.8, 0], ['Atlas Outfitters Production', 957.22, 957.22, 945.22, 12],
  ]);
  assert.deepEqual(c.byGroup.map((g) => [g.group, g.amount, g.unmatchedAmount]), [
    ['rg-hub-network', 1065.05, 0], ['rg-prod-data', 477.05, 0], ['rg-prod-web', 316.43, 0], ['rg-hub-monitor', 212.75, 0], ['rg-prod-app', 141.79, 36.49], ['rg-prod-network', 9.95, 0],
  ]);
  assert.deepEqual(c.byService.slice(0, 3).map((s) => [s.service, s.amount, s.resources]), [['Azure Firewall', 914.2, 1], ['SQL Database', 371.2, 1], ['Virtual Machines', 327.47, 4]]);
  assert.deepEqual(c.byCategory.map((x) => [x.category, x.amount, Boolean(x.unmatched)]).slice(-1), [[null, 36.49, true]]);
  assert.deepEqual(c.byRegion.map((x) => [x.region, x.amount]), [['westus3', 2186.03], [null, 36.49], ['global', 0.5]]);
  assert.deepEqual(c.byType.slice(0, 2).map((x) => [x.label, x.amount, x.resources]), [['Azure Firewall', 914.2, 1], ['Azure SQL database', 371.2, 1]]);
  // Every breakdown adds up to the itemized total: nothing is dropped and nothing counted twice.
  for (const list of [c.byGroup, c.byService, c.byCategory, c.byRegion, c.byType, c.byTag.rows]) assert.equal(roundMoney(list.reduce((sum, r) => sum + r.amount, 0)), 2223.02);
  assert.deepEqual(c.topResources.slice(0, 2).map((r) => [r.name, r.amount, r.share, r.group, r.accountName, r.services]), [
    ['afw-hub', 914.2, 40.9, 'rg-hub-network', 'Atlas Outfitters Shared Services', ['Azure Firewall']], ['orders', 371.2, 16.6, 'rg-prod-data', 'Atlas Outfitters Production', ['SQL Database']],
  ]);
  assert.equal(c.topResources.length, 15);
  assert.equal(analyzeCosts(graph, { top: 3 }).topResources.length, 3);
  assert.deepEqual(node(graph, 'vm-web-01') && c.topResources.find((r) => r.name === 'vm-web-01').services, ['Virtual Machines', 'Bandwidth']);
  // By tag: the name is matched without case; what is not in the inventory is its own row, never "untagged".
  assert.equal(c.byTag.name, 'OWNER');
  assert.deepEqual(c.byTag.rows.map((r) => [r.value, r.amount, Boolean(r.untagged), Boolean(r.unmatched)]), [
    ['platform-team', 1287.75, false, false], ['data-team', 477.05, false, false], ['web-team', 247.31, false, false], ['app-team', 105.3, false, false], ['web-platform-team', 69.12, false, false], [null, 36.49, false, true],
  ]);
  assert.equal(analyzeCosts(graph).byTag, null);
  const untagged = analyzeCosts(graph, { tag: 'no-such-tag' }).byTag.rows;
  assert.deepEqual(untagged.map((r) => [r.amount, Boolean(r.untagged), Boolean(r.unmatched)]), [[2186.53, true, false], [36.49, false, true]]);
  // Cost that matches no resource in the inventory.
  assert.deepEqual(c.unmatched.rows.map((r) => [r.name, r.amount, r.group, r.accountName, r.services]), [
    ['vm-legacy-01', 27.95, 'rg-prod-app', 'Atlas Outfitters Production', ['Virtual Machines']], ['disk-vm-legacy-01-os', 8.54, 'rg-prod-app', 'Atlas Outfitters Production', ['Storage']],
  ]);
  assert.deepEqual(c.unmatched.totals, [{ currency: 'USD', amount: 36.49, resources: 2, share: 1.6 }]);
  // Resources that look unused: a ceiling for a potential saving.
  assert.deepEqual(c.unused.rows.map((r) => [r.name, r.amount, r.findings]), [['disk-old-data', 38.02, ['Managed disk looks unattached']], ['pip-unused', 3.6, ['Public IP address looks unattached']]]);
  assert.deepEqual(c.unused.totals, [{ currency: 'USD', amount: 41.62, resources: 2, share: 1.9 }]);
  assert.equal(c.unused.withoutCost, 2, 'the unattached interface and security group have no amount of their own');
  assert.deepEqual(c.exposure.rows.map((r) => [r.name, r.amount]), [['vm-web-01', 144.42], ['stprodatlasdata', 90.52]]);
  // Advisor's cost recommendations, with what the resource cost.
  assert.deepEqual(c.recommendations.map((r) => [r.severity, r.title, r.name, r.cost]), [
    ['medium', 'Right-size or shut down underutilized virtual machines', 'vm-web-01', [{ currency: 'USD', amount: 144.42 }]],
    ['low', 'Unattached disks are still billed', 'disk-old-data', [{ currency: 'USD', amount: 38.02 }]],
  ]);
});

test('analysis: month by month, and the latest complete month against the one before', () => {
  const { graph } = load(GOV);
  const [usd, ...rest] = costHistory(graph);
  assert.deepEqual(rest, []);
  assert.deepEqual(usd.months.map((m) => [m.label, m.total, m.complete, m.accounts]), [
    ['2026-06', 2005.25, true, 2], ['2026-07', 2083.65, true, 2], ['2026-08', 2116.74, true, 2], ['2026-09', 2072.2, true, 2], ['2026-10', 2121.26, true, 2], ['2026-11', 2235.02, true, 2],
  ]);
  assert.deepEqual([usd.comparison.previous.label, usd.comparison.latest.label, usd.comparison.change, usd.comparison.percent], ['2026-10', '2026-11', 113.76, 5.4]);
  // The baseline's own October total is the inventory's October in history.
  assert.equal(analyzeCosts(load(BASELINE).graph).totals[0].amount, 2121.26);

  const inv = readJson(GOV);
  // The current month is not over: it is shown, and not compared.
  inv.cost.history.push({ from: '2026-12-01', to: '2026-12-31', subscriptionId: US, currency: 'USD', total: 99 }, { from: '2026-12-01', to: '2026-12-31', subscriptionId: EU, currency: 'USD', total: 1 });
  let h = costHistory(fromInventory(inv).graph)[0];
  assert.deepEqual(h.months.at(-1), { from: '2026-12-01', to: '2026-12-31', label: '2026-12', days: 31, total: 100, accounts: 2, wholeMonth: true, complete: false, allAccounts: true });
  assert.equal(h.comparison.latest.label, '2026-11', 'a month that has not ended is never the "latest month"');
  // A month read for one subscription only is not compared with a month read for both.
  inv.cost.history = inv.cost.history.filter((x) => !(x.from === '2026-11-01' && x.subscriptionId === EU) && x.from !== '2026-12-01');
  h = costHistory(fromInventory(inv).graph)[0];
  assert.equal(h.months.at(-1).allAccounts, false);
  assert.deepEqual([h.comparison.previous.label, h.comparison.latest.label], ['2026-09', '2026-10']);
  // Months that do not follow each other are not compared.
  inv.cost.history = inv.cost.history.filter((x) => ['2026-06-01', '2026-10-01'].includes(x.from));
  h = costHistory(fromInventory(inv).graph)[0];
  assert.equal(h.comparison, null);
  assert.match(h.reason, /2026-06 and 2026-10, do not follow each other/);
  // Part of a month is not a month.
  inv.cost.history = [{ from: '2026-10-01', to: '2026-10-31', subscriptionId: US, currency: 'USD', total: 5 }, { from: '2026-11-01', to: '2026-11-12', subscriptionId: US, currency: 'USD', total: 2 }];
  h = costHistory(fromInventory(inv).graph)[0];
  assert.deepEqual(h.months.map((m) => [m.label, m.wholeMonth, m.complete]), [['2026-10', true, true], ['2026-11-01 to 2026-11-12', false, false]]);
  assert.equal(h.comparison, null);
  assert.match(h.reason, /fewer than two complete months/);
  const html = report(fromInventory(inv));
  assert.match(text(sectionOf(html, 'Month by month')), /2026-11-01 to 2026-11-12 2\.00 not compared 1 not a whole calendar month/);
  assert.match(text(sectionOf(html, 'Month by month')), /Not compared: fewer than two complete months were read for every account\./);
  // No history section in the inventory: the report says it was not read.
  delete inv.cost.history;
  assert.match(text(sectionOf(report(fromInventory(inv)), 'Month by month')), /Earlier months were not read for this inventory, so no trend is shown\. That does not mean the cost was flat\./);
  assert.equal('history' in fromInventory(inv).graph.costs, false);
});

test('two currencies are never added together', () => {
  const side = load(TWO);
  const c = analyzeCosts(side.graph, { tag: 'costcenter' });
  assert.deepEqual(c.currencies, ['EUR', 'USD']);
  assert.deepEqual(c.totals.map((t) => [t.currency, t.amount, t.matched, t.unmatched, t.resources]), [['EUR', 120.25, 120.25, 0, 2], ['USD', 335.5, 325.5, 10, 3]]);
  for (const list of [c.byAccount, c.byGroup, c.byService, c.byCategory, c.byRegion, c.byType, c.byTag.rows, c.topResources]) {
    for (const cur of ['EUR', 'USD']) assert.equal(roundMoney(list.filter((r) => r.currency === cur).reduce((sum, r) => sum + r.amount, 0)), cur === 'EUR' ? 120.25 : list === c.topResources ? 325.5 : 335.5);
    assert.deepEqual([...new Set(list.map((r) => r.currency))], ['EUR', 'USD'], 'rows are grouped by currency');
  }
  // The same service in two currencies stays two rows.
  assert.deepEqual(c.byService.filter((s) => s.service === 'Virtual Machines').map((s) => [s.currency, s.amount]), [['EUR', 90], ['USD', 110]]);
  // Shares are of the same currency's total.
  assert.deepEqual(c.topResources.map((r) => [r.name, r.currency, r.share]), [['vm-contoso-eu', 'EUR', 74.8], ['disk-contoso-eu-old', 'EUR', 25.2], ['sql-contoso-us', 'USD', 59.6], ['vm-contoso-us', 'USD', 31.4], ['stcontosous', 'USD', 6]]);
  // Tag names compare without case: CostCenter, costcenter and costCenter are one tag.
  assert.deepEqual(c.byTag.rows.map((r) => [r.currency, r.value, r.amount, Boolean(r.untagged), Boolean(r.unmatched)]), [
    ['EUR', 'CC-100', 90, false, false], ['EUR', null, 30.25, true, false],
    ['USD', 'CC-200', 200, false, false], ['USD', 'CC-100', 105.5, false, false], ['USD', null, 20, true, false], ['USD', null, 10, false, true],
  ]);
  assert.deepEqual(c.unused.totals, [{ currency: 'EUR', amount: 30.25, resources: 1, share: 25.2 }]);

  // No output anywhere carries the sum of the two currencies (455.75) or of any cross-currency pair.
  const forbidden = /455\.75|445\.75|\b455\b/;
  const html = report(side, { tag: 'costcenter' });
  assert.doesNotMatch(text(html), forbidden);
  assert.match(text(html), /2 currencies\. Amounts in different currencies are never added together\./);
  assert.match(html, /<span class="stat-value">120\.25<\/span><span class="stat-label">Total \(EUR\)<\/span>/);
  assert.match(html, /<span class="stat-value">335\.50<\/span><span class="stat-label">Total \(USD\)<\/span>/);
  assert.doesNotMatch(html, /Potential saving, up to \(/, 'with two currencies the cover shows no single saving');
  assert.match(text(sectionOf(html, 'Potential savings')), /Potential saving: up to EUR 30\.25 for a period like this one\./);
  const tables = buildTables(side.graph, side.inventory, {});
  for (const t of tables) assert.doesNotMatch(toCsv(t), forbidden, t.name);
  assert.doesNotMatch(text(summaryReport({ ...side, generator: 'test' })), forbidden);
  assert.match(text(summaryReport({ ...side, generator: 'test' })), /Cost: EUR 120\.25 and USD 335\.50 actual cost for 2026-11-01 to 2026-11-30\./);
  const totals = tables.find((t) => t.name === 'Cost totals').rows;
  assert.deepEqual(totals.map((r) => [r.scope, r.currency, r.total]), [['Everything in this export', 'EUR', 120.25], ['Everything in this export', 'USD', 335.5], ['Contoso Europe (fictional)', 'EUR', 120.25], ['Contoso US (fictional)', 'USD', 335.5]]);

  // One subscription billed in two currencies: one row per currency, never one sum.
  const inv = readJson(TWO);
  inv.cost.subscriptions = [{ subscriptionId: US, currency: 'USD', total: 100 }, { subscriptionId: US, currency: 'EUR', total: 7 }];
  inv.cost.resources = [{ id: inv.resources[0].id, subscriptionId: US, service: 'Virtual Machines', cost: 100, currency: 'USD' }, { id: inv.resources[0].id, subscriptionId: US, service: 'Marketplace', cost: 7, currency: 'EUR' }];
  const mixed = fromInventory(inv);
  assert.deepEqual(analyzeCosts(mixed.graph).byAccount.map((a) => [a.currency, a.amount]), [['EUR', 7], ['USD', 100]]);
  assert.deepEqual(nodeCosts(mixed.graph).get(node(mixed.graph, 'vm-contoso-us').id).map((r) => [r.currency, r.amount]), [['USD', 100], ['EUR', 7]]);
  const res = buildTables(mixed.graph, mixed.inventory, {})[1].rows.find((r) => r.name === 'vm-contoso-us');
  assert.deepEqual([res.cost, res.costCurrency], ['', 'several (USD, EUR): see the Cost sheet']);
  assert.match(text(detailsPage({ ...mixed, title: 'T', subtitle: 'S', generator: 'test' })), /Actual cost USD 100\.00 \+ EUR 7\.00 · 2026-11-01 to 2026-11-30/);
  assert.doesNotMatch(JSON.stringify(analyzeCosts(mixed.graph)), /\b107\b/);
});

test('amounts are formatted the same everywhere', () => {
  assert.equal(formatAmount(0), '0.00');
  assert.equal(formatAmount(1234567.891), '1,234,567.89');
  assert.equal(formatAmount(-1234.5), '-1,234.50');
  assert.equal(formatAmount(0.004), '<0.01', 'a small charge is not shown as free');
  assert.equal(formatAmount(-0.001), '>-0.01');
  assert.equal(formatAmount(Number.NaN), '');
  assert.equal(formatMoney(12.3, 'USD'), 'USD 12.30');
  assert.equal(roundMoney(0.1 + 0.2), 0.3);
  assert.equal(Object.is(roundMoney(-0.001), 0), true);
  assert.deepEqual(describePeriod({ from: '2028-02-01', to: '2028-02-29' }), { name: null, from: '2028-02-01', to: '2028-02-29', days: 29, wholeMonth: true, text: '2028-02-01 to 2028-02-29' });
  assert.deepEqual([describePeriod({ from: '2026-12-01', to: '2026-12-05' }).wholeMonth, describePeriod(null).days, describePeriod(null).text], [false, null, 'period not recorded']);
  assert.equal(describePeriod({ from: '2026-12-05', to: '2026-12-01' }).days, null, 'a period that ends before it starts has no length');
});

// ---------------------------------------------------------------- selection

test('selection: only the cost of the selected resources is kept', () => {
  const { graph } = load(GOV);
  const pick = (selection) => { const r = selectGraph(graph, selection); assert.deepEqual(r.problems, []); assert.deepEqual(validateGraph(r.graph), []); return r.graph; };

  // One resource group: its resources' amounts, no subscription total, no unmatched cost.
  const web = pick({ group: 'rg-prod-web' });
  assert.ok(web.selection.context > 0, 'the selection brings linked resources along for context');
  const selected = new Set(web.groups.flatMap((g) => g.members));
  assert.ok(web.costs.items.length > 0 && web.costs.items.every((x) => selected.has(x.node)), 'no amount of a context resource');
  assert.deepEqual([web.costs.accounts, web.costs.history, web.costs.narrowed], [[], [], true]);
  const c = analyzeCosts(web);
  assert.equal(c.narrowed, true);
  assert.deepEqual(c.totals, [{ currency: 'USD', amount: 316.43, itemized: 316.43, matched: 316.43, unmatched: 0, notItemized: 0, accounts: 1, resources: 8 }]);
  assert.deepEqual(c.byAccount.map((a) => [a.name, a.amount, a.reported]), [['Atlas Outfitters Production', 316.43, null]]);
  assert.deepEqual(c.byGroup.map((g) => [g.group, g.amount]), [['rg-prod-web', 316.43]]);
  assert.deepEqual(c.unused.totals.map((t) => t.amount), [38.02]);
  assert.deepEqual(c.history, []);
  const html = report({ graph: web, inventory: readJson(GOV) });
  assert.match(text(html), /Part of the inventory\. The amounts below are those of the selected resources only\./);
  assert.match(text(sectionOf(html, 'Month by month')), /Earlier months are totals per subscription, so they are not shown for a selection/);
  assert.doesNotMatch(text(html), /2,235\.02|957\.22|afw-hub|vm-legacy-01/);

  // A whole subscription: its own total, its unmatched cost and its history stay.
  const prod = pick({ account: 'Atlas Outfitters Production' });
  assert.deepEqual(prod.costs.accounts.map((a) => [a.account, a.total]), [[US, 957.22]]);
  assert.equal(prod.costs.items.filter((x) => x.node === null).length, 2);
  assert.equal(prod.costs.history.length, 6);
  assert.deepEqual(analyzeCosts(prod).totals.map((t) => [t.amount, t.unmatched, t.notItemized]), [[957.22, 36.49, 12]]);
  assert.doesNotMatch(text(report({ graph: prod, inventory: readJson(GOV) })), /afw-hub|1,277\.80|2,235\.02/);

  // One resource, and a tag.
  assert.deepEqual(analyzeCosts(pick({ resource: 'vm-web-01' })).totals.map((t) => [t.amount, t.resources]), [[144.42, 1]]);
  assert.deepEqual(analyzeCosts(pick({ tags: { owner: 'data-team' } })).totals.map((t) => t.amount), [477.05]);
  // Both subscriptions selected one after the other hold every amount exactly once.
  const shared = pick({ account: 'Atlas Outfitters Shared Services' });
  assert.equal(roundMoney(analyzeCosts(prod).totals[0].amount + analyzeCosts(shared).totals[0].amount), analyzeCosts(graph).totals[0].amount);

  // One graph per resource group: each has its own resources' cost only, and together they hold every matched amount once.
  const parts = splitByGroup(graph);
  for (const p of parts) {
    assert.deepEqual(validateGraph(p.graph), []);
    const members = new Set(p.group.members);
    assert.ok(p.graph.costs.items.every((x) => members.has(x.node)));
    assert.deepEqual([p.graph.costs.accounts, p.graph.costs.narrowed], [[], true]);
  }
  assert.equal(roundMoney(parts.reduce((sum, p) => sum + p.graph.costs.items.reduce((s, x) => s + x.amount, 0), 0)), 2186.53);
  // Exports of a selection carry the selection's cost.
  const tables = buildTables(web, readJson(GOV), {});
  assert.deepEqual(tables.find((t) => t.name === 'Cost totals').rows.map((r) => [r.scope, r.total, r.basis]), [['Selected resources', 316.43, 'Sum of the rows below in this currency'], ['Atlas Outfitters Production', 316.43, 'Sum of the amounts per resource']]);
  assert.equal(tables.some((t) => t.name === 'Cost history'), false);
});

// ---------------------------------------------------------------- not read is never zero

test('cost that was not requested, denied or unavailable is never shown as an amount', () => {
  const cases = [
    ['not-requested', undefined, /Cost was not requested in this discovery run\./, /Run discovery again with -Cost to include it\./],
    ['not-requested', { status: 'not-requested' }, /Cost was not requested in this discovery run\./, /Run discovery again with -Cost/],
    ['denied', { status: 'denied', message: 'The account is not allowed to read cost for subscription 11111111.' }, /Cost was not read: access was denied\. The account is not allowed to read cost/, /Cost Management Reader/],
    ['unavailable', { status: 'unavailable', message: 'This offer type has no cost data.' }, /Cost is not available for this scope or this kind of account\. This offer type has no cost data\./, /do not expose cost/],
    ['error', { status: 'error', message: 'The request timed out.' }, /Cost was not read: the request failed\. The request timed out\./, /Run discovery again\./],
  ];
  for (const [status, sectionValue, says, hint] of cases) {
    const inv = readJson(GOV);
    delete inv.cost;
    if (sectionValue) inv.sections.cost = sectionValue; else delete inv.sections.cost;
    const side = fromInventory(inv);
    assert.equal('costs' in side.graph, false);
    const state = costState(side.graph);
    assert.deepEqual([state.status, state.available, state.partial], [status, false, false]);
    assert.deepEqual(Object.keys(analyzeCosts(side.graph)).sort(), ['available', 'kind', 'kindText', 'period', 'state']);
    const html = report(side);
    const plain = text(html);
    assert.match(plain, says, status);
    assert.match(plain, hint, status);
    assert.match(plain, /This report shows no amounts, because none were read\. That does not mean the resources in scope cost nothing\./);
    assert.match(html, /<span class="stat-value">Not read<\/span><span class="stat-label">Cost data<\/span>/);
    assert.doesNotMatch(plain, /\b0\.00\b|USD|Total \(|Potential saving|\bis free\b/i, `${status}: no amount, no currency and no saving`);
    assert.doesNotMatch(html, /class="bars/);
    assert.match(text(sectionOf(html, 'What was read')), status === 'not-requested' ? /Cost for the period Not requested Run discovery with -Cost to include it\./ : status === 'denied' ? /Cost for the period Not read: access denied/ : status === 'unavailable' ? /Cost for the period Not available/ : /Cost for the period Not read: error/);
    // Elsewhere cost is simply not mentioned as an amount.
    assert.doesNotMatch(text(summaryReport({ ...side, generator: 'test' })), /Cost: /);
    const tables = buildTables(side.graph, side.inventory, {});
    assert.equal(tables.some((t) => /^Cost/.test(t.name)), false);
    assert.equal(tables[1].columns.some((c) => c.key === 'cost'), false);
    assert.equal(tables[0].rows.some((r) => /Actual cost|Potential saving/.test(r.item)), false);
    if (sectionValue && status !== 'not-requested') assert.match(tables[0].rows.find((r) => r.item === 'Discovery: Cost for the period').value, /^Not (read|available)/);
    // And it is not compared with an inventory that has it.
    const diff = compareSnapshots({ before: side, after: load(GOV) });
    assert.deepEqual([diff.cost.compared, diff.cost.changes, diff.cost.totals, diff.summary.cost], [false, [], null, { compared: false, changed: 0 }]);
    assert.ok(diff.notes.includes('Only the later inventory includes cost, so cost is not compared. It was not read in the other inventory; that does not mean nothing was spent.'));
    assert.doesNotMatch(changeReport({ diff, generator: 'test' }), /Cost change per resource/);
  }
});

test('cost read for only some subscriptions is shown as partly read', () => {
  const inv = readJson(TWO);
  inv.cost.subscriptions = inv.cost.subscriptions.filter((s) => s.subscriptionId === US);
  inv.cost.resources = inv.cost.resources.filter((r) => r.subscriptionId === US);
  inv.sections.cost = { status: 'denied', count: 5, message: 'Cost could not be read for 1 of 2 subscriptions.' };
  const side = fromInventory(inv);
  assert.deepEqual(costState(side.graph), { status: 'denied', available: true, partial: true, message: 'Cost could not be read for 1 of 2 subscriptions.', text: 'Cost was only partly read. Cost could not be read for 1 of 2 subscriptions.' });
  const html = report(side);
  assert.match(text(html), /Cost was only partly read\. Cost could not be read for 1 of 2 subscriptions\. The amounts below are what was read and may be incomplete\./);
  assert.match(text(html), /Total \(USD\)/);
  assert.doesNotMatch(text(html), /Contoso Europe[^.]*\b0\.00\b/, 'the subscription that was not read has no zero row');
  assert.doesNotMatch(text(sectionOf(html, 'By subscription')), /Contoso Europe/);

  // Read, and the provider returned nothing: that is a real "no cost", and it says so in words.
  const empty = readJson(TWO);
  empty.cost.subscriptions = []; empty.cost.resources = [];
  empty.sections.cost = { status: 'empty', count: 0 };
  const e = fromInventory(empty);
  assert.deepEqual([costState(e.graph).available, analyzeCosts(e.graph).totals], [true, []]);
  assert.match(text(report(e)), /The provider reported no cost for the period\./);
  assert.match(report(e), /<span class="stat-value">None<\/span><span class="stat-label">Cost reported<\/span>/);
  assert.match(text(summaryReport({ ...e, generator: 'test' })), /Cost: the billing data reported no cost for 2026-11-01 to 2026-11-30\./);
});

test('a total for one resource group is labelled as that group\'s, and what has no resource is shown, not hidden', () => {
  const inv = readJson(TWO);
  // Discovery of one resource group: the total is the group's; a purchase without a resource makes it larger than the rows.
  inv.cost.subscriptions = [{ subscriptionId: US, currency: 'USD', total: 400, scope: 'resourceGroup', resourceGroup: 'rg-contoso-us' }, { subscriptionId: EU, currency: 'EUR', total: 120.25, scope: 'subscription' }];
  inv.cost.resources.find((r) => r.service === 'Bandwidth').service = null;
  const side = fromInventory(inv);
  assert.deepEqual(validateGraph(side.graph), []);
  assert.deepEqual(side.graph.costs.accounts.map((a) => [a.account, a.scope, a.group]), [[US, 'group', 'rg-contoso-us'], [EU, undefined, undefined]]);
  const c = analyzeCosts(side.graph);
  assert.deepEqual(c.byAccount.map((a) => [a.currency, a.groups, a.amount, a.itemized, a.notItemized]), [['EUR', null, 120.25, 120.25, 0], ['USD', ['rg-contoso-us'], 400, 335.5, 64.5]]);
  assert.deepEqual(c.totals.map((t) => [t.currency, t.amount, t.notItemized]), [['EUR', 120.25, 0], ['USD', 400, 64.5]]);
  const html = report(side);
  const subs = text(sectionOf(html, 'By subscription'));
  assert.match(subs, /Resource group rg-contoso-us in Contoso US \(fictional\) 400\.00 reported by the provider for the resource group, not the whole subscription 335\.50 64\.50 3/);
  assert.match(subs, /Contoso Europe \(fictional\) 120\.25 reported by the provider for the subscription 120\.25 0\.00 2/);
  assert.match(text(html), /“Not attributed to a resource” is the difference between a reported total and the amounts listed per resource/);
  assert.match(text(sectionOf(html, 'By service and category')), /service not stated 5\.50 1/i);
  const totals = buildTables(side.graph, side.inventory, {}).find((t) => t.name === 'Cost totals');
  assert.ok(totals.columns.some((col) => col.label === 'Not attributed to a resource'));
  assert.deepEqual(totals.rows.filter((r) => r.subscriptionId === US).map((r) => [r.scope, r.total, r.basis, r.notItemized]), [['Resource group rg-contoso-us in Contoso US (fictional)', 400, 'Total reported by the billing data for the resource group, not the whole subscription', 64.5]]);
  const g = clone(side.graph); g.costs.accounts[0].scope = 'tenant';
  assert.match(validateGraph(g).join('\n'), /costs\.accounts\[0\]\.scope: must be account or group/);
});

test('earlier months: what discovery could not read is said, in the trend and in the coverage', () => {
  const trend = (inv) => text(sectionOf(report(fromInventory(inv)), 'Month by month'));
  const read = (inv) => text(sectionOf(report(fromInventory(inv)), 'What was read'));
  // Read in full.
  const full = readJson(GOV);
  full.sections.costHistory = { status: 'ok', count: 12 };
  assert.equal(fromInventory(full).graph.discovery.sections.costHistory.status, 'ok');
  assert.match(read(full), /Cost of earlier months Read 12 records/);
  assert.doesNotMatch(trend(full), /partly read|were not read/);
  assert.match(trend(full), /A month that is not listed, or a subscription missing from a month, has no record in the inventory: it was not read or had nothing recorded, and it is not shown as zero\./);
  // Partly read: a failure status with months present. One subscription lacks August: no zero row, no comparison across the gap.
  const partial = readJson(GOV);
  partial.cost.history = partial.cost.history.filter((h) => !(h.from === '2026-08-01' && h.subscriptionId === EU));
  partial.sections.costHistory = { status: 'denied', count: 11, message: 'Earlier months were read for 1 of 2 subscriptions in 2026-08.' };
  const t = trend(partial);
  assert.match(t, /Earlier months were only partly read: access was denied\. Earlier months were read for 1 of 2 subscriptions in 2026-08\. The months below are what was read, not necessarily all there are/);
  assert.match(t, /2026-08 826\.44 not compared 1 not read for every subscription/);
  assert.match(t, /2026-09 2,072\.20 not compared 2 complete/);
  assert.doesNotMatch(t, /\b0\.00\b/);
  // CR-13: a failure status with a count is partly read, and the coverage table says so (it used to say "Not read: access denied").
  assert.match(read(partial), /Cost of earlier months Partly read: 11 records Earlier months were read for 1 of 2 subscriptions in 2026-08\./);
  assert.doesNotMatch(read(partial), /Cost of earlier months Not read/);
  const tables = buildTables(fromInventory(partial).graph, partial, {});
  assert.equal(tables.find((x) => x.name === 'Cost history').rows.length, 11);
  // CR-13: partly read in the workbook too (it used to start with "Not read").
  assert.equal(tables[0].rows.find((r) => r.item === 'Discovery: Cost of earlier months').value, 'Partly read: 11 records. Earlier months were read for 1 of 2 subscriptions in 2026-08. What is listed is what was read; more may exist.');
  // Not read at all: no history key, and the reason is given instead of "not requested".
  const none = readJson(GOV);
  delete none.cost.history;
  none.sections.costHistory = { status: 'error', message: 'The request timed out.' };
  assert.match(trend(none), /Earlier months were not read: the request failed\. The request timed out\. No trend is shown\. That does not mean the cost was flat or zero\./);
  assert.match(read(none), /Cost of earlier months Not read: error The request timed out\./);
  // Not asked for: no coverage row, as before.
  const without = readJson(GOV);
  delete without.cost.history;
  assert.doesNotMatch(read(without), /Cost of earlier months/);
  assert.match(trend(without), /Earlier months were not read for this inventory, so no trend is shown\./);
});

test('earlier months read for one resource group are labelled as that group\'s, not the subscription\'s', () => {
  const inv = readJson(TWO);
  inv.cost.subscriptions = [{ subscriptionId: US, currency: 'USD', total: 335.5, scope: 'resourceGroup', resourceGroup: 'rg-contoso-us' }, { subscriptionId: EU, currency: 'EUR', total: 120.25 }];
  inv.cost.history = [
    { from: '2026-10-01', to: '2026-10-31', subscriptionId: US, scope: 'resourceGroup', resourceGroup: 'rg-contoso-us', currency: 'USD', total: 300 },
    { from: '2026-11-01', to: '2026-11-30', subscriptionId: US, scope: 'resourceGroup', resourceGroup: 'rg-contoso-us', currency: 'USD', total: 335.5 },
    { from: '2026-10-01', to: '2026-10-31', subscriptionId: EU, scope: 'subscription', currency: 'EUR', total: 110 },
    { from: '2026-11-01', to: '2026-11-30', subscriptionId: EU, currency: 'EUR', total: 120.25 },
  ];
  const side = fromInventory(inv);
  assert.deepEqual(validateGraph(side.graph), []);
  assert.deepEqual(side.graph.costs.history.map((h) => [h.currency, h.scope, h.group]), [['USD', 'group', 'rg-contoso-us'], ['USD', 'group', 'rg-contoso-us'], ['EUR', undefined, undefined], ['EUR', undefined, undefined]]);
  const h = costHistory(side.graph);
  assert.deepEqual(h.map((x) => [x.currency, x.groups, x.comparison.change]), [['EUR', [], 10.25], ['USD', [{ account: US, group: 'rg-contoso-us' }], 35.5]]);
  const trend = text(sectionOf(report(side), 'Month by month'));
  assert.match(trend, /Not whole subscriptions\. The months of resource group rg-contoso-us in Contoso US \(fictional\) \(USD\) are the total of that resource group only, not of the whole subscription\./);
  assert.doesNotMatch(trend, /Contoso Europe/, 'a subscription total gets no such label');
  const rows = buildTables(side.graph, side.inventory, {}).find((x) => x.name === 'Cost history').rows;
  assert.deepEqual(rows.map((r) => [r.currency, r.subscription]), [['EUR', 'Contoso Europe (fictional)'], ['EUR', 'Contoso Europe (fictional)'], ['USD', 'Resource group rg-contoso-us in Contoso US (fictional)'], ['USD', 'Resource group rg-contoso-us in Contoso US (fictional)']]);
  // The governance sample has subscription totals only: no such note.
  assert.doesNotMatch(text(sectionOf(report(load(GOV)), 'Month by month')), /Not whole/);
  const g = clone(side.graph); g.costs.history[0].scope = 'tenant';
  assert.match(validateGraph(g).join('\n'), /costs\.history\[0\]\.scope: must be account or group/);
});

test('CR-14: a selection with no cost row never says the billing data reported no cost', () => {
  // One resource without a cost row, in a subscription whose total is 120.25 EUR.
  const inv = readJson(TWO);
  inv.cost.resources = inv.cost.resources.filter((r) => !/disk-contoso-eu-old$/i.test(r.id));
  const whole = fromInventory(inv);
  const picked = selectGraph(whole.graph, { resource: 'disk-contoso-eu-old' });
  assert.deepEqual(picked.problems, []);
  const side = { graph: picked.graph, inventory: inv };
  const c = analyzeCosts(side.graph);
  assert.deepEqual([c.available, c.narrowed, c.totals], [true, true, []]);
  const says = 'No cost row names the selected resources. That does not mean they cost nothing: a total read for more than the selection is not attributed to it.';
  assert.equal(noCostText(c), says);
  const summarySheet = buildTables(side.graph, side.inventory, {})[0].rows;
  assert.equal(summarySheet.find((r) => r.item === 'Actual cost for the period').value, says);
  const outputs = [report(side), summaryReport({ ...side, generator: 'test' }), toCsv(buildTables(side.graph, side.inventory, {})[0])];
  for (const out of outputs) assert.doesNotMatch(text(out), /reported no cost|\b0\.00\b|Cost reported None/i);
  assert.match(text(outputs[0]), /No cost row names the selected resources\. That does not mean they cost nothing/);
  assert.match(outputs[0], /<span class="stat-value">None<\/span><span class="stat-label">Cost rows for the selection<\/span>/);
  assert.match(text(outputs[1]), /Cost: No cost row names the selected resources for 2026-11-01 to 2026-11-30\. That does not mean they cost nothing/);
  // The whole inventory with nothing billed keeps its own sentence.
  const empty = readJson(TWO); empty.cost.subscriptions = []; empty.cost.resources = []; empty.sections.cost = { status: 'empty', count: 0 };
  assert.equal(noCostText(analyzeCosts(fromInventory(empty).graph)), 'The billing data reported no cost.');
  // From the command line, as in the review's reproduction.
  withTemp((dir) => {
    writeFileSync(join(dir, 'inv.json'), JSON.stringify(inv));
    const r = cli(['export', join(dir, 'inv.json'), '--format', 'csv', '--resource', 'disk-contoso-eu-old', '--out', join(dir, 'out')]);
    assert.equal(r.status, 0, r.stderr);
    const csv = readFileSync(join(dir, 'out', 'csv', 'inv-disk-contoso-eu-old-summary.csv'), 'utf8');
    assert.match(csv, /No cost row names the selected resources/);
    assert.doesNotMatch(csv, /reported no cost/);
  });
});

test('CR-15: search --min-cost says when cost was only partly read', () => withTemp((dir) => {
  const inv = readJson(TWO);
  inv.cost.subscriptions = inv.cost.subscriptions.filter((s) => s.subscriptionId === US);
  inv.cost.resources = inv.cost.resources.filter((r) => r.subscriptionId === US);
  inv.sections.cost = { status: 'denied', count: 5, message: 'Cost was read for 1 of 2 subscriptions. 1 denied.' };
  writeFileSync(join(dir, 'partial.json'), JSON.stringify(inv));
  const r = cli(['search', join(dir, 'partial.json'), '--min-cost', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 resource\(s\) match\. Cost is the actual cost for 2026-11-01 to 2026-11-30\. Cost was only partly read\. Cost was read for 1 of 2 subscriptions\. 1 denied\. A resource whose cost was not read is not listed; that does not mean it cost less\.\n$/);
  assert.doesNotMatch(r.stdout, /contoso-eu/);
  // JSON keeps its shape; the warning goes to the error stream.
  const j = cli(['search', join(dir, 'partial.json'), '--min-cost', '1', '--json']);
  assert.equal(JSON.parse(j.stdout).length, 3);
  assert.match(j.stderr, /Cost was only partly read\. Cost was read for 1 of 2 subscriptions/);
  // Fully read: no such note.
  const full = cli(['search', join(ROOT, TWO), '--min-cost', '1']);
  assert.doesNotMatch(full.stdout + full.stderr, /partly read/);
}));

// ---------------------------------------------------------------- the report

test('cost report: one page like the others, with careful wording', () => {
  const side = load(GOV);
  const html = report(side, { tag: 'costCenter', iconDataUri: 'data:image/png;base64,iVBORw0KGgo=' });
  const metas = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/g) ?? [];
  assert.equal(metas.length, 1);
  assert.deepEqual(metas[0].match(/content="([^"]*)"/)[1].split(';').map((d) => d.trim()).filter(Boolean).sort(), ["default-src 'none'", 'img-src data:', "style-src 'unsafe-inline'"]);
  assert.ok(html.indexOf(metas[0]) < html.search(/<(style|script|link|title)\b/));
  assert.doesNotMatch(html, /<script|https?:\/\/|url\(|@import/i, 'nothing is loaded and nothing runs');
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.doesNotMatch(css, /nowrap/i);
  assert.equal(html.match(/<\/style>/g).length, 1);
  for (const t of html.match(/<table[^>]*>(<colgroup>)?/g)) assert.ok(t.endsWith('<colgroup>'), 'every table declares its column widths');
  assert.match(html, /<header class="cover"[\s\S]*SpartanAtlas[\s\S]*Confidential – contains infrastructure details/);
  assert.match(html, /<span class="eyebrow">Cost report<\/span>/);
  for (const [label, value] of [['Total (USD)', '2,235.02'], ['Resources with cost', '24'], ['Services', '12'], ['Potential saving, up to (USD)', '41.62']]) assert.ok(html.includes(`<span class="stat-value">${value}</span><span class="stat-label">${label}</span>`), label);
  for (const heading of ['Actual cost for the period', 'Month by month', 'By subscription', 'By resource group', 'By service and category', 'By location and resource type', 'Most expensive resources (first 15)', 'By tag: costCenter', 'Potential savings from resources that look unused', 'Azure Advisor cost recommendations', 'Cost of resources with possible exposure', 'Cost not matched to a resource in this inventory', 'What was read', 'Method and limits']) sectionOf(html, heading);
  const plain = text(html);
  assert.match(plain, /Cost period 2026-11-01 to 2026-11-30 \(30 days\)/);
  assert.match(plain, /Kind of cost Actual cost, as reported by the billing data/);
  assert.match(plain, /Actual cost is what the billing data reported as charged in the period\./);
  assert.match(plain, /They are not a forecast, and not an invoice/);
  assert.match(text(sectionOf(html, 'By tag')), /CC-1000 1,277\.80 7 CC-2001 908\.73 17 Not a resource in this inventory 36\.49 —/);
  assert.match(text(sectionOf(html, 'By location')), /westus3 2,186\.03 23 Not a resource in this inventory 36\.49 — global 0\.50 1/);
  const savings = text(sectionOf(html, 'Potential savings'));
  assert.match(savings, /Potential saving: up to USD 41\.62 for a period like this one\. That is what 2 resources that look unused cost in 2026-11-01 to 2026-11-30\. It is a ceiling, not a confirmed saving/);
  assert.match(savings, /Confirm each one before removing anything\./);
  assert.match(savings, /2 more resources that look unused have no amount of their own/);
  assert.match(text(sectionOf(html, 'Azure Advisor cost recommendations')), /The last column is what the resource cost in the period, not what the recommendation would save/);
  assert.match(text(sectionOf(html, 'Cost of resources with possible exposure')), /For context only[^.]*\. This says nothing about savings, and a possible exposure is a setting to check, not a confirmed vulnerability\./);
  assert.match(text(sectionOf(html, 'Cost not matched')), /USD 36\.49 \(2 billed resources, 1\.6% of the total\) could not be matched to a resource in this inventory\./);
  assert.match(text(sectionOf(html, 'What was read')), /Cost for the period Read 28 records/);
  const method = text(sectionOf(html, 'Method and limits'));
  for (const claim of [/not a forecast, a budget or an invoice/, /Amounts are pre-tax cost, as the billing data aggregates it\./, /shown as “not attributed to a resource”, never hidden and never spread over resources/, /never added together and never converted/, /rounded to two decimals after adding/, /a ceiling for a similar period, not a confirmed saving/, /it enables nothing and changes nothing/]) assert.match(method, claim);
  assertNeverConfirmed(html, 'cost report');
  assert.doesNotMatch(plain, /live tenant|verified against/i);
  // Without a tag the report says how to get the breakdown.
  assert.match(text(sectionOf(report(side), 'By tag')), /No tag was chosen\. Run the report with --cost-tag <name>/);
  // The same input gives the same page.
  assert.equal(report(side, { tag: 'costCenter' }), report(load(GOV), { tag: 'costCenter' }));

  // Advisor not read: said plainly, not shown as "no recommendations".
  const inv = readJson(GOV);
  inv.governance.advisor = []; inv.sections.advisor = { status: 'denied', message: 'Access to Advisor was denied.' };
  assert.match(text(sectionOf(report(fromInventory(inv)), 'Azure Advisor cost recommendations')), /Azure Advisor could not be read\. Access to Advisor was denied\. Its cost recommendations are not included; that does not mean there are none\./);
  delete inv.sections.advisor;
  assert.match(text(sectionOf(report(fromInventory(inv)), 'Azure Advisor cost recommendations')), /Azure Advisor was not requested for this inventory\. Run discovery with -Governance/);
  inv.sections.advisor = { status: 'empty', count: 0 };
  assert.match(text(sectionOf(report(fromInventory(inv)), 'Azure Advisor cost recommendations')), /Azure Advisor was read and reported no cost recommendation/);
});

test('cost report: amortized cost is labelled as such on every figure', () => {
  const inv = readJson(GOV);
  inv.cost.kind = 'amortized';
  const side = fromInventory(inv);
  const html = report(side);
  const plain = text(html);
  sectionOf(html, 'Amortized cost for the period');
  assert.match(plain, /Kind of cost Amortized cost, as reported by the billing data/);
  assert.match(plain, /Amortized cost is what the billing data reported for the period with up-front purchases, such as reservations and savings plans, spread over the time they cover/);
  assert.match(plain, /Amortized cost per month \(USD\)/);
  assert.doesNotMatch(plain.replace(/Actual and amortized cost are never mixed or compared with each other\./g, ''), /Actual cost/);
  assert.match(text(summaryReport({ ...side, generator: 'test' })), /Cost: USD 2,235\.02 amortized cost for/);
  const tables = buildTables(side.graph, side.inventory, {});
  assert.ok(tables[0].rows.some((r) => r.item === 'Amortized cost for the period (USD)' && r.value === 2235.02));
  assert.deepEqual([...new Set(tables.find((t) => t.name === 'Cost totals').rows.map((r) => r.kind))], ['Amortized cost']);
  assert.match(text(detailsPage({ ...side, title: 'T', subtitle: 'S', generator: 'test' })), /Amortized cost USD 914\.20 · 2026-11-01 to 2026-11-30/);
  // Actual against amortized is never compared.
  const diff = compareSnapshots({ before: load(BASELINE), after: side });
  assert.equal(diff.cost.compared, false);
  assert.deepEqual(diff.cost.changes, []);
  assert.ok(diff.notes.includes('Cost is not compared: the earlier inventory holds actual cost and the later one amortized cost. The two kinds count up-front purchases differently.'));
});

test('cost report: hostile names are escaped everywhere', () => {
  const XSS = '<img src=x onerror=alert(1)>';
  const inv = readJson(TWO);
  inv.resources[0].name = `vm"><script>alert(1)</script>`;
  inv.resources[0].tags = { CostCenter: `${XSS}'"` };
  inv.resources[0].resourceGroup = 'rg-<b>bold</b>';
  inv.cost.resources[0].service = `Virtual <script>alert("s")</script> Machines`;
  inv.cost.resources[1].service = XSS;
  inv.cost.resources[4].id = `/subscriptions/${US}/resourceGroups/rg-<i>x</i>/providers/Microsoft.Compute/virtualMachines/gone"><svg onload=alert(1)>`;
  inv.cost.subscriptions[0].currency = '<u>USD</u>';
  inv.cost.period = { name: '<b>LastMonth</b>', from: '2026-11-01"><script>x</script>', to: '2026-11-30' };
  inv.scope.subscriptions[0].name = `Contoso ${XSS}`;
  inv.sections.cost = { status: 'ok', count: 7, message: `note ${XSS}` };
  const side = fromInventory(inv);
  for (const html of [report(side, { tag: `Cost${XSS}Center`, title: `T ${XSS} </style><script>alert(2)</script>` }), report(side, { tag: 'costcenter' }), summaryReport({ ...side, generator: 'test' }), detailsPage({ ...side, title: 'T', subtitle: 'S', generator: 'test' })]) {
    assert.doesNotMatch(html, /<script|<img src=x|<svg|<b>bold|<i>x|<u>USD/i);
    assert.equal(html.match(/<\/style>/g).length, 1);
  }
  const html = report(side, { tag: 'costcenter' });
  assert.ok(html.includes('Virtual &lt;script&gt;alert(&quot;s&quot;)&lt;/script&gt; Machines'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&#39;&quot;'), 'the tag value is shown as text');
  assert.ok(html.includes('&lt;U&gt;USD&lt;/U&gt;'), 'a hostile currency is shown as text');
  // The same in the change report.
  const after = clone(inv); after.cost.resources[0].cost = 150;
  const change = changeReport({ diff: compareSnapshots({ before: side, after: fromInventory(after) }), generator: 'test' });
  sectionOf(change, 'Cost change per resource');
  assert.doesNotMatch(change, /<script|<img src=x|<svg|<u>USD/i);
});

// ---------------------------------------------------------------- exports

test('exports: cost sheets, with cells a spreadsheet cannot run', () => {
  const side = load(GOV);
  const tables = buildTables(side.graph, side.inventory, {});
  assert.deepEqual(tables.slice(-4).map((t) => [t.name, t.rows.length]), [['Cost', 28], ['Cost by service', 12], ['Cost totals', 3], ['Cost history', 12]]);
  const cost = tables.find((t) => t.name === 'Cost');
  assert.deepEqual(cost.columns.map((c) => c.label), ['Resource', 'Type', 'Subscription', 'Resource group', 'Region', 'Service', 'Amount', 'Currency', 'In this inventory', 'Looks unused', 'Tags', 'Billed resource ID', 'Source field', 'Line']);
  assert.deepEqual(Object.values(cost.rows[0]).slice(0, 10), ['afw-hub', 'Azure Firewall', 'Atlas Outfitters Shared Services', 'rg-hub-network', 'westus3', 'Azure Firewall', 914.2, 'USD', 'yes', 'no']);
  assert.equal(roundMoney(cost.rows.reduce((sum, r) => sum + r.amount, 0)), 2223.02);
  assert.deepEqual(cost.rows.filter((r) => r.inInventory === 'no').map((r) => [r.resource, r.amount, r.looksUnused]), [['vm-legacy-01', 27.95, ''], ['disk-vm-legacy-01-os', 8.54, '']]);
  assert.deepEqual(cost.rows.filter((r) => r.looksUnused === 'yes').map((r) => r.resource), ['disk-old-data', 'pip-unused']);
  for (const r of cost.rows) { assert.match(r.sourceField, /^cost\.resources\[\d+\]\.cost$/); assert.ok(r.line > 0); }
  assert.deepEqual(tables.find((t) => t.name === 'Cost by service').rows[0], { service: 'Azure Firewall', currency: 'USD', amount: 914.2, resources: 1 });
  assert.deepEqual(tables.find((t) => t.name === 'Cost totals').rows[0], {
    scope: 'Everything in this export', subscriptionId: '', currency: 'USD', total: 2235.02, basis: 'Sum of the rows below in this currency', itemized: 2223.02, matched: 2186.53, unmatched: 36.49, notItemized: 12,
    potentialSaving: 41.62, kind: 'Actual cost', periodFrom: '2026-11-01', periodTo: '2026-11-30',
  });
  assert.match(tables.find((t) => t.name === 'Cost totals').description, /a ceiling, not a confirmed saving/);
  assert.deepEqual(tables.find((t) => t.name === 'Cost history').rows[0], { month: '2026-06', from: '2026-06-01', to: '2026-06-30', subscription: 'Atlas Outfitters Production', subscriptionId: US, currency: 'USD', total: 768.35, kind: 'Actual cost', complete: 'yes' });
  // The summary and the resources sheet carry cost too.
  const summary = new Map(tables[0].rows.map((r) => [r.item, r.value]));
  assert.equal(summary.get('Cost period'), '2026-11-01 to 2026-11-30');
  assert.equal(summary.get('Actual cost for the period (USD)'), 2235.02);
  assert.equal(summary.get('Potential saving, at most (USD)'), '41.62: the cost of 2 resources that look unused. Not a confirmed saving.');
  assert.match(summary.get('Discovery: Cost for the period'), /^Read: 28 records\./);
  const vm = tables[1].rows.find((r) => r.name === 'vm-web-01');
  assert.deepEqual([vm.cost, vm.costCurrency], [144.42, 'USD']);
  assert.deepEqual([tables[1].rows.find((r) => r.name === 'nic-orphan').cost, tables[1].rows.find((r) => r.name === 'nic-orphan').costCurrency], ['', ''], 'no amount is not written as 0');

  // Text from the billing data that starts like a formula is written as text.
  const inv = readJson(TWO);
  inv.cost.resources[0].service = '=HYPERLINK("http://example.invalid","x")';
  inv.cost.resources[1].service = '@SUM(A1)';
  inv.cost.resources[4].id = `/subscriptions/${US}/resourceGroups/rg-contoso-us/providers/Microsoft.Compute/virtualMachines/+cmd|'!A0`;
  const hostile = fromInventory(inv);
  const t = buildTables(hostile.graph, hostile.inventory, {});
  const csv = toCsv(t.find((x) => x.name === 'Cost'));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://example.invalid"",""x"")"`));
  assert.ok(csv.includes(`'@SUM(A1)`));
  assert.ok(csv.includes(`'+cmd|'!A0`));
  assert.ok(toCsv(t.find((x) => x.name === 'Cost by service')).includes(`'@SUM(A1)`));
  assert.doesNotMatch(csv, /(^|,|\n)[=+@]/, 'no cell starts a formula');
  // Negative amounts stay numbers.
  assert.match(toCsv({ columns: [{ key: 'a', label: 'A' }], rows: [{ a: -2.5 }] }), /\r\n-2\.5\r\n$/);
  const zip = readZipEntries(writeXlsx(t, { title: 'T', generator: 'test' }));
  const workbook = zip.read('xl/workbook.xml').toString('utf8');
  for (const name of ['Cost', 'Cost by service', 'Cost totals']) assert.ok(workbook.includes(`name="${name}"`), name);
  for (const n of zip.names().filter((x) => /worksheets\/sheet\d+\.xml$/.test(x))) assert.doesNotMatch(zip.read(n).toString('utf8'), /<f[\s>/]/, `${n} holds no formula`);
});

// ---------------------------------------------------------------- comparison

test('diff: cost is compared for two whole months in the same currency', () => {
  const d = compareSnapshots({ before: load(BASELINE), after: load(GOV) });
  assert.deepEqual(d.notes, [], 'nothing was left out of the comparison');
  assert.equal(d.cost.compared, true);
  assert.equal(d.cost.kind, 'actual');
  assert.deepEqual(d.cost.remarks, ['Cost is compared month to month: 2026-10-01 to 2026-10-31 (31 days) and 2026-11-01 to 2026-11-30 (30 days). A month with more days costs more for the same resources.']);
  assert.deepEqual(d.cost.totals, [{ currency: 'USD', before: 2121.26, after: 2235.02, change: 113.76 }]);
  assert.deepEqual(d.cost.changes.slice(0, 3).map((c) => [c.name, c.currency, c.before, c.after, c.change]), [['vm-web-01', 'USD', 76.44, 144.42, 67.98], ['afw-hub', 'USD', 942.8, 914.2, -28.6], ['law-atlas', 'USD', 187.3, 212.75, 25.45]]);
  assert.equal(d.cost.changes.length, 18);
  assert.ok(d.cost.changes.every((c) => c.change !== 0 && c.currency === 'USD'));
  assert.deepEqual(d.cost.added.map((c) => [c.name, c.amount]), [['vm-app-01', 92.16], ['disk-vm-app-01-os', 13.14]]);
  assert.deepEqual(d.cost.removed.map((c) => [c.name, c.amount]), [['vm-legacy-01', 61.9], ['disk-vm-legacy-01-os', 19.71]]);
  assert.deepEqual(d.summary.cost, { compared: true, changed: 18 });
  const html = changeReport({ diff: d, generator: 'test' });
  const section = text(sectionOf(html, 'Cost change per resource'));
  assert.match(section, /Actual cost for 2026-10-01 to 2026-10-31 against 2026-11-01 to 2026-11-30, per currency\./);
  assert.match(section, /USD 2,121\.26 2,235\.02 \+113\.76/);
  assert.match(section, /vm-web-01 · Virtual machine rg-prod-web USD 76\.44 144\.42 \+67\.98/);
  assert.match(section, /afw-hub · Azure Firewall rg-hub-network USD 942\.80 914\.20 -28\.60/);
  assert.match(section, /added vm-app-01 · Virtual machine rg-prod-app USD 92\.16 cost in the later period/);
  assert.match(section, /removed vm-legacy-01 · Virtual machine rg-prod-app USD 61\.90 cost in the earlier period/);
  assert.match(section, /A month with more days costs more for the same resources\./);
  assertNeverConfirmed(html, 'change report');

  // The same inventory twice: nothing changed, and that includes cost.
  const same = compareSnapshots({ before: load(GOV), after: load(GOV) });
  assert.deepEqual([same.summary.identical, same.cost.changes, same.cost.totals[0].change], [true, [], 0]);
  assert.match(same.cost.remarks[0], /Both inventories carry cost for the same period/);
  // A cost change alone means the two are not identical.
  const inv = readJson(GOV);
  inv.cost.resources.find((r) => /afw-hub$/.test(r.id)).cost = 1000;
  const moved = compareSnapshots({ before: load(GOV), after: fromInventory(inv) });
  assert.deepEqual([moved.summary.identical, moved.cost.changes.map((c) => [c.name, c.change])], [false, [['afw-hub', 85.8]]]);
});

test('diff: cost that cannot be compared is left out with a note, never shown as a rise or a fall', () => {
  const base = () => readJson(BASELINE);
  const notCompared = (before, after, note) => {
    const d = compareSnapshots({ before: fromInventory(before), after: fromInventory(after) });
    assert.deepEqual([d.cost.compared, d.cost.totals, d.cost.changes, d.cost.added, d.cost.removed], [false, null, [], [], []]);
    assert.equal(d.notes.filter((n) => /cost/i.test(n)).length, 1);
    assert.match(d.notes.find((n) => /cost/i.test(n)), note);
    assert.match(d.notes.find((n) => /cost/i.test(n)), /not compared/);
    const html = changeReport({ diff: d, generator: 'test' });
    assert.doesNotMatch(html, /Cost change per resource|\+113\.76/);
    assert.ok(text(html).includes(d.notes.find((n) => /cost/i.test(n))), 'the change report shows the note');
    return d;
  };
  // Month to date against a whole month.
  const mtd = readJson(GOV);
  mtd.cost.period = { name: 'MonthToDate', from: '2026-12-01', to: '2026-12-05' };
  notCompared(base(), mtd, /Cost is not compared: the earlier inventory covers 2026-10-01 to 2026-10-31 \(31 days\) and the later one 2026-12-01 to 2026-12-05 \(5 days\)\. Amounts for periods of different length cannot be set side by side\./);
  // No period recorded.
  const noPeriod = readJson(GOV); delete noPeriod.cost.period;
  notCompared(base(), noPeriod, /at least one of the two inventories does not record its cost period/);
  // Cost on one side only.
  const without = readJson(GOV); delete without.cost; delete without.sections.cost;
  notCompared(base(), without, /Only the earlier inventory includes cost, so cost is not compared\. It was not read in the other inventory; that does not mean nothing was spent\./);
  // Neither side has cost: nothing to say.
  const b = base(); delete b.cost; delete b.sections.cost;
  const neither = compareSnapshots({ before: fromInventory(b), after: fromInventory(without) });
  assert.equal('cost' in neither, false);
  assert.equal(neither.notes.some((n) => /cost/i.test(n)), false);

  // Two periods of the same length compare even when they are not calendar months.
  assert.deepEqual(periodsComparable(describePeriod({ from: '2026-11-03', to: '2026-11-09' }), describePeriod({ from: '2026-11-10', to: '2026-11-16' })), { comparable: true, reason: null });
  assert.equal(periodsComparable(describePeriod({ from: '2026-02-01', to: '2026-02-28' }), describePeriod({ from: '2026-03-01', to: '2026-03-31' })).comparable, true);

  // A different currency on the two sides: no amount is compared, and no total.
  const eur = readJson(GOV);
  for (const r of [...eur.cost.resources, ...eur.cost.subscriptions, ...eur.cost.history]) r.currency = 'EUR';
  const d = compareSnapshots({ before: fromInventory(base()), after: fromInventory(eur) });
  assert.deepEqual([d.cost.compared, d.cost.totals, d.cost.changes], [true, [], []]);
  assert.ok(d.notes.includes('Cost in EUR, USD appears in only one of the two inventories, so its total is not compared. Amounts in different currencies are never added or compared.'));
  assert.ok(d.notes.some((n) => /^\d+ resources are billed in a different currency in the two inventories\. Their amounts are not compared\.$/.test(n)));

  // Different scopes: per-resource changes only, no totals.
  const narrower = readJson(GOV);
  narrower.scope.subscriptions = narrower.scope.subscriptions.slice(0, 1);
  const s = compareSnapshots({ before: fromInventory(base()), after: fromInventory(narrower) });
  assert.ok(s.scopeNote);
  assert.deepEqual([s.cost.compared, s.cost.totals, s.cost.changes.length], [true, null, 18]);
  assert.ok(s.notes.includes('Cost totals are not compared because the two inventories do not cover the same scope. The changes per resource are for resources that are in both.'));
  assert.doesNotMatch(text(sectionOf(changeReport({ diff: s, generator: 'test' }), 'Cost change per resource')), /Totals/);
  assert.equal(compareCosts(load(OLD[0]).graph, load(OLD[1]).graph), null);
});

// ---------------------------------------------------------------- command line

test('command line: the cost report, --cost-tag, --type all and search --min-cost', () => withTemp((dir) => {
  const abs = (p) => join(ROOT, p);
  const run = (args) => { const r = cli(args, { cwd: dir }); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); assert.equal(r.stderr, ''); return r.stdout; };
  const out = run(['report', abs(GOV), '--type', 'cost', '--cost-tag', 'owner', '--html-only']);
  assert.match(out, /^Wrote out\/reports\/inventory-cost-report\.html\n/);
  const html = readFileSync(join(dir, 'out', 'reports', 'inventory-cost-report.html'), 'utf8');
  assert.match(html, /<title>Cost report: management group mg-atlas, 2 subscriptions<\/title>/);
  assert.match(text(sectionOf(html, 'By tag: owner')), /platform-team 1,287\.75 9/);
  assert.match(html, /<meta name="generator" content="SpartanAtlas \d+\.\d+\.\d+">/);
  // Narrowed to a resource group: its own file name and its own amounts.
  run(['report', abs(GOV), '--type', 'cost', '--html-only', '--resource-group', 'rg-prod-web']);
  const web = readFileSync(join(dir, 'out', 'reports', 'inventory-rg-prod-web-cost-report.html'), 'utf8');
  assert.match(web, /<span class="stat-value">316\.43<\/span><span class="stat-label">Total \(USD\)<\/span>/);
  assert.doesNotMatch(text(web), /afw-hub|2,235\.02/);
  // An inventory without cost: the report is written and says so; "all" leaves it out.
  const none = run(['report', abs(OLD[1]), '--type', 'cost', '--html-only']);
  assert.match(none, /cost: Cost was not requested in this discovery run\. The cost report says so and shows no amounts\./);
  assert.match(text(readFileSync(join(dir, 'out', 'reports', 'inventory-cost-report.html'), 'utf8')), /No cost data in this inventory/);
  rmSync(join(dir, 'out'), { recursive: true });
  const all = run(['report', abs(OLD[1]), '--type', 'all', '--html-only']);
  assert.doesNotMatch(all, /cost/i);
  assert.equal(existsSync(join(dir, 'out', 'reports', 'inventory-cost-report.html')), false);
  // --cost-tag belongs to the cost report.
  const bad = cli(['report', abs(GOV), '--type', 'summary', '--cost-tag', 'owner', '--html-only'], { cwd: dir });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^spartanatlas: --cost-tag only applies to the cost report: use it with --type cost\./);

  // search --min-cost.
  const lines = run(['search', abs(GOV), '--min-cost', '200']);
  assert.deepEqual(lines.trim().split('\n').filter((l) => !l.startsWith('    ')), [
    'afw-hub  [Azure Firewall]  rg-hub-network / Atlas Outfitters Shared Services  USD 914.20',
    'law-atlas  [Log Analytics workspace]  rg-hub-monitor / Atlas Outfitters Shared Services  USD 212.75',
    'orders  [Azure SQL database]  rg-prod-data / Atlas Outfitters Production  USD 371.20',
    '3 resource(s) match. Cost is the actual cost for 2026-11-01 to 2026-11-30.',
  ]);
  const json = JSON.parse(run(['search', abs(GOV), 'vm', '--min-cost', '100', '--json']));
  assert.deepEqual(json.map((r) => [r.name, r.cost]), [['vm-web-01', [{ currency: 'USD', amount: 144.42 }]]]);
  assert.equal('cost' in JSON.parse(run(['search', abs(GOV), 'vm-web-01', '--json']))[0], false, 'without --min-cost the output is as before');
  // Each currency is checked on its own: 120.25 EUR + 335.50 USD never passes a 400 threshold.
  assert.match(run(['search', abs(TWO), '--min-cost', '95']), /^sql-contoso-us .* USD 200\.00\n.*\nvm-contoso-us .* USD 105\.50\n.*\n2 resource\(s\) match\./);
  assert.match(run(['search', abs(TWO), '--min-cost', '201']), /^0 resource\(s\) match\./);
  for (const [args, status, pattern] of [
    [['search', abs(GOV), '--min-cost', 'lots'], 1, /--min-cost must be a number/],
    [['search', abs(OLD[1]), '--min-cost', '1'], 3, /--min-cost needs cost data\. Cost was not requested in this discovery run\./],
  ]) { const r = cli(args, { cwd: dir }); assert.equal(r.status, status); assert.match(r.stderr, pattern); assert.equal(r.stdout, ''); }

  // diff prints the cost line only when cost was compared.
  const d = run(['diff', abs(BASELINE), abs(GOV), '--html-only']);
  assert.match(d, /\n {2}cost: 18 resource\(s\) with a different cost; total USD 2121\.26 -> 2235\.02\n/);
  assert.doesNotMatch(run(['diff', abs(OLD[1]), abs(OLD[1]), '--html-only']), /cost/i);
  const mtd = readJson(GOV); mtd.cost.period = { name: 'MonthToDate', from: '2026-12-01', to: '2026-12-05' };
  writeFileSync(join(dir, 'mtd.json'), JSON.stringify(mtd));
  const n = run(['diff', abs(BASELINE), join(dir, 'mtd.json'), '--html-only']);
  assert.doesNotMatch(n, /\n {2}cost: /);
  assert.match(n, /Note: Cost is not compared: the earlier inventory covers 2026-10-01 to 2026-10-31 \(31 days\) and the later one 2026-12-01 to 2026-12-05 \(5 days\)/);
  // The help names the report and its options.
  const help = run(['--help']);
  for (const piece of ['--type cost [--cost-tag <name>]', '--min-cost <n>', 'cost: actual or amortized cost for the period that discovery read with -Cost']) assert.ok(help.includes(piece), piece);
}));

test('command line: render adds a Cost card and page only when the inventory has cost', { skip: !existsSync(archifyPath()) && 'Archify not installed (npm run setup)', timeout: 900_000 }, () => withTemp((dir) => {
  const run = (args) => { const r = cli(args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const out = run(['render', TWO, '--out', join(dir, 'two', 'index.html')]);
  assert.match(out, /also: .*cost\.html/);
  const index = readFileSync(join(dir, 'two', 'index.html'), 'utf8');
  assert.match(index, /<a href="cost\.html"><strong>Cost<\/strong><span>EUR 120\.25 and USD 335\.50 actual cost for 2026-11-01 to 2026-11-30: by subscription, resource group, service and resource\.<\/span><\/a>/);
  const page = readFileSync(join(dir, 'two', 'cost.html'), 'utf8');
  assert.match(page, /<p class="back"><a href="index\.html">/);
  assert.match(page, /<span class="eyebrow">Cost report<\/span>/);
  assert.match(text(readFileSync(join(dir, 'two', 'summary.html'), 'utf8')), /Cost: EUR 120\.25 and USD 335\.50 actual cost for 2026-11-01 to 2026-11-30\. Resources that look unused account for up to EUR 30\.25 of it: a potential saving, not a confirmed one\. The cost report has the breakdown\./);
  assert.match(text(readFileSync(join(dir, 'two', 'groups', 'rg-contoso-eu.details.html'), 'utf8')), /Actual cost EUR 90\.00 · 2026-11-01 to 2026-11-30/);
  // The folder name is taken out first: only what render says about the inventory is checked.
  const old = run(['render', join('test', 'fixtures', 'two-groups-inventory.json'), '--out', join(dir, 'old', 'index.html')]).split(dir).join('<out>');
  assert.doesNotMatch(old, /cost/i);
  for (const f of ['index.html', 'summary.html', 'details.html']) assert.doesNotMatch(text(readFileSync(join(dir, 'old', f), 'utf8')), /\bcost\b/i, `${f} of an inventory without cost does not mention it`);
  assert.equal(existsSync(join(dir, 'old', 'cost.html')), false);
  assert.doesNotMatch(readFileSync(join(dir, 'old', 'index.html'), 'utf8'), /cost\.html/);
}));

// ---------------------------------------------------------------- scale

test('scale: several thousand cost rows stay fast', () => {
  const sub = '00000000-0000-0000-0000-000000000000';
  const resources = [];
  const rows = [];
  const history = [];
  for (let i = 0; i < 4000; i++) {
    const rg = `rg-large-${i % 40}`;
    const id = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Storage/storageAccounts/stlarge${i}`;
    resources.push({ id, name: `stlarge${i}`, type: 'microsoft.storage/storageaccounts', location: i % 2 ? 'westus3' : 'eastus2', resourceGroup: rg, subscriptionId: sub, tags: { owner: `team-${i % 7}` }, properties: {} });
    rows.push({ id: id.toLowerCase(), subscriptionId: sub, service: 'Storage', cost: (i % 100) + 0.25, currency: 'USD' }, { id: id.toLowerCase(), subscriptionId: sub, service: 'Bandwidth', cost: 0.5, currency: 'USD' });
    if (i % 10 === 0) rows.push({ id: `${id.toLowerCase()}-gone`, subscriptionId: sub, service: 'Storage', cost: 1, currency: 'USD' });
  }
  for (let m = 1; m <= 11; m++) history.push({ from: `2026-${String(m).padStart(2, '0')}-01`, to: `2026-${String(m).padStart(2, '0')}-${new Date(Date.UTC(2026, m, 0)).getUTCDate()}`, subscriptionId: sub, currency: 'USD', total: 1000 * m });
  const inventory = { format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: sub, subscriptionName: 'Fictional Large' }, retrievedAt: '2026-12-05T00:00:00Z', resources,
    cost: { kind: 'actual', period: { name: 'LastMonth', from: '2026-11-01', to: '2026-11-30' }, subscriptions: [], resources: rows, history }, sections: { cost: { status: 'ok', count: rows.length } } };
  const start = performance.now();
  const side = fromInventory(inventory);
  const c = analyzeCosts(side.graph, { tag: 'owner' });
  const html = report(side, { tag: 'owner' });
  const tables = buildTables(side.graph, side.inventory, {});
  const picked = selectGraph(side.graph, { group: 'rg-large-3' }).graph;
  const diff = compareSnapshots({ before: side, after: side });
  const ms = performance.now() - start;
  assert.equal(side.graph.costs.items.length, 8400);
  assert.deepEqual([c.totals[0].resources, c.unmatched.rows.length, c.byGroup.length, c.byTag.rows.length], [4000, 400, 40, 8]);
  assert.equal(c.totals[0].amount, roundMoney(rows.reduce((sum, r) => sum + r.cost, 0)));
  assert.equal(c.totals[0].notItemized, 0, 'with no subscription total, the total is the sum of the rows');
  assert.equal(c.history[0].comparison.latest.label, '2026-11');
  assert.ok(html.length < 400_000, 'the report lists the top resources, not all of them');
  assert.equal(tables.find((t) => t.name === 'Cost').rows.length, 8400);
  assert.equal(analyzeCosts(picked).totals[0].resources, 100);
  assert.deepEqual(diff.cost.changes, []);
  assert.ok(ms < 20_000, `cost steps took ${Math.round(ms)} ms`);
});
