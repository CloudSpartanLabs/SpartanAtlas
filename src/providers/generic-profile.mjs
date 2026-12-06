// The generic profile: neutral words for a graph whose provider has no profile of
// its own. It has the same keys as every provider profile (see the contract in
// docs/development.md, "Adding a provider") and names no provider, service or
// product. It is also the starting point when a new provider is added.

const lower = (v) => String(v ?? '').toLowerCase();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- inventory readers
// A generic inventory names its scope with neutral fields:
//   scope.accounts [{ id, name, status? }], scope.container, scope.group, scope.tags

function scopeAccounts(scope = {}) {
  return Array.isArray(scope.accounts) ? scope.accounts.map((a) => (isObject(a) ? { id: a.id, name: a.name } : { id: a })) : [];
}

function scopeText(inventory) {
  const s = inventory?.scope ?? {};
  const accounts = scopeAccounts(s);
  const parts = [];
  if (s.container) parts.push(`organizational container ${String(s.container).split('/').pop()}`);
  if (accounts.length === 1) parts.push(accounts[0].name ?? accounts[0].id);
  else if (accounts.length > 1) parts.push(`${accounts.length} accounts`);
  if (s.group) parts.push(`group ${s.group}`);
  if (isObject(s.tags) && Object.keys(s.tags).length) parts.push(`tags ${Object.entries(s.tags).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(', ')}`);
  return parts.join(', ') || 'not recorded';
}

function scopeKey(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const tags = isObject(scope.tags) ? Object.entries(scope.tags).map(([k, v]) => `${lower(k)}=${lower(v)}`).sort() : [];
  return { accounts: scopeAccounts(scope).map((a) => lower(a.id)).filter(Boolean).sort(), container: lower(scope.container) || null, group: lower(scope.group) || null, tags };
}

function scopeParts(scope = {}) {
  const accounts = scopeAccounts(scope);
  return { container: scope.container ?? null, accounts, accountId: accounts.length === 1 ? accounts[0].id ?? null : null, accountName: accounts.length === 1 ? accounts[0].name ?? null : null, group: scope.group ?? null, tags: isObject(scope.tags) ? scope.tags : {} };
}

const READ = ['ok', 'empty'];
function unreadAccounts(sections = {}, scope = {}) {
  const failed = (x) => isObject(x) && ((typeof x.status === 'string' && !READ.includes(lower(x.status))) || x.read === false);
  const out = new Set();
  for (const a of Array.isArray(sections.resources?.failedAccounts) ? sections.resources.failedAccounts : []) out.add(lower(isObject(a) ? a.id : a));
  for (const a of Array.isArray(scope.accounts) ? scope.accounts : []) if (failed(a)) out.add(lower(a.id));
  out.delete('');
  return [...out].sort();
}

function recordsByNode(graph, inventory) {
  const byId = new Map((Array.isArray(inventory?.resources) ? inventory.resources : []).map((r) => [lower(r.id), r]));
  const out = new Map();
  for (const n of graph.nodes) { const rec = byId.get(lower(n.nativeId)); if (rec) out.set(n.id, rec); }
  return out;
}

/** Nothing is known about the shape of an unknown provider's IDs beyond the last segment. */
function parseNativeId(id) {
  const parts = String(id ?? '').split('/').filter(Boolean);
  return { account: undefined, group: undefined, name: parts[parts.length - 1] };
}

/** There is no adapter for a provider without a profile: its inventory cannot be turned into a graph here. */
function normalize() {
  const err = new Error('This inventory names a provider that SpartanAtlas has no adapter for, so it cannot be read. A graph file written for that provider can still be used.');
  err.code = 'SPARTANATLAS_NO_ADAPTER';
  throw err;
}

// ---------------------------------------------------------------- the profile

export const GENERIC_PROFILE = {
  name: 'generic',
  displayName: 'Provider',

  terms: {
    provider: 'the provider',
    account: 'account', accounts: 'accounts', Account: 'Account', Accounts: 'Accounts', anAccount: 'an account',
    group: 'group', groups: 'groups', Group: 'Group', Groups: 'Groups', aGroup: 'a group',
    container: 'organizational container', containers: 'organizational containers', Container: 'Organizational container', Containers: 'Organizational containers', aContainer: 'an organizational container',
    root: 'Root',
    titlePrefix: 'Inventory',
    hierarchy: 'Organizational containers, accounts and groups',
    hierarchyLower: 'organizational containers, accounts and groups',
    accountOrContainer: 'account or organizational container',
    aContainerOrAccount: 'an organizational container or account',
    providerServices: 'provider services',
    aProviderService: 'a provider service',
    reportedBy: 'Reported by the provider',
    directory: 'the identity directory',
    source: 'the provider inventory',
    sourceExport: 'Provider inventory export',
    aResource: 'a resource',
    sourceQueries: 'Provider inventory, read-only queries',
    method: 'Read-only provider inventory export',
    nativeType: 'Provider type',
    resourceReport: 'Resource report',
    resources: 'resources',
    costMethod: 'Provider billing data',
    providerDefaults: 'provider defaults',
  },

  keys: {
    account: 'account', accounts: 'accounts', accountId: 'accountId', group: 'group', groups: 'groups',
    container: 'container',
    containerCount: 'organizationalContainers', containerPath: 'containerPath', crossesAccount: 'crossesAccount', crossesGroup: 'crossesGroup',
    fromGroup: 'fromGroup', toGroup: 'toGroup',
  },

  containerKinds: {
    'management-group': { label: 'Organizational container', lower: 'organizational container' },
    account: { label: 'Account', lower: 'account' },
    group: { label: 'Group', lower: 'group' },
    resource: { label: 'Resource', lower: 'resource' },
    root: { label: 'Root', lower: 'root' },
    other: { label: 'Other', lower: 'other' },
  },

  // An unknown provider's finding sources are shown by the name the graph gives them.
  findingSources: {},

  sections: [
    { key: 'resources', role: 'resources', label: 'Resources', missing: 'Resources were not read, so there is nothing to map.', option: null },
    { key: 'containers', role: 'containers', label: 'Organizational containers, accounts and groups', missing: 'The hierarchy is not shown, accounts are listed by ID rather than name, and empty groups cannot be found.', option: null },
    { key: 'findings', role: 'reported', label: 'Findings reported by provider services', service: 'Provider service findings', missing: 'No findings reported by provider services are included.', option: null },
    { key: 'permissions', role: 'permissions', label: 'Role assignments', missing: 'Who has access is not shown, and no permission checks were run.', option: null },
    { key: 'cost', role: 'cost', optional: true, label: 'Cost for the period', missing: 'No cost is shown. That does not mean nothing was spent.', option: null },
    { key: 'costHistory', role: 'cost-history', optional: true, label: 'Cost of earlier months', missing: 'Earlier months are missing or incomplete. A month that is not shown was not read; that does not mean nothing was spent.', option: null },
    { key: 'principals', role: 'principals', optional: true, label: 'Principal names', missing: 'Users, groups and applications are shown by their directory object ID, not by name.', option: null },
  ],

  summaries: {},

  permissions: {
    privilegedRoles: ['owner', 'admin', 'administrator'],
    broadScopeKinds: ['root', 'management-group', 'account'],
    scopeOrder: ['root', 'management-group', 'account', 'group', 'resource', 'other'],
    broadGrant: 'grant an owner or administrator role at account or organizational container scope.',
    costReaderRole: null,
  },

  text: {
    reportedServices: 'a provider service',
    reportedServicesShort: 'a provider service',
    reportedServicesAll: 'Provider services',
    reportedHeading: 'Provider services',
    reportedExample: 'a security service',
    reportedNothing: 'No findings reported by provider services were recorded.',
    reportedNothingPartial: 'The parts that were read returned no findings.',
    readOnlyNote: 'Read-only: SpartanAtlas reads the inventory and changes nothing. A provider leaves out what the account cannot read, so a resource the account has no access to does not appear here.',
    visibleOnlyNote: 'An inventory holds only what the collecting account can read, so this is evidence of what was visible to that account at the time, not proof that nothing else exists.',
    noPermissionsReturned: 'The provider returned no role assignments to this account for this scope.',
    noPermissionsReturnedAudit: 'The provider returned no role assignments for this scope. It returns only what the collecting account can read.',
    nothingChanged: 'Read-only: nothing here was changed in the environment it describes.',
    shownAsReturned: 'Everything else is shown as the inventory recorded it.',
    directoryNamesRead: 'Users, groups and applications are shown by the display name that discovery read from the identity directory, with the directory object ID beneath. A principal without a name is shown by its ID alone.',
    directoryNamesNotRead: 'Users, groups and applications are shown by their directory object ID: this inventory does not hold their names.',
    emptyScopeHint: 'If you expected resources, confirm the scope and that your account may read it. An inventory leaves out what the account cannot read.',
    secretsInInventory: 'any secret values the provider returned in them',
  },

  // Link kinds are shown by the name the graph gives them.
  relationshipText: {},

  inventory: { scopeText, scopeKey, scopeParts, scopeAccounts, unreadAccounts, recordsByNode, parseNativeId, normalize,
    check: () => [],
    parentNetworkName: () => '',
    topLevelFields: ['id', 'name', 'type', 'location', 'region', 'account', 'group', 'kind', 'tags'] },

  // No type-specific facts are known; the common ones read fields most inventories have.
  facts: {
    byType: {},
    common: [
      ['Kind', (r) => r.kind],
      ['State', (r, p) => p?.state ?? p?.status],
    ],
    headline: {},
    headlineStrip: null,
    headlineUnits: {},
  },

  // Roles come from the nodes themselves (node.role); no type is known by name.
  network: { detail: () => null, roles: {}, topologyBesideHeading: 'Gateways and connections', reservedSubnets: null },

  // No icon set is known: resources are drawn as labelled boxes.
  icons: { packagePath: [], option: null, iconOf: () => null },

  drawio: { library: null, shapesOption: null, shapes: {} },

  governance: {
    detailOption: null,
    categoryAliases: {},
    categoryLabels: { cost: 'Cost', security: 'Security', reliability: 'Reliability', performance: 'Performance', 'operational-excellence': 'Operational excellence' },
    recommendationService: 'the provider', recommendationSection: 'findings', complianceSection: 'findings',
    recommendationsHeading: 'Recommendations by category',
    policyService: 'Policy',
    Initiative: 'Policy set', initiative: 'policy set', initiatives: 'policy sets',
    enforced: 'Enforced', notEnforced: 'Not enforced',
    postureService: 'Security posture',
    postureName: 'Security score',
    postureNote: 'The numbers are the ones the provider returned, not rounded and not recalculated. An account without a row had no score returned for it, which is not a score of zero.',
    plansName: 'Security plans',
    planOn: 'On', planOff: 'Off',
    plansNote: 'Each row is an existing plan as it is set now. It is not a recommendation to turn a plan on or off.',
    rolesName: 'Role definitions',
    locksName: 'Locks',
    lockLevels: { delete: 'Cannot delete', 'change-and-delete': 'Read-only' },
    locksNote: 'A lock on an account or group applies to everything inside it. A resource without a lock is not a finding by itself.',
    accessNotRead: 'Deny rules, conditions on a role assignment, group membership and time-limited activation are not read.',
  },

  cost: {
    unavailableHint: 'Some kinds of account do not expose cost through the billing interface that discovery reads.',
    recommendationSection: 'findings',
    recommendationsHeading: 'Cost recommendations from provider services',
    recommendationsNote: 'Reported by a provider service as a cost recommendation. The last column is what the resource cost in the period, not what the recommendation would save: the inventory does not carry a savings estimate. Acting on a recommendation is a potential saving, not a confirmed one.',
    recommendationsNone: 'Findings from provider services were read and hold no cost recommendation for the resources in scope.',
    recommendationsUnread: 'Findings from provider services could not be read.',
    recommendationsNotRequested: 'Findings from provider services were not requested for this inventory.',
  },

  // No adapter, so no catalogue of what is done with each resource type.
  coverage: { title: 'Coverage', doc: null, matrix: () => [], summary: () => null, inventoryCoverage: () => null, limits: () => [] },

  cli: {
    aliases: {},
    accountOption: '--account', groupOption: '--group',
    sampleInventory: 'inventory.json', sampleResource: '<resource>',
    discoveryOptions: { governance: null, cost: null, principalNames: null },
    // No discovery script is known: a schedule runs on inventories that something else writes.
    discovery: {
      script: null,
      doc: 'the documentation of your discovery tool',
      exampleOptions: '',
      credentialAdvice: "give discovery its credential through your scheduler's own secret store",
      scheduleNote: '# Each run reads the provider (read-only discovery), then writes the configured outputs from the\n# new inventory.\n# No credential belongs in this entry or in spartanatlas.config.json.',
      readerHint: 'confirm the scope and that the account may read it',
    },
    help: [],
  },
};
