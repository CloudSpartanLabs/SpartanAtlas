// The resource details page: every resource in an inventory, grouped by resource
// group, with its key facts, its links (and the field behind each), and all of its
// properties. Secrets are never shown: redact() replaces them and the page lists
// only the property paths that held one.
//
// The same page is the target of each diagram node's "Resource details" link and
// the source of the PDF report (src/report/pdf.mjs). Self-contained: no scripts,
// fonts or images from the network.

import { scopeText as inventoryScopeText } from './shell.mjs';
import { activeBranding, brandCoverHtml, brandCss, classificationSentence } from './branding.mjs';
import { keyFacts, redact, flatten, SECRET_MARK } from './facts.mjs';
import { nodeCosts, nodeCostText, costKindText } from '../analysis/cost.mjs';
import { profileOf, sourceLabel } from '../providers/registry.mjs';
import { scopeGovernanceHtml } from './governance-sections.mjs';
import { governanceIndex } from '../analysis/access.mjs';
import { runtimeHtml } from './runtime-table.mjs';
import { childTables } from './child-table.mjs';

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

/** Map graph node id -> raw inventory record. How records are found is the provider's: the profile reads the inventory. */
export function recordsByNode(graph, inventory, profile) {
  return profileOf(profile ?? graph).inventory.recordsByNode(graph, inventory);
}

function propertyTables(record, profile) {
  const { value, secrets } = redact(record);
  const top = Object.fromEntries(profile.inventory.topLevelFields.filter((k) => value[k] !== undefined && value[k] !== null).map((k) => [k, value[k]]));
  const sections = [{ title: 'Resource', rows: flatten(top) }];
  const props = value.properties ?? {};
  const scalars = Object.fromEntries(Object.entries(props).filter(([, v]) => v === null || typeof v !== 'object'));
  if (Object.keys(scalars).length) sections.push({ title: 'properties', rows: flatten(scalars, ['properties']) });
  for (const [k, v] of Object.entries(props)) {
    if (v !== null && typeof v === 'object') sections.push({ title: `properties.${k}`, rows: flatten(v, ['properties', k]) });
  }
  return { sections, secrets };
}

// Every table has a fixed layout and explicit column widths, so a long resource ID
// or property path wraps inside its cell instead of pushing the table past the page.
function table(rows, { head, cls = '', cols } = {}) {
  const colgroup = cols ? `<colgroup>${cols.map((w) => `<col style="width:${w}">`).join('')}</colgroup>` : '';
  return `<table class="${cls}">${colgroup}${head ? `<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
}

const valueCell = (v) => (v === SECRET_MARK ? `<span class="secret">${esc(v)}</span>` : esc(v));

// Provider-neutral categories from docs/graph-format.md, in report order, with the
// accent colour each one uses in light, dark and print.
const CATEGORIES = [
  ['compute', 'Compute', '#2563eb', '#60a5fa'],
  ['network', 'Networking', '#0e7490', '#22d3ee'],
  ['storage', 'Storage', '#7c3aed', '#a78bfa'],
  ['security', 'Security', '#dc2626', '#f87171'],
  ['identity', 'Identity', '#c026d3', '#e879f9'],
  ['data', 'Data', '#ea580c', '#fb923c'],
  ['integration', 'Integration', '#15803d', '#4ade80'],
  ['management', 'Management', '#475569', '#94a3b8'],
  ['other', 'Other', '#94a3b8', '#cbd5e1'],
];
const CATEGORY = new Map(CATEGORIES.map(([key, label]) => [key, label]));
const catOf = (n) => (CATEGORY.has(n.category) ? n.category : 'other');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// A CSS string for the running header; "<" is escaped so it cannot close the style element.
// Everything outside plain printable ASCII, and the characters that could end a CSS
// string or a style element (quote, backslash, <), is written as a CSS escape. A form
// feed or other control character would otherwise end the string early.
const cssString = (s) => `"${[...String(s).slice(0, 90).replace(/[\r\n]+/g, ' ')].map((ch) => (ch === '"' || ch === '\\' ? `\\${ch}` : ch === '<' ? '\\3C ' : /[ -~]/.test(ch) ? ch : `\\${ch.codePointAt(0).toString(16)} `)).join('')}"`;

/**
 * @param opts.graph       validated graph (all groups, or one)
 * @param opts.inventory   the parsed inventory the graph came from
 * @param opts.title       page title
 * @param opts.subtitle    one line under the title
 * @param opts.hrefFor     optional (node) => href for a node's diagram, for "Show on diagram"
 * @param opts.backLink    optional { href, label }
 * @param opts.generator   generator meta value
 * @param opts.iconDataUri optional page icon (a data: URI), also shown on the cover
 */
export function detailsPage({ graph, inventory, title, subtitle, hrefFor, backLink, generator, iconDataUri, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const records = recordsByNode(graph, inventory, profile);
  const members = new Set(graph.groups.flatMap((g) => g.members));
  // With several subscriptions, two groups can share a name: say which subscription.
  const accountNames = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [String(c.nativeId ?? '').split('/').pop().toLowerCase(), c.name]));
  const manyAccounts = new Set(graph.groups.map((g) => g.account).filter(Boolean)).size > 1;
  const groups = graph.groups
    .map((g) => ({ name: g.name, key: g.id, account: manyAccounts && g.account ? (accountNames.get(String(g.account).toLowerCase()) ?? g.account) : null, nodes: g.members.map((m) => byId.get(m)).filter((n) => n && n.status === 'resolved') }))
    .filter((g) => g.nodes.length)
    .sort((a, b) => a.name.localeCompare(b.name) || String(a.account).localeCompare(String(b.account)));
  const govIndex = graph.governance ? governanceIndex(graph) : null;
  const findingsOf = new Map();
  for (const f of graph.findings ?? []) {
    if (f.node == null) continue;
    if (!findingsOf.has(f.node)) findingsOf.set(f.node, []);
    findingsOf.get(f.node).push(f);
  }
  const SEV_ORDER = ['high', 'medium', 'low', 'info'];
  // Actual cost per resource, when the inventory has cost; shown as one more key fact.
  const costOf = nodeCosts(graph);
  const costPeriod = graph.costs?.period?.from && graph.costs?.period?.to ? `${graph.costs.period.from} to ${graph.costs.period.to}` : 'the period read';
  const ungrouped = graph.nodes.filter((n) => n.status === 'resolved' && !members.has(n.id) && graph.groups.length === 0);
  if (ungrouped.length) groups.push({ name: `No ${t.group}`, nodes: ungrouped, none: true });
  const outside = graph.nodes.filter((n) => n.status === 'unresolved');
  for (const g of groups) g.nodes.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || a.name.localeCompare(b.name));

  // Redact every record once, up front, so the summary pages can count secrets.
  const props = new Map();
  for (const g of groups) for (const n of g.nodes) if (records.has(n.id)) props.set(n.id, propertyTables(records.get(n.id), profile));
  const secretsOf = (n) => props.get(n.id)?.secrets.length ?? 0;
  let secretResources = 0;
  let secretValues = 0;
  for (const p of props.values()) if (p.secrets.length) { secretResources++; secretValues += p.secrets.length; }
  // Links per resource and per group, counted in one pass over the links: asking the
  // whole list again for every resource is what made a large inventory slow.
  const edgesOf = new Map(); // Map(node id -> its links, in the order of graph.edges)
  const touch = (id, e) => { const list = edgesOf.get(id); if (list) list.push(e); else edgesOf.set(id, [e]); };
  for (const e of graph.edges) { touch(e.from, e); if (e.to !== e.from) touch(e.to, e); }
  const groupsOfNode = new Map();
  for (const g of groups) for (const n of g.nodes) { const list = groupsOfNode.get(n.id); if (list) list.push(g); else groupsOfNode.set(n.id, [g]); }
  for (const g of groups) g.links = 0;
  for (const e of graph.edges) {
    const from = groupsOfNode.get(e.from) ?? [];
    for (const g of from) g.links++;
    for (const g of groupsOfNode.get(e.to) ?? []) if (!from.includes(g)) g.links++;
  }
  for (const g of groups) {
    g.id = `g-${hash(g.key ?? g.name)}`;
    g.secrets = g.nodes.reduce((s, n) => s + secretsOf(n), 0);
    g.cats = CATEGORIES.map(([key]) => [key, g.nodes.filter((n) => catOf(n) === key).length]).filter(([, c]) => c);
  }

  const link = (n) => (records.has(n.id) && (members.has(n.id) || graph.groups.length === 0) ? `<a href="#${resourceAnchor(n)}">${esc(n.name)}</a>` : esc(n.name));

  // Child and instance records are listed under the resource they belong to, not as resources of the group.
  const kids = childTables(graph, { esc, table, factsOf: (c) => (records.has(c.id) ? keyFacts(records.get(c.id), profile) : []) });
  const resourceSection = (n) => {
    const rec = records.get(n.id);
    const cat = catOf(n);
    const facts = rec ? keyFacts(rec, profile) : [];
    const factRows = [['Type', esc(n.typeLabel)], [t.Group, esc(n.scope.group ?? '—')], ['Region', esc(n.scope.region ?? '—')], ...facts.map(([k, v]) => [esc(k), valueCell(v)]), ...(costOf.has(n.id) ? [[esc(costKindText(graph.costs?.kind)), `${esc(nodeCostText(costOf.get(n.id)))}<span class="muted small"> · ${esc(costPeriod)}</span>`]] : [])];
    const links = (edgesOf.get(n.id) ?? []).filter((e) => !(e.kind === 'parent' && kids.owns(n.id, e.from))).map((e) => {
      const out = e.from === n.id;
      const other = byId.get(out ? e.to : e.from);
      const rel = profile.relationshipText[e.kind] ?? e.kind;
      const text = out ? `${rel} →` : `← ${rel}`;
      const field = e.evidence.map((x) => x.field).join('; ');
      const note = e.derivation === 'inferred' ? 'inferred from the resource ID' : other.status === 'unresolved' ? 'not in this inventory' : other.scope.group !== n.scope.group ? `in ${t.group} ${esc(other.scope.group)}` : '';
      return [`<span class="rel ${out ? 'out' : 'in'}">${esc(text)}</span>`, `${link(other)} <span class="muted type-note">${esc(other.typeLabel)}</span>`, `<code>${esc(field)}</code>${note ? ` <span class="muted">(${note})</span>` : ''}`];
    });
    let propsHtml = '';
    let secretNote = '';
    const p = props.get(n.id);
    if (p) {
      if (p.secrets.length) {
        secretNote = `<div class="secrets" role="note"><strong>Secrets present: ${p.secrets.length}.</strong> Their values are not shown. Property names: ${p.secrets.map((s) => `<code>${esc(s)}</code>`).join(', ')}.</div>`;
      }
      propsHtml = p.sections.map((s) => `<div class="prop-section"><h4>${esc(s.title)} <span class="count">${s.rows.length}</span></h4>${table(s.rows.map(([k, v]) => [`<code>${esc(k)}</code>`, valueCell(v)]), { cls: 'props', cols: ['40%', '60%'] })}</div>`).join('\n');
    }
    const diagram = hrefFor ? hrefFor(n) : null;
    const a = resourceAnchor(n);
    const found = (findingsOf.get(n.id) ?? []).slice().sort((x, y) => SEV_ORDER.indexOf(x.severity) - SEV_ORDER.indexOf(y.severity));
    const findingsHtml = found.length ? `<h4>Findings</h4>
  ${table(found.map((f) => [`<span class="sev ${esc(f.severity)}">${esc(f.severity)}</span>`, `${esc(f.title)}${f.detail ? `<span class="muted type-note">${esc(f.detail)}</span>` : ''}`, esc(f.source === 'user-rule' ? 'Potential: your own rule' : f.certainty === 'reported' ? `Reported by ${sourceLabel(profile, f.source)}` : 'Potential: read from configuration')]), { head: ['Severity', 'Finding', 'Basis'], cls: 'links', cols: ['14%', '56%', '30%'] })}` : '';
    // Only for an inventory with governance detail: role assignments, policy and locks that reach this resource.
    let governanceHtml = '';
    if (govIndex) {
      const gv = scopeGovernanceHtml(graph, { kind: 'resource', id: n.id, node: n.id, name: n.name }, { profile, index: govIndex, table, tableClass: 'links' });
      governanceHtml = `<h4>Access at or above this scope</h4>\n  ${gv.access}\n  <h4>Policy state</h4>\n  ${gv.policy}\n  <h4>Locks</h4>\n  ${gv.locks}`;
    }
    return `<section class="resource cat-${cat}" id="${a}" aria-labelledby="${a}-h">
  <div class="res-top">
  <header class="res-head">
    <h3 id="${a}-h">${esc(n.name)}</h3>
    <p class="badges"><span class="badge type">${esc(n.typeLabel)}</span>${n.scope.region ? `<span class="badge region">${esc(n.scope.region)}</span>` : ''}<span class="badge cat">${esc(CATEGORY.get(cat))}</span></p>
    <p class="res-nav muted">${diagram ? `<a href="${esc(diagram)}">Show on diagram</a> · ` : ''}<a href="#top">Contents</a></p>
  </header>
  ${secretNote}
  <h4>Key facts</h4>
  <dl class="facts">${factRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
  </div>
  ${findingsHtml}
  ${governanceHtml}
  <h4>Links</h4>
  ${links.length ? `${table(links, { head: ['Relationship', 'Resource', 'Field'], cls: 'links', cols: ['27%', '35%', '38%'] })}<p class="muted small">→ this resource names the other one. ← the other resource names this one.</p>` : '<p class="muted">No links found in the inventory.</p>'}
  ${kids.under(n)}
  <details open><summary>All properties</summary>
  ${propsHtml || '<p class="muted">No properties recorded.</p>'}
  </details>
</section>`;
  };

  const catChips = (cats) => cats.map(([key, c]) => `<span class="chip cat-${key}">${esc(CATEGORY.get(key))} ${c}</span>`).join('');
  const body = groups.map((g) => `<section class="group" id="${g.id}" aria-labelledby="${g.id}-h">
<header class="group-banner">
<h2 id="${g.id}-h"><span class="eyebrow">${g.none ? 'Resources' : t.Group}${g.account ? ` · ${esc(g.account)}` : ''}</span> ${esc(g.name)}</h2>
<p class="group-stats">${plural(g.nodes.length, 'resource')} · ${plural(g.links, 'link')} · ${g.secrets ? `${plural(g.secrets, 'secret')} hidden` : 'no secrets found'}</p>
<p class="chips">${catChips(g.cats)}</p>
</header>
${g.nodes.map(resourceSection).join('\n')}
</section>`).join('\n');

  const leader = (text, aside, href, cls = '') => `<a class="toc-row ${cls}" href="${href}"><span class="toc-text">${text}</span><span class="leader" aria-hidden="true"></span><span class="toc-aside">${aside}</span></a>`;
  const toc = groups.map((g) => `<li>${leader(esc(g.name), plural(g.nodes.length, 'resource'), `#${g.id}`, 'toc-group')}<ol>${g.nodes.map((n) => `<li>${leader(esc(n.name), esc(n.typeLabel), `#${resourceAnchor(n)}`, `cat-${catOf(n)}`)}</li>`).join('')}</ol></li>`).join('');
  const outsideList = outside.length ? `<section class="group outside" aria-labelledby="outside-h"><header class="group-banner muted-banner"><h2 id="outside-h"><span class="eyebrow">Outside this inventory</span> Referenced resources</h2><p class="group-stats">A field in the inventory names these resources, but they were not read, usually because they are outside the scope or your account cannot read them.</p></header>${table(outside.map((n) => [esc(n.name), esc(n.typeLabel), esc(n.scope.group ?? '—')]), { head: ['Name', 'Type', t.Group], cols: ['40%', '30%', '30%'], cls: 'list' })}</section>` : '';

  const count = groups.reduce((s, g) => s + g.nodes.length, 0);
  const scope = inventory.scope ?? {};
  const scopeText = inventoryScopeText(inventory);
  const summary = [
    ['Scope', esc(scopeText)],
    ['Retrieved', esc(inventory.retrievedAt ?? 'not recorded')],
    ['Resources', `${count} in ${plural(groups.length, t.group)}${kids.count ? `, and ${plural(kids.count, 'child record')} listed under them` : ''}`],
    ['Links', String(graph.edges.length)],
    ['Secrets', secretValues ? `${secretValues} value${secretValues === 1 ? '' : 's'} in ${plural(secretResources, 'resource')}, not shown` : 'None found'],
  ];
  const stats = [
    ['Resources', count],
    [t.Groups, groups.length],
    ['Links', graph.edges.length],
    ['Secrets hidden', secretValues],
  ];
  const rgRows = groups.map((g) => [`<a href="#${g.id}">${esc(g.name)}</a>`, String(g.nodes.length), String(g.links), g.secrets ? `<span class="secret-count">${g.secrets}</span>` : '0']);
  const catCounts = CATEGORIES.map(([key, label]) => [key, label, groups.reduce((s, g) => s + g.nodes.filter((n) => catOf(n) === key).length, 0)]).filter(([, , c]) => c);
  const maxCat = Math.max(1, ...catCounts.map(([, , c]) => c));
  const bars = catCounts.map(([key, label, c]) => `<li class="cat-${key}"><span class="bar-label"><span class="swatch" aria-hidden="true"></span>${esc(label)}</span><span class="bar-track" aria-hidden="true"><span class="bar" style="width:${Math.max(2, Math.round((c / maxCat) * 100))}%"></span></span><span class="bar-value">${c}</span></li>`).join('');

  const catCss = CATEGORIES.map(([key, , light]) => `.cat-${key} { --cat: var(--c-${key}, ${light}); }`).join('\n  ');
  const catVars = (i) => CATEGORIES.map((c) => `--c-${c[0]}: ${c[i]};`).join(' ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator)}">
${iconDataUri ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #526077; --bg: #eef1f5; --panel: #ffffff; --line: #dfe5ee; --zebra: #f7f9fc; --head: #f1f4f9; --link: #0e7490; --warn-bg: #fef3c7; --warn-fg: #78350f; --warn-line: #f59e0b; --code: #eef2f7; --brand: #111c2e; --brand-2: #1b2a44; --accent: #5ed6b4; --shadow: 0 1px 2px rgb(15 23 42 / 6%), 0 4px 14px rgb(15 23 42 / 5%); ${catVars(2)} }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #9aa8bd; --bg: #0b1220; --panel: #111a2e; --line: #24324f; --zebra: #142039; --head: #172442; --link: #67e8f9; --warn-bg: #3b2a07; --warn-fg: #fde68a; --warn-line: #b7791f; --code: #1a2540; --brand: #0d1626; --brand-2: #16233b; --shadow: none; ${catVars(3)} } }
  ${catCss}
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; padding: 2rem 1rem 3rem; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 64rem; margin: 0 auto; }
  h1, h2, h3, h4 { overflow-wrap: anywhere; }
  h1 { margin: 0; font-size: 2.1rem; line-height: 1.15; letter-spacing: -0.01em; }
  h2 { margin: 0; font-size: 1.4rem; line-height: 1.25; }
  h3 { margin: 0; font-size: 1.12rem; line-height: 1.3; }
  h4 { margin: 1.1rem 0 0.4rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  p { margin: 0 0 0.75rem; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  a:focus-visible, summary:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 2px; }
  .muted { color: var(--muted); }
  .small { font-size: 0.8rem; margin-top: 0.35rem; }
  code { display: inline; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font: 0.84em/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; background: var(--code); padding: 0.05em 0.3em; border-radius: 0.25rem; }
  .back { margin: 0 0 1rem; font-size: 0.9rem; }
  .eyebrow { display: block; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); margin-bottom: 0.3rem; }

  /* Cover */
  .cover { background: var(--panel); border-radius: 1rem; overflow: hidden; box-shadow: var(--shadow); border: 1px solid var(--line); margin-bottom: 2rem; }
  .cover-band { position: relative; background: linear-gradient(135deg, var(--brand) 0%, var(--brand-2) 100%); color: #f1f5f9; padding: 2rem 2.25rem 2.25rem; }
  .cover-band::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: linear-gradient(90deg, var(--accent), #2a9d8f 55%, transparent); }
  .brand { display: flex; align-items: center; gap: 0.75rem; margin: 0 0 2.5rem; }
  .brand img { width: 3rem; height: 3rem; border-radius: 0.6rem; }
  .brand-name { display: block; font-weight: 700; font-size: 1.15rem; letter-spacing: 0.02em; color: #fff; }
  .brand-tag { display: block; font-size: 0.78rem; color: #9fb3cc; }
  .cover .eyebrow { color: var(--accent); }
  .cover h1 { color: #fff; max-width: 40rem; }
  .cover .lede { margin: 0.75rem 0 0; color: #c6d3e3; max-width: 44rem; }
  .cover-body { padding: 1.75rem 2.25rem 2rem; }
  .cover-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.75rem 2rem; margin: 0 0 1.75rem; }
  .cover-meta div { min-width: 0; border-left: 3px solid var(--accent); padding-left: 0.75rem; }
  .cover-meta dt { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .cover-meta dd { margin: 0.1rem 0 0; font-weight: 600; overflow-wrap: anywhere; }
  .stats { list-style: none; margin: 0 0 1.75rem; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
  .stats li { min-width: 0; background: var(--head); border: 1px solid var(--line); border-radius: 0.75rem; padding: 0.9rem 1rem; border-top: 4px solid var(--link); }
  .stats li.warn { border-top-color: var(--warn-line); }
  .stat-value { display: block; font-size: 2rem; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .stat-label { display: block; font-size: 0.78rem; color: var(--muted); font-weight: 600; letter-spacing: 0.02em; }
  .confidential { display: flex; gap: 0.6rem; align-items: flex-start; margin: 0; padding: 0.7rem 0.9rem; border: 1px solid var(--line); border-left: 4px solid #b91c1c; border-radius: 0.5rem; font-size: 0.82rem; color: var(--muted); }
  .confidential strong { color: var(--fg); }

  /* Panels and summary pages */
  .panel, .resource { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; box-shadow: var(--shadow); }
  .panel { padding: 1.1rem 1.35rem; margin: 1rem 0; }
  .page-head { margin: 2.5rem 0 1rem; padding-bottom: 0.5rem; border-bottom: 3px solid var(--fg); }
  .exec-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 1rem; align-items: start; }
  .exec-grid .panel { margin: 0; }
  .panel h3 { font-size: 0.95rem; margin-bottom: 0.6rem; }
  .note { font-size: 0.85rem; color: var(--muted); }
  .bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.55rem; }
  .bars li { display: grid; grid-template-columns: minmax(0, 7.5rem) minmax(0, 1fr) 2.25rem; align-items: center; gap: 0.6rem; font-size: 0.85rem; }
  .bar-label { display: flex; align-items: center; gap: 0.45rem; min-width: 0; overflow-wrap: anywhere; }
  .swatch { flex: none; width: 0.7rem; height: 0.7rem; border-radius: 0.2rem; background: var(--cat); }
  .bar-track { height: 0.8rem; background: var(--head); border-radius: 999px; overflow: hidden; border: 1px solid var(--line); }
  .bar { display: block; height: 100%; background: var(--cat); border-radius: 999px; }
  .bar-value { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
  .secret-count { font-weight: 700; color: var(--warn-fg); background: var(--warn-bg); padding: 0 0.4em; border-radius: 0.25rem; }

  /* Contents */
  .toc ol { list-style: none; margin: 0; padding: 0; }
  .toc > ol > li { margin: 0 0 0.85rem; break-inside: avoid-page; }
  .toc ol ol { margin: 0.2rem 0 0 0.9rem; }
  .toc-row { display: flex; align-items: baseline; gap: 0.4rem; color: var(--fg); text-decoration: none; padding: 0.12rem 0; font-size: 0.88rem; }
  .toc-row:hover .toc-text { text-decoration: underline; color: var(--link); }
  .toc-text { min-width: 0; overflow-wrap: anywhere; }
  .toc-group { font-weight: 700; font-size: 0.98rem; border-bottom: 1px solid var(--line); padding-bottom: 0.2rem; }
  .toc ol ol .toc-row::before { content: ""; flex: none; align-self: center; width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--cat); }
  .leader { flex: 1 1 1.5rem; min-width: 1.5rem; border-bottom: 1.5px dotted var(--line); transform: translateY(-0.28em); }
  .toc-aside { flex: 0 1 auto; max-width: 45%; text-align: right; color: var(--muted); font-size: 0.82rem; font-weight: 400; overflow-wrap: anywhere; }

  /* Groups and resources */
  .group-banner { position: relative; margin: 3rem 0 1rem; padding: 1.1rem 1.35rem 1rem 1.6rem; border-radius: 0.75rem; background: linear-gradient(135deg, var(--brand) 0%, var(--brand-2) 100%); color: #f1f5f9; overflow: hidden; }
  .group-banner::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 6px; background: var(--accent); }
  .group-banner h2 { color: #fff; }
  .group-banner .eyebrow { color: var(--accent); }
  .group-stats { margin: 0.35rem 0 0; color: #c6d3e3; font-size: 0.88rem; }
  .muted-banner { background: var(--head); color: var(--fg); border: 1px solid var(--line); }
  .muted-banner::before { background: var(--muted); }
  .muted-banner h2 { color: var(--fg); }
  .muted-banner .eyebrow, .muted-banner .group-stats { color: var(--muted); }
  .chips { margin: 0.6rem 0 0; display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .chip { font-size: 0.72rem; font-weight: 600; padding: 0.1rem 0.55rem 0.1rem 0.45rem; border-radius: 999px; background: rgb(255 255 255 / 9%); color: #e2e8f0; border-left: 3px solid var(--cat); }
  .resource { position: relative; margin: 1rem 0; padding: 1rem 1.35rem 1.1rem 1.6rem; border-left: 5px solid var(--cat); }
  .res-head { margin-bottom: 0.25rem; }
  .badges { display: flex; flex-wrap: wrap; gap: 0.35rem; margin: 0.45rem 0 0; }
  .badge { display: inline-block; max-width: 100%; overflow-wrap: anywhere; font-size: 0.74rem; font-weight: 600; line-height: 1.5; padding: 0.05rem 0.55rem; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); background: var(--panel); }
  .badge.type { color: var(--fg); background: color-mix(in srgb, var(--cat) 14%, var(--panel)); border-color: color-mix(in srgb, var(--cat) 45%, var(--panel)); }
  .badge.cat { color: var(--cat); border-color: currentColor; }
  .badge.region::before { content: "◉ "; color: var(--muted); }
  .res-nav { margin: 0.4rem 0 0; font-size: 0.82rem; }
  .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0; margin: 0; border: 1px solid var(--line); border-radius: 0.5rem; overflow: hidden; }
  .facts div { min-width: 0; padding: 0.45rem 0.75rem; border-bottom: 1px solid var(--line); background: var(--panel); }
  .facts div:nth-child(odd) { border-right: 1px solid var(--line); }
  .facts div:nth-child(4n+1), .facts div:nth-child(4n+2) { background: var(--zebra); }
  .facts dt { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
  .facts dd { margin: 0.05rem 0 0; font-size: 0.9rem; overflow-wrap: anywhere; word-break: break-word; }

  /* Tables: fixed layout and wrapping cells, so nothing is cut at the page edge. */
  table { width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 0.84rem; }
  th, td { text-align: left; vertical-align: top; padding: 0.38rem 0.6rem; border-top: 1px solid var(--line); white-space: normal; overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
  thead th { border-top: 0; background: var(--head); color: var(--muted); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; }
  thead { display: table-header-group; }
  table.props, table.links, table.list, table.rg { border: 1px solid var(--line); }
  .props tbody tr:nth-child(even), .links tbody tr:nth-child(even), .list tbody tr:nth-child(even), .rg tbody tr:nth-child(even) { background: var(--zebra); }
  .props th[scope="row"] { font-weight: 400; }
  .props code { background: transparent; padding: 0; color: var(--muted); }
  .summary th[scope="row"] { width: 30%; font-weight: 600; color: var(--muted); }
  .summary tr:first-child th, .summary tr:first-child td { border-top: 0; }
  .rg td, .rg thead th:not(:first-child) { text-align: right; font-variant-numeric: tabular-nums; }
  .rel { display: inline-block; max-width: 100%; font-size: 0.78rem; font-weight: 600; padding: 0.05rem 0.5rem; border-radius: 0.35rem; background: var(--head); border: 1px solid var(--line); overflow-wrap: anywhere; }
  .rel.out { border-left: 3px solid var(--link); }
  .rel.in { border-left: 3px solid var(--muted); }
  .type-note { display: block; font-size: 0.78rem; }
  .sev { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 0.5rem; border-radius: 999px; border: 1px solid currentColor; text-transform: uppercase; letter-spacing: 0.04em; }
  .sev.high { color: #b91c1c; } .sev.medium { color: #b45309; } .sev.low { color: #1d4ed8; } .sev.info { color: var(--muted); }
  .secret { font-style: italic; color: var(--warn-fg); background: var(--warn-bg); padding: 0 0.3em; border-radius: 0.25rem; }
  .secrets { background: var(--warn-bg); color: var(--warn-fg); border-left: 4px solid var(--warn-line); border-radius: 0.4rem; padding: 0.55rem 0.8rem; margin: 0.75rem 0 0.25rem; font-size: 0.85rem; }
  .secrets code { background: rgb(255 255 255 / 45%); }
  details > summary { cursor: pointer; margin: 1.1rem 0 0.25rem; font-weight: 700; font-size: 0.88rem; }
  .prop-section h4 { display: flex; align-items: baseline; gap: 0.4rem; }
  .count { font-size: 0.68rem; font-weight: 600; letter-spacing: 0; color: var(--muted); background: var(--head); border: 1px solid var(--line); border-radius: 999px; padding: 0 0.45rem; }
  .end { margin-top: 2rem; text-align: center; font-size: 0.82rem; }

  @media (max-width: 40rem) {
    .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .exec-grid, .facts { grid-template-columns: minmax(0, 1fr); }
    .facts div:nth-child(odd) { border-right: 0; }
    .cover-band, .cover-body { padding-left: 1.25rem; padding-right: 1.25rem; }
  }

  @media print {
    :root { color-scheme: light; --fg: #0f172a; --muted: #4b5568; --bg: #fff; --panel: #fff; --line: #d5dce6; --zebra: #f6f8fb; --head: #eef2f7; --link: #0b5f73; --warn-bg: #fff3cd; --warn-fg: #5c3b00; --warn-line: #d69e2e; --code: #f1f4f8; --brand: #111c2e; --brand-2: #1b2a44; --shadow: none; ${catVars(2)} }
    @page { size: A4; margin: 17mm 13mm 16mm;
      @top-left { content: ${activeBranding()?.organization ? `${cssString(activeBranding().organization)} " · " ` : ''}${cssString(title)}; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: bottom; padding-bottom: 3mm; }
      @top-right { content: ${activeBranding()?.classification ? cssString(activeBranding().classification) : '"Confidential – contains infrastructure details"'}; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: bottom; padding-bottom: 3mm; }
      @bottom-left { content: ${cssString(generator ?? 'SpartanAtlas')} " · read-only"; font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: top; padding-top: 3mm; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt system-ui, sans-serif; color: #64748b; vertical-align: top; padding-top: 3mm; }
    }
    @page :first { margin: 0; @top-left { content: none; } @top-right { content: none; } @bottom-left { content: none; } @bottom-right { content: none; } }
    body { padding: 0; font-size: 9.5pt; line-height: 1.45; background: #fff; }
    main { max-width: none; }
    .back, .res-nav { display: none; }
    a { color: inherit; text-decoration: none; }
    .cover { height: 296mm; margin: 0; border: 0; border-radius: 0; display: flex; flex-direction: column; overflow: hidden; break-after: page; }
    .cover-band { padding: 26mm 20mm 20mm; }
    .brand { margin-bottom: 30mm; }
    .brand img { width: 18mm; height: 18mm; }
    .brand-name { font-size: 16pt; }
    .brand-tag { font-size: 9pt; }
    .cover h1 { font-size: 26pt; }
    .cover .lede { font-size: 11pt; }
    .cover-body { flex: 1; display: flex; flex-direction: column; padding: 14mm 20mm 16mm; }
    .cover-meta { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6mm 10mm; margin-bottom: 12mm; font-size: 10pt; }
    .stats li { padding: 5mm 4mm; }
    .stat-value { font-size: 24pt; }
    .confidential { margin-top: auto; font-size: 8.5pt; }
    .exec, .toc { break-before: page; }
    .page-head { margin-top: 0; }
    .exec-grid { grid-template-columns: minmax(0, 1fr); }
    .panel { padding: 4mm 5mm; break-inside: avoid; }
    .exec-grid { gap: 4mm; }
    .rg-panel { break-inside: auto; }
    .rg-panel h3 { break-after: avoid; }
    .toc.panel { border: 0; padding: 0; break-inside: auto; }
    .toc > ol > li { break-inside: auto; }
    .toc-row { padding: 0.5mm 0; break-inside: avoid; }
    .toc-text { color: var(--fg); }
    .group { break-before: page; }
    .group-banner { margin: 0 0 5mm; padding: 6mm 7mm 5mm 8mm; break-after: avoid; break-inside: avoid; }
    .resource { margin: 0 0 5mm; padding: 4mm 5mm 4mm 6mm; border-radius: 2mm; break-inside: auto; }
    .res-top { break-inside: avoid; }
    h2, h3, h4, summary, .res-head { break-after: avoid; }
    tr, .facts div, .secrets, .badges { break-inside: avoid; }
    .prop-section h4 { break-after: avoid; }
    details > summary { list-style: none; border-top: 1px solid var(--line); padding-top: 2.5mm; }
    details > summary::-webkit-details-marker { display: none; }
    table { font-size: 8.3pt; }
    th, td { padding: 1.2mm 2mm; }
  }
${brandCss(activeBranding())}</style>
</head>
<body>
<main id="top">
${backLink ? `<p class="back"><a href="${esc(backLink.href)}">← ${esc(backLink.label)}</a></p>\n` : ''}<header class="cover" aria-labelledby="report-title">
<div class="cover-band">
${brandCoverHtml(activeBranding(), iconDataUri, 'Cloud inventory and dependency mapping')}
<span class="eyebrow">${esc(t.resourceReport)}</span>
<h1 id="report-title">${esc(title)}</h1>
<p class="lede">${esc(subtitle)}</p>
</div>
<div class="cover-body">
<dl class="cover-meta">
<div><dt>Scope</dt><dd>${esc(scopeText)}</dd></div>
<div><dt>Retrieved</dt><dd>${esc(inventory.retrievedAt ?? 'not recorded')}</dd></div>
<div><dt>Generated by</dt><dd>${esc(generator ?? 'SpartanAtlas')}</dd></div>
<div><dt>Method</dt><dd>${esc(t.method)}</dd></div>
</dl>
<ul class="stats" aria-label="Totals">${stats.map(([label, v]) => `<li${label === 'Secrets hidden' && v ? ' class="warn"' : ''}><span class="stat-value">${v}</span><span class="stat-label">${label}</span></li>`).join('')}</ul>
<p class="confidential" role="note"><span><strong>${esc(classificationSentence(activeBranding()))}</strong> Names, addresses and settings in this report describe the infrastructure in scope. Share it only with people who need it. Secret values are never included.</span></p>
</div>
</header>
<section class="exec" aria-labelledby="exec-h">
<div class="page-head"><span class="eyebrow">Overview</span><h2 id="exec-h">Executive summary</h2></div>
<div class="panel">${table(summary, { cls: 'summary', cols: ['30%', '70%'] })}</div>
<div class="exec-grid">
<div class="panel"><h3>Resources by category</h3><ul class="bars" aria-label="Resources by category">${bars}</ul></div>
<div class="panel rg-panel"><h3>Resources by ${esc(t.group)}</h3>${table(rgRows, { head: [t.Group, 'Resources', 'Links', 'Secrets'], cls: 'rg', cols: ['49%', '17%', '17%', '17%'] })}</div>
</div>
<p class="note">Values that look like passwords, keys, tokens or connection strings are replaced with “${esc(SECRET_MARK)}”. Only the names of those properties are listed. ${esc(profile.text.shownAsReturned)} A link counts once for each ${esc(t.group)} it touches.</p>
</section>
<nav class="toc panel" aria-labelledby="toc-h"><div class="page-head"><span class="eyebrow">${plural(groups.length, t.group)} · ${plural(count, 'resource')}</span><h2 id="toc-h">Contents</h2></div><ol>${toc}</ol></nav>
${body}
${runtimeHtml(graph, { esc })}
${kids.orphans()}
${outsideList}
<p class="muted end">Generated by SpartanAtlas. ${esc(profile.text.nothingChanged)}</p>
</main>
</body>
</html>
`;
}
