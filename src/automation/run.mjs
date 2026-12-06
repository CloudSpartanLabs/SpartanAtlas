// The headless pipeline behind `spartanatlas run`: from one inventory file, write
// the diagrams, the configured reports and exports, save a snapshot and compare it
// with the previous one, and leave a machine-readable summary (run.json).
//
// It never runs discovery and never signs in: it reads the inventory file it is
// given. Each step is the same command a person would type (render, report, export,
// diff), started as its own process, so a step that fails cannot take the others
// with it, and each has its own exit status and duration in run.json.

import { spawnSync } from 'node:child_process';
import { resourceCounts } from '../graph/child-records.mjs';
import { childEnv } from '../util/child-env.mjs';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AutomationError, ERROR_CODES as ERROR_TEXT, safeText } from './log.mjs';
import { CONFIG_FILE, SELECTION_NAMES } from './config.mjs';
import { defaultProfile } from '../providers/registry.mjs';

export const RUN_SCHEMA = 'spartanatlas.run/v1';
export const RUN_FILE = 'run.json';
export const LAST_RUN_FILE = 'last-run.json';

/** What `spartanatlas run` ends with. docs/automation.md has the same table. */
export const EXIT = Object.freeze({
  OK: 0,          // everything that was configured was produced
  ERROR: 1,       // unexpected error
  USAGE: 2,       // usage or configuration error; nothing ran
  INVENTORY: 3,   // inventory missing, unreadable, empty, or the selection matches nothing; nothing produced
  PARTIAL: 4,     // a diagram, report or export step failed, or a PDF could not be printed; the rest was written
  SNAPSHOT: 5,    // outputs were written, but the snapshot could not be saved or compared
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const DEFAULT_SNAPSHOT_MODULE = join(ROOT, 'src', 'snapshot', 'store.mjs');
const STEP_TIMEOUT_MS = 60 * 60 * 1000;
const RUN_ID = /^\d{8}-\d{6}Z(-[A-Za-z0-9][A-Za-z0-9_-]{0,63})?(-\d+)?$/;
const posix = (p) => p.split(sep).join('/');
// Files a folder of inventories can also hold, which are not inventories.
const NOT_INVENTORY = new RegExp(`(^${RUN_FILE.replace('.', '\\.')}$|^${LAST_RUN_FILE.replace('.', '\\.')}$|^${CONFIG_FILE.replace(/\./g, '\\.')}$|\\.graph\\.json$|\\.archify\\.json$|^manifest\\.json$|^package(-lock)?\\.json$)`, 'i');

/**
 * The inventory file a run reads. `given` is a file, or a folder: then the newest
 * *.json in it (by modification time) is used, which is what discovery last wrote.
 * @throws AutomationError SA_INVENTORY_NOT_FOUND (exit code 3)
 */
export function resolveInventory(given, cwd = process.cwd()) {
  const abs = resolve(cwd, given);
  let st;
  try { st = statSync(abs); } catch { throw new AutomationError('SA_INVENTORY_NOT_FOUND', `Inventory not found: ${given}`, { exitCode: EXIT.INVENTORY }); }
  if (!st.isDirectory()) return { path: abs, pickedFrom: null };
  const files = readdirSync(abs, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.json$/i.test(e.name) && !NOT_INVENTORY.test(e.name))
    .map((e) => ({ path: join(abs, e.name), mtime: statSync(join(abs, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? 1 : -1));
  if (!files.length) throw new AutomationError('SA_INVENTORY_NOT_FOUND', `No inventory (*.json) in the folder ${given}. Run discovery first: npm run discover.`, { exitCode: EXIT.INVENTORY });
  return { path: files[0].path, pickedFrom: abs };
}

/** `20261205-061500Z` for a date, in UTC: sorts by time as text. */
export function runStamp(date) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(date.getUTCFullYear(), 4)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
}

/** Every file under `dir`, as { path (relative to `base`, with "/"), bytes }, sorted. */
function filesUnder(dir, base) {
  const out = [];
  const walk = (d) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push({ path: posix(relative(base, full)), bytes: statSync(full).size });
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Access to what a run writes, on POSIX: the owner only, like the snapshot store and the log file.
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Make a run folder and everything in it the owner's only (folders 0700, files 0600).
 * POSIX only; Windows access is inherited from the parent folder. Links are left alone.
 * A file that cannot be changed does not stop the run.
 */
export function ownerOnly(dir) {
  if (process.platform === 'win32') return;
  const walk = (d) => {
    try { chmodSync(d, DIR_MODE); } catch { /* not ours to change */ }
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) { try { chmodSync(full, FILE_MODE); } catch { /* not ours to change */ } }
    }
  };
  walk(dir);
}

/** The command-line options that narrow a command to the profile's selection. */
export function selectionArgs(selection = {}) {
  const args = [];
  // "--name=value" in one argument: a value that starts with "-" cannot be read as an option.
  const { cli } = defaultProfile();
  const account = selection[SELECTION_NAMES.account]; const group = selection[SELECTION_NAMES.group];
  if (account) args.push(`${cli.accountOption}=${account}`);
  if (group) args.push(`${cli.groupOption}=${group}`);
  if (selection.resource) args.push(`--resource=${selection.resource}`);
  for (const t of selection.tags ?? []) args.push(`--tag=${t}`);
  return args;
}

// ---- Snapshots: a narrow, late-bound view of src/snapshot/store.mjs ------------------

/** One snapshot as this module and the API need it. */
function snapshotEntry(e) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string') return null;
  return {
    id: e.id,
    time: e.taken ?? null,
    added: e.added ?? null,
    label: e.label ?? null,
    resources: e.counts?.resources ?? null,
    // true, false, or null: an inventory written by an earlier version does not say.
    complete: e.complete ?? null,
    // The resource list itself is partial: a resource that is missing was not read.
    resourcesPartial: Boolean(e.resourcesPartial),
    // Names of the parts that were not read (the store gives them as text or as { section, status }).
    notRead: (Array.isArray(e.notRead) ? e.notRead : []).map((s) => (typeof s === 'string' ? s : s?.section)).filter((s) => typeof s === 'string'),
    inventoryPath: typeof e.inventoryPath === 'string' ? e.inventoryPath : null,
  };
}

/** What a run says when the snapshot it saved holds a partial resource list. */
export const PARTIAL_RESOURCES = 'The resource list of this inventory is partial: a resource that is missing was not read; that does not show it is absent. The snapshot was saved and compared, and the comparison reports nothing as removed.';

/** The store's code for "another command is writing to this store". */
export const SNAPSHOT_LOCKED = 'SPARTANATLAS_SNAPSHOT_LOCKED';

/**
 * Bind the three plain functions of the snapshot store (src/snapshot/store.mjs):
 *   saveSnapshot(storeDir, inventoryPath, { label }) -> { id, inventoryPath, taken, added, label, complete, resourcesPartial, notRead, existing }
 *   listSnapshots(storeDir) -> entries, oldest first
 *   pruneSnapshots(storeDir, { keep, olderThanDays, dryRun }) -> { removed, kept, dryRun }   (dryRun defaults to true)
 * The store is written separately; this is the only place here that knows what it exports.
 * @returns {null | { list(dir), save(dir, inventoryPath, { label }), beyondRetention(dir, { keep, days }) }}
 */
export function bindSnapshotApi(mod) {
  if (['saveSnapshot', 'listSnapshots', 'pruneSnapshots'].some((f) => typeof mod?.[f] !== 'function')) return null;
  const list = (dir) => mod.listSnapshots(dir).map(snapshotEntry).filter(Boolean);
  return {
    list,
    save: (dir, inventoryPath, { label } = {}) => {
      const saved = mod.saveSnapshot(dir, inventoryPath, label ? { label } : {});
      const all = list(dir);
      const at = all.findIndex((e) => e.id === saved.id);
      // The snapshot taken just before this one, by the time the inventory was retrieved.
      return { ...snapshotEntry(saved), existing: Boolean(saved.existing), previous: at > 0 ? all[at - 1] : null, total: all.length };
    },
    /**
     * How many snapshots the retention rule would remove. Always a dry run: `run` never
     * deletes history; only `spartanatlas snapshot prune --yes` does.
     */
    beyondRetention: (dir, { keep, days } = {}) => mod.pruneSnapshots(dir, { ...(keep ? { keep } : {}), ...(days ? { olderThanDays: days } : {}), dryRun: true }).removed.length,
  };
}

/**
 * Load the snapshot store if this copy has one.
 * @returns {{ api: object|null, reason: string|null }} reason says why there is no api
 */
export async function loadSnapshotApi(modulePath = DEFAULT_SNAPSHOT_MODULE) {
  if (!existsSync(modulePath)) return { api: null, reason: 'This copy of SpartanAtlas has no snapshot store (src/snapshot/store.mjs is missing).' };
  let mod;
  try { mod = await import(pathToFileURL(modulePath).href); } catch (err) {
    return { api: null, reason: `The snapshot store could not be loaded: ${safeText(err.message)}` };
  }
  const api = bindSnapshotApi(mod);
  return api ? { api, reason: null } : { api: null, reason: 'The snapshot store in this copy does not export saveSnapshot, listSnapshots and pruneSnapshots, which this version needs.' };
}

// ---- Retention of run folders --------------------------------------------------------

/**
 * Remove the oldest run folders of one profile, keeping the newest `keep`.
 * Only folders this command created are touched: a direct child of `outputDir`, a
 * real folder (not a link), named like a run and holding a run.json of ours.
 * @returns {string[]} names of the folders removed
 */
export function pruneRuns(outputDir, profile, keep) {
  if (!Number.isInteger(keep) || keep < 1) return [];
  let names;
  try { names = readdirSync(outputDir); } catch { return []; }
  const runs = [];
  for (const name of names) {
    if (!RUN_ID.test(name)) continue;
    const dir = join(outputDir, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      const run = JSON.parse(readFileSync(join(dir, RUN_FILE), 'utf8'));
      if (run.schema !== RUN_SCHEMA || run.runId !== name || (run.profile ?? null) !== (profile ?? null)) continue;
      runs.push(name);
    } catch { /* not a finished run of ours */ }
  }
  runs.sort().reverse();
  const removed = [];
  for (const name of runs.slice(keep)) {
    rmSync(join(outputDir, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

// ---- The pipeline ---------------------------------------------------------------------

/** Start one command of this program and wait for it. Returns only what is safe to record. */
function runCommand(bin, args, { cwd, timeoutMs }) {
  // Nothing a step starts needs a credential, so nothing a step starts inherits one.
  const env = childEnv();
  const started = Date.now();
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const durationMs = Date.now() - started;
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal === 'SIGTERM' && r.status === null);
  // The first line of what the command said on stderr, with the program name removed.
  // A command can say other things first (a notice about your own rules, a warning): the reason it stopped is the last line it wrote as itself.
  const saidLines = String(r.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const said = (r.status === 0 ? null : saidLines.findLast((l) => l.startsWith('spartanatlas:'))) ?? saidLines[0] ?? '';
  return {
    exitCode: r.status,
    durationMs,
    timedOut,
    startError: r.error && !timedOut ? (r.error.code ?? r.error.message) : null,
    message: safeText(said.replace(/^spartanatlas:\s*/, '')),
    stdout: r.stdout ?? '',
  };
}

/**
 * Run the pipeline.
 *
 * @param {object} opts
 *   inventoryPath  absolute path of the inventory file
 *   settings       from resolveSettings() in config.mjs
 *   graph          the inventory as a graph (already narrowed to the selection), for counts only
 *   reportTypes    every report type the report command knows, for "all"
 *   hasCost        whether the inventory has cost to report
 *   logger         from createLogger()
 *   outDir         write into exactly this folder instead of <output>/<run id>/ (no retention then)
 *   configPath     the configuration file used, or null
 *   generator      "SpartanAtlas x.y.z"
 *   snapshots      { api, reason } from loadSnapshotApi(); pass { api: null, reason } to test the degraded path
 *   onProblem      (stepId, message) => void: told why a step failed. The reason can name what is in the
 *                  inventory, so it goes to run.json and to this callback (the terminal), never to the log.
 *   rules          { file, set, count, findings } your own rules (absolute path), or null
 *   notices        [{ code, message }] warnings about the configuration, recorded in run.json, the log and onProblem
 *   compareWith    absolute path of an earlier inventory for the documents to compare with (default: the previous snapshot)
 *   jobs           --jobs for the diagrams step (how many are laid out at once); the default of render when left out
 *   bin, cwd, now, stepTimeoutMs  for tests
 * @returns {Promise<{ exitCode: number, summary: object, runDir: string }>}
 */
export async function runPipeline({ inventoryPath, settings, graph, reportTypes, hasCost = false, logger, outDir = null, configPath = null, generator = 'SpartanAtlas', snapshots = null, onProblem = null, jobs = null, rules = null, compareWith = null, notices = [], bin = DEFAULT_BIN, cwd = process.cwd(), now = () => new Date(), stepTimeoutMs = STEP_TIMEOUT_MS }) {
  const startedAt = now();
  const stamp = runStamp(startedAt);
  let runId = settings.profile ? `${stamp}-${settings.profile}` : stamp;
  let runDir;
  try {
    if (outDir) {
      runDir = resolve(cwd, outDir);
      mkdirSync(runDir, { recursive: true, mode: DIR_MODE });
    } else {
      mkdirSync(settings.output, { recursive: true, mode: DIR_MODE });
      // Two runs in the same second get different folders.
      for (let n = 2; existsSync(join(settings.output, runId)); n++) runId = `${settings.profile ? `${stamp}-${settings.profile}` : stamp}-${n}`;
      runDir = join(settings.output, runId);
      mkdirSync(runDir, { mode: DIR_MODE });
    }
  } catch (err) {
    throw new AutomationError('SA_OUTPUT_UNWRITABLE', `The output folder cannot be written: ${err.code ?? err.message}.`, { exitCode: EXIT.USAGE });
  }

  const inventoryBytes = readFileSync(inventoryPath);
  const { resources: resolvedNodes, childRecords } = resourceCounts(graph ?? { nodes: [] });
  const steps = [];
  const warnings = [];
  const warn = (step, code, message) => { warnings.push({ step, code, message }); logger.warn(step, ERROR_TEXT[code] ?? 'Warning', { code }); onProblem?.(step, message); };
  // What was found wrong with the configuration before the run, and is not a reason to stop (a logo that cannot be used).
  for (const n of notices ?? []) warn('config', n.code, n.message);
  const selection = selectionArgs(settings.selection);
  // Your own rules, for the steps whose output lists findings. Given by name, so a step never looks for them itself.
  const ruleArgs = rules?.file ? [`--rules=${rules.file}`, ...(rules.set ? [`--rule-set=${rules.set}`] : [])] : [];
  const pdfArgs = settings.pdf ? [] : ['--html-only'];

  logger.info('run', 'Run started', { runId, profile: settings.profile ?? 'none', inventoryFile: basename(inventoryPath), resourceCount: resolvedNodes, pdf: settings.pdf });

  /** Run one command as a step and record it. `dir`: the folder whose files are the step's outputs. */
  const step = (id, args, { dir, match = () => true, entry = null }) => {
    logger.info(id, 'Step started');
    const r = runCommand(bin, args, { cwd, timeoutMs: stepTimeoutMs });
    const outputs = filesUnder(dir, runDir).filter((f) => match(f.path));
    const record = { id, status: 'ok', exitCode: r.exitCode, durationMs: r.durationMs, outputs };
    if (entry && outputs.some((f) => f.path === entry)) record.entry = entry;
    if (r.timedOut) {
      Object.assign(record, { status: 'failed', errorCode: 'SA_STEP_TIMEOUT', message: `Stopped after ${Math.round(stepTimeoutMs / 1000)} seconds.` });
    } else if (r.startError) {
      Object.assign(record, { status: 'failed', errorCode: 'SA_STEP_FAILED', message: `The step could not be started: ${safeText(r.startError)}.` });
    } else if (r.exitCode === 4 && outputs.length) {
      // The report commands end with 4 when the HTML was written and the PDF was not.
      Object.assign(record, { status: 'degraded', errorCode: 'SA_PDF_UNAVAILABLE', message: 'Written as HTML; the PDF could not be printed. Install Chrome, Edge or Chromium, or set "pdf": false.' });
    } else if (r.exitCode !== 0) {
      Object.assign(record, { status: 'failed', errorCode: 'SA_STEP_FAILED', message: r.message || `Ended with exit code ${r.exitCode}.` });
    }
    steps.push(record);
    const data = { status: record.status, exitCode: record.exitCode, durationMs: record.durationMs, files: outputs.length, ...(record.errorCode ? { code: record.errorCode } : {}) };
    if (record.status === 'ok') logger.info(id, 'Step finished', data);
    else {
      // The log gets the code and the exit status; the reason, which can quote names from the inventory, does not go there.
      logger[record.status === 'degraded' ? 'warn' : 'error'](id, record.status === 'degraded' ? 'Step finished without a PDF' : 'Step failed', data);
      warnings.push({ step: id, code: record.errorCode, message: record.message });
      onProblem?.(id, record.message);
    }
    return { record, stdout: r.stdout };
  };
  const skip = (id, reason) => { steps.push({ id, status: 'skipped', exitCode: null, durationMs: 0, outputs: [], message: reason }); logger.info(id, `Step skipped: ${reason}`); };

  // 1. Diagrams, with the index, the explorer and the pages beside them.
  if (settings.diagrams) step('diagrams', ['render', inventoryPath, `--out=${join(runDir, 'diagrams', 'index.html')}`, ...selection, ...(settings.classic === false ? ['--no-classic'] : []), ...(jobs ? [`--jobs=${jobs}`] : [])], { dir: join(runDir, 'diagrams'), entry: 'diagrams/index.html' });
  else skip('diagrams', 'not requested ("diagrams": false).');

  // 2. Reports.
  const wanted = settings.reports.includes('all') ? reportTypes.filter((t) => t !== 'cost' || hasCost) : settings.reports;
  if (!wanted.length) skip('reports', 'none requested ("reports": []).');
  for (const type of wanted) {
    if (type === 'cost' && !hasCost) {
      // Missing cost is not zero cost: say why there is no report instead of writing an empty one.
      skip('report:cost', `the inventory holds no cost (${defaultProfile().cli.discoveryOptions.cost ? `discovery was not run with ${defaultProfile().cli.discoveryOptions.cost}, or cost could not be read` : 'cost was not read'}).`);
      warnings.push({ step: 'report:cost', code: null, message: 'No cost report: the inventory holds no cost.' });
      continue;
    }
    step(`report:${type}`, ['report', inventoryPath, `--type=${type}`, `--out=${join(runDir, 'reports', `${type}.pdf`)}`, ...pdfArgs, ...selection, ...ruleArgs],
      // A large details report is an index and one page per group in a folder beside it (report --split).
      { dir: join(runDir, 'reports'), match: (p) => p === `reports/${type}.html` || p === `reports/${type}.pdf` || p.startsWith(`reports/${type}-groups/`), entry: `reports/${type}.html` });
  }

  // 3. Exports.
  if (settings.exports.length) step('export', ['export', inventoryPath, `--format=${settings.exports.join(',')}`, `--out=${join(runDir, 'exports')}`, ...selection, ...ruleArgs], { dir: join(runDir, 'exports') });
  else skip('export', 'none requested ("exports": []).');

  // 4. Snapshot, and what changed since the previous one.
  let snapshot = null;
  let snapshotFailed = false;
  // What the documents compare with: the inventory named on the command line, else the previous snapshot.
  let baseline = compareWith ?? null;
  if (!settings.store) {
    skip('snapshot', 'no snapshot store configured ("snapshots": { "store": ... }).');
  } else if (!snapshots?.api) {
    snapshotFailed = true;
    const message = `${snapshots?.reason ?? 'The snapshot store is not available.'} No snapshot was saved and nothing was compared. Everything else was written.`;
    steps.push({ id: 'snapshot', status: 'unavailable', exitCode: null, durationMs: 0, outputs: [], errorCode: 'SA_SNAPSHOT_UNAVAILABLE', message });
    warn('snapshot', 'SA_SNAPSHOT_UNAVAILABLE', message);
  } else {
    const t0 = Date.now();
    logger.info('snapshot', 'Step started');
    try {
      const saved = await snapshots.api.save(settings.store, inventoryPath, { label: settings.profile ?? undefined });
      const previous = saved.previous && saved.previous.inventoryPath && existsSync(saved.previous.inventoryPath) ? saved.previous : null;
      if (previous && !baseline) baseline = previous.inventoryPath;
      snapshot = { id: saved.id, alreadyStored: saved.existing, previous: previous?.id ?? null, complete: saved.complete, resourcesPartial: saved.resourcesPartial, notRead: saved.notRead, changes: null };
      steps.push({ id: 'snapshot', status: 'ok', exitCode: 0, durationMs: Date.now() - t0, outputs: [] });
      logger.info('snapshot', saved.existing ? 'This inventory was already in the store' : 'Snapshot saved', { snapshot: saved.id, previous: snapshot.previous, inStore: saved.total, durationMs: Date.now() - t0 });
      // A partial resource list is said, never hidden and never a failure: the snapshot is kept and compared.
      if (saved.resourcesPartial) warn('snapshot', 'SA_SNAPSHOT_PARTIAL', PARTIAL_RESOURCES);
      else if (saved.complete === false) logger.info('snapshot', 'Another part of this inventory was refused or failed; the resources were read in full.', { notRead: saved.notRead.length });
      if (previous) {
        const json = step('compare:summary', ['diff', previous.inventoryPath, inventoryPath, '--json'], { dir: join(runDir, 'changes') });
        if (json.record.status === 'ok') {
          // Counts only. What changed is in the change report, not in run.json or the log.
          try { snapshot.changes = changeCounts(JSON.parse(json.stdout)); } catch { /* the report below still says what changed */ }
        } else snapshotFailed = true;
        const html = step('compare', ['diff', previous.inventoryPath, inventoryPath, `--out=${join(runDir, 'changes', 'change-report.pdf')}`, ...pdfArgs], { dir: join(runDir, 'changes'), entry: 'changes/change-report.html' });
        if (html.record.status === 'failed') snapshotFailed = true;
      } else {
        skip('compare', 'no earlier snapshot in the store: nothing to compare with yet.');
      }
      // Retention of snapshots: counted here, never applied here. Only `snapshot prune` deletes history.
      if (settings.retention.snapshots || settings.retention.days) {
        try {
          const beyond = await snapshots.api.beyondRetention(settings.store, { keep: settings.retention.snapshots, days: settings.retention.days });
          snapshot.beyondRetention = beyond;
          if (beyond > 0) logger.info('snapshot', `${beyond} snapshot(s) are beyond the retention rule. They are kept until you run: ${pruneCommand(settings)}`, { beyondRetention: beyond });
        } catch (err) { warn('snapshot', 'SA_RETENTION_FAILED', `The retention rule could not be checked: ${safeText(err.message)}`); }
      }
    } catch (err) {
      snapshotFailed = true;
      // Another command holding the store is its own failure: nothing is wrong with the store, try again later.
      const locked = err?.code === SNAPSHOT_LOCKED;
      const code = locked ? 'SA_SNAPSHOT_LOCKED' : 'SA_SNAPSHOT_FAILED';
      const message = locked ? `The snapshot store is locked by another SpartanAtlas command, so no snapshot was saved. Everything else was written. ${safeText(err.message)}` : `The snapshot could not be saved: ${safeText(err.message)}`;
      steps.push({ id: 'snapshot', status: 'failed', exitCode: null, durationMs: Date.now() - t0, outputs: [], errorCode: code, message });
      warnings.push({ step: 'snapshot', code, message });
      logger.error('snapshot', ERROR_TEXT[code], { code });
      onProblem?.('snapshot', message);
    }
  }

  // 5. Documents (docs/documentation.md). After the snapshot, so "changes" can compare with the previous one.
  const documents = [];
  for (const d of settings.documents ?? []) {
    const id = `document:${d.name}`;
    const dir = join(runDir, 'documents', d.name);
    const args = ['document', inventoryPath, `--out=${dir}`, `--format=${d.formats.join(',')}`,
      ...(d.profile ? [`--profile=${d.profile}`] : []), ...(d.sections ? [`--sections=${d.sections.join(',')}`] : []), ...(d.exclude.length ? [`--exclude=${d.exclude.join(',')}`] : []),
      ...(d.detail ? [`--detail=${d.detail}`] : []), ...(d.template ? [`--template=${d.template}`] : []), ...(baseline ? [`--compare=${baseline}`] : []),
      ...selectionArgs(d.selection ?? settings.selection), ...ruleArgs];
    logger.info(id, 'Step started');
    const r = runCommand(bin, args, { cwd, timeoutMs: stepTimeoutMs });
    const outputs = filesUnder(dir, runDir);
    // One line per format asked for: written or not, and why not.
    const files = d.formats.map((format) => {
      const file = outputs.find((f) => f.path.endsWith(`.${format}`));
      if (file) return { format, path: file.path, status: 'written' };
      const noBrowser = format === 'pdf' && r.exitCode === 4;
      return { format, path: null, status: noBrowser ? 'not-printed' : 'failed', errorCode: noBrowser ? 'SA_PDF_UNAVAILABLE' : r.exitCode === 2 ? 'SA_DOCUMENT_INVALID' : 'SA_DOCUMENT_FAILED' };
    });
    const failed = files.filter((f) => f.status === 'failed');
    const record = { id, status: 'ok', exitCode: r.exitCode, durationMs: r.durationMs, outputs, files, comparedWith: baseline ? basename(baseline) : null };
    if (r.timedOut) Object.assign(record, { status: 'failed', errorCode: 'SA_STEP_TIMEOUT', message: `Stopped after ${Math.round(stepTimeoutMs / 1000)} seconds.` });
    else if (r.startError) Object.assign(record, { status: 'failed', errorCode: 'SA_STEP_FAILED', message: `The step could not be started: ${safeText(r.startError)}.` });
    else if (failed.length || ![0, 4].includes(r.exitCode)) Object.assign(record, { status: 'failed', errorCode: r.exitCode === 2 ? 'SA_DOCUMENT_INVALID' : 'SA_DOCUMENT_FAILED', message: r.message || `Ended with exit code ${r.exitCode}.` });
    steps.push(record);
    documents.push({ name: d.name, profile: d.profile, status: record.status, files, ...(record.errorCode ? { errorCode: record.errorCode } : {}) });
    const data = { status: record.status, exitCode: record.exitCode, durationMs: record.durationMs, files: outputs.length, ...(record.errorCode ? { code: record.errorCode } : {}) };
    if (record.status === 'ok') logger.info(id, 'Step finished', data);
    else {
      logger.error(id, 'Step failed', data);
      warnings.push({ step: id, code: record.errorCode, message: record.message });
      onProblem?.(id, record.message);
    }
    // A PDF that could not be printed is said, with the other formats written: it is not a failure of the run.
    if (record.status === 'ok' && files.some((f) => f.status === 'not-printed')) warn(id, 'SA_PDF_UNAVAILABLE', 'The document was written in its other formats; the PDF could not be printed. Install Chrome, Edge or Chromium, or leave "pdf" out of its formats.');
  }

  // ---- Result -------------------------------------------------------------------------
  const outputSteps = steps.filter((s) => !/^(snapshot|compare)/.test(s.id));
  const outputTrouble = outputSteps.some((s) => s.status === 'failed' || s.status === 'degraded');
  const exitCode = outputTrouble ? EXIT.PARTIAL : snapshotFailed ? EXIT.SNAPSHOT : EXIT.OK;
  const finishedAt = now();
  const summary = {
    schema: RUN_SCHEMA,
    generator,
    runId: outDir ? null : runId,
    profile: settings.profile,
    status: exitCode === EXIT.OK ? 'ok' : (outputSteps.some((s) => s.status === 'ok') ? 'partial' : (exitCode === EXIT.SNAPSHOT ? 'partial' : 'failed')),
    exitCode,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt - startedAt),
    inventory: {
      file: basename(inventoryPath),
      bytes: inventoryBytes.length,
      sha256: createHash('sha256').update(inventoryBytes).digest('hex'),
      retrievedAt: graph?.sources?.[0]?.retrievedAt ?? null,
      // Counts of what the run covered, after the profile's selection.
      resources: resolvedNodes,
      ...(childRecords ? { childRecords } : {}),
      links: (graph?.edges ?? []).length,
      findings: (graph?.findings ?? []).length,
    },
    configuration: configPath ? basename(configPath) : null,
    settings: {
      diagrams: settings.diagrams, ...(settings.classic === false ? { classic: false } : {}), reports: settings.reports, exports: settings.exports, pdf: settings.pdf,
      selection: settings.selection, snapshotStore: Boolean(settings.store),
      discoveryProfile: settings.discovery ? basename(settings.discovery) : null,
      organisation: settings.branding?.organisation ?? null,
      documents: (settings.documents ?? []).map((d) => d.name),
    },
    // Your own rules, when a rule file was given: counted apart, never with what the inventory holds.
    rules: rules?.file ? { file: basename(rules.file), set: rules.set ?? null, rules: rules.count ?? null, potentialFindings: rules.findings ?? null } : null,
    documents,
    output: runDir,
    steps,
    snapshot,
    warnings,
    log: { format: logger.format, file: logger.file },
  };
  const write = (file) => {
    // Written whole or not at all: a scheduler that reads it never sees half a file.
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(summary, null, 2) + '\n', { mode: FILE_MODE });
    renameSync(tmp, file);
  };
  // The steps are other processes and write with the account's default access. The run
  // folder holds inventory data, so everything in it is made the owner's only.
  ownerOnly(runDir);
  write(join(runDir, RUN_FILE));
  if (!outDir) {
    write(join(settings.output, LAST_RUN_FILE));
    if (settings.retention.runs) {
      try {
        const removed = pruneRuns(settings.output, settings.profile, settings.retention.runs);
        if (removed.length) logger.info('retention', 'Older runs removed', { removed: removed.length, kept: settings.retention.runs });
      } catch (err) { warn('retention', 'SA_RETENTION_FAILED', `Older runs could not be removed: ${safeText(err.code ?? err.message)}`); }
    }
  }
  logger[exitCode === EXIT.OK ? 'info' : 'warn']('run', exitCode === EXIT.OK ? 'Run finished' : 'Run finished with problems', {
    status: summary.status, exitCode, durationMs: summary.durationMs, summary: join(runDir, RUN_FILE), steps: steps.length,
    failed: steps.filter((s) => s.status === 'failed').length, files: steps.reduce((n, s) => n + s.outputs.length, 0),
  });
  return { exitCode, summary, runDir };
}

/** The command that applies the configured snapshot retention. `run` prints it; the user (or their schedule) runs it. */
export function pruneCommand(settings, quote = (x) => JSON.stringify(x)) {
  return ['spartanatlas snapshot prune', `--store=${quote(settings.store)}`,
    ...(settings.retention.snapshots ? [`--keep=${settings.retention.snapshots}`] : []),
    ...(settings.retention.days ? [`--older-than=${settings.retention.days}`] : []), '--yes'].join(' ');
}

/** The numbers of a comparison, without any name or value. */
export function changeCounts(diff) {
  const s = diff?.summary ?? {};
  const n = (v) => (Number.isFinite(v) ? v : null);
  return {
    identical: Boolean(s.identical),
    resources: { added: n(s.resources?.added), removed: n(s.resources?.removed), modified: n(s.resources?.modified) },
    propertyChanges: n(s.changes),
    links: { added: n(s.links?.added), removed: n(s.links?.removed) },
    roleAssignments: { added: n(s.permissions?.added), removed: n(s.permissions?.removed) },
    findings: { new: n(s.findings?.added), resolved: n(s.findings?.resolved) },
    containers: { added: n(s.containers?.added), removed: n(s.containers?.removed) },
    // Only when both inventories carry the same tag filter (else null): resources that no longer match it (deleted, or
    // the tag was removed or changed) and that now match it (new, or newly tagged). Never counted as removed or added.
    leftFilter: n(s.leftFilter), joinedFilter: n(s.joinedFilter),
    // What one of the two inventories did not read or cover: never counted as added, removed or resolved above.
    // `identical: true` with a number here means "no difference in what both sides read", not "nothing changed".
    notCompared: { resources: n(s.notCompared?.resources) ?? 0, links: n(s.notCompared?.links) ?? 0, findings: n(s.notCompared?.findings) ?? 0, containers: n(s.notCompared?.containers) ?? 0 },
  };
}
