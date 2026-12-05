// The resource details page: every resource in an inventory, grouped by resource
// group, with its key facts, its links (and the field behind each), and all of its
// properties. Secrets are never shown: redact() replaces them and the page lists
// only the property paths that held one.
//
// The same page is the target of each diagram node's "Resource details" link and
// the source of the PDF report (src/report/pdf.mjs). Self-contained: no scripts,
// fonts or images from the network.

import { keyFacts, redact, flatten, SECRET_MARK } from './facts.mjs';
import { RELATIONSHIP_TEXT } from '../providers/azure/normalize.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

/** Stable fragment id for a graph node, safe for Archify drilldown hrefs. */
export function resourceAnchor(node) {
  const slug = String(node.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'resource';
  return `r-${slug}-${hash(node.id)}`;
}

/** Map graph node id -> raw inventory record (subnets come from their virtual network). */
export function recordsByNode(graph, inventory) {
  const byArm = new Map(inventory.resources.map((r) => [String(r.id).toLowerCase(), r]));
  const out = new Map();
  for (const n of graph.nodes) {
    const arm = String(n.nativeId).toLowerCase();
    let rec = byArm.get(arm);
    if (!rec && n.type === 'microsoft.network/virtualnetworks/subnets') {
      const vnet = byArm.get(arm.replace(/\/subnets\/[^/]+$/, ''));
      const s = vnet?.properties?.subnets?.find((x) => String(x.id).toLowerCase() === arm);
      if (s) rec = { id: s.id, name: s.name, type: n.type, location: vnet.location, resourceGroup: vnet.resourceGroup, subscriptionId: vnet.subscriptionId, properties: s.properties ?? {} };
    }
    if (rec) out.set(n.id, rec);
  }
  return out;
}

const TOP_LEVEL = ['id', 'name', 'type', 'location', 'resourceGroup', 'subscriptionId', 'kind', 'sku', 'zones', 'tags', 'identity', 'managedBy', 'plan'];

function propertyTables(record) {
  const { value, secrets } = redact(record);
  const top = Object.fromEntries(TOP_LEVEL.filter((k) => value[k] !== undefined && value[k] !== null).map((k) => [k, value[k]]));
  const sections = [{ title: 'Resource', rows: flatten(top) }];
  const props = value.properties ?? {};
  const scalars = Object.fromEntries(Object.entries(props).filter(([, v]) => v === null || typeof v !== 'object'));
  if (Object.keys(scalars).length) sections.push({ title: 'properties', rows: flatten(scalars, ['properties']) });
  for (const [k, v] of Object.entries(props)) {
    if (v !== null && typeof v === 'object') sections.push({ title: `properties.${k}`, rows: flatten(v, ['properties', k]) });
  }
  return { sections, secrets };
}

function table(rows, { head, cls = '' } = {}) {
  return `<table class="${cls}">${head ? `<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
}

const valueCell = (v) => (v === SECRET_MARK ? `<span class="secret">${esc(v)}</span>` : esc(v));

/**
 * @param opts.graph       validated graph (all groups, or one)
 * @param opts.inventory   the parsed inventory the graph came from
 * @param opts.title       page title
 * @param opts.subtitle    one line under the title
 * @param opts.hrefFor     optional (node) => href for a node's diagram, for "Show on diagram"
 * @param opts.backLink    optional { href, label }
 * @param opts.generator   generator meta value
 * @param opts.iconDataUri optional page icon
 */
export function detailsPage({ graph, inventory, title, subtitle, hrefFor, backLink, generator, iconDataUri }) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const records = recordsByNode(graph, inventory);
  const members = new Set(graph.groups.flatMap((g) => g.members));
  const groups = graph.groups
    .map((g) => ({ name: g.name, nodes: g.members.map((m) => byId.get(m)).filter((n) => n && n.status === 'resolved') }))
    .filter((g) => g.nodes.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  const ungrouped = graph.nodes.filter((n) => n.status === 'resolved' && !members.has(n.id) && graph.groups.length === 0);
  if (ungrouped.length) groups.push({ name: 'No resource group', nodes: ungrouped });
  const outside = graph.nodes.filter((n) => n.status === 'unresolved');
  for (const g of groups) g.nodes.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || a.name.localeCompare(b.name));

  let secretResources = 0;
  let secretValues = 0;
  const link = (n) => (records.has(n.id) && (members.has(n.id) || graph.groups.length === 0) ? `<a href="#${resourceAnchor(n)}">${esc(n.name)}</a>` : esc(n.name));

  const resourceSection = (n) => {
    const rec = records.get(n.id);
    const facts = rec ? keyFacts(rec) : [];
    const where = [['Type', esc(n.typeLabel)], ['Resource group', esc(n.scope.group ?? '—')], ['Region', esc(n.scope.region ?? '—')]];
    const factRows = [...where, ...facts.map(([k, v]) => [esc(k), valueCell(v)])];
    const links = graph.edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => {
      const out = e.from === n.id;
      const other = byId.get(out ? e.to : e.from);
      const rel = RELATIONSHIP_TEXT[e.kind] ?? e.kind;
      const text = out ? `${rel} →` : `← ${rel}`;
      const field = e.evidence.map((x) => x.field).join('; ');
      const note = e.derivation === 'inferred' ? 'inferred from the resource ID' : other.status === 'unresolved' ? 'not in this inventory' : other.scope.group !== n.scope.group ? `in resource group ${esc(other.scope.group)}` : '';
      return [esc(text), `${link(other)} <span class="muted">${esc(other.typeLabel)}</span>`, `<code>${esc(field)}</code>${note ? ` <span class="muted">(${note})</span>` : ''}`];
    });
    let props = '';
    let secretNote = '';
    if (rec) {
      const { sections, secrets } = propertyTables(rec);
      if (secrets.length) {
        secretResources++; secretValues += secrets.length;
        secretNote = `<div class="secrets" role="note"><strong>Secrets present: ${secrets.length}.</strong> Their values are not shown. Property names: ${secrets.map((s) => `<code>${esc(s)}</code>`).join(', ')}.</div>`;
      }
      props = sections.map((s) => `<h4>${esc(s.title)}</h4>${table(s.rows.map(([k, v]) => [`<code>${esc(k)}</code>`, valueCell(v)]), { cls: 'props' })}`).join('\n');
    }
    const diagram = hrefFor ? hrefFor(n) : null;
    return `<section class="resource" id="${resourceAnchor(n)}" aria-labelledby="${resourceAnchor(n)}-h">
  <header><h3 id="${resourceAnchor(n)}-h">${esc(n.name)}</h3><p class="muted">${esc(n.typeLabel)}${diagram ? ` · <a href="${esc(diagram)}">Show on diagram</a>` : ''} · <a href="#top">Contents</a></p></header>
  ${secretNote}
  <h4>Key facts</h4>
  ${table(factRows, { cls: 'facts' })}
  <h4>Links</h4>
  ${links.length ? `${table(links, { head: ['Relationship', 'Resource', 'Field'], cls: 'links' })}<p class="muted small">→ this resource names the other one. ← the other resource names this one.</p>` : '<p class="muted">No links found in the inventory.</p>'}
  <details open><summary>All properties</summary>
  ${props || '<p class="muted">No properties recorded.</p>'}
  </details>
</section>`;
  };

  const body = groups.map((g) => `<section class="group" id="g-${hash(g.name)}" aria-labelledby="g-${hash(g.name)}-h">
<h2 id="g-${hash(g.name)}-h">Resource group ${esc(g.name)}</h2>
<p class="muted">${g.nodes.length} resource${g.nodes.length === 1 ? '' : 's'}</p>
${g.nodes.map(resourceSection).join('\n')}
</section>`).join('\n');

  const toc = groups.map((g) => `<li><a href="#g-${hash(g.name)}">${esc(g.name)}</a> <span class="muted">(${g.nodes.length})</span><ul>${g.nodes.map((n) => `<li><a href="#${resourceAnchor(n)}">${esc(n.name)}</a> <span class="muted">${esc(n.typeLabel)}</span></li>`).join('')}</ul></li>`).join('');
  const outsideList = outside.length ? `<section class="group"><h2>Referenced but not in this inventory</h2><p class="muted">A field in the inventory names these resources, but they were not read, usually because they are outside the scope or your account cannot read them.</p>${table(outside.map((n) => [esc(n.name), esc(n.typeLabel), esc(n.scope.group ?? '—')]), { head: ['Name', 'Type', 'Resource group'] })}</section>` : '';

  const count = groups.reduce((s, g) => s + g.nodes.length, 0);
  const scope = inventory.scope ?? {};
  const summary = [
    ['Scope', esc([scope.subscriptionName ?? scope.subscriptionId, scope.resourceGroup && `resource group ${scope.resourceGroup}`].filter(Boolean).join(', ') || 'not recorded')],
    ['Retrieved', esc(inventory.retrievedAt ?? 'not recorded')],
    ['Resources', `${count} in ${groups.length} resource group${groups.length === 1 ? '' : 's'}`],
    ['Links', String(graph.edges.length)],
    ['Secrets', secretValues ? `${secretValues} value${secretValues === 1 ? '' : 's'} in ${secretResources} resource${secretResources === 1 ? '' : 's'}, not shown` : 'None found'],
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator)}">
${iconDataUri ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #475569; --bg: #f3f4f6; --panel: #ffffff; --line: #e2e8f0; --link: #0e7490; --warn-bg: #fef3c7; --warn-fg: #78350f; --code: #f1f5f9; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #94a3b8; --bg: #0b1220; --panel: #111a2e; --line: #23314f; --link: #67e8f9; --warn-bg: #3b2a07; --warn-fg: #fde68a; --code: #1a2540; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 2rem 1rem; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 64rem; margin: 0 auto; }
  h1 { margin: 0 0 0.25rem; font-size: 1.75rem; line-height: 1.2; }
  h2 { margin: 2.5rem 0 0.25rem; font-size: 1.35rem; border-bottom: 2px solid var(--line); padding-bottom: 0.25rem; }
  h3 { margin: 0; font-size: 1.15rem; overflow-wrap: anywhere; }
  h4 { margin: 1rem 0 0.35rem; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); overflow-wrap: anywhere; }
  p { margin: 0 0 0.75rem; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  a:focus-visible, summary:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
  .muted { color: var(--muted); }
  .small { font-size: 0.8rem; margin-top: 0.25rem; }
  code { font: 0.85em/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--code); padding: 0.05em 0.3em; border-radius: 0.25rem; overflow-wrap: anywhere; }
  .back { margin: 0 0 1rem; font-size: 0.9rem; }
  .panel, .resource { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; padding: 1rem 1.25rem; margin: 1rem 0; }
  .resource header p { margin: 0.1rem 0 0; font-size: 0.875rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
  th, td { text-align: left; vertical-align: top; padding: 0.35rem 0.5rem; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
  thead th { border-top: 0; color: var(--muted); font-size: 0.75rem; }
  .facts th[scope="row"], .summary th[scope="row"] { width: 14rem; font-weight: 600; }
  .props th[scope="row"] { width: 45%; font-weight: 400; }
  .secret { font-style: italic; color: var(--warn-fg); background: var(--warn-bg); padding: 0 0.3em; border-radius: 0.25rem; }
  .secrets { background: var(--warn-bg); color: var(--warn-fg); border-radius: 0.5rem; padding: 0.5rem 0.75rem; margin: 0.75rem 0; font-size: 0.875rem; }
  details > summary { cursor: pointer; margin: 1rem 0 0.25rem; font-weight: 600; font-size: 0.9rem; }
  .toc ul { margin: 0.25rem 0 0.5rem; padding-left: 1.25rem; columns: 2 18rem; }
  .toc > ul { columns: 1; padding-left: 1rem; }
  .toc li { break-inside: avoid; }
  @media print {
    :root { color-scheme: light; --fg: #000; --muted: #444; --bg: #fff; --panel: #fff; --line: #ccc; --link: #0b4f63; --warn-bg: #fff3cd; --warn-fg: #5c3b00; --code: #f3f3f3; }
    @page { size: A4; margin: 14mm 12mm; }
    body { padding: 0; font-size: 10pt; }
    .back { display: none; }
    .group { break-before: page; }
    .resource { break-inside: auto; border-radius: 0; margin: 0.6rem 0; padding: 0.5rem 0.75rem; }
    .resource header, h4, .facts tr, .links tr, .props tr { break-inside: avoid; }
    h2, h3, h4 { break-after: avoid; }
    a { color: inherit; text-decoration: none; }
    .toc a { color: var(--link); }
  }
</style>
</head>
<body>
<main id="top">
${backLink ? `<p class="back"><a href="${esc(backLink.href)}">← ${esc(backLink.label)}</a></p>\n` : ''}<h1>${esc(title)}</h1>
<p class="muted">${esc(subtitle)}</p>
<div class="panel">${table(summary, { cls: 'summary' })}</div>
<p class="muted">Values that look like passwords, keys, tokens or connection strings are replaced with “${esc(SECRET_MARK)}”. Only the names of those properties are listed. Everything else is shown as Azure Resource Graph returned it.</p>
<nav class="toc panel" aria-label="Contents"><h2 style="margin-top:0">Contents</h2><ul>${toc}</ul></nav>
${body}
${outsideList}
<p class="muted">Generated by SpartanAtlas. Read-only: nothing here was changed in Azure.</p>
</main>
</body>
</html>
`;
}
