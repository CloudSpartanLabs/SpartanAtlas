// Dependency tracing over the provider-neutral graph: what a resource needs, what
// needs it, what could be affected if it changed, and which links cross a
// resource group or an account.
//
// Everything here is read from links that configuration states (or that were
// inferred, and are marked so). A result means "could be affected", never "is".
// Each entry carries the links that led to it so a reader can check them.

/**
 * Which end of a link depends on the other. A link is written from -> to.
 *
 *   'from-depends-on-to'  the source needs the target to keep working
 *   'to-depends-on-from'  the target needs the source
 *   'both'                each needs the other
 *   'none'                the two are related, but neither stops working without the other
 *
 * Reasoning for each kind:
 */
export const DEPENDENCY_DIRECTION = {
  // A virtual machine cannot reach the network without its interface.
  'network-interface': 'from-depends-on-to',
  // An interface, gateway, firewall or endpoint lives in its subnet.
  subnet: 'from-depends-on-to',
  // The resource is reached at (or sends from) that address.
  'public-ip': 'from-depends-on-to',
  // The subnet or interface has its traffic allowed or denied by the group's rules.
  'network-security-group': 'from-depends-on-to',
  // A virtual machine cannot run without its disks.
  disk: 'from-depends-on-to',
  // A virtual network contains its subnets: the subnet cannot exist without the network.
  contains: 'to-depends-on-from',
  // A child resource cannot exist without its parent.
  parent: 'from-depends-on-to',
  // Peering carries traffic both ways; each network reaches the other through it.
  peering: 'both',
  // A subnet's outbound traffic follows the table's routes.
  'route-table': 'from-depends-on-to',
  'ddos-protection': 'from-depends-on-to',
  // A connection terminates on its gateways and circuit.
  gateway: 'from-depends-on-to',
  'local-gateway': 'from-depends-on-to',
  circuit: 'from-depends-on-to',
  // A firewall or application gateway enforces the policy's rules.
  'firewall-policy': 'from-depends-on-to',
  // member -> load balancer. A member receives its traffic through the load
  // balancer, so losing the load balancer cuts every member off from its clients.
  // The reverse is weaker (a pool normally survives the loss of one member), and
  // 'both' would wrongly make one member's failure spread to the other members.
  'backend-pool': 'from-depends-on-to',
  // A private endpoint is only useful while the resource behind it exists.
  // (Its consumers reach the target through the endpoint, but the graph has no
  // link from a consumer to an endpoint, so that side cannot be traced.)
  'private-link': 'from-depends-on-to',
  // A snapshot or restore point is an independent copy once taken: deleting the
  // source does not damage it, and the source does not need it.
  'snapshot-source': 'none',
  'restore-source': 'none',
  // An Arc-enabled SQL Server instance runs on its machine.
  host: 'from-depends-on-to',
  // The sender's monitoring data has nowhere to go without the workspace.
  workspace: 'from-depends-on-to',
  'nat-gateway': 'from-depends-on-to',
  // zone link -> virtual network. The link cannot exist without the network, and
  // the network resolves the zone's names only through the link.
  'dns-link': 'both',
  'application-security-group': 'from-depends-on-to',
  'app-service-plan': 'from-depends-on-to',
  // service -> subnet ("allows access from subnet"). The service works without
  // the subnet; what runs in the subnet is allowed to use the service.
  'network-rule': 'to-depends-on-from',
  // A resource runs as its managed identity.
  identity: 'from-depends-on-to',
  // identity -> resource. The identity was given the role in order to use the
  // resource, so whatever runs as the identity could be affected if the resource
  // goes. (Read the other way round for security: the resource is exposed to
  // whatever can act as the identity. Use dependenciesOf() on the identity for that.)
  role: 'from-depends-on-to',
  // A route sends traffic to its next hop.
  'next-hop': 'from-depends-on-to',
  // Placement: a machine is placed with its availability set, proximity group, host or scale set.
  'availability-set': 'from-depends-on-to',
  'proximity-group': 'none',
  'dedicated-host': 'from-depends-on-to',
  'scale-set': 'from-depends-on-to',
  // An image or a copy is independent of what it was made from once it exists.
  image: 'none',
  'image-source': 'none',
  replica: 'from-depends-on-to',
  // The resource cannot read its data without the key, the account, the registry or the pool it uses.
  'disk-encryption': 'from-depends-on-to',
  'key-vault': 'from-depends-on-to',
  storage: 'from-depends-on-to',
  registry: 'from-depends-on-to',
  'elastic-pool': 'from-depends-on-to',
  'dns-zone': 'from-depends-on-to',
  environment: 'from-depends-on-to',
  // cluster -> scale set: the cluster runs on its node pools.
  'node-pool': 'from-depends-on-to',
  // identity -> vault, like 'role': the identity was given access in order to use the vault.
  'access-policy': 'from-depends-on-to',
  // Monitoring: the sender needs the destination; the watched resource does not need the alert.
  'app-insights': 'from-depends-on-to',
  'action-group': 'from-depends-on-to',
  notifies: 'from-depends-on-to',
  'alert-scope': 'none',
  // system topic -> source, subscription -> destination: events stop without either end.
  'event-source': 'from-depends-on-to',
  'event-destination': 'from-depends-on-to',
  // front end -> back end: the front end has nothing to serve without it.
  backend: 'from-depends-on-to',
  calls: 'from-depends-on-to',
  'backup-policy': 'from-depends-on-to',
  'session-host-machine': 'from-depends-on-to',
  'sql-machine': 'from-depends-on-to',
  'alias-target': 'from-depends-on-to',
  license: 'from-depends-on-to',
  'virtual-hub': 'from-depends-on-to',
  'virtual-wan': 'from-depends-on-to',
  // hub connection -> virtual network: the connection exists only while the network does.
  'hub-connection': 'from-depends-on-to',
  'vpn-site': 'from-depends-on-to',
  'load-balancer': 'from-depends-on-to',
  'public-ip-prefix': 'from-depends-on-to',
  // A rule that names an application security group applies to nothing without it.
  'rule-group': 'from-depends-on-to',
  // backup item -> what it backs up: neither stops working without the other.
  protects: 'none',
  'virtual-network': 'from-depends-on-to',
  // A DNS record is only a pointer.
  'resolves-to': 'none',
  uses: 'from-depends-on-to',
};

/**
 * Kinds whose effect stops at the far end. Two peered networks reach each other
 * through the peering, and a network resolves a private DNS zone through its link,
 * so the far end counts as affected. But what lives inside the far end (its subnets,
 * and everything in them) does not stop working, so a walk does not continue past
 * it through one of these links. Without this, the loss of one spoke network would
 * list the whole hub, and every other spoke, as affected.
 */
export const NON_TRANSITIVE_KINDS = ['peering', 'dns-link'];

/** Links are written "from uses / references to", so an unknown kind reads that way. */
export const DEFAULT_DEPENDENCY_DIRECTION = 'from-depends-on-to';

export function dependencyDirection(kind) {
  return Object.hasOwn(DEPENDENCY_DIRECTION, kind) ? DEPENDENCY_DIRECTION[kind] : DEFAULT_DEPENDENCY_DIRECTION;
}

const lower = (v) => String(v ?? '').toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byNode = (a, b) => byText(lower(a.name), lower(b.name)) || byText(a.id, b.id);

const INDEX = new WeakMap();

/**
 * Index a graph once: nodes by id, links by endpoint, and the dependency
 * adjacency derived from DEPENDENCY_DIRECTION. The index is cached per graph
 * object, so do not change a graph after tracing it (build a new one instead).
 *
 * @returns {{ graph, nodes: Map, edges: Map, out: Map, in: Map, dependsOn: Map, dependedOnBy: Map, groupOf: Map, containers: Map }}
 *   dependsOn.get(id)     -> [{ edge, other }]  what `id` needs
 *   dependedOnBy.get(id)  -> [{ edge, other }]  what needs `id`
 */
export function buildIndex(graph) {
  const cached = INDEX.get(graph);
  if (cached) return cached;
  const nodes = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const edges = new Map();
  const mk = () => new Map([...nodes.keys()].map((id) => [id, []]));
  const out = mk(); const inn = mk(); const dependsOn = mk(); const dependedOnBy = mk();
  // Sorted so every walk is deterministic whatever order the graph lists its links in.
  const sorted = [...(graph.edges ?? [])].sort((a, b) => byText(a.id, b.id));
  for (const e of sorted) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    edges.set(e.id, e);
    out.get(e.from).push(e);
    inn.get(e.to).push(e);
    const dir = dependencyDirection(e.kind);
    if (dir === 'from-depends-on-to' || dir === 'both') {
      dependsOn.get(e.from).push({ edge: e, other: e.to });
      dependedOnBy.get(e.to).push({ edge: e, other: e.from });
    }
    if (dir === 'to-depends-on-from' || dir === 'both') {
      dependsOn.get(e.to).push({ edge: e, other: e.from });
      dependedOnBy.get(e.from).push({ edge: e, other: e.to });
    }
  }
  const groupOf = new Map();
  for (const g of graph.groups ?? []) for (const m of g.members ?? []) if (!groupOf.has(m)) groupOf.set(m, g);
  const containers = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const index = { graph, nodes, edges, out, in: inn, dependsOn, dependedOnBy, groupOf, containers };
  INDEX.set(graph, index);
  return index;
}

/** Display name of an account (Azure subscription) from the graph's containers, or the ID. */
export function accountName(graph, account) {
  if (!account) return null;
  const want = lower(account);
  for (const c of graph.containers ?? []) {
    if (c.kind === 'account' && lower(String(c.nativeId ?? c.id).split('/').pop()) === want) return c.name ?? account;
  }
  return account;
}

/**
 * Find resources by what a person would type. Tries, in order, and returns the
 * first non-empty result: the exact scoped ID; the exact native ID (case-insensitive);
 * the exact name (case-insensitive); a substring of the name; a substring of the
 * native ID. More than one match means the query is ambiguous: the caller decides.
 * @returns {object[]} nodes, sorted by name
 */
export function findNodes(graph, query) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const { nodes } = buildIndex(graph);
  if (nodes.has(q)) return [nodes.get(q)];
  const ql = q.toLowerCase();
  if (nodes.has(ql)) return [nodes.get(ql)];
  const all = [...nodes.values()];
  const tiers = [
    (n) => lower(n.nativeId) === ql || lower(n.id) === ql,
    (n) => lower(n.name) === ql,
    (n) => lower(n.name).includes(ql),
    (n) => lower(n.nativeId).includes(ql),
  ];
  for (const match of tiers) {
    const hits = all.filter(match);
    if (hits.length) return hits.sort(byNode);
  }
  return [];
}

function step(edge, dependent, dependency) {
  const s = { edge: edge.id, kind: edge.kind, from: edge.from, to: edge.to, derivation: edge.derivation, dependent, dependency };
  if (edge.reason) s.reason = edge.reason;
  return s;
}

/**
 * Breadth-first walk over the dependency adjacency. Each node is reported once,
 * at its smallest hop count; among equally short paths, one made only of stated
 * links through known resources wins over one with an inferred link or an
 * unresolved resource, then the lowest link ID. A node reached through a
 * NON_TRANSITIVE_KINDS link is reported but not walked past, unless another path
 * of ordinary links also reaches it.
 */
function walk(index, startId, adjacency, depth, dependentsMode) {
  const start = index.nodes.get(startId);
  if (!start) return [];
  const limit = Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : Infinity;
  const seen = new Map([[startId, { path: [], inferred: false, throughUnresolved: false, end: false }]]);
  const found = [];
  const weight = (c) => (c.end ? 2 : 0) + (c.inferred || c.throughUnresolved ? 1 : 0);
  let frontier = [startId];
  for (let hops = 1; frontier.length && hops <= limit; hops++) {
    const next = new Map();
    for (const id of frontier) {
      const here = seen.get(id);
      const viaUnresolved = here.throughUnresolved || (id !== startId && index.nodes.get(id).status === 'unresolved');
      for (const { edge, other } of adjacency.get(id)) {
        const end = NON_TRANSITIVE_KINDS.includes(edge.kind);
        const known = seen.get(other);
        // A node first reached through a non-transitive link can still be reached,
        // later, by ordinary links: then it is walked past after all.
        if (known && !(known.end && !end)) continue;
        const cand = { inferred: here.inferred || edge.derivation === 'inferred', throughUnresolved: viaUnresolved, end, prev: here, edge, from: id };
        const best = next.get(other);
        if (!best || weight(cand) < weight(best) || (weight(cand) === weight(best) && byText(cand.edge.id, best.edge.id) < 0)) next.set(other, cand);
      }
    }
    frontier = [];
    for (const [id, cand] of next) {
      // In a "what depends on X" walk the newly reached node is the dependent.
      const s = dependentsMode ? step(cand.edge, id, cand.from) : step(cand.edge, cand.from, id);
      const state = { path: [...cand.prev.path, s], inferred: cand.inferred, throughUnresolved: cand.throughUnresolved, end: cand.end };
      const known = seen.get(id);
      seen.set(id, state);
      if (!state.end) frontier.push(id);
      if (known) continue; // already reported at its shortest distance
      found.push({
        node: index.nodes.get(id), hops, path: state.path,
        inferred: state.inferred, throughUnresolved: state.throughUnresolved,
        basis: state.inferred || state.throughUnresolved ? 'inferred' : 'configuration',
      });
    }
    frontier.sort(byText);
  }
  return found.sort((a, b) => a.hops - b.hops || byNode(a.node, b.node));
}

/**
 * What this resource needs, directly and through other resources.
 * @returns {object[]} entries { node, hops, path, inferred, throughUnresolved, basis }, nearest first.
 *   `path` lists the links from the starting resource to `node`; each step is
 *   { edge, kind, from, to, derivation, dependent, dependency, reason? }.
 *   `basis` is 'configuration' when every link on the path is stated by a field and
 *   every resource on the way is in the inventory; otherwise 'inferred'.
 */
export function dependenciesOf(graph, nodeId, { depth = Infinity } = {}) {
  const index = buildIndex(graph);
  return walk(index, nodeId, index.dependsOn, depth, false);
}

/** What needs this resource, directly and through other resources. Same entries as dependenciesOf. */
export function dependentsOf(graph, nodeId, { depth = Infinity } = {}) {
  const index = buildIndex(graph);
  return walk(index, nodeId, index.dependedOnBy, depth, true);
}

/**
 * What could be affected if this resource changed, failed or was removed: everything
 * that depends on it. Potential impact read from configuration, not a prediction.
 *
 * @returns {null | {
 *   node, total,
 *   direct: entry[], indirect: entry[],      resolved resources, one hop / more hops
 *   unresolved: entry[],                     affected references that are not in the inventory
 *   byGroup: [{ id, name, account, accountName, count, nodes: id[] }],
 *   byAccount: [{ account, name, count, nodes: id[] }],
 *   inferredHops: number,                    distinct inferred links used by any path
 *   inferredEdges: step[],
 *   confirmed: number, inferred: number,     entries by basis (resolved resources only)
 *   paths: { [nodeId]: step[] }
 * }}  null when the node is not in the graph
 */
export function blastRadius(graph, nodeId, { depth = Infinity } = {}) {
  const index = buildIndex(graph);
  const node = index.nodes.get(nodeId);
  if (!node) return null;
  const entries = walk(index, nodeId, index.dependedOnBy, depth, true);
  const resolved = entries.filter((e) => e.node.status !== 'unresolved');
  const groups = new Map();
  const accounts = new Map();
  for (const e of resolved) {
    const account = e.node.scope?.account ?? null;
    const g = index.groupOf.get(e.node.id);
    const gKey = g?.id ?? `${lower(account)}/${lower(e.node.scope?.group)}`;
    if (!groups.has(gKey)) groups.set(gKey, { id: g?.id ?? null, name: g?.name ?? e.node.scope?.group ?? null, account, accountName: accountName(graph, account), count: 0, nodes: [] });
    const gg = groups.get(gKey); gg.count++; gg.nodes.push(e.node.id);
    const aKey = lower(account);
    if (!accounts.has(aKey)) accounts.set(aKey, { account, name: accountName(graph, account), count: 0, nodes: [] });
    const aa = accounts.get(aKey); aa.count++; aa.nodes.push(e.node.id);
  }
  const inferredEdges = new Map();
  const paths = {};
  for (const e of entries) {
    paths[e.node.id] = e.path;
    for (const s of e.path) if (s.derivation === 'inferred') inferredEdges.set(s.edge, s);
  }
  const bySize = (a, b) => b.count - a.count || byText(lower(a.name), lower(b.name));
  return {
    node,
    total: resolved.length,
    direct: resolved.filter((e) => e.hops === 1),
    indirect: resolved.filter((e) => e.hops > 1),
    unresolved: entries.filter((e) => e.node.status === 'unresolved'),
    byGroup: [...groups.values()].sort(bySize),
    byAccount: [...accounts.values()].sort(bySize),
    inferredHops: inferredEdges.size,
    inferredEdges: [...inferredEdges.values()].sort((a, b) => byText(a.edge, b.edge)),
    confirmed: resolved.filter((e) => e.basis === 'configuration').length,
    inferred: resolved.filter((e) => e.basis === 'inferred').length,
    paths,
  };
}

/**
 * Links whose two ends are in different resource groups, or different accounts.
 * A cross-account link is also a cross-group link. Links with an end that is not
 * in the inventory are listed apart, because that end's group and account are
 * only read from its ID.
 *
 * @returns {{ crossGroup: link[], crossAccount: link[], unresolved: { crossGroup: link[], crossAccount: link[] } }}
 *   link: { edge, kind, derivation, resolved, from: end, to: end }
 *   end:  { id, name, typeLabel, status, group, account, accountName }
 */
export function crossBoundaryLinks(graph) {
  const index = buildIndex(graph);
  const out = { crossGroup: [], crossAccount: [], unresolved: { crossGroup: [], crossAccount: [] } };
  const end = (n) => ({
    id: n.id, name: n.name, typeLabel: n.typeLabel, status: n.status,
    group: index.groupOf.get(n.id)?.name ?? n.scope?.group ?? null,
    account: n.scope?.account ?? null,
    accountName: accountName(graph, n.scope?.account),
  });
  for (const e of index.edges.values()) {
    const a = index.nodes.get(e.from); const b = index.nodes.get(e.to);
    // An end with no account (an unrecognized reference) has no known boundary.
    if (!a.scope?.account || !b.scope?.account) continue;
    const otherAccount = lower(a.scope.account) !== lower(b.scope.account);
    const otherGroup = otherAccount || lower(a.scope.group) !== lower(b.scope.group);
    if (!otherGroup) continue;
    const resolved = a.status === 'resolved' && b.status === 'resolved';
    const link = { edge: e.id, kind: e.kind, derivation: e.derivation, resolved, from: end(a), to: end(b) };
    const bucket = resolved ? out : out.unresolved;
    bucket.crossGroup.push(link);
    if (otherAccount) bucket.crossAccount.push(link);
  }
  return out;
}

/**
 * Shortest chain of links between two resources, ignoring link direction.
 * @returns {null | { from, to, hops, nodes: node[], steps: [{ edge, kind, from, to, derivation, forward, reason? }], inferred, throughUnresolved }}
 *   null when either node is unknown or no chain connects them. `forward` is true
 *   when the step follows the link's own direction.
 */
export function tracePath(graph, fromId, toId) {
  const index = buildIndex(graph);
  const a = index.nodes.get(fromId); const b = index.nodes.get(toId);
  if (!a || !b) return null;
  const prev = new Map([[fromId, null]]);
  let frontier = [fromId];
  while (frontier.length && !prev.has(toId)) {
    const next = [];
    for (const id of frontier) {
      const hops = [
        ...index.out.get(id).map((e) => ({ e, other: e.to, forward: true })),
        ...index.in.get(id).map((e) => ({ e, other: e.from, forward: false })),
      ].sort((x, y) => byText(x.e.id, y.e.id));
      for (const h of hops) {
        if (prev.has(h.other)) continue;
        prev.set(h.other, { id, e: h.e, forward: h.forward });
        next.push(h.other);
      }
    }
    frontier = next;
  }
  if (!prev.has(toId)) return null;
  const steps = [];
  const nodes = [b];
  for (let cur = toId; prev.get(cur); cur = prev.get(cur).id) {
    const { id, e, forward } = prev.get(cur);
    const s = { edge: e.id, kind: e.kind, from: e.from, to: e.to, derivation: e.derivation, forward };
    if (e.reason) s.reason = e.reason;
    steps.unshift(s);
    nodes.unshift(index.nodes.get(id));
  }
  return {
    from: a, to: b, hops: steps.length, nodes, steps,
    inferred: steps.some((s) => s.derivation === 'inferred'),
    throughUnresolved: nodes.slice(1, -1).some((n) => n.status === 'unresolved'),
  };
}
