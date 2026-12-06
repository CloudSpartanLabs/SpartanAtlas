#!/usr/bin/env node
// Writes the fictional "Atlas Outfitters" sample: two subscriptions under a small
// management group tree, with tags, role assignments, Advisor, Policy and Defender
// for Cloud records, a few deliberately exposed and unattached resources, actual
// cost for the month before each snapshot, and an earlier snapshot (baseline.json)
// to compare against.
//
//   node scripts/make-governance-sample.mjs
//
// Every name, ID and address is invented. Subscription and principal IDs are
// repeated digits; public addresses are from the documentation ranges.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'examples', 'azure-governance');

const PROD = '11111111-1111-1111-1111-111111111111';
const SHARED = '22222222-2222-2222-2222-222222222222';
const MG = (name) => `/providers/Microsoft.Management/managementGroups/${name}`;
const rgId = (sub, rg) => `/subscriptions/${sub}/resourceGroups/${rg}`;
const rid = (sub, rg, type, name) => `${rgId(sub, rg)}/providers/${type}/${name}`;

// Fictional directory object IDs.
const P = {
  idWeb: 'aaaaaaaa-0000-0000-0000-000000000001',      // user-assigned identity id-web
  vmApp: 'aaaaaaaa-0000-0000-0000-000000000002',      // vm-app-01 system-assigned identity
  opsGroup: 'bbbbbbbb-0000-0000-0000-000000000001',
  adminUser: 'cccccccc-0000-0000-0000-000000000001',
  pipeline: 'dddddddd-0000-0000-0000-000000000001',   // deployment service principal
};
const DETAIL_LISTS = ['policyAssignments', 'policyDefinitions', 'policyExemptions', 'secureScores', 'defenderPlans', 'roleDefinitions', 'locks'];
const ROLE = (sub, guid) => `/subscriptions/${sub}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
const ROLES = {
  Owner: '8e3af657-a8ff-443c-a75c-2fe8c4bcb635',
  Contributor: 'b24988ac-6180-42a0-ab88-20f7382dd24c',
  Reader: 'acdd72a7-3385-48ef-bd42-f606fba81ae7',
  'Key Vault Secrets User': '4633458b-17de-408a-b874-0445c86b69e6',
  'Storage Blob Data Reader': '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1',
};

// Fictional cost per resource and service: [resource name, service, November, October].
// null: no charge that month (the resource did not exist yet, or no longer existed).
const COST_ROWS = [
  ['vm-web-01', 'Virtual Machines', 138.24, 71.42],          // resized from D2s_v5 to D4s_v5 after October
  ['vm-web-01', 'Bandwidth', 6.18, 5.02],
  ['vm-web-02', 'Virtual Machines', 69.12, 71.42],
  ['vm-app-01', 'Virtual Machines', 92.16, null],            // added in November
  ['vm-legacy-01', 'Virtual Machines', 27.95, 61.9],         // removed in November
  ['disk-vm-web-01-os', 'Storage', 19.71, 19.71],
  ['disk-vm-web-02-os', 'Storage', 19.71, 19.71],
  ['disk-vm-app-01-os', 'Storage', 13.14, null],
  ['disk-vm-legacy-01-os', 'Storage', 8.54, 19.71],
  ['disk-old-data', 'Storage', 38.02, 38.02],                // unattached, still billed
  ['pip-unused', 'Virtual Network', 3.6, 3.72],              // unattached, still billed
  ['pip-lb-web', 'Virtual Network', 3.6, 3.72],
  ['pip-vm-web-01', 'Virtual Network', 3.6, 3.72],
  ['pip-afw-hub', 'Virtual Network', 3.6, 3.72],
  ['pip-vpn-hub', 'Virtual Network', 3.6, 3.72],
  ['lb-web', 'Load Balancer', 18.25, 18.86],
  ['stprodatlasdata', 'Storage', 86.4, 79.1],
  ['stprodatlasdata', 'Bandwidth', 4.12, 3.3],
  ['kv-prod-atlas', 'Key Vault', 0.93, 0.88],
  ['sql-prod-atlas/orders', 'SQL Database', 371.2, 383.57],
  ['pe-stprodatlasdata', 'Azure Private Link', 7.2, 7.44],
  ['pe-kv-prod-atlas', 'Azure Private Link', 7.2, 7.44],
  ['vnet-prod', 'Virtual Network', 6.35, 5.9],               // peering traffic
  ['vnet-hub', 'Virtual Network', 6.35, 5.9],
  ['law-atlas', 'Log Analytics', 212.75, 187.3],
  ['afw-hub', 'Azure Firewall', 914.2, 942.8],
  ['vgw-hub', 'VPN Gateway', 136.8, 141.36],
  ['privatelink.blob.core.windows.net', 'Azure DNS', 0.5, 0.5],
];
// Fictional totals of earlier months per subscription. October equals the baseline's own period.
const HISTORY = {
  [PROD]: { '2026-05': 742.1, '2026-06': 768.35, '2026-07': 801.9, '2026-08': 826.44, '2026-09': 818.02, '2026-10': 835.96 },
  [SHARED]: { '2026-05': 1248.6, '2026-06': 1236.9, '2026-07': 1281.75, '2026-08': 1290.3, '2026-09': 1254.18, '2026-10': 1285.3 },
};
// Billed in November, but removed before the inventory was retrieved.
const GONE = {
  'vm-legacy-01': rid(PROD, 'rg-prod-app', 'Microsoft.Compute/virtualMachines', 'vm-legacy-01'),
  'disk-vm-legacy-01-os': rid(PROD, 'rg-prod-app', 'Microsoft.Compute/disks', 'disk-vm-legacy-01-os'),
};

function build({ baseline }) {
  const resources = [];
  const add = (sub, rg, type, name, location, extra = {}) => {
    const r = {
      id: rid(sub, rg, type, name),
      name,
      type: type.toLowerCase(),
      location,
      resourceGroup: rg,
      subscriptionId: sub,
      tags: { env: sub === PROD ? 'prod' : 'shared', owner: extra.owner ?? 'platform-team', costCenter: sub === PROD ? 'CC-2001' : 'CC-1000' },
      ...extra,
    };
    delete r.owner;
    resources.push(r);
    return r.id;
  };
  const sub = (vnetId, name) => `${vnetId}/subnets/${name}`;
  const loc = 'westus3';

  // ---- Shared services subscription: hub network -------------------------------
  const hubRg = 'rg-hub-network';
  const hub = rid(SHARED, hubRg, 'Microsoft.Network/virtualNetworks', 'vnet-hub');
  const prodVnet = rid(PROD, 'rg-prod-network', 'Microsoft.Network/virtualNetworks', 'vnet-prod');
  const law = add(SHARED, 'rg-hub-monitor', 'Microsoft.OperationalInsights/workspaces', 'law-atlas', loc, {
    properties: { sku: { name: 'PerGB2018' }, retentionInDays: 90, publicNetworkAccessForIngestion: 'Enabled' },
  });
  const pipAfw = add(SHARED, hubRg, 'Microsoft.Network/publicIPAddresses', 'pip-afw-hub', loc, {
    sku: { name: 'Standard' }, properties: { ipAddress: '203.0.113.10', publicIPAllocationMethod: 'Static' },
  });
  const pipVpn = add(SHARED, hubRg, 'Microsoft.Network/publicIPAddresses', 'pip-vpn-hub', loc, {
    sku: { name: 'Standard' }, properties: { ipAddress: '203.0.113.11', publicIPAllocationMethod: 'Static' },
  });
  const afwPolicy = add(SHARED, hubRg, 'Microsoft.Network/firewallPolicies', 'afwp-hub', loc, {
    properties: { threatIntelMode: 'Alert', sku: { tier: 'Standard' } },
  });
  add(SHARED, hubRg, 'Microsoft.Network/virtualNetworks', 'vnet-hub', loc, {
    properties: {
      addressSpace: { addressPrefixes: ['10.0.0.0/16'] },
      subnets: [
        { id: sub(hub, 'GatewaySubnet'), name: 'GatewaySubnet', properties: { addressPrefix: '10.0.0.0/27' } },
        { id: sub(hub, 'AzureFirewallSubnet'), name: 'AzureFirewallSubnet', properties: { addressPrefix: '10.0.1.0/26' } },
        { id: sub(hub, 'snet-shared'), name: 'snet-shared', properties: { addressPrefix: '10.0.2.0/24' } },
      ],
      virtualNetworkPeerings: [
        { name: 'hub-to-prod', properties: { peeringState: 'Connected', allowForwardedTraffic: true, allowGatewayTransit: true, remoteVirtualNetwork: { id: prodVnet } } },
      ],
    },
  });
  add(SHARED, hubRg, 'Microsoft.Network/azureFirewalls', 'afw-hub', loc, {
    properties: {
      sku: { name: 'AZFW_VNet', tier: 'Standard' },
      firewallPolicy: { id: afwPolicy },
      ipConfigurations: [{ name: 'ipconfig', properties: { privateIPAddress: '10.0.1.4', subnet: { id: sub(hub, 'AzureFirewallSubnet') }, publicIPAddress: { id: pipAfw } } }],
    },
  });
  const vpn = add(SHARED, hubRg, 'Microsoft.Network/virtualNetworkGateways', 'vgw-hub', loc, {
    properties: {
      gatewayType: 'Vpn', vpnType: 'RouteBased', sku: { name: 'VpnGw2AZ' },
      ipConfigurations: [{ name: 'default', properties: { subnet: { id: sub(hub, 'GatewaySubnet') }, publicIPAddress: { id: pipVpn } } }],
    },
  });
  const lgw = add(SHARED, hubRg, 'Microsoft.Network/localNetworkGateways', 'lgw-headquarters', loc, {
    properties: { gatewayIpAddress: '198.51.100.20', localNetworkAddressSpace: { addressPrefixes: ['192.168.0.0/16'] } },
  });
  add(SHARED, hubRg, 'Microsoft.Network/connections', 'cn-headquarters', loc, {
    properties: { connectionType: 'IPsec', connectionStatus: 'Connected', virtualNetworkGateway1: { id: vpn }, localNetworkGateway2: { id: lgw } },
  });
  const zone = add(SHARED, hubRg, 'Microsoft.Network/privateDnsZones', 'privatelink.blob.core.windows.net', 'global', {
    properties: { numberOfRecordSets: 2, numberOfVirtualNetworkLinks: 2 },
  });
  add(SHARED, hubRg, 'Microsoft.Network/privateDnsZones/virtualNetworkLinks', 'privatelink.blob.core.windows.net/link-hub', 'global', {
    id: `${zone}/virtualNetworkLinks/link-hub`, properties: { registrationEnabled: false, virtualNetwork: { id: hub } },
  });
  add(SHARED, hubRg, 'Microsoft.Network/privateDnsZones/virtualNetworkLinks', 'privatelink.blob.core.windows.net/link-prod', 'global', {
    id: `${zone}/virtualNetworkLinks/link-prod`, properties: { registrationEnabled: false, virtualNetwork: { id: prodVnet } },
  });

  // ---- Production subscription: network ----------------------------------------
  const netRg = 'rg-prod-network';
  const nsgRule = (name, priority, port, source) => ({
    name, properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority, sourceAddressPrefix: source, sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: port },
  });
  const nsgWeb = add(PROD, netRg, 'Microsoft.Network/networkSecurityGroups', 'nsg-web', loc, {
    owner: 'web-team',
    properties: {
      securityRules: [
        nsgRule('allow-https', 100, '443', 'Internet'),
        // Added after the baseline: remote desktop open to any address.
        ...(baseline ? [] : [nsgRule('allow-rdp-temp', 110, '3389', '*')]),
      ],
    },
  });
  const nsgApp = add(PROD, netRg, 'Microsoft.Network/networkSecurityGroups', 'nsg-app', loc, {
    properties: { securityRules: [nsgRule('allow-web-to-app', 100, '8443', '10.1.1.0/24')] },
  });
  add(PROD, netRg, 'Microsoft.Network/networkSecurityGroups', 'nsg-unused', loc, {
    properties: { securityRules: [] },
  });
  const rt = add(PROD, netRg, 'Microsoft.Network/routeTables', 'rt-prod', loc, {
    properties: {
      disableBgpRoutePropagation: true,
      routes: [{ name: 'default-via-firewall', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.0.1.4' } }],
    },
  });
  add(PROD, netRg, 'Microsoft.Network/virtualNetworks', 'vnet-prod', loc, {
    properties: {
      addressSpace: { addressPrefixes: ['10.1.0.0/16'] },
      subnets: [
        { id: sub(prodVnet, 'snet-web'), name: 'snet-web', properties: { addressPrefix: '10.1.1.0/24', networkSecurityGroup: { id: nsgWeb }, routeTable: { id: rt } } },
        { id: sub(prodVnet, 'snet-app'), name: 'snet-app', properties: { addressPrefix: '10.1.2.0/24', networkSecurityGroup: { id: nsgApp }, routeTable: { id: rt } } },
        { id: sub(prodVnet, 'snet-data'), name: 'snet-data', properties: { addressPrefix: '10.1.3.0/24' } },
      ],
      virtualNetworkPeerings: [
        { name: 'prod-to-hub', properties: { peeringState: 'Connected', allowForwardedTraffic: true, useRemoteGateways: true, remoteVirtualNetwork: { id: hub } } },
      ],
    },
  });
  add(PROD, netRg, 'Microsoft.Network/publicIPAddresses', 'pip-unused', loc, {
    sku: { name: 'Standard' }, properties: { ipAddress: '203.0.113.99', publicIPAllocationMethod: 'Static' },
  });

  // ---- Production subscription: web tier ---------------------------------------
  const webRg = 'rg-prod-web';
  const idWeb = add(PROD, webRg, 'Microsoft.ManagedIdentity/userAssignedIdentities', 'id-web', loc, {
    owner: 'web-team', properties: { principalId: P.idWeb, clientId: 'aaaaaaaa-0000-0000-0000-0000000000c1' },
  });
  const pipLb = add(PROD, webRg, 'Microsoft.Network/publicIPAddresses', 'pip-lb-web', loc, {
    owner: 'web-team', sku: { name: 'Standard' }, properties: { ipAddress: '203.0.113.30', publicIPAllocationMethod: 'Static' },
  });
  const lb = add(PROD, webRg, 'Microsoft.Network/loadBalancers', 'lb-web', loc, {
    owner: 'web-team', sku: { name: 'Standard' },
    properties: {
      frontendIPConfigurations: [{ name: 'fe', properties: { publicIPAddress: { id: pipLb } } }],
      backendAddressPools: [{ name: 'be-web', id: `${rid(PROD, webRg, 'Microsoft.Network/loadBalancers', 'lb-web')}/backendAddressPools/be-web` }],
    },
  });
  const pipVm = add(PROD, webRg, 'Microsoft.Network/publicIPAddresses', 'pip-vm-web-01', loc, {
    owner: 'web-team', sku: { name: 'Standard' }, properties: { ipAddress: '203.0.113.31', publicIPAllocationMethod: 'Static' },
  });
  const vm = (name, rg, subnet, ip, size, { publicIp, pool, identity, owner } = {}) => {
    const vmId = rid(PROD, rg, 'Microsoft.Compute/virtualMachines', name);
    const nic = add(PROD, rg, 'Microsoft.Network/networkInterfaces', `nic-${name}`, loc, {
      owner,
      properties: {
        virtualMachine: { id: vmId },
        ipConfigurations: [{
          name: 'ipconfig1',
          properties: {
            privateIPAddress: ip, privateIPAllocationMethod: 'Static', subnet: { id: sub(prodVnet, subnet) },
            ...(publicIp ? { publicIPAddress: { id: publicIp } } : {}),
            ...(pool ? { loadBalancerBackendAddressPools: [{ id: `${lb}/backendAddressPools/${pool}` }] } : {}),
          },
        }],
      },
    });
    const disk = add(PROD, rg, 'Microsoft.Compute/disks', `disk-${name}-os`, loc, {
      owner, managedBy: vmId, sku: { name: 'Premium_LRS' }, properties: { diskSizeGB: 128, diskState: 'Attached', osType: 'Linux', encryption: { type: 'EncryptionAtRestWithPlatformKey' } },
    });
    add(PROD, rg, 'Microsoft.Compute/virtualMachines', name, loc, {
      owner,
      ...(identity ? { identity } : {}),
      properties: {
        hardwareProfile: { vmSize: size },
        storageProfile: { osDisk: { osType: 'Linux', managedDisk: { id: disk } }, imageReference: { publisher: 'Canonical', offer: 'ubuntu-24_04-lts', sku: 'server' } },
        osProfile: { computerName: name, adminUsername: 'atlasadmin', linuxConfiguration: { disablePasswordAuthentication: true } },
        networkProfile: { networkInterfaces: [{ id: nic }] },
        extended: { instanceView: { powerState: { code: 'PowerState/running' } } },
      },
    });
    return vmId;
  };
  vm('vm-web-01', webRg, 'snet-web', '10.1.1.10', baseline ? 'Standard_D2s_v5' : 'Standard_D4s_v5', {
    publicIp: pipVm, pool: 'be-web', owner: 'web-team',
    identity: { type: 'UserAssigned', userAssignedIdentities: { [idWeb]: { principalId: P.idWeb, clientId: 'aaaaaaaa-0000-0000-0000-0000000000c1' } } },
  });
  vm('vm-web-02', webRg, 'snet-web', '10.1.1.11', 'Standard_D2s_v5', {
    pool: 'be-web', owner: 'web-team',
    identity: { type: 'UserAssigned', userAssignedIdentities: { [idWeb]: { principalId: P.idWeb, clientId: 'aaaaaaaa-0000-0000-0000-0000000000c1' } } },
  });
  // Added after the baseline.
  if (!baseline) {
    vm('vm-app-01', 'rg-prod-app', 'snet-app', '10.1.2.10', 'Standard_D4s_v5', {
      owner: 'app-team', identity: { type: 'SystemAssigned', principalId: P.vmApp },
    });
  }
  // Present in the baseline only: removed since.
  if (baseline) vm('vm-legacy-01', 'rg-prod-app', 'snet-app', '10.1.2.50', 'Standard_B2ms', { owner: 'app-team' });

  // Left behind: not attached to anything.
  add(PROD, webRg, 'Microsoft.Compute/disks', 'disk-old-data', loc, {
    owner: 'web-team', sku: { name: 'Premium_LRS' }, properties: { diskSizeGB: 512, diskState: 'Unattached', timeCreated: '2025-03-01T00:00:00Z' },
  });
  add(PROD, webRg, 'Microsoft.Network/networkInterfaces', 'nic-orphan', loc, {
    owner: 'web-team',
    properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: '10.1.1.200', subnet: { id: sub(prodVnet, 'snet-web') } } }] },
  });

  // ---- Production subscription: data tier --------------------------------------
  const dataRg = 'rg-prod-data';
  const st = add(PROD, dataRg, 'Microsoft.Storage/storageAccounts', 'stprodatlasdata', loc, {
    owner: 'data-team', kind: 'StorageV2', sku: { name: 'Standard_GRS' },
    properties: {
      // Changed since the baseline: anonymous blob access turned on.
      allowBlobPublicAccess: !baseline,
      publicNetworkAccess: 'Enabled',
      minimumTlsVersion: 'TLS1_2',
      supportsHttpsTrafficOnly: true,
      networkAcls: { defaultAction: 'Allow', bypass: 'AzureServices', virtualNetworkRules: [] },
      primaryEndpoints: { blob: 'https://stprodatlasdata.blob.core.windows.net/' },
    },
  });
  const kv = add(PROD, dataRg, 'Microsoft.KeyVault/vaults', 'kv-prod-atlas', loc, {
    owner: 'data-team',
    properties: {
      sku: { family: 'A', name: 'standard' }, enableRbacAuthorization: true, enablePurgeProtection: true, publicNetworkAccess: 'Disabled',
      networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', virtualNetworkRules: [{ id: sub(prodVnet, 'snet-app') }] },
      vaultUri: 'https://kv-prod-atlas.vault.azure.net/',
    },
  });
  const sql = add(PROD, dataRg, 'Microsoft.Sql/servers', 'sql-prod-atlas', loc, {
    owner: 'data-team',
    properties: { version: '12.0', publicNetworkAccess: 'Enabled', minimalTlsVersion: '1.2', fullyQualifiedDomainName: 'sql-prod-atlas.database.windows.net', administratorLogin: 'sqladmin' },
  });
  add(PROD, dataRg, 'Microsoft.Sql/servers/databases', 'sql-prod-atlas/orders', loc, {
    id: `${sql}/databases/orders`, owner: 'data-team', sku: { name: 'GP_Gen5', tier: 'GeneralPurpose', capacity: 2 },
    properties: { status: 'Online', maxSizeBytes: 34359738368, zoneRedundant: false },
  });
  const pe = (name, target, groupId) => add(PROD, dataRg, 'Microsoft.Network/privateEndpoints', name, loc, {
    owner: 'data-team',
    properties: {
      subnet: { id: sub(prodVnet, 'snet-data') },
      privateLinkServiceConnections: [{ name, properties: { privateLinkServiceId: target, groupIds: [groupId], privateLinkServiceConnectionState: { status: 'Approved' } } }],
    },
  });
  pe('pe-stprodatlasdata', st, 'blob');
  pe('pe-kv-prod-atlas', kv, 'vault');
  add(PROD, dataRg, 'Microsoft.Insights/dataCollectionRules', 'dcr-prod', loc, {
    owner: 'platform-team', properties: { destinations: { logAnalytics: [{ name: 'law', workspaceResourceId: law }] } },
  });

  if (!baseline) resources.find((r) => r.name === 'vm-web-02').tags.owner = 'web-platform-team';

  resources.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));

  // ---- Containers ---------------------------------------------------------------
  const groups = [...new Map(resources.map((r) => [rgId(r.subscriptionId, r.resourceGroup).toLowerCase(), { sub: r.subscriptionId, rg: r.resourceGroup }])).values()];
  const containers = {
    managementGroups: [
      { id: MG('mg-atlas'), name: 'mg-atlas', displayName: 'Atlas Outfitters', parent: null },
      { id: MG('mg-atlas-platform'), name: 'mg-atlas-platform', displayName: 'Platform', parent: MG('mg-atlas') },
      { id: MG('mg-atlas-workloads'), name: 'mg-atlas-workloads', displayName: 'Workloads', parent: MG('mg-atlas') },
    ],
    subscriptions: [
      { subscriptionId: PROD, name: 'Atlas Outfitters Production', state: 'Enabled', managementGroup: MG('mg-atlas-workloads') },
      { subscriptionId: SHARED, name: 'Atlas Outfitters Shared Services', state: 'Enabled', managementGroup: MG('mg-atlas-platform') },
    ],
    resourceGroups: [
      ...groups.map((g) => ({ id: rgId(g.sub, g.rg), name: g.rg, subscriptionId: g.sub, location: loc, tags: { env: g.sub === PROD ? 'prod' : 'shared' } })),
      // An empty resource group: nothing in it, but it still exists.
      { id: rgId(PROD, 'rg-prod-sandbox'), name: 'rg-prod-sandbox', subscriptionId: PROD, location: loc, tags: {} },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  };

  // ---- Governance ---------------------------------------------------------------
  const ra = (n, scope, principalId, principalType, roleName, roleSub = PROD) => ({
    id: `${scope}/providers/Microsoft.Authorization/roleAssignments/eeeeeeee-0000-0000-0000-${String(n).padStart(12, '0')}`,
    scope, principalId, principalType, roleDefinitionId: ROLE(roleSub, ROLES[roleName]), roleName,
  });
  const vmWeb = rid(PROD, webRg, 'Microsoft.Compute/virtualMachines', 'vm-web-01');
  const governance = {
    advisor: [
      { id: `${vmWeb}/providers/Microsoft.Advisor/recommendations/ffffffff-0000-0000-0000-000000000001`, resourceId: vmWeb, category: 'Cost', impact: 'Medium', problem: 'Right-size or shut down underutilized virtual machines', solution: 'Resize the virtual machine to a smaller size' },
      { id: `${st}/providers/Microsoft.Advisor/recommendations/ffffffff-0000-0000-0000-000000000002`, resourceId: st, category: 'Security', impact: 'High', problem: 'Storage account public access should be disallowed', solution: 'Disable anonymous blob access on the storage account' },
      { id: `${sql}/providers/Microsoft.Advisor/recommendations/ffffffff-0000-0000-0000-000000000003`, resourceId: sql, category: 'Reliability', impact: 'High', problem: 'Enable zone redundancy for the database', solution: 'Turn on zone redundancy for production databases' },
      { id: `${rid(PROD, webRg, 'Microsoft.Compute/disks', 'disk-old-data')}/providers/Microsoft.Advisor/recommendations/ffffffff-0000-0000-0000-000000000004`, resourceId: rid(PROD, webRg, 'Microsoft.Compute/disks', 'disk-old-data'), category: 'Cost', impact: 'Low', problem: 'Unattached disks are still billed', solution: 'Delete the disk or attach it to a virtual machine' },
    ],
    policy: [
      { id: `${st}/providers/Microsoft.PolicyInsights/policyStates/latest`, resourceId: st, complianceState: 'NonCompliant', policyAssignmentName: 'Atlas security baseline', policyAssignmentId: `${MG('mg-atlas')}/providers/Microsoft.Authorization/policyAssignments/atlas-baseline`, policyDefinitionName: 'Storage accounts should disallow public access', policyDefinitionAction: 'audit' },
      { id: `${sql}/providers/Microsoft.PolicyInsights/policyStates/latest`, resourceId: sql, complianceState: 'NonCompliant', policyAssignmentName: 'Atlas security baseline', policyAssignmentId: `${MG('mg-atlas')}/providers/Microsoft.Authorization/policyAssignments/atlas-baseline`, policyDefinitionName: 'Public network access on Azure SQL Database should be disabled', policyDefinitionAction: 'audit' },
      { id: `${rid(PROD, netRg, 'Microsoft.Network/publicIPAddresses', 'pip-unused')}/providers/Microsoft.PolicyInsights/policyStates/latest`, resourceId: rid(PROD, netRg, 'Microsoft.Network/publicIPAddresses', 'pip-unused'), complianceState: 'NonCompliant', policyAssignmentName: 'Atlas tagging', policyAssignmentId: `/subscriptions/${PROD}/providers/Microsoft.Authorization/policyAssignments/atlas-tagging`, policyDefinitionName: 'Require a dataClassification tag on resources', policyDefinitionAction: 'audit' },
    ],
    policySummary: { compliant: 61, nonCompliant: 3, exempt: 1, other: 0 },
    security: [
      { id: `${nsgWeb}/providers/Microsoft.Security/assessments/ffffffff-1111-0000-0000-000000000001`, resourceId: nsgWeb, name: 'Management ports should be closed on your virtual machines', severity: 'Medium', status: 'Unhealthy', description: 'Open remote management ports expose virtual machines to a high level of risk from internet-based attacks.' },
      { id: `${st}/providers/Microsoft.Security/assessments/ffffffff-1111-0000-0000-000000000002`, resourceId: st, name: 'Storage account public access should be disallowed', severity: 'High', status: 'Unhealthy', description: 'Anonymous public read access to containers and blobs is a convenient way to share data, but might present security risks.' },
      { id: `${sql}/providers/Microsoft.Security/assessments/ffffffff-1111-0000-0000-000000000003`, resourceId: sql, name: 'Public network access on Azure SQL Database should be disabled', severity: 'Medium', status: 'Unhealthy', description: 'Disabling public network access improves security by ensuring the database can only be reached from a private endpoint.' },
      { id: `${vmWeb}/providers/Microsoft.Security/assessments/ffffffff-1111-0000-0000-000000000004`, resourceId: vmWeb, name: 'Machines should have vulnerability findings resolved', severity: 'Low', status: 'Unhealthy', description: 'Resolve the findings from the vulnerability assessment on the machine.' },
    ].filter((x) => baseline ? x.resourceId !== nsgWeb && x.resourceId !== st : true),
    securitySummary: baseline ? { healthy: 46, unhealthy: 2, notApplicable: 9 } : { healthy: 44, unhealthy: 4, notApplicable: 9 },
    roleAssignments: [
      ra(1, kv, P.idWeb, 'ServicePrincipal', 'Key Vault Secrets User'),
      ra(2, st, P.idWeb, 'ServicePrincipal', 'Storage Blob Data Reader'),
      ra(3, rgId(PROD, webRg), P.opsGroup, 'Group', 'Contributor'),
      ra(4, MG('mg-atlas'), P.pipeline, 'ServicePrincipal', 'Reader'),
      ra(5, `/subscriptions/${SHARED}`, P.opsGroup, 'Group', 'Reader', SHARED),
      // Added after the baseline.
      ...(baseline ? [] : [
        ra(6, `/subscriptions/${PROD}`, P.adminUser, 'User', 'Owner'),
        ra(7, rgId(PROD, dataRg), P.vmApp, 'ServicePrincipal', 'Reader'),
      ]),
    ],
  };
  if (baseline) governance.policy = governance.policy.filter((p) => p.resourceId !== st);
  if (baseline) governance.policySummary = { compliant: 60, nonCompliant: 2, exempt: 1, other: 0 };
  if (baseline) governance.advisor = governance.advisor.filter((a) => a.resourceId !== st);
  // Display names, as discovery adds them with -PrincipalNames. Fictional. About half
  // of the principals have one: the rest show how a principal without a name reads.
  governance.principals = [
    { id: P.opsGroup, displayName: 'Platform Operations', type: 'Group' },
    ...(baseline ? [] : [{ id: P.adminUser, displayName: 'Megan Bowen', type: 'User' }]),
  ];

  // Governance detail, as discovery adds it with -GovernanceDetail. Fictional.
  const AUTH = 'providers/Microsoft.Authorization';
  const baselineAssignment = `${MG('mg-atlas')}/${AUTH}/policyAssignments/atlas-baseline`;
  const taggingAssignment = `/subscriptions/${PROD}/${AUTH}/policyAssignments/atlas-tagging`;
  const baselineSet = `${MG('mg-atlas')}/${AUTH}/policySetDefinitions/atlas-security-baseline`;
  const taggingDef = `${MG('mg-atlas')}/${AUTH}/policyDefinitions/atlas-require-data-classification`;
  const locationsDef = '/providers/Microsoft.Authorization/policyDefinitions/e56962a6-4747-49cd-b67b-bf8b01975c4c';
  governance.policyAssignments = [
    { id: baselineAssignment, name: 'atlas-baseline', displayName: 'Atlas security baseline', scope: MG('mg-atlas'), policyDefinitionId: baselineSet, enforcementMode: 'Default', definitionKind: 'initiative', notScopes: [rgId(PROD, 'rg-prod-sandbox')] },
    { id: taggingAssignment, name: 'atlas-tagging', displayName: 'Atlas tagging', scope: `/subscriptions/${PROD}`, policyDefinitionId: taggingDef, enforcementMode: 'DoNotEnforce', definitionKind: 'policy', notScopes: [] },
    { id: `${rgId(PROD, dataRg)}/${AUTH}/policyAssignments/atlas-data-locations`, name: 'atlas-data-locations', displayName: 'Allowed locations for data', scope: rgId(PROD, dataRg), policyDefinitionId: locationsDef, enforcementMode: 'Default', definitionKind: 'policy', notScopes: [] },
  ];
  governance.policyDefinitions = [
    { id: baselineSet, name: 'atlas-security-baseline', displayName: 'Atlas security baseline', kind: 'initiative', policyType: 'Custom', scope: MG('mg-atlas'), effect: null, effectIsParameter: false, policyCount: 14 },
    { id: taggingDef, name: 'atlas-require-data-classification', displayName: 'Require a dataClassification tag on resources', kind: 'policy', policyType: 'Custom', scope: MG('mg-atlas'), effect: 'audit', effectIsParameter: true, policyCount: null },
    { id: locationsDef, name: 'e56962a6-4747-49cd-b67b-bf8b01975c4c', displayName: 'Allowed locations', kind: 'policy', policyType: 'BuiltIn', scope: null, effect: 'deny', effectIsParameter: false, policyCount: null },
  ];
  governance.policyExemptions = [
    { id: `${sql}/${AUTH}/policyExemptions/atlas-sql-migration`, name: 'atlas-sql-migration', displayName: 'SQL public access during migration', scope: sql, exemptionCategory: 'Waiver', policyAssignmentId: baselineAssignment, expiresOn: '2026-11-30T00:00:00Z', policyDefinitionReferenceIds: ['sql-public-network-access'] },
    { id: `${rgId(PROD, webRg)}/${AUTH}/policyExemptions/atlas-web-tagging`, name: 'atlas-web-tagging', displayName: 'Web tier tagging catch-up', scope: rgId(PROD, webRg), exemptionCategory: 'Waiver', policyAssignmentId: taggingAssignment, expiresOn: '2026-12-20T00:00:00Z', policyDefinitionReferenceIds: [] },
    { id: `/subscriptions/${PROD}/${AUTH}/policyExemptions/atlas-legacy-tls`, name: 'atlas-legacy-tls', displayName: 'Legacy TLS handled by the gateway', scope: `/subscriptions/${PROD}`, exemptionCategory: 'Mitigated', policyAssignmentId: baselineAssignment, expiresOn: null, policyDefinitionReferenceIds: ['storage-minimum-tls'] },
  ];
  governance.secureScores = [
    { id: `/subscriptions/${PROD}/providers/Microsoft.Security/secureScores/ascScore`, subscriptionId: PROD, name: 'ascScore', displayName: 'ASC score', current: baseline ? 36 : 38.5, max: 58, percentage: baseline ? 0.6207 : 0.6638, weight: 120 },
    // No record for the shared services subscription: no score was returned for it.
  ];
  governance.defenderPlans = [
    { id: `/subscriptions/${PROD}/providers/Microsoft.Security/pricings/VirtualMachines`, subscriptionId: PROD, name: 'VirtualMachines', pricingTier: 'Standard', subPlan: 'P2' },
    { id: `/subscriptions/${PROD}/providers/Microsoft.Security/pricings/StorageAccounts`, subscriptionId: PROD, name: 'StorageAccounts', pricingTier: 'Standard', subPlan: 'DefenderForStorageV2' },
    { id: `/subscriptions/${PROD}/providers/Microsoft.Security/pricings/SqlServers`, subscriptionId: PROD, name: 'SqlServers', pricingTier: 'Free', subPlan: null },
    { id: `/subscriptions/${SHARED}/providers/Microsoft.Security/pricings/VirtualMachines`, subscriptionId: SHARED, name: 'VirtualMachines', pricingTier: 'Free', subPlan: null },
    { id: `/subscriptions/${SHARED}/providers/Microsoft.Security/pricings/KeyVaults`, subscriptionId: SHARED, name: 'KeyVaults', pricingTier: 'Standard', subPlan: 'PerKeyVault' },
  ];
  const roleDef = (roleName, o) => ({
    id: `/providers/Microsoft.Authorization/roleDefinitions/${ROLES[roleName]}`, name: ROLES[roleName], roleName, type: 'BuiltInRole', custom: false,
    actionCount: o.actions.length, notActionCount: (o.notActions ?? []).length, dataActionCount: (o.dataActions ?? []).length, notDataActionCount: 0,
    hasWildcardAction: [...o.actions, ...(o.dataActions ?? [])].some((x) => x.includes('*')), allowsEveryAction: o.actions.includes('*'),
    actions: o.actions, notActions: o.notActions ?? [], dataActions: o.dataActions ?? [], notDataActions: [],
  });
  const usedRoles = new Set(governance.roleAssignments.map((x) => x.roleName));
  governance.roleDefinitions = [
    roleDef('Owner', { actions: ['*'] }),
    roleDef('Contributor', { actions: ['*'], notActions: ['Microsoft.Authorization/*/Delete', 'Microsoft.Authorization/*/Write', 'Microsoft.Authorization/elevateAccess/Action'] }),
    roleDef('Reader', { actions: ['*/read'] }),
    roleDef('Key Vault Secrets User', { actions: [], dataActions: ['Microsoft.KeyVault/vaults/secrets/getSecret/action', 'Microsoft.KeyVault/vaults/secrets/readMetadata/action'] }),
    roleDef('Storage Blob Data Reader', { actions: ['Microsoft.Storage/storageAccounts/blobServices/containers/read', 'Microsoft.Storage/storageAccounts/blobServices/generateUserDelegationKey/action'], dataActions: ['Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read'] }),
  ].filter((d) => usedRoles.has(d.roleName));
  governance.locks = [
    { id: `${rgId(PROD, dataRg)}/${AUTH}/locks/atlas-data-nodelete`, name: 'atlas-data-nodelete', subscriptionId: PROD, scope: rgId(PROD, dataRg), level: 'CanNotDelete' },
    { id: `${kv}/${AUTH}/locks/atlas-kv-readonly`, name: 'atlas-kv-readonly', subscriptionId: PROD, scope: kv, level: 'ReadOnly' },
    { id: `/subscriptions/${SHARED}/${AUTH}/locks/atlas-shared-nodelete`, name: 'atlas-shared-nodelete', subscriptionId: SHARED, scope: `/subscriptions/${SHARED}`, level: 'CanNotDelete' },
  ];

  // ---- Cost ---------------------------------------------------------------------
  // Actual cost for the calendar month before each snapshot: November 2026 for the
  // inventory, October 2026 for the baseline. Two whole months, so `diff` compares
  // them. Resource IDs are in lower case, as billing data returns them, and one
  // machine removed during November is still billed but no longer in the inventory.
  const month = baseline ? 1 : 0;
  const idOf = new Map(resources.map((r) => [r.name, r.id]));
  const costRows = [];
  for (const [name, service, ...amounts] of COST_ROWS) {
    const amount = amounts[month];
    if (amount == null) continue;
    const id = idOf.get(name) ?? GONE[name];
    if (!id) continue;
    costRows.push({ id: id.toLowerCase(), subscriptionId: id.split('/')[2], service, cost: amount, currency: 'USD' });
  }
  costRows.sort((a, b) => a.id.localeCompare(b.id) || a.service.localeCompare(b.service));
  // The subscription's own total includes charges that are not tied to one resource.
  const NOT_ITEMIZED = { [PROD]: baseline ? 11.4 : 12, [SHARED]: 0 };
  const cost = {
    kind: 'actual',
    period: baseline ? { name: 'LastMonth', from: '2026-10-01', to: '2026-10-31' } : { name: 'LastMonth', from: '2026-11-01', to: '2026-11-30' },
    subscriptions: [PROD, SHARED].map((subscriptionId) => ({
      subscriptionId, currency: 'USD',
      total: Math.round((costRows.filter((r) => r.subscriptionId === subscriptionId).reduce((sum, r) => sum + r.cost, 0) + NOT_ITEMIZED[subscriptionId]) * 100) / 100,
    })),
    resources: costRows,
  };
  // Six calendar months per subscription, ending with the period above, so the cost
  // report can show a trend and compare the latest month with the one before it.
  const lastTotal = new Map(cost.subscriptions.map((s) => [s.subscriptionId, s.total]));
  const monthsBack = baseline ? ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09'] : ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
  const lastDay = (ym) => `${ym}-${new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate()}`;
  cost.history = [
    ...monthsBack.flatMap((ym) => [PROD, SHARED].map((subscriptionId) => ({ from: `${ym}-01`, to: lastDay(ym), subscriptionId, currency: 'USD', total: HISTORY[subscriptionId][ym] }))),
    ...[PROD, SHARED].map((subscriptionId) => ({ from: cost.period.from, to: cost.period.to, subscriptionId, currency: 'USD', total: lastTotal.get(subscriptionId) })),
  ];

  return {
    format: 'spartanatlas.azure-inventory/v1',
    provider: 'azure',
    source: 'fixture',
    note: `Fictional inventory of two subscriptions${baseline ? ', as they were three weeks earlier' : ''}. Every name, ID and address is invented for the SpartanAtlas sample; public addresses are from documentation ranges.`,
    scope: {
      managementGroup: MG('mg-atlas'),
      subscriptions: [{ id: PROD, name: 'Atlas Outfitters Production' }, { id: SHARED, name: 'Atlas Outfitters Shared Services' }],
    },
    retrievedAt: baseline ? '2026-11-14T00:00:00Z' : '2026-12-05T00:00:00Z',
    containers,
    resources,
    governance,
    cost,
    sections: {
      resources: { status: 'ok', count: resources.length },
      containers: { status: 'ok', count: containers.managementGroups.length + containers.subscriptions.length + containers.resourceGroups.length },
      advisor: { status: 'ok', count: governance.advisor.length },
      policy: { status: 'ok', count: governance.policy.length },
      security: { status: 'ok', count: governance.security.length },
      roleAssignments: { status: 'ok', count: governance.roleAssignments.length },
      principals: { status: 'ok', count: governance.principals.length },
      ...Object.fromEntries(DETAIL_LISTS.map((k) => [k, { status: 'ok', count: governance[k].length }])),
      cost: { status: 'ok', count: cost.resources.length },
    },
  };
}

mkdirSync(OUT, { recursive: true });
for (const [file, baseline] of [['inventory.json', false], ['baseline.json', true]]) {
  writeFileSync(join(OUT, file), JSON.stringify(build({ baseline }), null, 2) + '\n');
  console.log(`Wrote examples/azure-governance/${file}`);
}
