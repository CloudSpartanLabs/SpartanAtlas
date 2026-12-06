// The explorer: one self-contained page to search and filter every resource in an
// inventory, and to trace what a resource depends on and what could be affected
// if it failed. Offline like every other page: the data is embedded as JSON, the
// script is inline, and nothing is fetched.
//
// Every value is written to the page with textContent, never as HTML, so a
// resource name or tag can never run as markup.

import { profileOf } from '../providers/registry.mjs';
import { isChildRecord, resourceCounts, resourceCountText } from '../graph/child-records.mjs';
import { scopeGovernanceLines } from '../report/governance-sections.mjs';
import { governanceIndex } from '../analysis/access.mjs';
import { scriptSrcOf } from './csp.mjs';

// Where the policy's script-src goes once the page is put together (see the end of explorerPage).
const SCRIPT_SRC_SLOT = "script-src 'spartanatlas-script-hash'";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// JSON inside a <script> element: "<" must not be able to close the element.
const embed = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const SEVERITY_RANK = { high: 3, medium: 2, low: 1, info: 0 };

/**
 * @param opts.graph        validated graph
 * @param opts.title        page title
 * @param opts.subtitle     one line under the title
 * @param opts.relationText { kind: wording } for links
 * @param opts.direction    { kind: 'from-depends-on-to' | 'to-depends-on-from' | 'both' }, plus `default`
 * @param opts.headline     Map(nodeId -> one-line fact)
 * @param opts.diagramHref  (node) => href of the diagram that shows it, or null
 * @param opts.detailsHref  (node) => href of its details, or null
 * @param opts.backLink     optional { href, label }
 * @param opts.generator    generator meta value
 * @param opts.iconDataUri  optional page icon
 */
export function explorerPage({ graph, title, subtitle, relationText = {}, direction = {}, nonTransitive = [], headline = new Map(), diagramHref = () => null, detailsHref = () => null, backLink, generator, iconDataUri, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const accountName = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [String(c.nativeId ?? '').split('/').pop().toLowerCase(), c.name]));
  const index = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const findingsByNode = new Map();
  for (const f of graph.findings ?? []) {
    if (f.node == null) continue;
    if (!findingsByNode.has(f.node)) findingsByNode.set(f.node, []);
    findingsByNode.get(f.node).push(f);
  }
  // Governance detail per resource (only when the inventory has it): lines are shared
  // between resources, so each resource carries indexes into one list.
  const govIndex = graph.governance ? governanceIndex(graph) : null;
  const govLines = [];
  const govLineAt = new Map();
  const lineIds = (lines) => (lines === null ? null : lines.map((l) => { if (!govLineAt.has(l)) { govLineAt.set(l, govLines.length); govLines.push(l); } return govLineAt.get(l); }));
  const governanceOf = (n) => {
    if (!govIndex || n.status !== 'resolved') return undefined;
    const g = scopeGovernanceLines(graph, { kind: 'resource', id: n.id, node: n.id, name: n.name }, { profile, index: govIndex });
    return { a: lineIds(g.access), p: lineIds(g.policy), l: lineIds(g.locks) };
  };
  const ownerName = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const nodes = graph.nodes.map((n) => {
    const fs = findingsByNode.get(n.id) ?? [];
    const top = fs.reduce((m, f) => Math.max(m, SEVERITY_RANK[f.severity] ?? 0), -1);
    return {
      n: n.name,
      // A child record says what it is part of, so a search for the resource finds its parts beside it.
      t: isChildRecord(n) && ownerName.get(n.details.childOf) ? `${n.typeLabel} (part of ${ownerName.get(n.details.childOf)})` : n.typeLabel,
      ty: n.type,
      c: n.category,
      g: n.scope?.group ?? '',
      a: n.scope?.account ? (accountName.get(String(n.scope.account).toLowerCase()) ?? n.scope.account) : '',
      r: n.scope?.region ?? '',
      s: n.status === 'resolved' ? 1 : 0,
      id: n.nativeId ?? n.id,
      tg: n.details?.tags ?? null,
      h: headline.get(n.id) ?? '',
      d: diagramHref(n) ?? '',
      p: detailsHref(n) ?? '',
      f: fs.map((f) => ({ s: f.severity, c: f.certainty, o: f.source, t: f.title, d: f.detail ?? '' })),
      sv: top,
      gv: governanceOf(n),
    };
  });
  const edges = graph.edges.map((e) => ({
    f: index.get(e.from),
    t: index.get(e.to),
    k: e.kind,
    i: e.derivation === 'inferred' ? 1 : 0,
    b: e.basis ?? '',
    c: e.confidence ?? '',
    e: e.evidence?.[0]?.field ?? '',
    w: e.reason ?? '',
  }));
  const orphanFindings = (graph.findings ?? []).filter((f) => f.node == null).map((f) => ({ s: f.severity, c: f.certainty, o: f.source, t: f.title, d: f.detail ?? '', x: f.target ?? '' }));
  // The words the page's script shows: what the provider calls an account and a group, and who reports findings.
  const words = {
    account: t.account, accounts: t.accounts, Account: t.Account, group: t.group, groups: t.groups, Group: t.Group,
    sources: Object.fromEntries(Object.entries(profile.findingSources).map(([id, s]) => [id, s.label])),
    // What the list counts: child records are in it, and are never called resources.
    items: resourceCounts(graph).childRecords ? 'resources and child records' : 'resources',
  };
  const data = { nodes, edges, rel: relationText, dir: direction, stop: nonTransitive, loose: orphanFindings, words, ...(govIndex ? { gov: govLines } : {}) };

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; ${SCRIPT_SRC_SLOT}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator ?? 'SpartanAtlas')}">
<meta name="description" content="${esc(`Search, filter and trace ${resourceCountText(graph)}, and ${graph.edges.length} links.`)}">
${iconDataUri ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #526077; --bg: #eef1f5; --panel: #ffffff; --line: #dfe5ee; --head: #f1f4f9; --link: #0e7490; --brand: #111c2e; --brand-2: #1b2a44; --accent: #5ed6b4; --sel: #e0f2fe; --high: #b91c1c; --medium: #b45309; --low: #1d4ed8; --info: #475569;
    --c-compute: #2563eb; --c-network: #0e7490; --c-storage: #7c3aed; --c-security: #dc2626; --c-identity: #c026d3; --c-data: #ea580c; --c-integration: #15803d; --c-management: #475569; --c-other: #94a3b8; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #9aa8bd; --bg: #0b1220; --panel: #111a2e; --line: #24324f; --head: #172442; --link: #67e8f9; --sel: #12314a; --high: #f87171; --medium: #fbbf24; --low: #93c5fd; --info: #94a3b8;
    --c-compute: #60a5fa; --c-network: #22d3ee; --c-storage: #a78bfa; --c-security: #f87171; --c-identity: #e879f9; --c-data: #fb923c; --c-integration: #4ade80; --c-management: #94a3b8; --c-other: #cbd5e1; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  :focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 3px; }
  header.top { background: linear-gradient(135deg, var(--brand), var(--brand-2)); color: #f1f5f9; padding: 1.1rem 1.5rem 1.2rem; border-bottom: 4px solid var(--accent); }
  header.top h1 { margin: 0; font-size: 1.45rem; line-height: 1.2; color: #fff; }
  header.top p { margin: 0.25rem 0 0; color: #c6d3e3; font-size: 0.9rem; }
  header.top a { color: #a5f3fc; }
  .back { font-size: 0.85rem; margin: 0 0 0.4rem !important; }
  .layout { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 1rem; padding: 1rem 1.5rem 2rem; align-items: start; }
  @media (max-width: 62rem) { .layout { grid-template-columns: minmax(0, 1fr); } }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; padding: 1rem 1.1rem; min-width: 0; }
  h2 { margin: 0 0 0.6rem; font-size: 1.05rem; }
  h3 { margin: 1.1rem 0 0.4rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr)); gap: 0.6rem; margin-bottom: 0.75rem; }
  label { display: block; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
  input[type="search"], input[type="text"], select { width: 100%; margin-top: 0.2rem; padding: 0.45rem 0.55rem; font: inherit; color: var(--fg); background: var(--panel); border: 1px solid var(--line); border-radius: 0.45rem; }
  .search { grid-column: 1 / -1; }
  .checks { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; align-items: center; font-size: 0.85rem; margin-bottom: 0.6rem; }
  .checks label { display: inline-flex; gap: 0.35rem; align-items: center; text-transform: none; letter-spacing: 0; font-weight: 500; font-size: 0.85rem; color: var(--fg); }
  button { font: inherit; color: var(--fg); background: var(--head); border: 1px solid var(--line); border-radius: 0.45rem; padding: 0.35rem 0.75rem; cursor: pointer; }
  button:hover { border-color: var(--link); }
  .count { color: var(--muted); font-size: 0.85rem; margin: 0 0 0.4rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.86rem; table-layout: fixed; }
  th, td { text-align: left; padding: 0.4rem 0.5rem; border-top: 1px solid var(--line); overflow-wrap: anywhere; vertical-align: top; }
  thead th { border-top: 0; background: var(--head); color: var(--muted); font-size: 0.7rem; letter-spacing: 0.05em; text-transform: uppercase; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: var(--head); }
  tbody tr[aria-selected="true"] { background: var(--sel); }
  .rowbtn { all: unset; cursor: pointer; font-weight: 600; color: var(--link); }
  .dot { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 50%; margin-right: 0.4rem; background: var(--c-other); }
  .sev { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 0.45rem; border-radius: 999px; border: 1px solid currentColor; text-transform: uppercase; letter-spacing: 0.04em; }
  .sev.high { color: var(--high); } .sev.medium { color: var(--medium); } .sev.low { color: var(--low); } .sev.info { color: var(--info); }
  .muted { color: var(--muted); }
  .small { font-size: 0.8rem; }
  .facts { margin: 0; display: grid; grid-template-columns: 8rem minmax(0, 1fr); gap: 0.2rem 0.75rem; font-size: 0.88rem; }
  .facts dt { color: var(--muted); }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  ul.plain { list-style: none; margin: 0; padding: 0; }
  ul.plain li { padding: 0.35rem 0; border-top: 1px solid var(--line); font-size: 0.87rem; overflow-wrap: anywhere; }
  ul.plain li:first-child { border-top: 0; }
  .tag { display: inline-block; font-size: 0.75rem; padding: 0 0.45rem; margin: 0 0.25rem 0.25rem 0; border: 1px solid var(--line); border-radius: 999px; background: var(--head); }
  .hop { font-size: 0.72rem; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 0.4rem; margin-left: 0.35rem; white-space: nowrap; }
  .hop.inferred { border-style: dashed; }
  svg.focus { width: 100%; height: auto; display: block; margin-top: 0.25rem; }
  svg.focus text { font: 11px system-ui, sans-serif; fill: var(--fg); }
  svg.focus .box { fill: var(--panel); stroke: var(--line); stroke-width: 1.2; rx: 6; cursor: pointer; }
  svg.focus .box.center { stroke: var(--link); stroke-width: 2.2; fill: var(--sel); }
  svg.focus .wire { stroke: var(--muted); stroke-width: 1.1; fill: none; }
  svg.focus .wire.inferred { stroke-dasharray: 4 3; }
  svg.focus .sub { fill: var(--muted); font-size: 9.5px; }
  svg.focus .colhead { fill: var(--muted); font-weight: 700; font-size: 10px; letter-spacing: 0.06em; }
  .note { font-size: 0.82rem; color: var(--muted); margin: 0.6rem 0 0; }
  .empty { color: var(--muted); padding: 1.5rem 0; text-align: center; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.75rem 0 0; }
  .tabs button[aria-pressed="true"] { background: var(--sel); border-color: var(--link); font-weight: 600; }
</style>
</head>
<body>
<header class="top">
${backLink ? `<p class="back"><a href="${esc(backLink.href)}">← ${esc(backLink.label)}</a></p>\n` : ''}<h1>${esc(title)}</h1>
<p>${esc(subtitle)}</p>
</header>
<div class="layout">
<section class="panel" aria-labelledby="find-h">
  <h2 id="find-h">Find resources</h2>
  <div class="filters">
    <div class="search"><label for="q">Search name, type, ID or tag</label><input type="search" id="q" autocomplete="off" spellcheck="false" placeholder="for example: vm-web, storage, 10.1.2, env=prod"></div>
    <div><label for="f-account">${esc(t.Account)}</label><select id="f-account"></select></div>
    <div><label for="f-group">${esc(t.Group)}</label><select id="f-group"></select></div>
    <div><label for="f-type">Type</label><select id="f-type"></select></div>
    <div><label for="f-region">Region</label><select id="f-region"></select></div>
    <div><label for="f-tag">Tag</label><select id="f-tag"></select></div>
    <div><label for="f-sev">Findings</label><select id="f-sev"><option value="">Any</option><option value="any">Has findings</option><option value="3">High</option><option value="2">Medium or higher</option><option value="1">Low or higher</option></select></div>
  </div>
  <div class="checks">
    <label><input type="checkbox" id="f-cross"> Linked to another ${esc(t.group)}</label>
    <label><input type="checkbox" id="f-outside"> Include resources not in this inventory</label>
    <button type="button" id="reset">Clear filters</button>
  </div>
  <p class="count" id="count" role="status" aria-live="polite"></p>
  <table>
    <colgroup><col style="width:34%"><col style="width:24%"><col style="width:24%"><col style="width:18%"></colgroup>
    <thead><tr><th scope="col">Resource</th><th scope="col">Type</th><th scope="col">${esc(t.Group)}</th><th scope="col">Findings</th></tr></thead>
    <tbody id="rows"></tbody>
  </table>
  <p><button type="button" id="more" hidden>Show more</button></p>
</section>
<section class="panel" aria-labelledby="sel-h" id="detail">
  <h2 id="sel-h">Select a resource</h2>
  <p class="muted">Choose a resource on the left to see its facts, its findings, what it depends on, and what could be affected if it failed or changed.</p>
</section>
</div>
<script type="application/json" id="atlas-data">${embed(data)}</script>
<script>
(function () {
  'use strict';
  var D = JSON.parse(document.getElementById('atlas-data').textContent);
  var W = D.words;
  var N = D.nodes, E = D.edges, PAGE = 200, shown = PAGE, selected = -1, mode = 'needs';
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined && text !== null) x.textContent = String(text); return x; };
  var SEV = ['info', 'low', 'medium', 'high'];
  var relText = function (k) { return D.rel[k] || k; };

  // Which end of a link needs the other. needs[i]: what i depends on. feeds[i]: what depends on i.
  var needs = N.map(function () { return []; }), feeds = N.map(function () { return []; });
  var out = N.map(function () { return []; }), inn = N.map(function () { return []; });
  E.forEach(function (e, idx) {
    out[e.f].push(idx); inn[e.t].push(idx);
    var d = D.dir[e.k] || D.dir['default'] || 'from-depends-on-to';
    if (d === 'from-depends-on-to' || d === 'both') { needs[e.f].push({ to: e.t, e: idx }); feeds[e.t].push({ to: e.f, e: idx }); }
    if (d === 'to-depends-on-from' || d === 'both') { needs[e.t].push({ to: e.f, e: idx }); feeds[e.f].push({ to: e.t, e: idx }); }
  });
  var cross = N.map(function () { return false; });
  E.forEach(function (e) { var a = N[e.f], b = N[e.t]; if (a.s && b.s && (a.g !== b.g || a.a !== b.a)) { cross[e.f] = true; cross[e.t] = true; } });

  var STOP = {}; (D.stop || []).forEach(function (k) { STOP[k] = true; });

  // Breadth-first walk. Returns [{ i, hops, inferred, via }] nearest first.
  function walk(start, adj, limit) {
    var seen = {}, ended = {}; seen[start] = true;
    var queue = [{ i: start, hops: 0, inferred: false }], res = [];
    while (queue.length) {
      var cur = queue.shift();
      if (cur.hops >= limit) continue;
      if (cur.end) continue;
      adj[cur.i].forEach(function (step) {
        var edge = E[step.e];
        // A peering or DNS link reaches the far end and stops there: what lives inside
        // the far network keeps working. An ordinary link to the same resource continues.
        var stops = STOP[edge.k] === true;
        if (seen[step.to]) {
          if (ended[step.to] && !stops) { ended[step.to] = false; queue.push({ i: step.to, hops: cur.hops + 1, inferred: cur.inferred || !!edge.i || !N[step.to].s }); }
          return;
        }
        seen[step.to] = true;
        var item = { i: step.to, hops: cur.hops + 1, inferred: cur.inferred || !!edge.i || !N[step.to].s, via: cur.i, e: step.e, end: stops };
        if (stops) ended[step.to] = true;
        res.push(item); queue.push(item);
      });
    }
    return res;
  }

  function fill(select, values, all) {
    select.textContent = '';
    var o = el('option', null, all); o.value = ''; select.appendChild(o);
    values.forEach(function (v) { var x = el('option', null, v); x.value = v; select.appendChild(x); });
  }
  var uniq = function (list) { var s = {}; list.forEach(function (v) { if (v) s[v] = true; }); return Object.keys(s).sort(function (a, b) { return a.localeCompare(b); }); };
  fill($('f-account'), uniq(N.map(function (n) { return n.a; })), 'All ' + W.accounts);
  fill($('f-group'), uniq(N.map(function (n) { return n.g; })), 'All ' + W.groups);
  fill($('f-type'), uniq(N.map(function (n) { return n.t; })), 'All types');
  fill($('f-region'), uniq(N.map(function (n) { return n.r; })), 'All regions');
  var tagPairs = [];
  N.forEach(function (n) { if (n.tg) Object.keys(n.tg).forEach(function (k) { tagPairs.push(k + '=' + n.tg[k]); }); });
  fill($('f-tag'), uniq(tagPairs), 'Any tag');

  function matches() {
    var q = $('q').value.trim().toLowerCase(), words = q ? q.split(/\\s+/) : [];
    var a = $('f-account').value, g = $('f-group').value, t = $('f-type').value, r = $('f-region').value, tag = $('f-tag').value, sv = $('f-sev').value;
    var wantCross = $('f-cross').checked, outside = $('f-outside').checked;
    var res = [];
    for (var i = 0; i < N.length; i++) {
      var n = N[i];
      if (!n.s && !outside) continue;
      if (a && n.a !== a) continue;
      if (g && n.g !== g) continue;
      if (t && n.t !== t) continue;
      if (r && n.r !== r) continue;
      if (wantCross && !cross[i]) continue;
      if (sv === 'any' && n.f.length === 0) continue;
      if (sv && sv !== 'any' && n.sv < Number(sv)) continue;
      if (tag) { var p = tag.indexOf('='), k = tag.slice(0, p), v = tag.slice(p + 1); if (!n.tg || String(n.tg[k]) !== v) continue; }
      if (words.length) {
        var hay = (n.n + ' ' + n.t + ' ' + n.ty + ' ' + n.id + ' ' + n.g + ' ' + n.a + ' ' + n.r + ' ' + n.h + ' ' + (n.tg ? Object.keys(n.tg).map(function (k2) { return k2 + '=' + n.tg[k2]; }).join(' ') : '')).toLowerCase();
        var ok = true;
        for (var w = 0; w < words.length; w++) if (hay.indexOf(words[w]) < 0) { ok = false; break; }
        if (!ok) continue;
      }
      res.push(i);
    }
    res.sort(function (x, y) { return N[x].n.localeCompare(N[y].n) || N[x].g.localeCompare(N[y].g); });
    return res;
  }

  function sevBadge(rank) { var b = el('span', 'sev ' + SEV[rank], SEV[rank]); return b; }

  function render() {
    var list = matches(), body = $('rows');
    body.textContent = '';
    $('count').textContent = list.length + ' of ' + N.filter(function (n) { return n.s; }).length + ' ' + W.items + (list.length > shown ? ', showing the first ' + shown : '');
    list.slice(0, shown).forEach(function (i) {
      var n = N[i], tr = el('tr');
      tr.setAttribute('aria-selected', i === selected ? 'true' : 'false');
      var th = el('th'); th.scope = 'row';
      var dot = el('span', 'dot'); dot.style.background = 'var(--c-' + (n.c || 'other') + ')'; th.appendChild(dot);
      var b = el('button', 'rowbtn', n.n); b.type = 'button'; b.addEventListener('click', function (ev) { ev.stopPropagation(); select(i); });
      th.appendChild(b);
      if (!n.s) th.appendChild(el('span', 'hop', 'not in inventory'));
      tr.appendChild(th);
      tr.appendChild(el('td', null, n.t));
      tr.appendChild(el('td', null, n.g || '—'));
      var td = el('td');
      if (n.f.length) { td.appendChild(sevBadge(n.sv)); td.appendChild(document.createTextNode(' ' + n.f.length)); } else td.appendChild(el('span', 'muted', '—'));
      tr.appendChild(td);
      tr.addEventListener('click', function () { select(i); });
      body.appendChild(tr);
    });
    if (!list.length) { var tr = el('tr'), td = el('td', 'empty', 'No resource matches these filters.'); td.colSpan = 4; tr.appendChild(td); body.appendChild(tr); }
    $('more').hidden = list.length <= shown;
  }

  function resourceLine(item, label) {
    var n = N[item.i], li = el('li');
    var b = el('button', 'rowbtn', n.n); b.type = 'button'; b.addEventListener('click', function () { select(item.i); });
    li.appendChild(b);
    li.appendChild(el('span', 'muted', ' ' + n.t + (n.g ? ' · ' + n.g : '')));
    if (label) li.appendChild(el('span', 'hop' + (item.inferred ? ' inferred' : ''), label));
    return li;
  }

  function focusSvg(i, left, right) {
    var NS = 'http://www.w3.org/2000/svg', W = 660, BW = 190, BH = 34, GAP = 10, MAX = 9;
    var L = left.slice(0, MAX), R = right.slice(0, MAX);
    var rows = Math.max(L.length, R.length, 1), H = 34 + rows * (BH + GAP) + 10;
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'focus'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', N[i].n + ': ' + left.length + ' resources it depends on, ' + right.length + ' that depend on it');
    var mk = function (tag, attrs, text) { var x = document.createElementNS(NS, tag); Object.keys(attrs).forEach(function (k) { x.setAttribute(k, attrs[k]); }); if (text !== undefined) x.textContent = text; return x; };
    var clip = function (s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; };
    var box = function (x, y, idx, center) {
      var g = mk('g', {}), n = N[idx];
      var r = mk('rect', { x: x, y: y, width: BW, height: BH, 'class': 'box' + (center ? ' center' : '') });
      g.appendChild(r);
      g.appendChild(mk('text', { x: x + 8, y: y + 14 }, clip(n.n, 28)));
      g.appendChild(mk('text', { x: x + 8, y: y + 27, 'class': 'sub' }, clip(n.t, 32)));
      g.addEventListener('click', function () { select(idx); });
      return g;
    };
    svg.appendChild(mk('text', { x: 0, y: 12, 'class': 'colhead' }, 'DEPENDS ON'));
    svg.appendChild(mk('text', { x: W - BW, y: 12, 'class': 'colhead' }, 'DEPENDED ON BY'));
    var cy = 24 + ((rows * (BH + GAP) - GAP) - BH) / 2, cx = (W - BW) / 2;
    L.forEach(function (it, k) {
      var y = 24 + k * (BH + GAP);
      svg.appendChild(mk('path', { d: 'M' + BW + ' ' + (y + BH / 2) + ' C' + (BW + 30) + ' ' + (y + BH / 2) + ' ' + (cx - 30) + ' ' + (cy + BH / 2) + ' ' + cx + ' ' + (cy + BH / 2), 'class': 'wire' + (it.inferred ? ' inferred' : '') }));
      svg.appendChild(box(0, y, it.i, false));
    });
    R.forEach(function (it, k) {
      var y = 24 + k * (BH + GAP);
      svg.appendChild(mk('path', { d: 'M' + (cx + BW) + ' ' + (cy + BH / 2) + ' C' + (cx + BW + 30) + ' ' + (cy + BH / 2) + ' ' + (W - BW - 30) + ' ' + (y + BH / 2) + ' ' + (W - BW) + ' ' + (y + BH / 2), 'class': 'wire' + (it.inferred ? ' inferred' : '') }));
      svg.appendChild(box(W - BW, y, it.i, false));
    });
    svg.appendChild(box(cx, cy, i, true));
    return svg;
  }

  function select(i) {
    selected = i;
    var n = N[i], box = $('detail');
    box.textContent = '';
    var h = el('h2', null, n.n); h.id = 'sel-h'; box.appendChild(h);
    var p = el('p', 'muted small', n.t + (n.s ? '' : ' · not in this inventory: a field names it, but it was not read'));
    box.appendChild(p);
    var dl = el('dl', 'facts');
    var fact = function (k, v) { if (!v) return; dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', null, v)); };
    fact(W.Account, n.a); fact(W.Group, n.g); fact('Region', n.r); fact('Key fact', n.h); fact('Resource ID', n.id);
    box.appendChild(dl);
    if (n.tg) { var tw = el('p'); Object.keys(n.tg).forEach(function (k) { tw.appendChild(el('span', 'tag', k + '=' + n.tg[k])); }); box.appendChild(tw); }
    var links = el('p', 'small');
    if (n.d) { var a1 = el('a', null, 'Show on diagram'); a1.href = n.d; links.appendChild(a1); }
    if (n.d && n.p) links.appendChild(document.createTextNode(' · '));
    if (n.p) { var a2 = el('a', null, 'All properties'); a2.href = n.p; links.appendChild(a2); }
    if (n.d || n.p) box.appendChild(links);

    var direct = { needs: walk(i, needs, 1), feeds: walk(i, feeds, 1) };
    box.appendChild(focusSvg(i, direct.needs, direct.feeds));
    if (direct.needs.length > 9 || direct.feeds.length > 9) box.appendChild(el('p', 'note', 'The picture shows the first nine on each side. The lists below are complete.'));

    box.appendChild(el('h3', null, 'Findings'));
    if (n.f.length) {
      var ul = el('ul', 'plain');
      n.f.slice().sort(function (x, y) { return SEV.indexOf(y.s) - SEV.indexOf(x.s); }).forEach(function (f) {
        var li = el('li'); li.appendChild(sevBadge(SEV.indexOf(f.s)));
        li.appendChild(el('strong', null, ' ' + f.t));
        li.appendChild(el('div', 'muted small', (f.c === 'reported' ? 'Reported by ' + sourceName(f.o) : 'Potential: read from configuration by SpartanAtlas') + (f.d ? '. ' + f.d : '')));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    } else box.appendChild(el('p', 'muted small', 'None recorded for this resource.'));

    if (n.gv) {
      [['a', 'Access at or above this scope', 'Role assignments were not read. This is not the same as none.', 'No role assignment at or above this scope was returned.'],
        ['p', 'Policy state', 'Policy assignments were not read. This is not the same as none.', 'No policy assignment on or above this scope was returned.'],
        ['l', 'Locks', 'Locks were not read. This is not the same as no lock.', 'No lock on or above this scope was returned.']].forEach(function (part) {
        box.appendChild(el('h3', null, part[1]));
        var ids = n.gv[part[0]];
        if (ids === null || ids === undefined) { box.appendChild(el('p', 'muted small', part[2])); return; }
        if (!ids.length) { box.appendChild(el('p', 'muted small', part[3])); return; }
        var gl = el('ul', 'plain');
        ids.forEach(function (k) { gl.appendChild(el('li', 'small', D.gov[k])); });
        box.appendChild(gl);
        if (part[0] === 'a') box.appendChild(el('p', 'muted small', 'Assigned, not effective: deny rules, conditions, group membership and time-limited activation are not read.'));
      });
    }

    var tabs = el('div', 'tabs');
    [['needs', 'What it depends on'], ['feeds', 'What could be affected'], ['links', 'Links and their source fields']].forEach(function (t) {
      var b = el('button', null, t[1]); b.type = 'button'; b.setAttribute('aria-pressed', mode === t[0] ? 'true' : 'false');
      b.addEventListener('click', function () { mode = t[0]; select(i); });
      tabs.appendChild(b);
    });
    box.appendChild(tabs);
    var pane = el('div'); box.appendChild(pane);
    if (mode === 'links') {
      var ul2 = el('ul', 'plain');
      out[i].forEach(function (idx) { var e = E[idx]; var li = resourceLine({ i: e.t, inferred: !!e.i }, e.i ? (e.b === 'configuration-derived' ? 'derived from configuration' : e.b === 'runtime-observed' ? 'recorded in telemetry' : 'inferred') + (e.c ? ', ' + e.c + ' confidence' : '') : (e.b === 'unresolved' ? 'unresolved' : null)); li.insertBefore(el('span', 'muted', relText(e.k) + ' → '), li.firstChild); li.appendChild(el('div', 'muted small', e.i ? e.w : 'Field: ' + e.e)); ul2.appendChild(li); });
      inn[i].forEach(function (idx) { var e = E[idx]; var li = resourceLine({ i: e.f, inferred: !!e.i }, e.i ? (e.b === 'configuration-derived' ? 'derived from configuration' : e.b === 'runtime-observed' ? 'recorded in telemetry' : 'inferred') + (e.c ? ', ' + e.c + ' confidence' : '') : (e.b === 'unresolved' ? 'unresolved' : null)); li.appendChild(el('span', 'muted', ' ' + relText(e.k) + ' this resource')); li.appendChild(el('div', 'muted small', e.i ? e.w : 'Field: ' + e.e)); ul2.appendChild(li); });
      if (!ul2.children.length) pane.appendChild(el('p', 'muted small', 'No links found in the inventory.')); else pane.appendChild(ul2);
    } else {
      var all = walk(i, mode === 'needs' ? needs : feeds, 6);
      var intro = mode === 'needs'
        ? 'Resources this one needs, directly or through others. If one of them failed, this resource could be affected.'
        : 'Resources that need this one, directly or through others. This is a potential impact read from configuration, not a prediction: check before acting on it.';
      pane.appendChild(el('p', 'note', intro));
      if (!all.length) pane.appendChild(el('p', 'muted small', mode === 'needs' ? 'Nothing found that it depends on.' : 'Nothing found that depends on it.'));
      else {
        var groups = {}; all.forEach(function (it) { var g = N[it.i].g || '(no ' + W.group + ')'; groups[g] = (groups[g] || 0) + 1; });
        pane.appendChild(el('p', 'small', all.length + ' resources in ' + Object.keys(groups).length + ' ' + W.groups + '; ' + all.filter(function (x) { return x.inferred; }).length + ' reached through an inferred link or a resource that was not read.'));
        var ul3 = el('ul', 'plain');
        all.forEach(function (it) { ul3.appendChild(resourceLine(it, (it.hops === 1 ? 'direct' : it.hops + ' steps') + (it.inferred ? ', inferred' : ''))); });
        pane.appendChild(ul3);
      }
    }
    render();
    if (window.matchMedia('(max-width: 62rem)').matches) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try { history.replaceState(null, '', '#r=' + encodeURIComponent(n.id)); } catch (err) { /* file: pages may refuse */ }
  }
  function sourceName(o) { return W.sources[o] || o; }

  ['q', 'f-account', 'f-group', 'f-type', 'f-region', 'f-tag', 'f-sev', 'f-cross', 'f-outside'].forEach(function (id) {
    $(id).addEventListener(id === 'q' ? 'input' : 'change', function () { shown = PAGE; render(); });
  });
  $('reset').addEventListener('click', function () {
    $('q').value = ''; ['f-account', 'f-group', 'f-type', 'f-region', 'f-tag', 'f-sev'].forEach(function (id) { $(id).value = ''; });
    $('f-cross').checked = false; $('f-outside').checked = false; shown = PAGE; render();
  });
  $('more').addEventListener('click', function () { shown += PAGE; render(); });

  render();
  var m = /^#r=(.+)$/.exec(location.hash);
  if (m) { var want = decodeURIComponent(m[1]).toLowerCase(); for (var i = 0; i < N.length; i++) if (String(N[i].id).toLowerCase() === want) { select(i); break; } }
})();
</script>
</body>
</html>
`;
  // The policy allows the page's one script by its SHA-256 and nothing else.
  return html.replace(SCRIPT_SRC_SLOT, () => scriptSrcOf(html));
}
