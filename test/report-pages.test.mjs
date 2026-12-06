// The pieces behind the reports, the explorer and the index page, called directly:
// narrowing and splitting a graph, the shared report shell, the summary, governance,
// change and audit reports, the network topology page, the explorer page and the
// index page. Only fictional data is used (examples/ and inventories built here).
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory, RELATIONSHIP_TEXT } from '../src/providers/azure/normalize.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { subgraph, hasTags, selectGraph } from '../src/graph/filter.mjs';
import { splitByGroup, emptyGroups, groupOfNode, groupSlug } from '../src/graph/split.mjs';
import { esc, plural, table, bars, section, coverageRows, reportShell, scopeText, certaintyText, severityBadge } from '../src/report/shell.mjs';
import { summaryReport, governanceReport, changeReport, auditReport } from '../src/report/pages.mjs';
import { networkModel, networkPage } from '../src/report/network-page.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { redact, redactText, SECRET_MARK } from '../src/report/facts.mjs';
import { indexPage } from '../src/render/index-page.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { crossBoundaryLinks, DEPENDENCY_DIRECTION, DEFAULT_DEPENDENCY_DIRECTION } from '../src/analysis/trace.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const ICON = 'data:image/png;base64,iVBORw0KGgo=';
const SAMPLES = ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise', 'azure-governance'];
const SUB_PROD = '11111111-1111-1111-1111-111111111111';
const SUB_HUB = '22222222-2222-2222-2222-222222222222';

function load(path) {
  const text = readFileSync(join(ROOT, path), 'utf8');
  return fromInventory(JSON.parse(text), path);
}
/** Normalize an inventory object the way the command line does: from its JSON text. */
function fromInventory(inventory, path = 'memory/inventory.json') {
  const text = JSON.stringify(inventory, null, 2);
  return { graph: normalizeAzureInventory(text, { sourcePath: path }), inventory };
}
const gov = () => load('examples/azure-governance/inventory.json');
const baseline = () => load('examples/azure-governance/baseline.json');
const sample = (name) => load(`examples/${name}/inventory.json`);
const names = (nodes) => nodes.map((n) => n.name).sort();
const node = (graph, name) => { const hits = graph.nodes.filter((n) => n.name === name); assert.equal(hits.length, 1, `one node named ${name}`); return hits[0]; };
const text = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const sectionOf = (html, heading) => {
  const at = html.search(new RegExp(`<h2[^>]*>${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(at >= 0, `the report has a "${heading}" section`);
  return html.slice(at, html.indexOf('</section>', at));
};
const rowsOf = (html) => html.match(/<tr>[\s\S]*?<\/tr>/g) ?? [];
const explorerData = (html) => {
  const m = html.match(/<script type="application\/json" id="atlas-data">([\s\S]*?)<\/script>/);
  assert.ok(m, 'the explorer embeds its data as JSON');
  return { raw: m[1], data: JSON.parse(m[1]) };
};
/** The policy every generated page carries: nothing may be loaded from anywhere; only inline styles, data: images and (explorer only) its inline script. */
function assertCsp(html, name) {
  const metas = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/g) ?? [];
  assert.equal(metas.length, 1, `${name} has one Content-Security-Policy`);
  const policy = metas[0].match(/content="([^"]*)"/)[1].split(';').map((d) => d.trim()).filter(Boolean).sort();
  const hasScript = /<script\b(?![^>]*type="application\/json")/.test(html);
  // A page may allow its one script by hash instead of 'unsafe-inline' (the network page's search box):
  // stricter, and the hash must be that of the script that is in the page.
  const hashed = policy.find((d) => /^script-src 'sha256-[A-Za-z0-9+/=]+'$/.test(d));
  if (hashed) {
    // A data block (type application/json) is not a script: it never runs and needs no hash.
    const scripts = [...html.matchAll(/<script\b(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1, `${name}: a hash allows one script`);
    assert.equal(hashed, `script-src 'sha256-${createHash('sha256').update(scripts[0][1], 'utf8').digest('base64')}'`, `${name}: the hash is that of the script in the page`);
    assert.deepEqual(policy.filter((d) => d !== hashed), ["default-src 'none'", 'img-src data:', "style-src 'unsafe-inline'"], `${name}: policy`);
  } else assert.deepEqual(policy, ["default-src 'none'", 'img-src data:', ...(hasScript ? ["script-src 'a page with a script names it by hash, never unsafe-inline'"] : []), "style-src 'unsafe-inline'"], `${name}: policy`);
  assert.ok(html.indexOf(metas[0]) < html.search(/<(style|script|link|title)\b/), `${name}: the policy comes before anything it governs`);
}
function assertOffline(html, name) {
  assertCsp(html, name);
  const tag = html.match(/<(script|img|link|iframe|frame|embed|object|source|video|audio|image|use|base|form|input)\b[^>]*?\s(src|href|data|action|poster|srcset|xlink:href|formaction)\s*=\s*["']?\s*(https?:|ftp:|wss?:|\/\/)[^>]*>/i);
  assert.equal(tag, null, `${name} loads from the network: ${tag?.[0].slice(0, 200)}`);
  const css = (html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []).join('\n');
  assert.doesNotMatch(css, /@import|url\(\s*["']?\s*(https?:|\/\/)/i, `${name} has CSS that loads from the network`);
  const scripts = (html.match(/<script\b(?![^>]*type="application\/json")[^>]*>[\s\S]*?<\/script>/gi) ?? []).join('\n');
  assert.doesNotMatch(scripts, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|\bimport\s*\(|new\s+Image\b/, `${name} has a script that can contact the network`);
}
/** Every use of "confirmed" must be a denial ("not a confirmed vulnerability"); "confirm" as an instruction to the reader is fine. */
function assertNeverConfirmed(html, name) {
  const plain = text(html);
  for (const m of plain.matchAll(/\bconfirmed\b/gi)) {
    const before = plain.slice(Math.max(0, m.index - 30), m.index);
    assert.match(before, /\b(not|never|no|nor)\s+(a\s+|as\s+a\s+|as\s+)?$/i, `${name} calls something confirmed: "…${plain.slice(Math.max(0, m.index - 60), m.index + 40)}…"`);
  }
  assert.doesNotMatch(plain, /\b(is|are|was|were)\s+(vulnerable|exposed|compromised|breached)\b/i, `${name} states an exposure as fact`);
}

// Two subscriptions that each have a group "rg-shared"; a third, empty group; one link across the subscriptions.
const TWIN_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TWIN_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
function twin() {
  const resources = [];
  const vnetId = (sub, i) => `/subscriptions/${sub}/resourceGroups/rg-shared/providers/Microsoft.Network/virtualNetworks/vnet-twin-${i}`;
  for (const [i, sub] of [TWIN_A, TWIN_B].entries()) {
    const id = (type, name) => `/subscriptions/${sub}/resourceGroups/rg-shared/providers/${type}/${name}`;
    const common = { location: 'westus3', resourceGroup: 'rg-shared', subscriptionId: sub, tags: { side: i ? 'b' : 'a', Env: 'Test' } };
    resources.push(
      { id: vnetId(sub, i + 1), name: `vnet-twin-${i + 1}`, type: 'microsoft.network/virtualnetworks', ...common,
        properties: {
          addressSpace: { addressPrefixes: [`10.${50 + i}.0.0/16`] },
          subnets: [{ id: `${vnetId(sub, i + 1)}/subnets/snet-main`, name: 'snet-main', properties: { addressPrefix: `10.${50 + i}.1.0/24` } }],
          // Only the first network states the peering.
          virtualNetworkPeerings: i === 0 ? [{ name: 'a-to-b', properties: { peeringState: 'Connected', remoteVirtualNetwork: { id: vnetId(TWIN_B, 2) } } }] : [],
        } },
      { id: id('Microsoft.Network/networkInterfaces', `nic-twin-${i + 1}`), name: `nic-twin-${i + 1}`, type: 'microsoft.network/networkinterfaces', ...common,
        properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: `10.${50 + i}.1.4`, subnet: { id: `${vnetId(sub, i + 1)}/subnets/snet-main` } } }], virtualMachine: { id: id('Microsoft.Compute/virtualMachines', 'vm-twin') } } },
      { id: id('Microsoft.Compute/virtualMachines', 'vm-twin'), name: 'vm-twin', type: 'microsoft.compute/virtualmachines', ...common,
        properties: { hardwareProfile: { vmSize: 'Standard_B2s' }, networkProfile: { networkInterfaces: [{ id: id('Microsoft.Network/networkInterfaces', `nic-twin-${i + 1}`) }] } } },
    );
  }
  return fromInventory({
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', note: 'Fictional: the same group and machine name in two subscriptions.',
    scope: { subscriptions: [{ id: TWIN_A, name: 'Twin Alpha (fictional)' }, { id: TWIN_B, name: 'Twin Beta (fictional)' }] },
    retrievedAt: '2026-12-03T00:00:00Z',
    containers: {
      managementGroups: [],
      subscriptions: [{ subscriptionId: TWIN_A, name: 'Twin Alpha (fictional)', state: 'Enabled' }, { subscriptionId: TWIN_B, name: 'Twin Beta (fictional)', state: 'Enabled' }],
      resourceGroups: [
        { id: `/subscriptions/${TWIN_A}/resourceGroups/rg-shared`, name: 'rg-shared', subscriptionId: TWIN_A, location: 'westus3', tags: {} },
        { id: `/subscriptions/${TWIN_B}/resourceGroups/rg-shared`, name: 'rg-shared', subscriptionId: TWIN_B, location: 'westus3', tags: {} },
        { id: `/subscriptions/${TWIN_B}/resourceGroups/rg-twin-empty`, name: 'rg-twin-empty', subscriptionId: TWIN_B, location: 'westus3', tags: {} },
      ],
    },
    resources,
  });
}

// ---------------------------------------------------------------- filter.mjs

test('hasTags: every named tag must be present; names and values compare without case; true means "has the tag"', () => {
  const n = { details: { tags: { Env: 'Prod', owner: 'web-team', empty: '' } } };
  assert.equal(hasTags(n, { env: 'prod' }), true);
  assert.equal(hasTags(n, { ENV: 'PROD', Owner: 'Web-Team' }), true);
  assert.equal(hasTags(n, { env: 'dev' }), false);
  assert.equal(hasTags(n, { env: 'prod', owner: 'someone-else' }), false);
  assert.equal(hasTags(n, { env: true }), true);
  assert.equal(hasTags(n, { missing: true }), false);
  assert.equal(hasTags(n, { empty: '' }), true);
  assert.equal(hasTags(n, { env: 'pro' }), false, 'a value is compared whole, not as a prefix');
  assert.equal(hasTags(n, {}), true);
  assert.equal(hasTags(n, null), true);
  assert.equal(hasTags({ details: {} }, { env: true }), false);
  assert.equal(hasTags({}, { env: true }), false);
});

test('subgraph: keeps the selected resources, their links and the other end of each link, and stays a valid graph', () => {
  const { graph } = gov();
  const web = subgraph(graph, (n) => n.scope.group === 'rg-prod-web');
  assert.deepEqual(validateGraph(web), []);
  const inGroup = graph.nodes.filter((n) => n.status === 'resolved' && n.scope.group === 'rg-prod-web');
  assert.equal(web.selection.resources, inGroup.length);
  assert.equal(web.selection.context, web.nodes.length - inGroup.length);
  assert.ok(web.selection.context > 0, 'linked resources of other groups come along');
  assert.ok(names(web.nodes).includes('snet-web'), 'the subnet the interfaces use, from the network group');
  assert.ok(!names(web.nodes).includes('vm-app-01'));
  // Every kept link touches a selected resource; every link that touches one is kept.
  const selected = new Set(inGroup.map((n) => n.id));
  assert.ok(web.edges.every((e) => selected.has(e.from) || selected.has(e.to)));
  assert.equal(web.edges.length, graph.edges.filter((e) => selected.has(e.from) || selected.has(e.to)).length);
  // Only the selected group is a group; context resources belong to no group here.
  assert.deepEqual(web.groups.map((g) => g.name), ['rg-prod-web']);
  assert.deepEqual(web.groups[0].members.slice().sort(), [...selected].sort());
  // Containers: the group, its subscription and the management groups above it. Not the other subscription.
  const kept = web.containers.map((c) => c.name);
  assert.ok(kept.includes('Atlas Outfitters Production') && kept.includes('Workloads') && kept.includes('Atlas Outfitters'));
  assert.ok(!kept.includes('Atlas Outfitters Shared Services') && !kept.includes('Platform'));
  // Findings: on selected resources, or on a kept scope. Never on a context resource.
  assert.ok(web.findings.length > 0);
  assert.ok(web.findings.every((f) => (f.node != null ? selected.has(f.node) : true)));
  assert.ok(!web.findings.some((f) => /rg-prod-sandbox/.test(f.target ?? '')), 'a finding about another group is left out');
  // Permissions never point at a node that is not in the result.
  const ids = new Set(web.nodes.map((n) => n.id));
  assert.ok(web.permissions.every((p) => (p.principal.node == null || ids.has(p.principal.node)) && (p.scope.node == null || ids.has(p.scope.node))));
  // The input graph is not changed.
  assert.equal(graph.selection, undefined);
  assert.equal(graph.groups.length, gov().graph.groups.length);

  // neighbours: false keeps only links with both ends selected.
  const alone = subgraph(graph, (n) => n.scope.group === 'rg-prod-web', { neighbours: false });
  assert.deepEqual(validateGraph(alone), []);
  assert.equal(alone.selection.context, 0);
  assert.equal(alone.nodes.length, inGroup.length);
  assert.ok(alone.edges.every((e) => selected.has(e.from) && selected.has(e.to)));

  // Nothing selected.
  const none = subgraph(graph, () => false);
  assert.deepEqual([none.nodes.length, none.edges.length, none.groups.length, none.selection.resources], [0, 0, 0, 0]);
});

test('subgraph: a resource that is only named by a field is never selected, only carried as context', () => {
  const { inventory } = gov();
  inventory.resources = inventory.resources.filter((r) => r.name !== 'vnet-hub');
  const { graph } = fromInventory(inventory);
  const hub = node(graph, 'vnet-hub');
  assert.equal(hub.status, 'unresolved');
  const all = subgraph(graph, () => true);
  assert.equal(all.selection.resources, graph.nodes.filter((n) => n.status === 'resolved').length);
  assert.ok(all.nodes.some((n) => n.id === hub.id));
  const { graph: picked, problems } = selectGraph(graph, { resource: 'vnet-hub' });
  assert.equal(picked, null);
  assert.match(problems[0], /No resource has the ID or name "vnet-hub"/);
});

test('selectGraph: by resource, group, subscription and tags, alone and combined', () => {
  const { graph } = gov();
  const resolved = graph.nodes.filter((n) => n.status === 'resolved');
  const select = (selection) => { const r = selectGraph(graph, selection); assert.deepEqual(r.problems, [], JSON.stringify(selection)); assert.deepEqual(validateGraph(r.graph), [], JSON.stringify(selection)); return r.graph; };
  const selectedNames = (g) => names(g.nodes.filter((n) => g.groups.some((x) => x.members.includes(n.id))));

  // No selection returns the same graph, untouched.
  assert.equal(selectGraph(graph).graph, graph);
  assert.equal(selectGraph(graph, {}).graph, graph);
  assert.equal(selectGraph(graph, { tags: {} }).graph, graph);

  // Resource: by name, by ID in any case, by node id.
  const vm = node(graph, 'vm-web-01');
  for (const resource of ['vm-web-01', 'VM-WEB-01', vm.nativeId, vm.nativeId.toUpperCase(), vm.id]) {
    const g = select({ resource });
    assert.equal(g.selection.resources, 1, resource);
    assert.deepEqual(selectedNames(g), ['vm-web-01']);
    assert.ok(names(g.nodes).includes('nic-vm-web-01') && names(g.nodes).includes('disk-vm-web-01-os'));
  }

  // Group.
  const web = select({ group: 'rg-prod-web' });
  assert.deepEqual(selectedNames(web), names(resolved.filter((n) => n.scope.group === 'rg-prod-web')));
  assert.deepEqual(selectedNames(select({ group: 'RG-Prod-Web' })), selectedNames(web));

  // Subscription: by ID and by name.
  const hubById = select({ account: SUB_HUB });
  const hubByName = select({ account: 'atlas outfitters shared services' });
  assert.deepEqual(selectedNames(hubById), names(resolved.filter((n) => n.scope.account === SUB_HUB)));
  assert.deepEqual(selectedNames(hubByName), selectedNames(hubById));
  assert.deepEqual(hubById.groups.map((g) => g.name).sort(), ['rg-hub-monitor', 'rg-hub-network']);
  assert.ok(hubById.nodes.some((n) => n.name === 'vnet-prod'), 'the peered network of the other subscription is context');

  // Tags.
  const owner = select({ tags: { owner: 'web-team' } });
  assert.deepEqual(selectedNames(owner), names(resolved.filter((n) => n.details?.tags?.owner === 'web-team')));
  assert.ok(owner.selection.resources > 0);
  assert.deepEqual(selectedNames(select({ tags: { OWNER: 'WEB-TEAM', env: 'prod' } })), selectedNames(owner));
  assert.equal(select({ tags: { costCenter: true } }).selection.resources, resolved.filter((n) => n.details?.tags && 'costCenter' in n.details.tags).length);

  // Combined: all conditions must hold.
  const both = select({ group: 'rg-prod-web', tags: { owner: 'web-team' } });
  assert.deepEqual(selectedNames(both), names(resolved.filter((n) => n.scope.group === 'rg-prod-web' && n.details?.tags?.owner === 'web-team')));
  assert.ok(both.selection.resources < web.selection.resources);
  assert.equal(select({ account: SUB_PROD, group: 'rg-prod-app', resource: 'vm-app-01' }).selection.resources, 1);
});

test('selectGraph: says what matched nothing or was ambiguous, and returns no graph', () => {
  const { graph } = gov();
  const problems = (selection) => { const r = selectGraph(graph, selection); assert.equal(r.graph, null, JSON.stringify(selection)); return r.problems; };
  assert.match(problems({ resource: 'nope' })[0], /No resource has the ID or name "nope"\./);
  const group = problems({ group: 'rg-nope' })[0];
  assert.match(group, /Resource group "rg-nope" is not in this inventory\. Groups: /);
  for (const g of graph.groups) assert.ok(group.includes(g.name), `the message lists ${g.name}`);
  assert.match(problems({ account: 'nope' })[0], /No subscription has the ID or name "nope"\./);
  assert.deepEqual(problems({ tags: { owner: 'nobody' } }), ['No resource matches that selection.']);
  assert.deepEqual(problems({ group: 'rg-prod-web', account: SUB_HUB }), ['No resource matches that selection.']);
  assert.deepEqual(problems({ resource: 'vm-web-01', group: 'rg-prod-app' }), ['No resource matches that selection.']);
  assert.equal(problems({ resource: 'nope', group: 'rg-nope', account: 'nope' }).length, 3, 'every problem is reported at once');
  // A partial name is not a match: selection is exact, search is for looking.
  assert.match(problems({ resource: 'vm-web' })[0], /No resource has the ID or name "vm-web"/);

  // The same name in two subscriptions.
  const t = twin().graph;
  const r = selectGraph(t, { resource: 'vm-twin' });
  assert.equal(r.graph, null);
  assert.match(r.problems[0], /^2 resources are named "vm-twin"\. Give the full resource ID instead:/);
  assert.ok(r.problems[0].includes(`/subscriptions/${TWIN_A}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`));
  assert.ok(r.problems[0].includes(`/subscriptions/${TWIN_B}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin`));
  // The name plus the subscription is still ambiguous by the rule (name first), the full ID is not.
  const exact = selectGraph(t, { resource: `/subscriptions/${TWIN_B}/resourceGroups/rg-shared/providers/Microsoft.Compute/virtualMachines/vm-twin` });
  assert.deepEqual(exact.problems, []);
  assert.equal(exact.graph.selection.resources, 1);
  assert.equal(exact.graph.groups[0].account, TWIN_B);
});

test('selectGraph: a group name shared by two subscriptions selects both, and a subscription narrows it to one', () => {
  const t = twin().graph;
  const bothGroups = selectGraph(t, { group: 'rg-shared' });
  assert.deepEqual(bothGroups.problems, []);
  assert.equal(bothGroups.graph.groups.length, 2);
  assert.deepEqual(bothGroups.graph.groups.map((g) => g.account).sort(), [TWIN_A, TWIN_B]);
  const one = selectGraph(t, { group: 'rg-shared', account: 'Twin Beta (fictional)' });
  assert.deepEqual(one.problems, []);
  assert.deepEqual(validateGraph(one.graph), []);
  assert.equal(one.graph.groups.length, 1);
  assert.equal(one.graph.groups[0].account, TWIN_B);
  assert.equal(one.graph.selection.resources, 4);
  assert.deepEqual(names(one.graph.nodes.filter((n) => n.scope.account === TWIN_A)), ['vnet-twin-1'], 'only the peered network of the other subscription comes along');
  // An existing but empty group matches nothing.
  const empty = selectGraph(t, { group: 'rg-twin-empty' });
  assert.equal(empty.graph, null);
  assert.deepEqual(empty.problems, ['No resource matches that selection.']);
});

// ---------------------------------------------------------------- split.mjs

test('groupSlug: a file name for any group name', () => {
  assert.equal(groupSlug('rg-prod-web'), 'rg-prod-web');
  assert.equal(groupSlug('RG Prod_Web (1)'), 'rg-prod-web-1');
  assert.equal(groupSlug('../../etc/passwd'), 'etc-passwd');
  assert.equal(groupSlug('<img src=x>'), 'img-src-x');
  assert.equal(groupSlug('---'), 'group');
  assert.equal(groupSlug(''), 'group');
});

test('splitByGroup: same-named groups in two subscriptions get distinct slugs and separate graphs', () => {
  const { graph } = twin();
  assert.deepEqual(validateGraph(graph), []);
  const parts = splitByGroup(graph);
  assert.equal(parts.length, 2, 'the empty group is left out');
  assert.deepEqual(parts.map((p) => p.slug).sort(), ['rg-shared', 'rg-shared-2']);
  assert.deepEqual(parts.map((p) => p.group.name), ['rg-shared', 'rg-shared']);
  assert.notEqual(parts[0].group.id, parts[1].group.id);
  assert.deepEqual(parts.map((p) => p.group.account).sort(), [TWIN_A, TWIN_B]);
  for (const p of parts) {
    assert.deepEqual(validateGraph(p.graph), [], p.slug);
    assert.equal(p.graph.groups.length, 1);
    assert.equal(p.graph.groups[0].id, p.group.id);
    assert.equal(p.counts.resources, 4);
    const own = p.graph.nodes.filter((n) => n.scope.account === p.group.account);
    assert.deepEqual(names(own), ['nic-twin-1', 'snet-main', 'vm-twin', 'vnet-twin-1'].map((n) => (p.group.account === TWIN_B ? n.replace('-1', '-2') : n)).sort());
    // The one link across the subscriptions is drawn in both, with the far network as a neighbour.
    assert.deepEqual(p.graph.nodes.filter((n) => n.scope.account !== p.group.account).map((n) => n.name), [p.group.account === TWIN_A ? 'vnet-twin-2' : 'vnet-twin-1']);
    assert.equal(p.counts.crossGroupLinks, 1);
    assert.equal(p.counts.unresolved, 0);
    assert.ok(!p.graph.groups[0].members.some((m) => !own.some((n) => n.id === m)), 'a neighbour is never a member');
  }
  // Stable: the same input gives the same slugs, whatever order the groups come in.
  const reversed = splitByGroup({ ...graph, groups: graph.groups.slice().reverse() });
  const slugByGroup = (list) => Object.fromEntries(list.map((p) => [p.group.id, p.slug]));
  assert.deepEqual(slugByGroup(reversed), slugByGroup(parts));

  assert.deepEqual(emptyGroups(graph).map((g) => g.name), ['rg-twin-empty']);
  const groupOf = groupOfNode(graph);
  const twins = graph.nodes.filter((n) => n.name === 'vm-twin');
  assert.equal(twins.length, 2);
  assert.notEqual(groupOf(twins[0]), groupOf(twins[1]), 'the group is found by membership, not by name');
  assert.deepEqual(twins.map(groupOf).sort(), parts.map((p) => p.group.id).sort());
  assert.equal(groupOf({ id: 'azure:/not/in/any/group' }), null);
});

test('splitByGroup: every sample splits into valid per-group graphs that together hold every resource and link', () => {
  for (const name of SAMPLES) {
    const { graph } = sample(name);
    const parts = splitByGroup(graph);
    const empty = emptyGroups(graph);
    assert.equal(parts.length + empty.length, graph.groups.length, name);
    assert.equal(new Set(parts.map((p) => p.slug)).size, parts.length, `${name}: slugs are unique`);
    assert.ok(parts.every((p) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)), `${name}: slugs are safe file names`);
    assert.deepEqual(parts.map((p) => p.counts.resources), parts.map((p) => p.counts.resources).slice().sort((a, b) => b - a), `${name}: largest group first`);
    const members = new Set();
    const edges = new Set();
    for (const p of parts) {
      assert.deepEqual(validateGraph(p.graph), [], `${name} ${p.slug}`);
      assert.equal(p.graph.groups.length, 1);
      assert.equal(p.counts.resources, p.graph.groups[0].members.length);
      assert.equal(p.counts.links, p.graph.edges.length);
      assert.equal(p.counts.unresolved, p.graph.nodes.filter((n) => n.status === 'unresolved').length);
      assert.equal(p.counts.inferred, p.graph.edges.filter((e) => e.derivation === 'inferred').length);
      const own = new Set(p.graph.groups[0].members);
      assert.ok(p.graph.edges.every((e) => own.has(e.from) || own.has(e.to)), `${name} ${p.slug}: every link touches the group`);
      assert.ok(p.counts.crossGroupLinks <= p.graph.edges.filter((e) => !own.has(e.from) || !own.has(e.to)).length);
      for (const m of own) { assert.ok(!members.has(m), `${name}: ${m} is in one group only`); members.add(m); }
      for (const e of p.graph.edges) edges.add(e.id ?? `${e.from}|${e.kind}|${e.to}`);
      if (graph.findings) {
        assert.equal(p.counts.findings, graph.findings.filter((f) => f.node != null && own.has(f.node)).length);
        const ids = new Set(p.graph.nodes.map((n) => n.id));
        assert.ok(p.graph.findings.every((f) => ids.has(f.node)));
        assert.ok(p.graph.permissions.every((q) => (q.principal.node == null || ids.has(q.principal.node)) && (q.scope.node == null || ids.has(q.scope.node))));
      }
    }
    const grouped = graph.groups.flatMap((g) => g.members);
    assert.equal(members.size, grouped.length, `${name}: every grouped resource is in a part`);
    const groupedSet = new Set(grouped);
    assert.equal(edges.size, graph.edges.filter((e) => groupedSet.has(e.from) || groupedSet.has(e.to)).length, `${name}: every link is in at least one part`);
  }
  const { graph } = gov();
  assert.deepEqual(emptyGroups(graph).map((g) => g.name), ['rg-prod-sandbox']);
  assert.ok(!splitByGroup(graph).some((p) => p.group.name === 'rg-prod-sandbox'));
});

// ---------------------------------------------------------------- shell.mjs

test('shell helpers: escaping, plurals, tables, bars, sections', () => {
  assert.equal(esc('<a href="x" title=\'y\'>&</a>'), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
  assert.equal(plural(1, 'resource'), '1 resource');
  assert.equal(plural(0, 'resource'), '0 resources');
  assert.equal(plural(2, 'policy', 'policies'), '2 policies');

  assert.equal(table([], { empty: 'Nothing <here>.' }), '<p class="muted">Nothing &lt;here&gt;.</p>');
  const t = table([['a', 'b'], ['c', 'd']], { head: ['One', '<Two>'], cols: ['40%', '60%'] });
  assert.match(t, /^<table class="list"><colgroup><col style="width:40%"><col style="width:60%"><\/colgroup><thead>/);
  assert.ok(t.includes('<th scope="col">&lt;Two&gt;</th>'), 'headings are escaped');
  assert.ok(t.includes('<tr><th scope="row">a</th><td>b</td></tr>'), 'the first cell of a row is its heading');
  assert.equal((t.match(/<tr>/g) ?? []).length, 3);

  const b = bars([['High', 3, 'high'], ['<Low>', 0], ['Mid', 1]], { label: 'By "severity"' });
  assert.ok(b.includes('aria-label="By &quot;severity&quot;"'));
  assert.ok(b.includes('&lt;Low&gt;'));
  assert.deepEqual([...b.matchAll(/width:(\d+)%/g)].map((m) => Number(m[1])), [100, 0, 33]);
  assert.deepEqual([...b.matchAll(/class="bar-value">(\d+)</g)].map((m) => Number(m[1])), [3, 0, 1]);

  const s = section('risk', 'Security & governance', 'What <stands> out', '<p>body</p>');
  assert.ok(s.includes('aria-labelledby="risk-h"') && s.includes('<h2 id="risk-h">What &lt;stands&gt; out</h2>') && s.includes('Security &amp; governance') && s.includes('<p>body</p>'));

  assert.equal(certaintyText({ certainty: 'reported', source: 'azure-advisor' }), 'Reported by Azure Advisor');
  assert.equal(certaintyText({ certainty: 'reported', source: 'defender-for-cloud' }), 'Reported by Microsoft Defender for Cloud');
  assert.match(certaintyText({ certainty: 'potential', source: 'spartanatlas' }), /^Potential\b/);
  assert.doesNotMatch(certaintyText({ certainty: 'potential', source: 'spartanatlas' }), /confirmed|reported/i);
  assert.match(certaintyText({ source: 'spartanatlas' }), /^Potential\b/, 'a finding with no stated certainty is never presented as reported');
  assert.equal(severityBadge('high'), '<span class="sev high">High</span>');
  assert.ok(!severityBadge('"><script>').includes('<script>'));
});

test('coverageRows: what was read, what was not, and what was never asked for', () => {
  const rows = (sections) => coverageRows(sections).map((r) => r.map((c) => text(c).trim()));
  // An inventory with no sections at all (older inventories): resources were read, the rest was not requested.
  const old = rows(undefined);
  assert.equal(old.length, 6);
  assert.deepEqual(old[0].slice(0, 2), ['Resources', 'Read']);
  for (const row of old.slice(1)) {
    assert.equal(row[1], 'Not requested', row[0]);
    assert.match(row[2], /Run discovery with -Governance/);
  }
  assert.deepEqual(old.map((r) => r[0]), ['Resources', 'Management groups, subscriptions and resource groups', 'Azure Advisor recommendations', 'Azure Policy compliance', 'Defender for Cloud assessments', 'Role assignments']);
  assert.deepEqual(rows({}), old);

  const mixed = rows({
    resources: { status: 'ok', count: 40 }, containers: { status: 'ok', count: 1 }, advisor: { status: 'empty', count: 0 },
    policy: { status: 'denied', message: 'AuthorizationFailed <b>for</b> policy' }, security: { status: 'error', message: 'Timed out' }, roleAssignments: { status: 'unavailable' },
  });
  assert.deepEqual(mixed[0], ['Resources', 'Read', '40 records']);
  assert.deepEqual(mixed[1], ['Management groups, subscriptions and resource groups', 'Read', '1 record']);
  assert.match(mixed[2][1], /^Read: nothing returned/);
  assert.deepEqual(mixed[3].slice(1), ['Not read: access denied', 'AuthorizationFailed <b>for</b> policy']);
  assert.deepEqual(mixed[4].slice(1), ['Not read: error', 'Timed out']);
  assert.equal(mixed[5][1], 'Not available');
  // Read-and-empty, denied and not-requested are three different words: none reads as another.
  assert.equal(new Set([mixed[0][1], mixed[2][1], mixed[3][1], mixed[4][1], mixed[5][1], old[5][1]]).size, 6);
  const html = coverageRows({ policy: { status: 'denied', message: '<b>x</b>' } }).flat().join('');
  assert.ok(!html.includes('<b>x</b>') && html.includes('&lt;b&gt;x&lt;/b&gt;'), 'a message from Azure is escaped');
  assert.ok(html.includes('class="cov denied"'));
});

test('scopeText: one line for any scope', () => {
  assert.equal(scopeText({ scope: { subscriptionId: 's-1' } }), 's-1');
  assert.equal(scopeText({ scope: { subscriptionId: 's-1', subscriptionName: 'Prod' } }), 'Prod');
  assert.equal(scopeText({ scope: { subscriptionId: 's-1', subscriptionName: 'Prod', resourceGroup: 'rg-a' } }), 'Prod, resource group rg-a');
  assert.equal(scopeText({ scope: { subscriptions: [{ id: 'a', name: 'A' }, { id: 'b' }] } }), '2 subscriptions');
  assert.equal(scopeText({ scope: { subscriptions: [{ id: 'a' }] } }), 'a');
  assert.equal(scopeText({ scope: { managementGroup: '/providers/Microsoft.Management/managementGroups/mg-x', subscriptions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } }), 'management group mg-x, 3 subscriptions');
  assert.equal(scopeText({ scope: { subscriptionId: 's', tags: { env: 'prod', critical: '' } } }), 's, tags env=prod, critical');
  assert.equal(scopeText({ scope: {} }), 'not recorded');
  assert.equal(scopeText({}), 'not recorded');
  assert.equal(scopeText(undefined), 'not recorded');
  assert.equal(scopeText(gov().inventory), 'management group mg-atlas, 2 subscriptions');
});

test('reportShell: a complete offline page; everything it is given as text is escaped', () => {
  const hostile = '</title></style><script>alert(1)</script><img src=x onerror=alert(1)>"\'';
  const html = reportShell({
    title: hostile, eyebrow: hostile, subtitle: hostile,
    meta: [[hostile, hostile], ['Scope', 'two subscriptions']],
    stats: [[hostile, 7], ['High findings', 3, true], ['Links', '<12>']],
    body: '<section id="body-marker"><p>Body is HTML and is kept.</p></section>',
    backLink: { href: 'index.html?a=1&b="2"', label: hostile }, generator: hostile, iconDataUri: ICON, note: hostile,
  });
  assert.match(html, /^<!DOCTYPE html>\n<html lang="en">/);
  assert.match(html, /<\/html>\s*$/);
  assert.match(html, /<meta charset="utf-8">/);
  assert.ok(html.includes('<section id="body-marker"><p>Body is HTML and is kept.</p></section>'));
  assert.ok(html.includes(`<link rel="icon" type="image/png" href="${ICON}">`));
  assert.ok(html.includes('href="index.html?a=1&amp;b=&quot;2&quot;"'), 'the back link address is escaped as an attribute');
  // The only markup from the hostile text is none at all.
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.equal((html.match(/<script\b/gi) ?? []).length, 0, 'a report has no script');
  assert.equal((html.match(/<title>/g) ?? []).length, 1);
  assert.equal((html.match(/<\/title>/g) ?? []).length, 1);
  assert.equal((html.match(/<style\b/g) ?? []).length, (html.match(/<\/style>/g) ?? []).length);
  assert.equal((html.match(/<\/style>/g) ?? []).length, 1, 'the title cannot close the style element');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;12&gt;'));
  assertOffline(html, 'report shell');

  // The least it needs.
  const small = reportShell({ title: 'T', body: '<p>b</p>' });
  assert.match(small, /<title>T<\/title>/);
  assert.doesNotMatch(small, /class="back"/, 'no back link unless one is given');
  assert.doesNotMatch(small, /rel="icon"/);
  assertOffline(small, 'small report shell');
});

test('a title with control or non-ASCII characters cannot end the CSS string that repeats it in the print header', () => {
  const titles = ['Report\f"; } body { display: none } @page { x: "', 'line one\nline two\r\n\tthree', 'Zürich “quoted” — 日本 \u2028 \u0000 \x1b[31m', 'back\\slash and "quote" and </style><script>alert(1)</script>'];
  const { graph, inventory } = gov();
  for (const title of titles) {
    const pages = {
      shell: reportShell({ title, body: '<p>b</p>', generator: title }),
      summary: summaryReport({ graph, inventory, title, generator: title }),
      details: detailsPage({ graph, inventory, title, subtitle: 'S', generator: title }),
    };
    for (const [name, html] of Object.entries(pages)) {
      assert.equal((html.match(/<\/style>/g) ?? []).length, 1, `${name}: one style element`);
      assert.equal((html.match(/<script\b/g) ?? []).length, 0, name);
      const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
      // A content value: quoted strings (with escapes) and counter() calls, up to the ";" that ends it.
      const strings = [...css.matchAll(/@(?:top|bottom)-(?:left|right)\s*\{\s*content:\s*((?:"(?:[^"\\\n\r\f]|\\.)*"|[^";])*);/g)].map((m) => m[1]).filter((v) => v.trim() !== 'none');
      assert.ok(strings.length >= 2, `${name}: the print header and footer are there`);
      for (const value of strings) {
        // Only quoted strings and counter() calls, and inside a string nothing but printable ASCII, with quote and backslash escaped.
        const rest = value.replace(/"(?:[^"\\\n\r\f]|\\.)*"/g, 'S').replace(/counter\([a-z]+\)/g, 'C').replace(/counters?\([^)]*\)/g, 'C');
        assert.match(rest, /^[SC\s]*$/, `${name}: content is made of whole strings only: ${value.slice(0, 120)}`);
        assert.doesNotMatch(value, /[\x00-\x1f\x7f\u0080-\u009f\u2028\u2029]/, `${name}: no raw control character in ${JSON.stringify(value.slice(0, 120))}`);
        assert.ok(!/[üñ日“”]/.test(value), `${name}: the title's non-ASCII characters are written as escapes`);
        assert.ok(!value.includes('<'), `${name}: no "<" in a CSS string`);
      }
      // The rule after the title is still intact.
      assert.match(css, /@page :first \{/, name);
    }
  }
  // A form feed is written as an escape, not dropped and not kept.
  const css = reportShell({ title: 'A\fB', body: '' }).match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(css, /content: "A\\c B"/);
  assert.ok(!css.includes('\f'));
});

// ---------------------------------------------------------------- pages.mjs

const pagesFor = ({ graph, inventory }, extra = {}) => ({
  summary: summaryReport({ graph, inventory, cross: crossBoundaryLinks(graph), generator: 'SpartanAtlas test', iconDataUri: ICON, ...extra }),
  governance: governanceReport({ graph, inventory, generator: 'SpartanAtlas test', iconDataUri: ICON, ...extra }),
  audit: auditReport({ graph, inventory, generator: 'SpartanAtlas test', iconDataUri: ICON, inventoryPath: 'inventory.json', inventorySha256: 'ab'.repeat(32), ...extra }),
  network: networkPage({ graph, inventory, generator: 'SpartanAtlas test', iconDataUri: ICON, ...extra }),
});

test('every report page: complete, offline, titled by scope, with the coverage table', () => {
  for (const name of SAMPLES) {
    const loaded = sample(name);
    const pages = pagesFor(loaded);
    const scope = scopeText(loaded.inventory);
    for (const [type, html] of Object.entries(pages)) {
      const label = `${name} ${type}`;
      assert.match(html, /^<!DOCTYPE html>/, label);
      assert.match(html, /<\/html>\s*$/, label);
      assert.ok(html.includes(`: ${esc(scope)}</title>`), `${label}: the title names the scope`);
      assert.ok(html.includes(esc(loaded.inventory.retrievedAt)), `${label}: says when the inventory was retrieved`);
      assert.ok(html.includes('SpartanAtlas test'), `${label}: names its generator`);
      assert.match(text(html), /read-only/i, `${label}: says discovery only reads`);
      // The network page carries one inline script, its search box, when it lists more than one network
      // (Enhancement #2: large networks). It is allowed by that page's own policy; assertOffline checks
      // the policy and that the script cannot contact the network. No other report page has a script.
      const scripts = (html.match(/<script\b/gi) ?? []).length;
      if (type === 'network') assert.equal(scripts, /id="net-find"/.test(html) ? 1 : 0, `${label}: one script, and only with the search box`);
      else assert.equal(scripts, 0, `${label}: no script`);
      assertOffline(html, label);
      assertNeverConfirmed(html, label);
    }
    // Coverage: summary, governance and audit each show what was read.
    for (const type of ['summary', 'governance', 'audit']) {
      const cover = rowsOf(pages[type]).map((r) => text(r).trim()).filter((r) => /^(Resources|Management groups, subscriptions and resource groups|Azure Advisor recommendations|Azure Policy compliance|Defender for Cloud assessments|Role assignments) /.test(r));
      assert.equal(cover.length, 6, `${name} ${type}: the coverage table has its six rows`);
      assert.match(cover[0], /^Resources Read\b/);
      const sections = loaded.graph.discovery?.sections ?? {};
      for (const [i, key] of ['advisor', 'policy', 'security', 'roleAssignments'].entries()) {
        if (sections[key]?.status === 'ok') assert.match(cover[i + 2], / Read \d+ records?$/, `${name} ${type}: ${key} was read`);
        else assert.match(cover[i + 2], / Not requested Run discovery with -Governance/, `${name} ${type}: ${key} was not requested`);
      }
    }
  }
});

test('reports: a back link and a custom title are used, and are escaped', () => {
  const hostile = '<script>alert(1)</script>"';
  const pages = pagesFor(gov(), { title: hostile, backLink: { href: 'index.html', label: `All <b>groups</b>` } });
  for (const [type, html] of Object.entries(pages)) {
    assert.ok(html.includes('<title>&lt;script&gt;alert(1)&lt;/script&gt;&quot;</title>'), type);
    assert.ok(!html.includes('<script>alert(1)</script>'), type);
    assert.match(html, /<a href="index\.html">[^<]*All &lt;b&gt;groups&lt;\/b&gt;<\/a>/, `${type}: back link`);
    assert.equal((html.match(/<\/style>/g) ?? []).length, 1, type);
  }
});

test('summaryReport: what exists, how it is connected, what stands out', () => {
  const loaded = gov();
  const { graph } = loaded;
  const html = pagesFor(loaded).summary;
  const plain = text(html);
  const resolved = graph.nodes.filter((n) => n.status === 'resolved').length;
  const groups = graph.groups.filter((g) => g.members.length).length;
  const reported = graph.findings.filter((f) => f.certainty === 'reported').length;
  const potential = graph.findings.filter((f) => f.certainty === 'potential').length;
  assert.ok(reported > 0 && potential > 0);
  assert.ok(plain.includes(`${resolved} resources in ${groups} resource groups across 2 subscriptions, connected by ${graph.edges.length} links.`));
  assert.ok(plain.includes(`${graph.findings.length} findings: ${reported} reported by Azure services and ${potential} potential, read from configuration.`));
  const cross = crossBoundaryLinks(graph);
  assert.ok(cross.crossGroup.length > 0 && cross.crossAccount.length > 0);
  assert.ok(plain.includes(`${cross.crossGroup.length} links cross a resource group boundary, and ${cross.crossAccount.length} of them cross a subscription boundary.`));
  assert.match(plain, /1 resource group is empty\./);
  assert.match(plain, /role assignments? grants? Owner, Contributor or access administration at subscription or management group scope\./);
  // The hierarchy: management groups, subscriptions, groups, with the empty one marked.
  const tree = text(sectionOf(html, 'Management groups, subscriptions and resource groups'));
  for (const name of ['Atlas Outfitters', 'Platform', 'Workloads', 'Atlas Outfitters Production', 'Atlas Outfitters Shared Services', 'rg-prod-web', 'rg-hub-network']) assert.ok(tree.includes(name), name);
  assert.match(tree, /rg-prod-sandbox empty/);
  // High and medium findings, most severe first, each with its basis.
  const top = rowsOf(sectionOf(html, 'What stands out')).slice(1);
  assert.ok(top.length > 0);
  assert.equal(top.length, Math.min(12, graph.findings.filter((f) => ['high', 'medium'].includes(f.severity)).length));
  const severities = top.map((r) => r.match(/class="sev (\w+)"/)[1]);
  assert.deepEqual(severities, severities.slice().sort((a, b) => ['high', 'medium'].indexOf(a) - ['high', 'medium'].indexOf(b)));
  for (const row of top) assert.match(text(row), /Reported by (Azure Advisor|Azure Policy|Microsoft Defender for Cloud)|Potential: read from configuration/);
  assert.match(plain, /“Potential” findings are read from configuration by SpartanAtlas[^.]*, and may be intended\./);
  // Stats on the cover.
  assert.match(plain, new RegExp(`\\b${resolved}\\s+Resources\\b|Resources\\s+${resolved}\\b`));

  // Without the cross-boundary analysis the page still renders and says so plainly.
  const bare = summaryReport({ graph, inventory: loaded.inventory });
  assert.match(text(bare), /No link crosses a resource group boundary\./);
  assert.match(bare, /<title>Executive summary: management group mg-atlas, 2 subscriptions<\/title>/);
});

test('summaryReport: a part of discovery that failed is called out, not hidden', () => {
  const { inventory } = gov();
  inventory.sections.policy = { status: 'denied', message: 'The client does not have authorization to read policy states <x>.' };
  inventory.sections.security = { status: 'error', message: 'Request timed out.' };
  const loaded = fromInventory(inventory);
  const pages = pagesFor(loaded);
  const summary = text(pages.summary);
  assert.match(summary, /Incomplete discovery\./);
  assert.ok(summary.includes('policy: The client does not have authorization to read policy states <x>.'));
  assert.ok(summary.includes('security: Request timed out.'));
  assert.ok(!pages.summary.includes('<x>'), 'the message is escaped');
  const governance = text(pages.governance);
  assert.match(governance, /Azure Policy compliance:? could not be read\. The client does not have authorization/);
  assert.match(governance, /Defender for Cloud:? could not be read\. Request timed out\./);
  assert.doesNotMatch(governance, /Azure Policy compliance(:| was) not requested/);
  for (const html of [pages.summary, pages.governance, pages.audit]) {
    const plain = text(html);
    assert.match(plain, /Azure Policy compliance Not read: access denied/);
    assert.match(plain, /Defender for Cloud assessments Not read: error/);
  }
});

test('governanceReport: reported findings, potential ones by kind, role assignments', () => {
  const loaded = gov();
  const { graph } = loaded;
  const html = pagesFor(loaded).governance;
  const plain = text(html);
  const of = (pred) => graph.findings.filter(pred);
  const titlesIn = (heading) => rowsOf(sectionOf(html, heading)).filter((r) => /class="sev /.test(r));

  const reportedRows = titlesIn('Advisor, Policy and Defender for Cloud');
  assert.equal(reportedRows.length, of((f) => f.certainty === 'reported').length);
  for (const row of reportedRows) {
    assert.match(text(row), /Reported by (Azure Advisor|Azure Policy|Microsoft Defender for Cloud)/);
    assert.doesNotMatch(text(row), /Potential/);
  }
  for (const [heading, kind] of [['Possible exposure', 'exposure'], ['Possibly unused resources', 'unused']]) {
    const rows = titlesIn(heading);
    const expected = of((f) => f.kind === kind);
    assert.ok(expected.length > 0, kind);
    assert.equal(rows.length, expected.length, heading);
    for (const row of rows) {
      const basis = text(row);
      if (/Reported by/.test(basis)) continue;
      assert.match(basis, /Potential: read from configuration/, `${heading}: a configuration finding is labelled potential`);
    }
    // Every potential finding of this kind is in a row labelled potential, never "Reported by".
    for (const f of expected.filter((x) => x.certainty === 'potential')) {
      const row = rows.find((r) => r.includes(esc(f.title)) && (f.detail ? r.includes(esc(f.detail)) : true));
      assert.ok(row, `${f.title} is listed under ${heading}`);
      assert.match(text(row), /Potential: read from configuration/);
      assert.doesNotMatch(text(row), /Reported by/);
    }
  }
  // Section headings themselves are hedged.
  assert.match(html, /<h2[^>]*>Possible exposure<\/h2>/);
  assert.match(html, /<h2[^>]*>Possibly unused resources<\/h2>/);
  assert.match(plain, /A potential finding is a prompt to check, not a confirmed vulnerability/);
  assert.match(plain, /Confirm before removing anything/);

  // Role assignments: one row each, broadest scope first.
  const access = sectionOf(html, 'Role assignments');
  const permRows = rowsOf(access).filter((r) => /<th scope="row">/.test(r) && !/class="sev /.test(r));
  assert.equal(permRows.length, graph.permissions.length);
  const scopes = permRows.map((r) => text(r.match(/<td>[\s\S]*?<\/td>/g)[2]).trim());
  const order = ['Tenant root', 'Management group', 'Subscription', 'Resource group', 'Resource', 'Other'];
  assert.deepEqual(scopes, scopes.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b)), 'broadest scope first');
  assert.ok(scopes.every((s) => order.includes(s)));
  assert.match(text(access), /id-web · managed identity of Managed identity/, 'a managed identity in the inventory is shown by name');
  // The governance sample now carries display names for some principals (-PrincipalNames),
  // so the note says names were read. Without them it still says what it said before.
  assert.match(text(access), /shown by the display name that discovery read from Microsoft Entra ID, with the directory object ID beneath/);
  assert.match(text(access), /Platform Operations\s+bbbbbbbb-0000-0000-0000-000000000001/);
  const unnamed = fromInventory({ ...loaded.inventory, governance: { ...loaded.inventory.governance, principals: undefined }, sections: { ...loaded.inventory.sections, principals: undefined } });
  const accessUnnamed = sectionOf(governanceReport({ graph: unnamed.graph, inventory: unnamed.inventory, generator: 'SpartanAtlas test', iconDataUri: ICON }), 'Role assignments');
  assert.match(text(accessUnnamed), /names live in Microsoft Entra ID, which this inventory does not read/);
  assert.doesNotMatch(text(accessUnnamed), /Platform Operations|Megan Bowen/);
  // Policy and Defender summaries.
  const { policy, security } = graph.discovery.summaries;
  assert.match(plain, new RegExp(`Compliant\\s+${policy.compliant}\\b`));
  assert.match(plain, new RegExp(`Not compliant\\s+${policy.nonCompliant}\\b`));
  assert.match(plain, new RegExp(`Healthy\\s+${security.healthy}\\b`));
  assert.doesNotMatch(plain, /(:|\bwas|\bwere) not requested/, 'everything was requested in this sample');
});

test('governance data that was not requested is reported as not requested, never as a clean result', () => {
  for (const name of ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise']) {
    const loaded = sample(name);
    assert.equal(loaded.inventory.governance, undefined);
    assert.deepEqual(loaded.graph.permissions ?? [], []);
    assert.ok((loaded.graph.findings ?? []).every((f) => f.certainty === 'potential'));
    const pages = pagesFor(loaded);

    const governance = text(pages.governance);
    for (const part of ['Azure Advisor', 'Azure Policy compliance', 'Defender for Cloud', 'Role assignments']) {
      assert.match(governance, new RegExp(`${part}(:| was| were) not requested\\. Run discovery with -Governance to include it\\.`), `${name}: ${part}`);
    }
    assert.match(text(sectionOf(pages.governance, 'Advisor, Policy and Defender for Cloud')), /(:| was) not requested/);
    assert.match(text(sectionOf(pages.governance, 'Role assignments')), /Role assignments(:| was| were) not requested/);
    const auditAccess = text(sectionOf(pages.audit, 'Access: role assignments'));
    assert.match(auditAccess, /Role assignments were not (read|requested)[^.]*\. Run discovery with -Governance/);
    assert.doesNotMatch(auditAccess, /No role assignments were returned|returned no role assignments/i);

    // The summary: with no findings at all it must still say Azure's own findings were not asked for.
    const summary = text(pages.summary);
    assert.match(summary, /Not requested Run discovery with -Governance/);
    if ((loaded.graph.findings ?? []).length === 0) {
      assert.doesNotMatch(text(sectionOf(pages.summary, 'At a glance')), /No findings were recorded\.(?![^.]*not requested)/, `${name}: "No findings were recorded." with no word that Advisor, Policy and Defender were not requested`);
    }
  }
});

test('governanceReport: a section whose data was not requested does not also say that nothing was recorded', () => {
  // "Azure Advisor was not requested." followed by "No recommendations ... were recorded." reads as
  // "we looked and found nothing". When a part was not requested, that is all the section can say.
  for (const name of ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise']) {
    const loaded = sample(name);
    const html = governanceReport(loaded);
    const reported = text(sectionOf(html, 'Advisor, Policy and Defender for Cloud'));
    assert.match(reported, /(:| was) not requested/);
    assert.doesNotMatch(reported, /No recommendations, non-compliant policy states or unhealthy assessments were recorded\./, `${name}: "nothing was recorded" beside "was not requested" reads as a clean result`);
    const access = text(sectionOf(html, 'Role assignments'));
    assert.match(access, /Role assignments(:| was| were) not requested/);
    assert.doesNotMatch(access, /No role assignments were recorded\./, `${name}: "no role assignments were recorded" beside "not requested" reads as a clean result`);
  }
  // When the parts were read and returned nothing, saying so is right.
  const { inventory } = gov();
  inventory.governance = { advisor: [], policy: [], security: [], roleAssignments: [] };
  for (const key of ['advisor', 'policy', 'security', 'roleAssignments']) inventory.sections[key] = { status: 'empty', count: 0 };
  const html = governanceReport(fromInventory(inventory));
  assert.doesNotMatch(text(html), /(:|\bwas|\bwere) not requested|could not be read/);
  assert.match(text(sectionOf(html, 'Advisor, Policy and Defender for Cloud')), /No recommendations, non-compliant policy states or unhealthy assessments were recorded\./);
  assert.match(text(sectionOf(html, 'Role assignments')), /No role assignments were (recorded|returned)|returned no role assignments/i);
});

test('auditReport: every statement with its source, and the SHA-256 of the inventory file when given', () => {
  const loaded = gov();
  const { graph, inventory } = loaded;
  const sha = '0123456789abcdef'.repeat(4);
  const html = auditReport({ graph, inventory, generator: 'SpartanAtlas test', inventoryPath: 'inventory.json', inventorySha256: sha });
  const plain = text(html);
  const method = sectionOf(html, 'Scope and method');
  assert.ok(method.includes(`<code>${sha}</code>`));
  assert.match(text(method), new RegExp(`Inventory SHA-256 ${sha}`));
  assert.match(text(method), /Inventory file inventory\.json/);
  assert.match(text(method), /Scope management group mg-atlas, 2 subscriptions/);
  assert.match(text(method), /Retrieved \(UTC\) 2026-/);
  assert.match(text(method), /Source Fictional sample inventory/);
  assert.match(text(method), /Changes made to the environment None\. Discovery only reads\./);
  assert.match(text(method), /How to verify\./);

  // Without a hash there is no hash row, and no empty one.
  const noSha = auditReport({ graph, inventory, generator: 'SpartanAtlas test', inventoryPath: 'inventory.json' });
  assert.doesNotMatch(sectionOf(noSha, 'Scope and method'), /Inventory SHA-256<\/t[hd]>/);
  assert.ok(!noSha.includes(sha));
  // Without a path it falls back to the graph's source path.
  assert.ok(sectionOf(auditReport({ graph, inventory }), 'Scope and method').includes(`<code>${esc(graph.sources[0].path)}</code>`));

  const resolved = graph.nodes.filter((n) => n.status === 'resolved');
  const inventoryRows = rowsOf(sectionOf(html, `Resource inventory (${resolved.length})`)).slice(1);
  assert.equal(inventoryRows.length, resolved.length);
  assert.ok(inventoryRows.every((r) => /<td>\d+<\/td><\/tr>$/.test(r)), 'every resource row cites its line in the inventory file');
  const vm = node(graph, 'vm-web-01');
  const vmRow = inventoryRows.find((r) => r.includes('<th scope="row">vm-web-01</th>'));
  assert.deepEqual((vmRow.match(/<td>[\s\S]*?<\/td>/g)).map((c) => text(c).trim()), ['Virtual machine', 'rg-prod-web', 'Atlas Outfitters Production', 'westus3', String(vm.evidence[0].line)]);
  // The cited line really is where the record's ID is in the file.
  const fileLines = readFileSync(join(ROOT, 'examples/azure-governance/inventory.json'), 'utf8').split('\n');
  assert.ok(fileLines[vm.evidence[0].line - 1].includes(vm.nativeId), 'the cited line holds the resource ID');

  const linkRows = rowsOf(sectionOf(html, `Relationships (${graph.edges.length})`)).slice(1);
  assert.equal(linkRows.length, graph.edges.length);
  assert.equal(linkRows.filter((r) => /<td>Inferred</.test(r)).length, graph.edges.filter((e) => e.derivation === 'inferred').length);
  assert.ok(linkRows.every((r) => /<code>[^<]+<\/code>/.test(r)), 'every link cites its source field');
  assert.ok(linkRows.filter((r) => /<td>Inferred</.test(r)).every((r) => /<div class="muted small">[^<]+<\/div>/.test(r)), 'an inferred link gives its reason');

  const permRows = rowsOf(sectionOf(html, `Access: role assignments (${graph.permissions.length})`)).slice(1);
  assert.equal(permRows.length, graph.permissions.length);

  // Findings: every one, each "Reported by <service>" or "Potential", and the counts agree with the graph.
  const findingRows = rowsOf(sectionOf(html, `Findings (${graph.findings.length})`)).slice(1);
  assert.equal(findingRows.length, graph.findings.length);
  const potential = findingRows.filter((r) => /Potential: read from configuration/.test(text(r)));
  const reported = findingRows.filter((r) => /Reported by /.test(text(r)));
  assert.equal(potential.length, graph.findings.filter((f) => f.certainty === 'potential').length);
  assert.equal(reported.length, graph.findings.filter((f) => f.certainty === 'reported').length);
  assert.equal(potential.length + reported.length, findingRows.length, 'no row is both or neither');
  for (const f of graph.findings.filter((x) => x.certainty === 'potential')) {
    const rows = findingRows.filter((r) => r.includes(`<td>${esc(f.title)}</td>`));
    assert.ok(rows.length > 0 && rows.every((r) => !/Reported by/.test(text(r)) || graph.findings.some((o) => o.title === f.title && o.certainty === 'reported')), `${f.title} is not presented as reported`);
  }
  assert.match(plain, /“Potential” findings are settings read from configuration\. They are not confirmed vulnerabilities and were not tested\./);
});

test('changeReport: added, removed and modified from the baseline to the inventory', () => {
  const before = baseline();
  const after = gov();
  const diff = compareSnapshots({ before, after });
  const html = changeReport({ diff, generator: 'SpartanAtlas test', iconDataUri: ICON });
  const plain = text(html);
  assert.match(html, /<title>Infrastructure change report<\/title>/);
  assertOffline(html, 'change report');
  assertNeverConfirmed(html, 'change report');
  assert.ok(plain.includes(`What changed between ${before.inventory.retrievedAt} and ${after.inventory.retrievedAt}.`));

  // Added and removed.
  assert.deepEqual(names(diff.resources.added), ['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01']);
  assert.deepEqual(names(diff.resources.removed), ['disk-vm-legacy-01-os', 'nic-vm-legacy-01', 'vm-legacy-01']);
  const resourceRows = rowsOf(sectionOf(html, 'Added and removed')).slice(1);
  const kindOf = (r) => r.match(/<span class="chg (\w+)">(\w+)<\/span>/).slice(1);
  assert.deepEqual(resourceRows.map((r) => [...kindOf(r), text(r.match(/<td>[\s\S]*?<\/td>/)[0]).trim().split(' · ')[0]]).sort(), [
    ...['disk-vm-app-01-os', 'nic-vm-app-01', 'vm-app-01'].map((n) => ['added', 'added', n]),
    ...['disk-vm-legacy-01-os', 'nic-vm-legacy-01', 'vm-legacy-01'].map((n) => ['removed', 'removed', n]),
  ].sort());
  assert.ok(resourceRows.every((r) => /<code>\/subscriptions\/[^<]+<\/code>/.test(r)), 'each row gives the full resource ID');

  // Modified: every property change, with before and after.
  assert.deepEqual(names(diff.resources.modified.map((m) => m.node)), ['nsg-web', 'stprodatlasdata', 'vm-web-01', 'vm-web-02']);
  const changeCount = diff.resources.modified.reduce((n, m) => n + m.changes.length, 0);
  const changeRows = rowsOf(sectionOf(html, 'Every property change')).slice(1);
  assert.equal(changeRows.length, changeCount);
  const cells = (r) => [text(r.match(/<th scope="row">[\s\S]*?<\/th>/)[0]).trim().split(' · ')[0], ...r.match(/<td>[\s\S]*?<\/td>/g).map((c) => text(c).trim())];
  const size = changeRows.map(cells).find((c) => c[0] === 'vm-web-01');
  const sizeChange = diff.resources.modified.find((m) => m.node.name === 'vm-web-01').changes[0];
  assert.deepEqual(size, ['vm-web-01', 'properties.hardwareProfile.vmSize', sizeChange.before, sizeChange.after, 'Size and SKU']);
  assert.notEqual(sizeChange.before, sizeChange.after);
  const blob = changeRows.map(cells).find((c) => c[0] === 'stprodatlasdata');
  assert.deepEqual(blob.slice(1), ['properties.allowBlobPublicAccess', 'false', 'true', 'Security']);
  const tag = changeRows.map(cells).find((c) => c[0] === 'vm-web-02');
  assert.deepEqual([tag[1], tag[4]], ['tags.owner', 'Tags']);
  // A rule that did not exist before has no "before" value, and says so.
  const rule = changeRows.map(cells).find((c) => c[0] === 'nsg-web');
  assert.match(rule[1], /^properties\.securityRules\[allow-rdp-temp\]/);
  assert.equal(rule[4], 'Network');

  // Network, security and identity changes come first, on their own.
  const sensitive = rowsOf(sectionOf(html, 'Network, security and identity changes')).slice(1).map(cells);
  assert.deepEqual(sensitive.map((c) => c[0]).sort(), ['nsg-web', 'stprodatlasdata']);
  assert.ok(sensitive.every((c) => ['Network', 'Security', 'Identity'].includes(c[4])));

  // Links, role assignments and findings.
  const linkRows = rowsOf(sectionOf(html, 'Links added and removed')).slice(1);
  assert.equal(linkRows.filter((r) => kindOf(r)[0] === 'added').length, diff.links.added.length);
  assert.equal(linkRows.filter((r) => kindOf(r)[0] === 'removed').length, diff.links.removed.length);
  assert.ok(linkRows.some((r) => /vm-app-01/.test(r)) && linkRows.some((r) => /vm-legacy-01/.test(r)));
  const permRows = rowsOf(sectionOf(html, 'Role assignments added and removed')).slice(1);
  assert.equal(permRows.length, diff.permissions.added.length + diff.permissions.removed.length);
  assert.equal(diff.permissions.added.length, 2);
  const findingRows = rowsOf(sectionOf(html, 'Findings: new and resolved')).slice(1);
  assert.equal(findingRows.length, diff.findings.added.length + diff.findings.resolved.length);
  assert.equal(findingRows.filter((r) => kindOf(r)[1] === 'new').length, diff.findings.added.length);
  for (const r of findingRows) assert.match(text(r), /Reported by |Potential: read from configuration/);

  // Cover numbers.
  assert.match(plain, /Resources changed\s+10\b|10\s+Resources changed/);

  // The other direction: what was added is removed, new findings are resolved.
  const back = compareSnapshots({ before: after, after: before });
  const backHtml = changeReport({ diff: back });
  const backRows = rowsOf(sectionOf(backHtml, 'Added and removed')).slice(1);
  assert.ok(backRows.some((r) => kindOf(r)[0] === 'removed' && /vm-app-01/.test(r)));
  assert.ok(backRows.some((r) => kindOf(r)[0] === 'added' && /vm-legacy-01/.test(r)));
  assert.equal(rowsOf(sectionOf(backHtml, 'Findings: new and resolved')).slice(1).filter((r) => kindOf(r)[1] === 'resolved').length, diff.findings.added.length);
});

test('changeReport: nothing changed, different scopes, and labels', () => {
  const a = gov();
  const same = changeReport({ diff: compareSnapshots({ before: a, after: gov() }), title: 'No <change>', beforeLabel: 'Monday', afterLabel: 'Tuesday' });
  const plain = text(same);
  assert.match(same, /<title>No &lt;change&gt;<\/title>/);
  assert.match(plain, /What changed between Monday and Tuesday\./);
  for (const sentence of ['No property changed.', 'No network, security or identity property changed.', 'No resource was added or removed.', 'No link was added or removed.', 'No finding appeared or was resolved.']) assert.ok(plain.includes(sentence), sentence);
  assert.match(plain, /No role assignment was added or removed, or role assignments were not read in both inventories\./);
  assert.doesNotMatch(same, /class="chg (added|removed)"/);

  // Different scopes: "removed" may only mean "not in scope this time", and the report says so first.
  const small = sample('azure-vm-subnet');
  const diff = compareSnapshots({ before: small, after: sample('azure-subscription') });
  assert.ok(diff.scopeNote, 'the comparison notices the scopes differ');
  const html = changeReport({ diff });
  const overview = text(sectionOf(html, 'Summary of changes'));
  assert.match(overview, /The two inventories cover different scopes\./);
  assert.ok(overview.includes(diff.scopeNote));
});

test('changeReport: a changed secret shows as changed without showing either value', () => {
  const make = (password, key) => fromInventory({
    format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', scope: { subscriptionId: TWIN_A, subscriptionName: 'Fictional' }, retrievedAt: '2026-12-03T00:00:00Z',
    resources: [{
      id: `/subscriptions/${TWIN_A}/resourceGroups/rg-s/providers/Microsoft.Compute/virtualMachines/vm-s`, name: 'vm-s', type: 'microsoft.compute/virtualmachines', location: 'westus3', resourceGroup: 'rg-s', subscriptionId: TWIN_A,
      tags: { apiToken: key },
      properties: { hardwareProfile: { vmSize: 'Standard_B2s' }, osProfile: { adminUsername: 'atlasadmin', adminPassword: password }, settings: { storage: `DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${key}==` } },
    }],
  });
  const diff = compareSnapshots({ before: make('FictionalOldPassw0rd', 'FictionalOldKey111'), after: make('FictionalNewPassw0rd', 'FictionalNewKey222') });
  const html = changeReport({ diff });
  for (const secret of ['FictionalOldPassw0rd', 'FictionalNewPassw0rd', 'FictionalOldKey111', 'FictionalNewKey222']) {
    assert.ok(!html.includes(secret), `the change report shows ${secret}`);
    assert.ok(!JSON.stringify(diff).includes(secret), `the comparison result holds ${secret}`);
  }
  const rows = rowsOf(sectionOf(html, 'Every property change')).slice(1);
  const paths = rows.map((r) => text(r.match(/<td>[\s\S]*?<\/td>/)[0]).trim()).sort();
  assert.deepEqual(paths, ['properties.osProfile.adminPassword', 'properties.settings.storage', 'tags.apiToken']);
  for (const r of rows) assert.equal((r.match(/\[secret: value not shown\]/g) ?? []).length, 2, 'both sides are withheld');
  assert.match(text(html), /a changed secret shows as changed without showing either value/);
});

// ---------------------------------------------------------------- network-page.mjs

test('networkModel: the governance sample has 2 networks, 6 subnets, one peering stated by both, and 5 public IPs', () => {
  const { graph } = gov();
  const model = networkModel(graph);
  assert.deepEqual(model.networks.map((n) => n.node.name), ['vnet-hub', 'vnet-prod']);
  assert.deepEqual(model.networks.map((n) => n.addressSpace), ['10.0.0.0/16', '10.1.0.0/16']);
  assert.equal(model.networks.reduce((n, x) => n + x.subnets.length, 0), 6);
  const [hub, prod] = model.networks;
  // Subnets in address order.
  assert.deepEqual(hub.subnets.map((s) => [s.node.name, s.prefix]), [['GatewaySubnet', '10.0.0.0/27'], ['AzureFirewallSubnet', '10.0.1.0/26'], ['snet-shared', '10.0.2.0/24']]);
  assert.deepEqual(prod.subnets.map((s) => [s.node.name, s.prefix]), [['snet-web', '10.1.1.0/24'], ['snet-app', '10.1.2.0/24'], ['snet-data', '10.1.3.0/24']]);
  // What is placed in each subnet: a machine stands for its interface.
  const placed = (s) => s.placed.map((p) => (p.owner ?? p.node).name);
  const [web, app, data] = prod.subnets;
  assert.deepEqual(placed(web), ['nic-orphan', 'vm-web-01', 'vm-web-02']);
  assert.deepEqual(placed(app), ['vm-app-01']);
  assert.deepEqual(placed(data), ['pe-kv-prod-atlas', 'pe-stprodatlasdata']);
  const vm1 = web.placed.find((p) => p.owner?.name === 'vm-web-01');
  assert.equal(vm1.node.name, 'nic-vm-web-01', 'the interface is kept beside the machine');
  assert.deepEqual(vm1.publicIps.map((p) => p.name), ['pip-vm-web-01']);
  assert.match(vm1.privateIp, /^10\.1\.1\.\d+$/);
  assert.deepEqual(web.placed.find((p) => p.owner?.name === 'vm-web-02').publicIps, []);
  assert.equal(web.placed.find((p) => p.node.name === 'nic-orphan').owner, null);
  assert.deepEqual(placed(hub.subnets[0]), ['vgw-hub']);
  assert.deepEqual(placed(hub.subnets[1]), ['afw-hub']);
  assert.deepEqual(placed(hub.subnets[2]), []);
  // Guards.
  assert.deepEqual(web.securityGroups.map((n) => n.name), ['nsg-web']);
  assert.deepEqual(app.securityGroups.map((n) => n.name), ['nsg-app']);
  assert.deepEqual(data.securityGroups, []);
  assert.deepEqual(web.routeTables.map((n) => n.name), ['rt-prod']);
  assert.deepEqual(data.routeTables, []);
  assert.deepEqual(web.natGateways, []);

  // One peering pair, stated by both networks, with both source fields.
  assert.equal(model.peerings.length, 1);
  const [pair] = model.peerings;
  assert.deepEqual([pair.a.name, pair.b.name].sort(), ['vnet-hub', 'vnet-prod']);
  assert.equal(pair.both, true);
  assert.equal(pair.fields.length, 2);
  assert.ok(pair.fields.every((f) => /virtualNetworkPeerings\[0\]\.properties\.remoteVirtualNetwork\.id/.test(f.field) && f.line > 0));
  assert.deepEqual(hub.peers.map((n) => n.name), ['vnet-prod']);
  assert.deepEqual(prod.peers.map((n) => n.name), ['vnet-hub'], 'a peer is listed once though both sides state it');
  assert.equal(hub.dnsZones.length, 1);
  assert.equal(prod.dnsZones.length, 1);

  // Public IP addresses, each with what uses it.
  assert.deepEqual(model.publicIps.map((p) => [p.node.name, p.usedBy.map((u) => u.name)]), [
    ['pip-afw-hub', ['afw-hub']], ['pip-lb-web', ['lb-web']], ['pip-unused', []], ['pip-vm-web-01', ['nic-vm-web-01']], ['pip-vpn-hub', ['vgw-hub']],
  ]);
  // Gateways and routes.
  assert.deepEqual(model.connections.map((c) => [c.from.name, c.kind, c.to.name]).sort(), [['cn-headquarters', 'gateway', 'vgw-hub'], ['cn-headquarters', 'local-gateway', 'lgw-headquarters']]);
  assert.ok(model.connections.every((c) => c.evidence?.field));
  assert.equal(model.routes.length, 1);
  assert.deepEqual([model.routes[0].from.name, model.routes[0].to.name, model.routes[0].inferred], ['rt-prod', 'afw-hub', true]);
  assert.ok(model.routes[0].reason, 'an inferred next hop gives its reason');
});

test('networkModel: a peering stated by one side only, a peer outside the inventory, and no network at all', () => {
  // One-sided: the hub no longer states the peering.
  const oneSided = gov().inventory;
  oneSided.resources.find((r) => r.name === 'vnet-hub').properties.virtualNetworkPeerings = [];
  let model = networkModel(fromInventory(oneSided).graph);
  assert.equal(model.peerings.length, 1);
  assert.equal(model.peerings[0].both, false);
  assert.equal(model.peerings[0].fields.length, 1);
  assert.deepEqual(model.networks.map((n) => n.peers.map((p) => p.name)), [['vnet-prod'], ['vnet-hub']], 'both networks still show the peer');

  // The peer is not in the inventory.
  const missing = gov().inventory;
  missing.resources = missing.resources.filter((r) => r.name !== 'vnet-hub');
  const { graph } = fromInventory(missing);
  model = networkModel(graph);
  assert.deepEqual(model.networks.map((n) => n.node.name), ['vnet-prod'], 'a network that was not read is not drawn as a network');
  assert.equal(model.peerings.length, 1);
  assert.equal(model.peerings[0].both, false);
  const far = [model.peerings[0].a, model.peerings[0].b].find((n) => n.name === 'vnet-hub');
  assert.equal(far.status, 'unresolved');
  const html = networkPage({ graph, inventory: missing, detailsHref: (n) => `details.html#${n.name}` });
  assert.match(text(html), /Peered with vnet-hub \(not in inventory\)/);
  assert.match(text(html), /Stated by one network only/);
  assert.doesNotMatch(html, /href="details\.html#vnet-hub"/, 'a resource that was not read has no details to link to');
  assert.match(html, /href="details\.html#vnet-prod"/);

  // The same narrowed to one subscription: the peer comes along as context.
  const narrowed = selectGraph(gov().graph, { account: SUB_PROD }).graph;
  model = networkModel(narrowed);
  assert.equal(model.peerings.length, 1);
  assert.deepEqual(model.networks.map((n) => n.node.name), ['vnet-hub', 'vnet-prod']);

  // No network.
  const none = subgraph(gov().graph, (n) => n.scope.group === 'rg-hub-monitor', { neighbours: false });
  model = networkModel(none);
  assert.deepEqual([model.networks.length, model.peerings.length, model.connections.length, model.routes.length, model.publicIps.length], [0, 0, 0, 0, 0]);
  const empty = text(networkPage({ graph: none, inventory: gov().inventory }));
  assert.match(empty, /No virtual network is in this inventory\./);
  assert.match(empty, /No public IP address\./);
});

test('networkPage: networks, subnets and what is in them, peerings, gateways, routes and public addresses', () => {
  const loaded = gov();
  const html = networkPage({ ...loaded, generator: 'SpartanAtlas test', iconDataUri: ICON, detailsHref: (n) => `details.html#${encodeURIComponent(n.name)}` });
  const plain = text(html);
  assert.match(html, /<title>Network topology: management group mg-atlas, 2 subscriptions<\/title>/);
  assertOffline(html, 'network page');
  for (const heading of ['Virtual networks (2)', 'Peerings (1)', 'Gateways and connections (2)', 'Next hops (1)', 'Public IP addresses (5)']) sectionOf(html, heading);
  // The overview drawing: one box per network and a line for the peering, drawn inline.
  const svg = html.match(/<svg class="map"[\s\S]*?<\/svg>/)[0];
  assert.equal((svg.match(/<rect /g) ?? []).length, 2);
  assert.equal((svg.match(/<line /g) ?? []).length, 1);
  assert.match(svg, /aria-label="2 virtual networks and 1 peering"/);
  assert.match(svg, /<title>vnet-(prod|hub) peered with vnet-(prod|hub)<\/title>/);
  // Network cards.
  assert.equal((html.match(/<article class="net"/g) ?? []).length, 2);
  assert.equal((html.match(/<section class="subnet">/g) ?? []).length, 6);
  for (const s of ['GatewaySubnet 10.0.0.0/27', 'AzureFirewallSubnet 10.0.1.0/26', 'snet-shared 10.0.2.0/24', 'snet-web 10.1.1.0/24', 'snet-app 10.1.2.0/24', 'snet-data 10.1.3.0/24', 'vnet-hub 10.0.0.0/16', 'vnet-prod 10.1.0.0/16']) assert.ok(plain.includes(s), s);
  assert.match(plain, /Peered with vnet-hub/);
  assert.match(plain, /Private DNS: privatelink\.blob\.core\.windows\.net/);
  const subnet = (name) => html.match(new RegExp(`<section class="subnet"><h4>(?:<a [^>]*>)?${name}[\\s\\S]*?</section>`))[0];
  assert.match(text(subnet('snet-web')), /Security group: nsg-web · Route table: rt-prod/);
  assert.match(text(subnet('snet-web')), /vm-web-01 Virtual machine through nic-vm-web-01 10\.1\.1\.\d+ public IP/);
  assert.match(subnet('snet-web'), /<li class="public">(?:<a [^>]*>)?vm-web-01/);
  assert.doesNotMatch(subnet('snet-web'), /<li class="public">(?:<a [^>]*>)?vm-web-02/);
  assert.match(text(subnet('snet-data')), /No network security group on this subnet/);
  assert.match(text(subnet('snet-shared')), /Nothing in this inventory is placed here/);
  // The warning names ordinary subnets without a security group, not the platform subnets that cannot have one.
  const warning = plain.match(/(\d+) subnets? without a network security group: ([^.]*)\./);
  assert.deepEqual(warning[2].split(', ').sort(), ['snet-data', 'snet-shared']);
  assert.equal(Number(warning[1]), 2);
  assert.match(plain, /This can be intended/);
  // Tables.
  const peer = text(sectionOf(html, 'Peerings (1)'));
  assert.match(peer, /Both networks state it/);
  assert.match(peer, /Both networks state it Yes /, 'the peering crosses a subscription boundary');
  assert.match(peer, /virtualNetworkPeerings\[0\]\.properties\.remoteVirtualNetwork\.id line \d+/);
  const hops = text(sectionOf(html, 'Next hops (1)'));
  assert.match(hops, /rt-prod Route table afw-hub Azure Firewall Inferred/);
  const pips = rowsOf(sectionOf(html, 'Public IP addresses (5)')).slice(1).map((r) => text(r).trim());
  assert.equal(pips.length, 5);
  assert.match(pips.find((r) => r.startsWith('pip-unused')), /not attached$/);
  assert.match(pips.find((r) => r.startsWith('pip-vm-web-01')), /rg-prod-web · westus3 nic-vm-web-01 Network interface$/);
  assert.match(plain, /Whether it is reachable depends on its security rules/, 'a public IP is not called reachable');
  // Links to details, when the caller has details pages.
  assert.match(html, /<a href="details\.html#vnet-prod">vnet-prod<\/a>/);
  assert.doesNotMatch(networkPage(loaded), /<a href="details\.html/);
});

test('networkPage: older samples render, and a single network has no overview drawing', () => {
  for (const name of ['azure-vm-subnet', 'azure-subscription', 'azure-enterprise']) {
    const loaded = sample(name);
    const model = networkModel(loaded.graph);
    const html = networkPage(loaded);
    assert.ok(model.networks.length >= 1, name);
    assert.equal((html.match(/<article class="net"/g) ?? []).length, model.networks.length, name);
    assert.equal((html.match(/<section class="subnet">/g) ?? []).length, model.networks.reduce((n, x) => n + x.subnets.length, 0), name);
    sectionOf(html, `Virtual networks (${model.networks.length})`);
    sectionOf(html, `Public IP addresses (${model.publicIps.length})`);
    assert.equal(/<svg class="map"/.test(html), model.networks.length >= 2 || model.connections.length > 0, `${name}: overview drawing only when there is something to relate`);
    for (const net of model.networks) for (const s of net.subnets) assert.ok(html.includes(esc(s.node.name)), `${name}: ${s.node.name}`);
    assertOffline(html, `${name} network page`);
  }
});

// ---------------------------------------------------------------- explorer-page.mjs

const explorerOf = (graph, extra = {}) => explorerPage({
  graph, title: 'Explore: test', subtitle: 'Search and trace.', relationText: RELATIONSHIP_TEXT,
  direction: { ...DEPENDENCY_DIRECTION, default: DEFAULT_DEPENDENCY_DIRECTION }, generator: 'SpartanAtlas test', iconDataUri: ICON, ...extra,
});

test('explorerPage: one offline page with the whole graph embedded as data', () => {
  const { graph } = gov();
  const headline = new Map([[node(graph, 'vm-web-01').id, 'Standard_D4s_v5 · Linux']]);
  const html = explorerOf(graph, {
    headline, backLink: { href: 'index.html', label: 'All resource groups' },
    diagramHref: (n) => (n.scope?.group === 'rg-prod-web' ? 'groups/rg-prod-web.html' : null),
    detailsHref: (n) => (n.status === 'resolved' ? `details.html#r-${n.name}` : null),
  });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>Explore: test<\/title>/);
  assert.match(html, /<p class="back"><a href="index\.html">← All resource groups<\/a><\/p>/);
  assertOffline(html, 'explorer');
  assert.equal((html.match(/<script\b/g) ?? []).length, 2, 'the data block and one script');
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2);

  const { data } = explorerData(html);
  assert.equal(data.nodes.length, graph.nodes.length);
  assert.equal(data.edges.length, graph.edges.length);
  // Nodes keep the graph's order, so a link's ends are positions in the node list.
  assert.deepEqual(data.nodes.map((n) => n.id), graph.nodes.map((n) => n.nativeId ?? n.id));
  for (const [i, e] of graph.edges.entries()) {
    assert.equal(graph.nodes[data.edges[i].f].id, e.from);
    assert.equal(graph.nodes[data.edges[i].t].id, e.to);
    assert.equal(data.edges[i].k, e.kind);
    assert.equal(data.edges[i].i, e.derivation === 'inferred' ? 1 : 0);
    assert.equal(data.edges[i].e, e.evidence?.[0]?.field ?? '');
  }
  const vm = data.nodes.find((n) => n.n === 'vm-web-01');
  assert.deepEqual({ t: vm.t, ty: vm.ty, c: vm.c, g: vm.g, a: vm.a, r: vm.r, s: vm.s, h: vm.h, d: vm.d, p: vm.p }, {
    t: 'Virtual machine', ty: 'microsoft.compute/virtualmachines', c: 'compute', g: 'rg-prod-web', a: 'Atlas Outfitters Production', r: 'westus3', s: 1,
    h: 'Standard_D4s_v5 · Linux', d: 'groups/rg-prod-web.html', p: 'details.html#r-vm-web-01',
  });
  assert.deepEqual(vm.tg, { env: 'prod', owner: 'web-team', costCenter: 'CC-2001' });
  const vmFindings = graph.findings.filter((f) => f.node === node(graph, 'vm-web-01').id);
  assert.equal(vm.f.length, vmFindings.length);
  assert.deepEqual(vm.f.map((f) => f.c).sort(), vmFindings.map((f) => f.certainty).sort(), 'each finding keeps whether it was reported or is potential');
  assert.equal(vm.sv, Math.max(...vmFindings.map((f) => ({ high: 3, medium: 2, low: 1, info: 0 })[f.severity])));
  const hubVnet = data.nodes.find((n) => n.n === 'vnet-hub');
  assert.deepEqual([hubVnet.d, hubVnet.h, hubVnet.a], ['', '', 'Atlas Outfitters Shared Services']);
  assert.equal(data.nodes.find((n) => n.f.length === 0).sv, -1);
  // Findings on a scope rather than a resource.
  assert.equal(data.loose.length, graph.findings.filter((f) => f.node == null).length);
  assert.ok(data.loose.some((f) => /rg-prod-sandbox/.test(f.x)));
  // Wording and direction tables for the script.
  assert.equal(data.rel['network-interface'], RELATIONSHIP_TEXT['network-interface']);
  assert.equal(data.dir.default, DEFAULT_DEPENDENCY_DIRECTION);
  for (const kind of new Set(graph.edges.map((e) => e.kind))) assert.ok(data.rel[kind], `wording for ${kind}`);

  // The page says a possible impact is not a prediction.
  assert.match(html, /potential|could be affected|may/i);
  assert.doesNotMatch(text(html), /\bwill (fail|break|go down)\b/i);
});

test('explorerPage: resources that were not read are marked, and defaults need no optional argument', () => {
  const inventory = gov().inventory;
  inventory.resources = inventory.resources.filter((r) => r.name !== 'vnet-hub');
  const { graph } = fromInventory(inventory);
  const html = explorerPage({ graph, title: 'T', subtitle: 'S' });
  const { data } = explorerData(html);
  const hub = data.nodes.find((n) => n.n === 'vnet-hub');
  assert.equal(hub.s, 0);
  assert.deepEqual([hub.d, hub.p, hub.h], ['', '', '']);
  assert.equal(data.nodes.filter((n) => n.s === 0).length, graph.nodes.filter((n) => n.status === 'unresolved').length);
  assert.doesNotMatch(html, /class="back"/);
  assert.doesNotMatch(html, /rel="icon"/);
  assert.match(html, /<meta name="generator" content="SpartanAtlas">/);
  // An empty graph is still a page.
  const empty = explorerPage({ graph: { ...graph, nodes: [], edges: [], groups: [], findings: [], permissions: [] }, title: 'Empty', subtitle: '' });
  assert.deepEqual(explorerData(empty).data.nodes, []);
});

test('explorerPage: hostile names cannot leave the data block or the markup around it', () => {
  const { graph } = gov();
  const hostile = '</script><script>alert(1)</script>';
  const comment = '<!-- <script> -->';
  const separators = 'line\u2028separator\u2029paragraph';
  const g = structuredClone(graph);
  g.nodes[0].name = hostile;
  g.nodes[1].name = '<img src=x onerror=alert(1)>';
  g.nodes[2].name = comment;
  g.nodes[3].name = separators;
  g.nodes[4].details = { ...g.nodes[4].details, tags: { '</script>': hostile, 'a"b': 'c\\d' } };
  g.findings[0].title = hostile;
  g.findings[0].detail = '<svg onload=alert(1)>';
  g.edges[0].reason = hostile;
  const html = explorerOf(g, {
    title: hostile, subtitle: '<b>bold</b>', generator: '"><script>alert(2)</script>',
    backLink: { href: '"><script>alert(3)</script>', label: hostile },
    headline: new Map([[g.nodes[5].id, hostile]]),
    diagramHref: () => 'x.html"><script>alert(4)</script>', detailsHref: () => hostile,
    relationText: { ...RELATIONSHIP_TEXT, subnet: hostile },
  });
  // Exactly the two script elements the page writes, and nothing else that looks like one.
  assert.deepEqual(html.match(/<script\b[^>]*>/g), ['<script type="application/json" id="atlas-data">', '<script>']);
  assert.equal((html.match(/<\/script/gi) ?? []).length, 2);
  assert.ok(!html.includes('<script>alert('));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<svg onload'));
  assert.ok(!html.includes('<b>bold</b>'));
  assert.equal((html.match(/<title>/g) ?? []).length, 1);
  assert.ok(html.includes('<title>&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>'));
  const { raw, data } = explorerData(html);
  assert.ok(!raw.includes('<'), 'no "<" in the data block, so neither "</script" nor "<!--" can occur');
  assert.ok(!/[\u2028\u2029]/.test(raw), 'line and paragraph separators are escaped');
  // And the data is unchanged by the escaping.
  assert.equal(data.nodes[0].n, hostile);
  assert.equal(data.nodes[1].n, '<img src=x onerror=alert(1)>');
  assert.equal(data.nodes[2].n, comment);
  assert.equal(data.nodes[3].n, separators);
  assert.deepEqual(data.nodes[4].tg, { '</script>': hostile, 'a"b': 'c\\d' });
  assert.equal(data.nodes[5].h, hostile);
  assert.equal(data.nodes[0].p, hostile);
  assert.equal(data.rel.subnet, hostile);
  assert.equal(data.edges[0].w, hostile);
  assertOffline(html, 'hostile explorer');
});

test('explorerPage: its script only reads the embedded data and builds text, never markup, from it', () => {
  const html = explorerOf(gov().graph);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(script.length > 2000);
  assert.match(script, /JSON\.parse\(document\.getElementById\('atlas-data'\)\.textContent\)/);
  assert.doesNotMatch(script, /\bfetch\b|XMLHttpRequest|WebSocket|sendBeacon|EventSource|navigator\.|\bimport\b|localStorage|sessionStorage|document\.cookie|indexedDB|postMessage|window\.open|location\.(href|assign|replace)\s*[=(]/);
  assert.doesNotMatch(script, /\beval\s*\(|new Function|setTimeout\s*\(\s*["'`]|setInterval\s*\(\s*["'`]|document\.write/);
  // Names, tags and findings come from the inventory: they are put in the page as text nodes.
  assert.doesNotMatch(script, /\.innerHTML\s*[+]?=(?!\s*(''|""))|\.outerHTML\s*=|insertAdjacentHTML/, 'data is never written as HTML');
  assert.doesNotMatch(script.replace(/http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|1999\/xhtml)/g, ''), /https?:\/\/|wss?:\/\//);
});

// ---------------------------------------------------------------- index-page.mjs

const counts = (resources, extra = {}) => ({ resources, links: resources + 1, crossGroupLinks: 1, unresolved: 0, inferred: 0, ...extra });

test('indexPage: one table per subscription when there are several, one table otherwise', () => {
  const groups = [
    { name: 'rg-shared', account: 'Zeta Subscription', href: 'groups/rg-shared.html', detailsHref: 'groups/rg-shared.details.html', counts: counts(4, { findings: 2 }) },
    { name: 'rg-shared', account: 'Alpha Subscription', href: 'groups/rg-shared-2.html', detailsHref: 'groups/rg-shared-2.details.html', counts: counts(3, { findings: 0 }) },
    { name: 'rg-apps', account: 'Alpha Subscription', href: 'groups/rg-apps.html', detailsHref: 'groups/rg-apps.details.html', counts: counts(9, { findings: 5 }) },
    { name: 'rg-empty', account: 'Zeta Subscription', counts: { resources: 0, links: 0, crossGroupLinks: 0, unresolved: 0, inferred: 0, findings: 0 } },
  ];
  const pages = [
    { href: 'explore.html', label: 'Explore', text: 'Search, filter and trace.' },
    { href: 'summary.html', label: 'Executive summary', text: 'What exists.' },
  ];
  const html = indexPage({ title: 'Azure: 2 subscriptions', subtitle: 'Fictional sample.', groups, pages, totals: { resources: 16, links: 20, groups: 4 }, iconDataUri: ICON, generator: 'SpartanAtlas test', detailsHref: 'details.html' });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>Azure: 2 subscriptions<\/title>/);
  assert.match(html, /16 resources and 20 links in 4 resource groups across 2 subscriptions\./);
  assertOffline(html, 'index');
  assert.equal((html.match(/<script\b/g) ?? []).length, 0, 'the index has no script');

  // Two tables, subscriptions in name order, each with its own groups.
  const tables = html.match(/<table>[\s\S]*?<\/table>/g);
  assert.equal(tables.length, 2);
  assert.match(tables[0], /<caption><span class="eyebrow">Subscription<\/span> Alpha Subscription<\/caption>/);
  assert.match(tables[1], /<caption><span class="eyebrow">Subscription<\/span> Zeta Subscription<\/caption>/);
  const links = (t) => [...t.matchAll(/<th scope="row"><a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(links(tables[0]), [['groups/rg-shared-2.html', 'rg-shared'], ['groups/rg-apps.html', 'rg-apps']]);
  assert.deepEqual(links(tables[1]), [['groups/rg-shared.html', 'rg-shared']]);
  // The same group name appears in both, each linking to its own diagram and details.
  assert.match(tables[0], /<a href="groups\/rg-shared-2\.details\.html" aria-label="Resource details for rg-shared">Details<\/a>/);
  assert.match(tables[1], /<a href="groups\/rg-shared\.details\.html" aria-label="Resource details for rg-shared">Details<\/a>/);
  // An empty group is listed, marked, and not linked.
  assert.match(tables[1], /<th scope="row">rg-empty <span class="tagline">empty<\/span><\/th>/);
  assert.doesNotMatch(html, /href="[^"]*rg-empty/);
  // Counts, with a findings column because the inventory has findings.
  assert.match(tables[0], /<th scope="col">Findings<\/th>/);
  const row = tables[0].match(/<tr>\s*<th scope="row"><a href="groups\/rg-apps\.html">[\s\S]*?<\/tr>/)[0];
  assert.deepEqual([...row.matchAll(/<td>(\d+)<\/td>/g)].map((m) => Number(m[1])), [9, 10, 1, 0, 5]);
  // Cards for the other pages, and the all-resources details link.
  assert.match(html, /<li><a href="explore\.html"><strong>Explore<\/strong><span>Search, filter and trace\.<\/span><\/a><\/li>/);
  assert.match(html, /<li><a href="summary\.html"><strong>Executive summary<\/strong>/);
  assert.match(html, /<a href="details\.html">Resource details for every group<\/a>/);
  assert.match(html, /stays on this computer/);

  // One subscription (or none named): a single "Resource groups" table, no findings column without findings.
  const single = indexPage({
    title: 'Azure: Fictional', subtitle: 'S', totals: { resources: 7, links: 6, groups: 2 }, generator: 'g',
    groups: [{ name: 'rg-a', href: 'groups/rg-a.html', counts: counts(4) }, { name: 'rg-b', href: 'groups/rg-b.html', counts: counts(3) }],
  });
  assert.equal((single.match(/<table>/g) ?? []).length, 1);
  assert.match(single, /<caption>Resource groups<\/caption>/);
  assert.doesNotMatch(single, /across \d+ subscriptions/);
  assert.doesNotMatch(single, /<th scope="col">Findings<\/th>/);
  assert.doesNotMatch(single, /class="cards"/);
  assert.doesNotMatch(single, /Resource details for every group/);
  assert.doesNotMatch(single, /rel="icon"/);
  const sameAccount = indexPage({ title: 'T', subtitle: 'S', totals: { resources: 1, links: 0, groups: 1 }, generator: 'g', groups: [{ name: 'rg-a', account: 'Only One', href: 'a.html', counts: counts(1) }] });
  assert.match(sameAccount, /<caption>Resource groups<\/caption>/);
});

test('indexPage: names, titles and addresses are escaped', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const script = '</title><script>alert(1)</script>';
  const html = indexPage({
    title: script, subtitle: hostile, generator: `"${hostile}`, detailsHref: `d.html?"${hostile}`,
    totals: { resources: 2, links: 1, groups: 2 },
    groups: [
      { name: hostile, account: script, href: `groups/x.html?"${hostile}`, detailsHref: `groups/x.details.html?"${hostile}`, counts: counts(1) },
      { name: script, account: hostile, counts: counts(0) },
    ],
    pages: [{ href: `e.html?"${hostile}`, label: hostile, text: script }],
  });
  assert.ok(!html.includes(hostile));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.equal((html.match(/<script\b/gi) ?? []).length, 0);
  assert.equal((html.match(/<img\b/gi) ?? []).length, 0);
  assert.equal((html.match(/<title>/g) ?? []).length, 1);
  assert.equal((html.match(/<\/title>/g) ?? []).length, 1);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('href="groups/x.html?&quot;&lt;img src=x onerror=alert(1)&gt;"'));
  assert.ok(html.includes('<caption><span class="eyebrow">Subscription</span> &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</caption>'));
  assertOffline(html, 'hostile index');
});

// ---------------------------------------------------------------- comparison when one side has no governance data

test('compareSnapshots: governance parts read on one side only are not compared, and nothing is called resolved or removed', () => {
  const full = gov();
  const stripped = structuredClone(full.inventory);
  delete stripped.governance;
  delete stripped.sections;
  const bare = fromInventory(stripped);
  assert.ok(full.graph.permissions.length > 0 && full.graph.findings.some((f) => f.certainty === 'reported'));

  // Later inventory has no governance data: nothing was resolved, nothing was removed.
  const lost = compareSnapshots({ before: full, after: bare });
  assert.equal(lost.summary.findings.resolved, 0);
  assert.deepEqual(lost.findings.resolved, []);
  assert.equal(lost.summary.permissions.removed, 0);
  assert.deepEqual(lost.permissions.removed, []);
  assert.ok(!lost.links.removed.some((e) => e.kind === 'role'), 'a link that exists only through a role assignment is not "removed"');
  assert.deepEqual([lost.summary.resources.added, lost.summary.resources.removed, lost.summary.resources.modified], [0, 0, 0]);
  assert.ok(lost.notes.length > 0);
  assert.ok(lost.notes.every((n) => /not compared/.test(n)), lost.notes.join(' | '));
  const notes = lost.notes.join(' ');
  assert.match(notes, /earlier/);
  assert.match(notes, /role assignments/i);
  assert.match(notes, /Advisor/);
  assert.match(notes, /Policy/);
  assert.match(notes, /Defender/);

  // The other way round: nothing is "new" or "added" either.
  const gained = compareSnapshots({ before: bare, after: full });
  assert.equal(gained.summary.permissions.added, 0);
  assert.equal(gained.summary.permissions.removed, 0);
  assert.equal(gained.summary.findings.resolved, 0);
  assert.ok(!gained.findings.added.some((f) => f.certainty === 'reported'), 'a finding Azure reported is not "new" when the earlier inventory never asked Azure');
  assert.ok(!gained.links.added.some((e) => e.kind === 'role'));
  assert.ok(gained.notes.some((n) => /not compared/.test(n) && /later/.test(n)));

  // Findings read from configuration exist on both sides and are still compared.
  const potential = (g) => g.findings.filter((f) => f.certainty === 'potential' && f.kind !== 'permission').length;
  assert.equal(potential(full.graph), potential(bare.graph));

  assert.doesNotMatch(changeReport({ diff: lost }), /class="chg added">resolved</);

  // One part only.
  const noRoles = structuredClone(full.inventory);
  delete noRoles.governance.roleAssignments;
  delete noRoles.sections.roleAssignments;
  const partial = compareSnapshots({ before: full, after: fromInventory(noRoles) });
  assert.equal(partial.summary.permissions.removed, 0);
  assert.equal(partial.summary.findings.resolved, 0);
  assert.equal(partial.notes.length, 1);
  assert.match(partial.notes[0], /role assignments.*not compared/i);
});

test('changeReport: shows the notes about parts that were not compared', () => {
  // Without the note, the report's "No finding appeared or was resolved." and "No role assignment
  // was added or removed" read as a comparison that was made. The command line prints the notes;
  // the report is what gets passed on.
  const full = gov();
  const stripped = structuredClone(full.inventory);
  delete stripped.governance;
  delete stripped.sections;
  const diff = compareSnapshots({ before: full, after: fromInventory(stripped) });
  assert.ok(diff.notes.length > 0);
  const plain = text(changeReport({ diff }));
  for (const note of diff.notes) assert.ok(plain.includes(note), `the change report does not carry the note: ${note}`);
});

// ---------------------------------------------------------------- facts.mjs: redact, redactText

test('redact: every shape a secret can take is replaced, and ordinary settings are kept', () => {
  const S = (n) => `FictionalSecretValue${String(n).padStart(2, '0')}x`;
  const input = {
    adminPassword: S(1),
    appSettings: [{ name: 'DB_PASSWORD', value: S(2) }, { name: 'ApiKey', value: S(3) }, { name: 'LOG_LEVEL', value: 'verbose' }],
    keys: [S(4), S(5)],
    secrets: { db: S(6), cache: S(7) },
    authorizationKey: S(8),
    serviceKey: S(9),
    customData: Buffer.from(`#cloud-config ${S(10)}`).toString('base64'),
    protectedSettings: { script: S(11), commandToExecute: `run ${S(12)}` },
    repoUrl: `https://deploy:${S(13)}@git.example.invalid/repo.git`,
    header: `Bearer ${S(14)}abcdefgh`,
    note: `token ghp_${'a1B2'.repeat(8)} in text`,
    slack: `xoxb-${'1234567890-'.repeat(2)}${S(15)}`,
    aws: 'AKIAIOSFODNN7EXAMPLE',
    connection: `Server=tcp:x.example.invalid;Password=${S(16)};`,
    sas: `https://st.example.invalid/c?sv=1&sig=${S(17)}`,
    pem: `-----BEGIN RSA PRIVATE KEY-----\n${S(18)}\n-----END RSA PRIVATE KEY-----`,
    // Not secrets.
    permissions: { secrets: ['get', 'list'], keys: ['get'], certificates: ['get'] },
    osProfile: { adminUsername: 'atlasadmin', secrets: [{ sourceVault: { id: '/subscriptions/x/vaults/kv' }, vaultCertificates: [{ certificateUrl: 'https://kv.example.invalid/secrets/cert/1' }] }], linuxConfiguration: { disablePasswordAuthentication: true } },
    encryption: { keySource: 'Microsoft.Storage', keyVaultProperties: { keyName: 'cmk', keyVersion: '7', keyVaultUri: 'https://kv.example.invalid/' } },
    tokenEndpoint: 'https://login.example.invalid/oauth2/token',
    publicNetworkAccess: 'Enabled', keyExpirationPeriodInDays: 90, vmSize: 'Standard_B2s', addressPrefix: '10.0.0.0/16',
  };
  const { value, secrets } = redact(input);
  const out = JSON.stringify(value);
  for (let n = 1; n <= 18; n++) assert.ok(!out.includes(S(n)), `secret ${n} is still there: ${out.slice(Math.max(0, out.indexOf(S(n)) - 80), out.indexOf(S(n)) + 30)}`);
  assert.ok(!out.includes('AKIAIOSFODNN7EXAMPLE'));
  assert.ok(!out.includes('ghp_'));
  assert.ok(!out.includes(Buffer.from(`#cloud-config ${S(10)}`).toString('base64')));
  // What was removed is named by its path, so a reader knows a value exists.
  for (const path of ['adminPassword', 'appSettings[0].value', 'appSettings[1].value', 'keys[0]', 'keys[1]', 'secrets.db', 'secrets.cache', 'authorizationKey', 'serviceKey', 'customData', 'repoUrl', 'header', 'connection', 'sas', 'pem']) {
    assert.ok(secrets.includes(path), `${path} is listed as withheld (listed: ${secrets.join(', ')})`);
  }
  assert.ok(secrets.some((p) => p.startsWith('protectedSettings')));
  // Kept as they were.
  assert.deepEqual(value.appSettings[2], { name: 'LOG_LEVEL', value: 'verbose' });
  assert.deepEqual(value.appSettings.map((a) => a.name), ['DB_PASSWORD', 'ApiKey', 'LOG_LEVEL'], 'the setting names stay');
  assert.deepEqual(value.permissions, input.permissions);
  assert.deepEqual(value.osProfile, input.osProfile);
  assert.deepEqual(value.encryption, input.encryption);
  assert.equal(value.tokenEndpoint, input.tokenEndpoint);
  assert.deepEqual([value.publicNetworkAccess, value.keyExpirationPeriodInDays, value.vmSize, value.addressPrefix], ['Enabled', 90, 'Standard_B2s', '10.0.0.0/16']);
  // The input is not changed.
  assert.equal(input.adminPassword, S(1));
});

test('redact: everything inside protectedSettings is withheld, at any depth', () => {
  // protectedSettings is the part of a VM extension that Azure itself treats as secret.
  const input = { properties: { settings: { fileUris: ['https://h.example.invalid/install.sh'] }, protectedSettings: { top: 'FictionalTop01', nested: { storageAccountName: 'FictionalNested02', list: ['FictionalListed03', 'FictionalListed04'], deep: { more: { value: 'FictionalDeep05' } } } } } };
  const { value, secrets } = redact(input);
  const out = JSON.stringify(value);
  for (const secret of ['FictionalTop01', 'FictionalNested02', 'FictionalListed03', 'FictionalListed04', 'FictionalDeep05']) assert.ok(!out.includes(secret), `${secret} inside protectedSettings is shown: ${out}`);
  assert.ok(secrets.length >= 1 && secrets.every((p) => p.startsWith('properties.protectedSettings')));
  assert.deepEqual(value.properties.settings, input.properties.settings, 'ordinary settings beside it are kept');
});

test('redactText: secrets inside a sentence are replaced and the sentence is kept', () => {
  const cases = [
    ['Rotate the key: AccountKey=FictionalKey123== was found in app settings.', 'FictionalKey123'],
    ['Connection uses Password=FictionalPass99; change it.', 'FictionalPass99'],
    ['Shared link https://st.example.invalid/c?sv=1&sig=FictionalSig77abc is public.', 'FictionalSig77abc'],
    ['Clone from https://deploy:FictionalPat55@git.example.invalid/r.git today.', 'FictionalPat55'],
    ['Header "Authorization: Bearer FictionalBearerToken1234567890" is logged.', 'FictionalBearerToken1234567890'],
  ];
  for (const [sentence, secret] of cases) {
    const out = redactText(sentence);
    assert.ok(!out.includes(secret), out);
    assert.ok(out.includes(SECRET_MARK), out);
    assert.equal(out.split(' ')[0], sentence.split(' ')[0], 'the text around the secret is kept');
    assert.ok(out.length > 20);
  }
  assert.equal(redactText('Enable soft delete on the key vault.'), 'Enable soft delete on the key vault.');
  assert.equal(redactText(''), '');
  assert.equal(redactText(null), null);
  assert.equal(redactText(undefined), undefined);

  // Advisor, Policy and Defender text passes through it on the way into the graph and the pages.
  const { inventory } = gov();
  inventory.governance.advisor[0].problem = 'Storage uses AccountKey=FictionalAdvisorKey1== in a setting';
  inventory.governance.advisor[0].solution = 'Remove https://u:FictionalAdvisorPw2@host.example.invalid/ from the pipeline';
  inventory.governance.security[0].name = 'Token Bearer FictionalDefenderToken3456789 found';
  inventory.governance.security[0].description = 'Uses Password=FictionalDefenderPw4;';
  inventory.governance.policy[0].policyDefinitionName = 'deny sig https://x.example.invalid/?sig=FictionalPolicySig5abc';
  const loaded = fromInventory(inventory);
  const everything = [JSON.stringify(loaded.graph), ...Object.values(pagesFor(loaded)), explorerOf(loaded.graph), detailsPage({ ...loaded, title: 'T', subtitle: 'S' })].join('\n');
  for (const secret of ['FictionalAdvisorKey1', 'FictionalAdvisorPw2', 'FictionalDefenderToken3456789', 'FictionalDefenderPw4', 'FictionalPolicySig5abc']) assert.ok(!everything.includes(secret), `${secret} reached the graph or a page`);
  assert.ok(loaded.graph.findings.some((f) => f.title.includes('Storage uses AccountKey=') && f.title.includes(SECRET_MARK)), 'the finding is still there, with the value replaced');
});
