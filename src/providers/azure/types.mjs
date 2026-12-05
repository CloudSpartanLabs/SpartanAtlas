// Azure resource type catalogue: readable labels, provider-neutral categories,
// and the official Azure architecture icon each type maps to.
//
// Icon paths are relative to the root of Microsoft's "Azure Public Service Icons"
// package (verified against Azure_Public_Service_Icons_V25.zip; see
// docs/icons.md). The icons themselves are not stored in this repository.

export const AZURE_ICON_PACKAGE = {
  name: 'Azure Public Service Icons',
  version: 'V25',
  file: 'Azure_Public_Service_Icons_V25.zip',
  url: 'https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip',
  sha256: 'f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339',
  terms: 'https://learn.microsoft.com/en-us/azure/architecture/icons/',
  retrieved: '2026-12-03',
};

/** type (lowercase) -> { label, category, icon? } */
export const AZURE_TYPES = {
  'microsoft.compute/virtualmachines': {
    label: 'Virtual machine', category: 'compute',
    icon: 'Icons/compute/10021-icon-service-Virtual-Machine.svg',
  },
  'microsoft.compute/virtualmachines/extensions': {
    // Microsoft's package has no icon for VM extensions; the readable label is shown instead.
    label: 'Virtual machine extension', category: 'compute',
  },
  'microsoft.compute/disks': {
    label: 'Managed disk', category: 'storage',
    icon: 'Icons/compute/10032-icon-service-Disks.svg',
  },
  'microsoft.network/networkinterfaces': {
    label: 'Network interface', category: 'network',
    icon: 'Icons/networking/10080-icon-service-Network-Interfaces.svg',
  },
  'microsoft.network/virtualnetworks': {
    label: 'Virtual network', category: 'network',
    icon: 'Icons/networking/10061-icon-service-Virtual-Networks.svg',
  },
  'microsoft.network/virtualnetworks/subnets': {
    label: 'Subnet', category: 'network',
    icon: 'Icons/networking/02742-icon-service-Subnet.svg',
  },
  'microsoft.network/networksecuritygroups': {
    label: 'Network security group', category: 'security',
    icon: 'Icons/networking/10067-icon-service-Network-Security-Groups.svg',
  },
  'microsoft.network/publicipaddresses': {
    label: 'Public IP address', category: 'network',
    icon: 'Icons/networking/10069-icon-service-Public-IP-Addresses.svg',
  },
  'microsoft.network/loadbalancers': {
    label: 'Load balancer', category: 'network',
    icon: 'Icons/networking/10062-icon-service-Load-Balancers.svg',
  },
  'microsoft.storage/storageaccounts': {
    label: 'Storage account', category: 'storage',
    icon: 'Icons/storage/10086-icon-service-Storage-Accounts.svg',
  },
  'microsoft.compute/snapshots': {
    label: 'Disk snapshot', category: 'storage',
    icon: 'Icons/compute/10026-icon-service-Disks-Snapshots.svg',
  },
  'microsoft.compute/restorepointcollections': {
    label: 'Restore point collection', category: 'storage',
    icon: 'Icons/compute/02818-icon-service-Restore-Points-Collections.svg',
  },
  'microsoft.compute/sshpublickeys': {
    label: 'SSH public key', category: 'security',
    icon: 'Icons/other/00412-icon-service-SSH-Keys.svg',
  },
  'microsoft.hybridcompute/machines': {
    label: 'Azure Arc machine', category: 'compute',
    icon: 'Icons/management + governance/01710-icon-service-Arc-Machines.svg',
  },
  'microsoft.hybridcompute/machines/extensions': {
    label: 'Azure Arc machine extension', category: 'compute',
    icon: 'Icons/general/10799-icon-service-Extensions.svg',
  },
  'microsoft.hybridcompute/machines/licenseprofiles': {
    // Microsoft's package has no icon for this type; the readable label is shown instead.
    label: 'Azure Arc license profile', category: 'management',
  },
  'microsoft.azurearcdata/sqlserverinstances': {
    label: 'Arc-enabled SQL Server', category: 'data',
    icon: 'Icons/other/01850-icon-service-Arc-SQL-Server.svg',
  },
  'microsoft.azurearcdata/sqlserverinstances/databases': {
    label: 'Arc-enabled SQL database', category: 'data',
    icon: 'Icons/databases/10130-icon-service-SQL-Database.svg',
  },
  'microsoft.network/networkwatchers': {
    label: 'Network watcher', category: 'network',
    icon: 'Icons/networking/10066-icon-service-Network-Watcher.svg',
  },
  'microsoft.network/virtualnetworkgateways': {
    label: 'Virtual network gateway', category: 'network',
    icon: 'Icons/networking/10063-icon-service-Virtual-Network-Gateways.svg',
  },
  'microsoft.network/localnetworkgateways': {
    label: 'Local network gateway', category: 'network',
    icon: 'Icons/networking/10077-icon-service-Local-Network-Gateways.svg',
  },
  'microsoft.compute/virtualmachinescalesets': {
    label: 'Virtual machine scale set', category: 'compute',
    icon: 'Icons/compute/10034-icon-service-VM-Scale-Sets.svg',
  },
  'microsoft.network/applicationgateways': {
    label: 'Application gateway', category: 'network',
    icon: 'Icons/networking/10076-icon-service-Application-Gateways.svg',
  },
  'microsoft.network/applicationgatewaywebapplicationfirewallpolicies': {
    label: 'Web application firewall policy', category: 'security',
    icon: 'Icons/networking/10362-icon-service-Web-Application-Firewall-Policies(WAF).svg',
  },
  'microsoft.network/azurefirewalls': {
    label: 'Azure Firewall', category: 'security',
    icon: 'Icons/networking/10084-icon-service-Firewalls.svg',
  },
  'microsoft.network/firewallpolicies': {
    label: 'Firewall policy', category: 'security',
    icon: 'Icons/networking/00272-icon-service-Azure-Firewall-Policy.svg',
  },
  'microsoft.network/bastionhosts': {
    label: 'Azure Bastion', category: 'security',
    icon: 'Icons/networking/02422-icon-service-Bastions.svg',
  },
  'microsoft.network/connections': {
    label: 'VPN connection', category: 'network',
    icon: 'Icons/networking/10081-icon-service-Connections.svg',
  },
  'microsoft.network/routetables': {
    label: 'Route table', category: 'network',
    icon: 'Icons/networking/10082-icon-service-Route-Tables.svg',
  },
  'microsoft.network/ddosprotectionplans': {
    label: 'DDoS protection plan', category: 'security',
    icon: 'Icons/networking/10072-icon-service-DDoS-Protection-Plans.svg',
  },
  'microsoft.network/privatednszones': {
    label: 'Private DNS zone', category: 'network',
    icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg',
  },
  'microsoft.network/privateendpoints': {
    label: 'Private endpoint', category: 'network',
    icon: 'Icons/other/02579-icon-service-Private-Endpoints.svg',
  },
  'microsoft.sql/servers': {
    label: 'Azure SQL logical server', category: 'data',
    icon: 'Icons/databases/10132-icon-service-SQL-Server.svg',
  },
  'microsoft.sql/servers/databases': {
    label: 'Azure SQL database', category: 'data',
    icon: 'Icons/databases/10130-icon-service-SQL-Database.svg',
  },
  'microsoft.documentdb/databaseaccounts': {
    label: 'Azure Cosmos DB account', category: 'data',
    icon: 'Icons/databases/10121-icon-service-Azure-Cosmos-DB.svg',
  },
  'microsoft.servicebus/namespaces': {
    label: 'Service Bus namespace', category: 'integration',
    icon: 'Icons/integration/10836-icon-service-Azure-Service-Bus.svg',
  },
  'microsoft.apimanagement/service': {
    label: 'API Management service', category: 'integration',
    icon: 'Icons/integration/10042-icon-service-API-Management-Services.svg',
  },
  'microsoft.automation/automationaccounts': {
    label: 'Automation account', category: 'management',
    icon: 'Icons/management + governance/00022-icon-service-Automation-Accounts.svg',
  },
  'microsoft.recoveryservices/vaults': {
    label: 'Recovery Services vault', category: 'management',
    icon: 'Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg',
  },
  'microsoft.operationsmanagement/solutions': {
    // Covers Microsoft Sentinel (SecurityInsights) and other workspace solutions, so no
    // single product icon fits; the readable label is shown instead.
    label: 'Log Analytics solution', category: 'management',
  },
  'microsoft.keyvault/vaults': {
    label: 'Key vault', category: 'security',
    icon: 'Icons/security/10245-icon-service-Key-Vaults.svg',
  },
  'microsoft.managedidentity/userassignedidentities': {
    label: 'Managed identity', category: 'identity',
    icon: 'Icons/identity/10227-icon-service-Managed-Identities.svg',
  },
  'microsoft.aad/domainservices': {
    label: 'Microsoft Entra Domain Services', category: 'identity',
    icon: 'Icons/identity/10222-icon-service-Entra-Domain-Services.svg',
  },
  'microsoft.operationalinsights/workspaces': {
    label: 'Log Analytics workspace', category: 'management',
    icon: 'Icons/monitor/00009-icon-service-Log-Analytics-Workspaces.svg',
  },
  'microsoft.insights/datacollectionrules': {
    label: 'Data collection rule', category: 'management',
    icon: 'Icons/other/01857-icon-service-Data-Collection-Rules.svg',
  },
  'microsoft.maintenance/maintenanceconfigurations': {
    label: 'Maintenance configuration', category: 'management',
    icon: 'Icons/compute/00195-icon-service-Maintenance-Configuration.svg',
  },
  'microsoft.eventhub/namespaces': {
    label: 'Event Hubs namespace', category: 'integration',
    icon: 'Icons/analytics/00039-icon-service-Event-Hubs.svg',
  },
  'microsoft.cognitiveservices/accounts': {
    label: 'Azure AI services account', category: 'other',
    icon: 'Icons/ai + machine learning/10162-icon-service-Cognitive-Services.svg',
  },
  'microsoft.cognitiveservices/accounts/projects': {
    label: 'Azure AI Foundry project', category: 'other',
    icon: 'Icons/ai + machine learning/036509415-icon-service-Foundry-Project.svg',
  },
  'microsoft.maps/accounts': {
    label: 'Azure Maps account', category: 'other',
    icon: 'Icons/iot/10185-icon-service-Azure-Maps-Accounts.svg',
  },
  'microsoft.web/staticsites': {
    label: 'Static web app', category: 'compute',
    icon: 'Icons/web/01007-icon-service-Static-Apps.svg',
  },
  'microsoft.powerplatform/accounts': {
    label: 'Power Platform account', category: 'integration',
    icon: 'Icons/integration/03335-icon-service-Power-Platform.svg',
  },
  'microsoft.resources/resourcegroups': {
    label: 'Resource group', category: 'management',
    icon: 'Icons/general/10007-icon-service-Resource-Groups.svg',
  },
};

/** A readable label for any Azure type, including ones not in the catalogue. */
export function describeAzureType(type) {
  const key = String(type).toLowerCase();
  if (key === 'spartanatlas/unrecognized-reference') {
    return { label: 'Unrecognized reference', category: 'other', type: key, mapped: false };
  }
  const known = AZURE_TYPES[key];
  if (known) return { ...known, type: key, mapped: true };
  const [namespace, ...rest] = key.split('/');
  const ns = namespace.replace(/^microsoft\./, '');
  const tail = rest.join(' / ') || key;
  return {
    label: `Azure ${ns} ${tail}`.trim(),
    category: 'other',
    type: key,
    mapped: false,
  };
}
