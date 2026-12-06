// render keeps going when the layout engine rejects the architecture diagram of one
// group: that page is skipped and said so, everything else is written. The engine is
// the bundled one; a small wrapper makes it reject a chosen group, with the reason
// codes it gives for a group it really cannot lay out. Everything is fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { indexPage } from '../src/render/index-page.mjs';
import { withPolicy } from '../src/render/archify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const REAL_ENGINE = join(ROOT, 'vendor', 'archify', 'archify', 'bin', 'archify.mjs');
const TWO_GROUPS = join(ROOT, 'test', 'fixtures', 'two-groups-inventory.json');

// What the engine answers for a group it cannot lay out (the shape of its answer for
// rg-lk-data of the landing-zone sample, shortened).
const REJECTION = {
  schemaVersion: 1, ok: false, command: 'validate', stage: 'render', type: 'architecture',
  error: 'Architecture layout validation failed:\n- [clean-flow/edge-through-node] architecture connections[6] crosses a component',
  diagnostics: [
    { code: 'clean-flow/edge-through-node', severity: 'error', message: '[clean-flow/edge-through-node] architecture connections[6] crosses component (unrelated to this relationship)' },
    { code: 'clean-flow/edge-through-node', severity: 'error', message: '[clean-flow/edge-through-node] architecture connections[18] crosses component' },
    { code: 'composition/ambiguous-corridor', severity: 'error', message: '[composition/ambiguous-corridor] showcase architecture connections[18] shares a 24px corridor with connections[30]' },
  ],
};

/** A stand-in engine: rejects the input files whose path matches REJECT_INPUT, and is the real engine for the rest. */
function engineThatRejects(dir) {
  const file = join(dir, 'engine.mjs');
  writeFileSync(file, `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === 'validate' && new RegExp(process.env.REJECT_INPUT).test(args.join(' '))) {
  process.stdout.write(${JSON.stringify(JSON.stringify(REJECTION, null, 2))});
  process.exit(1);
}
const r = spawnSync(process.execPath, [${JSON.stringify(REAL_ENGINE)}, ...args], { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  return file;
}

// The slow tests render whole samples with the real engine (minutes). `npm run test:slow` runs them.
const SLOW = process.env.SPARTANATLAS_SLOW_TESTS === '1' ? {} : { skip: 'set SPARTANATLAS_SLOW_TESTS=1 (npm run test:slow)' };

function render(args, env = {}, cwd = ROOT) {
  const r = spawnSync(process.execPath, [BIN, 'render', ...args], { cwd, encoding: 'utf8', timeout: 840_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  return r;
}

test('render: a group the layout engine rejects is skipped, and the rest is written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-skip-'));
  try {
    const engine = engineThatRejects(dir);
    const out = join(dir, 'out');
    const r = render([TWO_GROUPS, '--out', join(out, 'index.html')], { SPARTANATLAS_ARCHIFY: engine, REJECT_INPUT: 'rg-atlas-shared\\.archify\\.json' });
    assert.equal(r.status, 0, r.stderr);
    // One warning for the group, on the error stream, with the engine's reason codes; no dump of its answer.
    const warnings = r.stderr.split('\n').filter(Boolean);
    assert.deepEqual(warnings, ['warning: the architecture diagram of resource group rg-atlas-shared could not be laid out (clean-flow/edge-through-node, composition/ambiguous-corridor); the rest is written']);
    assert.match(r.stdout, /^Wrote .*index\.html and 1 resource group diagrams in /m);
    assert.match(r.stdout, /^ {2}1 of 2 architecture diagrams could not be laid out and were skipped: rg-atlas-shared\. Their atlas views were written\.$/m);

    const groups = readdirSync(join(out, 'groups'));
    assert.ok(!groups.includes('rg-atlas-shared.html'), 'no half-written page is left behind');
    for (const f of ['rg-atlas-demo.html', 'rg-atlas-demo.details.html', 'rg-atlas-demo.atlas.html', 'rg-atlas-shared.details.html', 'rg-atlas-shared.atlas.html']) assert.ok(groups.includes(f), `wrote groups/${f}`);
    for (const f of ['index.html', 'details.html', 'explore.html', 'atlas-overview.html', 'atlas-dependency.html']) assert.ok(existsSync(join(out, f)), `wrote ${f}`);

    // The index says it in plain words and sends the reader to the atlas view.
    const index = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(index, /<th scope="row"><a href="groups\/rg-atlas-shared\.atlas\.html">rg-atlas-shared<\/a> <span class="tagline">architecture diagram not drawn<\/span><\/th>/);
    assert.match(index, /<strong>The architecture diagram of rg-atlas-shared could not be laid out\.<\/strong> The layout engine could not place its resources and links readably, so that page was not written\. Nothing is missing from the inventory: open the Atlas view of the group, or its resource details\./);
    assert.match(index, /<details><summary>Reason codes from the layout engine<\/summary>[\s\S]*<li>rg-atlas-shared: <code>clean-flow\/edge-through-node<\/code>, <code>composition\/ambiguous-corridor<\/code><\/li>/);
    assert.match(index, /<th scope="row"><a href="groups\/rg-atlas-demo\.html">rg-atlas-demo<\/a><\/th>/, 'the other group is listed as before');
    // Nothing links to the page that was not written.
    for (const f of ['index.html', 'details.html', 'explore.html', 'atlas-overview.html', 'groups/rg-atlas-shared.details.html', 'groups/rg-atlas-shared.atlas.html', 'groups/rg-atlas-demo.atlas.html']) {
      assert.doesNotMatch(readFileSync(join(out, f), 'utf8'), /rg-atlas-shared\.html/, `${f} does not link to the missing page`);
    }
    assert.match(readFileSync(join(out, 'groups', 'rg-atlas-shared.details.html'), 'utf8'), /href="rg-atlas-shared\.atlas\.html"/);
    assert.match(readFileSync(join(out, 'groups', 'rg-atlas-shared.atlas.html'), 'utf8'), /href="rg-atlas-shared\.details\.html"/);

    // With nothing rejected, the same render is what it always was, and the group that
    // succeeded both times has the same page, byte for byte.
    const plain = join(dir, 'plain');
    const p = render([TWO_GROUPS, '--out', join(plain, 'index.html')]);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(p.stderr, '');
    assert.doesNotMatch(p.stdout, /could not be laid out/);
    const plainIndex = readFileSync(join(plain, 'index.html'), 'utf8');
    assert.doesNotMatch(plainIndex, /could not be laid out|not drawn|class="notice" role/);
    assert.ok(existsSync(join(plain, 'groups', 'rg-atlas-shared.html')));
    for (const f of ['rg-atlas-demo.html', 'rg-atlas-demo.details.html', 'rg-atlas-demo.archify.json', 'rg-atlas-demo.graph.json']) {
      assert.ok(readFileSync(join(out, 'groups', f)).equals(readFileSync(join(plain, 'groups', f))), `groups/${f} is byte-identical`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render: exit 1 only when no page at all could be written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-skip-all-'));
  try {
    const env = { SPARTANATLAS_ARCHIFY: engineThatRejects(dir), REJECT_INPUT: '\\.archify\\.json' };
    // Every architecture diagram rejected: the atlas views, the index and the reports are still written.
    const withAtlas = join(dir, 'a');
    const a = render([TWO_GROUPS, '--out', join(withAtlas, 'index.html')], env);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.stderr.split('\n').filter((l) => l.startsWith('warning: ')).length, 2);
    assert.match(a.stdout, /2 of 2 architecture diagrams could not be laid out and were skipped: rg-atlas-demo, rg-atlas-shared\./);
    const index = readFileSync(join(withAtlas, 'index.html'), 'utf8');
    assert.match(index, /<strong>The architecture diagrams of 2 resource groups could not be laid out\.<\/strong>/);
    assert.ok(existsSync(join(withAtlas, 'groups', 'rg-atlas-demo.atlas.html')));
    // And without the atlas views there is no diagram left to open: that is a failure.
    const none = join(dir, 'b');
    const b = render([TWO_GROUPS, '--out', join(none, 'index.html'), '--no-atlas'], env);
    assert.equal(b.status, 1);
    assert.match(b.stderr, /Archify rejected the diagram input/);
    assert.ok(!existsSync(join(none, 'index.html')));
    // A missing engine is not a rejected diagram: it still stops the run.
    const missing = render([TWO_GROUPS, '--out', join(dir, 'c', 'index.html')], { SPARTANATLAS_ARCHIFY: join(dir, 'nothing-here.mjs') });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Archify was not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('index page: a group without its diagram, with and without an atlas view', () => {
  const counts = { resources: 3, links: 2, crossGroupLinks: 0, unresolved: 0, inferred: 0 };
  const base = { title: 'T', subtitle: 'S', totals: { resources: 3, links: 2, groups: 1 }, generator: 'g' };
  const hostile = '<img src=x onerror=alert(1)>';
  const page = indexPage({ ...base, groups: [{ name: `rg ${hostile}`, detailsHref: 'groups/a.details.html', notDrawn: { codes: [hostile, 'a/b'] }, counts }] });
  assert.ok(!page.includes(hostile), 'names and codes are escaped');
  assert.match(page, /<th scope="row">rg &lt;img src=x onerror=alert\(1\)&gt; <span class="tagline">architecture diagram not drawn<\/span><\/th>/);
  assert.match(page, /Nothing is missing from the inventory: the resource details list every resource and link\./);
  assert.match(page, /<code>&lt;img src=x onerror=alert\(1\)&gt;<\/code>, <code>a\/b<\/code>/);
  assert.match(indexPage({ ...base, groups: [{ name: 'a', detailsHref: 'groups/a.details.html', notDrawn: { codes: [] }, counts }] }), /<li>a: no code was given<\/li>/);
});

test('render: the landing-zone sample is written end to end', SLOW, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-lz-'));
  try {
    const started = Date.now();
    const r = render(['examples/azure-landing-zone/inventory.json', '--out', join(dir, 'index.html')]);
    const seconds = Math.round((Date.now() - started) / 1000);
    assert.equal(r.status, 0, r.stderr.slice(0, 2000));
    const index = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(index, /<h2 id="diagrams-h">Diagrams<\/h2>/);
    for (const f of ['atlas-overview.html', 'atlas-network.html', 'atlas-security.html', 'details.html', 'explore.html']) assert.ok(existsSync(join(dir, f)), `wrote ${f}`);
    // Every group has either its architecture diagram or the note that it could not be laid out, never neither.
    const skipped = r.stderr.split('\n').filter((l) => l.startsWith('warning: the architecture diagram of'));
    const groups = readdirSync(join(dir, 'groups'));
    const drawn = groups.filter((f) => /\.html$/.test(f) && !/\.(details|atlas)\.html$/.test(f));
    const atlas = groups.filter((f) => f.endsWith('.atlas.html'));
    assert.equal(drawn.length + skipped.length, atlas.length, 'one architecture diagram or one warning per group');
    assert.ok(drawn.length > skipped.length, `${drawn.length} drawn, ${skipped.length} skipped`);
    for (const line of skipped) {
      const name = /resource group (\S+) could not/.exec(line)[1];
      assert.match(line, /\([a-z0-9-]+\/[a-z0-9-]+(, [a-z0-9-]+\/[a-z0-9-]+)*\); the rest is written$/, 'a warning carries reason codes');
      assert.ok(index.includes(`<a href="groups/${name}.atlas.html">${name}</a> <span class="tagline">architecture diagram not drawn</span>`), `${name} is marked on the index`);
      assert.ok(!groups.includes(`${name}.html`));
    }
    if (skipped.length) assert.match(r.stdout, new RegExp(`^ {2}${skipped.length} of ${atlas.length} architecture diagrams could not be laid out and were skipped: `, 'm'));
    console.log(`landing-zone render in ${seconds} s: ${drawn.length} architecture diagrams, ${skipped.length} skipped${skipped.length ? ` (${skipped.map((l) => /resource group (\S+) could not/.exec(l)[1]).join(', ')})` : ''}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Every file under a folder, as relative path -> bytes. */
function filesOf(dir) {
  const out = new Map();
  const walk = (d) => { for (const f of readdirSync(d).sort()) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else out.set(relative(dir, p).split('\\').join('/'), readFileSync(p)); } };
  walk(dir);
  return out;
}
/** Render the same inventory with two --jobs values, each from its own folder, and compare everything written and printed. */
function sameWithJobs(inventory, a, b, extra = [], env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-jobs-'));
  try {
    const runs = [a, b].map((jobs) => {
      const cwd = join(dir, `jobs-${jobs}`);
      mkdirSync(cwd);
      const started = Date.now();
      const r = render([inventory, '--out', 'out/index.html', '--jobs', String(jobs), ...extra], env, cwd);
      return { jobs, r, files: existsSync(join(cwd, 'out')) ? filesOf(join(cwd, 'out')) : new Map(), seconds: Math.round((Date.now() - started) / 100) / 10 };
    });
    const [one, many] = runs;
    assert.equal(one.r.status, 0, one.r.stderr.slice(0, 2000));
    assert.equal(many.r.status, 0, many.r.stderr.slice(0, 2000));
    assert.deepEqual([...many.files.keys()], [...one.files.keys()], 'the same files are written');
    assert.ok(one.files.size > 10);
    for (const [name, bytes] of one.files) assert.ok(bytes.equals(many.files.get(name)), `${name} is byte-identical with --jobs ${a} and --jobs ${b}`);
    // The console says the same, in the same order; only the time the atlas pages took differs.
    const steady = (text) => text.replace(/ written in \d+ ms/g, ' written');
    assert.equal(steady(many.r.stdout), steady(one.r.stdout));
    assert.equal(many.r.stderr, one.r.stderr);
    return runs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('render --jobs: several groups at once write and print what one at a time does', () => {
  sameWithJobs(TWO_GROUPS, 1, 2);
  // Also when a group is refused: same files, same warnings, in the order of the groups.
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-jobs-engine-'));
  try {
    const env = { SPARTANATLAS_ARCHIFY: engineThatRejects(dir), REJECT_INPUT: '\\.archify\\.json' };
    const [, many] = sameWithJobs(TWO_GROUPS, 1, 2, [], env);
    assert.deepEqual(many.r.stderr.split('\n').filter(Boolean).map((l) => /resource group (\S+) could not/.exec(l)[1]), ['rg-atlas-demo', 'rg-atlas-shared']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const bad of ['0', '-1', '1.5', 'many', '65']) {
    const r = render([TWO_GROUPS, `--jobs=${bad}`]);
    assert.equal(r.status, 1, `--jobs ${bad}`);
    assert.match(r.stderr, /--jobs must be a whole number from 1 to 64/);
  }
});

test('render: a single group whose diagram is refused still gets an index and its atlas view', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-single-'));
  try {
    const env = { SPARTANATLAS_ARCHIFY: engineThatRejects(dir), REJECT_INPUT: '\\.archify\\.json' };
    const out = join(dir, 'out');
    const r = render(['examples/azure-vm-subnet/inventory.json', '--out', join(out, 'vm.html')], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^warning: the architecture diagram of resource group \S+ could not be laid out \(clean-flow\/edge-through-node, composition\/ambiguous-corridor\); the rest is written\n$/);
    assert.match(r.stdout, /^Wrote .*vm\.html \(an index: the architecture diagram could not be laid out\)\n {2}atlas view: .*vm\.atlas\.html\n {2}details: .*vm\.details\.html\n/);
    const files = readdirSync(out);
    for (const f of ['vm.html', 'vm.atlas.html', 'vm.details.html', 'vm.explore.html', 'vm.atlas-overview.html']) assert.ok(files.includes(f), `wrote ${f}`);
    const index = readFileSync(join(out, 'vm.html'), 'utf8');
    assert.match(index, /<span class="tagline">architecture diagram not drawn<\/span>/);
    assert.match(index, /<strong>The architecture diagram of \S+ could not be laid out\.<\/strong>/);
    assert.match(index, /<a href="vm\.atlas\.html">/);
    assert.match(index, /<h2 id="diagrams-h">Diagrams<\/h2>/);
    assert.match(index, /<code>clean-flow\/edge-through-node<\/code>/);
    assert.doesNotMatch(index, /<svg/, 'the page in its place is the index, not a diagram');
    // The pages beside it lead back to the index and to the atlas view, never to a diagram that is not there.
    assert.match(readFileSync(join(out, 'vm.details.html'), 'utf8'), /href="vm\.html"/);
    assert.match(readFileSync(join(out, 'vm.atlas.html'), 'utf8'), /href="vm\.details\.html"/);
    // Without the atlas diagrams nothing could be drawn at all: that is still a failure.
    const none = render(['examples/azure-vm-subnet/inventory.json', '--out', join(dir, 'none', 'vm.html'), '--no-atlas'], env);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /Archify rejected the diagram input/);
    assert.ok(!existsSync(join(dir, 'none', 'vm.html')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render: an interrupt stops the engines and leaves no half-written diagram', { skip: process.platform === 'win32' ? 'signals differ on Windows' : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-interrupt-'));
  try {
    // A stand-in engine that accepts every input, starts writing the page and then never finishes.
    const engine = join(dir, 'slow-engine.mjs');
    writeFileSync(engine, `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'validate') { process.stdout.write('{"ok":true}'); process.exit(0); }
if (args[0] === 'render') { writeFileSync(args[3], '<html>half'); writeFileSync(args[3] + '.pid', String(process.pid)); setInterval(() => {}, 1000); }
`);
    const out = join(dir, 'out');
    const child = spawn(process.execPath, [BIN, 'render', TWO_GROUPS, '--out', join(out, 'index.html'), '--jobs', '2'], { cwd: ROOT, env: { ...process.env, SPARTANATLAS_ARCHIFY: engine }, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise((done) => { child.on('close', (code, signal) => done({ code, signal })); });
    const pages = ['rg-atlas-demo.html', 'rg-atlas-shared.html'].map((f) => join(out, 'groups', f));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 300 && !pages.every((p) => existsSync(`${p}.pid`)); i++) await sleep(50);
    assert.ok(pages.every((p) => existsSync(`${p}.pid`)), 'both groups were being laid out at once');
    const pids = pages.map((p) => Number(readFileSync(`${p}.pid`, 'utf8')));
    child.kill('SIGINT');
    const end = await exited;
    assert.equal(end.code, 130);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 100 && pids.some(alive); i++) await sleep(50);
    assert.deepEqual(pids.filter(alive), [], 'no engine is left running');
    assert.deepEqual(pages.filter((p) => existsSync(p)), [], 'no half-written diagram is left');
    assert.ok(!existsSync(join(out, 'index.html')), 'and no index that would link to them');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render --jobs: the governance sample is byte-identical with 1 and 4 jobs', SLOW, () => {
  const [one, many] = sameWithJobs(join(ROOT, 'examples', 'azure-governance', 'inventory.json'), 1, 4);
  console.log(`governance render: ${one.seconds} s with --jobs 1, ${many.seconds} s with --jobs 4, ${one.files.size} files identical`);
});

test('render: every page it writes has a content security policy, and no script is allowed by unsafe-inline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-csp-'));
  try {
    const r = render([TWO_GROUPS, '--out', 'out/index.html'], {}, dir);
    assert.equal(r.status, 0, r.stderr);
    const pages = [...filesOf(join(dir, 'out'))].filter(([name]) => name.endsWith('.html'));
    assert.ok(pages.length >= 20);
    const h = (body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
    let classic = 0;
    for (const [name, bytes] of pages) {
      const html = bytes.toString('utf8');
      const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
      assert.equal(metas.length, 1, `${name}: one policy`);
      const firstScript = html.search(/<script\b/);
      assert.ok(firstScript < 0 || metas[0].index < firstScript, `${name}: the policy comes before any script`);
      const policy = Object.fromEntries(metas[0][1].split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));
      assert.deepEqual(policy['default-src'], ["'none'"], `${name}: nothing is allowed unless named`);
      // The scripts a browser would run (data blocks have a type that is not a script).
      const run = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => !/\stype=/.test(m[1])).map((m) => h(m[2]));
      if (run.length) assert.deepEqual(policy['script-src'], [...new Set(run)], `${name}: exactly the page's own scripts, by hash`);
      else assert.ok(!policy['script-src'] || policy['script-src'].join() === "'none'", `${name}: no script, none allowed`);
      assert.doesNotMatch(metas[0][1], /unsafe-eval|https?:|\*|script-src[^;]*unsafe-inline/, `${name}: policy`);
      assert.ok(!('connect-src' in policy) && !('frame-src' in policy) && !('object-src' in policy), `${name}: nothing loosens default-src`);
      if (/^groups\/[^.]+\.html$/.test(name)) {
        classic++;
        // The engine's page embeds its fonts and makes its picture downloads in memory: those two, and no more.
        assert.deepEqual(policy, { 'default-src': ["'none'"], 'style-src': ["'unsafe-inline'"], 'img-src': ['data:', 'blob:'], 'font-src': ['data:'], 'script-src': policy['script-src'] }, name);
        assert.equal(policy['script-src'].length, 3, `${name}: the engine's two scripts and the viewer script`);
        assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=\s*["']/i, `${name}: no inline event handler, which the policy would stop`);
      }
    }
    assert.equal(classic, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // A page whose head cannot take the policy is refused rather than written without one.
  assert.throws(() => withPolicy('<html><head></head><body></body></html>'), /content security policy cannot be placed/);
  assert.match(withPolicy('<html><head><meta charset="UTF-8"></head><body><p>x</p></body></html>'), /<meta charset="UTF-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'none'">/);
});
