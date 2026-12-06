// Child and instance records: nodes that are a part of another resource (a record set of
// a zone, an instance of a scale set, a protected item of a vault) and not a resource a
// person deploys by itself. A provider adapter marks them with `details.childRecord: true`
// and, when the resource they belong to is in the graph, `details.childOf: <node id>`.
// They are in `nodes` and have links like any node, but they are not members of a group,
// are counted apart from resources, and are not drawn as boxes of a group diagram.
// docs/graph-format.md "Child records".

export const isChildRecord = (n) => n?.details?.childRecord === true;

/**
 * THE resource counter: how many resources and how many child records a graph holds. Every
 * count that is printed or written comes from here, so two commands never disagree (D20).
 * A node that a field names but that was not read (unresolved) is neither. In a narrowed
 * graph the linked resources outside the selection are not counted: the selection says how many it holds.
 */
export function resourceCounts(graph) {
  if (graph?.selection && Number.isFinite(graph.selection.resources)) return { resources: graph.selection.resources, childRecords: graph.selection.childRecords ?? 0 };
  let resources = 0; let childRecords = 0;
  for (const n of graph?.nodes ?? []) if (n.status === 'resolved') { if (isChildRecord(n)) childRecords++; else resources++; }
  return { resources, childRecords };
}

/** "12 resources" or "12 resources and 40 child records". */
export function resourceCountText(graph) {
  const { resources, childRecords } = resourceCounts(graph);
  const r = `${resources} ${resources === 1 ? 'resource' : 'resources'}`;
  return childRecords ? `${r} and ${childRecords} ${childRecords === 1 ? 'child record' : 'child records'}` : r;
}

/** node id of the owning resource -> its child records (resolved), by type then name. */
export function childRecordsByOwner(graph) {
  const out = new Map();
  for (const n of graph.nodes) {
    if (n.status !== 'resolved' || !isChildRecord(n) || !n.details.childOf) continue;
    if (!out.has(n.details.childOf)) out.set(n.details.childOf, []);
    out.get(n.details.childOf).push(n);
  }
  for (const list of out.values()) list.sort((a, b) => String(a.typeLabel).localeCompare(String(b.typeLabel)) || String(a.name).localeCompare(String(b.name)));
  return out;
}

/** The graph without child records and without their links: what a group diagram draws. */
export function withoutChildRecords(graph) {
  if (!graph.nodes.some(isChildRecord)) return graph;
  const gone = new Set(graph.nodes.filter(isChildRecord).map((n) => n.id));
  return { ...graph, nodes: graph.nodes.filter((n) => !gone.has(n.id)), edges: graph.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
}

/** The line a diagram or diagram export carries when it leaves child records out; '' when there are none. */
export function notDrawnNote(graph) {
  const { childRecords } = resourceCounts(graph);
  return childRecords ? `${childRecords} ${childRecords === 1 ? 'child record is' : 'child records are'} listed in the tables, not drawn.` : '';
}

const low = (v) => String(v ?? '').toLowerCase();

/**
 * Groups that hold child records only: no resources of their own, so not "empty".
 * @returns {Array<{ group, childRecords: number }>}
 */
export function childOnlyGroups(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const perGroup = new Map();
  for (const n of graph.nodes) if (n.status === 'resolved' && isChildRecord(n) && n.scope?.group) { const k = `${low(n.scope.account)}|${low(n.scope.group)}`; perGroup.set(k, (perGroup.get(k) ?? 0) + 1); }
  return graph.groups
    .filter((g) => !(g.members ?? []).some((m) => byId.get(m)?.status === 'resolved'))
    .map((g) => ({ group: g, childRecords: perGroup.get(`${low(g.account)}|${low(g.name)}`) ?? 0 }))
    .filter((x) => x.childRecords > 0);
}

/** "1 resource group has no resources of its own; 3 child records." or '' when there is none. */
export function childOnlyGroupsText(graph, group = 'group', groups = `${group}s`) {
  const list = childOnlyGroups(graph);
  if (!list.length) return '';
  const n = list.reduce((s, x) => s + x.childRecords, 0);
  return `${list.length} ${list.length === 1 ? group : groups} ${list.length === 1 ? 'has' : 'have'} no resources of ${list.length === 1 ? 'its' : 'their'} own; ${n} ${n === 1 ? 'child record' : 'child records'}.`;
}

/**
 * What a group with no resources of its own is: 'empty' (its resources could have been
 * read and there are none), 'not-read' (the adapter set `notRead`: the inventory was
 * narrowed, or its resource list is partial) or 'child-only'. A group with resources
 * is 'resources'. A group is called empty only in the first case.
 * @returns {Map<string, { state: string, resources: number, childRecords: number, reason: string|null, label: string }>} by group id
 */
export function groupStates(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const childOnly = new Map(childOnlyGroups(graph).map((x) => [x.group.id, x.childRecords]));
  const out = new Map();
  for (const g of graph.groups ?? []) {
    const resources = (g.members ?? []).filter((m) => byId.get(m)?.status === 'resolved').length;
    const childRecords = childOnly.get(g.id) ?? 0;
    const state = resources ? 'resources' : childRecords ? 'child-only' : typeof g.notRead === 'string' && g.notRead ? 'not-read' : 'empty';
    const label = state === 'resources' ? `${resources} ${resources === 1 ? 'resource' : 'resources'}`
      : state === 'child-only' ? `no resources of its own; ${childRecords} ${childRecords === 1 ? 'child record' : 'child records'}`
        : state === 'not-read' ? 'no resources read' : 'empty';
    out.set(g.id, { state, resources, childRecords, reason: state === 'not-read' ? g.notRead : null, label });
  }
  return out;
}

/**
 * THE group counter, next to resourceCounts: how many groups a graph holds, and how many of
 * them hold nothing. Every group count that is printed or written comes from here, so two
 * commands never disagree. `empty`: resources could have been read and none was returned.
 * `notRead`: discovery did not read the group's resources, which is not the same as empty.
 * A group that holds only child records holds something, so it is neither.
 */
export function groupCounts(graph) {
  let empty = 0; let notRead = 0;
  const states = groupStates(graph);
  for (const s of states.values()) { if (s.state === 'empty') empty++; else if (s.state === 'not-read') notRead++; }
  return { groups: states.size, withResources: states.size - empty - notRead, empty, notRead };
}

/** What is said after a group count when some groups hold nothing: "1 without resources", "2 not read", both, or ''. */
export function groupNote(graph) {
  const c = groupCounts(graph);
  return [c.empty ? `${c.empty} without resources` : null, c.notRead ? `${c.notRead} not read` : null].filter(Boolean).join(', ');
}

/** "7 <term>, 1 without resources": the group count as every command line prints it. `term` comes from the provider's profile. */
export function groupCountText(graph, term) {
  const note = groupNote(graph);
  return `${groupCounts(graph).groups} ${term}${note ? `, ${note}` : ''}`;
}

/**
 * Is a child record inside the graph's selection? The one rule every table and document
 * uses (CR-10): a child record is in no group's member list, so it is in the selection
 * when the resource it belongs to is a member of a group of this graph, or when its own
 * group is one of this graph's groups. A graph without groups has no selection.
 * @returns {(node) => boolean} for child records; false for any other node
 */
export function childRecordScope(graph) {
  const groups = graph.groups ?? [];
  const members = new Set(groups.flatMap((g) => g.members ?? []));
  const keys = new Set(groups.map((g) => `${low(g.account)}|${low(g.name)}`));
  return (n) => isChildRecord(n) && (groups.length === 0 || members.has(n.details.childOf) || keys.has(`${low(n.scope?.account)}|${low(n.scope?.group)}`));
}
