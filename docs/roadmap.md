# Roadmap

**Azure first.** SpartanAtlas documents Azure today, and the open Azure work below comes before any other provider. The other providers on this page are intentions, in no fixed order and with no dates.

Everything on this page is a proposal. None of it is shipped, and none of it should be read as supported today. What is shipped is in the [README](../README.md) and the [changelog](../CHANGELOG.md); what is shipped but not yet confirmed against a real environment is in the [acceptance checklist](acceptance-checklist.md).

Every item keeps the same rules as today: free to use, local-first, read-only, least privilege, no telemetry, no uploads, fictional samples only, and no claim that is not backed by a field or a test.

## Azure: confirm what is built

Not new features, but the first thing on the list.

- **Run the live checks.** Every discovery option added since 1.0 (several subscriptions and management groups, filters, `-Governance`, `-GovernanceDetail`, `-Cost`, `-PrincipalNames`, `-RuntimeDependencies`, `-ResourceDetail`, the four non-interactive sign-in ways) is tested with Azure mocked only. [Part 2 of the acceptance checklist](acceptance-checklist.md#part-2-live-checks-with-your-own-azure-sign-in) lists the checks.
- **Open the Office files in Microsoft's programs.** The Visio, Word and Excel files are checked by tests and, for Visio and Word, in LibreOffice; not in Visio, Word or Excel. Importing the draw.io and Visio files into Lucidchart has not been tried.
- **macOS and Windows.** The 1.1.0 additions were developed and tested on Linux. They have not been through the macOS and Windows CI runners.
- **Sovereign clouds.** Azure Government and Azure operated by 21Vianet, selected at sign-in. The code takes endpoint addresses from the signed-in cloud; no run has confirmed it.

## Azure: open items

- **Reuse diagram pages that did not change.** `render` lays out every architecture diagram again on every run. A proposal (known in the design notes as option (c), the render cache): keep, beside each written page, a fingerprint of its input (the diagram input, the engine version, the icons, the options) and lay out only the groups whose fingerprint changed. It must stay local and must never show a stale page. `--jobs` shortens the wait in the meantime ([Performance](performance.md)).
- **Less memory for very large reports.** A report page is built in memory before it is written. At 50,000 resources the details report, the default set of exports and the full document need 2 to 4 GB ([Performance and scale](performance.md)). Writing pages piece by piece, as the JSON export already is, would lower that.
- **Effective routes and effective security rules.** The network pages show configured routes, rules and peerings. What Azure computes from them (effective routes on a network interface, effective network security rules, BGP and gateway-propagated routes, Virtual Network Manager rules) is not read. Azure computes them on request for a running machine, through an action the Reader role does not have, so nothing is built until there is a design that stays read-only and least-privilege.
- **Things Azure Resource Graph has no table for.** Some configuration is not in any Resource Graph table and is therefore not in an inventory: for example diagnostic settings, the blob, file, queue and table service settings of a storage account, and Front Door and CDN origin groups, origins and routes. Reading them takes one Azure Resource Manager request per resource. [Azure discovery](azure-discovery.md#what-is-not-read-and-why) has the list. Management locks were in this group and are now read from Azure Resource Manager with `-GovernanceDetail`; each of the others needs its own read-only call, a throttling plan and a check that Reader is enough.
- **The calling application as the origin of a runtime link.** `-RuntimeDependencies` records which targets Application Insights saw calls to, per Application Insights component. The link does not yet start at the application (the web app, function or cluster) that made the call.
- **Change counts on the timeline.** `snapshot timeline` and the History page show counts per snapshot (resources, links, findings, cost) and the difference from the snapshot before. They do not yet show how many resources were added, removed and modified between each pair; `snapshot compare` does that for two snapshots at a time.
- **Microsoft Entra ID beyond the minimum.** With `-PrincipalNames` discovery reads only the display name and kind of the principals that hold role assignments. Group membership, applications, service principals, directory roles, Conditional Access and Privileged Identity Management are not read, which is why access is shown as "assigned", never as "effective".
- **More about cost.** The cost report (what was billed, per currency, month by month, with potential savings) is built. Still proposals: forecasts, budgets and alerts against them, reservation and savings plan coverage and use, Advisor's own savings estimates, and currency conversion.
- **Quota use.** Regional quota and usage for compute, network and storage.
- **Defender for Cloud alerts and regulatory compliance status.** Assessments, secure score and plans are read; these two are not.
- **More resource types and links**, each with an icon mapping, a documentation link and a fictional fixture. [Azure coverage](azure-coverage.md) shows what is recognised today.
- **A published container image.** The Dockerfile builds locally; no image is published.

## Future providers and platforms

Each of these would be a separate read-only adapter with its own discovery, its own least-privilege permissions written down before any code, fictional fixtures, and the same evidence rule: a link exists only when a field states it. The graph, the reports and the exports are already provider-neutral ([How it works](how-it-works.md#layers)), so an adapter adds discovery, a normalizer and a provider profile, not new report code. None has been started.

| Platform | What it would document |
|---|---|
| **AWS** | Organizations, accounts, regions, and the resources and links the provider's read-only APIs describe |
| **Google Cloud** | Organizations, folders, projects and their resources |
| **VMware** | vCenter inventories: datacenters, clusters, hosts, virtual machines, networks, datastores |
| **Hyper-V** | Hosts, virtual machines, virtual switches, storage |
| **Microsoft ecosystem** | Microsoft Entra ID (users, groups, applications, service principals, directory roles), Microsoft 365 services, Intune (devices, policies), through Microsoft Graph with explicit read-only scopes |
| **On-premises** | Servers, network devices and services, from sources an organisation already has |
| **Kubernetes** | What runs inside a cluster: namespaces, workloads, services, ingress. Today a cluster is documented as a cloud resource only |
| **Multi-cloud views** | One estate across providers, with links between platforms only where a source states the relationship: an Azure resource and its Entra ID identity, a federated identity between clouds, a DNS record that points at another provider's address |

## Optional local AI

Plain-language explanations and question answering over an inventory, through a model that runs on your own computer, for example with [Ollama](https://ollama.com). Not built.

The privacy rule is fixed before any design: **an inventory, or anything derived from it, is never sent to an external service.** The feature would be off unless you turn it on, SpartanAtlas would never need it, it would work only with a model on your own computer, and the documentation would state exactly what is given to that model.
