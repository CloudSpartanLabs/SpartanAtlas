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
};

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
  return problems;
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
  const addEdge = (from, to, kind, derivation, evidence, reason) => {
    const id = edgeId(from, kind, to);
    const existing = edges.get(id);
    if (existing) {
      existing.evidence.push(...evidence);
      if (derivation === 'reference' && existing.derivation === 'inferred') {
        existing.derivation = 'reference';
        delete existing.reason;
      }
      return existing;
    }
    const e = { id, from, to, kind, derivation, evidence };
    if (reason) e.reason = reason;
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

  // 3. Inferred parent links: nested resources whose parent is only implied by the ID path.
  for (const rec of records) {
    if (rec.embeddedIn) continue;
    const parsed = parseArmId(rec.data.id);
    if (!parsed?.parentId) continue;
    const parent = azureNodeId(parsed.parentId);
    const linked = [...edges.values()].some((e) =>
      (e.from === rec.nodeId && e.to === parent) || (e.from === parent && e.to === rec.nodeId));
    if (linked) continue;
    const target = nodes.has(parent) ? parent : ensureTarget(parsed.parentId);
    addEdge(rec.nodeId, target, 'parent', 'inferred',
      [ev([...rec.tokens, 'id'], rec.tokens, { record: rec.nodeId, value: rec.data.id })],
      'The parent comes from the resource ID path. No property on the record names it.');
  }

  // 4. Membership: resources that share a resource group. Membership is not a link.
  const groups = new Map();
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
    if (!g.members.includes(node.id)) g.members.push(node.id);
    const groupField = rec.embeddedIn ? ['resources', Number(rec.tokens[1]), 'resourceGroup'] : [...rec.tokens, 'resourceGroup'];
    const groupRecordTokens = groupField.slice(0, 2);
    if (lineOf(groupField) !== undefined && !g.evidence.some((x) => x.pointer === pointerFrom(groupField))) {
      g.evidence.push(ev(groupField, groupRecordTokens, { record: rec.embeddedIn ?? rec.nodeId }));
    }
  }

  const graph = {
    format: GRAPH_FORMAT,
    sources: [source],
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    groups: [...groups.values()],
  };
  return assertValidGraph(graph);
}
