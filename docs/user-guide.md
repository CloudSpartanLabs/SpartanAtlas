# Map your own Azure resources

Discovery is read-only and needs PowerShell 7.6 (the current LTS release; Windows PowerShell 5.1 is not enough), the Az.Accounts and Az.ResourceGraph modules (installed for your account on first use, after asking), and the Reader role on the scope you choose. Discovery reads every resource group in one subscription, the one you choose when you sign in. You can narrow it to one resource group.

```bash
npm run doctor   # also reports PowerShell, the Az modules and whether you are signed in
npm run signin   # asks for your Azure username, signs you in, then asks which subscription to map
npm run discover   # all resource groups; writes inventories/<subscription>-<date>.json
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

To read one resource group only, give its fully qualified resource ID:

```bash
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus
```

| Part | Example | Where to find it |
|---|---|---|
| Resource ID | `/subscriptions/{subscriptionId}/resourceGroups/rg-production-westus` | Azure portal: the resource group, then **Properties**, **Resource ID**. Or `az group show -n <name> --query id -o tsv`. |

The subscription comes from the ID, so you can read a group in any subscription you have Reader access to without choosing it at sign-in. A bare name such as `rg-production-westus` is refused, with a message showing the expected form.

When an inventory spans more than one resource group, `render` draws one diagram per group, in `out/<name>/groups/`, and writes an index page listing every group with its resource and link counts. A whole subscription in one diagram would be too small to read. A link to a resource in another group is drawn in both groups' diagrams, and that resource is marked "other group" with the name of its group. Each group's page links back to the index. An inventory with one group renders to a single diagram, as in the sample.

## Resource details

Each resource on a diagram shows its key fact under its type: a VM's size, a network interface's private IP, a public IP address, a disk's size. Select a resource and its passport lists more key facts, its links, and a **Resource details** entry. Select a resource's icon (or double-click the resource) to open its details page directly.

The details page shows, for every resource: its key facts (for example size, operating system, image, IP addresses, subnet, SKU, access tier, TLS version, tags), each link with the field it comes from, and every property Azure Resource Graph returned, grouped and labelled. `render` writes one details page per diagram, and for a whole subscription also `details.html` for every group, linked from the index.

![Details page for the fictional vm-web-01: key facts such as size Standard_B2s, Linux, the Ubuntu image, availability zone 1 and the admin user, then its links with the field behind each](../assets/screenshots/resource-details.png)

## Full report as a PDF

```bash
npm run discover -- -Full                                    # every resource group
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus -Full # one resource group
npm run discover:full                                        # the same as the first line
```

Keep the `--`: without it npm drops `-Full` silently and no report is written.

`-Full` reads the inventory as usual, then writes a report of every resource to `out/reports/<inventory>-report.pdf` (and `.html`): a cover page, an executive summary (resources by category and by resource group, secrets hidden), a table of contents, then one section per resource group with a card for each resource: its key facts, links and all properties. Every page has a header and a "Page N of M" footer, and every table wraps to fit A4, so long IDs and paths are never cut off. To report on an inventory you already have, run `node bin/spartanatlas.mjs report inventories/<file>.json`, optionally with `--resource-group <name>`.

The PDF is printed by Chrome, Edge, Chromium or Brave, whichever is installed, in headless mode, from a local file, with a temporary browser profile so an open browser window does not interfere. Set `SPARTANATLAS_BROWSER` to choose one. Without a browser, the HTML report is still written. A large subscription makes a long report, because every property of every resource is included.

**Secrets are never shown.** A value whose property name or content looks like a password, key, token, credential or connection string is replaced with "[secret: value not shown]", in the diagram, the details page and the PDF. Each resource with one lists only the property names, and the summary gives the count. References that only name a secret (a Key Vault URI, a key's name or expiry) are shown. The rules are in [src/report/facts.mjs](../src/report/facts.mjs).

Real inventories contain your resource names and addresses. The `inventories/` folder and any `*.inventory.json` file are ignored by Git. Keep real inventories out of issues and pull requests.

[Azure discovery](azure-discovery.md) covers prerequisites, tested versions, permissions, the endpoints discovery contacts, and the empty and error cases.

## Official Azure icons

Microsoft permits use of its Azure architecture icons in architectural diagrams, training materials and documentation. Its terms do not clearly cover bundling the icons in this repository, so you supply them:

```bash
npm run icons:azure   # shows the terms; rerun with -- --accept-microsoft-icon-terms to download
```

You can also pass your own copy of the ZIP or extracted folder with `--azure-icons <path>`. Icons are embedded in the HTML you generate, so it never fetches them from another host. See [icons](icons.md).
