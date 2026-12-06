// The command line, end to end: every command is run as a user would run it, into
// a temporary folder, and its exit code, files and key content are checked.
// Only fictional data is used (examples/, test/fixtures and inventories built here).
// Nothing here needs a browser (--html-only) or contacts any service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGraph } from '../src/graph/graph.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { dependenciesOf, blastRadius, tracePath } from '../src/analysis/trace.mjs';
import { archifyPath } from '../src/render/archify.mjs';
import { readZipEntries } from '../src/util/zip.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join('examples', 'azure-governance', 'inventory.json');
const BASELINE = join('examples', 'azure-governance', 'baseline.json');
const SUBSCRIPTION = join('examples', 'azure-subscription', 'inventory.json');
const VM_SUBNET = join('examples', 'azure-vm-subnet', 'inventory.json');
const ENTERPRISE = join('examples', 'azure-enterprise', 'inventory.json');
const EMPTY = join('test', 'fixtures', 'empty-inventory.json');
const OLD_SAMPLES = [VM_SUBNET, SUBSCRIPTION, ENTERPRISE, join('test', 'fixtures', 'two-groups-inventory.json')];
const haveArchify = existsSync(archifyPath());
const NEEDS_ARCHIFY = { skip: !haveArchify && 'Archify not installed (npm run setup)', timeout: 900_000 };

// The governance sample as the library reads it. Counts in the assertions below come
// from here: the tests check that the command line agrees with the library, and do
// not have to change when the sample grows.
const G = normalizeAzureInventory(readFileSync(join(ROOT, GOV), 'utf8'), { sourcePath: GOV });
const RESOURCES = G.nodes.filter((n) => n.status === 'resolved').length;
const LINKS = G.edges.length;
const FINDINGS = G.findings.length;
const ROLES = G.permissions.length;
const GROUPS_WITH_RESOURCES = G.groups.filter((g) => g.members.length).length;
const nodeNamed = (name) => { const hits = G.nodes.filter((n) => n.name === name); assert.equal(hits.length, 1, name); return hits[0]; };
const picked = (selection) => { const r = selectGraph(G, selection); assert.deepEqual(r.problems, []); return r.graph; };
const count = (n, text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/#/g, String(n)));

/** Run the command line. Relative inventory paths are read from the repository root unless `cwd` is given. */
function cli(args, { cwd = ROOT } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 840_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
function ok(args, opts) {
  const r = cli(args, opts);
  assert.equal(r.status, 0, `spartanatlas ${args.join(' ')}\n${r.stderr}`);
  assert.equal(r.stderr, '', `spartanatlas ${args.join(' ')} wrote to stderr`);
  return r.stdout;
}
function fails(args, status, pattern, opts) {
  const r = cli(args, opts);
  assert.equal(r.status, status, `spartanatlas ${args.join(' ')} should exit ${status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, /^spartanatlas: /, 'a failure is reported on stderr with the program name');
  assert.match(r.stderr, pattern);
  return r;
}
function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-cli-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
function filesUnder(dir) {
  const out = [];
  const walk = (d) => { for (const name of readdirSync(d)) { const p = join(d, name); if (statSync(p).isDirectory()) walk(p); else out.push(p); } };
  walk(dir);
  return out.sort();
}
const rel = (dir, files) => files.map((f) => relative(dir, f).split('\\').join('/'));
const read = (...parts) => readFileSync(join(...parts), 'utf8');
const abs = (p) => join(ROOT, p);
const stripTags = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
/** One section of a report, found by the start of its heading text. */
const sectionOf = (html, heading) => {
  const at = html.search(new RegExp(`<h2[^>]*>${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(at >= 0, `the report has a "${heading}" section`);
  return html.slice(at, html.indexOf('</section>', at));
};
const explorerData = (html) => {
  const m = html.match(/<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/);
  assert.ok(m, 'the explorer embeds its data as JSON');
  return { raw: m[1], data: JSON.parse(m[1]) };
};

/** No element may load anything over the network, and scripts may not open a connection. Ordinary links (<a href>) are allowed. */
function assertOffline(html, name) {
  const diagram = /<div class="diagram-container"/.test(html);
  // Every page SpartanAtlas writes itself carries a policy that forbids loading anything.
  // (An Archify diagram is Archify's page; it is checked by the rules below.)
  if (!diagram) {
    const metas = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/g) ?? [];
    assert.equal(metas.length, 1, `${name} has one Content-Security-Policy`);
    const policy = metas[0].match(/content="([^"]*)"/)[1].split(';').map((d) => d.trim()).filter(Boolean).sort();
    const hasScript = /<script\b(?![^>]*type="application\/json")/.test(html);
    // A page may allow its one script by hash instead of 'unsafe-inline' (the network page's search box):
    // stricter, and the hash must be that of the script that is in the page.
    const hashed = policy.find((d) => /^script-src 'sha256-[A-Za-z0-9+/=]+'$/.test(d));
    if (hashed) {
      // A data block (type application/json) is not a script: it never runs and needs no hash.
      const scripts = [...html.matchAll(/<script\b(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)];
      assert.equal(scripts.length, 1, `${name}: a hash allows one script`);
      assert.equal(hashed, `script-src 'sha256-${createHash('sha256').update(scripts[0][1], 'utf8').digest('base64')}'`, `${name}: the hash is that of the script in the page`);
      assert.deepEqual(policy.filter((d) => d !== hashed), ["default-src 'none'", 'img-src data:', "style-src 'unsafe-inline'"], `${name}: policy`);
    } else assert.deepEqual(policy, ["default-src 'none'", 'img-src data:', ...(hasScript ? ["script-src 'a page with a script names it by hash, never unsafe-inline'"] : []), "style-src 'unsafe-inline'"], `${name}: policy`);
  }
  const tag = html.match(/<(script|img|link|iframe|frame|embed|object|source|video|audio|image|use|base|form|input|meta)\b[^>]*?\s(src|href|data|action|poster|srcset|xlink:href|formaction)\s*=\s*["']?\s*(https?:|ftp:|wss?:|\/\/)[^>]*>/i);
  assert.equal(tag, null, `${name} loads from the network: ${tag?.[0].slice(0, 200)}`);
  assert.doesNotMatch(html, /<meta[^>]+http-equiv\s*=\s*["']?refresh/i, `${name} redirects`);
  const css = (html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []).join('\n') + (html.match(/\sstyle\s*=\s*"[^"]*"/gi) ?? []).join('\n');
  assert.doesNotMatch(css, /@import|url\(\s*["']?\s*(https?:|\/\/)/i, `${name} has CSS that loads from the network`);
  const scripts = (html.match(/<script\b(?![^>]*type="application\/json")[^>]*>[\s\S]*?<\/script>/gi) ?? []).join('\n');
  // An Archify diagram draws its own SVG into an image to offer a PNG download: that reads a blob the page made itself.
  const call = scripts.match(diagram
    ? /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|\.src\s*=\s*["'`]https?:/
    : /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|\bimport\s*\(|new\s+Image\b|\.src\s*=\s*["'`]https?:/);
  assert.equal(call, null, `${name} has a script that can contact the network: ${call?.[0]}`);
}

// ---------------------------------------------------------------- help and usage

test('help, version and an unknown command', () => {
  const pkg = JSON.parse(read(ROOT, 'package.json'));
  assert.equal(ok(['--version']).trim(), pkg.version);
  const help = ok(['--help']);
  for (const command of ['render', 'explore', 'report', 'export', 'diff', 'search', 'trace', 'findings', 'graph', 'validate', 'doctor']) assert.match(help, new RegExp(`spartanatlas ${command}\\b`));
  for (const option of ['--subscription', '--resource-group', '--resource', '--tag name=value', '--html-only', '--plain-shapes', '--type details|summary|governance|audit|network|all', '--format xlsx,csv,drawio,vsdx,docx,svg,png,json|all']) assert.ok(help.includes(option), option);
  assert.match(help, /Nothing is sent anywhere/);
  assert.match(help, /look\s+like secrets[\s\S]*\b(page|report|export)/i, 'the help says how secrets are treated');
  assert.equal(ok([]), help, 'no command prints the usage');
  fails(['frobnicate'], 1, /unknown command "frobnicate"/);
});

// ---------------------------------------------------------------- report

test('report: each --type writes its own HTML report with its own content', () => withTemp((dir) => {
  const expected = {
    details: [/Azure resource report: management group mg-atlas, 2 subscriptions/, /vm-web-01/, /All properties|all properties/],
    summary: [/<title>Executive summary: management group mg-atlas, 2 subscriptions<\/title>/, /At a glance/, new RegExp(`${RESOURCES} resources in ${GROUPS_WITH_RESOURCES} resource groups across 2 subscriptions, connected by ${LINKS} links\\.`), /What was read/],
    governance: [/<title>Security and governance: /, /Possible exposure/, /Possibly unused resources/, /Role assignments/, /How to read this report/],
    audit: [/<title>IT audit evidence: /, /Inventory SHA-256/, /Scope and method/, count(RESOURCES, 'Resource inventory (#)'), count(ROLES, 'Access: role assignments (#)'), count(FINDINGS, 'Findings (#)'), count(LINKS, 'Relationships (#)')],
    network: [/<title>Network topology: /, /Virtual networks \(2\)/, /Peerings \(1\)/, /Public IP addresses \(5\)/, /Both networks state it/],
  };
  for (const [type, patterns] of Object.entries(expected)) {
    const pdf = join(dir, `${type}.pdf`);
    const stdout = ok(['report', GOV, '--type', type, '--html-only', '--out', pdf]);
    assert.match(stdout, new RegExp(`Wrote .*${type}\\.html`));
    // Group counts: report printed the groups with resources (6) while render printed all of them (7). Both now print the one shared count:
    // every group, then how many hold nothing.
    assert.ok(stdout.includes(`${RESOURCES} resources in ${GROUPS_WITH_RESOURCES + 1} resource group(s), 1 without resources; `), stdout);
    assert.match(stdout, /look\s+like secrets/i, 'the output says how secrets are treated');
    assert.ok(!existsSync(pdf), '--html-only writes no PDF');
    const html = read(dir, `${type}.html`);
    assert.match(html, /^<!DOCTYPE html>/i);
    for (const p of patterns) assert.match(html, p, `${type}: ${p}`);
    assertOffline(html, `${type} report`);
  }
  assert.deepEqual(rel(dir, filesUnder(dir)), ['audit.html', 'details.html', 'governance.html', 'network.html', 'summary.html']);
  // The audit report names the exact file it was produced from.
  const sha = createHash('sha256').update(readFileSync(abs(GOV))).digest('hex');
  const audit = read(dir, 'audit.html');
  assert.ok(audit.includes(`<code>${sha}</code>`), 'audit report carries the SHA-256 of the inventory file');
  assert.match(audit, /Inventory file<\/t[hd]>\s*<td[^>]*><code>inventory\.json<\/code>/);
}));

test('report: the default type is details, and --type all writes every report under out/reports/', () => withTemp((dir) => {
  const stdout = ok(['report', abs(GOV), '--type', 'all', '--html-only'], { cwd: dir });
  assert.deepEqual(rel(dir, filesUnder(dir)), [
    'out/reports/inventory-audit-report.html', 'out/reports/inventory-cost-report.html', 'out/reports/inventory-governance-report.html', 'out/reports/inventory-network-report.html',
    'out/reports/inventory-report.html', 'out/reports/inventory-summary-report.html',
  ]);
  // The governance sample has cost, so "all" includes the cost report, last.
  assert.deepEqual(stdout.trim().split('\n').slice(0, 6), [
    'Wrote out/reports/inventory-report.html', 'Wrote out/reports/inventory-summary-report.html', 'Wrote out/reports/inventory-governance-report.html',
    'Wrote out/reports/inventory-audit-report.html', 'Wrote out/reports/inventory-network-report.html', 'Wrote out/reports/inventory-cost-report.html',
  ]);
  const all = read(dir, 'out', 'reports', 'inventory-report.html');
  rmSync(join(dir, 'out'), { recursive: true });
  ok(['report', abs(GOV), '--html-only'], { cwd: dir });
  assert.deepEqual(rel(dir, filesUnder(dir)), ['out/reports/inventory-report.html']);
  assert.equal(read(dir, 'out', 'reports', 'inventory-report.html'), all, 'the same input gives the same details report');
  // --title replaces the generated title.
  ok(['report', abs(GOV), '--type', 'summary', '--html-only', '--title', 'Quarterly review'], { cwd: dir });
  assert.match(read(dir, 'out', 'reports', 'inventory-summary-report.html'), /<title>Quarterly review<\/title>/);
}));

test('report: failure paths', () => withTemp((dir) => {
  fails(['report', GOV, '--type', 'bogus', '--html-only', '--out', join(dir, 'x.pdf')], 1, /--type must be one of: details, summary, governance, audit, network, cost, all\./);
  fails(['report', GOV, '--type', 'all', '--html-only', '--out', join(dir, 'x.pdf')], 1, /--out names one file, so it cannot be used with --type all/);
  fails(['report', GOV, '--html-only', '--out', join(dir, 'x.html')], 1, /--out must end in \.pdf/);
  fails(['report', '--html-only'], 1, /report needs an inventory file/);
  fails(['report', join(dir, 'missing.json'), '--html-only'], 1, /Inventory not found: .*missing\.json/);
  writeFileSync(join(dir, 'broken.json'), '{ "format": ');
  fails(['report', join(dir, 'broken.json'), '--html-only', '--out', join(dir, 'x.pdf')], 1, /broken\.json is not valid JSON/);
  fails(['report', EMPTY, '--html-only', '--out', join(dir, 'x.pdf')], 3, /lists no resources, so there is nothing to report\./);
  assert.deepEqual(rel(dir, filesUnder(dir)), ['broken.json'], 'a failed report writes nothing');
}));

// ---------------------------------------------------------------- selection

test('selection: --resource-group, --subscription, --resource and --tag narrow a report and name the file', () => withTemp((dir) => {
  const run = (...sel) => ok(['report', abs(GOV), '--type', 'audit', '--html-only', ...sel], { cwd: dir });
  const page = (name) => read(dir, 'out', 'reports', name);
  const inventoryRows = (h) => sectionOf(h, 'Resource inventory');
  const context = (sel) => count(picked(sel).selection.context, 'plus # linked resource(s) outside the selection, shown for context');

  let out = run('--resource-group', 'rg-prod-web');
  assert.match(out, /Wrote out\/reports\/inventory-rg-prod-web-audit-report\.html/);
  assert.match(out, / in 1 resource group\(s\)/);
  assert.match(out, context({ group: 'rg-prod-web' }));
  let html = page('inventory-rg-prod-web-audit-report.html');
  assert.match(html, /<title>IT audit evidence: resource group rg-prod-web<\/title>/);
  assert.match(html, count(picked({ group: 'rg-prod-web' }).nodes.length, 'Resource inventory (#)'));
  assert.match(html, /vm-web-01/);
  assert.doesNotMatch(html, /vm-app-01|afw-hub|sql-prod-atlas/, 'resources of other groups that are not linked are left out');

  // A group name is matched without case.
  run('--resource-group', 'RG-PROD-WEB');
  assert.equal(inventoryRows(page('inventory-rg-prod-web-audit-report.html')), inventoryRows(html));

  // A subscription by name and by ID selects the same resources.
  out = run('--subscription', 'Atlas Outfitters Shared Services');
  assert.match(out, /Wrote out\/reports\/inventory-atlas-outfitters-shared-services-audit-report\.html/);
  assert.match(out, / in 2 resource group\(s\)/);
  const byName = page('inventory-atlas-outfitters-shared-services-audit-report.html');
  out = run('--subscription', '22222222-2222-2222-2222-222222222222');
  assert.match(out, /Wrote out\/reports\/inventory-22222222-2222-2222-2222-222222222222-audit-report\.html/);
  const byId = page('inventory-22222222-2222-2222-2222-222222222222-audit-report.html');
  assert.equal(inventoryRows(byId), inventoryRows(byName));
  assert.match(byName, /afw-hub/);
  assert.doesNotMatch(inventoryRows(byName), /vm-web-01/);

  // One resource, by name and by full ID.
  out = run('--resource', 'vm-web-01');
  assert.match(out, /Wrote out\/reports\/inventory-vm-web-01-audit-report\.html/);
  assert.match(out, context({ resource: 'vm-web-01' }));
  const one = page('inventory-vm-web-01-audit-report.html');
  assert.match(one, /<title>IT audit evidence: resource vm-web-01<\/title>/);
  run('--resource', nodeNamed('vm-web-01').nativeId);
  assert.equal(inventoryRows(page('inventory-vm-web-01-audit-report.html')), inventoryRows(one));
  assert.doesNotMatch(inventoryRows(one), /vm-web-02/);

  // Tags: name=value, repeatable, and combined with a group.
  out = run('--tag', 'owner=web-team');
  assert.match(out, /Wrote out\/reports\/inventory-tagged-audit-report\.html/);
  assert.match(out, / in 2 resource group\(s\)/);
  const tagged = page('inventory-tagged-audit-report.html');
  assert.match(tagged, /<title>IT audit evidence: tags owner=web-team<\/title>/);
  assert.match(tagged, count(picked({ tags: { owner: 'web-team' } }).nodes.length, 'Resource inventory (#)'));
  out = run('--tag', 'owner=web-team', '--resource-group', 'rg-prod-web');
  assert.match(out, /Wrote out\/reports\/inventory-rg-prod-web-tagged-audit-report\.html/);
  assert.match(out, / in 1 resource group\(s\)/);
  assert.match(page('inventory-rg-prod-web-tagged-audit-report.html'), count(picked({ tags: { owner: 'web-team' }, group: 'rg-prod-web' }).nodes.length, 'Resource inventory (#)'));
  run('--tag', 'owner=web-team', '--tag', 'env=prod');
  assert.equal(inventoryRows(page('inventory-tagged-audit-report.html')), inventoryRows(tagged), 'every resource of that owner is also env=prod');
  run('--tag', 'OWNER=Web-Team');
  assert.equal(inventoryRows(page('inventory-tagged-audit-report.html')), inventoryRows(tagged), 'tag names and values compare without case');
}));

test('selection: the resource count that report prints is the number of selected resources', () => withTemp((dir) => {
  // "N resources in M resource group(s)" followed by "plus K linked resource(s) outside the
  // selection": N is what was selected, and K comes on top of it.
  for (const [args, selection] of [
    [['--resource-group', 'rg-prod-web'], { group: 'rg-prod-web' }],
    [['--resource', 'vm-web-01'], { resource: 'vm-web-01' }],
    [['--subscription', 'Atlas Outfitters Shared Services'], { account: 'Atlas Outfitters Shared Services' }],
  ]) {
    const { selection: counts } = picked(selection);
    assert.ok(counts.context > 0);
    const out = ok(['report', GOV, '--type', 'summary', '--html-only', ...args, '--out', join(dir, 'x.pdf')]);
    assert.match(out, count(counts.context, 'plus # linked resource(s) outside the selection'));
    const printed = Number(out.match(/^ {2}(\d+) resources in \d+ resource group\(s\)/m)[1]);
    assert.equal(printed, counts.resources, `report ${args.join(' ')} selects ${counts.resources} resources and shows ${counts.context} more for context, but prints "${printed} resources"`);
  }
}));

test('selection: explore, export, findings and search honour it too', () => withTemp((dir) => {
  let out = ok(['explore', abs(GOV), '--resource-group', 'rg-prod-app'], { cwd: dir });
  assert.match(out, /Wrote out\/inventory-rg-prod-app\.explore\.html/);
  const { data } = explorerData(read(dir, 'out', 'inventory-rg-prod-app.explore.html'));
  assert.deepEqual(data.nodes.filter((n) => n.g === 'rg-prod-app').map((n) => n.n).sort(), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.ok(data.nodes.length > 3, 'linked resources outside the group come along for context');

  out = ok(['export', abs(GOV), '--resource-group', 'rg-prod-app', '--format', 'csv'], { cwd: dir });
  assert.match(out, /CSV files in out\/exports\/inventory-rg-prod-app\/csv\//);
  const resources = read(dir, 'out', 'exports', 'inventory-rg-prod-app', 'csv', 'inventory-rg-prod-app-resources.csv');
  assert.match(resources, /vm-app-01/);
  assert.doesNotMatch(resources, /vm-web-01|afw-hub/);

  const all = JSON.parse(ok(['findings', GOV, '--json']));
  const web = JSON.parse(ok(['findings', GOV, '--json', '--resource-group', 'rg-prod-web']));
  assert.equal(all.length, FINDINGS);
  assert.ok(web.length > 0 && web.length < all.length);
  assert.deepEqual(web.map((f) => f.id).sort(), picked({ group: 'rg-prod-web' }).findings.map((f) => f.id).sort());
  // A finding is on a resource of the group, or on a scope the group sits in (its subscription); never on another group's resource.
  assert.ok(web.every((f) => (f.node == null ? !/\/resourcegroups\/(?!rg-prod-web$)/i.test(f.target ?? '') : /\/resourcegroups\/rg-prod-web\//.test(f.node))), 'no finding of another group');
  assert.ok(web.some((f) => f.node != null));

  const hits = JSON.parse(ok(['search', GOV, '--json', '--subscription', '22222222-2222-2222-2222-222222222222']));
  assert.equal(hits.length, G.nodes.filter((n) => n.status === 'resolved' && n.scope.account === '22222222-2222-2222-2222-222222222222').length);
  assert.ok(hits.length > 0 && hits.every((h) => h.account === '22222222-2222-2222-2222-222222222222'));
  const tagged = JSON.parse(ok(['search', GOV, '--json', '--tag', 'owner=web-team']));
  assert.equal(tagged.length, picked({ tags: { owner: 'web-team' } }).selection.resources);
  assert.ok(tagged.length > 0 && tagged.every((h) => h.tags.owner === 'web-team'));
}));

test('selection: what matches nothing or is ambiguous exits with code 3 and says why', () => withTemp((dir) => {
  const twin = writeTwinInventory(dir);
  const out = ['--out', join(dir, 'x.pdf')];
  fails(['report', GOV, '--html-only', '--resource-group', 'rg-nope', ...out], 3, /Resource group "rg-nope" is not in this inventory\. Groups: rg-hub-monitor, rg-hub-network, rg-prod-app, rg-prod-data, rg-prod-network, rg-prod-sandbox, rg-prod-web\./);
  fails(['report', GOV, '--html-only', '--subscription', 'nope', ...out], 3, /No subscription has the ID or name "nope"\./);
  fails(['report', GOV, '--html-only', '--resource', 'vm-nope', ...out], 3, /No resource has the ID or name "vm-nope"\./);
  fails(['report', GOV, '--html-only', '--tag', 'owner=nobody', ...out], 3, /No resource matches that selection\./);
  // Each exists, but not together.
  fails(['report', GOV, '--html-only', '--resource-group', 'rg-prod-web', '--subscription', 'Atlas Outfitters Shared Services', ...out], 3, /No resource matches that selection\./);
  fails(['report', GOV, '--html-only', '--resource', 'vm-web-01', '--resource-group', 'rg-prod-app', ...out], 3, /No resource matches that selection\./);
  // Two problems are both reported.
  const both = fails(['report', GOV, '--html-only', '--resource-group', 'rg-nope', '--subscription', 'nope', ...out], 3, /No subscription has the ID or name "nope"\./);
  assert.match(both.stderr, /Resource group "rg-nope" is not in this inventory/);
  // The same name in two subscriptions: ask for the full ID, and list them.
  const ambiguous = fails(['report', twin, '--html-only', '--resource', 'vm-twin', ...out], 3, /2 resources are named "vm-twin"\. Give the full resource ID instead:/);
  assert.match(ambiguous.stderr, new RegExp(`/subscriptions/${TWIN_A}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`));
  assert.match(ambiguous.stderr, new RegExp(`/subscriptions/${TWIN_B}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`));
  // The full ID then works.
  assert.match(ok(['report', twin, '--html-only', '--resource', `/subscriptions/${TWIN_B}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`, ...out]), / in 1 resource group\(s\)/);
  assert.ok(read(dir, 'x.html').includes(`/subscriptions/${TWIN_B}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`));
  assert.ok(!read(dir, 'x.html').includes(`/subscriptions/${TWIN_A}/`), 'nothing of the other subscription');
  rmSync(join(dir, 'x.html'));

  // Every command that takes a selection fails the same way, and writes nothing.
  fails(['export', GOV, '--resource-group', 'rg-nope', '--out', join(dir, 'exports')], 3, /Resource group "rg-nope" is not in this inventory/);
  fails(['export', GOV, '--tag', 'owner=nobody', '--out', join(dir, 'exports')], 3, /No resource matches that selection\./);
  fails(['explore', GOV, '--resource-group', 'rg-nope', '--out', join(dir, 'e.html')], 3, /Resource group "rg-nope" is not in this inventory/);
  fails(['explore', GOV, '--tag', 'owner=nobody', '--out', join(dir, 'e.html')], 3, /No resource matches that selection\./);
  fails(['findings', GOV, '--subscription', 'nope'], 3, /No subscription has the ID or name "nope"\./);
  // E2: a command that lists (findings, search) answers a selection that holds no resource with a line and exit 0; it used to end with 3.
  // A name the inventory does not have (the line above) is still a mistake. Commands that write files still refuse (exit 3).
  assert.match(ok(['findings', GOV, '--tag', 'owner=nobody']), /^No resource matches that selection\.\n0 finding\(s\)\./);
  // render checks the selection before it draws anything, so this needs no Archify.
  fails(['render', GOV, '--resource-group', 'rg-nope', '--out', join(dir, 'site', 'index.html')], 3, /Resource group "rg-nope" is not in this inventory/);
  fails(['render', GOV, '--tag', 'owner=nobody', '--out', join(dir, 'site', 'index.html')], 3, /No resource matches that selection\./);
  assert.deepEqual(rel(dir, filesUnder(dir)), ['twin.json'], 'a failed selection writes nothing');
}));

// ---------------------------------------------------------------- export

test('export: --format chooses the files, and each file holds the inventory', () => withTemp((dir) => {
  const CSVS = ['access-matrix', 'cost-by-service', 'cost-history', 'cost-totals', 'cost', 'findings', 'links', 'locks', 'network', 'policy-assignments', 'policy-definitions', 'policy-exemptions', 'resource-groups', 'resources', 'role-assignments', 'role-definitions', 'security-plans', 'security-score', 'subscriptions', 'summary', 'tags'].map((n) => `csv/inventory-${n}.csv`);
  const stdout = ok(['export', GOV, '--out', join(dir, 'all')]);
  // Every format except PNG (only --format png or all asks for it). The pictures are one file per diagram page, so they are checked apart.
  const ALL = [...CSVS, 'inventory.docx', 'inventory.drawio', 'inventory.json', 'inventory.vsdx', 'inventory.xlsx'];
  const notPictures = (files) => files.filter((f) => !/^(svg|png)\//.test(f));
  const allFiles = rel(join(dir, 'all'), filesUnder(join(dir, 'all')));
  assert.deepEqual(notPictures(allFiles), ALL);
  assert.ok(allFiles.some((f) => /^svg\/\d\d-[a-z0-9-]+\.svg$/.test(f)), 'the default export writes SVG pictures');
  assert.ok(!allFiles.some((f) => f.startsWith('png/')), 'the default export writes no PNG: it needs no browser');
  assert.match(stdout, /inventory\.xlsx \(21 sheets: Summary, Resources, Links, Findings, Role assignments, Network, Resource groups, Subscriptions, Tags, Policy assignments, Policy definitions, Policy exemptions, Security score, Security plans, Role definitions, Locks, Access matrix, Cost, Cost by service, Cost totals, Cost history\)/);
  assert.match(stdout, /Wrote 21 CSV files in /);
  assert.match(stdout, /inventory\.drawio \(open with draw\.io/);
  assert.match(stdout, /look\s+like secrets/i, 'the output says how secrets are treated');
  assert.match(stdout, /The files stay on this computer\./);

  const zip = readZipEntries(readFileSync(join(dir, 'all', 'inventory.xlsx')));
  assert.ok(zip.names().includes('[Content_Types].xml') && zip.names().includes('xl/workbook.xml'));
  assert.equal(zip.names().filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).length, 21);
  const workbook = zip.read('xl/workbook.xml').toString('utf8');
  for (const sheet of ['Summary', 'Resources', 'Links', 'Findings', 'Role assignments', 'Network', 'Resource groups', 'Subscriptions', 'Tags', 'Cost', 'Cost by service', 'Cost totals', 'Cost history']) assert.ok(workbook.includes(`name="${sheet}"`), sheet);
  const xlsxText = zip.names().map((n) => zip.read(n).toString('utf8')).join('\n');
  for (const name of ['vm-web-01', 'afw-hub', 'rg-prod-sandbox', 'Atlas Outfitters Shared Services']) assert.ok(xlsxText.includes(name), `xlsx has ${name}`);

  const resources = read(dir, 'all', 'csv', 'inventory-resources.csv');
  const lines = resources.trim().split(/\r?\n/);
  assert.equal(lines.length, 1 + G.nodes.length, 'a header and one row per resource');
  for (const name of ['vm-web-01', 'snet-web', 'afw-hub']) assert.ok(resources.includes(name), name);
  assert.equal(read(dir, 'all', 'csv', 'inventory-links.csv').trim().split(/\r?\n/).length, 1 + LINKS);
  assert.match(read(dir, 'all', 'csv', 'inventory-findings.csv'), /potential/i);

  const drawio = read(dir, 'all', 'inventory.drawio');
  assert.match(drawio, /<mxfile[\s>]/);
  assert.match(drawio, /<\/mxfile>\s*$/);
  for (const name of ['vm-web-01', 'vnet-hub', 'rg-prod-web']) assert.ok(drawio.includes(name), name);
  assert.doesNotMatch(drawio, /<mxCell[^>]*style="[^"]*image=https?:/i, 'no shape loads an image from the network');

  // One format at a time, a list, and the "excel" and "all" spellings.
  const only = (format, expected) => {
    const out = join(dir, `only-${format.replace(/\W+/g, '-')}`);
    ok(['export', GOV, '--format', format, '--out', out]);
    assert.deepEqual(rel(out, filesUnder(out)), expected, `--format ${format}`);
  };
  only('xlsx', ['inventory.xlsx']);
  only('excel', ['inventory.xlsx']);
  only('XLSX', ['inventory.xlsx']);
  only('csv', CSVS);
  only('drawio', ['inventory.drawio']);
  only('xlsx,drawio', ['inventory.drawio', 'inventory.xlsx']);
  only('csv, drawio', [...CSVS, 'inventory.drawio']);
  only('vsdx', ['inventory.vsdx']);
  only('visio,word,json', ['inventory.docx', 'inventory.json', 'inventory.vsdx']);
  ok(['export', GOV, '--format', 'all', '--out', join(dir, 'only-all')]);
  assert.deepEqual(notPictures(rel(join(dir, 'only-all'), filesUnder(join(dir, 'only-all')))), ALL, '--format all');

  // --plain-shapes gives a different, still valid, drawing without Azure stencil shapes.
  ok(['export', GOV, '--format', 'drawio', '--plain-shapes', '--out', join(dir, 'plain')]);
  const plain = read(dir, 'plain', 'inventory.drawio');
  assert.notEqual(plain, drawio);
  assert.match(plain, /<mxfile[\s>]/);
  assert.ok(plain.includes('vm-web-01'));
  assert.match(drawio, /img\/lib\/azure2\/|mxgraph\.azure/, 'the default uses draw.io\'s own Azure shapes');
  assert.doesNotMatch(plain, /img\/lib\/azure2\/|mxgraph\.azure/);
}));

test('export: the default folder is out/exports/<inventory>, and failure paths', () => withTemp((dir) => {
  const stdout = ok(['export', abs(VM_SUBNET), '--format', 'xlsx'], { cwd: dir });
  assert.match(stdout, /Wrote out\/exports\/inventory\/inventory\.xlsx/);
  assert.deepEqual(rel(dir, filesUnder(dir)), ['out/exports/inventory/inventory.xlsx']);
  rmSync(join(dir, 'out'), { recursive: true });
  fails(['export', GOV, '--format', 'pdf', '--out', join(dir, 'x')], 1, /--format must be xlsx, csv, drawio, vsdx, docx, svg, png, json or all \(comma-separated\)\. Not recognized: pdf\./);
  fails(['export', GOV, '--format', 'xlsx,pptx,pdf', '--out', join(dir, 'x')], 1, /Not recognized: pptx, pdf\./);
  fails(['export', '--format', 'xlsx'], 1, /export needs an inventory file/);
  fails(['export', join(dir, 'missing.json'), '--out', join(dir, 'x')], 1, /Inventory not found/);
  assert.deepEqual(filesUnder(dir), [], 'a failed export writes nothing');
  // E2: export used to write files for an inventory with no resources (exit 0) while report, document and render refused it.
  // Every command that writes output now refuses it the same way: exit 3, nothing written (docs/troubleshooting.md).
  fails(['export', EMPTY, '--out', join(dir, 'empty')], 3, /lists no resources, so there is nothing to export\./);
  assert.deepEqual(filesUnder(dir), [], 'an export of an inventory without resources writes nothing');
}));

// ---------------------------------------------------------------- explore

test('explore: one offline page with every resource and link embedded', () => withTemp((dir) => {
  const stdout = ok(['explore', abs(GOV)], { cwd: dir });
  assert.match(stdout, /Wrote out\/inventory\.explore\.html/);
  assert.ok(stdout.includes(`${RESOURCES} resources, ${LINKS} links; open it in a browser, no server needed`), stdout);
  const html = read(dir, 'out', 'inventory.explore.html');
  assert.match(html, /<title>Explore: management group mg-atlas, 2 subscriptions<\/title>/);
  assertOffline(html, 'explorer');
  const { data } = explorerData(html);
  assert.equal(data.nodes.length, G.nodes.length);
  assert.equal(data.edges.length, LINKS);
  const vm = data.nodes.find((n) => n.n === 'vm-web-01');
  assert.equal(vm.g, 'rg-prod-web');
  assert.equal(vm.a, 'Atlas Outfitters Production', 'the subscription is shown by name');
  assert.deepEqual(vm.tg, { env: 'prod', owner: 'web-team', costCenter: 'CC-2001' });
  assert.ok(vm.f.length > 0 && vm.f.every((f) => ['reported', 'potential'].includes(f.c)));
  assert.ok(data.edges.every((e) => Number.isInteger(e.f) && Number.isInteger(e.t) && e.f < data.nodes.length && e.t < data.nodes.length));
  assert.ok(data.loose.some((f) => /rg-prod-sandbox/.test(f.x)), 'findings on a scope rather than a resource are kept');

  ok(['explore', GOV, '--out', join(dir, 'mine.html'), '--title', 'My explorer']);
  assert.match(read(dir, 'mine.html'), /<title>My explorer<\/title>/);
  fails(['explore', GOV, '--out', join(dir, 'mine.txt')], 1, /--out must end in \.html/);
  fails(['explore'], 1, /explore needs an inventory file/);
  fails(['explore', join(dir, 'missing.json')], 1, /Inventory not found/);
}));

// ---------------------------------------------------------------- diff

test('diff: added, removed and modified resources between the baseline and the inventory', () => withTemp((dir) => {
  const result = JSON.parse(ok(['diff', BASELINE, GOV, '--json']));
  assert.deepEqual(result.summary.resources, { added: 3, removed: 3, modified: 4, unchanged: 39 });
  assert.equal(result.summary.identical, false);
  assert.deepEqual(result.resources.added.map((n) => n.name).sort(), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.deepEqual(result.resources.removed.map((n) => n.name).sort(), ['disk-vm-legacy-01-os', 'nic-vm-legacy-01', 'vm-legacy-01']);
  assert.deepEqual(result.resources.modified.map((m) => m.node.name).sort(), ['nsg-web', 'stprodatlasdata', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(result.summary.permissions, { added: 2, removed: 0 });
  assert.equal(result.summary.findings.added, 7);
  assert.deepEqual(filesUnder(dir), [], '--json writes no file');

  const stdout = ok(['diff', abs(BASELINE), abs(GOV), '--html-only'], { cwd: dir });
  assert.match(stdout, /Wrote out\/reports\/baseline-to-inventory-change-report\.html/);
  assert.match(stdout, /resources: 3 added, 3 removed, 4 modified \(4 property changes\)/);
  assert.match(stdout, /network \/ security \/ identity property changes: 1 \/ 1 \/ 0/);
  assert.match(stdout, /links: 3 added, 3 removed; role assignments: 2 added, 0 removed/);
  assert.match(stdout, /findings: 7 new, 0 resolved/);
  assert.deepEqual(rel(dir, filesUnder(dir)), ['out/reports/baseline-to-inventory-change-report.html']);
  const html = read(dir, 'out', 'reports', 'baseline-to-inventory-change-report.html');
  assert.match(html, /<title>Infrastructure change report<\/title>/);
  assert.match(html, /<span class="chg added">added<\/span><\/t[hd]>\s*<td[^>]*>vm-app-01</);
  assert.match(html, /<span class="chg removed">removed<\/span><\/t[hd]>\s*<td[^>]*>vm-legacy-01</);
  assert.match(html, /properties\.hardwareProfile\.vmSize/);
  assert.match(html, /properties\.allowBlobPublicAccess/);
  assertOffline(html, 'change report');

  // Reversed, what was added is removed.
  const reversed = JSON.parse(ok(['diff', GOV, BASELINE, '--json']));
  assert.deepEqual(reversed.resources.removed.map((n) => n.name).sort(), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.equal(reversed.summary.findings.resolved, 7);

  // The same file twice.
  const same = ok(['diff', GOV, GOV, '--html-only', '--out', join(dir, 'same.pdf')]);
  assert.match(same, /No difference between the two inventories\./);
  assert.match(read(dir, 'same.html'), /No resource was added or removed\./);
  assert.equal(JSON.parse(ok(['diff', GOV, GOV, '--json'])).summary.identical, true);
}));

test('diff: an inventory without governance data does not make findings "resolved" or role assignments "removed"', () => withTemp((dir) => {
  const stripped = JSON.parse(read(ROOT, GOV));
  delete stripped.governance;
  delete stripped.sections;
  writeFileSync(join(dir, 'no-governance.json'), JSON.stringify(stripped, null, 2));
  const result = JSON.parse(ok(['diff', abs(GOV), 'no-governance.json', '--json'], { cwd: dir }));
  assert.equal(result.summary.findings.resolved, 0);
  assert.equal(result.summary.permissions.removed, 0);
  assert.deepEqual(result.findings.resolved, []);
  assert.deepEqual(result.permissions.removed, []);
  assert.deepEqual(result.summary.resources, { added: 0, removed: 0, modified: 0, unchanged: RESOURCES });
  assert.ok(result.notes.length > 0 && result.notes.every((n) => /not compared/.test(n)), result.notes.join(' | '));
  const stdout = ok(['diff', abs(GOV), 'no-governance.json', '--html-only'], { cwd: dir });
  assert.match(stdout, /findings: \d+ new, 0 resolved|No difference between the two inventories\./);
  assert.doesNotMatch(stdout, /[1-9]\d* resolved|role assignments: \d+ added, [1-9]\d* removed/);
  assert.match(stdout, /^ {2}Note: .*not compared/m);
  const html = read(dir, 'out', 'reports', 'inventory-to-no-governance-change-report.html');
  assert.doesNotMatch(html, /class="chg added">resolved</);
  // And the other way round nothing is "added" by merely asking for governance data.
  const gained = JSON.parse(ok(['diff', 'no-governance.json', abs(GOV), '--json'], { cwd: dir }));
  assert.equal(gained.summary.permissions.added, 0);
  assert.ok(gained.notes.some((n) => /not compared/.test(n)));
}));

test('diff: failure paths', () => withTemp((dir) => {
  fails(['diff', BASELINE], 1, /diff needs two inventory files: the earlier one, then the later one\./);
  fails(['diff'], 1, /diff needs two inventory files/);
  fails(['diff', BASELINE, join(dir, 'missing.json'), '--html-only', '--out', join(dir, 'x.pdf')], 1, /Inventory not found: .*missing\.json/);
  fails(['diff', BASELINE, GOV, '--html-only', '--out', join(dir, 'x.html')], 1, /--out must end in \.pdf/);
  assert.deepEqual(filesUnder(dir), []);
}));

// ---------------------------------------------------------------- search

test('search: text and filters, as lines and as JSON', () => {
  const text = ok(['search', GOV, 'vm']);
  assert.match(text, /^vm-web-01 {2}\[Virtual machine\] {2}rg-prod-web \/ Atlas Outfitters Production$/m);
  assert.match(text, /^ {4}\/subscriptions\/11111111-1111-1111-1111-111111111111\/resourceGroups\/rg-prod-web\/providers\/Microsoft\.Compute\/virtualMachines\/vm-web-01$/m);
  const json = JSON.parse(ok(['search', GOV, 'vm', '--json']));
  assert.ok(json.length >= 10 && json.every((n) => /vm/i.test(`${n.name} ${n.id} ${n.typeLabel} ${JSON.stringify(n.tags)}`)));
  assert.match(text, count(json.length, '# resource(s) match.'));
  assert.deepEqual(Object.keys(json[0]).sort(), ['account', 'group', 'id', 'name', 'region', 'status', 'tags', 'type', 'typeLabel']);

  assert.equal(JSON.parse(ok(['search', GOV, '--json'])).length, RESOURCES, 'no text lists every resource');
  const vms = JSON.parse(ok(['search', GOV, '--json', '--kind', 'microsoft.compute/virtualmachines']));
  assert.deepEqual(vms.map((n) => n.name).sort(), ['vm-app-01', 'vm-web-01', 'vm-web-02']);
  const network = JSON.parse(ok(['search', GOV, '--json', '--category', 'network']));
  assert.ok(network.length > 10 && network.every((n) => /^microsoft\.network\//.test(n.type)));
  const inGroup = JSON.parse(ok(['search', GOV, '--json', '--resource-group', 'rg-prod-app']));
  assert.deepEqual(inGroup.map((n) => n.name).sort(), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.equal(JSON.parse(ok(['search', GOV, '--json', '--region', 'westus3'])).length, G.nodes.filter((n) => n.status === 'resolved' && n.scope.region === 'westus3').length);
  assert.equal(JSON.parse(ok(['search', GOV, '--json', '--region', 'mars-1'])).length, 0);
  const withFindings = JSON.parse(ok(['search', GOV, '--json', '--with-findings']));
  assert.ok(withFindings.length > 0 && withFindings.length < RESOURCES);
  assert.equal(withFindings.length, new Set(G.findings.filter((f) => f.node != null).map((f) => f.node)).size);
  const high = JSON.parse(ok(['search', GOV, '--json', '--with-findings', '--severity', 'high']));
  assert.ok(high.length > 0 && high.length <= withFindings.length);
  assert.ok(high.some((n) => n.name === 'nsg-web'));

  // Nothing found is an answer, not an error.
  assert.match(ok(['search', GOV, 'zzz-not-there']), /^0 resource\(s\) match\.$/m);
  fails(['search'], 1, /search needs an inventory file/);
});

// ---------------------------------------------------------------- trace

test('trace: dependencies, possible impact, a path between two resources, and --depth', () => {
  const text = ok(['trace', GOV, 'vm-web-01']);
  assert.match(text, /^vm-web-01 {2}\[Virtual machine\] {2}rg-prod-web \/ Atlas Outfitters Production$/m);
  const vm = nodeNamed('vm-web-01');
  const needs = dependenciesOf(G, vm.id);
  const impact = blastRadius(G, vm.id);
  assert.ok(needs.length >= 10);
  assert.match(text, count(needs.length, 'Depends on (#):'));
  assert.match(text, count(impact.total, 'Could be affected if it changed, failed or was removed (#):'));
  assert.match(text, /direct {3}nic-vm-web-01 {2}\[Network interface\]/);
  assert.match(text, /via vm-web-01 —uses network interface→ nic-vm-web-01/);
  assert.match(text, /afw-hub {2}\[Azure Firewall\] {2}rg-hub-network \/ Atlas Outfitters Shared Services {2}\(inferred\)/);
  assert.match(text, /^Could be affected if it changed, failed or was removed \(\d+\):$/m);
  assert.match(text, /Potential impact, read from configuration\. It is not a prediction/);

  const json = JSON.parse(ok(['trace', GOV, 'vm-web-01', '--json']));
  assert.deepEqual(Object.keys(json), ['node', 'dependsOn', 'couldAffect']);
  assert.equal(json.node.name, 'vm-web-01');
  assert.deepEqual(json.dependsOn.map((e) => e.node.name).sort(), needs.map((e) => e.node.name).sort());
  assert.equal(json.couldAffect.total, impact.total);

  // --depth 1 keeps the direct links only.
  const shallow = JSON.parse(ok(['trace', GOV, 'vm-web-01', '--depth', '1', '--json']));
  assert.deepEqual(shallow.dependsOn.map((e) => e.node.name).sort(), ['disk-vm-web-01-os', 'id-web', 'nic-vm-web-01']);
  assert.ok(shallow.dependsOn.every((e) => e.hops === 1));
  const two = JSON.parse(ok(['trace', GOV, 'vm-web-01', '--depth', '2', '--json']));
  assert.ok(two.dependsOn.length > 3 && two.dependsOn.length < needs.length && two.dependsOn.every((e) => e.hops <= 2));

  // A resource other things depend on.
  const subnet = JSON.parse(ok(['trace', GOV, 'snet-web', '--json']));
  assert.ok(subnet.couldAffect.total >= 3);
  assert.ok([...subnet.couldAffect.direct, ...subnet.couldAffect.indirect].some((e) => e.node.name === 'vm-web-01'));

  // --to: the chain of links between two resources.
  const path = ok(['trace', GOV, 'vm-web-01', '--to', 'vnet-hub']);
  const expected = tracePath(G, vm.id, nodeNamed('vnet-hub').id);
  assert.match(path, count(expected.hops, 'vm-web-01 to vnet-hub: # step(s)'));
  assert.match(path, /^ {2}1\. vm-web-01 —uses network interface→ nic-vm-web-01$/m);
  assert.match(path, /^ {2}\d\. vnet-prod —is peered with→ vnet-hub$/m);
  const pathJson = JSON.parse(ok(['trace', GOV, 'vm-web-01', '--to', 'vnet-hub', '--json']));
  assert.equal(pathJson.hops, expected.hops);
  assert.equal(pathJson.steps.length, expected.hops);
  assert.match(ok(['trace', GOV, 'vm-web-01', '--to', 'law-atlas']), /step\(s\)|No chain of links connects vm-web-01 and law-atlas/);
  assert.match(ok(['trace', GOV, 'pip-unused', '--to', 'vm-web-01']), /^No chain of links connects pip-unused and vm-web-01 in this inventory\.$/m);
  // A full resource ID picks exactly one resource even when its name is part of other names.
  assert.match(ok(['trace', GOV, '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prod-network/providers/Microsoft.Network/virtualNetworks/vnet-prod']), /^vnet-prod {2}\[Virtual network\]/m);
});

test('trace: an unknown or ambiguous resource exits with code 3, a bad --depth with 1', () => {
  fails(['trace', GOV, 'no-such-thing'], 3, /No resource matches "no-such-thing"\. Try: spartanatlas search <inventory\.json> no-such-thing/);
  const many = fails(['trace', GOV, 'vm'], 3, /\d+ resources match "vm"\. Give the full resource ID:/);
  assert.equal(many.stderr.match(/^ {2}\/subscriptions\//gm).length, Number(many.stderr.match(/(\d+) resources match/)[1]), 'the candidates are listed');
  assert.match(many.stderr, /virtualMachines\/vm-web-01$/m);
  fails(['trace', GOV, 'vm-web-01', '--to', 'no-such-thing'], 3, /No resource matches "no-such-thing" \(--to\)/);
  fails(['trace', GOV, 'vm-web-01', '--to', 'disk'], 3, /resources match "disk"\. Give the full resource ID:/);
  fails(['trace', GOV, 'vm-web-01', '--depth', '0'], 1, /--depth must be a number, 1 or more\./);
  fails(['trace', GOV, 'vm-web-01', '--depth', 'deep'], 1, /--depth must be a number, 1 or more\./);
  fails(['trace', GOV], 1, /trace needs an inventory file and a resource name or ID\./);
  fails(['trace'], 1, /trace needs an inventory file and a resource name or ID\./);
});

// ---------------------------------------------------------------- findings

test('findings: listed by severity, filtered by --kind and --severity, never called confirmed', () => {
  const text = ok(['findings', GOV]);
  assert.match(text, /^\d+ finding\(s\)\. "reported" comes from Azure Advisor, Policy or Defender for Cloud; "potential" is read from configuration and may be intended\.$/m);
  assert.doesNotMatch(text, /Not included in this inventory/, 'every governance part was read in this sample');
  const heads = text.split('\n').filter((l) => /^(HIGH|MEDIUM|LOW|INFO) /.test(l));
  assert.equal(heads.length, FINDINGS);
  assert.ok(text.includes(`\n${FINDINGS} finding(s). `));
  assert.ok(heads.every((l) => /^(HIGH {2}|MEDIUM|LOW {3}|INFO {2}) (reported |potential) {2}\S/.test(l)), 'severity, then reported or potential, then the title');
  const order = heads.map((l) => ['HIGH', 'MEDIUM', 'LOW', 'INFO'].indexOf(l.split(' ')[0]));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b), 'most severe first');
  assert.match(text, /^HIGH {3}potential {2}Remote Desktop \(3389\) may be reachable from the internet$/m);
  assert.doesNotMatch(text, /\bconfirmed\b/i);

  const all = JSON.parse(ok(['findings', GOV, '--json']));
  assert.equal(all.length, FINDINGS);
  assert.equal(heads.filter((l) => / potential {2}/.test(l)).length, all.filter((f) => f.certainty === 'potential').length);
  assert.ok(all.some((f) => f.certainty === 'potential') && all.some((f) => f.certainty === 'reported'));
  assert.ok(all.every((f) => (f.certainty === 'potential') === (f.source === 'spartanatlas')), 'only what Azure said is "reported"');

  const exposure = JSON.parse(ok(['findings', GOV, '--json', '--kind', 'exposure']));
  assert.ok(exposure.length > 0 && exposure.every((f) => f.kind === 'exposure'));
  assert.equal(exposure.length, all.filter((f) => f.kind === 'exposure').length);
  const two = JSON.parse(ok(['findings', GOV, '--json', '--kind', 'unused, Permission']));
  assert.equal(two.length, all.filter((f) => f.kind === 'unused' || f.kind === 'permission').length);
  assert.ok(two.length > 0);
  const high = JSON.parse(ok(['findings', GOV, '--json', '--severity', 'high']));
  assert.ok(high.length > 0 && high.every((f) => f.severity === 'high'));
  const highExposure = JSON.parse(ok(['findings', GOV, '--json', '--kind', 'exposure', '--severity', 'high,medium']));
  assert.equal(highExposure.length, all.filter((f) => f.kind === 'exposure' && ['high', 'medium'].includes(f.severity)).length);
  assert.ok(highExposure.some((f) => /Remote Desktop/.test(f.title)));
  const advisor = JSON.parse(ok(['findings', GOV, '--json', '--source', 'azure-advisor']));
  assert.ok(advisor.length > 0 && advisor.every((f) => f.source === 'azure-advisor' && f.certainty === 'reported'));
  assert.equal(advisor.length, all.filter((f) => f.source === 'azure-advisor').length);
  // Changed by decision D23 of the Chief Architect (code review CR-16): this used to expect exit 0 and "0 finding(s).".
  // A mistyped kind that answers "0 finding(s)" with exit 0 reads as a clean result, so a word that is not a kind
  // is refused like an unknown --severity. A real kind that matches nothing still answers "0 finding(s)." with exit 0.
  fails(['findings', GOV, '--kind', 'nonsense'], 1, /--kind "nonsense" is not known\. Use: recommendation, compliance, security, exposure, unused, permission, user-rule\./);
  assert.match(ok(['findings', VM_SUBNET, '--kind', 'user-rule']), /^0 finding\(s\)\./m);
  fails(['findings'], 1, /findings needs an inventory file/);
});

// ---------------------------------------------------------------- backward compatibility

test('older inventories without a governance section still work with report, export, explore and findings', { timeout: 600_000 }, () => withTemp((dir) => {
  for (const sample of OLD_SAMPLES) {
    const inventory = JSON.parse(read(ROOT, sample));
    assert.equal(inventory.governance, undefined, `${sample} has no governance section`);
    assert.equal(inventory.sections, undefined);
    const work = join(dir, sample.replace(/\W+/g, '-'));
    mkdirSync(work);
    const stem = sample.split(/[\\/]/).pop().replace(/\.json$/, '');

    const stdout = ok(['report', abs(sample), '--type', 'all', '--html-only'], { cwd: work });
    assert.equal(stdout.match(/^Wrote /gm).length, 5);
    const page = (type) => read(work, 'out', 'reports', `${stem}-${type === 'details' ? 'report' : `${type}-report`}.html`);
    for (const type of ['details', 'summary', 'governance', 'audit', 'network']) assertOffline(page(type), `${sample} ${type}`);

    // Governance data was not asked for: the pages say so, and do not read as a clean result.
    const governance = stripTags(page('governance'));
    for (const part of ['Azure Advisor', 'Azure Policy compliance', 'Defender for Cloud', 'Role assignments']) {
      assert.match(governance, new RegExp(`${part}(:| was| were) not requested\. Run discovery with -Governance to include it\.`), `${sample}: governance report says ${part} was not requested`);
    }
    for (const type of ['summary', 'governance', 'audit']) {
      const text = stripTags(page(type));
      assert.ok(text.match(/Not requested Run discovery with -Governance to include it\./g)?.length >= 4, `${sample}: the ${type} report's coverage table marks the governance parts "Not requested"`);
      assert.doesNotMatch(text, /No role assignments were returned|returned no role assignments/i, `${sample}: ${type} must not say role assignments were read and empty`);
    }
    assert.match(stripTags(sectionOf(page('audit'), 'Access: role assignments')), /Role assignments were not (read|requested)[^.]*\.\s*Run discovery with -Governance/, `${sample}: the audit report says role assignments were not read`);

    const findings = ok(['findings', sample]);
    assert.match(findings, /^\d+ finding\(s\)\./m);
    assert.match(findings, /^Not included in this inventory: advisor \(not requested: run discovery with -Governance\); policy \(not requested: run discovery with -Governance\); security \(not requested: run discovery with -Governance\); roleAssignments \(not requested: run discovery with -Governance\)$/m);
    assert.ok(JSON.parse(ok(['findings', sample, '--json'])).every((f) => f.certainty === 'potential'), 'without governance data every finding is a potential one');

    const exported = ok(['export', abs(sample)], { cwd: work });
    assert.match(exported, new RegExp(`Wrote out/exports/${stem}/${stem}\\.xlsx \\(\\d+ sheets: Summary, Resources`));
    assert.doesNotMatch(exported, /Role assignments/, 'no role assignment sheet when none were read');
    assert.ok(existsSync(join(work, 'out', 'exports', stem, `${stem}.drawio`)));
    const summaryCsv = read(work, 'out', 'exports', stem, 'csv', `${stem}-summary.csv`);
    assert.match(summaryCsv, /not requested/i, `${sample}: the export summary says what was not requested`);

    const explored = ok(['explore', abs(sample)], { cwd: work });
    assert.match(explored, new RegExp(`Wrote out/${stem}\\.explore\\.html`));
    const html = read(work, 'out', `${stem}.explore.html`);
    assertOffline(html, `${sample} explorer`);
    const { data } = explorerData(html);
    assert.ok(data.nodes.length >= inventory.resources.length);

    assert.ok(JSON.parse(ok(['search', sample, '--json'])).length >= inventory.resources.length);
    assert.equal(JSON.parse(ok(['diff', sample, sample, '--json'])).summary.identical, true);
  }
  // The smallest sample, traced.
  assert.match(ok(['trace', VM_SUBNET, 'vm-web-01']), /^Depends on \(\d+\):$/m);
}));

// ---------------------------------------------------------------- graph and validate

test('graph writes a valid graph, and validate accepts it and rejects a broken one', () => withTemp((dir) => {
  const out = join(dir, 'deep', 'graph.json');
  assert.equal(ok(['graph', GOV, '--out', out]), '');
  const graph = JSON.parse(read(out));
  assert.deepEqual(validateGraph(graph), []);
  assert.deepEqual(JSON.parse(ok(['graph', GOV])), graph, 'without --out the graph goes to standard output');
  assert.match(ok(['validate', out]), /graph\.json: valid spartanatlas\.graph\/v1/);
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ ...graph, edges: [{ ...graph.edges[0], to: 'azure:/nowhere' }, ...graph.edges.slice(1)] }));
  fails(['validate', join(dir, 'bad.json')], 1, /bad\.json is not a valid graph:/);
}));

// ---------------------------------------------------------------- fictional inventories built here

const TWIN_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TWIN_B = 'bbbbbbbb-0000-4000-8000-00000000000b';

/** Two subscriptions that each have a resource group "rg-shared" holding a machine "vm-twin"; one empty group. */
function twinInventory() {
  const resources = [];
  for (const [i, sub] of [TWIN_A, TWIN_B].entries()) {
    const id = (type, name) => `/subscriptions/${sub}/resourceGroups/rg-shared/providers/${type}/${name}`;
    const common = { location: 'westus3', resourceGroup: 'rg-shared', subscriptionId: sub };
    resources.push(
      { id: id('Microsoft.Network/virtualNetworks', `vnet-twin-${i + 1}`), name: `vnet-twin-${i + 1}`, type: 'microsoft.network/virtualnetworks', ...common, tags: { side: i ? 'b' : 'a' },
        properties: { addressSpace: { addressPrefixes: [`10.${50 + i}.0.0/16`] }, subnets: [{ id: id('Microsoft.Network/virtualNetworks', `vnet-twin-${i + 1}/subnets/snet-main`), name: 'snet-main', properties: { addressPrefix: `10.${50 + i}.1.0/24` } }] } },
      { id: id('Microsoft.Network/networkInterfaces', `nic-twin-${i + 1}`), name: `nic-twin-${i + 1}`, type: 'microsoft.network/networkinterfaces', ...common, tags: { side: i ? 'b' : 'a' },
        properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: `10.${50 + i}.1.4`, subnet: { id: id('Microsoft.Network/virtualNetworks', `vnet-twin-${i + 1}/subnets/snet-main`) } } }], virtualMachine: { id: id('Microsoft.Compute/virtualMachines', 'vm-twin') } } },
      { id: id('Microsoft.Compute/virtualMachines', 'vm-twin'), name: 'vm-twin', type: 'microsoft.compute/virtualmachines', ...common, tags: { side: i ? 'b' : 'a' },
        properties: { hardwareProfile: { vmSize: 'Standard_B2s' }, storageProfile: { osDisk: { osType: 'Linux' } }, networkProfile: { networkInterfaces: [{ id: id('Microsoft.Network/networkInterfaces', `nic-twin-${i + 1}`) }] } } },
    );
  }
  resources.push({
    id: `/subscriptions/${TWIN_A}/resourceGroups/rg-shared/providers/Microsoft.Storage/storageAccounts/sttwinopen`, name: 'sttwinopen', type: 'microsoft.storage/storageaccounts', location: 'westus3', resourceGroup: 'rg-shared', subscriptionId: TWIN_A,
    tags: { side: 'a' }, kind: 'StorageV2', sku: { name: 'Standard_LRS' }, properties: { allowBlobPublicAccess: true, minimumTlsVersion: 'TLS1_2', supportsHttpsTrafficOnly: true },
  });
  return {
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', note: 'Fictional inventory built by test/cli-commands.test.mjs: the same group and machine name in two subscriptions.',
    scope: { subscriptions: [{ id: TWIN_A, name: 'Twin Alpha (fictional)' }, { id: TWIN_B, name: 'Twin Beta (fictional)' }] },
    retrievedAt: '2026-12-03T00:00:00Z',
    containers: {
      managementGroups: [],
      subscriptions: [{ subscriptionId: TWIN_A, name: 'Twin Alpha (fictional)', state: 'Enabled' }, { subscriptionId: TWIN_B, name: 'Twin Beta (fictional)', state: 'Enabled' }],
      resourceGroups: [
        { id: `/subscriptions/${TWIN_A}/resourceGroups/rg-shared`, name: 'rg-shared', subscriptionId: TWIN_A, location: 'westus3', tags: {} },
        { id: `/subscriptions/${TWIN_B}/resourceGroups/rg-shared`, name: 'rg-shared', subscriptionId: TWIN_B, location: 'westus3', tags: {} },
        { id: `/subscriptions/${TWIN_B}/resourceGroups/rg-twin-empty`, name: 'rg-twin-empty', subscriptionId: TWIN_B, location: 'westus3', tags: {} },
      ],
    },
    resources,
  };
}
function writeTwinInventory(dir) {
  const path = join(dir, 'twin.json');
  writeFileSync(path, JSON.stringify(twinInventory(), null, 2));
  return path;
}

// Fictional secrets and hostile names. None of the secret strings may reach any output;
// none of the markup may reach an HTML page unescaped.
const SECRETS = {
  adminPassword: 'Sup3rS3cret-Fictional-Pa55',
  accountKey: 'FAKEKEYabc123fictionalXYZ',
  tagValue: 'TagSecretFictional99',
  sasSignature: 'SigFictional12345abcdef',
  sharedAccessKey: 'ShAkFictional777',
  clientSecret: 'ClientSecretFictional~42',
  namedValue: 'NamedValueFictional61',
  listedKey: 'ListedKeyFictional62',
  mappedSecret: 'MappedSecretFictional63',
  authorizationKey: 'AuthKeyFictional64',
  serviceKey: 'ServiceKeyFictional65',
  customData: 'CustomDataFictional66',
  protectedSetting: 'ProtectedFictional67',
  urlPassword: 'UrlPassFictional68',
  bearer: 'BearerFictionalToken690123456789',
  githubToken: `ghp_${'f1C7'.repeat(9)}`,
  slackToken: `xoxb-${'7100'.repeat(3)}-FictionalSlack71abcdef`,
  awsKey: 'AKIAFICTIONAL7200EXA',
  advisorText: 'AdvisorTextFictional73',
};
const XSS_IMG = '<img src=x onerror=alert(1)>';
const XSS_SCRIPT = '</script><script>alert(1)</script>';
const XSS_ATTR = '" onmouseover="alert(1)';
const XSS_SVG = '\'"><svg onload=alert(1)>';
const XSS_TITLE = '<script>alert(2)</script><b title="';
const HOSTILE_SUB = 'cccccccc-0000-4000-8000-00000000000c';

function hostileInventory() {
  const rg = 'rg-hostile';
  const id = (type, name) => `/subscriptions/${HOSTILE_SUB}/resourceGroups/${rg}/providers/${type}/${name}`;
  const common = { location: 'westus3', resourceGroup: rg, subscriptionId: HOSTILE_SUB };
  const subnet = id('Microsoft.Network/virtualNetworks', 'vnet-hostile/subnets/snet-hostile');
  return {
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', note: 'Fictional inventory built by test/cli-commands.test.mjs: secret-looking values and hostile names.',
    scope: { subscriptionId: HOSTILE_SUB, subscriptionName: `Hostile ${XSS_IMG}` },
    retrievedAt: '2026-12-03T00:00:00Z',
    resources: [
      { id: id('Microsoft.Network/virtualNetworks', 'vnet-hostile'), name: 'vnet-hostile', type: 'microsoft.network/virtualnetworks', ...common,
        tags: { note: XSS_SCRIPT, dbPassword: SECRETS.tagValue, queue: `Endpoint=sb://fictional.example/;SharedAccessKeyName=root;SharedAccessKey=${SECRETS.sharedAccessKey}` },
        properties: { addressSpace: { addressPrefixes: ['10.9.0.0/16'] }, subnets: [{ id: subnet, name: 'snet-hostile', properties: { addressPrefix: '10.9.1.0/24' } }] } },
      { id: id('Microsoft.Network/publicIPAddresses', 'pip-hostile'), name: XSS_ATTR, type: 'microsoft.network/publicipaddresses', ...common, tags: { owner: XSS_ATTR },
        properties: { ipAddress: '203.0.113.77', publicIPAllocationMethod: 'Static' } },
      { id: id('Microsoft.Network/networkInterfaces', 'nic-hostile'), name: 'nic-hostile', type: 'microsoft.network/networkinterfaces', ...common,
        properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: '10.9.1.4', subnet: { id: subnet }, publicIPAddress: { id: id('Microsoft.Network/publicIPAddresses', 'pip-hostile') } } }], virtualMachine: { id: id('Microsoft.Compute/virtualMachines', 'vm-hostile') } } },
      { id: id('Microsoft.Compute/virtualMachines', 'vm-hostile'), name: XSS_IMG, type: 'microsoft.compute/virtualmachines', ...common, tags: { owner: XSS_IMG },
        properties: {
          hardwareProfile: { vmSize: 'Standard_B2s' },
          osProfile: { computerName: XSS_SCRIPT, adminUsername: 'atlasadmin', adminPassword: SECRETS.adminPassword },
          networkProfile: { networkInterfaces: [{ id: id('Microsoft.Network/networkInterfaces', 'nic-hostile') }] },
        } },
      { id: id('Microsoft.Storage/storageAccounts', 'sthostile'), name: XSS_SCRIPT, type: 'microsoft.storage/storageaccounts', ...common, tags: { 'cost"center': XSS_SVG }, kind: 'StorageV2', sku: { name: 'Standard_LRS' },
        properties: {
          allowBlobPublicAccess: true,
          connectionString: `DefaultEndpointsProtocol=https;AccountName=sthostile;AccountKey=${SECRETS.accountKey}==;EndpointSuffix=core.windows.net`,
          description: XSS_SCRIPT,
          backupUrl: `https://sthostile.blob.core.windows.net/backups?sv=2024-11-04&sig=${SECRETS.sasSignature}`,
          appSettings: [{ name: 'CLIENT', clientSecret: SECRETS.clientSecret }],
          siteConfig: { appSettings: [{ name: 'DB_PASSWORD', value: SECRETS.namedValue }, { name: 'LOG_LEVEL', value: 'verbose' }] },
          keys: [SECRETS.listedKey],
          secrets: { primary: SECRETS.mappedSecret },
        } },
      { id: id('Microsoft.Network/expressRouteCircuits', 'erc-hostile'), name: 'erc-hostile', type: 'microsoft.network/expressroutecircuits', ...common,
        tags: { deploy: `https://deploy:${SECRETS.urlPassword}@git.example.invalid/repo.git`, ci: `uses ${SECRETS.githubToken}` },
        properties: { serviceKey: SECRETS.serviceKey, authorizations: [{ name: 'auth1', properties: { authorizationKey: SECRETS.authorizationKey } }] } },
      { id: id('Microsoft.Compute/virtualMachines', 'vm-hostile/extensions/setup'), name: 'vm-hostile/setup', type: 'microsoft.compute/virtualmachines/extensions', ...common,
        properties: {
          publisher: 'Fictional.Sample', type: 'CustomScript',
          protectedSettings: { commandToExecute: `./install.sh ${SECRETS.protectedSetting}` },
          settings: { headers: `Authorization: Bearer ${SECRETS.bearer}`, notify: `post with ${SECRETS.slackToken}`, cloud: SECRETS.awsKey, customData: Buffer.from(`#cloud-config ${SECRETS.customData}`).toString('base64') },
        } },
    ],
    governance: {
      advisor: [{
        id: `${id('Microsoft.Storage/storageAccounts', 'sthostile')}/providers/Microsoft.Advisor/recommendations/dddddddd-0000-4000-8000-000000000001`,
        resourceId: id('Microsoft.Storage/storageAccounts', 'sthostile'), category: 'Security', impact: 'High',
        problem: `Rotate AccountKey=${SECRETS.advisorText}== ${XSS_IMG}`, solution: `Stop using https://u:${SECRETS.advisorText}@host.example.invalid/ ${XSS_SCRIPT}`,
      }],
      policy: [], security: [], roleAssignments: [],
    },
    sections: { resources: { status: 'ok', count: 7 }, advisor: { status: 'ok', count: 1 }, policy: { status: 'empty', count: 0 }, security: { status: 'empty', count: 0 }, roleAssignments: { status: 'empty', count: 0 } },
  };
}

/** The same secret as it was "before": same shape (so a token still looks like a token), different ending. */
const earlierSecret = (s) => `${s.slice(0, -3)}9Z9`;

/** Every command run against the hostile inventory; returns every file written and every standard output. */
function generateHostile(dir, { render }) {
  const path = join(dir, 'hostile.json');
  writeFileSync(path, JSON.stringify(hostileInventory(), null, 2));
  const older = join(dir, 'hostile-earlier.json');
  const earlier = hostileInventory();
  earlier.retrievedAt = '2026-12-02T00:00:00Z';
  // Every secret differs in the earlier copy, so the change report has secret changes to show.
  const text = JSON.stringify(earlier, null, 2).replace(new RegExp(Object.values(SECRETS).map((s) => s.replace(/[.*+?^${}()|[\]\\~]/g, '\\$&')).join('|'), 'g'), earlierSecret).replace('Standard_B2s', 'Standard_B4ms');
  writeFileSync(older, text);
  const stdout = [];
  const run = (args) => { stdout.push(ok(args, { cwd: dir })); };
  run(['report', 'hostile.json', '--type', 'all', '--html-only']);
  run(['report', 'hostile.json', '--type', 'summary', '--html-only', '--title', XSS_TITLE, '--out', join('titled', 'summary.pdf')]);
  run(['report', 'hostile.json', '--type', 'details', '--html-only', '--resource', 'nic-hostile', '--out', join('selected', 'details.pdf')]);
  run(['explore', 'hostile.json']);
  run(['explore', 'hostile.json', '--title', XSS_TITLE, '--out', join('titled', 'explore.html')]);
  run(['export', 'hostile.json']);
  run(['export', 'hostile.json', '--plain-shapes', '--title', XSS_TITLE, '--out', join('titled', 'exports')]);
  run(['diff', 'hostile-earlier.json', 'hostile.json', '--html-only']);
  run(['diff', 'hostile-earlier.json', 'hostile.json', '--html-only', '--title', XSS_TITLE, '--out', join('titled', 'change.pdf')]);
  run(['diff', 'hostile-earlier.json', 'hostile.json', '--json']);
  run(['graph', 'hostile.json', '--out', 'graph.json']);
  run(['search', 'hostile.json']);
  run(['search', 'hostile.json', '--json']);
  run(['trace', 'hostile.json', 'nic-hostile']);
  run(['trace', 'hostile.json', 'nic-hostile', '--json']);
  run(['findings', 'hostile.json']);
  run(['findings', 'hostile.json', '--json']);
  if (render) run(['render', 'hostile.json', '--out', join('site', 'index.html'), '--title', XSS_TITLE]);
  const files = filesUnder(dir).filter((f) => f !== path && f !== older);
  return { files, stdout: stdout.join('\n') };
}

function assertNoSecrets(buffer, name) {
  const text = buffer.toString('latin1');
  for (const [what, secret] of Object.entries(SECRETS)) {
    assert.ok(!text.includes(secret), `${name} contains the fictional ${what}`);
    assert.ok(!text.includes(earlierSecret(secret)), `${name} contains the earlier fictional ${what}`);
    assert.ok(!text.includes(secret.slice(0, -3)), `${name} contains most of the fictional ${what}`);
    assert.ok(!text.includes(Buffer.from(secret).toString('base64').replace(/=+$/, '')), `${name} contains the fictional ${what}, base64-encoded`);
  }
  assert.ok(!text.includes(Buffer.from(`#cloud-config ${SECRETS.customData}`).toString('base64').slice(0, 40)), `${name} contains the fictional customData as it was given`);
}

function assertHostileOutputs(dir, { files, stdout }) {
  const names = rel(dir, files);
  const html = names.filter((n) => n.endsWith('.html'));
  for (const expected of [
    'out/reports/hostile-report.html', 'out/reports/hostile-summary-report.html', 'out/reports/hostile-governance-report.html', 'out/reports/hostile-audit-report.html',
    'out/reports/hostile-network-report.html', 'out/reports/hostile-earlier-to-hostile-change-report.html', 'out/hostile.explore.html',
    'out/exports/hostile/hostile.xlsx', 'out/exports/hostile/hostile.drawio', 'out/exports/hostile/csv/hostile-resources.csv', 'out/exports/hostile/csv/hostile-tags.csv',
    'titled/summary.html', 'titled/explore.html', 'titled/change.html', 'titled/exports/hostile.drawio', 'selected/details.html', 'graph.json',
  ]) assert.ok(names.includes(expected), `${expected} was written`);

  // 1. Secrets: in no file of any kind, and in nothing printed.
  assertNoSecrets(Buffer.from(stdout), 'standard output');
  for (const [i, file] of files.entries()) {
    const bytes = readFileSync(file);
    assertNoSecrets(bytes, names[i]);
    if (file.endsWith('.xlsx')) {
      const zip = readZipEntries(bytes);
      assert.ok(zip.names().length > 5);
      for (const entry of zip.names()) assertNoSecrets(zip.read(entry), `${names[i]} ! ${entry}`);
    }
  }
  // The pages say that a value was withheld, so its absence is not mistaken for "not set".
  const details = read(dir, 'out', 'reports', 'hostile-report.html');
  assert.ok(details.includes('[secret: value not shown]'), 'the details report marks withheld values');
  for (const path of ['adminPassword', 'connectionString', 'dbPassword']) assert.ok(details.includes(path), `the details report still names the property ${path}`);
  const change = read(dir, 'out', 'reports', 'hostile-earlier-to-hostile-change-report.html');
  assert.ok(change.includes('[secret: value not shown]'), 'the change report marks withheld values');
  assert.ok(change.includes('Standard_B4ms') && change.includes('Standard_B2s'), 'ordinary changes are still shown');
  assert.ok(read(dir, 'out', 'exports', 'hostile', 'csv', 'hostile-tags.csv').includes('[secret: value not shown]'), 'the tags export marks withheld values');

  // 2. Hostile names: never as markup in an HTML page.
  for (const name of html) {
    const page = read(dir, name);
    assertOffline(page, name);
    for (const [what, raw] of Object.entries({ XSS_IMG, XSS_SCRIPT, XSS_ATTR, XSS_SVG, XSS_TITLE })) assert.ok(!page.includes(raw), `${name} contains ${what} unescaped`);
    // Outside the explorer's JSON block (checked on its own below), not even the tail of the markup appears.
    const outsideData = page.replace(/<script type="application\/json"[^>]*>[\s\S]*?<\/script>/g, '');
    assert.doesNotMatch(outsideData, /<img src=x|<svg onload|<script>alert\(|onmouseover="alert/i, `${name} contains live markup from a resource name`);
    // Every script element is one the page wrote: none is opened by data.
    const scripts = page.match(/<script\b[^>]*>/gi) ?? [];
    assert.ok(scripts.every((s) => /^<script(\s+(type|id|data-[\w-]+)="[\w/.+-]*")*\s*>$/i.test(s)), `${name} has an unexpected script tag: ${scripts.join(' ')}`);
    assert.equal(scripts.length, (page.match(/<\/script\s*>/gi) ?? []).length, `${name}: script elements are balanced`);
    assert.equal((page.match(/<style\b/gi) ?? []).length, (page.match(/<\/style\s*>/gi) ?? []).length, `${name}: style elements are balanced`);
    const title = page.match(/<title>([\s\S]*?)<\/title>/);
    assert.ok(title && !/[<>]/.test(title[1]), `${name}: the title is escaped`);
  }
  // The names are shown, escaped, so the checks above are not passing on an empty page.
  assert.ok(details.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(details.includes('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(read(dir, 'titled', 'summary.html').includes('<title>&lt;script&gt;alert(2)&lt;/script&gt;&lt;b title=&quot;</title>'));

  // 3. The explorer embeds JSON inside a script element: no "<" at all in it, so nothing can close the element.
  for (const name of html.filter((n) => /explore\.html$/.test(n))) {
    const { raw, data } = explorerData(read(dir, name));
    assert.ok(!raw.includes('<'), `${name}: the data block has a raw "<"`);
    assert.doesNotMatch(raw, /<\/script|<!--|\u2028|\u2029/i);
    assert.ok(raw.includes('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>'));
    const names2 = data.nodes.map((n) => n.n);
    // (A "/" in a name starts a child resource's name, so the script string is looked for in the tags instead.)
    for (const hostile of [XSS_IMG, XSS_ATTR]) assert.ok(names2.includes(hostile), `${name}: the name survives as data, exactly`);
    assert.equal(data.nodes.find((n) => n.n === 'vnet-hostile').tg.note, XSS_SCRIPT);
    assert.equal(data.nodes.find((n) => n.n === 'vnet-hostile').tg.dbPassword, '[secret: value not shown]');
  }

  // 4. draw.io and Excel are XML: names must be escaped there too, or the file does not open.
  for (const name of names.filter((n) => n.endsWith('.drawio'))) {
    const xml = read(dir, name);
    assert.ok(!xml.includes(XSS_IMG) && !xml.includes(XSS_SCRIPT), `${name} has unescaped markup`);
    assert.doesNotMatch(xml, /<img src=x|<script>/i);
  }
  const zip = readZipEntries(readFileSync(join(dir, 'out', 'exports', 'hostile', 'hostile.xlsx')));
  for (const entry of zip.names().filter((n) => n.endsWith('.xml'))) {
    const xml = zip.read(entry).toString('utf8');
    assert.ok(!xml.includes(XSS_IMG) && !xml.includes(XSS_SCRIPT), `xlsx ${entry} has unescaped markup`);
  }
  // CSV is plain text: the name is there as written, quoted as CSV requires.
  const csv = read(dir, 'out', 'exports', 'hostile', 'csv', 'hostile-resources.csv');
  assert.ok(csv.includes(XSS_IMG));
  assert.ok(csv.includes(XSS_ATTR.replace(/"/g, '""')), 'a double quote in a name is doubled in CSV');
}

test('security: secrets never reach a page, export or output, and hostile names are escaped everywhere', { timeout: 600_000 }, () => withTemp((dir) => {
  const made = generateHostile(dir, { render: false });
  assertHostileOutputs(dir, made);
}));

test('security: the same holds for everything render writes', NEEDS_ARCHIFY, () => withTemp((dir) => {
  const made = generateHostile(dir, { render: true });
  const names = rel(dir, made.files);
  for (const expected of ['site/index.html', 'site/index.details.html', 'site/index.explore.html', 'site/index.summary.html', 'site/index.network.html', 'site/index.governance.html', 'site/index.graph.json']) {
    assert.ok(names.includes(expected), `${expected} was written`);
  }
  assertHostileOutputs(dir, made);
}));

test('privacy: every page made from the sample inventories loads nothing from the network', { timeout: 600_000 }, () => withTemp((dir) => {
  ok(['report', abs(GOV), '--type', 'all', '--html-only'], { cwd: dir });
  ok(['report', abs(GOV), '--type', 'all', '--html-only', '--resource-group', 'rg-hub-network'], { cwd: dir });
  ok(['report', abs(ENTERPRISE), '--html-only', '--out', join(dir, 'out', 'enterprise.pdf')], { cwd: dir });
  ok(['explore', abs(GOV)], { cwd: dir });
  ok(['explore', abs(ENTERPRISE), '--out', join(dir, 'out', 'enterprise.explore.html')], { cwd: dir });
  ok(['diff', abs(BASELINE), abs(GOV), '--html-only'], { cwd: dir });
  ok(['export', abs(GOV)], { cwd: dir });
  const files = filesUnder(dir);
  const pages = files.filter((f) => f.endsWith('.html'));
  assert.equal(pages.length, 6 + 6 + 1 + 2 + 1, 'twelve reports from the governance sample (cost included), the enterprise details report, two explorers and the change report');
  for (const page of pages) assertOffline(readFileSync(page, 'utf8'), relative(dir, page));
  // The explorer's script works on the embedded data only.
  const explorer = read(dir, 'out', 'inventory.explore.html');
  const script = explorer.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(script.length > 2000);
  assert.doesNotMatch(script, /\bfetch\b|XMLHttpRequest|WebSocket|sendBeacon|EventSource|navigator\.|\bimport\b|localStorage|sessionStorage|document\.cookie|indexedDB|postMessage|\beval\s*\(|new Function/);
  assert.doesNotMatch(script.replace(/http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|1999\/xhtml)/g, ''), /https?:\/\/|wss?:\/\//, 'the script names no address other than XML namespaces');
  // Exports: the workbook has no external links, the drawing loads no image from an address.
  const zip = readZipEntries(readFileSync(join(dir, 'out', 'exports', 'inventory', 'inventory.xlsx')));
  assert.ok(!zip.names().some((n) => /externalLink|connections\.xml|vbaProject|\.bin$/i.test(n)), 'no external links, data connections or macros in the workbook');
  for (const entry of zip.names().filter((n) => n.endsWith('.rels'))) assert.doesNotMatch(zip.read(entry).toString('utf8'), /TargetMode="External"/, `${entry} has an external target`);
  assert.doesNotMatch(read(dir, 'out', 'exports', 'inventory', 'inventory.drawio'), /image=https?:|image=data:[^;]*;base64,[^"]*https?:/i);
}));

// ---------------------------------------------------------------- render

test('render: two subscriptions with a same-named group get separate diagrams, an index by subscription, and the extra pages', NEEDS_ARCHIFY, () => withTemp((dir) => {
  const twin = writeTwinInventory(dir);
  const stdout = ok(['render', twin, '--out', join(dir, 'site', 'index.html')]);
  assert.match(stdout, /index\.html and 2 resource group diagrams in /);
  assert.match(stdout, /also: explore\.html, summary\.html, network\.html, governance\.html/);
  // Group counts: the line now also says how many of the groups hold nothing (the shared group counter).
  assert.match(stdout, /9 resources, \d+ links, 3 resource group\(s\), 1 without resources; 0 unresolved, 0 inferred; \d+ findings/);
  const site = join(dir, 'site');
  const names = rel(site, filesUnder(site));
  for (const expected of [
    'index.html', 'index.graph.json', 'details.html', 'explore.html', 'summary.html', 'network.html', 'governance.html',
    'groups/rg-shared.html', 'groups/rg-shared.details.html', 'groups/rg-shared.graph.json',
    'groups/rg-shared-2.html', 'groups/rg-shared-2.details.html', 'groups/rg-shared-2.graph.json',
  ]) assert.ok(names.includes(expected), `${expected} was written`);
  assert.ok(!names.some((n) => /rg-twin-empty/.test(n)), 'an empty group gets no diagram');

  // The two same-named groups are different diagrams of different subscriptions.
  const first = JSON.parse(read(site, 'groups', 'rg-shared.graph.json'));
  const second = JSON.parse(read(site, 'groups', 'rg-shared-2.graph.json'));
  assert.deepEqual(validateGraph(first), []);
  assert.deepEqual(validateGraph(second), []);
  assert.deepEqual(validateGraph(JSON.parse(read(site, 'index.graph.json'))), []);
  assert.equal(first.groups.length, 1);
  assert.equal(second.groups.length, 1);
  assert.deepEqual([first.groups[0].account, second.groups[0].account].sort(), [TWIN_A, TWIN_B]);
  assert.deepEqual([first.nodes.length, second.nodes.length].sort(), [4, 5]);
  for (const g of [first, second]) assert.ok(g.nodes.every((n) => n.scope.account === g.groups[0].account), 'no resource of the other subscription leaks in');

  // Index: one table per subscription, the empty group listed without a link.
  const index = read(site, 'index.html');
  assert.match(index, /<title>Azure: 2 subscriptions<\/title>/);
  // Group counts: the index now also says how many of its groups hold nothing (the shared group counter), as the console line does.
  assert.match(index, /9 resources and \d+ links in 3 resource groups \(1 without resources\) across 2 subscriptions/);
  const alpha = index.indexOf('<span class="eyebrow">Subscription</span> Twin Alpha (fictional)');
  const beta = index.indexOf('<span class="eyebrow">Subscription</span> Twin Beta (fictional)');
  assert.ok(alpha > 0 && beta > alpha, 'a table for each subscription, in name order');
  const slugOf = (g) => (g.groups[0].account === TWIN_A ? 'alpha' : 'beta');
  const tables = { alpha: index.slice(alpha, beta), beta: index.slice(beta) };
  assert.ok(tables[slugOf(first)].includes('href="groups/rg-shared.html"'));
  assert.ok(tables[slugOf(second)].includes('href="groups/rg-shared-2.html"'));
  assert.ok(!tables[slugOf(first)].includes('href="groups/rg-shared-2.html"'));
  assert.match(tables.beta, /rg-twin-empty/);
  assert.doesNotMatch(index, /href="groups\/rg-twin-empty/);
  for (const href of ['explore.html', 'summary.html', 'network.html', 'governance.html', 'details.html']) assert.ok(index.includes(`href="${href}"`), `the index links to ${href}`);

  // The extra pages.
  const { data } = explorerData(read(site, 'explore.html'));
  assert.equal(data.nodes.length, 9);
  const twins = data.nodes.filter((n) => n.n === 'vm-twin');
  assert.equal(twins.length, 2);
  assert.deepEqual(twins.map((n) => n.d).sort(), ['groups/rg-shared-2.html', 'groups/rg-shared.html'], 'each machine opens its own subscription\'s diagram');
  assert.deepEqual(twins.map((n) => n.p.split('#')[0]).sort(), ['groups/rg-shared-2.details.html', 'groups/rg-shared.details.html']);
  assert.match(read(site, 'summary.html'), /9 resources in 2 resource groups across 2 subscriptions/);
  assert.match(read(site, 'network.html'), /Virtual networks \(2\)/);
  assert.match(read(site, 'governance.html'), /Possible exposure/);
  for (const page of ['explore.html', 'summary.html', 'network.html', 'governance.html']) assert.match(read(site, page), /<p class="back"><a href="index\.html">← All resource groups<\/a><\/p>|href="index\.html"/, `${page} links back to the index`);
  for (const name of names.filter((n) => n.endsWith('.html'))) assertOffline(read(site, name), name);

  // A subscription selection draws that subscription only.
  const one = ok(['render', twin, '--subscription', 'Twin Beta (fictional)', '--out', join(dir, 'beta', 'index.html')]);
  assert.match(one, /4 resources, \d+ links, 1 resource group\(s\)/);
  assert.ok(existsSync(join(dir, 'beta', 'index.explore.html')) && existsSync(join(dir, 'beta', 'index.summary.html')) && existsSync(join(dir, 'beta', 'index.network.html')));
}));

test('render: one resource group writes one diagram with its extra pages beside it; nothing to draw exits with code 3', NEEDS_ARCHIFY, () => withTemp((dir) => {
  const stdout = ok(['render', VM_SUBNET, '--out', join(dir, 'demo.html')]);
  assert.match(stdout, /also: demo\.explore\.html, demo\.summary\.html, demo\.network\.html/);
  const names = rel(dir, filesUnder(dir));
  for (const expected of ['demo.html', 'demo.details.html', 'demo.explore.html', 'demo.summary.html', 'demo.network.html', 'demo.graph.json']) assert.ok(names.includes(expected), `${expected} was written`);
  // No findings and no role assignments in this sample: no governance page, rather than an empty one that reads as "all clear".
  assert.ok(!names.includes('demo.governance.html'));
  assert.doesNotMatch(stdout, /governance/);
  assert.match(read(dir, 'demo.summary.html'), /Not requested/);
  for (const name of names.filter((n) => n.endsWith('.html'))) assertOffline(read(dir, name), name);
  fails(['render', EMPTY, '--out', join(dir, 'empty', 'index.html')], 3, /lists no resources for resource group rg-atlas-empty in subscription 00000000-0000-0000-0000-000000000000, so there is nothing to draw\./);
  fails(['render', VM_SUBNET, '--out', join(dir, 'demo.pdf')], 1, /--out must end in \.html/);
  fails(['render'], 1, /render needs an inventory file/);
}));
