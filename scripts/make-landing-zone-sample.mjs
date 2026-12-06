#!/usr/bin/env node
// Writes examples/azure-landing-zone/inventory.json: a fictional hub-and-spoke landing
// zone for the invented company "Larkspur Health" (prefix "lk"), spread over three
// subscriptions under two management groups.
//
// Everything here is invented. The subscriptions are the sample GUIDs 00000000-...,
// 11111111-... and 22222222-..., public addresses come from the documentation ranges
// (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) and private addresses from 10.x.
// One app setting has a secret-looking name and an obviously fictional value, so the
// reports show how redaction works.
//
// The sample carries a few record types that discovery does not read today (Front Door
// origin groups and origins, private endpoint DNS zone groups, private DNS A records):
// they are here so the mappings for them can be seen. docs/azure-coverage.md says which.
//
// Run: node scripts/make-landing-zone-sample.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DETAIL_TABLES, detailTableOf } from '../src/providers/azure/detail.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'examples', 'azure-landing-zone', 'inventory.json');

const HUB = '00000000-0000-0000-0000-000000000000'; // connectivity
const LZ = '11111111-1111-1111-1111-111111111111'; // application landing zone
const MGMT = '22222222-2222-2222-2222-222222222222'; // management and shared services
const REGION = 'westeurope';
const TENANT = '33333333-3333-3333-3333-333333333333';

const SUBSCRIPTIONS = [
  { id: HUB, name: 'Larkspur Connectivity (fictional)', mg: 'mg-lk-platform' },
  { id: LZ, name: 'Larkspur Patient Portal (fictional)', mg: 'mg-lk-landing-zones' },
  { id: MGMT, name: 'Larkspur Management (fictional)', mg: 'mg-lk-platform' },
];

// Provider and type spelling for resource IDs. {0}, {1} are parent names.
const NS = {
  'microsoft.network/virtualnetworks': 'Microsoft.Network/virtualNetworks',
  'microsoft.network/networkinterfaces': 'Microsoft.Network/networkInterfaces',
  'microsoft.network/networksecuritygroups': 'Microsoft.Network/networkSecurityGroups',
  'microsoft.network/applicationsecuritygroups': 'Microsoft.Network/applicationSecurityGroups',
  'microsoft.network/routetables': 'Microsoft.Network/routeTables',
  'microsoft.network/publicipaddresses': 'Microsoft.Network/publicIPAddresses',
  'microsoft.network/azurefirewalls': 'Microsoft.Network/azureFirewalls',
  'microsoft.network/firewallpolicies': 'Microsoft.Network/firewallPolicies',
  'microsoft.network/bastionhosts': 'Microsoft.Network/bastionHosts',
  'microsoft.network/virtualnetworkgateways': 'Microsoft.Network/virtualNetworkGateways',
  'microsoft.network/localnetworkgateways': 'Microsoft.Network/localNetworkGateways',
  'microsoft.network/connections': 'Microsoft.Network/connections',
  'microsoft.network/expressroutecircuits': 'Microsoft.Network/expressRouteCircuits',
  'microsoft.network/ddosprotectionplans': 'Microsoft.Network/ddosProtectionPlans',
  'microsoft.network/natgateways': 'Microsoft.Network/natGateways',
  'microsoft.network/privatednszones': 'Microsoft.Network/privateDnsZones',
  'microsoft.network/privatednszones/virtualnetworklinks': 'Microsoft.Network/privateDnsZones/{0}/virtualNetworkLinks',
  'microsoft.network/privatednszones/a': 'Microsoft.Network/privateDnsZones/{0}/A',
  'microsoft.network/firewallpolicies/rulecollectiongroups': 'Microsoft.Network/firewallPolicies/{0}/ruleCollectionGroups',
  'microsoft.web/sites/config': 'Microsoft.Web/sites/{0}/config',
  'microsoft.compute/virtualmachinescalesets/virtualmachines': 'Microsoft.Compute/virtualMachineScaleSets/{0}/virtualMachines',
  'microsoft.recoveryservices/vaults/backuppolicies': 'Microsoft.RecoveryServices/vaults/{0}/backupPolicies',
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems': 'Microsoft.RecoveryServices/vaults/{0}/backupFabrics/Azure/protectionContainers/{1}/protectedItems',
  'microsoft.network/privateendpoints': 'Microsoft.Network/privateEndpoints',
  'microsoft.network/privateendpoints/privatednszonegroups': 'Microsoft.Network/privateEndpoints/{0}/privateDnsZoneGroups',
  'microsoft.network/loadbalancers': 'Microsoft.Network/loadBalancers',
  'microsoft.network/applicationgateways': 'Microsoft.Network/applicationGateways',
  'microsoft.network/trafficmanagerprofiles': 'Microsoft.Network/trafficManagerProfiles',
  'microsoft.cdn/profiles': 'Microsoft.Cdn/profiles',
  'microsoft.cdn/profiles/afdendpoints': 'Microsoft.Cdn/profiles/{0}/afdEndpoints',
  'microsoft.cdn/profiles/origingroups': 'Microsoft.Cdn/profiles/{0}/originGroups',
  'microsoft.cdn/profiles/origingroups/origins': 'Microsoft.Cdn/profiles/{0}/originGroups/{1}/origins',
  'microsoft.compute/virtualmachines': 'Microsoft.Compute/virtualMachines',
  'microsoft.compute/disks': 'Microsoft.Compute/disks',
  'microsoft.compute/virtualmachinescalesets': 'Microsoft.Compute/virtualMachineScaleSets',
  'microsoft.web/serverfarms': 'Microsoft.Web/serverfarms',
  'microsoft.web/sites': 'Microsoft.Web/sites',
  'microsoft.containerservice/managedclusters': 'Microsoft.ContainerService/managedClusters',
  'microsoft.containerregistry/registries': 'Microsoft.ContainerRegistry/registries',
  'microsoft.managedidentity/userassignedidentities': 'Microsoft.ManagedIdentity/userAssignedIdentities',
  'microsoft.storage/storageaccounts': 'Microsoft.Storage/storageAccounts',
  'microsoft.sql/servers': 'Microsoft.Sql/servers',
  'microsoft.sql/servers/databases': 'Microsoft.Sql/servers/{0}/databases',
  'microsoft.sql/servers/elasticpools': 'Microsoft.Sql/servers/{0}/elasticPools',
  'microsoft.documentdb/databaseaccounts': 'Microsoft.DocumentDB/databaseAccounts',
  'microsoft.servicebus/namespaces': 'Microsoft.ServiceBus/namespaces',
  'microsoft.keyvault/vaults': 'Microsoft.KeyVault/vaults',
  'microsoft.operationalinsights/workspaces': 'Microsoft.OperationalInsights/workspaces',
  'microsoft.insights/components': 'Microsoft.Insights/components',
  'microsoft.insights/actiongroups': 'Microsoft.Insights/actionGroups',
  'microsoft.insights/metricalerts': 'Microsoft.Insights/metricAlerts',
  'microsoft.recoveryservices/vaults': 'Microsoft.RecoveryServices/vaults',
  'microsoft.hybridcompute/machines': 'Microsoft.HybridCompute/machines',
  'microsoft.cognitiveservices/accounts': 'Microsoft.CognitiveServices/accounts',
  'microsoft.search/searchservices': 'Microsoft.Search/searchServices',
  'microsoft.madeup/widgets': 'Microsoft.MadeUp/widgets',
};

const resources = [];
const groups = new Map();
const ref = (id) => ({ id });

/** The resource ID of (subscription, group, type, name[, parents]). */
function rid(sub, rg, type, name, parents = []) {
  const spelled = NS[type];
  if (!spelled) throw new Error(`no ID spelling for ${type}`);
  const path = spelled.replace(/\{(\d)\}/g, (_, i) => parents[Number(i)]);
  return `/subscriptions/${sub}/resourceGroups/${rg}/providers/${path}/${name}`;
}

function add(sub, rg, type, name, extra = {}, parents = []) {
  const { properties = {}, tags, location = REGION, ...top } = extra;
  if (!groups.has(`${sub}/${rg}`)) groups.set(`${sub}/${rg}`, { id: `/subscriptions/${sub}/resourceGroups/${rg}`, name: rg, subscriptionId: sub, location: REGION, tags: { company: 'larkspur-fictional' } });
  const record = { id: rid(sub, rg, type, name, parents), name, type, location, resourceGroup: rg, subscriptionId: sub, tags: tags ?? { company: 'larkspur-fictional' }, ...top, properties };
  resources.push(record);
  return record.id;
}

const subnetId = (vnetId, name) => `${vnetId}/subnets/${name}`;
const pip = (sub, rg, name, ip, extra = {}) => add(sub, rg, 'microsoft.network/publicipaddresses', name, {
  sku: { name: 'Standard', tier: 'Regional' },
  properties: { ipAddress: ip, publicIPAllocationMethod: 'Static', publicIPAddressVersion: 'IPv4', ...extra },
});
const nic = (sub, rg, name, subnet, ip, extra = {}) => add(sub, rg, 'microsoft.network/networkinterfaces', name, {
  properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: ip, privateIPAllocationMethod: 'Dynamic', primary: true, subnet: ref(subnet), ...(extra.ipConfig ?? {}) } }], ...(extra.properties ?? {}) },
});

// ----------------------------------------------------------------------------- hub
const RG_HUB = 'rg-lk-connectivity';
const RG_DNS = 'rg-lk-private-dns';
// A landing zone keeps the firewall and the hybrid links in resource groups of their own.
const RG_FW = 'rg-lk-firewall';
const RG_HYBRID = 'rg-lk-hybrid';
const RG_BASTION = 'rg-lk-bastion';
const VNET = {
  hub: rid(HUB, RG_HUB, 'microsoft.network/virtualnetworks', 'vnet-lk-hub'),
  app: rid(LZ, 'rg-lk-portal-network', 'microsoft.network/virtualnetworks', 'vnet-lk-portal'),
  data: rid(LZ, 'rg-lk-data-network', 'microsoft.network/virtualnetworks', 'vnet-lk-data'),
  shared: rid(MGMT, 'rg-lk-shared-network', 'microsoft.network/virtualnetworks', 'vnet-lk-shared'),
};
const FIREWALL_IP = '10.100.0.4';

const ddos = add(HUB, RG_HUB, 'microsoft.network/ddosprotectionplans', 'ddos-lk-plan', { properties: {} });
const fwPolicy = add(HUB, RG_FW, 'microsoft.network/firewallpolicies', 'afwp-lk-hub', { properties: { sku: { tier: 'Premium' }, threatIntelMode: 'Deny', dnsSettings: { enableProxy: true } } });
const pipFw = pip(HUB, RG_FW, 'pip-afw-lk-hub', '203.0.113.10');
const pipVpn = pip(HUB, RG_HYBRID, 'pip-vgw-lk-hub', '203.0.113.20');
const pipBastion = pip(HUB, RG_BASTION, 'pip-bas-lk-hub', '203.0.113.30');
const pipNat = pip(HUB, RG_HUB, 'pip-ng-lk-hub', '203.0.113.40');
pip(HUB, RG_HUB, 'pip-lk-reserved', '203.0.113.99'); // attached to nothing: shows the unattached check
const natGateway = add(HUB, RG_HUB, 'microsoft.network/natgateways', 'ng-lk-hub', { sku: { name: 'Standard' }, properties: { idleTimeoutInMinutes: 4, publicIpAddresses: [ref(pipNat)] } });

const nsgHubDns = add(HUB, RG_HUB, 'microsoft.network/networksecuritygroups', 'nsg-lk-hub-dns', { properties: { securityRules: [
  { name: 'allow-dns-from-spokes', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: '*', sourceAddressPrefix: '10.100.0.0/14', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '53' } },
] } });

const peering = (name, remote, extra = {}) => ({ name, properties: { remoteVirtualNetwork: ref(remote), peeringState: 'Connected', peeringSyncLevel: 'FullyInSync', allowVirtualNetworkAccess: true, allowForwardedTraffic: true, allowGatewayTransit: false, useRemoteGateways: false, ...extra } });
const subnet = (vnetId, name, prefix, extra = {}) => ({ id: subnetId(vnetId, name), name, properties: { addressPrefix: prefix, ...extra } });

add(HUB, RG_HUB, 'microsoft.network/virtualnetworks', 'vnet-lk-hub', { properties: {
  addressSpace: { addressPrefixes: ['10.100.0.0/22'] },
  enableDdosProtection: true, ddosProtectionPlan: ref(ddos),
  dhcpOptions: { dnsServers: [FIREWALL_IP] },
  subnets: [
    subnet(VNET.hub, 'AzureFirewallSubnet', '10.100.0.0/26'),
    subnet(VNET.hub, 'GatewaySubnet', '10.100.0.64/26'),
    subnet(VNET.hub, 'AzureBastionSubnet', '10.100.0.128/26'),
    subnet(VNET.hub, 'snet-dns', '10.100.1.0/27', { networkSecurityGroup: ref(nsgHubDns), natGateway: ref(natGateway) }),
  ],
  virtualNetworkPeerings: [
    peering('peer-hub-to-portal', VNET.app, { allowGatewayTransit: true, remoteAddressSpace: { addressPrefixes: ['10.101.0.0/22'] } }),
    peering('peer-hub-to-data', VNET.data, { allowGatewayTransit: true, remoteAddressSpace: { addressPrefixes: ['10.102.0.0/22'] } }),
    peering('peer-hub-to-shared', VNET.shared, { allowGatewayTransit: true, remoteAddressSpace: { addressPrefixes: ['10.103.0.0/22'] } }),
  ],
} });

add(HUB, RG_FW, 'microsoft.network/azurefirewalls', 'afw-lk-hub', { zones: ['1', '2', '3'], properties: {
  sku: { name: 'AZFW_VNet', tier: 'Premium' }, threatIntelMode: 'Deny', firewallPolicy: ref(fwPolicy),
  ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: FIREWALL_IP, subnet: ref(subnetId(VNET.hub, 'AzureFirewallSubnet')), publicIPAddress: ref(pipFw) } }],
} });
add(HUB, RG_BASTION, 'microsoft.network/bastionhosts', 'bas-lk-hub', { sku: { name: 'Standard' }, properties: {
  scaleUnits: 2, ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: ref(subnetId(VNET.hub, 'AzureBastionSubnet')), publicIPAddress: ref(pipBastion) } }],
} });

// Hybrid connectivity: one site-to-site VPN and one ExpressRoute circuit.
const vpnGw = add(HUB, RG_HYBRID, 'microsoft.network/virtualnetworkgateways', 'vgw-lk-hub-vpn', { properties: {
  gatewayType: 'Vpn', vpnType: 'RouteBased', sku: { name: 'VpnGw2AZ', tier: 'VpnGw2AZ' }, activeActive: false, enableBgp: true, bgpSettings: { asn: 65515 },
  ipConfigurations: [{ name: 'default', properties: { subnet: ref(subnetId(VNET.hub, 'GatewaySubnet')), publicIPAddress: ref(pipVpn) } }],
} });
const erGw = add(HUB, RG_HYBRID, 'microsoft.network/virtualnetworkgateways', 'vgw-lk-hub-er', { properties: {
  gatewayType: 'ExpressRoute', sku: { name: 'ErGw1AZ', tier: 'ErGw1AZ' },
  ipConfigurations: [{ name: 'default', properties: { subnet: ref(subnetId(VNET.hub, 'GatewaySubnet')) } }],
} });
const lgw = add(HUB, RG_HYBRID, 'microsoft.network/localnetworkgateways', 'lgw-lk-clinic-north', { properties: {
  gatewayIpAddress: '198.51.100.20', localNetworkAddressSpace: { addressPrefixes: ['192.168.10.0/24', '192.168.11.0/24'] }, bgpSettings: { asn: 65010, bgpPeeringAddress: '192.168.10.1' },
} });
add(HUB, RG_HYBRID, 'microsoft.network/connections', 'cn-lk-clinic-north', { properties: {
  connectionType: 'IPsec', connectionProtocol: 'IKEv2', connectionStatus: 'Connected', enableBgp: true,
  virtualNetworkGateway1: ref(vpnGw), localNetworkGateway2: ref(lgw),
} });
const circuit = add(HUB, RG_HYBRID, 'microsoft.network/expressroutecircuits', 'erc-lk-datacentre', { sku: { name: 'Standard_MeteredData', tier: 'Standard', family: 'MeteredData' }, properties: {
  serviceProviderProperties: { serviceProviderName: 'Example Carrier (fictional)', peeringLocation: 'Amsterdam', bandwidthInMbps: 200 },
  circuitProvisioningState: 'Enabled', serviceProviderProvisioningState: 'Provisioned',
  peerings: [{ name: 'AzurePrivatePeering', properties: { peeringType: 'AzurePrivatePeering', state: 'Enabled', peerASN: 65020, primaryPeerAddressPrefix: '172.16.0.0/30', secondaryPeerAddressPrefix: '172.16.0.4/30', vlanId: 100 } }],
} });
add(HUB, RG_HYBRID, 'microsoft.network/connections', 'cn-lk-datacentre', { properties: {
  connectionType: 'ExpressRoute', connectionStatus: 'Connected', virtualNetworkGateway1: ref(erGw), peer: ref(circuit),
} });

// Private DNS: one zone per private-link service. The spokes send DNS queries to the
// firewall's DNS proxy in the hub (dhcpOptions.dnsServers), so every zone is linked to
// the hub network only; one zone is also linked to the portal network directly.
const ZONES = {
  sql: 'privatelink.database.windows.net',
  cosmos: 'privatelink.documents.azure.com',
  vault: 'privatelink.vaultcore.azure.net',
  bus: 'privatelink.servicebus.windows.net',
  blob: 'privatelink.blob.core.windows.net',
  openai: 'privatelink.openai.azure.com',
};
const zoneId = {};
for (const [key, zone] of Object.entries(ZONES)) {
  const linked = Object.entries(VNET).filter(([spoke]) => spoke === 'hub' || (key === 'blob' && spoke === 'app'));
  zoneId[key] = add(HUB, RG_DNS, 'microsoft.network/privatednszones', zone, { location: 'global', properties: { numberOfRecordSets: 2, numberOfVirtualNetworkLinks: linked.length } });
  for (const [spoke, vnetId] of linked) {
    add(HUB, RG_DNS, 'microsoft.network/privatednszones/virtualnetworklinks', `link-${spoke}`, { location: 'global', properties: { virtualNetwork: ref(vnetId), registrationEnabled: false, virtualNetworkLinkState: 'Completed' } }, [zone]);
  }
}

// ----------------------------------------------------------------------------- spokes: networks
const defaultRoute = (sub, rg, name) => add(sub, rg, 'microsoft.network/routetables', name, { properties: {
  disableBgpRoutePropagation: true,
  routes: [{ name: 'default-via-firewall', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: FIREWALL_IP } }],
} });
const toHub = (name) => [peering(name, VNET.hub, { useRemoteGateways: true, remoteAddressSpace: { addressPrefixes: ['10.100.0.0/22'] } })];

// Spoke 1: the patient portal (application landing zone).
const RG_APPNET = 'rg-lk-portal-network';
const RG_APP = 'rg-lk-portal';
const RG_EDGE = 'rg-lk-portal-edge';
const RG_MON = 'rg-lk-portal-monitoring';
const rtApp = defaultRoute(LZ, RG_APPNET, 'rt-lk-portal');
const asgWeb = add(LZ, RG_APP, 'microsoft.network/applicationsecuritygroups', 'asg-lk-portal-web', { properties: {} });
const nsgAppGw = add(LZ, RG_APPNET, 'microsoft.network/networksecuritygroups', 'nsg-lk-portal-appgw', { properties: { securityRules: [
  { name: 'allow-https-from-internet', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: 'Internet', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '443' } },
  { name: 'allow-gateway-manager', properties: { priority: 110, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: 'GatewayManager', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '65200-65535' } },
] } });
const nsgAks = add(LZ, RG_APPNET, 'microsoft.network/networksecuritygroups', 'nsg-lk-portal-aks', { properties: { securityRules: [
  { name: 'allow-web-from-appgw', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '10.101.0.0/26', sourcePortRange: '*', destinationApplicationSecurityGroups: [ref(asgWeb)], destinationPortRanges: ['80', '443'] } },
  { name: 'deny-all-inbound', properties: { priority: 4096, direction: 'Inbound', access: 'Deny', protocol: '*', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '*' } },
] } });
const nsgPeApp = add(LZ, RG_APPNET, 'microsoft.network/networksecuritygroups', 'nsg-lk-portal-pe', { properties: { securityRules: [] } });
add(LZ, RG_APPNET, 'microsoft.network/virtualnetworks', 'vnet-lk-portal', { properties: {
  addressSpace: { addressPrefixes: ['10.101.0.0/22'] }, dhcpOptions: { dnsServers: [FIREWALL_IP] },
  subnets: [
    subnet(VNET.app, 'snet-appgw', '10.101.0.0/26', { networkSecurityGroup: ref(nsgAppGw) }),
    subnet(VNET.app, 'snet-app-integration', '10.101.0.64/26', { routeTable: ref(rtApp), delegations: [{ name: 'webapp', properties: { serviceName: 'Microsoft.Web/serverFarms' } }], serviceEndpoints: [{ service: 'Microsoft.Storage', locations: [REGION] }] }),
    subnet(VNET.app, 'snet-aks', '10.101.1.0/24', { networkSecurityGroup: ref(nsgAks), routeTable: ref(rtApp) }),
    subnet(VNET.app, 'snet-private-endpoints', '10.101.2.0/27', { networkSecurityGroup: ref(nsgPeApp), privateEndpointNetworkPolicies: 'Enabled' }),
  ],
  virtualNetworkPeerings: toHub('peer-portal-to-hub'),
} });

// Spoke 2: data services, private endpoints only.
const RG_DATANET = 'rg-lk-data-network';
// One resource group per data workload, each with its private endpoint.
const RG_SQL = 'rg-lk-data-sql';
const RG_DOC = 'rg-lk-data-stores';
const RG_MSG = 'rg-lk-data-messaging';
const RG_SEC = 'rg-lk-portal-secrets';
const rtData = defaultRoute(LZ, RG_DATANET, 'rt-lk-data');
const nsgData = add(LZ, RG_DATANET, 'microsoft.network/networksecuritygroups', 'nsg-lk-data-pe', { properties: { securityRules: [
  { name: 'allow-portal-to-data', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '10.101.0.0/22', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRanges: ['443', '1433', '5671'] } },
] } });
add(LZ, RG_DATANET, 'microsoft.network/virtualnetworks', 'vnet-lk-data', { properties: {
  addressSpace: { addressPrefixes: ['10.102.0.0/22'] }, dhcpOptions: { dnsServers: [FIREWALL_IP] },
  subnets: [
    subnet(VNET.data, 'snet-private-endpoints', '10.102.0.0/26', { networkSecurityGroup: ref(nsgData), routeTable: ref(rtData), privateEndpointNetworkPolicies: 'Enabled' }),
    subnet(VNET.data, 'snet-reserved', '10.102.1.0/24'),
  ],
  virtualNetworkPeerings: toHub('peer-data-to-hub'),
} });

// Spoke 3: shared services and management, in the management subscription.
const RG_SHAREDNET = 'rg-lk-shared-network';
const RG_MGMT = 'rg-lk-management';
const RG_AI = 'rg-lk-ai';
const rtShared = defaultRoute(MGMT, RG_SHAREDNET, 'rt-lk-shared');
const nsgJump = add(MGMT, RG_SHAREDNET, 'microsoft.network/networksecuritygroups', 'nsg-lk-shared-jump', { properties: { securityRules: [
  { name: 'allow-rdp-from-bastion', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '10.100.0.128/26', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '3389' } },
  { name: 'allow-ssh-temp', properties: { priority: 200, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '22', description: 'Left over from a migration weekend (fictional).' } },
] } });
add(MGMT, RG_SHAREDNET, 'microsoft.network/virtualnetworks', 'vnet-lk-shared', { properties: {
  addressSpace: { addressPrefixes: ['10.103.0.0/22'] }, dhcpOptions: { dnsServers: [FIREWALL_IP] },
  subnets: [
    subnet(VNET.shared, 'snet-jump', '10.103.0.0/27', { networkSecurityGroup: ref(nsgJump), routeTable: ref(rtShared) }),
    subnet(VNET.shared, 'snet-tools', '10.103.0.32/27', { routeTable: ref(rtShared) }),
    subnet(VNET.shared, 'snet-private-endpoints', '10.103.1.0/27'),
  ],
  virtualNetworkPeerings: toHub('peer-shared-to-hub'),
} });

// ----------------------------------------------------------------------------- management
const workspaceId = '44444444-4444-4444-4444-444444444444';
const workspace = add(MGMT, RG_MGMT, 'microsoft.operationalinsights/workspaces', 'log-lk-central', { properties: { customerId: workspaceId, sku: { name: 'PerGB2018' }, retentionInDays: 90, publicNetworkAccessForIngestion: 'Enabled', publicNetworkAccessForQuery: 'Enabled' } });
const actionGroup = add(MGMT, RG_MGMT, 'microsoft.insights/actiongroups', 'ag-lk-oncall', { location: 'global', properties: { groupShortName: 'lk-oncall', enabled: true, emailReceivers: [{ name: 'on-call', emailAddress: 'oncall@larkspur.example', useCommonAlertSchema: true }] } });
add(MGMT, RG_MGMT, 'microsoft.recoveryservices/vaults', 'rsv-lk-backup', { sku: { name: 'RS0', tier: 'Standard' }, properties: { publicNetworkAccess: 'Enabled', redundancySettings: { standardTierStorageRedundancy: 'GeoRedundant', crossRegionRestore: 'Enabled' }, securitySettings: { softDeleteSettings: { softDeleteState: 'Enabled', softDeleteRetentionPeriodInDays: 14 } } } });

// A jump box behind an internal load balancer, reached through Bastion.
const lbShared = rid(MGMT, RG_MGMT, 'microsoft.network/loadbalancers', 'lbi-lk-tools');
const nicJump = nic(MGMT, RG_MGMT, 'nic-vm-lk-jump-01', subnetId(VNET.shared, 'snet-jump'), '10.103.0.4', { properties: { virtualMachine: ref(rid(MGMT, RG_MGMT, 'microsoft.compute/virtualmachines', 'vm-lk-jump-01')) } });
const nicTools = nic(MGMT, RG_MGMT, 'nic-vm-lk-tools-01', subnetId(VNET.shared, 'snet-tools'), '10.103.0.36', { ipConfig: { loadBalancerBackendAddressPools: [ref(`${lbShared}/backendAddressPools/tools`)] }, properties: { virtualMachine: ref(rid(MGMT, RG_MGMT, 'microsoft.compute/virtualmachines', 'vm-lk-tools-01')) } });
for (const [vm, nicId, size] of [['vm-lk-jump-01', nicJump, 'Standard_B2ms'], ['vm-lk-tools-01', nicTools, 'Standard_D2s_v5']]) {
  const disk = add(MGMT, RG_MGMT, 'microsoft.compute/disks', `disk-${vm}-os`, { sku: { name: 'Premium_LRS' }, managedBy: rid(MGMT, RG_MGMT, 'microsoft.compute/virtualmachines', vm), properties: { diskSizeGB: 127, diskState: 'Attached', osType: 'Windows' } });
  add(MGMT, RG_MGMT, 'microsoft.compute/virtualmachines', vm, { properties: {
    hardwareProfile: { vmSize: size },
    storageProfile: { osDisk: { name: `disk-${vm}-os`, osType: 'Windows', managedDisk: ref(disk) }, imageReference: { publisher: 'MicrosoftWindowsServer', offer: 'WindowsServer', sku: '2022-datacenter-azure-edition', version: 'latest' } },
    osProfile: { computerName: vm, adminUsername: 'lkadmin' },
    networkProfile: { networkInterfaces: [ref(nicId)] },
    extended: { instanceView: { powerState: { code: 'PowerState/running', displayStatus: 'VM running' } } },
  } });
}
add(MGMT, RG_MGMT, 'microsoft.network/loadbalancers', 'lbi-lk-tools', { sku: { name: 'Standard' }, properties: {
  frontendIPConfigurations: [{ name: 'fe-tools', properties: { privateIPAddress: '10.103.0.40', privateIPAllocationMethod: 'Static', subnet: ref(subnetId(VNET.shared, 'snet-tools')) } }],
  backendAddressPools: [{ name: 'tools', id: `${lbShared}/backendAddressPools/tools`, properties: { backendIPConfigurations: [ref(`${nicTools}/ipConfigurations/ipconfig1`)] } }],
  loadBalancingRules: [{ name: 'https', properties: { protocol: 'Tcp', frontendPort: 443, backendPort: 443 } }],
  probes: [{ name: 'https', properties: { protocol: 'Tcp', port: 443 } }],
} });
add(MGMT, 'rg-lk-arc', 'microsoft.hybridcompute/machines', 'srv-lk-clinic-north-01', { kind: 'HCI', properties: {
  osName: 'windows', osType: 'windows', osSku: 'Windows Server 2022 Standard', status: 'Connected', agentVersion: '1.48.02881.1941', machineFqdn: 'srv-clinic-north-01.larkspur.example',
  detectedProperties: { manufacturer: 'Example Hardware (fictional)', model: 'R-200' },
} });

// ----------------------------------------------------------------------------- data spoke: services and private endpoints
const PRINCIPAL = { portal: 'aaaaaaaa-0000-0000-0000-000000000001', func: 'aaaaaaaa-0000-0000-0000-000000000002', kubelet: 'aaaaaaaa-0000-0000-0000-000000000003', uami: 'aaaaaaaa-0000-0000-0000-000000000004', admin: 'aaaaaaaa-0000-0000-0000-000000000005', group: 'aaaaaaaa-0000-0000-0000-000000000006' };

let peCount = 0;
/** A private endpoint to `target` with its network interface, DNS zone group and A record. */
function privateEndpoint(sub, rg, name, subnet, ip, target, groupId, zoneKey, recordName) {
  peCount += 1;
  const peId = rid(sub, rg, 'microsoft.network/privateendpoints', name);
  const nicId = nic(sub, rg, `${name}-nic`, subnet, ip, { properties: { privateEndpoint: ref(peId) } });
  add(sub, rg, 'microsoft.network/privateendpoints', name, { properties: {
    subnet: ref(subnet), networkInterfaces: [ref(nicId)],
    privateLinkServiceConnections: [{ name: `${name}-connection`, properties: { privateLinkServiceId: target, groupIds: [groupId], privateLinkServiceConnectionState: { status: 'Approved', description: 'Auto-approved' } } }],
    customDnsConfigs: [{ fqdn: `${recordName}.${ZONES[zoneKey].replace(/^privatelink\./, '')}`, ipAddresses: [ip] }],
  } });
  add(sub, rg, 'microsoft.network/privateendpoints/privatednszonegroups', 'default', { properties: { privateDnsZoneConfigs: [{ name: 'config', properties: { privateDnsZoneId: zoneId[zoneKey] } }] } }, [name]);
  add(HUB, RG_DNS, 'microsoft.network/privatednszones/a', recordName, { location: 'global', properties: { ttl: 10, fqdn: `${recordName}.${ZONES[zoneKey]}.`, aRecords: [{ ipv4Address: ip }] } }, [ZONES[zoneKey]]);
  return peId;
}
const peConnections = (peId) => [{ name: 'connection', properties: { privateEndpoint: ref(peId), privateLinkServiceConnectionState: { status: 'Approved' } } }];
const PE_DATA = subnetId(VNET.data, 'snet-private-endpoints');

const kvId = rid(LZ, RG_SEC, 'microsoft.keyvault/vaults', 'kv-lk-portal');
const sqlId = rid(LZ, RG_SQL, 'microsoft.sql/servers', 'sql-lk-portal');
const cosmosId = rid(LZ, RG_DOC, 'microsoft.documentdb/databaseaccounts', 'cosmos-lk-portal');
const busId = rid(LZ, RG_MSG, 'microsoft.servicebus/namespaces', 'sb-lk-portal');
const stId = rid(LZ, RG_DOC, 'microsoft.storage/storageaccounts', 'stlkportaldata');
const peKv = privateEndpoint(LZ, RG_SEC, 'pe-kv-lk-portal', PE_DATA, '10.102.0.4', kvId, 'vault', 'vault', 'kv-lk-portal');
const peSql = privateEndpoint(LZ, RG_SQL, 'pe-sql-lk-portal', PE_DATA, '10.102.0.5', sqlId, 'sqlServer', 'sql', 'sql-lk-portal');
const peCosmos = privateEndpoint(LZ, RG_DOC, 'pe-cosmos-lk-portal', PE_DATA, '10.102.0.6', cosmosId, 'Sql', 'cosmos', 'cosmos-lk-portal');
const peBus = privateEndpoint(LZ, RG_MSG, 'pe-sb-lk-portal', PE_DATA, '10.102.0.7', busId, 'namespace', 'bus', 'sb-lk-portal');
const peSt = privateEndpoint(LZ, RG_DOC, 'pe-st-lk-portal', PE_DATA, '10.102.0.8', stId, 'blob', 'blob', 'stlkportaldata');

add(LZ, RG_SEC, 'microsoft.keyvault/vaults', 'kv-lk-portal', { properties: {
  vaultUri: 'https://kv-lk-portal.vault.azure.net/', tenantId: TENANT, sku: { family: 'A', name: 'premium' },
  enableRbacAuthorization: false, enableSoftDelete: true, softDeleteRetentionInDays: 90, enablePurgeProtection: true,
  publicNetworkAccess: 'Disabled', networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', ipRules: [], virtualNetworkRules: [] },
  accessPolicies: [
    { tenantId: TENANT, objectId: PRINCIPAL.portal, permissions: { secrets: ['get', 'list'] } },
    { tenantId: TENANT, objectId: PRINCIPAL.uami, permissions: { secrets: ['get'], keys: ['get', 'wrapKey', 'unwrapKey'] } },
  ],
  privateEndpointConnections: peConnections(peKv),
} });
add(LZ, RG_SQL, 'microsoft.sql/servers', 'sql-lk-portal', { kind: 'v12.0', properties: {
  fullyQualifiedDomainName: 'sql-lk-portal.database.windows.net', version: '12.0', minimalTlsVersion: '1.2', publicNetworkAccess: 'Disabled',
  administrators: { administratorType: 'ActiveDirectory', azureADOnlyAuthentication: true, login: 'lk-sql-admins', principalType: 'Group', sid: PRINCIPAL.group, tenantId: TENANT },
  privateEndpointConnections: peConnections(peSql),
} });
const pool = add(LZ, RG_SQL, 'microsoft.sql/servers/elasticpools', 'pool-lk-portal', { sku: { name: 'GP_Gen5', tier: 'GeneralPurpose', capacity: 4 }, properties: { maxSizeBytes: 107374182400, perDatabaseSettings: { minCapacity: 0, maxCapacity: 2 }, zoneRedundant: true, state: 'Ready' } }, ['sql-lk-portal']);
for (const db of ['sqldb-lk-appointments', 'sqldb-lk-records']) {
  add(LZ, RG_SQL, 'microsoft.sql/servers/databases', db, { sku: { name: 'ElasticPool', tier: 'GeneralPurpose' }, properties: { status: 'Online', collation: 'SQL_Latin1_General_CP1_CI_AS', maxSizeBytes: 34359738368, elasticPoolId: pool, zoneRedundant: true, requestedBackupStorageRedundancy: 'Geo' } }, ['sql-lk-portal']);
}
add(LZ, RG_DOC, 'microsoft.documentdb/databaseaccounts', 'cosmos-lk-portal', { kind: 'GlobalDocumentDB', properties: {
  documentEndpoint: 'https://cosmos-lk-portal.documents.azure.com:443/', databaseAccountOfferType: 'Standard', consistencyPolicy: { defaultConsistencyLevel: 'Session' },
  locations: [{ locationName: 'West Europe', failoverPriority: 0, isZoneRedundant: true }, { locationName: 'North Europe', failoverPriority: 1 }],
  publicNetworkAccess: 'Disabled', isVirtualNetworkFilterEnabled: false, disableLocalAuth: true, ipRules: [], virtualNetworkRules: [],
  privateEndpointConnections: peConnections(peCosmos),
} });
add(LZ, RG_MSG, 'microsoft.servicebus/namespaces', 'sb-lk-portal', { sku: { name: 'Premium', tier: 'Premium', capacity: 1 }, properties: {
  serviceBusEndpoint: 'https://sb-lk-portal.servicebus.windows.net:443/', minimumTlsVersion: '1.2', publicNetworkAccess: 'Disabled', disableLocalAuth: true, zoneRedundant: true,
  privateEndpointConnections: peConnections(peBus),
} });
add(LZ, RG_DOC, 'microsoft.storage/storageaccounts', 'stlkportaldata', { kind: 'StorageV2', sku: { name: 'Standard_GZRS', tier: 'Standard' }, properties: {
  primaryEndpoints: { blob: 'https://stlkportaldata.blob.core.windows.net/', dfs: 'https://stlkportaldata.dfs.core.windows.net/' },
  accessTier: 'Hot', supportsHttpsTrafficOnly: true, minimumTlsVersion: 'TLS1_2', allowBlobPublicAccess: false, allowSharedKeyAccess: false, publicNetworkAccess: 'Disabled',
  networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', ipRules: [], virtualNetworkRules: [] },
  encryption: { keySource: 'Microsoft.Keyvault', keyvaultproperties: { keyname: 'cmk-storage', keyvaulturi: 'https://kv-lk-portal.vault.azure.net' }, identity: { userAssignedIdentity: rid(LZ, RG_APP, 'microsoft.managedidentity/userassignedidentities', 'id-lk-portal') } },
  privateEndpointConnections: peConnections(peSt),
} });

// ----------------------------------------------------------------------------- portal spoke: App Service, AKS, edge
const uami = add(LZ, RG_APP, 'microsoft.managedidentity/userassignedidentities', 'id-lk-portal', { properties: { tenantId: TENANT, principalId: PRINCIPAL.uami, clientId: 'bbbbbbbb-0000-0000-0000-000000000004' } });
const kubeletIdentity = add(LZ, RG_APP, 'microsoft.managedidentity/userassignedidentities', 'id-lk-aks-kubelet', { properties: { tenantId: TENANT, principalId: PRINCIPAL.kubelet, clientId: 'bbbbbbbb-0000-0000-0000-000000000003' } });
const appInsights = add(LZ, RG_MON, 'microsoft.insights/components', 'appi-lk-portal', { kind: 'web', properties: { Application_Type: 'web', WorkspaceResourceId: workspace, IngestionMode: 'LogAnalytics', RetentionInDays: 90, publicNetworkAccessForIngestion: 'Enabled', publicNetworkAccessForQuery: 'Enabled' } });
const plan = add(LZ, RG_APP, 'microsoft.web/serverfarms', 'asp-lk-portal', { kind: 'linux', sku: { name: 'P1v3', tier: 'PremiumV3', capacity: 3 }, properties: { reserved: true, numberOfSites: 2, zoneRedundant: true } });
const INTEGRATION = subnetId(VNET.app, 'snet-app-integration');
const portalApp = add(LZ, RG_APP, 'microsoft.web/sites', 'app-lk-portal', { kind: 'app,linux', identity: { type: 'SystemAssigned, UserAssigned', principalId: PRINCIPAL.portal, tenantId: TENANT, userAssignedIdentities: { [uami]: {} } }, properties: {
  state: 'Running', defaultHostName: 'app-lk-portal.azurewebsites.net', hostNames: ['app-lk-portal.azurewebsites.net', 'portal.larkspur.example'],
  serverFarmId: plan, virtualNetworkSubnetId: INTEGRATION, httpsOnly: true, publicNetworkAccess: 'Enabled', clientCertEnabled: false, keyVaultReferenceIdentity: uami,
  siteConfig: { linuxFxVersion: 'NODE|20-lts', minTlsVersion: '1.2', ftpsState: 'Disabled', vnetRouteAllEnabled: true, appSettings: [
    { name: 'APPLICATIONINSIGHTS_ROLE_NAME', value: 'portal' },
    { name: 'SQL_SERVER', value: 'sql-lk-portal.database.windows.net' },
    { name: 'SESSION_SIGNING_SECRET', value: '@Microsoft.KeyVault(SecretUri=https://kv-lk-portal.vault.azure.net/secrets/session-signing/)' },
    { name: 'LEGACY_API_PASSWORD', value: 'fictional-sample-value-not-a-real-secret' },
  ] },
} });
add(LZ, RG_APP, 'microsoft.web/sites', 'func-lk-reminders', { kind: 'functionapp,linux', identity: { type: 'SystemAssigned', principalId: PRINCIPAL.func, tenantId: TENANT }, properties: {
  state: 'Running', defaultHostName: 'func-lk-reminders.azurewebsites.net', hostNames: ['func-lk-reminders.azurewebsites.net'],
  serverFarmId: plan, virtualNetworkSubnetId: INTEGRATION, httpsOnly: false, publicNetworkAccess: 'Enabled',
  siteConfig: { linuxFxVersion: 'PYTHON|3.11', minTlsVersion: '1.2', ftpsState: 'FtpsOnly', appSettings: [
    { name: 'AzureWebJobsStorage__accountName', value: 'stlkportalfunc' },
    { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' },
    { name: 'ServiceBusConnection__fullyQualifiedNamespace', value: 'sb-lk-portal.servicebus.windows.net' },
  ] },
} });
add(LZ, RG_APP, 'microsoft.storage/storageaccounts', 'stlkportalfunc', { kind: 'StorageV2', sku: { name: 'Standard_LRS', tier: 'Standard' }, properties: {
  primaryEndpoints: { blob: 'https://stlkportalfunc.blob.core.windows.net/' }, supportsHttpsTrafficOnly: true, minimumTlsVersion: 'TLS1_2', allowBlobPublicAccess: false, publicNetworkAccess: 'Enabled',
  networkAcls: { defaultAction: 'Allow', bypass: 'AzureServices', ipRules: [], virtualNetworkRules: [] },
} });

const acr = add(LZ, RG_APP, 'microsoft.containerregistry/registries', 'crlkportal', { sku: { name: 'Premium', tier: 'Premium' }, properties: { loginServer: 'crlkportal.azurecr.io', adminUserEnabled: false, publicNetworkAccess: 'Enabled', zoneRedundancy: 'Enabled', anonymousPullEnabled: false } });
const NODE_RG = 'MC_rg-lk-portal_aks-lk-portal_westeurope';
const aksLb = rid(LZ, NODE_RG, 'microsoft.network/loadbalancers', 'kubernetes-internal');
const pipAksOut = pip(LZ, NODE_RG, 'pip-aks-lk-portal-outbound', '203.0.113.60');
add(LZ, RG_APP, 'microsoft.containerservice/managedclusters', 'aks-lk-portal', { sku: { name: 'Base', tier: 'Standard' }, identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-0000-0000-0000-000000000007', tenantId: TENANT }, properties: {
  kubernetesVersion: '1.30.6', dnsPrefix: 'aks-lk-portal', nodeResourceGroup: NODE_RG, disableLocalAccounts: true, enableRBAC: true,
  aadProfile: { managed: true, enableAzureRBAC: true, tenantID: TENANT },
  agentPoolProfiles: [
    { name: 'system', count: 3, vmSize: 'Standard_D4s_v5', mode: 'System', osType: 'Linux', vnetSubnetID: subnetId(VNET.app, 'snet-aks'), availabilityZones: ['1', '2', '3'] },
    { name: 'apps', count: 4, vmSize: 'Standard_D8s_v5', mode: 'User', osType: 'Linux', vnetSubnetID: subnetId(VNET.app, 'snet-aks'), enableAutoScaling: true, minCount: 3, maxCount: 9 },
  ],
  networkProfile: { networkPlugin: 'azure', networkPluginMode: 'overlay', networkPolicy: 'cilium', outboundType: 'userDefinedRouting', loadBalancerSku: 'standard', loadBalancerProfile: { effectiveOutboundIPs: [ref(pipAksOut)] } },
  apiServerAccessProfile: { enablePrivateCluster: true },
  identityProfile: { kubeletidentity: { resourceId: kubeletIdentity, clientId: 'bbbbbbbb-0000-0000-0000-000000000003', objectId: PRINCIPAL.kubelet } },
} });
for (const poolName of ['system', 'apps']) {
  add(LZ, NODE_RG, 'microsoft.compute/virtualmachinescalesets', `aks-${poolName}-12345678-vmss`, { sku: { name: poolName === 'system' ? 'Standard_D4s_v5' : 'Standard_D8s_v5', capacity: poolName === 'system' ? 3 : 4 }, zones: ['1', '2', '3'], tags: { 'aks-managed-poolName': poolName, company: 'larkspur-fictional' }, properties: {
    orchestrationMode: 'Uniform', upgradePolicy: { mode: 'Manual' },
    virtualMachineProfile: { networkProfile: { networkInterfaceConfigurations: [{ name: `aks-${poolName}`, properties: { primary: true, ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: ref(subnetId(VNET.app, 'snet-aks')), loadBalancerBackendAddressPools: [ref(`${aksLb}/backendAddressPools/kubernetes`)], applicationSecurityGroups: poolName === 'apps' ? [ref(asgWeb)] : [] } }] } }] } },
  } });
}
add(LZ, NODE_RG, 'microsoft.network/loadbalancers', 'kubernetes-internal', { sku: { name: 'Standard' }, properties: {
  frontendIPConfigurations: [{ name: 'ingress', properties: { privateIPAddress: '10.101.1.250', privateIPAllocationMethod: 'Static', subnet: ref(subnetId(VNET.app, 'snet-aks')) } }],
  backendAddressPools: [{ name: 'kubernetes', id: `${aksLb}/backendAddressPools/kubernetes`, properties: { backendIPConfigurations: [ref(`${rid(LZ, NODE_RG, 'microsoft.compute/virtualmachinescalesets', 'aks-apps-12345678-vmss')}/virtualMachines/0/networkInterfaces/aks-apps/ipConfigurations/ipconfig1`)] } }],
  loadBalancingRules: [{ name: 'https', properties: { protocol: 'Tcp', frontendPort: 443, backendPort: 443 } }],
} });

// Application Gateway in front of the portal and the cluster's ingress.
const pipAppGw = pip(LZ, RG_EDGE, 'pip-agw-lk-portal', '203.0.113.50', { dnsSettings: { domainNameLabel: 'agw-lk-portal', fqdn: 'agw-lk-portal.westeurope.cloudapp.azure.com' }, ddosSettings: { protectionMode: 'VirtualNetworkInherited' } });
add(LZ, RG_EDGE, 'microsoft.network/applicationgateways', 'agw-lk-portal', { zones: ['1', '2', '3'], properties: {
  sku: { name: 'WAF_v2', tier: 'WAF_v2' }, autoscaleConfiguration: { minCapacity: 2, maxCapacity: 10 },
  gatewayIPConfigurations: [{ name: 'gateway', properties: { subnet: ref(subnetId(VNET.app, 'snet-appgw')) } }],
  frontendIPConfigurations: [{ name: 'public', properties: { publicIPAddress: ref(pipAppGw) } }],
  frontendPorts: [{ name: 'https', properties: { port: 443 } }],
  httpListeners: [{ name: 'portal-https', properties: { protocol: 'Https', hostName: 'portal.larkspur.example' } }, { name: 'api-https', properties: { protocol: 'Https', hostName: 'api.larkspur.example' } }],
  backendAddressPools: [
    { name: 'portal-app', properties: { backendAddresses: [{ fqdn: 'app-lk-portal.azurewebsites.net' }] } },
    { name: 'cluster-ingress', properties: { backendAddresses: [{ ipAddress: '10.101.1.250' }] } },
  ],
  webApplicationFirewallConfiguration: { enabled: true, firewallMode: 'Prevention', ruleSetType: 'OWASP', ruleSetVersion: '3.2' },
} });

// Front Door (Standard/Premium) and Traffic Manager at the edge.
const afd = add(LZ, RG_EDGE, 'microsoft.cdn/profiles', 'afd-lk-portal', { location: 'global', sku: { name: 'Premium_AzureFrontDoor' }, properties: { frontDoorId: '55555555-5555-5555-5555-555555555555', originResponseTimeoutSeconds: 60 } });
add(LZ, RG_EDGE, 'microsoft.cdn/profiles/afdendpoints', 'portal', { location: 'global', properties: { hostName: 'portal-lk-a1b2c3d4.z01.azurefd.net', enabledState: 'Enabled' } }, ['afd-lk-portal']);
add(LZ, RG_EDGE, 'microsoft.cdn/profiles/origingroups', 'og-portal', { location: 'global', properties: { healthProbeSettings: { probePath: '/healthz', probeProtocol: 'Https', probeIntervalInSeconds: 30 }, sessionAffinityState: 'Disabled' } }, ['afd-lk-portal']);
add(LZ, RG_EDGE, 'microsoft.cdn/profiles/origingroups/origins', 'origin-appgw', { location: 'global', properties: { hostName: 'agw-lk-portal.westeurope.cloudapp.azure.com', httpsPort: 443, priority: 1, weight: 1000, enabledState: 'Enabled' } }, ['afd-lk-portal', 'og-portal']);
add(LZ, RG_EDGE, 'microsoft.cdn/profiles/origingroups/origins', 'origin-static', { location: 'global', properties: { hostName: 'stlkportaldata.blob.core.windows.net', azureOrigin: ref(stId), httpsPort: 443, priority: 2, weight: 1000, enabledState: 'Enabled' } }, ['afd-lk-portal', 'og-portal']);
add(LZ, RG_EDGE, 'microsoft.network/trafficmanagerprofiles', 'tm-lk-status', { location: 'global', properties: {
  profileStatus: 'Enabled', trafficRoutingMethod: 'Priority', dnsConfig: { relativeName: 'lk-status', fqdn: 'lk-status.trafficmanager.net', ttl: 60 },
  monitorConfig: { protocol: 'HTTPS', port: 443, path: '/healthz' },
  endpoints: [
    { name: 'portal', type: 'Microsoft.Network/trafficManagerProfiles/azureEndpoints', properties: { targetResourceId: portalApp, target: 'app-lk-portal.azurewebsites.net', endpointStatus: 'Enabled', priority: 1 } },
    { name: 'status-page', type: 'Microsoft.Network/trafficManagerProfiles/externalEndpoints', properties: { target: 'status.larkspur.example', endpointStatus: 'Enabled', priority: 2 } },
  ],
} });
add(LZ, RG_MON, 'microsoft.insights/metricalerts', 'alert-lk-portal-5xx', { location: 'global', properties: { enabled: true, severity: 2, scopes: [portalApp], evaluationFrequency: 'PT1M', windowSize: 'PT5M', description: 'Server errors on the portal.', actions: [{ actionGroupId: actionGroup }] } });

// ----------------------------------------------------------------------------- AI services (management subscription)
const openAiId = rid(MGMT, RG_AI, 'microsoft.cognitiveservices/accounts', 'oai-lk-assist');
const peOpenAi = privateEndpoint(MGMT, RG_AI, 'pe-oai-lk-assist', subnetId(VNET.shared, 'snet-private-endpoints'), '10.103.1.4', openAiId, 'account', 'openai', 'oai-lk-assist');
add(MGMT, RG_AI, 'microsoft.cognitiveservices/accounts', 'oai-lk-assist', { kind: 'OpenAI', sku: { name: 'S0' }, identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-0000-0000-0000-000000000008', tenantId: TENANT }, properties: {
  endpoint: 'https://oai-lk-assist.openai.azure.com/', customSubDomainName: 'oai-lk-assist', publicNetworkAccess: 'Disabled', disableLocalAuth: true,
  networkAcls: { defaultAction: 'Deny', ipRules: [], virtualNetworkRules: [] },
  privateEndpointConnections: peConnections(peOpenAi),
} });
add(MGMT, RG_AI, 'microsoft.search/searchservices', 'srch-lk-assist', { sku: { name: 'standard' }, properties: { replicaCount: 2, partitionCount: 1, hostingMode: 'default', publicNetworkAccess: 'enabled' } });
// A type SpartanAtlas has no catalogue entry for: it is still listed, drawn and reported.
add(MGMT, RG_AI, 'microsoft.madeup/widgets', 'widget-lk-sample', { properties: { note: 'An invented resource type, to show how an unrecognised type is handled.' } });

// ----------------------------------------------------------------------------- containers, governance, inventory
const mg = (name) => `/providers/Microsoft.Management/managementGroups/${name}`;
const managementGroups = [
  { id: mg('mg-larkspur'), name: 'mg-larkspur', displayName: 'Larkspur Health (fictional)', parent: null },
  { id: mg('mg-lk-platform'), name: 'mg-lk-platform', displayName: 'Platform', parent: mg('mg-larkspur') },
  { id: mg('mg-lk-landing-zones'), name: 'mg-lk-landing-zones', displayName: 'Landing zones', parent: mg('mg-larkspur') },
];
const roleDef = (sub, guid) => `/subscriptions/${sub}/providers/Microsoft.Authorization/roleDefinitions/${guid}`;
const assignment = (n, scope, principalId, principalType, roleName, roleGuid, sub = LZ) => ({
  id: `${scope}/providers/Microsoft.Authorization/roleAssignments/eeeeeeee-0000-0000-0000-00000000000${n}`,
  scope, principalId, principalType, roleDefinitionId: roleDef(sub, roleGuid), roleName,
});
const roleAssignments = [
  assignment(1, acr, PRINCIPAL.kubelet, 'ServicePrincipal', 'AcrPull', '7f951dda-4ed3-4680-a7ca-43fe172d538d'),
  assignment(2, `/subscriptions/${LZ}`, PRINCIPAL.admin, 'User', 'Owner', '8e3af657-a8ff-443c-a75c-2fe8c4bcb635'),
  assignment(3, mg('mg-lk-platform'), PRINCIPAL.group, 'Group', 'Reader', 'acdd72a7-3385-48ef-bd42-f606fba81ae7', HUB),
  assignment(4, sqlId, PRINCIPAL.portal, 'ServicePrincipal', 'SQL DB Contributor', '9b7fa17d-e63e-47b0-bb0a-15c516ac86ec'),
];
const principals = [
  { id: PRINCIPAL.admin, displayName: 'Avery Example (fictional)', type: 'User' },
  { id: PRINCIPAL.group, displayName: 'lk-platform-readers', type: 'Group' },
];

// Calls that Application Insights recorded in one day (-RuntimeDependencies). A target is a
// name, never a resource ID: the adapter ties it to a resource only by an exact host name.
const PERIOD = { from: '2026-12-04T00:00:00Z', to: '2026-12-05T00:00:00Z' };
const dependency = (target, type, calls) => ({ source: appInsights, target, type, calls, ...PERIOD });
const runtime = {
  period: PERIOD,
  dependencies: [
    dependency('api.pharmacy-partner.example', 'HTTP', 412), // nothing in the inventory answers to this name
    dependency('cosmos-lk-portal.documents.azure.com', 'Azure DocumentDB', 9120),
    dependency('kv-lk-portal.vault.azure.net', 'HTTP', 96),
    dependency('sb-lk-portal.servicebus.windows.net', 'Azure Service Bus', 3310),
    dependency('sql-lk-portal.database.windows.net | sqldb-lk-appointments', 'SQL', 18400),
    dependency('sql-lk-portal.database.windows.net | sqldb-lk-records', 'SQL', null), // Azure returned no number
    dependency('stlkportaldata.blob.core.windows.net', 'Azure blob', 2750),
  ],
};

// ---- Child and instance records, as discovery's -ResourceDetail adds them --------------------
// (The private DNS record sets above are such records too.) Values that could be secrets
// are written as null by discovery, with the property name kept.
add(HUB, RG_FW, 'microsoft.network/firewallpolicies/rulecollectiongroups', 'DefaultNetworkRuleCollectionGroup', { properties: { priority: 200, ruleCollections: [
  { name: 'allow-spokes-to-shared', priority: 100, ruleCollectionType: 'FirewallPolicyFilterRuleCollection', action: { type: 'Allow' }, rules: [
    { ruleType: 'NetworkRule', name: 'dns', ipProtocols: ['UDP'], sourceAddresses: ['10.101.0.0/16', '10.102.0.0/16'], destinationAddresses: ['10.103.0.0/16'], destinationPorts: ['53'] },
    { ruleType: 'NetworkRule', name: 'https', ipProtocols: ['TCP'], sourceAddresses: ['10.101.0.0/16'], destinationAddresses: ['10.102.0.0/16'], destinationPorts: ['443'] }] },
  { name: 'deny-internet-rdp', priority: 200, ruleCollectionType: 'FirewallPolicyFilterRuleCollection', action: { type: 'Deny' }, rules: [
    { ruleType: 'NetworkRule', name: 'rdp', ipProtocols: ['TCP'], sourceAddresses: ['*'], destinationAddresses: ['*'], destinationPorts: ['3389'] }] }] } }, ['afwp-lk-hub']);
add(LZ, RG_APP, 'microsoft.web/sites/config', 'web', { properties: { minTlsVersion: '1.2', scmMinTlsVersion: '1.2', ftpsState: 'Disabled', linuxFxVersion: 'NODE|22-lts', http20Enabled: true, alwaysOn: true, remoteDebuggingEnabled: false, vnetRouteAllEnabled: true, publishingUsername: null, appSettings: null, connectionStrings: null } }, ['app-lk-portal']);
for (const [i, zone] of [[0, '1'], [1, '2']]) add(LZ, NODE_RG, 'microsoft.compute/virtualmachinescalesets/virtualmachines', String(i), { instanceId: String(i), sku: { name: 'Standard_D4s_v5' }, zones: [zone], properties: { latestModelApplied: true, provisioningState: 'Succeeded', hardwareProfile: { vmSize: 'Standard_D4s_v5' }, osProfile: { computerName: `aks-system-12345678-vmss00000${i}`, adminUsername: 'azureuser', adminPassword: null } } }, ['aks-system-12345678-vmss']);
const backupPolicy = add(MGMT, RG_MGMT, 'microsoft.recoveryservices/vaults/backuppolicies', 'DailyPolicy', { properties: { backupManagementType: 'AzureIaasVM' } }, ['rsv-lk-backup']);
for (const vm of ['vm-lk-jump-01', 'vm-lk-tools-01']) add(MGMT, RG_MGMT, 'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems', `VM;iaasvmcontainerv2;${RG_MGMT};${vm}`, { properties: { protectedItemType: 'Microsoft.Compute/virtualMachines', friendlyName: vm, sourceResourceId: rid(MGMT, RG_MGMT, 'microsoft.compute/virtualmachines', vm), policyId: backupPolicy, protectionState: 'Protected', lastBackupStatus: 'Completed', lastBackupTime: '2026-12-04T23:10:00Z' } }, ['rsv-lk-backup', `IaasVMContainer;iaasvmcontainerv2;${RG_MGMT};${vm}`]);
// Child records carry no tags of their own; how many each table added is said in sections.resourceDetail.
const detailTables = Object.fromEntries(Object.keys(DETAIL_TABLES).map((t) => [t, 0]));
for (const r of resources) { const t = detailTableOf(r.type); if (t) { delete r.tags; detailTables[t]++; } }
const detailCount = Object.values(detailTables).reduce((a, b) => a + b, 0);

const resourceGroups = [...groups.values()];
const inventory = {
  format: 'spartanatlas.azure-inventory/v1',
  provider: 'azure',
  source: 'fixture',
  note: 'Fictional hub-and-spoke landing zone for the invented company Larkspur Health. Every name, ID and address is invented for the SpartanAtlas sample; public IP addresses are from documentation ranges. Generated by scripts/make-landing-zone-sample.mjs.',
  scope: { managementGroup: mg('mg-larkspur'), subscriptions: SUBSCRIPTIONS.map((s) => ({ id: s.id, name: s.name })) },
  retrievedAt: '2026-12-05T00:00:00Z',
  containers: {
    managementGroups,
    subscriptions: SUBSCRIPTIONS.map((s) => ({ subscriptionId: s.id, name: s.name, state: 'Enabled', managementGroup: mg(s.mg) })),
    resourceGroups,
  },
  resources,
  governance: { advisor: [], policy: [], security: [], roleAssignments, principals },
  runtime,
  sections: {
    resources: { status: 'ok', count: resources.length - detailCount },
    resourceDetail: { status: 'ok', count: detailCount, tables: Object.fromEntries(Object.entries(detailTables).map(([t, n]) => [t, n ? { status: 'ok', count: n } : { status: 'empty' }])) },
    containers: { status: 'ok', count: managementGroups.length + SUBSCRIPTIONS.length + resourceGroups.length },
    advisor: { status: 'empty', count: 0 },
    policy: { status: 'empty', count: 0 },
    security: { status: 'empty', count: 0 },
    roleAssignments: { status: 'ok', count: roleAssignments.length },
    principals: { status: 'ok', count: principals.length },
    runtime: { status: 'ok', count: runtime.dependencies.length },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(inventory, null, 2) + '\n');
const bySub = {};
for (const r of resources) bySub[r.subscriptionId] = (bySub[r.subscriptionId] ?? 0) + 1;
console.log(`Wrote ${OUT.slice(ROOT.length + 1)}: ${resources.length} resources, ${resourceGroups.length} resource groups, ${peCount} private endpoints.`);
for (const s of SUBSCRIPTIONS) console.log(`  ${s.name}: ${bySub[s.id] ?? 0}`);
