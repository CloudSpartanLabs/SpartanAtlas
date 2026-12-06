# Changelog

## 1.1.0 (unreleased)

Not released. This entry covers everything on the development branch since 1.0.1. SpartanAtlas grows from mapping into infrastructure intelligence: **Discover. Visualize. Understand. Secure.** Everything in 1.0 works as before; inventories written by 1.0 still render.

What was and was not verified is stated with each area. In short: the Node.js commands are tested with fictional data; every discovery option added here is tested with mocks and has not been run against a real tenant; the Visio and Word files were opened in LibreOffice only. The [acceptance checklist](docs/acceptance-checklist.md) lists the checks to run yourself.

### Discovery (PowerShell)

- **Scopes:** several subscriptions (`-SubscriptionId a,b`), every enabled subscription you can see (`-AllSubscriptions`), a management group (`-ManagementGroupId`). Management groups, subscriptions and resource groups, including empty ones, are recorded.
- **Filters:** by tag (`-Tag env=prod`), resource type (`-ResourceType`) and region (`-Location`). Values that could change a query are refused before one is sent.
- **Profiles (`-Profile file.json`):** discovery options in a JSON file, so the same selection can be run again. The command line wins over the file. A profile never holds credentials, cannot set `-Force`, and can only name an output file below the current folder.
- **Five ways to sign in:** browser, device code (`-DeviceCode`), managed identity (`-ManagedIdentity`, `-ManagedIdentityClientId`), an existing Az session (`-UseExistingSession`) and service principal with a certificate or a secret taken only from the `SPARTANATLAS_CLIENT_SECRET` environment variable. See [docs/authentication.md](docs/authentication.md).
- **Governance (`-Governance`):** Azure Advisor recommendations, Azure Policy non-compliance, Microsoft Defender for Cloud assessments and role assignments, read-only through Azure Resource Graph.
- **Governance detail (`-GovernanceDetail`):** policy assignments, the definitions and initiatives they use, exemptions, the Defender for Cloud secure score and plans, the role definitions in use and management locks.
- **Cost (`-Cost`):** actual or amortized cost (`-CostType`) per resource and service from the Cost Management query API, for last month, month to date or the last 30 days (`-CostPeriod`), with up to 12 months of monthly totals (`-CostHistoryMonths`). With `-ResourceGroupId`, cost is read at resource-group scope. Throttling is retried within fixed bounds; an offer Cost Management does not cover is recorded as unavailable, never as zero.
- **Principal names (`-PrincipalNames`):** the display name and kind of each principal in the role assignments, from Microsoft Graph. Sign-in names and e-mail addresses are not kept.
- **Resource detail (`-ResourceDetail`):** child and instance records from seven more Resource Graph tables (scale set instances, DNS record sets, backup and replication items, firewall policy rule collection groups, web app configuration and more). Properties that Azure defines as places for secrets are removed before the file is written.
- **Runtime dependencies (`-RuntimeDependencies`):** which targets Application Insights recorded your applications calling, from the Log Analytics workspaces in scope: counts and host names only, one fixed query per workspace.
- **Partial results are kept.** A part that Azure refuses or that fails is recorded with its status (`ok`, `empty`, `denied`, `unavailable`, `error`, `not-requested`), the rest is still read, and the inventory is written with `"complete": false` and the list of what is missing. Progress is shown as a bar in a terminal and as plain lines in a log (`-NoProgress` turns it off).
- **Fixed:** Az PowerShell data collection is now really turned off for the discovery and sign-in processes (`Update-AzConfig -EnableDataCollection $false -Scope Process`). The scripts used to pass `-CollectTelemetry`, a parameter `Update-AzConfig` does not have, so the setting was not applied.
- **Not verified:** all of the above except the 1.0 whole-subscription read was tested with mocks and fictional data only. Sovereign clouds are untested.

### Graph and relationships

- **Graph format:** optional `containers`, `findings`, `permissions`, `governance`, `costs` and `discovery` sections, `categoryKey` on every finding, optional `principal.name`, the finding kind and source `user-rule`, and a classification on every link (explicit, configuration-derived, runtime-observed, inferred, unresolved) with a confidence, beside the existing `derivation`. Existing graphs stay valid.
- **Coverage:** 151 Azure resource types are recognised, 136 with curated key facts or relationship rules and a test. A type that is not listed is still read, listed and drawn with a generic icon. `spartanatlas coverage [inventory.json]` prints the matrix; [docs/azure-coverage.md](docs/azure-coverage.md) is generated from the same data, with the documentation page behind each relationship rule.
- **Links across resource groups and subscriptions**, and more link kinds: managed identities, private DNS zone links, NAT gateways, VPN and ExpressRoute connections, application gateways, App Service plans, virtual network rules, role assignments held by managed identities, inferred next hops, and links from recorded application calls (marked runtime-observed and inferred; the origin is the Application Insights component, not the compute resource).
- **Child records** from `-ResourceDetail` are listed under their resource and counted apart from resources; they are never drawn as shapes.
- **Provider profiles:** shared code (graph, analysis, exports, reports, rendering, command line) contains no Azure wording; it asks the profile of the graph's provider for every term. Azure output is unchanged. A guard test (`test/provider-neutral.test.mjs`) fails when a provider's word appears in shared code. Only Azure has an adapter.

### Diagrams

- **Atlas diagrams:** `render` also writes interactive diagrams drawn by SpartanAtlas itself, each one offline HTML file listed under Diagrams on the index page: environment overview, management groups with access, one per subscription, an atlas view of each resource group beside its architecture diagram, one resource and its surroundings (`--resource`), network architecture, identity and permissions, security architecture, infrastructure dependencies, links across boundaries, by region and by category, and applications by tag or name pattern (`--app-tag`, `--app-pattern`). Zoom, pan, full screen, search and filters, a details panel, dependency exploration with the rules of `trace`, three detail levels, overlays for security, changes (`--compare`), cost per currency and cross-boundary links, and a size guard that draws at most 400 resources at a time.
- **Layouts and templates:** positions you drag are kept in the browser and can be saved, loaded and applied at render time (`--layout`, `spartanatlas.layout/v1`); new resources are marked and removed ones listed. `--diagram-template` (`spartanatlas.diagram-template/v1`) chooses types, detail, overlays, colours and limits; `--no-atlas` leaves the diagrams out. Layout files, templates and name patterns are validated strictly.
- **Security markers on the architecture diagrams:** a resource with a security finding reported by an Azure service gets a solid ▲ pill, one with a potential exposure a dashed △ pill, each with the highest severity as a letter, with a legend and an "Exposure on this diagram" list. `render --no-findings-on-diagram` leaves them out.
- **Network topology** page and report.
- **`render` lays out several groups at a time** (`--jobs <n>`, default one core left free and at most 8; also on `run`). The files written are byte for byte those of `--jobs 1`.
- **A refused diagram no longer stops `render`:** when the layout engine cannot lay out the architecture diagram of one group, that page is skipped with a warning and its reason codes, the index marks the group and links to its atlas view, and everything else is written (exit code 0).
- See [docs/diagrams.md](docs/diagrams.md) and [docs/performance.md](docs/performance.md) for measured times and limits.

### Analysis commands

- **Explorer:** one offline page to search and filter every resource and trace what it depends on and what could be affected by it.
- **`search`, `trace`, `findings`:** on the command line, with `--json`. `search --min-cost`, `findings --category`.
- **`access <inventory> [resource|group|account]`:** role assignments on a scope and inherited from the scopes above it, with the policy assignments, exemptions and locks that reach it. Worded as "assigned at or above this scope": deny assignments and conditions are not read, so nothing claims that a principal has access.
- **Configuration checks:** possible exposure (open management and database ports, public network access, anonymous storage access, old TLS), resources that look unused (disks, interfaces, public IPs, security groups, route tables, empty groups) and broad role assignments. All are labelled "potential".
- **Your own rules:** `--rules <file>` on `findings`, `document`, `report`, `export` and `run` (or `rules` in the configuration file) evaluates a local rule file (`spartanatlas.rules/v1`): a closed set of twelve operators over dotted paths, named rule sets, no code, no regular expressions, size and depth limits. Results are potential findings labelled "Your own rule" and are never counted with what a provider service reported. They are your organisation's own checks, not a compliance certification. Example in `examples/rules/`.
- **One rule for the command line:** an option a command does not accept, a `--kind` it does not know or a command that does not exist is refused with one plain line (exit code 1; 2 with `SA_USAGE` for `run`, `config`, `schedule` and `serve`). A `--group`, `--account` or `--resource` that is not in the inventory ends with exit code 3 and lists the names that are; `access`, `trace`, `diff` and `coverage` refuse selection options. On an inventory without resources, or a selection that holds none, the commands that write output stop with exit code 3 and write nothing, and `findings`, `search`, `access` and `coverage` answer with exit code 0. `help <command>` and `<command> --help` print one command's purpose, options and an example.
- **One resource count everywhere:** "N resources and M child records". A reference to something that is not in the inventory is not counted as a resource. `run.json`, snapshot counts, `/health` and `diff --json` carry an optional `childRecords` number.

### Comparison and snapshot history

- **Compare two inventories (`diff`):** resources, properties, links, role assignments, findings and cost that changed. Fields that change by themselves are ignored (the list is documented), tag changes are listed on their own, the summary counts changes under network, security, identity, tags and other, and link changes carry their evidence.
- **Partial is not deleted:** an inventory whose resource list is partial, or that was narrowed to other resource types, regions or scopes, does not make the resources it did not read look removed: they are listed as not compared, and every report on such an inventory says the resource list is partial. An inventory that is incomplete only because another part (Advisor, cost, …) was refused is compared as usual.
- **Snapshot history (`snapshot`):** keep inventories in a local folder you choose (`--store`, `SPARTANATLAS_SNAPSHOTS` or `./snapshots`) with a versioned manifest (`spartanatlas.snapshots/v1`). `save`, `list`, `show`, `compare` (also `--since <id|date>`), `timeline`, a History page (`report`), `export` and `import` as a `.zip`, `verify --repair`, and `prune --keep <n>` or `--older-than <days>`, which only shows what would go until you add `--yes`. Writes are atomic and take a lock, every inventory is checked against its SHA-256 when read, and imported archives are treated as untrusted (path traversal, links, duplicate names and oversized entries are refused). See [docs/snapshots.md](docs/snapshots.md).

### Reports and documents

- **Reports:** executive summary, security and governance, IT audit evidence, network topology and infrastructure change, as HTML and PDF, beside the details report. Findings appear on each resource's details.
- **Governance detail in the reports:** Advisor recommendations by category, policy assignments, definitions and initiatives, compliance per assignment, non-compliant resources and exemptions (expired, or ending within 30 days, measured from the inventory's retrieval time, never from today), the secure score exactly as returned and the plans as they exist, role definitions (custom, wildcard, allows every action), inherited role assignments, an access matrix and management locks. A part that was not requested or could not be read says so and is never shown as empty.
- **Principal names:** when the inventory carries display names, role assignments show "Name (type)" with the ID beneath. Without names, IDs are shown as before and the coverage table says why. `diff` still keys on the ID.
- **Cost report (`report --type cost`, and `cost.html` from `render`):** totals per currency, a month-by-month trend, cost by subscription, resource group, service, location, resource type and tag (`--cost-tag`), the most expensive resources, potential savings from resources that look unused, Azure Advisor cost recommendations and cost that matched no resource. Amounts in different currencies are never added together; actual and amortized cost are labelled and never compared with each other; cost that was not requested, denied or unavailable is said to be missing and never shown as zero; savings are always "potential". Built and tested with fictional data.
- **Technical documentation (`document`):** built from twenty named sections as HTML, PDF, Word and GitHub-flavoured Markdown. Nine profiles (`it-admin`, `it-management`, `cloud-architect`, `security`, `auditor`, `executive`, `msp`, `consultant`, `full`), `--sections` and `--exclude`, three detail levels, `--compare`, and templates (`spartanatlas.document-template/v1`) for titles, order, intro text, tables, page breaks and the classification label, validated strictly. A section whose data was not read says so. See [docs/documentation.md](docs/documentation.md).
- **Branding:** `--organization`, `--logo`, `--accent`, `--classification`, or `branding` in the configuration file, put your organisation on the cover and running header of every report and document beside "Generated with SpartanAtlas". The logo is a local file whose content must match its name, at most 512 KB, embedded as data; an SVG is accepted only as a plain drawing and re-written after strict checks. The accent must be `#rrggbb`; any colour is accepted without a warning, and each surface (the dark cover, a white page, Word headings) gets a version of it that can be read there. A logo that cannot be used is a warning, also in `run` and `config validate` (`SA_BRANDING_UNUSABLE`), and `config init` writes no logo. With nothing given, every page is byte for byte as before.

### Exports

- **Excel (`.xlsx`), CSV and editable draw.io**, for everything or for one subscription, resource group, resource or tag.
- **Visio (`.vsdx`)** with shape data and glued, labelled connectors; **Word (`.docx`)** with a table of contents, heading styles, tables and page numbers; **SVG and PNG** pictures of every diagram page; and **structured JSON** (`spartanatlas.export/v1`). Large resource groups are split over pages of at most 200 resources.
- All formats are written by SpartanAtlas itself: still no npm dependencies. `export` without `--format` writes everything except PNG; `--format all` adds PNG, which needs a local browser.
- **Not verified:** the Visio and Word files were checked with LibreOffice; they have not been opened in Microsoft Visio or Word. Importing the draw.io or Visio file into Lucidchart was not tested.

### Automation

- **Configuration:** `spartanatlas.config.json` (`spartanatlas.config/v1`: output folder, snapshot store, reports, exports, documents, branding, rules, retention and named profiles) with `config init|show|validate`. A key or value that looks like a credential is refused. When the file in the current folder is used without `--config`, one line on stderr names it, and such a file may only name paths under its own folder; `--no-config` ignores it.
- **`run <inventory|folder>`:** writes the configured diagrams, reports, exports and documents, saves a snapshot, compares it with the previous one and leaves `run.json` (`spartanatlas.run/v1`) with the status, duration and outputs of every step. It never runs discovery or signs in, and it ends with a distinct exit code (0, 2, 3, 4, 5). `--log-format text|json` and `--log-file` give structured logs with stable `SA_*` error codes and no inventory content.
- **`schedule print`** prints a crontab line, a systemd timer and a Task Scheduler command and installs nothing.
- **Local REST API (`serve`):** optional and off unless started. Read-only (`GET` only), on `127.0.0.1` unless `--allow-remote` is given, with a random bearer token printed at start, a Host-header check against DNS rebinding, no CORS, request limits, and the secret filter on every response. Resources, dependencies, potential impact, findings, cost, snapshots and an OpenAPI 3.1 document.
- **Docker:** a multi-stage `Dockerfile` for the command line (non-root, no secrets, inventories and output through mounted folders, base image pinned by digest) with an optional `discovery` target. Built and run offline (`--network none`) against the governance sample on Linux x86-64; what was and was not checked is listed in [docs/automation.md](docs/automation.md#what-was-checked).

### Security hardening

- Stronger secret filtering: name and value pairs such as container environment variables, lists and objects of keys, credentials inside URLs, bearer and well-known tokens, text from Azure findings, `protectedSettings` at any depth, and the free-text fields of the new sections. The filter now runs in linear time on long values.
- A Content-Security-Policy on every generated page. The atlas diagrams, the explorer and the architecture diagrams allow their scripts by SHA-256 hash; nothing loads from the network.
- `SPARTANATLAS_CLIENT_SECRET` and `SPARTANATLAS_API_TOKEN` are removed from the environment of every child process (layout engine, browser, PowerShell).
- Names printed to a terminal have control characters removed. CSV cells that could be read as a formula are written as text.
- Run folders, the snapshot store and log files are created readable by you only on Linux and macOS (0700 and 0600).
- No module install without an answer in unattended runs.
- Two independent reviews (code, security) of the work since 1.0.1 found no critical or high finding; what they covered and did not cover is in [SECURITY.md](SECURITY.md#what-was-reviewed-and-what-was-not).

### Samples, tests and documentation

- **Samples:** `examples/azure-governance`, a fictional two-subscription estate with an earlier baseline to compare against (`npm run sample:governance`), and `examples/azure-landing-zone`, three subscriptions under a management group with runtime dependencies and child records.
- **Tests:** `npm run test:slow` renders whole samples with the real layout engine; `npm run bench` and `scripts/make-scale-inventory.mjs` generate and measure inventories of 100 to 50,000 resources.
- **Performance and scale:** measured at 100, 1,000, 10,000 and 50,000 fictional resources on one Linux workstation ([docs/performance.md](docs/performance.md)). At 50,000 resources `explore` went from 30 s to about 7 s, the details report from 54 s to about 9 s and `run` from 144 s to under 60 s, with the same bytes written. The JSON export and `graph --out` are written piece by piece, so they no longer fail on very large inventories and need less than half the memory. A page or draw.io file too large to open comfortably is named when it is written, an output too large to write as one file says so in plain words, and nothing is cut silently. Not measured: discovery against a real tenant, printing to PDF, and opening the largest draw.io and Visio files.
- **Large estates:** above 2,000 resources the details report is written as an index and one page per resource group instead of one page that a browser cannot open (`--split auto|always|never`; the same for the all-resources details page of `render`), and the command says so. `render --no-classic`, or `"classic": false` for `run`, leaves out the architecture diagrams and writes the atlas diagrams, details, explorer and index: 50,000 fictional resources in about 20 seconds.
- **Documentation:** new pages for installation, authentication and permissions, atlas diagrams, snapshots, automation, technical documentation, network topology, Azure coverage, performance, a comparison with two other tools, and an acceptance checklist.

### Not included

On the [roadmap](docs/roadmap.md), not in the product: cost forecasts, budgets and reservations, quota, sovereign clouds, effective routes and effective security rules, Microsoft Entra ID beyond principal display names, Microsoft 365, AWS, Google Cloud, VMware, Hyper-V, Kubernetes, optional local AI.

## 1.0.1

- Copyright holder is CloudSpartan Technology Services, LLC (cloudspartan.io, contact@cloudspartan.io).
- CI runs on every published release, and the README badge shows the result for the latest release.

## 1.0.0 (2026-12-05)

First stable release.

- **Discovery:** read-only Azure discovery through Azure Resource Graph, for the whole subscription chosen at sign-in or one resource group given by its fully qualified resource ID (`/subscriptions/{subscriptionId}/resourceGroups/<name>`). Az.Accounts and Az.ResourceGraph are installed for your account on first use, after asking.
- **Diagrams:** one interactive diagram per resource group plus an index page, with every arrow labelled by the field that creates the link, and a compact layout when a group is too large to read.
- **Details and reports:** a details page for each resource (key facts, links, all properties) and a styled PDF report with `-Full`. Secret values are never included, only their names.
- **Install:** one-line installers for Linux, macOS (`install.sh`) and Windows (`install.ps1`) that check for Git and Node.js 20+, ask before installing them, and fetch Microsoft's official Azure icons.
- **Platforms:** tested on Linux, macOS and Windows with Node 20, 24 and 26 and PowerShell 7.6.
- **Samples:** three fictional samples, published as live samples on GitHub Pages.
