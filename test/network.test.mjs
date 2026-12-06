// The network topology page and the Azure detail behind it (src/providers/azure/network.mjs),
// plus the network checks added with it. Every name, ID and address here is invented.

import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { azureNetworkDetail, ruleSummary } from '../src/providers/azure/network.mjs';
import { networkPage, networkModel } from '../src/report/network-page.mjs';
import { validateGraph } from '../src/graph/graph.mjs';
import { COVERAGE_FIXTURE } from './fixtures/azure-coverage-fixture.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (text) => { const graph = normalizeAzureInventory(text, { sourcePath: 'inventory.json' }); return { graph, inventory: JSON.parse(text) }; };
const sample = (name) => load(readFileSync(join(ROOT, 'examples', name, 'inventory.json'), 'utf8'));
const page = (x) => networkPage({ graph: x.graph, inventory: x.inventory, title: 'Network', generator: 'SpartanAtlas test' });
const text = (html) => html.replace(/<script\b[\s\S]*?<\/script>/g, ' ').replace(/<style\b[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const SUB = '33333333-3333-3333-3333-333333333333';
const OTHER = '44444444-4444-4444-4444-444444444444';
const rid = (type, name, sub = SUB, rg = 'rg-net') => `/subscriptions/${sub}/resourceGroups/${rg}/providers/${type}/${name}`;
const res = (type, name, extra = {}, sub = SUB) => ({ id: rid(type, name, sub), name, type: type.toLowerCase(), location: 'westeurope', resourceGroup: 'rg-net', subscriptionId: sub, properties: {}, ...extra });
const build = (resources, extra = {}) => load(JSON.stringify({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', resources, ...extra }, null, 2));
const section = (detail, id) => detail.sections.find((s) => s.id === id);
const tableOf = (detail, id, caption) => section(detail, id)?.tables.find((t) => t.caption.startsWith(caption));
/** A provider table's cells as plain text, node references replaced by names. */
const plain = (graph, cell) => {
  if (cell === null || cell === undefined) return '';
  if (typeof cell !== 'object') return String(cell);
  if (cell.list) return cell.list.map((c) => plain(graph, c)).join(' | ');
  if (cell.node !== undefined) return `${graph.nodes.find((n) => n.id === cell.node)?.name}${cell.note ? ` (${cell.note})` : ''}`;
  return String(cell.muted ?? cell.flag ?? cell.code ?? '');
};
const rowsText = (graph, table) => table.rows.map((r) => r.map((c) => plain(graph, c)));
const rowOf = (graph, table, first) => rowsText(graph, table).find((r) => r[0].startsWith(first));

// ---------------------------------------------------------------- the landing-zone sample

test('landing zone: the hub is found from configuration, with its evidence listed', () => {
  const { graph, inventory } = sample('azure-landing-zone');
  assert.deepEqual(validateGraph(graph), []);
  const detail = azureNetworkDetail(graph, inventory);
  assert.deepEqual(detail.hubs.map((h) => h.name), ['vnet-lk-hub']);
  const evidence = detail.hubs[0].evidence.join('; ');
  assert.match(evidence, /it has 3 peerings/);
  assert.match(evidence, /allow gateway transit \(allowGatewayTransit is true\)/);
  assert.match(evidence, /use its gateways \(useRemoteGateways is true\): vnet-lk-data, vnet-lk-portal, vnet-lk-shared/);
  assert.match(evidence, /ExpressRoute gateway vgw-lk-hub-er and VPN gateway vgw-lk-hub-vpn/);
  assert.match(evidence, /Azure Firewall afw-lk-hub/);
  assert.match(evidence, /name an address in it as next hop \(inferred from the address\)/);
  const html = text(page({ graph, inventory }));
  assert.match(html, /Looks like a hub because it has 3 peerings/);
  assert.match(html, /Looks like a spoke of vnet-lk-hub/);
  assert.match(html, /Networks that look like a hub \(1\)/);
});

test('landing zone: peerings show both directions, state, gateway settings and the subscription boundary', () => {
  const { graph, inventory } = sample('azure-landing-zone');
  const detail = azureNetworkDetail(graph, inventory);
  const hub = graph.nodes.find((n) => n.name === 'vnet-lk-hub');
  const peerings = detail.networks.get(hub.id).tables.find((t) => t.caption.startsWith('Peerings'));
  assert.deepEqual(peerings.head, ['Peering', 'Remote network', 'State', 'Forwarded traffic', 'Gateway transit', 'Uses remote gateways', 'Other subscription', 'Stated by the other side']);
  const rows = rowsText(graph, peerings);
  assert.equal(rows.length, 3);
  for (const r of rows) assert.deepEqual(r.slice(2), ['Connected', 'Yes', 'Yes', 'No', 'Yes', 'Yes, Connected']);
  const spoke = graph.nodes.find((n) => n.name === 'vnet-lk-portal');
  const back = rowsText(graph, detail.networks.get(spoke.id).tables.find((t) => t.caption.startsWith('Peerings')));
  assert.deepEqual(back[0].slice(1), ['vnet-lk-hub', 'Connected', 'Yes', 'No', 'Yes', 'Yes', 'Yes, Connected']);
  assert.equal(detail.networks.get(hub.id).summary.crossAccount, 3);
  const cross = rowsText(graph, tableOf(detail, 'cross', 'Cross-subscription'));
  assert.equal(cross.filter((r) => r[0] === 'Peering').length, 3, 'a peering stated by both sides is one row');
  assert.ok(cross.some((r) => r[0] === 'Private DNS zone link'));
  assert.ok(cross.some((r) => r[0] === 'Route to an appliance (inferred)' && r[5] === 'inferred'));
});

test('landing zone: routes, rules, private endpoints, DNS, entry points and hybrid links are listed as configured', () => {
  const { graph, inventory } = sample('azure-landing-zone');
  const detail = azureNetworkDetail(graph, inventory);
  // Routes: next hop type and address, and the appliance matched by address (inferred).
  const routes = rowsText(graph, tableOf(detail, 'udr', 'User-defined routes'));
  assert.equal(routes.length, 3);
  for (const r of routes) assert.deepEqual(r.slice(3), ['0.0.0.0/0', 'Virtual appliance', '10.100.0.4', 'afw-lk-hub (inferred: the only resource in this inventory with that address)']);
  // Security groups: counts by direction and action; rules at subnet and at interface level.
  const groups = tableOf(detail, 'rules', 'Network security groups');
  assert.equal(groups.rows.length, 6);
  assert.match(rowOf(graph, groups, 'nsg-lk-portal-pe')[6], /No rules of its own/);
  const shared = graph.nodes.find((n) => n.name === 'vnet-lk-shared');
  const rules = detail.networks.get(shared.id).tables.find((t) => t.caption.startsWith('Security rules'));
  assert.ok(rowsText(graph, rules).every((r) => /\(subnet\)$/.test(r[0])));
  assert.match(rules.note, /effective result of combining subnet and interface rules are not read/);
  // Private endpoints: target, sub-resource, address, state and zones.
  const endpoints = tableOf(detail, 'private', 'Private endpoints');
  assert.deepEqual(rowOf(graph, endpoints, 'pe-sql-lk-portal'), ['pe-sql-lk-portal', 'snet-private-endpoints (vnet-lk-data)', '10.102.0.5', 'sql-lk-portal', 'sqlServer', 'Approved', 'privatelink.database.windows.net']);
  assert.equal(endpoints.rows.length, 6);
  // DNS: zones, links (with the boundary) and A records matched to an interface by address.
  assert.equal(tableOf(detail, 'private', 'Private DNS zones').rows.length, 6);
  assert.ok(rowsText(graph, tableOf(detail, 'private', 'Private DNS zone links')).every((r) => r[2] && ['Yes', 'No'].includes(r[5])));
  const records = rowsText(graph, tableOf(detail, 'private', 'Private DNS A records'));
  assert.ok(records.some((r) => r[2] === '10.102.0.5' && /pe-sql-lk-portal-nic \(inferred from the address\)/.test(r[3])));
  // Entry points.
  assert.match(rowOf(graph, tableOf(detail, 'entry', 'Application gateways'), 'agw-lk-portal').join(' ; '), /snet-appgw/);
  assert.match(rowOf(graph, tableOf(detail, 'entry', 'Front Door'), 'afd-lk-portal')[1], /Premium/);
  assert.equal(tableOf(detail, 'entry', 'Traffic Manager').rows.length, 1);
  assert.equal(tableOf(detail, 'entry', 'Load balancers').rows.length, 2);
  // Protection.
  const firewall = rowOf(graph, tableOf(detail, 'protect', 'Azure Firewall'), 'afw-lk-hub');
  assert.match(firewall[2], /afwp-lk-hub|policy/i);
  assert.equal(firewall[4], '10.100.0.4');
  for (const caption of ['NAT gateways', 'Bastion', 'DDoS protection plans']) assert.equal(tableOf(detail, 'protect', caption).rows.length, 1, caption);
  // Hybrid.
  const hybrid = section(detail, 'hybrid');
  assert.match(hybrid.title, /configured, not verified/);
  assert.match(hybrid.intro, /Nothing was tested/);
  assert.deepEqual(rowsText(graph, tableOf(detail, 'hybrid', 'Virtual network gateways')).map((r) => r[1]).sort(), ['ExpressRoute', 'VPN']);
  assert.equal(tableOf(detail, 'hybrid', 'Connections').rows.length, 2);
  assert.equal(tableOf(detail, 'hybrid', 'Local network gateways').rows.length, 1);
  assert.equal(tableOf(detail, 'hybrid', 'ExpressRoute circuits').rows.length, 1);
  // Subnet lines: delegation, service endpoints.
  const lines = [...detail.subnets.values()].flatMap((s) => s.lines).join('\n');
  assert.match(lines, /Delegated to: Microsoft\.Web\/serverFarms/);
  assert.match(lines, /Service endpoints: Microsoft\.Storage/);
  assert.match(lines, /1 configured route, next hop a virtual appliance; gateway route propagation is off/);
});

test('the page says once, at the top, that configuration is not reachability; and never claims traffic flows', () => {
  for (const name of ['azure-landing-zone', 'azure-enterprise', 'azure-governance', 'azure-vm-subnet']) {
    const html = page(sample(name));
    const plainText = text(html);
    assert.match(plainText, /Configured, not verified\. Everything on this page is read from configuration\. A configured route, rule, peering or connection does not prove that traffic can flow or that access is effective/, name);
    assert.ok(html.indexOf('Configured, not verified.') < html.indexOf('id="summary-h"') || !html.includes('id="summary-h"'), name);
    assert.doesNotMatch(plainText, /(?<!Whether it )\bis reachable\b|\bare reachable\b|\bcan reach\b|\btraffic flows\b|\bverified reachab/i, name);
    assert.doesNotMatch(html, /white-space:\s*nowrap/, name);
  }
});

test('the search box is the only script; it is allowed by the page\'s own policy and loads nothing', () => {
  const html = page(sample('azure-landing-zone'));
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)[1];
  const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g);
  assert.equal(scripts.length, 1);
  // The policy allows that script by its SHA-256 and nothing else: no 'unsafe-inline' for scripts.
  const body = scripts[0].replace(/^<script>/, '').replace(/<\/script>$/, '');
  const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
  assert.equal(policy, `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src ${hash(body)}`);
  const scriptSrc = policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'));
  assert.ok(!scriptSrc.includes('unsafe-inline') && !scriptSrc.includes('unsafe-eval') && !/\*|https?:|data:/.test(scriptSrc));
  assert.ok(!/connect-src|script-src-elem|script-src-attr/.test(policy), 'nothing loosens default-src none');
  // A second, injected script would not match the one hash that is allowed.
  assert.notEqual(hash('alert(1)'), hash(body));
  assert.ok(!scriptSrc.includes(hash('alert(1)')) && !scriptSrc.includes(hash(`${body} `)), 'a changed or added script is not allowed');
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, 'no inline event handler, which a hash policy would block anyway');
  assert.doesNotMatch(scripts[0], /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|\bimport\s*\(|new\s+Image\b|https?:|innerHTML|document\.write|eval\(/);
  assert.match(html, /<input id="net-find" type="search"/);
  assert.match(html, /<label for="net-find">Find a network<\/label>/);
  // One network: no box, no script, the plain policy.
  const one = page(sample('azure-vm-subnet'));
  assert.doesNotMatch(one, /<script\b/);
  assert.doesNotMatch(one, /net-find/);
  assert.match(one, /content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">/);
});

test('inventory text cannot break out of the page: names, rule names and DNS names are escaped', () => {
  const evil = '<img src=x onerror=alert(1)>"\'';
  const nsg = res('Microsoft.Network/networkSecurityGroups', 'nsg-a', { properties: { securityRules: [{ name: evil, properties: { access: 'Allow', direction: 'Inbound', protocol: evil, priority: 100, sourceAddressPrefix: evil, destinationAddressPrefix: '*', destinationPortRange: '22' } }] } });
  const vnet = (name) => res('Microsoft.Network/virtualNetworks', name, { properties: { addressSpace: { addressPrefixes: [evil] }, dhcpOptions: { dnsServers: [evil] }, subnets: [{ id: `${rid('Microsoft.Network/virtualNetworks', name)}/subnets/s1`, name: 's1', properties: { addressPrefix: evil, networkSecurityGroup: { id: nsg.id }, delegations: [{ properties: { serviceName: evil } }], serviceEndpoints: [{ service: evil }] } }] } });
  const html = page(build([nsg, vnet('vnet-a'), vnet('vnet-b')]));
  assert.ok(!html.includes('<img src=x'), 'no raw markup from the inventory');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  for (const m of html.matchAll(/data-find="([^"]*)"/g)) assert.ok(!/[<>]/.test(m[1]), 'the search text is attribute-safe');
});

// ---------------------------------------------------------------- pieces, on small fixtures

test('a security rule is summarised as written; any-source inbound allow and management ports are marked', () => {
  const open = ruleSummary({ name: 'rdp', properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority: 100, sourceAddressPrefix: 'Internet', destinationAddressPrefix: '*', destinationPortRanges: ['3389', '443'] } });
  assert.deepEqual([open.fromAnywhere, open.managementPort, open.ports, open.source], [true, true, '3389, 443', 'Internet']);
  const scoped = ruleSummary({ name: 'web', properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority: 110, sourceAddressPrefixes: ['10.0.0.0/8'], sourceApplicationSecurityGroups: [{ id: rid('Microsoft.Network/applicationSecurityGroups', 'asg-web') }], destinationPortRange: '443' } });
  assert.deepEqual([scoped.fromAnywhere, scoped.managementPort, scoped.source], [false, false, '10.0.0.0/8, group asg-web']);
  const deny = ruleSummary({ name: 'deny', properties: { access: 'Deny', direction: 'Inbound', sourceAddressPrefix: '*', destinationPortRange: '22' } });
  assert.equal(deny.fromAnywhere, false, 'a deny rule is not an opening');
  assert.deepEqual(ruleSummary({}).ports, null, 'a rule with nothing recorded has no ports, not zero');
});

test('rules are listed at subnet level and at interface level, with application security groups', () => {
  const N = 'Microsoft.Network';
  const asg = res(`${N}/applicationSecurityGroups`, 'asg-web');
  const rule = (name, p) => ({ name, properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority: 100, sourceAddressPrefix: '10.0.0.0/8', destinationAddressPrefix: '*', destinationPortRange: '443', ...p } });
  const subnetNsg = res(`${N}/networkSecurityGroups`, 'nsg-subnet', { properties: { securityRules: [rule('web'), rule('deny-all', { access: 'Deny', priority: 4000, sourceAddressPrefix: '*', destinationPortRange: '*' })] } });
  const nicNsg = res(`${N}/networkSecurityGroups`, 'nsg-nic', { properties: { securityRules: [rule('ssh-from-anywhere', { sourceAddressPrefix: '*', destinationPortRange: '22' }), rule('to-asg', { direction: 'Outbound', destinationAddressPrefix: undefined, destinationApplicationSecurityGroups: [{ id: asg.id }] })] } });
  const vnetId = rid(`${N}/virtualNetworks`, 'vnet-a');
  const vnet = res(`${N}/virtualNetworks`, 'vnet-a', { properties: { subnets: [{ id: `${vnetId}/subnets/snet-a`, name: 'snet-a', properties: { addressPrefix: '10.9.0.0/24', networkSecurityGroup: { id: subnetNsg.id } } }] } });
  const nic = res(`${N}/networkInterfaces`, 'nic-a', { properties: { networkSecurityGroup: { id: nicNsg.id }, ipConfigurations: [{ name: 'c', properties: { privateIPAddress: '10.9.0.4', subnet: { id: `${vnetId}/subnets/snet-a` }, applicationSecurityGroups: [{ id: asg.id }] } }] } });
  const { graph, inventory } = build([asg, subnetNsg, nicNsg, vnet, nic]);
  const detail = azureNetworkDetail(graph, inventory);
  const tables = detail.networks.get(graph.nodes.find((n) => n.name === 'vnet-a').id).tables;
  const rules = rowsText(graph, tables.find((t) => t.caption.startsWith('Security rules')));
  assert.deepEqual(rules.map((r) => [r[0], r[1], r[2], r[4], r[9]]), [
    ['snet-a (subnet)', 'nsg-subnet', 'web', 'Allow', '443'],
    ['snet-a (subnet)', 'nsg-subnet', 'deny-all', 'Deny', '*'],
    ['nic-a (interface)', 'nsg-nic', 'ssh-from-anywhere', 'Allow from any source', '22'],
    ['nic-a (interface)', 'nsg-nic', 'to-asg', 'Allow', '443'],
  ]);
  assert.equal(rules[3][8], 'group asg-web');
  const interfaces = rowsText(graph, tables.find((t) => t.caption === 'Network interfaces'));
  assert.deepEqual(interfaces[0], ['nic-a', 'no owner recorded', 'snet-a', '10.9.0.4', 'none', 'nsg-nic', 'asg-web']);
  const groups = tableOf(detail, 'rules', 'Network security groups');
  assert.match(rowOf(graph, groups, 'nsg-nic')[6], /1 inbound rule allow any source: ssh-from-anywhere/);
  assert.equal(rowOf(graph, groups, 'nsg-nic')[1], 'nic-a (interface)');
  const asgs = rowsText(graph, tableOf(detail, 'rules', 'Application security groups'));
  assert.deepEqual(asgs[0].slice(0, 2), ['asg-web', 'nic-a']);
  assert.deepEqual(detail.subnets.get(graph.nodes.find((n) => n.name === 'snet-a').id).lines, ['nsg-subnet: configured rules: inbound 1 allow, 1 deny; outbound 0 allow, 0 deny']);
});

test('a peering stated by one side, not connected, or to a network outside the inventory is shown as such', () => {
  const peer = (name, remote, p = {}) => ({ name, properties: { remoteVirtualNetwork: { id: remote }, peeringState: 'Connected', ...p } });
  const a = res('Microsoft.Network/virtualNetworks', 'vnet-a', { properties: { virtualNetworkPeerings: [
    peer('a-to-b', rid('Microsoft.Network/virtualNetworks', 'vnet-b'), { peeringState: 'Disconnected', allowGatewayTransit: false }),
    peer('a-to-gone', rid('Microsoft.Network/virtualNetworks', 'vnet-gone', OTHER)),
  ] } });
  const b = res('Microsoft.Network/virtualNetworks', 'vnet-b');
  const { graph, inventory } = build([a, b]);
  const detail = azureNetworkDetail(graph, inventory);
  const rows = rowsText(graph, detail.networks.get(graph.nodes.find((n) => n.name === 'vnet-a').id).tables[0]);
  assert.deepEqual(rows[0], ['a-to-b', 'vnet-b', 'Disconnected', 'not recorded', 'No', 'not recorded', 'No', 'No']);
  assert.deepEqual(rows[1], ['a-to-gone', 'vnet-gone (not in inventory)', 'Connected', 'not recorded', 'not recorded', 'not recorded', 'Yes', 'the other network is not in this inventory']);
  assert.deepEqual(detail.hubs, [], 'two peerings alone do not make a hub');
  const html = text(page({ graph, inventory }));
  assert.match(html, /1 peering not in the Connected state/);
  assert.match(html, /1 peering to another subscription/);
});

test('a next hop address held by two interfaces, or by none, is linked to nothing', () => {
  const nic = (name) => res('Microsoft.Network/networkInterfaces', name, { properties: { ipConfigurations: [{ name: 'c', properties: { privateIPAddress: '10.9.0.4' } }] } });
  const table = res('Microsoft.Network/routeTables', 'rt-a', { properties: { routes: [
    { name: 'to-nva', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.9.0.4' } },
    { name: 'to-internet', properties: { addressPrefix: '203.0.113.0/24', nextHopType: 'Internet' } },
  ] } });
  const two = build([table, nic('nic-a'), nic('nic-b')]);
  const rows = rowsText(two.graph, tableOf(azureNetworkDetail(two.graph, two.inventory), 'udr', 'User-defined routes'));
  assert.deepEqual(rows[0].slice(2), ['to-nva', '0.0.0.0/0', 'Virtual appliance', '10.9.0.4', 'no single resource in this inventory has that address']);
  assert.deepEqual(rows[1].slice(2), ['to-internet', '203.0.113.0/24', 'Internet', '', '']);
  assert.equal(rows[0][0], 'no subnet in this inventory');
  const one = build([table, nic('nic-a')]);
  assert.match(rowsText(one.graph, tableOf(azureNetworkDetail(one.graph, one.inventory), 'udr', 'User-defined routes'))[0][6], /^nic-a \(inferred/);
});

test('the coverage fixture: Private Link services, Virtual WAN, hubs, sites, ExpressRoute and classic Front Door are listed', () => {
  const { graph, inventory } = load(JSON.stringify(COVERAGE_FIXTURE, null, 2));
  const detail = azureNetworkDetail(graph, inventory);
  for (const [id, caption] of [['private', 'Private Link services'], ['hybrid', 'Virtual WANs'], ['hybrid', 'Virtual hubs'], ['hybrid', 'VPN gateways in virtual hubs'], ['hybrid', 'VPN sites'], ['hybrid', 'ExpressRoute gateways in virtual hubs'], ['hybrid', 'ExpressRoute circuits'], ['hubs', 'Virtual WAN hubs'], ['entry', 'Front Door']]) {
    assert.ok(tableOf(detail, id, caption)?.rows.length >= 1, `${caption} has rows`);
  }
  assert.ok(rowsText(graph, tableOf(detail, 'entry', 'Front Door')).some((r) => r[1] === 'Front Door (classic)'));
  const html = page({ graph, inventory });
  assert.match(text(html), /VPN, ExpressRoute and Virtual WAN \(configured, not verified\)/);
});

test('missing data is said to be missing, never shown as zero or as "No"', () => {
  const nsg = res('Microsoft.Network/networkSecurityGroups', 'nsg-unread', { properties: {} });
  const lb = res('Microsoft.Network/loadBalancers', 'lb-a', { properties: {} });
  const gateway = res('Microsoft.Network/virtualNetworkGateways', 'vgw-a', { properties: {} });
  const { graph, inventory } = build([nsg, lb, gateway]);
  const detail = azureNetworkDetail(graph, inventory);
  assert.deepEqual(rowOf(graph, tableOf(detail, 'rules', 'Network security groups'), 'nsg-unread').slice(2, 6), ['not read', 'not read', 'not read', 'not read']);
  assert.deepEqual(rowOf(graph, tableOf(detail, 'entry', 'Load balancers'), 'lb-a').slice(1), ['not recorded', 'none', 'not recorded', 'not recorded']);
  assert.deepEqual(rowOf(graph, tableOf(detail, 'hybrid', 'Virtual network gateways'), 'vgw-a').slice(1), ['not recorded', 'not recorded', 'none', 'none', 'not recorded', 'not recorded']);
});

test('a provider with no network detail still gets the page, with the same statement', () => {
  const { graph, inventory } = sample('azure-governance');
  const model = networkModel(graph);
  assert.ok(model.networks.length >= 1);
  const html = page({ graph, inventory });
  assert.equal((html.match(/<article class="net"/g) ?? []).length, model.networks.length, 'each network is still one article');
  assert.equal((html.match(/<details class="fold"[^>]* open>/g) ?? []).length, model.networks.length, 'a few networks start open');
});

// ---------------------------------------------------------------- a large network

/** `count` spokes peered with one hub, each with subnets, a security group, a route table and an interface. */
function largeNetwork(count) {
  const V = 'Microsoft.Network/virtualNetworks';
  const resources = [];
  const hubId = rid(V, 'vnet-hub');
  const spokes = Array.from({ length: count }, (_, i) => `vnet-spoke-${String(i + 1).padStart(3, '0')}`);
  resources.push(res(V, 'vnet-hub', { properties: { addressSpace: { addressPrefixes: ['10.0.0.0/22'] },
    subnets: [{ id: `${hubId}/subnets/AzureFirewallSubnet`, name: 'AzureFirewallSubnet', properties: { addressPrefix: '10.0.0.0/26' } }],
    virtualNetworkPeerings: spokes.map((s) => ({ name: `hub-to-${s}`, properties: { remoteVirtualNetwork: { id: rid(V, s) }, peeringState: 'Connected', allowGatewayTransit: true, allowForwardedTraffic: true } })) } }));
  resources.push(res('Microsoft.Network/azureFirewalls', 'afw-hub', { properties: { ipConfigurations: [{ name: 'c', properties: { privateIPAddress: '10.0.0.4', subnet: { id: `${hubId}/subnets/AzureFirewallSubnet` } } }] } }));
  spokes.forEach((s, i) => {
    const second = Math.floor(i / 250) + 1; const third = i % 250;
    const id = rid(V, s);
    const nsg = res('Microsoft.Network/networkSecurityGroups', `nsg-${s}`, { properties: { securityRules: [{ name: 'allow-https', properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', priority: 100, sourceAddressPrefix: '10.0.0.0/8', destinationAddressPrefix: '*', destinationPortRange: '443' } }] } });
    const table = res('Microsoft.Network/routeTables', `rt-${s}`, { properties: { routes: [{ name: 'default', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.0.0.4' } }] } });
    resources.push(nsg, table, res(V, s, { properties: { addressSpace: { addressPrefixes: [`10.${second}.${third}.0/24`] },
      subnets: ['app', 'data'].map((n, k) => ({ id: `${id}/subnets/snet-${n}`, name: `snet-${n}`, properties: { addressPrefix: `10.${second}.${third}.${k * 128}/25`, networkSecurityGroup: { id: nsg.id }, routeTable: { id: table.id } } })),
      virtualNetworkPeerings: [{ name: `${s}-to-hub`, properties: { remoteVirtualNetwork: { id: hubId }, peeringState: 'Connected', useRemoteGateways: false, allowForwardedTraffic: true } }] } }),
    res('Microsoft.Network/networkInterfaces', `nic-${s}`, { properties: { ipConfigurations: [{ name: 'c', properties: { privateIPAddress: `10.${second}.${third}.4`, subnet: { id: `${id}/subnets/snet-app` } } }] } }));
  });
  return build(resources);
}

test('200 virtual networks: one summary row and one closed, searchable fold per network; built quickly', () => {
  const started = Date.now();
  const { graph, inventory } = largeNetwork(200);
  assert.deepEqual(validateGraph(graph), []);
  const html = page({ graph, inventory });
  const took = Date.now() - started;
  assert.ok(took < 15000, `built in ${took} ms`);
  assert.equal((html.match(/<details class="fold" data-find="[^"]*">/g) ?? []).length, 201, 'every network folds, closed to start with');
  assert.equal((html.match(/<details class="fold"[^>]* open>/g) ?? []).length, 0);
  assert.equal((html.match(/<article class="net"/g) ?? []).length, 201);
  assert.equal((html.match(/<tr data-find="/g) ?? []).length, 201, 'one summary row per network');
  assert.match(html, /Network summary \(201\)/);
  assert.match(html, /Virtual networks \(201\)/);
  assert.match(html, /<input id="net-find"/);
  // The text a search runs on names the network, its addresses and its subnets, in lower case.
  const find = html.match(/<details class="fold" data-find="([^"]*vnet-spoke-137[^"]*)"/)[1];
  for (const word of ['vnet-spoke-137', '10.1.136.0/24', 'snet-data', 'rg-net']) assert.ok(find.includes(word), word);
  assert.equal(find, find.toLowerCase());
  // The hub is found, and the detail tables are inside the folds, not spread over the page.
  const detail = azureNetworkDetail(graph, inventory);
  assert.deepEqual(detail.hubs.map((h) => h.name), ['vnet-hub']);
  assert.match(detail.hubs[0].evidence.join('; '), /it has 200 peerings; 200 of its peerings allow gateway transit/);
  assert.equal((html.match(/<details class="more">/g) ?? []).length, 201);
  assert.ok(html.length < 12 * 1024 * 1024, `the page is ${Math.round(html.length / 1024)} KB`);
  assert.doesNotMatch(html, /white-space:\s*nowrap/);
  // Printing opens every fold and hides the box.
  assert.match(html, /beforeprint/);
  assert.match(html, /@media print \{ \.find \{ display: none; \}/);
});
