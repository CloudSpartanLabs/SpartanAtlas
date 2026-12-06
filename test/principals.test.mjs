// Display names for the principals of role assignments (-PrincipalNames): how they
// reach the graph, where they are shown, and that an inventory without them reads
// exactly as before. Only fictional data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory, RELATIONSHIP_TEXT } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { governanceReport, auditReport, changeReport } from '../src/report/pages.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { principalCell, principalWithType, principalText, principalNamesNote } from '../src/report/principal.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { summarize } from '../src/analysis/summary.mjs';
import { redact, redactText } from '../src/report/facts.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const SAMPLE = JSON.parse(readFileSync(join(ROOT, 'examples', 'azure-governance', 'inventory.json'), 'utf8'));
const OPS = 'bbbbbbbb-0000-0000-0000-000000000001';
const ADMIN = 'cccccccc-0000-0000-0000-000000000001';
const PIPELINE = 'dddddddd-0000-0000-0000-000000000001';
const XSS = '<img src=x onerror=alert(1)>"\'</script>';
const clone = (x) => JSON.parse(JSON.stringify(x));
const from = (inventory) => ({ graph: normalizeAzureInventory(JSON.stringify(inventory, null, 2), { sourcePath: 'memory/inventory.json' }), inventory });
/** The sample with its principal names replaced (or removed with null). */
function withPrincipals(principals, section) {
  const inv = clone(SAMPLE);
  if (principals === null) delete inv.governance.principals; else inv.governance.principals = principals;
  if (section === null) delete inv.sections.principals; else if (section) inv.sections.principals = section;
  return from(inv);
}
const perm = (graph, id) => graph.permissions.filter((p) => p.principal.id === id);
const text = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const pages = ({ graph, inventory }) => ({
  governance: governanceReport({ graph, inventory, generator: 'SpartanAtlas test' }),
  audit: auditReport({ graph, inventory, generator: 'SpartanAtlas test', inventoryPath: 'memory/inventory.json' }),
});
const rolesTable = ({ graph, inventory }) => buildTables(graph, inventory, { generator: 'SpartanAtlas test' }).find((t) => t.name === 'Role assignments');

test('mapping: a name is matched by object ID without case, and only the name is carried', () => {
  const { graph } = withPrincipals([
    { id: OPS.toUpperCase(), displayName: '  Platform Operations  ', type: 'Group', mail: 'ops@example.invalid', userPrincipalName: 'ops@example.invalid' },
    { id: ADMIN, displayName: 'Megan Bowen', type: 'User' },
    { id: ADMIN, displayName: 'Second entry is ignored', type: 'User' },
    { id: 'eeeeeeee-0000-0000-0000-00000000dead', displayName: 'Nobody here', type: 'User' },
    { id: PIPELINE, displayName: '', type: 'ServicePrincipal' },
    { id: PIPELINE, displayName: 42 },
    null, 'text', { displayName: 'no id' },
  ]);
  assert.deepEqual(validateGraph(graph), []);
  assert.deepEqual(perm(graph, OPS).map((p) => p.principal.name), ['Platform Operations', 'Platform Operations']);
  assert.deepEqual(perm(graph, ADMIN).map((p) => p.principal), [{ id: ADMIN, type: 'User', node: null, name: 'Megan Bowen' }]);
  assert.equal('name' in perm(graph, PIPELINE)[0].principal, false, 'an empty or non-text name is not a name');
  // Nothing else about the person reaches the graph.
  assert.doesNotMatch(JSON.stringify(graph.permissions), /example\.invalid|Nobody here|Second entry/);
  assert.deepEqual(graph.discovery.sections.principals, { status: 'ok', count: 2 });
  // A malformed list is ignored.
  for (const bad of ['text', 7, { id: OPS, displayName: 'x' }]) assert.ok(withPrincipals(bad).graph.permissions.every((p) => !('name' in p.principal)));
});

test('mapping: control characters are removed, long names are cut, and redaction keeps ordinary names', () => {
  const { graph } = withPrincipals([
    { id: OPS, displayName: 'Platform\u0000\u001b[31m Operations\r\n', type: 'Group' },
    { id: ADMIN, displayName: 'N'.repeat(600), type: 'User' },
  ]);
  assert.equal(perm(graph, OPS)[0].principal.name, 'Platform [31m Operations');
  assert.equal(perm(graph, ADMIN)[0].principal.name.length, 256);
  for (const name of ['Megan Bowen', 'Platform Operations', 'Key Vault Secrets Officers', 'Password Reset Admins', 'sp-token-broker', "O'Neil, Alex (Contoso)"]) {
    assert.equal(redactText(name), name);
    assert.equal(redact(name).value, name);
    assert.equal(withPrincipals([{ id: ADMIN, displayName: name, type: 'User' }]).graph.permissions.find((p) => p.principal.id === ADMIN).principal.name, name);
  }
});

test('graph rules: the name is optional, and must be text when present', () => {
  const { graph } = withPrincipals([{ id: ADMIN, displayName: 'Megan Bowen', type: 'User' }]);
  const set = (name) => ({ ...graph, permissions: graph.permissions.map((p) => (p.principal.id === ADMIN ? { ...p, principal: { ...p.principal, name } } : p)) });
  assert.deepEqual(validateGraph(set('Megan Bowen')), []);
  for (const bad of ['', '   ', 7, null, {}]) assert.match(validateGraph(set(bad)).join('\n'), /principal\.name: must be a non-empty string when present/);
  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'spartanatlas-graph.schema.json'), 'utf8'));
  assert.equal(schema.properties.permissions.items.properties.principal.properties.name.type, 'string');
  assert.deepEqual(schema.properties.permissions.items.properties.principal.required, ['id']);
});

test('the name survives narrowing and splitting a graph', () => {
  const { graph } = withPrincipals([{ id: OPS, displayName: 'Platform Operations', type: 'Group' }]);
  const part = splitByGroup(graph).find((p) => p.group.name === 'rg-prod-web');
  assert.equal(perm(part.graph, OPS)[0].principal.name, 'Platform Operations');
  const { graph: narrowed } = selectGraph(graph, { group: 'rg-prod-web' });
  assert.equal(perm(narrowed, OPS)[0].principal.name, 'Platform Operations');
});

test('the helpers: name first with the ID beneath, and the ID alone exactly as before', () => {
  const named = { principal: { id: ADMIN, type: 'User', node: null, name: 'Megan Bowen' } };
  const bare = { principal: { id: ADMIN, type: 'User', node: null } };
  assert.equal(principalCell(named), `Megan Bowen<div class="muted small"><code>${ADMIN}</code></div>`);
  assert.equal(principalCell(bare), `<code>${ADMIN}</code>`);
  assert.equal(principalWithType(named), `Megan Bowen (User)<div class="muted small"><code>${ADMIN}</code></div>`);
  assert.equal(principalWithType(bare), `User <code>${ADMIN}</code>`);
  assert.equal(principalText(named), 'Megan Bowen (User)');
  assert.equal(principalText(bare), '');
  const hostile = { principal: { id: XSS, type: XSS, name: XSS } };
  for (const html of [principalCell(hostile), principalWithType(hostile)]) assert.doesNotMatch(html, /<img|<\/script>|"'/);
});

test('reports: "Name (type)" with the ID in smaller text, and the ID alone for a principal without a name', () => {
  const loaded = withPrincipals([{ id: OPS, displayName: 'Platform Operations', type: 'Group' }, { id: ADMIN, displayName: 'Megan Bowen', type: 'User' }]);
  const { governance, audit } = pages(loaded);
  assert.ok(governance.includes(`Megan Bowen<div class="muted small"><code>${ADMIN}</code></div>`));
  assert.ok(governance.includes(`Platform Operations<div class="muted small"><code>${OPS}</code></div>`));
  assert.ok(governance.includes(`<td><code>${PIPELINE}</code></td>`), 'no name: the ID as before');
  assert.match(text(governance), /id-web · managed identity of Managed identity/);
  assert.ok(audit.includes(`Megan Bowen (User)<div class="muted small"><code>${ADMIN}</code></div>`));
  assert.ok(audit.includes(`ServicePrincipal <code>${PIPELINE}</code>`));
  // One sentence about names, not one per row.
  for (const html of [governance, audit]) {
    assert.equal((html.match(/shown by the display name that discovery read from Microsoft Entra ID/g) ?? []).length, 1);
    assert.match(text(html), /Principal names Read 2 records/);
  }
  // The finding that names a principal says who, after the sentence it always had.
  const finding = loaded.graph.findings.find((f) => f.kind === 'permission');
  assert.match(finding.detail, /^A user holds Owner on a whole subscription \(Atlas Outfitters Production\), so it can change every resource under that scope and grant access to others\. Its name in the directory is Megan Bowen\. /);
  assert.match(text(governance), /Its name in the directory is Megan Bowen\./);
});

test('reports: names not requested, denied, or an older inventory', () => {
  const requested = pages(withPrincipals(null, { status: 'not-requested' }));
  const older = pages(withPrincipals(null, null));
  for (const p of [requested, older]) {
    for (const html of [p.governance, p.audit]) {
      assert.equal((html.match(/shown by their directory object ID: their names live in Microsoft Entra ID, which this inventory does not read because discovery ran without <code>-PrincipalNames<\/code>\./g) ?? []).length, 1, 'one sentence, not one per row');
      assert.match(text(html), /Principal names Not requested Run discovery with -PrincipalNames to include it\./);
      assert.doesNotMatch(html, /Megan Bowen|Platform Operations/);
      assert.ok(html.includes(`<code>${ADMIN}</code>`));
    }
  }
  // A section entry or none: the same pages.
  assert.equal(requested.governance, older.governance);
  const denied = pages(withPrincipals(null, { status: 'denied', message: `Microsoft Graph refused the read ${XSS}` }));
  assert.match(text(denied.governance), /shown by their directory object ID because principal names could not be read: Microsoft Graph refused the read/);
  assert.match(text(denied.governance), /Principal names Not read: access denied Microsoft Graph refused the read/);
  assert.doesNotMatch(denied.governance, /<img src=x/);
  assert.match(principalNamesNote({ principals: { status: 'error' } }), /could not be read\.$/);
  // An inventory read without -Governance has no row for names at all.
  assert.ok(!coverageRows({ resources: { status: 'ok', count: 1 } }).some((r) => /Principal names/.test(r[0])));
  assert.ok(!coverageRows({ roleAssignments: { status: 'not-requested' } }).some((r) => /Principal names/.test(r[0])));
  assert.ok(coverageRows({ roleAssignments: { status: 'ok', count: 1 } }).some((r) => /Principal names/.test(r[0])));
});

test('older inventories: no name anywhere, and the graph is what it was', () => {
  const older = withPrincipals(null, null);
  assert.ok(older.graph.permissions.every((p) => !('name' in p.principal)));
  assert.deepEqual(Object.keys(older.graph.permissions[0].principal), ['id', 'type', 'node']);
  assert.doesNotMatch(older.graph.findings.find((f) => f.kind === 'permission').detail, /Its name in the directory/);
  assert.ok(rolesTable(older).rows.every((r) => r.principalName === ''));
  assert.ok(!summarize(older.graph).discovery.sections.some((s) => s.name === 'principals'));
  for (const sample of ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise']) {
    const g = normalizeAzureInventory(readFileSync(join(ROOT, 'examples', sample, 'inventory.json'), 'utf8'));
    assert.ok((g.permissions ?? []).every((p) => !('name' in p.principal)), sample);
  }
});

test('exports: a Principal name column beside the ID', () => {
  const table = rolesTable(withPrincipals([{ id: OPS, displayName: 'Platform Operations', type: 'Group' }, { id: ADMIN, displayName: '=HYPERLINK("x")', type: 'User' }]));
  const labels = table.columns.map((c) => c.label);
  assert.equal(labels[labels.indexOf('Principal ID') + 1], 'Principal name');
  assert.deepEqual(table.rows.filter((r) => r.principalId === OPS).map((r) => r.principalName), ['Platform Operations', 'Platform Operations']);
  assert.equal(table.rows.find((r) => r.principalId === PIPELINE).principalName, '');
  // Kept as text: the CSV and Excel writers guard cells that start like a formula.
  assert.equal(table.rows.find((r) => r.principalId === ADMIN).principalName, '=HYPERLINK("x")');
  assert.match(table.description, /-PrincipalNames/);
});

test('a hostile display name is text everywhere', () => {
  const loaded = withPrincipals([{ id: OPS, displayName: XSS, type: 'Group' }, { id: ADMIN, displayName: XSS, type: 'User' }]);
  const { graph, inventory } = loaded;
  assert.equal(perm(graph, ADMIN)[0].principal.name, XSS);
  const { governance, audit } = pages(loaded);
  const before = withPrincipals(null, null);
  const diff = compareSnapshots({ before: { graph: { ...before.graph, permissions: before.graph.permissions.filter((p) => p.principal.id !== ADMIN) }, inventory: before.inventory }, after: loaded });
  assert.equal(diff.permissions.added.length, 1);
  const change = changeReport({ diff, generator: 'SpartanAtlas test' });
  const explorer = explorerPage({ graph, title: 'Explore', subtitle: 'Fictional', relationText: RELATIONSHIP_TEXT, generator: 'SpartanAtlas test' });
  for (const [name, html] of Object.entries({ governance, audit, change })) {
    assert.doesNotMatch(html, /<img src=x|onerror=alert\(1\)>"/, `${name} has no markup from the name`);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), `${name} shows the name as text`);
  }
  assert.ok(change.includes('(User)<div class="muted small">'));
  // The explorer carries the finding text as data; the name cannot close its data block.
  const data = explorer.match(/<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/)[1];
  assert.doesNotMatch(data, /<img|<\/script/i);
  assert.ok(JSON.stringify(JSON.parse(data)).includes('Its name in the directory is <img src=x'), 'the finding text is in the data, as text');
  const table = rolesTable(loaded);
  assert.equal(table.rows.find((r) => r.principalId === ADMIN).principalName, XSS);
});

test('diff keys on the principal ID: a name that appears, changes or goes is not a change', () => {
  const none = withPrincipals(null, null);
  const named = withPrincipals([{ id: OPS, displayName: 'Platform Operations', type: 'Group' }, { id: ADMIN, displayName: 'Megan Bowen', type: 'User' }]);
  const renamed = withPrincipals([{ id: OPS, displayName: 'Cloud Platform Team', type: 'Group' }, { id: ADMIN, displayName: 'Megan B.', type: 'User' }]);
  for (const [before, after] of [[none, named], [named, none], [named, renamed]]) {
    const d = compareSnapshots({ before, after });
    assert.deepEqual([d.permissions.added.length, d.permissions.removed.length], [0, 0]);
  }
});
