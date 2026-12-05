#!/usr/bin/env node
// SpartanAtlas command line. Runs locally; contacts no network service.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { AZURE_ICON_PACKAGE, AZURE_TYPES } from '../src/providers/azure/types.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { graphToArchify } from '../src/render/archify-ir.mjs';
import { openIconPackage } from '../src/render/icons.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { indexPage } from '../src/render/index-page.mjs';
import { renderWithArchify, runArchify, archifyPath, REPO_ROOT, ARCHIFY_PIN } from '../src/render/archify.mjs';

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const DEFAULT_AZURE_ICONS = join(REPO_ROOT, 'vendor', 'icons', 'azure', AZURE_ICON_PACKAGE.file);

const USAGE = `SpartanAtlas ${pkg.version}

Usage:
  spartanatlas render <inventory.json> [--out <diagram.html>] [--azure-icons <zip-or-folder>] [--title <text>]
  spartanatlas graph <inventory.json> [--out <graph.json>]
  spartanatlas validate <graph.json>
  spartanatlas doctor

render   Normalize an Azure inventory, validate the graph, and render an interactive
         Archify HTML diagram. Writes <name>.html, <name>.graph.json and
         <name>.archify.json side by side.
graph    Write only the provider-neutral graph.
validate Check a graph file against the SpartanAtlas graph rules.
doctor   Report Node, Archify and icon package status, and whether Azure discovery
         is ready (PowerShell, Az modules, a saved sign-in). Contacts nothing.

Icons default to ${relative(process.cwd(), DEFAULT_AZURE_ICONS) || DEFAULT_AZURE_ICONS} when present.`;

const posix = (p) => p.split(sep).join('/');

function loadGraph(inventoryPath) {
  const abs = resolve(inventoryPath);
  if (!existsSync(abs)) fail(`Inventory not found: ${inventoryPath}`);
  const shown = posix(relative(process.cwd(), abs)) || basename(abs);
  const text = readFileSync(abs, 'utf8');
  try {
    JSON.parse(text);
  } catch (err) {
    fail(`${inventoryPath} is not valid JSON: ${err.message}`);
  }
  return normalizeAzureInventory(text, { sourcePath: shown });
}

function fail(message, code = 1) {
  process.stderr.write(`spartanatlas: ${message}\n`);
  process.exit(code);
}

function render(positionals, values) {
  const [inventoryPath] = positionals;
  if (!inventoryPath) fail('render needs an inventory file.\n\n' + USAGE);
  const graph = loadGraph(inventoryPath);
  if (graph.nodes.length === 0) {
    const scope = graph.sources[0].scope ?? {};
    const where = [scope.resourceGroup && `resource group ${scope.resourceGroup}`, scope.subscriptionId && `subscription ${scope.subscriptionId}`].filter(Boolean).join(' in ') || 'the selected scope';
    fail(`${inventoryPath} lists no resources for ${where}, so there is nothing to draw.\n` +
      'If you expected resources, confirm the scope and that your account has Reader on it. Azure Resource Graph leaves out what you cannot read.', 3);
  }

  const htmlPath = resolve(values.out ?? join('out', basename(inventoryPath).replace(/\.json$/i, '') + '.html'));
  if (!/\.html$/i.test(htmlPath)) fail('--out must end in .html');
  mkdirSync(dirname(htmlPath), { recursive: true });
  const stem = htmlPath.replace(/\.html$/i, '');

  const iconSource = values['azure-icons'] ?? (existsSync(DEFAULT_AZURE_ICONS) ? DEFAULT_AZURE_ICONS : null);
  const icons = iconSource ? openIconPackage(resolve(iconSource)) : null;
  if (values['azure-icons'] && !icons) fail(`Icon package not found: ${values['azure-icons']}`);
  let iconNote = 'Icons: Microsoft icon package not supplied, so each resource shows its readable type.';
  if (icons) {
    const matches = icons.sha256 && icons.sha256 === AZURE_ICON_PACKAGE.sha256;
    iconNote = `Icons: Microsoft Azure architecture icons, ${matches ? `package ${AZURE_ICON_PACKAGE.version}` : 'local copy'}, used under the Microsoft icon terms.`;
  }

  const scope = graph.sources[0].scope ?? {};
  const fixture = graph.sources[0].kind === 'fixture';
  const subtitle = fixture
    ? 'Fictional sample. Select a resource to see the field behind each link.'
    : 'Read-only Azure Resource Graph export. Select a resource to see the field behind each link.';
  writeFileSync(`${stem}.graph.json`, JSON.stringify(graph, null, 2) + '\n');

  // One resource group: one diagram, as before.
  if (graph.groups.length <= 1) {
    const title = values.title ?? `Azure: ${scope.resourceGroup ?? graph.groups[0]?.name ?? scope.subscriptionId ?? 'inventory'}`;
    const r = renderDiagram(graph, { htmlPath, title, subtitle, icons, iconNote });
    process.stdout.write([
      `Wrote ${posix(relative(process.cwd(), htmlPath))}`,
      `  ${summaryLine(graph)}`,
      `  icons: ${r.replaced} official, ${r.missing.length} shown as type labels${r.missing.length ? ` (${r.missing.join(', ')})` : ''}`,
      `  graph: ${posix(relative(process.cwd(), stem))}.graph.json`,
      '',
    ].join('\n'));
    return;
  }

  // Several resource groups (a whole subscription): one diagram per group and an
  // index page. One diagram of everything would be too small to read.
  const groupDir = join(dirname(htmlPath), 'groups');
  mkdirSync(groupDir, { recursive: true });
  const indexName = basename(htmlPath);
  const subscriptionLabel = scope.subscriptionName ?? scope.subscriptionId ?? 'inventory';
  const parts = splitByGroup(graph);
  let replaced = 0;
  const missingTypes = new Set();
  for (const part of parts) {
    const page = join(groupDir, `${part.slug}.html`);
    const r = renderDiagram(part.graph, {
      htmlPath: page,
      title: values.title ? `${values.title}: ${part.group.name}` : `Azure: ${part.group.name}`,
      subtitle,
      icons,
      iconNote,
      backLink: { href: `../${indexName}`, label: 'All resource groups' },
    });
    replaced += r.replaced;
    for (const m of r.missingTypes) missingTypes.add(m);
  }
  const brand = join(REPO_ROOT, 'assets', 'brand', 'spartanatlas-helm.png');
  writeFileSync(htmlPath, indexPage({
    title: values.title ?? `Azure: ${subscriptionLabel}`,
    subtitle: fixture ? 'Fictional sample.' : 'Read-only Azure Resource Graph export.',
    groups: parts.map((p) => ({ name: p.group.name, href: `groups/${p.slug}.html`, counts: p.counts })),
    totals: { resources: graph.nodes.filter((n) => n.status === 'resolved').length, links: graph.edges.length, groups: graph.groups.length },
    iconDataUri: existsSync(brand) ? `data:image/png;base64,${readFileSync(brand).toString('base64')}` : null,
    generator: `SpartanAtlas ${pkg.version}`,
  }));
  process.stdout.write([
    `Wrote ${posix(relative(process.cwd(), htmlPath))} and ${parts.length} resource group diagrams in ${posix(relative(process.cwd(), groupDir))}/`,
    `  ${summaryLine(graph)}`,
    `  icons: ${replaced} official across all diagrams; types without an icon: ${missingTypes.size ? [...missingTypes].sort().join(', ') : 'none'}`,
    `  graph: ${posix(relative(process.cwd(), stem))}.graph.json`,
    '',
  ].join('\n'));
}

function summaryLine(graph) {
  const unresolved = graph.nodes.filter((n) => n.status === 'unresolved').length;
  const inferred = graph.edges.filter((e) => e.derivation === 'inferred').length;
  const resources = graph.nodes.length;
  return `${resources} resources, ${graph.edges.length} links, ${graph.groups.length} resource group(s); ${unresolved} unresolved, ${inferred} inferred`;
}

/** Render one graph to one Archify diagram. Returns icon counts. */
function renderDiagram(graph, { htmlPath, title, subtitle, icons, iconNote, backLink }) {
  const stem = htmlPath.replace(/\.html$/i, '');
  const { ir, ids } = graphToArchify(graph, { output: basename(htmlPath), title, subtitle, iconNote });
  const iconsByComponent = new Map();
  const missing = [];
  const missingTypes = new Set();
  for (const n of graph.nodes) {
    const rel = AZURE_TYPES[n.type]?.icon;
    const svg = rel && icons ? icons.lookup(rel) : null;
    if (svg) iconsByComponent.set(ids.get(n.id), { svg, title: n.typeLabel });
    else { missing.push(`${n.name} (${n.typeLabel})`); missingTypes.add(n.typeLabel); }
  }
  if (backLink) writeFileSync(`${stem}.graph.json`, JSON.stringify(graph, null, 2) + '\n');
  writeFileSync(`${stem}.archify.json`, JSON.stringify(ir, null, 2) + '\n');
  const { replaced } = renderWithArchify({
    irPath: `${stem}.archify.json`,
    htmlPath,
    iconsByComponent,
    brandPng: join(REPO_ROOT, 'assets', 'brand', 'spartanatlas-helm.png'),
    generator: `SpartanAtlas ${pkg.version} with Archify ${ARCHIFY_PIN.version}`,
    description: `${graph.nodes.length} Azure resources and the source field behind each of their ${graph.edges.length} links.`,
    backLink,
  });
  return { replaced: replaced.size, missing, missingTypes };
}

function graphCmd(positionals, values) {
  const [inventoryPath] = positionals;
  if (!inventoryPath) fail('graph needs an inventory file.');
  const graph = loadGraph(inventoryPath);
  const text = JSON.stringify(graph, null, 2) + '\n';
  if (values.out) { mkdirSync(dirname(resolve(values.out)), { recursive: true }); writeFileSync(values.out, text); }
  else process.stdout.write(text);
}

function validateCmd(positionals) {
  const [graphPath] = positionals;
  if (!graphPath) fail('validate needs a graph file.');
  const problems = validateGraph(JSON.parse(readFileSync(graphPath, 'utf8')));
  if (problems.length) fail(`${graphPath} is not a valid graph:\n  - ${problems.join('\n  - ')}`);
  process.stdout.write(`${graphPath}: valid ${'spartanatlas.graph/v1'}\n`);
}

function doctor() {
  const lines = [];
  let ok = true;
  const major = Number(process.versions.node.split('.')[0]);
  lines.push(`${major >= 20 ? 'ok  ' : 'FAIL'} Node.js ${process.versions.node} (20 or later required)`);
  ok &&= major >= 20;
  if (existsSync(archifyPath())) {
    const r = runArchify(['doctor'], { allowFailure: true });
    lines.push(`${r.ok ? 'ok  ' : 'FAIL'} Archify at ${posix(relative(process.cwd(), archifyPath()))} (pinned ${ARCHIFY_PIN.tag})`);
    ok &&= r.ok;
  } else {
    lines.push('FAIL Archify missing: run "npm run setup"');
    ok = false;
  }
  const icons = existsSync(DEFAULT_AZURE_ICONS) ? openIconPackage(DEFAULT_AZURE_ICONS) : null;
  if (!icons) lines.push(`info Azure icons not installed (optional): see docs/icons.md`);
  else lines.push(`${icons.sha256 === AZURE_ICON_PACKAGE.sha256 ? 'ok  ' : 'warn'} Azure icons ${AZURE_ICON_PACKAGE.version}, sha256 ${icons.sha256}`);
  lines.push(...discoveryReadiness());
  process.stdout.write(lines.join('\n') + '\n');
  if (!ok) process.exit(1);
}

// Versions tested with live-ready discovery (docs/azure-discovery.md). Discovery is
// optional for rendering, so these lines are information and warnings, not failures.
const DISCOVERY_TESTED = { powershell: '7.6', 'Az.Accounts': '5.5.5', 'Az.ResourceGraph': '1.3.0' };

function versionAtLeast(have, want) {
  const a = String(have).split('.').map(Number);
  const b = String(want).split('.').map(Number);
  for (let i = 0; i < b.length; i++) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
}

/** Report PowerShell, the Az modules and whether an Az sign-in is saved. Contacts nothing. */
function discoveryReadiness() {
  const pwsh = process.env.SPARTANATLAS_PWSH || 'pwsh';
  // Get-AzContext reads the locally saved context only. Only true/false is reported:
  // never the account, tenant or subscription.
  const script = [
    "$m = @{}",
    "foreach ($n in 'Az.Accounts','Az.ResourceGraph') { $v = Get-Module -ListAvailable $n | Sort-Object Version -Descending | Select-Object -First 1; $m[$n] = if ($v) { $v.Version.ToString() } else { $null } }",
    "$signedIn = $false",
    "if ($m['Az.Accounts']) { try { Import-Module Az.Accounts -ErrorAction Stop; $signedIn = [bool](Get-AzContext -ErrorAction SilentlyContinue) } catch { } }",
    "[pscustomobject]@{ powershell = $PSVersionTable.PSVersion.ToString(); modules = $m; signedIn = $signedIn } | ConvertTo-Json -Compress",
  ].join('; ');
  const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60000 });
  if (r.error || r.status !== 0) {
    return [`info PowerShell not found as "${pwsh}" (needed only for Azure discovery; set SPARTANATLAS_PWSH to its path): see docs/azure-discovery.md`];
  }
  let info;
  try { info = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return ['warn Could not read the PowerShell environment for discovery']; }
  const lines = [];
  const ps = info.powershell;
  lines.push(`${versionAtLeast(ps, DISCOVERY_TESTED.powershell) ? 'ok  ' : 'warn'} PowerShell ${ps} for discovery (use the latest 7.6 LTS patch)`);
  for (const name of ['Az.Accounts', 'Az.ResourceGraph']) {
    const v = info.modules?.[name];
    if (!v) lines.push(`warn ${name} not installed (needed for discovery): Install-PSResource ${name} -Scope CurrentUser`);
    else lines.push(`${versionAtLeast(v, DISCOVERY_TESTED[name]) ? 'ok  ' : 'warn'} ${name} ${v} (tested ${DISCOVERY_TESTED[name]})`);
  }
  lines.push(info.signedIn ? 'ok   Azure sign-in saved for discovery' : 'info No saved Azure sign-in: run Connect-AzAccount before discovery');
  return lines;
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', short: 'o' },
    'azure-icons': { type: 'string' },
    title: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean' },
  },
});

const [command, ...rest] = positionals;
try {
  if (values.version) process.stdout.write(`${pkg.version}\n`);
  else if (values.help || !command) process.stdout.write(USAGE + '\n');
  else if (command === 'render') render(rest, values);
  else if (command === 'graph') graphCmd(rest, values);
  else if (command === 'validate') validateCmd(rest);
  else if (command === 'doctor') doctor();
  else fail(`unknown command "${command}"\n\n${USAGE}`);
} catch (err) {
  fail(err.message);
}
