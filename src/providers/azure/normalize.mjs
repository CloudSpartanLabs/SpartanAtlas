// Normalize an Azure inventory (format spartanatlas.azure-inventory/v1, as written by
// discovery/azure or by hand for fixtures) into the provider-neutral graph.
//
// Rules:
//   * Every link comes from a named source field, recorded as evidence with its line.
//   * A shared resource group only establishes group membership, never a link.
//   * References to resources that are not in the inventory become "unresolved" nodes.
//   * Links that no field states directly are marked derivation: "inferred" with a reason.

import { parseWithLines, pointerFrom, fieldPath } from '../../util/json-locate.mjs';
import { GRAPH_FORMAT, scopedId, edgeId, assertValidGraph } from '../../graph/graph.mjs';
import { describeAzureType } from './types.mjs';
import { azureChecks } from './checks.mjs';
import { azureGovernance, annotateAzureFindings } from './governance.mjs';
import { redact, redactText } from '../../report/facts.mjs';
import { extractAzureRelations, EXTRA_RELATIONSHIP_TEXT } from './relations.mjs';
import { detailTableOf } from './detail.mjs';

export const INVENTORY_FORMAT = 'spartanatlas.azure-inventory/v1';
const PROVIDER = 'azure';

/** Parse an ARM resource ID. Returns null if it is not one. */
export function parseArmId(id) {
  const parts = String(id).split('/').filter(Boolean);
  const lower = parts.map((p) => p.toLowerCase());
  if (lower[0] !== 'subscriptions' || parts.length < 2) return null;
  const subscriptionId = parts[1];
  let resourceGroup = null;
  let i = 2;
  if (lower[i] === 'resourcegroups') { resourceGroup = parts[i + 1]; i += 2; }
  // Extension resources nest a second /providers/ segment under a parent resource;
  // the resource itself is described by the last one.
  const lastProviders = lower.lastIndexOf('providers');
  if (lastProviders > i && lower[i] === 'providers') {
    const nested = parseArmId('/' + parts.slice(0, i).concat(parts.slice(lastProviders)).join('/'));
    if (nested) {
      const parentId = '/' + parts.slice(0, lastProviders).join('/');
      return { ...nested, parentId: lastProviders > i ? parentId : nested.parentId };
    }
    return null;
  }
  if (lower[i] !== 'providers' || parts.length < i + 4) {
    if (resourceGroup && parts.length === 4) {
      return { subscriptionId, resourceGroup, type: 'microsoft.resources/resourcegroups', name: resourceGroup, parentId: null };
    }
    return null;
  }
  const namespace = parts[i + 1];
  const rest = parts.slice(i + 2);
  if (rest.length % 2 !== 0) return null;
  const typeSegments = [];
  for (let k = 0; k < rest.length; k += 2) typeSegments.push(rest[k]);
  const name = rest[rest.length - 1];
  const parentId = rest.length > 2 ? '/' + parts.slice(0, parts.length - 2).join('/') : null;
  return {
    subscriptionId,
    resourceGroup,
    type: `${namespace}/${typeSegments.join('/')}`.toLowerCase(),
    name,
    parentId,
  };
}

export function azureNodeId(armId) {
  // ARM IDs are case-insensitive; lower-casing makes the scoped ID stable across sources.
  return scopedId(PROVIDER, String(armId).toLowerCase());
}

function at(obj, tokens) {
  let cur = obj;
  for (const t of tokens) { if (cur == null) return undefined; cur = cur[t]; }
  return cur;
}

/**
 * Reference rules: for a resource type, which fields point at other resources.
 * `path` uses '*' for "every array element". `kind` names the relationship and
 * `reverse` means the field lives on the target side (the link points back at the record).
 */
export const REFERENCE_RULES = [
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'networkProfile', 'networkInterfaces', '*', 'id'], kind: 'network-interface' },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'virtualMachine', 'id'], kind: 'network-interface', reverse: true },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'networkSecurityGroup', 'id'], kind: 'network-security-group' },
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['properties', 'networkSecurityGroup', 'id'], kind: 'network-security-group' },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'storageProfile', 'osDisk', 'managedDisk', 'id'], kind: 'disk' },
  { type: 'microsoft.compute/virtualmachines', path: ['properties', 'storageProfile', 'dataDisks', '*', 'managedDisk', 'id'], kind: 'disk' },
  // Hub-and-spoke networking. Peerings are recorded on both networks, so a pair
  // yields one link in each direction.
  { type: 'microsoft.network/virtualnetworks', path: ['properties', 'virtualNetworkPeerings', '*', 'properties', 'remoteVirtualNetwork', 'id'], kind: 'peering' },
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['properties', 'routeTable', 'id'], kind: 'route-table' },
  { type: 'microsoft.network/virtualnetworks', path: ['properties', 'ddosProtectionPlan', 'id'], kind: 'ddos-protection' },
  { type: 'microsoft.network/virtualnetworkgateways', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/virtualnetworkgateways', path: ['properties', 'ipConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/connections', path: ['properties', 'virtualNetworkGateway1', 'id'], kind: 'gateway' },
  { type: 'microsoft.network/connections', path: ['properties', 'localNetworkGateway2', 'id'], kind: 'local-gateway' },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'ipConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/azurefirewalls', path: ['properties', 'firewallPolicy', 'id'], kind: 'firewall-policy' },
  { type: 'microsoft.network/bastionhosts', path: ['properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/bastionhosts', path: ['properties', 'ipConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  // Load balancing. A back-end pool is a child of its load balancer or gateway, so
  // `toParent` links to the load balancer itself (the field still records the pool).
  { type: 'microsoft.network/loadbalancers', path: ['properties', 'frontendIPConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/loadbalancers', path: ['properties', 'frontendIPConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'loadBalancerBackendAddressPools', '*', 'id'], kind: 'backend-pool', toParent: true },
  { type: 'microsoft.network/applicationgateways', path: ['properties', 'gatewayIPConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/applicationgateways', path: ['properties', 'frontendIPConfigurations', '*', 'properties', 'publicIPAddress', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/applicationgateways', path: ['properties', 'firewallPolicy', 'id'], kind: 'firewall-policy' },
  // Private endpoints: the subnet they sit in and the resource they expose. (Their NIC
  // already links to the same subnet; a PE-to-NIC link made sample diagrams too wide.)
  { type: 'microsoft.network/privateendpoints', path: ['properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.network/privateendpoints', path: ['properties', 'privateLinkServiceConnections', '*', 'properties', 'privateLinkServiceId'], kind: 'private-link' },
  { type: 'microsoft.aad/domainservices', path: ['properties', 'replicaSets', '*', 'subnetId'], kind: 'subnet' },
  // Scale sets declare their NICs inline, so the subnet and back-end pools are on the scale set.
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'virtualMachineProfile', 'networkProfile', 'networkInterfaceConfigurations', '*', 'properties', 'ipConfigurations', '*', 'properties', 'subnet', 'id'], kind: 'subnet' },
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'virtualMachineProfile', 'networkProfile', 'networkInterfaceConfigurations', '*', 'properties', 'ipConfigurations', '*', 'properties', 'applicationGatewayBackendAddressPools', '*', 'id'], kind: 'backend-pool', toParent: true },
  { type: 'microsoft.compute/virtualmachinescalesets', path: ['properties', 'virtualMachineProfile', 'networkProfile', 'networkInterfaceConfigurations', '*', 'properties', 'ipConfigurations', '*', 'properties', 'loadBalancerBackendAddressPools', '*', 'id'], kind: 'backend-pool', toParent: true },
  // Recovery and hybrid hosting.
  { type: 'microsoft.compute/snapshots', path: ['properties', 'creationData', 'sourceResourceId'], kind: 'snapshot-source' },
  { type: 'microsoft.compute/restorepointcollections', path: ['properties', 'source', 'id'], kind: 'restore-source' },
  { type: 'microsoft.azurearcdata/sqlserverinstances', path: ['properties', 'containerResourceId'], kind: 'host' },
  // Fields on the far side of a link, kept as a second piece of evidence: a disk
  // names the machine that manages it, a public IP names the configuration using it.
  { type: 'microsoft.compute/disks', path: ['managedBy'], kind: 'disk', reverse: true },
  { type: 'microsoft.network/publicipaddresses', path: ['properties', 'ipConfiguration', 'id'], kind: 'public-ip', reverse: true, toParent: true },
  // Network topology.
  { type: 'microsoft.network/virtualnetworks/subnets', path: ['properties', 'natGateway', 'id'], kind: 'nat-gateway' },
  { type: 'microsoft.network/natgateways', path: ['properties', 'publicIpAddresses', '*', 'id'], kind: 'public-ip' },
  { type: 'microsoft.network/privatednszones/virtualnetworklinks', path: ['properties', 'virtualNetwork', 'id'], kind: 'dns-link' },
  { type: 'microsoft.network/connections', path: ['properties', 'virtualNetworkGateway2', 'id'], kind: 'gateway' },
  { type: 'microsoft.network/connections', path: ['properties', 'peer', 'id'], kind: 'circuit' },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'applicationGatewayBackendAddressPools', '*', 'id'], kind: 'backend-pool', toParent: true },
  { type: 'microsoft.network/networkinterfaces', path: ['properties', 'ipConfigurations', '*', 'properties', 'applicationSecurityGroups', '*', 'id'], kind: 'application-security-group' },
  // Platform services and the networks they are allowed from or attached to.
  { type: 'microsoft.web/sites', path: ['properties', 'serverFarmId'], kind: 'app-service-plan' },
  { type: 'microsoft.web/sites', path: ['properties', 'virtualNetworkSubnetId'], kind: 'subnet' },
  { type: 'microsoft.containerservice/managedclusters', path: ['properties', 'agentPoolProfiles', '*', 'vnetSubnetID'], kind: 'subnet' },
  { type: 'microsoft.storage/storageaccounts', path: ['properties', 'networkAcls', 'virtualNetworkRules', '*', 'id'], kind: 'network-rule' },
  { type: 'microsoft.keyvault/vaults', path: ['properties', 'networkAcls', 'virtualNetworkRules', '*', 'id'], kind: 'network-rule' },
  { type: 'microsoft.sql/servers/virtualnetworkrules', path: ['properties', 'virtualNetworkSubnetId'], kind: 'network-rule' },
  // Monitoring.
  { type: 'microsoft.operationsmanagement/solutions', path: ['properties', 'workspaceResourceId'], kind: 'workspace' },
  { type: 'microsoft.insights/datacollectionrules', path: ['properties', 'destinations', 'logAnalytics', '*', 'workspaceResourceId'], kind: 'workspace' },
];

/** Plain-language phrasing for each relationship kind, used by renderers. */
export const RELATIONSHIP_TEXT = {
  'network-interface': 'uses network interface',
  subnet: 'connects to subnet',
  'public-ip': 'uses public IP address',
  'network-security-group': 'is filtered by network security group',
  disk: 'uses disk',
  contains: 'contains',
  parent: 'is a child resource of',
  peering: 'is peered with',
  'route-table': 'routes traffic through route table',
  'ddos-protection': 'is protected by DDoS protection plan',
  gateway: 'terminates on virtual network gateway',
  'local-gateway': 'connects to on-premises gateway',
  'firewall-policy': 'enforces firewall policy',
  'backend-pool': 'is in the back-end pool of',
  'private-link': 'gives private access to',
  'snapshot-source': 'is a snapshot of',
  'restore-source': 'holds restore points of',
  host: 'runs on machine',
  workspace: 'sends data to workspace',
  'nat-gateway': 'sends outbound traffic through NAT gateway',
  'dns-link': 'links the private DNS zone to virtual network',
  circuit: 'uses ExpressRoute circuit',
  'application-security-group': 'is in application security group',
  'app-service-plan': 'runs on App Service plan',
  'network-rule': 'allows access from subnet',
  identity: 'runs as managed identity',
  role: 'holds a role on',
  'next-hop': 'sends traffic to',
  ...EXTRA_RELATIONSHIP_TEXT,
};

const lowerId = (id) => String(id ?? '').toLowerCase();
const MG_ID = /^\/providers\/microsoft\.management\/managementgroups\/([^/]+)$/i;
const SEVERITY = { high: 'high', medium: 'medium', low: 'low' };

/** What kind of thing an Azure scope ID names: management group, subscription, resource group or resource. */
export function azureScopeKind(id) {
  const text = String(id ?? '');
  if (MG_ID.test(text)) return 'management-group';
  const parts = text.split('/').filter(Boolean);
  if (parts[0]?.toLowerCase() !== 'subscriptions') return text === '/' ? 'root' : 'other';
  if (parts.length === 2) return 'account';
  if (parts.length === 4 && parts[2].toLowerCase() === 'resourcegroups') return 'group';
  return 'resource';
}

function expand(obj, path, prefix = []) {
  // Yields [tokens, value] for every concrete match of a path with '*' wildcards.
  const out = [];
  const walk = (cur, rest, tokens) => {
    if (cur == null) return;
    if (rest.length === 0) { out.push([tokens, cur]); return; }
    const [head, ...tail] = rest;
    if (head === '*') {
      if (Array.isArray(cur)) cur.forEach((v, i) => walk(v, tail, [...tokens, i]));
      return;
    }
    walk(cur[head], tail, [...tokens, head]);
  };
  walk(obj, path, prefix);
  return out;
}

// Keys whose values are identifiers used to join parts of the graph, or fixed vocabulary: never free text.
const SCRUB_SKIP = new Set(['id', 'nativeId', 'from', 'to', 'node', 'members', 'parent', 'pointer', 'record', 'source', 'roleId', 'format', 'provider', 'status', 'kind', 'derivation', 'basis', 'confidence', 'severity', 'certainty', 'check', 'line', 'retrievedAt', 'detailTable', 'childOf']);

/**
 * The last step of the adapter: every free-text value of the finished graph passes through
 * redactText(), and every `tags` object through redact(), so a field added to the inventory
 * later cannot reach an output unredacted because one rule forgot it (security review F5).
 * Fields redacted earlier are unchanged by a second pass.
 */
function scrubGraph(graph) {
  const walk = (v, key) => {
    if (typeof v === 'string') return SCRUB_SKIP.has(key) ? v : redactText(v);
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = walk(v[i], key); return v; }
    if (v && typeof v === 'object') {
      if (key === 'tags') return walkAll(redact(v, ['tags']).value);
      return walkAll(v);
    }
    return v;
  };
  const walkAll = (o) => { for (const k of Object.keys(o)) o[k] = walk(o[k], k); return o; };
  return walkAll(graph);
}

export function checkInventory(inv) {
  const problems = [];
  if (!inv || typeof inv !== 'object') return ['inventory must be a JSON object'];
  if (inv.format !== INVENTORY_FORMAT) problems.push(`format must be "${INVENTORY_FORMAT}"`);
  if (inv.provider !== PROVIDER) problems.push('provider must be "azure"');
  if (!Array.isArray(inv.resources)) problems.push('resources must be an array');
  else inv.resources.forEach((r, i) => {
    for (const f of ['id', 'name', 'type']) {
      if (typeof r?.[f] !== 'string' || !r[f]) problems.push(`resources[${i}].${f} is required`);
    }
    if (r?.id && !parseArmId(r.id)) problems.push(`resources[${i}].id is not an Azure resource ID`);
  });
  // `sections` says what was read. Every report reads an entry's status, so a malformed entry is
  // refused here, once, with a plain message, and never surfaces as a crash further on (CR-19).
  // An absent or null `sections` is an older inventory and is accepted.
  if (inv.sections !== undefined && inv.sections !== null) {
    if (typeof inv.sections !== 'object' || Array.isArray(inv.sections)) problems.push('sections must be an object (one entry per part that was read)');
    else for (const [key, s] of Object.entries(inv.sections)) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) problems.push(`sections.${key} must be an object with a status, for example { "status": "ok" }; leave the entry out when the part was not requested`);
      else if (typeof s.status !== 'string' || !s.status) problems.push(`sections.${key}.status is required (ok, empty, denied, error, unavailable or not-requested)`);
    }
  }
  return problems;
}

const COST_NO_CURRENCY = 'XXX'; // ISO 4217: no currency stated

/**
 * The inventory's `cost` section as the graph's provider-neutral `costs`.
 * A billed resource is matched to a node by its ID, ignoring case. A child resource
 * that is not a node of its own (a database when only its server was read, a VM
 * extension) is attributed to its nearest parent in the graph. A row that matches
 * nothing is kept with `node: null`: the resource was deleted since, or is outside
 * the scope that was read. Rows without a usable amount are left out.
 */
function azureCosts(inv, { nodes, ev }) {
  const cost = inv.cost;
  if (!cost || typeof cost !== 'object' || Array.isArray(cost)) return null;
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const amountOf = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  const currencyOf = (v) => (text(v) ? text(v).toUpperCase() : null);
  const subCurrency = new Map();
  const accounts = [];
  (Array.isArray(cost.subscriptions) ? cost.subscriptions : []).forEach((s, i) => {
    const account = text(s?.subscriptionId);
    const total = amountOf(s?.total);
    if (!account || !Number.isFinite(total)) return;
    const currency = currencyOf(s.currency) ?? COST_NO_CURRENCY;
    if (!subCurrency.has(lowerId(account))) subCurrency.set(lowerId(account), currency);
    // A total can be for one resource group only (discovery of a single group): it is then labelled as such, never as the subscription's.
    const group = lowerId(s.scope) === 'resourcegroup' ? text(s.resourceGroup) : null;
    accounts.push({ account, currency, total, ...(group ? { scope: 'group', group } : {}), evidence: [ev(['cost', 'subscriptions', i, 'total'], [])] });
  });
  const resolvedNode = (armId) => {
    const n = nodes.get(azureNodeId(armId));
    return n && n.status === 'resolved' ? n.id : null;
  };
  const items = [];
  (Array.isArray(cost.resources) ? cost.resources : []).forEach((r, i) => {
    const target = text(r?.id);
    const amount = amountOf(r?.cost);
    if (!target || !Number.isFinite(amount)) return;
    const parsed = parseArmId(target);
    let node = resolvedNode(target);
    let via = 'exact';
    if (!node) {
      for (let parent = parsed?.parentId; parent && !node; parent = parseArmId(parent)?.parentId) node = resolvedNode(parent);
      if (node) via = 'parent';
    }
    const account = text(r.subscriptionId) ?? parsed?.subscriptionId ?? null;
    const item = {
      node, target, account, group: parsed?.resourceGroup ?? null,
      service: redactText(text(r.service)) ?? null, amount,
      currency: currencyOf(r.currency) ?? subCurrency.get(lowerId(account)) ?? COST_NO_CURRENCY,
      evidence: [ev(['cost', 'resources', i, 'cost'], [], { value: target })],
    };
    if (node) item.via = via;
    items.push(item);
  });
  const period = cost.period && typeof cost.period === 'object' ? { name: text(cost.period.name), from: text(cost.period.from), to: text(cost.period.to) } : null;
  // Earlier periods (one total per subscription, currency and calendar month), when discovery read them.
  const history = [];
  (Array.isArray(cost.history) ? cost.history : []).forEach((h, i) => {
    const account = text(h?.subscriptionId);
    const total = amountOf(h?.total);
    const from = text(h?.from); const to = text(h?.to);
    if (!account || !Number.isFinite(total) || !/^\d{4}-\d{2}-\d{2}/.test(from ?? '') || !/^\d{4}-\d{2}-\d{2}/.test(to ?? '')) return;
    const hGroup = lowerId(h.scope) === 'resourcegroup' ? text(h.resourceGroup) : null; // a group's month is not the subscription's
    history.push({ account, from: from.slice(0, 10), to: to.slice(0, 10), currency: currencyOf(h.currency) ?? subCurrency.get(lowerId(account)) ?? COST_NO_CURRENCY, total, ...(hGroup ? { scope: 'group', group: hGroup } : {}), evidence: [ev(['cost', 'history', i, 'total'], [])] });
  });
  const kind = lowerId(cost.kind) === 'amortized' ? 'amortized' : 'actual';
  return { kind, period, accounts, items, ...(Array.isArray(cost.history) ? { history } : {}) };
}

/**
 * @param {string} text   inventory JSON text
 * @param {object} opts   { sourcePath: path shown to readers (relative, no secrets) }
 */
export function normalizeAzureInventory(text, { sourcePath = 'inventory.json' } = {}) {
  const { value: inv, lines } = parseWithLines(text);
  const problems = checkInventory(inv);
  if (problems.length) {
    const e = new Error(`Not a SpartanAtlas Azure inventory:\n  - ${problems.join('\n  - ')}`);
    e.code = 'SPARTANATLAS_INVALID_INVENTORY';
    throw e;
  }

  const source = {
    id: 'src-1',
    provider: PROVIDER,
    kind: inv.source === 'fixture' ? 'fixture' : 'azure-resource-graph',
    path: sourcePath,
    scope: inv.scope ?? null,
    retrievedAt: inv.retrievedAt ?? null,
  };
  const lineOf = (tokens) => lines.get(pointerFrom(tokens));
  const ev = (tokens, recordTokens, extra = {}) => ({
    source: source.id,
    field: fieldPath(tokens.slice(recordTokens.length)),
    pointer: pointerFrom(tokens),
    line: lineOf(tokens),
    ...extra,
    // The graph format says an evidence value is text: a boolean or a number read from a field is written as text (CR-27).
    ...(extra.value !== undefined && typeof extra.value !== 'string' ? { value: String(extra.value) } : {}),
  });

  const nodes = new Map();
  const records = []; // { nodeId, data, tokens }
  const addNode = (node) => { if (!nodes.has(node.id)) nodes.set(node.id, node); return nodes.get(node.id); };

  const makeNode = (armId, { name, type, location, resourceGroup, subscriptionId, status, evidence, details }) => {
    const t = describeAzureType(type);
    return {
      id: azureNodeId(armId),
      provider: PROVIDER,
      nativeId: armId,
      type: t.type,
      typeLabel: t.label,
      category: t.category,
      name,
      status,
      scope: { account: subscriptionId ?? null, group: resourceGroup ?? null, region: location ?? null },
      details: details ?? {},
      evidence,
    };
  };

  // 1. Resources listed in the inventory.
  inv.resources.forEach((r, i) => {
    const tokens = ['resources', i];
    const parsed = parseArmId(r.id);
    const details = {};
    if (r.properties?.hardwareProfile?.vmSize) details.size = r.properties.hardwareProfile.vmSize;
    if (r.properties?.addressSpace?.addressPrefixes) details.addressSpace = r.properties.addressSpace.addressPrefixes.join(', ');
    const ips = (r.properties?.ipConfigurations ?? []).map((c) => c?.properties?.privateIPAddress).filter(Boolean);
    if (ips.length) details.privateIp = ips.join(', ');
    if (r.tags && typeof r.tags === 'object' && !Array.isArray(r.tags) && Object.keys(r.tags).length) details.tags = redact(r.tags, ['tags']).value;
    // A child or instance record (-ResourceDetail): a part of its parent, not a resource of its own.
    const detailTable = detailTableOf(r.type);
    if (detailTable) { details.childRecord = true; details.detailTable = detailTable; }
    const node = addNode(makeNode(r.id, {
      name: r.name.split('/').pop(),
      type: r.type,
      location: r.location,
      resourceGroup: r.resourceGroup ?? parsed.resourceGroup,
      subscriptionId: r.subscriptionId ?? parsed.subscriptionId,
      status: 'resolved',
      evidence: [ev([...tokens, 'id'], tokens)],
      details,
    }));
    records.push({ nodeId: node.id, data: r, tokens, type: node.type });

    // Subnets live inside their virtual network's record in Azure Resource Graph.
    if (node.type === 'microsoft.network/virtualnetworks') {
      (r.properties?.subnets ?? []).forEach((s, j) => {
        if (!s?.id) return;
        const sTokens = [...tokens, 'properties', 'subnets', j];
        const sub = addNode(makeNode(s.id, {
          name: s.name ?? parseArmId(s.id)?.name ?? s.id,
          type: 'microsoft.network/virtualnetworks/subnets',
          location: r.location,
          resourceGroup: r.resourceGroup ?? parsed.resourceGroup,
          subscriptionId: r.subscriptionId ?? parsed.subscriptionId,
          status: 'resolved',
          evidence: [ev([...sTokens, 'id'], tokens, { record: node.id })],
          details: {
            ...(s.properties?.addressPrefix ? { addressPrefix: s.properties.addressPrefix } : {}),
            regionFrom: `virtual network ${r.name}`,
          },
        }));
        records.push({ nodeId: sub.id, data: s, tokens: sTokens, type: sub.type, embeddedIn: node.id });
      });
    }
  });

  // 2. Links from reference fields.
  const edges = new Map();
  const addEdge = (from, to, kind, derivation, evidence, reason, cls) => {
    const id = edgeId(from, kind, to);
    const existing = edges.get(id);
    if (existing) {
      existing.evidence.push(...evidence);
      if (derivation === 'reference' && existing.derivation === 'inferred') {
        existing.derivation = 'reference';
        delete existing.reason;
        delete existing.basis;
        delete existing.confidence;
      }
      return existing;
    }
    const e = { id, from, to, kind, derivation, evidence };
    if (reason) e.reason = reason;
    if (derivation === 'inferred' && cls?.basis) e.basis = cls.basis;
    if (derivation === 'inferred' && cls?.confidence) e.confidence = cls.confidence;
    if (derivation === 'inferred' && cls?.observed) e.observed = cls.observed;
    edges.set(id, e);
    return e;
  };
  const ensureTarget = (armId) => {
    const id = azureNodeId(armId);
    if (nodes.has(id)) return id;
    const parsed = parseArmId(armId) ?? { name: armId, type: 'spartanatlas/unrecognized-reference' };
    addNode(makeNode(armId, {
      name: parsed.name,
      type: parsed.type,
      resourceGroup: parsed.resourceGroup,
      subscriptionId: parsed.subscriptionId,
      status: 'unresolved',
      evidence: [],
    }));
    return id;
  };

  for (const rec of records) {
    // Containment: a virtual network lists its subnets.
    if (rec.embeddedIn) {
      const parentRec = records.find((x) => x.nodeId === rec.embeddedIn);
      addEdge(rec.embeddedIn, rec.nodeId, 'contains', 'reference',
        [ev([...rec.tokens, 'id'], parentRec.tokens, { record: rec.embeddedIn })]);
    }
    for (const rule of REFERENCE_RULES) {
      if (rule.type !== rec.type) continue;
      for (const [rel, value] of expand(rec.data, rule.path)) {
        if (typeof value !== 'string') continue;
        const tokens = [...rec.tokens, ...rel];
        const recordTokens = rec.embeddedIn ? records.find((x) => x.nodeId === rec.embeddedIn).tokens : rec.tokens;
        const evidence = [ev(tokens, recordTokens, { record: rec.embeddedIn ?? rec.nodeId, value })];
        // `toParent`: the field names a child (a load balancer's back-end pool, a NIC's
        // IP configuration); the link goes to the resource that owns it.
        const other = ensureTarget(rule.toParent ? (parseArmId(value)?.parentId ?? value) : value);
        if (other === rec.nodeId) continue;
        if (rule.reverse) addEdge(other, rec.nodeId, rule.kind, 'reference', evidence);
        else addEdge(rec.nodeId, other, rule.kind, 'reference', evidence);
      }
    }
  }

  // 2b. Managed identities. A user-assigned identity is named by the *keys* of
  // identity.userAssignedIdentities, so it needs its own walk.
  for (const rec of records) {
    const assigned = rec.data?.identity?.userAssignedIdentities;
    if (!assigned || typeof assigned !== 'object') continue;
    for (const key of Object.keys(assigned)) {
      if (!parseArmId(key)) continue;
      const tokens = [...rec.tokens, 'identity', 'userAssignedIdentities', key];
      const other = ensureTarget(key);
      if (other !== rec.nodeId) addEdge(rec.nodeId, other, 'identity', 'reference', [ev(tokens, rec.tokens, { record: rec.nodeId, value: key, field: `identity.userAssignedIdentities[${parseArmId(key).name}]` })]);
    }
  }

  // 2c. Route tables name their next hop by IP address only. When exactly one
  // resource in the inventory has that private address, the link is inferred.
  const byPrivateIp = new Map();
  for (const rec of records) {
    if (rec.embeddedIn) continue;
    for (const c of rec.data?.properties?.ipConfigurations ?? []) {
      const ip = c?.properties?.privateIPAddress;
      if (!ip) continue;
      if (!byPrivateIp.has(ip)) byPrivateIp.set(ip, new Set());
      byPrivateIp.get(ip).add(rec.nodeId);
    }
  }
  for (const rec of records) {
    if (rec.type !== 'microsoft.network/routetables') continue;
    (rec.data?.properties?.routes ?? []).forEach((route, j) => {
      const ip = route?.properties?.nextHopIpAddress;
      const owners = ip ? [...(byPrivateIp.get(ip) ?? [])] : [];
      if (owners.length !== 1 || owners[0] === rec.nodeId) return;
      const tokens = [...rec.tokens, 'properties', 'routes', j, 'properties', 'nextHopIpAddress'];
      addEdge(rec.nodeId, owners[0], 'next-hop', 'inferred', [ev(tokens, rec.tokens, { record: rec.nodeId, value: ip })],
        `The route names its next hop by IP address (${ip}). One resource in this inventory has that private address.`);
    });
  }

  // 2d. The wider set of documented references and configuration-derived links (relations.mjs).
  // A host name that is not a resource of this inventory: kept as an unresolved node, never guessed at.
  const ensureExternal = (host) => {
    const nativeId = `external:${host}`;
    const id = azureNodeId(nativeId);
    if (!nodes.has(id)) addNode(makeNode(nativeId, { name: host, type: 'spartanatlas/external-endpoint', status: 'unresolved', evidence: [], details: { external: true } }));
    return id;
  };
  extractAzureRelations({ inv, records, nodes, addEdge, ensureTarget, ensureExternal, ev, parseArmId, azureNodeId });

  // 3. Inferred parent links: nested resources whose parent is only implied by the ID path.
  const linkedPairs = new Set([...edges.values()].map((e) => `${e.from}|${e.to}`));
  for (const rec of records) {
    if (rec.embeddedIn) continue;
    const parsed = parseArmId(rec.data.id);
    if (!parsed?.parentId) continue;
    const parent = azureNodeId(parsed.parentId);
    const self = nodes.get(rec.nodeId);
    if (self?.details?.childRecord) {
      // A child record belongs to the nearest resource above it that is not itself a child record
      // (a protected item to its vault, not to the container in between), when that one was read.
      let up = parsed; let owner = null;
      while (up?.parentId) {
        const n = nodes.get(azureNodeId(up.parentId));
        if (n && n.status === 'resolved' && !n.details?.childRecord) { owner = n.id; break; }
        up = parseArmId(up.parentId);
      }
      if (owner) self.details.childOf = owner;
    }
    if (linkedPairs.has(`${rec.nodeId}|${parent}`) || linkedPairs.has(`${parent}|${rec.nodeId}`)) continue;
    const target = nodes.has(parent) ? parent : ensureTarget(parsed.parentId);
    const evidence = [ev([...rec.tokens, 'id'], rec.tokens, { record: rec.nodeId, value: rec.data.id })];
    // A child record's ID is its address inside the parent: containment is stated, not guessed.
    if (self?.details?.childRecord) addEdge(rec.nodeId, target, 'parent', 'reference', evidence);
    else addEdge(rec.nodeId, target, 'parent', 'inferred', evidence, 'The parent comes from the resource ID path. No property on the record names it.');
  }

  // 4. Membership: resources that share a resource group. Membership is not a link.
  const groups = new Map();
  const memberSeen = new Set();
  const evidenceSeen = new Set();
  for (const rec of records) {
    const node = nodes.get(rec.nodeId);
    if (!node.scope.group || !node.scope.account) continue;
    const gid = azureNodeId(`/subscriptions/${node.scope.account}/resourceGroups/${node.scope.group}`);
    if (!groups.has(gid)) {
      groups.set(gid, {
        id: gid,
        kind: 'resource-group',
        provider: PROVIDER,
        name: node.scope.group,
        members: [],
        evidence: [],
        note: 'Membership only. Sharing a resource group does not connect resources.',
      });
    }
    const g = groups.get(gid);
    g.account = node.scope.account;
    // A child record belongs to its parent, not to the group's own list (docs/graph-format.md).
    if (!node.details.childRecord && !memberSeen.has(`${gid}|${node.id}`)) { memberSeen.add(`${gid}|${node.id}`); g.members.push(node.id); }
    const groupField = rec.embeddedIn ? ['resources', Number(rec.tokens[1]), 'resourceGroup'] : [...rec.tokens, 'resourceGroup'];
    const groupRecordTokens = groupField.slice(0, 2);
    // Evidence of membership is kept per member; a child record is not one. The pointer is built once (this ran per member squared).
    const groupPointer = node.details.childRecord ? null : pointerFrom(groupField);
    if (groupPointer !== null && lineOf(groupField) !== undefined && !evidenceSeen.has(`${gid}|${groupPointer}`)) {
      evidenceSeen.add(`${gid}|${groupPointer}`);
      g.evidence.push(ev(groupField, groupRecordTokens, { record: rec.embeddedIn ?? rec.nodeId }));
    }
  }

  // 5. Containers: management groups, subscriptions and resource groups, so the
  // hierarchy and empty resource groups are known even though they are not resources.
  const containers = new Map();
  const addContainer = (c) => { if (!containers.has(c.id)) containers.set(c.id, c); return containers.get(c.id); };
  const subNames = new Map((inv.scope?.subscriptions ?? []).map((s) => [lowerId(s.id), s.name]));
  if (inv.scope?.subscriptionId && inv.scope?.subscriptionName) subNames.set(lowerId(inv.scope.subscriptionId), inv.scope.subscriptionName);
  const cev = (tokens) => (lineOf(tokens) !== undefined ? [ev(tokens, tokens.slice(0, 3))] : []);
  (inv.containers?.managementGroups ?? []).forEach((m, i) => {
    if (!m?.id) return;
    addContainer({ id: azureNodeId(m.id), kind: 'management-group', provider: PROVIDER, nativeId: m.id, name: m.displayName || m.name || m.id, parent: m.parent ? azureNodeId(m.parent) : null, evidence: cev(['containers', 'managementGroups', i, 'id']) });
  });
  (inv.containers?.subscriptions ?? []).forEach((s, i) => {
    if (!s?.subscriptionId) return;
    addContainer({ id: azureNodeId(`/subscriptions/${s.subscriptionId}`), kind: 'account', provider: PROVIDER, nativeId: `/subscriptions/${s.subscriptionId}`, name: s.name || subNames.get(lowerId(s.subscriptionId)) || s.subscriptionId, parent: s.managementGroup ? azureNodeId(s.managementGroup) : null, state: s.state ?? null, evidence: cev(['containers', 'subscriptions', i, 'subscriptionId']) });
  });
  for (const node of nodes.values()) {
    if (!node.scope.account) continue;
    addContainer({ id: azureNodeId(`/subscriptions/${node.scope.account}`), kind: 'account', provider: PROVIDER, nativeId: `/subscriptions/${node.scope.account}`, name: subNames.get(lowerId(node.scope.account)) || node.scope.account, parent: null, evidence: [] });
  }
  (inv.containers?.resourceGroups ?? []).forEach((g, i) => {
    if (!g?.id || !g?.subscriptionId || !g?.name) return;
    const gid = azureNodeId(g.id);
    const accountId = azureNodeId(`/subscriptions/${g.subscriptionId}`);
    addContainer({ id: accountId, kind: 'account', provider: PROVIDER, nativeId: `/subscriptions/${g.subscriptionId}`, name: subNames.get(lowerId(g.subscriptionId)) || g.subscriptionId, parent: null, evidence: [] });
    addContainer({ id: gid, kind: 'group', provider: PROVIDER, nativeId: g.id, name: g.name, parent: accountId, region: g.location ?? null, tags: g.tags ?? {}, evidence: cev(['containers', 'resourceGroups', i, 'id']) });
    // A resource group with nothing in it is still listed, with no members.
    if (!groups.has(gid)) {
      groups.set(gid, { id: gid, kind: 'resource-group', provider: PROVIDER, name: g.name, account: g.subscriptionId, members: [], evidence: cev(['containers', 'resourceGroups', i, 'id']), note: 'Membership only. Sharing a resource group does not connect resources.' });
    }
  });
  for (const g of groups.values()) {
    if (!g.account) continue;
    addContainer({ id: g.id, kind: 'group', provider: PROVIDER, nativeId: `/subscriptions/${g.account}/resourceGroups/${g.name}`, name: g.name, parent: azureNodeId(`/subscriptions/${g.account}`), evidence: [] });
  }
  for (const c of containers.values()) if (c.parent && !containers.has(c.parent)) c.parent = null;

  // 6. Governance: what Azure's own services reported, and who holds which role.
  const findings = [];
  const permissions = [];
  const gov = inv.governance ?? {};
  const nodeFor = (armId) => (nodes.has(azureNodeId(armId)) ? azureNodeId(armId) : null);
  const gev = (list, i, field) => [ev(['governance', list, i, field], ['governance', list, i], { value: gov[list][i][field] })];
  (gov.advisor ?? []).forEach((a, i) => {
    if (!a?.resourceId && !a?.problem) return;
    findings.push({
      id: `azure-advisor:${lowerId(a.id) || i}`, node: a.resourceId ? nodeFor(a.resourceId) : null, target: a.resourceId ?? null,
      source: 'azure-advisor', kind: 'recommendation', category: a.category ?? null,
      severity: SEVERITY[lowerId(a.impact)] ?? 'info', certainty: 'reported',
      title: redactText(a.problem) || 'Azure Advisor recommendation', detail: redactText(a.solution) ?? null,
      evidence: gev('advisor', i, a.resourceId ? 'resourceId' : 'problem'),
    });
  });
  (gov.policy ?? []).forEach((p, i) => {
    if (!p?.resourceId) return;
    findings.push({
      id: `azure-policy:${lowerId(p.resourceId)}|${lowerId(p.policyAssignmentId ?? p.policyAssignmentName)}|${lowerId(p.policyDefinitionName)}`, node: nodeFor(p.resourceId), target: p.resourceId,
      source: 'azure-policy', kind: 'compliance', category: p.policyAssignmentName ?? null,
      severity: 'medium', certainty: 'reported',
      title: `Not compliant: ${redactText(p.policyDefinitionName) || 'policy'}`,
      detail: [p.policyAssignmentName && `Assignment: ${redactText(p.policyAssignmentName)}`, p.policyDefinitionAction && `Effect: ${p.policyDefinitionAction}`].filter(Boolean).join('. ') || null,
      evidence: gev('policy', i, 'resourceId'),
    });
  });
  (gov.security ?? []).forEach((s, i) => {
    if (!s?.resourceId) return;
    findings.push({
      id: `defender-for-cloud:${lowerId(s.id) || i}`, node: nodeFor(s.resourceId), target: s.resourceId,
      source: 'defender-for-cloud', kind: 'security', category: null,
      severity: SEVERITY[lowerId(s.severity)] ?? 'info', certainty: 'reported',
      title: redactText(s.name) || 'Defender for Cloud assessment', detail: redactText(s.description) ?? null,
      evidence: gev('security', i, 'resourceId'),
    });
  });
  // De-duplicate finding IDs (two policy states can name the same pair).
  const seenFinding = new Map();
  for (const f of findings) {
    const n = (seenFinding.get(f.id) ?? 0) + 1;
    seenFinding.set(f.id, n);
    if (n > 1) f.id = `${f.id}#${n}`;
  }

  // Which resource is behind a principal: a user-assigned identity, or a resource
  // with a system-assigned identity. Other principals (users, groups, applications)
  // are directory objects, which this inventory does not describe.
  const principalNode = new Map();
  for (const rec of records) {
    const system = rec.data?.identity?.principalId;
    if (system) principalNode.set(lowerId(system), rec.nodeId);
    if (rec.type === 'microsoft.managedidentity/userassignedidentities' && rec.data?.properties?.principalId) {
      principalNode.set(lowerId(rec.data.properties.principalId), rec.nodeId);
    }
  }
  // Display names, when discovery was run with -PrincipalNames. A name is personal
  // data: only the name is carried, matched to a role assignment by object ID.
  const principalName = new Map();
  const directoryType = new Map();
  const DIRECTORY_TYPES = ['User', 'Group', 'ServicePrincipal', 'ManagedIdentity'];
  for (const d of Array.isArray(gov.principals) ? gov.principals : []) {
    const name = typeof d?.displayName === 'string' ? redactText(d.displayName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 256)) : '';
    if (typeof d?.id === 'string' && d.id && name && !principalName.has(lowerId(d.id))) principalName.set(lowerId(d.id), name);
    // The directory's own answer for what a principal is. It tells a managed identity from another
    // service principal, which a role assignment's principalType does not (CR-32). Only the documented values are taken.
    if (typeof d?.id === 'string' && d.id && DIRECTORY_TYPES.includes(d.type) && !directoryType.has(lowerId(d.id))) directoryType.set(lowerId(d.id), d.type);
  }
  (gov.roleAssignments ?? []).forEach((a, i) => {
    if (!a?.scope || !a?.principalId) return;
    const kind = azureScopeKind(a.scope);
    const scopeNode = kind === 'resource' ? nodeFor(a.scope) : null;
    const pNode = principalNode.get(lowerId(a.principalId)) ?? null;
    const role = a.roleName || 'Unnamed role';
    const evidence = gev('roleAssignments', i, 'scope');
    const container = containers.get(azureNodeId(a.scope));
    permissions.push({
      id: `azure-role:${lowerId(a.id) || i}`,
      principal: { id: a.principalId, type: directoryType.get(lowerId(a.principalId)) ?? a.principalType ?? 'Unknown', node: pNode, ...(principalName.has(lowerId(a.principalId)) ? { name: principalName.get(lowerId(a.principalId)) } : {}) },
      role, roleId: a.roleDefinitionId ?? null,
      scope: { id: azureNodeId(a.scope), nativeId: a.scope, kind, node: scopeNode, name: container?.name ?? nodes.get(scopeNode)?.name ?? (parseArmId(a.scope)?.name ?? a.scope) },
      evidence,
    });
    // A managed identity with a role on one resource is a link between two resources.
    if (pNode && scopeNode && pNode !== scopeNode) {
      addEdge(pNode, scopeNode, 'role', 'reference', [ev(['governance', 'roleAssignments', i, 'scope'], ['governance', 'roleAssignments', i], { value: a.scope, role })]);
    }
  });

  // Every link says what it rests on (basis) and how sure it is (confidence).
  for (const e of edges.values()) {
    const loose = nodes.get(e.to)?.status === 'unresolved' || nodes.get(e.from)?.status === 'unresolved';
    if (e.derivation === 'reference') e.basis = loose ? 'unresolved' : 'explicit';
    else if (!e.basis) e.basis = 'inferred';
    if (e.derivation === 'reference') e.confidence = loose ? 'medium' : 'high';
    else if (!e.confidence) e.confidence = e.kind === 'parent' ? 'high' : 'medium';
  }

  // 7. SpartanAtlas's own configuration checks: possible exposure and resources
  // that look unused. These are 'potential', never 'reported'.
  const checkContext = { records, nodes, edges: [...edges.values()], groups: [...groups.values()], containers: [...containers.values()], permissions, ev };
  // A group with no resource in this inventory is "empty" only when its resources could have been
  // read. When discovery was narrowed (one resource group, tags, resource types, regions) or the
  // resource list is partial, the group is marked `notRead` with the reason, and it is neither
  // reported as empty by the check nor called empty in a report (CR-01).
  const sc = inv.scope && typeof inv.scope === 'object' ? inv.scope : {};
  const filters = [
    sc.resourceGroup && 'to one resource group',
    sc.tags && typeof sc.tags === 'object' && Object.keys(sc.tags).length && 'by tag',
    Array.isArray(sc.resourceTypes) && sc.resourceTypes.length && 'to certain resource types',
    Array.isArray(sc.locations) && sc.locations.length && 'to certain regions',
  ].filter(Boolean);
  const resSection = inv.sections && typeof inv.sections === 'object' && inv.sections.resources && typeof inv.sections.resources === 'object' ? inv.sections.resources : {};
  const failed = (x) => x && typeof x === 'object' && ((typeof x.status === 'string' && !['ok', 'empty'].includes(x.status.toLowerCase())) || x.read === false);
  const subId = (x) => String((x && typeof x === 'object' ? (x.id ?? x.subscriptionId) : x) ?? '').split('/').pop().toLowerCase();
  const unreadSubs = new Set([
    ...(Array.isArray(resSection.failedSubscriptions) ? resSection.failedSubscriptions : []),
    ...(Array.isArray(resSection.subscriptions) ? resSection.subscriptions.filter(failed) : resSection.subscriptions && typeof resSection.subscriptions === 'object' ? Object.entries(resSection.subscriptions).filter(([, v]) => failed(v)).map(([k]) => k) : []),
    ...(Array.isArray(sc.subscriptions) ? sc.subscriptions.filter(failed) : []),
  ].map(subId).filter(Boolean));
  const partial = typeof resSection.status === 'string' && !['ok', 'empty'].includes(resSection.status.toLowerCase());
  for (const g of groups.values()) {
    if (g.members.some((m) => nodes.get(m)?.status === 'resolved')) continue;
    if (filters.length) g.notRead = `Discovery was narrowed ${filters.join(' and ')}, so resources may exist there that were not read.`;
    else if (unreadSubs.has(String(g.account ?? '').toLowerCase())) g.notRead = 'The resources of this subscription were not read in full, so resources may exist there that were not read.';
    else if (partial && !unreadSubs.size) g.notRead = 'The resource list is partial: reading resources stopped before the end, so resources may exist there that were not read.';
  }
  const notReadGroups = new Set([...groups.values()].filter((g) => g.notRead).map((g) => `spartanatlas:empty-resource-group:${g.id}`));
  for (const f of azureChecks(checkContext)) if (!(f.check === 'empty-resource-group' && notReadGroups.has(f.id))) findings.push(f);

  const graph = {
    format: GRAPH_FORMAT,
    sources: [source],
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    groups: [...groups.values()],
    containers: [...containers.values()],
    findings,
    permissions,
    discovery: { sections: inv.sections ?? {}, summaries: { policy: gov.policySummary ?? null, security: gov.securitySummary ?? null } },
  };
  // 8. Cost, when discovery was run with -Cost. Only present when the inventory has it.
  const costs = azureCosts(inv, { nodes, ev });
  if (costs) graph.costs = costs;
  // 9. Governance detail (-GovernanceDetail), and the neutral category of each finding: ./governance.mjs.
  annotateAzureFindings(findings, inv);
  const governance = azureGovernance(inv, { nodes, containers, ev, nodeId: azureNodeId });
  if (governance) graph.governance = governance;
  return assertValidGraph(scrubGraph(graph));
}
