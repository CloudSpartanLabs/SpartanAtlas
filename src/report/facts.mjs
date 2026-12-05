// What a reader needs to understand one resource: its key facts (size, IPs, OS,
// SKU...) and every property, with secrets removed.
//
// Secrets: Azure Resource Graph does not normally return secret values, but some
// resource types and tags can carry connection strings, keys or tokens. Every
// property passes through redact() before it is shown anywhere: a value whose
// name or content looks secret is replaced, and only its property path is kept.

export const SECRET_MARK = '[secret: value not shown]';

const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// Property names that hold secret values (compared without case or punctuation).
const SECRET_NAME = /(password|passwd|passphrase|pwd$|secret|token|credential|connectionstring|sastoken|sasurl|sasuri|signature|privatekey|accesskey|accountkey|primarykey|secondarykey|apikey|sharedkey|subscriptionkey|masterkey|authkey|instrumentationkey|clientsecret|^keys$|keymaterial|certificatedata|certificatepassword|pfx|pemdata|cookie|authorization$)/;
// Names that look secret but are references or metadata, never the secret itself.
const NOT_SECRET = /(public|keyvaulturi|keyvaultid|vaulturi|keyurl|keyuri|keyid$|keyname$|keysource|keytype|keysize|keyversion|keyexpir|tokenexpir|expiry|expiration|lifetime|enabled$|policy|policies|type$|kind$|count$|length$|version$|state$|status$|required$|rotation|sasexpirationperiod|keycreationtime|keyvaultproperties|partitionkey|rowkey|sortkey)/;
// Values that are secrets whatever their property is called.
const SECRET_VALUE = /(AccountKey=|SharedAccessKey=|SharedAccessSignature=|Password=|Pwd=|[?&]sig=[A-Za-z0-9%]|-----BEGIN [A-Z ]*PRIVATE KEY-----|^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.)/i;

// Values that are settings or addresses, not secrets, whatever their property is called:
// on/off states, and plain URLs with no query string (a "Token" endpoint's address).
const HARMLESS_VALUE = /^(enabled|disabled|none|true|false|on|off|yes|no|required|optional|notconfigured|\*)$|^https?:\/\/[^?#\s]*$/i;

export function isSecretName(name) {
  const n = squash(name);
  return SECRET_NAME.test(n) && !NOT_SECRET.test(n);
}

const pathText = (path) => path.reduce((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s ? `${s}.${p}` : String(p)), '');

/**
 * Copy `value` with every secret replaced by SECRET_MARK.
 * @returns {{ value: any, secrets: string[] }} secrets: property paths of removed values
 */
export function redact(value, base = []) {
  const secrets = [];
  const walk = (v, path) => {
    const last = path[path.length - 1];
    // A secret is a value, so only a string or number is replaced by its name. An
    // object or list under a secret-sounding name (a VM's osProfile.secrets lists
    // Key Vault certificate references; an access policy's permissions.secrets lists
    // "get", "list") is opened and each value in it is checked instead.
    if (typeof last === 'string' && isSecretName(last) && (typeof v === 'string' || typeof v === 'number')
      && v !== '' && !HARMLESS_VALUE.test(String(v))) {
      secrets.push(pathText(path));
      return SECRET_MARK;
    }
    if (typeof v === 'string' && SECRET_VALUE.test(v)) { secrets.push(pathText(path)); return SECRET_MARK; }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i]));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, [...path, k])]));
    return v;
  };
  return { value: walk(value, base), secrets };
}

/** Leaf values of an object as [path, value] rows, in document order. */
export function flatten(value, base = []) {
  const rows = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) {
      if (v.length === 0) rows.push([pathText(path), '(none)']);
      else if (v.every((x) => x === null || typeof x !== 'object')) rows.push([pathText(path), v.join(', ')]);
      else v.forEach((x, i) => walk(x, [...path, i]));
    } else if (v && typeof v === 'object') {
      const entries = Object.entries(v);
      if (entries.length === 0) rows.push([pathText(path), '(empty)']);
      for (const [k, x] of entries) walk(x, [...path, k]);
    } else rows.push([pathText(path), v === null ? '(null)' : String(v)]);
  };
  walk(value, base);
  return rows;
}

const get = (o, path) => path.split('.').reduce((c, k) => (c == null ? undefined : c[k]), o);
const list = (xs) => (xs && xs.length ? xs.join(', ') : undefined);
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : undefined);
const name = (id) => (typeof id === 'string' ? id.split('/').pop() : undefined);

/** Per type: [label, (resource) => value] pairs. `p` is resource.properties. */
const FACTS = {
  'microsoft.compute/virtualmachines': [
    ['Size', (r, p) => get(p, 'hardwareProfile.vmSize')],
    ['Operating system', (r, p) => get(p, 'storageProfile.osDisk.osType')],
    ['Image', (r, p) => {
      const i = get(p, 'storageProfile.imageReference');
      return i && (i.publisher ? [i.publisher, i.offer, i.sku, i.version].filter(Boolean).join(' / ') : name(i.id));
    }],
    ['Computer name', (r, p) => get(p, 'osProfile.computerName')],
    ['Admin user name', (r, p) => get(p, 'osProfile.adminUsername')],
    ['Password sign-in disabled', (r, p) => yesNo(get(p, 'osProfile.linuxConfiguration.disablePasswordAuthentication'))],
    ['Availability zone', (r) => list(r.zones)],
    ['Priority', (r, p) => p?.priority],
    ['License type', (r, p) => p?.licenseType],
    ['OS disk', (r, p) => name(get(p, 'storageProfile.osDisk.managedDisk.id')) ?? get(p, 'storageProfile.osDisk.name')],
    ['Data disks', (r, p) => list((get(p, 'storageProfile.dataDisks') ?? []).map((d) => `LUN ${d.lun}: ${name(d.managedDisk?.id) ?? d.name}${d.diskSizeGB ? ` (${d.diskSizeGB} GB)` : ''}`))],
    ['Network interfaces', (r, p) => list((get(p, 'networkProfile.networkInterfaces') ?? []).map((n) => name(n.id)))],
    ['Boot diagnostics', (r, p) => yesNo(get(p, 'diagnosticsProfile.bootDiagnostics.enabled'))],
    ['Power state', (r, p) => (get(p, 'extended.instanceView.powerState.displayStatus'))],
  ],
  'microsoft.network/networkinterfaces': [
    ['Private IP addresses', (r, p) => list((p?.ipConfigurations ?? []).map((c) => c.properties?.privateIPAddress && `${c.properties.privateIPAddress} (${c.properties.privateIPAllocationMethod ?? 'allocation not recorded'})`).filter(Boolean))],
    ['Subnet', (r, p) => list([...new Set((p?.ipConfigurations ?? []).map((c) => c.properties?.subnet?.id).filter(Boolean).map((id) => `${id.split('/')[8]} / ${name(id)}`))])],
    ['Public IP', (r, p) => list((p?.ipConfigurations ?? []).map((c) => name(c.properties?.publicIPAddress?.id)).filter(Boolean))],
    ['Network security group', (r, p) => name(p?.networkSecurityGroup?.id)],
    ['Attached to', (r, p) => name(p?.virtualMachine?.id)],
    ['MAC address', (r, p) => p?.macAddress],
    ['Accelerated networking', (r, p) => yesNo(p?.enableAcceleratedNetworking)],
    ['IP forwarding', (r, p) => yesNo(p?.enableIPForwarding)],
  ],
  'microsoft.network/publicipaddresses': [
    ['IP address', (r, p) => p?.ipAddress ?? 'Not assigned'],
    ['Allocation', (r, p) => p?.publicIPAllocationMethod],
    ['IP version', (r, p) => p?.publicIPAddressVersion],
    ['DNS name', (r, p) => get(p, 'dnsSettings.fqdn')],
    ['Attached to', (r, p) => p?.ipConfiguration?.id && p.ipConfiguration.id.split('/').slice(7, 9).join(' ').replace(/^(\S+)\s/, (m, t) => `${t.replace(/s$/, '')} `)],
    ['Idle timeout (minutes)', (r, p) => p?.idleTimeoutInMinutes],
  ],
  'microsoft.network/virtualnetworks': [
    ['Address space', (r, p) => list(get(p, 'addressSpace.addressPrefixes'))],
    ['Subnets', (r, p) => list((p?.subnets ?? []).map((s) => `${s.name} ${s.properties?.addressPrefix ?? list(s.properties?.addressPrefixes) ?? ''}`.trim()))],
    ['DNS servers', (r, p) => list(get(p, 'dhcpOptions.dnsServers')) ?? 'Azure-provided'],
    ['Peerings', (r, p) => list((p?.virtualNetworkPeerings ?? []).map((x) => `${x.name} → ${name(x.properties?.remoteVirtualNetwork?.id)} (${x.properties?.peeringState ?? 'state not recorded'})`))],
    ['DDoS protection', (r, p) => yesNo(p?.enableDdosProtection)],
  ],
  'microsoft.network/networksecuritygroups': [
    ['Rules', (r, p) => list((p?.securityRules ?? []).map((s) => {
      const q = s.properties ?? {};
      return `${q.priority ?? '?'} ${s.name}: ${q.access ?? ''} ${q.direction ?? ''} ${q.protocol ?? ''} ${q.sourceAddressPrefix ?? list(q.sourceAddressPrefixes) ?? '*'} → ${q.destinationAddressPrefix ?? list(q.destinationAddressPrefixes) ?? '*'}:${q.destinationPortRange ?? list(q.destinationPortRanges) ?? '*'}`.replace(/\s+/g, ' ');
    })) ?? 'No custom rules (Azure defaults only)'],
    ['Applied to network interfaces', (r, p) => list((p?.networkInterfaces ?? []).map((x) => name(x.id)))],
    ['Applied to subnets', (r, p) => list((p?.subnets ?? []).map((x) => name(x.id)))],
  ],
  'microsoft.network/loadbalancers': [
    ['Front-end IPs', (r, p) => list((p?.frontendIPConfigurations ?? []).map((f) => f.properties?.privateIPAddress ?? name(f.properties?.publicIPAddress?.id) ?? f.name))],
    ['Back-end pools', (r, p) => list((p?.backendAddressPools ?? []).map((b) => b.name))],
    ['Load-balancing rules', (r, p) => list((p?.loadBalancingRules ?? []).map((l) => `${l.name} ${l.properties?.protocol ?? ''} ${l.properties?.frontendPort ?? ''}→${l.properties?.backendPort ?? ''}`.trim()))],
    ['Health probes', (r, p) => list((p?.probes ?? []).map((x) => `${x.name} ${x.properties?.protocol ?? ''}:${x.properties?.port ?? ''}`))],
  ],
  'microsoft.network/virtualnetworkgateways': [
    ['Gateway type', (r, p) => p?.gatewayType],
    ['VPN type', (r, p) => p?.vpnType],
    ['Gateway SKU', (r, p) => get(p, 'sku.name')],
    ['Active-active', (r, p) => yesNo(p?.activeActive)],
    ['BGP', (r, p) => yesNo(p?.enableBgp)],
    ['Public IPs', (r, p) => list((p?.ipConfigurations ?? []).map((c) => name(c.properties?.publicIPAddress?.id)).filter(Boolean))],
  ],
  'microsoft.network/localnetworkgateways': [
    ['Gateway IP', (r, p) => p?.gatewayIpAddress ?? p?.fqdn],
    ['On-premises address space', (r, p) => list(get(p, 'localNetworkAddressSpace.addressPrefixes'))],
  ],
  'microsoft.compute/disks': [
    ['Size (GB)', (r, p) => p?.diskSizeGB],
    ['Disk type', (r) => r.sku?.name],
    ['State', (r, p) => p?.diskState],
    ['Operating system', (r, p) => p?.osType],
    ['Attached to', (r) => name(r.managedBy)],
    ['Encryption', (r, p) => get(p, 'encryption.type')],
    ['Availability zone', (r) => list(r.zones)],
  ],
  'microsoft.compute/snapshots': [
    ['Size (GB)', (r, p) => p?.diskSizeGB],
    ['Source disk', (r, p) => name(get(p, 'creationData.sourceResourceId'))],
    ['Incremental', (r, p) => yesNo(p?.incremental)],
    ['Created', (r, p) => p?.timeCreated],
  ],
  'microsoft.storage/storageaccounts': [
    ['Kind', (r) => r.kind],
    ['Replication', (r) => r.sku?.name],
    ['Access tier', (r, p) => p?.accessTier],
    ['HTTPS only', (r, p) => yesNo(p?.supportsHttpsTrafficOnly)],
    ['Minimum TLS', (r, p) => p?.minimumTlsVersion],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Anonymous blob access allowed', (r, p) => yesNo(p?.allowBlobPublicAccess)],
    ['Blob endpoint', (r, p) => get(p, 'primaryEndpoints.blob')],
  ],
  'microsoft.keyvault/vaults': [
    ['Vault URI', (r, p) => p?.vaultUri],
    ['SKU', (r, p) => get(p, 'sku.name')],
    ['Access model', (r, p) => (p?.enableRbacAuthorization ? 'Azure RBAC' : p ? 'Access policies' : undefined)],
    ['Soft delete', (r, p) => yesNo(p?.enableSoftDelete)],
    ['Purge protection', (r, p) => yesNo(p?.enablePurgeProtection)],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
  ],
  'microsoft.hybridcompute/machines': [
    ['Operating system', (r, p) => [p?.osName, p?.osVersion].filter(Boolean).join(' ') || undefined],
    ['Machine name', (r, p) => p?.machineFqdn ?? p?.displayName],
    ['Agent status', (r, p) => p?.status],
    ['Agent version', (r, p) => p?.agentVersion],
    ['Last seen', (r, p) => p?.lastStatusChange],
  ],
  'microsoft.azurearcdata/sqlserverinstances': [
    ['Version', (r, p) => p?.version],
    ['Edition', (r, p) => p?.edition],
    ['vCores', (r, p) => p?.vCore],
    ['Status', (r, p) => p?.status],
    ['Host', (r, p) => name(p?.containerResourceId)],
  ],
  'microsoft.operationalinsights/workspaces': [
    ['Pricing tier', (r, p) => get(p, 'sku.name')],
    ['Retention (days)', (r, p) => p?.retentionInDays],
    ['Daily cap (GB)', (r, p) => get(p, 'workspaceCapping.dailyQuotaGb')],
  ],
  'microsoft.web/staticsites': [
    ['Default host name', (r, p) => p?.defaultHostname],
    ['Custom domains', (r, p) => list(p?.customDomains)],
    ['Repository', (r, p) => p?.repositoryUrl],
  ],
};

const GENERIC = [
  ['SKU', (r) => r.sku?.name && [r.sku.name, r.sku.tier].filter((x, i, a) => x && a.indexOf(x) === i).join(' / ')],
  ['Kind', (r) => r.kind],
  ['Managed identity', (r) => r.identity?.type],
  ['Provisioning state', (r, p) => p?.provisioningState],
];

/**
 * Key facts for one inventory record, as [label, text] pairs. Values pass through
 * redact() first, so a fact never shows a secret.
 */
export function keyFacts(resource) {
  const { value: r } = redact(resource);
  const p = r.properties ?? {};
  const rules = [...(FACTS[String(r.type).toLowerCase()] ?? []), ...GENERIC];
  const seen = new Set();
  const out = [];
  for (const [label, fn] of rules) {
    if (seen.has(label)) continue;
    let v;
    try { v = fn(r, p); } catch { v = undefined; }
    if (v === undefined || v === null || v === '') continue;
    // A generic fact that repeats a type-specific one (a disk's SKU) adds nothing.
    if (GENERIC.some(([l]) => l === label) && out.some(([, x]) => String(v).startsWith(x))) continue;
    seen.add(label);
    out.push([label, String(v)]);
  }
  const tags = r.tags && Object.keys(r.tags).length ? Object.entries(r.tags).map(([k, v]) => `${k}=${v}`).join(', ') : null;
  if (tags) out.push(['Tags', tags]);
  return out;
}

/** The fact worth showing under a resource's name on a diagram, if any. */
export function headlineFact(resource) {
  const pick = {
    'microsoft.compute/virtualmachines': ['Size'],
    'microsoft.network/networkinterfaces': ['Private IP addresses'],
    'microsoft.network/publicipaddresses': ['IP address'],
    'microsoft.network/virtualnetworks': ['Address space'],
    'microsoft.compute/disks': ['Size (GB)'],
    'microsoft.storage/storageaccounts': ['Replication'],
    'microsoft.network/localnetworkgateways': ['Gateway IP'],
    'microsoft.network/virtualnetworkgateways': ['Gateway SKU'],
    'microsoft.hybridcompute/machines': ['Operating system'],
  }[String(resource.type).toLowerCase()];
  if (!pick) return null;
  const facts = new Map(keyFacts(resource));
  const label = pick.find((l) => facts.has(l));
  if (!label) return null;
  let v = facts.get(label).replace(/ \((Dynamic|Static|allocation not recorded)\)/g, '');
  if (label === 'Size (GB)') v = `${v} GB`;
  return v.length > 28 ? v.slice(0, 27) + '…' : v;
}
