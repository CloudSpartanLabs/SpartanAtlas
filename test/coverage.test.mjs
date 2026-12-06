// The Azure coverage catalogue (src/providers/azure/coverage.mjs): what is claimed for
// each resource type, and that every claim of "tested" is backed by the fictional corpus.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { COVERAGE_AREAS, TESTED_TYPES, TYPE_LIMITS, GENERAL_LIMITS, coverageMatrix, coverageSummary, relationshipMappings, inventoryCoverage, coverageDocument, handlingOf } from '../src/providers/azure/coverage.mjs';
import { AZURE_TYPES } from '../src/providers/azure/types.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { keyFacts } from '../src/report/facts.mjs';
import { recordsByNode } from '../src/report/details-page.mjs';
import { COVERAGE_FIXTURE } from './fixtures/azure-coverage-fixture.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES = ['azure-landing-zone', 'azure-enterprise', 'azure-governance', 'azure-subscription', 'azure-vm-subnet'];
const corpus = () => [...SAMPLES.map((s) => readFileSync(join(ROOT, 'examples', s, 'inventory.json'), 'utf8')), JSON.stringify(COVERAGE_FIXTURE, null, 2)];
const cli = (...args) => execFileSync(process.execPath, [join(ROOT, 'bin/spartanatlas.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });

test('the coverage fixture is fictional and makes a valid graph', () => {
  const text = JSON.stringify(COVERAGE_FIXTURE, null, 2);
  const graph = normalizeAzureInventory(text, { sourcePath: 'fixture.json' });
  assert.deepEqual(validateGraph(graph), []);
  const subscriptions = new Set(COVERAGE_FIXTURE.resources.map((r) => r.subscriptionId));
  for (const id of subscriptions) assert.match(id, /^([0-9])\1{7}-\1{4}-\1{4}-\1{4}-\1{12}$/, 'a fictional subscription ID');
});

test('the matrix has one row per recognised type, with the shape the task asks for', () => {
  const rows = coverageMatrix();
  assert.equal(rows.length, Object.keys(AZURE_TYPES).length);
  assert.equal(new Set(rows.map((r) => r.type)).size, rows.length);
  for (const r of rows) {
    assert.equal(r.type, r.type.toLowerCase());
    assert.ok(r.label && r.category, r.type);
    assert.ok(COVERAGE_AREAS.includes(r.area), `${r.type}: area ${r.area}`);
    assert.ok(['official', 'generic'].includes(r.icon), r.type);
    assert.ok(Number.isInteger(r.facts) && r.facts >= 0, r.type);
    assert.ok(Array.isArray(r.relationships) && Array.isArray(r.docs), r.type);
    assert.equal(typeof r.tests, 'boolean', r.type);
    assert.ok(r.limits === null || typeof r.limits === 'string', r.type);
    for (const url of r.docs) assert.match(url, /^https:\/\/learn\.microsoft\.com\/en-us\//, r.type);
    if (r.relationships.length) assert.ok(r.docs.length > 0, `${r.type}: a type with mappings names its documentation`);
    assert.equal(r.handling, handlingOf(r));
  }
  for (const area of COVERAGE_AREAS.filter((a) => a !== 'Other')) assert.ok(rows.some((r) => r.area === area), `area ${area} has at least one type`);
  for (const type of Object.keys(TYPE_LIMITS)) assert.ok(AZURE_TYPES[type], `a limit is stated for a recognised type: ${type}`);
  assert.ok(GENERAL_LIMITS.length >= 5);
});

test('"tested" is claimed exactly for the types the fictional corpus exercises', () => {
  const rows = new Map(coverageMatrix().map((r) => [r.type, r]));
  const state = new Map();
  for (const text of corpus()) {
    const inventory = JSON.parse(text);
    const graph = normalizeAzureInventory(text, { sourcePath: 'x.json' });
    const records = recordsByNode(graph, inventory);
    for (const n of graph.nodes) {
      const row = rows.get(n.type); const record = records.get(n.id);
      if (!row || !record || n.status !== 'resolved') continue;
      const s = state.get(n.type) ?? { facts: false, links: false };
      const labels = new Set(keyFacts(record).map(([label]) => label));
      if (row.factLabels.some((l) => labels.has(l))) s.facts = true;
      if (graph.edges.some((e) => (e.from === n.id || e.to === n.id) && row.relationships.includes(e.kind))) s.links = true;
      state.set(n.type, s);
    }
  }
  // Exercised: a record of the type is read, a curated fact is shown when the type has facts,
  // and a link of one of its kinds is made when the type has mappings.
  const exercised = [...rows.values()].filter((row) => { const s = state.get(row.type); return s && (row.facts === 0 || s.facts) && (row.relationships.length === 0 || s.links); }).map((r) => r.type).sort();
  assert.deepEqual([...TESTED_TYPES].sort(), exercised);
  // "Specialised" is never claimed without a test.
  for (const row of rows.values()) {
    if (row.handling === 'specialised') assert.ok(row.tests && (row.facts > 0 || row.relationships.length > 0), row.type);
    if (!row.tests) assert.equal(row.handling, 'recognised', row.type);
  }
});

test('the summary counts are those of the matrix', () => {
  const rows = coverageMatrix();
  const s = coverageSummary(rows);
  assert.equal(s.types, rows.length);
  assert.equal(s.withFacts, rows.filter((r) => r.facts > 0).length);
  assert.equal(s.withRelationships, rows.filter((r) => r.relationships.length > 0).length);
  assert.equal(s.withTests, rows.filter((r) => r.tests).length);
  assert.equal(s.specialised + s.recognised, rows.length);
  assert.equal(s.byArea.reduce((n, a) => n + a.types, 0), rows.length);
  assert.ok(s.types >= 130 && s.withTests >= 120, 'the catalogue did not shrink');
});

test('every relationship mapping names a documentation page', () => {
  const mappings = relationshipMappings();
  assert.ok(mappings.filter((m) => m.basis === 'explicit').length > 150);
  assert.equal(mappings.filter((m) => m.basis !== 'explicit').length, 23);
  for (const m of mappings) assert.match(m.docs, /^https:\/\/learn\.microsoft\.com\/en-us\//, JSON.stringify(m).slice(0, 120));
});

test('an inventory is split into specialised, recognised and generic types; an unknown type is generic', () => {
  const inventory = JSON.parse(readFileSync(join(ROOT, 'examples/azure-landing-zone/inventory.json'), 'utf8'));
  const found = inventoryCoverage(inventory);
  const widget = found.types.find((x) => x.type === 'microsoft.madeup/widgets');
  assert.deepEqual([widget.handling, widget.count, widget.facts, widget.relationships.length], ['generic', 1, 0, 0]);
  // Subnets are counted too: they are resources of their own in the graph, carried inside their network's record.
  const subnets = inventory.resources.reduce((n, r) => n + (r.properties?.subnets?.length ?? 0), 0);
  // Child records (read with -ResourceDetail) are counted apart from resources, here as in every command: together they are every record.
  assert.deepEqual([found.totals.resources, found.totals.childRecords], [118, 13]);
  assert.equal(found.totals.resources + found.totals.childRecords, inventory.resources.length + subnets);
  assert.equal(found.totals.generic.types, 1);
  assert.equal(found.totals.specialised.resources + found.totals.recognised.resources + found.totals.generic.resources, found.totals.resources);
  assert.equal((found.totals.specialised.childRecords ?? 0) + (found.totals.recognised.childRecords ?? 0) + (found.totals.generic.childRecords ?? 0), found.totals.childRecords);
  assert.equal(found.types.reduce((n, x) => n + x.count, 0), found.totals.resources + found.totals.childRecords);
});

test('command line: coverage prints the catalogue, an inventory\'s coverage, and JSON', () => {
  const plain = cli('coverage');
  assert.match(plain, /resource types recognised/);
  assert.match(plain, /microsoft\.compute\/virtualmachines\s+Virtual machine/);
  const forFile = cli('coverage', 'examples/azure-landing-zone/inventory.json');
  assert.match(forFile, /Generic handling:\s+1 types?, 1 resources?/);
  assert.match(forFile, /microsoft\.madeup\/widgets\s+Azure madeup widgets\s+1\s+generic/);
  const json = JSON.parse(cli('coverage', '--json', 'examples/azure-landing-zone/inventory.json'));
  assert.equal(json.types.length, coverageMatrix().length);
  assert.deepEqual(Object.keys(json.types[0]), ['type', 'label', 'category', 'area', 'handling', 'icon', 'facts', 'relationships', 'docs', 'tests', 'limits']);
  assert.equal(json.inventory.totals.generic.types, 1);
  assert.equal(json.summary.types, json.types.length);
});

test('docs/azure-coverage.md is the generated document, up to date', () => {
  const text = coverageDocument();
  assert.equal(readFileSync(join(ROOT, 'docs/azure-coverage.md'), 'utf8'), text, 'run: node scripts/build-coverage-doc.mjs');
  assert.match(text, /GENERATED/i);
  assert.match(text, /not verified reachability|does not prove/i);
  assert.match(text, /not a certification/, 'it says what it is not');
  assert.ok(!/\bcompliant\b|\bcertified\b/i.test(text), 'no compliance claim');
});
