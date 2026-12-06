# Azure discovery

`discovery/azure/` exports resources from Azure Resource Graph to a local JSON inventory: one resource group, one subscription, several subscriptions, every subscription the account can see, or a management group. Options add governance data (`-Governance`, `-GovernanceDetail`), child records (`-ResourceDetail`), what each resource cost (`-Cost`), the display names of the principals in role assignments (`-PrincipalNames`) and the targets applications were seen to call (`-RuntimeDependencies`). It only reads. It never changes Azure resources.

Sign-in ways, the smallest role for each option and what a refusal looks like are summarised in [Authentication and permissions](authentication.md).

## Prerequisites

| Requirement | Version tested | Why this version |
|---|---|---|
| PowerShell | 7.6.10 | Latest patch of 7.6, the current LTS release, on 4 December 2026 (released 10 November 2026). PowerShell 7.4 LTS reached end of support on 10 November 2026. |
| Az.Accounts | 5.5.5 | Latest release on the PowerShell Gallery on 3 December 2026 |
| Az.ResourceGraph | 1.3.0 | Latest release on the PowerShell Gallery on 3 December 2026 |
| Pester (tests only) | 6.2.0 | |

Sources, checked on 3 December 2026:

- [PowerShell support lifecycle](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle). 7.6 is the current LTS release, and only its latest patch is supported. On 4 December 2026 that was 7.6.10, per the [PowerShell releases](https://github.com/PowerShell/PowerShell/releases).
- [Azure PowerShell support lifecycle](https://learn.microsoft.com/powershell/azure/azureps-support-lifecycle). Only the latest minor and patch version of the current Az major version is supported, so update the modules before a live run.

The script needs at least Az.Accounts 5.0.0 and Az.ResourceGraph 1.0.0, and PowerShell 7.4 or later. Use a supported release.

```powershell
Install-PSResource Az.Accounts, Az.ResourceGraph -Scope CurrentUser
```

You rarely need to run this yourself: if either module is missing or older than the minimum (Az.Accounts 5.0.0, Az.ResourceGraph 1.0.0), `npm run signin` and `npm run discover` ask, then install it from the PowerShell Gallery for your account only, with no administrator rights, on Windows, macOS and Linux. `SPARTANATLAS_YES=1` installs without asking.

What that install does, exactly:

- **Only when you say so.** It happens after you answer the question, or when you set `SPARTANATLAS_YES=1` yourself. With no answer at all (an unattended run with the input closed) nothing is installed and the run stops with the command to use.
- **Only when needed.** If both modules already meet the minimum, nothing is installed or updated, ever.
- **From where.** The repository registered on your machine as `PSGallery` (by default the PowerShell Gallery, `https://www.powershellgallery.com`), named explicitly, into your user profile. `-TrustRepository` only skips PowerShell's "untrusted repository" question for that one install; it does not change your repository settings.
- **Which version.** The newest at or above the minimum, not a fixed one, because Microsoft supports only the newest Az release. After the install the version on disk is checked again before anything is loaded.
- **If you need a fixed version** (a reviewed or mirrored one), install it yourself first, for example `Install-PSResource Az.Accounts -Version 5.5.5 -Repository PSGallery -Scope CurrentUser`. SpartanAtlas then uses it and installs nothing. SpartanAtlas does not check the publisher's signature of a module; PowerShell and the Gallery do what they do for any module you install.

`npm run signin`, `npm run discover` and `npm run test:pwsh` start `pwsh` from your PATH. If PowerShell is installed somewhere else, set `SPARTANATLAS_PWSH` to the full path of `pwsh`. If it cannot be started, they stop with exit code 127 and print the install command for your OS.

### Linux, macOS and Windows

Discovery runs the same on all three. The differences:

- **Install PowerShell 7.6.** Windows: `winget install --id Microsoft.PowerShell --source winget` (Windows PowerShell 5.1 is not enough). macOS: `brew install --cask powershell`. Linux: [Microsoft's package for your distribution](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux).
- **Sign-in.** On Windows, `npm run signin` uses the Windows sign-in window (the Web Account Manager broker, Microsoft's default), which can open behind the terminal. On macOS and on a Linux desktop, a browser opens. Over SSH on any OS, and on Linux without a display, you enter a code at https://microsoft.com/devicelogin. On Linux and macOS both scripts turn the broker off for their own process, because Az.Accounts does not ship its native library there.
- **Options through npm.** `npm run discover -- -Full` works in bash, zsh, cmd.exe and PowerShell 7 (npm 10 or later). Without `--`, npm keeps the option and discovery never sees it.
- **The `-Full` report** runs `bin/spartanatlas.mjs` with the same Node that started `npm run discover`, from the repository folder, so it works when Node is in a folder with spaces such as `C:\Program Files\nodejs`.
- **Inventory names** contain only lowercase ASCII letters, digits and hyphens, so a subscription name with `: ? * < > | " \ /` still gives a valid Windows file name.

See [Linux, macOS and Windows](platforms.md) for every prerequisite, browser discovery for PDF reports and the CI matrix.

## Check that you are ready

```bash
npm run doctor
```

Besides the renderer, it reports the PowerShell version, the installed Az.Accounts and Az.ResourceGraph versions, and whether an Azure sign-in is saved. It reads only your machine and never prints the account, tenant or subscription. Discovery is optional for rendering, so these lines are information or warnings, never failures.

Before a live run, confirm:

1. `npm run doctor` shows PowerShell 7.6 on its latest patch, Az.Accounts and Az.ResourceGraph at their latest versions, and a saved sign-in (after `npm run signin`).
2. You have permission to read the subscription, and you have chosen one resource group to start with.
3. The account has the **Reader** role on that scope.
4. The output path is under `inventories/`, which Git ignores.

## Permissions

The signed-in account needs the built-in **Reader** role on what it reads: the resource group, the subscriptions, or the management group. Reader is enough for Azure Resource Graph, including Advisor, policy states and role assignments. Defender for Cloud assessments are readable with Reader or Security Reader. Nothing needs a write permission. See [Security and governance](security-and-governance.md#permissions).

`-ResourceDetail` needs nothing more than Reader: it reads other tables of the same Azure Resource Graph, with the same permission model.

Three options need more than Reader, and all are off unless you ask:

| Option | Needs | Why |
|---|---|---|
| `-Cost` | **Cost Management Reader** on each subscription. With an Enterprise Agreement, the enrollment administrator must also have turned on "AO view charges". Microsoft's [role table](https://learn.microsoft.com/azure/cost-management-billing/costs/understand-work-scopes) also lists Reader as able to read cost; ask for Cost Management Reader if Reader is refused | Cost is read with the Cost Management query API |
| `-PrincipalNames` | Permission to read the directory: Microsoft Graph `Directory.Read.All`. A member user of the directory can usually read names; a guest or a service principal often cannot until it is given a directory role such as Directory Readers | Names come from Microsoft Entra ID through Microsoft Graph, not from Azure Resource Manager |
| `-RuntimeDependencies` | **Log Analytics Reader** on each Log Analytics workspace (the action `Microsoft.OperationalInsights/workspaces/query/read`). Reader or Monitoring Reader on the workspace usually includes it | The data is in the workspace's logs, which Resource Graph does not hold |

If one is refused, the inventory is still written: `sections.cost`, `sections.principals` or `sections.runtime` says `denied`, and role assignments keep their object IDs.

Azure Resource Graph leaves out resources the account cannot read and does not report an error. An empty or partial inventory can therefore mean missing access. Discovery warns when the result is empty.

## Run it

Sign in once, from the repository root, in your own terminal:

```bash
npm run signin
```

It asks for your Azure username (for example `name@company.com`) and signs you in through Microsoft's sign-in page, which handles your password and multifactor prompts. The script never sees your password. On a desktop, a browser opens with your username filled in. Without a desktop session (for example over SSH), or with `npm run signin -- -DeviceCode` (the same switch is also accepted as `-UseDeviceAuthentication`), you enter a code at https://microsoft.com/devicelogin instead. Add `-Tenant <tenant-id-or-domain>` if your account belongs to more than one directory.

After you sign in, it lists the enabled subscriptions the account can see, by name, and asks which one to map. If there is only one, it is selected for you. The choice is saved as your current Az context.

Then:

```bash
npm run discover
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

By default, `npm run discover` reads every resource group in the subscription you chose at sign-in and prints the subscription's name. To read one resource group only, add `-ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus`: the resource group's fully qualified ID, shown in the Azure portal under the group's **Properties** as **Resource ID**. Rendering an inventory with several resource groups writes one diagram per group and an index page (see the README). To read a different one without signing in again, add `-SubscriptionId <subscription-id>`. If you sign in with `Connect-AzAccount` yourself, the subscription selected in that session is used the same way.

`npm run signin` and `npm run discover` run `discovery/azure/Connect-SpartanAtlasAzure.ps1` and `discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1`, which you can also run directly with `pwsh`.

- `-SubscriptionId` is optional and takes one ID or several separated by commas. Without it, discovery reads the one subscription selected at sign-in.
- `-AllSubscriptions` reads every enabled subscription the signed-in account can see in the signed-in tenant. It is never the default.
- `-ManagementGroupId <name>` reads every subscription under a management group, through Resource Graph's management group scope.
- `-Tag name=value` narrows the read to resources with those tags. Several, separated by commas, must all match; `name=` means the tag exists. Tag names match exactly as written; values ignore case. Characters that could change the query (quotes, backslash, pipe, backtick, control characters) are refused.
- `-ResourceType Microsoft.Compute/virtualMachines,Microsoft.Network/virtualNetworks` narrows the read to those resource types. Any type is accepted, including ones SpartanAtlas draws no special shape for; it only has to be written like a type (a namespace, a slash, a name; letters, digits, dot, hyphen and underscore). Anything else is refused before a query is sent.
- `-Location westus2,northeurope` narrows the read to those regions. Use the short name; `West US 2` is accepted and read as `westus2`. Only letters and digits are allowed.
- `-Profile path.json` reads these options from a JSON file, so the same selection can be run again. See [Profiles](#profiles).
- `-NoProgress` turns off the progress display. In a terminal discovery shows a progress bar; when the output goes to a file or a log it prints one plain line per part and per page (`  ... Resources: page 3, 2400 rows so far`). Progress never shows resource names.
- `-Governance` also reads Advisor recommendations, policy compliance, Defender for Cloud assessments and role assignments. A part Azure refuses or does not offer is noted in the inventory and the rest is still written.
- `-GovernanceDetail` reads everything `-Governance` reads and, in addition: policy assignments, the policy definitions and initiatives they use, policy exemptions, the Defender for Cloud secure score and plans as they are set now, the role definitions that assignments use (name, built-in or custom, how many actions, whether any is a wildcard), and management locks. It is read-only: no plan, policy, role or lock is changed. Reader is enough; Defender for Cloud data also needs Reader or Security Reader on the subscription.
- `-ResourceDetail` also reads the child and instance records that Azure keeps in other Resource Graph tables and adds them to the resources: virtual machine scale set instances, DNS record sets, backup and replication items, firewall policy rule collection groups and more. Reader is enough. It is not part of `-Full`, which only adds the details report. See [Resource detail](#resource-detail).
- `-RuntimeDependencies` also reads which targets your applications called, from Application Insights data in the Log Analytics workspaces that are read: counts and names only. See [Runtime dependencies](#runtime-dependencies).
- `-PrincipalNames`, together with `-Governance`, also reads the display name of each user, group and application that the role assignments name. The name of a person is personal data, so this is off by default. Only the object ID, the display name and the kind (User, Group, ServicePrincipal, ManagedIdentity) are kept; sign-in names and e-mail addresses are not.
- `-Cost` also reads the actual cost of each resource, per service, from Azure Cost Management, one subscription at a time. `-CostPeriod` chooses the period: `LastMonth` (default, the last full calendar month), `MonthToDate`, or `Last30Days` (the 30 full days that ended yesterday). Days are counted in UTC. `-CostType Amortized` reads amortized cost (reservations and savings plans spread over the time they cover) instead of actual cost. `-CostHistoryMonths <n>` (0 to 12, default 0) adds each subscription's total for the `n` full calendar months before the current one. See [Cost](#cost).
- `-AllSubscriptions`, `-SubscriptionId` and `-ManagementGroupId` cannot be combined, and `-ResourceGroupId` works with one subscription only.
- `-ResourceGroupId` is optional and narrows the query to one group. It takes the fully qualified ID, for example `/subscriptions/{subscriptionId}/resourceGroups/rg-production-westus`; the subscription is read from the ID, and a bare name is refused. Without it, every resource group in the subscription is read. If you also give `-SubscriptionId`, it must match the ID's subscription.
- `-Full` also writes a report of every resource read, with its key facts, links and all properties, to `out/reports/` as PDF and HTML. Secret values are never included: see the README's "Full report as a PDF".
- `-OutFile` is optional. The default is `inventories/<subscription>-<yyyyMMdd-HHmm>.json`, with `-<resource-group>` added after the subscription name when you give one. Names are reduced to lowercase letters, digits and hyphens. An existing file is not replaced unless you add `-Force`.

Run it from the repository root, as shown. The command prints the number of resources, the output path and the render command to run next. It never prints resource details.

The script runs in a new `pwsh` process. It uses the sign-in that `Connect-AzAccount` saved, which works while Az context autosave is on (the default). If you turned autosave off, run `Connect-AzAccount` and the script in the same PowerShell session.

## What it queries

```kusto
Resources
| where subscriptionId =~ '<subscription-id>'
| where resourceGroup =~ '<resource-group>'      // only with -ResourceGroupId
| project id, name, type, location, resourceGroup, subscriptionId, kind, sku, tags, identity, zones, managedBy, properties
| order by id asc
```

With several subscriptions the same query runs over all of them, or with `-Subscription` replaced by the management group scope. `-Tag` adds one `where tags['name'] =~ 'value'` line per tag. `-ResourceType` adds `| where type in~ ('...', '...')` and `-Location` adds `| where location in~ ('...')`. With any of the three, governance records and cost rows are kept only for the resources that were read.

The other read-only queries:

| Table | When | For |
|---|---|---|
| `resourcecontainers` | Always | Management groups, subscriptions and resource groups, including empty ones |
| `advisorresources` | `-Governance` | Advisor recommendations |
| `policyresources` | `-Governance` | Non-compliant policy states and counts of every state |
| `securityresources` | `-Governance` | Unhealthy Defender for Cloud assessments and counts by status |
| `authorizationresources` | `-Governance` | Role assignments and the names of their roles |
| `policyresources` | `-GovernanceDetail` | Policy assignments (`microsoft.authorization/policyassignments`), the definitions and initiatives they name (`policydefinitions`, `policysetdefinitions`, asked for by ID), and exemptions (`policyexemptions`) |
| `securityresources` | `-GovernanceDetail` | Secure score (`microsoft.security/securescores`) and Defender for Cloud plans (`microsoft.security/pricings`) |
| `authorizationresources` | `-GovernanceDetail` | The permissions of the role definitions that assignments name, asked for by role GUID |
| `computeresources`, `dnsresources`, `networkresources`, `recoveryservicesresources`, `appserviceresources`, `kubernetesconfigurationresources`, `desktopvirtualizationresources` | `-ResourceDetail` | Child and instance records, one query per table. See [Resource detail](#resource-detail) |

Management locks are not in any Resource Graph table (Microsoft's [list of tables and types](https://learn.microsoft.com/azure/governance/resource-graph/reference/supported-tables-resources) has no `microsoft.authorization/locks`), so with `-GovernanceDetail` they are read from Azure Resource Manager: `GET /subscriptions/{id}/providers/Microsoft.Authorization/locks?api-version=2016-09-01`, once per subscription, through `Invoke-AzRestMethod`. IDs that are put into a query (policy definition IDs, role GUIDs) are checked against a strict pattern first; one that does not match is left out and counted in the section message.

A throttled request (HTTP 429) is retried after 5, 15 and 30 seconds, then reported.

Results are read 1,000 rows per page. Discovery follows the skip token until there are no pages left. Subnets have no rows of their own in the `Resources` table. They are read from each virtual network's `properties.subnets`.

## Profiles

A profile is a JSON object whose keys are discovery options, without the hyphen:

```json
{
  "description": "Production, weekly",
  "ManagementGroupId": "mg-platform",
  "Tag": ["env=prod"],
  "Location": ["westus2", "northeurope"],
  "Governance": true,
  "Cost": true,
  "CostPeriod": "LastMonth"
}
```

```bash
npm run discover -- -Profile profiles/production.json
npm run discover -- -Profile profiles/production.json -CostPeriod MonthToDate   # the command line wins
```

- Allowed keys: `SubscriptionId`, `AllSubscriptions`, `ManagementGroupId`, `ResourceGroupId`, `Tag`, `ResourceType`, `Location`, `Governance`, `GovernanceDetail`, `PrincipalNames`, `Cost`, `CostPeriod`, `CostType`, `CostHistoryMonths`, `ResourceDetail`, `RuntimeDependencies`, `RuntimeDependencyDays`, `OutFile`, `Full`, `NoProgress`, and `description`, which is ignored. Letter case does not matter.
- Switches take `true` or `false`; lists take a text or a list of texts; `CostHistoryMonths` and `RuntimeDependencyDays` take a whole number. A wrong kind of value, an unknown key, or a value the option does not accept stops discovery before anything is read.
- A profile cannot make discovery replace a file or write outside the current folder: the key `Force` is refused, and `OutFile` in a profile must be a relative path below the folder discovery is run from, with no `..`. Give `-Force`, or an `-OutFile` elsewhere, on the command line.
- An option given on the command line wins over the same option in the profile. Discovery prints which options it took from the file.
- A profile never holds credentials or sign-in details. A key whose name looks like one (`secret`, `password`, `token`, `key`, `certificate`, `thumbprint`, `credential`, `tenant`, `applicationId`, `clientId`, `userName`, `account`) is refused, and its value is not repeated in the message. Sign in separately with `npm run signin`.
- A profile is not a secret, but it names your subscriptions and management groups. Keep it out of public repositories.

## Cost

`-Cost` sends one request per subscription in scope:

```
POST /subscriptions/{subscriptionId}/providers/Microsoft.CostManagement/query?api-version=2026-06-01
```

It is a `POST` because that is how Azure takes a query; it reads cost and changes nothing. It does not turn on Cost Management, create an export, or cost money. The body asks for `ActualCost`, the period, no daily split, and the sum of `PreTaxCost` grouped by `ResourceId` and `ServiceName` (a query may group by at most two columns). The request is made with `Invoke-AzRestMethod` from Az.Accounts, so no other module is needed.

- **Per subscription.** With several subscriptions, `-AllSubscriptions` or a management group, each subscription found in scope is asked on its own. One that fails does not lose the others: the inventory keeps what was read and `sections.cost.message` says, for example, "Cost was read for 3 of 4 subscriptions. 1 denied: ...".
- **One resource group.** With `-ResourceGroupId`, cost is asked at the resource group scope (`POST /subscriptions/{id}/resourceGroups/{name}/providers/Microsoft.CostManagement/query`), so Cost Management Reader on that resource group is enough and nothing is asked about the rest of the subscription. Each total is then the resource group's: the record says `"scope": "resourceGroup"` with the group's name, and the message says so. The monthly history is asked at the same scope.
- **Narrowed by tag, type or region.** With `-Tag`, `-ResourceType` or `-Location`, cost is still read for the whole subscription (or the whole resource group), and only the rows for resources that were read are kept. Each total stays the total of the whole scope. The message says so.
- **Pages.** Discovery follows `nextLink` until the last page, always back to Azure Resource Manager and only to the same subscription's cost query. If a later page fails, the subscription is left out rather than recorded with part of its cost.
- **Throttling.** Cost Management allows a limited number of queries for the whole directory (Microsoft documents 12 query units per 10 seconds, 60 per minute and 600 per hour). On HTTP 429 or 503 discovery waits the number of seconds Azure gives in `x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after` (or any other `...-retry-after` header, or `Retry-After`), and 5, 15 and 30 seconds when there is none. It retries at most three times, never waits when asked for more than 60 seconds, and after a subscription is given up as throttled it does not ask the remaining ones.
- **Unsupported subscriptions.** Cost Management does not cover every offer (for example sponsorship, student and classic CSP offers; see [Understand Cost Management data](https://learn.microsoft.com/azure/cost-management-billing/costs/understand-cost-mgt-data)). Such a subscription is reported as `unavailable`, never as zero.
- **Freshness.** Microsoft says cost is usually available within 8 to 24 hours (up to 72 hours for pay-as-you-go), so `MonthToDate` and `Last30Days` can miss the most recent days. `LastMonth` can still change for a few days after the month ends.
- **Monthly history.** `-CostHistoryMonths <n>` sends one more small request per subscription and month: the same query for exactly that month, with no grouping, so the answer is one total per currency. Microsoft counts one query unit per month of data asked, so 12 months for one subscription is 12 units, which is the documented limit for 10 seconds. Discovery does not hurry: it sends the requests one after another, waits as Azure asks when throttled (same bounds as above), stops asking a subscription after its first failure, and stops altogether once throttling does not clear. The months already read are kept and `sections.costHistory` says how many are missing. Only subscriptions whose cost for the period was read are asked.
- **What is kept.** The resource ID, the service name, the amount (rounded to four decimals) and the currency. No invoice, price sheet, tag or meter detail is read.

## Resource detail

`-ResourceDetail` adds records that the `Resources` table of Azure Resource Graph does not return. It is off by default, because on a large estate it can add many records (every DNS record set, every scale set instance).

```powershell
npm run discover -- -ResourceDetail
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus -ResourceDetail
```

- **What it reads.** Seven more tables of Azure Resource Graph, each with one read-only query, all on Microsoft's [list of tables and resource types](https://learn.microsoft.com/azure/governance/resource-graph/reference/supported-tables-resources): `computeresources` (scale set instances, their network interfaces and public IP addresses), `dnsresources` (record sets of public and private zones, forwarding rules), `networkresources` (firewall policy rule collection groups, network manager configurations and groups, network security perimeter profiles, rules and associations), `recoveryservicesresources` (protection containers, protected items, backup instances, replicated items, backup and replication policies, recovery plans), `appserviceresources` (site and slot configuration), `kubernetesconfigurationresources` (cluster extensions, Flux configurations) and `desktopvirtualizationresources` (session hosts). The exact types are in [inventory-format.md](inventory-format.md#resource-detail--resourcedetail).
- **What it leaves out of those tables.** Jobs, alerts, deleted and protectable items, snapshots, goal states, packet captures, and the computed "effective" rule records: they are history, health or derived data, not configuration.
- **Tables it does not read.** Change tables (`resourcechanges` and the like), health, service health, Advisor, patch assessment and maintenance tables are history or findings; `-Governance` covers findings. Quota, spot price, gallery catalog and migration assessment tables are not about what is deployed.
- **Permission.** Reader on the scope. No other role, no resource provider registration, no paid feature.
- **Same selection.** The scope is the same as for the resources. With `-ResourceGroupId` each query asks only for that resource group. With `-Tag`, `-ResourceType` or `-Location` a record is kept only when it is below a resource that was read.
- **Secrets.** Microsoft says Resource Graph scrubs personal information from its tables, but does not list which setting values it leaves out. So SpartanAtlas does not rely on it: properties that Azure defines as places for secrets (`appSettings`, `connectionStrings`, `protectedSettings` and so on) and values named as passwords, keys or tokens are removed before the file is written.
- **When a table cannot be read.** The others are still read. The console line and `sections.resourceDetail` name the table and the reason, and the inventory is marked incomplete. A table that this cloud does not have is noted as unavailable and is not a failure.
- **Throttling and size.** Each table is read page by page with the same retry as the resources. Seven more queries are added per run (more with many subscriptions, which are read in batches).

### What is not read, and why

Some child settings are in no Resource Graph table. Reading them would take one Azure Resource Manager request per resource, which is slow on a large estate, is throttled per subscription, and for some needs more than Reader. SpartanAtlas does not make those requests, and does not show these as absent: it has no data about them.

| Not read | Why |
|---|---|
| Diagnostic settings (`microsoft.insights/diagnosticsettings`) | Not in Resource Graph; one request per resource |
| Blob, file, queue and table service settings of a storage account (`.../blobservices/default` and the like: soft delete, versioning, CORS) | Not in Resource Graph; one request per account and service |
| Effective routes and effective network security rules of a network interface | Computed on request by Azure for a running machine; needs an action Reader does not have, and starts a long-running operation |
| Private DNS zone groups of a private endpoint (`.../privateendpoints/privatednszonegroups`) | Not in Resource Graph as its own record. The DNS configuration Azure reports on the private endpoint and its network interface is in `resources` |
| Hub virtual network connections of a virtual hub (`.../virtualhubs/hubvirtualnetworkconnections`) | Not in Resource Graph as its own record |
| Front Door and CDN origin groups, origins and routes (`microsoft.cdn/profiles/origingroups` and the like) | Not in Resource Graph; only profiles and endpoints are, in `resources` |
| AKS agent pools as their own records, virtual network peerings, subnets, route table routes, network security rules | Not their own records in Resource Graph, but present inside the parent's `properties` in `resources` |
| Key Vault secrets, keys and certificates | Never read |

## Runtime dependencies

`-RuntimeDependencies` adds what the applications were seen to call. It is off by default.

```bash
npm run discover -- -RuntimeDependencies
npm run discover -- -RuntimeDependencies -RuntimeDependencyDays 7
```

What it does:

- It looks at the Log Analytics workspaces among the resources that this run read, and nowhere else. With no workspace in scope it asks nothing and records `unavailable`.
- For each workspace it sends one query to the Log Analytics query API, `POST {log analytics endpoint}/v1/workspaces/{workspace id}/query`, through `Invoke-AzRestMethod`. It is a read; a query cannot change or delete log data.
- The query is fixed. Nothing from the command line or from Azure is put into it:

```kusto
AppDependencies
| where isnotempty(Target)
| summarize calls = sum(ItemCount) by source = tolower(_ResourceId), target = Target, type = DependencyType
| top 1000 by calls desc
```

- It returns, for each Application Insights component, target and kind of dependency, how many calls were recorded in the period. The columns that hold the request URL, the SQL text, the operation, the user, the session or the client address are never asked for, so they never leave Azure. A target is cut down to a host or server name before it is written.

Limits, so a run stays small: one day by default and at most 30; at most 20 workspaces in a run; at most 1000 rows from each; throttling is retried at most three times and then no further workspace is asked. Log Analytics itself stops a query after three minutes.

Cost: `AppDependencies` is an Analytics-plan table. Microsoft's table reference lists it as not supporting the Basic or Auxiliary plans, which are the plans whose queries are charged for the data they scan. Discovery turns nothing on, creates nothing and changes no setting.

What it does not tell you: only applications that send Application Insights telemetry to a workspace in scope appear, and sampling can hide rare calls. A dependency that is not listed has not been shown to be absent. `source` is the Application Insights component, not the compute resource the application runs on, and `target` is a name that is not matched to an Azure resource.

A workspace that has never received Application Insights data has no `AppDependencies` table; it is counted as having no calls, not as a failure.

## Principal names

`-Governance -PrincipalNames` sends the distinct principal IDs found in the role assignments to Microsoft Graph, at most 1,000 per request:

```
POST https://graph.microsoft.com/v1.0/directoryObjects/getByIds
{ "ids": ["..."], "types": ["user", "group", "servicePrincipal"] }
```

It is a read; nothing in the directory changes. The request is made with `Invoke-AzRestMethod`, which obtains a Microsoft Graph token from the same sign-in. In Azure Government and Azure China the Microsoft Graph address of that cloud is used.

Graph returns more than a name. Discovery keeps the object ID, the display name and the kind, and discards everything else before anything is written: no sign-in name (`userPrincipalName`), no e-mail address, no phone number, no application ID.

A display name can be the name of a person. That is personal data, which is why names are read only when you ask, and why an inventory written with `-PrincipalNames` should be shared more carefully than one without. If Graph refuses (`denied`) or cannot be reached (`unavailable`), discovery continues and role assignments show object IDs only.

## Ways to sign in

`Connect-SpartanAtlasAzure.ps1` (`npm run signin`) signs in one of five ways. Use one at a time. Whichever you use, the identity needs only the **Reader** role on what it maps, plus what `-Cost` or `-PrincipalNames` need if you use them.

| Way | Command | Prompts | Holds a secret | Use it when |
|---|---|---|---|---|
| Browser (default) | `npm run signin` | Yes | No | You are at your own machine |
| Device code | `npm run signin -- -DeviceCode` | Yes, a code to enter at `https://microsoft.com/devicelogin` on any device | No | The machine has no browser (SSH, a container). Chosen automatically over SSH or on Linux without a display. Some organizations block device code sign-in with Conditional Access; use another way then |
| Managed identity | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentity [-ManagedIdentityClientId <client-id>] [-SubscriptionId <id>]` | No | No | Discovery runs on an Azure resource that has a managed identity: a virtual machine, Azure Automation, Container Apps. Without the client ID the system-assigned identity is used; with it, that user-assigned identity. It does not work anywhere else |
| Existing session | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -UseExistingSession [-SubscriptionId <id>]` | No | No | This PowerShell is already signed in (`Connect-AzAccount`, or a pipeline step that signs in first). Nothing is signed in; the script only checks that a session exists and, with `-SubscriptionId`, selects the subscription. An expired session is reported by discovery when Azure is first asked |
| Service principal | see below | No | A certificate, or a client secret in an environment variable | Unattended runs outside Azure |

For an unattended run inside Azure prefer a managed identity: there is no secret to store or rotate. The managed identity, existing session and service principal ways print the subscription name only, never the account, client ID or tenant, and a failed sign-in keeps only Microsoft's `AADSTS` error code from Azure's message.

## Service principal sign-in

For unattended runs, sign in as a service principal that holds only the Reader role:

```bash
# certificate in the current user's store (recommended)
pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <app-id> -Tenant <tenant-id-or-domain> -CertificateThumbprint <thumbprint>

# or a client secret, taken only from this environment variable
SPARTANATLAS_CLIENT_SECRET='...' pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <app-id> -Tenant <tenant-id-or-domain> -SubscriptionId <subscription-id>
```

It never prompts. The secret is never a parameter, so it does not appear in the process list or shell history; it is never printed, logged or written to an inventory, and the variable is removed from the script's process after use. Clear it in your own shell or scheduler as well. Sign-in errors show Microsoft's `AADSTS` code without the application or tenant. As with interactive sign-in, Az PowerShell keeps the session in its own store so that `npm run discover` can use it, and with a client secret that store can hold the secret. SpartanAtlas does not control Az's store: use a certificate where you can, and run `Disconnect-AzAccount` to remove the session.

## Scheduled discovery

SpartanAtlas has no background service. To keep a history, run discovery from your own scheduler with a service principal, then compare any two files with [`diff`](intelligence.md#compare-two-inventories):

```bash
# cron, every Monday at 06:00 (Linux, macOS)
0 6 * * 1 cd "$HOME/SpartanAtlas" && pwsh -NoProfile -File discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <app-id> -Tenant <tenant> -CertificateThumbprint <thumbprint> && pwsh -NoProfile -File discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -AllSubscriptions -Governance
```

On Windows, create a Task Scheduler task that runs the same two `pwsh` commands. Each run writes a new dated file in `inventories/`. Prefer a certificate; if you use a secret, give it to the task through the scheduler's own secret store, not a script file.

## Endpoints contacted

| Endpoint | When |
|---|---|
| Microsoft Entra ID (`login.microsoftonline.com`) | During `Connect-AzAccount` and token refresh, run by Az.Accounts |
| Azure Resource Manager (`management.azure.com`) | The Resource Graph query: `POST /providers/Microsoft.ResourceGraph/resources` |
| Azure Resource Manager (`management.azure.com`) | Only with `-GovernanceDetail`: `GET /subscriptions/{id}/providers/Microsoft.Authorization/locks` |
| Azure Resource Manager (`management.azure.com`) | Only with `-Cost`: `POST /subscriptions/{id}/providers/Microsoft.CostManagement/query`, or `/subscriptions/{id}/resourceGroups/{name}/providers/Microsoft.CostManagement/query` with `-ResourceGroupId` |
| Microsoft Graph (`graph.microsoft.com`) | Only with `-PrincipalNames`: `POST /v1.0/directoryObjects/getByIds` |
| Log Analytics query API (`api.loganalytics.azure.com`, or the address Az.Accounts holds for the signed-in cloud, for example `api.loganalytics.io`) | Only with `-RuntimeDependencies`: `POST /v1/workspaces/{workspace id}/query` |

The `POST` requests only read; they are queries. In Azure Government and Azure China the matching addresses of that cloud are used.

Discovery and sign-in run `Update-AzConfig -EnableDataCollection $false -Scope Process`, so Az PowerShell data collection is off for their own process. Your saved Az settings do not change. If the setting cannot be applied, the script prints a warning instead of carrying on silently. Before 5 December 2026 the scripts passed `-CollectTelemetry`, a parameter `Update-AzConfig` does not have, so the setting was not applied and Az PowerShell's own default was in effect for those runs. The renderer contacts nothing.

## What goes in the inventory

The inventory holds each resource's `id`, `name`, `type`, `location`, `resourceGroup`, `subscriptionId`, `kind`, `sku`, `tags`, `identity` (type and principal IDs, never credentials), `zones`, `managedBy` and `properties`. It also records the scope (subscription IDs and display names, the management group, resource group and tags if you chose them), the management groups, subscriptions and resource groups in scope, with `-Governance` the four governance lists, what was read and what was not, retrieval time, PowerShell and module versions, and page count. It never records the tenant, account name or tokens. Role assignments hold principal IDs and types, not names; with `-PrincipalNames` the display name and kind of each principal are added, and nothing else about it. With `-Cost` it holds the cost of each resource and service and each subscription's total for the period. The full layout is in [inventory-format.md](inventory-format.md).

Resource properties can include names, IP addresses and tags. Treat an inventory as private, and keep it out of public issues, logs and agent memory. `inventories/` and `*.inventory.json` are ignored by Git.

## Errors and empty results

| Situation | Message starts with | Exit |
|---|---|---|
| No Azure session | `SpartanAtlas: no Azure session. Run npm run signin` | Terminating error |
| Signed in, but no subscription selected | `SpartanAtlas: no subscription is selected` | Terminating error |
| Account sees no enabled subscription (at sign-in) | `SpartanAtlas: signed in as ..., but this account cannot see any enabled subscription` | Terminating error |
| Access denied (403, `AuthorizationFailed`) | `SpartanAtlas: Azure denied read access to ... Ask for the Reader role` | Error ID `SpartanAtlas.Discovery.permission` |
| Expired session | `SpartanAtlas: the Azure session is missing or expired` | Error ID `SpartanAtlas.Discovery.authentication` |
| Throttled (429) | `SpartanAtlas: Azure Resource Graph throttled the request` | Error ID `SpartanAtlas.Discovery.throttled` |
| Invalid resource group name | `SpartanAtlas: '<name>' is not a valid Azure resource group name` | Argument error, before any query |
| Nothing returned | Warning: `no resources returned for ...` | Writes a valid, empty inventory |

### When a part cannot be read

Discovery does not throw away what it has read. A part that Azure refuses, or that fails, is recorded in `sections` with its status and message, the rest is still read, and the inventory is written with `"complete": false` and an `incomplete` list that names each such part and why. Discovery prints a warning that the inventory is incomplete. This also holds for the resources themselves: if the read fails after some pages, or after some subscriptions of a large selection, the resources read so far are written and `sections.resources` says the list is partial. Only when no resource at all could be read does discovery stop with one of the errors above and write nothing.

A partial inventory is evidence of what was read, not of what exists: a resource missing from it has not been shown to be absent.

Rendering an empty inventory stops with exit code 3 and explains that there is nothing to draw.

Permission errors do not repeat the account or object ID that Azure includes in its message.

A problem reading cost or principal names never stops discovery. It is recorded in `sections.cost` or `sections.principals` and printed after the resource count:

| Situation | Status | Message says |
|---|---|---|
| Cost refused (401, 403, `AuthorizationFailed`, `RBACAccessDenied`) | `denied` | Ask for the Cost Management Reader role |
| Enterprise Agreement without view charges (`AccountCostDisabled`, `DepartmentCostDisabled`) | `denied` | The administrator has not turned on "view charges" |
| Offer not covered (`SubscriptionTypeNotSupported`, `DisallowedOperation`, `IndirectCostDisabled`), or 404 | `unavailable` | Cost Management does not offer cost for this subscription |
| Still throttled after three retries, or asked to wait more than 60 seconds | `error` | Wait, then run discovery again |
| Some subscriptions read, others not | The status of what failed, with `count` | "Cost was read for N of M subscriptions" |
| Graph refuses (401, 403), or returns objects without names | `denied` | Needs directory read access |
| Graph cannot be reached or no token for it | `unavailable` | Role assignments show object IDs only |

## Tests

`npm run test:pwsh` runs the Pester tests in `discovery/azure/tests/`. `-Cost` and `-PrincipalNames` are tested with `Invoke-AzRestMethod` mocked: paging, throttling with bounded retries, refusals, an unsupported offer, one of two subscriptions failing, narrowing by resource group and tag, links that must not be followed, and that no directory field other than the ID, display name and kind is written. They mock `Get-AzContext` and `Search-AzGraph` with the fictional pages in `discovery/azure/tests/fixtures/`, covering two-page pagination, an empty result, permission, throttling, unknown-subscription and unrecognized errors, a missing session, an unsafe resource group name, a round trip through `spartanatlas graph`, inventory file names that are valid on Windows (reserved characters, accented letters, device names, length), the Node path used by `-Full`, and that every script is UTF-8 without a byte order mark and parses.

## Results

| Run | Date | Result |
|---|---|---|
| Fixtures (Pester, PowerShell 7.6.6, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-03 | 11 of 11 passed |
| Fixtures (Pester, PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-04 | 11 of 11 passed |
| Fixtures (Pester, PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0, Linux), with the cross-platform file name, Node path and script encoding tests | 2026-12-04 | 26 of 26 passed |
| Readiness (`npm run doctor`, no-session error path with `npm run discover`) | 2026-12-04 | PowerShell 7.6.6, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0 found; no saved sign-in; discovery stopped with "no Azure session" before contacting Azure |
| Live Azure, whole subscription (PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-04 | Completed. Details of the subscription are not recorded. |

| Fixtures and mocks (`npm run test:pwsh`, PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0, Linux) | 2026-12-05 | 450 passed, 0 failed |

The live run above used the 1.0 options: one whole subscription with the browser sign-in. Everything added since has been tested with mocks only and has not yet been run against a live tenant: several subscriptions, `-AllSubscriptions`, `-ManagementGroupId`, `-Tag`, `-ResourceType`, `-Location`, `-Profile`, `-Governance`, `-GovernanceDetail`, `-ResourceDetail`, `-Cost`, `-PrincipalNames`, `-RuntimeDependencies`, and the device code, managed identity, existing session and service principal sign-in ways. The [acceptance checklist](acceptance-checklist.md#part-2-live-checks-with-your-own-azure-sign-in) has a live check for each.

Record a live run here without identifiers or details of the subscription: the date, the scope type (subscription or one resource group), PowerShell and module versions, and whether discovery, rendering and the report completed.
