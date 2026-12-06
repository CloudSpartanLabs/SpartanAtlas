// The cost report: what the provider billed for one period, by subscription,
// resource group, service, category and resource, and how much of it sits on
// resources that look unused.
//
// Wording rules:
//   * Amounts are what the billing data reported. They are not a forecast.
//   * Cost on resources that look unused is a potential saving of at most that
//     amount. It is never presented as a saving that will happen.
//   * When cost was not requested, was denied or is not available, the report says
//     so and shows no amounts at all: a missing amount must never read as "free".
//   * Amounts in different currencies are never added together.

import { analyzeCosts, formatAmount, formatMoney, costKindNote, noCostText, NO_CURRENCY } from '../analysis/cost.mjs';
import { resourceCounts } from '../graph/child-records.mjs';
import { severityBadge } from './shell.mjs';
import { profileOf, sectionOf, sectionKey } from '../providers/registry.mjs';
import { reportShell, section, table, esc, plural, coverageRows, scopeText } from './shell.mjs';

const CATEGORY_LABEL = { compute: 'Compute', network: 'Networking', security: 'Security', storage: 'Storage', identity: 'Identity', data: 'Data', integration: 'Integration', management: 'Management', other: 'Other' };
const NOT_IN_INVENTORY = 'Not a resource in this inventory';
const currencyLabel = (c) => (c === NO_CURRENCY ? 'Currency not stated' : c);
const money = (amount, currency) => esc(formatMoney(amount, currency));
const percent = (share) => (share === null || share === undefined ? '—' : `${share}%`);

const EXTRA_CSS = `  .stat-value { overflow-wrap: anywhere; font-size: 1.5rem; }
  .bars.money li { grid-template-columns: minmax(0, 5fr) minmax(0, 4fr) minmax(0, 3fr); }
  @media print { .stat-value { font-size: 17pt; } .page-head { break-inside: avoid; } }
  .amount { font-variant-numeric: tabular-nums; font-weight: 600; }
  .cur { margin: 1rem 0 0.4rem; font-size: 0.8rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
  .cur:first-child { margin-top: 0; }
`;

/** Horizontal bars for amounts in one currency: [[label, amount]]. Negative amounts (credits) get no bar. */
function moneyBars(rows, currency, label) {
  const max = Math.max(0, ...rows.map(([, a]) => a));
  return `<ul class="bars money" aria-label="${esc(label)}">${rows.map(([name, a]) => `<li><span class="bar-label">${esc(name)}</span><span class="bar-track" aria-hidden="true"><span class="bar" style="width:${a > 0 && max > 0 ? Math.max(2, Math.round((a / max) * 100)) : 0}%"></span></span><span class="bar-value">${esc(formatAmount(a))}</span></li>`).join('')}</ul><p class="note">${esc(`Amounts in ${currencyLabel(currency)}.`)}</p>`;
}

/** Render rows once per currency, each under its own heading when there are several. Never mixes currencies. */
function perCurrency(rows, render, empty) {
  const order = [...new Set(rows.map((r) => r.currency))];
  if (!order.length) return `<p class="muted">${esc(empty)}</p>`;
  return order.map((c) => `${order.length > 1 ? `<p class="cur">${esc(currencyLabel(c))}</p>` : ''}${render(rows.filter((r) => r.currency === c), c)}`).join('\n');
}

function unavailableBody(state, sections, profile) {
  const t = profile.terms;
  const option = sectionOf(profile, sectionKey(profile, 'cost'))?.option;
  const role = profile.permissions.costReaderRole;
  const hint = state.status === 'not-requested'
    ? `${option ? `Run discovery again with <code>${esc(option)}</code> to include it.` : 'Cost was not part of this discovery run.'} Cost is read from the billing data of each ${esc(t.account)}, and the account needs a role that may read cost there${role ? `, such as ${esc(role)}` : ''}.`
    : state.status === 'denied'
      ? `The account that ran discovery is not allowed to read cost for this scope. ${role ? `A role such as ${esc(role)}` : 'A role that may read cost'} on each ${esc(t.account)} is needed.`
      : state.status === 'unavailable'
        ? esc(profile.cost.unavailableHint)
        : 'Run discovery again. If it keeps failing, the message above says what the billing interface answered.';
  return [
    section('none', 'Cost', 'No cost data in this inventory', `<p class="callout warn"><strong>${esc(state.text)}</strong></p>
<div class="panel"><p>This report shows no amounts, because none were read. That does not mean the resources in scope cost nothing.</p><p>${hint}</p></div>`),
    section('coverage', 'Method', 'What was read', `<div class="panel">${table(coverageRows(sections, { cost: true, profile }), { head: ['Part', 'Result', 'Detail'], cols: ['40%', '24%', '36%'] })}</div>`),
  ].join('\n');
}

/**
 * Cost report.
 * @param o.tag   optional tag name for the "by tag" breakdown
 * @param o.top   how many resources to list per currency (default 15)
 */
export function costReport({ graph, inventory, title, generator, iconDataUri, backLink, tag, top = 15, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const cost = analyzeCosts(graph, { top, tag });
  const sections = graph.discovery?.sections ?? {};
  const resolved = graph.nodes.filter((n) => n.status === 'resolved');
  const shell = (extra) => reportShell({
    title: title ?? `Cost report: ${scopeText(inventory, profile)}`,
    eyebrow: 'Cost report',
    generator, iconDataUri, backLink, extraCss: EXTRA_CSS,
    note: 'Amounts, names and settings in this report describe the infrastructure in scope and what it costs. Share it only with people who need it. Values that look like secrets are replaced and not shown.',
    ...extra,
  });
  const baseMeta = [['Scope', scopeText(inventory, profile)], ['Retrieved', inventory?.retrievedAt ?? 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas']];

  if (!cost.available) {
    return shell({
      subtitle: 'Cost was not read for this inventory, so there are no amounts to report.',
      meta: [...baseMeta, ['Cost data', 'Not included']],
      stats: [['Resources', resourceCounts(graph).resources], ['Cost data', 'Not read', true]],
      body: unavailableBody(cost.state, sections, profile),
    });
  }

  const single = cost.currencies.length === 1 ? cost.currencies[0] : null;
  const kindText = cost.kindText;          // "Actual cost" or "Amortized cost": on every heading that carries amounts
  const kindLower = kindText.toLowerCase();
  const signed = (n) => `${n > 0 ? '+' : ''}${formatAmount(n)}`;
  const p = cost.period;
  const periodLine = `${p.text}${p.days ? ` (${plural(p.days, 'day')})` : ''}`;
  const groupCell = (r) => (r.group ? esc(r.group) : '<span class="muted">not recorded</span>');
  const nothing = cost.totals.length === 0;

  const totalsTable = table(cost.totals.map((t) => [
    esc(currencyLabel(t.currency)), `<span class="amount">${esc(formatAmount(t.amount))}</span>`, esc(formatAmount(t.matched)),
    esc(formatAmount(t.unmatched)), esc(formatAmount(t.notItemized)), String(t.resources),
  ]), { head: ['Currency', 'Total', 'On resources in this inventory', 'Not matched to a resource here', 'Not attributed to a resource', 'Resources with cost'], cols: ['14%', '18%', '19%', '19%', '17%', '13%'], empty: cost.narrowed ? noCostText(cost) : 'The provider reported no cost for the period.' });

  const overview = `${cost.narrowed ? `<p class="callout"><strong>Part of the inventory.</strong> The amounts below are those of the selected resources only. A ${esc(t.account)} total is shown only where every resource of that ${esc(t.account)} is selected.</p>` : ''}${cost.state.partial ? `<p class="callout warn"><strong>Cost was only partly read.</strong> ${esc(cost.state.message ?? 'Discovery reported a problem while reading cost.')} The amounts below are what was read and may be incomplete.</p>` : ''}${cost.currencies.length > 1 ? `<p class="callout"><strong>${cost.currencies.length} currencies.</strong> Amounts in different currencies are never added together. Every total and every ranking below is per currency.</p>` : ''}
<div class="panel"><h3>${esc(kindText)} for ${esc(periodLine)}</h3>${totalsTable}</div>
<p class="note">${esc(costKindNote(cost.kind))} The amounts are as they stood when the inventory was retrieved. They are not a forecast, and not an invoice: charges for the last days of a period can still change. “Not matched to a resource here” is cost of resources that are not in this inventory. “Not attributed to a resource” is the difference between a reported total and the amounts listed per resource: purchases and charges that carry no resource, and, when discovery was narrowed, the cost of resources that were not read.</p>`;

  const accountRows = (rows) => table(rows.map((a) => [
    a.groups ? `${esc(a.groups.length === 1 ? t.Group : t.Groups)} ${esc(a.groups.join(', '))}<br><span class="muted">in ${esc(a.name ?? a.account ?? 'not recorded')}</span>` : esc(a.name ?? a.account ?? 'not recorded'), `<span class="amount">${esc(formatAmount(a.amount))}</span>`,
    a.reported === null ? '<span class="muted">sum of the resources below</span>' : a.groups ? `reported by the provider for the ${esc(t.group)}, not the whole ${esc(t.account)}` : `reported by the provider for the ${esc(t.account)}`,
    esc(formatAmount(a.itemized)), a.notItemized === null ? '—' : esc(formatAmount(a.notItemized)), String(a.resources),
  ]), { head: [t.Account, 'Total', 'Basis', 'Listed per resource', 'Not attributed to a resource', 'Resources'], cols: ['24%', '14%', '20%', '14%', '14%', '14%'] });

  const groupRows = (rows, c) => table(rows.map((g) => [
    groupCell(g), esc(g.accountName ?? g.account ?? '—'), `<span class="amount">${esc(formatAmount(g.amount))}</span>`,
    g.unmatchedAmount ? esc(formatAmount(g.unmatchedAmount)) : '—', String(g.resources),
  ]), { head: [t.Group, t.Account, `Amount (${currencyLabel(c)})`, 'Of which not in this inventory', 'Resources with cost'], cols: ['28%', '27%', '17%', '15%', '13%'] });

  const barPanel = (heading, rows, labelOf, limit = 10) => `<div class="panel"><h3>${esc(heading)}</h3>${perCurrency(rows, (list, c) => {
    const head = list.slice(0, limit).map((r) => [labelOf(r), r.amount]);
    const rest = list.slice(limit);
    if (rest.length) head.push([`${rest.length} more`, rest.reduce((sum, r) => sum + r.amount, 0)]);
    return moneyBars(head, c, heading);
  }, 'No amounts were reported per resource.')}</div>`;

  const serviceTable = perCurrency(cost.byService, (rows, c) => table(rows.map((s) => [
    s.service ? esc(s.service) : '<span class="muted">service not stated</span>', `<span class="amount">${esc(formatAmount(s.amount))}</span>`, String(s.resources),
  ]), { head: ['Service', `Amount (${currencyLabel(c)})`, 'Billed resources'], cols: ['56%', '24%', '20%'] }), 'No amounts were reported per resource.');

  const resourceCell = (r) => `${esc(r.name)}<span class="muted small"> · ${esc(r.typeLabel)}</span>`;
  const topTable = perCurrency(cost.topResources, (rows, c) => table(rows.map((r) => [
    resourceCell(r), groupCell(r), esc(r.accountName ?? r.account ?? '—'), esc(r.services.join(', ') || '—'),
    `<span class="amount">${esc(formatAmount(r.amount))}</span>`, percent(r.share),
  ]), { head: ['Resource', t.Group, t.Account, 'Services', `Amount (${currencyLabel(c)})`, 'Share of total'], cols: ['24%', '17%', '19%', '18%', '13%', '9%'] }), 'No amount is attributed to a resource in this inventory.');

  const tagSection = cost.byTag
    ? `<div class="panel long">${perCurrency(cost.byTag.rows, (rows, c) => table(rows.map((t) => [
      t.unmatched ? `<span class="muted">${esc(NOT_IN_INVENTORY)}</span>` : t.untagged ? `<span class="muted">untagged: no “${esc(cost.byTag.name)}” tag</span>` : (t.value === '' ? '<span class="muted">empty value</span>' : esc(t.value)),
      `<span class="amount">${esc(formatAmount(t.amount))}</span>`, t.unmatched ? '—' : String(t.resources),
    ]), { head: [`Value of tag “${cost.byTag.name}”`, `Amount (${currencyLabel(c)})`, 'Resources with cost'], cols: ['56%', '24%', '20%'] }), 'No amounts were reported per resource.')}</div>
<p class="note">Tag names are compared without case. “Untagged” is cost of resources in this inventory that do not carry the tag. Cost of resources that are not in this inventory cannot be given a tag value.</p>`
    : '<p class="callout">No tag was chosen. Run the report with <code>--cost-tag &lt;name&gt;</code>, for example <code>--cost-tag costCenter</code>, to split the cost by the values of that tag, with untagged resources as their own row.</p>';

  const findingRows = (rows, c) => table(rows.map((r) => [
    resourceCell(r), groupCell(r), r.findings.map((t) => esc(t)).join('<br>'), `<span class="amount">${esc(formatAmount(r.amount))}</span>`,
  ]), { head: ['Resource', t.Group, 'Finding', `Amount (${currencyLabel(c)})`], cols: ['26%', '20%', '38%', '16%'] });
  const u = cost.unused;
  const savings = u.totals.filter((t) => t.amount > 0);
  const unusedSection = `${savings.length
    ? `<p class="callout warn"><strong>Potential saving: up to ${savings.map((t) => money(t.amount, t.currency)).join(' and ')} for a period like this one.</strong> That is what ${plural(u.rows.length, 'resource')} that ${u.rows.length === 1 ? 'looks' : 'look'} unused cost in ${esc(p.text)}. It is a ceiling, not a confirmed saving: a resource can be in use in ways an inventory does not show, removing it may not remove the whole charge, and discounts or commitments can change what is actually saved. Confirm each one before removing anything.</p>`
    : `<p class="callout">${u.resources ? `${plural(u.resources, 'resource')} in this inventory ${u.resources === 1 ? 'looks' : 'look'} unused, but no cost was reported against ${u.resources === 1 ? 'it' : 'them'} for the period.` : 'No resource in this inventory looks unused, so there is no potential saving to point at from this check.'}</p>`}
${u.rows.length ? `<div class="panel long">${perCurrency(u.rows, findingRows, '')}</div>` : ''}
${u.withoutCost && u.rows.length ? `<p class="note">${plural(u.withoutCost, 'more resource')} that ${u.withoutCost === 1 ? 'looks' : 'look'} unused ${u.withoutCost === 1 ? 'has' : 'have'} no amount of ${u.withoutCost === 1 ? 'its' : 'their'} own in the billing data for this period: ${u.withoutCost === 1 ? 'it is' : 'they are'} billed under another resource, or not billed at all.</p>` : ''}
<p class="note">“Looks unused” is a potential finding read from configuration, such as a disk or public IP address attached to nothing. The security and governance report lists each finding and the setting behind it.</p>`;

  const e = cost.exposure;
  const exposureSection = e.rows.length
    ? `<p class="note">For context only: what the resources with a possible-exposure finding cost in the period. This says nothing about savings, and a possible exposure is a setting to check, not a confirmed vulnerability.</p><div class="panel long">${perCurrency(e.rows, findingRows, '')}</div>`
    : '';

  const m = cost.unmatched;
  const unmatchedSection = m.rows.length
    ? `<p class="callout">${m.totals.map((t) => `${money(t.amount, t.currency)} (${plural(t.resources, 'billed resource')}${t.share !== null ? `, ${t.share}% of the total` : ''})`).join(' and ')} could not be matched to a resource in this inventory. The usual reasons: the resource was deleted before the inventory was retrieved, it is outside the scope that was read, or the account that ran discovery cannot read it.</p>
<div class="panel long">${perCurrency(m.rows.slice(0, 60), (rows, c) => table(rows.map((r) => [
      `${esc(r.name)}<div class="muted small"><code>${esc(r.target)}</code></div>`, groupCell(r), esc(r.accountName ?? r.account ?? '—'), esc(r.services.join(', ') || '—'), `<span class="amount">${esc(formatAmount(r.amount))}</span>`,
    ]), { head: ['Billed resource', t.Group, t.Account, 'Services', `Amount (${currencyLabel(c)})`], cols: ['36%', '16%', '18%', '16%', '14%'] }), '')}</div>
${m.rows.length > 60 ? `<p class="note">Showing the first 60 of ${m.rows.length}. The Excel and CSV exports list every one.</p>` : ''}`
    : `<p class="muted">Every amount reported per resource belongs to a resource in this inventory.</p>`;

  // ---- Earlier months ---------------------------------------------------------------
  const monthNote = (m) => (!m.wholeMonth ? 'not a whole calendar month' : !m.complete ? 'not complete when the inventory was retrieved' : !m.allAccounts ? `not read for every ${t.account}` : 'complete');
  // What discovery says about the earlier months (sections.costHistory): a failure status with months present means "partly read".
  const hs = graph.discovery?.sections?.costHistory;
  const historyFailed = hs && ['denied', 'unavailable', 'error'].includes(hs.status);
  const historyWhy = hs ? `${{ denied: 'access was denied', unavailable: 'they are not available for this scope or this kind of account', error: 'the request failed' }[hs.status] ?? ''}${hs.message ? `${historyFailed ? '. ' : ''}${hs.message}` : ''}`.replace(/\.$/, '') : '';
  const historyCallout = historyFailed && cost.hasHistory
    ? `<p class="callout warn"><strong>Earlier months were only partly read:</strong> ${esc(historyWhy)}. The months below are what was read, not necessarily all there are, and a total can be missing ${esc(t.anAccount)}.</p>` : '';
  // A month read for one group is that group's total: said before any figure, as for the totals.
  const accountNames = new Map(cost.byAccount.map((a) => [String(a.account).toLowerCase(), a.name]));
  const groupScoped = cost.history.flatMap((h) => h.groups.map((g) => `${t.group} ${g.group} in ${accountNames.get(String(g.account).toLowerCase()) ?? g.account}${cost.history.length > 1 ? ` (${currencyLabel(h.currency)})` : ''}`));
  const historyScope = groupScoped.length
    ? `<p class="callout"><strong>Not whole ${esc(t.accounts)}.</strong> The months of ${esc(groupScoped.join('; '))} are the total of that ${esc(t.group)} only, not of the whole ${esc(t.account)}.</p>` : '';
  const trendSection = cost.history.length
    ? `${historyCallout}${historyScope}<p class="note">${esc(kindText)} per month, per currency, as the billing data reported it. Only complete calendar months that were read for every ${esc(t.account)} are compared with each other.</p>
<div class="grid2">${cost.history.map((h) => `<div class="panel"><h3>${esc(`${kindText} per month (${currencyLabel(h.currency)})`)}</h3>${moneyBars(h.months.map((m) => [m.label, m.total]), h.currency, `${kindText} per month`)}</div>`).join('\n')}</div>
<div class="panel long">${cost.history.map((h) => `${cost.history.length > 1 ? `<p class="cur">${esc(currencyLabel(h.currency))}</p>` : ''}${table(h.months.map((m, i) => {
      const prev = h.months[i - 1];
      const comparable = prev && m.complete && m.allAccounts && prev.complete && prev.allAccounts;
      return [esc(m.label), `<span class="amount">${esc(formatAmount(m.total))}</span>`, comparable ? esc(signed(m.total - prev.total)) : '<span class="muted">not compared</span>', String(m.accounts), esc(monthNote(m))];
    }), { head: ['Month', `${kindText} (${currencyLabel(h.currency)})`, 'Change from the month before', t.Accounts, 'Month'], cols: ['16%', '20%', '22%', '20%', '22%'] })}`).join('\n')}</div>
<div class="panel"><h3>Latest complete month against the one before</h3>${table(cost.history.map((h) => (h.comparison
      ? [esc(currencyLabel(h.currency)), esc(`${h.comparison.previous.label}: ${formatAmount(h.comparison.previous.total)}`), esc(`${h.comparison.latest.label}: ${formatAmount(h.comparison.latest.total)}`), `<span class="amount">${esc(signed(h.comparison.change))}</span>`, h.comparison.percent === null ? '—' : esc(`${h.comparison.percent > 0 ? '+' : ''}${h.comparison.percent}%`)]
      : [esc(currencyLabel(h.currency)), `<span class="muted">Not compared: ${esc(h.reason)}.</span>`, '—', '—', '—'])), { head: ['Currency', 'Previous month', 'Latest month', 'Change', 'Change in percent'], cols: ['14%', '26%', '26%', '18%', '16%'] })}</div>
<p class="note">A month with more days costs more for the same resources, and a change says nothing about why it happened. A month that is not listed, or ${esc(t.anAccount)} missing from a month, has no record in the inventory: it was not read or had nothing recorded, and it is not shown as zero. This is history, not a forecast.</p>`
    : `<p class="callout${historyFailed ? ' warn' : ''}">${historyFailed && !cost.hasHistory ? `Earlier months were not read: ${esc(historyWhy)}. No trend is shown. That does not mean the cost was flat or zero.` : cost.hasHistory && cost.narrowed ? `Earlier months are totals per ${esc(t.account)}, so they are not shown for a selection that covers only part of ${esc(t.anAccount)}.` : cost.hasHistory ? 'The inventory holds no usable amounts for earlier months.' : 'Earlier months were not read for this inventory, so no trend is shown. That does not mean the cost was flat.'}</p>`;

  // ---- By location and by resource type, in full -------------------------------------
  const placeTables = `<div class="grid2">
<div class="panel long"><h3>By location</h3>${perCurrency(cost.byRegion, (rows, c) => table(rows.map((r) => [r.unmatched ? `<span class="muted">${esc(NOT_IN_INVENTORY)}</span>` : esc(r.region ?? 'Location not recorded'), `<span class="amount">${esc(formatAmount(r.amount))}</span>`, r.unmatched ? '—' : String(r.resources)]), { head: ['Location', `Amount (${currencyLabel(c)})`, 'Resources'], cols: ['40%', '30%', '30%'] }), 'No amounts were reported per resource.')}</div>
<div class="panel long"><h3>By resource type</h3>${perCurrency(cost.byType, (rows, c) => table(rows.map((r) => [r.unmatched ? `<span class="muted">${esc(NOT_IN_INVENTORY)}</span>` : esc(r.label), `<span class="amount">${esc(formatAmount(r.amount))}</span>`, r.unmatched ? '—' : String(r.resources)]), { head: ['Resource type', `Amount (${currencyLabel(c)})`, 'Resources'], cols: ['40%', '30%', '30%'] }), 'No amounts were reported per resource.')}</div>
</div>
<p class="note">The location and type are those of the resource in this inventory. A resource type is not the same as a billing service: a virtual machine is billed under several services.</p>`;

  // ---- Cost recommendations reported by the provider's own service --------------------
  const recKey = profile.cost.recommendationSection;
  const recRead = sections[recKey]?.status;
  const recOption = sectionOf(profile, recKey)?.option;
  const recs = cost.recommendations;
  const recSection = `${recs.length ? `<div class="panel long">${table(recs.map((r) => [
    severityBadge(r.severity), `${esc(r.title)}${r.detail ? `<div class="muted small">${esc(r.detail)}</div>` : ''}`,
    r.name ? `${esc(r.name)}<span class="muted small"> · ${esc(r.typeLabel)} · ${esc(r.group ?? '—')}</span>` : (r.target ? `<code>${esc(r.target)}</code>` : '—'),
    r.cost.length ? r.cost.map((c) => money(c.amount, c.currency)).join('<br>') : '<span class="muted">no amount of its own</span>',
  ]), { head: ['Impact', 'Recommendation', 'Resource', `${kindText} of the resource in the period`], cols: ['15%', '40%', '27%', '18%'] })}</div>
<p class="note">${esc(profile.cost.recommendationsNote)}</p>`
    : ['ok', 'empty'].includes(recRead) ? `<p class="muted">${esc(profile.cost.recommendationsNone)}</p>`
      : ['denied', 'error', 'unavailable'].includes(recRead) ? `<p class="callout warn"><strong>${esc(profile.cost.recommendationsUnread)}</strong> ${esc(sections[recKey].message ?? recRead)} Its cost recommendations are not included; that does not mean there are none.</p>`
        : `<p class="callout">${esc(profile.cost.recommendationsNotRequested)} ${recOption ? `Run discovery with <code>${esc(recOption)}</code> to include its cost recommendations.` : 'It was not part of this discovery run.'}</p>`}`;

  const body = [
    section('overview', 'Overview', `${kindText} for the period`, overview),
    nothing ? '' : section('trend', 'Over time', 'Month by month', trendSection),
    nothing ? '' : section('accounts', 'Where', `By ${t.account}`, `<div class="panel long">${perCurrency(cost.byAccount, (rows, c) => `${accountRows(rows)}<p class="note">${esc(`Amounts in ${currencyLabel(c)}.`)}</p>`, `No ${t.account} total is shown for this selection.`)}</div>`),
    nothing ? '' : section('groups', 'Where', `By ${t.group}`, `<div class="panel long">${perCurrency(cost.byGroup, groupRows, 'No amounts were reported per resource.')}</div>`),
    nothing ? '' : section('services', 'What', 'By service and category', `<div class="grid2">
${barPanel('Largest services', cost.byService, (r) => r.service ?? 'Service not stated')}
${barPanel('By resource category', cost.byCategory, (r) => (r.unmatched ? NOT_IN_INVENTORY : CATEGORY_LABEL[r.category] ?? r.category))}
</div>
<div class="grid2" style="margin-top:1rem">
${barPanel('By region', cost.byRegion, (r) => (r.unmatched ? NOT_IN_INVENTORY : r.region ?? 'Region not recorded'), 8)}
${barPanel('By resource type', cost.byType, (r) => (r.unmatched ? NOT_IN_INVENTORY : r.label), 8)}
</div>
<div class="panel long"><h3>Every service</h3>${serviceTable}</div>
<p class="note">“Service” is the name the billing data gives to what was charged. One resource can be charged under several services.</p>`),
    nothing ? '' : section('places', 'What', 'By location and resource type', placeTables),
    nothing ? '' : section('top', 'What', `Most expensive resources${cost.resources.rows > cost.topResources.length ? ` (first ${top}${single ? '' : ' per currency'})` : ''}`, `<div class="panel long">${topTable}</div>
${cost.resources.rows > cost.topResources.length ? `<p class="note">${plural(cost.resources.withCost, 'resource')} in this inventory ${cost.resources.withCost === 1 ? 'has' : 'have'} cost. The Excel and CSV exports list every one.</p>` : ''}`),
    nothing ? '' : section('tags', 'Who', cost.byTag ? `By tag: ${cost.byTag.name}` : 'By tag', tagSection),
    nothing ? '' : section('savings', 'Potential', 'Potential savings from resources that look unused', unusedSection),
    nothing ? '' : section(recKey, t.reportedBy, profile.cost.recommendationsHeading, recSection),
    exposureSection ? section('exposure', 'Context', 'Cost of resources with possible exposure', exposureSection) : '',
    nothing ? '' : section('unmatched', 'Limits', 'Cost not matched to a resource in this inventory', unmatchedSection),
    section('coverage', 'Method', 'What was read', `<div class="panel">${table(coverageRows(sections, { cost: true, profile }), { head: ['Part', 'Result', 'Detail'], cols: ['40%', '24%', '36%'] })}</div>`),
    section('method', 'Method', 'Method and limits', `<div class="panel"><ul>
<li>Amounts are what the provider's billing interface reported for ${esc(p.text)} when the inventory was retrieved. SpartanAtlas only reads them: it enables nothing and changes nothing.</li>
<li>They are ${esc(kindLower)} for a past period, not a forecast, a budget or an invoice. ${esc(costKindNote(cost.kind))} Actual and amortized cost are never mixed or compared with each other.</li>
<li>The billing data can still be corrected by the provider after the period ends.</li>
<li>Amounts are pre-tax cost, as the billing data aggregates it. How credits, refunds and negotiated discounts appear depends on the ${esc(t.account)}'s agreement; the inventory does not state it, so this report does not assume it. Reservations and savings plans can appear on the resource that used them or as a separate purchase.</li>
<li>A reported total can be higher than the amounts listed per resource: purchases carry no resource, and a narrowed discovery lists only the resources it read. The difference is shown as “not attributed to a resource”, never hidden and never spread over resources.</li>
<li>Amounts in different currencies are never added together and never converted.</li>
<li>A billed resource is matched to the inventory by its resource ID, ignoring case. A child that is not listed on its own is counted with its nearest parent. What matches nothing is listed separately, not dropped.</li>
<li>Sums are rounded to two decimals after adding, so a column of rounded amounts can differ from its total by a cent.</li>
<li>Potential savings are the cost of resources that look unused. They are a ceiling for a similar period, not a confirmed saving.</li>
</ul></div>`),
  ].filter(Boolean).join('\n');

  const stats = [];
  for (const t of cost.totals.slice(0, single ? 1 : 2)) stats.push([`Total (${currencyLabel(t.currency)})`, formatAmount(t.amount)]);
  if (nothing) stats.push(cost.narrowed ? ['Cost rows for the selection', 'None'] : ['Cost reported', 'None']);
  stats.push(['Resources with cost', cost.resources.withCost]);
  if (single) stats.push(['Services', cost.byService.length]);
  if (single && savings.length) stats.push([`Potential saving, up to (${currencyLabel(single)})`, formatAmount(savings[0].amount), true]);
  else if (cost.currencies.length > 2) stats.push(['Currencies', cost.currencies.length]);

  return shell({
    subtitle: `What was billed for ${p.text}, where it went, and what resources that look unused cost.`,
    meta: [...baseMeta, ['Cost period', periodLine], ['Kind of cost', `${kindText}, as reported by the billing data`], ['Currency', cost.currencies.map(currencyLabel).join(', ') || 'none reported']],
    stats: stats.slice(0, 4),
    body,
  });
}
