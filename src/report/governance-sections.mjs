// Governance detail in the reports: recommendations by category, policy as assigned,
// security posture and plans, role definitions, access at or above each scope, the
// access matrix and locks.
//
// Wording rules kept here:
//   - a part that was not requested or could not be read says so; it never reads as
//     empty, zero or clean
//   - a number the provider did not return is "not returned", never 0
//   - a plan is stated as it exists; nothing here recommends turning one on
//   - role assignments are "assigned at or above this scope": what is effective is
//     not known, because deny rules and conditions are not read
//   - dates are compared with the inventory's retrieval time, never with today's date

import { esc, section, table, plural, severityBadge } from './shell.mjs';
import { principalCell } from './principal.mjs';
import { profileOf, kindLabel, sectionKeys, sectionOf, discoveryHint } from '../providers/registry.mjs';
import { accessAt, accessMatrix, policyOverview, governanceAt, governanceIndex, partStateNote, permissionsRead, roleNotes, ACCESS_CAVEAT, EXEMPTION_STATUS_TEXT } from '../analysis/access.mjs';

export const MATRIX_CAP = 60;
export const ROW_CAP = 100;
const FAILED = ['denied', 'error', 'unavailable'];
const SEVERITIES = ['high', 'medium', 'low', 'info'];
const CATEGORY_KEYS = ['cost', 'security', 'reliability', 'performance', 'operational-excellence'];
const NOT_RETURNED = '<span class="muted">not returned</span>';
const NOT_READ = '<span class="muted">not read</span>';
const dash = '<span class="muted">—</span>';

const more = (total, shown, what) => (total > shown ? `<p class="note">Showing the first ${shown} of ${total} ${what}: ${total - shown} more in the export (Excel and CSV list every row).</p>` : '');
const numberCell = (v) => (v == null ? NOT_RETURNED : esc(String(v)));
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : NOT_RETURNED);
const scopeCell = (scope, profile) => {
  if (!scope) return dash;
  const known = scope.node != null || scope.container != null;
  return `${esc(scope.name ?? scope.nativeId ?? scope.id)}<div class="muted small">${esc(kindLabel(profile, scope.kind))}${known ? '' : ' · not in this inventory'}</div>`;
};
const dateText = (iso) => (iso ? String(iso).slice(0, 10) : '');

/** The discovery section that carries one part of the governance detail: { key, label, status, message, count } (status 'not-requested' when absent). */
export function detailPart(graph, profile, part) {
  const key = sectionKeys(profile, 'governance-detail').find((k) => sectionOf(profile, k)?.part === part) ?? null;
  const s = key ? graph.discovery?.sections?.[key] : null;
  return { key, label: (key && sectionOf(profile, key)?.label) || part, status: s?.status ?? 'not-requested', message: s?.message ?? null, count: s?.count };
}

/**
 * What to say above a list, and whether to show the list at all.
 * `list` undefined means the graph does not have it: the reader is told why, and no
 * empty table is drawn.
 */
function partNote(graph, profile, part, list) {
  const p = detailPart(graph, profile, part);
  const present = list !== undefined;
  if (FAILED.includes(p.status)) {
    return {
      show: present && list.length > 0,
      note: `<p class="callout warn"><strong>${esc(p.label)} ${present && list.length ? 'could only be read in part' : 'could not be read'}.</strong> ${esc(p.message ?? p.status)}${present && list.length ? ' The rows below are what was read; others may exist.' : ' This is not the same as none.'}</p>`,
    };
  }
  if (!present && ['ok', 'empty'].includes(p.status)) {
    // The discovery record and the lists disagree: say exactly that, and draw nothing.
    return { show: false, note: `<p class="callout warn">${esc(p.label)}: the inventory records this part as read, but holds no list for it, so nothing is shown.</p>` };
  }
  if (!present) {
    return { show: false, note: `<p class="callout">${esc(p.label)}: not requested, so not shown. This is not the same as none. ${p.key ? discoveryHint(profile, p.key, { html: true }) : ''}</p>` };
  }
  return { show: true, note: '' };
}

const panel = (html) => `<div class="panel long">${html}</div>`;
const block = (heading, state, html) => `<h3>${esc(heading)}</h3>${state.note}${state.show ? html : ''}`;

// ---------------------------------------------------------------- recommendations

function recommendationsHtml(graph, profile) {
  const g = profile.governance;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const where = (f) => {
    const n = f.node != null ? byId.get(f.node) : null;
    return n ? `${esc(n.name)}<span class="muted small"> · ${esc(n.typeLabel)} · ${esc(n.scope.group ?? '—')}</span>` : f.target ? `<code>${esc(f.target)}</code>` : dash;
  };
  const all = (graph.findings ?? []).filter((f) => f.kind === 'recommendation' && f.certainty === 'reported');
  const read = ['ok', 'empty'].includes(graph.discovery?.sections?.[g.recommendationSection]?.status) || all.length > 0;
  if (!read) return `<p class="callout">Recommendations from ${esc(g.recommendationService)} were not read, so no category below is shown. This is not the same as no recommendations.</p>`;
  const tables = CATEGORY_KEYS.map((key) => {
    const list = all.filter((f) => f.categoryKey === key).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || String(a.title).localeCompare(String(b.title)));
    const rows = list.slice(0, ROW_CAP).map((f) => [severityBadge(f.severity), `${esc(f.title)}${f.detail ? `<div class="muted small">${esc(f.detail)}</div>` : ''}`, where(f)]);
    return `<h3>${esc(g.categoryLabels[key] ?? key)} <span class="muted small">${list.length}</span></h3>${panel(table(rows, { head: ['Severity', 'Recommendation', 'Where'], cols: ['12%', '52%', '36%'], empty: `No ${(g.categoryLabels[key] ?? key).toLowerCase()} recommendation was returned.` }))}${more(list.length, ROW_CAP, 'recommendations')}`;
  });
  const other = all.filter((f) => !CATEGORY_KEYS.includes(f.categoryKey));
  return `<p class="note">Each recommendation is what ${esc(g.recommendationService)} reported, grouped by its own category. SpartanAtlas did not assess any of them.</p>${tables.join('\n')}${other.length ? `<p class="note">${plural(other.length, 'recommendation')} carried no category this report knows and ${other.length === 1 ? 'is' : 'are'} listed with the reported findings above.</p>` : ''}`;
}

// ---------------------------------------------------------------- policy

function policyHtml(graph, profile) {
  const g = profile.governance;
  const pol = graph.governance?.policies ?? {};
  const o = policyOverview(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const enforcement = (a) => (a.enforced === true ? g.enforced : a.enforced === false ? g.notEnforced : NOT_RETURNED);

  const aState = partNote(graph, profile, 'policy-assignments', pol.assignments);
  const assignmentRows = o.assignments.map((a) => [
    `${esc(a.displayName ?? a.name)}<div class="muted small">${esc(a.name)}</div>`,
    scopeCell(a.scope, profile),
    `${esc(a.definitionName ?? '')}<div class="muted small">${esc(a.definitionKind === 'initiative' ? g.Initiative : 'Policy')}${a.definitionRead ? '' : ' · definition not read'}</div>`,
    a.enforced == null ? NOT_RETURNED : esc(enforcement(a)),
    a.excludedScopes.length ? esc(plural(a.excludedScopes.length, 'excluded scope')) : 'None',
  ]);

  const dState = partNote(graph, profile, 'policy-definitions', pol.definitions);
  const definitionRows = o.definitions.map((d) => [
    `${esc(d.displayName ?? d.name)}<div class="muted small">${esc(d.name)}</div>`,
    esc(d.kind === 'initiative' ? g.Initiative : 'Policy'),
    d.custom === true ? 'Custom' : d.custom === false ? esc(d.origin ?? 'Built in') : NOT_RETURNED,
    d.kind === 'initiative' ? (d.memberCount == null ? NOT_RETURNED : esc(plural(d.memberCount, 'policy', 'policies'))) : dash,
    d.kind === 'initiative' ? dash : d.effect ? `${esc(d.effect)}${d.effectIsDefault ? '<div class="muted small">default of a parameter; an assignment can set another</div>' : ''}` : NOT_RETURNED,
    esc(String(d.assignments)),
  ]);

  // Compliance: the non-compliant states the provider reported, per assignment.
  const complianceRead = (graph.findings ?? []).some((f) => f.kind === 'compliance') || ['ok', 'empty'].includes(graph.discovery?.sections?.[g.complianceSection]?.status);
  const complianceRows = o.assignments.map((a) => [
    esc(a.displayName ?? a.name), scopeCell(a.scope, profile),
    complianceRead ? esc(String(a.nonCompliant)) : NOT_READ,
    complianceRead ? esc(String(a.nonCompliantResources)) : NOT_READ,
    esc(String(a.exemptions.length)),
  ]);
  const nonCompliant = (graph.findings ?? []).filter((f) => f.kind === 'compliance');
  const ncRows = nonCompliant.slice(0, ROW_CAP).map((f) => {
    const n = f.node != null ? byId.get(f.node) : null;
    return [n ? `${esc(n.name)}<div class="muted small">${esc(n.typeLabel)} · ${esc(n.scope.group ?? '—')}</div>` : f.target ? `<code>${esc(f.target)}</code>` : dash, esc(f.category ?? ''), esc(f.title), severityBadge(f.severity)];
  });

  const xState = partNote(graph, profile, 'policy-exemptions', pol.exemptions);
  const assignmentName = new Map(o.assignments.map((a) => [String(a.nativeId).toLowerCase(), a.displayName ?? a.name]));
  const exemptionRows = o.exemptions.map((x) => [
    `${esc(x.displayName ?? x.name)}<div class="muted small">${esc(x.name)}</div>`,
    scopeCell(x.scope, profile),
    x.assignment ? esc(assignmentName.get(x.assignment) ?? x.assignment.split('/').pop()) : NOT_RETURNED,
    `${esc(x.category ?? '')}${x.references.length ? `<div class="muted small">${esc(plural(x.references.length, 'policy', 'policies'))} of the ${esc(g.initiative)}</div>` : '<div class="muted small">whole assignment</div>'}`,
    x.expiresOn ? esc(dateText(x.expiresOn)) : x.expiryUnreadable ? 'End date unreadable' : 'No end date',
    `<span class="exempt ${esc(x.status)}">${esc(EXEMPTION_STATUS_TEXT[x.status])}</span>${x.days != null ? `<div class="muted small">${x.days < 0 ? `${-x.days} day(s) before` : `${x.days} day(s) after`} the retrieval</div>` : ''}`,
  ]);

  return [
    block('Assignments', aState, panel(table(assignmentRows, { head: ['Assignment', 'Assigned at', 'Definition', 'Enforcement', 'Excluded scopes'], cols: ['24%', '20%', '26%', '16%', '14%'], empty: 'No policy assignment was returned for this scope.' }))),
    block(`Definitions and ${g.initiatives}`, dState, `${panel(table(definitionRows, { head: ['Definition', 'Kind', 'Origin', 'Members', 'Effect', 'Assignments'], cols: ['32%', '11%', '12%', '13%', '20%', '12%'], empty: 'No definition was returned.' }))}<p class="note">Only definitions that an assignment in this inventory names are read.</p>`),
    `<h3>Compliance per assignment</h3>${aState.show ? `${panel(table(complianceRows, { head: ['Assignment', 'Assigned at', 'Non-compliant states', 'Resources', 'Exemptions'], cols: ['30%', '24%', '18%', '14%', '14%'], empty: 'No policy assignment was returned for this scope.' }))}
<p class="note">Counts are the non-compliant states ${esc(g.policyService)} reported and this inventory holds. A count of 0 means none was reported for that assignment here, not that everything was evaluated.${o.unmatchedFindings ? ` ${plural(o.unmatchedFindings, 'non-compliant state')} name${o.unmatchedFindings === 1 ? 's' : ''} an assignment that is not in the list above.` : ''}</p>` : '<p class="muted">Shown when policy assignments are read.</p>'}`,
    `<h3>Non-compliant resources</h3>${complianceRead ? `${panel(table(ncRows, { head: ['Resource', 'Assignment', 'Policy', 'Severity'], cols: ['30%', '24%', '34%', '12%'], empty: 'No non-compliant state was reported.' }))}${more(nonCompliant.length, ROW_CAP, 'rows')}` : `<p class="callout">Compliance states were not read, so none is shown. This is not the same as compliant.</p>`}`,
    block('Exemptions', xState, `${panel(table(exemptionRows, { head: ['Exemption', 'Applies to', 'Assignment', 'Category', 'Ends', 'State at retrieval'], cols: ['22%', '18%', '18%', '14%', '11%', '17%'], empty: 'No policy exemption was returned for this scope.' }))}
<p class="note">“Expired” and “expires within 30 days” are measured from the time this inventory was retrieved${o.retrievedAt == null ? ', which this inventory does not record, so they are not computed' : ` (${esc(new Date(o.retrievedAt).toISOString().slice(0, 10))})`}, not from today.</p>`),
  ].join('\n');
}

// ---------------------------------------------------------------- posture and plans

function postureHtml(graph, profile) {
  const g = profile.governance;
  const gov = graph.governance ?? {};
  const accounts = (graph.containers ?? []).filter((c) => c.kind === 'account');
  const tail = (c) => String(c.nativeId ?? '').split('/').pop().toLowerCase();
  const sState = partNote(graph, profile, 'posture', gov.posture);
  const scored = new Set((gov.posture ?? []).map((s) => String(s.account).toLowerCase()));
  const scoreRows = [
    ...(gov.posture ?? []).map((s) => [esc(s.accountName ?? s.account), esc(s.displayName ?? s.name ?? ''), numberCell(s.current), numberCell(s.max), numberCell(s.percentage), numberCell(s.weight)]),
    // An account without a record: no score was returned for it. That is not a zero.
    ...accounts.filter((c) => !scored.has(tail(c))).map((c) => [esc(c.name), dash, NOT_RETURNED, NOT_RETURNED, NOT_RETURNED, NOT_RETURNED]),
  ];
  const pState = partNote(graph, profile, 'plans', gov.plans);
  const planRows = (gov.plans ?? []).slice().sort((a, b) => String(a.accountName ?? a.account).localeCompare(String(b.accountName ?? b.account)) || String(a.name).localeCompare(String(b.name)))
    .map((p) => [esc(p.accountName ?? p.account), esc(p.name), p.tier ? esc(p.tier) : NOT_RETURNED, p.on === true ? esc(g.planOn) : p.on === false ? esc(g.planOff) : NOT_RETURNED, p.subPlan ? esc(p.subPlan) : dash]);
  return [
    block(g.postureName, sState, `${panel(table(scoreRows, { head: [kindLabel(profile, 'account'), 'Score', 'Current', 'Maximum', 'Fraction as returned', 'Weight'], cols: ['30%', '16%', '13%', '13%', '15%', '13%'], empty: 'No score was returned.' }))}<p class="note">${esc(g.postureNote)}</p>`),
    block(g.plansName, pState, `${panel(table(planRows, { head: [kindLabel(profile, 'account'), 'Existing plan', 'Tier', 'State', 'Sub-plan'], cols: ['30%', '24%', '14%', '18%', '14%'], empty: 'No plan was returned.' }))}<p class="note">${esc(g.plansNote)}</p>`),
  ].join('\n');
}

// ---------------------------------------------------------------- access

function roleCell(row) {
  const notes = row.roleRead === false || row.roleDefinition === null ? [] : roleNotes(row.roleDefinition ?? row);
  return `${esc(row.role)}${notes.length ? `<div class="muted small">${esc(notes.join(' · '))}</div>` : ''}`;
}

function accessHtml(graph, profile) {
  const g = profile.governance;
  const gov = graph.governance ?? {};
  const perms = graph.permissions;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const used = new Map();
  for (const r of accessMatrix(graph)) if (r.roleId) used.set(String(r.roleId).split('/').pop().toLowerCase(), (used.get(String(r.roleId).split('/').pop().toLowerCase()) ?? 0) + 1);

  const rState = partNote(graph, profile, 'roles', gov.roles);
  const count = (v) => (v == null ? NOT_RETURNED : esc(String(v)));
  const roleRows = (gov.roles ?? []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).map((r) => [
    `${esc(r.name)}<div class="muted small"><code>${esc(r.id)}</code></div>`,
    r.custom === true ? 'Custom role' : r.custom === false ? 'Built-in role' : NOT_RETURNED,
    r.allowsEverything === true ? 'Every action (*)' : r.wildcard === true ? 'Has wildcard actions' : r.wildcard === false ? 'No wildcard' : NOT_RETURNED,
    `${count(r.counts?.actions)} allowed, ${count(r.counts?.notActions)} excluded`,
    `${count(r.counts?.dataActions)} allowed, ${count(r.counts?.notDataActions)} excluded`,
    esc(String(used.get(r.id) ?? 0)),
  ]);

  if (!permissionsRead(graph)) {
    return `${block(g.rolesName, rState, panel(table(roleRows, { head: ['Role', 'Kind', 'Breadth', 'Actions', 'Data actions', 'Assignments'], cols: ['28%', '13%', '18%', '15%', '15%', '11%'], empty: 'No role definition was returned.' })))}
<p class="callout">Role assignments were not read, so access at or above each scope and the access matrix are not shown. This is not the same as no assignments.</p>`;
  }

  // Assignments at or above each group: on the group itself, and inherited from each level above.
  const index = governanceIndex(graph);
  const groupRows = graph.groups.filter((x) => x.members.length).map((grp) => {
    const a = accessAt(graph, { kind: 'group', id: grp.id, name: grp.name }, index);
    const at = (kind) => a.levels.filter((l) => l.scope.kind === kind);
    const cell = (kind) => {
      const ls = at(kind).filter((l) => l.assignments.length);
      if (!ls.length) return '0';
      return ls.map((l) => `${l.assignments.length}<span class="muted small"> ${l.relation === 'inherited' ? `inherited from ${esc(l.inheritedFrom ?? kindLabel(profile, kind))}` : 'on this scope'}</span>`).join('<br>');
    };
    return { total: a.total, row: [esc(grp.name), cell('group'), cell('account'), [cell('management-group'), cell('root')].filter((c) => c !== '0').join('<br>') || '0', esc(String(a.total))] };
  }).sort((x, y) => y.total - x.total);
  const direct = perms.filter((p) => p.scope?.kind === 'resource');
  const directRows = direct.slice(0, ROW_CAP).map((p) => {
    const n = p.scope.node != null ? byId.get(p.scope.node) : null;
    const a = n ? accessAt(graph, { kind: 'resource', id: n.id, node: n.id, name: n.name }, index) : null;
    const inherited = a ? a.levels.filter((l) => l.relation === 'inherited' && l.assignments.length) : [];
    return [
      n ? `${esc(n.name)}<div class="muted small">${esc(n.typeLabel)}</div>` : `<code>${esc(p.scope.nativeId ?? p.scope.id)}</code><div class="muted small">not in this inventory</div>`,
      esc(p.role), principalCell(p),
      a ? (inherited.length ? inherited.map((l) => `${l.assignments.length}<span class="muted small"> inherited from ${esc(l.inheritedFrom)}</span>`).join('<br>') : '0') : dash,
    ];
  });

  const matrix = accessMatrix(graph, { scopeOrder: profile.permissions.scopeOrder });
  const matrixRows = matrix.slice(0, MATRIX_CAP).map((r) => [
    r.principalName ? `${esc(r.principalName)}<div class="muted small"><code>${esc(r.principalId)}</code></div>` : `<code>${esc(r.principalId)}</code>`,
    esc(r.principalType),
    `${esc(r.scopeName ?? r.scopeNativeId ?? r.scopeId)}<div class="muted small">${esc(kindLabel(profile, r.scopeKind))}</div>`,
    roleCell(r),
  ]);

  return [
    block(g.rolesName, rState, `${panel(table(roleRows, { head: ['Role', 'Kind', 'Breadth', 'Actions', 'Data actions', 'Assignments'], cols: ['28%', '13%', '18%', '15%', '15%', '11%'], empty: 'No role definition was returned.' }))}<p class="note">Counts are of the entries in the role definition. A wildcard entry covers many actions, so a small count is not a narrow role.</p>`),
    `<h3>Assigned at or above each ${esc(profile.terms.group)}</h3>${panel(table(groupRows.slice(0, ROW_CAP).map((x) => x.row), { head: [profile.terms.Group ?? 'Group', 'On it', `From its ${profile.terms.account}`, 'From above', 'Total'], cols: ['26%', '18%', '22%', '24%', '10%'], empty: 'Nothing to show.' }))}${more(groupRows.length, ROW_CAP, 'rows')}`,
    direct.length ? `<h3>Assigned on a single resource</h3>${panel(table(directRows, { head: ['Resource', 'Role', 'Principal', 'Also assigned above it'], cols: ['26%', '22%', '28%', '24%'] }))}${more(direct.length, ROW_CAP, 'rows')}` : '',
    `<p class="callout"><strong>Assigned, not effective.</strong> Every row says where a role is assigned: on the scope, or at a scope above it. Whether that results in access is not verified. ${esc(g.accessNotRead)}</p>`,
    `<h3>Access matrix: principal, scope, role</h3>${panel(table(matrixRows, { head: ['Principal', 'Type', 'Scope', 'Role'], cols: ['32%', '14%', '28%', '26%'], empty: 'No role assignment was returned.' }))}${matrix.length > MATRIX_CAP ? `<p class="note">Showing the first ${MATRIX_CAP} of ${matrix.length} rows: ${matrix.length - MATRIX_CAP} more in the export (the Access matrix sheet and CSV list every row).</p>` : ''}`,
  ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------- locks

function locksHtml(graph, profile) {
  const g = profile.governance;
  const locks = graph.governance?.locks;
  const state = partNote(graph, profile, 'locks', locks);
  const rows = (locks ?? []).slice().sort((a, b) => profile.permissions.scopeOrder.indexOf(a.scope.kind) - profile.permissions.scopeOrder.indexOf(b.scope.kind) || String(a.scope.name).localeCompare(String(b.scope.name)))
    .map((l) => [esc(l.name), scopeCell(l.scope, profile), l.prevents ? `${esc(g.lockLevels[l.prevents] ?? l.prevents)}<div class="muted small">${esc(l.level ?? '')}</div>` : l.level ? esc(l.level) : NOT_RETURNED, l.scope.kind === 'resource' ? 'This resource' : 'Everything inside it']);
  return `${state.note}${state.show ? `${panel(table(rows, { head: ['Lock', 'On', 'Level', 'Applies to'], cols: ['26%', '30%', '22%', '22%'], empty: 'No lock was returned for this scope.' }))}<p class="note">${esc(g.locksNote)}</p>` : ''}`;
}

// ---------------------------------------------------------------- entry points

/** True when the graph or its discovery record carries any governance detail. */
export function hasGovernanceDetail(graph, profile = profileOf(graph)) {
  const sections = graph.discovery?.sections ?? {};
  return Boolean(graph.governance) || sectionKeys(profile, 'governance-detail').some((k) => sections[k]);
}

/** The sections the security and governance report adds, in order. */
export function governanceDetailSections({ graph, profile: given }) {
  const profile = profileOf(given ?? graph);
  const g = profile.governance;
  // Recommendations by category need no governance detail: they are shown whenever recommendations were read.
  const recommendations = (graph.findings ?? []).some((f) => f.kind === 'recommendation' && f.certainty === 'reported')
    || ['ok', 'empty'].includes(graph.discovery?.sections?.[g.recommendationSection]?.status);
  const byCategory = recommendations ? [section('by-category', profile.terms.reportedBy ?? 'Reported', g.recommendationsHeading, recommendationsHtml(graph, profile))] : [];
  // Without any governance detail the report keeps its earlier shape; "What was read" says the parts were not requested.
  if (!hasGovernanceDetail(graph, profile)) return byCategory;
  return [
    ...byCategory,
    section('policy', 'Governance', `${g.policyService}: assignments, compliance and exemptions`, policyHtml(graph, profile)),
    section('posture', 'Security', `${g.postureService}: score and plans`, postureHtml(graph, profile)),
    section('access-detail', 'Access', 'Role definitions, access at or above each scope, and the access matrix', accessHtml(graph, profile)),
    section('locks', 'Governance', g.locksName, locksHtml(graph, profile)),
  ];
}

/** One section for the audit report: the access matrix, role definitions, exemptions and locks, as evidence. */
export function auditGovernanceSection({ graph, profile: given }) {
  const profile = profileOf(given ?? graph);
  if (!hasGovernanceDetail(graph, profile)) return '';
  return section('governance-detail', 'Governance', 'Policy, access and locks in detail', `${policyHtml(graph, profile)}\n${accessHtml(graph, profile)}\n<h3>${esc(profile.governance.locksName)}</h3>${locksHtml(graph, profile)}`);
}

/** Sentences for the executive summary. Empty when the inventory has no governance detail. */
export function governanceHighlights(graph, given) {
  const profile = profileOf(given ?? graph);
  const g = profile.governance;
  const gov = graph.governance;
  if (!gov) return [];
  const out = [];
  for (const s of gov.posture ?? []) {
    if (s.current != null && s.max != null) out.push(`${g.postureName} for ${s.accountName ?? s.account}: ${s.current} of ${s.max}, as ${g.postureService} returned it.`);
  }
  const o = policyOverview(graph);
  const expired = o.exemptions.filter((x) => x.status === 'expired').length;
  const soon = o.exemptions.filter((x) => x.status === 'expires-soon').length;
  if (o.read.assignments) out.push(`${plural(o.assignments.length, 'policy assignment')} appl${o.assignments.length === 1 ? 'ies' : 'y'} to this scope${o.read.exemptions ? `, with ${plural(o.exemptions.length, 'exemption')}${expired ? `; ${expired} had expired when the inventory was retrieved` : ''}${soon ? `; ${soon} end${soon === 1 ? 's' : ''} within 30 days of it` : ''}` : ''}.`);
  if (gov.locks) out.push(`${plural(gov.locks.length, 'lock')} read on this scope.`);
  return out;
}

/**
 * Governance for one resource, group or account, as HTML for a details panel:
 * "Access at or above this scope", policy state and locks.
 * @param o.index  governanceIndex(graph), when called for many scopes
 * @param o.table  the caller's own table function (rows, { head, cols, cls }); the report shell's by default
 */
export function scopeGovernanceHtml(graph, target, { profile: given, index, table: draw = table, tableClass } = {}) {
  const profile = profileOf(given ?? graph);
  const g = profile.governance;
  const x = governanceAt(graph, target, index ?? governanceIndex(graph));
  const from = (l) => (l.relation === 'direct' ? 'on this scope' : `inherited from ${l.inheritedFrom ?? kindLabel(profile, l.scope?.kind ?? 'other')}`);
  // A part read only in part: its rows are shown with a warning, and no rows is never "none was returned".
  const tbl = (rows, { head, cols, empty, partial = '' }) => `${rows.length ? draw(rows, { head, cols, ...(tableClass ? { cls: tableClass } : {}) }) : partial ? '' : `<p class="muted">${esc(empty)}</p>`}${partial ? `<p class="muted"><strong>${esc(partial)}</strong></p>` : ''}`;
  const notes = {
    access: partStateNote(x.access.state, { read: x.access.read, what: 'Role assignments' }),
    policy: partStateNote(x.policy.state.assignments, { read: x.policy.read.assignments, what: 'Policy assignments' }),
    exemptions: partStateNote(x.policy.state.exemptions, { read: x.policy.read.exemptions, what: 'Policy exemptions' }),
    locks: partStateNote(x.locks.state, { read: x.locks.read, what: 'Locks', none: 'no lock' }),
  };
  const at = (o) => `${esc(o.scope.name ?? o.scope.id)}<div class="muted small">${esc(kindLabel(profile, o.scope.kind))} · ${esc(from(o))}</div>`;

  const accessRows = x.access.levels.flatMap((l) => l.assignments.map((a) => [roleCell(a), principalCell({ principal: a.principal }), at(l)]));
  const access = !x.access.read
    ? `<p class="muted">${esc(x.access.state.failed ? notes.access : 'Role assignments were not read. This is not the same as none.')}</p>`
    : `${tbl(accessRows, { head: ['Role', 'Principal', 'Assigned at'], cols: ['30%', '36%', '34%'], empty: 'No role assignment at or above this scope was returned.', partial: notes.access })}<p class="muted small">${esc(ACCESS_CAVEAT)}</p>`;

  const policyRows = x.policy.assignments.map((a) => [
    esc(a.displayName ?? a.name), at(a),
    a.excluded ? 'Excluded: this scope is in the assignment’s excluded scopes' : a.enforced === false ? esc(g.notEnforced) : a.enforced === true ? esc(g.enforced) : NOT_RETURNED,
  ]);
  const exemptionRows = x.policy.exemptions.map((e) => [esc(e.displayName ?? e.name), at(e), `${esc(EXEMPTION_STATUS_TEXT[e.status])}${e.expiresOn ? `<div class="muted small">ends ${esc(dateText(e.expiresOn))}</div>` : ''}`]);
  const policy = !x.policy.read.assignments
    ? `<p class="muted">${esc(x.policy.state.assignments.failed ? notes.policy : 'Policy assignments were not read. This is not the same as none.')}</p>`
    : `${tbl(policyRows, { head: ['Policy assignment', 'Assigned at', 'State'], cols: ['36%', '32%', '32%'], empty: 'No policy assignment on or above this scope was returned.', partial: notes.policy })}
${x.policy.nonCompliant.length ? `<p class="muted small">${esc(plural(x.policy.nonCompliant.length, 'non-compliant state'))} reported for this resource: ${x.policy.nonCompliant.map((f) => esc(f.title)).join('; ')}.</p>` : ''}
${x.policy.read.exemptions ? tbl(exemptionRows, { head: ['Exemption', 'Applies at', 'State at retrieval'], cols: ['36%', '32%', '32%'], empty: 'No exemption on or above this scope was returned.', partial: notes.exemptions }) : `<p class="muted">${esc(x.policy.state.exemptions.failed ? notes.exemptions : 'Policy exemptions were not read. This is not the same as none.')}</p>`}`;

  const lockRows = x.locks.locks.map((l) => [esc(l.name), at(l), esc(g.lockLevels[l.prevents] ?? l.level ?? '')]);
  const locks = !x.locks.read
    ? `<p class="muted">${esc(x.locks.state.failed ? notes.locks : 'Locks were not read. This is not the same as no lock.')}</p>`
    : tbl(lockRows, { head: ['Lock', 'On', 'Level'], cols: ['36%', '36%', '28%'], empty: 'No lock on or above this scope was returned.', partial: notes.locks });

  return { access, policy, locks, counts: { access: x.access.total, policy: x.policy.assignments.length, locks: x.locks.locks.length }, read: { access: x.access.read, policy: x.policy.read.assignments, locks: x.locks.read } };
}

/**
 * The same, as plain lines for a page that builds its own elements (the explorer):
 * { access: string[] | null, policy: string[] | null, locks: string[] | null }.
 * null means that part was not read, which is not the same as an empty list.
 */
export function scopeGovernanceLines(graph, target, { profile: given, index } = {}) {
  const profile = profileOf(given ?? graph);
  const g = profile.governance;
  const x = governanceAt(graph, target, index ?? governanceIndex(graph));
  const kind = (k) => kindLabel(profile, k, { lowerCase: true });
  const from = (o) => `${kind(o.scope.kind)} ${o.scope.name ?? o.scope.id}, ${o.relation === 'direct' ? 'on this scope' : `inherited from ${o.inheritedFrom}`}`;
  const who = (p) => (p.name ? `${p.name} (${p.type})` : `${p.type} ${p.id}`);
  return {
    access: x.access.read ? [...(partStateNote(x.access.state, { read: true, what: 'Role assignments' }) ? [partStateNote(x.access.state, { read: true, what: 'Role assignments' })] : []), ...x.access.levels.flatMap((l) => l.assignments.map((a) => `${a.role}${roleNotes(a.roleDefinition).length ? ` [${roleNotes(a.roleDefinition).join(', ')}]` : ''}: ${who(a.principal)}. Assigned at ${from(l)}.`))] : null,
    policy: x.policy.read.assignments ? [
      ...x.policy.assignments.map((a) => `${a.displayName ?? a.name}: ${from(a)}${a.excluded ? '; this scope is excluded from it' : a.enforced === false ? `; ${g.notEnforced.toLowerCase()}` : ''}.`),
      ...x.policy.exemptions.map((e) => `Exemption ${e.displayName ?? e.name}: ${from(e)}; ${EXEMPTION_STATUS_TEXT[e.status].toLowerCase()}.`),
      ...[partStateNote(x.policy.state.assignments, { read: true, what: 'Policy assignments' }), x.policy.read.exemptions ? partStateNote(x.policy.state.exemptions, { read: true, what: 'Policy exemptions' }) : ''].filter(Boolean),
    ] : null,
    // Locks read only in part: the note is a line of its own, so no rows never reads as "no lock".
    locks: x.locks.read ? [...x.locks.locks.map((l) => `${l.name}: ${g.lockLevels[l.prevents] ?? l.level ?? ''}; ${from(l)}.`), ...[partStateNote(x.locks.state, { read: true, what: 'Locks', none: 'no lock' })].filter(Boolean)] : null,
  };
}
