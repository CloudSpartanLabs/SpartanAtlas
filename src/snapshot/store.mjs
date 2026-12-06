// A local history of inventories: one folder the user chooses, one unchanged copy
// of every inventory saved into it, and a manifest that describes them.
//
//   <store>/index.json                    the manifest (spartanatlas.snapshots/v1)
//   <store>/inventories/<id>.json         the inventory, byte for byte as it was saved
//   <store>/inventories/<id>.meta.json    label, time added and sha256 of that inventory
//
// The inventory files are the truth. The manifest is an index of them and can be
// rebuilt from the files at any time (`verify({ repair: true })`); the small meta
// file beside each inventory is what lets a rebuild keep labels.
//
// Rules this module keeps:
//   - Nothing is read or written outside the store. Every path is built here from a
//     snapshot ID that matches ID_PATTERN; a label is only ever stored as text, and
//     the `file` field of a manifest is never used to open anything.
//   - Symbolic links inside the store are refused, not followed.
//   - Every write goes to a temporary file in the same folder and is renamed into
//     place, so a crash leaves either the old file or the new one, never half of one.
//   - An inventory is checked against its recorded sha256 every time it is read.
//   - One writer at a time: save, import, prune and repair take a lock file
//     (<store>/.lock) and fail with a clear message when another process holds it.
//   - Nothing is deleted except by remove(), which the command line only calls for
//     `snapshot prune` with a retention rule the user gave.
//   - Nothing leaves this computer. There is no network code here.

import * as nodeFs from 'node:fs';
import { resourceCounts } from '../graph/child-records.mjs';
import { jsonErrorPlace } from '../util/json-error.mjs';
import { join, dirname, basename, resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { normalizeInventory, profileOf, sectionKeys, sectionKey } from '../providers/registry.mjs';
import { scopeText } from '../report/shell.mjs';
import { costState, analyzeCosts } from '../analysis/cost.mjs';
import { readCoverage } from '../analysis/diff.mjs';
import { zipSync } from '../util/zip-write.mjs';
import { readZipSafe, ZIP_LIMITS } from '../util/zip-read.mjs';

export const STORE_FORMAT = 'spartanatlas.snapshots/v1';
export const DEFAULT_STORE = 'snapshots';
export const STORE_ENV = 'SPARTANATLAS_SNAPSHOTS';
/** <UTC time the inventory was retrieved, to the second>-<first 8 hex digits of its sha256>. Sorts by time. */
export const ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/;
export const LABEL_MAX = 120;
export const SEVERITIES = ['high', 'medium', 'low', 'info'];
const INVENTORIES = 'inventories';
const MANIFEST = 'index.json';
const LOCK = '.lock';
/** A lock older than this was left by a process that died; it is taken over. */
export const LOCK_STALE_MS = 10 * 60 * 1000;
export const LOCKED = 'SPARTANATLAS_SNAPSHOT_LOCKED';
const TEMP_PATTERN = /^\.tmp-\d+-[0-9a-f]{12}-/;
const READ = ['ok', 'empty'];

export class SnapshotError extends Error {
  constructor(message, code = 'SPARTANATLAS_SNAPSHOT') {
    super(message);
    this.name = 'SnapshotError';
    this.code = code;
  }
}
const fail = (message, code) => { throw new SnapshotError(message, code); };

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const isSnapshotId = (id) => typeof id === 'string' && ID_PATTERN.test(id);

/** Where the store is: the --store option, then SPARTANATLAS_SNAPSHOTS, then ./snapshots. */
export function storePath({ store, env = process.env, cwd = process.cwd() } = {}) {
  return resolve(cwd, store || env[STORE_ENV] || DEFAULT_STORE);
}

/**
 * A label as it is stored: one line of printable text, at most LABEL_MAX characters.
 * Control characters (including line breaks and the Unicode direction overrides that
 * can make text read backwards) are removed. A label is never part of a file name.
 */
export function cleanLabel(label, max = LABEL_MAX) {
  if (label === undefined || label === null) return '';
  return String(label)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

const isoOrNull = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
};
const compact = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '');
const timeFromId = (id) => `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}Z`;

export function snapshotId(takenIso, hash) {
  const id = `${compact(takenIso)}-${hash.slice(0, 8)}`;
  if (!isSnapshotId(id)) fail(`Could not build a snapshot ID from ${JSON.stringify(takenIso)}.`);
  return id;
}

/**
 * Everything the manifest records about one inventory, read from its bytes.
 * @param {Buffer|string} data  the inventory file
 * @param {{ label?: string, added?: string, takenFallback?: string }} [o]
 *   `takenFallback` is used as the time taken when the inventory has no `retrievedAt`.
 * @throws when the bytes are not a SpartanAtlas inventory (the existing inventory check)
 */
export function describeInventory(data, { label, added, takenFallback } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const text = bytes.toString('utf8');
  let inventory;
  try { inventory = JSON.parse(text); } catch (err) { fail(`Not valid JSON: ${err.message}`, 'SPARTANATLAS_INVALID_INVENTORY'); }
  // Throws with the list of problems when this is not an inventory.
  const graph = normalizeInventory(text, { sourcePath: 'inventory.json' });
  const profile = profileOf(graph);
  // The parts whose absence means "not requested": reported findings and role assignments.
  const optionalParts = [...sectionKeys(profile, 'reported'), ...sectionKeys(profile, 'permissions')];
  const hash = sha256(bytes);
  const addedIso = isoOrNull(added) ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const retrieved = isoOrNull(inventory.retrievedAt);
  const taken = retrieved ?? isoOrNull(takenFallback) ?? addedIso;

  const sections = inventory.sections && typeof inventory.sections === 'object' && !Array.isArray(inventory.sections) ? inventory.sections : {};
  // "A missing sections entry means the same as not-requested" (docs/inventory-format.md).
  const implied = optionalParts.filter((part) => !sections[part] || typeof sections[part] !== 'object').map((part) => [part, { status: 'not-requested' }]);
  const notRead = [...Object.entries(sections), ...implied]
    .filter(([, s]) => s && typeof s === 'object' && typeof s.status === 'string' && !READ.includes(s.status.toLowerCase()))
    .map(([section, s]) => ({ section: cleanLabel(section), status: cleanLabel(s.status).toLowerCase() }))
    .sort((a, b) => (a.section < b.section ? -1 : a.section > b.section ? 1 : 0));
  const coverage = readCoverage({ graph, inventory });
  // Complete: every part that was asked for was read. A part that was not asked for
  // (not-requested) or does not exist for the scope (unavailable) is listed in
  // notRead and does not make the snapshot incomplete; a refusal or an error does.
  const failed = notRead.filter((s) => s.status === 'denied' || s.status === 'error');
  // The inventory's own `complete` is kept when it has one. An inventory without it was
  // written by an earlier version: it is neither complete nor incomplete (null), unless
  // its sections show a refusal or an error, which is incomplete whatever the version.
  const declared = typeof inventory.complete === 'boolean' ? inventory.complete : null;
  const complete = failed.length || coverage.resources !== 'all' ? false : declared;
  // The resource list itself is partial: a missing resource is not shown to be absent.
  const resourcesPartial = coverage.resources !== 'all';

  const findings = { total: graph.findings?.length ?? 0 };
  for (const s of SEVERITIES) findings[s] = (graph.findings ?? []).filter((f) => f.severity === s).length;
  const scope = inventory.scope && typeof inventory.scope === 'object' ? inventory.scope : {};
  // What the scope was narrowed to, under the provider's own key names.
  const narrowed = profile.inventory.scopeParts(scope);
  const k = profile.keys;
  const state = costState(graph);
  let cost = null;
  if (state.available) {
    const c = analyzeCosts(graph);
    cost = {
      kind: graph.costs?.kind ?? 'actual',
      period: { from: graph.costs?.period?.from ?? null, to: graph.costs?.period?.to ?? null },
      partial: state.partial,
      // One total per currency. Amounts in different currencies are never added.
      totals: c.totals.map((t) => ({ currency: t.currency, amount: t.amount })),
    };
  }
  return {
    id: snapshotId(taken, hash),
    taken,
    takenFrom: retrieved ? 'retrievedAt' : 'not recorded in the inventory',
    added: addedIso,
    label: cleanLabel(label),
    scope: { text: cleanLabel(scopeText(inventory, profile), 400), [k.accounts]: narrowed.accounts.length, [k.container]: Boolean(narrowed.container), [k.group]: Boolean(narrowed.group), tagFilter: Boolean(scope.tags && Object.keys(scope.tags).length) },
    counts: {
      ...(({ resources, childRecords }) => ({ resources, ...(childRecords ? { childRecords } : {}) }))(resourceCounts(graph)),
      links: graph.edges.length,
      containers: graph.containers?.length ?? 0,
      roleAssignments: graph.permissions?.length ?? 0,
      findings,
    },
    cost,
    sha256: hash,
    bytes: bytes.length,
    schemas: { inventory: String(inventory.format), graph: String(graph.format) },
    complete,
    resourcesPartial,
    notRead,
    ...(coverage.accounts.length ? { [`${k.accounts}NotRead`]: coverage.accounts.length } : {}),
    file: `${INVENTORIES}/${snapshotId(taken, hash)}.json`,
  };
}

/**
 * Write a file so that it is either wholly there or not there at all: the bytes go
 * to a new temporary file in the same folder (created exclusively, flushed to disk)
 * which is then renamed over the target. If anything fails the temporary file is
 * removed and the target is untouched.
 */
export function atomicWrite(path, data, fs = nodeFs) {
  const tmp = join(dirname(path), `.tmp-${process.pid}-${randomBytes(6).toString('hex')}-${basename(path)}`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, path);
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    try { fs.unlinkSync(tmp); } catch { /* never created */ }
    throw err;
  }
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Open (not create) a store. Nothing is written until save(), importZip(), remove()
 * or verify({ repair: true }) is called.
 * @param {string} dir
 * @param {{ fs?: typeof nodeFs, now?: () => Date, lockStaleMs?: number }} [o]  `fs` and `now` can be replaced in tests
 */
export function openStore(dir, { fs = nodeFs, now = () => new Date(), lockStaleMs = LOCK_STALE_MS } = {}) {
  const root = resolve(dir);
  const invDir = join(root, INVENTORIES);
  const manifestPath = join(root, MANIFEST);
  const nowIso = () => now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const assertId = (id) => { if (!isSnapshotId(id)) fail(`${JSON.stringify(String(id).slice(0, 60))} is not a snapshot ID.`, 'SPARTANATLAS_SNAPSHOT_ID'); return id; };
  const invPath = (id) => join(invDir, `${assertId(id)}.json`);
  const metaPath = (id) => join(invDir, `${assertId(id)}.meta.json`);

  const lstat = (p) => { try { return fs.lstatSync(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };
  // A folder of the store must be a real folder: a link could point anywhere.
  function plainDir(p, what) {
    const st = lstat(p);
    if (!st) return false;
    if (st.isSymbolicLink()) fail(`${what} is a symbolic link. The snapshot store does not follow links: ${p}`, 'SPARTANATLAS_SNAPSHOT_LINK');
    if (!st.isDirectory()) fail(`${what} is not a folder: ${p}`);
    return true;
  }
  // Bytes of a regular file of the store; null when it does not exist.
  function readPlain(p) {
    const st = lstat(p);
    if (!st) return null;
    if (st.isSymbolicLink()) fail(`${basename(p)} is a symbolic link. The snapshot store does not follow links.`, 'SPARTANATLAS_SNAPSHOT_LINK');
    if (!st.isFile()) fail(`${basename(p)} is not a regular file.`);
    return fs.readFileSync(p);
  }
  function ensureDirs() {
    if (!lstat(root)) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!fs.statSync(root).isDirectory()) fail(`The snapshot store is not a folder: ${root}`);
    if (!plainDir(invDir, 'The inventories folder of the snapshot store')) fs.mkdirSync(invDir, { mode: 0o700 });
  }

  // ---- Lock -----------------------------------------------------------------------
  // The lock is a file created exclusively (it cannot be created twice), holding the
  // process ID and the time. Whoever holds it removes it when done, also on error.
  // A lock older than `lockStaleMs` is taken over: its process is gone.
  const lockPath = join(root, LOCK);
  let held = 0;
  function readLock() {
    const st = lstat(lockPath);
    if (!st) return null;
    if (!st.isFile()) return { pid: null, time: null, age: 0, odd: true };
    let info = {};
    try { info = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { /* being written, or damaged: fall back to the file time */ }
    // A recorded time that lies in the future says nothing (a clock that was set back, a damaged or hand-made
    // file): the file's own time is used instead. When that too is far in the future the lock counts as stale,
    // so no lock can hold the store for ever.
    const at = now().getTime();
    const recorded = Date.parse(isoOrNull(info?.time) ?? '');
    const t = recorded && recorded <= at ? recorded : st.mtimeMs;
    const age = at - t < -lockStaleMs ? Infinity : at - t;
    return { pid: Number.isInteger(info?.pid) ? info.pid : null, time: new Date(t).toISOString(), token: info?.token ?? null, age };
  }
  function acquire() {
    ensureDirs();
    const token = randomBytes(8).toString('hex');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(lockPath, 'wx', 0o600);
        try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, time: now().toISOString(), token }) + '\n'); } finally { fs.closeSync(fd); }
        // Someone who also saw a stale lock may have removed ours in the same instant.
        if (readLock()?.token === token) return token;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      const other = readLock();
      if (other && !other.odd && other.age > lockStaleMs && attempt === 0) {
        try { fs.unlinkSync(lockPath); } catch { /* someone else took it over */ }
        continue;
      }
      if (other) {
        fail(other.odd
          ? `The snapshot store is locked by something that is not a lock file: ${lockPath}. Remove it if no SpartanAtlas command is running.`
          : `Another SpartanAtlas command is writing to this snapshot store (process ${other.pid ?? 'unknown'}, since ${other.time}). Try again when it has finished. A lock left by a process that stopped is taken over after ${Math.round(lockStaleMs / 60000)} minute(s); to clear it now, delete ${lockPath}.`, LOCKED);
      }
    }
    return fail(`Could not lock the snapshot store: ${lockPath}`, LOCKED);
  }
  /** Run `fn` as the only writer of the store. The lock is released whatever happens. */
  function locked(fn) {
    if (held) { held++; try { return fn(); } finally { held--; } }
    const token = acquire();
    held = 1;
    try { return fn(); } finally {
      held = 0;
      try { if (readLock()?.token === token) fs.unlinkSync(lockPath); } catch { /* already gone */ }
    }
  }

  /** Inventory files present in the store: [{ id, hasMeta }], plus names that do not belong. */
  function scan() {
    const out = { ids: [], metaOnly: [], temp: [], unexpected: [] };
    if (!lstat(root)) return out;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) if (TEMP_PATTERN.test(e.name)) out.temp.push(e.name);
    if (!plainDir(invDir, 'The inventories folder of the snapshot store')) return out;
    const names = fs.readdirSync(invDir, { withFileTypes: true });
    const files = new Set(names.filter((e) => e.isFile()).map((e) => e.name));
    for (const e of names) {
      const id = e.name.replace(/(\.meta)?\.json$/, '');
      if (TEMP_PATTERN.test(e.name)) out.temp.push(`${INVENTORIES}/${e.name}`);
      else if (!e.isFile() || !isSnapshotId(id) || !/\.json$/.test(e.name)) out.unexpected.push(`${INVENTORIES}/${e.name}`);
      else if (e.name.endsWith('.meta.json')) { if (!files.has(`${id}.json`)) out.metaOnly.push(id); }
      else out.ids.push(id);
    }
    out.ids.sort();
    return out;
  }

  function readMeta(id) {
    try {
      const bytes = readPlain(metaPath(id));
      if (!bytes) return null;
      const meta = JSON.parse(bytes.toString('utf8'));
      return meta && typeof meta === 'object' && meta.id === id ? meta : null;
    } catch { return null; }
  }

  /** Describe the inventory file of one ID from its bytes. Returns { entry } or { problem }. */
  function entryFromFile(id) {
    let bytes;
    try { bytes = readPlain(invPath(id)); } catch (err) { return { problem: err.message }; }
    if (!bytes) return { problem: 'the inventory file is missing' };
    const hash = sha256(bytes);
    if (hash.slice(0, 8) !== id.slice(-8)) return { problem: 'the file does not match the checksum in its name: it was changed after it was saved' };
    const meta = readMeta(id);
    if (meta?.sha256 && meta.sha256 !== hash) return { problem: 'the file does not match its recorded sha256: it was changed after it was saved' };
    let entry;
    try {
      entry = describeInventory(bytes, { label: meta?.label, added: isoOrNull(meta?.added) ?? fs.statSync(invPath(id)).mtime.toISOString(), takenFallback: timeFromId(id) });
    } catch (err) { return { problem: `not a valid inventory: ${err.message.split('\n')[0]}` }; }
    if (entry.id !== id) return { problem: `the time in the file name does not match the inventory's retrievedAt (expected ${entry.id})` };
    return { entry, hadMeta: Boolean(meta) };
  }

  /** The manifest rebuilt from the inventory files. Files with a problem are left out and reported. */
  function rebuild() {
    const found = scan();
    const entries = []; const problems = [];
    for (const id of found.ids) {
      const r = entryFromFile(id);
      if (r.entry) entries.push(r.entry); else problems.push({ id, problem: r.problem });
    }
    return { entries: entries.sort(byId), problems, found };
  }

  /** @returns {{ state: 'ok'|'missing'|'corrupt'|'empty', entries, reason? }} */
  function loadManifest() {
    let bytes;
    try { bytes = readPlain(manifestPath); } catch (err) { if (err.code === 'SPARTANATLAS_SNAPSHOT_LINK') throw err; return { state: 'corrupt', entries: [], reason: err.message }; }
    if (!bytes) return { state: scan().ids.length ? 'missing' : 'empty', entries: [] };
    let doc;
    try { doc = JSON.parse(bytes.toString('utf8')); } catch (err) { return { state: 'corrupt', entries: [], reason: `index.json is not valid JSON${jsonErrorPlace(err)}` }; }
    if (doc && typeof doc.format === 'string' && doc.format.startsWith('spartanatlas.snapshots/') && doc.format !== STORE_FORMAT) {
      fail(`This snapshot store was written in format ${cleanLabel(doc.format)}; this version of SpartanAtlas reads ${STORE_FORMAT}. Use a newer SpartanAtlas, or choose another folder with --store.`, 'SPARTANATLAS_SNAPSHOT_FORMAT');
    }
    if (!doc || doc.format !== STORE_FORMAT || !Array.isArray(doc.snapshots)) return { state: 'corrupt', entries: [], reason: 'index.json is not a snapshot manifest' };
    const entries = [];
    const seen = new Set();
    for (const e of doc.snapshots) {
      const ok = e && typeof e === 'object' && isSnapshotId(e.id) && /^[0-9a-f]{64}$/.test(e.sha256 ?? '') && e.sha256.slice(0, 8) === e.id.slice(-8) && !seen.has(e.id)
        && isoOrNull(e.taken) && e.counts && typeof e.counts === 'object' && e.counts.findings && typeof e.counts.findings === 'object';
      if (!ok) return { state: 'corrupt', entries: [], reason: 'index.json holds an entry that is not a snapshot record' };
      seen.add(e.id);
      // The path is always derived from the ID; whatever `file` says is not used.
      entries.push({ ...e, label: cleanLabel(e.label), file: `${INVENTORIES}/${e.id}.json` });
    }
    return { state: 'ok', entries: entries.sort(byId) };
  }

  // The entries to work with: the manifest when it is sound, otherwise what the
  // files say (held in memory; `recovered` tells the caller to suggest a repair).
  function current() {
    const m = loadManifest();
    if (m.state === 'ok' || m.state === 'empty') return { entries: m.entries, recovered: false, state: m.state };
    return { entries: rebuild().entries, recovered: true, state: m.state, reason: m.reason };
  }

  function writeManifest(entries) {
    ensureDirs();
    const doc = { format: STORE_FORMAT, updated: nowIso(), snapshots: entries.slice().sort(byId) };
    atomicWrite(manifestPath, JSON.stringify(doc, null, 2) + '\n', fs);
  }
  const writeMeta = (entry) => atomicWrite(metaPath(entry.id), JSON.stringify({ format: STORE_FORMAT, id: entry.id, sha256: entry.sha256, added: entry.added, label: entry.label }, null, 2) + '\n', fs);

  /** Write one validated inventory and its meta file. The manifest is written by the caller. */
  function put(bytes, entry) {
    ensureDirs();
    const existing = readPlain(invPath(entry.id));
    if (existing && sha256(existing) !== entry.sha256) fail(`A different file is already stored as ${entry.id}. Run "spartanatlas snapshot verify".`, 'SPARTANATLAS_SNAPSHOT_CHANGED');
    if (!existing) atomicWrite(invPath(entry.id), bytes, fs);
    writeMeta(entry);
  }

  function list() { return current().entries; }

  /** Find one snapshot: "latest", "previous", an ID, or the unique start of an ID. Null when nothing matches. */
  function resolveRef(ref, entries = list()) {
    const r = String(ref ?? '').trim();
    if (!r) return null;
    if (r === 'latest') return entries[entries.length - 1] ?? null;
    if (r === 'previous') return entries[entries.length - 2] ?? null;
    if (isSnapshotId(r)) return entries.find((e) => e.id === r) ?? null;
    if (!/^[0-9TZa-f-]{4,}$/.test(r)) return null;
    const hits = entries.filter((e) => e.id.startsWith(r));
    if (hits.length > 1) fail(`${hits.length} snapshots start with "${r}". Give more of the ID:\n  ${hits.map((e) => e.id).join('\n  ')}`, 'SPARTANATLAS_SNAPSHOT_AMBIGUOUS');
    return hits[0] ?? null;
  }

  /**
   * The snapshot to compare from for "since": an ID (as resolveRef), or a date, which
   * gives the last snapshot taken at or before it. When every snapshot is later than
   * the date the earliest one is used and `note` says so.
   */
  function since(ref, entries = list()) {
    const r = String(ref ?? '').trim();
    const iso = !isSnapshotId(r) && /^\d{4}-\d{2}-\d{2}/.test(r) ? isoOrNull(r) : null;
    if (!iso) return { entry: resolveRef(r, entries), note: null };
    const atOrBefore = entries.filter((e) => e.taken <= iso);
    if (atOrBefore.length) return { entry: atOrBefore[atOrBefore.length - 1], note: null };
    return { entry: entries[0] ?? null, note: entries.length ? `No snapshot was taken on or before ${r}; comparing from the earliest one (${entries[0].taken}).` : null };
  }

  /** The verified bytes of one snapshot. Throws when the file is missing or no longer matches its sha256. */
  function read(id) {
    const entry = list().find((e) => e.id === assertId(id));
    if (!entry) fail(`No snapshot ${id} in ${root}.`, 'SPARTANATLAS_SNAPSHOT_MISSING');
    const bytes = readPlain(invPath(id));
    if (!bytes) fail(`The inventory file of snapshot ${id} is missing. Run "spartanatlas snapshot verify".`, 'SPARTANATLAS_SNAPSHOT_MISSING');
    if (sha256(bytes) !== entry.sha256) fail(`Snapshot ${id} does not match its recorded sha256: the file was changed after it was saved. It is not used. Run "spartanatlas snapshot verify".`, 'SPARTANATLAS_SNAPSHOT_CHANGED');
    return { entry, path: invPath(id), bytes, text: bytes.toString('utf8') };
  }

  /**
   * Save an inventory. Saving the same bytes again changes nothing (a new label replaces the old one).
   * @returns {{ entry, existing: boolean }}
   */
  function save(data, { label } = {}) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    // Checked before anything is created or locked: a file that is not an inventory leaves no trace.
    const described = describeInventory(bytes, { label, added: nowIso() });
    return locked(() => saveChecked(bytes, described, label));
  }
  function saveChecked(bytes, described, label) {
    const entries = current().entries.slice();
    const hash = described.sha256;
    const same = entries.find((e) => e.sha256 === hash);
    if (same) {
      const next = label !== undefined && cleanLabel(label) !== same.label ? { ...same, label: cleanLabel(label) } : same;
      // Also heals a store whose manifest was lost: the entry came from the files.
      put(bytes, next);
      writeManifest(entries.map((e) => (e.id === same.id ? next : e)));
      return { entry: next, existing: true };
    }
    const entry = described;
    put(bytes, entry);
    writeManifest([...entries.filter((e) => e.id !== entry.id), entry]);
    return { entry, existing: false };
  }

  /**
   * Which snapshots a retention rule would remove. Nothing is deleted here.
   *   keep            keep the newest n (by time taken)
   *   olderThanDays   remove those taken more than this many days ago
   * With both, a snapshot goes only when both rules say so.
   */
  function prunePlan({ keep, olderThanDays } = {}) {
    const entries = list();
    if (keep === undefined && olderThanDays === undefined) fail('prune needs a retention rule: keep or olderThanDays.');
    if (keep !== undefined && !(Number.isInteger(keep) && keep >= 1)) fail('keep must be a whole number, 1 or more.');
    if (olderThanDays !== undefined && !(Number.isFinite(olderThanDays) && olderThanDays >= 0)) fail('olderThanDays must be a number, 0 or more.');
    const cutoff = olderThanDays === undefined ? null : new Date(now().getTime() - olderThanDays * 86_400_000).toISOString();
    const newest = keep === undefined ? new Set() : new Set(entries.slice(-keep).map((e) => e.id));
    const goes = (e) => (keep === undefined || !newest.has(e.id)) && (cutoff === null || e.taken < cutoff);
    return { remove: entries.filter(goes), keep: entries.filter((e) => !goes(e)), cutoff };
  }

  /** Delete snapshots by ID: the files first, then the manifest. */
  function remove(ids) {
    const entries = current().entries;
    const gone = new Set(ids.map(assertId));
    for (const id of gone) {
      for (const p of [invPath(id), metaPath(id)]) {
        const st = lstat(p);
        // unlink removes a link itself, never what it points at.
        if (st) fs.unlinkSync(p);
      }
    }
    writeManifest(entries.filter((e) => !gone.has(e.id)));
    return entries.filter((e) => gone.has(e.id));
  }

  /**
   * Check the store. With `repair`, rebuild the manifest from the inventory files,
   * write missing meta files and remove leftover temporary files. A repair never
   * deletes or changes an inventory: a file with a problem is left where it is,
   * left out of the manifest, and reported.
   */
  function verify({ repair = false } = {}) {
    const m = loadManifest();
    const found = scan();
    const problems = [];
    if (m.state === 'missing') problems.push({ problem: 'index.json is missing; the store holds inventories' });
    if (m.state === 'corrupt') problems.push({ problem: m.reason ?? 'index.json is corrupt' });
    const listed = new Map(m.entries.map((e) => [e.id, e]));
    const good = [];
    for (const [id, e] of listed) {
      const r = entryFromFile(id);
      if (!r.entry) problems.push({ id, problem: r.problem });
      else if (r.entry.sha256 !== e.sha256) problems.push({ id, problem: 'the file does not match the sha256 in the manifest: it was changed after it was saved' });
      else good.push(id);
    }
    const orphans = found.ids.filter((id) => !listed.has(id));
    // Files the manifest does not list are checked too (all of them when there is no manifest): a changed file
    // is reported whether or not it is listed. `repairable: false` marks what a repair leaves as it is.
    for (const id of orphans) {
      const r = entryFromFile(id);
      if (!r.entry) problems.push({ id, problem: r.problem, repairable: false });
      else if (m.state === 'ok') problems.push({ id, problem: 'an inventory file that the manifest does not list' });
    }
    for (const id of found.metaOnly) problems.push({ id, problem: 'a meta file without its inventory', repairable: false });
    for (const name of found.unexpected) problems.push({ file: name, problem: 'a file or folder that does not belong to the store (left alone)', repairable: false });
    for (const name of found.temp) problems.push({ file: name, problem: 'a leftover temporary file from an interrupted write' });
    const result = { dir: root, manifest: m.state, checked: listed.size, ok: good.length, problems, repairable: problems.some((p) => p.repairable !== false), repaired: false, entries: m.entries };
    if (!repair) return result;

    const rebuilt = rebuild();
    ensureDirs();
    for (const e of rebuilt.entries) if (!readMeta(e.id)) writeMeta(e);
    writeManifest(rebuilt.entries);
    for (const name of found.temp) { try { fs.unlinkSync(join(root, name)); } catch { /* gone already */ } }
    return {
      ...result, repaired: true, entries: rebuilt.entries,
      recovered: rebuilt.entries.filter((e) => !listed.has(e.id)).map((e) => e.id),
      dropped: [...listed.keys()].filter((id) => !rebuilt.entries.some((e) => e.id === id)),
      leftOut: rebuilt.problems,
    };
  }

  /** A ZIP of the chosen snapshots: index.json (their manifest entries) and inventories/<id>.json. */
  function exportZip(ids) {
    const picked = [...new Set(ids.map(assertId))].sort().map((id) => read(id));
    const doc = { format: STORE_FORMAT, exported: nowIso(), snapshots: picked.map((p) => p.entry) };
    return zipSync([
      { name: MANIFEST, data: JSON.stringify(doc, null, 2) + '\n' },
      ...picked.map((p) => ({ name: `${INVENTORIES}/${p.entry.id}.json`, data: p.bytes })),
    ]);
  }

  /**
   * Take snapshots from a ZIP written by exportZip. The archive is treated as
   * hostile: see src/util/zip-read.mjs for what is refused. Every inventory is
   * checked (sha256 against the archive's manifest and against its own ID, and the
   * inventory check) before anything is written; one bad entry rejects the archive.
   * What the archive's manifest says about counts is not trusted: each entry is
   * described again from the inventory itself.
   * @returns {{ imported: entry[], skipped: { id, reason }[] }}
   */
  function importZip(buffer, limits = {}) {
    const nameOk = (name) => name === MANIFEST || (name.startsWith(`${INVENTORIES}/`) && name.endsWith('.json') && isSnapshotId(name.slice(INVENTORIES.length + 1, -5)));
    const files = readZipSafe(buffer, { ...ZIP_LIMITS, ...limits, allow: nameOk });
    const index = files.find((f) => f.name === MANIFEST);
    if (!index) fail('The archive has no index.json, so it is not a SpartanAtlas snapshot export.', 'SPARTANATLAS_SNAPSHOT_IMPORT');
    let doc;
    try { doc = JSON.parse(index.data.toString('utf8')); } catch (err) { fail(`The archive's index.json is not valid JSON${jsonErrorPlace(err)}.`, 'SPARTANATLAS_SNAPSHOT_IMPORT'); }
    if (!doc || doc.format !== STORE_FORMAT || !Array.isArray(doc.snapshots)) fail(`The archive's index.json is not a ${STORE_FORMAT} manifest.`, 'SPARTANATLAS_SNAPSHOT_IMPORT');
    const listed = new Map();
    for (const e of doc.snapshots) {
      if (!e || typeof e !== 'object' || !isSnapshotId(e.id) || !/^[0-9a-f]{64}$/.test(e.sha256 ?? '') || listed.has(e.id)) fail("The archive's index.json holds an entry that is not a snapshot record.", 'SPARTANATLAS_SNAPSHOT_IMPORT');
      listed.set(e.id, e);
    }
    const inventories = files.filter((f) => f.name !== MANIFEST);
    const incoming = [];
    for (const f of inventories) {
      const id = f.name.slice(INVENTORIES.length + 1, -5);
      const record = listed.get(id);
      if (!record) fail(`The archive holds ${f.name}, which its index.json does not list.`, 'SPARTANATLAS_SNAPSHOT_IMPORT');
      const hash = sha256(f.data);
      if (hash !== record.sha256) fail(`${f.name} does not match the sha256 in the archive's index.json. Nothing was imported.`, 'SPARTANATLAS_SNAPSHOT_IMPORT');
      let entry;
      try { entry = describeInventory(f.data, { label: record.label, added: isoOrNull(record.added) ?? nowIso(), takenFallback: timeFromId(id) }); } catch (err) { fail(`${f.name} is not a valid inventory (${err.message.split('\n').join(' ')}). Nothing was imported.`, 'SPARTANATLAS_SNAPSHOT_IMPORT'); }
      if (entry.id !== id) fail(`${f.name} is named for a different inventory than the one it holds (expected ${entry.id}). Nothing was imported.`, 'SPARTANATLAS_SNAPSHOT_IMPORT');
      incoming.push({ entry, bytes: f.data });
    }
    for (const id of listed.keys()) if (!incoming.some((x) => x.entry.id === id)) fail(`The archive's index.json lists ${id}, but its inventory is not in the archive. Nothing was imported.`, 'SPARTANATLAS_SNAPSHOT_IMPORT');

    // Everything above only read the archive. Writing starts here, under the lock.
    return locked(() => takeIn(incoming));
  }
  function takeIn(incoming) {
    const entries = current().entries.slice();
    const have = new Map(entries.map((e) => [e.id, e]));
    const imported = []; const skipped = [];
    for (const { entry, bytes } of incoming) {
      const mine = have.get(entry.id);
      if (mine) { skipped.push({ id: entry.id, reason: mine.sha256 === entry.sha256 ? 'already in the store' : 'a different snapshot with this ID is already in the store' }); continue; }
      put(bytes, entry);
      entries.push(entry);
      imported.push(entry);
    }
    if (imported.length) writeManifest(entries);
    return { imported, skipped };
  }

  /** One row per snapshot, oldest first: the numbers that show a trend. */
  function timeline() {
    return list().map(timelineRow);
  }

  // Everything that writes runs under the lock.
  const writing = (fn) => (...args) => locked(() => fn(...args));
  return {
    dir: root, list, state: current, resolve: resolveRef, since, read, prunePlan, exportZip, timeline, pathOf: invPath,
    save, importZip, remove: writing(remove),
    verify: (o = {}) => (o.repair ? locked(() => verify(o)) : verify(o)),
    lockInfo: readLock, locked,
  };
}

/**
 * A manifest entry as a timeline row. A number that could not be known is null,
 * never 0: `cost` is null when the snapshot has no cost, and `findingsPartial`
 * says the finding counts leave out sources that were not read.
 */
export function timelineRow(e) {
  // The entry records the inventory format, which names the provider and so its discovery parts.
  const profile = profileOf({ format: e.schemas?.inventory });
  const missing = new Map((e.notRead ?? []).map((s) => [s.section, s.status]));
  return {
    id: e.id, taken: e.taken, label: e.label ?? '', complete: e.complete ?? null, resourcesPartial: Boolean(e.resourcesPartial),
    notRead: (e.notRead ?? []).map((s) => s.section),
    resources: e.counts?.resources ?? null,
    links: e.counts?.links ?? null,
    roleAssignments: missing.has(sectionKey(profile, 'permissions')) ? null : (e.counts?.roleAssignments ?? null),
    findings: Object.fromEntries(['total', ...SEVERITIES].map((k) => [k, e.counts?.findings?.[k] ?? null])),
    // Reported findings come from the provider's own services. When one of
    // them was not read, the counts hold only what the other sources gave.
    findingsPartial: sectionKeys(profile, 'reported').some((s) => missing.has(s)),
    cost: e.cost ? { kind: e.cost.kind, period: e.cost.period, partial: Boolean(e.cost.partial), totals: e.cost.totals ?? [] } : null,
  };
}

// ---- Plain functions for callers that only have a folder and a file path ---------
// (the automation commands call these; each opens the store, does one thing, returns data)

/**
 * Save one inventory file into a store.
 * @returns {{ id, inventoryPath, taken, added, label, complete, resourcesPartial, notRead, existing }} `inventoryPath` is the stored copy.
 *   `complete` is true, false, or null (the inventory does not say). `resourcesPartial` true means the resource
 *   list itself is partial: a caller should say so, and a missing resource is not shown to be absent.
 */
export function saveSnapshot(storeDir, inventoryPath, { label } = {}) {
  const store = openStore(storeDir);
  const { entry, existing } = store.save(nodeFs.readFileSync(resolve(inventoryPath)), { label });
  return { id: entry.id, inventoryPath: store.pathOf(entry.id), taken: entry.taken, added: entry.added, label: entry.label, complete: entry.complete, resourcesPartial: entry.resourcesPartial, notRead: entry.notRead, existing };
}

/** Every snapshot of a store, oldest first: [{ id, taken, added, label, inventoryPath, complete, ...the manifest entry }]. */
export function listSnapshots(storeDir) {
  const store = openStore(storeDir);
  return store.list().map((e) => ({ ...e, inventoryPath: store.pathOf(e.id) }));
}

/**
 * Apply a retention rule. Deletes only when `dryRun` is exactly false; the default
 * is a dry run, and a call without `keep` or `olderThanDays` throws.
 * @returns {{ removed: string[], kept: string[], dryRun: boolean }} `removed` is what was (or would be) deleted.
 */
export function pruneSnapshots(storeDir, { keep, olderThanDays, dryRun = true } = {}) {
  const store = openStore(storeDir);
  const run = () => {
    const plan = store.prunePlan({ keep, olderThanDays });
    const removed = plan.remove.map((e) => e.id);
    if (dryRun === false && removed.length) store.remove(removed);
    return { removed, kept: plan.keep.map((e) => e.id), dryRun: dryRun !== false };
  };
  // Deciding and deleting happen under one lock, so a save in between is not lost.
  return dryRun === false ? store.locked(run) : run();
}
