# Samples

You need Node.js 20 or later and Git, on Linux, macOS or Windows ([Installation](installation.md)). No Azure account is needed. Run these from the repository root:

```bash
npm run setup          # one time: fetches the pinned Archify 3.3.4 renderer into vendor/archify
npm run demo           # diagrams and resource details for three samples
npm run demo -- -Full  # the same, plus a PDF report for each sample (or: npm run demo:full)
```

`npm run demo` ([scripts/demo.mjs](../scripts/demo.mjs)) renders three of the fictional samples into `out/demo/` and writes `out/demo/index.html`, a landing page that links to every diagram, details page and report. Open it in a browser. It works without a network connection.

Five fictional samples are in `examples/`. Every name, ID, address and amount in them is invented.

| Sample | Inventory | Size | What it shows | In `npm run demo` |
|---|---|---|---|---|
| One resource group | `examples/azure-vm-subnet/inventory.json` | 6 resources, 1 resource group | A VM traced to its subnet, with an inferred link and a reference outside the inventory. Renders in about two seconds | Yes |
| Small subscription | `examples/azure-subscription/inventory.json` | 36 resources, 5 resource groups | Links between groups | Yes |
| Enterprise landing zone (Meridian Freight) | `examples/azure-enterprise/inventory.json` | 136 resources, 16 resource groups | A hub-and-spoke estate in two regions: connectivity hub (firewall, VPN, Bastion), identity, shared services, production web, app and data spokes, disaster recovery, dev/test, Azure Arc branch servers and AI services. A few properties have secret-looking names and plainly fictional values, to show the secret filter | Yes |
| Governance (Atlas Outfitters) | `examples/azure-governance/inventory.json`, with an earlier `baseline.json` | 46 resources, 7 resource groups (1 without resources), 2 subscriptions | A management group, a hub and a production spoke with a cross-subscription peering; Advisor, Policy and Defender for Cloud findings; role assignments; deliberate exposure and unused resources; an empty resource group; fictional cost in USD (November 2026 in the inventory, October in the baseline, six months of history). The pair is what `diff`, `snapshot` and `--compare` examples use | No: `npm run sample:governance` |
| Landing zone (Larkspur Health) | `examples/azure-landing-zone/inventory.json` | 118 resources and 13 child records, 19 resource groups, 3 subscriptions | A connectivity hub (Azure Firewall with a policy, VPN and ExpressRoute gateways, Bastion, NAT gateway, DDoS plan, private DNS zones), a portal landing zone (Application Gateway, Front Door, Traffic Manager, App Service, Functions, AKS, SQL, Cosmos DB, Service Bus, Key Vault, private endpoints) and a management subscription. It exercises the network topology page, the configuration-derived links, the `runtime` part (seven targets Application Insights recorded calls to), `-ResourceDetail` child records, and one record of a made-up type, `microsoft.madeup/widgets`, to show generic handling | No: render it yourself |

```bash
npm run sample:governance     # the governance sample end to end into out/samples/azure-governance/: diagrams, every report, every export, the change report
npm run sample:governance -- --html-only     # the same without PDFs
node bin/spartanatlas.mjs render examples/azure-landing-zone/inventory.json --out out/samples/azure-landing-zone/index.html
```

Rendering the governance or landing-zone sample takes a few minutes, because every resource group's architecture diagram is laid out; the other commands in the [user guide](user-guide.md) take seconds on any sample.

## Regenerate the samples

Three samples are written by a script, so a change to a sample is a change to its script. Each script writes the same file every time.

```bash
node scripts/make-enterprise-sample.mjs      # examples/azure-enterprise/inventory.json
node scripts/make-governance-sample.mjs      # examples/azure-governance/inventory.json and baseline.json
node scripts/make-landing-zone-sample.mjs    # examples/azure-landing-zone/inventory.json
```

`examples/azure-vm-subnet/inventory.json` and `examples/azure-subscription/inventory.json` are edited by hand. `examples/` also holds a diagram template (`diagram-template.json`), a rule file (`rules/example-rules.json`) and three document templates (`templates/`).

Another generator, `node scripts/make-scale-inventory.mjs --count <n> --out <file.json>`, writes large fictional inventories for the measurements in [Performance](performance.md); it writes nothing into `examples/`.

Each diagram is written with its `.details.html` (key facts, links and properties of every resource), `.graph.json` (the provider-neutral graph, with the evidence for every link) and `.archify.json` (the diagram input passed to Archify). With `-Full`, each sample also gets `report.pdf` and `report.html`.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, written by `npm run demo:publish` (the same as `-Full`, into `demo/`), committed and published to GitHub Pages ([.github/workflows/pages.yml](../.github/workflows/pages.yml)). The demo refuses any inventory that is not a fictional fixture, and a test and the Pages workflow reject any other subscription ID. Render your own inventories with `spartanatlas render` to `out/`, which Git ignores.

![Index page for the fictional subscription: 36 resources and 18 links in 5 resource groups, with cards for the explorer, the reports and the atlas diagrams](../assets/screenshots/subscription-index.png)

Only `npm run setup` and the optional icon download use the network. Rendering needs no cloud credentials, AI account or hosted service, and SpartanAtlas sends no telemetry.

## Walk through the smallest sample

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

Resources show official Azure icons if you install them ([icons](icons.md)). Without icons, or for a type with no mapped icon such as the VM extension, a resource shows a generic symbol and its readable type, for example "Virtual machine extension".
