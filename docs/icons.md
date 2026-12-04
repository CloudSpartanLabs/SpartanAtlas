# Provider icons

SpartanAtlas shows each resource with its provider's official architecture icon when you supply the icon package. The icons are not stored in this repository.

## Azure

| | |
|---|---|
| Source | [Azure architecture icons](https://learn.microsoft.com/en-us/azure/architecture/icons/) (page updated 2026-11-05) |
| Package | `Azure_Public_Service_Icons_V25.zip`, version V25 |
| Download URL | https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip |
| SHA-256 | `f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339` |
| Retrieved | 2026-12-03 |
| Terms | "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You can copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." The package also includes `Microsoft_Terms_of_Use.pdf` and `Azure_Icons_FAQ.pdf`. |

### Why the icons are not bundled

The terms allow the icons in diagrams and documentation. They do not clearly allow redistributing the package inside a software repository, so SpartanAtlas asks you to supply it. A diagram you generate embeds the icons it uses, which is the permitted use.

### Install

Either:

```bash
npm run icons:azure -- --accept-microsoft-icon-terms
```

This downloads the package to `vendor/icons/azure/` (ignored by Git) and checks its SHA-256. Run it without the flag to see the terms first.

Or download the ZIP yourself and pass it, or the folder you extracted it to, to the renderer:

```bash
node bin/spartanatlas.mjs render <inventory.json> --azure-icons <path-to-zip-or-folder>
```

`npm run doctor` reports whether the package is installed and whether its checksum matches V25.

### Mapping

`src/providers/azure/types.mjs` maps each Azure resource type to a file in the package. SpartanAtlas embeds the original SVG unchanged and only scales it to 20 by 20 pixels. A test checks that every mapped file exists in the verified package.

| Azure type | Icon file |
|---|---|
| `microsoft.compute/virtualmachines` | `Icons/compute/10021-icon-service-Virtual-Machine.svg` |
| `microsoft.compute/disks` | `Icons/compute/10032-icon-service-Disks.svg` |
| `microsoft.network/networkinterfaces` | `Icons/networking/10080-icon-service-Network-Interfaces.svg` |
| `microsoft.network/virtualnetworks` | `Icons/networking/10061-icon-service-Virtual-Networks.svg` |
| `microsoft.network/virtualnetworks/subnets` | `Icons/networking/02742-icon-service-Subnet.svg` |
| `microsoft.network/networksecuritygroups` | `Icons/networking/10067-icon-service-Network-Security-Groups.svg` |
| `microsoft.network/publicipaddresses` | `Icons/networking/10069-icon-service-Public-IP-Addresses.svg` |
| `microsoft.network/loadbalancers` | `Icons/networking/10062-icon-service-Load-Balancers.svg` |
| `microsoft.storage/storageaccounts` | `Icons/storage/10086-icon-service-Storage-Accounts.svg` |
| `microsoft.resources/resourcegroups` | `Icons/general/10007-icon-service-Resource-Groups.svg` |

Types without a mapping, such as `microsoft.compute/virtualmachines/extensions`, keep Archify's generic symbol and show a readable type label, for example "Virtual machine extension". When no package is supplied, every resource is shown this way.

### Before adding icons or releasing

1. Open the source page and check for a newer package and any change to the terms.
2. If the package changed, download it, update `AZURE_ICON_PACKAGE` in `src/providers/azure/types.mjs` and the table above with the version, SHA-256 and retrieval date, then run `npm test`.
3. Map new types to the original files. Do not recolor or redraw them.

## Other providers

Each future adapter will record the same details: official source, terms, version or checksum, retrieval date and mapping.
