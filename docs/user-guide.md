# User guide

Every command, by task. Each example runs as written from the SpartanAtlas folder against a fictional sample, so you can try it before you map anything real. On Windows PowerShell, type `npm.cmd` for `npm`.

```bash
INV=examples/azure-governance/inventory.json      # the sample most examples use (PowerShell: $INV = "examples/azure-governance/inventory.json")
```

`node bin/spartanatlas.mjs --help` lists every command and option. `node bin/spartanatlas.mjs help <command>` (or `<command> --help`) prints one command's purpose, its options and an example. An option a command does not accept is refused with one line, for example `--format does not apply to trace.` Everything except discovery reads the inventory file only and contacts nothing.

| Task | Command |
|---|---|
| [Check the installation](#check-the-installation) | `npm run doctor` |
| [Discover Azure](#discover-azure) | `npm run signin`, `npm run discover` |
| [Draw the diagrams](#draw-the-diagrams) | `render` |
| [Explore and search](#explore-and-search) | `explore`, `search` |
| [Trace dependencies and possible impact](#trace-dependencies-and-possible-impact) | `trace` |
| [List findings, with your own rules](#list-findings) | `findings` |
| [See who is assigned what](#see-who-is-assigned-what) | `access` |
| [See how each resource type is handled](#see-how-each-resource-type-is-handled) | `coverage` |
| [Write a report](#write-a-report) | `report` |
| [Write documentation for an audience](#write-documentation-for-an-audience) | `document` |
| [Export to other programs](#export-to-other-programs) | `export` |
| [Compare two inventories](#compare-two-inventories) | `diff` |
| [Keep a history](#keep-a-history) | `snapshot` |
| [Work on part of an inventory](#work-on-part-of-an-inventory) | `--subscription`, `--resource-group`, `--resource`, `--tag` |
| [Put your organisation on the output](#put-your-organisation-on-the-output) | `--organization`, `--logo`, `--accent`, `--classification` |
| [Automate](#automate) | `config`, `run`, `schedule print`, `serve` |
| [Inspect the graph](#inspect-the-graph) | `graph`, `validate` |

## Check the installation

```bash
npm run doctor
```

One line per item: Node.js, the diagram renderer, the icon package, and for discovery PowerShell, the Az modules and whether a sign-in is saved. It contacts nothing. The discovery lines are information: everything else works without them. See [Installation](installation.md).

## Discover Azure

Discovery is the only part that signs in. It is read-only and needs PowerShell 7 and the **Reader** role on what you read ([Authentication and permissions](authentication.md)). It writes one file to `inventories/`, which Git ignores.

```bash
npm run signin      # sign in on Microsoft's page, then choose a subscription
npm run discover    # every resource group in that subscription; writes inventories/<subscription>-<date>.json
```

| To read | Add to `npm run discover --` |
|---|---|
| One resource group | `-ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus` (the full resource ID from the portal's **Properties**; a bare name is refused) |
| Several subscriptions | `-SubscriptionId <id>,<id>` |
| Every enabled subscription the account can see | `-AllSubscriptions` |
| Every subscription under a management group | `-ManagementGroupId <name>` |
| Only resources with these tags | `-Tag env=prod,owner=team-a` (all must match; `-Tag env=` means the tag exists) |
| Only some resource types or regions | `-ResourceType Microsoft.Compute/virtualMachines,Microsoft.Network/virtualNetworks`, `-Location westus2` |
| Advisor, Policy, Defender for Cloud and role assignments | `-Governance` |
| Policy assignments and exemptions, secure score, Defender plans, role definitions, locks | `-GovernanceDetail` |
| What each resource cost | `-Cost` (needs Cost Management Reader), with `-CostPeriod`, `-CostType`, `-CostHistoryMonths` |
| Display names of the principals in role assignments | `-PrincipalNames` (needs directory read access; names of people are personal data) |
| Child records: DNS record sets, scale set instances, backup items and more | `-ResourceDetail` |
| Which targets Application Insights recorded your applications calling | `-RuntimeDependencies` (needs Log Analytics Reader) |
| The same options every time | `-Profile <file.json>` |
| The details report as a PDF straight away | `-Full`, or `npm run discover:full` |

Keep the `--`: without it npm keeps the option for itself and discovery never sees it. Discovery never reads more than you ask for, and a part Azure refuses is recorded as not read while the rest is written. Every option, the queries it sends and the endpoints it contacts are in [Azure discovery](azure-discovery.md).

These commands were not run while this guide was written: they need your own Azure sign-in. The [acceptance checklist](acceptance-checklist.md#part-2-live-checks-with-your-own-azure-sign-in) says what to look at when you run them.

Real inventories contain your resource names and addresses. Keep them out of issues and pull requests.

## Draw the diagrams

```bash
node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/vm-subnet/index.html
node bin/spartanatlas.mjs render $INV --out out/governance/index.html --jobs 4
```

Open the `index.html` it names. `render` writes:

- one interactive **architecture diagram** per resource group (in `groups/` when there are several), with every arrow labelled by the field that creates the link. A link to a resource in another group is drawn in both groups' diagrams, and that resource is marked "other group";
- the **atlas diagrams**: overview, hierarchy with access, one per subscription, network, identity, security, dependencies, links across boundaries, by region and by category;
- the **explorer**, the **details** page, the **executive summary**, the **network topology**, and, when the inventory has them, the **security and governance** and **cost** pages;
- the graph as `index.graph.json`.

The first sample has one resource group and takes a couple of seconds. The second has six resource groups with resources and takes a few minutes, because each architecture diagram is laid out by the layout engine; `--jobs <n>` lays out several at a time and does not change the output.

| Option | Effect |
|---|---|
| `--jobs <n>` | Architecture diagrams laid out at once (default: one core left free, at most 8) |
| `--compare <earlier.json>` | Mark what changed since an earlier inventory on the atlas diagrams |
| `--app-tag <tagName>`, `--app-pattern "<regex>"` | Add application diagrams, grouping resources by a tag value or a name pattern |
| `--detail overview\|standard\|full` | The detail level the atlas diagrams open with |
| `--layout <file.layout.json>` | Apply a layout you saved from an atlas diagram (repeatable) |
| `--diagram-template <file.json>` | Choose diagram types, overlays, colours and limits; the default is `examples/diagram-template.json` |
| `--no-atlas` | Leave the atlas diagrams out |
| `--no-classic` | Leave the architecture diagrams out and write everything else: atlas diagrams, details, explorer, index. Seconds instead of minutes on a large estate. Not together with `--no-atlas` (refused, exit code 1) |
| `--split auto\|always\|never` | Whether the all-resources details page is written as an index with one page per resource group (`auto`: above 2,000 resources) |
| `--no-findings-on-diagram` | Leave the security markers off the architecture diagrams |
| `--azure-icons <zip-or-folder>` | Use your own copy of Microsoft's icon package |
| `--title <text>` | The title on the pages |

```bash
node bin/spartanatlas.mjs render $INV --out out/governance/index.html --compare examples/azure-governance/baseline.json --app-tag owner
node bin/spartanatlas.mjs render $INV --out out/governance-atlas/index.html --no-classic     # no architecture diagrams: under a second on this sample
```

Each resource on an architecture diagram shows its key fact under its type: a VM's size, a network interface's private IP, a disk's size. Select a resource and its passport lists more key facts, its links, and a **Resource details** entry; select its icon to open its details directly.

![Details page for the fictional vm-web-01: key facts such as size Standard_B2s, Linux, the Ubuntu image, availability zone 1 and the admin user, then its links with the field behind each](../assets/screenshots/resource-details.png)

More: [Atlas diagrams](diagrams.md), [Network topology](network-topology.md), [Samples](samples.md#walk-through-the-smallest-sample).

## Explore and search

```bash
node bin/spartanatlas.mjs explore $INV --out out/governance-explore.html     # one offline page: search, filter, trace
node bin/spartanatlas.mjs search $INV web                                    # text in the name, type, ID or a tag value
node bin/spartanatlas.mjs search $INV --kind virtualmachines --region westus3
node bin/spartanatlas.mjs search $INV --tag owner=web-team --with-findings
node bin/spartanatlas.mjs search $INV --severity high --json
node bin/spartanatlas.mjs search $INV --min-cost 200                         # needs an inventory with cost; this sample has it
```

`search` prints each match with its resource ID and ends with a count ("14 resource(s) match."). `--min-cost` on an inventory without cost stops with exit code 3: a resource without cost data is not a resource that costs nothing.

## Trace dependencies and possible impact

```bash
node bin/spartanatlas.mjs trace $INV snet-web                        # what it depends on, and what could be affected by it
node bin/spartanatlas.mjs trace $INV vm-web-01 --to kv-prod-atlas    # the chain of links between two resources
node bin/spartanatlas.mjs trace $INV snet-web --depth 2 --json
```

The second command prints the chain: `vm-web-01 —runs as managed identity→ id-web`, then `id-web —holds a role on→ kv-prod-atlas`. The result is potential impact read from configuration, not a prediction. More: [Explore, search, trace and compare](intelligence.md#trace-dependencies-and-possible-impact).

## List findings

```bash
node bin/spartanatlas.mjs findings $INV                                  # 23 findings in this sample
node bin/spartanatlas.mjs findings $INV --kind unused
node bin/spartanatlas.mjs findings $INV --kind exposure --severity high,medium
node bin/spartanatlas.mjs findings $INV --category reliability
node bin/spartanatlas.mjs findings $INV --rules examples/rules/example-rules.json    # adds the results of your own rules
```

A finding is **reported** (Azure Advisor, Azure Policy or Defender for Cloud said so; needs discovery with `-Governance`) or **potential** (SpartanAtlas read a setting; it may be intended). Results of your own rule file are potential findings labelled "Your own rule"; they are your organisation's checks, not a compliance certification. A part of governance that was not read is named below the list and is never shown as "no findings". More: [Findings](intelligence.md#findings), [Your own rules](documentation.md#your-own-rules).

## See who is assigned what

```bash
node bin/spartanatlas.mjs access $INV kv-prod-atlas                      # a resource
node bin/spartanatlas.mjs access $INV rg-prod-data                       # a resource group
node bin/spartanatlas.mjs access $INV "Atlas Outfitters Production"      # a subscription
node bin/spartanatlas.mjs access $INV                                    # every assignment: principal, scope, role
```

Role assignments on the scope and inherited from the scopes above it, with the policy assignments, exemptions and locks that reach it. **Assigned is not effective**: deny assignments, conditions, group membership and Privileged Identity Management are not read. On an inventory without role assignments it says they were not read, which is not the same as none. More: [Security and governance](security-and-governance.md#governance-detail).

## See how each resource type is handled

```bash
node bin/spartanatlas.mjs coverage                 # the whole matrix: 151 types recognised
node bin/spartanatlas.mjs coverage $INV            # the types in this inventory, and the limits that apply to them
node bin/spartanatlas.mjs coverage $INV --json
```

A type that is not listed is still read, listed, drawn with a generic icon and shown in every report. More: [Azure coverage](azure-coverage.md).

## Write a report

```bash
node bin/spartanatlas.mjs report $INV --type summary                      # out/reports/inventory-summary-report.html and .pdf
node bin/spartanatlas.mjs report $INV --type governance --html-only       # no PDF, no browser needed
node bin/spartanatlas.mjs report $INV --type all                          # details, summary, governance, audit, network, and cost when the inventory has it
node bin/spartanatlas.mjs report $INV --type cost --cost-tag owner --out out/cost-by-owner.pdf
node bin/spartanatlas.mjs report $INV --type details --split always --html-only --out out/details/details.pdf   # an index and one page per resource group
```

| `--type` | Report |
|---|---|
| `details` (default) | Every resource: key facts, links and all properties |
| `summary` | Executive summary |
| `governance` | Security and governance |
| `audit` | IT audit evidence, each statement with its source field |
| `network` | Network topology |
| `cost` | Cost for the period discovery read; needs an inventory read with `-Cost` |

Above 2,000 resources the details report is written as an index with one page per resource group, in a folder beside it, because one page of that size is slow or impossible to open; `--split always` and `--split never` decide it yourself ([details](reports-and-exports.md#a-large-details-report-is-split)).

The PDF is printed by Chrome, Edge, Chromium or Brave on your computer. Without one the HTML is still written, the command says "PDF not written" and ends with exit code 4; `--html-only` skips the PDF. More: [Reports and exports](reports-and-exports.md).

**Secrets are hidden.** A value whose property name or content looks like a password, key, token, credential or connection string is replaced with "[secret: value not shown]" in every page, report and export. The match is by name and shape, so it is a strong filter, not a guarantee: read a report before you share it.

## Write documentation for an audience

```bash
node bin/spartanatlas.mjs document --list                                 # every section and profile
node bin/spartanatlas.mjs document $INV --profile security                # HTML, Word and Markdown in out/documents/inventory/
node bin/spartanatlas.mjs document $INV --profile executive --format all  # also the PDF
node bin/spartanatlas.mjs document $INV --sections overview,network,findings --format md
node bin/spartanatlas.mjs document $INV --profile auditor --compare examples/azure-governance/baseline.json
node bin/spartanatlas.mjs document $INV --template examples/templates/security-review.json
```

Nine profiles (`it-admin`, `it-management`, `cloud-architect`, `security`, `auditor`, `executive`, `msp`, `consultant`, `full`) choose from twenty sections. The `changes` section needs `--compare`; without it the command says it was left out. More: [Technical documentation](documentation.md).

## Export to other programs

```bash
node bin/spartanatlas.mjs export $INV                                  # every format except PNG, in out/exports/inventory/
node bin/spartanatlas.mjs export $INV --format xlsx,csv --out out/my-export
node bin/spartanatlas.mjs export $INV --format all                     # adds PNG; needs a browser
node bin/spartanatlas.mjs export $INV --format drawio --plain-shapes   # labelled rectangles instead of draw.io's Azure shapes
```

| Format | File | Open it with |
|---|---|---|
| `xlsx` | `inventory.xlsx`, one sheet per table | Excel, LibreOffice Calc |
| `csv` | `csv/inventory-<table>.csv` | Any spreadsheet or script |
| `drawio` | `inventory.drawio`, editable | draw.io / diagrams.net |
| `vsdx` | `inventory.vsdx`, editable | Visio. Checked in LibreOffice Draw only |
| `docx` | `inventory.docx`, editable | Word. Checked in LibreOffice Writer only |
| `svg`, `png` | `svg/NN-<page>.svg`, `png/NN-<page>.png`, one per diagram page | A browser or image viewer |
| `json` | `inventory.json`, the graph and the tables (`spartanatlas.export/v1`) | Scripts |

More: [Reports and exports](reports-and-exports.md#exports).

## Compare two inventories

```bash
node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json $INV               # out/reports/baseline-to-inventory-change-report.html and .pdf
node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json $INV --json
```

It prints a summary ("resources: 3 added, 3 removed, 4 modified", links, role assignments, findings, cost) and writes the change report. Resources that the later inventory did not read are listed as not compared, never as removed. More: [Compare two inventories](intelligence.md#compare-two-inventories).

## Keep a history

```bash
STORE=out/history
node bin/spartanatlas.mjs snapshot save examples/azure-governance/baseline.json --label "baseline" --store $STORE
node bin/spartanatlas.mjs snapshot save $INV --label "current" --store $STORE
node bin/spartanatlas.mjs snapshot list --store $STORE
node bin/spartanatlas.mjs snapshot compare --store $STORE --html-only          # the two most recent
node bin/spartanatlas.mjs snapshot compare --since 2026-11-01 --store $STORE --html-only
node bin/spartanatlas.mjs snapshot timeline --store $STORE
node bin/spartanatlas.mjs snapshot report --store $STORE                       # out/reports/snapshot-history.html
node bin/spartanatlas.mjs snapshot prune --keep 1 --store $STORE               # shows what would go; add --yes to delete
node bin/spartanatlas.mjs snapshot export --all --out out/history.zip --store $STORE
node bin/spartanatlas.mjs snapshot verify --store $STORE
```

Without `--store` the folder is `$SPARTANATLAS_SNAPSHOTS`, or `./snapshots`. A snapshot is a full, unfiltered copy of the inventory: keep the store private. Nothing is deleted unless you run `prune` with `--yes`. More: [Snapshot history](snapshots.md).

## Work on part of an inventory

`render`, `explore`, `report`, `document`, `export`, `search`, `findings`, `run` and `serve` accept:

```bash
node bin/spartanatlas.mjs export $INV --resource-group rg-prod-web --format xlsx
node bin/spartanatlas.mjs report $INV --type governance --subscription "Atlas Outfitters Production" --html-only
node bin/spartanatlas.mjs export $INV --resource vm-web-01 --format drawio
node bin/spartanatlas.mjs findings $INV --tag env=prod
```

`--subscription` and `--resource-group` are Azure's names for the neutral `--account` and `--group`; both spellings work. A group, subscription or resource name that is not in the inventory ends with exit code 3 and lists the names that are. A selection that holds no resource (a tag nothing has) ends with exit code 3 on the commands that write output; `findings` and `search` print "No resource matches that selection." and their usual answer, with exit code 0. `access`, `trace`, `diff` and `coverage` do not narrow and refuse these options.

## Put your organisation on the output

```bash
node bin/spartanatlas.mjs report $INV --type summary --html-only --organization "Contoso Managed Services" --classification "Internal"
node bin/spartanatlas.mjs document $INV --profile msp --organization "Contoso Managed Services" --logo assets/brand/spartanatlas-helm.png --accent "#0b5cab"
```

The name, logo, accent colour and classification label appear on the cover and running header of every report and document, beside "Generated with SpartanAtlas". Any accent colour can be used and none gives a warning: text on the dark cover uses a lighter version of it where needed and Word headings a darker one, so `#0b5cab` is a lighter blue on the cover and itself in Word. They can also come from `branding` in `spartanatlas.config.json`. More: [Branding](documentation.md#branding).

## Automate

```bash
node bin/spartanatlas.mjs config init --config out/my.config.json            # a starting file with fictional names
node bin/spartanatlas.mjs config validate --config out/my.config.json
node bin/spartanatlas.mjs run $INV --no-config --no-diagrams --out out/run   # reports and exports with the defaults, and run.json
node bin/spartanatlas.mjs schedule print --every day --at 23:30 --no-discover   # prints entries; installs nothing
node bin/spartanatlas.mjs serve $INV --port 8080                             # read-only API on 127.0.0.1; Ctrl+C stops it
```

`config init` without `--config` writes `spartanatlas.config.json` in the current folder. A file there is then used by every command without being named; one line on stderr says so, and `--no-config` ignores it. `run` never runs discovery or signs in. `serve` prints a token at start; send it as `Authorization: Bearer <token>`:

```bash
curl -H "Authorization: Bearer <token>" http://127.0.0.1:8080/v1/summary
```

More: [Automation](automation.md), including exit codes, `run.json`, logging and Docker.

## Inspect the graph

```bash
node bin/spartanatlas.mjs graph $INV --out out/governance.graph.json
node bin/spartanatlas.mjs validate out/governance.graph.json          # "valid spartanatlas.graph/v1"
```

The provider-neutral graph that everything else is built from, with the evidence for every link. More: [Graph format](graph-format.md).

## Official Azure icons

Microsoft permits use of its Azure architecture icons in architectural diagrams, training materials and documentation. Its terms do not clearly cover bundling the icons in this repository, so you supply them:

```bash
npm run icons:azure   # shows the terms; rerun with -- --accept-microsoft-icon-terms to download
```

You can also pass your own copy of the ZIP or extracted folder with `--azure-icons <path>`. Icons are embedded in the HTML you generate, so it never fetches them from another host. See [icons](icons.md).
