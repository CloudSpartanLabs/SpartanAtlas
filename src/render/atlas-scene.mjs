// Scenes for the atlas view: what one diagram shows, as nested boxes, the resources
// in them and the links between those resources. A scene is plain data; the kernel
// (atlas-kernel.mjs) lays it out and the page (atlas-page.mjs) draws it.
//
// Everything here reads the provider-neutral graph. Words that belong to a provider
// (what an account or a group is called) come from the caller as `terms`.

import { createHash } from 'node:crypto';
import { diagramMarkers } from './diagram-findings.mjs';
import { isChildRecord } from '../graph/child-records.mjs';

export const CATEGORY_ORDER = ['network', 'compute', 'data', 'storage', 'integration', 'security', 'identity', 'management', 'other'];

// ---- Defaults used only when the caller passes no provider profile -----------------
// Neutral words, so a scene built without a profile still reads correctly.
export const DEFAULT_TERMS = {
  account: 'account', accounts: 'accounts', Account: 'Account', Accounts: 'Accounts',
  group: 'group', groups: 'groups', Group: 'Group', Groups: 'Groups',
  container: 'organizational container', containers: 'organizational containers', Container: 'Organizational container', Containers: 'Organizational containers',
  root: 'Root',
};
// A resource that exists only as a part of another one is folded into it at the
// "standard" detail level: the far end of a link of one of these kinds, when exactly
// one resource owns it, and a child resource of one of these type endings.
export const FOLD_RULES = { linkKinds: ['network-interface', 'disk'], childTypeEndings: ['/extensions'], childLinkKind: 'parent' };
// Links that say how a resource is reached or guarded; their ends make up the security diagram.
export const SECURITY_LINK_KINDS = ['public-ip', 'network-security-group', 'private-link', 'firewall-policy', 'network-rule'];
// -------------------------------------------------------------------------------------

const SEVERITY_RANK = { high: 3, medium: 2, low: 1, info: 0 };
const lower = (s) => String(s ?? '').toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many ?? `${one}s`)}`;

/** A short, stable name for a scope, used to key the browser's saved working layout. */
export function scopeHash(graph, diagramId) {
  const src = graph.sources?.[0] ?? {};
  return createHash('sha256').update(JSON.stringify([diagramId, src.provider ?? null, src.scope ?? null])).digest('hex').slice(0, 16);
}

/**
 * Lookups shared by every scene of one graph.
 * @param graph
 * @param {object} o
 *   terms, findingSources, privilegedRoles   from the provider profile
 *   headline Map(id -> text), facts Map(id -> [[label, value]])
 *   detailsHref(node), diagramHref(node)     same-folder links, or null
 *   costs Map(id -> [{ currency, amount }])  from nodeCosts(graph)
 *   change { added, modified, removed: node[], label }  from a comparison, optional
 *   direction, nonTransitive, relationText   the dependency rules trace uses
 *   cleanTags(tags) -> tags                  redaction
 */
export function sceneContext(graph, o = {}) {
  const terms = { ...DEFAULT_TERMS, ...(o.terms ?? {}) };
  const accountNames = new Map((graph.containers ?? []).filter((c) => c.kind === 'account').map((c) => [lower(String(c.nativeId ?? c.id).split('/').pop()), c.name]));
  const groupOf = new Map();
  for (const g of graph.groups) for (const m of g.members) groupOf.set(m, g);
  // A child record (a record set of a zone, an instance of a scale set) is not a member
  // of a group: it goes where the resource it belongs to goes.
  // rootOf: child record -> the nearest resource above it that is not itself a child record
  // (absent when there is none, or the chain runs in a circle). The order of nodes does not matter.
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const rootOf = new Map();
  for (const n of graph.nodes) {
    if (!isChildRecord(n)) continue;
    const seen = new Set([n.id]);
    let up = byId.get(n.details.childOf);
    while (up && isChildRecord(up) && !seen.has(up.id)) { seen.add(up.id); up = byId.get(up.details.childOf); }
    if (up && !isChildRecord(up)) rootOf.set(n.id, up.id);
  }
  for (const [id, root] of rootOf) if (groupOf.has(root) && !groupOf.has(id)) groupOf.set(id, groupOf.get(root));
  const findings = new Map();
  for (const f of graph.findings ?? []) {
    if (f.node == null) continue;
    if (!findings.has(f.node)) findings.set(f.node, []);
    findings.get(f.node).push(f);
  }
  const sourceLabel = (s) => o.findingSources?.[s]?.short ?? o.findingSources?.[s]?.label ?? s;
  return {
    graph, terms, accountNames, groupOf, findings, sourceLabel, rootOf,
    byId,
    markers: diagramMarkers(graph),
    headline: o.headline ?? new Map(), facts: o.facts ?? new Map(),
    detailsHref: o.detailsHref ?? (() => null), diagramHref: o.diagramHref ?? (() => null),
    costs: o.costs ?? new Map(), costNote: o.costNote ?? '',
    change: o.change ?? null,
    direction: o.direction ?? {}, nonTransitive: o.nonTransitive ?? [], relationText: o.relationText ?? {},
    privilegedRoles: (o.privilegedRoles ?? ['owner']).map(lower),
    cleanTags: o.cleanTags ?? ((t) => t),
    generator: o.generator ?? 'SpartanAtlas',
    maxNodes: o.maxNodes ?? 400, perBox: o.perBox ?? 48, detail: o.detail ?? null, overlays: o.overlays ?? {},
    icons: o.icons ?? (() => null),
  };
}

/** One scene under construction. */
export class Scene {
  constructor(ctx, meta) {
    this.ctx = ctx; this.meta = meta;
    this.B = []; this.N = []; this.E = [];
    this.boxAt = new Map(); this.nodeAt = new Map(); this.edgeKeys = new Set();
    this.raw = []; // per node: { account, group } in lower case, for boundary checks
    this.kids = new Map(); this.kidsAt = -1; // child records waiting for the resource they belong to
  }

  box({ id, label, sub, kind, parent = -1, collapsed = false, arrange, rows, panel, count, overlay, node }) {
    if (this.boxAt.has(id)) return this.boxAt.get(id);
    const b = { id, l: String(label), k: kind, p: parent };
    if (sub) b.s = String(sub);
    if (collapsed) b.c = 1;
    if (arrange) b.a = arrange;
    if (rows?.length) b.rows = rows.map(String);
    if (panel?.length) b.x = panel;
    if (count !== undefined) b.rc = count;
    if (overlay) b.ov = overlay;
    this.B.push(b);
    this.boxAt.set(id, this.B.length - 1);
    if (node) this.node(node, this.B.length - 1, { rb: 1 });
    return this.B.length - 1;
  }

  /** Add a graph node to a box. A node appears once per scene; the first box wins. */
  node(n, box, extra = {}) {
    if (this.nodeAt.has(n.id)) return this.nodeAt.get(n.id);
    const { ctx } = this;
    // A child record is drawn only with the resource it belongs to, in that resource's box,
    // and is folded into it below the full level. Without its owner it is not drawn: it
    // is never a loose box. The one exception is the resource a diagram is about.
    // It waits until the scene's resources are in (placeKids), so the order of nodes never matters.
    let owner;
    if (isChildRecord(n) && !extra.fx) {
      if (extra.owner === undefined) { if (!this.kids.has(n.id)) this.kids.set(n.id, { n, extra }); return undefined; }
      owner = extra.owner;
      box = this.N[owner].b;
      extra = { ...extra, owner: undefined, cr: 1 };
    }
    const fs = ctx.findings.get(n.id) ?? [];
    const rec = { id: n.id, n: n.name, t: n.typeLabel, ty: n.type, c: n.category, b: box, s: n.status === 'resolved' ? 1 : 0 };
    const account = n.scope?.account ? (ctx.accountNames.get(lower(n.scope.account)) ?? n.scope.account) : '';
    if (n.scope?.group) rec.g = n.scope.group;
    if (account) rec.a = account;
    if (n.scope?.region) rec.r = n.scope.region;
    const tags = n.details?.tags && Object.keys(n.details.tags).length ? ctx.cleanTags(n.details.tags) : null;
    if (tags) rec.tg = tags;
    const headline = ctx.headline.get(n.id);
    if (headline) rec.h = headline;
    const facts = ctx.facts.get(n.id);
    if (facts?.length) rec.kf = facts.filter(([l]) => l !== 'Tags').slice(0, 8);
    const p = ctx.detailsHref(n); if (p) rec.p = p;
    const d = ctx.diagramHref(n); if (d) rec.d = d;
    if (fs.length) {
      rec.f = fs.map((f) => ({ s: f.severity, c: f.certainty, o: ctx.sourceLabel(f.source), t: f.title }));
      rec.sv = fs.reduce((m, f) => Math.max(m, SEVERITY_RANK[f.severity] ?? 0), 0);
    }
    const m = ctx.markers.get(n.id);
    if (m) rec.mk = { ...(m.reported ? { r: m.reported.severity, rn: m.reported.findings.length } : {}), ...(m.potential ? { p: m.potential.severity, pn: m.potential.findings.length } : {}) };
    const cost = ctx.costs.get(n.id);
    if (cost?.length) rec.co = cost.map((r) => [r.currency, r.amount]);
    if (ctx.change?.added.has(n.id)) rec.ch = 'a';
    else if (ctx.change?.modified.has(n.id)) rec.ch = 'm';
    Object.assign(rec, extra);
    this.N.push(rec);
    this.raw.push({ account: lower(n.scope?.account), group: lower(n.scope?.group), resolved: n.status === 'resolved', owner });
    this.nodeAt.set(n.id, this.N.length - 1);
    return this.N.length - 1;
  }

  /** Add something that is not a resource: a principal, a role scope. */
  pseudo({ id, name, typeLabel, category = 'identity', panel, ...extra }, box) {
    if (this.nodeAt.has(id)) return this.nodeAt.get(id);
    const rec = { id, n: String(name), t: String(typeLabel), ty: '', c: category, b: box, s: 1, ps: 1, ...extra };
    if (panel?.length) rec.x = panel;
    this.N.push(rec);
    this.raw.push({ account: '', group: '', resolved: true });
    this.nodeAt.set(id, this.N.length - 1);
    return this.N.length - 1;
  }

  /**
   * Put the waiting child records with the nearest resource above them that is drawn
   * (a child record of a child record goes to the same one). Those whose owner is not
   * in the scene keep waiting; at the end they are counted, not drawn.
   */
  placeKids() {
    if (!this.kids.size || this.kidsAt === this.N.length) return;
    const { byId } = this.ctx;
    for (const [id, { n, extra }] of [...this.kids]) {
      const seen = new Set([id]);
      let up = n.details.childOf; let owner;
      while (up !== undefined && up !== null && !seen.has(up)) {
        seen.add(up);
        const at = this.nodeAt.get(up);
        if (at !== undefined && this.raw[at].owner === undefined) { owner = at; break; }
        const node = byId.get(up);
        if (!node || !isChildRecord(node)) break;
        up = node.details.childOf;
      }
      if (owner === undefined) continue;
      this.kids.delete(id);
      this.node(n, -1, { ...extra, owner });
    }
    this.kidsAt = this.N.length;
  }

  link(fromId, toId, { kind, inferred = false, field = '', reason = '', label = '', privileged = false } = {}) {
    this.placeKids();
    const f = this.nodeAt.get(fromId); const t = this.nodeAt.get(toId);
    if (f === undefined || t === undefined || f === t) return;
    const key = `${f}|${kind}|${t}|${label}`;
    if (this.edgeKeys.has(key)) return;
    this.edgeKeys.add(key);
    const e = { f, t, k: kind };
    if (inferred) e.i = 1;
    if (field) e.e = field;
    if (reason) e.w = reason;
    if (label) e.l = label;
    if (privileged) e.pv = 1;
    this.E.push(e);
  }

  /** Every link of the graph whose two ends are in the scene. */
  graphLinks(only = () => true, around = null) {
    this.placeKids();
    // `around`: the IDs `only` asks for at one end or the other, so only their links are tried.
    for (const e of (around ? linksAround(this.ctx.graph, around) : this.ctx.graph.edges)) {
      if (!this.nodeAt.has(e.from) || !this.nodeAt.has(e.to) || !only(e)) continue;
      this.link(e.from, e.to, { kind: e.kind, inferred: e.derivation === 'inferred', field: e.evidence?.[0]?.field ?? '', reason: e.reason ?? '' });
    }
  }

  /** The resources of the earlier inventory that are gone, in their own box. Shown only with the change overlay. */
  removed(keep = () => true) {
    const gone = (this.ctx.change?.removed ?? []).filter(keep);
    if (!gone.length) return;
    const box = this.box({ id: 'box:removed', label: 'Removed since the earlier inventory', sub: 'no longer in the inventory', kind: 'removed', overlay: 'change' });
    for (const n of gone) this.node(n, box, { ch: 'r', p: undefined, d: undefined, mk: undefined, f: undefined, co: undefined });
  }

  finish({ fold = true, layers = false, unlinked = false, rootArrange, focus } = {}) {
    this.placeKids();
    const { ctx, N, E, B } = this;
    // Folding: a part of another resource is counted on it at the standard level.
    if (fold) {
      const owners = new Map();
      for (const e of E) {
        if (FOLD_RULES.linkKinds.includes(e.k)) { if (!owners.has(e.t)) owners.set(e.t, new Set()); owners.get(e.t).add(e.f); }
        else if (e.k === FOLD_RULES.childLinkKind && FOLD_RULES.childTypeEndings.some((s) => N[e.f].ty.endsWith(s))) { if (!owners.has(e.f)) owners.set(e.f, new Set()); owners.get(e.f).add(e.t); }
      }
      for (const [child, set] of owners) {
        const owner = [...set][0];
        if (set.size !== 1 || owners.has(owner) && owners.get(owner).size === 1 || N[child].rb || N[owner].rb || N[child].ch === 'r' || N[owner].ch === 'r' || N[child].fx) continue;
        N[child].fo = owner;
      }
      this.raw.forEach((r, i) => { if (r.owner !== undefined && N[i].ch !== 'r') N[i].fo = r.owner; });
    }
    // Boundaries a link crosses: 1 another group, 2 another account.
    for (const e of E) {
      const a = this.raw[e.f]; const b = this.raw[e.t];
      if (!a.account || !b.account) continue;
      if (a.account !== b.account) e.x = 2;
      else if (a.group !== b.group) e.x = 1;
    }
    if (layers) this.#ranks();
    if (unlinked) this.#unlinkedBoxes();

    // Order: by category, then name. The order of cards in a box follows it.
    const order = N.map((_, i) => i).sort((x, y) => (CATEGORY_ORDER.indexOf(N[x].c) - CATEGORY_ORDER.indexOf(N[y].c)) || byText(lower(N[x].n), lower(N[y].n)) || byText(N[x].id, N[y].id));
    const at = new Array(N.length);
    order.forEach((old, now) => { at[old] = now; });
    const nodes = order.map((old) => { const n = N[old]; if (n.fo !== undefined) n.fo = at[n.fo]; return n; });
    for (const e of E) { e.f = at[e.f]; e.t = at[e.t]; }
    for (const n of nodes) for (const k of Object.keys(n)) if (n[k] === undefined) delete n[k];

    // Per box, over everything inside it: markers, changes, cost per currency.
    const agg = B.map(() => ({ mr: 0, mp: 0, a: 0, m: 0, r: 0, cost: new Map(), n: 0 }));
    for (const n of nodes) {
      for (let b = n.b, guard = 0; b >= 0 && guard < 64; b = B[b].p, guard++) {
        const g = agg[b];
        if (n.ch !== 'r') g.n++;
        if (n.mk?.r) g.mr++;
        if (n.mk?.p) g.mp++;
        if (n.ch === 'a') g.a++; else if (n.ch === 'm') g.m++; else if (n.ch === 'r') g.r++;
        for (const [cur, amt] of n.co ?? []) g.cost.set(cur, (g.cost.get(cur) ?? 0) + amt);
      }
    }
    B.forEach((b, i) => {
      const g = agg[i];
      if (g.mr || g.mp) b.mk = [g.mr, g.mp];
      if (g.a || g.m || g.r) b.cg = [g.a, g.m, g.r];
      if (g.cost.size) b.co = [...g.cost].map(([c, v]) => [c, Math.round(v * 100) / 100]).sort((x, y) => y[1] - x[1] || byText(x[0], y[0]));
    });
    // Open by default only when everything fits under the size guard.
    const cards = nodes.filter((n) => n.fo === undefined && !n.rb && n.ch !== 'r').length;
    const over = cards > ctx.maxNodes;
    if (over) { const holds = new Set(nodes.filter((n) => !n.rb).map((n) => n.b)); B.forEach((b, i) => { if (holds.has(i)) b.c = 1; }); }

    // The largest cost per currency, for the cost bars. Amounts in different currencies are never compared.
    const top = new Map();
    for (const n of nodes) for (const [cur, amt] of n.co ?? []) top.set(cur, Math.max(top.get(cur) ?? 0, amt));
    const types = [...new Set(nodes.map((n) => n.ty).filter(Boolean))].sort();
    const icons = {};
    for (const ty of types) { const uri = ctx.icons(ty); if (uri) icons[ty] = uri; }
    const m = this.meta;
    const D = {
      id: m.id, kind: m.kind ?? m.id, title: m.title, sub: m.subtitle ?? '',
      scope: scopeHash(ctx.graph, m.id),
      B, N: nodes, E,
      rel: ctx.relationText, dir: ctx.direction, stop: ctx.nonTransitive,
      terms: { Account: ctx.terms.Account, Group: ctx.terms.Group, Accounts: ctx.terms.Accounts, Groups: ctx.terms.Groups },
      opts: {
        detail: ctx.detail ?? m.detail ?? (over ? 'overview' : 'standard'),
        maxNodes: ctx.maxNodes, perBox: ctx.perBox,
        ov: { security: Boolean(m.overlays?.security ?? ctx.overlays.security), change: Boolean((m.overlays?.change ?? ctx.overlays.change) && ctx.change), cost: Boolean((m.overlays?.cost ?? ctx.overlays.cost) && top.size), cross: Boolean(m.overlays?.cross ?? ctx.overlays.crossBoundary) },
      },
      has: { security: nodes.some((n) => n.mk), change: Boolean(ctx.change) && nodes.length > 0, cost: top.size > 0, cross: E.some((e) => e.x), folds: nodes.some((n) => n.fo !== undefined), layers },
      icons,
      notes: [...(m.notes ?? [])],
    };
    if (m.noun) D.noun = m.noun;
    if (rootArrange) D.a = rootArrange;
    if (focus !== undefined && this.nodeAt.has(focus)) D.focus = focus;
    if (top.size) { D.cur = Object.fromEntries(top); if (ctx.costNote) D.costNote = ctx.costNote; }
    if (ctx.change) D.changeNote = ctx.change.label ?? '';
    D.stats = { resources: nodes.filter((n) => !n.ps && n.s && n.ch !== 'r' && !n.cr).length, links: E.length, boxes: B.length };
    const kids = nodes.filter((n) => n.cr).length;
    if (kids) D.stats.childRecords = kids;
    // Child records asked for whose owner is not drawn here, is not in the inventory, or cannot be told (a circle).
    if (this.kids.size) { D.stats.childRecordsNotDrawn = this.kids.size; D.notes.push(`${this.kids.size} child ${this.kids.size === 1 ? 'record is' : 'records are'} not drawn: the resource ${this.kids.size === 1 ? 'it belongs' : 'they belong'} to is not in this diagram.`); }
    return D;
  }

  // Rank for the layered arrangement: 0 for what nothing depends on, then one more
  // for each step along "depends on". Resources on a cycle take the rank they reach first.
  #ranks() {
    const { N, E, ctx } = this;
    const needs = N.map(() => []); const indeg = new Int32Array(N.length);
    const dirOf = (k) => ctx.direction[k] ?? ctx.direction.default ?? 'from-depends-on-to';
    for (const e of E) {
      const d = dirOf(e.k);
      if (d === 'both') continue;
      const [a, b] = d === 'to-depends-on-from' ? [e.t, e.f] : [e.f, e.t];
      needs[a].push(b); indeg[b]++;
    }
    const rank = new Int32Array(N.length); const done = new Uint8Array(N.length);
    let queue = []; for (let i = 0; i < N.length; i++) if (!indeg[i]) queue.push(i);
    let left = N.length;
    while (left > 0) {
      if (!queue.length) { // a cycle: release the lowest-numbered node that is still waiting
        let pick = -1; for (let i = 0; i < N.length; i++) if (!done[i]) { pick = i; break; }
        if (pick < 0) break;
        queue.push(pick);
      }
      const next = [];
      for (const i of queue) {
        if (done[i]) continue;
        done[i] = 1; left--;
        for (const j of needs[i]) { if (done[j]) continue; if (rank[i] + 1 > rank[j]) rank[j] = Math.min(rank[i] + 1, 40); if (--indeg[j] <= 0) next.push(j); }
      }
      queue = next;
    }
    N.forEach((n, i) => { if (rank[i]) n.rk = rank[i]; });
    for (const b of this.B) if (!b.a) b.a = 'layers';
  }

  // Resources without any link go to a closed box of their own inside their box.
  #unlinkedBoxes() {
    const { N, E, B } = this;
    const linked = new Uint8Array(N.length);
    for (const e of E) { linked[e.f] = 1; linked[e.t] = 1; }
    const per = new Map();
    N.forEach((n, i) => { if (n.rb || n.ch === 'r') return; if (!per.has(n.b)) per.set(n.b, { loose: [], tied: 0 }); const p = per.get(n.b); if (linked[i]) p.tied++; else p.loose.push(i); });
    for (const [b, p] of [...per].sort((x, y) => x[0] - y[0])) {
      if (p.loose.length < 4 || !p.tied || B[b].k === 'removed') continue;
      const box = this.box({ id: `${B[b].id}#unlinked`, label: 'Unlinked resources', sub: 'no link read from the inventory', kind: 'unlinked', parent: b, collapsed: true });
      for (const i of p.loose) N[i].b = box;
    }
  }
}

/**
 * Boxes for the hierarchy of a graph: containers, accounts, groups. Boxes are made
 * when first asked for, so a scene holds only the ones it uses, unless `all()` is called.
 */
export class Hierarchy {
  constructor(scene, { groupArrange } = {}) {
    this.scene = scene; this.ctx = scene.ctx; this.groupArrange = groupArrange;
    const { graph } = this.ctx;
    this.containers = new Map((graph.containers ?? []).map((c) => [c.id, c]));
    this.accounts = new Map();
    for (const c of graph.containers ?? []) if (c.kind === 'account') this.accounts.set(lower(String(c.nativeId ?? c.id).split('/').pop()), c);
  }

  container(c) {
    const { terms } = this.ctx;
    const parent = c.parent && this.containers.has(c.parent) ? this.container(this.containers.get(c.parent)) : -1;
    return this.scene.box({ id: `box:${c.id}`, label: c.name, sub: c.kind === 'account' ? terms.Account : terms.Container, kind: c.kind === 'account' ? 'account' : 'container', parent });
  }

  account(key) {
    const c = this.accounts.get(lower(key));
    if (c) return this.container(c);
    if (!key) return -1;
    return this.scene.box({ id: `box:account:${lower(key)}`, label: key, sub: this.ctx.terms.Account, kind: 'account' });
  }

  group(g) {
    return this.scene.box({ id: `box:${g.id}`, label: g.name, sub: this.ctx.terms.Group, kind: 'group', parent: this.account(g.account), arrange: this.groupArrange });
  }

  outside() {
    return this.scene.box({ id: 'box:outside', label: 'Not in this inventory', sub: 'named by a link, not read', kind: 'outside' });
  }

  /** The box a node belongs in. */
  of(n) {
    // A child record goes into its owner's box (Scene.node sees to that) and never opens a box of its own.
    if (isChildRecord(n) && n.id !== this.keep) return -1;
    const g = this.ctx.groupOf.get(n.id);
    if (g) return this.group(g);
    if (n.status !== 'resolved') return this.outside();
    const acc = this.account(n.scope?.account);
    return this.scene.box({ id: `box:ungrouped:${lower(n.scope?.account)}`, label: `Outside any ${this.ctx.terms.group}`, kind: 'group', parent: acc });
  }

  /** Make a box for every container and group, in name order, so empty ones are shown too. */
  all() {
    const { graph } = this.ctx;
    const depth = (c) => { let d = 0; for (let p = c; p?.parent && d < 32; p = this.containers.get(p.parent)) d++; return d; };
    for (const c of [...(graph.containers ?? [])].filter((x) => x.kind !== 'group').sort((a, b) => depth(a) - depth(b) || byText(lower(a.name), lower(b.name)) || byText(a.id, b.id))) this.container(c);
    for (const g of [...graph.groups].sort((a, b) => byText(lower(a.name), lower(b.name)) || byText(a.id, b.id))) this.group(g);
  }
}

const SORTED = new WeakMap();
const sortedNodes = (graph) => {
  if (!SORTED.has(graph)) SORTED.set(graph, [...graph.nodes].sort((a, b) => byText(a.id, b.id)));
  return SORTED.get(graph);
};
const sortedGroups = (graph) => [...graph.groups].sort((a, b) => byText(lower(a.name), lower(b.name)) || byText(a.id, b.id));

/** Every resource in its container, account and group. */
export function overviewScene(ctx, { id = 'overview', title, subtitle, detail = 'overview' } = {}) {
  const s = new Scene(ctx, { id, title: title ?? 'Environment overview', subtitle: subtitle ?? `${ctx.terms.Containers}, ${ctx.terms.accounts} and ${ctx.terms.groups} with what each holds. Open a ${ctx.terms.group} to see its resources.`, detail });
  const h = new Hierarchy(s);
  h.all();
  for (const n of sortedNodes(ctx.graph)) s.node(n, h.of(n));
  s.graphLinks();
  s.removed();
  return s.finish();
}

/** Containers, accounts and groups with the role assignments made at each. No resources are drawn. */
export function hierarchyScene(ctx) {
  const { graph, terms } = ctx;
  const read = Array.isArray(graph.permissions);
  const s = new Scene(ctx, {
    id: 'hierarchy', title: `${terms.Containers}, ${terms.accounts} and access`,
    subtitle: `Where each ${terms.account} and ${terms.group} sits, and the role assignments made at each scope.`,
    notes: [read ? 'A role assignment is counted at the scope it was made on. Assignments made higher up also apply below; each box says how many it inherits.' : 'Role assignments were not read for this inventory, so access is not shown. That does not mean nobody has access.'],
  });
  const perScope = new Map();
  for (const p of graph.permissions ?? []) {
    const k = lower(p.scope?.id);
    if (!perScope.has(k)) perScope.set(k, []);
    perScope.get(k).push(p);
  }
  const who = (p) => (p.principal?.name ? `${p.principal.name} (${p.principal.type ?? 'principal'})` : `${p.principal?.type ?? 'Principal'} ${p.principal?.id ?? ''}`);
  const isPrivileged = (p) => ctx.privilegedRoles.includes(lower(p.role));
  const resources = new Map(); // group id -> resolved resources
  for (const g of graph.groups) resources.set(g.id, g.members.filter((m) => ctx.byId.get(m)?.status === 'resolved').length);
  const inGroup = new Map(); // group id -> assignments made on resources inside it
  for (const p of graph.permissions ?? []) {
    if (p.scope?.kind !== 'resource') continue;
    const g = p.scope.node ? ctx.groupOf.get(p.scope.node) : null;
    if (g) inGroup.set(g.id, (inGroup.get(g.id) ?? 0) + 1);
  }
  const containers = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const depth = (c) => { let d = 0; for (let p = c; p?.parent && d < 32; p = containers.get(p.parent)) d++; return d; };
  const inheritedBy = new Map();
  const boxOf = new Map();
  const describe = (scopeId, inherited, extra = []) => {
    const here = perScope.get(lower(scopeId)) ?? [];
    if (!read) return { rows: ['Role assignments: not read'], panel: [] };
    const priv = here.filter(isPrivileged);
    const rows = [`${plural(here.length, 'role assignment')} here${priv.length ? `, ${priv.length} privileged` : ''}`];
    if (inherited) rows.push(`${inherited} inherited from above`);
    rows.push(...extra);
    const panel = here.slice().sort((a, b) => byText(lower(a.role), lower(b.role)) || byText(lower(who(a)), lower(who(b)))).slice(0, 300).map((p) => [p.role + (isPrivileged(p) ? ' (privileged)' : ''), who(p)]);
    if (here.length > 300) panel.push(['More', `${here.length - 300} more role assignments are in the security and governance report`]);
    return { rows, panel };
  };
  const rootScope = (graph.permissions ?? []).filter((p) => p.scope?.kind === 'root');
  let rootInherited = 0;
  if (rootScope.length) {
    const d = { rows: [`${plural(rootScope.length, 'role assignment')} here`], panel: rootScope.map((p) => [p.role + (isPrivileged(p) ? ' (privileged)' : ''), who(p)]) };
    s.box({ id: 'box:root-scope', label: terms.root, sub: 'scope above every container', kind: 'container', rows: d.rows, panel: d.panel, count: 0 });
    rootInherited = rootScope.length;
  }
  const accountBox = new Map();
  for (const c of [...containers.values()].filter((x) => x.kind !== 'group').sort((a, b) => depth(a) - depth(b) || byText(lower(a.name), lower(b.name)) || byText(a.id, b.id))) {
    const inherited = c.parent && inheritedBy.has(c.parent) ? inheritedBy.get(c.parent) : rootInherited;
    const here = (perScope.get(lower(c.id)) ?? []).length;
    inheritedBy.set(c.id, inherited + here);
    const d = describe(c.id, inherited);
    const b = s.box({ id: `box:${c.id}`, label: c.name, sub: c.kind === 'account' ? terms.Account : terms.Container, kind: c.kind === 'account' ? 'account' : 'container', parent: c.parent && boxOf.has(c.parent) ? boxOf.get(c.parent) : -1, rows: d.rows, panel: d.panel, count: 0 });
    boxOf.set(c.id, b);
    if (c.kind === 'account') accountBox.set(lower(String(c.nativeId ?? c.id).split('/').pop()), { box: b, id: c.id });
  }
  for (const g of sortedGroups(graph)) {
    let acc = accountBox.get(lower(g.account));
    if (!acc && g.account) {
      const b = s.box({ id: `box:account:${lower(g.account)}`, label: g.account, sub: terms.Account, kind: 'account', rows: read ? ['Role assignments here: not known'] : ['Role assignments: not read'], count: 0 });
      acc = { box: b, id: null }; accountBox.set(lower(g.account), acc);
    }
    const inherited = acc?.id ? inheritedBy.get(acc.id) ?? 0 : 0;
    const count = resources.get(g.id) ?? 0;
    const d = describe(g.id, inherited, inGroup.get(g.id) ? [`${inGroup.get(g.id)} more on resources inside`] : []);
    s.box({ id: `box:${g.id}`, label: g.name, sub: terms.Group, kind: 'group', parent: acc?.box ?? -1, rows: d.rows, panel: d.panel, count });
    for (let b = acc?.box ?? -1, guard = 0; b >= 0 && guard < 64; b = s.B[b].p, guard++) s.B[b].rc += count;
  }
  return s.finish();
}

/** One account: its groups and their resources, with what they link to elsewhere. */
export function accountScene(ctx, accountKey, { id, title, layers = false } = {}) {
  const { graph, terms } = ctx;
  const key = lower(accountKey);
  const name = ctx.accountNames.get(key) ?? accountKey;
  const s = new Scene(ctx, { id: id ?? `account-${key}`, kind: 'account', title: title ?? `${terms.Account}: ${name}`, subtitle: `Every ${terms.group} of this ${terms.account} with its resources, and what they link to elsewhere.` });
  const h = new Hierarchy(s);
  const own = new Set(graph.nodes.filter((n) => lower(n.scope?.account) === key && ctx.groupOf.has(n.id)).map((n) => n.id));
  for (const g of sortedGroups(graph)) if (lower(g.account) === key) h.group(g);
  for (const n of sortedNodes(graph)) if (own.has(n.id)) s.node(n, h.of(n));
  contextNodes(s, own, `Linked outside this ${terms.account}`);
  s.graphLinks((e) => own.has(e.from) || own.has(e.to), own);
  s.removed((n) => lower(n.scope?.account) === key);
  return s.finish({ unlinked: true, layers });
}

/** One group, as an alternative to its architecture diagram. */
export function groupScene(ctx, group, { id } = {}) {
  const { graph, terms } = ctx;
  const s = new Scene(ctx, { id: id ?? `group-${lower(group.id)}`, kind: 'group', title: `${terms.Group}: ${group.name}`, subtitle: `The resources of this ${terms.group}, and what they link to in other ${terms.groups}.`, detail: 'standard' });
  const h = new Hierarchy(s);
  const own = new Set(group.members.filter((m) => ctx.byId.has(m)));
  for (const [id, root] of ctx.rootOf) if (own.has(root)) own.add(id);
  const box = h.group(group);
  for (const id of [...own].sort()) s.node(ctx.byId.get(id), box);
  contextNodes(s, own, `Linked in other ${terms.groups}`);
  s.graphLinks((e) => own.has(e.from) || own.has(e.to), own);
  s.removed((n) => lower(n.scope?.group) === lower(group.name) && lower(n.scope?.account) === lower(group.account));
  return s.finish({ unlinked: true });
}

// The links of a graph by the resource at either end, with each link's place in graph.edges.
const LINKS_BY_NODE = new WeakMap();
function linksByNode(graph) {
  let index = LINKS_BY_NODE.get(graph);
  if (!index) {
    index = new Map();
    const put = (id, item) => { const list = index.get(id); if (list) list.push(item); else index.set(id, [item]); };
    graph.edges.forEach((e, order) => { const item = { e, order }; put(e.from, item); if (e.to !== e.from) put(e.to, item); });
    LINKS_BY_NODE.set(graph, index);
  }
  return index;
}

/**
 * The links with an end in `ids`, in the order of graph.edges. A page per group asks
 * this once per group; testing every link each time is groups x links, which is what
 * made the group pages of a large inventory slow.
 */
function linksAround(graph, ids) {
  const index = linksByNode(graph);
  const found = new Map();
  for (const id of ids) for (const item of index.get(id) ?? []) found.set(item.order, item.e);
  return [...found].sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

// Neighbours of a set of nodes, in one box, with a sub-box per group they belong to.
function contextNodes(s, own, label) {
  const { ctx } = s;
  const ids = new Set();
  for (const e of linksAround(ctx.graph, own)) {
    if (own.has(e.from) && !own.has(e.to)) ids.add(e.to);
    if (own.has(e.to) && !own.has(e.from)) ids.add(e.from);
  }
  if (!ids.size) return;
  const outer = s.box({ id: 'box:context', label, sub: 'shown for context', kind: 'context' });
  for (const id of [...ids].sort()) {
    const n = ctx.byId.get(id);
    const g = ctx.groupOf.get(id);
    const box = g
      ? s.box({ id: `box:context:${g.id}`, label: g.name, sub: g.account ? (ctx.accountNames.get(lower(g.account)) ?? g.account) : ctx.terms.Group, kind: 'group', parent: outer })
      : s.box({ id: 'box:context:outside', label: 'Not in this inventory', sub: 'named by a link, not read', kind: 'outside', parent: outer });
    s.node(n, box, { cx: 1 });
  }
}

/** One resource and what is within `depth` links of it, in either direction. */
export function resourceScene(ctx, nodeId, { depth = 2 } = {}) {
  const { graph, terms } = ctx;
  const focus = ctx.byId.get(nodeId);
  if (!focus) return null;
  const near = new Map(); const far = new Map();
  for (const e of graph.edges) {
    if (!near.has(e.from)) near.set(e.from, []);
    if (!far.has(e.to)) far.set(e.to, []);
    near.get(e.from).push(e.to); far.get(e.to).push(e.from);
  }
  const hops = new Map([[nodeId, 0]]);
  let frontier = [nodeId];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next = [];
    for (const id of frontier) for (const other of [...(near.get(id) ?? []), ...(far.get(id) ?? [])]) if (!hops.has(other)) { hops.set(other, d); next.push(other); }
    frontier = next.sort();
  }
  const s = new Scene(ctx, { id: 'resource', title: `${focus.typeLabel}: ${focus.name}`, subtitle: `This resource and everything within ${plural(depth, 'link')} of it, in its ${terms.group} and others.`, detail: 'full' });
  const h = new Hierarchy(s);
  h.keep = nodeId;
  for (const n of sortedNodes(graph)) if (hops.has(n.id)) s.node(n, h.of(n), n.id === nodeId ? { fx: 1 } : hops.get(n.id) > 1 ? { cx: 1 } : {});
  s.graphLinks();
  return s.finish({ focus: nodeId });
}

/**
 * Networks, their subnets and what is placed in each, with peerings, gateways and
 * public addresses. `model` is networkModel(graph) from the network topology page.
 */
export function networkScene(ctx, model) {
  const { graph, terms } = ctx;
  if (!model?.networks?.length) return null;
  const s = new Scene(ctx, { id: 'network', title: 'Network architecture', subtitle: 'Networks, their subnets and what is placed in each, with peerings, gateways and public addresses. A link is configured connectivity, not verified reachability.' });
  const accounts = new Set(model.networks.map((n) => lower(n.node.scope?.account)));
  const h = new Hierarchy(s);
  for (const net of model.networks) {
    const parent = accounts.size > 1 ? h.account(net.node.scope?.account) : -1;
    const space = Array.isArray(net.addressSpace) ? net.addressSpace.join(', ') : net.addressSpace;
    const nb = s.box({ id: `box:${net.node.id}`, label: net.node.name, sub: space || net.node.typeLabel, kind: 'network', parent, node: net.node });
    for (const sn of net.subnets ?? []) {
      const guards = (sn.securityGroups ?? []).map((g) => g.name);
      const sb = s.box({ id: `box:${sn.node.id}`, label: sn.node.name, sub: [sn.prefix, guards.length ? `guarded by ${guards.join(', ')}` : null].filter(Boolean).join(' · ') || sn.node.typeLabel, kind: 'subnet', parent: nb, node: sn.node });
      for (const p of sn.placed ?? []) {
        if (p.owner) s.node(p.owner, sb);
        s.node(p.node, sb);
      }
    }
  }
  const publicBox = () => s.box({ id: 'box:public-addresses', label: 'Public addresses', sub: 'reachable from the internet when something is attached', kind: 'edge' });
  for (const p of model.publicIps ?? []) s.node(p.node, publicBox());
  const rest = sortedNodes(graph).filter((n) => n.category === 'network' && !s.nodeAt.has(n.id));
  if (rest.length) {
    const box = s.box({ id: 'box:network-services', label: 'Gateways, security and connectivity', sub: 'network resources that are not placed in a subnet', kind: 'edge' });
    for (const n of rest) s.node(n, n.status === 'resolved' ? box : h.outside());
  }
  // What the placed resources and the networks are linked to, one step out, so a
  // firewall policy, a private endpoint's target or a peer in another inventory is shown.
  const inScene = new Set(s.nodeAt.keys());
  const extra = new Set();
  for (const e of graph.edges) {
    if (inScene.has(e.from) && !inScene.has(e.to)) extra.add(e.to);
    if (inScene.has(e.to) && !inScene.has(e.from)) extra.add(e.from);
  }
  if (extra.size) {
    const box = s.box({ id: 'box:network-linked', label: 'Linked resources', sub: 'what the network resources are linked to', kind: 'context', collapsed: extra.size > 24 });
    for (const id of [...extra].sort()) { const n = ctx.byId.get(id); s.node(n, n.status === 'resolved' ? box : h.outside(), { cx: 1 }); }
  }
  s.graphLinks((e) => inScene.has(e.from) || inScene.has(e.to));
  void terms;
  return s.finish();
}

/** Who holds which role where: principals on the left, scopes on the right, one link per role assignment. */
export function identityScene(ctx) {
  const { graph, terms } = ctx;
  const perms = graph.permissions ?? [];
  if (!perms.length) return null;
  const s = new Scene(ctx, {
    id: 'identity', title: 'Identity and permissions',
    subtitle: 'Who holds which role on what. Each link is one role assignment, from the principal to the scope it was made on; the role is on the link.',
    notes: ['A role assignment also applies to everything below its scope. This diagram draws the scope it was made on, not each resource it reaches.'],
    detail: 'standard', noun: ['entry', 'entries'],
  });
  const lanes = { p: s.box({ id: 'box:principals', label: 'Principals', sub: 'who holds a role', kind: 'lane' }), s: s.box({ id: 'box:scopes', label: 'Scopes', sub: 'where the role applies', kind: 'lane' }) };
  const TYPE_BOX = { user: ['Users', 0], group: ['Directory groups', 1], serviceprincipal: ['Applications and service principals', 2] };
  const SCOPE_BOX = { root: [terms.root, 0], 'management-group': [terms.Containers, 1], account: [terms.Accounts, 2], group: [terms.Groups, 3], resource: ['Resources', 4] };
  const principalBox = (type, node) => {
    if (node) return s.box({ id: 'box:principals:resource', label: 'Resources with their own identity', sub: 'a resource acting as itself', kind: 'principals', parent: lanes.p });
    const [label] = TYPE_BOX[lower(type)] ?? ['Other principals', 9];
    return s.box({ id: `box:principals:${lower(type) || 'other'}`, label, kind: 'principals', parent: lanes.p });
  };
  const scopeBox = (kind) => {
    const [label] = SCOPE_BOX[kind] ?? ['Other scopes', 9];
    return s.box({ id: `box:scopes:${kind || 'other'}`, label, kind: 'scopes', parent: lanes.s });
  };
  // Boxes in a fixed order, whatever order the assignments come in.
  const order = [...perms].sort((a, b) => byText(a.id ?? '', b.id ?? ''));
  for (const t of ['user', 'group', 'serviceprincipal']) if (order.some((p) => !p.principal?.node && lower(p.principal?.type) === t)) principalBox(t, null);
  if (order.some((p) => p.principal?.node && ctx.byId.has(p.principal.node))) principalBox('', true);
  for (const k of ['root', 'management-group', 'account', 'group', 'resource']) if (order.some((p) => p.scope?.kind === k)) scopeBox(k);
  const held = new Map(); // pseudo id -> panel rows
  const add = (map, id, row) => { if (!map.has(id)) map.set(id, []); map.get(id).push(row); };
  const ends = [];
  for (const p of order) {
    const pNode = p.principal?.node ? ctx.byId.get(p.principal.node) : null;
    const pid = pNode ? pNode.id : `principal:${p.principal?.id ?? 'unknown'}`;
    if (pNode) s.node(pNode, principalBox('', true));
    else s.pseudo({ id: pid, name: p.principal?.name || p.principal?.id || 'Unknown principal', typeLabel: { user: 'User', group: 'Directory group', serviceprincipal: 'Service principal' }[lower(p.principal?.type)] ?? (p.principal?.type || 'Principal'), h: p.principal?.name ? p.principal.id : '' }, principalBox(p.principal?.type, null));
    const sNode = p.scope?.node ? ctx.byId.get(p.scope.node) : null;
    const sid = sNode ? sNode.id : `scope:${lower(p.scope?.id ?? p.scope?.nativeId ?? 'unknown')}`;
    if (sNode && !s.nodeAt.has(sNode.id)) s.node(sNode, scopeBox('resource'));
    else if (!sNode) s.pseudo({ id: sid, name: p.scope?.name || String(p.scope?.nativeId ?? p.scope?.id ?? 'Unknown scope').split('/').pop(), typeLabel: SCOPE_BOX[p.scope?.kind]?.[0] === terms.Groups ? terms.Group : p.scope?.kind === 'account' ? terms.Account : p.scope?.kind === 'management-group' ? terms.Container : p.scope?.kind === 'root' ? terms.root : 'Scope', category: 'management', h: p.scope?.nativeId ?? '' }, scopeBox(p.scope?.kind));
    const privileged = ctx.privilegedRoles.includes(lower(p.role));
    ends.push([pid, sid, p, privileged]);
    add(held, pid, [`${p.role}${privileged ? ' (privileged)' : ''}`, `on ${p.scope?.name ?? p.scope?.nativeId ?? p.scope?.id ?? 'unknown scope'}`]);
    add(held, sid, [`${p.role}${privileged ? ' (privileged)' : ''}`, `held by ${p.principal?.name ?? pNode?.name ?? p.principal?.id ?? 'unknown principal'}`]);
  }
  for (const [id, rows] of held) { const n = s.N[s.nodeAt.get(id)]; n.x = rows.slice(0, 200); }
  for (const [pid, sid, p, privileged] of ends) s.link(pid, sid, { kind: 'role', label: p.role, field: p.evidence?.[0]?.field ?? '', privileged });
  return s.finish({ fold: false, rootArrange: 'row' });
}

/** What is exposed or guards exposure: marked resources, public addresses, security groups, firewalls, private endpoints. */
export function securityScene(ctx) {
  const { graph } = ctx;
  const pick = new Set();
  for (const id of ctx.markers.keys()) pick.add(id);
  for (const n of graph.nodes) if (n.category === 'security' && n.status === 'resolved') pick.add(n.id);
  for (const e of graph.edges) if (SECURITY_LINK_KINDS.includes(e.kind)) { pick.add(e.from); pick.add(e.to); }
  if (!pick.size) return null;
  const s = new Scene(ctx, {
    id: 'security', title: 'Security architecture',
    subtitle: 'Resources with a reported security finding or a potential exposure, with the public addresses, security groups, firewalls and private endpoints around them.',
    overlays: { security: true },
    notes: ['A resource is drawn here when it has a security marker, is a security resource, or is at one end of a link that says how something is reached or guarded. Other resources are left out.'],
  });
  const h = new Hierarchy(s);
  for (const n of sortedNodes(graph)) if (pick.has(n.id)) s.node(n, h.of(n));
  s.graphLinks();
  return s.finish();
}

/** Every resource by what it depends on: left needs right, links told apart by how they were read. */
export function dependencyScene(ctx) {
  const s = new Scene(ctx, {
    id: 'dependency', title: 'Infrastructure dependencies',
    subtitle: 'What depends on what. A solid link was read from a reference field; a dashed link was inferred, and says why.',
    notes: ['Inside a box, a resource that depends on others is drawn to the left of what it depends on.'],
  });
  const h = new Hierarchy(s);
  for (const g of sortedGroups(ctx.graph)) if (g.members.some((m) => ctx.byId.has(m))) h.group(g);
  for (const n of sortedNodes(ctx.graph)) s.node(n, h.of(n));
  s.graphLinks();
  s.removed();
  return s.finish({ layers: true, unlinked: true });
}

/** Only the links that leave a group or an account, and the resources at their ends. */
export function crossBoundaryScene(ctx) {
  const { graph, terms } = ctx;
  const crossing = graph.edges.filter((e) => {
    const a = ctx.byId.get(e.from)?.scope; const b = ctx.byId.get(e.to)?.scope;
    if (!a?.account || !b?.account) return false;
    return lower(a.account) !== lower(b.account) || lower(a.group) !== lower(b.group);
  });
  if (!crossing.length) return null;
  const ids = new Set(crossing.flatMap((e) => [e.from, e.to]));
  const s = new Scene(ctx, {
    id: 'cross-boundary', title: `Links across ${terms.accounts} and ${terms.groups}`,
    subtitle: `Only the links whose two ends are in different ${terms.groups} or ${terms.accounts}, and the resources at their ends.`,
    overlays: { cross: true },
    notes: [`An end that is not in this inventory keeps the ${terms.group} and ${terms.account} read from its ID.`],
  });
  const h = new Hierarchy(s);
  // An end outside the inventory is drawn in the group its ID names, marked as not read.
  const boxOf = (n) => {
    if (n.status === 'resolved' || !n.scope?.group) return h.of(n);
    const acc = h.account(n.scope.account);
    return s.box({ id: `box:named:${lower(n.scope.account)}/${lower(n.scope.group)}`, label: n.scope.group, sub: `${terms.Group}, not in this inventory`, kind: 'outside', parent: acc });
  };
  for (const n of sortedNodes(graph)) if (ids.has(n.id)) s.node(n, boxOf(n));
  const keep = new Set(crossing.map((e) => e.id));
  s.graphLinks((e) => keep.has(e.id));
  return s.finish({ fold: false });
}

/** Resources by region, then by category. */
export function regionScene(ctx) {
  const s = new Scene(ctx, { id: 'by-region', title: 'Resources by region', subtitle: 'Every resource under the region it is deployed in, then by category.', detail: 'overview' });
  const regionOf = (n) => (n.status !== 'resolved' ? null : n.scope?.region || '');
  const placed = ctx.graph.nodes.filter((n) => !isChildRecord(n));
  const regions = [...new Set(placed.map(regionOf).filter((r) => r !== null))].sort((a, b) => (a === '') - (b === '') || byText(a, b));
  const outside = () => s.box({ id: 'box:outside', label: 'Not in this inventory', sub: 'named by a link, not read', kind: 'outside' });
  for (const r of regions) {
    const rb = s.box({ id: `box:region:${r || 'none'}`, label: r || 'No region', sub: r ? 'Region' : 'global, or the region was not read', kind: 'region' });
    for (const c of CATEGORY_ORDER) if (placed.some((n) => regionOf(n) === r && n.category === c)) s.box({ id: `box:region:${r || 'none'}/${c}`, label: c[0].toUpperCase() + c.slice(1), kind: 'category', parent: rb });
  }
  for (const n of sortedNodes(ctx.graph)) {
    const r = regionOf(n);
    s.node(n, r === null ? outside() : s.boxAt.get(`box:region:${r || 'none'}/${n.category}`));
  }
  s.graphLinks();
  return s.finish();
}

/** Resources by category, then by type. */
export function categoryScene(ctx) {
  const s = new Scene(ctx, { id: 'by-category', title: 'Resources by category', subtitle: 'Every resource under its category, then by type.', detail: 'overview' });
  const nodes = ctx.graph.nodes.filter((n) => n.status === 'resolved' && !isChildRecord(n));
  for (const c of CATEGORY_ORDER) {
    const mine = nodes.filter((n) => n.category === c);
    if (!mine.length) continue;
    const cb = s.box({ id: `box:category:${c}`, label: c[0].toUpperCase() + c.slice(1), sub: 'Category', kind: 'category' });
    for (const t of [...new Map(mine.map((n) => [n.type, n.typeLabel]))].sort((a, b) => byText(lower(a[1]), lower(b[1])) || byText(a[0], b[0]))) s.box({ id: `box:category:${c}/${t[0]}`, label: t[1], kind: 'type', parent: cb });
  }
  for (const n of sortedNodes(ctx.graph)) {
    if (n.status !== 'resolved') { s.node(n, s.box({ id: 'box:outside', label: 'Not in this inventory', sub: 'named by a link, not read', kind: 'outside' })); continue; }
    s.node(n, s.boxAt.get(`box:category:${n.category}/${n.type}`));
  }
  s.graphLinks();
  return s.finish();
}

/**
 * Applications. `assign` maps a node id to the application it belongs to (or null).
 * Returns the overview scene (one box per application, and a box for resources
 * that belong to none, which are never left out) and `apps`: [{ key, name, ids }].
 */
export function applicationsScene(ctx, assign, { by, noneLabel }) {
  const apps = new Map();
  const none = [];
  for (const n of sortedNodes(ctx.graph)) {
    if (n.status !== 'resolved') continue;
    const name = assign.get(n.id);
    if (name === null || name === undefined || name === '') { none.push(n); continue; }
    const key = lower(name);
    if (!apps.has(key)) apps.set(key, { key, name: String(name), ids: [] });
    apps.get(key).ids.push(n.id);
  }
  const list = [...apps.values()].sort((a, b) => b.ids.length - a.ids.length || byText(a.key, b.key));
  const s = new Scene(ctx, { id: 'applications', title: 'Applications', subtitle: `Resources grouped into applications by ${by}. An application can span ${ctx.terms.groups} and ${ctx.terms.accounts}.`, detail: 'overview', notes: [`Resources that belong to no application are in the box "${noneLabel}". Nothing is left out.`] });
  for (const app of list) {
    const box = s.box({ id: `box:app:${app.key}`, label: app.name, sub: 'Application', kind: 'app' });
    for (const id of app.ids) s.node(ctx.byId.get(id), box);
  }
  if (none.length) {
    const box = s.box({ id: 'box:app-none', label: noneLabel, sub: 'not part of an application', kind: 'outside', collapsed: true });
    for (const n of none) s.node(n, box);
  }
  s.graphLinks();
  return { scene: s.finish(), apps: list, unassigned: none.length };
}

/** One application: its resources by group, and the resources they depend on or serve outside it. */
export function applicationScene(ctx, app, { id, by }) {
  const { terms } = ctx;
  const own = new Set(app.ids);
  const s = new Scene(ctx, { id, kind: 'application', title: `Application: ${app.name}`, subtitle: `The resources of this application (${by}), across ${terms.groups} and ${terms.accounts}, with what they are linked to outside it.`, detail: 'standard' });
  const outer = s.box({ id: 'box:app', label: app.name, sub: 'Application', kind: 'app' });
  for (const nid of [...own].sort()) {
    const n = ctx.byId.get(nid); const g = ctx.groupOf.get(nid);
    const box = g ? s.box({ id: `box:app:${g.id}`, label: g.name, sub: g.account ? (ctx.accountNames.get(lower(g.account)) ?? g.account) : terms.Group, kind: 'group', parent: outer }) : outer;
    s.node(n, box);
  }
  contextNodes(s, own, 'Linked outside this application');
  s.graphLinks((e) => own.has(e.from) || own.has(e.to), own);
  return s.finish({ unlinked: true });
}
