// Excel export: a real .xlsx workbook (OOXML SpreadsheetML) written with Node
// built-ins only. One worksheet per table from src/export/tables.mjs.
//
// Safety: every text cell is a shared string (type "s"). No cell is ever written
// with a formula element, so text that begins with = + - @ stays text. Text is
// XML-escaped and characters that XML 1.0 forbids are removed.

import { zipSync } from '../util/zip-write.mjs';

// Header colour: the report's brand colour (--brand-2 in src/report/details-page.mjs).
const HEADER_FILL = 'FF1B2A44';
const SEVERITY_FILL = { high: 'FFF8D7DA', medium: 'FFFFE5CC', low: 'FFFFF4BF', info: 'FFE3EEFB' };
const SEVERITY_KEYS = new Set(['severity', 'highestSeverity']);

export const MAX_CELL_CHARS = 32767;
const TRUNCATED_NOTE = '… [truncated: longer than a spreadsheet cell can hold]';
const MAX_ROWS = 1048576;
const MAX_COLS = 16384;
const WRAP_AT = 60;      // characters; longer cells wrap
const MAX_WIDTH = 70;    // characters
const MIN_WIDTH = 8;

// Styles (cellXfs indexes).
const XF = { plain: 0, header: 1, wrap: 2, high: 3, medium: 4, low: 5, info: 6 };

/** Remove what XML 1.0 cannot hold: control characters, lone surrogates, U+FFFE/U+FFFF. */
export function xmlSafe(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

const esc = (value) => xmlSafe(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Excel reads "_x0041_" inside a string as an escaped character. Escape the
// underscore so such text is shown as written.
const cellText = (value) => {
  let text = xmlSafe(value);
  if (text.length > MAX_CELL_CHARS) text = text.slice(0, MAX_CELL_CHARS - TRUNCATED_NOTE.length) + TRUNCATED_NOTE;
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_');
};

function columnName(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** Legal, unique worksheet names (at most 31 characters, none of [ ] : * ? / \). */
export function sheetNames(names) {
  const used = new Set();
  return names.map((name, i) => {
    let base = xmlSafe(name).replace(/[[\]:*?/\\\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim();
    if (!base) base = `Sheet ${i + 1}`;
    if (base.toLowerCase() === 'history') base = 'History sheet'; // reserved by Excel
    base = base.slice(0, 31).trim();
    let candidate = base;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      candidate = base.slice(0, 31 - suffix.length).trim() + suffix;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function sheetXml(table, strings) {
  const columns = table.columns ?? [];
  const rows = table.rows ?? [];
  if (rows.length + 1 > MAX_ROWS) throw new Error(`The table "${table.name}" has ${rows.length} rows, more than a worksheet can hold (1,048,575). Nothing was cut and no workbook was written. Use --format csv, which has no row limit, or narrow the export with --account, --group, --resource or --tag.`);
  if (columns.length > MAX_COLS) throw new Error(`The table "${table.name}" has ${columns.length} columns, more than a worksheet can hold (16,384).`);
  const widths = columns.map((c) => Math.min(String(c.label ?? c.key).length + 4, MAX_WIDTH));
  const out = [];

  const stringCell = (ref, text, style) => `<c r="${ref}" t="s"${style ? ` s="${style}"` : ''}><v>${strings.index(text)}</v></c>`;
  out.push(`<row r="1">${columns.map((c, i) => stringCell(`${columnName(i)}1`, cellText(c.label ?? c.key), XF.header)).join('')}</row>`);

  rows.forEach((row, r) => {
    const cells = [];
    columns.forEach((c, i) => {
      let v = row?.[c.key];
      if (v === null || v === undefined || v === '') return;
      const ref = `${columnName(i)}${r + 2}`;
      if (isNumber(v)) {
        widths[i] = Math.max(widths[i], String(v).length + 2);
        cells.push(`<c r="${ref}"><v>${v}</v></c>`);
        return;
      }
      if (typeof v === 'boolean') v = v ? 'yes' : 'no';
      else if (v instanceof Date) v = Number.isNaN(v.getTime()) ? '' : v.toISOString();
      const text = cellText(v);
      if (text === '') return;
      const longest = text.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
      widths[i] = Math.max(widths[i], Math.min(longest + 2, MAX_WIDTH));
      let style = longest > WRAP_AT || text.includes('\n') ? XF.wrap : XF.plain;
      if (SEVERITY_KEYS.has(c.key) && XF[text.toLowerCase()] && SEVERITY_FILL[text.toLowerCase()]) style = XF[text.toLowerCase()];
      cells.push(stringCell(ref, text, style));
    });
    out.push(cells.length ? `<row r="${r + 2}">${cells.join('')}</row>` : `<row r="${r + 2}"/>`);
  });

  const lastCol = columnName(Math.max(columns.length, 1) - 1);
  const lastRow = rows.length + 1;
  const range = `A1:${lastCol}${lastRow}`;
  const cols = columns.map((c, i) => {
    const w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, isNumber(c.width) ? Math.max(c.width, Math.min(widths[i], c.width * 1.5)) : widths[i]));
    return `<col min="${i + 1}" max="${i + 1}" width="${Math.round(w * 100) / 100}" customWidth="1"/>`;
  }).join('');
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<dimension ref="${range}"/>`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + (cols ? `<cols>${cols}</cols>` : '')
    + `<sheetData>${out.join('')}</sheetData>`
    + (columns.length ? `<autoFilter ref="${range}"/>` : '')
    + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
    + '</worksheet>';
  return { xml, range, lastCol, lastRow, filtered: columns.length > 0 };
}

function stylesXml() {
  const fill = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const severity = ['high', 'medium', 'low', 'info'];
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2">'
    + '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>'
    + '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>'
    + '</fonts>'
    + `<fills count="${3 + severity.length}">`
    + '<fill><patternFill patternType="none"/></fill>'
    + '<fill><patternFill patternType="gray125"/></fill>'
    + fill(HEADER_FILL)
    + severity.map((s) => fill(SEVERITY_FILL[s])).join('')
    + '</fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${3 + severity.length}">`
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>'
    + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
    + severity.map((s, i) => `<xf numFmtId="0" fontId="0" fillId="${3 + i}" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment vertical="top"/></xf>`).join('')
    + '</cellXfs>'
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>'
    + '</styleSheet>';
}

/**
 * Write tables as an .xlsx workbook.
 * @param tables  from buildTables(); the Summary table is placed first
 * @param opts    { title, generator, date? } (date: optional creation time; left out by default so output is reproducible)
 * @returns {Buffer}
 */
export function writeXlsx(tables, { title, generator, date } = {}) {
  const list = [...(tables ?? [])];
  const summary = list.findIndex((t) => t?.name === 'Summary');
  if (summary > 0) list.unshift(...list.splice(summary, 1));
  if (list.length === 0) list.push({ name: 'Export', columns: [{ key: 'note', label: 'Note' }], rows: [{ note: 'Nothing to export.' }] });
  const names = sheetNames(list.map((t) => t.name));
  const creator = xmlSafe(generator ?? 'SpartanAtlas') || 'SpartanAtlas';
  const docTitle = xmlSafe(title ?? 'SpartanAtlas export');

  const strings = {
    map: new Map(), list: [], count: 0,
    index(text) {
      this.count++;
      let i = this.map.get(text);
      if (i === undefined) { i = this.list.length; this.map.set(text, i); this.list.push(text); }
      return i;
    },
  };
  const sheets = list.map((t) => sheetXml(t, strings));

  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const entries = [];
  const add = (name, data) => entries.push({ name, data });

  add('[Content_Types].xml', HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>');

  add('_rels/.rels', HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>');

  const stamp = date ? new Date(date) : null;
  const w3c = stamp && !Number.isNaN(stamp.getTime()) ? stamp.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  add('docProps/core.xml', HEAD
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${esc(docTitle)}</dc:title>`
    + `<dc:creator>${esc(creator)}</dc:creator>`
    + `<cp:lastModifiedBy>${esc(creator)}</cp:lastModifiedBy>`
    + (w3c ? `<dcterms:created xsi:type="dcterms:W3CDTF">${w3c}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${w3c}</dcterms:modified>` : '')
    + '</cp:coreProperties>');

  add('docProps/app.xml', HEAD
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + `<Application>${esc(creator)}</Application>`
    + '<DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop>'
    + `<HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant></vt:vector></HeadingPairs>`
    + `<TitlesOfParts><vt:vector size="${names.length}" baseType="lpstr">${names.map((n) => `<vt:lpstr>${esc(n)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts>`
    + '</Properties>');

  const quoted = (n) => `'${n.replace(/'/g, "''")}'`;
  const filterNames = sheets.map((s, i) => (s.filtered
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(`${quoted(names[i])}!$A$1:$${s.lastCol}$${s.lastRow}`)}</definedName>`
    : '')).join('');
  add('xl/workbook.xml', HEAD
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000"/></bookViews>'
    + `<sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
    + (filterNames ? `<definedNames>${filterNames}</definedNames>` : '')
    + '</workbook>');

  add('xl/_rels/workbook.xml.rels', HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + names.map((n, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + `<Relationship Id="rId${names.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
    + '</Relationships>');

  add('xl/styles.xml', stylesXml());

  add('xl/sharedStrings.xml', HEAD
    + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.count}" uniqueCount="${strings.list.length}">`
    + strings.list.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')
    + '</sst>');

  sheets.forEach((s, i) => add(`xl/worksheets/sheet${i + 1}.xml`, s.xml));
  return zipSync(entries);
}
