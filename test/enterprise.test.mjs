// The fictional enterprise sample (examples/azure-enterprise): a hub-and-spoke landing
// zone for the invented company Meridian Freight. These tests check that it stays a
// valid, fully mapped, fictional inventory and that every enterprise reference rule
// finds its links in it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGraph } from '../src/graph/graph.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { normalizeAzureInventory, REFERENCE_RULES, RELATIONSHIP_TEXT } from '../src/providers/azure/normalize.mjs';
import { AZURE_TYPES } from '../src/providers/azure/types.mjs';
import { keyFacts, headlineFact, SECRET_MARK } from '../src/report/facts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PATH = join(ROOT, 'examples', 'azure-enterprise', 'inventory.json');
const TEXT = readFileSync(PATH, 'utf8');
const INVENTORY = JSON.parse(TEXT);
const GRAPH = normalizeAzureInventory(TEXT, { sourcePath: 'examples/azure-enterprise/inventory.json' });
const byId = new Map(GRAPH.nodes.map((n) => [n.id, n]));

// The rules this sample exists to exercise (the VM/NIC/disk rules are covered elsewhere).
const ENTERPRISE_KINDS = [
  'peering', 'route-table', 'ddos-protection', 'gateway', 'local-gateway', 'firewall-policy',
  'backend-pool', 'private-link', 'snapshot-source', 'restore-source', 'host', 'workspace',
];

test('the enterprise sample is a fictional fixture', () => {
  assert.equal(INVENTORY.source, 'fixture');
  assert.equal(INVENTORY.scope.subscriptionId, '00000000-0000-0000-0000-000000000000');
  assert.match(INVENTORY.note, /fictional/i);
  for (const r of INVENTORY.resources) assert.equal(r.subscriptionId, '00000000-0000-0000-0000-000000000000', r.id);
  const ids = TEXT.match(/\/subscriptions\/[0-9a-f-]{36}/gi) ?? [];
  assert.deepEqual(ids.filter((id) => !id.endsWith('00000000-0000-0000-0000-000000000000')), []);
  // Public addresses come only from the documentation ranges.
  const publicIps = INVENTORY.resources.flatMap((r) => [r.properties?.ipAddress, r.properties?.gatewayIpAddress]).filter(Boolean);
  assert.ok(publicIps.length >= 5);
  for (const ip of publicIps) assert.match(ip, /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/, ip);
  assert.doesNotMatch(TEXT, /contoso|fabrikam|northwind|woodgrove|adventure ?works/i);
});

test('the enterprise sample is generated reproducibly with 2-space JSON', () => {
  assert.equal(TEXT, JSON.stringify(INVENTORY, null, 2) + '\n');
  assert.ok(INVENTORY.resources.length >= 130, `${INVENTORY.resources.length} resources`);
});

test('the enterprise sample normalizes to a valid graph with every reference resolved', () => {
  assert.deepEqual(validateGraph(GRAPH), []);
  assert.deepEqual(GRAPH.nodes.filter((n) => n.status === 'unresolved').map((n) => n.nativeId), []);
});

test('every resource type in the enterprise sample has a catalogue entry', () => {
  const types = new Set(GRAPH.nodes.map((n) => n.type));
  for (const t of types) assert.ok(AZURE_TYPES[t], `${t} is not in src/providers/azure/types.mjs`);
});

test('each enterprise reference rule finds at least one link in the sample', () => {
  for (const kind of ENTERPRISE_KINDS) {
    assert.ok(RELATIONSHIP_TEXT[kind], `${kind} has no RELATIONSHIP_TEXT phrase`);
    for (const rule of REFERENCE_RULES.filter((r) => r.kind === kind)) {
      // The record that holds the field is the "from" end, or the "to" end for a reverse rule.
      const found = GRAPH.edges.some((e) => e.kind === kind && byId.get(rule.reverse ? e.to : e.from).type === rule.type);
      assert.ok(found, `no ${kind} link from ${rule.type} (${rule.path.join('.')})`);
    }
  }
  // Rules that reuse an older kind for new types.
  for (const [type, kind] of [
    ['microsoft.network/azurefirewalls', 'subnet'], ['microsoft.network/azurefirewalls', 'public-ip'],
    ['microsoft.network/bastionhosts', 'subnet'], ['microsoft.network/bastionhosts', 'public-ip'],
    ['microsoft.network/virtualnetworkgateways', 'subnet'], ['microsoft.network/virtualnetworkgateways', 'public-ip'],
    ['microsoft.network/applicationgateways', 'subnet'], ['microsoft.network/applicationgateways', 'public-ip'],
    ['microsoft.network/loadbalancers', 'subnet'], ['microsoft.network/privateendpoints', 'subnet'],
    ['microsoft.compute/virtualmachinescalesets', 'subnet'], ['microsoft.aad/domainservices', 'subnet'],
  ]) {
    assert.ok(GRAPH.edges.some((e) => e.kind === kind && byId.get(e.from).type === type), `no ${kind} link from ${type}`);
  }
});

test('a back-end pool reference links to the load balancer or gateway that owns the pool', () => {
  const pools = GRAPH.edges.filter((e) => e.kind === 'backend-pool');
  assert.ok(pools.length >= 3);
  for (const e of pools) {
    assert.match(byId.get(e.to).type, /^microsoft\.network\/(loadbalancers|applicationgateways)$/);
    assert.equal(byId.get(e.to).status, 'resolved');
    // The evidence still records the pool's own ID.
    assert.match(e.evidence[0].value, /\/backendAddressPools\//);
  }
});

test('hub-and-spoke peering is recorded in both directions', () => {
  const hub = GRAPH.nodes.find((n) => n.name === 'vnet-mf-hub-wus3');
  const peers = GRAPH.edges.filter((e) => e.kind === 'peering');
  const spokes = peers.filter((e) => e.from === hub.id).map((e) => e.to);
  assert.equal(spokes.length, 5);
  for (const s of spokes) assert.ok(peers.some((e) => e.from === s && e.to === hub.id), `${s} does not peer back`);
});

test('the enterprise sample splits into its resource groups', () => {
  const parts = splitByGroup(GRAPH);
  const groups = [...new Set(INVENTORY.resources.map((r) => r.resourceGroup))];
  assert.equal(parts.length, groups.length);
  assert.equal(parts.length, 16);
  assert.deepEqual(parts.map((p) => p.group.name).sort(), groups.sort());
  for (const p of parts) assert.deepEqual(validateGraph(p.graph), [], p.group.name);
  // Links between groups survive the split: the hub diagram draws its peered spokes.
  const hub = parts.find((p) => p.group.name === 'rg-mf-connectivity-hub');
  assert.ok(hub.counts.crossGroupLinks >= 10);
});

test('secret-looking fields in the enterprise sample are redacted in key facts', () => {
  const values = ['fictional-sample-psk', 'fictional-sample-token', 'AccountKey=fictional-sample-value'];
  for (const v of values) assert.ok(TEXT.includes(v), `the sample should carry ${v}`);
  const facts = JSON.stringify(INVENTORY.resources.map((r) => keyFacts(r)));
  for (const v of values) assert.ok(!facts.includes(v), `${v} leaked into key facts`);
  const storage = INVENTORY.resources.find((r) => r.name === 'stmfdocswus3');
  assert.match(new Map(keyFacts(storage)).get('Tags'), new RegExp(`legacyConnectionString=${SECRET_MARK.replace(/[[\]]/g, '\\$&')}`));
});

test('enterprise types have key facts and a headline', () => {
  const find = (name) => INVENTORY.resources.find((r) => r.name === name);
  const facts = (name) => new Map(keyFacts(find(name)));
  assert.equal(facts('afw-mf-hub-wus3').get('Threat intelligence mode'), 'Deny');
  assert.equal(facts('afw-mf-hub-wus3').get('Firewall policy'), 'afwp-mf-baseline');
  assert.equal(headlineFact(find('afw-mf-hub-wus3')), '10.10.0.68');
  assert.equal(facts('bas-mf-hub-wus3').get('SKU'), 'Standard');
  assert.match(facts('agw-mf-portal-wus3').get('Listeners'), /^3: /);
  assert.equal(facts('pe-mf-sql-portal').get('Target'), 'sql-mf-portal-wus3');
  assert.equal(facts('pe-mf-sql-portal').get('Target sub-resources'), 'sqlServer');
  assert.equal(facts('cn-mf-reno').get('Status'), 'Connected');
  assert.equal(facts('sql-mf-portal-wus3').get('Public network access'), 'Disabled');
  assert.equal(facts('sql-mf-portal-wus3/sqldb-mf-orders').get('Max size (GB)'), '512');
  assert.equal(facts('cosmos-mf-telemetry').get('Consistency'), 'Session');
  assert.equal(facts('rsv-mf-backup-wus3').get('Storage redundancy'), 'GeoRedundant');
  assert.equal(facts('vmss-mf-portal-web').get('Instances'), '4');
});
