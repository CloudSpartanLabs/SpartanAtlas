#!/usr/bin/env node
// npm run bench -- --sizes 100,1000,10000,50000 [--out <folder>] [--only <stage,...>] [--classic 100,1000] [--keep]
//
// Measures SpartanAtlas on fictional inventories of the given sizes (written by
// scripts/make-scale-inventory.mjs). Every stage is the command a user would type,
// started as its own process, and for each one this records wall time, the peak
// memory of that process (resident set size), the bytes it wrote and its exit code.
// Results go to <out>/bench.json and <out>/bench.md. See docs/performance.md.
// What a stage wrote is measured and then deleted, because the four sizes together write
// more than 10 GB; --keep leaves every output in place to look at.
//
// Nothing is read from a tenant and nothing leaves this computer. Output goes to
// --out; without it, to a new folder under the system temp directory that is removed
// when the run ends well (the table is printed). Never into the repo. Disk: a stage's
// output is at most about 1.4 GB at 50,000 resources, and it is deleted before the next.
//
// What it does not measure: discovery (reading a real tenant), and printing to PDF.
// The architecture diagrams (one per resource group, laid out by the vendored Archify
// engine) take seconds each by design, so `render` with them is run only for the sizes
// in --classic (default 100,1000); the atlas diagrams are timed for every size.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { cpus, totalmem, tmpdir, platform, release, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GENERATOR = join(ROOT, 'scripts', 'make-scale-inventory.mjs');

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i === -1 ? fallback : argv[i + 1]; };
const list = (text) => String(text).split(',').map((s) => s.trim()).filter(Boolean);
const SIZES = list(arg('--sizes', '100,1000')).map(Number);
const CLASSIC = new Set(list(arg('--classic', '100,1000')).map(Number));
const ONLY = arg('--only') ? new Set(list(arg('--only'))) : null;
// Without --out the work folder is a new one under the system temp directory, removed when the run ends well: the table is printed.
const NAMED_OUT = arg('--out');
const OUT = NAMED_OUT ? resolve(NAMED_OUT) : mkdtempSync(join(tmpdir(), 'spartanatlas-bench-'));
const TIMEOUT_MS = Number(arg('--timeout', 1800)) * 1000;
const HEAP_MB = arg('--max-old-space');
const KEEP = argv.includes('--keep');
if (SIZES.some((n) => !Number.isInteger(n) || n < 50)) { console.error('--sizes takes whole numbers of at least 50, separated by commas.'); process.exit(2); }
if ((OUT + '/').startsWith(ROOT + '/') && !OUT.startsWith(join(ROOT, 'out') + '/')) { console.error('Choose an --out folder outside the repository (or under out/, which Git ignores).'); process.exit(2); }

// Loaded into every measured process: writes that process's peak memory when it ends.
const HOOK = join(OUT, 'rss-hook.mjs');
const HOOK_SOURCE = `import { writeFileSync } from 'node:fs';
process.on('exit', () => { try { writeFileSync(process.env.SPARTANATLAS_BENCH_RSS, String(process.resourceUsage().maxRSS)); } catch {} });
`;
// Times the atlas diagrams alone, without the architecture diagrams: the same function `render` calls.
const ATLAS = join(OUT, 'atlas-stage.mjs');
const ATLAS_SOURCE = `import { readFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const [root, inventoryPath, dir] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(root, p)).href);
const { normalizeAzureInventory } = await load('src/providers/azure/normalize.mjs');
const { writeAtlasDiagrams } = await load('src/cli/diagrams.mjs');
const { groupSlug } = await load('src/graph/split.mjs');
const text = readFileSync(inventoryPath, 'utf8');
const inventory = JSON.parse(text);
const graph = normalizeAzureInventory(text, { sourcePath: 'inventory.json' });
mkdirSync(join(dir, 'groups'), { recursive: true });
const fail = (m) => { console.error(m); process.exit(2); };
const used = new Set();
const groupPages = graph.groups.filter((g) => g.members.length).map((group) => { let slug = groupSlug(group.name); for (let i = 2; used.has(slug); i++) slug = groupSlug(group.name) + '-' + i; used.add(slug); return { group, slug }; });
const r = writeAtlasDiagrams({ graph, inventory, dir, backLink: { href: 'index.html', label: 'Index' }, values: {}, ctx: { fail, generator: 'SpartanAtlas bench', brandUri: () => null }, headline: new Map(), facts: new Map(), detailsHref: () => null, diagramHref: () => null, groupPages, groupDir: join(dir, 'groups'), groupDetailsHref: () => null });
console.log(r.lines[0]);
`;

/** Total bytes and number of files under a path (a file or a folder). */
function sizeOf(path) {
  if (!existsSync(path)) return { bytes: 0, files: 0 };
  const st = statSync(path);
  if (!st.isDirectory()) return { bytes: st.size, files: 1 };
  let bytes = 0; let files = 0;
  for (const name of readdirSync(path)) { const s = sizeOf(join(path, name)); bytes += s.bytes; files += s.files; }
  return { bytes, files };
}

/** Run one process; resolve with { ms, rssMb, exit, stdoutBytes, tail }. */
function run(args, { cwd, node = [] } = {}) {
  return new Promise((done) => {
    const rssFile = join(OUT, `rss-${process.pid}.txt`);
    rmSync(rssFile, { force: true });
    const started = performance.now();
    const child = spawn(process.execPath, [...(HEAP_MB ? [`--max-old-space-size=${HEAP_MB}`] : []), '--import', HOOK, ...node, ...args], { cwd: cwd ?? OUT, env: { ...process.env, SPARTANATLAS_BENCH_RSS: rssFile, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdoutBytes = 0; let tail = ''; let timedOut = false;
    child.stdout.on('data', (c) => { stdoutBytes += c.length; });
    child.stderr.on('data', (c) => { tail = (tail + c.toString()).slice(-1500); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - started);
      let rss = null;
      // maxRSS is in kilobytes on every platform Node supports.
      try { rss = Math.round(Number(readFileSync(rssFile, 'utf8')) / 1024); } catch { /* the process was killed before it could report */ }
      done({ ms, rssMb: rss, exit: timedOut ? 'timeout' : (code ?? signal), stdoutBytes, tail: code === 0 ? '' : tail.trim().split('\n').slice(-3).join(' | ').slice(0, 400) });
    });
  });
}

/** The stages for one size. Each: { id, args | script, out (path measured), note }. */
function stagesFor(n, dir) {
  const inv = join(dir, 'inventory.json');
  const later = join(dir, 'inventory-later.json');
  const o = (name) => join(dir, name);
  const cli = (id, args, out, extra = {}) => ({ id, args: [BIN, ...args], out, ...extra });
  const report = (type) => cli(`report ${type}`, ['report', inv, '--type', type, '--html-only', '--out', o(`report-${type}/${type}.pdf`)], o(`report-${type}`));
  const exportOne = (format) => cli(`export ${format}`, ['export', inv, '--format', format, '--out', o(`export-${format}`)], o(`export-${format}`));
  const config = join(dir, 'run.config.json');
  writeFileSync(config, JSON.stringify({ schema: 'spartanatlas.config/v1', output: o('run'), snapshots: { store: o('run-store') }, diagrams: false, reports: ['all'], exports: ['xlsx', 'csv', 'json'], pdf: false }, null, 2));
  return [
    cli('graph', ['graph', inv, '--out', o('graph/graph.json')], o('graph')),
    cli('validate', ['validate', o('graph/graph.json')], null),
    cli('findings', ['findings', inv], null),
    cli('search', ['search', inv, 'vm'], null),
    cli('trace (hub network)', ['trace', inv, 'vnet-mf-hub'], null),
    cli('coverage', ['coverage', inv], null),
    cli('access', ['access', inv], null),
    cli('diff (5% changed)', ['diff', inv, later, '--html-only', '--out', o('diff/change.pdf')], o('diff')),
    cli('snapshot save', ['snapshot', 'save', inv, '--store', o('store')], o('store')),
    ...['summary', 'governance', 'audit', 'cost', 'network', 'details'].map(report),
    // Above 2,000 resources the details report is an index and one page per group; this is the single page it replaces.
    ...(n > 2000 ? [cli('report details --split never (one page)', ['report', inv, '--type', 'details', '--split', 'never', '--html-only', '--out', o('report-details-one/details.pdf')], o('report-details-one'))] : []),
    cli('document full (html,md,docx)', ['document', inv, '--profile', 'full', '--format', 'html,md,docx', '--out', o('document')], o('document')),
    cli('export (default formats)', ['export', inv, '--out', o('export-default')], o('export-default')),
    ...['xlsx', 'csv', 'drawio', 'vsdx', 'docx', 'svg', 'json'].map(exportOne),
    cli('explore', ['explore', inv, '--out', o('explore/explore.html')], o('explore')),
    { id: 'atlas diagrams', args: [ATLAS, ROOT, inv, o('atlas')], out: o('atlas'), note: 'in-process: the atlas pages `render` writes, without the architecture diagrams' },
    cli('run (reports, exports, snapshot; diagrams off)', ['run', inv, '--config', config], o('run')),
    cli('render --no-classic', ['render', inv, '--no-classic', '--out', o('render-no-classic/index.html')], o('render-no-classic'), { note: 'atlas diagrams, details pages, explorer and index; no architecture diagrams' }),
    ...(CLASSIC.has(n) ? [cli('render (all diagrams)', ['render', inv, '--out', o('render/index.html')], o('render'), { note: 'architecture diagrams by the vendored layout engine, default --jobs' })] : []),
  ];
}

const mb = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`);
const secs = (ms) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(2)} s`);

async function main() {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(HOOK, HOOK_SOURCE);
  writeFileSync(ATLAS, ATLAS_SOURCE);
  const machine = { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, memoryGb: Math.round(totalmem() / 1073741824), node: process.version, platform: `${platform()} ${release()} ${arch()}`, date: new Date().toISOString().slice(0, 10) };
  const results = [];
  for (const n of SIZES) {
    const dir = join(OUT, String(n));
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const inv = join(dir, 'inventory.json');
    for (const [file, extra] of [[inv, []], [join(dir, 'inventory-later.json'), ['--changed', '5']]]) {
      const r = await run([GENERATOR, '--count', String(n), '--out', file, ...extra]);
      if (r.exit !== 0) { console.error(`could not write the ${n}-resource inventory: ${r.tail}`); process.exit(1); }
    }
    const inventoryBytes = statSync(inv).size;
    console.log(`\n${n} resources (inventory ${mb(inventoryBytes)})`);
    for (const stage of stagesFor(n, dir)) {
      if (ONLY && ![...ONLY].some((want) => stage.id.startsWith(want))) continue;
      const r = await run(stage.args);
      const written = stage.out ? sizeOf(stage.out) : { bytes: r.stdoutBytes, files: 0 };
      const row = { size: n, stage: stage.id, ms: r.ms, rssMb: r.rssMb, exit: r.exit, bytes: written.bytes, files: written.files, where: stage.out ? 'files' : 'stdout', ...(stage.note ? { note: stage.note } : {}), ...(r.tail ? { error: r.tail } : {}) };
      results.push(row);
      // Written after every stage, so a run that is stopped still leaves what it measured.
      writeFileSync(join(OUT, 'bench.json'), JSON.stringify({ format: 'spartanatlas.bench/v1', machine, sizes: SIZES, classicDiagramSizes: [...CLASSIC], complete: false, results }, null, 2) + '\n');
      // The graph file stays until the size is done: the next stage validates it.
      if (!KEEP && stage.out && stage.id !== 'graph') rmSync(stage.out, { recursive: true, force: true });
      console.log(`  ${stage.id.padEnd(48)} ${secs(r.ms).padStart(8)}  ${String(r.rssMb ?? '?').padStart(6)} MB  ${mb(written.bytes).padStart(10)}  exit ${r.exit}${r.tail ? `  ${r.tail}` : ''}`);
    }
    if (!KEEP) for (const name of ['graph', 'run-store']) rmSync(join(dir, name), { recursive: true, force: true });
    results.push({ size: n, stage: '(inventory file)', bytes: inventoryBytes });
  }

  writeFileSync(join(OUT, 'bench.json'), JSON.stringify({ format: 'spartanatlas.bench/v1', machine, sizes: SIZES, classicDiagramSizes: [...CLASSIC], complete: true, results }, null, 2) + '\n');

  // One markdown table: a row per stage, and per size "time / peak memory / output".
  const stageIds = [...new Set(results.filter((r) => r.ms !== undefined).map((r) => r.stage))];
  const cell = (r) => (!r ? 'not run' : r.exit !== 0 ? `**failed (${r.exit})** after ${secs(r.ms)}` : `${secs(r.ms)} / ${r.rssMb ?? '?'} MB / ${mb(r.bytes)}`);
  const lines = [
    `Machine: ${machine.cpu}, ${machine.cores} logical cores, ${machine.memoryGb} GB RAM, Node ${machine.node}, ${machine.platform}. Date: ${machine.date}.`,
    '',
    'Each cell: wall time / peak memory of the process / bytes written (files, or text printed).',
    '',
    `| Stage | ${SIZES.map((n) => `${n.toLocaleString('en-US')} resources`).join(' | ')} |`,
    `|---|${SIZES.map(() => '---').join('|')}|`,
    `| inventory file | ${SIZES.map((n) => mb(results.find((r) => r.size === n && r.stage === '(inventory file)').bytes)).join(' | ')} |`,
    ...stageIds.map((id) => `| ${id} | ${SIZES.map((n) => cell(results.find((r) => r.size === n && r.stage === id))).join(' | ')} |`),
  ];
  writeFileSync(join(OUT, 'bench.md'), lines.join('\n') + '\n');
  if (NAMED_OUT) console.log(`\nWrote ${join(OUT, 'bench.json')} and ${join(OUT, 'bench.md')}`);
  else { console.log(`\n${lines.join('\n')}\n\nGive --out <folder> to keep bench.json and bench.md.`); rmSync(OUT, { recursive: true, force: true }); }
  const failed = results.filter((r) => r.ms !== undefined && r.exit !== 0);
  if (failed.length) console.log(`${failed.length} stage(s) failed: ${failed.map((r) => `${r.stage} @ ${r.size}`).join(', ')}`);
}

await main();
