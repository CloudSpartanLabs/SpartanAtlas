// The Azure coverage matrix: for every resource type SpartanAtlas has an entry for,
// what it does with it (label, category, icon, key facts, relationship mappings),
// where each mapping is documented, whether a test exercises it, and what is known
// not to be covered. docs/azure-coverage.md is generated from this file by
// scripts/build-coverage-doc.mjs, and `spartanatlas coverage` prints it.
//
// A type is called "specialised" only when it has curated facts or relationship
// mappings AND a test exercises them on a record of that type (TESTED_TYPES, which
// test/coverage.test.mjs recomputes from the fixtures and compares). A type with a
// catalogue entry and nothing more is "recognised". Any other type is "generic":
// it is still read, listed, drawn with a generic icon and shown in every report.

import { AZURE_TYPES, describeAzureType } from './types.mjs';
import { detailTableOf } from './detail.mjs';
import { REFERENCE_RULES } from './normalize.mjs';
import { RELATION_RULES, CONFIG_RELATIONS, HOST_SOURCES, relationshipKindsFor } from './relations.mjs';
import { AZURE_FACTS } from './facts.mjs';

const TEMPLATES = 'https://learn.microsoft.com/en-us/azure/templates/';

/** The areas the matrix is grouped by, in display order. */
export const COVERAGE_AREAS = ['Compute', 'Networking', 'Storage', 'Databases', 'Applications', 'Containers', 'Security', 'Identity', 'Monitoring', 'Governance', 'Integration', 'Analytics', 'Backup', 'AI', 'Hybrid', 'Other'];

// First match wins: [prefix or exact type, area].
const AREA_RULES = [
  ['microsoft.compute/disks', 'Storage'], ['microsoft.compute/snapshots', 'Storage'], ['microsoft.compute/restorepointcollections', 'Backup'],
  ['microsoft.compute/sshpublickeys', 'Security'], ['microsoft.compute/diskencryptionsets', 'Security'],
  ['microsoft.compute/', 'Compute'], ['microsoft.desktopvirtualization/', 'Compute'], ['microsoft.avs/', 'Compute'],
  ['microsoft.network/networksecuritygroups', 'Networking'], ['microsoft.network/', 'Networking'], ['microsoft.cdn/', 'Networking'],
  ['microsoft.storage/', 'Storage'],
  ['microsoft.sql/', 'Databases'], ['microsoft.sqlvirtualmachine/', 'Databases'], ['microsoft.documentdb/', 'Databases'], ['microsoft.dbforpostgresql/', 'Databases'], ['microsoft.dbformysql/', 'Databases'], ['microsoft.cache/', 'Databases'],
  ['microsoft.azurearcdata/', 'Hybrid'], ['microsoft.hybridcompute/', 'Hybrid'], ['microsoft.kubernetes/', 'Hybrid'],
  ['microsoft.web/connections', 'Integration'], ['microsoft.web/', 'Applications'], ['microsoft.apimanagement/', 'Applications'], ['microsoft.appconfiguration/', 'Applications'], ['microsoft.maps/', 'Applications'], ['microsoft.powerplatform/', 'Applications'],
  ['microsoft.containerservice/', 'Containers'], ['microsoft.kubernetesconfiguration/', 'Containers'], ['microsoft.containerregistry/', 'Containers'], ['microsoft.app/', 'Containers'], ['microsoft.containerinstance/', 'Containers'], ['microsoft.redhatopenshift/', 'Containers'],
  ['microsoft.keyvault/', 'Security'],
  ['microsoft.managedidentity/', 'Identity'], ['microsoft.aad/', 'Identity'],
  ['microsoft.insights/', 'Monitoring'], ['microsoft.operationalinsights/', 'Monitoring'], ['microsoft.operationsmanagement/', 'Monitoring'],
  ['microsoft.authorization/', 'Governance'], ['microsoft.resources/', 'Governance'], ['microsoft.maintenance/', 'Governance'], ['microsoft.automation/', 'Governance'],
  ['microsoft.servicebus/', 'Integration'], ['microsoft.eventhub/', 'Integration'], ['microsoft.eventgrid/', 'Integration'], ['microsoft.logic/', 'Integration'], ['microsoft.devices/', 'Integration'],
  ['microsoft.datafactory/', 'Analytics'], ['microsoft.synapse/', 'Analytics'], ['microsoft.databricks/', 'Analytics'], ['microsoft.kusto/', 'Analytics'], ['microsoft.streamanalytics/', 'Analytics'],
  ['microsoft.recoveryservices/', 'Backup'], ['microsoft.dataprotection/', 'Backup'],
  ['microsoft.cognitiveservices/', 'AI'], ['microsoft.machinelearningservices/', 'AI'], ['microsoft.search/', 'AI'],
];

/** The coverage area of a type (lower case). */
export function areaOf(type) {
  const t = String(type).toLowerCase();
  const hit = AREA_RULES.find(([prefix]) => (prefix.endsWith('/') ? t.startsWith(prefix) : t === prefix || t.startsWith(`${prefix}/`)));
  return hit ? hit[1] : 'Other';
}

/**
 * What is known not to be covered, per type. Each line is something that could not
 * be evidenced from Microsoft's documentation or from what Azure Resource Graph
 * returns, so SpartanAtlas does not claim it.
 */
export const TYPE_LIMITS = {
  'microsoft.resources/resourcegroups': 'A resource group is a container, not a record in the resource list: it is read from the containers part of the inventory and shown as a group. The type is in the catalogue only so that a reference to a group gets a readable label; no record of it can be tested.',
  'microsoft.powerplatform/accounts': 'The documented properties hold only a description, so there are no curated facts and no links.',
  'microsoft.web/connections': 'The connector is named by properties.api, which is a managed API of a region and not a resource of the inventory, so no link is made. Connection parameters can hold secrets and are not shown.',
  'microsoft.desktopvirtualization/hostpools/sessionhosts': 'Present only with discovery\'s -ResourceDetail. The link to the virtual machine reads properties.resourceId, a read-only property in the REST reference; an Arc or Azure Local session host is linked the same way when its ID is a resource of the inventory.',
  'microsoft.network/dnszones/a': 'Present only with -ResourceDetail. An address is tied to a resource only when exactly one public IP address resource in the inventory has that address; an alias record names its target by ID and is linked as stated.',
  'microsoft.network/dnszones/cname': 'Present only with -ResourceDetail. The alias is tied to a resource only when it is exactly a documented host name of one resource in the inventory. Other record types (TXT, MX, NS, SOA, SRV, CAA and the rest) are listed with a generic label and no links.',
  'microsoft.network/privatednszones/cname': 'Present only with -ResourceDetail. The alias is tied to a resource only by an exact documented host name.',
  'microsoft.network/firewallpolicies/rulecollectiongroups': 'Present only with -ResourceDetail. Rule collections and rules are counted; the rules themselves are in the record and are listed with its properties, but they are not evaluated and no link is made from a rule\'s addresses or FQDNs.',
  'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems': 'Present only with -ResourceDetail. The replicated machine is read from providerSpecificDetails.fabricObjectId, which exists for Azure-to-Azure replication only; for other providers the item is listed without a link to its source.',
  'microsoft.web/sites/config': 'Present only with -ResourceDetail. Discovery writes app settings, connection strings and publishing credentials as null, so only the setting names that remain are shown. The configuration checks still read the app record, not this one.',
  'microsoft.kubernetesconfiguration/extensions': 'Present only with -ResourceDetail. Protected settings are written as null by discovery. The pinned version is shown only when one is set.',
  'microsoft.kubernetesconfiguration/fluxconfigurations': 'Present only with -ResourceDetail. The repository URL is shown after redaction; what the configuration deploys is not read.',
  'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces': 'Present only with -ResourceDetail. The property path of the subnet follows the network interface shape and was not verified against a live Resource Graph row.',
  'microsoft.compute/virtualmachinescalesets/virtualmachines': 'Instances are in the Resource Graph table computeresources, which discovery does not read. Mapped only when an inventory carries them.',
  'microsoft.network/privatednszones/a': 'DNS record sets are in the Resource Graph table dnsresources, which discovery does not read. Mapped only when an inventory carries them. A record that points at an address two resources share makes no link.',
  'microsoft.network/privateendpoints': 'The endpoint\'s own network interface (properties.networkInterfaces) is read for its private IP address on the network page, but is not made a link: the interface and the endpoint are each linked to the subnet. A connection to a target outside the inventory is kept and marked unresolved.',
  'microsoft.network/privateendpoints/privatednszonegroups': 'Not listed among the types of the Resource Graph resources table. Mapped only when an inventory carries them.',
  'microsoft.network/virtualhubs/hubvirtualnetworkconnections': 'Not listed among the types of the Resource Graph resources table. Mapped only when an inventory carries them; without them a hub\'s spokes are not known.',
  'microsoft.network/virtualhubs': 'Not listed among the types of the Resource Graph resources table. Mapped only when an inventory carries them.',
  'microsoft.network/virtualwans': 'The list of hubs on the Virtual WAN record (properties.virtualHubs) was not found in the documentation checked; the link is read from each hub\'s properties.virtualWan instead.',
  'microsoft.network/firewallpolicies': 'The read-only lists properties.firewalls and properties.childPolicies were not verified; links come from the firewall\'s firewallPolicy and the policy\'s basePolicy.',
  'microsoft.network/ddosprotectionplans': 'The plan\'s own lists of virtual networks and public IP addresses were not verified; links come from the virtual network and the public IP address.',
  'microsoft.cdn/profiles/origingroups': 'Not listed among the types of the Resource Graph resources table. Mapped only when an inventory carries them.',
  'microsoft.cdn/profiles/origingroups/origins': 'Not listed among the types of the Resource Graph resources table. Mapped only when an inventory carries them; without them a Front Door Standard/Premium profile has no link to what it serves. An origin named only by host is linked when exactly one resource has that host name.',
  'microsoft.cdn/profiles/afdendpoints': 'properties.hostName was not found on the template reference checked; it is shown when present and used to match host names.',
  'microsoft.cdn/profiles': 'Routes and rule sets are not read. Which endpoint sends traffic to which origin group is not shown.',
  'microsoft.network/frontdoors': 'Routing rules are counted, not followed: which front end sends traffic to which back-end pool is not shown.',
  'microsoft.network/trafficmanagerprofiles': 'properties.dnsConfig.fqdn was not found on the template reference checked; it is shown when present. An external endpoint is linked only when exactly one resource has that host name.',
  'microsoft.network/applicationgateways': 'Routing rules are not followed: which listener sends traffic to which back-end pool is not shown. A back-end address that is a private IP address is linked as inferred, because two networks can use the same address.',
  'microsoft.network/routetables': 'A next hop is linked to a resource only when exactly one resource in the inventory has that private IP address; the link is inferred. Effective routes are not read.',
  'microsoft.network/networksecuritygroups': 'Rules are read as configured. Effective security rules, and the rules Azure Virtual Network Manager adds, are not read.',
  'microsoft.network/virtualnetworks': 'Peerings are read from each side as configured. A peering whose other side is outside the inventory is shown as unresolved.',
  'microsoft.network/expressroutecircuits': 'Provider-side state is what Azure reports on the circuit record; nothing is measured.',
  'microsoft.web/staticsites': 'Linked back ends (linkedBackends) and properties.defaultHostname were not verified against the documentation checked; no link is made from them, the host name is used only to match.',
  'microsoft.web/sites': 'App settings are used only when the inventory carries them (whether Resource Graph returns them was not verified). Only two documented forms make a link: a Key Vault reference (the vault\'s name is read, never the value) and AzureWebJobsStorage__accountName. Connection strings are never read.',
  'microsoft.web/sites/slots': 'Whether Resource Graph lists deployment slots in the resources table was not verified. Mapped when an inventory carries them.',
  'microsoft.containerservice/managedclusters': 'Add-on settings (the monitoring add-on\'s workspace, the Application Gateway ingress add-on) are not mapped: their keys were not verified. The link to a container registry is inferred from a role assignment to the kubelet identity and needs role assignments in the inventory. Node pools are linked through the node resource group name, at medium confidence.',
  'microsoft.containerregistry/registries': 'properties.loginServer and properties.privateEndpointConnections could not be checked against the REST reference (page not found); they are used when present.',
  'microsoft.app/containerapps': 'properties.configuration.ingress.fqdn was not verified; it is shown and used to match host names when present.',
  'microsoft.storage/storageaccounts': 'properties.primaryEndpoints and properties.privateEndpointConnections were not verified on the pages checked; they are used when present. Containers, shares and their access levels are not read.',
  'microsoft.storage/storageaccounts/blobservices': 'Not listed among the types of the Resource Graph resources table. Facts are shown only when an inventory carries the record.',
  'microsoft.storage/storageaccounts/fileservices': 'Not listed among the types of the Resource Graph resources table. Facts are shown only when an inventory carries the record.',
  'microsoft.managedidentity/userassignedidentities': 'properties.principalId and properties.clientId were not verified on the pages checked; they are used when present to match Key Vault access policies.',
  'microsoft.keyvault/vaults': 'An access policy is linked to an identity only when its object ID is the principal ID of exactly one managed identity in the inventory. Users, groups and applications are not resources and are not linked. Keys, secrets and certificates are never read.',
  'microsoft.cognitiveservices/accounts': 'properties.endpoint and properties.privateEndpointConnections were not verified on the pages checked; they are used when present. Model deployments are not read.',
  'microsoft.insights/diagnosticsettings': 'Not listed among the types of the Resource Graph resources table (diagnostic settings are an extension resource). Mapped only when an inventory carries them, so "which resources send logs where" is not known from discovery today.',
  'microsoft.authorization/locks': 'Not listed among the types of the Resource Graph resources table; discovery reads locks into the governance section instead.',
  'microsoft.eventgrid/systemtopics': 'Whether Resource Graph lists system topics in the resources table was not confirmed. Mapped when an inventory carries them.',
  'microsoft.eventgrid/eventsubscriptions': 'Event subscriptions are extension or child resources and were not confirmed in the Resource Graph resources table. Mapped when an inventory carries them. A destination that is a webhook is never read (redacted).',
  'microsoft.eventgrid/systemtopics/eventsubscriptions': 'Not confirmed in the Resource Graph resources table. Mapped when an inventory carries them. A webhook destination is never read.',
  'microsoft.eventgrid/topics/eventsubscriptions': 'Not confirmed in the Resource Graph resources table. Mapped when an inventory carries them. A webhook destination is never read.',
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems': 'Protected items are in the Resource Graph table recoveryservicesresources, which discovery does not read. Without them "what is backed up" is not known. A vaultId property was not found in the documentation; the vault is the record\'s parent.',
  'microsoft.dataprotection/backupvaults/backupinstances': 'Backup instances are in the Resource Graph table recoveryservicesresources, which discovery does not read. Mapped only when an inventory carries them.',
  'microsoft.hybridcompute/machines': 'properties.osName, status and agentVersion were not found on the template reference (they are read-only values); they are shown when present.',
  'microsoft.kubernetes/connectedclusters': 'properties.kubernetesVersion, connectivityStatus, agentVersion and totalNodeCount were not found on the template reference (they are read-only values); they are shown when present.',
  'microsoft.databricks/workspaces': 'Subnets are linked by the names in properties.parameters, inside the virtual network that customVirtualNetworkId names. The managed resource group is shown, not linked.',
  'microsoft.synapse/workspaces': 'The default data lake is linked by its account URL when no resource ID is given. Pools and linked services are not read.',
  'microsoft.datafactory/factories': 'Linked services, pipelines and integration runtimes are child resources that discovery does not read, so what a factory connects to is not shown.',
  'microsoft.logic/workflows': 'API connections and the actions inside a workflow are not followed; only the integration account and integration service environment are linked.',
  'microsoft.apimanagement/service': 'APIs, back ends and named values are child resources that discovery does not read, so what a gateway fronts is not shown.',
  'microsoft.sql/servers/databases': 'Failover groups and geo-replication partners are linked only through failoverGroupId and sourceDatabaseId when present.',
  'microsoft.documentdb/databaseaccounts': 'Databases and containers are not read.',
};

/** Limits that apply to every type. */
export const GENERAL_LIMITS = [
  'Child and instance records (DNS record sets, scale set instances, session hosts, protected items, rule collection groups, site configuration and the rest) are in the inventory only when discovery was run with -ResourceDetail. Without it they are not shown, which does not mean there are none. They are counted apart from resources, listed under the resource they belong to, and not drawn as boxes in group diagrams. Discovery cannot add these as records of their own, because Azure does not offer them in any Resource Graph table: private DNS zone groups of a private endpoint, virtual hub connections, CDN origins and routes, diagnostic settings, and storage blob or file service settings.',
  'Every link is read from configuration. A configured link, route or rule does not prove that traffic flows or that access is effective.',
  'Runtime-observed links exist only when the inventory has the optional runtime part (calls recorded by Application Insights). They start at the Application Insights component, not at the app that made the calls: the documented way an app names its component is the APPLICATIONINSIGHTS_CONNECTION_STRING setting, which holds an instrumentation key and is never read, and the "hidden-link" tags the portal writes are not documented for this in Microsoft Learn. Flow logs and connection monitors are not read.',
  'The target of a recorded call is tied to a resource only when its name is exactly a documented host name property of one resource in the inventory (see "Where host names and addresses are read from"). A custom domain, a private-link alias, an IP address or a host with no such property stays an external endpoint. A missing runtime link is not evidence that there is no dependency.',
  'A link is made from a host name, address, object ID or workspace ID only when exactly one resource in the inventory has that value. When two do, no link is made.',
  'No link is made from a secret. Connection strings, keys, tokens and webhook addresses are redacted before any rule runs, and a redacted value is never matched. A Key Vault reference in an app setting is the one exception: only the vault\'s name is read from it.',
  'No link is made because two names look alike.',
  'Discovery reads the Resource Graph table "resources" (plus resource containers and the governance lists). Types that live in other tables (computeresources, dnsresources, recoveryservicesresources and others) are mapped only when an inventory carries them.',
  'Read-only properties that Azure fills in (lists of attached resources, host names, state) are used when present. A property that is absent is never shown as zero, "none" or "No".',
  'Types outside this list are not dropped: they are read, listed, linked to their parent and resource group, drawn with a generic icon and shown in every report with all their properties.',
];

/**
 * Types whose facts and relationship mappings a test exercises on a record of that
 * type (the samples under examples/ and test/fixtures/azure-coverage-fixture.mjs).
 * test/coverage.test.mjs recomputes this list and fails when it differs.
 */
export const TESTED_TYPES = new Set([
  /* TESTED_TYPES:BEGIN */
  'microsoft.aad/domainservices',
  'microsoft.apimanagement/service',
  'microsoft.app/containerapps',
  'microsoft.app/managedenvironments',
  'microsoft.appconfiguration/configurationstores',
  'microsoft.authorization/locks',
  'microsoft.automation/automationaccounts',
  'microsoft.avs/privateclouds',
  'microsoft.azurearcdata/sqlserverinstances',
  'microsoft.azurearcdata/sqlserverinstances/databases',
  'microsoft.cache/redis',
  'microsoft.cache/redisenterprise',
  'microsoft.cdn/profiles',
  'microsoft.cdn/profiles/afdendpoints',
  'microsoft.cdn/profiles/origingroups',
  'microsoft.cdn/profiles/origingroups/origins',
  'microsoft.cdn/profiles/securitypolicies',
  'microsoft.cognitiveservices/accounts',
  'microsoft.cognitiveservices/accounts/projects',
  'microsoft.compute/availabilitysets',
  'microsoft.compute/diskencryptionsets',
  'microsoft.compute/disks',
  'microsoft.compute/galleries',
  'microsoft.compute/galleries/images',
  'microsoft.compute/galleries/images/versions',
  'microsoft.compute/hostgroups',
  'microsoft.compute/hostgroups/hosts',
  'microsoft.compute/images',
  'microsoft.compute/proximityplacementgroups',
  'microsoft.compute/restorepointcollections',
  'microsoft.compute/snapshots',
  'microsoft.compute/sshpublickeys',
  'microsoft.compute/virtualmachines',
  'microsoft.compute/virtualmachines/extensions',
  'microsoft.compute/virtualmachinescalesets',
  'microsoft.compute/virtualmachinescalesets/virtualmachines',
  'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces',
  'microsoft.containerinstance/containergroups',
  'microsoft.containerregistry/registries',
  'microsoft.containerservice/managedclusters',
  'microsoft.databricks/workspaces',
  'microsoft.datafactory/factories',
  'microsoft.dataprotection/backupvaults',
  'microsoft.dataprotection/backupvaults/backupinstances',
  'microsoft.dbformysql/flexibleservers',
  'microsoft.dbforpostgresql/flexibleservers',
  'microsoft.desktopvirtualization/hostpools',
  'microsoft.desktopvirtualization/hostpools/sessionhosts',
  'microsoft.devices/iothubs',
  'microsoft.documentdb/databaseaccounts',
  'microsoft.eventgrid/domains',
  'microsoft.eventgrid/eventsubscriptions',
  'microsoft.eventgrid/systemtopics',
  'microsoft.eventgrid/systemtopics/eventsubscriptions',
  'microsoft.eventgrid/topics',
  'microsoft.eventgrid/topics/eventsubscriptions',
  'microsoft.eventhub/namespaces',
  'microsoft.hybridcompute/machines',
  'microsoft.hybridcompute/machines/extensions',
  'microsoft.hybridcompute/machines/licenseprofiles',
  'microsoft.insights/actiongroups',
  'microsoft.insights/activitylogalerts',
  'microsoft.insights/autoscalesettings',
  'microsoft.insights/components',
  'microsoft.insights/datacollectionrules',
  'microsoft.insights/diagnosticsettings',
  'microsoft.insights/metricalerts',
  'microsoft.insights/scheduledqueryrules',
  'microsoft.keyvault/vaults',
  'microsoft.kubernetes/connectedclusters',
  'microsoft.kubernetesconfiguration/extensions',
  'microsoft.kubernetesconfiguration/fluxconfigurations',
  'microsoft.kusto/clusters',
  'microsoft.logic/integrationaccounts',
  'microsoft.logic/workflows',
  'microsoft.machinelearningservices/workspaces',
  'microsoft.maintenance/maintenanceconfigurations',
  'microsoft.managedidentity/userassignedidentities',
  'microsoft.maps/accounts',
  'microsoft.network/applicationgateways',
  'microsoft.network/applicationgatewaywebapplicationfirewallpolicies',
  'microsoft.network/applicationsecuritygroups',
  'microsoft.network/azurefirewalls',
  'microsoft.network/bastionhosts',
  'microsoft.network/connections',
  'microsoft.network/ddosprotectionplans',
  'microsoft.network/dnsresolvers',
  'microsoft.network/dnszones',
  'microsoft.network/dnszones/a',
  'microsoft.network/dnszones/cname',
  'microsoft.network/expressroutecircuits',
  'microsoft.network/expressroutegateways',
  'microsoft.network/firewallpolicies',
  'microsoft.network/firewallpolicies/rulecollectiongroups',
  'microsoft.network/frontdoors',
  'microsoft.network/frontdoorwebapplicationfirewallpolicies',
  'microsoft.network/loadbalancers',
  'microsoft.network/localnetworkgateways',
  'microsoft.network/natgateways',
  'microsoft.network/networkinterfaces',
  'microsoft.network/networksecuritygroups',
  'microsoft.network/networkwatchers',
  'microsoft.network/privatednszones',
  'microsoft.network/privatednszones/a',
  'microsoft.network/privatednszones/cname',
  'microsoft.network/privatednszones/virtualnetworklinks',
  'microsoft.network/privateendpoints',
  'microsoft.network/privateendpoints/privatednszonegroups',
  'microsoft.network/privatelinkservices',
  'microsoft.network/publicipaddresses',
  'microsoft.network/publicipprefixes',
  'microsoft.network/routetables',
  'microsoft.network/trafficmanagerprofiles',
  'microsoft.network/virtualhubs',
  'microsoft.network/virtualhubs/hubvirtualnetworkconnections',
  'microsoft.network/virtualnetworkgateways',
  'microsoft.network/virtualnetworks',
  'microsoft.network/virtualnetworks/subnets',
  'microsoft.network/virtualwans',
  'microsoft.network/vpngateways',
  'microsoft.network/vpnsites',
  'microsoft.operationalinsights/workspaces',
  'microsoft.operationsmanagement/solutions',
  'microsoft.powerplatform/accounts',
  'microsoft.recoveryservices/vaults',
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers',
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems',
  'microsoft.recoveryservices/vaults/backuppolicies',
  'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems',
  'microsoft.redhatopenshift/openshiftclusters',
  'microsoft.search/searchservices',
  'microsoft.servicebus/namespaces',
  'microsoft.sql/managedinstances',
  'microsoft.sql/managedinstances/databases',
  'microsoft.sql/servers',
  'microsoft.sql/servers/databases',
  'microsoft.sql/servers/elasticpools',
  'microsoft.sqlvirtualmachine/sqlvirtualmachines',
  'microsoft.storage/storageaccounts',
  'microsoft.storage/storageaccounts/blobservices',
  'microsoft.storage/storageaccounts/fileservices',
  'microsoft.streamanalytics/streamingjobs',
  'microsoft.synapse/workspaces',
  'microsoft.web/connections',
  'microsoft.web/hostingenvironments',
  'microsoft.web/serverfarms',
  'microsoft.web/sites',
  'microsoft.web/sites/config',
  'microsoft.web/sites/slots',
  'microsoft.web/staticsites',
  /* TESTED_TYPES:END */
]);

const uniq = (xs) => [...new Set(xs)];
const DOC_ORDER = (a, b) => a.localeCompare(b);

function docsFor(type) {
  const urls = [];
  if (REFERENCE_RULES.some((r) => r.type === type)) urls.push(`${TEMPLATES}${type.startsWith('microsoft.network/virtualnetworks/subnets') ? 'microsoft.network/virtualnetworks/subnets' : type}`);
  for (const r of RELATION_RULES) if (r.type === type) urls.push(r.docs);
  for (const r of CONFIG_RELATIONS) if (r.type === type) urls.push(r.docs);
  for (const s of HOST_SOURCES) if (s.type === type) urls.push(s.docs);
  return uniq(urls.filter(Boolean)).sort(DOC_ORDER);
}

const factRules = (type) => AZURE_FACTS[type] ?? [];

/** One row of the matrix for a catalogued type. */
function rowFor(type) {
  const described = describeAzureType(type);
  const factLabels = uniq(factRules(type).map(([label]) => label));
  const relationships = relationshipKindsFor(type, REFERENCE_RULES);
  const tests = TESTED_TYPES.has(type);
  const row = {
    type,
    label: described.label,
    category: described.category,
    area: areaOf(type),
    icon: described.icon ? 'official' : 'generic',
    facts: factLabels.length,
    factLabels,
    relationships,
    docs: docsFor(type),
    tests,
    limits: TYPE_LIMITS[type] ?? null,
  };
  row.handling = handlingOf(row);
  return row;
}

/** specialised | recognised | generic, for a matrix row (or null for a type with no row). */
export function handlingOf(row) {
  if (!row) return 'generic';
  return row.tests && (row.facts > 0 || row.relationships.length > 0) ? 'specialised' : 'recognised';
}

/** The whole matrix: one row per catalogued type, by area and then type. */
export function coverageMatrix() {
  return Object.keys(AZURE_TYPES)
    .map(rowFor)
    .sort((a, b) => COVERAGE_AREAS.indexOf(a.area) - COVERAGE_AREAS.indexOf(b.area) || a.type.localeCompare(b.type));
}

/** Counts over a matrix. */
export function coverageSummary(rows = coverageMatrix()) {
  const byArea = COVERAGE_AREAS.map((area) => {
    const inArea = rows.filter((r) => r.area === area);
    return { area, types: inArea.length, withFacts: inArea.filter((r) => r.facts > 0).length, withRelationships: inArea.filter((r) => r.relationships.length > 0).length, withTests: inArea.filter((r) => r.tests).length, specialised: inArea.filter((r) => r.handling === 'specialised').length };
  }).filter((a) => a.types > 0);
  return {
    types: rows.length,
    withOfficialIcon: rows.filter((r) => r.icon === 'official').length,
    withFacts: rows.filter((r) => r.facts > 0).length,
    withRelationships: rows.filter((r) => r.relationships.length > 0).length,
    withTests: rows.filter((r) => r.tests).length,
    specialised: rows.filter((r) => r.handling === 'specialised').length,
    recognised: rows.filter((r) => r.handling === 'recognised').length,
    explicitRules: REFERENCE_RULES.length + RELATION_RULES.length,
    configurationRules: CONFIG_RELATIONS.length,
    byArea,
  };
}

/** Every relationship mapping, one entry per rule, for the documentation. */
export function relationshipMappings() {
  const text = (path) => path.reduce((s, p) => (p === '*' ? `${s}[*]` : s ? `${s}.${p}` : String(p)), '');
  const explicit = [
    ...REFERENCE_RULES.map((r) => ({ type: r.type, field: text(r.path), kind: r.kind, basis: 'explicit', confidence: 'high', docs: `${TEMPLATES}${r.type}` })),
    ...RELATION_RULES.map((r) => ({ type: r.type, field: text(r.path), kind: r.kind, basis: 'explicit', confidence: 'high', docs: r.docs, note: r.note ?? null })),
  ];
  const derived = CONFIG_RELATIONS.map((r) => ({ type: r.type, field: r.field, kind: r.kind, basis: r.basis, confidence: r.confidence, docs: r.docs, match: r.match }));
  return [...explicit, ...derived];
}

/**
 * What an inventory holds, type by type, and how each type is handled.
 * Subnets inside a virtual network record count as their own type, as in the graph.
 */
export function inventoryCoverage(inventory, rows = coverageMatrix()) {
  const byType = new Map(rows.map((r) => [r.type, r]));
  const counts = new Map();
  const bump = (type) => { const t = String(type ?? '').toLowerCase(); if (t) counts.set(t, (counts.get(t) ?? 0) + 1); };
  for (const r of Array.isArray(inventory?.resources) ? inventory.resources : []) {
    bump(r?.type);
    if (String(r?.type).toLowerCase() === 'microsoft.network/virtualnetworks') for (const s of Array.isArray(r?.properties?.subnets) ? r.properties.subnets : []) if (s) bump('microsoft.network/virtualnetworks/subnets');
  }
  const types = [...counts.entries()].map(([type, count]) => {
    const row = byType.get(type) ?? null;
    return { type, count, ...(detailTableOf(type) ? { childRecord: true } : {}), label: describeAzureType(type).label, area: row ? row.area : areaOf(type), handling: handlingOf(row), facts: row?.facts ?? 0, relationships: row?.relationships ?? [], limits: row?.limits ?? null };
  }).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const total = (handling) => types.filter((t) => t.handling === handling);
  // Resources and child records are counted apart, as everywhere (a type read with -ResourceDetail is a child record).
  // A child-record type is still a type: it has its own row here and in docs/azure-coverage.md.
  const sum = (xs) => { const childRecords = xs.filter((t) => t.childRecord).reduce((n, t) => n + t.count, 0); return { resources: xs.reduce((n, t) => n + t.count, 0) - childRecords, ...(childRecords ? { childRecords } : {}) }; };
  return {
    types,
    totals: {
      types: types.length, ...sum(types),
      specialised: { types: total('specialised').length, ...sum(total('specialised')) },
      recognised: { types: total('recognised').length, ...sum(total('recognised')) },
      generic: { types: total('generic').length, ...sum(total('generic')) },
    },
  };
}

// ----------------------------------------------------------------------------- the generated document

const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const code = (v) => `\`${String(v).replace(/`/g, '')}\``;
const docLink = (url) => `[${url.replace('https://learn.microsoft.com/en-us/', '')}](${url})`;

/** docs/azure-coverage.md, as text. Deterministic: the same code gives the same file. */
export function coverageDocument() {
  const rows = coverageMatrix();
  const s = coverageSummary(rows);
  const out = [];
  out.push('# Azure coverage');
  out.push('');
  out.push('<!-- Generated by scripts/build-coverage-doc.mjs from src/providers/azure/coverage.mjs. Do not edit by hand: run `node scripts/build-coverage-doc.mjs`. A test fails when this file is out of date. -->');
  out.push('');
  out.push('What SpartanAtlas does with each Azure resource type: the name and icon it shows, the key facts it picks out, and the links it makes to other resources. Every link comes from a documented property, and the page that documents it is listed.');
  out.push('');
  out.push('This is a description of what the code does, not a certification. A type that is not listed is not dropped: it is read, listed, linked to its parent and resource group, drawn with a generic icon and shown in every report with all its properties.');
  out.push('');
  out.push('The same matrix is printed by `spartanatlas coverage` (add `--json` for the data). `spartanatlas coverage <inventory.json>` says which of the types in an inventory have specialised handling and which have generic handling.');
  out.push('');
  out.push('## Summary');
  out.push('');
  out.push('| | Count |');
  out.push('| --- | ---: |');
  out.push(`| Resource types recognised (name, category) | ${s.types} |`);
  out.push(`| ...with an official Azure icon | ${s.withOfficialIcon} |`);
  out.push(`| ...with curated key facts | ${s.withFacts} |`);
  out.push(`| ...with relationship mappings | ${s.withRelationships} |`);
  out.push(`| ...with a test on a record of that type | ${s.withTests} |`);
  out.push(`| Specialised (facts or relationships, and tested) | ${s.specialised} |`);
  out.push(`| Recognised only | ${s.recognised} |`);
  out.push(`| Relationship rules read from a resource ID | ${s.explicitRules} |`);
  out.push(`| Relationship rules read from another setting | ${s.configurationRules} |`);
  out.push('');
  out.push('| Area | Types | With facts | With relationships | Tested | Specialised |');
  out.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const a of s.byArea) out.push(`| ${a.area} | ${a.types} | ${a.withFacts} | ${a.withRelationships} | ${a.withTests} | ${a.specialised} |`);
  out.push('');
  out.push('## How to read the columns');
  out.push('');
  out.push('- **Handling**: *specialised* means the type has curated facts or relationship mappings and a test exercises them on a record of that type. *recognised* means it has a name, a category and usually an icon, and nothing more is claimed.');
  out.push('- **Icon**: *official* is an icon from Microsoft\'s Azure icon set (see [icons.md](icons.md)); *generic* is the SpartanAtlas category icon.');
  out.push('- **Facts**: how many curated key facts the type has. Every other property is still shown in the details report.');
  out.push('- **Relationships**: the kinds of link read from this type\'s own record. Links that other types point at it are listed under those types.');
  out.push('');
  out.push('## Classes of link');
  out.push('');
  out.push('Every link in the graph carries a class (`basis`), a confidence and its evidence (the field it was read from). See [graph-format.md](graph-format.md).');
  out.push('');
  out.push('| Class | Meaning | Confidence |');
  out.push('| --- | --- | --- |');
  out.push('| explicit | A field holds the other resource\'s ID. | high |');
  out.push('| unresolved | A field holds a resource ID, and that resource is not in the inventory. The link is kept and marked. | medium |');
  out.push('| configuration-derived | A setting names the other resource by something Azure assigns (a host name, a principal ID, a workspace ID) or by a documented setting, and exactly one resource has that value. | high or medium |');
  out.push('| inferred | Worked out from indirect evidence: a shared private IP address, a role assignment, a resource ID\'s parent. Always shown with the reason. | high for a parent read from the ID, otherwise medium or low |');
  out.push('| runtime-observed | Calls recorded in telemetry in a stated period, when the inventory has the optional runtime part. The target name is matched to a resource by exact host name only; otherwise it is an external endpoint. | high |');
  out.push('');
  out.push('## What is not covered');
  out.push('');
  for (const l of GENERAL_LIMITS) out.push(`- ${l}`);
  out.push('');
  for (const area of COVERAGE_AREAS) {
    const inArea = rows.filter((r) => r.area === area);
    if (!inArea.length) continue;
    out.push(`## ${area}`);
    out.push('');
    out.push('| Type | Shown as | Handling | Icon | Facts | Relationships | Tested |');
    out.push('| --- | --- | --- | --- | ---: | --- | --- |');
    for (const r of inArea) out.push(`| ${code(r.type)} | ${cell(r.label)} | ${r.handling} | ${r.icon} | ${r.facts} | ${r.relationships.length ? cell(r.relationships.join(', ')) : 'none'} | ${r.tests ? 'yes' : 'no'} |`);
    out.push('');
    const limited = inArea.filter((r) => r.limits);
    if (limited.length) {
      out.push(`### Limits: ${area}`);
      out.push('');
      for (const r of limited) out.push(`- ${code(r.type)}: ${r.limits}`);
      out.push('');
    }
  }
  out.push('## Relationship mappings');
  out.push('');
  out.push('One row per rule. "Field" is the property the link is read from, on a record of the type in the first column.');
  out.push('');
  out.push('| Type | Field | Link | Class | Confidence | Documented at |');
  out.push('| --- | --- | --- | --- | --- | --- |');
  for (const m of relationshipMappings()) out.push(`| ${code(m.type === '*' ? 'any type' : m.type)} | ${code(m.field)}${m.match ? `<br>matched on: ${cell(m.match)}` : ''} | ${m.kind} | ${m.basis} | ${m.confidence} | ${docLink(m.docs)} |`);
  out.push('');
  out.push('## Where host names and addresses are read from');
  out.push('');
  out.push('A configuration-derived link to a host name is made only when the name is one of these Azure-assigned values, on exactly one resource.');
  out.push('');
  out.push('| Type | Fields | Documented at |');
  out.push('| --- | --- | --- |');
  for (const h of HOST_SOURCES) out.push(`| ${code(h.type)} | ${h.paths.map((p) => code(p.reduce((t, k) => (k === '*' ? `${t}[*]` : t ? `${t}.${k}` : k), ''))).join(', ')} | ${docLink(h.docs)} |`);
  out.push('');
  return out.join('\n');
}
