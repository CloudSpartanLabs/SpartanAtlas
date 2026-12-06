// Markdown export of the documentation: GitHub-flavoured Markdown from the block
// model that src/report/sections.mjs builds.
//
// Safety: every text of the model is data, never markup.
//   - characters that start Markdown or HTML constructs are escaped, and "<", ">" and
//     "&" are written as entities, so no raw HTML from inventory data reaches the file
//   - a line break inside a value becomes a space: a value cannot start a new block,
//     a heading or a table row
//   - in a table cell "|" is escaped, also inside a code span
//   - a value that looks like an address is written as a code span, so no viewer turns
//     it into a link; the fence is longer than any run of backticks in the value
//   - no link, image or HTML element is ever written from inventory data

import { redact } from '../report/facts.mjs';
import { GENERATED_WITH, DEFAULT_CLASSIFICATION } from '../report/branding.mjs';

const clean = (v) => String(v ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u2028\u2029]/g, ' ')
  .replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();

/** A code span that cannot be closed early by backticks in the text. */
export function mdCode(value, { cell = false } = {}) {
  let text = clean(value);
  if (text === '') return '';
  if (cell) text = text.replace(/\|/g, '\\|');
  const longest = (text.match(/`+/g) ?? []).reduce((m, run) => Math.max(m, run.length), 0);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || text.startsWith(' ') || text.endsWith(' ') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

// What a viewer could turn into a link on its own: an address, a host that starts with www, a mail address, a scheme.
const LINKISH = /:\/\/|www\.|@|\b(?:mailto|xmpp|javascript|vbscript|data|file|tel|sms):/i;

/**
 * Plain text as Markdown text. `cell` escapes for a table cell; `start` escapes what
 * would begin a block when the text opens a line.
 */
export function mdText(value, { cell = false, start = false } = {}) {
  const text = clean(value);
  if (text === '') return '';
  if (LINKISH.test(text)) return mdCode(text, { cell });
  let out = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/([\\`*_[\]~|])/g, '\\$1');
  if (start) out = out.replace(/^([-+=#])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2');
  return out;
}

function mdTable(columns, rows, { mono = [] } = {}) {
  if (!columns.length) return '';
  const head = `| ${columns.map((c) => mdText(c, { cell: true }) || ' ').join(' | ')} |`;
  const rule = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${columns.map((_, i) => (mono[i] ? mdCode(r[i], { cell: true }) : mdText(r[i], { cell: true })) || ' ').join(' | ')} |`);
  return [head, rule, ...body].join('\n');
}

function treeLines(items, depth = 0) {
  return (items ?? []).flatMap((i) => [`${'  '.repeat(depth)}- ${i.kind ? `**${mdText(i.kind)}** ` : ''}${mdText(i.label)}${i.note ? ` (${mdText(i.note)})` : ''}`, ...treeLines(i.children, depth + 1)]);
}

function blockMd(b) {
  switch (b.type) {
    case 'heading': return `${b.level >= 3 ? '####' : '###'} ${mdText(b.text)}`;
    case 'para': return b.style === 'note' ? `*${mdText(b.text)}*` : mdText(b.text, { start: true });
    case 'list': return b.items.map((x) => `- ${mdText(x)}`).join('\n');
    case 'tree': return treeLines(b.items).join('\n');
    case 'facts': return b.rows.length ? mdTable(['Item', 'Value'], b.rows) : '';
    case 'table': {
      const parts = [];
      if (b.title) parts.push(`**${mdText(b.title)}**`);
      parts.push(b.rows.length ? mdTable(b.columns.map((c) => c.label), b.rows, { mono: b.columns.map((c) => Boolean(c.mono)) }) : `*${mdText(b.empty ?? 'Nothing to show.')}*`);
      if (b.total) parts.push(`*Showing the first ${b.rows.length} of ${b.total} rows. The Excel and CSV exports list every row.*`);
      return parts.join('\n\n');
    }
    case 'bars': return [`**${mdText(b.title)}**`, b.items.length ? mdTable(['Item', 'Count'], b.items.map((i) => [i.label, i.value])) : '*Nothing to count.*'].join('\n\n');
    case 'callout': return `> ${b.tone === 'warn' ? '**Note.** ' : ''}${b.title ? `**${mdText(b.title)}${/[.!?]$/.test(b.title) ? '' : '.'}** ` : ''}${mdText(b.text)}`;
    default: throw new Error(`documentMarkdown: unknown block type "${b.type}".`);
  }
}

/**
 * The document as GitHub-flavoured Markdown.
 * @param o.branding  { organization, classification } shown in the header beside the generator line
 */
export function documentMarkdown(doc, { generator, branding = null } = {}) {
  const safe = (v) => String(redact(String(v ?? '')).value);
  const out = [];
  out.push(`# ${mdText(safe(doc.title))}`);
  if (doc.subtitle) out.push(`*${mdText(doc.subtitle)}*`);
  const header = [
    ...(branding?.organization ? [['Organisation', branding.organization]] : []),
    ['Classification', branding?.classification || DEFAULT_CLASSIFICATION],
    ...(doc.meta ?? []).filter((m) => m && m[1] !== undefined && m[1] !== null && m[1] !== ''),
  ];
  out.push(mdTable(['Item', 'Value'], header));
  out.push(`*${branding?.organization || branding?.classification ? `${GENERATED_WITH}${generator ? ` (${mdText(generator)})` : ''}` : `Generated by ${mdText(generator ?? 'SpartanAtlas')}`}. Read-only: nothing here was changed in the environment it describes. Values that look like secrets are replaced and not shown.*`);
  out.push('## Contents');
  out.push(doc.sections.map((s, i) => `${i + 1}. ${mdText(s.title)}`).join('\n'));
  if (doc.omitted?.length) out.push(`*Left out: ${doc.omitted.map((o) => `${mdText(o.title)} (${mdText(o.reason)})`).join('; ')}.*`);
  for (const s of doc.sections) {
    out.push(`## ${mdText(s.title)}`);
    for (const b of s.blocks) { const text = blockMd(b); if (text) out.push(text); }
  }
  return `${out.filter(Boolean).join('\n\n')}\n`;
}
