// SpartanAtlas provider-neutral graph (format spartanatlas.graph/v1).
// See schemas/spartanatlas-graph.schema.json for the documented shape.
// The graph knows nothing about Azure discovery or about the renderer.

export const GRAPH_FORMAT = 'spartanatlas.graph/v1';
export const NODE_STATUS = ['resolved', 'unresolved'];
export const DERIVATIONS = ['reference', 'inferred'];
export const CATEGORIES = ['compute', 'network', 'security', 'storage', 'identity', 'data', 'integration', 'management', 'other'];

const SCOPED_ID = /^([a-z][a-z0-9-]*):(.+)$/;

/** Stable scoped ID: "<provider>:<provider-native id, normalized>". */
export function scopedId(provider, nativeId) {
  return `${provider}:${nativeId}`;
}

export function edgeId(from, kind, to) {
  return `${from}|${kind}|${to}`;
}

/** Validate a graph object. Returns a list of human-readable problems (empty when valid). */
export function validateGraph(graph) {
  const errors = [];
  const err = (path, message) => errors.push(`${path}: ${message}`);
  if (!graph || typeof graph !== 'object') return ['graph: must be an object'];
  if (graph.format !== GRAPH_FORMAT) err('format', `must be "${GRAPH_FORMAT}"`);
  for (const key of ['sources', 'nodes', 'edges', 'groups']) {
    if (!Array.isArray(graph[key])) err(key, 'must be an array');
  }
  if (errors.length) return errors;

  const sourceIds = new Set();
  graph.sources.forEach((s, i) => {
    if (!s.id) err(`sources[${i}].id`, 'is required');
    else if (sourceIds.has(s.id)) err(`sources[${i}].id`, `duplicate "${s.id}"`);
    sourceIds.add(s.id);
    if (!s.provider) err(`sources[${i}].provider`, 'is required');
  });

  const checkEvidence = (path, list, { required }) => {
    if (!Array.isArray(list) || list.length === 0) {
      if (required) err(path, 'needs at least one evidence entry');
      return;
    }
    list.forEach((e, j) => {
      if (!sourceIds.has(e.source)) err(`${path}[${j}].source`, `unknown source "${e.source}"`);
      if (!e.field) err(`${path}[${j}].field`, 'is required');
      if (e.line !== undefined && !(Number.isInteger(e.line) && e.line > 0)) err(`${path}[${j}].line`, 'must be a positive integer');
    });
  };

  const nodeIds = new Set();
  graph.nodes.forEach((n, i) => {
    const p = `nodes[${i}]`;
    const m = SCOPED_ID.exec(n.id ?? '');
    if (!m) err(`${p}.id`, `"${n.id}" is not a scoped ID (<provider>:<native id>)`);
    else if (m[1] !== n.provider) err(`${p}.id`, `scope "${m[1]}" does not match provider "${n.provider}"`);
    if (nodeIds.has(n.id)) err(`${p}.id`, `duplicate "${n.id}"`);
    nodeIds.add(n.id);
    for (const f of ['type', 'typeLabel', 'name']) if (!n[f]) err(`${p}.${f}`, 'is required');
    if (!CATEGORIES.includes(n.category)) err(`${p}.category`, `must be one of ${CATEGORIES.join(', ')}`);
    if (!NODE_STATUS.includes(n.status)) err(`${p}.status`, `must be one of ${NODE_STATUS.join(', ')}`);
    checkEvidence(`${p}.evidence`, n.evidence, { required: n.status === 'resolved' });
  });

  const edgeIds = new Set();
  graph.edges.forEach((e, i) => {
    const p = `edges[${i}]`;
    if (!e.id) err(`${p}.id`, 'is required');
    else if (edgeIds.has(e.id)) err(`${p}.id`, `duplicate "${e.id}"`);
    edgeIds.add(e.id);
    if (!nodeIds.has(e.from)) err(`${p}.from`, `unknown node "${e.from}"`);
    if (!nodeIds.has(e.to)) err(`${p}.to`, `unknown node "${e.to}"`);
    if (e.from === e.to) err(p, 'self-links are not allowed');
    if (!e.kind) err(`${p}.kind`, 'is required');
    if (!DERIVATIONS.includes(e.derivation)) err(`${p}.derivation`, `must be one of ${DERIVATIONS.join(', ')}`);
    if (e.derivation === 'inferred' && !e.reason) err(`${p}.reason`, 'inferred links must say why they were inferred');
    checkEvidence(`${p}.evidence`, e.evidence, { required: true });
  });

  const groupIds = new Set();
  graph.groups.forEach((g, i) => {
    const p = `groups[${i}]`;
    if (!SCOPED_ID.test(g.id ?? '')) err(`${p}.id`, `"${g.id}" is not a scoped ID`);
    if (groupIds.has(g.id)) err(`${p}.id`, `duplicate "${g.id}"`);
    groupIds.add(g.id);
    if (!g.kind) err(`${p}.kind`, 'is required');
    if (!g.name) err(`${p}.name`, 'is required');
    if (!Array.isArray(g.members)) err(`${p}.members`, 'must be an array');
    else g.members.forEach((id, j) => { if (!nodeIds.has(id)) err(`${p}.members[${j}]`, `unknown node "${id}"`); });
  });

  return errors;
}

export function assertValidGraph(graph) {
  const errors = validateGraph(graph);
  if (errors.length) {
    const e = new Error(`Invalid SpartanAtlas graph:\n  - ${errors.join('\n  - ')}`);
    e.code = 'SPARTANATLAS_INVALID_GRAPH';
    e.problems = errors;
    throw e;
  }
  return graph;
}
