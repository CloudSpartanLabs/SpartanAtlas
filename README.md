<p align="center"><img src="assets/brand/spartanatlas-helm.png" alt="SpartanAtlas Spartan Helm mark" width="128" height="128"></p>

# SpartanAtlas

By The Vibe Spartan

[![CI](https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/CloudSpartanLabs/SpartanAtlas?style=flat&logo=github)](https://github.com/CloudSpartanLabs/SpartanAtlas/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/CloudSpartanLabs/SpartanAtlas/main)](https://github.com/CloudSpartanLabs/SpartanAtlas/commits/main)
[![Open issues](https://img.shields.io/github/issues/CloudSpartanLabs/SpartanAtlas)](https://github.com/CloudSpartanLabs/SpartanAtlas/issues)
[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue)](LICENSE)
[![Node.js 20 or later](https://img.shields.io/badge/Node.js-20%2B-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![PowerShell 7.6](https://img.shields.io/badge/PowerShell-7.6%20LTS-5391FE?logo=powershell&logoColor=white)](docs/azure-discovery.md)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/9IZt58WAwR)

**Discover. Visualize. Understand.**

**Free forever. Open to everyone.** SpartanAtlas helps an administrator answer two questions: what resources do I have, and how are they connected? It reads an inventory, records the field behind every connection, and draws an interactive diagram you open locally. It starts with Azure and is designed to add other platforms.

**[Open the live samples](https://cloudspartanlabs.github.io/SpartanAtlas/)**: interactive diagrams of a fictional subscription, in your browser, with nothing to install.

<p align="center"><a href="https://cloudspartanlabs.github.io/SpartanAtlas/azure-subscription/groups/rg-atlas-web.html"><img src="assets/screenshots/resource-group-diagram.png" alt="SpartanAtlas diagram of the fictional rg-atlas-web resource group: two virtual machines, their disks and network interfaces, a load balancer, a key vault and a managed identity, with each arrow labelled by the field that names its target" width="860"></a></p>

## Project status

Milestone 1, "trace a VM to its subnet", is working:

- Three fictional Azure samples render with one command (`npm run demo`) and are published as [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/): one resource group, a small subscription, and an enterprise landing zone of 136 resources in 16 resource groups. Each comes with resource details and a styled PDF report.
- Runs on Linux, macOS and Windows; CI checks all three ([docs/platforms.md](docs/platforms.md)).
- Read-only Azure discovery reads every resource group in a subscription, or one group, and exports an inventory that the same command renders. It has been tested against a live Azure subscription; no identifiers or details of that subscription are recorded (see [docs/azure-discovery.md](docs/azure-discovery.md#results)).

Everything under [Roadmap](#roadmap) is planned, not built.

## Try the sample

You need Node.js 20 or later and Git, on Linux, macOS or Windows ([docs/platforms.md](docs/platforms.md) lists what to install on each). Run these from the repository root:

```bash
npm run setup          # one time: fetches the pinned Archify 3.3.4 renderer into vendor/archify
npm run demo           # diagrams and resource details for every sample
npm run demo -- -Full  # the same, plus a PDF report for each sample (or: npm run demo:full)
```

`npm run demo` ([scripts/demo.mjs](scripts/demo.mjs)) renders the fictional samples into `out/demo/` and writes `out/demo/index.html`, a landing page that links to every diagram, details page and report. Open it in a browser. It works without a network connection.

| Sample | Inventory | What it shows |
|---|---|---|
| Enterprise landing zone (Meridian Freight, fictional) | `examples/azure-enterprise/inventory.json` | A hub-and-spoke estate in two regions: connectivity hub (firewall, VPN, Bastion), identity, shared services, production web, app and data spokes, disaster recovery, dev/test, Azure Arc branch servers and AI services. One diagram per resource group, an index, and details for every resource. |
| Small subscription | `examples/azure-subscription/inventory.json` | Five resource groups, with links between groups. |
| One resource group | `examples/azure-vm-subnet/inventory.json` | A VM traced to its subnet, with an inferred link and a reference outside the inventory. |

Each diagram is written with its `.details.html` (key facts, links and properties of every resource), `.graph.json` (the provider-neutral graph, with the evidence for every link) and `.archify.json` (the diagram input passed to Archify). With `-Full`, each sample also gets `report.pdf` and `report.html`.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, written by `npm run demo:publish` (the same as `-Full`, into `demo/`), committed and published to GitHub Pages ([.github/workflows/pages.yml](.github/workflows/pages.yml)). The demo refuses any inventory that is not a fictional fixture, and a test and the Pages workflow reject any other subscription ID. Render your own inventories with `spartanatlas render` to `out/`, which Git ignores.

<p align="center"><img src="assets/screenshots/subscription-index.png" alt="Index page for the fictional subscription: five resource groups, each with its resource, link and cross-group link counts and a link to its diagram" width="760"></p>

Only `npm run setup` and the optional icon download use the network. Rendering needs no cloud credentials, AI account or hosted service, and SpartanAtlas sends no telemetry.

### What the sample shows

The sample inventory (`examples/azure-vm-subnet/inventory.json`) is fictional. It holds a virtual machine, its network interface, a virtual network with two subnets, and a VM extension.

To follow the virtual machine to its subnet:

1. Select **vm-web-01**, or press Tab until it is focused and press Enter. The semantic passport opens.
2. Under **Outgoing**, select **nic-web-01**. Its label is the source field, `networkProfile.networkInterfaces[0].id`.
3. In the network interface's passport, select **snet-web**. Its label is `ipConfigurations[0].properties.subnet.id`.
4. Choose **Explain** on any resource to read each link's full field path and its line number in the inventory file.

On narrow screens, the passport folds its links behind a **relations** button, and the zoom controls sit below the diagram. With a keyboard, Tab from the selected resource moves into its passport, and Tab from the passport's last control moves on to the next resource. Shift+Tab reverses both. Following the VM to its subnet by keyboard takes 26 key presses on a desktop and 28 on a phone-sized screen.

The diagram marks three other cases:

- **Not in inventory.** The network interface references `nsg-web`, which is in a resource group outside the sample. It appears with a dashed arrow labelled `(unresolved)`.
- **Inferred.** No field on the VM extension names its virtual machine. The link comes from the resource ID path, so its arrow is dashed and labelled `inferred from resource ID`.
- **Membership only.** The shaded area is the resource group. Sharing a group never creates an arrow.

Resources show official Azure icons if you install them (see below). Without icons, or for a type with no mapped icon such as the VM extension, a resource shows a generic symbol and its readable type, for example "Virtual machine extension".

## Discover your own Azure resources

Discovery is read-only and needs PowerShell 7.6 (the current LTS release; Windows PowerShell 5.1 is not enough), Az.Accounts and Az.ResourceGraph, and the Reader role on the scope you choose. Discovery reads every resource group in one subscription, the one you choose when you sign in. You can narrow it to one resource group.

```bash
npm run doctor   # also reports PowerShell, the Az modules and whether you are signed in
npm run signin   # asks for your Azure username, signs you in, then asks which subscription to map
npm run discover   # all resource groups; writes inventories/<subscription>-<date>.json
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

To read one resource group only, run `npm run discover -- -ResourceGroupName <resource-group>`.

When an inventory spans more than one resource group, `render` draws one diagram per group, in `out/<name>/groups/`, and writes an index page listing every group with its resource and link counts. A whole subscription in one diagram would be too small to read. A link to a resource in another group is drawn in both groups' diagrams, and that resource is marked "other group" with the name of its group. Each group's page links back to the index. An inventory with one group renders to a single diagram, as in the sample.

### Resource details

Each resource on a diagram shows its key fact under its type: a VM's size, a network interface's private IP, a public IP address, a disk's size. Select a resource and its passport lists more key facts, its links, and a **Resource details** entry. Select a resource's icon (or double-click the resource) to open its details page directly.

The details page shows, for every resource: its key facts (for example size, operating system, image, IP addresses, subnet, SKU, access tier, TLS version, tags), each link with the field it comes from, and every property Azure Resource Graph returned, grouped and labelled. `render` writes one details page per diagram, and for a whole subscription also `details.html` for every group, linked from the index.

<p align="center"><img src="assets/screenshots/resource-details.png" alt="Details page for the fictional vm-web-01: key facts such as size Standard_B2s, Linux, the Ubuntu image, availability zone 1 and the admin user, then its links with the field behind each" width="760"></p>

### Full report as a PDF

```bash
npm run discover -- -Full                                    # every resource group
npm run discover -- -ResourceGroupName <resource-group> -Full # one resource group
npm run discover:full                                        # the same as the first line
```

Keep the `--`: without it npm drops `-Full` silently and no report is written.

`-Full` reads the inventory as usual, then writes a report of every resource to `out/reports/<inventory>-report.pdf` (and `.html`): a cover page, an executive summary (resources by category and by resource group, secrets hidden), a table of contents, then one section per resource group with a card for each resource: its key facts, links and all properties. Every page has a header and a "Page N of M" footer, and every table wraps to fit A4, so long IDs and paths are never cut off. To report on an inventory you already have, run `node bin/spartanatlas.mjs report inventories/<file>.json`, optionally with `--resource-group <name>`.

The PDF is printed by Chrome, Edge, Chromium or Brave, whichever is installed, in headless mode, from a local file, with a temporary browser profile so an open browser window does not interfere. Set `SPARTANATLAS_BROWSER` to choose one. Without a browser, the HTML report is still written. A large subscription makes a long report, because every property of every resource is included.

**Secrets are never shown.** A value whose property name or content looks like a password, key, token, credential or connection string is replaced with "[secret: value not shown]", in the diagram, the details page and the PDF. Each resource with one lists only the property names, and the summary gives the count. References that only name a secret (a Key Vault URI, a key's name or expiry) are shown. The rules are in [src/report/facts.mjs](src/report/facts.mjs).

Real inventories contain your resource names and addresses. The `inventories/` folder and any `*.inventory.json` file are ignored by Git. Keep real inventories out of issues and pull requests.

[docs/azure-discovery.md](docs/azure-discovery.md) covers prerequisites, tested versions, permissions, the endpoints discovery contacts, and the empty and error cases.

## Official Azure icons

Microsoft permits use of its Azure architecture icons in architectural diagrams, training materials and documentation. Its terms do not clearly cover bundling the icons in this repository, so you supply them:

```bash
npm run icons:azure   # shows the terms; rerun with -- --accept-microsoft-icon-terms to download
```

You can also pass your own copy of the ZIP or extracted folder with `--azure-icons <path>`. Icons are embedded in the HTML you generate, so it never fetches them from another host. See [docs/icons.md](docs/icons.md).

## How it works

```
inventory.json ──▶ normalize ──▶ graph (spartanatlas.graph/v1) ──▶ Archify diagram input ──▶ Archify render ──▶ diagram.html
(Azure discovery    (src/providers/   (src/graph/)                    (src/render/archify-ir.mjs)   + official icons
 or a fixture)       azure/)
```

- **Discovery** (`discovery/azure/`) only talks to Azure. It knows nothing about graphs or diagrams.
- **The graph** ([docs/graph-format.md](docs/graph-format.md)) has stable scoped IDs, types, display names, directed links, and evidence for each link: the field, its JSON pointer and its line in the inventory.
- **Rendering** uses the official [Archify](https://github.com/tt-a1i/archify) renderer. SpartanAtlas validates the diagram input with Archify before rendering, adds icons and a few viewer adjustments (`src/render/viewer.mjs`, [ADR 0004](docs/decisions/0004-viewer-adjustments.md)), then runs Archify's output check.

## Develop and test

```bash
npm test              # graph, normalizer, renderer and end-to-end render tests (Node)
npm run test:pwsh     # discovery tests with Pester; no Azure access, uses fixtures
npm run doctor        # checks Node, Archify, the icon package and discovery readiness
```

GitHub Actions runs `npm test`, `npm run demo` and `npm run demo -- -Full` on Ubuntu, macOS and Windows (Node 24, plus Node 20 and 26 on Ubuntu), and the Pester tests on all three, on every push to `main` and every pull request. Each run uploads its demo output as an artifact ([.github/workflows/ci.yml](.github/workflows/ci.yml)). CI uses no cloud credentials.

The [wiki](https://github.com/CloudSpartanLabs/SpartanAtlas/wiki) is generated from `docs/` on every push to `main` ([.github/workflows/wiki.yml](.github/workflows/wiki.yml)). Edit the files in `docs/`, not the wiki.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, published on every push to `main` that changes it ([.github/workflows/pages.yml](.github/workflows/pages.yml)). After changing the renderer or the samples, run `npm run demo:publish` with the icon package installed and commit `demo/`.

How to contribute is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Privacy

SpartanAtlas runs on your machine. Discovery contacts only Microsoft Entra ID (to sign in) and Azure Resource Manager (to query Azure Resource Graph). Inventories and diagrams stay where you write them. Discovery turns off Az PowerShell data collection for its own process. AI features are not part of SpartanAtlas. If they are added, they will be off unless you turn them on, and the documentation will say what data would leave your machine.

## Attribution

SpartanAtlas is an original project, designed and maintained by The Vibe Spartan.

### Contributors

| Contributor | Role |
|---|---|
| [The Vibe Spartan](https://github.com/CloudSpartanLabs) | Creator and maintainer: design, direction and review |
| [Claude Code](https://claude.com/claude-code) (Anthropic) | AI pair programmer: code, tests and documentation, credited as co-author on its commits |

Diagrams are rendered by [Archify](https://github.com/tt-a1i/archify) (Apache License 2.0). Azure icons are Microsoft's and are used under [Microsoft's icon terms](https://learn.microsoft.com/en-us/azure/architecture/icons/). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

SpartanAtlas is free to use and its source is public, under the [PolyForm Shield License 1.0.0](LICENSE). In plain terms (the license text is what counts):

- **You can** use SpartanAtlas for free, including at work and inside a company, and change it for your own use.
- **You can** share copies or forks, as long as you include the license and the `Required Notice` lines that credit The Vibe Spartan.
- **You cannot** sell SpartanAtlas, a modified version of it, or any product or service that competes with it, whether or not you charge for it.

Diagrams and inventories you create with SpartanAtlas are yours.

SpartanAtlas is source-available, not open source as the Open Source Initiative defines it, because of the noncompete term. For a commercial license, contact The Vibe Spartan through GitHub.

## Roadmap

These are proposals, not shipped features:

1. **Azure, continued.** Run and record a live, authorized discovery. Add fixtures for the public IP address and managed disk references the normalizer already reads, then add load balancers and private endpoints with their icon mappings.
2. **AWS accounts**, **Google Cloud projects**, **Microsoft 365 services** and **Microsoft Entra ID directory objects and relationships**. Each will be a separate, read-only adapter using supported provider APIs or Microsoft Graph, with explicit scopes, least-privilege permissions, fictional fixtures and official icon mappings.
3. **Cross-platform links** where a source states the relationship, for example an Azure resource and its Entra ID identity.
4. **Exports** and more sample inventories.
5. **Optional AI explanations**, off by default, with documentation of exactly what data would leave the machine.

## Support

SpartanAtlas is free and stays free. If it saves you time and you want to support its development, you can [buy me a coffee](https://buymeacoffee.com/9IZt58WAwR). Every feature works without it.

## Contributing

Report problems in [Issues](https://github.com/CloudSpartanLabs/SpartanAtlas/issues/new/choose), and request enhancements or ask questions in [Discussions](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions). Report security problems privately ([SECURITY.md](SECURITY.md)). Use only sanitized or fictional infrastructure data. See [CONTRIBUTING.md](CONTRIBUTING.md), including the license terms for contributions.
