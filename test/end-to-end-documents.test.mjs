// The documentation feature end to end: `run` writes configured documents, your own
// rules appear in every output that lists findings (always as yours, never as reported
// by a provider service), and the configuration file in the current folder is only
// used with a notice. Fictional data, temporary folders, no browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, CONFIG_SCHEMA, KNOWN_DOCUMENT_FORMATS, documentName, resolveSettings, validateConfig } from '../src/automation/config.mjs';
import { ERROR_CODES } from '../src/automation/log.mjs';
import { DOCUMENT_FORMATS } from '../src/cli/document.mjs';
import { graphWithUserRules } from '../src/cli/rules.mjs';
import { validateGraph, FINDING_KINDS } from '../src/graph/graph.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { localConfig, regularFileProblem, LOCAL_CONFIG_MAX_BYTES } from '../src/util/local-config.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const BASELINE = join(ROOT, 'examples', 'azure-governance', 'baseline.json');
const RULES = join(ROOT, 'examples', 'rules', 'example-rules.json');
const NO_BROWSER = join(ROOT, 'test', 'fixtures', 'no-such-browser');

const temp = (t) => { const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-e2e-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const cli = (args, { cwd, env = {} } = {}) => {
  const clean = { ...process.env, SPARTANATLAS_BROWSER: NO_BROWSER, ...env };
  delete clean.SPARTANATLAS_CONFIG; delete clean.SPARTANATLAS_NO_CONFIG;
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024, env: { ...clean, ...env } });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const writeConfig = (dir, config) => writeFileSync(join(dir, CONFIG_FILE), JSON.stringify(config, null, 2));
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const BASE = { schema: CONFIG_SCHEMA, diagrams: false, reports: [], exports: [], pdf: false };
const NOTICE = /^spartanatlas: using \.\/spartanatlas\.config\.json from the current folder.*--no-config ignores it\.$/m;
const ownRuleCount = () => {
  const graph = normalizeAzureInventory(readFileSync(GOV, 'utf8'), { sourcePath: 'inventory.json' });
  const out = graphWithUserRules({ graph, inventory: readJson(GOV) }, { file: RULES, set: null });
  return { graph, out, own: out.rules.findings.length };
};

// ---- 1. run writes documents -------------------------------------------------------------

test('config: "documents" is checked strictly, with the path of every mistake', () => {
  assert.deepEqual(KNOWN_DOCUMENT_FORMATS.slice().sort(), DOCUMENT_FORMATS.slice().sort());
  const ok = validateConfig({ ...BASE, documents: [{ profile: 'executive', formats: ['html', 'docx'] }, { name: 'handover', template: 'templates/handover.json', formats: ['md'], detail: 'summary', sections: ['overview', 'findings'], exclude: ['glossary'], selection: { tags: ['env=prod'] } }], profiles: { weekly: { documents: [] } } });
  assert.deepEqual(ok.problems, []);
  const bad = validateConfig({ ...BASE, documents: [
    { profile: 'executive', formats: ['html'] },
    { profile: 'executive', formats: ['pdfx'], sections: ['nope'], exclude: 'glossary', detail: 'huge', colour: 'red' },
    { formats: [] },
    { profile: 'security', formats: ['md'], template: 'https://example.invalid/t.json', name: '../up', selection: { nope: 1 } },
    'executive',
  ] });
  const at = (path) => bad.problems.filter((p) => p.path === path).map((p) => p.message).join(' ');
  assert.match(at('documents[1].formats[0]'), /Is not a format/);
  assert.match(at('documents[1].sections[0]'), /Is not a section/);
  assert.match(at('documents[1].exclude'), /Must be a list/);
  assert.match(at('documents[1].detail'), /summary, standard, full/);
  assert.match(at('documents[1].colour'), /Unknown setting/);
  assert.match(at('documents[1].name'), /same folder/);
  assert.match(at('documents[2].profile'), /Is required/);
  assert.match(at('documents[2].formats'), /Names no format/);
  assert.match(at('documents[3].template'), /nothing is fetched from a network/);
  assert.match(at('documents[3].name'), /name of a folder/);
  assert.match(at('documents[3].selection.nope'), /Unknown setting/);
  assert.match(at('documents[4]'), /Must be an object/);
  assert.match(validateConfig({ ...BASE, documents: {} }).problems[0].message, /Must be a list of documents/);
  for (const p of bad.problems) assert.equal(p.code, 'SA_CONFIG_INVALID');
});

test('config: documents resolve with paths relative to the configuration file, and a profile replaces the top-level list', () => {
  const config = { ...BASE, rules: { file: 'rules/own.json', set: 'tagging' }, documents: [{ profile: 'security', formats: ['md', 'html'], template: 'templates/sec.json' }], profiles: { board: { documents: [{ name: 'board-pack', profile: 'executive', formats: ['docx'] }] } } };
  assert.deepEqual(validateConfig(config).problems, []);
  const base = resolve('/', 'srv', 'atlas'); // absolute on every system: Windows adds the drive letter
  const top = resolveSettings({ config, baseDir: base });
  assert.deepEqual(top.documents, [{ name: 'security', profile: 'security', sections: null, exclude: [], formats: ['md', 'html'], template: join(base, 'templates', 'sec.json'), detail: null, selection: null }]);
  assert.deepEqual(top.rules, { file: join(base, 'rules', 'own.json'), set: 'tagging' });
  assert.deepEqual(resolveSettings({ config, baseDir: '/x' }, 'board').documents.map((d) => d.name), ['board-pack']);
  assert.deepEqual(resolveSettings({ config: BASE, baseDir: '/x' }).documents, []);
  assert.equal(documentName({ template: 't.json' }, 2), 'document-3');
});

test('the new error codes are listed, with their text, in docs/automation.md', () => {
  const docs = readFileSync(join(ROOT, 'docs', 'automation.md'), 'utf8');
  for (const code of ['SA_DOCUMENT_INVALID', 'SA_DOCUMENT_FAILED', 'SA_RULES_INVALID']) {
    assert.ok(ERROR_CODES[code], code);
    assert.ok(docs.includes(`\`${code}\``), `${code} is in the table`);
  }
});

test('run: writes the configured documents under documents/, lists every file in run.json, and a PDF without a browser is reported, not a failure', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, output: 'runs', documents: [
    { profile: 'executive', formats: ['html', 'md'] },
    { name: 'sec', profile: 'security', formats: ['html', 'pdf', 'docx'], sections: ['overview', 'findings', 'changes'] },
  ] });
  const r = cli(['run', GOV], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = readJson(join(dir, 'runs', 'last-run.json'));
  assert.equal(run.status, 'ok');
  assert.equal(run.configuration, CONFIG_FILE, 'run names the file it used in run.json');
  assert.deepEqual(run.settings.documents, ['executive', 'sec']);
  assert.deepEqual(run.documents.map((d) => [d.name, d.profile, d.status]), [['executive', 'executive', 'ok'], ['sec', 'security', 'ok']]);
  assert.deepEqual(run.documents[0].files.map((f) => [f.format, f.status]), [['html', 'written'], ['md', 'written']]);
  assert.deepEqual(run.documents[1].files.map((f) => [f.format, f.status, f.errorCode ?? null]), [['html', 'written', null], ['pdf', 'not-printed', 'SA_PDF_UNAVAILABLE'], ['docx', 'written', null]]);
  for (const d of run.documents) for (const f of d.files.filter((x) => x.status === 'written')) {
    assert.ok(f.path.startsWith(`documents/${d.name}/`), f.path);
    assert.ok(existsSync(join(run.output, f.path)), f.path);
  }
  const step = run.steps.find((s) => s.id === 'document:sec');
  assert.equal(step.status, 'ok');
  assert.equal(step.comparedWith, null);
  assert.deepEqual(run.warnings.map((w) => [w.step, w.code]), [['document:sec', 'SA_PDF_UNAVAILABLE']]);
  // Nothing to compare with: the section is left out, never shown as "no changes".
  const html = readFileSync(join(run.output, run.documents[1].files[0].path), 'utf8');
  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(!/id="changes"/.test(html));
});

test('run: --compare, or the previous snapshot of the store, feeds the changes section', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, output: 'runs', snapshots: { store: 'snaps' }, documents: [{ name: 'chg', profile: 'security', formats: ['md'], sections: ['overview', 'changes'] }] });
  const withOption = cli(['run', GOV, '--compare', BASELINE], { cwd: dir });
  assert.equal(withOption.status, 0, withOption.stderr + withOption.stdout);
  let run = readJson(join(dir, 'runs', 'last-run.json'));
  assert.equal(run.steps.find((s) => s.id === 'document:chg').comparedWith, 'baseline.json');
  const md = readFileSync(join(run.output, run.documents[0].files[0].path), 'utf8');
  assert.match(md, /^## .*[Cc]hange/m);
  assert.ok(md.includes('baseline.json'));

  // Without the option: the first run has nothing earlier, the second compares with the first snapshot.
  const dir2 = temp(t);
  writeConfig(dir2, { ...BASE, output: 'runs', snapshots: { store: 'snaps' }, documents: [{ name: 'chg', profile: 'security', formats: ['md'], sections: ['overview', 'changes'] }] });
  assert.equal(cli(['run', BASELINE], { cwd: dir2 }).status, 0);
  assert.equal(readJson(join(dir2, 'runs', 'last-run.json')).steps.find((s) => s.id === 'document:chg').comparedWith, null);
  const second = cli(['run', GOV], { cwd: dir2 });
  assert.equal(second.status, 0, second.stderr + second.stdout);
  run = readJson(join(dir2, 'runs', 'last-run.json'));
  assert.ok(run.snapshot.previous);
  assert.ok(run.steps.find((s) => s.id === 'document:chg').comparedWith);
  assert.match(readFileSync(join(run.output, run.documents[0].files[0].path), 'utf8'), /^## .*[Cc]hange/m);
  assert.equal(cli(['run', GOV, '--compare', join(dir, 'missing.json')], { cwd: dir }).status, 3);
});

test('run: a document that cannot be written fails its own step with a code, and everything else is still written', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'broken.json'), '{ "schema": "nope" }');
  writeConfig(dir, { ...BASE, output: 'runs', exports: ['csv'], documents: [
    { name: 'broken', template: 'broken.json', formats: ['html'] },
    { name: 'nothing', profile: 'executive', formats: ['md'], selection: { tags: ['env=no-such-value-anywhere'] } },
    { profile: 'executive', formats: ['md'] },
  ] });
  const r = cli(['run', GOV], { cwd: dir });
  assert.equal(r.status, 4, r.stderr + r.stdout);
  const run = readJson(join(dir, 'runs', 'last-run.json'));
  assert.equal(run.status, 'partial');
  assert.deepEqual(run.documents.map((d) => [d.name, d.status, d.errorCode ?? null]), [['broken', 'failed', 'SA_DOCUMENT_INVALID'], ['nothing', 'failed', 'SA_DOCUMENT_FAILED'], ['executive', 'ok', null]]);
  assert.deepEqual(run.documents[0].files, [{ format: 'html', path: null, status: 'failed', errorCode: 'SA_DOCUMENT_INVALID' }]);
  const broken = run.steps.find((s) => s.id === 'document:broken');
  assert.match(broken.message, /template/i);
  assert.equal(run.steps.find((s) => s.id === 'export').status, 'ok');
  assert.ok(existsSync(join(run.output, run.documents[2].files[0].path)));
});

// ---- 2. Your own rules, everywhere ---------------------------------------------------------

test('graph: a user-rule finding is valid, and one function adds them without touching the inventory', () => {
  assert.ok(FINDING_KINDS.includes('user-rule'));
  const before = readFileSync(GOV, 'utf8');
  const { graph, out, own } = ownRuleCount();
  assert.ok(own > 0);
  assert.deepEqual(validateGraph(out.graph), []);
  assert.equal(out.graph.findings.length, graph.findings.length + own);
  assert.equal(graph.findings.filter((f) => f.source === 'user-rule').length, 0, 'the graph that was read is not changed');
  for (const f of out.rules.findings) assert.deepEqual([f.source, f.kind, f.certainty], ['user-rule', 'user-rule', 'potential']);
  assert.equal(out.graph.findings.filter((f) => f.certainty === 'reported').length, graph.findings.filter((f) => f.certainty === 'reported').length);
  assert.equal(readFileSync(GOV, 'utf8'), before);
  const schema = readJson(join(ROOT, 'schemas', 'spartanatlas-graph.schema.json'));
  assert.ok(schema.properties.findings.items.properties.kind.enum.includes('user-rule'));
  assert.deepEqual(schema.properties.findings.items.properties.kind.enum.slice().sort(), FINDING_KINDS.slice().sort());
  assert.match(readFileSync(join(ROOT, 'docs', 'graph-format.md'), 'utf8'), /`user-rule`/);
});

test('rules: report --type summary, governance and audit show them as your own, potential, and apart from what was reported', (t) => {
  const dir = temp(t);
  const { graph, own } = ownRuleCount();
  const reported = graph.findings.filter((f) => f.certainty === 'reported').length;
  const potential = graph.findings.filter((f) => f.certainty === 'potential').length;
  const page = (type, rules = true) => {
    const r = cli(['report', GOV, `--type=${type}`, '--html-only', `--out=${join(dir, `${type}${rules ? '' : '-plain'}.pdf`)}`, ...(rules ? ['--rules', RULES] : [])], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    if (rules) assert.match(r.stderr, /Your own rules .*potential findings; they are not a compliance certification/);
    return readFileSync(join(dir, `${type}${rules ? '' : '-plain'}.html`), 'utf8');
  };
  const summary = page('summary');
  assert.ok(summary.includes(`${reported} reported by`), 'the reported total is unchanged');
  assert.ok(summary.includes(`and ${potential} potential, read from configuration, and ${own} potential from your own rules, which no provider service reported.`));
  assert.ok(summary.includes('Your own rules'));
  const governance = page('governance');
  assert.match(governance, /id="own-rules-h"/);
  assert.ok(governance.includes('no provider service reported it, and it is not counted with what they reported'));
  assert.equal(governance.split('Potential: your own rule').length - 1, own);
  const audit = page('audit');
  assert.equal(audit.split('Potential: your own rule').length - 1, own);
  for (const html of [summary, governance, audit]) {
    assert.ok(!/Reported by (Your own|user-rule)/.test(html), 'never "reported by"');
    assert.ok(!html.includes('white-space: nowrap') && html.includes('Content-Security-Policy'));
  }
  // The section the provider services own lists exactly what it listed without the rules.
  const reportedSection = (html) => html.slice(html.indexOf(`aria-labelledby="reported-h"`), html.indexOf(`aria-labelledby="exposure-h"`));
  const plain = page('governance', false);
  assert.equal(reportedSection(governance), reportedSection(plain));
  assert.ok(!reportedSection(governance).includes('your own rule'));
  assert.ok(!plain.includes('own-rules') && !plain.includes('Your own rule'));
});

test('rules: export writes them to the Findings table of xlsx, csv and json, labelled, and counts them apart', (t) => {
  const dir = temp(t);
  const { graph, own } = ownRuleCount();
  const r = cli(['export', GOV, '--format=csv,json', '--rules', RULES, `--out=${join(dir, 'x')}`], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const csvDir = join(dir, 'x', 'csv');
  const findings = readFileSync(join(csvDir, readdirSync(csvDir).find((f) => /findings/i.test(f))), 'utf8');
  assert.equal(findings.split('Potential (your own rule)').length - 1, own);
  assert.ok(!/Reported by Your own rule/.test(findings));
  const summary = readFileSync(join(csvDir, readdirSync(csvDir).find((f) => /summary/i.test(f))), 'utf8');
  assert.match(summary, new RegExp(`Findings: from your own rules \\(potential\\),${own}\\b`));
  const json = readJson(join(dir, 'x', 'inventory.json'));
  const rows = json.tables.find((x) => x.name === 'Findings').rows;
  assert.equal(rows.filter((x) => x.source === 'Your own rule').length, own);
  assert.equal(rows.filter((x) => x.source === 'Your own rule' && x.certainty !== 'Potential (your own rule)').length, 0);
  assert.equal(rows.filter((x) => /^Reported by/.test(x.certainty)).length, graph.findings.filter((f) => f.certainty === 'reported').length);
  // Without the option nothing of this is written.
  assert.equal(cli(['export', GOV, '--format=csv', `--out=${join(dir, 'y')}`], { cwd: dir }).status, 0);
  const plainDir = join(dir, 'y', 'csv');
  for (const f of readdirSync(plainDir)) assert.ok(!/your own rule/i.test(readFileSync(join(plainDir, f), 'utf8')), f);
});

test('rules: run applies the configured rule file to reports, exports and documents, and counts it apart in run.json', (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, 'conf'));
  writeFileSync(join(dir, 'conf', 'own.json'), readFileSync(RULES));
  writeFileSync(join(dir, 'conf', 'atlas.json'), JSON.stringify({ ...BASE, output: 'runs', reports: ['governance'], exports: ['csv'], rules: { file: 'own.json' }, documents: [{ profile: 'security', formats: ['md'] }] }));
  const { graph, own } = ownRuleCount();
  // The rule file is named relative to the configuration file, not to the folder the command runs in.
  const r = cli(['run', GOV, '--config', join('conf', 'atlas.json')], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!NOTICE.test(r.stderr), 'a file named with --config needs no notice');
  const run = readJson(join(dir, 'conf', 'runs', 'last-run.json'));
  assert.deepEqual(run.rules, { file: 'own.json', set: null, rules: 7, potentialFindings: own });
  assert.equal(run.inventory.findings, graph.findings.length, 'the count of the inventory does not include your own rules');
  assert.equal(readFileSync(join(run.output, 'reports', 'governance.html'), 'utf8').split('Potential: your own rule').length - 1, own);
  const csvDir = join(run.output, 'exports', 'csv');
  assert.equal(readFileSync(join(csvDir, readdirSync(csvDir).find((f) => /findings/i.test(f))), 'utf8').split('Potential (your own rule)').length - 1, own);
  assert.match(readFileSync(join(run.output, run.documents[0].files[0].path), 'utf8'), /your own rule/i);

  writeFileSync(join(dir, 'conf', 'own.json'), '{ "schema": "nope" }');
  const bad = cli(['run', GOV, '--config', join('conf', 'atlas.json'), '--out', join(dir, 'never')], { cwd: dir });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /\[SA_RULES_INVALID\]/);
  assert.ok(!existsSync(join(dir, 'never')), 'a bad rule file stops the run before anything is written');
});

// ---- 3. The configuration file in the current folder --------------------------------------

test('config: used implicitly it is named on stderr once; --config needs no notice; --no-config ignores it', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'own.json'), readFileSync(RULES));
  writeConfig(dir, { schema: CONFIG_SCHEMA, branding: { organisation: 'Contoso Outfitters' }, rules: { file: 'own.json' } });
  const args = ['report', GOV, '--type=summary', '--html-only'];
  const implicit = cli([...args, `--out=${join(dir, 'a.pdf')}`], { cwd: dir });
  assert.equal(implicit.status, 0, implicit.stderr);
  assert.equal(implicit.stderr.split('\n').filter((l) => NOTICE.test(l)).length, 1);
  assert.match(implicit.stderr, /\(branding and rules\)/);
  const a = readFileSync(join(dir, 'a.html'), 'utf8');
  assert.ok(a.includes('Contoso Outfitters') && a.includes('from your own rules'));

  const explicit = cli([...args, `--out=${join(dir, 'b.pdf')}`, '--config', CONFIG_FILE], { cwd: dir });
  assert.equal(explicit.status, 0);
  assert.ok(!NOTICE.test(explicit.stderr));
  assert.ok(readFileSync(join(dir, 'b.html'), 'utf8').includes('Contoso Outfitters'));

  const off = cli([...args, `--out=${join(dir, 'c.pdf')}`, '--no-config'], { cwd: dir });
  assert.equal(off.status, 0);
  assert.ok(!NOTICE.test(off.stderr));
  const c = readFileSync(join(dir, 'c.html'), 'utf8');
  assert.ok(!c.includes('Contoso Outfitters') && !c.includes('your own rules'));

  assert.equal(cli([...args, '--no-config', '--config', CONFIG_FILE], { cwd: dir }).status, 1);
  // run reads the file as its own configuration (run.json names it); --no-config runs on the defaults.
  const run = cli(['run', GOV, '--no-config', '--no-diagrams', '--html-only', '--out', join(dir, 'r')], { cwd: dir });
  assert.ok(!NOTICE.test(run.stderr));
  const summary = readJson(join(dir, 'r', 'run.json'));
  assert.equal(summary.configuration, null);
  assert.equal(summary.rules, null);
  assert.ok(!readFileSync(join(dir, 'r', 'reports', 'summary.html'), 'utf8').includes('Contoso Outfitters'));
  // A folder without the file says nothing.
  const empty = temp(t);
  assert.ok(!NOTICE.test(cli([...args, `--out=${join(empty, 'a.pdf')}`], { cwd: empty }).stderr));
});

test('config: paths in the file are relative to it and must be regular files of a sane size', (t) => {
  const dir = temp(t);
  const conf = join(dir, 'conf');
  mkdirSync(conf);
  mkdirSync(join(conf, 'a-folder'));
  writeFileSync(join(conf, 'own.json'), readFileSync(RULES));
  assert.equal(regularFileProblem(join(conf, 'own.json')), null);
  assert.equal(regularFileProblem(join(conf, 'a-folder')), 'not-a-file');
  assert.equal(regularFileProblem(join(conf, 'missing.json')), 'missing');
  assert.equal(regularFileProblem(join(conf, 'own.json'), 10), 'too-large');
  let links = true;
  try { symlinkSync(join(conf, 'loop-b'), join(conf, 'loop-a')); symlinkSync(join(conf, 'loop-a'), join(conf, 'loop-b')); } catch { links = false; }
  if (links) assert.equal(regularFileProblem(join(conf, 'loop-a')), 'link-loop');
  if (process.platform !== 'win32') assert.equal(regularFileProblem('/dev/null'), 'not-a-file');

  const write = (config) => writeFileSync(join(conf, 'atlas.json'), JSON.stringify({ schema: CONFIG_SCHEMA, ...config }));
  const report = (extra = []) => cli(['report', GOV, '--type=summary', '--html-only', `--out=${join(dir, 'out.pdf')}`, '--config', join('conf', 'atlas.json'), ...extra], { cwd: dir });
  write({ rules: { file: 'own.json' } });
  let r = report();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(join(dir, 'out.html'), 'utf8').includes('from your own rules'));
  for (const file of ['a-folder', 'missing.json', ...(links ? ['loop-a'] : []), ...(process.platform !== 'win32' ? ['/dev/zero'] : [])]) {
    write({ rules: { file } });
    r = report();
    assert.equal(r.status, 2, `${file}: ${r.stderr}`);
    assert.match(r.stderr, /not a file|not found/);
  }
  // A logo from the file: a folder or a device is refused with a warning, and the report is still written.
  for (const logo of ['a-folder', ...(process.platform !== 'win32' ? ['/dev/zero'] : [])]) {
    write({ branding: { organisation: 'Contoso Outfitters', logo } });
    r = report();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /logo/i);
    assert.ok(readFileSync(join(dir, 'out.html'), 'utf8').includes('Contoso Outfitters'));
  }
  // The configuration file itself: a folder, or something far too large, is not read.
  assert.match(localConfig({ config: 'conf/a-folder' }, { cwd: dir, env: {} }).warning, /is not a regular file/);
  writeFileSync(join(conf, 'huge.json'), `{"schema":"${CONFIG_SCHEMA}","x":"${'a'.repeat(LOCAL_CONFIG_MAX_BYTES)}"}`);
  assert.match(localConfig({ config: 'conf/huge.json' }, { cwd: dir, env: {} }).warning, /is too large/);
  assert.equal(localConfig({ 'no-config': true, config: 'conf/atlas.json' }, { cwd: dir, env: {} }), null);
  assert.equal(localConfig({}, { cwd: dir, env: { SPARTANATLAS_NO_CONFIG: '1' } }), null);

  // A template named in "documents" is relative to the file too.
  writeFileSync(join(conf, 'board.json'), readFileSync(join(ROOT, 'examples', 'templates', 'board-summary.json')));
  write({ ...BASE, output: 'runs', documents: [{ name: 'board', template: 'board.json', formats: ['md'] }, { name: 'folder', template: 'a-folder', formats: ['md'] }] });
  r = cli(['run', GOV, '--config', join('conf', 'atlas.json')], { cwd: dir });
  assert.equal(r.status, 4, r.stderr + r.stdout);
  const run = readJson(join(conf, 'runs', 'last-run.json'));
  assert.deepEqual(run.documents.map((d) => [d.name, d.status, d.errorCode ?? null]), [['board', 'ok', null], ['folder', 'failed', 'SA_DOCUMENT_INVALID']]);
});

// ---- The files a configuration names (found by the documentation pass) ----------------------

test('config: a logo that cannot be used is a warning in "config validate" and in run.json, the log and the console; the run is still written', (t) => {
  const dir = temp(t);
  writeConfig(dir, { ...BASE, output: 'runs', reports: ['summary'], branding: { organisation: 'Contoso Outfitters', logo: 'nope.png' } });
  const validate = cli(['config', 'validate'], { cwd: dir });
  assert.equal(validate.status, 0, validate.stderr);
  assert.match(validate.stdout, /warning: branding\.logo: The logo "nope\.png" cannot be used: .*written without it\. \[SA_BRANDING_UNUSABLE\]/);
  const r = cli(['run', GOV, '--log-file', join(dir, 'log.txt')], { cwd: dir });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = readJson(join(dir, 'runs', 'last-run.json'));
  assert.deepEqual(run.warnings.map((w) => [w.step, w.code]), [['config', 'SA_BRANDING_UNUSABLE']]);
  assert.match(run.warnings[0].message, /The logo "nope\.png" cannot be used/);
  assert.match(r.stderr, /spartanatlas: config: The logo "nope\.png" cannot be used/);
  assert.match(readFileSync(join(dir, 'log.txt'), 'utf8'), /WARN.*\[config\].*code=SA_BRANDING_UNUSABLE/);
  assert.ok(ERROR_CODES.SA_BRANDING_UNUSABLE);
  assert.ok(readFileSync(join(ROOT, 'docs', 'automation.md'), 'utf8').includes('`SA_BRANDING_UNUSABLE`'));
  assert.ok(readFileSync(join(run.output, 'reports', 'summary.html'), 'utf8').includes('Contoso Outfitters'), 'the name is still used');
  // Not an image, and a folder: the same warning. A logo that can be used: none.
  writeFileSync(join(dir, 'text.png'), 'not an image');
  writeConfig(dir, { ...BASE, branding: { logo: 'text.png' } });
  assert.match(cli(['config', 'validate'], { cwd: dir }).stdout, /SA_BRANDING_UNUSABLE/);
  writeFileSync(join(dir, 'ok.png'), readFileSync(join(ROOT, 'assets', 'brand', 'spartanatlas-helm.png')));
  writeConfig(dir, { ...BASE, output: 'runs', reports: ['summary'], branding: { logo: 'ok.png' } });
  assert.ok(!/warning|SA_BRANDING/.test(cli(['config', 'validate'], { cwd: dir }).stdout));
  assert.equal(cli(['run', GOV], { cwd: dir }).status, 0);
  assert.deepEqual(readJson(join(dir, 'runs', 'last-run.json')).warnings, []);
});

test('config validate: a rule file or a template that cannot be used is an error with its path', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'broken.json'), '{ "schema": "nope" }');
  writeConfig(dir, { ...BASE, rules: { file: 'missing-rules.json' }, documents: [{ name: 'a', template: 'broken.json', formats: ['md'] }], profiles: { weekly: { documents: [{ name: 'b', template: 'gone.json', formats: ['md'] }] } } });
  const r = cli(['config', 'validate'], { cwd: dir });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /rules\.file: .*missing-rules\.json.*\[SA_RULES_INVALID\]/);
  assert.match(r.stderr, /documents\[0\]\.template: .*\[SA_DOCUMENT_INVALID\]/);
  assert.match(r.stderr, /profiles\.weekly\.documents\[0\]\.template: .*gone\.json.*\[SA_DOCUMENT_INVALID\]/);
  assert.match(r.stderr, /\[SA_CONFIG_INVALID\]/);
  // The shipped examples pass.
  writeFileSync(join(dir, 'rules.json'), readFileSync(RULES));
  writeFileSync(join(dir, 'board.json'), readFileSync(join(ROOT, 'examples', 'templates', 'board-summary.json')));
  writeConfig(dir, { ...BASE, rules: { file: 'rules.json' }, documents: [{ name: 'a', template: 'board.json', formats: ['md'] }] });
  const ok = cli(['config', 'validate'], { cwd: dir });
  assert.equal(ok.status, 0, ok.stderr);
});

test('config init: the starting file names no file that may be missing, wherever it is written', (t) => {
  const dir = temp(t);
  const init = cli(['config', 'init', '--config', join('elsewhere', 'atlas.json')], { cwd: dir });
  assert.equal(init.status, 0, init.stderr);
  assert.equal(readJson(join(dir, 'elsewhere', 'atlas.json')).branding.logo, undefined);
  const validate = cli(['config', 'validate', '--config', join('elsewhere', 'atlas.json')], { cwd: dir });
  assert.equal(validate.status, 0, validate.stderr);
  assert.ok(!/warning/.test(validate.stdout), validate.stdout);
});
