import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeAzureInventory, parseArmId, azureNodeId } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';

const SAMPLE = 'examples/azure-vm-subnet/inventory.json';
const text = readFileSync(new URL(`../${SAMPLE}`, import.meta.url), 'utf8');
const lines = text.split('\n');
const graph = normalizeAzureInventory(text, { sourcePath: SAMPLE });
const byName = (name) => graph.nodes.find((n) => n.name === name);
const edge = (fromName, kind) => graph.edges.find((e) => e.from === byName(fromName).id && e.kind === kind);

test('sample produces a valid graph', () => {
  assert.deepEqual(validateGraph(graph), []);
  assert.equal(graph.format, 'spartanatlas.graph/v1');
});

test('node IDs are stable, scoped and case-insensitive', () => {
  const vm = byName('vm-web-01');
  assert.equal(vm.id, 'azure:/subscriptions/00000000-0000-0000-0000-000000000000/resourcegroups/rg-atlas-demo/providers/microsoft.compute/virtualmachines/vm-web-01');
  assert.equal(azureNodeId(vm.nativeId.toUpperCase()), vm.id);
  const again = normalizeAzureInventory(text, { sourcePath: SAMPLE });
  assert.deepEqual(again.nodes.map((n) => n.id), graph.nodes.map((n) => n.id));
  assert.deepEqual(again.edges.map((e) => e.id), graph.edges.map((e) => e.id));
});

test('VM -> network interface comes from the VM interface reference, with line evidence', () => {
  const e = edge('vm-web-01', 'network-interface');
  assert.equal(e.to, byName('nic-web-01').id);
  assert.equal(e.derivation, 'reference');
  const [primary, corroborating] = e.evidence;
  assert.equal(primary.field, 'properties.networkProfile.networkInterfaces[0].id');
  assert.match(lines[primary.line - 1], /"id": ".*networkInterfaces\/nic-web-01"/);
  // The interface's back-reference is recorded as a second source for the same link.
  assert.equal(corroborating.field, 'properties.virtualMachine.id');
  assert.equal(corroborating.record, byName('nic-web-01').id);
});

test('network interface -> subnet comes from its IP configuration', () => {
  const e = edge('nic-web-01', 'subnet');
  assert.equal(e.to, byName('snet-web').id);
  assert.equal(e.evidence[0].field, 'properties.ipConfigurations[0].properties.subnet.id');
  assert.match(lines[e.evidence[0].line - 1], /subnets\/snet-web"/);
});

test('subnets embedded in a virtual network become nodes contained by it', () => {
  const subnet = byName('snet-web');
  assert.equal(subnet.type, 'microsoft.network/virtualnetworks/subnets');
  assert.equal(subnet.details.addressPrefix, '10.20.1.0/24');
  const contains = graph.edges.filter((e) => e.kind === 'contains');
  assert.equal(contains.length, 2);
  assert.ok(contains.every((e) => e.from === byName('vnet-atlas-demo').id));
});

test('a shared resource group creates membership, never links', () => {
  assert.equal(graph.groups.length, 1);
  const [g] = graph.groups;
  assert.equal(g.kind, 'resource-group');
  assert.equal(g.members.length, 6);
  assert.ok(!graph.edges.some((e) => e.kind === 'resource-group' || e.evidence.some((x) => x.field === 'resourceGroup')));
  // Two resources share the group but have no field linking them: no edge between them.
  const ext = byName('HealthMonitor').id;
  const vnet = byName('vnet-atlas-demo').id;
  assert.ok(!graph.edges.some((e) => [e.from, e.to].includes(ext) && [e.from, e.to].includes(vnet)));
});

test('references outside the inventory are unresolved', () => {
  const nsg = byName('nsg-web');
  assert.equal(nsg.status, 'unresolved');
  assert.equal(nsg.typeLabel, 'Network security group');
  assert.equal(nsg.scope.group, 'rg-atlas-shared');
  assert.ok(!graph.groups.some((g) => g.members.includes(nsg.id)));
  const e = edge('nic-web-01', 'network-security-group');
  assert.equal(e.to, nsg.id);
  assert.equal(e.evidence[0].field, 'properties.networkSecurityGroup.id');
});

test('parent links implied only by the ID path are marked inferred', () => {
  const e = edge('HealthMonitor', 'parent');
  assert.equal(e.to, byName('vm-web-01').id);
  assert.equal(e.derivation, 'inferred');
  assert.match(e.reason, /resource ID path/);
  assert.equal(e.evidence[0].field, 'id');
});

test('unmapped types get a readable label', async () => {
  const { describeAzureType } = await import('../src/providers/azure/types.mjs');
  // Microsoft.Web/sites is in the catalogue since the coverage work, so an invented type stands in for "unmapped".
  assert.equal(describeAzureType('Microsoft.MadeUp/widgets').label, 'Azure madeup widgets');
  assert.equal(describeAzureType('Microsoft.MadeUp/widgets').mapped, false);
  assert.equal(describeAzureType('Microsoft.Web/sites').mapped, true);
  assert.equal(byName('HealthMonitor').typeLabel, 'Virtual machine extension');
});

test('parseArmId handles nested and malformed IDs', () => {
  const p = parseArmId('/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/v/subnets/a');
  assert.equal(p.type, 'microsoft.network/virtualnetworks/subnets');
  assert.equal(p.name, 'a');
  assert.equal(p.parentId, '/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/v');
  assert.equal(parseArmId('not-an-id'), null);
  assert.equal(parseArmId('/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks'), null);
});

test('empty inventories normalize to an empty, valid graph', () => {
  const empty = readFileSync(new URL('./fixtures/empty-inventory.json', import.meta.url), 'utf8');
  const g = normalizeAzureInventory(empty);
  assert.equal(g.nodes.length, 0);
  assert.deepEqual(validateGraph(g), []);
});

test('malformed inventories are rejected with reasons', () => {
  assert.throws(() => normalizeAzureInventory('{"format":"x","provider":"azure","resources":[{}]}'), /format must be.*\n.*id is required/s);
  assert.throws(() => normalizeAzureInventory('{"format":"spartanatlas.azure-inventory/v1","provider":"azure","resources":[{"id":"x","name":"x","type":"t"}]}'), /not an Azure resource ID/);
  assert.throws(() => normalizeAzureInventory('{not json'), SyntaxError);
});

test('extension resources and unrecognized references are handled', () => {
  const p = parseArmId('/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.Insights/diagnosticSettings/d');
  assert.equal(p.type, 'microsoft.insights/diagnosticsettings');
  assert.equal(p.parentId, '/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm');
  const inv = JSON.parse(text);
  inv.resources[2].properties.networkSecurityGroup.id = 'not-an-arm-id';
  const g = normalizeAzureInventory(JSON.stringify(inv, null, 2));
  const odd = g.nodes.find((n) => n.name === 'not-an-arm-id');
  assert.equal(odd.status, 'unresolved');
  assert.equal(odd.typeLabel, 'Unrecognized reference');
});

test('subnets say where their region comes from', () => {
  assert.equal(byName('snet-web').details.regionFrom, 'virtual network vnet-atlas-demo');
});
