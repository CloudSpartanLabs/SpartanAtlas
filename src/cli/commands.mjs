// Commands that read an inventory and answer a question about it: reports,
// exports, comparison, search, tracing and findings. Everything runs locally and
// only reads the inventory file.

import { shownPath } from '../util/shown-path.mjs';
import { FINDING_KINDS } from '../graph/graph.mjs';
import { sameNamedGroupAccounts } from '../graph/filter.mjs';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { selectGraph, subgraph } from '../graph/filter.mjs';
import { listsNoResources, noResourcesLine, refusalText, NOTHING_SELECTED } from './empty-inventory.mjs';
import { resourceCountText, resourceCounts, groupCountText } from '../graph/child-records.mjs';
import { profileOf, sectionKeys, sectionOf, optionValue, optionNames } from '../providers/registry.mjs';
import { DEPENDENCY_DIRECTION, DEFAULT_DEPENDENCY_DIRECTION, NON_TRANSITIVE_KINDS, findNodes, dependenciesOf, blastRadius, crossBoundaryLinks, tracePath, accountName } from '../analysis/trace.mjs';
import { compareSnapshots } from '../analysis/diff.mjs';
import { searchResources, parseTagFilter } from '../analysis/search.mjs';
import { buildTables } from '../export/tables.mjs';
import { writeCsvSet } from '../export/csv.mjs';
import { writeXlsx } from '../export/xlsx.mjs';
import { toDrawio } from '../export/drawio.mjs';
import { EXPORT_FORMATS, DEFAULT_EXPORT_FORMATS, EXTRA_FORMATS, writeExtraFormats } from './export-formats.mjs';
import { explorerPage } from '../render/explorer-page.mjs';
import { detailsPage } from '../report/details-page.mjs';
import { summaryReport, governanceReport, changeReport, auditReport } from '../report/pages.mjs';
import { scopeText, resourcesPartial, PARTIAL_RESOURCES_TEXT } from '../report/shell.mjs';
import { networkPage } from '../report/network-page.mjs';
import { costReport } from '../report/cost-page.mjs';
import { costState, nodeCosts, nodeCostText, analyzeCosts, formatMoney, costKindText } from '../analysis/cost.mjs';
import { printToPdf } from '../report/pdf.mjs';
import { readSplit, splitDecision, writeSplitDetails, splitLine } from './details-split.mjs';
import { largeFileNote } from './size-guard.mjs';
import { applyUserRules } from './rules.mjs';

const posix = (p) => p.split(sep).join('/');
const shown = (p) => shownPath(p);
const stemOf = (inventoryPath) => basename(inventoryPath).replace(/\.json$/i, '');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const SEVERITIES = ['high', 'medium', 'low', 'info'];
const FINDING_CATEGORIES = ['cost', 'security', 'reliability', 'performance', 'operational-excellence'];
const print = (lines) => process.stdout.write((Array.isArray(lines) ? lines.join('\n') : lines) + '\n');

/** Explorer wording and dependency direction, shared by `render` and `explore`. */
export const EXPLORER_DIRECTION = { ...DEPENDENCY_DIRECTION, default: DEFAULT_DEPENDENCY_DIRECTION };

export const NON_TRANSITIVE = NON_TRANSITIVE_KINDS;

/** A --tag filter. `=value` without a name is a mistake, not "no filter". */
function tagFilterOf(ctx, given) {
  for (const raw of [given].flat().flatMap((x) => String(x).split(','))) {
    if (raw.trim() && !raw.split('=')[0].trim()) (ctx?.fail ?? ((m) => { throw new Error(m); }))(`--tag "${raw.trim()}" has no tag name. Use --tag name=value, or --tag name for any value.`);
  }
  return parseTagFilter(given);
}

/** Comma-separated words of an option, each of which must be one of `known`. Exits with the list when one is not. */
function checkWords(ctx, option, given, known) {
  const words = String(given).split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  const bad = words.filter((w) => !known.includes(w));
  if (bad.length) ctx.fail(`${option} "${bad.join(', ')}" is not known. Use: ${known.join(', ')}.`);
  return words;
}

/** The selection options every command accepts. */
export function selectionOf(values, ctx) {
  const tags = values.tag?.length ? tagFilterOf(ctx, values.tag) : null;
  return { resource: values.resource, group: optionValue(values, 'group'), account: optionValue(values, 'account'), tags: tags && Object.keys(tags).length ? tags : null };
}
export const selectGraphFor = (graph, selection) => selectGraph(graph, selection);
/**
 * For a command that does not narrow an inventory: refuse the selection options
 * rather than accept them and print everything as if they had applied.
 * @param instead  what to do instead, one sentence
 */
export function refuseSelection(ctx, values, command, instead) {
  const given = [values.resource && '--resource', optionValue(values, 'group') && '--group', optionValue(values, 'account') && '--account', values.tag?.length && '--tag'].filter(Boolean);
  if (given.length) ctx.fail(`${command} does not narrow an inventory, so ${given.join(', ')} ${given.length === 1 ? 'does' : 'do'} not apply (the option may have been given under another name). ${instead}`);
}
export const scopeLabel = (inventory) => scopeText(inventory);
/** ' The resource list is partial: ...' for the index page, or '' when resources were read in full. */
export const partialResourcesNote = (graph) => (resourcesPartial(graph) ? ` ${PARTIAL_RESOURCES_TEXT}` : '');
const hasSelection = (s) => Boolean(s.resource || s.group || s.account || s.tags);
function selectionSuffix(s) {
  return [s.account && slug(s.account), s.group && slug(s.group), s.resource && slug(String(s.resource).split('/').pop()), s.tags && 'tagged'].filter(Boolean).join('-');
}
function selectionText(s, profile) {
  const t = profileOf(profile).terms;
  // A group name alone can name a group in each of several accounts: all of them are selected, so all of them are named.
  const shared = s.group && !s.account && Array.isArray(profile?.nodes) ? sameNamedGroupAccounts(profile, s.group) : [];
  return [s.account && `${t.account} ${s.account}`, s.group && `${t.group} ${s.group}${shared.length > 1 ? ` in ${shared.length} ${t.accounts} (${shared.join(', ')})` : ''}`, s.resource && `resource ${String(s.resource).split('/').pop()}`, s.tags && `tags ${Object.entries(s.tags).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(', ')}`].filter(Boolean).join(', ');
}

/** Load an inventory and narrow it to the selection. Exits with a clear message when the selection matches nothing. */
/** The commands whose output lists findings: `--rules`, or `rules` in the configuration file, applies to them. */
export const RULE_COMMANDS = ['findings', 'document', 'report', 'export'];

/** Commands that write files refuse an inventory, or a selection, without resources; commands that list answer with a line. */
const OUTPUT_COMMANDS = ['report', 'document', 'export', 'explore'];
const QUERY_COMMANDS = ['findings', 'search'];
/** The line about an empty inventory or selection: on the output in text mode, on the error stream when the output is JSON. */
function emptyNote(loaded, values) {
  const line = listsNoResources(loaded.full) ? noResourcesLine(loaded.full) : loaded.nothingSelected ? NOTHING_SELECTED : null;
  if (line && values.json) process.stderr.write(`spartanatlas: ${line}\n`);
  return line && !values.json ? [line] : [];
}

export function load(ctx, inventoryPath, values, what) {
  if (!inventoryPath) ctx.fail(`${what} needs an inventory file.`);
  const full = ctx.loadGraph(inventoryPath);
  const inventory = ctx.loadInventory(inventoryPath);
  // One rule for an inventory without resources (./empty-inventory.mjs): a command that writes output refuses it.
  if (listsNoResources(full) && OUTPUT_COMMANDS.includes(what)) ctx.fail(refusalText(inventoryPath, full, what), 3);
  const selection = selectionOf(values, ctx);
  let { graph, problems } = selectGraph(full, selection);
  // The same rule for a selection that holds no resource: nothing to write is exit 3, nothing to list is an answer.
  const nothingSelected = !listsNoResources(full) && QUERY_COMMANDS.includes(what) && problems.length === 1 && problems[0] === NOTHING_SELECTED;
  if (nothingSelected) { graph = subgraph(full, () => false); problems = []; }
  if (problems.length) ctx.fail(problems.join('\n'), 3);
  const loaded = { graph, full, inventory, selection, selected: hasSelection(selection), nothingSelected };
  // Your own rules (docs/documentation.md): their findings join the graph here, before any analysis, for the commands that list findings.
  return RULE_COMMANDS.includes(what) ? applyUserRules(ctx, loaded, values, { quiet: what === 'document' }) : loaded;
}

function writePdf(htmlPath, pdfPath, htmlOnly, lines) {
  lines.push(`Wrote ${shown(htmlPath)}`);
  if (htmlOnly) return true;
  try {
    printToPdf(htmlPath, pdfPath);
    lines.push(`Wrote ${shown(pdfPath)}`);
    return true;
  } catch (err) {
    lines.push(`PDF not written: ${err.message}`);
    return false;
  }
}

export const REPORT_TYPES = ['details', 'summary', 'governance', 'audit', 'network', 'cost'];
/** Does the graph carry cost amounts to report? `--type all` and `render` include the cost report only then. */
export const hasCost = (graph) => costState(graph).available;
/** One line for the index card: the total per currency and the period. */
export function costCardText(graph) {
  const t = profileOf(graph).terms;
  const cost = analyzeCosts(graph);
  const totals = cost.totals.map((t) => formatMoney(t.amount, t.currency)).join(' and ') || (cost.narrowed ? 'No cost row for the selection' : 'No cost reported');
  return `${totals} ${cost.kindText.toLowerCase()} for ${cost.period.text}: by ${t.account}, ${t.group}, service and resource.`;
}

/** The HTML of one report type for a graph. */
export function reportHtml(ctx, type, { graph, inventory, inventoryPath, title, backLink, where, costTag }) {
  const generator = ctx.generator;
  const iconDataUri = ctx.brandUri();
  const t = profileOf(graph).terms;
  const sample = inventory.source === 'fixture' ? 'Fictional sample. ' : '';
  if (type === 'summary') return summaryReport({ graph, inventory, cross: crossBoundaryLinks(graph), title: title ?? `Executive summary: ${where}`, generator, iconDataUri, backLink });
  if (type === 'governance') return governanceReport({ graph, inventory, title: title ?? `Security and governance: ${where}`, generator, iconDataUri, backLink });
  if (type === 'network') return networkPage({ graph, inventory, title: title ?? `Network topology: ${where}`, generator, iconDataUri, backLink });
  if (type === 'cost') return costReport({ graph, inventory, title: title ?? `Cost report: ${where}`, generator, iconDataUri, backLink, tag: costTag });
  if (type === 'audit') {
    const sha = createHash('sha256').update(readFileSync(resolve(inventoryPath))).digest('hex');
    return auditReport({ graph, inventory, title: title ?? `IT audit evidence: ${where}`, generator, iconDataUri, backLink, inventoryPath: basename(inventoryPath), inventorySha256: sha });
  }
  return detailsPage({
    graph, inventory, title: title ?? `${t.resourceReport}: ${where}`,
    subtitle: `${sample}${t.method}: key facts, links and all properties of every resource in scope.`,
    generator, iconDataUri, backLink,
  });
}

/** The split details report: index, one page per group, and their PDFs unless only HTML was asked for. */
function writeSplitReport(ctx, { graph, inventory, htmlPath, pdfPath, title, decision, htmlOnly, lines }) {
  const inventorySample = inventory.source === 'fixture' ? 'Fictional sample. ' : '';
  const t = profileOf(graph).terms;
  const written = writeSplitDetails({
    graph, inventory, indexPath: htmlPath, title, reason: decision.reason,
    subtitle: `${inventorySample}${t.method}: key facts, links and all properties of every resource in scope, one page per ${t.group}.`,
    generator: ctx.generator, iconDataUri: ctx.brandUri(),
  });
  lines.push(`Wrote ${shown(htmlPath)} and ${written.pages.length} pages in ${shown(written.dir)}/`);
  lines.push(splitLine(graph, decision, written.pages.length));
  if (htmlOnly) return true;
  // One PDF per page. The first failure is the answer for all of them (no browser, or it cannot print), so printing stops there.
  try {
    printToPdf(htmlPath, pdfPath);
    for (const page of written.pages) printToPdf(page.path, page.path.replace(/\.html$/i, '.pdf'));
    lines.push(`Wrote ${shown(pdfPath)} and ${written.pages.length} PDFs in ${shown(written.dir)}/`);
    return true;
  } catch (err) {
    lines.push(`PDF not written, or not for every page: ${err.message}`);
    return false;
  }
}

export function report(ctx, [inventoryPath], values) {
  const type = values.type ?? 'details';
  const split = readSplit(values.split, ctx.fail);
  if (type !== 'all' && !REPORT_TYPES.includes(type)) ctx.fail(`--type must be one of: ${REPORT_TYPES.join(', ')}, all.`);
  const { graph, inventory, selection, selected } = load(ctx, inventoryPath, values, 'report');
  // "all" includes the cost report only when the inventory has cost: a report with no amounts is noise.
  const types = type === 'all' ? REPORT_TYPES.filter((t) => t !== 'cost' || hasCost(graph)) : [type];
  if (values['cost-tag'] && !types.includes('cost')) ctx.fail('--cost-tag only applies to the cost report: use it with --type cost.');
  if (graph.nodes.length === 0) ctx.fail(`${inventoryPath} lists no resources, so there is nothing to report.`, 3);
  if (values.out && types.length > 1) ctx.fail('--out names one file, so it cannot be used with --type all. Leave it out to write every report to out/reports/.');
  const suffix = selected ? `-${selectionSuffix(selection)}` : '';
  const where = selected ? `${selectionText(selection, graph)}` : scopeText(inventory, profileOf(graph));
  const lines = [];
  let ok = true;
  for (const t of types) {
    const name = `${stemOf(inventoryPath)}${suffix}-${t === 'details' ? 'report' : `${t}-report`}`;
    const pdfPath = resolve(values.out ?? join('out', 'reports', `${name}.pdf`));
    if (!/\.pdf$/i.test(pdfPath)) ctx.fail('--out must end in .pdf');
    mkdirSync(dirname(pdfPath), { recursive: true });
    const htmlPath = pdfPath.replace(/\.pdf$/i, '.html');
    // The details of a large inventory: one page per group and an index (src/cli/details-split.mjs). Smaller ones are written as one page, as before.
    const decision = t === 'details' ? splitDecision(graph, split) : { split: false };
    if (decision.split) { ok = writeSplitReport(ctx, { graph, inventory, htmlPath, pdfPath, title: values.title ?? `${profileOf(graph).terms.resourceReport}: ${where}`, decision, htmlOnly: values['html-only'], lines }) && ok; continue; }
    writeFileSync(htmlPath, reportHtml(ctx, t, { graph, inventory, inventoryPath, title: values.title, where, costTag: values['cost-tag'] }));
    ok = writePdf(htmlPath, pdfPath, values['html-only'], lines) && ok;
    const note = largeFileNote(htmlPath, 'html');
    if (note) lines.push(note);
  }
  // Child records (parts of a resource) are counted apart, never as resources.
  // The same pair of numbers every command prints (resourceCounts); this line keeps its fixed wording "N resources in".
  const counted = resourceCounts(graph);
  const resources = `${counted.resources} resources${counted.childRecords ? ` and ${counted.childRecords} child records` : ''}`;
  lines.push(`  ${resources} in ${groupCountText(graph, `${profileOf(graph).terms.group}(s)`)}; values that look like secrets are not shown`);
  if (graph.selection?.context) lines.push(`  plus ${graph.selection.context} linked resource(s) outside the selection, shown for context`);
  if (types.includes('cost') && !hasCost(graph)) lines.push(`  cost: ${costState(graph).text} The cost report says so and shows no amounts.`);
  print(lines);
  if (!ok) process.exit(4);
}

export function exportCmd(ctx, [inventoryPath], values) {
  const formats = (values.format ?? DEFAULT_EXPORT_FORMATS.join(',')).split(',').map((f) => f.trim().toLowerCase()).flatMap((f) => (f === 'all' ? EXPORT_FORMATS : f === 'excel' ? ['xlsx'] : f === 'visio' ? ['vsdx'] : f === 'word' ? ['docx'] : [f]));
  const bad = formats.filter((f) => !EXPORT_FORMATS.includes(f));
  if (bad.length) ctx.fail(`--format must be ${EXPORT_FORMATS.join(', ')} or all (comma-separated). Not recognized: ${bad.join(', ')}.`);
  // PNG needs a local browser. Asked for by name it must succeed; as part of "all" a missing browser is only reported.
  const pngOptional = !(values.format ?? 'all').split(',').some((f) => f.trim().toLowerCase() === 'png');
  const { graph, inventory, selection, selected } = load(ctx, inventoryPath, values, 'export');
  const name = `${stemOf(inventoryPath)}${selected ? `-${selectionSuffix(selection)}` : ''}`;
  const dir = resolve(values.out ?? join('out', 'exports', name));
  mkdirSync(dir, { recursive: true });
  const title = values.title ?? `${profileOf(graph).terms.titlePrefix}: ${selected ? selectionText(selection, graph) : scopeText(inventory, profileOf(graph))}`;
  const lines = [];
  if (formats.includes('xlsx') || formats.includes('csv')) {
    const tables = buildTables(graph, inventory, { generator: ctx.generator, title });
    if (formats.includes('xlsx')) {
      const file = join(dir, `${name}.xlsx`);
      writeFileSync(file, writeXlsx(tables, { title, generator: ctx.generator }));
      lines.push(`Wrote ${shown(file)} (${tables.length} sheets: ${tables.map((t) => t.name).join(', ')})`);
    }
    if (formats.includes('csv')) {
      const files = writeCsvSet(join(dir, 'csv'), tables, { prefix: name });
      lines.push(`Wrote ${files.length} CSV files in ${shown(join(dir, 'csv'))}/`);
    }
  }
  if (formats.includes('drawio')) {
    const file = join(dir, `${name}.drawio`);
    writeFileSync(file, toDrawio(graph, { title, generator: ctx.generator, providerShapes: !values['plain-shapes'] }), 'utf8');
    lines.push(`Wrote ${shown(file)} (open with draw.io / diagrams.net; every shape and arrow is editable)`);
    const note = largeFileNote(file, 'drawio');
    if (note) lines.push(note);
  }
  const extraOk = !formats.some((f) => EXTRA_FORMATS.includes(f)) || writeExtraFormats(ctx, { formats, pngOptional, graph, inventory, name, dir, title, selectionText: selected ? selectionText(selection, graph) : null, values, lines });
  lines.push('  Values that look like secrets are not shown. The files stay on this computer.');
  print(lines);
  if (!extraOk) process.exit(4);
}

export function explore(ctx, [inventoryPath], values) {
  const { graph, inventory, selection, selected } = load(ctx, inventoryPath, values, 'explore');
  const out = resolve(values.out ?? join('out', `${stemOf(inventoryPath)}${selected ? `-${selectionSuffix(selection)}` : ''}.explore.html`));
  if (!/\.html$/i.test(out)) ctx.fail('--out must end in .html');
  mkdirSync(dirname(out), { recursive: true });
  const { headline } = ctx.factsFor(graph, inventory);
  writeFileSync(out, explorerPage({
    graph, title: values.title ?? `Explore: ${selected ? selectionText(selection, graph) : scopeText(inventory, profileOf(graph))}`,
    subtitle: 'Search and filter every resource, then trace what it depends on and what could be affected by it.',
    relationText: profileOf(graph).relationshipText, direction: EXPLORER_DIRECTION, nonTransitive: NON_TRANSITIVE_KINDS, headline, generator: ctx.generator, iconDataUri: ctx.brandUri(),
  }));
  print([`Wrote ${shown(out)}`, `  ${resourceCountText(graph)}${graph.selection?.context ? ` plus ${graph.selection.context} linked outside the selection` : ''}, ${graph.edges.length} links; open it in a browser, no server needed`]);
}

export function diff(ctx, [beforePath, afterPath], values) {
  if (!beforePath || !afterPath) ctx.fail('diff needs two inventory files: the earlier one, then the later one.');
  refuseSelection(ctx, values, 'diff', 'It compares everything in the two inventories.');
  const side = (p) => ({ graph: ctx.loadGraph(p), inventory: ctx.loadInventory(p) });
  const result = compareSnapshots({ before: side(beforePath), after: side(afterPath) });
  if (values.json) return print(JSON.stringify(result, null, 2));
  const pdfPath = resolve(values.out ?? join('out', 'reports', `${stemOf(beforePath)}-to-${stemOf(afterPath)}-change-report.pdf`));
  if (!/\.pdf$/i.test(pdfPath)) ctx.fail('--out must end in .pdf');
  mkdirSync(dirname(pdfPath), { recursive: true });
  const htmlPath = pdfPath.replace(/\.pdf$/i, '.html');
  writeFileSync(htmlPath, changeReport({ diff: result, title: values.title, generator: ctx.generator, iconDataUri: ctx.brandUri() }));
  const s = result.summary;
  const lines = [];
  const ok = writePdf(htmlPath, pdfPath, values['html-only'], lines);
  lines.push(
    s.identical ? (result.notes?.length ? '  No difference between the two inventories. Some parts were not compared; see the notes.' : '  No difference between the two inventories.') : `  resources: ${s.resources.added} added, ${s.resources.removed} removed, ${s.resources.modified} modified (${s.changes} property changes)`,
    ...(s.identical ? [] : [
      `  network / security / identity property changes: ${s.byArea.network} / ${s.byArea.security} / ${s.byArea.identity}`,
      `  links: ${s.links.added} added, ${s.links.removed} removed; role assignments: ${s.permissions.added} added, ${s.permissions.removed} removed`,
      `  findings: ${s.findings.added} new, ${s.findings.resolved} resolved`,
      ...(s.leftFilter === undefined ? [] : [`  tag filter (the same in both): ${s.leftFilter} no longer match it (deleted, or the tag was removed or changed), ${s.joinedFilter} now match it (new, or newly tagged)`]),
    ]),
    ...(result.cost?.compared ? [`  cost: ${result.cost.changes.length} resource(s) with a different cost${(result.cost.totals ?? []).length ? `; total ${result.cost.totals.map((t) => `${t.currency} ${t.before.toFixed(2)} -> ${t.after.toFixed(2)}`).join(', ')}` : ''}`] : []),
    ...(result.scopeNote ? [`  Note: ${result.scopeNote}`] : []),
    ...result.notes.map((n) => `  Note: ${n}`),
  );
  print(lines);
  if (!ok) process.exit(4);
}

const nodeLine = (graph, n) => `${n.name}  [${n.typeLabel}]  ${n.scope?.group ?? '—'}${n.scope?.account ? ` / ${accountName(graph, n.scope.account)}` : ''}`;

export function search(ctx, [inventoryPath, ...words], values) {
  const loaded = load(ctx, inventoryPath, { ...values, resource: undefined, tag: undefined, ...Object.fromEntries([...optionNames('group'), ...optionNames('account')].map((name) => [name, undefined])) }, 'search');
  const { graph } = loaded;
  const empty = emptyNote(loaded, values);
  const tags = values.tag?.length ? tagFilterOf(ctx, values.tag) : undefined;
  // A filter that names something the inventory does not have is a mistake, not an empty result.
  const wanted = { group: optionValue(values, 'group'), account: optionValue(values, 'account') };
  const problems = [];
  let only = null;
  if (values.resource) {
    const one = selectGraph(graph, { resource: values.resource });
    if (one.problems.length) problems.push(...one.problems);
    else { const want = String(values.resource).toLowerCase(); const byId = graph.nodes.filter((n) => n.status === 'resolved' && [n.nativeId, n.id].some((v) => String(v ?? '').toLowerCase() === want)); only = (byId.length ? byId : graph.nodes.filter((n) => n.status === 'resolved' && String(n.name).toLowerCase() === want))[0].id; }
  }
  // A group or an account may be given by ID here; a name goes through the same check as every other command.
  if (wanted.account && !searchResources(graph, { account: wanted.account }).length) problems.push(...selectGraph(graph, { account: wanted.account }).problems);
  if (wanted.group && !String(wanted.group).includes('/')) problems.push(...selectGraph(graph, { group: wanted.group, account: wanted.account && !problems.length ? wanted.account : undefined }).problems.filter((p) => !/^No resource matches/.test(p)));
  else if (wanted.group && !graph.groups.some((g) => [g.id, String(g.id).replace(/^[a-z][a-z0-9-]*:/, '')].includes(String(wanted.group).toLowerCase()))) problems.push(`${profileOf(graph).terms.Group} "${wanted.group}" is not in this inventory.`);
  if (values.severity) checkWords(ctx, '--severity', values.severity, SEVERITIES);
  if (problems.length) ctx.fail(problems.join('\n'), 3);
  const sharedGroup = wanted.group && !wanted.account && !String(wanted.group).includes('/') ? sameNamedGroupAccounts(graph, wanted.group) : [];
  if (sharedGroup.length > 1) process.stderr.write(`spartanatlas: ${profileOf(graph).terms.group} "${wanted.group}" exists in ${sharedGroup.length} ${profileOf(graph).terms.accounts} (${sharedGroup.join(', ')}); the results are from all of them. Add --account <id-or-name> for one.\n`);
  const hits = searchResources(graph, {
    text: words.join(' ') || undefined, type: values.kind, category: values.category, group: optionValue(values, 'group'), account: optionValue(values, 'account'),
    region: values.region, tags, status: values.unresolved ? undefined : 'resolved',
    hasFindings: values['with-findings'] ? true : undefined, severity: values.severity,
  }).filter((n) => !only || n.id === only);
  // The selection alone holds no resource: said in one line, as findings says it (./empty-inventory.mjs).
  if (!empty.length && !listsNoResources(graph) && (only || wanted.group || wanted.account || tags)
    && !searchResources(graph, { group: wanted.group, account: wanted.account, tags, status: 'resolved' }).some((n) => !only || n.id === only)) {
    if (values.json) process.stderr.write(`spartanatlas: ${NOTHING_SELECTED}\n`); else empty.push(NOTHING_SELECTED);
  }
  const costs = nodeCosts(graph);
  if (values['min-cost'] !== undefined) {
    const min = Number(values['min-cost']);
    if (!Number.isFinite(min)) ctx.fail('--min-cost must be a number, for example --min-cost 100.');
    if (!hasCost(graph)) ctx.fail(`--min-cost needs cost data. ${costState(graph).text}`, 3);
    // Each currency is checked on its own: amounts in different currencies are never added.
    for (let i = hits.length - 1; i >= 0; i--) if (!(costs.get(hits[i].id) ?? []).some((c) => c.amount >= min)) hits.splice(i, 1);
  }
  const costOf = (n) => costs.get(n.id) ?? [];
  // In JSON the list keeps its shape; the same warning goes to the error stream.
  if (values.json && values['min-cost'] !== undefined && costState(graph).partial) process.stderr.write(`spartanatlas: ${costState(graph).text} A resource whose cost was not read is not listed; that does not mean it cost less.\n`);
  if (values.json) return print(JSON.stringify(hits.map((n) => ({ id: n.nativeId ?? n.id, name: n.name, type: n.type, typeLabel: n.typeLabel, group: n.scope?.group ?? null, account: n.scope?.account ?? null, region: n.scope?.region ?? null, status: n.status, tags: n.details?.tags ?? {}, ...(values['min-cost'] !== undefined ? { cost: costOf(n).map((c) => ({ currency: c.currency, amount: c.amount })) } : {}) })), null, 2));
  print([...hits.map((n) => `${nodeLine(graph, n)}${n.status === 'unresolved' ? '  (not in inventory)' : ''}${values['min-cost'] !== undefined && costOf(n).length ? `  ${nodeCostText(costOf(n))}` : ''}\n    ${n.nativeId ?? n.id}`), ...empty, `${hits.length} resource(s) match.${values['min-cost'] !== undefined ? ` Cost is the ${costKindText(graph.costs?.kind).toLowerCase()} for ${graph.costs?.period?.from ?? '?'} to ${graph.costs?.period?.to ?? '?'}.${costState(graph).partial ? ` ${costState(graph).text} A resource whose cost was not read is not listed; that does not mean it cost less.` : ''}` : ''}`]);
}

function pickNode(ctx, graph, query, what) {
  const hits = findNodes(graph, query);
  if (!hits.length) ctx.fail(`No resource matches "${query}"${what ? ` (${what})` : ''}. Try: spartanatlas search <inventory.json> ${query}`, 3);
  if (hits.length > 1) ctx.fail(`${hits.length} resources match "${query}". Give the full resource ID:\n  ${hits.slice(0, 20).map((n) => n.nativeId ?? n.id).join('\n  ')}`, 3);
  return hits[0];
}

export function trace(ctx, [inventoryPath, query], values) {
  if (!inventoryPath || !query) ctx.fail('trace needs an inventory file and a resource name or ID.');
  refuseSelection(ctx, values, 'trace', 'Name the resource after the inventory file: trace <inventory> <resource>.');
  const graph = ctx.loadGraph(inventoryPath);
  if (listsNoResources(graph)) ctx.fail(refusalText(inventoryPath, graph, 'trace'), 3);
  const node = pickNode(ctx, graph, query);
  const depth = values.depth ? Number(values.depth) : Infinity;
  if (values.depth && !(depth >= 1)) ctx.fail('--depth must be a number, 1 or more.');
  const rel = (k) => profileOf(graph).relationshipText[k] ?? k;
  const stepText = (s, byId) => `${byId.get(s.from)?.name ?? s.from} —${rel(s.kind)}${s.derivation === 'inferred' ? ' (inferred)' : ''}→ ${byId.get(s.to)?.name ?? s.to}`;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  if (values.to) {
    const target = pickNode(ctx, graph, values.to, '--to');
    const path = tracePath(graph, node.id, target.id);
    if (values.json) return print(JSON.stringify(path, null, 2));
    if (!path) return print(`No chain of links connects ${node.name} and ${target.name} in this inventory.`);
    return print([`${node.name} to ${target.name}: ${path.hops} step(s)${path.inferred ? ', including an inferred link' : ''}`, ...path.steps.map((s, i) => `  ${i + 1}. ${stepText(s, byId)}`)]);
  }

  const needs = dependenciesOf(graph, node.id, { depth });
  const impact = blastRadius(graph, node.id, { depth });
  if (values.json) return print(JSON.stringify({ node, dependsOn: needs, couldAffect: impact }, null, 2));
  const entry = (e) => `  ${e.hops === 1 ? 'direct ' : `${e.hops} steps`}  ${nodeLine(graph, e.node)}${e.node.status === 'unresolved' ? '  (not in inventory)' : ''}${e.basis === 'inferred' ? '  (inferred)' : ''}\n           via ${stepText(e.path[e.path.length - 1], byId)}`;
  print([
    nodeLine(graph, node),
    `  ${node.nativeId ?? node.id}`,
    '',
    `Depends on (${needs.length}):`,
    ...(needs.length ? needs.map(entry) : ['  nothing in this inventory']),
    '',
    `Could be affected if it changed, failed or was removed (${impact.total}):`,
    ...(impact.total ? [...impact.direct, ...impact.indirect].map(entry) : ['  nothing in this inventory']),
    ...(impact.total ? ['', `  ${impact.byGroup.length} ${profileOf(graph).terms.group}(s), ${impact.byAccount.length} ${profileOf(graph).terms.account}(s); ${impact.confirmed} through stated links only, ${impact.inferred} through an inferred link or a resource that was not read`] : []),
    ...(impact.unresolved.length ? [`  ${impact.unresolved.length} more reference(s) point at resources that are not in this inventory`] : []),
    '',
    'Potential impact, read from configuration. It is not a prediction: a dependent may have a fallback this inventory does not show.',
  ]);
}

export function findings(ctx, [inventoryPath], values) {
  const loaded = load(ctx, inventoryPath, values, 'findings');
  const { graph, full } = loaded;
  const empty = emptyNote(loaded, values);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // A word that no finding can have is a mistake: it must not read as "no findings".
  const kinds = values.kind ? checkWords(ctx, '--kind', values.kind, FINDING_KINDS) : null;
  const sev = values.severity ? checkWords(ctx, '--severity', values.severity, SEVERITIES) : null;
  // --category matches the neutral category of a finding (cost, security, reliability,
  // performance, operational-excellence) or the provider's own word for it.
  const squash = (v) => String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const aliases = profileOf(graph).governance?.categoryAliases ?? {};
  const cats = values.category ? String(values.category).split(',').map((c) => aliases[squash(c)] ?? squash(c)).filter(Boolean).map(squash) : null;
  if (cats) {
    const known = new Set([...FINDING_CATEGORIES, ...(full.findings ?? []).flatMap((f) => [squash(f.categoryKey), squash(f.category)])].map(squash).filter(Boolean));
    const bad = cats.filter((c) => !known.has(c));
    if (bad.length) ctx.fail(`No finding in this inventory has the category "${bad.join(', ')}". Categories: ${[...new Set([...FINDING_CATEGORIES, ...(full.findings ?? []).map((f) => f.category).filter(Boolean)])].join(', ')}.`, 3);
  }
  if (values.source && !(full.findings ?? []).some((f) => f.source === values.source)) {
    ctx.fail(`No finding in this inventory comes from "${values.source}". Sources: ${[...new Set((full.findings ?? []).map((f) => f.source))].sort().join(', ') || 'none'}.`, 3);
  }
  const list = (graph.findings ?? [])
    .filter((f) => (!kinds || kinds.includes(f.kind)) && (!sev || sev.includes(f.severity)) && (!values.source || f.source === values.source)
      && (!cats || cats.includes(squash(f.categoryKey)) || cats.includes(squash(f.category))))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.title.localeCompare(b.title));
  if (values.json) return print(JSON.stringify(list, null, 2));
  const sections = graph.discovery?.sections ?? {};
  const profile = profileOf(graph);
  const missing = [...sectionKeys(profile, 'reported'), ...sectionKeys(profile, 'permissions')].filter((k) => !sections[k] || !['ok', 'empty'].includes(sections[k].status));
  print([
    ...list.map((f) => {
      const n = f.node != null ? byId.get(f.node) : null;
      return `${f.severity.toUpperCase().padEnd(6)} ${f.certainty === 'reported' ? 'reported ' : 'potential'}  ${f.title}\n       ${n ? nodeLine(graph, n) : (f.target ?? 'scope')}${f.detail ? `\n       ${f.detail}` : ''}`;
    }),
    ...empty,
    `${list.length} finding(s). "reported" comes from ${profile.text.reportedServicesShort}; "potential" is read from configuration and may be intended.`,
    ...(missing.length ? [`Not included in this inventory: ${missing.map((k) => `${k} (${sections[k]?.message ?? sections[k]?.status ?? `not requested${sectionOf(profile, k)?.option ? `: run discovery with ${sectionOf(profile, k).option}` : ''}`})`).join('; ')}`] : []),
  ]);
}
