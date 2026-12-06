// The atlas kernel: the layout, the dependency walk and the layout-file check of
// the atlas view. One self-contained function with no imports and no outer names,
// so the very same source runs in Node (the first layout of every page, the tests,
// `render --layout`) and in the page (its text is embedded with toString(), and the
// layout is recomputed there when a box is opened, a filter typed or a card moved).
//
// The layout is deterministic: the same scene and state always give the same
// positions. Nothing here measures text or reads a clock.
//
// Scene (see atlas-scene.mjs):
//   D.B  boxes  { id, l, s?, k, p, c?, a?, rows?, rc?, ov? }   p: parent box index or -1
//   D.N  nodes  { id, b, c, fo?, rb?, rk?, ch? }               b: box index; fo: index of the node it folds into
//   D.E  links  { f, t, k, i?, x? }                            f, t: node indexes
// State:
//   { detail, collapsed: {boxId: bool}, more: {boxId: n}, pos: {id: [x, y]}, match: array|null,
//     auto: bool, ov: { change: bool }, edgeOk: array|null, maxNodes, perBox, maxLinks }

export function atlasKernel() {
  'use strict';
  var CW = 188, CH = 50, GAP = 12, PAD = 14, HEAD = 36, TW = 240, TH = 96, ROW_H = 15, LAYER_ROWS = 8;
  var FORMAT = 'spartanatlas.layout/v1';
  var LEVELS = ['overview', 'standard', 'full'];
  var LIMITS = { positions: 200000, idLength: 2048, coordinate: 1000000, text: 33554432, minZoom: 0.02, maxZoom: 16 };
  var own = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var clampInt = function (v, lo, hi, dflt) { return typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : dflt; };

  /** Children of every box, and the boxes in an order where a parent comes before its children. */
  function index(D) {
    if (D.$ix) return D.$ix;
    var B = D.B, N = D.N, kids = [], mem = [], rep = [], roots = [], order = [], b, i;
    for (b = 0; b < B.length; b++) { kids.push([]); mem.push([]); rep.push(-1); }
    for (b = 0; b < B.length; b++) { if (B[b].p >= 0 && B[b].p < B.length && B[b].p !== b) kids[B[b].p].push(b); else roots.push(b); }
    for (i = 0; i < N.length; i++) { if (N[i].rb) rep[N[i].b] = i; else mem[N[i].b].push(i); }
    var stack = roots.slice().reverse(), seen = new Uint8Array(B.length);
    while (stack.length) {
      b = stack.pop();
      if (seen[b]) continue;
      seen[b] = 1; order.push(b);
      for (i = kids[b].length - 1; i >= 0; i--) stack.push(kids[b][i]);
    }
    var ix = { kids: kids, mem: mem, rep: rep, roots: roots, order: order };
    Object.defineProperty(D, '$ix', { value: ix, enumerable: false, configurable: true });
    return ix;
  }

  function layout(D, S) {
    S = S || {};
    var B = D.B, N = D.N, E = D.E, ix = index(D), nB = B.length, nN = N.length;
    var detail = LEVELS.indexOf(S.detail) < 0 ? 'standard' : S.detail;
    var full = detail === 'full', match = S.match || null, chg = !!(S.ov && S.ov.change);
    var maxNodes = clampInt(S.maxNodes, 10, 5000, 400), perBox = clampInt(S.perBox, 4, 2000, 48), maxLinks = clampInt(S.maxLinks, 10, 20000, 1500);
    var pos = S.pos || {}, colState = S.collapsed || {}, moreState = S.more || {};
    var i, b, k, n;

    // Node state: 0 not shown, 1 a card, 2 folded into its parent, 3 filtered out, 4 shown as its box.
    var st = new Int8Array(nN), fc = new Int32Array(nN), fm = new Uint8Array(nN);
    for (i = 0; i < nN; i++) {
      n = N[i];
      if (n.ch === 'r' && !chg) continue;
      if (n.rb) { st[i] = 4; continue; }
      if (!full && n.fo >= 0 && n.fo < nN && n.fo !== i) { st[i] = 2; fc[n.fo]++; if (!match || match[i]) fm[n.fo] = 1; continue; }
      st[i] = 1;
    }
    if (match) for (i = 0; i < nN; i++) if (st[i] === 1 && !match[i] && !fm[i]) st[i] = 3;

    // Totals per box, children first.
    var all = new Int32Array(nB), tot = new Int32Array(nB), cats = [];
    for (b = 0; b < nB; b++) cats.push({});
    for (i = 0; i < nN; i++) {
      if (st[i] === 0) continue;
      b = N[i].b; all[b]++;
      if (!match || match[i]) { tot[b]++; cats[b][N[i].c] = (cats[b][N[i].c] || 0) + 1; }
    }
    for (k = ix.order.length - 1; k >= 0; k--) {
      b = ix.order[k];
      var par = B[b].p;
      if (par >= 0) { all[par] += all[b]; tot[par] += tot[b]; for (var c in cats[b]) cats[par][c] = (cats[par][c] || 0) + cats[b][c]; }
    }

    // Which boxes are drawn, which are closed, and how many cards each open box may show.
    var hid = new Uint8Array(nB), col = new Uint8Array(nB), topCol = new Int32Array(nB), take = new Int32Array(nB), cands = [];
    var remaining = maxNodes, budgetHit = false, drawn = 0;
    for (b = 0; b < nB; b++) cands.push(null);
    for (k = 0; k < ix.order.length; k++) {
      b = ix.order[k];
      var p = B[b].p, box = B[b];
      topCol[b] = -1;
      if ((p >= 0 && hid[p]) || (box.ov === 'change' && !chg) || (match && tot[b] === 0)) { hid[b] = 1; continue; }
      if (p >= 0 && topCol[p] >= 0) { topCol[b] = topCol[p]; col[b] = 1; continue; }
      var list = [];
      for (i = 0; i < ix.mem[b].length; i++) if (st[ix.mem[b][i]] === 1) list.push(ix.mem[b][i]);
      cands[b] = list;
      var visibleKids = 0;
      for (i = 0; i < ix.kids[b].length; i++) { var kb = ix.kids[b][i]; if (!(B[kb].ov === 'change' && !chg) && !(match && tot[kb] === 0)) visibleKids++; }
      var closed;
      if (!list.length && !visibleKids) closed = true;
      else if (own(colState, box.id)) closed = !!colState[box.id];
      else if (S.auto && match && tot[b] > 0) closed = false;
      else if (box.c) closed = true;
      else closed = detail === 'overview' && ix.mem[b].length > 0;
      if (closed) { col[b] = 1; topCol[b] = b; continue; }
      var want = Math.min(list.length, perBox + clampInt(moreState[box.id], 0, 100000, 0));
      take[b] = Math.min(want, remaining);
      if (take[b] < want) budgetHit = true;
      remaining -= take[b]; drawn += take[b];
    }

    // Sizes, children first; positions inside each box are relative to its content corner.
    var bw = new Float64Array(nB), bh = new Float64Array(nB), bx = new Float64Array(nB), by = new Float64Array(nB);
    var nx = new Float64Array(nN), ny = new Float64Array(nN), at = new Int32Array(nN), moreAt = [], manual = {};
    for (i = 0; i < nN; i++) at[i] = -1;
    var cleanPos = function (id) {
      if (!own(pos, id)) return null;
      var v = pos[id];
      if (!v || typeof v[0] !== 'number' || typeof v[1] !== 'number' || !isFinite(v[0]) || !isFinite(v[1])) return null;
      return [Math.max(0, Math.min(LIMITS.coordinate, v[0])), Math.max(0, Math.min(LIMITS.coordinate, v[1]))];
    };
    var BG = GAP * 2 + 8;
    var pack = function (items, arrange) {
      var fixed = [], auto = [], j, it, m, area = 0, maxW = 0, cards = true;
      for (j = 0; j < items.length; j++) {
        it = items[j]; m = it.id ? cleanPos(it.id) : null;
        if (m) { it.x = m[0]; it.y = m[1]; fixed.push(it); manual[it.id] = 1; } else auto.push(it);
        area += (it.w + BG) * (it.h + BG); if (it.w > maxW) maxW = it.w; if (it.k === 'b') cards = false;
      }
      // Boxes stand further apart than cards, so the links between them can be seen.
      var G = cards ? GAP : BG;
      var hit = function (ax, ay, aw, ah) {
        for (var q = 0; q < fixed.length; q++) { var f = fixed[q]; if (ax < f.x + f.w + G && f.x < ax + aw + G && ay < f.y + f.h + G && f.y < ay + ah + G) return f; }
        return null;
      };
      var layered = arrange === 'layers';
      var rest = [], flow = [];
      for (j = 0; j < auto.length; j++) { if (layered && auto[j].k !== 'b') rest.push(auto[j]); else flow.push(auto[j]); }
      // Shelves of a given width: boxes first, cards on their own rows, skipping what was placed by hand.
      var x = 0, y = 0, rowH = 0;
      var shelve = function (W) {
        var prev = '', right = 0;
        x = 0; y = 0; rowH = 0;
        for (var q = 0; q < flow.length; q++) {
          var f = flow[q];
          if (prev === 'b' && f.k !== 'b' && x > 0) { y += rowH + G; x = 0; rowH = 0; }
          if (x > 0 && x + f.w > W) { y += rowH + G; x = 0; rowH = 0; }
          var guard = 0, h;
          while ((h = hit(x, y, f.w, f.h)) && guard++ < 400) {
            x = h.x + h.w + G;
            if (x + f.w > W) { y += (rowH || Math.min(f.h, CH)) + G; x = 0; rowH = 0; }
          }
          f.x = x; f.y = y; x += f.w + G; if (f.h > rowH) rowH = f.h; prev = f.k;
          if (f.x + f.w > right) right = f.x + f.w;
        }
        return [right, y + rowH];
      };
      // Try a few widths and keep the one whose shape is closest to a screen's.
      var W, target = cards ? 2.3 : 1.5;
      if (arrange === 'row') W = Infinity;
      else if (arrange === 'col') W = maxW;
      else {
        var best = Infinity, tried = {}, cand = [Math.max(maxW, Math.ceil(Math.sqrt(area * target)))];
        for (j = 1; j <= 10 && j <= flow.length; j++) cand.push(j * (maxW + G) - G);
        W = cand[0];
        for (j = 0; j < cand.length && flow.length > 1; j++) {
          if (tried[cand[j]]) continue;
          tried[cand[j]] = 1;
          var got = shelve(cand[j]), score = Math.abs(Math.log(Math.max(got[0], 1) / Math.max(got[1], 1) / target));
          if (score < best - 1e-9) { best = score; W = cand[j]; }
        }
      }
      shelve(W);
      if (rest.length) {
        // One column per rank: what depends on others on the left, what is depended on to the right.
        var top = x > 0 || rowH ? y + rowH + GAP : y, ranks = {}, keys = [], colX = 0;
        for (j = 0; j < rest.length; j++) { var rk = rest[j].rk || 0; if (!ranks[rk]) { ranks[rk] = []; keys.push(rk); } ranks[rk].push(rest[j]); }
        keys.sort(function (a, z) { return a - z; });
        for (j = 0; j < keys.length; j++) {
          var colItems = ranks[keys[j]], subCols = Math.ceil(colItems.length / LAYER_ROWS);
          for (var q = 0; q < colItems.length; q++) { colItems[q].x = colX + Math.floor(q / LAYER_ROWS) * (CW + GAP); colItems[q].y = top + (q % LAYER_ROWS) * (CH + GAP); }
          colX += subCols * (CW + GAP) + GAP * 3;
        }
      }
      var w = 0, hh = 0;
      for (j = 0; j < items.length; j++) { it = items[j]; if (it.x + it.w > w) w = it.x + it.w; if (it.y + it.h > hh) hh = it.y + it.h; }
      return [w, hh];
    };
    var placed = [];
    for (b = 0; b < nB; b++) placed.push(null);
    var tileH = function (bi) { var r = B[bi].rows; return TH + (r ? Math.min(r.length, 4) * ROW_H : 0); };
    for (k = ix.order.length - 1; k >= 0; k--) {
      b = ix.order[k];
      if (hid[b] || topCol[b] >= 0 && topCol[b] !== b) continue;
      if (col[b]) { bw[b] = TW; bh[b] = tileH(b); continue; }
      var items = [];
      for (i = 0; i < ix.kids[b].length; i++) { var kid = ix.kids[b][i]; if (!hid[kid]) items.push({ k: 'b', i: kid, id: B[kid].id, w: bw[kid], h: bh[kid], x: 0, y: 0 }); }
      for (i = 0; i < take[b]; i++) { var ni = cands[b][i]; items.push({ k: 'n', i: ni, id: N[ni].id, w: CW, h: CH, x: 0, y: 0, rk: N[ni].rk || 0 }); }
      if (cands[b].length > take[b]) items.push({ k: 'm', i: b, id: '', w: CW, h: CH, x: 0, y: 0, rk: 1e9 });
      var size = pack(items, B[b].a);
      placed[b] = items;
      var label = String(B[b].l || '').length + (B[b].s ? String(B[b].s).length + 3 : 0);
      bw[b] = Math.max(size[0], Math.min(420, 150 + label * 6.6)) + PAD * 2;
      bh[b] = HEAD + PAD + size[1] + PAD;
    }
    var rootItems = [];
    for (i = 0; i < ix.roots.length; i++) { b = ix.roots[i]; if (!hid[b]) rootItems.push({ k: 'b', i: b, id: B[b].id, w: bw[b], h: bh[b], x: 0, y: 0 }); }
    var total = pack(rootItems, D.a);
    for (i = 0; i < rootItems.length; i++) { bx[rootItems[i].i] = rootItems[i].x; by[rootItems[i].i] = rootItems[i].y; }

    var boxes = [], nodes = [], mores = [];
    for (k = 0; k < ix.order.length; k++) {
      b = ix.order[k];
      if (hid[b] || topCol[b] >= 0 && topCol[b] !== b) continue;
      var catList = [];
      for (var cc in cats[b]) catList.push([cc, cats[b][cc]]);
      catList.sort(function (a, z) { return z[1] - a[1] || (a[0] < z[0] ? -1 : 1); });
      boxes.push({ i: b, x: bx[b], y: by[b], w: bw[b], h: bh[b], col: col[b] === 1, tile: col[b] === 1 && !ix.mem[b].length && !ix.kids[b].length && ix.rep[b] < 0, tot: tot[b], all: all[b], cats: catList, man: manual[B[b].id] === 1 });
      if (col[b]) continue;
      var ox = bx[b] + PAD, oy = by[b] + HEAD + PAD, its = placed[b];
      for (i = 0; i < its.length; i++) {
        var item = its[i];
        if (item.k === 'b') { bx[item.i] = ox + item.x; by[item.i] = oy + item.y; }
        else if (item.k === 'n') { nx[item.i] = ox + item.x; ny[item.i] = oy + item.y; at[item.i] = nodes.length; nodes.push({ i: item.i, x: nx[item.i], y: ny[item.i], w: CW, h: CH, fc: fc[item.i], man: manual[N[item.i].id] === 1 }); }
        else { moreAt[b] = mores.length; mores.push({ b: b, x: ox + item.x, y: oy + item.y, w: CW, h: CH, n: cands[b].length - take[b] }); }
      }
    }

    // What stands for a node on the canvas: its card, the card it is folded into, its
    // own box, the closed box around it, or the "more" tile of an open box.
    var elem = function (ni) {
      var hops = 0;
      while (ni >= 0 && ni < nN && st[ni] === 2 && hops++ < 8) ni = N[ni].fo;
      if (!(ni >= 0 && ni < nN)) return null;
      var s = st[ni];
      if (s === 0 || s === 3 || s === 2) return null;
      var bi = N[ni].b;
      if (hid[bi]) return null;
      if (topCol[bi] >= 0) return 'b' + topCol[bi];
      if (s === 4) return 'b' + bi;
      if (at[ni] >= 0) return 'n' + ni;
      return 'm' + bi;
    };

    var links = [], byKey = {}, linksHidden = 0, edgeOk = S.edgeOk || null;
    for (i = 0; i < E.length; i++) {
      if (edgeOk && !edgeOk[i]) continue;
      var e = E[i], a = elem(e.f), z = a === null ? null : elem(e.t);
      if (a === null || z === null || a === z) continue;
      var key = a + '>' + z, L = byKey[key];
      if (!L) {
        if (links.length >= maxLinks) { linksHidden++; continue; }
        L = byKey[key] = { a: a, b: z, n: 0, inf: 0, x: 0, pv: 0, es: [] };
        links.push(L);
      }
      L.n++; if (e.i) L.inf++; if ((e.x || 0) > L.x) L.x = e.x; if (e.pv) L.pv = 1;
      if (L.es.length < 12) L.es.push(i);
    }

    var origin = function (parent) { return parent >= 0 && !hid[parent] ? [bx[parent] + PAD, by[parent] + HEAD + PAD] : [0, 0]; };
    return { w: total[0], h: total[1], boxes: boxes, nodes: nodes, mores: mores, links: links, linksHidden: linksHidden, drawn: drawn, budgetHit: budgetHit, maxNodes: maxNodes, detail: detail, elem: elem, origin: origin, state: st };
  }

  /** Which end of a link needs the other, as lists per node. Cached on the scene. */
  function adjacency(D) {
    if (D.$adj) return D.$adj;
    var N = D.N, E = D.E, needs = [], feeds = [], out = [], inn = [], i;
    for (i = 0; i < N.length; i++) { needs.push([]); feeds.push([]); out.push([]); inn.push([]); }
    var dir = D.dir || {};
    for (i = 0; i < E.length; i++) {
      var e = E[i];
      out[e.f].push(i); inn[e.t].push(i);
      var d = dir[e.k] || dir['default'] || 'from-depends-on-to';
      if (d === 'from-depends-on-to' || d === 'both') { needs[e.f].push({ to: e.t, e: i }); feeds[e.t].push({ to: e.f, e: i }); }
      if (d === 'to-depends-on-from' || d === 'both') { needs[e.t].push({ to: e.f, e: i }); feeds[e.f].push({ to: e.t, e: i }); }
    }
    var adj = { needs: needs, feeds: feeds, out: out, inn: inn };
    Object.defineProperty(D, '$adj', { value: adj, enumerable: false, configurable: true });
    return adj;
  }

  /**
   * Breadth-first walk from one node. mode 'needs': what it depends on; 'feeds': what
   * depends on it (possible impact). A link of a kind in D.stop reaches its far end and
   * stops there. Returns [{ i, hops, inferred, via, e }] nearest first.
   */
  function walk(D, start, mode, limit) {
    var adj = adjacency(D)[mode === 'feeds' ? 'feeds' : 'needs'], N = D.N, E = D.E, stopKinds = {}, i;
    for (i = 0; i < (D.stop || []).length; i++) stopKinds[D.stop[i]] = true;
    if (!(start >= 0 && start < N.length)) return [];
    if (!(limit > 0)) limit = Infinity;
    var seen = {}, ended = {}, queue = [{ i: start, hops: 0, inferred: false }], res = [], head = 0;
    seen[start] = true;
    while (head < queue.length) {
      var cur = queue[head++];
      if (cur.hops >= limit || cur.end) continue;
      var steps = adj[cur.i];
      for (i = 0; i < steps.length; i++) {
        var step = steps[i], edge = E[step.e], stops = stopKinds[edge.k] === true;
        var inferred = cur.inferred || !!edge.i || !N[step.to].s;
        if (seen[step.to]) {
          if (ended[step.to] && !stops) { ended[step.to] = false; queue.push({ i: step.to, hops: cur.hops + 1, inferred: inferred }); }
          continue;
        }
        seen[step.to] = true;
        var item = { i: step.to, hops: cur.hops + 1, inferred: inferred, via: cur.i, e: step.e, end: stops };
        if (stops) ended[step.to] = true;
        res.push(item); queue.push(item);
      }
    }
    return res;
  }

  /**
   * Check a layout file. It is untrusted input: every value is checked for its type
   * and range, and only IDs of this diagram are kept.
   * @param value  the parsed JSON
   * @param ctx    { diagram, has(id) -> 'box' | 'node' | null }
   * @returns { ok: false, error } or { ok: true, layout: { detail?, collapsed, pos, view?, known? }, dropped: string[], count }
   */
  function checkLayout(value, ctx) {
    var bad = function (m) { return { ok: false, error: m }; };
    var plain = function (v) { return v !== null && typeof v === 'object' && !Array.isArray(v); };
    var text = function (v, max) { return typeof v === 'string' && v.length <= max; };
    if (!plain(value)) return bad('A layout file must hold one JSON object.');
    var allowed = { format: 1, diagram: 1, scope: 1, savedAt: 1, generator: 1, title: 1, detail: 1, collapsed: 1, positions: 1, view: 1, known: 1 };
    for (var key in value) if (own(value, key) && !own(allowed, key)) return bad('Unknown entry "' + String(key).slice(0, 40) + '" in the layout file.');
    if (value.format !== FORMAT) return bad('Not a SpartanAtlas layout file: "format" must be "' + FORMAT + '".');
    if (!text(value.diagram, 200) || !value.diagram) return bad('The layout file does not name its diagram.');
    if (ctx && ctx.diagram && value.diagram !== ctx.diagram) return bad('This layout was saved for the diagram "' + value.diagram.slice(0, 80) + '", not for "' + ctx.diagram + '".');
    var k, optional = { scope: 200, savedAt: 60, generator: 200, title: 400 };
    for (k in optional) if (own(value, k) && !text(value[k], optional[k])) return bad('"' + k + '" must be a short text.');
    var out = { collapsed: Object.create(null), pos: Object.create(null) }, dropped = [], count = 0;
    var has = ctx && ctx.has ? ctx.has : function () { return null; };
    if (own(value, 'detail')) { if (LEVELS.indexOf(value.detail) < 0) return bad('"detail" must be overview, standard or full.'); out.detail = value.detail; }
    if (own(value, 'positions')) {
      if (!plain(value.positions)) return bad('"positions" must be an object keyed by ID.');
      var ids = Object.keys(value.positions);
      if (ids.length > LIMITS.positions) return bad('The layout file holds more than ' + LIMITS.positions + ' positions.');
      for (k = 0; k < ids.length; k++) {
        var id = ids[k], v = value.positions[id];
        if (id.length > LIMITS.idLength) return bad('A position has an ID longer than ' + LIMITS.idLength + ' characters.');
        if (!plain(v) || typeof v.x !== 'number' || typeof v.y !== 'number' || !isFinite(v.x) || !isFinite(v.y)) return bad('Every position needs a numeric x and y.');
        for (var pk in v) if (own(v, pk) && pk !== 'x' && pk !== 'y') return bad('A position may hold only x and y.');
        if (Math.abs(v.x) > LIMITS.coordinate || Math.abs(v.y) > LIMITS.coordinate) return bad('A position is outside the canvas (more than ' + LIMITS.coordinate + ').');
        if (!has(id)) { dropped.push(id); continue; }
        out.pos[id] = [Math.max(0, v.x), Math.max(0, v.y)]; count++;
      }
    }
    if (own(value, 'collapsed')) {
      if (!plain(value.collapsed)) return bad('"collapsed" must be an object keyed by ID.');
      var cids = Object.keys(value.collapsed);
      if (cids.length > LIMITS.positions) return bad('The layout file holds more than ' + LIMITS.positions + ' collapsed entries.');
      for (k = 0; k < cids.length; k++) {
        if (cids[k].length > LIMITS.idLength) return bad('A collapsed entry has an ID longer than ' + LIMITS.idLength + ' characters.');
        if (typeof value.collapsed[cids[k]] !== 'boolean') return bad('Every collapsed entry must be true or false.');
        if (has(cids[k]) !== 'box') { if (dropped.indexOf(cids[k]) < 0) dropped.push(cids[k]); continue; }
        out.collapsed[cids[k]] = value.collapsed[cids[k]];
      }
    }
    if (own(value, 'view')) {
      var w = value.view;
      if (!plain(w) || typeof w.x !== 'number' || typeof w.y !== 'number' || typeof w.k !== 'number' || !isFinite(w.x) || !isFinite(w.y) || !isFinite(w.k)) return bad('"view" needs numeric x, y and k.');
      for (var wk in w) if (own(w, wk) && wk !== 'x' && wk !== 'y' && wk !== 'k') return bad('"view" may hold only x, y and k.');
      if (w.k < LIMITS.minZoom || w.k > LIMITS.maxZoom || Math.abs(w.x) > LIMITS.coordinate * 20 || Math.abs(w.y) > LIMITS.coordinate * 20) return bad('"view" is out of range.');
      out.view = { x: w.x, y: w.y, k: w.k };
    }
    if (own(value, 'known')) {
      if (!Array.isArray(value.known) || value.known.length > LIMITS.positions) return bad('"known" must be a list of at most ' + LIMITS.positions + ' IDs.');
      for (k = 0; k < value.known.length; k++) if (!text(value.known[k], LIMITS.idLength)) return bad('"known" must hold only IDs.');
      out.known = value.known;
    }
    return { ok: true, layout: out, dropped: dropped, count: count };
  }

  return { layout: layout, walk: walk, adjacency: adjacency, checkLayout: checkLayout, index: index, FORMAT: FORMAT, LEVELS: LEVELS, LIMITS: LIMITS, CW: CW, CH: CH, GAP: GAP, PAD: PAD, HEAD: HEAD, TW: TW, TH: TH, ROW_H: ROW_H };
}

/** The kernel, ready to use in Node. */
export const KERNEL = atlasKernel();
export const LAYOUT_FORMAT = KERNEL.FORMAT;
export const DETAIL_LEVELS = KERNEL.LEVELS;
