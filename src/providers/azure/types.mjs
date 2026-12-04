// Azure resource type catalogue: readable labels, provider-neutral categories,
// and the official Azure architecture icon each type maps to.
//
// Icon paths are relative to the root of Microsoft's "Azure Public Service Icons"
// package (verified against Azure_Public_Service_Icons_V25.zip; see
// docs/icons.md). The icons themselves are not stored in this repository.

export const AZURE_ICON_PACKAGE = {
  name: 'Azure Public Service Icons',
  version: 'V25',
  file: 'Azure_Public_Service_Icons_V25.zip',
  url: 'https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip',
  sha256: 'f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339',
  terms: 'https://learn.microsoft.com/en-us/azure/architecture/icons/',
  retrieved: '2026-12-03',
};

/** type (lowercase) -> { label, category, icon? } */
export const AZURE_TYPES = {
  'microsoft.compute/virtualmachines': {
    label: 'Virtual machine', category: 'compute',
    icon: 'Icons/compute/10021-icon-service-Virtual-Machine.svg',
  },
  'microsoft.compute/virtualmachines/extensions': {
    // Microsoft's package has no icon for VM extensions; the readable label is shown instead.
    label: 'Virtual machine extension', category: 'compute',
  },
  'microsoft.compute/disks': {
    label: 'Managed disk', category: 'storage',
    icon: 'Icons/compute/10032-icon-service-Disks.svg',
  },
  'microsoft.network/networkinterfaces': {
    label: 'Network interface', category: 'network',
    icon: 'Icons/networking/10080-icon-service-Network-Interfaces.svg',
  },
  'microsoft.network/virtualnetworks': {
    label: 'Virtual network', category: 'network',
    icon: 'Icons/networking/10061-icon-service-Virtual-Networks.svg',
  },
  'microsoft.network/virtualnetworks/subnets': {
    label: 'Subnet', category: 'network',
    icon: 'Icons/networking/02742-icon-service-Subnet.svg',
  },
  'microsoft.network/networksecuritygroups': {
    label: 'Network security group', category: 'security',
    icon: 'Icons/networking/10067-icon-service-Network-Security-Groups.svg',
  },
  'microsoft.network/publicipaddresses': {
    label: 'Public IP address', category: 'network',
    icon: 'Icons/networking/10069-icon-service-Public-IP-Addresses.svg',
  },
  'microsoft.network/loadbalancers': {
    label: 'Load balancer', category: 'network',
    icon: 'Icons/networking/10062-icon-service-Load-Balancers.svg',
  },
  'microsoft.storage/storageaccounts': {
    label: 'Storage account', category: 'storage',
    icon: 'Icons/storage/10086-icon-service-Storage-Accounts.svg',
  },
  'microsoft.resources/resourcegroups': {
    label: 'Resource group', category: 'management',
    icon: 'Icons/general/10007-icon-service-Resource-Groups.svg',
  },
};

/** A readable label for any Azure type, including ones not in the catalogue. */
export function describeAzureType(type) {
  const key = String(type).toLowerCase();
  if (key === 'spartanatlas/unrecognized-reference') {
    return { label: 'Unrecognized reference', category: 'other', type: key, mapped: false };
  }
  const known = AZURE_TYPES[key];
  if (known) return { ...known, type: key, mapped: true };
  const [namespace, ...rest] = key.split('/');
  const ns = namespace.replace(/^microsoft\./, '');
  const tail = rest.join(' / ') || key;
  return {
    label: `Azure ${ns} ${tail}`.trim(),
    category: 'other',
    type: key,
    mapped: false,
  };
}
