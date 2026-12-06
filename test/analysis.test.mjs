// Dependency tracing, search and the executive summary (src/analysis).
// Every name, ID and address here is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAPH_FORMAT, validateGraph } from '../src/graph/graph.mjs';
import { normalizeAzureInventory, RELATIONSHIP_TEXT } from '../src/providers/azure/normalize.mjs';
import {
  DEPENDENCY_DIRECTION, DEFAULT_DEPENDENCY_DIRECTION, NON_TRANSITIVE_KINDS, dependencyDirection, buildIndex, findNodes,
  dependenciesOf, dependentsOf, blastRadius, crossBoundaryLinks, tracePath, accountName,
} from '../src/analysis/trace.mjs';
import { searchResources, parseTagFilter } from '../src/analysis/search.mjs';
import { summarize, topN, PRIVILEGED_ROLES, BROAD_SCOPE_KINDS } from '../src/analysis/summary.mjs';
import * as checks from '../src/providers/azure/checks.mjs';
import { providerProfile } from '../src/providers/registry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (name, file = 'inventory.json') => normalizeAzureInventory(readFileSync(join(ROOT, 'examples', name, file), 'utf8'), { sourcePath: `examples/${name}/${file}` });
const GOV = load('azure-governance');
const id = (graph, name) => {
  const hits = findNodes(graph, name);
  assert.equal(hits.length, 1, `"${name}" names one resource`);
  return hits[0].id;
};
const names = (entries) => entries.map((e) => e.node.name);

// A small provider-neutral graph: nodes 'a'..., links [from, to, kind, inferred?].
function synthetic(nodeNames, links, { unresolved = [], groupOf = () => 'g1', accountOf = () => 'acct-1' } = {}) {
  const nid = (n) => `test:/${n}`;
  const evidence = [{ source: 'src-1', field: 'id' }];
  const graph = {
    format: GRAPH_FORMAT,
    sources: [{ id: 'src-1', provider: 'test' }],
    nodes: nodeNames.map((n) => ({
      id: nid(n), provider: 'test', nativeId: `/${n}`, type: 'test/thing', typeLabel: 'Thing', category: 'other', name: n,
      status: unresolved.includes(n) ? 'unresolved' : 'resolved', scope: { account: accountOf(n), group: groupOf(n), region: 'here' },
      details: {}, evidence: unresolved.includes(n) ? [] : evidence,
    })),
    edges: links.map(([from, to, kind = 'uses', inferred = false]) => ({
      id: `${nid(from)}|${kind}|${nid(to)}`, from: nid(from), to: nid(to), kind, derivation: inferred ? 'inferred' : 'reference', evidence,
      ...(inferred ? { reason: 'test' } : {}),
    })),
    groups: [],
  };
  assert.deepEqual(validateGraph(graph), []);
  return { graph, nid };
}

// ---- Dependency direction --------------------------------------------------------

test('every relationship kind has a considered dependency direction', () => {
  const allowed = ['from-depends-on-to', 'to-depends-on-from', 'both', 'none'];
  for (const kind of Object.keys(RELATIONSHIP_TEXT)) {
    assert.ok(Object.hasOwn(DEPENDENCY_DIRECTION, kind), `DEPENDENCY_DIRECTION covers "${kind}"`);
  }
  for (const [kind, dir] of Object.entries(DEPENDENCY_DIRECTION)) {
    assert.ok(allowed.includes(dir), `${kind}: ${dir}`);
    assert.ok(Object.hasOwn(RELATIONSHIP_TEXT, kind), `"${kind}" is a relationship the adapter produces`);
  }
  assert.equal(DEPENDENCY_DIRECTION['network-interface'], 'from-depends-on-to');
  assert.equal(DEPENDENCY_DIRECTION.contains, 'to-depends-on-from');
  assert.equal(DEPENDENCY_DIRECTION.peering, 'both');
  assert.equal(DEPENDENCY_DIRECTION['snapshot-source'], 'none');
  assert.equal(dependencyDirection('something-new'), DEFAULT_DEPENDENCY_DIRECTION);
  assert.equal(dependencyDirection('constructor'), DEFAULT_DEPENDENCY_DIRECTION, 'inherited names are not kinds');
  assert.deepEqual(NON_TRANSITIVE_KINDS, ['peering', 'dns-link']);
});

// ---- Finding resources -------------------------------------------------------------

test('findNodes: scoped ID, native ID, name, then substring', () => {
  const vm = GOV.nodes.find((n) => n.name === 'vm-web-01');
  assert.deepEqual(findNodes(GOV, vm.id), [vm]);
  assert.deepEqual(findNodes(GOV, vm.nativeId), [vm], 'native ID as Azure writes it');
  assert.deepEqual(findNodes(GOV, vm.nativeId.toUpperCase()), [vm], 'native IDs ignore case');
  assert.deepEqual(findNodes(GOV, vm.id.toUpperCase().replace('AZURE:', 'azure:')), [vm]);
  assert.deepEqual(findNodes(GOV, 'VM-WEB-01'), [vm], 'exact name ignores case');
  assert.deepEqual(findNodes(GOV, '  vm-web-01 '), [vm]);
  // An exact name wins over the names that merely contain it.
  assert.deepEqual(findNodes(GOV, 'vm-web-01').map((n) => n.name), ['vm-web-01']);
  // An ambiguous substring returns every match, sorted, for the caller to report.
  assert.deepEqual(findNodes(GOV, 'vm-web').map((n) => n.name), ['disk-vm-web-01-os', 'disk-vm-web-02-os', 'nic-vm-web-01', 'nic-vm-web-02', 'pip-vm-web-01', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(findNodes(GOV, 'legacy'), []);
  assert.deepEqual(findNodes(GOV, 'microsoft.keyvault').map((n) => n.name), ['kv-prod-atlas'], 'falls back to a substring of the native ID');
  assert.deepEqual(findNodes(GOV, ''), []);
  assert.deepEqual(findNodes(GOV, undefined), []);
});

// ---- Dependencies on the governance sample -------------------------------------------

test('what a virtual machine needs', () => {
  const deps = dependenciesOf(GOV, id(GOV, 'vm-web-01'));
  assert.deepEqual(deps.filter((e) => e.hops === 1).map((e) => e.node.name), ['disk-vm-web-01-os', 'id-web', 'nic-vm-web-01']);
  assert.deepEqual(deps.filter((e) => e.hops === 2).map((e) => e.node.name), ['kv-prod-atlas', 'lb-web', 'pip-vm-web-01', 'snet-web', 'stprodatlasdata']);
  const by = new Map(deps.map((e) => [e.node.name, e]));
  // The firewall is only reached through the route's next hop, which was inferred.
  assert.equal(by.get('afw-hub').hops, 4);
  assert.equal(by.get('afw-hub').basis, 'inferred');
  assert.deepEqual(by.get('afw-hub').path.map((s) => s.kind), ['network-interface', 'subnet', 'route-table', 'next-hop']);
  assert.equal(by.get('afw-hub').path[3].derivation, 'inferred');
  assert.ok(by.get('afw-hub').path[3].reason);
  assert.equal(by.get('vnet-prod').basis, 'configuration');
  // Each step says which end depends on which, whatever way the link is written.
  const contains = by.get('vnet-prod').path.at(-1);
  assert.equal(contains.kind, 'contains');
  assert.equal(contains.from, contains.dependency, 'the virtual network is the link\'s source and the dependency');
  assert.equal(contains.to, contains.dependent);
  // Nothing depends on a virtual machine here.
  assert.deepEqual(dependentsOf(GOV, id(GOV, 'vm-web-01')), []);
  assert.deepEqual(names(dependenciesOf(GOV, id(GOV, 'vm-web-01'), { depth: 1 })), ['disk-vm-web-01-os', 'id-web', 'nic-vm-web-01']);
  assert.deepEqual(dependenciesOf(GOV, 'azure:/nothing'), []);
});

test('blast radius: direct, indirect, grouped, and how each was reached', () => {
  const lb = blastRadius(GOV, id(GOV, 'lb-web'));
  assert.equal(lb.node.name, 'lb-web');
  assert.deepEqual(names(lb.direct), ['nic-vm-web-01', 'nic-vm-web-02']);
  assert.deepEqual(names(lb.indirect), ['vm-web-01', 'vm-web-02']);
  assert.equal(lb.total, 4);
  assert.deepEqual([lb.confirmed, lb.inferred, lb.inferredHops, lb.unresolved.length], [4, 0, 0, 0]);
  assert.deepEqual(lb.byGroup.map((g) => [g.name, g.accountName, g.count]), [['rg-prod-web', 'Atlas Outfitters Production', 4]]);
  assert.deepEqual(lb.byAccount.map((a) => [a.account, a.name, a.count]), [['11111111-1111-1111-1111-111111111111', 'Atlas Outfitters Production', 4]]);
  const vm = lb.indirect[0];
  assert.deepEqual([vm.hops, vm.basis, vm.inferred, vm.throughUnresolved], [2, 'configuration', false, false]);
  assert.deepEqual(vm.path.map((s) => s.kind), ['backend-pool', 'network-interface']);
  assert.deepEqual(lb.paths[vm.node.id], vm.path);
  assert.equal(vm.path[1].dependent, vm.node.id);

  // The key vault: the identity that holds a role on it, and the machines that run as it.
  const kv = blastRadius(GOV, id(GOV, 'kv-prod-atlas'));
  assert.deepEqual(names(kv.direct), ['id-web', 'pe-kv-prod-atlas', 'snet-app']);
  assert.deepEqual(names(kv.indirect), ['nic-vm-app-01', 'vm-web-01', 'vm-web-02', 'vm-app-01']);
  assert.deepEqual(kv.byGroup.map((g) => `${g.name}:${g.count}`), ['rg-prod-web:3', 'rg-prod-app:2', 'rg-prod-data:1', 'rg-prod-network:1']);

  // Through an inferred link: everything is marked inferred, and the link is listed.
  const afw = blastRadius(GOV, id(GOV, 'afw-hub'));
  assert.deepEqual(names(afw.direct), ['rt-prod']);
  assert.equal(afw.direct[0].basis, 'inferred');
  assert.deepEqual([afw.total, afw.confirmed, afw.inferred, afw.inferredHops], [10, 0, 10, 1]);
  assert.deepEqual(afw.inferredEdges.map((s) => s.kind), ['next-hop']);

  assert.deepEqual(names(blastRadius(GOV, id(GOV, 'nsg-web'), { depth: 1 }).direct), ['snet-web']);
  assert.deepEqual(blastRadius(GOV, id(GOV, 'nsg-web'), { depth: 1 }).indirect, []);
  assert.equal(blastRadius(GOV, 'azure:/nothing'), null);
});

test('a peering or DNS link affects the far end but is not followed past it', () => {
  const prod = blastRadius(GOV, id(GOV, 'vnet-prod'));
  assert.ok(names(prod.direct).includes('vnet-hub'), 'the peered network is affected');
  const all = names([...prod.direct, ...prod.indirect]);
  for (const hubOnly of ['AzureFirewallSubnet', 'GatewaySubnet', 'snet-shared', 'afw-hub', 'vgw-hub', 'cn-headquarters']) {
    assert.equal(all.includes(hubOnly), false, `${hubOnly} lives in the hub and keeps working`);
  }
  assert.deepEqual(names(prod.direct), ['link-prod', 'snet-app', 'snet-data', 'snet-web', 'vnet-hub']);
  const zone = blastRadius(GOV, id(GOV, 'privatelink.blob.core.windows.net'));
  assert.deepEqual(names(zone.direct), ['link-hub', 'link-prod']);
  assert.deepEqual(names(zone.indirect), ['vnet-hub', 'vnet-prod']);
  // b is only reached through the peering, so d (which needs b) is not listed...
  const links = [['a', 'b', 'peering'], ['c', 'a'], ['d', 'b']];
  const first = synthetic(['a', 'b', 'c', 'd'], links);
  assert.deepEqual(names(blastRadius(first.graph, first.nid('a')).direct), ['b', 'c']);
  assert.deepEqual(names(blastRadius(first.graph, first.nid('a')).indirect), []);
  // ...but when b also needs c by an ordinary link, what needs b is affected after all.
  const second = synthetic(['a', 'b', 'c', 'd'], [...links, ['b', 'c']]);
  assert.deepEqual(names(blastRadius(second.graph, second.nid('a')).indirect), ['d']);
  assert.equal(blastRadius(second.graph, second.nid('a')).indirect[0].hops, 3);
  assert.equal(blastRadius(second.graph, second.nid('a')).direct.find((e) => e.node.name === 'b').hops, 1, 'b keeps its shortest distance');
});

test('links that cross a resource group or a subscription', () => {
  const cross = crossBoundaryLinks(GOV);
  assert.equal(cross.crossGroup.length, 14);
  assert.deepEqual(cross.crossAccount.map((l) => `${l.from.name} ${l.kind} ${l.to.name}`).sort(), [
    'dcr-prod workspace law-atlas',
    'link-prod dns-link vnet-prod',
    'rt-prod next-hop afw-hub',
    'vnet-hub peering vnet-prod',
    'vnet-prod peering vnet-hub',
  ]);
  for (const l of cross.crossAccount) assert.ok(cross.crossGroup.includes(l), 'a cross-account link is also cross-group');
  const dcr = cross.crossAccount.find((l) => l.from.name === 'dcr-prod');
  assert.deepEqual([dcr.from.group, dcr.from.accountName, dcr.to.group, dcr.to.accountName, dcr.resolved, dcr.derivation],
    ['rg-prod-data', 'Atlas Outfitters Production', 'rg-hub-monitor', 'Atlas Outfitters Shared Services', true, 'reference']);
  assert.deepEqual(cross.unresolved, { crossGroup: [], crossAccount: [] });
  // A link to something outside the inventory is counted apart.
  const small = crossBoundaryLinks(load('azure-vm-subnet'));
  assert.deepEqual([small.crossGroup.length, small.crossAccount.length, small.unresolved.crossGroup.length], [0, 0, 1]);
  assert.equal(small.unresolved.crossGroup[0].resolved, false);
  assert.equal(accountName(GOV, '22222222-2222-2222-2222-222222222222'), 'Atlas Outfitters Shared Services');
  assert.equal(accountName(GOV, 'unknown-account'), 'unknown-account');
  assert.equal(accountName(GOV, null), null);
});

test('tracePath finds the shortest chain, whatever way the links point', () => {
  const p = tracePath(GOV, id(GOV, 'vm-web-01'), id(GOV, 'afw-hub'));
  assert.deepEqual(p.nodes.map((n) => n.name), ['vm-web-01', 'nic-vm-web-01', 'snet-web', 'rt-prod', 'afw-hub']);
  assert.deepEqual([p.hops, p.inferred, p.throughUnresolved], [4, true, false]);
  assert.deepEqual(p.steps.map((s) => [s.kind, s.forward]), [['network-interface', true], ['subnet', true], ['route-table', true], ['next-hop', true]]);
  const back = tracePath(GOV, id(GOV, 'afw-hub'), id(GOV, 'vm-web-01'));
  assert.deepEqual(back.nodes.map((n) => n.name), ['afw-hub', 'rt-prod', 'snet-web', 'nic-vm-web-01', 'vm-web-01']);
  assert.deepEqual(back.steps.map((s) => s.forward), [false, false, false, false]);
  const self = tracePath(GOV, id(GOV, 'afw-hub'), id(GOV, 'afw-hub'));
  assert.deepEqual([self.hops, self.steps, self.nodes.length], [0, [], 1]);
  assert.equal(tracePath(GOV, id(GOV, 'vm-web-01'), id(GOV, 'nsg-unused')), null, 'nothing links to the unused group');
  assert.equal(tracePath(GOV, id(GOV, 'vm-web-01'), 'azure:/nothing'), null);
});

// ---- Edge cases ----------------------------------------------------------------------

test('cycles end, and each resource is reported once at its shortest distance', () => {
  const { graph, nid } = synthetic(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'a'], ['d', 'c']]);
  const deps = dependenciesOf(graph, nid('a'));
  assert.deepEqual(deps.map((e) => [e.node.name, e.hops]), [['b', 1], ['c', 2]]);
  assert.deepEqual(dependentsOf(graph, nid('a')).map((e) => [e.node.name, e.hops]), [['c', 1], ['d', 1], ['b', 2]]);
  const blast = blastRadius(graph, nid('c'));
  assert.deepEqual([names(blast.direct), names(blast.indirect)], [['b', 'd'], ['a']]);
  assert.equal(Object.keys(blast.paths).includes(nid('c')), false, 'the resource itself is not in its own blast radius');
  assert.deepEqual(tracePath(graph, nid('b'), nid('d')).hops, 2);
});

test('a path with only stated links wins over an equally short inferred one', () => {
  const { graph, nid } = synthetic(['a', 'm1', 'm2', 'z'], [['m1', 'a', 'uses', true], ['m2', 'a'], ['z', 'm1'], ['z', 'm2']]);
  const z = blastRadius(graph, nid('a')).indirect.find((e) => e.node.name === 'z');
  assert.equal(z.basis, 'configuration');
  assert.deepEqual(z.path.map((s) => s.dependency), [nid('a'), nid('m2')]);
  // Same graph listed in another order gives the same answer.
  const flipped = { ...graph, edges: [...graph.edges].reverse(), nodes: [...graph.nodes].reverse() };
  assert.deepEqual(blastRadius(flipped, nid('a')).paths, blastRadius(graph, nid('a')).paths);
});

test('unresolved resources are reported apart and taint what lies beyond them', () => {
  const { graph, nid } = synthetic(['base', 'ghost', 'user', 'direct'], [['ghost', 'base'], ['user', 'ghost'], ['direct', 'base']], { unresolved: ['ghost'] });
  const blast = blastRadius(graph, nid('base'));
  assert.deepEqual(names(blast.direct), ['direct']);
  assert.deepEqual(names(blast.unresolved), ['ghost']);
  assert.deepEqual(names(blast.indirect), ['user']);
  assert.deepEqual([blast.indirect[0].throughUnresolved, blast.indirect[0].basis], [true, 'inferred']);
  assert.equal(blast.unresolved[0].throughUnresolved, false, 'the reference itself was stated by a field');
  assert.deepEqual([blast.total, blast.confirmed, blast.inferred], [2, 1, 1]);
  assert.equal(tracePath(graph, nid('base'), nid('user')).throughUnresolved, true);
  // The real sample with an unresolved reference.
  const small = load('azure-vm-subnet');
  const ghost = small.nodes.find((n) => n.status === 'unresolved');
  for (const n of small.nodes) assert.ok(blastRadius(small, n.id));
  assert.ok(dependentsOf(small, ghost.id).length >= 1);
});

test("'none' links relate two resources without making either depend on the other", () => {
  const { graph, nid } = synthetic(['snap', 'disk'], [['snap', 'disk', 'snapshot-source']]);
  assert.deepEqual(dependenciesOf(graph, nid('snap')), []);
  assert.deepEqual(dependentsOf(graph, nid('disk')), []);
  assert.equal(tracePath(graph, nid('snap'), nid('disk')).hops, 1, 'the link is still a link');
});

test('an empty graph, and a graph without the optional sections', () => {
  const empty = { format: GRAPH_FORMAT, sources: [], nodes: [], edges: [], groups: [] };
  assert.deepEqual(validateGraph(empty), []);
  assert.deepEqual(findNodes(empty, 'x'), []);
  assert.deepEqual(dependenciesOf(empty, 'x'), []);
  assert.equal(blastRadius(empty, 'x'), null);
  assert.deepEqual(crossBoundaryLinks(empty), { crossGroup: [], crossAccount: [], unresolved: { crossGroup: [], crossAccount: [] } });
  assert.deepEqual(searchResources(empty, { text: 'x', hasFindings: true }), []);
  const s = summarize(empty);
  assert.deepEqual(s.resources, { total: 0, count: 0, resolved: 0, unresolved: 0 }); // E1: `count` = resources, not counting child records
  assert.deepEqual(s.findings.bySeverity, { high: 0, medium: 0, low: 0, info: 0 });
  assert.deepEqual([s.findings.total, s.permissions.total, s.discovery.policy, s.discovery.security], [0, 0, null, null]);
  assert.equal(s.discovery.sections.find((x) => x.name === 'resources').status, 'not-requested');

  const { graph, nid } = synthetic(['a', 'b'], [['a', 'b']]);
  assert.equal(graph.containers, undefined);
  assert.deepEqual(names(blastRadius(graph, nid('b')).direct), ['a']);
  assert.deepEqual(blastRadius(graph, nid('b')).byAccount, [{ account: 'acct-1', name: 'acct-1', count: 1, nodes: [nid('a')] }]);
  const plain = summarize(graph);
  assert.deepEqual([plain.resources.resolved, plain.links.reference, plain.containers.accounts, plain.byAccount[0].name], [2, 1, 1, 'acct-1']);
  assert.deepEqual(searchResources(graph, { hasFindings: false }).map((n) => n.name), ['a', 'b']);
});

test('the index is built once per graph', () => {
  assert.equal(buildIndex(GOV), buildIndex(GOV));
  const index = buildIndex(GOV);
  assert.equal(index.nodes.size, GOV.nodes.length);
  assert.equal(index.edges.size, GOV.edges.length);
  const vm = id(GOV, 'vm-web-01');
  assert.deepEqual(index.dependsOn.get(vm).map((x) => index.nodes.get(x.other).name).sort(), ['disk-vm-web-01-os', 'id-web', 'nic-vm-web-01']);
  assert.equal(index.groupOf.get(vm).name, 'rg-prod-web');
});

test('tracing stays fast on a graph of 5,000 resources', () => {
  // 50 networks of 100 resources each: network <- subnets <- interfaces <- machines,
  // every network peered with the next, plus a ring of plain links to make cycles.
  const nodeNames = [];
  const links = [];
  for (let v = 0; v < 50; v++) {
    nodeNames.push(`vnet${v}`);
    links.push([`vnet${v}`, `vnet${(v + 1) % 50}`, 'peering']);
    for (let s = 0; s < 3; s++) {
      nodeNames.push(`v${v}s${s}`);
      links.push([`vnet${v}`, `v${v}s${s}`, 'contains']);
      for (let k = 0; k < 16; k++) {
        const nic = `v${v}s${s}n${k}`; const vm = `v${v}s${s}m${k}`;
        nodeNames.push(nic, vm);
        links.push([nic, `v${v}s${s}`, 'subnet'], [vm, nic, 'network-interface']);
      }
    }
  }
  assert.equal(nodeNames.length, 5000);
  for (let i = 0; i < 400; i++) links.push([`v${i % 50}s0m${i % 16}`, `v${(i * 7 + 3) % 50}s1n${(i * 5) % 16}`, 'uses']);
  // A chain 300 links deep.
  for (let i = 0; i < 300; i++) { nodeNames.push(`chain${i}`); if (i) links.push([`chain${i}`, `chain${i - 1}`, 'uses']); }
  const { graph, nid } = synthetic(nodeNames, links, { groupOf: (n) => n.slice(0, 4), accountOf: (n) => (n.length % 2 ? 'acct-1' : 'acct-2') });

  const started = performance.now();
  const blast = blastRadius(graph, nid('vnet0'));
  assert.ok(blast.total >= 99);
  assert.equal(blastRadius(graph, nid('chain0')).total, 299);
  assert.equal(blastRadius(graph, nid('chain0')).indirect.at(-1).hops, 299);
  let touched = 0;
  for (const n of graph.nodes) { touched += blastRadius(graph, n.id, { depth: 2 }).total; touched += dependenciesOf(graph, n.id, { depth: 3 }).length; }
  assert.ok(touched > 5000);
  assert.ok(tracePath(graph, nid('v0s0m0'), nid('v49s2m15')));
  crossBoundaryLinks(graph);
  summarize(graph);
  searchResources(graph, { text: 's1', type: 'thing', region: 'here' });
  const took = performance.now() - started;
  assert.ok(took < 15000, `took ${Math.round(took)} ms`);
});

// ---- Search --------------------------------------------------------------------------

test('parseTagFilter reads name=value and bare names', () => {
  assert.deepEqual(parseTagFilter(['env=prod', 'owner']), { env: 'prod', owner: true });
  assert.deepEqual(parseTagFilter('env=prod, owner ,'), { env: 'prod', owner: true });
  assert.deepEqual(parseTagFilter(['note=a=b', 'empty=', '=x', '']), { note: 'a=b', empty: '' });
  assert.deepEqual(parseTagFilter(undefined), {});
});

test('searchResources: every criterion must match', () => {
  const find = (criteria) => searchResources(GOV, criteria).map((n) => n.name);
  assert.equal(searchResources(GOV).length, GOV.nodes.length, 'no criteria: everything');
  assert.deepEqual(find({ text: 'VM-WEB-0', type: 'Virtual machine' }), ['vm-web-01', 'vm-web-02']);
  assert.deepEqual(find({ type: 'virtual machine' }), ['vm-app-01', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(find({ type: 'microsoft.compute/virtualmachines' }), ['vm-app-01', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(find({ type: 'virtualMachines' }), ['vm-app-01', 'vm-web-01', 'vm-web-02']);
  // An exact label does not drag in longer labels; a partial one matches them all.
  assert.deepEqual(find({ type: 'Virtual network' }), ['vnet-hub', 'vnet-prod']);
  assert.deepEqual(find({ type: 'virtual net' }), ['vgw-hub', 'vnet-hub', 'vnet-prod']);
  assert.deepEqual(find({ type: ['Key vault', 'Storage account'] }), ['kv-prod-atlas', 'stprodatlasdata']);
  assert.deepEqual(find({ category: 'compute' }), ['vm-app-01', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(find({ category: ['identity', 'data'] }), ['id-web', 'orders', 'sql-prod-atlas']);
  assert.deepEqual(find({ text: 'web-platform-team' }), ['vm-web-02'], 'text matches tag values');
  assert.deepEqual(find({ text: 'microsoft.sql' }), ['orders', 'sql-prod-atlas'], 'text matches the native ID');
  assert.deepEqual(find({ text: 'managed identity' }), ['id-web'], 'text matches the type label');
  // Tags: names and values ignore case; a bare name only needs the tag to exist.
  assert.deepEqual(find({ tags: { owner: 'app-team' } }), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.deepEqual(find({ tags: parseTagFilter(['OWNER=Web-Team', 'env']), category: 'compute' }), ['vm-web-01']);
  assert.deepEqual(find({ tags: { env: 'shared' }, type: 'Public IP address' }), ['pip-afw-hub', 'pip-vpn-hub']);
  assert.deepEqual(find({ tags: { nosuchtag: true } }), []);
  // Group and account by name or by ID.
  const dataGroup = ['dcr-prod', 'kv-prod-atlas', 'orders', 'pe-kv-prod-atlas', 'pe-stprodatlasdata', 'sql-prod-atlas', 'stprodatlasdata'];
  assert.deepEqual(find({ group: 'RG-PROD-DATA' }), dataGroup);
  assert.deepEqual(find({ group: '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prod-data' }), dataGroup);
  assert.deepEqual(find({ group: 'azure:/subscriptions/11111111-1111-1111-1111-111111111111/resourcegroups/rg-prod-data' }), dataGroup);
  assert.deepEqual(find({ group: ['rg-hub-monitor', 'rg-prod-app'], type: 'virtual machine' }), ['vm-app-01']);
  const shared = searchResources(GOV, { account: 'Atlas Outfitters Shared Services' });
  assert.equal(shared.length, 15);
  assert.deepEqual(searchResources(GOV, { account: '22222222-2222-2222-2222-222222222222' }), shared);
  assert.deepEqual(searchResources(GOV, { account: '/subscriptions/22222222-2222-2222-2222-222222222222' }), shared);
  assert.deepEqual(find({ account: 'Atlas Outfitters Shared Services', text: 'pip' }), ['pip-afw-hub', 'pip-vpn-hub']);
  assert.deepEqual(find({ region: 'global' }), ['link-hub', 'link-prod', 'privatelink.blob.core.windows.net']);
  // Findings.
  assert.deepEqual(find({ severity: 'high' }), ['nsg-web', 'sql-prod-atlas', 'stprodatlasdata']);
  assert.deepEqual(find({ severity: ['high', 'info'], category: 'security' }), ['nsg-unused', 'nsg-web']);
  assert.deepEqual(find({ hasFindings: true, group: 'rg-prod-data' }), ['sql-prod-atlas', 'stprodatlasdata']);
  assert.equal(searchResources(GOV, { hasFindings: true }).length + searchResources(GOV, { hasFindings: false }).length, GOV.nodes.length);
  assert.deepEqual(find({ status: 'unresolved' }), []);
  assert.equal(searchResources(load('azure-vm-subnet'), { status: 'unresolved' }).length, 1);
  assert.deepEqual(find({ text: 'vm', type: 'Storage account' }), []);
});

// ---- Summary -------------------------------------------------------------------------

test('summarize: the governance sample in numbers', () => {
  const s = summarize(GOV);
  assert.deepEqual(s.source, { provider: 'azure', path: 'examples/azure-governance/inventory.json', retrievedAt: '2026-12-05T00:00:00Z' });
  // E1: `count` is the number every command states (resources, not counting child records); `resolved` also holds the child records.
  assert.deepEqual(s.resources, { total: 46, count: 46, resolved: 46, unresolved: 0 });
  assert.deepEqual(s.links, { total: 49, reference: 45, inferred: 4, toUnresolved: 0, crossGroup: 14, crossAccount: 5, crossGroupUnresolved: 0, crossAccountUnresolved: 0 });
  assert.deepEqual(s.byCategory.slice(0, 3), [{ category: 'network', count: 25 }, { category: 'security', count: 6 }, { category: 'storage', count: 5 }]);
  assert.equal(s.byCategory.reduce((sum, r) => sum + r.count, 0), 46);
  assert.deepEqual(s.byType[0], { type: 'microsoft.network/virtualnetworks/subnets', label: 'Subnet', category: 'network', count: 6 });
  assert.deepEqual(s.byRegion, [{ region: 'westus3', count: 43 }, { region: 'global', count: 3 }]);
  assert.deepEqual(s.byAccount, [
    { id: '11111111-1111-1111-1111-111111111111', name: 'Atlas Outfitters Production', count: 31 },
    { id: '22222222-2222-2222-2222-222222222222', name: 'Atlas Outfitters Shared Services', count: 15 },
  ]);
  assert.deepEqual(s.byGroup.map((g) => `${g.name}:${g.count}`), ['rg-hub-network:14', 'rg-prod-web:12', 'rg-prod-network:9', 'rg-prod-data:7', 'rg-prod-app:3', 'rg-hub-monitor:1', 'rg-prod-sandbox:0']);
  assert.equal(s.byGroup[0].accountName, 'Atlas Outfitters Shared Services');
  assert.deepEqual(s.containers, { managementGroups: 3, accounts: 2, groups: 7, emptyGroups: 1, emptyGroupNames: ['rg-prod-sandbox'] });

  assert.equal(s.findings.total, 23);
  assert.deepEqual(s.findings.bySeverity, { high: 4, medium: 11, low: 4, info: 4 });
  assert.deepEqual(s.findings.bySource, [{ source: 'spartanatlas', count: 12 }, { source: 'azure-advisor', count: 4 }, { source: 'defender-for-cloud', count: 4 }, { source: 'azure-policy', count: 3 }]);
  assert.deepEqual(s.findings.byKind, [{ kind: 'exposure', count: 6 }, { kind: 'unused', count: 5 }, { kind: 'recommendation', count: 4 }, { kind: 'security', count: 4 }, { kind: 'compliance', count: 3 }, { kind: 'permission', count: 1 }]);
  assert.deepEqual(s.findings.byCertainty, { reported: 11, potential: 12 });
  assert.deepEqual([s.findings.resourcesAffected, s.findings.withoutResource], [8, 2]);
  assert.deepEqual(s.findings.topResources.map((r) => [r.name, r.count, r.highest]), [
    ['stprodatlasdata', 5, 'high'], ['sql-prod-atlas', 4, 'high'], ['nsg-web', 3, 'high'], ['vm-web-01', 3, 'medium'],
    ['pip-unused', 2, 'medium'], ['disk-old-data', 2, 'low'], ['nic-orphan', 1, 'info'], ['nsg-unused', 1, 'info'],
  ]);
  assert.deepEqual(s.findings.topResources[0].bySeverity, { high: 2, medium: 3, low: 0, info: 0 });
  assert.equal(summarize(GOV, { top: 3 }).findings.topResources.length, 3);

  assert.deepEqual([s.permissions.total, s.permissions.principals, s.permissions.privilegedBroad], [7, 5, 1]);
  assert.deepEqual(s.permissions.byRole[0], { role: 'Reader', count: 3 });
  assert.deepEqual(s.permissions.byPrincipalType, [{ principalType: 'ServicePrincipal', count: 4 }, { principalType: 'Group', count: 2 }, { principalType: 'User', count: 1 }]);
  assert.deepEqual(s.permissions.byScopeKind, [{ scopeKind: 'account', count: 2 }, { scopeKind: 'group', count: 2 }, { scopeKind: 'resource', count: 2 }, { scopeKind: 'management-group', count: 1 }]);
  // The same definition of "privileged at a broad scope" as the permission check.
  assert.equal(s.permissions.privilegedBroad, GOV.findings.filter((f) => f.kind === 'permission' && f.source === 'spartanatlas').length);
  assert.deepEqual(PRIVILEGED_ROLES, checks.PRIVILEGED_ROLES);
  assert.deepEqual(BROAD_SCOPE_KINDS, checks.BROAD_SCOPE_KINDS);

  assert.equal(s.discovery.complete, true);
  assert.deepEqual(s.discovery.missing, []);
  assert.deepEqual(s.discovery.sections.map((x) => [x.name, x.status, x.count]), [['resources', 'ok', 40], ['containers', 'ok', 12], ['advisor', 'ok', 4], ['policy', 'ok', 3], ['security', 'ok', 4], ['roleAssignments', 'ok', 7], ['principals', 'ok', 2], ['policyAssignments', 'ok', 3], ['policyDefinitions', 'ok', 3], ['policyExemptions', 'ok', 3], ['secureScores', 'ok', 1], ['defenderPlans', 'ok', 5], ['roleDefinitions', 'ok', 5], ['locks', 'ok', 3], ['cost', 'ok', 28]]);
  // The sample carries display names for two principals (-PrincipalNames), its own opt-in part.
  assert.equal(s.discovery.sections.find((x) => x.name === 'principals').label, 'Principal names');
  assert.equal(s.discovery.sections[0].text, 'Read (40).');
  assert.deepEqual(s.discovery.policy, { compliant: 61, nonCompliant: 3, exempt: 1, other: 0, total: 65, compliantPercent: 93.8 });
  assert.deepEqual(s.discovery.security, { healthy: 44, unhealthy: 4, notApplicable: 9, total: 57, healthyPercent: 91.7 });
});

test('summarize says what discovery could not read, in plain words', () => {
  const { graph } = synthetic(['a'], []);
  graph.discovery = {
    sections: {
      resources: { status: 'ok', count: 1 },
      advisor: { status: 'empty' },
      policy: { status: 'denied', message: 'The account cannot read policy states. Ask for the Reader role on the scope.' },
      security: { status: 'unavailable', message: 'Defender for Cloud returned no assessments.' },
      roleAssignments: { status: 'error', message: 'The request timed out.' },
      costs: { status: 'mystery' },
    },
    summaries: { policy: null, security: { healthy: 0, unhealthy: 0, notApplicable: 2 } },
  };
  // The sections above are Azure's, on a graph whose provider ('test') has no profile:
  // an unknown provider gets neutral wording, so the Azure profile is named here.
  const d = summarize(graph, { profile: providerProfile('azure') }).discovery;
  const row = (name) => d.sections.find((x) => x.name === name);
  assert.deepEqual(d.sections.map((x) => `${x.name}:${x.status}:${x.complete}`), [
    'resources:ok:true', 'containers:not-requested:false', 'advisor:empty:true', 'policy:denied:false',
    'security:unavailable:false', 'roleAssignments:error:false', 'costs:not-requested:false',
  ]);
  assert.equal(row('advisor').text, 'Read. Nothing was returned.');
  assert.equal(row('policy').text, 'Not read: access was denied. The account cannot read policy states. Ask for the Reader role on the scope. No policy compliance results are included.');
  assert.equal(row('security').text, 'Not available for this scope. Defender for Cloud returned no assessments. No Defender for Cloud assessments are included.');
  assert.equal(row('roleAssignments').text, 'Not read: the request failed. The request timed out. Who has access is not shown, and no permission checks were run.');
  assert.match(row('containers').text, /^Not requested in this discovery run\./);
  assert.equal(row('costs').label, 'costs');
  assert.deepEqual(d.missing.map((x) => x.name), ['containers', 'policy', 'security', 'roleAssignments', 'costs']);
  assert.equal(d.complete, false);
  assert.equal(d.policy, null);
  assert.deepEqual(d.security, { healthy: 0, unhealthy: 0, notApplicable: 2, total: 2, healthyPercent: null });
  // An inventory written before `sections` existed: the resources were plainly read.
  const old = summarize(load('azure-enterprise'));
  assert.deepEqual(old.discovery.sections.filter((x) => x.complete).map((x) => x.name), ['resources']);
  assert.deepEqual([old.resources.resolved, old.links.crossGroup, old.links.crossAccount, old.containers.accounts, old.containers.groups], [148, 33, 0, 1, 16]);
});

test('topN keeps the largest rows and can fold the rest into one', () => {
  const rows = [{ label: 'a', count: 5 }, { label: 'b', count: 3 }, { label: 'c', count: 2 }, { label: 'd', count: 1 }];
  assert.deepEqual(topN(rows, 2), [{ label: 'a', count: 5 }, { label: 'b', count: 3 }]);
  assert.deepEqual(topN(rows, 2, { other: true }), [{ label: 'a', count: 5 }, { label: 'b', count: 3 }, { label: 'Other', count: 3, other: true, rows: 2 }]);
  assert.deepEqual(topN(rows, 10, { other: true }), rows);
  assert.notEqual(topN(rows, 10), rows, 'a copy, not the same array');
  assert.deepEqual(topN(undefined, 3), []);
});

test('the samples can be traced end to end without surprises', () => {
  for (const name of ['azure-enterprise', 'azure-subscription', 'azure-vm-subnet']) {
    const graph = load(name);
    const resolved = graph.nodes.filter((n) => n.status === 'resolved').length;
    for (const n of graph.nodes) {
      const blast = blastRadius(graph, n.id);
      assert.ok(blast.total < resolved, `${name}: ${n.name} does not affect everything`);
      assert.equal(blast.direct.length + blast.indirect.length, blast.total);
      assert.equal(blast.confirmed + blast.inferred, blast.total);
      for (const e of [...blast.direct, ...blast.indirect, ...blast.unresolved]) {
        assert.equal(e.path.length, e.hops);
        assert.equal(e.path.at(-1).dependent, e.node.id);
        assert.equal(e.path[0].dependency, n.id);
      }
      dependenciesOf(graph, n.id);
    }
    const s = summarize(graph);
    assert.equal(s.resources.total, graph.nodes.length);
    assert.equal(s.byType.reduce((sum, r) => sum + r.count, 0), s.resources.resolved);
  }
});
