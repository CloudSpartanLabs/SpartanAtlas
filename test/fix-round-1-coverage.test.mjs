// Regression tests for the findings of the independent code review (CR-..) and security
// review (F5) that belong to the Azure adapter and its tables. Each test names its finding.
// Every name, ID and address is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory, checkInventory } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { groupStates } from '../src/graph/child-records.mjs';
import { summarize } from '../src/analysis/summary.mjs';
import { summaryReport } from '../src/report/pages.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { buildDocument } from '../src/report/sections.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const SUB_A = '00000000-0000-0000-0000-000000000000';
const SUB_B = '11111111-1111-1111-1111-111111111111';
const rid = (sub, rg, type, name) => `/subscriptions/${sub}/resourceGroups/${rg}/providers/${type}/${name}`;
const res = (sub, rg, type, name, extra = {}) => ({ id: rid(sub, rg, type, name), name, type: type.toLowerCase(), location: 'westeurope', resourceGroup: rg, subscriptionId: sub, properties: {}, ...extra });
const rgOf = (sub, name) => ({ id: `/subscriptions/${sub}/resourceGroups/${name}`, name, subscriptionId: sub, location: 'westeurope' });
const inventory = (resources, extra = {}) => ({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', retrievedAt: '2026-12-05T00:00:00Z', resources, ...extra });
const load = (inv) => ({ inventory: inv, graph: normalizeAzureInventory(JSON.stringify(inv, null, 2), { sourcePath: 'inventory.json' }) });
const plain = (html) => html.replace(/<style\b[\s\S]*?<\/style>/g, ' ').replace(/<script\b[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const run = (args, cwd = ROOT) => spawnSync(process.execPath, [BIN, ...args, '--no-config'], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
const sample = (name) => JSON.parse(readFileSync(join(ROOT, 'examples', name, 'inventory.json'), 'utf8'));

// ---- CR-01 --------------------------------------------------------------------------------
test('CR-01: a group whose resources were not read, or were filtered out, is never called empty', () => {
  const containers = { subscriptions: [{ subscriptionId: SUB_A, name: 'Contoso A' }, { subscriptionId: SUB_B, name: 'Contoso B' }], resourceGroups: [rgOf(SUB_A, 'rg-a'), rgOf(SUB_A, 'rg-a-none'), rgOf(SUB_B, 'rg-b')] };
  const one = [res(SUB_A, 'rg-a', 'Microsoft.Storage/storageAccounts', 'stcontosoa')];
  const empties = (g) => (g.findings ?? []).filter((f) => f.check === 'empty-resource-group').map((f) => f.target.split('/').pop());
  const states = (g) => Object.fromEntries(g.groups.map((x) => [x.name, groupStates(g).get(x.id).state]));

  // Nothing narrowed, everything read: the groups without resources are empty, as before.
  const whole = load(inventory(one, { containers, sections: { resources: { status: 'ok', count: 1 }, containers: { status: 'ok', count: 5 } } }));
  assert.deepEqual(empties(whole.graph).sort(), ['rg-a-none', 'rg-b']);
  assert.deepEqual(states(whole.graph), { 'rg-a': 'resources', 'rg-a-none': 'empty', 'rg-b': 'empty' });

  // One subscription failed: its group is not read; the other subscription's empty group is still empty.
  const failed = load(inventory(one, { containers, complete: false, sections: { resources: { status: 'error', count: 1, message: 'stopped', failedSubscriptions: [SUB_B] }, containers: { status: 'ok', count: 5 } } }));
  assert.deepEqual(empties(failed.graph), ['rg-a-none']);
  assert.deepEqual(states(failed.graph), { 'rg-a': 'resources', 'rg-a-none': 'empty', 'rg-b': 'not-read' });
  assert.match(failed.graph.groups.find((g) => g.name === 'rg-b').notRead, /subscription were not read in full/);
  assert.deepEqual(validateGraph(failed.graph), []);

  // A partial list that names no subscription: no group can be called empty.
  const partial = load(inventory(one, { containers, complete: false, sections: { resources: { status: 'error', count: 1, message: 'stopped' } } }));
  assert.deepEqual(empties(partial.graph), []);
  assert.deepEqual(states(partial.graph), { 'rg-a': 'resources', 'rg-a-none': 'not-read', 'rg-b': 'not-read' });

  // Every way discovery can be narrowed.
  for (const [what, scope, word] of [
    ['resource types', { resourceTypes: ['microsoft.storage/storageaccounts'] }, /to certain resource types/],
    ['regions', { locations: ['westeurope'] }, /to certain regions/],
    ['tags', { tags: { env: 'prod' } }, /by tag/],
    ['one resource group', { resourceGroup: 'rg-a' }, /to one resource group/],
  ]) {
    const x = load(inventory(one, { containers, scope, sections: { resources: { status: 'ok', count: 1 } } }));
    assert.deepEqual(empties(x.graph), [], what);
    assert.deepEqual(states(x.graph), { 'rg-a': 'resources', 'rg-a-none': 'not-read', 'rg-b': 'not-read' }, what);
    assert.match(x.graph.groups.find((g) => g.name === 'rg-b').notRead, word);
    const s = summarize(x.graph);
    assert.equal(s.containers.emptyGroups, 0, what);
    assert.deepEqual(s.containers.unreadGroups.map((g) => g.name).sort(), ['rg-a-none', 'rg-b']);
    const text = plain(summaryReport({ graph: x.graph, inventory: x.inventory, generator: 'SpartanAtlas test' }));
    assert.ok(!/resource groups? (is|are) empty\./.test(text), `${what}: the summary calls no group empty`);
    assert.match(text, /No resources were read in 2 resource groups\..*That does not mean they are empty\./);
    assert.match(text, /rg-b\s+no resources read/, 'the hierarchy says "no resources read", not "empty"');
    assert.match(text, /1 resource in 1 resource group/);
    const groups = buildTables(x.graph, x.inventory).find((t) => t.columns.some((c) => c.key === 'empty'));
    assert.deepEqual(groups.rows.map((r) => [r.name, r.empty]).sort(), [['rg-a', 'no'], ['rg-a-none', 'not read'], ['rg-b', 'not read']]);
  }
  const s = summarize(whole.graph);
  assert.deepEqual([s.containers.emptyGroups, 'unreadGroups' in s.containers], [2, false], 'an inventory that read everything is unchanged');
});

// ---- CR-10 --------------------------------------------------------------------------------
test('CR-10: child records are inside the selection with their resource, counted apart, never "outside the selection"', () => {
  const lz = load(sample('azure-landing-zone'));
  const tables = buildTables(lz.graph, lz.inventory);
  const summary = Object.fromEntries(tables.find((t) => t.rows.some((r) => r.item === 'Resources' || r.name === 'Resources')).rows.map((r) => [r.item ?? r.name, r.value]));
  assert.equal(summary.Resources, 118);
  assert.equal(summary['Child and instance records'], 13);
  assert.ok(!('Linked resources outside the selection' in summary), 'no selection is in force');
  const resources = tables.find((t) => t.columns.some((c) => c.key === 'inSelection'));
  assert.equal(resources.rows.filter((r) => r.inSelection !== 'yes').length, 0, 'every row is in the selection');
  assert.equal(resources.rows.length, 131);
});

// ---- CR-19 --------------------------------------------------------------------------------
test('CR-19: a null or malformed sections entry is refused once, at load, with a plain message', () => {
  const base = () => inventory([res(SUB_A, 'rg-a', 'Microsoft.Storage/storageAccounts', 'stcontosoa')]);
  assert.deepEqual(checkInventory(base()), []);
  assert.deepEqual(checkInventory({ ...base(), sections: null }), [], 'no sections at all is an older inventory');
  for (const [sections, message] of [
    [{ resources: { status: 'ok' }, advisor: null }, /sections\.advisor must be an object with a status/],
    [{ resources: null }, /sections\.resources must be an object with a status/],
    [{ advisor: 'ok' }, /sections\.advisor must be an object with a status/],
    [{ advisor: [] }, /sections\.advisor must be an object with a status/],
    [{ advisor: { count: 3 } }, /sections\.advisor\.status is required/],
    [[], /sections must be an object/],
    ['ok', /sections must be an object/],
  ]) {
    const inv = { ...base(), sections };
    assert.match(checkInventory(inv).join('\n'), message);
    assert.throws(() => normalizeAzureInventory(JSON.stringify(inv)), (e) => e.code === 'SPARTANATLAS_INVALID_INVENTORY' && message.test(e.message));
  }
  // From the command line: a plain message, no stack trace, no "Cannot read properties".
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-cr19-'));
  try {
    writeFileSync(join(dir, 'inv.json'), JSON.stringify({ ...base(), sections: { resources: { status: 'ok', count: 1 }, advisor: null } }));
    for (const args of [['report', 'inv.json', '--type', 'summary', '--html-only', '--out', 'o/x.pdf'], ['findings', 'inv.json'], ['export', 'inv.json', '--format', 'json', '--out', 'e']]) {
      const r = run(args, dir);
      const out = r.stdout + r.stderr;
      assert.notEqual(r.status, 0, args[0]);
      assert.match(out, /sections\.advisor must be an object with a status/, args[0]);
      assert.ok(!/Cannot read properties|\n\s+at /.test(out), `${args[0]}: no crash text`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- CR-27 --------------------------------------------------------------------------------
test('CR-27: every evidence value in a graph is text, and the validator refuses one that is not', () => {
  for (const name of ['azure-governance', 'azure-enterprise', 'azure-landing-zone', 'azure-subscription', 'azure-vm-subnet']) {
    const { graph } = load(sample(name));
    let values = 0;
    JSON.stringify(graph, (k, v) => { if (k === 'evidence' && Array.isArray(v)) for (const e of v) if (e && 'value' in e) { values++; assert.equal(typeof e.value, 'string', `${name}: evidence value ${JSON.stringify(e.value)} of ${e.field}`); } return v; });
    if (name === 'azure-governance') assert.ok(values > 0);
  }
  // A check that reads a boolean field writes it as text.
  const { graph } = load(inventory([res(SUB_A, 'rg-a', 'Microsoft.Storage/storageAccounts', 'stpublic', { properties: { allowBlobPublicAccess: true } })]));
  const ev = graph.findings.flatMap((f) => f.evidence).find((e) => /allowBlobPublicAccess/.test(e.field));
  assert.equal(ev.value, 'true');
  // The validator has the rule the schema has.
  const bad = structuredClone(graph);
  bad.findings.flatMap((f) => f.evidence).find((e) => /allowBlobPublicAccess/.test(e.field)).value = true;
  assert.ok(validateGraph(bad).some((p) => /evidence\[\d+\]\.value: must be a string/.test(p)), validateGraph(bad).join(' | '));
});

// ---- CR-31 --------------------------------------------------------------------------------
test('CR-31: the runtime part has a label in "What was read", never the raw key', () => {
  const sections = { resources: { status: 'ok', count: 1 }, runtime: { status: 'ok', count: 5, message: '1 rows belong to applications outside what was read and were left out.' } };
  const rows = coverageRows(sections).map((r) => r.map((c) => plain(c).trim()));
  assert.ok(!rows.some((r) => r[0] === 'runtime'), 'the raw key is not a label');
  const row = rows.find((r) => /Application Insights/.test(r[0]));
  assert.ok(row, `a labelled row: ${rows.map((r) => r[0]).join(' | ')}`);
  assert.equal(row[1], 'Read');
  assert.match(row[2], /5 records.*left out/);
  assert.ok(!coverageRows({ resources: { status: 'ok', count: 1 } }).some((r) => /Application Insights/.test(r[0])), 'no row when the inventory does not record the part');
  // The document's own list.
  const inv = inventory([res(SUB_A, 'rg-a', 'Microsoft.Insights/components', 'appi-a')], { sections, runtime: { period: { from: '2026-11-05T00:00:00Z', to: '2026-12-05T00:00:00Z' }, dependencies: [] } });
  const { graph } = load(inv);
  const text = JSON.stringify(buildDocument(graph, inv, { profile: 'full' }));
  assert.ok(!/"runtime"\s*,\s*"Read/.test(text) && !/\["runtime",/.test(text), 'the document does not list the raw key');
  assert.match(text, /Application Insights/);
});

// ---- CR-32 --------------------------------------------------------------------------------
test('CR-32: the directory\'s own principal type is used, so a managed identity is not shown as a service principal', () => {
  const P = ['ffffffff-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000002', 'ffffffff-0000-0000-0000-000000000003'];
  const scope = `/subscriptions/${SUB_A}`;
  const assignment = (i, type) => ({ id: `${scope}/providers/Microsoft.Authorization/roleAssignments/a${i}`, scope, principalId: P[i].toUpperCase(), principalType: type, roleName: 'Reader', roleDefinitionId: `${scope}/providers/Microsoft.Authorization/roleDefinitions/r` });
  const gov = (principals) => ({ advisor: [], policy: [], security: [], roleAssignments: [assignment(0, 'ServicePrincipal'), assignment(1, 'ServicePrincipal'), assignment(2, 'Group')], ...(principals ? { principals } : {}) });
  const types = (g) => g.permissions.map((p) => p.principal.type);
  const base = [res(SUB_A, 'rg-a', 'Microsoft.Storage/storageAccounts', 'stcontosoa')];
  // Without the directory's answer, the role assignment's type is all there is.
  assert.deepEqual(types(load(inventory(base, { governance: gov() })).graph), ['ServicePrincipal', 'ServicePrincipal', 'Group']);
  const { graph, inventory: inv } = load(inventory(base, { governance: gov([
    { id: P[0], displayName: 'id-contoso', type: 'ManagedIdentity' },
    { id: P[1], displayName: 'app-contoso', type: 'ServicePrincipal' },
    { id: P[2], displayName: 'grp-contoso', type: '<script>alert(1)</script>' }, // not a documented value: ignored
  ]) }));
  assert.deepEqual(types(graph), ['ManagedIdentity', 'ServicePrincipal', 'Group']);
  assert.deepEqual(validateGraph(graph), []);
  const roles = buildTables(graph, inv).find((t) => t.columns.some((c) => c.key === 'principalType'));
  assert.deepEqual(roles.rows.map((r) => r.principalType).sort(), ['Group', 'ManagedIdentity', 'ServicePrincipal']);
  assert.ok(!JSON.stringify(graph).includes('alert(1)'));
});

// ---- CR-33 --------------------------------------------------------------------------------
test('CR-33: a document block is plain text: no HTML tag, escaped or not, from a profile sentence', () => {
  const scope = `/subscriptions/${SUB_A}`;
  const inv = inventory([res(SUB_A, 'rg-a', 'Microsoft.Storage/storageAccounts', 'stcontosoa')], {
    governance: { advisor: [], policy: [], security: [], roleAssignments: [{ id: `${scope}/providers/Microsoft.Authorization/roleAssignments/a`, scope, principalId: 'ffffffff-0000-0000-0000-000000000001', principalType: 'User', roleName: 'Reader' }] },
    sections: { resources: { status: 'ok', count: 1 }, roleAssignments: { status: 'ok', count: 1 } },
  });
  const { graph } = load(inv);
  const text = JSON.stringify(buildDocument(graph, inv, { profile: 'full' }));
  assert.match(text, /discovery ran without -PrincipalNames\./);
  assert.ok(!/<\/?code>|&lt;\/?code&gt;/.test(text), 'no <code> in a document block');
  // End to end: the Markdown file.
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-cr33-'));
  try {
    writeFileSync(join(dir, 'inv.json'), JSON.stringify(inv, null, 2));
    const r = run(['document', 'inv.json', '--format', 'md', '--out', 'doc'], dir);
    assert.equal(r.status, 0, r.stderr);
    const md = readdirSync(join(dir, 'doc')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(dir, 'doc', f), 'utf8')).join('\n');
    assert.match(md, /discovery ran without -PrincipalNames\./);
    assert.ok(!/&lt;\/?code&gt;|<\/?code>/.test(md), 'the Markdown shows no escaped or raw <code> tag');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Security review F5 ---------------------------------------------------------------------
// The reviewer's canary inventory: secrets numbered up to 43, planted in every free-text and secret-named place
// an inventory has, on top of the governance sample. None may reach any output.
function canaryInventory() {
  const g = sample('azure-governance');
  const lz = sample('azure-landing-zone');
  const r0 = g.resources.find((r) => /virtualmachines$/.test(r.type)) ?? g.resources[0];
  r0.properties = { ...r0.properties, connectionString: 'Server=x;Password=CANARY01;', osProfile: { customData: 'CANARY02', adminUsername: 'azureuser' }, protectedSettings: { a: { b: 'CANARY03' } } };
  r0.tags = { ...(r0.tags ?? {}), dbPassword: 'CANARY04', note: 'AccountKey=CANARY05abc==', repo: 'https://deploy:CANARY23@git.example/x.git' };
  r0.extended = { password: 'CANARY22' };
  const sub = r0.subscriptionId; const rg = r0.resourceGroup;
  const site = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Web/sites/app-canary`;
  g.resources.push({ id: site, name: 'app-canary', type: 'microsoft.web/sites', location: 'westeurope', resourceGroup: rg, subscriptionId: sub, properties: { siteConfig: { appSettings: [{ name: 'ApiKey', value: 'CANARY24' }] } } });
  g.resources.push({ id: `${site}/config/web`, name: 'app-canary/web', type: 'microsoft.web/sites/config', location: 'westeurope', resourceGroup: rg, subscriptionId: sub, properties: { appSettings: [{ name: 'ApiKey', value: 'CANARY14' }], connectionStrings: [{ name: 'db', connectionString: 'Server=a;Pwd=CANARY15' }], publishingPassword: 'CANARY25' } });
  const ai = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Insights/components/appi-canary`;
  g.resources.push({ id: ai, name: 'appi-canary', type: 'microsoft.insights/components', location: 'westeurope', resourceGroup: rg, subscriptionId: sub, properties: {} });
  const period = lz.runtime.period;
  g.runtime = { period, dependencies: [
    { source: ai, target: 'https://user:CANARY06@db.example/p', type: 'HTTP', calls: 5, from: period.from, to: period.to },
    { source: ai, target: 'host.example/api?sig=CANARY07aaaa', type: 'HTTP', calls: 5, from: period.from, to: period.to },
    { source: ai, target: 'sql.example', type: 'SQL Password=CANARY26', calls: 5, from: period.from, to: period.to },
  ] };
  g.sections = { ...(g.sections ?? {}), runtime: { status: 'ok', count: 3, message: 'workspace key AccountKey=CANARY27xx' } };
  const G = g.governance;
  G.advisor[0].problem = 'Rotate Password=CANARY08; now';
  G.advisor[0].solution = 'use https://u:CANARY28@h.example/';
  G.security[0].description = 'Bearer CANARY09abcdefghijklmnop';
  G.security[0].name = 'finding sig ?sig=CANARY29abcd';
  G.policy[0].policyAssignmentName = 'pa AccountKey=CANARY30a';
  G.policyAssignments[0].parameters = { adminPassword: { value: 'CANARY10' } };
  G.policyAssignments[0].displayName = 'x https://u:CANARY11@h.example/';
  G.policyExemptions[0].description = 'pwd=CANARY19';
  G.policyExemptions[0].displayName = 'ex Password=CANARY31';
  G.principals[0].displayName = 'sp AccountKey=CANARY13;';
  G.roleAssignments[0].description = 'Password=CANARY17';
  G.roleAssignments[0].condition = "@Resource[x] StringEquals 'Password=CANARY32'";
  G.roleAssignments[0].roleName = 'Role SharedAccessKey=CANARY33';
  G.locks[0].notes = 'token eyJhbGciOiJIUzI1NiJ9.CANARY18payload.sigsigsig';
  G.roleDefinitions[0].description = 'SharedAccessSignature=CANARY34';
  G.roleDefinitions[0].roleName = 'Custom Password=CANARY35';
  G.defenderPlans[0].subPlan = 'P2 Password=CANARY36';
  G.secureScores[0].displayName = 'score Password=CANARY37';
  G.policyDefinitions[0].displayName = 'def Password=CANARY38';
  g.cost.resources[0].service = 'svc?sig=CANARY12abc';
  g.cost.resources[1].service = 'svc Password=CANARY39';
  g.containers.resourceGroups[0].tags = { ...(g.containers.resourceGroups[0].tags ?? {}), clientSecret: 'CANARY20' };
  g.containers.subscriptions[0].tags = { sasToken: 'CANARY21' };
  g.containers.subscriptions[0].name = 'Sub Password=CANARY40';
  g.containers.managementGroups[0].displayName = 'MG Password=CANARY41';
  g.note = 'note Password=CANARY42';
  g.scope.note = 'AccountKey=CANARY43';
  return g;
}

test('F5: the canary inventory: every planted secret (numbered to 43), and none reaches the graph or any output', () => {
  const inv = canaryInventory();
  const text = JSON.stringify(inv, null, 1);
  const planted = new Set(text.match(/CANARY\d{2}/g));
  // Numbered 01 to 43 as in the review; number 16 was never used there, so 42 distinct values.
  assert.equal(planted.size, 42, 'the fixture holds the review\'s canaries');
  assert.ok(planted.has('CANARY43') && !planted.has('CANARY16'));

  // The graph itself: the one place every output reads from.
  const graph = normalizeAzureInventory(text, { sourcePath: 'secrets.json' });
  assert.deepEqual(JSON.stringify(graph).match(/CANARY\d{2}/g) ?? [], [], 'graph');
  // The runtime link is still made (redaction did not drop it), with its target withheld.
  assert.ok(graph.edges.some((e) => e.kind === 'calls'));

  // Every output the command line writes from it.
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-f5-'));
  try {
    writeFileSync(join(dir, 'secrets.json'), text);
    const base = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
    const captured = [];
    const cli = (args, { ok = [0] } = {}) => { const r = run(args, dir); assert.ok(ok.includes(r.status), `${args.join(' ')}: exit ${r.status}\n${r.stderr}`); captured.push([args.join(' '), r.stdout + r.stderr]); };
    cli(['graph', 'secrets.json', '--out', 'graph.json']);
    cli(['export', 'secrets.json', '--format', 'json,csv,drawio,svg', '--out', 'export']);
    cli(['report', 'secrets.json', '--type', 'all', '--html-only']);
    cli(['report', 'secrets.json', '--type', 'cost', '--html-only', '--out', 'reports/c.pdf']);
    cli(['document', 'secrets.json', '--format', 'html,md', '--out', 'doc']);
    cli(['explore', 'secrets.json', '--out', 'explore.html']);
    for (const c of ['findings', 'access', 'search']) { cli([c, 'secrets.json']); cli([c, 'secrets.json', '--json']); }
    cli(['trace', 'secrets.json', 'appi-canary']); cli(['trace', 'secrets.json', 'appi-canary', '--json']);
    cli(['diff', base, 'secrets.json', '--json']);
    cli(['diff', base, 'secrets.json', '--html-only', '--out', 'diff/d.pdf']);
    for (const [what, out] of captured) assert.deepEqual(out.match(/CANARY\d{2}/g) ?? [], [], `printed by: ${what}`);
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p !== join(dir, 'secrets.json')) files.push(p); } };
    walk(dir);
    assert.ok(files.length > 20, `outputs were written (${files.length})`);
    for (const f of files) assert.deepEqual(readFileSync(f, 'latin1').match(/CANARY\d{2}/g) ?? [], [], f.slice(dir.length + 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('F5: the last redaction pass leaves every sample graph as it was', () => {
  // Nothing in the fictional samples looks like a secret outside the places already redacted,
  // so the mark appears exactly where the adapter's earlier rules put it and nowhere else.
  for (const name of ['azure-governance', 'azure-enterprise', 'azure-landing-zone', 'azure-subscription', 'azure-vm-subnet']) {
    const inv = sample(name);
    const { graph } = load(inv);
    assert.deepEqual(validateGraph(graph), []);
    for (const n of graph.nodes) assert.ok(!String(n.name).includes('[secret'), `${name}: ${n.name}`);
    for (const g of graph.groups) assert.ok(!String(g.name).includes('[secret'), `${name}: ${g.name}`);
    for (const e of graph.edges) assert.ok(!String(e.reason ?? '').includes('[secret'), `${name}: ${e.reason}`);
    for (const c of graph.containers ?? []) assert.ok(!String(c.name).includes('[secret'), `${name}: ${c.name}`);
  }
});
