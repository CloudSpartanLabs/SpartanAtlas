#!/usr/bin/env node
// Writes a fictional `spartanatlas.azure-inventory/v1` inventory of exactly N resources,
// for measuring how SpartanAtlas behaves on large estates (see docs/performance.md and
// scripts/bench.mjs). The same --count and --seed always give the same file.
//
// Everything is invented: the company "Meridian Freight (fictional)", prefix "mf",
// subscription IDs of the form 00000000-0000-0000-0000-0000000000NN, public addresses
// from the documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) and
// private addresses from 10.x. No tenant is read and nothing here came from one.
//
// The mix is meant to look like a real estate, not a stress pattern: management groups,
// several subscriptions, resource groups of very different size (a few very large),
// hub-and-spoke networks with peerings, virtual machines with their interfaces and
// disks, private endpoints, storage, SQL, key vaults, App Service, AKS, a share of
// resource types SpartanAtlas has no special handling for, child records as
// -ResourceDetail writes them, tags, role assignments, Advisor / Policy / Defender
// findings, governance detail lists, and cost with six months of history.
//
// Usage:
//   node scripts/make-scale-inventory.mjs --count 10000 --out <file.json> [--seed 1]
//   node scripts/make-scale-inventory.mjs --count 10000 --out <later.json> --changed 5
//
// --changed <percent> writes the "later" snapshot of the same estate: that share of the
// resources is removed, added or modified (about a third each), for timing `diff`.
// Never write the output into the repository: these files are large and are not samples.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TENANT = '33333333-3333-3333-3333-333333333333';
const REGIONS = ['westeurope', 'northeurope', 'eastus2', 'uksouth'];
const ENVS = ['prod', 'prod', 'test', 'dev'];
const TEAMS = ['logistics', 'billing', 'tracking', 'warehouse', 'fleet', 'customs', 'portal', 'data', 'platform', 'partner-api'];
const AUTH = 'providers/Microsoft.Authorization';
const mgId = (name) => `/providers/Microsoft.Management/managementGroups/${name}`;
const ref = (id) => ({ id });

/** Small seeded generator (mulberry32): the output depends only on the seed. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build the inventory object.
 * @param {{ count: number, seed?: number, changed?: number }} options
 */
export function makeScaleInventory({ count, seed = 1, changed = 0 }) {
  if (!Number.isInteger(count) || count < 50) throw new Error('--count must be a whole number of at least 50');
  const rand = prng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const chance = (p) => rand() < p;
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const guid = (prefix, n) => `${prefix}-0000-0000-0000-${String(n).padStart(12, '0')}`;

  // ---- containers -------------------------------------------------------------------
  const subCount = Math.max(3, Math.min(40, Math.round(count / 1250)));
  const managementGroups = [
    { id: mgId('mg-meridian'), name: 'mg-meridian', displayName: 'Meridian Freight (fictional)', parent: null },
    { id: mgId('mg-mf-platform'), name: 'mg-mf-platform', displayName: 'Platform', parent: mgId('mg-meridian') },
    { id: mgId('mg-mf-landing-zones'), name: 'mg-mf-landing-zones', displayName: 'Landing zones', parent: mgId('mg-meridian') },
    { id: mgId('mg-mf-corp'), name: 'mg-mf-corp', displayName: 'Corp', parent: mgId('mg-mf-landing-zones') },
    { id: mgId('mg-mf-online'), name: 'mg-mf-online', displayName: 'Online', parent: mgId('mg-mf-landing-zones') },
    { id: mgId('mg-mf-sandbox'), name: 'mg-mf-sandbox', displayName: 'Sandbox', parent: mgId('mg-meridian') },
  ];
  const subs = [];
  for (let i = 0; i < subCount; i++) {
    const role = i === 0 ? 'connectivity' : i === 1 ? 'management' : `${pick(TEAMS)}-${String(i).padStart(2, '0')}`;
    const mg = i < 2 ? 'mg-mf-platform' : i === subCount - 1 && subCount > 3 ? 'mg-mf-sandbox' : i % 2 ? 'mg-mf-corp' : 'mg-mf-online';
    subs.push({ id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, name: `Meridian ${role} (fictional)`, mg, region: REGIONS[i % REGIONS.length], env: i < 2 ? 'prod' : ENVS[i % ENVS.length], index: i });
  }

  const resources = [];
  const groups = new Map();
  const ids = new Set();
  const full = () => resources.length >= count;
  const rgId = (sub, rg) => `/subscriptions/${sub.id}/resourceGroups/${rg}`;

  function group(sub, rg, tags) {
    const key = `${sub.id}/${rg}`;
    if (!groups.has(key)) groups.set(key, { id: rgId(sub, rg), name: rg, subscriptionId: sub.id, location: sub.region, tags: tags ?? { company: 'meridian-fictional', env: sub.env } });
    return groups.get(key);
  }

  /** Add one record; returns its ID. Silently refuses once the target count is reached. */
  function add(sub, rg, spelled, name, extra = {}, parent = '') {
    const { properties = {}, tags, location = sub.region, ...top } = extra;
    const g = group(sub, rg);
    const id = `${g.id}/providers/${parent ? spelled.replace('{0}', parent) : spelled}/${name}`;
    if (full() || ids.has(id)) return id;
    ids.add(id);
    const type = spelled.replace('/{0}', '').toLowerCase();
    const record = { id, name, type, location, resourceGroup: rg, subscriptionId: sub.id, ...(tags === null ? {} : { tags: tags ?? g.workTags ?? g.tags }), ...top, properties };
    resources.push(record);
    return id;
  }

  // ---- networks: one network resource group per subscription --------------------------
  // Each subscription has one or more spoke networks peered with the hub in subscription 0.
  const hub = subs[0];
  const RG_HUB = 'rg-mf-connectivity';
  const hubVnetId = `${rgId(hub, RG_HUB)}/providers/Microsoft.Network/virtualNetworks/vnet-mf-hub`;
  const spokes = []; // { sub, id, subnets: [{ id, next }] }
  const perSub = Math.floor(count / subCount);

  for (const sub of subs.slice(1)) {
    const rg = `rg-mf-network-${String(sub.index).padStart(2, '0')}`;
    const vnets = Math.max(1, Math.round(perSub / 600));
    for (let v = 0; v < vnets; v++) {
      const name = `vnet-mf-${String(sub.index).padStart(2, '0')}-${v}`;
      const vnetId = `${rgId(sub, rg)}/providers/Microsoft.Network/virtualNetworks/${name}`;
      const second = (sub.index * 4 + v) % 250;
      const nsg = add(sub, rg, 'Microsoft.Network/networkSecurityGroups', `nsg-${name}`, { properties: { securityRules: [
        { name: 'allow-https-in', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '10.0.0.0/8', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '443' } },
        // One network in six lets management ports in from anywhere: gives the exposure check something to find.
        ...(second % 6 === 0 ? [{ name: 'allow-rdp-any', properties: { priority: 200, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '3389' } }] : []),
      ] } });
      const rt = add(sub, rg, 'Microsoft.Network/routeTables', `rt-${name}`, { properties: { disableBgpRoutePropagation: true, routes: [{ name: 'default-via-firewall', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.0.0.4' } }] } });
      const subnetNames = ['snet-app', 'snet-data', 'snet-pe', 'snet-aks', 'snet-integration'];
      const subnets = subnetNames.map((s, i) => ({ id: `${vnetId}/subnets/${s}`, name: s, prefix: `10.${second + 1}.${i * 16}.0/20`, base: `10.${second + 1}.${i * 16}`, next: 4 }));
      add(sub, rg, 'Microsoft.Network/virtualNetworks', name, { properties: {
        addressSpace: { addressPrefixes: [`10.${second + 1}.0.0/16`] },
        dhcpOptions: { dnsServers: ['10.0.0.4'] },
        subnets: subnets.map((s) => ({ id: s.id, name: s.name, properties: { addressPrefix: s.prefix, networkSecurityGroup: ref(nsg), routeTable: ref(rt), ...(s.name === 'snet-pe' ? { privateEndpointNetworkPolicies: 'Disabled' } : {}), ...(s.name === 'snet-integration' ? { delegations: [{ name: 'web', properties: { serviceName: 'Microsoft.Web/serverFarms' } }] } : {}) } })),
        virtualNetworkPeerings: [{ name: 'peer-to-hub', properties: { remoteVirtualNetwork: ref(hubVnetId), peeringState: 'Connected', peeringSyncLevel: 'FullyInSync', allowVirtualNetworkAccess: true, allowForwardedTraffic: true, allowGatewayTransit: false, useRemoteGateways: true, remoteAddressSpace: { addressPrefixes: ['10.0.0.0/16'] } } }],
      } });
      spokes.push({ sub, id: vnetId, name, subnets, prefix: `10.${second + 1}.0.0/16` });
    }
  }

  // The hub: firewall, gateway, bastion, private DNS zones, and one peering per spoke.
  const pip = (sub, rg, name, n, extra = {}) => add(sub, rg, 'Microsoft.Network/publicIPAddresses', name, { sku: { name: 'Standard', tier: 'Regional' }, properties: { ipAddress: `203.0.113.${n % 254 + 1}`, publicIPAllocationMethod: 'Static', publicIPAddressVersion: 'IPv4', ...extra } });
  const hubSubnet = (name) => `${hubVnetId}/subnets/${name}`;
  const fwPolicy = add(hub, RG_HUB, 'Microsoft.Network/firewallPolicies', 'afwp-mf-hub', { properties: { sku: { tier: 'Premium' }, threatIntelMode: 'Deny' } });
  const pipFw = pip(hub, RG_HUB, 'pip-afw-mf-hub', 10);
  const pipGw = pip(hub, RG_HUB, 'pip-vgw-mf-hub', 20);
  const pipBas = pip(hub, RG_HUB, 'pip-bas-mf-hub', 30);
  add(hub, RG_HUB, 'Microsoft.Network/virtualNetworks', 'vnet-mf-hub', { properties: {
    addressSpace: { addressPrefixes: ['10.0.0.0/16'] },
    subnets: ['AzureFirewallSubnet', 'GatewaySubnet', 'AzureBastionSubnet'].map((s, i) => ({ id: hubSubnet(s), name: s, properties: { addressPrefix: `10.0.${i}.0/24` } })),
    virtualNetworkPeerings: spokes.map((s) => ({ name: `peer-hub-to-${s.name}`, properties: { remoteVirtualNetwork: ref(s.id), peeringState: 'Connected', peeringSyncLevel: 'FullyInSync', allowVirtualNetworkAccess: true, allowForwardedTraffic: true, allowGatewayTransit: true, useRemoteGateways: false, remoteAddressSpace: { addressPrefixes: [s.prefix] } } })),
  } });
  add(hub, RG_HUB, 'Microsoft.Network/azureFirewalls', 'afw-mf-hub', { zones: ['1', '2', '3'], properties: { sku: { name: 'AZFW_VNet', tier: 'Premium' }, threatIntelMode: 'Deny', firewallPolicy: ref(fwPolicy), ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: '10.0.0.4', subnet: ref(hubSubnet('AzureFirewallSubnet')), publicIPAddress: ref(pipFw) } }] } });
  add(hub, RG_HUB, 'Microsoft.Network/virtualNetworkGateways', 'vgw-mf-hub', { properties: { gatewayType: 'Vpn', vpnType: 'RouteBased', sku: { name: 'VpnGw2AZ', tier: 'VpnGw2AZ' }, ipConfigurations: [{ name: 'default', properties: { subnet: ref(hubSubnet('GatewaySubnet')), publicIPAddress: ref(pipGw) } }] } });
  add(hub, RG_HUB, 'Microsoft.Network/bastionHosts', 'bas-mf-hub', { sku: { name: 'Standard' }, properties: { scaleUnits: 2, ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: ref(hubSubnet('AzureBastionSubnet')), publicIPAddress: ref(pipBas) } }] } });
  const ZONES = { blob: 'privatelink.blob.core.windows.net', sql: 'privatelink.database.windows.net', vault: 'privatelink.vaultcore.azure.net' };
  const zoneIds = {};
  for (const [key, zone] of Object.entries(ZONES)) {
    zoneIds[key] = add(hub, 'rg-mf-private-dns', 'Microsoft.Network/privateDnsZones', zone, { location: 'global', properties: { numberOfVirtualNetworkLinks: 1 } });
    add(hub, 'rg-mf-private-dns', 'Microsoft.Network/privateDnsZones/{0}/virtualNetworkLinks', 'link-hub', { location: 'global', properties: { virtualNetwork: ref(hubVnetId), registrationEnabled: false, virtualNetworkLinkState: 'Completed' } }, zone);
  }
  const law = add(subs[1], 'rg-mf-monitoring', 'Microsoft.OperationalInsights/workspaces', 'log-mf-central', { properties: { sku: { name: 'PerGB2018' }, retentionInDays: 90 } });

  // ---- workloads ----------------------------------------------------------------------
  // Resource-group sizes: three very large groups, then a long tail of ordinary ones.
  let serial = 0;
  const address = (sub) => {
    const spoke = spokes.filter((s) => s.sub === sub);
    const from = spoke.length ? spoke : spokes;
    return (subnetName) => {
      const net = from[serial % from.length].subnets.find((s) => s.name === subnetName);
      const n = net.next++;
      const third = Number(net.base.split('.')[2]) + (Math.floor(n / 250) % 16);
      return { subnet: net.id, ip: `${net.base.split('.').slice(0, 2).join('.')}.${third}.${n % 250 + 4}` };
    };
  };
  const nic = (sub, rg, name, at, properties = {}) => add(sub, rg, 'Microsoft.Network/networkInterfaces', name, { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: at.ip, privateIPAllocationMethod: 'Dynamic', primary: true, subnet: ref(at.subnet) } }], ...properties } });

  function privateEndpoint(sub, rg, name, at, target, groupId, zoneKey) {
    const peId = `${rgId(sub, rg)}/providers/Microsoft.Network/privateEndpoints/${name}`;
    const nicId = nic(sub, rg, `${name}-nic`, at, { privateEndpoint: ref(peId) });
    add(sub, rg, 'Microsoft.Network/privateEndpoints', name, { properties: { subnet: ref(at.subnet), networkInterfaces: [ref(nicId)], privateLinkServiceConnections: [{ name: `${name}-connection`, properties: { privateLinkServiceId: target, groupIds: [groupId], privateLinkServiceConnectionState: { status: 'Approved' } } }] } });
    // A share of the endpoints has its DNS record, as -ResourceDetail reads it from dnsresources.
    if (chance(0.3)) add(hub, 'rg-mf-private-dns', 'Microsoft.Network/privateDnsZones/{0}/A', name, { location: null, tags: null, properties: { ttl: 10, fqdn: `${name}.${ZONES[zoneKey]}.`, aRecords: [{ ipv4Address: at.ip }] } }, ZONES[zoneKey]);
    return peId;
  }

  const stamps = {
    vm(sub, rg, n, at) {
      const name = `vm-${n}`;
      const vmId = `${rgId(sub, rg)}/providers/Microsoft.Compute/virtualMachines/${name}`;
      const where = at('snet-app');
      const exposed = chance(0.03);
      const pipId = exposed ? pip(sub, rg, `pip-${name}`, serial) : null;
      const nicId = add(sub, rg, 'Microsoft.Network/networkInterfaces', `nic-${name}`, { properties: { virtualMachine: ref(vmId), ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: where.ip, privateIPAllocationMethod: 'Dynamic', primary: true, subnet: ref(where.subnet), ...(pipId ? { publicIPAddress: ref(pipId) } : {}) } }] } });
      const windows = chance(0.4);
      const os = add(sub, rg, 'Microsoft.Compute/disks', `disk-${name}-os`, { sku: { name: 'Premium_LRS' }, managedBy: vmId, properties: { diskSizeGB: windows ? 127 : 64, diskState: 'Attached', osType: windows ? 'Windows' : 'Linux' } });
      const data = chance(0.5) ? [add(sub, rg, 'Microsoft.Compute/disks', `disk-${name}-data`, { sku: { name: pick(['Premium_LRS', 'StandardSSD_LRS']) }, managedBy: vmId, properties: { diskSizeGB: pick([128, 256, 512, 1024]), diskState: 'Attached' } })] : [];
      const size = pick(['Standard_D2s_v5', 'Standard_D4s_v5', 'Standard_E4s_v5', 'Standard_B2ms']);
      add(sub, rg, 'Microsoft.Compute/virtualMachines', name, { zones: [pick(['1', '2', '3'])], ...(chance(0.5) ? { identity: { type: 'SystemAssigned', principalId: guid('aaaaaaaa', serial), tenantId: TENANT } } : {}), properties: {
        hardwareProfile: { vmSize: size },
        storageProfile: { osDisk: { name: `disk-${name}-os`, osType: windows ? 'Windows' : 'Linux', managedDisk: ref(os) }, dataDisks: data.map((d, lun) => ({ lun, name: `disk-${name}-data`, managedDisk: ref(d) })), imageReference: windows ? { publisher: 'MicrosoftWindowsServer', offer: 'WindowsServer', sku: '2022-datacenter-azure-edition', version: 'latest' } : { publisher: 'Canonical', offer: 'ubuntu-24_04-lts', sku: 'server', version: 'latest' } },
        osProfile: { computerName: name, adminUsername: 'mfadmin' },
        networkProfile: { networkInterfaces: [ref(nicId)] },
        extended: { instanceView: { powerState: chance(0.08) ? { code: 'PowerState/deallocated', displayStatus: 'VM deallocated' } : { code: 'PowerState/running', displayStatus: 'VM running' } } },
      } });
    },
    storage(sub, rg, n, at) {
      const name = `stmf${n.replace(/[^a-z0-9]/g, '')}`.slice(0, 24);
      const open = chance(0.1);
      const id = add(sub, rg, 'Microsoft.Storage/storageAccounts', name, { kind: 'StorageV2', sku: { name: pick(['Standard_LRS', 'Standard_ZRS', 'Standard_GRS']), tier: 'Standard' }, properties: {
        primaryEndpoints: { blob: `https://${name}.blob.core.windows.net/` }, accessTier: 'Hot', supportsHttpsTrafficOnly: true, minimumTlsVersion: open ? 'TLS1_0' : 'TLS1_2', allowBlobPublicAccess: open, publicNetworkAccess: open ? 'Enabled' : 'Disabled',
        networkAcls: { defaultAction: open ? 'Allow' : 'Deny', bypass: 'AzureServices', ipRules: [], virtualNetworkRules: [] },
      } });
      if (!open) privateEndpoint(sub, rg, `pe-${name}`, at('snet-pe'), id, 'blob', 'blob');
    },
    sql(sub, rg, n, at) {
      const name = `sql-${n}`;
      const id = add(sub, rg, 'Microsoft.Sql/servers', name, { kind: 'v12.0', properties: { fullyQualifiedDomainName: `${name}.database.windows.net`, version: '12.0', minimalTlsVersion: '1.2', publicNetworkAccess: 'Disabled' } });
      for (let d = 0, dbs = int(1, 3); d < dbs; d++) add(sub, rg, 'Microsoft.Sql/servers/{0}/databases', `sqldb-${n}-${d}`, { sku: { name: 'GP_Gen5', tier: 'GeneralPurpose', capacity: 2 }, properties: { status: 'Online', collation: 'SQL_Latin1_General_CP1_CI_AS', maxSizeBytes: 34359738368, zoneRedundant: false, requestedBackupStorageRedundancy: 'Geo' } }, name);
      privateEndpoint(sub, rg, `pe-${name}`, at('snet-pe'), id, 'sqlServer', 'sql');
    },
    vault(sub, rg, n, at) {
      const name = `kv-${n}`.slice(0, 24);
      const id = add(sub, rg, 'Microsoft.KeyVault/vaults', name, { properties: { vaultUri: `https://${name}.vault.azure.net/`, tenantId: TENANT, sku: { family: 'A', name: 'standard' }, enableRbacAuthorization: true, enableSoftDelete: true, softDeleteRetentionInDays: 90, enablePurgeProtection: chance(0.7), publicNetworkAccess: 'Disabled', networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', ipRules: [], virtualNetworkRules: [] } } });
      privateEndpoint(sub, rg, `pe-${name}`, at('snet-pe'), id, 'vault', 'vault');
    },
    web(sub, rg, n, at) {
      const plan = add(sub, rg, 'Microsoft.Web/serverfarms', `asp-${n}`, { kind: 'linux', sku: { name: 'P1v3', tier: 'PremiumV3', capacity: 2 }, properties: { reserved: true, numberOfSites: 2 } });
      const insights = add(sub, rg, 'Microsoft.Insights/components', `appi-${n}`, { kind: 'web', properties: { Application_Type: 'web', WorkspaceResourceId: law } });
      for (const kind of ['app', 'func']) {
        const name = `${kind}-${n}`;
        add(sub, rg, 'Microsoft.Web/sites', name, { kind: kind === 'app' ? 'app,linux' : 'functionapp,linux', identity: { type: 'SystemAssigned', principalId: guid('aaaaaaaa', ++serial), tenantId: TENANT }, properties: {
          state: 'Running', defaultHostName: `${name}.azurewebsites.net`, hostNames: [`${name}.azurewebsites.net`], serverFarmId: plan, virtualNetworkSubnetId: at('snet-integration').subnet, httpsOnly: !chance(0.1), publicNetworkAccess: 'Enabled',
          siteConfig: { linuxFxVersion: 'NODE|22-lts', minTlsVersion: '1.2', ftpsState: 'Disabled', appSettings: [
            { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: `InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://example.invalid/` },
            { name: 'LEGACY_API_PASSWORD', value: 'fictional-sample-value-not-a-real-secret' },
            { name: 'APPINSIGHTS_RESOURCE', value: insights },
          ] },
        } });
        // As -ResourceDetail reads it from appserviceresources: possible secrets are written as null.
        if (chance(0.5)) add(sub, rg, 'Microsoft.Web/sites/{0}/config', 'web', { tags: null, properties: { minTlsVersion: '1.2', ftpsState: 'Disabled', linuxFxVersion: 'NODE|22-lts', http20Enabled: true, alwaysOn: true, publishingUsername: null, appSettings: null, connectionStrings: null } }, name);
      }
    },
    aks(sub, rg, n, at) {
      const name = `aks-${n}`;
      const subnet = at('snet-aks').subnet;
      const acr = add(sub, rg, 'Microsoft.ContainerRegistry/registries', `acrmf${n.replace(/[^a-z0-9]/g, '')}`, { sku: { name: 'Premium', tier: 'Premium' }, properties: { loginServer: `acrmf${n.replace(/[^a-z0-9]/g, '')}.azurecr.io`, adminUserEnabled: false, publicNetworkAccess: 'Enabled' } });
      const kubelet = add(sub, rg, 'Microsoft.ManagedIdentity/userAssignedIdentities', `id-${name}-kubelet`, { properties: { tenantId: TENANT, principalId: guid('aaaaaaaa', ++serial), clientId: guid('bbbbbbbb', serial) } });
      add(sub, rg, 'Microsoft.ContainerService/managedClusters', name, { sku: { name: 'Base', tier: 'Standard' }, identity: { type: 'SystemAssigned', principalId: guid('aaaaaaaa', ++serial), tenantId: TENANT }, properties: {
        kubernetesVersion: '1.30.6', dnsPrefix: name, nodeResourceGroup: `MC_${rg}_${name}`, enableRBAC: true, disableLocalAccounts: true,
        agentPoolProfiles: [{ name: 'system', count: 3, vmSize: 'Standard_D4s_v5', mode: 'System', osType: 'Linux', vnetSubnetID: subnet }, { name: 'apps', count: int(3, 12), vmSize: 'Standard_D8s_v5', mode: 'User', osType: 'Linux', vnetSubnetID: subnet }],
        networkProfile: { networkPlugin: 'azure', networkPolicy: 'cilium', loadBalancerSku: 'standard' }, apiServerAccessProfile: { enablePrivateCluster: chance(0.7) },
        identityProfile: { kubeletidentity: { resourceId: kubelet } },
      } });
      const vmss = `aks-system-${String(serial).padStart(8, '0')}-vmss`;
      add(sub, `MC_${rg}_${name}`, 'Microsoft.Compute/virtualMachineScaleSets', vmss, { sku: { name: 'Standard_D4s_v5', tier: 'Standard', capacity: 3 }, properties: { orchestrationMode: 'Uniform', virtualMachineProfile: { networkProfile: { networkInterfaceConfigurations: [{ name: 'nic', properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: ref(subnet) } }] } }] } } } });
      for (let i = 0; i < 3; i++) add(sub, `MC_${rg}_${name}`, 'Microsoft.Compute/virtualMachineScaleSets/{0}/virtualMachines', String(i), { tags: null, instanceId: String(i), sku: { name: 'Standard_D4s_v5' }, zones: [String(i + 1)], properties: { latestModelApplied: true, provisioningState: 'Succeeded', osProfile: { computerName: `${vmss}00000${i}`, adminUsername: 'azureuser', adminPassword: null } } }, vmss);
      void acr;
    },
    // Types SpartanAtlas has no special handling for: read and shown like any other.
    unknown(sub, rg, n) {
      const [spelled, properties] = pick([
        ['Microsoft.MadeUp/widgets', { widgetClass: 'standard', capacityUnits: int(1, 8) }],
        ['Microsoft.MadeUp/gadgets', { mode: pick(['active', 'passive']), endpoints: [{ name: 'primary', port: 8443 }] }],
        ['Contoso.Example/pipelines', { stages: int(2, 9), schedule: '0 3 * * *' }],
        ['Microsoft.Quantum/workspaces', { providers: [{ providerId: 'example', providerSku: 'free' }] }],
      ]);
      add(sub, rg, spelled, `x-${n}`, { properties });
    },
    // Left over on purpose: an unattached disk and a public address nothing uses.
    orphan(sub, rg, n) {
      add(sub, rg, 'Microsoft.Compute/disks', `disk-old-${n}`, { sku: { name: 'Premium_LRS' }, properties: { diskSizeGB: 256, diskState: 'Unattached' } });
      if (chance(0.5)) pip(sub, rg, `pip-old-${n}`, serial);
    },
  };
  const MIX = [['vm', 46], ['storage', 14], ['web', 10], ['sql', 8], ['vault', 8], ['unknown', 7], ['aks', 3], ['orphan', 4]];
  const mixTotal = MIX.reduce((a, [, w]) => a + w, 0);
  const pickStamp = () => { let r = rand() * mixTotal; for (const [k, w] of MIX) { r -= w; if (r < 0) return k; } return 'vm'; };

  const fixed = resources.length;
  const budget = count - fixed;
  const big = count >= 500 ? [0.08, 0.05, 0.03].map((share) => Math.round(budget * share)) : [];
  let rgSerial = 0;
  let guard = 0;
  while (!full() && guard++ < count * 4) {
    const sub = subs[1 + (rgSerial % Math.max(1, subCount - 1))] ?? subs[0];
    const target = big.length ? big.shift() : Math.max(3, Math.round(Math.exp(rand() * 3.4) * 2)); // 2 .. ~60, mostly small
    const team = pick(TEAMS);
    const rg = `rg-mf-${team}-${sub.env}-${String(rgSerial++).padStart(4, '0')}`;
    const g = group(sub, rg, { company: 'meridian-fictional', env: sub.env, owner: `${team}-team`, costCenter: `CC-${1000 + (rgSerial % 40) * 10}` });
    g.workTags = { ...g.tags, app: `${team}-${pick(['api', 'web', 'batch', 'etl', 'core'])}`, ...(chance(0.2) ? { criticality: pick(['high', 'medium', 'low']) } : {}) };
    const at = address(sub);
    const start = resources.length;
    // Some resource groups exist and hold nothing: 1 in 40.
    if (rgSerial % 40 === 7) continue;
    while (!full() && resources.length - start < target) {
      serial++;
      stamps[pickStamp()](sub, rg, `${team}-${String(serial).padStart(6, '0')}`, at);
    }
  }
  if (!full()) throw new Error(`could not reach ${count} resources (stopped at ${resources.length})`);

  // ---- governance -----------------------------------------------------------------------
  const top = resources.filter((r) => r.tags); // records of the Resources table (child records carry no tags)
  const some = (n) => { const out = []; const step = Math.max(1, Math.floor(top.length / Math.max(1, n))); for (let i = int(0, step - 1); i < top.length && out.length < n; i += step) out.push(top[i]); return out; };
  const ROLES = { Owner: '8e3af657-a8ff-443c-a75c-2fe8c4bcb635', Contributor: 'b24988ac-6180-42a0-ab88-20f7382dd24c', Reader: 'acdd72a7-3385-48ef-bd42-f606fba81ae7', 'Storage Blob Data Reader': '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1', 'Key Vault Secrets User': '4633458b-17de-408a-b874-0445c86b69e6', AcrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d' };
  const roleNames = Object.keys(ROLES);
  const principalCount = Math.max(6, Math.round(count / 80));
  const principals = [];
  for (let i = 0; i < principalCount; i++) {
    const type = i % 5 === 0 ? 'Group' : i % 5 === 1 ? 'ServicePrincipal' : i % 5 === 2 ? 'ManagedIdentity' : 'User';
    principals.push({ id: guid('cccccccc', i), displayName: type === 'User' ? `Example Person ${i} (fictional)` : type === 'Group' ? `mf-${pick(TEAMS)}-${i}` : `sp-mf-${pick(TEAMS)}-${i}`, type });
  }
  const groupList = [...groups.values()];
  const roleAssignments = [];
  const assign = (scope, sub) => {
    const p = pick(principals);
    const roleName = pick(roleNames);
    roleAssignments.push({ id: `${scope}/${AUTH}/roleAssignments/${guid('eeeeeeee', roleAssignments.length)}`, scope, principalId: p.id, principalType: p.type === 'ManagedIdentity' ? 'ServicePrincipal' : p.type, roleDefinitionId: `/subscriptions/${sub}/${AUTH}/roleDefinitions/${ROLES[roleName]}`, roleName });
  };
  for (const m of managementGroups) assign(m.id, hub.id);
  for (const s of subs) for (let i = 0; i < 4; i++) assign(`/subscriptions/${s.id}`, s.id);
  for (const g of groupList) if (chance(0.5)) assign(g.id, g.subscriptionId);
  for (const r of some(Math.round(count / 40))) assign(r.id, r.subscriptionId);
  // A tenth of the principals are left without a name, as when Microsoft Entra ID cannot read them.
  const namedPrincipals = principals.filter((_, i) => i % 10 !== 9);

  const advisor = some(Math.round(count / 25)).map((r, i) => {
    const category = pick(['Cost', 'Cost', 'Security', 'HighAvailability', 'Performance', 'OperationalExcellence']);
    return { id: `${r.id}/providers/Microsoft.Advisor/recommendations/${guid('dddddddd', i)}`, resourceId: r.id, category, impact: pick(['High', 'Medium', 'Low']), problem: `${category}: review the configuration of this resource (fictional recommendation ${i % 17})`, solution: 'Follow the recommendation in Azure Advisor' };
  });
  const POLICIES = [['mf-require-tags', 'Require a costCenter tag', 'audit'], ['mf-deny-public-ip', 'Deny public IP addresses', 'deny'], ['mf-storage-https', 'Storage accounts should use HTTPS', 'audit'], ['mf-allowed-locations', 'Allowed locations', 'deny'], ['mf-diagnostics', 'Send diagnostics to the central workspace', 'deployIfNotExists']];
  const policy = some(Math.round(count / 15)).map((r, i) => {
    const [name, , action] = POLICIES[i % POLICIES.length];
    return { id: `${r.id}/providers/Microsoft.PolicyInsights/policyStates/latest-${i}`, resourceId: r.id, complianceState: 'NonCompliant', policyAssignmentName: 'mf-baseline', policyAssignmentId: `${mgId('mg-meridian')}/${AUTH}/policyAssignments/mf-baseline`, policyDefinitionName: name, policyDefinitionAction: action };
  });
  const ASSESSMENTS = ['Machines should have vulnerability findings resolved', 'Storage accounts should restrict network access', 'Management ports should be closed on your virtual machines', 'Key vaults should have purge protection enabled', 'SQL servers should have auditing enabled'];
  const security = some(Math.round(count / 20)).map((r, i) => ({ id: `${r.id}/providers/Microsoft.Security/assessments/${guid('ffffffff', i)}`, resourceId: r.id, name: ASSESSMENTS[i % ASSESSMENTS.length], severity: pick(['High', 'Medium', 'Medium', 'Low']), status: 'Unhealthy', description: 'Fictional assessment for the scale inventory.' }));

  const policyAssignments = [
    { id: `${mgId('mg-meridian')}/${AUTH}/policyAssignments/mf-baseline`, name: 'mf-baseline', displayName: 'Meridian baseline', scope: mgId('mg-meridian'), policyDefinitionId: `${mgId('mg-meridian')}/${AUTH}/policySetDefinitions/mf-baseline-set`, enforcementMode: 'Default', definitionKind: 'initiative', notScopes: [mgId('mg-mf-sandbox')] },
    ...subs.map((s, i) => ({ id: `/subscriptions/${s.id}/${AUTH}/policyAssignments/mf-locations`, name: 'mf-locations', displayName: 'Allowed locations', scope: `/subscriptions/${s.id}`, policyDefinitionId: `${mgId('mg-meridian')}/${AUTH}/policyDefinitions/mf-allowed-locations`, enforcementMode: i % 7 === 3 ? 'DoNotEnforce' : 'Default', definitionKind: 'policy', notScopes: [] })),
  ];
  const policyDefinitions = [
    { id: `${mgId('mg-meridian')}/${AUTH}/policySetDefinitions/mf-baseline-set`, name: 'mf-baseline-set', displayName: 'Meridian baseline', kind: 'initiative', policyType: 'Custom', scope: mgId('mg-meridian'), effect: null, effectIsParameter: false, policyCount: POLICIES.length },
    { id: `${mgId('mg-meridian')}/${AUTH}/policyDefinitions/mf-allowed-locations`, name: 'mf-allowed-locations', displayName: 'Allowed locations', kind: 'policy', policyType: 'Custom', scope: mgId('mg-meridian'), effect: 'deny', effectIsParameter: false, policyCount: null },
  ];
  const policyExemptions = groupList.filter((_, i) => i % 50 === 3).map((g, i) => ({ id: `${g.id}/${AUTH}/policyExemptions/mf-waiver-${i}`, name: `mf-waiver-${i}`, displayName: `Waiver ${i}`, scope: g.id, exemptionCategory: i % 2 ? 'Waiver' : 'Mitigated', policyAssignmentId: policyAssignments[0].id, expiresOn: i % 3 ? '2027-06-30T00:00:00Z' : null, policyDefinitionReferenceIds: [] }));
  const secureScores = subs.filter((_, i) => i % 9 !== 8).map((s) => { const current = int(20, 55); return { id: `/subscriptions/${s.id}/providers/Microsoft.Security/secureScores/ascScore`, subscriptionId: s.id, name: 'ascScore', displayName: 'ASC score', current, max: 58, percentage: Math.round((current / 58) * 10000) / 10000, weight: int(50, 400) }; });
  const defenderPlans = subs.flatMap((s) => ['VirtualMachines', 'StorageAccounts', 'SqlServers', 'KeyVaults', 'Containers'].map((name, i) => ({ id: `/subscriptions/${s.id}/providers/Microsoft.Security/pricings/${name}`, subscriptionId: s.id, name, pricingTier: (s.index + i) % 3 ? 'Standard' : 'Free', subPlan: name === 'VirtualMachines' ? 'P2' : null })));
  const roleDefinitions = roleNames.map((roleName) => {
    const all = roleName === 'Owner' || roleName === 'Contributor';
    const actions = all ? ['*'] : roleName === 'Reader' ? ['*/read'] : [];
    const dataActions = all || roleName === 'Reader' ? [] : ['Microsoft.Example/read'];
    return { id: `/providers/Microsoft.Authorization/roleDefinitions/${ROLES[roleName]}`, name: ROLES[roleName], roleName, type: 'BuiltInRole', custom: false, actionCount: actions.length, notActionCount: 0, dataActionCount: dataActions.length, notDataActionCount: 0, hasWildcardAction: actions.some((a) => a.includes('*')), allowsEveryAction: actions.includes('*'), actions, notActions: [], dataActions, notDataActions: [] };
  });
  const locks = groupList.filter((_, i) => i % 25 === 5).map((g, i) => ({ id: `${g.id}/${AUTH}/locks/mf-lock-${i}`, name: `mf-lock-${i}`, subscriptionId: g.subscriptionId, scope: g.id, level: i % 3 ? 'CanNotDelete' : 'ReadOnly' }));

  // ---- cost: November 2026, with six months of history -----------------------------------
  const SERVICE = { 'microsoft.compute/virtualmachines': ['Virtual Machines', 60, 420], 'microsoft.compute/disks': ['Storage', 4, 40], 'microsoft.storage/storageaccounts': ['Storage', 2, 180], 'microsoft.sql/servers/databases': ['SQL Database', 90, 700], 'microsoft.web/serverfarms': ['Azure App Service', 80, 300], 'microsoft.containerservice/managedclusters': ['Azure Kubernetes Service', 70, 75], 'microsoft.network/publicipaddresses': ['Virtual Network', 3, 4], 'microsoft.network/azurefirewalls': ['Azure Firewall', 900, 1400], 'microsoft.keyvault/vaults': ['Key Vault', 0, 6], 'microsoft.network/privateendpoints': ['Virtual Network', 7, 8], 'microsoft.operationalinsights/workspaces': ['Log Analytics', 200, 2400] };
  const costRows = [];
  const subTotal = new Map();
  // The last subscription was not read for cost: it has no rows and no total (never zero).
  const noCost = subs.length > 3 ? subs[subs.length - 1].id : null;
  for (const r of resources) {
    const s = SERVICE[r.type];
    if (!s || r.subscriptionId === noCost) continue;
    const amount = Math.round((s[1] + rand() * (s[2] - s[1])) * 100) / 100;
    costRows.push({ id: r.id.toLowerCase(), subscriptionId: r.subscriptionId, service: s[0], cost: amount, currency: 'USD' });
    subTotal.set(r.subscriptionId, (subTotal.get(r.subscriptionId) ?? 0) + amount);
  }
  costRows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const round2 = (n) => Math.round(n * 100) / 100;
  const costSubs = subs.filter((s) => subTotal.has(s.id)).map((s) => ({ subscriptionId: s.id, scope: 'subscription', currency: 'USD', total: round2(subTotal.get(s.id) * 1.04) }));
  const MONTHS = [['2026-06-01', '2026-06-30'], ['2026-07-01', '2026-07-31'], ['2026-08-01', '2026-08-31'], ['2026-09-01', '2026-09-30'], ['2026-10-01', '2026-10-31'], ['2026-11-01', '2026-11-30']];
  const history = MONTHS.flatMap(([from, to], m) => costSubs.map((s) => ({ from, to, subscriptionId: s.subscriptionId, scope: 'subscription', currency: 'USD', total: m === MONTHS.length - 1 ? s.total : round2(s.total * (0.78 + m * 0.04 + rand() * 0.04)) })));
  const cost = { kind: 'actual', period: { name: 'LastMonth', from: '2026-11-01', to: '2026-11-30' }, subscriptions: costSubs, resources: costRows, history };

  // ---- the later snapshot: a share of the estate changed ---------------------------------
  let outResources = resources;
  if (changed > 0) {
    const change = prng(seed + 7919);
    const share = changed / 100 / 3;
    const kept = [];
    let removed = 0; let modified = 0;
    const referenced = new Set(['microsoft.network/virtualnetworks', 'microsoft.network/networksecuritygroups', 'microsoft.network/routetables']);
    for (const r of resources) {
      const roll = change();
      if (roll < share && !referenced.has(r.type)) { removed++; continue; }
      if (roll < share * 2) {
        modified++;
        const copy = structuredClone(r);
        if (copy.tags) copy.tags = { ...copy.tags, reviewed: '2026-12' };
        if (copy.sku?.name) copy.sku.name = `${copy.sku.name}_v2`; else copy.properties.changeMarker = 'modified in the later snapshot';
        kept.push(copy);
      } else kept.push(r);
    }
    const added = Math.round(count * share);
    for (let i = 0; i < added; i++) {
      const g = groupList[Math.floor(change() * groupList.length)];
      const name = `disk-new-${String(i).padStart(6, '0')}`;
      kept.push({ id: `${g.id}/providers/Microsoft.Compute/disks/${name}`, name, type: 'microsoft.compute/disks', location: g.location, resourceGroup: g.name, subscriptionId: g.subscriptionId, tags: g.tags, sku: { name: 'StandardSSD_LRS' }, properties: { diskSizeGB: 128, diskState: 'Unattached' } });
    }
    outResources = kept;
    void removed; void modified;
  }

  const detailCount = outResources.filter((r) => !r.tags).length;
  const inventory = {
    format: 'spartanatlas.azure-inventory/v1',
    provider: 'azure',
    source: 'fixture',
    note: `Fictional estate of ${count} resources for the invented company Meridian Freight, generated by scripts/make-scale-inventory.mjs (seed ${seed}${changed ? `, ${changed}% changed` : ''}) to measure SpartanAtlas at scale. Every name, ID and address is invented; public IP addresses are from documentation ranges.`,
    scope: { managementGroup: mgId('mg-meridian'), subscriptions: subs.map((s) => ({ id: s.id, name: s.name })) },
    retrievedAt: changed ? '2026-12-05T00:00:00Z' : '2026-12-04T00:00:00Z',
    complete: true,
    containers: {
      managementGroups,
      subscriptions: subs.map((s) => ({ subscriptionId: s.id, name: s.name, state: 'Enabled', managementGroup: mgId(s.mg) })),
      resourceGroups: groupList.map(({ workTags, ...g }) => g),
    },
    resources: outResources,
    governance: { advisor, policy, policySummary: { compliant: count * 4, nonCompliant: policy.length, exempt: policyExemptions.length, other: 0 }, security, securitySummary: { healthy: count, unhealthy: security.length, notApplicable: Math.round(count / 10) }, roleAssignments, principals: namedPrincipals, policyAssignments, policyDefinitions, policyExemptions, secureScores, defenderPlans, roleDefinitions, locks },
    cost,
    sections: {
      resources: { status: 'ok', count: outResources.length - detailCount },
      resourceDetail: { status: 'ok', count: detailCount },
      containers: { status: 'ok', count: managementGroups.length + subs.length + groupList.length },
      advisor: { status: 'ok', count: advisor.length },
      policy: { status: 'ok', count: policy.length },
      security: { status: 'ok', count: security.length },
      roleAssignments: { status: 'ok', count: roleAssignments.length },
      principals: { status: 'ok', count: namedPrincipals.length, message: `${principals.length - namedPrincipals.length} of ${principals.length} principals have no name.` },
      policyAssignments: { status: 'ok', count: policyAssignments.length },
      policyDefinitions: { status: 'ok', count: policyDefinitions.length },
      policyExemptions: policyExemptions.length ? { status: 'ok', count: policyExemptions.length } : { status: 'empty' },
      secureScores: { status: 'ok', count: secureScores.length },
      defenderPlans: { status: 'ok', count: defenderPlans.length },
      roleDefinitions: { status: 'ok', count: roleDefinitions.length },
      locks: locks.length ? { status: 'ok', count: locks.length } : { status: 'empty' },
      cost: noCost ? { status: 'denied', count: costRows.length, message: `Cost was read for ${costSubs.length} of ${subs.length} subscriptions. 1 denied (fictional).` } : { status: 'ok', count: costRows.length },
      costHistory: { status: 'ok', count: history.length },
    },
  };
  return inventory;
}

function main(argv) {
  const arg = (name, fallback) => { const i = argv.indexOf(name); return i === -1 ? fallback : argv[i + 1]; };
  const count = Number(arg('--count'));
  const out = arg('--out');
  if (!count || !out) {
    console.error('Usage: node scripts/make-scale-inventory.mjs --count <n> --out <file.json> [--seed <n>] [--changed <percent>]');
    process.exit(2);
  }
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const target = resolve(out);
  if (count > 2000 && (target + '/').startsWith(repo + '/') && !target.startsWith(resolve(repo, 'out') + '/')) {
    console.error('Refusing to write a large generated inventory into the repository. Choose a folder outside it (or under out/, which Git ignores).');
    process.exit(2);
  }
  const inventory = makeScaleInventory({ count, seed: Number(arg('--seed', 1)), changed: Number(arg('--changed', 0)) });
  mkdirSync(dirname(target), { recursive: true });
  // Compact, like discovery writes it for large estates: one line per resource keeps the file readable enough.
  const { resources, ...rest } = inventory;
  const head = JSON.stringify({ ...rest, resources: [] }, null, 1);
  const marker = '"resources": []';
  const at = head.indexOf(marker);
  writeFileSync(target, `${head.slice(0, at)}"resources": [\n${resources.map((r) => JSON.stringify(r)).join(',\n')}\n ]${head.slice(at + marker.length)}\n`);
  const types = new Set(resources.map((r) => r.type)).size;
  console.log(`Wrote ${target}: ${resources.length} resources, ${inventory.containers.resourceGroups.length} resource groups, ${inventory.containers.subscriptions.length} subscriptions, ${types} resource types.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
