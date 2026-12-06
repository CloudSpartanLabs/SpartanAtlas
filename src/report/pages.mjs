// The four reports that sit beside the resource details report:
//   summaryReport     executive summary: what exists, how it is connected, what stands out
//   governanceReport  security and governance: findings, exposure, permissions, coverage
//   changeReport      what changed between two inventories
//   auditReport       IT audit evidence: scope, method, inventory, access, findings, with sources
//
// Wording rule: what the provider's own services said is "reported". What SpartanAtlas
// read from configuration is "potential" and is never presented as a confirmed
// vulnerability or a confirmed impact.

import { SECRET_MARK } from './facts.mjs';
import { resourceCounts, resourceCountText, childOnlyGroupsText, groupStates } from '../graph/child-records.mjs';
import { principalCell, principalWithType, principalNamesNote } from './principal.mjs';
import { sectionPartial, joinSentences, readState, countOrState, failedKeys, listText } from '../analysis/section-status.mjs';
import { governanceDetailSections, auditGovernanceSection, governanceHighlights } from './governance-sections.mjs';
import { analyzeCosts, formatAmount, formatMoney, costKindText, noCostText } from '../analysis/cost.mjs';
import { reportShell, section, table, bars, esc, plural, severityBadge, certaintyText, coverageRows, scopeText, resourcesPartial, PARTIAL_RESOURCES_TEXT, sourceText, KIND_LABEL, SEVERITY_LABEL } from './shell.mjs';
import { profileOf, kindLabel, sectionKey, sectionKeys, sectionOf, discoveryHint } from '../providers/registry.mjs';

const SEVERITIES = ['high', 'medium', 'low', 'info'];
const rank = (s) => SEVERITIES.indexOf(s);
const bySeverity = (a, b) => rank(a.severity) - rank(b.severity) || String(a.title).localeCompare(String(b.title));
const count = (list, key) => {
  const m = new Map();
  for (const x of list) { const k = key(x); if (k != null && k !== '') m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
};
const valueCell = (v) => {
  if (v === undefined) return '<span class="muted">not set</span>';
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return text === SECRET_MARK ? `<span class="secret">${esc(text)}</span>` : `<code>${esc(text)}</code>`;
};

function context(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const accountName = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [String(c.nativeId ?? '').split('/').pop().toLowerCase(), c.name]));
  const subName = (id) => (id ? accountName.get(String(id).toLowerCase()) ?? id : '—');
  const resolved = graph.nodes.filter((n) => n.status === 'resolved');
  const findings = (graph.findings ?? []).slice().sort(bySeverity);
  const where = (f) => {
    const n = f.node != null ? byId.get(f.node) : null;
    if (n) return `${esc(n.name)}<span class="muted small"> · ${esc(n.typeLabel)} · ${esc(n.scope.group ?? '—')}</span>`;
    return f.target ? `<code>${esc(f.target)}</code>` : '—';
  };
  return { byId, subName, resolved, findings, where };
}

/** Containers of kind account that discovery says it could not read in full (docs/inventory-format.md). */
function unreadAccountContainers(graph, profile) {
  let ids = [];
  try { ids = profile.inventory.unreadAccounts(graph.discovery?.sections ?? {}, graph.sources?.[0]?.scope ?? {}); } catch { ids = []; }
  const unread = new Set(ids.map((id) => String(id).toLowerCase()));
  return (graph.containers ?? []).filter((c) => c.kind === 'account' && unread.has(String(c.nativeId ?? '').split('/').pop().toLowerCase()));
}

function hierarchyTree(graph, profile) {
  const containers = graph.containers ?? [];
  if (!containers.length) return '';
  // An account that was not read in full is marked: a bare node would read as an empty account.
  const unread = new Set(unreadAccountContainers(graph, profile).map((c) => c.id));
  const children = new Map();
  for (const c of containers) {
    const key = c.parent ?? '';
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(c);
  }
  // "empty" only when the group's resources could have been read; otherwise "no resources read".
  const states = groupStates(graph);
  const walk = (parent) => {
    const list = (children.get(parent) ?? []).slice().sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.name.localeCompare(b.name));
    if (!list.length) return '';
    return `<ul>${list.map((c) => `<li><span class="kind">${kindLabel(profile, c.kind)}</span>${esc(c.name)}${c.kind === 'group' ? ` <span class="muted small">${esc(states.get(c.id)?.label ?? 'empty')}</span>` : ''}${unread.has(c.id) ? ' <span class="muted small">not read in full: what is missing was not read, which does not mean it is absent</span>' : ''}${walk(c.id)}</li>`).join('')}</ul>`;
  };
  return `<div class="tree">${walk('')}</div>`;
}

function findingRows(findings, where, profile) {
  return findings.map((f) => [
    severityBadge(f.severity),
    `${esc(f.title)}${f.detail ? `<div class="muted small">${esc(f.detail)}</div>` : ''}`,
    where(f),
    `${esc(certaintyText(f, profile))}<div class="muted small">${esc(KIND_LABEL[f.kind] ?? f.kind)}${f.category ? ` · ${esc(f.category)}` : ''}</div>`,
  ]);
}

const FINDING_HEAD = ['Severity', 'Finding', 'Where', 'Basis'];
const FINDING_COLS = ['11%', '41%', '26%', '22%'];

/** One sentence on cost for the executive summary, or null when the inventory has no cost (it is then simply not mentioned). */
function costLine(graph) {
  const cost = analyzeCosts(graph);
  if (!cost.available) return null;
  if (!cost.totals.length) return cost.narrowed ? `Cost: ${noCostText(cost, { period: true })}` : `Cost: the billing data reported no cost for ${cost.period.text}.`;
  const savings = cost.unused.totals.filter((t) => t.amount > 0);
  return `Cost: ${cost.totals.map((t) => formatMoney(t.amount, t.currency)).join(' and ')} ${cost.kindText.toLowerCase()} for ${cost.period.text}${cost.narrowed ? ' (selected resources only)' : ''}.${savings.length ? ` Resources that look unused account for up to ${savings.map((t) => formatMoney(t.amount, t.currency)).join(' and ')} of it: a potential saving, not a confirmed one.` : ''} The cost report has the breakdown.`;
}

/**
 * Executive summary.
 * @param o.cross  { crossGroup: [...], crossAccount: [...] } from analysis/trace.mjs
 */
export function summaryReport({ graph, inventory, cross = { crossGroup: [], crossAccount: [] }, title, generator, iconDataUri, backLink, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const { subName, resolved, findings, where } = context(graph);
  const unresolved = graph.nodes.length - resolved.length;
  const inferred = graph.edges.filter((e) => e.derivation === 'inferred').length;
  const accounts = (graph.containers ?? []).filter((c) => c.kind === 'account');
  // Accounts discovery could not read in full: counted apart, never as if their resources had been read.
  const unreadAccounts = unreadAccountContainers(graph, profile);
  const accountsWithResources = new Set(resolved.map((n) => String(n.scope?.account ?? '').toLowerCase()).filter(Boolean)).size;
  // A group that holds child records only has no resources of its own, but it is not empty.
  // Nor is a group whose resources were not read (the inventory was narrowed, or is partial).
  const states = groupStates(graph);
  const emptyGroups = graph.groups.filter((g) => states.get(g.id).state === 'empty');
  const unreadGroups = graph.groups.filter((g) => states.get(g.id).state === 'not-read');
  const sevCounts = SEVERITIES.map((s) => [SEVERITY_LABEL[s], findings.filter((f) => f.severity === s).length, s]);
  const reported = findings.filter((f) => f.certainty === 'reported');
  const own = findings.filter((f) => f.source === 'user-rule');
  const potential = findings.filter((f) => f.certainty === 'potential' && f.source !== 'user-rule');
  const top = findings.filter((f) => rank(f.severity) <= 1).slice(0, 12);
  const perms = graph.permissions ?? [];
  const broad = perms.filter((p) => profile.permissions.privilegedRoles.includes(String(p.role).toLowerCase()) && profile.permissions.broadScopeKinds.includes(p.scope.kind));
  const sections = graph.discovery?.sections ?? {};
  const missing = Object.entries(sections).filter(([, s]) => ['denied', 'error', 'unavailable'].includes(s.status));
  const notAsked = sectionKeys(profile, 'reported').filter((k) => !sections[k] || sections[k].status === 'not-requested');
  // Parts that failed: their findings are missing, which must not read as "0 reported".
  const reportedUnread = failedKeys(sections, sectionKeys(profile, 'reported')).map((k) => sectionOf(profile, k)?.service ?? k);

  const highlights = [
    `${resourceCountText(graph)} in ${plural(graph.groups.length - emptyGroups.length - unreadGroups.length, t.group, t.groups)}${accounts.length > 1 ? (unreadAccounts.length ? ` in ${accountsWithResources} of ${accounts.length} ${t.accounts}` : ` across ${accounts.length} ${t.accounts}`) : ''}, connected by ${plural(graph.edges.length, 'link')}.${unreadAccounts.length ? ` ${listText(unreadAccounts.map((c) => c.name))} ${unreadAccounts.length === 1 ? 'was' : 'were'} not read in full, so resources there may be missing: that does not mean there are none.` : ''}`,
    cross.crossGroup.length ? `${plural(cross.crossGroup.length, 'link')} cross ${t.aGroup} boundary${cross.crossAccount.length ? `, and ${cross.crossAccount.length} of them cross ${t.anAccount} boundary` : ''}.` : `No link crosses ${t.aGroup} boundary.`,
    findings.length ? `${plural(findings.length, 'finding')}: ${reportedUnread.length || (notAsked.length === sectionKeys(profile, 'reported').length && !reported.length) ? `${potential.length} potential, read from configuration${reported.length ? `, and ${reported.length} reported by ${t.providerServices} in the parts that were read` : ''}` : `${reported.length} reported by ${t.providerServices} and ${potential.length} potential, read from configuration`}${own.length ? `, and ${own.length} potential from your own rules, which no provider service reported` : ''}.${reportedUnread.length ? ` ${listText(reportedUnread)} could not be read, so what ${reportedUnread.length === 1 ? 'it' : 'they'} would report is not included: that is not the same as nothing reported.` : ''}${notAsked.length ? ` ${profile.text.reportedServicesShort} data was not requested for this inventory, so their findings are not included.` : ''}` : `No findings were recorded.${notAsked.length ? ` ${profile.text.reportedServicesAll} were not requested, so this says nothing about what they would report.` : ''}`,
    broad.length ? `${plural(broad.length, 'role assignment')} ${broad.length === 1 ? profile.permissions.broadGrant.replace(/^grant /, 'grants ') : profile.permissions.broadGrant}` : null,
    emptyGroups.length ? `${plural(emptyGroups.length, t.group, t.groups)} ${emptyGroups.length === 1 ? 'is' : 'are'} empty.` : null,
    childOnlyGroupsText(graph, t.group, t.groups) || null,
    unreadGroups.length ? `No resources were read in ${plural(unreadGroups.length, t.group, t.groups)}. ${unreadGroups[0].notRead} That does not mean ${unreadGroups.length === 1 ? 'it is' : 'they are'} empty.` : null,
    unresolved ? `${plural(unresolved, 'resource')} ${unresolved === 1 ? 'is named by a field but was' : 'are named by a field but were'} not read, usually because they are outside the scope or not readable by the account.` : null,
    costLine(graph),
    ...governanceHighlights(graph, profile),
  ].filter(Boolean);

  const body = [
    section('glance', 'Overview', 'At a glance', `<div class="panel"><ul>${highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>
${missing.length ? `<p class="callout warn"><strong>Incomplete discovery.</strong> ${resourcesPartial(sections) ? `${esc(PARTIAL_RESOURCES_TEXT)} ` : ''}${missing.map(([k, s]) => esc(`${k}: ${s.message ?? s.status}`)).join(' ')}</p>` : ''}
<div class="grid2">
<div class="panel"><h3>Resources by category</h3>${bars(count(resolved, (n) => n.category).map(([k, c]) => [k[0].toUpperCase() + k.slice(1), c]), { label: 'Resources by category' })}</div>
<div class="panel"><h3>Most common resource types</h3>${bars(count(resolved, (n) => n.typeLabel).slice(0, 10), { label: 'Most common resource types' })}</div>
</div>
<div class="grid2" style="margin-top:1rem">
<div class="panel"><h3>Resources by region</h3>${bars(count(resolved, (n) => n.scope.region ?? 'not recorded').slice(0, 8), { label: 'Resources by region' })}</div>
<div class="panel"><h3>${accounts.length > 1 ? `Resources by ${t.account}` : `Largest ${t.groups}`}</h3>${bars(accounts.length > 1 ? count(resolved, (n) => subName(n.scope.account)) : count(resolved, (n) => n.scope.group ?? '—').slice(0, 8), { label: 'Resources by container' })}</div>
</div>`),
    hierarchyTree(graph, profile) ? section('hierarchy', 'Structure', t.hierarchy, `<div class="panel long">${hierarchyTree(graph, profile)}</div>`) : '',
    section('risk', 'Security and governance', 'What stands out', `<div class="grid2">
<div class="panel"><h3>Findings by severity</h3>${bars(sevCounts, { label: 'Findings by severity' })}</div>
<div class="panel"><h3>Findings by source</h3>${bars(count(findings, (f) => sourceText(f.source, profile)), { label: 'Findings by source' })}</div>
</div>
<div class="panel long"><h3>High and medium findings${top.length < findings.filter((f) => rank(f.severity) <= 1).length ? ` (first ${top.length})` : ''}</h3>${table(findingRows(top, where, profile), { head: FINDING_HEAD, cols: FINDING_COLS, empty: 'No high or medium findings.' })}</div>
<p class="note">“Reported” findings come from ${esc(profile.text.reportedServices)}. “Potential” findings are read from configuration by SpartanAtlas: they point at settings worth a look, and may be intended. The security and governance report lists every finding.</p>`),
    section('deps', 'Dependencies', 'Links across boundaries', `<div class="panel long">${table(cross.crossGroup.slice(0, 40).map((x) => [esc(x.from?.name ?? ''), `${esc(x.kind ?? '')}${x.derivation === 'inferred' ? ' <span class="muted small">inferred</span>' : ''}`, esc(x.to?.name ?? ''), esc(`${x.from?.group ?? '—'} → ${x.to?.group ?? '—'}`), String(x.from?.account ?? '').toLowerCase() !== String(x.to?.account ?? '').toLowerCase() ? 'Yes' : 'No']), { head: ['From', 'Relationship', 'To', t.Groups, `Crosses ${t.account}`], cols: ['22%', '22%', '22%', '22%', '12%'], empty: `No link crosses ${t.aGroup} boundary.` })}</div>
${cross.crossGroup.length > 40 ? `<p class="note">Showing the first 40 of ${cross.crossGroup.length}. The Excel and CSV exports list every link.</p>` : ''}`),
    section('coverage', 'Method', 'What was read', `<div class="panel">${table(coverageRows(sections, { profile }), { head: ['Part', 'Result', 'Detail'], cols: ['40%', '24%', '36%'] })}</div>
<p class="note">${esc(profile.text.readOnlyNote)}</p>`),
  ].join('\n');

  return reportShell({
    title: title ?? `Executive summary: ${scopeText(inventory, profile)}`,
    eyebrow: 'Executive summary',
    subtitle: 'What exists, how it is connected, and what deserves attention.',
    meta: [['Scope', scopeText(inventory, profile)], ['Retrieved', inventory.retrievedAt ?? 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas'], ['Method', t.method]],
    stats: [['Resources', resourceCounts(graph).resources], ['Links', graph.edges.length], [t.Accounts, Math.max(accounts.length, 1)], ['High findings', findings.filter((f) => f.severity === 'high').length, findings.some((f) => f.severity === 'high')]],
    body, generator, iconDataUri, backLink,
  });
}

/** Security and governance: every finding, exposure, unused resources, permissions and coverage. */
export function governanceReport({ graph, inventory, title, generator, iconDataUri, backLink, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const reportedKeys = sectionKeys(profile, 'reported');
  const permKey = sectionKey(profile, 'permissions');
  const { byId, findings, where } = context(graph);
  const perms = graph.permissions ?? [];
  const sections = graph.discovery?.sections ?? {};
  const summaries = graph.discovery?.summaries ?? {};
  const of = (pred) => findings.filter(pred);
  const reported = of((f) => f.certainty === 'reported');
  const exposure = of((f) => f.kind === 'exposure');
  const unused = of((f) => f.kind === 'unused');
  const permFindings = of((f) => f.kind === 'permission');
  const ownRules = of((f) => f.source === 'user-rule');
  const block = (list, empty) => `<div class="panel long">${table(findingRows(list, where, profile), { head: FINDING_HEAD, cols: FINDING_COLS, empty })}</div>`;
  // True when a part that reports findings failed: the counts then cover only what was read.
  const reportedGap = ['failed', 'partial'].includes(readState(sections, reportedKeys));
  const wasRead = (key) => ['ok', 'empty'].includes(sections[key]?.status);
  const notRead = (key, label, many = false) => {
    const s = sections[key];
    if (!s || s.status === 'not-requested') return `<p class="callout">${esc(label)} ${many ? 'were' : 'was'} not requested. ${discoveryHint(profile, key, { html: true })}</p>`;
    if (sectionPartial(s)) return `<p class="callout warn"><strong>${esc(label)} could only be read in part.</strong> ${esc(joinSentences([s.message ?? s.status, 'What is shown below is what was read; more may exist']))}</p>`;
    if (['denied', 'error', 'unavailable'].includes(s.status)) return `<p class="callout warn"><strong>${esc(label)} could not be read.</strong> ${esc(s.message ?? s.status)}</p>`;
    return '';
  };
  const principal = (p) => {
    const n = p.principal.node != null ? byId.get(p.principal.node) : null;
    return n ? `${esc(n.name)}<span class="muted small"> · managed identity of ${esc(n.typeLabel)}</span>` : principalCell(p);
  };
  const permRows = perms.slice().sort((a, b) => profile.permissions.scopeOrder.indexOf(a.scope.kind) - profile.permissions.scopeOrder.indexOf(b.scope.kind) || a.role.localeCompare(b.role))
    .map((p) => [esc(p.role), esc(p.principal.type), principal(p), esc(kindLabel(profile, p.scope.kind)), esc(p.scope.name ?? p.scope.nativeId ?? '')]);
  // Counted summaries that discovery wrote beside the findings, as the profile describes them.
  // The counts are whole-inventory totals: in a narrowed report they are labelled so, never "in scope".
  const summaryPanels = Object.entries(profile.summaries).filter(([key]) => summaries[key])
    .map(([key, d]) => `<div class="panel"><h3>${esc(graph.selection ? `${d.label}: whole inventory, not narrowed to the selection` : d.title)}</h3>${graph.selection ? '<p class="note">These counts were read for everything discovery covered. They are not counts for the selected resources.</p>' : ''}${bars(d.bars.map(([label, field, cls]) => [label, summaries[key][field] ?? 0, cls]), { label: d.label })}</div>`).join('');

  const body = [
    section('overview', 'Overview', 'Summary', `<div class="grid2">
<div class="panel"><h3>Findings by severity</h3>${bars(SEVERITIES.map((s) => [SEVERITY_LABEL[s], findings.filter((f) => f.severity === s).length, s]), { label: 'Findings by severity' })}</div>
<div class="panel"><h3>Findings by kind</h3>${bars(count(findings, (f) => KIND_LABEL[f.kind] ?? f.kind), { label: 'Findings by kind' })}</div>
</div>
<p class="callout"><strong>How to read this report.</strong> “Reported” means ${esc(profile.text.reportedServices)} said so. “Potential” means SpartanAtlas read a setting that often matters, such as a rule that allows traffic from any address. A potential finding is a prompt to check, not a confirmed vulnerability: the setting may be intended, and other controls that this inventory does not show may apply.${findings.some((f) => f.source === 'user-rule') ? ' “Your own rule” marks a potential finding from the rule file you supplied: it is your rule, not something a provider service reported.' : ''} Nothing in your environment was tested, scanned or changed.</p>`),
    section('reported', t.reportedBy, profile.text.reportedHeading, `${reportedKeys.map((key) => notRead(key, sectionOf(profile, key).service)).join('')}
${summaryPanels ? `<div class="grid2">${summaryPanels}</div>` : ''}
${reported.length || reportedKeys.some(wasRead) ? block(reported, reportedKeys.every(wasRead) ? profile.text.reportedNothing : profile.text.reportedNothingPartial) : ''}`),
    section('exposure', 'Potential', 'Possible exposure', `<p class="note">Settings that can make a resource reachable from outside, or that weaken its protection. Each row names the exact setting.</p>${block(exposure, 'No exposure settings were found in this inventory.')}`),
    section('unused', 'Potential', 'Possibly unused resources', `<p class="note">Resources that look unattached. Confirm before removing anything: a resource can be in use in ways an inventory does not show.</p>${block(unused, 'Nothing looks unattached in this inventory.')}`),
    // Only when a rule file was given (docs/documentation.md). Kept apart from what a provider service reported.
    ...(ownRules.length ? [section('own-rules', 'Potential', 'Your own rules', `<p class="note">Results of the rule file you supplied. Each row is a potential finding from your own rule: no provider service reported it, and it is not counted with what they reported.</p>${block(ownRules, '')}`)] : []),
    section('access', 'Access', 'Role assignments', `${notRead(permKey, sectionOf(profile, permKey)?.label ?? 'Role assignments', true)}
${permFindings.length ? block(permFindings, '') : ''}
${perms.length || wasRead(permKey) ? `<div class="panel long">${table(permRows, { head: ['Role', 'Principal type', 'Principal', 'Scope', 'Scope name'], cols: ['22%', '14%', '28%', '14%', '22%'], empty: profile.text.noPermissionsReturned })}</div>` : ''}
<p class="note">A role assigned at ${esc(t.aContainerOrAccount)} applies to everything inside it. ${principalNamesNote(sections, profile)}</p>`),
    ...governanceDetailSections({ graph, profile }),
    section('coverage', 'Method', 'What was read', `<div class="panel">${table(coverageRows(sections, { profile }), { head: ['Part', 'Result', 'Detail'], cols: ['40%', '24%', '36%'] })}</div>`),
  ].join('\n');

  return reportShell({
    title: title ?? `Security and governance: ${scopeText(inventory, profile)}`,
    eyebrow: 'Security and governance report',
    subtitle: `Findings reported by ${t.provider}, settings worth checking, and who holds which role.`,
    meta: [['Scope', scopeText(inventory, profile)], ['Retrieved', inventory.retrievedAt ?? 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas'], ['Method', t.method]],
    // A part that was denied, failed or not requested is never a 0 on a tile.
    stats: [[reportedGap ? 'Findings, in what was read' : 'Findings', findings.length], [reportedGap ? 'High, in what was read' : 'High', findings.filter((f) => f.severity === 'high').length, findings.some((f) => f.severity === 'high')], [t.reportedBy, countOrState(reported.length, readState(sections, reportedKeys))], ['Role assignments', countOrState(perms.length, readState(sections, [permKey]))]],
    body, generator, iconDataUri, backLink,
  });
}

/** What changed between two inventories. `diff` comes from analysis/diff.mjs. */
export function changeReport({ diff, title, generator, iconDataUri, backLink, beforeLabel, afterLabel, profile: given }) {
  const profile = profileOf(given ?? diff);
  const t = profile.terms;
  const r = diff.resources;
  const AREA = { network: 'Network', security: 'Security', identity: 'Identity', size: 'Size and SKU', tags: 'Tags', other: 'Other' };
  const nodeCell = (n) => `${esc(n.name)}<span class="muted small"> · ${esc(n.typeLabel ?? '')}</span>`;
  const nodeRow = (kind) => (n) => [`<span class="chg ${kind}">${kind}</span>`, nodeCell(n), esc(n.scope?.group ?? '—'), `<code>${esc(n.nativeId ?? n.id)}</code>`];
  const changes = r.modified.flatMap((m) => m.changes.map((c) => ({ ...c, node: m.node })));
  const areaCounts = count(changes, (c) => AREA[c.area] ?? 'Other');
  const sensitive = changes.filter((c) => c.area === 'network' || c.area === 'security' || c.area === 'identity');
  const changeRows = (list) => list.map((c) => [nodeCell(c.node), `<code>${esc(c.path)}</code>`, c.before === undefined ? '<span class="muted">not set</span>' : `<span class="before">${valueCell(c.before)}</span>`, valueCell(c.after), esc(AREA[c.area] ?? 'Other')]);
  const linkRow = (kind) => (e) => [`<span class="chg ${kind}">${kind}</span>`, esc(e.fromName ?? e.from), esc(e.relationship ?? e.kind), esc(e.toName ?? e.to)];
  const permRow = (kind) => (p) => [`<span class="chg ${kind}">${kind}</span>`, esc(p.role), principalWithType(p), `${esc(p.scope?.kind ? kindLabel(profile, p.scope.kind) : '')}: ${esc(p.scope?.name ?? p.scope?.nativeId ?? '')}`];
  const findRow = (kind, label) => (f) => [`<span class="chg ${kind}">${label}</span>`, severityBadge(f.severity), esc(f.title), esc(certaintyText(f, profile))];
  const total = r.added.length + r.removed.length + r.modified.length;
  // Cost is shown only when it could be compared; when it could not, diff.notes says why.
  const cost = diff.cost?.compared ? diff.cost : null;
  const signed = (n) => `${n > 0 ? '+' : ''}${formatAmount(n)}`;
  const TOP_MOVERS = 25;
  const costSection = cost ? section('cost', 'Cost', 'Cost change per resource', `<p class="note">${esc(costKindText(cost.kind))} for ${esc(cost.period.before.text)} against ${esc(cost.period.after.text)}, per currency. Only resources that are in both inventories are compared one to one. A change in cost is what the billing data reported, not a forecast.</p>
${cost.remarks.map((x) => `<p class="callout">${esc(x)}</p>`).join('')}
${cost.totals?.length ? `<div class="panel"><h3>Totals</h3>${table(cost.totals.map((t) => [esc(t.currency), esc(formatAmount(t.before)), esc(formatAmount(t.after)), esc(signed(t.change))]), { head: ['Currency', 'Earlier period', 'Later period', 'Change'], cols: ['22%', '26%', '26%', '26%'] })}</div>` : ''}
<div class="panel long"><h3>Largest changes${cost.changes.length > TOP_MOVERS ? ` (first ${TOP_MOVERS} of ${cost.changes.length})` : ''}</h3>${table(cost.changes.slice(0, TOP_MOVERS).map((c) => [nodeCell(c), esc(c.group ?? '—'), esc(c.currency), esc(formatAmount(c.before)), esc(formatAmount(c.after)), esc(signed(c.change))]), { head: ['Resource', t.Group, 'Currency', 'Earlier', 'Later', 'Change'], cols: ['28%', '20%', '10%', '14%', '14%', '14%'], empty: 'No resource that is in both inventories has a different cost.' })}</div>
${cost.added.length || cost.removed.length ? `<div class="panel long"><h3>Cost of resources added and removed</h3>${table([...cost.added.slice(0, TOP_MOVERS).map((c) => ['<span class="chg added">added</span>', nodeCell(c), esc(c.group ?? '—'), esc(formatMoney(c.amount, c.currency)), 'cost in the later period']), ...cost.removed.slice(0, TOP_MOVERS).map((c) => ['<span class="chg removed">removed</span>', nodeCell(c), esc(c.group ?? '—'), esc(formatMoney(c.amount, c.currency)), 'cost in the earlier period'])], { head: ['Change', 'Resource', t.Group, 'Amount', 'Period'], cols: ['11%', '31%', '22%', '18%', '18%'] })}</div>` : ''}`) : '';

  const body = [
    section('overview', 'Overview', 'Summary of changes', `${diff.scopeNote ? `<p class="callout warn"><strong>The two inventories cover different scopes.</strong> ${esc(diff.scopeNote)}</p>` : ''}${(diff.notes ?? []).filter((n) => n !== diff.scopeNote).map((n) => `<p class="callout warn">${esc(n)}</p>`).join('')}
<div class="grid2">
<div class="panel"><h3>Resources</h3>${bars([['Added', r.added.length, 'good'], ['Removed', r.removed.length, 'high'], ['Modified', r.modified.length, 'medium']], { label: 'Resource changes' })}</div>
<div class="panel"><h3>Property changes by area</h3>${areaCounts.length ? bars(areaCounts, { label: 'Property changes by area' }) : '<p class="muted">No property changed.</p>'}</div>
</div>
<p class="note">Compared by fully qualified resource ID. A resource counts as modified when a property in the newer inventory differs from the older one. Values that look like secrets are replaced with “${esc(SECRET_MARK)}” on both sides, so a changed secret shows as changed without showing either value.</p>`),
    section('sensitive', 'Review first', 'Network, security and identity changes', `<div class="panel long">${table(changeRows(sensitive), { head: ['Resource', 'Property', 'Before', 'After', 'Area'], cols: ['22%', '30%', '18%', '18%', '12%'], empty: 'No network, security or identity property changed.' })}</div>`),
    section('resources', 'Resources', 'Added and removed', `<div class="panel long">${table([...r.added.map(nodeRow('added')), ...r.removed.map(nodeRow('removed'))], { head: ['Change', 'Resource', t.Group, 'Resource ID'], cols: ['11%', '27%', '18%', '44%'], empty: 'No resource was added or removed.' })}</div>`),
    section('modified', 'Resources', 'Every property change', `<div class="panel long">${table(changeRows(changes), { head: ['Resource', 'Property', 'Before', 'After', 'Area'], cols: ['22%', '30%', '18%', '18%', '12%'], empty: 'No property changed.' })}</div>`),
    section('tag-changes', 'Tags', 'Tag changes', `<div class="panel long">${table((diff.tags ?? []).map((t) => [nodeCell(t.node), `<code>${esc(t.name)}</code>`, `<span class="chg ${t.change === 'changed' ? 'modified' : esc(t.change)}">${esc(t.change)}</span>`, t.before === undefined ? '<span class="muted">not set</span>' : `<span class="before">${valueCell(t.before)}</span>`, t.after === undefined ? '<span class="muted">not set</span>' : valueCell(t.after)]), { head: ['Resource', 'Tag', 'Change', 'Before', 'After'], cols: ['26%', '22%', '12%', '20%', '20%'], empty: 'No tag was added, removed or changed on a resource that is in both inventories.' })}</div>`),
    // Shown only when both inventories carry the same tag filter and a resource left or joined it.
    (r.leftFilter?.length || r.joinedFilter?.length) ? section('tag-filter', 'Scope', 'Tag filter', `<p class="callout warn">Both inventories hold only resources that match the same tag filter. A resource found in one of them only is listed here, not as removed or added: the inventory cannot tell a deleted resource from one whose tag was removed or changed, or a new resource from one that was newly tagged.</p><div class="panel long">${table([...(r.leftFilter ?? []).map((n) => [nodeCell(n), 'No longer matches the tag filter', 'Deleted, or the tag was removed or changed']), ...(r.joinedFilter ?? []).map((n) => [nodeCell(n), 'Now matches the tag filter', 'New, or newly tagged'])], { head: ['Resource', 'What was seen', 'What it can mean'], cols: ['40%', '28%', '32%'], empty: '' })}</div>`) : '',
    // Shown only when something was left out: what, from which side, and why.
    (r.notCompared?.length || diff.summary?.notCompared || (diff.notes ?? []).length) ? section('not-compared', 'Coverage', 'Not compared', `<p class="callout warn">What is listed here was left out of the comparison because one of the two inventories did not read it. It is not reported as added, removed or resolved: not read does not mean deleted, created or fixed.</p>
${(diff.notes ?? []).length ? `<div class="panel"><h3>Parts left out, and why</h3><ul>${diff.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
<div class="panel long"><h3>Resources found in one inventory only, where the other did not read them</h3>${table((r.notCompared ?? []).map((x) => [nodeCell(x.node), esc(x.missingFrom === 'later' ? 'The later inventory' : 'The earlier inventory'), esc({ 'resources-partly-read': 'That inventory holds only part of the resources: reading them stopped before the end.', 'outside-filter': 'That inventory was narrowed to certain resource types or regions, and this resource is outside them.', 'outside-scope': 'That inventory was narrowed to a smaller scope, and this resource is outside it or cannot be told apart from one that is.', [`${profile.keys.account}-not-read`]: 'That inventory did not read the part of the scope this resource is in.', }[x.reason] ?? x.reason), `<code>${esc(x.node.nativeId ?? x.node.id)}</code>`]), { head: ['Resource', 'Missing from', 'Why it is not compared', 'Resource ID'], cols: ['22%', '16%', '26%', '36%'], empty: 'No resource was left out.' })}</div>${diff.summary?.notCompared ? `\n<p class="note">Also left out for the same reason: ${esc(diff.summary.notCompared.links)} link(s) and ${esc(diff.summary.notCompared.findings)} finding(s) of those resources.</p>` : ''}`) : null,
    section('links', 'Relationships', 'Links added and removed', `<div class="panel long">${table([...diff.links.added.map(linkRow('added')), ...diff.links.removed.map(linkRow('removed'))], { head: ['Change', 'From', 'Relationship', 'To'], cols: ['11%', '30%', '29%', '30%'], empty: 'No link was added or removed.' })}</div>`),
    section('access', 'Access', 'Role assignments added and removed', `<div class="panel long">${table([...diff.permissions.added.map(permRow('added')), ...diff.permissions.removed.map(permRow('removed'))], { head: ['Change', 'Role', 'Principal', 'Scope'], cols: ['11%', '22%', '37%', '30%'], empty: 'No role assignment was added or removed, or role assignments were not read in both inventories.' })}</div>`),
    section('findings', 'Security and governance', 'Findings: new and resolved', `<div class="panel long">${table([...diff.findings.added.slice().sort(bySeverity).map(findRow('removed', 'new')), ...diff.findings.resolved.slice().sort(bySeverity).map(findRow('added', 'resolved'))], { head: ['Change', 'Severity', 'Finding', 'Basis'], cols: ['12%', '12%', '48%', '28%'], empty: 'No finding appeared or was resolved.' })}</div>`),
    costSection,
  ].filter(Boolean).join('\n');

  return reportShell({
    title: title ?? 'Infrastructure change report',
    eyebrow: 'Infrastructure change report',
    subtitle: `What changed between ${beforeLabel ?? diff.before?.retrievedAt ?? 'the earlier inventory'} and ${afterLabel ?? diff.after?.retrievedAt ?? 'the later inventory'}.`,
    meta: [['Earlier inventory', `${diff.before?.path ?? ''} ${diff.before?.retrievedAt ? `(${diff.before.retrievedAt})` : ''}`.trim() || 'not recorded'], ['Later inventory', `${diff.after?.path ?? ''} ${diff.after?.retrievedAt ? `(${diff.after.retrievedAt})` : ''}`.trim() || 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas'], ['Method', 'Comparison of two read-only inventories']],
    stats: [['Resources changed', total], ['Added', r.added.length], ['Removed', r.removed.length, r.removed.length > 0], ['Network / security changes', sensitive.length, sensitive.length > 0]],
    body, generator, iconDataUri, backLink,
  });
}

/** IT audit evidence: scope, method, inventory, access and findings, each with its source in the inventory file. */
export function auditReport({ graph, inventory, title, generator, iconDataUri, backLink, inventoryPath, inventorySha256, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const permKey = sectionKey(profile, 'permissions');
  const permOption = sectionOf(profile, permKey)?.option;
  const { byId, subName, resolved, findings, where } = context(graph);
  const perms = graph.permissions ?? [];
  const sections = graph.discovery?.sections ?? {};
  const src = graph.sources[0] ?? {};
  const cite = (evidence) => (evidence?.[0] ? `<code>${esc(evidence[0].field)}</code>${evidence[0].line ? ` <span class="muted small">line ${evidence[0].line}</span>` : ''}` : '—');
  const collected = inventory.collectedWith ?? {};
  const method = [
    ['Scope', esc(scopeText(inventory, profile))],
    ['Retrieved (UTC)', esc(inventory.retrievedAt ?? 'not recorded')],
    ['Source', esc(src.kind === 'fixture' ? 'Fictional sample inventory' : t.sourceQueries)],
    ['Inventory file', `<code>${esc(inventoryPath ?? src.path ?? 'not recorded')}</code>`],
    ...(inventorySha256 ? [['Inventory SHA-256', `<code>${esc(inventorySha256)}</code>`]] : []),
    ...(Object.keys(collected).length ? [['Collected with', esc(Object.entries(collected).map(([k, v]) => `${k} ${v}`).join(', '))]] : []),
    ['Report generated by', esc(generator ?? 'SpartanAtlas')],
    ['Changes made to the environment', 'None. Discovery only reads.'],
  ];
  const inventoryRows = resolved.slice().sort((a, b) => String(a.scope.account).localeCompare(String(b.scope.account)) || String(a.scope.group).localeCompare(String(b.scope.group)) || a.typeLabel.localeCompare(b.typeLabel) || a.name.localeCompare(b.name))
    .map((n) => [esc(n.name), esc(n.typeLabel), esc(n.scope.group ?? '—'), esc(subName(n.scope.account)), esc(n.scope.region ?? '—'), n.evidence?.[0]?.line ? String(n.evidence[0].line) : '—']);
  const linkRows = graph.edges.map((e) => [esc(byId.get(e.from)?.name ?? e.from), esc(e.kind), esc(byId.get(e.to)?.name ?? e.to), e.derivation === 'inferred' ? `${e.basis === 'runtime-observed' ? 'Recorded in telemetry' : 'Inferred'}<div class="muted small">${esc(e.reason ?? '')}</div>${e.basis ? `<div class="muted small">Class: ${esc(e.basis)}${e.confidence ? `, ${esc(e.confidence)} confidence` : ''}</div>` : ''}` : byId.get(e.to)?.status === 'unresolved' || byId.get(e.from)?.status === 'unresolved' ? 'Stated; other end not read' : 'Stated by a field', cite(e.evidence)]);
  const permRows = perms.map((p) => [esc(p.role), `${principalWithType(p)}${p.principal.node != null ? `<div class="muted small">${esc(byId.get(p.principal.node)?.name ?? '')}</div>` : ''}`, `${esc(kindLabel(profile, p.scope.kind))}: ${esc(p.scope.name ?? '')}`, cite(p.evidence)]);
  const findingEvidence = findings.map((f) => [severityBadge(f.severity), esc(f.title), where(f), esc(certaintyText(f, profile)), cite(f.evidence)]);

  const body = [
    section('method', 'Evidence', 'Scope and method', `<div class="panel">${table(method, { cls: 'list', cols: ['30%', '70%'] })}</div>
<div class="panel"><h3>Coverage</h3>${table(coverageRows(sections, { profile }), { head: ['Part', 'Result', 'Detail'], cols: ['40%', '24%', '36%'] })}</div>
<p class="callout"><strong>How to verify.</strong> Every row below names the field, and where known the line, in the inventory file it was read from. The inventory file is the evidence: keep it with this report. Its SHA-256 above lets a reviewer confirm the report was produced from that exact file. ${esc(profile.text.visibleOnlyNote)}</p>`),
    hierarchyTree(graph, profile) ? section('structure', 'Evidence', t.hierarchy, `<div class="panel long">${hierarchyTree(graph, profile)}</div>`) : '',
    section('inventory', 'Evidence', `Resource inventory (${resourceCounts(graph).childRecords ? resourceCountText(graph) : resolved.length})`, `<div class="panel long">${table(inventoryRows, { head: ['Name', 'Type', t.Group, t.Account, 'Region', 'Line'], cols: ['24%', '20%', '18%', '18%', '12%', '8%'], empty: 'No resources.' })}</div>`),
    section('access', 'Evidence', `Access: role assignments (${String(countOrState(perms.length, readState(sections, [permKey]))).toLowerCase()})`, `<div class="panel long">${table(permRows, { head: ['Role', 'Principal', 'Scope', 'Source field'], cols: ['20%', '32%', '24%', '24%'], empty: ['ok', 'empty'].includes(sections[permKey]?.status) ? profile.text.noPermissionsReturnedAudit : ['denied', 'error', 'unavailable'].includes(sections[permKey]?.status) ? joinSentences([`Role assignments could not be read: ${sections[permKey].message ?? sections[permKey].status}`]) : `Role assignments were not requested.${permOption ? ` Run discovery with ${permOption}.` : ''}` })}</div>${perms.length ? `\n<p class="note">${principalNamesNote(sections, profile)}</p>` : ''}`),
    auditGovernanceSection({ graph, profile }),
    section('findings', 'Evidence', `Findings (${findings.length})`, `<div class="panel long">${table(findingEvidence, { head: ['Severity', 'Finding', 'Where', 'Basis', 'Source field'], cols: ['10%', '30%', '22%', '18%', '20%'], empty: 'No findings were recorded.' })}</div>
<p class="note">“Potential” findings are settings read from configuration. They are not confirmed vulnerabilities and were not tested.</p>`),
    section('links', 'Evidence', `Relationships (${graph.edges.length})`, `<div class="panel long">${table(linkRows, { head: ['From', 'Relationship', 'To', 'Basis', 'Source field'], cols: ['20%', '16%', '20%', '18%', '26%'], empty: 'No links.' })}</div>`),
  ].join('\n');

  return reportShell({
    title: title ?? `IT audit evidence: ${scopeText(inventory, profile)}`,
    eyebrow: 'IT audit evidence report',
    subtitle: 'What was read, from where, and the source field behind every statement.',
    meta: [['Scope', scopeText(inventory, profile)], ['Retrieved', inventory.retrievedAt ?? 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas'], ['Method', t.method]],
    stats: [['Resources', resourceCounts(graph).resources], ['Relationships', graph.edges.length], ['Role assignments', countOrState(perms.length, readState(sections, [permKey]))], ['Findings', findings.length]],
    body, generator, iconDataUri, backLink,
  });
}
