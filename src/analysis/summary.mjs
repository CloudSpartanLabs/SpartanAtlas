// Counts for an executive summary of one graph: how much there is, where it is,
// what was found, who has access, and what discovery could not read.
// Provider-neutral: it reads only the graph.

import { crossBoundaryLinks, accountName } from './trace.mjs';
import { childOnlyGroups, resourceCounts } from '../graph/child-records.mjs';
import { profileOf, defaultProfile, sectionOf, sectionKey } from '../providers/registry.mjs';
import { sectionPartial, partlyReadText, unreadAccountsText, joinSentences } from './section-status.mjs';

const lower = (v) => String(v ?? '').toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const SEVERITY_ORDER = ['high', 'medium', 'low', 'info'];
// Which roles are privileged and which scopes are broad is the provider's knowledge
// (profile.permissions). summarize() reads the profile of the graph it is given;
// these two are the default provider's lists, kept for callers that import them.
/** Roles that can change or grant access to everything under their scope (lower case). */
export const PRIVILEGED_ROLES = defaultProfile().permissions.privilegedRoles;
/** Scope kinds that cover a whole account or more. */
export const BROAD_SCOPE_KINDS = defaultProfile().permissions.broadScopeKinds;

/** First `n` rows of a counted list, plus one "Other" row for the rest when `other` is set. */
export function topN(list, n = 10, { other = false, label = 'Other' } = {}) {
  const rows = Array.isArray(list) ? list : [];
  if (!(n > 0) || rows.length <= n) return rows.slice();
  const head = rows.slice(0, n);
  if (other) head.push({ label, count: rows.slice(n).reduce((sum, r) => sum + (r.count ?? 0), 0), other: true, rows: rows.length - n });
  return head;
}

// Counted list, largest first, then by label.
function tally(items, keyOf, rowOf) {
  const rows = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!rows.has(key)) rows.set(key, { ...rowOf(item), count: 0 });
    rows.get(key).count++;
  }
  const label = (r) => lower(r.label ?? r.name ?? Object.values(r)[0]);
  return [...rows.values()].sort((a, b) => b.count - a.count || byText(label(a), label(b)));
}

// What each part of discovery is called, and what a report loses without it, comes
// from the provider profile (profile.sections).

const STATUS_TEXT = {
  ok: (s) => `Read${Number.isFinite(s.count) ? ` (${s.count})` : ''}.`,
  empty: () => 'Read. Nothing was returned.',
  denied: () => 'Not read: access was denied.',
  unavailable: () => 'Not available for this scope.',
  error: () => 'Not read: the request failed.',
  'not-requested': () => 'Not requested in this discovery run.',
};

function discoverySections(graph, profile) {
  const given = graph.discovery?.sections && typeof graph.discovery.sections === 'object' ? graph.discovery.sections : {};
  const names = [...new Set([...profile.sections.filter((p) => !p.optional).map((p) => p.key), ...Object.keys(given)])];
  const resourcesKey = sectionKey(profile, 'resources');
  return names.map((name) => {
    const s = given[name] ?? {};
    // A missing entry means "not requested", except that the resources were plainly read.
    const status = STATUS_TEXT[s.status] ? s.status : (name === resourcesKey && (graph.nodes ?? []).length ? 'ok' : 'not-requested');
    const info = sectionOf(profile, name) ?? { label: name, missing: 'This part is not included.' };
    const complete = status === 'ok' || status === 'empty';
    // A failure that still holds records was read in part: say so, and leave out the
    // sentence about what is missing without the part, because rows of it are shown.
    const partial = sectionPartial({ ...s, status });
    const row = {
      name, label: info.label, status,
      count: Number.isFinite(s.count) ? s.count : null,
      message: s.message ?? null,
      complete,
      partial,
      text: joinSentences([partial ? partlyReadText(s) : STATUS_TEXT[status](s), s.message, unreadAccountsText(s, profile), complete || partial ? null : info.missing]),
    };
    return row;
  });
}

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/**
 * @param graph
 * @param {{ top?: number }} opts  top: how many "top affected resources" to list (default 10)
 * @returns see the description at the end of this file
 */
export function summarize(graph, { top = 10, profile: given } = {}) {
  const profile = profileOf(given ?? graph);
  const nodes = graph.nodes ?? [];
  const edges = graph.edges ?? [];
  const groups = graph.groups ?? [];
  const containers = graph.containers ?? [];
  const findings = graph.findings ?? [];
  const permissions = graph.permissions ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const resolved = nodes.filter((n) => n.status === 'resolved');
  const source = graph.sources?.[0] ?? {};

  // ---- Where things are -----------------------------------------------------------
  const byAccount = tally(resolved.filter((n) => n.scope?.account), (n) => lower(n.scope.account), (n) => ({ id: n.scope.account, name: accountName(graph, n.scope.account) }));
  const byGroup = groups.map((g) => ({
    id: g.id, name: g.name, account: g.account ?? null, accountName: accountName(graph, g.account),
    count: (g.members ?? []).filter((m) => byId.get(m)?.status === 'resolved').length,
  })).sort((a, b) => b.count - a.count || byText(lower(a.name), lower(b.name)));
  // A group that holds child records only has no resources of its own, but it is not empty.
  const childOnly = childOnlyGroups(graph);
  const childOnlyIds = new Set(childOnly.map((x) => x.group.id));
  // Nor is a group whose resources were not read (the adapter says so with `notRead`).
  const unread = new Map(groups.filter((g) => typeof g.notRead === 'string' && g.notRead).map((g) => [g.id, g.notRead]));
  const emptyGroups = byGroup.filter((g) => g.count === 0 && !childOnlyIds.has(g.id) && !unread.has(g.id));
  const unreadGroups = byGroup.filter((g) => g.count === 0 && !childOnlyIds.has(g.id) && unread.has(g.id));

  // ---- Findings -------------------------------------------------------------------
  const bySeverity = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0]));
  for (const f of findings) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
  const byCertainty = { reported: 0, potential: 0 };
  for (const f of findings) byCertainty[f.certainty] = (byCertainty[f.certainty] ?? 0) + 1;
  const perNode = new Map();
  for (const f of findings) {
    if (f.node == null || !byId.has(f.node)) continue;
    if (!perNode.has(f.node)) perNode.set(f.node, { count: 0, bySeverity: Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0])) });
    const row = perNode.get(f.node); row.count++; row.bySeverity[f.severity] = (row.bySeverity[f.severity] ?? 0) + 1;
  }
  const rank = (row) => SEVERITY_ORDER.map((s) => row.bySeverity[s] ?? 0);
  const topResources = [...perNode].map(([id, row]) => {
    const n = byId.get(id);
    return { node: id, name: n.name, typeLabel: n.typeLabel, group: n.scope?.group ?? null, count: row.count, highest: SEVERITY_ORDER.find((s) => row.bySeverity[s] > 0) ?? null, bySeverity: row.bySeverity };
  }).sort((a, b) => {
    // Most severe first: more high findings, then more medium, and so on.
    const ra = rank(a); const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
    return byText(lower(a.name), lower(b.name)) || byText(a.node, b.node);
  });

  // ---- Permissions ----------------------------------------------------------------
  const privilegedBroad = permissions.filter((p) => profile.permissions.privilegedRoles.includes(lower(p.role)) && profile.permissions.broadScopeKinds.includes(p.scope?.kind));

  // ---- Links ----------------------------------------------------------------------
  const cross = crossBoundaryLinks(graph);
  const summaries = graph.discovery?.summaries ?? {};
  const policy = summaries.policy && typeof summaries.policy === 'object' ? (() => {
    const p = summaries.policy;
    const total = ['compliant', 'nonCompliant', 'exempt', 'other'].reduce((sum, k) => sum + (Number(p[k]) || 0), 0);
    return { compliant: Number(p.compliant) || 0, nonCompliant: Number(p.nonCompliant) || 0, exempt: Number(p.exempt) || 0, other: Number(p.other) || 0, total, compliantPercent: percent(Number(p.compliant) || 0, total) };
  })() : null;
  const security = summaries.security && typeof summaries.security === 'object' ? (() => {
    const s = summaries.security;
    const healthy = Number(s.healthy) || 0; const unhealthy = Number(s.unhealthy) || 0; const notApplicable = Number(s.notApplicable) || 0;
    return { healthy, unhealthy, notApplicable, total: healthy + unhealthy + notApplicable, healthyPercent: percent(healthy, healthy + unhealthy) };
  })() : null;
  const sections = discoverySections(graph, profile);

  return {
    source: { provider: source.provider ?? null, path: source.path ?? null, retrievedAt: source.retrievedAt ?? null },
    // `count` is the number of resources, as every command states it. `childRecords` (parts of a resource: record sets, instances) are inside `resolved`, not inside `count`; the key is present only when there are some.
    resources: { total: nodes.length, count: resourceCounts(graph).resources, resolved: resolved.length, unresolved: nodes.length - resolved.length, ...(resolved.some((n) => n.details?.childRecord) ? { childRecords: resolved.filter((n) => n.details?.childRecord).length } : {}) },
    links: {
      total: edges.length,
      reference: edges.filter((e) => e.derivation === 'reference').length,
      inferred: edges.filter((e) => e.derivation === 'inferred').length,
      toUnresolved: edges.filter((e) => byId.get(e.from)?.status === 'unresolved' || byId.get(e.to)?.status === 'unresolved').length,
      crossGroup: cross.crossGroup.length,
      crossAccount: cross.crossAccount.length,
      crossGroupUnresolved: cross.unresolved.crossGroup.length,
      crossAccountUnresolved: cross.unresolved.crossAccount.length,
    },
    byCategory: tally(resolved, (n) => n.category, (n) => ({ category: n.category })),
    byType: tally(resolved, (n) => n.type, (n) => ({ type: n.type, label: n.typeLabel, category: n.category })),
    byRegion: tally(resolved, (n) => lower(n.scope?.region) || '', (n) => ({ region: n.scope?.region ?? null })),
    byAccount,
    byGroup,
    containers: {
      [profile.keys.containerCount]: containers.filter((c) => c.kind === 'management-group').length,
      accounts: containers.length ? containers.filter((c) => c.kind === 'account').length : byAccount.length,
      groups: groups.length,
      emptyGroups: emptyGroups.length,
      emptyGroupNames: emptyGroups.map((g) => g.name),
      ...(unreadGroups.length ? { unreadGroups: unreadGroups.map((g) => ({ name: g.name, reason: unread.get(g.id) })) } : {}),
      ...(childOnly.length ? { childOnlyGroups: childOnly.map((x) => ({ name: x.group.name, childRecords: x.childRecords })) } : {}),
    },
    findings: {
      total: findings.length,
      bySeverity,
      bySource: tally(findings, (f) => f.source, (f) => ({ source: f.source })),
      byKind: tally(findings, (f) => f.kind, (f) => ({ kind: f.kind })),
      byCertainty,
      resourcesAffected: perNode.size,
      withoutResource: findings.filter((f) => f.node == null || !byId.has(f.node)).length,
      topResources: topN(topResources, top),
    },
    permissions: {
      total: permissions.length,
      principals: new Set(permissions.map((p) => lower(p.principal?.id))).size,
      byRole: tally(permissions, (p) => lower(p.role), (p) => ({ role: p.role })),
      byPrincipalType: tally(permissions, (p) => lower(p.principal?.type), (p) => ({ principalType: p.principal?.type ?? 'Unknown' })),
      byScopeKind: tally(permissions, (p) => p.scope?.kind ?? 'other', (p) => ({ scopeKind: p.scope?.kind ?? 'other' })),
      privilegedBroad: privilegedBroad.length,
    },
    discovery: {
      sections,
      missing: sections.filter((s) => !s.complete),
      complete: sections.every((s) => s.complete),
      policy,
      security,
    },
  };
}

// Result of summarize(graph):
//   source       { provider, path, retrievedAt }
//   resources    { total, resolved, unresolved }
//   links        { total, reference, inferred, toUnresolved, crossGroup, crossAccount, crossGroupUnresolved, crossAccountUnresolved }
//                crossGroup / crossAccount count links between two known resources; the *Unresolved counts are links with an end outside the inventory.
//   byCategory   [{ category, count }]            resolved resources only, largest first (as are all lists below)
//   byType       [{ type, label, category, count }]
//   byRegion     [{ region, count }]
//   byAccount    [{ id, name, count }]            name from the graph's containers, else the ID
//   byGroup      [{ id, name, account, accountName, count }]   includes empty groups
//   containers   { <profile.keys.containerCount>, accounts, groups, emptyGroups, emptyGroupNames }
//   findings     { total, bySeverity: { high, medium, low, info }, bySource: [{ source, count }], byKind: [{ kind, count }],
//                  byCertainty: { reported, potential }, resourcesAffected, withoutResource,
//                  topResources: [{ node, name, typeLabel, group, count, highest, bySeverity }] }
//   permissions  { total, principals, byRole: [{ role, count }], byPrincipalType: [{ principalType, count }],
//                  byScopeKind: [{ scopeKind, count }], privilegedBroad }
//   discovery    { sections: [{ name, label, status, count, message, complete, text }], missing: [same rows, not complete], complete,
//                  policy: null | { compliant, nonCompliant, exempt, other, total, compliantPercent },
//                  security: null | { healthy, unhealthy, notApplicable, total, healthyPercent } }
