// Shared page shell for the summary, governance, change and audit reports: the
// same cover, colours and print rules as the resource details report, so every
// SpartanAtlas report looks like one family on screen and as a PDF.

import { defaultProfile, profileOf, sectionKey, sectionKeys, sectionOf, sourceLabel, discoveryHint } from '../providers/registry.mjs';
import { sectionPartial, partlyReadText, unreadAccountsText, joinSentences } from '../analysis/section-status.mjs';
import { activeBranding, brandCoverHtml, brandCss, classificationSentence } from './branding.mjs';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const plural = (n, word, many) => `${n} ${n === 1 ? word : (many ?? `${word}s`)}`;
// Everything outside plain printable ASCII, and the characters that could end a CSS
// string or a style element (quote, backslash, <), is written as a CSS escape. A form
// feed or other control character would otherwise end the string early.
const cssString = (s) => `"${[...String(s).slice(0, 90).replace(/[\r\n]+/g, ' ')].map((ch) => (ch === '"' || ch === '\\' ? `\\${ch}` : ch === '<' ? '\\3C ' : /[ -~]/.test(ch) ? ch : `\\${ch.codePointAt(0).toString(16)} `)).join('')}"`;

export const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };
/** Who a finding comes from: SpartanAtlas's own checks, or a provider service named by the profile. */
export const sourceText = (source, profile = defaultProfile()) => (source === 'spartanatlas' ? 'SpartanAtlas configuration check' : source === 'user-rule' ? 'Your own rules' : sourceLabel(profile, source));
export const KIND_LABEL = {
  recommendation: 'Recommendation',
  compliance: 'Policy compliance',
  security: 'Security assessment',
  exposure: 'Possible exposure',
  unused: 'Possibly unused',
  permission: 'Broad permission',
  'user-rule': 'Your own rule',
};

export const severityBadge = (s) => `<span class="sev ${esc(s)}">${esc(SEVERITY_LABEL[s] ?? s)}</span>`;
export const certaintyText = (f, profile = defaultProfile()) => (f.source === 'user-rule' ? 'Potential: your own rule' : f.certainty === 'reported' ? `Reported by ${sourceText(f.source, profile)}` : 'Potential: read from configuration');

/** A table with fixed layout and explicit widths, so long IDs wrap inside their cell. Cells are HTML. */
export function table(rows, { head, cls = 'list', cols, empty = 'Nothing to show.' } = {}) {
  if (!rows.length) return `<p class="muted">${esc(empty)}</p>`;
  const colgroup = cols ? `<colgroup>${cols.map((w) => `<col style="width:${w}">`).join('')}</colgroup>` : '';
  return `<table class="${cls}">${colgroup}${head ? `<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
}

/** Horizontal bars: [[label, count, cssClass?]]. */
export function bars(items, { label = 'Counts' } = {}) {
  const max = Math.max(1, ...items.map(([, c]) => c));
  return `<ul class="bars" aria-label="${esc(label)}">${items.map(([name, c, cls]) => `<li class="${esc(cls ?? '')}"><span class="bar-label">${esc(name)}</span><span class="bar-track" aria-hidden="true"><span class="bar" style="width:${c ? Math.max(2, Math.round((c / max) * 100)) : 0}%"></span></span><span class="bar-value">${c}</span></li>`).join('')}</ul>`;
}

export function section(id, eyebrow, heading, html) {
  return `<section class="block" aria-labelledby="${id}-h"><div class="page-head"><span class="eyebrow">${esc(eyebrow)}</span><h2 id="${id}-h">${esc(heading)}</h2></div>\n${html}\n</section>`;
}

/**
 * What discovery read and what it could not, as table rows. The parts, their names
 * and the switch that turns each one on come from the provider profile.
 */
export function coverageRows(sections = {}, { cost = false, profile = defaultProfile() } = {}) {
  const WORD = { ok: 'Read', empty: 'Read: nothing returned to this account', denied: 'Not read: access denied', unavailable: 'Not available', error: 'Not read: error', 'not-requested': 'Not requested' };
  const keys = profile.sections.filter((p) => !p.optional).map((p) => p.key);
  const resourcesKey = sectionKey(profile, 'resources');
  const permissions = sections[sectionKey(profile, 'permissions')];
  // Cost is its own opt-in: the row appears when the inventory records it, or when a caller asks for it.
  const costKey = sectionKey(profile, 'cost');
  if (cost || sections[costKey]) keys.push(costKey);
  // Earlier months are listed only when the inventory records that it asked for them.
  const historyKey = sectionKey(profile, 'cost-history');
  if (sections[historyKey]) keys.push(historyKey);
  // Principal names are their own opt-in: the row appears when the inventory records
  // it, or when role assignments were asked for.
  const principalsKey = sectionKey(profile, 'principals');
  if (sections[principalsKey] || (permissions && permissions.status !== 'not-requested')) keys.push(principalsKey);
  // Governance detail is its own opt-in: its rows appear when the inventory records any
  // of them, or when governance was asked for (so a part that was not asked for says so).
  const detailKeys = sectionKeys(profile, 'governance-detail');
  if (detailKeys.some((k) => sections[k]) || (detailKeys.length && permissions && permissions.status !== 'not-requested')) keys.push(...detailKeys);
  // Child and instance records are their own opt-in, read table by table: a row when the inventory records the part.
  keys.push(...sectionKeys(profile, 'resource-detail').filter((k) => sections[k]));
  // Calls recorded in telemetry are their own opt-in too: a row when the inventory records the part (CR-31).
  keys.push(...sectionKeys(profile, 'runtime').filter((k) => sections[k]));
  return keys.map((key) => {
    const s = sections[key] ?? { status: key === resourcesKey ? 'ok' : 'not-requested' };
    let detail = s.message ?? (s.status === 'not-requested' ? discoveryHint(profile, key) : s.count !== undefined ? plural(s.count, 'record') : '');
    // A part that was read keeps its count beside a message (a narrowed read, names that were not found).
    if (s.message && s.status === 'ok' && Number.isFinite(s.count)) detail = joinSentences([plural(s.count, 'record'), s.message]);
    // The accounts a part could not read are named, unless its message already names them.
    if (s.status !== 'not-requested') detail = [detail, unreadAccountsText(s, profile)].filter(Boolean).join(' ');
    // A part read table by table: name every table that is not ok. "Not available" is not a failure.
    if (s.tables && typeof s.tables === 'object') {
      const notOk = Object.entries(s.tables).filter(([, v]) => v && v.status !== 'ok').map(([name, v]) => `${name}: ${(WORD[v.status] ?? String(v.status)).toLowerCase()}${v.message ? ` (${v.message})` : ''}`);
      if (notOk.length) detail = [detail, notOk.join('; ')].filter(Boolean).join(' · ');
    }
    // Resources that failed part way are still in the file: partly read, never "not read".
    if (key === resourcesKey && resourcesPartial(sections)) return [esc(sectionOf(profile, key)?.label ?? key), `<span class="cov ${esc(s.status)}">Partly read${s.count !== undefined ? `: ${esc(plural(s.count, 'record'))}` : ''}</span>`, esc([s.message, unreadAccountsText(s, profile), PARTIAL_RESOURCES_TEXT].filter(Boolean).join(' '))];
    // Any other part that failed but holds records was read in part: never "Not read".
    if (sectionPartial(s)) return [esc(sectionOf(profile, key)?.label ?? key), `<span class="cov ${esc(s.status)}">${esc(partlyReadText(s))}</span>`, esc(joinSentences([detail, 'What is shown is what was read; more may exist']))];
    return [esc(sectionOf(profile, key)?.label ?? key), `<span class="cov ${esc(s.status)}">${esc(WORD[s.status] ?? s.status)}</span>`, esc(detail)];
  });
}

/**
 * @param o.title, o.eyebrow, o.subtitle   cover text
 * @param o.meta      [[label, value]] shown on the cover (plain text)
 * @param o.stats     [[label, value, warn?]] up to four big numbers
 * @param o.body      HTML of the report sections
 * @param o.backLink  optional { href, label }
 * @param o.note      confidentiality sentence override
 * @param o.branding  organisation name, logo, accent and classification (src/report/branding.mjs); the active branding by default
 */
export function reportShell({ title, eyebrow, subtitle, meta = [], stats = [], body, backLink, generator, iconDataUri, note, extraCss = '', branding = activeBranding() }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator ?? 'SpartanAtlas')}">
${iconDataUri ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #526077; --bg: #eef1f5; --panel: #ffffff; --line: #dfe5ee; --zebra: #f7f9fc; --head: #f1f4f9; --link: #0e7490; --warn-bg: #fef3c7; --warn-fg: #78350f; --warn-line: #f59e0b; --code: #eef2f7; --brand: #111c2e; --brand-2: #1b2a44; --accent: #5ed6b4; --shadow: 0 1px 2px rgb(15 23 42 / 6%), 0 4px 14px rgb(15 23 42 / 5%); --high: #b91c1c; --medium: #b45309; --low: #1d4ed8; --info: #475569; --good: #15803d; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #9aa8bd; --bg: #0b1220; --panel: #111a2e; --line: #24324f; --zebra: #142039; --head: #172442; --link: #67e8f9; --warn-bg: #3b2a07; --warn-fg: #fde68a; --warn-line: #b7791f; --code: #1a2540; --brand: #0d1626; --brand-2: #16233b; --shadow: none; --high: #f87171; --medium: #fbbf24; --low: #93c5fd; --info: #94a3b8; --good: #4ade80; } }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; padding: 2rem 1rem 3rem; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 64rem; margin: 0 auto; }
  h1, h2, h3, h4 { overflow-wrap: anywhere; }
  h1 { margin: 0; font-size: 2.1rem; line-height: 1.15; letter-spacing: -0.01em; }
  h2 { margin: 0; font-size: 1.4rem; line-height: 1.25; }
  h3 { margin: 0 0 0.6rem; font-size: 0.98rem; line-height: 1.3; }
  p { margin: 0 0 0.75rem; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 2px; }
  .muted { color: var(--muted); }
  .small { font-size: 0.8rem; }
  code { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font: 0.84em/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; background: var(--code); padding: 0.05em 0.3em; border-radius: 0.25rem; }
  .back { margin: 0 0 1rem; font-size: 0.9rem; }
  .eyebrow { display: block; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); margin-bottom: 0.3rem; }
  .cover { background: var(--panel); border-radius: 1rem; overflow: hidden; box-shadow: var(--shadow); border: 1px solid var(--line); margin-bottom: 2rem; }
  .cover-band { position: relative; background: linear-gradient(135deg, var(--brand) 0%, var(--brand-2) 100%); color: #f1f5f9; padding: 2rem 2.25rem 2.25rem; }
  .cover-band::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: linear-gradient(90deg, var(--accent), #2a9d8f 55%, transparent); }
  .brand { display: flex; align-items: center; gap: 0.75rem; margin: 0 0 2.5rem; }
  .brand img { width: 3rem; height: 3rem; border-radius: 0.6rem; }
  .brand-name { display: block; font-weight: 700; font-size: 1.15rem; letter-spacing: 0.02em; color: #fff; }
  .brand-tag { display: block; font-size: 0.78rem; color: #9fb3cc; }
  .cover .eyebrow { color: var(--accent); }
  .cover h1 { color: #fff; max-width: 40rem; }
  .cover .lede { margin: 0.75rem 0 0; color: #c6d3e3; max-width: 44rem; }
  .cover-body { padding: 1.75rem 2.25rem 2rem; }
  .cover-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.75rem 2rem; margin: 0 0 1.75rem; }
  .cover-meta div { min-width: 0; border-left: 3px solid var(--accent); padding-left: 0.75rem; }
  .cover-meta dt { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .cover-meta dd { margin: 0.1rem 0 0; font-weight: 600; overflow-wrap: anywhere; }
  .stats { list-style: none; margin: 0 0 1.75rem; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
  .stats li { min-width: 0; background: var(--head); border: 1px solid var(--line); border-radius: 0.75rem; padding: 0.9rem 1rem; border-top: 4px solid var(--link); }
  .stats li.warn { border-top-color: var(--warn-line); }
  .stat-value { display: block; font-size: 2rem; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .stat-label { display: block; font-size: 0.78rem; color: var(--muted); font-weight: 600; letter-spacing: 0.02em; }
  .confidential { margin: 0; padding: 0.7rem 0.9rem; border: 1px solid var(--line); border-left: 4px solid #b91c1c; border-radius: 0.5rem; font-size: 0.82rem; color: var(--muted); }
  .confidential strong { color: var(--fg); }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; box-shadow: var(--shadow); padding: 1.1rem 1.35rem; margin: 1rem 0; }
  .page-head { margin: 2.5rem 0 1rem; padding-bottom: 0.5rem; border-bottom: 3px solid var(--fg); }
  .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; align-items: start; }
  .grid2 .panel { margin: 0; }
  .note { font-size: 0.85rem; color: var(--muted); }
  .callout { border-left: 4px solid var(--link); background: var(--head); border-radius: 0.4rem; padding: 0.6rem 0.9rem; margin: 0.75rem 0; font-size: 0.9rem; }
  .callout.warn { border-left-color: var(--warn-line); background: var(--warn-bg); color: var(--warn-fg); }
  .bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
  .bars li { display: grid; grid-template-columns: minmax(0, 11rem) minmax(0, 1fr) 2.5rem; align-items: center; gap: 0.6rem; font-size: 0.85rem; --bar: var(--link); }
  .bars li.high { --bar: var(--high); } .bars li.medium { --bar: var(--medium); } .bars li.low { --bar: var(--low); } .bars li.info { --bar: var(--info); } .bars li.good { --bar: var(--good); }
  .bar-label { min-width: 0; overflow-wrap: anywhere; }
  .bar-track { height: 0.8rem; background: var(--head); border-radius: 999px; overflow: hidden; border: 1px solid var(--line); }
  .bar { display: block; height: 100%; background: var(--bar); border-radius: 999px; }
  .bar-value { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
  table { width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 0.84rem; border: 1px solid var(--line); }
  th, td { text-align: left; vertical-align: top; padding: 0.38rem 0.6rem; border-top: 1px solid var(--line); overflow-wrap: anywhere; word-break: break-word; min-width: 0; font-weight: 400; }
  th[scope="row"] { font-weight: 600; }
  thead th { border-top: 0; background: var(--head); color: var(--muted); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; }
  thead { display: table-header-group; }
  tbody tr:nth-child(even) { background: var(--zebra); }
  .sev { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 0.5rem; border-radius: 999px; border: 1px solid currentColor; text-transform: uppercase; letter-spacing: 0.04em; }
  .sev.high { color: var(--high); } .sev.medium { color: var(--medium); } .sev.low { color: var(--low); } .sev.info { color: var(--info); }
  .cov { font-weight: 600; }
  .cov.ok { color: var(--good); } .cov.empty { color: var(--medium); } .cov.denied, .cov.error { color: var(--high); } .cov.unavailable, .cov.not-requested { color: var(--muted); }
  .chg { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 0.5rem; border-radius: 999px; border: 1px solid currentColor; text-transform: uppercase; letter-spacing: 0.04em; }
  .chg.added { color: var(--good); } .chg.removed { color: var(--high); } .chg.modified { color: var(--medium); }
  .before { color: var(--muted); text-decoration: line-through; }
  .secret { font-style: italic; color: var(--warn-fg); background: var(--warn-bg); padding: 0 0.3em; border-radius: 0.25rem; }
  .tree { list-style: none; margin: 0; padding: 0; font-size: 0.9rem; }
  .tree ul { list-style: none; margin: 0 0 0 0.6rem; padding: 0 0 0 0.9rem; border-left: 2px solid var(--line); }
  .tree li { padding: 0.15rem 0; }
  .tree .kind { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin-right: 0.4rem; }
  .end { margin-top: 2rem; text-align: center; font-size: 0.82rem; }
  @media (max-width: 40rem) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .grid2 { grid-template-columns: minmax(0, 1fr); } .cover-band, .cover-body { padding-left: 1.25rem; padding-right: 1.25rem; } }
  @media print {
    :root { color-scheme: light; --fg: #0f172a; --muted: #4b5568; --bg: #fff; --panel: #fff; --line: #d5dce6; --zebra: #f6f8fb; --head: #eef2f7; --link: #0b5f73; --warn-bg: #fff3cd; --warn-fg: #5c3b00; --warn-line: #d69e2e; --code: #f1f4f8; --brand: #111c2e; --brand-2: #1b2a44; --shadow: none; --high: #b91c1c; --medium: #b45309; --low: #1d4ed8; --info: #475569; --good: #15803d; }
    @page { size: A4; margin: 17mm 13mm 16mm;
      @top-left { content: ${branding?.organization ? `${cssString(branding.organization)} " · " ` : ''}${cssString(title)}; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: bottom; padding-bottom: 3mm; }
      @top-right { content: ${branding?.classification ? cssString(branding.classification) : '"Confidential – contains infrastructure details"'}; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: bottom; padding-bottom: 3mm; }
      @bottom-left { content: ${branding ? '"Generated with " ' : ''}${cssString(generator ?? 'SpartanAtlas')} " · read-only"; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: top; padding-top: 3mm; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: top; padding-top: 3mm; }
    }
    @page :first { margin: 0; @top-left { content: none; } @top-right { content: none; } @bottom-left { content: none; } @bottom-right { content: none; } }
    body { padding: 0; font-size: 9.5pt; line-height: 1.45; background: #fff; }
    main { max-width: none; }
    .back { display: none; }
    a { color: inherit; text-decoration: none; }
    .cover { height: 296mm; margin: 0; border: 0; border-radius: 0; display: flex; flex-direction: column; overflow: hidden; break-after: page; }
    .cover-band { padding: 26mm 20mm 20mm; }
    .brand { margin-bottom: 30mm; }
    .brand img { width: 18mm; height: 18mm; }
    .brand-name { font-size: 16pt; }
    .cover h1 { font-size: 26pt; }
    .cover .lede { font-size: 11pt; }
    .cover-body { flex: 1; display: flex; flex-direction: column; padding: 14mm 20mm 16mm; }
    .cover-meta { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6mm 10mm; margin-bottom: 12mm; font-size: 10pt; }
    .stat-value { font-size: 24pt; }
    .confidential { margin-top: auto; font-size: 8.5pt; }
    .page-head { margin-top: 6mm; break-after: avoid; break-inside: avoid; }
    .block.newpage { break-before: page; }
    .block.newpage .page-head { margin-top: 0; }
    .panel { padding: 4mm 5mm; break-inside: avoid; }
    .panel.long { break-inside: auto; }
    .grid2 { gap: 4mm; }
    h2, h3 { break-after: avoid; }
    tr, .callout { break-inside: avoid; }
    table { font-size: 8.3pt; }
    th, td { padding: 1.2mm 2mm; }
  }
${extraCss}${brandCss(branding)}</style>
</head>
<body>
<main id="top">
${backLink ? `<p class="back"><a href="${esc(backLink.href)}">← ${esc(backLink.label)}</a></p>\n` : ''}<header class="cover" aria-labelledby="report-title">
<div class="cover-band">
${brandCoverHtml(branding, iconDataUri, 'Discover. Visualize. Understand. Secure.')}
<span class="eyebrow">${esc(eyebrow)}</span>
<h1 id="report-title">${esc(title)}</h1>
<p class="lede">${esc(subtitle)}</p>
</div>
<div class="cover-body">
<dl class="cover-meta">${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
${stats.length ? `<ul class="stats" aria-label="Totals">${stats.map(([label, v, warn]) => `<li${warn ? ' class="warn"' : ''}><span class="stat-value">${esc(v)}</span><span class="stat-label">${esc(label)}</span></li>`).join('')}</ul>` : ''}
<p class="confidential" role="note"><strong>${esc(classificationSentence(branding))}</strong> ${esc(note ?? 'Names, addresses and settings in this report describe the infrastructure in scope. Share it only with people who need it. Values that look like secrets are replaced and not shown.')}</p>
</div>
</header>
${body}
<p class="muted end">Generated by ${esc(generator ?? 'SpartanAtlas')}. Read-only: nothing here was changed in the environment it describes.</p>
</main>
</body>
</html>
`;
}

/** The scope of an inventory in one line. How a scope is written down is the provider's: the profile reads it. */
export function scopeText(inventory, profile) {
  const text = profileOf(profile ?? inventory).inventory.scopeText(inventory);
  // Shown on every cover, title and index: a partial resource list must never read as the whole scope.
  return resourcesPartial(inventory) ? `${text} (${PARTIAL_RESOURCES_SHORT})` : text;
}

export const PARTIAL_RESOURCES_SHORT = 'partial: not every resource was read';
/** The sentence every report shows when the resource list is partial. */
export const PARTIAL_RESOURCES_TEXT = 'The resource list is partial: reading resources stopped before the end, and this inventory holds what was read until then. A resource that is not listed was not read; that does not show it is absent.';
/**
 * Is the resource list partial? True when the inventory's (or graph's) `sections.resources`
 * has the status denied or error: discovery kept what it had read (docs/inventory-format.md).
 * Accepts an inventory, a graph, or a `sections` object.
 */
export function resourcesPartial(source) {
  const sections = source?.sections ?? source?.discovery?.sections ?? source ?? {};
  const status = String(sections?.resources?.status ?? '').toLowerCase();
  return status === 'denied' || status === 'error';
}
