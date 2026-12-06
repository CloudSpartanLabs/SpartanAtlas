// Narrow a graph to what the user asked for: one resource, a group, an account
// (what a provider calls them comes from its profile), or resources with given tags. The result is still
// a valid graph: a link is kept when at least one end is selected, and the other
// end comes along so the link can still be shown.

import { narrowGovernance } from './governance.mjs';
import { profileOf, providerNameOf, DEFAULT_PROVIDER } from '../providers/registry.mjs';

const lower = (s) => String(s ?? '').toLowerCase();

/**
 * @param graph   validated graph
 * @param keep    (node) => boolean: the selected resources
 * @param opts.neighbours  keep resources that a selected resource links to (default true)
 */
export function subgraph(graph, keep, { neighbours = true } = {}) {
  const selected = new Set(graph.nodes.filter((n) => n.status === 'resolved' && keep(n)).map((n) => n.id));
  const edges = graph.edges.filter((e) => (neighbours ? selected.has(e.from) || selected.has(e.to) : selected.has(e.from) && selected.has(e.to)));
  const ids = new Set(selected);
  for (const e of edges) { ids.add(e.from); ids.add(e.to); }
  const nodes = graph.nodes.filter((n) => ids.has(n.id));
  const groups = graph.groups
    .map((g) => ({ ...g, members: g.members.filter((m) => selected.has(m)) }))
    .filter((g) => g.members.length);
  const groupIds = new Set(groups.map((g) => g.id));
  const accounts = new Set(nodes.filter((n) => selected.has(n.id)).map((n) => lower(n.scope?.account)).filter(Boolean));
  // Containers: the selected groups, their accounts, and everything above them.
  const byId = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const keepContainers = new Set();
  const climb = (id) => { for (let c = byId.get(id); c && !keepContainers.has(c.id); c = byId.get(c.parent)) keepContainers.add(c.id); };
  for (const c of graph.containers ?? []) {
    if (c.kind === 'group' && groupIds.has(c.id)) climb(c.id);
    if (c.kind === 'account' && accounts.has(lower(String(c.nativeId ?? '').split('/').pop()))) climb(c.id);
  }
  const out = { ...graph, nodes, edges, groups };
  if (graph.containers) out.containers = graph.containers.filter((c) => keepContainers.has(c.id));
  if (graph.findings) out.findings = graph.findings.filter((f) => (f.node != null ? selected.has(f.node) : keepContainers.has(lower(`${providerNameOf(graph) ?? DEFAULT_PROVIDER}:${f.target ?? ''}`))));
  if (graph.permissions) {
    out.permissions = graph.permissions
      .filter((p) => (p.scope?.node != null ? selected.has(p.scope.node) : keepContainers.has(p.scope?.id)) || (p.principal?.node != null && selected.has(p.principal.node)))
      .map((p) => ({ ...p, principal: { ...p.principal, node: ids.has(p.principal?.node) ? p.principal.node : null }, scope: { ...p.scope, node: ids.has(p.scope?.node) ? p.scope.node : null } }));
  }
  if (graph.costs) out.costs = narrowCosts(graph, selected);
  if (graph.governance) out.governance = narrowGovernance(graph, { selected, kept: ids, containers: keepContainers, permissions: out.permissions });
  // Child records (parts of a resource) are counted apart from resources, here as everywhere.
  const childRecords = nodes.filter((n) => selected.has(n.id) && n.details?.childRecord === true).length;
  out.selection = { resources: selected.size - childRecords, ...(childRecords ? { childRecords } : {}), context: nodes.length - selected.size };
  return out;
}

/**
 * Cost for a selection: only the amounts of selected resources (never of the
 * neighbours kept for context). An account whose resources are all selected keeps
 * its reported total and the amounts that match no resource; for any other account
 * both are left out, because they cover more than the selection.
 */
export function narrowCosts(graph, selected) {
  const costs = graph.costs;
  const whole = new Map(); // account -> are all of its resources selected?
  for (const n of graph.nodes) {
    if (n.status !== 'resolved' || !n.scope?.account) continue;
    const key = lower(n.scope.account);
    whole.set(key, (whole.get(key) ?? true) && selected.has(n.id));
  }
  const isWhole = (account) => whole.get(lower(account)) === true;
  const items = (costs.items ?? []).filter((x) => (x.node != null ? selected.has(x.node) : isWhole(x.account)));
  const accounts = (costs.accounts ?? []).filter((a) => isWhole(a.account));
  const narrowed = Boolean(costs.narrowed) || items.length !== (costs.items ?? []).length || accounts.length !== (costs.accounts ?? []).length;
  // Earlier periods are totals per account, so they follow the same rule as the account totals.
  const history = costs.history ? costs.history.filter((h) => isWhole(h.account)) : undefined;
  return { ...costs, accounts, items, ...(history ? { history } : {}), ...(narrowed ? { narrowed: true } : {}) };
}

/** Does a node carry every tag in `tags` ({ name: value } or { name: true } for "has the tag")? Names and values compare without case. */
export function hasTags(node, tags) {
  const have = Object.entries(node.details?.tags ?? {}).map(([k, v]) => [lower(k), lower(v)]);
  return Object.entries(tags ?? {}).every(([k, v]) => have.some(([hk, hv]) => hk === lower(k) && (v === true || hv === lower(v))));
}

/** The accounts (by name when the inventory has it, else by ID) that hold resources in a group of this name. */
export function sameNamedGroupAccounts(graph, group) {
  const want = lower(group);
  const ids = [...new Set(graph.nodes.filter((n) => n.status === 'resolved' && lower(n.scope?.group) === want && n.scope?.account).map((n) => lower(n.scope.account)))];
  const names = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [lower(String(c.nativeId ?? '').split('/').pop()), c.name]));
  return ids.map((id) => (names.get(id) ? `${names.get(id)} (${id})` : id)).sort();
}

/**
 * Select by any mix of: resource (ID or name), group, account, tags.
 * Returns { graph, problems }: problems explains a selection that matched nothing or was ambiguous.
 */
export function selectGraph(graph, { resource, group, account, tags } = {}) {
  const problems = [];
  let picked = null;
  if (resource) {
    const want = lower(resource);
    const resolved = graph.nodes.filter((n) => n.status === 'resolved');
    let hits = resolved.filter((n) => lower(n.nativeId) === want || lower(n.id) === want);
    if (!hits.length) hits = resolved.filter((n) => lower(n.name) === want);
    if (!hits.length) problems.push(`No resource has the ID or name "${resource}".`);
    else if (hits.length > 1) problems.push(`${hits.length} resources are named "${resource}". Give the full resource ID instead:\n  ${hits.map((n) => n.nativeId).join('\n  ')}`);
    else picked = hits[0].id;
  }
  const accountIds = new Set();
  if (account) {
    const want = lower(account);
    for (const c of graph.containers ?? []) {
      if (c.kind !== 'account') continue;
      const id = lower(String(c.nativeId ?? '').split('/').pop());
      if (id === want || lower(c.name) === want) accountIds.add(id);
    }
    if (!accountIds.size && graph.nodes.some((n) => lower(n.scope?.account) === want)) accountIds.add(want);
    if (!accountIds.size) problems.push(`No ${profileOf(graph).terms.account} has the ID or name "${account}".`);
  }
  if (group && !graph.groups.some((g) => lower(g.name) === lower(group))) {
    problems.push(`${profileOf(graph).terms.Group} "${group}" is not in this inventory. Groups: ${graph.groups.map((g) => g.name).sort().join(', ') || 'none'}.`);
  }
  if (problems.length) return { graph: null, problems };
  if (!resource && !group && !account && !(tags && Object.keys(tags).length)) return { graph, problems };
  const keep = (n) => (picked ? n.id === picked : true)
    && (group ? lower(n.scope?.group) === lower(group) : true)
    && (account ? accountIds.has(lower(n.scope?.account)) : true)
    && (tags ? hasTags(n, tags) : true);
  const result = subgraph(graph, keep);
  const matched = result.selection.resources + (result.selection.childRecords ?? 0);
  if (matched === 0) problems.push('No resource matches that selection.');
  return { graph: matched ? result : null, problems };
}
