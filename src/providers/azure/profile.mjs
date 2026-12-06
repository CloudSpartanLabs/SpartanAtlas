// The Azure provider profile: every Azure word, key and type name that the shared
// code needs. Shared modules never spell these themselves; they ask the profile.
// The contract (which keys a profile has, and what each is for) is documented in
// docs/development.md, "Adding a provider". Keep this file data plus tiny pure
// functions: no file access, no rendering.
//
// The wording here is what the reports, exports and command line have always shown
// for Azure. Changing a string changes product output, and the tests pin it.

import { RELATIONSHIP_TEXT, normalizeAzureInventory, checkInventory } from './normalize.mjs';
import { AZURE_ICON_PACKAGE, AZURE_TYPES } from './types.mjs';
import { azureNetworkDetail } from './network.mjs';
import { coverageMatrix, coverageSummary, inventoryCoverage, GENERAL_LIMITS } from './coverage.mjs';
import { AZURE_FACTS, AZURE_COMMON_FACTS, AZURE_HEADLINE_FACTS, AZURE_HEADLINE_STRIP, AZURE_HEADLINE_UNITS } from './facts.mjs';

const lower = (v) => String(v ?? '').toLowerCase();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const VNET = 'microsoft.network/virtualnetworks';
const SUBNET = 'microsoft.network/virtualnetworks/subnets';
const PUBLIC_IP = 'microsoft.network/publicipaddresses';

// ---------------------------------------------------------------- inventory readers
// The inventory (spartanatlas.azure-inventory/v1, docs/inventory-format.md) is the
// provider's own format. Only these functions know its field names.

/** The subscriptions an inventory's scope names, as [{ id, name }]. */
function scopeAccounts(scope = {}) {
  if (Array.isArray(scope.subscriptions) && scope.subscriptions.length) return scope.subscriptions.map((s) => ({ id: s.id, name: s.name }));
  return scope.subscriptionId ? [{ id: scope.subscriptionId, name: scope.subscriptionName }] : [];
}

/** The scope of an inventory in one line. */
function scopeText(inventory) {
  const s = inventory?.scope ?? {};
  const subs = s.subscriptions?.length ? s.subscriptions : (s.subscriptionId ? [{ id: s.subscriptionId, name: s.subscriptionName }] : []);
  const parts = [];
  if (s.managementGroup) parts.push(`management group ${String(s.managementGroup).split('/').pop()}`);
  if (subs.length === 1) parts.push(subs[0].name ?? subs[0].id);
  else if (subs.length > 1) parts.push(`${subs.length} subscriptions`);
  if (s.resourceGroup) parts.push(`resource group ${s.resourceGroup}`);
  if (s.tags && Object.keys(s.tags).length) parts.push(`tags ${Object.entries(s.tags).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(', ')}`);
  // Narrowed with -ResourceType / -Location: said here so no report reads as the whole scope.
  const listed = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
  if (listed(s.resourceTypes).length) parts.push(`only ${listed(s.resourceTypes).length === 1 ? 'type' : 'types'} ${listed(s.resourceTypes).join(', ')}`);
  if (listed(s.locations).length) parts.push(`only ${listed(s.locations).length === 1 ? 'region' : 'regions'} ${listed(s.locations).join(', ')}`);
  return parts.join(', ') || 'not recorded';
}

/** A scope reduced to what two inventories must share to be comparable. Null when there is no scope. */
function scopeKey(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const subs = new Set((scope.subscriptions ?? []).map((s) => lower(s?.id)).filter(Boolean));
  if (scope.subscriptionId) subs.add(lower(scope.subscriptionId));
  const tags = isObject(scope.tags) ? Object.entries(scope.tags).map(([k, v]) => `${lower(k)}=${lower(v)}`).sort() : [];
  return { accounts: [...subs].sort(), container: lower(scope.managementGroup) || null, group: lower(scope.resourceGroup) || null, tags };
}

/** What a scope was narrowed to: { container, accounts, accountId, accountName, group, tags }, with the values as the inventory wrote them. */
function scopeParts(scope = {}) {
  return {
    container: scope.managementGroup ?? null,
    accounts: scopeAccounts(scope),
    accountId: scope.subscriptionId ?? null,
    accountName: scope.subscriptionName ?? null,
    group: scope.resourceGroup ?? null,
    tags: isObject(scope.tags) ? scope.tags : {},
  };
}

const READ = ['ok', 'empty'];
const failedStatus = (x) => isObject(x) && ((typeof x.status === 'string' && !READ.includes(lower(x.status))) || x.read === false);
const accountIdOf = (x) => lower(typeof x === 'string' ? x : (x?.subscriptionId ?? x?.id ?? x?.account ?? ''));

/**
 * Lower-case IDs of the subscriptions an inventory says it could not read in full.
 * Read from any of these, all optional:
 *   sections.resources.failedSubscriptions   ["<id>", ...] or [{ id | subscriptionId, ... }]
 *   sections.resources.subscriptions         { "<id>": { status } } or [{ id | subscriptionId, status }]
 *   scope.subscriptions[]                    entries with a `status` other than ok/empty, or `read: false`
 */
function unreadAccounts(sections = {}, scope = {}) {
  const res = isObject(sections.resources) ? sections.resources : {};
  const accounts = new Set();
  const add = (x) => { const id = accountIdOf(x); if (id) accounts.add(id); };
  if (Array.isArray(res.failedSubscriptions)) res.failedSubscriptions.forEach(add);
  if (Array.isArray(res.subscriptions)) res.subscriptions.filter(failedStatus).forEach(add);
  else if (isObject(res.subscriptions)) for (const [id, v] of Object.entries(res.subscriptions)) if (failedStatus(v)) add(id);
  if (Array.isArray(scope.subscriptions)) scope.subscriptions.filter(failedStatus).forEach(add);
  return [...accounts].sort();
}

/** Map graph node id -> raw inventory record (subnets come from their virtual network). */
// The records of an inventory by ID, kept per inventory: the details of a large inventory are written as one page per group, and each page asks.
const RECORDS_BY_ID = new WeakMap();
function recordsById(resources) {
  let byArm = RECORDS_BY_ID.get(resources);
  if (!byArm) { byArm = new Map(resources.map((r) => [String(r.id).toLowerCase(), r])); RECORDS_BY_ID.set(resources, byArm); }
  return byArm;
}
function recordsByNode(graph, inventory) {
  const byArm = recordsById(inventory?.resources ?? []);
  const out = new Map();
  for (const n of graph.nodes) {
    const arm = String(n.nativeId).toLowerCase();
    let rec = byArm.get(arm);
    if (!rec && n.type === SUBNET) {
      const vnet = byArm.get(arm.replace(/\/subnets\/[^/]+$/, ''));
      const s = vnet?.properties?.subnets?.find((x) => String(x.id).toLowerCase() === arm);
      if (s) rec = { id: s.id, name: s.name, type: n.type, location: vnet.location, resourceGroup: vnet.resourceGroup, subscriptionId: vnet.subscriptionId, properties: s.properties ?? {} };
    }
    if (rec) out.set(n.id, rec);
  }
  return out;
}

/** Subscription and resource group named by an Azure resource ID, when it has them. */
function parseNativeId(id) {
  const parts = String(id ?? '').split('/').filter(Boolean);
  const at = (key) => { const i = parts.findIndex((p) => p.toLowerCase() === key); return i >= 0 ? parts[i + 1] : undefined; };
  return { account: at('subscriptions'), group: at('resourcegroups'), name: parts[parts.length - 1] };
}

// ---------------------------------------------------------------- the profile

export const AZURE_PROFILE = {
  name: 'azure',
  displayName: 'Azure',

  /** Nouns. `anAccount` and friends carry the article, which differs between providers. */
  terms: {
    provider: 'Azure',
    account: 'subscription', accounts: 'subscriptions', Account: 'Subscription', Accounts: 'Subscriptions', anAccount: 'a subscription',
    group: 'resource group', groups: 'resource groups', Group: 'Resource group', Groups: 'Resource groups', aGroup: 'a resource group',
    container: 'management group', containers: 'management groups', Container: 'Management group', Containers: 'Management groups', aContainer: 'a management group',
    root: 'Tenant root',
    titlePrefix: 'Azure',
    hierarchy: 'Management groups, subscriptions and resource groups',
    hierarchyLower: 'management groups, subscriptions and resource groups',
    accountOrContainer: 'subscription or management group',
    aContainerOrAccount: 'a management group or subscription',
    providerServices: 'Azure services',
    aProviderService: 'an Azure service',
    reportedBy: 'Reported by Azure',
    directory: 'Microsoft Entra ID',
    source: 'Azure Resource Graph',
    sourceExport: 'Azure Resource Graph export',
    aResource: 'an Azure resource',
    sourceQueries: 'Azure Resource Graph, read-only queries',
    method: 'Read-only Azure Resource Graph export',
    nativeType: 'Azure type',
    resourceReport: 'Azure resource report',
    resources: 'Azure resources',
    costMethod: 'Azure Cost Management, pre-tax',
    providerDefaults: 'Azure defaults',
  },

  /** Keys of rows and data attributes in exports. They are part of the export format. */
  keys: {
    account: 'subscription', accounts: 'subscriptions', accountId: 'subscriptionId', group: 'resourceGroup', groups: 'resourceGroups',
    container: 'managementGroup',
    containerCount: 'managementGroups', containerPath: 'managementGroupPath', crossesAccount: 'crossesSubscription', crossesGroup: 'crossesResourceGroup',
    fromGroup: 'fromResourceGroup', toGroup: 'toResourceGroup',
  },

  /** What the graph's container and scope kinds are called. */
  containerKinds: {
    'management-group': { label: 'Management group', lower: 'management group' },
    account: { label: 'Subscription', lower: 'subscription' },
    group: { label: 'Resource group', lower: 'resource group' },
    resource: { label: 'Resource', lower: 'resource' },
    root: { label: 'Tenant root', lower: 'tenant root' },
    other: { label: 'Other', lower: 'other' },
  },

  /** Who reported a finding. `short` is used where space is tight (exports, diagrams). */
  findingSources: {
    'azure-advisor': { label: 'Azure Advisor', short: 'Azure Advisor', section: 'advisor' },
    'azure-policy': { label: 'Azure Policy', short: 'Azure Policy', section: 'policy' },
    'defender-for-cloud': { label: 'Microsoft Defender for Cloud', short: 'Defender for Cloud', section: 'security' },
  },

  /**
   * The parts of discovery, in the order reports list them. `key` is the name in
   * inventory.sections; `role` is what shared code asks for. `option` is the
   * discovery switch that turns the part on.
   */
  sections: [
    { key: 'resources', role: 'resources', label: 'Resources', missing: 'Resources were not read, so there is nothing to map.', option: null },
    { key: 'containers', role: 'containers', label: 'Management groups, subscriptions and resource groups', missing: 'The hierarchy is not shown, subscriptions are listed by ID rather than name, and empty resource groups cannot be found.', option: '-Governance' },
    { key: 'advisor', role: 'reported', label: 'Azure Advisor recommendations', service: 'Azure Advisor', missing: 'No Advisor recommendations are included.', option: '-Governance' },
    { key: 'policy', role: 'reported', label: 'Azure Policy compliance', service: 'Azure Policy compliance', missing: 'No policy compliance results are included.', option: '-Governance' },
    { key: 'security', role: 'reported', label: 'Defender for Cloud assessments', service: 'Defender for Cloud', missing: 'No Defender for Cloud assessments are included.', option: '-Governance' },
    { key: 'roleAssignments', role: 'permissions', label: 'Role assignments', missing: 'Who has access is not shown, and no permission checks were run.', option: '-Governance' },
    { key: 'cost', role: 'cost', optional: true, label: 'Cost for the period', missing: 'No cost is shown. That does not mean nothing was spent.', option: '-Cost' },
    { key: 'costHistory', role: 'cost-history', optional: true, label: 'Cost of earlier months', missing: 'Earlier months are missing or incomplete. A month that is not shown was not read; that does not mean nothing was spent.', option: '-Cost' },
    { key: 'principals', role: 'principals', optional: true, label: 'Principal names', missing: 'Users, groups and applications are shown by their directory object ID, not by name.', option: '-PrincipalNames' },
    { key: 'policyAssignments', role: 'governance-detail', part: 'policy-assignments', optional: true, label: 'Policy assignments', missing: 'Which policies and initiatives are assigned, and where, is not shown.', option: '-GovernanceDetail' },
    { key: 'policyDefinitions', role: 'governance-detail', part: 'policy-definitions', optional: true, label: 'Policy definitions and initiatives', missing: 'Assigned policies and initiatives are shown by ID, without their name, effect or size.', option: '-GovernanceDetail' },
    { key: 'policyExemptions', role: 'governance-detail', part: 'policy-exemptions', optional: true, label: 'Policy exemptions', missing: 'Policy exemptions are not shown. That does not mean there are none.', option: '-GovernanceDetail' },
    { key: 'secureScores', role: 'governance-detail', part: 'posture', optional: true, label: 'Defender for Cloud secure score', missing: 'No secure score is shown. That is not a score of zero.', option: '-GovernanceDetail' },
    { key: 'defenderPlans', role: 'governance-detail', part: 'plans', optional: true, label: 'Defender for Cloud plans', missing: 'Which Defender for Cloud plans are on is not shown.', option: '-GovernanceDetail' },
    { key: 'roleDefinitions', role: 'governance-detail', part: 'roles', optional: true, label: 'Role definitions', missing: 'What each assigned role allows, and whether it is a custom role, is not shown.', option: '-GovernanceDetail' },
    { key: 'locks', role: 'governance-detail', part: 'locks', optional: true, label: 'Management locks', missing: 'Management locks are not shown. That does not mean nothing is locked.', option: '-GovernanceDetail' },
    { key: 'resourceDetail', role: 'resource-detail', optional: true, label: 'Child and instance records', missing: 'Record sets, scale set instances, session hosts, protected items and other child records are not shown. That does not mean there are none.', option: '-ResourceDetail' },
    { key: 'runtime', role: 'runtime', optional: true, label: 'Calls recorded by Application Insights', missing: 'Runtime-observed links are not shown. That does not mean no calls happen.', option: '-RuntimeDependencies' },
  ],

  /** Counted summaries that discovery writes beside the findings (graph.discovery.summaries). */
  summaries: {
    policy: { title: 'Policy states in scope', label: 'Policy states', bars: [['Compliant', 'compliant', 'good'], ['Not compliant', 'nonCompliant', 'high'], ['Exempt', 'exempt', 'info'], ['Other', 'other', 'info']] },
    security: { title: 'Defender for Cloud assessments', label: 'Assessments', bars: [['Healthy', 'healthy', 'good'], ['Unhealthy', 'unhealthy', 'high'], ['Not applicable', 'notApplicable', 'info']] },
  },

  /** Access: the roles and scopes that matter most. Role names are lower case. */
  permissions: {
    privilegedRoles: ['owner', 'contributor', 'user access administrator', 'role based access control administrator'],
    broadScopeKinds: ['root', 'management-group', 'account'],
    scopeOrder: ['root', 'management-group', 'account', 'group', 'resource', 'other'],
    broadGrant: 'grant Owner, Contributor or access administration at subscription or management group scope.',
    costReaderRole: 'Cost Management Reader',
  },

  /** Whole sentences and headings that name Azure services. */
  text: {
    reportedServices: 'Azure Advisor, Azure Policy or Microsoft Defender for Cloud',
    reportedServicesShort: 'Azure Advisor, Policy or Defender for Cloud',
    reportedServicesAll: 'Azure Advisor, Policy and Defender for Cloud',
    reportedHeading: 'Advisor, Policy and Defender for Cloud',
    reportedExample: 'Defender for Cloud',
    reportedNothing: 'No recommendations, non-compliant policy states or unhealthy assessments were recorded.',
    reportedNothingPartial: 'The parts that were read returned no recommendations, non-compliant policy states or unhealthy assessments.',
    readOnlyNote: 'Read-only: SpartanAtlas reads through Azure Resource Graph and changes nothing. Azure leaves out what the account cannot read, so a resource the account has no access to does not appear here.',
    visibleOnlyNote: 'Azure Resource Graph returns only what the collecting account can read, so this is evidence of what was visible to that account at the time, not proof that nothing else exists.',
    noPermissionsReturned: 'Azure returned no role assignments to this account for this scope.',
    noPermissionsReturnedAudit: 'Azure returned no role assignments for this scope. It returns only what the collecting account can read.',
    nothingChanged: 'Read-only: nothing here was changed in Azure.',
    shownAsReturned: 'Everything else is shown as Azure Resource Graph returned it.',
    directoryNamesRead: 'Users, groups and applications are shown by the display name that discovery read from Microsoft Entra ID, with the directory object ID beneath. A principal without a name is shown by its ID alone.',
    directoryNamesNotRead: 'Users, groups and applications are shown by their directory object ID: their names live in Microsoft Entra ID, which this inventory does not read because discovery ran without <code>-PrincipalNames</code>.',
    emptyScopeHint: 'If you expected resources, confirm the scope and that your account has Reader on it. Azure Resource Graph leaves out what you cannot read.',
    secretsInInventory: 'any secret values Azure returned in them',
  },

  /** How a link kind reads in a sentence: "<from> <text> <to>". A kind without an entry is shown by its name. */
  // Read when asked for, not when this module loads: normalize.mjs and this file reach each other through the registry.
  get relationshipText() { return RELATIONSHIP_TEXT; },

  /** Readers of the provider's own inventory format. */
  inventory: { scopeText, scopeKey, scopeParts, scopeAccounts, unreadAccounts, recordsByNode, parseNativeId,
    // The adapter: inventory text -> validated graph. Looked up when called, because the adapter imports shared code that imports the registry.
    normalize: (text, options) => normalizeAzureInventory(text, options),
    // What is wrong with a parsed inventory, as a list of plain lines: the check the adapter makes before it reads anything.
    check: (inventory) => checkInventory(inventory),
    // The network a subnet belongs to, read from the subnet's ID: '' when the ID does not say.
    parentNetworkName: (id) => { const parts = String(id ?? '').split('/'); const i = parts.findIndex((p) => lower(p) === 'virtualnetworks'); return i >= 0 ? parts[i + 1] : ''; },
    topLevelFields: ['id', 'name', 'type', 'location', 'resourceGroup', 'subscriptionId', 'kind', 'sku', 'zones', 'tags', 'identity', 'managedBy', 'plan'] },

  /** Key facts per resource type (./facts.mjs, which joins the first set and the wider coverage set). */
  facts: { byType: AZURE_FACTS, common: AZURE_COMMON_FACTS, headline: AZURE_HEADLINE_FACTS, headlineStrip: AZURE_HEADLINE_STRIP, headlineUnits: AZURE_HEADLINE_UNITS },

  /**
   * The network model: which part each resource type plays. Shared code asks for
   * a role ("is this a network, a subnet, a public address") and never names a
   * type. A node that carries its own `role` wins over this map.
   *   network, subnet, public-address
   *   gateway              an appliance that sits in a subnet (drawn inside it on the topology page)
   *   connectivity         listed beside the networks, and a row of the network table
   *   connectivity-detail  listed beside the networks only
   */
  network: {
    /** Rules, routes, peerings, private endpoints, DNS and hybrid links read from the records (./network.mjs). */
    detail: (graph, inventory) => azureNetworkDetail(graph, inventory),
    roles: {
      [VNET]: 'network',
      [SUBNET]: 'subnet',
      [PUBLIC_IP]: 'public-address',
      'microsoft.network/virtualnetworkgateways': 'gateway',
      'microsoft.network/azurefirewalls': 'gateway',
      'microsoft.network/bastionhosts': 'gateway',
      'microsoft.network/applicationgateways': 'gateway',
      'microsoft.network/connections': 'connectivity',
      'microsoft.network/localnetworkgateways': 'connectivity',
      'microsoft.network/natgateways': 'connectivity',
      'microsoft.network/expressroutecircuits': 'connectivity-detail',
      'microsoft.network/privatednszones': 'connectivity-detail',
      'microsoft.network/privatednszones/virtualnetworklinks': 'connectivity-detail',
    },
    topologyBesideHeading: 'Gateways, connections and private DNS',
    reservedSubnets: /^(GatewaySubnet|AzureFirewallSubnet|AzureFirewallManagementSubnet|AzureBastionSubnet|RouteServerSubnet)$/i,
  },

  /**
   * draw.io: shapes from its bundled Azure library (img/lib/azure2). Only types whose
   * file name is certain are listed; everything else is a rounded rectangle.
   */
  /**
   * The provider's own icon set, when the user has downloaded it: where `npm run setup`
   * puts it (path segments under the repository), the option that names another copy,
   * and the file inside the package for a resource type.
   */
  icons: {
    packagePath: ['vendor', 'icons', 'azure', AZURE_ICON_PACKAGE.file],
    option: 'azure-icons',
    iconOf: (type) => AZURE_TYPES[type]?.icon ?? null,
  },

  drawio: {
    library: 'img/lib/azure2/',
    // The name this switch had before profiles existed; callers may still pass it.
    shapesOption: 'azureShapes',
    shapes: {
      'microsoft.compute/virtualmachines': 'compute/Virtual_Machine.svg',
      'microsoft.compute/disks': 'compute/Disks.svg',
      [VNET]: 'networking/Virtual_Networks.svg',
      [SUBNET]: 'networking/Subnet.svg',
      'microsoft.network/networkinterfaces': 'networking/Network_Interfaces.svg',
      'microsoft.network/networksecuritygroups': 'networking/Network_Security_Groups.svg',
      'microsoft.network/publicipaddresses': 'networking/Public_IP_Addresses.svg',
      'microsoft.network/loadbalancers': 'networking/Load_Balancers.svg',
      'microsoft.network/azurefirewalls': 'networking/Firewalls.svg',
      'microsoft.network/virtualnetworkgateways': 'networking/Virtual_Network_Gateways.svg',
      'microsoft.network/routetables': 'networking/Route_Tables.svg',
      'microsoft.network/privateendpoints': 'networking/Private_Endpoint.svg',
      'microsoft.network/privatednszones': 'networking/DNS_Zones.svg',
      'microsoft.storage/storageaccounts': 'storage/Storage_Accounts.svg',
      'microsoft.keyvault/vaults': 'security/Key_Vaults.svg',
      'microsoft.sql/servers': 'databases/SQL_Server.svg',
      'microsoft.sql/servers/databases': 'databases/SQL_Database.svg',
      'microsoft.managedidentity/userassignedidentities': 'identity/Managed_Identities.svg',
    },
  },

  /** Governance detail: what the provider calls each part, and the sentences that name its services. */
  governance: {
    detailOption: '-GovernanceDetail',
    categoryAliases: { highavailability: 'reliability' },
    categoryLabels: { cost: 'Cost', security: 'Security', reliability: 'Reliability', performance: 'Performance', 'operational-excellence': 'Operational excellence' },
    recommendationService: 'Azure Advisor', recommendationSection: 'advisor', complianceSection: 'policy',
    recommendationsHeading: 'Azure Advisor recommendations by category',
    policyService: 'Azure Policy',
    Initiative: 'Initiative', initiative: 'initiative', initiatives: 'initiatives',
    enforced: 'Enforced', notEnforced: 'Not enforced: evaluated, effect not applied',
    postureService: 'Microsoft Defender for Cloud',
    postureName: 'Secure score',
    postureNote: 'The numbers are the ones Defender for Cloud returned, not rounded and not recalculated. A subscription without a row had no score returned for it, which is not a score of zero.',
    plansName: 'Defender for Cloud plans',
    planOn: 'On (Standard tier)', planOff: 'Off (Free tier)',
    plansNote: 'Each row is an existing plan as it is set now. It is not a recommendation to turn a plan on or off. A plan on the Standard tier is paid.',
    rolesName: 'Role definitions',
    locksName: 'Management locks',
    lockLevels: { delete: 'Cannot delete', 'change-and-delete': 'Read-only' },
    locksNote: 'A lock on a subscription or resource group applies to everything inside it. A resource without a lock is not a finding by itself.',
    accessNotRead: 'Deny assignments, conditions on a role assignment, group membership in Microsoft Entra ID and Privileged Identity Management activation are not read.',
  },

  /** Command line: the provider's own option names, kept as aliases of the neutral ones. */
  /** Sentences of the cost report that name this provider's billing and recommendation services. */
  cost: {
    unavailableHint: 'Some kinds of subscription (for example some sponsored, free or partner-managed offers) do not expose cost through the billing interface that discovery reads.',
    recommendationSection: 'advisor',
    recommendationsHeading: 'Azure Advisor cost recommendations',
    recommendationsNote: "Reported by Azure Advisor in its Cost category. The last column is what the resource cost in the period, not what the recommendation would save: the inventory does not carry Advisor's own savings estimate. Acting on a recommendation is a potential saving, not a confirmed one.",
    recommendationsNone: 'Azure Advisor was read and reported no cost recommendation for the resources in scope.',
    recommendationsUnread: 'Azure Advisor could not be read.',
    recommendationsNotRequested: 'Azure Advisor was not requested for this inventory.',
  },

  /**
   * What the adapter does with each resource type, for the `coverage` command
   * (./coverage.mjs). Looked up when called: that module reads this profile.
   */
  coverage: {
    title: 'Azure coverage',
    doc: 'docs/azure-coverage.md',
    matrix: () => coverageMatrix(),
    summary: (rows) => coverageSummary(rows),
    inventoryCoverage: (inventory, rows) => inventoryCoverage(inventory, rows),
    limits: () => GENERAL_LIMITS,
  },

  cli: {
    aliases: { subscription: 'account', 'resource-group': 'group' },
    accountOption: '--subscription', groupOption: '--resource-group',
    // A bundled sample, and a resource in it, for the examples in the help of each command.
    sampleInventory: 'examples/azure-governance/inventory.json', sampleResource: 'kv-prod-atlas',
    discoveryOptions: { governance: '-Governance', cost: '-Cost', principalNames: '-PrincipalNames' },
    /** Discovery as a scheduled command, and the sentences a printed schedule says about it. */
    discovery: {
      script: 'discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1',
      doc: 'docs/azure-discovery.md',
      exampleOptions: '-AllSubscriptions -Governance',
      credentialAdvice: "sign in with npm run signin, or give a service principal its certificate or secret through your scheduler's own secret store (docs/azure-discovery.md)",
      scheduleNote: '# Each run reads Azure (read-only discovery), then writes the configured outputs from the\n# new inventory. Discovery uses the Az sign-in saved on this computer for the account the\n# schedule runs as. For unattended runs sign in as a service principal with a certificate\n# (docs/azure-discovery.md, "Service principal sign-in" and "Scheduled discovery"); on an\n# Azure resource with a managed identity, sign in with -ManagedIdentity and store nothing\n# (docs/azure-discovery.md, "Ways to sign in").\n# No credential belongs in this entry or in spartanatlas.config.json.',
      readerHint: 'confirm the scope and that the account has Reader on it',
    },
    // Shown in the command-line help under the neutral options and command descriptions.
    help: [
      'Azure:',
      '  --subscription <id-or-name> is --account, and --resource-group <name> is --group, under Azure\'s own names.',
      '  An account is a subscription, a group is a resource group. Reported findings are those of Azure Advisor,',
      '  Azure Policy and Microsoft Defender for Cloud, read when discovery runs with -Governance; cost is read',
      '  with -Cost and principal names with -PrincipalNames.',
    ],
  },
};
