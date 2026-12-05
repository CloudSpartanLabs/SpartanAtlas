#!/usr/bin/env node
// Writes examples/azure-enterprise/inventory.json: a fictional enterprise landing zone
// for the invented company "Meridian Freight" (prefix "mf").
//
// Everything here is invented. The subscription is the all-zeros sample subscription,
// public addresses come from the documentation ranges (192.0.2.0/24, 198.51.100.0/24,
// 203.0.113.0/24) and private addresses from 10.x. A few properties have secret-looking
// names and obviously fictional values, so the report shows how redaction works.
//
// Run: node scripts/make-enterprise-sample.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'examples', 'azure-enterprise', 'inventory.json');

const SUB = '00000000-0000-0000-0000-000000000000';
const PRIMARY = 'westus3';
const DR = 'eastus2';

const resources = [];
const ref = (id) => ({ id });

// Provider namespace and resource type segments for each lower-case type.
const NS = {
  'microsoft.compute/virtualmachines': 'Microsoft.Compute/virtualMachines',
  'microsoft.compute/virtualmachines/extensions': 'Microsoft.Compute/virtualMachines/{0}/extensions',
  'microsoft.compute/disks': 'Microsoft.Compute/disks',
  'microsoft.compute/snapshots': 'Microsoft.Compute/snapshots',
  'microsoft.compute/restorepointcollections': 'Microsoft.Compute/restorePointCollections',
  'microsoft.compute/sshpublickeys': 'Microsoft.Compute/sshPublicKeys',
  'microsoft.compute/virtualmachinescalesets': 'Microsoft.Compute/virtualMachineScaleSets',
  'microsoft.network/networkinterfaces': 'Microsoft.Network/networkInterfaces',
  'microsoft.network/virtualnetworks': 'Microsoft.Network/virtualNetworks',
  'microsoft.network/networksecuritygroups': 'Microsoft.Network/networkSecurityGroups',
  'microsoft.network/applicationsecuritygroups': 'Microsoft.Network/applicationSecurityGroups',
  'microsoft.network/publicipaddresses': 'Microsoft.Network/publicIPAddresses',
  'microsoft.network/loadbalancers': 'Microsoft.Network/loadBalancers',
  'microsoft.network/applicationgateways': 'Microsoft.Network/applicationGateways',
  'microsoft.network/applicationgatewaywebapplicationfirewallpolicies': 'Microsoft.Network/ApplicationGatewayWebApplicationFirewallPolicies',
  'microsoft.network/azurefirewalls': 'Microsoft.Network/azureFirewalls',
  'microsoft.network/firewallpolicies': 'Microsoft.Network/firewallPolicies',
  'microsoft.network/bastionhosts': 'Microsoft.Network/bastionHosts',
  'microsoft.network/virtualnetworkgateways': 'Microsoft.Network/virtualNetworkGateways',
  'microsoft.network/localnetworkgateways': 'Microsoft.Network/localNetworkGateways',
  'microsoft.network/connections': 'Microsoft.Network/connections',
  'microsoft.network/routetables': 'Microsoft.Network/routeTables',
  'microsoft.network/ddosprotectionplans': 'Microsoft.Network/ddosProtectionPlans',
  'microsoft.network/privatednszones': 'Microsoft.Network/privateDnsZones',
  'microsoft.network/privateendpoints': 'Microsoft.Network/privateEndpoints',
  'microsoft.network/networkwatchers': 'Microsoft.Network/networkWatchers',
  'microsoft.storage/storageaccounts': 'Microsoft.Storage/storageAccounts',
  'microsoft.sql/servers': 'Microsoft.Sql/servers',
  'microsoft.sql/servers/databases': 'Microsoft.Sql/servers/{0}/databases',
  'microsoft.documentdb/databaseaccounts': 'Microsoft.DocumentDB/databaseAccounts',
  'microsoft.servicebus/namespaces': 'Microsoft.ServiceBus/namespaces',
  'microsoft.eventhub/namespaces': 'Microsoft.EventHub/namespaces',
  'microsoft.apimanagement/service': 'Microsoft.ApiManagement/service',
  'microsoft.keyvault/vaults': 'Microsoft.KeyVault/vaults',
  'microsoft.operationalinsights/workspaces': 'Microsoft.OperationalInsights/workspaces',
  'microsoft.operationsmanagement/solutions': 'Microsoft.OperationsManagement/solutions',
  'microsoft.automation/automationaccounts': 'Microsoft.Automation/automationAccounts',
  'microsoft.recoveryservices/vaults': 'Microsoft.RecoveryServices/vaults',
  'microsoft.insights/datacollectionrules': 'Microsoft.Insights/dataCollectionRules',
  'microsoft.maintenance/maintenanceconfigurations': 'Microsoft.Maintenance/maintenanceConfigurations',
  'microsoft.managedidentity/userassignedidentities': 'Microsoft.ManagedIdentity/userAssignedIdentities',
  'microsoft.aad/domainservices': 'Microsoft.AAD/domainServices',
  'microsoft.hybridcompute/machines': 'Microsoft.HybridCompute/machines',
  'microsoft.hybridcompute/machines/extensions': 'Microsoft.HybridCompute/machines/{0}/extensions',
  'microsoft.azurearcdata/sqlserverinstances': 'Microsoft.AzureArcData/sqlServerInstances',
  'microsoft.azurearcdata/sqlserverinstances/databases': 'Microsoft.AzureArcData/sqlServerInstances/{0}/databases',
  'microsoft.cognitiveservices/accounts': 'Microsoft.CognitiveServices/accounts',
  'microsoft.cognitiveservices/accounts/projects': 'Microsoft.CognitiveServices/accounts/{0}/projects',
  'microsoft.maps/accounts': 'Microsoft.Maps/accounts',
  'microsoft.web/staticsites': 'Microsoft.Web/staticSites',
};

/** ARM ID for a resource; a child name is "parent/child". */
function idOf(rg, type, name) {
  const pattern = NS[type];
  if (!pattern) throw new Error(`no namespace for ${type}`);
  const [parent, child] = name.split('/');
  const path = child ? `${pattern.replace('{0}', parent)}/${child}` : `${pattern}/${name}`;
  return `/subscriptions/${SUB}/resourceGroups/${rg}/providers/${path}`;
}

const tagsFor = (rg, extra = {}) => ({ ...GROUP_TAGS[rg], ...extra });

/** Add one resource record and return its ID. */
function add(rg, type, name, { location = GROUP_REGION[rg] ?? PRIMARY, properties = {}, tags, ...rest } = {}) {
  const id = idOf(rg, type, name);
  resources.push({
    id,
    name,
    type,
    location,
    resourceGroup: rg,
    subscriptionId: SUB,
    ...rest,
    tags: tags ?? tagsFor(rg),
    properties: { provisioningState: 'Succeeded', ...properties },
  });
  return id;
}

// ---------------------------------------------------------------------------
// Resource groups: one region each, and the tags every resource in it carries.

const RG = {
  hub: 'rg-mf-connectivity-hub',
  perimeter: 'rg-mf-hub-perimeter',
  hybrid: 'rg-mf-hybrid-connectivity',
  identity: 'rg-mf-identity',
  shared: 'rg-mf-shared-services',
  security: 'rg-mf-security',
  prodNet: 'rg-mf-prod-network-wus3',
  web: 'rg-mf-prod-web-wus3',
  app: 'rg-mf-prod-app-wus3',
  data: 'rg-mf-prod-data-wus3',
  integration: 'rg-mf-prod-integration',
  dr: 'rg-mf-dr-eastus2',
  dev: 'rg-mf-dev-test',
  arc: 'rg-mf-branch-arc',
  ai: 'rg-mf-ai',
  static: 'rg-mf-web-static',
};

const GROUP_REGION = { [RG.dr]: DR };

const base = (env, costCenter, owner, dataClassification, workload) => ({ env, costCenter, owner, dataClassification, workload });
const GROUP_TAGS = {
  [RG.hub]: base('prod', 'CC-1100', 'network-platform', 'internal', 'connectivity'),
  [RG.perimeter]: base('prod', 'CC-1200', 'network-security', 'internal', 'connectivity'),
  [RG.hybrid]: base('prod', 'CC-1100', 'network-platform', 'internal', 'branch-connectivity'),
  [RG.identity]: base('prod', 'CC-1100', 'identity-platform', 'confidential', 'identity'),
  [RG.shared]: base('prod', 'CC-1100', 'cloud-operations', 'internal', 'shared-services'),
  [RG.security]: base('prod', 'CC-1200', 'security-operations', 'internal', 'security'),
  [RG.prodNet]: base('prod', 'CC-1100', 'network-platform', 'internal', 'freight-portal'),
  [RG.web]: base('prod', 'CC-2100', 'freight-portal-team', 'internal', 'freight-portal'),
  [RG.app]: base('prod', 'CC-2100', 'freight-portal-team', 'confidential', 'freight-portal'),
  [RG.data]: base('prod', 'CC-2200', 'data-platform', 'confidential', 'freight-portal'),
  [RG.integration]: base('prod', 'CC-2300', 'integration-team', 'confidential', 'partner-integration'),
  [RG.dr]: base('dr', 'CC-2100', 'cloud-operations', 'confidential', 'freight-portal'),
  [RG.dev]: base('dev', 'CC-2900', 'freight-portal-team', 'internal', 'freight-portal'),
  [RG.arc]: base('prod', 'CC-3100', 'branch-it', 'confidential', 'branch-servers'),
  [RG.ai]: base('prod', 'CC-2500', 'dispatch-analytics', 'internal', 'route-optimization'),
  [RG.static]: base('prod', 'CC-4100', 'marketing-web', 'public', 'public-sites'),
};

// ---------------------------------------------------------------------------
// Security: NSGs (kept with the network they protect), application security groups
// (kept with their workload), and the central WAF and DDoS policies.

const rule = (name, priority, access, direction, protocol, src, dst, port) => ({
  name,
  properties: { priority, access, direction, protocol, sourceAddressPrefix: src, sourcePortRange: '*', destinationAddressPrefix: dst, destinationPortRange: port },
});
const nsg = (rg, name, rules) => add(rg, 'microsoft.network/networksecuritygroups', name, {
  properties: { securityRules: rules },
});

const NSG = {
  appgw: nsg(RG.prodNet, 'nsg-mf-appgw-wus3', [
    rule('allow-https-internet', 100, 'Allow', 'Inbound', 'Tcp', 'Internet', '*', '443'),
    rule('allow-gateway-manager', 110, 'Allow', 'Inbound', 'Tcp', 'GatewayManager', '*', '65200-65535'),
  ]),
  web: nsg(RG.prodNet, 'nsg-mf-web-wus3', [
    rule('allow-appgw-https', 100, 'Allow', 'Inbound', 'Tcp', '10.20.0.0/24', '*', '443'),
    rule('allow-bastion-ssh', 120, 'Allow', 'Inbound', 'Tcp', '10.10.0.128/26', '*', '22'),
    rule('deny-all-inbound', 4000, 'Deny', 'Inbound', '*', '*', '*', '*'),
  ]),
  app: nsg(RG.prodNet, 'nsg-mf-app-wus3', [
    rule('allow-web-to-app', 100, 'Allow', 'Inbound', 'Tcp', '10.20.1.0/24', '*', '8443'),
    rule('allow-bastion-rdp', 120, 'Allow', 'Inbound', 'Tcp', '10.10.0.128/26', '*', '3389'),
    rule('deny-all-inbound', 4000, 'Deny', 'Inbound', '*', '*', '*', '*'),
  ]),
  data: nsg(RG.data, 'nsg-mf-data-wus3', [
    rule('allow-app-to-sql', 100, 'Allow', 'Inbound', 'Tcp', '10.20.2.0/24', '*', '1433'),
    rule('allow-app-to-https', 110, 'Allow', 'Inbound', 'Tcp', '10.20.2.0/24', '*', '443'),
    rule('deny-all-inbound', 4000, 'Deny', 'Inbound', '*', '*', '*', '*'),
  ]),
  identity: nsg(RG.identity, 'nsg-mf-identity-wus3', [
    rule('allow-ldaps-corp', 100, 'Allow', 'Inbound', 'Tcp', '10.0.0.0/8', '*', '636'),
    rule('allow-psremoting', 110, 'Allow', 'Inbound', 'Tcp', 'AzureActiveDirectoryDomainServices', '*', '5986'),
  ]),
  dev: nsg(RG.dev, 'nsg-mf-dev-wus3', [
    rule('allow-bastion-ssh', 100, 'Allow', 'Inbound', 'Tcp', '10.10.0.128/26', '*', '22'),
  ]),
  drWeb: nsg(RG.dr, 'nsg-mf-web-eus2', [
    rule('allow-https-internal', 100, 'Allow', 'Inbound', 'Tcp', '10.0.0.0/8', '*', '443'),
  ]),
  drApp: nsg(RG.dr, 'nsg-mf-app-eus2', [
    rule('allow-web-to-app', 100, 'Allow', 'Inbound', 'Tcp', '10.30.1.0/24', '*', '8443'),
  ]),
};

const WAF = add(RG.security, 'microsoft.network/applicationgatewaywebapplicationfirewallpolicies', 'waf-mf-portal', {
  properties: {
    policySettings: { state: 'Enabled', mode: 'Prevention', requestBodyCheck: true, maxRequestBodySizeInKb: 128 },
    managedRules: { managedRuleSets: [{ ruleSetType: 'Microsoft_DefaultRuleSet', ruleSetVersion: '2.1' }, { ruleSetType: 'Microsoft_BotManagerRuleSet', ruleSetVersion: '1.0' }] },
  },
});

// ---------------------------------------------------------------------------
// Connectivity hub.

const pip = (rg, name, ip, extra = {}) => add(rg, 'microsoft.network/publicipaddresses', name, {
  sku: { name: 'Standard', tier: 'Regional' },
  zones: ['1', '2', '3'],
  properties: { ipAddress: ip, publicIPAllocationMethod: 'Static', publicIPAddressVersion: 'IPv4', idleTimeoutInMinutes: 4, ...extra },
});

// Each spoke sends all traffic, including traffic to the branch offices, through the hub firewall.
const spokeRoutes = (rg, name) => add(rg, 'microsoft.network/routetables', name, {
  properties: {
    disableBgpRoutePropagation: true,
    routes: [
      { name: 'default-via-firewall', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.10.0.68' } },
      { name: 'branches-via-firewall', properties: { addressPrefix: '172.16.0.0/16', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.10.0.68' } },
    ],
  },
});
const RT_PROD = spokeRoutes(RG.prodNet, 'rt-mf-prod-wus3');
const RT_DEV = spokeRoutes(RG.dev, 'rt-mf-dev-wus3');
const RT_DR = spokeRoutes(RG.dr, 'rt-mf-dr-eus2');

const DDOS = add(RG.security, 'microsoft.network/ddosprotectionplans', 'ddos-mf-standard', { properties: {} });
add(RG.security, 'microsoft.keyvault/vaults', 'kv-mf-tls-certs', {
  properties: {
    vaultUri: 'https://kv-mf-tls-certs.vault.azure.net/',
    tenantId: '00000000-0000-0000-0000-000000000000',
    sku: { family: 'A', name: 'standard' },
    enableRbacAuthorization: true,
    enableSoftDelete: true,
    softDeleteRetentionInDays: 90,
    enablePurgeProtection: true,
    publicNetworkAccess: 'Enabled',
    networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', ipRules: [] },
  },
});

/** A virtual network with subnets: [name, prefix, { nsg, routeTable, delegation }]. */
function vnet(rg, name, prefixes, subnets, { location, dns, ddos } = {}) {
  const id = idOf(rg, 'microsoft.network/virtualnetworks', name);
  const subnetIds = {};
  const sub = subnets.map(([sName, prefix, opts = {}]) => {
    const sid = `${id}/subnets/${sName}`;
    subnetIds[sName] = sid;
    return {
      id: sid,
      name: sName,
      properties: {
        addressPrefix: prefix,
        provisioningState: 'Succeeded',
        ...(opts.nsg ? { networkSecurityGroup: ref(opts.nsg) } : {}),
        ...(opts.routeTable ? { routeTable: ref(opts.routeTable) } : {}),
        ...(opts.privateEndpointPolicies ? { privateEndpointNetworkPolicies: opts.privateEndpointPolicies } : {}),
      },
    };
  });
  add(rg, 'microsoft.network/virtualnetworks', name, {
    location,
    properties: {
      addressSpace: { addressPrefixes: prefixes },
      ...(dns ? { dhcpOptions: { dnsServers: dns } } : {}),
      subnets: sub,
      virtualNetworkPeerings: [],
      enableDdosProtection: Boolean(ddos),
      ...(ddos ? { ddosProtectionPlan: ref(ddos) } : {}),
    },
  });
  return { id, subnet: subnetIds };
}

const CORP_DNS = ['10.11.0.4', '10.11.0.5'];

const HUB = vnet(RG.hub, 'vnet-mf-hub-wus3', ['10.10.0.0/22'], [
  ['GatewaySubnet', '10.10.0.0/26'],
  ['AzureFirewallSubnet', '10.10.0.64/26'],
  ['AzureBastionSubnet', '10.10.0.128/26'],
], { ddos: DDOS });

const IDENTITY = vnet(RG.identity, 'vnet-mf-identity-wus3', ['10.11.0.0/24'], [
  ['snet-aadds', '10.11.0.0/26', { nsg: NSG.identity }],
  ['snet-domain-ctrl', '10.11.0.64/26', { nsg: NSG.identity }],
], { dns: CORP_DNS });

const PROD = vnet(RG.prodNet, 'vnet-mf-prod-wus3', ['10.20.0.0/21'], [
  ['snet-appgw', '10.20.0.0/24', { nsg: NSG.appgw }],
  ['snet-web', '10.20.1.0/24', { nsg: NSG.web, routeTable: RT_PROD }],
  ['snet-app', '10.20.2.0/24', { nsg: NSG.app, routeTable: RT_PROD }],
], { dns: CORP_DNS, ddos: DDOS });

// The data platform has its own spoke: private endpoints only, no route to the internet.
const DATANET = vnet(RG.data, 'vnet-mf-data-wus3', ['10.20.8.0/24'], [
  ['snet-private-endpoints', '10.20.8.0/26', { nsg: NSG.data, privateEndpointPolicies: 'Disabled' }],
], { dns: CORP_DNS });

const DRNET = vnet(RG.dr, 'vnet-mf-dr-eus2', ['10.30.0.0/20'], [
  ['snet-web', '10.30.1.0/24', { nsg: NSG.drWeb, routeTable: RT_DR }],
  ['snet-app', '10.30.2.0/24', { nsg: NSG.drApp, routeTable: RT_DR }],
], { location: DR, dns: CORP_DNS });

const DEV = vnet(RG.dev, 'vnet-mf-dev-wus3', ['10.40.0.0/22'], [
  ['snet-dev', '10.40.1.0/24', { nsg: NSG.dev, routeTable: RT_DEV }],
]);

// Hub-and-spoke peering, recorded on both sides as Azure does.
function peer(a, b, aName, bName, { gatewayTransit } = {}) {
  const find = (id) => resources.find((r) => r.id === id);
  const p = (remote, name, hubSide) => ({
    name,
    properties: {
      remoteVirtualNetwork: ref(remote.id),
      peeringState: 'Connected',
      allowVirtualNetworkAccess: true,
      allowForwardedTraffic: true,
      allowGatewayTransit: Boolean(gatewayTransit && hubSide),
      useRemoteGateways: Boolean(gatewayTransit && !hubSide),
      provisioningState: 'Succeeded',
    },
  });
  find(a.id).properties.virtualNetworkPeerings.push(p(b, aName, true));
  find(b.id).properties.virtualNetworkPeerings.push(p(a, bName, false));
}
peer(HUB, IDENTITY, 'peer-hub-to-identity', 'peer-identity-to-hub', { gatewayTransit: true });
peer(HUB, PROD, 'peer-hub-to-prod', 'peer-prod-to-hub', { gatewayTransit: true });
peer(HUB, DATANET, 'peer-hub-to-data', 'peer-data-to-hub');
peer(HUB, DRNET, 'peer-hub-to-dr', 'peer-dr-to-hub', { gatewayTransit: true });
peer(HUB, DEV, 'peer-hub-to-dev', 'peer-dev-to-hub');

const PIP_AFW = pip(RG.perimeter, 'pip-mf-afw-wus3', '203.0.113.10');
const PIP_VGW = pip(RG.hybrid, 'pip-mf-vgw-wus3', '203.0.113.11');
const PIP_BAS = pip(RG.perimeter, 'pip-mf-bas-wus3', '203.0.113.12');

const AFWP = add(RG.perimeter, 'microsoft.network/firewallpolicies', 'afwp-mf-baseline', {
  properties: {
    sku: { tier: 'Premium' },
    threatIntelMode: 'Deny',
    intrusionDetection: { mode: 'Alert' },
    dnsSettings: { enableProxy: true, servers: CORP_DNS },
    ruleCollectionGroups: [
      { id: `${idOf(RG.perimeter, 'microsoft.network/firewallpolicies', 'afwp-mf-baseline')}/ruleCollectionGroups/rcg-platform` },
      { id: `${idOf(RG.perimeter, 'microsoft.network/firewallpolicies', 'afwp-mf-baseline')}/ruleCollectionGroups/rcg-freight-portal` },
    ],
  },
});

const AFW_ID = idOf(RG.perimeter, 'microsoft.network/azurefirewalls', 'afw-mf-hub-wus3');
add(RG.perimeter, 'microsoft.network/azurefirewalls', 'afw-mf-hub-wus3', {
  zones: ['1', '2', '3'],
  properties: {
    sku: { name: 'AZFW_VNet', tier: 'Premium' },
    threatIntelMode: 'Deny',
    firewallPolicy: ref(AFWP),
    ipConfigurations: [{
      id: `${AFW_ID}/azureFirewallIpConfigurations/afw-ipconfig`,
      name: 'afw-ipconfig',
      properties: { privateIPAddress: '10.10.0.68', subnet: ref(HUB.subnet.AzureFirewallSubnet), publicIPAddress: ref(PIP_AFW) },
    }],
  },
});

const VGW_ID = idOf(RG.hybrid, 'microsoft.network/virtualnetworkgateways', 'vgw-mf-hub-wus3');
add(RG.hybrid, 'microsoft.network/virtualnetworkgateways', 'vgw-mf-hub-wus3', {
  properties: {
    gatewayType: 'Vpn',
    vpnType: 'RouteBased',
    vpnGatewayGeneration: 'Generation2',
    sku: { name: 'VpnGw2AZ', tier: 'VpnGw2AZ' },
    activeActive: false,
    enableBgp: true,
    bgpSettings: { asn: 65515 },
    ipConfigurations: [{
      id: `${VGW_ID}/ipConfigurations/default`,
      name: 'default',
      properties: { privateIPAllocationMethod: 'Dynamic', subnet: ref(HUB.subnet.GatewaySubnet), publicIPAddress: ref(PIP_VGW) },
    }],
  },
});

const BRANCHES = [
  { key: 'reno', name: 'Reno', ip: '192.0.2.10', prefix: '172.16.10.0/24', asn: 65010 },
  { key: 'tucson', name: 'Tucson', ip: '192.0.2.20', prefix: '172.16.20.0/24', asn: 65020 },
  { key: 'boise', name: 'Boise', ip: '192.0.2.30', prefix: '172.16.30.0/24', asn: 65030 },
];
for (const b of BRANCHES) {
  const lgw = add(RG.hybrid, 'microsoft.network/localnetworkgateways', `lgw-mf-${b.key}`, {
    properties: { gatewayIpAddress: b.ip, localNetworkAddressSpace: { addressPrefixes: [b.prefix] }, bgpSettings: { asn: b.asn } },
  });
  add(RG.hybrid, 'microsoft.network/connections', `cn-mf-${b.key}`, {
    properties: {
      connectionType: 'IPsec',
      connectionProtocol: 'IKEv2',
      connectionStatus: 'Connected',
      routingWeight: 10,
      enableBgp: true,
      // Fictional; the report shows this value as redacted.
      sharedKey: `fictional-sample-psk-${b.key}`,
      virtualNetworkGateway1: ref(VGW_ID),
      localNetworkGateway2: ref(lgw),
      ingressBytesTransferred: 182736455,
      egressBytesTransferred: 99812734,
    },
  });
}

const BAS_ID = idOf(RG.perimeter, 'microsoft.network/bastionhosts', 'bas-mf-hub-wus3');
add(RG.perimeter, 'microsoft.network/bastionhosts', 'bas-mf-hub-wus3', {
  sku: { name: 'Standard' },
  properties: {
    scaleUnits: 2,
    enableTunneling: true,
    enableIpConnect: false,
    ipConfigurations: [{
      id: `${BAS_ID}/bastionHostIpConfigurations/IpConf`,
      name: 'IpConf',
      properties: { privateIPAllocationMethod: 'Dynamic', subnet: ref(HUB.subnet.AzureBastionSubnet), publicIPAddress: ref(PIP_BAS) },
    }],
  },
});

const DNS_ZONES = {};
for (const [key, zone] of [['blob', 'privatelink.blob.core.windows.net'], ['sql', 'privatelink.database.windows.net'], ['vault', 'privatelink.vaultcore.azure.net'], ['cosmos', 'privatelink.documents.azure.com']]) {
  DNS_ZONES[key] = add(RG.hub, 'microsoft.network/privatednszones', zone, {
    location: 'global',
    properties: { numberOfRecordSets: 4, numberOfVirtualNetworkLinks: 3, maxNumberOfRecordSets: 25000 },
  });
}

add(RG.hub, 'microsoft.network/networkwatchers', 'nw-mf-westus3', { properties: {} });
add(RG.dr, 'microsoft.network/networkwatchers', 'nw-mf-eastus2', { location: DR, properties: {} });

// ---------------------------------------------------------------------------
// Shared services.

const LAW = add(RG.shared, 'microsoft.operationalinsights/workspaces', 'log-mf-central-wus3', {
  properties: {
    customerId: '00000000-0000-0000-0000-00000000a001',
    sku: { name: 'PerGB2018' },
    retentionInDays: 90,
    workspaceCapping: { dailyQuotaGb: 50 },
    publicNetworkAccessForIngestion: 'Enabled',
  },
});
add(RG.security, 'microsoft.operationsmanagement/solutions', 'SecurityInsights(log-mf-central-wus3)', {
  plan: { name: 'SecurityInsights(log-mf-central-wus3)', publisher: 'Microsoft', product: 'OMSGallery/SecurityInsights' },
  properties: { workspaceResourceId: LAW, containedResources: [] },
});
const KV = add(RG.shared, 'microsoft.keyvault/vaults', 'kv-mf-shared-wus3', {
  properties: {
    vaultUri: 'https://kv-mf-shared-wus3.vault.azure.net/',
    tenantId: '00000000-0000-0000-0000-000000000000',
    sku: { family: 'A', name: 'premium' },
    enableRbacAuthorization: true,
    enableSoftDelete: true,
    softDeleteRetentionInDays: 90,
    enablePurgeProtection: true,
    publicNetworkAccess: 'Disabled',
  },
});
add(RG.shared, 'microsoft.automation/automationaccounts', 'aa-mf-operations', {
  identity: { type: 'SystemAssigned' },
  properties: {
    sku: { name: 'Basic' },
    state: 'Ok',
    publicNetworkAccess: false,
    disableLocalAuth: true,
    // Fictional; a webhook token is a secret, so the report shows it as redacted.
    runbookWebhookToken: 'fictional-sample-token-0000',
  },
});
add(RG.shared, 'microsoft.recoveryservices/vaults', 'rsv-mf-backup-wus3', {
  sku: { name: 'RS0', tier: 'Standard' },
  properties: {
    redundancySettings: { standardTierStorageRedundancy: 'GeoRedundant', crossRegionRestore: 'Enabled' },
    securitySettings: { immutabilitySettings: { state: 'Unlocked' }, softDeleteSettings: { softDeleteState: 'AlwaysON', softDeleteRetentionPeriodInDays: 14 } },
    publicNetworkAccess: 'Disabled',
  },
});
const dcr = (name, kind, streams) => add(RG.shared, 'microsoft.insights/datacollectionrules', name, {
  kind,
  properties: {
    dataSources: { performanceCounters: [{ name: 'perf', streams: ['Microsoft-Perf'], samplingFrequencyInSeconds: 60 }] },
    destinations: { logAnalytics: [{ name: 'central', workspaceResourceId: LAW }] },
    dataFlows: [{ streams, destinations: ['central'] }],
  },
});
dcr('dcr-mf-windows-baseline', 'Windows', ['Microsoft-Perf', 'Microsoft-Event']);
dcr('dcr-mf-linux-baseline', 'Linux', ['Microsoft-Perf', 'Microsoft-Syslog']);
const mc = (name, day) => add(RG.shared, 'microsoft.maintenance/maintenanceconfigurations', name, {
  properties: {
    maintenanceScope: 'InGuestPatch',
    visibility: 'Custom',
    maintenanceWindow: { startDateTime: '2026-01-01 02:00', duration: '03:00', timeZone: 'Pacific Standard Time', recurEvery: `Week ${day}` },
    installPatches: { rebootSetting: 'IfRequired', windowsParameters: { classificationsToInclude: ['Critical', 'Security'] }, linuxParameters: { classificationsToInclude: ['Critical', 'Security'] } },
  },
});
mc('mc-mf-patch-wednesday', 'Wednesday');
mc('mc-mf-patch-saturday', 'Saturday');
add(RG.shared, 'microsoft.compute/sshpublickeys', 'sshkey-mf-linux-ops', {
  properties: { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFictionalSampleKeyForMeridianFreightOnly ops@sample' },
});

// ---------------------------------------------------------------------------
// Identity.

const ID_WEB = add(RG.shared, 'microsoft.managedidentity/userassignedidentities', 'id-mf-portal-web', {
  properties: { principalId: '00000000-0000-0000-0000-00000000b001', clientId: '00000000-0000-0000-0000-00000000c001' },
});
const ID_APP = add(RG.shared, 'microsoft.managedidentity/userassignedidentities', 'id-mf-portal-app', {
  properties: { principalId: '00000000-0000-0000-0000-00000000b002', clientId: '00000000-0000-0000-0000-00000000c002' },
});
add(RG.shared, 'microsoft.managedidentity/userassignedidentities', 'id-mf-deploy', {
  properties: { principalId: '00000000-0000-0000-0000-00000000b003', clientId: '00000000-0000-0000-0000-00000000c003' },
});
add(RG.identity, 'microsoft.aad/domainservices', 'corp.meridian.example', {
  properties: {
    domainName: 'corp.meridian.example',
    sku: 'Enterprise',
    filteredSync: 'Disabled',
    domainSecuritySettings: { ntlmV1: 'Disabled', tlsV1: 'Disabled', syncNtlmPasswords: 'Enabled', kerberosRc4Encryption: 'Disabled' },
    replicaSets: [{ location: 'West US 3', subnetId: IDENTITY.subnet['snet-aadds'], domainControllerIpAddress: ['10.11.0.4', '10.11.0.5'], serviceStatus: 'Running' }],
  },
});

// ---------------------------------------------------------------------------
// Virtual machines.

const IMAGES = {
  ubuntu: { publisher: 'Canonical', offer: 'ubuntu-24_04-lts', sku: 'server', version: 'latest' },
  win2022: { publisher: 'MicrosoftWindowsServer', offer: 'WindowsServer', sku: '2022-datacenter-azure-edition', version: 'latest' },
  win2025: { publisher: 'MicrosoftWindowsServer', offer: 'WindowsServer', sku: '2025-datacenter-azure-edition', version: 'latest' },
};

/**
 * A VM with its NIC, OS disk, optional data disks and extensions.
 * opts: { rg, name, size, image, os, subnet, ip, zone, lbPool, dataDisks: [GB], ext: [names], identity, location }
 */
function vm(o) {
  const location = o.location ?? GROUP_REGION[o.rg] ?? PRIMARY;
  const short = o.name.replace(/^vm-/, '');
  const vmId = idOf(o.rg, 'microsoft.compute/virtualmachines', o.name);
  const nicName = `nic-${short}`;
  const nicId = idOf(o.rg, 'microsoft.network/networkinterfaces', nicName);
  const osDiskName = `osdisk-${short}`;
  const osDiskId = idOf(o.rg, 'microsoft.compute/disks', osDiskName);
  const zones = o.zone ? [String(o.zone)] : undefined;
  const linux = o.os === 'Linux';

  add(o.rg, 'microsoft.network/networkinterfaces', nicName, {
    location,
    properties: {
      macAddress: `00-0D-3A-${o.ip.split('.').slice(1).map((x) => Number(x).toString(16).padStart(2, '0').toUpperCase()).join('-')}`,
      enableAcceleratedNetworking: true,
      enableIPForwarding: false,
      virtualMachine: ref(vmId),
      ipConfigurations: [{
        id: `${nicId}/ipConfigurations/ipconfig1`,
        name: 'ipconfig1',
        properties: {
          privateIPAddress: o.ip,
          privateIPAllocationMethod: 'Static',
          primary: true,
          subnet: ref(o.subnet),
          ...(o.lbPool ? { loadBalancerBackendAddressPools: [ref(o.lbPool)] } : {}),
        },
      }],
    },
  });
  add(o.rg, 'microsoft.compute/disks', osDiskName, {
    location,
    zones,
    sku: { name: 'Premium_LRS', tier: 'Premium' },
    managedBy: vmId,
    properties: { diskSizeGB: linux ? 64 : 128, diskState: 'Attached', osType: o.os, encryption: { type: 'EncryptionAtRestWithPlatformKey' } },
  });
  const dataDisks = (o.dataDisks ?? []).map((gb, i) => {
    const dName = `datadisk-${short}-${String(i + 1).padStart(2, '0')}`;
    const dId = add(o.rg, 'microsoft.compute/disks', dName, {
      location,
      zones,
      sku: { name: 'PremiumV2_LRS' },
      managedBy: vmId,
      properties: { diskSizeGB: gb, diskState: 'Attached', encryption: { type: 'EncryptionAtRestWithPlatformKey' } },
    });
    return { lun: i, name: dName, createOption: 'Attach', caching: 'None', diskSizeGB: gb, managedDisk: ref(dId) };
  });
  add(o.rg, 'microsoft.compute/virtualmachines', o.name, {
    location,
    zones,
    ...(o.identity ? { identity: { type: 'SystemAssigned, UserAssigned', userAssignedIdentities: { [o.identity]: {} } } } : { identity: { type: 'SystemAssigned' } }),
    properties: {
      vmId: `00000000-0000-0000-0000-${(0xd000 + resources.length).toString(16).padStart(12, '0')}`,
      hardwareProfile: { vmSize: o.size },
      storageProfile: {
        imageReference: IMAGES[o.image],
        osDisk: { osType: o.os, name: osDiskName, createOption: 'FromImage', caching: 'ReadWrite', managedDisk: { id: osDiskId, storageAccountType: 'Premium_LRS' } },
        dataDisks,
      },
      osProfile: {
        computerName: o.computerName ?? short.replace(/^mf-/, 'mf').slice(0, 15),
        adminUsername: 'mfadmin',
        ...(linux
          ? { linuxConfiguration: { disablePasswordAuthentication: true, ssh: { publicKeys: [{ path: '/home/mfadmin/.ssh/authorized_keys', keyData: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFictionalSampleKeyForMeridianFreightOnly ops@sample' }] }, patchSettings: { patchMode: 'AutomaticByPlatform' } } }
          : { windowsConfiguration: { provisionVMAgent: true, enableAutomaticUpdates: true, patchSettings: { patchMode: 'AutomaticByPlatform' } } }),
      },
      networkProfile: { networkInterfaces: [{ id: nicId, properties: { primary: true } }] },
      diagnosticsProfile: { bootDiagnostics: { enabled: true } },
      ...(linux ? {} : { licenseType: 'Windows_Server' }),
      securityProfile: { securityType: 'TrustedLaunch', uefiSettings: { secureBootEnabled: true, vTpmEnabled: true } },
      extended: { instanceView: { powerState: { code: o.stopped ? 'PowerState/deallocated' : 'PowerState/running', displayStatus: o.stopped ? 'VM deallocated' : 'VM running' } } },
    },
  });
  for (const ext of o.ext ?? []) {
    add(o.rg, 'microsoft.compute/virtualmachines/extensions', `${o.name}/${ext}`, {
      location,
      properties: {
        publisher: ext.startsWith('AzureMonitor') ? 'Microsoft.Azure.Monitor' : 'Microsoft.Azure.Security.Monitoring',
        type: ext,
        typeHandlerVersion: '1.0',
        autoUpgradeMinorVersion: true,
        enableAutomaticUpgrade: true,
      },
    });
  }
  return vmId;
}

// Domain controllers (custom DNS for the corp domain alongside Entra Domain Services).
for (const [n, ip, zone] of [['vm-mf-dc01', '10.11.0.68', 1], ['vm-mf-dc02', '10.11.0.69', 2]]) {
  vm({ rg: RG.identity, name: n, size: 'Standard_D2s_v5', image: 'win2022', os: 'Windows', subnet: IDENTITY.subnet['snet-domain-ctrl'], ip, zone });
}

// Web tier: Application Gateway (WAF v2) in front of a zone-redundant scale set of Linux web servers.
const PIP_AGW = pip(RG.web, 'pip-mf-agw-portal', '203.0.113.20', { dnsSettings: { domainNameLabel: 'mf-portal-sample', fqdn: 'mf-portal-sample.westus3.cloudapp.azure.com' } });
const AGW_ID = idOf(RG.web, 'microsoft.network/applicationgateways', 'agw-mf-portal-wus3');
const AGW_POOL = `${AGW_ID}/backendAddressPools/bep-portal-web`;
add(RG.web, 'microsoft.compute/virtualmachinescalesets', 'vmss-mf-portal-web', {
  zones: ['1', '2', '3'],
  sku: { name: 'Standard_D4s_v5', tier: 'Standard', capacity: 4 },
  identity: { type: 'SystemAssigned, UserAssigned', userAssignedIdentities: { [ID_WEB]: {} } },
  properties: {
    orchestrationMode: 'Uniform',
    upgradePolicy: { mode: 'Rolling', rollingUpgradePolicy: { maxBatchInstancePercent: 25, maxUnhealthyInstancePercent: 25 } },
    automaticRepairsPolicy: { enabled: true, gracePeriod: 'PT30M' },
    zoneBalance: true,
    platformFaultDomainCount: 1,
    virtualMachineProfile: {
      osProfile: {
        computerNamePrefix: 'mfweb',
        adminUsername: 'mfadmin',
        linuxConfiguration: { disablePasswordAuthentication: true, ssh: { publicKeys: [{ path: '/home/mfadmin/.ssh/authorized_keys', keyData: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFictionalSampleKeyForMeridianFreightOnly ops@sample' }] } },
      },
      storageProfile: {
        imageReference: IMAGES.ubuntu,
        osDisk: { osType: 'Linux', createOption: 'FromImage', caching: 'ReadWrite', diskSizeGB: 64, managedDisk: { storageAccountType: 'Premium_ZRS' } },
      },
      networkProfile: {
        networkInterfaceConfigurations: [{
          name: 'nic-mf-portal-web',
          properties: {
            primary: true,
            enableAcceleratedNetworking: true,
            ipConfigurations: [{
              name: 'ipconfig1',
              properties: { subnet: ref(PROD.subnet['snet-web']), applicationGatewayBackendAddressPools: [ref(AGW_POOL)] },
            }],
          },
        }],
      },
      extensionProfile: { extensions: [{ name: 'AzureMonitorLinuxAgent', properties: { publisher: 'Microsoft.Azure.Monitor', type: 'AzureMonitorLinuxAgent', typeHandlerVersion: '1.0', enableAutomaticUpgrade: true } }] },
      securityProfile: { securityType: 'TrustedLaunch', uefiSettings: { secureBootEnabled: true, vTpmEnabled: true } },
    },
  },
});
add(RG.web, 'microsoft.network/applicationgateways', 'agw-mf-portal-wus3', {
  zones: ['1', '2', '3'],
  identity: { type: 'UserAssigned', userAssignedIdentities: { [ID_WEB]: {} } },
  properties: {
    sku: { name: 'WAF_v2', tier: 'WAF_v2' },
    autoscaleConfiguration: { minCapacity: 2, maxCapacity: 10 },
    firewallPolicy: ref(WAF),
    gatewayIPConfigurations: [{ id: `${AGW_ID}/gatewayIPConfigurations/appGatewayIpConfig`, name: 'appGatewayIpConfig', properties: { subnet: ref(PROD.subnet['snet-appgw']) } }],
    frontendIPConfigurations: [
      { id: `${AGW_ID}/frontendIPConfigurations/fe-public`, name: 'fe-public', properties: { publicIPAddress: ref(PIP_AGW) } },
      { id: `${AGW_ID}/frontendIPConfigurations/fe-private`, name: 'fe-private', properties: { privateIPAddress: '10.20.0.10', privateIPAllocationMethod: 'Static', subnet: ref(PROD.subnet['snet-appgw']) } },
    ],
    frontendPorts: [{ name: 'port-443', properties: { port: 443 } }, { name: 'port-80', properties: { port: 80 } }],
    backendAddressPools: [{ id: AGW_POOL, name: 'bep-portal-web' }],
    httpListeners: [
      { name: 'lst-portal-https', properties: { protocol: 'Https', hostName: 'portal.meridian.example', requireServerNameIndication: true } },
      { name: 'lst-tracking-https', properties: { protocol: 'Https', hostName: 'track.meridian.example', requireServerNameIndication: true } },
      { name: 'lst-http-redirect', properties: { protocol: 'Http' } },
    ],
    sslCertificates: [{ name: 'cert-portal', properties: { keyVaultSecretId: 'https://kv-mf-tls-certs.vault.azure.net/secrets/portal-tls' } }],
    requestRoutingRules: [{ name: 'rr-portal', properties: { ruleType: 'Basic', priority: 100 } }, { name: 'rr-tracking', properties: { ruleType: 'Basic', priority: 110 } }],
  },
});

// App tier: internal load balancer in front of three Windows application servers.
const LB_ID = idOf(RG.app, 'microsoft.network/loadbalancers', 'lbi-mf-portal-app');
const LB_POOL = `${LB_ID}/backendAddressPools/bep-portal-app`;
add(RG.app, 'microsoft.network/loadbalancers', 'lbi-mf-portal-app', {
  sku: { name: 'Standard', tier: 'Regional' },
  properties: {
    frontendIPConfigurations: [{ id: `${LB_ID}/frontendIPConfigurations/fe-app`, name: 'fe-app', zones: ['1', '2', '3'], properties: { privateIPAddress: '10.20.2.4', privateIPAllocationMethod: 'Static', subnet: ref(PROD.subnet['snet-app']) } }],
    backendAddressPools: [{ id: LB_POOL, name: 'bep-portal-app' }],
    loadBalancingRules: [{ name: 'lbr-app-8443', properties: { protocol: 'Tcp', frontendPort: 8443, backendPort: 8443, enableFloatingIP: false } }],
    probes: [{ name: 'probe-app-health', properties: { protocol: 'Https', port: 8443, requestPath: '/health' } }],
  },
});
for (let i = 1; i <= 2; i++) {
  vm({ rg: RG.app, name: `vm-mf-app0${i}`, size: 'Standard_E4s_v5', image: 'win2022', os: 'Windows', subnet: PROD.subnet['snet-app'], ip: `10.20.2.${10 + i}`, zone: i, lbPool: LB_POOL, dataDisks: [256], ext: ['AzureMonitorWindowsAgent'], identity: ID_APP });
}

// Data tier: Azure SQL, Cosmos DB, storage, each reached over a private endpoint.
/** A private endpoint with its NIC. */
function privateEndpoint(rg, name, subnet, target, groupId, ip, fqdn, location) {
  const nicName = `${name}.nic`;
  const nicId = idOf(rg, 'microsoft.network/networkinterfaces', nicName);
  const peId = idOf(rg, 'microsoft.network/privateendpoints', name);
  add(rg, 'microsoft.network/networkinterfaces', nicName, {
    location,
    properties: {
      privateEndpoint: ref(peId),
      ipConfigurations: [{ id: `${nicId}/ipConfigurations/privateEndpointIpConfig`, name: 'privateEndpointIpConfig', properties: { privateIPAddress: ip, privateIPAllocationMethod: 'Dynamic', subnet: ref(subnet) } }],
    },
  });
  add(rg, 'microsoft.network/privateendpoints', name, {
    location,
    properties: {
      subnet: ref(subnet),
      networkInterfaces: [ref(nicId)],
      privateLinkServiceConnections: [{
        name: `${name}-conn`,
        properties: { privateLinkServiceId: target, groupIds: [groupId], privateLinkServiceConnectionState: { status: 'Approved', description: 'Auto-approved' } },
      }],
      customDnsConfigs: [{ fqdn, ipAddresses: [ip] }],
    },
  });
}

const SQL = add(RG.data, 'microsoft.sql/servers', 'sql-mf-portal-wus3', {
  kind: 'v12.0',
  identity: { type: 'SystemAssigned' },
  properties: {
    version: '12.0',
    administratorLogin: 'mfsqladmin',
    minimalTlsVersion: '1.2',
    publicNetworkAccess: 'Disabled',
    fullyQualifiedDomainName: 'sql-mf-portal-wus3.database.windows.net',
    administrators: { administratorType: 'ActiveDirectory', login: 'sg-mf-sql-admins', azureADOnlyAuthentication: true },
  },
});
for (const [db, sku, tier, cap, maxGb] of [['sqldb-mf-orders', 'GP_Gen5', 'GeneralPurpose', 8, 512], ['sqldb-mf-tracking', 'GP_Gen5', 'GeneralPurpose', 4, 256], ['sqldb-mf-billing', 'BC_Gen5', 'BusinessCritical', 4, 256]]) {
  add(RG.data, 'microsoft.sql/servers/databases', `sql-mf-portal-wus3/${db}`, {
    kind: 'v12.0,user,vcore',
    sku: { name: sku, tier, family: 'Gen5', capacity: cap },
    properties: {
      collation: 'SQL_Latin1_General_CP1_CI_AS',
      maxSizeBytes: maxGb * 1024 ** 3,
      status: 'Online',
      zoneRedundant: tier === 'BusinessCritical',
      requestedBackupStorageRedundancy: 'Geo',
      currentServiceObjectiveName: `${sku}_${cap}`,
    },
  });
}
const COSMOS = add(RG.data, 'microsoft.documentdb/databaseaccounts', 'cosmos-mf-telemetry', {
  kind: 'GlobalDocumentDB',
  properties: {
    databaseAccountOfferType: 'Standard',
    consistencyPolicy: { defaultConsistencyLevel: 'Session', maxStalenessPrefix: 100, maxIntervalInSeconds: 5 },
    locations: [{ locationName: 'West US 3', failoverPriority: 0, isZoneRedundant: true }, { locationName: 'East US 2', failoverPriority: 1, isZoneRedundant: false }],
    enableAutomaticFailover: true,
    publicNetworkAccess: 'Disabled',
    disableLocalAuth: true,
    backupPolicy: { type: 'Continuous', continuousModeProperties: { tier: 'Continuous30Days' } },
  },
});
const storage = (name, kind, sku, tier, extraTags = {}) => add(RG.data, 'microsoft.storage/storageaccounts', name, {
  kind,
  sku: { name: sku, tier: 'Standard' },
  tags: tagsFor(RG.data, extraTags),
  properties: {
    accessTier: tier,
    supportsHttpsTrafficOnly: true,
    minimumTlsVersion: 'TLS1_2',
    allowBlobPublicAccess: false,
    allowSharedKeyAccess: false,
    publicNetworkAccess: 'Disabled',
    primaryEndpoints: { blob: `https://${name}.blob.core.windows.net/`, file: `https://${name}.file.core.windows.net/` },
    encryption: { keySource: 'Microsoft.Storage', services: { blob: { enabled: true }, file: { enabled: true } } },
  },
});
const ST_DOCS = storage('stmfdocswus3', 'StorageV2', 'Standard_ZRS', 'Hot', {
  // Fictional; left behind by a migration script. The report shows it as redacted.
  legacyConnectionString: 'DefaultEndpointsProtocol=https;AccountName=stmfdocswus3;AccountKey=fictional-sample-value;EndpointSuffix=core.windows.net',
});
storage('stmfarchivewus3', 'StorageV2', 'Standard_GRS', 'Cool');
privateEndpoint(RG.data, 'pe-mf-sql-portal', DATANET.subnet['snet-private-endpoints'], SQL, 'sqlServer', '10.20.8.4', 'sql-mf-portal-wus3.database.windows.net');
privateEndpoint(RG.data, 'pe-mf-cosmos-telemetry', DATANET.subnet['snet-private-endpoints'], COSMOS, 'Sql', '10.20.8.5', 'cosmos-mf-telemetry.documents.azure.com');
privateEndpoint(RG.data, 'pe-mf-st-docs-blob', DATANET.subnet['snet-private-endpoints'], ST_DOCS, 'blob', '10.20.8.6', 'stmfdocswus3.blob.core.windows.net');
privateEndpoint(RG.shared, 'pe-mf-kv-shared', DATANET.subnet['snet-private-endpoints'], KV, 'vault', '10.20.8.7', 'kv-mf-shared-wus3.vault.azure.net');

// Integration: Service Bus, Event Hubs and API Management for partner carriers.
add(RG.integration, 'microsoft.servicebus/namespaces', 'sbns-mf-shipments', {
  sku: { name: 'Premium', tier: 'Premium', capacity: 1 },
  properties: { zoneRedundant: true, publicNetworkAccess: 'Enabled', minimumTlsVersion: '1.2', disableLocalAuth: true, serviceBusEndpoint: 'https://sbns-mf-shipments.servicebus.windows.net:443/' },
});
add(RG.integration, 'microsoft.eventhub/namespaces', 'evhns-mf-telemetry', {
  sku: { name: 'Standard', tier: 'Standard', capacity: 2 },
  properties: { isAutoInflateEnabled: true, maximumThroughputUnits: 10, zoneRedundant: true, kafkaEnabled: true, serviceBusEndpoint: 'https://evhns-mf-telemetry.servicebus.windows.net:443/' },
});
add(RG.integration, 'microsoft.apimanagement/service', 'apim-mf-partners', {
  sku: { name: 'Premium', capacity: 1 },
  identity: { type: 'SystemAssigned' },
  properties: {
    publisherName: 'Meridian Freight (fictional)',
    publisherEmail: 'api-team@meridian.example',
    gatewayUrl: 'https://apim-mf-partners.azure-api.net',
    virtualNetworkType: 'None',
    publicIPAddresses: ['203.0.113.30'],
  },
});

// ---------------------------------------------------------------------------
// Disaster recovery in East US 2: standby servers, snapshots and restore points.

for (const [n, size, image, os, subnet, ip] of [
  ['vm-mf-dr-web01', 'Standard_D4s_v5', 'ubuntu', 'Linux', 'snet-web', '10.30.1.11'],
  ['vm-mf-dr-app01', 'Standard_E4s_v5', 'win2022', 'Windows', 'snet-app', '10.30.2.11'],
]) {
  vm({ rg: RG.dr, name: n, size, image, os, subnet: DRNET.subnet[subnet], ip, stopped: true, dataDisks: os === 'Windows' ? [256] : [] });
}
// Snapshots of the standby data disk, taken before each quarterly DR test.
for (const [i, when] of [[1, '2026-09-12T06:00:00Z'], [2, '2026-12-03T06:00:00Z']]) {
  const src = idOf(RG.dr, 'microsoft.compute/disks', 'datadisk-mf-dr-app01-01');
  add(RG.dr, 'microsoft.compute/snapshots', `snap-mf-dr-app01-q${i}`, {
    location: DR,
    sku: { name: 'Standard_ZRS' },
    properties: { diskSizeGB: 256, incremental: true, creationData: { createOption: 'CopyStart', sourceResourceId: src }, timeCreated: when },
  });
}
for (let i = 1; i <= 2; i++) {
  add(RG.dr, 'microsoft.compute/restorepointcollections', `rpc-mf-app0${i}`, {
    location: DR,
    properties: { source: { id: idOf(RG.app, 'microsoft.compute/virtualmachines', `vm-mf-app0${i}`), location: PRIMARY }, restorePointCollectionId: `00000000-0000-0000-0000-00000000e00${i}` },
  });
}
add(RG.dr, 'microsoft.recoveryservices/vaults', 'rsv-mf-site-recovery', {
  location: DR,
  sku: { name: 'RS0', tier: 'Standard' },
  properties: { redundancySettings: { standardTierStorageRedundancy: 'ZoneRedundant', crossRegionRestore: 'Disabled' }, publicNetworkAccess: 'Disabled' },
});

// ---------------------------------------------------------------------------
// Dev/test spoke.

vm({ rg: RG.dev, name: 'vm-mf-dev-build01', size: 'Standard_D2s_v5', image: 'ubuntu', os: 'Linux', subnet: DEV.subnet['snet-dev'], ip: '10.40.1.10' });
vm({ rg: RG.dev, name: 'vm-mf-dev-test01', size: 'Standard_B2ms', image: 'win2025', os: 'Windows', subnet: DEV.subnet['snet-dev'], ip: '10.40.1.11', stopped: true });

// ---------------------------------------------------------------------------
// Branch offices: on-premises servers managed through Azure Arc.

for (const b of BRANCHES) {
  for (const role of ['fs01', 'sql01']) {
    const mName = `arc-mf-${b.key}-${role}`;
    const mId = add(RG.arc, 'microsoft.hybridcompute/machines', mName, {
      identity: { type: 'SystemAssigned' },
      properties: {
        osName: 'windows',
        osVersion: '10.0.20348',
        osSku: 'Windows Server 2022 Standard',
        machineFqdn: `${mName.replace('arc-', '')}.corp.meridian.example`,
        displayName: mName,
        status: 'Connected',
        agentVersion: '1.48.02881.1941',
        lastStatusChange: '2026-12-03T22:15:00Z',
        detectedProperties: { manufacturer: 'Sample Hardware Co.', model: 'Rack 2U', totalPhysicalMemoryInGigabytes: role === 'sql01' ? '128' : '32' },
        networkProfile: { networkInterfaces: [{ ipAddresses: [{ address: `${b.prefix.slice(0, -4)}${role === 'fs01' ? 21 : 22}`, ipAddressVersion: 'IPv4' }] }] },
      },
    });
    const exts = ['AzureMonitorWindowsAgent', ...(role === 'sql01' ? ['WindowsAgent.SqlServer'] : [])];
    for (const ext of exts) {
      add(RG.arc, 'microsoft.hybridcompute/machines/extensions', `${mName}/${ext}`, {
        properties: { publisher: ext.startsWith('Azure') ? 'Microsoft.Azure.Monitor' : 'Microsoft.AzureData', type: ext, typeHandlerVersion: '1.0', enableAutomaticUpgrade: true, instanceView: { status: { code: 'success', level: 'Information' } } },
      });
    }
    if (role === 'sql01') {
      const inst = `${mName}_MSSQLSERVER`;
      add(RG.arc, 'microsoft.azurearcdata/sqlserverinstances', inst, {
        properties: { version: 'SQL Server 2022', edition: 'Standard', vCore: '8', status: 'Connected', containerResourceId: mId, licenseType: 'PAYG', instanceName: 'MSSQLSERVER', tcpStaticPorts: '1433' },
      });
      for (const db of b.key === 'reno' ? ['WarehouseOps', 'DockSchedule'] : ['WarehouseOps']) {
        add(RG.arc, 'microsoft.azurearcdata/sqlserverinstances/databases', `${inst}/${db}`, {
          properties: { collationName: 'SQL_Latin1_General_CP1_CI_AS', compatibilityLevel: 160, sizeMB: 20480, state: 'Online', recoveryMode: 'Full' },
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// AI, maps and static sites.

const AI = add(RG.ai, 'microsoft.cognitiveservices/accounts', 'ais-mf-dispatch', {
  kind: 'AIServices',
  sku: { name: 'S0' },
  identity: { type: 'SystemAssigned' },
  properties: { customSubDomainName: 'ais-mf-dispatch', publicNetworkAccess: 'Disabled', disableLocalAuth: true, endpoint: 'https://ais-mf-dispatch.cognitiveservices.azure.com/' },
});
add(RG.ai, 'microsoft.cognitiveservices/accounts/projects', 'ais-mf-dispatch/proj-route-planning', {
  identity: { type: 'SystemAssigned' },
  properties: { displayName: 'Route planning', description: 'Fictional sample project', isDefault: true },
});
void AI;
add(RG.ai, 'microsoft.maps/accounts', 'map-mf-fleet', {
  location: 'global', kind: 'Gen2', sku: { name: 'G2' },
  properties: { disableLocalAuth: true },
});
add(RG.static, 'microsoft.web/staticsites', 'stapp-mf-tracking', {
  location: 'westus2', sku: { name: 'Standard', tier: 'Standard' },
  properties: { defaultHostname: 'gentle-river-0a1b2c3d4.sample.azurestaticapps.net', customDomains: ['track.meridian.example'], repositoryUrl: 'https://git.example.invalid/meridian/tracking-site' },
});
add(RG.static, 'microsoft.web/staticsites', 'stapp-mf-careers', {
  location: 'westus2', sku: { name: 'Free', tier: 'Free' },
  properties: { defaultHostname: 'quiet-meadow-5e6f7a8b9.sample.azurestaticapps.net', customDomains: ['careers.meridian.example'] },
});

// ---------------------------------------------------------------------------

const inventory = {
  format: 'spartanatlas.azure-inventory/v1',
  provider: 'azure',
  source: 'fixture',
  note: 'Fictional enterprise landing zone for the invented company Meridian Freight. Every name, ID, key and address is invented for the SpartanAtlas sample; public IP addresses are from documentation ranges. Generated by scripts/make-enterprise-sample.mjs.',
  scope: { subscriptionId: SUB, subscriptionName: 'Meridian Freight – Production (fictional)' },
  retrievedAt: '2026-12-04T00:00:00Z',
  resources,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(inventory, null, 2) + '\n');
const byGroup = {};
for (const r of resources) byGroup[r.resourceGroup] = (byGroup[r.resourceGroup] ?? 0) + 1;
console.log(`Wrote ${OUT.slice(ROOT.length + 1)}: ${resources.length} resources in ${Object.keys(byGroup).length} resource groups.`);
for (const [g, n] of Object.entries(byGroup)) console.log(`  ${g}: ${n}`);
