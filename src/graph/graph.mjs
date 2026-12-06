// SpartanAtlas provider-neutral graph (format spartanatlas.graph/v1).
// See schemas/spartanatlas-graph.schema.json for the documented shape.
// The graph knows nothing about Azure discovery or about the renderer.

export const GRAPH_FORMAT = 'spartanatlas.graph/v1';
export const NODE_STATUS = ['resolved', 'unresolved'];
export const DERIVATIONS = ['reference', 'inferred'];
// Optional, finer classification of a link, alongside `derivation` (which stays as it was):
//   'explicit'               a field holds the other resource's own identifier       (derivation: reference)
//   'unresolved'             the same, but the named resource is not in the inventory  (derivation: reference)
//   'runtime-observed'       an optional runtime record names both ends               (derivation: reference)
//   'configuration-derived'  a setting names the other resource by something other than
//                            its identifier: a host name, an address, an object ID     (derivation: inferred)
//   'inferred'               nothing names the link; `reason` says how it was derived  (derivation: inferred)
export const LINK_BASES = ['explicit', 'configuration-derived', 'runtime-observed', 'inferred', 'unresolved'];
export const LINK_CONFIDENCES = ['high', 'medium', 'low'];
/** How each class is worded where a link is listed. */
export const LINK_BASIS_TEXT = { explicit: 'Explicit', 'configuration-derived': 'Derived from configuration', 'runtime-observed': 'Observed at run time', inferred: 'Inferred', unresolved: 'Unresolved' };
const BASIS_DERIVATION = { explicit: 'reference', unresolved: 'reference', 'runtime-observed': 'inferred', 'configuration-derived': 'inferred', inferred: 'inferred' };

/** The basis of a link, for graphs written before the field existed too. */
export function linkBasis(edge, nodeStatus = () => 'resolved') {
  if (LINK_BASES.includes(edge?.basis)) return edge.basis;
  if (edge?.derivation === 'inferred') return 'inferred';
  return nodeStatus(edge?.to) === 'unresolved' || nodeStatus(edge?.from) === 'unresolved' ? 'unresolved' : 'explicit';
}
export const CONTAINER_KINDS = ['management-group', 'account', 'group'];
/** Optional on a node: the part it plays in a network, in provider-neutral words. A provider profile supplies it by type when a node has none. */
export const NODE_ROLES = ['network', 'subnet', 'public-address', 'gateway', 'connectivity', 'connectivity-detail'];
export const FINDING_KINDS = ['recommendation', 'compliance', 'security', 'exposure', 'unused', 'permission', 'user-rule'];
export const SEVERITIES = ['high', 'medium', 'low', 'info'];
// 'reported': a provider service (Advisor, Policy, Defender for Cloud) said so.
// 'potential': SpartanAtlas read it from configuration; it may be intended.
export const CERTAINTIES = ['reported', 'potential'];
export const GOVERNANCE_DEFINITION_KINDS = ['policy', 'initiative'];
// 'actual': what the provider's billing data says was charged for the period.
// 'amortized': the same, with up-front purchases (reservations, savings plans) spread over the time they cover.
export const COST_KINDS = ['actual', 'amortized'];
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
      if (e.value !== undefined && typeof e.value !== 'string') err(`${path}[${j}].value`, 'must be a string');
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
    if (n.role !== undefined && !NODE_ROLES.includes(n.role)) err(`${p}.role`, `must be one of ${NODE_ROLES.join(', ')}`);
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
    if (e.basis !== undefined) {
      if (!LINK_BASES.includes(e.basis)) err(`${p}.basis`, `must be one of ${LINK_BASES.join(', ')}`);
      else if (DERIVATIONS.includes(e.derivation) && BASIS_DERIVATION[e.basis] !== e.derivation) err(`${p}.basis`, `"${e.basis}" goes with derivation "${BASIS_DERIVATION[e.basis]}", not "${e.derivation}"`);
    }
    if (e.confidence !== undefined && !LINK_CONFIDENCES.includes(e.confidence)) err(`${p}.confidence`, `must be one of ${LINK_CONFIDENCES.join(', ')}`);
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

  // Optional sections. A graph without them is still valid.
  const containerIds = new Set();
  (graph.containers ?? []).forEach((c, i) => {
    const p = `containers[${i}]`;
    if (!SCOPED_ID.test(c.id ?? '')) err(`${p}.id`, `"${c.id}" is not a scoped ID`);
    if (containerIds.has(c.id)) err(`${p}.id`, `duplicate "${c.id}"`);
    containerIds.add(c.id);
    if (!CONTAINER_KINDS.includes(c.kind)) err(`${p}.kind`, `must be one of ${CONTAINER_KINDS.join(', ')}`);
    if (!c.name) err(`${p}.name`, 'is required');
  });
  (graph.containers ?? []).forEach((c, i) => {
    if (c.parent != null && !containerIds.has(c.parent)) err(`containers[${i}].parent`, `unknown container "${c.parent}"`);
  });
  if (graph.findings !== undefined && !Array.isArray(graph.findings)) err('findings', 'must be an array');
  const findingIds = new Set();
  (Array.isArray(graph.findings) ? graph.findings : []).forEach((f, i) => {
    const p = `findings[${i}]`;
    if (!f.id) err(`${p}.id`, 'is required');
    else if (findingIds.has(f.id)) err(`${p}.id`, `duplicate "${f.id}"`);
    findingIds.add(f.id);
    if (f.node != null && !nodeIds.has(f.node)) err(`${p}.node`, `unknown node "${f.node}"`);
    if (!f.source) err(`${p}.source`, 'is required');
    if (!FINDING_KINDS.includes(f.kind)) err(`${p}.kind`, `must be one of ${FINDING_KINDS.join(', ')}`);
    if (!SEVERITIES.includes(f.severity)) err(`${p}.severity`, `must be one of ${SEVERITIES.join(', ')}`);
    if (!CERTAINTIES.includes(f.certainty)) err(`${p}.certainty`, `must be one of ${CERTAINTIES.join(', ')}`);
    if (!f.title) err(`${p}.title`, 'is required');
    checkEvidence(`${p}.evidence`, f.evidence, { required: true });
  });
  if (graph.permissions !== undefined && !Array.isArray(graph.permissions)) err('permissions', 'must be an array');
  (Array.isArray(graph.permissions) ? graph.permissions : []).forEach((x, i) => {
    const p = `permissions[${i}]`;
    if (!x.id) err(`${p}.id`, 'is required');
    if (!x.principal?.id) err(`${p}.principal.id`, 'is required');
    if (x.principal?.node != null && !nodeIds.has(x.principal.node)) err(`${p}.principal.node`, `unknown node "${x.principal.node}"`);
    if (x.principal?.name !== undefined && (typeof x.principal.name !== 'string' || !x.principal.name.trim())) err(`${p}.principal.name`, 'must be a non-empty string when present');
    if (!x.role) err(`${p}.role`, 'is required');
    if (!x.scope?.id) err(`${p}.scope.id`, 'is required');
    if (x.scope?.node != null && !nodeIds.has(x.scope.node)) err(`${p}.scope.node`, `unknown node "${x.scope.node}"`);
    checkEvidence(`${p}.evidence`, x.evidence, { required: true });
  });

  // Optional: what the provider billed for a period. Amounts are kept per currency
  // and are never added across currencies.
  if (graph.costs !== undefined) {
    const c = graph.costs;
    if (!c || typeof c !== 'object' || Array.isArray(c)) err('costs', 'must be an object');
    else {
      if (!COST_KINDS.includes(c.kind)) err('costs.kind', `must be one of ${COST_KINDS.join(', ')}`);
      if (c.period != null && typeof c.period !== 'object') err('costs.period', 'must be an object');
      for (const key of ['accounts', 'items']) if (!Array.isArray(c[key])) err(`costs.${key}`, 'must be an array');
      const money = (p, x, amountKey) => {
        if (typeof x?.[amountKey] !== 'number' || !Number.isFinite(x[amountKey])) err(`${p}.${amountKey}`, 'must be a finite number');
        if (typeof x?.currency !== 'string' || !x.currency) err(`${p}.currency`, 'is required');
      };
      (Array.isArray(c.accounts) ? c.accounts : []).forEach((a, i) => {
        const p = `costs.accounts[${i}]`;
        if (!a?.account) err(`${p}.account`, 'is required');
        money(p, a, 'total');
        if (a?.scope !== undefined && !['account', 'group'].includes(a.scope)) err(`${p}.scope`, 'must be account or group');
        if (a?.scope === 'group' && !a.group) err(`${p}.group`, 'is required when scope is group');
        checkEvidence(`${p}.evidence`, a?.evidence, { required: false });
      });
      if (c.history !== undefined && !Array.isArray(c.history)) err('costs.history', 'must be an array');
      (Array.isArray(c.history) ? c.history : []).forEach((h, i) => {
        const p = `costs.history[${i}]`;
        if (!h?.account) err(`${p}.account`, 'is required');
        for (const key of ['from', 'to']) if (typeof h?.[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(h[key])) err(`${p}.${key}`, 'must be a date (YYYY-MM-DD)');
        money(p, h, 'total');
        if (h?.scope !== undefined && !['account', 'group'].includes(h.scope)) err(`${p}.scope`, 'must be account or group');
        if (h?.scope === 'group' && !h.group) err(`${p}.group`, 'is required when scope is group');
        checkEvidence(`${p}.evidence`, h?.evidence, { required: false });
      });
      (Array.isArray(c.items) ? c.items : []).forEach((x, i) => {
        const p = `costs.items[${i}]`;
        if (x?.node != null && !nodeIds.has(x.node)) err(`${p}.node`, `unknown node "${x.node}"`);
        if (!x?.target) err(`${p}.target`, 'is required');
        money(p, x, 'amount');
        checkEvidence(`${p}.evidence`, x?.evidence, { required: true });
      });
    }
  }

  // Optional: governance detail (policies, security posture, plans, role definitions, locks).
  // A list that was not read is absent; a target outside the graph has node and container null.
  if (graph.governance !== undefined) {
    const g = graph.governance;
    if (!g || typeof g !== 'object' || Array.isArray(g)) err('governance', 'must be an object');
    else {
      const each = (path, list, check) => {
        if (list === undefined) return;
        if (!Array.isArray(list)) { err(path, 'must be an array'); return; }
        list.forEach((x, i) => {
          const p = `${path}[${i}]`;
          if (!x || typeof x !== 'object') { err(p, 'must be an object'); return; }
          check(p, x);
          checkEvidence(`${p}.evidence`, x.evidence, { required: false });
        });
      };
      const scope = (p, s, required = true) => {
        if (s == null) { if (required) err(`${p}.scope`, 'is required'); return; }
        if (!s.id) err(`${p}.scope.id`, 'is required');
        if (s.node != null && !nodeIds.has(s.node)) err(`${p}.scope.node`, `unknown node "${s.node}"`);
        if (s.container != null && !containerIds.has(s.container)) err(`${p}.scope.container`, `unknown container "${s.container}"`);
      };
      const numberOrNull = (p, x, keys) => { for (const k of keys) if (x[k] != null && !(typeof x[k] === 'number' && Number.isFinite(x[k]))) err(`${p}.${k}`, 'must be a number or null'); };
      const pol = g.policies;
      if (pol !== undefined && (!pol || typeof pol !== 'object' || Array.isArray(pol))) err('governance.policies', 'must be an object');
      each('governance.policies.assignments', pol?.assignments, (p, x) => { if (!x.id) err(`${p}.id`, 'is required'); scope(p, x.scope); });
      each('governance.policies.definitions', pol?.definitions, (p, x) => { if (!x.id) err(`${p}.id`, 'is required'); if (!GOVERNANCE_DEFINITION_KINDS.includes(x.kind)) err(`${p}.kind`, `must be one of ${GOVERNANCE_DEFINITION_KINDS.join(', ')}`); scope(p, x.scope, false); });
      each('governance.policies.exemptions', pol?.exemptions, (p, x) => { if (!x.id) err(`${p}.id`, 'is required'); scope(p, x.scope); if (x.expiresOn != null && Number.isNaN(Date.parse(x.expiresOn))) err(`${p}.expiresOn`, 'must be a date or null'); });
      each('governance.posture', g.posture, (p, x) => { if (!x.account) err(`${p}.account`, 'is required'); numberOrNull(p, x, ['current', 'max', 'percentage']); });
      each('governance.plans', g.plans, (p, x) => { if (!x.account) err(`${p}.account`, 'is required'); if (!x.name) err(`${p}.name`, 'is required'); });
      each('governance.roles', g.roles, (p, x) => { if (!x.id) err(`${p}.id`, 'is required'); if (!x.name) err(`${p}.name`, 'is required'); });
      each('governance.locks', g.locks, (p, x) => { if (!x.id) err(`${p}.id`, 'is required'); scope(p, x.scope); });
    }
  }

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
