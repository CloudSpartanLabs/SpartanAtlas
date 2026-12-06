// Structured logging for unattended commands (`run`, `serve`) and the stable error
// codes they report.
//
// A log line says what happened, never what the inventory holds: no resource
// properties, no tokens, no secrets. Every line passes through sanitize() below,
// which keeps numbers, booleans and short strings, replaces anything that looks
// like a secret (redact() and redactText() from the reports), drops inventory-shaped
// content outright and cuts long text.

import { appendFileSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { redact, redactText, SECRET_MARK } from '../report/facts.mjs';
import { defaultProfile } from '../providers/registry.mjs';

export const LOG_FORMATS = ['text', 'json'];
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

/**
 * Stable error codes. A code never changes meaning between releases; new ones are
 * added at the end of their group. docs/automation.md lists them for operators.
 */
export const ERROR_CODES = {
  SA_USAGE: 'The command line is incomplete or has an option that does not apply.',
  SA_CONFIG_NOT_FOUND: 'The configuration file was not found.',
  SA_CONFIG_INVALID: 'The configuration file is not valid JSON or breaks the spartanatlas.config/v1 rules.',
  SA_CONFIG_SECRET: 'The configuration file holds a key or value that looks like a credential. Credentials never belong in it.',
  SA_CONFIG_EXISTS: 'config init would overwrite an existing file.',
  SA_PROFILE_UNKNOWN: 'The named profile is not in the configuration.',
  SA_INVENTORY_NOT_FOUND: 'The inventory file or folder was not found, or the folder holds no inventory.',
  SA_INVENTORY_INVALID: 'The inventory could not be read as a SpartanAtlas inventory.',
  SA_INVENTORY_EMPTY: 'The inventory lists no resources, so there is nothing to produce.',
  SA_SELECTION_EMPTY: `The selection (${defaultProfile().terms.account}, ${defaultProfile().terms.group}, resource or tags) matches nothing in the inventory.`,
  SA_OUTPUT_UNWRITABLE: 'The output folder or the log file could not be written.',
  SA_STEP_FAILED: 'A pipeline step ended with an error. The other steps still ran.',
  SA_STEP_TIMEOUT: 'A pipeline step ran longer than its time limit and was stopped.',
  SA_PDF_UNAVAILABLE: 'A report was written as HTML but could not be printed to PDF (no local Chrome, Edge or Chromium, or printing failed).',
  SA_DOCUMENT_INVALID: 'A configured document could not be started: its template, its sections or the rule file cannot be used.',
  SA_DOCUMENT_FAILED: 'A configured document was not written, or not in every format asked for.',
  SA_RULES_INVALID: 'The rule file with your own rules cannot be used.',
  SA_BRANDING_UNUSABLE: 'The logo named in the configuration cannot be used, so the outputs were written without it.',
  SA_SNAPSHOT_UNAVAILABLE: 'A snapshot store is configured but the snapshot feature is not available in this copy.',
  SA_SNAPSHOT_PARTIAL: 'The snapshot was saved, but the resource list of this inventory is partial: a resource that is missing was not read.',
  SA_SNAPSHOT_LOCKED: 'Another SpartanAtlas command was writing to the snapshot store, so no snapshot was saved. Run again later.',
  SA_SNAPSHOT_FAILED: 'The snapshot could not be saved or compared.',
  SA_RETENTION_FAILED: 'Old runs could not be removed.',
  SA_API_HOST_REFUSED: 'serve was asked to listen on an address other than this computer without --allow-remote.',
  SA_API_TOKEN_WEAK: 'SPARTANATLAS_API_TOKEN is too short or has characters that cannot be sent in a header.',
  SA_API_LISTEN_FAILED: 'serve could not listen on the address or port.',
  SA_API_REQUEST_FAILED: 'A request to the local API failed inside the server.',
  SA_INTERNAL: 'An unexpected error. Please report it with the message, using fictional data.',
};

/** An error that carries a stable code and the exit code the command should end with. */
export class AutomationError extends Error {
  constructor(code, message, { exitCode = 1, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AutomationError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

const MAX_TEXT = 300;
const MAX_ITEMS = 50;
const MAX_DEPTH = 4;
// Keys whose content is inventory data by nature. They are never logged, whatever they hold.
const INVENTORY_KEYS = /^(properties|resources|resource|inventory|graph|nodes|edges|details|tags|record|records|evidence|value|values|body|headers|authorization|cookie|query|token)$/i;
export const OMITTED = '[not logged]';

const cut = (s) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}… (${s.length} characters)` : s);
// Control characters would let a value forge a second log line or move the cursor.
const oneLine = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

/** Free text made safe for a log line: one line, secrets replaced, cut to a fixed length. */
export function safeText(text) {
  if (text === null || text === undefined) return '';
  const s = oneLine(String(text));
  return cut(redactText(s) ?? '');
}

/** Data made safe for a log line. See the note at the top of this file. */
export function sanitize(data) {
  if (data === null || data === undefined) return undefined;
  const walk = (v, depth) => {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'string') return safeText(v);
    if (typeof v !== 'object') return undefined;
    if (depth >= MAX_DEPTH) return OMITTED;
    if (Array.isArray(v)) {
      const out = v.slice(0, MAX_ITEMS).map((x) => walk(x, depth + 1));
      if (v.length > MAX_ITEMS) out.push('… more');
      return out;
    }
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, MAX_ITEMS)) {
      out[safeText(k)] = INVENTORY_KEYS.test(k) ? OMITTED : walk(x, depth + 1);
    }
    return out;
  };
  // Dates and errors become plain values first, so that redact() can read them.
  const plain = (v, depth) => {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
    if (v instanceof Error) return { name: v.name, ...(v.code ? { code: String(v.code) } : {}), message: String(v.message) };
    if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return v;
    if (Array.isArray(v)) return v.slice(0, MAX_ITEMS + 1).map((x) => plain(x, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, INVENTORY_KEYS.test(k) ? OMITTED : plain(x, depth + 1)]));
  };
  // redact() before cutting: it sees the original key names and values.
  let clean;
  try { clean = redact(plain(data, 0)).value; } catch { return { note: OMITTED }; }
  return walk(clean, 0);
}

const textValue = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return /[\s"=]/.test(s) ? JSON.stringify(s) : s;
};

/** One entry as a text line: `2026-12-05T06:15:00.000Z INFO  [step] message key=value`. */
export function formatText(entry) {
  const data = entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)
    ? Object.entries(entry.data).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${textValue(v)}`).join(' ')
    : (entry.data !== undefined ? textValue(entry.data) : '');
  return `${entry.time} ${entry.level.toUpperCase().padEnd(5)} [${entry.step}] ${entry.message}${data ? ` ${data}` : ''}`;
}

/**
 * @param {object} opts
 *   format  'text' (default) or 'json' (one JSON object per line: time, level, step, message, data)
 *   file    also append every line to this file (created with owner-only access where the system supports it)
 *   stream  where lines go besides the file; default process.stdout. Pass null for file only.
 *   level   least severe level to write; default 'info'
 *   now     clock, for tests
 *   keep    how many of the newest entries stay in `entries` (default KEPT_ENTRIES); the
 *           stream and the file receive every line whatever this is
 * @returns {{ debug, info, warn, error, log, entries: object[], format: string, file: string|null }}
 */
/** The newest entries a logger keeps in memory. Every line still goes to the stream and the file. */
export const KEPT_ENTRIES = 1000;

export function createLogger({ format = 'text', file = null, stream = process.stdout, level = 'info', now = () => new Date(), keep = KEPT_ENTRIES } = {}) {
  if (!LOG_FORMATS.includes(format)) throw new AutomationError('SA_USAGE', `--log-format must be one of: ${LOG_FORMATS.join(', ')}.`, { exitCode: 2 });
  const min = Math.max(0, LOG_LEVELS.indexOf(level));
  let path = null;
  if (file) {
    path = resolve(file);
    try {
      mkdirSync(dirname(path), { recursive: true });
      // Create with owner-only access; an existing file keeps the access it has.
      closeSync(openSync(path, 'a', 0o600));
    } catch (err) {
      throw new AutomationError('SA_OUTPUT_UNWRITABLE', `The log file ${file} cannot be written: ${err.code ?? err.message}.`, { exitCode: 2 });
    }
  }
  const entries = [];
  const limit = Number.isInteger(keep) && keep >= 0 ? keep : KEPT_ENTRIES;
  const log = (lvl, step, message, data) => {
    if (LOG_LEVELS.indexOf(lvl) < min) return null;
    const entry = { time: now().toISOString(), level: lvl, step: safeText(step) || 'run', message: safeText(message) };
    const clean = sanitize(data);
    if (clean !== undefined) entry.data = clean;
    entries.push(entry);
    // A ring: a command that runs for days (serve) must not grow with what it logs.
    if (entries.length > limit) entries.splice(0, entries.length - limit);
    const line = (format === 'json' ? JSON.stringify(entry) : formatText(entry)) + '\n';
    if (stream) stream.write(line);
    if (path) { try { appendFileSync(path, line); } catch { /* a full disk must not stop the run */ } }
    return entry;
  };
  return {
    log, entries, format, file: path,
    debug: (step, message, data) => log('debug', step, message, data),
    info: (step, message, data) => log('info', step, message, data),
    warn: (step, message, data) => log('warn', step, message, data),
    error: (step, message, data) => log('error', step, message, data),
  };
}

export { SECRET_MARK };
