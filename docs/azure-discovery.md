# Azure discovery

`discovery/azure/` exports the resources in one Azure subscription, or one resource group in it, from Azure Resource Graph to a local JSON inventory. It only reads. It never changes Azure resources.

## Prerequisites

| Requirement | Version tested | Why this version |
|---|---|---|
| PowerShell | 7.6.10 | Latest patch of 7.6, the current LTS release, on 4 December 2026 (released 10 November 2026). PowerShell 7.4 LTS reached end of support on 10 November 2026. |
| Az.Accounts | 5.5.5 | Latest release on the PowerShell Gallery on 3 December 2026 |
| Az.ResourceGraph | 1.3.0 | Latest release on the PowerShell Gallery on 3 December 2026 |
| Pester (tests only) | 6.2.0 | |

Sources, checked on 3 December 2026:

- [PowerShell support lifecycle](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle). 7.6 is the current LTS release, and only its latest patch is supported. On 4 December 2026 that was 7.6.10, per the [PowerShell releases](https://github.com/PowerShell/PowerShell/releases).
- [Azure PowerShell support lifecycle](https://learn.microsoft.com/powershell/azure/azureps-support-lifecycle). Only the latest minor and patch version of the current Az major version is supported, so update the modules before a live run.

The script needs at least Az.Accounts 5.0.0 and Az.ResourceGraph 1.0.0, and PowerShell 7.4 or later. Use a supported release.

```powershell
Install-PSResource Az.Accounts, Az.ResourceGraph -Scope CurrentUser
```

You rarely need to run this yourself: if either module is missing or older than the minimum (Az.Accounts 5.0.0, Az.ResourceGraph 1.0.0), `npm run signin` and `npm run discover` ask, then install it from the PowerShell Gallery for your account only, with no administrator rights, on Windows, macOS and Linux. `SPARTANATLAS_YES=1` installs without asking.

`npm run signin`, `npm run discover` and `npm run test:pwsh` start `pwsh` from your PATH. If PowerShell is installed somewhere else, set `SPARTANATLAS_PWSH` to the full path of `pwsh`. If it cannot be started, they stop with exit code 127 and print the install command for your OS.

### Linux, macOS and Windows

Discovery runs the same on all three. The differences:

- **Install PowerShell 7.6.** Windows: `winget install --id Microsoft.PowerShell --source winget` (Windows PowerShell 5.1 is not enough). macOS: `brew install --cask powershell`. Linux: [Microsoft's package for your distribution](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux).
- **Sign-in.** On Windows, `npm run signin` uses the Windows sign-in window (the Web Account Manager broker, Microsoft's default), which can open behind the terminal. On macOS and on a Linux desktop, a browser opens. Over SSH on any OS, and on Linux without a display, you enter a code at https://microsoft.com/devicelogin. On Linux and macOS both scripts turn the broker off for their own process, because Az.Accounts does not ship its native library there.
- **Options through npm.** `npm run discover -- -Full` works in bash, zsh, cmd.exe and PowerShell 7 (npm 10 or later). Without `--`, npm keeps the option and discovery never sees it.
- **The `-Full` report** runs `bin/spartanatlas.mjs` with the same Node that started `npm run discover`, from the repository folder, so it works when Node is in a folder with spaces such as `C:\Program Files\nodejs`.
- **Inventory names** contain only lowercase ASCII letters, digits and hyphens, so a subscription name with `: ? * < > | " \ /` still gives a valid Windows file name.

See [Linux, macOS and Windows](platforms.md) for every prerequisite, browser discovery for PDF reports and the CI matrix.

## Check that you are ready

```bash
npm run doctor
```

Besides the renderer, it reports the PowerShell version, the installed Az.Accounts and Az.ResourceGraph versions, and whether an Azure sign-in is saved. It reads only your machine and never prints the account, tenant or subscription. Discovery is optional for rendering, so these lines are information or warnings, never failures.

Before a live run, confirm:

1. `npm run doctor` shows PowerShell 7.6 on its latest patch, Az.Accounts and Az.ResourceGraph at their latest versions, and a saved sign-in (after `npm run signin`).
2. You have permission to read the subscription, and you have chosen one resource group to start with.
3. The account has the **Reader** role on that scope.
4. The output path is under `inventories/`, which Git ignores.

## Permissions

The signed-in account needs the built-in **Reader** role on the subscription or resource group it reads. Reader is enough for Azure Resource Graph.

Azure Resource Graph leaves out resources the account cannot read and does not report an error. An empty or partial inventory can therefore mean missing access. Discovery warns when the result is empty.

## Run it

Sign in once, from the repository root, in your own terminal:

```bash
npm run signin
```

It asks for your Azure username (for example `name@company.com`) and signs you in through Microsoft's sign-in page, which handles your password and multifactor prompts. The script never sees your password. On a desktop, a browser opens with your username filled in. Without a desktop session (for example over SSH), or with `npm run signin -- -UseDeviceAuthentication`, you enter a code at https://microsoft.com/devicelogin instead. Add `-Tenant <tenant-id-or-domain>` if your account belongs to more than one directory.

After you sign in, it lists the enabled subscriptions the account can see, by name, and asks which one to map. If there is only one, it is selected for you. The choice is saved as your current Az context.

Then:

```bash
npm run discover
node bin/spartanatlas.mjs render inventories/<file>.json --out out/<name>/index.html
```

By default, `npm run discover` reads every resource group in the subscription you chose at sign-in and prints the subscription's name. To read one resource group only, add `-ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus`: the resource group's fully qualified ID, shown in the Azure portal under the group's **Properties** as **Resource ID**. Rendering an inventory with several resource groups writes one diagram per group and an index page (see the README). To read a different one without signing in again, add `-SubscriptionId <subscription-id>`. If you sign in with `Connect-AzAccount` yourself, the subscription selected in that session is used the same way.

`npm run signin` and `npm run discover` run `discovery/azure/Connect-SpartanAtlasAzure.ps1` and `discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1`, which you can also run directly with `pwsh`.

- `-SubscriptionId` is optional. Without it, discovery reads the one subscription selected at sign-in. It never reads every subscription the account can see.
- `-ResourceGroupId` is optional and narrows the query to one group. It takes the fully qualified ID, for example `/subscriptions/{subscriptionId}/resourceGroups/rg-production-westus`; the subscription is read from the ID, and a bare name is refused. Without it, every resource group in the subscription is read. If you also give `-SubscriptionId`, it must match the ID's subscription.
- `-Full` also writes a report of every resource read, with its key facts, links and all properties, to `out/reports/` as PDF and HTML. Secret values are never included: see the README's "Full report as a PDF".
- `-OutFile` is optional. The default is `inventories/<subscription>-<yyyyMMdd-HHmm>.json`, with `-<resource-group>` added after the subscription name when you give one. Names are reduced to lowercase letters, digits and hyphens. An existing file is not replaced unless you add `-Force`.

Run it from the repository root, as shown. The command prints the number of resources, the output path and the render command to run next. It never prints resource details.

The script runs in a new `pwsh` process. It uses the sign-in that `Connect-AzAccount` saved, which works while Az context autosave is on (the default). If you turned autosave off, run `Connect-AzAccount` and the script in the same PowerShell session.

## What it queries

```kusto
Resources
| where subscriptionId =~ '<subscription-id>'
| where resourceGroup =~ '<resource-group>'      // only with -ResourceGroupId
| project id, name, type, location, resourceGroup, subscriptionId, kind, sku, tags, identity, zones, managedBy, properties
| order by id asc
```

Results are read 1,000 rows per page. Discovery follows the skip token until there are no pages left. Subnets have no rows of their own in the `Resources` table. They are read from each virtual network's `properties.subnets`.

## Endpoints contacted

| Endpoint | When |
|---|---|
| Microsoft Entra ID (`login.microsoftonline.com`) | During `Connect-AzAccount` and token refresh, run by Az.Accounts |
| Azure Resource Manager (`management.azure.com`) | The Resource Graph query: `POST /providers/Microsoft.ResourceGraph/resources` |

Discovery runs `Update-AzConfig -CollectTelemetry $false -Scope Process`, so Az PowerShell data collection is off for its own process. Your saved Az settings do not change. The renderer contacts nothing.

## What goes in the inventory

The inventory holds each resource's `id`, `name`, `type`, `location`, `resourceGroup`, `subscriptionId`, `kind`, `sku`, `tags`, `identity` (type and principal IDs, never credentials), `zones`, `managedBy` and `properties`. It also records the scope (the subscription ID, the subscription's display name, and the resource group if you chose one), retrieval time, PowerShell and module versions, and page count. It never records the tenant, account name or tokens.

Resource properties can include names, IP addresses and tags. Treat an inventory as private, and keep it out of public issues, logs and agent memory. `inventories/` and `*.inventory.json` are ignored by Git.

## Errors and empty results

| Situation | Message starts with | Exit |
|---|---|---|
| No Azure session | `SpartanAtlas: no Azure session. Run npm run signin` | Terminating error |
| Signed in, but no subscription selected | `SpartanAtlas: no subscription is selected` | Terminating error |
| Account sees no enabled subscription (at sign-in) | `SpartanAtlas: signed in as ..., but this account cannot see any enabled subscription` | Terminating error |
| Access denied (403, `AuthorizationFailed`) | `SpartanAtlas: Azure denied read access to ... Ask for the Reader role` | Error ID `SpartanAtlas.Discovery.permission` |
| Expired session | `SpartanAtlas: the Azure session is missing or expired` | Error ID `SpartanAtlas.Discovery.authentication` |
| Throttled (429) | `SpartanAtlas: Azure Resource Graph throttled the request` | Error ID `SpartanAtlas.Discovery.throttled` |
| Invalid resource group name | `SpartanAtlas: '<name>' is not a valid Azure resource group name` | Argument error, before any query |
| Nothing returned | Warning: `no resources returned for ...` | Writes a valid, empty inventory |

Rendering an empty inventory stops with exit code 3 and explains that there is nothing to draw.

Permission errors do not repeat the account or object ID that Azure includes in its message.

## Tests

`npm run test:pwsh` runs the Pester tests in `discovery/azure/tests/`. They mock `Get-AzContext` and `Search-AzGraph` with the fictional pages in `discovery/azure/tests/fixtures/`, covering two-page pagination, an empty result, permission, throttling, unknown-subscription and unrecognized errors, a missing session, an unsafe resource group name, a round trip through `spartanatlas graph`, inventory file names that are valid on Windows (reserved characters, accented letters, device names, length), the Node path used by `-Full`, and that every script is UTF-8 without a byte order mark and parses.

## Results

| Run | Date | Result |
|---|---|---|
| Fixtures (Pester, PowerShell 7.6.6, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-03 | 11 of 11 passed |
| Fixtures (Pester, PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-04 | 11 of 11 passed |
| Fixtures (Pester, PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0, Linux), with the cross-platform file name, Node path and script encoding tests | 2026-12-04 | 26 of 26 passed |
| Readiness (`npm run doctor`, no-session error path with `npm run discover`) | 2026-12-04 | PowerShell 7.6.6, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0 found; no saved sign-in; discovery stopped with "no Azure session" before contacting Azure |
| Live Azure, whole subscription (PowerShell 7.6.10, Az.Accounts 5.5.5, Az.ResourceGraph 1.3.0) | 2026-12-04 | Completed. Details of the subscription are not recorded. |

Record a live run here without identifiers or details of the subscription: the date, the scope type (subscription or one resource group), PowerShell and module versions, and whether discovery, rendering and the report completed.
