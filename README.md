<p align="center"><img src="assets/brand/spartanatlas-helm.png" alt="SpartanAtlas Spartan Helm mark" width="128" height="128"></p>

<h1 align="center">SpartanAtlas</h1>

<p align="center"><strong>Discover. Visualize. Understand.</strong><br>Map your cloud resources and how they connect, on your own machine.</p>

<p align="center">
<a href="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml"><img src="https://github.com/CloudSpartanLabs/SpartanAtlas/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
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

You need [Node.js 20+](https://nodejs.org/) and [Git](https://git-scm.com/) ([how to install them](docs/platforms.md)). Then run one line to download SpartanAtlas, render the samples and open them:

**Linux**

```bash
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git && cd SpartanAtlas && npm run setup && npm run demo && xdg-open out/demo/index.html
```

**macOS**

```bash
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git && cd SpartanAtlas && npm run setup && npm run demo && open out/demo/index.html
```

**Windows** (PowerShell)

```powershell
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git; cd SpartanAtlas; npm.cmd run setup; npm.cmd run demo; start out\demo\index.html
```

On Windows, use `npm.cmd` in PowerShell: Windows blocks the `npm` script under its default execution policy ("running scripts is disabled on this system"). If a `SpartanAtlas` folder is already there from an earlier download, delete it first.

Add PDF reports with `npm run demo:full`.

## Map your own Azure

Needs [PowerShell 7.6](docs/platforms.md) and the Reader role. From the SpartanAtlas folder:

```bash
npm run signin          # sign in and choose a subscription
npm run discover:full   # read every resource group, then write the PDF report
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

On Windows PowerShell, type `npm.cmd` for `npm`. Read one resource group with `npm run discover -- -ResourceGroupName <name> -Full`. Your inventories and output stay in `inventories/` and `out/`, which Git ignores. Details: [user guide](docs/user-guide.md).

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

## License

Free to use, including at work, under the [PolyForm Shield License 1.0.0](LICENSE). You can change it and share it with the license and its notice. You cannot sell it or build a competing product with it. Diagrams and inventories you create are yours. SpartanAtlas is source-available rather than open source, because of that noncompete term; for a commercial license, contact The Vibe Spartan through GitHub.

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
