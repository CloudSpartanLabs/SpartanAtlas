// The details report of a large inventory, as one page per group and a small index.
//
// One page with a section for every resource stops being usable long before it stops
// being writable: measured in a browser, 1,000 resources open in about a second, 10,000
// take 20 seconds, and 50,000 (400 MB) never finish loading (docs/performance.md). So
// above SPLIT_RESOURCES the details are written per group, and the file the command
// names becomes an index that lists the groups with their counts. Below it, and with
// --split never, the single page is written exactly as before.

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { splitByGroup } from '../graph/split.mjs';
import { detailsPage } from '../report/details-page.mjs';
import { reportShell, esc, table, section, plural } from '../report/shell.mjs';
import { profileOf } from '../providers/registry.mjs';
import { resourceCountText } from '../graph/child-records.mjs';

/** More resources than this in what is reported, and the details are split (--split auto). */
export const SPLIT_RESOURCES = 2000;
export const SPLIT_MODES = ['auto', 'always', 'never'];

/** The value of --split, checked. */
export function readSplit(value, fail) {
  if (value === undefined) return 'auto';
  if (!SPLIT_MODES.includes(value)) fail(`--split must be one of: ${SPLIT_MODES.join(', ')}.`);
  return value;
}

/**
 * Whether to split, and the reason in plain words for the line the command prints.
 * One group is never split: its page would be the whole report.
 */
export function splitDecision(graph, mode = 'auto') {
  const resources = graph.nodes.filter((n) => n.status === 'resolved').length;
  const known = new Set(graph.nodes.map((n) => n.id));
  const groups = graph.groups.filter((g) => g.members.some((m) => known.has(m))).length;
  if (mode === 'never' || groups < 2) return { split: false, resources, groups };
  if (mode === 'always') return { split: true, resources, groups, reason: `--split always was given` };
  if (resources <= SPLIT_RESOURCES) return { split: false, resources, groups };
  return { split: true, resources, groups, reason: `${resourceCountText(graph)} are more than ${SPLIT_RESOURCES} on one page, which is slow or impossible to open (--split never writes the single page)` };
}

/** The folder of the per-group pages, beside the index: `<name>-groups`. */
export const groupFolderOf = (indexPath) => `${indexPath.replace(/\.html$/i, '')}-groups`;

/** The index: every group with its counts, linked to its page. */
export function splitIndexPage({ graph, parts, hrefOf, title, subtitle, reason, backLink, generator, iconDataUri }) {
  const profile = profileOf(graph);
  const t = profile.terms;
  const accountNames = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [String(c.nativeId ?? '').split('/').pop().toLowerCase(), c.name]));
  const manyAccounts = new Set(parts.map((p) => p.group.account).filter(Boolean)).size > 1;
  const accountOf = (g) => (g.account ? (accountNames.get(String(g.account).toLowerCase()) ?? g.account) : '');
  const showFindings = parts.some((p) => p.counts.findings !== undefined);
  const ordered = [...parts].sort((a, b) => a.group.name.localeCompare(b.group.name) || accountOf(a.group).localeCompare(accountOf(b.group)));
  const rows = ordered.map((p) => [
    `<a href="${esc(hrefOf(p))}">${esc(p.group.name)}</a>`,
    ...(manyAccounts ? [esc(accountOf(p.group))] : []),
    String(p.counts.resources), String(p.counts.links), String(p.counts.crossGroupLinks),
    ...(showFindings ? [String(p.counts.findings ?? 0)] : []),
  ]);
  const head = [t.Group, ...(manyAccounts ? [t.Account] : []), 'Resources', 'Links', `Links to another ${t.group}`, ...(showFindings ? ['Findings'] : [])];
  const body = section('groups', 'Details', `One page per ${t.group}`, [
    `<p>The details of ${esc(resourceCountText(graph))} are written as one page per ${esc(t.group)}, because ${esc(reason)}. Each page has the key facts, the links and all properties of every resource in that ${esc(t.group)}. A link to a resource in another ${esc(t.group)} is listed with that resource's name; its own details are on the page of its ${esc(t.group)}.</p>`,
    table(rows, { head }),
  ].join('\n'));
  return reportShell({
    title, eyebrow: 'Resource details', subtitle,
    stats: [[`${t.Groups} with resources`, String(parts.length)]],
    body, backLink, generator, iconDataUri,
  });
}

/**
 * Write the split details: the index at `indexPath` and one page per group in the
 * folder beside it. File names come from the group slugs of splitByGroup (safe on
 * Windows, numbered when two groups share a name).
 * @param o.pageOptions  optional (part) => extra options for that group's detailsPage (hrefFor, backLink)
 * @returns {{ dir, pages: Array<{ part, path }>, parts }}
 */
export function writeSplitDetails({ graph, inventory, indexPath, title, subtitle, reason, backLink, generator, iconDataUri, parts = splitByGroup(graph) }) {
  const t = profileOf(graph).terms;
  const dir = groupFolderOf(indexPath);
  mkdirSync(dir, { recursive: true });
  const indexName = basename(indexPath);
  const pages = [];
  for (const part of parts) {
    const path = join(dir, `${part.slug}.html`);
    writeFileSync(path, detailsPage({
      graph: part.graph, inventory, title: `${title}: ${t.group} ${part.group.name}`,
      subtitle: `Every resource in this ${t.group}, its key facts, its links and all of its properties.`,
      backLink: { href: `../${indexName}`, label: `All ${t.groups}` }, generator, iconDataUri,
    }));
    pages.push({ part, path });
  }
  mkdirSync(dirname(indexPath), { recursive: true });
  writeFileSync(indexPath, splitIndexPage({ graph, parts, hrefOf: (p) => `${basename(dir)}/${p.slug}.html`, title, subtitle, reason, backLink, generator, iconDataUri }));
  return { dir, pages, parts };
}

/** One line for what was written. */
export function splitLine(graph, decision, count) {
  const t = profileOf(graph).terms;
  return `  Split into ${plural(count, 'page')}, one per ${t.group}, with this page as the index: ${decision.reason}.`;
}
