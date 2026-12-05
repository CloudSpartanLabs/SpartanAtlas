<p align="center"><img src="assets/brand/spartanatlas-helm.png" alt="SpartanAtlas Spartan Helm mark" width="128" height="128"></p>

<h1 align="center">SpartanAtlas</h1>

<p align="center"><strong>Discover. Visualize. Understand.</strong><br>Map your cloud resources and how they connect, on your own machine.</p>

<p align="center">
<a href="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml"><img src="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml/badge.svg?event=release" alt="CI on the latest release"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue" alt="License: PolyForm Shield 1.0.0"></a>
<a href="docs/platforms.md"><img src="https://img.shields.io/badge/runs%20on-Linux%20%7C%20macOS%20%7C%20Windows-555" alt="Runs on Linux, macOS and Windows"></a>
<a href="https://buymeacoffee.com/9IZt58WAwR"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&amp;logoColor=black" alt="Buy me a coffee"></a>
</p>

<p align="center"><a href="https://cloudspartanlabs.github.io/SpartanAtlas/"><strong>Open the live samples →</strong></a><br>Interactive diagrams of fictional Azure estates, nothing to install.</p>

<p align="center"><a href="https://cloudspartanlabs.github.io/SpartanAtlas/azure-subscription/groups/rg-atlas-web.html"><img src="assets/screenshots/resource-group-diagram.png" alt="SpartanAtlas diagram of the fictional rg-atlas-web resource group: two virtual machines, their disks and network interfaces, a load balancer, a key vault and a managed identity, with each arrow labelled by the field that names its target" width="860"></a></p>

## What it does

- **Discovers** every resource in an Azure subscription, or one resource group, read-only.
- **Draws** one interactive diagram per resource group, with every arrow labelled by the field that creates the link.
- **Explains** each resource: key facts such as size, OS and IP addresses, its links, and all its properties.
- **Reports** everything in a styled PDF. Secret values are never shown, only their names.
- **Stays local.** No cloud service, AI account or telemetry. Free forever.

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

Then, from the `SpartanAtlas` folder (on Windows PowerShell, type `npm.cmd` for `npm`):

| To | Run |
|---|---|
| Render the fictional samples | `npm run demo`, then open `out/demo/index.html` |
| Render them with PDF reports | `npm run demo:full` |
| Sign in to Azure and choose a subscription | `npm run signin` |
| Map every resource group, with the PDF report | `npm run discover:full` |

Mapping your own Azure needs [PowerShell 7.6](docs/platforms.md) and the Reader role.

Missing tools are installed with winget on Windows, Homebrew on macOS, and your package manager or [nvm](https://github.com/nvm-sh/nvm) on Linux. Downloading the icons accepts [Microsoft's icon terms](https://learn.microsoft.com/azure/architecture/icons/). If the `SpartanAtlas` folder already exists, the script asks whether to replace it with a fresh copy or update it in place and keep your `inventories/` and `out/` folders. It never signs in to Azure. Read [install.sh](install.sh) or [install.ps1](install.ps1) before running it if you prefer.

<details>
<summary>Prefer to run the steps yourself?</summary>

With Git and Node.js 20+ installed:

```bash
# Linux and macOS
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git && cd SpartanAtlas && npm run setup && npm run icons:azure -- --accept-microsoft-icon-terms
```

```powershell
# Windows PowerShell: npm.cmd works even when the execution policy blocks npm
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git; cd SpartanAtlas; npm.cmd run setup; npm.cmd run icons:azure -- --accept-microsoft-icon-terms
```

Then use the commands in the table above. [Platforms](docs/platforms.md) covers installing the tools and the "running scripts is disabled" error.

</details>

## Map your own Azure

Needs [PowerShell 7.6](docs/platforms.md) and the Reader role. The Azure PowerShell modules it uses are installed for your account the first time you sign in, after asking. From the SpartanAtlas folder:

```bash
npm run signin          # sign in and choose a subscription
npm run discover:full   # read every resource group, then write the PDF report
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

On Windows PowerShell, type `npm.cmd` for `npm`. To read one resource group, you must give its resource ID:

| Field | Example | Description |
|---|---|---|
| Resource ID | `/subscriptions/{subscriptionId}/resourceGroups/rg-production-westus` | Fully qualified identifier. In the Azure portal: the resource group, then **Properties**, **Resource ID**. |

```bash
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus -Full
```

Your inventories and output stay in `inventories/` and `out/`, which Git ignores. Details: [user guide](docs/user-guide.md).

## Documentation

| Guide | What is in it |
|---|---|
| [Samples](docs/samples.md) | The three samples, what each file is, and a walkthrough |
| [User guide](docs/user-guide.md) | Discovery, diagrams, resource details, PDF reports, secrets, official icons |
| [Platforms](docs/platforms.md) | Installing on Linux, macOS and Windows, and troubleshooting |
| [Azure discovery](docs/azure-discovery.md) | Permissions, endpoints contacted, tested versions, error cases |
| [How it works](docs/how-it-works.md) | Architecture and privacy |
| [Graph format](docs/graph-format.md) | The provider-neutral graph that diagrams are drawn from |
| [Icons](docs/icons.md) | Official Azure icons and type mappings |
| [Develop and test](docs/development.md) | Tests, CI, the wiki and the live samples |
| [Roadmap](docs/roadmap.md) | What is planned next |
| [Changelog](CHANGELOG.md) | What changed in each release |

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
