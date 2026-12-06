// The "History" page: one row per stored snapshot, so a trend in resources, links,
// findings and cost can be read at a glance. Written by `snapshot report`.
// Every value is escaped; the page has no script and no network reference.

import { reportShell, section, table, bars, esc, plural } from '../report/shell.mjs';
import { formatMoney } from '../analysis/cost.mjs';

const day = (iso) => String(iso ?? '').slice(0, 10);
const when = (iso) => String(iso ?? '').replace('T', ' ').replace(/Z$/, ' UTC');
const signed = (n) => (n > 0 ? `+${n}` : String(n));

/**
 * @param o.rows       timeline rows (store.timeline()), oldest first
 * @param o.storeName  the store folder as shown to the reader
 */
export function historyPage({ rows, storeName, title, generator, iconDataUri, backLink }) {
  const first = rows[0]; const last = rows[rows.length - 1];
  const incomplete = rows.filter((r) => r.complete === false);
  const partial = rows.filter((r) => r.resourcesPartial);
  const delta = (r, i, pick) => {
    const now = pick(r); const prev = i > 0 ? pick(rows[i - 1]) : null;
    if (now === null || now === undefined) return '<span class="muted">not read</span>';
    return `${esc(now)}${prev !== null && prev !== undefined && now !== prev ? ` <span class="muted small">(${esc(signed(now - prev))})</span>` : ''}`;
  };
  const costCell = (r) => {
    if (!r.cost) return '<span class="muted">not read</span>';
    if (!r.cost.totals.length) return '<span class="muted">none reported</span>';
    // One amount per currency: amounts in different currencies are never added.
    return `${r.cost.totals.map((t) => esc(formatMoney(t.amount, t.currency))).join('<br>')}${r.cost.period?.from ? `<br><span class="muted small">${esc(r.cost.period.from)} to ${esc(r.cost.period.to ?? '?')}${r.cost.partial ? ', partly read' : ''}</span>` : ''}`;
  };
  const findingsCell = (r) => `${esc(r.findings.high ?? 0)} / ${esc(r.findings.medium ?? 0)} / ${esc(r.findings.low ?? 0)} / ${esc(r.findings.info ?? 0)}${r.findingsPartial ? '<br><span class="muted small">without the sources that were not read</span>' : ''}`;
  const readCell = (r) => `${r.resourcesPartial ? '<span class="cov error">Partial resource list</span>' : r.complete === true ? '<span class="cov ok">Complete</span>' : r.complete === false ? '<span class="cov error">Incomplete</span>' : '<span class="cov not-requested">Not recorded</span>'}${r.notRead.length ? `<br><span class="muted small">not read: ${esc(r.notRead.join(', '))}</span>` : ''}`;

  const body = [
    section('timeline', 'History', 'Every snapshot, oldest first', `${partial.length ? `<p class="callout warn"><strong>${esc(plural(partial.length, 'snapshot holds', 'snapshots hold'))} only part of the resources.</strong> Reading resources stopped before the end. Fewer resources or links in such a row does not mean any were removed: a resource that is missing was not read.</p>` : ''}${incomplete.length ? `<p class="callout warn"><strong>${esc(plural(incomplete.length, 'snapshot is', 'snapshots are'))} incomplete.</strong> A part of discovery was refused or failed when it was taken. A lower number in such a row may only mean that less was read; it does not mean that something was removed or resolved.</p>` : ''}
<div class="panel long">${table(rows.map((r, i) => [
    `${esc(when(r.taken))}${r.label ? `<br><span class="muted small">${esc(r.label)}</span>` : ''}<br><code>${esc(r.id)}</code>`,
    delta(r, i, (x) => x.resources), delta(r, i, (x) => x.links), findingsCell(r), costCell(r), readCell(r),
  ]), { head: ['Taken', 'Resources', 'Links', 'Findings: high / medium / low / info', 'Cost', 'What was read'], cols: ['26%', '11%', '10%', '19%', '17%', '17%'], empty: 'The store holds no snapshot yet. Save one with: spartanatlas snapshot save <inventory.json>' })}</div>
<p class="note">The number in brackets is the difference from the snapshot before it. “Not read” means the snapshot does not hold that information: it is not zero. Findings count what each snapshot recorded; two snapshots are comparable only when they read the same sources and cover the same scope. For what exactly changed between two snapshots, run <code>spartanatlas snapshot compare</code>.</p>`),
    rows.length ? section('trend', 'Trend', 'Resources and high-severity findings', `<div class="grid2">
<div class="panel"><h3>Resources</h3>${bars(rows.map((r) => [`${day(r.taken)}${r.resourcesPartial ? ' (partial)' : ''}`, r.resources ?? 0, r.resourcesPartial ? 'medium' : '']), { label: 'Resources per snapshot' })}</div>
<div class="panel"><h3>High-severity findings</h3>${bars(rows.map((r) => [`${day(r.taken)}${r.findingsPartial ? ' (partial)' : ''}`, r.findings.high ?? 0, 'high']), { label: 'High-severity findings per snapshot' })}</div>
</div>`) : '',
  ].filter(Boolean).join('\n');

  return reportShell({
    title: title ?? 'Snapshot history',
    eyebrow: 'History',
    subtitle: rows.length ? `${plural(rows.length, 'snapshot')} from ${day(first.taken)} to ${day(last.taken)}, read from a local snapshot store.` : 'The snapshot store is empty.',
    meta: [['Snapshot store', storeName ?? 'not recorded'], ['Earliest', first ? when(first.taken) : '—'], ['Latest', last ? when(last.taken) : '—'], ['Generated by', generator ?? 'SpartanAtlas']],
    stats: [['Snapshots', rows.length], ['Resources (latest)', last?.resources ?? '—'], ['High findings (latest)', last?.findings.high ?? '—', (last?.findings.high ?? 0) > 0], ['Incomplete snapshots', incomplete.length, incomplete.length > 0]],
    body, generator, iconDataUri, backLink,
  });
}
