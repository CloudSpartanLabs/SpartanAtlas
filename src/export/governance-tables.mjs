// Export tables for governance detail: one per list, plus the access matrix.
//
// A table is left out when its list has no rows, as every optional table is. A list
// that was not read is therefore absent from the workbook. When the inventory
// records the part (read, denied, not requested), the Summary sheet's discovery
// rows say so; an inventory written before governance detail existed has neither
// the sheets nor the rows. Cells go through the same redaction as every other export cell, and
// the writers (CSV, XLSX) neutralise formula-leading characters.

import { kindLabel } from '../providers/registry.mjs';
import { accessMatrix, policyOverview, EXEMPTION_STATUS_TEXT } from '../analysis/access.mjs';

const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en');
const flag = (v) => (v === true ? 'yes' : v === false ? 'no' : 'not returned');
const number = (v) => (v == null ? '' : v);
const orNotReturned = (v) => (v == null ? 'not returned' : v);

/**
 * @param ctx   the export context of tables.mjs ({ graph, profile })
 * @param safe  the redacting cell writer of tables.mjs
 */
export function governanceTables(ctx, safe) {
  const { graph, profile } = ctx;
  const g = profile.governance;
  const gov = graph.governance ?? {};
  const kind = (k) => (k ? kindLabel(profile, k, { lowerCase: true }) : '');
  const scope = (s) => ({ scopeKind: kind(s?.kind), scopeName: safe(s?.name), scopeId: safe(s?.nativeId ?? s?.id), inInventory: s ? (s.node != null || s.container != null ? 'yes' : 'no') : '' });
  const scopeColumns = [
    { key: 'scopeKind', label: 'Scope kind', width: 18 },
    { key: 'scopeName', label: 'Scope name', width: 32 },
    { key: 'scopeId', label: 'Scope ID', width: 60 },
    { key: 'inInventory', label: 'Scope in this inventory', width: 14 },
  ];
  const o = policyOverview(graph);
  const assignmentName = new Map(o.assignments.map((a) => [String(a.nativeId).toLowerCase(), a.displayName ?? a.name]));

  const assignments = {
    name: 'Policy assignments',
    description: `Policies and ${g.initiatives} as assigned, with the non-compliant states reported for each. A count of 0 means none was reported in this inventory, not that everything was evaluated.`,
    columns: [
      { key: 'name', label: 'Assignment', width: 34 }, { key: 'assignmentId', label: 'Assignment name', width: 28 }, ...scopeColumns,
      { key: 'definition', label: 'Definition', width: 40 }, { key: 'definitionKind', label: 'Definition kind', width: 14 },
      { key: 'enforcement', label: 'Enforcement', width: 16 }, { key: 'excludedScopes', label: 'Excluded scopes', width: 50 },
      { key: 'nonCompliant', label: 'Non-compliant states', width: 12, type: 'number' }, { key: 'resources', label: 'Non-compliant resources', width: 12, type: 'number' },
      { key: 'exemptions', label: 'Exemptions', width: 10, type: 'number' }, { key: 'id', label: 'Assignment ID', width: 70 },
    ],
    rows: o.assignments.map((a) => ({
      name: safe(a.displayName ?? a.name), assignmentId: safe(a.name), ...scope(a.scope),
      definition: safe(a.definitionName), definitionKind: a.definitionKind === 'initiative' ? g.initiative : 'policy',
      enforcement: safe(a.enforcement ?? 'not returned'), excludedScopes: safe(a.excludedScopes.join('; ')),
      nonCompliant: a.nonCompliant, resources: a.nonCompliantResources, exemptions: a.exemptions.length, id: safe(a.nativeId),
    })).sort((a, b) => byText(a.scopeId, b.scopeId) || byText(a.name, b.name)),
  };

  const definitions = {
    name: 'Policy definitions',
    description: `Definitions and ${g.initiatives} that an assignment in this inventory names. Members is the number of policies in the ${g.initiative}.`,
    columns: [
      { key: 'name', label: 'Definition', width: 44 }, { key: 'definitionName', label: 'Definition name', width: 36 }, { key: 'kind', label: 'Kind', width: 12 },
      { key: 'origin', label: 'Origin', width: 12 }, { key: 'members', label: 'Members', width: 10, type: 'number' }, { key: 'effect', label: 'Effect', width: 16 },
      { key: 'effectIsDefault', label: 'Effect is a parameter default', width: 14 }, { key: 'assignments', label: 'Assignments', width: 12, type: 'number' },
      { key: 'definedAt', label: 'Defined at', width: 40 }, { key: 'id', label: 'Definition ID', width: 70 },
    ],
    rows: o.definitions.map((d) => ({
      name: safe(d.displayName ?? d.name), definitionName: safe(d.name), kind: d.kind === 'initiative' ? g.initiative : 'policy',
      origin: safe(d.origin ?? 'not returned'), members: number(d.memberCount), effect: safe(d.effect ?? (d.kind === 'initiative' ? '' : 'not returned')),
      effectIsDefault: d.kind === 'initiative' ? '' : flag(d.effectIsDefault), assignments: d.assignments,
      definedAt: safe(d.scope?.name ?? d.scope?.nativeId ?? ''), id: safe(d.nativeId),
    })).sort((a, b) => byText(a.kind, b.kind) || byText(a.name, b.name)),
  };

  const exemptions = {
    name: 'Policy exemptions',
    description: 'Exemptions from a policy assignment. State and days are measured from the time the inventory was retrieved, not from today.',
    columns: [
      { key: 'name', label: 'Exemption', width: 36 }, { key: 'exemptionName', label: 'Exemption name', width: 28 }, ...scopeColumns,
      { key: 'assignment', label: 'Assignment', width: 34 }, { key: 'category', label: 'Category', width: 12 }, { key: 'covers', label: 'Covers', width: 30 },
      { key: 'expiresOn', label: 'Ends', width: 22 }, { key: 'state', label: 'State at retrieval', width: 40 }, { key: 'days', label: 'Days from retrieval to end', width: 12, type: 'number' },
      { key: 'id', label: 'Exemption ID', width: 70 },
    ],
    rows: o.exemptions.map((x) => ({
      name: safe(x.displayName ?? x.name), exemptionName: safe(x.name), ...scope(x.scope),
      assignment: safe(x.assignment ? assignmentName.get(x.assignment) ?? x.assignment : 'not returned'), category: safe(x.category),
      covers: x.references.length ? safe(x.references.join('; ')) : 'whole assignment',
      expiresOn: x.expiresOn ?? (x.expiryUnreadable ? 'end date unreadable' : 'no end date'), state: EXEMPTION_STATUS_TEXT[x.status], days: number(x.days), id: safe(x.nativeId),
    })).sort((a, b) => byText(a.expiresOn, b.expiresOn) || byText(a.name, b.name)),
  };

  const posture = {
    name: 'Security score',
    description: `${g.postureNote}`,
    columns: [
      { key: 'account', label: profile.terms.Account, width: 34 }, { key: 'accountId', label: `${profile.terms.Account} ID`, width: 38 }, { key: 'score', label: 'Score', width: 18 },
      { key: 'current', label: 'Current', width: 12 }, { key: 'max', label: 'Maximum', width: 12 }, { key: 'percentage', label: 'Fraction as returned', width: 14 }, { key: 'weight', label: 'Weight', width: 10 },
    ],
    rows: (gov.posture ?? []).map((s) => ({
      account: safe(s.accountName ?? s.account), accountId: safe(s.account), score: safe(s.displayName ?? s.name),
      current: orNotReturned(s.current), max: orNotReturned(s.max), percentage: orNotReturned(s.percentage), weight: orNotReturned(s.weight),
    })).sort((a, b) => byText(a.account, b.account) || byText(a.score, b.score)),
  };

  const plans = {
    name: 'Security plans',
    description: `${g.plansNote}`,
    columns: [
      { key: 'account', label: profile.terms.Account, width: 34 }, { key: 'accountId', label: `${profile.terms.Account} ID`, width: 38 }, { key: 'plan', label: 'Existing plan', width: 28 },
      { key: 'tier', label: 'Tier', width: 12 }, { key: 'state', label: 'State', width: 22 }, { key: 'subPlan', label: 'Sub-plan', width: 24 },
    ],
    rows: (gov.plans ?? []).map((p) => ({
      account: safe(p.accountName ?? p.account), accountId: safe(p.account), plan: safe(p.name), tier: safe(p.tier ?? 'not returned'),
      state: p.on === true ? g.planOn : p.on === false ? g.planOff : 'not returned', subPlan: safe(p.subPlan),
    })).sort((a, b) => byText(a.account, b.account) || byText(a.plan, b.plan)),
  };

  const matrix = accessMatrix(graph, { scopeOrder: profile.permissions.scopeOrder });
  const assigned = new Map();
  for (const r of matrix) { const key = String(r.roleId ?? '').split('/').pop().toLowerCase(); if (key) assigned.set(key, (assigned.get(key) ?? 0) + 1); }
  const roles = {
    name: 'Role definitions',
    description: 'What each assigned role allows. Counts are of the entries in the definition: a wildcard entry covers many actions.',
    columns: [
      { key: 'role', label: 'Role', width: 34 }, { key: 'roleId', label: 'Role ID', width: 38 }, { key: 'custom', label: 'Custom role', width: 12 },
      { key: 'wildcard', label: 'Has wildcard actions', width: 12 }, { key: 'allowsEverything', label: 'Allows every action', width: 12 },
      { key: 'actions', label: 'Actions', width: 10 }, { key: 'notActions', label: 'Excluded actions', width: 10 },
      { key: 'dataActions', label: 'Data actions', width: 10 }, { key: 'notDataActions', label: 'Excluded data actions', width: 10 },
      { key: 'assignments', label: 'Assignments', width: 12, type: 'number' }, { key: 'listed', label: 'Actions listed', width: 60 },
    ],
    rows: (gov.roles ?? []).map((r) => ({
      role: safe(r.name), roleId: safe(r.id), custom: flag(r.custom), wildcard: flag(r.wildcard), allowsEverything: flag(r.allowsEverything),
      actions: orNotReturned(r.counts?.actions), notActions: orNotReturned(r.counts?.notActions), dataActions: orNotReturned(r.counts?.dataActions), notDataActions: orNotReturned(r.counts?.notDataActions),
      assignments: assigned.get(r.id) ?? 0, listed: r.actions ? safe([...r.actions, ...(r.dataActions ?? [])].join('; ')) : 'not listed (large role)',
    })).sort((a, b) => byText(a.role, b.role) || byText(a.roleId, b.roleId)),
  };

  const locks = {
    name: 'Locks',
    description: `${g.locksNote}`,
    columns: [
      { key: 'name', label: 'Lock', width: 30 }, ...scopeColumns, { key: 'level', label: 'Level', width: 18 }, { key: 'prevents', label: 'Prevents', width: 18 },
      { key: 'appliesTo', label: 'Applies to', width: 22 }, { key: 'id', label: 'Lock ID', width: 70 },
    ],
    rows: (gov.locks ?? []).map((l) => ({
      name: safe(l.name), ...scope(l.scope), level: safe(l.level ?? 'not returned'), prevents: l.prevents ? g.lockLevels[l.prevents] ?? l.prevents : '',
      appliesTo: l.scope?.kind === 'resource' ? 'this resource' : 'everything inside it', id: safe(l.nativeId),
    })).sort((a, b) => byText(a.scopeId, b.scopeId) || byText(a.name, b.name)),
  };

  // Only with governance detail: without it this would repeat the Role assignments sheet.
  const access = {
    name: 'Access matrix',
    description: 'Principal, scope and role, one row per role assignment, joined with its role definition. Assigned, not effective: deny rules, conditions, group membership and time-limited activation are not read.',
    columns: [
      { key: 'principalName', label: 'Principal name', width: 30 }, { key: 'principalId', label: 'Principal ID', width: 38 }, { key: 'principalType', label: 'Principal type', width: 18 },
      { key: 'scopeKind', label: 'Scope kind', width: 18 }, { key: 'scopeName', label: 'Scope name', width: 32 }, { key: 'scopeId', label: 'Scope ID', width: 60 },
      { key: 'role', label: 'Role', width: 34 }, { key: 'custom', label: 'Custom role', width: 12 }, { key: 'wildcard', label: 'Has wildcard actions', width: 12 }, { key: 'allowsEverything', label: 'Allows every action', width: 12 },
    ],
    rows: graph.governance ? matrix.map((r) => ({
      principalName: typeof r.principalName === 'string' ? r.principalName : '', principalId: safe(r.principalId), principalType: safe(r.principalType),
      scopeKind: kind(r.scopeKind), scopeName: safe(r.scopeName), scopeId: safe(r.scopeNativeId ?? r.scopeId),
      role: safe(r.role), custom: r.roleRead ? flag(r.custom) : 'role not read', wildcard: r.roleRead ? flag(r.wildcard) : 'role not read', allowsEverything: r.roleRead ? flag(r.allowsEverything) : 'role not read',
    })) : [],
  };

  return [assignments, definitions, exemptions, posture, plans, roles, locks, access];
}
