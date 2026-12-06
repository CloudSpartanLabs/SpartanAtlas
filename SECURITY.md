# Security policy

SpartanAtlas reads cloud inventories, so please report security problems privately.

## Reporting

Use **Report a vulnerability** on the repository's **Security** tab (GitHub private vulnerability reporting). Do not open a public issue or discussion.

Include what is affected (discovery, rendering or the generated diagram), the steps to reproduce with fictional data, and the impact.

## Supported versions

Only the latest commit on `main` receives fixes.

## What SpartanAtlas is, for a threat model

- **Discovery** (`discovery/azure/`, PowerShell) signs in to Azure with your identity and reads. It writes one JSON inventory file on your computer.
- **Everything else** (`bin/spartanatlas.mjs`, Node.js, no npm dependencies) reads that file and writes HTML, PDF, office files and JSON on your computer. It contacts nothing.
- There is no server component, account, licence check, update check or telemetry. Nothing runs in the background unless you start `serve` or install a schedule yourself.

The things worth protecting are the inventory (resource names, addresses, settings, role assignments, and with `-PrincipalNames` the names of people), your Azure sign-in, and the computer SpartanAtlas runs on. The inputs that can be hostile are an inventory or snapshot archive from someone else, and the small files you can pass to it: configuration, rules, templates, layouts, logos.

## Discovery is read-only

Discovery needs the **Reader** role and never needs a write permission. Three opt-in options need one more read permission each (Cost Management Reader, Log Analytics Reader, directory read access); see [docs/authentication.md](docs/authentication.md).

Some reads use the HTTP method `POST`, because that is how the service takes a query. This is every `POST` discovery sends, and why each is a read:

| Request | Sent when | Why it is a read |
|---|---|---|
| `POST https://management.azure.com/providers/Microsoft.ResourceGraph/resources` (through `Search-AzGraph`) | Always: resources, containers, and with `-Governance`, `-GovernanceDetail` and `-ResourceDetail` the other Resource Graph tables | The body is a Kusto query. Resource Graph has no operation that changes a resource |
| `POST /subscriptions/{id}/providers/Microsoft.CostManagement/query` (or the same under `/resourceGroups/{name}` with `-ResourceGroupId`) | Only with `-Cost` | The body is a cost query: period, grouping, aggregation. It creates no export, budget or alert and costs nothing |
| `POST https://graph.microsoft.com/v1.0/directoryObjects/getByIds` | Only with `-PrincipalNames` | The body is a list of object IDs to look up. Nothing in the directory changes |
| `POST {log analytics endpoint}/v1/workspaces/{id}/query` | Only with `-RuntimeDependencies` | The body is one fixed log query. A query cannot change or delete log data |

The only other requests are `GET /subscriptions/{id}/providers/Microsoft.Authorization/locks` (with `-GovernanceDetail`) and the token requests Az.Accounts makes to Microsoft Entra ID when you sign in. The full list of endpoints is in [docs/azure-discovery.md](docs/azure-discovery.md#endpoints-contacted). Values that go into a query (tags, resource types, regions, IDs) are checked against strict patterns first.

"Read-only" has been checked by reading the code and by tests that mock Azure. It has not been confirmed against a real tenant's activity log since these options were added; the [acceptance checklist](docs/acceptance-checklist.md#part-2-live-checks-with-your-own-azure-sign-in) has that check.

## Credentials

- Interactive sign-in happens on Microsoft's page. SpartanAtlas never sees a password.
- A service principal secret is accepted only in the environment variable `SPARTANATLAS_CLIENT_SECRET`, never as a parameter. It is not printed, logged or written to an inventory, and it is removed from the script's process after use. `SPARTANATLAS_CLIENT_SECRET` and `SPARTANATLAS_API_TOKEN` are also removed from the environment of every process the Node.js commands start (the layout engine, the browser, PowerShell).
- Az PowerShell keeps your session in its own store. With a client secret that store can hold the secret. SpartanAtlas does not control it: prefer a certificate or a managed identity, and run `Disconnect-AzAccount` to remove a session.
- The configuration file (`spartanatlas.config.json`) and a discovery profile never hold credentials. A key or value that looks like one is refused, and the message does not repeat the value. This is a filter by name and shape, not a guarantee.
- The inventory records subscription IDs and names. It does not record the tenant ID, the signed-in account or tokens.

## Secrets in inventories and in output

- **The inventory file is not filtered.** It holds what Azure Resource Graph returned. A property or a tag can hold something secret that someone put there. With `-ResourceDetail`, discovery removes the properties Azure defines as places for secrets (`appSettings`, `connectionStrings`, `protectedSettings` and so on) before the file is written. Treat every inventory as confidential.
- **Every output is filtered.** Pages, reports, documents, exports, API responses and log lines pass through one filter (`redact()` and `redactText()` in `src/report/facts.mjs`): a value whose property name or content looks like a password, key, token, credential or connection string is replaced with `[secret: value not shown]`.
- **The limit.** The filter matches names and shapes. A secret stored under an ordinary name in an ordinary-looking value is not recognised. Read a report before you share it.
- **Snapshots are full copies.** A snapshot store, and a `.zip` written by `snapshot export`, hold the inventories byte for byte, unfiltered. On Linux and macOS the store is created readable by you only (folders 0700, files 0600), like run folders, `run.json` and log files. On Windows the files inherit the access of the folder they are in: put the store in a folder only you can read.
- **Names of people.** With `-PrincipalNames` the inventory holds display names from the directory. That is personal data; share such an inventory, and the reports made from it, accordingly.

## Files you give it are untrusted input

| Input | How it is handled |
|---|---|
| Inventory, graph | Parsed as JSON only. Every string is escaped for the format it is written into (HTML, XML, CSV, Markdown, draw.io, SVG). Generated pages carry a Content-Security-Policy that allows their own scripts by SHA-256 hash and nothing from the network. CSV cells that could be read as a formula are written as text. Names printed to a terminal have control characters removed |
| Snapshot archive (`snapshot import`) | Path traversal, links, duplicate names and oversized entries are refused. Each inventory is checked against its SHA-256 and the inventory rules before it is accepted |
| Rule file (`--rules`) | Data only: a closed set of operators over dotted paths. No code, no regular expressions, size and depth limits |
| Document template, diagram template, layout file | Strict validation: unknown keys, wrong types and values out of range are refused. Size limits |
| Application name pattern (`--app-pattern`) | A regular expression from the command line: length limit, shapes that can take exponential time are refused, and the match runs isolated with a time limit |
| Logo (`--logo`, `branding.logo`) | A local regular file of at most 512 KB whose first bytes match its type (PNG, JPEG, GIF). An SVG is accepted only as a plain drawing and is re-written after checks. It is embedded as data; nothing is fetched |
| Configuration file | Validated against `spartanatlas.config/v1`. Paths must be regular files or folders; an address in place of a path is an error |

### A configuration file in the current folder

`spartanatlas.config.json` in the folder you run a command in is used without being named (`run` for its settings; the other commands for `branding` and `rules`). Someone else could have put it there. So:

- one line on stderr says the file is being used whenever it was not named with `--config`;
- a file found this way may only name paths under its own folder. `run` stops with exit code 2 otherwise; the other commands leave the logo out with a warning and refuse the rule file;
- `--no-config` ignores the file.

The reason is that a configuration names where the snapshot store (a full copy of the inventory) and the reports go.

## The optional local API

`spartanatlas serve` starts a local REST API. It is off unless you start it, and it stops when you stop it. It is read-only (`GET` only), listens on `127.0.0.1` unless you add `--allow-remote`, requires a random bearer token that is printed once at start and compared in constant time, checks the `Host` header so that a web page elsewhere cannot reach it through DNS rebinding, sends no CORS headers, reads no file per request, limits request size and time, and passes every response through the same secret filter as the reports. It has no TLS and no user accounts: with `--allow-remote` the token and the answers cross the network unencrypted, so that mode is for a network you trust or behind your own TLS proxy. Details: [docs/automation.md](docs/automation.md#local-rest-api).

Anyone who can read the terminal where the token was printed, or the memory of your processes, can use the API while it runs. Set `SPARTANATLAS_API_TOKEN` to supply your own token without printing it.

## Docker

The repository ships a `Dockerfile`, not an image. The default image runs as a non-root user, holds the program and the pinned diagram renderer and nothing else (no inventory, output, configuration or credential), and can run with `--network none`. The base image is pinned by digest. The optional `discovery` target adds PowerShell and the Az modules; a container made from it signs in to Azure at run time with a sign-in you provide. Inside a container `serve` must listen on `0.0.0.0` with `--allow-remote`; publish the port as `-p 127.0.0.1:PORT:PORT` or it is reachable from the network. See [docs/automation.md](docs/automation.md#docker).

## Network use and telemetry

SpartanAtlas sends no telemetry and has no update check. The commands that use the network are the ones that say so:

| Command | Contacts |
|---|---|
| `npm run signin`, `npm run discover` | Microsoft Entra ID and Azure Resource Manager; Microsoft Graph and the Log Analytics query API only with `-PrincipalNames` and `-RuntimeDependencies` |
| The same two, when an Az module is missing and you agree | The PowerShell Gallery, to install Az.Accounts and Az.ResourceGraph for your account |
| `npm run setup`, the installers, `docker build` | GitHub, to fetch the pinned Archify release (the commit is checked); the installers also your package manager, and `docker build` the base image and Debian packages |
| `npm run icons:azure -- --accept-microsoft-icon-terms` | Microsoft, to download the Azure icon package (its SHA-256 is checked) |

Discovery and sign-in turn Az PowerShell data collection off for their own process (`Update-AzConfig -EnableDataCollection $false -Scope Process`) and warn if that cannot be applied. The layout engine's own update check is turned off when SpartanAtlas starts it. Generated pages reference nothing on the network.

## What was reviewed and what was not

During development of the unreleased 1.1.0 line, the changes since 1.0.1 were reviewed twice by reviewers that did not write the code: a code review for correctness and honest output, and a security review that read the source and ran the commands against hostile files. Neither reported a critical or high finding. The security review reported one medium finding, eight low ones and some notes. All nine findings and the notes below were fixed, each with a regression test that runs with `npm test` or `npm run test:pwsh`.

| Finding | What was fixed |
|---|---|
| The secret filter took quadratic time on a very long value (medium) | It now runs in linear time; a 3 MB value is filtered in well under a second |
| Credentials visible to child processes | `SPARTANATLAS_CLIENT_SECRET` and `SPARTANATLAS_API_TOKEN` are removed from the environment after they are read, and from the environment of every child process (layout engine, browser, PowerShell) |
| Slow connections could hold the local API | Header, request and keep-alive timeouts and a cap on connections |
| The log of refused requests could grow without limit | A bounded log, with refused requests rate-limited in it |
| Text from an inventory that did not pass the secret filter | Runtime dependency targets, policy and role names, account and container names and tags, and section messages now pass through it when the graph is built. A test inventory with 43 planted values checks that none reaches any output |
| Control characters in names printed to a terminal | Removed by one helper used by every command |
| A discovery profile could replace a file or write elsewhere | A profile may not set `Force`, and an `OutFile` from a profile must be a relative path below the current folder |
| An implicit configuration file was used silently by `run`, and could name paths elsewhere | `run` prints the same notice as the other commands, and a configuration picked up from the current folder may not name an output folder or snapshot store outside it; name the file with `--config` to allow that |
| Notes | draw.io tooltips are escaped as HTML; a duplicate `Host` header is refused; run folders, the snapshot store and logs are created for you only (0700 and 0600) on Linux and macOS; the Docker base image is pinned by digest |

### The script policy on each generated page

Every generated page carries a Content-Security-Policy in a `<meta>` element that starts with `default-src 'none'`: nothing is loaded from the network, and no page loads a script from a file or an address.

| Page | Scripts | Other sources |
|---|---|---|
| Reports and documents (details, summary, governance, audit, cost, change, history), the index page | None can run: the policy has no `script-src` | Styles inside the page; images embedded as `data:` |
| Atlas diagrams, the explorer, the network topology page | Only the page's own script, named by its SHA-256 hash (the network page of a small inventory has no script and no `script-src`). No other script and no inline event handler can run | Styles inside the page; images embedded as `data:` |
| Architecture diagrams (written by the layout engine, Archify) | Only the engine's scripts, each named by its SHA-256 hash. The policy is added when `render` finishes the page; the vendored engine is not modified | Styles inside the page; images and fonts from inside the page (`data:`, and `blob:` for the picture downloads the page makes in memory) |

Styles are allowed inline (`style-src 'unsafe-inline'`) on every page, because each page carries its own style sheet. Data blocks inside a page (`<script type="application/json">`) are not scripts and are not run.

### Accepted limits

Known, and not changed:

- **A link inside the configuration or profile folder is followed.** The rule that an implicit configuration may only name paths in its own folder compares paths as written. A symbolic link in that folder that points outside it is followed.
- **The publisher signature of the Az modules is not verified.** They are installed from the PowerShell Gallery by `Install-PSResource`, which checks the package against the gallery, not Microsoft's signature on the module.
- **Debian packages in a Docker image are not pinned.** The base image is pinned by digest, and PowerShell and the Az modules by version; what `apt-get` installs during the build is whatever Debian serves that day.
- **Memory on very large inventories.** At 50,000 resources the unsplit details report (`--split never`), `export` with the default formats and `document --profile full` use more than 2 GB ([Performance and scale](docs/performance.md)). A very large inventory, hostile or not, can therefore exhaust memory.
- **The secret filter matches names and shapes.** It can miss a secret under an ordinary name.

This was a review inside the project. **No external or third-party security audit has been done**, and SpartanAtlas claims no certification of any kind.

Not covered by those reviews:

- Any run against a real Azure tenant. Discovery was reviewed by reading it and by running its pure functions offline.
- Windows and macOS behaviour: reserved file names on NTFS, file access inherited from folders, Task Scheduler entries, the Windows sign-in broker.
- The generated office files opened in Microsoft Excel, Word or Visio, or imported into draw.io or Lucidchart. The draw.io tooltip escaping and the CSV formula guard were rated without those programs.
- PDF and PNG output (printed by a local browser) beyond content checks.
- The layout engine (Archify), Az PowerShell and PowerShell themselves.

## Scope for reports

In scope: discovery requesting more access than the read roles documented, data sent anywhere other than the endpoints in `docs/azure-discovery.md`, script injection through inventory content in a generated page or file, credentials or tokens written to an inventory or log, a value the secret filter should have replaced by its own rules, a hostile input file (see the table above) reading or writing a file outside the place it was given, and a planted configuration file redirecting output without the notice.

For the local API, also in scope: answering without the token, answering a request whose `Host` header names another site, accepting any method other than `GET`, reading a file named in a request, listening on a non-loopback address without `--allow-remote`, and a credential, token or inventory content written to a `run` or `serve` log.

Problems in Archify, Az PowerShell or PowerShell itself should be reported to those projects. Tell us too if they affect SpartanAtlas.
