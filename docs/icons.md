# Provider icons

SpartanAtlas shows each resource with its provider's official architecture icon when you supply the icon package. The icons are not stored in this repository.

## Azure

| | |
|---|---|
| Source | [Azure architecture icons](https://learn.microsoft.com/en-us/azure/architecture/icons/) (page updated 2026-11-05) |
| Package | `Azure_Public_Service_Icons_V25.zip`, version V25 |
| Download URL | https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip |
| SHA-256 | `f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339` |
| Retrieved | 2026-12-03 |
| Terms | "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You can copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." The package also includes `Microsoft_Terms_of_Use.pdf` and `Azure_Icons_FAQ.pdf`. |

### Why the icons are not bundled

The terms allow the icons in diagrams and documentation. They do not clearly allow redistributing the package inside a software repository, so SpartanAtlas asks you to supply it. A diagram you generate embeds the icons it uses, which is the permitted use.

### Install

Either:

```bash
npm run icons:azure -- --accept-microsoft-icon-terms
```

This downloads the package to `vendor/icons/azure/` (ignored by Git) and checks its SHA-256. Run it without the flag to see the terms first.

Or download the ZIP yourself and pass it, or the folder you extracted it to, to the renderer:

```bash
node bin/spartanatlas.mjs render <inventory.json> --azure-icons <path-to-zip-or-folder>
```

`npm run doctor` reports whether the package is installed and whether its checksum matches V25.

### Mapping

`src/providers/azure/types.mjs` maps each Azure resource type to a file in the package. SpartanAtlas embeds the original SVG unchanged and only scales it to 20 by 20 pixels. A test checks that every mapped file exists in the verified package.

| Azure type | Label | Icon file |
|---|---|---|
| `microsoft.aad/domainservices` | Microsoft Entra Domain Services | `Icons/identity/10222-icon-service-Entra-Domain-Services.svg` |
| `microsoft.apimanagement/service` | API Management service | `Icons/integration/10042-icon-service-API-Management-Services.svg` |
| `microsoft.automation/automationaccounts` | Automation account | `Icons/management + governance/00022-icon-service-Automation-Accounts.svg` |
| `microsoft.azurearcdata/sqlserverinstances` | Arc-enabled SQL Server | `Icons/other/01850-icon-service-Arc-SQL-Server.svg` |
| `microsoft.azurearcdata/sqlserverinstances/databases` | Arc-enabled SQL database | `Icons/databases/10130-icon-service-SQL-Database.svg` |
| `microsoft.cognitiveservices/accounts` | Azure AI services account | `Icons/ai + machine learning/10162-icon-service-Cognitive-Services.svg` |
| `microsoft.cognitiveservices/accounts/projects` | Azure AI Foundry project | `Icons/ai + machine learning/036509415-icon-service-Foundry-Project.svg` |
| `microsoft.compute/disks` | Managed disk | `Icons/compute/10032-icon-service-Disks.svg` |
| `microsoft.compute/restorepointcollections` | Restore point collection | `Icons/compute/02818-icon-service-Restore-Points-Collections.svg` |
| `microsoft.compute/snapshots` | Disk snapshot | `Icons/compute/10026-icon-service-Disks-Snapshots.svg` |
| `microsoft.compute/sshpublickeys` | SSH public key | `Icons/other/00412-icon-service-SSH-Keys.svg` |
| `microsoft.compute/virtualmachines` | Virtual machine | `Icons/compute/10021-icon-service-Virtual-Machine.svg` |
| `microsoft.compute/virtualmachines/extensions` | Virtual machine extension | none (readable label shown) |
| `microsoft.compute/virtualmachinescalesets` | Virtual machine scale set | `Icons/compute/10034-icon-service-VM-Scale-Sets.svg` |
| `microsoft.documentdb/databaseaccounts` | Azure Cosmos DB account | `Icons/databases/10121-icon-service-Azure-Cosmos-DB.svg` |
| `microsoft.eventhub/namespaces` | Event Hubs namespace | `Icons/analytics/00039-icon-service-Event-Hubs.svg` |
| `microsoft.hybridcompute/machines` | Azure Arc machine | `Icons/management + governance/01710-icon-service-Arc-Machines.svg` |
| `microsoft.hybridcompute/machines/extensions` | Azure Arc machine extension | `Icons/general/10799-icon-service-Extensions.svg` |
| `microsoft.hybridcompute/machines/licenseprofiles` | Azure Arc license profile | none (readable label shown) |
| `microsoft.insights/datacollectionrules` | Data collection rule | `Icons/other/01857-icon-service-Data-Collection-Rules.svg` |
| `microsoft.keyvault/vaults` | Key vault | `Icons/security/10245-icon-service-Key-Vaults.svg` |
| `microsoft.maintenance/maintenanceconfigurations` | Maintenance configuration | `Icons/compute/00195-icon-service-Maintenance-Configuration.svg` |
| `microsoft.managedidentity/userassignedidentities` | Managed identity | `Icons/identity/10227-icon-service-Managed-Identities.svg` |
| `microsoft.maps/accounts` | Azure Maps account | `Icons/iot/10185-icon-service-Azure-Maps-Accounts.svg` |
| `microsoft.network/applicationgateways` | Application gateway | `Icons/networking/10076-icon-service-Application-Gateways.svg` |
| `microsoft.network/applicationgatewaywebapplicationfirewallpolicies` | Web application firewall policy | `Icons/networking/10362-icon-service-Web-Application-Firewall-Policies(WAF).svg` |
| `microsoft.network/azurefirewalls` | Azure Firewall | `Icons/networking/10084-icon-service-Firewalls.svg` |
| `microsoft.network/bastionhosts` | Azure Bastion | `Icons/networking/02422-icon-service-Bastions.svg` |
| `microsoft.network/connections` | VPN connection | `Icons/networking/10081-icon-service-Connections.svg` |
| `microsoft.network/ddosprotectionplans` | DDoS protection plan | `Icons/networking/10072-icon-service-DDoS-Protection-Plans.svg` |
| `microsoft.network/firewallpolicies` | Firewall policy | `Icons/networking/00272-icon-service-Azure-Firewall-Policy.svg` |
| `microsoft.network/loadbalancers` | Load balancer | `Icons/networking/10062-icon-service-Load-Balancers.svg` |
| `microsoft.network/localnetworkgateways` | Local network gateway | `Icons/networking/10077-icon-service-Local-Network-Gateways.svg` |
| `microsoft.network/networkinterfaces` | Network interface | `Icons/networking/10080-icon-service-Network-Interfaces.svg` |
| `microsoft.network/networksecuritygroups` | Network security group | `Icons/networking/10067-icon-service-Network-Security-Groups.svg` |
| `microsoft.network/networkwatchers` | Network watcher | `Icons/networking/10066-icon-service-Network-Watcher.svg` |
| `microsoft.network/privatednszones` | Private DNS zone | `Icons/networking/10064-icon-service-DNS-Zones.svg` |
| `microsoft.network/privateendpoints` | Private endpoint | `Icons/other/02579-icon-service-Private-Endpoints.svg` |
| `microsoft.network/publicipaddresses` | Public IP address | `Icons/networking/10069-icon-service-Public-IP-Addresses.svg` |
| `microsoft.network/routetables` | Route table | `Icons/networking/10082-icon-service-Route-Tables.svg` |
| `microsoft.network/virtualnetworkgateways` | Virtual network gateway | `Icons/networking/10063-icon-service-Virtual-Network-Gateways.svg` |
| `microsoft.network/virtualnetworks` | Virtual network | `Icons/networking/10061-icon-service-Virtual-Networks.svg` |
| `microsoft.network/virtualnetworks/subnets` | Subnet | `Icons/networking/02742-icon-service-Subnet.svg` |
| `microsoft.operationalinsights/workspaces` | Log Analytics workspace | `Icons/monitor/00009-icon-service-Log-Analytics-Workspaces.svg` |
| `microsoft.operationsmanagement/solutions` | Log Analytics solution | none (readable label shown) |
| `microsoft.powerplatform/accounts` | Power Platform account | `Icons/integration/03335-icon-service-Power-Platform.svg` |
| `microsoft.recoveryservices/vaults` | Recovery Services vault | `Icons/management + governance/00017-icon-service-Recovery-Services-Vaults.svg` |
| `microsoft.resources/resourcegroups` | Resource group | `Icons/general/10007-icon-service-Resource-Groups.svg` |
| `microsoft.servicebus/namespaces` | Service Bus namespace | `Icons/integration/10836-icon-service-Azure-Service-Bus.svg` |
| `microsoft.sql/servers` | Azure SQL logical server | `Icons/databases/10132-icon-service-SQL-Server.svg` |
| `microsoft.sql/servers/databases` | Azure SQL database | `Icons/databases/10130-icon-service-SQL-Database.svg` |
| `microsoft.storage/storageaccounts` | Storage account | `Icons/storage/10086-icon-service-Storage-Accounts.svg` |
| `microsoft.web/staticsites` | Static web app | `Icons/web/01007-icon-service-Static-Apps.svg` |

Types without an icon, such as `microsoft.compute/virtualmachines/extensions`, and types that are not in the table keep Archify's generic symbol and show a readable type label, for example "Virtual machine extension". When no package is supplied, every resource is shown this way.

### Before adding icons or releasing

1. Open the source page and check for a newer package and any change to the terms.
2. If the package changed, download it, update `AZURE_ICON_PACKAGE` in `src/providers/azure/types.mjs` and the table above with the version, SHA-256 and retrieval date, then run `npm test`.
3. Map new types to the original files. Do not recolor or redraw them.

## Other providers

Each future adapter will record the same details: official source, terms, version or checksum, retrieval date and mapping.
