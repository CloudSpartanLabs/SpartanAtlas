# Troubleshooting

Start with `npm run doctor`: it says what is installed and what is missing, and contacts nothing. Installing tools is in [Installation](installation.md); differences between operating systems (the PowerShell execution policy, sign-in windows, browsers for PDF) are in [Platforms](platforms.md).

When you ask for help, reproduce the problem with a fictional sample (`examples/`) and open an issue. Never attach a real inventory.

## Exit codes

| Code | Meaning | Commands |
|---|---|---|
| 0 | Done. A warning may still have been printed (a refused diagram, a PNG left out of `--format all`, a snapshot of a partial inventory) | all |
| 1 | An error: a command that does not exist (`unknown command "x". Commands: ...`), an option that does not exist (`Unknown option '--x'. ...`) or that this command does not accept (`--format does not apply to trace. Run "spartanatlas help trace" for its options.`), options that exclude each other (`render --no-classic --no-atlas`), a value it does not know (`--kind "x" is not known. Use: ...`), a selection option on a command that does not narrow (`access`, `trace`, `diff`, `coverage`), a file that was not found or is not valid, an unexpected failure. For `serve`: it could not listen | all except the automation commands for usage errors |
| 2 | For `run`, `config`, `schedule` and `serve`: a usage or configuration error, with `SA_USAGE` or an `SA_CONFIG_*` code. For the other commands: a file you gave that cannot be used, which is not a usage error: a rule file (`--rules`, or `rules` in the configuration: not found, not valid, or an unknown `--rule-set`), a document template (`document --template`), a logo or other branding setting (`--logo`). For `snapshot verify`: it found a problem it did not repair | `run`, `config`, `schedule`, `serve`; `report`, `document`, `export`, `findings` and every command that writes pages; `snapshot verify` |
| 3 | Nothing to work on: the inventory lists no resources or the selection holds none (commands that write output, see [below](#an-inventory-without-resources)), a name that is not in the inventory, `--min-cost` on an inventory without cost, a comparison with fewer than two snapshots | all |
| 4 | Output was written but something asked for could not be: a PDF could not be printed, `--format png` without a browser, a `run` step failed | `report`, `document`, `export`, `diff`, `run` |
| 5 | The snapshot store is busy (another command is writing to it), or `run` could not save or compare the snapshot | `snapshot`, `run` |
| 127 | PowerShell (`pwsh`) could not be started | `npm run signin`, `npm run discover`, `npm run test:pwsh` |

`run` uses 0, 2, 3, 4 and 5 exactly as listed in [Automation](automation.md#exit-codes); when both 4 and 5 apply the code is 4.

### An inventory without resources

An inventory that is valid but lists no resources is handled by one rule. The same rule applies to a selection (`--group`, `--account`, `--resource`, `--tag`) that holds no resource.

| Commands | What happens |
|---|---|
| `render`, `explore`, `report`, `document`, `export`, `trace` | Exit code 3, the message `<file> lists no resources, so there is nothing to <report, export, ...>.` (for a selection: `No resource matches that selection.`), and nothing is written |
| `run`, `serve` | Exit code 3 with `SA_INVENTORY_EMPTY` (for a selection: `SA_SELECTION_EMPTY`); nothing is written and the server does not start |
| `findings`, `search`, `access`, `coverage` | Exit code 0 and the line `This inventory lists no resources.` (for `findings` and `search` with a selection that holds no resource: `No resource matches that selection.`), then the usual answer. With `--json` the line goes to the error stream, so the output stays JSON |
| `snapshot save` | Exit code 0: the inventory is kept as a record of what was read, and the line `This inventory lists no resources.` is printed |

When the inventory records that its resource list was not read, or was read in part, the message adds: `The resource list was not read in full, so that is not the same as none existing.` Check the scope and the role of the account that ran discovery.

A name that the inventory does not have (a group, an account or a resource that is not in it) is a mistake, not an empty answer: every command ends with exit code 3 and names what it did not find.

## Error codes (`SA_*`)

`run`, `config`, `schedule` and `serve` end a message with a stable code in brackets, and put the same code in the log and in `run.json`. The list is `ERROR_CODES` in [src/automation/log.mjs](../src/automation/log.mjs).

| Code | Meaning | Exit code | What to do |
|---|---|---|---|
| `SA_USAGE` | The command line is incomplete or has an option that does not apply | 2 | Run the command with `--help` |
| `SA_CONFIG_NOT_FOUND` | The configuration file was not found | 2 | Check the path after `--config`, or run `config init` |
| `SA_CONFIG_INVALID` | The file is not valid JSON, breaks the `spartanatlas.config/v1` rules, or (when it was picked up from the current folder) names a path outside its own folder | 2 | `config validate` lists every problem with its path. Name the file with `--config` to allow paths elsewhere |
| `SA_CONFIG_SECRET` | The file holds a key or value that looks like a credential | 2 | Remove it. Credentials never belong in the file; sign-in is separate |
| `SA_CONFIG_EXISTS` | `config init` would replace an existing file | 2 | Add `--force`, or `--config <file>` to write elsewhere |
| `SA_PROFILE_UNKNOWN` | The named profile is not in the configuration | 2 | `config show` lists the profiles |
| `SA_INVENTORY_NOT_FOUND` | The inventory file or folder was not found, or the folder holds no inventory | 3 | Check the path. In Docker, check that the folder is really mounted ([Automation](automation.md#what-was-checked)) |
| `SA_INVENTORY_INVALID` | The file is not a SpartanAtlas inventory | 3 | It must have `"format": "spartanatlas.azure-inventory/v1"` |
| `SA_INVENTORY_EMPTY` | The inventory lists no resources | 3 | Check the scope and the role of the account that ran discovery |
| `SA_SELECTION_EMPTY` | The selection matches nothing in the inventory | 3 | Check the profile's `selection`, or `--group`, `--account`, `--resource`, `--tag` |
| `SA_OUTPUT_UNWRITABLE` | The output folder or the log file cannot be written | 2 | Check the path and its access |
| `SA_STEP_FAILED` | A step of `run` ended with an error; the others still ran | 4 | `run.json` names the step and its message; run that command by itself |
| `SA_STEP_TIMEOUT` | A step ran longer than an hour and was stopped | 4 | Turn diagrams off (`"diagrams": false`) or narrow the selection; see [Performance](performance.md) |
| `SA_PDF_UNAVAILABLE` | A report was written as HTML but could not be printed to PDF | 4 (for a configured document: a warning only) | Install Chrome, Edge, Chromium or Brave, set `SPARTANATLAS_BROWSER`, or set `"pdf": false` |
| `SA_DOCUMENT_INVALID` | A configured document could not be started: its template, its sections or the rule file cannot be used | 4 | `document --list` shows the section and profile names |
| `SA_DOCUMENT_FAILED` | A configured document was not written, or not in every format asked for | 4 | `run.json` has one entry per format |
| `SA_RULES_INVALID` | The rule file with your own rules cannot be used | 2 | The message names the rule and the problem ([Your own rules](documentation.md#your-own-rules)) |
| `SA_SNAPSHOT_UNAVAILABLE` | A snapshot store is configured, but this copy has no snapshot feature | 5 | Use a complete copy of SpartanAtlas |
| `SA_SNAPSHOT_PARTIAL` | A warning. The snapshot was saved, but the inventory's resource list is partial: a missing resource was not read, which does not show it is absent | 0 | Run discovery again when the cause is fixed |
| `SA_SNAPSHOT_LOCKED` | Another command was writing to the snapshot store. Nothing is damaged | 5 | Run again later. A lock older than 10 minutes is taken over |
| `SA_SNAPSHOT_FAILED` | The snapshot could not be saved or compared | 5 | `snapshot verify` checks the store |
| `SA_RETENTION_FAILED` | Old runs could not be removed, or the retention rule could not be checked | warning only | Check access to the output folder |
| `SA_BRANDING_UNUSABLE` | A warning. The logo named in the configuration cannot be used (missing, not a file, not an image, too large) | warning only | Fix `branding.logo`; everything is written without it |
| `SA_API_HOST_REFUSED` | `serve` was given an address other than this computer without `--allow-remote` | 2 | Leave `--host` out, or read [Remote access](automation.md#remote-access) |
| `SA_API_TOKEN_WEAK` | `SPARTANATLAS_API_TOKEN` is shorter than 32 characters or has characters a header cannot carry | 2 | Use a longer token, or unset it to get a random one |
| `SA_API_LISTEN_FAILED` | `serve` could not listen on the address or port | 1 | The port is in use; choose another or leave `--port` out |
| `SA_API_REQUEST_FAILED` | A request failed inside the server (HTTP 500) | server keeps running | Report it with the request path, using fictional data |
| `SA_INTERNAL` | An unexpected error | 1 | Report it with the message, using fictional data |

## Discovery

| What you see | Why | What to do |
|---|---|---|
| `SpartanAtlas: no Azure session. Run npm run signin` | No saved sign-in | `npm run signin` |
| `SpartanAtlas: the Azure session is missing or expired` | The saved session ran out | Sign in again |
| `SpartanAtlas: Azure denied read access to ... Ask for the Reader role`, and no file | The account can read nothing in the scope | Ask for Reader on the subscription, resource group or management group |
| Warning `this inventory is incomplete. N part(s) could not be read` | Azure refused or failed one part (cost, a governance list, a detail table). The rest was written | Look at the line printed for that part, and at `sections.<name>` in the file. [What a refusal looks like](authentication.md#what-a-refusal-looks-like) lists each case and the role to ask for |
| `Cost rows ...: denied` | No Cost Management Reader, or an Enterprise Agreement without "view charges" | Ask for the role on each subscription; the message says which case it is |
| `Cost rows ...: unavailable` | Cost Management does not cover this offer type | Nothing to fix. The report says cost is not available; it is never shown as zero |
| `Principal names: denied` | The identity cannot read the directory | A directory role such as Directory Readers. Role assignments still show object IDs |
| `Runtime dependencies ...: unavailable. No Log Analytics workspace is among the resources that were read` | The scope has no workspace | Widen the scope, or leave the option out |
| Defender for Cloud is "Not available" | No Defender plan evaluates the subscription | Nothing to fix in SpartanAtlas. It never enables Defender |
| Fewer resources than the portal shows | Azure Resource Graph returns only what the account can read, and a `-Tag`, `-ResourceType` or `-Location` filter narrows the read | Check the role and the scope line printed by discovery |
| `-AllSubscriptions` reads fewer subscriptions than expected | Only enabled subscriptions in the signed-in tenant are read | Sign in with `-Tenant` for another directory |
| `npm run discover -SubscriptionId ...` ignores the option | npm keeps options for itself unless they follow `--` | `npm run discover -- -SubscriptionId <id>,<id>` |
| `'<name>' is not a valid ...` for `-ResourceGroupId` | A bare name was given | Give the full resource ID: `/subscriptions/{subscriptionId}/resourceGroups/<name>` |
| `A profile never holds credentials` | A `-Profile` file has a key that looks like a credential or sign-in detail | Remove it; sign in separately |
| `SpartanAtlas: Azure Resource Graph throttled the request` | HTTP 429 after three retries | Wait, then run again |
| Service principal sign-in fails with an `AADSTS` code | Wrong tenant, application ID, secret or certificate | Look the code up in Microsoft's documentation; the message deliberately leaves out the application and tenant |
| Exit code 127 and an install command | `pwsh` was not found | Install PowerShell 7, or set `SPARTANATLAS_PWSH` to its full path |
| `npm : File ...npm.ps1 cannot be loaded because running scripts is disabled` | Windows PowerShell's execution policy | Type `npm.cmd` instead of `npm` ([Platforms](platforms.md#windows-running-scripts-is-disabled-on-this-system)) |

More discovery messages: [Azure discovery](azure-discovery.md#errors-and-empty-results).

## Diagrams

| What you see | Why | What to do |
|---|---|---|
| `Archify was not found ... Run "npm run setup" first` | The diagram renderer is not in `vendor/archify` | `npm run setup` (needs Git and the network, once) |
| `N of M architecture diagrams could not be laid out and were skipped: <names>. Their atlas views were written.` and, on the index page, a group marked **architecture diagram not drawn** | The layout engine refuses a diagram it cannot draw readably (a link through an unrelated resource, two links on one path, text too small). The exit code is still 0 and everything else was written | Open the group's atlas view, which the index links instead. The resources and links are complete in the details page, the explorer and the exports ([Atlas diagrams](diagrams.md)) |
| A resource group's diagram says "compact layout" | The full layout was too wide to read, so labels were shortened or neighbours from other groups left out | Nothing is lost: every link is in the details page, the explorer and the exports |
| `render` takes minutes | Every architecture diagram is laid out by the layout engine | `--jobs <n>` lays out several at once; `--no-atlas` or `"diagrams": false` in a `run` skip what you do not need. Measured figures: [Performance](performance.md) |
| An atlas diagram says it shows only part of the resources | The size guard draws at most 400 resources at a time | Use the search and filters on the page, or open a narrower diagram |
| A layout file is refused (`Every position needs a numeric x and y`, and similar) | Layout files are validated strictly | Save it again from the page with **Save layout** |
| Resources show a generic symbol | The Azure icon package is not installed, or the type has no mapped icon | `npm run icons:azure` ([Icons](icons.md)) |

## Reports, documents and exports

| What you see | Why | What to do |
|---|---|---|
| `PDF not written: No Chrome, Edge or Chromium found to print the PDF. ...` and exit code 4 | PDF is printed by a browser on your computer, and none was found | The HTML file was written; open it, or install a browser, or set `SPARTANATLAS_BROWSER` to one. Add `--html-only` to skip the PDF and end with 0 |
| PDF printing fails with a snap browser | Snap browsers can only read files under your home folder | Use Google Chrome from Google's package, or keep the output under your home folder ([Platforms](platforms.md#pdf-reports)) |
| `export --format png` ends with exit code 4 | PNG needs the same browser | As above. `--format all` leaves the PNG files out with a note instead of failing |
| A report says a part was "Not requested" | Discovery ran without the option for it | The "What was read" table names the option, for example `-Governance` |
| "Not read: access denied" for one part | The account lacks the role for that part | [The smallest role for each option](authentication.md#the-smallest-role-for-each-option) |
| "Partly read" | Some subscriptions or tables were read and others refused | The message says how many; a missing record was not read, which does not mean it does not exist |
| The cost report shows no amounts | The inventory has no cost: not requested, denied or unavailable | Run discovery with `-Cost`. Missing cost is never shown as zero |
| `Resource group "..." is not in this inventory. Groups: ...` (exit code 3; the same for `--account` and `--resource`) | The name given to `--group`, `--account` or `--resource` is not in the inventory | Use one of the names the message lists |
| `"No resource has the ID or name ..."` / `No resource matches ...` | The name is not in the inventory, or was misspelled | `node bin/spartanatlas.mjs search <inventory.json> <part-of-name>` |
| `N resources match "...". Give the full resource ID:` | The same name exists in several groups or subscriptions | Use one of the resource IDs the message lists |
| Two subscriptions have a resource group with the same name | Names are only unique inside a subscription | Add `--subscription` to `--resource-group`. Diagram files get a numbered name, for example `rg-shared-2.html` |
| draw.io shows empty boxes | Your draw.io does not have the Azure shape used | Export again with `--plain-shapes` |
| Excel warns about the file | Rare, with strict Excel builds | Use the CSV files, and please report it with the sample inventory |
| The Word table of contents has no page numbers | They are a field Word fills in | Right-click the table of contents in Word and choose Update Field |
| A value shows as `[secret: value not shown]` | Its property name or content looks like a secret | Intended. The filter matches names and shapes, so it can also hide a harmless value |

## Comparison and snapshots

| What you see | Why | What to do |
|---|---|---|
| The change report lists a resource as removed that still exists | The two inventories cover different scopes; the report says so at the top | Compare inventories taken with the same options |
| Resources listed as "not compared" | The later inventory's resource list is partial, or it was narrowed to other types, regions or scopes | Expected: a resource that was not read is not reported as removed ([details](snapshots.md#a-partial-resource-list-is-not-a-list-of-deletions)) |
| `A comparison needs two snapshots; <store> holds N` (exit code 3) | The store has fewer than two snapshots | `snapshot save` another inventory |
| Exit code 5 from a `snapshot` command | Another command holds the store's lock | Run it again later |
| `snapshot prune` deleted nothing | It only shows what would go until you add `--yes` | Add `--yes` |

## Configuration and automation

| What you see | Why | What to do |
|---|---|---|
| `spartanatlas: using ./spartanatlas.config.json from the current folder (branding and rules). --no-config ignores it.` (or `(branding)`, `(rules)`, `(run settings)`) | A configuration file in the folder you ran the command in was used without being named | Nothing, if that is your file. `--no-config` ignores it; `--config <file>` names one and prints no notice |
| `The logo "..." cannot be used: the file was not found or cannot be read. ...` (in `run` and `config validate` with `SA_BRANDING_UNUSABLE`) | `branding.logo` is relative to the folder the configuration file is in, and no file is there, or the file is not an image or is larger than 512 KB | Fix the path. Everything is written without the logo; it is a warning, and the exit code stays 0. `config init` writes no logo |
| A report carries an organisation name you did not ask for | The same implicit configuration file | See the first row |
| `run` ends with 4 on a server | `"pdf": true` without a browser, or a failed step | `run.json` names the step |
| Docker: `SA_INVENTORY_NOT_FOUND` although the file exists | Docker Desktop mounts only folders it shares with its virtual machine, by default your home folder | Keep inventories and output under your home folder, or add the folder under Settings, Resources, File sharing |
| The API answers `401` | No token, or the wrong one. The token changes at every start | Send `Authorization: Bearer <token>` with the token printed at start |
| The API answers `421` | The `Host` header does not name this computer and the port | Call it as `http://127.0.0.1:<port>`; in Docker, publish the same port number on both sides |
| The API answers `405` | A method other than `GET` | The API is read-only |
