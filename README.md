<p align="center"><img src="assets/brand/spartanatlas-helm.png" alt="SpartanAtlas Spartan Helm mark" width="128" height="128"></p>

<h1 align="center">SpartanAtlas</h1>

<p align="center"><strong>Discover. Visualize. Understand. Secure.</strong><br>Map your cloud resources, how they connect and what deserves attention, on your own machine.</p>

<p align="center">
<a href="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml"><img src="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml/badge.svg?event=release" alt="CI on the latest release"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue" alt="License: PolyForm Shield 1.0.0"></a>
<a href="docs/platforms.md"><img src="https://img.shields.io/badge/runs%20on-Linux%20%7C%20macOS%20%7C%20Windows-555" alt="Runs on Linux, macOS and Windows"></a>
<a href="https://buymeacoffee.com/9IZt58WAwR"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&amp;logoColor=black" alt="Buy me a coffee"></a>
</p>

<p align="center"><a href="https://cloudspartanlabs.github.io/SpartanAtlas/"><strong>Open the live samples →</strong></a><br>Interactive diagrams of fictional Azure estates, nothing to install.</p>

<p align="center"><a href="https://cloudspartanlabs.github.io/SpartanAtlas/azure-subscription/groups/rg-atlas-web.html"><img src="assets/screenshots/resource-group-diagram.png" alt="SpartanAtlas diagram of the fictional rg-atlas-web resource group: two virtual machines, their disks and network interfaces, a load balancer, a key vault and a managed identity, with each arrow labelled by the field that names its target" width="860"></a></p>

## What it does

SpartanAtlas is a command-line tool. Discovery (PowerShell) reads Azure and writes one JSON inventory file; every other command (Node.js) reads that file on your computer and contacts nothing.

- **Discovers** Azure read-only: one resource group, a subscription, several subscriptions, a management group or everything you can see, optionally narrowed by tag, resource type or region. Five ways to sign in, including managed identity and service principal for unattended runs. Opt-in parts: governance (`-Governance`, `-GovernanceDetail`), cost (`-Cost`), principal display names (`-PrincipalNames`), child records (`-ResourceDetail`) and recorded application calls (`-RuntimeDependencies`).
- **Draws** one interactive architecture diagram per resource group, with every arrow labelled by the field that creates the link, a network topology page, and the atlas diagrams: the whole environment, the hierarchy with access, each subscription, network, identity, security, dependencies, links across boundaries, by region, by category and by application, with overlays and layouts you can save.
- **Explains** each resource: key facts such as size, OS and IP addresses, its links, and all its properties.
- **Traces** what a resource depends on and what could be affected by it, across resource groups and subscriptions, in an offline explorer and with `search`, `trace`, `findings`, `access` and `coverage` on the command line.
- **Flags** what Azure Advisor, Azure Policy and Defender for Cloud report, who holds which role, and settings worth a look: possible exposure and resources that look unused. Potential findings are labelled as potential. You can add your own rules from a local file.
- **Compares** two inventories, and keeps a local snapshot history with a timeline and retention you set.
- **Shows cost** when you ask for it: per subscription, resource group, service, location, resource and tag, month by month, with potential savings from resources that look unused. Each currency is totalled on its own; missing cost data is never shown as zero.
- **Reports and exports**: executive summary, security and governance, IT audit evidence, network, cost, change and details reports as HTML and PDF, plus Excel, CSV, editable draw.io and Visio diagrams, a Word document, SVG and PNG pictures and structured JSON. Values that look like secrets are hidden; only their property names are kept.
- **Documents** the environment for each audience (administrators, architects, security, auditors, executives, service providers) from named sections, as HTML, PDF, Word and Markdown, with your own templates and branding.
- **Automates**, if you want it: a configuration file, an unattended `run` with exit codes and `run.json`, printed schedules (`schedule print` installs nothing), an optional read-only local API (`serve`) and a `Dockerfile`.
- **Stays local.** Read-only, no cloud service, AI account or telemetry. Free forever.

Azure is supported today. Other providers are on the [roadmap](docs/roadmap.md), not in the product.

**What is and is not verified.** The Node.js commands are tested on fictional samples (`npm test`, `npm run test:slow`). The discovery options added since 1.0 are tested with mocks only and have not been run against a real tenant; the Visio and Word files were opened in LibreOffice, not in Microsoft Visio or Word; Lucidchart import is not tested. The full list, with a step-by-step check you can run yourself, is in the [acceptance checklist](docs/acceptance-checklist.md) and in [how SpartanAtlas compares](docs/comparison.md).

## What it looks like

All pictures are of the bundled fictional samples.

| | |
|---|---|
| ![Atlas environment overview of a fictional subscription: 16 resource groups as boxes with the links between them, and a search and filter panel](assets/screenshots/atlas-overview.png) Environment overview | ![Atlas network architecture view: networks and subnets with what is placed in each](assets/screenshots/atlas-network.png) Network architecture |
| ![Atlas security architecture view: exposed resources, public addresses, security groups and private endpoints](assets/screenshots/atlas-security.png) Security architecture | ![Atlas dependency view: what depends on what, told apart by how each link was read](assets/screenshots/atlas-dependency.png) Dependencies |
| ![Explorer page: search, filter and trace across the whole inventory](assets/screenshots/explorer.png) Explorer | ![Security and governance report](assets/screenshots/report-governance.png) Security and governance report |
| ![Network topology report](assets/screenshots/report-network.png) Network topology report | ![Executive summary report](assets/screenshots/report-summary.png) Executive summary |

## Quick start

One line installs SpartanAtlas in a `SpartanAtlas` folder in your home folder, with its diagram renderer and Microsoft's official Azure icons. It checks for [Git](https://git-scm.com/) and [Node.js 20+](https://nodejs.org/) first and, if either is missing, asks before installing it.

**Linux and macOS**

```bash
curl -fsSL https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.sh | bash
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.ps1 | iex
```

Missing tools are installed with winget on Windows, Homebrew on macOS, and your package manager or [nvm](https://github.com/nvm-sh/nvm) on Linux. Downloading the icons accepts [Microsoft's icon terms](https://learn.microsoft.com/azure/architecture/icons/). If the `SpartanAtlas` folder already exists, the script asks whether to replace it with a fresh copy or update it in place and keep your `inventories/` and `out/` folders. It never signs in to Azure. Read [install.sh](install.sh) or [install.ps1](install.ps1) before running it if you prefer. Installing by hand, updating and removing are in [Installation](docs/installation.md).

### Try it on the fictional samples, without Azure

From the `SpartanAtlas` folder (on Windows PowerShell, type `npm.cmd` for `npm`). None of these needs an Azure account, PowerShell or a network connection:

```bash
npm run doctor                                    # Node, renderer, icons; the discovery lines are information only
node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json
node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json vm-web-01 --to kv-prod-atlas
node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type summary --html-only   # out/reports/inventory-summary-report.html
node bin/spartanatlas.mjs export examples/azure-governance/inventory.json                             # out/exports/inventory/
node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/try/index.html     # open out/try/index.html
```

| To | Run |
|---|---|
| Render the three demo samples | `npm run demo`, then open `out/demo/index.html` |
| Render them with PDF reports | `npm run demo:full` (needs Chrome, Edge, Chromium or Brave) |
| See a multi-group sample in seconds, without the architecture diagrams | `node bin/spartanatlas.mjs render examples/azure-governance/inventory.json --no-classic --out out/try-atlas/index.html` |
| Try the governance sample: findings, reports, exports, cost, change report | `npm run sample:governance`, then open `out/samples/azure-governance/index.html` |

The five samples and what each shows are in [Samples](docs/samples.md). Rendering a sample with many resource groups takes minutes, because every architecture diagram is laid out; `--jobs` and the figures are in [Atlas diagrams](docs/diagrams.md).

## Map your own Azure

Needs [PowerShell 7.6](docs/installation.md) and the Reader role. The Azure PowerShell modules it uses (Az.Accounts and Az.ResourceGraph) are installed for your account the first time you sign in, after asking. From the SpartanAtlas folder:

```bash
npm run signin          # sign in and choose a subscription
npm run discover:full   # read every resource group, then write the PDF report
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

On Windows PowerShell, type `npm.cmd` for `npm`. Choose how much to read:

| To read | Run |
|---|---|
| The subscription chosen at sign-in | `npm run discover` |
| Several subscriptions | `npm run discover -- -SubscriptionId <id>,<id>` |
| Every enabled subscription you can see | `npm run discover -- -AllSubscriptions` |
| Everything under a management group | `npm run discover -- -ManagementGroupId <name>` |
| One resource group | `npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/<name>` (the fully qualified resource ID; a bare name is refused) |
| Only resources with a tag, of some types, or in some regions | add `-Tag env=prod`, `-ResourceType <type>,<type>`, `-Location <region>` |
| Advisor, Policy, Defender for Cloud and role assignments too | add `-Governance` |
| Policy assignments and exemptions, secure score, Defender plans, role definitions, locks | add `-GovernanceDetail` |
| What each resource cost (needs Cost Management Reader) | add `-Cost` |
| Display names of the principals in role assignments (needs directory read access) | add `-PrincipalNames` |
| Child records such as DNS record sets and scale set instances | add `-ResourceDetail` |
| What Application Insights recorded your applications calling (needs Log Analytics Reader) | add `-RuntimeDependencies` |

The ways to sign in and the smallest role for each option are in [Authentication and permissions](docs/authentication.md). Then ask questions of the inventory, all offline:

```bash
node bin/spartanatlas.mjs report inventories/<file>.json --type all        # summary, governance, audit, network and details PDFs
node bin/spartanatlas.mjs report inventories/<file>.json --type cost --cost-tag owner   # cost report, when read with -Cost
node bin/spartanatlas.mjs document inventories/<file>.json --profile security           # documentation for one audience
node bin/spartanatlas.mjs export inventories/<file>.json                   # Excel, CSV, draw.io, Visio, Word, SVG, JSON (PNG: --format all)
node bin/spartanatlas.mjs trace inventories/<file>.json <resource-name>    # dependencies and possible impact
node bin/spartanatlas.mjs findings inventories/<file>.json                 # reported and potential findings
node bin/spartanatlas.mjs access inventories/<file>.json <resource>        # roles assigned at or above it, policy and locks
node bin/spartanatlas.mjs diff inventories/<earlier>.json inventories/<later>.json   # what changed
node bin/spartanatlas.mjs snapshot save inventories/<name>.json                      # keep it in a local history
```

Your inventories and output stay in `inventories/` and `out/`, which Git ignores. Every command, with a working example: [user guide](docs/user-guide.md).

## Automate it

All optional, and nothing runs in the background unless you install it yourself:

```bash
node bin/spartanatlas.mjs config init                                    # spartanatlas.config.json: what to produce, where, named profiles
npm run discover -- -Governance && node bin/spartanatlas.mjs run inventories --profile weekly   # diagrams, reports, exports, snapshot, run.json
node bin/spartanatlas.mjs schedule print --every week --at 06:15 --profile weekly   # prints a crontab line, a systemd timer, a Task Scheduler command
node bin/spartanatlas.mjs serve inventories/<file>.json                  # read-only REST API on 127.0.0.1 with a random token
```

`run` never runs discovery or signs in; it ends with a distinct exit code for a scheduler and writes a machine-readable `run.json`. `schedule print` only prints: it installs nothing. `serve` is off unless you start it, answers `GET` only, and listens on this computer only. The configuration file never holds credentials. There is a `Dockerfile` for running the command line in a container. Details: [automation](docs/automation.md).

## Documentation

| Guide | What is in it |
|---|---|
| [Installation](docs/installation.md) | Prerequisites on Linux, macOS and Windows, installing by hand, Docker, updating, removing, and what is not tested on each system |
| [Samples](docs/samples.md) | The five fictional samples, what each demonstrates, how to render and regenerate them, and a walkthrough |
| [User guide](docs/user-guide.md) | Every command, by task, each with an example that runs on a sample |
| [Authentication and permissions](docs/authentication.md) | The five ways to sign in, the smallest role for each discovery option, and what a refusal looks like |
| [Azure discovery](docs/azure-discovery.md) | Scopes, options, profiles, cost, resource detail, runtime dependencies, endpoints contacted, error cases |
| [Atlas diagrams](docs/diagrams.md) | The interactive diagrams of the whole environment: types, overlays, saved layouts, applications, templates, limits |
| [Explore, search, trace and compare](docs/intelligence.md) | The explorer, dependency tracing and possible impact, findings, comparing two inventories |
| [Network topology](docs/network-topology.md) | What the network page shows, how a hub is recognised, and why configured is not reachable |
| [Snapshot history](docs/snapshots.md) | Keeping inventories in a local folder, comparing over time, the timeline and History page, retention, export and import |
| [Reports and exports](docs/reports-and-exports.md) | Every report type including cost, every export format (Excel, CSV, draw.io, Visio, Word, SVG, PNG, JSON), exporting part of an inventory |
| [Technical documentation](docs/documentation.md) | `document`: sections and profiles for each audience, HTML, PDF, Word and Markdown, templates, branding with your logo, and your own rules |
| [Security and governance](docs/security-and-governance.md) | Advisor, Policy, Defender for Cloud, role assignments, governance detail, missing data |
| [Automation](docs/automation.md) | The configuration file and profiles, the unattended `run`, exit codes, logging, printed schedules, the local REST API, Docker |
| [Performance and scale](docs/performance.md) | Measured time, memory and file size at 100 to 50,000 resources, the limits and guards, and what was not measured |
| [Troubleshooting](docs/troubleshooting.md) | Messages, error codes and exit codes, and what to do |
| [Platforms](docs/platforms.md) | Differences between Linux, macOS and Windows: execution policy, sign-in windows, browsers for PDF, CI |
| [How it works](docs/how-it-works.md) | The pipeline from discovery to output, the module map, the data formats, where secrets are removed, privacy |
| [Inventory format](docs/inventory-format.md) | The JSON file discovery writes |
| [Graph format](docs/graph-format.md) | The provider-neutral graph that diagrams, reports and exports are built from |
| [Azure coverage](docs/azure-coverage.md) | Generated: what is done with each Azure resource type, every relationship rule with its documentation page, and the limits |
| [Icons](docs/icons.md) | Official Azure icons and type mappings |
| [How SpartanAtlas compares](docs/comparison.md) | A sourced feature comparison with Cloudockit and Azure Resource Inventory, with the state of each SpartanAtlas capability |
| [Acceptance checklist](docs/acceptance-checklist.md) | A local acceptance test, step by step: each command, the expected result, then the checks that need your own Azure sign-in |
| [Develop and test](docs/development.md) | Tests, CI, the provider contract, the wiki and the live samples |
| [Roadmap](docs/roadmap.md) | What is open for Azure, and the providers that may follow. Proposals only |
| [Changelog](CHANGELOG.md) | What changed in each release |
| [Security policy](SECURITY.md) | The threat model, how to report a vulnerability, what was reviewed |

## License

Free to use, including at work, under the [PolyForm Shield License 1.0.0](LICENSE). You can change it and share it with the license and its notice. You cannot sell it or build a competing product with it. Diagrams and inventories you create are yours. SpartanAtlas is source-available rather than open source, because of that noncompete term; for a commercial license, contact CloudSpartan Technology Services, LLC at [contact@cloudspartan.io](mailto:contact@cloudspartan.io). Copyright © 2026 CloudSpartan Technology Services, LLC ([cloudspartan.io](https://cloudspartan.io)).

## Credits

Created and maintained by **The Vibe Spartan**, built with [Claude Code](https://claude.com/claude-code) (Anthropic) as AI pair programmer. Diagrams are rendered by [Archify](https://github.com/tt-a1i/archify) (Apache 2.0); Azure icons are Microsoft's, used under [its icon terms](https://learn.microsoft.com/en-us/azure/architecture/icons/). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Support and contributing

Report problems in [Issues](https://github.com/CloudSpartanLabs/SpartanAtlas/issues/new/choose), ask questions in [Discussions](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions), and report security problems privately ([SECURITY.md](SECURITY.md)). Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. If SpartanAtlas saves you time, you can [buy me a coffee](https://buymeacoffee.com/9IZt58WAwR); every feature works without it.

## Star history

<a href="https://www.star-history.com/?repos=cloudspartanlabs%2Fspartanatlas&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=cloudspartanlabs/spartanatlas&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=cloudspartanlabs/spartanatlas&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=cloudspartanlabs/spartanatlas&type=date&legend=top-left" />
 </picture>
</a>
