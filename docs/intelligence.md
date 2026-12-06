# Explore, search, trace and compare

Everything on this page reads an inventory file you already have. Nothing contacts Azure, and nothing leaves your computer. The examples use the fictional sample in `examples/azure-governance/`.

```bash
INV=examples/azure-governance/inventory.json
```

## The explorer

```bash
node bin/spartanatlas.mjs explore $INV            # writes out/inventory.explore.html
```

`render` writes the same page as `explore.html` beside the diagrams and links it from the index. It is one HTML file that works offline:

- **Search** by name, type, resource ID, IP address or tag (`env=prod`).
- **Filter** by subscription, resource group, type, region, tag and finding severity, or show only resources linked to another resource group.
- **Select a resource** to see its facts, tags and findings, a small graph of what it depends on and what depends on it (select a neighbour to move to it), and three lists: what it depends on, what could be affected, and every link with the field that states it.

## Search

```bash
node bin/spartanatlas.mjs search $INV web                       # text in the name, type, ID or a tag value
node bin/spartanatlas.mjs search $INV --kind virtualmachines --region westus3
node bin/spartanatlas.mjs search $INV --tag owner=web-team --with-findings
node bin/spartanatlas.mjs search $INV --severity high --json
node bin/spartanatlas.mjs search $INV --min-cost 200            # needs an inventory read with -Cost
```

`--kind` takes a type (`microsoft.compute/virtualmachines`), its last part or its label. `--category` takes compute, network, security, storage, identity, data, integration, management or other. `--unresolved` also lists resources that a field names but the inventory does not contain. `--min-cost <n>` keeps resources that cost at least `n` in the period in one currency (currencies are never added) and prints the amount; it stops with a message when the inventory has no cost data, because a resource without cost data is not a resource that costs nothing.

## Trace dependencies and possible impact

```bash
node bin/spartanatlas.mjs trace $INV snet-web                   # what it depends on, what could be affected
node bin/spartanatlas.mjs trace $INV vm-web-01 --to kv-prod-atlas   # the chain of links between two resources
node bin/spartanatlas.mjs trace $INV snet-web --depth 2 --json
```

Give a name or a full resource ID. When a name matches more than one resource, the command lists their IDs and asks for one.

Tracing follows links in the direction of dependence: a virtual machine depends on its network interface, the interface on its subnet, the subnet on its network. "What could be affected" is the reverse walk, often called the blast radius. The direction for every kind of link, with the reasoning, is in [src/analysis/trace.mjs](../src/analysis/trace.mjs). A peering or a private DNS link reaches the network at its far end and stops there, so losing one spoke network does not list the whole hub and every other spoke as affected.

Read the result for what it is:

- It is **potential impact, read from configuration**. It is not a prediction. A dependent can have a fallback the inventory does not show.
- An entry marked **inferred** was reached through a link that no field states directly, or through a resource that was not read. Entries without the mark follow stated fields only.
- Resources the account could not read are not in the inventory, so they are not in the result.

## Links across resource groups and subscriptions

Links are found the same way inside a group, between groups and between subscriptions: a field on one resource names the other by its fully qualified ID. The executive summary lists links that cross a boundary, the explorer has a filter for them, and the Excel and CSV `Links` table has "Crosses resource group" and "Crosses subscription" columns. A link to a resource the inventory does not contain is kept and marked "not in inventory".

## Findings

```bash
node bin/spartanatlas.mjs findings $INV
node bin/spartanatlas.mjs findings $INV --kind unused            # unattached and unused resources
node bin/spartanatlas.mjs findings $INV --kind exposure --severity high,medium
```

A finding has a **source** and a **certainty**:

| Certainty | Source | Meaning |
|---|---|---|
| reported | Azure Advisor, Azure Policy, Microsoft Defender for Cloud | The Azure service said so. Needs discovery with `-Governance` |
| potential | SpartanAtlas configuration check | A setting SpartanAtlas read in the inventory that often matters. It may be intended |
| potential | Your own rule | A rule from a file you give with `--rules`. It is your organisation's check, not a standard or a certification ([Your own rules](documentation.md#your-own-rules)) |

SpartanAtlas never tests, scans or connects to a resource. Its own checks read named fields only and say "may be reachable" or "looks unattached", never "is exposed" or "is unused". The checks, in [src/providers/azure/checks.mjs](../src/providers/azure/checks.mjs):

| Kind | Checks |
|---|---|
| `exposure` | Network security group rules that allow inbound traffic from any address to management ports (SSH, Remote Desktop, WinRM), database ports, web ports or every port; a virtual machine with a public IP address; storage accounts that allow anonymous blob access, any network, HTTP or TLS below 1.2; SQL servers with public network access, old TLS or firewall rules open to every address; key vaults reachable from any network or without purge protection; other services with public network access enabled; container registry admin account; Redis without TLS; web apps with HTTP, old TLS or FTP; Linux virtual machines with password sign-in |
| `unused` | Managed disks, network interfaces, public IP addresses, network security groups and route tables that nothing uses; load balancers with no back-end members; App Service plans with no apps; empty resource groups |
| `permission` | Owner, Contributor, User Access Administrator or Role Based Access Control Administrator assigned at subscription, management group or root scope |

When a part of governance discovery was denied, unavailable or not requested, every report says so in its "What was read" table. A missing part is never shown as "no findings".

On the architecture diagrams, resources with a reported security finding or a potential exposure carry a marker (▲ reported, △ potential, with the highest severity), explained on each diagram and in [Security and governance](security-and-governance.md#security-markers-on-the-diagrams). The broad-role finding names the principal when discovery read display names (`-PrincipalNames`).

## Compare two inventories

```bash
node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json $INV
node bin/spartanatlas.mjs diff earlier.json later.json --json
```

Writes the infrastructure change report to `out/reports/` as HTML and PDF and prints a summary:

- resources **added**, **removed** and **modified**, matched by fully qualified resource ID;
- every changed **property**, with its value before and after, sorted into network, security, identity, size, tags and other; network, security and identity changes are listed first;
- **links** added and removed;
- **role assignments** added and removed;
- **findings** that are new or resolved;
- **cost** per resource, when both inventories carry cost that can be compared: the same kind (actual or amortized) and periods of the same length or two whole calendar months. The largest changes are listed per currency. When cost cannot be compared, a note says why and no rise or fall is shown.

Fields that change on their own, such as provisioning state, timestamps, ETags and usage counters, are ignored; [the full list](snapshots.md#fields-that-change-by-themselves) is documented. Tag changes are also listed on their own, and the summary counts changes under network, security, identity, tags and other. When the later inventory could not read part of its scope, resources it did not read are listed as not compared, never as removed ([details](snapshots.md#a-partial-resource-list-is-not-a-list-of-deletions)). A secret value shows as "[secret: value not shown]" on both sides. If the two inventories cover different scopes, the report says so first, because a resource can look removed when it was only out of scope.

To keep a history, save each inventory as a snapshot: `spartanatlas snapshot save <inventory.json>`. Then `snapshot compare`, `snapshot compare --since <date>`, `snapshot timeline` and `snapshot report` work on the history, in a folder you choose and with retention you set. See [Snapshot history](snapshots.md). Running discovery on a schedule is described in [Azure discovery](azure-discovery.md#scheduled-discovery).

## Narrow any command to part of an inventory

`render`, `explore`, `report`, `export`, `search` and `findings` accept:

| Option | Selects |
|---|---|
| `--subscription <id-or-name>` | One subscription |
| `--resource-group <name>` | One resource group. Add `--subscription` when two subscriptions have a group with the same name |
| `--resource <id-or-name>` | One resource |
| `--tag name=value` | Resources with the tag. Repeat it, or separate with commas, to require several. `--tag name` means the tag exists |

Resources that a selected resource links to are kept as context and marked as outside the selection.
