// "Runtime dependencies": the links of class runtime-observed, as a table.
// Built from the graph alone, so it is the same for every provider: an adapter that
// reads telemetry writes links with basis "runtime-observed" and an `observed` record
// ({ calls, types, from, to, target }); see docs/graph-format.md.
//
// Wording: a recorded call shows that calls happened in the period. A dependency that
// is not listed is not shown to be absent, and the page says so every time.

export const RUNTIME_TITLE = 'Runtime dependencies';
export const RUNTIME_NOTE = 'Calls that telemetry recorded in the period. A recorded call shows that calls happened; it is not a test of the connection today. A dependency that is not listed is not shown to be absent: an application that sends no telemetry, or a call that sampling dropped, does not appear.';

const STATUS_TEXT = {
  ok: null,
  empty: 'Telemetry was read and no call was recorded in the period. That does not show that there are no dependencies.',
  unavailable: 'Runtime dependencies were not available: nothing was asked, so nothing is known about calls.',
  denied: 'Runtime dependencies could not be read (access denied).',
  error: 'Runtime dependencies could not be read (error).',
};

/**
 * @returns { rows: [{ from, to, external, matched, type, calls, period, reason, confidence, edge }], status, statusText, partial, requested }
 *   `calls` is a number or null (not returned). `requested` is false when the inventory was made without runtime data.
 */
export function runtimeDependencies(graph) {
  const byId = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const rows = (graph.edges ?? []).filter((e) => e.basis === 'runtime-observed').map((e) => {
    const from = byId.get(e.from); const to = byId.get(e.to);
    const o = e.observed ?? {};
    return {
      edge: e, from, to,
      external: to?.status !== 'resolved',
      type: Array.isArray(o.types) && o.types.length ? o.types.join(', ') : null,
      calls: Number.isFinite(o.calls) ? o.calls : null,
      period: o.from && o.to ? `${o.from} to ${o.to}` : null,
      target: o.target ?? to?.name ?? '',
      confidence: e.confidence ?? null, reason: e.reason ?? '',
    };
  }).sort((a, b) => String(a.from?.name).localeCompare(String(b.from?.name)) || (b.calls ?? -1) - (a.calls ?? -1) || String(a.to?.name).localeCompare(String(b.to?.name)));
  const section = graph.discovery?.sections?.runtime ?? null;
  const status = section?.status ?? null;
  const failed = status === 'denied' || status === 'error';
  const partial = failed && rows.length > 0;
  const statusText = partial
    ? `The runtime data is partial: reading stopped with "${status}" and the rows below are what was read until then.${section?.message ? ` ${section.message}` : ''}`
    : (STATUS_TEXT[status] ?? null);
  return { rows, status, statusText, partial, requested: section !== null || rows.length > 0 };
}

/** The table as cells of plain text: [from, target, matched to, kind, calls, period, class]. */
export function runtimeRows(graph) {
  return runtimeDependencies(graph).rows.map((r) => ({
    from: r.from?.name ?? '', fromType: r.from?.typeLabel ?? '',
    target: r.target, to: r.external ? '' : (r.to?.name ?? ''), toType: r.external ? 'External endpoint: no resource in this inventory has that host name' : (r.to?.typeLabel ?? ''),
    type: r.type ?? 'not recorded', calls: r.calls === null ? 'not returned' : r.calls, period: r.period ?? 'not recorded',
    linkClass: 'runtime-observed', confidence: r.confidence ?? '', reason: r.reason,
  }));
}

/** HTML for a report page; '' when the inventory was made without runtime data. `esc` and `link` come from the page. */
export function runtimeHtml(graph, { esc, link = (n) => esc(n?.name ?? ''), heading = 'h2', id = 'runtime' } = {}) {
  const d = runtimeDependencies(graph);
  if (!d.requested) return '';
  const head = ['Recorded by', 'Target as recorded', 'Matched to', 'Kind', 'Calls', 'Period', 'Class'];
  const body = d.rows.map((r) => `<tr><th scope="row">${link(r.from)}</th><td><code>${esc(r.target)}</code></td><td>${r.external ? '<span class="muted">External endpoint: no resource in this inventory has that host name</span>' : `${link(r.to)} <span class="muted">${esc(r.to?.typeLabel ?? '')}</span>`}</td><td>${esc(r.type ?? 'not recorded')}</td><td>${r.calls === null ? '<span class="muted">not returned</span>' : esc(String(r.calls))}</td><td>${esc(r.period ?? 'not recorded')}</td><td>Runtime-observed${r.confidence ? `, ${esc(r.confidence)} confidence` : ''}</td></tr>`).join('');
  const table = d.rows.length ? `<table class="list"><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>` : '<p class="muted">No recorded call is in this inventory.</p>';
  return `<section class="group runtime" aria-labelledby="${id}-h"><${heading} id="${id}-h">${esc(RUNTIME_TITLE)} (${d.rows.length})</${heading}><p class="note">${esc(RUNTIME_NOTE)}</p>${d.statusText ? `<p class="note"><strong>${esc(d.statusText)}</strong></p>` : ''}${table}</section>`;
}
