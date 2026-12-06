# Technical documentation

`spartanatlas document` writes the documentation of an environment from an inventory file: a set of named sections, chosen by a profile, a list or a template, as HTML, PDF, Word and Markdown. It is written on your computer from the inventory file alone. Nothing is read from Azure again and nothing is sent anywhere.

```bash
node bin/spartanatlas.mjs document <inventory.json>                          # every section: HTML, Word and Markdown in out/documents/
node bin/spartanatlas.mjs document <inventory.json> --profile security       # a ready-made cut for one audience
node bin/spartanatlas.mjs document <inventory.json> --profile executive --format all      # also the PDF
node bin/spartanatlas.mjs document <inventory.json> --sections overview,network,findings  # your own list, in your order
node bin/spartanatlas.mjs document <inventory.json> --profile it-admin --exclude cost
node bin/spartanatlas.mjs document <inventory.json> --profile auditor --compare <earlier.json>
node bin/spartanatlas.mjs document <inventory.json> --template examples/templates/security-review.json
node bin/spartanatlas.mjs document --list                                    # every section and profile
```

The reports of `report --type …` are unchanged and keep working. A document is the longer, structured form: the same numbers, from the same functions, arranged for a reader.

| Option | What it does |
|---|---|
| `--profile <name>` | The sections, detail level and opening paragraph for one audience. Default `full` |
| `--sections a,b,c` | Exactly these sections, in this order, instead of the profile's list |
| `--exclude x,y` | Leave these sections out |
| `--detail summary\|standard\|full` | How much each section holds. Default: the profile's |
| `--format html,pdf,docx,md` or `all` | Default `html,docx,md`. `pdf` needs Chrome, Edge, Chromium or Brave on this computer; asked for by name and missing, the command ends with exit code 4. With `all` a missing browser is reported and the other files are written |
| `--out <folder>` | Where the files go. Default `out/documents/<inventory name>/` |
| `--compare <earlier.json>` | Adds "Changes since the previous inventory" |
| `--template <file.json>` | Titles, order, intro text and layout from a file ([Templates](#templates)) |
| `--app-tag <tagName>` | The tag that names a workload, for "Applications and workloads" |
| `--rules <file.json>`, `--rule-set <name>` | Adds the findings of your own rules ([Your own rules](#your-own-rules)) |
| `--logo`, `--organization`, `--accent`, `--classification` | [Branding](#branding) |
| `--title <text>` | The title on the cover |
| `--account`, `--group`, `--resource`, `--tag` (and `--subscription`, `--resource-group`) | Document part of an inventory, as for every other command |

A document whose sections you chose with `--sections` or `--exclude` is not presented as the profile: it has no profile opening, its header says "custom selection (n of 20 sections)" with the list, and its file is named `<inventory>-custom-<sections>-<6 hex digits>-document.<ext>`. The digits come from the list and the detail level, so two different selections never replace each other or a profile's document in the same folder, and the same command writes the same name again. A template names its own file.

Files are named `<inventory>-<profile>-document.<ext>`, with the selection in the name when there is one.

## Sections

| Section | What it holds |
|---|---|
| `overview` | Scope, retrieval time, what stands out, resources by category, findings by severity |
| `scope` | The discovery scope, every part of discovery with its result, and what is missing where a part was not read or access was not given |
| `how-to-read` | What reported, potential, inferred and unresolved mean |
| `hierarchy` | Management groups, subscriptions and resource groups as a tree, and as tables |
| `inventory-by-group` | Resources group by group |
| `inventory-by-type` | Counts by category and by resource type |
| `inventory-by-region` | Counts by region, with the most common types in each |
| `resource-configuration` | Key facts per resource; at the full level also every property |
| `network` | Networks, subnets, what is placed in them, peerings, gateways and connections, next hops, public addresses |
| `workloads` | Resources grouped by the value of one tag; resources without the tag are listed apart |
| `dependencies` | Links by how they are known (explicit, configuration-derived, runtime-observed, inferred, unresolved), links across boundaries, unresolved references, and at standard detail every link with its source field |
| `access` | Role assignments, access inherited from higher scopes, the access matrix and role definitions |
| `governance` | Policy assignments, results and exemptions; recommendations by category; the security score and plans; locks |
| `findings` | Security exposure and configuration findings: what a provider service reported, and what is potential, in separate tables |
| `orphaned` | Resources that look unattached or unused |
| `cost` | Totals per currency, by subscription, resource group and service, the most expensive resources, the monthly trend, and potential savings. Only when cost was read |
| `changes` | What changed since an earlier inventory. Only with `--compare` |
| `audit-evidence` | Inventory file name and SHA-256, retrieval time, tool version, method, limits, and findings and links with the field and line they were read from |
| `glossary` | The terms the document uses |
| `limits` | What the document does not show, and what is unverified or missing in this inventory |

Three detail levels apply to every section. `summary` keeps the counts and the most important rows (at most 15 per table, high and medium findings only). `standard` lists up to 200 rows per table and adds the per-group and per-type tables. `full` lists up to 5,000 rows and writes out every property of up to 2,000 resources. A table that is cut says "Showing the first N of M rows"; the Excel and CSV exports always hold every row.

A section whose data was not read still appears and says so. "Cost was not read" is a sentence, not a table of zeros; a part of governance that was not requested is named as not requested. The one exception is `changes`: without `--compare` a profile leaves it out and the contents page says it was left out. Ask for it by name with `--sections` and it is written with that explanation.

## Profiles

| Profile | For | Detail | Sections |
|---|---|---|---|
| `full` | The record | full | every section |
| `it-admin` | IT administrators | standard | overview, scope, hierarchy, inventory-by-group, resource-configuration, network, dependencies, findings, orphaned, cost, changes, limits |
| `it-management` | IT management | summary | overview, hierarchy, inventory-by-type, inventory-by-region, findings, cost, changes, limits |
| `cloud-architect` | Cloud architects | standard | overview, scope, hierarchy, inventory-by-type, inventory-by-region, network, workloads, dependencies, governance, findings, cost, changes, glossary, limits |
| `security` | Security teams | standard | overview, scope, how-to-read, access, governance, findings, network, orphaned, changes, limits |
| `auditor` | Auditors | full | overview, scope, how-to-read, audit-evidence, hierarchy, access, governance, findings, inventory-by-group, dependencies, changes, glossary, limits |
| `executive` | Executives | summary | overview, findings, cost, changes, limits |
| `msp` | Managed service providers | standard | overview, scope, hierarchy, inventory-by-group, workloads, network, findings, orphaned, cost, changes, limits |
| `consultant` | Consultants | standard | overview, scope, how-to-read, hierarchy, inventory-by-type, network, workloads, dependencies, access, governance, findings, orphaned, cost, glossary, limits |

Every profile starts with the overview and ends with the limits. The `auditor` profile is supporting evidence: what was visible to the collecting account, from which file, at what time. It is not an audit opinion and not a certification of compliance with any standard.

## Formats

- **HTML**: one self-contained page with the same cover, print rules and Content-Security-Policy as every report. No script, no network reference.
- **PDF**: the HTML page printed by a local browser in headless mode ([Platforms](platforms.md#pdf-reports)), with running headers and "Page N of M".
- **Word (`.docx`)**: headings, tables, a table of contents (update the field in Word for page numbers), each section on a new page. Charts become small tables. Checked with LibreOffice; not opened in Microsoft Word.
- **Markdown (`.md`)**: GitHub-flavoured, for a wiki or a repository. Charts become tables, callouts become quotes.

Every value from the inventory is data in all four. In HTML and Word it is escaped. In Markdown the characters that start formatting are escaped, `<`, `>` and `&` are written as entities so no HTML can come from a resource name or tag, a line break inside a value becomes a space, a `|` in a table cell is escaped, and anything that looks like an address is written as code so that no viewer turns it into a link. No link or image is ever written from inventory data.

## From a scheduled run

`run` writes documents too. List them in `spartanatlas.config.json`, at the top level or in a profile:

```json
{ "schema": "spartanatlas.config/v1",
  "snapshots": { "store": "snapshots" },
  "rules": { "file": "rules/house-rules.json" },
  "documents": [
    { "profile": "executive", "formats": ["html", "docx"] },
    { "name": "security-review", "template": "templates/security-review.json", "formats": ["html", "pdf", "md"], "detail": "standard" },
    { "name": "prod-web", "profile": "it-admin", "formats": ["md"], "exclude": ["cost"], "selection": { "tags": ["env=prod"] } }
  ] }
```

Each document is written to `documents/<name>/` in the run's folder and listed in `run.json` with one entry per format. The `changes` section compares with the previous snapshot of the store (or with `run --compare <earlier.json>`). The configuration is checked strictly: an unknown profile, section, format, detail level or key is an error with its path, found by `config validate` before any run. A template path is relative to the configuration file. A PDF without a browser is reported as `not-printed` and is not a failure of the run. The details are in [Automation](automation.md#run-one-command-for-everything).

## Templates

A template is a JSON file that fixes the title, the sections and their order, your own section titles and intro text, which tables a section keeps, the detail level, the page breaks and the classification label.

```json
{
  "schema": "spartanatlas.document-template/v1",
  "name": "security-review",
  "title": "Quarterly security review",
  "subtitle": "Prepared from one read-only inventory.",
  "profile": "security",
  "detail": "standard",
  "classification": "Internal - security team",
  "pageBreaks": "sections",
  "sections": [
    "overview",
    { "id": "findings", "title": "Findings to review this quarter", "intro": "Start here." },
    { "id": "access", "tables": ["access-counts", "by-scope", "role-assignments", "inherited"] },
    { "id": "network", "pageBreakBefore": true },
    "limits"
  ]
}
```

| Setting | Meaning |
|---|---|
| `schema` | Required: `spartanatlas.document-template/v1` |
| `name` | Used in the file names (`<inventory>-<name>-document`) |
| `title`, `subtitle` | The cover. `--title` wins over the template |
| `profile` | The profile whose opening paragraph and detail level the template starts from |
| `detail` | `summary`, `standard` or `full`. `--detail` wins |
| `classification` | The label in the page header and on the cover. `--classification` or the configuration wins |
| `pageBreaks` | `sections` (default: each section starts a new page in PDF and Word) or `none` |
| `sections` | The sections, in order: a section name, or an object with `id` and any of `title`, `intro`, `tables`, `pageBreakBefore` |
| `sections[].tables` | Keep only these tables, charts and fact lists of the section; `[]` keeps none. Text stays. The names are lower-case keys such as `reported`, `potential`, `role-assignments`, `cost-totals`; a name the section does not have is reported when the document is written, together with the names it has |

Validation is strict. An unknown setting, an unknown section, a section listed twice or a value of the wrong kind is an error that names the place (`sections[2].tables: …`), and nothing is written. Titles and intro text are plain text: HTML or Markdown in them is shown as typed. A template is at most 256 KB and 60 sections; an intro at most 4,000 characters.

Examples are in [`examples/templates/`](../examples/templates): `security-review.json`, `customer-handover.json` and `board-summary.json`.

## Branding

Your organisation's name and logo can stand on the cover and in the running header of every report and document. They appear beside a small "Generated with SpartanAtlas" line, never instead of it. With nothing given, every page is exactly as before.

```bash
node bin/spartanatlas.mjs document <inventory.json> --profile msp \
  --organization "Contoso Managed Services" --logo ./brand/logo.png --accent "#5ed6b4" --classification "Customer confidential"
node bin/spartanatlas.mjs report <inventory.json> --type summary --organization "Contoso Managed Services"
```

Or once, in `spartanatlas.config.json` (found in the current folder, or named with `--config` or `SPARTANATLAS_CONFIG`). An option on the command line wins over the file. When the file in the current folder is used without `--config`, one line on stderr names it; `--no-config` ignores it. The logo path is relative to the configuration file and must be a regular file ([Which file is read](automation.md#which-file-is-read-and-what-it-may-name)):

```json
{ "schema": "spartanatlas.config/v1",
  "branding": { "organisation": "Contoso Managed Services", "logo": "brand/logo.png", "accent": "#5ed6b4", "classification": "Customer confidential" } }
```

| Setting | Where it shows | Rules |
|---|---|---|
| Organisation name | Cover, running header of the PDF, Word title page and footer, Markdown header | Plain text, at most 120 characters |
| Logo | Cover of HTML and PDF; title page of Word (PNG and JPEG only) | A file on this computer, at most 512 KB |
| Accent colour | The cover line and labels in HTML and PDF; headings and table headers in Word | `#rrggbb` only. Any colour works |
| Classification | Running header, cover note, Word footer, Markdown header | Plain text, at most 80 characters. Default "Confidential – contains infrastructure details" |

**Logo safety.** The logo is read from this computer only; an address is refused and nothing is fetched. The type is decided by the first bytes of the file, not by its name: a `.png` must be a PNG, a `.jpg` a JPEG, a `.gif` a GIF. A file named `.png` that holds SVG or HTML is refused. The image is embedded in the page as data, so the page still loads nothing. An SVG is accepted only when it is a plain drawing: shapes, paths, gradients and text. One with a script, an event handler, a link, an embedded or outside image, a style sheet, `foreignObject`, animation, a DOCTYPE or an entity is refused, and the message says to use a PNG or JPEG instead. An accepted SVG is written out again from what was understood, not copied. An error names the path you typed and the reason; it never shows the content of the file.

**Accent colour.** Give one colour as six hex digits; any colour is usable and none gives a warning. Text has to be readable where it stands, so each surface gets the version of your colour it needs: labels on the dark cover use a lighter version when the colour itself would not reach a contrast of 4.5:1 there, and Word headings and table headers on a white page use a darker one. The hue is kept and the lightness is moved only as far as needed, so `#0b5cab` stays `#0b5cab` in Word and becomes a lighter blue on the cover, and `#5ed6b4` stays as it is on the cover and becomes a darker green in Word. Lines, which are seen and not read, keep the exact colour wherever it reaches 3:1. Only a value that is not a six-digit colour is refused, with a warning, and the default is used.

**Limits.** The running header of a PDF carries the organisation name, not the logo. Word files take PNG and JPEG logos; an SVG or GIF logo is left out of the Word file with a note. The explorer, the diagrams and the Excel, CSV, Visio and draw.io exports are not branded.

## Your own rules

Research into what teams ask for put one request near the top: "check our own conventions". A rule file states them: every resource has an owner tag, storage accounts set a minimum TLS version, nothing is deployed outside two regions. The rules are evaluated on your computer against the inventory, and what they find is listed with the other findings.

```bash
node bin/spartanatlas.mjs findings <inventory.json> --rules examples/rules/example-rules.json
node bin/spartanatlas.mjs findings <inventory.json> --rules my-rules.json --rule-set storage --json
node bin/spartanatlas.mjs document <inventory.json> --profile security --rules my-rules.json
node bin/spartanatlas.mjs report <inventory.json> --type governance --rules my-rules.json
node bin/spartanatlas.mjs export <inventory.json> --format xlsx,csv,json --rules my-rules.json
node bin/spartanatlas.mjs run <inventory.json> --rules my-rules.json
```

Or in `spartanatlas.config.json`: `"rules": { "file": "my-rules.json", "set": "storage" }`. The path is relative to the configuration file and must be a regular file; `--no-config` ignores the file, and a notice on stderr names it when it is picked up from the current folder ([Which file is read](automation.md#which-file-is-read-and-what-it-may-name)).

**These are your rules.** SpartanAtlas evaluates what you wrote and nothing more. A rule file is not a standard, a benchmark or a compliance framework, and passing every rule is not a certification of anything. Each result is a **potential** finding, labelled "Your own rule" with the rule's ID: a prompt to check with the owner of the resource.

```json
{
  "schema": "spartanatlas.rules/v1",
  "name": "Contoso Outfitters house rules",
  "rules": [
    { "id": "owner-tag-missing", "title": "Resource has no owner tag", "severity": "low",
      "when": { "op": "notExists", "path": "tags.owner" } },
    { "id": "storage-minimum-tls", "title": "Storage account does not set TLS 1.2 as its minimum", "severity": "medium",
      "appliesTo": { "type": "microsoft.storage/storageaccounts" },
      "when": { "op": "anyOf", "conditions": [
        { "op": "notExists", "path": "properties.minimumTlsVersion" },
        { "op": "in", "path": "properties.minimumTlsVersion", "value": ["TLS1_0", "TLS1_1"] } ] } }
  ],
  "ruleSets": { "tagging": { "rules": ["owner-tag-missing"] } }
}
```

| Part | Meaning |
|---|---|
| `id` | Letters, digits, `-`, `_` and `.`; unique in the file. It is shown with every finding |
| `title`, `description` | Plain text |
| `severity` | `high`, `medium`, `low` or `info` |
| `appliesTo` | Optional. `type` (a resource type, or a list), `category` (compute, network, storage, …) and `tag` (`{ "env": "prod" }`, or `true` for any value). All that are given must match |
| `when` | The condition under which the rule reports a finding |
| `ruleSets` | Named lists of rule IDs, chosen with `--rule-set <name>` |

A `path` is a dotted name into the resource as the inventory holds it (`properties.minimumTlsVersion`, `sku.name`, `tags.owner`), or one of the neutral fields `name`, `type`, `typeLabel`, `category`, `region`, `group`, `account`. Tag names match without regard to case. Only names separated by dots: no index, no wildcard, no expression.

| Operator | True when |
|---|---|
| `exists`, `notExists` | The field has a value / is missing, null or empty text |
| `equals`, `notEquals` | The field is (not) the value. Text is compared without regard to case. A missing field is never "not equal": use `notExists` |
| `in` | The field is one of the listed values |
| `contains` | The text contains the value, or the list holds it as an item |
| `startsWith` | The text starts with the value |
| `greaterThan`, `lessThan` | The field is a number (or a number written as text) above / below the value |
| `anyOf`, `allOf` | Any / every one of `conditions` is true |
| `not` | Its `condition` is false |

That is the whole language. There are no regular expressions, no functions and no code, and a rule file cannot make SpartanAtlas run, read or fetch anything. A file is at most 1 MB with 500 rules; a condition is at most 8 levels deep and 200 conditions large; a path at most 12 names. The names `__proto__`, `constructor` and `prototype` are refused in paths. Anything outside this is an error that names the rule and the place, and no finding is produced.

Each finding carries the path and the value that made the rule fire. The value passes through the same secret filter as every report, so a rule that looks at a password field says that the field is there, not what it holds. With `--group`, `--account`, `--resource` or `--tag`, only the selected resources are evaluated.

**Where they appear.** With a rule file, the same results appear in every output that lists findings:

| Output | How your rules are shown |
|---|---|
| `findings` | Listed as `potential`, with a line on stderr that counts them |
| `document` | In the findings section among the potential findings, each with the basis "Potential: your own rule", with a note that counts them; never in the table of what a provider service reported |
| `report --type summary` | Counted in their own clause: "… reported by …, … potential, read from configuration, and N potential from your own rules, which no provider service reported" |
| `report --type governance` | Their own section, "Your own rules"; the section of what the provider services reported is unchanged |
| `report --type audit` | In the evidence table, with the basis "Potential: your own rule" |
| `export` (Excel, CSV, JSON) | Rows of the Findings table with the source "Your own rule" and the basis "Potential (your own rule)"; the Summary table counts them on their own line |
| `run` | All of the above for its reports, exports and documents, and `rules` in `run.json` with the count |

They are always potential, always named as yours, never shown as reported by a provider service and never added to the count of what those services reported. The diagrams, the explorer and the change report do not show them.

**Where they are not kept.** One function adds the findings to the graph a command works on, after the inventory is read (`source` and `kind` are `user-rule` in the [graph format](graph-format.md)). The inventory file is never changed and a snapshot never holds them, so a comparison never reports a rule you added as something that changed in your environment.

An example with seven rules and two sets is in [`examples/rules/example-rules.json`](../examples/rules/example-rules.json).

## Wording

A document follows the same rules as every report. "Reported" is what a provider service said; "potential" is a setting SpartanAtlas or one of your rules read, which may be intended. A configured link is not verified reachability. Savings are potential. A part of discovery that was denied, unavailable or not requested is named as such and is never shown as zero, absent or clean. Nothing in a document is a certification of compliance.
