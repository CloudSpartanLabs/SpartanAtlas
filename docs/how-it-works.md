# How it works

SpartanAtlas has two halves that share nothing but a file. Discovery reads the provider and writes an inventory. Everything else reads the inventory and writes output. No output command contacts anything.

```
 discovery (PowerShell)          inventory.json                 adapter + provider profile            graph
 discovery/azure/        ──▶  spartanatlas.azure-     ──▶  src/providers/azure/normalize.mjs  ──▶  spartanatlas.graph/v1
 signs in, reads Azure        inventory/v1                  relations, checks, facts, profile      nodes, links with evidence,
                              (or a fictional fixture)                                              groups, containers, findings,
                                                                                                    permissions, governance, costs
                                                                          │
              ┌───────────────────────────────┬───────────────────────────┼──────────────────────────┬──────────────────────────┐
              ▼                               ▼                           ▼                          ▼                          ▼
        analysis                        diagrams                      reports and documents       exports                 automation
        src/analysis/                   src/render/                   src/report/                 src/export/             src/automation/, src/server/,
        trace, impact, search,          architecture diagrams         details, summary,           xlsx, csv, drawio,      src/snapshot/
        summary, diff, access,          (Archify), atlas diagrams,    governance, audit,          vsdx, docx, svg, png,   run, config, schedule print,
        cost, user rules                explorer, index               network, cost, change,      json, markdown          serve, snapshot store
                                                                      document sections
```

1. **Discovery** (`discovery/azure/`, PowerShell 7 with Az.Accounts and Az.ResourceGraph) signs in and reads Azure Resource Graph, and on request Cost Management, Microsoft Graph and Log Analytics. It writes one inventory file and records, per part, whether it was read ([Azure discovery](azure-discovery.md), [Inventory format](inventory-format.md)).
2. **The adapter** (`src/providers/azure/`) turns the inventory into the provider-neutral graph: it finds links in resource fields and records the field, its JSON pointer and its line as evidence; it builds findings from what Azure's services reported and from its own configuration checks; it maps role assignments to scopes.
3. **The provider profile** (`src/providers/azure/profile.mjs`) holds every Azure word and key the shared code needs. Shared code asks the profile and never spells a provider's term.
4. **The graph** ([Graph format](graph-format.md)) is the only thing the rest reads, together with the inventory records for properties and key facts.
5. **Analysis** answers questions over the graph: what a resource depends on, what could be affected, what changed between two inventories, who is assigned what, what cost what.
6. **Outputs** are written as files on your computer: diagrams, pages, reports, documents, exports.

## Module map

| Folder | What is in it |
|---|---|
| `bin/spartanatlas.mjs` | The command line: option parsing, `render`, `graph`, `validate`, `doctor`, and the registration of every other command |
| `src/cli/` | One file per command area: `commands.mjs` (report, export, explore, diff, search, trace, findings), `access.mjs`, `coverage.mjs`, `diagrams.mjs` (atlas options), `document.mjs`, `export-formats.mjs`, `rules.mjs`, `snapshot.mjs`, `automation.mjs` (run, config, schedule, serve), `size-guard.mjs` |
| `src/providers/registry.mjs`, `generic-profile.mjs` | Picks the adapter and the profile for an inventory or graph; the neutral profile every provider profile is shaped like |
| `src/providers/azure/` | `normalize.mjs` (inventory to graph), `relations.mjs` (relationship rules, each with its documentation page), `types.mjs` (type catalogue and icons), `facts.mjs` and `facts-coverage.mjs` (key facts), `checks.mjs` (configuration checks), `governance.mjs`, `network.mjs`, `detail.mjs` (child records), `coverage.mjs` (the coverage matrix), `profile.mjs` |
| `src/graph/` | `graph.mjs` (the format and its validation), `filter.mjs` (narrowing to an account, group, resource or tag), `split.mjs` (one graph per group), `governance.mjs`, `child-records.mjs` |
| `src/analysis/` | `trace.mjs` (dependencies and possible impact), `search.mjs`, `summary.mjs`, `diff.mjs` (comparison, volatile fields, partial lists), `access.mjs` (assignments at or above a scope), `cost.mjs`, `rules.mjs` (your own rules), `section-status.mjs` (what was read) |
| `src/render/` | `archify.mjs`, `archify-ir.mjs`, `pool.mjs`, `viewer.mjs` (architecture diagrams through the vendored Archify, several at a time); `atlas-*.mjs` (the atlas diagrams, drawn by SpartanAtlas); `explorer-page.mjs`, `index-page.mjs`, `diagram-findings.mjs` (security markers), `icons.mjs`, `csp.mjs` |
| `src/report/` | `shell.mjs` (the page frame, escaping, tables), `pages.mjs` (summary, governance, audit, change), `details-page.mjs`, `network-page.mjs`, `cost-page.mjs`, `governance-sections.mjs`, `sections.mjs` and `document.mjs` (documentation sections and profiles), `document-template.mjs`, `branding.mjs`, `pdf.mjs` (printing with a local browser), `facts.mjs` (key facts and the secret filter) |
| `src/export/` | `tables.mjs` and `governance-tables.mjs` (the tables every tabular format shares), `xlsx.mjs`, `csv.mjs`, `drawio.mjs`, `vsdx.mjs`, `docx.mjs`, `markdown.mjs`, `json.mjs`, `diagram-scene.mjs` and `image.mjs` (SVG and PNG) |
| `src/snapshot/` | `store.mjs` (the snapshot folder, manifest, lock, integrity, import and export), `history-page.mjs` |
| `src/automation/` | `config.mjs` (`spartanatlas.config.json`), `run.mjs` (the unattended pipeline and `run.json`), `log.mjs` (structured logs and the `SA_*` error codes) |
| `src/server/api.mjs` | The optional local REST API |
| `src/util/` | Zip reading and writing, JSON with line numbers, safe terminal output, the child-process environment without credentials |
| `discovery/azure/` | `Connect-SpartanAtlasAzure.ps1` (sign-in), `Invoke-SpartanAtlasAzureDiscovery.ps1` (the run), `SpartanAtlas.AzureDiscovery.psm1` (queries, paging, retries, sections), `tests/` (Pester) |
| `vendor/archify/`, `vendor/icons/` | Fetched by `npm run setup` and `npm run icons:azure`; not in the repository ([THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)) |

## Data formats

Every file SpartanAtlas reads or writes as data names its format and version, so a later version can tell what it is reading.

| Format | Written by | Described in |
|---|---|---|
| `spartanatlas.azure-inventory/v1` | Discovery | [Inventory format](inventory-format.md) |
| `spartanatlas.graph/v1` | `graph`, `render` (`.graph.json`) | [Graph format](graph-format.md), `schemas/spartanatlas-graph.schema.json` |
| `spartanatlas.export/v1` | `export --format json` | [Reports and exports](reports-and-exports.md#json-json), `schemas/spartanatlas-export.schema.json` |
| `spartanatlas.snapshots/v1` | `snapshot` (the store's `index.json`) | [Snapshot history](snapshots.md#what-the-manifest-records) |
| `spartanatlas.config/v1` | `config init` (`spartanatlas.config.json`) | [Automation](automation.md#configuration) |
| `spartanatlas.run/v1` | `run` (`run.json`) | [Automation](automation.md#runjson) |
| `spartanatlas.rules/v1` | You: a file of your own rules | [Technical documentation](documentation.md#your-own-rules) |
| `spartanatlas.document-template/v1` | You: a document template | [Technical documentation](documentation.md#templates) |
| `spartanatlas.diagram-template/v1`, `spartanatlas.layout/v1` | You, or **Save layout** in an atlas diagram | [Atlas diagrams](diagrams.md) |

Only the graph and the JSON export have a JSON Schema file. The others are validated by the code that reads them and described on the page listed.

## Where secrets are removed

| Stage | What happens |
|---|---|
| Discovery | Writes what Azure returned. It never reads Key Vault secrets, keys or certificates, storage keys or connection strings. With `-ResourceDetail` it removes the properties Azure defines as places for secrets (`appSettings`, `connectionStrings`, `protectedSettings` and so on) before writing. With `-PrincipalNames` it keeps only the ID, display name and kind. With `-RuntimeDependencies` it cuts a target down to a host or server name |
| The inventory file, a snapshot store, a snapshot `.zip` | **Not filtered.** They hold the inventory as written. Keep them private |
| The adapter | Text that comes from Azure findings and from the free-text fields of the governance, runtime and container sections passes through the filter when the graph is built |
| Every page, report, document, export, API response and log line | Passes through `redact()` and `redactText()` in [src/report/facts.mjs](../src/report/facts.mjs): a value whose property name or content looks like a password, key, token, credential or connection string is replaced with `[secret: value not shown]`. Only the property name is kept |

The filter matches names and shapes. It is a strong filter, not a guarantee: read a report before you share it. [SECURITY.md](../SECURITY.md) has the threat model.

## Layers

| Layer | Knows about | Does not know about |
|---|---|---|
| Discovery (`discovery/azure/`) | Azure sign-in and Azure Resource Graph | Graphs, reports |
| Provider adapter (`src/providers/azure/`) | Azure types, fields and checks | Rendering |
| Graph (`src/graph/`) | Nodes, links, groups, containers, findings, permissions | Any provider |
| Provider profile (`src/providers/azure/profile.mjs`) | Azure's words: what an account, a group and a container are called, who reports findings, the discovery options | Rendering, the graph |
| Analysis, diagrams, reports, exports, explorer, snapshots, automation, local API | The graph, and the profile for every word that belongs to a provider | Azure |

Adding a provider means adding discovery, an adapter that produces the same graph, and a profile: containers map to management groups and organizations, accounts to subscriptions and projects, groups to resource groups and folders.

### Provider profiles

The shared code (`src/graph`, `src/analysis`, `src/export`, `src/report`, `src/render`, `src/cli`, `src/snapshot`, `src/automation`, `src/server`) contains no provider's words. When a report needs to say "subscription", it asks the profile of the graph it is writing about:

```js
import { profileOf } from '../providers/registry.mjs';
const profile = profileOf(graph);          // by the provider the graph names
const t = profile.terms;                   // t.account is "subscription" for Azure, "account" otherwise
```

`src/providers/registry.mjs` picks the profile:

| The graph, inventory or comparison names | Profile used |
|---|---|
| a provider that has a profile (`azure`) | that provider's (`src/providers/azure/profile.mjs`) |
| a provider without one | the generic profile (`src/providers/generic-profile.mjs`): "account", "group", "organizational container", "provider service" |
| no provider at all (a helper called with nothing, a file from before providers were named) | the default provider's, so earlier callers keep their wording |

A profile is data and a few small pure functions. It holds the terms, the keys of table columns and JSON fields, the labels of finding sources, the parts of discovery in their order with the option that requests each, the readers for the provider's inventory scope, the key facts per resource type, the network roles of resource types, the draw.io shapes and icons, and the command-line aliases. The full list is in [Develop and test](development.md#adding-a-provider).

For Azure inventories the output is what it was before profiles existed. `test/provider-neutral.test.mjs` keeps it that way from the other side: it fails when a provider's word appears in shared code, and it runs a fictional provider through the reports and exports and checks that only neutral words come out.

- **Discovery** (`discovery/azure/`) only talks to Azure. It knows nothing about graphs or diagrams.
- **The graph** ([docs/graph-format.md](graph-format.md)) has stable scoped IDs, types, display names, directed links, and evidence for each link: the field, its JSON pointer and its line in the inventory.
- **Rendering** uses the official [Archify](https://github.com/tt-a1i/archify) renderer. SpartanAtlas validates the diagram input with Archify before rendering, adds icons and a few viewer adjustments (`src/render/viewer.mjs`, [ADR 0004](decisions/0004-viewer-adjustments.md)), then runs Archify's output check.

## Privacy

SpartanAtlas runs on your machine. Discovery contacts Microsoft Entra ID (to sign in) and Azure Resource Manager (to query Azure Resource Graph, and with `-Cost` and `-GovernanceDetail` Cost Management and management locks). Two options contact one more service each: `-PrincipalNames` asks Microsoft Graph for display names, and `-RuntimeDependencies` asks the Log Analytics query API. The list is in [Azure discovery](azure-discovery.md#endpoints-contacted). Every other command reads the inventory file and contacts nothing: diagrams, reports, exports and the explorer are generated locally and load nothing from the network. The optional local API (`serve`) listens on this computer only unless you say otherwise. Inventories and diagrams stay where you write them. Discovery turns off Az PowerShell data collection for its own process. SpartanAtlas sends no telemetry.

AI features are not part of SpartanAtlas. If they are added, they will be off unless you turn them on, they will run on your own computer, and an inventory will never be sent to an external service ([roadmap](roadmap.md#optional-local-ai)).
