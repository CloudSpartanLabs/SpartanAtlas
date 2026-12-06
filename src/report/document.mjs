// The documentation of an environment as HTML (and through it as PDF) and as a Word
// model, from the block model that src/report/sections.mjs builds.
//
// Every text of the model is plain text. Here it is escaped for HTML with the report
// shell's own escaping, and for Word by buildDocx. No block can carry markup: a
// hostile resource name, tag or finding text is shown as the characters it is made of.

import { reportShell, table, bars, esc, severityBadge } from './shell.mjs';
import { activeBranding, GENERATED_WITH } from './branding.mjs';
import { buildDocx, docxBranding, heading as docxHeading, para as docxPara, bullets as docxBullets, table as docxTable } from '../export/docx.mjs';

export const PAGE_BREAKS = ['none', 'sections'];
const SEVERITY_KEYS = { high: 'high', medium: 'medium', low: 'low', info: 'info' };
const moreRows = (b) => `Showing the first ${b.rows.length} of ${b.total} rows. The Excel and CSV exports list every row.`;

const CSS = `
  .doc h3.sub { margin: 1.5rem 0 0.6rem; font-size: 1.08rem; padding-bottom: 0.25rem; border-bottom: 1px solid var(--line); }
  .doc h4.sub { margin: 1.1rem 0 0.4rem; font-size: 0.95rem; }
  .doc .panel ul { margin: 0; padding-left: 1.2rem; }
  .doc .panel li { margin: 0.25rem 0; }
  .doc p.lead { font-size: 1rem; }
  .toc { columns: 2; column-gap: 2rem; margin: 0; padding-left: 1.3rem; }
  .toc li { margin: 0.2rem 0; break-inside: avoid; }
  .left-out { margin: 0.75rem 0 0; }
  @media print { .doc h3.sub, .doc h4.sub { break-after: avoid; } .doc .panel.facts { break-inside: avoid; } .doc p.note { break-before: avoid; orphans: 2; widows: 2; } .doc tr { break-inside: avoid; } }
`;

function treeHtml(items) {
  if (!items?.length) return '';
  return `<ul>${items.map((i) => `<li>${i.kind ? `<span class="kind">${esc(i.kind)}</span>` : ''}${esc(i.label)}${i.note ? ` <span class="muted small">${esc(i.note)}</span>` : ''}${treeHtml(i.children)}</li>`).join('')}</ul>`;
}

/**
 * Column widths in percent. A column is never narrower than its longest heading word
 * (or a severity badge) needs, so a heading does not break inside a word; the other
 * columns share what is left in proportion to their weights.
 */
function widths(columns, severityColumn) {
  const weights = columns.map((c) => (Number.isFinite(c.width) && c.width > 0 ? c.width : 10));
  const floors = columns.map((c, i) => Math.max(i === severityColumn ? 13.6 : 0, Math.max(...String(c.label).split(/\s+/).map((w) => w.length)) * 1.3 + 3.2));
  const total = weights.reduce((a, b) => a + b, 0);
  let out = weights.map((w) => (w / total) * 100);
  for (let pass = 0; pass <= columns.length; pass++) {
    const fixed = out.map((w, i) => w <= floors[i] + 0.01);
    const kept = floors.reduce((sum, f, i) => sum + (fixed[i] ? f : 0), 0);
    const free = weights.reduce((sum, w, i) => sum + (fixed[i] ? 0 : w), 0);
    if (free === 0) break;
    if (kept >= 95) { out = floors.slice(); break; }
    out = out.map((w, i) => (fixed[i] ? floors[i] : (weights[i] / free) * (100 - kept)));
  }
  const sum = out.reduce((a, b) => a + b, 0);
  return out.map((w) => `${Math.round((w / sum) * 1000) / 10}%`);
}

function tableHtml(b) {
  if (!b.rows.length) return `<p class="muted">${esc(b.empty ?? 'Nothing to show.')}</p>`;
  const cell = (text, i) => {
    if (i === b.severityColumn && SEVERITY_KEYS[String(text).toLowerCase()]) return severityBadge(String(text).toLowerCase());
    return b.columns[i]?.mono && text !== '' ? `<code>${esc(text)}</code>` : esc(text);
  };
  return `<div class="panel long">${b.title ? `<h3>${esc(b.title)}</h3>` : ''}${table(b.rows.map((r) => r.map(cell)), { head: b.columns.map((c) => c.label), cols: widths(b.columns, b.severityColumn) })}</div>${b.total ? `\n<p class="note">${esc(moreRows(b))}</p>` : ''}`;
}

const barsPanel = (b) => `<div class="panel"><h3>${esc(b.title)}</h3>${b.items.length ? bars(b.items.map((i) => [i.label, Number(i.value) || 0, i.tone]), { label: b.title }) : '<p class="muted">Nothing to count.</p>'}</div>`;

function blocksHtml(blocks) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    switch (b.type) {
      case 'heading': out.push(b.level >= 3 ? `<h4 class="sub">${esc(b.text)}</h4>` : `<h3 class="sub">${esc(b.text)}</h3>`); break;
      case 'para': out.push(`<p${b.style === 'note' ? ' class="note"' : ''}>${esc(b.text)}</p>`); break;
      case 'list': if (b.items.length) out.push(`<div class="panel"><ul>${b.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`); break;
      case 'tree': out.push(b.items.length ? `<div class="panel long"><div class="tree">${treeHtml(b.items)}</div></div>` : ''); break;
      case 'facts': if (b.rows.length) out.push(`<div class="panel facts">${table(b.rows.map(([k, v]) => [esc(k), esc(v)]), { cols: ['30%', '70%'] })}</div>`); break;
      case 'table': out.push(tableHtml(b)); break;
      case 'bars': {
        // Two charts in a row sit side by side.
        const next = blocks[i + 1];
        if (next?.type === 'bars') { out.push(`<div class="grid2">${barsPanel(b)}${barsPanel(next)}</div>`); i++; } else out.push(barsPanel(b));
        break;
      }
      case 'callout': out.push(`<p class="callout${b.tone === 'warn' ? ' warn' : ''}">${b.title ? `<strong>${esc(/[.!?]$/.test(b.title) ? b.title : `${b.title}.`)}</strong> ` : ''}${esc(b.text)}</p>`); break;
      default: throw new Error(`documentHtml: unknown block type "${b.type}".`);
    }
  }
  return out.filter(Boolean).join('\n');
}

/**
 * The document as one self-contained HTML page (the same shell, cover and print rules
 * as every report). Print it to PDF with src/report/pdf.mjs.
 * @param o.pageBreaks   'sections' starts every section on a new page when printed; 'none' lets them follow on
 * @param o.breakBefore  ids of sections that start a new page whatever pageBreaks says
 * @param o.noBreakBefore ids of sections that never do
 */
export function documentHtml(doc, { generator, iconDataUri, backLink, branding = activeBranding(), pageBreaks = 'sections', breakBefore = [], noBreakBefore = [] } = {}) {
  const anchor = (s) => `s-${String(s.id).replace(/[^a-z0-9-]/gi, '')}`;
  const breaks = (s, i) => !noBreakBefore.includes(s.id) && (breakBefore.includes(s.id) || (pageBreaks === 'sections' && i > 0));
  const toc = `<section class="block" aria-labelledby="toc-h"><div class="page-head"><span class="eyebrow">Contents</span><h2 id="toc-h">What this document holds</h2></div>
<div class="panel"><ol class="toc">${doc.sections.map((s) => `<li><a href="#${anchor(s)}-h">${esc(s.title)}</a></li>`).join('')}</ol>${doc.omitted?.length ? `<p class="note left-out">Left out: ${doc.omitted.map((o) => `${esc(o.title)} (${esc(o.reason)})`).join('; ')}.</p>` : ''}</div>
</section>`;
  const body = [toc, ...doc.sections.map((s, i) => `<section class="block doc${breaks(s, i) ? ' newpage' : ''}" aria-labelledby="${anchor(s)}-h"><div class="page-head"><span class="eyebrow">${esc(s.eyebrow ?? '')}</span><h2 id="${anchor(s)}-h">${esc(s.title)}</h2></div>
${blocksHtml(s.blocks)}
</section>`)].join('\n');
  return reportShell({
    title: doc.title, eyebrow: doc.profileTitle ?? 'Technical documentation', subtitle: doc.subtitle,
    meta: doc.meta ?? [], stats: doc.stats ?? [], body, backLink, generator, iconDataUri, branding, extraCss: CSS,
  });
}

// ---------------------------------------------------------------- Word

function treeLines(items, depth = 0) {
  return (items ?? []).flatMap((i) => [`${'    '.repeat(depth)}${i.kind ? `${i.kind}: ` : ''}${i.label}${i.note ? ` (${i.note})` : ''}`, ...treeLines(i.children, depth + 1)]);
}

function docxBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'heading': out.push(docxHeading(b.text, b.level >= 3 ? 3 : 2)); break;
      case 'para': out.push(docxPara(b.text, b.style === 'note' ? { style: 'note' } : {})); break;
      case 'list': if (b.items.length) out.push(docxBullets(b.items)); break;
      case 'tree': if (b.items.length) out.push(docxBullets(treeLines(b.items))); break;
      case 'facts': if (b.rows.length) out.push(docxTable([{ label: 'Item', width: 30 }, { label: 'Value', width: 70 }], b.rows)); break;
      case 'table':
        if (b.title) out.push(docxPara(b.title, { bold: true }));
        if (b.rows.length) out.push(docxTable(b.columns.map((c) => ({ label: c.label, width: c.width })), b.rows, Number.isInteger(b.severityColumn) ? { severityColumn: b.severityColumn } : {}));
        else out.push(docxPara(b.empty ?? 'Nothing to show.', { style: 'note' }));
        if (b.total) out.push(docxPara(moreRows(b), { style: 'note' }));
        break;
      case 'bars':
        out.push(docxPara(b.title, { bold: true }));
        if (b.items.length) out.push(docxTable([{ label: 'Item', width: 60 }, { label: 'Count', width: 20 }], b.items.map((i) => [i.label, i.value])));
        else out.push(docxPara('Nothing to count.', { style: 'note' }));
        break;
      case 'callout':
        if (b.title) out.push(docxPara(b.title, { bold: true }));
        out.push(docxPara(b.text, { style: 'note' }));
        break;
      default: throw new Error(`documentDocx: unknown block type "${b.type}".`);
    }
  }
  return out;
}

/** The document as a .docx file (Buffer). */
export function documentDocx(doc, { generator, branding = activeBranding(), pageBreaks = 'sections', breakBefore = [], noBreakBefore = [], date } = {}) {
  const breaks = (s, i) => !noBreakBefore.includes(s.id) && (breakBefore.includes(s.id) || (pageBreaks === 'sections' && i > 0));
  const sections = doc.sections.map((s, i) => ({ heading: s.title, level: 1, blocks: docxBlocks(s.blocks), ...(breaks(s, i) ? { pageBreakBefore: true } : {}) }));
  if (doc.omitted?.length) sections.push({ heading: 'Sections left out', level: 1, blocks: [docxBullets(doc.omitted.map((o) => `${o.title}: ${o.reason}`))] });
  return buildDocx({
    title: doc.title, subtitle: doc.subtitle,
    meta: [...(doc.meta ?? []), ...(branding ? [['', GENERATED_WITH]] : []), ['Sensitivity', 'Describes infrastructure (names, addresses, configuration). Share it only with people who may see that.']],
    sections, generator, date, ...docxBranding(branding),
  });
}
