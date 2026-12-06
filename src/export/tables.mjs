// The tables behind the CSV and Excel exports: summary, resources, links, findings,
// role assignments, network, resource groups, subscriptions and tags.
//
// The graph passed in is already narrowed to what the user asked for; these
// functions export what they are given. Every value shown comes from the graph or
// from an inventory record that has passed through redact(), so an export never
// carries a secret value.

import { keyFacts, redact } from '../report/facts.mjs';
import { runtimeRows, RUNTIME_TITLE, RUNTIME_NOTE } from '../report/runtime-table.mjs';
import { isChildRecord, childRecordScope, groupCounts } from '../graph/child-records.mjs';
import { recordsByNode } from '../report/details-page.mjs';
import { profileOf, sourceLabel, kindLabel, hasRole, sectionOf } from '../providers/registry.mjs';
import { analyzeCosts, nodeCosts, noCostText, NO_CURRENCY } from '../analysis/cost.mjs';

import { governanceTables } from './governance-tables.mjs';
import { sectionPartial, partlyReadText } from '../analysis/section-status.mjs';

const lower = (s) => String(s ?? '').toLowerCase();
const yesNo = (b) => (b ? 'yes' : 'no');
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A string that is safe to export: anything that looks like a secret is replaced. */
const safe = (v) => (v === null || v === undefined ? '' : String(redact(String(v)).value));

/** File-name part for a table: "Role assignments" -> "role-assignments". */
export function tableSlug(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'table';
}

const SEVERITY_ORDER = ['high', 'medium', 'low', 'info'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };
const FINDING_KIND = {
  recommendation: 'Recommendation', compliance: 'Compliance', security: 'Security',
  exposure: 'Possible exposure', unused: 'Possibly unused', permission: 'Permission', 'user-rule': 'Your own rule',
};
const CATEGORY_LABEL = {
  compute: 'Compute', network: 'Networking', security: 'Security', storage: 'Storage', identity: 'Identity',
  data: 'Data', integration: 'Integration', management: 'Management', other: 'Other',
};

// Which part a resource plays in a network is the provider's knowledge: the profile
// maps types to roles (network, subnet, public-address, gateway, connectivity).
// These roles get a row of their own next to the networks and subnets.
const NETWORK_EXTRA_ROLES = ['gateway', 'connectivity', 'public-address'];

// Which key fact fills each general column, first match wins.
const FACT_COLUMNS = {
  size: ['Size', 'SKU', 'Gateway SKU', 'SKU tier', 'Disk type', 'Replication', 'Pricing tier', 'Tier'],
  os: ['Operating system'],
  privateIp: ['Private IP addresses', 'Private IP', 'Private IPs', 'Domain controller IPs'],
  address: ['Address space', 'On-premises address space'],
  state: ['Power state', 'State', 'Status', 'Agent status', 'Connection state', 'Provisioning state'],
};
const pick = (facts, labels) => { for (const l of labels) if (facts.has(l)) return facts.get(l); return ''; };
const stripAllocation = (s) => String(s).replace(/ \((Dynamic|Static|allocation not recorded)\)/g, '');
const unique = (xs) => [...new Set(xs.filter((x) => x !== '' && x !== null && x !== undefined))];

function tagsText(tags) {
  if (!tags || typeof tags !== 'object') return '';
  const clean = redact(tags, ['tags']).value;
  return Object.entries(clean).map(([k, v]) => `${k}=${v ?? ''}`).join('; ');
}

function sectionSentence(section) {
  const message = section?.message ? ` ${safe(section.message)}` : '';
  // A failure that still holds records was read in part, never "not read".
  if (sectionPartial(section)) return `${partlyReadText(section)}.${message}${/[.!?]$/.test(message) || !message ? '' : '.'} What is listed is what was read; more may exist.`;
  switch (section?.status ?? 'not-requested') {
    case 'ok': return `Read: ${plural(section.count ?? 0, 'record')}.${message}`;
    case 'empty': return 'Read: nothing was returned.';
    case 'denied': return `Not read: the cloud account refused this read.${message}`;
    case 'unavailable': return `Not available: this data does not exist for the scope that was read.${message}`;
    case 'error': return `Not read: the read failed.${message}`;
    case 'not-requested': return 'Not requested: discovery was run without this part.';
    default: return `Status "${safe(section.status)}".${message}`;
  }
}

/** Everything the tables need to look up, built once. */
function context(graph, inventory, given) {
  const profile = profileOf(given ?? graph);
  const is = (node, ...roles) => hasRole(profile, node, ...roles);
  const nodes = graph.nodes ?? [];
  const edges = graph.edges ?? [];
  const groups = graph.groups ?? [];
  const containers = graph.containers ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const records = inventory && Array.isArray(inventory.resources) ? recordsByNode(graph, inventory, profile) : new Map();
  const facts = new Map();
  for (const n of nodes) if (records.has(n.id)) facts.set(n.id, new Map(keyFacts(records.get(n.id), profile)));
  const containerById = new Map(containers.map((c) => [c.id, c]));
  const accountByKey = new Map();
  for (const c of containers) if (c.kind === 'account') accountByKey.set(lower(String(c.nativeId ?? c.id).split('/').pop()), c);
  const accountName = (id) => (id ? accountByKey.get(lower(id))?.name ?? id : '');
  const memberOf = new Map();
  for (const g of groups) for (const m of g.members ?? []) memberOf.set(m, g);
  const out = new Map();
  const into = new Map();
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    if (!into.has(e.to)) into.set(e.to, []);
    out.get(e.from).push(e);
    into.get(e.to).push(e);
  }
  const findingsOf = new Map();
  for (const f of graph.findings ?? []) {
    if (f.node == null) continue;
    if (!findingsOf.has(f.node)) findingsOf.set(f.node, []);
    findingsOf.get(f.node).push(f);
  }
  const resolved = nodes.filter((n) => n.status === 'resolved');
  // A narrowed graph keeps the neighbours its links name. They are resolved nodes
  // whose group was not selected.
  // A child record is in no member list: it is in the selection with the resource it belongs to, or with its own group (CR-10).
  const childInScope = childRecordScope(graph);
  const inScope = (n) => memberOf.has(n.id) || groups.length === 0 || !n.scope?.group || childInScope(n);
  // Cost per resource, only when the inventory has cost amounts.
  const costs = (graph.costs?.items ?? []).length ? nodeCosts(graph) : null;
  return { graph, profile, t: profile.terms, k: profile.keys, is, nodes, edges, groups, containers, byId, records, facts, containerById, accountName, memberOf, out, into, findingsOf, resolved, inScope, costs };
}

const nodeOrder = (ctx) => (a, b) => byText(ctx.accountName(a.scope?.account), ctx.accountName(b.scope?.account))
  || byText(a.scope?.group, b.scope?.group) || byText(a.typeLabel, b.typeLabel) || byText(a.name, b.name) || byText(a.id, b.id);

/** The address a public IP resource holds, or its name when no address is recorded. */
function publicIpText(ctx, node) {
  const ip = ctx.facts.get(node.id)?.get('IP address');
  return ip && ip !== 'Not assigned' ? ip : node.name;
}

function ipColumns(ctx, node) {
  const facts = ctx.facts.get(node.id) ?? new Map();
  const viaNics = (ctx.out.get(node.id) ?? []).filter((e) => e.kind === 'network-interface').map((e) => ctx.byId.get(e.to)).filter(Boolean);
  const privateOf = (n) => stripAllocation(pick(ctx.facts.get(n.id) ?? new Map(), FACT_COLUMNS.privateIp) || n.details?.privateIp || '');
  const publicOf = (n) => (ctx.out.get(n.id) ?? []).filter((e) => e.kind === 'public-ip').map((e) => ctx.byId.get(e.to)).filter(Boolean).map((p) => publicIpText(ctx, p));
  const privateIp = unique([stripAllocation(pick(facts, FACT_COLUMNS.privateIp) || node.details?.privateIp || ''), ...viaNics.map(privateOf)]).join(', ');
  const publicIp = ctx.is(node, 'public-address')
    ? (facts.get('IP address') ?? '')
    : unique([...publicOf(node), ...viaNics.flatMap(publicOf)]).join(', ');
  return { privateIp, publicIp };
}

function addressOf(ctx, node) {
  const facts = ctx.facts.get(node.id) ?? new Map();
  const rec = ctx.records.get(node.id);
  return pick(facts, FACT_COLUMNS.address) || node.details?.addressSpace || node.details?.addressPrefix
    || rec?.properties?.addressPrefix || (rec?.properties?.addressPrefixes ?? []).join(', ') || '';
}

function highestSeverity(findings) {
  const found = SEVERITY_ORDER.find((s) => findings.some((f) => f.severity === s));
  return found ? SEVERITY_LABEL[found] : '';
}

// ---------------------------------------------------------------- Summary

function summaryTable(ctx, { generator, title }) {
  const { graph, profile, t } = ctx;
  const source = graph.sources?.[0] ?? {};
  const scope = source.scope ?? {};
  const rows = [];
  const add = (item, value) => rows.push({ item, value });
  add('Title', safe(title ?? 'SpartanAtlas export'));
  add('Generated by', safe(generator ?? 'SpartanAtlas'));
  add('Inventory retrieved at', source.retrievedAt ? safe(source.retrievedAt) : 'Not recorded');
  add('Source', (graph.sources ?? []).map((s) => safe(s.path)).filter(Boolean).join('; ') || 'Not recorded');

  const narrowed = profile.inventory.scopeParts(scope);
  if (narrowed.container) {
    const c = ctx.containers.find((x) => lower(x.nativeId) === lower(narrowed.container));
    add(`Discovery scope: ${t.container}`, c ? `${c.name} (${safe(narrowed.container)})` : safe(narrowed.container));
  }
  const subs = narrowed.accounts.length ? narrowed.accounts
    : ctx.containers.filter((c) => c.kind === 'account').map((c) => ({ id: String(c.nativeId ?? c.id).split('/').pop(), name: c.name }));
  add(`Discovery scope: ${t.accounts}`, subs.map((s) => (s.name && s.name !== s.id ? `${safe(s.name)} (${safe(s.id)})` : safe(s.id))).join('; ') || 'Not recorded');
  add(`Discovery scope: ${t.group}`, narrowed.group ? safe(narrowed.group) : `Not narrowed to one ${t.group}`);
  add('Discovery scope: tag filter', Object.keys(narrowed.tags).length ? tagsText(narrowed.tags) : 'None');

  const unresolved = ctx.nodes.length - ctx.resolved.length;
  const context = ctx.resolved.filter((n) => !ctx.inScope(n)).length;
  const accounts = new Set([...ctx.groups.map((g) => lower(g.account)), ...ctx.resolved.filter(ctx.inScope).map((n) => lower(n.scope?.account))].filter(Boolean));
  // Child and instance records are parts of a resource: counted apart, never inside "Resources".
  const childRecords = ctx.resolved.filter((n) => ctx.inScope(n) && isChildRecord(n)).length;
  add('Resources', ctx.resolved.length - context - childRecords);
  if (childRecords) add('Child and instance records', childRecords);
  if (context) add('Linked resources outside the selection', context);
  add('Unresolved references (not in this inventory)', unresolved);
  add('Links', ctx.edges.length);
  add('Inferred links', ctx.edges.filter((e) => e.derivation === 'inferred').length);
  add(t.Groups, ctx.groups.length);
  // The same numbers every command prints (groupCounts): said only when some groups hold nothing.
  const held = groupCounts(graph);
  if (held.empty) add(`${t.Groups} without resources`, held.empty);
  if (held.notRead) add(`${t.Groups} not read`, held.notRead);
  add(t.Accounts, accounts.size);
  const findings = graph.findings ?? [];
  add('Findings', findings.length);
  // Only when a rule file was given: said apart, so they are never read as something a provider reported.
  if (findings.some((f) => f.source === 'user-rule')) add('Findings: from your own rules (potential)', findings.filter((f) => f.source === 'user-rule').length);
  for (const s of SEVERITY_ORDER) add(`Findings: ${SEVERITY_LABEL[s].toLowerCase()} severity`, findings.filter((f) => f.severity === s).length);
  add('Role assignments', (graph.permissions ?? []).length);

  const sections = graph.discovery?.sections ?? {};
  const names = Object.keys(sections);
  if (names.length === 0) {
    add('Discovery', 'This inventory does not record which parts of discovery ran. Governance data (recommendations, policy, security, role assignments) was not requested.');
  } else {
    const listed = profile.sections.filter((p) => !p.optional).map((p) => p.key);
    const ordered = [...listed, ...names.filter((n) => !listed.includes(n)).sort(byText)];
    for (const n of ordered) add(`Discovery: ${sectionOf(profile, n)?.label ?? safe(n)}`, sectionSentence(sections[n]));
  }
  // Cost lines only when cost was read: one per currency, never a sum across currencies.
  const cost = analyzeCosts(graph);
  if (cost.available) {
    add('Cost period', cost.period.text);
    for (const t of cost.totals) add(`${cost.kindText} for the period (${currencyText(t.currency)})${cost.narrowed ? ', selected resources only' : ''}`, t.amount);
    if (!cost.totals.length) add(`${cost.kindText} for the period`, noCostText(cost));
    for (const t of cost.unused.totals) if (t.amount > 0) add(`Potential saving, at most (${currencyText(t.currency)})`, `${t.amount.toFixed(2)}: the cost of ${plural(t.resources, 'resource')} that ${t.resources === 1 ? 'looks' : 'look'} unused. Not a confirmed saving.`);
  }
  add('Secrets', 'Secret values are never included.');
  add('Sensitivity', 'This export describes infrastructure (names, addresses, configuration). Share it only with people who may see that.');

  return {
    name: 'Summary',
    description: 'What this export covers, how much it holds and which parts of discovery were read.',
    columns: [
      { key: 'item', label: 'Item', width: 46, type: 'string' },
      { key: 'value', label: 'Value', width: 90, type: 'string' },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Resources

function resourcesTable(ctx) {
  const { t, k } = ctx;
  const rows = [...ctx.resolved].sort(nodeOrder(ctx)).map((n) => {
    const facts = ctx.facts.get(n.id) ?? new Map();
    const rec = ctx.records.get(n.id);
    const findings = ctx.findingsOf.get(n.id) ?? [];
    const { privateIp, publicIp } = ipColumns(ctx, n);
    return {
      name: safe(n.name),
      type: n.typeLabel,
      nativeType: n.type,
      category: CATEGORY_LABEL[n.category] ?? n.category,
      [k.account]: safe(ctx.accountName(n.scope?.account)),
      [k.accountId]: n.scope?.account ?? '',
      [k.group]: safe(n.scope?.group),
      region: n.scope?.region ?? '',
      inSelection: yesNo(ctx.inScope(n)),
      size: pick(facts, FACT_COLUMNS.size) || n.details?.size || '',
      os: pick(facts, FACT_COLUMNS.os),
      privateIp,
      publicIp,
      address: addressOf(ctx, n),
      state: pick(facts, FACT_COLUMNS.state),
      keyFacts: [...facts].filter(([label]) => label !== 'Tags').map(([label, value]) => `${label}: ${value}`).join('; '),
      tags: tagsText(rec?.tags ?? n.details?.tags),
      linksOut: (ctx.out.get(n.id) ?? []).length,
      linksIn: (ctx.into.get(n.id) ?? []).length,
      findings: findings.length,
      highestSeverity: highestSeverity(findings),
      resourceId: safe(n.nativeId ?? n.id),
      ...(ctx.costs ? costCells(ctx.costs.get(n.id)) : {}),
    };
  });
  return {
    name: 'Resources',
    description: 'One row per resource, with its key facts, tags, link counts and findings.',
    columns: [
      { key: 'name', label: 'Name', width: 30 },
      { key: 'type', label: 'Type', width: 26 },
      { key: 'nativeType', label: t.nativeType, width: 36 },
      { key: 'category', label: 'Category', width: 14 },
      { key: k.account, label: t.Account, width: 30 },
      { key: k.accountId, label: `${t.Account} ID`, width: 38 },
      { key: k.group, label: t.Group, width: 24 },
      { key: 'region', label: 'Region', width: 14 },
      { key: 'inSelection', label: 'In selection', width: 12 },
      { key: 'size', label: 'Size / SKU', width: 20 },
      { key: 'os', label: 'Operating system', width: 16 },
      { key: 'privateIp', label: 'Private IP', width: 18 },
      { key: 'publicIp', label: 'Public IP', width: 18 },
      { key: 'address', label: 'Address space / prefix', width: 22 },
      { key: 'state', label: 'State', width: 14 },
      { key: 'keyFacts', label: 'Key facts', width: 60 },
      { key: 'tags', label: 'Tags', width: 40 },
      { key: 'linksOut', label: 'Links out', width: 10, type: 'number' },
      { key: 'linksIn', label: 'Links in', width: 10, type: 'number' },
      { key: 'findings', label: 'Findings', width: 10, type: 'number' },
      { key: 'highestSeverity', label: 'Highest severity', width: 16 },
      // Cost columns exist only when the inventory has cost, so older exports keep their shape.
      ...(ctx.costs ? [{ key: 'cost', label: 'Cost for the period', width: 16, type: 'number' }, { key: 'costCurrency', label: 'Cost currency', width: 14 }] : []),
      { key: 'resourceId', label: 'Resource ID', width: 60 },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Links

function crosses(a, b) {
  if (!a || !b) return 'unknown';
  return yesNo(lower(a) !== lower(b));
}

/** Calls that telemetry recorded (links of class runtime-observed). Absent when there are none. */
function runtimeTable(ctx) {
  const rows = runtimeRows({ nodes: ctx.nodes, edges: ctx.edges }).map((r) => ({ ...r, from: safe(r.from), target: safe(r.target), to: safe(r.to), reason: safe(r.reason) }));
  return {
    name: RUNTIME_TITLE,
    description: RUNTIME_NOTE,
    columns: [
      { key: 'from', label: 'Recorded by', width: 28 }, { key: 'fromType', label: 'Recorded by type', width: 24 },
      { key: 'target', label: 'Target as recorded', width: 40 }, { key: 'to', label: 'Matched to', width: 28 }, { key: 'toType', label: 'Matched type', width: 30 },
      { key: 'type', label: 'Kind', width: 16 }, { key: 'calls', label: 'Calls', width: 10 }, { key: 'period', label: 'Period', width: 44 },
      { key: 'linkClass', label: 'Class', width: 18 }, { key: 'confidence', label: 'Confidence', width: 12 }, { key: 'reason', label: 'Basis', width: 60 },
    ],
    rows,
  };
}

function linksTable(ctx) {
  const { t, k } = ctx;
  const rows = ctx.edges.map((e) => {
    const from = ctx.byId.get(e.from) ?? {};
    const to = ctx.byId.get(e.to) ?? {};
    const ev = e.evidence?.[0] ?? {};
    const sameAccount = lower(from.scope?.account) === lower(to.scope?.account);
    return {
      fromName: safe(from.name),
      fromType: from.typeLabel ?? '',
      [k.fromGroup]: safe(from.scope?.group),
      relationship: ctx.profile.relationshipText[e.kind] ?? e.kind,
      toName: safe(to.name),
      toType: to.typeLabel ?? '',
      [k.toGroup]: safe(to.scope?.group),
      // The same group name in two subscriptions is two different groups.
      [k.crossesGroup]: from.scope?.group && to.scope?.group && !sameAccount ? 'yes' : crosses(from.scope?.group, to.scope?.group),
      [k.crossesAccount]: crosses(from.scope?.account, to.scope?.account),
      basis: e.derivation === 'inferred' ? `Inferred: ${safe(e.reason ?? 'no reason recorded')}` : 'Stated by a field',
      linkClass: e.basis ?? (e.derivation === 'inferred' ? 'inferred' : to.status === 'unresolved' || from.status === 'unresolved' ? 'unresolved' : 'explicit'),
      confidence: e.confidence ?? '',
      targetStatus: to.status === 'unresolved' || from.status === 'unresolved' ? 'not in inventory' : 'resolved',
      sourceField: safe(ev.field),
      line: Number.isInteger(ev.line) ? ev.line : '',
      fromId: safe(from.nativeId ?? e.from),
      toId: safe(to.nativeId ?? e.to),
      sortKey: e.id,
    };
  }).sort((a, b) => byText(a[k.fromGroup], b[k.fromGroup]) || byText(a.fromName, b.fromName)
    || byText(a.relationship, b.relationship) || byText(a.toName, b.toName) || byText(a.sortKey, b.sortKey));
  for (const r of rows) delete r.sortKey;
  return {
    name: 'Links',
    description: 'One row per link between two resources, with the inventory field that states it.',
    columns: [
      { key: 'fromName', label: 'From name', width: 28 },
      { key: 'fromType', label: 'From type', width: 24 },
      { key: k.fromGroup, label: `From ${t.group}`, width: 22 },
      { key: 'relationship', label: 'Relationship', width: 34 },
      { key: 'toName', label: 'To name', width: 28 },
      { key: 'toType', label: 'To type', width: 24 },
      { key: k.toGroup, label: `To ${t.group}`, width: 22 },
      { key: k.crossesGroup, label: `Crosses ${t.group}`, width: 14 },
      { key: k.crossesAccount, label: `Crosses ${t.account}`, width: 14 },
      { key: 'basis', label: 'Basis', width: 40 },
      { key: 'linkClass', label: 'Class', width: 22 },
      { key: 'confidence', label: 'Confidence', width: 12 },
      { key: 'targetStatus', label: 'Target status', width: 16 },
      { key: 'sourceField', label: 'Source field', width: 50 },
      { key: 'line', label: 'Line', width: 8, type: 'number' },
      { key: 'fromId', label: 'From ID', width: 60 },
      { key: 'toId', label: 'To ID', width: 60 },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Findings

function findingsTable(ctx) {
  const { t, k } = ctx;
  const rows = (ctx.graph.findings ?? []).map((f) => {
    const node = f.node != null ? ctx.byId.get(f.node) : null;
    const parsed = ctx.profile.inventory.parseNativeId(f.target);
    const source = f.source === 'spartanatlas' ? 'SpartanAtlas' : f.source === 'user-rule' ? 'Your own rule' : (ctx.profile.findingSources[f.source] ? sourceLabel(ctx.profile, f.source, { short: true }) : safe(f.source));
    const ev = f.evidence?.[0] ?? {};
    const container = !node && f.target ? ctx.containers.find((c) => lower(c.nativeId) === lower(f.target)) : null;
    return {
      severity: SEVERITY_LABEL[f.severity] ?? safe(f.severity),
      certainty: f.source === 'user-rule' ? 'Potential (your own rule)' : f.certainty === 'reported' ? `Reported by ${source}` : 'Potential (read from configuration)',
      source,
      kind: FINDING_KIND[f.kind] ?? safe(f.kind),
      category: safe(f.category),
      title: safe(f.title),
      detail: safe(f.detail),
      resourceName: safe(node?.name ?? container?.name ?? parsed.name),
      resourceType: node?.typeLabel ?? (container ? kindLabel(ctx.profile, container.kind, { lowerCase: true }) : ''),
      [k.group]: safe(node?.scope?.group ?? parsed.group),
      [k.account]: safe(ctx.accountName(node?.scope?.account ?? parsed.account)),
      target: safe(node?.nativeId ?? f.target),
      sourceField: safe(ev.field),
      line: Number.isInteger(ev.line) ? ev.line : '',
      order: [SEVERITY_ORDER.indexOf(f.severity) < 0 ? 99 : SEVERITY_ORDER.indexOf(f.severity), f.id],
    };
  }).sort((a, b) => a.order[0] - b.order[0] || byText(a.source, b.source) || byText(a.title, b.title)
    || byText(a.resourceName, b.resourceName) || byText(a.order[1], b.order[1]));
  for (const r of rows) delete r.order;
  return {
    name: 'Findings',
    description: 'What the cloud provider\'s own services reported, and what SpartanAtlas read from configuration. A "potential" finding may be intended.',
    columns: [
      { key: 'severity', label: 'Severity', width: 10 },
      { key: 'certainty', label: 'Certainty', width: 34 },
      { key: 'source', label: 'Source', width: 20 },
      { key: 'kind', label: 'Kind', width: 18 },
      { key: 'category', label: 'Category', width: 22 },
      { key: 'title', label: 'Title', width: 50 },
      { key: 'detail', label: 'Detail', width: 60 },
      { key: 'resourceName', label: 'Resource name', width: 28 },
      { key: 'resourceType', label: 'Resource type', width: 24 },
      { key: k.group, label: t.Group, width: 22 },
      { key: k.account, label: t.Account, width: 30 },
      { key: 'target', label: 'Resource ID or scope', width: 60 },
      { key: 'sourceField', label: 'Source field', width: 16 },
      { key: 'line', label: 'Line', width: 8, type: 'number' },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Role assignments

function rolesTable(ctx) {
  const namesOption = ctx.profile.sections.find((p) => p.role === 'principals')?.option;
  const rows = (ctx.graph.permissions ?? []).map((p) => {
    const principal = p.principal?.node != null ? ctx.byId.get(p.principal.node) : null;
    return {
      principalType: safe(p.principal?.type),
      principalId: safe(p.principal?.id),
      // A display name is shown as read: it is a name, not a secret-bearing value.
      principalName: typeof p.principal?.name === 'string' ? p.principal.name : '',
      principalResource: principal ? `${safe(principal.name)} (${principal.typeLabel})` : '',
      role: safe(p.role),
      scopeKind: ctx.profile.containerKinds[p.scope?.kind] && p.scope.kind !== 'other' ? kindLabel(ctx.profile, p.scope.kind, { lowerCase: true }) : safe(p.scope?.kind),
      scopeName: safe(p.scope?.name),
      scopeId: safe(p.scope?.nativeId ?? p.scope?.id),
      order: [ctx.profile.permissions.scopeOrder.indexOf(p.scope?.kind) < 0 || p.scope?.kind === 'other' ? 99 : ctx.profile.permissions.scopeOrder.indexOf(p.scope?.kind), p.id],
    };
  }).sort((a, b) => a.order[0] - b.order[0] || byText(a.scopeName, b.scopeName) || byText(a.role, b.role)
    || byText(a.principalId, b.principalId) || byText(a.order[1], b.order[1]));
  for (const r of rows) delete r.order;
  return {
    name: 'Role assignments',
    description: `Who holds which role, and where. Principal name is filled when discovery read display names${namesOption ? ` (${namesOption})` : ''}; otherwise a principal is named only when it is a managed identity in this inventory.`,
    columns: [
      { key: 'principalType', label: 'Principal type', width: 18 },
      { key: 'principalId', label: 'Principal ID', width: 38 },
      { key: 'principalName', label: 'Principal name', width: 30 },
      { key: 'principalResource', label: 'Principal resource', width: 34 },
      { key: 'role', label: 'Role', width: 34 },
      { key: 'scopeKind', label: 'Scope kind', width: 18 },
      { key: 'scopeName', label: 'Scope name', width: 32 },
      { key: 'scopeId', label: 'Scope ID', width: 60 },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Network

function networkTable(ctx) {
  const { t, k } = ctx;
  const names = (list) => unique(list.map((n) => n?.name)).sort(byText).join(', ');
  const outKind = (id, kind) => (ctx.out.get(id) ?? []).filter((e) => e.kind === kind).map((e) => ctx.byId.get(e.to)).filter(Boolean);
  const inKind = (id, kind) => (ctx.into.get(id) ?? []).filter((e) => e.kind === kind).map((e) => ctx.byId.get(e.from)).filter(Boolean);
  const vnetOf = (subnet) => inKind(subnet.id, 'contains').find((n) => ctx.is(n, 'network'));
  // The network a subnet belongs to, read from its ID when the network is not in the graph.
  const vnetName = (subnet) => vnetOf(subnet)?.name ?? ctx.profile.inventory.parentNetworkName(subnet.nativeId);
  const connected = (subnet) => new Set(inKind(subnet.id, 'subnet').map((n) => n.id));
  const base = (n) => ({
    [k.account]: safe(ctx.accountName(n.scope?.account)),
    [k.group]: safe(n.scope?.group),
    region: n.scope?.region ?? '',
  });
  const rows = [];
  const resolved = [...ctx.resolved].sort(nodeOrder(ctx));
  const vnets = resolved.filter((n) => ctx.is(n, 'network'));
  const listed = new Set();
  const subnetRow = (s) => {
    listed.add(s.id);
    return {
      item: 'Subnet', virtualNetwork: safe(vnetName(s)), subnet: safe(s.name), resource: '', address: addressOf(ctx, s), ipAddress: '',
      ...base(s),
      networkSecurityGroup: safe(names(outKind(s.id, 'network-security-group'))),
      routeTable: safe(names(outKind(s.id, 'route-table'))),
      peeredWith: '',
      connectedResources: connected(s).size,
      usedBy: '',
    };
  };
  for (const v of vnets) {
    const subnets = outKind(v.id, 'contains').filter((n) => ctx.is(n, 'subnet') && n.status === 'resolved');
    const all = new Set(subnets.flatMap((s) => [...connected(s)]));
    const peers = unique([...outKind(v.id, 'peering'), ...inKind(v.id, 'peering')].map((n) => n.name)).sort(byText);
    rows.push({
      item: 'Virtual network', virtualNetwork: safe(v.name), subnet: '', resource: '', address: addressOf(ctx, v), ipAddress: '',
      ...base(v),
      networkSecurityGroup: '', routeTable: '',
      peeredWith: safe(peers.join(', ')),
      connectedResources: all.size,
      usedBy: '',
    });
    for (const s of subnets) rows.push(subnetRow(s));
  }
  // Subnets whose network is not part of this export.
  for (const s of resolved) if (ctx.is(s, 'subnet') && !listed.has(s.id)) rows.push(subnetRow(s));
  for (const n of resolved) {
    if (!ctx.is(n, ...NETWORK_EXTRA_ROLES)) continue;
    const subnets = outKind(n.id, 'subnet');
    const { privateIp, publicIp } = ipColumns(ctx, n);
    const users = ctx.is(n, 'public-address') ? inKind(n.id, 'public-ip')
      : [...inKind(n.id, 'gateway'), ...inKind(n.id, 'local-gateway'), ...inKind(n.id, 'next-hop')];
    rows.push({
      item: n.typeLabel,
      virtualNetwork: safe(unique(subnets.map(vnetName)).join(', ')),
      subnet: safe(names(subnets)),
      resource: safe(n.name),
      address: ctx.is(n, 'public-address') ? '' : addressOf(ctx, n),
      ipAddress: unique([publicIp, privateIp]).join(', ') || (ctx.facts.get(n.id)?.get('Gateway IP') ?? ''),
      ...base(n),
      networkSecurityGroup: '', routeTable: '', peeredWith: '',
      connectedResources: '',
      usedBy: safe(names(users)),
    });
  }
  return {
    name: 'Network',
    description: 'Virtual networks and their subnets, then gateways, firewalls and public IP addresses. Derived from the links and the inventory records.',
    columns: [
      { key: 'item', label: 'Item', width: 24 },
      { key: 'virtualNetwork', label: 'Virtual network', width: 24 },
      { key: 'subnet', label: 'Subnet', width: 24 },
      { key: 'resource', label: 'Resource', width: 26 },
      { key: 'address', label: 'Address space / prefix', width: 22 },
      { key: 'ipAddress', label: 'IP address', width: 22 },
      { key: k.account, label: t.Account, width: 30 },
      { key: k.group, label: t.Group, width: 22 },
      { key: 'region', label: 'Region', width: 14 },
      { key: 'networkSecurityGroup', label: 'Network security group', width: 24 },
      { key: 'routeTable', label: 'Route table', width: 20 },
      { key: 'peeredWith', label: 'Peered with', width: 24 },
      { key: 'connectedResources', label: 'Connected resources', width: 12, type: 'number' },
      { key: 'usedBy', label: 'Used by', width: 26 },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Containers and tags

function groupsTable(ctx) {
  const { t, k } = ctx;
  const rows = ctx.groups.map((g) => {
    const c = ctx.containerById.get(g.id);
    const count = (g.members ?? []).filter((m) => ctx.byId.get(m)?.status === 'resolved').length;
    return {
      name: safe(g.name),
      [k.account]: safe(ctx.accountName(g.account)),
      region: c?.region ?? '',
      resources: count,
      tags: tagsText(c?.tags),
      // "Yes" only when the group's resources could have been read; a group whose resources were not read says so.
      empty: count === 0 && typeof g.notRead === 'string' && g.notRead ? 'not read' : yesNo(count === 0),
      id: g.id,
    };
  }).sort((a, b) => byText(a[k.account], b[k.account]) || byText(a.name, b.name) || byText(a.id, b.id));
  for (const r of rows) delete r.id;
  return {
    name: t.Groups,
    description: `Every ${t.group} in this export, including empty ones.`,
    columns: [
      { key: 'name', label: 'Name', width: 28 },
      { key: k.account, label: t.Account, width: 32 },
      { key: 'region', label: 'Region', width: 14 },
      { key: 'resources', label: 'Resources', width: 10, type: 'number' },
      { key: 'tags', label: 'Tags', width: 40 },
      { key: 'empty', label: 'Empty', width: 8 },
    ],
    rows,
  };
}

function accountsTable(ctx) {
  const { t, k } = ctx;
  const rows = ctx.containers.filter((c) => c.kind === 'account').map((c) => {
    const key = lower(String(c.nativeId ?? c.id).split('/').pop());
    const path = [];
    const seen = new Set();
    for (let p = ctx.containerById.get(c.parent); p && !seen.has(p.id); p = ctx.containerById.get(p.parent)) { seen.add(p.id); path.unshift(safe(p.name)); }
    return {
      name: safe(c.name),
      id: String(c.nativeId ?? c.id).split('/').pop(),
      [k.containerPath]: path.join(' > '),
      [k.groups]: ctx.groups.filter((g) => lower(g.account) === key).length,
      resources: ctx.resolved.filter((n) => lower(n.scope?.account) === key && ctx.inScope(n)).length,
    };
  }).sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id));
  return {
    name: t.Accounts,
    description: `Every ${t.account} in this export, with the ${t.containers} above it (outermost first).`,
    columns: [
      { key: 'name', label: 'Name', width: 34 },
      { key: 'id', label: 'ID', width: 38 },
      { key: k.containerPath, label: `${t.Container} path`, width: 40 },
      { key: k.groups, label: t.Groups, width: 12, type: 'number' },
      { key: 'resources', label: 'Resources', width: 10, type: 'number' },
    ],
    rows,
  };
}

function tagsTable(ctx) {
  const counts = new Map();
  for (const n of ctx.resolved) {
    const tags = ctx.records.get(n.id)?.tags ?? n.details?.tags;
    if (!tags || typeof tags !== 'object') continue;
    for (const [k, v] of Object.entries(redact(tags, ['tags']).value)) {
      const key = JSON.stringify([k, String(v ?? '')]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const rows = [...counts].map(([key, resources]) => {
    const [tagName, tagValue] = JSON.parse(key);
    return { tagName, tagValue, resources };
  }).sort((a, b) => byText(a.tagName, b.tagName) || byText(a.tagValue, b.tagValue));
  return {
    name: 'Tags',
    description: 'Every tag name and value in use, with the number of resources that carry it.',
    columns: [
      { key: 'tagName', label: 'Tag name', width: 26 },
      { key: 'tagValue', label: 'Tag value', width: 36 },
      { key: 'resources', label: 'Resources', width: 10, type: 'number' },
    ],
    rows,
  };
}

// ---------------------------------------------------------------- Cost

const currencyText = (c) => (c === NO_CURRENCY ? 'currency not stated' : c);
/** The two cost cells of a resource row. A resource billed in several currencies gets no single amount. */
function costCells(list) {
  if (!list?.length) return { cost: '', costCurrency: '' };
  if (list.length > 1) return { cost: '', costCurrency: `several (${list.map((c) => currencyText(c.currency)).join(', ')}): see the Cost sheet` };
  return { cost: list[0].amount, costCurrency: currencyText(list[0].currency) };
}

/** Three tables: every billed amount, the amounts by service, and the totals per currency and subscription. Empty when cost was not read. */
function costTables(ctx) {
  const { t, k } = ctx;
  const cost = analyzeCosts(ctx.graph, { top: 0 });
  const columnsOf = (list) => list.map(([key, label, width, type]) => ({ key, label, width, ...(type ? { type } : {}) }));
  const shells = [
    { name: 'Cost', description: `One row per billed amount: a resource and the service it was charged under, for the period on the Cost totals sheet. ${cost.kindText} as reported by the billing data, not a forecast.`,
      columns: columnsOf([['resource', 'Resource', 30], ['type', 'Type', 26], [k.account, t.Account, 30], [k.group, t.Group, 24], ['region', 'Region', 14], ['service', 'Service', 28], ['amount', 'Amount', 14, 'number'], ['currency', 'Currency', 12], ['inInventory', 'In this inventory', 22], ['looksUnused', 'Looks unused', 12], ['tags', 'Tags', 40], ['billedId', 'Billed resource ID', 60], ['sourceField', 'Source field', 24], ['line', 'Line', 8, 'number']]) },
    { name: 'Cost by service', description: 'Amounts per service and currency. Amounts in different currencies are never added together.',
      columns: columnsOf([['service', 'Service', 34], ['currency', 'Currency', 12], ['amount', 'Amount', 14, 'number'], ['resources', 'Billed resources', 14, 'number']]) },
    { name: 'Cost totals', description: `Totals per currency and per ${t.account} for the period. "Potential saving" is the cost of resources that look unused: a ceiling, not a confirmed saving.`,
      columns: columnsOf([['scope', 'Scope', 34], [k.accountId, `${t.Account} ID`, 38], ['currency', 'Currency', 12], ['total', 'Total', 14, 'number'], ['basis', 'Basis', 30], ['itemized', 'Listed per resource', 16, 'number'], ['matched', 'On resources in this inventory', 18, 'number'], ['unmatched', 'Not matched to a resource', 18, 'number'], ['notItemized', 'Not attributed to a resource', 18, 'number'], ['potentialSaving', 'Potential saving, at most', 18, 'number'], ['kind', 'Kind of cost', 16], ['periodFrom', 'Period from', 12], ['periodTo', 'Period to', 12]]) },
    { name: 'Cost history', description: `Totals per month, ${t.account} and currency for earlier periods, as the billing data reported them. History, not a forecast. Only complete months are comparable.`,
      columns: columnsOf([['month', 'Month', 12], ['from', 'From', 12], ['to', 'To', 12], [k.account, t.Account, 34], [k.accountId, `${t.Account} ID`, 38], ['currency', 'Currency', 12], ['total', 'Total', 14, 'number'], ['kind', 'Kind of cost', 16], ['complete', 'Complete month', 14]]) },
  ];
  if (!cost.available) return shells.map((t) => ({ ...t, rows: [] }));
  const unused = new Set((ctx.graph.findings ?? []).filter((f) => f.kind === 'unused' && f.node != null).map((f) => f.node));
  const items = (ctx.graph.costs.items ?? []).map((x) => {
    const n = x.node != null ? ctx.byId.get(x.node) : null;
    return {
      resource: safe(n ? n.name : String(x.target).split('/').filter(Boolean).pop()),
      type: n?.typeLabel ?? '',
      [k.account]: safe(ctx.accountName(n?.scope?.account ?? x.account)),
      [k.group]: safe(n?.scope?.group ?? x.group),
      region: n?.scope?.region ?? '',
      service: safe(x.service),
      amount: x.amount,
      currency: currencyText(x.currency),
      inInventory: !n ? 'no' : x.via === 'parent' ? 'yes (child, counted with its parent)' : 'yes',
      looksUnused: n ? yesNo(unused.has(n.id)) : '',
      tags: n ? tagsText(ctx.records.get(n.id)?.tags ?? n.details?.tags) : '',
      billedId: safe(x.target),
      sourceField: x.evidence?.[0]?.field ?? '',
      line: x.evidence?.[0]?.line ?? '',
    };
  }).sort((a, b) => byText(a.currency, b.currency) || b.amount - a.amount || byText(a.resource, b.resource) || byText(a.billedId, b.billedId));
  const services = cost.byService.map((s) => ({ service: s.service ? safe(s.service) : 'Service not stated', currency: currencyText(s.currency), amount: s.amount, resources: s.resources }));
  const saving = new Map(cost.unused.totals.map((t) => [t.currency, t.amount]));
  const period = { kind: cost.kindText, periodFrom: cost.period.from ?? '', periodTo: cost.period.to ?? '' };
  const monthState = new Map(cost.history.flatMap((h) => h.months.map((m) => [`${h.currency}|${m.from}|${m.to}`, m])));
  const history = (ctx.graph.costs.history ?? []).map((h) => {
    const m = monthState.get(`${h.currency}|${h.from}|${h.to}`);
    return { month: m?.wholeMonth ? h.from.slice(0, 7) : '', from: h.from, to: h.to, [k.account]: safe(h.scope === 'group' && h.group ? `${t.Group} ${h.group} in ${ctx.accountName(h.account)}` : ctx.accountName(h.account)), [k.accountId]: safe(h.account), currency: currencyText(h.currency), total: h.total, kind: cost.kindText, complete: yesNo(Boolean(m?.complete)) };
  }).sort((a, b) => byText(a.currency, b.currency) || byText(a.from, b.from) || byText(a[k.account], b[k.account]));
  const totals = [
    ...cost.totals.map((t) => ({
      scope: cost.narrowed ? 'Selected resources' : 'Everything in this export', [k.accountId]: '', currency: currencyText(t.currency), total: t.amount,
      basis: 'Sum of the rows below in this currency', itemized: t.itemized, matched: t.matched, unmatched: t.unmatched, notItemized: t.notItemized,
      potentialSaving: saving.get(t.currency) ?? 0, ...period,
    })),
    ...cost.byAccount.map((a) => ({
      scope: safe(a.groups ? `${t.Group} ${a.groups.join(', ')} in ${a.name ?? a.account}` : a.name ?? a.account), [k.accountId]: safe(a.account), currency: currencyText(a.currency), total: a.amount,
      basis: a.reported === null ? 'Sum of the amounts per resource' : a.groups ? `Total reported by the billing data for the ${t.group}, not the whole ${t.account}` : 'Total reported by the billing data', itemized: a.itemized, matched: '', unmatched: '',
      notItemized: a.notItemized ?? '', potentialSaving: '', ...period,
    })),
  ];
  return [{ ...shells[0], rows: items }, { ...shells[1], rows: services }, { ...shells[2], rows: totals }, { ...shells[3], rows: history }];
}

/**
 * The export tables for a graph, in workbook order. Summary and Resources are
 * always present; the others are left out when they would be empty.
 *
 * @param graph      a SpartanAtlas graph, already narrowed to what should be exported
 * @param inventory  the parsed inventory the graph came from (for key facts); optional
 * @returns {Array<{ name, description, columns: Array<{ key, label, width?, type? }>, rows: object[] }>}
 */
export function buildTables(graph, inventory, { generator, title, profile } = {}) {
  const ctx = context(graph, inventory, profile);
  const always = [summaryTable(ctx, { generator, title }), resourcesTable(ctx)];
  const optional = [linksTable(ctx), runtimeTable(ctx), findingsTable(ctx), rolesTable(ctx), networkTable(ctx), groupsTable(ctx), accountsTable(ctx), tagsTable(ctx), ...governanceTables(ctx, safe), ...costTables(ctx)];
  const tables = [...always, ...optional.filter((t) => t.rows.length > 0)];
  for (const t of tables) for (const c of t.columns) c.type ??= 'string';
  return tables;
}
