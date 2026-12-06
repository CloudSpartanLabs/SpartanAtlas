// Curated key facts for Azure resource types beyond the first set in ./facts.mjs,
// which merges these in (a type's facts are the two lists one after the other).
// Every record passes through redact() before a rule runs (src/report/facts.mjs),
// so a fact never shows a secret.
//
// Each entry is [label, (resource, properties) => value]. A rule that returns
// undefined, null or '' is left out, so a property Azure did not return is never
// shown as a value.

const get = (o, path) => path.split('.').reduce((c, k) => (c == null ? undefined : c[k]), o);
const list = (xs) => (Array.isArray(xs) && xs.length ? xs.join(', ') : undefined);
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : undefined);
const name = (id) => (typeof id === 'string' && id ? id.split('/').pop() : undefined);
const count = (xs) => (Array.isArray(xs) ? xs.length : undefined);
const sku = (r) => r.sku && [r.sku.name, r.sku.tier].filter((x, i, a) => x && a.indexOf(x) === i).join(' / ');
const gb = (bytes) => (typeof bytes === 'number' ? Math.round(bytes / 1024 ** 3) : undefined);
const subnet = (id) => (typeof id === 'string' && id.split('/').length > 10 ? `${id.split('/')[8]} / ${name(id)}` : name(id));
const identity = (r) => r.identity?.type;
const privateEndpoints = (r, p) => count(p?.privateEndpointConnections) || undefined;

/** type (lower case) -> [[label, fn], ...] */
export const MORE_AZURE_FACTS = {
  // ---- Compute ------------------------------------------------------------------------
  'microsoft.compute/availabilitysets': [
    ['Fault domains', (r, p) => p?.platformFaultDomainCount],
    ['Update domains', (r, p) => p?.platformUpdateDomainCount],
    ['Virtual machines', (r, p) => list((p?.virtualMachines ?? []).map((v) => name(v.id)))],
    ['Proximity placement group', (r, p) => name(get(p, 'proximityPlacementGroup.id'))],
    ['SKU', (r) => r.sku?.name],
  ],
  'microsoft.compute/images': [
    ['Source virtual machine', (r, p) => name(get(p, 'sourceVirtualMachine.id'))],
    ['Operating system', (r, p) => get(p, 'storageProfile.osDisk.osType')],
    ['OS state', (r, p) => get(p, 'storageProfile.osDisk.osState')],
    ['Hyper-V generation', (r, p) => p?.hyperVGeneration],
    ['Zone resilient', (r, p) => yesNo(get(p, 'storageProfile.zoneResilient'))],
  ],
  'microsoft.compute/galleries': [
    ['Description', (r, p) => p?.description],
    ['Sharing', (r, p) => get(p, 'sharingProfile.permissions')],
  ],
  'microsoft.compute/galleries/images': [
    ['Operating system', (r, p) => p?.osType],
    ['OS state', (r, p) => p?.osState],
    ['Hyper-V generation', (r, p) => p?.hyperVGeneration],
    ['Publisher / offer / SKU', (r, p) => p?.identifier && [p.identifier.publisher, p.identifier.offer, p.identifier.sku].filter(Boolean).join(' / ')],
  ],
  'microsoft.compute/galleries/images/versions': [
    ['Source', (r, p) => name(get(p, 'storageProfile.source.id') ?? get(p, 'storageProfile.source.virtualMachineId') ?? get(p, 'storageProfile.osDiskImage.source.id'))],
    ['Replicated to', (r, p) => list((get(p, 'publishingProfile.targetRegions') ?? []).map((t) => `${t.name}${t.regionalReplicaCount ? ` (${t.regionalReplicaCount})` : ''}`))],
    ['Excluded from latest', (r, p) => yesNo(get(p, 'publishingProfile.excludeFromLatest'))],
  ],
  'microsoft.compute/proximityplacementgroups': [
    ['Type', (r, p) => p?.proximityPlacementGroupType],
    ['Virtual machines', (r, p) => count(p?.virtualMachines) || undefined],
    ['Scale sets', (r, p) => count(p?.virtualMachineScaleSets) || undefined],
    ['Availability sets', (r, p) => count(p?.availabilitySets) || undefined],
  ],
  'microsoft.compute/hostgroups': [
    ['Fault domains', (r, p) => p?.platformFaultDomainCount],
    ['Automatic placement', (r, p) => yesNo(p?.supportAutomaticPlacement)],
    ['Hosts', (r, p) => count(p?.hosts) || undefined],
    ['Availability zone', (r) => list(r.zones)],
  ],
  'microsoft.compute/hostgroups/hosts': [
    ['Host size', (r) => r.sku?.name],
    ['Fault domain', (r, p) => p?.platformFaultDomain],
    ['Virtual machines', (r, p) => list((p?.virtualMachines ?? []).map((v) => name(v.id)))],
    ['Replace on failure', (r, p) => yesNo(p?.autoReplaceOnFailure)],
    ['License type', (r, p) => p?.licenseType],
  ],
  'microsoft.compute/virtualmachinescalesets/virtualmachines': [
    ['Instance ID', (r) => r.instanceId ?? name(r.id)],
    ['Size', (r, p) => get(p, 'hardwareProfile.vmSize') ?? r.sku?.name],
    ['Latest model applied', (r, p) => yesNo(p?.latestModelApplied)],
    ['Availability zone', (r) => list(r.zones)],
  ],
  'microsoft.compute/diskencryptionsets': [
    ['Encryption type', (r, p) => p?.encryptionType],
    ['Key vault', (r, p) => name(get(p, 'activeKey.sourceVault.id'))],
    ['Automatic key rotation', (r, p) => yesNo(p?.rotationToLatestKeyVersionEnabled)],
  ],

  // ---- Networking ---------------------------------------------------------------------
  'microsoft.network/applicationsecuritygroups': [],
  'microsoft.network/natgateways': [
    ['SKU', (r) => r.sku?.name],
    ['Public IPs', (r, p) => list((p?.publicIpAddresses ?? []).map((x) => name(x.id)))],
    ['Public IP prefixes', (r, p) => list((p?.publicIpPrefixes ?? []).map((x) => name(x.id)))],
    ['Subnets', (r, p) => list((p?.subnets ?? []).map((x) => subnet(x.id)))],
    ['Idle timeout (minutes)', (r, p) => p?.idleTimeoutInMinutes],
    ['Availability zones', (r) => list(r.zones)],
  ],
  'microsoft.network/publicipprefixes': [
    ['Prefix', (r, p) => p?.ipPrefix],
    ['Prefix length', (r, p) => p?.prefixLength],
    ['IP version', (r, p) => p?.publicIPAddressVersion],
    ['Addresses in use', (r, p) => count(p?.publicIPAddresses) || undefined],
  ],
  'microsoft.network/privatelinkservices': [
    ['Alias', (r, p) => p?.alias],
    ['Load balancer front ends', (r, p) => list((p?.loadBalancerFrontendIpConfigurations ?? []).map((x) => `${String(x.id).split('/')[8]} / ${name(x.id)}`))],
    ['Subnet', (r, p) => list([...new Set((p?.ipConfigurations ?? []).map((c) => subnet(c.properties?.subnet?.id)).filter(Boolean))])],
    ['Private endpoint connections', (r, p) => count(p?.privateEndpointConnections) || undefined],
    ['Visibility', (r, p) => list(get(p, 'visibility.subscriptions'))],
    ['Auto-approval', (r, p) => list(get(p, 'autoApproval.subscriptions'))],
  ],
  'microsoft.network/privateendpoints/privatednszonegroups': [
    ['Private DNS zones', (r, p) => list((p?.privateDnsZoneConfigs ?? []).map((c) => name(c.properties?.privateDnsZoneId)))],
  ],
  'microsoft.network/privatednszones/virtualnetworklinks': [
    ['Virtual network', (r, p) => name(get(p, 'virtualNetwork.id'))],
    ['Auto-registration', (r, p) => yesNo(p?.registrationEnabled)],
    ['Link state', (r, p) => p?.virtualNetworkLinkState],
  ],
  'microsoft.network/privatednszones/a': [
    ['Addresses', (r, p) => list((p?.aRecords ?? []).map((a) => a.ipv4Address))],
    ['TTL (seconds)', (r, p) => p?.ttl],
    ['Name', (r, p) => p?.fqdn],
  ],
  'microsoft.network/dnszones': [
    ['Zone type', (r, p) => p?.zoneType],
    ['Record sets', (r, p) => p?.numberOfRecordSets],
    ['Name servers', (r, p) => list(p?.nameServers)],
  ],
  'microsoft.network/dnsresolvers': [
    ['Virtual network', (r, p) => name(get(p, 'virtualNetwork.id'))],
    ['State', (r, p) => p?.dnsResolverState],
  ],
  'microsoft.network/expressroutecircuits': [
    ['Provider', (r, p) => get(p, 'serviceProviderProperties.serviceProviderName')],
    ['Peering location', (r, p) => get(p, 'serviceProviderProperties.peeringLocation')],
    ['Bandwidth (Mbps)', (r, p) => get(p, 'serviceProviderProperties.bandwidthInMbps')],
    ['SKU', (r) => r.sku && [r.sku.tier, r.sku.family].filter(Boolean).join(' / ')],
    ['Circuit state', (r, p) => p?.circuitProvisioningState],
    ['Provider state', (r, p) => p?.serviceProviderProvisioningState],
    ['Peerings', (r, p) => list((p?.peerings ?? []).map((x) => `${x.name}${x.properties?.state ? ` (${x.properties.state})` : ''}`))],
  ],
  'microsoft.network/expressroutegateways': [
    ['Virtual hub', (r, p) => name(get(p, 'virtualHub.id'))],
    ['Connections', (r, p) => list((p?.expressRouteConnections ?? []).map((c) => c.name))],
    ['Scale units', (r, p) => { const b = get(p, 'autoScaleConfiguration.bounds'); return b && `${b.min ?? '?'} to ${b.max ?? '?'}`; }],
  ],
  'microsoft.network/virtualwans': [
    ['Type', (r, p) => p?.type],
    ['Branch-to-branch traffic', (r, p) => yesNo(p?.allowBranchToBranchTraffic)],
    ['Virtual hubs', (r, p) => list((p?.virtualHubs ?? []).map((h) => name(h.id)))],
  ],
  'microsoft.network/virtualhubs': [
    ['Address prefix', (r, p) => p?.addressPrefix],
    ['Virtual WAN', (r, p) => name(get(p, 'virtualWan.id'))],
    ['VPN gateway', (r, p) => name(get(p, 'vpnGateway.id'))],
    ['ExpressRoute gateway', (r, p) => name(get(p, 'expressRouteGateway.id'))],
    ['Azure Firewall', (r, p) => name(get(p, 'azureFirewall.id'))],
    ['Routing state', (r, p) => p?.routingState],
    ['SKU', (r, p) => p?.sku],
  ],
  'microsoft.network/virtualhubs/hubvirtualnetworkconnections': [
    ['Virtual network', (r, p) => name(get(p, 'remoteVirtualNetwork.id'))],
    ['Internet security', (r, p) => yesNo(p?.enableInternetSecurity)],
  ],
  'microsoft.network/vpngateways': [
    ['Virtual hub', (r, p) => name(get(p, 'virtualHub.id'))],
    ['Scale units', (r, p) => p?.vpnGatewayScaleUnit],
    ['Connections', (r, p) => list((p?.connections ?? []).map((c) => `${c.name} → ${name(c.properties?.remoteVpnSite?.id) ?? '?'}`))],
  ],
  'microsoft.network/vpnsites': [
    ['Site address', (r, p) => p?.ipAddress],
    ['Address space', (r, p) => list(get(p, 'addressSpace.addressPrefixes'))],
    ['Virtual WAN', (r, p) => name(get(p, 'virtualWan.id'))],
    ['Device vendor', (r, p) => get(p, 'deviceProperties.deviceVendor')],
  ],
  'microsoft.network/frontdoors': [
    ['Front-end hosts', (r, p) => list((p?.frontendEndpoints ?? []).map((f) => f.properties?.hostName).filter(Boolean))],
    ['Back-end pools', (r, p) => list((p?.backendPools ?? []).map((b) => `${b.name}: ${(b.properties?.backends ?? []).map((x) => x.address).filter(Boolean).join(', ') || 'no back ends'}`))],
    ['Routing rules', (r, p) => count(p?.routingRules) || undefined],
    ['State', (r, p) => p?.enabledState],
  ],
  'microsoft.cdn/profiles': [
    ['SKU', (r) => r.sku?.name],
    ['Front Door ID', (r, p) => p?.frontDoorId],
    ['Origin response timeout (seconds)', (r, p) => p?.originResponseTimeoutSeconds],
  ],
  'microsoft.cdn/profiles/afdendpoints': [
    ['Host name', (r, p) => p?.hostName],
    ['State', (r, p) => p?.enabledState],
  ],
  'microsoft.cdn/profiles/origingroups': [
    ['Health probe', (r, p) => { const h = p?.healthProbeSettings; return h && [h.probeProtocol, h.probePath, h.probeIntervalInSeconds && `every ${h.probeIntervalInSeconds}s`].filter(Boolean).join(' '); }],
    ['Session affinity', (r, p) => p?.sessionAffinityState],
  ],
  'microsoft.cdn/profiles/origingroups/origins': [
    ['Host name', (r, p) => p?.hostName],
    ['Azure origin', (r, p) => name(get(p, 'azureOrigin.id'))],
    ['Private link target', (r, p) => name(get(p, 'sharedPrivateLinkResource.privateLink.id'))],
    ['Priority / weight', (r, p) => (p?.priority !== undefined || p?.weight !== undefined ? `${p.priority ?? '?'} / ${p.weight ?? '?'}` : undefined)],
    ['State', (r, p) => p?.enabledState],
  ],
  'microsoft.network/trafficmanagerprofiles': [
    ['Routing method', (r, p) => p?.trafficRoutingMethod],
    ['DNS name', (r, p) => get(p, 'dnsConfig.fqdn') ?? get(p, 'dnsConfig.relativeName')],
    ['Endpoints', (r, p) => list((p?.endpoints ?? []).map((e) => `${e.name}: ${name(e.properties?.targetResourceId) ?? e.properties?.target ?? '?'}${e.properties?.endpointStatus ? ` (${e.properties.endpointStatus})` : ''}`))],
    ['Monitor', (r, p) => { const m = p?.monitorConfig; return m && [m.protocol, m.port, m.path].filter((x) => x !== undefined && x !== null).join(' '); }],
    ['Profile status', (r, p) => p?.profileStatus],
  ],

  // ---- Storage ------------------------------------------------------------------------
  'microsoft.storage/storageaccounts': [
    ['Firewall default action', (r, p) => get(p, 'networkAcls.defaultAction')],
    ['Firewall rules', (r, p) => { const a = p?.networkAcls; return a && `${count(a.ipRules) ?? 0} address rule(s), ${count(a.virtualNetworkRules) ?? 0} subnet rule(s)`; }],
    ['Shared key access', (r, p) => yesNo(p?.allowSharedKeyAccess)],
    ['Hierarchical namespace', (r, p) => yesNo(p?.isHnsEnabled)],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.storage/storageaccounts/blobservices': [
    ['Versioning', (r, p) => yesNo(p?.isVersioningEnabled)],
    ['Blob soft delete', (r, p) => { const d = p?.deleteRetentionPolicy; return d && (d.enabled ? `Yes, ${d.days ?? '?'} days` : 'No'); }],
    ['Container soft delete', (r, p) => { const d = p?.containerDeleteRetentionPolicy; return d && (d.enabled ? `Yes, ${d.days ?? '?'} days` : 'No'); }],
    ['Change feed', (r, p) => yesNo(get(p, 'changeFeed.enabled'))],
  ],
  'microsoft.storage/storageaccounts/fileservices': [
    ['Share soft delete', (r, p) => { const d = p?.shareDeleteRetentionPolicy; return d && (d.enabled ? `Yes, ${d.days ?? '?'} days` : 'No'); }],
    ['SMB versions', (r, p) => get(p, 'protocolSettings.smb.versions')],
  ],

  // ---- Databases ----------------------------------------------------------------------
  'microsoft.sql/servers': [
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.sql/servers/databases': [
    ['Elastic pool', (r, p) => name(p?.elasticPoolId)],
    ['Collation', (r, p) => p?.collation],
  ],
  'microsoft.sql/servers/elasticpools': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.tier, r.sku.capacity && `capacity ${r.sku.capacity}`].filter(Boolean).join(', ')],
    ['Max size (GB)', (r, p) => gb(p?.maxSizeBytes)],
    ['Per-database capacity', (r, p) => { const s = p?.perDatabaseSettings; return s && `${s.minCapacity ?? '?'} to ${s.maxCapacity ?? '?'}`; }],
    ['Zone redundant', (r, p) => yesNo(p?.zoneRedundant)],
    ['State', (r, p) => p?.state],
  ],
  'microsoft.sql/managedinstances': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.tier].filter(Boolean).join(' / ')],
    ['vCores', (r, p) => p?.vCores],
    ['Storage (GB)', (r, p) => p?.storageSizeInGB],
    ['License type', (r, p) => p?.licenseType],
    ['Subnet', (r, p) => subnet(p?.subnetId)],
    ['Public data endpoint', (r, p) => yesNo(p?.publicDataEndpointEnabled)],
    ['Host name', (r, p) => p?.fullyQualifiedDomainName],
    ['Zone redundant', (r, p) => yesNo(p?.zoneRedundant)],
  ],
  'microsoft.sql/managedinstances/databases': [
    ['Status', (r, p) => p?.status],
    ['Collation', (r, p) => p?.collation],
    ['Created', (r, p) => p?.creationDate],
  ],
  'microsoft.documentdb/databaseaccounts': [
    ['Virtual network filter', (r, p) => yesNo(p?.isVirtualNetworkFilterEnabled)],
    ['Address rules', (r, p) => count(p?.ipRules)],
    ['Local authentication disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.dbforpostgresql/flexibleservers': [
    ['Version', (r, p) => p?.version],
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.tier].filter(Boolean).join(' / ')],
    ['Storage (GB)', (r, p) => get(p, 'storage.storageSizeGB')],
    ['High availability', (r, p) => get(p, 'highAvailability.mode')],
    ['Public network access', (r, p) => get(p, 'network.publicNetworkAccess')],
    ['Delegated subnet', (r, p) => subnet(get(p, 'network.delegatedSubnetResourceId'))],
    ['Private DNS zone', (r, p) => name(get(p, 'network.privateDnsZoneArmResourceId'))],
    ['Backup retention (days)', (r, p) => get(p, 'backup.backupRetentionDays')],
    ['Host name', (r, p) => p?.fullyQualifiedDomainName],
    ['Replica of', (r, p) => name(p?.sourceServerResourceId)],
  ],
  'microsoft.dbformysql/flexibleservers': [
    ['Version', (r, p) => p?.version],
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.tier].filter(Boolean).join(' / ')],
    ['Storage (GB)', (r, p) => get(p, 'storage.storageSizeGB')],
    ['High availability', (r, p) => get(p, 'highAvailability.mode')],
    ['Public network access', (r, p) => get(p, 'network.publicNetworkAccess')],
    ['Delegated subnet', (r, p) => subnet(get(p, 'network.delegatedSubnetResourceId'))],
    ['Private DNS zone', (r, p) => name(get(p, 'network.privateDnsZoneResourceId'))],
    ['Backup retention (days)', (r, p) => get(p, 'backup.backupRetentionDays')],
    ['Host name', (r, p) => p?.fullyQualifiedDomainName],
    ['Replica of', (r, p) => name(p?.sourceServerResourceId)],
  ],
  'microsoft.cache/redis': [
    ['SKU', (r, p) => { const s = p?.sku; return s && [s.name, s.family && `${s.family}${s.capacity ?? ''}`].filter(Boolean).join(' '); }],
    ['Host name', (r, p) => p?.hostName],
    ['Redis version', (r, p) => p?.redisVersion],
    ['Non-TLS port', (r, p) => yesNo(p?.enableNonSslPort)],
    ['Minimum TLS', (r, p) => p?.minimumTlsVersion],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Subnet', (r, p) => subnet(p?.subnetId)],
    ['Shards', (r, p) => p?.shardCount],
  ],

  // ---- Applications -------------------------------------------------------------------
  'microsoft.web/serverfarms': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.tier].filter(Boolean).join(' / ')],
    ['Instances', (r) => r.sku?.capacity],
    ['Operating system', (r, p) => (p?.reserved === true ? 'Linux' : p?.reserved === false ? 'Windows' : undefined)],
    ['Apps', (r, p) => p?.numberOfSites],
    ['Zone redundant', (r, p) => yesNo(p?.zoneRedundant)],
    ['App Service Environment', (r, p) => name(get(p, 'hostingEnvironmentProfile.id'))],
  ],
  'microsoft.web/sites': webAppFacts(),
  'microsoft.web/sites/slots': webAppFacts(),
  'microsoft.logic/workflows': [
    ['State', (r, p) => p?.state],
    ['Integration account', (r, p) => name(get(p, 'integrationAccount.id'))],
    ['Access endpoint', (r, p) => p?.accessEndpoint],
    ['Triggers', (r, p) => list(Object.keys(get(p, 'definition.triggers') ?? {}))],
    ['Actions', (r, p) => { const n = Object.keys(get(p, 'definition.actions') ?? {}).length; return n || undefined; }],
  ],
  'microsoft.apimanagement/service': [
    ['Subnet', (r, p) => subnet(get(p, 'virtualNetworkConfiguration.subnetResourceId'))],
    ['Additional regions', (r, p) => list((p?.additionalLocations ?? []).map((l) => l.location))],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
  ],
  'microsoft.web/staticsites': [
    ['SKU', (r) => r.sku?.name],
    ['Branch', (r, p) => p?.branch],
  ],

  // ---- Containers ---------------------------------------------------------------------
  'microsoft.containerservice/managedclusters': [
    ['Kubernetes version', (r, p) => p?.kubernetesVersion],
    ['Node pools', (r, p) => list((p?.agentPoolProfiles ?? []).map((a) => `${a.name}: ${a.count ?? '?'} × ${a.vmSize ?? '?'}${a.mode ? ` (${a.mode})` : ''}`))],
    ['Node subnets', (r, p) => list([...new Set((p?.agentPoolProfiles ?? []).map((a) => subnet(a.vnetSubnetID)).filter(Boolean))])],
    ['Network plugin', (r, p) => [get(p, 'networkProfile.networkPlugin'), get(p, 'networkProfile.networkPluginMode'), get(p, 'networkProfile.networkPolicy')].filter(Boolean).join(' / ') || undefined],
    ['Private cluster', (r, p) => yesNo(get(p, 'apiServerAccessProfile.enablePrivateCluster'))],
    ['Authorized address ranges', (r, p) => list(get(p, 'apiServerAccessProfile.authorizedIPRanges'))],
    ['Node resource group', (r, p) => p?.nodeResourceGroup],
    ['Microsoft Entra integration', (r, p) => (p?.aadProfile ? (p.aadProfile.managed ? 'Managed' : 'Configured') : undefined)],
    ['Local accounts disabled', (r, p) => yesNo(p?.disableLocalAccounts)],
    ['Outbound type', (r, p) => get(p, 'networkProfile.outboundType')],
    ['SKU tier', (r) => r.sku?.tier],
  ],
  'microsoft.containerregistry/registries': [
    ['SKU', (r) => r.sku?.name],
    ['Login server', (r, p) => p?.loginServer],
    ['Admin account', (r, p) => yesNo(p?.adminUserEnabled)],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Zone redundancy', (r, p) => p?.zoneRedundancy],
    ['Anonymous pull', (r, p) => yesNo(p?.anonymousPullEnabled)],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.app/containerapps': [
    ['Environment', (r, p) => name(p?.managedEnvironmentId ?? p?.environmentId)],
    ['Ingress', (r, p) => { const i = get(p, 'configuration.ingress'); return i ? `${i.external ? 'External' : 'Internal'}${i.targetPort ? `, port ${i.targetPort}` : ''}` : 'None'; }],
    ['Host name', (r, p) => get(p, 'configuration.ingress.fqdn')],
    ['Images', (r, p) => list((get(p, 'template.containers') ?? []).map((c) => c.image).filter(Boolean))],
    ['Replicas', (r, p) => { const s = get(p, 'template.scale'); return s && `${s.minReplicas ?? 0} to ${s.maxReplicas ?? '?'}`; }],
    ['Registries', (r, p) => list((get(p, 'configuration.registries') ?? []).map((x) => x.server).filter(Boolean))],
    ['Revision mode', (r, p) => get(p, 'configuration.activeRevisionsMode')],
  ],
  'microsoft.app/managedenvironments': [
    ['Infrastructure subnet', (r, p) => subnet(get(p, 'vnetConfiguration.infrastructureSubnetId'))],
    ['Internal only', (r, p) => yesNo(get(p, 'vnetConfiguration.internal'))],
    ['Logs destination', (r, p) => get(p, 'appLogsConfiguration.destination')],
    ['Log Analytics workspace ID', (r, p) => get(p, 'appLogsConfiguration.logAnalyticsConfiguration.customerId')],
    ['Zone redundant', (r, p) => yesNo(p?.zoneRedundant)],
    ['Default domain', (r, p) => p?.defaultDomain],
    ['Static IP', (r, p) => p?.staticIp],
  ],
  'microsoft.containerinstance/containergroups': [
    ['Operating system', (r, p) => p?.osType],
    ['Containers', (r, p) => list((p?.containers ?? []).map((c) => `${c.name}: ${c.properties?.image ?? '?'}`))],
    ['IP address', (r, p) => { const a = p?.ipAddress; return a && [a.type, a.ip].filter(Boolean).join(' '); }],
    ['Subnet', (r, p) => list((p?.subnetIds ?? []).map((s) => subnet(s.id)))],
    ['Restart policy', (r, p) => p?.restartPolicy],
    ['SKU', (r, p) => p?.sku],
  ],

  // ---- Security and identity ------------------------------------------------------------
  'microsoft.keyvault/vaults': [
    ['Access policies', (r, p) => (p?.enableRbacAuthorization ? undefined : count(p?.accessPolicies))],
    ['Firewall default action', (r, p) => get(p, 'networkAcls.defaultAction')],
    ['Soft delete retention (days)', (r, p) => p?.softDeleteRetentionInDays],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.managedidentity/userassignedidentities': [
    ['Principal ID', (r, p) => p?.principalId],
    ['Client ID', (r, p) => p?.clientId],
  ],

  // ---- Monitoring -----------------------------------------------------------------------
  'microsoft.insights/components': [
    ['Application type', (r, p) => p?.Application_Type],
    ['Workspace', (r, p) => name(p?.WorkspaceResourceId)],
    ['Ingestion mode', (r, p) => p?.IngestionMode],
    ['Retention (days)', (r, p) => p?.RetentionInDays],
    ['Public ingestion', (r, p) => p?.publicNetworkAccessForIngestion],
    ['Public query', (r, p) => p?.publicNetworkAccessForQuery],
  ],
  'microsoft.operationalinsights/workspaces': [
    ['Workspace ID', (r, p) => p?.customerId],
    ['Public ingestion', (r, p) => p?.publicNetworkAccessForIngestion],
    ['Public query', (r, p) => p?.publicNetworkAccessForQuery],
  ],
  'microsoft.insights/actiongroups': [
    ['Short name', (r, p) => p?.groupShortName],
    ['Enabled', (r, p) => yesNo(p?.enabled)],
    ['Receivers', (r, p) => {
      const kinds = [['emailReceivers', 'email'], ['smsReceivers', 'SMS'], ['webhookReceivers', 'webhook'], ['azureFunctionReceivers', 'function'], ['logicAppReceivers', 'logic app'], ['automationRunbookReceivers', 'runbook'], ['armRoleReceivers', 'Azure role'], ['eventHubReceivers', 'event hub'], ['azureAppPushReceivers', 'app push'], ['itsmReceivers', 'ITSM'], ['voiceReceivers', 'voice']];
      return list(kinds.map(([key, label]) => (count(p?.[key]) ? `${count(p[key])} ${label}` : null)).filter(Boolean));
    }],
  ],
  'microsoft.insights/metricalerts': alertFacts((p) => (p?.actions ?? []).map((a) => name(a.actionGroupId))),
  'microsoft.insights/scheduledqueryrules': alertFacts((p) => (get(p, 'actions.actionGroups') ?? []).map(name)),
  'microsoft.insights/activitylogalerts': alertFacts((p) => (get(p, 'actions.actionGroups') ?? []).map((a) => name(a.actionGroupId))),
  'microsoft.insights/diagnosticsettings': [
    ['Workspace', (r, p) => name(p?.workspaceId)],
    ['Storage account', (r, p) => name(p?.storageAccountId)],
    ['Event hub', (r, p) => p?.eventHubName],
    ['Log categories', (r, p) => list((p?.logs ?? []).filter((l) => l.enabled).map((l) => l.category ?? l.categoryGroup).filter(Boolean))],
  ],
  'microsoft.insights/autoscalesettings': [
    ['Target', (r, p) => name(p?.targetResourceUri)],
    ['Enabled', (r, p) => yesNo(p?.enabled)],
    ['Profiles', (r, p) => list((p?.profiles ?? []).map((x) => `${x.name}: ${x.capacity?.minimum ?? '?'} to ${x.capacity?.maximum ?? '?'}`))],
  ],

  // ---- Governance -----------------------------------------------------------------------
  'microsoft.authorization/locks': [
    ['Level', (r, p) => p?.level],
    ['Notes', (r, p) => p?.notes],
  ],

  // ---- Integration ----------------------------------------------------------------------
  'microsoft.servicebus/namespaces': [
    ['Endpoint', (r, p) => p?.serviceBusEndpoint],
    ['Minimum TLS', (r, p) => p?.minimumTlsVersion],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.eventhub/namespaces': [
    ['Zone redundant', (r, p) => yesNo(p?.zoneRedundant)],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Local authentication disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Dedicated cluster', (r, p) => name(p?.clusterArmId)],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.eventgrid/topics': [
    ['Endpoint', (r, p) => p?.endpoint],
    ['Input schema', (r, p) => p?.inputSchema],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Local authentication disabled', (r, p) => yesNo(p?.disableLocalAuth)],
  ],
  'microsoft.eventgrid/systemtopics': [
    ['Source', (r, p) => name(p?.source)],
    ['Topic type', (r, p) => p?.topicType],
  ],
  'microsoft.eventgrid/eventsubscriptions': eventSubscriptionFacts(),
  'microsoft.eventgrid/systemtopics/eventsubscriptions': eventSubscriptionFacts(),
  'microsoft.eventgrid/topics/eventsubscriptions': eventSubscriptionFacts(),

  // ---- Analytics ------------------------------------------------------------------------
  'microsoft.datafactory/factories': [
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Source control', (r, p) => get(p, 'repoConfiguration.type')],
    ['Microsoft Purview account', (r, p) => name(get(p, 'purviewConfiguration.purviewResourceId'))],
    ['Version', (r, p) => p?.version],
  ],
  'microsoft.synapse/workspaces': [
    ['Default data lake', (r, p) => get(p, 'defaultDataLakeStorage.accountUrl')],
    ['Managed virtual network', (r, p) => p?.managedVirtualNetwork],
    ['Managed resource group', (r, p) => p?.managedResourceGroupName],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Compute subnet', (r, p) => subnet(get(p, 'virtualNetworkProfile.computeSubnetId'))],
  ],
  'microsoft.databricks/workspaces': [
    ['Pricing tier', (r) => r.sku?.name],
    ['Virtual network', (r, p) => name(get(p, 'parameters.customVirtualNetworkId.value'))],
    ['Public subnet', (r, p) => get(p, 'parameters.customPublicSubnetName.value')],
    ['Private subnet', (r, p) => get(p, 'parameters.customPrivateSubnetName.value')],
    ['No public IP', (r, p) => yesNo(get(p, 'parameters.enableNoPublicIp.value'))],
    ['Managed resource group', (r, p) => name(p?.managedResourceGroupId)],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Workspace URL', (r, p) => p?.workspaceUrl],
  ],
  'microsoft.kusto/clusters': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.capacity && `${r.sku.capacity} instance(s)`].filter(Boolean).join(', ')],
    ['State', (r, p) => p?.state],
    ['Subnet', (r, p) => subnet(get(p, 'virtualNetworkConfiguration.subnetId'))],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
  ],

  // ---- Backup and recovery ----------------------------------------------------------------
  'microsoft.dataprotection/backupvaults': [
    ['Storage redundancy', (r, p) => list((p?.storageSettings ?? []).map((s) => s.type))],
    ['Soft delete', (r, p) => get(p, 'securitySettings.softDeleteSettings.state')],
    ['Immutability', (r, p) => get(p, 'securitySettings.immutabilitySettings.state')],
  ],
  'microsoft.dataprotection/backupvaults/backupinstances': [
    ['Protected resource', (r, p) => name(get(p, 'dataSourceInfo.resourceID'))],
    ['Resource type', (r, p) => get(p, 'dataSourceInfo.datasourceType')],
    ['Policy', (r, p) => name(get(p, 'policyInfo.policyId'))],
    ['Protection state', (r, p) => p?.currentProtectionState],
  ],
  'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems': [
    ['Protected resource', (r, p) => name(p?.sourceResourceId)],
    ['Item type', (r, p) => p?.protectedItemType],
    ['Policy', (r, p) => name(p?.policyId)],
    ['Protection state', (r, p) => p?.protectionState],
    ['Last backup', (r, p) => p?.lastBackupTime],
  ],

  // ---- AI -----------------------------------------------------------------------------
  'microsoft.cognitiveservices/accounts': [
    ['Service', (r) => r.kind],
    ['SKU', (r) => r.sku?.name],
    ['Endpoint', (r, p) => p?.endpoint],
    ['Custom subdomain', (r, p) => p?.customSubDomainName],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Firewall default action', (r, p) => get(p, 'networkAcls.defaultAction')],
    ['Local authentication disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Private endpoint connections', privateEndpoints],
  ],
  'microsoft.machinelearningservices/workspaces': [
    ['Kind', (r) => r.kind],
    ['Storage account', (r, p) => name(p?.storageAccount)],
    ['Key vault', (r, p) => name(p?.keyVault)],
    ['Application Insights', (r, p) => name(p?.applicationInsights)],
    ['Container registry', (r, p) => name(p?.containerRegistry)],
    ['Hub', (r, p) => name(p?.hubResourceId)],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Managed network isolation', (r, p) => get(p, 'managedNetwork.isolationMode')],
  ],
  'microsoft.search/searchservices': [
    ['SKU', (r) => r.sku?.name],
    ['Replicas', (r, p) => p?.replicaCount],
    ['Partitions', (r, p) => p?.partitionCount],
    ['Hosting mode', (r, p) => p?.hostingMode],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
  ],

  // ---- Hybrid -----------------------------------------------------------------------------
  'microsoft.hybridcompute/machines': [
    ['Operating system type', (r, p) => p?.osType],
    ['Private link scope', (r, p) => name(p?.privateLinkScopeResourceId)],
    ['Parent cluster', (r, p) => name(p?.parentClusterResourceId)],
  ],
  'microsoft.kubernetes/connectedclusters': [
    ['Distribution', (r, p) => [p?.distribution, p?.distributionVersion].filter(Boolean).join(' ') || undefined],
    ['Kubernetes version', (r, p) => p?.kubernetesVersion],
    ['Connectivity', (r, p) => p?.connectivityStatus],
    ['Agent version', (r, p) => p?.agentVersion],
    ['Nodes', (r, p) => p?.totalNodeCount],
    ['Infrastructure', (r, p) => p?.infrastructure],
    ['Private link scope', (r, p) => name(p?.privateLinkScopeResourceId)],
  ],
  // ---- Child and instance records (discovery's -ResourceDetail) --------------------------
  // Public DNS writes TTL / ARecords / CNAMERecord, private DNS ttl / aRecords / cnameRecord: both are read.
  'microsoft.network/dnszones/a': [
    ['Addresses', (r, p) => list((p?.ARecords ?? p?.aRecords ?? []).map((a) => a?.ipv4Address).filter(Boolean))],
    ['Alias of', (r, p) => name(get(p, 'targetResource.id'))],
    ['TTL (seconds)', (r, p) => p?.TTL ?? p?.ttl],
    ['Name', (r, p) => p?.fqdn],
  ],
  'microsoft.network/dnszones/cname': [
    ['Points at', (r, p) => get(p, 'CNAMERecord.cname') ?? get(p, 'cnameRecord.cname')],
    ['Alias of', (r, p) => name(get(p, 'targetResource.id'))],
    ['TTL (seconds)', (r, p) => p?.TTL ?? p?.ttl],
    ['Name', (r, p) => p?.fqdn],
  ],
  'microsoft.network/privatednszones/cname': [
    ['Points at', (r, p) => get(p, 'cnameRecord.cname')],
    ['TTL (seconds)', (r, p) => p?.ttl],
    ['Registered automatically', (r, p) => yesNo(p?.isAutoRegistered)],
  ],
  'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces': [
    ['Private IP', (r, p) => list((p?.ipConfigurations ?? []).map((c) => c?.properties?.privateIPAddress).filter(Boolean))],
    ['Subnet', (r, p) => list((p?.ipConfigurations ?? []).map((c) => subnet(c?.properties?.subnet?.id)).filter(Boolean))],
  ],
  'microsoft.network/firewallpolicies/rulecollectiongroups': [
    ['Priority', (r, p) => p?.priority],
    ['Rule collections', (r, p) => count(p?.ruleCollections)],
    ['Rules', (r, p) => (Array.isArray(p?.ruleCollections) && p.ruleCollections.every((c) => Array.isArray(c?.rules)) ? p.ruleCollections.reduce((n, c) => n + c.rules.length, 0) : undefined)],
    ['Actions', (r, p) => list([...new Set((p?.ruleCollections ?? []).map((c) => c?.action?.type).filter(Boolean))])],
  ],
  'microsoft.recoveryservices/vaults/backuppolicies': [
    ['Backs up', (r, p) => p?.backupManagementType],
    ['Workload', (r, p) => p?.workLoadType],
  ],
  'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems': [
    ['Replicated resource', (r, p) => name(get(p, 'providerSpecificDetails.fabricObjectId'))],
    ['Protection state', (r, p) => p?.protectionState],
    ['Replication health', (r, p) => p?.replicationHealth],
    ['From', (r, p) => p?.primaryFabricFriendlyName],
    ['To', (r, p) => p?.recoveryFabricFriendlyName],
  ],
  'microsoft.web/sites/config': [
    ['Minimum TLS version', (r, p) => p?.minTlsVersion],
    ['FTP', (r, p) => p?.ftpsState],
    ['Runtime', (r, p) => p?.linuxFxVersion || p?.netFrameworkVersion],
    ['HTTP/2', (r, p) => yesNo(p?.http20Enabled)],
    ['Always on', (r, p) => yesNo(p?.alwaysOn)],
    ['Remote debugging', (r, p) => yesNo(p?.remoteDebuggingEnabled)],
    ['App settings (names)', (r, p) => list((Array.isArray(p?.appSettings) ? p.appSettings : []).map((s) => s?.name).filter(Boolean))],
  ],
  'microsoft.kubernetesconfiguration/extensions': [
    ['Extension type', (r, p) => p?.extensionType],
    ['Release train', (r, p) => p?.releaseTrain],
    ['Pinned version', (r, p) => p?.version],
  ],
  'microsoft.kubernetesconfiguration/fluxconfigurations': [
    ['Source kind', (r, p) => p?.sourceKind],
    ['Namespace', (r, p) => p?.namespace],
    ['Repository', (r, p) => get(p, 'gitRepository.url')],
  ],
  'microsoft.desktopvirtualization/hostpools/sessionhosts': [
    ['Virtual machine', (r, p) => name(p?.resourceId)],
    ['Status', (r, p) => p?.status],
    ['Allows new sessions', (r, p) => yesNo(p?.allowNewSession)],
    ['Sessions', (r, p) => p?.sessions],
    ['Agent version', (r, p) => p?.agentVersion],
  ],
  // ---- Types that were recognised only ----------------------------------------------------
  'microsoft.desktopvirtualization/hostpools': [
    ['Pool type', (r, p) => p?.hostPoolType],
    ['Load balancing', (r, p) => p?.loadBalancerType],
    ['Session limit', (r, p) => p?.maxSessionLimit],
    ['Preferred app group', (r, p) => p?.preferredAppGroupType],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
  ],
  'microsoft.cache/redisenterprise': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.capacity].filter((x) => x !== undefined && x !== null).join(' x ')],
    ['Minimum TLS version', (r, p) => p?.minimumTlsVersion],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Private endpoints', privateEndpoints],
  ],
  'microsoft.sqlvirtualmachine/sqlvirtualmachines': [
    ['Virtual machine', (r, p) => name(p?.virtualMachineResourceId)],
    ['SQL edition', (r, p) => p?.sqlImageSku],
    ['SQL image', (r, p) => p?.sqlImageOffer],
    ['License type', (r, p) => p?.sqlServerLicenseType],
  ],
  'microsoft.appconfiguration/configurationstores': [
    ['SKU', (r) => r.sku?.name],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Access keys disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Purge protection', (r, p) => yesNo(p?.enablePurgeProtection)],
    ['Soft delete retention (days)', (r, p) => p?.softDeleteRetentionInDays],
    ['Private endpoints', privateEndpoints],
  ],
  'microsoft.devices/iothubs': [
    ['SKU', (r) => r.sku && [r.sku.name, r.sku.capacity].filter((x) => x !== undefined && x !== null).join(' x ')],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Minimum TLS version', (r, p) => p?.minTlsVersion],
    ['Shared access keys disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Private endpoints', privateEndpoints],
  ],
  'microsoft.eventgrid/domains': [
    ['Input schema', (r, p) => p?.inputSchema],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Minimum TLS version', (r, p) => p?.minimumTlsVersionAllowed],
    ['Access keys disabled', (r, p) => yesNo(p?.disableLocalAuth)],
    ['Private endpoints', privateEndpoints],
  ],
  'microsoft.streamanalytics/streamingjobs': [
    ['SKU', (r, p) => r.sku?.name ?? p?.sku?.name],
    ['Job type', (r, p) => p?.jobType],
    ['Compatibility level', (r, p) => p?.compatibilityLevel],
  ],
  'microsoft.avs/privateclouds': [
    ['SKU', (r) => r.sku?.name],
    ['Management cluster hosts', (r, p) => get(p, 'managementCluster.clusterSize')],
    ['Internet access', (r, p) => p?.internet],
    ['Network block', (r, p) => p?.networkBlock],
  ],
  'microsoft.redhatopenshift/openshiftclusters': [
    ['Version', (r, p) => get(p, 'clusterProfile.version')],
    ['API server', (r, p) => get(p, 'apiserverProfile.visibility')],
    ['Control plane size', (r, p) => get(p, 'masterProfile.vmSize')],
    ['Control plane subnet', (r, p) => subnet(get(p, 'masterProfile.subnetId'))],
    ['Worker nodes', (r, p) => (Array.isArray(p?.workerProfiles) && p.workerProfiles.every((w) => typeof w?.count === 'number') ? p.workerProfiles.reduce((n, w) => n + w.count, 0) : undefined)],
  ],
  'microsoft.web/connections': [
    ['Connector', (r, p) => get(p, 'api.name')],
    ['Display name', (r, p) => p?.displayName],
    ['Status', (r, p) => list([...new Set((p?.statuses ?? []).map((s) => s?.status).filter(Boolean))])],
  ],
  'microsoft.hybridcompute/machines/licenseprofiles': [
    ['Software Assurance', (r, p) => yesNo(get(p, 'softwareAssurance.softwareAssuranceCustomer'))],
    ['Extended Security Updates license', (r, p) => name(get(p, 'esuProfile.assignedLicense'))],
    ['Product subscription', (r, p) => get(p, 'productProfile.subscriptionStatus')],
  ],
};

function webAppFacts() {
  return [
    ['Kind', (r) => r.kind],
    ['State', (r, p) => p?.state],
    ['Default host name', (r, p) => p?.defaultHostName],
    ['App Service plan', (r, p) => name(p?.serverFarmId)],
    ['Runtime', (r, p) => get(p, 'siteConfig.linuxFxVersion') || get(p, 'siteConfig.windowsFxVersion') || get(p, 'siteConfig.netFrameworkVersion')],
    ['HTTPS only', (r, p) => yesNo(p?.httpsOnly)],
    ['Minimum TLS', (r, p) => get(p, 'siteConfig.minTlsVersion')],
    ['FTP', (r, p) => get(p, 'siteConfig.ftpsState')],
    ['Public network access', (r, p) => p?.publicNetworkAccess],
    ['Virtual network integration', (r, p) => subnet(p?.virtualNetworkSubnetId)],
    ['Client certificates', (r, p) => (p?.clientCertEnabled === true ? (p.clientCertMode ?? 'Enabled') : p?.clientCertEnabled === false ? 'No' : undefined)],
    ['Managed identity', identity],
    ['Key Vault reference identity', (r, p) => (typeof p?.keyVaultReferenceIdentity === 'string' ? name(p.keyVaultReferenceIdentity) : undefined)],
    // Names only. A setting's value is never listed here, whatever it holds.
    ['App settings (names)', (r, p) => list((get(p, 'siteConfig.appSettings') ?? []).map((s) => s?.name).filter((n) => typeof n === 'string'))],
  ];
}

function alertFacts(actionGroups) {
  return [
    ['Enabled', (r, p) => yesNo(p?.enabled)],
    ['Severity', (r, p) => p?.severity],
    ['Scopes', (r, p) => list((p?.scopes ?? []).map(name))],
    ['Action groups', (r, p) => list(actionGroups(p).filter(Boolean))],
    ['Evaluation', (r, p) => (p?.evaluationFrequency ? `every ${p.evaluationFrequency}${p.windowSize ? ` over ${p.windowSize}` : ''}` : undefined)],
    ['Description', (r, p) => p?.description],
  ];
}

function eventSubscriptionFacts() {
  return [
    ['Destination type', (r, p) => get(p, 'destination.endpointType')],
    ['Destination', (r, p) => name(get(p, 'destination.properties.resourceId'))],
    ['Dead-letter storage', (r, p) => name(get(p, 'deadLetterDestination.properties.resourceId'))],
    ['Event types', (r, p) => list(get(p, 'filter.includedEventTypes'))],
    ['Schema', (r, p) => p?.eventDeliverySchema],
  ];
}

/** The fact shown under a resource's name on a diagram, for the types above. */
export const MORE_AZURE_HEADLINES = {
  'microsoft.web/sites': ['Default host name', 'Kind'],
  'microsoft.web/serverfarms': ['SKU'],
  'microsoft.containerservice/managedclusters': ['Kubernetes version'],
  'microsoft.containerregistry/registries': ['SKU'],
  'microsoft.app/containerapps': ['Ingress'],
  'microsoft.sql/managedinstances': ['vCores'],
  'microsoft.sql/servers/elasticpools': ['SKU'],
  'microsoft.dbforpostgresql/flexibleservers': ['Version'],
  'microsoft.dbformysql/flexibleservers': ['Version'],
  'microsoft.cache/redis': ['SKU'],
  'microsoft.network/expressroutecircuits': ['Bandwidth (Mbps)'],
  'microsoft.network/virtualhubs': ['Address prefix'],
  'microsoft.network/trafficmanagerprofiles': ['Routing method'],
  'microsoft.cdn/profiles': ['SKU'],
  'microsoft.cognitiveservices/accounts': ['Service'],
  'microsoft.network/natgateways': ['SKU'],
  'microsoft.insights/components': ['Application type'],
  'microsoft.kubernetes/connectedclusters': ['Distribution'],
};
