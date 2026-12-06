# Inventory format: `spartanatlas.azure-inventory/v1`

Discovery writes one JSON file per run. Everything SpartanAtlas draws, reports, compares or exports is read from that file, so a run can be re-rendered, compared with a later run, or checked by hand. The file stays on your machine: `inventories/` is ignored by Git.

Only `format`, `provider` and `resources` are required. Every other section is optional, so inventories written by earlier versions still work.

```jsonc
{
  "format": "spartanatlas.azure-inventory/v1",
  "provider": "azure",
  "source": "azure-resource-graph",        // or "fixture" for fictional samples
  "retrievedAt": "2026-12-05T00:00:00Z",
  "scope": { /* what was asked for */ },
  "complete": true,                        // false when a part that was asked for was refused or failed
  "incomplete": [ /* only when complete is false: which parts, and why */ ],
  "containers": { /* management groups, subscriptions, resource groups */ },
  "resources": [ /* one record per resource */ ],
  "governance": { /* Advisor, Policy, Defender for Cloud, role assignments, principal names */ },
  "runtime": { /* which targets the applications called, only with -RuntimeDependencies */ },
  "cost": { /* actual cost per resource and service, only with -Cost */ },
  "sections": { /* what was read, what was denied or unavailable */ }
}
```

## `scope`

| Field | Meaning |
|---|---|
| `subscriptionId`, `subscriptionName` | Present when exactly one subscription was read |
| `subscriptions` | `[{ "id", "name" }]` for every subscription read (one or more) |
| `managementGroup` | The management group ID discovery started from, when one was given |
| `resourceGroup` | Present when discovery was narrowed to one resource group |
| `tags` | `{ "name": "value" }` when discovery was narrowed to resources with these tags |
| `resourceTypes` | `["Microsoft.Compute/virtualMachines", ...]` when discovery was narrowed with `-ResourceType`, as they were given. Present only then |
| `locations` | `["westus2", ...]` when discovery was narrowed with `-Location`, in Azure's short form (lower case, no spaces). Present only then |

A resource type SpartanAtlas has no special handling for is read and written like any other: `-ResourceType` accepts any type, and a record's `type`, `kind`, `sku`, `tags` and `properties` are written as Azure returned them.

## `complete` and `incomplete`

`complete` says whether everything that was asked for was read. It is `false` when at least one `sections` entry has the status `denied` or `error`, including a part that was read only partly. `unavailable`, `empty` and `not-requested` do not make an inventory incomplete: nothing that exists was missed.

When it is `false`, `incomplete` lists the reasons, in the order of `sections`:

```json
"complete": false,
"incomplete": [
  { "section": "resources", "status": "denied", "message": "Only part of the resources was read: the read stopped at request 3. ..." },
  { "section": "policy", "status": "denied", "message": "..." }
]
```

Each entry repeats the `status` and `message` of `sections.<section>` (`message` is `null` when the section has none). `incomplete` is absent when `complete` is `true`. An inventory without `complete` was written by an earlier version: read its `sections` instead, and do not treat it as complete or incomplete.

`sections.resources` can itself be partial: when the read of resources fails after some pages or some subscriptions were already read, what was read is kept, the status is that of the failure and `count` is the number of resources in the file. A report on such an inventory must say the resource list is partial. When no resource at all could be read, discovery stops and writes no file.

A partial `sections.resources` also has `failedSubscriptions`, so that a comparison with an earlier inventory does not take resources that were not read for resources that were deleted:

```json
"resources": { "status": "error", "count": 412, "failedSubscriptions": ["11111111-1111-1111-1111-111111111111"], "message": "Only part of the resources was read: ..." }
```

`failedSubscriptions` lists, in lower case, every subscription whose resources may be missing from the file: those named in the request that failed (a subscription whose pages were only partly read is included) and those in requests that were never sent. Under a management group the failed request names no subscription, so every subscription of the group is listed, taken from the containers that were read. When that list could not be read (no containers were asked for, or they were refused), `failedSubscriptions` is left out of the partial section and the message says so: then a resource of any subscription may be missing, and nothing may be reported as removed. The field is also absent when all resources were read; the two cases are told apart by `status` and `complete`. For a subscription in this list, a resource missing from `resources` is unknown, not absent.

## `containers`

Read from the Resource Graph `resourcecontainers` table. Used for the hierarchy, for names, and to find empty resource groups.

| Field | Record |
|---|---|
| `managementGroups` | `{ "id", "name", "displayName", "parent" }`. `parent` is the parent group's `id`, or `null` at the top |
| `subscriptions` | `{ "subscriptionId", "name", "state", "managementGroup" }`. `managementGroup` is the `id` of the group directly above, or `null` |
| `resourceGroups` | `{ "id", "name", "subscriptionId", "location", "tags" }` |

Management group IDs look like `/providers/Microsoft.Management/managementGroups/<name>`.

## `resources`

One record per resource, as Azure Resource Graph returns it: `id`, `name`, `type`, `location`, `resourceGroup`, `subscriptionId`, and when present `kind`, `sku`, `tags`, `identity`, `zones`, `managedBy` and `properties`. `id` is always the fully qualified Azure resource ID.

### Resource detail (`-ResourceDetail`)

With `-ResourceDetail` the list also holds child and instance records that the `Resources` table does not return. They come from other Azure Resource Graph tables and have the same shape, so nothing that reads `resources` needs a second path. Which table a record came from is told by its `type`:

| Table | Types added |
|---|---|
| `computeresources` | `microsoft.compute/virtualmachinescalesets/virtualmachines`, `.../virtualmachines/networkinterfaces`, `.../networkinterfaces/ipconfigurations/publicipaddresses` |
| `dnsresources` | Record sets: `microsoft.network/dnszones/{a,aaaa,caa,cname,ds,https,mx,naptr,ns,ptr,soa,srv,svcb,tlsa,txt}`, `microsoft.network/privatednszones/{a,aaaa,cname,mx,ptr,soa,srv,txt}`, and `microsoft.network/dnsforwardingrulesets/{forwardingrules,virtualnetworklinks}` |
| `networkresources` | `microsoft.network/firewallpolicies/rulecollectiongroups`; `microsoft.network/networkmanagers/{connectivityconfigurations,networkgroups,networkgroups/staticmembers,securityadminconfigurations,routingconfigurations}`; `microsoft.network/networksecurityperimeters/{profiles,profiles/accessrules,resourceassociations,links}` |
| `recoveryservicesresources` | `microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers`, `.../protectioncontainers/protecteditems`, `microsoft.recoveryservices/vaults/backuppolicies`, `.../replicationfabrics/replicationprotectioncontainers/replicationprotecteditems`, `.../vaults/replicationpolicies`, `.../vaults/replicationrecoveryplans`, `microsoft.dataprotection/backupvaults/backupinstances`, `microsoft.dataprotection/backupvaults/backuppolicies` |
| `appserviceresources` | `microsoft.web/sites/config`, `microsoft.web/sites/slots/config` |
| `kubernetesconfigurationresources` | `microsoft.kubernetesconfiguration/extensions`, `microsoft.kubernetesconfiguration/fluxconfigurations` |
| `desktopvirtualizationresources` | `microsoft.desktopvirtualization/hostpools/sessionhosts` |

Rules for these records:

- `id`, `name` and `type` are always present. `location`, `resourceGroup` and `subscriptionId` are always written; `location` is `null` when the table has none (a record set), and the other two are taken from the ID when the table has no such column. `kind`, `sku`, `tags`, `identity`, `zones` and `managedBy` appear only when the table returned them.
- An ID that is already in `resources` is not added a second time, whatever its letter case. The record from the `Resources` table is the one kept.
- Unlike the records of the `Resources` table, these have possible secrets removed before the file is written: a property named `protectedSettings`, `configurationProtectedSettings`, `appSettings`, `connectionStrings`, `azureStorageAccounts`, `publishingUsername` or `publishingPassword` is written as `null`, and so is any value whose property name says it is a password, key, token, shared access signature or connection string, whether the value is text, a number, an object or a list (only `true` and `false` are kept, as they are settings). The property name stays, so a reader can see that something was there. `sections.resourceDetail.message` says how many values were removed.
- With `-Tag`, `-ResourceType` or `-Location`, a detail record is kept only when it is below a resource that was read (a record set of a zone that matched, an instance of a scale set that matched). The tables do not carry the parent's tags, so this is how the same narrowing is applied.
- `sections.resources.count` stays the number of records from the `Resources` table. `sections.resourceDetail.count` is the number added.

## `governance`

Each list is optional. A list that was not read is left out and explained in `sections`.

| List | Source table | Record |
|---|---|---|
| `advisor` | `advisorresources` | `{ "id", "resourceId", "category", "impact", "problem", "solution" }`. `category` is kept on every row exactly as Azure returns it: `Cost`, `Security`, `HighAvailability` (which the Azure portal shows as Reliability), `Performance` or `OperationalExcellence`; `impact` is High, Medium or Low |
| `policy` | `policyresources` | `{ "id", "resourceId", "complianceState", "policyAssignmentName", "policyAssignmentId", "policyDefinitionName", "policyDefinitionAction" }`. Only non-compliant states are listed |
| `policySummary` | `policyresources` | `{ "compliant": <n>, "nonCompliant": <n>, "exempt": <n>, "other": <n> }` counted over every policy state in scope |
| `security` | `securityresources` | `{ "id", "resourceId", "name", "severity", "status", "description" }` from Defender for Cloud assessments. Only `Unhealthy` assessments are listed; `severity` is High, Medium or Low |
| `securitySummary` | `securityresources` | `{ "healthy": <n>, "unhealthy": <n>, "notApplicable": <n> }` |
| `roleAssignments` | `authorizationresources` | `{ "id", "scope", "principalId", "principalType", "roleDefinitionId", "roleName" }`. `scope` is a management group, subscription, resource group or resource ID. `principalType` is User, Group, ServicePrincipal or similar. It carries the principal's object ID, never a name |
| `principals` | Microsoft Graph `directoryObjects/getByIds` (Microsoft Entra ID), only with `-PrincipalNames` | `{ "id", "displayName", "type" }`. One record per principal that the role assignments name and whose name could be read. `id` is the directory object ID in lower case; match it to `roleAssignments[].principalId` without regard to case. `type` is `User`, `Group`, `ServicePrincipal`, or `ManagedIdentity` for a service principal that Microsoft Entra ID marks as a managed identity. Display names are personal data; nothing else about a principal is written: no sign-in name, no e-mail address |

`resourceId` and `scope` are fully qualified Azure IDs. Matching is case-insensitive.

### Governance detail (`-GovernanceDetail`)

These lists are read only with `-GovernanceDetail`, which also reads everything `-Governance` reads. Each has its own `sections` entry with the same name. A list that could not be read is left out. Text fields that Azure returned empty are `null`.

**`policyAssignments`** (table `policyresources`, type `microsoft.authorization/policyassignments`)

```json
{ "id": "/subscriptions/<guid>/providers/Microsoft.Authorization/policyAssignments/atlas-baseline",
  "name": "atlas-baseline", "displayName": "Atlas baseline",
  "scope": "/subscriptions/<guid>",
  "policyDefinitionId": "/providers/Microsoft.Authorization/policySetDefinitions/<name>",
  "enforcementMode": "Default",
  "definitionKind": "initiative",
  "notScopes": ["/subscriptions/<guid>/resourceGroups/rg-atlas-sandbox"] }
```

`scope` is a management group, subscription, resource group or resource ID. `enforcementMode` is `Default`, `DoNotEnforce` or `Enroll`, as Azure returns it. `definitionKind` is `initiative` when `policyDefinitionId` names a policy set definition, otherwise `policy`. `notScopes` is always a list, possibly empty. Match `policyDefinitionId` to `policyDefinitions[].id` without regard to case.

**`policyDefinitions`** (table `policyresources`, types `microsoft.authorization/policydefinitions` and `policysetdefinitions`). Only the definitions and initiatives that the assignments above refer to, not every definition in the directory, and not the member policies of an initiative.

```json
{ "id": "/providers/Microsoft.Management/managementGroups/mg-atlas-prod/providers/Microsoft.Authorization/policyDefinitions/atlas-deny-public-ip",
  "name": "atlas-deny-public-ip", "displayName": "Deny public IP addresses",
  "kind": "policy", "policyType": "Custom",
  "scope": "/providers/Microsoft.Management/managementGroups/mg-atlas-prod",
  "effect": "deny", "effectIsParameter": false, "policyCount": null }
```

| Field | Meaning |
|---|---|
| `kind` | `policy` or `initiative` |
| `policyType` | `BuiltIn`, `Custom`, `Static` or `NotSpecified`, as Azure returns it |
| `scope` | Where the definition is stored: a management group or subscription ID. `null` for a definition Azure provides |
| `effect` | For a policy: the effect written in its rule (`deny`, `audit`, ...), in the letter case of the definition. When the rule takes the effect from its parameter named `effect`, this is that parameter's default value; an assignment can override it, and the override is not read. `null` for an initiative, and for a policy whose effect comes from another expression or has no default |
| `effectIsParameter` | `true` when the rule takes its effect from a parameter or expression, so `effect` is a default and not a certainty |
| `policyCount` | For an initiative: how many policies it contains. `null` for a policy |

**`policyExemptions`** (table `policyresources`, type `microsoft.authorization/policyexemptions`)

```json
{ "id": "/subscriptions/<guid>/providers/Microsoft.Authorization/policyExemptions/atlas-waiver-sub",
  "name": "atlas-waiver-sub", "displayName": "Subscription waiver",
  "scope": "/subscriptions/<guid>",
  "exemptionCategory": "Waiver",
  "policyAssignmentId": "/subscriptions/<guid>/providers/Microsoft.Authorization/policyAssignments/atlas-baseline",
  "expiresOn": "2027-06-30T00:00:00Z",
  "policyDefinitionReferenceIds": ["ref-storage-https"] }
```

`scope` is what is exempted, taken from the exemption's own ID. `exemptionCategory` is `Waiver` or `Mitigated`. `expiresOn` is `null` when the exemption has no end date. `policyDefinitionReferenceIds` is always a list; empty means the whole assignment is exempted.

**`secureScores`** (table `securityresources`, type `microsoft.security/securescores`): one record per subscription and score.

```json
{ "id": "/subscriptions/<guid>/providers/Microsoft.Security/secureScores/ascScore",
  "subscriptionId": "<guid>", "name": "ascScore", "displayName": "ASC score",
  "current": 38.5, "max": 58, "percentage": 0.6638, "weight": 120 }
```

The numbers are Azure's own (`properties.score.current`, `.max`, `.percentage`, and `properties.weight`), not rounded and not recalculated. `percentage` is written as Azure returns it; in Microsoft's examples it is a fraction between 0 and 1. A number Azure did not return is `null`, never 0. No record for a subscription means no score was returned for it, which is not a score of zero; when no subscription has one, the list is left out and `sections.secureScores` is `unavailable`.

**`defenderPlans`** (table `securityresources`, type `microsoft.security/pricings`): one record per subscription and Defender for Cloud plan, as it is set now. Discovery never changes a plan.

```json
{ "id": "/subscriptions/<guid>/providers/Microsoft.Security/pricings/StorageAccounts",
  "subscriptionId": "<guid>", "name": "StorageAccounts", "pricingTier": "Standard", "subPlan": "PerStorageAccount" }
```

`name` is the plan (`VirtualMachines`, `StorageAccounts`, `SqlServers`, ...). `pricingTier` is `Free` (the plan is off) or `Standard` (the plan is on, which is paid). `subPlan` is `null` when the plan has none.

**`roleDefinitions`** (table `authorizationresources`, type `microsoft.authorization/roledefinitions`). Only the roles that `roleAssignments` refer to, one record per role.

```json
{ "id": "/providers/Microsoft.Authorization/roleDefinitions/<guid>",
  "name": "<guid>", "roleName": "Reader", "type": "BuiltInRole", "custom": false,
  "actionCount": 1, "notActionCount": 0, "dataActionCount": 0, "notDataActionCount": 0,
  "hasWildcardAction": true, "allowsEveryAction": false,
  "actions": ["*/read"], "notActions": [], "dataActions": [], "notDataActions": [] }
```

| Field | Meaning |
|---|---|
| `name` | The role definition's GUID, in lower case. Match it to the last segment of `roleAssignments[].roleDefinitionId`, without regard to case. `id` is the ID of the first copy Azure returned (the same role is returned once per scope) |
| `type`, `custom` | `type` as Azure returns it (`BuiltInRole` or `CustomRole`); `custom` is `true` when it says custom, `null` when Azure returned no type |
| `actionCount`, `notActionCount`, `dataActionCount`, `notDataActionCount` | How many entries the role has of each kind, over all its permission blocks |
| `hasWildcardAction` | `true` when any action or data action contains `*` (for example `*/read` or `Microsoft.Storage/*`) |
| `allowsEveryAction` | `true` when the actions include `*` alone, as Owner and Contributor do. `notActions` can still take some away |
| `actions`, `notActions`, `dataActions`, `notDataActions` | Present only when the role has 20 entries or fewer in all; all four are then present. For a larger role they are left out and only the counts are given |

**`locks`**: management locks. Azure Resource Graph has no table for locks, so they are read from Azure Resource Manager, one subscription at a time (`GET /subscriptions/{id}/providers/Microsoft.Authorization/locks`).

```json
{ "id": "/subscriptions/<guid>/resourceGroups/rg-atlas-demo/providers/Microsoft.Authorization/locks/atlas-rg-readonly",
  "name": "atlas-rg-readonly", "subscriptionId": "<guid>",
  "scope": "/subscriptions/<guid>/resourceGroups/rg-atlas-demo", "level": "ReadOnly" }
```

`scope` is the subscription, resource group or resource the lock is on, taken from the lock's own ID. `level` is `CanNotDelete`, `ReadOnly` or `NotSpecified`. A lock's notes and owners are not kept. Like `cost`, the read can be partial across subscriptions: `sections.locks` then has the status of what failed together with a `count`.

When discovery is narrowed to one resource group, `policyAssignments`, `policyExemptions` and `locks` keep what is on the group, inside it or above it; `policyDefinitions` and `roleDefinitions` follow the assignments that were kept; `secureScores` and `defenderPlans` are per subscription and are not narrowed. With a tag filter, an exemption or lock on a single resource is kept only when that resource was read.

A principal that is missing from `principals` (deleted, in another directory, of another kind, or not readable by the account) is known by its object ID only.

## `runtime`

Written only with `-RuntimeDependencies`, and only when at least one workspace answered. It says which targets the applications called, as Application Insights recorded it (table `AppDependencies`) in the Log Analytics workspaces that discovery read.

```json
"runtime": {
  "period": { "from": "2026-12-04T09:00:00Z", "to": "2026-12-05T09:00:00Z" },
  "dependencies": [
    { "source": "/subscriptions/<guid>/resourceGroups/rg-atlas-demo/providers/Microsoft.Insights/components/appi-atlas-web",
      "target": "sql-atlas-demo.database.windows.net | atlasdb",
      "type": "SQL", "calls": 1840,
      "from": "2026-12-04T09:00:00Z", "to": "2026-12-05T09:00:00Z" }
  ]
}
```

| Field | Meaning |
|---|---|
| `period` | The time window that was asked for, in UTC, on the hour. One day by default; `-RuntimeDependencyDays` sets 1 to 30 |
| `source` | The resource ID of the Application Insights component that recorded the calls (Azure's `_ResourceId`). When discovery read that resource, the ID is written with the same letter case as in `resources`; otherwise in lower case. It is the component, not the App Service or virtual machine the application runs on |
| `target` | What was called, as Application Insights names it: a host name, optionally with a port, or `server \| database` for SQL. It is a name, not a resource ID, and is not matched to a resource. A scheme, path, query string or user part is cut off if one is present |
| `type` | The kind of dependency, as recorded: `HTTP`, `SQL`, `Azure blob`, `Azure Service Bus` and so on. `null` when none was recorded |
| `calls` | How many calls were recorded in the period, summed over workspaces (`sum(ItemCount)`, which allows for sampling). `null` when Azure returned no number |
| `from`, `to` | The same window as `period`, repeated on every row |

One row per source, target and type. Rows are sorted by source, then target, then type. Each workspace returns at most its 1000 most-called rows, and one run asks at most 20 workspaces; `sections.runtime.message` says when either limit was reached.

Nothing else is read: no request URL or path, no SQL text, no operation name, no user, session or client address, no duration, no result code.

Read this as evidence of calls that were recorded, never as the whole truth. An application that sends no telemetry to these workspaces, or a call that sampling dropped entirely, does not appear. A missing dependency is not proof that there is none, and `"status": "empty"` means only that no call was recorded in the period.

`sections.runtime`: `ok` or `empty` when every workspace answered; `unavailable` when no Log Analytics workspace is among the resources read (nothing is asked then, and there is no `runtime`); `denied` or `error` when a workspace could not be queried. Like `cost`, it can be partial: a failure status with a `count` means some workspaces answered and their rows are in the file. When discovery is narrowed to one resource group, only the rows whose `source` is in that group are kept; otherwise the rows whose `source` is in a subscription that was read. Tag, type and region filters do not narrow these rows.

## `cost`

Only with `-Cost`. Read from the Azure Cost Management query API, one subscription at a time. Left out when no subscription could be read; `sections.cost` then says why.

```json
"cost": {
  "kind": "actual",
  "period": { "name": "LastMonth", "from": "2026-11-01", "to": "2026-11-30" },
  "subscriptions": [
    { "subscriptionId": "00000000-0000-0000-0000-000000000000", "scope": "subscription", "currency": "USD", "total": 1234.56 }
  ],
  "resources": [
    { "id": "/subscriptions/00000000-0000-0000-0000-000000000000/resourcegroups/rg-atlas-demo/providers/microsoft.compute/virtualmachines/vm-atlas-web", "subscriptionId": "00000000-0000-0000-0000-000000000000", "service": "Virtual Machines", "cost": 12.34, "currency": "USD" }
  ],
  "history": [
    { "from": "2026-10-01", "to": "2026-10-31", "subscriptionId": "00000000-0000-0000-0000-000000000000", "scope": "subscription", "currency": "USD", "total": 1180.02 }
  ]
}
```

| Field | Meaning |
|---|---|
| `kind` | `actual` (default): actual cost before tax, the `PreTaxCost` of an `ActualCost` query. `amortized` with `-CostType Amortized`: the same from an `AmortizedCost` query, where reservations and savings plans are spread over the time they cover. `kind` applies to `subscriptions`, `resources` and `history` alike |
| `period` | `name` is the `-CostPeriod` value: `LastMonth` (the last full calendar month), `MonthToDate` or `Last30Days` (the 30 full days that ended yesterday). `from` and `to` are the first and last day, inclusive, in UTC |
| `subscriptions` | One record per subscription that was read and had cost, per currency. `total` is the sum of every row Azure returned for that subscription and currency, including rows that are not listed under `resources`. A subscription that could not be read, or had no cost, has no record: it is never written as zero |
| `resources` | One record per resource ID, service and currency. `id` is the resource ID exactly as Cost Management returned it, which is usually lower case: match it to `resources[].id` without regard to case. It can also name a child of a resource (for example a database under a server) or a resource that no longer exists. `service` is Azure's service name (`ServiceName`), or `null`. `currency` is the billing currency Azure returned, or `null` if it returned none |

`history` is present only with `-CostHistoryMonths <n>` (1 to 12) and when at least one month could be read. It holds one record per full calendar month, subscription and currency, for the `n` months before the current one, oldest month first, then by subscription ID. `from` and `to` are the first and last day of the month (UTC), and `total` is that subscription's total for the month. A month in which a subscription had no cost, or that could not be read, has no record: it is never written as zero. Only subscriptions whose cost for `period` was read are asked. When `period` is `LastMonth`, the last record of `history` covers the same month as `subscriptions[].total`. `sections.costHistory` reports the read, with the same statuses and the same partial rule as `cost`; its `count` is the number of `history` records.

Amounts are Azure's own, rounded to four decimals. Amounts in different currencies are never added together.

Every `subscriptions` and `history` record says what its `total` covers:

| `scope` | `total` is | Extra field |
|---|---|---|
| `"subscription"` | The cost of the whole subscription | none |
| `"resourceGroup"` | The cost of one resource group only. Written when discovery was run for one resource group (`-ResourceGroupId`): cost is then asked at the resource group scope, and nothing is asked about the rest of the subscription | `"resourceGroup": "<name>"`, placed after `scope` |

```json
{ "subscriptionId": "00000000-0000-0000-0000-000000000000", "scope": "resourceGroup", "resourceGroup": "rg-atlas-demo", "currency": "USD", "total": 310.4 }
```

Never show a `resourceGroup` total as a subscription's cost, and never add it to, or compare it with, a `subscription` total. A record without `scope` was written by an earlier version and is a subscription total. `sections.cost.message` also says when the totals are a resource group's.

Rows without a resource ID (for example purchases) count toward `total` and are not listed. When discovery was narrowed by tag, resource type or region, `resources` lists only the cost of resources that were read (or their children), `total` is still for the whole subscription (or the whole resource group), and `sections.cost.message` says so.

## `sections`

One entry per part of discovery, so a report can say what is missing and why:

```json
"sections": {
  "resources":       { "status": "ok", "count": 412 },
  "containers":      { "status": "ok", "count": 19 },
  "advisor":         { "status": "ok", "count": 7 },
  "policy":          { "status": "denied", "message": "The account cannot read policy states. Ask for the Reader role on the scope." },
  "security":        { "status": "unavailable", "message": "Defender for Cloud returned no assessments. It may not be enabled on these subscriptions." },
  "roleAssignments": { "status": "not-requested" },
  "principals":      { "status": "ok", "count": 31, "message": "2 of 33 principals have no name: ..." },
  "cost":            { "status": "denied", "count": 240, "message": "Cost was read for 3 of 4 subscriptions. 1 denied: ..." }
}
```

With `-ResourceDetail` there is one more entry, `resourceDetail`, with one status for the whole and one for each table under `tables`:

```jsonc
"resourceDetail": {
  "status": "denied",              // ok | empty | denied | error | unavailable
  "count": 41,                     // records added to resources; with denied or error it means the rest was read
  "message": "6 of 7 tables were read. Not read: dnsresources. See tables for why.",
  "tables": {
    "computeresources":          { "status": "ok", "count": 12 },
    "dnsresources":              { "status": "denied", "message": "The account cannot read DNS record sets. Ask for the Reader role on the scope." },
    "networkresources":          { "status": "empty" },
    "recoveryservicesresources": { "status": "ok", "count": 29 },
    "appserviceresources":       { "status": "empty" },
    "kubernetesconfigurationresources": { "status": "empty" },
    "desktopvirtualizationresources":   { "status": "unavailable", "message": "Azure does not offer ..." }
  }
}
```

A table that is refused or fails makes the whole entry `denied` or `error` (and `complete` false, with `resourceDetail` in `incomplete`); the other tables are still read and their records kept. A table that Azure does not have in this cloud is `unavailable` and does not make the inventory incomplete. A table's `count` is the number of records it added, after duplicates and records outside a narrowed read were left out; `empty` therefore means "nothing to add", not "the table has no rows".

`principals` and `cost` have an entry only when `-PrincipalNames` or `-Cost` was given, `costHistory` only with `-CostHistoryMonths`, `runtime` only with `-RuntimeDependencies`, and `resourceDetail` only with `-ResourceDetail`.

| `status` | Meaning |
|---|---|
| `ok` | Read. `count` is the number of records kept |
| `empty` | Read, and nothing was returned |
| `denied` | Azure refused the read. `message` says which permission is missing |
| `unavailable` | The data does not exist for this scope, for example a service that is not enabled or licensed |
| `error` | The read failed for another reason. `message` has the detail |
| `not-requested` | Discovery was run without this part (`-Governance` not given) |

A missing `sections` entry means the same as `not-requested`. `principals` (display names, `-PrincipalNames`) and `cost` (`-Cost`) are entries of their own with the same statuses.

For `cost`, `costHistory`, `principals`, `locks` and `runtime`, a read can be partial: some subscriptions, workspaces or batches of principals were read and others were not. The status is then that of what failed (`denied`, `unavailable` or `error`), `count` is the number of records that were kept, the data that was read is in the file, and `message` says how much was read. So `denied` with a `count` means "partly read", and `denied` without one means nothing was read. `ok` can also carry a `message`, for example to say that discovery was narrowed.

## What is never written

Tenant IDs, account names, tokens and credentials are never written. Names of principals are written only with `-PrincipalNames`, and then only the display name: never a sign-in name or e-mail address. Secret values that Azure returns inside resource properties are kept in the local file, because the file is a faithful copy of what Azure returned, and are removed from every page, report and export SpartanAtlas produces.
