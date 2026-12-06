// The user's own rules (src/analysis/rules.mjs): a closed set of operators over dotted
// paths, read from a local JSON file. No code runs from a rule file, and nothing in one
// can reach outside the resource it is evaluated against.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { RULES_SCHEMA, OPERATORS, RULE_LIMITS, RulesError, parsePath, validateRules, loadRules, readPath, evaluate, evaluateRules, withRuleFindings, rulesSummary } from '../src/analysis/rules.mjs';
import { normalizeInventory } from '../src/providers/registry.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const INV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const EXAMPLE = join(ROOT, 'examples', 'rules', 'example-rules.json');
const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: ROOT });

const file = (rules, extra = {}) => ({ schema: RULES_SCHEMA, rules, ...extra });
const rule = (when, extra = {}) => ({ id: 'r1', title: 'A rule', severity: 'low', when, ...extra });
/** Validate one expression and evaluate it against a target. */
function holds(when, target) {
  const res = validateRules(file([rule(when)]));
  assert.deepEqual(res.problems, [], JSON.stringify(when));
  return evaluate(res.rules[0].when, target);
}
const problemsOf = (value) => validateRules(value).problems.join('\n');

const TARGET = {
  name: 'stcontosodata', type: 'examplecloud.storage/bucket', region: 'north-1',
  tags: { Owner: 'data-team', env: 'prod' },
  properties: { minimumTls: 'TLS1_0', httpsOnly: false, publicAccess: true, retentionDays: 7, size: '128', empty: '', nothing: null, rules: ['allow-all', 'deny-ssh'], nested: { level: { deep: 'x' } } },
};

test('rules: the operator set is closed and every operator is covered here', () => {
  assert.deepEqual([...OPERATORS].sort(), ['allOf', 'anyOf', 'contains', 'equals', 'exists', 'greaterThan', 'in', 'lessThan', 'not', 'notEquals', 'notExists', 'startsWith']);
});

test('rules: equals and notEquals compare text without regard to case, and never match a missing field', () => {
  assert.equal(holds({ op: 'equals', path: 'properties.minimumTls', value: 'tls1_0' }, TARGET), true);
  assert.equal(holds({ op: 'equals', path: 'properties.minimumTls', value: 'TLS1_2' }, TARGET), false);
  assert.equal(holds({ op: 'equals', path: 'properties.httpsOnly', value: false }, TARGET), true);
  assert.equal(holds({ op: 'equals', path: 'properties.publicAccess', value: true }, TARGET), true);
  assert.equal(holds({ op: 'equals', path: 'properties.retentionDays', value: 7 }, TARGET), true);
  assert.equal(holds({ op: 'equals', path: 'properties.absent', value: false }, TARGET), false);
  assert.equal(holds({ op: 'notEquals', path: 'properties.minimumTls', value: 'TLS1_2' }, TARGET), true);
  assert.equal(holds({ op: 'notEquals', path: 'properties.minimumTls', value: 'TLS1_0' }, TARGET), false);
  // A missing field is not "different": say so with notExists.
  assert.equal(holds({ op: 'notEquals', path: 'properties.absent', value: 'x' }, TARGET), false);
});

test('rules: in, contains and startsWith', () => {
  assert.equal(holds({ op: 'in', path: 'properties.minimumTls', value: ['TLS1_0', 'TLS1_1'] }, TARGET), true);
  assert.equal(holds({ op: 'in', path: 'properties.minimumTls', value: ['TLS1_2'] }, TARGET), false);
  assert.equal(holds({ op: 'in', path: 'properties.absent', value: ['x'] }, TARGET), false);
  assert.equal(holds({ op: 'contains', path: 'name', value: 'CONTOSO' }, TARGET), true);
  assert.equal(holds({ op: 'contains', path: 'name', value: 'fabrikam' }, TARGET), false);
  assert.equal(holds({ op: 'contains', path: 'properties.rules', value: 'allow-all' }, TARGET), true);
  assert.equal(holds({ op: 'contains', path: 'properties.rules', value: 'allow' }, TARGET), false, 'a list contains whole items');
  assert.equal(holds({ op: 'startsWith', path: 'name', value: 'ST' }, TARGET), true);
  assert.equal(holds({ op: 'startsWith', path: 'name', value: 'data' }, TARGET), false);
  assert.equal(holds({ op: 'startsWith', path: 'properties.retentionDays', value: '7' }, TARGET), false, 'only text starts with something');
});

test('rules: exists and notExists treat empty text and null as missing', () => {
  assert.equal(holds({ op: 'exists', path: 'tags.owner' }, TARGET), true, 'tag names match without regard to case');
  assert.equal(holds({ op: 'exists', path: 'properties.httpsOnly' }, TARGET), true, 'false is a value');
  assert.equal(holds({ op: 'notExists', path: 'tags.costCenter' }, TARGET), true);
  assert.equal(holds({ op: 'notExists', path: 'properties.empty' }, TARGET), true);
  assert.equal(holds({ op: 'notExists', path: 'properties.nothing' }, TARGET), true);
  assert.equal(holds({ op: 'notExists', path: 'properties.nested.level.deep' }, TARGET), false);
  assert.equal(holds({ op: 'notExists', path: 'properties.nested.level.deep.further' }, TARGET), true);
});

test('rules: greaterThan and lessThan compare numbers, also numbers written as text, and nothing else', () => {
  assert.equal(holds({ op: 'lessThan', path: 'properties.retentionDays', value: 30 }, TARGET), true);
  assert.equal(holds({ op: 'greaterThan', path: 'properties.retentionDays', value: 30 }, TARGET), false);
  assert.equal(holds({ op: 'greaterThan', path: 'properties.size', value: 100 }, TARGET), true);
  assert.equal(holds({ op: 'greaterThan', path: 'properties.minimumTls', value: 0 }, TARGET), false);
  assert.equal(holds({ op: 'lessThan', path: 'properties.absent', value: 5 }, TARGET), false);
  assert.match(problemsOf(file([rule({ op: 'greaterThan', path: 'a', value: '5' })])), /number/i);
});

test('rules: anyOf, allOf and not combine conditions', () => {
  const yes = { op: 'exists', path: 'name' };
  const no = { op: 'exists', path: 'missing' };
  assert.equal(holds({ op: 'anyOf', conditions: [no, yes] }, TARGET), true);
  assert.equal(holds({ op: 'anyOf', conditions: [no, no] }, TARGET), false);
  assert.equal(holds({ op: 'allOf', conditions: [yes, yes] }, TARGET), true);
  assert.equal(holds({ op: 'allOf', conditions: [yes, no] }, TARGET), false);
  assert.equal(holds({ op: 'not', condition: no }, TARGET), true);
  assert.equal(holds({ op: 'not', condition: { op: 'allOf', conditions: [yes, { op: 'not', condition: no }] } }, TARGET), false);
});

test('rules: anything outside the closed set is refused: operators, regular expressions, code, unknown settings', () => {
  for (const op of ['matches', 'regex', 'eval', 'function', '$where', 'EQUALS', '']) assert.match(problemsOf(file([rule({ op, path: 'name', value: 'x' })])), /operator|op/i, op);
  assert.match(problemsOf(file([rule({ op: 'equals', path: 'name', value: 'x', script: 'process.exit()' })])), /not a known setting|unknown/i);
  assert.match(problemsOf(file([rule({ op: 'equals', path: 'name', value: { $ne: 1 } })])), /value/i);
  assert.match(problemsOf(file([rule({ op: 'in', path: 'name', value: 'x' })])), /list/i);
  assert.match(problemsOf(file([rule('name == "x"')])), /when/i);
  assert.match(problemsOf(file([{ id: 'r1', title: 'x', severity: 'critical', when: { op: 'exists', path: 'name' } }])), /severity/i);
  assert.match(problemsOf(file([{ id: 'bad id!', title: 'x', severity: 'low', when: { op: 'exists', path: 'name' } }])), /id/i);
  assert.match(problemsOf(file([rule({ op: 'exists', path: 'name' }), rule({ op: 'exists', path: 'name' })])), /more than one rule/i);
  assert.match(problemsOf({ schema: 'something/else', rules: [] }), /schema/i);
  assert.match(problemsOf([]), /object/i);
  assert.match(problemsOf(file([rule({ op: 'exists', path: 'name' })], { run: 'rm -rf /' })), /not a known setting|unknown/i);
});

test('rules: paths are dotted names only: no brackets, wildcards, traversal or prototype names', () => {
  for (const path of ['a[0]', 'a.*', 'a..b', '../etc/passwd', 'a/b', 'a.b()', 'a b', '', '.a', 'a.', '$..a', 'a.__proto__', '__proto__.polluted', 'constructor.prototype.x', 'a.prototype', 'a.constructor']) {
    assert.ok(parsePath(path).error, `path ${JSON.stringify(path)} must be refused`);
    assert.notEqual(problemsOf(file([rule({ op: 'exists', path })])), '', path);
  }
  assert.deepEqual(parsePath('properties.network-acls.default_action').segments, ['properties', 'network-acls', 'default_action']);
  assert.ok(parsePath(Array.from({ length: RULE_LIMITS.pathSegments + 1 }, () => 'a').join('.')).error);
  assert.ok(parsePath('a'.repeat(RULE_LIMITS.pathChars + 1)).error);
});

test('rules: a rule file cannot pollute or read a prototype', () => {
  const hostile = JSON.parse('{"schema":"spartanatlas.rules/v1","__proto__":{"polluted":true},"rules":[{"id":"r1","title":"t","severity":"low","__proto__":{"polluted":true},"appliesTo":{"tag":{"__proto__":"x"}},"when":{"op":"exists","path":"constructor"}}],"ruleSets":{"__proto__":{"rules":["r1"]},"constructor":{"rules":["r1"]}}}');
  const res = validateRules(hostile);
  assert.ok(res.problems.length > 0);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  // Reading: only a resource's own fields are reached, never inherited ones.
  assert.equal(readPath({ a: {} }, ['a', 'toString']), undefined);
  assert.equal(readPath({ a: {} }, ['a', 'hasOwnProperty']), undefined);
  assert.equal(readPath([], ['length']), undefined);
  assert.equal(readPath('text', ['length']), undefined);
  const inherited = Object.create({ secret: 'inherited' });
  assert.equal(readPath(inherited, ['secret']), undefined);
  // A tag literally named like a prototype member is data and stays data.
  const target = { tags: JSON.parse('{"__proto__":"x","owner":"a"}') };
  assert.equal(readPath(target, ['tags', 'owner']), 'a');
});

test('rules: depth, size and count limits are enforced', () => {
  let deep = { op: 'exists', path: 'name' };
  for (let i = 0; i < RULE_LIMITS.depth + 2; i++) deep = { op: 'not', condition: deep };
  assert.match(problemsOf(file([rule(deep)])), /deep|levels|nest/i);
  const wide = { op: 'anyOf', conditions: Array.from({ length: RULE_LIMITS.nodes + 5 }, () => ({ op: 'exists', path: 'name' })) };
  assert.match(problemsOf(file([rule(wide)])), /conditions|large|many|more than/i);
  assert.match(problemsOf(file([rule({ op: 'in', path: 'name', value: Array.from({ length: RULE_LIMITS.listItems + 1 }, (_, i) => `v${i}`) })])), /more than|many|items/i);
  assert.match(problemsOf(file([rule({ op: 'equals', path: 'name', value: 'x'.repeat(RULE_LIMITS.text + 1) })])), /long|characters/i);
  assert.match(problemsOf(file(Array.from({ length: RULE_LIMITS.rules + 1 }, (_, i) => rule({ op: 'exists', path: 'name' }, { id: `r${i}` })))), /more than|many/i);
  assert.match(problemsOf(file([rule({ op: 'anyOf', conditions: [] })])), /conditions/i);
});

test('rules: malformed files give a plain message and never echo the file content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-rules-'));
  try {
    const write = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
    assert.throws(() => loadRules(join(dir, 'missing.json')), (e) => e instanceof RulesError && /not found/i.test(e.message));
    assert.throws(() => loadRules(dir), RulesError);
    assert.throws(() => loadRules(write('bad.json', '{ "schema": "spartanatlas.rules/v1", "rules": [ SECRET-TOKEN-123 ')), (e) => e instanceof RulesError && /not valid JSON/i.test(e.message) && !/SECRET-TOKEN-123/.test(e.message));
    assert.throws(() => loadRules(write('big.json', ' '.repeat(RULE_LIMITS.fileBytes + 10))), (e) => e instanceof RulesError && /too large/i.test(e.message));
    assert.throws(() => loadRules(write('wrong.json', JSON.stringify({ schema: RULES_SCHEMA, rules: [{ id: 'r1' }] }))), (e) => e instanceof RulesError && e.problems.length === 3 && /rule "r1"\.when/.test(e.message));
    assert.throws(() => loadRules(write('empty.json', '')), RulesError);
    const ok = loadRules(write('ok.json', `﻿${JSON.stringify(file([rule({ op: 'exists', path: 'name' })], { name: 'Mine' }))}`));
    assert.equal(ok.rules.length, 1);
    assert.equal(ok.name, 'Mine');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- evaluation against an inventory

const text = readFileSync(INV, 'utf8');
const graph = normalizeInventory(text, { sourcePath: INV });
const inventory = JSON.parse(text);

test('rules: the example rule file is valid and its findings are potential, sourced "user-rule", with rule id and evidence', () => {
  const rules = loadRules(EXAMPLE);
  const res = evaluateRules(graph, inventory, rules);
  assert.equal(res.rules, rules.rules.length);
  assert.ok(res.findings.length > 0);
  for (const f of res.findings) {
    assert.equal(f.source, 'user-rule');
    assert.equal(f.kind, 'user-rule');
    assert.equal(f.certainty, 'potential');
    assert.ok(rules.rules.some((r) => r.id === f.rule));
    assert.ok(graph.nodes.some((n) => n.id === f.node && n.status === 'resolved'));
    assert.ok(f.evidence.length > 0 && f.evidence.every((e) => typeof e.field === 'string' && 'value' in e));
    assert.match(f.id, /^user-rule:/);
  }
  const blob = res.findings.find((f) => f.rule === 'storage-public-blob-access');
  assert.ok(blob, 'the sample storage account allows public blob access');
  assert.equal(blob.severity, 'high');
  assert.deepEqual(blob.evidence.map((e) => [e.field, e.value]), [['properties.allowBlobPublicAccess', 'true']]);
  // The sample sets TLS 1.2, so the minimum TLS rule stays quiet.
  assert.equal(res.findings.some((f) => f.rule === 'storage-minimum-tls'), false);
  assert.match(rulesSummary(res), /not a compliance certification/);
});

test('rules: a named rule set narrows the rules; an unknown set is an error that lists the sets', () => {
  const rules = loadRules(EXAMPLE);
  const res = evaluateRules(graph, inventory, rules, { set: 'Storage' });
  assert.equal(res.rules, 3);
  assert.ok(res.findings.every((f) => f.rule.startsWith('storage-')));
  assert.throws(() => evaluateRules(graph, inventory, rules, { set: 'nope' }), (e) => e instanceof RulesError && /tagging/.test(e.message) && /storage/.test(e.message));
  assert.match(problemsOf(file([rule({ op: 'exists', path: 'name' })], { ruleSets: { a: { rules: ['unknown-rule'] } } })), /does not define/i);
});

test('rules: appliesTo narrows by type, category and tag', () => {
  const count = (appliesTo) => evaluateRules(graph, inventory, validateRules(file([rule({ op: 'exists', path: 'name' }, { appliesTo })]))).findings.length;
  const resolved = graph.nodes.filter((n) => n.status === 'resolved');
  assert.equal(count(undefined), resolved.length);
  assert.equal(count({ type: 'Microsoft.Storage/storageAccounts' }), resolved.filter((n) => n.type === 'microsoft.storage/storageaccounts').length);
  assert.equal(count({ category: 'network' }), resolved.filter((n) => n.category === 'network').length);
  assert.equal(count({ type: ['microsoft.storage/storageaccounts'], category: 'network' }), 0);
  const byTag = count({ tag: { owner: 'data-team' } });
  assert.ok(byTag > 0 && byTag < resolved.length);
  assert.ok(count({ tag: { OWNER: true } }) >= byTag);
  assert.equal(count({ tag: { owner: 'nobody-at-all' } }), 0);
});

test('rules: evidence values pass through redaction, so a secret a rule looks at is never shown', () => {
  const inv = structuredClone(inventory);
  const storage = inv.resources.find((r) => /storageaccounts$/i.test(r.type));
  storage.properties.adminPassword = 'Sup3r-S3cret-Value!';
  storage.properties.connectionString = 'DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abcdefghijklmnopqrstuvwxyz0123456789ABCD==';
  const g = normalizeInventory(JSON.stringify(inv), { sourcePath: INV });
  const rules = validateRules(file([
    rule({ op: 'exists', path: 'properties.adminPassword' }, { id: 'pw' }),
    rule({ op: 'contains', path: 'properties.connectionString', value: 'AccountKey' }, { id: 'cs' }),
  ]));
  const res = evaluateRules(g, inv, rules);
  assert.equal(res.findings.length, 2);
  const all = JSON.stringify(res.findings);
  assert.ok(!all.includes('Sup3r-S3cret-Value!'));
  assert.ok(!all.includes('abcdefghijklmnopqrstuvwxyz0123456789ABCD'));
  assert.ok(all.includes(SECRET_MARK));
});

test('rules: the findings are added in memory only, and the graph with them still validates apart from their kind', () => {
  const res = evaluateRules(graph, inventory, loadRules(EXAMPLE));
  const merged = withRuleFindings(graph, res);
  assert.equal(merged.findings.length, graph.findings.length + res.findings.length);
  assert.equal(graph.findings.some((f) => f.source === 'user-rule'), false, 'the input graph is not changed');
  // Applying twice replaces, it does not double.
  assert.equal(withRuleFindings(merged, res).findings.length, merged.findings.length);
  assert.deepEqual(validateGraph(graph), []);
});

// ---------------------------------------------------------------- command line

test('command line: findings --rules adds the rule findings and says what they are', () => {
  const res = cli('findings', INV, '--rules', EXAMPLE, '--json');
  assert.equal(res.status, 0, res.stderr);
  const list = JSON.parse(res.stdout);
  const own = (Array.isArray(list) ? list : list.findings).filter((f) => f.source === 'user-rule');
  assert.ok(own.length > 0);
  assert.ok(own.every((f) => f.certainty === 'potential'));
  assert.match(res.stderr, /Your own rules/);
  assert.match(res.stderr, /not a compliance certification/);
  const none = cli('findings', INV, '--json');
  assert.equal(JSON.parse(none.stdout).some?.((f) => f.source === 'user-rule') ?? false, false);
});

test('command line: a bad rule file, an unknown set and --rule-set without a file stop with a clear message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-rules-cli-'));
  try {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ schema: RULES_SCHEMA, rules: [{ id: 'x', title: 't', severity: 'low', when: { op: 'regex', path: 'name', value: '.*' } }] }));
    const a = cli('findings', INV, '--rules', bad);
    assert.equal(a.status, 2);
    assert.match(a.stderr, /rule "x"\.when\.op: must be one of/);
    assert.equal(a.stdout, '');
    const b = cli('findings', INV, '--rules', EXAMPLE, '--rule-set', 'nope');
    assert.equal(b.status, 2);
    assert.match(b.stderr, /no rule set named "nope"/);
    const c = cli('findings', INV, '--rule-set', 'storage');
    assert.notEqual(c.status, 0);
    assert.match(c.stderr, /--rules/);
    const d = cli('findings', INV, '--rules', join(dir, 'absent.json'));
    assert.equal(d.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('command line: a selection limits the rules to the selected resources', () => {
  const all = JSON.parse(cli('findings', INV, '--rules', EXAMPLE, '--json').stdout);
  const some = JSON.parse(cli('findings', INV, '--rules', EXAMPLE, '--group', 'rg-prod-web', '--json').stdout);
  const own = (list) => (Array.isArray(list) ? list : list.findings).filter((f) => f.source === 'user-rule');
  assert.ok(own(some).length > 0);
  assert.ok(own(some).length < own(all).length);
});
