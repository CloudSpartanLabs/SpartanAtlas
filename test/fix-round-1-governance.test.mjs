// Regression tests for the independent code review, fix round 1 (CR-03, CR-04, CR-05,
// CR-13, CR-17, CR-25, CR-26, CR-40): a part that was not read, or only partly read,
// is never shown as zero, as "not read" beside rows, or as a clean answer.
// Only fictional data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { providerProfile } from '../src/providers/registry.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { summarize } from '../src/analysis/summary.mjs';
import { locksAt, accessAt, policyAt, resolveScope, partStateNote } from '../src/analysis/access.mjs';
import { sectionPartial, joinSentences, readState, countOrState } from '../src/analysis/section-status.mjs';
import { governanceReport, auditReport, summaryReport } from '../src/report/pages.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { scopeGovernanceHtml, scopeGovernanceLines } from '../src/report/governance-sections.mjs';
import { buildDocument } from '../src/report/sections.mjs';
import { documentMarkdown } from '../src/export/markdown.mjs';
import { buildTables } from '../src/export/tables.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const SAMPLE_PATH = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const SAMPLE = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'));
const PROD = '11111111-1111-1111-1111-111111111111';
const SHARED = '22222222-2222-2222-2222-222222222222';
const clone = (x) => JSON.parse(JSON.stringify(x));
const from = (inventory) => ({ graph: normalizeAzureInventory(JSON.stringify(inventory, null, 2), { sourcePath: 'memory/inventory.json' }), inventory });
const sample = (change) => { const inv = clone(SAMPLE); change?.(inv); return from(inv); };
const text = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const pages = ({ graph, inventory }) => ({
  governance: text(governanceReport({ graph, inventory, generator: 'SpartanAtlas test' })),
  audit: text(auditReport({ graph, inventory, generator: 'SpartanAtlas test', inventoryPath: 'memory/inventory.json' })),
  summary: text(summaryReport({ graph, inventory, generator: 'SpartanAtlas test' })),
});
const target = (graph, name) => resolveScope(graph, name).target;
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
const withFile = (inventory, fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-fix1-'));
  try { const path = join(dir, 'inventory.json'); writeFileSync(path, JSON.stringify(inventory, null, 2)); return fn(path); } finally { rmSync(dir, { recursive: true, force: true }); }
};
/** Advisor, Policy, Defender and role assignments all refused or failed; nothing of them in the file. */
const denied = () => sample((inv) => {
  for (const k of ['advisor', 'policy', 'security', 'roleAssignments', 'principals', 'policyAssignments', 'policyDefinitions', 'policyExemptions', 'secureScores', 'defenderPlans', 'roleDefinitions', 'locks']) { delete inv.governance[k]; delete inv.sections[k]; }
  delete inv.governance.policySummary; delete inv.governance.securitySummary;
  inv.sections.advisor = { status: 'denied', message: 'The account cannot read Advisor.' };
  inv.sections.policy = { status: 'unavailable', message: 'No policy states.' };
  inv.sections.security = { status: 'error', message: 'Request failed.' };
  inv.sections.roleAssignments = { status: 'denied', message: 'Cannot read role assignments.' };
});
const notRequested = () => sample((inv) => {
  const containers = inv.governance.containers;
  inv.governance = { containers };
  inv.sections = { resources: inv.sections.resources, containers: inv.sections.containers };
});

test('CR-03: a part that was denied, failed or not requested is never a 0 on a tile, in a heading or in the summary sentence', () => {
  const d = pages(denied());
  assert.match(d.governance, /Not read Reported by Azure/);
  assert.match(d.governance, /Not read Role assignments/);
  assert.doesNotMatch(d.governance, /\b0 Reported by Azure|\b0 Role assignments/);
  assert.match(d.governance, /Findings, in what was read/, 'the counts that remain say what they cover');
  assert.match(d.governance, /High, in what was read/);
  assert.match(d.audit, /Not read Role assignments/);
  assert.match(d.audit, /Access: role assignments \(not read\)/);
  assert.doesNotMatch(d.audit, /role assignments \(0\)|\b0 Role assignments/);
  assert.doesNotMatch(d.summary, /\b0 reported by/);
  assert.match(d.summary, /\d+ findings?: \d+ potential, read from configuration\. Azure Advisor, Azure Policy compliance and Defender for Cloud could not be read, so what they would report is not included: that is not the same as nothing reported\./);

  const n = pages(notRequested());
  assert.match(n.governance, /Not requested Reported by Azure/);
  assert.match(n.governance, /Not requested Role assignments/);
  assert.match(n.audit, /Access: role assignments \(not requested\)/);
  assert.doesNotMatch(`${n.governance} ${n.audit}`, /\b0 Reported by Azure|\b0 Role assignments|role assignments \(0\)/);
  assert.doesNotMatch(n.summary, /\b0 reported by/);

  // Read and empty is a real zero, and a full read keeps its numbers.
  const empty = pages(sample((inv) => { inv.governance.roleAssignments = []; inv.sections.roleAssignments = { status: 'empty', count: 0 }; }));
  assert.match(empty.governance, /\b0 Role assignments/);
  assert.match(empty.audit, /Access: role assignments \(0\)/);
  const full = pages(sample());
  assert.match(full.governance, /11 Reported by Azure 7 Role assignments/);
  assert.match(full.audit, /Access: role assignments \(7\)/);
  assert.match(full.summary, /11 reported by Azure services and \d+ potential/);
  // One of three reported parts failed: the count is what was read, and says so.
  const partly = pages(sample((inv) => { delete inv.governance.security; inv.sections.security = { status: 'denied', message: 'Refused.' }; }));
  assert.match(partly.governance, /7 \(partly read\) Reported by Azure/);
  assert.match(partly.summary, /and 7 reported by Azure services in the parts that were read\. Defender for Cloud could not be read, so what it would report is not included/);

  assert.deepEqual(['read', 'partial', 'failed', 'some-requested', 'not-requested'].map((s) => countOrState(0, s)), [0, '0 (partly read)', 'Not read', 0, 'Not requested']);
  assert.equal(readState({ a: { status: 'ok' }, b: { status: 'empty' } }, ['a', 'b']), 'read');
  assert.equal(readState({ a: { status: 'denied' } }, ['a', 'b']), 'failed');
  assert.equal(readState({ a: { status: 'denied', count: 2 } }, ['a']), 'partial');
  assert.equal(readState({}, ['a']), 'not-requested');
});

test('CR-04: locks read for part of the scope are "only partly read" for a scope with none, never "None was returned"', () => {
  const partial = sample((inv) => { inv.sections.locks = { status: 'denied', count: 3, message: 'Locks were read for 1 of 2 subscriptions. 1 denied.' }; });
  const vm = locksAt(partial.graph, target(partial.graph, 'vm-web-01'));
  assert.deepEqual([vm.read, vm.locks, vm.state.partial, vm.state.failed, vm.state.message], [true, [], true, true, 'Locks were read for 1 of 2 subscriptions. 1 denied.']);
  const NOTE = 'Locks were only partly read: Locks were read for 1 of 2 subscriptions. 1 denied. Others may exist.';
  withFile(partial.inventory, (path) => {
    const none = run('access', path, 'vm-web-01').stdout;
    assert.match(none, /Locks on or above this scope:\n {2}Locks were only partly read: Locks were read for 1 of 2 subscriptions\. 1 denied\. Others may exist\./);
    assert.doesNotMatch(none, /Locks on or above this scope:\n {2}None was returned/);
    const some = run('access', path, 'kv-prod-atlas').stdout;
    assert.match(some, /atlas-kv-readonly {2}Read-only; on this scope/);
    assert.ok(some.includes(NOTE), 'a scope with locks still says more may exist');
    assert.equal(JSON.parse(run('access', path, 'vm-web-01', '--json').stdout).locks.state.partial, true);
  });
  const html = scopeGovernanceHtml(partial.graph, target(partial.graph, 'vm-web-01'));
  assert.ok(text(html.locks).includes(NOTE));
  assert.doesNotMatch(text(html.locks), /No lock on or above this scope was returned/);
  assert.deepEqual(scopeGovernanceLines(partial.graph, target(partial.graph, 'vm-web-01')).locks, [NOTE]);
  // The same for role assignments and policy assignments read in part.
  const roles = sample((inv) => { inv.sections.roleAssignments = { status: 'error', count: 7, message: 'The read stopped at request 2.' }; inv.sections.policyAssignments = { status: 'denied', count: 3, message: 'Read for 1 of 2 subscriptions.' }; });
  assert.equal(accessAt(roles.graph, target(roles.graph, 'kv-prod-atlas')).state.partial, true);
  assert.equal(policyAt(roles.graph, target(roles.graph, 'kv-prod-atlas')).state.assignments.partial, true);
  const scoped = scopeGovernanceHtml(roles.graph, target(roles.graph, 'kv-prod-atlas'));
  assert.match(text(scoped.access), /Role assignments were only partly read: The read stopped at request 2\. Others may exist\./);
  assert.match(text(scoped.policy), /Policy assignments were only partly read: Read for 1 of 2 subscriptions\. Others may exist\./);
  // Read in full: no note, and "none" is said plainly.
  const full = sample();
  assert.deepEqual(locksAt(full.graph, target(full.graph, 'vm-web-01')).state, { status: 'ok', message: null, failed: false, partial: false });
  assert.match(run('access', SAMPLE_PATH, 'vm-web-01').stdout, /Locks on or above this scope:\n {2}None was returned\. A resource without a lock is not a finding by itself\./);
  assert.equal(partStateNote({ failed: false, partial: false }, { read: true, what: 'Locks' }), '');
});

test('CR-05: whole-inventory policy and assessment counts are not called "in scope" in a narrowed report', () => {
  const { graph, inventory } = sample();
  const whole = text(governanceReport({ graph, inventory, generator: 'SpartanAtlas test' }));
  assert.match(whole, /Policy states in scope/);
  assert.doesNotMatch(whole, /whole inventory, not narrowed to the selection/);
  for (const selection of [{ account: SHARED }, { group: 'rg-prod-web' }, { resource: 'kv-prod-atlas' }]) {
    const narrowed = selectGraph(graph, selection).graph;
    const page = text(governanceReport({ graph: narrowed, inventory, generator: 'SpartanAtlas test' }));
    assert.doesNotMatch(page, /Policy states in scope/, JSON.stringify(selection));
    assert.match(page, /Policy states: whole inventory, not narrowed to the selection These counts were read for everything discovery covered\. They are not counts for the selected resources\./);
    assert.match(page, /Assessments: whole inventory, not narrowed to the selection/);
  }
});

test('CR-13: a failure status with a count is "Partly read: n records" everywhere a section status is shown, and ok keeps its message', () => {
  const profile = providerProfile('azure');
  const loaded = sample((inv) => {
    inv.sections.resources = { status: 'error', count: 40, failedSubscriptions: [SHARED], message: 'Only part of the resources was read: the read stopped at request 3.' };
    inv.sections.cost = { status: 'denied', count: 28, message: `Cost was read for 1 of 2 subscriptions. 1 denied: ${PROD}` };
    inv.sections.locks = { status: 'denied', count: 3, message: 'Locks were read for 1 of 2 subscriptions. 1 denied.' };
    inv.sections.advisor = { status: 'denied', message: 'The account cannot read Advisor.' };
    inv.sections.principals = { status: 'ok', count: 2, message: '2 of 4 principals have no name: they may be deleted or in another directory.' };
  });
  assert.equal(sectionPartial(loaded.inventory.sections.cost), true);
  assert.equal(sectionPartial(loaded.inventory.sections.advisor), false, 'a failure without records is not read at all');
  assert.equal(sectionPartial({ status: 'denied', count: 0 }), false);
  assert.equal(sectionPartial({ status: 'ok', count: 5 }), false);

  // Reports: the "What was read" table.
  const rows = new Map(coverageRows(loaded.inventory.sections, { profile }).map((r) => [text(r[0]).trim(), [text(r[1]).trim(), text(r[2]).trim()]]));
  assert.equal(rows.get('Cost for the period')[0], 'Partly read: 28 records');
  assert.match(rows.get('Cost for the period')[1], /^Cost was read for 1 of 2 subscriptions\. 1 denied: 11111111-1111-1111-1111-111111111111\. What is shown is what was read; more may exist\.$/);
  assert.equal(rows.get('Management locks')[0], 'Partly read: 3 records');
  assert.match(rows.get('Resources')[0], /^Partly read: 40 records$/);
  assert.match(rows.get('Resources')[1], /Not read for subscription 22222222-2222-2222-2222-222222222222\./, 'the subscriptions that failed are named');
  assert.equal(rows.get('Azure Advisor recommendations')[0], 'Not read: access denied');
  assert.deepEqual(rows.get('Principal names'), ['Read', '2 records. 2 of 4 principals have no name: they may be deleted or in another directory.']);
  const page = text(governanceReport({ graph: loaded.graph, inventory: loaded.inventory, generator: 'SpartanAtlas test' }));
  assert.doesNotMatch(page, /(Cost for the period|Management locks|Resources) Not read/);

  // Summary (document, command line, API): no "not read", no "nothing to map", no "are not shown" beside rows.
  const parts = new Map(summarize(loaded.graph).discovery.sections.map((p) => [p.name, p]));
  assert.equal(parts.get('cost').text, 'Partly read: 28 records. Cost was read for 1 of 2 subscriptions. 1 denied: 11111111-1111-1111-1111-111111111111.');
  assert.equal(parts.get('locks').text, 'Partly read: 3 records. Locks were read for 1 of 2 subscriptions. 1 denied.');
  assert.equal(parts.get('resources').text, 'Partly read: 40 records. Only part of the resources was read: the read stopped at request 3. Not read for subscription 22222222-2222-2222-2222-222222222222.');
  assert.deepEqual([parts.get('cost').partial, parts.get('cost').complete, parts.get('advisor').partial, parts.get('principals').partial], [true, false, false, false]);
  assert.equal(parts.get('advisor').text, 'Not read: access was denied. The account cannot read Advisor. No Advisor recommendations are included.');
  assert.equal(parts.get('principals').text, 'Read (2). 2 of 4 principals have no name: they may be deleted or in another directory.');
  for (const p of parts.values()) if (p.partial) assert.doesNotMatch(p.text, /Not read:|not read, so there is nothing to map|are not shown|No cost is shown/, p.name);
  const md = documentMarkdown(buildDocument(loaded.graph, loaded.inventory, { profile: 'full', generator: 'SpartanAtlas test', generatedAt: '2026-12-05T00:00:00Z' }));
  assert.match(md, /\| Management locks \| Partly read: 3 records\. /);
  assert.match(md, /\| Management locks \| Only part of it was read: what is shown is what was read, and more may exist\. \|/);
  assert.doesNotMatch(md, /Resources were not read, so there is nothing to map|Management locks are not shown/);

  // Exports: the Summary sheet.
  const summary = new Map(buildTables(loaded.graph, loaded.inventory, {})[0].rows.map((r) => [r.item, r.value]));
  assert.equal(summary.get('Discovery: Cost for the period'), 'Partly read: 28 records. Cost was read for 1 of 2 subscriptions. 1 denied: 11111111-1111-1111-1111-111111111111. What is listed is what was read; more may exist.');
  assert.match(summary.get('Discovery: Management locks'), /^Partly read: 3 records\./);
  assert.match(summary.get('Discovery: Azure Advisor recommendations'), /^Not read: /);
  assert.equal(summary.get('Discovery: Principal names'), 'Read: 2 records. 2 of 4 principals have no name: they may be deleted or in another directory.');
  // The governance section itself: role assignments read in part say so above the table.
  const partRoles = sample((inv) => { inv.sections.roleAssignments = { status: 'error', count: 7, message: 'The read stopped at request 2.' }; });
  const access = text(governanceReport({ graph: partRoles.graph, inventory: partRoles.inventory, generator: 'SpartanAtlas test' }));
  assert.match(access, /Role assignments could only be read in part\. The read stopped at request 2\. What is shown below is what was read; more may exist\./);
  assert.match(access, /7 \(partly read\) Role assignments/);
});

test('CR-17: commands that do not narrow refuse the selection options instead of ignoring them', () => {
  for (const [args, command] of [
    [['access', SAMPLE_PATH, '--group', 'rg-prod-data'], 'access'],
    [['access', SAMPLE_PATH, '--subscription', 'Atlas Outfitters Production'], 'access'],
    [['access', SAMPLE_PATH, '--resource-group', 'nope'], 'access'],
    [['access', SAMPLE_PATH, 'kv-prod-atlas', '--tag', 'env=prod'], 'access'],
    [['trace', SAMPLE_PATH, 'vm-web-01', '--group', 'rg-prod-web'], 'trace'],
    [['diff', join(ROOT, 'examples', 'azure-governance', 'baseline.json'), SAMPLE_PATH, '--json', '--account', PROD], 'diff'],
    [['coverage', SAMPLE_PATH, '--resource', 'vm-web-01'], 'coverage'],
  ]) {
    const r = run(...args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.equal(r.stdout, '', `${args.join(' ')}: nothing is printed as if the option had applied`);
    assert.match(r.stderr, new RegExp(`^spartanatlas: ${command} does not narrow an inventory, so --(group|account|resource|tag) does not apply`), args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  }
  assert.match(run('access', SAMPLE_PATH, '--group', 'x').stderr, /Name the resource, group or account after the inventory file: access <inventory> <name or ID>\./);
  // Without them the commands work as before, and a group is still a target of access.
  assert.equal(run('access', SAMPLE_PATH, 'rg-prod-data').status, 0);
  assert.equal(run('trace', SAMPLE_PATH, 'vm-web-01').status, 0);
  assert.equal(run('coverage', SAMPLE_PATH).status, 0);
});

test('CR-25: access says why role assignments are missing: the part\'s own message when it failed, the switch only when it was not requested', () => {
  withFile(denied().inventory, (path) => {
    const all = run('access', path);
    assert.equal(all.stdout, 'Role assignments could not be read: Cannot read role assignments. That is not the same as none.\n');
    assert.doesNotMatch(all.stdout, /run discovery with/);
    const one = run('access', path, 'kv-prod-atlas').stdout;
    assert.match(one, /Role assignments, assigned at or above this scope:\n {2}Role assignments could not be read: Cannot read role assignments\. That is not the same as none\./);
    const json = JSON.parse(run('access', path, '--json').stdout);
    assert.deepEqual([json.read, json.state.status, json.state.message], [false, 'denied', 'Cannot read role assignments.']);
  });
  withFile(notRequested().inventory, (path) => {
    assert.equal(run('access', path).stdout, 'Role assignments were not read (run discovery with -Governance). That is not the same as none.\n');
  });
  // Governance detail refused: its message, not the switch.
  const locksDenied = sample((inv) => { delete inv.governance.locks; inv.sections.locks = { status: 'denied', message: 'AuthorizationFailed' }; });
  withFile(locksDenied.inventory, (path) => {
    const out = run('access', path, 'kv-prod-atlas').stdout;
    assert.match(out, /Locks on or above this scope:\n {2}Locks could not be read: AuthorizationFailed\. That is not the same as no lock\./);
    assert.doesNotMatch(out, /Locks were not read \(run discovery/);
  });
});

test('CR-26: a subscription that was not read in full is marked in the hierarchy and not counted as read', () => {
  const loaded = sample((inv) => {
    inv.resources = inv.resources.filter((r) => r.subscriptionId !== SHARED);
    inv.sections.resources = { status: 'denied', count: inv.resources.length, failedSubscriptions: [SHARED], message: 'Only part of the resources was read.' };
  });
  const page = text(summaryReport({ graph: loaded.graph, inventory: loaded.inventory, generator: 'SpartanAtlas test' }));
  assert.match(page, /resource groups? in 1 of 2 subscriptions, connected by/);
  assert.doesNotMatch(page, /across 2 subscriptions/);
  assert.match(page, /Atlas Outfitters Shared Services was not read in full, so resources there may be missing: that does not mean there are none\./);
  assert.match(page, /Subscription Atlas Outfitters Shared Services not read in full: what is missing was not read, which does not mean it is absent/);
  assert.doesNotMatch(page, /Subscription Atlas Outfitters Production not read in full/);
  assert.match(text(auditReport({ graph: loaded.graph, inventory: loaded.inventory, generator: 'SpartanAtlas test', inventoryPath: 'x.json' })), /Subscription Atlas Outfitters Shared Services not read in full/);
  // Read in full: no mark, and the count is as before.
  const full = text(summaryReport({ ...sample(), generator: 'SpartanAtlas test' }));
  assert.match(full, /across 2 subscriptions/);
  assert.doesNotMatch(full, /not read in full/);
});

test('CR-40: sentences are joined with one full stop each, and nothing is said twice', () => {
  assert.equal(joinSentences(['Cannot read role assignments.', 'That is not the same as none']), 'Cannot read role assignments. That is not the same as none.');
  assert.equal(joinSentences(['Locks are not shown..', 'locks are not shown.', '', null, 'Why?']), 'Locks are not shown. Why?');
  const d = denied();
  const audit = text(auditReport({ graph: d.graph, inventory: d.inventory, generator: 'SpartanAtlas test', inventoryPath: 'x.json' }));
  assert.match(audit, /Role assignments could not be read: Cannot read role assignments\. /);
  const loaded = sample((inv) => {
    delete inv.governance.locks; inv.sections.locks = { status: 'denied', message: 'Locks could not be read.' };
    delete inv.governance.roleAssignments; inv.sections.roleAssignments = { status: 'denied', message: 'Cannot read role assignments.' };
  });
  const md = documentMarkdown(buildDocument(loaded.graph, loaded.inventory, { profile: 'full', generator: 'SpartanAtlas test', generatedAt: '2026-12-05T00:00:00Z' }));
  const all = `${audit}\n${md}\n${text(governanceReport({ graph: loaded.graph, inventory: loaded.inventory, generator: 'SpartanAtlas test' }))}\n${summarize(loaded.graph).discovery.sections.map((p) => p.text).join('\n')}`;
  assert.doesNotMatch(all, /[a-z)]\.\.(\s|$)/m, 'no double full stop');
  assert.match(md, /Management locks: Locks could not be read\./);
  const once = (hay, needle) => hay.split(needle).length - 1;
  for (const line of md.split('\n').filter((l) => l.includes('Management locks are not shown'))) assert.equal(once(line, 'Management locks are not shown'), 1, line);
  assert.ok(md.includes('Management locks are not shown'), 'the sentence is still said, once per line');
});
