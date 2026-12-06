#!/usr/bin/env node
// SpartanAtlas command line. Runs locally; contacts no network service.

import { jsonErrorPlace } from '../src/util/json-error.mjs';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { shownPath } from '../src/util/shown-path.mjs';
import { childEnv, forgetSecrets } from '../src/util/child-env.mjs';
import { guardTerminal } from '../src/util/terminal.mjs';
import { COMMANDS, AUTOMATION_COMMAND_NAMES, parseOptions, optionsNotAccepted, commandHelp, unknownCommandText } from '../src/cli/help.mjs';
import { spawnSync } from 'node:child_process';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { AZURE_ICON_PACKAGE } from '../src/providers/azure/types.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { graphToArchify } from '../src/render/archify-ir.mjs';
import { diagramMarkers } from '../src/render/diagram-findings.mjs';
import { openIconPackage } from '../src/render/icons.mjs';
import { splitByGroup, emptyGroups, groupOfNode } from '../src/graph/split.mjs';
import { resourceCounts, resourceCountText, groupCountText, groupNote } from '../src/graph/child-records.mjs';
import { resourceListIncomplete, NOT_NONE } from '../src/cli/empty-inventory.mjs';
import { networkPage } from '../src/report/network-page.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { profileOf, defaultProfile, cliAliases } from '../src/providers/registry.mjs';
import { writeAtlasDiagrams, readDiagramOptions, DIAGRAM_OPTIONS, DIAGRAM_USAGE, PAGE_LIMITS } from '../src/cli/diagrams.mjs';
import { accountName } from '../src/analysis/trace.mjs';
import * as commands from '../src/cli/commands.mjs';
import { DOCUMENT_USAGE } from '../src/cli/document.mjs';
import { brandingFromOptions, setBranding } from '../src/report/branding.mjs';
import { LOCAL_CONFIG_FILE, localConfig, localConfigUse } from '../src/util/local-config.mjs';
import { indexPage } from '../src/render/index-page.mjs';
import { detailsPage, resourceAnchor, recordsByNode } from '../src/report/details-page.mjs';
import { keyFacts, headlineFact } from '../src/report/facts.mjs';
import { printToPdf, findBrowser } from '../src/report/pdf.mjs';
import { renderWithArchify, runArchify, archifyPath, REPO_ROOT, ARCHIFY_PIN } from '../src/render/archify.mjs';
import { inOrder, readJobs } from '../src/render/pool.mjs';
import { writeJsonFile } from '../src/util/json-write.mjs';
import { tooLargeMessage } from '../src/cli/size-guard.mjs';
import { readSplit, splitDecision, splitIndexPage } from '../src/cli/details-split.mjs';

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const DEFAULT_AZURE_ICONS = join(REPO_ROOT, 'vendor', 'icons', 'azure', AZURE_ICON_PACKAGE.file);

// The discovery switch that reads cost, as the provider names it (shown in the help).
const COST_OPTION = defaultProfile().cli.discoveryOptions.cost;

const USAGE = `SpartanAtlas ${pkg.version}

Usage:
  spartanatlas render <inventory.json> [--out <index.html>] [--azure-icons <zip-or-folder>] [--title <text>] [--no-findings-on-diagram] [--jobs <n>] [--no-classic] [--split auto|always|never]
${DIAGRAM_USAGE}
  spartanatlas explore <inventory.json> [--out <explore.html>]
  spartanatlas report <inventory.json> [--type details|summary|governance|audit|network|all] [--out <report.pdf>] [--html-only] [--split auto|always|never]
  spartanatlas report <inventory.json> --type cost [--cost-tag <name>] [--out <report.pdf>] [--html-only]
${DOCUMENT_USAGE}
  spartanatlas export <inventory.json> [--format xlsx,csv,drawio,vsdx,docx,svg,png,json|all] [--out <folder>] [--plain-shapes]
  spartanatlas diff <earlier.json> <later.json> [--out <change-report.pdf>] [--html-only] [--json]
  spartanatlas snapshot <save|list|show|compare|timeline|report|prune|export|import|verify> [--store <folder>]   (see: spartanatlas snapshot help)
  spartanatlas search <inventory.json> [text] [--kind <type>] [--category <c>] [--region <r>] [--with-findings] [--severity <s>] [--min-cost <n>] [--json]
  spartanatlas trace <inventory.json> <resource> [--to <resource>] [--depth <n>] [--json]
  spartanatlas findings <inventory.json> [--kind exposure,unused,permission,...] [--severity high,medium,...] [--category cost,security,reliability,...] [--json]
  spartanatlas access <inventory.json> [resource|group|account] [--json]
  spartanatlas coverage [inventory.json] [--json]
  spartanatlas graph <inventory.json> [--out <graph.json>]
  spartanatlas validate <graph.json>
  spartanatlas run <inventory.json|folder> [--profile <name>] [--config <file>] [--out <folder>] [--log-format text|json] [--log-file <path>] [--jobs <n>]
  spartanatlas config init|show|validate [--config <file>] [--profile <name>]
  spartanatlas schedule print --every day|week --at HH:MM [--profile <name>]   (prints; installs nothing)
  spartanatlas serve <inventory.json> | --store <folder> [--port <n>] [--host 127.0.0.1] [--allow-remote]
  spartanatlas doctor

Help for one command, with each of its options: spartanatlas help <command>   (or: spartanatlas <command> --help)

Narrow render, explore, report, document, export, search and findings to part of an inventory:
  --account <id-or-name>   --group <name>   --resource <id-or-name>   --tag name=value (repeatable)

render    Draw interactive Archify diagrams, one per group, with an index,
          the explorer, the executive summary, the network topology and, when the
          inventory has findings or role assignments, security and governance.
          Resources with a reported security finding or a potential exposure are
          marked on the diagrams; --no-findings-on-diagram leaves the markers out.
          Groups are laid out several at a time: --jobs <n> sets how many (default: one
          core left free, at most 8; 1 = one after the other). The files are the same.
          It also writes the atlas diagrams: interactive pages for the whole
          environment, the hierarchy with access, each account, the network, identity,
          security, dependencies, links across boundaries, and resources by region and
          by category. --app-tag or --app-pattern add one per application, --compare
          marks what changed since an earlier inventory, --layout keeps positions you
          moved and saved, --diagram-template chooses types, detail, overlays and
          colours, --no-atlas leaves them out. See docs/diagrams.md.
          --no-classic leaves out the architecture diagrams instead and keeps the
          atlas diagrams, details and explorer: seconds, even for a large estate.
explore   Write the explorer on its own: search and filter every resource, trace what
          it depends on and what could be affected by it. One offline HTML file.
report    Write a report as HTML and PDF. details: every resource with key facts,
          links and all properties. summary: executive summary. governance: security
          and governance. audit: IT audit evidence, each statement with its source
          field. network: networks, subnets, peerings, gateways and public addresses.
          cost: actual or amortized cost for the period that discovery read${COST_OPTION ? ` with ${COST_OPTION}` : ''}, by
          account, group, service and resource, with the cost of
          resources that look unused as a potential saving; --cost-tag splits it by
          the values of one tag. "all" includes cost only when the inventory has it.
          PDF printing uses Chrome, Edge or Chromium if installed.
document  Write technical documentation from named sections, as HTML, Word and Markdown
          (and PDF with --format pdf or all). --profile picks a ready-made cut:
          it-admin, it-management, cloud-architect, security, auditor, executive, msp,
          consultant or full. --sections and --exclude choose sections by name,
          --template reads titles, order, intro text and layout from a JSON file,
          --compare adds what changed since an earlier inventory, --rules adds the
          findings of your own rule file (also: findings --rules). --list shows every
          section and profile. --logo, --organization, --accent and --classification
          (or "branding" in spartanatlas.config.json) put your organisation on the
          cover of every report and document, beside "Generated with SpartanAtlas".
          --rules (or "rules" in that file) also applies to report and export. When
          spartanatlas.config.json in the current folder is used without --config, one
          line on stderr says so; --no-config ignores that file.
export    Write Excel (.xlsx), CSV, editable draw.io and Visio (.vsdx) diagrams, a Word
          (.docx) document, SVG and PNG pictures of the diagrams, and structured JSON.
          PNG is written only with --format png or all, and uses Chrome, Edge or Chromium.
diff      Compare two inventories: resources added, removed and modified, property
          changes, links, role assignments and findings. Writes the change report.
snapshot  Keep a local history of inventories in a folder you choose (--store, or
          SPARTANATLAS_SNAPSHOTS, or ./snapshots): save, list, compare two of them or
          everything --since a date, a timeline of counts, a history page, export and
          import as a .zip. Nothing is deleted unless you run prune with --keep or
          --older-than, and prune only shows what would go until you add --yes.
search    List resources that match text and filters. --min-cost keeps resources that
          cost at least that much in the period (needs an inventory with cost).
trace     Show what a resource depends on and what could be affected by it, or with
          --to the chain of links between two resources.
findings  List findings: reported by the provider's own services, and potential ones
          read from configuration (exposure, unused resources, broad roles).
          --category keeps one category: cost, security, reliability, performance,
          operational-excellence.
access    Role assignments on a resource, group or account and at every scope above
          it ("inherited from ..."), with the policy assignments, exemptions and
          locks that reach it. Without a target: principal, scope and role for every
          assignment. Assigned is not effective: deny rules and conditions are not read.
graph     Write only the provider-neutral graph.
validate  Check a graph file against the SpartanAtlas graph rules.
run       Unattended: from one inventory (or the newest in a folder) write the diagrams,
          reports and exports that spartanatlas.config.json asks for, save a snapshot,
          compare it with the previous one and leave a summary (run.json). Never runs
          discovery or signs in. Exit codes and the log format: docs/automation.md.
config    Create, show and check spartanatlas.config.json. It never holds credentials.
schedule  Print a crontab line, a systemd timer and a Task Scheduler command for you to
          install yourself. Nothing is installed, registered or changed.
serve     Optional local REST API: read-only (GET), on 127.0.0.1, with a random bearer
          token printed at start. Off unless you start it; Ctrl+C stops it.
doctor    Report Node, Archify and icon package status, and whether Azure discovery
          is ready (PowerShell, Az modules, a saved sign-in). Contacts nothing.

Everything reads the inventory file only. Nothing is sent anywhere. Values that look
like secrets (by property name or content) are replaced in every page, report and export.

${defaultProfile().cli.help.join('\n')}

Icons default to ${shownPath(DEFAULT_AZURE_ICONS)} when present.`;

const posix = (p) => p.split(sep).join('/');

function loadGraph(inventoryPath) {
  const abs = resolve(inventoryPath);
  if (!existsSync(abs)) fail(`Inventory not found: ${inventoryPath}`);
  const shown = shownPath(abs);
  const text = readFileSync(abs, 'utf8');
  try {
    JSON.parse(text);
  } catch (err) {
    fail(`${inventoryPath} is not valid JSON${jsonErrorPlace(err)}.`);
  }
  return normalizeAzureInventory(text, { sourcePath: shown });
}

function loadInventory(inventoryPath) {
  return JSON.parse(readFileSync(resolve(inventoryPath), 'utf8'));
}

const BRAND_PNG = join(REPO_ROOT, 'assets', 'brand', 'spartanatlas-helm.png');
const brandUri = () => (existsSync(BRAND_PNG) ? `data:image/png;base64,${readFileSync(BRAND_PNG).toString('base64')}` : null);

/** Key facts and the one-line headline for every node that has an inventory record. */
function factsFor(graph, inventory) {
  const facts = new Map();
  const headline = new Map();
  for (const [id, rec] of recordsByNode(graph, inventory)) {
    facts.set(id, keyFacts(rec, profileOf(graph)));
    const h = headlineFact(rec, profileOf(graph));
    if (h) headline.set(id, h);
  }
  return { facts, headline };
}

function fail(message, code = 1) {
  process.stderr.write(`spartanatlas: ${message}\n`);
  process.exit(code);
}

async function render(positionals, values) {
  const [inventoryPath] = positionals;
  if (!inventoryPath) fail('render needs an inventory file.\n\n' + USAGE);
  const selection = commands.selectionOf(values, { fail });
  if (!values['no-atlas']) readDiagramOptions(values, fail);
  // --no-classic: leave out the architecture diagrams (seconds each, one per group); the atlas views take their place.
  const noClassic = Boolean(values['no-classic']);
  if (noClassic && values['no-atlas']) fail('--no-classic and --no-atlas together leave no diagram to write. Give one of them, or neither.');
  const split = readSplit(values.split, fail);
  const jobs = readJobs(values.jobs, fail);
  const whole = loadGraph(inventoryPath);
  const picked = selectGraphOrFail(whole, selection);
  const graph = picked;
  if (graph.nodes.length === 0) {
    const emptyProfile = profileOf(graph);
    const empty = emptyProfile.inventory.scopeParts(graph.sources[0].scope ?? {});
    const where = [empty.group && `${emptyProfile.terms.group} ${empty.group}`, empty.accountId && `${emptyProfile.terms.account} ${empty.accountId}`].filter(Boolean).join(' in ') || 'the selected scope';
    fail(`${inventoryPath} lists no resources for ${where}, so there is nothing to draw.\n` +
      emptyProfile.text.emptyScopeHint + (resourceListIncomplete(whole) ? `\n${NOT_NONE}` : ''), 3);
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

  const inventory = loadInventory(inventoryPath);
  const { facts, headline } = factsFor(graph, inventory);
  const profile = profileOf(graph);
  const t = profile.terms;
  const scope = profile.inventory.scopeParts(graph.sources[0].scope ?? {});
  const fixture = graph.sources[0].kind === 'fixture';
  const generator = `SpartanAtlas ${pkg.version}`;
  const subtitle = fixture
    ? 'Fictional sample. Select a resource to see the field behind each link.'
    : `${t.method}. Select a resource to see the field behind each link.`;
  writeJsonFile(`${stem}.graph.json`, graph);
  const drawn = graph.groups.filter((g) => g.members.length > 0);
  const extras = (dir, prefix, backLink, hrefs) => writeExtraPages({ graph, inventory, inventoryPath, dir, prefix, backLink, generator, headline, ...hrefs });
  // The atlas diagrams (docs/diagrams.md): our own interactive pages beside the architecture diagrams.
  const iconFor = icons ? (type) => { const rel = profile.icons.iconOf(type); return rel ? icons.lookup(rel) : null; } : null;
  const atlas = (dir, prefix, backLink, hrefs) => (values['no-atlas'] ? { cards: [], groupHref: new Map(), lines: [] } : writeAtlasDiagrams({ graph, fullGraph: whole, inventory, dir, prefix, backLink, values, ctx, headline, facts, iconFor, relationText: profile.relationshipText, direction: commands.EXPLORER_DIRECTION, nonTransitive: commands.NON_TRANSITIVE, ...hrefs }));

  // One resource group: one diagram, as before.
  if (drawn.length <= 1 && graph.groups.length <= 1) {
    const title = values.title ?? `${t.titlePrefix}: ${scope.group ?? graph.groups[0]?.name ?? scope.accountId ?? 'inventory'}`;
    const details = `${basename(stem)}.details.html`;
    writeFileSync(join(dirname(htmlPath), details), detailsPage({
      graph, inventory, title: `${title}: resource details`, subtitle: 'Every resource, its key facts, its links and all of its properties.',
      hrefFor: () => basename(htmlPath), backLink: { href: basename(htmlPath), label: 'Diagram' }, generator, iconDataUri: brandUri(),
    }));
    let r;
    try {
      if (noClassic) throw NOT_ATTEMPTED;
      [r] = await inOrder([graph], 1, (g, signal) => renderDiagram(g, { signal, htmlPath, title, subtitle, icons, iconNote, facts, headline, detailsHref: (n) => `${details}#${resourceAnchor(n)}` }), { abandon: () => rmSync(htmlPath, { force: true }) });
    } catch (err) {
      // The layout engine refused the only diagram. With the atlas diagrams there is still
      // something to open: an index in its place, saying so. Without them there is nothing.
      if (err !== NOT_ATTEMPTED && (!LAYOUT_REJECTED.has(err.code) || values['no-atlas'])) throw err;
      const left = err === NOT_ATTEMPTED;
      rmSync(htmlPath, { force: true });
      const only = graph.groups[0];
      const name = only?.name ?? scope.group ?? 'inventory';
      const atlasFile = only ? `${basename(stem)}.atlas.html` : `${basename(stem)}.atlas-overview.html`;
      const index = { href: basename(htmlPath), label: 'Index' };
      const hrefs = { diagramHref: () => atlasFile, detailsHref: (n) => `${details}#${resourceAnchor(n)}` };
      writeFileSync(join(dirname(htmlPath), details), detailsPage({
        graph, inventory, title: `${title}: resource details`, subtitle: 'Every resource, its key facts, its links and all of its properties.',
        hrefFor: () => atlasFile, backLink: index, generator, iconDataUri: brandUri(),
      }));
      const pages = extras(dirname(htmlPath), `${basename(stem)}.`, index, hrefs);
      const diagrams = atlas(dirname(htmlPath), `${basename(stem)}.`, index, { ...hrefs, groupDetailsHref: hrefs.detailsHref, groupDir: dirname(htmlPath), groupPages: graph.groups.slice(0, 1).map((group) => ({ group, slug: basename(stem), noDiagram: true })) });
      const codes = reasonCodes(err.message);
      const resolved = graph.nodes.filter((n) => n.status === 'resolved').length;
      const counts = splitByGroup(graph)[0]?.counts ?? { resources: resolved, links: graph.edges.length, crossGroupLinks: 0, unresolved: graph.nodes.length - resolved, inferred: graph.edges.filter((e) => e.derivation === 'inferred').length, ...(graph.findings ? { findings: graph.findings.length } : {}) };
      writeFileSync(htmlPath, indexPage({
        profile, title, subtitle: `${fixture ? 'Fictional sample.' : `${t.method}.`}${commands.partialResourcesNote(graph)}`,
        groups: [left ? { name, href: atlasFile, atlasHref: atlasFile, detailsHref: details, counts } : { name, notDrawn: { codes }, atlasHref: atlasFile, detailsHref: details, counts }],
        pages, diagrams: diagrams.cards,
        totals: { ...resourceCounts(graph), links: graph.edges.length, groups: graph.groups.length, groupNote: groupNote(graph) },
        iconDataUri: brandUri(), generator, detailsHref: details,
      }));
      if (!left) process.stderr.write(`warning: the architecture diagram of ${only ? `${t.group} ${name}` : name} could not be laid out (${codes.join(', ') || err.code}); the rest is written\n`);
      process.stdout.write([
        `Wrote ${shownPath(htmlPath)} (an index: the architecture diagram ${left ? 'was left out, --no-classic' : 'could not be laid out'})`,
        `  atlas view: ${shownPath(join(dirname(htmlPath), atlasFile))}`,
        `  details: ${shownPath(join(dirname(htmlPath), details))}`,
        `  also: ${pages.map((p) => p.href).join(', ')}`,
        ...diagrams.lines.map((l) => `  ${l}`),
        `  ${summaryLine(graph)}`,
        `  graph: ${shownPath(stem)}.graph.json`,
        '',
      ].join('\n'));
      return;
    }
    const pages = extras(dirname(htmlPath), `${basename(stem)}.`, { href: basename(htmlPath), label: 'Diagram' }, { diagramHref: () => basename(htmlPath), detailsHref: (n) => `${details}#${resourceAnchor(n)}` });
    const diagrams = atlas(dirname(htmlPath), `${basename(stem)}.`, { href: basename(htmlPath), label: 'Diagram' }, { diagramHref: () => basename(htmlPath), detailsHref: (n) => `${details}#${resourceAnchor(n)}`, groupDetailsHref: (n) => `${details}#${resourceAnchor(n)}`, groupDir: dirname(htmlPath), groupPages: graph.groups.slice(0, 1).map((group) => ({ group, slug: basename(stem) })) });
    process.stdout.write([
      `Wrote ${shownPath(htmlPath)}`,
      `  details: ${shownPath(join(dirname(htmlPath), details))}`,
      `  also: ${pages.map((p) => p.href).join(', ')}`,
      ...diagrams.lines.map((l) => `  ${l}`),
      `  ${summaryLine(graph)}`,
      ...(r.layout !== 'full' ? [`  compact layout, to stay readable: ${r.layout}`] : []),
      `  icons: ${r.replaced} official, ${r.missing.length} shown as type labels${r.missing.length ? ` (${r.missing.join(', ')})` : ''}`,
      `  graph: ${shownPath(stem)}.graph.json`,
      '',
    ].join('\n'));
    return;
  }

  // Several resource groups (a whole subscription): one diagram per group and an
  // index page. One diagram of everything would be too small to read.
  const groupDir = join(dirname(htmlPath), 'groups');
  mkdirSync(groupDir, { recursive: true });
  const indexName = basename(htmlPath);
  const accounts = new Set(graph.groups.map((g) => g.account).filter(Boolean));
  const accountsLabel = accounts.size > 1 ? `${accounts.size} ${t.accounts}` : (scope.accountName ?? scope.accountId ?? 'inventory');
  const parts = splitByGroup(graph);
  let replaced = 0;
  const compacted = [];
  const skipped = [];
  const leftOut = []; // --no-classic: not attempted, so nothing to report as refused
  const missingTypes = new Set();
  // Looked up by group id: two subscriptions can each have a group with the same name.
  const slugById = new Map(parts.map((p) => [p.group.id, p.slug]));
  const groupOf = groupOfNode(graph);
  const slugOf = { has: (n) => slugById.has(groupOf(n)), get: (n) => slugById.get(groupOf(n)) };
  // Groups are laid out a few at a time (--jobs); what is written and printed is the same as one at a time.
  const outcomes = await inOrder(parts, jobs, async (part, signal) => {
    const page = join(groupDir, `${part.slug}.html`);
    // Not asked for: nothing is laid out, and the group's details page is written below with its atlas view as the way back.
    if (noClassic) return { left: true };
    writeFileSync(join(groupDir, `${part.slug}.details.html`), detailsPage({
      graph: part.graph, inventory, title: `${t.Group} ${part.group.name}: resource details`,
      subtitle: 'Every resource in this group, its key facts, its links and all of its properties.',
      hrefFor: () => `${part.slug}.html`, backLink: { href: `${part.slug}.html`, label: 'Diagram' }, generator, iconDataUri: brandUri(),
    }));
    try {
      return await renderDiagram(part.graph, {
        signal,
        facts,
        headline,
        // A neighbour from another group links to that group's details page.
        detailsHref: (n) => (slugOf.has(n) ? `${slugOf.get(n)}.details.html#${resourceAnchor(n)}` : null),
        htmlPath: page,
        title: values.title ? `${values.title}: ${part.group.name}` : `${t.titlePrefix}: ${part.group.name}`,
        subtitle,
        icons,
        iconNote,
        backLink: { href: `../${indexName}`, label: `All ${t.groups}` },
      });
    } catch (err) {
      // The layout engine rejected this group after every fallback. That costs this one
      // page, not the render: the group keeps its details page and its atlas view.
      if (!LAYOUT_REJECTED.has(err.code)) throw err;
      rmSync(page, { force: true });
      return { refused: err };
    }
  }, { abandon: (part) => { for (const ext of ['html', 'details.html', 'graph.json', 'archify.json']) rmSync(join(groupDir, `${part.slug}.${ext}`), { force: true }); } });
  for (const [i, part] of parts.entries()) {
    const r = outcomes[i];
    if (r.left) { leftOut.push({ slug: part.slug }); continue; }
    if (r.refused) {
      const err = r.refused;
      skipped.push({ id: part.group.id, name: part.group.name, slug: part.slug, codes: reasonCodes(err.message), error: err });
      process.stderr.write(`warning: the architecture diagram of ${t.group} ${part.group.name} could not be laid out (${reasonCodes(err.message).join(', ') || err.code}); the rest is written\n`);
      continue;
    }
    replaced += r.replaced;
    for (const m of r.missingTypes) missingTypes.add(m);
    if (r.layout !== 'full') compacted.push(`${part.group.name} (${r.layout})`);
  }
  // A group without an architecture diagram is reached through its atlas view instead.
  const noDiagram = new Set([...skipped, ...leftOut].map((k) => k.slug));
  // The atlas views are written for the first PAGE_LIMITS.groups groups, in the order of `parts`: a group past that has no atlas view to link to.
  const hasAtlasView = new Set(values['no-atlas'] ? [] : parts.slice(0, PAGE_LIMITS.groups).map((p) => p.slug));
  const diagramOf = (n) => (!slugOf.has(n) ? null : noDiagram.has(slugOf.get(n)) ? (hasAtlasView.has(slugOf.get(n)) ? `groups/${slugOf.get(n)}.atlas.html` : null) : `groups/${slugOf.get(n)}.html`);
  const partBySlug = new Map(parts.map((p) => [p.slug, p]));
  for (const k of [...skipped, ...leftOut]) {
    const part = partBySlug.get(k.slug);
    const instead = !hasAtlasView.has(k.slug) ? { href: `../${indexName}`, label: `All ${t.groups}` } : { href: `${k.slug}.atlas.html`, label: 'Atlas view' };
    writeFileSync(join(groupDir, `${k.slug}.details.html`), detailsPage({
      graph: part.graph, inventory, title: `${t.Group} ${part.group.name}: resource details`,
      subtitle: 'Every resource in this group, its key facts, its links and all of its properties.',
      hrefFor: () => (hasAtlasView.has(k.slug) ? instead.href : null), backLink: instead, generator, iconDataUri: brandUri(),
    }));
  }
  // Every resource on one page, unless that page would be too large to open: then it lists the groups and links to their pages.
  const decision = splitDecision(graph, split);
  if (decision.split) writeFileSync(join(dirname(htmlPath), 'details.html'), splitIndexPage({
    graph, parts, hrefOf: (p) => `groups/${p.slug}.details.html`, title: `${values.title ?? `${t.titlePrefix}: ${accountsLabel}`}: resource details`,
    subtitle: `Every resource in every ${t.group}, its key facts, its links and all of its properties, one page per ${t.group}.`,
    reason: decision.reason, backLink: { href: indexName, label: `All ${t.groups}` }, generator, iconDataUri: brandUri(),
  }));
  else writeFileSync(join(dirname(htmlPath), 'details.html'), detailsPage({
    graph, inventory, title: `${values.title ?? `${t.titlePrefix}: ${accountsLabel}`}: resource details`,
    subtitle: `Every resource in every ${t.group}, its key facts, its links and all of its properties.`,
    hrefFor: noDiagram.size ? diagramOf : (n) => (slugOf.has(n) ? `groups/${slugOf.get(n)}.html` : null),
    backLink: { href: indexName, label: `All ${t.groups}` }, generator, iconDataUri: brandUri(),
  }));
  const back = { href: indexName, label: `All ${t.groups}` };
  const pages = extras(dirname(htmlPath), '', back, {
    diagramHref: noDiagram.size ? diagramOf : (n) => (slugOf.has(n) ? `groups/${slugOf.get(n)}.html` : null),
    detailsHref: (n) => (slugOf.has(n) ? `groups/${slugOf.get(n)}.details.html#${resourceAnchor(n)}` : null),
  });
  const diagrams = atlas(dirname(htmlPath), '', back, {
    diagramHref: noDiagram.size ? diagramOf : (n) => (slugOf.has(n) ? `groups/${slugOf.get(n)}.html` : null),
    detailsHref: (n) => (slugOf.has(n) ? `groups/${slugOf.get(n)}.details.html#${resourceAnchor(n)}` : null),
    groupDetailsHref: (n) => (slugOf.has(n) ? `${slugOf.get(n)}.details.html#${resourceAnchor(n)}` : null),
    groupDir, groupPages: parts.map((p) => ({ group: p.group, slug: p.slug, noDiagram: noDiagram.has(p.slug) })),
  });
  // Nothing at all to open: every group was rejected and the atlas diagrams were left out.
  if (skipped.length === parts.length && parts.length > 0 && diagrams.cards.length === 0) throw skipped[0].error;
  const subName = (g) => (accounts.size > 1 && g.account ? accountName(graph, g.account) : undefined);
  const refusedCodes = new Map(skipped.map((k) => [k.slug, k.codes]));
  const zero = { resources: 0, links: 0, crossGroupLinks: 0, unresolved: 0, inferred: 0, ...(graph.findings ? { findings: 0 } : {}) };
  writeFileSync(htmlPath, indexPage({
    profile,
    title: values.title ?? `${t.titlePrefix}: ${accountsLabel}`,
    subtitle: `${fixture ? 'Fictional sample.' : `${t.method}.`}${commands.partialResourcesNote(graph)}`,
    groups: [
      ...parts.map((p) => ({ name: p.group.name, account: subName(p.group), ...(refusedCodes.has(p.slug) ? { notDrawn: { codes: refusedCodes.get(p.slug) } } : {}), href: !noDiagram.has(p.slug) ? `groups/${p.slug}.html` : refusedCodes.has(p.slug) ? undefined : diagrams.groupHref.has(p.group.id) ? `groups/${diagrams.groupHref.get(p.group.id)}` : `groups/${p.slug}.details.html`, detailsHref: `groups/${p.slug}.details.html`, atlasHref: diagrams.groupHref.has(p.group.id) ? `groups/${diagrams.groupHref.get(p.group.id)}` : undefined, counts: p.counts })),
      ...emptyGroups(graph).map((g) => ({ name: g.name, account: subName(g), counts: zero })),
    ],
    pages,
    diagrams: diagrams.cards,
    totals: { ...resourceCounts(graph), links: graph.edges.length, groups: graph.groups.length, groupNote: groupNote(graph) },
    iconDataUri: brandUri(),
    generator,
    detailsHref: 'details.html',
  }));
  process.stdout.write([
    noClassic ? `Wrote ${shownPath(htmlPath)} and the pages of ${parts.length} ${t.groups} in ${shownPath(groupDir)}/ (architecture diagrams left out: --no-classic)` : `Wrote ${shownPath(htmlPath)} and ${parts.length - skipped.length} ${t.group} diagrams in ${shownPath(groupDir)}/`,
    ...(skipped.length ? [`  ${skipped.length} of ${parts.length} architecture diagrams could not be laid out and were skipped: ${skipped.map((k) => k.name).join(', ')}.${values['no-atlas'] ? '' : ' Their atlas views were written.'}`] : []),
    decision.split ? `  details: ${shownPath(join(dirname(htmlPath), 'details.html'))} (an index) and one page per group: ${decision.reason}` : `  details: ${shownPath(join(dirname(htmlPath), 'details.html'))} (all resources) and one per group`,
    `  also: ${pages.map((p) => p.href).join(', ')}`,
    ...diagrams.lines.map((l) => `  ${l}`),
    `  ${summaryLine(graph)}`,
    ...(compacted.length ? [`  compact layout, to stay readable: ${compacted.join(', ')}`] : []),
    ...(noClassic ? [] : [`  icons: ${replaced} official across all diagrams; types without an icon: ${missingTypes.size ? [...missingTypes].sort().join(', ') : 'none'}`]),
    `  graph: ${shownPath(stem)}.graph.json`,
    '',
  ].join('\n'));
}

function selectGraphOrFail(graph, selection) {
  if (!selection.resource && !selection.group && !selection.account && !selection.tags) return graph;
  const { graph: narrowed, problems } = commands.selectGraphFor(graph, selection);
  if (problems.length) fail(problems.join('\n'), 3);
  return narrowed;
}

/**
 * The pages that sit beside the diagrams: the explorer, the executive summary and,
 * when the inventory carries findings or role assignments, security and governance.
 * Returns the cards for the index page.
 */
function writeExtraPages({ graph, inventory, inventoryPath, dir, prefix, backLink, generator, headline, diagramHref, detailsHref }) {
  const pages = [];
  const where = commands.scopeLabel(inventory);
  writeFileSync(join(dir, `${prefix}explore.html`), explorerPage({
    graph, title: `Explore: ${where}`, subtitle: 'Search and filter every resource, then trace what it depends on and what could be affected by it.',
    relationText: profileOf(graph).relationshipText, direction: commands.EXPLORER_DIRECTION, nonTransitive: commands.NON_TRANSITIVE, headline, diagramHref, detailsHref, backLink, generator, iconDataUri: brandUri(),
  }));
  pages.push({ href: `${prefix}explore.html`, label: 'Explore', text: 'Search, filter and trace dependencies and possible impact.' });
  writeFileSync(join(dir, `${prefix}summary.html`), commands.reportHtml(ctx, 'summary', { graph, inventory, inventoryPath, backLink, where }));
  pages.push({ href: `${prefix}summary.html`, label: 'Executive summary', text: 'What exists, how it is connected, what stands out.' });
  if (graph.nodes.some((n) => /\/virtualnetworks$/i.test(n.type) && n.status === 'resolved')) {
    writeFileSync(join(dir, `${prefix}network.html`), networkPage({ graph, inventory, generator, iconDataUri: brandUri(), backLink, detailsHref }));
    pages.push({ href: `${prefix}network.html`, label: 'Network topology', text: 'Networks, subnets, peerings, gateways, routes and public addresses.' });
  }
  if ((graph.findings ?? []).length || (graph.permissions ?? []).length) {
    writeFileSync(join(dir, `${prefix}governance.html`), commands.reportHtml(ctx, 'governance', { graph, inventory, inventoryPath, backLink, where }));
    pages.push({ href: `${prefix}governance.html`, label: 'Security and governance', text: `${(graph.findings ?? []).length} findings, ${(graph.permissions ?? []).length} role assignments.` });
  }
  // Cost: only when discovery read it (-Cost). No card and no page otherwise.
  if (commands.hasCost(graph)) {
    writeFileSync(join(dir, `${prefix}cost.html`), commands.reportHtml(ctx, 'cost', { graph, inventory, inventoryPath, backLink, where }));
    pages.push({ href: `${prefix}cost.html`, label: 'Cost', text: commands.costCardText(graph) });
  }
  return pages;
}

function summaryLine(graph) {
  const unresolved = graph.nodes.filter((n) => n.status === 'unresolved').length;
  const inferred = graph.edges.filter((e) => e.derivation === 'inferred').length;
  const found = graph.findings?.length ? `; ${graph.findings.length} findings` : '';
  return `${resourceCountText(graph)}, ${graph.edges.length} links, ${groupCountText(graph, `${profileOf(graph).terms.group}(s)`)}; ${unresolved} unresolved, ${inferred} inferred${found}`;
}

// Layouts to try, in order, when Archify finds a diagram too wide or its text too
// small to read: first without the fact under each type, then also with shorter
// arrow labels. The facts and full field names stay in the passport, the Explain
// text and the details page.
const LAYOUTS = [
  { name: 'full', headline: true, compact: false },
  { name: 'no headline facts', headline: false, compact: false },
  { name: 'compact arrow labels', headline: false, compact: true },
  // Last resort: leave out resources from other groups. Their links are still
  // listed in each resource's passport and on the details pages.
  { name: 'own resources only, links to other groups listed in details', headline: false, compact: true, ownOnly: true },
];

/** The graph without resolved nodes from other groups, and without their links. */
function ownResourcesOnly(graph) {
  if (graph.groups.length === 0) return graph;
  const members = new Set(graph.groups.flatMap((g) => g.members));
  const keep = new Set(graph.nodes.filter((n) => n.status !== 'resolved' || members.has(n.id)).map((n) => n.id));
  return { ...graph, nodes: graph.nodes.filter((n) => keep.has(n.id)), edges: graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
}
// What the layout engine can refuse one diagram for. A missing engine is not one of them: that stops the run.
/** --no-classic: the architecture diagram was not asked for. Handled where a refused diagram is, without the words of a refusal. */
const NOT_ATTEMPTED = Object.assign(new Error('The architecture diagram was not asked for.'), { code: 'SA_NO_CLASSIC' });
const LAYOUT_REJECTED = new Set(['SPARTANATLAS_ARCHIFY_INVALID', 'SPARTANATLAS_ARCHIFY_FAILED', 'SPARTANATLAS_ARCHIFY_CHECK_FAILED']);
/** The engine's reason codes in a rejection message, each once, at most eight. */
function reasonCodes(message) {
  const found = new Set();
  for (const m of String(message).matchAll(/"code":\s*"([a-z0-9-]+\/[a-z0-9-]+)"|\[([a-z0-9-]+\/[a-z0-9-]+)\]/g)) found.add(m[1] ?? m[2]);
  return [...found].sort().slice(0, 8);
}
const READABILITY = /composition\/desktop-readability|composition\/label-route-clearance|architecture\/component-label-overflow|label-overflow/;

/** Render one graph to one Archify diagram, falling back to more compact layouts. Returns icon counts. */
async function renderDiagram(graph, opts) {
  let lastErr;
  for (const layout of LAYOUTS) {
    try {
      const r = await renderDiagramOnce(layout.ownOnly ? ownResourcesOnly(graph) : graph, { ...opts, headline: layout.headline ? opts.headline : null, compact: layout.compact });
      return { ...r, layout: layout.name };
    } catch (err) {
      if (!READABILITY.test(err.message)) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

async function renderDiagramOnce(graph, { htmlPath, title, subtitle, icons, iconNote, backLink, facts, headline, detailsHref, compact, signal }) {
  const stem = htmlPath.replace(/\.html$/i, '');
  // Security markers: on unless --no-findings-on-diagram. No findings, no change.
  const markers = FINDINGS_ON_DIAGRAM ? diagramMarkers(graph) : new Map();
  const { ir, ids } = graphToArchify(graph, { output: basename(htmlPath), title, subtitle, iconNote, facts, headline, detailsHref, compact, markers });
  const marked = graph.nodes.filter((n) => markers.has(n.id));
  const iconsByComponent = new Map();
  const missing = [];
  const missingTypes = new Set();
  for (const n of graph.nodes) {
    const rel = profileOf(graph).icons.iconOf(n.type);
    const svg = rel && icons ? icons.lookup(rel) : null;
    if (svg) iconsByComponent.set(ids.get(n.id), { svg, title: n.typeLabel });
    else { missing.push(`${n.name} (${n.typeLabel})`); missingTypes.add(n.typeLabel); }
  }
  if (backLink) writeFileSync(`${stem}.graph.json`, JSON.stringify(graph, null, 2) + '\n');
  writeFileSync(`${stem}.archify.json`, JSON.stringify(ir, null, 2) + '\n');
  const { replaced } = await renderWithArchify({
    signal,
    profile: profileOf(graph),
    irPath: `${stem}.archify.json`,
    htmlPath,
    iconsByComponent,
    brandPng: join(REPO_ROOT, 'assets', 'brand', 'spartanatlas-helm.png'),
    generator: `SpartanAtlas ${pkg.version} with Archify ${ARCHIFY_PIN.version}`,
    description: `${graph.nodes.length} ${profileOf(graph).terms.resources} and the source field behind each of their ${graph.edges.length} links.`,
    backLink,
    markersByComponent: new Map(marked.map((n) => [ids.get(n.id), markers.get(n.id)])),
    markerEntries: marked.map((n) => ({ name: n.name, typeLabel: n.typeLabel, href: detailsHref ? detailsHref(n) : null, marker: markers.get(n.id) })),
  });
  return { replaced: replaced.size, missing, missingTypes };
}

function graphCmd(positionals, values) {
  const [inventoryPath] = positionals;
  if (!inventoryPath) fail('graph needs an inventory file.');
  const graph = loadGraph(inventoryPath);
  // To a file the graph is written piece by piece, so its size is not limited by the longest text the engine can hold.
  if (values.out) { mkdirSync(dirname(resolve(values.out)), { recursive: true }); writeJsonFile(values.out, graph); }
  else process.stdout.write(JSON.stringify(graph, null, 2) + '\n');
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
    lines.push(`${r.ok ? 'ok  ' : 'FAIL'} Archify at ${shownPath(archifyPath())} (pinned ${ARCHIFY_PIN.tag})`);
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
    "if ($m['Az.Accounts']) { try { Import-Module Az.Accounts -ErrorAction Stop; $null = Update-AzConfig -EnableDataCollection $false -Scope Process -ErrorAction SilentlyContinue -WarningAction SilentlyContinue; $signedIn = [bool](Get-AzContext -ErrorAction SilentlyContinue) } catch { } }",
    "[pscustomobject]@{ powershell = $PSVersionTable.PSVersion.ToString(); modules = $m; signedIn = $signedIn } | ConvertTo-Json -Compress",
  ].join('; ');
  const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60000, env: childEnv() });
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

// run, config, schedule and serve are made for scripts: a command line they cannot read is exit code 2 with SA_USAGE.
const AUTOMATION_COMMANDS = AUTOMATION_COMMAND_NAMES;
const typedCommand = process.argv.slice(2).find((a) => !a.startsWith('-'));
// Names from an inventory are printed by every command: none of them can send a control sequence to the terminal.
guardTerminal();
// No command here needs a credential from the environment, except serve, which reads its token once and then removes it.
forgetSecrets({ keep: typedCommand === 'serve' ? ['SPARTANATLAS_API_TOKEN'] : [] });
const usageFail = (message) => (AUTOMATION_COMMANDS.includes(typedCommand) ? fail(`${message} [SA_USAGE]`, 2) : fail(message));
/** parseArgs, with what it cannot read said in one plain line (never a stack trace). */
function readCommandLine(config) {
  try { return parseArgs(config); } catch (err) {
    if (!String(err?.code).startsWith('ERR_PARSE_ARGS')) throw err;
    const first = String(err.message).split(/(?<=\.)\s/)[0].replace(/([^.])$/, '$1.');
    const dash = /ambiguous/.test(err.message) ? ' A value that starts with a dash is written as --name=value.' : '';
    return usageFail(`${first}${dash} Run "spartanatlas --help" for the options.`);
  }
}

const { positionals, values } = readCommandLine({ allowPositionals: true, options: parseOptions() });

const FINDINGS_ON_DIAGRAM = !values['no-findings-on-diagram'];
const ctx = { fail, loadGraph, loadInventory, brandUri, factsFor, generator: `SpartanAtlas ${pkg.version}` };
const [command, ...rest] = positionals;
// Branding (docs/documentation.md): the options, or "branding" in the configuration file. `run` hands its configuration to the commands it starts.
if (values['no-config'] && values.config) usageFail('--no-config and --config cannot be used together.');
// An option and its other name are one option: two different values cannot both be meant.
for (const [alias, neutral] of Object.entries(cliAliases())) {
  if (values[alias] !== undefined && values[neutral] !== undefined && values[alias] !== values[neutral]) usageFail(`--${neutral} and --${alias} are the same option and were given different values ("${values[neutral]}" and "${values[alias]}"). Give one of them.`);
}
// An option that the command does not use is a mistake, not something to ignore: the help of each command lists what it takes.
if (command && command !== 'help' && !values.help && !values.version) {
  const [stray] = optionsNotAccepted(command, values);
  if (stray) usageFail(`--${stray} does not apply to ${command}. Run "spartanatlas help ${command}" for its options.`);
}
/** The help of one command, or of everything; a command that does not exist is said in one line. */
const usageFor = (name) => (name === undefined ? USAGE : COMMANDS[name] ? commandHelp(name) : fail(unknownCommandText(name)));
if (values['no-config']) process.env.SPARTANATLAS_NO_CONFIG = '1';
// The file in the current folder was not asked for on the command line: say that it is used. Never for a step that `run` starts.
const implicitConfig = () => (!values.config && !process.env.SPARTANATLAS_CONFIG && !process.env.SPARTANATLAS_NO_CONFIG && existsSync(resolve(LOCAL_CONFIG_FILE)));
const configNotice = (what) => process.stderr.write(`spartanatlas: using ./${LOCAL_CONFIG_FILE} from the current folder (${what}). --no-config ignores it.\n`);
// `run`, `config` and `schedule` are about this file: reading it is what they are asked to do, and run.json names it. The steps `run` starts get it by name.
if (command === 'run' && !values['no-config']) {
  if (values.config) process.env.SPARTANATLAS_CONFIG ??= resolve(values.config);
  else if (implicitConfig()) process.env.SPARTANATLAS_CONFIG = resolve(LOCAL_CONFIG_FILE);
}
if (command && !['run', 'config', 'schedule', 'doctor', 'validate', 'graph'].includes(command)) {
  try { const used = implicitConfig() ? localConfigUse(localConfig(values)) : []; if (used.length) configNotice(used.join(' and ')); const b = brandingFromOptions(values); for (const w of b.warnings) process.stderr.write(`spartanatlas: ${w}\n`); setBranding(b.branding); } catch (err) { fail(err.message, err.code === 'SA_BRANDING' ? 2 : 1); }
}
try {
  if (values.version) process.stdout.write(`${pkg.version}\n`);
  else if (command === 'help') process.stdout.write(`${usageFor(rest[0])}\n`);
  else if (values.help || !command) process.stdout.write(`${usageFor(command)}\n`);
  else if (command === 'render') await render(rest, values);
  else if (command === 'report') commands.report(ctx, rest, values);
  else if (command === 'document') (await import('../src/cli/document.mjs')).document(ctx, rest, values);
  else if (command === 'explore') commands.explore(ctx, rest, values);
  else if (command === 'export') commands.exportCmd(ctx, rest, values);
  else if (command === 'diff') commands.diff(ctx, rest, values);
  else if (command === 'snapshot') (await import('../src/cli/snapshot.mjs')).snapshot(ctx, rest, values);
  else if (command === 'search') commands.search(ctx, rest, values);
  else if (command === 'trace') commands.trace(ctx, rest, values);
  else if (command === 'findings') commands.findings(ctx, rest, values);
  else if (command === 'access') (await import('../src/cli/access.mjs')).access(ctx, rest, values);
  else if (command === 'coverage') (await import('../src/cli/coverage.mjs')).coverage(ctx, rest, values);
  else if (command === 'graph') graphCmd(rest, values);
  else if (command === 'validate') validateCmd(rest);
  else if (['run', 'config', 'schedule', 'serve'].includes(command)) await (await import('../src/cli/automation.mjs')).main(ctx, command, rest, values);
  else if (command === 'doctor') doctor();
  else fail(unknownCommandText(command));
} catch (err) {
  fail(tooLargeMessage(err, command) ?? err.message);
}
