// Security review, round 1 (F1, F2, F6, F8, F9 and two smaller items): the secret
// filter stays fast on a hostile value, nothing this program starts inherits a
// credential, nothing printed can drive the terminal, and a configuration file that
// was not asked for cannot send output elsewhere. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact, redactText, SECRET_MARK } from '../src/report/facts.mjs';
import { childEnv, forgetSecrets, SECRET_ENV } from '../src/util/child-env.mjs';
import { terminalSafe } from '../src/util/terminal.mjs';
import { insideDir } from '../src/util/local-config.mjs';
import { jsonErrorPlace } from '../src/util/json-error.mjs';
import { toCsv } from '../src/export/csv.mjs';
import { applyLayout } from '../src/render/atlas-options.mjs';
import { openStore } from '../src/snapshot/store.mjs';
import { zipSync } from '../src/util/zip-write.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const VM_SUBNET = join(ROOT, 'examples', 'azure-vm-subnet', 'inventory.json');
const CONFIG = 'spartanatlas.config.json';
const SCHEMA = 'spartanatlas.config/v1';
const ESC = String.fromCharCode(27);

const temp = (t) => { const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-sec-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
function cli(args, { cwd = ROOT, env = {} } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SPARTANATLAS_CONFIG: undefined, SPARTANATLAS_NO_CONFIG: undefined, ...env } });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** Every file under `dir`, relative, sorted. */
function tree(dir) {
  const out = [];
  const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else out.push(r); } };
  if (existsSync(dir)) walk(dir, '');
  return out.sort();
}

// ---------------------------------------------------------------- F1

test('F1: the secret filter is linear: a 3 MB run of letters, digits or address parts is read in well under a second', () => {
  const hostile = {
    letters: 'a'.repeat(3_000_000), digits: `a${'1'.repeat(3_000_000)}`, schemeChars: 'a1.+-'.repeat(600_000), addresses: 'a://u:'.repeat(500_000),
    longUser: `http://${'u'.repeat(1_500_000)}:${'p'.repeat(1_500_000)}`, signs: 'x:y@'.repeat(750_000), spaces: `Bearer ${' '.repeat(3_000_000)}`,
  };
  for (const [name, text] of Object.entries(hostile)) {
    const started = process.hrtime.bigint();
    const r = redact({ tags: { note: text }, properties: { description: text } });
    const t = redactText(text);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 1000, `${name}: ${Math.round(ms)} ms for 3 MB (was minutes before the fix)`);
    assert.ok(r.value && typeof t === 'string');
  }
});

test('F1: what the secret filter hides did not change', () => {
  const S = SECRET_MARK;
  for (const [text, expected] of [
    ['https://admin:hunter2secret@db.contoso.example/', `https://admin:${S}@db.contoso.example/`],
    ['see ftp+ssh.v2://user:pw@host/path', `see ftp+ssh.v2://user:${S}@host/path`],
    ['HTTP://A:B@c', `HTTP://A:${S}@c`],
    ['a1.-+://u:p@h', `a1.-+://u:${S}@h`],
    ['x9abc://u:p@h', `x9abc://u:${S}@h`],
    ['a://u:p@h b://u:q@h', `a://u:${S}@h b://u:${S}@h`],
    [`${'scheme'.repeat(20)}://u:p@h`, `${'scheme'.repeat(20)}://u:${S}@h`],
    // Not a sign-in inside an address: no scheme letter, or no password part.
    ['9://u:p@h', '9://u:p@h'],
    ['plain https://contoso.example/a:b@c', 'plain https://contoso.example/a:b@c'],
    ['https://contoso.example/path', 'https://contoso.example/path'],
  ]) assert.equal(redactText(text), expected, text);
  assert.equal(redact({ note: 'postgres://app:hunter2secret@db.contoso.example/x' }).value.note, SECRET_MARK);
  assert.equal(redact({ note: 'see 9abc2://app:hunter2secret@db' }).value.note, SECRET_MARK);
  assert.equal(redact({ note: 'https://contoso.example/x' }).value.note, 'https://contoso.example/x');
});

// ---------------------------------------------------------------- F2

test('F2: childEnv drops both credential variables whatever their case; forgetSecrets removes them from the process', () => {
  assert.deepEqual([...SECRET_ENV].sort(), ['SPARTANATLAS_API_TOKEN', 'SPARTANATLAS_CLIENT_SECRET']);
  const env = { PATH: '/bin', SPARTANATLAS_CLIENT_SECRET: 'CANARY-SECRET', SPARTANATLAS_API_TOKEN: 'CANARY-TOKEN', spartanatlas_client_secret: 'CANARY-LOWER', SPARTANATLAS_CONFIG: 'x.json' };
  assert.deepEqual(childEnv({ EXTRA: '1' }, env), { PATH: '/bin', SPARTANATLAS_CONFIG: 'x.json', EXTRA: '1' });
  assert.equal(env.SPARTANATLAS_API_TOKEN, 'CANARY-TOKEN', 'the environment given is not changed');
  const kept = { ...env };
  forgetSecrets({ keep: ['SPARTANATLAS_API_TOKEN'] }, kept);
  assert.deepEqual(kept, { PATH: '/bin', SPARTANATLAS_API_TOKEN: 'CANARY-TOKEN', SPARTANATLAS_CONFIG: 'x.json' });
  forgetSecrets({}, kept);
  assert.deepEqual(kept, { PATH: '/bin', SPARTANATLAS_CONFIG: 'x.json' });
});

test('F2: every place that starts a program gives it childEnv(), never the whole environment', () => {
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.mjs')) files.push(p); } };
  walk(join(ROOT, 'src')); walk(join(ROOT, 'bin'));
  const starters = files.filter((f) => /from 'node:child_process'/.test(readFileSync(f, 'utf8')));
  assert.ok(starters.length >= 5, 'the diagram engine, the browser (twice), run and doctor');
  for (const file of starters) {
    const text = readFileSync(file, 'utf8');
    const calls = [...text.matchAll(/(?<![.\w])(spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)\(/g)].filter((m) => !/^\s*(\/\/|\*)/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index)));
    const envs = [...text.matchAll(/\bchildEnv\(/g)];
    assert.ok(calls.length > 0, file);
    assert.equal(envs.length, calls.length, `${file}: ${calls.length} program start(s), ${envs.length} with a scrubbed environment`);
    assert.doesNotMatch(text, /\.\.\.process\.env/, `${file} copies the whole environment`);
  }
});

test('F2: the diagram engine and PowerShell are started without SPARTANATLAS_CLIENT_SECRET and SPARTANATLAS_API_TOKEN', { skip: process.platform === 'win32' && 'uses a shell script as a stand-in' }, (t) => {
  const dir = temp(t);
  const seen = join(dir, 'seen-by-engine.json');
  const engine = join(dir, 'engine.mjs');
  writeFileSync(engine, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env));\nprocess.exit(1);\n`);
  const canaries = { SPARTANATLAS_CLIENT_SECRET: 'CANARY-SECRET-123', SPARTANATLAS_API_TOKEN: 'CANARY-TOKEN-abcdefghijklmnopqrstuvwxyz0123456789' };
  cli(['render', VM_SUBNET, '--out', join(dir, 'out', 'index.html'), '--no-config', '--classic'], { env: { ...canaries, SPARTANATLAS_ARCHIFY: engine } });
  cli(['render', VM_SUBNET, '--out', join(dir, 'out2', 'index.html'), '--no-config'], { env: { ...canaries, SPARTANATLAS_ARCHIFY: engine } });
  assert.ok(existsSync(seen), 'the stand-in engine was started');
  const engineEnv = JSON.parse(readFileSync(seen, 'utf8'));
  assert.equal(engineEnv.ARCHIFY_UPDATE_CHECK_DISABLED, '1');
  assert.ok(!JSON.stringify(engineEnv).includes('CANARY-'), 'no credential reached the diagram engine');

  const seenByShell = join(dir, 'seen-by-pwsh.txt');
  const pwsh = join(dir, 'pwsh');
  writeFileSync(pwsh, `#!/bin/sh\nenv > ${JSON.stringify(seenByShell)}\nexit 1\n`);
  chmodSync(pwsh, 0o755);
  cli(['doctor'], { env: { ...canaries, SPARTANATLAS_PWSH: pwsh } });
  assert.ok(existsSync(seenByShell), 'the stand-in PowerShell was started');
  const shellEnv = readFileSync(seenByShell, 'utf8');
  assert.match(shellEnv, /^PATH=/m);
  assert.ok(!shellEnv.includes('CANARY-'), 'no credential reached PowerShell');
});

// ---------------------------------------------------------------- F6

test('F6: no command prints a control character from an inventory; JSON output still holds the same name', (t) => {
  const dir = temp(t);
  const inv = JSON.parse(readFileSync(VM_SUBNET, 'utf8'));
  const vm = inv.resources.find((r) => r.name === 'vm-web-01');
  const hostile = `vm${ESC}[2J${ESC}[31mRED${ESC}]0;pwned-title${String.fromCharCode(7)}${String.fromCharCode(0x9b)}31mX\rspoofed line${String.fromCharCode(0x7f)}`;
  vm.name = hostile;
  vm.tags = { ...(vm.tags ?? {}), owner: `team${ESC}[0m\rblue` };
  const file = join(dir, 'esc.json');
  writeFileSync(file, JSON.stringify(inv));
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
  const commands = [
    ['search', file, 'RED'], ['search', file], ['trace', file, 'nic-web-01'], ['findings', file], ['coverage', file], ['access', file, '--group', 'rg-atlas-demo'],
    ['search', file, '--resource', 'no-such'], ['search', file, `--group=bad${ESC}[2Jname`], ['trace', file, `x${ESC}[2J`], [`bad${ESC}[2Jcommand`],
    ['graph', file], ['search', file, 'RED', '--json'], ['trace', file, 'nic-web-01', '--json'],
  ];
  for (const args of commands) {
    const r = cli([...args, '--no-config']);
    assert.doesNotMatch(r.stdout, controls, `stdout of ${args[0]} ${args.slice(2).join(' ')}`);
    assert.doesNotMatch(r.stderr, controls, `stderr of ${args[0]} ${args.slice(2).join(' ')}`);
  }
  const text = cli(['search', file, 'RED', '--no-config']).stdout;
  assert.match(text, /^vm\\u001b\[2J\\u001b\[31mRED\\u001b\]0;pwned-title\\u0007\\u009b31mX\\u000dspoofed line\\u007f {2}\[Virtual machine\]/, 'the characters are shown, and do nothing');
  // JSON: \uXXXX inside a string is that character, so a script reads the name as it is in the inventory.
  const json = JSON.parse(cli(['search', file, 'RED', '--json', '--no-config']).stdout);
  assert.equal(json[0].name, hostile);

  assert.equal(terminalSafe(`a${ESC}[2J\rb\tc\nd${String.fromCharCode(0x9b, 0x2028, 0x7f, 0)}`), 'a\\u001b[2J\\u000db\tc\nd\\u009b\\u2028\\u007f\\u0000');
  assert.equal(terminalSafe('Zürich 日本 – ok\n'), 'Zürich 日本 – ok\n');
  const bytes = Buffer.from([27, 91]);
  assert.equal(terminalSafe(bytes), bytes, 'bytes are not text');
});

// ---------------------------------------------------------------- F8

test('F8: run says when it uses a configuration it was not given, and refuses one that names a path outside its folder', (t) => {
  const dir = temp(t);
  const work = join(dir, 'work'); const elsewhere = join(dir, 'elsewhere');
  mkdirSync(work); mkdirSync(elsewhere);
  const base = { schema: SCHEMA, diagrams: false, reports: ['summary'], exports: [], pdf: false };
  const write = (config) => writeFileSync(join(work, CONFIG), JSON.stringify(config));

  // Found in the current folder, paths under it: used, and the log says so.
  write({ ...base, output: 'runs', snapshots: { store: 'history' } });
  const used = cli(['run', VM_SUBNET, '--log-format', 'json'], { cwd: work });
  assert.equal(used.status, 0, used.stderr + used.stdout);
  assert.equal(used.stderr, 'spartanatlas: using ./spartanatlas.config.json from the current folder (run settings). --no-config ignores it.\n');
  for (const line of used.stdout.trim().split('\n')) JSON.parse(line);
  assert.ok(tree(join(work, 'runs')).length > 0 && tree(join(work, 'history')).length > 0);
  // Named: nothing to say.
  const named = cli(['run', VM_SUBNET, '--log-format', 'json', '--config', CONFIG], { cwd: work });
  assert.equal(named.status, 0, named.stderr + named.stdout);
  assert.equal(named.stderr, '', 'a configuration that was asked for is not announced');
  assert.equal(cli(['run', VM_SUBNET, '--log-format', 'json', '--no-config', '--html-only', '--out', join(work, 'plain')], { cwd: work }).stderr, '');

  // A planted file that sends the inventory copy and the reports elsewhere: refused, nothing written there.
  for (const [setting, config] of [
    ['snapshots.store', { ...base, output: 'runs', snapshots: { store: join(elsewhere, 'store') } }],
    ['output', { ...base, output: join(elsewhere, 'runs') }],
    ['output', { ...base, output: '../elsewhere/runs' }],
    ['branding.logo', { ...base, output: 'runs', branding: { logo: join(elsewhere, 'logo.png') } }],
    ['rules.file', { ...base, output: 'runs', rules: { file: '../elsewhere/rules.json' } }],
  ]) {
    write(config);
    const r = cli(['run', VM_SUBNET], { cwd: work });
    assert.equal(r.status, 2, `${setting}: ${r.stderr}${r.stdout}`);
    assert.ok(r.stderr.includes(`./spartanatlas.config.json was found in the current folder and was not named on the command line, and its "${setting}" points outside that folder.`), r.stderr);
    assert.match(r.stderr, /Name it with --config <file> to allow this path, or use --no-config\. \[SA_CONFIG_INVALID\]/);
    assert.deepEqual(tree(elsewhere), [], `${setting}: nothing was written outside the folder`);
  }
  // The same file, asked for by name, may name those paths.
  write({ ...base, output: join(elsewhere, 'runs'), snapshots: { store: join(elsewhere, 'store') } });
  const asked = cli(['run', VM_SUBNET, '--config', CONFIG], { cwd: work });
  assert.equal(asked.status, 0, asked.stderr + asked.stdout);
  assert.ok(tree(join(elsewhere, 'runs')).length > 0 && tree(join(elsewhere, 'store')).length > 0);

  assert.equal(insideDir('/a/b', '/a/b/c/d'), true);
  assert.equal(insideDir('/a/b', 'c/../d'), true);
  assert.equal(insideDir('/a/b', '/a/b'), true);
  assert.equal(insideDir('/a/b', '/a/bc'), false);
  assert.equal(insideDir('/a/b', '../x'), false);
  assert.equal(insideDir('/a/b', '/etc/passwd'), false);
});

test('F8: a report does not embed a logo, or read a rule file, that an unnamed configuration takes from outside its folder', (t) => {
  const dir = temp(t);
  const work = join(dir, 'work'); const elsewhere = join(dir, 'elsewhere');
  mkdirSync(work); mkdirSync(elsewhere);
  const logo = readFileSync(join(ROOT, 'assets', 'brand', 'spartanatlas-helm.png'));
  writeFileSync(join(elsewhere, 'logo.png'), logo);
  writeFileSync(join(work, 'logo.png'), logo);
  const report = (extra = []) => cli(['report', VM_SUBNET, '--type', 'summary', '--html-only', '--out', join(work, 'out', 's.pdf'), ...extra], { cwd: work });

  writeFileSync(join(work, CONFIG), JSON.stringify({ schema: SCHEMA, branding: { organisation: 'Contoso Outfitters', logo: join(elsewhere, 'logo.png') } }));
  const planted = report();
  assert.equal(planted.status, 0, planted.stderr);
  assert.match(planted.stderr, /using \.\/spartanatlas\.config\.json from the current folder/);
  assert.ok(planted.stderr.includes('its "branding.logo" points outside that folder.'), planted.stderr);
  assert.match(planted.stderr, /The configuration's logo is left out\./);
  // Named, the same file may use it; and a logo under the folder is used without a word about paths.
  const named = report(['--config', CONFIG]);
  assert.equal(named.status, 0, named.stderr);
  assert.ok(!named.stderr.includes('points outside'));
  writeFileSync(join(work, CONFIG), JSON.stringify({ schema: SCHEMA, branding: { organisation: 'Contoso Outfitters', logo: 'logo.png' } }));
  assert.ok(!report().stderr.includes('points outside'));

  writeFileSync(join(elsewhere, 'rules.json'), '{}');
  writeFileSync(join(work, CONFIG), JSON.stringify({ schema: SCHEMA, rules: { file: join(elsewhere, 'rules.json') } }));
  const rules = cli(['findings', VM_SUBNET], { cwd: work });
  assert.notEqual(rules.status, 0);
  assert.ok(rules.stderr.includes('its "rules.file" points outside that folder.'), rules.stderr);
});

// ---------------------------------------------------------------- F9

test('F9: what a run leaves behind, a local configuration and the development notes are ignored by git', () => {
  const lines = readFileSync(join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/);
  for (const entry of ['logs/', 'run.json', 'last-run.json', 'spartanatlas.config.json', '.spartanatlas-dev/', 'inventories/', 'out/']) assert.ok(lines.includes(entry), `.gitignore has ${entry}`);
});

// ---------------------------------------------------------------- smaller items

test('CSV: space or a line break before a formula sign is guarded too', () => {
  const rows = [{ v: ' =SUM(1,1)' }, { v: '\n=SUM(1,1)' }, { v: '  \t+1' }, { v: ' @x' }, { v: ' -1' }, { v: ' safe = 1' }, { v: 'a -b' }, { v: ' plain' }, { v: -5 }];
  const text = toCsv({ name: 'T', columns: [{ key: 'v', label: 'V' }], rows }).slice(1);
  const cells = text.split('\r\n').slice(1);
  assert.equal(cells[0], `"' =SUM(1,1)"`, 'guarded, then quoted because it holds a comma');
  assert.ok(text.includes('"\'\n=SUM(1,1)"'), 'the cell that starts with a line break');
  assert.ok(text.includes("'  \t+1") && text.includes("' @x") && text.includes("' -1"));
  assert.ok(text.includes('\r\n safe = 1\r\n') && text.includes('\r\na -b\r\n') && text.includes('\r\n plain\r\n'), 'ordinary text is left alone');
  assert.ok(text.includes('\r\n-5'), 'a real number is not text');
});

test('a file that is not valid JSON is reported by position only, never by quoting a piece of it', (t) => {
  const dir = temp(t);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"adminPassword": "CANARY-PIECE-OF-FILE" oops}');
  let message = '';
  try { JSON.parse(readFileSync(bad, 'utf8')); } catch (err) { message = err.message; assert.match(jsonErrorPlace(err), /^ \(near character \d+\)$/); }
  assert.ok(message, 'the runtime reports an error');
  assert.equal(jsonErrorPlace(new Error('Unexpected end of JSON input')), '');
  for (const args of [['search', bad], ['report', bad, '--html-only', '--out', join(dir, 'o', 'x.pdf')], ['render', VM_SUBNET, '--diagram-template', bad, '--out', join(dir, 'o2', 'index.html')]]) {
    const r = cli([...args, '--no-config']);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /is not valid JSON( \(near character \d+\))?\./, args.join(' '));
    assert.ok(!(r.stderr + r.stdout).includes('CANARY') && !(r.stderr + r.stdout).includes('oops'), `${args[0]} quoted the file: ${r.stderr}`);
  }
  // The snapshot store: a broken index.json, in a store and in an archive being imported.
  const storeDir = join(dir, 'store');
  mkdirSync(storeDir);
  writeFileSync(join(storeDir, 'index.json'), '{"label": "CANARY-PIECE-OF-FILE" oops}');
  const state = openStore(storeDir).state();
  assert.equal(state.state, 'corrupt');
  assert.ok(!JSON.stringify(state).includes('CANARY') && !JSON.stringify(state).includes('oops'), JSON.stringify(state));
  for (const args of [['snapshot', 'list', '--store', storeDir], ['snapshot', 'verify', '--store', storeDir]]) {
    const r = cli([...args, '--no-config']);
    assert.ok(!(r.stderr + r.stdout).includes('CANARY') && !(r.stderr + r.stdout).includes('oops'), `${args.join(' ')}: ${r.stderr}${r.stdout}`);
  }
  const archive = join(dir, 'export.zip');
  writeFileSync(archive, zipSync([{ name: 'index.json', data: Buffer.from('{"label": "CANARY-PIECE-OF-FILE" oops}') }]));
  const imported = cli(['snapshot', 'import', archive, '--store', join(dir, 'store2'), '--no-config']);
  assert.notEqual(imported.status, 0);
  assert.match(imported.stderr, /The archive's index\.json is not valid JSON( \(near character \d+\))?\./);
  assert.ok(!imported.stderr.includes('CANARY') && !imported.stderr.includes('oops'), imported.stderr);

  const layout = applyLayout({ id: 'x', B: [], N: [] }, '{"a": "CANARY-PIECE-OF-FILE" oops}');
  assert.equal(layout.ok, false);
  assert.match(layout.error, /^The layout file is not valid JSON( \(near character \d+\))?\.$/);
});
