// Child and instance records (discovery's -ResourceDetail): marking, containment, counts,
// coverage rows, comparison, secrets and scale. Every name, ID and address is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { DETAIL_TABLES, detailTableOf } from '../src/providers/azure/detail.mjs';
import { describeAzureType } from '../src/providers/azure/types.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { isChildRecord, resourceCounts, resourceCountText, childRecordsByOwner, withoutChildRecords, notDrawnNote, childOnlyGroups } from '../src/graph/child-records.mjs';
import { toDrawio } from '../src/export/drawio.mjs';
import { buildScene } from '../src/export/diagram-scene.mjs';
import { coverageRows } from '../src/report/shell.mjs';
import { compareSnapshots, readCoverage } from '../src/analysis/diff.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { summaryReport, auditReport } from '../src/report/pages.mjs';
import { graphToArchify } from '../src/render/archify-ir.mjs';
import { keyFacts, SECRET_MARK } from '../src/report/facts.mjs';
import { profileOf } from '../src/providers/registry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUB = '00000000-0000-0000-0000-000000000000';
const P = `/subscriptions/${SUB}/resourceGroups/rg-child/providers`;
const rec = (path, extra = {}) => {
  const parts = path.split('/');
  const types = [parts[0], parts[1]]; for (let i = 3; i < parts.length; i += 2) types.push(parts[i]);
  return { id: `${P}/${path}`, name: parts[parts.length - 1], type: types.join('/').toLowerCase(), location: 'westeurope', resourceGroup: 'rg-child', subscriptionId: SUB, properties: {}, ...extra };
};
const inventory = (resources, extra = {}) => ({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', retrievedAt: '2026-12-05T00:00:00Z', scope: { subscriptionId: SUB }, resources, ...extra });
const load = (inv) => { const text = JSON.stringify(inv, null, 2); return { graph: normalizeAzureInventory(text, { sourcePath: 'inventory.json' }), inventory: inv, text }; };
const named = (graph, name) => graph.nodes.find((n) => n.name === name);
const edge = (graph, from, kind, to) => graph.edges.find((e) => e.from === named(graph, from)?.id && e.kind === kind && e.to === named(graph, to)?.id);
const plain = (html) => html.replace(/<style\b[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const ZONE = rec('Microsoft.Network/dnsZones/contoso.example', { location: 'global' });
const PIP = rec('Microsoft.Network/publicIPAddresses/pip-web', { properties: { ipAddress: '203.0.113.10' } });
const APP = rec('Microsoft.Web/sites/app-contoso', { kind: 'app', properties: { defaultHostName: 'app-contoso.azurewebsites.net', hostNames: ['app-contoso.azurewebsites.net'] } });
const VM = rec('Microsoft.Compute/virtualMachines/vm-avd-0');
const POOL = rec('Microsoft.DesktopVirtualization/hostPools/hp-contoso', { properties: { hostPoolType: 'Pooled' } });
const VAULT = rec('Microsoft.RecoveryServices/vaults/rsv-contoso');
const POLICY = rec('Microsoft.Network/firewallPolicies/afwp-contoso');
const CHILDREN = [
  rec('Microsoft.Network/dnsZones/contoso.example/A/www', { properties: { TTL: 3600, ARecords: [{ ipv4Address: '203.0.113.10' }] } }),
  rec('Microsoft.Network/dnsZones/contoso.example/A/other', { properties: { TTL: 3600, ARecords: [{ ipv4Address: '203.0.113.99' }] } }),
  rec('Microsoft.Network/dnsZones/contoso.example/CNAME/shop', { properties: { TTL: 300, CNAMERecord: { cname: 'app-contoso.azurewebsites.net' } } }),
  rec('Microsoft.Network/dnsZones/contoso.example/TXT/verify', { properties: { TTL: 300 } }),
  rec('Microsoft.DesktopVirtualization/hostPools/hp-contoso/sessionHosts/vm-avd-0.contoso.example', { properties: { resourceId: VM.id, status: 'Available' } }),
  rec('Microsoft.RecoveryServices/vaults/rsv-contoso/backupPolicies/Daily', { properties: { backupManagementType: 'AzureIaasVM' } }),
  rec('Microsoft.RecoveryServices/vaults/rsv-contoso/backupFabrics/Azure/protectionContainers/c1/protectedItems/vm-avd-0', { properties: { sourceResourceId: VM.id, policyId: `${VAULT.id}/backupPolicies/Daily`, protectionState: 'Protected' } }),
  rec('Microsoft.Network/firewallPolicies/afwp-contoso/ruleCollectionGroups/Default', { properties: { priority: 200, ruleCollections: [] } }),
  rec('Microsoft.Web/sites/app-contoso/config/web', { properties: { minTlsVersion: '1.2', ftpsState: 'Disabled', publishingUsername: null, appSettings: null } }),
];
const OWNERS = [ZONE, PIP, APP, VM, POOL, VAULT, POLICY];
const DETAIL_OK = { status: 'ok', count: CHILDREN.length, tables: { dnsresources: { status: 'ok', count: 4 }, desktopvirtualizationresources: { status: 'ok', count: 1 }, recoveryservicesresources: { status: 'ok', count: 2 }, networkresources: { status: 'ok', count: 1 }, appserviceresources: { status: 'ok', count: 1 }, computeresources: { status: 'empty' }, kubernetesconfigurationresources: { status: 'empty' } } };
const full = () => load(inventory([...OWNERS, ...CHILDREN], { sections: { resources: { status: 'ok', count: OWNERS.length }, resourceDetail: DETAIL_OK } }));

test('every type of a detail table is known by its table, and an ordinary type is not', () => {
  for (const [table, types] of Object.entries(DETAIL_TABLES)) for (const t of types) assert.equal(detailTableOf(t), table);
  assert.equal(detailTableOf('Microsoft.Network/dnsZones/A'), 'dnsresources', 'any casing');
  for (const t of ['microsoft.network/dnszones', 'microsoft.compute/virtualmachines', 'microsoft.compute/virtualmachines/extensions', 'microsoft.web/sites', '', null]) assert.equal(detailTableOf(t), null, String(t));
});

test('child records are marked, belong to their resource, and are not members of the group', () => {
  const { graph } = full();
  assert.deepEqual(validateGraph(graph), []);
  const group = graph.groups.find((g) => g.name === 'rg-child');
  for (const c of CHILDREN) {
    const n = graph.nodes.find((x) => x.nativeId.toLowerCase() === c.id.toLowerCase());
    assert.ok(isChildRecord(n), c.name);
    assert.equal(n.details.detailTable, detailTableOf(c.type));
    assert.ok(!group.members.includes(n.id), `${c.name} is not a member of the group`);
    assert.ok(n.details.childOf, `${c.name} has an owner`);
    assert.ok(!isChildRecord(graph.nodes.find((x) => x.id === n.details.childOf)), 'the owner is a resource');
  }
  assert.equal(group.members.length, OWNERS.length);
  for (const o of OWNERS) assert.ok(!isChildRecord(named(graph, o.name)), o.name);
  // A protected item sits under a container that was not read: its owner is the vault above it.
  assert.equal(named(graph, 'vm-avd-0', 0) && graph.nodes.find((n) => n.type.endsWith('/protecteditems')).details.childOf, named(graph, 'rsv-contoso').id);
  assert.deepEqual(resourceCounts(graph), { resources: OWNERS.length, childRecords: CHILDREN.length });
  assert.equal(resourceCountText(graph), `${OWNERS.length} resources and ${CHILDREN.length} child records`);
  assert.equal(childRecordsByOwner(graph).get(named(graph, 'contoso.example').id).length, 4);
});

test('containment is stated by the ID; other links follow the documented fields, and a coincidence makes none', () => {
  const { graph } = full();
  const parent = edge(graph, 'www', 'parent', 'contoso.example');
  assert.equal(parent.derivation, 'reference');
  assert.match(parent.evidence[0].pointer, /\/id$/);
  // DNS A record -> the one public IP address resource with exactly that address: inferred, medium.
  const a = edge(graph, 'www', 'resolves-to', 'pip-web');
  assert.deepEqual([a.derivation, a.basis, a.confidence], ['inferred', 'inferred', 'medium']);
  assert.ok(a.reason);
  assert.ok(!graph.edges.some((e) => e.from === named(graph, 'other').id && e.kind === 'resolves-to'), 'an address nothing has makes no link');
  const c = edge(graph, 'shop', 'resolves-to', 'app-contoso');
  assert.deepEqual([c.derivation, c.basis], ['inferred', 'inferred']);
  // Session host -> its virtual machine and protected item -> source and policy: named by ID.
  const host = graph.nodes.find((n) => n.type.endsWith('/sessionhosts'));
  const item = graph.nodes.find((n) => n.type.endsWith('/protecteditems'));
  const vm = named(graph, 'vm-avd-0');
  for (const [from, kind, to] of [[host.id, 'session-host-machine', vm.id], [item.id, 'protects', vm.id], [item.id, 'backup-policy', named(graph, 'Daily').id]]) {
    const e = graph.edges.find((x) => x.from === from && x.kind === kind && x.to === to);
    assert.equal(e?.derivation, 'reference', kind);
  }
  assert.ok(edge(graph, 'Default', 'parent', 'afwp-contoso'), 'rule collection group -> firewall policy');
  // Same name, no field: a record set called like a resource is not linked to it.
  const twin = load(inventory([ZONE, rec('Microsoft.Storage/storageAccounts/verify'), CHILDREN[3]]));
  const account = twin.graph.nodes.find((n) => n.type === 'microsoft.storage/storageaccounts');
  assert.ok(!twin.graph.edges.some((e) => e.from === account.id || e.to === account.id), 'the storage account called "verify" is linked to nothing');
});

test('labels: the common child types read as what they are, the rest keep a plain label', () => {
  for (const [type, label] of [
    ['microsoft.network/dnszones/a', 'DNS A record set'], ['microsoft.network/dnszones/cname', 'DNS CNAME record set'],
    ['microsoft.desktopvirtualization/hostpools/sessionhosts', 'Virtual Desktop session host'], ['microsoft.web/sites/config', 'App Service configuration'],
    ['microsoft.network/firewallpolicies/rulecollectiongroups', 'Firewall policy rule collection group'], ['microsoft.recoveryservices/vaults/backuppolicies', 'Backup policy'],
  ]) assert.equal(describeAzureType(type).label, label);
  assert.ok(describeAzureType('microsoft.network/dnszones/txt').label, 'an uncurated record type still has a label');
});

test('"What was read": one row, and a line for every table that is not ok; unavailable is not a failure', () => {
  const rows = (sections) => coverageRows(sections).map((r) => r.map((c) => plain(c).trim()));
  const base = { resources: { status: 'ok', count: 7 } };
  assert.ok(!rows(base).some((r) => r[0] === 'Child and instance records'), 'an inventory that says nothing about them gets no row');
  const ok = rows({ ...base, resourceDetail: DETAIL_OK }).find((r) => r[0] === 'Child and instance records');
  assert.equal(ok[1], 'Read');
  assert.match(ok[2], /9 records/);
  assert.match(ok[2], /computeresources: read: nothing returned/);
  assert.ok(!/dnsresources/.test(ok[2]), 'a table that is ok is not listed');
  const partial = rows({ ...base, resourceDetail: { status: 'denied', count: 5, message: '5 of 7 tables were read. Not read: dnsresources.', tables: { dnsresources: { status: 'denied', message: 'The account cannot read <b>DNS</b> record sets.' }, computeresources: { status: 'ok', count: 5 }, desktopvirtualizationresources: { status: 'unavailable', message: 'Not offered in this cloud.' } } } }).find((r) => r[0] === 'Child and instance records');
  // CR-13: 5 records were read, so the part is partly read (it used to say "Not read: access denied").
  assert.equal(partial[1], 'Partly read: 5 records');
  assert.match(partial[2], /5 of 7 tables were read/);
  assert.match(partial[2], /dnsresources: not read: access denied \(The account cannot read &lt;b&gt;DNS&lt;\/b&gt; record sets\.\)/);
  assert.match(partial[2], /desktopvirtualizationresources: not available \(Not offered in this cloud\.\)/);
  // Escaped in the page: the message is text, never markup.
  const html = coverageRows({ ...base, resourceDetail: { status: 'denied', tables: { dnsresources: { status: 'denied', message: '<img src=x>' } } } }).flat().join('');
  assert.ok(!html.includes('<img'));
  // An unavailable table alone leaves the whole part as discovery wrote it.
  const un = rows({ ...base, resourceDetail: { status: 'ok', count: 0, tables: { desktopvirtualizationresources: { status: 'unavailable' } } } }).find((r) => r[0] === 'Child and instance records');
  assert.equal(un[1], 'Read');
  // Carried into the graph as written.
  assert.deepEqual(full().graph.discovery.sections.resourceDetail, DETAIL_OK);
});

test('comparison: a child record the other side did not read is "not compared", never added or removed', () => {
  const snap = (x) => ({ graph: x.graph, inventory: x.inventory });
  const withAll = full();
  const without = load(inventory(OWNERS, { sections: { resources: { status: 'ok', count: OWNERS.length } } }));
  assert.equal(readCoverage(snap(without)).childTables, null);
  assert.equal(readCoverage(snap(withAll)).childTables.dnsresources, 'ok');
  // Later run without the switch: nothing was deleted.
  const later = compareSnapshots({ before: snap(withAll), after: snap(without) });
  assert.deepEqual(later.resources.removed, []);
  assert.equal(later.resources.notCompared.length, CHILDREN.length);
  assert.ok(later.resources.notCompared.every((x) => x.missingFrom === 'later' && x.reason === 'child-records-not-read'));
  assert.ok(later.notes.some((n) => /later inventory did not read child and instance records\. 9 such record\(s\).*not as removed/.test(n)), later.notes.join(' | '));
  assert.ok(!later.links.removed.length, 'their links are left out too');
  // Earlier run without the switch: nothing was created.
  const earlier = compareSnapshots({ before: snap(without), after: snap(withAll) });
  assert.deepEqual(earlier.resources.added, []);
  assert.equal(earlier.resources.notCompared.length, CHILDREN.length);
  assert.ok(earlier.notes.some((n) => /earlier inventory did not read child and instance records.*not as added/.test(n)));
  // One table refused on the later side: only that table's records are held back; a record of a table that was read is removed.
  const dnsDenied = load(inventory([...OWNERS, ...CHILDREN.filter((c) => detailTableOf(c.type) !== 'dnsresources' && !c.type.endsWith('/sessionhosts'))], { complete: false, sections: { resources: { status: 'ok', count: OWNERS.length }, resourceDetail: { ...DETAIL_OK, status: 'denied', tables: { ...DETAIL_OK.tables, dnsresources: { status: 'denied', message: 'no' } } } } }));
  const mixed = compareSnapshots({ before: snap(withAll), after: snap(dnsDenied) });
  assert.deepEqual(mixed.resources.removed.map((n) => n.type), ['microsoft.desktopvirtualization/hostpools/sessionhosts']);
  assert.equal(mixed.resources.notCompared.length, 4);
  assert.ok(mixed.resources.notCompared.every((x) => x.reason === 'child-records-partly-read' && x.node.details.detailTable === 'dnsresources'));
  // The whole detail read failed: discovery writes the entry without `tables`. Nothing of it is compared.
  const failed = load(inventory(OWNERS, { complete: false, sections: { resources: { status: 'ok', count: OWNERS.length }, resourceDetail: { status: 'error', message: 'The detail read stopped.' } } }));
  const afterFailure = compareSnapshots({ before: snap(withAll), after: snap(failed) });
  assert.deepEqual(afterFailure.resources.removed, []);
  assert.equal(afterFailure.resources.notCompared.length, CHILDREN.length);
  // A table with no entry at all is not a table that was read.
  const noEntry = load(inventory(OWNERS, { sections: { resources: { status: 'ok', count: OWNERS.length }, resourceDetail: { status: 'ok', count: 0, tables: { computeresources: { status: 'empty' } } } } }));
  assert.equal(compareSnapshots({ before: snap(withAll), after: snap(noEntry) }).resources.removed.length, 0);
  // Both sides read them: an ordinary comparison.
  const fewer = load(inventory([...OWNERS, ...CHILDREN.slice(1)], { sections: { resources: { status: 'ok', count: OWNERS.length }, resourceDetail: DETAIL_OK } }));
  const plainDiff = compareSnapshots({ before: snap(withAll), after: snap(fewer) });
  assert.deepEqual(plainDiff.resources.removed.map((n) => n.name), ['www']);
  assert.deepEqual(plainDiff.resources.notCompared, []);
  // A hand-made inventory that holds such records without a section did read that table.
  const hand = (list) => load(inventory([...OWNERS, ...list]));
  const handDiff = compareSnapshots({ before: snap(hand(CHILDREN.slice(0, 2))), after: snap(hand(CHILDREN.slice(1, 2))) });
  assert.deepEqual(handDiff.resources.removed.map((n) => n.name), ['www']);
});

test('reports: counted apart from resources, listed under their resource, not drawn in group diagrams', () => {
  const { graph, inventory: inv } = full();
  const details = detailsPage({ graph, inventory: inv, title: 'Details', generator: 'SpartanAtlas test' });
  const text = plain(details);
  assert.match(text, /7 in 1 resource group, and 9 child records listed under them/);
  assert.match(text, /Child and instance records 4/, 'the zone lists its four record sets');
  assert.match(text, /www\s+DNS A record set\s+Addresses: 203\.0\.113\.10/);
  assert.equal((details.match(/<section class="resource /g) ?? []).length, OWNERS.length, 'a child record has no resource section of its own');
  assert.match(details, /Content-Security-Policy/);
  const summary = plain(summaryReport({ graph, inventory: inv, generator: 'SpartanAtlas test' }));
  assert.match(summary, /7 resources and 9 child records in 1 resource group/);
  const audit = plain(auditReport({ graph, inventory: inv, generator: 'SpartanAtlas test' }));
  assert.match(audit, /Resource inventory \(7 resources and 9 child records\)/);
  assert.match(audit, /Child and instance records\s+Read/);
  // A child record whose resource was not read is still listed, in a block of its own.
  const orphan = load(inventory([PIP, CHILDREN[0]]));
  assert.match(plain(detailsPage({ graph: orphan.graph, inventory: orphan.inventory, title: 'D', generator: 'SpartanAtlas test' })), /Child records whose resource is not in this inventory/);
  // The classic diagram draws the seven resources and nothing else.
  const ir = graphToArchify(graph, { output: 'x.html', title: 'T' });
  const drawn = JSON.stringify(ir);
  assert.equal(withoutChildRecords(graph).nodes.length, graph.nodes.length - CHILDREN.length);
  for (const c of ['www', 'shop', 'verify', 'Daily']) assert.ok(!drawn.includes(`"label":"${c}"`), `${c} is not a box`);
  assert.ok(drawn.includes('contoso.example'));
});

test('diagram exports: draw.io, the Visio/SVG scene and the classic diagram draw no child record, and say how many they left out', () => {
  const { graph } = full();
  const bare = load(inventory(OWNERS, { sections: { resources: { status: 'ok', count: OWNERS.length } } })).graph;
  const NOTE = '9 child records are listed in the tables, not drawn.';
  assert.equal(notDrawnNote(graph), NOTE);
  assert.equal(notDrawnNote(bare), '');
  assert.equal(notDrawnNote(load(inventory([ZONE, CHILDREN[0]])).graph), '1 child record is listed in the tables, not drawn.');
  const childIds = CHILDREN.map((c) => c.id);
  const childOnlyNames = ['shop', 'verify', 'Daily', 'vm-avd-0.contoso.example'];
  const shapes = (xml) => (xml.match(/<mxCell /g) ?? []).length;

  // draw.io: the same cells as the inventory without the records, plus nothing; one more legend line.
  const drawio = toDrawio(graph, { title: 'T', generator: 'SpartanAtlas test' });
  const drawioBare = toDrawio(bare, { title: 'T', generator: 'SpartanAtlas test' });
  assert.equal(shapes(drawio), shapes(drawioBare), 'no cell is added for a child record');
  for (const id of childIds) assert.ok(!drawio.toLowerCase().includes(id.toLowerCase()), `draw.io does not hold ${id}`);
  assert.ok(drawio.includes(NOTE));
  assert.ok(!drawioBare.includes('child record'));

  // The scene behind .vsdx, .svg and .png.
  const scene = buildScene(graph, { title: 'T', generator: 'SpartanAtlas test' });
  const sceneBare = buildScene(bare, { title: 'T', generator: 'SpartanAtlas test' });
  assert.deepEqual(scene.pages.map((p) => [p.shapes.length, p.connectors.length]), sceneBare.pages.map((p) => [p.shapes.length, p.connectors.length]));
  const sceneText = JSON.stringify(scene);
  for (const id of childIds) assert.ok(!sceneText.toLowerCase().includes(id.toLowerCase()), `the scene does not hold ${id}`);
  for (const p of scene.pages) assert.ok(p.shapes.some((x) => x.role === 'legend' && x.lines.includes(NOTE)), `${p.name}: the legend says what is not drawn`);
  assert.ok(!JSON.stringify(sceneBare).includes('child record'));

  // The classic diagram: its "How to read this map" card carries the line.
  const ir = graphToArchify(graph, { output: 'x.html', title: 'T' });
  const irText = JSON.stringify(ir);
  for (const n of childOnlyNames) assert.ok(!irText.includes(`"label":"${n}"`), `${n} is not a box`);
  assert.ok(irText.includes(NOTE));
  assert.ok(!JSON.stringify(graphToArchify(bare, { output: 'x.html', title: 'T' })).includes('child record'));
  // The graph given to an export is not changed by it: tables and JSON still list the records.
  assert.equal(resourceCounts(graph).childRecords, CHILDREN.length);
});

test('a group that holds only child records is not called empty', () => {
  // The zone sits in another group; this group holds two of its record sets and nothing else.
  const far = (c) => ({ ...c, id: c.id.replace('rg-child', 'rg-records'), resourceGroup: 'rg-records' });
  const { graph, inventory: inv } = load(inventory([ZONE, PIP, far(CHILDREN[0]), far(CHILDREN[3])]));
  const g = graph.groups.find((x) => x.name === 'rg-records');
  assert.deepEqual(g.members, []);
  assert.deepEqual(childOnlyGroups(graph).map((x) => [x.group.name, x.childRecords]), [['rg-records', 2]]);
  const summary = plain(summaryReport({ graph, inventory: inv, generator: 'SpartanAtlas test' }));
  assert.match(summary, /1 resource group has no resources of its own; 2 child records\./);
  assert.ok(!/ (is|are) empty\./.test(summary), 'nothing is called empty');
  assert.match(summary, /2 resources and 2 child records in 2 resource groups/, 'the group that holds the records is counted');
  // A group with nothing at all is still empty, and is not confused with it.
  assert.deepEqual(childOnlyGroups(full().graph), []);
});

test('secrets: values that discovery left in, or a hand-made file holds, are still never shown', () => {
  const config = rec('Microsoft.Web/sites/app-contoso/config/web', { properties: { minTlsVersion: '1.2', publishingPassword: 'Tr0ub4dor-fixture-only', appSettings: [{ name: 'API_KEY', value: 'fixture-secret-value-123' }], connectionStrings: [{ name: 'Db', connectionString: 'Server=tcp:x;Password=fixture-pass-456;' }] } });
  const instance = rec('Microsoft.Compute/virtualMachineScaleSets/vmss-contoso/virtualMachines/0', { instanceId: '0', properties: { osProfile: { adminUsername: 'azureuser', adminPassword: 'fixture-admin-789' } } });
  const extension = { ...rec('Microsoft.ContainerService/managedClusters/aks-contoso'), id: `${P}/Microsoft.ContainerService/managedClusters/aks-contoso/providers/Microsoft.KubernetesConfiguration/extensions/flux`, name: 'flux', type: 'microsoft.kubernetesconfiguration/extensions', properties: { extensionType: 'microsoft.flux', configurationProtectedSettings: { token: 'fixture-token-abc' } } };
  const { graph, inventory: inv } = load(inventory([APP, rec('Microsoft.Compute/virtualMachineScaleSets/vmss-contoso'), rec('Microsoft.ContainerService/managedClusters/aks-contoso'), config, instance, extension]));
  const SECRETS = ['Tr0ub4dor-fixture-only', 'fixture-secret-value-123', 'fixture-pass-456', 'fixture-admin-789', 'fixture-token-abc'];
  const outputs = [
    detailsPage({ graph, inventory: inv, title: 'D', generator: 'SpartanAtlas test' }),
    auditReport({ graph, inventory: inv, generator: 'SpartanAtlas test' }),
    JSON.stringify(graph),
    JSON.stringify([config, instance, extension].map((r) => keyFacts(r, profileOf(graph)))),
  ];
  for (const out of outputs) for (const s of SECRETS) assert.ok(!out.includes(s), s);
  // The name of an app setting is shown; its value is not.
  assert.match(JSON.stringify(keyFacts(config, profileOf(graph))), /API_KEY/);
  assert.ok(typeof SECRET_MARK === 'string');
});

test("discovery's own fixtures for every detail table go through the adapter", () => {
  const dir = join(ROOT, 'discovery', 'azure', 'tests', 'fixtures');
  const files = readdirSync(dir).filter((f) => /^detail-.*\.json$/.test(f));
  assert.deepEqual(files.map((f) => f.replace(/^detail-|\.json$/g, '')).sort(), Object.keys(DETAIL_TABLES).sort(), 'one fixture per table');
  const rows = files.flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')).data.map((r) => ({ ...r, table: f.replace(/^detail-|\.json$/g, '') })));
  const { graph } = load(inventory(rows.map(({ table, ...r }) => r)));
  assert.deepEqual(validateGraph(graph), []);
  const profile = profileOf(graph);
  for (const r of rows) {
    const table = detailTableOf(r.type);
    if (!table) continue; // a row of another type, kept by the fixture to prove discovery filters it
    assert.equal(table, r.table, `${r.type} is listed under the table its fixture comes from`);
    const n = graph.nodes.find((x) => x.nativeId.toLowerCase() === r.id.toLowerCase());
    assert.ok(n && isChildRecord(n), r.id);
    assert.ok(graph.edges.some((e) => e.from === n.id), `${r.type} is tied to something`);
    assert.ok(!/^Azure /.test(n.typeLabel), `${r.type} has a curated label, not "${n.typeLabel}"`);
    assert.ok(keyFacts(r, profile).length > 0, `${r.type} has key facts`);
  }
  // The documented links of those fixtures.
  const kinds = new Set(graph.edges.map((e) => e.kind));
  for (const k of ['parent', 'protects', 'backup-policy', 'session-host-machine', 'subnet']) assert.ok(kinds.has(k), k);
});

test('scale: 5,000 record sets under one zone stay fast and stay out of the group', () => {
  const zone = rec('Microsoft.Network/privateDnsZones/corp.example', { location: 'global' });
  const nics = Array.from({ length: 50 }, (_, i) => rec(`Microsoft.Network/networkInterfaces/nic-${i}`, { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: `10.9.0.${i + 4}` } }] } }));
  const sets = Array.from({ length: 5000 }, (_, i) => rec(`Microsoft.Network/privateDnsZones/corp.example/A/host-${i}`, { location: 'global', properties: { ttl: 300, aRecords: [{ ipv4Address: `10.9.${Math.floor(i / 250)}.${(i % 250) + 4}` }] } }));
  const inv = inventory([zone, ...nics, ...sets], { sections: { resources: { status: 'ok', count: 51 }, resourceDetail: { status: 'ok', count: 5000, tables: { dnsresources: { status: 'ok', count: 5000 } } } } });
  const text = JSON.stringify(inv);
  const t0 = performance.now();
  const graph = normalizeAzureInventory(text, { sourcePath: 'inventory.json' });
  const normalizeMs = performance.now() - t0;
  assert.deepEqual(resourceCounts(graph), { resources: 51, childRecords: 5000 });
  assert.equal(graph.groups[0].members.length, 51);
  assert.equal(graph.edges.filter((e) => e.kind === 'parent').length, 5000);
  assert.equal(graph.edges.filter((e) => e.kind === 'resolves-to').length, 50, 'only an exact address match makes a link');
  const t1 = performance.now();
  const diff = compareSnapshots({ before: { graph, inventory: inv }, after: { graph, inventory: inv } });
  const html = detailsPage({ graph, inventory: inv, title: 'D', generator: 'SpartanAtlas test' });
  const restMs = performance.now() - t1;
  assert.deepEqual([diff.resources.added.length, diff.resources.removed.length], [0, 0]);
  assert.equal((html.match(/<section class="resource /g) ?? []).length, 51);
  assert.equal(graphToArchify(graph, { output: 'x.html', title: 'T' }) && withoutChildRecords(graph).nodes.length, 51);
  console.log(`child records scale (5000 record sets): ${JSON.stringify({ normalizeMs: Math.round(normalizeMs), compareAndDetailsMs: Math.round(restMs), detailsMb: +(html.length / 1e6).toFixed(1) })}`);
  assert.ok(normalizeMs < 5000, `normalize took ${Math.round(normalizeMs)} ms`);
  assert.ok(restMs < 10000, `compare and details took ${Math.round(restMs)} ms`);
});
