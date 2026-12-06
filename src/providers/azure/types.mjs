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
  // ---- Coverage additions (Enhancement #2). Icons verified against the V25 package. ----
  // Compute
  'microsoft.compute/availabilitysets': { label: 'Availability set', category: 'compute', icon: 'Icons/compute/10025-icon-service-Availability-Sets.svg' },
  'microsoft.compute/images': { label: 'VM image', category: 'compute', icon: 'Icons/compute/10033-icon-service-Images.svg' },
  'microsoft.compute/galleries': { label: 'Compute gallery', category: 'compute', icon: 'Icons/compute/02864-icon-service-Azure-Compute-Galleries.svg' },
  'microsoft.compute/galleries/images': { label: 'Gallery image definition', category: 'compute', icon: 'Icons/compute/10037-icon-service-Image-Definitions.svg' },
  'microsoft.compute/galleries/images/versions': { label: 'Gallery image version', category: 'compute', icon: 'Icons/compute/10038-icon-service-Image-Versions.svg' },
  'microsoft.compute/proximityplacementgroups': { label: 'Proximity placement group', category: 'compute', icon: 'Icons/networking/10365-icon-service-Proximity-Placement-Groups.svg' },
  'microsoft.compute/hostgroups': { label: 'Dedicated host group', category: 'compute', icon: 'Icons/compute/10346-icon-service-Host-Groups.svg' },
  'microsoft.compute/hostgroups/hosts': { label: 'Dedicated host', category: 'compute', icon: 'Icons/compute/10347-icon-service-Hosts.svg' },
  'microsoft.compute/virtualmachinescalesets/virtualmachines': { label: 'Scale set instance', category: 'compute', icon: 'Icons/compute/10021-icon-service-Virtual-Machine.svg' },
  'microsoft.compute/diskencryptionsets': { label: 'Disk encryption set', category: 'security', icon: 'Icons/compute/00398-icon-service-Disk-Encryption-Sets.svg' },
  'microsoft.desktopvirtualization/hostpools': { label: 'Virtual Desktop host pool', category: 'compute', icon: 'Icons/compute/00328-icon-service-Host-Pools.svg' },
  'microsoft.avs/privateclouds': { label: 'Azure VMware Solution private cloud', category: 'compute', icon: 'Icons/other/01219-icon-service-Azure-VMware-Solution.svg' },
  // Networking
  'microsoft.network/applicationsecuritygroups': { label: 'Application security group', category: 'security', icon: 'Icons/security/10244-icon-service-Application-Security-Groups.svg' },
  'microsoft.network/natgateways': { label: 'NAT gateway', category: 'network', icon: 'Icons/networking/10310-icon-service-NAT.svg' },
  'microsoft.network/publicipprefixes': { label: 'Public IP prefix', category: 'network', icon: 'Icons/networking/10372-icon-service-Public-IP-Prefixes.svg' },
  'microsoft.network/privatelinkservices': { label: 'Private Link service', category: 'network', icon: 'Icons/networking/01105-icon-service-Private-Link-Service.svg' },
  'microsoft.network/privateendpoints/privatednszonegroups': { label: 'Private DNS zone group', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  // Category stays 'other' (what an unlisted type gets): the governance sample's category counts are pinned by tests.
  'microsoft.network/privatednszones/virtualnetworklinks': { label: 'Private DNS zone link', category: 'other', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.network/privatednszones/a': { label: 'Private DNS A record set', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.network/dnszones': { label: 'DNS zone', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.network/dnsresolvers': { label: 'DNS private resolver', category: 'network', icon: 'Icons/networking/02882-icon-service-DNS-Private-Resolver.svg' },
  'microsoft.network/expressroutecircuits': { label: 'ExpressRoute circuit', category: 'network', icon: 'Icons/networking/10079-icon-service-ExpressRoute-Circuits.svg' },
  'microsoft.network/expressroutegateways': { label: 'ExpressRoute gateway (Virtual WAN)', category: 'network', icon: 'Icons/networking/10079-icon-service-ExpressRoute-Circuits.svg' },
  'microsoft.network/virtualwans': { label: 'Virtual WAN', category: 'network', icon: 'Icons/networking/10353-icon-service-Virtual-WANs.svg' },
  'microsoft.network/virtualhubs': { label: 'Virtual hub', category: 'network', icon: 'Icons/networking/00860-icon-service-Virtual-WAN-Hub.svg' },
  'microsoft.network/virtualhubs/hubvirtualnetworkconnections': { label: 'Virtual hub network connection', category: 'network', icon: 'Icons/networking/10081-icon-service-Connections.svg' },
  'microsoft.network/vpngateways': { label: 'VPN gateway (Virtual WAN)', category: 'network', icon: 'Icons/networking/10063-icon-service-Virtual-Network-Gateways.svg' },
  'microsoft.network/vpnsites': { label: 'VPN site', category: 'network', icon: 'Icons/networking/10077-icon-service-Local-Network-Gateways.svg' },
  'microsoft.network/frontdoors': { label: 'Front Door (classic)', category: 'network', icon: 'Icons/networking/10073-icon-service-Front-Door-and-CDN-Profiles.svg' },
  'microsoft.network/frontdoorwebapplicationfirewallpolicies': { label: 'Front Door WAF policy', category: 'security', icon: 'Icons/networking/10362-icon-service-Web-Application-Firewall-Policies(WAF).svg' },
  'microsoft.cdn/profiles': { label: 'Front Door and CDN profile', category: 'network', icon: 'Icons/networking/10073-icon-service-Front-Door-and-CDN-Profiles.svg' },
  'microsoft.cdn/profiles/afdendpoints': { label: 'Front Door endpoint', category: 'network', icon: 'Icons/networking/10073-icon-service-Front-Door-and-CDN-Profiles.svg' },
  'microsoft.cdn/profiles/origingroups': { label: 'Front Door origin group', category: 'network', icon: 'Icons/networking/10073-icon-service-Front-Door-and-CDN-Profiles.svg' },
  'microsoft.cdn/profiles/origingroups/origins': { label: 'Front Door origin', category: 'network', icon: 'Icons/networking/10073-icon-service-Front-Door-and-CDN-Profiles.svg' },
  'microsoft.cdn/profiles/securitypolicies': { label: 'Front Door security policy', category: 'security', icon: 'Icons/networking/10362-icon-service-Web-Application-Firewall-Policies(WAF).svg' },
  'microsoft.network/trafficmanagerprofiles': { label: 'Traffic Manager profile', category: 'network', icon: 'Icons/networking/10065-icon-service-Traffic-Manager-Profiles.svg' },
  // Storage
  // Microsoft's package has service-level icons for these storage sub-services.
  'microsoft.storage/storageaccounts/blobservices': { label: 'Blob service', category: 'storage', icon: 'Icons/general/10839-icon-service-Storage-Container.svg' },
  'microsoft.storage/storageaccounts/fileservices': { label: 'File service', category: 'storage', icon: 'Icons/general/10838-icon-service-Storage-Azure-Files.svg' },
  // Databases
  'microsoft.sql/servers/elasticpools': { label: 'SQL elastic pool', category: 'data', icon: 'Icons/databases/10134-icon-service-SQL-Elastic-Pools.svg' },
  'microsoft.sql/managedinstances': { label: 'SQL managed instance', category: 'data', icon: 'Icons/databases/10136-icon-service-SQL-Managed-Instance.svg' },
  'microsoft.sql/managedinstances/databases': { label: 'SQL managed instance database', category: 'data', icon: 'Icons/databases/10135-icon-service-Managed-Database.svg' },
  'microsoft.sqlvirtualmachine/sqlvirtualmachines': { label: 'SQL virtual machine', category: 'data', icon: 'Icons/databases/10124-icon-service-Azure-SQL-VM.svg' },
  'microsoft.dbforpostgresql/flexibleservers': { label: 'PostgreSQL flexible server', category: 'data', icon: 'Icons/databases/10131-icon-service-Azure-Database-PostgreSQL-Server.svg' },
  'microsoft.dbformysql/flexibleservers': { label: 'MySQL flexible server', category: 'data', icon: 'Icons/databases/10122-icon-service-Azure-Database-MySQL-Server.svg' },
  'microsoft.cache/redis': { label: 'Azure Cache for Redis', category: 'data', icon: 'Icons/databases/10137-icon-service-Cache-Redis.svg' },
  'microsoft.cache/redisenterprise': { label: 'Azure Managed Redis', category: 'data', icon: 'Icons/databases/03675-icon-service-Azure-Managed-Redis.svg' },
  // Applications
  'microsoft.web/serverfarms': { label: 'App Service plan', category: 'compute', icon: 'Icons/app services/00046-icon-service-App-Service-Plans.svg' },
  'microsoft.web/sites': { label: 'App Service app', category: 'compute', icon: 'Icons/app services/10035-icon-service-App-Services.svg' },
  'microsoft.web/sites/slots': { label: 'App Service deployment slot', category: 'compute', icon: 'Icons/general/10849-icon-service-Web-Slots.svg' },
  'microsoft.web/hostingenvironments': { label: 'App Service Environment', category: 'compute', icon: 'Icons/app services/10047-icon-service-App-Service-Environments.svg' },
  'microsoft.web/connections': { label: 'API connection', category: 'integration', icon: 'Icons/integration/10048-icon-service-API-Connections.svg' },
  'microsoft.logic/workflows': { label: 'Logic app', category: 'integration', icon: 'Icons/integration/02631-icon-service-Logic-Apps.svg' },
  'microsoft.logic/integrationaccounts': { label: 'Integration account', category: 'integration', icon: 'Icons/integration/10218-icon-service-Integration-Accounts.svg' },
  'microsoft.appconfiguration/configurationstores': { label: 'App Configuration store', category: 'integration', icon: 'Icons/integration/10219-icon-service-App-Configuration.svg' },
  // Containers
  'microsoft.containerservice/managedclusters': { label: 'Kubernetes service (AKS)', category: 'compute', icon: 'Icons/containers/10023-icon-service-Kubernetes-Services.svg' },
  'microsoft.containerregistry/registries': { label: 'Container registry', category: 'compute', icon: 'Icons/containers/10105-icon-service-Container-Registries.svg' },
  'microsoft.app/containerapps': { label: 'Container app', category: 'compute', icon: 'Icons/other/02884-icon-service-Worker-Container-App.svg' },
  'microsoft.app/managedenvironments': { label: 'Container Apps environment', category: 'compute', icon: 'Icons/other/02989-icon-service-Container-Apps-Environments.svg' },
  'microsoft.containerinstance/containergroups': { label: 'Container instance group', category: 'compute', icon: 'Icons/containers/10104-icon-service-Container-Instances.svg' },
  'microsoft.redhatopenshift/openshiftclusters': { label: 'Azure Red Hat OpenShift cluster', category: 'compute', icon: 'Icons/containers/03331-icon-service-Azure-Red-Hat-OpenShift.svg' },
  // Monitoring
  'microsoft.insights/components': { label: 'Application Insights', category: 'management', icon: 'Icons/monitor/00012-icon-service-Application-Insights.svg' },
  // Microsoft's package has no icon for action groups; the alerts icon is the closest official one.
  'microsoft.insights/actiongroups': { label: 'Action group', category: 'management', icon: 'Icons/management + governance/00002-icon-service-Alerts.svg' },
  'microsoft.insights/metricalerts': { label: 'Metric alert rule', category: 'management', icon: 'Icons/management + governance/00002-icon-service-Alerts.svg' },
  'microsoft.insights/scheduledqueryrules': { label: 'Log search alert rule', category: 'management', icon: 'Icons/management + governance/00002-icon-service-Alerts.svg' },
  'microsoft.insights/activitylogalerts': { label: 'Activity log alert rule', category: 'management', icon: 'Icons/management + governance/00002-icon-service-Alerts.svg' },
  'microsoft.insights/diagnosticsettings': { label: 'Diagnostic setting', category: 'management', icon: 'Icons/monitor/00008-icon-service-Diagnostics-Settings.svg' },
  'microsoft.insights/autoscalesettings': { label: 'Autoscale setting', category: 'management', icon: 'Icons/monitor/10832-icon-service-Auto-Scale.svg' },
  // Governance. Microsoft's package has no icon for management locks; the readable label is shown instead.
  'microsoft.authorization/locks': { label: 'Management lock', category: 'management' },
  // Integration
  'microsoft.eventgrid/topics': { label: 'Event Grid topic', category: 'integration', icon: 'Icons/integration/10206-icon-service-Event-Grid-Topics.svg' },
  'microsoft.eventgrid/systemtopics': { label: 'Event Grid system topic', category: 'integration', icon: 'Icons/integration/10206-icon-service-Event-Grid-Topics.svg' },
  'microsoft.eventgrid/domains': { label: 'Event Grid domain', category: 'integration', icon: 'Icons/integration/10215-icon-service-Event-Grid-Domains.svg' },
  'microsoft.eventgrid/eventsubscriptions': { label: 'Event Grid subscription', category: 'integration', icon: 'Icons/integration/10221-icon-service-Event-Grid-Subscriptions.svg' },
  'microsoft.eventgrid/systemtopics/eventsubscriptions': { label: 'Event Grid subscription', category: 'integration', icon: 'Icons/integration/10221-icon-service-Event-Grid-Subscriptions.svg' },
  'microsoft.eventgrid/topics/eventsubscriptions': { label: 'Event Grid subscription', category: 'integration', icon: 'Icons/integration/10221-icon-service-Event-Grid-Subscriptions.svg' },
  // Analytics
  'microsoft.datafactory/factories': { label: 'Data factory', category: 'data', icon: 'Icons/analytics/10126-icon-service-Data-Factories.svg' },
  'microsoft.synapse/workspaces': { label: 'Synapse workspace', category: 'data', icon: 'Icons/analytics/00606-icon-service-Azure-Synapse-Analytics.svg' },
  'microsoft.databricks/workspaces': { label: 'Azure Databricks workspace', category: 'data', icon: 'Icons/analytics/10787-icon-service-Azure-Databricks.svg' },
  'microsoft.kusto/clusters': { label: 'Azure Data Explorer cluster', category: 'data', icon: 'Icons/analytics/10145-icon-service-Azure-Data-Explorer-Clusters.svg' },
  'microsoft.streamanalytics/streamingjobs': { label: 'Stream Analytics job', category: 'data', icon: 'Icons/analytics/00042-icon-service-Stream-Analytics-Jobs.svg' },
  // Backup and recovery
  'microsoft.dataprotection/backupvaults': { label: 'Backup vault', category: 'management', icon: 'Icons/other/02361-icon-service-Backup-Vault.svg' },
  'microsoft.dataprotection/backupvaults/backupinstances': { label: 'Backup instance', category: 'management', icon: 'Icons/other/02361-icon-service-Backup-Vault.svg' },
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems': { label: 'Backup protected item', category: 'management', icon: 'Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg' },
  // AI
  'microsoft.machinelearningservices/workspaces': { label: 'Machine Learning workspace', category: 'other', icon: 'Icons/ai + machine learning/10166-icon-service-Machine-Learning.svg' },
  'microsoft.search/searchservices': { label: 'Azure AI Search service', category: 'other', icon: 'Icons/ai + machine learning/10044-icon-service-Cognitive-Search.svg' },
  // Hybrid
  'microsoft.kubernetes/connectedclusters': { label: 'Azure Arc Kubernetes cluster', category: 'compute', icon: 'Icons/hybrid + multicloud/01088-icon-service-Arc-Kubernetes.svg' },
  // IoT
  'microsoft.devices/iothubs': { label: 'IoT hub', category: 'integration', icon: 'Icons/iot/10182-icon-service-IoT-Hub.svg' },
  'microsoft.resources/resourcegroups': {
    label: 'Resource group', category: 'management',
    icon: 'Icons/general/10007-icon-service-Resource-Groups.svg',
  },
  // Child and instance records (discovery's -ResourceDetail; ./detail.mjs)
  'microsoft.network/dnszones/a': { label: 'DNS A record set', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.network/dnszones/cname': { label: 'DNS CNAME record set', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.network/privatednszones/cname': { label: 'Private DNS CNAME record set', category: 'network', icon: 'Icons/networking/10064-icon-service-DNS-Zones.svg' },
  'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces': { label: 'Scale set instance network interface', category: 'network', icon: 'Icons/networking/10080-icon-service-Network-Interfaces.svg' },
  'microsoft.network/firewallpolicies/rulecollectiongroups': { label: 'Firewall policy rule collection group', category: 'security', icon: 'Icons/networking/00272-icon-service-Azure-Firewall-Policy.svg' },
  'microsoft.recoveryservices/vaults/backuppolicies': { label: 'Backup policy', category: 'management', icon: 'Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg' },
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers': { label: 'Backup protection container', category: 'management', icon: 'Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg' },
  'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems': { label: 'Replicated item (Site Recovery)', category: 'management', icon: 'Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg' },
  'microsoft.web/sites/config': { label: 'App Service configuration', category: 'compute', icon: 'Icons/app services/10035-icon-service-App-Services.svg' },
  'microsoft.kubernetesconfiguration/extensions': { label: 'Cluster extension', category: 'compute', icon: 'Icons/containers/10023-icon-service-Kubernetes-Services.svg' },
  'microsoft.kubernetesconfiguration/fluxconfigurations': { label: 'Flux configuration', category: 'compute', icon: 'Icons/containers/10023-icon-service-Kubernetes-Services.svg' },
  'microsoft.desktopvirtualization/hostpools/sessionhosts': { label: 'Virtual Desktop session host', category: 'compute', icon: 'Icons/compute/00328-icon-service-Host-Pools.svg' },
};

/** A readable label for any Azure type, including ones not in the catalogue. */
export function describeAzureType(type) {
  const key = String(type).toLowerCase();
  if (key === 'spartanatlas/unrecognized-reference') {
    return { label: 'Unrecognized reference', category: 'other', type: key, mapped: false };
  }
  // A host that telemetry recorded a call to and that no resource in the inventory answers to.
  if (key === 'spartanatlas/external-endpoint') return { label: 'External endpoint', category: 'other', type: key, mapped: false };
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
