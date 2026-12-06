// Scale, end to end through the command line: a fictional estate with a realistic mix
// (scripts/make-scale-inventory.mjs) is written to a temporary folder and taken through
// the commands a real run uses. 1,000 resources run with `npm test`; 10,000 only with
// SPARTANATLAS_SLOW_TESTS=1 (`npm run test:slow`). 50,000 is a bench run, not a test:
// `npm run bench`, docs/performance.md.
//
// What is asserted is that every step completes and that the counts are right: nothing
// dropped, nothing counted twice, a cap said in words. The time limits are generous on
// purpose; they catch a step that has become quadratic, not an ordinary slow machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeScaleInventory } from '../scripts/make-scale-inventory.mjs';
import { readZipEntries } from '../src/util/zip.mjs';
import { detailTableOf } from '../src/providers/azure/detail.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const SLOW = process.env.SPARTANATLAS_SLOW_TESTS === '1';

const temp = (t) => { const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-scale-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

function cli(t, cwd, args, { limitMs }) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: limitMs, maxBuffer: 1024 * 1024 * 1024 });
  const ms = Date.now() - started;
  t.diagnostic(`${args[0]}${args.includes('--format') ? ` ${args[args.indexOf('--format') + 1]}` : ''}: ${ms} ms`);
  assert.equal(r.error, undefined, `${args[0]} did not finish within ${limitMs} ms`);
  assert.equal(r.status, 0, `${args.join(' ')} ended with ${r.status}: ${String(r.stderr).slice(-600)}`);
  return r;
}

const lower = (s) => String(s).toLowerCase();

/** The numbers the outputs must agree with, counted from the inventory itself. */
function truth(inventory, later) {
  const subnets = inventory.resources.filter((r) => r.type === 'microsoft.network/virtualnetworks').reduce((n, r) => n + (r.properties.subnets ?? []).length, 0);
  const before = new Map(inventory.resources.map((r) => [lower(r.id), r]));
  const after = new Map(later.resources.map((r) => [lower(r.id), r]));
  return {
    records: inventory.resources.length,
    nodes: inventory.resources.length + subnets,
    children: inventory.resources.filter((r) => detailTableOf(r.type)).length,
    groups: inventory.containers.resourceGroups.length,
    usedGroups: new Set(inventory.resources.map((r) => lower(`${r.subscriptionId}/${r.resourceGroup}`))).size,
    accounts: inventory.containers.subscriptions.length,
    roleAssignments: inventory.governance.roleAssignments.length,
    reported: inventory.governance.advisor.length + inventory.governance.policy.length + inventory.governance.security.length,
    costRows: inventory.cost.resources.length,
    added: [...after.keys()].filter((id) => !before.has(id)).length,
    removed: [...before.keys()].filter((id) => !after.has(id)).length,
    modified: [...after].filter(([id, r]) => before.has(id) && JSON.stringify(r) !== JSON.stringify(before.get(id))).length,
  };
}

/** Rows of the worksheet with this name, counted in the .xlsx itself. */
function sheetRows(xlsx, name) {
  const zip = readZipEntries(xlsx);
  const workbook = zip.read('xl/workbook.xml').toString('utf8');
  const sheets = [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]);
  const at = sheets.indexOf(name);
  assert.notEqual(at, -1, `the workbook has a sheet named ${name} (it has: ${sheets.join(', ')})`);
  const xml = zip.read(`xl/worksheets/sheet${at + 1}.xml`).toString('utf8');
  return (xml.match(/<row /g) ?? []).length;
}

function scaleRun(t, count, limits) {
  const dir = temp(t);
  const inventory = makeScaleInventory({ count });
  const later = makeScaleInventory({ count, changed: 5 });
  const want = truth(inventory, later);
  assert.equal(want.records, count, 'the generator writes exactly the number asked for');
  assert.deepEqual(makeScaleInventory({ count }), inventory, 'the same seed gives the same inventory');
  const inv = join(dir, 'inventory.json');
  const laterPath = join(dir, 'inventory-later.json');
  writeFileSync(inv, JSON.stringify(inventory, null, 1));
  writeFileSync(laterPath, JSON.stringify(later, null, 1));
  t.diagnostic(`${count} resources, ${want.groups} resource groups, ${want.accounts} subscriptions, ${(statSync(inv).size / 1e6).toFixed(1)} MB of JSON`);

  // run: every report, three exports and a snapshot, diagrams off (they are the slow part by design).
  const config = join(dir, 'spartanatlas.config.json');
  writeFileSync(config, JSON.stringify({ schema: 'spartanatlas.config/v1', output: join(dir, 'runs'), snapshots: { store: join(dir, 'store') }, diagrams: false, reports: ['all'], exports: ['xlsx', 'csv', 'json'], pdf: false }));
  cli(t, dir, ['run', inv, '--config', config], { limitMs: limits.run });
  const runDir = join(dir, 'runs', readdirSync(join(dir, 'runs')).find((n) => existsSync(join(dir, 'runs', n, 'run.json'))));
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  assert.equal(run.status, 'ok');
  // E1: child records (this inventory's private DNS record sets) are counted apart from resources in run.json, as everywhere; together they are every node.
  assert.equal(run.inventory.resources + (run.inventory.childRecords ?? 0), want.nodes, 'run.json counts every resource and every subnet');
  assert.ok((run.inventory.childRecords ?? 0) > 0 && run.inventory.resources > 900, 'the two numbers are reported apart');
  const steps = Object.fromEntries(run.steps.map((s) => [s.id, s.status]));
  for (const id of ['report:details', 'report:summary', 'report:governance', 'report:audit', 'report:network', 'report:cost', 'export', 'snapshot']) assert.equal(steps[id], 'ok', id);
  assert.equal(steps.diagrams, 'skipped');

  // The exports hold every resource: the structured JSON, the workbook and the CSV agree with the inventory.
  const exported = JSON.parse(readFileSync(join(runDir, 'exports', 'inventory.json'), 'utf8'));
  const rows = (name) => exported.tables.find((x) => x.name === name)?.rows.length;
  assert.equal(exported.graph.nodes.length, want.nodes);
  assert.equal(exported.graph.nodes.filter((n) => n.status !== 'resolved').length, 0, 'every reference in the estate resolves');
  assert.equal(rows('Resources'), want.nodes);
  assert.equal(rows('Role assignments'), want.roleAssignments);
  assert.equal(rows('Resource groups'), want.groups);
  assert.equal(rows('Cost'), want.costRows);
  assert.equal(exported.graph.findings.filter((f) => f.source !== 'spartanatlas').length, want.reported, 'every finding that Advisor, Policy and Defender for Cloud reported is kept');
  const xlsx = readFileSync(join(runDir, 'exports', 'inventory.xlsx'));
  // The header rows above a table are few and the same on every sheet: compare two sheets to cancel them out.
  assert.equal(sheetRows(xlsx, 'Resources') - sheetRows(xlsx, 'Resource groups'), want.nodes - want.groups, 'the workbook lists every resource');
  const csvDir = join(runDir, 'exports', 'csv');
  const csvFile = readdirSync(csvDir).find((n) => /resources\.csv$/i.test(n) && !/group/i.test(n));
  assert.ok(csvFile, 'a resources CSV is written');
  const csvIds = new Set(readFileSync(join(csvDir, csvFile), 'utf8').match(/\/subscriptions\/[^",\r\n]+/g).map(lower));
  for (const r of [inventory.resources[0], inventory.resources[Math.floor(count / 2)], inventory.resources[count - 1]]) assert.ok(csvIds.has(lower(r.id)), `the CSV lists ${r.name}`);

  // The reports say how many resources they cover, and the details report has one entry per resource.
  const summary = readFileSync(join(runDir, 'reports', 'summary.html'), 'utf8');
  assert.ok(summary.includes(`${want.nodes - want.children} resources and ${want.children} child records in ${want.usedGroups} resource groups across ${want.accounts} subscriptions`), 'the summary counts resources, child records, resource groups and subscriptions');
  for (const name of ['summary', 'governance', 'audit', 'network', 'cost', 'details']) assert.match(readFileSync(join(runDir, 'reports', `${name}.html`), 'utf8'), /<\/html>\s*$/, `${name}.html is complete`);

  // The explorer embeds every resource and every link.
  cli(t, dir, ['explore', inv, '--out', join(dir, 'explore.html')], { limitMs: limits.step });
  const explorer = readFileSync(join(dir, 'explore.html'), 'utf8');
  const data = JSON.parse(explorer.match(/<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/)[1]);
  const embedded = Object.values(data).filter(Array.isArray).map((a) => a.length);
  assert.ok(embedded.includes(want.nodes), `the explorer embeds ${want.nodes} resources (lists of ${embedded.join(', ')})`);

  // Search, findings and access answer for the whole estate.
  const all = JSON.parse(cli(t, dir, ['search', inv, '--json'], { limitMs: limits.step }).stdout);
  assert.equal(all.length, want.nodes);
  const vms = JSON.parse(cli(t, dir, ['search', inv, '--kind', 'microsoft.compute/virtualmachines', '--json'], { limitMs: limits.step }).stdout);
  assert.equal(vms.length, inventory.resources.filter((r) => r.type === 'microsoft.compute/virtualmachines').length);
  const findings = JSON.parse(cli(t, dir, ['findings', inv, '--json'], { limitMs: limits.step }).stdout);
  assert.equal(findings.filter((f) => f.source !== 'spartanatlas').length, want.reported, 'findings lists every reported finding');
  const hub = cli(t, dir, ['trace', inv, 'vnet-mf-hub'], { limitMs: limits.step }).stdout;
  assert.match(hub, /vnet-mf-hub/);
  assert.match(cli(t, dir, ['access', inv], { limitMs: limits.step }).stdout, new RegExp(`${want.roleAssignments} role assignment`));

  // The comparison finds exactly what was changed.
  const diff = JSON.parse(cli(t, dir, ['diff', inv, laterPath, '--json'], { limitMs: limits.step }).stdout);
  assert.equal(diff.summary.resources.added, want.added);
  assert.equal(diff.summary.resources.removed, want.removed);
  assert.equal(diff.summary.resources.modified, want.modified);
  assert.equal(diff.summary.resources.unchanged, want.nodes - want.removed - want.modified);

  // The diagram files and the Word document: complete, and when a table is cut the file says so.
  cli(t, dir, ['export', inv, '--format', 'drawio,vsdx,docx,svg', '--out', join(dir, 'export')], { limitMs: limits.export });
  const drawio = readFileSync(join(dir, 'export', 'inventory.drawio'), 'utf8');
  assert.match(drawio, /<\/mxfile>\s*$/);
  assert.ok(readZipEntries(readFileSync(join(dir, 'export', 'inventory.vsdx'))).names().includes('visio/document.xml'));
  assert.ok(readZipEntries(readFileSync(join(dir, 'export', 'inventory.docx'))).names().includes('word/document.xml'));

  cli(t, dir, ['document', inv, '--profile', 'full', '--format', 'html,md', '--out', join(dir, 'document')], { limitMs: limits.export });
  const md = readFileSync(join(dir, 'document', readdirSync(join(dir, 'document')).find((n) => n.endsWith('.md'))), 'utf8');
  assert.ok(md.length > 10000);
  return { dir, want };
}

test('1,000 resources end to end through the command line: every step completes and the counts are right', { timeout: 600_000 }, (t) => {
  scaleRun(t, 1000, { run: 300_000, step: 120_000, export: 180_000 });
});

test('10,000 resources end to end through the command line (slow)', { timeout: 3_600_000, skip: SLOW ? false : 'set SPARTANATLAS_SLOW_TESTS=1 (npm run test:slow)' }, (t) => {
  scaleRun(t, 10000, { run: 1_500_000, step: 600_000, export: 900_000 });
});

// ---- the pieces that make large inventories work -------------------------------------------

test('writeJsonFile writes exactly what JSON.stringify(value, null, 2) gives', async (t) => {
  const { writeJsonFile, jsonPieces } = await import('../src/util/json-write.mjs');
  const dir = temp(t);
  const cases = [null, 1, 'a\nb', [], {}, [[]], [{}], { a: undefined }, { a: undefined, b: 1 }, [undefined, () => 1, 2], { a: { b: { c: { d: { e: [1, { f: 'x\ny' }] } } } } },
    { d: new Date(0), n: [new Date(0)] }, { a: [[], {}, [[]], [[[[1]]]]], '': { '"q"': 1 } }, { a: { b: {} }, c: { d: { e: undefined } } }, { x: NaN, y: Infinity }, { t: { toJSON() { return undefined; } }, u: [{ toJSON() { return undefined; } }] },
    makeScaleInventory({ count: 100 })];
  for (const [i, value] of cases.entries()) {
    assert.equal([...jsonPieces(value)].join(''), JSON.stringify(value, null, 2), `case ${i}`);
    const file = join(dir, `${i}.json`);
    writeJsonFile(file, value);
    assert.equal(readFileSync(file, 'utf8'), `${JSON.stringify(value, null, 2)}\n`, `case ${i}, written`);
  }
});

test('line numbers are found on demand and are those of a full walk', async () => {
  const { parseWithLines, pointerFrom } = await import('../src/util/json-locate.mjs');
  const inventory = makeScaleInventory({ count: 100 });
  inventory.resources[3].tags['odd/key~name'] = 'x';
  inventory.resources[4].properties['say "hi"\\'] = { deep: [1, [2, { three: null }]] };
  const text = JSON.stringify(inventory, null, 2).replace('"resources": [', '"resources":\n\n [').replace('"tags": {', '"tags":\n{');
  const { value, lines } = parseWithLines(text);
  assert.deepEqual(value, JSON.parse(text));
  const rows = text.split('\n');
  let checked = 0;
  // Every value, by its pointer: the line it starts on holds its name (or, in a list, the value itself).
  const walk = (v, tokens) => {
    const line = lines.get(pointerFrom(tokens));
    assert.ok(Number.isInteger(line) && line >= 1 && line <= rows.length, pointerFrom(tokens));
    const last = tokens[tokens.length - 1];
    const own = v !== null && typeof v === 'object' ? (Array.isArray(v) ? '[' : '{') : JSON.stringify(v);
    if (typeof last === 'string') assert.ok(rows[line - 1].includes(own) && (rows[line - 1].includes(JSON.stringify(last)) || rows[line - 2].includes(JSON.stringify(last)) || rows[line - 3].includes(JSON.stringify(last))), `${pointerFrom(tokens)} is on line ${line}`);
    else if (tokens.length) assert.ok(rows[line - 1].trimStart().startsWith(own), `${pointerFrom(tokens)} is on line ${line}`);
    checked++;
    if (v !== null && typeof v === 'object') for (const [k, child] of Array.isArray(v) ? v.entries() : Object.entries(v)) walk(child, [...tokens, k]);
  };
  walk(value, []);
  assert.ok(checked > 3000, `${checked} pointers checked`);
  // Asked again in another order, and for what is not there.
  assert.equal(lines.get('/resources/99/id'), lines.get('/resources/99') + 1);
  assert.equal(lines.get('/resources/0/id'), lines.get('/resources/0') + 1);
  for (const missing of ['/nope', '/resources/100', '/resources/01', '/resources/0/nope/deeper', '/format/x', 'resources']) assert.equal(lines.get(missing), undefined, missing);
  // A repeated name: the last one counts, as for JSON.parse.
  assert.equal(parseWithLines('{"a":1,\n"a":\n{"b":2}}').lines.get('/a/b'), 3);
});

test('a very large output is named in plain words, never cut', async (t) => {
  const { largeFileNote, tooLargeMessage, SIZE_NOTES } = await import('../src/cli/size-guard.mjs');
  let caught;
  try { 'x'.repeat(2 ** 30); } catch (err) { caught = err; }
  assert.ok(caught instanceof RangeError, 'the engine refuses a text of a billion characters');
  const message = tooLargeMessage(caught, 'report');
  assert.match(message, /too large to write as one file/);
  assert.match(message, /Nothing was cut/);
  assert.match(message, /--account, --group, --resource or --tag/);
  assert.equal(tooLargeMessage(new Error('Invalid string length')), null, 'only the engine\'s own error');
  assert.equal(tooLargeMessage(new RangeError('Maximum call stack size exceeded')), null);

  const dir = temp(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, 'small');
  assert.equal(largeFileNote(file, 'html'), null);
  assert.equal(largeFileNote(join(dir, 'missing.html'), 'html'), null);
  writeFileSync(file, Buffer.alloc(SIZE_NOTES.html.slow));
  assert.match(largeFileNote(file, 'html'), /This page is 50 MB\. A browser needs a while to open it/);
  assert.match(largeFileNote(file, 'drawio'), /This file is 50 MB\. draw\.io needs a while to open it/);
  assert.doesNotMatch(largeFileNote(file, 'html'), /nowrap|<|>/);
});

test('atlas views: more groups than the page limit is said, not silent', async (t) => {
  const { writeAtlasDiagrams, PAGE_LIMITS } = await import('../src/cli/diagrams.mjs');
  const { normalizeAzureInventory } = await import('../src/providers/azure/normalize.mjs');
  const inventory = makeScaleInventory({ count: 200 });
  const graph = normalizeAzureInventory(JSON.stringify(inventory), { sourcePath: 'memory.json' });
  const dir = temp(t);
  const groups = graph.groups.filter((g) => g.members.length);
  const limit = PAGE_LIMITS.groups;
  PAGE_LIMITS.groups = 3;
  t.after(() => { PAGE_LIMITS.groups = limit; });
  const fail = (m) => { throw new Error(m); };
  const r = writeAtlasDiagrams({ graph, inventory, dir, backLink: { href: 'index.html', label: 'Index' }, values: {}, ctx: { fail, generator: 'test', brandUri: () => null }, headline: new Map(), facts: new Map(), detailsHref: () => null, diagramHref: () => null, groupPages: groups.map((group, i) => ({ group, slug: `g${i}` })), groupDir: dir, groupDetailsHref: () => null });
  assert.equal(r.groupHref.size, 3);
  assert.ok(r.lines.some((l) => l.includes(`the first 3 of ${groups.length} were written`)), r.lines.join('\n'));
});

// ---- the details of a large inventory: one page per group and an index ----------------------

/** Every relative link of a page, without the part after "#". */
const linksOf = (html) => [...html.matchAll(/href="([^"#][^"]*)"/g)].map((m) => m[1].replace(/#.*$/, '')).filter((h) => !/^(data:|mailto:)/.test(h));
const CSP = /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/;
const noNetwork = (html, name) => assert.ok(!/(?:src|href)="(?:https?:)?\/\//.test(html), `${name} loads nothing from the network`);

test('report details: above the threshold it is an index and one page per group; below it, the single page as before', async (t) => {
  const { SPLIT_RESOURCES, splitDecision } = await import('../src/cli/details-split.mjs');
  const { normalizeAzureInventory } = await import('../src/providers/azure/normalize.mjs');
  const dir = temp(t);
  const big = makeScaleInventory({ count: 2400 });
  const small = makeScaleInventory({ count: 300 });
  writeFileSync(join(dir, 'big.json'), JSON.stringify(big));
  writeFileSync(join(dir, 'small.json'), JSON.stringify(small));
  const bigGraph = normalizeAzureInventory(JSON.stringify(big), { sourcePath: 'big.json' });
  const smallGraph = normalizeAzureInventory(JSON.stringify(small), { sourcePath: 'small.json' });
  const resolved = bigGraph.nodes.filter((n) => n.status === 'resolved').length;
  assert.ok(resolved > SPLIT_RESOURCES, `${resolved} resources are over the threshold of ${SPLIT_RESOURCES}`);

  // The decision, with its reason in words.
  assert.equal(splitDecision(bigGraph, 'auto').split, true);
  assert.match(splitDecision(bigGraph, 'auto').reason, new RegExp(`more than ${SPLIT_RESOURCES} on one page`));
  assert.equal(splitDecision(bigGraph, 'never').split, false);
  assert.equal(splitDecision(smallGraph, 'auto').split, false);
  assert.equal(splitDecision(smallGraph, 'always').split, true);
  const oneGroup = { ...smallGraph, groups: smallGraph.groups.filter((g) => g.members.length).slice(0, 1) };
  assert.equal(splitDecision(oneGroup, 'always').split, false, 'one group is never split');

  // Above the threshold: the file named is the index, the pages are in the folder beside it.
  const r = cli(t, dir, ['report', 'big.json', '--html-only', '--out', 'out/details.pdf'], { limitMs: 120000 });
  const groups = bigGraph.groups.filter((g) => g.members.length);
  assert.ok(r.stdout.includes(`Wrote out/details.html and ${groups.length} pages in out/details-groups/`), r.stdout);
  assert.match(r.stdout, /Split into \d+ pages, one per resource group, with this page as the index: .* are more than 2000 on one page, which is slow or impossible to open \(--split never writes the single page\)\./);
  const index = readFileSync(join(dir, 'out', 'details.html'), 'utf8');
  assert.match(index, CSP);
  noNetwork(index, 'the index');
  assert.ok(index.length < 2 * 1024 * 1024, 'the index is small');
  const files = readdirSync(join(dir, 'out', 'details-groups'));
  assert.equal(files.length, groups.length);
  const linked = linksOf(index).filter((h) => h.startsWith('details-groups/'));
  assert.deepEqual([...linked].sort(), files.map((f) => `details-groups/${f}`).sort(), 'the index links every page, and only pages that exist');
  for (const g of groups) assert.ok(index.includes(`>${g.name}</a>`), `${g.name} is listed`);
  // Every resource has its section on exactly one page; nothing is dropped and nothing is twice.
  let sections = 0;
  for (const f of files) {
    const page = readFileSync(join(dir, 'out', 'details-groups', f), 'utf8');
    assert.match(page, CSP);
    noNetwork(page, f);
    assert.ok(page.includes('href="../details.html"'), `${f} links back to the index`);
    for (const h of linksOf(page)) assert.ok(existsSync(join(dir, 'out', 'details-groups', h)), `${f}: ${h} exists`);
    sections += (page.match(/<section class="resource/g) ?? []).length;
  }
  const single = cli(t, dir, ['report', 'big.json', '--html-only', '--split', 'never', '--out', 'never/details.pdf'], { limitMs: 120000 });
  assert.ok(!single.stdout.includes('Split into'), 'not split when told not to');
  assert.ok(!existsSync(join(dir, 'never', 'details-groups')));
  const whole = readFileSync(join(dir, 'never', 'details.html'), 'utf8');
  assert.equal(sections, (whole.match(/<section class="resource/g) ?? []).length, 'the pages together hold the sections of the single page');
  assert.ok(sections > 2000, `${sections} resource sections`);

  // Below the threshold nothing changes: the same bytes with and without the option.
  cli(t, dir, ['report', 'small.json', '--html-only', '--out', 'a/details.pdf'], { limitMs: 60000 });
  cli(t, dir, ['report', 'small.json', '--html-only', '--split', 'never', '--out', 'b/details.pdf'], { limitMs: 60000 });
  assert.ok(readFileSync(join(dir, 'a', 'details.html')).equals(readFileSync(join(dir, 'b', 'details.html'))), 'below the threshold the single page is written, byte for byte');
  assert.ok(!existsSync(join(dir, 'a', 'details-groups')));

  // A wrong value is a usage error. Exit code 1, as for every usage error of an ordinary command (decision of the
  // Chief Architect, final CLI pass): this used to expect 2, which only run, config, schedule and serve use for usage.
  const bad = spawnSync(process.execPath, [BIN, 'report', 'small.json', '--split', 'sometimes'], { cwd: dir, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--split must be one of: auto, always, never\./);
});

test('report details, split: same-named groups in two subscriptions and a Windows device name get their own files', async (t) => {
  const dir = temp(t);
  const inventory = makeScaleInventory({ count: 120 });
  // The largest group, copied into another subscription under the same name; another group renamed to a Windows device name.
  const count = new Map();
  for (const r of inventory.resources) count.set(`${r.subscriptionId}|${r.resourceGroup}`, (count.get(`${r.subscriptionId}|${r.resourceGroup}`) ?? 0) + 1);
  const ordered = [...count].sort((a, b) => b[1] - a[1]).map(([k]) => k.split('|'));
  const [subA, shared] = ordered[0];
  const subB = inventory.resources.map((r) => r.subscriptionId).find((s) => s !== subA);
  const copies = JSON.parse(JSON.stringify(inventory.resources.filter((r) => r.subscriptionId === subA && r.resourceGroup === shared)).replaceAll(subA, subB));
  const device = ordered.find(([sub, name]) => name !== shared && sub === subA)[1];
  const text = JSON.stringify({ ...inventory, resources: [...inventory.resources, ...copies] }).replaceAll(device, 'CON');
  writeFileSync(join(dir, 'twin.json'), text);
  const r = cli(t, dir, ['report', 'twin.json', '--html-only', '--split', 'always', '--out', 'out/details.pdf'], { limitMs: 60000 });
  assert.match(r.stdout, /with this page as the index: --split always was given\./);
  const files = readdirSync(join(dir, 'out', 'details-groups'));
  const slug = shared.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  assert.ok(files.includes(`${slug}.html`) && files.includes(`${slug}-2.html`), `two files for the two groups named ${shared}: ${files.join(', ')}`);
  assert.ok(files.includes('group-con.html') && !files.includes('con.html'), 'a Windows device name is not a file name');
  const index = readFileSync(join(dir, 'out', 'details.html'), 'utf8');
  for (const h of linksOf(index).filter((x) => x.startsWith('details-groups/'))) assert.ok(existsSync(join(dir, 'out', h)), `${h} exists`);
  assert.equal((index.match(new RegExp(`>${shared}</a>`, 'g')) ?? []).length, 2, 'both groups are listed');
  assert.match(index, /<th scope="col">Subscription<\/th>/, 'with the subscription that tells them apart');
});

// ---- render --no-classic ---------------------------------------------------------------------

test('render --no-classic: atlas views, details, explorer and index, no architecture diagrams and no word of a refusal', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'inv.json'), JSON.stringify(makeScaleInventory({ count: 300 })));
  const r = cli(t, dir, ['render', 'inv.json', '--no-classic', '--out', 'site/index.html'], { limitMs: 60000 });
  assert.match(r.stdout, /Wrote site\/index\.html and the pages of \d+ resource groups in site\/groups\/ \(architecture diagrams left out: --no-classic\)/);
  assert.ok(!/could not be laid out/.test(r.stdout + r.stderr), 'nothing was attempted, so nothing is reported as refused');
  const index = readFileSync(join(dir, 'site', 'index.html'), 'utf8');
  assert.ok(!index.includes('could not be laid out') && !index.includes('architecture diagram not drawn'));
  const groupFiles = readdirSync(join(dir, 'site', 'groups'));
  const atlas = groupFiles.filter((f) => f.endsWith('.atlas.html'));
  const details = groupFiles.filter((f) => f.endsWith('.details.html'));
  assert.ok(atlas.length > 5 && atlas.length === details.length, `${atlas.length} atlas views and ${details.length} details pages`);
  assert.deepEqual(groupFiles.filter((f) => !f.endsWith('.atlas.html') && !f.endsWith('.details.html')), [], 'no architecture diagram, graph or layout input per group');
  for (const f of ['details.html', 'explore.html', 'summary.html', 'atlas-overview.html', 'index.graph.json']) assert.ok(existsSync(join(dir, 'site', f)), `${f} was written`);
  // Every group on the index leads to its atlas view, and every link on the index resolves.
  for (const a of atlas) assert.ok(index.includes(`<a href="groups/${a}">`), `the index links ${a}`);
  for (const h of linksOf(index)) assert.ok(existsSync(join(dir, 'site', h)), `index: ${h} exists`);
  // A group's details page goes back to its atlas view, and that page exists.
  const page = readFileSync(join(dir, 'site', 'groups', details[0]), 'utf8');
  assert.ok(page.includes(`href="${details[0].replace('.details.html', '.atlas.html')}"`));
  for (const h of linksOf(page)) assert.ok(existsSync(join(dir, 'site', 'groups', h)), `${details[0]}: ${h} exists`);

  // One group: an index in place of the diagram, with the atlas view.
  const one = cli(t, dir, ['render', join(ROOT, 'examples', 'azure-vm-subnet', 'inventory.json'), '--no-classic', '--out', 'one/demo.html'], { limitMs: 60000 });
  assert.match(one.stdout, /Wrote one\/demo\.html \(an index: the architecture diagram was left out, --no-classic\)/);
  assert.equal(one.stderr, '');
  const oneIndex = readFileSync(join(dir, 'one', 'demo.html'), 'utf8');
  assert.ok(oneIndex.includes('href="demo.atlas.html"') && !oneIndex.includes('could not be laid out'));
  assert.ok(!existsSync(join(dir, 'one', 'demo.archify.json')));

  // With --no-atlas there would be nothing to draw: a usage error, before anything is written.
  // Exit code 1, as for every usage error of an ordinary command (decision of the Chief Architect, final CLI pass; it was 2).
  const both = spawnSync(process.execPath, [BIN, 'render', 'inv.json', '--no-classic', '--no-atlas', '--out', 'both/index.html'], { cwd: dir, encoding: 'utf8' });
  assert.equal(both.status, 1);
  assert.match(both.stderr, /--no-classic and --no-atlas together leave no diagram to write/);
  assert.ok(!existsSync(join(dir, 'both')));
});

test('run: "classic": false in the configuration leaves the architecture diagrams out of the diagrams step', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'inv.json'), JSON.stringify(makeScaleInventory({ count: 150 })));
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ schema: 'spartanatlas.config/v1', output: 'runs', diagrams: true, classic: false, reports: [], exports: [], pdf: false }));
  cli(t, dir, ['run', 'inv.json', '--config', 'c.json'], { limitMs: 120000 });
  const runDir = join(dir, 'runs', readdirSync(join(dir, 'runs')).find((n) => existsSync(join(dir, 'runs', n, 'run.json'))));
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  assert.equal(run.settings.classic, false);
  const step = run.steps.find((s) => s.id === 'diagrams');
  assert.equal(step.status, 'ok');
  assert.ok(step.outputs.some((f) => /^diagrams\/groups\/.*\.atlas\.html$/.test(f.path)));
  assert.ok(!step.outputs.some((f) => /^diagrams\/groups\/[^.]+\.html$/.test(f.path)), 'no architecture diagram was written');
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ schema: 'spartanatlas.config/v1', classic: 'no' }));
  const checked = spawnSync(process.execPath, [BIN, 'config', 'validate', '--config', 'bad.json'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(checked.status, 0);
  assert.match(checked.stdout + checked.stderr, /classic/);
});
