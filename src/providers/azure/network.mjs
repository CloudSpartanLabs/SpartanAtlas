// The Azure network detail behind the network topology page: what the inventory's
// records say about security rules, routes, peerings, private endpoints, DNS, load
// balancing, firewalls and hybrid links, beyond what the graph's links carry.
//
// The page (src/report/network-page.mjs) knows nothing about Azure. This module
// hands it a provider-neutral description: sections of tables whose cells are plain
// text or references to graph nodes, plus a few lines per network and per subnet.
// All Azure property names live here.
//
// Wording rule for everything in this file: a value is what is CONFIGURED. Nothing
// here says that traffic flows, that a rule is effective or that a link is up beyond
// the state Azure reported on the record. The page states this once at the top.
//
// Cells:  'text' | number | { node: id, note? } | { nodes: [id] } | { code: 'text' }
//         | { muted: 'text' } | { flag: 'text', tone: 'warn' | 'info' } | { list: [cell] }

const lower = (v) => String(v ?? '').toLowerCase();
const arr = (v) => (Array.isArray(v) ? v : []);
const last = (id) => (typeof id === 'string' && id ? id.split('/').pop() : null);
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : { muted: 'not recorded' });
const orMissing = (v) => (v === undefined || v === null || v === '' ? { muted: 'not recorded' } : v);
const list = (cells) => (cells.length === 0 ? { muted: 'none' } : cells.length === 1 ? cells[0] : { list: cells });
const subOf = (armId) => { const m = /^\/subscriptions\/([^/]+)/i.exec(String(armId ?? '')); return m ? lower(m[1]) : null; };

const T = {
  vnet: 'microsoft.network/virtualnetworks', subnet: 'microsoft.network/virtualnetworks/subnets', nic: 'microsoft.network/networkinterfaces',
  nsg: 'microsoft.network/networksecuritygroups', asg: 'microsoft.network/applicationsecuritygroups', routeTable: 'microsoft.network/routetables',
  publicIp: 'microsoft.network/publicipaddresses', privateEndpoint: 'microsoft.network/privateendpoints', privateLinkService: 'microsoft.network/privatelinkservices',
  dnsZone: 'microsoft.network/privatednszones', dnsLink: 'microsoft.network/privatednszones/virtualnetworklinks', dnsA: 'microsoft.network/privatednszones/a',
  zoneGroup: 'microsoft.network/privateendpoints/privatednszonegroups',
  loadBalancer: 'microsoft.network/loadbalancers', appGateway: 'microsoft.network/applicationgateways', firewall: 'microsoft.network/azurefirewalls',
  firewallPolicy: 'microsoft.network/firewallpolicies', natGateway: 'microsoft.network/natgateways', bastion: 'microsoft.network/bastionhosts', ddos: 'microsoft.network/ddosprotectionplans',
  vnetGateway: 'microsoft.network/virtualnetworkgateways', connection: 'microsoft.network/connections', localGateway: 'microsoft.network/localnetworkgateways',
  circuit: 'microsoft.network/expressroutecircuits', erGateway: 'microsoft.network/expressroutegateways', vwan: 'microsoft.network/virtualwans', vhub: 'microsoft.network/virtualhubs',
  hubConnection: 'microsoft.network/virtualhubs/hubvirtualnetworkconnections', vpnGateway: 'microsoft.network/vpngateways', vpnSite: 'microsoft.network/vpnsites',
  frontDoor: 'microsoft.network/frontdoors', afdProfile: 'microsoft.cdn/profiles', afdEndpoint: 'microsoft.cdn/profiles/afdendpoints', afdOrigin: 'microsoft.cdn/profiles/origingroups/origins',
  trafficManager: 'microsoft.network/trafficmanagerprofiles',
};

/** Ports that give remote administration of a machine. Shown beside a rule that names them; the checks report them. */
const MANAGEMENT_PORTS = new Set(['22', '3389', '5985', '5986']);
const ANY_SOURCE = new Set(['*', 'internet', 'any', '0.0.0.0/0', '::/0']);

/** One security rule as configured, in words. */
export function ruleSummary(rule) {
  const p = rule?.properties ?? {};
  const groupNames = (xs) => arr(xs).map((g) => last(g?.id)).filter(Boolean).map((n) => `group ${n}`);
  const side = (prefix, prefixes, groups) => {
    const parts = [...(typeof prefix === 'string' && prefix ? [prefix] : []), ...arr(prefixes).filter((x) => typeof x === 'string'), ...groupNames(groups)];
    return parts.length ? parts.join(', ') : null;
  };
  const ports = (one, many) => { const parts = [...(typeof one === 'string' && one ? [one] : []), ...arr(many).filter((x) => typeof x === 'string')]; return parts.length ? parts.join(', ') : null; };
  const source = side(p.sourceAddressPrefix, p.sourceAddressPrefixes, p.sourceApplicationSecurityGroups);
  const destinationPorts = ports(p.destinationPortRange, p.destinationPortRanges);
  return {
    name: rule?.name ?? null, priority: typeof p.priority === 'number' ? p.priority : null,
    direction: p.direction ?? null, access: p.access ?? null, protocol: p.protocol ?? null,
    source, destination: side(p.destinationAddressPrefix, p.destinationAddressPrefixes, p.destinationApplicationSecurityGroups),
    ports: destinationPorts,
    fromAnywhere: lower(p.direction) === 'inbound' && lower(p.access) === 'allow' && String(source ?? '').split(', ').some((s) => ANY_SOURCE.has(lower(s))),
    managementPort: String(destinationPorts ?? '').split(', ').some((x) => MANAGEMENT_PORTS.has(x)),
  };
}

/**
 * @param graph      the graph (possibly narrowed to a selection)
 * @param inventory  the inventory the graph was built from
 * @returns { note, overview, hubs, sections, networks: Map(nodeId -> {...}), subnets: Map(nodeId -> { lines }), counts }
 */
export function azureNetworkDetail(graph, inventory) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const byNative = new Map(graph.nodes.map((n) => [lower(n.nativeId), n]));
  const resolved = (n) => n && n.status === 'resolved';
  const nodeOf = (armId) => (typeof armId === 'string' ? byNative.get(lower(armId)) ?? null : null);
  const out = new Map(); const inn = new Map();
  for (const e of graph.edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    if (!inn.has(e.to)) inn.set(e.to, []);
    out.get(e.from).push(e); inn.get(e.to).push(e);
  }
  const edgesOut = (id, kind) => (out.get(id) ?? []).filter((e) => e.kind === kind);
  const edgesIn = (id, kind) => (inn.get(id) ?? []).filter((e) => e.kind === kind);

  // Records that are in the graph, by type. A record outside the selection is left out.
  const records = new Map();
  const recordOf = new Map();
  for (const r of arr(inventory?.resources)) {
    const node = nodeOf(r?.id);
    if (!resolved(node)) continue;
    const type = lower(r.type);
    if (!records.has(type)) records.set(type, []);
    const entry = { r, p: r.properties && typeof r.properties === 'object' ? r.properties : {}, node };
    records.get(type).push(entry);
    recordOf.set(node.id, entry);
  }
  const all = (type) => (records.get(type) ?? []).slice().sort((a, b) => a.node.name.localeCompare(b.node.name));

  // A cell that names a resource: a link when it is in the graph, its name when it is not.
  const cellFor = (armId, note) => {
    if (typeof armId !== 'string' || !armId) return { muted: 'not recorded' };
    const n = nodeOf(armId);
    if (n && !resolved(n)) return { muted: `${n.name} (not in inventory)` };
    return n ? { node: n.id, ...(note ? { note } : {}) } : { muted: `${last(armId)} (not in inventory)` };
  };
  const cellsFor = (ids) => list(arr(ids).filter((x) => typeof x === 'string' && x).map((id) => cellFor(id)));
  const nodeCell = (n) => ({ node: n.id });
  const account = (n) => lower(n?.scope?.account);
  const vnetIdOfSubnet = (subnetArmId) => (typeof subnetArmId === 'string' ? subnetArmId.replace(/\/subnets\/[^/]+$/i, '') : null);
  const subnetLabel = (subnetArmId) => { const v = last(vnetIdOfSubnet(subnetArmId)); const s = last(subnetArmId); return v && s ? `${v} / ${s}` : s; };
  const subnetCell = (subnetArmId) => { const n = nodeOf(subnetArmId); return n ? { node: n.id, note: last(vnetIdOfSubnet(subnetArmId)) } : (subnetArmId ? { muted: `${subnetLabel(subnetArmId)} (not in inventory)` } : { muted: 'not recorded' }); };
  const publicAddress = (armId) => { const e = recordOf.get(nodeOf(armId)?.id); return e?.p.ipAddress ?? null; };
  const publicCell = (armId) => { const n = nodeOf(armId); const ip = publicAddress(armId); return n ? { node: n.id, ...(ip ? { note: ip } : {}) } : { muted: `${last(armId)} (not in inventory)` }; };

  // ---- security groups ------------------------------------------------------------------
  const nsgRules = new Map(); // node id -> [ruleSummary]
  for (const { p, node } of all(T.nsg)) {
    if (!Array.isArray(p.securityRules)) { nsgRules.set(node.id, null); continue; } // not read
    nsgRules.set(node.id, p.securityRules.map(ruleSummary).sort((a, b) => String(a.direction).localeCompare(String(b.direction)) || (a.priority ?? 1e9) - (b.priority ?? 1e9)));
  }
  const countRules = (rules) => {
    const c = { inAllow: 0, inDeny: 0, outAllow: 0, outDeny: 0 };
    for (const x of rules) { const inbound = lower(x.direction) === 'inbound'; const allow = lower(x.access) === 'allow'; c[inbound ? (allow ? 'inAllow' : 'inDeny') : (allow ? 'outAllow' : 'outDeny')] += 1; }
    return c;
  };
  const rulesLine = (nsgNode) => {
    const rules = nsgRules.get(nsgNode.id);
    if (rules === undefined) return `${nsgNode.name}: not in this inventory, so its rules are not shown`;
    if (rules === null) return `${nsgNode.name}: its rules were not read`;
    if (!rules.length) return `${nsgNode.name}: no rules of its own are configured; only the platform's default rules apply`;
    const c = countRules(rules);
    return `${nsgNode.name}: configured rules: inbound ${c.inAllow} allow, ${c.inDeny} deny; outbound ${c.outAllow} allow, ${c.outDeny} deny`;
  };
  const ruleRows = (appliesTo, nsgNode) => (nsgRules.get(nsgNode.id) ?? []).map((x) => [
    appliesTo, nodeCell(nsgNode), x.name ?? { muted: 'unnamed' }, orMissing(x.direction),
    x.fromAnywhere ? { flag: `${x.access} from any source`, tone: 'warn' } : orMissing(x.access),
    orMissing(x.priority), orMissing(x.protocol), orMissing(x.source), orMissing(x.destination),
    x.ports === null ? { muted: 'not recorded' } : (x.managementPort && lower(x.access) === 'allow' && lower(x.direction) === 'inbound' ? { flag: x.ports, tone: 'info' } : x.ports),
  ]);
  const RULE_HEAD = ['Applies to', 'Security group', 'Rule', 'Direction', 'Action', 'Priority', 'Protocol', 'Source', 'Destination', 'Ports'];

  // ---- route tables -----------------------------------------------------------------------
  const routeRows = (appliesTo, tableNode) => {
    const entry = recordOf.get(tableNode.id);
    if (!entry) return [[appliesTo, nodeCell(tableNode), { muted: 'not in this inventory' }, '', '', '', '']];
    const hops = edgesOut(tableNode.id, 'next-hop');
    return arr(entry.p.routes).map((route) => {
      const rp = route?.properties ?? {};
      const hop = typeof rp.nextHopIpAddress === 'string' ? hops.find((e) => arr(e.evidence).some((ev) => ev.value === rp.nextHopIpAddress)) : null;
      const appliance = hop ? { node: hop.to, note: 'inferred: the only resource in this inventory with that address' } : (rp.nextHopIpAddress ? { muted: 'no single resource in this inventory has that address' } : '');
      return [appliesTo, nodeCell(tableNode), route?.name ?? { muted: 'unnamed' }, orMissing(rp.addressPrefix),
        lower(rp.nextHopType) === 'virtualappliance' ? { flag: 'Virtual appliance', tone: 'info' } : orMissing(rp.nextHopType), rp.nextHopIpAddress ?? '', appliance];
    });
  };
  const ROUTE_HEAD = ['Applies to', 'Route table', 'Route', 'Address prefix', 'Next hop type', 'Next hop address', 'Appliance'];

  // ---- private endpoints ------------------------------------------------------------------
  const zoneGroupsOf = new Map(); // private endpoint node id -> [zone arm ids]
  for (const { r, p } of all(T.zoneGroup)) {
    const pe = nodeOf(String(r.id).replace(/\/privatednszonegroups\/[^/]+$/i, ''));
    if (!pe) continue;
    zoneGroupsOf.set(pe.id, [...(zoneGroupsOf.get(pe.id) ?? []), ...arr(p.privateDnsZoneConfigs).map((c) => c?.properties?.privateDnsZoneId).filter((x) => typeof x === 'string')]);
  }
  const endpointInfo = ({ p, node }) => {
    const connections = [...arr(p.privateLinkServiceConnections).map((c) => ({ c, manual: false })), ...arr(p.manualPrivateLinkServiceConnections).map((c) => ({ c, manual: true }))];
    const ips = new Set();
    for (const nicRef of arr(p.networkInterfaces)) for (const cfg of arr(recordOf.get(nodeOf(nicRef?.id)?.id)?.p.ipConfigurations)) if (cfg?.properties?.privateIPAddress) ips.add(cfg.properties.privateIPAddress);
    for (const cfg of arr(p.customDnsConfigs)) for (const ip of arr(cfg?.ipAddresses)) ips.add(ip);
    return {
      node, subnet: p.subnet?.id ?? null, ips: [...ips],
      targets: connections.map(({ c, manual }) => ({ id: c?.properties?.privateLinkServiceId ?? null, subresources: arr(c?.properties?.groupIds), state: c?.properties?.privateLinkServiceConnectionState?.status ?? null, manual })),
      names: arr(p.customDnsConfigs).map((c) => c?.fqdn).filter(Boolean), zones: zoneGroupsOf.get(node.id) ?? null,
    };
  };
  const endpoints = all(T.privateEndpoint).map(endpointInfo);
  const endpointRow = (e) => [
    nodeCell(e.node), subnetCell(e.subnet), e.ips.length ? e.ips.join(', ') : { muted: 'not recorded' },
    list(e.targets.map((t) => cellFor(t.id))), list(e.targets.map((t) => (t.subresources.length ? t.subresources.join(', ') : { muted: 'not recorded' }))),
    list(e.targets.map((t) => (t.state ? `${t.state}${t.manual ? ' (manual approval)' : ''}` : { muted: 'not recorded' }))),
    e.zones === null ? { muted: 'not recorded' } : cellsFor(e.zones),
  ];
  const ENDPOINT_HEAD = ['Private endpoint', 'Subnet', 'Private IP', 'Target', 'Sub-resource', 'Connection state', 'DNS zones'];

  // ---- networks, peerings, subnets ----------------------------------------------------------
  const vnets = all(T.vnet);
  const vnetByNode = new Map(vnets.map((v) => [v.node.id, v]));
  const peeringsOf = (v) => arr(v.p.virtualNetworkPeerings).map((pe) => {
    const pp = pe?.properties ?? {};
    const remoteId = pp.remoteVirtualNetwork?.id ?? null;
    const remoteNode = nodeOf(remoteId);
    const remote = remoteNode ? vnetByNode.get(remoteNode.id) : null;
    const back = remote ? arr(remote.p.virtualNetworkPeerings).find((x) => lower(x?.properties?.remoteVirtualNetwork?.id) === lower(v.r.id)) : null;
    return {
      name: pe?.name ?? null, remoteId, remoteNode, state: pp.peeringState ?? null, sync: pp.peeringSyncLevel ?? null,
      forwarded: pp.allowForwardedTraffic, gatewayTransit: pp.allowGatewayTransit, useRemoteGateways: pp.useRemoteGateways, access: pp.allowVirtualNetworkAccess,
      crossAccount: remoteId ? subOf(remoteId) !== lower(v.r.subscriptionId) && subOf(remoteId) !== subOf(v.r.id) : false,
      otherSide: remote ? (back ? { stated: true, state: back.properties?.peeringState ?? null } : { stated: false }) : null,
    };
  });
  const peerings = new Map(vnets.map((v) => [v.node.id, peeringsOf(v)]));

  // What sits in each network, by type, through the subnet each thing names.
  const inNetwork = new Map(vnets.map((v) => [v.node.id, { firewalls: [], gateways: [], bastions: [], appGateways: [], endpoints: 0 }]));
  const networkOfSubnet = (subnetArmId) => nodeOf(vnetIdOfSubnet(subnetArmId));
  const place = (key, entry, subnetIds) => {
    for (const net of new Set(subnetIds.map(networkOfSubnet).filter(Boolean).map((n) => n.id))) inNetwork.get(net)?.[key].push(entry);
  };
  const ipConfigSubnets = (p, key = 'ipConfigurations') => arr(p[key]).map((c) => c?.properties?.subnet?.id).filter(Boolean);
  for (const e of all(T.firewall)) place('firewalls', e, ipConfigSubnets(e.p));
  for (const e of all(T.vnetGateway)) place('gateways', e, ipConfigSubnets(e.p));
  for (const e of all(T.bastion)) place('bastions', e, ipConfigSubnets(e.p));
  for (const e of all(T.appGateway)) place('appGateways', e, ipConfigSubnets(e.p, 'gatewayIPConfigurations'));
  for (const e of endpoints) { const net = networkOfSubnet(e.subnet); if (net && inNetwork.has(net.id)) inNetwork.get(net.id).endpoints += 1; }

  // Route tables on other networks' subnets whose next hop is an appliance in this network.
  const routedThrough = new Map(); // network node id -> Set of other network names
  for (const v of vnets) {
    for (const s of arr(v.p.subnets)) {
      const table = nodeOf(s?.properties?.routeTable?.id);
      if (!table) continue;
      for (const hop of edgesOut(table.id, 'next-hop')) {
        const target = recordOf.get(hop.to);
        const subnetIds = target ? [...ipConfigSubnets(target.p), ...ipConfigSubnets(target.p, 'frontendIPConfigurations')] : [];
        for (const net of subnetIds.map(networkOfSubnet).filter(Boolean)) {
          if (net.id === v.node.id) continue;
          if (!routedThrough.has(net.id)) routedThrough.set(net.id, new Set());
          routedThrough.get(net.id).add(v.node.name);
        }
      }
    }
  }
  const usesGatewaysOf = new Map(); // network node id -> names of networks that use its gateways
  for (const v of vnets) for (const pe of peerings.get(v.node.id)) if (pe.useRemoteGateways === true && pe.remoteNode) {
    if (!usesGatewaysOf.has(pe.remoteNode.id)) usesGatewaysOf.set(pe.remoteNode.id, new Set());
    usesGatewaysOf.get(pe.remoteNode.id).add(v.node.name);
  }

  // "Looks like a hub": several peerings, and at least one sign that others send traffic through it.
  const hubs = [];
  const hubEvidence = new Map();
  for (const v of vnets) {
    const mine = peerings.get(v.node.id);
    const here = inNetwork.get(v.node.id);
    const signs = [];
    const transit = mine.filter((x) => x.gatewayTransit === true).length;
    if (transit) signs.push(`${transit} of its peerings allow gateway transit (allowGatewayTransit is true)`);
    const users = [...(usesGatewaysOf.get(v.node.id) ?? [])].sort();
    if (users.length) signs.push(`${users.length} peered network${users.length === 1 ? '' : 's'} are set to use its gateways (useRemoteGateways is true): ${users.join(', ')}`);
    if (here.gateways.length) signs.push(`it holds ${here.gateways.map((g) => `${lower(g.p.gatewayType) === 'expressroute' ? 'ExpressRoute' : 'VPN'} gateway ${g.node.name}`).join(' and ')}`);
    if (here.firewalls.length) signs.push(`it holds Azure Firewall ${here.firewalls.map((f) => f.node.name).join(', ')}`);
    const through = [...(routedThrough.get(v.node.id) ?? [])].sort();
    if (through.length) signs.push(`route tables on subnets of ${through.join(', ')} name an address in it as next hop (inferred from the address)`);
    if (mine.length >= 2 && signs.length) {
      const evidence = [`it has ${mine.length} peerings`, ...signs];
      hubEvidence.set(v.node.id, evidence);
      hubs.push({ node: v.node.id, name: v.node.name, evidence, spokes: mine.map((x) => x.remoteNode?.id).filter(Boolean) });
    }
  }
  const hubIds = new Set(hubs.map((h) => h.node));

  const networks = new Map();
  const subnets = new Map();
  for (const v of vnets) {
    const mine = peerings.get(v.node.id);
    const here = inNetwork.get(v.node.id);
    const lines = [];
    if (arr(v.p.dhcpOptions?.dnsServers).length) lines.push(`Custom DNS servers: ${v.p.dhcpOptions.dnsServers.join(', ')}`);
    if (v.p.ddosProtectionPlan?.id) lines.push(`DDoS protection plan: ${last(v.p.ddosProtectionPlan.id)}`);
    else if (v.p.enableDdosProtection === false) lines.push('DDoS protection plan: none configured');
    if (!hubIds.has(v.node.id) && mine.some((x) => x.remoteNode && hubIds.has(x.remoteNode.id))) lines.push(`Looks like a spoke of ${mine.filter((x) => x.remoteNode && hubIds.has(x.remoteNode.id)).map((x) => x.remoteNode.name).join(', ')}`);

    const tables = [];
    if (mine.length) tables.push({
      caption: 'Peerings as configured on this network',
      head: ['Peering', 'Remote network', 'State', 'Forwarded traffic', 'Gateway transit', 'Uses remote gateways', 'Other subscription', 'Stated by the other side'],
      rows: mine.map((x) => [x.name ?? { muted: 'unnamed' }, cellFor(x.remoteId),
        x.state ? (lower(x.state) === 'connected' ? x.state : { flag: x.state, tone: 'warn' }) : { muted: 'not recorded' },
        yesNo(x.forwarded), yesNo(x.gatewayTransit), yesNo(x.useRemoteGateways), x.crossAccount ? 'Yes' : 'No',
        x.otherSide === null ? { muted: 'the other network is not in this inventory' } : x.otherSide.stated ? `Yes${x.otherSide.state ? `, ${x.otherSide.state}` : ''}` : { flag: 'No', tone: 'warn' }]),
    });

    const ruleTable = []; const routeTable = []; const interfaceRows = [];
    for (const s of arr(v.p.subnets)) {
      const sn = nodeOf(s?.id);
      if (!sn) continue;
      const sp = s.properties ?? {};
      const sLines = [];
      const prefixes = arr(sp.addressPrefixes).filter((x) => typeof x === 'string');
      if (prefixes.length > 1) sLines.push(`Address prefixes: ${prefixes.join(', ')}`);
      const delegations = arr(sp.delegations).map((d) => d?.properties?.serviceName).filter(Boolean);
      if (delegations.length) sLines.push(`Delegated to: ${delegations.join(', ')}`);
      const serviceEndpoints = arr(sp.serviceEndpoints).map((d) => d?.service).filter(Boolean);
      if (serviceEndpoints.length) sLines.push(`Service endpoints: ${serviceEndpoints.join(', ')}`);
      if (typeof sp.privateEndpointNetworkPolicies === 'string') sLines.push(`Network policies for private endpoints: ${sp.privateEndpointNetworkPolicies}`);
      const nsg = nodeOf(sp.networkSecurityGroup?.id);
      if (nsg) { sLines.push(rulesLine(nsg)); ruleTable.push(...ruleRows({ node: sn.id, note: 'subnet' }, nsg)); }
      const table = nodeOf(sp.routeTable?.id);
      if (table) {
        const entry = recordOf.get(table.id);
        const routes = arr(entry?.p.routes);
        if (entry) sLines.push(`${table.name}: ${routes.length} configured route${routes.length === 1 ? '' : 's'}${routes.some((x) => lower(x?.properties?.nextHopType) === 'virtualappliance') ? ', next hop a virtual appliance' : ''}${entry.p.disableBgpRoutePropagation === true ? '; gateway route propagation is off' : ''}`);
        routeTable.push(...routeRows({ node: sn.id }, table));
      }
      // Interfaces in the subnet, with the rules attached at interface level.
      for (const edge of edgesIn(sn.id, 'subnet')) {
        const nic = recordOf.get(edge.from);
        if (!nic || lower(nic.r.type) !== T.nic) continue;
        const configs = arr(nic.p.ipConfigurations).filter((c) => lower(c?.properties?.subnet?.id) === lower(s.id));
        const nicNsg = nodeOf(nic.p.networkSecurityGroup?.id);
        if (nicNsg) ruleTable.push(...ruleRows({ node: nic.node.id, note: 'interface' }, nicNsg));
        const groups = configs.flatMap((c) => arr(c?.properties?.applicationSecurityGroups).map((g) => g?.id)).filter(Boolean);
        const owner = nic.p.virtualMachine?.id ?? nic.p.privateEndpoint?.id ?? null;
        interfaceRows.push([nodeCell(nic.node), owner ? cellFor(owner) : { muted: 'no owner recorded' }, { node: sn.id },
          list(configs.map((c) => c?.properties?.privateIPAddress).filter(Boolean)), cellsFor(configs.map((c) => c?.properties?.publicIPAddress?.id).filter(Boolean)),
          nicNsg ? nodeCell(nicNsg) : { muted: 'none on the interface' }, cellsFor(groups)]);
      }
      if (sLines.length) subnets.set(sn.id, { lines: sLines });
    }
    if (interfaceRows.length) tables.push({ caption: 'Network interfaces', head: ['Interface', 'Used by', 'Subnet', 'Private IP', 'Public IP', 'Security group on the interface', 'Application security groups'], rows: interfaceRows });
    if (ruleTable.length) tables.push({ caption: 'Security rules as configured, at subnet and interface level', head: RULE_HEAD, rows: ruleTable, note: 'Only the rules written on each group are listed. The platform\'s default rules, rules from a network manager and the effective result of combining subnet and interface rules are not read.' });
    if (routeTable.length) tables.push({ caption: 'User-defined routes as configured', head: ROUTE_HEAD, rows: routeTable, note: 'A configured route is not an effective route: system routes, propagated gateway routes and more specific prefixes are not read.' });
    const own = endpoints.filter((e) => networkOfSubnet(e.subnet)?.id === v.node.id);
    if (own.length) tables.push({ caption: 'Private endpoints in this network', head: ENDPOINT_HEAD, rows: own.map(endpointRow) });

    networks.set(v.node.id, {
      lines, tables, hub: hubIds.has(v.node.id), hubEvidence: hubEvidence.get(v.node.id) ?? null,
      summary: { peerings: mine.length, disconnected: mine.filter((x) => x.state && lower(x.state) !== 'connected').length, endpoints: here.endpoints, gateways: here.gateways.length, firewalls: here.firewalls.length, crossAccount: mine.filter((x) => x.crossAccount).length },
      search: [v.node.name, ...arr(v.p.addressSpace?.addressPrefixes), ...arr(v.p.subnets).flatMap((s) => [s?.name, s?.properties?.addressPrefix]), v.r.resourceGroup, v.r.subscriptionId, v.r.location].filter(Boolean).join(' '),
    });
  }

  // ---- sections -----------------------------------------------------------------------------
  const sections = [];
  const push = (id, eyebrow, title, intro, tables) => { const kept = tables.filter((t) => t && t.rows.length); if (kept.length) sections.push({ id, eyebrow, title, intro, tables: kept }); };

  // Hub and spoke.
  const vhubs = all(T.vhub);
  push('hubs', 'Topology', 'Hub and spoke', 'A network is said to look like a hub when it has two or more peerings and at least one sign that other networks send traffic through it. This is read from configuration; it is a description, not a judgement.', [
    { caption: 'Networks that look like a hub', head: ['Network', 'Evidence', 'Peered networks'], rows: hubs.map((h) => [{ node: h.node }, { list: h.evidence }, list(h.spokes.map((id) => ({ node: id })))]) },
    { caption: 'Virtual WAN hubs (hubs by type)', head: ['Virtual hub', 'Address prefix', 'Virtual WAN', 'Connected networks'], rows: vhubs.map(({ r, p, node }) => [nodeCell(node), orMissing(p.addressPrefix), cellFor(p.virtualWan?.id),
      list(all(T.hubConnection).filter((c) => lower(c.r.id).startsWith(`${lower(r.id)}/`)).map((c) => cellFor(c.p.remoteVirtualNetwork?.id)))]) },
  ]);

  // Security groups.
  const attachedTo = (nsgNode) => edgesIn(nsgNode.id, 'network-security-group').map((e) => nodes.get(e.from)).filter(Boolean);
  push('rules', 'Filtering', 'Network security groups and their rules', 'Rules as written on each group. Whether traffic is allowed in practice also depends on the platform\'s default rules, on groups at the other level (subnet or interface), on firewalls and on routes, which are not evaluated here.', [
    { caption: 'Network security groups', head: ['Security group', 'Attached to', 'Inbound allow', 'Inbound deny', 'Outbound allow', 'Outbound deny', 'Notes'],
      rows: all(T.nsg).map(({ node }) => {
        const rules = nsgRules.get(node.id); const to = attachedTo(node);
        const c = rules ? countRules(rules) : null;
        const open = (rules ?? []).filter((x) => x.fromAnywhere);
        return [nodeCell(node), to.length ? list(to.map((n) => ({ node: n.id, note: lower(n.type) === T.subnet ? 'subnet' : 'interface' }))) : { flag: 'nothing in this inventory', tone: 'info' },
          c ? c.inAllow : { muted: 'not read' }, c ? c.inDeny : { muted: 'not read' }, c ? c.outAllow : { muted: 'not read' }, c ? c.outDeny : { muted: 'not read' },
          open.length ? { flag: `${open.length} inbound rule${open.length === 1 ? '' : 's'} allow any source: ${open.map((x) => x.name).join(', ')}`, tone: 'warn' } : (rules && !rules.length ? 'No rules of its own' : '')];
      }) },
    { caption: 'Application security groups', head: ['Application security group', 'Members', 'Named by rules of'],
      rows: all(T.asg).map(({ node }) => [nodeCell(node), list(edgesIn(node.id, 'application-security-group').map((e) => ({ node: e.from }))), list(edgesIn(node.id, 'rule-group').map((e) => ({ node: e.from })))]) },
  ]);

  // Routes.
  const tableRows = all(T.routeTable).flatMap(({ node }) => {
    const users = edgesIn(node.id, 'route-table').map((e) => ({ node: e.from }));
    const rows = routeRows(users.length ? list(users) : { flag: 'no subnet in this inventory', tone: 'info' }, node);
    return rows.length ? rows : [[users.length ? list(users) : { flag: 'no subnet in this inventory', tone: 'info' }, nodeCell(node), { muted: 'no routes configured' }, '', '', '', '']];
  });
  push('udr', 'Routing', 'Route tables and user-defined routes', 'Routes as configured. A next hop that is a virtual appliance is matched to a resource only when exactly one resource in this inventory has that private IP address; that match is inferred. Effective routes are not read.', [
    { caption: 'User-defined routes', head: ROUTE_HEAD, rows: tableRows },
  ]);

  // Private connectivity.
  const zones = all(T.dnsZone);
  const linkRows = all(T.dnsLink).map(({ r, p, node }) => {
    const zone = nodeOf(String(r.id).replace(/\/virtualnetworklinks\/[^/]+$/i, ''));
    const crosses = p.virtualNetwork?.id && subOf(p.virtualNetwork.id) !== subOf(r.id);
    return [zone ? nodeCell(zone) : { muted: last(String(r.id).replace(/\/virtualnetworklinks\/[^/]+$/i, '')) }, nodeCell(node), cellFor(p.virtualNetwork?.id), yesNo(p.registrationEnabled), orMissing(p.virtualNetworkLinkState), crosses ? 'Yes' : 'No'];
  });
  const recordRows = all(T.dnsA).map(({ r, p, node }) => {
    const zone = nodeOf(String(r.id).replace(/\/a\/[^/]+$/i, ''));
    const targets = edgesOut(node.id, 'resolves-to').map((e) => ({ node: e.to, note: 'inferred from the address' }));
    return [zone ? nodeCell(zone) : { muted: 'zone not in inventory' }, nodeCell(node), list(arr(p.aRecords).map((a) => a?.ipv4Address).filter(Boolean)), targets.length ? list(targets) : { muted: 'no single resource in this inventory has that address' }];
  });
  push('private', 'Private connectivity', 'Private endpoints, Private Link services and private DNS', 'A private endpoint is a network interface in a subnet that is connected to one service. The connection state is the approval state Azure reports, not a test of the connection.', [
    { caption: 'Private endpoints', head: ENDPOINT_HEAD, rows: endpoints.map(endpointRow) },
    { caption: 'Private Link services', head: ['Private Link service', 'Load balancer front end', 'Subnet', 'Private endpoint connections', 'Visible to'],
      rows: all(T.privateLinkService).map(({ p, node }) => [nodeCell(node), list(arr(p.loadBalancerFrontendIpConfigurations).map((f) => cellFor(String(f?.id ?? '').replace(/\/frontendipconfigurations\/[^/]+$/i, ''), last(f?.id)))),
        list([...new Set(arr(p.ipConfigurations).map((c) => c?.properties?.subnet?.id).filter(Boolean))].map(subnetCell)), Array.isArray(p.privateEndpointConnections) ? cellsFor(p.privateEndpointConnections.map((c) => c?.properties?.privateEndpoint?.id)) : { muted: 'not recorded' },
        arr(p.visibility?.subscriptions).length ? p.visibility.subscriptions.join(', ') : { muted: 'not recorded' }]) },
    { caption: 'Private DNS zones', head: ['Zone', 'Linked networks', 'Record sets'],
      rows: zones.map(({ p, node }) => [nodeCell(node), list(edgesOut(node.id, 'dns-link').concat(edgesIn(node.id, 'dns-link')).map((e) => ({ node: e.from === node.id ? e.to : e.from }))), orMissing(p.numberOfRecordSets)]) },
    { caption: 'Private DNS zone links', head: ['Zone', 'Link', 'Network', 'Auto-registration', 'Link state', 'Other subscription'], rows: linkRows },
    { caption: 'Private DNS A records (when the inventory carries them)', head: ['Zone', 'Record', 'Addresses', 'Points at'], rows: recordRows },
  ]);

  // Load balancing and entry points.
  const poolMembers = (ownerNode, poolName) => edgesIn(ownerNode.id, 'backend-pool').filter((e) => arr(e.evidence).some((ev) => lower(ev.value).includes(`/backendaddresspools/${lower(poolName)}`))).map((e) => ({ node: e.from }));
  const frontDoorRows = [
    ...all(T.frontDoor).map(({ p, node }) => [nodeCell(node), 'Front Door (classic)', list(arr(p.frontendEndpoints).map((f) => f?.properties?.hostName).filter(Boolean)),
      list(arr(p.backendPools).flatMap((b) => arr(b?.properties?.backends).map((x) => x?.address).filter(Boolean))), list(edgesOut(node.id, 'backend').map((e) => ({ node: e.to, note: e.basis ?? e.derivation })))]),
    ...all(T.afdProfile).map(({ r, node }) => {
      const below = (type) => all(type).filter((x) => lower(x.r.id).startsWith(`${lower(r.id)}/`));
      const origins = below(T.afdOrigin);
      return [nodeCell(node), r.sku?.name ?? { muted: 'not recorded' }, list(below(T.afdEndpoint).map((x) => x.p.hostName ?? x.node.name)),
        origins.length ? list(origins.map((o) => o.p.hostName ?? o.node.name)) : { muted: 'origins are not in this inventory' },
        list(origins.flatMap((o) => edgesOut(o.node.id, 'backend').map((e) => ({ node: e.to, note: e.basis ?? e.derivation }))))];
    }),
  ];
  push('entry', 'Traffic', 'Load balancers, application gateways, Front Door and Traffic Manager', 'Front ends and back ends as configured. Health of a back end, and which rule sends traffic to which pool, are not read.', [
    { caption: 'Load balancers', head: ['Load balancer', 'SKU', 'Front ends', 'Back-end pools and members', 'Rules'],
      rows: all(T.loadBalancer).map(({ r, p, node }) => [nodeCell(node), r.sku?.name ?? { muted: 'not recorded' },
        list(arr(p.frontendIPConfigurations).map((f) => { const fp = f?.properties ?? {}; return fp.publicIPAddress?.id ? publicCell(fp.publicIPAddress.id) : `${f?.name ?? 'front end'}: ${fp.privateIPAddress ?? 'private'}${fp.subnet?.id ? ` in ${subnetLabel(fp.subnet.id)}` : ''}`; })),
        Array.isArray(p.backendAddressPools) ? list(p.backendAddressPools.map((b) => { const members = poolMembers(node, b?.name); return members.length ? { list: [`${b?.name}:`, ...members] } : `${b?.name}: no member in this inventory`; })) : { muted: 'not recorded' },
        Array.isArray(p.loadBalancingRules) ? p.loadBalancingRules.length : { muted: 'not recorded' }]) },
    { caption: 'Application gateways', head: ['Application gateway', 'SKU', 'Subnet', 'Front ends', 'Listeners', 'Back-end pools and targets', 'Web application firewall'],
      rows: all(T.appGateway).map(({ p, node }) => [nodeCell(node), p.sku?.tier ?? p.sku?.name ?? { muted: 'not recorded' }, list(ipConfigSubnets(p, 'gatewayIPConfigurations').map(subnetCell)),
        list(arr(p.frontendIPConfigurations).map((f) => { const fp = f?.properties ?? {}; return fp.publicIPAddress?.id ? publicCell(fp.publicIPAddress.id) : `${f?.name ?? 'front end'}: ${fp.privateIPAddress ?? 'private'}`; })),
        Array.isArray(p.httpListeners) ? p.httpListeners.length : { muted: 'not recorded' },
        Array.isArray(p.backendAddressPools) ? list(p.backendAddressPools.map((b) => { const targets = arr(b?.properties?.backendAddresses).map((a) => a?.fqdn ?? a?.ipAddress).filter(Boolean); const members = poolMembers(node, b?.name); return { list: [`${b?.name}: ${targets.join(', ') || (members.length ? '' : 'no target configured')}`, ...members] }; })) : { muted: 'not recorded' },
        p.firewallPolicy?.id ? cellFor(p.firewallPolicy.id) : (p.webApplicationFirewallConfiguration ? `${p.webApplicationFirewallConfiguration.enabled ? 'Enabled' : 'Not enabled'}${p.webApplicationFirewallConfiguration.firewallMode ? `, ${p.webApplicationFirewallConfiguration.firewallMode}` : ''}` : { muted: 'not recorded' })]) },
    { caption: 'Front Door', head: ['Profile', 'Tier', 'Endpoints', 'Origins as configured', 'Matched to a resource'], rows: frontDoorRows },
    { caption: 'Traffic Manager', head: ['Profile', 'Routing method', 'DNS name', 'Endpoints as configured'],
      rows: all(T.trafficManager).map(({ p, node }) => [nodeCell(node), orMissing(p.trafficRoutingMethod), p.dnsConfig?.fqdn ?? p.dnsConfig?.relativeName ?? { muted: 'not recorded' },
        list(arr(p.endpoints).map((e) => { const ep = e?.properties ?? {}; const note = [last(e?.type), ep.endpointStatus].filter(Boolean).join(', '); return ep.targetResourceId && nodeOf(ep.targetResourceId) ? { node: nodeOf(ep.targetResourceId).id, note } : `${e?.name}: ${ep.target ?? 'no target'}${note ? ` (${note})` : ''}`; }))]) },
  ]);

  // Firewalls and protection.
  push('protect', 'Protection', 'Firewalls, NAT gateways, Bastion and DDoS protection', 'What is deployed and where, as configured. Firewall rules live in the firewall policy\'s rule collection groups, which are not read.', [
    { caption: 'Azure Firewall', head: ['Firewall', 'SKU', 'Policy', 'Subnet or hub', 'Private IP', 'Public IPs', 'Threat intelligence'],
      rows: all(T.firewall).map(({ p, node }) => [nodeCell(node), [p.sku?.name, p.sku?.tier].filter(Boolean).join(' / ') || { muted: 'not recorded' }, p.firewallPolicy?.id ? cellFor(p.firewallPolicy.id) : { muted: 'none recorded' },
        p.virtualHub?.id ? cellFor(p.virtualHub.id, 'virtual hub') : list(ipConfigSubnets(p).map(subnetCell)), list(arr(p.ipConfigurations).map((c) => c?.properties?.privateIPAddress).filter(Boolean)),
        list([...arr(p.ipConfigurations), ...(p.managementIpConfiguration ? [p.managementIpConfiguration] : [])].map((c) => c?.properties?.publicIPAddress?.id).filter(Boolean).map(publicCell)), orMissing(p.threatIntelMode)]) },
    { caption: 'NAT gateways', head: ['NAT gateway', 'Public IPs', 'Public IP prefixes', 'Subnets that use it'],
      rows: all(T.natGateway).map(({ p, node }) => [nodeCell(node), list(arr(p.publicIpAddresses).map((x) => x?.id).filter(Boolean).map(publicCell)), cellsFor(arr(p.publicIpPrefixes).map((x) => x?.id)), list(edgesIn(node.id, 'nat-gateway').map((e) => ({ node: e.from })))]) },
    { caption: 'Bastion', head: ['Bastion host', 'SKU', 'Subnet', 'Public IP'],
      rows: all(T.bastion).map(({ r, p, node }) => [nodeCell(node), r.sku?.name ?? { muted: 'not recorded' }, list(ipConfigSubnets(p).map(subnetCell)), list(arr(p.ipConfigurations).map((c) => c?.properties?.publicIPAddress?.id).filter(Boolean).map(publicCell))]) },
    { caption: 'DDoS protection plans', head: ['Plan', 'Networks that name it'],
      rows: all(T.ddos).map(({ node }) => [nodeCell(node), list(edgesIn(node.id, 'ddos-protection').map((e) => ({ node: e.from })))]) },
  ]);

  // Hybrid connectivity.
  const gatewayKind = (p) => (lower(p.gatewayType) === 'expressroute' ? 'ExpressRoute' : lower(p.gatewayType) === 'vpn' ? 'VPN' : p.gatewayType ?? null);
  push('hybrid', 'Hybrid connectivity', 'VPN, ExpressRoute and Virtual WAN (configured, not verified)', 'Links to networks outside Azure as configured. A status shown here is the value Azure reported on the record when the inventory was read. Nothing was tested: a connection that says Connected is not proof that traffic passes, and the far side is never contacted.', [
    { caption: 'Virtual network gateways', head: ['Gateway', 'Type', 'SKU', 'Network', 'Public IPs', 'Active-active', 'BGP'],
      rows: all(T.vnetGateway).map(({ p, node }) => [nodeCell(node), orMissing(gatewayKind(p)), p.sku?.name ?? { muted: 'not recorded' }, list([...new Set(ipConfigSubnets(p).map(vnetIdOfSubnet))].map((id) => cellFor(id))),
        list(arr(p.ipConfigurations).map((c) => c?.properties?.publicIPAddress?.id).filter(Boolean).map(publicCell)), yesNo(p.activeActive), p.enableBgp === true ? `Yes${p.bgpSettings?.asn ? `, ASN ${p.bgpSettings.asn}` : ''}` : yesNo(p.enableBgp)]) },
    { caption: 'Connections', head: ['Connection', 'Type', 'Gateway', 'Other end', 'Status reported by Azure', 'Protocol', 'BGP'],
      rows: all(T.connection).map(({ p, node }) => [nodeCell(node), orMissing(p.connectionType), cellFor(p.virtualNetworkGateway1?.id),
        p.localNetworkGateway2?.id ? cellFor(p.localNetworkGateway2.id, 'local network gateway') : p.peer?.id ? cellFor(p.peer.id, 'ExpressRoute circuit') : p.virtualNetworkGateway2?.id ? cellFor(p.virtualNetworkGateway2.id, 'gateway') : { muted: 'not recorded' },
        p.connectionStatus ? (lower(p.connectionStatus) === 'connected' ? p.connectionStatus : { flag: p.connectionStatus, tone: 'warn' }) : { muted: 'not recorded' }, orMissing(p.connectionProtocol), yesNo(p.enableBgp)]) },
    { caption: 'Local network gateways (the sites on the other side)', head: ['Local network gateway', 'Address or name of the device', 'Address prefixes behind it', 'BGP'],
      rows: all(T.localGateway).map(({ p, node }) => [nodeCell(node), p.gatewayIpAddress ?? p.fqdn ?? { muted: 'not recorded' }, list(arr(p.localNetworkAddressSpace?.addressPrefixes)), p.bgpSettings?.asn ? `ASN ${p.bgpSettings.asn}` : { muted: 'not recorded' }]) },
    { caption: 'ExpressRoute circuits', head: ['Circuit', 'Provider', 'Peering location', 'Bandwidth (Mbps)', 'SKU', 'Circuit state', 'Provider state', 'Peerings'],
      rows: all(T.circuit).map(({ r, p, node }) => [nodeCell(node), orMissing(p.serviceProviderProperties?.serviceProviderName), orMissing(p.serviceProviderProperties?.peeringLocation), orMissing(p.serviceProviderProperties?.bandwidthInMbps),
        [r.sku?.tier, r.sku?.family].filter(Boolean).join(' / ') || { muted: 'not recorded' }, orMissing(p.circuitProvisioningState), orMissing(p.serviceProviderProvisioningState),
        Array.isArray(p.peerings) ? list(p.peerings.map((x) => `${x?.name}${x?.properties?.state ? ` (${x.properties.state})` : ''}`)) : { muted: 'not recorded' }]) },
    { caption: 'ExpressRoute gateways in virtual hubs', head: ['Gateway', 'Virtual hub', 'Circuits'],
      rows: all(T.erGateway).map(({ p, node }) => [nodeCell(node), cellFor(p.virtualHub?.id), list(edgesOut(node.id, 'circuit').map((e) => ({ node: e.to })))]) },
    { caption: 'Virtual WANs', head: ['Virtual WAN', 'Type', 'Branch-to-branch traffic', 'Hubs', 'VPN sites'],
      rows: all(T.vwan).map(({ p, node }) => [nodeCell(node), orMissing(p.type), yesNo(p.allowBranchToBranchTraffic), list(edgesIn(node.id, 'virtual-wan').filter((e) => lower(nodes.get(e.from)?.type) === T.vhub).map((e) => ({ node: e.from }))),
        list(edgesIn(node.id, 'virtual-wan').filter((e) => lower(nodes.get(e.from)?.type) === T.vpnSite).map((e) => ({ node: e.from })))]) },
    { caption: 'Virtual hubs', head: ['Virtual hub', 'Address prefix', 'Gateways and firewall in the hub', 'Connected networks', 'Routing state'],
      rows: vhubs.map(({ r, p, node }) => [nodeCell(node), orMissing(p.addressPrefix), list(edgesIn(node.id, 'virtual-hub').map((e) => ({ node: e.from }))),
        list(all(T.hubConnection).filter((c) => lower(c.r.id).startsWith(`${lower(r.id)}/`)).map((c) => cellFor(c.p.remoteVirtualNetwork?.id))), orMissing(p.routingState)]) },
    { caption: 'VPN gateways in virtual hubs, and their sites', head: ['VPN gateway', 'Virtual hub', 'Connections as configured'],
      rows: all(T.vpnGateway).map(({ p, node }) => [nodeCell(node), cellFor(p.virtualHub?.id), list(arr(p.connections).map((c) => (nodeOf(c?.properties?.remoteVpnSite?.id) ? { node: nodeOf(c.properties.remoteVpnSite.id).id, note: [c?.name, c?.properties?.connectionStatus].filter(Boolean).join(', ') } : `${c?.name}: ${last(c?.properties?.remoteVpnSite?.id) ?? 'no site recorded'}`)))]) },
    { caption: 'VPN sites', head: ['Site', 'Address of the device', 'Address space behind it', 'Virtual WAN'],
      rows: all(T.vpnSite).map(({ p, node }) => [nodeCell(node), orMissing(p.ipAddress), list(arr(p.addressSpace?.addressPrefixes)), cellFor(p.virtualWan?.id)]) },
  ]);

  // Cross-subscription connectivity.
  const NAMES = { peering: 'Peering', 'private-link': 'Private endpoint to its target', 'dns-link': 'Private DNS zone link', 'hub-connection': 'Virtual hub connection', subnet: 'Placed in a subnet of another subscription', 'network-rule': 'Service firewall rule for a subnet', gateway: 'Connection to a gateway', circuit: 'Connection to a circuit', 'next-hop': 'Route to an appliance (inferred)', backend: 'Back end', 'backend-pool': 'Back-end pool member' };
  const seenPairs = new Set();
  const crossRows = [];
  for (const e of graph.edges) {
    if (!NAMES[e.kind]) continue;
    const a = nodes.get(e.from); const b = nodes.get(e.to);
    if (!a || !b || !account(a) || !account(b) || account(a) === account(b)) continue;
    const key = e.kind === 'peering' ? `peering|${[a.id, b.id].sort().join('|')}` : e.id;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    crossRows.push([NAMES[e.kind], nodeCell(a), a.scope.account, nodeCell(b), b.scope.account, e.basis ?? e.derivation]);
  }
  crossRows.sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  push('cross', 'Connectivity', 'Connectivity that crosses a subscription boundary', 'Links between network resources in different subscriptions, as configured. A link whose other end is in a subscription outside this inventory is shown on the network or resource that names it, marked "not in inventory".', [
    { caption: 'Cross-subscription links', head: ['Kind', 'From', 'Subscription', 'To', 'Subscription', 'Basis'], rows: crossRows },
  ]);

  return {
    note: 'Everything on this page is read from configuration. A configured route, rule, peering or connection does not prove that traffic can flow or that access is effective: effective routes, effective security rules, firewall policy rules and the state of the far side are not read, and nothing was tested.',
    hubs, sections, networks, subnets,
    counts: { networks: vnets.length, hubs: hubs.length, privateEndpoints: endpoints.length, securityGroups: all(T.nsg).length, routeTables: all(T.routeTable).length, hybrid: all(T.connection).length + all(T.vpnSite).length, cross: crossRows.length },
  };
}
