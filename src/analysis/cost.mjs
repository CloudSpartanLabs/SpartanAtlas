// Cost analysis of one graph: what the provider billed for a period, by account,
// group, category, service, region, tag and resource, and how much of it belongs
// to resources that carry findings.
// Provider-neutral: it reads only the graph's optional `costs` section.
//
// Rules:
//   * Amounts in different currencies are never added together. Every total and
//     every ranking is per currency.
//   * A missing `costs` section is "not read", never "nothing was spent".
//   * Cost on resources that look unused is a potential saving of at most that
//     amount for the period. It is never a confirmed saving.

const lower = (v) => String(v ?? '').toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** ISO 4217 code for "no currency": used when the billing data did not state one. */
export const NO_CURRENCY = 'XXX';

/** Round a sum of amounts to cents. Single amounts are kept as reported. */
export const roundMoney = (x) => {
  const r = Math.round(Number(x) * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};

/** "1,234.56". An amount that is not zero but rounds to zero is shown as "<0.01". */
export function formatAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  if (n !== 0 && Math.abs(n) < 0.005) return n > 0 ? '<0.01' : '>-0.01';
  const [whole, cents] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
}

/** "USD 1,234.56", or "1,234.56 (currency not stated)". */
export function formatMoney(amount, currency) {
  const text = formatAmount(amount);
  return !currency || currency === NO_CURRENCY ? `${text} (currency not stated)` : `${currency} ${text}`;
}

const KIND_TEXT = { actual: 'Actual cost', amortized: 'Amortized cost' };
/** "Actual cost" or "Amortized cost": every figure is labelled with the kind of cost it is. */
export const costKindText = (kind) => KIND_TEXT[kind] ?? 'Cost';
/** One sentence on what that kind of cost means. */
export const costKindNote = (kind) => (kind === 'amortized'
  ? 'Amortized cost is what the billing data reported for the period with up-front purchases, such as reservations and savings plans, spread over the time they cover instead of charged on the day they were bought.'
  : 'Actual cost is what the billing data reported as charged in the period. An up-front purchase, such as a reservation, appears in full in the period it was bought.');

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;
function dayNumber(text) {
  const m = DAY.exec(String(text ?? ''));
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
}

/** { name, from, to, days, wholeMonth, text } for a costs.period; days is inclusive, null when a date is missing. */
export function describePeriod(period) {
  const from = period?.from ?? null;
  const to = period?.to ?? null;
  const a = dayNumber(from); const b = dayNumber(to);
  const days = a !== null && b !== null && b >= a ? b - a + 1 : null;
  let wholeMonth = false;
  if (days !== null) {
    const [, y, m, d] = DAY.exec(from).map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const end = DAY.exec(to).map(Number);
    wholeMonth = d === 1 && end[1] === y && end[2] === m && end[3] === last;
  }
  const text = from && to ? `${from.slice(0, 10)} to ${to.slice(0, 10)}` : 'period not recorded';
  return { name: period?.name ?? null, from, to, days, wholeMonth, text };
}

const STATE_TEXT = {
  ok: 'Cost was read.',
  empty: 'Cost was read. The provider returned no cost for the period.',
  denied: 'Cost was not read: access was denied.',
  unavailable: 'Cost is not available for this scope or this kind of account.',
  error: 'Cost was not read: the request failed.',
  'not-requested': 'Cost was not requested in this discovery run.',
};

/**
 * Whether the graph has cost to analyse, and if not, why.
 * @returns {{ status, available, partial, message, text }}
 *   available  there are amounts to show (or the provider was read and returned none)
 *   partial    amounts are present but discovery reported a problem reading some of them
 */
export function costState(graph) {
  const costs = graph?.costs;
  const section = graph?.discovery?.sections?.cost;
  const rows = (costs?.items?.length ?? 0) + (costs?.accounts?.length ?? 0);
  let status = STATE_TEXT[section?.status] ? section.status : null;
  if (!status) status = costs ? (rows ? 'ok' : 'empty') : 'not-requested';
  const read = status === 'ok' || status === 'empty';
  const available = Boolean(costs) && (rows > 0 || read);
  const partial = available && !read;
  const message = section?.message ?? null;
  const text = partial
    ? `Cost was only partly read. ${message ?? STATE_TEXT[status]}`
    : [costs || status !== 'ok' ? STATE_TEXT[status] : 'Cost is recorded as read, but the inventory holds no cost section.', message].filter(Boolean).join(' ');
  return { status, available, partial, message, text };
}

/** Sums of amounts per (key, currency). */
class Ledger {
  constructor() { this.rows = new Map(); }
  add(key, currency, amount, info, mark) {
    const id = `${key}\u0000${currency}`;
    let row = this.rows.get(id);
    if (!row) { row = { ...info, currency, amount: 0, items: 0, marks: new Set() }; this.rows.set(id, row); }
    row.amount += amount;
    row.items++;
    if (mark != null) row.marks.add(mark);
    return row;
  }
  /** Rows per currency, largest amount first, then by label. `resources` counts the distinct resources behind a row. */
  list(labelOf = (r) => lower(r.label ?? r.name ?? '')) {
    return [...this.rows.values()].map(({ marks, ...r }) => ({ ...r, amount: roundMoney(r.amount), resources: marks.size }))
      .sort((a, b) => byText(a.currency, b.currency) || b.amount - a.amount || byText(labelOf(a), labelOf(b)));
  }
}

/**
 * Cost of earlier periods, per currency, oldest first, and the latest complete month
 * against the one before it.
 * A month is complete when it is a whole calendar month that ended before the
 * inventory was retrieved. Two months are compared only when both are complete,
 * follow each other and cover the same accounts: anything else would show a rise
 * or a fall that is only a difference in what was read.
 * `groups` lists the accounts whose months are the total of one group only, not of the
 * whole account: [{ account, group }]. Empty when every record is an account total.
 * @returns [{ currency, groups, months: [{ from, to, label, days, total, accounts, wholeMonth, complete, allAccounts }],
 *             comparison: null | { previous, latest, change, percent }, reason: null | string }]
 */
export function costHistory(graph) {
  const rows = graph?.costs?.history ?? [];
  const asOf = dayNumber(graph?.sources?.[0]?.retrievedAt);
  const per = new Map();
  for (const h of rows) {
    if (!per.has(h.currency)) per.set(h.currency, { months: new Map(), accounts: new Set(), groups: new Map() });
    const c = per.get(h.currency);
    if (h.scope === 'group' && h.group) c.groups.set(`${lower(h.account)}\u0000${lower(h.group)}`, { account: h.account, group: h.group });
    const key = `${h.from}|${h.to}`;
    if (!c.months.has(key)) c.months.set(key, { from: h.from, to: h.to, total: 0, accounts: new Set() });
    const m = c.months.get(key);
    m.total += h.total;
    m.accounts.add(lower(h.account));
    c.accounts.add(lower(h.account));
  }
  return [...per].sort((a, b) => byText(a[0], b[0])).map(([currency, c]) => {
    const months = [...c.months.values()].sort((a, b) => byText(a.from, b.from) || byText(a.to, b.to)).map((m) => {
      const p = describePeriod(m);
      const ended = asOf === null || (dayNumber(m.to) !== null && dayNumber(m.to) < asOf);
      return {
        from: m.from, to: m.to, label: p.wholeMonth ? m.from.slice(0, 7) : p.text, days: p.days, total: roundMoney(m.total),
        accounts: m.accounts.size, wholeMonth: p.wholeMonth, complete: p.wholeMonth && ended, allAccounts: m.accounts.size === c.accounts.size,
      };
    });
    const usable = months.filter((m) => m.complete && m.allAccounts);
    let comparison = null; let reason = null;
    if (usable.length < 2) reason = 'fewer than two complete months were read for every account';
    else {
      const [previous, latest] = usable.slice(-2);
      if (dayNumber(latest.from) !== dayNumber(previous.to) + 1) reason = `the two latest complete months, ${previous.label} and ${latest.label}, do not follow each other`;
      else {
        const change = roundMoney(latest.total - previous.total);
        comparison = { previous, latest, change, percent: previous.total > 0 ? Math.round((change / previous.total) * 1000) / 10 : null };
      }
    }
    return { currency, groups: [...c.groups.values()].sort((a, b) => byText(lower(a.group), lower(b.group)) || byText(lower(a.account), lower(b.account))), months, comparison, reason };
  });
}

/**
 * The sentence for "there is no amount to show". For a selection that is not the same
 * as "nothing was billed": the totals read for more than the selection are left out,
 * so the sentence says that no row names the selected resources, never that the cost was none.
 * @param cost   result of analyzeCosts()
 * @param period true to name the period
 */
export function noCostText(cost, { period = false } = {}) {
  const when = period ? ` for ${cost.period.text}` : '';
  return cost.narrowed
    ? `No cost row names the selected resources${when}. That does not mean they cost nothing: a total read for more than the selection is not attributed to it.`
    : `The billing data reported no cost${when}.`;
}

/** node id -> [{ currency, amount, services }] for every resource that has cost, largest first. */
export function nodeCosts(graph) {
  const per = new Map();
  for (const x of graph?.costs?.items ?? []) {
    if (x.node == null) continue;
    if (!per.has(x.node)) per.set(x.node, new Map());
    const m = per.get(x.node);
    if (!m.has(x.currency)) m.set(x.currency, { currency: x.currency, amount: 0, services: new Map() });
    const row = m.get(x.currency);
    row.amount += x.amount;
    const service = x.service ?? '';
    row.services.set(service, (row.services.get(service) ?? 0) + x.amount);
  }
  const out = new Map();
  for (const [id, m] of per) {
    out.set(id, [...m.values()].map((r) => ({
      currency: r.currency, amount: roundMoney(r.amount),
      services: [...r.services].sort((a, b) => b[1] - a[1] || byText(a[0], b[0])).map(([s]) => s).filter(Boolean),
    })).sort((a, b) => b.amount - a.amount || byText(a.currency, b.currency)));
  }
  return out;
}

/** "USD 12.30", or "USD 12.30 + EUR 4.00" when a resource is billed in two currencies. Empty when it has no cost. */
export const nodeCostText = (rows) => (rows ?? []).map((r) => formatMoney(r.amount, r.currency)).join(' + ');

/**
 * @param graph
 * @param {{ top?: number, tag?: string }} opts
 *   top  how many resources to list per currency (default 15)
 *   tag  a tag name: adds the `byTag` breakdown by that tag's values
 * @returns see the description at the end of this file
 */
export function analyzeCosts(graph, { top = 15, tag } = {}) {
  const state = costState(graph);
  const costs = graph?.costs;
  const period = describePeriod(costs?.period);
  if (!state.available) return { state, available: false, period, kind: costs?.kind ?? null, kindText: costKindText(costs?.kind) };

  const items = costs.items ?? [];
  const byId = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const names = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [lower(String(c.nativeId ?? c.id).split('/').pop()), c.name]));
  const accountName = (id) => (id ? names.get(lower(id)) ?? id : null);
  const nodeOf = (x) => (x.node != null ? byId.get(x.node) ?? null : null);

  // ---- Accounts and totals --------------------------------------------------------
  const itemized = new Ledger();
  for (const x of items) itemized.add(lower(x.account), x.currency, x.amount, { account: x.account ?? null }, x.node);
  const accountRows = new Map();
  const accountKey = (account, currency) => `${lower(account)}\u0000${currency}`;
  for (const a of costs.accounts ?? []) {
    const key = accountKey(a.account, a.currency);
    const row = accountRows.get(key) ?? { account: a.account, name: accountName(a.account), currency: a.currency, reported: 0, itemized: 0, resources: 0, groups: [], whole: false };
    row.reported += a.total;
    // A total for one group of the account is that group's total, not the account's.
    if (a.scope === 'group' && a.group) { if (!row.groups.some((g) => lower(g) === lower(a.group))) row.groups.push(a.group); } else row.whole = true;
    accountRows.set(key, row);
  }
  for (const r of itemized.list()) {
    const key = accountKey(r.account, r.currency);
    const row = accountRows.get(key) ?? { account: r.account, name: accountName(r.account), currency: r.currency, reported: null, itemized: 0, resources: 0, groups: [], whole: true };
    row.itemized = r.amount; row.resources = r.resources;
    accountRows.set(key, row);
  }
  const byAccount = [...accountRows.values()].map((r) => {
    const reported = r.reported === null ? null : roundMoney(r.reported);
    return {
      account: r.account, name: r.name, currency: r.currency,
      // Set when the provider's total covers only these groups of the account.
      groups: r.whole ? null : [...r.groups].sort(byText),
      // The provider's own total when it gave one; otherwise the sum of the amounts per resource.
      amount: reported ?? r.itemized, reported, itemized: r.itemized,
      notItemized: reported === null ? null : roundMoney(reported - r.itemized),
      resources: r.resources,
    };
  }).sort((a, b) => byText(a.currency, b.currency) || b.amount - a.amount || byText(lower(a.name), lower(b.name)));

  const totalRows = new Map();
  const totalOf = (currency) => {
    if (!totalRows.has(currency)) totalRows.set(currency, { currency, amount: 0, itemized: 0, matched: 0, unmatched: 0, notItemized: 0, accounts: 0, nodes: new Set() });
    return totalRows.get(currency);
  };
  for (const a of byAccount) { const t = totalOf(a.currency); t.amount += a.amount; t.accounts++; t.notItemized += a.notItemized ?? 0; }
  for (const x of items) {
    const t = totalOf(x.currency);
    t.itemized += x.amount;
    if (x.node != null) { t.matched += x.amount; t.nodes.add(x.node); } else t.unmatched += x.amount;
  }
  const totals = [...totalRows.values()].map(({ nodes, ...t }) => ({
    currency: t.currency, amount: roundMoney(t.amount), itemized: roundMoney(t.itemized), matched: roundMoney(t.matched),
    unmatched: roundMoney(t.unmatched), notItemized: roundMoney(t.notItemized), accounts: t.accounts, resources: nodes.size,
  })).sort((a, b) => byText(a.currency, b.currency));
  const totalByCurrency = new Map(totals.map((t) => [t.currency, t.amount]));
  const share = (amount, currency) => {
    const whole = totalByCurrency.get(currency);
    return whole > 0 ? Math.round((amount / whole) * 1000) / 10 : null;
  };

  // ---- Breakdowns -----------------------------------------------------------------
  const breakdown = (keyOf, rowOf, missing) => {
    const ledger = new Ledger();
    for (const x of items) {
      const n = nodeOf(x);
      if (n) ledger.add(lower(keyOf(n, x)), x.currency, x.amount, rowOf(n, x), x.node);
      else ledger.add('\u0001unmatched', x.currency, x.amount, { ...missing, unmatched: true }, null);
    }
    return ledger.list((r) => (r.unmatched ? '￿' : lower(Object.values(r)[0])));
  };
  const groups = new Ledger();
  for (const x of items) {
    const n = nodeOf(x);
    const group = n ? n.scope?.group ?? null : x.group ?? null;
    const account = n ? n.scope?.account ?? x.account ?? null : x.account ?? null;
    const row = groups.add(`${lower(account)}/${lower(group)}`, x.currency, x.amount, { group, account, accountName: accountName(account), unmatchedAmount: 0 }, x.node);
    if (!n) row.unmatchedAmount += x.amount;
    else row.group = group; // billing data often lower-cases names: prefer the inventory's spelling
  }
  const byGroup = groups.list((r) => lower(r.group)).map((r) => ({ ...r, unmatchedAmount: roundMoney(r.unmatchedAmount) }));
  const byCategory = breakdown((n) => n.category, (n) => ({ category: n.category }), { category: null });
  const byRegion = breakdown((n) => n.scope?.region ?? '', (n) => ({ region: n.scope?.region ?? null }), { region: null });
  const byType = breakdown((n) => n.type, (n) => ({ label: n.typeLabel, type: n.type, category: n.category }), { label: null, type: null, category: null });
  const services = new Ledger();
  for (const x of items) services.add(lower(x.service), x.currency, x.amount, { service: x.service ?? null }, x.node ?? `\u0001${lower(x.target)}`);
  const byService = services.list((r) => lower(r.service));

  let byTag = null;
  if (tag) {
    const want = lower(tag);
    const valueOf = (n) => {
      for (const [k, v] of Object.entries(n.details?.tags ?? {})) if (lower(k) === want) return String(v ?? '');
      return null;
    };
    const ledger = new Ledger();
    for (const x of items) {
      const n = nodeOf(x);
      if (!n) { ledger.add('\u0001unmatched', x.currency, x.amount, { value: null, unmatched: true }, null); continue; }
      const value = valueOf(n);
      if (value === null) ledger.add('\u0001untagged', x.currency, x.amount, { value: null, untagged: true }, x.node);
      else ledger.add(`v:${lower(value)}`, x.currency, x.amount, { value }, x.node);
    }
    byTag = { name: tag, rows: ledger.list((r) => (r.unmatched ? '￿' : r.untagged ? '￾' : lower(r.value))) };
  }

  // ---- Resources ------------------------------------------------------------------
  const perNode = nodeCosts(graph);
  const resourceRow = (n, c) => ({
    node: n.id, name: n.name, typeLabel: n.typeLabel, category: n.category, group: n.scope?.group ?? null,
    account: n.scope?.account ?? null, accountName: accountName(n.scope?.account), region: n.scope?.region ?? null,
    currency: c.currency, amount: c.amount, share: share(c.amount, c.currency), services: c.services,
  });
  const resources = [];
  for (const [id, list] of perNode) {
    const n = byId.get(id);
    if (n) for (const c of list) resources.push(resourceRow(n, c));
  }
  resources.sort((a, b) => byText(a.currency, b.currency) || b.amount - a.amount || byText(lower(a.name), lower(b.name)) || byText(a.node, b.node));
  const taken = new Map();
  const topResources = resources.filter((r) => {
    const n = (taken.get(r.currency) ?? 0) + 1;
    taken.set(r.currency, n);
    return !(top > 0) || n <= top;
  });

  // ---- Billed, but not a resource in this graph -----------------------------------
  const missing = new Map();
  for (const x of items) {
    if (x.node != null) continue;
    const key = `${lower(x.target)}\u0000${x.currency}`;
    if (!missing.has(key)) missing.set(key, { target: x.target, name: String(x.target).split('/').filter(Boolean).pop() ?? x.target, group: x.group ?? null, account: x.account ?? null, accountName: accountName(x.account), currency: x.currency, amount: 0, services: new Set() });
    const row = missing.get(key);
    row.amount += x.amount;
    if (x.service) row.services.add(x.service);
  }
  const unmatchedRows = [...missing.values()].map((r) => ({ ...r, amount: roundMoney(r.amount), services: [...r.services].sort(byText) }))
    .sort((a, b) => byText(a.currency, b.currency) || b.amount - a.amount || byText(lower(a.target), lower(b.target)));
  const sumPerCurrency = (rows, extra = () => ({})) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.currency)) m.set(r.currency, { currency: r.currency, amount: 0, count: 0 });
      const t = m.get(r.currency); t.amount += r.amount; t.count++;
    }
    return [...m.values()].map((t) => ({ ...t, amount: roundMoney(t.amount), ...extra(t) })).sort((a, b) => byText(a.currency, b.currency));
  };

  // ---- Cost attached to findings --------------------------------------------------
  const withFindings = (kind) => {
    const titles = new Map();
    for (const f of graph.findings ?? []) {
      if (f.kind !== kind || f.node == null || !byId.has(f.node)) continue;
      if (!titles.has(f.node)) titles.set(f.node, []);
      titles.get(f.node).push(f.title);
    }
    const rows = resources.filter((r) => titles.has(r.node)).map((r) => ({ ...r, findings: titles.get(r.node) }));
    return {
      rows,
      totals: sumPerCurrency(rows).map((t) => ({ currency: t.currency, amount: t.amount, resources: t.count, share: share(t.amount, t.currency) })),
      // Resources with such a finding and no amount of their own: billed under another resource, or not billed.
      withoutCost: [...titles.keys()].filter((id) => !perNode.has(id)).length,
      resources: titles.size,
    };
  };

  // ---- Cost recommendations a provider service reported ----------------------------
  const SEVERITY = ['high', 'medium', 'low', 'info'];
  const recommendations = (graph.findings ?? []).filter((f) => f.kind === 'recommendation' && lower(f.category) === 'cost').map((f) => {
    const n = f.node != null ? byId.get(f.node) ?? null : null;
    return {
      id: f.id, title: f.title, detail: f.detail ?? null, severity: f.severity, source: f.source,
      node: n?.id ?? null, name: n?.name ?? null, typeLabel: n?.typeLabel ?? null, group: n?.scope?.group ?? null, target: f.target ?? null,
      // What the resource cost in the period. This is not the saving the recommendation would bring.
      cost: n ? (perNode.get(n.id) ?? []).map((c) => ({ currency: c.currency, amount: c.amount })) : [],
    };
  }).sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || byText(lower(a.name), lower(b.name)) || byText(a.id, b.id));

  return {
    state, available: true, kind: costs.kind, kindText: costKindText(costs.kind), period, narrowed: Boolean(costs.narrowed),
    history: costHistory(graph), hasHistory: Array.isArray(costs.history), recommendations,
    currencies: totals.map((t) => t.currency),
    totals, byAccount, byGroup, byCategory, byService, byRegion, byType, byTag,
    resources: { withCost: perNode.size, rows: resources.length },
    topResources,
    unmatched: { rows: unmatchedRows, totals: sumPerCurrency(unmatchedRows).map((t) => ({ currency: t.currency, amount: t.amount, resources: t.count, share: share(t.amount, t.currency) })) },
    unused: withFindings('unused'),
    exposure: withFindings('exposure'),
  };
}

/**
 * Can the cost of two periods be set side by side?
 * Yes when both are recorded and either have the same number of days or are both
 * whole calendar months (a month is the usual billing unit, 28 to 31 days long).
 */
export function periodsComparable(a, b) {
  if (a.days === null || b.days === null) return { comparable: false, reason: 'at least one of the two inventories does not record its cost period' };
  if (a.days === b.days || (a.wholeMonth && b.wholeMonth)) return { comparable: true, reason: null };
  return { comparable: false, reason: `the earlier inventory covers ${a.text} (${a.days} days) and the later one ${b.text} (${b.days} days)` };
}

/**
 * Cost change between two graphs. Never compares what was not read on both sides,
 * periods of different length, or amounts in different currencies.
 * @param before, after   graphs
 * @param {{ scopeDiffers?: boolean }} opts  true when the two inventories cover different scopes: totals are then left out
 * @returns null when neither graph has cost; otherwise
 *   { compared, notes: string[] (what was not compared, and why), remarks: string[] (how to read what was compared),
 *     period: { before, after }, totals: null | [{ currency, before, after, change }],
 *     changes: [{ node, name, typeLabel, group, account, currency, before, after, change }],   resources in both graphs whose cost differs
 *     added:   [{ node, name, typeLabel, group, currency, amount }],   cost of resources only in the later graph
 *     removed: [{ node, name, typeLabel, group, currency, amount }] }  cost of resources only in the earlier graph
 */
export function compareCosts(before, after, { scopeDiffers = false } = {}) {
  const sb = costState(before); const sa = costState(after);
  if (!sb.available && !sa.available) return null;
  const pb = describePeriod(before.costs?.period); const pa = describePeriod(after.costs?.period);
  const none = (note) => ({ compared: false, notes: [note], remarks: [], period: { before: pb, after: pa }, totals: null, changes: [], added: [], removed: [] });
  if (sb.available !== sa.available) {
    const which = sb.available ? 'earlier' : 'later';
    return none(`Only the ${which} inventory includes cost, so cost is not compared. It was not read in the other inventory; that does not mean nothing was spent.`);
  }
  // Actual and amortized cost count up-front purchases differently: they are never set side by side.
  if ((before.costs?.kind ?? 'actual') !== (after.costs?.kind ?? 'actual')) {
    return none(`Cost is not compared: the earlier inventory holds ${costKindText(before.costs?.kind).toLowerCase()} and the later one ${costKindText(after.costs?.kind).toLowerCase()}. The two kinds count up-front purchases differently.`);
  }
  const fit = periodsComparable(pb, pa);
  if (!fit.comparable) return none(`Cost is not compared: ${fit.reason}. Amounts for periods of different length cannot be set side by side.`);

  // `notes` say what was left out of the comparison; `remarks` say how to read what was compared.
  const notes = [];
  const remarks = [];
  if (pb.from === pa.from && pb.to === pa.to) remarks.push(`Both inventories carry cost for the same period (${pa.text}). Any difference is a correction in the billing data, not a change in spend.`);
  else if (pb.days !== pa.days) remarks.push(`Cost is compared month to month: ${pb.text} (${pb.days} days) and ${pa.text} (${pa.days} days). A month with more days costs more for the same resources.`);
  if (sb.partial || sa.partial) remarks.push('Cost was only partly read in at least one of the two inventories, so some changes may only reflect what was read.');

  const resolved = (g) => new Map((g.nodes ?? []).filter((n) => n.status === 'resolved').map((n) => [n.id, n]));
  const nb = resolved(before); const na = resolved(after);
  const cb = nodeCosts(before); const ca = nodeCosts(after);
  const info = (n) => ({ node: n.id, name: n.name, typeLabel: n.typeLabel, group: n.scope?.group ?? null, account: n.scope?.account ?? null });
  const changes = []; const added = []; const removed = [];
  let mismatched = 0;
  for (const [id, n] of na) {
    const a = new Map((ca.get(id) ?? []).map((r) => [r.currency, r.amount]));
    if (!nb.has(id)) { for (const [currency, amount] of a) added.push({ ...info(n), currency, amount }); continue; }
    const b = new Map((cb.get(id) ?? []).map((r) => [r.currency, r.amount]));
    // Billed in one currency before and another after: the two amounts cannot be compared.
    if (a.size && b.size && ![...a.keys()].some((c) => b.has(c))) { mismatched++; continue; }
    for (const currency of new Set([...b.keys(), ...a.keys()])) {
      const x = b.get(currency) ?? 0; const y = a.get(currency) ?? 0;
      const change = roundMoney(y - x);
      if (change !== 0) changes.push({ ...info(n), currency, before: x, after: y, change });
    }
  }
  for (const [id, n] of nb) if (!na.has(id)) for (const r of cb.get(id) ?? []) removed.push({ ...info(n), currency: r.currency, amount: r.amount });
  const order = (amountOf) => (x, y) => byText(x.currency, y.currency) || Math.abs(amountOf(y)) - Math.abs(amountOf(x)) || byText(lower(x.name), lower(y.name)) || byText(x.node, y.node);
  changes.sort(order((r) => r.change)); added.sort(order((r) => r.amount)); removed.sort(order((r) => r.amount));
  if (mismatched) notes.push(`${mismatched} resource${mismatched === 1 ? ' is' : 's are'} billed in a different currency in the two inventories. Their amounts are not compared.`);

  let totals = null;
  const narrowed = Boolean(before.costs?.narrowed || after.costs?.narrowed);
  if (scopeDiffers || narrowed) {
    notes.push('Cost totals are not compared because the two inventories do not cover the same scope. The changes per resource are for resources that are in both.');
  } else {
    const tb = new Map(analyzeCosts(before).totals.map((t) => [t.currency, t.amount]));
    const ta = new Map(analyzeCosts(after).totals.map((t) => [t.currency, t.amount]));
    totals = [...ta.keys()].filter((c) => tb.has(c)).sort(byText).map((currency) => ({ currency, before: tb.get(currency), after: ta.get(currency), change: roundMoney(ta.get(currency) - tb.get(currency)) }));
    const single = [...new Set([...tb.keys(), ...ta.keys()])].filter((c) => !(tb.has(c) && ta.has(c))).sort(byText);
    if (single.length) notes.push(`Cost in ${single.join(', ')} appears in only one of the two inventories, so its total is not compared. Amounts in different currencies are never added or compared.`);
  }
  return { compared: true, kind: after.costs?.kind ?? 'actual', notes, remarks, period: { before: pb, after: pa }, totals, changes, added, removed };
}

// Result of analyzeCosts(graph) when cost is available (otherwise { state, available: false, period, kind }):
//   state         { status, available, partial, message, text }     from discovery.sections.cost
//   kind          'actual' | 'amortized'; kindText: 'Actual cost' | 'Amortized cost'
//   history       see costHistory(); [] when no earlier periods were read. hasHistory: the inventory carries a history section
//   recommendations  [{ id, title, detail, severity, source, node, name, typeLabel, group, target, cost: [{ currency, amount }] }]
//                 findings of kind 'recommendation' in category Cost, as a provider service reported them
//   period        { name, from, to, days, wholeMonth, text }
//   narrowed      true when the graph is a selection: amounts are those of the selected resources only
//   currencies    ['EUR', 'USD']
// Every list below has one row per currency and is ordered by currency, then largest amount first.
//   totals        [{ currency, amount, itemized, matched, unmatched, notItemized, accounts, resources }]
//                 amount: sum over accounts of the provider's total (or of the amounts per resource when it gave none);
//                 itemized: sum of the amounts per resource; matched / unmatched: the part that belongs / does not belong to a resource in the graph;
//                 notItemized: the provider's totals minus the itemized amounts
//   byAccount     [{ account, name, currency, groups, amount, reported, itemized, notItemized, resources }]   reported: null when the provider gave no total;
//                 groups: null, or the groups the reported total is for when it is not the whole account's
//   byGroup       [{ group, account, accountName, currency, amount, unmatchedAmount, items, resources }]
//   byCategory    [{ category, currency, amount, items, resources, unmatched? }]   unmatched: true on the row for cost that matches no resource
//   byService     [{ service, currency, amount, items, resources }]
//   byRegion      [{ region, currency, amount, items, resources, unmatched? }]
//   byType        [{ label, type, category, currency, amount, items, resources, unmatched? }]
//   byTag         null | { name, rows: [{ value, currency, amount, items, resources, untagged?, unmatched? }] }
//   resources     { withCost, rows }
//   topResources  [{ node, name, typeLabel, category, group, account, accountName, region, currency, amount, share, services }]   `top` per currency
//   unmatched     { rows: [{ target, name, group, account, accountName, currency, amount, services }], totals: [{ currency, amount, resources, share }] }
//   unused        { rows: topResources-like rows + findings: [title], totals: [{ currency, amount, resources, share }], withoutCost, resources }
//                 cost of resources with an 'unused' finding: a potential saving of at most that amount for the period
//   exposure      the same for resources with an 'exposure' finding: context only
