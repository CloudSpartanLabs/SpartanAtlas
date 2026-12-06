// Azure relationship mappings beyond the first set in normalize.mjs (REFERENCE_RULES).
//
// Two kinds of mapping live here, and every one records the Microsoft Learn page
// that documents the property it reads:
//
//   RELATION_RULES   a field holds another resource's ARM ID. The link is a
//                    'reference' (basis 'explicit', or 'unresolved' when the named
//                    resource is not in the inventory).
//   CONFIG_RELATIONS a setting names another resource by something other than its
//                    ID: a host name, an address, an object ID, a workspace ID.
//                    The link is basis 'configuration-derived' (derivation
//                    'inferred', with the reason) and is only made when exactly one
//                    resource in the inventory carries that value.
//
// Rules for this file:
//   * No link from a name that merely looks similar. A match is on an identifier
//     Azure assigns (host name, principal ID, workspace ID) or on a documented
//     setting that names the resource.
//   * No link from a secret. A configured value is used only when redact() leaves
//     it unchanged. Key Vault references in app settings are the one case read from
//     a value redact() would hide: only the vault's name is taken from it, and the
//     evidence carries the vault's resource ID, never the setting's value.
//   * This module imports nothing from normalize.mjs (which imports this one); the
//     helpers it needs arrive in the context object.

import { redact } from '../../report/facts.mjs';

const TEMPLATES = 'https://learn.microsoft.com/en-us/azure/templates/';
const REST = 'https://learn.microsoft.com/en-us/rest/api/';
const T = (page) => `${TEMPLATES}${page}`;
const R = (page) => `${REST}${page}`;

const NIC_IPCONFIGS = ['properties', 'virtualMachineProfile', 'networkProfile', 'networkInterfaceConfigurations', '*', 'properties', 'ipConfigurations', '*', 'properties'];

/**
 * Explicit references: `path` ('*' = every array element) holds an ARM resource ID.
 *   reverse   the field lives on the target side; the link points back at the record
 *   toParent  the ID names a child (an IP configuration, a peering); link to its parent
 *   nearest   link to the nearest ancestor of the ID that is in the inventory
 *             (an event subscription names a queue; the namespace is what was read)
 *   member    the ID is a NIC IP configuration; link to the NIC, or to the scale set
 *             when the interface belongs to a scale set instance
 */
export const RELATION_RULES = [
  // ---- Compute ------------------------------------------------------------------------
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'availabilitySet', 'id'], kind: 'availability-set', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'proximityPlacementGroup', 'id'], kind: 'proximity-group', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'host', 'id'], kind: 'dedicated-host', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'hostGroup', 'id'], kind: 'dedicated-host', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'virtualMachineScaleSet', 'id'], kind: 'scale-set', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'storageProfile', 'imageReference', 'id'], kind: 'image', docs: T('microsoft.compute/virtualmachines') },
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'proximityPlacementGroup', 'id'], kind: 'proximity-group', docs: T('microsoft.compute/virtualmachinescalesets') },
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'hostGroup', 'id'], kind: 'dedicated-host', docs: T('microsoft.compute/virtualmachinescalesets') },
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'virtualMachineProfile', 'storageProfile', 'imageReference', 'id'], kind: 'image', docs: T('microsoft.compute/virtualmachinescalesets') },
  { type: 'microsoft.compute/virtualmachinescalesets', path: [...NIC_IPCONFIGS, 'applicationSecurityGroups', '*', 'id'], kind: 'application-security-group', docs: T('microsoft.compute/virtualmachinescalesets') },
  { type: 'microsoft.compute/availabilitysets', path: ['properties', 'proximityPlacementGroup', 'id'], kind: 'proximity-group', docs: T('microsoft.compute/availabilitysets') },
  { type: 'microsoft.compute/availabilitysets', path: ['properties', 'virtualMachines', '*', 'id'], kind: 'availability-set', reverse: true, docs: T('microsoft.compute/availabilitysets') },
  { type: 'microsoft.compute/disks', path: ['properties', 'creationData', 'sourceResourceId'], kind: 'replica', docs: T('microsoft.compute/disks') },
  { type: 'microsoft.compute/disks', path: ['properties', 'creationData', 'imageReference', 'id'], kind: 'image', docs: T('microsoft.compute/disks') },
  { type: 'microsoft.compute/disks', path: ['properties', 'creationData', 'galleryImageReference', 'id'], kind: 'image', docs: T('microsoft.compute/disks') },
  { type: 'microsoft.compute/disks', path: ['properties', 'encryption', 'diskEncryptionSetId'], kind: 'disk-encryption', docs: T('microsoft.compute/disks') },
  { type: 'microsoft.compute/diskencryptionsets', path: ['properties', 'activeKey', 'sourceVault', 'id'], kind: 'key-vault', docs: T('microsoft.compute/diskencryptionsets') },
  { type: 'microsoft.compute/images', path: ['properties', 'sourceVirtualMachine', 'id'], kind: 'image-source', docs: T('microsoft.compute/images') },
  { type: 'microsoft.compute/images', path: ['properties', 'storageProfile', 'osDisk', 'managedDisk', 'id'], kind: 'image-source', docs: T('microsoft.compute/images') },
  { type: 'microsoft.compute/images', path: ['properties', 'storageProfile', 'osDisk', 'snapshot', 'id'], kind: 'image-source', docs: T('microsoft.compute/images') },
  { type: 'microsoft.compute/galleries/images/versions', path: ['properties', 'storageProfile', 'source', 'id'], kind: 'image-source', docs: T('microsoft.compute/galleries/images/versions') },
  { type: 'microsoft.compute/galleries/images/versions', path: ['properties', 'storageProfile', 'source', 'virtualMachineId'], kind: 'image-source', docs: T('microsoft.compute/galleries/images/versions') },
  { type: 'microsoft.compute/galleries/images/versions', path: ['properties', 'storageProfile', 'osDiskImage', 'source', 'id'], kind: 'image-source', docs: T('microsoft.compute/galleries/images/versions') },
  { type: 'microsoft.compute/hostgroups/hosts', path: ['properties', 'virtualMachines', '*', 'id'], kind: 'dedicated-host', reverse: true, docs: R('compute/dedicated-hosts/get') },

  // ---- Networking ---------------------------------------------------------------------
  { type: 'microsoft.network/networksecuritygroups', path: ['properties', 'securityRules', '*', 'properties', 'sourceApplicationSecurityGroups', '*', 'id'], kind: 'rule-group', docs: T('microsoft.network/networksecuritygroups') },
  { type: 'microsoft.network/networksecuritygroups', path: ['properties', 'securityRules', '*', 'properties', 'destinationApplicationSecurityGroups', '*', 'id'], kind: 'rule-group', docs: T('microsoft.network/networksecuritygroups') },
  { type: 'microsoft.network/publicipaddresses', path: ['properties', 'publicIPPrefix', 'id'], kind: 'public-ip-prefix', docs: T('microsoft.network/publicipaddresses') },
  { type: 'microsoft.network/publicipaddresses', path: ['properties', 'natGateway', 'id'], kind: 'public-ip', reverse: true, docs: T('microsoft.network/publicipaddresses') },
  { type: 'microsoft.network/publicipaddresses', path: ['properties', 'ddosSettings', 'ddosProtectionPlan', 'id'], kind: 'ddos-protection', docs: T('microsoft.network/publicipaddresses') },
  { type: 'microsoft.network/natgateways', path: ['properties', 'publicIpPrefixes', '*', 'id'], kind: 'public-ip-prefix', docs: T('microsoft.network/natgateways') },
  { type: 'microsoft.network/natgateways', path: ['properties', 'subnets', '*', 'id'], kind: 'nat-gateway', reverse: true, docs: R('virtualnetwork/nat-gateways/get') },
  { type: 'microsoft.network/loadbalancers', path: ['properties', 'frontendIPConfigurations', '*', 'properties', 'publicIPPrefix', 'id'], kind: 'public-ip-prefix', docs: T('microsoft.network/loadbalancers') },
  { type: 'microsoft.network/loadbalancers', path: ['properties', 'backendAddressPools', '*', 'properties', 'backendIPConfigurations', '*', 'id'], kind: 'backend-pool', reverse: true, member: true, docs: R('load-balancer/load-balancers/get') },
  { type: 'microsoft.network/applicationgateways', path: ['properties', 'backendAddressPools', '*', 'properties', 'backendIPConfigurations', '*', 'id'], kind: 'backend-pool', reverse: true, member: true, docs: T('microsoft.network/applicationgateways') },
  { type: 'microsoft.network/privateendpoints', path: ['properties', 'manualPrivateLinkServiceConnections', '*', 'properties', 'privateLinkServiceId'], kind: 'private-link', docs: T('microsoft.network/privateendpoints') },
  { type: 'microsoft.network/privateendpoints/privatednszonegroups', path: ['properties', 'privateDnsZoneConfigs', '*', 'properties', 'privateDnsZoneId'], kind: 'dns-zone', docs: T('microsoft.network/privateendpoints/privatednszonegroups') },
  { type: 'microsoft.network/privatelinkservices', path: ['properties', 'loadBalancerFrontendIpConfigurations', '*', 'id'], kind: 'load-balancer', toParent: true, docs: T('microsoft.network/privatelinkservices') },
  { type: 'microsoft.network/privatelinkservices', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet', docs: T('microsoft.network/privatelinkservices') },
  { type: 'microsoft.network/privatelinkservices', path: ['properties', 'privateEndpointConnections', '*', 'properties', 'privateEndpoint', 'id'], kind: 'private-link', reverse: true, docs: R('virtualnetwork/private-link-services/get') },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'managementIpConfiguration', 'properties', 'subnet', 'id'], kind: 'subnet', docs: T('microsoft.network/azurefirewalls') },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'managementIpConfiguration', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip', docs: T('microsoft.network/azurefirewalls') },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'virtualHub', 'id'], kind: 'virtual-hub', docs: T('microsoft.network/azurefirewalls') },
  { type: 'microsoft.network/firewallpolicies', path: ['properties', 'basePolicy', 'id'], kind: 'firewall-policy', docs: T('microsoft.network/firewallpolicies') },
  { type: 'microsoft.network/expressroutecircuits', path: ['properties', 'expressRoutePort', 'id'], kind: 'uses', docs: T('microsoft.network/expressroutecircuits') },
  { type: 'microsoft.network/expressroutegateways', path: ['properties', 'virtualHub', 'id'], kind: 'virtual-hub', docs: T('microsoft.network/expressroutegateways') },
  { type: 'microsoft.network/expressroutegateways', path: ['properties', 'expressRouteConnections', '*', 'properties', 'expressRouteCircuitPeering', 'id'], kind: 'circuit', toParent: true, docs: T('microsoft.network/expressroutegateways') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'virtualWan', 'id'], kind: 'virtual-wan', docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'vpnGateway', 'id'], kind: 'virtual-hub', reverse: true, docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'expressRouteGateway', 'id'], kind: 'virtual-hub', reverse: true, docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'p2SVpnGateway', 'id'], kind: 'virtual-hub', reverse: true, docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'azureFirewall', 'id'], kind: 'virtual-hub', reverse: true, docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs', path: ['properties', 'securityPartnerProvider', 'id'], kind: 'virtual-hub', reverse: true, docs: T('microsoft.network/virtualhubs') },
  { type: 'microsoft.network/virtualhubs/hubvirtualnetworkconnections', path: ['properties', 'remoteVirtualNetwork', 'id'], kind: 'hub-connection', docs: T('microsoft.network/virtualhubs/hubvirtualnetworkconnections') },
  { type: 'microsoft.network/vpngateways', path: ['properties', 'virtualHub', 'id'], kind: 'virtual-hub', docs: T('microsoft.network/vpngateways') },
  { type: 'microsoft.network/vpngateways', path: ['properties', 'connections', '*', 'properties', 'remoteVpnSite', 'id'], kind: 'vpn-site', docs: T('microsoft.network/vpngateways') },
  { type: 'microsoft.network/vpnsites', path: ['properties', 'virtualWan', 'id'], kind: 'virtual-wan', docs: T('microsoft.network/vpnsites') },
  { type: 'microsoft.network/frontdoors', path: ['properties', 'frontendEndpoints', '*', 'properties', 'webApplicationFirewallPolicyLink', 'id'], kind: 'firewall-policy', docs: T('microsoft.network/frontdoors') },
  { type: 'microsoft.cdn/profiles/origingroups/origins', path: ['properties', 'azureOrigin', 'id'], kind: 'backend', docs: T('microsoft.cdn/profiles/origingroups/origins') },
  { type: 'microsoft.cdn/profiles/origingroups/origins', path: ['properties', 'sharedPrivateLinkResource', 'privateLink', 'id'], kind: 'private-link', docs: T('microsoft.cdn/profiles/origingroups/origins') },
  { type: 'microsoft.cdn/profiles/securitypolicies', path: ['properties', 'parameters', 'wafPolicy', 'id'], kind: 'firewall-policy', docs: T('microsoft.cdn/profiles/securitypolicies') },
  { type: 'microsoft.network/trafficmanagerprofiles', path: ['properties', 'endpoints', '*', 'properties', 'targetResourceId'], kind: 'backend', docs: T('microsoft.network/trafficmanagerprofiles') },
  { type: 'microsoft.network/dnsresolvers', path: ['properties', 'virtualNetwork', 'id'], kind: 'virtual-network', docs: T('microsoft.network/dnsresolvers') },

  // ---- Any type: the private endpoint connections a service lists -----------------------
  { type: '*', path: ['properties', 'privateEndpointConnections', '*', 'properties', 'privateEndpoint', 'id'], kind: 'private-link', reverse: true, docs: R('sql/servers/get'), note: 'Documented per service on its REST "Get" page (checked for SQL servers, Cosmos DB accounts, key vaults, Private Link services, Service Bus and Event Hubs namespaces).' },

  // ---- Storage and databases ------------------------------------------------------------
  { type: 'microsoft.storage/storageaccounts', path: ['properties', 'encryption', 'identity', 'userAssignedIdentity'], kind: 'identity', docs: T('microsoft.storage/storageaccounts') },
  { type: 'microsoft.sql/servers/databases', path: ['properties', 'elasticPoolId'], kind: 'elastic-pool', docs: T('microsoft.sql/servers/databases') },
  { type: 'microsoft.sql/servers/databases', path: ['properties', 'sourceDatabaseId'], kind: 'replica', docs: T('microsoft.sql/servers/databases') },
  { type: 'microsoft.sql/servers/databases', path: ['properties', 'failoverGroupId'], kind: 'uses', docs: R('sql/databases/get') },
  { type: 'microsoft.sql/servers', path: ['properties', 'primaryUserAssignedIdentityId'], kind: 'identity', docs: T('microsoft.sql/servers') },
  { type: 'microsoft.sql/managedinstances', path: ['properties', 'subnetId'], kind: 'subnet', docs: T('microsoft.sql/managedinstances') },
  { type: 'microsoft.sql/managedinstances', path: ['properties', 'instancePoolId'], kind: 'uses', docs: T('microsoft.sql/managedinstances') },
  { type: 'microsoft.documentdb/databaseaccounts', path: ['properties', 'virtualNetworkRules', '*', 'id'], kind: 'network-rule', docs: T('microsoft.documentdb/databaseaccounts') },
  { type: 'microsoft.dbforpostgresql/flexibleservers', path: ['properties', 'network', 'delegatedSubnetResourceId'], kind: 'subnet', docs: T('microsoft.dbforpostgresql/flexibleservers') },
  { type: 'microsoft.dbforpostgresql/flexibleservers', path: ['properties', 'network', 'privateDnsZoneArmResourceId'], kind: 'dns-zone', docs: T('microsoft.dbforpostgresql/flexibleservers') },
  { type: 'microsoft.dbforpostgresql/flexibleservers', path: ['properties', 'sourceServerResourceId'], kind: 'replica', docs: T('microsoft.dbforpostgresql/flexibleservers') },
  { type: 'microsoft.dbformysql/flexibleservers', path: ['properties', 'network', 'delegatedSubnetResourceId'], kind: 'subnet', docs: T('microsoft.dbformysql/flexibleservers') },
  { type: 'microsoft.dbformysql/flexibleservers', path: ['properties', 'network', 'privateDnsZoneResourceId'], kind: 'dns-zone', docs: T('microsoft.dbformysql/flexibleservers') },
  { type: 'microsoft.dbformysql/flexibleservers', path: ['properties', 'sourceServerResourceId'], kind: 'replica', docs: T('microsoft.dbformysql/flexibleservers') },
  { type: 'microsoft.cache/redis', path: ['properties', 'subnetId'], kind: 'subnet', docs: T('microsoft.cache/redis') },

  // ---- Applications -----------------------------------------------------------------------
  { type: 'microsoft.web/sites', path: ['properties', 'hostingEnvironmentProfile', 'id'], kind: 'environment', docs: T('microsoft.web/sites') },
  { type: 'microsoft.web/sites', path: ['properties', 'keyVaultReferenceIdentity'], kind: 'identity', docs: T('microsoft.web/sites') },
  { type: 'microsoft.web/sites/slots', path: ['properties', 'serverFarmId'], kind: 'app-service-plan', docs: T('microsoft.web/sites/slots') },
  { type: 'microsoft.web/sites/slots', path: ['properties', 'virtualNetworkSubnetId'], kind: 'subnet', docs: T('microsoft.web/sites/slots') },
  { type: 'microsoft.web/sites/slots', path: ['properties', 'hostingEnvironmentProfile', 'id'], kind: 'environment', docs: T('microsoft.web/sites/slots') },
  { type: 'microsoft.web/sites/slots', path: ['properties', 'keyVaultReferenceIdentity'], kind: 'identity', docs: T('microsoft.web/sites/slots') },
  { type: 'microsoft.web/serverfarms', path: ['properties', 'hostingEnvironmentProfile', 'id'], kind: 'environment', docs: T('microsoft.web/serverfarms') },
  { type: 'microsoft.logic/workflows', path: ['properties', 'integrationAccount', 'id'], kind: 'uses', docs: T('microsoft.logic/workflows') },
  { type: 'microsoft.logic/workflows', path: ['properties', 'integrationServiceEnvironment', 'id'], kind: 'environment', docs: T('microsoft.logic/workflows') },
  { type: 'microsoft.apimanagement/service', path: ['properties', 'virtualNetworkConfiguration', 'subnetResourceId'], kind: 'subnet', docs: T('microsoft.apimanagement/service') },
  { type: 'microsoft.apimanagement/service', path: ['properties', 'additionalLocations', '*', 'virtualNetworkConfiguration', 'subnetResourceId'], kind: 'subnet', docs: T('microsoft.apimanagement/service') },
  { type: 'microsoft.apimanagement/service', path: ['properties', 'publicIpAddressId'], kind: 'public-ip', docs: T('microsoft.apimanagement/service') },

  // ---- Containers -------------------------------------------------------------------------
  { type: 'microsoft.containerservice/managedclusters', path: ['properties', 'agentPoolProfiles', '*', 'podSubnetID'], kind: 'subnet', docs: T('microsoft.containerservice/managedclusters') },
  { type: 'microsoft.containerservice/managedclusters', path: ['properties', 'identityProfile', 'kubeletidentity', 'resourceId'], kind: 'identity', docs: T('microsoft.containerservice/managedclusters') },
  { type: 'microsoft.containerservice/managedclusters', path: ['properties', 'networkProfile', 'loadBalancerProfile', 'effectiveOutboundIPs', '*', 'id'], kind: 'public-ip', docs: R('aks/managed-clusters/get') },
  { type: 'microsoft.containerservice/managedclusters', path: ['properties', 'diskEncryptionSetID'], kind: 'disk-encryption', docs: T('microsoft.containerservice/managedclusters') },
  { type: 'microsoft.app/containerapps', path: ['properties', 'managedEnvironmentId'], kind: 'environment', docs: T('microsoft.app/containerapps') },
  { type: 'microsoft.app/containerapps', path: ['properties', 'environmentId'], kind: 'environment', docs: T('microsoft.app/containerapps') },
  { type: 'microsoft.app/containerapps', path: ['properties', 'configuration', 'registries', '*', 'identity'], kind: 'identity', docs: T('microsoft.app/containerapps') },
  { type: 'microsoft.app/managedenvironments', path: ['properties', 'vnetConfiguration', 'infrastructureSubnetId'], kind: 'subnet', docs: T('microsoft.app/managedenvironments') },
  { type: 'microsoft.containerinstance/containergroups', path: ['properties', 'subnetIds', '*', 'id'], kind: 'subnet', docs: T('microsoft.containerinstance/containergroups') },
  { type: 'microsoft.containerinstance/containergroups', path: ['properties', 'diagnostics', 'logAnalytics', 'workspaceResourceId'], kind: 'workspace', docs: T('microsoft.containerinstance/containergroups') },

  // ---- Monitoring ---------------------------------------------------------------------------
  { type: 'microsoft.insights/components', path: ['properties', 'WorkspaceResourceId'], kind: 'workspace', docs: T('microsoft.insights/components') },
  { type: 'microsoft.insights/actiongroups', path: ['properties', 'automationRunbookReceivers', '*', 'automationAccountId'], kind: 'notifies', docs: T('microsoft.insights/actiongroups') },
  { type: 'microsoft.insights/actiongroups', path: ['properties', 'azureFunctionReceivers', '*', 'functionAppResourceId'], kind: 'notifies', docs: T('microsoft.insights/actiongroups') },
  { type: 'microsoft.insights/actiongroups', path: ['properties', 'logicAppReceivers', '*', 'resourceId'], kind: 'notifies', docs: T('microsoft.insights/actiongroups') },
  { type: 'microsoft.insights/metricalerts', path: ['properties', 'scopes', '*'], kind: 'alert-scope', resourceOnly: true, docs: T('microsoft.insights/metricalerts') },
  { type: 'microsoft.insights/metricalerts', path: ['properties', 'actions', '*', 'actionGroupId'], kind: 'action-group', docs: T('microsoft.insights/metricalerts') },
  { type: 'microsoft.insights/scheduledqueryrules', path: ['properties', 'scopes', '*'], kind: 'alert-scope', resourceOnly: true, docs: T('microsoft.insights/scheduledqueryrules') },
  { type: 'microsoft.insights/scheduledqueryrules', path: ['properties', 'actions', 'actionGroups', '*'], kind: 'action-group', docs: T('microsoft.insights/scheduledqueryrules') },
  { type: 'microsoft.insights/activitylogalerts', path: ['properties', 'scopes', '*'], kind: 'alert-scope', resourceOnly: true, docs: T('microsoft.insights/activitylogalerts') },
  { type: 'microsoft.insights/activitylogalerts', path: ['properties', 'actions', 'actionGroups', '*', 'actionGroupId'], kind: 'action-group', docs: T('microsoft.insights/activitylogalerts') },
  { type: 'microsoft.insights/diagnosticsettings', path: ['properties', 'workspaceId'], kind: 'workspace', docs: T('microsoft.insights/diagnosticsettings') },
  { type: 'microsoft.insights/diagnosticsettings', path: ['properties', 'storageAccountId'], kind: 'storage', docs: T('microsoft.insights/diagnosticsettings') },
  { type: 'microsoft.insights/diagnosticsettings', path: ['properties', 'eventHubAuthorizationRuleId'], kind: 'event-destination', nearest: true, docs: T('microsoft.insights/diagnosticsettings') },
  { type: 'microsoft.insights/autoscalesettings', path: ['properties', 'targetResourceUri'], kind: 'alert-scope', docs: T('microsoft.insights/autoscalesettings') },

  // ---- Integration --------------------------------------------------------------------------
  { type: 'microsoft.eventgrid/systemtopics', path: ['properties', 'source'], kind: 'event-source', resourceOnly: true, docs: T('microsoft.eventgrid/systemtopics') },
  ...['microsoft.eventgrid/eventsubscriptions', 'microsoft.eventgrid/systemtopics/eventsubscriptions', 'microsoft.eventgrid/topics/eventsubscriptions'].flatMap((type) => [
    { type, path: ['properties', 'destination', 'properties', 'resourceId'], kind: 'event-destination', nearest: true, docs: T(type) },
    { type, path: ['properties', 'deadLetterDestination', 'properties', 'resourceId'], kind: 'storage', docs: T(type) },
  ]),
  { type: 'microsoft.eventhub/namespaces', path: ['properties', 'clusterArmId'], kind: 'uses', docs: T('microsoft.eventhub/namespaces') },

  // ---- Analytics ----------------------------------------------------------------------------
  { type: 'microsoft.datafactory/factories', path: ['properties', 'purviewConfiguration', 'purviewResourceId'], kind: 'uses', docs: T('microsoft.datafactory/factories') },
  { type: 'microsoft.synapse/workspaces', path: ['properties', 'defaultDataLakeStorage', 'resourceId'], kind: 'storage', docs: T('microsoft.synapse/workspaces') },
  { type: 'microsoft.synapse/workspaces', path: ['properties', 'virtualNetworkProfile', 'computeSubnetId'], kind: 'subnet', docs: T('microsoft.synapse/workspaces') },
  { type: 'microsoft.synapse/workspaces', path: ['properties', 'purviewConfiguration', 'purviewResourceId'], kind: 'uses', docs: T('microsoft.synapse/workspaces') },
  { type: 'microsoft.databricks/workspaces', path: ['properties', 'parameters', 'customVirtualNetworkId', 'value'], kind: 'virtual-network', docs: T('microsoft.databricks/workspaces') },
  { type: 'microsoft.kusto/clusters', path: ['properties', 'virtualNetworkConfiguration', 'subnetId'], kind: 'subnet', docs: T('microsoft.kusto/clusters') },

  // ---- Child and instance records (discovery's -ResourceDetail) and the types they belong to ----
  { type: 'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems', path: ['properties', 'policyId'], kind: 'backup-policy', docs: T('microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems') },
  { type: 'microsoft.dataprotection/backupvaults/backupinstances', path: ['properties', 'policyInfo', 'policyId'], kind: 'backup-policy', docs: T('microsoft.dataprotection/backupvaults/backupinstances') },
  { type: 'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems', path: ['properties', 'providerSpecificDetails', 'fabricObjectId'], kind: 'protects', docs: R('site-recovery/replication-protected-items/get'), note: 'Azure-to-Azure replication only; other providers name the source machine differently' },
  { type: 'microsoft.desktopvirtualization/hostpools/sessionhosts', path: ['properties', 'resourceId'], kind: 'session-host-machine', docs: R('desktopvirtualization/session-hosts/get') },
  { type: 'microsoft.sqlvirtualmachine/sqlvirtualmachines', path: ['properties', 'virtualMachineResourceId'], kind: 'sql-machine', docs: T('microsoft.sqlvirtualmachine/sqlvirtualmachines') },
  { type: 'microsoft.redhatopenshift/openshiftclusters', path: ['properties', 'masterProfile', 'subnetId'], kind: 'subnet', docs: T('microsoft.redhatopenshift/openshiftclusters') },
  { type: 'microsoft.redhatopenshift/openshiftclusters', path: ['properties', 'workerProfiles', '*', 'subnetId'], kind: 'subnet', docs: T('microsoft.redhatopenshift/openshiftclusters') },
  { type: 'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet', docs: R('virtualnetwork/network-interfaces/list-virtual-machine-scale-set-vm-network-interfaces') },
  { type: 'microsoft.network/dnszones/a', path: ['properties', 'targetResource', 'id'], kind: 'alias-target', docs: T('microsoft.network/dnszones/a') },
  { type: 'microsoft.network/dnszones/cname', path: ['properties', 'targetResource', 'id'], kind: 'alias-target', docs: T('microsoft.network/dnszones/cname') },
  { type: 'microsoft.hybridcompute/machines/licenseprofiles', path: ['properties', 'esuProfile', 'assignedLicense'], kind: 'license', docs: T('microsoft.hybridcompute/machines/licenseprofiles') },

  // ---- Backup and recovery (only when the inventory carries these records) -------------------
  { type: 'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems', path: ['properties', 'sourceResourceId'], kind: 'protects', docs: T('microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems') },
  { type: 'microsoft.dataprotection/backupvaults/backupinstances', path: ['properties', 'dataSourceInfo', 'resourceID'], kind: 'protects', docs: T('microsoft.dataprotection/backupvaults/backupinstances') },

  // ---- AI -----------------------------------------------------------------------------------
  { type: 'microsoft.cognitiveservices/accounts', path: ['properties', 'networkAcls', 'virtualNetworkRules', '*', 'id'], kind: 'network-rule', docs: T('microsoft.cognitiveservices/accounts') },
  { type: 'microsoft.cognitiveservices/accounts', path: ['properties', 'userOwnedStorage', '*', 'resourceId'], kind: 'storage', docs: T('microsoft.cognitiveservices/accounts') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'storageAccount'], kind: 'storage', docs: T('microsoft.machinelearningservices/workspaces') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'keyVault'], kind: 'key-vault', docs: T('microsoft.machinelearningservices/workspaces') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'applicationInsights'], kind: 'app-insights', docs: T('microsoft.machinelearningservices/workspaces') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'containerRegistry'], kind: 'registry', docs: T('microsoft.machinelearningservices/workspaces') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'hubResourceId'], kind: 'uses', docs: T('microsoft.machinelearningservices/workspaces') },
  { type: 'microsoft.machinelearningservices/workspaces', path: ['properties', 'primaryUserAssignedIdentity'], kind: 'identity', docs: T('microsoft.machinelearningservices/workspaces') },

  // ---- Hybrid -------------------------------------------------------------------------------
  { type: 'microsoft.hybridcompute/machines', path: ['properties', 'parentClusterResourceId'], kind: 'host', docs: T('microsoft.hybridcompute/machines') },
  { type: 'microsoft.hybridcompute/machines', path: ['properties', 'privateLinkScopeResourceId'], kind: 'uses', docs: T('microsoft.hybridcompute/machines') },
  { type: 'microsoft.kubernetes/connectedclusters', path: ['properties', 'privateLinkScopeResourceId'], kind: 'uses', docs: T('microsoft.kubernetes/connectedclusters') },
];

/** Plain-language phrasing for the relationship kinds this module adds. */
export const EXTRA_RELATIONSHIP_TEXT = {
  'backup-policy': 'is backed up under policy',
  'session-host-machine': 'is the session host on',
  'sql-machine': 'is SQL Server on',
  'alias-target': 'is an alias record for',
  license: 'is assigned license',
  calls: 'was recorded calling',
  'availability-set': 'is in availability set',
  'proximity-group': 'is placed in proximity placement group',
  'dedicated-host': 'runs on dedicated host',
  'scale-set': 'is an instance of scale set',
  image: 'was created from image',
  'image-source': 'was captured from',
  'disk-encryption': 'is encrypted with disk encryption set',
  'key-vault': 'uses key vault',
  storage: 'uses storage account',
  registry: 'pulls images from container registry',
  'app-insights': 'sends telemetry to Application Insights',
  'elastic-pool': 'is in elastic pool',
  replica: 'is a copy or replica of',
  'dns-zone': 'registers names in private DNS zone',
  environment: 'runs in environment',
  'node-pool': 'runs its nodes on',
  'access-policy': 'is granted access by an access policy of',
  'action-group': 'notifies through action group',
  notifies: 'notifies',
  'alert-scope': 'watches',
  'event-source': 'receives events from',
  'event-destination': 'delivers events to',
  backend: 'sends traffic to back end',
  'virtual-hub': 'is deployed in virtual hub',
  'virtual-wan': 'belongs to virtual WAN',
  'hub-connection': 'connects the virtual hub to virtual network',
  'vpn-site': 'connects to VPN site',
  'load-balancer': 'is published through load balancer',
  'public-ip-prefix': 'takes addresses from public IP prefix',
  'rule-group': 'names application security group in a rule',
  protects: 'backs up',
  'virtual-network': 'is deployed into virtual network',
  'resolves-to': 'resolves to the address of',
  uses: 'uses',
};

/**
 * Configuration-derived and inferred mappings, as data for the coverage matrix. The
 * code for each is in extractAzureRelations() below, under the same `id`.
 *   basis        'configuration-derived' | 'inferred'
 *   confidence   'high' | 'medium' | 'low'
 */
export const CONFIG_RELATIONS = [
  { id: 'appgw-backend-host', type: 'microsoft.network/applicationgateways', field: 'properties.backendAddressPools[*].properties.backendAddresses[*].fqdn | ipAddress', kind: 'backend', basis: 'configuration-derived', confidence: 'high', match: 'host name or public IP address of one resource; a private IP address match is inferred, medium', docs: T('microsoft.network/applicationgateways') },
  { id: 'frontdoor-backend-host', type: 'microsoft.network/frontdoors', field: 'properties.backendPools[*].properties.backends[*].address', kind: 'backend', basis: 'configuration-derived', confidence: 'high', match: 'host name or public IP address of one resource', docs: T('microsoft.network/frontdoors') },
  { id: 'afd-origin-host', type: 'microsoft.cdn/profiles/origingroups/origins', field: 'properties.hostName', kind: 'backend', basis: 'configuration-derived', confidence: 'high', match: 'host name or public IP address of one resource', docs: T('microsoft.cdn/profiles/origingroups/origins') },
  { id: 'traffic-manager-target', type: 'microsoft.network/trafficmanagerprofiles', field: 'properties.endpoints[*].properties.target', kind: 'backend', basis: 'configuration-derived', confidence: 'high', match: 'host name or public IP address of one resource', docs: T('microsoft.network/trafficmanagerprofiles') },
  { id: 'vm-boot-diagnostics', type: 'microsoft.compute/virtualmachines', field: 'properties.diagnosticsProfile.bootDiagnostics.storageUri', kind: 'storage', basis: 'configuration-derived', confidence: 'high', match: 'blob endpoint host of one storage account', docs: T('microsoft.compute/virtualmachines') },
  { id: 'storage-cmk-vault', type: 'microsoft.storage/storageaccounts', field: 'properties.encryption.keyvaultproperties.keyvaulturi', kind: 'key-vault', basis: 'configuration-derived', confidence: 'high', match: 'vault URI host of one key vault', docs: T('microsoft.storage/storageaccounts') },
  { id: 'cognitive-cmk-vault', type: 'microsoft.cognitiveservices/accounts', field: 'properties.encryption.keyVaultProperties.keyVaultUri', kind: 'key-vault', basis: 'configuration-derived', confidence: 'high', match: 'vault URI host of one key vault', docs: T('microsoft.cognitiveservices/accounts') },
  { id: 'synapse-data-lake', type: 'microsoft.synapse/workspaces', field: 'properties.defaultDataLakeStorage.accountUrl', kind: 'storage', basis: 'configuration-derived', confidence: 'high', match: 'endpoint host of one storage account', docs: T('microsoft.synapse/workspaces') },
  { id: 'container-app-registry', type: 'microsoft.app/containerapps', field: 'properties.configuration.registries[*].server', kind: 'registry', basis: 'configuration-derived', confidence: 'high', match: 'login server of one container registry', docs: T('microsoft.app/containerapps') },
  { id: 'container-group-registry', type: 'microsoft.containerinstance/containergroups', field: 'properties.imageRegistryCredentials[*].server | properties.containers[*].properties.image', kind: 'registry', basis: 'configuration-derived', confidence: 'high', match: 'login server of one container registry', docs: T('microsoft.containerinstance/containergroups') },
  { id: 'container-env-workspace', type: 'microsoft.app/managedenvironments', field: 'properties.appLogsConfiguration.logAnalyticsConfiguration.customerId', kind: 'workspace', basis: 'configuration-derived', confidence: 'high', match: 'properties.customerId of one Log Analytics workspace', docs: T('microsoft.app/managedenvironments') },
  { id: 'container-group-workspace', type: 'microsoft.containerinstance/containergroups', field: 'properties.diagnostics.logAnalytics.workspaceId', kind: 'workspace', basis: 'configuration-derived', confidence: 'high', match: 'properties.customerId of one Log Analytics workspace', docs: T('microsoft.containerinstance/containergroups') },
  { id: 'key-vault-access-policy', type: 'microsoft.keyvault/vaults', field: 'properties.accessPolicies[*].objectId', kind: 'access-policy', basis: 'configuration-derived', confidence: 'high', match: 'principal ID of one managed identity (system-assigned or user-assigned)', docs: T('microsoft.keyvault/vaults') },
  { id: 'app-setting-key-vault', type: 'microsoft.web/sites', field: 'properties.siteConfig.appSettings[*] (Key Vault reference)', kind: 'key-vault', basis: 'configuration-derived', confidence: 'high', match: 'vault named in an @Microsoft.KeyVault(...) reference; only the vault name is read, never the value', docs: 'https://learn.microsoft.com/en-us/azure/app-service/app-service-key-vault-references' },
  { id: 'function-host-storage', type: 'microsoft.web/sites', field: 'properties.siteConfig.appSettings[name=AzureWebJobsStorage__accountName]', kind: 'storage', basis: 'configuration-derived', confidence: 'medium', match: 'one storage account with that name', docs: 'https://learn.microsoft.com/en-us/azure/azure-functions/manage-connections' },
  { id: 'databricks-subnets', type: 'microsoft.databricks/workspaces', field: 'properties.parameters.customPublicSubnetName.value | customPrivateSubnetName.value', kind: 'subnet', basis: 'configuration-derived', confidence: 'high', match: 'subnet of that name in the virtual network named by customVirtualNetworkId', docs: T('microsoft.databricks/workspaces') },
  { id: 'aks-node-resource-group', type: 'microsoft.containerservice/managedclusters', field: 'properties.nodeResourceGroup', kind: 'node-pool', basis: 'configuration-derived', confidence: 'medium', match: 'scale sets in the named resource group of the same subscription', docs: T('microsoft.containerservice/managedclusters') },
  { id: 'aks-acr-role', type: 'microsoft.containerservice/managedclusters', field: 'properties.identityProfile.kubeletidentity.objectId + governance.roleAssignments[*]', kind: 'registry', basis: 'inferred', confidence: 'medium', match: 'the kubelet identity holds an AcrPull (or broader) role on a container registry', docs: 'https://learn.microsoft.com/en-us/azure/aks/cluster-container-registry-integration' },
  { id: 'dns-a-record', type: 'microsoft.network/privatednszones/a', field: 'properties.aRecords[*].ipv4Address', kind: 'resolves-to', basis: 'inferred', confidence: 'medium', match: 'one resource in the inventory with that private IP address', docs: T('microsoft.network/privatednszones/a') },
  { id: 'dns-public-a-record', type: 'microsoft.network/dnszones/a', field: 'properties.ARecords[*].ipv4Address', kind: 'resolves-to', basis: 'inferred', confidence: 'medium', match: 'one public IP address resource with exactly that address', docs: T('microsoft.network/dnszones/a') },
  { id: 'dns-cname-record', type: 'microsoft.network/dnszones/cname', field: 'properties.CNAMERecord.cname', kind: 'resolves-to', basis: 'inferred', confidence: 'medium', match: 'one resource whose documented host name is exactly that name', docs: T('microsoft.network/dnszones/cname') },
  { id: 'dns-private-cname-record', type: 'microsoft.network/privatednszones/cname', field: 'properties.cnameRecord.cname', kind: 'resolves-to', basis: 'inferred', confidence: 'medium', match: 'one resource whose documented host name is exactly that name', docs: T('microsoft.network/privatednszones/cname') },
  { id: 'route-next-hop', type: 'microsoft.network/routetables', field: 'properties.routes[*].properties.nextHopIpAddress', kind: 'next-hop', basis: 'inferred', confidence: 'medium', match: 'one resource with that private IP address', docs: T('microsoft.network/routetables') },
];

/** Where an Azure-assigned host name or address of a resource is read from. */
export const HOST_SOURCES = [
  { type: 'microsoft.web/sites', paths: [['properties', 'defaultHostName'], ['properties', 'hostNames', '*']], docs: R('appservice/web-apps/get') },
  { type: 'microsoft.web/sites/slots', paths: [['properties', 'defaultHostName'], ['properties', 'hostNames', '*']], docs: R('appservice/web-apps/get') },
  { type: 'microsoft.web/staticsites', paths: [['properties', 'defaultHostname']], docs: T('microsoft.web/staticsites') },
  { type: 'microsoft.storage/storageaccounts', paths: ['blob', 'dfs', 'file', 'queue', 'table', 'web'].map((k) => ['properties', 'primaryEndpoints', k]), docs: T('microsoft.storage/storageaccounts') },
  { type: 'microsoft.keyvault/vaults', paths: [['properties', 'vaultUri']], docs: T('microsoft.keyvault/vaults') },
  { type: 'microsoft.containerregistry/registries', paths: [['properties', 'loginServer']], docs: T('microsoft.containerregistry/registries') },
  { type: 'microsoft.sql/servers', paths: [['properties', 'fullyQualifiedDomainName']], docs: R('sql/servers/get') },
  { type: 'microsoft.sql/managedinstances', paths: [['properties', 'fullyQualifiedDomainName']], docs: R('sql/managed-instances/get') },
  { type: 'microsoft.documentdb/databaseaccounts', paths: [['properties', 'documentEndpoint']], docs: T('microsoft.documentdb/databaseaccounts') },
  { type: 'microsoft.servicebus/namespaces', paths: [['properties', 'serviceBusEndpoint']], docs: R('servicebus/controlplane-stable/namespaces/get') },
  { type: 'microsoft.apimanagement/service', paths: [['properties', 'gatewayUrl']], docs: R('apimanagement/api-management-service/get') },
  { type: 'microsoft.cache/redis', paths: [['properties', 'hostName']], docs: R('redis/redis/get') },
  { type: 'microsoft.eventgrid/topics', paths: [['properties', 'endpoint']], docs: R('eventgrid/controlplane/topics/get') },
  { type: 'microsoft.cognitiveservices/accounts', paths: [['properties', 'endpoint']], docs: T('microsoft.cognitiveservices/accounts') },
  { type: 'microsoft.app/containerapps', paths: [['properties', 'configuration', 'ingress', 'fqdn']], docs: T('microsoft.app/containerapps') },
  { type: 'microsoft.network/publicipaddresses', paths: [['properties', 'dnsSettings', 'fqdn'], ['properties', 'ipAddress']], docs: T('microsoft.network/publicipaddresses') },
  { type: 'microsoft.network/frontdoors', paths: [['properties', 'frontendEndpoints', '*', 'properties', 'hostName']], docs: T('microsoft.network/frontdoors') },
  { type: 'microsoft.cdn/profiles/afdendpoints', paths: [['properties', 'hostName']], docs: T('microsoft.cdn/profiles/afdendpoints') },
];

/** Built-in roles that let an identity pull images from a registry (lower case). */
const REGISTRY_PULL_ROLES = new Set(['acrpull', 'acrpush', 'contributor', 'owner', 'container registry repository reader', 'container registry repository writer', 'container registry repository contributor']);

const lower = (v) => String(v ?? '').toLowerCase();
const fieldText = (path) => path.reduce((s, p) => (p === '*' ? `${s}[*]` : s ? `${s}.${p}` : String(p)), '');

function expand(obj, path) {
  const out = [];
  const walk = (cur, rest, tokens) => {
    if (cur == null) return;
    if (rest.length === 0) { out.push([tokens, cur]); return; }
    const [head, ...tail] = rest;
    if (head === '*') { if (Array.isArray(cur)) cur.forEach((v, i) => walk(v, tail, [...tokens, i])); return; }
    if (typeof cur !== 'object') return;
    walk(cur[head], tail, [...tokens, head]);
  };
  walk(obj, path, []);
  return out;
}

/** The host of a URL or "host:port/path" text, lower case; null when there is none. */
export function hostOf(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim().toLowerCase();
  if (!text || /\s/.test(text)) return null;
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  if (text.includes('@')) return null; // never read a host out of a value that carries sign-in details
  text = text.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(text) ? text : null;
}

const RULES_BY_TYPE = new Map();
for (const rule of RELATION_RULES) {
  if (!RULES_BY_TYPE.has(rule.type)) RULES_BY_TYPE.set(rule.type, []);
  RULES_BY_TYPE.get(rule.type).push(rule);
}

/** Every relationship kind a type has a mapping for, here or in the first rule set. */
export function relationshipKindsFor(type, firstRules = []) {
  const kinds = new Set();
  for (const r of firstRules) if (r.type === type) kinds.add(r.kind);
  for (const r of RULES_BY_TYPE.get(type) ?? []) kinds.add(r.kind);
  for (const r of CONFIG_RELATIONS) if (r.type === type) kinds.add(r.kind);
  return [...kinds].sort();
}

/**
 * Add the links described above to a graph under construction.
 *
 * @param {object} ctx
 *   inv            the parsed inventory
 *   records        [{ nodeId, data, tokens, type, embeddedIn? }]
 *   nodes          Map of node id -> node
 *   addEdge        (from, to, kind, derivation, evidence, reason?, { basis, confidence }?)
 *   ensureTarget   (armId) -> node id (creates an unresolved node when needed)
 *   ev             (tokens, recordTokens, extra) -> evidence entry
 *   parseArmId, azureNodeId
 */
export function extractAzureRelations(ctx) {
  const { inv, records, nodes, addEdge, ensureTarget, ev, parseArmId, azureNodeId } = ctx;
  const has = (armId) => nodes.has(azureNodeId(armId)) && nodes.get(azureNodeId(armId)).status === 'resolved';
  const typeOf = (nodeId) => nodes.get(nodeId)?.type;
  const nameOf = (nodeId) => { const n = nodes.get(nodeId); return n ? `${n.typeLabel} ${n.name}` : nodeId; };
  const evidenceFor = (rec, rel, extra = {}) => {
    const owner = rec.embeddedIn ? records.find((x) => x.nodeId === rec.embeddedIn) : null;
    return ev([...rec.tokens, ...rel], owner ? owner.tokens : rec.tokens, { record: rec.embeddedIn ?? rec.nodeId, ...extra });
  };
  // A configured value is only used when redact() would show it as it is.
  const shown = (name, value) => typeof value === 'string' && value !== '' && redact(value, [String(name)]).value === value;

  // ---- 1. Explicit references -----------------------------------------------------------
  const memberTarget = (id) => {
    const m = /^(.*\/virtualmachinescalesets\/[^/]+)\/virtualmachines\/[^/]+\/networkinterfaces\//i.exec(id);
    if (m) return m[1];
    const n = /^(.*\/networkinterfaces\/[^/]+)\/ipconfigurations\/[^/]+$/i.exec(id);
    return n ? n[1] : (parseArmId(id)?.parentId ?? id);
  };
  const nearestTarget = (id) => {
    for (let cur = id; cur; cur = parseArmId(cur)?.parentId ?? null) if (has(cur)) return cur;
    return id;
  };
  for (const rec of records) {
    const rules = [...(RULES_BY_TYPE.get(rec.type) ?? []), ...(RULES_BY_TYPE.get('*') ?? [])];
    for (const rule of rules) {
      for (const [rel, value] of expand(rec.data, rule.path)) {
        if (typeof value !== 'string') continue;
        const parsed = parseArmId(value);
        // A field that can also hold a word ("SystemAssigned") or a scope that is not a
        // resource (a subscription, a resource group) makes no link.
        if (!parsed || parsed.type === 'microsoft.resources/resourcegroups') continue;
        if (rule.resourceOnly && !parsed.resourceGroup) continue;
        let targetId = value;
        if (rule.member) targetId = memberTarget(value);
        else if (rule.toParent) targetId = parsed.parentId ?? value;
        else if (rule.nearest) targetId = nearestTarget(value);
        const other = ensureTarget(targetId);
        if (other === rec.nodeId) continue;
        const evidence = [evidenceFor(rec, rel, { value })];
        if (rule.reverse) addEdge(other, rec.nodeId, rule.kind, 'reference', evidence);
        else addEdge(rec.nodeId, other, rule.kind, 'reference', evidence);
      }
    }
  }

  // ---- 2. Indexes for configuration-derived links ------------------------------------------
  const add = (map, key, nodeId, via) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Map());
    if (!map.get(key).has(nodeId)) map.get(key).set(nodeId, via);
  };
  const only = (map, key) => { const hits = map.get(key); return hits && hits.size === 1 ? [...hits.entries()][0] : null; };
  const hosts = new Map(); const privateIps = new Map(); const workspaces = new Map(); const principals = new Map(); const storageNames = new Map(); const vaultNames = new Map();
  const sourcesByType = new Map(HOST_SOURCES.map((s) => [s.type, s]));
  for (const rec of records) {
    if (rec.embeddedIn) continue;
    const src = sourcesByType.get(rec.type);
    for (const path of src?.paths ?? []) {
      for (const [, value] of expand(rec.data, path)) add(hosts, hostOf(value), rec.nodeId, fieldText(path));
    }
    for (const [, ip] of expand(rec.data, ['properties', 'ipConfigurations', '*', 'properties', 'privateIPAddress'])) if (typeof ip === 'string') add(privateIps, ip, rec.nodeId, 'properties.ipConfigurations[*].properties.privateIPAddress');
    for (const [, ip] of expand(rec.data, ['properties', 'frontendIPConfigurations', '*', 'properties', 'privateIPAddress'])) if (typeof ip === 'string') add(privateIps, ip, rec.nodeId, 'properties.frontendIPConfigurations[*].properties.privateIPAddress');
    if (rec.type === 'microsoft.operationalinsights/workspaces') add(workspaces, lower(rec.data?.properties?.customerId), rec.nodeId, 'properties.customerId');
    if (rec.data?.identity?.principalId) add(principals, lower(rec.data.identity.principalId), rec.nodeId, 'identity.principalId');
    if (rec.type === 'microsoft.managedidentity/userassignedidentities') add(principals, lower(rec.data?.properties?.principalId), rec.nodeId, 'properties.principalId');
    if (rec.type === 'microsoft.storage/storageaccounts') add(storageNames, lower(rec.data?.name), rec.nodeId, 'name');
    if (rec.type === 'microsoft.keyvault/vaults') add(vaultNames, lower(rec.data?.name), rec.nodeId, 'name');
  }
  const linkConfig = (rec, rel, kind, hit, { confidence = 'high', said, basis = 'configuration-derived', value, reverse = false }) => {
    if (!hit) return false;
    const [target, via] = hit;
    if (target === rec.nodeId) return false;
    const reason = `${said} ${nameOf(target)} in this inventory has that value (${via}). No field holds its resource ID.`;
    const evidence = [evidenceFor(rec, rel, value === undefined ? {} : { value })];
    if (reverse) addEdge(target, rec.nodeId, kind, 'inferred', evidence, reason, { basis, confidence });
    else addEdge(rec.nodeId, target, kind, 'inferred', evidence, reason, { basis, confidence });
    return true;
  };
  // A back-end address: a host name, a public IP address, or a private IP address.
  const linkAddress = (rec, rel, kind, value, what) => {
    if (!shown(rel[rel.length - 1], value)) return;
    const host = hostOf(value);
    if (!host) return;
    if (linkConfig(rec, rel, kind, only(hosts, host), { said: `${what} names ${host}.`, value: host })) return;
    linkConfig(rec, rel, kind, only(privateIps, host), { said: `${what} names the private IP address ${host}.`, value: host, basis: 'inferred', confidence: 'medium' });
  };
  const hostsOfType = (host, type) => { const hit = only(hosts, host); return hit && typeOf(hit[0]) === type ? hit : null; };

  // ---- 3. Configuration-derived links, one block per CONFIG_RELATIONS id --------------------
  for (const rec of records) {
    const r = rec.data ?? {};
    const p = r.properties && typeof r.properties === 'object' ? r.properties : null;
    if (!p) continue;
    const each = (path, fn) => { for (const [rel, value] of expand(r, path)) fn(rel, value); };

    switch (rec.type) {
      case 'microsoft.network/applicationgateways': // appgw-backend-host
        each(['properties', 'backendAddressPools', '*', 'properties', 'backendAddresses', '*', 'fqdn'], (rel, v) => linkAddress(rec, rel, 'backend', v, 'A back-end pool'));
        each(['properties', 'backendAddressPools', '*', 'properties', 'backendAddresses', '*', 'ipAddress'], (rel, v) => linkAddress(rec, rel, 'backend', v, 'A back-end pool'));
        break;
      case 'microsoft.network/frontdoors': // frontdoor-backend-host
        each(['properties', 'backendPools', '*', 'properties', 'backends', '*', 'address'], (rel, v) => linkAddress(rec, rel, 'backend', v, 'A back-end pool'));
        break;
      case 'microsoft.cdn/profiles/origingroups/origins': // afd-origin-host
        if (typeof p.azureOrigin?.id !== 'string') each(['properties', 'hostName'], (rel, v) => linkAddress(rec, rel, 'backend', v, 'The origin'));
        break;
      case 'microsoft.network/trafficmanagerprofiles': // traffic-manager-target
        (Array.isArray(p.endpoints) ? p.endpoints : []).forEach((e, j) => {
          if (typeof e?.properties?.targetResourceId === 'string' && parseArmId(e.properties.targetResourceId)) return;
          linkAddress(rec, ['properties', 'endpoints', j, 'properties', 'target'], 'backend', e?.properties?.target, 'An endpoint');
        });
        break;
      case 'microsoft.compute/virtualmachines': // vm-boot-diagnostics
        each(['properties', 'diagnosticsProfile', 'bootDiagnostics', 'storageUri'], (rel, v) => {
          const host = shown('storageUri', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'storage', host && hostsOfType(host, 'microsoft.storage/storageaccounts'), { said: `Boot diagnostics are written to ${host}.`, value: host });
        });
        break;
      case 'microsoft.storage/storageaccounts': // storage-cmk-vault
        each(['properties', 'encryption', 'keyvaultproperties', 'keyvaulturi'], (rel, v) => {
          const host = shown('keyvaulturi', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'key-vault', host && hostsOfType(host, 'microsoft.keyvault/vaults'), { said: `The encryption key is kept at ${host}.`, value: host });
        });
        break;
      case 'microsoft.cognitiveservices/accounts': // cognitive-cmk-vault
        each(['properties', 'encryption', 'keyVaultProperties', 'keyVaultUri'], (rel, v) => {
          const host = shown('keyVaultUri', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'key-vault', host && hostsOfType(host, 'microsoft.keyvault/vaults'), { said: `The encryption key is kept at ${host}.`, value: host });
        });
        break;
      case 'microsoft.synapse/workspaces': // synapse-data-lake
        if (typeof p.defaultDataLakeStorage?.resourceId !== 'string') each(['properties', 'defaultDataLakeStorage', 'accountUrl'], (rel, v) => {
          const host = shown('accountUrl', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'storage', host && hostsOfType(host, 'microsoft.storage/storageaccounts'), { said: `The default data lake is ${host}.`, value: host });
        });
        break;
      case 'microsoft.app/containerapps': // container-app-registry
        each(['properties', 'configuration', 'registries', '*', 'server'], (rel, v) => {
          const host = shown('server', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'registry', host && hostsOfType(host, 'microsoft.containerregistry/registries'), { said: `Images are pulled from ${host}.`, value: host });
        });
        break;
      case 'microsoft.app/managedenvironments': // container-env-workspace
        each(['properties', 'appLogsConfiguration', 'logAnalyticsConfiguration', 'customerId'], (rel, v) => {
          if (typeof v === 'string') linkConfig(rec, rel, 'workspace', only(workspaces, lower(v)), { said: 'Application logs go to the Log Analytics workspace with this workspace ID.', value: v });
        });
        break;
      case 'microsoft.containerinstance/containergroups': // container-group-registry, container-group-workspace
        each(['properties', 'imageRegistryCredentials', '*', 'server'], (rel, v) => {
          const host = shown('server', v) ? hostOf(v) : null;
          linkConfig(rec, rel, 'registry', host && hostsOfType(host, 'microsoft.containerregistry/registries'), { said: `Images are pulled from ${host}.`, value: host });
        });
        each(['properties', 'containers', '*', 'properties', 'image'], (rel, v) => {
          const host = shown('image', v) && String(v).includes('/') ? hostOf(String(v).split('/')[0]) : null;
          linkConfig(rec, rel, 'registry', host && hostsOfType(host, 'microsoft.containerregistry/registries'), { said: `A container image is pulled from ${host}.`, value: host });
        });
        if (typeof p.diagnostics?.logAnalytics?.workspaceResourceId !== 'string') each(['properties', 'diagnostics', 'logAnalytics', 'workspaceId'], (rel, v) => {
          if (typeof v === 'string') linkConfig(rec, rel, 'workspace', only(workspaces, lower(v)), { said: 'Container logs go to the Log Analytics workspace with this workspace ID.', value: v });
        });
        break;
      case 'microsoft.keyvault/vaults': // key-vault-access-policy
        (Array.isArray(p.accessPolicies) ? p.accessPolicies : []).forEach((policy, j) => {
          if (typeof policy?.objectId !== 'string') return;
          linkConfig(rec, ['properties', 'accessPolicies', j, 'objectId'], 'access-policy', only(principals, lower(policy.objectId)), { said: 'An access policy of the vault names this object ID.', value: policy.objectId, reverse: true });
        });
        break;
      case 'microsoft.web/sites':
      case 'microsoft.web/sites/slots': { // app-setting-key-vault, function-host-storage
        (Array.isArray(p.siteConfig?.appSettings) ? p.siteConfig.appSettings : []).forEach((setting, j) => {
          const value = setting?.value;
          if (typeof setting?.name !== 'string' || typeof value !== 'string') return;
          const rel = ['properties', 'siteConfig', 'appSettings', j, 'value'];
          const reference = /^@Microsoft\.KeyVault\((.*)\)\s*$/i.exec(value.trim());
          if (reference) {
            // Only the vault is read from the reference. The setting's value is never copied.
            const uri = /SecretUri=([^;)]+)/i.exec(reference[1]);
            const named = /VaultName=([^;)]+)/i.exec(reference[1]);
            const hit = uri ? (hostOf(uri[1]) && hostsOfType(hostOf(uri[1]), 'microsoft.keyvault/vaults')) : named ? only(vaultNames, lower(named[1].trim())) : null;
            if (hit) linkConfig(rec, rel, 'key-vault', hit, { said: `App setting ${JSON.stringify(redact(setting.name, ['name']).value)} is a Key Vault reference.`, value: nodes.get(hit[0])?.nativeId });
            return;
          }
          if (setting.name === 'AzureWebJobsStorage__accountName' && shown('accountName', value)) {
            linkConfig(rec, rel, 'storage', only(storageNames, lower(value)), { said: `App setting AzureWebJobsStorage__accountName names storage account ${value}.`, value, confidence: 'medium' });
          }
        });
        break;
      }
      case 'microsoft.databricks/workspaces': { // databricks-subnets
        const vnet = p.parameters?.customVirtualNetworkId?.value;
        if (typeof vnet !== 'string' || !parseArmId(vnet)) break;
        for (const key of ['customPublicSubnetName', 'customPrivateSubnetName']) {
          const subnetName = p.parameters?.[key]?.value;
          if (typeof subnetName !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(subnetName)) continue;
          const subnetId = azureNodeId(`${vnet}/subnets/${subnetName}`);
          if (!nodes.has(subnetId)) continue;
          linkConfig(rec, ['properties', 'parameters', key, 'value'], 'subnet', [subnetId, `subnet ${subnetName} of the virtual network in customVirtualNetworkId`], { said: `The workspace is injected into subnet ${subnetName}.`, value: subnetName });
        }
        break;
      }
      case 'microsoft.containerservice/managedclusters': { // aks-node-resource-group
        const rg = p.nodeResourceGroup;
        const sub = lower(nodes.get(rec.nodeId)?.scope?.account);
        if (typeof rg !== 'string' || !rg || !sub) break;
        for (const other of records) {
          if (other.type !== 'microsoft.compute/virtualmachinescalesets') continue;
          const n = nodes.get(other.nodeId);
          if (lower(n?.scope?.group) !== lower(rg) || lower(n?.scope?.account) !== sub) continue;
          linkConfig(rec, ['properties', 'nodeResourceGroup'], 'node-pool', [other.nodeId, 'it is in that resource group'], { said: `The cluster keeps its nodes in resource group ${rg}.`, value: rg, confidence: 'medium' });
        }
        break;
      }
      case 'microsoft.network/dnszones/a': // dns-public-a-record. Public DNS writes ARecords; some sources write aRecords.
        for (const key of ['ARecords', 'aRecords']) each(['properties', key, '*', 'ipv4Address'], (rel, v) => {
          if (typeof v === 'string') linkConfig(rec, rel, 'resolves-to', only(hosts, v), { said: `The record points at ${v}.`, value: v, basis: 'inferred', confidence: 'medium' });
        });
        break;
      case 'microsoft.network/dnszones/cname': // dns-cname-record
      case 'microsoft.network/privatednszones/cname': // dns-private-cname-record
        for (const key of ['CNAMERecord', 'cnameRecord']) each(['properties', key, 'cname'], (rel, v) => {
          const host = hostOf(v);
          if (host) linkConfig(rec, rel, 'resolves-to', only(hosts, host), { said: `The record is an alias of ${host}.`, value: v, basis: 'inferred', confidence: 'medium' });
        });
        break;
      case 'microsoft.network/privatednszones/a': // dns-a-record
        each(['properties', 'aRecords', '*', 'ipv4Address'], (rel, v) => {
          if (typeof v === 'string') linkConfig(rec, rel, 'resolves-to', only(privateIps, v), { said: `The record points at ${v}.`, value: v, basis: 'inferred', confidence: 'medium' });
        });
        break;
      default:
    }
  }

  // ---- 4. AKS -> container registry, through the kubelet identity's role (aks-acr-role) -------
  const kubelets = new Map();
  for (const rec of records) {
    if (rec.type !== 'microsoft.containerservice/managedclusters') continue;
    const objectId = rec.data?.properties?.identityProfile?.kubeletidentity?.objectId;
    if (typeof objectId === 'string' && objectId) kubelets.set(lower(objectId), rec);
  }
  const assignments = Array.isArray(inv?.governance?.roleAssignments) ? inv.governance.roleAssignments : [];
  if (kubelets.size) assignments.forEach((a, i) => {
    const cluster = kubelets.get(lower(a?.principalId));
    if (!cluster || typeof a?.scope !== 'string' || !REGISTRY_PULL_ROLES.has(lower(a.roleName))) return;
    const registry = azureNodeId(a.scope);
    if (typeof typeOf(registry) !== 'string' || typeOf(registry) !== 'microsoft.containerregistry/registries') return;
    addEdge(cluster.nodeId, registry, 'registry', 'inferred',
      [ev(['governance', 'roleAssignments', i, 'scope'], ['governance', 'roleAssignments', i], { value: a.scope, role: a.roleName }),
        evidenceFor(cluster, ['properties', 'identityProfile', 'kubeletidentity', 'objectId'], { value: cluster.data.properties.identityProfile.kubeletidentity.objectId })],
      `The cluster's kubelet identity holds the ${a.roleName} role on the registry, which is how a cluster is allowed to pull images from it. No field on the cluster names the registry.`,
      { basis: 'inferred', confidence: 'medium' });
  });

  // ---- 5. Calls recorded in telemetry (runtime-observed) ---------------------------------------
  // inventory.runtime.dependencies: an Application Insights component recorded calls to a
  // target that is a NAME (a host, or "server | database"), not a resource ID. The target is
  // tied to a resource only when its host is a documented host name property of exactly one
  // resource (HOST_SOURCES). Anything else stays an external endpoint: never guessed.
  const rows = Array.isArray(inv?.runtime?.dependencies) ? inv.runtime.dependencies : [];
  const observed = new Map();
  rows.forEach((row, i) => {
    if (typeof row?.source !== 'string' || !parseArmId(row.source) || typeof row?.target !== 'string') return;
    const [first, database] = row.target.split('|').map((x) => x.trim());
    const host = hostOf(first);
    if (!host) return; // empty, or text that carries sign-in details
    const from = ensureTarget(row.source);
    const hit = only(hosts, host);
    let to; let said;
    if (hit) {
      to = hit[0]; said = `The name "${host}" is the ${hit[1]} of ${nameOf(hit[0])}.`;
      // "server | database": the database, when it is a resource of that very server.
      const server = nodes.get(to);
      if (database && typeOf(to) === 'microsoft.sql/servers' && has(`${server.nativeId}/databases/${database}`)) {
        to = azureNodeId(`${server.nativeId}/databases/${database}`);
        said += ` "${database}" is a database of that server.`;
      }
    } else {
      to = ctx.ensureExternal(host);
      said = hosts.has(host) ? `More than one resource in this inventory has the host name "${host}", so the target is not tied to any of them.` : `No resource in this inventory has the host name "${host}", so the target is shown as an external endpoint.`;
    }
    if (to === from) return;
    const key = `${from}|${to}`;
    const entry = observed.get(key) ?? { from, to, said, evidence: [], calls: 0, unknown: false, types: new Set(), start: row.from ?? inv.runtime?.period?.from ?? null, end: row.to ?? inv.runtime?.period?.to ?? null, target: row.target };
    entry.evidence.push(ev(['runtime', 'dependencies', i, 'target'], ['runtime', 'dependencies', i], { record: from, value: row.target }));
    if (Number.isFinite(row.calls)) entry.calls += row.calls; else entry.unknown = true;
    if (typeof row.type === 'string' && row.type) entry.types.add(row.type);
    observed.set(key, entry);
  });
  for (const x of observed.values()) {
    const calls = x.unknown && x.calls === 0 ? null : x.calls;
    const types = [...x.types].sort();
    const when = x.start && x.end ? ` between ${x.start} and ${x.end}` : '';
    addEdge(x.from, x.to, 'calls', 'inferred', x.evidence,
      `Calls recorded in telemetry: ${calls === null ? 'number not returned' : `${calls}${x.unknown ? ' or more' : ''}`}${when}${types.length ? ` (${types.join(', ')})` : ''}. ${x.said} Recorded calls show that calls happened in the period; they do not show every dependency.`,
      { basis: 'runtime-observed', confidence: 'high', observed: { calls, types, from: x.start, to: x.end, target: x.target } });
  }
}
