// Child and instance records (discovery's -ResourceDetail): which Azure Resource Graph
// table each type comes from. A record of one of these types is not a resource a person
// deploys and pays for by itself: it is a part of its parent (a record set of a zone, an
// instance of a scale set, a protected item of a vault). The adapter marks its node as a
// child record, so counts, diagrams and comparisons can treat it as part of the parent.
// docs/inventory-format.md "Resource detail" is the source for this list.

const DNS_PUBLIC = ['a', 'aaaa', 'caa', 'cname', 'ds', 'https', 'mx', 'naptr', 'ns', 'ptr', 'soa', 'srv', 'svcb', 'tlsa', 'txt'];
const DNS_PRIVATE = ['a', 'aaaa', 'cname', 'mx', 'ptr', 'soa', 'srv', 'txt'];

export const DETAIL_TABLES = {
  computeresources: [
    'microsoft.compute/virtualmachinescalesets/virtualmachines',
    'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces',
    'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces/ipconfigurations/publicipaddresses',
  ],
  dnsresources: [
    ...DNS_PUBLIC.map((t) => `microsoft.network/dnszones/${t}`),
    ...DNS_PRIVATE.map((t) => `microsoft.network/privatednszones/${t}`),
    'microsoft.network/dnsforwardingrulesets/forwardingrules', 'microsoft.network/dnsforwardingrulesets/virtualnetworklinks',
  ],
  networkresources: [
    'microsoft.network/firewallpolicies/rulecollectiongroups',
    ...['connectivityconfigurations', 'networkgroups', 'networkgroups/staticmembers', 'securityadminconfigurations', 'routingconfigurations'].map((t) => `microsoft.network/networkmanagers/${t}`),
    ...['profiles', 'profiles/accessrules', 'resourceassociations', 'links'].map((t) => `microsoft.network/networksecurityperimeters/${t}`),
  ],
  recoveryservicesresources: [
    'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers',
    'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems',
    'microsoft.recoveryservices/vaults/backuppolicies',
    'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems',
    'microsoft.recoveryservices/vaults/replicationpolicies', 'microsoft.recoveryservices/vaults/replicationrecoveryplans',
    'microsoft.dataprotection/backupvaults/backupinstances', 'microsoft.dataprotection/backupvaults/backuppolicies',
  ],
  appserviceresources: ['microsoft.web/sites/config', 'microsoft.web/sites/slots/config'],
  kubernetesconfigurationresources: ['microsoft.kubernetesconfiguration/extensions', 'microsoft.kubernetesconfiguration/fluxconfigurations'],
  desktopvirtualizationresources: ['microsoft.desktopvirtualization/hostpools/sessionhosts'],
};

const TABLE_OF = new Map(Object.entries(DETAIL_TABLES).flatMap(([table, types]) => types.map((t) => [t, table])));

/** The table a type comes from, or null when it is an ordinary resource. */
export const detailTableOf = (type) => TABLE_OF.get(String(type ?? '').toLowerCase()) ?? null;
export const DETAIL_TYPES = [...TABLE_OF.keys()];
