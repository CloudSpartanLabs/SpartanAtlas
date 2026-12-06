// Documentation sections: every part of the technical documentation as a named unit.
//
// A section has an id, a title, audience tags and a `data(graph, inventory, ctx)`
// function that returns a provider-neutral block model. Nothing here is HTML, Word or
// Markdown: the renderers (src/report/document.mjs, src/export/markdown.mjs) turn the
// same blocks into each format, so a section reads the same everywhere.
//
// Blocks (all text is plain text; a renderer escapes it for its own format):
//   { type: 'heading', text, level: 2|3 }
//   { type: 'para', text, style?: 'note' }
//   { type: 'list', items: [text] }
//   { type: 'tree', items: [{ label, kind?, note?, children: [...] }] }
//   { type: 'facts', key?, rows: [[label, value]] }
//   { type: 'table', key, title?, columns: [{ label, width, mono? }], rows: [[cell]], severityColumn?, total?, empty? }
//   { type: 'bars', key, title, items: [{ label, value, tone? }] }
//   { type: 'callout', tone: 'info'|'warn', title?, text }
//
// The data comes from the functions the reports and exports already use (summarize,
// buildTables, networkModel, analyzeCosts, crossBoundaryLinks, compareSnapshots,
// keyFacts), so a number in a document is the same number as in a report.
//
// Wording rules kept here: reported / potential / inferred / unresolved are named as
// such; a part that was not read is never shown as zero, absent or clean; configured
// connectivity is not verified reachability; nothing is a compliance certification.
// Every provider word comes from the provider profile of the graph.

import { summarize } from '../analysis/summary.mjs';
import { groupStates } from '../graph/child-records.mjs';
import { crossBoundaryLinks } from '../analysis/trace.mjs';
import { analyzeCosts, costState, formatMoney, formatAmount, noCostText } from '../analysis/cost.mjs';
import { ACCESS_CAVEAT } from '../analysis/access.mjs';
import { buildTables } from '../export/tables.mjs';
import { linkBasis } from '../graph/graph.mjs';
import { assignByTag } from '../render/atlas-options.mjs';
import { profileOf, sectionKey, sectionKeys, sectionOf, discoveryHint, kindLabel, sourceLabel } from '../providers/registry.mjs';
import { networkModel } from './network-page.mjs';
import { governanceHighlights, detailPart } from './governance-sections.mjs';
import { keyFacts, redact, flatten } from './facts.mjs';
import { scopeText, resourcesPartial, PARTIAL_RESOURCES_TEXT } from './shell.mjs';
import { joinSentences } from '../analysis/section-status.mjs';

export const DETAIL_LEVELS = ['summary', 'standard', 'full'];
/** Most rows one table shows at each detail level. More rows are counted and pointed to the exports. */
export const ROW_LIMITS = { summary: 15, standard: 200, full: 5000 };
/** Most resources whose configuration is written out one by one. */
export const RESOURCE_LIMITS = { summary: 0, standard: 400, full: 2000 };
/** Tag names tried, in order, for the workload view when no tag is named. */
export const WORKLOAD_TAGS = ['application', 'app', 'workload', 'service', 'project', 'system'];

const SEVERITIES = ['high', 'medium', 'low', 'info'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };
const FAILED = ['denied', 'error', 'unavailable'];
const READ = ['ok', 'empty'];
const BASIS_TEXT = {
  explicit: ['Explicit', 'A field of one resource names the other by its identifier, and both are in the inventory.'],
  'configuration-derived': ['Configuration-derived', 'A setting names the other resource by something other than its identifier, such as a host name or an address.'],
  'runtime-observed': ['Runtime-observed', 'An optional runtime record names both ends.'],
  inferred: ['Inferred', 'Nothing names the link directly; it was derived, and the reason is recorded with the link.'],
  unresolved: ['Unresolved', 'A field names a resource that is not in this inventory: outside the scope, or not readable by the account.'],
};
const KIND_TEXT = { recommendation: 'Recommendation', compliance: 'Policy result', security: 'Security assessment', exposure: 'Possible exposure', unused: 'Possibly unused', permission: 'Broad permission', 'user-rule': 'Your own rule' };

const lower = (v) => String(v ?? '').toLowerCase();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** Inventory text as it may be shown: anything that looks like a secret is replaced. */
const safe = (v) => (v === null || v === undefined ? '' : String(redact(String(v)).value));
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en');
const tally = (list, keyOf) => {
  const m = new Map();
  for (const x of list) { const k = keyOf(x); if (k !== null && k !== undefined && k !== '') m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
};

// ---------------------------------------------------------------- block builders

export const heading = (text, level = 2) => ({ type: 'heading', text, level });
export const para = (text, style) => ({ type: 'para', text, ...(style ? { style } : {}) });
export const note = (text) => para(text, 'note');
export const list = (items) => ({ type: 'list', items: items.filter(Boolean) });
export const callout = (text, { tone = 'info', title } = {}) => ({ type: 'callout', tone, ...(title ? { title } : {}), text });
export const facts = (rows, key) => ({ type: 'facts', ...(key ? { key } : {}), rows: rows.filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== '') });
export const bars = (key, title, items) => ({ type: 'bars', key, title, items: items.map(([label, value, tone]) => ({ label: String(label), value, ...(tone ? { tone } : {}) })) });

const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));

/**
 * A table block. Rows beyond the detail level's limit are left out and counted.
 * @param columns [{ label, width, mono? }]   rows: arrays of cells
 */
export function table(ctx, key, columns, rows, { title, severityColumn, empty, limit } = {}) {
  const max = limit ?? ctx.rowLimit;
  const shown = rows.length > max ? rows.slice(0, max) : rows;
  return {
    type: 'table', key, ...(title ? { title } : {}), columns,
    rows: shown.map((r) => r.map(cellText)),
    ...(Number.isInteger(severityColumn) ? { severityColumn } : {}),
    ...(rows.length > shown.length ? { total: rows.length } : {}),
    ...(empty ? { empty } : {}),
  };
}

/** Columns of an export table picked by key: spec [[key, width, { label?, mono? }?]]. */
function pick(ctx, key, source, spec, { rows, title, severityKey, empty, limit } = {}) {
  const wanted = spec.map(([k, width, o = {}]) => ({ k, width, o, column: source.columns.find((c) => c.key === k) })).filter((w) => w.column);
  return table(ctx, key,
    wanted.map((w) => ({ label: w.o.label ?? w.column.label ?? w.k, width: w.width, ...(w.o.mono ? { mono: true } : {}) })),
    (rows ?? source.rows).map((r) => wanted.map((w) => r[w.k])),
    { title, empty, limit, severityColumn: severityKey ? wanted.findIndex((w) => w.k === severityKey) : undefined });
}

// ---------------------------------------------------------------- context

/**
 * Everything the sections share for one document.
 * @param o.detail          'summary' | 'standard' | 'full'
 * @param o.diff            a compareSnapshots result, when an earlier inventory was supplied
 * @param o.compareLabel    how the earlier inventory is named in the text
 * @param o.inventoryPath, o.inventorySha256, o.generator   for the audit evidence
 * @param o.workloadTag     the tag that names a workload
 * @param o.selectionText   a sentence part naming the selection, when the graph was narrowed
 * @param o.rules           the result of evaluateRules, when the user's own rules were applied
 * @param o.intro           the opening paragraph of the documentation profile
 */
export function documentContext(graph, inventory, o = {}) {
  const profile = profileOf(o.profile ?? graph);
  const detail = DETAIL_LEVELS.includes(o.detail) ? o.detail : 'standard';
  const sections = graph.discovery?.sections ?? {};
  let tables = null;
  let summary = null;
  let cross = null;
  let cost = null;
  let records = null;
  const ctx = {
    graph, inventory: inventory ?? {}, profile, t: profile.terms, k: profile.keys, detail,
    rowLimit: ROW_LIMITS[detail], resourceLimit: RESOURCE_LIMITS[detail],
    diff: o.diff ?? null, compareLabel: o.compareLabel ?? null,
    inventoryPath: o.inventoryPath ?? null, inventorySha256: o.inventorySha256 ?? null, generator: o.generator ?? 'SpartanAtlas',
    workloadTag: o.workloadTag ?? null, selectionText: o.selectionText ?? null, rules: o.rules ?? null, intro: o.intro ?? null,
    sections,
    byId: new Map((graph.nodes ?? []).map((n) => [n.id, n])),
    resolved: (graph.nodes ?? []).filter((n) => n.status === 'resolved'),
    get tables() { return (tables ??= buildTables(graph, ctx.inventory, { generator: ctx.generator, profile })); },
    tableNamed(name) { return ctx.tables.find((x) => x.name === name) ?? null; },
    get summary() { return (summary ??= summarize(graph, { profile })); },
    get cross() { return (cross ??= crossBoundaryLinks(graph)); },
    get cost() { return (cost ??= analyzeCosts(graph)); },
    get records() {
      if (!records) { try { records = Array.isArray(ctx.inventory.resources) ? profile.inventory.recordsByNode(graph, ctx.inventory) : new Map(); } catch { records = new Map(); } }
      return records;
    },
    wasRead: (key) => READ.includes(sections[key]?.status),
    accountName(id) {
      if (!id) return '';
      const hit = (graph.containers ?? []).find((c) => c.kind === 'account' && lower(String(c.nativeId ?? c.id).split('/').pop()) === lower(id));
      return hit?.name ?? id;
    },
  };
  return ctx;
}

/** What to say about a part of discovery that is not there: a callout block, or null when it was read. */
function partNote(ctx, key, label) {
  const s = ctx.sections[key];
  const name = label ?? sectionOf(ctx.profile, key)?.label ?? key;
  if (!s || s.status === 'not-requested') return callout(`${name}: not requested, so not shown. That is not the same as none. ${discoveryHint(ctx.profile, key)}`);
  if (FAILED.includes(s.status)) return callout(`${safe(s.message ?? s.status)} This is not the same as none.`, { tone: 'warn', title: `${name} could not be read` });
  return null;
}

/** The same for a part of the governance detail, by its neutral name. */
function detailNote(ctx, part, present) {
  const p = detailPart(ctx.graph, ctx.profile, part);
  if (FAILED.includes(p.status)) return callout(`${safe(p.message ?? p.status)}${present ? ' The rows below are what was read; others may exist.' : ' This is not the same as none.'}`, { tone: 'warn', title: `${p.label} ${present ? 'could only be read in part' : 'could not be read'}` });
  if (!present) return callout(`${p.label}: ${READ.includes(p.status) ? 'recorded as read, and nothing was returned to this account.' : `not requested, so not shown. That is not the same as none.${p.key ? ` ${discoveryHint(ctx.profile, p.key)}` : ''}`}`);
  return null;
}

const where = (ctx, f) => {
  const n = f.node !== null && f.node !== undefined ? ctx.byId.get(f.node) : null;
  if (n) return `${safe(n.name)} (${n.typeLabel}${n.scope?.group ? `, ${safe(n.scope.group)}` : ''})`;
  return f.target ? safe(f.target) : 'The scope as a whole';
};
const basisOf = (ctx, f) => (f.certainty === 'reported'
  ? `Reported by ${f.source === 'spartanatlas' ? 'SpartanAtlas' : sourceLabel(ctx.profile, f.source)}`
  : f.source === 'user-rule' ? 'Potential: your own rule' : 'Potential: read from configuration');
const bySeverity = (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || byText(a.title, b.title);
const FINDING_COLUMNS = [{ label: 'Severity', width: 9 }, { label: 'Finding', width: 30 }, { label: 'Where', width: 24 }, { label: 'Basis', width: 17 }, { label: 'Detail', width: 30 }];
const findingRows = (ctx, findings) => findings.slice().sort(bySeverity).map((f) => [SEVERITY_LABEL[f.severity] ?? f.severity, safe(f.title), where(ctx, f), `${basisOf(ctx, f)} · ${KIND_TEXT[f.kind] ?? f.kind}`, safe(f.detail ?? '')]);
const severityBars = (key, title, findings) => bars(key, title, SEVERITIES.map((s) => [SEVERITY_LABEL[s], findings.filter((f) => f.severity === s).length, s]));

// ---------------------------------------------------------------- sections

function overview(graph, inventory, ctx) {
  const { profile, t } = ctx;
  const s = ctx.summary;
  const findings = graph.findings ?? [];
  const accounts = s.containers.accounts;
  const notAsked = sectionKeys(profile, 'reported').filter((key) => !ctx.sections[key] || ctx.sections[key].status === 'not-requested');
  const cost = ctx.cost;
  const savings = cost.available ? cost.unused.totals.filter((x) => x.amount > 0) : [];
  const highlights = [
    `${plural(s.resources.count, 'resource')}${s.resources.childRecords ? ` and ${plural(s.resources.childRecords, 'child record')}` : ''} in ${plural(s.containers.groups - s.containers.emptyGroups - (s.containers.unreadGroups?.length ?? 0), t.group, t.groups)}${accounts > 1 ? ` across ${accounts} ${t.accounts}` : ''}, connected by ${plural(s.links.total, 'link')}.`,
    s.links.crossGroup ? `${plural(s.links.crossGroup, 'link')} cross ${t.aGroup} boundary${s.links.crossAccount ? `, and ${s.links.crossAccount} of them cross ${t.anAccount} boundary` : ''}.` : `No link between two resources in this inventory crosses ${t.aGroup} boundary.`,
    findings.length
      ? `${plural(findings.length, 'finding')}: ${s.findings.byCertainty.reported} reported by ${t.providerServices} and ${s.findings.byCertainty.potential} potential, read from configuration.${notAsked.length ? ` ${profile.text.reportedServicesShort} data was not requested for this inventory, so their findings are not included.` : ''}`
      : `No findings were recorded.${notAsked.length ? ` ${profile.text.reportedServicesAll} were not requested, so this says nothing about what they would report.` : ''}`,
    s.permissions.privilegedBroad ? `${plural(s.permissions.privilegedBroad, 'role assignment')} ${profile.permissions.broadGrant}` : null,
    s.containers.emptyGroups ? `${plural(s.containers.emptyGroups, t.group, t.groups)} ${s.containers.emptyGroups === 1 ? 'is' : 'are'} empty.` : null,
    s.containers.unreadGroups?.length ? `No resources were read in ${plural(s.containers.unreadGroups.length, t.group, t.groups)}. ${s.containers.unreadGroups[0].reason} That does not mean ${s.containers.unreadGroups.length === 1 ? 'it is' : 'they are'} empty.` : null,
    ...(s.containers.childOnlyGroups ?? []).map((g) => `${t.Group} ${g.name} has no resources of its own; ${plural(g.childRecords, 'child record')}.`),
    s.resources.unresolved ? `${plural(s.resources.unresolved, 'resource')} ${s.resources.unresolved === 1 ? 'is named by a field but was' : 'are named by a field but were'} not read, usually because they are outside the scope or not readable by the account.` : null,
    cost.available ? (cost.totals.length
      ? `Cost: ${cost.totals.map((x) => formatMoney(x.amount, x.currency)).join(' and ')} ${cost.kindText.toLowerCase()} for ${cost.period.text}${cost.narrowed ? ' (selected resources only)' : ''}.${savings.length ? ` Resources that look unused account for up to ${savings.map((x) => formatMoney(x.amount, x.currency)).join(' and ')} of it: a potential saving, not a confirmed one.` : ''}`
      : cost.narrowed ? `Cost: ${noCostText(cost, { period: true })}` : `Cost: the billing data reported no cost for ${cost.period.text}.`) : null,
    ...governanceHighlights(graph, profile).map(safe),
    ctx.rules ? `Your own rules${ctx.rules.name ? ` (${safe(ctx.rules.name)})` : ''}: ${plural(ctx.rules.rules, 'rule')} evaluated, ${plural(ctx.rules.findings.length, 'potential finding')}. They are your organisation's own checks, not a compliance certification.` : null,
  ];
  const missing = s.discovery.missing.filter((x) => FAILED.includes(x.status));
  return [
    ...(ctx.intro ? [para(ctx.intro)] : []),
    facts([
      ['Scope', scopeText(inventory, profile)],
      ...(ctx.selectionText ? [['Selection', ctx.selectionText]] : []),
      ['Retrieved', inventory.retrievedAt ?? s.source.retrievedAt ?? 'not recorded'],
      ['Method', inventory.source === 'fixture' ? `Fictional sample. ${t.method}` : t.method],
    ], 'scope'),
    heading('At a glance'),
    list(highlights),
    ...(resourcesPartial(graph) || missing.length ? [callout(`${resourcesPartial(graph) ? `${PARTIAL_RESOURCES_TEXT} ` : ''}${missing.map((x) => joinSentences([`${x.label}: ${safe(x.message ?? x.status)}`])).join(' ')}`.trim(), { tone: 'warn', title: 'Incomplete discovery' })] : []),
    bars('by-category', 'Resources by category', s.byCategory.map((x) => [cap(x.category), x.count])),
    ...(findings.length ? [severityBars('findings-by-severity', 'Findings by severity', findings)] : []),
  ];
}

function scope(graph, inventory, ctx) {
  const { profile } = ctx;
  const s = ctx.summary;
  const summaryRows = ctx.tableNamed('Summary')?.rows ?? [];
  const scopeRows = summaryRows.filter((r) => /^Discovery scope: /.test(String(r.item))).map((r) => [cap(String(r.item).replace(/^Discovery scope: /, '')), r.value]);
  const parts = s.discovery.sections;
  const gaps = parts.filter((p) => !p.complete);
  const blocks = [
    para('What this document covers, and which parts of discovery were read. A part that was denied, unavailable or not requested is not a clean result: what it would have shown is simply not in this document.'),
    heading('Scope'),
    facts([['Scope', scopeText(inventory, profile)], ...scopeRows, ...(ctx.selectionText ? [['Selection for this document', ctx.selectionText]] : [])], 'scope'),
  ];
  if (graph.selection) blocks.push(note(`This document covers a selection of the inventory: ${plural(graph.selection.resources ?? 0, 'resource')}${graph.selection.childRecords ? ` and ${plural(graph.selection.childRecords, 'child record')}` : ''}${graph.selection.context ? `, plus ${plural(graph.selection.context, 'linked resource')} outside the selection named for context` : ''}.`));
  blocks.push(heading('What was read'));
  if (resourcesPartial(graph)) blocks.push(callout(PARTIAL_RESOURCES_TEXT, { tone: 'warn', title: 'The resource list is partial' }));
  blocks.push(parts.length
    ? table(ctx, 'coverage', [{ label: 'Part', width: 30 }, { label: 'Result', width: 22 }, { label: 'Detail', width: 40 }], parts.map((p) => [p.label, p.text ?? p.status, safe(p.message ?? (p.count !== undefined && p.count !== null ? plural(p.count, 'record') : ''))]), { limit: 500 })
    : note('This inventory does not record which parts of discovery were read.'));
  blocks.push(heading('Permissions and gaps'));
  blocks.push(gaps.length
    ? table(ctx, 'gaps', [{ label: 'Part', width: 26 }, { label: 'What is missing as a result', width: 44 }, { label: 'How to include it', width: 30 }],
      gaps.map((p) => [p.label, p.partial ? 'Only part of it was read: what is shown is what was read, and more may exist.' : sectionOf(profile, p.name)?.missing ?? 'What this part would have shown is not in this document.', FAILED.includes(p.status) ? 'The collecting account needs read access to this part. Nothing else was tried.' : discoveryHint(profile, p.name)]), { limit: 500 })
    : note('Every part of discovery that this inventory records was read.'));
  blocks.push(note(profile.text.readOnlyNote));
  return blocks;
}

function howToRead(graph, inventory, ctx) {
  const { profile } = ctx;
  return [
    list([
      `"Reported" means a provider service said it (${profile.text.reportedServices}). The finding is theirs; this document repeats it.`,
      '"Potential" means SpartanAtlas, or one of your own rules, read a setting that often matters. It is a prompt to check, not a confirmed vulnerability: the setting may be intended, and other controls that this inventory does not show may apply.',
      '"Inferred" means a link was derived rather than stated by a field. "Unresolved" means a field names a resource that is not in this inventory.',
      'A configured link is not verified reachability: nothing was connected to, scanned or tested.',
      'Dependency and impact statements are possible impact read from configuration, not a prediction.',
      'A part that was not read is said to be not read. It is never shown as zero, absent, removed or resolved.',
      'Values that look like secrets are replaced with "[secret: value not shown]". The match is by name and shape, so read this document before you share it.',
      'Nothing in this document is a certification of compliance with any standard or framework.',
    ]),
    note(profile.text.visibleOnlyNote),
  ];
}

function hierarchy(graph, inventory, ctx) {
  const { profile, t, k } = ctx;
  const containers = graph.containers ?? [];
  const blocks = [];
  if (containers.length) {
    const children = new Map();
    for (const c of containers) { const key = c.parent ?? ''; if (!children.has(key)) children.set(key, []); children.get(key).push(c); }
    const states = groupStates(graph);
    const known = new Set(containers.map((c) => c.id));
    const walk = (parent, depth) => (depth > 40 ? [] : (children.get(parent) ?? []).slice().sort((a, b) => byText(b.kind, a.kind) || byText(a.name, b.name)).map((c) => ({
      kind: kindLabel(profile, c.kind), label: safe(c.name),
      ...(c.kind === 'group' ? { note: states.get(c.id)?.label ?? 'empty' } : {}),
      children: walk(c.id, depth + 1),
    })));
    // A container whose parent was not read is shown at the top, not dropped.
    const roots = [...walk('', 0), ...containers.filter((c) => c.parent && !known.has(c.parent)).flatMap((c) => walk(c.parent, 0))];
    blocks.push({ type: 'tree', items: roots });
  } else {
    blocks.push(partNote(ctx, sectionKey(profile, 'containers')) ?? note(`This inventory does not record ${t.hierarchyLower}.`));
  }
  const accounts = ctx.tableNamed(t.Accounts);
  const groups = ctx.tableNamed(t.Groups);
  if (accounts) blocks.push(heading(t.Accounts), pick(ctx, 'accounts', accounts, [['name', 22], ['id', 26, { mono: true }], [k.containerPath, 22], [k.groups, 10], ['resources', 10]]));
  if (groups) blocks.push(heading(t.Groups), pick(ctx, 'groups', groups, [['name', 24], [k.account, 20], ['region', 12], ['resources', 10], ['tags', 26]]));
  return blocks;
}

function inventoryByGroup(graph, inventory, ctx) {
  const { t, k } = ctx;
  const s = ctx.summary;
  const resources = ctx.tableNamed('Resources');
  const blocks = [
    para(`Resources by ${t.group}. The full properties of every resource are in the details report, and every column is in the Excel export.`),
    bars('largest-groups', `Largest ${t.groups}`, s.byGroup.filter((g) => g.count > 0).slice(0, 12).map((g) => [safe(g.name), g.count])),
    table(ctx, 'groups', [{ label: t.Group, width: 30 }, { label: t.Account, width: 30 }, { label: 'Resources', width: 12 }], s.byGroup.map((g) => [safe(g.name), safe(g.accountName ?? g.account ?? ''), g.count])),
  ];
  if (ctx.detail === 'summary' || !resources) return blocks;
  const inScope = resources.rows.filter((r) => lower(r.inSelection) !== 'no');
  const context = resources.rows.length - inScope.length;
  if (context) blocks.push(note(`${plural(context, 'linked resource')} outside the selection ${context === 1 ? 'is' : 'are'} not listed here.`));
  const byGroup = new Map();
  for (const r of inScope) { const key = `${r[k.group] || `No ${t.group}`}\u0000${r[k.account] ?? ''}`; if (!byGroup.has(key)) byGroup.set(key, []); byGroup.get(key).push(r); }
  for (const key of [...byGroup.keys()].sort(byText)) {
    const rows = byGroup.get(key);
    const [name, account] = key.split('\u0000');
    blocks.push(heading(`${name} (${plural(rows.length, 'resource')})`, 3));
    if (account) blocks.push(note(`${t.Account}: ${account}`));
    blocks.push(pick(ctx, 'group-resources', resources, [['name', 22], ['type', 18], ['region', 10], ['size', 12], ['privateIp', 12], ['publicIp', 12], ['findings', 8]], { rows }));
  }
  return blocks;
}

function inventoryByType(graph, inventory, ctx) {
  const s = ctx.summary;
  return [
    para('Resources by category and by type, largest first. A type is the provider\'s own; the category is the neutral one SpartanAtlas gives it.'),
    bars('by-category', 'Resources by category', s.byCategory.map((x) => [cap(x.category), x.count])),
    table(ctx, 'by-type', [{ label: 'Type', width: 30 }, { label: 'Category', width: 14 }, { label: ctx.t.nativeType, width: 36, mono: true }, { label: 'Resources', width: 10 }], s.byType.map((x) => [x.label, cap(x.category), x.type, x.count])),
  ];
}

function inventoryByRegion(graph, inventory, ctx) {
  const s = ctx.summary;
  const regions = new Map();
  for (const n of ctx.resolved) { const key = n.scope?.region ?? ''; if (!regions.has(key)) regions.set(key, []); regions.get(key).push(n); }
  const rows = [...regions.entries()].sort((a, b) => b[1].length - a[1].length || byText(a[0], b[0])).map(([region, nodes]) => [
    region ? safe(region) : 'Not recorded', nodes.length, new Set(nodes.map((n) => lower(n.scope?.group)).filter(Boolean)).size,
    tally(nodes, (n) => n.typeLabel).slice(0, 4).map(([label, count]) => `${label} (${count})`).join(', '),
  ]);
  return [
    para('Where resources are. "Not recorded" means the inventory holds no region for the resource, as for a resource that is not tied to one.'),
    bars('by-region', 'Resources by region', s.byRegion.slice(0, 12).map((x) => [x.region ? safe(x.region) : 'Not recorded', x.count])),
    table(ctx, 'regions', [{ label: 'Region', width: 18 }, { label: 'Resources', width: 10 }, { label: ctx.t.Groups, width: 10 }, { label: 'Most common types', width: 50 }], rows),
  ];
}

function resourceConfiguration(graph, inventory, ctx) {
  const { profile, t, k } = ctx;
  const resources = ctx.tableNamed('Resources');
  const blocks = [para('Key facts of each resource, read from its configuration. Values that look like secrets are replaced.')];
  if (!resources) return [...blocks, note('This inventory lists no resources.')];
  if (ctx.detail === 'summary') return [...blocks, note('The summary level leaves out per-resource configuration. Use the standard or full level, or the details report, for it.')];
  const rows = resources.rows.filter((r) => lower(r.inSelection) !== 'no');
  if (ctx.detail === 'standard') {
    const byType = new Map();
    for (const r of rows) { if (!byType.has(r.type)) byType.set(r.type, []); byType.get(r.type).push(r); }
    for (const type of [...byType.keys()].sort(byText)) {
      blocks.push(heading(`${type} (${byType.get(type).length})`, 3));
      blocks.push(pick(ctx, 'type-resources', resources, [['name', 20], [k.group, 16], ['region', 10], ['keyFacts', 54, { label: 'Key facts' }]], { rows: byType.get(type) }));
    }
    blocks.push(note('The full level adds every property of every resource.'));
    return blocks;
  }
  // Full: one block per resource, with its key facts and every property.
  const nodes = ctx.resolved.slice().sort((a, b) => byText(a.scope?.group, b.scope?.group) || byText(a.typeLabel, b.typeLabel) || byText(a.name, b.name));
  const shown = nodes.slice(0, ctx.resourceLimit);
  if (nodes.length > shown.length) blocks.push(callout(`This section writes out the first ${shown.length} of ${nodes.length} resources. The details report and the JSON export hold every one.`, { tone: 'warn' }));
  for (const n of shown) {
    const record = ctx.records.get(n.id);
    blocks.push(heading(`${safe(n.name)} (${n.typeLabel})`, 3));
    blocks.push(facts([[t.Group, safe(n.scope?.group ?? '')], [t.Account, safe(ctx.accountName(n.scope?.account))], ['Region', safe(n.scope?.region ?? '')], ...(record ? keyFacts(record, profile) : []), ['Resource ID', safe(n.nativeId ?? n.id)]], 'key-facts'));
    if (record) {
      const { value } = redact(record);
      const properties = flatten(value.properties ?? {}, ['properties']).slice(0, 400).map(([path, v]) => [String(path), typeof v === 'string' ? v : JSON.stringify(v)]);
      if (properties.length) blocks.push(table(ctx, 'properties', [{ label: 'Property', width: 40, mono: true }, { label: 'Value', width: 60 }], properties, { limit: 400 }));
    }
  }
  return blocks;
}

function network(graph, inventory, ctx) {
  const { profile, t } = ctx;
  const model = networkModel(graph, profile);
  const name = (n) => safe(n?.name ?? '');
  const names = (nodes) => nodes.map(name).filter(Boolean).join(', ');
  // The address itself is a provider's own property: it is taken from the key facts of the record.
  const factsLine = (n) => { const record = ctx.records.get(n.id); return record ? keyFacts(record, profile).slice(0, 4).map(([label, v]) => `${label}: ${safe(v)}`).join('; ') : ''; };
  const blocks = [para('Networks, subnets and what connects them, as configured. Configured connectivity is not verified reachability: no address was contacted and no path was tested.')];
  if (!model.networks.length && !model.publicIps.length && !model.connections.length) return [...blocks, note('No network was found among the resources of this inventory. That says what the inventory holds, not that none exists.')];
  blocks.push(heading('Networks'));
  blocks.push(table(ctx, 'networks', [{ label: 'Network', width: 22 }, { label: 'Address space', width: 20 }, { label: t.Group, width: 20 }, { label: 'Subnets', width: 9 }, { label: 'Peered with', width: 24 }, { label: 'Linked name zones', width: 20 }],
    model.networks.map((n) => [name(n.node), safe(Array.isArray(n.addressSpace) ? n.addressSpace.join(', ') : n.addressSpace ?? ''), safe(n.node.scope?.group ?? ''), n.subnets.length, names(n.peers), names(n.dnsZones)])));
  const subnets = model.networks.flatMap((n) => n.subnets.map((sn) => [name(n.node), name(sn.node), safe(sn.prefix ?? ''), sn.placed.length, names(sn.securityGroups), names(sn.routeTables), names(sn.natGateways)]));
  blocks.push(heading('Subnets'));
  blocks.push(table(ctx, 'subnets', [{ label: 'Network', width: 20 }, { label: 'Subnet', width: 20 }, { label: 'Address range', width: 16 }, { label: 'Resources placed', width: 10 }, { label: 'Filtering', width: 18 }, { label: 'Routing', width: 16 }, { label: 'Outbound gateway', width: 16 }], subnets, { empty: 'No subnet was read.' }));
  if (ctx.detail !== 'summary') {
    const placed = model.networks.flatMap((n) => n.subnets.flatMap((sn) => sn.placed.map((p) => [name(n.node), name(sn.node), name(p.owner ?? p.node), (p.owner ?? p.node).typeLabel, safe(p.privateIp ?? ''), names(p.publicIps)])));
    blocks.push(heading('Resources placed in subnets'));
    blocks.push(table(ctx, 'placed', [{ label: 'Network', width: 18 }, { label: 'Subnet', width: 18 }, { label: 'Resource', width: 22 }, { label: 'Type', width: 18 }, { label: 'Private address', width: 14 }, { label: 'Public address', width: 16 }], placed, { empty: 'No resource is placed in a subnet in this inventory.' }));
  }
  blocks.push(heading('Peerings'));
  blocks.push(table(ctx, 'peerings', [{ label: 'Network', width: 30 }, { label: 'Peered with', width: 30 }, { label: 'Stated on', width: 20 }], model.peerings.map((p) => [name(p.a), name(p.b), p.both ? 'Both sides' : 'One side only'])
    , { empty: 'No peering was read.' }));
  blocks.push(heading(profile.network.topologyBesideHeading));
  blocks.push(table(ctx, 'connections', [{ label: 'From', width: 26 }, { label: 'Relationship', width: 22 }, { label: 'To', width: 26 }, { label: 'Source field', width: 30, mono: true }],
    model.connections.map((c) => [name(c.from), profile.relationshipText[c.kind] ?? c.kind, name(c.to), safe(c.evidence?.field ?? '')]), { empty: 'None was read.' }));
  if (model.routes.length) {
    blocks.push(heading('Next hops'));
    blocks.push(table(ctx, 'routes', [{ label: 'Route table', width: 26 }, { label: 'Next hop', width: 26 }, { label: 'Basis', width: 40 }], model.routes.map((r) => [name(r.from), name(r.to), r.inferred ? `Inferred: ${safe(r.reason ?? 'no reason recorded')}` : 'Stated by a field'])));
  }
  blocks.push(heading('Public addresses'));
  blocks.push(table(ctx, 'public-addresses', [{ label: 'Public address', width: 22 }, { label: 'Key facts', width: 30 }, { label: t.Group, width: 20 }, { label: 'Used by', width: 26 }],
    model.publicIps.map((p) => [name(p.node), factsLine(p.node), safe(p.node.scope?.group ?? ''), names(p.usedBy) || 'Nothing in this inventory']), { empty: 'No public address was read.' }));
  blocks.push(note('A public address shows where something could be reached from outside if rules allow it. Whether it is reachable was not tested.'));
  return blocks;
}

/** The tag that names a workload: the one given, else the first well-known name any resource carries. */
export function workloadTagOf(graph, given) {
  if (given) return String(given);
  const names = new Set();
  for (const n of graph.nodes ?? []) for (const key of Object.keys(n.details?.tags ?? {})) names.add(lower(key));
  return WORKLOAD_TAGS.find((x) => names.has(x)) ?? null;
}

function workloads(graph, inventory, ctx) {
  const { t } = ctx;
  const tag = workloadTagOf(graph, ctx.workloadTag);
  const intro = para('Resources grouped into workloads by the value of one tag. A workload often spans more than one group; a resource without the tag is listed apart, never dropped.');
  if (!tag) return [intro, callout(`No resource carries one of the tags this view looks for (${WORKLOAD_TAGS.join(', ')}). Name the tag your organisation uses with --app-tag <name>.`)];
  const assign = assignByTag(graph, tag);
  const groups = new Map();
  for (const n of ctx.resolved) { const key = assign.get(n.id) ?? ''; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(n); }
  const findingsOf = tally((graph.findings ?? []).filter((f) => f.node !== null && f.node !== undefined), (f) => f.node);
  const findingCount = new Map(findingsOf);
  const keys = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || groups.get(b).length - groups.get(a).length || byText(a, b));
  const label = (key) => (key === '' ? `No "${safe(tag)}" tag` : safe(key));
  const rows = keys.map((key) => {
    const nodes = groups.get(key);
    return [label(key), nodes.length, new Set(nodes.map((n) => lower(n.scope?.group)).filter(Boolean)).size, new Set(nodes.map((n) => lower(n.scope?.account)).filter(Boolean)).size,
      tally(nodes, (n) => n.category).map(([c, count]) => `${c} (${count})`).join(', '), nodes.reduce((sum, n) => sum + (findingCount.get(n.id) ?? 0), 0)];
  });
  const blocks = [intro, facts([['Tag', safe(tag)], ['Workloads', keys.filter((x) => x !== '').length], ['Resources without the tag', (groups.get('') ?? []).length]], 'workload-tag'),
    table(ctx, 'workloads', [{ label: 'Workload', width: 24 }, { label: 'Resources', width: 10 }, { label: t.Groups, width: 10 }, { label: t.Accounts, width: 10 }, { label: 'Categories', width: 34 }, { label: 'Findings', width: 10 }], rows)];
  if (ctx.detail !== 'summary') {
    for (const key of keys.filter((x) => x !== '').slice(0, 100)) {
      const nodes = groups.get(key).slice().sort((a, b) => byText(a.typeLabel, b.typeLabel) || byText(a.name, b.name));
      blocks.push(heading(`${label(key)} (${plural(nodes.length, 'resource')})`, 3));
      blocks.push(table(ctx, 'workload-resources', [{ label: 'Resource', width: 28 }, { label: 'Type', width: 22 }, { label: t.Group, width: 22 }, { label: 'Region', width: 12 }, { label: 'Findings', width: 8 }],
        nodes.map((n) => [safe(n.name), n.typeLabel, safe(n.scope?.group ?? ''), safe(n.scope?.region ?? ''), findingCount.get(n.id) ?? 0])));
    }
  }
  return blocks;
}

function dependencies(graph, inventory, ctx) {
  const { profile, t, k } = ctx;
  const status = (id) => ctx.byId.get(id)?.status ?? 'resolved';
  const edges = graph.edges ?? [];
  const counts = new Map(tally(edges, (e) => linkBasis(e, status)));
  const order = ['explicit', 'configuration-derived', 'runtime-observed', 'inferred', 'unresolved'];
  const cross = ctx.cross;
  const rel = (kind) => profile.relationshipText[kind] ?? kind;
  const crossRow = (x) => [safe(x.from?.name ?? ''), rel(x.kind), safe(x.to?.name ?? ''), `${safe(x.from?.group ?? '—')} → ${safe(x.to?.group ?? '—')}`, lower(x.from?.account) !== lower(x.to?.account) ? 'yes' : 'no', x.derivation === 'inferred' ? 'Inferred' : 'Stated by a field'];
  const crossColumns = [{ label: 'From', width: 20 }, { label: 'Relationship', width: 20 }, { label: 'To', width: 20 }, { label: t.Groups, width: 24 }, { label: `Crosses ${t.account}`, width: 9 }, { label: 'Basis', width: 12 }];
  const blocks = [
    para('How resources depend on each other, by how each link is known. A link is what the configuration states; it is not proof that traffic flows, and what could be affected is possible impact, not a prediction.'),
    bars('by-classification', 'Links by classification', order.map((b) => [BASIS_TEXT[b][0], counts.get(b) ?? 0, b === 'unresolved' ? 'medium' : b === 'inferred' ? 'info' : undefined])),
    table(ctx, 'classification', [{ label: 'Classification', width: 22 }, { label: 'Links', width: 8 }, { label: 'Meaning', width: 70 }], order.map((b) => [BASIS_TEXT[b][0], counts.get(b) ?? 0, BASIS_TEXT[b][1]])),
    heading('Links across boundaries'),
    table(ctx, 'cross-boundary', crossColumns, cross.crossGroup.map(crossRow), { empty: `No link between two resources in this inventory crosses ${t.aGroup} boundary.` }),
  ];
  if (cross.unresolved.crossGroup.length) {
    blocks.push(heading('Links to resources outside this inventory'));
    blocks.push(note('The other end was not read: its group is taken from its identifier alone.'));
    blocks.push(table(ctx, 'cross-unresolved', crossColumns, cross.unresolved.crossGroup.map(crossRow)));
  }
  const unresolved = (graph.nodes ?? []).filter((n) => n.status !== 'resolved');
  blocks.push(heading('Unresolved references'));
  blocks.push(table(ctx, 'unresolved', [{ label: 'Named resource', width: 24 }, { label: 'Type', width: 20 }, { label: 'Named by', width: 10 }, { label: 'Identifier', width: 46, mono: true }],
    unresolved.map((n) => [safe(n.name), n.typeLabel ?? '', edges.filter((e) => e.to === n.id || e.from === n.id).length, safe(n.nativeId ?? n.id)]), { empty: 'Every resource a field names is in this inventory.' }));
  const links = ctx.tableNamed('Links');
  if (ctx.detail !== 'summary' && links) {
    blocks.push(heading('Every link'));
    blocks.push(pick(ctx, 'links', links, [['fromName', 18], [k.fromGroup, 14], ['relationship', 18], ['toName', 18], [k.toGroup, 14], ['basis', 18], ['sourceField', 26, { mono: true }]]));
  }
  return blocks;
}

function access(graph, inventory, ctx) {
  const { profile, t } = ctx;
  const permKey = sectionKey(profile, 'permissions');
  const perms = graph.permissions ?? [];
  const blocks = [para('Who holds which role, and where. This is what is assigned, as read by discovery; it is not a statement of what each principal can effectively do.'), callout(ACCESS_CAVEAT)];
  const missing = partNote(ctx, permKey);
  if (missing) blocks.push(missing);
  const roles = ctx.tableNamed('Role assignments');
  if (!roles) {
    if (!missing) blocks.push(note(ctx.wasRead(permKey) ? profile.text.noPermissionsReturned : 'No role assignment is recorded in this inventory.'));
    return blocks;
  }
  const s = ctx.summary.permissions;
  blocks.push(facts([['Role assignments', s.total], ['Principals', s.principals], ['Owner or administrator roles at a broad scope', s.privilegedBroad]], 'access-counts'));
  blocks.push(bars('by-scope', 'Role assignments by scope', s.byScopeKind.map((x) => [kindLabel(profile, x.scopeKind), x.count])));
  blocks.push(heading('Role assignments'));
  blocks.push(pick(ctx, 'role-assignments', roles, [['principalName', 18], ['principalType', 12, { label: 'Type' }], ['principalId', 22, { mono: true }], ['role', 18], ['scopeKind', 12, { label: 'Assigned at' }], ['scopeName', 18, { label: 'Scope' }]]));
  const namesKey = sectionKey(profile, 'principals');
  // The profile's sentence carries inline HTML for the report pages; a document block is plain text (CR-33).
  blocks.push(note(String(ctx.wasRead(namesKey) ? profile.text.directoryNamesRead : profile.text.directoryNamesNotRead).replace(/<\/?[a-z][a-z0-9]*>/gi, '')));

  const broad = perms.filter((p) => profile.permissions.broadScopeKinds.includes(p.scope?.kind));
  blocks.push(heading('Inherited access'));
  blocks.push(note(`A role assigned at ${t.aContainerOrAccount} applies to everything inside it. These assignments reach every ${t.group} and resource beneath their scope.`));
  blocks.push(table(ctx, 'inherited', [{ label: 'Principal', width: 26 }, { label: 'Type', width: 12 }, { label: 'Role', width: 20 }, { label: 'Assigned at', width: 16 }, { label: 'Scope', width: 26 }],
    broad.map((p) => [safe(p.principal?.name ?? p.principal?.id ?? ''), safe(p.principal?.type ?? ''), safe(p.role), kindLabel(profile, p.scope.kind), safe(p.scope.name ?? p.scope.nativeId ?? '')]), { empty: `No role is assigned at ${t.aContainerOrAccount} in this inventory.` }));

  const matrix = ctx.tableNamed('Access matrix');
  const definitions = ctx.tableNamed(profile.governance.rolesName) ?? ctx.tableNamed('Role definitions');
  blocks.push(heading('Access matrix'));
  if (matrix) blocks.push(note('One row per principal, scope and role; the table above gives the ID of each principal. "Custom", "wildcard" and "allows everything" come from the role definition, when it was read.'), pick(ctx, 'access-matrix', matrix, [['principalName', 22], ['principalType', 12, { label: 'Type' }], ['scopeKind', 11, { label: 'Assigned at' }], ['scopeName', 15, { label: 'Scope' }], ['role', 15], ['custom', 8, { label: 'Custom' }], ['wildcard', 8, { label: 'Wildcard' }], ['allowsEverything', 8, { label: 'All actions' }]]));
  else blocks.push(detailNote(ctx, 'roles', false) ?? note('The access matrix needs role definitions, which this inventory does not hold.'));
  blocks.push(heading(profile.governance.rolesName));
  const rolesNote = detailNote(ctx, 'roles', Boolean(definitions));
  if (rolesNote) blocks.push(rolesNote);
  if (definitions) blocks.push(pick(ctx, 'role-definitions', definitions, [['role', 22], ['custom', 9, { label: 'Custom' }], ['wildcard', 10, { label: 'Wildcard' }], ['allowsEverything', 9, { label: 'All actions' }], ['actions', 26], ['notActions', 12, { label: 'Excluded' }], ['assignments', 9, { label: 'Assigned' }]]));
  return blocks;
}

function governance(graph, inventory, ctx) {
  const { profile } = ctx;
  const g = profile.governance;
  const findings = graph.findings ?? [];
  const blocks = [para(`Policy as assigned, what ${ctx.t.providerServices} reported, the security posture and plans, and locks. Each part says whether it was read; a part that was not read is not shown as empty.`)];

  // Policy.
  blocks.push(heading(g.policyService));
  const policy = ctx.summary.discovery.policy;
  if (policy) blocks.push(bars('policy-state', 'Resources by policy result, as reported', [['Compliant', policy.compliant, 'good'], ['Non-compliant', policy.nonCompliant, 'high'], ['Exempt', policy.exempt, 'info'], ['Other', policy.other]]), note('These counts are the provider\'s own evaluation of its own policies. They are repeated here as reported and are not a certification of compliance with any standard.'));
  for (const [part, name, spec] of [
    ['policy-assignments', 'Policy assignments', [['name', 22], ['scopeKind', 13, { label: 'Assigned at' }], ['scopeName', 20, { label: 'Scope' }], ['definitionKind', 10, { label: 'Kind' }], ['enforcement', 13, { label: 'Enforced' }], ['nonCompliant', 11, { label: 'Not compliant' }], ['exemptions', 9, { label: 'Exempt' }]]],
    ['policy-exemptions', 'Policy exemptions', [['name', 22], ['scopeKind', 12, { label: 'At' }], ['scopeName', 16, { label: 'Scope' }], ['assignment', 16], ['category', 10], ['expiresOn', 12], ['state', 14]]],
  ]) {
    const source = ctx.tableNamed(name);
    blocks.push(heading(name, 3));
    const n = detailNote(ctx, part, Boolean(source));
    if (n) blocks.push(n);
    if (source) blocks.push(pick(ctx, part, source, spec));
  }
  const compliance = findings.filter((f) => f.kind === 'compliance');
  if (compliance.length) blocks.push(heading('Policy results on resources', 3), table(ctx, 'policy-results', FINDING_COLUMNS, findingRows(ctx, compliance), { severityColumn: 0 }));

  // Recommendations by category.
  blocks.push(heading(g.recommendationsHeading));
  const recKey = g.recommendationSection;
  const recs = findings.filter((f) => f.kind === 'recommendation');
  const recNote = partNote(ctx, recKey);
  if (recNote) blocks.push(recNote);
  if (recs.length) {
    const labelOf = (f) => g.categoryLabels[f.categoryKey] ?? (f.category ? safe(f.category) : 'Other');
    blocks.push(bars('recommendations-by-category', 'Recommendations by category', tally(recs, labelOf)));
    blocks.push(table(ctx, 'recommendations', [{ label: 'Severity', width: 9 }, { label: 'Category', width: 16 }, { label: 'Recommendation', width: 34 }, { label: 'Where', width: 26 }, { label: 'Detail', width: 26 }],
      recs.slice().sort((a, b) => byText(labelOf(a), labelOf(b)) || bySeverity(a, b)).map((f) => [SEVERITY_LABEL[f.severity] ?? f.severity, labelOf(f), safe(f.title), where(ctx, f), safe(f.detail ?? '')]), { severityColumn: 0 }));
  } else if (!recNote) blocks.push(note('The part was read and holds no recommendation for the resources in scope.'));

  // Posture and plans.
  for (const [part, name, tableName, spec, text] of [
    ['posture', g.postureName, 'Security score', [['account', 30], ['score', 16], ['current', 10], ['max', 10], ['percentage', 12]], g.postureNote],
    ['plans', g.plansName, 'Security plans', [['account', 28], ['plan', 24], ['tier', 12], ['state', 10], ['subPlan', 14]], g.plansNote],
    ['locks', g.locksName, 'Locks', [['name', 22], ['scopeKind', 14], ['scopeName', 22], ['prevents', 16], ['appliesTo', 20]], g.locksNote],
  ]) {
    const source = ctx.tableNamed(tableName);
    blocks.push(heading(name));
    const n = detailNote(ctx, part, Boolean(source));
    if (n) blocks.push(n);
    if (source) blocks.push(pick(ctx, part, source, spec), note(text));
  }
  return blocks;
}

function findingsSection(graph, inventory, ctx) {
  const { profile } = ctx;
  const all = (graph.findings ?? []).filter((f) => f.kind !== 'unused');
  const reported = all.filter((f) => f.certainty === 'reported');
  const potential = all.filter((f) => f.certainty !== 'reported');
  const blocks = [
    para(`Security exposure and configuration findings. "Reported" findings come from ${profile.text.reportedServices}. "Potential" findings are settings read from configuration: prompts to check, not confirmed vulnerabilities. Nothing was scanned or tested.`),
    ...sectionKeys(profile, 'reported').map((key) => partNote(ctx, key, sectionOf(profile, key)?.service)).filter(Boolean),
  ];
  if (all.length) blocks.push(severityBars('by-severity', 'Findings by severity', all), bars('by-basis', 'Reported and potential', [['Reported', reported.length], ['Potential', potential.length]]));
  blocks.push(heading(`Reported by ${ctx.t.providerServices}`));
  const reportedShown = ctx.detail === 'summary' ? reported.filter((f) => SEVERITIES.indexOf(f.severity) <= 1) : reported;
  blocks.push(table(ctx, 'reported', FINDING_COLUMNS, findingRows(ctx, reportedShown), { severityColumn: 0, empty: sectionKeys(profile, 'reported').every(ctx.wasRead) ? profile.text.reportedNothing : profile.text.reportedNothingPartial }));
  blocks.push(heading('Potential: read from configuration'));
  const potentialShown = ctx.detail === 'summary' ? potential.filter((f) => SEVERITIES.indexOf(f.severity) <= 1) : potential;
  blocks.push(table(ctx, 'potential', FINDING_COLUMNS, findingRows(ctx, potentialShown), { severityColumn: 0, empty: 'No exposure or configuration setting was flagged in this inventory. That is what the checks found, not proof that none exists.' }));
  if (ctx.detail === 'summary' && (reportedShown.length < reported.length || potentialShown.length < potential.length)) blocks.push(note('The summary level lists high and medium findings. The standard level lists every finding.'));
  if (ctx.rules) blocks.push(note(`${plural(ctx.rules.findings.length, 'finding')} above ${ctx.rules.findings.length === 1 ? 'comes' : 'come'} from your own rules${ctx.rules.name ? ` (${safe(ctx.rules.name)})` : ''}. They are your organisation's checks, shown as potential findings; they are not a compliance certification.`));
  return blocks;
}

function orphaned(graph, inventory, ctx) {
  const unused = (graph.findings ?? []).filter((f) => f.kind === 'unused');
  const cost = ctx.cost;
  const savings = cost.available ? cost.unused.totals.filter((x) => x.amount > 0) : [];
  return [
    para('Resources that look unattached or unused, read from configuration. Confirm before removing anything: a resource can be in use in ways an inventory does not show.'),
    table(ctx, 'orphaned', FINDING_COLUMNS, findingRows(ctx, unused), { severityColumn: 0, empty: 'Nothing looks unattached in this inventory.' }),
    ...(savings.length ? [note(`In the period that cost was read for, these resources cost up to ${savings.map((x) => formatMoney(x.amount, x.currency)).join(' and ')}. That is a potential saving at most, not a confirmed one.`)] : []),
  ];
}

function costSection(graph, inventory, ctx) {
  const { t } = ctx;
  const cost = ctx.cost;
  if (!cost.available) return [callout(`${costState(graph).text} No amount is shown. That does not mean nothing was spent.`, { title: 'Cost was not read' })];
  const money = (x) => formatMoney(x.amount, x.currency);
  const blocks = [
    para(`${cost.kindText} that the billing data reported for ${cost.period.text}${cost.narrowed ? ', for the selected resources only' : ''}. It is history: not a forecast, a budget or an invoice. Amounts in different currencies are never added together.`),
    ...(cost.state.partial ? [callout(safe(cost.state.text), { tone: 'warn', title: 'Cost was only partly read' })] : []),
    heading('Totals'),
    table(ctx, 'cost-totals', [{ label: 'Currency', width: 12 }, { label: 'Total', width: 16 }, { label: 'Matched to a resource', width: 18 }, { label: 'Matched to no resource', width: 18 }, { label: 'Resources with cost', width: 14 }],
      cost.totals.map((x) => [x.currency, formatAmount(x.amount), formatAmount(x.matched ?? 0), formatAmount(x.unmatched ?? 0), x.resources ?? '']), { empty: cost.narrowed ? noCostText(cost) : 'The billing data reported no cost for the period.' }),
  ];
  const breakdown = (key, title, label, rows, nameOf) => {
    if (!rows?.length) return;
    blocks.push(heading(title), table(ctx, key, [{ label, width: 40 }, { label: 'Currency', width: 12 }, { label: 'Amount', width: 16 }, { label: 'Resources', width: 12 }], rows.map((r) => [nameOf(r), r.currency, formatAmount(r.amount), r.resources ?? ''])));
  };
  breakdown('cost-by-account', `By ${t.account}`, t.Account, cost.byAccount, (r) => safe(r.name ?? r.account ?? ''));
  breakdown('cost-by-group', `By ${t.group}`, t.Group, cost.byGroup, (r) => safe(r.group ?? 'Matched to no group'));
  breakdown('cost-by-service', 'By service', 'Service', cost.byService, (r) => safe(r.service ?? ''));
  if (ctx.detail !== 'summary' && cost.topResources?.length) {
    blocks.push(heading('Most expensive resources'), table(ctx, 'cost-top', [{ label: 'Resource', width: 26 }, { label: 'Type', width: 20 }, { label: t.Group, width: 20 }, { label: 'Amount', width: 16 }, { label: 'Share of total', width: 12 }],
      cost.topResources.map((r) => [safe(r.name), r.typeLabel ?? '', safe(r.group ?? ''), money(r), r.share !== null && r.share !== undefined ? `${r.share}%` : ''])));
  }
  blocks.push(heading('Trend'));
  const months = (cost.history ?? []).flatMap((h) => h.months.map((m) => [m.label, h.currency, formatAmount(m.total), m.complete ? 'yes' : 'no']));
  if (months.length) blocks.push(table(ctx, 'cost-trend', [{ label: 'Month', width: 16 }, { label: 'Currency', width: 12 }, { label: 'Total', width: 16 }, { label: 'Complete month', width: 14 }], months), note('Earlier months as the billing data reported them. Only complete months that cover the same accounts are comparable; a month that is not shown was not read.'));
  else blocks.push(note('This inventory holds no earlier months, so no trend is shown. That does not mean cost was flat.'));
  blocks.push(heading('Potential savings'));
  const savings = cost.unused.totals.filter((x) => x.amount > 0);
  if (savings.length) {
    blocks.push(table(ctx, 'cost-unused', [{ label: 'Resource', width: 26 }, { label: 'Type', width: 20 }, { label: t.Group, width: 20 }, { label: 'Cost in the period', width: 16 }, { label: 'Why it is listed', width: 30 }],
      cost.unused.rows.map((r) => [safe(r.name), r.typeLabel ?? '', safe(r.group ?? ''), money(r), (r.findings ?? []).map(safe).join('; ')])));
    blocks.push(note(`Resources that look unused cost up to ${savings.map(money).join(' and ')} in the period. This is a ceiling read from configuration: a potential saving, not a confirmed one. Confirm that a resource is unused before acting.`));
  } else blocks.push(note('No resource that looks unused has a cost in the period. That is not a statement that nothing can be saved.'));
  return blocks;
}

function changes(graph, inventory, ctx) {
  const { profile, t } = ctx;
  const d = ctx.diff;
  if (!d) return [callout('No earlier inventory was supplied, so nothing was compared. Use --compare <earlier.json> to add this section.')];
  const r = d.resources;
  const s = d.summary;
  const AREA = { network: 'Network', security: 'Security', identity: 'Identity', size: 'Size and SKU', tags: 'Tags', other: 'Other' };
  const value = (v) => (v === undefined ? 'not set' : typeof v === 'string' ? safe(v) : safe(JSON.stringify(v)));
  const changesOf = r.modified.flatMap((m) => m.changes.map((c) => ({ ...c, node: m.node })));
  const sensitive = changesOf.filter((c) => ['network', 'security', 'identity'].includes(c.area));
  const nodeRow = (kind) => (n) => [kind, safe(n.name), n.typeLabel ?? '', safe(n.scope?.group ?? ''), safe(n.nativeId ?? n.id)];
  const changeRow = (c) => [safe(c.node.name), safe(c.path), value(c.before), value(c.after), AREA[c.area] ?? 'Other'];
  const changeColumns = [{ label: 'Resource', width: 20 }, { label: 'Property', width: 30, mono: true }, { label: 'Before', width: 18 }, { label: 'After', width: 18 }, { label: 'Area', width: 12 }];
  const blocks = [
    para(`What changed between ${safe(ctx.compareLabel ?? d.before?.retrievedAt ?? 'the earlier inventory')} and ${safe(d.after?.retrievedAt ?? 'this inventory')}, compared by resource identifier. A changed secret shows as changed without showing either value.`),
    ...(graph.selection ? [note('The comparison covers the two inventories as a whole, not only the selection of this document.')] : []),
    ...(d.scopeNote ? [callout(safe(d.scopeNote), { tone: 'warn', title: 'The two inventories cover different scopes' })] : []),
    ...(d.notes ?? []).filter((n) => n !== d.scopeNote).map((n) => callout(safe(n), { tone: 'warn' })),
    bars('change-counts', 'Resources', [['Added', r.added.length, 'good'], ['Removed', r.removed.length, 'high'], ['Modified', r.modified.length, 'medium']]),
    facts([['Property changes', s.changes], ['Links added / removed', `${s.links.added} / ${s.links.removed}`], ['Role assignments added / removed', `${s.permissions.added} / ${s.permissions.removed}`], ['Findings new / resolved', `${s.findings.added} / ${s.findings.resolved}`]], 'change-counts'),
    heading('Network, security and identity changes'),
    table(ctx, 'sensitive-changes', changeColumns, sensitive.map(changeRow), { empty: 'No network, security or identity property changed.' }),
    heading('Resources added and removed'),
    table(ctx, 'added-removed', [{ label: 'Change', width: 10 }, { label: 'Resource', width: 22 }, { label: 'Type', width: 18 }, { label: t.Group, width: 18 }, { label: 'Identifier', width: 32, mono: true }], [...r.added.map(nodeRow('added')), ...r.removed.map(nodeRow('removed'))], { empty: 'No resource was added or removed.' }),
  ];
  if (ctx.detail !== 'summary') {
    blocks.push(heading('Every property change'), table(ctx, 'property-changes', changeColumns, changesOf.map(changeRow), { empty: 'No property changed.' }));
    blocks.push(heading('Role assignments added and removed'), table(ctx, 'access-changes', [{ label: 'Change', width: 10 }, { label: 'Role', width: 24 }, { label: 'Principal', width: 30 }, { label: 'Scope', width: 36 }],
      [...d.permissions.added.map((p) => ['added', p]), ...d.permissions.removed.map((p) => ['removed', p])].map(([kind, p]) => [kind, safe(p.role), safe(p.principal?.name ?? p.principal?.id ?? ''), `${p.scope?.kind ? kindLabel(profile, p.scope.kind) : ''}: ${safe(p.scope?.name ?? p.scope?.nativeId ?? '')}`]),
      { empty: 'No role assignment was added or removed, or role assignments were not read in both inventories.' }));
    blocks.push(heading('Findings: new and resolved'), table(ctx, 'finding-changes', [{ label: 'Change', width: 10 }, { label: 'Severity', width: 10 }, { label: 'Finding', width: 50 }, { label: 'Basis', width: 30 }],
      [...d.findings.added.slice().sort(bySeverity).map((f) => ['new', f]), ...d.findings.resolved.slice().sort(bySeverity).map((f) => ['resolved', f])].map(([kind, f]) => [kind, SEVERITY_LABEL[f.severity] ?? f.severity, safe(f.title), basisOf(ctx, f)]),
      { severityColumn: 1, empty: 'No finding appeared or was resolved.' }));
  }
  if (r.notCompared?.length || s.notCompared) blocks.push(callout(`${plural(r.notCompared?.length ?? 0, 'resource')} found in one inventory only ${(r.notCompared?.length ?? 0) === 1 ? 'was' : 'were'} left out of the comparison because the other inventory did not read that part. Not read does not mean deleted, created or fixed.`, { tone: 'warn', title: 'Not compared' }));
  return blocks;
}

function auditEvidence(graph, inventory, ctx) {
  const { profile, t } = ctx;
  const src = graph.sources?.[0] ?? {};
  const collected = inventory.collectedWith && typeof inventory.collectedWith === 'object' ? Object.entries(inventory.collectedWith).map(([key, v]) => `${safe(key)} ${safe(v)}`).join(', ') : '';
  const findings = ctx.tableNamed('Findings');
  const links = ctx.tableNamed('Links');
  const blocks = [
    para('What this document was produced from, so that a reviewer can check it. The inventory file is the evidence: keep it with this document.'),
    facts([
      ['Scope', scopeText(inventory, profile)],
      ['Retrieved (UTC)', inventory.retrievedAt ?? src.retrievedAt ?? 'not recorded'],
      ['Source', src.kind === 'fixture' || inventory.source === 'fixture' ? 'Fictional sample inventory' : t.sourceQueries],
      ['Inventory file', safe(ctx.inventoryPath ?? src.path ?? 'not recorded')],
      ['Inventory SHA-256', ctx.inventorySha256 ?? 'not computed'],
      ['Collected with', collected],
      ['Document generated by', ctx.generator],
      ['Method', t.method],
      ['Changes made to the environment', 'None. Discovery only reads.'],
    ], 'method'),
    callout(`The SHA-256 above lets a reviewer confirm this document was produced from that exact file. Statements below name the field, and where known the line, of the inventory file they were read from. ${profile.text.visibleOnlyNote}`, { title: 'How to verify' }),
    heading('Limits of this evidence'),
    list([
      'It is evidence of what the collecting account could read at the retrieval time, not proof that nothing else exists.',
      'Parts of discovery that were not read are listed under "Scope and what was read" and are not evidence of absence.',
      'Findings marked potential are settings read from configuration and were not tested.',
      'This document is not an audit opinion and not a certification of compliance with any standard.',
    ]),
  ];
  if (findings) blocks.push(heading('Findings with their source'), pick(ctx, 'finding-evidence', findings, [['severity', 9], ['title', 30], ['resourceName', 18], ['certainty', 18], ['sourceField', 26, { mono: true }], ['line', 7]], { severityKey: 'severity' }));
  if (links && ctx.detail !== 'summary') blocks.push(heading('Relationships with their source'), pick(ctx, 'link-evidence', links, [['fromName', 18], ['relationship', 18], ['toName', 18], ['basis', 18], ['sourceField', 28, { mono: true }], ['line', 7]]));
  return blocks;
}

function glossary(graph, inventory, ctx) {
  const { t } = ctx;
  const g = ctx.profile.governance;
  return [{
    type: 'table', key: 'glossary', columns: [{ label: 'Term', width: 24 }, { label: 'Meaning in this document', width: 76 }],
    rows: [
      [t.Account, `The unit resources are billed and administered in. Shown as "${t.account}" throughout.`],
      [t.Group, `A named set of resources inside ${t.anAccount}.`],
      [t.Container, `A level above ${t.accounts} that roles and policies can be assigned at.`],
      ['Resource', 'One item the provider manages and the inventory lists.'],
      ['Link', 'A relationship between two resources, with the field that states it.'],
      ['Explicit link', BASIS_TEXT.explicit[1]],
      ['Configuration-derived link', BASIS_TEXT['configuration-derived'][1]],
      ['Runtime-observed link', BASIS_TEXT['runtime-observed'][1]],
      ['Inferred link', BASIS_TEXT.inferred[1]],
      ['Unresolved reference', BASIS_TEXT.unresolved[1]],
      ['Reported finding', `A finding that ${t.aProviderService} produced. It is repeated here, not re-evaluated.`],
      ['Potential finding', 'A setting read from configuration that often matters. It may be intended; it was not tested.'],
      ['Your own rule', 'A check from a rule file your organisation supplied. Its findings are potential findings.'],
      ['Possibly unused', 'A resource that looks unattached in the inventory. Confirm before removing it.'],
      ['Role assignment', 'A principal given a role at a scope. Assigned is not the same as effective.'],
      ['Inherited access', `A role assigned at a higher scope, which applies to everything beneath it.`],
      [g.postureName, 'A number the provider computes about security posture. Shown as returned.'],
      ['Potential saving', 'The cost of resources that look unused: a ceiling, not a confirmed saving.'],
      ['Not read', 'A part of discovery that was denied, unavailable, failed or not requested. Never the same as none.'],
      ['Inventory', 'The file discovery wrote. Everything in this document comes from it.'],
    ],
  }];
}

function limits(graph, inventory, ctx) {
  const { profile } = ctx;
  const s = ctx.summary;
  const gaps = s.discovery.missing;
  const unresolved = s.resources.unresolved;
  return [
    para('What this document does not show, and what was not verified.'),
    list([
      'It describes one inventory file at one moment. Anything created, changed or removed since is not in it.',
      'An inventory holds only what the collecting account could read. A resource the account has no access to does not appear, and nothing says so.',
      'No connection was made, no port was probed and no credential was tried: reachability, exposure and impact are read from configuration and are not verified.',
      `Role assignments are what is assigned. ${profile.governance.accessNotRead}`,
      'Secrets are hidden by name and shape. A secret under an unusual name could remain; read the document before sharing it.',
      'Cost, where shown, is what the billing data reported for one period. It is not a forecast, a budget or an invoice.',
      'Nothing here is a certification of compliance with any standard or framework, and the absence of a finding is not proof of the absence of a problem.',
    ]),
    heading('Unverified or missing in this inventory'),
    list([
      ...(resourcesPartial(graph) ? [PARTIAL_RESOURCES_TEXT] : []),
      // p.text already ends with what is missing without the part: it is not said twice.
      ...gaps.map((p) => joinSentences([`${p.label}: ${p.text ?? `${p.status}. ${sectionOf(profile, p.name)?.missing ?? ''}`}`])),
      ...(unresolved ? [`${plural(unresolved, 'resource')} named by a field ${unresolved === 1 ? 'is' : 'are'} not in the inventory.`] : []),
      ...(s.links.inferred ? [`${plural(s.links.inferred, 'link')} ${s.links.inferred === 1 ? 'is' : 'are'} inferred rather than stated by a field.`] : []),
      ...(!gaps.length && !unresolved && !s.links.inferred && !resourcesPartial(graph) ? ['Every part of discovery that this inventory records was read, and every named resource is in it. The general limits above still apply.'] : []),
    ]),
  ];
}

// ---------------------------------------------------------------- the registry

/**
 * Every section, in the order of the `full` profile.
 *   id        the name used with --sections, --exclude and in templates
 *   title     (profile) => text
 *   eyebrow   the small line above the title
 *   audience  who usually wants it
 *   about     one line for `document --list`
 *   needs     optional (ctx) => null | reason it is left out of a profile (asked for by name it is still written)
 */
export const SECTIONS = [
  { id: 'overview', title: () => 'Environment overview', eyebrow: 'Summary', audience: ['everyone'], about: 'What exists, how much, and what stands out.', data: overview },
  { id: 'scope', title: () => 'Scope and what was read', eyebrow: 'Method', audience: ['auditor', 'security', 'architect'], about: 'The scope, each part of discovery and its result, and what is missing where access was not given.', data: scope },
  { id: 'how-to-read', title: () => 'How to read this document', eyebrow: 'Method', audience: ['everyone'], about: 'What reported, potential, inferred and unresolved mean.', data: howToRead },
  { id: 'hierarchy', title: (p) => p.terms.hierarchy, eyebrow: 'Organisation', audience: ['admin', 'architect', 'auditor'], about: 'Organisational containers, accounts and groups as a tree and as tables.', data: hierarchy },
  { id: 'inventory-by-group', title: (p) => `Resource inventory by ${p.terms.group}`, eyebrow: 'Inventory', audience: ['admin', 'msp'], about: 'Resources listed group by group.', data: inventoryByGroup },
  { id: 'inventory-by-type', title: () => 'Resource inventory by type', eyebrow: 'Inventory', audience: ['architect', 'management'], about: 'Counts by category and by resource type.', data: inventoryByType },
  { id: 'inventory-by-region', title: () => 'Resource inventory by region', eyebrow: 'Inventory', audience: ['architect', 'management'], about: 'Where resources are.', data: inventoryByRegion },
  { id: 'resource-configuration', title: () => 'Resource configuration', eyebrow: 'Inventory', audience: ['admin'], about: 'Key facts per resource; every property at the full level.', data: resourceConfiguration },
  { id: 'network', title: () => 'Network architecture', eyebrow: 'Network', audience: ['admin', 'architect', 'security'], about: 'Networks, subnets, peerings, gateways, next hops and public addresses.', data: network },
  { id: 'workloads', title: () => 'Applications and workloads', eyebrow: 'Workloads', audience: ['architect', 'msp', 'consultant'], about: 'Resources grouped by the value of one tag.', data: workloads },
  { id: 'dependencies', title: () => 'Dependencies', eyebrow: 'Dependencies', audience: ['architect', 'admin'], about: 'Links by classification, links across boundaries and unresolved references.', data: dependencies },
  { id: 'access', title: () => 'Identity and access', eyebrow: 'Access', audience: ['security', 'auditor'], about: 'Role assignments, inherited access, the access matrix and role definitions.', data: access },
  { id: 'governance', title: () => 'Governance', eyebrow: 'Governance', audience: ['security', 'auditor', 'architect'], about: 'Policy, recommendations by category, security posture and plans, locks.', data: governance },
  { id: 'findings', title: () => 'Security exposure and configuration findings', eyebrow: 'Findings', audience: ['security', 'management', 'auditor'], about: 'Reported findings and potential ones, kept apart.', data: findingsSection },
  { id: 'orphaned', title: () => 'Potentially orphaned resources', eyebrow: 'Findings', audience: ['admin', 'msp'], about: 'Resources that look unattached or unused.', data: orphaned },
  { id: 'cost', title: () => 'Cost', eyebrow: 'Cost', audience: ['management', 'executive', 'msp'], about: 'Totals per currency, breakdowns, trend and potential savings, when cost was read.', data: costSection },
  { id: 'changes', title: () => 'Changes since the previous inventory', eyebrow: 'Change', audience: ['admin', 'security', 'management'], about: 'What changed, when an earlier inventory is supplied with --compare.', data: changes, needs: (ctx) => (ctx.diff ? null : 'no earlier inventory was supplied (--compare)') },
  { id: 'audit-evidence', title: () => 'Audit evidence', eyebrow: 'Evidence', audience: ['auditor'], about: 'Inventory file hash, time, tool version, method and limits, with source fields.', data: auditEvidence },
  { id: 'glossary', title: () => 'Glossary', eyebrow: 'Reference', audience: ['everyone'], about: 'The terms this document uses.', data: glossary },
  { id: 'limits', title: () => 'Limits and unverified items', eyebrow: 'Reference', audience: ['everyone'], about: 'What the document does not show and what was not verified.', data: limits },
];
export const SECTION_IDS = SECTIONS.map((s) => s.id);
export const sectionById = (id) => SECTIONS.find((s) => s.id === id) ?? null;

/**
 * Documentation profiles: an ordered list of sections, a detail level and the tone of
 * the opening paragraph. `full` is every section at the full level.
 */
export const PROFILES = {
  full: { title: 'Technical documentation', audience: 'Everything, for the record', detail: 'full', sections: SECTION_IDS,
    intro: 'This is the complete technical documentation of the environment in scope: every section, at full detail. It is long by design; the other profiles are shorter cuts of the same content.' },
  'it-admin': { title: 'Operations documentation', audience: 'IT administrators', detail: 'standard',
    sections: ['overview', 'scope', 'hierarchy', 'inventory-by-group', 'resource-configuration', 'network', 'dependencies', 'findings', 'orphaned', 'cost', 'changes', 'limits'],
    intro: 'Written for the people who run this environment day to day: what is deployed and where, how it is configured and connected, and what needs attention.' },
  'it-management': { title: 'Management overview', audience: 'IT management', detail: 'summary',
    sections: ['overview', 'hierarchy', 'inventory-by-type', 'inventory-by-region', 'findings', 'cost', 'changes', 'limits'],
    intro: 'Written for IT management: the size and shape of the environment, the findings that deserve a decision, what it costs and what changed. Detail is kept short; the operations and architecture profiles carry it.' },
  'cloud-architect': { title: 'Architecture documentation', audience: 'Cloud architects', detail: 'standard',
    sections: ['overview', 'scope', 'hierarchy', 'inventory-by-type', 'inventory-by-region', 'network', 'workloads', 'dependencies', 'governance', 'findings', 'cost', 'changes', 'glossary', 'limits'],
    intro: 'Written for architects: the structure of the environment, its network design, its workloads and the dependencies between them, with the governance that applies.' },
  security: { title: 'Security documentation', audience: 'Security teams', detail: 'standard',
    sections: ['overview', 'scope', 'how-to-read', 'access', 'governance', 'findings', 'network', 'orphaned', 'changes', 'limits'],
    intro: 'Written for security review: who has access, what the provider reported, which settings are worth checking and how the network is laid out. Reported and potential findings are kept apart, and nothing here was tested.' },
  auditor: { title: 'Audit documentation', audience: 'Auditors', detail: 'full',
    sections: ['overview', 'scope', 'how-to-read', 'audit-evidence', 'hierarchy', 'access', 'governance', 'findings', 'inventory-by-group', 'dependencies', 'changes', 'glossary', 'limits'],
    intro: 'Written as supporting evidence for an audit: what was read, from which file and when, with the source of each statement. It is evidence of what was visible to the collecting account, not an audit opinion and not a certification.' },
  executive: { title: 'Executive overview', audience: 'Executives', detail: 'summary',
    sections: ['overview', 'findings', 'cost', 'changes', 'limits'],
    intro: 'A short overview for decision makers: what exists, what stands out, what it costs and what changed.' },
  msp: { title: 'Managed environment documentation', audience: 'Managed service providers', detail: 'standard',
    sections: ['overview', 'scope', 'hierarchy', 'inventory-by-group', 'workloads', 'network', 'findings', 'orphaned', 'cost', 'changes', 'limits'],
    intro: 'Written for a service provider documenting a managed environment for its customer: what is under management, how it is organised, what needs attention and what it costs.' },
  consultant: { title: 'Assessment documentation', audience: 'Consultants', detail: 'standard',
    sections: ['overview', 'scope', 'how-to-read', 'hierarchy', 'inventory-by-type', 'network', 'workloads', 'dependencies', 'access', 'governance', 'findings', 'orphaned', 'cost', 'glossary', 'limits'],
    intro: 'Written as the as-found record of an assessment: the environment as it was read, with observations a consultant can build recommendations on. Observations are potential until checked with the owner.' },
};
export const PROFILE_NAMES = Object.keys(PROFILES);

/**
 * The ordered section ids of a document.
 * @param o.profile    a profile name (default 'full')
 * @param o.sections   an explicit ordered list, instead of the profile's
 * @param o.exclude    ids to leave out
 * @returns {{ ids: string[], problems: string[] }}
 */
export function selectSections({ profile = 'full', sections = null, exclude = [] } = {}) {
  const problems = [];
  if (!Object.hasOwn(PROFILES, profile)) return { ids: [], problems: [`Unknown documentation profile "${String(profile).slice(0, 64)}". Profiles: ${PROFILE_NAMES.join(', ')}.`] };
  const unknown = [...(sections ?? []), ...exclude].filter((id) => !SECTION_IDS.includes(id));
  if (unknown.length) problems.push(`Unknown section(s): ${[...new Set(unknown)].map((x) => String(x).slice(0, 64)).join(', ')}. Sections: ${SECTION_IDS.join(', ')}.`);
  const base = sections ?? PROFILES[profile].sections;
  const ids = [...new Set(base)].filter((id) => SECTION_IDS.includes(id) && !exclude.includes(id));
  if (!problems.length && !ids.length) problems.push('No section is left to write.');
  return { ids, problems };
}

/**
 * Build the document model.
 * @param o.profile, o.sections, o.exclude   see selectSections
 * @param o.detail       overrides the profile's detail level
 * @param o.title, o.subtitle
 * @param o.overrides    per section id: { title?, intro?, tables?: [table keys to keep] }  (from a template)
 * @param o.explicit     ids that were asked for by name: written even when their data is missing
 * @param ...            the options of documentContext
 * @param o.templateName a template that chose the sections, for the line that describes the document
 * @returns {{ title, subtitle, profile, detail, custom, meta, sections: [{ id, title, eyebrow, blocks }], omitted: [{ id, title, reason }] }}
 *   `custom` is null when the sections are the profile's own list, else { sections, of, template }: the document is then
 *   not presented as that profile.
 */
export function buildDocument(graph, inventory, o = {}) {
  const provider = profileOf(o.providerProfile ?? graph);
  const name = o.profile ?? 'full';
  const { ids, problems } = selectSections({ profile: name, sections: o.sections ?? null, exclude: o.exclude ?? [] });
  if (problems.length) { const err = new Error(problems.join('\n')); err.code = 'SA_DOCUMENT_INVALID'; throw err; }
  const preset = PROFILES[name];
  const detail = DETAIL_LEVELS.includes(o.detail) ? o.detail : preset.detail;
  // A document whose sections are not the profile's own list is not that profile: it does not open with the
  // profile's words, and it says how many sections it holds. (A section left out for missing data is another matter.)
  const own = [...new Set(preset.sections)];
  const custom = ids.length !== own.length || ids.some((id, i) => id !== own[i])
    ? { sections: ids.length, of: SECTION_IDS.length, template: o.templateName ? String(o.templateName) : null }
    : null;
  const ctx = documentContext(graph, inventory, { ...o, profile: provider, detail, intro: o.intro ?? (custom ? null : preset.intro) });
  const explicit = new Set(o.explicit ?? o.sections ?? []);
  const sections = [];
  const omitted = [];
  for (const id of ids) {
    const def = sectionById(id);
    const override = o.overrides?.[id] ?? {};
    const reason = def.needs?.(ctx) ?? null;
    if (reason && !explicit.has(id)) { omitted.push({ id, title: def.title(provider), reason }); continue; }
    let blocks = def.data(graph, ctx.inventory, ctx).filter(Boolean);
    if (Array.isArray(override.tables)) blocks = blocks.filter((b) => !['table', 'bars', 'facts'].includes(b.type) || !b.key || override.tables.includes(b.key));
    if (override.intro) blocks = [para(String(override.intro)), ...blocks];
    sections.push({ id, title: override.title ? String(override.title) : def.title(provider), eyebrow: def.eyebrow, blocks });
  }
  // Counted from what was written, so the line agrees with the contents.
  if (custom) custom.sections = sections.length;
  const customText = custom ? `${custom.template ? `template "${custom.template}"` : 'custom selection'} (${custom.sections} of ${custom.of} sections)` : null;
  const s = ctx.summary;
  const scopeLine = scopeText(ctx.inventory, provider);
  return {
    title: o.title ?? `${custom ? 'Technical documentation, selected sections' : preset.title}: ${ctx.selectionText ?? scopeLine}`,
    subtitle: o.subtitle ?? `${inventory?.source === 'fixture' ? 'Fictional sample. ' : ''}${provider.terms.method}. Written on this computer from one inventory file; nothing was changed in the environment it describes.`,
    profile: name, profileTitle: custom ? 'Technical documentation' : preset.title, audience: custom ? customText : preset.audience, detail, custom,
    meta: [['Scope', scopeLine], ['Retrieved', ctx.inventory.retrievedAt ?? s.source.retrievedAt ?? 'not recorded'], custom ? ['Sections', `${customText}: ${sections.map((x) => x.id).join(', ')}; ${detail} detail`] : ['Profile', `${name} (${preset.audience}), ${detail} detail`], ['Generated by', ctx.generator]],
    stats: [['Resources', s.resources.count], ['Links', s.links.total], [provider.terms.Accounts, Math.max(s.containers.accounts, 1)], ['High findings', s.findings.bySeverity.high ?? 0, (s.findings.bySeverity.high ?? 0) > 0]],
    sections, omitted,
  };
}

/** Table, bar and fact keys each section can produce, for `document --list` and template checks. Read from one build. */
export function blockKeys(doc) {
  const out = {};
  for (const s of doc.sections) out[s.id] = [...new Set(s.blocks.filter((b) => b.key).map((b) => b.key))];
  return out;
}
