# Samples

You need Node.js 20 or later and Git, on Linux, macOS or Windows ([docs/platforms.md](platforms.md) lists what to install on each). Run these from the repository root:

```bash
npm run setup          # one time: fetches the pinned Archify 3.3.4 renderer into vendor/archify
npm run demo           # diagrams and resource details for every sample
npm run demo -- -Full  # the same, plus a PDF report for each sample (or: npm run demo:full)
```

`npm run demo` ([scripts/demo.mjs](../scripts/demo.mjs)) renders the fictional samples into `out/demo/` and writes `out/demo/index.html`, a landing page that links to every diagram, details page and report. Open it in a browser. It works without a network connection.

| Sample | Inventory | What it shows |
|---|---|---|
| Enterprise landing zone (Meridian Freight, fictional) | `examples/azure-enterprise/inventory.json` | A hub-and-spoke estate in two regions: connectivity hub (firewall, VPN, Bastion), identity, shared services, production web, app and data spokes, disaster recovery, dev/test, Azure Arc branch servers and AI services. One diagram per resource group, an index, and details for every resource. |
| Small subscription | `examples/azure-subscription/inventory.json` | Five resource groups, with links between groups. |
| One resource group | `examples/azure-vm-subnet/inventory.json` | A VM traced to its subnet, with an inferred link and a reference outside the inventory. |

Each diagram is written with its `.details.html` (key facts, links and properties of every resource), `.graph.json` (the provider-neutral graph, with the evidence for every link) and `.archify.json` (the diagram input passed to Archify). With `-Full`, each sample also gets `report.pdf` and `report.html`.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, written by `npm run demo:publish` (the same as `-Full`, into `demo/`), committed and published to GitHub Pages ([.github/workflows/pages.yml](../.github/workflows/pages.yml)). The demo refuses any inventory that is not a fictional fixture, and a test and the Pages workflow reject any other subscription ID. Render your own inventories with `spartanatlas render` to `out/`, which Git ignores.

![Index page for the fictional subscription: five resource groups, each with its resource, link and cross-group link counts and a link to its diagram](../assets/screenshots/subscription-index.png)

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
