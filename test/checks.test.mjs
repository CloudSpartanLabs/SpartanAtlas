// SpartanAtlas's own configuration checks (src/providers/azure/checks.mjs).
// Every name, ID and address here is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGraph, FINDING_KINDS, SEVERITIES } from '../src/graph/graph.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { azureChecks, parsePortRanges, classifyOpenPorts, CHECKS, PROPERTY_CHECKS, PRIVILEGED_ROLES, BROAD_SCOPE_KINDS } from '../src/providers/azure/checks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sample = (name) => readFileSync(join(ROOT, 'examples', name, 'inventory.json'), 'utf8');
const own = (graph) => graph.findings.filter((f) => f.source === 'spartanatlas');

const SUB = '33333333-3333-3333-3333-333333333333';
const RG = 'rg-checks';
const rid = (type, name, rg = RG) => `/subscriptions/${SUB}/resourceGroups/${rg}/providers/${type}/${name}`;
const res = (type, name, extra = {}) => ({ id: rid(type, name), name, type: type.toLowerCase(), location: 'westus3', resourceGroup: RG, subscriptionId: SUB, ...extra });
const build = (resources, extra = {}) => {
  const text = JSON.stringify({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', resources, ...extra }, null, 2);
  return { text, inventory: JSON.parse(text), graph: normalizeAzureInventory(text, { sourcePath: 'fixture.json' }) };
};
const nsgRule = (name, p) => ({ name, properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority: 100, sourceAddressPrefix: '*', destinationAddressPrefix: '*', ...p } });
const NSG = 'Microsoft.Network/networkSecurityGroups';
const VNET = 'Microsoft.Network/virtualNetworks';
// A virtual network whose one subnet uses the given network security group.
const vnetUsing = (nsgName) => res(VNET, 'vnet-checks', {
  properties: { subnets: [{ id: `${rid(VNET, 'vnet-checks')}/subnets/snet-a`, name: 'snet-a', properties: { addressPrefix: '10.9.0.0/24', networkSecurityGroup: { id: rid(NSG, nsgName) } } }] },
});
const pick = (graph, check) => own(graph).filter((f) => f.check === check);

// Follow an evidence pointer into the parsed inventory.
const resolve = (inventory, pointer) => pointer.split('/').slice(1).reduce((cur, t) => cur?.[t.replace(/~1/g, '/').replace(/~0/g, '~')], inventory);

test('port text is parsed into ranges', () => {
  assert.deepEqual(parsePortRanges(['443']), [[443, 443]]);
  assert.deepEqual(parsePortRanges(['3000-4000', '22']), [[3000, 4000], [22, 22]]);
  assert.deepEqual(parsePortRanges(['*']), [[0, 65535]]);
  assert.deepEqual(parsePortRanges(['80,443']), [[80, 80], [443, 443]]);
  assert.deepEqual(parsePortRanges(['4000-3000']), [[3000, 4000]]);
  assert.deepEqual(parsePortRanges([undefined, null, '', 'http', '99999']), []);
});

test('open ports are classified by what they expose', () => {
  assert.equal(classifyOpenPorts([[0, 65535]]).severity, 'high');
  assert.equal(classifyOpenPorts([[3389, 3389]]).group, 'management');
  assert.equal(classifyOpenPorts([[20, 30]]).severity, 'high', 'a range that covers 22 exposes SSH');
  assert.match(classifyOpenPorts([[20, 30]]).what, /SSH \(22\)/);
  assert.equal(classifyOpenPorts([[1433, 1433]]).group, 'database');
  assert.equal(classifyOpenPorts([[5432, 5432], [6379, 6379]]).severity, 'high');
  assert.deepEqual([classifyOpenPorts([[80, 80], [443, 443]]).severity, classifyOpenPorts([[443, 443]]).group], ['info', 'web']);
  assert.match(classifyOpenPorts([[3000, 4000]]).what, /Remote Desktop \(3389\)/, '3000-4000 covers 3389');
  assert.equal(classifyOpenPorts([[8000, 8100]]).severity, 'low');
  assert.equal(classifyOpenPorts([[8080, 8080]]).severity, 'low');
  assert.equal(classifyOpenPorts([[80, 80], [8080, 8080]]).severity, 'low', 'not only web ports');
});

test('the governance sample gets exactly the expected potential findings', () => {
  const graph = normalizeAzureInventory(sample('azure-governance'), { sourcePath: 'examples/azure-governance/inventory.json' });
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const got = own(graph).map((f) => `${f.check} | ${f.node ? byId.get(f.node).name : f.target.split('/').pop()} | ${f.kind} | ${f.severity}`).sort();
  assert.deepEqual(got, [
    'broad-role-assignment | 11111111-1111-1111-1111-111111111111 | permission | medium',
    'empty-resource-group | rg-prod-sandbox | unused | info',
    'nsg-open-inbound | nsg-web | exposure | high',
    'nsg-open-inbound | nsg-web | exposure | info',
    'sql-public-network-access | sql-prod-atlas | exposure | medium',
    'storage-anonymous-blob-access | stprodatlasdata | exposure | medium',
    'storage-public-network-access | stprodatlasdata | exposure | medium',
    'unattached-disk | disk-old-data | unused | low',
    'unattached-network-interface | nic-orphan | unused | info',
    'unattached-network-security-group | nsg-unused | unused | info',
    'unattached-public-ip | pip-unused | unused | low',
    'vm-public-ip | vm-web-01 | exposure | medium',
  ]);
  const rdp = own(graph).find((f) => f.id.endsWith(':allow-rdp-temp'));
  assert.equal(rdp.title, 'Remote Desktop (3389) may be reachable from the internet');
  assert.match(rdp.detail, /"allow-rdp-temp" \(priority 110\) allows Tcp from \* to port 3389/);
  assert.match(rdp.detail, /filters 1 subnet in this inventory/);
  assert.deepEqual(rdp.evidence.map((e) => e.field), [
    'properties.securityRules[1].properties.sourceAddressPrefix',
    'properties.securityRules[1].properties.destinationPortRange',
    'properties.securityRules[1].properties.access',
  ]);
  const owner = own(graph).find((f) => f.check === 'broad-role-assignment');
  assert.equal(owner.node, null);
  assert.equal(owner.target, '/subscriptions/11111111-1111-1111-1111-111111111111');
  assert.equal(owner.title, 'Owner assigned at subscription scope');
  assert.match(owner.detail, /^A user holds Owner on a whole subscription \(Atlas Outfitters Production\)/);
  const empty = own(graph).find((f) => f.check === 'empty-resource-group');
  assert.equal(empty.node, null);
  assert.equal(empty.target, '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prod-sandbox');
  // The baseline has no RDP rule, no anonymous blob access and no Owner assignment.
  const baseline = normalizeAzureInventory(readFileSync(join(ROOT, 'examples', 'azure-governance', 'baseline.json'), 'utf8'));
  assert.equal(own(baseline).length, 9);
  assert.equal(own(baseline).some((f) => f.severity === 'high'), false);
});

test('every finding is a potential one, is worded that way and points at a real field', () => {
  for (const name of ['azure-governance', 'azure-enterprise', 'azure-subscription', 'azure-vm-subnet']) {
    const text = sample(name);
    const inventory = JSON.parse(text);
    const graph = normalizeAzureInventory(text, { sourcePath: `examples/${name}/inventory.json` });
    assert.deepEqual(validateGraph(graph), [], name);
    const lines = text.split('\n');
    for (const f of own(graph)) {
      assert.equal(f.certainty, 'potential', f.id);
      assert.ok(['exposure', 'unused', 'permission'].includes(f.kind) && FINDING_KINDS.includes(f.kind), f.id);
      assert.ok(SEVERITIES.includes(f.severity), f.id);
      assert.ok(CHECKS.some((c) => c.check === f.check && c.kind === f.kind), `${f.check} is documented in CHECKS`);
      assert.ok(f.id.startsWith(`spartanatlas:${f.check}:`), f.id);
      assert.ok(f.title && f.detail && f.category && f.target, f.id);
      assert.match(`${f.title} ${f.detail}`, /\bmay\b|\blooks\b|appear|would/i, `${f.id} must not be stated as fact`);
      assert.ok(f.evidence.length >= 1, f.id);
      for (const e of f.evidence) {
        assert.ok(Number.isInteger(e.line) && e.line > 0, `${f.id} evidence has a line`);
        assert.notEqual(resolve(inventory, e.pointer), undefined, `${f.id}: ${e.pointer} exists in the inventory`);
        const key = e.pointer.split('/').pop();
        if (!/^\d+$/.test(key)) assert.ok(lines[e.line - 1].includes(`"${key}"`), `${f.id}: line ${e.line} holds "${key}"`);
      }
    }
    const ids = own(graph).map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, `${name}: finding IDs are unique`);
    assert.deepEqual(own(normalizeAzureInventory(text)).map((f) => f.id), ids, `${name}: finding IDs are stable`);
  }
});

test('network security group rules: what is open, to whom, and whether the group is attached', () => {
  const rules = [
    nsgRule('ssh-in-range', { destinationPortRange: '20-25' }),
    nsgRule('everything', { destinationPortRange: '*', protocol: '*', sourceAddressPrefix: 'Internet' }),
    nsgRule('web', { destinationPortRanges: ['80', '443'] }),
    nsgRule('app-range', { destinationPortRange: '8000-8100', sourceAddressPrefix: '0.0.0.0/0' }),
    nsgRule('sql-from-list', { destinationPortRange: '1433', sourceAddressPrefix: undefined, sourceAddressPrefixes: ['10.0.0.0/8', '0.0.0.0/0'] }),
    nsgRule('private-source', { destinationPortRange: '3389', sourceAddressPrefix: '10.0.0.0/8' }),
    nsgRule('service-tag', { destinationPortRange: '3389', sourceAddressPrefix: 'VirtualNetwork' }),
    nsgRule('denied', { destinationPortRange: '3389', access: 'Deny' }),
    nsgRule('outbound', { destinationPortRange: '3389', direction: 'Outbound' }),
    nsgRule('ping', { destinationPortRange: '*', protocol: 'Icmp' }),
    nsgRule('no-port', { destinationPortRange: undefined }),
  ];
  const { graph } = build([
    res(NSG, 'nsg-attached', { properties: { securityRules: rules } }),
    res(NSG, 'nsg-loose', { properties: { securityRules: [nsgRule('rdp', { destinationPortRange: '3389' })] } }),
    res(NSG, 'nsg-self-listed', { properties: { subnets: [{ id: '/subscriptions/x/unknown' }], securityRules: [nsgRule('winrm', { destinationPortRange: '5985-5986' })] } }),
    vnetUsing('nsg-attached'),
  ]);
  const found = pick(graph, 'nsg-open-inbound');
  const row = (suffix) => found.find((f) => f.id.endsWith(`:${suffix}`));
  assert.deepEqual(found.map((f) => `${f.id.split(':').pop()}=${f.severity}`).sort(), [
    'app-range=low', 'everything=high', 'rdp=info', 'sql-from-list=high', 'ssh-in-range=high', 'web=info', 'winrm=high',
  ]);
  assert.equal(row('everything').title, 'All ports may be reachable from the internet');
  assert.match(row('everything').detail, /allows any protocol from Internet to port \*/);
  assert.equal(row('web').title, 'Web traffic (80, 443) may be reachable from the internet');
  assert.match(row('web').detail, /often open to the internet by design/);
  assert.equal(row('app-range').title, 'Port 8000-8100 may be reachable from the internet');
  assert.equal(row('sql-from-list').title, 'SQL Server (1433) may be reachable from the internet');
  assert.equal(row('sql-from-list').evidence[0].field, 'properties.securityRules[4].properties.sourceAddressPrefixes');
  assert.equal(row('web').evidence[1].field, 'properties.securityRules[2].properties.destinationPortRanges');
  // An unattached group's rule exposes nothing: lower severity, and it says so.
  assert.match(row('rdp').title, /looks unattached/);
  assert.match(row('rdp').detail, /exposes nothing that the inventory shows/);
  assert.match(row('winrm').detail, /record lists a subnet or network interface/);
  assert.deepEqual(pick(graph, 'unattached-network-security-group').map((f) => graph.nodes.find((n) => n.id === f.node).name), ['nsg-loose']);
});

test('property checks fire on the setting and stay quiet when it is absent', () => {
  const ST = 'Microsoft.Storage/storageAccounts';
  const KV = 'Microsoft.KeyVault/vaults';
  const { graph } = build([
    res(ST, 'stquiet', { properties: {} }),
    res(ST, 'stsafe', { properties: { allowBlobPublicAccess: false, publicNetworkAccess: 'Enabled', networkAcls: { defaultAction: 'Deny' }, supportsHttpsTrafficOnly: true, minimumTlsVersion: 'TLS1_2' } }),
    res(ST, 'stloud', { properties: { allowBlobPublicAccess: true, publicNetworkAccess: 'Enabled', networkAcls: { defaultAction: 'Allow' }, supportsHttpsTrafficOnly: false, minimumTlsVersion: 'TLS1_0' } }),
    res(ST, 'stnoacl', { properties: { publicNetworkAccess: 'Enabled' } }),
    res(KV, 'kv-open', { properties: { publicNetworkAccess: 'Enabled', networkAcls: { defaultAction: 'Allow' } } }),
    res(KV, 'kv-closed', { properties: { publicNetworkAccess: 'Disabled', enablePurgeProtection: true } }),
    res(KV, 'kv-bare', {}),
    res('Microsoft.Sql/servers', 'sql-a', { properties: { publicNetworkAccess: 'Enabled', minimalTlsVersion: '1.0' } }),
    res('Microsoft.Sql/servers', 'sql-b', { properties: { publicNetworkAccess: 'Disabled', minimalTlsVersion: '1.2' } }),
    res('Microsoft.Sql/servers/firewallRules', 'sql-a/any', { id: `${rid('Microsoft.Sql/servers', 'sql-a')}/firewallRules/any`, properties: { startIpAddress: '0.0.0.0', endIpAddress: '255.255.255.255' } }),
    res('Microsoft.Sql/servers/firewallRules', 'sql-a/azure', { id: `${rid('Microsoft.Sql/servers', 'sql-a')}/firewallRules/azure`, properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' } }),
    res('Microsoft.Sql/servers/firewallRules', 'sql-a/office', { id: `${rid('Microsoft.Sql/servers', 'sql-a')}/firewallRules/office`, properties: { startIpAddress: '198.51.100.7', endIpAddress: '198.51.100.7' } }),
    res('Microsoft.DocumentDB/databaseAccounts', 'cosmos-a', { properties: { publicNetworkAccess: 'Enabled' } }),
    res('Microsoft.DocumentDB/databaseAccounts', 'cosmos-b', { properties: { publicNetworkAccess: 'Disabled' } }),
    res('Microsoft.DBforPostgreSQL/flexibleServers', 'psql-a', { properties: { network: { publicNetworkAccess: 'Enabled' } } }),
    res('Microsoft.ContainerRegistry/registries', 'acra', { properties: { adminUserEnabled: true, publicNetworkAccess: 'Enabled' } }),
    res('Microsoft.Cache/redis', 'redis-a', { properties: { enableNonSslPort: true } }),
    res('Microsoft.Web/sites', 'app-a', { properties: { httpsOnly: false, siteConfig: { minTlsVersion: '1.1', ftpsState: 'AllAllowed' } } }),
    res('Microsoft.Web/sites', 'app-b', { properties: { httpsOnly: true, siteConfig: null } }),
    res('Microsoft.Compute/virtualMachines', 'vm-pw', { properties: { osProfile: { linuxConfiguration: { disablePasswordAuthentication: false } } } }),
    res('Microsoft.Compute/virtualMachines', 'vm-key', { properties: { osProfile: { linuxConfiguration: { disablePasswordAuthentication: true } } } }),
    res('Microsoft.Compute/virtualMachines', 'vm-win', { properties: { osProfile: { windowsConfiguration: {} } } }),
  ]);
  const name = (f) => graph.nodes.find((n) => n.id === f.node).name;
  const got = own(graph).filter((f) => f.kind === 'exposure').map((f) => `${name(f)} ${f.check} ${f.severity}`).sort();
  assert.deepEqual(got, [
    'acra container-registry-admin-user low',
    'acra public-network-access low',
    'any database-firewall-rule high',
    'app-a web-app-http-allowed medium',
    'app-a web-app-old-tls low',
    'app-a web-app-plain-ftp low',
    'azure database-firewall-rule info',
    'cosmos-a public-network-access low',
    'kv-open key-vault-public-network-access medium',
    'kv-open key-vault-purge-protection low',
    'psql-a public-network-access low',
    'redis-a redis-non-ssl-port medium',
    'sql-a sql-old-tls low',
    'sql-a sql-public-network-access medium',
    'stloud storage-anonymous-blob-access medium',
    'stloud storage-http-allowed medium',
    'stloud storage-old-tls low',
    'stloud storage-public-network-access medium',
    'vm-pw vm-password-sign-in low',
  ]);
  // A check about an absence points at the record's id.
  const purge = pick(graph, 'key-vault-purge-protection')[0];
  assert.deepEqual(purge.evidence.map((e) => e.field), ['id']);
  assert.match(purge.title, /does not appear to have/);
  assert.equal(pick(graph, 'public-network-access').find((f) => name(f) === 'psql-a').evidence[0].field, 'properties.network.publicNetworkAccess');
  // CR-27: the graph schema says an evidence value is a string, so the boolean that was read is written as text.
  assert.equal(pick(graph, 'storage-anonymous-blob-access')[0].evidence[0].value, 'true');
  // Each rule names its types, a category and a severity.
  for (const c of PROPERTY_CHECKS) assert.ok(c.types.length && c.category && c.severity && typeof c.test === 'function', c.check);
});

test('resources that look unattached, and the ones that only seem so', () => {
  const VM = 'Microsoft.Compute/virtualMachines';
  const NIC = 'Microsoft.Network/networkInterfaces';
  const DISK = 'Microsoft.Compute/disks';
  const PIP = 'Microsoft.Network/publicIPAddresses';
  const LB = 'Microsoft.Network/loadBalancers';
  const subnet = `${rid(VNET, 'vnet-checks')}/subnets/snet-a`;
  const { graph } = build([
    vnetUsing('nsg-used'),
    res(NSG, 'nsg-used', { properties: { securityRules: [] } }),
    res(VM, 'vm-a', { properties: { networkProfile: { networkInterfaces: [{ id: rid(NIC, 'nic-a') }] }, storageProfile: { osDisk: { managedDisk: { id: rid(DISK, 'disk-used-no-backref') } } } } }),
    res(NIC, 'nic-a', { properties: { ipConfigurations: [{ name: 'c', properties: { subnet: { id: subnet }, publicIPAddress: { id: rid(PIP, 'pip-on-nic') }, loadBalancerBackendAddressPools: [{ id: `${rid(LB, 'lb-used')}/backendAddressPools/pool` }] } }] } }),
    res(NIC, 'nic-pe', { properties: { privateEndpoint: { id: rid('Microsoft.Network/privateEndpoints', 'pe-a') }, ipConfigurations: [] } }),
    res(NIC, 'nic-loose', { properties: { ipConfigurations: [{ name: 'c', properties: { subnet: { id: subnet } } }] } }),
    res(NIC, 'nic-no-properties', {}),
    res(DISK, 'disk-used-no-backref', { properties: { diskSizeGB: 64 } }),
    res(DISK, 'disk-managed', { managedBy: rid(VM, 'vm-elsewhere'), properties: { diskState: 'Attached' } }),
    res(DISK, 'disk-reserved', { properties: { diskState: 'Reserved' } }),
    res(DISK, 'disk-loose', { sku: { name: 'Premium_LRS' }, properties: { diskState: 'Unattached', diskSizeGB: 256, timeCreated: '2025-01-15T08:00:00Z' } }),
    res(DISK, 'disk-no-state', { properties: { diskSizeGB: 32 } }),
    res(PIP, 'pip-on-nic', { properties: { ipAddress: '203.0.113.5' } }),
    res(PIP, 'pip-backref', { properties: { ipConfiguration: { id: `${rid('Microsoft.Network/bastionHosts', 'bas-a')}/bastionHostIpConfigurations/c` } } }),
    res(PIP, 'pip-nat', { properties: { natGateway: { id: rid('Microsoft.Network/natGateways', 'ng-a') } } }),
    res(PIP, 'pip-loose', { properties: { ipAddress: '203.0.113.6' } }),
    res('Microsoft.Network/routeTables', 'rt-loose', { properties: { routes: [] } }),
    res('Microsoft.Network/routeTables', 'rt-self-listed', { properties: { subnets: [{ id: subnet }] } }),
    res(LB, 'lb-used', { properties: { backendAddressPools: [{ name: 'pool' }] } }),
    res(LB, 'lb-members-listed', { properties: { backendAddressPools: [{ name: 'pool', properties: { backendIPConfigurations: [{ id: 'x' }] } }] } }),
    res(LB, 'lb-loose', { properties: { backendAddressPools: [{ name: 'pool', properties: { backendIPConfigurations: [] } }] } }),
    res(LB, 'lb-unknown', { properties: {} }),
    res('Microsoft.Web/serverfarms', 'plan-loose', { properties: { numberOfSites: 0 } }),
    res('Microsoft.Web/serverfarms', 'plan-unknown', { properties: {} }),
    res('Microsoft.Web/serverfarms', 'plan-used', { properties: { numberOfSites: 0 } }),
    res('Microsoft.Web/sites', 'app-a', { properties: { httpsOnly: true, serverFarmId: rid('Microsoft.Web/serverfarms', 'plan-used') } }),
  ]);
  const name = (f) => graph.nodes.find((n) => n.id === f.node).name;
  assert.deepEqual(own(graph).filter((f) => f.kind === 'unused').map((f) => `${f.check} ${name(f)} ${f.severity}`).sort(), [
    'empty-app-service-plan plan-loose low',
    'empty-load-balancer lb-loose low',
    // Added with the empty-network-security-group check: nsg-used is attached and has securityRules: [].
    'empty-network-security-group nsg-used info',
    'unattached-disk disk-loose low',
    'unattached-disk disk-no-state low',
    'unattached-network-interface nic-loose info',
    'unattached-public-ip pip-loose low',
    'unattached-route-table rt-loose info',
  ]);
  const disk = pick(graph, 'unattached-disk').find((f) => name(f) === 'disk-loose');
  assert.equal(disk.title, 'Managed disk looks unattached');
  assert.match(disk.detail, /256 GB, Premium_LRS, created 2025-01-15/);
  assert.deepEqual(disk.evidence.map((e) => [e.field, e.value]), [['properties.diskState', 'Unattached']]);
  assert.deepEqual(pick(graph, 'unattached-disk').find((f) => name(f) === 'disk-no-state').evidence.map((e) => e.field), ['id']);
  // The VM's public address is reported on the VM, with the NIC field as evidence.
  const pip = pick(graph, 'vm-public-ip');
  assert.deepEqual(pip.map(name), ['vm-a']);
  assert.equal(pip[0].evidence[0].field, 'properties.ipConfigurations[0].properties.publicIPAddress.id');
  assert.equal(pip[0].evidence[0].record, graph.nodes.find((n) => n.name === 'nic-a').id);
});

test('empty resource groups need container evidence', () => {
  const { graph } = build([res(NSG, 'nsg-a', { properties: { subnets: [{ id: 'x' }] } })], {
    containers: { resourceGroups: [
      { id: `/subscriptions/${SUB}/resourceGroups/${RG}`, name: RG, subscriptionId: SUB },
      { id: `/subscriptions/${SUB}/resourceGroups/rg-empty`, name: 'rg-empty', subscriptionId: SUB },
    ] },
  });
  const found = pick(graph, 'empty-resource-group');
  assert.equal(found.length, 1);
  assert.equal(found[0].target, `/subscriptions/${SUB}/resourceGroups/rg-empty`);
  assert.equal(found[0].evidence[0].pointer, '/containers/resourceGroups/1/id');
  assert.match(found[0].detail, /may also be of a kind, or outside the scope/);
  // No evidence, no finding.
  const none = azureChecks({ groups: [{ id: 'azure:/subscriptions/x/resourcegroups/y', name: 'y', account: 'x', members: [], evidence: [] }], ev: () => ({}) });
  assert.deepEqual(none, []);
});

test('privileged roles at a broad scope are flagged; narrow or read-only ones are not', () => {
  const MG = '/providers/Microsoft.Management/managementGroups/mg-checks';
  const ID = 'Microsoft.ManagedIdentity/userAssignedIdentities';
  const ra = (n, scope, principalId, principalType, roleName) => ({ id: `${scope}/providers/Microsoft.Authorization/roleAssignments/${n}`, scope, principalId, principalType, roleName });
  const { graph } = build([res(ID, 'id-deploy', { properties: { principalId: 'p-identity' } })], {
    containers: { managementGroups: [{ id: MG, name: 'mg-checks', displayName: 'Checks', parent: null }], subscriptions: [{ subscriptionId: SUB, name: 'Checks subscription', managementGroup: MG }] },
    governance: { roleAssignments: [
      ra(1, MG, 'p-group', 'Group', 'Contributor'),
      ra(2, `/subscriptions/${SUB}`, 'p-identity', 'ServicePrincipal', 'User Access Administrator'),
      ra(3, `/subscriptions/${SUB}`, 'p-user', 'User', 'Reader'),
      ra(4, `/subscriptions/${SUB}/resourceGroups/${RG}`, 'p-user', 'User', 'Owner'),
      ra(5, `/subscriptions/${SUB}`, 'p-app', 'ServicePrincipal', 'Role Based Access Control Administrator'),
      ra(6, `/subscriptions/${SUB}`, 'p-user', 'User', 'owner'),
    ] },
  });
  const found = pick(graph, 'broad-role-assignment');
  assert.deepEqual(found.map((f) => [f.title, f.severity, f.node, f.kind]), [
    ['Contributor assigned at management group scope', 'medium', null, 'permission'],
    ['User Access Administrator assigned at subscription scope', 'medium', null, 'permission'],
    ['Role Based Access Control Administrator assigned at subscription scope', 'medium', null, 'permission'],
    ['owner assigned at subscription scope', 'medium', null, 'permission'],
  ]);
  assert.equal(found[0].target, MG);
  assert.match(found[0].detail, /^A group holds Contributor on a management group \(Checks\), so it can change or delete every resource/);
  assert.match(found[1].detail, /^A managed identity \(Managed identity id-deploy\) holds/);
  assert.match(found[1].detail, /Anything that can run as this identity inherits that access/);
  assert.match(found[2].detail, /^An application or managed identity \(service principal\)/);
  assert.match(found[3].detail, /assigned to the user directly/);
  assert.deepEqual(found.map((f) => f.evidence[0].field), ['scope', 'scope', 'scope', 'scope']);
  assert.ok(PRIVILEGED_ROLES.includes('owner') && BROAD_SCOPE_KINDS.includes('account'));
});

test('checks are safe on odd input', () => {
  assert.deepEqual(azureChecks(), []);
  assert.deepEqual(azureChecks({ records: [{ nodeId: 'azure:x', data: {}, tokens: ['resources', 0], type: 'microsoft.compute/disks' }] }), [], 'no evidence builder, no findings');
  const { graph } = build([
    res(NSG, 'nsg-odd', { properties: { securityRules: [null, {}, { name: 'x' }, { name: 'dup', properties: { access: 'Allow', direction: 'Inbound', sourceAddressPrefix: '*', destinationPortRange: '22' } }, { name: 'dup', properties: { access: 'Allow', direction: 'Inbound', sourceAddressPrefix: '*', destinationPortRange: '22' } }] } }),
    res('Microsoft.Storage/storageAccounts', 'stodd', { properties: null }),
    res('Microsoft.Compute/disks', 'disk-odd', { properties: 'not an object' }),
  ]);
  const ids = own(graph).map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.filter((id) => id.includes(':dup')).length, 2);
});

// ---------------------------------------------------------------- checks added with the network topology work

const RT = 'Microsoft.Network/routeTables';
const vnetWith = (subnetProperties) => res(VNET, 'vnet-empty', { properties: { subnets: [{ id: `${rid(VNET, 'vnet-empty')}/subnets/snet-a`, name: 'snet-a', properties: { addressPrefix: '10.9.0.0/24', ...subnetProperties } }] } });

test('empty-network-security-group: an attached group with no rules of its own is reported; one with rules, one unattached and one whose rules were not read are not', () => {
  const positive = build([res(NSG, 'nsg-empty', { properties: { securityRules: [] } }), vnetWith({ networkSecurityGroup: { id: rid(NSG, 'nsg-empty') } })]);
  const found = pick(positive.graph, 'empty-network-security-group');
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].severity, found[0].kind, found[0].certainty], ['info', 'unused', 'potential']);
  assert.equal(positive.graph.nodes.find((n) => n.id === found[0].node).name, 'nsg-empty');
  assert.ok(found[0].evidence.every((e) => e.field && e.line > 0), 'the evidence names a field and a line');
  assert.deepEqual(validateGraph(positive.graph), []);

  const withRules = build([res(NSG, 'nsg-rules', { properties: { securityRules: [nsgRule('web', { destinationPortRange: '443', sourceAddressPrefix: '10.0.0.0/8' })] } }), vnetWith({ networkSecurityGroup: { id: rid(NSG, 'nsg-rules') } })]);
  assert.deepEqual(pick(withRules.graph, 'empty-network-security-group'), []);
  const unattached = build([res(NSG, 'nsg-alone', { properties: { securityRules: [] } })]);
  assert.deepEqual(pick(unattached.graph, 'empty-network-security-group'), [], 'an unattached group is the unattached check\'s business');
  const unread = build([res(NSG, 'nsg-unread', { properties: {} }), vnetWith({ networkSecurityGroup: { id: rid(NSG, 'nsg-unread') } })]);
  assert.deepEqual(pick(unread.graph, 'empty-network-security-group'), [], 'rules that were not read are not an empty list');
});

test('empty-route-table: an attached table with no routes is reported; one with a route, one unattached and one whose routes were not read are not', () => {
  const positive = build([res(RT, 'rt-empty', { properties: { routes: [] } }), vnetWith({ routeTable: { id: rid(RT, 'rt-empty') } })]);
  const found = pick(positive.graph, 'empty-route-table');
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].severity, found[0].kind, found[0].certainty], ['info', 'unused', 'potential']);
  assert.equal(positive.graph.nodes.find((n) => n.id === found[0].node).name, 'rt-empty');

  const withRoute = build([res(RT, 'rt-used', { properties: { routes: [{ name: 'r', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'Internet' } }] } }), vnetWith({ routeTable: { id: rid(RT, 'rt-used') } })]);
  assert.deepEqual(pick(withRoute.graph, 'empty-route-table'), []);
  assert.deepEqual(pick(build([res(RT, 'rt-alone', { properties: { routes: [] } })]).graph, 'empty-route-table'), []);
  assert.deepEqual(pick(build([res(RT, 'rt-unread', { properties: {} }), vnetWith({ routeTable: { id: rid(RT, 'rt-unread') } })]).graph, 'empty-route-table'), []);
});

test('deployment slots are checked like the app they belong to', () => {
  const slot = (name, properties) => ({ ...res('Microsoft.Web/sites', `app-a/slots/${name}`), name: `app-a/${name}`, type: 'microsoft.web/sites/slots', properties });
  const { graph } = build([
    slot('staging', { httpsOnly: false, siteConfig: { minTlsVersion: '1.0' } }),
    slot('good', { httpsOnly: true, siteConfig: { minTlsVersion: '1.2' } }),
  ]);
  const byNode = (check) => pick(graph, check).map((f) => graph.nodes.find((n) => n.id === f.node).name);
  assert.deepEqual(byNode('web-app-http-allowed'), ['staging']);
  assert.deepEqual(byNode('web-app-old-tls'), ['staging']);
});

test('a broad role assignment is worded as potentially excessive, never as a fault', () => {
  const { graph } = build([], { governance: { roleAssignments: [
    { id: 'ra-owner', scope: `/subscriptions/${SUB}`, principalId: 'aaaaaaaa-0000-0000-0000-000000000001', principalType: 'User', roleName: 'Owner' },
    { id: 'ra-reader', scope: `/subscriptions/${SUB}`, principalId: 'aaaaaaaa-0000-0000-0000-000000000002', principalType: 'User', roleName: 'Reader' },
  ] } });
  const found = pick(graph, 'broad-role-assignment');
  assert.equal(found.length, 1, 'Reader at the same scope is not reported');
  assert.equal(found[0].certainty, 'potential');
  assert.match(found[0].detail, /This is potentially excessive: it may be intended/);
  assert.doesNotMatch(found[0].detail, /\bviolat|\bnon-compliant|\bmust\b/i);
});
