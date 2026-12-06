// Network topology page: every virtual network with its address space, its
// subnets and what is placed in each, how networks are peered, and the gateways,
// firewalls, routes and private DNS zones around them.
//
// Built from the graph only, by link kind, so every statement traces to a field:
//   contains            network -> subnet
//   subnet              resource -> the subnet it is placed in
//   network-interface   virtual machine -> its interface
//   public-ip, network-security-group, route-table, nat-gateway
//   peering, gateway, local-gateway, circuit, dns-link, next-hop
// Nested boxes rather than a drawn graph: it stays readable at any size and prints.

import { createHash } from 'node:crypto';
import { reportShell, section, table, esc, plural, scopeText } from './shell.mjs';
import { profileOf, hasRole } from '../providers/registry.mjs';

const CSS = `
  .net { border: 2px solid var(--link); border-radius: 0.9rem; background: var(--panel); margin: 1rem 0; overflow: hidden; }
  .net-head { background: var(--head); padding: 0.8rem 1.1rem; border-bottom: 1px solid var(--line); }
  .net-head h3 { margin: 0; font-size: 1.1rem; }
  .net-head .space { font: 600 0.9rem ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--link); }
  .chips { list-style: none; margin: 0.5rem 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.4rem; }
  .chips li { font-size: 0.78rem; border: 1px solid var(--line); border-radius: 999px; padding: 0.05rem 0.6rem; background: var(--panel); }
  .chips li.peer { border-color: var(--link); }
  .subnets { display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); gap: 0.75rem; padding: 0.9rem 1.1rem 1.1rem; }
  .subnet { border: 1px dashed var(--muted); border-radius: 0.6rem; padding: 0.6rem 0.75rem; min-width: 0; }
  .subnet h4 { margin: 0; font-size: 0.92rem; overflow-wrap: anywhere; }
  .subnet .prefix { font: 600 0.8rem ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--link); }
  .guard { margin: 0.35rem 0 0; font-size: 0.78rem; color: var(--muted); }
  .guard.none { color: var(--medium); }
  .placed { list-style: none; margin: 0.5rem 0 0; padding: 0; display: grid; gap: 0.3rem; }
  .placed li { font-size: 0.84rem; border-left: 3px solid var(--line); padding-left: 0.5rem; overflow-wrap: anywhere; }
  .placed li.public { border-left-color: var(--high); }
  .placed .ip { font: 0.78rem ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .pub { font-size: 0.7rem; font-weight: 700; color: var(--high); border: 1px solid currentColor; border-radius: 999px; padding: 0 0.4rem; margin-left: 0.3rem; }
  .map { width: 100%; height: auto; display: block; }
  .map text { font: 12px system-ui, sans-serif; fill: var(--fg); }
  .map .sub { font-size: 10.5px; fill: var(--muted); }
  .map rect { fill: var(--head); stroke: var(--link); stroke-width: 1.5; }
  .map rect.ext { stroke: var(--muted); stroke-dasharray: 4 3; }
  .map line { stroke: var(--link); stroke-width: 1.5; }
  .map line.vpn { stroke: var(--muted); stroke-dasharray: 5 4; }
  .fold { margin: 1rem 0; }
  .fold > summary { cursor: pointer; font-weight: 600; padding: 0.35rem 0.2rem; overflow-wrap: anywhere; }
  .fold > summary .space { font: 600 0.85rem ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--link); }
  .fold > .net { margin-top: 0.3rem; }
  .more { margin: 0 1.1rem 1rem; }
  .more > summary { cursor: pointer; font-size: 0.9rem; font-weight: 600; }
  .more h5 { margin: 0.9rem 0 0.3rem; font-size: 0.88rem; }
  .more table, .wide table { font-size: 0.82rem; }
  .more td, .more th, .wide td, .wide th { overflow-wrap: anywhere; }
  .facts-lines { list-style: none; margin: 0.4rem 0 0; padding: 0; font-size: 0.78rem; color: var(--muted); display: grid; gap: 0.15rem; }
  .facts-lines li { overflow-wrap: anywhere; }
  .flag { font-size: 0.78rem; font-weight: 600; border: 1px solid currentColor; border-radius: 0.4rem; padding: 0 0.35rem; display: inline-block; }
  .flag.warn { color: var(--medium); }
  .flag.info { color: var(--link); }
  .find { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin: 0 0 0.75rem; font-size: 0.9rem; }
  .find input { font: inherit; padding: 0.3rem 0.55rem; border: 1px solid var(--line); border-radius: 0.4rem; background: var(--panel); color: var(--fg); min-width: 16rem; max-width: 100%; }
  .hidden-by-find { display: none; }
  @media print { .find { display: none; } .hidden-by-find { display: revert; } .fold::details-content, .more::details-content { content-visibility: visible; display: block; } }
  @media print { .net { break-inside: avoid; } .subnets { grid-template-columns: repeat(2, minmax(0, 1fr)); } .subnet { break-inside: avoid; } }
`;

// Filters the summary rows and the network folds by the text typed in the search box.
const FIND_SCRIPT = `(function () {
  var box = document.getElementById('net-find'); if (!box) return;
  var count = document.getElementById('net-find-count');
  var items = Array.prototype.slice.call(document.querySelectorAll('[data-find]'));
  var folds = items.filter(function (el) { return el.tagName === 'DETAILS'; });
  function apply() {
    var words = box.value.toLowerCase().split(/\\s+/).filter(Boolean); var shown = 0;
    items.forEach(function (el) {
      var text = el.getAttribute('data-find');
      var hit = words.every(function (w) { return text.indexOf(w) !== -1; });
      el.classList.toggle('hidden-by-find', !hit);
      if (hit && el.tagName === 'DETAILS') shown += 1;
    });
    count.textContent = words.length ? shown + ' of ' + folds.length + ' networks shown' : '';
    if (words.length && shown > 0 && shown <= 3) folds.forEach(function (el) { if (!el.classList.contains('hidden-by-find')) el.open = true; });
  }
  box.addEventListener('input', apply);
  window.addEventListener('beforeprint', function () { Array.prototype.forEach.call(document.querySelectorAll('details'), function (el) { el.open = true; }); });
})();`;

// The page's policy names this one script by its SHA-256, so no other script can run: not one
// injected through inventory text, and no inline event handler.
const FIND_SCRIPT_HASH = `sha256-${createHash('sha256').update(FIND_SCRIPT, 'utf8').digest('base64')}`;

/** The network model read from a graph. Exported for tests. */
export function networkModel(graph, profile = profileOf(graph)) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map(); const inn = new Map();
  for (const e of graph.edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    if (!inn.has(e.to)) inn.set(e.to, []);
    out.get(e.from).push(e); inn.get(e.to).push(e);
  }
  const outOf = (id, kind) => (out.get(id) ?? []).filter((e) => e.kind === kind).map((e) => byId.get(e.to)).filter(Boolean);
  const inOf = (id, kind) => (inn.get(id) ?? []).filter((e) => e.kind === kind).map((e) => byId.get(e.from)).filter(Boolean);
  const isNetwork = (n) => hasRole(profile, n, 'network') && n.status === 'resolved';
  const publicOf = (n) => outOf(n.id, 'public-ip');

  const networks = graph.nodes.filter(isNetwork).sort((a, b) => a.name.localeCompare(b.name)).map((net) => {
    const subnets = outOf(net.id, 'contains').sort((a, b) => String(a.details?.addressPrefix ?? '').localeCompare(String(b.details?.addressPrefix ?? ''), undefined, { numeric: true })).map((sn) => {
      const placed = inOf(sn.id, 'subnet').map((r) => {
        // An interface stands for the virtual machine that uses it, when there is one.
        const owners = inOf(r.id, 'network-interface');
        const pub = [...publicOf(r), ...owners.flatMap(publicOf)];
        return { node: r, owner: owners[0] ?? null, privateIp: r.details?.privateIp ?? null, publicIps: [...new Map(pub.map((p) => [p.id, p])).values()] };
      }).sort((a, b) => (a.owner ?? a.node).name.localeCompare((b.owner ?? b.node).name));
      return { node: sn, prefix: sn.details?.addressPrefix ?? null, placed, securityGroups: outOf(sn.id, 'network-security-group'), routeTables: outOf(sn.id, 'route-table'), natGateways: outOf(sn.id, 'nat-gateway') };
    });
    return {
      node: net, addressSpace: net.details?.addressSpace ?? null, subnets,
      peers: [...new Map([...outOf(net.id, 'peering'), ...inOf(net.id, 'peering')].map((p) => [p.id, p])).values()],
      dnsZones: [...new Map([...inOf(net.id, 'dns-link'), ...outOf(net.id, 'dns-link')].map((p) => [p.id, p])).values()],
    };
  });

  const pairs = new Map();
  for (const e of graph.edges.filter((x) => x.kind === 'peering')) {
    const key = [e.from, e.to].sort().join('|');
    if (!pairs.has(key)) pairs.set(key, { a: byId.get(e.from), b: byId.get(e.to), fields: [], both: false });
    const p = pairs.get(key);
    p.fields.push(e.evidence?.[0]);
    if (p.a.id !== e.from) p.both = true;
  }
  const connections = graph.edges.filter((e) => ['gateway', 'local-gateway', 'circuit'].includes(e.kind)).map((e) => ({ from: byId.get(e.from), to: byId.get(e.to), kind: e.kind, evidence: e.evidence?.[0] }));
  const routes = graph.edges.filter((e) => e.kind === 'next-hop').map((e) => ({ from: byId.get(e.from), to: byId.get(e.to), inferred: e.derivation === 'inferred', reason: e.reason ?? null, evidence: e.evidence?.[0] }));
  const publicIps = graph.nodes.filter((n) => hasRole(profile, n, 'public-address') && n.status === 'resolved').map((n) => ({ node: n, usedBy: inOf(n.id, 'public-ip') })).sort((a, b) => a.node.name.localeCompare(b.node.name));
  return { networks, peerings: [...pairs.values()], connections, routes, publicIps };
}

function overviewSvg(model) {
  const nets = model.networks;
  if (nets.length < 2 && !model.connections.length) return '';
  const W = 900; const BW = 190; const BH = 54;
  const cx = W / 2; const R = nets.length > 2 ? 190 : 150; const H = nets.length > 2 ? 2 * R + BH + 60 : 200;
  const pos = new Map();
  nets.forEach((n, i) => {
    const a = nets.length === 1 ? 0 : (2 * Math.PI * i) / nets.length - Math.PI / 2 + (nets.length === 2 ? Math.PI / 2 : 0);
    pos.set(n.node.id, nets.length === 1 ? [cx, H / 2] : [cx + (nets.length === 2 ? R * 1.5 : R * 1.6) * Math.cos(a), H / 2 + (nets.length === 2 ? 0 : R) * Math.sin(a)]);
  });
  const lines = model.peerings.filter((p) => pos.has(p.a.id) && pos.has(p.b.id)).map((p) => { const [x1, y1] = pos.get(p.a.id); const [x2, y2] = pos.get(p.b.id); return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><title>${esc(p.a.name)} peered with ${esc(p.b.name)}</title></line>`; });
  const boxes = nets.map((n) => { const [x, y] = pos.get(n.node.id); return `<rect x="${x - BW / 2}" y="${y - BH / 2}" width="${BW}" height="${BH}" rx="8"/><text x="${x}" y="${y - 3}" text-anchor="middle" font-weight="600">${esc(n.node.name.length > 26 ? `${n.node.name.slice(0, 25)}…` : n.node.name)}</text><text class="sub" x="${x}" y="${y + 14}" text-anchor="middle">${esc(n.addressSpace ?? '')}</text>`; });
  return `<svg class="map" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${plural(nets.length, 'virtual network')} and ${plural(model.peerings.length, 'peering')}`)}">${lines.join('')}${boxes.join('')}</svg>`;
}

/**
 * @param o.detailsHref  optional (node) => href to the resource's details
 */
export function networkPage({ graph, inventory, title, generator, iconDataUri, backLink, detailsHref = () => null, profile: given }) {
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const model = networkModel(graph, profile);
  // What the provider reads from its own records, beyond the graph's links: rules,
  // routes, peering settings, private endpoints. Null for a provider that has none.
  const detail = profile.network.detail(graph, inventory) ?? null;
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const link = (n) => { const h = n.status === 'resolved' ? detailsHref(n) : null; return h ? `<a href="${esc(h)}">${esc(n.name)}</a>` : esc(n.name); };
  const typed = (n) => `${link(n)} <span class="muted small">${esc(n.typeLabel)}${n.status === 'unresolved' ? ', not in inventory' : ''}</span>`;
  const where = (n) => esc([n.scope?.group, n.scope?.region].filter(Boolean).join(' · '));
  const field = (ev) => (ev ? `<code>${esc(ev.field)}</code>${ev.line ? ` <span class="muted small">line ${ev.line}</span>` : ''}` : '—');
  const subnetCount = model.networks.reduce((n, x) => n + x.subnets.length, 0);
  const open = model.networks.flatMap((n) => n.subnets).filter((s) => !s.securityGroups.length && !profile.network.reservedSubnets?.test(s.node.name));

  // A cell of a provider table: text, or a reference to a graph node (see the provider's network module).
  const cell = (c) => {
    if (c === null || c === undefined || c === '') return '';
    if (typeof c === 'string' || typeof c === 'number') return esc(c);
    if (Array.isArray(c.list)) return c.list.map(cell).filter(Boolean).join('<br>');
    if (Array.isArray(c.nodes)) return c.nodes.map((id) => cell({ node: id })).filter(Boolean).join('<br>');
    if (c.node !== undefined) { const n = nodeById.get(c.node); return n ? `${typed(n)}${c.note ? ` <span class="muted small">(${esc(c.note)})</span>` : ''}` : '<span class="muted">not in this selection</span>'; }
    if (c.code !== undefined) return `<code>${esc(c.code)}</code>`;
    if (c.muted !== undefined) return `<span class="muted">${esc(c.muted)}</span>`;
    if (c.flag !== undefined) return `<span class="flag ${c.tone === 'warn' ? 'warn' : 'info'}">${esc(c.flag)}</span>`;
    return '';
  };
  const providerTable = (tb, tag = 'h3') => `<${tag}>${esc(tb.caption)} (${tb.rows.length})</${tag}>${table(tb.rows.map((r) => r.map(cell)), { head: tb.head })}${tb.note ? `<p class="note">${esc(tb.note)}</p>` : ''}`;
  const lines = (xs) => (xs?.length ? `<ul class="facts-lines">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
  const subnetExtra = (s) => lines(detail?.subnets.get(s.node.id)?.lines);
  const networkExtra = (n) => {
    const d = detail?.networks.get(n.node.id);
    if (!d) return '';
    const evidence = d.hubEvidence ? `<p class="note"><strong>Looks like a hub</strong> because ${esc(d.hubEvidence.join('; '))}. Read from configuration.</p>` : '';
    const rows = d.tables.reduce((sum, tb) => sum + tb.rows.length, 0);
    return `${d.lines.length || evidence ? `<div class="more">${lines(d.lines)}${evidence}</div>` : ''}${d.tables.length ? `<details class="more"><summary>Peerings, interfaces, rules, routes and private endpoints as configured (${rows} rows)</summary>${d.tables.map((tb) => providerTable(tb, 'h5')).join('\n')}</details>` : ''}`;
  };
  // Many networks: each one folds, closed to start with, and the search box narrows the list.
  const MANY = 12;
  const searchText = (n) => [n.node.name, n.addressSpace, n.node.scope?.group, n.node.scope?.account, n.node.scope?.region, ...n.subnets.flatMap((s) => [s.node.name, s.prefix]), detail?.networks.get(n.node.id)?.search].filter(Boolean).join(' ').toLowerCase();
  const foldOpen = (n) => `<details class="fold" data-find="${esc(searchText(n))}"${model.networks.length > MANY ? '' : ' open'}><summary>${esc(n.node.name)} <span class="space">${esc(n.addressSpace ?? '')}</span> <span class="muted small">${esc(plural(n.subnets.length, 'subnet'))}</span></summary>`;

  const nets = model.networks.map((n) => `${foldOpen(n)}<article class="net" aria-labelledby="net-${esc(n.node.id.replace(/[^a-z0-9]+/gi, '-'))}">
<div class="net-head"><h3 id="net-${esc(n.node.id.replace(/[^a-z0-9]+/gi, '-'))}">${link(n.node)} <span class="space">${esc(n.addressSpace ?? '')}</span></h3>
<p class="muted small" style="margin:0.15rem 0 0">${where(n.node)}</p>
<ul class="chips">${n.peers.map((p) => `<li class="peer">Peered with ${link(p)}${p.status === 'unresolved' ? ' (not in inventory)' : ''}</li>`).join('')}${n.dnsZones.map((z) => `<li>Private DNS: ${esc(/\/virtualnetworklinks$/i.test(z.type) ? String(z.nativeId ?? '').split('/').slice(-3, -2)[0] ?? z.name : z.name)}</li>`).join('')}${!n.peers.length && !n.dnsZones.length ? '<li>No peering</li>' : ''}</ul></div>
<div class="subnets">${n.subnets.length ? n.subnets.map((s) => `<section class="subnet"><h4>${link(s.node)} <span class="prefix">${esc(s.prefix ?? '')}</span></h4>
<p class="guard${s.securityGroups.length ? '' : ' none'}">${s.securityGroups.length ? `Security group: ${s.securityGroups.map(link).join(', ')}` : 'No network security group on this subnet'}${s.routeTables.length ? ` · Route table: ${s.routeTables.map(link).join(', ')}` : ''}${s.natGateways.length ? ` · NAT gateway: ${s.natGateways.map(link).join(', ')}` : ''}</p>
${s.placed.length ? `<ul class="placed">${s.placed.map((p) => `<li${p.publicIps.length ? ' class="public"' : ''}>${p.owner ? `${typed(p.owner)} <span class="muted small">through ${esc(p.node.name)}</span>` : typed(p.node)}${p.privateIp ? ` <span class="ip">${esc(p.privateIp)}</span>` : ''}${p.publicIps.map((x) => `<span class="pub" title="${esc(x.name)}">public IP</span>`).join('')}</li>`).join('')}</ul>` : '<p class="muted small" style="margin:0.5rem 0 0">Nothing in this inventory is placed here.</p>'}
${subnetExtra(s)}</section>`).join('\n') : '<p class="muted">No subnets were read.</p>'}</div>${networkExtra(n)}
</article></details>`).join('\n');

  // One row per network, so a long list can be scanned and searched before opening anything.
  const summaryRows = model.networks.map((n) => {
    const d = detail?.networks.get(n.node.id);
    const notes = [d?.hub ? 'Looks like a hub' : null, d?.summary.disconnected ? `${plural(d.summary.disconnected, 'peering')} not in the Connected state` : null, d?.summary.crossAccount ? `${plural(d.summary.crossAccount, 'peering')} to another ${t.account}` : null].filter(Boolean);
    return { find: searchText(n), cells: [link(n.node), esc(n.addressSpace ?? ''), String(n.subnets.length), String(n.peers.length), d ? String(d.summary.endpoints) : '<span class="muted">not read</span>', d ? String(d.summary.gateways + d.summary.firewalls) : '<span class="muted">not read</span>', notes.map(esc).join('<br>'), esc(n.node.scope?.group ?? ''), esc(n.node.scope?.account ?? '')] };
  });
  const summaryTable = summaryRows.length ? `<div class="panel long wide"><table class="list" id="net-summary"><thead><tr>${['Network', 'Address space', 'Subnets', 'Peered networks', 'Private endpoints', 'Gateways and firewalls', 'Notes', t.Group, t.Account].map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${summaryRows.map((r) => `<tr data-find="${esc(r.find)}">${r.cells.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>` : '';
  const finder = model.networks.length > 1 ? `<p class="find"><label for="net-find">Find a network</label> <input id="net-find" type="search" autocomplete="off" placeholder="name, address, subnet, ${esc(t.group)}"> <span id="net-find-count" class="muted" aria-live="polite"></span></p>` : '';
  const configuredNote = detail?.note ?? 'Everything on this page is read from configuration. A configured route, rule, peering or connection does not prove that traffic can flow or that access is effective. Nothing was tested.';

  const body = [
    `<p class="callout"><strong>Configured, not verified.</strong> ${esc(configuredNote)}</p>`,
    summaryRows.length ? section('summary', 'Overview', `Network summary (${model.networks.length})`, `${finder}${summaryTable}`) : '',
    overviewSvg(model) ? section('map', 'Overview', 'Networks and peerings', `<div class="panel">${overviewSvg(model)}</div>`) : '',
    section('nets', 'Topology', `Virtual networks (${model.networks.length})`, `${nets || '<p class="muted">No virtual network is in this inventory.</p>'}
${open.length ? `<p class="callout warn"><strong>${plural(open.length, 'subnet')} without a network security group:</strong> ${open.map((s) => esc(s.node.name)).join(', ')}. This can be intended, for example when a firewall or interface-level groups protect it.</p>` : ''}
<p class="note">A red edge marks a resource with a public IP address, attached directly or through its interface. Whether it is reachable depends on its security rules: see the security and governance report.</p>`),
    section('peer', 'Connectivity', `Peerings (${model.peerings.length})`, `<div class="panel long">${table(model.peerings.map((p) => [typed(p.a), typed(p.b), p.both ? 'Both networks state it' : 'Stated by one network only', String(p.a.scope?.account ?? '').toLowerCase() !== String(p.b.scope?.account ?? '').toLowerCase() ? 'Yes' : 'No', field(p.fields[0])]), { head: ['Network', 'Peered with', 'Stated by', `Crosses ${t.account}`, 'Source field'], cols: ['22%', '22%', '18%', '12%', '26%'], empty: 'No peering.' })}</div>`),
    section('conn', 'Connectivity', `Gateways and connections (${model.connections.length})`, `<div class="panel long">${table(model.connections.map((c) => [typed(c.from), esc(c.kind), typed(c.to), field(c.evidence)]), { head: ['From', 'Link', 'To', 'Source field'], cols: ['28%', '14%', '28%', '30%'], empty: 'No gateway connection.' })}</div>`),
    section('routes', 'Routing', `Next hops (${model.routes.length})`, `<div class="panel long">${table(model.routes.map((r) => [typed(r.from), typed(r.to), r.inferred ? `Inferred<div class="muted small">${esc(r.reason ?? '')}</div>` : 'Stated by a field', field(r.evidence)]), { head: ['Route table', 'Next hop', 'Basis', 'Source field'], cols: ['24%', '24%', '26%', '26%'], empty: 'No route names a resource in this inventory as its next hop.' })}</div>`),
    section('pips', 'Addresses', `Public IP addresses (${model.publicIps.length})`, `<div class="panel long">${table(model.publicIps.map((p) => [typed(p.node), where(p.node), p.usedBy.length ? p.usedBy.map(typed).join('<br>') : '<span class="muted">not attached</span>']), { head: ['Public IP', 'Where', 'Used by'], cols: ['34%', '30%', '36%'], empty: 'No public IP address.' })}</div>`),
    ...(detail?.sections ?? []).map((sec) => section(`d-${sec.id}`, sec.eyebrow, sec.title, `${sec.intro ? `<p class="note">${esc(sec.intro)}</p>` : ''}${sec.tables.map((tb) => `<div class="panel long wide">${providerTable(tb)}</div>`).join('\n')}`)),
  ].join('\n');

  const page = reportShell({
    title: title ?? `Network topology: ${scopeText(inventory, profile)}`,
    eyebrow: 'Network topology',
    subtitle: 'Virtual networks, subnets and what is placed in them, peerings, gateways, routes and public addresses.',
    meta: [['Scope', scopeText(inventory, profile)], ['Retrieved', inventory?.retrievedAt ?? 'not recorded'], ['Generated by', generator ?? 'SpartanAtlas'], ['Method', t.method]],
    stats: [['Virtual networks', model.networks.length], ['Subnets', subnetCount], ['Peerings', model.peerings.length], ['Public IPs', model.publicIps.length, model.publicIps.length > 0]],
    body, generator, iconDataUri, backLink, extraCss: CSS,
  });
  // The search box is the one script on this page, allowed by its hash (never 'unsafe-inline'). It reads the page and hides rows:
  // it loads nothing and sends nothing. Without it the page is the same, minus the box.
  if (!finder) return page;
  return page
    .replace("default-src 'none'; style-src 'unsafe-inline'; img-src data:\">", `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src '${FIND_SCRIPT_HASH}'">`)
    .replace('</body>', `<script>${FIND_SCRIPT}</script>\n</body>`);
}
