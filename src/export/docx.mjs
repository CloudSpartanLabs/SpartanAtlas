// Microsoft Word export: a real .docx document (Office Open XML WordprocessingML)
// written with Node built-ins only. Editable technical documentation with a title
// page, a table of contents field, real heading styles, tables that repeat their
// header row, page numbers in the footer and document properties.
//
// Two layers:
//   buildDocx(model)             a small document builder any report can use
//   documentModel(graph, inv)    the technical documentation of one graph, as a model
//
// Safety: every text is XML-escaped, characters XML 1.0 forbids are removed, and
// text passes through redact(). No hyperlink, field code, macro or external
// reference is ever made from inventory data: the only fields are the table of
// contents and the page numbers, whose instructions are fixed text in this file.
// Entry names in the package are fixed.

import { zipSync } from '../util/zip-write.mjs';
import { buildTables } from './tables.mjs';
import { cleanText } from './diagram-scene.mjs';
import { isChildRecord } from '../graph/child-records.mjs';
import { profileOf, defaultProfile, sectionKeys, sectionKey } from '../providers/registry.mjs';
import { activeBranding } from '../report/branding.mjs';

// ---------------------------------------------------------------- provider wording
// Every provider-specific word of this module comes from the provider profile of the
// graph. Column headings come from src/export/tables.mjs and are not repeated here.
function docxText(p) {
  const t = p.terms;
  return {
  documentTitle: `${t.titlePrefix} infrastructure documentation`,
  subtitle: 'Technical documentation written from a read-only inventory.',
  group: t.group,
  groups: t.groups,
  Groups: t.Groups,
  Group: `${t.group[0].toUpperCase()}${t.group.slice(1)}`,
  account: t.account,
  Accounts: t.Accounts,
  noGroup: `No ${t.group}`,
  hierarchyHeading: `${t.Accounts} and ${t.groups}`,
  reportedBy: p.text.reportedServices,
  roleHeading: 'Role assignments',
  roleIntro: 'Role assignments as read by discovery. A principal without a name was not resolved; that does not mean it no longer exists.',
  roleMissing: 'No role assignments are recorded in this inventory. "What was read" says whether they were requested and whether access was allowed.',
  costIntro: 'Cost for the period that discovery read. Amounts in different currencies are never added together.',
  // Keys of the tables built by src/export/tables.mjs that this document reads.
  tables: {
    summary: 'Summary', resources: 'Resources', findings: 'Findings', roles: 'Role assignments', network: 'Network',
    groups: t.Groups, accounts: t.Accounts, costTotals: 'Cost totals', costByService: 'Cost by service',
  },
  };
}
/** The wording for the default provider. A document is written with the wording of its own graph's provider. */
export const DOCX_PROVIDER_TEXT = docxText(defaultProfile());

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const BRAND = '1B2A44';
const SEVERITY_FILL = { high: 'F8D7DA', medium: 'FFE5CC', low: 'FFF4BF', info: 'E3EEFB' };

// A4 portrait, 2 cm margins, in twentieths of a point.
const PAGE_W = 11906;
const PAGE_H = 16838;
const MARGIN = 1134;
const CONTENT_W = PAGE_W - 2 * MARGIN;
/** Longest text kept in one table cell; longer text is cut and says so. */
export const MAX_DOCX_CELL_CHARS = 4000;
const CUT_NOTE = ' [...cut: see the Excel or JSON export for the full text]';

const esc = (value) => cleanText(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------------------------------------------------------------- blocks

/** A heading inside a section's blocks (the section's own heading is given on the section). */
export const heading = (text, level = 2) => ({ type: 'heading', text, level });
/** A paragraph. opts: { bold, italic, style } */
export const para = (text, opts = {}) => ({ type: 'para', text, ...opts });
/** A bullet list. */
export const bullets = (items) => ({ type: 'bullets', items });
/** A table. columns: [{ label, width? }] (width is a relative weight); rows: arrays of cell values. opts: { severityColumn } */
export const table = (columns, rows, opts = {}) => ({ type: 'table', columns, rows, ...opts });
/** A page break. */
export const pageBreak = () => ({ type: 'pageBreak' });

function runs(text, { bold = false, italic = false, color, size } = {}) {
  const rPr = `${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}${size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : ''}`;
  const pr = rPr ? `<w:rPr>${rPr}</w:rPr>` : '';
  return cleanText(text).split('\n').map((part, i) => (
    `<w:r>${pr}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(part)}</w:t></w:r>`
  )).join('');
}

const paragraph = (text, { style, ...run } = {}) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${runs(text, run)}</w:p>`;

function cellText(value) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value);
  if (text.length > MAX_DOCX_CELL_CHARS) text = text.slice(0, MAX_DOCX_CELL_CHARS - CUT_NOTE.length) + CUT_NOTE;
  return text;
}

function tableXml(block, brand = BRAND) {
  const columns = (block.columns ?? []).map((c) => (typeof c === 'string' ? { label: c } : c));
  if (!columns.length) return '';
  const rows = block.rows ?? [];
  // Column widths: the given weight, else from the longest content, kept within sensible bounds.
  const weights = columns.map((c, i) => {
    if (Number.isFinite(c.width) && c.width > 0) return c.width;
    const longest = rows.slice(0, 200).reduce((m, r) => Math.max(m, cellText(r?.[i]).length), String(c.label ?? '').length);
    return Math.min(40, Math.max(8, longest));
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.max(400, Math.floor((w / total) * CONTENT_W)));
  const cell = (text, w, { header = false, fill } = {}) => (
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${header ? `<w:shd w:val="clear" w:color="auto" w:fill="${brand}"/>` : fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>`
    + `<w:p><w:pPr><w:pStyle w:val="TableText"/></w:pPr>${runs(text, header ? { bold: true, color: 'FFFFFF' } : {})}</w:p></w:tc>`
  );
  const head = `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${columns.map((c, i) => cell(c.label ?? '', widths[i], { header: true })).join('')}</w:tr>`;
  const sev = Number.isInteger(block.severityColumn) ? block.severityColumn : -1;
  const body = rows.map((r) => (
    `<w:tr><w:trPr><w:cantSplit/></w:trPr>${columns.map((c, i) => {
      const text = cellText(r?.[i]);
      return cell(text, widths[i], { fill: i === sev ? SEVERITY_FILL[text.toLowerCase()] : undefined });
    }).join('')}</w:tr>`
  )).join('');
  return '<w:tbl>'
    + `<w:tblPr><w:tblStyle w:val="AtlasTable"/><w:tblW w:w="${CONTENT_W}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`
    + `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
    + head + body
    + '</w:tbl>'
    // Word needs a paragraph between two tables, and after a table at the end of the body.
    + '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>';
}

const PAGE_BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const headingStyle = (level) => `Heading${Math.min(3, Math.max(1, Math.floor(Number(level)) || 1))}`;

function blockXml(block, brand = BRAND) {
  if (!block) return '';
  if (typeof block === 'string') return paragraph(block);
  switch (block.type) {
    case 'heading': return paragraph(block.text, { style: headingStyle(block.level ?? 2) });
    case 'para': return paragraph(block.text, { style: block.style === 'note' ? 'Note' : undefined, bold: block.bold, italic: block.italic });
    case 'bullets': return (block.items ?? []).map((item) => paragraph(item, { style: 'ListBullet' })).join('');
    case 'table': return tableXml(block, brand);
    case 'pageBreak': return PAGE_BREAK;
    default: throw new Error(`buildDocx: unknown block type "${block.type}".`);
  }
}

// ---------------------------------------------------------------- fixed parts

function stylesXml(brand = BRAND) {
  const font = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>';
  const style = (id, name, { basedOn = 'Normal', next, pPr = '', rPr = '', type = 'paragraph', extra = '' } = {}) => (
    `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ''}${next ? `<w:next w:val="${next}"/>` : ''}<w:qFormat/>`
    + `${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${extra}</w:style>`
  );
  const headingOf = (n, size, before) => style(`Heading${n}`, `heading ${n}`, {
    next: 'Normal',
    pPr: `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/>`,
    rPr: `<w:b/><w:color w:val="${brand}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  });
  const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>`;
  return HEAD
    + `<w:styles xmlns:w="${W}">`
    + `<w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + style('Title', 'Title', { next: 'Normal', pPr: '<w:spacing w:before="2400" w:after="240"/>', rPr: `<w:b/><w:color w:val="${brand}"/><w:sz w:val="56"/><w:szCs w:val="56"/>` })
    + style('Subtitle', 'Subtitle', { next: 'Normal', pPr: '<w:spacing w:after="480"/>', rPr: '<w:color w:val="475569"/><w:sz w:val="28"/><w:szCs w:val="28"/>' })
    + headingOf(1, 32, 360) + headingOf(2, 26, 280) + headingOf(3, 23, 220)
    + style('TOCHeading', 'TOC Heading', { next: 'Normal', pPr: '<w:keepNext/><w:spacing w:before="240" w:after="160"/>', rPr: `<w:b/><w:color w:val="${brand}"/><w:sz w:val="32"/><w:szCs w:val="32"/>` })
    + style('TOC1', 'toc 1', { next: 'Normal', pPr: '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9638"/></w:tabs><w:spacing w:after="80"/>' })
    + style('TOC2', 'toc 2', { next: 'Normal', pPr: '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9638"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="240"/>' })
    + style('TOC3', 'toc 3', { next: 'Normal', pPr: '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9638"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="480"/>' })
    + style('Note', 'Note', { rPr: '<w:i/><w:color w:val="475569"/>' })
    + style('TableText', 'Table Text', { pPr: '<w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/>', rPr: '<w:sz w:val="17"/><w:szCs w:val="17"/>' })
    + style('ListBullet', 'List Bullet', { pPr: '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/><w:contextualSpacing/>' })
    + style('Footer', 'footer', { pPr: '<w:tabs><w:tab w:val="right" w:pos="9638"/></w:tabs><w:spacing w:after="0"/>', rPr: '<w:color w:val="64748B"/><w:sz w:val="16"/><w:szCs w:val="16"/>' })
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '<w:style w:type="table" w:styleId="AtlasTable"><w:name w:val="Atlas Table"/><w:basedOn w:val="TableNormal"/><w:qFormat/>'
    + `<w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
    + '</w:styles>';
}

const NUMBERING = `${HEAD}<w:numbering xmlns:w="${W}">`
  + '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>'
  + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="454" w:hanging="284"/></w:pPr></w:lvl>'
  + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

const SETTINGS = `${HEAD}<w:settings xmlns:w="${W}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

const field = (instruction, shown) => (
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
  + `<w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>`
  + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
  + `<w:r><w:t>${shown}</w:t></w:r>`
  + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
);

function footerXml(text) {
  return HEAD
    + `<w:ftr xmlns:w="${W}" xmlns:r="${R}"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>`
    + runs(text)
    + '<w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">Page </w:t></w:r>'
    + field('PAGE', '1')
    + '<w:r><w:t xml:space="preserve"> of </w:t></w:r>'
    + field('NUMPAGES', '1')
    + '</w:p></w:ftr>';
}

/** Pixel size of a PNG or JPEG, or null for anything else. */
function imageInfo(data) {
  if (!Buffer.isBuffer(data) || data.length < 24) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 0xff) return null;
      const marker = data[i + 1];
      const size = data.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { ext: 'jpeg', mime: 'image/jpeg', width: data.readUInt16BE(i + 7), height: data.readUInt16BE(i + 5) };
      i += 2 + size;
    }
  }
  return null;
}

function logoXml(info, widthPx) {
  const w = Math.min(widthPx ?? info.width, 480);
  const h = Math.round(info.height * (w / info.width));
  const cx = Math.round(w * 9525);
  const cy = Math.round(h * 9525);
  return '<w:p><w:r><w:drawing>'
    + `<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Logo" descr="Logo"/>`
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>'
    + '<pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

// ---------------------------------------------------------------- the builder

/**
 * Build a .docx document.
 * @param model.title, model.subtitle   shown on the title page; the title is also the document property
 * @param model.meta       [[label, value]] lines on the title page
 * @param model.sections   [{ heading, level = 1, pageBreakBefore?, blocks: [...] }] (blocks from heading, para, bullets, table, pageBreak; a string is a paragraph)
 * @param model.generator  the creator document property and the footer
 * @param model.logo       optional { data: Buffer (PNG or JPEG), width?: pixels } shown on the title page
 * @param model.date       optional creation time; left out by default so output is reproducible
 * @param model.organization, model.classification   optional branding: shown on the title page and in the footer, beside the generator
 * @param model.accent     optional colour of headings and table headers, six hex digits; anything else is ignored
 * @returns {Buffer}
 */
export function buildDocx({ title, subtitle, meta = [], sections = [], generator, logo, date, organization, classification, accent } = {}) {
  const docTitle = cleanText(title ?? 'SpartanAtlas document').replace(/\s+/g, ' ').trim() || 'SpartanAtlas document';
  const creator = cleanText(generator ?? 'SpartanAtlas').replace(/\s+/g, ' ').trim() || 'SpartanAtlas';
  const brand = /^#?[0-9a-fA-F]{6}$/.test(String(accent ?? '')) ? String(accent).replace('#', '').toUpperCase() : BRAND;
  const orgName = cleanText(organization ?? '').replace(/\s+/g, ' ').trim();
  const classLabel = cleanText(classification ?? '').replace(/\s+/g, ' ').trim();
  const logoInfo = logo?.data ? imageInfo(logo.data) : null;
  if (logo?.data && !logoInfo) throw new Error('buildDocx: the logo must be a PNG or JPEG image.');

  // Table of contents: a field Word and LibreOffice can update. Until it is updated it
  // shows the headings written here (page numbers come with the update).
  const tocEntries = [];
  const body = [];
  for (const s of sections) {
    if (!s) continue;
    const level = Math.min(3, Math.max(1, Math.floor(Number(s.level)) || 1));
    if (s.heading) {
      tocEntries.push({ text: s.heading, level });
      // pageBreakBefore: the heading starts a new page (a break paragraph before it could leave an empty page).
      body.push(s.pageBreakBefore ? `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/><w:pageBreakBefore/></w:pPr>${runs(s.heading)}</w:p>` : paragraph(s.heading, { style: `Heading${level}` }));
    }
    for (const b of s.blocks ?? []) {
      if (b && b.type === 'heading') tocEntries.push({ text: b.text, level: Math.min(3, Math.max(1, Math.floor(Number(b.level ?? 2)) || 2)) });
      body.push(blockXml(b, brand));
    }
  }
  const tocLine = (e) => `<w:p><w:pPr><w:pStyle w:val="TOC${e.level}"/></w:pPr>${runs(String(e.text).replace(/\n/g, ' '))}</w:p>`;
  const toc = paragraph('Contents', { style: 'TOCHeading' })
    + '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\u </w:instrText></w:r>'
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
    + tocEntries.map(tocLine).join('')
    + '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    + paragraph('To add page numbers to this table in Word: right-click it and choose Update Field.', { style: 'Note' });

  const cover = (logoInfo ? logoXml(logoInfo, logo.width) : '')
    + (orgName ? paragraph(orgName, { bold: true, size: 30 }) : '')
    + paragraph(docTitle, { style: 'Title' })
    + (subtitle ? paragraph(subtitle, { style: 'Subtitle' }) : '')
    + meta.filter((m) => m && m[1] !== undefined && m[1] !== null && m[1] !== '').map(([label, value]) => `<w:p>${runs(`${label}: `, { bold: true })}${runs(String(value))}</w:p>`).join('');

  const documentXml = HEAD
    + `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>`
    + cover + PAGE_BREAK + toc + PAGE_BREAK + body.join('')
    + `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/>`
    + `<w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="567" w:footer="567" w:gutter="0"/><w:titlePg/></w:sectPr>`
    + '</w:body></w:document>';

  const entries = [];
  const add = (name, data) => entries.push({ name, data });
  add('[Content_Types].xml', HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + (logoInfo ? `<Default Extension="${logoInfo.ext}" ContentType="${logoInfo.mime}"/>` : '')
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>');
  add('_rels/.rels', HEAD
    + `<Relationships xmlns="${PKG_REL}">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>');
  const stamp = date ? new Date(date) : null;
  const w3c = stamp && !Number.isNaN(stamp.getTime()) ? stamp.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  add('docProps/core.xml', HEAD
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${esc(docTitle)}</dc:title>`
    + (subtitle ? `<dc:subject>${esc(String(subtitle).replace(/\s+/g, ' '))}</dc:subject>` : '')
    + `<dc:creator>${esc(creator)}</dc:creator>`
    + `<cp:lastModifiedBy>${esc(creator)}</cp:lastModifiedBy>`
    + (w3c ? `<dcterms:created xsi:type="dcterms:W3CDTF">${w3c}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${w3c}</dcterms:modified>` : '')
    + '</cp:coreProperties>');
  add('docProps/app.xml', HEAD
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
    + `<Application>${esc(creator)}</Application><DocSecurity>0</DocSecurity>`
    + '</Properties>');
  add('word/document.xml', documentXml);
  add('word/_rels/document.xml.rels', HEAD
    + `<Relationships xmlns="${PKG_REL}">`
    + '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>'
    + '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
    + '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
    + (logoInfo ? `<Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.${logoInfo.ext}"/>` : '')
    + '</Relationships>');
  add('word/styles.xml', stylesXml(brand));
  add('word/settings.xml', SETTINGS);
  add('word/numbering.xml', NUMBERING);
  add('word/footer1.xml', footerXml([orgName, docTitle, classLabel, orgName || classLabel ? `Generated with ${creator}` : creator].filter(Boolean).join('  |  ')));
  if (logoInfo) add(`word/media/logo.${logoInfo.ext}`, logo.data);
  return zipSync(entries);
}

// ---------------------------------------------------------------- the documentation of a graph

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Columns of an export table, picked by key: [key, relative width]. The headings are the table's own. */
function pick(source, keys, opts = {}) {
  const wanted = keys.map(([key, width]) => ({ key, width, column: source.columns.find((c) => c.key === key) })).filter((k) => k.column);
  return table(
    wanted.map((k) => ({ label: k.column.label ?? k.key, width: k.width })),
    (opts.rows ?? source.rows).map((r) => wanted.map((k) => r[k.key])),
    opts.severityKey ? { severityColumn: wanted.findIndex((k) => k.key === opts.severityKey) } : {},
  );
}

/**
 * The technical documentation of a graph as a buildDocx model.
 * @param graph      a SpartanAtlas graph, already narrowed to what should be documented
 * @param inventory  the inventory it was built from
 * @param opts       { title?, generator?, profile? } (profile: optional provider profile; the graph's own when left out)
 * @returns {{ title, subtitle, meta, sections, generator }}
 */
export function documentModel(graph, inventory, { title, generator, profile: given } = {}) {
  const profile = profileOf(given ?? graph);
  const k = profile.keys;
  const T = docxText(profile);
  const docTitle = title ?? T.documentTitle;
  const tables = buildTables(graph, inventory, { generator, title: docTitle, profile });
  const byName = (name) => tables.find((t) => t.name === name);
  const summary = byName(T.tables.summary);
  const summaryRows = summary?.rows ?? [];
  const valueOf = (item) => summaryRows.find((r) => r.item === item)?.value;
  // "Discovery: <part>" rows, or one "Discovery" row for an inventory that does not record its parts.
  const coverage = summaryRows.filter((r) => /^Discovery(: |$)/.test(String(r.item)));
  const status = (key) => graph.discovery?.sections?.[key]?.status;
  const wasRead = (key) => ['ok', 'empty'].includes(status(key));
  const rolesRead = wasRead(sectionKey(profile, 'permissions'));
  const servicesRead = sectionKeys(profile, 'reported').every(wasRead);
  const scopeRows = summaryRows.filter((r) => /^Discovery scope: /.test(String(r.item)));
  const countRows = summaryRows.filter((r) => typeof r.value === 'number');
  const sections = [];

  sections.push({
    heading: 'About this document', level: 1,
    blocks: [
      para('This document describes infrastructure as it was recorded in one inventory file. It was written on this computer from that file; nothing was read from or changed in the cloud to write it.'),
      bullets([
        'It shows what the inventory holds. A resource, link or finding that discovery could not read is not in it, and "What was read" lists every part that was not read.',
        `"Reported" means a provider service said it (${T.reportedBy}). "Potential" means a setting was read; it may be intended.`,
        'A configured link is not proof that traffic can flow, and dependency statements are possible impact, not confirmed impact.',
        'Values that look like secrets are replaced with "[secret: value not shown]". The match is by name and shape, so read this document before you share it.',
      ]),
      ...(scopeRows.length ? [heading('Scope', 2), table([{ label: 'Item', width: 14 }, { label: 'Value', width: 30 }], scopeRows.map((r) => [String(r.item).replace(/^Discovery scope: /, ''), r.value]))] : []),
      ...(graph.selection ? [para(`This document covers a selection of the inventory: ${plural(graph.selection.resources ?? 0, 'resource')}${graph.selection.context ? `, plus ${plural(graph.selection.context, 'linked resource')} outside the selection that ${graph.selection.context === 1 ? 'is' : 'are'} named for context` : ''}.`, { style: 'note' })] : []),
      heading('Counts', 2),
      // A part that was not read has no count: 0 would read as "none".
      table([{ label: 'Item', width: 30 }, { label: 'Count', width: 10 }], countRows.map((r) => [r.item, r.item === 'Role assignments' && !rolesRead && r.value === 0 ? 'Not read' : r.value])),
      ...(servicesRead ? [] : [para(`The finding counts cover only what was read. Findings reported by ${T.reportedBy} are missing for every source that "What was read" does not list as read.`, { style: 'note' })]),
    ],
  });

  sections.push({
    heading: 'What was read', level: 1,
    blocks: [
      para('Each part of discovery and its result. A part that was denied, unavailable or not requested is not a clean result: its absence from this document says nothing about the infrastructure.'),
      coverage.length
        ? table([{ label: 'Part', width: 22 }, { label: 'Result', width: 30 }], coverage.map((r) => [String(r.item).replace(/^Discovery: /, ''), r.value]))
        : para('This inventory does not record which parts of discovery were read.', { style: 'note' }),
    ],
  });

  const accounts = byName(T.tables.accounts);
  const groups = byName(T.tables.groups);
  if (accounts || groups) {
    sections.push({
      heading: T.hierarchyHeading, level: 1,
      blocks: [
        ...(accounts ? [heading(T.Accounts, 2), pick(accounts, [['name', 18], ['id', 22], [k.containerPath, 18], [k.groups, 8], ['resources', 8]])] : []),
        ...(groups ? [heading(T.Groups, 2), pick(groups, [['name', 20], [k.account, 18], ['region', 10], ['resources', 8], ['tags', 20]])] : []),
      ],
    });
  }

  const resources = byName(T.tables.resources);
  if (resources) {
    // Child and instance records are parts of a resource. They sit in no group of their
    // own, so they are listed apart: never as resources of a group, and never as
    // "outside the selection" when nothing was selected.
    const childIds = new Map();
    const nodeById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
    for (const n of graph.nodes ?? []) if (n.status === 'resolved' && isChildRecord(n)) childIds.set(cleanText(n.nativeId ?? n.id).toLowerCase(), n);
    const childOf = (r) => childIds.get(String(r.resourceId ?? '').toLowerCase());
    const marked = (r) => String(r.inSelection ?? '').toLowerCase() !== 'no';
    // Whether a child record is in the selection is decided once, by childRecordScope() in
    // src/graph/child-records.mjs, and arrives here as the row's "In selection" value.
    const selected = marked;
    const inScope = resources.rows.filter((r) => selected(r) && !childOf(r));
    const childRows = resources.rows.filter((r) => selected(r) && childOf(r));
    const context = resources.rows.length - inScope.length - childRows.length;
    // One block per group of one account: two accounts may each hold a group of the same name.
    const byGroup = new Map();
    for (const r of inScope) {
      const key = `${String(r[k.accountId] ?? '').toLowerCase()}\u0000${String(r[k.group] ?? '').toLowerCase()}`;
      if (!byGroup.has(key)) byGroup.set(key, { name: r[k.group] || T.noGroup, account: r[k.account] || r[k.accountId] || '', rows: [] });
      byGroup.get(key).rows.push(r);
    }
    const blocks = [para(`One table per ${T.group}. The full properties of every resource are in the details report; every column is in the Excel export.`)];
    if (context) blocks.push(para(`${plural(context, 'linked resource')} outside the selection ${context === 1 ? 'is' : 'are'} not listed here.`, { style: 'note' }));
    if (childRows.length) blocks.push(para(`${plural(childRows.length, 'child or instance record')} (a part of another resource, not a resource deployed by itself) ${childRows.length === 1 ? 'is' : 'are'} listed at the end of this section and ${childRows.length === 1 ? 'is' : 'are'} not counted as ${childRows.length === 1 ? 'a resource' : 'resources'}.`, { style: 'note' }));
    const blocksInOrder = [...byGroup.values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.account.localeCompare(b.account, 'en'));
    for (const { name, account, rows } of blocksInOrder) {
      // A name used in more than one account carries the account in its heading, so the contents list tells them apart.
      const shared = blocksInOrder.filter((b) => b.name.toLowerCase() === name.toLowerCase()).length > 1;
      blocks.push(heading(`${name}${shared && account ? `, ${account}` : ''} (${plural(rows.length, 'resource')})`, 2));
      if (account) blocks.push(para(`${T.account[0].toUpperCase()}${T.account.slice(1)}: ${account}`));
      blocks.push(pick(resources, [['name', 20], ['type', 16], ['region', 9], ['size', 11], ['privateIp', 11], ['publicIp', 11], ['address', 12], ['findings', 7]], { rows }));
    }
    if (childRows.length) {
      blocks.push(heading(`Child and instance records (${childRows.length})`, 2));
      blocks.push(para('Each record is a part of the resource named in "Belongs to". A record whose resource is not in this inventory shows no resource there.'));
      blocks.push(table(
        [{ label: 'Name', width: 30 }, { label: 'Type', width: 24 }, { label: 'Belongs to', width: 30 }, { label: T.Group, width: 16 }],
        childRows.map((r) => { const owner = nodeById.get(childOf(r).details?.childOf); return [r.name, r.type, owner ? cleanText(owner.name) : '', r[k.group] || (owner ? cleanText(owner.scope?.group ?? '') : '')]; }),
      ));
    }
    sections.push({ heading: 'Resource inventory', level: 1, blocks });
  }

  const network = byName(T.tables.network);
  if (network) {
    sections.push({
      heading: 'Network summary', level: 1,
      blocks: [
        para('Networks, subnets and what is connected to them, as configured. Configured connectivity is not verified reachability.'),
        pick(network, [['item', 10], ['virtualNetwork', 14], ['subnet', 12], ['resource', 14], ['address', 13], ['networkSecurityGroup', 12], ['routeTable', 10], ['peeredWith', 12]]),
      ],
    });
  }

  const findings = byName(T.tables.findings);
  sections.push({
    heading: 'Findings', level: 1,
    blocks: findings ? [
      para(`${plural(findings.rows.length, 'finding')}, most severe first. "Reported" findings come from ${T.reportedBy}; "potential" findings are read from configuration and may be intended.`),
      pick(findings, [['severity', 8], ['certainty', 9], ['source', 11], ['title', 24], ['resourceName', 14], ['detail', 30]], { severityKey: 'severity' }),
    ] : [
      para('No findings are recorded in this inventory. That is not the same as a clean result: "What was read" says which sources of findings were read.', { style: 'note' }),
    ],
  });

  const roles = byName(T.tables.roles);
  sections.push({
    heading: T.roleHeading, level: 1,
    blocks: roles ? [
      para(T.roleIntro),
      pick(roles, [['principalName', 16], ['principalType', 11], ['principalId', 18], ['role', 14], ['scopeKind', 10], ['scopeName', 16]]),
    ] : [para(T.roleMissing, { style: 'note' })],
  });

  const costTotals = byName(T.tables.costTotals);
  const costByService = byName(T.tables.costByService);
  if (costTotals || costByService) {
    sections.push({
      heading: 'Cost summary', level: 1,
      blocks: [
        para(T.costIntro),
        ...(valueOf('Cost period') ? [para(`Period: ${valueOf('Cost period')}`)] : []),
        ...(costTotals ? [heading('Totals', 2), pick(costTotals, [['scope', 20], ['currency', 7], ['total', 10], ['basis', 10], ['matched', 12], ['unmatched', 12], ['potentialSaving', 12]])] : []),
        ...(costByService ? [heading('By service', 2), pick(costByService, [['service', 24], ['currency', 8], ['amount', 10], ['resources', 10]])] : []),
        para('A potential saving is the cost of resources that look unused. It is an upper bound read from configuration, not a confirmed saving.', { style: 'note' }),
      ],
    });
  }

  const retrieved = valueOf('Inventory retrieved at');
  return {
    title: docTitle,
    subtitle: T.subtitle,
    meta: [
      ['Inventory retrieved at', retrieved],
      ['Source', valueOf('Source')],
      ['Resources', valueOf('Resources')],
      ['Generated by', generator],
      ['Sensitivity', 'Describes infrastructure (names, addresses, configuration). Share it only with people who may see that.'],
    ],
    sections,
    generator,
  };
}

/** The technical documentation of a graph as a .docx file. */
export function toDocx(graph, inventory, opts = {}) {
  return buildDocx({ ...documentModel(graph, inventory, opts), date: opts.date, logo: opts.logo, ...docxBranding(opts.branding ?? activeBranding(), opts.logo) });
}

/**
 * Branding as buildDocx options. A Word document embeds PNG and JPEG only, so another
 * kind of logo is left out; the accent is used only where it stays readable on white.
 */
export function docxBranding(branding, logo) {
  if (!branding) return {};
  const usable = branding.logo && (branding.logo.type === 'png' || branding.logo.type === 'jpeg');
  return {
    organization: branding.organization ?? undefined,
    classification: branding.classification ?? undefined,
    accent: branding.accent?.forLight ?? undefined,
    ...(logo || !usable ? {} : { logo: { data: branding.logo.bytes, width: Math.min(branding.logo.width ?? 200, 220) } }),
  };
}
