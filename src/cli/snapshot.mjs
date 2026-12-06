// `spartanatlas snapshot ...`: a local history of inventories (src/snapshot/store.mjs).
// Everything here reads and writes one folder on this computer and nothing else.

import { existsSync, readFileSync, mkdirSync, statSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, sep } from 'node:path';
import { openStore, storePath, atomicWrite, isSnapshotId, STORE_ENV, DEFAULT_STORE, LOCKED } from '../snapshot/store.mjs';
import { historyPage } from '../snapshot/history-page.mjs';
import { formatMoney } from '../analysis/cost.mjs';
import { diff } from './commands.mjs';
import { profileOf } from '../providers/registry.mjs';
import { NO_RESOURCES } from './empty-inventory.mjs';

// The provider's words for a set of snapshots: the store records each inventory's format, which names the provider.
const wordsOf = (entries) => profileOf({ format: entries.find((e) => e?.schemas?.inventory)?.schemas.inventory }).text;
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const posix = (p) => p.split(sep).join('/');
// Relative to the current folder when the file is below it, otherwise the full path.
const shown = (p) => { const rel = relative(process.cwd(), resolve(p)); return rel && !rel.startsWith('..') ? posix(rel) : posix(resolve(p)); };
const print = (lines) => process.stdout.write((Array.isArray(lines) ? lines.join('\n') : lines) + '\n');
const note = (text) => process.stderr.write(`spartanatlas: ${text}\n`);
const when = (iso) => String(iso ?? '').replace('T', ' ').replace(/:\d\dZ$/, 'Z');

export const SNAPSHOT_COMMANDS = ['save', 'list', 'show', 'compare', 'timeline', 'report', 'prune', 'export', 'import', 'verify'];

/** Exit code when another command is writing to the store. */
export const EXIT_LOCKED = 5;

export const SNAPSHOT_USAGE = `Usage:
  spartanatlas snapshot save <inventory.json> [--label <text>]
  spartanatlas snapshot list [--json]
  spartanatlas snapshot show <id> [--json]
  spartanatlas snapshot compare [<earlier> <later>] [--since <id|date>] [--out <change-report.pdf>] [--html-only] [--json]
  spartanatlas snapshot timeline [--json]
  spartanatlas snapshot report [--out <history.html>]
  spartanatlas snapshot prune --keep <n> | --older-than <days> [--dry-run] [--yes]
  spartanatlas snapshot export <id...> | --all --out <file.zip>
  spartanatlas snapshot import <file.zip>
  spartanatlas snapshot verify [--repair]

Every form takes --store <folder>. Without it the folder is $${STORE_ENV}, or ./${DEFAULT_STORE}.
<earlier> and <later> are each a snapshot ID (or the start of one), "latest", "previous", or an inventory file.`;

const storeOf = (ctx, values) => openStore(storePath({ store: values.store }));

// The entries, with a word on stderr when the manifest had to be worked out from the files.
function entriesOf(store) {
  const state = store.state();
  if (state.recovered) note(`The manifest of ${shown(store.dir)} is ${state.state === 'missing' ? 'missing' : 'not readable'}; the list below was read from the inventory files. Run "spartanatlas snapshot verify --repair" to write it again.`);
  return state.entries;
}

const completeness = (e) => (e.complete !== false ? '' : `  INCOMPLETE (${e.notRead.filter((s) => s.status === 'denied' || s.status === 'error').map((s) => `${s.section}: ${s.status}`).join(', ') || 'part of the scope was not read'})${e.resourcesPartial ? '; the resource list is partial' : ''}`);
// "N resources" or "N resources and M child records", from the counts a snapshot stores.
const countText = (c) => `${c.resources} resources${c.childRecords ? ` and ${c.childRecords} child records` : ''}`;
const entryLine = (e) => `${e.id}  ${when(e.taken)}  ${String(e.counts.resources).padStart(6)} resources${e.counts.childRecords ? ` and ${e.counts.childRecords} child records` : ''}  ${String(e.counts.findings.total).padStart(4)} findings${e.label ? `  "${e.label}"` : ''}${completeness(e)}`;

function save(ctx, [inventoryPath], values) {
  if (!inventoryPath) ctx.fail('snapshot save needs an inventory file.');
  const abs = resolve(inventoryPath);
  if (!existsSync(abs)) ctx.fail(`Inventory not found: ${inventoryPath}`);
  const store = storeOf(ctx, values);
  const { entry, existing } = store.save(readFileSync(abs), { label: values.label });
  print([
    existing ? `Already in ${shown(store.dir)} as ${entry.id}; nothing was copied.` : `Saved ${shown(abs)} to ${shown(store.dir)} as ${entry.id}`,
    `  taken ${when(entry.taken)}${entry.takenFrom === 'retrievedAt' ? '' : ' (the inventory records no retrievedAt, so this is the time it was saved)'}; scope: ${entry.scope.text}`,
    `  ${countText(entry.counts)}, ${entry.counts.links} links, ${entry.counts.findings.total} findings${entry.label ? `; label "${entry.label}"` : ''}`,
    ...(entry.counts.resources === 0 && !entry.counts.childRecords ? [`  ${NO_RESOURCES}`] : []),
    ...(entry.resourcesPartial ? ['  The resource list is partial: reading resources stopped before the end. A resource that is missing from it was not read; that does not show it is absent.'] : []),
    ...(entry.complete !== false ? [] : [`  This inventory is incomplete: ${entry.notRead.filter((s) => s.status === 'denied' || s.status === 'error').map((s) => `${s.section} (${s.status})`).join(', ') || 'part of the scope was not read'}. A comparison will not report what it did not read as removed.`]),
    '  The copy stays on this computer. Nothing is deleted from the store unless you run "snapshot prune".',
  ]);
}

function list(ctx, _rest, values) {
  const store = storeOf(ctx, values);
  const entries = entriesOf(store);
  if (values.json) return print(JSON.stringify(entries, null, 2));
  if (!entries.length) return print(`No snapshots in ${shown(store.dir)}. Save one with: spartanatlas snapshot save <inventory.json>`);
  print([...entries.map(entryLine), `${entries.length} snapshot(s) in ${shown(store.dir)}, oldest first.`]);
}

function pick(ctx, store, ref, entries) {
  const entry = store.resolve(ref, entries);
  if (!entry) ctx.fail(`No snapshot matches "${ref}" in ${shown(store.dir)}. List them with: spartanatlas snapshot list`, 3);
  return entry;
}

function show(ctx, [ref], values) {
  if (!ref) ctx.fail('snapshot show needs a snapshot ID, "latest" or "previous".');
  const store = storeOf(ctx, values);
  const e = pick(ctx, store, ref, entriesOf(store));
  store.read(e.id); // checks the file against its sha256
  if (values.json) return print(JSON.stringify(e, null, 2));
  const f = e.counts.findings;
  print([
    `${e.id}${e.label ? `  "${e.label}"` : ''}`,
    `  taken     ${when(e.taken)}${e.takenFrom === 'retrievedAt' ? '' : ' (time saved; the inventory records no retrievedAt)'}`,
    `  added     ${when(e.added)}`,
    `  scope     ${e.scope.text}`,
    `  counts    ${countText(e.counts)}, ${e.counts.links} links, ${e.counts.containers} containers, ${e.counts.roleAssignments} role assignments`,
    `  findings  ${f.total} (high ${f.high}, medium ${f.medium}, low ${f.low}, info ${f.info})`,
    `  cost      ${e.cost ? (e.cost.totals.map((t) => formatMoney(t.amount, t.currency)).join(' and ') || 'none reported') + (e.cost.period?.from ? ` for ${e.cost.period.from} to ${e.cost.period.to ?? '?'}` : '') : 'not read'}`,
    `  complete  ${e.complete === true ? 'yes' : e.complete === false ? 'no' : 'not recorded (written by an earlier version)'}${e.resourcesPartial ? '; the resource list is partial' : ''}${e.notRead.length ? `; not read: ${e.notRead.map((s) => `${s.section} (${s.status})`).join(', ')}` : ''}`,
    `  formats   ${e.schemas.inventory}, ${e.schemas.graph}`,
    `  file      ${shown(store.pathOf(e.id))} (${e.bytes} bytes)`,
    `  sha256    ${e.sha256} (checked)`,
  ]);
}

function compare(ctx, refs, values) {
  const store = storeOf(ctx, values);
  const entries = entriesOf(store);
  // A side of the comparison: a stored snapshot (checked against its sha256) or an inventory file.
  const side = (ref) => {
    const entry = store.resolve(ref, entries);
    if (entry) return { path: store.read(entry.id).path, entry };
    if (!isSnapshotId(ref) && existsSync(resolve(ref)) && statSync(resolve(ref)).isFile()) return { path: ref, entry: null };
    return ctx.fail(`"${ref}" is neither a snapshot in ${shown(store.dir)} nor an inventory file. List snapshots with: spartanatlas snapshot list`, 3);
  };
  let before; let after;
  if (values.since !== undefined) {
    if (refs.length > 1) ctx.fail('With --since, give at most one snapshot to compare to (the default is the latest).');
    const from = store.since(values.since, entries);
    if (!from.entry) ctx.fail(`No snapshot matches --since ${values.since} in ${shown(store.dir)}.`, 3);
    if (from.note) note(from.note);
    before = { path: store.read(from.entry.id).path, entry: from.entry };
    after = side(refs[0] ?? 'latest');
  } else if (refs.length === 0) {
    if (entries.length < 2) ctx.fail(`A comparison needs two snapshots; ${shown(store.dir)} holds ${entries.length}.`, 3);
    before = side('previous'); after = side('latest');
  } else if (refs.length === 2) {
    before = side(refs[0]); after = side(refs[1]);
  } else ctx.fail('snapshot compare needs two snapshots (the earlier one, then the later one), or --since <id|date>, or nothing to compare the two most recent.');
  if (before.entry && after.entry) {
    if (before.entry.id === after.entry.id) ctx.fail(`Both sides are snapshot ${after.entry.id}: there is nothing to compare.`, 3);
    if (before.entry.taken > after.entry.taken) note(`${before.entry.id} was taken after ${after.entry.id}; it is still read as the earlier side, so "added" and "removed" are swapped from what happened.`);
  }
  for (const s of [before, after]) if (s.entry && s.entry.complete === false) note(s.entry.resourcesPartial ? `Snapshot ${s.entry.id} holds only part of the resources. A resource it did not read is listed as not compared, never as removed or added.` : `Snapshot ${s.entry.id} is incomplete (${s.entry.notRead.filter((x) => x.status === 'denied' || x.status === 'error').map((x) => x.section).join(', ')} not read). Its resource list was read in full, so resources are compared as usual; the parts it did not read are not compared.`);
  // The same comparison, report and options as `spartanatlas diff`.
  return diff(ctx, [before.path, after.path], values);
}

function timeline(ctx, _rest, values) {
  const store = storeOf(ctx, values);
  const words = wordsOf(entriesOf(store));
  const rows = store.timeline();
  if (values.json) return print(JSON.stringify(rows, null, 2));
  if (!rows.length) return print(`No snapshots in ${shown(store.dir)}.`);
  const cost = (r) => (r.cost ? (r.cost.totals.map((t) => formatMoney(t.amount, t.currency)).join(' + ') || 'none reported') : 'not read');
  print([
    'taken              resources   links  findings (high/medium/low/info)  cost',
    ...rows.map((r) => `${when(r.taken).padEnd(18)} ${String(r.resources).padStart(9)} ${String(r.links).padStart(7)}  ${`${r.findings.total} (${r.findings.high}/${r.findings.medium}/${r.findings.low}/${r.findings.info})${r.findingsPartial ? '*' : ''}`.padEnd(31)}  ${cost(r)}${r.resourcesPartial ? '  PARTIAL RESOURCE LIST' : r.complete === false ? '  INCOMPLETE' : ''}${r.label ? `  "${r.label}"` : ''}`),
    `${rows.length} snapshot(s), oldest first.`,
    ...(rows.some((r) => r.findingsPartial) ? [`* ${capital(words.reportedServicesShort)} was not read for this snapshot, so its findings leave those out. Fewer findings here does not mean any were resolved.`] : []),
    ...(rows.some((r) => r.resourcesPartial) ? ['PARTIAL RESOURCE LIST: reading resources stopped before the end. Fewer resources or links in that row does not mean any were removed.'] : []),
    ...(rows.some((r) => r.complete === false && !r.resourcesPartial) ? ['INCOMPLETE: a part of discovery other than resources was refused or failed. The resource and link counts are whole; findings or cost may be missing.'] : []),
  ]);
}

function report(ctx, _rest, values) {
  const store = storeOf(ctx, values);
  entriesOf(store);
  const out = resolve(values.out ?? join('out', 'reports', 'snapshot-history.html'));
  if (!/\.html$/i.test(out)) ctx.fail('--out must end in .html');
  mkdirSync(dirname(out), { recursive: true });
  const rows = store.timeline();
  atomicWrite(out, historyPage({ rows, storeName: shown(store.dir), title: values.title, generator: ctx.generator, iconDataUri: ctx.brandUri() }));
  print([`Wrote ${shown(out)}`, `  ${rows.length} snapshot(s) from ${shown(store.dir)}; open it in a browser, no server needed`]);
}

function prune(ctx, _rest, values) {
  if (values.keep === undefined && values['older-than'] === undefined) {
    ctx.fail('snapshot prune deletes nothing without a rule: give --keep <n> (keep the newest n) or --older-than <days>. Add --yes to delete; without it the command only shows what would go.');
  }
  const number = (name, whole) => {
    if (values[name] === undefined) return undefined;
    const n = Number(values[name]);
    if (!/^\d+(\.\d+)?$/.test(String(values[name]).trim()) || !Number.isFinite(n) || (whole && (!Number.isInteger(n) || n < 1))) ctx.fail(`--${name} must be ${whole ? 'a whole number, 1 or more' : 'a number of days, 0 or more'}.`);
    return n;
  };
  const keep = number('keep', true);
  const olderThanDays = number('older-than', false);
  const store = storeOf(ctx, values);
  entriesOf(store);
  const plan = store.prunePlan({ keep, olderThanDays });
  const rule = [keep !== undefined && `keep the newest ${keep}`, olderThanDays !== undefined && `taken more than ${olderThanDays} day(s) ago`].filter(Boolean).join(' and ');
  const really = Boolean(values.yes) && !values['dry-run'];
  if (!plan.remove.length) return print(`Nothing to prune in ${shown(store.dir)} (${rule}); ${plan.keep.length} snapshot(s) kept.`);
  if (!really) {
    return print([
      `Would delete ${plan.remove.length} snapshot(s) from ${shown(store.dir)} (${rule}) and keep ${plan.keep.length}:`,
      ...plan.remove.map((e) => `  ${entryLine(e)}`),
      'Nothing was deleted. Run it again with --yes to delete them. To keep a copy first: spartanatlas snapshot export --all --out <file.zip>',
    ]);
  }
  // Decide again and delete under one lock, so a snapshot saved meanwhile is counted.
  const gone = store.locked(() => store.remove(store.prunePlan({ keep, olderThanDays }).remove.map((e) => e.id)));
  print([`Deleted ${gone.length} snapshot(s) from ${shown(store.dir)} (${rule}); ${plan.keep.length} kept:`, ...gone.map((e) => `  ${entryLine(e)}`)]);
}

function exportCmd(ctx, refs, values) {
  const store = storeOf(ctx, values);
  const entries = entriesOf(store);
  if (!values.out) ctx.fail('snapshot export needs --out <file.zip>.');
  if (!/\.zip$/i.test(values.out)) ctx.fail('--out must end in .zip');
  if (values.all ? refs.length > 0 : refs.length === 0) ctx.fail('snapshot export needs snapshot IDs, or --all (not both).');
  const picked = values.all ? entries : refs.map((r) => pick(ctx, store, r, entries));
  if (!picked.length) ctx.fail(`No snapshots in ${shown(store.dir)} to export.`, 3);
  const out = resolve(values.out);
  mkdirSync(dirname(out), { recursive: true });
  const zip = store.exportZip(picked.map((e) => e.id));
  atomicWrite(out, zip);
  print([
    `Wrote ${shown(out)} (${new Set(picked.map((e) => e.id)).size} snapshot(s), ${zip.length} bytes)`,
    `  The archive holds the inventories as they were saved, including ${wordsOf(picked).secretsInInventory}. Treat it like the inventories themselves.`,
  ]);
}

function importCmd(ctx, [zipPath], values) {
  if (!zipPath) ctx.fail('snapshot import needs a .zip file written by "snapshot export".');
  const abs = resolve(zipPath);
  if (!existsSync(abs) || !statSync(abs).isFile()) ctx.fail(`File not found: ${zipPath}`);
  const store = storeOf(ctx, values);
  const { imported, skipped } = store.importZip(readFileSync(abs));
  print([
    `Imported ${imported.length} snapshot(s) from ${shown(abs)} into ${shown(store.dir)}.`,
    ...imported.map((e) => `  ${entryLine(e)}`),
    ...skipped.map((s) => `  skipped ${s.id}: ${s.reason}`),
    '  Each inventory was checked against its sha256 and the inventory rules before it was accepted.',
  ]);
}

function verify(ctx, _rest, values) {
  const store = storeOf(ctx, values);
  const r = store.verify({ repair: Boolean(values.repair) });
  if (values.json) print(JSON.stringify(r, null, 2));
  else {
    const what = (p) => `  ${p.id ?? p.file ?? 'manifest'}: ${p.problem}`;
    const lines = [`${shown(r.dir)}: manifest ${r.manifest === 'empty' ? 'not written yet (the store is empty)' : r.manifest}; ${r.ok} of ${r.checked} listed snapshot(s) match their sha256.`];
    if (r.problems.length) lines.push(`${r.problems.length} problem(s):`, ...r.problems.map(what));
    else lines.push('No problems found.');
    if (r.repaired) {
      lines.push(`Repaired: the manifest was written again from the inventory files and now lists ${r.entries.length} snapshot(s).`);
      if (r.recovered.length) lines.push(`  added to the manifest: ${r.recovered.join(', ')}`);
      if (r.dropped.length) lines.push(`  no longer listed (file missing or changed): ${r.dropped.join(', ')}`);
      if (r.leftOut.length) lines.push('  left where they are and not listed:', ...r.leftOut.map((p) => `  ${what(p)}`));
      lines.push('  No inventory file was changed or deleted.');
    } else {
      if (r.repairable) lines.push('Run "spartanatlas snapshot verify --repair" to write the manifest again from the inventory files. A repair never changes or deletes an inventory.');
      const manual = r.problems.filter((p) => p.repairable === false).length;
      if (manual) lines.push(`${manual} of these a repair does not change: the file is left where it is and is not listed as a snapshot. Restore it from a copy, or remove it yourself.`);
    }
    print(lines);
  }
  const unresolved = r.repaired ? r.leftOut.length + r.dropped.length : r.problems.length;
  if (unresolved) process.exit(2);
}

const HANDLERS = { save, list, show, compare, timeline, report, prune, export: exportCmd, import: importCmd, verify };

/** Entry point for `spartanatlas snapshot <what> ...`. */
export function snapshot(ctx, [what, ...rest], values) {
  if (!what || what === 'help') return print(SNAPSHOT_USAGE);
  const handler = Object.hasOwn(HANDLERS, what) ? HANDLERS[what] : null;
  if (!handler) ctx.fail(`unknown snapshot command "${what}".\n\n${SNAPSHOT_USAGE}`);
  try {
    return handler(ctx, rest, values);
  } catch (err) {
    // Another command holds the store: its own exit code, so a scheduled run can tell "busy" from "broken".
    if (err?.code === LOCKED) return ctx.fail(err.message, EXIT_LOCKED);
    throw err;
  }
}
