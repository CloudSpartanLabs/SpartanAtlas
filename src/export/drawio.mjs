// draw.io / diagrams.net export: an editable copy of the architecture.
//
// The file is an uncompressed <mxfile>: one "Overview" page (when there are several
// resource groups), one "Network topology" page (when there are virtual networks)
// and one page per resource group. IDs and layout are deterministic, so the same
// graph always gives the same file.
//
// Every resource is a cell with its ID, type, group, subscription and region as
// custom properties (Edit Data in draw.io). Every link carries the inventory field
// that states it. Only names, types and addresses from the graph are written; the
// property values of the inventory are not, and labels pass through redact().

import { profileOf, hasRole } from '../providers/registry.mjs';
import { redact } from '../report/facts.mjs';
import { withoutChildRecords, notDrawnNote } from '../graph/child-records.mjs';

// Which part a resource plays in a network, and which stencil of draw.io's bundled
// libraries draws a type, are the provider's knowledge: both come from the profile.

// Category order on a resource group page, with the report's accent colours
// (src/report/details-page.mjs) and a light fill of each.
const CATEGORIES = [
  ['network', 'Networking', '#0E7490', '#CFFAFE'],
  ['compute', 'Compute', '#2563EB', '#DBEAFE'],
  ['data', 'Data', '#EA580C', '#FFEDD5'],
  ['storage', 'Storage', '#7C3AED', '#EDE9FE'],
  ['security', 'Security', '#DC2626', '#FEE2E2'],
  ['identity', 'Identity', '#C026D3', '#FAE8FF'],
  ['integration', 'Integration', '#15803D', '#DCFCE7'],
  ['management', 'Management', '#475569', '#E2E8F0'],
  ['other', 'Other', '#94A3B8', '#F1F5F9'],
];
const CATEGORY = new Map(CATEGORIES.map(([key, label, stroke, fill]) => [key, { label, stroke, fill }]));
const BRAND = '#1B2A44';

// On the topology page: what sits inside a subnet, and what is listed beside the networks.
const TOPOLOGY_IN_SUBNET = ['gateway'];
const TOPOLOGY_BESIDE = ['gateway', 'connectivity', 'connectivity-detail'];

// Layout, in pixels.
const ICON_H = 44;      // an image cell: the label sits below it
const RECT_H = 68;      // a rectangle cell: the label sits inside it
const SLOT_H = 108;     // room every resource gets, whichever shape it has
const GAP_X = 44;
const GAP_Y = 26;
const PAD = 20;
const CHAR_W = 6.6;     // rough width of one 11px character

const lower = (s) => String(s ?? '').toLowerCase();
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en');
const byNode = (a, b) => byText(a.typeLabel, b.typeLabel) || byText(a.name, b.name) || byText(a.id, b.id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Text with nothing XML 1.0 forbids, and with anything that looks like a secret replaced. */
function clean(value) {
  if (value === null || value === undefined) return '';
  return String(redact(String(value)).value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}
/** Text inside an HTML label. */
const html = (value) => clean(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** An XML attribute value. */
const attr = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/\r?\n/g, '&#10;').replace(/\t/g, '&#9;');

// ---------------------------------------------------------------- pages and cells

class Page {
  constructor(name) {
    this.name = name;
    this.cells = [];
    this.vertices = 0;
    this.edges = 0;
    this.cellOf = new Map(); // graph node id -> cell id
  }

  #element(id, label, attrs, inner) {
    const extra = Object.entries(attrs ?? {})
      .filter(([k, v]) => v !== undefined && v !== null && v !== '' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && k !== 'id' && k !== 'label')
      .map(([k, v]) => ` ${k}="${attr(clean(v))}"`).join('');
    return `<object label="${attr(label)}" id="${id}"${extra}>${inner}</object>`;
  }

  /** `label` is HTML that is already escaped. Geometry is relative to the parent cell. */
  vertex({ label = '', style, parent = '1', x, y, w, h, attrs, nodeId }) {
    const id = `v${++this.vertices}`;
    if (nodeId !== undefined) this.cellOf.set(nodeId, id);
    this.cells.push(this.#element(id, label, attrs,
      `<mxCell style="${attr(style)}" vertex="1" parent="${parent}"><mxGeometry x="${Math.round(x)}" y="${Math.round(y)}" width="${Math.round(w)}" height="${Math.round(h)}" as="geometry"/></mxCell>`));
    return id;
  }

  edge({ label = '', style, source, target, attrs }) {
    const id = `e${++this.edges}`;
    this.cells.push(this.#element(id, label, attrs,
      `<mxCell style="${attr(style)}" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"/></mxCell>`));
    return id;
  }

  xml(index) {
    return `<diagram id="page-${index + 1}" name="${attr(this.name)}">`
      + '<mxGraphModel dx="1400" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" pageWidth="1654" pageHeight="1169" math="0" shadow="0">'
      + `<root><mxCell id="0"/><mxCell id="1" parent="0"/>${this.cells.join('')}</root>`
      + '</mxGraphModel></diagram>';
  }
}

// ---------------------------------------------------------------- layout blocks
// A block knows its size and how to draw itself at a position inside a parent cell.

const leaf = (w, h, draw) => ({ w, h, place: draw });
const spacer = (w, h) => leaf(w, h, () => {});

/** Lay blocks out left to right, wrapping to a new row at maxCols or maxWidth. */
function flow(blocks, { maxCols = Infinity, maxWidth = Infinity, gapX = GAP_X, gapY = GAP_Y } = {}) {
  const rows = [];
  let row = [];
  let rowWidth = 0;
  for (const b of blocks) {
    const next = rowWidth + (row.length ? gapX : 0) + b.w;
    if (row.length && (row.length >= maxCols || next > maxWidth)) { rows.push(row); row = []; rowWidth = 0; }
    rowWidth += (row.length ? gapX : 0) + b.w;
    row.push(b);
  }
  if (row.length) rows.push(row);
  const positions = [];
  let w = 0;
  let y = 0;
  rows.forEach((r, i) => {
    let x = 0;
    for (const b of r) { positions.push([b, x, y]); x += b.w + gapX; }
    w = Math.max(w, x - gapX);
    y += Math.max(...r.map((b) => b.h)) + (i < rows.length - 1 ? gapY : 0);
  });
  return { w, h: y, place: (page, parent, x0, y0) => { for (const [b, x, yy] of positions) b.place(page, parent, x0 + x, y0 + yy); } };
}
const stack = (blocks, gapY = GAP_Y) => flow(blocks, { maxCols: 1, gapY });

/** A container cell sized to its content. `spec` is { label, plain, style, attrs, nodeId }. */
function box(spec, inner, { header = 32, pad = PAD, minW = 200 } = {}) {
  const w = Math.max(inner.w + 2 * pad, minW, Math.ceil(String(spec.plain ?? '').length * CHAR_W * 1.1) + 40);
  const h = inner.h + header + 2 * pad;
  return {
    w, h,
    place: (page, parent, x, y) => {
      const id = page.vertex({ label: spec.label, style: spec.style, attrs: spec.attrs, nodeId: spec.nodeId, parent, x, y, w, h });
      inner.place(page, id, pad, header + pad);
    },
  };
}

const text = (label, w, h, style = '') => leaf(w, h, (page, parent, x, y) => {
  page.vertex({ label, parent, x, y, w, h, style: `text;html=1;whiteSpace=wrap;align=left;verticalAlign=middle;strokeColor=none;fillColor=none;fontColor=#0F172A;${style}` });
});

// ---------------------------------------------------------------- styles

const SWIMLANE = 'swimlane;html=1;whiteSpace=wrap;container=1;collapsible=0;horizontal=1;align=left;spacingLeft=10;fontSize=12;';
const STYLE = {
  group: `${SWIMLANE}startSize=32;fontStyle=1;fontSize=13;fillColor=${BRAND};strokeColor=${BRAND};fontColor=#FFFFFF;swimlaneFillColor=#FFFFFF;`,
  account: `${SWIMLANE}startSize=32;fontStyle=1;fontSize=13;fillColor=#E2E8F0;strokeColor=#475569;fontColor=#0F172A;swimlaneFillColor=#F8FAFC;`,
  vnet: `${SWIMLANE}startSize=32;fontStyle=0;fillColor=#CFFAFE;strokeColor=#0E7490;fontColor=#0F172A;swimlaneFillColor=#F0FDFF;`,
  subnet: `${SWIMLANE}startSize=32;fontStyle=0;fillColor=#E0F2FE;strokeColor=#0E7490;fontColor=#0F172A;swimlaneFillColor=#FFFFFF;`,
  outside: 'rounded=1;arcSize=3;html=1;whiteSpace=wrap;container=1;collapsible=0;dashed=1;dashPattern=6 4;verticalAlign=top;align=left;spacingLeft=10;spacingTop=6;fontStyle=1;fontSize=12;fillColor=#F8FAFC;strokeColor=#64748B;fontColor=#334155;',
  legend: 'rounded=1;arcSize=6;html=1;whiteSpace=wrap;align=left;verticalAlign=top;spacingLeft=12;spacingTop=8;spacingRight=12;fontSize=11;fillColor=#FFFFFF;strokeColor=#CBD5E1;fontColor=#0F172A;',
  note: 'text;html=1;whiteSpace=wrap;align=left;verticalAlign=middle;strokeColor=none;fillColor=none;fontColor=#64748B;fontStyle=2;fontSize=11;',
  edge: 'edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;jettySize=auto;orthogonalLoop=1;endArrow=block;endFill=1;strokeColor=#475569;fontSize=10;fontColor=#334155;labelBackgroundColor=#FFFFFF;',
};
const categoryBand = (key) => {
  const c = CATEGORY.get(key) ?? CATEGORY.get('other');
  return `rounded=1;arcSize=3;html=1;whiteSpace=wrap;container=1;collapsible=0;verticalAlign=top;align=left;spacingLeft=10;spacingTop=6;fontStyle=1;fontSize=12;fillColor=#FFFFFF;strokeColor=${c.stroke};fontColor=${c.stroke};`;
};

function nodeStyle(node, ctx) {
  if (node.status !== 'resolved') {
    return { h: RECT_H, style: 'rounded=1;arcSize=12;html=1;whiteSpace=wrap;dashed=1;dashPattern=4 3;fontSize=11;fillColor=#FFFFFF;strokeColor=#94A3B8;fontColor=#475569;' };
  }
  const shape = ctx.providerShapes && ctx.profile.drawio.library ? ctx.profile.drawio.shapes[node.type] : null;
  if (shape) {
    // A wide cell with the icon centred in it, so the label below wraps at the cell's width.
    return { h: ICON_H, style: `shape=image;html=1;image=${ctx.profile.drawio.library}${shape};imageAspect=1;verticalLabelPosition=bottom;verticalAlign=top;labelPosition=center;align=center;whiteSpace=wrap;fontSize=11;fontColor=#0F172A;` };
  }
  const c = CATEGORY.get(node.category) ?? CATEGORY.get('other');
  return { h: RECT_H, style: `rounded=1;arcSize=12;html=1;whiteSpace=wrap;fontSize=11;fillColor=${c.fill};strokeColor=${c.stroke};fontColor=#0F172A;` };
}

// ---------------------------------------------------------------- graph lookups

function context(graph, opts) {
  const nodes = graph.nodes ?? [];
  const edges = graph.edges ?? [];
  const groups = graph.groups ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const accountByKey = new Map();
  for (const c of graph.containers ?? []) if (c.kind === 'account') accountByKey.set(lower(String(c.nativeId ?? c.id).split('/').pop()), c);
  const containerById = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const memberOf = new Map();
  for (const g of groups) for (const m of g.members ?? []) if (!memberOf.has(m)) memberOf.set(m, g);
  const out = new Map();
  const into = new Map();
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    if (!into.has(e.to)) into.set(e.to, []);
    out.get(e.from).push(e);
    into.get(e.to).push(e);
  }
  const targets = (id, kind) => (out.get(id) ?? []).filter((e) => e.kind === kind).map((e) => byId.get(e.to)).filter(Boolean).sort(byNode);
  return {
    graph, nodes, edges, groups, byId, containerById, memberOf, out, into, targets,
    accountName: (id) => (id ? accountByKey.get(lower(id))?.name ?? id : ''),
    profile: opts.profile, t: opts.profile.terms, k: opts.profile.keys,
    is: (node, ...roles) => hasRole(opts.profile, node, ...roles),
    providerShapes: opts.providerShapes,
    title: opts.title,
    generator: opts.generator,
    source: (graph.sources ?? []).map((s) => s.path).filter(Boolean).join(', ') || 'an inventory',
  };
}

const detailOf = (node) => node.details?.size ?? node.details?.addressPrefix ?? node.details?.addressSpace ?? node.details?.privateIp ?? '';

function nodeAttrs(ctx, node) {
  return {
    resourceId: node.nativeId ?? node.id,
    type: node.type,
    typeLabel: node.typeLabel,
    [ctx.k.group]: node.scope?.group,
    [ctx.k.account]: ctx.accountName(node.scope?.account),
    [ctx.k.accountId]: node.scope?.account,
    region: node.scope?.region,
    status: node.status === 'resolved' ? 'In this inventory' : 'Not in this inventory',
  };
}

function labelLines(node, { withGroup = false } = {}) {
  const lines = [node.name, node.typeLabel];
  const detail = detailOf(node);
  if (detail) lines.push(detail);
  if (withGroup && node.scope?.group) lines.push(`in ${node.scope.group}`);
  return lines.map(clean);
}

function nodeWidth(nodes, opts) {
  const longest = nodes.reduce((m, n) => Math.max(m, ...labelLines(n, opts).map((l) => l.length)), 0);
  return Math.round(Math.min(300, Math.max(150, longest * CHAR_W + 26)));
}

function nodeLeaf(ctx, node, w, { withGroup = false, extra } = {}) {
  const [name, ...rest] = labelLines(node, { withGroup });
  const label = `<b>${html(name)}</b>${rest.map((l) => `<br>${html(l)}`).join('')}`;
  const { style, h } = nodeStyle(node, ctx);
  return leaf(w, SLOT_H, (page, parent, x, y) => {
    page.vertex({ label, style, parent, x, y, w, h, nodeId: node.id, attrs: { ...nodeAttrs(ctx, node), ...extra } });
  });
}

/** A grid of resources, all the same width. */
function nodeGrid(ctx, nodes, { maxCols = 8, withGroup = false, extraOf } = {}) {
  const w = nodeWidth(nodes, { withGroup });
  return flow(nodes.map((n) => nodeLeaf(ctx, n, w, { withGroup, extra: extraOf?.(n) })), { maxCols });
}

function containerSpec(ctx, node, style, extraText) {
  const parts = [node.typeLabel, detailOf(node), extraText].filter(Boolean).map(clean);
  return {
    label: `<b>${html(node.name)}</b>${parts.map((p) => ` &#183; ${html(p)}`).join('')}`,
    plain: [clean(node.name), ...parts].join(' . '),
    style, nodeId: node.id, attrs: nodeAttrs(ctx, node),
  };
}

/** Draw links between cells that are on the page. A pair of links that mirror each other becomes one two-headed arrow. */
function drawEdges(ctx, page, edges, implied) {
  const drawn = new Map();
  for (const e of [...edges].sort((a, b) => byText(a.id, b.id))) {
    if (implied.has(e.id)) continue;
    const source = page.cellOf.get(e.from);
    const target = page.cellOf.get(e.to);
    if (!source || !target || source === target) continue;
    const mirror = drawn.get(`${e.kind}|${e.to}|${e.from}`);
    if (mirror) { mirror.both = true; mirror.edges.push(e); continue; }
    const key = `${e.kind}|${e.from}|${e.to}`;
    if (drawn.has(key)) { drawn.get(key).edges.push(e); continue; }
    drawn.set(key, { source, target, edges: [e], both: false });
  }
  for (const d of drawn.values()) {
    const [e] = d.edges;
    const from = ctx.byId.get(e.from);
    const to = ctx.byId.get(e.to);
    const wording = ctx.profile.relationshipText[e.kind] ?? e.kind;
    const evidence = d.edges.flatMap((x) => (x.evidence ?? []).map((v) => ({ ...v, of: ctx.byId.get(x.from)?.name })));
    const fields = [...new Set(evidence.map((v) => `${v.of}: ${v.field}${Number.isInteger(v.line) ? ` (line ${v.line})` : ''}`))];
    const inferred = d.edges.every((x) => x.derivation === 'inferred');
    const unresolved = from?.status !== 'resolved' || to?.status !== 'resolved';
    const basis = inferred ? `Inferred: ${e.reason ?? 'no reason recorded'}` : 'Stated by a field';
    page.edge({
      label: html(wording),
      style: STYLE.edge + (d.both ? 'startArrow=block;startFill=1;' : '') + (inferred || unresolved ? 'dashed=1;' : ''),
      source: d.source,
      target: d.target,
      attrs: {
        relationship: wording,
        kind: e.kind,
        from: from?.name,
        to: to?.name,
        basis,
        sourceField: fields.join('; '),
        targetStatus: unresolved ? 'Not in this inventory' : 'In this inventory',
        // draw.io shows a tooltip as HTML, like a label: inventory text is escaped so it stays text.
        tooltip: html(`${from?.name ?? '?'} ${wording} ${to?.name ?? '?'}. ${basis}. Source field: ${fields.join('; ')}`),
      },
    });
  }
}

function legend(notDrawn = '') {
  const swatches = CATEGORIES.map(([, label, stroke]) => `<font color="${stroke}">&#9632;</font> ${html(label)}`).join(' &#160; ');
  const label = [
    '<b>Legend</b>',
    swatches,
    'Solid arrow: a field in the inventory states the link.',
    'Dashed arrow: the link is inferred, or its target is not in this inventory.',
    'Dashed box: a resource that is not in this inventory.',
    'Select a shape or an arrow and choose Edit Data to see its resource ID and source field.',
    ...(notDrawn ? [html(notDrawn)] : []),
  ].join('<br>');
  const w = 640;
  const h = notDrawn ? 140 : 124;
  return leaf(w, h, (page, parent, x, y) => { page.vertex({ label, style: STYLE.legend, parent, x, y, w, h }); });
}

function finish(ctx, page, blocks) {
  const title = `<b>${html(ctx.title)}</b> &#8212; ${html(page.name)}`;
  const footer = html(`Generated by ${ctx.generator} from ${ctx.source}. Edit freely: this is a copy.`);
  const width = Math.max(640, ...blocks.map((b) => b.w));
  stack([
    text(title, width, 30, 'fontSize=16;'),
    ...blocks,
    legend(ctx.notDrawn),
    text(footer, width, 24, 'fontSize=10;fontColor=#64748B;'),
  ], 30).place(page, '1', 40, 40);
  return page;
}

const note = (message, w = 420) => leaf(w, 30, (page, parent, x, y) => {
  page.vertex({ label: html(message), style: STYLE.note, parent, x, y, w, h: 30 });
});

// ---------------------------------------------------------------- pages

// The links by the resource at either end, with each link's place in the list, built once
// per list. A page per group asks for the links of its members; testing every link for
// every page is pages x links, which made a large inventory slow.
const EDGES_BY_NODE = new WeakMap();
/** The links with an end in `ids`, in the order of `edges` (what edges.filter(from or to in ids) gives). */
function edgesAround(edges, ids) {
  let index = EDGES_BY_NODE.get(edges);
  if (!index) {
    index = new Map();
    const put = (id, item) => { const list = index.get(id); if (list) list.push(item); else index.set(id, [item]); };
    edges.forEach((e, order) => { const item = { e, order }; put(e.from, item); if (e.to !== e.from) put(e.to, item); });
    EDGES_BY_NODE.set(edges, index);
  }
  const found = new Map();
  for (const id of ids) for (const item of index.get(id) ?? []) found.set(item.order, item.e);
  return [...found].sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

/** One resource group (or a set of resources that belong to none). */
function groupPage(ctx, name, { title, members, attrs }) {
  const page = new Page(name);
  const memberIds = new Set(members.map((n) => n.id));
  const implied = new Set();
  const placedBy = new Map(); // node id -> the field that put it in its subnet
  const sorted = [...members].sort(byNode);

  // Networks in this group, their subnets, and who sits in each subnet.
  const vnets = sorted.filter((n) => ctx.is(n, 'network'));
  const subnetsOf = new Map();
  const local = new Set();
  for (const v of vnets) {
    const subnets = [];
    for (const e of ctx.out.get(v.id) ?? []) {
      const s = ctx.byId.get(e.to);
      if (e.kind !== 'contains' || !ctx.is(s, 'subnet') || !memberIds.has(s.id) || local.has(s.id)) continue;
      local.add(s.id);
      implied.add(e.id);
      subnets.push(s);
    }
    subnetsOf.set(v.id, subnets.sort(byNode));
  }
  const direct = (n) => (ctx.out.get(n.id) ?? []).filter((e) => e.kind === 'subnet' && local.has(e.to)).sort((a, b) => byText(a.to, b.to))[0];
  const home = new Map();
  for (const n of sorted) {
    if (ctx.is(n, 'network') || local.has(n.id)) continue;
    const own = direct(n);
    if (own) {
      home.set(n.id, own.to);
      implied.add(own.id);
      placedBy.set(n.id, own.evidence?.[0]?.field);
      continue;
    }
    // A virtual machine sits where its network interface does.
    const via = ctx.targets(n.id, 'network-interface').map((nic) => memberIds.has(nic.id) && direct(nic)).find(Boolean);
    if (via) home.set(n.id, via.to);
  }

  const blocks = [];
  for (const v of vnets) {
    const subnetBlocks = subnetsOf.get(v.id).map((s) => {
      const inside = sorted.filter((n) => home.get(n.id) === s.id);
      const inner = inside.length
        ? nodeGrid(ctx, inside, { maxCols: 4, extraOf: (n) => (placedBy.get(n.id) ? { placedInSubnetBy: placedBy.get(n.id) } : { placedInSubnetBy: 'its network interface' }) })
        : note(`Nothing in this ${ctx.t.group} connects to this subnet.`, 330);
      return box(containerSpec(ctx, s, STYLE.subnet), inner);
    });
    const inner = subnetBlocks.length ? flow(subnetBlocks, { maxWidth: 1900, gapX: 30, gapY: 30 }) : note('No subnets are listed for this network.');
    blocks.push(box(containerSpec(ctx, v, STYLE.vnet), inner));
  }
  const rest = sorted.filter((n) => !ctx.is(n, 'network') && !local.has(n.id) && !home.has(n.id));
  for (const [key, label] of CATEGORIES) {
    const list = rest.filter((n) => (CATEGORY.has(n.category) ? n.category : 'other') === key);
    if (!list.length) continue;
    const heading = `${label} (${list.length})`;
    blocks.push(box({ label: html(heading), plain: heading, style: categoryBand(key) }, nodeGrid(ctx, list, { maxCols: 8 }), { header: 28 }));
  }
  if (!blocks.length) blocks.push(note(`No resources in this ${ctx.t.group}.`));
  const heading = `${title} (${plural(members.length, 'resource')})`;
  const main = box({ label: html(heading), plain: heading, style: STYLE.group, attrs }, stack(blocks, 30));

  // What the group's links name outside the group.
  const neighbours = new Map();
  const around = edgesAround(ctx.edges, memberIds);
  for (const e of around) {
    const a = memberIds.has(e.from);
    const b = memberIds.has(e.to);
    if (a === b) continue;
    const other = ctx.byId.get(a ? e.to : e.from);
    if (other) neighbours.set(other.id, other);
  }
  const byGroupThenNode = (x, y) => byText(x.scope?.group, y.scope?.group) || byNode(x, y);
  const elsewhere = [...neighbours.values()].filter((n) => n.status === 'resolved').sort(byGroupThenNode);
  const missing = [...neighbours.values()].filter((n) => n.status !== 'resolved').sort(byGroupThenNode);
  const outside = [];
  if (elsewhere.length) {
    const h = `Other ${ctx.t.groups} (${elsewhere.length})`;
    outside.push(box({ label: html(h), plain: h, style: STYLE.outside }, nodeGrid(ctx, elsewhere, { maxCols: 6, withGroup: true }), { header: 28 }));
  }
  if (missing.length) {
    const h = `Not in this inventory (${missing.length})`;
    outside.push(box({ label: html(h), plain: h, style: STYLE.outside }, nodeGrid(ctx, missing, { maxCols: 6, withGroup: true }), { header: 28 }));
  }

  finish(ctx, page, [main, ...(outside.length ? [flow(outside, { maxWidth: Math.max(main.w, 1200), gapX: 40, gapY: 30 })] : [])]);
  drawEdges(ctx, page, around, implied);
  return page;
}

/** One box per resource group and an arrow for the links that cross between two groups. */
function overviewPage(ctx, name) {
  const page = new Page(name);
  const groups = [...ctx.groups].sort((a, b) => byText(ctx.accountName(a.account), ctx.accountName(b.account)) || byText(a.name, b.name) || byText(a.id, b.id));
  const cellOf = new Map();
  const w = Math.round(Math.min(320, Math.max(190, Math.max(...groups.map((g) => clean(g.name).length)) * 7.4 + 30)));
  const groupLeaf = (g) => {
    const count = (g.members ?? []).filter((m) => ctx.byId.get(m)?.status === 'resolved').length;
    const c = ctx.containerById.get(g.id);
    const label = `<b>${html(g.name)}</b><br>${plural(count, 'resource')}${c?.region ? `<br>${html(c.region)}` : ''}`;
    const style = `rounded=1;arcSize=10;html=1;whiteSpace=wrap;fontSize=12;fillColor=${count ? '#DBEAFE' : '#F8FAFC'};strokeColor=${count ? BRAND : '#94A3B8'};fontColor=#0F172A;${count ? '' : 'dashed=1;'}`;
    return leaf(w, 72, (p, parent, x, y) => {
      cellOf.set(g.id, p.vertex({
        label, style, parent, x, y, w, h: 72,
        attrs: { [ctx.k.group]: g.name, [ctx.k.account]: ctx.accountName(g.account), [ctx.k.accountId]: g.account, region: c?.region, resources: String(count), resourceId: c?.nativeId },
      }));
    });
  };
  const accounts = [...new Set(groups.map((g) => lower(g.account)))];
  let main;
  if (accounts.length > 1) {
    main = flow(accounts.map((a) => {
      const mine = groups.filter((g) => lower(g.account) === a);
      const title = ctx.accountName(mine[0].account) || `No ${ctx.t.account}`;
      const heading = `${title} (${plural(mine.length, ctx.t.group)})`;
      return box({ label: html(heading), plain: heading, style: STYLE.account, attrs: { [ctx.k.account]: title, [ctx.k.accountId]: mine[0].account } },
        flow(mine.map(groupLeaf), { maxCols: 3, gapX: 110, gapY: 60 }), { pad: 30 });
    }), { maxWidth: 2400, gapX: 120, gapY: 80 });
  } else {
    main = flow(groups.map(groupLeaf), { maxCols: 4, gapX: 110, gapY: 60 });
  }
  finish(ctx, page, [main]);

  const pairs = new Map();
  for (const e of [...ctx.edges].sort((a, b) => byText(a.id, b.id))) {
    const a = ctx.memberOf.get(e.from);
    const b = ctx.memberOf.get(e.to);
    if (!a || !b || a.id === b.id) continue;
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    const key = `${first.id}|${second.id}`;
    if (!pairs.has(key)) pairs.set(key, { first, second, forward: 0, back: 0, lines: [] });
    const p = pairs.get(key);
    if (a.id === first.id) p.forward++; else p.back++;
    p.lines.push(`${ctx.byId.get(e.from)?.name} ${ctx.profile.relationshipText[e.kind] ?? e.kind} ${ctx.byId.get(e.to)?.name}`);
  }
  for (const key of [...pairs.keys()].sort(byText)) {
    const p = pairs.get(key);
    const [from, to] = p.forward >= p.back ? [p.first, p.second] : [p.second, p.first];
    const total = p.forward + p.back;
    const shown = p.lines.slice(0, 40);
    page.edge({
      label: html(plural(total, 'link')),
      style: STYLE.edge + (p.forward && p.back ? 'startArrow=block;startFill=1;' : ''),
      source: cellOf.get(from.id),
      target: cellOf.get(to.id),
      attrs: {
        from: from.name, to: to.name, links: String(total),
        detail: shown.join('; ') + (p.lines.length > shown.length ? `; and ${p.lines.length - shown.length} more` : ''),
        tooltip: html(`${plural(total, 'link')} between ${from.name} and ${to.name}`),
      },
    });
  }
  return page;
}

/** Every virtual network with its subnets, and what connects networks to each other and to other sites. */
function topologyPage(ctx, name) {
  const page = new Page(name);
  const resolved = ctx.nodes.filter((n) => n.status === 'resolved');
  const vnets = resolved.filter((n) => ctx.is(n, 'network')).sort((a, b) => byText(a.scope?.group, b.scope?.group) || byNode(a, b));
  const implied = new Set();
  const placed = new Set();
  const vnetBlocks = vnets.map((v) => {
    const subnets = [];
    for (const e of ctx.out.get(v.id) ?? []) {
      const s = ctx.byId.get(e.to);
      if (e.kind !== 'contains' || !ctx.is(s, 'subnet') || s.status !== 'resolved' || placed.has(s.id)) continue;
      placed.add(s.id);
      implied.add(e.id);
      subnets.push(s);
    }
    const subnetBlocks = subnets.sort(byNode).map((s) => {
      const inside = [];
      for (const e of ctx.into.get(s.id) ?? []) {
        const n = ctx.byId.get(e.from);
        if (e.kind !== 'subnet' || !n || n.status !== 'resolved' || !ctx.is(n, ...TOPOLOGY_IN_SUBNET) || placed.has(n.id)) continue;
        placed.add(n.id);
        implied.add(e.id);
        inside.push(n);
      }
      const inner = inside.length ? nodeGrid(ctx, inside.sort(byNode), { maxCols: 3 }) : spacer(160, 4);
      return box(containerSpec(ctx, s, STYLE.subnet), inner, { pad: 14 });
    });
    const inner = subnetBlocks.length ? flow(subnetBlocks, { maxCols: 3, gapX: 30, gapY: 30 }) : note('No subnets are listed for this network.');
    return box(containerSpec(ctx, v, STYLE.vnet, v.scope?.group ? `in ${v.scope.group}` : ''), inner);
  });
  const blocks = [flow(vnetBlocks, { maxWidth: 2600, gapX: 140, gapY: 90 })];

  const beside = resolved.filter((n) => ctx.is(n, ...TOPOLOGY_BESIDE) && !placed.has(n.id)).sort(byNode);
  if (beside.length) {
    const h = `${ctx.profile.network.topologyBesideHeading} (${beside.length})`;
    blocks.push(box({ label: html(h), plain: h, style: categoryBand('network') }, nodeGrid(ctx, beside, { maxCols: 6, withGroup: true }), { header: 28 }));
  }
  const onPage = new Set([...vnets.map((n) => n.id), ...placed, ...beside.map((n) => n.id)]);
  // Networks and gateways that a link names but the inventory does not hold.
  const missing = new Map();
  for (const e of ctx.edges) {
    const a = onPage.has(e.from);
    const b = onPage.has(e.to);
    if (a === b) continue;
    const other = ctx.byId.get(a ? e.to : e.from);
    if (other && other.status !== 'resolved' && ctx.is(other, 'network', 'subnet', ...TOPOLOGY_BESIDE)) missing.set(other.id, other);
  }
  if (missing.size) {
    const h = `Not in this inventory (${missing.size})`;
    blocks.push(box({ label: html(h), plain: h, style: STYLE.outside }, nodeGrid(ctx, [...missing.values()].sort(byNode), { maxCols: 6, withGroup: true }), { header: 28 }));
  }
  finish(ctx, page, blocks);
  drawEdges(ctx, page, ctx.edges, implied);
  return page;
}

function emptyPage(ctx, name) {
  return finish(ctx, new Page(name), [note('There are no resources in this export.')]);
}

// ---------------------------------------------------------------- file

function pageNames(wanted) {
  const used = new Set();
  return wanted.map(({ name, hint }) => {
    const base = clean(name).replace(/\s+/g, ' ').trim().slice(0, 80) || 'Page';
    let candidate = base;
    if (used.has(lower(candidate)) && hint) candidate = `${base} (${clean(hint).slice(0, 40)})`;
    for (let i = 2; used.has(lower(candidate)); i++) candidate = `${base} (${i})`;
    used.add(lower(candidate));
    return candidate;
  });
}

/**
 * The graph as an editable draw.io (diagrams.net) file.
 * @param graph  a SpartanAtlas graph, already narrowed to what should be drawn
 * @param opts   { title, generator, providerShapes = true, profile }: providerShapes uses
 *               draw.io's bundled icons for the provider where the profile maps a type with
 *               certainty; false draws rectangles only. The profile comes from the graph
 *               unless one is given.
 * @returns {string} XML text
 */
export function toDrawio(whole, opts = {}) {
  const { title, generator } = opts;
  // Child records (a record set, a scale set instance) are parts of a resource: listed in the tables, not drawn as shapes.
  const graph = withoutChildRecords(whole);
  const profile = profileOf(opts.profile ?? graph);
  // The switch was named after the provider before profiles existed; that name still works.
  const legacy = profile.drawio.shapesOption;
  const ctx = context(graph, {
    title: title ?? 'SpartanAtlas',
    generator: generator ?? 'SpartanAtlas',
    profile,
    providerShapes: (opts.providerShapes ?? (legacy ? opts[legacy] : undefined)) !== false,
  });
  ctx.notDrawn = notDrawnNote(whole);
  const resolved = ctx.nodes.filter((n) => n.status === 'resolved');
  // Resources that belong to no group: everything when the graph has no groups at
  // all, otherwise the ones without a group name. (A narrowed graph also holds
  // neighbours from groups that were not selected; those appear on the pages of
  // the groups that link to them.)
  const loose = resolved.filter((n) => !ctx.memberOf.has(n.id) && (ctx.groups.length === 0 || !n.scope?.group));
  const groups = [...ctx.groups].sort((a, b) => byText(a.name, b.name) || byText(ctx.accountName(a.account), ctx.accountName(b.account)) || byText(a.id, b.id));

  const plan = [];
  if (groups.length > 1) plan.push({ name: 'Overview', build: (n) => overviewPage(ctx, n) });
  if (resolved.some((n) => ctx.is(n, 'network'))) plan.push({ name: 'Network topology', build: (n) => topologyPage(ctx, n) });
  for (const g of groups) {
    const c = ctx.containerById.get(g.id);
    plan.push({
      name: g.name,
      hint: ctx.accountName(g.account),
      build: (n) => groupPage(ctx, n, {
        title: g.name,
        members: (g.members ?? []).map((m) => ctx.byId.get(m)).filter((x) => x && x.status === 'resolved'),
        attrs: { [ctx.k.group]: g.name, [ctx.k.account]: ctx.accountName(g.account), [ctx.k.accountId]: g.account, region: c?.region, resourceId: c?.nativeId },
      }),
    });
  }
  if (loose.length) {
    const name = groups.length ? `No ${ctx.t.group}` : 'Resources';
    plan.push({ name, build: (n) => groupPage(ctx, n, { title: name, members: loose, attrs: {} }) });
  }
  if (!plan.length) plan.push({ name: 'Overview', build: (n) => emptyPage(ctx, n) });

  const names = pageNames(plan);
  const pages = plan.map((p, i) => p.build(names[i]));
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + `<mxfile host="SpartanAtlas" agent="${attr(clean(ctx.generator))}" type="device" compressed="false" pages="${pages.length}">\n`
    + pages.map((p, i) => p.xml(i)).join('\n')
    + '\n</mxfile>\n';
}
