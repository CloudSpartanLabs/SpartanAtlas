// Governance analysis on a graph: role assignments that apply at or above a scope,
// the access matrix, role definitions joined to assignments, policy assignments with
// their compliance findings and exemptions, and locks per scope.
//
// Wording rule: this module reports what is assigned and where. It never says a
// principal "has access": deny assignments, conditions on an assignment, group
// membership and time-limited activation are not read, so the effective result is
// not known. Dates are compared with the inventory's own retrieval time, never
// with the clock of the machine that renders the report.

import { roleKey } from '../graph/governance.mjs';
import { profileOf, sectionKey } from '../providers/registry.mjs';
import { sectionPartial, joinSentences, FAILED_STATUSES } from './section-status.mjs';

const lower = (s) => String(s ?? '').toLowerCase();
const DAY = 24 * 60 * 60 * 1000;
export const EXPIRY_WARNING_DAYS = 30;

/** Caveat shown wherever assignments are listed for a scope. */
export const ACCESS_CAVEAT = 'Assigned at or above this scope. This is what is assigned, not what is effective: deny assignments, conditions on an assignment, group membership and time-limited activation are not read.';

/**
 * Whether role assignments were read. An empty list is "read, none returned" only
 * when the discovery record says so; otherwise it is "not read", which is not "none".
 */
export function permissionsRead(graph) {
  if (graph.permissions === undefined) return false;
  if (graph.permissions.length) return true;
  const status = graph.discovery?.sections?.[sectionKey(profileOf(graph), 'permissions')]?.status;
  return ['ok', 'empty'].includes(status);
}

/**
 * What discovery recorded for one part: role assignments ('permissions') or a part of
 * governance detail ('locks', 'policy-assignments', 'policy-exemptions', 'roles', ...).
 * @param list  the rows of that part in the graph, when it has them
 * @returns {{ status, message, failed, partial }}
 *   failed   the part was denied, unavailable or errored
 *   partial  it failed and rows of it were still read: the rows are not the whole answer
 */
export function partState(graph, part, list) {
  const profile = profileOf(graph);
  const key = part === 'permissions' ? sectionKey(profile, 'permissions') : profile.sections.find((s) => s.role === 'governance-detail' && s.part === part)?.key;
  const s = key ? graph.discovery?.sections?.[key] : null;
  const failed = Boolean(s) && FAILED_STATUSES.includes(s.status);
  return { status: s?.status ?? 'not-requested', message: s?.message ?? null, failed, partial: failed && (sectionPartial(s) || (Array.isArray(list) && list.length > 0)) };
}

/**
 * The sentence a per-scope answer needs about one part, or '' when the part was read in full.
 *   not read, failed      "Locks could not be read: <message>. That is not the same as no lock."
 *   not read, not asked   "Locks were not read (run discovery with ...). That is not the same as no lock."
 *   read in part          "Locks were only partly read: <message>. Others may exist."
 * @param o.read  whether the graph has rows for the part at all
 * @param o.hint  how to include the part; given only when it was not requested
 */
export function partStateNote(state, { read, what, none = 'none', hint = '' }) {
  if (!read) {
    if (state?.failed) return joinSentences([`${what} could not be read${state.message ? `: ${state.message}` : ''}`, `That is not the same as ${none}`]);
    return joinSentences([`${what} were not read${hint ? ` (${hint})` : ''}`, `That is not the same as ${none}`]);
  }
  if (state?.partial) return joinSentences([`${what} were only partly read${state.message ? `: ${state.message}` : ''}`, 'Others may exist']);
  return '';
}

/** When the inventory was retrieved, as a timestamp, or null when it does not say. */
export function retrievedTime(graph) {
  const at = graph.sources?.find?.((s) => s?.retrievedAt)?.retrievedAt;
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : t;
}

// ---------------------------------------------------------------- scopes

/**
 * Find what the user named: a resource (ID or name), a group (name or ID) or an
 * account (ID or name). Returns { target } or { problems }.
 * target: { kind: 'resource'|'group'|'account'|'management-group', id, name, node? }
 */
export function resolveScope(graph, text) {
  const want = lower(text);
  if (!want) return { problems: ['Name a resource, a group or an account.'] };
  const hits = [];
  for (const n of graph.nodes) {
    if (n.status === 'resolved' && (lower(n.id) === want || lower(n.nativeId) === want || lower(n.name) === want)) hits.push({ kind: 'resource', id: n.id, name: n.name, node: n.id, nativeId: n.nativeId, typeLabel: n.typeLabel });
  }
  for (const c of graph.containers ?? []) {
    const tail = lower(String(c.nativeId ?? '').split('/').pop());
    if (lower(c.id) === want || lower(c.nativeId) === want || lower(c.name) === want || (c.kind === 'account' && tail === want)) hits.push({ kind: c.kind, id: c.id, name: c.name, nativeId: c.nativeId });
  }
  const exact = hits.filter((h) => lower(h.id) === want || lower(h.nativeId) === want);
  const found = exact.length ? exact : hits;
  if (!found.length) return { problems: [`Nothing in this inventory has the ID or name "${text}".`] };
  if (found.length > 1) return { problems: [`${found.length} things are named "${text}". Give the full ID instead:\n  ${found.map((h) => h.nativeId ?? h.id).join('\n  ')}`] };
  return { target: found[0] };
}

/**
 * Lookups over one graph, built once and passed to the functions below when they
 * are called for many scopes (a details page, an explorer). Optional everywhere.
 */
export function governanceIndex(graph) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const containers = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const groupOf = new Map();
  for (const g of graph.groups ?? []) for (const m of g.members ?? []) groupOf.set(m, g.id);
  // A child resource (a subnet, a database) sits inside its parent resource.
  const parentOf = new Map();
  for (const e of graph.edges ?? []) {
    if (e.kind === 'parent' && !parentOf.has(e.from)) parentOf.set(e.from, e.to);
    else if (e.kind === 'contains' && !parentOf.has(e.to)) parentOf.set(e.to, e.from);
  }
  const accountByKey = new Map();
  for (const c of containers.values()) if (c.kind === 'account') accountByKey.set(lower(String(c.nativeId ?? '').split('/').pop()), c.id);
  const permsByScope = new Map();
  const rootPerms = [];
  for (const p of graph.permissions ?? []) {
    if (p.scope?.kind === 'root') { rootPerms.push(p); continue; }
    if (!permsByScope.has(p.scope?.id)) permsByScope.set(p.scope?.id, []);
    permsByScope.get(p.scope?.id).push(p);
  }
  const roles = new Map((graph.governance?.roles ?? []).map((r) => [r.id, r]));
  const complianceByNode = new Map();
  for (const f of graph.findings ?? []) {
    if (f.kind !== 'compliance' || f.node == null) continue;
    if (!complianceByNode.has(f.node)) complianceByNode.set(f.node, []);
    complianceByNode.get(f.node).push(f);
  }
  let overview = null;
  // Scopes with role assignments by lower-cased ID, built on first use (see scopesAbove).
  let permScopesByKey = null;
  const scopesByKey = () => {
    if (permScopesByKey) return permScopesByKey;
    permScopesByKey = new Map();
    let order = 0;
    for (const [scopeId, list] of permsByScope) {
      const entry = { scopeId, list, order: order++ };
      if (!scopeId) continue;
      const key = lower(scopeId);
      if (permScopesByKey.has(key)) permScopesByKey.get(key).push(entry); else permScopesByKey.set(key, [entry]);
    }
    return permScopesByKey;
  };
  return { nodes, containers, groupOf, parentOf, accountByKey, permsByScope, rootPerms, roles, complianceByNode, get overview() { overview ??= policyOverview(graph); return overview; }, get permScopesByKey() { return scopesByKey(); } };
}

/**
 * The scope levels that apply to a target, nearest first: the resource itself, its
 * group, its account, and every container above. Each: { id, kind, name, level }.
 * `level` 0 is the target itself.
 */
export function scopeChain(graph, target, index = governanceIndex(graph)) {
  const chain = [];
  const seen = new Set();
  let next = null;
  if (target.kind === 'resource') {
    const node = index.nodes.get(target.node ?? target.id);
    chain.push({ id: target.id, kind: 'resource', name: node?.name ?? target.name ?? null });
    seen.add(target.id);
    for (let id = index.parentOf.get(node?.id); id && !seen.has(id) && index.nodes.get(id)?.status === 'resolved'; id = index.parentOf.get(id)) {
      chain.push({ id, kind: 'resource', name: index.nodes.get(id).name ?? null });
      seen.add(id);
    }
    // Without the group as a container, the account is the next level that is known.
    next = index.groupOf.get(node?.id) ?? index.accountByKey.get(lower(node?.scope?.account)) ?? null;
    if (next && !index.containers.has(next)) next = index.accountByKey.get(lower(node?.scope?.account)) ?? null;
  } else {
    next = target.id;
  }
  for (let c = index.containers.get(next); c && !seen.has(c.id); c = index.containers.get(c.parent)) { chain.push({ id: c.id, kind: c.kind, name: c.name }); seen.add(c.id); }
  return chain.map((c, level) => ({ ...c, level }));
}

// ---------------------------------------------------------------- roles

/** The role definition a permission names, or null when role definitions were not read or do not include it. */
export function roleOf(graph, permission, index) {
  const key = roleKey(permission);
  if (!key) return null;
  return index ? index.roles.get(key) ?? null : (graph.governance?.roles ?? []).find((r) => r.id === key) ?? null;
}

/** Short facts about a role definition for a table cell: ['custom role', 'allows every action', ...]. Empty when nothing stands out or the role was not read. */
export function roleNotes(role) {
  if (!role) return [];
  return [role.custom === true && 'custom role', role.allowsEverything === true ? 'allows every action' : role.wildcard === true && 'has wildcard actions'].filter(Boolean);
}

// ---------------------------------------------------------------- access

const permissionRow = (graph, p, index) => {
  const role = roleOf(graph, p, index);
  return {
    permission: p.id,
    principal: { id: p.principal?.id ?? null, type: p.principal?.type ?? 'Unknown', name: p.principal?.name ?? null, node: p.principal?.node ?? null },
    role: p.role, roleId: p.roleId ?? null,
    roleDefinition: role ? { id: role.id, custom: role.custom, wildcard: role.wildcard, allowsEverything: role.allowsEverything } : null,
    evidence: p.evidence ?? [],
  };
};

/**
 * The scopes with role assignments whose ID is above the target's ID, as [scope ID, assignments],
 * in the order of index.permsByScope. Looked up by the IDs above the target rather than
 * by trying every scope: an estate has thousands of scopes and tens of thousands of targets.
 */
function scopesAbove(index, targetId) {
  if (!targetId) return [];
  if (!index.permScopesByKey) {
    // An index that was not built by governanceIndex: try every scope.
    return [...index.permsByScope].filter(([scopeId]) => isAbove(scopeId, targetId));
  }
  const found = [];
  for (const key of idsAbove(targetId)) for (const entry of index.permScopesByKey.get(key) ?? []) found.push(entry);
  return found.sort((a, b) => a.order - b.order).map((entry) => [entry.scopeId, entry.list]);
}

/**
 * Role assignments at or above a target, one entry per scope level, nearest first.
 * @returns {{ target, levels: [{ scope: {id, kind, name, level}, relation: 'direct'|'inherited', inheritedFrom: string|null, assignments: [...] }], total, read, caveat }}
 * `read` is false when the graph has no permissions section at all: the answer is then "not read", never "none".
 */
export function accessAt(graph, target, index = governanceIndex(graph)) {
  const chain = scopeChain(graph, target, index);
  // A root assignment applies to everything, whether or not the hierarchy was read.
  const root = index.rootPerms;
  const levels = chain.map((scope) => ({
    scope,
    relation: scope.level === 0 ? 'direct' : 'inherited',
    inheritedFrom: scope.level === 0 ? null : scope.name ?? scope.id,
    assignments: (index.permsByScope.get(scope.id) ?? []).map((p) => permissionRow(graph, p, index)),
  }));
  // A scope that is not a container of this graph (the hierarchy was not read) still
  // applies when its ID is a path prefix of the target's ID.
  const onChainIds = new Set(chain.map((c) => c.id));
  for (const [scopeId, list] of scopesAbove(index, target.id)) {
    if (onChainIds.has(scopeId)) continue;
    const scope = list[0].scope;
    levels.push({ scope: { id: scopeId, kind: scope.kind, name: scope.name ?? null, level: levels.length }, relation: 'inherited', inheritedFrom: scope.name ?? scope.nativeId ?? scopeId, assignments: list.map((p) => permissionRow(graph, p, index)) });
  }
  if (root.length) levels.push({ scope: { id: root[0].scope.id, kind: 'root', name: root[0].scope.name ?? null, level: levels.length }, relation: 'inherited', inheritedFrom: root[0].scope.name ?? 'root', assignments: root.map((p) => permissionRow(graph, p, index)) });
  return {
    target: { ...target },
    levels,
    total: levels.reduce((n, l) => n + l.assignments.length, 0),
    read: permissionsRead(graph),
    state: partState(graph, 'permissions', graph.permissions),
    caveat: ACCESS_CAVEAT,
  };
}

/**
 * Principal x scope x role: one row per role assignment, joined with its role
 * definition when that was read. Sorted by principal, then scope breadth, then role.
 */
export function accessMatrix(graph, { scopeOrder = ['root', 'management-group', 'account', 'group', 'resource', 'other'] } = {}) {
  const index = { roles: new Map((graph.governance?.roles ?? []).map((r) => [r.id, r])) };
  const order = (k) => { const i = scopeOrder.indexOf(k); return i < 0 ? scopeOrder.length : i; };
  return (graph.permissions ?? []).map((p) => {
    const role = roleOf(graph, p, index);
    return {
      principalId: p.principal?.id ?? '', principalName: p.principal?.name ?? null, principalType: p.principal?.type ?? 'Unknown', principalNode: p.principal?.node ?? null,
      scopeId: p.scope?.id ?? '', scopeNativeId: p.scope?.nativeId ?? null, scopeKind: p.scope?.kind ?? 'other', scopeName: p.scope?.name ?? null,
      role: p.role, roleId: p.roleId ?? null,
      custom: role ? role.custom : null, wildcard: role ? role.wildcard : null, allowsEverything: role ? role.allowsEverything : null,
      roleRead: Boolean(role),
      evidence: p.evidence ?? [],
    };
  }).sort((a, b) => lower(a.principalName ?? a.principalId).localeCompare(lower(b.principalName ?? b.principalId)) || lower(a.principalId).localeCompare(lower(b.principalId))
    || order(a.scopeKind) - order(b.scopeKind) || lower(a.scopeName).localeCompare(lower(b.scopeName)) || lower(a.role).localeCompare(lower(b.role)));
}

// ---------------------------------------------------------------- policy

/**
 * The state of an exemption's end date against the inventory's retrieval time:
 *   'unreadable'     the inventory has an end date that cannot be read as a date
 *   'no-expiry'      it has no end date
 *   'expired'        the end date is before the inventory was retrieved
 *   'expires-soon'   it ends within EXPIRY_WARNING_DAYS of the retrieval
 *   'active'         it ends later
 *   'unknown'        the inventory does not say when it was retrieved
 * `days` is whole days from retrieval to the end date (negative when expired).
 */
export function exemptionStatus(exemption, retrievedAt) {
  if (exemption?.expiryUnreadable) return { status: 'unreadable', days: null };
  if (!exemption?.expiresOn) return { status: 'no-expiry', days: null };
  const end = Date.parse(exemption.expiresOn);
  if (retrievedAt == null || Number.isNaN(end)) return { status: 'unknown', days: null };
  const days = Math.floor((end - retrievedAt) / DAY);
  return { status: end < retrievedAt ? 'expired' : days <= EXPIRY_WARNING_DAYS ? 'expires-soon' : 'active', days };
}

export const EXEMPTION_STATUS_TEXT = {
  unreadable: 'End date unreadable in the inventory, so not compared',
  'no-expiry': 'No end date',
  expired: 'Expired before the inventory was retrieved',
  'expires-soon': `Expires within ${EXPIRY_WARNING_DAYS} days of the retrieval`,
  active: 'In effect at the retrieval',
  unknown: 'Retrieval time not recorded, so not compared',
};

/**
 * Policy as assigned: one row per assignment with its definition, the non-compliant
 * states that name it, and its exemptions.
 * @returns {{ read, assignments: [...], initiatives: [...], exemptions: [...], unmatchedFindings: number }}
 * `read.assignments` etc. are false when that list is not in the graph.
 */
export function policyOverview(graph) {
  const pol = graph.governance?.policies ?? {};
  const at = retrievedTime(graph);
  const definitions = new Map((pol.definitions ?? []).map((d) => [d.id, d]));
  const compliance = (graph.findings ?? []).filter((f) => f.kind === 'compliance');
  const byAssignment = new Map();
  for (const f of compliance) {
    const key = f.assignment ?? null;
    if (!key) continue;
    if (!byAssignment.has(key)) byAssignment.set(key, []);
    byAssignment.get(key).push(f);
  }
  const exemptions = (pol.exemptions ?? []).map((x) => ({ ...x, ...exemptionStatus(x, at) }));
  const known = new Set();
  const assignments = (pol.assignments ?? []).map((a) => {
    const key = lower(a.nativeId);
    known.add(key);
    const findings = byAssignment.get(key) ?? [];
    const definition = a.definition ? definitions.get(a.definition) ?? null : null;
    return {
      ...a,
      definitionName: definition?.displayName ?? definition?.name ?? (a.definition ? a.definition.split('/').pop() : null),
      definitionRead: Boolean(definition),
      definitionDetail: definition,
      nonCompliant: findings.length,
      nonCompliantResources: new Set(findings.map((f) => lower(f.target ?? f.node))).size,
      findings: findings.map((f) => f.id),
      exemptions: exemptions.filter((x) => x.assignment === key).map((x) => x.id),
    };
  });
  return {
    read: { assignments: pol.assignments !== undefined, definitions: pol.definitions !== undefined, exemptions: pol.exemptions !== undefined },
    retrievedAt: at,
    assignments,
    definitions: [...definitions.values()].map((d) => ({ ...d, assignments: assignments.filter((a) => a.definition === d.id).length })),
    initiatives: [...definitions.values()].filter((d) => d.kind === 'initiative'),
    exemptions,
    // Non-compliant states whose assignment is not among the assignments read (read at another scope, or assignments not read).
    unmatchedFindings: compliance.filter((f) => !f.assignment || !known.has(f.assignment)).length,
  };
}

// ---------------------------------------------------------------- per scope

// A scope is above a target when the target's ID continues the scope's ID after a "/",
// whatever the letter case. A details page asks this for every scope against every
// resource, so the IDs above a target are worked out once per target and the lower-cased
// scope IDs are kept, instead of lower-casing both texts for every question.
const aboveCache = new Map(); // Map(target ID -> Set of lower-cased IDs above it), the last few targets
const loweredIds = new Map(); // Map(ID -> lower-cased ID)
const lowered = (id) => {
  let v = loweredIds.get(id);
  if (v === undefined) { if (loweredIds.size >= 200000) loweredIds.clear(); v = lower(id); loweredIds.set(id, v); }
  return v;
};
/** Every ID that is above this one by its path: the lower-cased ID cut before each "/". */
const idsAbove = (targetId) => {
  let set = aboveCache.get(targetId);
  if (set === undefined) {
    set = new Set();
    const text = lower(targetId);
    for (let i = text.indexOf('/'); i !== -1; i = text.indexOf('/', i + 1)) set.add(text.slice(0, i));
    if (aboveCache.size >= 64) aboveCache.delete(aboveCache.keys().next().value);
    aboveCache.set(targetId, set);
  }
  return set;
};
const isAbove = (scopeId, targetId) => Boolean(scopeId) && Boolean(targetId) && idsAbove(targetId).has(lowered(scopeId));
const onChain = (chain, scope) => chain.find((c) => c.id === scope?.id)
  ?? (scope?.kind === 'root' || isAbove(scope?.id, chain[0]?.id) ? { id: scope.id, kind: scope.kind, name: scope.name ?? null, level: chain.length } : null);

/**
 * Locks on a target or above it. A lock on a higher scope applies to everything inside.
 * @returns {{ read, locks: [{ ...lock, relation, inheritedFrom }] }}. `read` false: locks were not read, which is not "no lock".
 */
export function locksAt(graph, target, index = governanceIndex(graph)) {
  const chain = scopeChain(graph, target, index);
  const locks = (graph.governance?.locks ?? []).flatMap((l) => {
    const level = onChain(chain, l.scope);
    return level ? [{ ...l, relation: level.level === 0 ? 'direct' : 'inherited', inheritedFrom: level.level === 0 ? null : level.name ?? level.id, level: level.level }] : [];
  }).sort((a, b) => a.level - b.level || lower(a.name).localeCompare(lower(b.name)));
  // `state.partial`: locks were read for part of the scope only, so "none here" is not known.
  return { read: graph.governance?.locks !== undefined, state: partState(graph, 'locks', graph.governance?.locks), locks };
}

/**
 * Policy as it reaches a target: assignments and exemptions on it or above it, and
 * the non-compliant states reported for the resource itself.
 */
export function policyAt(graph, target, index = governanceIndex(graph)) {
  const chain = scopeChain(graph, target, index);
  const overview = index.overview;
  const reach = (list) => list.flatMap((x) => {
    const level = onChain(chain, x.scope);
    return level ? [{ ...x, relation: level.level === 0 ? 'direct' : 'inherited', inheritedFrom: level.level === 0 ? null : level.name ?? level.id, level: level.level }] : [];
  }).sort((a, b) => a.level - b.level || lower(a.displayName ?? a.name).localeCompare(lower(b.displayName ?? b.name)));
  // An assignment that names this scope in its excluded scopes does not apply to it.
  const ids = new Set(chain.map((c) => lower(String(c.id).replace(/^[a-z][a-z0-9-]*:/, ''))));
  const assignments = reach(overview.assignments).map((a) => ({ ...a, excluded: a.excludedScopes.some((s) => ids.has(lower(s))) }));
  const node = target.kind === 'resource' ? target.node ?? target.id : null;
  return {
    read: overview.read,
    state: { assignments: partState(graph, 'policy-assignments', graph.governance?.policies?.assignments), exemptions: partState(graph, 'policy-exemptions', graph.governance?.policies?.exemptions) },
    assignments,
    exemptions: reach(overview.exemptions),
    nonCompliant: node ? index.complianceByNode.get(node) ?? [] : [],
  };
}

/** Everything governance says about one scope, for a details panel or the `access` command. */
export function governanceAt(graph, target, index = governanceIndex(graph)) {
  return { target: { ...target }, chain: scopeChain(graph, target, index), access: accessAt(graph, target, index), locks: locksAt(graph, target, index), policy: policyAt(graph, target, index) };
}
