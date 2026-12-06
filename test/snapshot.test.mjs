// The local snapshot history: the store (src/snapshot/store.mjs), the hostile-input
// ZIP reader (src/util/zip-read.mjs), `spartanatlas snapshot ...`, and the change
// intelligence that keeps an incomplete snapshot from looking like deletions.
// Every name, ID and label here is invented. Nothing leaves the temporary folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { compareSnapshots, compareRecords, changeOverlay, readCoverage, VOLATILE_FIELDS, CATEGORIES } from '../src/analysis/diff.mjs';
import { saveSnapshot, listSnapshots, pruneSnapshots } from '../src/snapshot/store.mjs';
import { openStore, storePath, cleanLabel, describeInventory, atomicWrite, sha256, timelineRow, ID_PATTERN, STORE_FORMAT, LABEL_MAX } from '../src/snapshot/store.mjs';
import { changeReport } from '../src/report/pages.mjs';
import { LOCKED, LOCK_STALE_MS } from '../src/snapshot/store.mjs';
import { summaryReport, governanceReport, auditReport } from '../src/report/pages.mjs';
import { scopeText, coverageRows, resourcesPartial, PARTIAL_RESOURCES_TEXT } from '../src/report/shell.mjs';
import { indexPage } from '../src/render/index-page.mjs';
import { historyPage } from '../src/snapshot/history-page.mjs';
import { readZipSafe, unsafeEntryName, ZipRejected } from '../src/util/zip-read.mjs';
import { zipSync, crc32 } from '../src/util/zip-write.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const BASELINE = join(ROOT, 'examples', 'azure-governance', 'baseline.json');

const SUB_A = '44444444-4444-4444-4444-444444444444';
const SUB_B = '55555555-5555-5555-5555-555555555555';
const rid = (sub, type, name) => `/subscriptions/${sub}/resourceGroups/rg-snap/providers/${type}/${name}`;
const res = (sub, type, name, extra = {}) => ({ id: rid(sub, type, name), name, type: type.toLowerCase(), location: 'westus3', resourceGroup: 'rg-snap', subscriptionId: sub, ...extra });
const VNET = 'Microsoft.Network/virtualNetworks';
const STORAGE = 'Microsoft.Storage/storageAccounts';
const inventory = (resources, extra = {}) => JSON.stringify({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', resources, ...extra }, null, 2);
const snap = (text) => ({ graph: normalizeAzureInventory(text, { sourcePath: 'fixture.json' }), inventory: JSON.parse(text) });
// Three small inventories a week apart.
const day = (n) => `2026-11-${String(n).padStart(2, '0')}T08:30:00Z`;
const inv = (n, resources = [res(SUB_A, VNET, 'vnet-a'), res(SUB_A, STORAGE, `st${n}`)], extra = {}) => inventory(resources, { retrievedAt: day(n), scope: { subscriptions: [{ id: SUB_A, name: 'Contoso Snapshots' }] }, ...extra });

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-snap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// Every file below a folder, as sorted relative paths.
const tree = (dir, base = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1).split('\\').join('/')])).sort() : []);
const run = (args, opts = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8', ...opts });

// ---- Store ---------------------------------------------------------------------

test('store: save, list, read back byte for byte, and save again without a second copy', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir, { now: () => new Date('2026-12-01T10:00:00Z') });
  assert.deepEqual(store.list(), [], 'opening a store that does not exist writes nothing');
  assert.equal(existsSync(dir), false);

  const text = inv(7);
  const { entry, existing } = store.save(text, { label: 'first week' });
  assert.equal(existing, false);
  assert.match(entry.id, ID_PATTERN);
  assert.equal(entry.id, `20261107T083000Z-${sha256(Buffer.from(text)).slice(0, 8)}`);
  assert.deepEqual(
    { taken: entry.taken, added: entry.added, label: entry.label, sha256: entry.sha256, bytes: entry.bytes, schemas: entry.schemas, complete: entry.complete, file: entry.file },
    { taken: '2026-11-07T08:30:00Z', added: '2026-12-01T10:00:00Z', label: 'first week', sha256: sha256(Buffer.from(text)), bytes: Buffer.byteLength(text), schemas: { inventory: 'spartanatlas.azure-inventory/v1', graph: 'spartanatlas.graph/v1' }, complete: null, file: `inventories/${entry.id}.json` },
  );
  assert.equal(entry.resourcesPartial, false);
  // The fixture has no top-level `complete` (an inventory from an earlier version): neither complete nor incomplete.
  assert.equal(store.save(inv(28, undefined, { complete: true })).entry.complete, true);
  store.remove([store.resolve('latest').id]);
  assert.equal(entry.scope.text, 'Contoso Snapshots');
  assert.equal(entry.counts.resources, 2);
  assert.equal(entry.cost, null, 'an inventory without cost records no cost, not zero');
  // Governance was not asked for: that is recorded, and it does not make the snapshot incomplete.
  assert.deepEqual(entry.notRead.map((s) => `${s.section}:${s.status}`), ['advisor:not-requested', 'policy:not-requested', 'roleAssignments:not-requested', 'security:not-requested']);

  assert.deepEqual(tree(dir), ['index.json', `inventories/${entry.id}.json`, `inventories/${entry.id}.meta.json`]);
  const manifest = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  assert.equal(manifest.format, STORE_FORMAT);
  assert.deepEqual(manifest.snapshots, [entry]);
  assert.equal(readFileSync(join(dir, entry.file), 'utf8'), text, 'the copy is the inventory, unchanged');
  assert.equal(store.read(entry.id).text, text);

  // The same bytes again: no second copy; a new label replaces the old one.
  const again = store.save(Buffer.from(text), { label: 'renamed' });
  assert.deepEqual([again.existing, again.entry.id, again.entry.label, store.list().length], [true, entry.id, 'renamed', 1]);
  assert.equal(store.save(text).entry.label, 'renamed', 'saving without a label keeps the label');

  // IDs sort by the time the inventory was taken, not by the order of saving.
  const late = store.save(inv(21)).entry;
  const early = store.save(inv(1)).entry;
  assert.deepEqual(store.list().map((e) => e.id), [early.id, entry.id, late.id]);
  assert.deepEqual([store.resolve('latest').id, store.resolve('previous').id, store.resolve(early.id.slice(0, 8)).id], [late.id, entry.id, early.id]);
  assert.equal(store.resolve('20991231'), null);
  assert.throws(() => store.resolve('2026'), /3 snapshots start with "2026"/);
  assert.deepEqual([store.since('2026-11-10').entry.id, store.since('2026-11-07T08:30:00Z').entry.id, store.since(late.id).entry.id], [entry.id, entry.id, late.id]);
  const tooEarly = store.since('2020-01-01');
  assert.equal(tooEarly.entry.id, early.id);
  assert.match(tooEarly.note, /No snapshot was taken on or before 2020-01-01/);
});

test('store: what is not an inventory is not saved', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir);
  assert.throws(() => store.save('{ not json'), /Not valid JSON/);
  assert.throws(() => store.save(JSON.stringify({ format: 'something-else', resources: [] })), /Not a SpartanAtlas Azure inventory/);
  assert.throws(() => store.save(inventory([{ id: 'not-an-arm-id', name: 'x', type: 'y' }])), /not an Azure resource ID/);
  assert.equal(existsSync(dir), false, 'nothing was written');
  // An inventory without retrievedAt is filed under the time it was saved, and says so.
  const s2 = openStore(dir, { now: () => new Date('2026-12-02T03:04:05Z') });
  const e = s2.save(inventory([res(SUB_A, VNET, 'vnet-a')])).entry;
  assert.deepEqual([e.id.slice(0, 16), e.taken, e.takenFrom], ['20261202T030405Z', '2026-12-02T03:04:05Z', 'not recorded in the inventory']);
  assert.equal(s2.save(inventory([res(SUB_A, VNET, 'vnet-a')])).existing, true, 'the same bytes are still recognised');
});

test('store: labels and IDs cannot reach outside the store', (t) => {
  const base = temp(t);
  const dir = join(base, 'store');
  const store = openStore(dir);
  const hostile = ['../../../etc/passwd', '..\\..\\windows\\system32', '/absolute/path', 'a\u0000b', 'line\nbreak\r\n\ttab', '\u001b[31mred\u001b[0m', '\u202Egnp.exe', '<script>alert(1)</script>', 'x'.repeat(5000), 'CON', '.', '..'];
  hostile.forEach((label, i) => {
    const e = store.save(inv(i + 1), { label }).entry;
    assert.match(e.id, ID_PATTERN, 'the ID never contains any part of the label');
    assert.equal(/[\u0000-\u001f\u007f\u202e]/.test(e.label), false, `control characters are removed from ${JSON.stringify(label.slice(0, 20))}`);
    assert.ok(e.label.length <= LABEL_MAX);
  });
  assert.equal(cleanLabel('  a \n b\t\u0007 c  '), 'a b c');
  assert.equal(cleanLabel(undefined), '');
  assert.equal(cleanLabel('../../x'), '../../x', 'a label is kept as text; it is never part of a path');
  // Only the store's own files exist, and nothing appeared beside the store.
  assert.deepEqual(readdirSync(base), ['store']);
  assert.ok(tree(dir).every((f) => f === 'index.json' || /^inventories\/\d{8}T\d{6}Z-[0-9a-f]{8}(\.meta)?\.json$/.test(f)), tree(dir).join(', '));

  // IDs are checked before they are turned into a path.
  writeFileSync(join(base, 'secret.json'), inv(30));
  for (const bad of ['../secret', '../../secret.json', '/etc/passwd', '20261107T083000Z-zzzzzzzz', '20261107T083000Z-0000000a/../../x', '', 'latest/..']) {
    assert.throws(() => store.read(bad), /is not a snapshot ID/, bad);
    assert.throws(() => store.remove([bad]), /is not a snapshot ID/, bad);
    assert.throws(() => store.exportZip([bad]), /is not a snapshot ID/, bad);
    assert.throws(() => store.pathOf(bad), /is not a snapshot ID/, bad);
    assert.equal(store.resolve(bad), null, bad);
  }
  assert.ok(existsSync(join(base, 'secret.json')));

  // A manifest that points an entry at a file outside the store is not believed:
  // the path always comes from the ID.
  const manifest = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  manifest.snapshots[0].file = '../secret.json';
  writeFileSync(join(dir, 'index.json'), JSON.stringify(manifest));
  const first = store.list()[0];
  assert.equal(first.file, `inventories/${first.id}.json`);
  assert.equal(store.read(first.id).path, join(dir, 'inventories', `${first.id}.json`));
  // And one with an ID that is not an ID is treated as corrupt, not followed.
  manifest.snapshots[0].id = '../../secret';
  writeFileSync(join(dir, 'index.json'), JSON.stringify(manifest));
  assert.deepEqual([store.state().recovered, store.state().state, store.list().length], [true, 'corrupt', hostile.length]);
});

test('store: a missing or corrupt manifest is rebuilt from the files, labels included', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir, { now: () => new Date('2026-12-01T10:00:00Z') });
  const a = store.save(inv(1), { label: 'one' }).entry;
  const b = store.save(inv(8), { label: 'two' }).entry;
  const before = store.list();
  assert.deepEqual(store.verify().problems, []);

  for (const [name, damage, state] of [
    ['missing', () => rmSync(join(dir, 'index.json')), 'missing'],
    ['cut short', () => writeFileSync(join(dir, 'index.json'), readFileSync(join(dir, 'index.json'), 'utf8').slice(0, 200)), 'corrupt'],
    ['not a manifest', () => writeFileSync(join(dir, 'index.json'), '{"format":"other","snapshots":[]}'), 'corrupt'],
    ['empty file', () => writeFileSync(join(dir, 'index.json'), ''), 'corrupt'],
  ]) {
    damage();
    // Reading still works, from the files, and says that it had to.
    assert.deepEqual(store.state().recovered, true, name);
    assert.deepEqual(store.list(), before, `${name}: entries, labels and times come back from the files`);
    const check = store.verify();
    assert.equal(check.manifest, state, name);
    assert.ok(check.problems.length >= 1 && check.repaired === false, name);
    const fixed = store.verify({ repair: true });
    assert.deepEqual([fixed.repaired, fixed.entries.map((e) => e.id), fixed.leftOut, fixed.dropped], [true, [a.id, b.id], [], []], name);
    assert.deepEqual([store.state().recovered, store.verify().problems], [false, []], name);
    assert.deepEqual(store.list(), before, name);
  }

  // Without its meta file a snapshot keeps everything that can be read from the inventory; the label is gone.
  rmSync(join(dir, 'index.json'));
  rmSync(join(dir, 'inventories', `${a.id}.meta.json`));
  const fixed = store.verify({ repair: true });
  assert.deepEqual(fixed.entries.map((e) => [e.id, e.label, e.sha256]), [[a.id, '', a.sha256], [b.id, 'two', b.sha256]]);
  assert.ok(existsSync(join(dir, 'inventories', `${a.id}.meta.json`)), 'the meta file is written again');

  // A manifest written by a newer version is not overwritten or guessed at.
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ format: 'spartanatlas.snapshots/v2', snapshots: [] }));
  assert.throws(() => store.list(), /written in format spartanatlas\.snapshots\/v2/);
  assert.throws(() => store.save(inv(15)), /written in format spartanatlas\.snapshots\/v2/);
  assert.throws(() => store.verify({ repair: true }), /written in format spartanatlas\.snapshots\/v2/);
});

test('store: an inventory changed after it was saved is refused, reported, and never deleted by a repair', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir);
  const a = store.save(inv(1)).entry;
  const b = store.save(inv(8)).entry;
  const file = join(dir, 'inventories', `${a.id}.json`);
  const tampered = readFileSync(file, 'utf8').replace('vnet-a', 'vnet-z');
  writeFileSync(file, tampered);
  assert.throws(() => store.read(a.id), /does not match its recorded sha256/);
  assert.throws(() => store.exportZip([a.id, b.id]), /does not match its recorded sha256/);
  assert.equal(store.read(b.id).entry.id, b.id);
  const check = store.verify();
  assert.deepEqual([check.checked, check.ok, check.problems.map((p) => p.id)], [2, 1, [a.id]]);
  assert.match(check.problems[0].problem, /changed after it was saved/);
  const fixed = store.verify({ repair: true });
  assert.deepEqual([fixed.entries.map((e) => e.id), fixed.dropped, fixed.leftOut.map((p) => p.id)], [[b.id], [a.id], [a.id]]);
  assert.equal(readFileSync(file, 'utf8'), tampered, 'the changed file is left exactly where and as it is');

  // A file the manifest does not know: reported, then taken in by a repair when it is sound.
  const c = describeInventory(inv(15));
  writeFileSync(join(dir, 'inventories', `${c.id}.json`), inv(15));
  writeFileSync(join(dir, 'inventories', 'notes.txt'), 'not ours');
  writeFileSync(join(dir, 'inventories', '20260101T000000Z-00000000.json'), '{ "format": "nope" }');
  const again = store.verify();
  assert.ok(again.problems.some((p) => p.id === c.id && /does not list/.test(p.problem)));
  assert.ok(again.problems.some((p) => p.file === 'inventories/notes.txt' && /left alone/.test(p.problem)));
  const refixed = store.verify({ repair: true });
  assert.deepEqual(refixed.recovered, [c.id]);
  assert.deepEqual(refixed.entries.map((e) => e.id), [b.id, c.id]);
  assert.ok(refixed.leftOut.some((p) => p.id === '20260101T000000Z-00000000'), 'a file whose name does not match its content is not listed');
  assert.ok(existsSync(join(dir, 'inventories', 'notes.txt')) && existsSync(join(dir, 'inventories', '20260101T000000Z-00000000.json')), 'a repair deletes nothing that is not its own temporary file');
});

test('store: symbolic links inside the store are refused, not followed', { skip: process.platform === 'win32' && 'creating symbolic links needs a privilege on Windows' }, (t) => {
  const base = temp(t);
  const dir = join(base, 'store');
  const store = openStore(dir);
  const a = store.save(inv(1)).entry;
  const outside = join(base, 'outside.json');
  writeFileSync(outside, inv(1));
  const file = join(dir, 'inventories', `${a.id}.json`);
  rmSync(file);
  symlinkSync(outside, file);
  assert.throws(() => store.read(a.id), /symbolic link/);
  assert.match(store.verify().problems.map((p) => p.problem).join(' | '), /symbolic link/);
  // A linked index.json is not read either.
  rmSync(join(dir, 'index.json'));
  symlinkSync(outside, join(dir, 'index.json'));
  assert.throws(() => store.list(), /symbolic link/);
  // Nor is a linked inventories folder written into.
  const dir2 = join(base, 'store2');
  const elsewhere = join(base, 'elsewhere');
  mkdirSync(dir2); mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(dir2, 'inventories'));
  assert.throws(() => openStore(dir2).save(inv(2)), /symbolic link/);
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing was written through the link');
  assert.equal(readFileSync(outside, 'utf8'), inv(1), 'the file the links point at is untouched');
});

test('store: a write that fails half way leaves the old file, and no temporary file', (t) => {
  const dir = temp(t);
  const target = join(dir, 'file.json');
  atomicWrite(target, 'old');
  // The rename is the last step: when it fails the target still holds the old bytes.
  const failRename = { ...nodeFs, renameSync: () => { throw Object.assign(new Error('simulated crash before rename'), { code: 'EIO' }); } };
  assert.throws(() => atomicWrite(target, 'new content', failRename), /simulated crash/);
  assert.equal(readFileSync(target, 'utf8'), 'old');
  // A failure while the bytes are being written: same.
  const failWrite = { ...nodeFs, writeFileSync: (fd, data) => { nodeFs.writeSync(fd, String(data).slice(0, 3)); throw Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' }); } };
  assert.throws(() => atomicWrite(target, 'new content', failWrite), /simulated disk full/);
  assert.equal(readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(readdirSync(dir), ['file.json'], 'the temporary file is removed');
  // The data never passes through the target path before the rename.
  const seen = [];
  const spy = { ...nodeFs, openSync: (p, ...rest) => { seen.push(p); return nodeFs.openSync(p, ...rest); } };
  atomicWrite(target, 'newer', spy);
  assert.equal(readFileSync(target, 'utf8'), 'newer');
  assert.ok(seen.length === 1 && seen[0] !== target && dirname(seen[0]) === dir);

  // A save interrupted before the manifest is written: the manifest still lists the
  // old snapshots and is valid JSON; the new inventory is on disk and a repair lists it.
  const sdir = join(dir, 'store');
  const first = openStore(sdir).save(inv(1)).entry;
  const manifestBefore = readFileSync(join(sdir, 'index.json'), 'utf8');
  const crashOnManifest = { ...nodeFs, renameSync: (from, to) => { if (to.endsWith('index.json')) throw new Error('simulated crash'); return nodeFs.renameSync(from, to); } };
  assert.throws(() => openStore(sdir, { fs: crashOnManifest }).save(inv(8)), /simulated crash/);
  assert.equal(readFileSync(join(sdir, 'index.json'), 'utf8'), manifestBefore);
  const store = openStore(sdir);
  assert.deepEqual(store.list().map((e) => e.id), [first.id]);
  assert.equal(tree(sdir).some((f) => f.includes('.tmp-')), false);
  const check = store.verify();
  assert.equal(check.problems.length, 1);
  assert.match(check.problems[0].problem, /does not list/);
  assert.equal(store.verify({ repair: true }).entries.length, 2);
  // A temporary file left by a process that was killed is reported, and removed by a repair.
  writeFileSync(join(sdir, '.tmp-4242-0123456789ab-index.json'), 'half');
  assert.match(store.verify().problems[0].problem, /leftover temporary file/);
  store.verify({ repair: true });
  assert.deepEqual(tree(sdir).filter((f) => f.includes('.tmp-')), []);
});

test('store: prune removes only what the rule says, and only when asked', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir, { now: () => new Date('2026-11-30T00:00:00Z') });
  const ids = [1, 8, 15, 22, 29].map((n) => store.save(inv(n)).entry.id);
  assert.throws(() => store.prunePlan({}), /needs a retention rule/);
  assert.throws(() => store.prunePlan({ keep: 0 }), /1 or more/);
  assert.throws(() => store.prunePlan({ keep: 1.5 }), /whole number/);
  assert.throws(() => store.prunePlan({ olderThanDays: -1 }), /0 or more/);
  const plan = (rule) => store.prunePlan(rule).remove.map((e) => e.id);
  assert.deepEqual(plan({ keep: 2 }), ids.slice(0, 3));
  assert.deepEqual(plan({ keep: 5 }), []);
  assert.deepEqual(plan({ keep: 99 }), []);
  // 2026-11-30 minus 10 days is 2026-11-20: the 1st, 8th and 15th are older.
  assert.deepEqual(plan({ olderThanDays: 10 }), ids.slice(0, 3));
  assert.deepEqual(plan({ olderThanDays: 365 }), []);
  // Both rules: a snapshot goes only when it is old AND outside the newest n.
  assert.deepEqual(plan({ keep: 4, olderThanDays: 10 }), ids.slice(0, 1));
  assert.deepEqual(plan({ keep: 1, olderThanDays: 20 }), ids.slice(0, 2));
  assert.equal(store.list().length, 5, 'a plan deletes nothing');

  const gone = store.remove(plan({ keep: 2 }));
  assert.deepEqual(gone.map((e) => e.id), ids.slice(0, 3));
  assert.deepEqual(store.list().map((e) => e.id), ids.slice(3));
  assert.deepEqual(tree(dir), ['index.json', ...ids.slice(3).flatMap((id) => [`inventories/${id}.json`, `inventories/${id}.meta.json`])]);
  assert.deepEqual(store.verify().problems, []);
});

// ---- Export and import ---------------------------------------------------------

test('export and import: a round trip keeps every byte, label and time', (t) => {
  const base = temp(t);
  const a = openStore(join(base, 'a'), { now: () => new Date('2026-12-01T10:00:00Z') });
  const one = a.save(inv(1), { label: 'one' }).entry;
  const two = a.save(readFileSync(GOV), { label: 'governance sample' }).entry;
  const three = a.save(inv(15)).entry;
  const zip = a.exportZip([one.id, two.id]);
  assert.deepEqual(readZipSafe(zip).map((f) => f.name), ['index.json', `inventories/${one.id}.json`, `inventories/${two.id}.json`]);
  assert.deepEqual(readZipSafe(a.exportZip([two.id, one.id, one.id])).map((f) => f.name), readZipSafe(zip).map((f) => f.name));

  const b = openStore(join(base, 'b'), { now: () => new Date('2026-12-09T00:00:00Z') });
  const r = b.importZip(zip);
  assert.deepEqual([r.imported.map((e) => e.id), r.skipped], [[one.id, two.id], []]);
  assert.deepEqual(b.list(), a.list().filter((e) => e.id !== three.id), 'entries are the same, described again from the inventories');
  assert.ok(b.read(two.id).bytes.equals(readFileSync(GOV)));
  assert.deepEqual(b.verify().problems, []);
  // Importing again takes nothing twice.
  const again = b.importZip(a.exportZip([one.id, two.id, three.id]));
  assert.deepEqual([again.imported.map((e) => e.id), again.skipped], [[three.id], [{ id: one.id, reason: 'already in the store' }, { id: two.id, reason: 'already in the store' }]]);
  assert.equal(b.list().length, 3);
});

// A ZIP built by hand, so that it can say things our writer refuses to write.
function rawZip(entries, { count } = {}) {
  const locals = []; const central = []; let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const method = e.method ?? 0;
    const body = e.body ?? (method === 8 ? deflateRawSync(raw) : raw);
    const name = Buffer.from(e.name, 'utf8');
    const localName = Buffer.from(e.localName ?? e.name, 'utf8');
    const size = e.declaredSize ?? raw.length;
    const flags = e.flags ?? 0x0800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(localName.length, 26);
    const at = e.offset ?? offset;
    if (e.offset === undefined) { locals.push(local, localName, body); offset += 30 + localName.length + body.length; }
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(e.madeBy ?? 20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(flags, 8); head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc32(raw), 16); head.writeUInt32LE(body.length, 20); head.writeUInt32LE(size, 24); head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(e.external ?? 0, 38); head.writeUInt32LE(at, 42);
    central.push(head, name);
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count ?? entries.length, 8); end.writeUInt16LE(count ?? entries.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

test('the ZIP reader refuses hostile archives', () => {
  const ok = rawZip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.txt', data: 'x'.repeat(5000), method: 8 }, { name: 'dir/', data: '' }, { name: 'empty', data: '' }]);
  assert.deepEqual(readZipSafe(ok).map((f) => [f.name, f.data.length]), [['a.txt', 5], ['dir/b.txt', 5000], ['empty', 0]]);
  assert.deepEqual(readZipSafe(zipSync([{ name: 'x/y.json', data: '{}' }])).map((f) => [f.name, f.data.toString()]), [['x/y.json', '{}']], 'reads what our own writer writes');

  const refused = (zip, pattern, options) => assert.throws(() => readZipSafe(zip, options), (err) => err instanceof ZipRejected && pattern.test(err.message), String(pattern));
  // Names that would land outside the folder, on any platform.
  for (const [name, why] of [
    ['../evil.json', /"\.\."/], ['inventories/../../evil.json', /"\.\."/], ['a/..', /"\.\."/], ['/etc/passwd', /absolute path/], ['//server/share/x', /absolute path/],
    ['C:/Windows/x', /drive letter/], ['c:evil', /drive letter/], ['..\\..\\evil.json', /backslash/], ['a\\b', /backslash/], ['a/./b', /"\."/], ['a//b', /empty path segment/],
    ['a\u0000.json', /control character/], ['a\nb', /control character/],
  ]) {
    refused(rawZip([{ name, data: 'x' }]), why);
    assert.match(unsafeEntryName(name), why, name);
  }
  assert.equal(unsafeEntryName('inventories/20261107T083000Z-0123abcd.json'), null);
  assert.equal(unsafeEntryName('..hidden/ok...json'), null, 'dots inside a name are fine; only whole ".." segments are not');
  refused(rawZip([{ name: Buffer.from([0x61, 0xff, 0xfe]).toString('latin1'), data: 'x' }].map((e) => ({ ...e, name: '\uFFFD' }))), /not valid UTF-8/);

  // Links and other special files (Unix mode in the external attributes).
  refused(rawZip([{ name: 'link', data: '/etc/passwd', madeBy: (3 << 8) | 20, external: (0o120777 << 16) >>> 0 }]), /symbolic link/);
  refused(rawZip([{ name: 'fifo', data: '', madeBy: (3 << 8) | 20, external: (0o010644 << 16) >>> 0 }]), /not a regular file/);
  assert.equal(readZipSafe(rawZip([{ name: 'plain', data: 'x', madeBy: (3 << 8) | 20, external: (0o100644 << 16) >>> 0 }])).length, 1);

  // Duplicates: the second copy is what a careless reader would unpack over the first.
  refused(rawZip([{ name: 'a.json', data: '1' }, { name: 'a.json', data: '2' }]), /appears more than once/);
  refused(rawZip([{ name: 'A.json', data: '1' }, { name: 'a.JSON', data: '2' }]), /appears more than once/);
  refused(rawZip([{ name: 'a', data: '1' }, { name: 'a/', data: '' }]), /appears more than once/);
  refused(rawZip([{ name: 'a.json', data: '1', localName: 'b.json' }]), /different name in its own header/);

  // Size: declared too large, too large in total, and lying about it.
  refused(rawZip([{ name: 'big', data: 'x'.repeat(2000), method: 8 }]), /at most 1000 per entry/, { maxEntryBytes: 1000 });
  refused(rawZip([{ name: 'a', data: 'x'.repeat(600) }, { name: 'b', data: 'x'.repeat(600) }]), /more than 1000 bytes in total/, { maxTotalBytes: 1000 });
  refused(rawZip([{ name: 'a', data: '1' }, { name: 'b', data: '2' }, { name: 'c', data: '3' }]), /at most 2 are accepted/, { maxEntries: 2 });
  const bomb = Buffer.alloc(8 * 1024 * 1024); // 8 MiB of zeros deflate to a few kilobytes
  refused(rawZip([{ name: 'bomb', data: bomb, method: 8 }]), /at most 1048576 per entry/, { maxEntryBytes: 1024 * 1024 });
  refused(rawZip([{ name: 'bomb', data: bomb, method: 8, declaredSize: 100 }]), /unpacks to more than the 100 bytes it declares/, { maxEntryBytes: 1024 * 1024 });
  refused(rawZip([{ name: 'short', data: 'x'.repeat(50), method: 8, declaredSize: 80 }]), /expected 80 bytes, got 50/);
  // Two directory entries that share the same bytes (the trick behind overlapping-file bombs).
  const shared = rawZip([{ name: 'a', data: 'x'.repeat(100), method: 8 }, { name: 'b', data: 'x'.repeat(100), method: 8, offset: 0, localName: 'a' }]);
  refused(shared, /different name in its own header|overlaps another entry/);

  // Things this reader does not read.
  refused(rawZip([{ name: 'a', data: 'x', flags: 0x0801 }]), /encrypted/);
  refused(rawZip([{ name: 'a', data: 'x', method: 14, body: Buffer.from('x') }]), /compression method 14/);
  refused(rawZip([{ name: 'a', data: 'x' }], { count: 0xffff }), /ZIP64/);
  refused(Buffer.from('not a zip at all, just some text that is long enough'), /Not a ZIP file/);
  refused(Buffer.alloc(4), /too short/);
  const damaged = Buffer.from(ok); damaged[35] ^= 0xff;
  refused(damaged, /checksum mismatch|Corrupt/);
  refused(ok, /is not a file this import expects/, { allow: (name) => name === 'a.txt' });
});

test('import: a hostile or wrong archive changes nothing', (t) => {
  const base = temp(t);
  const src = openStore(join(base, 'src'));
  const one = src.save(inv(1), { label: 'one' }).entry;
  const good = readZipSafe(src.exportZip([one.id]));
  const index = JSON.parse(good[0].data.toString('utf8'));
  const invName = `inventories/${one.id}.json`;
  const invBytes = good[1].data;
  const dir = join(base, 'dst');
  const dst = openStore(dir);
  const withIndex = (doc, files) => rawZip([{ name: 'index.json', data: JSON.stringify(doc) }, ...files]);
  const other = inv(8);
  const otherEntry = describeInventory(other);

  const cases = [
    ['traversal', withIndex(index, [{ name: invName, data: invBytes }, { name: '../../outside.json', data: 'x' }]), /"\.\."/],
    ['absolute', withIndex(index, [{ name: invName, data: invBytes }, { name: '/tmp/outside.json', data: 'x' }]), /absolute path/],
    ['symbolic link', withIndex(index, [{ name: invName, data: '/etc/passwd', madeBy: (3 << 8) | 20, external: (0o120777 << 16) >>> 0 }]), /symbolic link/],
    ['duplicate names', withIndex(index, [{ name: invName, data: invBytes }, { name: invName, data: other }]), /appears more than once/],
    ['a name that is not expected', withIndex(index, [{ name: invName, data: invBytes }, { name: 'inventories/readme.txt', data: 'x' }]), /not a file this import expects/],
    ['an ID that is not an ID', withIndex(index, [{ name: 'inventories/..json', data: invBytes }]), /not a file this import expects/],
    ['no index', rawZip([{ name: invName, data: invBytes }]), /no index\.json/],
    ['index of another kind', withIndex({ format: 'x', snapshots: [] }, [{ name: invName, data: invBytes }]), /is not a spartanatlas\.snapshots\/v1 manifest/],
    ['a changed inventory', withIndex(index, [{ name: invName, data: invBytes.toString().replace('vnet-a', 'vnet-z') }]), /does not match the sha256/],
    ['an inventory the index does not list', withIndex(index, [{ name: invName, data: invBytes }, { name: `inventories/${otherEntry.id}.json`, data: other }]), /does not list/],
    ['an index entry without its inventory', withIndex({ ...index, snapshots: [...index.snapshots, otherEntry] }, [{ name: invName, data: invBytes }]), /is not in the archive/],
    ['one inventory under the name of another', withIndex({ ...index, snapshots: [{ ...index.snapshots[0], sha256: sha256(Buffer.from(other)) }] }, [{ name: invName, data: other }]), /named for a different inventory/],
    ['a file that is not an inventory', (() => { const junk = Buffer.from('{"format":"nope"}'); const id = `20261101T083000Z-${sha256(junk).slice(0, 8)}`; return withIndex({ format: STORE_FORMAT, snapshots: [{ id, sha256: sha256(junk) }] }, [{ name: `inventories/${id}.json`, data: junk }]); })(), /is not a valid inventory/],
    ['a bad index entry', withIndex({ format: STORE_FORMAT, snapshots: [{ id: '../../x', sha256: 'abc' }] }, []), /not a snapshot record/],
  ];
  for (const [name, zip, pattern] of cases) {
    assert.throws(() => dst.importZip(zip), pattern, name);
    assert.equal(existsSync(dir), false, `${name}: nothing was written`);
  }
  assert.throws(() => dst.importZip(src.exportZip([one.id]), { maxEntryBytes: 100 }), /at most 100 per entry/);
  assert.throws(() => dst.importZip(src.exportZip([one.id]), { maxTotalBytes: 100 }), /in total/);
  assert.deepEqual(readdirSync(base).sort(), ['src'], 'and nothing appeared outside the store');

  // The index of an archive is not trusted for anything but label, time added and checksum.
  const lying = withIndex({ ...index, snapshots: [{ ...index.snapshots[0], counts: { resources: 999999 }, complete: true, file: '../../x', label: 'a\u0000b\n<b>c</b>' }] }, [{ name: invName, data: invBytes }]);
  const r = dst.importZip(lying);
  assert.deepEqual([r.imported[0].counts.resources, r.imported[0].file, r.imported[0].label], [2, invName, 'a b <b>c</b>']);
  assert.deepEqual(tree(dir), ['index.json', invName, invName.replace('.json', '.meta.json')]);
});

// ---- Change intelligence -------------------------------------------------------

test('fields that move by themselves are ignored; the ones a person changes are not', () => {
  const before = { properties: { provisioningTime: 'a', modifiedDate: 'a', lastUpdated: 'a', updatedAt: 'a', earliestRestoreDate: '2026-11-01', lastBackupTime: 'a', LastOwnershipUpdateTime: 'a', currentUsage: 10, usedBytes: 1, usedCapacity: 5, usageState: 'Normal', lastModifiedTimeUtc: 'a', keyCreationTime: { key1: '2026-01-01' }, sku: { capacity: 1 } }, tags: { timestamp: 'v1', etag: 'keep', owner: 'a' } };
  const after = { properties: { provisioningTime: 'b', modifiedDate: 'b', lastUpdated: 'b', updatedAt: 'b', earliestRestoreDate: '2026-12-01', lastBackupTime: 'b', LastOwnershipUpdateTime: 'b', currentUsage: 99, usedBytes: 2, usedCapacity: 9, usageState: 'Exceeded', lastModifiedTimeUtc: 'b', keyCreationTime: { key1: '2026-06-01' }, sku: { capacity: 2 } }, tags: { timestamp: 'v2', etag: 'keep', owner: 'a' } };
  assert.deepEqual(compareRecords(before, after).map((c) => [c.path, c.area]), [
    ['properties.keyCreationTime.key1', 'other'],   // a key was rotated: a real change
    ['properties.sku.capacity', 'size'],            // capacity that was set, not capacity that was used
    ['tags.timestamp', 'tags'],                     // a tag is the user's data, whatever its name
  ]);
  // Names are matched whole: a longer name that contains a volatile one is still compared.
  assert.equal(compareRecords({ properties: { etagPolicy: 1, createdByPolicy: 'a' } }, { properties: { etagPolicy: 2, createdByPolicy: 'b' } }).length, 2);
  // A tag called like a volatile field is only protected directly under `tags`.
  assert.equal(compareRecords({ tags: { etag: '1' } }, { tags: { etag: '2' } }).length, 1);
  assert.equal(compareRecords({ properties: { tags: { etag: '1' } } }, { properties: { tags: { etag: '2' } } }).length, 0);
  for (const k of ['etag', 'provisioningstate', 'systemdata', 'earliestrestoredate', 'currentusage', 'modifieddate']) assert.ok(VOLATILE_FIELDS.keys.includes(k), k);
  assert.ok(VOLATILE_FIELDS.keys.every((k) => k === k.toLowerCase()) && new Set(VOLATILE_FIELDS.keys).size === VOLATILE_FIELDS.keys.length);
  assert.equal(VOLATILE_FIELDS.keys.some((k) => /creat/.test(k)), false, 'creation times are compared: one that changed means the resource was created again');
});

test('tag changes are a category of their own, and the summary has five headings', () => {
  const before = snap(inventory([
    res(SUB_A, STORAGE, 'stone', { tags: { env: 'dev', owner: 'a', old: 'x' }, properties: { minimumTlsVersion: 'TLS1_0' } }),
    res(SUB_A, STORAGE, 'sttwo', { sku: { name: 'Standard_LRS' } }),
    res(SUB_A, VNET, 'vnet-a', { tags: { env: 'dev' }, properties: { addressSpace: { addressPrefixes: ['10.0.0.0/16'] } } }),
  ]));
  const after = snap(inventory([
    res(SUB_A, STORAGE, 'stone', { tags: { env: 'prod', owner: 'a', 'cost.center': 'CC-1' }, properties: { minimumTlsVersion: 'TLS1_2' } }),
    res(SUB_A, STORAGE, 'sttwo', { sku: { name: 'Standard_GRS' }, tags: { env: 'prod' } }),
    res(SUB_A, VNET, 'vnet-a', { properties: { addressSpace: { addressPrefixes: ['10.0.0.0/16', '10.1.0.0/16'] } } }),
  ]));
  const d = compareSnapshots({ before, after });
  assert.deepEqual(d.tags.map((x) => [x.node.name, x.name, x.change, x.before, x.after]), [
    ['stone', 'env', 'changed', 'dev', 'prod'],
    ['stone', 'old', 'removed', 'x', undefined],
    ['stone', 'cost.center', 'added', undefined, 'CC-1'],
    ['sttwo', 'env', 'added', undefined, 'prod'],      // the whole tags block appeared: still one row per tag
    ['vnet-a', 'env', 'removed', 'dev', undefined],    // the whole tags block went away
  ]);
  assert.deepEqual(d.summary.tags, { added: 2, removed: 2, changed: 1, resources: 3 });
  assert.deepEqual(CATEGORIES, ['network', 'security', 'identity', 'tags', 'other']);
  assert.deepEqual(d.summary.byCategory, {
    network: { changes: 1, resources: 1 }, security: { changes: 1, resources: 1 }, identity: { changes: 0, resources: 0 },
    tags: { changes: 5, resources: 3 }, other: { changes: 1, resources: 1 },
  });
  assert.equal(Object.values(d.summary.byCategory).reduce((n, c) => n + c.changes, 0), d.summary.changes, 'every change is under exactly one heading');
  assert.equal(d.summary.byArea.size, 1, 'the older per-area counts are unchanged');
});

test('link changes carry their kind and the evidence they were read from', () => {
  const d = compareSnapshots({ before: snap(readFileSync(BASELINE, 'utf8')), after: snap(readFileSync(GOV, 'utf8')) });
  assert.ok(d.links.added.length && d.links.removed.length);
  for (const l of [...d.links.added, ...d.links.removed]) {
    assert.ok(typeof l.kind === 'string' && l.kind && typeof l.derivation === 'string', l.id);
    assert.ok(Array.isArray(l.evidence) && l.evidence.length >= 1 && l.evidence.every((e) => typeof e.pointer === 'string' && typeof e.field === 'string'), l.id);
  }
  const overlay = changeOverlay(d);
  assert.deepEqual(Object.keys(overlay), ['added', 'removed', 'modified', 'notCompared', 'links']);
  assert.deepEqual([overlay.added.length, overlay.removed.length, overlay.modified.length, overlay.notCompared.length], [3, 3, 4, 0]);
  assert.ok(overlay.added.every((id) => typeof id === 'string' && id.startsWith('azure:')));
  assert.deepEqual(overlay.added, d.resources.added.map((n) => n.id).sort());
  assert.deepEqual(overlay.modified, d.resources.modified.map((m) => m.node.id).sort());
  assert.deepEqual([overlay.links.added.length, overlay.links.removed.length], [3, 3]);
  assert.deepEqual(changeOverlay(null), { added: [], removed: [], modified: [], notCompared: [], links: { added: [], removed: [] } });
});

test('an incomplete later snapshot never turns what it did not read into "removed"', () => {
  const NIC = 'Microsoft.Network/networkInterfaces';
  const subnetId = `${rid(SUB_A, VNET, 'vnet-a')}/subnets/snet-1`;
  const all = [
    res(SUB_A, VNET, 'vnet-a', { properties: { subnets: [{ id: subnetId, name: 'snet-1', properties: { addressPrefix: '10.0.0.0/24' } }] } }),
    res(SUB_A, STORAGE, 'stgone'),
    res(SUB_B, STORAGE, 'stb', { properties: { allowBlobPublicAccess: true } }),
    res(SUB_B, NIC, 'nic-b', { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: { id: subnetId } } }] } }),
  ];
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }, { id: SUB_B, name: 'Contoso B' }] };
  const before = snap(inventory(all, { scope }));
  const onlyA = [all[0]]; // stgone really is gone; everything in subscription B is simply missing
  const full = compareSnapshots({ before, after: snap(inventory(onlyA, { scope })) });
  assert.deepEqual(full.resources.removed.map((n) => n.name), ['nic-b', 'stb', 'stgone'], 'a complete snapshot: missing means removed');
  assert.deepEqual([full.resources.notCompared, full.coverage.after.complete, full.coverage.after.declared, 'notCompared' in full.summary], [[], true, null, false]);
  assert.ok(full.links.removed.some((l) => l.fromName === 'nic-b'));
  assert.ok(full.findings.resolved.some((f) => f.node === before.graph.nodes.find((n) => n.name === 'stb').id), 'the fixture has a finding on stb');

  // Every way an inventory can say that subscription B was not read.
  const said = {
    // Not written by discovery today; read when a tool names the subscriptions that failed.
    'a failed read that names its subscriptions': { complete: false, incomplete: [{ section: 'resources', status: 'error', message: 'stopped' }], sections: { resources: { status: 'error', count: 1, message: 'stopped', failedSubscriptions: [SUB_B] } } },
    'sections.resources.failedSubscriptions (IDs)': { sections: { resources: { status: 'ok', count: 1, failedSubscriptions: [SUB_B.toUpperCase()] } } },
    'sections.resources.failedSubscriptions (records)': { sections: { resources: { status: 'ok', failedSubscriptions: [{ subscriptionId: SUB_B, status: 'error', message: 'throttled' }] } } },
    'sections.resources.subscriptions (map)': { sections: { resources: { status: 'ok', subscriptions: { [SUB_A]: { status: 'ok' }, [SUB_B]: { status: 'denied' } } } } },
    'sections.resources.subscriptions (list)': { sections: { resources: { status: 'ok', subscriptions: [{ id: SUB_A, status: 'ok' }, { id: SUB_B, status: 'error' }] } } },
    'scope.subscriptions[].status': { scope: { subscriptions: [{ id: SUB_A, name: 'Contoso A', status: 'ok' }, { id: SUB_B, name: 'Contoso B', status: 'error' }] } },
  };
  for (const [how, extra] of Object.entries(said)) {
    const after = snap(inventory(onlyA, { scope, ...extra }));
    assert.deepEqual([readCoverage(after).resources, readCoverage(after).accounts, readCoverage(after).complete], ['partial', [SUB_B], false], how);
    const d = compareSnapshots({ before, after });
    assert.deepEqual(d.resources.removed.map((n) => n.name), ['stgone'], `${how}: only what was read and is gone is removed`);
    assert.deepEqual(d.resources.notCompared.map((x) => [x.node.name, x.missingFrom, x.reason]), [['nic-b', 'later', 'subscription-not-read'], ['stb', 'later', 'subscription-not-read']], how);
    assert.equal(d.links.removed.some((l) => l.fromName === 'nic-b' || l.toName === 'nic-b'), false, `${how}: links of unread resources are not "removed"`);
    assert.equal(d.findings.resolved.some((f) => /subscriptions\/5555/.test(f.node ?? '')), false, `${how}: findings of unread resources are not "resolved"`);
    assert.deepEqual(d.summary.resources, { added: 0, removed: 1, modified: 0, unchanged: 2 }, how);
    assert.ok(d.summary.notCompared.resources === 2 && d.summary.notCompared.links >= 1 && d.summary.notCompared.findings >= 1, how);
    // The second note (fix round 1, CR-21): the unread account and its group are not compared either.
    assert.equal(d.notes.length, 2, how);
    assert.match(d.notes[1], /^2 of the management groups, subscriptions and resource groups found in one inventory only are not compared: the other inventory did not cover them/, how);
    assert.deepEqual([d.containers.removed, d.summary.containers.removed, d.summary.notCompared.containers], [[], 0, 2], how);
    assert.match(d.notes[0], /^The later inventory did not read 1 subscription\(s\) in full .*2 resource\(s\) found only in the other inventory are listed as not compared, not as removed: they were not read, which does not mean they were deleted\./, how);
    assert.deepEqual(changeOverlay(d).removed.length, 1, how);
    assert.deepEqual(changeOverlay(d).notCompared.length, 2, how);
  }

  // What discovery writes when the read of resources stops part way (docs/inventory-format.md):
  // the status of the failure on sections.resources, the resources read so far, complete: false.
  for (const status of ['denied', 'error']) {
    const message = 'Only part of the resources was read: the read stopped at request 3.';
    const after = snap(inventory(onlyA, { scope, complete: false, incomplete: [{ section: 'resources', status, message }], sections: { resources: { status, count: 1, message } } }));
    // childTables: added with child and instance records (-ResourceDetail); null when the inventory has none and says nothing about them.
    assert.deepEqual(readCoverage(after), { resources: 'partial', accounts: [], types: [], locations: [], scope: { accounts: ['44444444-4444-4444-4444-444444444444', '55555555-5555-5555-5555-555555555555'], group: null, tags: [] }, containers: true, declared: false, complete: false, childTables: null }, status);
    const d = compareSnapshots({ before, after });
    assert.deepEqual([d.resources.removed, d.summary.resources.removed], [[], 0], `${status}: nothing is called removed`);
    assert.deepEqual(d.resources.notCompared.map((x) => [x.node.name, x.missingFrom, x.reason]), [['nic-b', 'later', 'resources-partly-read'], ['stb', 'later', 'resources-partly-read'], ['stgone', 'later', 'resources-partly-read']], status);
    assert.equal(d.links.removed.length, 0, status);
    assert.equal(d.findings.resolved.some((f) => f.node && !after.graph.nodes.some((n) => n.id === f.node && n.status === 'resolved')), false, status);
    // The second note (fix round 1, CR-21): the account and group known only from the unread resources are not compared either.
    assert.equal(d.notes.length, 2, status);
    assert.match(d.notes[1], /found in one inventory only are not compared: the other inventory did not cover them, which does not mean they were removed or created\./, status);
    assert.deepEqual([d.containers.removed, d.summary.notCompared.containers], [[], 2], status);
    assert.match(d.notes[0], /^The later inventory holds only part of the resources: reading them stopped before the end\. 3 resource\(s\) found only in the other inventory are listed as not compared, not as removed: they were not read, which does not mean they were deleted\./, status);
    // What both sides did read is still compared.
    assert.equal(d.summary.resources.unchanged, 2, status);
  }

  // `complete: false` because ANOTHER part was refused: the resource list is whole, so removals are real.
  const advisorDenied = snap(inventory(onlyA, { scope, complete: false, incomplete: [{ section: 'advisor', status: 'denied', message: 'no access' }], sections: { resources: { status: 'ok', count: 1 }, advisor: { status: 'denied', message: 'no access' }, policy: { status: 'error', message: 'timeout' }, cost: { status: 'denied' } } }));
  assert.deepEqual(readCoverage(advisorDenied), { resources: 'all', accounts: [], types: [], locations: [], scope: { accounts: ['44444444-4444-4444-4444-444444444444', '55555555-5555-5555-5555-555555555555'], group: null, tags: [] }, containers: true, declared: false, complete: true, childTables: null });
  const real = compareSnapshots({ before, after: advisorDenied });
  assert.deepEqual(real.resources.removed.map((n) => n.name), ['nic-b', 'stb', 'stgone'], 'Advisor denied, resources read: removals are reported');
  assert.deepEqual([real.resources.notCompared, 'notCompared' in real.summary], [[], false]);
  assert.equal(real.notes.some((n) => /not as removed/.test(n)), false);
  assert.deepEqual(compareSnapshots({ before, after: snap(inventory(onlyA, { scope, complete: false })) }).resources.removed.length, 3, '`complete: false` alone does not hide removals');
  assert.deepEqual(compareSnapshots({ before, after: snap(inventory(onlyA, { scope, complete: true, sections: { resources: { status: 'ok', count: 1 } } })) }).resources.removed.length, 3);

  // An inventory without `complete` is from an earlier version: neither complete nor incomplete, compared as always.
  const old = snap(inventory(onlyA, { scope }));
  assert.equal(readCoverage(old).declared, null);
  assert.equal(compareSnapshots({ before, after: old }).resources.removed.length, 3);
  // ...but its sections still count: a resources section that failed is partial in any version.
  const oldPartial = compareSnapshots({ before, after: snap(inventory(onlyA, { scope, sections: { resources: { status: 'error', message: 'timeout' } } })) });
  assert.deepEqual([oldPartial.resources.removed.length, oldPartial.resources.notCompared.length, oldPartial.coverage.after.declared], [0, 3, null]);

  // The other direction: an incomplete earlier snapshot does not make resources "added".
  const back = compareSnapshots({ before: snap(inventory(onlyA, { scope, sections: { resources: { status: 'ok', failedSubscriptions: [SUB_B] } } })), after: before });
  assert.deepEqual(back.resources.added.map((n) => n.name), ['stgone']);
  assert.deepEqual(back.resources.notCompared.map((x) => [x.node.name, x.missingFrom]), [['nic-b', 'earlier'], ['stb', 'earlier']]);
  assert.match(back.notes[0], /^The earlier inventory .* not as added: they were not read, which does not mean they were created\./);
  assert.equal(back.findings.added.some((f) => /subscriptions\/5555/.test(f.node ?? '')), false);

  // Inventories that say nothing about completeness (older ones, hand-made fixtures) compare as before.
  assert.deepEqual(readCoverage(snap(inventory(onlyA))), { resources: 'all', accounts: [], types: [], locations: [], scope: null, containers: true, declared: null, complete: true, childTables: null });
  assert.equal(readCoverage({ graph: before.graph }).resources, 'all', 'also without the raw inventory');
  assert.equal(readCoverage({ graph: snap(inventory(onlyA, { scope, sections: { resources: { status: 'ok', failedSubscriptions: [SUB_B] } } })).graph }).complete, false, 'the graph alone carries the sections');

  // Containers that were not read are not compared either.
  const withContainers = (extra) => snap(inventory(onlyA, { scope, containers: { subscriptions: [{ subscriptionId: SUB_A, name: 'Contoso A', state: 'Enabled', managementGroup: null }], resourceGroups: [{ id: `/subscriptions/${SUB_A}/resourceGroups/rg-snap`, name: 'rg-snap', subscriptionId: SUB_A, location: 'westus3' }, { id: `/subscriptions/${SUB_A}/resourceGroups/rg-empty`, name: 'rg-empty', subscriptionId: SUB_A, location: 'westus3' }] }, ...extra }));
  const noContainers = snap(inventory(onlyA, { scope, sections: { containers: { status: 'denied', message: 'no access' } } }));
  assert.ok(compareSnapshots({ before: withContainers({}), after: snap(inventory(onlyA, { scope })) }).containers.removed.length >= 1);
  const c = compareSnapshots({ before: withContainers({}), after: noContainers });
  assert.deepEqual(c.containers, { added: [], removed: [], notCompared: [] });
  assert.match(c.notes.join(' '), /The later inventory did not read management groups, subscriptions and resource groups/);
});

// ---- Timeline and history page -------------------------------------------------

test('timeline: counts per snapshot, and what was not read is not shown as zero', (t) => {
  const store = openStore(join(temp(t), 'store'));
  store.save(readFileSync(BASELINE), { label: 'baseline' });
  store.save(readFileSync(GOV));
  const partial = inv(20, [res(SUB_A, VNET, 'vnet-a')], { sections: { resources: { status: 'ok', count: 1 }, advisor: { status: 'denied', message: 'no' }, policy: { status: 'ok', count: 0 }, security: { status: 'unavailable' }, roleAssignments: { status: 'error', message: 'boom' } } });
  const p = store.save(partial, { label: 'partial <run>' }).entry;
  assert.deepEqual([p.complete, p.notRead], [false, [{ section: 'advisor', status: 'denied' }, { section: 'roleAssignments', status: 'error' }, { section: 'security', status: 'unavailable' }]]);
  const rows = store.timeline();
  assert.deepEqual(rows.map((r) => r.taken), ['2026-11-14T00:00:00Z', '2026-11-20T08:30:00Z', '2026-12-05T00:00:00Z']);
  const [base, part, gov] = rows;
  const graph = normalizeAzureInventory(readFileSync(GOV, 'utf8'));
  assert.deepEqual([gov.resources, gov.links, gov.findings.total, gov.roleAssignments], [graph.nodes.filter((n) => n.status === 'resolved').length, graph.edges.length, graph.findings.length, graph.permissions.length]);
  assert.equal(gov.findings.high + gov.findings.medium + gov.findings.low + gov.findings.info, gov.findings.total);
  assert.deepEqual([base.label, base.complete, base.findingsPartial, gov.complete, gov.resourcesPartial], ['baseline', null, false, null, false]);
  assert.deepEqual(gov.cost.totals, [{ currency: 'USD', amount: 2235.02 }]);
  assert.deepEqual([gov.cost.period.from, gov.cost.period.to], ['2026-11-01', '2026-11-30']);
  // The partial snapshot: no cost (null, not 0), role assignments unknown, findings flagged.
  assert.deepEqual([part.complete, part.resourcesPartial, part.cost, part.roleAssignments, part.findingsPartial, part.resources], [false, false, null, null, true, 1]);
  assert.deepEqual(part.notRead, ['advisor', 'roleAssignments', 'security']);
  assert.deepEqual(timelineRow({ id: 'x', taken: 't', counts: {} }).resources, null, 'a missing count is unknown, not zero');

  // Two currencies stay two totals.
  const two = openStore(join(temp(t), 'two'));
  two.save(readFileSync(join(ROOT, 'test', 'fixtures', 'two-currency-cost-inventory.json')));
  const totals = two.timeline()[0].cost.totals;
  assert.ok(totals.length === 2 && new Set(totals.map((x) => x.currency)).size === 2, JSON.stringify(totals));

  const html = historyPage({ rows, storeName: 'snapshots', generator: 'SpartanAtlas test' });
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
  assert.match(html, /<h1 id="report-title">Snapshot history<\/h1>/);
  assert.ok(html.includes('partial &lt;run&gt;') && !html.includes('partial <run>'), 'labels are escaped');
  assert.ok(html.includes('USD 2,235.02') && html.includes('USD 2,121.26'));
  assert.match(html, /Incomplete<\/span><br><span class="muted small">not read: advisor, roleAssignments, security/);
  assert.match(html, /<span class="muted">not read<\/span>/, 'a snapshot without cost says "not read"');
  assert.match(html, /1 snapshot is<\/strong>|<strong>1 snapshot is incomplete\.<\/strong>/);
  assert.equal(/https?:\/\//.test(html), false, 'no network reference');
  assert.equal(/<script/i.test(html), false);
  assert.equal(/white-space:\s*nowrap/.test(html), false);
  assert.match(historyPage({ rows: [], storeName: 'snapshots' }), /The store holds no snapshot yet/);
});

// ---- Command line --------------------------------------------------------------

test('command line: save, list, show, compare, timeline, report, export, import, verify, prune', (t) => {
  const base = temp(t);
  const store = join(base, 'history');
  const S = ['--store', store];
  const ok = (args, opts) => { const r = run(args, opts); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}\n${r.stdout}`); return r; };

  let r = ok(['snapshot', 'save', BASELINE, '--label', 'before the change', ...S]);
  const baseId = /as (\d{8}T\d{6}Z-[0-9a-f]{8})/.exec(r.stdout)[1];
  assert.match(r.stdout, /taken 2026-11-14 00:00Z; scope: management group mg-atlas, 2 subscriptions/);
  assert.match(r.stdout, /Nothing is deleted from the store unless you run "snapshot prune"/);
  r = ok(['snapshot', 'save', GOV, ...S]);
  const govId = /as (\d{8}T\d{6}Z-[0-9a-f]{8})/.exec(r.stdout)[1];
  assert.match(ok(['snapshot', 'save', GOV, ...S]).stdout, /^Already in .* nothing was copied\./);
  // A hostile label is only ever text.
  r = ok(['snapshot', 'save', GOV, '--label', '../../../escape\u001b[2J', ...S]);
  assert.equal(/\u001b/.test(r.stdout), false);
  assert.deepEqual(readdirSync(base), ['history']);

  const list = JSON.parse(ok(['snapshot', 'list', '--json', ...S]).stdout);
  assert.deepEqual(list.map((e) => [e.id, e.label]), [[baseId, 'before the change'], [govId, '../../../escape [2J']]);
  assert.match(ok(['snapshot', 'list', ...S]).stdout, /2 snapshot\(s\) in .*history, oldest first\./);
  r = ok(['snapshot', 'show', 'latest', ...S]);
  assert.match(r.stdout, new RegExp(`^${govId}`));
  assert.match(r.stdout, /sha256 {4}[0-9a-f]{64} \(checked\)/);
  assert.equal(JSON.parse(ok(['snapshot', 'show', baseId.slice(0, 9), '--json', ...S]).stdout).id, baseId);
  assert.equal(run(['snapshot', 'show', 'nothing-like-this', ...S]).status, 3);
  assert.equal(run(['snapshot', 'show', '../../etc/passwd', ...S]).status, 3);

  // compare gives exactly what `diff` gives for the same two inventories.
  const viaDiff = JSON.parse(ok(['diff', BASELINE, GOV, '--json']).stdout);
  for (const args of [[], ['previous', 'latest'], [baseId, govId], ['--since', '2026-11-20'], ['--since', baseId], [baseId, GOV], [BASELINE, 'latest']]) {
    const d = JSON.parse(ok(['snapshot', 'compare', ...args, '--json', ...S]).stdout);
    assert.deepEqual(d.summary, viaDiff.summary, args.join(' '));
    assert.deepEqual(d.resources.added.map((n) => n.id), viaDiff.resources.added.map((n) => n.id), args.join(' '));
  }
  const out = join(base, 'out', 'change.pdf');
  r = ok(['snapshot', 'compare', 'previous', 'latest', '--html-only', '--out', out, ...S]);
  assert.match(r.stdout, /resources: 3 added, 3 removed, 4 modified \(4 property changes\)/);
  assert.match(readFileSync(out.replace(/\.pdf$/, '.html'), 'utf8'), /Infrastructure change report/);
  r = ok(['snapshot', 'compare', 'latest', 'previous', '--json', ...S]);
  assert.match(r.stderr, /was taken after/);
  assert.equal(run(['snapshot', 'compare', 'latest', 'latest', ...S]).status, 3);
  assert.equal(run(['snapshot', 'compare', 'latest', ...S]).status, 1);
  assert.equal(run(['snapshot', 'compare', 'latest', join(base, 'missing.json'), ...S]).status, 3);

  const rows = JSON.parse(ok(['snapshot', 'timeline', '--json', ...S]).stdout);
  assert.deepEqual(rows.map((x) => [x.id, x.resources, x.findings.total]), list.map((e) => [e.id, e.counts.resources, e.counts.findings.total]));
  assert.match(ok(['snapshot', 'timeline', ...S]).stdout, /2026-12-05 00:00Z\s+46\s+49\s+23 \(4\/11\/4\/4\)\s+USD 2,235\.02/);
  const page = join(base, 'out', 'history.html');
  assert.match(ok(['snapshot', 'report', '--out', page, ...S]).stdout, /2 snapshot\(s\)/);
  assert.match(readFileSync(page, 'utf8'), /Every snapshot, oldest first/);
  assert.equal(run(['snapshot', 'report', '--out', join(base, 'x.pdf'), ...S]).status, 1);

  // Export, then import into a second store named by the environment variable.
  const zip = join(base, 'out', 'history.zip');
  assert.match(ok(['snapshot', 'export', '--all', '--out', zip, ...S]).stdout, /2 snapshot\(s\)/);
  assert.equal(run(['snapshot', 'export', '--out', zip, ...S]).status, 1, 'IDs or --all are required');
  assert.equal(run(['snapshot', 'export', '--all', ...S]).status, 1, '--out is required');
  const env = { ...process.env, SPARTANATLAS_SNAPSHOTS: join(base, 'second') };
  assert.match(ok(['snapshot', 'import', zip], { env }).stdout, /Imported 2 snapshot\(s\)/);
  assert.match(ok(['snapshot', 'import', zip], { env }).stdout, /Imported 0 snapshot\(s\)[\s\S]*already in the store/);
  assert.deepEqual(JSON.parse(ok(['snapshot', 'list', '--json'], { env }).stdout).map((e) => [e.id, e.sha256, e.label]), list.map((e) => [e.id, e.sha256, e.label]));
  assert.equal(storePath({ store: 'x', env: { SPARTANATLAS_SNAPSHOTS: 'y' }, cwd: base }), join(base, 'x'), '--store wins over the environment');
  assert.equal(storePath({ env: {}, cwd: base }), join(base, 'snapshots'), 'the default is ./snapshots');
  // A file that is not a snapshot export is refused with a reason.
  writeFileSync(join(base, 'bad.zip'), 'this is not a zip file, but it is long enough to look for one');
  r = run(['snapshot', 'import', join(base, 'bad.zip'), ...S]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Not a ZIP file/);

  // verify: clean, then a lost manifest (still usable, exit 2), then repaired.
  assert.match(ok(['snapshot', 'verify', ...S]).stdout, /manifest ok; 2 of 2 listed snapshot\(s\) match their sha256\.\nNo problems found\./);
  rmSync(join(store, 'index.json'));
  r = ok(['snapshot', 'list', '--json', ...S]);
  assert.match(r.stderr, /manifest of .* is missing; .* verify --repair/);
  assert.deepEqual(JSON.parse(r.stdout).map((e) => [e.id, e.label]), list.map((e) => [e.id, e.label]));
  r = run(['snapshot', 'verify', ...S]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /index\.json is missing/);
  assert.match(ok(['snapshot', 'verify', '--repair', ...S]).stdout, /Repaired: the manifest was written again .* lists 2 snapshot\(s\)\.[\s\S]*No inventory file was changed or deleted\./);
  assert.match(ok(['snapshot', 'verify', ...S]).stdout, /No problems found/);

  // prune: nothing without a rule, a preview without --yes, deletion with it.
  r = run(['snapshot', 'prune', ...S]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /deletes nothing without a rule/);
  r = run(['snapshot', 'prune', '--yes', ...S]);
  assert.equal(r.status, 1, '--yes alone is not a rule');
  for (const bad of [['--keep', '0'], ['--keep', 'two'], ['--keep', '-1'], ['--keep', '1.5'], ['--older-than', 'x']]) assert.equal(run(['snapshot', 'prune', ...bad, '--yes', ...S]).status, 1, bad.join(' '));
  r = ok(['snapshot', 'prune', '--keep', '1', ...S]);
  assert.match(r.stdout, new RegExp(`^Would delete 1 snapshot\\(s\\)[\\s\\S]*${baseId}[\\s\\S]*Nothing was deleted\\.`));
  r = ok(['snapshot', 'prune', '--keep', '1', '--yes', '--dry-run', ...S]);
  assert.match(r.stdout, /Nothing was deleted/, '--dry-run wins over --yes');
  assert.equal(JSON.parse(ok(['snapshot', 'list', '--json', ...S]).stdout).length, 2);
  assert.match(ok(['snapshot', 'prune', '--older-than', '0', '--keep', '1', '--yes', ...S]).stdout, /^Deleted 1 snapshot\(s\)/);
  assert.deepEqual(JSON.parse(ok(['snapshot', 'list', '--json', ...S]).stdout).map((e) => e.id), [govId]);
  assert.match(ok(['snapshot', 'prune', '--keep', '1', '--yes', ...S]).stdout, /^Nothing to prune/);
  assert.deepEqual(tree(store), ['index.json', `inventories/${govId}.json`, `inventories/${govId}.meta.json`]);

  // Help and mistakes.
  assert.match(ok(['snapshot']).stdout, /spartanatlas snapshot save <inventory\.json>/);
  assert.match(ok(['--help']).stdout, /spartanatlas snapshot <save\|list\|show\|compare\|timeline\|report\|prune\|export\|import\|verify>/);
  r = run(['snapshot', 'frobnicate', ...S]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown snapshot command "frobnicate"/);
  assert.equal(run(['snapshot', 'save', join(base, 'nope.json'), ...S]).status, 1);
  writeFileSync(join(base, 'junk.json'), '{"format":"nope"}');
  r = run(['snapshot', 'save', join(base, 'junk.json'), ...S]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Not a SpartanAtlas Azure inventory/);
});

test('command line: comparing with an incomplete snapshot says so and removes nothing it did not read', (t) => {
  const base = temp(t);
  const S = ['--store', join(base, 's')];
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }, { id: SUB_B, name: 'Contoso B' }] };
  const full = join(base, 'full.json'); const part = join(base, 'part.json');
  writeFileSync(full, inventory([res(SUB_A, VNET, 'vnet-a'), res(SUB_B, STORAGE, 'stb')], { retrievedAt: day(1), scope }));
  writeFileSync(part, inventory([res(SUB_A, VNET, 'vnet-a')], { retrievedAt: day(8), scope, sections: { resources: { status: 'ok', count: 1, failedSubscriptions: [{ subscriptionId: SUB_B, status: 'error' }] } } }));
  assert.equal(run(['snapshot', 'save', full, ...S]).status, 0);
  const saved = run(['snapshot', 'save', part, ...S]);
  assert.match(saved.stdout, /This inventory is incomplete: part of the scope was not read/);
  assert.match(run(['snapshot', 'list', ...S]).stdout, /INCOMPLETE \(part of the scope was not read\); the resource list is partial/);
  assert.match(saved.stdout, /The resource list is partial: .* A resource that is missing from it was not read; that does not show it is absent\./);
  const r = run(['snapshot', 'compare', '--json', ...S]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /holds only part of the resources\. A resource it did not read is listed as not compared, never as removed or added\./);
  const d = JSON.parse(r.stdout);
  assert.deepEqual([d.summary.resources.removed, d.resources.removed, d.resources.notCompared.map((x) => x.node.name), d.summary.notCompared.resources], [0, [], ['stb'], 1]);
  const text = run(['snapshot', 'compare', '--html-only', '--out', join(base, 'c.pdf'), ...S]);
  assert.match(text.stdout, /Some parts were not compared; see the notes\.|Note: The later inventory did not read 1 subscription/);
  assert.match(readFileSync(join(base, 'c.html'), 'utf8'), /they were not read, which does not mean they were deleted/);
  assert.match(run(['snapshot', 'timeline', ...S]).stdout, /PARTIAL RESOURCE LIST\n[\s\S]*PARTIAL RESOURCE LIST: reading resources stopped before the end\./);
});

test('the three plain functions other commands call', (t) => {
  const base = temp(t);
  const dir = join(base, 'store');
  const files = [1, 8, 15].map((n) => { const f = join(base, `inv-${n}.json`); writeFileSync(f, inv(n)); return f; });
  const saved = files.map((f, i) => saveSnapshot(dir, f, { label: `run ${i + 1}` }));
  assert.match(saved[0].id, ID_PATTERN);
  assert.deepEqual([saved[0].taken, saved[0].inventoryPath, saved[0].existing], ['2026-11-01T08:30:00Z', join(dir, 'inventories', `${saved[0].id}.json`), false]);
  assert.equal(readFileSync(saved[0].inventoryPath, 'utf8'), inv(1));
  assert.equal(saveSnapshot(dir, files[0]).existing, true);
  const list = listSnapshots(dir);
  assert.deepEqual(list.map((e) => [e.id, e.taken, e.label, e.inventoryPath, e.complete]), saved.map((s, i) => [s.id, s.taken, `run ${i + 1}`, s.inventoryPath, null]));
  assert.ok(list.every((e) => typeof e.added === 'string'));
  assert.deepEqual(listSnapshots(join(base, 'nothing-here')), []);
  // The default is a dry run; a rule is always required.
  assert.throws(() => pruneSnapshots(dir), /needs a retention rule/);
  assert.throws(() => pruneSnapshots(dir, { dryRun: false }), /needs a retention rule/);
  assert.deepEqual(pruneSnapshots(dir, { keep: 1 }), { removed: [saved[0].id, saved[1].id], kept: [saved[2].id], dryRun: true });
  assert.equal(listSnapshots(dir).length, 3);
  assert.deepEqual(pruneSnapshots(dir, { keep: 2, dryRun: false }), { removed: [saved[0].id], kept: [saved[1].id, saved[2].id], dryRun: false });
  assert.deepEqual(listSnapshots(dir).map((e) => e.id), [saved[1].id, saved[2].id]);
});

test('store: one writer at a time', (t) => {
  const base = temp(t);
  const dir = join(base, 'store');
  let clock = new Date('2026-12-01T10:00:00Z');
  const store = openStore(dir, { now: () => clock });
  const first = store.save(inv(1)).entry;
  const lock = join(dir, '.lock');
  assert.equal(existsSync(lock), false, 'the lock is released after a write');
  assert.equal(store.lockInfo(), null);

  // Another process holds the lock: every writer is refused, with who and since when; readers still work.
  writeFileSync(lock, JSON.stringify({ pid: 4242, time: '2026-12-01T09:59:00Z', token: 'someone-else' }));
  const refused = (fn) => assert.throws(fn, (err) => err.code === LOCKED && /Another SpartanAtlas command is writing to this snapshot store \(process 4242, since 2026-12-01T\d\d:\d\d:\d\d/.test(err.message));
  refused(() => store.save(inv(8)));
  refused(() => store.remove([first.id]));
  refused(() => store.verify({ repair: true }));
  refused(() => store.importZip(store.exportZip([first.id])));
  assert.deepEqual(store.list().map((e) => e.id), [first.id]);
  assert.equal(store.read(first.id).entry.id, first.id);
  assert.deepEqual(store.verify().problems, []);
  assert.deepEqual(pruneSnapshots(dir, { keep: 1 }).dryRun, true, 'a dry run needs no lock');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'someone-else', 'a refused writer leaves the other lock alone');
  assert.equal(tree(dir).filter((f) => f.startsWith('inventories/')).length, 2, 'nothing was written while locked');

  // The same lock once it is older than the limit: its process is gone, so it is taken over.
  clock = new Date(Date.parse('2026-12-01T09:59:00Z') + LOCK_STALE_MS + 1000);
  const second = store.save(inv(8)).entry;
  assert.deepEqual(store.list().map((e) => e.id), [first.id, second.id]);
  assert.equal(existsSync(lock), false);
  // Just inside the limit it is still honoured.
  writeFileSync(lock, JSON.stringify({ pid: 4242, time: new Date(clock.getTime() - LOCK_STALE_MS + 1000).toISOString(), token: 'x' }));
  refused(() => store.save(inv(15)));
  rmSync(lock);

  // Released when the work fails, too.
  const failing = openStore(dir, { fs: { ...nodeFs, renameSync: (from, to) => { if (to.endsWith('index.json')) throw new Error('simulated crash'); return nodeFs.renameSync(from, to); } } });
  assert.throws(() => failing.save(inv(15)), /simulated crash/);
  assert.equal(existsSync(lock), false, 'the lock is released in finally');
  assert.throws(() => store.locked(() => { assert.equal(store.lockInfo().pid, process.pid); throw new Error('inside'); }), /inside/);
  assert.equal(existsSync(lock), false);
  // While one writer holds it, a second store object on the same folder is refused.
  store.locked(() => {
    assert.throws(() => openStore(dir, { now: () => clock }).save(inv(22)), (err) => err.code === LOCKED && new RegExp(`process ${process.pid}`).test(err.message));
    assert.equal(store.save(inv(22)).existing, false, 'the holder itself may write');
  });
  assert.equal(existsSync(lock), false);
  // Something that is not a lock file in the lock's place is never removed.
  mkdirSync(lock);
  assert.throws(() => store.save(inv(29)), (err) => err.code === LOCKED && /not a lock file/.test(err.message));
  assert.ok(existsSync(lock));
  rmSync(lock, { recursive: true });

  // The command line: a distinct exit code and the same message.
  writeFileSync(lock, JSON.stringify({ pid: 4242, time: new Date().toISOString(), token: 'cli' }));
  const file = join(base, 'new.json'); writeFileSync(file, inv(30));
  for (const args of [['snapshot', 'save', file], ['snapshot', 'prune', '--keep', '1', '--yes'], ['snapshot', 'verify', '--repair']]) {
    const r = run([...args, '--store', dir]);
    assert.equal(r.status, 5, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /Another SpartanAtlas command is writing to this snapshot store \(process 4242/);
  }
  assert.throws(() => pruneSnapshots(dir, { keep: 1, dryRun: false }), (err) => err.code === LOCKED);
  assert.throws(() => saveSnapshot(dir, file), (err) => err.code === LOCKED);
  assert.equal(run(['snapshot', 'list', '--store', dir]).status, 0, 'reading is not blocked');
  assert.equal(run(['snapshot', 'prune', '--keep', '1', '--store', dir]).status, 0, 'a preview is not blocked');
  rmSync(lock);
  assert.equal(run(['snapshot', 'save', file, '--store', dir]).status, 0);
});

test('change report: tag changes and what was not compared have their own sections', () => {
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }, { id: SUB_B, name: 'Contoso B' }] };
  const before = snap(inventory([res(SUB_A, STORAGE, 'stone', { tags: { env: 'dev', old: '<b>x</b>' } }), res(SUB_B, STORAGE, 'stb')], { scope }));
  const after = snap(inventory([res(SUB_A, STORAGE, 'stone', { tags: { env: 'prod', 'new<tag>': 'y' } })], { scope, complete: false, sections: { resources: { status: 'ok', failedSubscriptions: [SUB_B] } } }));
  const html = changeReport({ diff: compareSnapshots({ before, after }), generator: 'SpartanAtlas test' });
  const part = (id) => new RegExp(`<section class="block" aria-labelledby="${id}-h">[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
  const tags = part('tag-changes');
  assert.match(tags, /<h2 id="tag-changes-h">Tag changes<\/h2>/);
  assert.match(tags, /<code>env<\/code><\/td><td><span class="chg modified">changed<\/span><\/td><td><span class="before">.*dev.*<\/span><\/td><td>.*prod/);
  assert.match(tags, /<code>old<\/code><\/td><td><span class="chg removed">removed<\/span>/);
  assert.match(tags, /<code>new&lt;tag&gt;<\/code><\/td><td><span class="chg added">added<\/span><\/td><td><span class="muted">not set<\/span>/);
  assert.equal(/<b>x<\/b>|new<tag>/.test(html), false, 'tag names and values are escaped');
  const left = part('not-compared');
  assert.match(left, /<h2 id="not-compared-h">Not compared<\/h2>/);
  assert.match(left, /not read does not mean deleted, created or fixed/);
  assert.match(left, /<li>The later inventory did not read 1 subscription\(s\) in full/);
  assert.match(left, /stb<span class="muted small"> · Storage account<\/span><\/th><td>The later inventory<\/td><td>That inventory did not read the part of the scope this resource is in\.<\/td>/);
  assert.equal(/class="chg removed">removed<\/span><\/th><td>stb/.test(html), false, 'the unread resource is not in the removed list');
  assert.equal(/white-space:\s*nowrap/.test(left + tags), false);

  // A complete comparison: tag section with its empty text, and no "Not compared" section at all.
  const clean = changeReport({ diff: compareSnapshots({ before: snap(inventory([res(SUB_A, VNET, 'vnet-a')])), after: snap(inventory([res(SUB_A, VNET, 'vnet-a')])) }) });
  assert.match(clean, /No tag was added, removed or changed/);
  assert.equal(clean.includes('not-compared-h'), false);
  // A comparison made by an older caller (no tags, no notCompared) still renders.
  const d = compareSnapshots({ before, after });
  delete d.tags; delete d.resources.notCompared; delete d.summary.notCompared; d.notes = [];
  assert.match(changeReport({ diff: d }), /No tag was added, removed or changed/);
});

test('different type or region filters: a scope note, and nothing outside the later filter is called removed', () => {
  const VM = 'Microsoft.Compute/virtualMachines';
  const subnetId = `${rid(SUB_A, VNET, 'vnet-a')}/subnets/snet-1`;
  const all = [
    res(SUB_A, VNET, 'vnet-a', { properties: { subnets: [{ id: subnetId, name: 'snet-1', properties: { addressPrefix: '10.0.0.0/24' } }] } }),
    res(SUB_A, VNET, 'vnet-gone'),
    res(SUB_A, STORAGE, 'stwest'),
    res(SUB_A, VM, 'vm-east', { location: 'eastus2' }),
    res(SUB_A, VNET, 'vnet-east', { location: 'eastus2' }),
  ];
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }] };
  const before = snap(inventory(all, { scope }));

  // Later run narrowed to virtual networks: storage and VMs are outside it, vnet-gone is really gone.
  const typed = compareSnapshots({ before, after: snap(inventory([all[0], all[4]], { scope: { ...scope, resourceTypes: ['Microsoft.Network/virtualNetworks'] } })) });
  assert.match(typed.scopeNote, /a different resource type filter \(none earlier, microsoft\.network\/virtualnetworks later\)/);
  assert.deepEqual(typed.resources.removed.map((n) => n.name), ['vnet-gone'], 'a network that is missing from a networks-only run is removed');
  assert.deepEqual(typed.resources.notCompared.map((x) => [x.node.name, x.reason]), [['stwest', 'outside-filter'], ['vm-east', 'outside-filter']]);
  assert.equal(typed.resources.removed.some((n) => n.name === 'snet-1'), false, 'a subnet goes with its network type');
  assert.match(typed.notes.join(' '), /The later inventory was narrowed to certain resource types\. 2 resource\(s\) found only in the other inventory are outside that filter and are listed as not compared, not as removed/);
  assert.equal(typed.coverage.after.complete, true, 'a filter is not a failure');

  // Later run narrowed to one region, written the long way.
  const regional = compareSnapshots({ before, after: snap(inventory([all[0]], { scope: { ...scope, locations: ['westus3'] } })) });
  assert.match(regional.scopeNote, /a different region filter \(none earlier, westus3 later\)/);
  assert.deepEqual(regional.resources.removed.map((n) => n.name), ['stwest', 'vnet-gone']);
  assert.deepEqual(regional.resources.notCompared.map((x) => x.node.name), ['vm-east', 'vnet-east']);
  assert.match(regional.notes.join(' '), /narrowed to certain regions/);
  const spelled = compareSnapshots({ before: snap(inventory([all[0]], { scope: { ...scope, locations: ['West US 3'] } })), after: snap(inventory([all[0]], { scope: { ...scope, locations: ['westus3'] } })) });
  assert.equal(spelled.scopeNote, null, 'the same region written two ways is the same filter');

  // Both filters, and the other direction: a wider later run does not "add" what the earlier filter left out.
  const both = { ...scope, resourceTypes: ['microsoft.network/virtualNetworks', VM], locations: ['eastus2'] };
  const widened = compareSnapshots({ before: snap(inventory([all[3]], { scope: both })), after: before });
  assert.match(widened.scopeNote, /a different resource type filter .*; a different region filter/);
  assert.deepEqual(widened.resources.added.map((n) => n.name), ['vnet-east'], 'inside the earlier filter and new');
  assert.deepEqual(widened.resources.notCompared.map((x) => [x.node.name, x.missingFrom]).sort(), [['snet-1', 'earlier'], ['stwest', 'earlier'], ['vnet-a', 'earlier'], ['vnet-gone', 'earlier']]);
  // The same filter on both sides: no note, plain comparison.
  const same = compareSnapshots({ before: snap(inventory([all[0], all[1]], { scope: { ...scope, resourceTypes: [VNET] } })), after: snap(inventory([all[0]], { scope: { ...scope, resourceTypes: [VNET.toLowerCase()] } })) });
  assert.deepEqual([same.scopeNote, same.resources.removed.map((n) => n.name), same.resources.notCompared], [null, ['vnet-gone'], []]);
});

test('a partial resource list is said on every cover, coverage table, index and in the history', (t) => {
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }], resourceTypes: ['Microsoft.Network/virtualNetworks', 'Microsoft.Storage/storageAccounts'], locations: ['westus3'] };
  const message = 'Only part of the resources was read: the read stopped at request 3.';
  const partialText = inventory([res(SUB_A, VNET, 'vnet-a'), res(SUB_A, STORAGE, 'stone')], { retrievedAt: day(9), scope, complete: false, incomplete: [{ section: 'resources', status: 'denied', message }], sections: { resources: { status: 'denied', count: 2, message }, advisor: { status: 'ok', count: 0 } } });
  const wholeText = inventory([res(SUB_A, VNET, 'vnet-a')], { retrievedAt: day(2), scope: { subscriptions: scope.subscriptions }, complete: false, incomplete: [{ section: 'advisor', status: 'denied', message: 'no' }], sections: { resources: { status: 'ok', count: 1 }, advisor: { status: 'denied', message: 'no' } } });
  const partial = snap(partialText); const whole = snap(wholeText);
  assert.deepEqual([resourcesPartial(partial.inventory), resourcesPartial(partial.graph), resourcesPartial(partial.inventory.sections), resourcesPartial(whole.inventory), resourcesPartial({}), resourcesPartial(null)], [true, true, true, false, false, false]);

  // The scope line names the filters, and says partial.
  assert.equal(scopeText(partial.inventory), 'Contoso A, only types Microsoft.Network/virtualNetworks, Microsoft.Storage/storageAccounts, only region westus3 (partial: not every resource was read)');
  assert.equal(scopeText(whole.inventory), 'Contoso A', 'Advisor denied does not make the resource list partial');
  assert.equal(scopeText({ scope: { subscriptionId: SUB_A, locations: ['westus3', 'eastus2'], resourceTypes: ['Microsoft.Compute/disks'] } }), `${SUB_A}, only type Microsoft.Compute/disks, only regions westus3, eastus2`);

  // Coverage rows: "Partly read", with the reason and the sentence; never "Not read".
  const row = coverageRows(partial.inventory.sections)[0];
  assert.match(row[1], /<span class="cov denied">Partly read: 2 records<\/span>/);
  assert.ok(row[2].includes('the read stopped at request 3.') && row[2].includes('A resource that is not listed was not read; that does not show it is absent.'));
  assert.match(coverageRows(whole.inventory.sections)[0][1], />Read</);

  // Every report made from it says so on its cover (the scope line) and in its coverage table or callout.
  const args = (x) => ({ graph: x.graph, inventory: x.inventory, generator: 'SpartanAtlas test' });
  for (const [name, html] of [['summary', summaryReport(args(partial))], ['governance', governanceReport(args(partial))], ['audit', auditReport({ ...args(partial), inventoryPath: 'x.json', inventorySha256: 'ab' })]]) {
    assert.ok(html.includes('(partial: not every resource was read)'), `${name}: cover`);
    assert.ok(html.includes('Partly read: 2 records') && html.includes('that does not show it is absent'), `${name}: coverage`);
    assert.equal(/white-space:\s*nowrap/.test(html), false, name);
  }
  assert.match(summaryReport(args(partial)), /<strong>Incomplete discovery\.<\/strong> The resource list is partial: [^<]*that does not show it is absent\./);
  const wholeSummary = summaryReport(args(whole));
  assert.match(wholeSummary, /<strong>Incomplete discovery\.<\/strong> advisor: no/);
  assert.equal(wholeSummary.includes('The resource list is partial') || wholeSummary.includes('(partial:'), false, 'a whole resource list is not called partial');

  // The command line: report, details, and the index page that render writes.
  const base = temp(t);
  const file = join(base, 'partial.json'); writeFileSync(file, partialText);
  for (const type of ['details', 'network', 'summary']) {
    const out = join(base, `${type}.pdf`);
    const r = run(['report', file, '--type', type, '--html-only', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(out.replace('.pdf', '.html'), 'utf8').includes('(partial: not every resource was read)'), `${type}: cover`);
  }
  const index = indexPage({ title: 'x', subtitle: `Read-only export. ${PARTIAL_RESOURCES_TEXT}`, groups: [], totals: { resources: 2, links: 0, groups: 1 } });
  assert.ok(index.includes('The resource list is partial') && index.includes('that does not show it is absent'));

  // Snapshot manifest, timeline and history page.
  const store = openStore(join(base, 'store'));
  const w = store.save(wholeText).entry; const p = store.save(partialText).entry;
  assert.deepEqual([w.complete, w.resourcesPartial, w.notRead.filter((s) => s.status === 'denied')], [false, false, [{ section: 'advisor', status: 'denied' }]]);
  assert.deepEqual([p.complete, p.resourcesPartial, p.notRead.filter((s) => s.status === 'denied')], [false, true, [{ section: 'resources', status: 'denied' }]]);
  assert.match(p.scope.text, /only region westus3 \(partial: not every resource was read\)$/);
  assert.deepEqual(store.timeline().map((r) => [r.complete, r.resourcesPartial]), [[false, false], [false, true]]);
  const saved = saveSnapshot(join(base, 'store2'), file);
  assert.deepEqual([saved.complete, saved.resourcesPartial], [false, true], 'a caller of saveSnapshot can flag it');
  const html = historyPage({ rows: store.timeline(), storeName: 'snapshots' });
  assert.match(html, /<strong>1 snapshot holds only part of the resources\.<\/strong>/);
  assert.match(html, /<span class="cov error">Partial resource list<\/span>/);
  assert.match(html, /<span class="cov error">Incomplete<\/span>/);
  const S = ['--store', join(base, 'store')];
  const tl = run(['snapshot', 'timeline', ...S]).stdout;
  assert.match(tl, /2026-11-02 08:30Z .*  INCOMPLETE\n2026-11-09 08:30Z .*  PARTIAL RESOURCE LIST\n/);
  assert.match(tl, /INCOMPLETE: a part of discovery other than resources was refused or failed\. The resource and link counts are whole/);
  assert.match(run(['snapshot', 'show', 'latest', ...S]).stdout, /complete {2}no; the resource list is partial; not read: .*resources \(denied\)/);
  // Compared: the earlier (whole) one against the later (partial) one removes nothing; the note says why.
  const cmp = run(['snapshot', 'compare', '--json', ...S]);
  assert.match(cmp.stderr, /holds only part of the resources/);
  const d = JSON.parse(cmp.stdout);
  assert.deepEqual([d.resources.removed, d.coverage.after.resources, d.coverage.before.resources], [[], 'partial', 'all']);
  assert.match(d.scopeNote, /a different resource type filter .*; a different region filter/);
  // And backwards: the incomplete-but-whole snapshot on the later side is compared as usual.
  const back = run(['snapshot', 'compare', 'latest', 'previous', '--json', ...S]);
  assert.match(back.stderr, /Its resource list was read in full, so resources are compared as usual/);
  assert.deepEqual(JSON.parse(back.stdout).resources.removed.map((n) => n.name), ['stone']);
});

// ---- Fix round 1 (independent code review) -------------------------------------------

test('CR-09: a whole tag block that appears or goes keeps tags named like volatile fields', () => {
  const bare = res(SUB_A, STORAGE, 'sttags');
  const tagged = { ...bare, tags: { timestamp: '2026', etag: 'abc', env: 'prod' } };
  const names = (d) => d.tags.map((x) => [x.name, x.change]).sort();
  const gained = compareSnapshots({ before: snap(inventory([bare])), after: snap(inventory([tagged])) });
  assert.deepEqual(names(gained), [['env', 'added'], ['etag', 'added'], ['timestamp', 'added']]);
  assert.deepEqual(gained.summary.tags, { added: 3, removed: 0, changed: 0, resources: 1 });
  assert.deepEqual(compareRecords(bare, tagged), [{ path: 'tags', change: 'added', after: { timestamp: '2026', etag: 'abc', env: 'prod' }, area: 'tags' }]);
  const lost = compareSnapshots({ before: snap(inventory([tagged])), after: snap(inventory([bare])) });
  assert.deepEqual(names(lost), [['env', 'removed'], ['etag', 'removed'], ['timestamp', 'removed']]);
  // Outside tags a whole added block still drops its volatile fields.
  assert.deepEqual(compareRecords(bare, { ...bare, properties: { rule: { etag: 'W/"1"', port: 443 } } })[0].after, { rule: { port: 443 } });
});

test('CR-20: letter case alone is not a change in an ID, a type, a region, a group or a tag name', () => {
  const a = res(SUB_A, STORAGE, 'stcase', { tags: { Env: 'prod', Owner: 'net' }, properties: { minimumTlsVersion: 'TLS1_2' } });
  const b = { ...a, id: a.id.toUpperCase(), type: STORAGE, resourceGroup: 'RG-Snap', location: 'West US 3', subscriptionId: SUB_A.toUpperCase(), tags: { env: 'prod', OWNER: 'net' } };
  assert.deepEqual(compareRecords(a, b), []);
  const d = compareSnapshots({ before: snap(inventory([a])), after: snap(inventory([b])) });
  assert.deepEqual([d.summary.resources, d.summary.tags, d.summary.identical], [{ added: 0, removed: 0, modified: 0, unchanged: 1 }, { added: 0, removed: 0, changed: 0, resources: 0 }, true]);
  // What a person changed is still a change: a tag value, a tag value's case, a name, a property's case.
  assert.deepEqual(compareRecords(a, { ...b, tags: { env: 'Prod', OWNER: 'net' } }).map((c) => [c.path, c.change, c.before, c.after]), [['tags.env', 'changed', 'prod', 'Prod']]);
  assert.deepEqual(compareRecords(a, { ...a, name: 'STCASE' }).map((c) => c.path), ['name']);
  assert.deepEqual(compareRecords(a, { ...a, properties: { minimumTlsVersion: 'tls1_2' } }).map((c) => c.path), ['properties.minimumTlsVersion']);
  assert.deepEqual(compareRecords(a, { ...a, location: 'westus2' }).map((c) => c.path), ['location']);
});

test('CR-12, CR-21: what is outside the later scope is not compared, never removed; nor are its containers', () => {
  const RG = (sub, group, name) => ({ id: `/subscriptions/${sub}/resourceGroups/${group}/providers/${STORAGE}/${name}`, name, type: STORAGE.toLowerCase(), location: 'westus3', resourceGroup: group, subscriptionId: sub });
  const subs = [{ id: SUB_A, name: 'Contoso A' }, { id: SUB_B, name: 'Contoso B' }];
  const all = [RG(SUB_A, 'rg-one', 'stone'), RG(SUB_A, 'rg-one', 'stgone'), RG(SUB_A, 'rg-two', 'sttwo'), RG(SUB_B, 'rg-b', 'stb')];
  const before = snap(inventory(all, { scope: { subscriptions: subs } }));
  const names = (list) => list.map((x) => (x.node ?? x.container ?? x).name).sort();
  const later = (kept, scope) => compareSnapshots({ before, after: snap(inventory(all.filter((r) => kept.includes(r.name)), { scope, sections: { resources: { status: 'ok', count: kept.length } } })) });

  // The same scope: a missing resource is removed, as before.
  assert.deepEqual(names(later(['stone', 'sttwo', 'stb'], { subscriptions: subs }).resources.removed), ['stgone']);

  // One account of the two.
  const sub = later(['stone', 'sttwo'], { subscriptionId: SUB_A, subscriptions: [subs[0]] });
  assert.deepEqual(names(sub.resources.removed), ['stgone'], 'inside the later scope and gone: removed');
  assert.deepEqual(sub.resources.notCompared.map((x) => [x.node.name, x.missingFrom, x.reason]), [['stb', 'later', 'outside-scope']]);
  assert.deepEqual([names(sub.containers.removed), names(sub.containers.notCompared)], [[], ['Contoso B', 'rg-b']]);
  assert.deepEqual(sub.summary.notCompared, { resources: 1, links: 0, findings: 0, containers: 2 });
  assert.match(sub.notes.join(' '), /The later inventory was narrowed to certain subscriptions\. 1 resource\(s\) found only in the other inventory are outside that scope and are listed as not compared, not as removed: they were not read, which does not mean they were deleted\./);
  assert.deepEqual(changeOverlay(sub).removed.length, 1);

  // One group.
  const group = later(['stone'], { subscriptions: [subs[0]], resourceGroup: 'RG-One' });
  assert.deepEqual([names(group.resources.removed), names(group.resources.notCompared)], [['stgone'], ['stb', 'sttwo']]);
  assert.ok(group.resources.notCompared.every((x) => x.reason === 'outside-scope'));
  assert.deepEqual([names(group.containers.removed), names(group.containers.notCompared)], [[], ['Contoso B', 'rg-b', 'rg-two']]);
  assert.match(group.notes.join(' '), /narrowed to certain subscriptions, one resource group\./);

  // A tag filter: a deleted resource and one that only lost the tag look the same, so nothing is called removed.
  const tag = later(['stone'], { subscriptions: subs, tags: { env: 'prod' } });
  assert.deepEqual([names(tag.resources.removed), names(tag.resources.notCompared), tag.summary.resources.removed], [[], ['stb', 'stgone', 'sttwo'], 0]);
  assert.deepEqual(names(tag.containers.removed), []);
  assert.match(tag.notes.join(' '), /narrowed to certain subscriptions, resources with certain tags\. 3 resource\(s\) found only in the other inventory are outside that scope, or cannot be told apart from resources that only lost or gained the tag, and are listed as not compared/);
  assert.match(tag.scopeNote, /a different tag filter/);

  // The other way round: a wider later inventory does not "add" what the earlier one could not hold.
  const widened = compareSnapshots({ before: snap(inventory([all[0]], { scope: { subscriptions: [subs[0]], resourceGroup: 'rg-one' } })), after: before });
  assert.deepEqual([names(widened.resources.added), names(widened.resources.notCompared), names(widened.containers.added)], [['stgone'], ['stb', 'sttwo'], []]);
  assert.ok(widened.resources.notCompared.every((x) => x.missingFrom === 'earlier'));

  // CR-21: a partial later read, no hierarchy listed on either side: the unread account and its group are not "removed",
  // and a comparison with nothing to show for itself is not called a difference.
  const partial = compareSnapshots({ before, after: snap(inventory(all.filter((r) => r.subscriptionId === SUB_A), { scope: { subscriptions: subs }, complete: false, sections: { resources: { status: 'error', count: 3, message: 'stopped', failedSubscriptions: [SUB_B] } } })) });
  assert.deepEqual([names(partial.containers.removed), names(partial.containers.notCompared), partial.summary.containers, partial.summary.identical], [[], ['Contoso B', 'rg-b'], { added: 0, removed: 0 }, true]);
  // A hierarchy that was listed on the later side is evidence: a group missing from it is removed.
  const listed = { subscriptions: subs.map((s) => ({ subscriptionId: s.id, name: s.name, state: 'Enabled', managementGroup: null })), resourceGroups: [{ id: `/subscriptions/${SUB_A}/resourceGroups/rg-one`, name: 'rg-one', subscriptionId: SUB_A, location: 'westus3', tags: {} }] };
  const real = compareSnapshots({ before, after: snap(inventory([all[0], all[1]], { scope: { subscriptions: subs }, containers: listed, sections: { resources: { status: 'ok', count: 2 }, containers: { status: 'ok' } } })) });
  assert.deepEqual([names(real.containers.removed), real.containers.notCompared], [['rg-b', 'rg-two'], []]);
});

test('CR-02: a finding that rests on resources one side did not read is not new and not resolved', () => {
  const NIC = 'Microsoft.Network/networkInterfaces';
  const VM = 'Microsoft.Compute/virtualMachines';
  const PIP = 'Microsoft.Network/publicIPAddresses';
  const nicId = rid(SUB_A, NIC, 'nic-web');
  const all = [
    res(SUB_A, VM, 'vm-web', { properties: { networkProfile: { networkInterfaces: [{ id: nicId }] } } }),
    res(SUB_A, NIC, 'nic-web', { properties: { virtualMachine: { id: rid(SUB_A, VM, 'vm-web') }, ipConfigurations: [{ name: 'ipconfig1', properties: { publicIPAddress: { id: rid(SUB_A, PIP, 'pip-web') } } }] } }),
    res(SUB_A, PIP, 'pip-web', { properties: { ipAddress: '203.0.113.10' } }),
  ];
  const scope = { subscriptions: [{ id: SUB_A, name: 'Contoso A' }] };
  const before = snap(inventory(all, { scope }));
  const exposed = before.graph.findings.find((f) => f.check === 'vm-public-ip');
  assert.ok(exposed && exposed.evidence.some((e) => /nic-web$/.test(e.record)), 'the fixture has the finding, and its evidence names the network interface');
  const vmOnly = snap(inventory([all[0]], { scope: { ...scope, resourceTypes: ['microsoft.compute/virtualmachines'] }, sections: { resources: { status: 'ok', count: 1 } } }));
  const d = compareSnapshots({ before, after: vmOnly });
  assert.deepEqual([d.findings.resolved, d.findings.added, d.summary.findings.resolved], [[], [], 0], 'the machine is in both, but the interface the finding rests on was outside the later filter');
  assert.ok(d.summary.notCompared.findings >= 1);
  // Read in full and really gone: resolved.
  const fixed = compareSnapshots({ before, after: snap(inventory([all[0]], { scope, sections: { resources: { status: 'ok', count: 1 } } })) });
  assert.ok(fixed.findings.resolved.some((f) => f.id === exposed.id));

  // A finding of SpartanAtlas about a container, where one side read only part of that container's resources.
  const rgNative = `/subscriptions/${SUB_A}/resourceGroups/rg-snap`;
  const withFinding = (s, title) => ({ ...s, graph: { ...s.graph, findings: [...s.graph.findings, { id: `spartanatlas:fixture:${title}`, node: null, target: rgNative, source: 'spartanatlas', kind: 'hygiene', check: 'fixture', severity: 'low', certainty: 'potential', title, evidence: [] }] } });
  const narrowed = compareSnapshots({ before, after: withFinding(vmOnly, 'Group looks empty') });
  assert.deepEqual(narrowed.findings.added.map((f) => f.title), [], 'the later read was narrowed: what it says about the whole group is not a new finding');
  const whole = compareSnapshots({ before, after: withFinding(snap(inventory(all, { scope })), 'Group looks odd') });
  assert.deepEqual(whole.findings.added.map((f) => f.title), ['Group looks odd'], 'both sides read the group in full: a new finding is new');
});

test('CR-22: run counts say what was not compared', async () => {
  const { changeCounts } = await import('../src/automation/run.mjs');
  const subs = [{ id: SUB_A, name: 'Contoso A' }, { id: SUB_B, name: 'Contoso B' }];
  const all = [res(SUB_A, STORAGE, 'sta'), res(SUB_B, STORAGE, 'stb')];
  const d = compareSnapshots({ before: snap(inventory(all, { scope: { subscriptions: subs } })), after: snap(inventory([all[0]], { scope: { subscriptions: subs }, complete: false, sections: { resources: { status: 'error', count: 1, message: 'stopped', failedSubscriptions: [SUB_B] } } })) });
  const counts = changeCounts(JSON.parse(JSON.stringify(d)));
  assert.deepEqual(counts.resources, { added: 0, removed: 0, modified: 0 });
  assert.deepEqual(counts.containers, { added: 0, removed: 0 });
  assert.deepEqual(counts.notCompared, { resources: 1, links: 0, findings: 0, containers: 2 }); // the unread account and its group
  assert.equal(counts.identical, true, 'nothing differs in what both sides read; notCompared says the comparison was not whole');
  // Nothing left out: zeros, never missing.
  assert.deepEqual(changeCounts(JSON.parse(JSON.stringify(compareSnapshots({ before: snap(inventory(all)), after: snap(inventory(all)) })))).notCompared, { resources: 0, links: 0, findings: 0, containers: 0 });
});

test('CR-36: a lock dated in the future does not hold the store for ever', (t) => {
  const dir = join(temp(t), 'store');
  const clock = { at: Date.now() };
  const store = openStore(dir, { now: () => new Date(clock.at) });
  store.save(inv(1));
  const lock = join(dir, '.lock');
  writeFileSync(lock, JSON.stringify({ pid: 1, time: '2099-01-01T00:00:00Z' }));
  // Just written: it is held (the file's own time counts, not the impossible one inside it) ...
  assert.throws(() => store.save(inv(8)), (err) => err.code === LOCKED);
  assert.ok(store.lockInfo().age < LOCK_STALE_MS && store.lockInfo().age >= -5000);
  // ... and taken over once it is older than the limit, like any lock left behind.
  clock.at += LOCK_STALE_MS + 60_000;
  assert.equal(store.save(inv(8)).existing, false);
  assert.equal(existsSync(lock), false);
  // A lock whose file time is itself far in the future is stale at once.
  writeFileSync(lock, JSON.stringify({ pid: 1, time: '2099-01-01T00:00:00Z' }));
  nodeFs.utimesSync(lock, new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
  assert.equal(store.save(inv(15)).existing, false);
  assert.equal(store.list().length, 3);
});

test('CR-37: verify reports a changed file without a manifest, and does not keep asking for a repair that changes nothing', (t) => {
  const dir = join(temp(t), 'store');
  const store = openStore(dir);
  const a = store.save(inv(1)).entry;
  const b = store.save(inv(8)).entry;
  const file = join(dir, 'inventories', `${a.id}.json`);
  writeFileSync(file, readFileSync(file, 'utf8').replace('vnet-a', 'vnet-z'));
  rmSync(join(dir, 'index.json'));
  const S = ['--store', dir];

  const check = store.verify();
  assert.equal(check.manifest, 'missing');
  assert.ok(check.problems.some((p) => p.id === a.id && /changed after it was saved/.test(p.problem) && p.repairable === false), 'the changed file is reported although nothing lists it');
  assert.equal(check.problems.some((p) => p.id === b.id), false);
  const first = run(['snapshot', 'verify', ...S]);
  assert.equal(first.status, 2);
  assert.match(first.stdout, new RegExp(`${a.id}: .*changed after it was saved`));
  assert.match(first.stdout, /Run "spartanatlas snapshot verify --repair"/, 'the missing manifest is something a repair writes again');

  assert.equal(run(['snapshot', 'verify', '--repair', ...S]).status, 2, 'the changed file is still there');
  const after = store.verify();
  assert.deepEqual([after.manifest, after.checked, after.ok, after.repairable], ['ok', 1, 1, false]);
  assert.deepEqual(after.problems.map((p) => [p.id, p.repairable]), [[a.id, false]]);
  const second = run(['snapshot', 'verify', ...S]);
  assert.equal(second.status, 2);
  assert.doesNotMatch(second.stdout, /verify --repair/, 'a repair would change nothing now, so it is not suggested again');
  assert.match(second.stdout, /1 of these a repair does not change: the file is left where it is and is not listed as a snapshot\. Restore it from a copy, or remove it yourself\./);
  assert.ok(existsSync(file), 'never deleted');
});

test('the same tag filter on both sides: a resource that left or joined it is its own category, never removed or added', async (t) => {
  const { changeCounts } = await import('../src/automation/run.mjs');
  const NIC = 'Microsoft.Network/networkInterfaces';
  const subs = [{ id: SUB_A, name: 'Contoso A' }];
  const tagged = (type, name, extra = {}) => res(SUB_A, type, name, { tags: { env: 'prod' }, ...extra });
  const subnetId = `${rid(SUB_A, VNET, 'vnet-a')}/subnets/snet-1`;
  const vnet = tagged(VNET, 'vnet-a', { properties: { subnets: [{ id: subnetId, name: 'snet-1', properties: { addressPrefix: '10.0.0.0/24' } }] } });
  const left = tagged(NIC, 'nic-left', { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { subnet: { id: subnetId } } }] } });
  const leftOpen = tagged(STORAGE, 'stleft', { properties: { allowBlobPublicAccess: true } });
  const joined = tagged(STORAGE, 'stjoined');
  const scopeOf = (tags) => ({ subscriptions: subs, tags });
  const side = (resources, tags, day = 1) => inventory(resources, { retrievedAt: `2026-11-0${day}T08:30:00Z`, scope: scopeOf(tags), sections: { resources: { status: 'ok', count: resources.length } } });
  const before = snap(side([vnet, left, leftOpen], { env: 'prod' }));
  assert.ok(before.graph.findings.some((f) => /stleft$/.test(f.node ?? '')), 'the fixture has a finding on stleft');
  // The same filter, written with another letter case for the key.
  const d = compareSnapshots({ before, after: snap(side([vnet, joined], { ENV: 'prod' }, 2)) });
  assert.deepEqual([d.resources.removed, d.resources.added, d.resources.notCompared], [[], [], []]);
  assert.deepEqual([d.resources.leftFilter.map((n) => n.name), d.resources.joinedFilter.map((n) => n.name)], [['nic-left', 'stleft'], ['stjoined']]);
  assert.deepEqual([d.summary.resources, d.summary.leftFilter, d.summary.joinedFilter, d.summary.identical], [{ added: 0, removed: 0, modified: 0, unchanged: 2 }, 2, 1, false]);
  assert.equal(d.links.removed.some((l) => l.fromName === 'nic-left'), false, 'its links are not "removed"');
  assert.equal(d.findings.resolved.some((f) => /stleft$/.test(f.node ?? '')), false, 'its findings are not "resolved"');
  assert.ok(d.summary.notCompared.links >= 1 && d.summary.notCompared.findings >= 1 && d.summary.notCompared.resources === 0);
  assert.match(d.notes.join(' '), /Both inventories were narrowed to the same tag filter \(env=prod\)\. 2 resource\(s\) found only in the earlier one no longer match it: deleted, or the tag was removed or changed; the inventory cannot tell which\. 1 found only in the later one now match it: new, or newly tagged\. They are not counted as removed or added/);
  assert.equal(d.scopeNote, null);
  assert.deepEqual([changeOverlay(d).removed, changeOverlay(d).added], [[], []]);

  // Nothing left or joined: the keys are there with zeros, and the comparison is identical.
  const same = compareSnapshots({ before, after: before });
  assert.deepEqual([same.summary.leftFilter, same.summary.joinedFilter, same.summary.identical, same.resources.leftFilter], [0, 0, true, []]);
  // A different tag filter, or one on one side only: not compared, and no such keys.
  for (const tags of [{ env: 'dev' }, { env: 'prod', owner: 'net' }]) {
    const other = compareSnapshots({ before, after: snap(side([vnet], tags, 2)) });
    assert.deepEqual([other.resources.removed, other.resources.notCompared.map((x) => [x.node.name, x.reason]), 'leftFilter' in other.summary, 'leftFilter' in other.resources], [[], [['nic-left', 'outside-scope'], ['stleft', 'outside-scope']], false, false], JSON.stringify(tags));
  }
  const untagged = compareSnapshots({ before: snap(inventory([vnet, left], { scope: { subscriptions: subs } })), after: snap(inventory([vnet], { scope: { subscriptions: subs } })) });
  assert.deepEqual([untagged.resources.removed.map((n) => n.name), 'leftFilter' in untagged.summary], [['nic-left'], false], 'without a tag filter, missing is removed');

  // run.json counts, the change report, and the command line.
  const counts = changeCounts(JSON.parse(JSON.stringify(d)));
  assert.deepEqual([counts.resources, counts.leftFilter, counts.joinedFilter], [{ added: 0, removed: 0, modified: 0 }, 2, 1]);
  assert.deepEqual([changeCounts(JSON.parse(JSON.stringify(untagged))).leftFilter, changeCounts(JSON.parse(JSON.stringify(untagged))).joinedFilter], [null, null], 'no shared tag filter: not applicable, not zero');
  const html = changeReport({ diff: d, generator: 'test' });
  assert.match(html, /id="tag-filter-h">Tag filter</);
  assert.match(html, /nic-left<span[^>]*>[^<]*<\/span><\/th><td[^>]*>No longer matches the tag filter<\/td><td[^>]*>Deleted, or the tag was removed or changed/);
  assert.match(html, /stjoined<span[^>]*>[^<]*<\/span><\/th><td[^>]*>Now matches the tag filter<\/td><td[^>]*>New, or newly tagged/);
  assert.doesNotMatch(changeReport({ diff: untagged, generator: 'test' }), /id="tag-filter-h"/);

  const dir = temp(t);
  const S = ['--store', join(dir, 'store')];
  for (const [name, text] of [['one.json', side([vnet, left, leftOpen], { env: 'prod' })], ['two.json', side([vnet, joined], { env: 'prod' }, 2)]]) {
    writeFileSync(join(dir, name), text);
    assert.equal(run(['snapshot', 'save', join(dir, name), ...S]).status, 0);
  }
  const text = run(['snapshot', 'compare', '--html-only', '--out', join(dir, 'change.pdf'), ...S]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /resources: 0 added, 0 removed, 0 modified/);
  assert.match(text.stdout, /tag filter \(the same in both\): 2 no longer match it \(deleted, or the tag was removed or changed\), 1 now match it \(new, or newly tagged\)/);
  const json = JSON.parse(run(['diff', join(dir, 'one.json'), join(dir, 'two.json'), '--json']).stdout);
  assert.deepEqual([json.summary.leftFilter, json.summary.joinedFilter, json.summary.resources.removed], [2, 1, 0]);
});
