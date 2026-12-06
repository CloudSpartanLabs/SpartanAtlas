// Splits a graph that spans several resource groups into one graph per group.
//
// A whole subscription is too large for one readable diagram, so `render` draws
// one diagram per group plus an index. Each group's graph keeps:
//   - every node in the group
//   - every node in another group (or outside the inventory) that a link names,
//     so a cross-group link is still drawn and its evidence kept
//   - every link with at least one end in the group
// Only the group itself is kept as a group: membership of the neighbours is shown
// by the renderer ("in resource group X"), never as a shared boundary.

import { narrowGovernance, containerChain } from './governance.mjs';

export function groupSlug(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // Windows refuses files named after its devices (con.html, nul.html...).
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug)) return `group-${slug}`;
  return slug || 'group';
}

/**
 * One entry per group that has resources, largest first: { group, slug, graph, counts }.
 * Two groups can share a name when an inventory spans several subscriptions; the
 * second gets a numbered slug, so look a group up by its id, never by its name.
 * Empty groups are left out: there is nothing to draw. `emptyGroups` lists them.
 */
// Looking a list up by a key, keeping the order of the list. Each group asks for its own
// nodes, links, findings, cost rows and permissions; filtering every whole list for every
// group is groups x list, which made an inventory with thousands of groups slow.
function indexOf(list, keysOf) {
  const index = new Map();
  list.forEach((item, at) => { for (const key of keysOf(item)) { if (key == null) continue; const found = index.get(key); if (!found) index.set(key, [at]); else if (found[found.length - 1] !== at) found.push(at); } });
  return index;
}
/** The items of `list` that `indexOf` filed under any of `keys`, in the order of the list: what list.filter gives. */
function listed(list, index, keys) {
  const at = new Set();
  for (const key of keys) for (const i of index.get(key) ?? []) at.add(i);
  return [...at].sort((a, b) => a - b).map((i) => list[i]);
}

export function splitByGroup(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodeIndex = indexOf(graph.nodes, (n) => [n.id]);
  const edgeIndex = indexOf(graph.edges, (e) => [e.from, e.to]);
  const findingIndex = graph.findings ? indexOf(graph.findings, (f) => [f.node]) : null;
  const costIndex = graph.costs ? indexOf(graph.costs.items ?? [], (x) => [x.node]) : null;
  const permissionIndex = graph.permissions ? { nodes: indexOf(graph.permissions, (p) => [p.principal.node, p.scope.node]), scopes: indexOf(graph.permissions, (p) => [p.scope.id]) } : null;
  const permissionsOf = (ids, groupId) => {
    const at = new Set();
    for (const id of ids) for (const i of permissionIndex.nodes.get(id) ?? []) at.add(i);
    for (const i of permissionIndex.scopes.get(groupId) ?? []) at.add(i);
    return [...at].sort((a, b) => a - b).map((i) => graph.permissions[i]);
  };
  const used = new Set();
  const findings = new Map();
  for (const f of graph.findings ?? []) if (f.node != null) findings.set(f.node, (findings.get(f.node) ?? 0) + 1);
  const ordered = graph.groups.filter((g) => g.members.some((m) => byId.has(m))).sort((a, b) => a.name.localeCompare(b.name) || String(a.account ?? '').localeCompare(String(b.account ?? '')));
  const parts = ordered.map((group) => {
    const members = new Set(group.members.filter((m) => byId.has(m)));
    const edges = listed(graph.edges, edgeIndex, members);
    const ids = new Set(members);
    for (const e of edges) { ids.add(e.from); ids.add(e.to); }
    const nodes = listed(graph.nodes, nodeIndex, ids);
    let slug = groupSlug(group.name);
    for (let i = 2; used.has(slug); i++) slug = `${groupSlug(group.name)}-${i}`;
    used.add(slug);
    const crossGroup = edges.filter((e) => !members.has(e.from) || !members.has(e.to));
    return {
      group,
      slug,
      graph: {
        ...graph, nodes, edges, groups: [{ ...group, members: [...members] }],
        ...(graph.findings ? { findings: listed(graph.findings, findingIndex, ids) } : {}),
        // Governance detail on the group's own resources, on the group, or above it. Container references stay valid: the containers are kept whole.
        ...(graph.governance ? { governance: narrowGovernance({ ...graph, governance: graph.governance }, { selected: members, kept: ids, containers: new Set(containerChain(graph, group.id)) }) } : {}),
        // Cost of this group's own resources only; account totals cover more than one group.
        ...(graph.costs ? { costs: { ...graph.costs, accounts: [], items: listed(graph.costs.items ?? [], costIndex, members), ...(graph.costs.history ? { history: [] } : {}), narrowed: true } } : {}),
        ...(graph.permissions ? { permissions: permissionsOf(ids, group.id)
          // A principal or scope outside this group's diagram keeps its ID but not its node reference.
          .map((p) => ({ ...p, principal: { ...p.principal, node: ids.has(p.principal.node) ? p.principal.node : null }, scope: { ...p.scope, node: ids.has(p.scope.node) ? p.scope.node : null } })) } : {}),
      },
      counts: {
        resources: members.size,
        links: edges.length,
        crossGroupLinks: crossGroup.filter((e) => byId.get(e.from).status === 'resolved' && byId.get(e.to).status === 'resolved').length,
        unresolved: nodes.filter((n) => n.status === 'unresolved').length,
        inferred: edges.filter((e) => e.derivation === 'inferred').length,
        ...(graph.findings ? { findings: [...members].reduce((sum, m) => sum + (findings.get(m) ?? 0), 0) } : {}),
      },
    };
  });
  return parts.sort((a, b) => b.counts.resources - a.counts.resources || a.group.name.localeCompare(b.group.name));
}

/** Groups with no resources in the inventory. */
export const emptyGroups = (graph) => {
  const ids = new Set(graph.nodes.map((n) => n.id));
  return graph.groups.filter((g) => !g.members.some((m) => ids.has(m)));
};

/** The group a node belongs to, by membership. */
export function groupOfNode(graph) {
  const of = new Map();
  for (const g of graph.groups) for (const m of g.members) of.set(m, g.id);
  return (node) => of.get(node.id) ?? null;
}
