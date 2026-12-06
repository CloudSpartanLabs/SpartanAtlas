// SpartanAtlas's own configuration checks for Azure inventories.
//
// Product rule: never overstate. Everything here is read from configuration alone,
// so every finding is certainty 'potential' and is worded that way ("may be
// reachable", "looks unattached"). Only Azure's own services (Advisor, Policy,
// Defender for Cloud) produce 'reported' findings, and those are built in normalize.mjs.
//
// Rules for a check:
//   * It reads named fields only. When a field is absent it does not guess, with one
//     documented exception (Key Vault purge protection, which Azure leaves off by default).
//   * Every finding carries evidence pointing at the exact inventory field. A finding
//     about an absence points at the record's `id`.
//   * Values copied into a finding pass through redact() first.
//   * Severity is the lowest that can be defended.

import { redact } from '../../report/facts.mjs';

const SOURCE = 'spartanatlas';
const lower = (v) => String(v ?? '').toLowerCase();
const get = (obj, path) => path.reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
const isOn = (v) => lower(v) === 'enabled';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nonEmpty = (v) => Array.isArray(v) && v.length > 0;

/** Roles that can change or grant access to everything under their scope (lower case). */
export const PRIVILEGED_ROLES = ['owner', 'contributor', 'user access administrator', 'role based access control administrator'];
/** Scope kinds that cover a whole subscription or more. */
export const BROAD_SCOPE_KINDS = ['root', 'management-group', 'account'];

// ---------------------------------------------------------------------------------
// Network security group rules
// ---------------------------------------------------------------------------------

const INTERNET_SOURCES = new Set(['*', 'internet', 'any', '0.0.0.0/0', '::/0', '0.0.0.0']);

export const MANAGEMENT_PORTS = { 22: 'SSH', 3389: 'Remote Desktop', 5985: 'WinRM', 5986: 'WinRM over HTTPS' };
export const DATABASE_PORTS = { 1433: 'SQL Server', 1521: 'Oracle', 3306: 'MySQL', 5432: 'PostgreSQL', 6379: 'Redis', 27017: 'MongoDB' };
const WEB_PORTS = new Set([80, 443]);

/** Parse NSG port text ("443", "3000-4000", "*") into [low, high] ranges. Unreadable text is dropped. */
export function parsePortRanges(values) {
  const out = [];
  for (const raw of values) {
    for (const part of String(raw ?? '').split(',')) {
      const text = part.trim();
      if (!text) continue;
      if (text === '*' || lower(text) === 'any') { out.push([0, 65535]); continue; }
      const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(text);
      if (!m) continue;
      const a = Number(m[1]);
      const b = m[2] === undefined ? a : Number(m[2]);
      if (a > 65535 || b > 65535) continue;
      out.push([Math.min(a, b), Math.max(a, b)]);
    }
  }
  return out;
}

const covers = (ranges, port) => ranges.some(([a, b]) => port >= a && port <= b);
const coversAll = (ranges) => ranges.some(([a, b]) => a <= 1 && b >= 65535);
const onlyWeb = (ranges) => ranges.every(([a, b]) => a === b && WEB_PORTS.has(a));

/** What an inbound rule open to the internet exposes, judged from its ports alone. */
export function classifyOpenPorts(ranges) {
  if (coversAll(ranges)) return { severity: 'high', what: 'All ports', group: 'all' };
  const named = (table) => Object.keys(table).map(Number).filter((p) => covers(ranges, p));
  const mgmt = named(MANAGEMENT_PORTS);
  if (mgmt.length) return { severity: 'high', what: mgmt.map((p) => `${MANAGEMENT_PORTS[p]} (${p})`).join(', '), group: 'management' };
  const db = named(DATABASE_PORTS);
  if (db.length) return { severity: 'high', what: db.map((p) => `${DATABASE_PORTS[p]} (${p})`).join(', '), group: 'database' };
  if (onlyWeb(ranges)) return { severity: 'info', what: `Web traffic (${ranges.map(([a]) => a).join(', ')})`, group: 'web' };
  return { severity: 'low', what: `Port ${ranges.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ')}`, group: 'other' };
}

// ---------------------------------------------------------------------------------
// Property checks: one small rule each. `test` returns null (nothing to say) or
// { severity, title, detail, fields: [path, ...] } where each path is relative to
// the record. A path that does not exist falls back to the record's id.
// ---------------------------------------------------------------------------------

const PUBLIC_CAVEAT = 'Firewall rules, private endpoints and sign-in requirements may still restrict who gets in; this check reads the setting only.';

/** Types where `publicNetworkAccess: Enabled` is worth a low-severity note. */
export const PUBLIC_NETWORK_ACCESS_TYPES = {
  'microsoft.documentdb/databaseaccounts': 'Azure Cosmos DB account',
  'microsoft.appconfiguration/configurationstores': 'App Configuration store',
  'microsoft.containerregistry/registries': 'Container registry',
  'microsoft.cognitiveservices/accounts': 'Azure AI services account',
  'microsoft.servicebus/namespaces': 'Service Bus namespace',
  'microsoft.eventhub/namespaces': 'Event Hubs namespace',
  'microsoft.cache/redis': 'Azure Cache for Redis',
  'microsoft.search/searchservices': 'Azure AI Search service',
  'microsoft.datafactory/factories': 'Data factory',
  'microsoft.synapse/workspaces': 'Synapse workspace',
  'microsoft.dbforpostgresql/flexibleservers': 'PostgreSQL flexible server',
  'microsoft.dbformysql/flexibleservers': 'MySQL flexible server',
  'microsoft.machinelearningservices/workspaces': 'Machine Learning workspace',
  'microsoft.eventgrid/topics': 'Event Grid topic',
  'microsoft.automation/automationaccounts': 'Automation account',
};
// PostgreSQL and MySQL flexible servers keep the setting under properties.network.
const PUBLIC_ACCESS_PATHS = [['properties', 'publicNetworkAccess'], ['properties', 'network', 'publicNetworkAccess']];

const OLD_TLS = new Set(['tls1_0', 'tls1_1', '1.0', '1.1', 'tls1.0', 'tls1.1']);

const FIREWALL_RULE_TYPES = [
  'microsoft.sql/servers/firewallrules',
  'microsoft.dbforpostgresql/flexibleservers/firewallrules', 'microsoft.dbformysql/flexibleservers/firewallrules',
  'microsoft.dbforpostgresql/servers/firewallrules', 'microsoft.dbformysql/servers/firewallrules',
];

export const PROPERTY_CHECKS = [
  {
    check: 'storage-anonymous-blob-access', types: ['microsoft.storage/storageaccounts'], category: 'Anonymous access', severity: 'medium',
    test: (r) => (get(r, ['properties', 'allowBlobPublicAccess']) === true ? {
      title: 'Storage account may allow anonymous access to its blobs',
      detail: 'allowBlobPublicAccess is true, so any container in this account can be made readable without signing in. Blobs may be readable anonymously; this check cannot see whether a container has been opened, because the inventory does not list containers.',
      fields: [['properties', 'allowBlobPublicAccess']],
    } : null),
  },
  {
    check: 'storage-public-network-access', types: ['microsoft.storage/storageaccounts'], category: 'Public network access', severity: 'medium',
    test: (r) => (isOn(get(r, ['properties', 'publicNetworkAccess'])) && lower(get(r, ['properties', 'networkAcls', 'defaultAction'])) === 'allow' ? {
      title: 'Storage account may be reachable from any network',
      detail: 'Public network access is enabled and the firewall\'s default action is Allow, so the account\'s endpoints accept connections from any address. Requests still need a valid key, token or signature unless anonymous access is on.',
      fields: [['properties', 'publicNetworkAccess'], ['properties', 'networkAcls', 'defaultAction']],
    } : null),
  },
  {
    check: 'storage-http-allowed', types: ['microsoft.storage/storageaccounts'], category: 'Encryption in transit', severity: 'medium',
    test: (r) => (get(r, ['properties', 'supportsHttpsTrafficOnly']) === false ? {
      title: 'Storage account accepts unencrypted HTTP',
      detail: 'supportsHttpsTrafficOnly is false, so clients may connect without encryption in transit.',
      fields: [['properties', 'supportsHttpsTrafficOnly']],
    } : null),
  },
  {
    check: 'storage-old-tls', types: ['microsoft.storage/storageaccounts'], category: 'Encryption in transit', severity: 'low',
    test: (r) => (OLD_TLS.has(lower(get(r, ['properties', 'minimumTlsVersion']))) ? {
      title: 'Storage account accepts TLS versions older than 1.2',
      detail: `minimumTlsVersion is ${get(r, ['properties', 'minimumTlsVersion'])}. Older TLS versions have known weaknesses; clients may still negotiate a newer one.`,
      fields: [['properties', 'minimumTlsVersion']],
    } : null),
  },
  {
    check: 'sql-public-network-access', types: ['microsoft.sql/servers'], category: 'Public network access', severity: 'medium',
    test: (r) => (isOn(get(r, ['properties', 'publicNetworkAccess'])) ? {
      title: 'SQL server may be reachable from the internet',
      detail: `Public network access is enabled on the server. ${PUBLIC_CAVEAT}`,
      fields: [['properties', 'publicNetworkAccess']],
    } : null),
  },
  {
    check: 'sql-old-tls', types: ['microsoft.sql/servers'], category: 'Encryption in transit', severity: 'low',
    test: (r) => (OLD_TLS.has(lower(get(r, ['properties', 'minimalTlsVersion']))) ? {
      title: 'SQL server accepts TLS versions older than 1.2',
      detail: `minimalTlsVersion is ${get(r, ['properties', 'minimalTlsVersion'])}.`,
      fields: [['properties', 'minimalTlsVersion']],
    } : null),
  },
  {
    check: 'database-firewall-rule', types: FIREWALL_RULE_TYPES, category: 'Public network access', severity: 'high (any address) or info (Azure services)',
    test: (r) => {
      const start = get(r, ['properties', 'startIpAddress']);
      const end = get(r, ['properties', 'endIpAddress']);
      if (start !== '0.0.0.0') return null;
      const fields = [['properties', 'startIpAddress'], ['properties', 'endIpAddress']];
      if (end === '255.255.255.255') {
        return { severity: 'high', title: 'Database firewall rule allows every internet address', detail: 'The rule covers 0.0.0.0 to 255.255.255.255, so the server may accept connections from anywhere when public network access is on. Sign-in is still required.', fields };
      }
      if (end === '0.0.0.0') {
        return { severity: 'info', title: 'Database firewall rule allows all Azure services', detail: 'The 0.0.0.0 rule lets any Azure service, in any tenant, attempt to connect. It is often intended. Sign-in is still required.', fields };
      }
      return null;
    },
  },
  {
    check: 'key-vault-public-network-access', types: ['microsoft.keyvault/vaults'], category: 'Public network access', severity: 'medium',
    test: (r) => (isOn(get(r, ['properties', 'publicNetworkAccess'])) && lower(get(r, ['properties', 'networkAcls', 'defaultAction'])) === 'allow' ? {
      title: 'Key vault may be reachable from any network',
      detail: 'Public network access is enabled and the firewall\'s default action is Allow. Callers still need permission on the vault.',
      fields: [['properties', 'publicNetworkAccess'], ['properties', 'networkAcls', 'defaultAction']],
    } : null),
  },
  {
    // The one check about an absent field: Azure leaves purge protection off unless
    // the property is set to true, so a missing property means "off".
    check: 'key-vault-purge-protection', types: ['microsoft.keyvault/vaults'], category: 'Data protection', severity: 'low',
    test: (r) => (r.properties && typeof r.properties === 'object' && get(r, ['properties', 'enablePurgeProtection']) !== true ? {
      title: 'Key vault does not appear to have purge protection',
      detail: 'enablePurgeProtection is not set to true on the record. Without it, a deleted vault or secret can be purged before the retention period ends.',
      fields: [['properties', 'enablePurgeProtection']],
    } : null),
  },
  {
    check: 'public-network-access', types: Object.keys(PUBLIC_NETWORK_ACCESS_TYPES), category: 'Public network access', severity: 'low',
    test: (r, type) => {
      const path = PUBLIC_ACCESS_PATHS.find((p) => isOn(get(r, p)));
      return path ? {
        title: `${PUBLIC_NETWORK_ACCESS_TYPES[type]} has public network access enabled`,
        detail: `It may be reachable from the internet. ${PUBLIC_CAVEAT}`,
        fields: [path],
      } : null;
    },
  },
  {
    check: 'container-registry-admin-user', types: ['microsoft.containerregistry/registries'], category: 'Authentication', severity: 'low',
    test: (r) => (get(r, ['properties', 'adminUserEnabled']) === true ? {
      title: 'Container registry has the shared admin account enabled',
      detail: 'adminUserEnabled is true. The admin account is one shared user name and password with full access, which cannot be tied to a person.',
      fields: [['properties', 'adminUserEnabled']],
    } : null),
  },
  {
    check: 'redis-non-ssl-port', types: ['microsoft.cache/redis'], category: 'Encryption in transit', severity: 'medium',
    test: (r) => (get(r, ['properties', 'enableNonSslPort']) === true ? {
      title: 'Redis cache accepts unencrypted connections',
      detail: 'enableNonSslPort is true, so clients may connect on port 6379 without encryption in transit.',
      fields: [['properties', 'enableNonSslPort']],
    } : null),
  },
  {
    check: 'web-app-http-allowed', types: ['microsoft.web/sites', 'microsoft.web/sites/slots'], category: 'Encryption in transit', severity: 'medium',
    test: (r) => (get(r, ['properties', 'httpsOnly']) === false ? {
      title: 'Web app accepts unencrypted HTTP',
      detail: 'httpsOnly is false, so requests over plain HTTP are served instead of being redirected to HTTPS.',
      fields: [['properties', 'httpsOnly']],
    } : null),
  },
  {
    check: 'web-app-old-tls', types: ['microsoft.web/sites', 'microsoft.web/sites/slots'], category: 'Encryption in transit', severity: 'low',
    test: (r) => (OLD_TLS.has(lower(get(r, ['properties', 'siteConfig', 'minTlsVersion']))) ? {
      title: 'Web app accepts TLS versions older than 1.2',
      detail: `siteConfig.minTlsVersion is ${get(r, ['properties', 'siteConfig', 'minTlsVersion'])}.`,
      fields: [['properties', 'siteConfig', 'minTlsVersion']],
    } : null),
  },
  {
    check: 'web-app-plain-ftp', types: ['microsoft.web/sites', 'microsoft.web/sites/slots'], category: 'Encryption in transit', severity: 'low',
    test: (r) => (lower(get(r, ['properties', 'siteConfig', 'ftpsState'])) === 'allallowed' ? {
      title: 'Web app allows deployment over unencrypted FTP',
      detail: 'siteConfig.ftpsState is AllAllowed, so deployment credentials may be sent without encryption.',
      fields: [['properties', 'siteConfig', 'ftpsState']],
    } : null),
  },
  {
    check: 'vm-password-sign-in', types: ['microsoft.compute/virtualmachines'], category: 'Authentication', severity: 'low',
    test: (r) => (get(r, ['properties', 'osProfile', 'linuxConfiguration', 'disablePasswordAuthentication']) === false ? {
      title: 'Linux virtual machine allows password sign-in',
      detail: 'disablePasswordAuthentication is false, so SSH may accept a password instead of requiring a key.',
      fields: [['properties', 'osProfile', 'linuxConfiguration', 'disablePasswordAuthentication']],
    } : null),
  },
];

/** Every check this module can raise: { check, kind, severity }. For documentation and tests. */
export const CHECKS = [
  { check: 'nsg-open-inbound', kind: 'exposure', severity: 'high (management, database or all ports), low (other ports), info (only 80/443, or the group is not attached)' },
  { check: 'vm-public-ip', kind: 'exposure', severity: 'medium' },
  ...PROPERTY_CHECKS.map((c) => ({ check: c.check, kind: 'exposure', severity: c.severity })),
  { check: 'unattached-disk', kind: 'unused', severity: 'low' },
  { check: 'unattached-network-interface', kind: 'unused', severity: 'info' },
  { check: 'unattached-public-ip', kind: 'unused', severity: 'low' },
  { check: 'unattached-network-security-group', kind: 'unused', severity: 'info' },
  { check: 'unattached-route-table', kind: 'unused', severity: 'info' },
  { check: 'empty-network-security-group', kind: 'unused', severity: 'info' },
  { check: 'empty-route-table', kind: 'unused', severity: 'info' },
  { check: 'empty-load-balancer', kind: 'unused', severity: 'low' },
  { check: 'empty-app-service-plan', kind: 'unused', severity: 'low' },
  { check: 'empty-resource-group', kind: 'unused', severity: 'info' },
  { check: 'broad-role-assignment', kind: 'permission', severity: 'medium' },
];

// ---------------------------------------------------------------------------------

/**
 * @param {object} ctx { records, nodes (Map), edges, groups, containers, permissions, ev }
 * @returns {object[]} findings in the graph's finding shape, all certainty 'potential'
 */
export function azureChecks({ records = [], nodes = new Map(), edges = [], groups = [], containers = [], permissions = [], ev } = {}) {
  if (typeof ev !== 'function') return [];
  const findings = [];
  const byNode = new Map(records.map((r) => [r.nodeId, r]));
  const incoming = new Map(); // node id -> edges pointing at it
  for (const e of edges) {
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e);
  }
  const into = (nodeId, kind) => (incoming.get(nodeId) ?? []).filter((e) => e.kind === kind);

  // Evidence for one field of a record. Embedded subnets are located through
  // their virtual network's record, as normalize.mjs does.
  const fieldEvidence = (rec, path) => {
    const rel = get(rec.data, path) !== undefined ? path : ['id'];
    const owner = rec.embeddedIn ? byNode.get(rec.embeddedIn) : null;
    const raw = get(rec.data, rel);
    const extra = { record: rec.embeddedIn ?? rec.nodeId };
    if (raw === null || ['string', 'number', 'boolean'].includes(typeof raw)) {
      extra.value = redact(raw, [String(rel[rel.length - 1])]).value;
    }
    return ev([...rec.tokens, ...rel], owner ? owner.tokens : rec.tokens, extra);
  };
  const add = (rec, check, kind, { severity, title, detail, category, fields, suffix, node }) => {
    const nodeId = node ?? rec.nodeId;
    findings.push({
      id: `${SOURCE}:${check}:${nodeId}${suffix ? `:${suffix}` : ''}`,
      node: nodes.has(nodeId) ? nodeId : null,
      target: nodes.get(nodeId)?.nativeId ?? rec.data?.id ?? null,
      source: SOURCE, kind, check, category, severity, certainty: 'potential',
      title, detail,
      evidence: fields.map((f) => fieldEvidence(rec, f)),
    });
  };

  for (const rec of records) {
    const r = rec.data ?? {};
    const p = r.properties && typeof r.properties === 'object' ? r.properties : null;
    if (!p) continue; // a record without properties says nothing a check can read

    // ---- Exposure -----------------------------------------------------------------
    if (rec.type === 'microsoft.network/networksecuritygroups') {
      const users = into(rec.nodeId, 'network-security-group');
      const subnets = users.filter((e) => nodes.get(e.from)?.type === 'microsoft.network/virtualnetworks/subnets').length;
      const nics = users.length - subnets;
      const listed = nonEmpty(p.subnets) || nonEmpty(p.networkInterfaces);
      const attached = users.length > 0 || listed;
      const where = users.length
        ? `The network security group filters ${[subnets && plural(subnets, 'subnet'), nics && plural(nics, 'network interface')].filter(Boolean).join(' and ')} in this inventory.`
        : 'The record lists a subnet or network interface that uses this network security group.';
      (Array.isArray(p.securityRules) ? p.securityRules : []).forEach((rule, j) => {
        const q = rule?.properties ?? {};
        if (lower(q.access) !== 'allow' || lower(q.direction) !== 'inbound') return;
        const many = (one, list) => [one, ...(Array.isArray(list) ? list : [])].filter((s) => s != null && s !== '');
        const open = many(q.sourceAddressPrefix, q.sourceAddressPrefixes).filter((s) => INTERNET_SOURCES.has(lower(s).trim()));
        if (!open.length) return;
        const protocol = String(q.protocol ?? '*');
        if (['icmp', 'esp', 'ah'].includes(lower(protocol))) return; // ports do not apply
        const portValues = many(q.destinationPortRange, q.destinationPortRanges);
        const ranges = parsePortRanges(portValues);
        if (!ranges.length) return; // no readable port: do not guess
        const hit = classifyOpenPorts(ranges);
        const base = ['properties', 'securityRules', j, 'properties'];
        const ruleName = rule.name ?? `rule ${j}`;
        const what = `Inbound rule "${ruleName}"${q.priority !== undefined ? ` (priority ${q.priority})` : ''} allows ${protocol === '*' ? 'any protocol' : protocol} from ${open.join(', ')} to port ${portValues.join(', ')}.`;
        const caveat = hit.group === 'web'
          ? 'Web ports are often open to the internet by design; confirm that is intended here.'
          : 'Whether anything is actually reachable also depends on public IP addresses, higher-priority rules and firewalls in front, which this check does not evaluate.';
        add(rec, 'nsg-open-inbound', 'exposure', {
          severity: attached ? hit.severity : 'info',
          category: 'Network exposure',
          title: attached
            ? `${hit.what} may be reachable from the internet`
            : `Rule open to the internet (${hit.what}) on a network security group that looks unattached`,
          detail: attached
            ? `${what} ${where} ${caveat}`
            : `${what} This inventory shows no subnet or network interface using this network security group, so the rule exposes nothing that the inventory shows. It would take effect if the group is attached.`,
          fields: [
            [...base, q.sourceAddressPrefix != null && INTERNET_SOURCES.has(lower(q.sourceAddressPrefix).trim()) ? 'sourceAddressPrefix' : 'sourceAddressPrefixes'],
            [...base, q.destinationPortRange != null && q.destinationPortRange !== '' ? 'destinationPortRange' : 'destinationPortRanges'],
            [...base, 'access'],
          ],
          suffix: ruleName,
        });
      });
    }

    if (rec.type === 'microsoft.network/networkinterfaces') {
      const withPublic = [];
      (Array.isArray(p.ipConfigurations) ? p.ipConfigurations : []).forEach((c, j) => {
        if (typeof c?.properties?.publicIPAddress?.id === 'string') withPublic.push(j);
      });
      const vmEdge = into(rec.nodeId, 'network-interface').find((e) => nodes.get(e.from)?.type === 'microsoft.compute/virtualmachines');
      if (withPublic.length && vmEdge) {
        const vm = nodes.get(vmEdge.from);
        const pips = withPublic.map((j) => String(p.ipConfigurations[j].properties.publicIPAddress.id).split('/').pop());
        add(rec, 'vm-public-ip', 'exposure', {
          node: vm.id,
          severity: 'medium', category: 'Network exposure',
          title: 'Virtual machine has a public IP address',
          detail: `Network interface ${r.name} of ${vm.name} uses public IP address ${pips.join(', ')}, so the machine may be reachable from the internet directly. What is actually reachable depends on the network security group rules that apply.`,
          fields: withPublic.map((j) => ['properties', 'ipConfigurations', j, 'properties', 'publicIPAddress', 'id']),
          suffix: r.name,
        });
      }
    }

    for (const rule of PROPERTY_CHECKS) {
      if (!rule.types.includes(rec.type)) continue;
      const hit = rule.test(r, rec.type);
      if (hit) add(rec, rule.check, 'exposure', { severity: rule.severity, ...hit, category: rule.category });
    }

    // ---- Unused -------------------------------------------------------------------
    if (rec.type === 'microsoft.compute/disks') {
      const unattachedState = lower(p.diskState) === 'unattached';
      const noOwner = !r.managedBy && into(rec.nodeId, 'disk').length === 0;
      if (noOwner && (unattachedState || p.diskState === undefined)) {
        const facts = [p.diskSizeGB && `${p.diskSizeGB} GB`, r.sku?.name, typeof p.timeCreated === 'string' && `created ${p.timeCreated.slice(0, 10)}`].filter(Boolean).join(', ');
        add(rec, 'unattached-disk', 'unused', {
          severity: 'low', category: 'Unattached resource',
          title: 'Managed disk looks unattached',
          detail: `${unattachedState ? 'diskState is Unattached and no' : 'The record names no managing resource (managedBy) and no'} virtual machine in this inventory uses the disk${facts ? ` (${facts})` : ''}. It may be unused; unattached disks are still billed. It may also be kept on purpose, for example as a backup.`,
          fields: [unattachedState ? ['properties', 'diskState'] : ['id']],
        });
      }
    }

    if (rec.type === 'microsoft.network/networkinterfaces') {
      const owned = p.virtualMachine || p.privateEndpoint || p.privateLinkService || r.managedBy || into(rec.nodeId, 'network-interface').length > 0;
      if (!owned) {
        add(rec, 'unattached-network-interface', 'unused', {
          severity: 'info', category: 'Unattached resource',
          title: 'Network interface looks unattached',
          detail: 'The record names no virtual machine, private endpoint or other owner, and nothing in this inventory uses it. It may be unused. It still holds its private IP address.',
          fields: [['id']],
        });
      }
    }

    if (rec.type === 'microsoft.network/publicipaddresses') {
      const used = p.ipConfiguration || p.natGateway || into(rec.nodeId, 'public-ip').length > 0;
      if (!used) {
        add(rec, 'unattached-public-ip', 'unused', {
          severity: 'low', category: 'Unattached resource',
          title: 'Public IP address looks unattached',
          detail: `The record names no IP configuration or NAT gateway, and nothing in this inventory uses the address${p.ipAddress ? ` (${redact(p.ipAddress, ['ipAddress']).value})` : ''}. It may be unused; a reserved address can still be billed.`,
          fields: [['id']],
        });
      }
    }

    if (rec.type === 'microsoft.network/networksecuritygroups') {
      const used = nonEmpty(p.subnets) || nonEmpty(p.networkInterfaces) || into(rec.nodeId, 'network-security-group').length > 0;
      if (!used) {
        add(rec, 'unattached-network-security-group', 'unused', {
          severity: 'info', category: 'Unattached resource',
          title: 'Network security group looks unattached',
          detail: 'No subnet or network interface in this inventory uses this network security group, so its rules filter nothing that the inventory shows. It may be unused.',
          fields: [['id']],
        });
      }
    }

    // An attached group or table that holds nothing of its own. (An unattached one is
    // already reported above, so it is not reported twice.) Only when the list is
    // present and empty: an absent list means the rules or routes were not read.
    if (rec.type === 'microsoft.network/networksecuritygroups' && Array.isArray(p.securityRules) && p.securityRules.length === 0
      && (nonEmpty(p.subnets) || nonEmpty(p.networkInterfaces) || into(rec.nodeId, 'network-security-group').length > 0)) {
      add(rec, 'empty-network-security-group', 'unused', {
        severity: 'info', category: 'Empty resource',
        title: 'Network security group has no rules of its own',
        detail: 'securityRules is empty, so only Azure\'s default rules apply to what the group is attached to: traffic inside the virtual network is allowed and inbound traffic from the internet is denied. This may be intended.',
        fields: [['properties', 'securityRules']],
      });
    }
    if (rec.type === 'microsoft.network/routetables' && Array.isArray(p.routes) && p.routes.length === 0
      && (nonEmpty(p.subnets) || into(rec.nodeId, 'route-table').length > 0)) {
      add(rec, 'empty-route-table', 'unused', {
        severity: 'info', category: 'Empty resource',
        title: 'Route table has no routes',
        detail: 'routes is empty, so the table changes no traffic for the subnets it is attached to (it may still switch off gateway route propagation). It may be unfinished or left over.',
        fields: [['properties', 'routes']],
      });
    }

    if (rec.type === 'microsoft.network/routetables') {
      const used = nonEmpty(p.subnets) || into(rec.nodeId, 'route-table').length > 0;
      if (!used) {
        add(rec, 'unattached-route-table', 'unused', {
          severity: 'info', category: 'Unattached resource',
          title: 'Route table looks unattached',
          detail: 'No subnet in this inventory uses this route table, so its routes apply to nothing that the inventory shows. It may be unused.',
          fields: [['id']],
        });
      }
    }

    if (rec.type === 'microsoft.network/loadbalancers' && Array.isArray(p.backendAddressPools)) {
      const pools = p.backendAddressPools;
      const members = pools.some((b) => nonEmpty(b?.properties?.backendIPConfigurations) || nonEmpty(b?.properties?.loadBalancerBackendAddresses));
      if (!members && into(rec.nodeId, 'backend-pool').length === 0) {
        add(rec, 'empty-load-balancer', 'unused', {
          severity: 'low', category: 'Unattached resource',
          title: 'Load balancer looks unused: no back-end members',
          detail: `${pools.length ? `Its ${plural(pools.length, 'back-end pool')} ${pools.length === 1 ? 'lists' : 'list'} no members` : 'It has no back-end pools'}, and no network interface or scale set in this inventory is in one. It may be unused.`,
          fields: [['properties', 'backendAddressPools']],
        });
      }
    }

    if (rec.type === 'microsoft.web/serverfarms' && p.numberOfSites === 0 && into(rec.nodeId, 'app-service-plan').length === 0) {
      add(rec, 'empty-app-service-plan', 'unused', {
        severity: 'low', category: 'Unattached resource',
        title: 'App Service plan looks unused: no apps',
        detail: 'numberOfSites is 0 and no web app in this inventory runs on the plan. It may be unused; a plan is billed whether or not it hosts apps.',
        fields: [['properties', 'numberOfSites']],
      });
    }
  }

  // ---- Empty resource groups --------------------------------------------------------
  const containerById = new Map(containers.map((c) => [c.id, c]));
  for (const g of groups) {
    if (!Array.isArray(g.members) || g.members.length > 0) continue;
    if (!nonEmpty(g.evidence) || !g.account || !g.name) continue;
    findings.push({
      id: `${SOURCE}:empty-resource-group:${g.id}`,
      node: null,
      target: containerById.get(g.id)?.nativeId ?? `/subscriptions/${g.account}/resourceGroups/${g.name}`,
      source: SOURCE, kind: 'unused', check: 'empty-resource-group', category: 'Empty resource group', severity: 'info', certainty: 'potential',
      title: 'Resource group looks empty',
      detail: `This inventory lists no resources in resource group ${g.name}. It may be unused. Its resources may also be of a kind, or outside the scope, that this inventory does not cover.`,
      evidence: g.evidence.map((e) => ({ ...e })),
    });
  }

  // ---- Permissions ------------------------------------------------------------------
  const SCOPE_TEXT = { root: 'the tenant root', 'management-group': 'a management group', account: 'a whole subscription' };
  const SCOPE_TITLE = { root: 'tenant root', 'management-group': 'management group', account: 'subscription' };
  for (const x of permissions) {
    const role = lower(x.role);
    const scopeKind = x.scope?.kind;
    if (!PRIVILEGED_ROLES.includes(role) || !BROAD_SCOPE_KINDS.includes(scopeKind) || !nonEmpty(x.evidence)) continue;
    const type = x.principal?.type ?? 'Unknown';
    const identity = x.principal?.node ? nodes.get(x.principal.node) : null;
    const who = identity ? `A managed identity (${identity.typeLabel} ${identity.name})`
      : lower(type) === 'user' ? 'A user'
        : lower(type) === 'group' ? 'A group'
          : lower(type) === 'serviceprincipal' ? 'An application or managed identity (service principal)'
            : `A principal of type ${type}`;
    const can = role === 'contributor' ? 'change or delete every resource under that scope'
      : role === 'owner' ? 'change every resource under that scope and grant access to others'
        : 'grant access to others for everything under that scope';
    // The directory display name, when discovery read it (-PrincipalNames).
    const named = !identity && typeof x.principal?.name === 'string' && x.principal.name ? ` Its name in the directory is ${x.principal.name}.` : '';
    const note = identity ? ' Anything that can run as this identity inherits that access.'
      : lower(type) === 'user' ? ' The role is assigned to the user directly rather than through a group, and this inventory cannot tell whether it is time-limited.'
        : '';
    findings.push({
      id: `${SOURCE}:broad-role-assignment:${x.id}`,
      node: null,
      target: x.scope.nativeId ?? x.scope.id,
      source: SOURCE, kind: 'permission', check: 'broad-role-assignment', category: 'Broad role assignment', severity: 'medium', certainty: 'potential',
      title: `${x.role} assigned at ${SCOPE_TITLE[scopeKind]} scope`,
      detail: `${who} holds ${x.role} on ${SCOPE_TEXT[scopeKind]} (${x.scope.name ?? x.scope.nativeId ?? x.scope.id}), so it can ${can}.${named}${note} This is potentially excessive: it may be intended, and broad standing access is worth confirming.`,
      evidence: x.evidence.map((e) => ({ ...e })),
    });
  }

  // IDs must be unique (two rules can share a name in a malformed record).
  const seen = new Map();
  for (const f of findings) {
    const n = (seen.get(f.id) ?? 0) + 1;
    seen.set(f.id, n);
    if (n > 1) f.id = `${f.id}#${n}`;
  }
  return findings;
}
