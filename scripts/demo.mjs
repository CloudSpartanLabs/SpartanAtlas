#!/usr/bin/env node
// npm run demo [-- -Full]
//   Renders the fictional samples to out/demo/ (ignored by Git) and writes a landing
//   page, out/demo/index.html, that links to every diagram and details page.
//   -Full (or --full) also prints each sample's full resource report to PDF.
//
// npm run demo:publish
//   The same, with -Full, into demo/, which is committed and published to GitHub
//   Pages (.github/workflows/pages.yml). demo/ must only ever hold fictional
//   samples: this script refuses any inventory that is not a fixture.
//
// Real inventories are rendered with `spartanatlas render` to out/, never here.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_URL = 'https://github.com/CloudSpartanLabs/SpartanAtlas';
const FICTIONAL_SUBSCRIPTION = '00000000-0000-0000-0000-000000000000';

/** The samples, in the order the landing page shows them. `dir` is relative to the output folder. */
export const SAMPLES = [
  {
    id: 'enterprise',
    inventory: 'examples/azure-enterprise/inventory.json',
    dir: 'azure-enterprise',
    title: 'Enterprise landing zone',
    kicker: 'Meridian Freight (fictional)',
    text: 'A hub-and-spoke estate across two regions: a connectivity hub with firewall, VPN and Bastion, identity, shared services, production web, app and data spokes, disaster recovery, dev/test, Azure Arc branch servers and AI services. One diagram per resource group, an index, and details for every resource.',
    optional: true,
  },
  {
    id: 'subscription',
    inventory: 'examples/azure-subscription/inventory.json',
    dir: 'azure-subscription',
    title: 'Small subscription',
    kicker: 'Five resource groups',
    text: 'A network hub, web and app tiers, data and operations. Links between groups appear in both groups\' diagrams.',
  },
  {
    id: 'vm-subnet',
    inventory: 'examples/azure-vm-subnet/inventory.json',
    dir: 'azure-vm-subnet',
    title: 'One resource group',
    kicker: 'Trace a VM to its subnet',
    text: 'The smallest sample: every arrow is labelled with the field that names its target, with one inferred link and one reference outside the inventory.',
  },
];

export function parseDemoArgs(argv) {
  const flags = argv.map((a) => a.toLowerCase());
  const full = flags.includes('-full') || flags.includes('--full');
  const publish = flags.includes('--publish');
  const unknown = argv.filter((a) => !['-full', '--full', '--publish'].includes(a.toLowerCase()));
  return { full: full || publish, publish, unknown };
}

function assertFictional(path) {
  const inv = JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  const ok = inv.source === 'fixture' && inv.resources.every((r) => r.subscriptionId === FICTIONAL_SUBSCRIPTION);
  if (!ok) throw new Error(`${path} is not a fictional fixture. The demo renders only fictional samples; render real inventories to out/ with spartanatlas render.`);
  return inv;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rel = (p) => relative(ROOT, p).split(sep).join('/');

function run(args) {
  const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

function stats(inv) {
  const groups = new Set(inv.resources.map((r) => String(r.resourceGroup).toLowerCase()));
  const regions = new Set(inv.resources.map((r) => r.location).filter(Boolean));
  return { resources: inv.resources.length, groups: groups.size, regions: regions.size };
}

function landing(results, { full, iconsNote }) {
  const brand = join(ROOT, 'assets', 'brand', 'spartanatlas-helm.png');
  const brandUri = existsSync(brand) ? `data:image/png;base64,${readFileSync(brand).toString('base64')}` : null;
  const card = (s) => {
    const multi = s.stats.groups > 1;
    const links = [
      `<a class="primary" href="${s.dir}/index.html">${multi ? 'Open the index of resource groups' : 'Open the diagram'}</a>`,
      `<a href="${s.dir}/${multi ? 'details.html' : 'index.details.html'}">Resource details</a>`,
      s.pdf ? `<a href="${s.dir}/report.pdf">Full report (PDF)</a>` : '',
    ].filter(Boolean).join('');
    return `<article class="card${s.id === 'enterprise' ? ' feature' : ''}">
      <p class="kicker">${esc(s.kicker)}</p>
      <h2>${esc(s.title)}</h2>
      <p>${esc(s.text)}</p>
      <dl class="stats">
        <div><dt>Resources</dt><dd>${s.stats.resources}</dd></div>
        <div><dt>Resource groups</dt><dd>${s.stats.groups}</dd></div>
        <div><dt>Regions</dt><dd>${s.stats.regions}</dd></div>
      </dl>
      <nav class="links" aria-label="${esc(s.title)}">${links}</nav>
    </article>`;
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="SpartanAtlas samples: interactive Azure diagrams, resource details and reports rendered from fictional inventories.">
${brandUri ? `<link rel="icon" type="image/png" href="${brandUri}">\n` : ''}<title>SpartanAtlas samples</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #475569; --bg: #f1f5f9; --panel: #ffffff; --line: #e2e8f0; --link: #0e7490; --accent: #0e7490; --accent-fg: #ffffff; --hero: linear-gradient(135deg, #0f172a 0%, #134e4a 100%); }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #94a3b8; --bg: #0b1220; --panel: #111a2e; --line: #23314f; --link: #67e8f9; --accent: #22d3ee; --accent-fg: #0b1220; --hero: linear-gradient(135deg, #020617 0%, #0f3d3a 100%); } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  header.hero { background: var(--hero); color: #f8fafc; padding: 3rem 1rem 2.5rem; }
  .wrap { max-width: 68rem; margin: 0 auto; }
  .brand { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 1rem; font-weight: 600; letter-spacing: 0.02em; }
  .brand img { width: 40px; height: 40px; }
  h1 { margin: 0 0 0.5rem; font-size: clamp(1.75rem, 4vw, 2.5rem); line-height: 1.15; }
  .hero p { margin: 0; max-width: 60ch; color: #cbd5e1; }
  main { padding: 2rem 1rem 3rem; }
  .grid { display: grid; gap: 1.25rem; grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr)); }
  .card { display: flex; flex-direction: column; background: var(--panel); border: 1px solid var(--line); border-radius: 0.9rem; padding: 1.35rem; }
  .card.feature { grid-column: 1 / -1; border-top: 4px solid var(--accent); }
  .kicker { margin: 0 0 0.25rem; font-size: 0.8rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .card h2 { margin: 0 0 0.5rem; font-size: 1.35rem; }
  .card p { margin: 0 0 1rem; color: var(--muted); max-width: 75ch; }
  .stats { display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0 0 1.25rem; }
  .stats div { background: var(--bg); border: 1px solid var(--line); border-radius: 0.6rem; padding: 0.5rem 0.9rem; min-width: 7.5rem; }
  .stats dt { font-size: 0.75rem; color: var(--muted); }
  .stats dd { margin: 0; font-size: 1.35rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .links { margin-top: auto; display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .links a { display: inline-block; padding: 0.5rem 0.9rem; border-radius: 0.5rem; border: 1px solid var(--line); color: var(--link); text-decoration: none; font-weight: 600; font-size: 0.95rem; }
  .links a.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
  .links a:hover { text-decoration: underline; }
  a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
  footer { margin-top: 2rem; font-size: 0.875rem; color: var(--muted); }
  footer a { color: var(--link); }
</style>
</head>
<body>
<header class="hero">
  <div class="wrap">
    <div class="brand">${brandUri ? `<img src="${brandUri}" alt="">` : ''}<span>SpartanAtlas</span></div>
    <h1>Discover. Visualize. Understand.</h1>
    <p>Interactive diagrams, resource details${full ? ' and PDF reports' : ''} that SpartanAtlas drew from read-only Azure inventories. Select a resource to follow its links; select its icon to open its details. Every name, ID and address here is fictional.</p>
  </div>
</header>
<main>
  <div class="wrap">
    <div class="grid">
${results.map(card).join('\n')}
    </div>
    <footer>
      <p>Generated by <code>npm run demo${full ? ' -- -Full' : ''}</code> from the inventories in <a href="${REPO_URL}/tree/main/examples">examples/</a>. ${esc(iconsNote)}</p>
      <p><a href="${REPO_URL}">SpartanAtlas on GitHub</a> · by The Vibe Spartan</p>
    </footer>
  </div>
</main>
</body>
</html>
`;
}

export function runDemo(argv) {
  const { full, publish, unknown } = parseDemoArgs(argv);
  if (unknown.length) {
    process.stderr.write(`demo: unknown option ${unknown.join(' ')}. Use -Full for PDF reports.\n`);
    return 2;
  }
  const outDir = publish ? join(ROOT, 'demo') : join(ROOT, 'out', 'demo');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const results = [];
  let icons = false;
  let failed = 0;
  for (const s of SAMPLES) {
    if (!existsSync(join(ROOT, s.inventory))) {
      if (s.optional) continue;
      throw new Error(`Missing sample ${s.inventory}`);
    }
    const inv = assertFictional(s.inventory);
    const target = join(outDir, s.dir);
    const r = run(['render', s.inventory, '--out', rel(join(target, 'index.html'))]);
    process.stdout.write(r.out);
    if (!r.ok) { failed++; continue; }
    if (/icons: [1-9]\d* official/.test(r.out)) icons = true;
    let pdf = false;
    if (full) {
      const p = run(['report', s.inventory, '--out', rel(join(target, 'report.pdf'))]);
      process.stdout.write(p.out);
      if (p.ok) pdf = true;
      else { failed++; process.stderr.write(`demo: the PDF report for ${s.inventory} was not written (exit ${p.status}).\n`); }
    }
    results.push({ ...s, stats: stats(inv), pdf });
  }
  const iconsNote = icons
    ? 'Icons: Microsoft Azure architecture icons, used under the Microsoft icon terms.'
    : 'Rendered without the Microsoft icon package, so resources show their readable type.';
  writeFileSync(join(outDir, 'index.html'), landing(results, { full, iconsNote }));
  process.stdout.write(`\nWrote ${rel(join(outDir, 'index.html'))}: ${results.length} samples${full ? ', with PDF reports' : ''}. Open it in a browser.\n`);
  return failed ? 1 : 0;
}

// Compare real paths: on Windows the drive letter's case, and on macOS symlinks such
// as /tmp, can differ between argv[1] and the module URL.
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
if (process.argv[1] && real(resolve(process.argv[1])) === real(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = runDemo(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`demo: ${err.message}\n`);
    process.exitCode = 1;
  }
}
