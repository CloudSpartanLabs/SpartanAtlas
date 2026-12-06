// A fictional inventory with one record of each Azure type that the samples under
// examples/ do not hold, so every type the coverage matrix calls "tested" has a
// record that the tests run against. Every name, ID and address is invented.

const SUB = '33333333-3333-3333-3333-333333333333';
const RG = 'rg-coverage';
const P = `/subscriptions/${SUB}/resourceGroups/${RG}/providers`;
const ref = (id) => ({ id });

const resources = [];
function add(path, extra = {}) {
  const segments = path.split('/');
  const type = [segments[0], ...segments.slice(1).filter((_, i) => i % 2 === 0)].join('/').toLowerCase();
  const id = `${P}/${path}`;
  resources.push({ id, name: segments[segments.length - 1], type, location: 'westeurope', resourceGroup: RG, subscriptionId: SUB, properties: {}, ...extra });
  return id;
}

// ---- things the others point at
const vnet = `${P}/Microsoft.Network/virtualNetworks/vnet-cov`;
const sn = (name) => `${vnet}/subnets/${name}`;
add('Microsoft.Network/virtualNetworks/vnet-cov', { properties: { addressSpace: { addressPrefixes: ['10.50.0.0/16'] }, subnets: ['snet-a', 'snet-b', 'snet-c', 'snet-dbx-public', 'snet-dbx-private'].map((name, i) => ({ id: sn(name), name, properties: { addressPrefix: `10.50.${i}.0/24` } })) } });
const vnetSpoke = add('Microsoft.Network/virtualNetworks/vnet-cov-spoke', { properties: { addressSpace: { addressPrefixes: ['10.51.0.0/16'] }, subnets: [] } });
const workspace = add('Microsoft.OperationalInsights/workspaces/log-cov', { properties: { customerId: '44444444-0000-0000-0000-000000000001', retentionInDays: 30 } });
const storage = add('Microsoft.Storage/storageAccounts/stcoverage', { kind: 'StorageV2', sku: { name: 'Standard_LRS' }, properties: { primaryEndpoints: { blob: 'https://stcoverage.blob.core.windows.net/', dfs: 'https://stcoverage.dfs.core.windows.net/' } } });
const vault = add('Microsoft.KeyVault/vaults/kv-coverage', { properties: { vaultUri: 'https://kv-coverage.vault.azure.net/', enableRbacAuthorization: true } });
const registry = add('Microsoft.ContainerRegistry/registries/crcoverage', { sku: { name: 'Standard' }, properties: { loginServer: 'crcoverage.azurecr.io' } });
const identity = add('Microsoft.ManagedIdentity/userAssignedIdentities/id-cov', { properties: { principalId: 'aaaaaaaa-1111-0000-0000-000000000001', clientId: 'bbbbbbbb-1111-0000-0000-000000000001' } });
const appInsights = add('Microsoft.Insights/components/appi-cov', { kind: 'web', properties: { Application_Type: 'web', WorkspaceResourceId: workspace } });
const actionGroup = add('Microsoft.Insights/actionGroups/ag-cov', { location: 'global', properties: { groupShortName: 'cov', enabled: true, emailReceivers: [{ name: 'ops', emailAddress: 'ops@example.invalid' }] } });
const ase = add('Microsoft.Web/hostingEnvironments/ase-cov', { kind: 'ASEV3', properties: {} });
const plan = add('Microsoft.Web/serverfarms/asp-cov', { sku: { name: 'I1v2', tier: 'IsolatedV2', capacity: 1 }, properties: { reserved: true, numberOfSites: 1, hostingEnvironmentProfile: ref(ase) } });
const site = add('Microsoft.Web/sites/app-cov', { kind: 'app,linux', properties: { state: 'Running', defaultHostName: 'app-cov.azurewebsites.net', hostNames: ['app-cov.azurewebsites.net'], serverFarmId: plan, httpsOnly: true, siteConfig: { minTlsVersion: '1.2' } } });
const busNs = add('Microsoft.ServiceBus/namespaces/sb-cov', { sku: { name: 'Standard' }, properties: { serviceBusEndpoint: 'https://sb-cov.servicebus.windows.net:443/' } });
const ehNs = add('Microsoft.EventHub/namespaces/evh-cov', { sku: { name: 'Premium' }, properties: { zoneRedundant: true, publicNetworkAccess: 'Enabled', clusterArmId: `${P}/Microsoft.EventHub/clusters/evhc-cov` } });
const lb = `${P}/Microsoft.Network/loadBalancers/lbi-cov`;
add('Microsoft.Network/loadBalancers/lbi-cov', { sku: { name: 'Standard' }, properties: { frontendIPConfigurations: [{ id: `${lb}/frontendIPConfigurations/fe`, name: 'fe', properties: { privateIPAddress: '10.50.0.10', subnet: ref(sn('snet-a')) } }], backendAddressPools: [{ name: 'pool', properties: {} }] } });
const privateDns = add('Microsoft.Network/privateDnsZones/cov.postgres.database.azure.com', { location: 'global', properties: {} });
const wafPolicy = add('Microsoft.Network/frontdoorWebApplicationFirewallPolicies/wafcov', { location: 'global', sku: { name: 'Premium_AzureFrontDoor' }, properties: { policySettings: { enabledState: 'Enabled', mode: 'Prevention' } } });

// ---- Compute
const ppg = add('Microsoft.Compute/proximityPlacementGroups/ppg-cov', { properties: { proximityPlacementGroupType: 'Standard', virtualMachines: [ref(`${P}/Microsoft.Compute/virtualMachines/vm-cov`)], availabilitySets: [ref(`${P}/Microsoft.Compute/availabilitySets/avail-cov`)] } });
const avset = add('Microsoft.Compute/availabilitySets/avail-cov', { sku: { name: 'Aligned' }, properties: { platformFaultDomainCount: 2, platformUpdateDomainCount: 5, proximityPlacementGroup: ref(ppg), virtualMachines: [ref(`${P}/Microsoft.Compute/virtualMachines/vm-cov`)] } });
const hostGroup = add('Microsoft.Compute/hostGroups/hg-cov', { zones: ['1'], properties: { platformFaultDomainCount: 1, supportAutomaticPlacement: true, hosts: [ref(`${P}/Microsoft.Compute/hostGroups/hg-cov/hosts/host-01`)] } });
const host = add('Microsoft.Compute/hostGroups/hg-cov/hosts/host-01', { sku: { name: 'DSv3-Type4' }, properties: { platformFaultDomain: 0, autoReplaceOnFailure: true, licenseType: 'None', virtualMachines: [ref(`${P}/Microsoft.Compute/virtualMachines/vm-cov`)] } });
const des = add('Microsoft.Compute/diskEncryptionSets/des-cov', { identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-1111-0000-0000-000000000002' }, properties: { encryptionType: 'EncryptionAtRestWithCustomerKey', rotationToLatestKeyVersionEnabled: true, activeKey: { keyUrl: 'https://kv-coverage.vault.azure.net/keys/disk/0123456789abcdef0123456789abcdef', sourceVault: ref(vault) } } });
const disk = add('Microsoft.Compute/disks/disk-vm-cov-os', { sku: { name: 'Premium_LRS' }, properties: { diskSizeGB: 64, diskState: 'Attached', encryption: { type: 'EncryptionAtRestWithCustomerKey', diskEncryptionSetId: des } } });
const gallery = add('Microsoft.Compute/galleries/galcov', { properties: { description: 'Golden images (fictional)', sharingProfile: { permissions: 'Private' } } });
add('Microsoft.Compute/galleries/galcov/images/ubuntu-base', { properties: { osType: 'Linux', osState: 'Generalized', hyperVGeneration: 'V2', identifier: { publisher: 'example', offer: 'ubuntu', sku: 'base' } } });
const image = add('Microsoft.Compute/images/img-cov', { properties: { hyperVGeneration: 'V2', sourceVirtualMachine: ref(`${P}/Microsoft.Compute/virtualMachines/vm-cov`), storageProfile: { osDisk: { osType: 'Linux', osState: 'Generalized', managedDisk: ref(disk) }, zoneResilient: false } } });
add('Microsoft.Compute/galleries/galcov/images/ubuntu-base/versions/1.0.0', { properties: { storageProfile: { source: ref(image) }, publishingProfile: { excludeFromLatest: false, targetRegions: [{ name: 'West Europe', regionalReplicaCount: 2 }] } } });
const nicVm = add('Microsoft.Network/networkInterfaces/nic-vm-cov', { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: '10.50.0.4', subnet: ref(sn('snet-a')) } }] } });
const vm = add('Microsoft.Compute/virtualMachines/vm-cov', { properties: {
  hardwareProfile: { vmSize: 'Standard_D2s_v5' }, availabilitySet: ref(avset), proximityPlacementGroup: ref(ppg), host: ref(host),
  storageProfile: { osDisk: { osType: 'Linux', managedDisk: ref(disk) }, imageReference: ref(`${gallery}/images/ubuntu-base/versions/1.0.0`) },
  networkProfile: { networkInterfaces: [ref(nicVm)] },
  diagnosticsProfile: { bootDiagnostics: { enabled: true, storageUri: 'https://stcoverage.blob.core.windows.net/' } },
} });
const vmss = add('Microsoft.Compute/virtualMachineScaleSets/vmss-cov', { sku: { name: 'Standard_D2s_v5', capacity: 2 }, properties: { orchestrationMode: 'Uniform', hostGroup: ref(hostGroup), virtualMachineProfile: { networkProfile: { networkInterfaceConfigurations: [{ name: 'nic', properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: ref(sn('snet-a')) } }] } }] } } } });
add('Microsoft.Compute/virtualMachineScaleSets/vmss-cov/virtualMachines/0', { instanceId: '0', sku: { name: 'Standard_D2s_v5' }, zones: ['1'], properties: { latestModelApplied: true, hardwareProfile: { vmSize: 'Standard_D2s_v5' } } });

// ---- Networking
const prefix = add('Microsoft.Network/publicIPPrefixes/ippre-cov', { sku: { name: 'Standard' }, properties: { ipPrefix: '198.51.100.64/30', prefixLength: 30, publicIPAddressVersion: 'IPv4', publicIPAddresses: [ref(`${P}/Microsoft.Network/publicIPAddresses/pip-cov`)] } });
add('Microsoft.Network/publicIPAddresses/pip-cov', { sku: { name: 'Standard' }, properties: { ipAddress: '198.51.100.65', publicIPAllocationMethod: 'Static', publicIPPrefix: ref(prefix) } });
const pls = add('Microsoft.Network/privateLinkServices/pls-cov', { properties: { alias: 'pls-cov.00000000-0000-0000-0000-000000000000.westeurope.azure.privatelinkservice', loadBalancerFrontendIpConfigurations: [ref(`${lb}/frontendIPConfigurations/fe`)], ipConfigurations: [{ name: 'nat', properties: { subnet: ref(sn('snet-b')), privateIPAddress: '10.50.1.4' } }], visibility: { subscriptions: [SUB] }, privateEndpointConnections: [{ name: 'c1', properties: { privateEndpoint: ref(`${P}/Microsoft.Network/privateEndpoints/pe-to-pls`) } }] } });
add('Microsoft.Network/privateEndpoints/pe-to-pls', { properties: { subnet: ref(sn('snet-c')), manualPrivateLinkServiceConnections: [{ name: 'c', properties: { privateLinkServiceId: pls } }] } });
add('Microsoft.Network/dnsZones/coverage.example', { location: 'global', properties: { zoneType: 'Public', numberOfRecordSets: 4, nameServers: ['ns1-01.azure-dns.com.', 'ns2-01.azure-dns.net.'] } });
add('Microsoft.Network/dnsResolvers/dnspr-cov', { properties: { virtualNetwork: ref(vnet), dnsResolverState: 'Connected' } });
const vwan = add('Microsoft.Network/virtualWans/vwan-cov', { properties: { type: 'Standard', allowBranchToBranchTraffic: true } });
const vhub = `${P}/Microsoft.Network/virtualHubs/vhub-cov`;
const vpnSite = add('Microsoft.Network/vpnSites/site-cov-branch', { properties: { ipAddress: '198.51.100.90', addressSpace: { addressPrefixes: ['192.168.50.0/24'] }, virtualWan: ref(vwan), deviceProperties: { deviceVendor: 'Example (fictional)' } } });
const vpnGw = add('Microsoft.Network/vpnGateways/vpng-cov', { properties: { virtualHub: ref(vhub), vpnGatewayScaleUnit: 1, connections: [{ name: 'branch', properties: { remoteVpnSite: ref(vpnSite), connectionStatus: 'Connected' } }] } });
const circuit = add('Microsoft.Network/expressRouteCircuits/erc-cov', { sku: { name: 'Standard_MeteredData', tier: 'Standard', family: 'MeteredData' }, properties: { serviceProviderProperties: { serviceProviderName: 'Example Carrier (fictional)', peeringLocation: 'Amsterdam', bandwidthInMbps: 50 }, circuitProvisioningState: 'Enabled', expressRoutePort: ref(`${P}/Microsoft.Network/expressRoutePorts/erp-cov`) } });
const erGw = add('Microsoft.Network/expressRouteGateways/ergw-cov', { properties: { virtualHub: ref(vhub), autoScaleConfiguration: { bounds: { min: 1, max: 2 } }, expressRouteConnections: [{ name: 'dc', properties: { expressRouteCircuitPeering: ref(`${circuit}/peerings/AzurePrivatePeering`) } }] } });
add('Microsoft.Network/virtualHubs/vhub-cov', { properties: { addressPrefix: '10.60.0.0/23', sku: 'Standard', routingState: 'Provisioned', virtualWan: ref(vwan), vpnGateway: ref(vpnGw), expressRouteGateway: ref(erGw) } });
add('Microsoft.Network/virtualHubs/vhub-cov/hubVirtualNetworkConnections/to-spoke', { properties: { remoteVirtualNetwork: ref(vnetSpoke), enableInternetSecurity: true } });
add('Microsoft.Network/frontDoors/fd-cov-classic', { location: 'global', properties: { enabledState: 'Enabled',
  frontendEndpoints: [{ name: 'default', properties: { hostName: 'fd-cov-classic.azurefd.net', webApplicationFirewallPolicyLink: ref(wafPolicy) } }],
  backendPools: [{ name: 'apps', properties: { backends: [{ address: 'app-cov.azurewebsites.net', httpsPort: 443, weight: 50, priority: 1 }] } }],
  routingRules: [{ name: 'all', properties: { acceptedProtocols: ['Https'], patternsToMatch: ['/*'] } }],
} });
add('Microsoft.Cdn/profiles/afd-cov', { location: 'global', sku: { name: 'Standard_AzureFrontDoor' }, properties: {} });
add('Microsoft.Cdn/profiles/afd-cov/securityPolicies/waf', { location: 'global', properties: { parameters: { type: 'WebApplicationFirewall', wafPolicy: ref(wafPolicy) } } });

// ---- Storage and databases
add('Microsoft.Storage/storageAccounts/stcoverage/blobServices/default', { properties: { isVersioningEnabled: true, deleteRetentionPolicy: { enabled: true, days: 14 }, containerDeleteRetentionPolicy: { enabled: false }, changeFeed: { enabled: true } } });
add('Microsoft.Storage/storageAccounts/stcoverage/fileServices/default', { properties: { shareDeleteRetentionPolicy: { enabled: true, days: 7 }, protocolSettings: { smb: { versions: 'SMB3.1.1' } } } });
add('Microsoft.Cache/redis/redis-cov', { properties: { sku: { name: 'Premium', family: 'P', capacity: 1 }, hostName: 'redis-cov.redis.cache.windows.net', redisVersion: '6.0', enableNonSslPort: false, minimumTlsVersion: '1.2', subnetId: sn('snet-b') } });
const pg = add('Microsoft.DBforPostgreSQL/flexibleServers/psql-cov', { sku: { name: 'Standard_D2ds_v5', tier: 'GeneralPurpose' }, properties: { version: '16', storage: { storageSizeGB: 128 }, highAvailability: { mode: 'ZoneRedundant' }, backup: { backupRetentionDays: 14 }, fullyQualifiedDomainName: 'psql-cov.postgres.database.azure.com', network: { publicNetworkAccess: 'Disabled', delegatedSubnetResourceId: sn('snet-c'), privateDnsZoneArmResourceId: privateDns } } });
add('Microsoft.DBforPostgreSQL/flexibleServers/psql-cov-replica', { sku: { name: 'Standard_D2ds_v5', tier: 'GeneralPurpose' }, properties: { version: '16', replicationRole: 'AsyncReplica', sourceServerResourceId: pg, network: { publicNetworkAccess: 'Disabled' } } });
add('Microsoft.DBforMySQL/flexibleServers/mysql-cov', { sku: { name: 'Standard_D2ds_v4', tier: 'GeneralPurpose' }, properties: { version: '8.0.21', storage: { storageSizeGB: 64 }, backup: { backupRetentionDays: 7 }, network: { publicNetworkAccess: 'Disabled', delegatedSubnetResourceId: sn('snet-c'), privateDnsZoneResourceId: privateDns } } });
const sqlMi = add('Microsoft.Sql/managedInstances/sqlmi-cov', { sku: { name: 'GP_Gen5', tier: 'GeneralPurpose' }, properties: { vCores: 8, storageSizeInGB: 256, licenseType: 'LicenseIncluded', subnetId: sn('snet-b'), publicDataEndpointEnabled: false, fullyQualifiedDomainName: 'sqlmi-cov.a1b2c3d4e5f6.database.windows.net', zoneRedundant: false } });
add('Microsoft.Sql/managedInstances/sqlmi-cov/databases/ledger', { properties: { status: 'Online', collation: 'SQL_Latin1_General_CP1_CI_AS', creationDate: '2026-01-10T08:00:00Z' } });

add('Microsoft.Sql/servers/sql-cov', { properties: { fullyQualifiedDomainName: 'sql-cov.database.windows.net', version: '12.0', publicNetworkAccess: 'Disabled', primaryUserAssignedIdentityId: identity } });
add('Microsoft.DocumentDB/databaseAccounts/cosmos-cov', { kind: 'GlobalDocumentDB', properties: { consistencyPolicy: { defaultConsistencyLevel: 'Session' }, publicNetworkAccess: 'Enabled', isVirtualNetworkFilterEnabled: true, virtualNetworkRules: [{ id: sn('snet-a'), ignoreMissingVNetServiceEndpoint: false }], ipRules: [] } });

// ---- Applications and containers
add('Microsoft.ApiManagement/service/apim-cov', { sku: { name: 'Premium', capacity: 1 }, properties: { gatewayUrl: 'https://apim-cov.azure-api.net', virtualNetworkType: 'Internal', virtualNetworkConfiguration: { subnetResourceId: sn('snet-b') }, publicNetworkAccess: 'Disabled' } });
add('Microsoft.Web/sites/app-cov/slots/staging', { kind: 'app,linux', properties: { state: 'Running', defaultHostName: 'app-cov-staging.azurewebsites.net', serverFarmId: plan, virtualNetworkSubnetId: sn('snet-a'), httpsOnly: false, keyVaultReferenceIdentity: identity, siteConfig: { minTlsVersion: '1.2', appSettings: [{ name: 'API_KEY', value: '@Microsoft.KeyVault(VaultName=kv-coverage;SecretName=api-key)' }] } } });
const integrationAccount = add('Microsoft.Logic/integrationAccounts/ia-cov', { sku: { name: 'Standard' }, properties: {} });
const workflow = add('Microsoft.Logic/workflows/logic-cov', { properties: { state: 'Enabled', integrationAccount: ref(integrationAccount), accessEndpoint: 'https://prod-00.westeurope.logic.azure.com:443/workflows/00000000000000000000000000000000', definition: { triggers: { manual: {} }, actions: { step1: {}, step2: {} } } } });
const env = add('Microsoft.App/managedEnvironments/cae-cov', { properties: { vnetConfiguration: { infrastructureSubnetId: sn('snet-b'), internal: true }, appLogsConfiguration: { destination: 'log-analytics', logAnalyticsConfiguration: { customerId: '44444444-0000-0000-0000-000000000001' } }, zoneRedundant: true, defaultDomain: 'gentlesea-0a1b2c3d.westeurope.azurecontainerapps.io', staticIp: '10.50.1.100' } });
add('Microsoft.App/containerApps/ca-cov', { properties: { managedEnvironmentId: env, configuration: { activeRevisionsMode: 'Single', ingress: { external: false, targetPort: 8080, fqdn: 'ca-cov.internal.gentlesea-0a1b2c3d.westeurope.azurecontainerapps.io' }, registries: [{ server: 'crcoverage.azurecr.io', identity }] }, template: { containers: [{ name: 'api', image: 'crcoverage.azurecr.io/api:1.4.2' }], scale: { minReplicas: 1, maxReplicas: 5 } } } });
add('Microsoft.ContainerInstance/containerGroups/ci-cov', { properties: { osType: 'Linux', restartPolicy: 'OnFailure', sku: 'Standard', containers: [{ name: 'job', properties: { image: 'crcoverage.azurecr.io/job:2.0.0' } }], ipAddress: { type: 'Private', ip: '10.50.2.20' }, subnetIds: [ref(sn('snet-c'))], diagnostics: { logAnalytics: { workspaceId: '44444444-0000-0000-0000-000000000001' } } } });

// ---- Monitoring and governance
add('Microsoft.Insights/actionGroups/ag-cov-automation', { location: 'global', properties: { groupShortName: 'cov-auto', enabled: true, logicAppReceivers: [{ name: 'remediate', resourceId: workflow }] } });
add('Microsoft.Insights/scheduledQueryRules/alert-cov-errors', { properties: { enabled: true, severity: 2, scopes: [workspace], evaluationFrequency: 'PT5M', windowSize: 'PT15M', actions: { actionGroups: [actionGroup] } } });
add('Microsoft.Insights/activityLogAlerts/alert-cov-health', { location: 'global', properties: { enabled: true, scopes: [`/subscriptions/${SUB}`, site], description: 'Service health (fictional).', actions: { actionGroups: [{ actionGroupId: actionGroup }] } } });
add('Microsoft.Insights/autoscaleSettings/autoscale-cov', { properties: { enabled: true, targetResourceUri: plan, profiles: [{ name: 'default', capacity: { minimum: '1', maximum: '4', default: '1' } }] } });
add('Microsoft.Insights/diagnosticSettings/diag-cov', { properties: { workspaceId: workspace, storageAccountId: storage, eventHubAuthorizationRuleId: `${ehNs}/authorizationRules/RootManageSharedAccessKey`, eventHubName: 'diagnostics', logs: [{ category: 'AuditEvent', enabled: true }, { category: 'Noise', enabled: false }] } });
add('Microsoft.Authorization/locks/lock-cov', { properties: { level: 'CanNotDelete', notes: 'Do not delete the coverage fixture (fictional).' } });

// ---- Integration
add('Microsoft.EventGrid/topics/evgt-cov', { properties: { endpoint: 'https://evgt-cov.westeurope-1.eventgrid.azure.net/api/events', inputSchema: 'CloudEventSchemaV1_0', publicNetworkAccess: 'Enabled', disableLocalAuth: true } });
add('Microsoft.EventGrid/topics/evgt-cov/eventSubscriptions/to-queue', { properties: { destination: { endpointType: 'ServiceBusQueue', properties: { resourceId: `${busNs}/queues/incoming` } }, deadLetterDestination: { endpointType: 'StorageBlob', properties: { resourceId: storage, blobContainerName: 'deadletter' } }, eventDeliverySchema: 'CloudEventSchemaV1_0' } });
add('Microsoft.EventGrid/systemTopics/evgst-cov-storage', { properties: { source: storage, topicType: 'Microsoft.Storage.StorageAccounts' } });
add('Microsoft.EventGrid/systemTopics/evgst-cov-storage/eventSubscriptions/to-function', { properties: { destination: { endpointType: 'AzureFunction', properties: { resourceId: `${site}/functions/OnBlob` } }, deadLetterDestination: { endpointType: 'StorageBlob', properties: { resourceId: storage, blobContainerName: 'deadletter' } }, filter: { includedEventTypes: ['Microsoft.Storage.BlobCreated'] } } });
add('Microsoft.EventGrid/eventSubscriptions/sub-cov-workflow', { properties: { destination: { endpointType: 'EventHub', properties: { resourceId: `${ehNs}/eventhubs/events` } }, deadLetterDestination: { endpointType: 'StorageBlob', properties: { resourceId: storage, blobContainerName: 'deadletter' } } } });

// ---- Analytics
add('Microsoft.DataFactory/factories/adf-cov', { identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-1111-0000-0000-000000000003' }, properties: { publicNetworkAccess: 'Disabled', repoConfiguration: { type: 'FactoryGitHubConfiguration' }, purviewConfiguration: { purviewResourceId: `${P}/Microsoft.Purview/accounts/pview-cov` }, version: '2018-06-01' } });
add('Microsoft.Synapse/workspaces/syn-cov', { properties: { defaultDataLakeStorage: { accountUrl: 'https://stcoverage.dfs.core.windows.net', filesystem: 'synapse' }, managedVirtualNetwork: 'default', managedResourceGroupName: 'rg-syn-cov-managed', publicNetworkAccess: 'Disabled', virtualNetworkProfile: { computeSubnetId: sn('snet-b') } } });
add('Microsoft.Databricks/workspaces/dbw-cov', { sku: { name: 'premium' }, properties: { managedResourceGroupId: `/subscriptions/${SUB}/resourceGroups/rg-dbw-cov-managed`, publicNetworkAccess: 'Disabled', workspaceUrl: 'adb-0000000000000000.0.azuredatabricks.net', parameters: { customVirtualNetworkId: { value: vnet }, customPublicSubnetName: { value: 'snet-dbx-public' }, customPrivateSubnetName: { value: 'snet-dbx-private' }, enableNoPublicIp: { value: true } } } });
add('Microsoft.Kusto/clusters/kustocov', { sku: { name: 'Standard_E2ads_v5', tier: 'Standard', capacity: 2 }, properties: { state: 'Running', publicNetworkAccess: 'Disabled', virtualNetworkConfiguration: { subnetId: sn('snet-c') } } });

// ---- Backup
add('Microsoft.DataProtection/backupVaults/bvault-cov', { properties: { storageSettings: [{ datastoreType: 'VaultStore', type: 'GeoRedundant' }], securitySettings: { softDeleteSettings: { state: 'On' }, immutabilitySettings: { state: 'Unlocked' } } } });
add('Microsoft.DataProtection/backupVaults/bvault-cov/backupInstances/disk-vm-cov-os', { properties: { currentProtectionState: 'ProtectionConfigured', dataSourceInfo: { resourceID: disk, datasourceType: 'Microsoft.Compute/disks' }, policyInfo: { policyId: `${P}/Microsoft.DataProtection/backupVaults/bvault-cov/backupPolicies/daily` } } });
add('Microsoft.RecoveryServices/vaults/rsv-cov', { sku: { name: 'RS0', tier: 'Standard' }, properties: {} });
add('Microsoft.RecoveryServices/vaults/rsv-cov/backupFabrics/Azure/protectionContainers/iaasvmcontainer/protectedItems/vm-cov', { properties: { protectedItemType: 'Microsoft.Compute/virtualMachines', sourceResourceId: vm, policyId: `${P}/Microsoft.RecoveryServices/vaults/rsv-cov/backupPolicies/DefaultPolicy`, protectionState: 'Protected', lastBackupTime: '2026-12-04T23:00:00Z' } });

// ---- AI and hybrid
add('Microsoft.MachineLearningServices/workspaces/mlw-cov', { kind: 'Default', identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-1111-0000-0000-000000000004' }, properties: { storageAccount: storage, keyVault: vault, applicationInsights: appInsights, containerRegistry: registry, publicNetworkAccess: 'Disabled', managedNetwork: { isolationMode: 'AllowInternetOutbound' }, primaryUserAssignedIdentity: identity } });
add('Microsoft.CognitiveServices/accounts/cog-cov', { kind: 'CognitiveServices', sku: { name: 'S0' }, properties: { endpoint: 'https://cog-cov.cognitiveservices.azure.com/', publicNetworkAccess: 'Enabled', networkAcls: { defaultAction: 'Deny', virtualNetworkRules: [{ id: sn('snet-a') }] }, userOwnedStorage: [{ resourceId: storage }], encryption: { keySource: 'Microsoft.KeyVault', keyVaultProperties: { keyName: 'cmk', keyVaultUri: 'https://kv-coverage.vault.azure.net/' } } } });
add('Microsoft.Kubernetes/connectedClusters/arck-cov', { identity: { type: 'SystemAssigned', principalId: 'aaaaaaaa-1111-0000-0000-000000000005' }, properties: { distribution: 'k3s', distributionVersion: '1.30', kubernetesVersion: '1.30.4', connectivityStatus: 'Connected', agentVersion: '1.20.3', totalNodeCount: 3, infrastructure: 'generic', privateLinkScopeResourceId: `${P}/Microsoft.HybridCompute/privateLinkScopes/pls-arc-cov` } });

// Not referenced below; kept so unused constants above do not look like mistakes.
void sqlMi; void workflow; void vmss;

// ---- Child and instance records, as discovery's -ResourceDetail adds them --------------------
add('Microsoft.Network/dnsZones/coverage.example/A/www', { location: null, properties: { TTL: 3600, fqdn: 'www.coverage.example.', ARecords: [{ ipv4Address: '198.51.100.65' }] } });
add('Microsoft.Network/dnsZones/coverage.example/A/apex', { location: null, properties: { TTL: 60, fqdn: 'coverage.example.', targetResource: ref(`${P}/Microsoft.Network/publicIPAddresses/pip-cov`) } });
add('Microsoft.Network/dnsZones/coverage.example/CNAME/app', { location: null, properties: { TTL: 300, fqdn: 'app.coverage.example.', CNAMERecord: { cname: 'app-cov.azurewebsites.net' } } });
add('Microsoft.Network/privateDnsZones/cov.postgres.database.azure.com/CNAME/files', { location: null, properties: { ttl: 300, isAutoRegistered: false, cnameRecord: { cname: 'stcoverage.blob.core.windows.net' } } });
add('Microsoft.Compute/virtualMachineScaleSets/vmss-cov/virtualMachines/0/networkInterfaces/nic0', { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: '10.50.1.20', subnet: ref(sn('snet-b')) } }] } });
const fwPolicyCov = add('Microsoft.Network/firewallPolicies/afwp-cov-detail', { properties: { sku: { tier: 'Standard' }, threatIntelMode: 'Alert' } });
add('Microsoft.Network/firewallPolicies/afwp-cov-detail/ruleCollectionGroups/DefaultNetworkRuleCollectionGroup', { properties: { priority: 200, ruleCollections: [{ name: 'allow-web', priority: 100, ruleCollectionType: 'FirewallPolicyFilterRuleCollection', action: { type: 'Allow' }, rules: [{ ruleType: 'NetworkRule', name: 'web', ipProtocols: ['TCP'], sourceAddresses: ['10.50.0.0/16'], destinationAddresses: ['10.51.0.0/16'], destinationPorts: ['443'] }] }] } });
const backupPolicyCov = add('Microsoft.RecoveryServices/vaults/rsv-cov/backupPolicies/DailyPolicy', { properties: { backupManagementType: 'AzureIaasVM' } });
add('Microsoft.RecoveryServices/vaults/rsv-cov/backupFabrics/Azure/protectionContainers/iaasvmcontainer', { properties: { friendlyName: 'vm-cov', backupManagementType: 'AzureIaasVM' } });
add('Microsoft.RecoveryServices/vaults/rsv-cov/backupFabrics/Azure/protectionContainers/iaasvmcontainer/protectedItems/vm-cov-detail', { properties: { protectedItemType: 'Microsoft.Compute/virtualMachines', sourceResourceId: `${P}/Microsoft.Compute/virtualMachines/vm-cov`, policyId: backupPolicyCov, protectionState: 'Protected' } });
add('Microsoft.RecoveryServices/vaults/rsv-cov/replicationFabrics/asr-westeurope/replicationProtectionContainers/asr-container/replicationProtectedItems/vm-cov', { properties: { protectedItemType: 'Microsoft.Compute/virtualMachines', protectionState: 'Protected', replicationHealth: 'Normal', primaryFabricFriendlyName: 'West Europe', recoveryFabricFriendlyName: 'North Europe', providerSpecificDetails: { instanceType: 'A2A', fabricObjectId: `${P}/Microsoft.Compute/virtualMachines/vm-cov` } } });
add('Microsoft.Web/sites/app-cov/config/web', { properties: { minTlsVersion: '1.2', ftpsState: 'Disabled', linuxFxVersion: 'NODE|22-lts', http20Enabled: true, alwaysOn: true, remoteDebuggingEnabled: false, publishingUsername: null, appSettings: null, connectionStrings: null } });
const hostPoolCov = add('Microsoft.DesktopVirtualization/hostPools/hp-cov', { properties: { hostPoolType: 'Pooled', loadBalancerType: 'BreadthFirst', maxSessionLimit: 12, preferredAppGroupType: 'Desktop', publicNetworkAccess: 'Disabled' } });
add('Microsoft.DesktopVirtualization/hostPools/hp-cov/sessionHosts/vm-cov.coverage.example', { properties: { resourceId: `${P}/Microsoft.Compute/virtualMachines/vm-cov`, status: 'Available', allowNewSession: true, sessions: 3, agentVersion: '1.0.0.0' } });
// Extensions of a cluster nest a second /providers/ segment under the cluster.
const AKS_COV = `${P}/Microsoft.ContainerService/managedClusters/aks-cov-detail`;
resources.push({ id: AKS_COV, name: 'aks-cov-detail', type: 'microsoft.containerservice/managedclusters', location: 'westeurope', resourceGroup: RG, subscriptionId: SUB, properties: { kubernetesVersion: '1.31' } });
resources.push({ id: `${AKS_COV}/providers/Microsoft.KubernetesConfiguration/extensions/flux`, name: 'flux', type: 'microsoft.kubernetesconfiguration/extensions', location: null, resourceGroup: RG, subscriptionId: SUB, properties: { extensionType: 'microsoft.flux', releaseTrain: 'Stable', version: '1.15.0', configurationProtectedSettings: null } });
resources.push({ id: `${AKS_COV}/providers/Microsoft.KubernetesConfiguration/fluxConfigurations/cov-gitops`, name: 'cov-gitops', type: 'microsoft.kubernetesconfiguration/fluxconfigurations', location: null, resourceGroup: RG, subscriptionId: SUB, properties: { sourceKind: 'GitRepository', namespace: 'flux-system', gitRepository: { url: 'https://git.coverage.example/cov/gitops' }, configurationProtectedSettings: null } });

// ---- Types that had no record anywhere in the corpus ---------------------------------------------
add('Microsoft.Cache/redisEnterprise/redise-cov', { sku: { name: 'Enterprise_E10', capacity: 2 }, properties: { minimumTlsVersion: '1.2', publicNetworkAccess: 'Disabled' } });
add('Microsoft.SqlVirtualMachine/sqlVirtualMachines/vm-cov', { properties: { virtualMachineResourceId: `${P}/Microsoft.Compute/virtualMachines/vm-cov`, sqlImageSku: 'Standard', sqlImageOffer: 'SQL2022-WS2022', sqlServerLicenseType: 'PAYG' } });
add('Microsoft.AppConfiguration/configurationStores/appcs-cov', { sku: { name: 'standard' }, properties: { publicNetworkAccess: 'Disabled', disableLocalAuth: true, enablePurgeProtection: true, softDeleteRetentionInDays: 7 } });
add('Microsoft.Devices/IotHubs/iot-cov', { sku: { name: 'S1', capacity: 1 }, properties: { publicNetworkAccess: 'Enabled', minTlsVersion: '1.2', disableLocalAuth: false } });
add('Microsoft.EventGrid/domains/evgd-cov', { properties: { inputSchema: 'CloudEventSchemaV1_0', publicNetworkAccess: 'Enabled', minimumTlsVersionAllowed: '1.2', disableLocalAuth: true } });
add('Microsoft.StreamAnalytics/streamingjobs/asa-cov', { sku: { name: 'StandardV2' }, properties: { jobType: 'Cloud', compatibilityLevel: '1.2' } });
add('Microsoft.AVS/privateClouds/avs-cov', { sku: { name: 'av36' }, properties: { managementCluster: { clusterSize: 3 }, internet: 'Disabled', networkBlock: '10.60.0.0/22' } });
add('Microsoft.RedHatOpenShift/openShiftClusters/aro-cov', { properties: { clusterProfile: { version: '4.15.27' }, apiserverProfile: { visibility: 'Private' }, masterProfile: { vmSize: 'Standard_D8s_v5', subnetId: sn('snet-a') }, workerProfiles: [{ name: 'worker', count: 3, subnetId: sn('snet-b') }] } });
add('Microsoft.Web/connections/office365-cov', { properties: { displayName: 'ops@example.invalid', api: { name: 'office365' }, statuses: [{ status: 'Connected' }] } });
add('Microsoft.HybridCompute/machines/srv-cov-detail', { properties: { osName: 'windows', status: 'Connected' } });
add('Microsoft.HybridCompute/machines/srv-cov-detail/licenseProfiles/default', { properties: { softwareAssurance: { softwareAssuranceCustomer: true }, esuProfile: { assignedLicense: `${P}/Microsoft.HybridCompute/licenses/lic-cov-esu` }, productProfile: { subscriptionStatus: 'Enabled' } } });
add('Microsoft.PowerPlatform/accounts/pp-cov', { properties: { description: 'Fictional account for the coverage tests.' } });

export const COVERAGE_FIXTURE = {
  format: 'spartanatlas.azure-inventory/v1',
  provider: 'azure',
  source: 'fixture',
  note: 'Fictional records for the coverage tests. Every name, ID and address is invented.',
  scope: { subscriptionId: SUB, subscriptionName: 'Coverage fixture (fictional)' },
  retrievedAt: '2026-12-05T00:00:00Z',
  resources,
};
