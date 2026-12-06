// The command line when it is used wrongly: an option that does not exist, a value
// that cannot match, two names for one option, help for one command. A mistake is
// one plain line and a non-zero exit code; it is never a stack trace, and never an
// empty result that reads as "nothing found". Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { policyOverview, EXEMPTION_STATUS_TEXT } from '../src/analysis/access.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { createApiServer, newToken } from '../src/server/api.mjs';
import { createLogger } from '../src/automation/log.mjs';
import { shownPath } from '../src/util/shown-path.mjs';
import { inventoryProblems } from '../src/providers/registry.mjs';
import { OPTIONS, COMMANDS, COMMAND_NAMES, COMMON_OPTIONS, optionsOf, optionsNotAccepted, parseOptions, commandHelp } from '../src/cli/help.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join('examples', 'azure-governance', 'inventory.json');
const VM_SUBNET = join('examples', 'azure-vm-subnet', 'inventory.json');

function cli(args, { cwd = ROOT } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SPARTANATLAS_NO_CONFIG: '1' } });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** A refusal: the exit code, one message that starts with the program name, and no stack trace. */
function refused(args, status, pattern, opts) {
  const r = cli(args, opts);
  const what = `spartanatlas ${args.join(' ')}`;
  assert.equal(r.status, status, `${what} should exit ${status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, /^spartanatlas: /, `${what}: a failure names the program`);
  assert.doesNotMatch(r.stderr, /\n\s+at .+\(|node:internal|ERR_PARSE_ARGS|TypeError/, `${what}: no stack trace`);
  assert.match(r.stderr, pattern, what);
  return r;
}
function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-usage-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Two subscriptions that each have a group "rg-shared".
const SUB_A = '00000000-0000-0000-0000-00000000000a';
const SUB_B = '11111111-1111-1111-1111-11111111111b';
function twinInventory() {
  const vnet = (sub, n) => ({
    id: `/subscriptions/${sub}/resourceGroups/rg-shared/providers/Microsoft.Network/virtualNetworks/vnet-${n}`, name: `vnet-${n}`, type: 'microsoft.network/virtualnetworks',
    location: 'westus3', resourceGroup: 'rg-shared', subscriptionId: sub, tags: {}, properties: { addressSpace: { addressPrefixes: ['10.0.0.0/16'] }, subnets: [] },
  });
  return {
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', retrievedAt: '2026-01-01T00:00:00Z',
    scope: { subscriptions: [{ id: SUB_A, name: 'Twin Alpha (fictional)' }, { id: SUB_B, name: 'Twin Beta (fictional)' }] },
    resources: [vnet(SUB_A, 'alpha'), vnet(SUB_B, 'beta')],
  };
}

// ---------------------------------------------------------------- CR-07

test('CR-07: an unknown option, a missing value or a dash value is one plain line, never a stack trace; exit 2 with SA_USAGE for run, config, schedule and serve', () => {
  refused(['--bogus'], 1, /^spartanatlas: Unknown option '--bogus'\. Run "spartanatlas --help" for the options\.\n$/);
  refused(['search', GOV, '--group'], 1, /^spartanatlas: Option '--group <value>' argument missing\. Run "spartanatlas --help" for the options\.\n$/);
  refused(['trace', VM_SUBNET, 'vm-web-01', '--depth', '-1'], 1, /^spartanatlas: Option '--depth' argument is ambiguous\. A value that starts with a dash is written as --name=value\. /);
  // The value written the way the message says is read, and refused for what it is.
  refused(['trace', VM_SUBNET, 'vm-web-01', '--depth=-1'], 1, /depth/);
  const run = refused(['run', VM_SUBNET, '--bogus'], 2, /^spartanatlas: Unknown option '--bogus'\. Run "spartanatlas --help" for the options\. \[SA_USAGE\]\n$/);
  assert.equal(run.stdout, '');
  for (const command of ['config', 'schedule', 'serve']) refused([command, '--bogus'], 2, /Unknown option '--bogus'.* \[SA_USAGE\]\n$/);
  refused(['serve', VM_SUBNET, '--port'], 2, /argument missing\. .*\[SA_USAGE\]\n$/);
  // Every other command: the same line, exit 1.
  for (const command of ['render', 'report', 'document', 'explore', 'export', 'diff', 'snapshot', 'search', 'trace', 'findings', 'access', 'coverage', 'graph', 'validate', 'doctor']) {
    const r = refused([command, VM_SUBNET, '--bogus'], 1, /^spartanatlas: Unknown option '--bogus'\./);
    assert.equal(r.stderr.trim().split('\n').length, 1, `${command}: one line`);
    assert.doesNotMatch(r.stderr, /SA_USAGE/);
  }
});

// ---------------------------------------------------------------- CR-16

test('CR-16: search applies --resource, and a group, account or severity that cannot match is refused, not "0 resources"', () => withTemp((dir) => {
  const one = cli(['search', VM_SUBNET, '--resource', 'vm-web-01']);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^vm-web-01 {2}\[Virtual machine\]/);
  assert.match(one.stdout, /^1 resource\(s\) match\.$/m);
  const all = cli(['search', VM_SUBNET]);
  assert.doesNotMatch(all.stdout, /^1 resource\(s\) match\.$/m, 'the sample has more than one resource, so --resource narrowed it');
  const json = JSON.parse(cli(['search', VM_SUBNET, '--resource', 'vm-web-01', '--json']).stdout);
  assert.deepEqual(json.map((n) => n.name), ['vm-web-01']);
  refused(['search', VM_SUBNET, '--resource', 'no-such-thing'], 3, /no-such-thing/);
  refused(['search', VM_SUBNET, '--group', 'nope'], 3, /nope/);
  refused(['search', VM_SUBNET, '--resource-group', 'nope'], 3, /nope/);
  refused(['search', VM_SUBNET, '--account', 'nope'], 3, /nope/);
  refused(['search', VM_SUBNET, '--subscription', 'nope'], 3, /nope/);
  refused(['search', VM_SUBNET, '--severity', 'critical'], 1, /--severity "critical" is not known\. Use: high, medium, low, info\./);
  // A group that exists still answers.
  assert.equal(cli(['search', VM_SUBNET, '--group', 'rg-atlas-demo']).status, 0);
  assert.ok(dir);
}));

test('CR-16: findings refuses a severity, kind, category or source no finding can have', () => {
  refused(['findings', GOV, '--severity', 'critical'], 1, /--severity "critical" is not known\. Use: high, medium, low, info\./);
  refused(['findings', GOV, '--severity', 'high,urgent'], 1, /--severity "urgent" is not known/);
  refused(['findings', GOV, '--category', 'nonsense'], 3, /nonsense/);
  refused(['findings', GOV, '--source', 'nonsense'], 3, /nonsense/);
  // D23: a word that is not a kind is refused, as text and as JSON; a real kind that matches nothing is an answer.
  refused(['findings', GOV, '--kind', 'exposures'], 1, /^spartanatlas: --kind "exposures" is not known\. Use: .*\bexposure\b.*\.\n$/);
  assert.equal(refused(['findings', GOV, '--kind', 'exposure,nonsense', '--json'], 1, /--kind "nonsense" is not known/).stdout, '');
  const none = cli(['findings', VM_SUBNET, '--kind', 'user-rule']);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^0 finding\(s\)\./m);
  assert.deepEqual(JSON.parse(cli(['findings', VM_SUBNET, '--kind', 'user-rule', '--json']).stdout), []);
  // Known words still filter.
  const high = JSON.parse(cli(['findings', GOV, '--json', '--severity', 'High']).stdout);
  assert.ok(high.length > 0 && high.every((f) => f.severity === 'high'));
  const cost = cli(['findings', GOV, '--category', 'cost']);
  assert.equal(cost.status, 0, cost.stderr);
});

test('CR-16: the API answers 400 for a severity, kind or certainty no finding can have', async (t) => {
  const graph = normalizeAzureInventory(readFileSync(join(ROOT, GOV), 'utf8'), { sourcePath: 'inventory.json' });
  const token = newToken();
  const api = createApiServer({ graph, token, logger: createLogger({ stream: null }), version: '9.9.9' });
  const { port } = await api.listen();
  t.after(() => api.close());
  const get = async (path) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, json: await r.json() }; };
  for (const [query, word] of [['severity=bogus', 'bogus'], ['kind=exposures', 'exposures'], ['certainty=confirmed', 'confirmed'], ['severity=high,critical', 'critical']]) {
    const r = await get(`/v1/findings?${query}`);
    assert.equal(r.status, 400, query);
    assert.equal(r.json.error.code, 'bad_request');
    assert.ok(r.json.error.message.includes(word), query);
    assert.equal(r.json.total, undefined, 'not an empty page');
  }
  const high = await get('/v1/findings?severity=high&kind=exposure,security&certainty=potential');
  assert.equal(high.status, 200);
  assert.equal(high.json.total, graph.findings.filter((f) => f.severity === 'high' && ['exposure', 'security'].includes(f.kind) && f.certainty === 'potential').length);
});

// ---------------------------------------------------------------- CR-18

test('CR-18: a group name that two subscriptions share is said to be from both, in search and in a report title', () => withTemp((dir) => {
  const file = join(dir, 'twin.json');
  writeFileSync(file, JSON.stringify(twinInventory()));
  const both = cli(['search', file, '--group', 'rg-shared']);
  assert.equal(both.status, 0, both.stderr);
  assert.match(both.stdout, /^2 resource\(s\) match\.$/m);
  assert.match(both.stderr, /^spartanatlas: resource group "rg-shared" exists in 2 subscriptions \(/);
  assert.ok(both.stderr.includes(`Twin Alpha (fictional) (${SUB_A})`) && both.stderr.includes(`Twin Beta (fictional) (${SUB_B})`), both.stderr);
  assert.match(both.stderr, /the results are from all of them\. Add --account <id-or-name> for one\.\n$/);
  // Named with its subscription: one answer, nothing to add.
  const one = cli(['search', file, '--group', 'rg-shared', '--account', 'Twin Beta (fictional)']);
  assert.equal(one.status, 0);
  assert.equal(one.stderr, '');
  assert.match(one.stdout, /^vnet-beta /);
  assert.match(one.stdout, /^1 resource\(s\) match\.$/m);
  // A name only one subscription has is not remarked on.
  assert.equal(cli(['search', VM_SUBNET, '--group', 'rg-atlas-demo']).stderr, '');
  // The report says what it covers.
  const out = join(dir, 'out', 'summary.pdf');
  const report = cli(['report', file, '--group', 'rg-shared', '--type', 'summary', '--html-only', '--out', out]);
  assert.equal(report.status, 0, report.stderr);
  const html = readFileSync(join(dir, 'out', readdirSync(join(dir, 'out')).find((f) => f.endsWith('.html'))), 'utf8');
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  assert.match(title, /resource group rg-shared in 2 subscriptions \(/);
  assert.ok(title.includes(SUB_A) && title.includes(SUB_B), title);
}));

// ---------------------------------------------------------------- CR-23, CR-24

test('CR-23: --no-config with --config is a usage error: exit 2 with SA_USAGE for run, exit 1 elsewhere', () => {
  refused(['run', VM_SUBNET, '--no-config', '--config', 'x.json'], 2, /^spartanatlas: --no-config and --config cannot be used together\. \[SA_USAGE\]\n$/);
  refused(['config', 'show', '--no-config', '--config', 'x.json'], 2, /cannot be used together\. \[SA_USAGE\]/);
  refused(['report', VM_SUBNET, '--no-config', '--config', 'x.json'], 1, /^spartanatlas: --no-config and --config cannot be used together\.\n$/);
});

test('CR-24: an option and its other name with different values are refused; the same value twice is one option', () => withTemp((dir) => {
  refused(['report', VM_SUBNET, '--group', 'rg-atlas-demo', '--resource-group', 'other', '--html-only', '--out', join(dir, 'a.pdf')], 1,
    /^spartanatlas: --group and --resource-group are the same option and were given different values \("rg-atlas-demo" and "other"\)\. Give one of them\.\n$/);
  refused(['search', VM_SUBNET, '--account', 'a', '--subscription', 'b'], 1, /--account and --subscription are the same option/);
  refused(['run', VM_SUBNET, '--group', 'a', '--resource-group', 'b'], 2, /are the same option.* \[SA_USAGE\]\n$/);
  assert.deepEqual(readdirSync(dir), [], 'nothing is written');
  const same = cli(['search', VM_SUBNET, '--group', 'rg-atlas-demo', '--resource-group', 'rg-atlas-demo']);
  assert.equal(same.status, 0, same.stderr);
}));

// ---------------------------------------------------------------- CR-38

test('CR-38: "help" and "<command> --help" print the usage of that command; a path outside the current folder is printed in full', () => withTemp((dir) => {
  const global = cli(['--help']);
  assert.equal(global.status, 0);
  const help = cli(['help']);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stdout, global.stdout);
  // Each command has its own help (the table of src/cli/help.mjs); see the tests below.
  const snap = cli(['snapshot', '--help']);
  assert.equal(snap.status, 0);
  assert.match(snap.stdout, /^spartanatlas snapshot: /);
  assert.notEqual(snap.stdout, global.stdout);
  assert.equal(cli(['help', 'snapshot']).stdout, snap.stdout);

  // From another folder, nothing is printed as ../../..
  const away = cli(['--help'], { cwd: dir });
  assert.doesNotMatch(away.stdout, /\.\.\//);
  const inventory = join(ROOT, VM_SUBNET);
  const wrote = cli(['report', inventory, '--type', 'summary', '--html-only', '--out', join(dir, 'out', 's.pdf')]);
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.doesNotMatch(wrote.stdout, /\.\.\//, wrote.stdout);
  assert.ok(wrote.stdout.includes(`Wrote ${join(dir, 'out').split('\\').join('/')}/`), wrote.stdout);
  // Under the current folder it stays short.
  const near = cli(['report', inventory, '--type', 'summary', '--html-only', '--out', join('near', 's.pdf')], { cwd: dir });
  assert.match(near.stdout, /^Wrote near\//m);

  assert.equal(shownPath('/a/b/c/file.json', '/a/b'), 'c/file.json');
  // "In full" includes the drive letter on Windows.
  assert.equal(shownPath('/a/x/file.json', '/a/b'), resolve('/a/x/file.json').split('\\').join('/'));
  assert.equal(shownPath('/a/b', '/a/b'), 'b');
  assert.equal(shownPath('c/file.json', '/a/b'), 'c/file.json');
}));

// ---------------------------------------------------------------- CR-39

test('CR-39: a tag filter without a name is refused', () => {
  refused(['search', VM_SUBNET, '--tag', '=x'], 1, /^spartanatlas: --tag "=x" has no tag name\. Use --tag name=value, or --tag name for any value\.\n$/);
  refused(['report', VM_SUBNET, '--tag', ' =x', '--html-only'], 1, /has no tag name/);
});

test('CR-39: coverage refuses a file that is not an inventory, with the check every other command makes', () => withTemp((dir) => {
  const wrong = join(dir, 'wrongformat.json');
  writeFileSync(wrong, JSON.stringify({ format: 'x', resources: [] }));
  const r = refused(['coverage', wrong], 1, /is not an inventory this version reads:\n {2}- format must be "spartanatlas\.azure-inventory\/v1"\n {2}- provider must be "azure"/);
  assert.equal(r.stdout, '');
  refused(['search', wrong], 1, /format must be "spartanatlas\.azure-inventory\/v1"/);
  assert.deepEqual(inventoryProblems({ format: 'x', resources: [] }), ['format must be "spartanatlas.azure-inventory/v1"', 'provider must be "azure"']);
  assert.deepEqual(inventoryProblems(JSON.parse(readFileSync(join(ROOT, VM_SUBNET), 'utf8'))), []);
  assert.equal(cli(['coverage', VM_SUBNET]).status, 0);
  assert.equal(cli(['coverage']).status, 0, 'the catalogue alone needs no inventory');
}));

test('CR-39: an exemption end date that cannot be read is "end date unreadable", never "No end date"', () => withTemp((dir) => {
  const inv = JSON.parse(readFileSync(join(ROOT, GOV), 'utf8'));
  const [bad, , none] = inv.governance.policyExemptions;
  bad.expiresOn = 'garbage';
  assert.equal(none.expiresOn ?? null, null, 'the sample keeps one exemption without an end date');
  const graph = normalizeAzureInventory(JSON.stringify(inv), { sourcePath: 'inventory.json' });
  assert.deepEqual(validateGraph(graph), []);
  const byName = new Map(policyOverview(graph).exemptions.map((x) => [x.name, x]));
  assert.deepEqual([byName.get(bad.name).status, byName.get(bad.name).expiresOn, byName.get(bad.name).days], ['unreadable', null, null]);
  assert.equal(byName.get(none.name).status, 'no-expiry');
  assert.match(EXEMPTION_STATUS_TEXT.unreadable, /^End date unreadable/);
  // An untouched inventory has no such mark.
  const clean = normalizeAzureInventory(readFileSync(join(ROOT, GOV), 'utf8'), { sourcePath: 'inventory.json' });
  assert.ok(clean.governance.policies.exemptions.every((x) => !('expiryUnreadable' in x)));

  const file = join(dir, 'garbage-expiry.json');
  writeFileSync(file, JSON.stringify(inv));
  const report = cli(['report', file, '--type', 'governance', '--html-only', '--out', join(dir, 'out', 'g.pdf')]);
  assert.equal(report.status, 0, report.stderr);
  const html = readdirSync(join(dir, 'out')).filter((f) => f.endsWith('.html')).map((f) => readFileSync(join(dir, 'out', f), 'utf8')).join('\n');
  const row = html.split('<tr').find((r) => r.includes(bad.name));
  assert.ok(row, 'the exemption has a row');
  assert.match(row, /End date unreadable/);
  assert.doesNotMatch(row, /No end date/);
}));

// ---------------------------------------------------------------- help for each command, from one table

/** The options a help text lists: the name at the start of each line of its "Options:" part. */
function listedOptions(help) {
  const part = help.split('\nOptions:\n')[1].split('\n\nExample:')[0];
  return part.split('\n').filter((l) => /^ {2}-/.test(l)).map((l) => /--([a-z][a-z-]*)/.exec(l)[1]);
}

test('help: every command has its own help, the same for "help <command>" and "<command> --help", with a usage line, its options and an example on a bundled sample', () => {
  assert.deepEqual(COMMAND_NAMES, ['render', 'explore', 'report', 'document', 'export', 'diff', 'snapshot', 'search', 'trace', 'findings', 'access', 'coverage', 'graph', 'validate', 'run', 'config', 'schedule', 'serve', 'doctor']);
  const general = cli(['--help']).stdout;
  for (const command of COMMAND_NAMES) {
    const help = cli(['help', command]);
    assert.equal(help.status, 0, command);
    assert.equal(help.stderr, '', command);
    assert.equal(help.stdout, `${commandHelp(command)}\n`, command);
    assert.equal(cli([command, '--help']).stdout, help.stdout, `${command} --help`);
    assert.equal(cli([command, '-h']).stdout, help.stdout, `${command} -h`);
    assert.notEqual(help.stdout, general, command);
    assert.match(help.stdout, new RegExp(`^spartanatlas ${command}: \\S.*\\n\\nUsage:\\n {2}spartanatlas ${command}\\b.* \\[options\\]\\n\\nOptions:\\n`), command);
    assert.match(help.stdout, new RegExp(`\\n\\nExample:\\n {2}spartanatlas ${command}\\b.*\\n`), command);
    assert.ok(help.stdout.split('\n').every((l) => l.length <= 150), `${command}: no line runs off the screen`);
    // The example names a file that is in the repository, when it names an inventory.
    const sample = /examples\/\S+\.json/.exec(help.stdout.split('Example:')[1]);
    if (sample) assert.ok(existsSync(join(ROOT, sample[0])), `${command}: ${sample[0]} exists`);
    assert.ok(general.includes(`\n  spartanatlas ${command}`), `${command} is in the general help`);
  }
  assert.match(general, /Help for one command, with each of its options: spartanatlas help <command>/);
  // An option given with --help is not judged: help is what was asked for.
  assert.equal(cli(['trace', '--help', '--format', 'x']).status, 0);
});

test('help: the examples run', () => withTemp((dir) => {
  for (const command of ['search', 'trace', 'findings', 'access', 'coverage', 'diff', 'graph']) {
    const example = commandHelp(command).split('Example:\n')[1].split('\n')[0].trim().split(' ').slice(1).map((a) => (a.startsWith('out/') ? join(dir, a) : a));
    const r = cli(example);
    assert.equal(r.status, 0, `${example.join(' ')}\n${r.stderr}`);
  }
}));

test('help: a command lists exactly the options it accepts, and parseArgs is made from the same table', () => {
  // Every option of the table is one parseArgs knows, and the other way round.
  assert.deepEqual(Object.keys(parseOptions()).sort(), Object.keys(OPTIONS).sort());
  for (const [name, o] of Object.entries(OPTIONS)) {
    assert.ok(['string', 'boolean'].includes(o.type), name);
    assert.ok(typeof o.text === 'string' && o.text.length > 5 && o.text.length <= 125 && !o.text.includes('\n'), `${name}: one line of description`);
    assert.equal(Boolean(o.value), o.type === 'string', `${name}: a value is shown exactly when one is taken`);
    if (name !== 'version') assert.ok(COMMAND_NAMES.some((c) => optionsOf(c).includes(name)), `--${name} belongs to no command`);
  }
  for (const command of COMMAND_NAMES) {
    const listed = listedOptions(commandHelp(command));
    assert.deepEqual(listed, optionsOf(command), `${command}: help and table`);
    assert.equal(new Set(listed).size, listed.length, `${command}: no option twice`);
    for (const name of COMMANDS[command].options) assert.ok(OPTIONS[name], `${command}: --${name} is not in the option table`);
    // Accepted exactly when listed (the narrowing options of a command that explains itself why it cannot be narrowed are its own to refuse).
    const own = COMMANDS[command].ownSelectionMessage ? ['account', 'group', 'resource', 'tag', 'subscription', 'resource-group'] : [];
    for (const name of Object.keys(OPTIONS)) {
      if (name === 'version' || own.includes(name)) continue;
      const refusedHere = optionsNotAccepted(command, { [name]: OPTIONS[name].type === 'boolean' ? true : 'x' }).length === 1;
      assert.equal(refusedHere, !listed.includes(name), `${command} --${name}: ${refusedHere ? 'refused but listed' : 'accepted but not listed'}`);
    }
    for (const name of COMMON_OPTIONS) assert.ok(listed.includes(name), `${command}: --${name}`);
  }
  assert.deepEqual(optionsNotAccepted('trace', { depth: '2', json: true, to: undefined }), []);
  assert.deepEqual(optionsNotAccepted('no-such-command', { depth: '2' }), []);
});

test('help: every option the code reads, and every option a usage text names, is in the table', () => {
  const sources = ['bin/spartanatlas.mjs', ...readdirSync(join(ROOT, 'src', 'cli')).filter((f) => f.endsWith('.mjs')).map((f) => `src/cli/${f}`), 'src/report/branding.mjs', 'src/util/local-config.mjs'];
  const read = new Map();
  for (const file of sources) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const m of text.matchAll(/\bvalues(?:\.([a-z][a-zA-Z]*)\b(?!\()|\[['"]([a-z][a-z-]*)['"]\])/g)) read.set(m[1] ?? m[2], file);
  }
  for (const method of ['length', 'map', 'filter', 'join', 'some', 'every', 'includes', 'forEach']) read.delete(method);
  assert.ok(read.size > 50, 'the scan found the options');
  for (const [name, file] of read) assert.ok(OPTIONS[name], `${file} reads --${name}, which is not in the option table`);
  // The general help, and the longer usage of snapshot and of the automation commands, name no option that does not exist.
  const texts = [cli(['--help']).stdout, cli(['snapshot', 'help']).stdout, cli(['config']).stderr];
  for (const text of texts) {
    const named = [...text.matchAll(/(?<![\w-])--([a-z][a-z-]*[a-z])/g)].map((m) => m[1]);
    assert.ok(named.length > 5);
    for (const name of named) assert.ok(OPTIONS[name], `a usage text names --${name}, which is not an option`);
  }
});

test('help: an unknown command is one line that lists the commands, exit 1, for "help <x>", "<x>" and "<x> --help"', () => {
  for (const args of [['help', 'bogus'], ['bogus'], ['bogus', '--help'], ['bogus', VM_SUBNET, '--json']]) {
    const r = refused(args, 1, /^spartanatlas: unknown command "bogus"\. Commands: render, explore, report, .*, doctor\. Run "spartanatlas help <command>" for one of them\.\n$/);
    assert.equal(r.stdout, '', args.join(' '));
  }
});

// ---------------------------------------------------------------- exit codes of usage errors

test('usage errors: exit 1 on every ordinary command, exit 2 with SA_USAGE on run, config, schedule and serve, and never a stack trace', () => withTemp((dir) => {
  const out = (name) => ['--out', join(dir, name)];
  const ordinary = {
    render: [[VM_SUBNET, '--no-classic', '--no-atlas', ...out('a/index.html')], [VM_SUBNET, '--split', 'bogus', ...out('b/index.html')], [VM_SUBNET, '--jobs', '0', ...out('c/index.html')], [VM_SUBNET, '--jobs', 'many', ...out('c2/index.html')], [VM_SUBNET, '--detail', 'bogus', ...out('d/index.html')], [VM_SUBNET, '--depth', 'x', ...out('e/index.html')], []],
    explore: [[]],
    report: [[VM_SUBNET, '--split', 'bogus', '--html-only', ...out('f.pdf')], [VM_SUBNET, '--type', 'bogus', '--html-only', ...out('g.pdf')], []],
    document: [[VM_SUBNET, '--profile', 'bogus', ...out('h')], [VM_SUBNET, '--format', 'bogus', ...out('i')], [VM_SUBNET, '--detail', 'bogus', ...out('j')], [VM_SUBNET, '--sections', 'bogus', ...out('k')], []],
    export: [[VM_SUBNET, '--format', 'bogus', ...out('l')], []],
    diff: [[VM_SUBNET], []],
    snapshot: [['frobnicate'], ['prune', '--keep', 'x', '--store', join(dir, 's')], ['prune', '--store', join(dir, 's')], ['export', '--store', join(dir, 's')], ['save']],
    search: [[VM_SUBNET, '--severity', 'bogus'], [VM_SUBNET, '--min-cost', 'x'], [VM_SUBNET, '--tag', '=x'], []],
    trace: [[VM_SUBNET, 'vm-web-01', '--depth=-1'], [VM_SUBNET, 'vm-web-01', '--depth', 'x'], [VM_SUBNET, 'vm-web-01', '--group', 'x'], [VM_SUBNET], []],
    findings: [[VM_SUBNET, '--kind', 'bogus'], [VM_SUBNET, '--severity', 'bogus'], [VM_SUBNET, '--rule-set', 'x'], []],
    access: [[VM_SUBNET, '--group', 'x'], []],
    coverage: [[VM_SUBNET, '--group', 'x']],
    graph: [[]],
    validate: [[]],
    doctor: [],
  };
  // The same three mistakes on every command: an option that does not exist, one that belongs to another command, a value that is missing.
  const stray = (command) => (optionsOf(command).includes('weekday') ? ['--to', 'x'] : ['--weekday', 'mon']);
  for (const command of COMMAND_NAMES) {
    const automation = Boolean(COMMANDS[command].automation);
    const code = automation ? 2 : 1;
    const mark = automation ? / \[SA_USAGE\]\n$/ : /[^\]]\n$/;
    const cases = [
      [[VM_SUBNET, '--no-such-option'], /Unknown option '--no-such-option'\./],
      [[VM_SUBNET, ...stray(command)], new RegExp(`^spartanatlas: --(to|weekday) does not apply to ${command}\\. Run "spartanatlas help ${command}" for its options\\.`)],
      [[VM_SUBNET, '--out'], /Option '-o, --out <value>' argument missing\./],
      ...(optionsOf(command).includes('group') ? [[[VM_SUBNET, '--group', 'a', '--resource-group', 'b'], /are the same option/], [[VM_SUBNET, '--account', 'a', '--subscription', 'b'], /are the same option/]] : []),
      ...(automation ? [] : (ordinary[command] ?? assert.fail(`${command} has no cases`)).map((args) => [args, /^spartanatlas: /])),
    ];
    for (const [args, pattern] of cases) {
      const r = refused([command, ...args], code, pattern);
      assert.match(r.stderr, mark, `${command} ${args.join(' ')}: ${automation ? 'SA_USAGE' : 'no code'}`);
      if (!automation) assert.doesNotMatch(r.stderr, /SA_USAGE/, `${command} ${args.join(' ')}`);
    }
  }
  // The automation commands' own usage errors.
  for (const args of [['run'], ['run', VM_SUBNET, '--jobs', '0'], ['run', VM_SUBNET, '--log-format', 'xml'], ['run', VM_SUBNET, '--quiet'], ['config'], ['config', 'frobnicate'], ['schedule'], ['schedule', 'print'], ['serve'], ['serve', VM_SUBNET, '--port', '70000']]) {
    refused([...args, '--no-config'], 2, / \[SA_USAGE\]\n$/);
  }
  assert.deepEqual(readdirSync(dir), [], 'a usage error writes nothing');
}));
