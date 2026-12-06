# Graph format: `spartanatlas.graph/v1`

Every provider adapter produces this graph and every renderer consumes it. The graph has no Azure-specific fields and no rendering fields. `schemas/spartanatlas-graph.schema.json` documents the shape for other tools. SpartanAtlas itself validates graphs with `src/graph/graph.mjs` (used by `render` and `validate`), which also checks what a schema cannot express, such as whether every link endpoint exists. The code does not load the schema file.

```bash
node bin/spartanatlas.mjs graph examples/azure-vm-subnet/inventory.json --out out/sample.graph.json
node bin/spartanatlas.mjs validate out/sample.graph.json
```

## Nodes

| Field | Meaning |
|---|---|
| `id` | Stable scoped ID, `<provider>:<native id>`. Azure IDs are lower-cased because Azure resource IDs are case-insensitive. Example: `azure:/subscriptions/0000.../resourcegroups/rg-atlas-demo/providers/microsoft.compute/virtualmachines/vm-web-01` |
| `provider` | `azure` today. The name also selects the provider profile that supplies the words in reports and exports; a name without a profile gets neutral words ("account", "group") |
| `type`, `typeLabel` | Provider type and readable label, for example `microsoft.network/networkinterfaces` and "Network interface" |
| `category` | Provider-neutral category: compute, network, security, storage, identity, data, integration, management or other |
| `role` | Optional. The part a resource plays in a network, in provider-neutral words: `network`, `subnet`, `public-address`, `gateway`, `connectivity` or `connectivity-detail`. The network pages and diagrams are built from it. A node without it gets its role from the provider profile, by type; the Azure adapter does not write it, so existing graphs are unchanged |
| `name` | Display name |
| `status` | `resolved`, or `unresolved` when a field references a resource that is not in the inventory. A reference that is not an Azure resource ID becomes an unresolved node labelled "Unrecognized reference". |
| `scope` | `account` (Azure subscription), `group` (resource group) and `region` |
| `evidence` | Where the node came from in the inventory |

## Edges

Edges are directed. Each edge has a `kind`, a `derivation` and at least one evidence entry.

| `derivation` | Meaning | Diagram |
|---|---|---|
| `reference` | A field on one record names the other resource | Solid arrow labelled with the field |
| `inferred` | Nothing names the link directly. `reason` says how it was derived | Dashed arrow labelled "inferred from resource ID" |

An edge to an `unresolved` node is drawn dashed and labelled with the field and "(unresolved)".

### Class and confidence

Each edge also carries `basis` and `confidence`. They refine `derivation`; they never contradict it. Both are optional when reading a graph, so a graph written before they existed is still valid, and a reader derives the class from `derivation` and the status of the two ends.

| `basis` | `derivation` | Meaning | `confidence` |
|---|---|---|---|
| `explicit` | `reference` | A field holds the other resource's ID, and that resource is in the inventory | `high` |
| `unresolved` | `reference` | A field holds an ID, but the resource it names is not in the inventory | `medium` |
| `configuration-derived` | `inferred` | A setting that is not a resource ID identifies exactly one resource: a host name, a URI, a workspace ID, an object ID, a named setting. `reason` says which | `high`, or `medium` when the setting can be stale |
| `inferred` | `inferred` | Derived from the shape of an ID (a child and its parent, `high`) or from a match that could be a coincidence, such as a private IP address (`medium`) | `high`, `medium` or `low` |
| `runtime-observed` | `inferred` | Telemetry recorded calls from one end to the other in a stated period (the optional `runtime` part of the inventory). The link has an `observed` record: `calls` (a number, or `null` when none was returned), `types`, `from`, `to` and the `target` name as recorded. `reason` gives the count, the period and how the target name was tied to a resource | `high` |

A link is never made from a name that merely looks like another name, and never from a value that carries sign-in details: a connection string, a URL with a signature or a `user:password@` host makes no link. A match that fits two resources makes no link either. The rules, each with the documentation page it comes from, are listed in [azure-coverage.md](azure-coverage.md#relationship-mappings). Reports, the explorer and the Links table of the exports show the class and the confidence next to the reason.

A link says what is configured. It does not say that traffic flows or that access works: configured connectivity is not verified reachability.

A runtime-observed link is the one exception, and a narrow one: it says that calls were recorded in the period. It does not say the connection works now, and a dependency with no such link is not shown to be absent. The target of a recorded call is a name. It is tied to a resource only when that name is exactly a documented host name of one resource in the inventory; otherwise the link ends at an unresolved node of type `spartanatlas/external-endpoint`, named after the host. The link starts at the component that recorded the calls, not at the application that made them: nothing documented in the inventory ties the two without reading a secret setting.

Each evidence entry records:

- `source`: the inventory, from `sources[]`
- `record`: the node whose record holds the field
- `field`: the path inside that record, such as `properties.ipConfigurations[0].properties.subnet.id`
- `pointer` and `line`: where the field is in the inventory file
- `value`: the referenced ID

When two fields support the same link, both are kept. In the sample, the VM's `properties.networkProfile.networkInterfaces[0].id` and the network interface's `properties.virtualMachine.id` both support the VM to network interface link.

### Child records

Some nodes are parts of another resource, not resources of their own: a record set of a DNS zone, an instance of a scale set, a session host of a host pool, a protected item of a vault, a rule collection group of a firewall policy, the configuration of a web app. Azure discovery adds them only with `-ResourceDetail` (see [inventory-format.md](inventory-format.md)). The adapter marks them in `details`:

| Field | Meaning |
| --- | --- |
| `details.childRecord` | `true` for a child or instance record. Absent on a resource. |
| `details.detailTable` | The table of the provider the record was read from. A comparison uses it to tell whether the other inventory read that table. |
| `details.childOf` | Node ID of the resource the record belongs to: the nearest one above it that is not itself a child record and is in the inventory. Absent when that resource was not read. |

What follows from the mark:

- The node has a `parent` edge to its direct parent with `derivation: reference`: the record's ID is its address inside the parent, so containment is stated, not inferred. Other links are made only from documented fields (a session host names its virtual machine by ID, a protected item its source and policy by ID; a DNS record is tied to a resource only by an exact address or host name match, and that link is `inferred`, `medium`).
- It is **not** in `groups[].members`. Counts labelled "resources" leave it out and say "N resources and M child records".
- The resource details list it under the resource it belongs to. No diagram draws it as a shape: not the group diagrams, and not the draw.io, Visio, SVG or PNG exports, whose legend says "N child records are listed in the tables, not drawn." The atlas folds it into its resource. It stays in the tables, the JSON, the details and the explorer.
- A comparison lists it as "not compared", never as added or removed, when the other inventory did not read child records at all or did not read its table (`discovery.sections` entry with `tables`).
- Values that could be secrets are written as null by discovery, and every record still passes through redaction before anything is shown.

## Groups

A group, such as an Azure resource group, lists its members. Sharing a group never creates an edge.

A group with no members is called empty only when its resources could have been read. When discovery was narrowed (to one resource group, by tag, to certain resource types or regions), or the resource list is partial, the adapter sets `notRead` on such a group: a sentence that says why. A report then says "no resources read", the "looks empty" check does not fire for it, and the summary counts it apart (`containers.unreadGroups`). A group that holds child records only says "no resources of its own; N child records".

An evidence `value` is always text: a boolean or a number read from a field is written as `"true"` or `"30"`. `validate` refuses anything else.

Every free-text value of the graph passes through redaction once more as the adapter's last step, and every `tags` object through the secret-name rules, so a field added to an inventory later cannot reach an output unredacted. Identifiers and fixed vocabulary are left as they are.

## Containers, findings, permissions, costs and discovery

Five optional sections (a sixth, `governance`, is described under [Governance detail](#governance-detail)). A graph without them is still valid.

| Section | Entry | Meaning |
|---|---|---|
| `containers` | `{ id, kind, provider, nativeId, name, parent }` | The hierarchy above resources. `kind` is `management-group`, `account` (Azure subscription) or `group` (resource group). `parent` is another container's `id` or `null`. Empty groups are listed |
| `findings` | `{ id, node, target, source, kind, severity, certainty, title, detail, category, evidence }` | Something worth attention. `node` is a node `id`, or `null` when the finding is about a container, with `target` naming it |
| `permissions` | `{ id, principal: { id, type, node, name? }, role, scope: { id, nativeId, kind, name, node }, evidence }` | Who holds which role where. `principal.node` is set when the principal is a managed identity in the graph. `principal.name` is the directory display name, present only when discovery read principal names; it is personal data, and comparisons key on `principal.id` |
| `costs` | `{ kind, period, accounts, items, history?, narrowed? }` | What the billing data reported for one period. See [Costs](#costs) |
| `discovery` | `{ sections, summaries }` | What was read and what was not (`ok`, `empty`, `denied`, `unavailable`, `error`, `not-requested`), and totals such as policy states by compliance |

| Finding field | Values |
|---|---|
| `source` | `azure-advisor`, `azure-policy`, `defender-for-cloud`, `spartanatlas` for its own configuration checks, or `user-rule` for a rule you supplied |
| `kind` | `recommendation`, `compliance`, `security`, `exposure`, `unused`, `permission`, `user-rule` |
| `severity` | `high`, `medium`, `low`, `info` |
| `certainty` | `reported`: a provider's service said so. `potential`: read from configuration; it may be intended |

A `user-rule` finding (source and kind both `user-rule`, always `potential`, with `rule` holding the rule's ID) comes from a rule file given with `--rules` or named in the configuration ([Your own rules](documentation.md#your-own-rules)). A command adds these to the graph it works on, after the inventory is read. Discovery never writes them, an inventory and a snapshot never hold them, and they are never counted with what a provider service reported.

Every finding also carries `categoryKey`: `cost`, `security`, `reliability`, `performance`, `operational-excellence`, or `null`. It is the provider's own category in neutral words (Azure Advisor's `HighAvailability` is `reliability`; a Defender for Cloud assessment is `security`). `category` keeps the provider's text as it was read. A compliance finding carries `assignment`, the native ID (lower case) of the policy assignment it belongs to, when the inventory records it.

A finding from `spartanatlas` also carries `check`, the name of the check that produced it, for example `nsg-open-inbound`.

Every finding and permission has evidence pointing at the inventory field it came from, like an edge. A `potential` finding must never be presented as confirmed.

## Governance detail

Optional `governance` section, present when discovery read governance detail (Azure: `-GovernanceDetail`). Each list is optional on its own: a list that was not read is **absent**, never empty, and `discovery.sections` says why.

| List | Entry | Meaning |
|---|---|---|
| `policies.assignments` | `{ id, nativeId, name, displayName, scope, definition, definitionKind, enforcement, enforced, excludedScopes, evidence }` | A policy or initiative as assigned. `definition` is a `policies.definitions[].id`. `enforced` is `false` when effects are evaluated but not applied |
| `policies.definitions` | `{ id, nativeId, name, displayName, kind, origin, custom, scope, effect, effectIsDefault, memberCount, evidence }` | Only definitions that an assignment names. `kind` is `policy` or `initiative`; `memberCount` is the number of policies in an initiative |
| `policies.exemptions` | `{ id, nativeId, name, displayName, scope, category, assignment, expiresOn, references, evidence }` | An exemption from an assignment. `references` empty means the whole assignment. `expiresOn` is compared with `sources[].retrievedAt`, never with the current date `expiryUnreadable: true` is added when the inventory has an end date that cannot be read as a date: `expiresOn` is then `null`, and the exemption is shown as "end date unreadable", not as having no end date. |
| `posture` | `{ account, accountName, name, displayName, current, max, percentage, weight, evidence }` | Security score per account, exactly as returned. A number that was not returned is `null`, never `0`; an account without an entry had no score returned |
| `plans` | `{ account, accountName, name, tier, subPlan, on, evidence }` | Security plans as they exist. Stated, never recommended |
| `roles` | `{ id, nativeId, name, origin, custom, counts, wildcard, allowsEverything, actions?, evidence }` | Role definitions named by the role assignments. `id` is the last segment of `permissions[].roleId`, lower case. `counts` is `{ actions, notActions, dataActions, notDataActions }`. The action lists are present only for a small role |
| `locks` | `{ id, nativeId, name, account, scope, level, prevents, evidence }` | A lock on an account, group or resource. `prevents` is `delete` or `change-and-delete` |

A `scope` is `{ id, nativeId, kind, name, node, container }`. `id` is the fully qualified ID in lower case, matched case-insensitively against node and container IDs: `node` is set when the scope is a resource in the graph, `container` when it is a management group, account or group in the graph, and both are `null` when the target is not in the inventory. Its ID is kept either way.

Narrowing a graph (`--resource-group`, `--subscription`, `--resource`, `--tag`, and one diagram per group) keeps the assignments, exemptions and locks that sit on a selected resource, on a group or account that holds one, or on a container above them. Definitions follow the assignments that are kept, role definitions follow the role assignments that are kept, and posture and plans are kept for the accounts of the selection.

What this section does not say: role assignments joined with role definitions describe what is **assigned at or above a scope**. Deny assignments, conditions on an assignment, group membership and time-limited activation are not read, so the graph never states that a principal has access.

## Costs

Present only when the inventory carries cost (Azure: discovery run with `-Cost`). A graph without `costs` means cost was not read; it never means the cost was zero. `discovery.sections.cost` says why (`not-requested`, `denied`, `unavailable`, `error`). When that status is a failure and `costs` still has rows, cost was read for only part of the scope and every report says "partly read".

| Field | Meaning |
|---|---|
| `kind` | `actual` or `amortized`. Reports label every figure with it, and the two are never compared with each other |
| `period` | `{ name, from, to }`, dates as `YYYY-MM-DD`, both inclusive, or `null` when not recorded |
| `accounts` | `{ account, currency, total, scope?, group?, evidence }`: the total the provider reported for one account (Azure subscription) in one currency. An account billed in two currencies has two entries. With `scope: "group"` the total is for the resource group named in `group`, not the whole account, and is labelled so. An account that was not read, or had no cost, has no entry: never a zero |
| `items` | `{ node, target, via?, account, group, service, amount, currency, evidence }`: one billed amount for one resource and service |
| `history` | Optional. `{ account, from, to, currency, total, scope?, group?, evidence }`: the total of one earlier period, normally a calendar month, per account and currency. `scope: "group"` means the same as on `accounts`: the month is that group's total |
| `narrowed` | `true` when the graph is a selection: `items` then hold the selected resources only, and `accounts` and `history` only the accounts that are selected whole |

An item is matched to a node by resource ID, compared without case, because billing data usually writes IDs in lower case. `target` keeps the ID as the billing data wrote it.

| `node` | `via` | Meaning |
|---|---|---|
| a node `id` | `exact` | The billed resource is in the graph |
| a node `id` | `parent` | The billed resource is not in the graph but a parent is, for example a SQL database counted with its server. The nearest parent is used |
| `null` | absent | Nothing in the graph matches: the resource was deleted, is out of scope or could not be read. The amount is kept and reported as "not matched", never dropped |

Money rules, enforced by `src/analysis/cost.mjs` and its tests:

- Amounts in different currencies are never added, ranked or compared together. Every total, share and top list is per currency.
- A row without a currency takes its account's currency. When neither states one, the code is `XXX` and reports say "currency not stated".
- A total is the provider's account total when the graph has one. A total can exceed the amounts listed per resource (purchases without a resource, narrowed discovery). The difference is shown as "not attributed to a resource", not hidden.
- Azure amounts are pre-tax cost.
- Amounts are added in full precision and rounded to two decimals for display.

## Azure rules

`src/providers/azure/normalize.mjs`:

| Link | Field |
|---|---|
| Virtual machine to network interface | VM `properties.networkProfile.networkInterfaces[*].id`, and the interface's `properties.virtualMachine.id` |
| Network interface to subnet | `properties.ipConfigurations[*].properties.subnet.id` |
| Network interface to network security group | `properties.networkSecurityGroup.id` |
| Network interface to public IP address | `properties.ipConfigurations[*].properties.publicIPAddress.id` (no fixture yet) |
| Subnet to network security group | `properties.networkSecurityGroup.id` on the subnet (no fixture yet) |
| Virtual machine to managed disk | `properties.storageProfile.osDisk.managedDisk.id` and `dataDisks[*].managedDisk.id` (no fixture yet) |
| Virtual network contains subnet | `properties.subnets[*].id` on the virtual network |
| Child resource to parent, such as a VM extension | Inferred from the resource ID path when no field names the parent |
