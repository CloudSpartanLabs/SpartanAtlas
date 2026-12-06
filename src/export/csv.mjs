// CSV export: one file per table (see src/export/tables.mjs).
//
// RFC 4180: CRLF line ends, fields holding a comma, quote, CR or LF are quoted, and
// quotes are doubled. Files start with a UTF-8 byte order mark so Excel reads
// accented names correctly.
//
// Spreadsheet-formula guard: a spreadsheet treats a cell that starts with = + - @
// (or a tab or carriage return) as a formula. Resource names and tags come from the
// cloud account, so a text cell that starts that way gets a leading apostrophe and
// is shown as text. Real numbers are written as numbers and are not touched.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tableSlug } from './tables.mjs';

export const CSV_BOM = '﻿';
// Space or a line break before the sign counts too: some spreadsheets trim a cell before they read it.
const FORMULA_START = /^(?:[\t\r]|\s*[=+\-@])/;
// The characters the Excel export removes because XML 1.0 cannot hold them: control
// characters (tab, line feed and carriage return stay), U+FFFE, U+FFFF and lone
// surrogates. A CSV file can hold them, but spreadsheets and parsers cut the cell or
// the file at a NUL, so both exports drop the same set.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function cell(value) {
  if (value === null || value === undefined) return '';
  let text;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    text = String(value);
  } else if (typeof value === 'boolean') {
    text = value ? 'yes' : 'no';
  } else {
    text = (value instanceof Date ? value.toISOString() : String(value)).replace(UNSAFE_CHARS, '');
    if (FORMULA_START.test(text)) text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One table as CSV text (with BOM, header row from the column labels, CRLF line ends). */
export function toCsv(table) {
  const columns = table?.columns ?? [];
  const lines = [columns.map((c) => cell(c.label ?? c.key)).join(',')];
  for (const row of table?.rows ?? []) lines.push(columns.map((c) => cell(row?.[c.key])).join(','));
  return CSV_BOM + lines.map((l) => `${l}\r\n`).join('');
}

/**
 * Write one CSV file per table into `dir` (created if missing).
 * @returns {string[]} the paths written, in table order
 */
export function writeCsvSet(dir, tables, { prefix = 'spartanatlas' } = {}) {
  mkdirSync(dir, { recursive: true });
  const used = new Set();
  const paths = [];
  for (const table of tables) {
    const base = tableSlug(table.name);
    let slug = base;
    for (let i = 2; used.has(slug); i++) slug = `${base}-${i}`;
    used.add(slug);
    // The prefix is used as given, apart from characters no file name may hold.
    const safePrefix = String(prefix ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[-. ]+|[-. ]+$/g, '');
    const path = join(dir, `${safePrefix ? `${safePrefix}-` : ''}${slug}.csv`);
    writeFileSync(path, toCsv(table), 'utf8');
    paths.push(path);
  }
  return paths;
}
