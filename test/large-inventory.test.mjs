// Scale check: a fictional inventory of about 5,000 resources in 3 subscriptions
// and 60 resource groups is built in memory (never written to the repository) and
// taken through every step a real run uses. The limits are generous on purpose:
// they catch a step that has become quadratic, not ordinary machine differences.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { normalizeAzureInventory, RELATIONSHIP_TEXT } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { splitByGroup, emptyGroups, groupOfNode } from '../src/graph/split.mjs';
import { selectGraph } from '../src/graph/filter.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { writeXlsx } from '../src/export/xlsx.mjs';
import { toDrawio } from '../src/export/drawio.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { summaryReport } from '../src/report/pages.mjs';
import { networkModel } from '../src/report/network-page.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { crossBoundaryLinks, DEPENDENCY_DIRECTION, DEFAULT_DEPENDENCY_DIRECTION } from '../src/analysis/trace.mjs';
import { readZipEntries } from '../src/util/zip.mjs';

const STEP_LIMIT_MS = 20_000;
const TOTAL_LIMIT_MS = 60_000;

const SUBSCRIPTIONS = [
  { id: 'aaaaaaaa-1111-4111-8111-000000000001', name: 'Fictional Large One' },
  { id: 'aaaaaaaa-1111-4111-8111-000000000002', name: 'Fictional Large Two' },
  { id: 'aaaaaaaa-1111-4111-8111-000000000003', name: 'Fictional Large Three' },
];
const GROUPS_PER_SUBSCRIPTION = 20;
const VMS_PER_GROUP = 27;
const SUBNETS_PER_NETWORK = 4;
const MG = '/providers/Microsoft.Management/managementGroups/mg-fictional-large';

/** A fictional inventory: per resource group a network with subnets, a security group, a storage account, and VMs with an interface and a disk each. */
function makeInventory() {
  const resources = [];
  const resourceGroups = [];
  for (const [s, sub] of SUBSCRIPTIONS.entries()) {
    for (let g = 0; g < GROUPS_PER_SUBSCRIPTION; g++) {
      const rg = `rg-large-${s + 1}-${String(g + 1).padStart(2, '0')}`;
      const base = `/subscriptions/${sub.id}/resourceGroups/${rg}`;
      const id = (type, name) => `${base}/providers/${type}/${name}`;
      const place = { location: g % 2 ? 'westus3' : 'eastus2', resourceGroup: rg, subscriptionId: sub.id };
      // A getter, so every record has its own tags object, as parsed JSON would.
      const common = { ...place, get tags() { return { env: g % 3 ? 'prod' : 'dev', owner: `team-${g % 5}` }; } };
      resourceGroups.push({ id: base, name: rg, subscriptionId: sub.id, location: place.location, tags: {} });
      const vnet = `vnet-${s + 1}-${g + 1}`;
      const nsg = `nsg-${s + 1}-${g + 1}`;
      const subnetId = (i) => id('Microsoft.Network/virtualNetworks', `${vnet}/subnets/snet-${i}`);
      resources.push({
        id: id('Microsoft.Network/networkSecurityGroups', nsg), name: nsg, type: 'microsoft.network/networksecuritygroups', ...common,
        properties: { securityRules: [{ name: 'allow-https', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '10.0.0.0/8', destinationPortRange: '443', destinationAddressPrefix: '*', sourcePortRange: '*' } }] },
      });
      resources.push({
        id: id('Microsoft.Network/virtualNetworks', vnet), name: vnet, type: 'microsoft.network/virtualnetworks', ...common,
        properties: {
          addressSpace: { addressPrefixes: [`10.${s * GROUPS_PER_SUBSCRIPTION + g}.0.0/16`] },
          subnets: Array.from({ length: SUBNETS_PER_NETWORK }, (_, i) => ({
            id: subnetId(i), name: `snet-${i}`,
            properties: { addressPrefix: `10.${s * GROUPS_PER_SUBSCRIPTION + g}.${i}.0/24`, networkSecurityGroup: { id: id('Microsoft.Network/networkSecurityGroups', nsg) } },
          })),
        },
      });
      const st = `stlarge${s + 1}x${String(g + 1).padStart(2, '0')}`;
      resources.push({
        id: id('Microsoft.Storage/storageAccounts', st), name: st, type: 'microsoft.storage/storageaccounts', ...common, kind: 'StorageV2', sku: { name: 'Standard_LRS' },
        properties: { allowBlobPublicAccess: false, minimumTlsVersion: 'TLS1_2', supportsHttpsTrafficOnly: true, primaryEndpoints: { blob: `https://${st}.blob.core.windows.net/` } },
      });
      for (let v = 0; v < VMS_PER_GROUP; v++) {
        const n = `${s + 1}-${g + 1}-${String(v + 1).padStart(2, '0')}`;
        const vmId = id('Microsoft.Compute/virtualMachines', `vm-${n}`);
        const nicId = id('Microsoft.Network/networkInterfaces', `nic-${n}`);
        const diskId = id('Microsoft.Compute/disks', `disk-${n}`);
        resources.push({
          id: vmId, name: `vm-${n}`, type: 'microsoft.compute/virtualmachines', ...common,
          properties: {
            hardwareProfile: { vmSize: 'Standard_D2s_v5' },
            storageProfile: { osDisk: { osType: 'Linux', managedDisk: { id: diskId } } },
            osProfile: { computerName: `vm-${n}`, adminUsername: 'atlasadmin' },
            networkProfile: { networkInterfaces: [{ id: nicId }] },
          },
        });
        resources.push({
          id: nicId, name: `nic-${n}`, type: 'microsoft.network/networkinterfaces', ...common,
          properties: {
            ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: `10.${s * GROUPS_PER_SUBSCRIPTION + g}.${v % SUBNETS_PER_NETWORK}.${10 + v}`, subnet: { id: subnetId(v % SUBNETS_PER_NETWORK) } } }],
            virtualMachine: { id: vmId },
          },
        });
        resources.push({
          id: diskId, name: `disk-${n}`, type: 'microsoft.compute/disks', ...common, managedBy: vmId, sku: { name: 'Premium_LRS' },
          properties: { diskSizeGB: 128, diskState: 'Attached', osType: 'Linux' },
        });
      }
    }
  }
  return {
    format: 'spartanatlas.azure-inventory/v1',
    provider: 'azure',
    source: 'fixture',
    note: 'Fictional inventory generated in memory by test/large-inventory.test.mjs.',
    scope: { managementGroup: MG, subscriptions: SUBSCRIPTIONS.map((s) => ({ id: s.id, name: s.name })) },
    retrievedAt: '2026-12-03T00:00:00Z',
    containers: {
      managementGroups: [{ id: MG, name: 'mg-fictional-large', displayName: 'Fictional Large', parent: null }],
      subscriptions: SUBSCRIPTIONS.map((s) => ({ subscriptionId: s.id, name: s.name, state: 'Enabled', managementGroup: MG })),
      resourceGroups,
    },
    resources,
  };
}

/** A slightly changed copy: some machines resized, some retagged, one machine with its interface and disk removed, one storage account added. */
function changedCopy(inventory) {
  const copy = structuredClone(inventory);
  copy.retrievedAt = '2026-12-04T00:00:00Z';
  const vms = copy.resources.filter((r) => r.type === 'microsoft.compute/virtualmachines');
  for (let i = 0; i < 25; i++) vms[i * 60].properties.hardwareProfile.vmSize = 'Standard_D8s_v5';
  for (let i = 0; i < 10; i++) vms[i * 60 + 7].tags.owner = 'team-renamed';
  const gone = /\/(virtualMachines\/vm|networkInterfaces\/nic|disks\/disk)-3-20-27$/;
  copy.resources = copy.resources.filter((r) => !gone.test(r.id));
  const sub = SUBSCRIPTIONS[0].id;
  copy.resources.push({
    id: `/subscriptions/${sub}/resourceGroups/rg-large-1-01/providers/Microsoft.Storage/storageAccounts/stlargeadded`, name: 'stlargeadded', type: 'microsoft.storage/storageaccounts',
    location: 'eastus2', resourceGroup: 'rg-large-1-01', subscriptionId: sub, tags: {}, kind: 'StorageV2', sku: { name: 'Standard_LRS' },
    properties: { allowBlobPublicAccess: false, minimumTlsVersion: 'TLS1_2', supportsHttpsTrafficOnly: true },
  });
  return copy;
}

test('about 5,000 resources in 3 subscriptions and 60 groups: every step stays fast and correct', { timeout: 300_000 }, (t) => {
  const times = [];
  const step = (name, fn) => {
    const t0 = performance.now();
    const out = fn();
    const ms = performance.now() - t0;
    times.push([name, ms]);
    t.diagnostic(`${name}: ${ms.toFixed(0)} ms`);
    return out;
  };

  const inventory = makeInventory();
  const groups = SUBSCRIPTIONS.length * GROUPS_PER_SUBSCRIPTION;
  const records = groups * (3 + VMS_PER_GROUP * 3);
  const subnets = groups * SUBNETS_PER_NETWORK;
  assert.equal(inventory.resources.length, records);
  assert.ok(records >= 4900 && records <= 5200, `${records} records`);
  const text = JSON.stringify(inventory, null, 2);
  t.diagnostic(`inventory: ${records} records, ${groups} resource groups, ${SUBSCRIPTIONS.length} subscriptions, ${(text.length / 1e6).toFixed(1)} MB of JSON`);

  const graph = step('normalizeAzureInventory', () => normalizeAzureInventory(text, { sourcePath: 'memory/large-inventory.json' }));
  assert.equal(graph.nodes.length, records + subnets);
  assert.equal(graph.nodes.filter((n) => n.status === 'unresolved').length, 0, 'every reference resolves');
  assert.equal(graph.groups.length, groups);
  assert.equal(graph.containers.filter((c) => c.kind === 'account').length, SUBSCRIPTIONS.length);
  // Per machine: interface, disk, and the interface's subnet. Per subnet: contained by its network, filtered by the group's security group.
  assert.ok(graph.edges.length >= groups * VMS_PER_GROUP * 3 + subnets * 2, `${graph.edges.length} links`);

  const problems = step('validateGraph', () => validateGraph(graph));
  assert.deepEqual(problems, []);

  const parts = step('splitByGroup', () => splitByGroup(graph));
  assert.equal(parts.length, groups);
  assert.equal(new Set(parts.map((p) => p.slug)).size, groups, 'every group has its own slug');
  assert.deepEqual(emptyGroups(graph), []);
  assert.equal(parts.reduce((n, p) => n + p.counts.resources, 0), graph.nodes.length);
  const groupOf = groupOfNode(graph);
  for (const p of parts) {
    assert.equal(p.counts.resources, 3 + VMS_PER_GROUP * 3 + SUBNETS_PER_NETWORK);
    assert.equal(p.counts.crossGroupLinks, 0);
    assert.ok(p.graph.nodes.every((n) => groupOf(n) === p.group.id));
  }
  step('validateGraph for each of the 60 group graphs', () => { for (const p of parts) assert.deepEqual(validateGraph(p.graph), [], p.slug); });

  const narrowed = step('selectGraph (one subscription)', () => selectGraph(graph, { account: SUBSCRIPTIONS[1].name }));
  assert.deepEqual(narrowed.problems, []);
  assert.equal(narrowed.graph.selection.resources, graph.nodes.length / SUBSCRIPTIONS.length);
  assert.deepEqual(validateGraph(narrowed.graph), []);

  const tables = step('buildTables', () => buildTables(graph, inventory, { generator: 'test', title: 'Large fictional inventory' }));
  const resourcesTable = tables.find((x) => x.name === 'Resources');
  assert.equal(resourcesTable.rows.length, graph.nodes.length);

  const xlsx = step('writeXlsx', () => writeXlsx(tables, { title: 'Large fictional inventory', generator: 'test' }));
  const zip = readZipEntries(xlsx);
  assert.ok(zip.names().includes('xl/workbook.xml'));
  assert.equal(zip.names().filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).length, tables.length);

  const drawio = step('toDrawio', () => toDrawio(graph, { title: 'Large fictional inventory', generator: 'test' }));
  assert.match(drawio, /^<\?xml|^<mxfile/);
  assert.match(drawio, /<\/mxfile>\s*$/);
  assert.ok(drawio.includes('vm-3-20-27'));

  const explorer = step('explorerPage', () => explorerPage({
    graph, title: 'Explore: large fictional inventory', subtitle: 'Scale check.', relationText: RELATIONSHIP_TEXT,
    direction: { ...DEPENDENCY_DIRECTION, default: DEFAULT_DEPENDENCY_DIRECTION }, generator: 'test',
  }));
  const data = explorer.match(/<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/);
  assert.ok(data, 'the explorer embeds its data');
  assert.doesNotThrow(() => JSON.parse(data[1]));
  assert.ok(explorer.includes('vm-1-1-01') && explorer.includes('vm-3-20-27'));
  t.diagnostic(`explorer page: ${(explorer.length / 1e6).toFixed(1)} MB; xlsx: ${(xlsx.length / 1e6).toFixed(1)} MB; drawio: ${(drawio.length / 1e6).toFixed(1)} MB`);

  const summary = step('summaryReport', () => summaryReport({ graph, inventory, cross: crossBoundaryLinks(graph), title: 'Executive summary: large fictional inventory', generator: 'test' }));
  assert.match(summary, new RegExp(`${graph.nodes.length} resources in ${groups} resource groups across 3 subscriptions`));

  const model = step('networkModel', () => networkModel(graph));
  assert.equal(model.networks.length, groups);
  assert.equal(model.networks.reduce((n, x) => n + x.subnets.length, 0), subnets);
  assert.equal(model.networks.reduce((n, x) => n + x.subnets.reduce((m, s) => m + s.placed.length, 0), 0), groups * VMS_PER_GROUP);

  const later = changedCopy(inventory);
  const laterText = JSON.stringify(later, null, 2);
  const laterGraph = step('normalizeAzureInventory (changed copy)', () => normalizeAzureInventory(laterText, { sourcePath: 'memory/large-inventory-later.json' }));
  const diff = step('compareSnapshots', () => compareSnapshots({ before: { graph, inventory }, after: { graph: laterGraph, inventory: later } }));
  assert.equal(diff.summary.identical, false);
  assert.equal(diff.summary.resources.added, 1);
  assert.equal(diff.summary.resources.removed, 3);
  assert.equal(diff.summary.resources.modified, 35);
  assert.equal(diff.summary.byArea.size, 25);
  assert.equal(diff.summary.byArea.tags, 10);
  assert.deepEqual(diff.resources.added.map((n) => n.name), ['stlargeadded']);
  assert.deepEqual(diff.resources.removed.map((n) => n.name).sort(), ['disk-3-20-27', 'nic-3-20-27', 'vm-3-20-27']);

  const same = step('compareSnapshots (identical)', () => compareSnapshots({ before: { graph, inventory }, after: { graph, inventory } }));
  assert.equal(same.summary.identical, true);

  const total = times.reduce((n, [, ms]) => n + ms, 0);
  t.diagnostic(`total: ${total.toFixed(0)} ms`);
  for (const [name, ms] of times) assert.ok(ms < STEP_LIMIT_MS, `${name} took ${ms.toFixed(0)} ms, limit ${STEP_LIMIT_MS} ms`);
  assert.ok(total < TOTAL_LIMIT_MS, `all steps took ${total.toFixed(0)} ms, limit ${TOTAL_LIMIT_MS} ms`);
});
