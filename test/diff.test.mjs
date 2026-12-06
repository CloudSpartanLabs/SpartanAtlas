// Snapshot comparison (src/analysis/diff.mjs).
// Every name, ID, address and "secret" here is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';
import { compareSnapshots, compareRecords, classifyChange, formatValue, VOLATILE_FIELDS, AREAS } from '../src/analysis/diff.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const snapshot = (text, sourcePath) => ({ graph: normalizeAzureInventory(text, { sourcePath }), inventory: JSON.parse(text) });
const sample = (file) => snapshot(readFileSync(join(ROOT, 'examples', 'azure-governance', file), 'utf8'), `examples/azure-governance/${file}`);

const SUB = '44444444-4444-4444-4444-444444444444';
const RG = 'rg-diff';
const rid = (type, name) => `/subscriptions/${SUB}/resourceGroups/${RG}/providers/${type}/${name}`;
const res = (type, name, extra = {}) => ({ id: rid(type, name), name, type: type.toLowerCase(), location: 'westus3', resourceGroup: RG, subscriptionId: SUB, ...extra });
const make = (resources, extra = {}) => snapshot(JSON.stringify({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', resources, ...extra }, null, 2), 'fixture.json');
const NSG = 'Microsoft.Network/networkSecurityGroups';
const rule = (name, port, extra = {}) => ({ name, properties: { access: 'Allow', direction: 'Inbound', priority: 100, sourceAddressPrefix: '10.0.0.0/8', destinationPortRange: port, ...extra } });

test('the governance sample against its baseline', () => {
  const d = compareSnapshots({ before: sample('baseline.json'), after: sample('inventory.json') });
  assert.deepEqual(d.before, { retrievedAt: '2026-11-14T00:00:00Z', path: 'examples/azure-governance/baseline.json', resources: 46, links: 49 });
  assert.deepEqual(d.after, { retrievedAt: '2026-12-05T00:00:00Z', path: 'examples/azure-governance/inventory.json', resources: 46, links: 49 });
  assert.equal(d.scopeNote, null, 'both snapshots cover the same two subscriptions');
  assert.deepEqual(d.notes, []);

  assert.deepEqual(d.resources.added.map((n) => n.name), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.deepEqual(d.resources.removed.map((n) => n.name), ['disk-vm-legacy-01-os', 'nic-vm-legacy-01', 'vm-legacy-01']);
  const changes = d.resources.modified.map((m) => [m.node.name, m.areas, m.changes.map((c) => [c.path, c.change, c.area])]);
  assert.deepEqual(changes, [
    ['nsg-web', ['network'], [['properties.securityRules[allow-rdp-temp]', 'added', 'network']]],
    ['stprodatlasdata', ['security'], [['properties.allowBlobPublicAccess', 'changed', 'security']]],
    ['vm-web-01', ['size'], [['properties.hardwareProfile.vmSize', 'changed', 'size']]],
    ['vm-web-02', ['tags'], [['tags.owner', 'changed', 'tags']]],
  ]);
  const change = (name) => d.resources.modified.find((m) => m.node.name === name).changes[0];
  // One inserted rule is one added rule, carried whole.
  assert.equal('before' in change('nsg-web'), false);
  assert.equal(change('nsg-web').after.name, 'allow-rdp-temp');
  assert.equal(change('nsg-web').after.properties.destinationPortRange, '3389');
  assert.match(formatValue(change('nsg-web').after), /^name: allow-rdp-temp; properties\.access: Allow; .*properties\.destinationPortRange: 3389$/);
  assert.deepEqual([change('stprodatlasdata').before, change('stprodatlasdata').after], [false, true]);
  assert.deepEqual([change('vm-web-01').before, change('vm-web-01').after], ['Standard_D2s_v5', 'Standard_D4s_v5']);
  assert.deepEqual([change('vm-web-02').before, change('vm-web-02').after], ['web-team', 'web-platform-team']);

  assert.deepEqual(d.links.added.map((l) => `${l.fromName} ${l.kind} ${l.toName}`), ['nic-vm-app-01 subnet snet-app', 'vm-app-01 disk disk-vm-app-01-os', 'vm-app-01 network-interface nic-vm-app-01']);
  assert.deepEqual(d.links.removed.map((l) => `${l.fromName} ${l.kind} ${l.toName}`), ['nic-vm-legacy-01 subnet snet-app', 'vm-legacy-01 disk disk-vm-legacy-01-os', 'vm-legacy-01 network-interface nic-vm-legacy-01']);
  assert.deepEqual(d.links.added[0], {
    id: d.links.added[0].id, from: d.links.added[0].from, to: d.links.added[0].to, kind: 'subnet', derivation: 'reference', evidence: d.links.added[0].evidence,
    fromName: 'nic-vm-app-01', toName: 'snet-app', fromType: 'Network interface', toType: 'Subnet', betweenExisting: false,
  });

  assert.deepEqual(d.permissions.added.map((p) => `${p.role} / ${p.principal.type} / ${p.scope.name}`), ['Owner / User / Atlas Outfitters Production', 'Reader / ServicePrincipal / rg-prod-data']);
  assert.deepEqual(d.permissions.removed, []);

  assert.deepEqual(d.findings.added.map((f) => `${f.source} ${f.severity}`).sort(), [
    'azure-advisor high', 'azure-policy medium', 'defender-for-cloud high', 'defender-for-cloud medium',
    'spartanatlas high', 'spartanatlas medium', 'spartanatlas medium',
  ]);
  assert.deepEqual(d.findings.added.filter((f) => f.source === 'spartanatlas').map((f) => f.check).sort(), ['broad-role-assignment', 'nsg-open-inbound', 'storage-anonymous-blob-access']);
  assert.deepEqual(d.findings.resolved, []);
  assert.deepEqual(d.containers, { added: [], removed: [], notCompared: [] }); // notCompared: added with fix round 1 (CR-21)

  assert.deepEqual(d.summary, {
    resources: { added: 3, removed: 3, modified: 4, unchanged: 39 },
    changes: 4,
    byArea: { network: 1, security: 1, identity: 0, size: 1, tags: 1, other: 0 },
    // The same changes under five headings: the size change counts under "other".
    byCategory: { network: { changes: 1, resources: 1 }, security: { changes: 1, resources: 1 }, identity: { changes: 0, resources: 0 }, tags: { changes: 1, resources: 1 }, other: { changes: 1, resources: 1 } },
    tags: { added: 0, removed: 0, changed: 1, resources: 1 },
    links: { added: 3, removed: 3 },
    permissions: { added: 2, removed: 0 },
    findings: { added: 7, resolved: 0, addedBySeverity: { high: 3, medium: 4 }, resolvedBySeverity: {} },
    containers: { added: 0, removed: 0 },
    identical: false,
    // October against November: two whole months, both in USD, so cost is compared.
    cost: { compared: true, changed: 18 },
  });
});

test('the comparison read backwards swaps added and removed', () => {
  const d = compareSnapshots({ before: sample('inventory.json'), after: sample('baseline.json') });
  assert.deepEqual(d.resources.removed.map((n) => n.name), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.deepEqual([d.summary.findings.added, d.summary.findings.resolved, d.summary.permissions.removed], [0, 7, 2]);
  const nsg = d.resources.modified.find((m) => m.node.name === 'nsg-web').changes;
  assert.deepEqual(nsg.map((c) => [c.path, c.change, 'after' in c]), [['properties.securityRules[allow-rdp-temp]', 'removed', false]]);
  assert.equal(nsg[0].before.name, 'allow-rdp-temp');
});

test('a snapshot compared with itself is identical', () => {
  const a = sample('inventory.json');
  const d = compareSnapshots({ before: a, after: sample('inventory.json') });
  assert.equal(d.summary.identical, true);
  assert.deepEqual(d.summary.resources, { added: 0, removed: 0, modified: 0, unchanged: 46 });
  assert.deepEqual([d.resources.modified, d.links.added, d.findings.added, d.permissions.added], [[], [], [], []]);
});

test('named list elements are matched by name, not by position', () => {
  const before = { properties: { securityRules: [rule('a', '80'), rule('b', '443'), rule('c', '8080')] } };
  const after = { properties: { securityRules: [rule('new', '22'), rule('c', '8080'), rule('a', '80'), rule('b', '8443')] } };
  assert.deepEqual(compareRecords(before, after).map((c) => [c.path, c.change, c.before?.name ?? c.before, c.after?.name ?? c.after]), [
    ['properties.securityRules[b].properties.destinationPortRange', 'changed', '443', '8443'],
    ['properties.securityRules[new]', 'added', undefined, 'new'],
  ]);
  // Elements with an id but no name are matched by id, labelled by its last part.
  const byId = compareRecords(
    { properties: { subnets: [{ id: '/x/subnets/One' }, { id: '/x/subnets/two', flag: 1 }] } },
    { properties: { subnets: [{ id: '/x/subnets/two', flag: 2 }, { id: '/X/SUBNETS/ONE' }] } },
  );
  assert.deepEqual(byId.map((c) => [c.path, c.before, c.after]), [['properties.subnets[One].id', '/x/subnets/One', '/X/SUBNETS/ONE'], ['properties.subnets[two].flag', 1, 2]]);
  // Without a usable key (duplicates, or nothing to key on) elements are compared by position.
  const byIndex = compareRecords({ list: [{ v: 1 }, { v: 2 }] }, { list: [{ v: 1 }, { v: 3 }, { v: 4 }] });
  assert.deepEqual(byIndex.map((c) => [c.path, c.change]), [['list[1].v', 'changed'], ['list[2]', 'added']]);
  const dup = compareRecords({ list: [{ name: 'x', v: 1 }, { name: 'x', v: 2 }] }, { list: [{ name: 'x', v: 1 }, { name: 'x', v: 9 }] });
  assert.deepEqual(dup.map((c) => c.path), ['list[1].v']);
  // A list that becomes empty, or is filled from empty.
  assert.deepEqual(compareRecords({ rules: [rule('a', '80')] }, { rules: [] }).map((c) => [c.path, c.change]), [['rules[a]', 'removed']]);
  assert.deepEqual(compareRecords({ rules: [] }, { rules: [rule('a', '80')] }).map((c) => [c.path, c.change]), [['rules[a]', 'added']]);
});

test('order alone is not a change; a real difference in a plain list is', () => {
  assert.deepEqual(compareRecords({ zones: ['1', '2', '3'], p: { prefixes: ['10.0.0.0/16', '10.1.0.0/16'] } }, { zones: ['3', '1', '2'], p: { prefixes: ['10.1.0.0/16', '10.0.0.0/16'] } }), []);
  assert.deepEqual(compareRecords({ zones: ['1', '2'] }, { zones: ['2', '3'] }), [{ path: 'zones', change: 'changed', before: ['1', '2'], after: ['2', '3'], area: 'other' }]);
  assert.deepEqual(compareRecords({ zones: ['1', '1'] }, { zones: ['1'] }).length, 1, 'a repeated value that goes away is a change');
  assert.deepEqual(compareRecords({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), [], 'key order never matters');
});

test('fields that change by themselves are ignored', () => {
  const before = {
    etag: 'W/"1"', properties: {
      provisioningState: 'Updating', resourceGuid: 'g-1', changedTime: '2026-01-01', lastModifiedTime: '2026-01-01', timeCreated: '2025-01-01T00:00:00Z',
      systemData: { createdAt: '2025-01-01', lastModifiedAt: '2026-01-01' },
      extended: { instanceView: { powerState: { code: 'PowerState/running' }, statuses: [{ code: 'ProvisioningState/succeeded', time: '2026-01-01T00:00:00Z' }] } },
      securityRules: [{ name: 'a', etag: 'W/"1"', properties: { provisioningState: 'Succeeded', priority: 100 } }],
    },
  };
  const after = {
    etag: 'W/"2"', properties: {
      provisioningState: 'Succeeded', resourceGuid: 'g-2', changedTime: '2026-02-02', lastModifiedTime: '2026-02-02', timeCreated: '2025-01-01T00:00:00Z',
      systemData: { createdAt: '2025-01-01', lastModifiedAt: '2026-02-02' },
      extended: { instanceView: { powerState: { code: 'PowerState/deallocated' }, statuses: [{ code: 'ProvisioningState/succeeded', time: '2026-02-02T00:00:00Z' }] } },
      securityRules: [{ name: 'a', etag: 'W/"2"', properties: { provisioningState: 'Succeeded', priority: 100 } }, { name: 'b', etag: 'W/"3"', properties: { provisioningState: 'Succeeded', priority: 110 } }],
    },
  };
  const got = compareRecords(before, after);
  // The power state is a real change; the timestamps and etags around it are not.
  assert.deepEqual(got.map((c) => [c.path, c.change]), [
    ['properties.extended.instanceView.powerState.code', 'changed'],
    ['properties.securityRules[b]', 'added'],
  ]);
  assert.deepEqual(got[1].after, { name: 'b', properties: { priority: 110 } }, 'an added element carries no volatile fields');
  assert.deepEqual(compareRecords({ properties: { timeCreated: '2025-01-01' } }, { properties: { timeCreated: '2026-06-01' } }).length, 1, 'a creation time that changes means a new resource');
  assert.deepEqual(compareRecords({ time: '09:00' }, { time: '10:00' }).length, 1, '`time` is only volatile inside an instance view');
  assert.ok(VOLATILE_FIELDS.keys.includes('etag') && VOLATILE_FIELDS.prefixes.includes('lastmodified'));
});

test('changes are classified by area', () => {
  const cases = {
    'tags.owner': 'tags',
    tags: 'tags',
    'identity.type': 'identity',
    'identity.userAssignedIdentities./subscriptions/x.principalId': 'identity',
    'properties.hardwareProfile.vmSize': 'size',
    'sku.name': 'size',
    'sku.capacity': 'size',
    'properties.diskSizeGB': 'size',
    'properties.sku.tier': 'size',
    'properties.minimumTlsVersion': 'security',
    'properties.allowBlobPublicAccess': 'security',
    'properties.publicNetworkAccess': 'security',
    'properties.networkAcls.defaultAction': 'security',
    'properties.supportsHttpsTrafficOnly': 'security',
    'properties.enablePurgeProtection': 'security',
    'properties.encryption.keySource': 'security',
    'properties.osProfile.linuxConfiguration.disablePasswordAuthentication': 'security',
    'properties.securityRules[allow-rdp-temp]': 'network',
    'properties.addressSpace.addressPrefixes': 'network',
    'properties.addressPrefix': 'network',
    'properties.routes[default].properties.nextHopIpAddress': 'network',
    'properties.virtualNetworkPeerings[hub-to-prod].properties.peeringState': 'network',
    'properties.ipConfigurations[ipconfig1].properties.privateIPAddress': 'network',
    'properties.networkAcls.virtualNetworkRules[snet-app]': 'network',
    'properties.privateEndpointConnections[pe-1]': 'network',
    'properties.networkSecurityGroup.id': 'network',
    'properties.extended.instanceView.powerState.code': 'other',
    'properties.retentionInDays': 'size',
    location: 'other',
    'properties.version': 'other',
  };
  for (const [path, area] of Object.entries(cases)) assert.equal(classifyChange(path), area, path);
  assert.deepEqual(AREAS, ['network', 'security', 'identity', 'size', 'tags', 'other']);
});

test('a secret never appears in a comparison, even when it is what changed', () => {
  const OLD = 'Zq7-fictional-old-password-0001';
  const NEW = 'Zq7-fictional-new-password-0002';
  const CONN = 'DefaultEndpointsProtocol=https;AccountName=stfictional;AccountKey=RmljdGlvbmFsS2V5T25seQ==;EndpointSuffix=core.windows.net';
  const SAS = 'https://stfictional.blob.core.windows.net/c?sv=2024&sig=Fictional%2BSignature%3D';
  const site = (password, extra = {}) => res('Microsoft.Web/sites', 'app-secret', {
    tags: { note: 'plain', legacyConnection: CONN },
    properties: {
      httpsOnly: true, adminPassword: password,
      siteConfig: { appSettings: [{ name: 'STORAGE', value: CONN }, { name: 'PLAIN', value: 'visible-setting' }], ...extra },
    },
  });
  const before = make([site(OLD)]);
  const after = make([site(NEW, { connectionStrings: [{ name: 'db', connectionString: SAS, type: 'Custom' }], apiKey: 'fictional-api-key-123456' })]);
  const d = compareSnapshots({ before, after });
  const text = JSON.stringify(d);
  for (const secret of [OLD, NEW, 'RmljdGlvbmFsS2V5T25seQ', 'Fictional%2BSignature', 'fictional-api-key-123456']) {
    assert.equal(text.includes(secret), false, `"${secret}" must not appear in the comparison`);
  }
  assert.ok(text.includes('visible-setting') === false, 'unchanged values are not copied at all');
  const changes = d.resources.modified[0].changes;
  assert.deepEqual(changes.map((c) => [c.path, c.change, c.secret ?? false]), [
    ['properties.adminPassword', 'changed', true],
    ['properties.siteConfig.connectionStrings', 'added', false],
    ['properties.siteConfig.apiKey', 'added', false],
  ]);
  // The changed secret is reported as changed, with the mark on both sides.
  assert.deepEqual([changes[0].before, changes[0].after], [SECRET_MARK, SECRET_MARK]);
  assert.deepEqual(changes[1].after, [{ name: 'db', connectionString: SECRET_MARK, type: 'Custom' }]);
  assert.equal(changes[2].after, SECRET_MARK);
  assert.equal(formatValue(changes[1].after).includes('sig='), false);
  // The same holds for resources that were added or removed whole: nodes carry redacted tags only.
  const gone = compareSnapshots({ before, after: make([]) });
  assert.equal(JSON.stringify(gone).includes('RmljdGlvbmFsS2V5T25seQ'), false);
  assert.equal(gone.resources.removed[0].details.tags.legacyConnection, SECRET_MARK);
  // And for a secret inside a named list element that changed.
  const rows = compareRecords(
    { settings: [{ name: 'k', sharedKey: 'fictional-shared-key-AAAA' }] },
    { settings: [{ name: 'k', sharedKey: 'fictional-shared-key-BBBB' }] },
  );
  assert.deepEqual(rows, [{ path: 'settings[k].sharedKey', change: 'changed', secret: true, before: SECRET_MARK, after: SECRET_MARK, area: 'security' }]);
});

test('a subnet change is reported once, on the subnet', () => {
  const VNET = 'Microsoft.Network/virtualNetworks';
  const vnet = (prefix, extraSubnets = []) => res(VNET, 'vnet-diff', {
    properties: {
      addressSpace: { addressPrefixes: ['10.5.0.0/16'] },
      subnets: [{ id: `${rid(VNET, 'vnet-diff')}/subnets/snet-a`, name: 'snet-a', properties: { addressPrefix: prefix } }, ...extraSubnets],
    },
  });
  const d = compareSnapshots({ before: make([vnet('10.5.1.0/24')]), after: make([vnet('10.5.2.0/24', [{ id: `${rid(VNET, 'vnet-diff')}/subnets/snet-b`, name: 'snet-b', properties: { addressPrefix: '10.5.3.0/24' } }])]) });
  assert.deepEqual(d.resources.modified.map((m) => [m.node.name, m.changes.map((c) => [c.path, c.before, c.after, c.area])]), [
    ['snet-a', [['properties.addressPrefix', '10.5.1.0/24', '10.5.2.0/24', 'network']]],
  ]);
  assert.deepEqual(d.resources.added.map((n) => n.name), ['snet-b']);
  assert.deepEqual(d.links.added.map((l) => [l.fromName, l.kind, l.toName, l.betweenExisting]), [['vnet-diff', 'contains', 'snet-b', false]]);
  assert.equal(d.summary.resources.unchanged, 1, 'the virtual network itself did not change');
});

test('links between resources that both already existed are marked', () => {
  const NIC = 'Microsoft.Network/networkInterfaces';
  const nic = (nsg) => res(NIC, 'nic-a', { properties: nsg ? { networkSecurityGroup: { id: rid(NSG, nsg) } } : {} });
  const groups = [res(NSG, 'nsg-a', { properties: {} }), res(NSG, 'nsg-b', { properties: {} })];
  const d = compareSnapshots({ before: make([nic('nsg-a'), ...groups]), after: make([nic('nsg-b'), ...groups]) });
  assert.deepEqual(d.links.added.map((l) => [l.fromName, l.toName, l.betweenExisting]), [['nic-a', 'nsg-b', true]]);
  assert.deepEqual(d.links.removed.map((l) => [l.fromName, l.toName, l.betweenExisting]), [['nic-a', 'nsg-a', true]]);
  assert.deepEqual(d.resources.modified.map((m) => m.changes.map((c) => c.path)), [['properties.networkSecurityGroup.id']]);
  // The checks follow: one group is now unattached and the other no longer is.
  assert.deepEqual(d.findings.added.map((f) => f.check), ['unattached-network-security-group']);
  assert.deepEqual(d.findings.resolved.map((f) => f.check), ['unattached-network-security-group']);
});

test('different scopes are called out, because "removed" may only mean "not in scope"', () => {
  const one = [res(NSG, 'nsg-a', { properties: {} })];
  const scoped = (scope) => make(one, { scope });
  const note = (a, b) => compareSnapshots({ before: scoped(a), after: scoped(b) }).scopeNote;
  const S1 = { id: SUB, name: 'One' };
  const S2 = { id: '55555555-5555-5555-5555-555555555555', name: 'Two' };
  assert.equal(note({ subscriptions: [S1] }, { subscriptions: [S1] }), null);
  assert.equal(note({ subscriptionId: SUB.toUpperCase(), subscriptionName: 'One' }, { subscriptions: [S1] }), null, 'the same subscription, written two ways');
  assert.match(note({ subscriptions: [S1, S2] }, { subscriptions: [S1] }), /do not cover the same scope: different subscriptions \(2 earlier, 1 later; 1 only in the earlier one\)\. "Removed" may only mean "not in scope this time"/);
  assert.match(note({ subscriptions: [S1] }, { subscriptions: [S1], resourceGroup: 'rg-diff' }), /a different resource group filter \(none earlier, rg-diff later\)/);
  assert.match(note({ subscriptions: [S1], tags: { env: 'prod' } }, { subscriptions: [S1], tags: { env: 'dev' } }), /a different tag filter \(env=prod earlier, env=dev later\)/);
  assert.match(note({ subscriptions: [S1], managementGroup: '/providers/Microsoft.Management/managementGroups/a' }, { subscriptions: [S1] }), /a different starting management group/);
  assert.match(compareSnapshots({ before: make(one), after: scoped({ subscriptions: [S1] }) }).scopeNote, /Only one of the two inventories records what it covered/);
  assert.equal(compareSnapshots({ before: make(one), after: make(one) }).scopeNote, null);
});

test('permissions, containers and missing inventories', () => {
  const ra = (n, role, principalId = 'p-1') => ({ id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/${n}`, scope: `/subscriptions/${SUB}`, principalId, principalType: 'Group', roleName: role });
  const one = [res(NSG, 'nsg-a', { properties: {} })];
  const rgs = (...names) => ({ resourceGroups: [RG, ...names].map((name) => ({ id: `/subscriptions/${SUB}/resourceGroups/${name}`, name, subscriptionId: SUB })) });
  const before = make(one, { containers: rgs('rg-old'), governance: { roleAssignments: [ra(1, 'Reader'), ra(2, 'Contributor')] } });
  // The same Reader assignment re-created under a new assignment ID is not a change.
  const after = make(one, { containers: rgs('rg-new'), governance: { roleAssignments: [ra(9, 'reader', 'P-1'), ra(3, 'Owner')] } });
  const d = compareSnapshots({ before, after });
  assert.deepEqual(d.permissions.added.map((p) => p.role), ['Owner']);
  assert.deepEqual(d.permissions.removed.map((p) => p.role), ['Contributor']);
  assert.deepEqual(d.containers.added.map((c) => c.name), ['rg-new']);
  assert.deepEqual(d.containers.removed.map((c) => c.name), ['rg-old']);
  assert.deepEqual(d.findings.added.map((f) => f.check).sort(), ['broad-role-assignment', 'empty-resource-group']);
  assert.deepEqual(d.findings.resolved.map((f) => f.check).sort(), ['broad-role-assignment', 'empty-resource-group']);
  assert.equal(d.summary.identical, false);

  // Without the raw inventories resources are still matched, and the gap is stated.
  const bare = compareSnapshots({ before: { graph: before.graph }, after: { graph: after.graph } });
  assert.deepEqual(bare.resources.modified, []);
  assert.match(bare.notes[0], /raw inventory was not supplied/);
  assert.deepEqual(bare.permissions.added.map((p) => p.role), ['Owner']);
  assert.throws(() => compareSnapshots({ before: {}, after }), TypeError);
});

test('formatValue gives one readable line', () => {
  assert.equal(formatValue('x'), 'x');
  assert.equal(formatValue(false), 'false');
  assert.equal(formatValue(null), '(null)');
  assert.equal(formatValue(undefined), '');
  assert.equal(formatValue(['a', 'b']), 'a, b');
  assert.equal(formatValue({ a: 1, b: { c: [1, 2] } }), 'a: 1; b.c: 1, 2');
});
