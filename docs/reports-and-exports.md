# Reports and exports

All of these are written on your computer from an inventory file. Secrets are hidden: a value whose property name or content looks like a password, key, token or connection string is replaced with "[secret: value not shown]" in every report and export. The match is by name and shape, so read a report before you share it.

## Reports

```bash
node bin/spartanatlas.mjs report <inventory.json> --type <type>     # HTML and PDF in out/reports/
node bin/spartanatlas.mjs report <inventory.json> --type all
node bin/spartanatlas.mjs report <inventory.json> --type cost --cost-tag owner   # cost, with a breakdown by one tag
node bin/spartanatlas.mjs diff <earlier.json> <later.json>          # the change report
```

| `--type` | Report | For |
|---|---|---|
| `details` (default) | Every resource: key facts, links and all properties, by resource group | Engineers, handover |
| `summary` | Executive summary: counts by category, type, region and subscription, the management group and subscription hierarchy, high and medium findings, links across boundaries, what was read | Managers |
| `governance` | Security and governance: findings reported by Azure Advisor, Policy and Defender for Cloud, possible exposure, possibly unused resources, role assignments, what was read. With governance detail (`-GovernanceDetail`): Advisor by category, policy assignments, initiatives, compliance and exemptions, the Defender for Cloud secure score and plans, role definitions, access assigned at or above each scope, the access matrix and management locks ([Security and governance](security-and-governance.md#governance-detail)) | Security and operations |
| `audit` | IT audit evidence: scope, method, the inventory file's SHA-256, coverage, resource inventory, role assignments, findings and relationships, each with the field and line it was read from | Auditors |
| `network` | Network topology: networks, subnets and what is placed in them, peerings, gateways, next hops and public addresses | Network engineers |
| `cost` | Cost: totals per currency, month by month, by subscription, resource group, service, location, resource type and tag, the most expensive resources, potential savings, Advisor cost recommendations, cost that matched no resource. Needs an inventory read with `-Cost` | Finance, owners |
| (from `diff`) | Infrastructure change: resources, properties, links, role assignments and findings that changed between two inventories | Change review |

Each report has the same cover, a "Confidential" note, page headers and "Page N of M" footers. `--html-only` skips the PDF. The PDF is printed by Chrome, Edge, Chromium or Brave in headless mode from the local file ([Platforms](platforms.md#pdf-reports)); without a browser the HTML is still written, the command says "PDF not written" and ends with exit code 4 ([Troubleshooting](troubleshooting.md#reports-documents-and-exports)). `--out <file.pdf>` names one report; with `--type all` leave it out.

### A large details report is split

One page with a section for every resource is slow to open at 10,000 resources and does not open at 50,000 ([Performance and scale](performance.md)). So when the details report covers more than 2,000 resources and child records in more than one resource group, it is written as one page per resource group, in a folder named after the report (`inventory-report-groups/` beside `inventory-report.html`), and the file you asked for becomes a small index: every resource group with its counts, linked to its page. The command says that it did this and why. Each page links back to the index, and all of them are offline files like every other report.

`--split always` splits whatever the size, `--split never` writes the single page (with a note of its size when it is 50 MB or more), `--split auto` is the default. Below the threshold nothing changes. With a PDF asked for, each page is printed to its own PDF beside it, which takes a browser start per resource group; `--html-only` skips that. The details page that `render` writes for all resources follows the same rule and links to the per-group details pages it already writes. `document` is not affected: its resource pages stop at a fixed number by detail level and say so.

`render` also writes the summary, network and governance pages beside the diagrams and links them from the index, and the cost page when the inventory has cost. `--type all` includes the cost report only when the inventory has cost.

For longer, structured documentation built from named sections (profiles for administrators, architects, security, auditors, executives and others; HTML, PDF, Word and Markdown; your own templates), see [Technical documentation](documentation.md). Your organisation's name, logo, accent colour and classification label can stand on every report beside "Generated with SpartanAtlas": `--organization`, `--logo`, `--accent`, `--classification`, or `branding` in the configuration file ([Branding](documentation.md#branding)).

Reports use careful wording on purpose. "Reported" means an Azure service said it. "Potential" means SpartanAtlas read a setting; it may be intended. Blast-radius and dependency statements are possible impact, not confirmed impact. A part of discovery that was denied, unavailable or not requested is named in the "What was read" table and is never shown as a clean result.

### The cost report

Cost is in an inventory only when discovery was run with `-Cost` ([Azure discovery](azure-discovery.md#cost)). The report shows what the billing data reported for one period. It is history: not a forecast, a budget or an invoice. It is built and tested with fictional data.

| Section | What it shows |
|---|---|
| Totals | One total per currency, the period, and whether the figures are actual or amortized cost |
| Month by month | Bars and a table per currency when the inventory carries earlier months, and the latest month against the one before. Only complete calendar months read for every subscription are compared |
| By subscription, resource group, service and category, location, resource type | Where the amount went. A resource type is not a billing service: a virtual machine is billed under several services |
| Most expensive resources | The first 15, with the share of the total in the same currency |
| By tag | With `--cost-tag <name>`: one row per tag value, plus "untagged". The tag name is matched without case |
| Potential savings | What resources with an "unused" finding cost in the period. A ceiling for a similar period, not a confirmed saving: check each resource first |
| Azure Advisor cost recommendations | Advisor's Cost category, when the inventory was read with `-Governance`, beside what each resource cost. The inventory does not carry Advisor's own savings estimate |
| Cost of resources with possible exposure | Context only. It says nothing about savings |
| Cost not matched | Amounts billed for resources that are not in the inventory: deleted, out of scope or unreadable |

Rules the report keeps:

- **Currencies are never added together.** With two currencies there are two totals, two rankings and no combined figure.
- **Missing is not zero.** When cost was not requested, was denied or is not available for the offer type, the report says so and shows no amounts. When only some subscriptions could be read, it says "partly read" and lists what was read.
- **A missing month is not zero.** When earlier months were read only in part (`sections.costHistory`), the trend says "partly read" and why; a month or subscription with no record is left out, not shown as zero, and is not compared.
- **Actual and amortized are labelled** on every figure and never mixed in a comparison.
- **Totals are not forced to add up.** A subscription's reported total can exceed the amounts listed per resource, because purchases carry no resource and a narrowed discovery lists only what it read. The difference is shown as "not attributed to a resource". A total read for one resource group is labelled as that group's total. Amounts are pre-tax.
- **Savings are potential.** No figure in the report is a promised saving.

The summary report gets one cost line, each resource's details a cost key fact, and `search --min-cost <n>` lists resources that cost at least that much in one currency.

`diff` compares cost per resource only when both inventories have cost of the same kind for periods of the same length, or for two whole calendar months. It then lists the largest changes and the cost of added and removed resources. Otherwise the change report says cost was not compared and why. Totals are compared only when both inventories cover the same scope.

## Exports

```bash
node bin/spartanatlas.mjs export <inventory.json>                       # every format except PNG, in out/exports/<name>/
node bin/spartanatlas.mjs export <inventory.json> --format xlsx
node bin/spartanatlas.mjs export <inventory.json> --format csv,drawio --out out/my-export
node bin/spartanatlas.mjs export <inventory.json> --format vsdx,docx,svg,png,json
```

| `--format` | What it is | How it was checked | Limits |
|---|---|---|---|
| `xlsx` | Excel workbook, one sheet per table | Package and XML checks in the tests | See below |
| `csv` | The same tables as CSV files | Tests | See below |
| `drawio` | Editable draw.io / diagrams.net diagram | XML and layout checks in the tests | Uses draw.io's own Azure shapes unless `--plain-shapes` |
| `vsdx` | Editable Microsoft Visio drawing | Package, XML, content-type and relationship checks; converted to PDF and PNG by LibreOffice Draw 26.2 with the expected text. Opens in LibreOffice; not verified in Microsoft Visio | Plain boxes and straight connectors, no stencils or icons; LibreOffice gives every page the size of the largest one |
| `docx` | Editable Microsoft Word document | Package, XML, content-type and relationship checks; converted to PDF by LibreOffice Writer 26.2 with the expected text and page numbers. Opens in LibreOffice; not verified in Microsoft Word | The table of contents lists the headings; page numbers appear after Update Field in Word |
| `svg` | One picture per diagram page | Parsed as XML in the tests; no script and no outside reference | Long names are shortened on the picture; the full text is in the tooltip |
| `png` | The same pictures as PNG, at 2x | Rendered by headless Chrome 158; signature, size and content checked | Needs Chrome, Edge, Chromium or Brave on the computer |
| `json` | The graph and the tables in one file, schema `spartanatlas.export/v1` | Tests; `schemas/spartanatlas-export.schema.json` | Follows the graph format's version |

With no `--format`, `export` writes every format except PNG, so it is quick and needs no browser. `--format all` adds PNG. PNG is the only format that needs a browser: asked for by name (`--format png`) without one, the command says so and exits with code 4; as part of `all` it only reports that the PNG files were not written.

### Excel (`.xlsx`)

One workbook with a sheet per table, a frozen and filterable header row and sized columns:

| Sheet | Rows |
|---|---|
| Summary | Scope, retrieval time, counts, what was read |
| Resources | One per resource: type, subscription, resource group, region, size or SKU, operating system, IP addresses, state, tags, link and finding counts, resource ID |
| Links | One per link: both ends, the relationship, whether it crosses a resource group or subscription, stated or inferred, the source field and line |
| Findings | Severity, certainty, source, kind, title, detail, resource, source field |
| Role assignments | Principal type, ID and name (when discovery read display names with `-PrincipalNames`), role, scope |
| Network | Networks, subnets, address prefixes, security groups, route tables, peerings, connected resources |
| Resource groups, Subscriptions, Tags | One per group, subscription and tag value |
| Policy assignments, Policy definitions, Policy exemptions | Only with governance detail (`-GovernanceDetail`). Assignments with scope, definition, enforcement and non-compliant counts; definitions and initiatives with member counts; exemptions with their end date and their state at the time the inventory was retrieved |
| Security score, Security plans | Only with governance detail. The Defender for Cloud secure score per subscription exactly as returned ("not returned" where Azure returned no number), and the plans as they exist |
| Role definitions, Locks, Access matrix | Only with governance detail. Each assigned role (custom, wildcard, allows every action); each management lock and its scope; one row per principal, scope and role, joined with the role definition |
| Cost, Cost by service, Cost totals, Cost history | Only when the inventory has cost. One row per billed amount with the resource, service, currency and source line; amounts per service and currency; totals per currency and subscription with the kind of cost, the period and the potential saving; one row per month, subscription and currency |

With cost, the Resources sheet gains a cost and a currency column; a resource with no amount has an empty cell, not 0. A sheet with no rows is left out. Cells that start with `=`, `+`, `-` or `@` are written as text, so opening the file never runs a formula from a resource name or tag.

### CSV

The same tables, one file each, in `csv/`: UTF-8 with a byte order mark so Excel reads accented characters, comma separated, quoted where needed.

### draw.io (`.drawio`)

An editable diagram for [draw.io / diagrams.net](https://www.drawio.com/): an Overview page, a Network topology page (networks containing subnets containing what is placed in them, with peerings), and a page per resource group. Every shape and arrow can be moved, restyled and relabelled. Shapes carry the resource ID, type, group, subscription and region as shape data, and arrows carry the source field.

Shapes use draw.io's built-in Azure icon library. If your draw.io shows empty boxes, export with `--plain-shapes` to use labelled rectangles instead. The file is written by SpartanAtlas; draw.io is not needed to create it and is not bundled.

### Visio (`.vsdx`)

An editable drawing for Microsoft Visio with the same pages as the draw.io file: Overview, Network topology and a page per resource group. Each resource is a shape labelled with its name and type; each link is a connector labelled with the relationship and glued to both shapes; resource groups, networks and subnets are Visio containers. Select a shape and open Shape Data to see its resource ID, type, region, resource group and subscription. The file is an Open Packaging Conventions package written by SpartanAtlas from Microsoft's published description of the format; it has no macros, no stencils, no images and no hyperlinks.

A page never holds more than 200 resources. A larger resource group is split into "name (1 of 3)", "name (2 of 3)" and so on, and each of those pages says which resources it holds and how many links to the other parts it does not draw. Beside a resource group at most 40 linked resources from other groups are drawn; the page says when some are left out. The Links table of the Excel export always lists every link.

It opens in LibreOffice Draw. It has not been opened in Microsoft Visio: Visio is not available where SpartanAtlas is developed, so treat the first open as a check, and report what you see.

### Word (`.docx`)

Editable technical documentation, from the same tables as the Excel export: a title page, a table of contents, "About this document", "What was read", subscriptions and resource groups, the resource inventory with one table per resource group, the network summary, findings, role assignments and, when the inventory has cost, the cost summary. Headings use Word's Heading 1 to 3 styles, tables repeat their header row on each page, and the footer carries "Page N of M". A part of discovery that was not read is named as not read: it is never shown as zero.

`spartanatlas document --format docx` writes a Word document from the documentation sections instead ([Technical documentation](documentation.md)); both take the organisation name, a PNG or JPEG logo and the classification label when branding is set.

The table of contents lists the headings as written. To add page numbers in Word, right-click it and choose Update Field. No link, field or external reference is ever made from a resource name, tag or finding. It opens in LibreOffice Writer; it has not been opened in Microsoft Word.

### Pictures (`.svg`, `.png`)

One picture per diagram page, in `svg/` and `png/`, named by page number and page name (`03-rg-prod-web.svg`). The SVG is written by SpartanAtlas and is self-contained: no script, no style sheet, no font and no link to anything outside the file. If Microsoft's Azure icon package is on your computer ([Icons](icons.md)) the pictures show the icons, embedded in the file; `--plain-shapes` leaves them out. Hover over a shape in a browser to see its resource ID and type.

PNG files are made by rendering the SVG in Chrome, Edge, Chromium or Brave in headless mode at twice the size ([Platforms](platforms.md#pdf-reports)); a very large page is rendered at a smaller scale so the browser can capture it. Without a browser the SVG files are still written.

### JSON (`.json`)

One file for scripts and other tools:

```json
{
  "schema": "spartanatlas.export/v1",
  "title": "...", "generator": "...",
  "source": { "inventoryFormat": "...", "retrievedAt": "...", "graphFormat": "spartanatlas.graph/v1" },
  "selection": null,
  "redaction": { "marker": "[secret: value not shown]", "replacedInGraph": 0, "note": "..." },
  "graph": { },
  "tables": [ { "name": "Resources", "slug": "resources", "columns": [ { "key": "name", "label": "Name" } ], "rows": [ { "name": "vm-web-01" } ] } ]
}
```

`graph` is the provider-neutral graph ([Graph format](graph-format.md)), narrowed to what you asked for. `tables` are the tables of the Excel export, with one value per column key and `null` for an empty cell. `selection` says what the export was narrowed to. Secret-looking values are replaced with the marker in both. The schema is `schemas/spartanatlas-export.schema.json`; a change that breaks readers will change the `v1`.

### Lucidchart

SpartanAtlas has no Lucidchart format. Lucid's help page "Import files into Lucidchart" (https://help.lucid.co/hc/en-us/articles/16389149809428) says Lucidchart imports Visio files (`.vsdx`, `.vsd`, `.vdx`) and draw.io files (`.drawio`, `.xml`). SpartanAtlas writes `.vsdx` and `.drawio`. Importing them into Lucidchart was not tested here, so no result is promised.

## Export part of an inventory

Reports and exports accept `--subscription`, `--resource-group`, `--resource` and `--tag` ([details](intelligence.md#narrow-any-command-to-part-of-an-inventory)):

```bash
node bin/spartanatlas.mjs export <inventory.json> --resource-group rg-prod-web
node bin/spartanatlas.mjs report <inventory.json> --type governance --subscription "Atlas Outfitters Production"
node bin/spartanatlas.mjs export <inventory.json> --resource vm-web-01 --format drawio
node bin/spartanatlas.mjs report <inventory.json> --tag env=prod --tag owner=web-team
```

## Sharing

Reports and exports contain resource names, addresses and settings. `out/` is ignored by Git. Share them only with people who need them.
