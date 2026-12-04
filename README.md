# SpartanAtlas

By CloudSpartan

**Discover. Visualize. Understand.**

**Free forever. Open to everyone.** SpartanAtlas is a community-driven, open-source project for discovering infrastructure, mapping dependencies, and documenting how systems fit together. The project starts with Azure and aims to make infrastructure visibility accessible to teams of every size, without subscriptions or paywalls.

## Project status

SpartanAtlas is in the planning stage. This repository starts with the project charter and roadmap. Discovery, interactive rendering, and other capabilities below are planned.

## Origins and attribution


## Technical direction

- **Read-only Azure discovery.** Target currently supported PowerShell 7 releases and supported Microsoft Az modules, starting with `Az.Accounts`, `Az.ResourceGraph`, and `Az.Resources`. Use least-privilege Azure access and keep dependencies within Microsoft's support lifecycle. [PowerShell support](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle) · [Azure PowerShell support](https://learn.microsoft.com/powershell/azure/azureps-support-lifecycle)
- **Interactive diagrams.** Plan to integrate [Archify](https://github.com/tt-a1i/archify) to render discovered resources and dependencies as interactive diagrams that can be opened locally.
- **Official Azure icons.** Plan to use official Microsoft Azure architecture icons where their terms permit. Microsoft’s icon terms apply separately, including to any proposed bundling or redistribution. [Microsoft Azure architecture icons and terms](https://learn.microsoft.com/en-us/azure/architecture/icons/)
- **Local-first privacy.** Design discovery, processing, and rendering to run on a user's machine or self-hosted infrastructure. Azure discovery will authenticate to Azure and query its APIs. Inventory and diagrams are intended to stay local by default, without mandatory telemetry or uploads to a SpartanAtlas service. AI integrations, if added, will be optional and explicitly enabled.

## Roadmap

1. Build read-only Azure inventory and dependency discovery using current Microsoft modules.
2. Define a provider-neutral graph format and prototype local Archify rendering with Azure icons used under Microsoft's terms.
3. Add diagram exports, sample inventories, cross-platform tests, and setup and privacy documentation.
4. Explore additional cloud providers and optional AI-assisted explanations after the Azure workflow is established.

## Contributing

Feedback, use cases, and contributions are welcome. Use GitHub Issues to share ideas and use sanitized or fictional infrastructure data in public examples.
