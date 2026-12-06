// Azure relationship mappings (src/providers/azure/relations.mjs) and the class every
// link carries (basis, confidence). Every name, ID and address here is invented.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGraph, LINK_BASES, LINK_CONFIDENCES, linkBasis } from '../src/graph/graph.mjs';
import { normalizeAzureInventory, RELATIONSHIP_TEXT, REFERENCE_RULES } from '../src/providers/azure/normalize.mjs';
import { RELATION_RULES, CONFIG_RELATIONS, HOST_SOURCES, EXTRA_RELATIONSHIP_TEXT, hostOf, relationshipKindsFor } from '../src/providers/azure/relations.mjs';
import { describeAzureType } from '../src/providers/azure/types.mjs';
import { keyFacts, SECRET_MARK } from '../src/report/facts.mjs';
import { detailsPage } from '../src/report/details-page.mjs';
import { explorerPage } from '../src/render/explorer-page.mjs';
import { buildTables } from '../src/export/tables.mjs';
import { runtimeDependencies, runtimeHtml, RUNTIME_NOTE } from '../src/report/runtime-table.mjs';
import { auditReport } from '../src/report/pages.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUB = '33333333-3333-3333-3333-333333333333';
const RG = 'rg-rel';
const P = `/subscriptions/${SUB}/resourceGroups/${RG}/providers`;
const ref = (id) => ({ id });

/** A record from "Namespace/type/name[/childType/childName...]". */
function rec(path, extra = {}) {
  const seg = path.split('/');
  const type = [seg[0], ...seg.slice(1).filter((_, i) => i % 2 === 0)].join('/').toLowerCase();
  return { id: `${P}/${path}`, name: seg[seg.length - 1], type, location: 'westeurope', resourceGroup: RG, subscriptionId: SUB, properties: {}, ...extra };
}
const build = (resources, extra = {}) => {
  const text = JSON.stringify({ format: 'spartanatlas.azure-inventory/v1', provider: 'azure', source: 'fixture', resources, ...extra }, null, 2);
  const graph = normalizeAzureInventory(text, { sourcePath: 'fixture.json' });
  const byName = (name) => graph.nodes.find((n) => n.name === name);
  const edge = (from, kind, to) => graph.edges.find((e) => e.kind === kind && e.from === byName(from)?.id && e.to === byName(to)?.id);
  return { text, inventory: JSON.parse(text), graph, byName, edge, kinds: (kind) => graph.edges.filter((e) => e.kind === kind) };
};
const idOf = (path) => `${P}/${path}`;

// ---------------------------------------------------------------- the rule table itself

test('every relationship rule names its documentation, and every kind has plain wording', () => {
  for (const r of RELATION_RULES) {
    assert.match(r.docs, /^https:\/\/learn\.microsoft\.com\/en-us\/(azure\/templates|rest\/api)\//, `${r.type} ${r.path.join('.')}`);
    assert.ok(RELATIONSHIP_TEXT[r.kind], `kind ${r.kind} has wording`);
    assert.equal(r.type, r.type.toLowerCase());
  }
  for (const r of CONFIG_RELATIONS) {
    assert.match(r.docs, /^https:\/\/learn\.microsoft\.com\/en-us\//, r.id);
    assert.ok(RELATIONSHIP_TEXT[r.kind], `kind ${r.kind} has wording`);
    assert.ok(['configuration-derived', 'inferred'].includes(r.basis), r.id);
    assert.ok(LINK_CONFIDENCES.includes(r.confidence), r.id);
    assert.ok(r.field && r.match, `${r.id} says what it reads and what it matches on`);
  }
  for (const h of HOST_SOURCES) assert.match(h.docs, /^https:\/\/learn\.microsoft\.com\/en-us\//, h.type);
  assert.equal(new Set(CONFIG_RELATIONS.map((r) => r.id)).size, CONFIG_RELATIONS.length);
  for (const kind of Object.keys(EXTRA_RELATIONSHIP_TEXT)) assert.ok(RELATIONSHIP_TEXT[kind]);
  // The first rule set is untouched by the second: no rule is stated twice.
  const key = (r) => `${r.type}|${r.path.join('.')}`;
  const first = new Set(REFERENCE_RULES.map(key));
  for (const r of RELATION_RULES) assert.ok(!first.has(key(r)), `${key(r)} is in both rule sets`);
  assert.deepEqual(relationshipKindsFor('microsoft.web/sites', REFERENCE_RULES), ['app-service-plan', 'environment', 'identity', 'key-vault', 'storage', 'subnet']);
});

/** A record of the rule's type with the rule's field holding `value`. */
function recordFor(rule, value, type = rule.type) {
  const parts = type.split('/');
  const path = [parts[0], ...parts.slice(1).flatMap((t, i) => [t, i === parts.length - 2 ? 'source' : `parent${i}`])].join('/');
  const record = rec(path);
  let cur = record;
  rule.path.forEach((token, i) => {
    const lastToken = i === rule.path.length - 1;
    if (token === '*') { cur.push(lastToken ? value : (rule.path[i + 1] === '*' ? [] : {})); cur = cur[0]; return; }
    cur[token] = lastToken ? value : (rule.path[i + 1] === '*' ? [] : (cur[token] ?? {}));
    cur = cur[token];
  });
  return record;
}

test('each explicit rule makes a link of its kind, in its direction, with the field as evidence', () => {
  for (const rule of RELATION_RULES) {
    const label = `${rule.type} ${rule.path.join('.')}`;
    const type = rule.type === '*' ? 'microsoft.madeup/widgets' : rule.type;
    // What the field holds, and the record the link should reach.
    let target = rec('Microsoft.MadeUp/targets/target');
    let value = target.id;
    if (rule.member) { target = rec('Microsoft.Network/networkInterfaces/nic-target'); value = `${target.id}/ipConfigurations/ipconfig1`; }
    else if (rule.toParent) value = `${target.id}/children/child`;
    else if (rule.nearest) value = `${target.id}/queues/q1`;
    const source = recordFor(rule, value, type);
    const { graph, byName } = build([source, target]);
    assert.deepEqual(validateGraph(graph), [], label);
    const a = byName('source'); const b = byName(target.name);
    const [from, to] = rule.reverse ? [b, a] : [a, b];
    const edge = graph.edges.find((e) => e.kind === rule.kind && e.from === from.id && e.to === to.id);
    assert.ok(edge, `${label}: a ${rule.kind} link ${rule.reverse ? 'from the target' : 'to the target'}`);
    assert.equal(edge.derivation, 'reference', label);
    assert.equal(edge.basis, 'explicit', label);
    assert.equal(edge.confidence, 'high', label);
    assert.equal(edge.evidence[0].value, value, `${label}: the evidence carries the field's value`);
    assert.ok(edge.evidence[0].field.replace(/\[\d+\]/g, '').endsWith(String(rule.path.filter((t) => t !== '*').pop())), `${label}: the evidence names the field (${edge.evidence[0].field})`);
    assert.ok(edge.evidence[0].line > 0, label);

    // The same field naming a resource that was not read: the link is kept and marked unresolved.
    if (!rule.nearest) {
      const alone = build([source]);
      const kept = alone.graph.edges.find((e) => e.kind === rule.kind);
      assert.ok(kept, `${label}: kept when the target is not in the inventory`);
      assert.equal(kept.basis, 'unresolved', label);
      assert.equal(kept.confidence, 'medium', label);
      assert.equal(alone.graph.nodes.find((n) => n.id === (rule.reverse ? kept.from : kept.to)).status, 'unresolved', label);
    }
  }
});

test('a field that holds a word, a subscription or a resource group makes no link', () => {
  const site = rec('Microsoft.Web/sites/app-a', { properties: { keyVaultReferenceIdentity: 'SystemAssigned' } });
  const alert = rec('Microsoft.Insights/activityLogAlerts/alert-a', { properties: { scopes: [`/subscriptions/${SUB}`, `/subscriptions/${SUB}/resourceGroups/${RG}`] } });
  const topic = rec('Microsoft.EventGrid/systemTopics/topic-a', { properties: { source: `/subscriptions/${SUB}` } });
  const { graph } = build([site, alert, topic]);
  assert.deepEqual(graph.edges.filter((e) => ['identity', 'alert-scope', 'event-source'].includes(e.kind)), []);
  assert.equal(graph.nodes.filter((n) => n.status === 'unresolved').length, 0);
});

// ---------------------------------------------------------------- configuration-derived links

const storage = (name) => rec(`Microsoft.Storage/storageAccounts/${name}`, { properties: { primaryEndpoints: { blob: `https://${name}.blob.core.windows.net/`, dfs: `https://${name}.dfs.core.windows.net/` } } });
const vault = (name) => rec(`Microsoft.KeyVault/vaults/${name}`, { properties: { vaultUri: `https://${name}.vault.azure.net/` } });
const webApp = (name, properties = {}) => rec(`Microsoft.Web/sites/${name}`, { properties: { defaultHostName: `${name}.azurewebsites.net`, hostNames: [`${name}.azurewebsites.net`], ...properties } });
const registry = (name) => rec(`Microsoft.ContainerRegistry/registries/${name}`, { properties: { loginServer: `${name}.azurecr.io` } });
const workspace = (name, customerId) => rec(`Microsoft.OperationalInsights/workspaces/${name}`, { properties: { customerId } });
const nic = (name, ip) => rec(`Microsoft.Network/networkInterfaces/${name}`, { properties: { ipConfigurations: [{ name: 'ipconfig1', properties: { privateIPAddress: ip } }] } });
const vnet = rec('Microsoft.Network/virtualNetworks/vnet-a', { properties: { subnets: ['public', 'private'].map((n) => ({ id: idOf(`Microsoft.Network/virtualNetworks/vnet-a/subnets/${n}`), name: n, properties: {} })) } });
const WS = '44444444-0000-0000-0000-000000000009';
const OBJECT = 'aaaaaaaa-2222-0000-0000-000000000001';

/** For every CONFIG_RELATIONS id: resources that make the link, the link, and resources that must not. */
const CASES = {
  'appgw-backend-host': {
    yes: [rec('Microsoft.Network/applicationGateways/agw', { properties: { backendAddressPools: [{ name: 'p', properties: { backendAddresses: [{ fqdn: 'app-a.azurewebsites.net' }] } }] } }), webApp('app-a')],
    link: ['agw', 'backend', 'app-a'],
    no: [rec('Microsoft.Network/applicationGateways/agw', { properties: { backendAddressPools: [{ name: 'p', properties: { backendAddresses: [{ fqdn: 'app-b.azurewebsites.net' }] } }] } }), webApp('app-a')],
  },
  'frontdoor-backend-host': {
    yes: [rec('Microsoft.Network/frontDoors/fd', { properties: { backendPools: [{ name: 'p', properties: { backends: [{ address: 'app-a.azurewebsites.net' }] } }] } }), webApp('app-a')],
    link: ['fd', 'backend', 'app-a'],
    // Two apps answer to the same custom host name: no link.
    no: [rec('Microsoft.Network/frontDoors/fd', { properties: { backendPools: [{ name: 'p', properties: { backends: [{ address: 'www.example.invalid' }] } }] } }), webApp('app-a', { hostNames: ['www.example.invalid'] }), webApp('app-b', { hostNames: ['www.example.invalid'] })],
  },
  'afd-origin-host': {
    yes: [rec('Microsoft.Cdn/profiles/afd/originGroups/og/origins/o1', { properties: { hostName: 'sta.blob.core.windows.net' } }), storage('sta')],
    link: ['o1', 'backend', 'sta'],
    no: [rec('Microsoft.Cdn/profiles/afd/originGroups/og/origins/o1', { properties: { hostName: 'elsewhere.example.invalid' } }), storage('sta')],
  },
  'traffic-manager-target': {
    yes: [rec('Microsoft.Network/trafficManagerProfiles/tm', { properties: { endpoints: [{ name: 'e', properties: { target: 'app-a.azurewebsites.net' } }] } }), webApp('app-a')],
    link: ['tm', 'backend', 'app-a'],
    no: [rec('Microsoft.Network/trafficManagerProfiles/tm', { properties: { endpoints: [{ name: 'e', properties: { target: 'status.example.invalid' } }] } }), webApp('app-a')],
  },
  'vm-boot-diagnostics': {
    yes: [rec('Microsoft.Compute/virtualMachines/vm', { properties: { diagnosticsProfile: { bootDiagnostics: { storageUri: 'https://sta.blob.core.windows.net/' } } } }), storage('sta')],
    link: ['vm', 'storage', 'sta'],
    // The host belongs to something that is not a storage account.
    no: [rec('Microsoft.Compute/virtualMachines/vm', { properties: { diagnosticsProfile: { bootDiagnostics: { storageUri: 'https://app-a.azurewebsites.net/' } } } }), webApp('app-a')],
  },
  'storage-cmk-vault': {
    yes: [rec('Microsoft.Storage/storageAccounts/sta', { properties: { encryption: { keyvaultproperties: { keyvaulturi: 'https://kv-a.vault.azure.net' } } } }), vault('kv-a')],
    link: ['sta', 'key-vault', 'kv-a'],
    no: [rec('Microsoft.Storage/storageAccounts/sta', { properties: { encryption: { keyvaultproperties: { keyvaulturi: 'https://kv-other.vault.azure.net' } } } }), vault('kv-a')],
  },
  'cognitive-cmk-vault': {
    yes: [rec('Microsoft.CognitiveServices/accounts/cog', { properties: { encryption: { keyVaultProperties: { keyVaultUri: 'https://kv-a.vault.azure.net/' } } } }), vault('kv-a')],
    link: ['cog', 'key-vault', 'kv-a'],
    no: [rec('Microsoft.CognitiveServices/accounts/cog', { properties: { encryption: { keySource: 'Microsoft.CognitiveServices' } } }), vault('kv-a')],
  },
  'synapse-data-lake': {
    yes: [rec('Microsoft.Synapse/workspaces/syn', { properties: { defaultDataLakeStorage: { accountUrl: 'https://sta.dfs.core.windows.net' } } }), storage('sta')],
    link: ['syn', 'storage', 'sta'],
    no: [rec('Microsoft.Synapse/workspaces/syn', { properties: { defaultDataLakeStorage: { accountUrl: 'https://stb.dfs.core.windows.net' } } }), storage('sta')],
  },
  'container-app-registry': {
    yes: [rec('Microsoft.App/containerApps/ca', { properties: { configuration: { registries: [{ server: 'cra.azurecr.io' }] } } }), registry('cra')],
    link: ['ca', 'registry', 'cra'],
    no: [rec('Microsoft.App/containerApps/ca', { properties: { configuration: { registries: [{ server: 'registry.example.invalid' }] } } }), registry('cra')],
  },
  'container-group-registry': {
    yes: [rec('Microsoft.ContainerInstance/containerGroups/ci', { properties: { containers: [{ name: 'c', properties: { image: 'cra.azurecr.io/job:1' } }] } }), registry('cra')],
    link: ['ci', 'registry', 'cra'],
    // An image with no registry host ("nginx:latest") names nothing.
    no: [rec('Microsoft.ContainerInstance/containerGroups/ci', { properties: { containers: [{ name: 'c', properties: { image: 'cra:latest' } }] } }), registry('cra')],
  },
  'container-env-workspace': {
    yes: [rec('Microsoft.App/managedEnvironments/cae', { properties: { appLogsConfiguration: { logAnalyticsConfiguration: { customerId: WS } } } }), workspace('log-a', WS)],
    link: ['cae', 'workspace', 'log-a'],
    no: [rec('Microsoft.App/managedEnvironments/cae', { properties: { appLogsConfiguration: { logAnalyticsConfiguration: { customerId: WS } } } }), workspace('log-a', WS), workspace('log-b', WS)],
  },
  'container-group-workspace': {
    yes: [rec('Microsoft.ContainerInstance/containerGroups/ci', { properties: { diagnostics: { logAnalytics: { workspaceId: WS } } } }), workspace('log-a', WS)],
    link: ['ci', 'workspace', 'log-a'],
    no: [rec('Microsoft.ContainerInstance/containerGroups/ci', { properties: { diagnostics: { logAnalytics: { workspaceId: '44444444-0000-0000-0000-00000000000f' } } } }), workspace('log-a', WS)],
  },
  'key-vault-access-policy': {
    yes: [rec('Microsoft.KeyVault/vaults/kv-a', { properties: { vaultUri: 'https://kv-a.vault.azure.net/', accessPolicies: [{ objectId: OBJECT, permissions: { secrets: ['get'] } }] } }), webApp('app-a', {}), rec('Microsoft.ManagedIdentity/userAssignedIdentities/id-a', { properties: { principalId: OBJECT } })],
    link: ['id-a', 'access-policy', 'kv-a'],
    // The object ID is a user or group: nothing in the inventory has it.
    no: [rec('Microsoft.KeyVault/vaults/kv-a', { properties: { accessPolicies: [{ objectId: OBJECT }] } }), rec('Microsoft.ManagedIdentity/userAssignedIdentities/id-a', { properties: { principalId: 'aaaaaaaa-2222-0000-0000-00000000000f' } })],
  },
  'app-setting-key-vault': {
    yes: [webApp('app-a', { siteConfig: { appSettings: [{ name: 'DB_PASSWORD', value: '@Microsoft.KeyVault(SecretUri=https://kv-a.vault.azure.net/secrets/db/0123456789abcdef0123456789abcdef)' }] } }), vault('kv-a')],
    link: ['app-a', 'key-vault', 'kv-a'],
    no: [webApp('app-a', { siteConfig: { appSettings: [{ name: 'DB_PASSWORD', value: '@Microsoft.KeyVault(VaultName=kv-other;SecretName=db)' }] } }), vault('kv-a')],
  },
  'function-host-storage': {
    yes: [webApp('func-a', { siteConfig: { appSettings: [{ name: 'AzureWebJobsStorage__accountName', value: 'sta' }] } }), storage('sta')],
    link: ['func-a', 'storage', 'sta'],
    // Any other setting that happens to hold a storage account's name makes no link.
    no: [webApp('func-a', { siteConfig: { appSettings: [{ name: 'EXPORT_TARGET', value: 'sta' }] } }), storage('sta')],
  },
  'databricks-subnets': {
    yes: [rec('Microsoft.Databricks/workspaces/dbw', { properties: { parameters: { customVirtualNetworkId: { value: vnet.id }, customPublicSubnetName: { value: 'public' }, customPrivateSubnetName: { value: 'private' } } } }), vnet],
    link: ['dbw', 'subnet', 'public'],
    // No virtual network is named, so a subnet name alone links nothing.
    no: [rec('Microsoft.Databricks/workspaces/dbw', { properties: { parameters: { customPublicSubnetName: { value: 'public' } } } }), vnet],
  },
  'aks-node-resource-group': {
    yes: [rec('Microsoft.ContainerService/managedClusters/aks', { properties: { nodeResourceGroup: 'MC_nodes' } }), { ...rec('Microsoft.Compute/virtualMachineScaleSets/aks-pool-vmss'), id: `/subscriptions/${SUB}/resourceGroups/MC_nodes/providers/Microsoft.Compute/virtualMachineScaleSets/aks-pool-vmss`, resourceGroup: 'MC_nodes' }],
    link: ['aks', 'node-pool', 'aks-pool-vmss'],
    no: [rec('Microsoft.ContainerService/managedClusters/aks', { properties: { nodeResourceGroup: 'MC_nodes' } }), rec('Microsoft.Compute/virtualMachineScaleSets/other-vmss')],
  },
  'aks-acr-role': {
    yes: [rec('Microsoft.ContainerService/managedClusters/aks', { properties: { identityProfile: { kubeletidentity: { objectId: OBJECT } } } }), registry('cra')],
    extra: { governance: { roleAssignments: [{ id: 'ra1', scope: idOf('Microsoft.ContainerRegistry/registries/cra'), principalId: OBJECT, principalType: 'ServicePrincipal', roleName: 'AcrPull' }] } },
    link: ['aks', 'registry', 'cra'],
    no: [rec('Microsoft.ContainerService/managedClusters/aks', { properties: { identityProfile: { kubeletidentity: { objectId: OBJECT } } } }), registry('cra')],
    noExtra: { governance: { roleAssignments: [{ id: 'ra1', scope: idOf('Microsoft.ContainerRegistry/registries/cra'), principalId: OBJECT, principalType: 'ServicePrincipal', roleName: 'Reader' }] } },
  },
  'dns-a-record': {
    yes: [rec('Microsoft.Network/privateDnsZones/privatelink.example/A/db', { properties: { aRecords: [{ ipv4Address: '10.9.0.4' }] } }), nic('nic-a', '10.9.0.4')],
    link: ['db', 'resolves-to', 'nic-a'],
    // Two interfaces in different networks have the address: no link.
    no: [rec('Microsoft.Network/privateDnsZones/privatelink.example/A/db', { properties: { aRecords: [{ ipv4Address: '10.9.0.4' }] } }), nic('nic-a', '10.9.0.4'), nic('nic-b', '10.9.0.4')],
  },
  'dns-public-a-record': {
    yes: [rec('Microsoft.Network/dnsZones/example.invalid/A/www', { properties: { ARecords: [{ ipv4Address: '198.51.100.7' }] } }), rec('Microsoft.Network/publicIPAddresses/pip-a', { properties: { ipAddress: '198.51.100.7' } })],
    link: ['www', 'resolves-to', 'pip-a'],
    no: [rec('Microsoft.Network/dnsZones/example.invalid/A/www', { properties: { ARecords: [{ ipv4Address: '198.51.100.8' }] } }), rec('Microsoft.Network/publicIPAddresses/pip-a', { properties: { ipAddress: '198.51.100.7' } })],
  },
  'dns-cname-record': {
    yes: [rec('Microsoft.Network/dnsZones/example.invalid/CNAME/shop', { properties: { CNAMERecord: { cname: 'app-a.azurewebsites.net.' } } }), webApp('app-a')],
    link: ['shop', 'resolves-to', 'app-a'],
    // A name that only starts like the app's host name is not a match.
    no: [rec('Microsoft.Network/dnsZones/example.invalid/CNAME/shop', { properties: { CNAMERecord: { cname: 'app-a.azurewebsites.net.evil.example' } } }), webApp('app-a')],
  },
  'dns-private-cname-record': {
    yes: [rec('Microsoft.Network/privateDnsZones/corp.example/CNAME/files', { properties: { cnameRecord: { cname: 'sta.blob.core.windows.net' } } }), storage('sta')],
    link: ['files', 'resolves-to', 'sta'],
    no: [rec('Microsoft.Network/privateDnsZones/corp.example/CNAME/files', { properties: { cnameRecord: { cname: 'sta' } } }), storage('sta')],
  },
  'route-next-hop': {
    yes: [rec('Microsoft.Network/routeTables/rt', { properties: { routes: [{ name: 'default', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.9.0.4' } }] } }), nic('nic-nva', '10.9.0.4')],
    link: ['rt', 'next-hop', 'nic-nva'],
    no: [rec('Microsoft.Network/routeTables/rt', { properties: { routes: [{ name: 'default', properties: { addressPrefix: '0.0.0.0/0', nextHopType: 'VirtualAppliance', nextHopIpAddress: '10.9.0.4' } }] } }), nic('nic-a', '10.9.0.4'), nic('nic-b', '10.9.0.4')],
  },
};

test('every configuration-derived mapping has a case that links and a case that must not', () => {
  assert.deepEqual(Object.keys(CASES).sort(), CONFIG_RELATIONS.map((r) => r.id).sort());
  for (const rule of CONFIG_RELATIONS) {
    const c = CASES[rule.id];
    const made = build(c.yes, c.extra);
    assert.deepEqual(validateGraph(made.graph), [], rule.id);
    const edge = made.edge(...c.link);
    assert.ok(edge, `${rule.id}: ${c.link.join(' ')}`);
    assert.equal(edge.kind, rule.kind, rule.id);
    assert.equal(edge.derivation, 'inferred', `${rule.id}: never presented as a stated reference`);
    assert.equal(edge.basis, rule.basis, rule.id);
    assert.equal(edge.confidence, rule.confidence, rule.id);
    assert.ok(edge.reason && edge.reason.length > 20, `${rule.id}: says why`);
    assert.ok(edge.evidence.length >= 1 && edge.evidence.every((ev) => ev.field && ev.line > 0), `${rule.id}: evidence names a field and a line`);
    const not = build(c.no, c.noExtra ?? {});
    assert.deepEqual(not.kinds(rule.kind).filter((e) => e.derivation === 'inferred'), [], `${rule.id}: no link in the negative case`);
  }
});

test('a private IP match is inferred at medium confidence; a host name match is configuration-derived', () => {
  const gateway = rec('Microsoft.Network/applicationGateways/agw', { properties: { backendAddressPools: [{ name: 'p', properties: { backendAddresses: [{ ipAddress: '10.9.0.4' }, { fqdn: 'app-a.azurewebsites.net' }] } }] } });
  const { edge } = build([gateway, nic('nic-a', '10.9.0.4'), webApp('app-a')]);
  assert.deepEqual([edge('agw', 'backend', 'nic-a').basis, edge('agw', 'backend', 'nic-a').confidence], ['inferred', 'medium']);
  assert.deepEqual([edge('agw', 'backend', 'app-a').basis, edge('agw', 'backend', 'app-a').confidence], ['configuration-derived', 'high']);
  assert.match(edge('agw', 'backend', 'nic-a').reason, /private IP address 10\.9\.0\.4/);
});

// ---------------------------------------------------------------- no link from a secret or a look-alike name

test('hostOf reads a host and refuses text that carries sign-in details', () => {
  assert.equal(hostOf('https://STA.blob.core.windows.net/container?x=1'), 'sta.blob.core.windows.net');
  assert.equal(hostOf('cra.azurecr.io:443/image'), 'cra.azurecr.io');
  assert.equal(hostOf('10.0.0.4'), '10.0.0.4');
  assert.equal(hostOf('https://user:fictional@sta.blob.core.windows.net/'), null);
  assert.equal(hostOf('Server=tcp:sql.example.invalid;Password=fictional'), null);
  assert.equal(hostOf(''), null);
  assert.equal(hostOf(42), null);
});

test('no link is made from a secret, and a Key Vault reference never copies its value', () => {
  const FAKE = 'AccountName=sta;AccountKey=ZmljdGlvbmFsLXNhbXBsZS1rZXktbm90LXJlYWwtMDEyMzQ1Njc4OWFiY2RlZg==;EndpointSuffix=core.windows.net';
  const SECRET_URI = 'https://kv-a.vault.azure.net/secrets/db-password/0123456789abcdef0123456789abcdef';
  const app = webApp('app-a', { siteConfig: { appSettings: [
    { name: 'AzureWebJobsStorage', value: `DefaultEndpointsProtocol=https;${FAKE}` },
    { name: 'STORAGE_CONNECTION_STRING', value: FAKE },
    { name: 'DB_PASSWORD', value: `@Microsoft.KeyVault(SecretUri=${SECRET_URI})` },
  ] } });
  const vm = rec('Microsoft.Compute/virtualMachines/vm', { properties: { diagnosticsProfile: { bootDiagnostics: { storageUri: 'https://sta.blob.core.windows.net/?sv=2024&sig=ZmljdGlvbmFsLXNpZ25hdHVyZS1ub3QtcmVhbA%3D%3D' } } } });
  const { graph, edge, inventory } = build([app, vm, storage('sta'), vault('kv-a')]);
  assert.equal(edge('app-a', 'storage', 'sta'), undefined, 'a connection string names no link');
  assert.equal(edge('vm', 'storage', 'sta'), undefined, 'a URL with a signature names no link');
  const kv = edge('app-a', 'key-vault', 'kv-a');
  assert.ok(kv, 'the Key Vault reference links the app to the vault');
  assert.equal(kv.evidence[0].value, vault('kv-a').id, 'the evidence is the vault, not the setting');
  assert.match(kv.reason, /App setting "DB_PASSWORD" is a Key Vault reference/);
  const whole = JSON.stringify(graph);
  for (const leak of ['AccountKey=', 'ZmljdGlvbmFs', 'db-password', SECRET_URI]) assert.ok(!whole.includes(leak), `the graph does not hold ${leak}`);
  // Key facts list setting names only.
  const facts = new Map(keyFacts(inventory.resources[0]));
  assert.match(facts.get('App settings (names)'), /AzureWebJobsStorage, STORAGE_CONNECTION_STRING, DB_PASSWORD/);
  assert.ok(![...facts.values()].some((v) => v.includes('AccountKey') || v.includes('db-password')));
  assert.ok(SECRET_MARK.length > 0);
});

test('names that merely look alike make no link', () => {
  const { graph } = build([storage('stportal'), webApp('stportal'), vault('stportal-kv'), registry('stportalcr'), rec('Microsoft.Sql/servers/stportal', { properties: {} })]);
  assert.deepEqual(graph.edges.filter((e) => e.kind !== 'parent' && e.kind !== 'contains'), []);
});

// ---------------------------------------------------------------- the class on every link

test('every link in every sample carries a class, a confidence and evidence, consistently', () => {
  const samples = readdirSync(join(ROOT, 'examples')).filter((d) => d.startsWith('azure-'));
  assert.ok(samples.includes('azure-landing-zone'));
  const seen = new Set();
  for (const name of samples) {
    const graph = normalizeAzureInventory(readFileSync(join(ROOT, 'examples', name, 'inventory.json'), 'utf8'), { sourcePath: 'inventory.json' });
    assert.deepEqual(validateGraph(graph), [], name);
    const status = new Map(graph.nodes.map((n) => [n.id, n.status]));
    for (const e of graph.edges) {
      assert.ok(LINK_BASES.includes(e.basis), `${name}: ${e.id}`);
      assert.ok(LINK_CONFIDENCES.includes(e.confidence), `${name}: ${e.id}`);
      assert.ok(e.evidence.length >= 1, `${name}: ${e.id} has evidence`);
      seen.add(e.basis);
      if (e.derivation === 'reference') {
        const unresolved = status.get(e.from) !== 'resolved' || status.get(e.to) !== 'resolved';
        assert.equal(e.basis, unresolved ? 'unresolved' : 'explicit', `${name}: ${e.id}`);
        assert.equal(e.confidence, unresolved ? 'medium' : 'high', `${name}: ${e.id}`);
      } else {
        assert.ok(['configuration-derived', 'inferred', 'runtime-observed'].includes(e.basis), `${name}: ${e.id}`);
        assert.equal(e.basis === 'runtime-observed', e.kind === 'calls', `${name}: ${e.id}: only recorded calls are runtime-observed`);
        if (name !== 'azure-landing-zone') assert.notEqual(e.basis, 'runtime-observed', `${name}: no runtime data, so no runtime link`);
        assert.ok(e.reason, `${name}: ${e.id} says why`);
      }
      assert.equal(linkBasis(e, (id) => status.get(id)), e.basis);
    }
  }
  assert.ok(['configuration-derived', 'explicit', 'inferred'].every((b) => seen.has(b)));
  assert.ok(seen.has('runtime-observed'), 'the landing-zone sample has recorded calls');
});

test('the graph format accepts the class fields, rejects a wrong one, and reads graphs written before them', () => {
  const { graph } = build([rec('Microsoft.Web/sites/app-a', { properties: { serverFarmId: idOf('Microsoft.Web/serverfarms/plan-a') } }), rec('Microsoft.Web/serverfarms/plan-a')]);
  const copy = () => JSON.parse(JSON.stringify(graph));
  const edgeOf = (g) => g.edges.find((e) => e.kind === 'app-service-plan');
  let g = copy(); edgeOf(g).basis = 'guessed';
  assert.ok(validateGraph(g).length > 0, 'an unknown class is rejected');
  g = copy(); edgeOf(g).basis = 'inferred';
  assert.ok(validateGraph(g).length > 0, 'a class that contradicts the derivation is rejected');
  g = copy(); edgeOf(g).confidence = 'certain';
  assert.ok(validateGraph(g).length > 0, 'an unknown confidence is rejected');
  g = copy(); for (const e of g.edges) { delete e.basis; delete e.confidence; }
  assert.deepEqual(validateGraph(g), [], 'both fields are optional');
  assert.equal(linkBasis(edgeOf(g)), 'explicit');
  assert.equal(linkBasis({ derivation: 'inferred' }), 'inferred');
  assert.equal(linkBasis({ derivation: 'reference', from: 'a', to: 'b' }, (id) => (id === 'b' ? 'unresolved' : 'resolved')), 'unresolved');
  assert.deepEqual(LINK_BASES, ['explicit', 'configuration-derived', 'runtime-observed', 'inferred', 'unresolved']);
});

// ---------------------------------------------------------------- a type nobody has heard of

test('an unknown type is read, linked, given generic handling and shown in reports, the explorer and exports', () => {
  const widget = rec('Microsoft.MadeUp/widgets/widget-one', { sku: { name: 'Basic' }, tags: { owner: 'nobody' }, properties: { colour: 'teal', apiKey: 'fictional-sample-value', privateEndpointConnections: [{ properties: { privateEndpoint: ref(idOf('Microsoft.Network/privateEndpoints/pe-widget')) } }] } });
  const child = rec('Microsoft.MadeUp/widgets/widget-one/gears/gear-a');
  const pe = rec('Microsoft.Network/privateEndpoints/pe-widget', { properties: { privateLinkServiceConnections: [{ properties: { privateLinkServiceId: widget.id, groupIds: ['widget'] } }] } });
  const { graph, inventory, byName, edge } = build([widget, child, pe]);
  assert.deepEqual(validateGraph(graph), []);
  assert.deepEqual(describeAzureType('microsoft.madeup/widgets'), { label: 'Azure madeup widgets', category: 'other', type: 'microsoft.madeup/widgets', mapped: false });
  const node = byName('widget-one');
  assert.deepEqual([node.status, node.category, node.typeLabel, node.scope.group], ['resolved', 'other', 'Azure madeup widgets', RG]);
  assert.ok(edge('gear-a', 'parent', 'widget-one'), 'a child of an unknown type is linked to its parent');
  assert.ok(edge('pe-widget', 'private-link', 'widget-one'), 'links that any type can have still apply');
  const facts = new Map(keyFacts(inventory.resources[0]));
  assert.equal(facts.get('SKU'), 'Basic');
  assert.match(facts.get('Tags'), /owner=nobody/);

  const details = detailsPage({ graph, inventory, title: 'T' });
  assert.match(details, /widget-one/);
  assert.match(details, /Azure madeup widgets/);
  assert.match(details, /colour/);
  assert.ok(!details.includes('fictional-sample-value'), 'an unknown type is redacted like any other');
  const explorer = explorerPage({ graph, inventory, title: 'T' });
  assert.match(explorer, /widget-one/);
  assert.match(explorer, /Azure madeup widgets/);
  const resources = buildTables(graph, inventory).find((t) => t.name === 'Resources');
  assert.ok(resources.rows.some((r) => { const row = JSON.stringify(r); return row.includes('widget-one') && row.includes('Azure madeup widgets'); }));
});

// ---------------------------------------------------------------- calls recorded in telemetry

const APPI = idOf('Microsoft.Insights/components/appi-a');
const PERIOD = { from: '2026-12-04T00:00:00Z', to: '2026-12-05T00:00:00Z' };
const dep = (target, type, calls, source = APPI) => ({ source, target, type, calls, ...PERIOD });
const runtimeOf = (dependencies, status = { status: 'ok', count: dependencies.length }) => ({ runtime: { period: PERIOD, dependencies }, sections: { resources: { status: 'ok' }, runtime: status } });
const sqlServer = rec('Microsoft.Sql/servers/sql-a', { properties: { fullyQualifiedDomainName: 'sql-a.database.windows.net' } });
const sqlDb = rec('Microsoft.Sql/servers/sql-a/databases/db-a');
const appi = rec('Microsoft.Insights/components/appi-a');

test('runtime: a recorded call is tied to a resource by an exact documented host name, with the count and the period as evidence', () => {
  const { graph, edge, inventory } = build([appi, sqlServer, sqlDb, storage('sta'), vault('kv-a'), webApp('app-a')], runtimeOf([
    dep('sql-a.database.windows.net | db-a', 'SQL', 1840),
    dep('sql-a.database.windows.net | db-missing', 'SQL', 12),
    dep('sta.blob.core.windows.net', 'Azure blob', 300),
    dep('sta.blob.core.windows.net:443', 'HTTP', 20),
    dep('KV-A.vault.azure.net', 'HTTP', null),
  ]));
  assert.deepEqual(validateGraph(graph), []);
  const toDb = edge('appi-a', 'calls', 'db-a');
  assert.deepEqual([toDb.derivation, toDb.basis, toDb.confidence], ['inferred', 'runtime-observed', 'high']);
  assert.deepEqual(toDb.observed, { calls: 1840, types: ['SQL'], ...PERIOD, target: 'sql-a.database.windows.net | db-a' });
  assert.match(toDb.reason, /^Calls recorded in telemetry: 1840 between 2026-12-04T00:00:00Z and 2026-12-05T00:00:00Z \(SQL\)\. The name "sql-a\.database\.windows\.net" is the properties\.fullyQualifiedDomainName of Azure SQL logical server sql-a\. "db-a" is a database of that server\./);
  assert.match(toDb.reason, /they do not show every dependency/);
  assert.equal(toDb.evidence[0].field, 'target');
  assert.equal(toDb.evidence[0].pointer, '/runtime/dependencies/0/target');
  assert.equal(toDb.evidence[0].value, 'sql-a.database.windows.net | db-a');
  assert.ok(toDb.evidence[0].line > 0);
  // A database the inventory does not have: the server, which the host name does identify.
  assert.equal(edge('appi-a', 'calls', 'sql-a').observed.calls, 12);
  // Two rows to one resource are one link: calls are summed and both kinds are kept.
  const toStorage = edge('appi-a', 'calls', 'sta');
  assert.deepEqual([toStorage.observed.calls, toStorage.observed.types, toStorage.evidence.length], [320, ['Azure blob', 'HTTP'], 2]);
  // No number returned: null, never zero.
  const toVault = edge('appi-a', 'calls', 'kv-a');
  assert.equal(toVault.observed.calls, null);
  assert.match(toVault.reason, /number not returned/);
  assert.equal(edge('appi-a', 'calls', 'app-a'), undefined, 'nothing was recorded to the app, so there is no link');
  assert.equal(graph.nodes.filter((n) => n.status === 'unresolved').length, 0);
  // The Links table names the class.
  const links = buildTables(graph, inventory).find((t) => t.name === 'Links');
  assert.ok(links.rows.some((r) => r.linkClass === 'runtime-observed' && r.confidence === 'high' && /^Inferred: Calls recorded in telemetry/.test(r.basis)));
});

test('runtime: a target nothing answers to is an external endpoint; an ambiguous or unusable one is never guessed', () => {
  const { graph, edge, byName } = build([appi, webApp('app-a', { hostNames: ['shared.example.invalid'] }), webApp('app-b', { hostNames: ['shared.example.invalid'] }), storage('partner')], runtimeOf([
    dep('api.partner.example', 'HTTP', 40),
    dep('shared.example.invalid', 'HTTP', 7),
    dep('partner', 'HTTP', 3), // a bare name that happens to be a storage account's name
    dep('https://user:fictional@sta.blob.core.windows.net/', 'HTTP', 1), // sign-in details: not used
    dep('', 'HTTP', 1),
    { source: 'not-a-resource-id', target: 'x.example', type: 'HTTP', calls: 1 },
  ]));
  assert.deepEqual(validateGraph(graph), []);
  const external = byName('api.partner.example');
  assert.deepEqual([external.status, external.type, external.typeLabel, external.nativeId, external.details.external], ['unresolved', 'spartanatlas/external-endpoint', 'External endpoint', 'external:api.partner.example', true]);
  assert.match(edge('appi-a', 'calls', 'api.partner.example').reason, /No resource in this inventory has the host name "api\.partner\.example", so the target is shown as an external endpoint/);
  assert.match(edge('appi-a', 'calls', 'shared.example.invalid').reason, /More than one resource in this inventory has the host name/);
  assert.equal(edge('appi-a', 'calls', 'app-a'), undefined);
  assert.equal(edge('appi-a', 'calls', 'app-b'), undefined);
  assert.equal(graph.edges.filter((e) => e.kind === 'calls' && e.to === graph.nodes.find((n) => n.name === 'partner' && n.status === 'resolved').id).length, 0, 'a look-alike name is not a match');
  assert.equal(graph.edges.filter((e) => e.kind === 'calls').length, 3);
  assert.ok(!JSON.stringify(graph).includes('user:fictional'));
});

test('runtime: a component that was not read is kept as unresolved; without runtime data there is no link and no table', () => {
  const made = build([sqlServer], runtimeOf([dep('sql-a.database.windows.net', 'SQL', 5)]));
  const e = made.graph.edges.find((x) => x.kind === 'calls');
  assert.equal(made.graph.nodes.find((n) => n.id === e.from).status, 'unresolved');
  assert.equal(e.basis, 'runtime-observed');
  const none = build([appi, sqlServer]);
  assert.deepEqual(none.graph.edges.filter((x) => x.kind === 'calls'), []);
  assert.equal(runtimeDependencies(none.graph).requested, false);
  assert.equal(runtimeHtml(none.graph, { esc: (x) => x }), '');
  assert.ok(!detailsPage({ graph: none.graph, inventory: none.inventory, title: 'T' }).includes('Runtime dependencies'));
  assert.equal(buildTables(none.graph, none.inventory).find((t) => t.name === 'Runtime dependencies'), undefined);
});

test('runtime: the table says what a recorded call shows and does not show, and states a partial, empty or unavailable read', () => {
  const full = build([appi, sqlServer], runtimeOf([dep('sql-a.database.windows.net', 'SQL', 5), dep('api.partner.example', 'HTTP', null), dep('<img src=x onerror=alert(1)>.example', 'HTTP', 9)]));
  const details = detailsPage({ graph: full.graph, inventory: full.inventory, title: 'T' });
  assert.match(details, /Runtime dependencies \(2\)/);
  assert.ok(details.includes(RUNTIME_NOTE.slice(0, 60)));
  assert.match(RUNTIME_NOTE, /A dependency that is not listed is not shown to be absent/);
  assert.match(details, /External endpoint: no resource in this inventory has that host name/);
  assert.match(details, /not returned/);
  assert.match(details, /Runtime-observed, high confidence/);
  assert.ok(!details.includes('<img src=x') && !details.includes('onerror'), 'a target that is not a host name is not used at all');
  const table = buildTables(full.graph, full.inventory).find((t) => t.name === 'Runtime dependencies');
  assert.deepEqual(table.rows.map((r) => [r.from, r.to, r.calls, r.linkClass]), [['appi-a', 'sql-a', 5, 'runtime-observed'], ['appi-a', '', 'not returned', 'runtime-observed']]);
  const audit = auditReport({ graph: full.graph, inventory: full.inventory, title: 'T', generator: 'test' });
  assert.match(audit, /<td>Recorded in telemetry<div class="muted small">Calls recorded in telemetry: 5 /);

  const partial = build([appi, sqlServer], runtimeOf([dep('sql-a.database.windows.net', 'SQL', 5)], { status: 'error', count: 1, message: 'One workspace could not be queried.' }));
  assert.match(runtimeDependencies(partial.graph).statusText, /^The runtime data is partial: reading stopped with "error" and the rows below are what was read until then\. One workspace could not be queried\.$/);
  const empty = build([appi], { sections: { resources: { status: 'ok' }, runtime: { status: 'empty', count: 0 } } });
  const emptyHtml = runtimeHtml(empty.graph, { esc: (x) => x });
  assert.match(emptyHtml, /no call was recorded in the period\. That does not show that there are no dependencies/);
  assert.match(emptyHtml, /Runtime dependencies \(0\)/);
  const unavailable = build([appi], { sections: { resources: { status: 'ok' }, runtime: { status: 'unavailable' } } });
  assert.match(runtimeHtml(unavailable.graph, { esc: (x) => x }), /were not available: nothing was asked, so nothing is known about calls/);
});

test('runtime: the landing-zone sample ties six recorded targets to resources and keeps one external', () => {
  const graph = normalizeAzureInventory(readFileSync(join(ROOT, 'examples/azure-landing-zone/inventory.json'), 'utf8'), { sourcePath: 'inventory.json' });
  const d = runtimeDependencies(graph);
  assert.equal(d.rows.length, 7);
  assert.deepEqual(d.rows.filter((r) => r.external).map((r) => r.to.name), ['api.pharmacy-partner.example']);
  assert.deepEqual(d.rows.map((r) => r.to.name).sort(), ['api.pharmacy-partner.example', 'cosmos-lk-portal', 'kv-lk-portal', 'sb-lk-portal', 'sqldb-lk-appointments', 'sqldb-lk-records', 'stlkportaldata']);
  assert.ok(d.rows.every((r) => r.from.name === 'appi-lk-portal' && r.confidence === 'high'));
  assert.equal(d.rows.find((r) => r.to.name === 'sqldb-lk-records').calls, null);
  assert.equal(d.statusText, null);
});
