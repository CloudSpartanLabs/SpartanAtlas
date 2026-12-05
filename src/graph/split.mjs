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

export function groupSlug(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'group';
}

/** One entry per group, largest first: { group, slug, graph, counts }. */
export function splitByGroup(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const used = new Set();
  const parts = graph.groups.map((group) => {
    const members = new Set(group.members.filter((m) => byId.has(m)));
    const edges = graph.edges.filter((e) => members.has(e.from) || members.has(e.to));
    const ids = new Set(members);
    for (const e of edges) { ids.add(e.from); ids.add(e.to); }
    const nodes = graph.nodes.filter((n) => ids.has(n.id));
    let slug = groupSlug(group.name);
    for (let i = 2; used.has(slug); i++) slug = `${groupSlug(group.name)}-${i}`;
    used.add(slug);
    const crossGroup = edges.filter((e) => !members.has(e.from) || !members.has(e.to));
    return {
      group,
      slug,
      graph: { ...graph, nodes, edges, groups: [{ ...group, members: [...members] }] },
      counts: {
        resources: members.size,
        links: edges.length,
        crossGroupLinks: crossGroup.filter((e) => byId.get(e.from).status === 'resolved' && byId.get(e.to).status === 'resolved').length,
        unresolved: nodes.filter((n) => n.status === 'unresolved').length,
        inferred: edges.filter((e) => e.derivation === 'inferred').length,
      },
    };
  });
  return parts.sort((a, b) => b.counts.resources - a.counts.resources || a.group.name.localeCompare(b.group.name));
}
