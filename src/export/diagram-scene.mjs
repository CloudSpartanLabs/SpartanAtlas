// The layout shared by the Visio (.vsdx), SVG and PNG exports: pages of positioned
// boxes and connectors, in pixels with the origin at the top left. It follows the
// page plan of the draw.io export (src/export/drawio.mjs): an overview, a network
// topology page and a page per group, with networks containing subnets containing
// what is placed in them. IDs, order and positions are deterministic.
//
// Large graphs are split: no page holds more than `maxShapes` resources. A page
// that is one part of several says so in its notes, and says what is not drawn.
//
// Every text in the scene has passed through redact() and has no character that
// XML 1.0 forbids. Writers still have to escape it for their own format.

import { profileOf, hasRole } from '../providers/registry.mjs';
import { redact } from '../report/facts.mjs';
import { withoutChildRecords, notDrawnNote } from '../graph/child-records.mjs';

// ---------------------------------------------------------------- provider wording
// The words and resource roles of this module come from the provider profile of the
// graph being drawn. buildScene() sets them before anything is laid out; a scene is
// built synchronously from start to end, so only one scene reads them at a time.
function sceneTerms(p) {
  const t = p.terms;
  return {
    group: t.group, groups: t.groups, account: t.account,
    noAccount: `No ${t.account}`, noGroup: `No ${t.group}`, otherGroups: `Other ${t.groups}`,
    topologyBesideHeading: p.network.topologyBesideHeading,
    dataLabels: { resourceId: 'Resource ID', type: 'Type', typeLabel: 'Type name', group: t.Group, account: t.Account, accountId: `${t.Account} ID`, region: 'Region', status: 'Status' },
  };
}
let profile = profileOf(null);
let SCENE_TERMS = sceneTerms(profile);
/** True when the node plays one of the network roles the profile knows (or names in node.role). */
const isRole = (node, ...roles) => hasRole(profile, node, ...roles);
// On the topology page: what sits inside a subnet, and what is listed beside the networks.
const IN_SUBNET = ['gateway'];
const BESIDE = ['gateway', 'connectivity', 'connectivity-detail'];

/** The most resources drawn on one page. More than this is split over several pages. */
export const MAX_SHAPES_PER_PAGE = 200;
/** The most linked resources from outside a group that are drawn beside it. */
export const MAX_OUTSIDE_SHAPES = 40;


// Category order on a group page, with the report's accent colours and a light fill of each.
export const SCENE_CATEGORIES = [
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
const CATEGORY = new Map(SCENE_CATEGORIES.map(([key, label, stroke, fill]) => [key, { label, stroke, fill }]));
const BRAND = '#1B2A44';
const INK = '#0F172A';

// Layout, in pixels.
const NODE_H = 68;
const NODE_H_TALL = 84;
const GAP_X = 44;
const GAP_Y = 30;
const PAD = 20;
const CHAR_W = 6.6;     // rough width of one 11px character
const MARGIN = 40;

const lower = (s) => String(s ?? '').toLowerCase();
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en');
const byNode = (a, b) => byText(a.typeLabel, b.typeLabel) || byText(a.name, b.name) || byText(a.id, b.id);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Text with nothing XML 1.0 forbids, and with anything that looks like a secret replaced. */
export function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(redact(String(value)).value)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}
/** One line of clean text: line breaks and tabs become spaces. */
const line = (value) => cleanText(value).replace(/[\n\t]+/g, ' ').trim();

// ---------------------------------------------------------------- pages and shapes

class Page {
  constructor(name) {
    this.name = name;
    this.shapes = [];
    this.connectors = [];
    this.notes = [];
    this.shapeOf = new Map(); // graph node id -> shape id
    this.byId = new Map();
  }

  /** Add a box. Coordinates are absolute, in pixels from the top left of the page. */
  add(shape) {
    const id = this.shapes.length + 1;
    const s = {
      id, parent: null, kind: 'text', role: 'text', title: '', lines: [], headerH: 0, data: [], ...shape,
      x: Math.round(shape.x), y: Math.round(shape.y), w: Math.round(shape.w), h: Math.round(shape.h),
    };
    this.shapes.push(s);
    this.byId.set(id, s);
    if (s.nodeId !== undefined) this.shapeOf.set(s.nodeId, id);
    return id;
  }
}

// A block knows its size and how to draw itself at an absolute position.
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

const STYLE = {
  group: { fill: '#FFFFFF', stroke: BRAND, text: '#FFFFFF', headerFill: BRAND, bold: true, fontSize: 13 },
  account: { fill: '#F8FAFC', stroke: '#475569', text: INK, headerFill: '#E2E8F0', bold: true, fontSize: 13 },
  vnet: { fill: '#F0FDFF', stroke: '#0E7490', text: INK, headerFill: '#CFFAFE', bold: true, fontSize: 12 },
  subnet: { fill: '#FFFFFF', stroke: '#0E7490', text: INK, headerFill: '#E0F2FE', bold: true, fontSize: 12 },
  outside: { fill: '#F8FAFC', stroke: '#64748B', text: '#334155', dashed: true, bold: true, fontSize: 12 },
  legend: { fill: '#FFFFFF', stroke: '#CBD5E1', text: INK, fontSize: 11, align: 'left' },
  title: { text: INK, bold: true, fontSize: 16, align: 'left' },
  note: { text: '#64748B', italic: true, fontSize: 11, align: 'left' },
  footer: { text: '#64748B', fontSize: 10, align: 'left' },
};
const bandStyle = (key) => {
  const c = CATEGORY.get(key) ?? CATEGORY.get('other');
  return { fill: '#FFFFFF', stroke: c.stroke, text: c.stroke, bold: true, fontSize: 12 };
};
function nodeStyle(node) {
  if (node.status !== 'resolved') return { fill: '#FFFFFF', stroke: '#94A3B8', text: '#475569', dashed: true, fontSize: 11 };
  const c = CATEGORY.get(node.category) ?? CATEGORY.get('other');
  return { fill: c.fill, stroke: c.stroke, text: INK, fontSize: 11 };
}

/** A container sized to its content. `spec` is { title, lines, role, style, data, nodeId, type }. */
function box(spec, inner, { header = 32, pad = PAD, minW = 200 } = {}) {
  const heading = [spec.title, ...(spec.lines ?? [])].join(' . ');
  const w = Math.max(inner.w + 2 * pad, minW, Math.ceil(heading.length * CHAR_W * 1.15) + 40);
  const h = inner.h + header + 2 * pad;
  return {
    w, h,
    place: (page, parent, x, y) => {
      const id = page.add({ ...spec, kind: 'container', parent, x, y, w, h, headerH: header });
      inner.place(page, id, x + pad, y + header + pad);
    },
  };
}

const textBlock = (text, w, h, style, role = 'note') => leaf(w, h, (page, parent, x, y) => {
  page.add({ kind: 'text', role, parent, x, y, w, h, title: '', lines: [].concat(text), style });
});
const note = (message, w = 420) => textBlock(message, w, 30, STYLE.note);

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
    title: line(opts.title),
    generator: line(opts.generator),
    maxShapes: opts.maxShapes,
    source: line((graph.sources ?? []).map((s) => s.path).filter(Boolean).join(', ')) || 'an inventory',
  };
}

const detailOf = (node) => node.details?.size ?? node.details?.addressPrefix ?? node.details?.addressSpace ?? node.details?.privateIp ?? '';

function dataRows(pairs) {
  const L = SCENE_TERMS.dataLabels;
  return Object.entries(pairs)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([key, value]) => ({ key, label: L[key] ?? key, value: line(value) }));
}

function nodeData(ctx, node) {
  return dataRows({
    resourceId: node.nativeId ?? node.id,
    type: node.type,
    typeLabel: node.typeLabel,
    group: node.scope?.group,
    account: ctx.accountName(node.scope?.account),
    accountId: node.scope?.account,
    region: node.scope?.region,
    status: node.status === 'resolved' ? 'In this inventory' : 'Not in this inventory',
  });
}

function labelLines(node, { withGroup = false } = {}) {
  const lines = [node.name, node.typeLabel];
  const detail = detailOf(node);
  if (detail) lines.push(Array.isArray(detail) ? detail.join(', ') : detail);
  if (withGroup && node.scope?.group) lines.push(`in ${node.scope.group}`);
  return lines.map(line);
}

function nodeWidth(nodes, opts) {
  const longest = nodes.reduce((m, n) => Math.max(m, ...labelLines(n, opts).map((l) => l.length)), 0);
  return Math.round(Math.min(300, Math.max(150, longest * CHAR_W + 26)));
}

function nodeLeaf(ctx, node, w, h, { withGroup = false } = {}) {
  const [title, ...lines] = labelLines(node, { withGroup });
  return leaf(w, h, (page, parent, x, y) => {
    page.add({
      kind: 'resource', role: node.status === 'resolved' ? 'resource' : 'unresolved', parent, x, y, w, h,
      title, lines, style: nodeStyle(node), data: nodeData(ctx, node), nodeId: node.id, type: node.type, category: node.category,
    });
  });
}

/** A grid of resources, all the same width. */
function nodeGrid(ctx, nodes, { maxCols = 8, withGroup = false } = {}) {
  const w = nodeWidth(nodes, { withGroup });
  // Every box in a grid has the height of the one with the most lines.
  const h = nodes.some((n) => labelLines(n, { withGroup }).length > 3) ? NODE_H_TALL : NODE_H;
  return flow(nodes.map((n) => nodeLeaf(ctx, n, w, h, { withGroup })), { maxCols, gapY: 26 });
}

function containerSpec(ctx, node, role, extraText) {
  return {
    role, title: line(node.name), lines: [node.typeLabel, [].concat(detailOf(node)).join(', '), extraText].filter(Boolean).map(line),
    style: STYLE[role], data: nodeData(ctx, node), nodeId: node.id, type: node.type, category: node.category,
  };
}

/** Where the straight line between two box centres leaves a box. */
function borderPoint(box, towardX, towardY) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = towardX - cx;
  const dy = towardY - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  const t = Math.min(dx === 0 ? Infinity : (box.w / 2) / Math.abs(dx), dy === 0 ? Infinity : (box.h / 2) / Math.abs(dy));
  return [Math.round((cx + dx * t) * 100) / 100, Math.round((cy + dy * t) * 100) / 100];
}

function connect(page, { from, to, label, dashed, both, data }) {
  const a = page.byId.get(from);
  const b = page.byId.get(to);
  if (!a || !b || a === b) return;
  const [x1, y1] = borderPoint(a, b.x + b.w / 2, b.y + b.h / 2);
  const [x2, y2] = borderPoint(b, a.x + a.w / 2, a.y + a.h / 2);
  // Put the label where it covers no resource box, if there is such a place on the line.
  const text = line(label);
  const half = text.length * 3 + 6;
  const resources = page.shapes.filter((s) => s.kind === 'resource');
  const clear = (t) => {
    const lx = x1 + (x2 - x1) * t;
    const ly = y1 + (y2 - y1) * t;
    return !resources.some((s) => lx + half > s.x && lx - half < s.x + s.w && ly + 9 > s.y && ly - 9 < s.y + s.h);
  };
  const labelT = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].find(clear) ?? 0.5;
  page.connectors.push({ id: page.connectors.length + 1, from, to, label: text, dashed: Boolean(dashed), both: Boolean(both), x1, y1, x2, y2, labelT, data });
}

/** Draw links between boxes that are on the page. A pair of links that mirror each other becomes one two-headed arrow. */
function drawEdges(ctx, page, edges, implied) {
  const drawn = new Map();
  for (const e of [...edges].sort((a, b) => byText(a.id, b.id))) {
    if (implied.has(e.id)) continue;
    const source = page.shapeOf.get(e.from);
    const target = page.shapeOf.get(e.to);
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
    const wording = profile.relationshipText[e.kind] ?? e.kind;
    const evidence = d.edges.flatMap((x) => (x.evidence ?? []).map((v) => ({ ...v, of: ctx.byId.get(x.from)?.name })));
    const fields = [...new Set(evidence.map((v) => `${v.of}: ${v.field}${Number.isInteger(v.line) ? ` (line ${v.line})` : ''}`))];
    const inferred = d.edges.every((x) => x.derivation === 'inferred');
    const unresolved = from?.status !== 'resolved' || to?.status !== 'resolved';
    connect(page, {
      from: d.source, to: d.target, label: wording, both: d.both, dashed: inferred || unresolved,
      data: dataRows({
        Relationship: wording, Kind: e.kind, From: from?.name, To: to?.name,
        Basis: inferred ? `Inferred: ${e.reason ?? 'no reason recorded'}` : 'Stated by a field',
        SourceField: fields.join('; '),
        TargetStatus: unresolved ? 'Not in this inventory' : 'In this inventory',
      }),
    });
  }
}

function legend(notDrawn = '') {
  const lines = [
    SCENE_CATEGORIES.map(([, label]) => label).join(' | '),
    'Solid arrow: a field in the inventory states the link.',
    'Dashed arrow: the link is inferred, or its target is not in this inventory.',
    'Dashed box: a resource that is not in this inventory.',
    'Each shape carries its resource ID, type, region and group as shape data.',
    ...(notDrawn ? [notDrawn] : []),
  ];
  const w = 640;
  const h = notDrawn ? 136 : 120;
  return leaf(w, h, (page, parent, x, y) => {
    page.add({ kind: 'text', role: 'legend', parent, x, y, w, h, title: 'Legend', lines, style: STYLE.legend, swatches: SCENE_CATEGORIES.map(([, label, stroke, fill]) => ({ label, stroke, fill })) });
  });
}

function finish(ctx, page, blocks) {
  const width = Math.max(640, ...blocks.map((b) => b.w));
  const all = stack([
    textBlock(`${ctx.title} - ${page.name}`, width, 30, STYLE.title, 'title'),
    ...page.notes.map((n) => textBlock(n, width, 22, STYLE.note, 'page-note')),
    ...blocks,
    legend(ctx.notDrawn),
    textBlock(`Generated by ${ctx.generator} from ${ctx.source}. Edit freely: this is a copy.`, width, 24, STYLE.footer, 'footer'),
  ], 30);
  all.place(page, null, MARGIN, MARGIN);
  page.width = Math.round(all.w + 2 * MARGIN);
  page.height = Math.round(all.h + 2 * MARGIN);
  return page;
}

// ---------------------------------------------------------------- pages

/** Networks among `members`, their subnets, and which subnet each other member sits in. */
function placement(ctx, members) {
  const memberIds = new Set(members.map((n) => n.id));
  const sorted = [...members].sort(byNode);
  const implied = new Set();
  const vnets = sorted.filter((n) => isRole(n, 'network'));
  const subnetsOf = new Map();
  const local = new Set();
  for (const v of vnets) {
    const subnets = [];
    for (const e of ctx.out.get(v.id) ?? []) {
      const s = ctx.byId.get(e.to);
      if (e.kind !== 'contains' || !isRole(s, 'subnet') || !memberIds.has(s.id) || local.has(s.id)) continue;
      local.add(s.id);
      implied.add(e.id);
      subnets.push(s);
    }
    subnetsOf.set(v.id, subnets.sort(byNode));
  }
  const direct = (n) => (ctx.out.get(n.id) ?? []).filter((e) => e.kind === 'subnet' && local.has(e.to)).sort((a, b) => byText(a.to, b.to))[0];
  const home = new Map();
  for (const n of sorted) {
    if (isRole(n, 'network') || local.has(n.id)) continue;
    const own = direct(n);
    if (own) { home.set(n.id, own.to); implied.add(own.id); continue; }
    // A virtual machine sits where its network interface does.
    const via = ctx.targets(n.id, 'network-interface').map((nic) => memberIds.has(nic.id) && direct(nic)).find(Boolean);
    if (via) home.set(n.id, via.to);
  }
  const rest = sorted.filter((n) => !isRole(n, 'network') && !local.has(n.id) && !home.has(n.id));
  return { memberIds, sorted, implied, vnets, subnetsOf, local, home, rest };
}

/** Members in drawing order (each network with its subnets and what is in them, then the rest by category), for splitting into parts. */
function drawingOrder(ctx, members) {
  const p = placement(ctx, members);
  const order = [];
  for (const v of p.vnets) {
    order.push(v);
    for (const s of p.subnetsOf.get(v.id)) order.push(s, ...p.sorted.filter((n) => p.home.get(n.id) === s.id));
  }
  for (const [key] of SCENE_CATEGORIES) order.push(...p.rest.filter((n) => (CATEGORY.has(n.category) ? n.category : 'other') === key));
  return order;
}

const chunks = (list, size) => {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out.length ? out : [[]];
};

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

/** One group (or a set of resources that belong to none), or one part of it. */
function groupPage(ctx, name, { title, members, data, total, hidden = new Set(), notes = [] }) {
  const page = new Page(name);
  page.notes.push(...notes);
  const p = placement(ctx, members);
  const blocks = [];
  for (const v of p.vnets) {
    const subnetBlocks = p.subnetsOf.get(v.id).map((s) => {
      const inside = p.sorted.filter((n) => p.home.get(n.id) === s.id);
      const inner = inside.length ? nodeGrid(ctx, inside, { maxCols: 4 }) : note(`Nothing on this page connects to this subnet.`, 330);
      return box(containerSpec(ctx, s, 'subnet'), inner);
    });
    const inner = subnetBlocks.length ? flow(subnetBlocks, { maxWidth: 1900, gapX: 30, gapY: 30 }) : note('No subnets are listed for this network on this page.');
    blocks.push(box(containerSpec(ctx, v, 'vnet'), inner));
  }
  for (const [key, label] of SCENE_CATEGORIES) {
    const list = p.rest.filter((n) => (CATEGORY.has(n.category) ? n.category : 'other') === key);
    if (!list.length) continue;
    blocks.push(box({ role: 'band', title: `${label} (${list.length})`, style: bandStyle(key), category: key }, nodeGrid(ctx, list, { maxCols: 8 }), { header: 28 }));
  }
  if (!blocks.length) blocks.push(note(`No resources in this ${SCENE_TERMS.group}.`));
  const count = total ?? members.length;
  const main = box({ role: 'group', title: `${title} (${plural(count, 'resource')})`, style: STYLE.group, data: dataRows(data ?? {}) }, stack(blocks, 30));

  // What the links of these resources name outside the page.
  const neighbours = new Map();
  let elsewhereOnOtherParts = 0;
  const around = edgesAround(ctx.edges, p.memberIds);
  for (const e of around) {
    const a = p.memberIds.has(e.from);
    const b = p.memberIds.has(e.to);
    if (a === b) continue;
    const other = ctx.byId.get(a ? e.to : e.from);
    if (!other) continue;
    if (hidden.has(other.id)) { elsewhereOnOtherParts++; continue; }
    neighbours.set(other.id, other);
  }
  const byGroupThenNode = (x, y) => byText(x.scope?.group, y.scope?.group) || byNode(x, y);
  const elsewhere = [...neighbours.values()].filter((n) => n.status === 'resolved').sort(byGroupThenNode);
  const missing = [...neighbours.values()].filter((n) => n.status !== 'resolved').sort(byGroupThenNode);
  const outside = [];
  const outsideBox = (heading, list) => {
    const shown = list.slice(0, MAX_OUTSIDE_SHAPES);
    if (list.length > shown.length) page.notes.push(`${heading}: ${shown.length} of ${list.length} linked resources are drawn; the other ${list.length - shown.length} and their links are left out so the page stays readable.`);
    outside.push(box({ role: 'outside', title: `${heading} (${list.length})`, style: STYLE.outside }, nodeGrid(ctx, shown, { maxCols: 6, withGroup: true }), { header: 28 }));
  };
  if (elsewhere.length) outsideBox(SCENE_TERMS.otherGroups, elsewhere);
  if (missing.length) outsideBox('Not in this inventory', missing);
  if (elsewhereOnOtherParts) page.notes.push(`${plural(elsewhereOnOtherParts, 'link')} to resources on the other pages of this ${SCENE_TERMS.group} ${elsewhereOnOtherParts === 1 ? 'is' : 'are'} not drawn here.`);

  finish(ctx, page, [main, ...(outside.length ? [flow(outside, { maxWidth: Math.max(main.w, 1200), gapX: 40, gapY: 30 })] : [])]);
  drawEdges(ctx, page, around, p.implied);
  return page;
}

/** One box per group and an arrow for the links that cross between two groups. */
function overviewPage(ctx, name, groups, notes = []) {
  const page = new Page(name);
  page.notes.push(...notes);
  const shapeOf = new Map();
  const w = Math.round(Math.min(320, Math.max(190, Math.max(...groups.map((g) => line(g.name).length)) * 7.4 + 30)));
  const groupLeaf = (g) => {
    const count = (g.members ?? []).filter((m) => ctx.byId.get(m)?.status === 'resolved').length;
    const c = ctx.containerById.get(g.id);
    return leaf(w, 72, (p, parent, x, y) => {
      shapeOf.set(g.id, p.add({
        kind: 'resource', role: 'group-summary', parent, x, y, w, h: 72,
        title: line(g.name), lines: [plural(count, 'resource'), c?.region].filter(Boolean).map(line),
        style: { fill: count ? '#DBEAFE' : '#F8FAFC', stroke: count ? BRAND : '#94A3B8', text: INK, dashed: !count, fontSize: 12 },
        data: dataRows({ group: g.name, account: ctx.accountName(g.account), accountId: g.account, region: c?.region, Resources: String(count), resourceId: c?.nativeId }),
      }));
    });
  };
  const accounts = [...new Set(groups.map((g) => lower(g.account)))];
  let main;
  if (accounts.length > 1) {
    main = flow(accounts.map((a) => {
      const mine = groups.filter((g) => lower(g.account) === a);
      const title = line(ctx.accountName(mine[0].account)) || SCENE_TERMS.noAccount;
      return box({ role: 'account', title: `${title} (${plural(mine.length, SCENE_TERMS.group)})`, style: STYLE.account, data: dataRows({ account: title, accountId: mine[0].account }) },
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
    if (!a || !b || a.id === b.id || !shapeOf.has(a.id) || !shapeOf.has(b.id)) continue;
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    const key = `${first.id}|${second.id}`;
    if (!pairs.has(key)) pairs.set(key, { first, second, forward: 0, back: 0 });
    if (a.id === first.id) pairs.get(key).forward++; else pairs.get(key).back++;
  }
  for (const key of [...pairs.keys()].sort(byText)) {
    const p = pairs.get(key);
    const [from, to] = p.forward >= p.back ? [p.first, p.second] : [p.second, p.first];
    const total = p.forward + p.back;
    connect(page, {
      from: shapeOf.get(from.id), to: shapeOf.get(to.id), label: plural(total, 'link'), both: Boolean(p.forward && p.back),
      data: dataRows({ From: from.name, To: to.name, Links: String(total) }),
    });
  }
  return page;
}

/** Networks with their subnets, and what connects networks to each other and to other sites. */
function topologyPage(ctx, name, vnets, { beside = [], notes = [], placed = new Set() } = {}) {
  const page = new Page(name);
  page.notes.push(...notes);
  const implied = new Set();
  const vnetBlocks = vnets.map((v) => {
    const subnets = [];
    for (const e of ctx.out.get(v.id) ?? []) {
      const s = ctx.byId.get(e.to);
      if (e.kind !== 'contains' || !isRole(s, 'subnet') || s.status !== 'resolved' || placed.has(s.id)) continue;
      placed.add(s.id);
      implied.add(e.id);
      subnets.push(s);
    }
    const subnetBlocks = subnets.sort(byNode).map((s) => {
      const inside = [];
      for (const e of ctx.into.get(s.id) ?? []) {
        const n = ctx.byId.get(e.from);
        if (e.kind !== 'subnet' || !n || n.status !== 'resolved' || !isRole(n, ...IN_SUBNET) || placed.has(n.id)) continue;
        placed.add(n.id);
        implied.add(e.id);
        inside.push(n);
      }
      const inner = inside.length ? nodeGrid(ctx, inside.sort(byNode), { maxCols: 3 }) : spacer(160, 4);
      return box(containerSpec(ctx, s, 'subnet'), inner, { pad: 14 });
    });
    const inner = subnetBlocks.length ? flow(subnetBlocks, { maxCols: 3, gapX: 30, gapY: 30 }) : note('No subnets are listed for this network.');
    return box(containerSpec(ctx, v, 'vnet', v.scope?.group ? `in ${v.scope.group}` : ''), inner);
  });
  const blocks = vnetBlocks.length ? [flow(vnetBlocks, { maxWidth: 2600, gapX: 140, gapY: 90 })] : [];

  const besideHere = beside.filter((n) => !placed.has(n.id));
  if (besideHere.length) {
    blocks.push(box({ role: 'band', title: `${SCENE_TERMS.topologyBesideHeading} (${besideHere.length})`, style: bandStyle('network'), category: 'network' }, nodeGrid(ctx, besideHere, { maxCols: 6, withGroup: true }), { header: 28 }));
  }
  const onPage = new Set([...vnets.map((n) => n.id), ...placed, ...besideHere.map((n) => n.id)]);
  // Networks and gateways that a link names but the inventory does not hold.
  const missing = new Map();
  for (const e of ctx.edges) {
    const a = onPage.has(e.from);
    const b = onPage.has(e.to);
    if (a === b) continue;
    const other = ctx.byId.get(a ? e.to : e.from);
    if (other && other.status !== 'resolved' && isRole(other, 'network', 'subnet', ...BESIDE)) missing.set(other.id, other);
  }
  if (missing.size) {
    const list = [...missing.values()].sort(byNode);
    const shown = list.slice(0, MAX_OUTSIDE_SHAPES);
    if (list.length > shown.length) page.notes.push(`Not in this inventory: ${shown.length} of ${list.length} are drawn; the rest are left out so the page stays readable.`);
    blocks.push(box({ role: 'outside', title: `Not in this inventory (${list.length})`, style: STYLE.outside }, nodeGrid(ctx, shown, { maxCols: 6, withGroup: true }), { header: 28 }));
  }
  if (!blocks.length) blocks.push(note('No networks on this page.'));
  finish(ctx, page, blocks);
  drawEdges(ctx, page, ctx.edges, implied);
  return page;
}

// ---------------------------------------------------------------- the scene

function pageNames(wanted) {
  const used = new Set();
  return wanted.map(({ name, hint }) => {
    const base = line(name).replace(/\s+/g, ' ').slice(0, 80) || 'Page';
    let candidate = base;
    if (used.has(lower(candidate)) && hint) candidate = `${base} (${line(hint).slice(0, 40)})`;
    for (let i = 2; used.has(lower(candidate)); i++) candidate = `${base} (${i})`;
    used.add(lower(candidate));
    return candidate;
  });
}

/**
 * Lay a graph out as pages of boxes and connectors.
 * @param graph  a SpartanAtlas graph, already narrowed to what should be drawn
 * @param opts   { title, generator, maxShapes = MAX_SHAPES_PER_PAGE }
 * @returns {{ title, generator, maxShapes, pages: Array<{ name, width, height, notes, shapes, connectors }> }}
 */
export function buildScene(whole, { title, generator, maxShapes = MAX_SHAPES_PER_PAGE } = {}) {
  // Child records (a record set, a scale set instance) are parts of a resource: listed in the tables, not drawn as shapes.
  const graph = withoutChildRecords(whole);
  const cap = Math.max(1, Math.floor(Number(maxShapes) || MAX_SHAPES_PER_PAGE));
  profile = profileOf(graph);
  SCENE_TERMS = sceneTerms(profile);
  const ctx = context(graph, { title: title ?? 'SpartanAtlas', generator: generator ?? 'SpartanAtlas', maxShapes: cap });
  ctx.notDrawn = notDrawnNote(whole);
  const resolved = ctx.nodes.filter((n) => n.status === 'resolved');
  const loose = resolved.filter((n) => !ctx.memberOf.has(n.id) && (ctx.groups.length === 0 || !n.scope?.group));
  const groups = [...ctx.groups].sort((a, b) => byText(a.name, b.name) || byText(ctx.accountName(a.account), ctx.accountName(b.account)) || byText(a.id, b.id));
  const splitNote = (what, part, parts, from, to, total) => `Part ${part} of ${parts}: ${what} ${from} to ${to} of ${total}. A page holds at most ${cap} so it stays readable.`;

  const plan = [];
  if (groups.length > 1) {
    const ordered = [...groups].sort((a, b) => byText(ctx.accountName(a.account), ctx.accountName(b.account)) || byText(a.name, b.name) || byText(a.id, b.id));
    const parts = chunks(ordered, cap);
    parts.forEach((part, i) => plan.push({
      name: parts.length > 1 ? `Overview (${i + 1} of ${parts.length})` : 'Overview',
      build: (n) => overviewPage(ctx, n, part, parts.length > 1 ? [
        splitNote(SCENE_TERMS.groups, i + 1, parts.length, i * cap + 1, i * cap + part.length, ordered.length),
        `Links between ${SCENE_TERMS.groups} on different overview pages are not drawn.`,
      ] : []),
    }));
  }

  const vnets = resolved.filter((n) => isRole(n, 'network')).sort((a, b) => byText(a.scope?.group, b.scope?.group) || byNode(a, b));
  if (vnets.length) {
    // Pack whole networks (with their subnets) onto pages of at most `cap` boxes.
    const sizeOf = (v) => 1 + (ctx.out.get(v.id) ?? []).filter((e) => e.kind === 'contains' && isRole(ctx.byId.get(e.to), 'subnet')).length;
    const parts = [];
    let current = [];
    let used = 0;
    for (const v of vnets) {
      const size = sizeOf(v);
      if (current.length && used + size > cap) { parts.push(current); current = []; used = 0; }
      current.push(v);
      used += size;
    }
    if (current.length) parts.push(current);
    const beside = resolved.filter((n) => isRole(n, ...BESIDE)).sort(byNode);
    const besideParts = chunks(beside, cap);
    const total = parts.length + (parts.length > 1 || besideParts.length > 1 ? besideParts.filter((b) => b.length).length : 0);
    const placed = new Set();
    if (total === 1) {
      plan.push({ name: 'Network topology', build: (n) => topologyPage(ctx, n, vnets, { beside, placed }) });
    } else {
      let from = 1;
      parts.forEach((part, i) => {
        const start = from;
        from += part.length;
        plan.push({
          name: `Network topology (${i + 1} of ${total})`,
          build: (n) => topologyPage(ctx, n, part, { placed, notes: [
            splitNote('networks', i + 1, total, start, start + part.length - 1, vnets.length),
            'Links to networks on other pages are not drawn here.',
          ] }),
        });
      });
      besideParts.filter((b) => b.length).forEach((part, i) => plan.push({
        name: `Network topology (${parts.length + i + 1} of ${total})`,
        build: (n) => topologyPage(ctx, n, [], { beside: part, placed, notes: [
          `Part ${parts.length + i + 1} of ${total}: ${SCENE_TERMS.topologyBesideHeading.toLowerCase()} that are not inside a subnet drawn on an earlier page.`,
          'Links to networks on other pages are not drawn here.',
        ] }),
      }));
    }
  }

  const addGroupPages = (name, hint, members, data) => {
    if (members.length <= cap) {
      plan.push({ name, hint, build: (n) => groupPage(ctx, n, { title: name, members, data }) });
      return;
    }
    const order = drawingOrder(ctx, members);
    const parts = chunks(order, cap);
    const all = new Set(order.map((n) => n.id));
    parts.forEach((part, i) => {
      const here = new Set(part.map((n) => n.id));
      const hidden = new Set([...all].filter((id) => !here.has(id)));
      plan.push({
        name: `${name} (${i + 1} of ${parts.length})`, hint,
        build: (n) => groupPage(ctx, n, {
          title: name, members: part, data, total: order.length, hidden,
          notes: [splitNote('resources', i + 1, parts.length, i * cap + 1, i * cap + part.length, order.length)],
        }),
      });
    });
  };
  for (const g of groups) {
    const c = ctx.containerById.get(g.id);
    const members = (g.members ?? []).map((m) => ctx.byId.get(m)).filter((x) => x && x.status === 'resolved');
    addGroupPages(g.name, ctx.accountName(g.account), members, { group: g.name, account: ctx.accountName(g.account), accountId: g.account, region: c?.region, resourceId: c?.nativeId });
  }
  if (loose.length) addGroupPages(groups.length ? SCENE_TERMS.noGroup : 'Resources', undefined, loose, {});
  if (!plan.length) plan.push({ name: 'Overview', build: (n) => finish(ctx, new Page(n), [note('There are no resources in this export.')]) });

  const names = pageNames(plan);
  const pages = plan.map((p, i) => p.build(names[i]));
  return {
    title: ctx.title, generator: ctx.generator, source: ctx.source, maxShapes: cap,
    pages: pages.map((p) => ({ name: p.name, width: p.width, height: p.height, notes: p.notes, shapes: p.shapes, connectors: p.connectors })),
  };
}

/** Escape clean text for XML text content or an attribute value. */
export const escXml = (value) => cleanText(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
