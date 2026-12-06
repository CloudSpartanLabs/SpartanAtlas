// Governance detail (-GovernanceDetail): how the seven lists reach the graph, how
// they are linked and narrowed, what the analysis says and does not say, and that
// a part that was not read never looks empty or clean. Only fictional data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { azureCategoryKey, azureRoleFacts, azureRoleFactsFor } from '../src/providers/azure/governance.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { accessAt, accessMatrix, exemptionStatus, governanceAt, locksAt, policyAt, policyOverview, resolveScope, retrievedTime, roleNotes, scopeChain, ACCESS_CAVEAT } from '../src/analysis/access.mjs';
import { governanceReport, auditReport, summaryReport } from '../src/report/pages.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { MATRIX_CAP, scopeGovernanceHtml } from '../src/report/governance-sections.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { toCsv } from '../src/export/csv.mjs';
import { providerProfile } from '../src/providers/registry.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const SAMPLE_PATH = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const SAMPLE = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'));
const PROD = '11111111-1111-1111-1111-111111111111';
const SHARED = '22222222-2222-2222-2222-222222222222';
const DETAIL = ['policyAssignments', 'policyDefinitions', 'policyExemptions', 'secureScores', 'defenderPlans', 'roleDefinitions', 'locks'];
const XSS = '<img src=x onerror=alert(1)>"\'</script>';
const clone = (x) => JSON.parse(JSON.stringify(x));
const from = (inventory) => ({ graph: normalizeAzureInventory(JSON.stringify(inventory, null, 2), { sourcePath: 'memory/inventory.json' }), inventory });
const sample = (change) => { const inv = clone(SAMPLE); change?.(inv); return from(inv); };
/** The sample as discovery wrote it before governance detail existed. */
const withoutDetail = () => sample((inv) => { for (const k of DETAIL) { delete inv.governance[k]; delete inv.sections[k]; } });
const text = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const sectionHtml = (html, id) => { const i = html.indexOf(`aria-labelledby="${id}-h"`); assert.ok(i >= 0, `section ${id}`); const j = html.indexOf('</section>', i); return html.slice(i, j); };
const target = (graph, name) => { const r = resolveScope(graph, name); assert.ok(r.target, `${name}: ${r.problems}`); return r.target; };
const cli = (...args) => execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
const tableOf = (loaded, name) => buildTables(loaded.graph, loaded.inventory, { generator: 'SpartanAtlas test' }).find((t) => t.name === name);

test('mapping: the seven lists become a neutral governance section, each entry with evidence', () => {
  const { graph } = sample();
  assert.deepEqual(validateGraph(graph), []);
  const g = graph.governance;
  assert.deepEqual(Object.keys(g), ['policies', 'posture', 'plans', 'roles', 'locks']);
  assert.deepEqual(Object.keys(g.policies), ['assignments', 'definitions', 'exemptions']);
  assert.deepEqual([g.policies.assignments.length, g.policies.definitions.length, g.policies.exemptions.length, g.posture.length, g.plans.length, g.roles.length, g.locks.length], [3, 3, 3, 1, 5, 5, 3]);

  const baseline = g.policies.assignments.find((a) => a.name === 'atlas-baseline');
  assert.equal(baseline.displayName, 'Atlas security baseline');
  assert.equal(baseline.definitionKind, 'initiative');
  assert.equal(baseline.enforced, true);
  assert.equal(baseline.excludedScopes.length, 1);
  const tagging = g.policies.assignments.find((a) => a.name === 'atlas-tagging');
  assert.deepEqual([tagging.enforcement, tagging.enforced], ['DoNotEnforce', false]);

  const initiative = g.policies.definitions.find((d) => d.kind === 'initiative');
  assert.deepEqual([initiative.memberCount, initiative.custom, initiative.id], [14, true, baseline.definition]);
  const builtin = g.policies.definitions.find((d) => d.custom === false);
  assert.deepEqual([builtin.kind, builtin.memberCount, builtin.effect, builtin.scope], ['policy', null, 'deny', null]);
  assert.equal(g.policies.definitions.find((d) => d.name === 'atlas-require-data-classification').effectIsDefault, true);

  assert.deepEqual(g.posture.map((s) => [s.account, s.accountName, s.current, s.max, s.percentage, s.weight]), [[PROD, 'Atlas Outfitters Production', 38.5, 58, 0.6638, 120]]);
  assert.deepEqual(g.plans.filter((p) => p.account === PROD).map((p) => [p.name, p.tier, p.on, p.subPlan]),
    [['VirtualMachines', 'Standard', true, 'P2'], ['StorageAccounts', 'Standard', true, 'DefenderForStorageV2'], ['SqlServers', 'Free', false, null]]);

  const owner = g.roles.find((r) => r.name === 'Owner');
  assert.deepEqual([owner.custom, owner.wildcard, owner.allowsEverything, owner.counts.actions, owner.actions], [false, true, true, 1, ['*']]);
  assert.deepEqual(g.locks.map((l) => [l.name, l.level, l.prevents]), [['atlas-data-nodelete', 'CanNotDelete', 'delete'], ['atlas-kv-readonly', 'ReadOnly', 'change-and-delete'], ['atlas-shared-nodelete', 'CanNotDelete', 'delete']]);

  // Every entry points at the inventory field it was read from.
  const lines = readFileSync(SAMPLE_PATH, 'utf8').split('\n');
  for (const list of [g.policies.assignments, g.policies.definitions, g.policies.exemptions, g.posture, g.plans, g.roles, g.locks]) {
    for (const x of list) {
      assert.match(x.evidence[0].pointer, /^\/governance\/(policyAssignments|policyDefinitions|policyExemptions|secureScores|defenderPlans|roleDefinitions|locks)\/\d+\//);
      assert.ok(x.evidence[0].line > 0 && x.evidence[0].line <= lines.length);
    }
  }
  assert.match(lines[g.locks[1].evidence[0].line - 1], /atlas-kv-readonly/);
});

test('mapping: a number Azure did not return stays null, a missing list stays absent, and neither becomes zero or empty', () => {
  const { graph } = sample((inv) => {
    inv.governance.secureScores = [{ id: `/subscriptions/${PROD}/providers/Microsoft.Security/secureScores/ascScore`, subscriptionId: PROD, name: 'ascScore', displayName: 'ASC score', current: null, max: null, percentage: null, weight: null }];
    inv.governance.roleDefinitions[0] = { ...inv.governance.roleDefinitions[0], custom: null, actionCount: null, hasWildcardAction: null, allowsEveryAction: null };
    delete inv.governance.roleDefinitions[0].actions;
    delete inv.governance.locks;
    delete inv.governance.defenderPlans;
    inv.sections.locks = { status: 'denied', message: 'AuthorizationFailed' };
    delete inv.sections.defenderPlans;
  });
  assert.deepEqual(validateGraph(graph), []);
  const g = graph.governance;
  assert.deepEqual([g.posture[0].current, g.posture[0].max, g.posture[0].percentage, g.posture[0].weight], [null, null, null, null]);
  assert.deepEqual([g.roles[0].custom, g.roles[0].wildcard, g.roles[0].allowsEverything, g.roles[0].counts.actions], [null, null, null, null]);
  assert.ok(!('actions' in g.roles[0]), 'action lists are carried only when the inventory has them');
  assert.ok(!('locks' in g) && !('plans' in g), 'a list that was not read is absent, not []');
  assert.deepEqual(roleNotes(g.roles[0]), [], 'an unknown role is not described as narrow or broad');

  const html = governanceReport({ graph, inventory: {}, generator: 'SpartanAtlas test' });
  const posture = text(sectionHtml(html, 'posture'));
  assert.match(posture, /Atlas Outfitters Production ASC score not returned not returned not returned not returned/);
  assert.match(posture, /Atlas Outfitters Shared Services — not returned/);
  assert.doesNotMatch(posture, /Production ASC score 0\b/);
});

test('mapping: malformed entries are skipped and control characters do not survive', () => {
  const { graph } = sample((inv) => {
    inv.governance.locks.push(null, 7, { name: 'no-id' }, { id: '/subscriptions/x/providers/Microsoft.Authorization/locks/no-scope', name: 'no-scope' });
    inv.governance.policyAssignments.push({ id: 5 }, 'text');
    inv.governance.secureScores.push({ name: 'no-subscription', current: 1 });
    inv.governance.locks[0].name = 'atlas\u0000-data\u001b[31m';
    inv.governance.policyExemptions[0].expiresOn = 'not a date';
  });
  assert.deepEqual(validateGraph(graph), []);
  assert.equal(graph.governance.locks.length, 3);
  assert.equal(graph.governance.policies.assignments.length, 3);
  assert.equal(graph.governance.posture.length, 1);
  assert.equal(graph.governance.locks[0].name, 'atlas -data [31m');
  assert.equal(graph.governance.policies.exemptions[0].expiresOn, null);
});

test('id matching: scopes link to nodes and containers by full ID without case, and stay unlinked when the target is not in the inventory', () => {
  const { graph } = sample((inv) => {
    const kv = inv.governance.locks.find((l) => l.name === 'atlas-kv-readonly');
    kv.scope = kv.scope.toUpperCase();
    const data = inv.governance.locks.find((l) => l.name === 'atlas-data-nodelete');
    data.scope = data.scope.replace('resourceGroups', 'RESOURCEGROUPS').replace('rg-prod-data', 'RG-Prod-Data');
    inv.governance.locks.push({ id: `/subscriptions/${PROD}/resourceGroups/rg-elsewhere/providers/Microsoft.Storage/storageAccounts/stgone/providers/Microsoft.Authorization/locks/gone`, name: 'gone', subscriptionId: PROD, scope: `/subscriptions/${PROD}/resourceGroups/rg-elsewhere/providers/Microsoft.Storage/storageAccounts/stgone`, level: 'ReadOnly' });
    inv.governance.policyAssignments.push({ id: '/providers/Microsoft.Management/managementGroups/mg-other/providers/Microsoft.Authorization/policyAssignments/other', name: 'other', displayName: 'Other', scope: '/providers/Microsoft.Management/managementGroups/mg-other', policyDefinitionId: null, enforcementMode: null, definitionKind: 'policy', notScopes: [] });
  });
  assert.deepEqual(validateGraph(graph), []);
  const lock = (name) => graph.governance.locks.find((l) => l.name === name);
  const kvNode = graph.nodes.find((n) => n.name === 'kv-prod-atlas');
  assert.deepEqual([lock('atlas-kv-readonly').scope.kind, lock('atlas-kv-readonly').scope.node, lock('atlas-kv-readonly').scope.container], ['resource', kvNode.id, null]);
  const dataGroup = graph.containers.find((c) => c.kind === 'group' && c.name === 'rg-prod-data');
  assert.deepEqual([lock('atlas-data-nodelete').scope.kind, lock('atlas-data-nodelete').scope.node, lock('atlas-data-nodelete').scope.container], ['group', null, dataGroup.id]);
  assert.equal(lock('atlas-shared-nodelete').scope.container, graph.containers.find((c) => c.kind === 'account' && c.name === 'Atlas Outfitters Shared Services').id);
  // Not in the inventory: the ID is kept, nothing is invented, and no node is created for it.
  assert.deepEqual([lock('gone').scope.node, lock('gone').scope.container, lock('gone').scope.name], [null, null, 'stgone']);
  assert.ok(!graph.nodes.some((n) => n.name === 'stgone'));
  const other = graph.governance.policies.assignments.find((a) => a.name === 'other');
  assert.deepEqual([other.scope.kind, other.scope.node, other.scope.container, other.enforced, other.definition], ['management-group', null, null, null, null]);
  assert.equal(graph.governance.policies.assignments.find((a) => a.name === 'atlas-baseline').scope.container, graph.containers.find((c) => c.name === 'Atlas Outfitters').id);
  // An unknown reference is a validation error, not a silent dangling link.
  const broken = clone(graph);
  broken.governance.locks[0].scope.container = 'azure:/nowhere';
  broken.governance.posture[0].current = 'high';
  assert.deepEqual(validateGraph(broken).map((e) => e.replace(/:.*/, '')).sort(), ['governance.locks[0].scope.container', 'governance.posture[0].current']);
});

test('findings: every finding carries a neutral category key, and the provider text is left as it was', () => {
  const { graph } = sample((inv) => {
    inv.governance.advisor[0].category = 'HighAvailability';
    inv.governance.advisor[1].category = 'OperationalExcellence';
    inv.governance.advisor[2].category = 'Performance';
  });
  for (const f of graph.findings) assert.ok('categoryKey' in f, f.id);
  const advisor = graph.findings.filter((f) => f.source === 'azure-advisor');
  assert.deepEqual(advisor.map((f) => [f.category, f.categoryKey]).sort(), [['Cost', 'cost'], ['HighAvailability', 'reliability'], ['OperationalExcellence', 'operational-excellence'], ['Performance', 'performance']]);
  assert.ok(graph.findings.filter((f) => f.source === 'defender-for-cloud').every((f) => f.categoryKey === 'security'));
  assert.ok(graph.findings.filter((f) => f.source === 'spartanatlas' || f.source === 'azure-policy').every((f) => f.categoryKey === null));
  assert.deepEqual(['Cost', 'security', 'HighAvailability', 'Reliability', 'Operational Excellence', 'operational-excellence', 'Nonsense', null].map(azureCategoryKey),
    ['cost', 'security', 'reliability', 'reliability', 'operational-excellence', 'operational-excellence', null, null]);
  // A policy state knows its assignment, so compliance can be counted per assignment.
  assert.ok(graph.findings.filter((f) => f.kind === 'compliance').every((f) => /\/policyassignments\/atlas-(baseline|tagging)$/.test(f.assignment)));
});

test('selection: narrowing keeps what is on, inside or above the selection, and nothing else', () => {
  const { graph } = sample();
  const names = (list) => list.map((x) => x.name).sort();
  const web = selectGraph(graph, { group: 'rg-prod-web' }).graph;
  assert.deepEqual(validateGraph(web), []);
  assert.deepEqual(names(web.governance.policies.assignments), ['atlas-baseline', 'atlas-tagging'], 'the data group\'s own assignment does not apply to the web group');
  assert.deepEqual(names(web.governance.policies.exemptions), ['atlas-legacy-tls', 'atlas-web-tagging']);
  assert.deepEqual(names(web.governance.policies.definitions), ['atlas-require-data-classification', 'atlas-security-baseline'], 'definitions follow the assignments that are kept');
  assert.deepEqual(names(web.governance.locks), []);
  assert.deepEqual([web.governance.posture.length, names(web.governance.plans)], [1, ['SqlServers', 'StorageAccounts', 'VirtualMachines']], 'posture and plans of the selection\'s own account only');

  const data = selectGraph(graph, { group: 'rg-prod-data' }).graph;
  assert.deepEqual(names(data.governance.policies.assignments), ['atlas-baseline', 'atlas-data-locations', 'atlas-tagging']);
  assert.deepEqual(names(data.governance.policies.exemptions), ['atlas-legacy-tls', 'atlas-sql-migration']);
  assert.deepEqual(names(data.governance.locks), ['atlas-data-nodelete', 'atlas-kv-readonly']);

  const shared = selectGraph(graph, { account: SHARED }).graph;
  assert.deepEqual(names(shared.governance.policies.assignments), ['atlas-baseline']);
  assert.deepEqual(names(shared.governance.locks), ['atlas-shared-nodelete']);
  assert.deepEqual(shared.governance.posture, [], 'no score was returned for that subscription: the list is there and empty of it');
  assert.deepEqual(names(shared.governance.plans), ['KeyVaults', 'VirtualMachines']);
  const usedRoles = new Set(shared.permissions.map((p) => p.roleId.split('/').pop().toLowerCase()));
  assert.deepEqual(shared.governance.roles.map((r) => r.id).sort(), [...usedRoles].sort(), 'role definitions follow the role assignments that are kept');

  // One resource: the lock on it, the lock on its group, and what sits above.
  const kv = selectGraph(graph, { resource: 'kv-prod-atlas' }).graph;
  assert.deepEqual(names(kv.governance.locks), ['atlas-data-nodelete', 'atlas-kv-readonly']);
  assert.deepEqual(names(kv.governance.policies.exemptions), ['atlas-legacy-tls'], 'the exemption on the SQL server does not apply to the key vault');

  // One diagram per group carries the same narrowing, with references that still resolve.
  for (const part of splitByGroup(graph)) {
    assert.deepEqual(validateGraph(part.graph), [], part.group.name);
    const expected = selectGraph(graph, { group: part.group.name }).graph.governance;
    assert.deepEqual(names(part.graph.governance.locks), names(expected.locks), part.group.name);
    assert.deepEqual(names(part.graph.governance.policies.assignments), names(expected.policies.assignments), part.group.name);
    assert.deepEqual(names(part.graph.governance.policies.exemptions), names(expected.policies.exemptions), part.group.name);
  }
});

test('selection: a scope that is not a container still applies when its ID is above the selected resource', () => {
  // A lock on a virtual network applies to its subnets: the subnet's ID sits under the network's.
  const { graph } = sample((inv) => {
    const vnet = inv.resources.find((r) => r.name === 'vnet-prod');
    inv.governance.locks.push({ id: `${vnet.id}/providers/Microsoft.Authorization/locks/atlas-vnet-nodelete`, name: 'atlas-vnet-nodelete', subscriptionId: PROD, scope: vnet.id, level: 'CanNotDelete' });
  });
  const subnet = selectGraph(graph, { resource: 'snet-web' }).graph;
  assert.deepEqual(validateGraph(subnet), []);
  assert.deepEqual(subnet.governance.locks.map((l) => l.name), ['atlas-vnet-nodelete']);
  assert.deepEqual(locksAt(graph, target(graph, 'snet-web')).locks.map((l) => [l.name, l.relation, l.inheritedFrom]), [['atlas-vnet-nodelete', 'inherited', 'vnet-prod']]);
  assert.deepEqual(locksAt(graph, target(graph, 'vm-web-01')).locks, [], 'a resource that is only connected to the network is not inside it');

  // The hierarchy was not requested: scopes above the selection are still matched, others are not.
  const flat = sample((inv) => { delete inv.governance.containers; inv.sections.containers = { status: 'not-requested' }; }).graph;
  assert.deepEqual(validateGraph(flat), []);
  const data = selectGraph(flat, { group: 'rg-prod-data' }).graph;
  assert.ok(data.governance.locks.some((l) => l.name === 'atlas-kv-readonly'));
  assert.ok(!data.governance.locks.some((l) => l.name === 'atlas-shared-nodelete'), 'a lock on another subscription does not apply');
  assert.ok(data.governance.policies.assignments.some((a) => a.name === 'atlas-tagging'), 'the subscription is above the group');
  assert.ok(accessAt(flat, target(flat, 'kv-prod-atlas')).levels.some((l) => l.relation === 'inherited' && l.assignments.some((a) => a.role === 'Owner')), 'the subscription-level Owner is still reported as assigned above');
});

test('inherited access: each scope level is listed, nearest first, and worded as assigned, never as access', () => {
  const { graph } = sample();
  const kv = target(graph, 'kv-prod-atlas');
  assert.deepEqual(scopeChain(graph, kv).map((c) => [c.kind, c.name, c.level]), [['resource', 'kv-prod-atlas', 0], ['group', 'rg-prod-data', 1], ['account', 'Atlas Outfitters Production', 2], ['management-group', 'Workloads', 3], ['management-group', 'Atlas Outfitters', 4]]);
  const a = accessAt(graph, kv);
  assert.equal(a.read, true);
  assert.deepEqual(a.levels.map((l) => [l.scope.name, l.relation, l.inheritedFrom, l.assignments.map((x) => x.role)]), [
    ['kv-prod-atlas', 'direct', null, ['Key Vault Secrets User']],
    ['rg-prod-data', 'inherited', 'rg-prod-data', ['Reader']],
    ['Atlas Outfitters Production', 'inherited', 'Atlas Outfitters Production', ['Owner']],
    ['Workloads', 'inherited', 'Workloads', []],
    ['Atlas Outfitters', 'inherited', 'Atlas Outfitters', ['Reader']],
  ]);
  assert.equal(a.total, 4);
  const owner = a.levels[2].assignments[0];
  assert.deepEqual([owner.principal.name, owner.roleDefinition.allowsEverything, owner.roleDefinition.custom], ['Megan Bowen', true, false]);
  assert.match(owner.evidence[0].pointer, /^\/governance\/roleAssignments\/\d+\//, 'each inherited assignment keeps its evidence');
  // A child resource inherits through its parent resource too.
  assert.deepEqual(scopeChain(graph, target(graph, 'snet-web')).slice(0, 3).map((c) => c.name), ['snet-web', 'vnet-prod', 'rg-prod-network']);
  // A group and an account are targets too.
  assert.deepEqual(accessAt(graph, target(graph, 'rg-prod-web')).levels.map((l) => [l.relation, l.assignments.length]), [['direct', 1], ['inherited', 1], ['inherited', 0], ['inherited', 1]]);
  assert.equal(target(graph, PROD).kind, 'account');
  assert.match(resolveScope(graph, 'no-such-thing').problems[0], /Nothing in this inventory/);

  // The wording: "assigned at or above this scope", and never a statement that anyone has access.
  assert.match(ACCESS_CAVEAT, /^Assigned at or above this scope\./);
  assert.match(ACCESS_CAVEAT, /deny assignments, conditions/);
  const html = governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' });
  const audit = auditReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test', inventoryPath: 'memory/inventory.json' });
  const details = detailsPage({ graph, inventory: SAMPLE, title: 'Details' });
  const out = cli('access', SAMPLE_PATH, 'kv-prod-atlas');
  const detail = text(sectionHtml(html, 'access-detail'));
  assert.match(detail, /Assigned at or above each resource group/);
  assert.match(detail, /rg-prod-data 1 on this scope 1 inherited from Atlas Outfitters Production 1 inherited from Atlas Outfitters 3/);
  assert.match(detail, /Assigned, not effective\./);
  assert.match(detail, /Deny assignments, conditions on a role assignment/);
  assert.match(text(details), /Access at or above this scope/);
  assert.match(text(details), /Megan Bowen cccccccc-0000-0000-0000-000000000001 Atlas Outfitters Production Subscription · inherited from Atlas Outfitters Production/);
  assert.match(out, /Role assignments, assigned at or above this scope:/);
  assert.match(out, /Owner \[allows every action\] {2}Megan Bowen \(User, cccccccc-0000-0000-0000-000000000001\)\n {6}subscription Atlas Outfitters Production, inherited from Atlas Outfitters Production/);
  assert.match(out, /Assigned, not effective: Deny assignments/);
  // Checked on the parts this feature writes (the findings carry their own, older wording).
  const scoped = scopeGovernanceHtml(graph, kv);
  const own = [...['policy', 'posture', 'access-detail', 'locks'].map((id) => [`governance report, ${id}`, text(sectionHtml(html, id))]), ['audit report', text(sectionHtml(audit, 'governance-detail'))],
    ['details', text(`${scoped.access} ${scoped.policy} ${scoped.locks}`)], ['access command', out], ['access matrix', cli('access', SAMPLE_PATH)], ['access for a group', cli('access', SAMPLE_PATH, 'rg-prod-web')]];
  for (const [name, body] of own) {
    assert.doesNotMatch(body, /\b(has|have|having|holds?|grants?|granted|gives?) (full |effective |verified )?access\b|\bcan (read|write|delete|manage)\b|effective (access|permissions?)\b/i, `${name}: access is never stated as a fact`);
  }
});

test('access: role assignments that were not read are "not read", never an empty answer', () => {
  const { graph } = sample((inv) => { delete inv.governance.roleAssignments; inv.sections.roleAssignments = { status: 'denied', message: 'AuthorizationFailed' }; });
  const a = accessAt(graph, target(graph, 'kv-prod-atlas'));
  assert.deepEqual([a.read, a.total], [false, 0]);
  const html = governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' });
  assert.match(text(sectionHtml(html, 'access-detail')), /Role assignments were not read, so access at or above each scope and the access matrix are not shown\. This is not the same as no assignments\./);
  assert.match(text(detailsPage({ graph, inventory: SAMPLE, title: 'Details' })), /Role assignments could not be read: AuthorizationFailed\. That is not the same as none\./);
  assert.ok(!buildTables(graph, SAMPLE, {}).some((t) => t.name === 'Access matrix'));
  // Read, with nothing returned, is a different answer.
  const none = sample((inv) => { inv.governance.roleAssignments = []; inv.sections.roleAssignments = { status: 'empty', count: 0 }; }).graph;
  assert.deepEqual([accessAt(none, target(none, 'kv-prod-atlas')).read, accessAt(none, target(none, 'kv-prod-atlas')).total], [true, 0]);
  assert.match(text(sectionHtml(governanceReport({ graph: none, inventory: SAMPLE, generator: 'SpartanAtlas test' }), 'access-detail')), /No role assignment was returned\./);
});

test('access matrix: principal, scope and role, joined with the role definition, capped in the report with the rest in the export', () => {
  const { graph } = sample();
  const m = accessMatrix(graph);
  assert.equal(m.length, 7);
  assert.deepEqual(m.map((r) => [r.principalName ?? r.principalId.slice(0, 8), r.scopeKind, r.role, r.allowsEverything]), [
    ['aaaaaaaa', 'resource', 'Key Vault Secrets User', false], ['aaaaaaaa', 'resource', 'Storage Blob Data Reader', false], ['aaaaaaaa', 'group', 'Reader', false],
    ['dddddddd', 'management-group', 'Reader', false], ['Megan Bowen', 'account', 'Owner', true], ['Platform Operations', 'account', 'Reader', false], ['Platform Operations', 'group', 'Contributor', true],
  ]);
  assert.ok(m.every((r) => r.roleRead && r.evidence.length));
  // A role whose definition was not read is not described at all.
  const partial = sample((inv) => { inv.governance.roleDefinitions = inv.governance.roleDefinitions.filter((d) => d.roleName !== 'Owner'); });
  const owner = accessMatrix(partial.graph).find((r) => r.role === 'Owner');
  assert.deepEqual([owner.roleRead, owner.custom, owner.wildcard, owner.allowsEverything], [false, null, null, null]);
  assert.equal(tableOf(partial, 'Access matrix').rows.find((r) => r.role === 'Owner').allowsEverything, 'role not read');

  // More assignments than the report shows: the report says how many are in the export, and the export has them all.
  const many = sample((inv) => {
    const base = inv.governance.roleAssignments[0];
    for (let i = 0; i < MATRIX_CAP + 15; i += 1) inv.governance.roleAssignments.push({ ...base, id: `${base.id}-${i}`, principalId: `eeeeeeee-0000-0000-0000-${String(i).padStart(12, '0')}` });
  });
  const total = many.graph.permissions.length;
  const section = text(sectionHtml(governanceReport({ graph: many.graph, inventory: many.inventory, generator: 'SpartanAtlas test' }), 'access-detail'));
  assert.match(section, new RegExp(`Showing the first ${MATRIX_CAP} of ${total} rows: ${total - MATRIX_CAP} more in the export`));
  assert.equal(tableOf(many, 'Access matrix').rows.length, total);
});

test('role definitions: the helper for the broad role check reads custom and wildcard roles, and says nothing about a role it did not read', () => {
  const inv = clone(SAMPLE);
  const CUSTOM = '99999999-9999-9999-9999-999999999999';
  inv.governance.roleDefinitions.push({ id: `/subscriptions/${PROD}/providers/Microsoft.Authorization/roleDefinitions/${CUSTOM.toUpperCase()}`, name: CUSTOM.toUpperCase(), roleName: 'Atlas Deployer', type: 'CustomRole', custom: true, actionCount: 2, notActionCount: 0, dataActionCount: 0, notDataActionCount: 0, hasWildcardAction: true, allowsEveryAction: false });
  const facts = azureRoleFacts(inv);
  assert.deepEqual(azureRoleFactsFor(facts, `/subscriptions/${PROD}/providers/Microsoft.Authorization/roleDefinitions/${CUSTOM}`), { name: 'Atlas Deployer', custom: true, wildcard: true, allowsEverything: false, counts: { actions: 2, notActions: 0, dataActions: 0, notDataActions: 0 } });
  const owner = inv.governance.roleAssignments.find((a) => a.roleName === 'Owner');
  assert.equal(azureRoleFactsFor(facts, owner.roleDefinitionId.toUpperCase()).allowsEverything, true);
  assert.equal(azureRoleFactsFor(facts, '/providers/Microsoft.Authorization/roleDefinitions/00000000-0000-0000-0000-000000000000'), null);
  assert.equal(azureRoleFacts({}).size, 0);
  assert.equal(azureRoleFacts({ governance: { roleDefinitions: 'nonsense' } }).size, 0);

  const { graph } = from(inv);
  assert.deepEqual(roleNotes(graph.governance.roles.find((r) => r.name === 'Atlas Deployer')), ['custom role', 'has wildcard actions']);
  assert.deepEqual(roleNotes(graph.governance.roles.find((r) => r.name === 'Owner')), ['allows every action']);
  assert.deepEqual(roleNotes(graph.governance.roles.find((r) => r.name === 'Key Vault Secrets User')), []);
  assert.deepEqual(roleNotes(null), []);
});

test('policy: compliance per assignment, initiatives with member counts, and exclusions', () => {
  const { graph } = sample();
  const o = policyOverview(graph);
  assert.deepEqual(o.read, { assignments: true, definitions: true, exemptions: true });
  assert.deepEqual(o.assignments.map((a) => [a.name, a.definitionName, a.definitionRead, a.nonCompliant, a.nonCompliantResources, a.exemptions.length]), [
    ['atlas-baseline', 'Atlas security baseline', true, 2, 2, 2], ['atlas-tagging', 'Require a dataClassification tag on resources', true, 1, 1, 1], ['atlas-data-locations', 'Allowed locations', true, 0, 0, 0],
  ]);
  assert.equal(o.unmatchedFindings, 0);
  assert.deepEqual(o.initiatives.map((d) => [d.name, d.memberCount]), [['atlas-security-baseline', 14]]);
  // The findings counted are the existing compliance findings, by ID.
  const ids = new Set(graph.findings.filter((f) => f.kind === 'compliance').map((f) => f.id));
  assert.ok(o.assignments.flatMap((a) => a.findings).every((id) => ids.has(id)));

  // What reaches one scope, and an assignment that excludes it.
  const sql = policyAt(graph, target(graph, 'sql-prod-atlas'));
  assert.deepEqual(sql.assignments.map((a) => [a.name, a.relation, a.inheritedFrom, a.excluded]), [['atlas-data-locations', 'inherited', 'rg-prod-data', false], ['atlas-tagging', 'inherited', 'Atlas Outfitters Production', false], ['atlas-baseline', 'inherited', 'Atlas Outfitters', false]]);
  assert.deepEqual(sql.exemptions.map((x) => [x.name, x.relation]), [['atlas-sql-migration', 'direct'], ['atlas-legacy-tls', 'inherited']]);
  assert.equal(sql.nonCompliant.length, 1);
  const sandbox = policyAt(graph, target(graph, 'rg-prod-sandbox'));
  assert.deepEqual(sandbox.assignments.map((a) => [a.name, a.excluded]), [['atlas-tagging', false], ['atlas-baseline', true]]);

  // A state whose assignment was not read is counted apart, not dropped and not attached to another.
  const partial = sample((inv) => { inv.governance.policyAssignments = inv.governance.policyAssignments.filter((a) => a.name !== 'atlas-tagging'); });
  assert.equal(policyOverview(partial.graph).unmatchedFindings, 1);
  const report = text(sectionHtml(governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' }), 'policy'));
  assert.match(report, /Atlas security baseline atlas-security-baseline Initiative Custom 14 policies/);
  assert.match(report, /Atlas tagging Atlas Outfitters Production Subscription 1 1 1/);
  assert.match(report, /A count of 0 means none was reported for that assignment here, not that everything was evaluated\./);
  assert.match(report, /pip-unused Public IP address · rg-prod-network Atlas tagging/);
});

test('exemptions: expired and expiring are measured from the inventory\'s retrievedAt, never from the clock', () => {
  const day = 24 * 60 * 60 * 1000;
  const at = Date.parse('2026-12-05T00:00:00Z');
  const status = (expiresOn, when = at) => exemptionStatus({ expiresOn }, when);
  assert.deepEqual(status('2026-11-30T00:00:00Z'), { status: 'expired', days: -5 });
  assert.deepEqual(status('2026-12-04T23:59:59Z').status, 'expired');
  assert.deepEqual(status('2026-12-05T00:00:00Z'), { status: 'expires-soon', days: 0 });
  assert.deepEqual(status('2026-12-20T00:00:00Z'), { status: 'expires-soon', days: 15 });
  assert.deepEqual(status('2027-01-04T00:00:00Z'), { status: 'expires-soon', days: 30 });
  assert.deepEqual(status('2027-01-05T00:00:00Z'), { status: 'active', days: 31 });
  assert.deepEqual(status(null), { status: 'no-expiry', days: null });
  assert.deepEqual(status('2026-12-20T00:00:00Z', null), { status: 'unknown', days: null }, 'without a retrieval time nothing is computed');

  const { graph } = sample();
  assert.equal(retrievedTime(graph), at);
  assert.deepEqual(policyOverview(graph).exemptions.map((x) => [x.name, x.status, x.days]), [['atlas-sql-migration', 'expired', -5], ['atlas-web-tagging', 'expires-soon', 15], ['atlas-legacy-tls', 'no-expiry', null]]);

  // The same exemptions in an inventory retrieved a year earlier, and one retrieved far in the future:
  // the answer follows the inventory, whatever today's date is.
  const earlier = sample((inv) => { inv.retrievedAt = '2025-12-05T00:00:00Z'; });
  assert.deepEqual(policyOverview(earlier.graph).exemptions.map((x) => x.status), ['active', 'active', 'no-expiry']);
  const later = sample((inv) => { inv.retrievedAt = '2031-01-01T00:00:00Z'; });
  assert.deepEqual(policyOverview(later.graph).exemptions.map((x) => x.status), ['expired', 'expired', 'no-expiry']);
  // With the clock moved, the results do not move.
  const realNow = Date.now;
  try {
    Date.now = () => at + 400 * day;
    assert.deepEqual(policyOverview(graph).exemptions.map((x) => x.status), ['expired', 'expires-soon', 'no-expiry']);
    const html = text(sectionHtml(governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' }), 'policy'));
    assert.match(html, /SQL public access during migration .*2026-11-30 Expired before the inventory was retrieved 5 day\(s\) before the retrieval/);
    assert.match(html, /Web tier tagging catch-up .*2026-12-20 Expires within 30 days of the retrieval 15 day\(s\) after the retrieval/);
    assert.match(html, /measured from the time this inventory was retrieved \(2026-12-05\), not from today/);
  } finally { Date.now = realNow; }
  // No retrieval time: said, not guessed.
  const undated = sample((inv) => { delete inv.retrievedAt; });
  assert.deepEqual(policyOverview(undated.graph).exemptions.map((x) => x.status), ['unknown', 'unknown', 'no-expiry']);
  assert.match(text(governanceReport({ graph: undated.graph, inventory: undated.inventory, generator: 'SpartanAtlas test' })), /which this inventory does not record, so they are not computed/);
  assert.equal(tableOf(sample(), 'Policy exemptions').rows.find((r) => r.exemptionName === 'atlas-sql-migration').state, 'Expired before the inventory was retrieved');
});

test('locks: listed per scope with what they apply to, and a resource without one is not a finding', () => {
  const { graph } = sample();
  const kv = locksAt(graph, target(graph, 'kv-prod-atlas'));
  assert.deepEqual([kv.read, kv.locks.map((l) => [l.name, l.relation, l.inheritedFrom, l.prevents])], [true, [['atlas-kv-readonly', 'direct', null, 'change-and-delete'], ['atlas-data-nodelete', 'inherited', 'rg-prod-data', 'delete']]]);
  assert.deepEqual(locksAt(graph, target(graph, 'vm-web-01')), { read: true, state: { status: 'ok', message: null, failed: false, partial: false }, locks: [] });
  assert.deepEqual(locksAt(graph, target(graph, 'law-atlas')).locks.map((l) => [l.name, l.inheritedFrom]), [['atlas-shared-nodelete', 'Atlas Outfitters Shared Services']]);
  // Adding the locks adds no finding, and nothing flags the resources that have none.
  assert.equal(graph.findings.length, withoutDetail().graph.findings.length);
  assert.ok(!graph.findings.some((f) => /lock/i.test(`${f.title} ${f.detail ?? ''} ${f.check ?? ''}`)));
  const section = text(sectionHtml(governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' }), 'locks'));
  assert.match(section, /atlas-kv-readonly kv-prod-atlas Resource Read-only ReadOnly This resource/);
  assert.match(section, /atlas-data-nodelete rg-prod-data Resource group Cannot delete CanNotDelete Everything inside it/);
  assert.match(section, /A resource without a lock is not a finding by itself\./);
  // Locks read only in part: the rows are shown with a warning that others may exist.
  const partial = sample((inv) => { inv.sections.locks = { status: 'denied', message: 'AuthorizationFailed for 1 subscription', count: 3 }; });
  const partialText = text(sectionHtml(governanceReport({ graph: partial.graph, inventory: partial.inventory, generator: 'SpartanAtlas test' }), 'locks'));
  assert.match(partialText, /Management locks could only be read in part\. AuthorizationFailed for 1 subscription The rows below are what was read; others may exist\./);
  assert.match(partialText, /atlas-kv-readonly/);
});

test('reports: Advisor by category, the secure score as returned, and plans stated as existing', () => {
  const { graph } = sample();
  const html = governanceReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' });
  const cat = text(sectionHtml(html, 'by-category'));
  for (const heading of ['Cost 2', 'Security 1', 'Reliability 1', 'Performance 0', 'Operational excellence 0']) assert.ok(cat.includes(heading), heading);
  assert.match(cat, /No performance recommendation was returned\./);
  const posture = text(sectionHtml(html, 'posture'));
  assert.match(posture, /Atlas Outfitters Production ASC score 38\.5 58 0\.6638 120/);
  assert.match(posture, /Atlas Outfitters Shared Services — not returned not returned not returned not returned/);
  assert.match(posture, /which is not a score of zero/);
  assert.match(posture, /Existing plan/);
  assert.match(posture, /Atlas Outfitters Production SqlServers Free Off \(Free tier\)/);
  assert.match(posture, /Each row is an existing plan as it is set now\. It is not a recommendation to turn a plan on or off\./);
  assert.doesNotMatch(posture, /should (be )?(enable|turn)|we recommend|consider enabling|upgrade to/i);
  // The executive summary states the score with its numbers and mentions exemptions.
  const summary = text(summaryReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' }));
  assert.match(summary, /Secure score for Atlas Outfitters Production: 38\.5 of 58, as Microsoft Defender for Cloud returned it\./);
  assert.match(summary, /3 policy assignments apply to this scope, with 3 exemptions; 1 had expired when the inventory was retrieved; 1 ends within 30 days of it\./);
  // The audit report carries the detail as evidence.
  const audit = text(auditReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test', inventoryPath: 'memory/inventory.json' }));
  assert.match(audit, /Policy, access and locks in detail/);
  assert.match(audit, /Access matrix: principal, scope, role/);
  // No certification claims anywhere.
  for (const page of [html, summaryReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test' }), auditReport({ graph, inventory: SAMPLE, generator: 'SpartanAtlas test', inventoryPath: 'x.json' })]) {
    assert.doesNotMatch(text(page), /\bSOX\b|\bISO ?27001\b|\bNIST\b|\bSOC ?2\b|\bcertified\b|\bcompliant with\b/i);
  }
});

test('not requested never reads as clean: each of the seven parts says why it is missing', () => {
  const profile = providerProfile('azure');
  // Coverage ("What was read") lists the seven parts.
  const rows = (sections) => coverageRows(sections, { profile }).map((r) => r.map(text).map((c) => c.trim()));
  const full = rows(SAMPLE.sections);
  for (const label of ['Policy assignments', 'Policy definitions and initiatives', 'Policy exemptions', 'Defender for Cloud secure score', 'Defender for Cloud plans', 'Role definitions', 'Management locks']) {
    assert.ok(full.some((r) => r[0] === label && r[1] === 'Read'), label);
  }
  // Governance was asked for, the detail was not: the seven rows say so, with the switch that reads them.
  const bare = withoutDetail();
  const bareRows = rows(bare.inventory.sections);
  assert.equal(bareRows.filter((r) => r[1] === 'Not requested' && /Run discovery with -GovernanceDetail/.test(r[2])).length, 7);
  assert.equal(bare.graph.governance, undefined);

  // Some parts read, some not requested, some denied.
  const mixed = sample((inv) => {
    delete inv.governance.policyExemptions; delete inv.sections.policyExemptions;
    delete inv.governance.locks; inv.sections.locks = { status: 'denied', message: 'AuthorizationFailed' };
    delete inv.governance.secureScores; inv.sections.secureScores = { status: 'unavailable', message: 'Defender for Cloud is not registered' };
    delete inv.governance.roleDefinitions; inv.sections.roleDefinitions = { status: 'not-requested' };
    delete inv.governance.defenderPlans; inv.sections.defenderPlans = { status: 'error', message: 'Request timed out' };
  });
  const html = governanceReport({ graph: mixed.graph, inventory: mixed.inventory, generator: 'SpartanAtlas test' });
  const policy = text(sectionHtml(html, 'policy'));
  assert.match(policy, /Policy exemptions: not requested, so not shown\. This is not the same as none\. Run discovery with -GovernanceDetail/);
  assert.doesNotMatch(policy, /No policy exemption was returned/);
  const posture = text(sectionHtml(html, 'posture'));
  assert.match(posture, /Defender for Cloud secure score could not be read\. Defender for Cloud is not registered This is not the same as none\./);
  assert.match(posture, /Defender for Cloud plans could not be read\. Request timed out/);
  assert.doesNotMatch(posture, /No score was returned|No plan was returned|not returned not returned/);
  const locks = text(sectionHtml(html, 'locks'));
  assert.match(locks, /Management locks could not be read\. AuthorizationFailed This is not the same as none\./);
  assert.doesNotMatch(locks, /No lock was returned/);
  const access = text(sectionHtml(html, 'access-detail'));
  assert.match(access, /Role definitions: not requested, so not shown\./);
  assert.doesNotMatch(access, /allows every action|custom role/, 'without role definitions no role is described');
  // Per scope: not read, in the analysis, the details, the explorer and the command line.
  const kv = target(mixed.graph, 'kv-prod-atlas');
  const at = governanceAt(mixed.graph, kv);
  assert.deepEqual([at.locks.read, at.locks.locks, at.policy.read.exemptions, at.policy.read.assignments], [false, [], false, true]);
  assert.match(text(detailsPage({ graph: mixed.graph, inventory: mixed.inventory, title: 'Details' })), /Locks could not be read: AuthorizationFailed\. That is not the same as no lock\./);
  const explorer = explorerPage({ graph: mixed.graph, title: 'Explorer' });
  const data = JSON.parse(/<script[^>]*id="atlas-data"[^>]*>([\s\S]*?)<\/script>/.exec(explorer)[1]);
  const node = data.nodes.find((n) => n.n === 'kv-prod-atlas');
  assert.equal(node.gv.l, null, 'locks not read is null, not an empty list');
  assert.ok(Array.isArray(node.gv.a) && node.gv.a.length === 4);
  // The exports leave out a sheet for a list that was not read, and the Summary sheet says why.
  const tables = buildTables(mixed.graph, mixed.inventory, {});
  assert.ok(!tables.some((t) => ['Locks', 'Policy exemptions', 'Security score', 'Security plans', 'Role definitions'].includes(t.name)));
  const summary = new Map(tables[0].rows.map((r) => [r.item, r.value]));
  assert.match(summary.get('Discovery: Management locks'), /^Not read: .*AuthorizationFailed/);
  assert.match(summary.get('Discovery: Role definitions'), /^Not requested/);

  // Read and empty is different from not read, and says "returned".
  const empty = sample((inv) => { inv.governance.locks = []; inv.sections.locks = { status: 'empty', count: 0 }; inv.governance.policyExemptions = []; inv.sections.policyExemptions = { status: 'empty', count: 0 }; });
  const emptyHtml = governanceReport({ graph: empty.graph, inventory: empty.inventory, generator: 'SpartanAtlas test' });
  assert.match(text(sectionHtml(emptyHtml, 'locks')), /No lock was returned for this scope\./);
  assert.match(text(sectionHtml(emptyHtml, 'policy')), /No policy exemption was returned for this scope\./);
  assert.deepEqual(empty.graph.governance.locks, []);
});

test('hostile names are escaped in every page and neutralised in every export', () => {
  const FORMULA = '=HYPERLINK("http://example.invalid","x")';
  const loaded = sample((inv) => {
    inv.governance.policyAssignments[0].displayName = XSS;
    inv.governance.policyDefinitions[0].displayName = XSS;
    inv.governance.policyExemptions[0].displayName = XSS;
    inv.governance.policyExemptions[1].displayName = FORMULA;
    inv.governance.locks[0].name = XSS;
    inv.governance.locks[1].name = FORMULA;
    inv.governance.roleDefinitions[0].roleName = XSS;
    inv.governance.defenderPlans[0].name = XSS;
    inv.governance.defenderPlans[0].subPlan = XSS;
    inv.governance.secureScores[0].displayName = XSS;
    inv.governance.policyAssignments[1].displayName = 'AccountKey=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH==';
  });
  const { graph, inventory } = loaded;
  assert.deepEqual(validateGraph(graph), []);
  const pages = {
    governance: governanceReport({ graph, inventory, generator: 'SpartanAtlas test' }),
    audit: auditReport({ graph, inventory, generator: 'SpartanAtlas test', inventoryPath: 'memory/inventory.json' }),
    summary: summaryReport({ graph, inventory, generator: 'SpartanAtlas test' }),
    details: detailsPage({ graph, inventory, title: 'Details' }),
    explorer: explorerPage({ graph, title: 'Explorer' }),
  };
  for (const [name, html] of Object.entries(pages)) {
    assert.ok(!html.includes('<img src=x'), `${name}: markup from a name must not reach the page`);
    assert.ok(!/<\/script>"?'?\s*</.test(html.replace(/<\/script>\s*(<\/body>|<script|<\/head>|<style|<link|<main|<div|<header|<footer|<nav|<section)/g, '')), `${name}: a name must not close a script element`);
    assert.ok(!html.includes('abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'), `${name}: a secret-looking value in a name is not shown`);
    assert.match(html, /Content-Security-Policy/);
  }
  assert.ok(pages.governance.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // Exports: the value is kept as text, and a formula-leading cell cannot run.
  const tables = buildTables(graph, inventory, {});
  const names = ['Policy assignments', 'Policy definitions', 'Policy exemptions', 'Security score', 'Security plans', 'Role definitions', 'Locks', 'Access matrix'];
  for (const name of names) assert.ok(tables.some((t) => t.name === name), name);
  const exemptions = toCsv(tables.find((t) => t.name === 'Policy exemptions'));
  assert.ok(!/(^|,|\n)"?=HYPERLINK/.test(exemptions), 'a formula in a name is written as text');
  assert.ok(exemptions.includes('HYPERLINK'));
  assert.ok(!/(^|,|\n)"?=HYPERLINK/.test(toCsv(tables.find((t) => t.name === 'Locks'))));
  for (const name of names) assert.ok(!toCsv(tables.find((t) => t.name === name)).includes('abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'), name);
});

test('exports: a sheet per list and the access matrix, with the numbers as returned', () => {
  const loaded = sample();
  const tables = buildTables(loaded.graph, loaded.inventory, {});
  const rowsOf = (name) => tables.find((t) => t.name === name).rows;
  assert.deepEqual(['Policy assignments', 'Policy definitions', 'Policy exemptions', 'Security score', 'Security plans', 'Role definitions', 'Locks', 'Access matrix'].map((n) => rowsOf(n).length), [3, 3, 3, 1, 5, 5, 3, 7]);
  assert.deepEqual(rowsOf('Security score')[0], { account: 'Atlas Outfitters Production', accountId: PROD, score: 'ASC score', current: 38.5, max: 58, percentage: 0.6638, weight: 120 });
  const baseline = rowsOf('Policy assignments').find((r) => r.assignmentId === 'atlas-baseline');
  assert.deepEqual([baseline.scopeKind, baseline.scopeName, baseline.inInventory, baseline.definitionKind, baseline.enforcement, baseline.nonCompliant, baseline.resources, baseline.exemptions], ['management group', 'Atlas Outfitters', 'yes', 'initiative', 'Default', 2, 2, 2]);
  assert.deepEqual(rowsOf('Policy definitions').find((r) => r.kind === 'initiative').members, 14);
  const soon = rowsOf('Policy exemptions').find((r) => r.exemptionName === 'atlas-web-tagging');
  assert.deepEqual([soon.expiresOn, soon.state, soon.days, soon.covers], ['2026-12-20T00:00:00Z', 'Expires within 30 days of the retrieval', 15, 'whole assignment']);
  assert.deepEqual(rowsOf('Security plans').filter((r) => r.state.startsWith('Off')).map((r) => r.plan).sort(), ['SqlServers', 'VirtualMachines']);
  assert.deepEqual(rowsOf('Role definitions').find((r) => r.role === 'Reader'), { role: 'Reader', roleId: 'acdd72a7-3385-48ef-bd42-f606fba81ae7', custom: 'no', wildcard: 'yes', allowsEverything: 'no', actions: 1, notActions: 0, dataActions: 0, notDataActions: 0, assignments: 3, listed: '*/read' });
  assert.deepEqual(rowsOf('Locks').map((r) => [r.name, r.scopeKind, r.prevents, r.appliesTo]).sort(), [['atlas-data-nodelete', 'resource group', 'Cannot delete', 'everything inside it'], ['atlas-kv-readonly', 'resource', 'Read-only', 'this resource'], ['atlas-shared-nodelete', 'subscription', 'Cannot delete', 'everything inside it']]);
  const owner = rowsOf('Access matrix').find((r) => r.role === 'Owner');
  assert.deepEqual(owner, { principalName: 'Megan Bowen', principalId: 'cccccccc-0000-0000-0000-000000000001', principalType: 'User', scopeKind: 'subscription', scopeName: 'Atlas Outfitters Production', scopeId: `/subscriptions/${PROD}`, role: 'Owner', custom: 'no', wildcard: 'yes', allowsEverything: 'yes' });
  assert.match(tables.find((t) => t.name === 'Access matrix').description, /Assigned, not effective/);
  // A number that was not returned is written as "not returned", never as 0.
  const blank = sample((inv) => { inv.governance.secureScores[0].current = null; });
  assert.equal(tableOf(blank, 'Security score').rows[0].current, 'not returned');
  // Narrowed exports carry the narrowed lists.
  const web = selectGraph(loaded.graph, { group: 'rg-prod-web' }).graph;
  assert.ok(!buildTables(web, loaded.inventory, {}).some((t) => t.name === 'Locks'));
});

test('command line: access for a resource, a group and an account, as text and JSON, and findings --category', () => {
  const kv = cli('access', SAMPLE_PATH, 'kv-prod-atlas');
  assert.match(kv, /^resource kv-prod-atlas\n {2}resource kv-prod-atlas {2}< {2}resource group rg-prod-data {2}< {2}subscription Atlas Outfitters Production/);
  assert.match(kv, /Locks on or above this scope:\n {2}atlas-kv-readonly {2}Read-only; on this scope\n {2}atlas-data-nodelete {2}Cannot delete; inherited from rg-prod-data/);
  assert.match(kv, /Exemption|Policy exemptions on or above this scope \(state measured from the inventory's retrieval time\)/);
  assert.match(cli('access', SAMPLE_PATH, 'rg-prod-sandbox'), /Atlas security baseline .*this scope is excluded from it/);
  assert.match(cli('access', SAMPLE_PATH, 'Atlas Outfitters Shared Services'), /^subscription Atlas Outfitters Shared Services\n/);
  assert.match(cli('access', SAMPLE_PATH, 'vm-web-01'), /Locks on or above this scope:\n {2}None was returned\. A resource without a lock is not a finding by itself\./);
  const json = JSON.parse(cli('access', SAMPLE_PATH, 'kv-prod-atlas', '--json'));
  assert.deepEqual([json.target.kind, json.access.total, json.access.read, json.locks.locks.length, json.chain.length], ['resource', 4, true, 2, 5]);
  assert.match(json.access.caveat, /^Assigned at or above this scope\./);
  const matrix = JSON.parse(cli('access', SAMPLE_PATH, '--json'));
  assert.deepEqual([matrix.read, matrix.rows.length], [true, 7]);
  const missing = spawnSync(process.execPath, [BIN, 'access', SAMPLE_PATH, 'no-such-thing'], { encoding: 'utf8' });
  assert.equal(missing.status, 3);
  assert.match(missing.stderr, /Nothing in this inventory has the ID or name "no-such-thing"/);

  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-gov-'));
  try {
    const bare = withoutDetail();
    const path = join(dir, 'bare.json');
    writeFileSync(path, JSON.stringify(bare.inventory, null, 2));
    const out = cli('access', path, 'kv-prod-atlas');
    assert.match(out, /Policy assignments on or above this scope:\n {2}Policy assignments were not read \(run discovery with -GovernanceDetail\)\. That is not the same as none\./);
    assert.match(out, /Locks on or above this scope:\n {2}Locks were not read \(run discovery with -GovernanceDetail\)\. That is not the same as no lock\./);
    assert.match(out, /Owner {2}Megan Bowen/, 'role assignments are still listed, without role detail');
    assert.doesNotMatch(out, /allows every action/);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const count = (...args) => JSON.parse(cli('findings', SAMPLE_PATH, '--json', ...args)).length;
  assert.equal(count('--category', 'cost'), 2);
  assert.equal(count('--category', 'security'), 5, 'one Advisor security recommendation and four Defender for Cloud assessments');
  assert.equal(count('--category', 'HighAvailability'), 1, 'Azure\'s own word is accepted');
  assert.equal(count('--category', 'reliability'), 1);
  assert.equal(count('--category', 'cost,reliability'), 3);
  assert.equal(count('--category', 'performance'), 0);
  assert.equal(count('--category', 'security', '--kind', 'recommendation'), 1);
  assert.equal(count(), JSON.parse(cli('findings', SAMPLE_PATH, '--json')).length);
});

test('older inventories: without governance detail the graph, the pages and the exports are as they were', () => {
  const bare = withoutDetail();
  assert.equal(bare.graph.governance, undefined);
  assert.deepEqual(validateGraph(bare.graph), []);
  const full = sample();
  // Apart from the new section, the graph is the same: governance detail adds nothing to nodes, edges, findings or permissions.
  // (Line numbers move because the file is shorter; everything else is compared.)
  const strip = (g) => { const c = clone(g); delete c.governance; delete c.discovery; return JSON.parse(JSON.stringify(c).replace(/"line":\d+/g, '"line":0')); };
  assert.deepEqual(strip(bare.graph), strip(full.graph));
  assert.deepEqual(bare.graph.findings.map((f) => [f.title, f.category, f.categoryKey]), full.graph.findings.map((f) => [f.title, f.category, f.categoryKey]));
  assert.deepEqual(bare.graph.permissions.map((p) => [p.role, p.scope.id]), full.graph.permissions.map((p) => [p.role, p.scope.id]));

  const html = governanceReport({ graph: bare.graph, inventory: bare.inventory, generator: 'SpartanAtlas test' });
  for (const id of ['policy', 'posture', 'access-detail', 'locks']) assert.ok(!html.includes(`aria-labelledby="${id}-h"`), `${id} is added only with governance detail`);
  assert.ok(html.includes('aria-labelledby="by-category-h"'), 'Advisor by category needs no governance detail');
  assert.ok(!auditReport({ graph: bare.graph, inventory: bare.inventory, generator: 'SpartanAtlas test', inventoryPath: 'x.json' }).includes('Policy, access and locks in detail'));
  assert.doesNotMatch(text(summaryReport({ graph: bare.graph, inventory: bare.inventory, generator: 'SpartanAtlas test' })), /Secure score|policy assignment/);
  assert.doesNotMatch(text(detailsPage({ graph: bare.graph, inventory: bare.inventory, title: 'Details' })), /Access at or above this scope|Policy state/);
  const explorer = explorerPage({ graph: bare.graph, title: 'Explorer' });
  assert.ok(!explorer.includes('"gov":') && !explorer.includes('"gv":'));
  assert.deepEqual(buildTables(bare.graph, bare.inventory, {}).map((t) => t.name), ['Summary', 'Resources', 'Links', 'Findings', 'Role assignments', 'Network', 'Resource groups', 'Subscriptions', 'Tags', 'Cost', 'Cost by service', 'Cost totals', 'Cost history']);

  // The samples written before governance existed at all: no section, no new wording, valid graphs.
  for (const name of ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise', 'azure-landing-zone']) {
    const inventory = JSON.parse(readFileSync(join(ROOT, 'examples', name, 'inventory.json'), 'utf8'));
    const { graph } = from(inventory);
    assert.equal(graph.governance, undefined, name);
    assert.deepEqual(validateGraph(graph), [], name);
    const page = governanceReport({ graph, inventory, generator: 'SpartanAtlas test' });
    for (const id of ['policy', 'posture', 'access-detail', 'locks']) assert.ok(!page.includes(`aria-labelledby="${id}-h"`), `${name}: ${id}`);
    assert.ok(!buildTables(graph, inventory, {}).some((t) => ['Locks', 'Access matrix', 'Policy assignments'].includes(t.name)), name);
    assert.doesNotMatch(text(detailsPage({ graph, inventory, title: 'Details' })), /Access at or above this scope/, name);
  }
});
