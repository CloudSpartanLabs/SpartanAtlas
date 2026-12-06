// The atlas view: scenes, the layout kernel, layout files, templates, application
// grouping and the page itself. Everything is fictional; nothing is fetched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { inlineScriptHashes, scriptSrcOf } from '../src/render/csp.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { profileOf } from '../src/providers/registry.mjs';
import { EXPLORER_DIRECTION, NON_TRANSITIVE } from '../src/cli/commands.mjs';
import { dependenciesOf, dependentsOf } from '../src/analysis/trace.mjs';
import { nodeCosts } from '../src/analysis/cost.mjs';
import { compareSnapshots, changeOverlay } from '../src/analysis/diff.mjs';
import { networkModel } from '../src/report/network-page.mjs';
import { POTENTIAL_WORDING } from '../src/render/diagram-findings.mjs';
import { KERNEL, atlasKernel, LAYOUT_FORMAT } from '../src/render/atlas-kernel.mjs';
import { atlasClient } from '../src/render/atlas-client.mjs';
import { atlasPage, firstLayout, embedJson, ATLAS_CSP } from '../src/render/atlas-page.mjs';
import {
  sceneContext, overviewScene, hierarchyScene, accountScene, groupScene, resourceScene, networkScene, identityScene, securityScene,
  dependencyScene, crossBoundaryScene, regionScene, categoryScene, applicationsScene, applicationScene,
} from '../src/render/atlas-scene.mjs';
import { checkTemplate, DEFAULT_TEMPLATE, TEMPLATE_FORMAT, DIAGRAM_TYPES, checkPattern, groupNamesByPattern, assignByTag, assignByPattern, applyLayout, layoutDiagramOf } from '../src/render/atlas-options.mjs';
import { writeAtlasDiagrams, readDiagramOptions } from '../src/cli/diagrams.mjs';
import { indexPage } from '../src/render/index-page.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const graphOf = (rel) => normalizeAzureInventory(read(rel), { sourcePath: rel });
const GOV = graphOf('examples/azure-governance/inventory.json');
const BASELINE = graphOf('examples/azure-governance/baseline.json');
const rules = (graph) => ({ terms: profileOf(graph).terms, findingSources: profileOf(graph).findingSources, privilegedRoles: profileOf(graph).permissions.privilegedRoles, direction: EXPLORER_DIRECTION, nonTransitive: NON_TRANSITIVE, relationText: profileOf(graph).relationshipText });
const ctxOf = (graph, extra = {}) => sceneContext(graph, { ...rules(graph), costs: nodeCosts(graph), ...extra });
const stateOf = (scene, extra = {}) => ({ detail: scene.opts.detail, maxNodes: scene.opts.maxNodes, perBox: scene.opts.perBox, ov: scene.opts.ov, ...extra });
const throwing = (m) => { throw new Error(m); };
const cliCtx = { fail: throwing, loadGraph: (p) => normalizeAzureInventory(readFileSync(p, 'utf8'), { sourcePath: 'earlier.json' }), loadInventory: (p) => JSON.parse(readFileSync(p, 'utf8')), brandUri: () => null, generator: 'SpartanAtlas test' };
const idOf = (graph, name) => graph.nodes.find((n) => n.name === name).id;

/** A page's embedded scene, parsed back. */
function sceneIn(html) {
  const m = /<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'page embeds its scene');
  return { json: m[1], data: JSON.parse(m[1]) };
}
/** Everything a page could load from the network. The SVG namespace is a name, not an address. */
const networkReferences = (html) => (html.match(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'<>)]*/gi) ?? []).filter((u) => u !== 'http://www.w3.org/2000/svg');

// ---- A generated inventory for scale -------------------------------------------------

function largeInventory({ subscriptions = 4, groups = 25, vms = 32 } = {}) {
  const resources = []; const resourceGroups = []; const subs = [];
  const mg = '/providers/Microsoft.Management/managementGroups/mg-fictional-scale';
  for (let s = 0; s < subscriptions; s++) {
    const sub = { id: `bbbbbbbb-2222-4222-8222-${String(s + 1).padStart(12, '0')}`, name: `Fictional Scale ${s + 1}` };
    subs.push(sub);
    for (let g = 0; g < groups; g++) {
      const rg = `rg-scale-${s + 1}-${String(g + 1).padStart(2, '0')}`;
      const base = `/subscriptions/${sub.id}/resourceGroups/${rg}`;
      const id = (type, name) => `${base}/providers/${type}/${name}`;
      const common = { location: g % 2 ? 'westus3' : 'eastus2', resourceGroup: rg, subscriptionId: sub.id, tags: { env: g % 3 ? 'prod' : 'dev', app: `app-${(s * groups + g) % 40}` } };
      resourceGroups.push({ id: base, name: rg, subscriptionId: sub.id, location: common.location, tags: {} });
      const vnet = `vnet-${s + 1}-${g + 1}`;
      const subnetId = (i) => id('Microsoft.Network/virtualNetworks', `${vnet}/subnets/snet-${i}`);
      resources.push({ id: id('Microsoft.Network/virtualNetworks', vnet), name: vnet, type: 'microsoft.network/virtualnetworks', ...common, tags: { ...common.tags },
        properties: { addressSpace: { addressPrefixes: [`10.${s * groups + g}.0.0/16`] }, subnets: Array.from({ length: 4 }, (_, i) => ({ id: subnetId(i), name: `snet-${i}`, properties: { addressPrefix: `10.${s * groups + g}.${i}.0/24` } })) } });
      resources.push({ id: id('Microsoft.Storage/storageAccounts', `stscale${s}${g}`), name: `stscale${s}${g}`, type: 'microsoft.storage/storageaccounts', ...common, tags: { ...common.tags }, properties: {} });
      for (let v = 0; v < vms; v++) {
        const vm = `vm-${s + 1}-${g + 1}-${v + 1}`;
        const nic = id('Microsoft.Network/networkInterfaces', `nic-${vm}`);
        const disk = id('Microsoft.Compute/disks', `disk-${vm}`);
        resources.push({ id: nic, name: `nic-${vm}`, type: 'microsoft.network/networkinterfaces', ...common, tags: { ...common.tags }, properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: `10.${s * groups + g}.${v % 4}.${10 + v}`, subnet: { id: subnetId(v % 4) } } }] } });
        resources.push({ id: disk, name: `disk-${vm}`, type: 'microsoft.compute/disks', ...common, tags: { ...common.tags }, managedBy: id('Microsoft.Compute/virtualMachines', vm), properties: { diskSizeGB: 128 } });
        resources.push({ id: id('Microsoft.Compute/virtualMachines', vm), name: vm, type: 'microsoft.compute/virtualmachines', ...common, tags: { ...common.tags },
          properties: { hardwareProfile: { vmSize: 'Standard_D2s_v5' }, networkProfile: { networkInterfaces: [{ id: nic }] }, storageProfile: { osDisk: { managedDisk: { id: disk } } } } });
      }
    }
  }
  return {
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', retrievedAt: '2026-12-05T00:00:00Z',
    scope: { managementGroup: mg, subscriptions: subs },
    containers: { managementGroups: [{ id: mg, name: 'mg-fictional-scale', displayName: 'Fictional Scale', parent: null }], subscriptions: subs.map((s) => ({ id: `/subscriptions/${s.id}`, subscriptionId: s.id, name: s.name, managementGroup: mg })), resourceGroups },
    resources,
  };
}

// ---- Layout --------------------------------------------------------------------------

test('layout: the same scene and state always give the same positions', () => {
  const build = () => overviewScene(ctxOf(GOV));
  const a = build(); const b = build();
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), 'building a scene twice gives the same scene');
  for (const detail of ['overview', 'standard', 'full']) {
    const plain = (l) => JSON.parse(JSON.stringify({ ...l, elem: undefined, origin: undefined, state: undefined }));
    const one = plain(KERNEL.layout(a, stateOf(a, { detail })));
    const two = plain(KERNEL.layout(b, stateOf(b, { detail })));
    assert.deepEqual(one, two, `${detail}: same layout`);
    assert.ok(one.boxes.length > 0 && one.w > 0 && one.h > 0);
  }
  // Shuffling the graph's node order does not move anything.
  const shuffled = { ...GOV, nodes: [...GOV.nodes].reverse(), edges: [...GOV.edges].reverse() };
  const c = overviewScene(ctxOf(shuffled));
  const posOf = (scene) => { const l = KERNEL.layout(scene, stateOf(scene, { detail: 'full' })); return Object.fromEntries(l.nodes.map((n) => [scene.N[n.i].id, [n.x, n.y]])); };
  assert.deepEqual(posOf(c), posOf(a));
});

test('layout: the kernel text embedded in the page computes the same layout as Node', () => {
  // The page runs atlasKernel.toString(); it must not depend on anything outside itself.
  const embedded = new Function(`return (${atlasKernel.toString()})();`)();
  const scene = dependencyScene(ctxOf(GOV));
  const state = stateOf(scene, { detail: 'standard' });
  const strip = (l) => JSON.parse(JSON.stringify({ boxes: l.boxes, nodes: l.nodes, mores: l.mores, links: l.links, w: l.w, h: l.h }));
  assert.deepEqual(strip(embedded.layout(JSON.parse(JSON.stringify(scene)), state)), strip(KERNEL.layout(scene, state)));
  // The client script is one function too, and neither holds text that would end the script element.
  for (const src of [atlasKernel.toString(), atlasClient.toString()]) assert.doesNotMatch(src, /<\/script|<!--/i);
});

test('layout: boxes contain what they hold and cards do not overlap', () => {
  for (const scene of [overviewScene(ctxOf(GOV)), dependencyScene(ctxOf(GOV)), networkScene(ctxOf(GOV), networkModel(GOV)), identityScene(ctxOf(GOV))]) {
    const l = KERNEL.layout(scene, stateOf(scene, { detail: 'full', collapsed: Object.fromEntries(scene.B.map((b) => [b.id, false])) }));
    const boxAt = new Map(l.boxes.map((b) => [b.i, b]));
    for (const n of l.nodes) {
      const b = boxAt.get(scene.N[n.i].b);
      assert.ok(n.x >= b.x && n.y >= b.y && n.x + n.w <= b.x + b.w + 0.01 && n.y + n.h <= b.y + b.h + 0.01, `${scene.id}: ${scene.N[n.i].n} is inside its box`);
    }
    for (const b of l.boxes) {
      const p = scene.B[b.i].p;
      if (p >= 0) { const o = boxAt.get(p); assert.ok(b.x >= o.x && b.y >= o.y && b.x + b.w <= o.x + o.w + 0.01 && b.y + b.h <= o.y + o.h + 0.01, `${scene.id}: box ${scene.B[b.i].l} is inside its parent`); }
    }
    const sorted = [...l.nodes].sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]; const b = sorted[j];
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${scene.id}: ${scene.N[a.i].n} and ${scene.N[b.i].n} do not overlap`);
    }
  }
});

test('detail levels: standard folds interfaces and disks into their resource, full draws them', () => {
  const scene = overviewScene(ctxOf(GOV));
  const open = Object.fromEntries(scene.B.map((b) => [b.id, false]));
  const vm = scene.N.findIndex((n) => n.n === 'vm-web-01');
  const parts = scene.N.map((n, i) => (n.fo === vm ? i : -1)).filter((i) => i >= 0);
  assert.ok(parts.length >= 2, 'the interface and the disk of vm-web-01 fold into it');
  const standard = KERNEL.layout(scene, stateOf(scene, { detail: 'standard', collapsed: open }));
  const full = KERNEL.layout(scene, stateOf(scene, { detail: 'full', collapsed: open }));
  assert.equal(standard.nodes.find((n) => n.i === vm).fc, parts.length, 'the count is shown on the resource');
  for (const p of parts) {
    assert.ok(!standard.nodes.some((n) => n.i === p), 'a folded part is not drawn at standard');
    assert.equal(standard.elem(p), `n${vm}`, 'its links are drawn from the resource it is folded into');
    assert.ok(full.nodes.some((n) => n.i === p), 'and is drawn at full');
  }
  assert.ok(full.nodes.length > standard.nodes.length);
  // A resource that nothing owns (an interface without a machine) stays a card.
  const orphan = scene.N.findIndex((n) => n.n === 'nic-orphan');
  assert.equal(scene.N[orphan].fo, undefined);
  // Overview: every box that holds resources is closed and shows counts by category.
  const overview = KERNEL.layout(scene, stateOf(scene, { detail: 'overview' }));
  assert.equal(overview.nodes.length, 0);
  const tile = overview.boxes.find((b) => scene.B[b.i].l === 'rg-prod-web');
  assert.ok(tile.col && tile.all === 12 && tile.cats.length >= 3 && tile.cats.reduce((s, c) => s + c[1], 0) === 12);
  // Links between closed boxes are drawn once, with how many they stand for.
  assert.ok(overview.links.some((l) => l.n > 1 && l.a.startsWith('b') && l.b.startsWith('b')));
});

test('size guard: never more than the limit at once, the rest behind "more" tiles', () => {
  const inv = largeInventory({ subscriptions: 1, groups: 2, vms: 300 });
  const graph = normalizeAzureInventory(JSON.stringify(inv), { sourcePath: 'scale.json' });
  const scene = overviewScene(ctxOf(graph, { maxNodes: 120, perBox: 30 }));
  assert.equal(scene.opts.detail, 'overview', 'too large to open by default');
  assert.ok(scene.B.filter((b) => b.k === 'group').every((b) => b.c === 1));
  const open = Object.fromEntries(scene.B.map((b) => [b.id, false]));
  const l = KERNEL.layout(scene, stateOf(scene, { detail: 'full', collapsed: open }));
  assert.equal(l.nodes.length, 60, 'two boxes, 30 each');
  assert.equal(l.mores.length, 2);
  const groupTotal = scene.N.filter((n) => !n.rb).length;
  assert.equal(l.nodes.length + l.mores.reduce((s, m) => s + m.n, 0), groupTotal, 'every resource is either drawn or counted on a "more" tile');
  // Asking for more in one box raises that box only, and the total never passes the limit.
  const first = scene.B[l.mores[0].b].id;
  const more = KERNEL.layout(scene, stateOf(scene, { detail: 'full', collapsed: open, more: { [first]: 100000 } }));
  assert.equal(more.nodes.length, 120);
  assert.ok(more.budgetHit, 'the size guard is reported');
  assert.equal(more.nodes.length + more.mores.reduce((s, m) => s + m.n, 0), groupTotal);
  // A resource behind a "more" tile still has its links drawn, to the tile.
  const hidden = scene.N.findIndex((n, i) => !n.rb && !more.nodes.some((d) => d.i === i) && more.state[i] === 1);
  assert.match(more.elem(hidden), /^m\d+$/);
  // A filter draws only what matches.
  const match = new Uint8Array(scene.N.length);
  const want = scene.N.findIndex((n) => n.n === 'vm-1-2-150');
  match[want] = 1;
  const filtered = KERNEL.layout(scene, stateOf(scene, { detail: 'full', match, auto: true }));
  assert.deepEqual(filtered.nodes.map((n) => scene.N[n.i].n), ['vm-1-2-150']);
  assert.ok(filtered.boxes.every((b) => b.tot === 1), 'boxes without a match are not drawn');
});

// ---- Layout files --------------------------------------------------------------------

const layoutFile = (scene, extra = {}) => ({ format: LAYOUT_FORMAT, diagram: scene.id, scope: scene.scope, detail: 'full', collapsed: {}, positions: {}, view: { x: 10, y: 20, k: 1 }, ...extra });

test('layout file: positions survive a round trip and a regenerated diagram', () => {
  const scene = accountScene(ctxOf(GOV), '11111111-1111-1111-1111-111111111111');
  const vm = idOf(GOV, 'vm-web-01'); const lb = idOf(GOV, 'lb-web');
  const group = scene.B.find((b) => b.l === 'rg-prod-data').id;
  const file = layoutFile(scene, { positions: { [vm]: { x: 640, y: 320 }, [lb]: { x: 0, y: 0 }, [group]: { x: 900, y: 40 } }, collapsed: { [group]: true }, known: scene.N.filter((n) => !n.rb).map((n) => n.id) });
  const text = JSON.stringify(file);
  assert.equal(layoutDiagramOf(text), scene.id);
  const res = applyLayout(scene, text, { file: 'saved.layout.json' });
  assert.deepEqual({ ok: res.ok, applied: res.applied, dropped: res.dropped, added: res.added }, { ok: true, applied: 3, dropped: [], added: 0 });
  assert.deepEqual(scene.layout.pos[vm], [640, 320]);
  assert.equal(scene.layout.collapsed[group], true);
  assert.deepEqual(scene.layout.view, { x: 10, y: 20, k: 1 });
  const l = firstLayout(scene);
  const vmIdx = scene.N.findIndex((n) => n.id === vm);
  const drawn = l.nodes.find((n) => n.i === vmIdx);
  const origin = l.origin(scene.N[vmIdx].b);
  assert.deepEqual([drawn.x - origin[0], drawn.y - origin[1]], [640, 320], 'the saved position is where the card is drawn, inside its box');
  assert.ok(drawn.man);
  assert.ok(l.boxes.find((b) => scene.B[b.i].id === group).col, 'the saved closed box is closed');
  // Nothing placed automatically lands on the hand-placed card.
  for (const n of l.nodes) if (n.i !== vmIdx && scene.N[n.i].b === scene.N[vmIdx].b) assert.ok(n.x + n.w <= drawn.x || drawn.x + drawn.w <= n.x || n.y + n.h <= drawn.y || drawn.y + drawn.h <= n.y);

  // A later discovery: one resource gone, one new. The same file still applies.
  const later = { ...GOV, nodes: GOV.nodes.filter((n) => n.id !== lb), edges: GOV.edges.filter((e) => e.from !== lb && e.to !== lb), groups: GOV.groups.map((g) => ({ ...g, members: g.members.filter((m) => m !== lb) })), findings: GOV.findings.filter((f) => f.node !== lb), permissions: GOV.permissions, costs: undefined };
  const added = { ...GOV.nodes.find((n) => n.id === vm), id: `${vm}-new`, nativeId: `${GOV.nodes.find((n) => n.id === vm).nativeId}-new`, name: 'vm-web-99' };
  later.nodes = [...later.nodes, added];
  later.groups = later.groups.map((g) => (g.members.includes(vm) ? { ...g, members: [...g.members, added.id] } : g));
  const next = accountScene(ctxOf(later), '11111111-1111-1111-1111-111111111111');
  const again = applyLayout(next, text, { file: 'saved.layout.json' });
  assert.equal(again.ok, true);
  assert.deepEqual(again.dropped, [lb], 'the removed resource is dropped and listed');
  assert.equal(again.applied, 2);
  assert.equal(again.added, 1);
  assert.deepEqual(next.N.filter((n) => n.nw).map((n) => n.n), ['vm-web-99'], 'the new resource is marked "new since layout"');
  assert.deepEqual(next.layout.pos[vm], [640, 320]);
  const l2 = firstLayout(next);
  const fresh = l2.nodes.find((n) => next.N[n.i].n === 'vm-web-99');
  const kept = l2.nodes.find((n) => next.N[n.i].id === vm);
  assert.ok(fresh && kept && next.N[fresh.i].b === next.N[kept.i].b, 'the new resource is placed in its own group');
  assert.ok(fresh.x + fresh.w <= kept.x || kept.x + kept.w <= fresh.x || fresh.y + fresh.h <= kept.y || kept.y + kept.h <= fresh.y);
  // The page says what happened.
  const html = atlasPage({ scene: next, file: 'atlas-account.html', generator: 'test' });
  const { data } = sceneIn(html);
  assert.deepEqual({ applied: data.layoutNote.applied, droppedCount: data.layoutNote.droppedCount, added: data.layoutNote.added, tracked: data.layoutNote.tracked }, { applied: 2, droppedCount: 1, added: 1, tracked: true });
  assert.match(data.layoutHash, /^[0-9a-f]{16}$/);
});

test('layout file: hostile and malformed files are rejected, and nothing leaks into objects', () => {
  const scene = overviewScene(ctxOf(GOV));
  const good = layoutFile(scene);
  const id = scene.N.find((n) => !n.rb).id;
  const bad = (value, pattern) => {
    const before = JSON.stringify(scene.layout ?? null);
    const res = applyLayout(scene, typeof value === 'string' ? value : JSON.stringify(value));
    assert.equal(res.ok, false, `rejected: ${JSON.stringify(value).slice(0, 80)}`);
    assert.match(res.error, pattern);
    assert.equal(JSON.stringify(scene.layout ?? null), before, 'a rejected file changes nothing');
  };
  bad('not json {', /not valid JSON/);
  bad('[]', /one JSON object/);
  bad('null', /one JSON object/);
  bad('"text"', /one JSON object/);
  bad({ ...good, format: 'spartanatlas.layout/v2' }, /Not a SpartanAtlas layout file/);
  bad({ ...good, diagram: 'network' }, /saved for the diagram "network"/);
  bad({ ...good, diagram: 7 }, /does not name its diagram/);
  bad({ ...good, script: '<script>alert(1)</script>' }, /Unknown entry/);
  bad({ ...good, detail: 'everything' }, /"detail" must be/);
  bad({ ...good, positions: [] }, /"positions" must be an object/);
  bad({ ...good, positions: { [id]: { x: '10', y: 0 } } }, /numeric x and y/);
  bad({ ...good, positions: { [id]: [1, 2] } }, /numeric x and y/);
  bad({ ...good, positions: { [id]: { x: 1, y: 2, onload: 'x' } } }, /only x and y/);
  bad({ ...good, positions: { [id]: { x: 1e9, y: 0 } } }, /outside the canvas/);
  bad(JSON.stringify({ ...good, positions: { [id]: { x: 1, y: 2 } } }).replace('"x":1', '"x":1e999'), /numeric x and y/); // parses to Infinity
  bad({ ...good, positions: { ['a'.repeat(3000)]: { x: 1, y: 2 } } }, /longer than/);
  bad({ ...good, positions: Object.fromEntries(Array.from({ length: KERNEL.LIMITS.positions + 1 }, (_, i) => [`k${i}`, { x: 0, y: 0 }])) }, /more than 200000 positions/);
  bad({ ...good, collapsed: { [scene.B[0].id]: 'yes' } }, /true or false/);
  bad({ ...good, collapsed: 'all' }, /"collapsed" must be an object/);
  bad({ ...good, view: { x: 0, y: 0, k: 0 } }, /out of range/);
  bad({ ...good, view: { x: 0, y: 0, k: 1, href: 'javascript:alert(1)' } }, /only x, y and k/);
  bad({ ...good, view: { x: 0, y: 0 } }, /numeric x, y and k/);
  bad({ ...good, known: 'all' }, /"known" must be a list/);
  bad({ ...good, known: [{ id }] }, /only IDs/);
  bad({ ...good, title: 'x'.repeat(500) }, /short text/);
  bad({ ...good, savedAt: 12 }, /short text/);
  bad(' '.repeat(KERNEL.LIMITS.text + 1), /larger than/);

  // Prototype names as keys are ordinary unknown IDs: dropped, never assigned.
  const text = `{"format":"${LAYOUT_FORMAT}","diagram":"overview","positions":{"__proto__":{"x":1,"y":2},"constructor":{"x":1,"y":2},"toString":{"x":3,"y":4},${JSON.stringify(id)}:{"x":-5,"y":7.5}},"collapsed":{"__proto__":true}}`;
  const res = applyLayout(scene, text);
  assert.equal(res.ok, true);
  assert.equal(res.applied, 1);
  assert.deepEqual([...res.dropped].sort(), ['__proto__', 'constructor', 'toString']);
  assert.deepEqual(Object.keys(scene.layout.pos), [id]);
  assert.deepEqual(scene.layout.pos[id], [0, 7.5], 'a negative coordinate is clamped to the box');
  assert.equal({}.x, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(typeof {}.toString, 'function');
  // A collapsed entry must name a box, not a resource.
  const mixed = KERNEL.checkLayout({ ...good, collapsed: { [id]: true, [scene.B[0].id]: true } }, { diagram: scene.id, has: (k) => (scene.B.some((b) => b.id === k) ? 'box' : scene.N.some((n) => n.id === k) ? 'node' : null) });
  assert.deepEqual(Object.keys(mixed.layout.collapsed), [scene.B[0].id]);
  // A position the layout is given directly (the browser's saved copy) is clamped too.
  const l = KERNEL.layout(scene, stateOf(scene, { detail: 'full', pos: { [id]: [Number.NaN, 5] } }));
  assert.ok(l.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
});

// ---- Overlays ------------------------------------------------------------------------

test('overlays: security markers, changes and cost are carried per resource and per box', () => {
  const diff = compareSnapshots({ before: { graph: BASELINE, inventory: JSON.parse(read('examples/azure-governance/baseline.json')) }, after: { graph: GOV, inventory: JSON.parse(read('examples/azure-governance/inventory.json')) } });
  const overlay = changeOverlay(diff);
  assert.ok(overlay.added.length && overlay.modified.length && overlay.removed.length, 'the sample has all three kinds of change');
  const earlier = new Map(BASELINE.nodes.map((n) => [n.id, n]));
  const change = { added: new Set(overlay.added), modified: new Set(overlay.modified), removed: overlay.removed.map((id) => earlier.get(id)), label: 'compared with baseline.json' };
  const scene = overviewScene(ctxOf(GOV, { change, overlays: { change: true, security: true, cost: true } }));

  // Security: reported and potential are separate facts on a resource.
  const st = scene.N.find((n) => n.n === 'stprodatlasdata');
  assert.ok(st.mk.r && st.mk.p && st.mk.rn >= 1 && st.mk.pn >= 1);
  const marked = scene.N.filter((n) => n.mk);
  const root = scene.B.find((b) => b.p === -1 && b.k === 'container');
  assert.deepEqual(root.mk, [marked.filter((n) => n.mk.r).length, marked.filter((n) => n.mk.p).length], 'a box counts the markers inside it');
  assert.ok(scene.N.every((n) => !n.f || n.f.every((f) => ['reported', 'potential'].includes(f.c))));

  // Changes: added and modified on the resources, removed ones in their own box.
  assert.deepEqual(scene.N.filter((n) => n.ch === 'a').map((n) => n.id).sort(), overlay.added);
  assert.deepEqual(scene.N.filter((n) => n.ch === 'm').map((n) => n.id).sort(), overlay.modified);
  assert.deepEqual(scene.N.filter((n) => n.ch === 'r').map((n) => n.id).sort(), overlay.removed);
  const removedBox = scene.B.findIndex((b) => b.k === 'removed');
  assert.equal(scene.B[removedBox].ov, 'change');
  assert.ok(scene.N.filter((n) => n.ch === 'r').every((n) => n.b === removedBox && !n.p && !n.mk && !n.co));
  const off = KERNEL.layout(scene, stateOf(scene, { detail: 'full', ov: { change: false } }));
  const on = KERNEL.layout(scene, stateOf(scene, { detail: 'full', ov: { change: true } }));
  assert.ok(!off.boxes.some((b) => b.i === removedBox) && !off.nodes.some((n) => scene.N[n.i].ch === 'r'), 'removed resources are drawn only with the change overlay');
  assert.ok(on.boxes.some((b) => b.i === removedBox) && on.nodes.filter((n) => scene.N[n.i].ch === 'r').length === overlay.removed.length);
  assert.equal(scene.changeNote, 'compared with baseline.json');
  assert.deepEqual(scene.opts.ov, { security: true, change: true, cost: true, cross: false });

  // Cost: per resource, and per box per currency.
  const costs = nodeCosts(GOV);
  for (const n of scene.N) { if (n.ch === 'r') continue; assert.deepEqual(n.co ?? [], (costs.get(n.id) ?? []).map((r) => [r.currency, r.amount])); }
  const sum = Math.round(scene.N.filter((n) => n.co).reduce((s, n) => s + n.co[0][1], 0) * 100) / 100;
  assert.deepEqual(root.co, [['USD', sum]]);
  assert.ok(scene.has.cost && scene.has.security && scene.has.change && scene.has.cross);

  // Without a comparison or cost there is no overlay to switch on.
  const bare = overviewScene(ctxOf({ ...GOV, costs: undefined, findings: [] }, { costs: new Map(), overlays: { change: true, cost: true } }));
  assert.deepEqual({ change: bare.has.change, cost: bare.has.cost, security: bare.has.security }, { change: false, cost: false, security: false });
  assert.deepEqual({ change: bare.opts.ov.change, cost: bare.opts.ov.cost }, { change: false, cost: false });
});

test('cost overlay: amounts in different currencies are never added together', () => {
  const graph = graphOf('test/fixtures/two-currency-cost-inventory.json');
  const costs = nodeCosts(graph);
  const currencies = new Set([...costs.values()].flat().map((r) => r.currency));
  assert.ok(currencies.size >= 2, 'the fixture is billed in two currencies');
  // By category, one box holds resources of both accounts, so of both currencies.
  const scene = categoryScene(ctxOf(graph, { overlays: { cost: true } }));
  const top = scene.B.filter((b) => b.co).sort((a, b) => b.co.length - a.co.length)[0];
  assert.equal(top.co.length, currencies.size, 'one total per currency');
  for (const [cur, amount] of top.co) {
    const members = new Set(); const idx = scene.B.indexOf(top);
    scene.N.forEach((n) => { for (let b = n.b; b >= 0; b = scene.B[b].p) if (b === idx) members.add(n); });
    const expected = Math.round([...members].flatMap((n) => n.co ?? []).filter(([c]) => c === cur).reduce((s, [, a]) => s + a, 0) * 100) / 100;
    assert.equal(amount, expected, `${cur} holds only ${cur} amounts`);
  }
  assert.deepEqual(Object.keys(scene.cur).sort(), [...currencies].sort(), 'the bar scale is kept per currency');
});

test('cross-boundary links are flagged by what they cross', () => {
  const scene = crossBoundaryScene(ctxOf(GOV));
  assert.ok(scene.E.length > 0 && scene.E.every((e) => e.x === 1 || e.x === 2), 'only links that cross a boundary');
  assert.ok(scene.E.some((e) => e.x === 2), 'some cross accounts');
  for (const e of scene.E) {
    const a = scene.N[e.f]; const b = scene.N[e.t];
    assert.equal(e.x, a.a !== b.a ? 2 : 1);
    if (e.x === 1) assert.notEqual(a.g, b.g);
  }
  assert.equal(scene.opts.ov.cross, true);
  const all = overviewScene(ctxOf(GOV));
  assert.equal(all.E.filter((e) => e.x).length, scene.E.length, 'the overview flags the same links');
});

// ---- Dependency exploration ----------------------------------------------------------

test('dependency exploration follows the same rules as trace', () => {
  const scene = overviewScene(ctxOf(GOV));
  const at = new Map(scene.N.map((n, i) => [n.id, i]));
  for (const name of ['vm-web-01', 'snet-web', 'vnet-hub', 'stprodatlasdata', 'afw-hub', 'kv-prod-atlas']) {
    const id = idOf(GOV, name);
    for (const depth of [1, 2, Infinity]) {
      const needs = KERNEL.walk(scene, at.get(id), 'needs', depth).map((h) => [scene.N[h.i].id, h.hops]).sort();
      assert.deepEqual(needs, dependenciesOf(GOV, id, { depth }).map((e) => [e.node.id, e.hops]).sort(), `${name}: depends on, depth ${depth}`);
      const feeds = KERNEL.walk(scene, at.get(id), 'feeds', depth).map((h) => [scene.N[h.i].id, h.hops]).sort();
      assert.deepEqual(feeds, dependentsOf(GOV, id, { depth }).map((e) => [e.node.id, e.hops]).sort(), `${name}: used by, depth ${depth}`);
    }
  }
  // A peering reaches the far network and stops there.
  const hub = at.get(idOf(GOV, 'vnet-hub'));
  const reached = KERNEL.walk(scene, at.get(idOf(GOV, 'vm-web-01')), 'needs', Infinity).map((h) => scene.N[h.i].n);
  assert.ok(reached.includes('vnet-prod'));
  assert.ok(scene.stop.includes('peering'));
  assert.ok(hub >= 0);
});

// ---- Every diagram type --------------------------------------------------------------

test('diagram types: each scene shows what it says, from the graph alone', () => {
  const ctx = ctxOf(GOV);
  const t = ctx.terms;
  const resolved = GOV.nodes.filter((n) => n.status === 'resolved').length;

  const overview = overviewScene(ctx);
  assert.equal(overview.stats.resources, resolved);
  assert.equal(overview.E.length, GOV.edges.length);
  assert.equal(overview.B.filter((b) => b.k === 'group').length, GOV.groups.length, 'empty groups are shown too');
  assert.equal(overview.B.filter((b) => b.k === 'account').length, 2);
  assert.equal(overview.B.filter((b) => b.k === 'container').length, 3);

  const hierarchy = hierarchyScene(ctx);
  assert.equal(hierarchy.N.length, 0, 'no resources are drawn');
  const prod = hierarchy.B.find((b) => b.l === 'Atlas Outfitters Production');
  assert.equal(prod.rc, GOV.nodes.filter((n) => n.status === 'resolved' && n.scope.account.startsWith('1111')).length);
  assert.match(prod.rows[0], /^1 role assignment here, 1 privileged$/);
  assert.match(prod.rows[1], /^1 inherited from above$/);
  assert.deepEqual(prod.x, [['Owner (privileged)', 'Megan Bowen (User)']]);
  const web = hierarchy.B.find((b) => b.l === 'rg-prod-web');
  assert.match(web.rows.join('|'), /1 role assignment here, 1 privileged\|2 inherited from above/);
  const data = hierarchy.B.find((b) => b.l === 'rg-prod-data');
  assert.match(data.rows.join('|'), /2 more on resources inside/);
  // Role assignments that were not read are never shown as none.
  const unread = hierarchyScene(ctxOf({ ...GOV, permissions: undefined }));
  assert.ok(unread.B.every((b) => b.rows.join(' ') === 'Role assignments: not read'));
  assert.match(unread.notes[0], /not read .* does not mean nobody has access/);

  const account = accountScene(ctx, '22222222-2222-2222-2222-222222222222');
  assert.equal(account.N.filter((n) => !n.cx).length, GOV.nodes.filter((n) => n.scope?.account?.startsWith('2222') && n.status === 'resolved').length);
  assert.ok(account.N.some((n) => n.cx && n.a === 'Atlas Outfitters Production'), 'what it links to elsewhere is shown as context');
  assert.ok(account.B.some((b) => b.k === 'context'));
  assert.match(account.title, new RegExp(`^${t.Account}: Atlas Outfitters Shared Services$`));

  const group = groupScene(ctx, GOV.groups.find((g) => g.name === 'rg-prod-web'));
  assert.equal(group.N.filter((n) => !n.cx).length, 12);
  assert.ok(group.N.filter((n) => n.cx).every((n) => n.g !== 'rg-prod-web'));

  const focus = idOf(GOV, 'vm-web-01');
  const one = resourceScene(ctx, focus, { depth: 1 });
  const two = resourceScene(ctx, focus, { depth: 2 });
  assert.equal(one.focus, focus);
  const direct = new Set(GOV.edges.filter((e) => e.from === focus || e.to === focus).flatMap((e) => [e.from, e.to]));
  assert.deepEqual(one.N.map((n) => n.id).sort(), [...direct].sort());
  assert.ok(two.N.length > one.N.length);
  assert.equal(resourceScene(ctx, 'azure:/nothing'), null);

  const network = networkScene(ctx, networkModel(GOV));
  const vnets = network.B.filter((b) => b.k === 'network');
  assert.deepEqual(vnets.map((b) => b.l).sort(), ['vnet-hub', 'vnet-prod']);
  assert.ok(vnets.every((b) => /^10\./.test(b.s)), 'a network shows its address space');
  assert.equal(network.B.filter((b) => b.k === 'subnet').length, GOV.nodes.filter((n) => /subnets$/.test(n.type)).length);
  const snetWeb = network.B.findIndex((b) => b.l === 'snet-web');
  assert.match(network.B[snetWeb].s, /^10\.1\.1\.0\/24 · guarded by nsg-web$/);
  assert.ok(network.N.filter((n) => n.b === snetWeb).some((n) => n.n === 'vm-web-01'), 'a virtual machine is drawn in the subnet of its interface');
  assert.ok(network.E.some((e) => e.k === 'peering' && network.N[e.f].rb && network.N[e.t].rb), 'a peering links the two network boxes');
  assert.match(network.sub, /configured connectivity, not verified reachability/);
  assert.equal(networkScene(ctx, { networks: [] }), null);

  const identity = identityScene(ctx);
  assert.equal(identity.E.length, GOV.permissions.length, 'one link per role assignment');
  assert.ok(identity.E.every((e) => e.k === 'role' && e.l));
  assert.equal(identity.E.filter((e) => e.pv).length, GOV.permissions.filter((p) => ['owner', 'contributor'].includes(p.role.toLowerCase())).length);
  assert.ok(identity.N.some((n) => n.ps && n.n === 'Megan Bowen' && n.t === 'User'));
  assert.ok(identity.N.some((n) => !n.ps && n.n === 'id-web'), 'a managed identity is the resource itself');
  assert.equal(identity.a, 'row');
  assert.equal(identityScene(ctxOf({ ...GOV, permissions: [] })), null);

  const security = securityScene(ctx);
  assert.ok(security.opts.ov.security);
  assert.ok([...ctx.markers.keys()].every((id) => security.N.some((n) => n.id === id)), 'every marked resource is on it');
  assert.ok(security.N.some((n) => n.t === 'Public IP address') && security.N.some((n) => n.t === 'Network security group') && security.N.some((n) => n.t === 'Private endpoint') && security.N.some((n) => n.t === 'Azure Firewall'));
  assert.ok(security.N.length < overview.N.length);

  const dependency = dependencyScene(ctx);
  assert.equal(dependency.E.length, GOV.edges.length);
  assert.ok(dependency.has.layers && dependency.N.some((n) => n.rk > 0));
  const dirOf = (k) => EXPLORER_DIRECTION[k] ?? EXPLORER_DIRECTION.default;
  for (const e of dependency.E) {
    const d = dirOf(e.k);
    if (d === 'both') continue;
    const [dependent, needed] = d === 'to-depends-on-from' ? [e.t, e.f] : [e.f, e.t];
    if ((dependency.N[needed].rk ?? 0) <= (dependency.N[dependent].rk ?? 0)) continue; // a cycle
    assert.ok((dependency.N[needed].rk ?? 0) > (dependency.N[dependent].rk ?? 0));
  }
  assert.ok(dependency.E.some((e) => e.i && e.w), 'an inferred link carries its reason');
  assert.ok(dependency.E.some((e) => !e.i && e.e), 'a reference link carries its field');

  const region = regionScene(ctx);
  assert.deepEqual(region.B.filter((b) => b.k === 'region').map((b) => b.l).sort(), [...new Set(GOV.nodes.filter((n) => n.status === 'resolved').map((n) => n.scope.region || 'No region'))].sort());
  assert.equal(region.stats.resources, resolved);
  const category = categoryScene(ctx);
  assert.equal(category.stats.resources, resolved);
  assert.ok(category.B.some((b) => b.k === 'type' && b.l === 'Virtual machine'));
});

test('applications: by tag value and by name pattern, across groups, nothing left out', () => {
  const ctx = ctxOf(GOV);
  const assign = assignByTag(GOV, 'OWNER'); // the tag name compares without case
  const { scene, apps, unassigned } = applicationsScene(ctx, assign, { by: 'the value of the tag "owner"', noneLabel: 'No "owner" tag' });
  const resolved = GOV.nodes.filter((n) => n.status === 'resolved');
  assert.equal(apps.reduce((s, a) => s + a.ids.length, 0) + unassigned, resolved.length, 'every resource is in an application or in the box for none');
  assert.ok(unassigned > 0);
  const none = scene.B.findIndex((b) => b.l === 'No "owner" tag');
  assert.equal(scene.N.filter((n) => n.b === none).length, unassigned);
  assert.deepEqual(apps.map((a) => a.name).sort(), [...new Set(resolved.map((n) => n.details?.tags?.owner).filter(Boolean))].sort());
  const webTeam = apps.find((a) => a.name === 'web-team');
  const groupsOf = new Set(webTeam.ids.map((id) => GOV.nodes.find((n) => n.id === id).scope.group));
  assert.ok(groupsOf.size > 1, 'an application spans resource groups');
  const one = applicationScene(ctx, webTeam, { id: 'application-web-team', by: 'the value of the tag "owner"' });
  assert.equal(one.N.filter((n) => !n.cx).length, webTeam.ids.length);
  const outside = one.N.filter((n) => n.cx);
  assert.ok(outside.length > 0 && outside.every((n) => !webTeam.ids.includes(n.id)), 'what it depends on outside the application is shown as context');
  assert.ok(one.E.every((e) => !one.N[e.f].cx || !one.N[e.t].cx), 'no link between two outside resources');
  assert.ok(one.B.some((b) => b.k === 'context'));

  // By name pattern: the first capture group names the application.
  const byName = assignByPattern(GOV, '^(?:vm|nic|pip|disk|lb|id|nsg)-(?:vm-)?([a-z]+)');
  assert.equal(byName.get(idOf(GOV, 'vm-web-01')), 'web');
  assert.equal(byName.get(idOf(GOV, 'nic-vm-web-01')), 'web');
  assert.equal(byName.get(idOf(GOV, 'vm-app-01')), 'app');
  assert.equal(byName.get(idOf(GOV, 'kv-prod-atlas')), null);
  assert.deepEqual(groupNamesByPattern(['WEB-01', 'api-02', 'x'], '^(web|api)-'), ['WEB', 'api', null], 'matching ignores case');
  assert.deepEqual(groupNamesByPattern(['shop-web-1', 'shop'], 'shop'), ['shop', 'shop'], 'without a capture group the match itself is the name');
});

test('name pattern: unsafe shapes are refused and a slow one is stopped', () => {
  for (const ok of ['^app-(\\w+)', '^(?:web|api)-([a-z0-9]+)-\\d+$', '[a-z]+-(prod|dev)', '^(\\w+?)-', '(a)?b', 'x{2,5}']) assert.deepEqual(checkPattern(ok), { ok: true }, ok);
  for (const [bad, why] of [
    ['', /empty/], ['a'.repeat(201), /longer than 200/], ['(unclosed', /not a valid regular expression/], ['[z-a]', /not a valid regular expression/],
    ['(a+)+$', /repeats a group/], ['(a*)*', /repeats a group/], ['(a|aa)+$', /repeats a group/], ['((a+)b)+', /repeats a group/], ['(?:[a-z]+-)+x', /repeats a group/], ['(a+){2,}', /repeats a group/],
    ['(\\w+)-\\1', /back-reference/], ['(?<n>a)\\k<n>', /back-reference/],
  ]) {
    const res = checkPattern(bad);
    assert.equal(res.ok, false, bad);
    assert.match(res.error, why);
    assert.throws(() => groupNamesByPattern(['aaaa'], bad), why);
  }
  assert.equal(checkPattern(7).ok, false);
  // A pattern the static check lets through is still bounded: long names are cut and the match has a time limit.
  const slow = `${'a*'.repeat(14)}c`;
  assert.equal(checkPattern(slow).ok, true);
  const started = performance.now();
  assert.throws(() => groupNamesByPattern(['a'.repeat(5000)], slow, { timeMs: 150 }), /took longer than 150 ms .* was stopped/);
  assert.ok(performance.now() - started < 5000, 'the match was interrupted');
  // The pattern cannot reach anything of this process.
  assert.deepEqual(groupNamesByPattern(['process', 'require'], '(process|require)'), ['process', 'require']);
  assert.equal(globalThis.source, undefined);
});

// ---- Templates -----------------------------------------------------------------------

test('diagram template: defaults, strict validation and safe colours', () => {
  const dflt = checkTemplate({ format: TEMPLATE_FORMAT });
  assert.equal(dflt.ok, true);
  assert.deepEqual(dflt.template, { ...DEFAULT_TEMPLATE, overlays: { ...DEFAULT_TEMPLATE.overlays }, colours: {}, limits: { ...DEFAULT_TEMPLATE.limits } });
  assert.deepEqual(DEFAULT_TEMPLATE.diagrams, DIAGRAM_TYPES);
  const documented = JSON.parse(read('examples/diagram-template.json'));
  assert.equal(checkTemplate(documented).ok, true, 'the documented example is valid');

  const good = checkTemplate({ format: TEMPLATE_FORMAT, title: ' Contoso estate ', diagrams: ['security', 'overview'], detail: 'full', overlays: { security: true, cost: true }, colours: { accent: '#FF8800', compute: '#1d4ed8' }, limits: { maxNodes: 250 }, depth: 3, description: 'for the review' });
  assert.equal(good.ok, true);
  assert.deepEqual(good.template.diagrams, ['overview', 'security'], 'kept in the documented order');
  assert.deepEqual([good.template.title, good.template.detail, good.template.depth, good.template.limits, good.template.overlays], ['Contoso estate', 'full', 3, { maxNodes: 250, perBox: 48 }, { security: true, change: true, cost: true, crossBoundary: false }]);
  assert.deepEqual(good.template.colours, { accent: '#ff8800', compute: '#1d4ed8' });

  const errors = (v) => { const r = checkTemplate(v); assert.equal(r.ok, false, JSON.stringify(v)); return r.errors.join('\n'); };
  assert.match(errors([]), /one JSON object/);
  assert.match(errors({}), /"format" must be/);
  assert.match(errors({ format: TEMPLATE_FORMAT, colour: {} }), /Unknown entry "colour"/);
  assert.match(errors({ format: TEMPLATE_FORMAT, diagrams: ['overview', 'everything'] }), /Unknown diagram type "everything"/);
  assert.match(errors({ format: TEMPLATE_FORMAT, diagrams: [] }), /must list one or more/);
  assert.match(errors({ format: TEMPLATE_FORMAT, detail: 'max' }), /"detail" must be one of/);
  assert.match(errors({ format: TEMPLATE_FORMAT, overlays: { security: 'yes' } }), /must be true or false/);
  assert.match(errors({ format: TEMPLATE_FORMAT, overlays: { heat: true } }), /Unknown overlay "heat"/);
  assert.match(errors({ format: TEMPLATE_FORMAT, limits: { maxNodes: 100000 } }), /from 20 to 2000/);
  assert.match(errors({ format: TEMPLATE_FORMAT, limits: { perBox: 2.5 } }), /whole number/);
  assert.match(errors({ format: TEMPLATE_FORMAT, depth: 0 }), /from 1 to 6/);
  assert.match(errors({ format: TEMPLATE_FORMAT, title: 'x'.repeat(121) }), /1 to 120 characters/);
  assert.match(errors({ format: TEMPLATE_FORMAT, title: 'a\u0000b' }), /control characters/);
  for (const colour of ['red', '#fff', '#12345g', 'url(http://evil.example/x)', '#ffffff; background: url(x)', 'expression(alert(1))', '#1234567', 7, null, '</style><script>alert(1)</script>']) {
    assert.match(errors({ format: TEMPLATE_FORMAT, colours: { accent: colour } }), /six-digit hex value/, String(colour));
  }
  assert.match(errors({ format: TEMPLATE_FORMAT, colours: { background: '#ffffff' } }), /Unknown colour "background"/);
  // Every problem is reported at once.
  assert.equal(checkTemplate({ format: 'x', detail: 'y', depth: 99 }).errors.length, 3);

  // Colours and the title reach the page; an unchecked colour handed to the page is ignored.
  const scene = overviewScene(ctxOf(GOV));
  const html = atlasPage({ scene, file: 'a.html', colours: { ...good.template.colours, storage: 'red; } body { display: none', network: '#00ff00;x' }, heading: `${good.template.title}: ${scene.title}` });
  assert.match(html, /--accent: #ff8800; --c-compute: #1d4ed8;/);
  assert.doesNotMatch(html, /display: none \}|#00ff00;x/);
  assert.match(html, /<title>Contoso estate: Environment overview<\/title>/);
});

// ---- The page ------------------------------------------------------------------------

const HOSTILE = '</script><script>alert("x")</script><img src=x onerror=alert(1)> &amp; "q" \'s\' <!-- ]]>';

function hostileGraph() {
  const inv = JSON.parse(read('test/fixtures/two-groups-inventory.json'));
  const first = inv.resources[0];
  first.name = HOSTILE;
  first.tags = { [`k${HOSTILE}`]: HOSTILE, owner: `team ${HOSTILE}` };
  for (const r of inv.resources.slice(1)) r.tags = { ...(r.tags ?? {}), owner: 'ordinary' };
  return normalizeAzureInventory(JSON.stringify(inv), { sourcePath: `hostile ${HOSTILE}.json` });
}

test('page: hostile names and tags never appear as markup, and the embedded data cannot end its element', () => {
  const graph = hostileGraph();
  // A name is the last segment of an ID, so it starts after the last "/".
  const hostile = graph.nodes.find((n) => n.name.includes('<img src=x onerror=alert(1)>'));
  assert.ok(hostile, 'the hostile name reached the graph');
  const ctx = ctxOf(graph, { headline: new Map([[hostile.id, HOSTILE]]), facts: new Map([[hostile.id, [[HOSTILE, HOSTILE]]]]), detailsHref: () => 'javascript:alert(1)', diagramHref: () => 'groups/x.html' });
  const assign = assignByTag(graph, 'owner');
  const { scene: apps, apps: list } = applicationsScene(ctx, assign, { by: `the value of the tag "${HOSTILE}"`, noneLabel: `No "${HOSTILE}" tag` });
  const scenes = [overviewScene(ctx, { title: `Overview ${HOSTILE}` }), dependencyScene(ctx), regionScene(ctx), categoryScene(ctx), apps, applicationScene(ctx, list.find((a) => a.name.includes('team')), { id: 'application-x', by: HOSTILE }), groupScene(ctx, graph.groups.find((g) => g.members.includes(hostile.id)))];
  for (const scene of scenes) {
    const html = atlasPage({ scene, file: 'atlas-x.html', generator: `gen ${HOSTILE}`, backLink: { href: 'index.html', label: `Back ${HOSTILE}` }, nav: [{ href: 'atlas-x.html', label: `Nav ${HOSTILE}`, group: HOSTILE }, { href: 'javascript:alert(1)', label: 'bad' }, { href: '//evil.example/x.html', label: 'bad' }, { href: '/etc/passwd', label: 'bad' }] });
    const { json, data } = sceneIn(html);
    assert.ok(!json.includes('<'), `${scene.id}: the embedded JSON holds no "<"`);
    assert.ok(!json.includes('>') && !json.includes('&'), `${scene.id}: nor ">" or "&"`);
    assert.ok(data.N.some((n) => n.n === hostile.name && Object.values(n.tg).some((t) => t.includes(HOSTILE))), `${scene.id}: the name round-trips exactly`);
    const outside = html.replace(json, '');
    assert.ok(!outside.includes('<img src=x'), `${scene.id}: no hostile element`);
    assert.ok(!outside.includes('alert("x")') && !outside.includes('<script>alert'), `${scene.id}: no hostile script outside the data`);
    assert.equal((html.match(/<script/g) ?? []).length, 2, `${scene.id}: exactly the data element and the page script`);
    assert.equal((html.match(/<\/script>/g) ?? []).length, 2);
    assert.ok(!/href="javascript:|href="\/\/|href="\/etc/.test(html), `${scene.id}: unsafe links are dropped`);
    assert.ok(html.includes('&lt;/script&gt;&lt;script&gt;'), `${scene.id}: the hostile text is escaped where it is written as HTML`);
  }
  assert.equal(embedJson({ a: '</script><!-- & \u2028' }), '{"a":"\\u003c/script\\u003e\\u003c!-- \\u0026 \\u2028"}');
  // The script writes values as text: it never builds markup from them.
  const client = atlasClient.toString();
  assert.doesNotMatch(client, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|setAttribute\('on/);
  assert.doesNotMatch(client, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|navigator\.serviceWorker/);
  assert.match(client, /safeHref/);
});

test('page: content security policy, no network references, offline and labelled', () => {
  const ctx = ctxOf(GOV);
  const scenes = [overviewScene(ctx), hierarchyScene(ctx), accountScene(ctx, '11111111-1111-1111-1111-111111111111'), networkScene(ctx, networkModel(GOV)), identityScene(ctx), securityScene(ctx), dependencyScene(ctx), crossBoundaryScene(ctx), regionScene(ctx), categoryScene(ctx), resourceScene(ctx, idOf(GOV, 'vm-web-01'))];
  for (const scene of scenes) {
    const html = atlasPage({ scene, file: `atlas-${scene.id}.html`, generator: 'SpartanAtlas test', iconDataUri: 'data:image/png;base64,AAAA', nav: scenes.map((s) => ({ href: `atlas-${s.kind}.html`, label: s.title })) });
    assert.match(html, /^<!DOCTYPE html>\n<html lang="en">/);
    assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${ATLAS_CSP}">`), `${scene.id}: CSP`);
    // The one script that runs is named by its SHA-256: no 'unsafe-inline' for scripts, so an injected script or an inline handler cannot run.
    const run = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(run.length, 1, `${scene.id}: one script that runs`);
    assert.equal([...html.matchAll(/<script\b/g)].length, 2, `${scene.id}: that script and the data block`);
    assert.equal(ATLAS_CSP, `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(run[0][1], 'utf8').digest('base64')}'; img-src data:`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${scene.id}: no inline event handler`);
    assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<style>') && html.indexOf('Content-Security-Policy') < html.indexOf('<script'), 'the policy comes before any style or script');
    assert.deepEqual(networkReferences(html), [], `${scene.id}: no network reference`);
    assert.doesNotMatch(html, /@import|url\((?!#)|<link(?! rel="icon" type="image\/png" href="data:)|<iframe|<object|<embed|src="(?!data:)/, `${scene.id}: nothing loaded from elsewhere`);
    assert.doesNotMatch(html, /white-space:\s*nowrap/);
    assert.ok(html.includes(POTENTIAL_WORDING), 'the potential-exposure wording is exact');
    assert.match(html, /<noscript>/);
    assert.match(html, /@media print/);
    assert.match(html, /prefers-color-scheme: dark/);
    for (const id of ['d-overview', 'd-standard', 'd-full', 'o-security', 'o-change', 'o-cost', 'o-cross', 'z-in', 'z-out', 'z-fit', 'z-full', 'b-open', 'b-close', 'l-save', 'l-load', 'l-reset', 'l-file', 'q', 'f-cat', 'f-type', 'f-acc', 'f-grp', 'f-reg', 'f-tag', 'f-sev', 'results', 'status']) assert.ok(html.includes(`id="${id}"`), `${scene.id}: control ${id}`);
    assert.match(html, /role="toolbar" aria-label="Diagram controls"/);
    assert.match(html, /role="status" aria-live="polite"/);
    const { data } = sceneIn(html);
    assert.equal(data.id, scene.id);
    assert.match(data.scope, /^[0-9a-f]{16}$/);
    assert.deepEqual(data.terms, { Account: 'Subscription', Group: 'Resource group', Accounts: 'Subscriptions', Groups: 'Resource groups' });
  }
  // The saved working layout is keyed by diagram and scope: two scopes never share one.
  const other = overviewScene(ctxOf({ ...GOV, sources: [{ ...GOV.sources[0], scope: { subscriptionId: '33333333-3333-3333-3333-333333333333' } }] }));
  assert.notEqual(other.scope, scenes[0].scope);
  assert.notEqual(scenes[0].scope, scenes[3].scope);
});

test('render writes every diagram type, lists them on the index page and honours the options', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-atlas-'));
  try {
    const inventory = JSON.parse(read('examples/azure-governance/inventory.json'));
    const groupPages = GOV.groups.filter((g) => g.members.length).map((g) => ({ group: g, slug: g.name }));
    const base = { graph: GOV, inventory, dir, ctx: cliCtx, headline: new Map(), facts: new Map(), detailsHref: () => 'details.html', diagramHref: () => null, groupDir: dir, groupPages, groupDetailsHref: () => 'details.html', ...rules(GOV) };
    const out = writeAtlasDiagrams({ ...base, values: { compare: join(ROOT, 'examples/azure-governance/baseline.json'), 'app-tag': 'owner', resource: 'vm-web-01', depth: '1' } });
    const files = readdirSync(dir).sort();
    for (const f of ['atlas-overview.html', 'atlas-hierarchy.html', 'atlas-account-atlas-outfitters-production.html', 'atlas-account-atlas-outfitters-shared-services.html', 'atlas-network.html', 'atlas-identity.html', 'atlas-security.html', 'atlas-dependency.html', 'atlas-cross-boundary.html', 'atlas-by-region.html', 'atlas-by-category.html', 'atlas-applications.html', 'atlas-app-web-team.html', 'atlas-resource.html', 'rg-prod-web.atlas.html']) assert.ok(files.includes(f), `wrote ${f}`);
    assert.equal(out.cards.length, files.filter((f) => f.startsWith('atlas-')).length);
    assert.equal(out.groupHref.size, groupPages.length);
    assert.match(out.lines[0], /^atlas diagrams: \d+ and 6 resource group views written in \d+ ms/);
    assert.ok(out.lines.some((l) => /^change overlay: 3 added, 4 modified, 3 removed since baseline\.json$/.test(l)));
    assert.ok(out.lines.some((l) => /^applications: 5 by tag "owner", 6 resources in none$/.test(l)));
    for (const f of files) {
      const html = readFileSync(join(dir, f), 'utf8');
      assert.ok(html.includes(ATLAS_CSP), `${f}: CSP`);
      assert.deepEqual(networkReferences(html), [], `${f}: no network reference`);
      const { data } = sceneIn(html);
      assert.ok(data.has.change || data.N.length === 0, `${f}: the comparison reaches every diagram that draws resources`);
    }
    // Every page links to the others by file name only, in the same folder.
    const overview = readFileSync(join(dir, 'atlas-overview.html'), 'utf8');
    for (const c of out.cards) assert.ok(overview.includes(`<a href="${c.href}"`), `menu links ${c.href}`);
    assert.ok(out.cards.every((c) => /^[a-z0-9.-]+\.html$/.test(c.href)), 'file names come from slugs');
    assert.equal(sceneIn(readFileSync(join(dir, 'atlas-resource.html'), 'utf8')).data.focus, idOf(GOV, 'vm-web-01'));
    assert.match(sceneIn(overview).data.costNote, /cost/i, 'the cost overlay says what kind of cost it shows');

    // The index page has a Diagrams section and keeps the cards it had.
    const zero = { resources: 1, links: 0, crossGroupLinks: 0, unresolved: 0, inferred: 0 };
    const index = indexPage({ title: 'T', subtitle: 'S', groups: [{ name: 'rg-prod-web', href: 'groups/rg-prod-web.html', detailsHref: 'groups/rg-prod-web.details.html', atlasHref: 'groups/rg-prod-web.atlas.html', counts: zero }], totals: { resources: 1, links: 0, groups: 1 }, generator: 'g', pages: [{ href: 'explore.html', label: 'Explore', text: 'x' }], diagrams: out.cards });
    assert.match(index, /<h2 id="diagrams-h">Diagrams<\/h2>/);
    assert.ok(index.includes('<a href="explore.html"><strong>Explore</strong>'));
    for (const c of out.cards) assert.ok(index.includes(`<a href="${c.href}"><strong>`), `index card ${c.href}`);
    assert.match(index, /<a href="groups\/rg-prod-web\.atlas\.html" aria-label="Atlas view of rg-prod-web">Atlas view<\/a>/);
    assert.doesNotMatch(indexPage({ title: 'T', subtitle: 'S', groups: [], totals: { resources: 0, links: 0, groups: 0 }, generator: 'g' }), /Diagrams<\/h2>/);

    // A template narrows what is written; a layout file is applied to its diagram.
    const dir2 = join(dir, 'second'); const template = join(dir, 'template.json'); const layout = join(dir, 'net.layout.json');
    writeFileSync(template, JSON.stringify({ format: TEMPLATE_FORMAT, title: 'Review', diagrams: ['network', 'security'], detail: 'full', colours: { accent: '#ff8800' }, overlays: { security: true } }));
    const vm = idOf(GOV, 'vm-web-01');
    writeFileSync(layout, JSON.stringify({ format: LAYOUT_FORMAT, diagram: 'network', positions: { [vm]: { x: 300, y: 200 }, 'azure:/gone': { x: 1, y: 1 } }, known: [vm] }));
    const stray = join(dir, 'stray.layout.json');
    writeFileSync(stray, JSON.stringify({ format: LAYOUT_FORMAT, diagram: 'identity', positions: {} }));
    rmSync(dir2, { recursive: true, force: true });
    mkdirSync(dir2);
    const narrowed = writeAtlasDiagrams({ ...base, dir: dir2, groupPages: [], values: { 'diagram-template': template, layout: [layout, stray] } });
    assert.deepEqual(readdirSync(dir2).sort(), ['atlas-network.html', 'atlas-security.html']);
    const net = readFileSync(join(dir2, 'atlas-network.html'), 'utf8');
    assert.match(net, /<title>Review: Network architecture<\/title>/);
    assert.match(net, /--accent: #ff8800;/);
    const { data } = sceneIn(net);
    assert.deepEqual(data.layout.pos, { [vm]: [300, 200] });
    assert.equal(data.opts.detail, 'full');
    assert.equal(data.opts.ov.security, true);
    assert.equal(data.layoutNote.droppedCount, 1);
    assert.ok(data.N.filter((n) => n.nw).length === data.layoutNote.added && data.layoutNote.added > 5);
    assert.ok(narrowed.lines.some((l) => /^layout net\.layout\.json applied to atlas-network\.html: 1 position kept, 1 dropped \(no longer in the diagram\): azure:\/gone, \d+ resources new since it was saved$/.test(l)));
    assert.ok(narrowed.lines.some((l) => /^layout stray\.layout\.json was not applied: this render writes no diagram named "identity"$/.test(l)));

    // Bad options stop the run with a message that says what is wrong.
    const hostile = join(dir, 'hostile.layout.json');
    writeFileSync(hostile, JSON.stringify({ format: LAYOUT_FORMAT, diagram: 'network', positions: { [vm]: { x: 'left', y: 0 } } }));
    assert.throws(() => writeAtlasDiagrams({ ...base, dir: dir2, groupPages: [], values: { layout: [hostile] } }), /hostile\.layout\.json: Every position needs a numeric x and y/);
    writeFileSync(hostile, '{"format":"something else"}');
    assert.throws(() => readDiagramOptions({ layout: [hostile] }, throwing), /is not a SpartanAtlas layout file/);
    assert.throws(() => readDiagramOptions({ layout: [join(dir, 'missing.json')] }, throwing), /Layout file not found/);
    writeFileSync(template, JSON.stringify({ format: TEMPLATE_FORMAT, colours: { accent: 'red' }, diagrams: ['nope'] }));
    assert.throws(() => readDiagramOptions({ 'diagram-template': template }, throwing), /not a valid diagram template[\s\S]*Unknown diagram type "nope"[\s\S]*six-digit hex/);
    assert.throws(() => readDiagramOptions({ detail: 'huge' }, throwing), /--detail must be one of/);
    assert.throws(() => readDiagramOptions({ 'app-pattern': '(a+)+' }, throwing), /--app-pattern: .*repeats a group/);
    assert.throws(() => readDiagramOptions({ 'app-tag': 'a', 'app-pattern': 'b' }, throwing), /not both/);
    assert.throws(() => readDiagramOptions({ 'app-tag': '  ' }, throwing), /--app-tag needs the name of a tag/);
    assert.throws(() => readDiagramOptions({ depth: '0' }, throwing), /--depth must be a whole number from 1 to 6/);
    assert.throws(() => readDiagramOptions({ compare: join(dir, 'nope.json') }, throwing), /Inventory to compare with not found/);
    assert.equal(readDiagramOptions({}, throwing).depth, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Scale ---------------------------------------------------------------------------

test('scale: 10,000 resources stay within the time and size limits', () => {
  const inv = largeInventory();
  const text = JSON.stringify(inv);
  const graph = normalizeAzureInventory(text, { sourcePath: 'scale.json' });
  const resolved = graph.nodes.filter((n) => n.status === 'resolved').length;
  assert.ok(resolved >= 10000, `the fixture has ${resolved} resources`);
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-atlas-scale-'));
  const timings = {};
  try {
    let t = performance.now();
    const out = writeAtlasDiagrams({ graph, inventory: inv, dir, ctx: cliCtx, values: { 'app-tag': 'app' }, headline: new Map(), facts: new Map(), detailsHref: () => 'details.html', diagramHref: () => null, ...rules(graph) });
    timings.allPagesMs = Math.round(performance.now() - t);
    assert.ok(timings.allPagesMs < 60000, `all atlas pages in ${timings.allPagesMs} ms`);
    assert.ok(out.cards.length >= 6 + 4 + 40, `every type that applies, each account and each application: ${out.cards.length} pages`);
    timings.files = out.cards.map((c) => c.href).filter((h) => !/atlas-(app|account)-/.test(h)).join(' ');

    t = performance.now();
    const scene = overviewScene(ctxOf(graph));
    timings.overviewSceneMs = Math.round(performance.now() - t);
    assert.equal(scene.stats.resources, resolved);
    assert.equal(scene.opts.detail, 'overview', 'closed by default');

    t = performance.now();
    const first = firstLayout(scene);
    timings.firstLayoutMs = Math.round(performance.now() - t);
    assert.ok(timings.firstLayoutMs < 3000, `first layout in ${timings.firstLayoutMs} ms`);
    assert.equal(first.nodes.length, 0, 'nothing but closed boxes is drawn on opening');
    assert.equal(first.boxes.filter((b) => b.col).length, graph.groups.length);
    assert.ok(first.links.length <= 1500);

    // Opening everything is the worst case for the page: still bounded by the size guard.
    const open = Object.fromEntries(scene.B.map((b) => [b.id, false]));
    t = performance.now();
    const all = KERNEL.layout(scene, stateOf(scene, { detail: 'full', collapsed: open }));
    timings.openAllLayoutMs = Math.round(performance.now() - t);
    assert.ok(timings.openAllLayoutMs < 3000, `open-all layout in ${timings.openAllLayoutMs} ms`);
    assert.equal(all.nodes.length, scene.opts.maxNodes, 'never more than the limit at once');
    assert.ok(all.budgetHit && all.links.length <= 1500);

    t = performance.now();
    const hits = KERNEL.walk(scene, scene.N.findIndex((n) => n.n === 'vnet-1-1'), 'feeds', Infinity);
    timings.impactWalkMs = Math.round(performance.now() - t);
    assert.ok(hits.length > 50 && timings.impactWalkMs < 2000, `${hits.length} resources reached in ${timings.impactWalkMs} ms`);

    const sizes = readdirSync(dir).map((f) => [f, readFileSync(join(dir, f)).length]);
    timings.largestPageMb = Math.round(Math.max(...sizes.map((s) => s[1])) / 104857.6) / 10;
    timings.totalMb = Math.round(sizes.reduce((s, x) => s + x[1], 0) / 104857.6) / 10;
    timings.pages = sizes.length;
    assert.ok(timings.largestPageMb < 12, `largest page ${timings.largestPageMb} MB`);
    const page = readFileSync(join(dir, 'atlas-overview.html'), 'utf8');
    t = performance.now();
    const { data } = sceneIn(page);
    timings.parseMs = Math.round(performance.now() - t);
    assert.equal(data.N.length, scene.N.length);
    assert.ok(timings.parseMs < 3000);
    console.log(`atlas scale (${resolved} resources, ${graph.edges.length} links, ${graph.groups.length} groups): ${JSON.stringify(timings)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('child records: folded into the resource they belong to, never a loose box, at any size', () => {
  // The governance sample plus child records the way a provider adapter marks them.
  const graph = structuredClone(GOV);
  const owner = graph.nodes.find((n) => n.status === 'resolved' && graph.groups.some((g) => g.members.includes(n.id)));
  const group = graph.groups.find((g) => g.members.includes(owner.id));
  const child = (name, extra = {}) => ({ ...structuredClone(owner), id: `azure:/0-records/${name}`, name, type: `${owner.type}/records`, typeLabel: 'Record', details: { childRecord: true, detailTable: 'fictionalrecords', childOf: owner.id, ...extra } });
  const many = 5000;
  for (let i = 0; i < many; i++) {
    // Listed before the owner, with an id that sorts before the owner's: order must not matter.
    const n = child(`record-${String(i).padStart(4, '0')}`);
    graph.nodes.unshift(n);
    graph.edges.push({ from: n.id, to: owner.id, kind: 'parent', derivation: 'reference', evidence: [{ field: 'id' }] });
  }
  // One whose owner was not read: it has nowhere to be folded into.
  const orphan = child('record-orphan', { childOf: undefined });
  graph.nodes.unshift(orphan);
  // A chain of two: a record of a record goes to the same resource. Listed child first.
  const mid = child('record-mid'); const leaf = child('record-leaf', { childOf: mid.id });
  graph.nodes.unshift(leaf, mid);
  // A circle, and a chain that ends nowhere: neither can be placed.
  const loopA = child('record-loop-a', { childOf: 'azure:/0-records/record-loop-b' }); const loopB = child('record-loop-b', { childOf: loopA.id });
  const lost = child('record-lost', { childOf: orphan.id });
  graph.nodes.unshift(loopA, loopB, lost);
  const unplaced = [orphan, loopA, loopB, lost].map((n) => n.id);
  const ctx = ctxOf(graph);
  const account = String(owner.scope.account).toLowerCase();
  const scenes = [overviewScene(ctx), hierarchyScene(ctx), accountScene(ctx, account), groupScene(ctx, group), regionScene(ctx), categoryScene(ctx), dependencyScene(ctx), securityScene(ctx), crossBoundaryScene(ctx)];
  let drawnSomewhere = 0;
  for (const D of scenes) {
    const at = D.N.findIndex((n) => n.id === owner.id);
    const kids = D.N.filter((n) => n.ty === `${owner.type}/records`);
    assert.ok(!D.N.some((n) => unplaced.includes(n.id)), `${D.id}: a child record without an owner, or in a circle, is not drawn`);
    if (at < 0) { assert.equal(kids.length, 0, `${D.id}: no child record without the resource it belongs to`); continue; }
    assert.equal(kids.length, many + 2, `${D.id}: every child record of a drawn owner is there, the chain of two included`);
    assert.equal(D.stats.childRecords, many + 2);
    // The scenes that take every node count the ones they could not place; a scene of one account or group never asks for them.
    if (['overview', 'by-region', 'by-category'].includes(D.id)) {
      assert.equal(D.stats.childRecordsNotDrawn, unplaced.length, `${D.id}: those not drawn are counted`);
      assert.match(D.notes.join('\n'), /4 child records are not drawn: the resource they belong to is not in this diagram\./);
    }
    assert.equal(D.stats.resources, D.N.filter((n) => n.s && !n.ps && n.ch !== 'r' && n.ty !== `${owner.type}/records`).length, `${D.id}: child records are not counted as resources`);
    drawnSomewhere += kids.length;
    for (const k of kids) { assert.equal(k.fo, at, `${D.id}: folded into its owner`); assert.equal(k.b, D.N[at].b, `${D.id}: in its owner's box`); }
    // No box exists only for child records.
    const used = new Set(D.N.filter((n) => n.fo === undefined).map((n) => n.b));
    for (const k of kids) assert.ok(used.has(k.b));
    // At the standard level they are counted on the owner and take no room; the size guard does not count them.
    const L = KERNEL.layout(D, stateOf(D, { detail: 'standard' }));
    const without = KERNEL.layout(sceneWithout(D, `${owner.type}/records`), stateOf(D, { detail: 'standard' }));
    assert.equal(L.nodes.filter((p) => p).length, without.nodes.filter((p) => p).length, `${D.id}: no card more than without the child records`);
  }
  assert.ok(drawnSomewhere >= many, 'the child records are in the scenes that draw their owner');
  // Group counts stay resource counts.
  const before = overviewScene(ctxOf(GOV)); const after = overviewScene(ctx);
  assert.deepEqual(after.B.map((b) => b.rc), before.B.map((b) => b.rc));
  // The diagram about a child record itself still draws it.
  const one = graph.nodes.find((n) => n.name === 'record-0000');
  const R = resourceScene(ctx, one.id, { depth: 1 });
  assert.ok(R.N.some((n) => n.id === one.id && n.fo === undefined));
  // The order of the nodes changes nothing: the same graph reversed gives the same scenes.
  const reversed = { ...graph, nodes: [...graph.nodes].reverse() };
  assert.deepEqual(groupScene(ctxOf(reversed), group), groupScene(ctx, group));
  assert.deepEqual(overviewScene(ctxOf(reversed)), overviewScene(ctx));
});

/** The same scene without the nodes of one type (and without their links), re-indexed. */
function sceneWithout(D, type) {
  const keep = D.N.map((n) => n.ty !== type);
  const at = []; let k = 0;
  for (let i = 0; i < D.N.length; i++) at[i] = keep[i] ? k++ : -1;
  return { ...D, N: D.N.filter((_, i) => keep[i]).map((n) => (n.fo === undefined ? n : { ...n, fo: at[n.fo] })), E: D.E.filter((e) => keep[e.f] && keep[e.t]).map((e) => ({ ...e, f: at[e.f], t: at[e.t] })) };
}

test('content security policy: scripts are allowed by hash, never by unsafe-inline', () => {
  const h = (body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
  // Data blocks are not scripts; every script that would run is named once, in page order.
  const page = '<script type="application/json" id="d">{"a":1}</script><script>one()</script><script id="x">two()</script><script type="module">three()</script><script>one()</script><SCRIPT TYPE="text/javascript">four()</SCRIPT>';
  assert.deepEqual(inlineScriptHashes(page), [h('one()'), h('two()'), h('three()'), h('four()')]);
  assert.equal(scriptSrcOf('<p>no script</p>'), "script-src 'none'");
  assert.throws(() => inlineScriptHashes('<script src="x.js"></script>'), /must not load a script/);
  // The explorer page.
  const html = explorerPage({ graph: GOV, title: 'Explorer', relationText: rules(GOV).relationText ?? {}, direction: EXPLORER_DIRECTION, nonTransitive: NON_TRANSITIVE, profile: profileOf(GOV) });
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)[1];
  const run = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(run.length, 1);
  assert.equal(policy, `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src ${h(run[0][1])}`);
  assert.ok(!html.includes('spartanatlas-script-hash'));
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i);
});
