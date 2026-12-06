// The script of the atlas view. It is written as one ordinary function so Node can
// parse it, and its text is embedded in the page with toString(): it must not use
// anything from this module's scope. It receives the kernel (atlas-kernel.mjs) and
// the scene.
//
// Every value from the inventory reaches the page through textContent or
// setAttribute, never as markup, so a resource name or a tag cannot run as HTML.
// Links are followed only when they are plain relative file names.

export function atlasClient(K, D) {
  'use strict';
  var doc = document, SVG = 'http://www.w3.org/2000/svg';
  var $ = function (id) { return doc.getElementById(id); };
  var el = function (tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text !== undefined && text !== null) x.textContent = String(text); return x; };
  var sv = function (tag, attrs, text) { var x = doc.createElementNS(SVG, tag); for (var k in attrs) x.setAttribute(k, String(attrs[k])); if (text !== undefined && text !== null) x.textContent = String(text); return x; };
  var own = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var N = D.N, B = D.B, E = D.E;
  var LETTER = { high: 'H', medium: 'M', low: 'L', info: 'I' }, SEV = ['info', 'low', 'medium', 'high'];
  var POTENTIAL = 'potential exposure: read from configuration, not a confirmed risk';
  var CAT_PATH = {
    compute: 'M5 5h14v14H5z M9 9v6h6V9z',
    network: 'M12 3.5a2.6 2.6 0 1 1 0 5.2a2.6 2.6 0 0 1 0-5.2z M5.5 15.3a2.6 2.6 0 1 1 0 5.2a2.6 2.6 0 0 1 0-5.2z M18.5 15.3a2.6 2.6 0 1 1 0 5.2a2.6 2.6 0 0 1 0-5.2z M11.2 8.2h1.6l5 7.4h-1.9L12 10l-3.9 5.6H6.2z',
    storage: 'M5 7c0-1.7 3.1-3 7-3s7 1.3 7 3v10c0 1.7-3.1 3-7 3s-7-1.3-7-3z',
    security: 'M12 3l8 3v6c0 4.5-3.4 8-8 9c-4.6-1-8-4.5-8-9V6z',
    identity: 'M12 4a4 4 0 1 1 0 8a4 4 0 0 1 0-8z M4 20c0-4 3.6-6 8-6s8 2 8 6z',
    data: 'M4 5h16v4H4z M4 10h16v4H4z M4 15h16v4H4z',
    integration: 'M3 9.5h12V6l6 6-6 6v-3.5H3z',
    management: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z',
    other: 'M12 4a8 8 0 1 1 0 16a8 8 0 0 1 0-16z'
  };
  var safeHref = function (h) { return typeof h === 'string' && /^[A-Za-z0-9._~%\/-]+(#[A-Za-z0-9._~%:\/-]*)?$/.test(h) && h.charAt(0) !== '/' && h.indexOf('//') < 0 ? h : null; };
  var clip = function (s, px, cw) { s = String(s === undefined || s === null ? '' : s); var max = Math.max(3, Math.floor(px / cw)); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };
  var money = function (rows) { return rows.map(function (r) { return r[0] + ' ' + r[1].toFixed(2); }).join(' + '); };
  var NOUN = D.noun && D.noun.length === 2 ? D.noun : ['resource', 'resources'];
  var relText = function (k) { return (D.rel && D.rel[k]) || k; };

  var svg = $('cv'), vp = $('vp'), gBoxes = $('g-boxes'), gLinks = $('g-links'), gNodes = $('g-nodes'), gTop = $('g-top'), stage = $('stage'), statusEl = $('status');
  var boxIds = Object.create(null), nodeIds = Object.create(null), i;
  for (i = 0; i < B.length; i++) boxIds[B[i].id] = i;
  for (i = 0; i < N.length; i++) if (!N[i].rb) nodeIds[N[i].id] = i;
  var hasId = function (id) { return own(boxIds, id) ? 'box' : own(nodeIds, id) ? 'node' : null; };

  // ---- State ------------------------------------------------------------------------
  var S = { detail: D.opts.detail, collapsed: Object.create(null), more: Object.create(null), pos: Object.create(null), match: null, auto: false, edgeOk: null, maxNodes: D.opts.maxNodes, perBox: D.opts.perBox,
    ov: { security: !!D.opts.ov.security, change: !!D.opts.ov.change, cost: !!D.opts.ov.cost, cross: !!D.opts.ov.cross } };
  var view = { x: 0, y: 0, k: 1 }, userView = false, sel = null, trace = null, L = null, rects = {}, dom = {}, linkDom = {}, matchCount = -1;
  var KEY = 'spartanatlas.layout:' + D.id + ':' + D.scope;
  var say = function (text) { statusEl.textContent = text; };

  function adopt(layout) {
    var k;
    S.pos = Object.create(null); S.collapsed = Object.create(null);
    for (k in layout.pos) if (own(layout.pos, k)) S.pos[k] = [layout.pos[k][0], layout.pos[k][1]];
    for (k in layout.collapsed) if (own(layout.collapsed, k)) S.collapsed[k] = !!layout.collapsed[k];
    if (layout.detail) S.detail = layout.detail;
    if (layout.view) { view = { x: layout.view.x, y: layout.view.y, k: layout.view.k }; userView = true; }
  }
  function snapshot(forFile) {
    var positions = {}, collapsed = {}, k;
    for (k in S.pos) if (own(S.pos, k)) positions[k] = { x: Math.round(S.pos[k][0] * 100) / 100, y: Math.round(S.pos[k][1] * 100) / 100 };
    for (k in S.collapsed) if (own(S.collapsed, k)) collapsed[k] = !!S.collapsed[k];
    var out = { format: K.FORMAT, diagram: D.id, scope: D.scope, title: String(D.title).slice(0, 400), detail: S.detail, collapsed: collapsed, positions: positions, view: { x: Math.round(view.x * 100) / 100, y: Math.round(view.y * 100) / 100, k: Math.round(view.k * 10000) / 10000 } };
    if (forFile) {
      out.savedAt = new Date().toISOString();
      out.known = [];
      for (var q = 0; q < N.length; q++) if (!N[q].rb && N[q].ch !== 'r') out.known.push(N[q].id);
    }
    return out;
  }
  function store() {
    try { window.localStorage.setItem(KEY, JSON.stringify({ base: D.layoutHash || '', layout: snapshot(false) })); } catch (err) { /* storage is optional */ }
  }
  function restore() {
    if (D.layout) adopt(D.layout);
    try {
      var raw = window.localStorage.getItem(KEY);
      if (!raw || raw.length > 4000000) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object' || saved.base !== (D.layoutHash || '')) return;
      var res = K.checkLayout(saved.layout, { diagram: D.id, has: hasId });
      if (res.ok) { adopt(res.layout); restored = true; }
    } catch (err) { /* a broken saved layout is ignored */ }
  }
  var restored = false;

  // ---- Drawing ----------------------------------------------------------------------
  function applyView() { vp.setAttribute('transform', 'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')'); }
  function fit() {
    if (!L) return;
    var r = svg.getBoundingClientRect(), w = Math.max(200, r.width), h = Math.max(200, r.height);
    var k = Math.min(w / (L.w + 48), (h - 52) / (L.h + 24), 1.4);
    if (!isFinite(k) || k <= 0) k = 1;
    view.k = Math.max(K.LIMITS.minZoom, k); view.x = (w - L.w * view.k) / 2; view.y = Math.max(12, (h - 40 - L.h * view.k) / 2);
    applyView();
  }
  function zoomAt(factor, cx, cy) {
    var r = svg.getBoundingClientRect();
    if (cx === undefined) { cx = r.width / 2; cy = r.height / 2; }
    var k = Math.max(K.LIMITS.minZoom, Math.min(6, view.k * factor));
    view.x = cx - (cx - view.x) * (k / view.k); view.y = cy - (cy - view.y) * (k / view.k); view.k = k;
    userView = true; applyView(); storeSoon();
  }
  var storeTimer = null;
  function storeSoon() { if (storeTimer) clearTimeout(storeTimer); storeTimer = setTimeout(store, 400); }

  function countText(b) {
    var raw = B[b.i];
    if (raw.rc !== undefined) return plural(raw.rc, 'resource');
    if (S.match) return b.tot + ' of ' + plural(b.all, NOUN[0], NOUN[1]) + ' match';
    return plural(b.all, NOUN[0], NOUN[1]);
  }
  function overlayText(raw) {
    var parts = [];
    if (S.ov.security && raw.mk) { if (raw.mk[0]) parts.push('▲ ' + raw.mk[0] + ' reported'); if (raw.mk[1]) parts.push('△ ' + raw.mk[1] + ' potential'); }
    if (S.ov.change && raw.cg) { if (raw.cg[0]) parts.push('+' + raw.cg[0] + ' added'); if (raw.cg[1]) parts.push('~' + raw.cg[1] + ' modified'); if (raw.cg[2]) parts.push('−' + raw.cg[2] + ' removed'); }
    if (S.ov.cost && raw.co) parts.push(money(raw.co));
    return parts.join(' · ');
  }

  function drawBox(b) {
    var raw = B[b.i], ref = 'b' + b.i;
    var g = sv('g', { 'class': 'box k-' + raw.k + (b.col ? ' closed' : ' open') + (b.tile ? ' tile' : '') + (b.man ? ' man' : ''), 'data-ref': ref, transform: 'translate(' + b.x + ',' + b.y + ')', tabindex: 0, role: 'button' });
    var extra = overlayText(raw);
    g.setAttribute('aria-label', raw.l + (raw.s ? ', ' + raw.s : '') + ', ' + countText(b) + (extra ? ', ' + extra : '') + (b.tile ? '' : b.col ? ', closed' : ', open'));
    if (!b.tile) g.setAttribute('aria-expanded', b.col ? 'false' : 'true');
    g.appendChild(sv('rect', { 'class': 'bbg', width: b.w, height: b.h, rx: 10 }));
    if (b.col) {
      g.appendChild(sv('rect', { 'class': 'bstripe', width: 5, height: b.h - 16, x: 0, y: 8, rx: 2 }));
      g.appendChild(sv('text', { 'class': 'blabel', x: 16, y: 24 }, clip((b.tile ? '' : '▸ ') + raw.l, b.w - 28, 7.2)));
      var y = 41;
      if (raw.s) { g.appendChild(sv('text', { 'class': 'bsub', x: 16, y: y }, clip(raw.s, b.w - 28, 5.9))); y += 17; }
      g.appendChild(sv('text', { 'class': 'bcount', x: 16, y: y }, countText(b)));
      y += 8;
      var x = 16;
      for (var c = 0; c < b.cats.length && c < 6; c++) {
        var chip = sv('g', { 'class': 'chip c-' + b.cats[c][0], transform: 'translate(' + x + ',' + y + ')' });
        chip.appendChild(sv('rect', { width: 9, height: 9, rx: 2 }));
        chip.appendChild(sv('text', { x: 12, y: 8.5 }, b.cats[c][1]));
        chip.appendChild(sv('title', {}, b.cats[c][1] + ' ' + b.cats[c][0]));
        g.appendChild(chip);
        x += 20 + String(b.cats[c][1]).length * 6.2;
      }
      y += b.cats.length ? 24 : 6;
      if (extra) { g.appendChild(sv('text', { 'class': 'bov', x: 16, y: y }, clip(extra, b.w - 28, 5.6))); y += K.ROW_H; }
      for (var r = 0; raw.rows && r < raw.rows.length && r < 4; r++) g.appendChild(sv('text', { 'class': 'brow', x: 16, y: K.TH - 6 + r * K.ROW_H }, clip(raw.rows[r], b.w - 28, 5.7)));
    } else {
      var head = sv('g', { 'class': 'bhead' });
      head.appendChild(sv('rect', { 'class': 'bheadbg', width: b.w, height: K.HEAD, rx: 10 }));
      var label = '▾ ' + raw.l, right = countText(b) + (extra ? ' · ' + extra : '');
      var room = b.w - 24, rightW = Math.min(room * 0.55, right.length * 5.9);
      head.appendChild(sv('text', { 'class': 'blabel', x: 12, y: 23 }, clip(label + (raw.s ? '  ·  ' + raw.s : ''), room - rightW - 10, 7.2)));
      head.appendChild(sv('text', { 'class': 'bcount', x: b.w - 12, y: 23, 'text-anchor': 'end' }, clip(right, rightW + 4, 5.9)));
      g.appendChild(head);
    }
    g.appendChild(sv('title', {}, raw.l + (raw.s ? ' (' + raw.s + ')' : '') + ': ' + countText(b) + (b.tile ? '' : b.col ? '. Select to open.' : '. Select the heading to close.')));
    (b.col ? gNodes : gBoxes).appendChild(g);
    dom[ref] = g; rects[ref] = b;
  }

  function pill(x, y, cls, text, title) {
    var g = sv('g', { 'class': 'pill ' + cls, transform: 'translate(' + x + ',' + y + ')' });
    g.appendChild(sv('rect', { width: 28, height: 15, rx: 7.5 }));
    g.appendChild(sv('text', { x: 14, y: 11.2, 'text-anchor': 'middle' }, text));
    if (title) g.appendChild(sv('title', {}, title));
    return g;
  }

  function drawNode(d) {
    var n = N[d.i], ref = 'n' + d.i;
    var cls = 'card c-' + n.c + (n.s ? '' : ' unres') + (n.cx ? ' ctx' : '') + (n.ps ? ' pseudo' : '') + (d.man ? ' man' : '') + (S.ov.change && n.ch ? ' ch-' + n.ch : '');
    var g = sv('g', { 'class': cls, 'data-ref': ref, transform: 'translate(' + d.x + ',' + d.y + ')', tabindex: 0, role: 'button' });
    var aria = n.n + ', ' + n.t + (n.g ? ', in ' + n.g : '') + (n.s ? '' : ', not in this inventory');
    g.appendChild(sv('rect', { 'class': 'cbg', width: d.w, height: d.h, rx: 7 }));
    g.appendChild(sv('rect', { 'class': 'cstripe', width: 4, height: d.h - 12, x: 0, y: 6, rx: 2 }));
    var icon = D.icons && n.ty && own(D.icons, n.ty) ? D.icons[n.ty] : null;
    if (icon && /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+\/=]+$/.test(icon)) g.appendChild(sv('image', { href: icon, x: 11, y: 12, width: 24, height: 24 }));
    else g.appendChild(sv('path', { 'class': 'glyph', d: CAT_PATH[n.c] || CAT_PATH.other, transform: 'translate(11,12)', 'fill-rule': 'evenodd' }));
    var pills = 0, right = d.w - 6;
    if (S.ov.security && n.mk) {
      if (n.mk.p) { pills++; g.appendChild(pill(right - 28 * pills, 4, 'potential s-' + n.mk.p, '△' + LETTER[n.mk.p], plural(n.mk.pn, 'setting') + ': ' + POTENTIAL + ', highest severity ' + n.mk.p)); aria += ', ' + POTENTIAL; }
      if (n.mk.r) { pills++; g.appendChild(pill(right - 28 * pills - (pills > 1 ? 3 : 0), 4, 'reported s-' + n.mk.r, '▲' + LETTER[n.mk.r], plural(n.mk.rn, 'security finding') + ' reported, highest severity ' + n.mk.r)); aria += ', reported security finding, severity ' + n.mk.r; }
    }
    var nameRoom = d.w - 44 - 8 - pills * 31;
    g.appendChild(sv('text', { 'class': 'cname', x: 42, y: 21 }, clip(n.n, nameRoom, 6.7)));
    var line = n.s ? n.t : n.t + ', not in inventory', costLine = false;
    if (S.ov.cost && n.co && n.co.length) { line = money(n.co); costLine = true; aria += ', cost ' + line; }
    var subRoom = d.w - 44 - 8 - (d.fc ? 30 : 0);
    g.appendChild(sv('text', { 'class': 'csub' + (costLine ? ' cost' : ''), x: 42, y: 37 }, clip(line, subRoom, 5.6)));
    if (costLine && D.cur && D.cur[n.co[0][0]] > 0) {
      var frac = Math.max(0.02, Math.min(1, n.co[0][1] / D.cur[n.co[0][0]]));
      var bar = sv('rect', { 'class': 'costbar', x: 42, y: d.h - 6, width: (d.w - 50) * frac, height: 3, rx: 1.5 });
      bar.appendChild(sv('title', {}, 'Share of the largest ' + n.co[0][0] + ' cost of one resource on this diagram'));
      g.appendChild(bar);
    }
    if (d.fc) {
      var fold = sv('g', { 'class': 'fold', transform: 'translate(' + (d.w - 34) + ',' + (d.h - 19) + ')' });
      fold.appendChild(sv('rect', { width: 28, height: 14, rx: 4 }));
      fold.appendChild(sv('text', { x: 14, y: 10.6, 'text-anchor': 'middle' }, '+' + d.fc));
      fold.appendChild(sv('title', {}, plural(d.fc, 'part') + ' of this resource folded in. Choose Full detail to draw them.'));
      g.appendChild(fold); aria += ', ' + plural(d.fc, 'part') + ' folded in';
    }
    if (S.ov.change && n.ch) {
      var mark = { a: ['+', 'added'], m: ['~', 'modified'], r: ['−', 'removed'] }[n.ch];
      var cg = sv('g', { 'class': 'chg', transform: 'translate(-7,-7)' });
      cg.appendChild(sv('circle', { cx: 9, cy: 9, r: 9 }));
      cg.appendChild(sv('text', { x: 9, y: 13.2, 'text-anchor': 'middle' }, mark[0]));
      cg.appendChild(sv('title', {}, mark[1] + ' since the earlier inventory'));
      g.appendChild(cg); aria += ', ' + mark[1] + ' since the earlier inventory';
    }
    if (n.nw) { var nw = sv('g', { 'class': 'newmark', transform: 'translate(' + (d.w - 40) + ',' + (d.h - 4) + ')' }); nw.appendChild(sv('rect', { width: 36, height: 12, rx: 6, y: -4 })); nw.appendChild(sv('text', { x: 18, y: 5.4, 'text-anchor': 'middle' }, 'new')); nw.appendChild(sv('title', {}, 'New since the layout was saved')); g.appendChild(nw); aria += ', new since the layout was saved'; }
    g.setAttribute('aria-label', aria);
    g.appendChild(sv('title', {}, n.n + ' — ' + n.t + (n.g ? ' — ' + n.g : '')));
    gNodes.appendChild(g);
    dom[ref] = g; rects[ref] = d;
  }

  function drawMore(m) {
    var ref = 'm' + m.b, g = sv('g', { 'class': 'more', 'data-ref': ref, transform: 'translate(' + m.x + ',' + m.y + ')', tabindex: 0, role: 'button', 'aria-label': m.n + ' more in ' + B[m.b].l + '. Select to show more, or filter.' });
    g.appendChild(sv('rect', { width: m.w, height: m.h, rx: 7 }));
    g.appendChild(sv('text', { 'class': 'cname', x: m.w / 2, y: 21, 'text-anchor': 'middle' }, m.n + ' more'));
    g.appendChild(sv('text', { 'class': 'csub', x: m.w / 2, y: 37, 'text-anchor': 'middle' }, 'expand or filter'));
    gNodes.appendChild(g);
    dom[ref] = g; rects[ref] = m;
  }

  function edgePoint(r, tx, ty) {
    var cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = tx - cx, dy = ty - cy;
    if (!dx && !dy) return [cx, cy];
    var sx = dx ? (r.w / 2) / Math.abs(dx) : Infinity, sy = dy ? (r.h / 2) / Math.abs(dy) : Infinity, s = Math.min(sx, sy);
    return [cx + dx * s, cy + dy * s];
  }
  function drawLink(link, idx) {
    var a = rects[link.a], b = rects[link.b];
    if (!a || !b) return;
    var ac = [a.x + a.w / 2, a.y + a.h / 2], bc = [b.x + b.w / 2, b.y + b.h / 2];
    var p1 = edgePoint(a, bc[0], bc[1]), p2 = edgePoint(b, ac[0], ac[1]);
    var dx = p2[0] - p1[0], dy = p2[1] - p1[1], len = Math.sqrt(dx * dx + dy * dy) || 1, bend = Math.min(46, len * 0.14);
    var mx = (p1[0] + p2[0]) / 2 - dy / len * bend, my = (p1[1] + p2[1]) / 2 + dx / len * bend;
    var one = link.es.length === 1 && link.n === 1 ? E[link.es[0]] : null;
    var cls = 'link' + (link.inf === link.n ? ' inferred' : '') + (link.x ? ' cross x' + link.x : '') + (link.pv ? ' priv' : '') + (one && (!N[one.f].s || !N[one.t].s) ? ' unres' : '');
    var g = sv('g', { 'class': cls, 'data-ref': 'l' + idx });
    g.appendChild(sv('path', { 'class': 'hit', d: 'M' + p1[0] + ' ' + p1[1] + ' Q' + mx + ' ' + my + ' ' + p2[0] + ' ' + p2[1] }));
    g.appendChild(sv('path', { 'class': 'wire', d: 'M' + p1[0] + ' ' + p1[1] + ' Q' + mx + ' ' + my + ' ' + p2[0] + ' ' + p2[1], 'marker-end': 'url(#arrow)' }));
    var qx = (p1[0] + 2 * mx + p2[0]) / 4, qy = (p1[1] + 2 * my + p2[1]) / 4;
    if (link.n > 1) {
      g.appendChild(sv('circle', { 'class': 'lcount', cx: qx, cy: qy, r: link.n > 99 ? 12 : 9 }));
      g.appendChild(sv('text', { 'class': 'lcounttext', x: qx, y: qy + 3.6, 'text-anchor': 'middle' }, link.n > 999 ? '999+' : link.n));
    } else if (S.ov.cross && link.x) {
      g.appendChild(sv('path', { 'class': 'diamond' + (link.x === 2 ? ' full' : ''), d: 'M' + qx + ' ' + (qy - 6) + ' l6 6 l-6 6 l-6 -6z' }));
    }
    if (one && one.l) g.appendChild(sv('text', { 'class': 'llabel', x: qx, y: qy - 8, 'text-anchor': 'middle' }, clip(one.l, 220, 6)));
    var title = link.n > 1 ? link.n + ' links' + (link.inf ? ', ' + link.inf + ' inferred' : '') : (N[one.f].n + ' ' + (one.l || relText(one.k)) + ' ' + N[one.t].n + (one.i ? ' (inferred)' : ''));
    if (link.x) title += link.x === 2 ? '. Crosses ' + D.terms.Accounts.toLowerCase() : '. Crosses ' + D.terms.Groups.toLowerCase();
    g.appendChild(sv('title', {}, title));
    gLinks.appendChild(g);
    linkDom[link.a + '>' + link.b] = g;
  }

  function draw(keepView) {
    L = K.layout(D, S);
    rects = {}; dom = {}; linkDom = {};
    gBoxes.textContent = ''; gLinks.textContent = ''; gNodes.textContent = ''; gTop.textContent = '';
    var q;
    for (q = 0; q < L.boxes.length; q++) drawBox(L.boxes[q]);
    for (q = 0; q < L.nodes.length; q++) drawNode(L.nodes[q]);
    for (q = 0; q < L.mores.length; q++) drawMore(L.mores[q]);
    for (q = 0; q < L.links.length; q++) drawLink(L.links[q], q);
    svg.setAttribute('class', 'canvas' + (S.ov.security ? ' ov-security' : '') + (S.ov.change ? ' ov-change' : '') + (S.ov.cost ? ' ov-cost' : '') + (S.ov.cross ? ' ov-cross' : ''));
    if (!keepView && !userView) fit(); else applyView();
    highlight();
    var parts = [plural(L.nodes.length, NOUN[0], NOUN[1]) + ' drawn', plural(L.boxes.length, 'box', 'boxes'), plural(L.links.length, 'link line')];
    if (S.match) parts.unshift(matchCount + ' match the filter');
    var hiddenMore = 0; for (q = 0; q < L.mores.length; q++) hiddenMore += L.mores[q].n;
    if (hiddenMore) parts.push(hiddenMore + ' more behind "more" tiles');
    if (L.budgetHit) parts.push('size guard reached (' + L.maxNodes + ' at once): close a box or filter to see others');
    if (L.linksHidden) parts.push(L.linksHidden + ' link lines not drawn; select a resource to list its links');
    say(parts.join(' · '));
    syncButtons();
  }

  // ---- Highlight: selection, neighbours, dependency walks ------------------------------
  function highlight() {
    var k, any = false;
    for (k in dom) dom[k].classList.remove('hl', 'sel', 'start');
    for (k in linkDom) linkDom[k].classList.remove('hl');
    gTop.textContent = '';
    var mark = function (ref, cls) { if (ref && dom[ref]) { dom[ref].classList.add(cls); any = true; } };
    var markLink = function (e) { var a = L.elem(E[e].f), b = L.elem(E[e].t); if (a && b && linkDom[a + '>' + b]) linkDom[a + '>' + b].classList.add('hl'); };
    if (sel && sel.t === 'n') {
      mark(L.elem(sel.i), 'sel');
      if (trace) {
        var perRef = {};
        for (k = 0; k < trace.hits.length; k++) {
          var h = trace.hits[k], ref = L.elem(h.i);
          if (!ref) continue;
          mark(ref, 'hl'); markLink(h.e);
          if (!perRef[ref] || perRef[ref].hops > h.hops) perRef[ref] = { hops: h.hops, n: (perRef[ref] ? perRef[ref].n : 0) + 1 }; else perRef[ref].n++;
        }
        for (var ref2 in perRef) {
          var r = rects[ref2];
          if (!r || ref2 === L.elem(sel.i)) continue;
          var badge = sv('g', { 'class': 'hop', transform: 'translate(' + (r.x + r.w - 12) + ',' + (r.y + r.h - 4) + ')' });
          var text = ref2.charAt(0) === 'n' ? String(perRef[ref2].hops) : perRef[ref2].n + ' in';
          badge.appendChild(sv('rect', { x: -text.length * 3.4 - 6, y: -9, width: text.length * 6.8 + 12, height: 16, rx: 8 }));
          badge.appendChild(sv('text', { x: 0, y: 3, 'text-anchor': 'middle' }, text));
          gTop.appendChild(badge);
        }
      } else {
        var adj = K.adjacency(D), list = adj.out[sel.i].concat(adj.inn[sel.i]);
        // A folded part's links belong to the card it is folded into.
        for (k = 0; k < N.length && list.length < 4000; k++) if (N[k].fo === sel.i && S.detail !== 'full') list = list.concat(adj.out[k], adj.inn[k]);
        for (k = 0; k < list.length; k++) { var e = E[list[k]]; mark(L.elem(e.f), 'hl'); mark(L.elem(e.t), 'hl'); markLink(list[k]); }
      }
    } else if (sel && sel.t === 'b') {
      mark('b' + sel.i, 'sel');
    } else if (sel && sel.t === 'l' && L.links[sel.i]) {
      var link = L.links[sel.i];
      mark(link.a, 'hl'); mark(link.b, 'hl');
      if (linkDom[link.a + '>' + link.b]) linkDom[link.a + '>' + link.b].classList.add('hl');
    }
    svg.classList.toggle('has-hl', any && !!sel && (sel.t !== 'b'));
  }

  // ---- Side panel -----------------------------------------------------------------------
  var tabs = { find: $('tab-find'), sel: $('tab-sel'), legend: $('tab-legend') }, panels = { find: $('p-find'), sel: $('p-sel'), legend: $('p-legend') };
  function showTab(name) {
    for (var k in tabs) { tabs[k].setAttribute('aria-selected', k === name ? 'true' : 'false'); tabs[k].tabIndex = k === name ? 0 : -1; panels[k].hidden = k !== name; }
    if (name === 'find') results.refresh();
  }
  function facts(rows) {
    var dl = el('dl', 'facts');
    rows.forEach(function (r) { if (r[1] === undefined || r[1] === null || r[1] === '') return; dl.appendChild(el('dt', null, r[0])); dl.appendChild(el('dd', null, r[1])); });
    return dl;
  }
  function linkTo(href, text) { var h = safeHref(href); if (!h) return null; var a = el('a', null, text); a.setAttribute('href', h); return a; }
  function nodeButton(idx, text) { var b = el('button', 'linklike', text === undefined ? N[idx].n : text); b.type = 'button'; b.addEventListener('click', function () { reveal(idx); }); return b; }

  /** A list that keeps only the rows in view in the page, so thousands of entries stay light. */
  function vlist(host, rowH, render) {
    var inner = el('div', 'vinner'), count = 0;
    host.className = 'vlist'; host.textContent = ''; host.appendChild(inner); host.tabIndex = 0;
    var paint = function () {
      var top = host.scrollTop, h = host.clientHeight || 320, first = Math.max(0, Math.floor(top / rowH) - 4), last = Math.min(count, Math.ceil((top + h) / rowH) + 4);
      inner.textContent = '';
      for (var q = first; q < last; q++) { var row = render(q); row.style.position = 'absolute'; row.style.top = (q * rowH) + 'px'; row.style.height = rowH + 'px'; inner.appendChild(row); }
    };
    host.addEventListener('scroll', paint);
    return { set: function (n) { count = n; inner.style.height = (n * rowH) + 'px'; host.scrollTop = 0; paint(); }, paint: paint };
  }

  function showNode(idx) {
    var n = N[idx], p = panels.sel, k;
    p.textContent = '';
    p.appendChild(el('h2', null, n.n));
    p.appendChild(el('p', 'muted', n.t + (n.ps ? '' : ' · ' + n.c) + (n.s ? '' : ' · not in this inventory: named by a link, not read')));
    if (n.cx) p.appendChild(el('p', 'muted small', 'Shown for context: it is linked to what this diagram is about.'));
    var rows = [];
    if (n.a) rows.push([D.terms.Account, n.a]);
    if (n.g) rows.push([D.terms.Group, n.g]);
    if (n.r) rows.push(['Region', n.r]);
    if (n.h) rows.push([n.ps ? 'ID' : 'Key fact', n.h]);
    (n.kf || []).forEach(function (f) { rows.push(f); });
    if (S.detail !== 'full' && n.fo >= 0) rows.push(['Drawn as', 'part of ' + N[n.fo].n + ' at this detail level']);
    if (n.ch) rows.push(['Change', { a: 'Added', m: 'Modified', r: 'Removed' }[n.ch] + ' since the earlier inventory' + (D.changeNote ? ' (' + D.changeNote + ')' : '')]);
    if (n.nw) rows.push(['Layout', 'New since the layout was saved']);
    if (n.co && n.co.length) rows.push(['Cost', money(n.co) + (D.costNote ? ' (' + D.costNote + ')' : '')]);
    else if (D.has.cost && !n.ps && n.s) rows.push(['Cost', 'No cost was read for this resource. That does not mean it costs nothing.']);
    if (rows.length) p.appendChild(facts(rows));
    if (n.tg) { var tags = el('p', 'tags'); for (k in n.tg) if (own(n.tg, k)) tags.appendChild(el('span', 'tag', k + '=' + n.tg[k])); p.appendChild(tags); }
    var acts = el('p', 'acts'), a1 = linkTo(n.p, 'Resource details'), a2 = linkTo(n.d, 'Architecture diagram');
    if (a1) acts.appendChild(a1); if (a2) acts.appendChild(a2);
    if (acts.childNodes.length) p.appendChild(acts);
    if (n.x && n.x.length) {
      p.appendChild(el('h3', null, 'Role assignments'));
      var xl = el('ul', 'plain'); n.x.forEach(function (r) { var li = el('li'); li.appendChild(el('strong', null, r[0])); li.appendChild(doc.createTextNode(' ' + r[1])); xl.appendChild(li); }); p.appendChild(xl);
    }
    if (n.f && n.f.length) {
      p.appendChild(el('h3', null, 'Findings'));
      var fl = el('ul', 'plain');
      n.f.forEach(function (f) { var li = el('li'); li.appendChild(el('span', 'sev ' + (SEV.indexOf(f.s) >= 0 ? f.s : 'info'), f.s)); li.appendChild(doc.createTextNode(' ' + f.t)); li.appendChild(el('div', 'muted small', f.c === 'reported' ? 'Reported by ' + f.o : 'Potential: read from configuration, not a confirmed risk')); fl.appendChild(li); });
      p.appendChild(fl);
    }
    // Dependency exploration.
    p.appendChild(el('h3', null, 'Explore dependencies'));
    var modes = el('div', 'seg'); modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', 'Dependency direction');
    [['', 'Direct links'], ['needs', 'Depends on'], ['feeds', 'Used by'], ['impact', 'Possible impact']].forEach(function (m) {
      var b = el('button', null, m[1]); b.type = 'button'; b.setAttribute('aria-pressed', (trace ? trace.mode : '') === m[0] ? 'true' : 'false');
      b.addEventListener('click', function () { setTrace(m[0], m[0] === 'impact' ? 0 : (trace && trace.mode !== 'impact' ? trace.depth : 2)); });
      modes.appendChild(b);
    });
    p.appendChild(modes);
    if (trace) {
      var dl = el('label', 'inline', 'Hops '), ds = el('select');
      [[1, '1'], [2, '2'], [3, '3'], [5, '5'], [0, 'All']].forEach(function (o) { var op = el('option', null, o[1]); op.value = String(o[0]); if (o[0] === trace.depth) op.selected = true; ds.appendChild(op); });
      ds.addEventListener('change', function () { setTrace(trace.mode, Number(ds.value)); });
      dl.appendChild(ds); p.appendChild(dl);
      var inferred = trace.hits.filter(function (h) { return h.inferred; }).length;
      var what = trace.mode === 'needs' ? 'that this resource depends on' : trace.mode === 'feeds' ? 'that depend on this resource' : 'that could be affected if this resource changed or failed';
      p.appendChild(el('p', 'muted small', plural(trace.hits.length, 'resource') + ' ' + what + (trace.depth ? ', within ' + plural(trace.depth, 'hop') : '') + '.' + (inferred ? ' ' + inferred + ' reached through an inferred link or a resource that is not in the inventory.' : '') + (trace.mode === 'impact' ? ' Read from configuration: possible impact, not a prediction.' : '')));
      var host = el('div'); p.appendChild(host);
      var list = vlist(host, 44, function (q) {
        var h = trace.hits[q], row = el('div', 'vrow'), e = E[h.e];
        row.appendChild(nodeButton(h.i));
        row.appendChild(el('span', 'hopn' + (h.inferred ? ' inferred' : ''), (h.hops === 1 ? '1 hop' : h.hops + ' hops') + (h.inferred ? ', inferred' : '')));
        row.appendChild(el('div', 'muted small', N[h.i].t + ' · via ' + N[h.via].n + ' (' + (e.l || relText(e.k)) + ')'));
        return row;
      });
      list.set(trace.hits.length);
    } else {
      var adj = K.adjacency(D), links = adj.out[idx].map(function (e) { return [e, 1]; }).concat(adj.inn[idx].map(function (e) { return [e, 0]; }));
      p.appendChild(el('p', 'muted small', links.length ? plural(links.length, 'link') + ' read from the inventory. Each says which field it came from.' : 'No link to or from this resource was read from the inventory.'));
      if (links.length) {
        var host2 = el('div'); p.appendChild(host2);
        var l2 = vlist(host2, 58, function (q) {
          var e = E[links[q][0]], outward = links[q][1], other = outward ? e.t : e.f, row = el('div', 'vrow');
          row.appendChild(el('span', 'muted', outward ? (e.l || relText(e.k)) + ' → ' : '← ' + (e.l || relText(e.k)) + ' '));
          row.appendChild(nodeButton(other));
          var basis = e.i ? 'Inferred: ' + (e.w || 'no reason recorded') : 'Read from ' + (e.e || 'a reference field');
          row.appendChild(el('div', 'muted small', clip(basis + (e.x === 2 ? ' · crosses ' + D.terms.Accounts.toLowerCase() : e.x === 1 ? ' · crosses ' + D.terms.Groups.toLowerCase() : '') + (N[other].s ? '' : ' · not in this inventory'), 2000, 1)));
          return row;
        });
        l2.set(links.length);
        host2.style.height = Math.min(320, links.length * 58 + 4) + 'px';
      }
    }
  }

  function showBox(bi) {
    var raw = B[bi], p = panels.sel, lb = null, q;
    for (q = 0; q < L.boxes.length; q++) if (L.boxes[q].i === bi) lb = L.boxes[q];
    p.textContent = '';
    p.appendChild(el('h2', null, raw.l));
    if (raw.s) p.appendChild(el('p', 'muted', raw.s));
    var rows = [];
    if (lb) rows.push(['Holds', countText(lb)]);
    if (lb && lb.cats.length) rows.push(['By category', lb.cats.map(function (c) { return c[1] + ' ' + c[0]; }).join(', ')]);
    if (raw.mk) rows.push(['Security markers', (raw.mk[0] ? raw.mk[0] + ' with a reported security finding' : '') + (raw.mk[0] && raw.mk[1] ? '; ' : '') + (raw.mk[1] ? raw.mk[1] + ' with a ' + POTENTIAL : '')]);
    if (raw.cg) rows.push(['Changes', raw.cg[0] + ' added, ' + raw.cg[1] + ' modified, ' + raw.cg[2] + ' removed since the earlier inventory']);
    if (raw.co) rows.push(['Cost of what is inside', money(raw.co) + (D.costNote ? ' (' + D.costNote + ')' : '') + '. Resources without a cost reading are not counted.']);
    (raw.rows || []).forEach(function (r) { rows.push(['Access', r]); });
    p.appendChild(facts(rows));
    if (lb && !lb.tile) {
      var b = el('button', null, lb.col ? 'Open this box' : 'Close this box'); b.type = 'button';
      b.addEventListener('click', function () { toggleBox(bi); }); p.appendChild(b);
    }
    if (raw.x && raw.x.length) {
      p.appendChild(el('h3', null, 'Role assignments made here'));
      var host = el('div'); p.appendChild(host);
      var list = vlist(host, 44, function (k) { var row = el('div', 'vrow'); row.appendChild(el('strong', null, raw.x[k][0])); row.appendChild(el('div', 'muted small', raw.x[k][1])); return row; });
      list.set(raw.x.length);
      host.style.height = Math.min(320, raw.x.length * 44 + 4) + 'px';
    }
  }

  function showLink(li) {
    var link = L.links[li], p = panels.sel;
    p.textContent = '';
    p.appendChild(el('h2', null, link.n > 1 ? link.n + ' links' : 'Link'));
    var name = function (ref) { return ref.charAt(0) === 'n' ? N[Number(ref.slice(1))].n : B[Number(ref.slice(1))].l; };
    p.appendChild(el('p', 'muted', name(link.a) + ' → ' + name(link.b)));
    var ul = el('ul', 'plain');
    link.es.forEach(function (ei) {
      var e = E[ei], item = el('li');
      item.appendChild(nodeButton(e.f)); item.appendChild(el('span', 'muted', ' ' + (e.l || relText(e.k)) + ' ')); item.appendChild(nodeButton(e.t));
      item.appendChild(el('div', 'muted small', (e.i ? 'Inferred: ' + (e.w || 'no reason recorded') : 'Read from ' + (e.e || 'a reference field')) + (e.x === 2 ? ' · crosses ' + D.terms.Accounts.toLowerCase() : e.x === 1 ? ' · crosses ' + D.terms.Groups.toLowerCase() : '')));
      ul.appendChild(item);
    });
    p.appendChild(ul);
    if (link.n > link.es.length) p.appendChild(el('p', 'muted small', 'and ' + (link.n - link.es.length) + ' more. Open a box to see each link on its own.'));
    p.appendChild(el('p', 'muted small', 'A link is configured, read from the inventory. It does not show that traffic can or does flow.'));
  }

  function select(next, quiet) {
    sel = next; if (!next || next.t !== 'n') trace = null;
    if (!sel) { panels.sel.textContent = ''; panels.sel.appendChild(el('p', 'muted', 'Select a resource, a box or a link on the diagram to see what is known about it.')); }
    else if (sel.t === 'n') showNode(sel.i); else if (sel.t === 'b') showBox(sel.i); else showLink(sel.i);
    if (sel && !quiet) showTab('sel');
    highlight();
  }
  function setTrace(mode, depth) {
    if (!sel || sel.t !== 'n') return;
    trace = mode ? { mode: mode, depth: depth, hits: K.walk(D, sel.i, mode === 'needs' ? 'needs' : 'feeds', depth || Infinity) } : null;
    showNode(sel.i); highlight();
  }
  function toggleBox(bi) {
    var id = B[bi].id, closed = true;
    for (var q = 0; q < L.boxes.length; q++) if (L.boxes[q].i === bi) closed = L.boxes[q].col;
    S.collapsed[id] = !closed; store(); draw(true);
    if (sel && sel.t === 'b' && sel.i === bi) showBox(bi);
  }
  function centre(ref) {
    var r = rects[ref]; if (!r) return;
    var box = svg.getBoundingClientRect();
    if (view.k < 0.45) view.k = 0.8;
    view.x = box.width / 2 - (r.x + r.w / 2) * view.k; view.y = box.height / 2 - (r.y + r.h / 2) * view.k; userView = true; applyView();
  }
  /** Bring a resource into view: open the boxes around it, raise its box's limit if needed, centre it. */
  function reveal(idx) {
    var target = S.detail !== 'full' && N[idx].fo >= 0 ? N[idx].fo : idx;
    for (var b = N[target].b, guard = 0; b >= 0 && guard < 64; b = B[b].p, guard++) S.collapsed[B[b].id] = false;
    draw(true);
    if (L.elem(target) === 'm' + N[target].b) { S.more[B[N[target].b].id] = 100000; draw(true); }
    sel = { t: 'n', i: idx }; trace = null; showNode(idx); showTab('sel'); highlight();
    var ref = L.elem(target); if (ref) { centre(ref); if (dom[ref]) dom[ref].focus({ preventScroll: true }); }
    store();
  }

  // ---- Find and filter --------------------------------------------------------------------
  var hay = null, order = [];
  var F = { q: $('q'), cat: $('f-cat'), type: $('f-type'), acc: $('f-acc'), grp: $('f-grp'), reg: $('f-reg'), tag: $('f-tag'), sev: $('f-sev'), lref: $('l-ref'), linf: $('l-inf'), lout: $('l-out'), lkind: $('l-kind') };
  function fill(select, values, all) {
    select.textContent = ''; var o = el('option', null, all); o.value = ''; select.appendChild(o);
    values.forEach(function (v) { var x = el('option', null, v[1] === undefined ? v : v[1]); x.value = v[0] === undefined ? v : v[0]; select.appendChild(x); });
    select.parentNode.hidden = values.length < 1;
  }
  function distinct(pick) { var seen = Object.create(null), out = []; for (var q = 0; q < N.length; q++) { var v = pick(N[q]); if (v && !seen[v]) { seen[v] = 1; out.push(v); } } return out.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; }); }
  function setupFilters() {
    fill(F.cat, distinct(function (n) { return n.ps ? '' : n.c; }), 'Any category');
    fill(F.type, distinct(function (n) { return n.t; }).slice(0, 600), 'Any type');
    fill(F.acc, distinct(function (n) { return n.a; }).slice(0, 600), 'Any ' + D.terms.Account.toLowerCase());
    fill(F.grp, distinct(function (n) { return n.g; }).slice(0, 2000), 'Any ' + D.terms.Group.toLowerCase());
    fill(F.reg, distinct(function (n) { return n.r; }), 'Any region');
    var tags = Object.create(null), q, k;
    for (q = 0; q < N.length; q++) if (N[q].tg) for (k in N[q].tg) if (own(N[q].tg, k)) { var kv = k + '=' + N[q].tg[k]; tags[kv] = (tags[kv] || 0) + 1; }
    var tagList = Object.keys(tags).sort(function (a, b) { return tags[b] - tags[a] || (a < b ? -1 : 1); }).slice(0, 400).sort();
    fill(F.tag, tagList, 'Any tag');
    var kinds = Object.create(null); for (q = 0; q < E.length; q++) kinds[E[q].k] = 1;
    fill(F.lkind, Object.keys(kinds).sort().map(function (kd) { return [kd, relText(kd)]; }), 'Any kind of link');
    $('f-sev').parentNode.hidden = !N.some(function (n) { return n.f && n.f.length; });
  }
  function applyFilters() {
    var q = F.q.value.trim().toLowerCase(), words = q ? q.split(/\s+/).slice(0, 8) : [], cat = F.cat.value, type = F.type.value, acc = F.acc.value, grp = F.grp.value, reg = F.reg.value, tag = F.tag.value, sev = F.sev.value;
    var active = !!(words.length || cat || type || acc || grp || reg || tag || sev), k, w;
    order = [];
    if (!active) { S.match = null; matchCount = -1; for (k = 0; k < N.length; k++) if (!N[k].rb || true) order.push(k); }
    else {
      if (!hay) { hay = []; for (k = 0; k < N.length; k++) { var n = N[k], t = [n.n, n.t, n.id, n.g || '', n.a || '', n.r || '', n.h || '']; if (n.tg) for (var tk in n.tg) if (own(n.tg, tk)) t.push(tk + '=' + n.tg[tk]); hay.push(t.join('\n').toLowerCase()); } }
      var m = new Uint8Array(N.length), eq = tag.indexOf('='), tk2 = eq >= 0 ? tag.slice(0, eq) : '', tv = eq >= 0 ? tag.slice(eq + 1) : '';
      for (k = 0; k < N.length; k++) {
        var x = N[k], ok = true;
        if (x.ch === 'r' && !S.ov.change) continue;
        for (w = 0; ok && w < words.length; w++) if (hay[k].indexOf(words[w]) < 0) ok = false;
        if (ok && cat && x.c !== cat) ok = false;
        if (ok && type && x.t !== type) ok = false;
        if (ok && acc && x.a !== acc) ok = false;
        if (ok && grp && x.g !== grp) ok = false;
        if (ok && reg && x.r !== reg) ok = false;
        if (ok && tag && !(x.tg && own(x.tg, tk2) && String(x.tg[tk2]) === tv)) ok = false;
        if (ok && sev) { if (sev === 'any') ok = !!(x.f && x.f.length); else if (sev === 'marked') ok = !!x.mk; else ok = !!(x.f && x.f.length) && (x.sv || 0) >= Number(sev); }
        if (ok) { m[k] = 1; order.push(k); }
      }
      S.match = m; matchCount = order.length; S.auto = order.length <= S.maxNodes;
    }
    var ek = F.lkind.value, edgeActive = !F.lref.checked || !F.linf.checked || !F.lout.checked || ek;
    if (edgeActive) {
      var okE = new Uint8Array(E.length);
      for (k = 0; k < E.length; k++) { var e = E[k], outside = !N[e.f].s || !N[e.t].s; okE[k] = ((e.i ? F.linf.checked : F.lref.checked) && (!outside || F.lout.checked) && (!ek || e.k === ek)) ? 1 : 0; }
      S.edgeOk = okE;
    } else S.edgeOk = null;
    if (N.length) $('count').textContent = active ? plural(order.length, 'entry', 'entries') + ' of ' + N.length + ' match.' + (order.length > S.maxNodes ? ' More than the diagram draws at once: open a box, or narrow the filter.' : '') : N.length + ' entries on this diagram.';
    results.refresh(); draw(true);
  }
  var results = (function () {
    var list = vlist($('results'), 40, function (q) {
      var idx = order[q], n = N[idx], row = el('div', 'vrow');
      var dot = el('span', 'dot c-' + n.c); row.appendChild(dot); row.appendChild(nodeButton(idx));
      row.appendChild(el('div', 'muted small', clip(n.t + (n.g ? ' · ' + n.g : ''), 400, 1)));
      return row;
    });
    return { refresh: function () { list.set(order.length); } };
  }());

  // ---- Controls ---------------------------------------------------------------------------
  function syncButtons() {
    ['overview', 'standard', 'full'].forEach(function (d) { $('d-' + d).setAttribute('aria-pressed', S.detail === d ? 'true' : 'false'); });
    ['security', 'change', 'cost', 'cross'].forEach(function (o) { var b = $('o-' + o); b.setAttribute('aria-pressed', S.ov[o] ? 'true' : 'false'); b.hidden = !D.has[o]; });
  }
  ['overview', 'standard', 'full'].forEach(function (d) { $('d-' + d).addEventListener('click', function () { S.detail = d; S.collapsed = Object.create(null); S.more = Object.create(null); userView = false; store(); draw(); if (sel && sel.t === 'n') showNode(sel.i); }); });
  ['security', 'change', 'cost', 'cross'].forEach(function (o) { $('o-' + o).addEventListener('click', function () { S.ov[o] = !S.ov[o]; if (o === 'change' && S.match) applyFilters(); else draw(true); }); });
  $('z-in').addEventListener('click', function () { zoomAt(1.25); });
  $('z-out').addEventListener('click', function () { zoomAt(0.8); });
  $('z-fit').addEventListener('click', function () { userView = false; fit(); storeSoon(); });
  $('z-full').addEventListener('click', function () {
    var app = $('app');
    if (doc.fullscreenElement) doc.exitFullscreen(); else if (app.requestFullscreen) app.requestFullscreen().catch(function () { say('Full screen is not available here.'); });
  });
  doc.addEventListener('fullscreenchange', function () { $('z-full').setAttribute('aria-pressed', doc.fullscreenElement ? 'true' : 'false'); setTimeout(function () { if (!userView) fit(); }, 60); });
  $('b-open').addEventListener('click', function () { for (var q = 0; q < B.length; q++) S.collapsed[B[q].id] = false; userView = false; store(); draw(); });
  $('b-close').addEventListener('click', function () { var ix = K.index(D); for (var q = 0; q < B.length; q++) if (ix.mem[q].length || ix.rep[q] >= 0) S.collapsed[B[q].id] = true; else delete S.collapsed[B[q].id]; userView = false; store(); draw(); });
  $('l-save').addEventListener('click', function () {
    try {
      var blob = new Blob([JSON.stringify(snapshot(true), null, 2) + '\n'], { type: 'application/json' }), url = URL.createObjectURL(blob), a = el('a');
      a.setAttribute('href', url); a.setAttribute('download', (String(D.file || D.id).replace(/[^A-Za-z0-9._-]+/g, '-') || 'diagram') + '.layout.json');
      doc.body.appendChild(a); a.click(); doc.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      say('Layout saved to a file: ' + plural(Object.keys(S.pos).length, 'moved position') + '. Pass it to render with --layout to keep it when the diagram is regenerated.');
    } catch (err) { say('The layout could not be saved to a file.'); }
  });
  $('l-load').addEventListener('click', function () { $('l-file').click(); });
  $('l-file').addEventListener('change', function () {
    var file = this.files && this.files[0]; this.value = '';
    if (!file) return;
    if (file.size > K.LIMITS.text) { say('That file is too large to be a layout file.'); return; }
    var reader = new FileReader();
    reader.onerror = function () { say('The file could not be read.'); };
    reader.onload = function () {
      var value;
      try { value = JSON.parse(String(reader.result)); } catch (err) { say('Not loaded: the file is not valid JSON.'); return; }
      var res = K.checkLayout(value, { diagram: D.id, has: hasId });
      if (!res.ok) { say('Not loaded: ' + res.error); return; }
      adopt(res.layout);
      var added = 0;
      if (res.layout.known) { var known = Object.create(null), q; for (q = 0; q < res.layout.known.length; q++) known[res.layout.known[q]] = 1; for (q = 0; q < N.length; q++) { if (!N[q].rb && N[q].ch !== 'r' && !known[N[q].id]) { N[q].nw = 1; added++; } else delete N[q].nw; } }
      store(); draw(true);
      say('Layout loaded: ' + plural(res.count, 'position') + ' applied' + (res.dropped.length ? ', ' + res.dropped.length + ' for resources that are no longer here dropped' : '') + (added ? ', ' + added + ' resources are new since it was saved and are marked "new"' : '') + '.');
    };
    reader.readAsText(file);
  });
  $('l-reset').addEventListener('click', function () {
    S.pos = Object.create(null); S.collapsed = Object.create(null); S.more = Object.create(null); S.detail = D.opts.detail; userView = false;
    try { window.localStorage.removeItem(KEY); } catch (err) { /* nothing saved */ }
    draw(); say('Layout reset to the automatic one.');
  });
  [F.q, F.cat, F.type, F.acc, F.grp, F.reg, F.tag, F.sev, F.lref, F.linf, F.lout, F.lkind].forEach(function (c) { c.addEventListener(c === F.q ? 'input' : 'change', applyFilters); });
  $('f-reset').addEventListener('click', function () { F.q.value = ''; [F.cat, F.type, F.acc, F.grp, F.reg, F.tag, F.sev, F.lkind].forEach(function (c) { c.value = ''; }); F.lref.checked = F.linf.checked = F.lout.checked = true; applyFilters(); });
  ['find', 'sel', 'legend'].forEach(function (name, at, all) {
    tabs[name].addEventListener('click', function () { showTab(name); });
    tabs[name].addEventListener('keydown', function (ev) { if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { var to = all[(at + (ev.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]; showTab(to); tabs[to].focus(); } });
  });

  // ---- Pointer and keyboard ---------------------------------------------------------------
  var drag = null;
  function refOf(target) { for (var t = target; t && t !== svg; t = t.parentNode) if (t.getAttribute && t.getAttribute('data-ref')) return { ref: t.getAttribute('data-ref'), g: t }; return null; }
  function inHead(target) { for (var t = target; t && t !== svg; t = t.parentNode) if (t.getAttribute && t.getAttribute('class') === 'bhead') return true; return false; }
  function act(ref, onHead) {
    if (!ref) { select(null, true); return; }
    var kind = ref.charAt(0), idx = Number(ref.slice(1));
    if (kind === 'n') select({ t: 'n', i: idx });
    else if (kind === 'm') { var id = B[idx].id; S.more[id] = (S.more[id] || 0) + S.perBox; draw(true); }
    else if (kind === 'l') select({ t: 'l', i: idx });
    else if (kind === 'b') {
      var lb = rects[ref];
      if (lb && !lb.tile && (lb.col || onHead)) { sel = { t: 'b', i: idx }; trace = null; toggleBox(idx); showBox(idx); showTab('sel'); highlight(); var g = dom[ref]; if (g) g.focus({ preventScroll: true }); }
      else select({ t: 'b', i: idx });
    }
  }
  svg.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    var hit = refOf(ev.target), kind = hit ? hit.ref.charAt(0) : '';
    var movable = hit && (kind === 'n' || (kind === 'b' && (inHead(ev.target) || (rects[hit.ref] && rects[hit.ref].col))));
    drag = { x: ev.clientX, y: ev.clientY, hit: hit, head: inHead(ev.target), movable: movable, moved: false, vx: view.x, vy: view.y, id: ev.pointerId };
    try { svg.setPointerCapture(ev.pointerId); } catch (err) { /* not capturable */ }
  });
  svg.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    drag.moved = true;
    if (drag.movable) { var r = rects[drag.hit.ref]; drag.hit.g.setAttribute('transform', 'translate(' + (r.x + dx / view.k) + ',' + (r.y + dy / view.k) + ')'); drag.hit.g.classList.add('dragging'); svg.classList.add('moving'); }
    else { view.x = drag.vx + dx; view.y = drag.vy + dy; userView = true; applyView(); }
  });
  var endDrag = function (ev) {
    if (!drag) return;
    var d = drag; drag = null;
    try { svg.releasePointerCapture(d.id); } catch (err) { /* already released */ }
    svg.classList.remove('moving');
    if (!d.moved) { act(d.hit ? d.hit.ref : null, d.head); return; }
    if (d.movable) {
      var r = rects[d.hit.ref], kind = d.hit.ref.charAt(0), idx = Number(d.hit.ref.slice(1));
      var parent = kind === 'n' ? N[idx].b : B[idx].p, o = L.origin(parent), id = kind === 'n' ? N[idx].id : B[idx].id;
      S.pos[id] = [Math.max(0, r.x + (ev.clientX - d.x) / view.k - o[0]), Math.max(0, r.y + (ev.clientY - d.y) / view.k - o[1])];
      store(); draw(true);
    } else storeSoon();
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', function () { if (drag && drag.movable && drag.moved) draw(true); drag = null; svg.classList.remove('moving'); });
  svg.addEventListener('wheel', function (ev) { ev.preventDefault(); var r = svg.getBoundingClientRect(); zoomAt(Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0015)), ev.clientX - r.left, ev.clientY - r.top); }, { passive: false });
  svg.addEventListener('mouseover', function (ev) { var hit = refOf(ev.target); if (!hit || hit.ref.charAt(0) !== 'n' || drag) return; hover(Number(hit.ref.slice(1)), true); });
  svg.addEventListener('mouseout', function (ev) { var hit = refOf(ev.target); if (hit && hit.ref.charAt(0) === 'n') hover(Number(hit.ref.slice(1)), false); });
  function hover(idx, on) {
    var adj = K.adjacency(D), list = adj.out[idx].concat(adj.inn[idx]);
    for (var q = 0; q < list.length && q < 400; q++) { var e = E[list[q]], a = L.elem(e.f), b = L.elem(e.t), g = a && b ? linkDom[a + '>' + b] : null; if (g) g.classList.toggle('hv', on); }
  }
  svg.addEventListener('keydown', function (ev) {
    var hit = refOf(ev.target);
    if ((ev.key === 'Enter' || ev.key === ' ') && hit) { ev.preventDefault(); act(hit.ref, true); return; }
    var step = ev.shiftKey ? 240 : 60, moved = true;
    if (ev.key === 'ArrowLeft') view.x += step; else if (ev.key === 'ArrowRight') view.x -= step; else if (ev.key === 'ArrowUp') view.y += step; else if (ev.key === 'ArrowDown') view.y -= step; else moved = false;
    if (moved) { ev.preventDefault(); userView = true; applyView(); storeSoon(); return; }
    if (hit && ev.altKey && /^[IJKL]$/i.test(ev.key) && (hit.ref.charAt(0) === 'n' || hit.ref.charAt(0) === 'b')) { // move a card or box from the keyboard
      ev.preventDefault();
      var kind = hit.ref.charAt(0), idx = Number(hit.ref.slice(1)), r = rects[hit.ref], parent = kind === 'n' ? N[idx].b : B[idx].p, o = L.origin(parent), id = kind === 'n' ? N[idx].id : B[idx].id, key = ev.key.toLowerCase();
      S.pos[id] = [Math.max(0, r.x - o[0] + (key === 'l' ? 24 : key === 'j' ? -24 : 0)), Math.max(0, r.y - o[1] + (key === 'k' ? 24 : key === 'i' ? -24 : 0))];
      store(); draw(true); if (dom[hit.ref]) dom[hit.ref].focus({ preventScroll: true });
    }
  });
  doc.addEventListener('keydown', function (ev) {
    var tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') { if (ev.key === 'Escape') ev.target.blur(); return; }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === '+' || ev.key === '=') zoomAt(1.25); else if (ev.key === '-') zoomAt(0.8); else if (ev.key === '0') { userView = false; fit(); }
    else if (ev.key === 'f') $('z-full').click(); else if (ev.key === '/') { ev.preventDefault(); showTab('find'); F.q.focus(); }
    else if (ev.key === 'Escape') select(null, true);
  });
  window.addEventListener('resize', function () { if (!userView) fit(); });
  // Printing: the whole diagram on the page, whatever the current zoom.
  var beforePrint = function () { if (!L) return; svg.setAttribute('viewBox', '-12 -12 ' + (L.w + 24) + ' ' + (L.h + 24)); vp.setAttribute('transform', ''); };
  var afterPrint = function () { svg.removeAttribute('viewBox'); applyView(); };
  window.addEventListener('beforeprint', beforePrint); window.addEventListener('afterprint', afterPrint);
  if (window.matchMedia) { var mq = window.matchMedia('print'); if (mq.addEventListener) mq.addEventListener('change', function (m) { if (m.matches) beforePrint(); else afterPrint(); }); }

  // ---- Start --------------------------------------------------------------------------------
  restore();
  setupFilters();
  var note = $('layout-note');
  if (note && D.layoutNote) {
    var ln = D.layoutNote;
    note.textContent = 'Layout file applied: ' + plural(ln.applied, 'saved position') + ' kept' + (ln.droppedCount ? ', ' + ln.droppedCount + ' dropped because the resource is no longer here' : '') + (ln.tracked ? ', ' + plural(ln.added, 'resource') + ' new since it was saved (marked "new")' : '') + '.';
    if (ln.dropped && ln.dropped.length) { var det = el('details'), ul = el('ul', 'plain small'); det.appendChild(el('summary', null, 'Dropped IDs')); ln.dropped.forEach(function (id) { ul.appendChild(el('li', null, id)); }); if (ln.droppedCount > ln.dropped.length) ul.appendChild(el('li', null, 'and ' + (ln.droppedCount - ln.dropped.length) + ' more')); det.appendChild(ul); note.appendChild(det); }
    note.hidden = false;
  }
  order = []; for (i = 0; i < N.length; i++) order.push(i);
  $('count').textContent = N.length + ' entries on this diagram.';
  if (!N.length) { $('results').hidden = true; $('f-reset').hidden = true; F.q.parentNode.querySelector('label').hidden = true; F.q.hidden = true; $('count').textContent = 'This diagram draws boxes only. Select a box to see what is known about it.'; }
  var brand = $('brand-img'), favicon = doc.querySelector('link[rel="icon"]');
  if (brand && favicon && /^data:image\/png;base64,/.test(favicon.getAttribute('href') || '')) { brand.setAttribute('src', favicon.getAttribute('href')); brand.hidden = false; }
  draw();
  select(null, true);
  if (D.focus !== undefined && own(nodeIds, D.focus)) { var fi = nodeIds[D.focus]; sel = { t: 'n', i: fi }; showNode(fi); showTab('sel'); highlight(); }
  else showTab('find');
  if (restored) say(statusEl.textContent + ' · your working layout from this browser was restored (Reset layout discards it)');
  doc.documentElement.setAttribute('data-atlas', 'ready');
  // For tests and troubleshooting from the console; nothing in the page depends on it.
  window.spartanAtlas = { state: S, layout: function () { return L; }, snapshot: snapshot, reveal: reveal, select: select, draw: draw, check: function (v) { return K.checkLayout(v, { diagram: D.id, has: hasId }); } };
}
