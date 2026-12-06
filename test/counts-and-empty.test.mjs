// E1: one resource count everywhere. E2: one rule for an inventory without resources.
//
// E1. Every command, page and file that states how many resources an inventory holds states
// the same pair of numbers, "N resources and M child records" (decision D20): a child record
// (a record set, an instance) is never counted as a resource, and neither is a resource that
// a field names but that was not read.
// E2. An inventory that is valid but lists no resources: commands that write output refuse
// it with exit code 3 and write nothing; commands that answer a question end with 0 and say
// so in one line. A selection that holds no resource follows the same rule.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { resourceCounts, resourceCountText, groupCounts, groupCountText } from '../src/graph/child-records.mjs';
import { summarize } from '../src/analysis/summary.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { describeInventory } from '../src/snapshot/store.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { createApiServer, newToken } from '../src/server/api.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { NO_RESOURCES, NOT_NONE } from '../src/cli/empty-inventory.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES = ['azure-vm-subnet', 'azure-subscription', 'azure-governance', 'azure-enterprise', 'azure-landing-zone'];
const EMPTY = join('test', 'fixtures', 'empty-inventory.json');
const GOV = join('examples', 'azure-governance', 'inventory.json');

const cli = (args, env = {}) => spawnSync(process.execPath, ['bin/spartanatlas.mjs', ...args, '--no-config'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-e-'));
  const done = () => rmSync(dir, { recursive: true, force: true });
  let result;
  try { result = fn(dir); } catch (err) { done(); throw err; }
  return result instanceof Promise ? result.finally(done) : (done(), result);
}
function filesUnder(dir) {
  const out = [];
  const walk = (d) => { if (!existsSync(d)) return; for (const name of readdirSync(d)) { const p = join(d, name); if (statSync(p).isDirectory()) walk(p); else out.push(p); } };
  walk(dir);
  return out;
}
/** [resources, childRecords] read from a sentence: "118 resources and 13 child records", "118 resources, 13 child records and", "6 resources". */
function pairIn(text, where) {
  const m = String(text).match(/(\d+) resources?(?:(?: and|,) (\d+) child records?)?/);
  assert.ok(m, `${where}: no resource count in ${JSON.stringify(String(text).slice(0, 300))}`);
  return [Number(m[1]), Number(m[2] ?? 0)];
}
function get(port, token, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` }, setHost: false, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
    });
    req.on('error', reject);
    req.end();
  });
}

test('E1: the shared counter never counts a child record or an unread reference as a resource', () => {
  const lz = normalizeAzureInventory(readFileSync(join(ROOT, 'examples', 'azure-landing-zone', 'inventory.json'), 'utf8'));
  assert.deepEqual(resourceCounts(lz), { resources: 118, childRecords: 13 });
  assert.equal(resourceCountText(lz), '118 resources and 13 child records');
  // The sample the finding names: 6 resources and one reference to a resource that was not read.
  const vm = normalizeAzureInventory(readFileSync(join(ROOT, 'examples', 'azure-vm-subnet', 'inventory.json'), 'utf8'));
  assert.equal(vm.nodes.length, 7);
  assert.deepEqual(resourceCounts(vm), { resources: 6, childRecords: 0 });
  // A selection states the same pair for what it selected: the linked resources outside it are not in the count.
  const zoneGroup = lz.groups.find((g) => lz.nodes.some((n) => n.details?.childRecord && n.scope?.group === g.name));
  const { graph: part } = selectGraph(lz, { group: zoneGroup.name });
  const inGroup = lz.nodes.filter((n) => n.status === 'resolved' && String(n.scope?.group).toLowerCase() === zoneGroup.name.toLowerCase());
  assert.deepEqual(resourceCounts(part), { resources: inGroup.filter((n) => !n.details?.childRecord).length, childRecords: inGroup.filter((n) => n.details?.childRecord).length });
  assert.ok(resourceCounts(part).childRecords > 0 && part.selection.context >= 0);
});

for (const sample of SAMPLES) {
  test(`E1: ${sample}: every command, page and file states the same number of resources and child records`, async (t) => withTemp(async (dir) => {
    const path = join('examples', sample, 'inventory.json');
    const bytes = readFileSync(join(ROOT, path));
    const graph = normalizeAzureInventory(bytes.toString('utf8'), { sourcePath: path });
    const want = resourceCounts(graph);
    const pair = [want.resources, want.childRecords];
    const same = (got, where) => assert.deepEqual(got, pair, `${sample}: ${where} states ${got[0]} resources and ${got[1]} child records; the inventory holds ${pair[0]} and ${pair[1]}`);
    const out = (args) => { const r = cli(args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r.stdout; };

    // In process: the summary (API, documents, reports), the comparison, the snapshot manifest, the export tables.
    const s = summarize(graph);
    same([s.resources.count, s.resources.childRecords ?? 0], 'the summary');
    assert.equal(s.resources.resolved, pair[0] + pair[1], 'resolved = resources + child records');
    const d = compareSnapshots({ before: { graph }, after: { graph } });
    same([d.before.resources, d.before.childRecords ?? 0], 'the comparison (before)');
    same([d.after.resources, d.after.childRecords ?? 0], 'the comparison (after)');
    const counts = describeInventory(bytes).counts;
    same([counts.resources, counts.childRecords ?? 0], 'the snapshot manifest');
    const rows = buildTables(graph, JSON.parse(bytes.toString('utf8'))).find((x) => x.name === 'Summary').rows;
    const row = (item) => rows.find((r) => r.item === item)?.value;
    same([Number(row('Resources')), Number(row('Child and instance records') ?? 0)], 'the export Summary table');

    // The API.
    const token = newToken();
    const api = createApiServer({ graph, token, version: '9.9.9' });
    const at = await api.listen();
    t.after(() => api.close());
    const health = await get(at.port, token, '/health');
    same([health.resources, health.childRecords ?? 0], 'GET /health');
    const summary = (await get(at.port, token, '/v1/summary')).summary;
    same([summary.resources.count, summary.resources.childRecords ?? 0], 'GET /v1/summary');

    // The command line.
    const render = out(['render', path, '--no-classic', '--out', join(dir, 'site', 'index.html')]);
    same(pairIn(render.split('\n').find((l) => / links, /.test(l)), 'render'), 'render');

    // Groups: one count everywhere, and how many of them hold nothing whenever some do.
    const g = groupCounts(graph);
    const groupPair = [g.groups, g.empty];
    const groupsIn = (text, where) => { const m = String(text).match(/(\d+) resource groups?(?:\(s\))?(?:,? \(?(\d+) without resources)?/); assert.ok(m, `${sample}: ${where}: no group count in ${JSON.stringify(String(text).slice(0, 300))}`); return [Number(m[1]), Number(m[2] ?? 0)]; };
    const sameGroups = (got, where) => assert.deepEqual(got, groupPair, `${sample}: ${where} states ${got[0]} groups, ${got[1]} without resources; the inventory holds ${groupPair[0]} and ${groupPair[1]}`);
    assert.equal(g.notRead, 0, 'no sample has an unread group');
    assert.equal(g.withResources, g.groups - g.empty);
    assert.equal(groupCountText(graph, 'resource group(s)'), `${g.groups} resource group(s)${g.empty ? `, ${g.empty} without resources` : ''}`);
    sameGroups(groupsIn(render.split('\n').find((l) => / links, /.test(l)), 'render'), 'render');
    sameGroups([s.containers.groups, s.containers.emptyGroups], 'the summary');
    sameGroups([Number(row('Resource groups')), Number(row('Resource groups without resources') ?? 0)], 'the export Summary table');
    sameGroups([summary.containers.groups, summary.containers.emptyGroups], 'GET /v1/summary');
    const index = readFileSync(join(dir, 'site', 'index.html'), 'utf8');
    same(pairIn(index.match(/<p>\d+ resources?[^<]* links in /)?.[0], 'the index page'), 'the index page');
    if (g.groups > 1) sameGroups(groupsIn(index.match(/<p>\d+ resources?[^<]* links in [^.]*\./)?.[0], 'the index page'), 'the index page');
    same(pairIn(out(['explore', path, '--out', join(dir, 'explore.html')]), 'explore'), 'explore');
    const report = out(['report', path, '--type', 'summary', '--html-only', '--out', join(dir, 'summary.pdf')]);
    same(pairIn(report, 'report'), 'report');
    sameGroups(groupsIn(report, 'report'), 'report');

    // coverage: the same pair of resources and child records, of N types (a child-record type is a type).
    const coverage = out(['coverage', path]);
    same(pairIn(coverage.split('\n').find((l) => / of \d+ types?\.$/.test(l)), 'coverage'), 'coverage');
    const coverageJson = JSON.parse(out(['coverage', path, '--json'])).inventory.totals;
    same([coverageJson.resources, coverageJson.childRecords ?? 0], 'coverage --json');
    const perHandling = ['specialised', 'recognised', 'generic'].map((k) => coverageJson[k]);
    same([perHandling.reduce((n, x) => n + x.resources, 0), perHandling.reduce((n, x) => n + (x.childRecords ?? 0), 0)], 'coverage, by handling');
    assert.equal(coverageJson.types, new Set(JSON.parse(bytes.toString('utf8')).resources.flatMap((r) => [String(r.type).toLowerCase(), ...(r.properties?.subnets?.length ? ['microsoft.network/virtualnetworks/subnets'] : [])])).size, `${sample}: coverage counts every type, child-record types included`);
    const stat = readFileSync(join(dir, 'summary.html'), 'utf8').match(/Resources<\/[a-z0-9]+>\s*<[^>]+>(\d+)</i) ?? readFileSync(join(dir, 'summary.html'), 'utf8').match(/>(\d+)<\/[a-z0-9]+>\s*<[^>]+>Resources</i);
    assert.ok(stat, 'the summary page has a Resources figure');
    assert.equal(Number(stat[1]), pair[0], `${sample}: the "Resources" figure of the summary page`);
    out(['document', path, '--profile', 'executive', '--format', 'md', '--out', join(dir, 'doc')]);
    const md = filesUnder(join(dir, 'doc')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(f, 'utf8')).join('\n');
    same(pairIn(md.split('\n').find((l) => /\d+ resources?.* in \d+ resource groups?/.test(l)), 'document'), 'the document overview');
    out(['export', path, '--format', 'json', '--out', join(dir, 'exports')]);
    const exported = JSON.parse(readFileSync(filesUnder(join(dir, 'exports')).find((f) => f.endsWith('.json')), 'utf8')).tables.find((x) => x.slug === 'summary').rows;
    same([Number(exported.find((r) => r.item === 'Resources').value), Number(exported.find((r) => r.item === 'Child and instance records')?.value ?? 0)], 'export --format json');

    const store = join(dir, 'store');
    same(pairIn(out(['snapshot', 'save', path, '--store', store]), 'snapshot save'), 'snapshot save');
    same(pairIn(out(['snapshot', 'list', '--store', store]), 'snapshot list'), 'snapshot list');
    same(pairIn(out(['snapshot', 'show', 'latest', '--store', store]).split('\n').find((l) => /counts/.test(l)), 'snapshot show'), 'snapshot show');
    const timeline = out(['snapshot', 'timeline', '--store', store]).split('\n').find((l) => /^\d{4}-\d{2}-\d{2}/.test(l));
    assert.equal(Number(timeline.split(/\s{2,}/)[1]), pair[0], `${sample}: the resources column of snapshot timeline`);

    const config = join(dir, 'spartanatlas.config.json');
    writeFileSync(config, JSON.stringify({ schema: 'spartanatlas.config/v1', output: join(dir, 'runs'), snapshots: { store: join(dir, 'run-store') }, diagrams: false, reports: ['summary'], exports: ['json'], pdf: false }));
    const run = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'run', path, '--config', config], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const runJson = JSON.parse(readFileSync(filesUnder(join(dir, 'runs')).find((f) => f.endsWith('run.json') && !f.endsWith('last-run.json')), 'utf8'));
    same([runJson.inventory.resources, runJson.inventory.childRecords ?? 0], 'run.json');
  }));
}

// ---- E2 ---------------------------------------------------------------------------------

/** The empty fixture with the status of its resource list recorded. */
function emptyWith(dir, status) {
  const inv = JSON.parse(readFileSync(join(ROOT, EMPTY), 'utf8'));
  inv.sections = { resources: { status, message: 'Reading stopped before the end.' } };
  const path = join(dir, `empty-${status}.json`);
  writeFileSync(path, JSON.stringify(inv));
  return path;
}

test('E2: a command that writes output refuses an inventory without resources: exit 3, one plain message, nothing written', () => withTemp((dir) => {
  const outDir = join(dir, 'out');
  const denied = emptyWith(dir, 'denied');
  const before = filesUnder(dir).length;
  for (const [name, args, verb] of [
    ['report', ['report', EMPTY, '--type', 'summary', '--html-only', '--out', join(outDir, 'r.pdf')], 'report'],
    ['report --type all', ['report', EMPTY, '--type', 'all', '--html-only'], 'report'],
    ['document', ['document', EMPTY, '--format', 'html,md', '--out', join(outDir, 'doc')], 'document'],
    ['export', ['export', EMPTY, '--format', 'json,csv,xlsx', '--out', join(outDir, 'exports')], 'export'],
    ['explore', ['explore', EMPTY, '--out', join(outDir, 'e.html')], 'explore'],
    ['render', ['render', EMPTY, '--out', join(outDir, 'site', 'index.html')], 'draw'],
    ['trace', ['trace', EMPTY, 'vm-web-01'], 'trace'],
  ]) {
    const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', ...args, '--no-config'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 3, `${name} should exit 3\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.equal(r.stdout, '', `${name} prints nothing on the output`);
    assert.match(r.stderr, new RegExp(`^spartanatlas: \\S*empty-inventory\\.json lists no resources[^\\n]*, so there is nothing to ${verb}\\.`), name);
    assert.ok(!r.stderr.includes(NOT_NONE), `${name}: the list was read, so nothing is said about it being incomplete`);
    // The resource list was denied: the same refusal, and it says that this is not the same as none existing.
    const d = cli([args[0], denied, ...args.slice(2)]);
    assert.equal(d.status, 3, `${name} (list not read)\n${d.stderr}`);
    assert.ok(d.stderr.includes(NOT_NONE), `${name}: says that an unread list is not the same as no resources\n${d.stderr}`);
  }
  assert.equal(filesUnder(dir).length, before, 'nothing was written');
  assert.ok(!existsSync(outDir));

  // run and serve: the same refusal, with their error code.
  for (const args of [['run', EMPTY, '--out', join(outDir, 'runs')], ['serve', EMPTY, '--port', '0']]) {
    const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 20000, env: { ...process.env, SPARTANATLAS_CONFIG: '' } });
    assert.equal(r.status, 3, `${args[0]}\n${r.stderr}`);
    assert.match(r.stderr, /lists no resources, so there is nothing to produce\.[^\n]*\[SA_INVENTORY_EMPTY\]/, args[0]);
    const d = spawnSync(process.execPath, ['bin/spartanatlas.mjs', args[0], denied, ...args.slice(2)], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
    assert.equal(d.status, 3);
    assert.ok(d.stderr.includes(NOT_NONE), `${args[0]}: ${d.stderr}`);
  }
  assert.ok(!existsSync(outDir));
}));

test('E2: a command that answers a question ends with 0 on an inventory without resources and says so in one line', () => withTemp((dir) => {
  const partial = emptyWith(dir, 'error');
  for (const [name, args] of [
    ['findings', ['findings']], ['search', ['search']], ['search with text', ['search', null, 'vm']], ['access', ['access']], ['coverage', ['coverage']],
  ]) {
    const rest = args.slice(2);
    const r = cli([args[0], EMPTY, ...rest]);
    assert.equal(r.status, 0, `${name}\n${r.stderr}`);
    assert.equal(r.stderr, '', name);
    assert.equal(r.stdout.split('\n').filter((l) => l.includes(NO_RESOURCES)).length, 1, `${name} says once that the inventory lists no resources:\n${r.stdout}`);
    assert.ok(!r.stdout.includes(NOT_NONE), `${name}: the list was read in full`);
    // The list was not read in full: the same line adds that this is not the same as none existing.
    const p = cli([args[0], partial, ...rest]);
    assert.equal(p.status, 0, `${name}\n${p.stderr}`);
    assert.ok(p.stdout.split('\n').some((l) => l.includes(`${NO_RESOURCES} ${NOT_NONE}`)), `${name}:\n${p.stdout}`);
    // JSON keeps its shape: the line goes to the error stream.
    const j = cli([args[0], partial, ...rest, '--json']);
    assert.equal(j.status, 0, `${name} --json\n${j.stderr}`);
    assert.doesNotThrow(() => JSON.parse(j.stdout), `${name} --json prints JSON only`);
    assert.match(j.stderr, new RegExp(`^spartanatlas: ${NO_RESOURCES.replace('.', '\\.')} ${NOT_NONE.replace(/[.]/g, '\\.')}\\n$`), `${name} --json`);
  }
  // snapshot save keeps the record, and says what it holds.
  const saved = cli(['snapshot', 'save', EMPTY, '--store', join(dir, 'store')]);
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, / {2}0 resources, 0 links, 0 findings\n {2}This inventory lists no resources\.\n/);
  // An inventory with resources never carries the line.
  for (const args of [['findings', GOV], ['search', GOV, 'vm'], ['access', GOV], ['coverage', GOV], ['snapshot', 'save', GOV, '--store', join(dir, 'store')]]) {
    const r = cli(args);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(NO_RESOURCES) && !r.stderr.includes(NO_RESOURCES), args.join(' '));
  }
}));

test('E2: a selection that holds no resource follows the same rule', () => withTemp((dir) => {
  const none = ['--tag', 'owner=nobody'];
  // Commands that write output: exit 3, nothing written.
  for (const args of [
    ['report', GOV, '--type', 'summary', '--html-only', '--out', join(dir, 'r.pdf')], ['document', GOV, '--format', 'md', '--out', join(dir, 'doc')],
    ['export', GOV, '--format', 'json', '--out', join(dir, 'exports')], ['explore', GOV, '--out', join(dir, 'e.html')], ['render', GOV, '--out', join(dir, 'site', 'index.html')],
  ]) {
    const r = cli([...args, ...none]);
    assert.equal(r.status, 3, `${args[0]}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /^spartanatlas: No resource matches that selection\.\n$/, args[0]);
    assert.equal(r.stdout, '');
  }
  const config = join(dir, 'c.json');
  writeFileSync(config, JSON.stringify({ schema: 'spartanatlas.config/v1', output: join(dir, 'runs'), diagrams: false, reports: ['summary'], exports: [], pdf: false }));
  const run = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'run', GOV, '--config', config, ...none], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 3, run.stderr);
  assert.match(run.stderr, /\[SA_SELECTION_EMPTY\]/);
  assert.deepEqual(filesUnder(dir).map((f) => f.slice(dir.length + 1)), ['c.json'], 'nothing was written');
  // Commands that list: exit 0 and one line.
  const found = cli(['findings', GOV, ...none]);
  assert.equal(found.status, 0, found.stderr);
  assert.match(found.stdout, /^No resource matches that selection\.\n0 finding\(s\)\./);
  const json = cli(['findings', GOV, ...none, '--json']);
  assert.equal(json.status, 0);
  assert.deepEqual(JSON.parse(json.stdout), []);
  assert.equal(json.stderr, 'spartanatlas: No resource matches that selection.\n');
  const search = cli(['search', GOV, ...none]);
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stdout, /^No resource matches that selection\.\n0 resource\(s\) match/, 'search says it as findings does');
  const searchJson = cli(['search', GOV, ...none, '--json']);
  assert.deepEqual(JSON.parse(searchJson.stdout), []);
  assert.equal(searchJson.stderr, 'spartanatlas: No resource matches that selection.\n');
  // A selection that holds resources, none of which matches the text: an ordinary empty answer, without the line.
  const noHit = cli(['search', GOV, 'zzzz-no-such-text', '--resource-group', 'rg-prod-web']);
  assert.equal(noHit.status, 0, noHit.stderr);
  assert.equal(noHit.stdout, '0 resource(s) match.\n');
  // A name the inventory does not have is a mistake, not an empty answer: exit 3 for every command.
  for (const command of ['findings', 'search', 'export', 'explore']) {
    const r = cli([command, GOV, '--resource-group', 'rg-nope', '--out', join(dir, 'x')].slice(0, command === 'findings' || command === 'search' ? 4 : 6));
    assert.equal(r.status, 3, `${command}\n${r.stderr}`);
    assert.match(r.stderr, /Resource group "rg-nope" is not in this inventory/);
  }
}));
