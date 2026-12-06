# Automation: unattended runs, schedules, the local API and Docker

Everything on this page is optional. SpartanAtlas has no background service: nothing runs, listens or is scheduled unless you start it or install it yourself.

| Command | What it does |
|---|---|
| [`spartanatlas config`](#configuration) | Create, show and check `spartanatlas.config.json` |
| [`spartanatlas run`](#run-one-command-for-everything) | From one inventory: diagrams, reports, exports, a snapshot, a comparison and `run.json` |
| [`spartanatlas schedule print`](#schedules) | Print a crontab line, a systemd timer and a Task Scheduler command. Installs nothing |
| [`spartanatlas serve`](#local-rest-api) | A read-only REST API on `127.0.0.1`, off unless you start it |
| [Docker](#docker) | The command line in a container |

`run` and `serve` read an inventory file. They never run discovery and never sign in to Azure. Discovery stays a separate, visible step:

```bash
npm run discover -- -AllSubscriptions -Governance && node bin/spartanatlas.mjs run inventories
```

`run inventories` takes the newest `*.json` in that folder, which is the file discovery just wrote.

## Configuration

`spartanatlas.config.json` says where output goes and what to produce. It is read from the folder you run the command in, or from `--config <file>`. Without one, `run` uses the defaults: every report and every export as HTML and files, diagrams on, no snapshot store.

```bash
node bin/spartanatlas.mjs config init       # write a starting file with fictional names
node bin/spartanatlas.mjs config validate   # check it; exit code 2 lists every problem with its path
node bin/spartanatlas.mjs config show --profile weekly   # the settings a run would use, as JSON
```

`config init` never replaces an existing file unless you add `--force`.

```json
{
  "schema": "spartanatlas.config/v1",
  "output": "out/runs",
  "snapshots": { "store": "snapshots" },
  "diagrams": true,
  "reports": ["summary", "governance", "network"],
  "exports": ["xlsx", "csv"],
  "pdf": false,
  "branding": { "organisation": "Contoso Outfitters", "logo": "assets/brand/logo.png" },
  "retention": { "runs": 12, "snapshots": 52 },
  "profiles": {
    "weekly": { "description": "Everything, once a week.", "reports": ["all"], "exports": ["all"] },
    "prod-web": {
      "description": "One resource group, for the team that owns it.",
      "selection": { "resourceGroup": "rg-prod-web", "tags": ["env=prod"] },
      "diagrams": false,
      "reports": ["summary", "details"],
      "exports": ["xlsx"]
    }
  }
}
```

| Setting | Meaning | Default |
|---|---|---|
| `schema` | Must be `spartanatlas.config/v1` | required |
| `output` | Folder for runs. Each run gets its own subfolder | `out/runs` |
| `snapshots.store` | Folder of the [snapshot history](snapshots.md). With it, each run saves a snapshot and compares with the previous one | none |
| `diagrams` | Draw the diagrams (the slowest step on a large inventory) | `true` |
| `classic` | With `diagrams`: lay out the architecture diagram of every group. `false` leaves them out (`render --no-classic`) and keeps the atlas diagrams, the details pages and the explorer, which takes seconds instead of minutes. Also per profile | `true` |
| `jobs` | How many architecture diagrams the diagrams step lays out at once, 1 to 64 ([diagrams.md](diagrams.md)). Also per profile; `run --jobs <n>` wins over the file. The output does not depend on it | cores available minus one, at most 8 |
| `reports` | Report types: `details`, `summary`, `governance`, `audit`, `network`, `cost`, or `all`. `[]` for none | `["all"]` |
| `exports` | Export formats: `xlsx`, `csv`, `drawio`, `vsdx`, `docx`, `svg`, `png`, `json`, or `all`. `[]` for none. `png` needs a browser on the computer; with `all`, a missing browser leaves the PNG files out without failing the step | `["all"]` |
| `pdf` | Also print each report to PDF. Needs Chrome, Edge or Chromium on the computer. `--html-only` on the command line turns it off for one run | `false` |
| `branding.organisation` (or `organization`), `branding.logo`, `branding.accent`, `branding.classification` | Your organisation's name, the path of a logo file on this computer, an accent colour as `#rrggbb` and the classification label. Shown on every report and document beside "Generated with SpartanAtlas" ([Branding](documentation.md#branding)); the reports written by `run` take them from the same file | none |
| `rules.file`, `rules.set` | A file of your own rules and, optionally, one of its named sets. Used by `findings`, `document`, `report`, `export` and `run`; the results are always shown as potential findings from your own rules, apart from what a provider service reported ([Your own rules](documentation.md#your-own-rules)) | none |
| `documents` | A list of [technical documents](documentation.md) for `run` to write. Each entry: `profile` (required unless `template` sets it), `formats` (required: `html`, `pdf`, `docx`, `md`), and optionally `sections`, `exclude`, `detail`, `template` (a file), `selection` (as in a profile) and `name` (the folder it is written to; default: the profile). A name, section, format or detail level that is not known is an error, not a warning | none |
| `retention.runs` | Keep this many run folders per profile; older ones are removed after a successful write | keep all |
| `retention.snapshots`, `retention.days` | The rule for the snapshot history. `run` counts what is beyond it and never deletes a snapshot; see [Retention](#retention) | keep all |
| `profiles.<name>` | A named variation: `description`, `selection` (`subscription` or `account`, `resourceGroup` or `group`, `resource`, `tags`), and its own `diagrams`, `reports`, `exports`, `documents`, `pdf`, `output`, `discovery` | none |

In a `selection`, `account` means the same as `subscription` and `group` the same as `resourceGroup`: `{ "group": "rg-prod-web" }` and `{ "resourceGroup": "rg-prod-web" }` select the same thing. When both spellings of one are given, the Azure name is used. `config show` and `run.json` always show the selection under `subscription` and `resourceGroup`.

Paths in the file are relative to the folder the file is in. A profile overrides the top level one setting at a time. A profile name has letters, digits, `-` and `_` only, because it becomes part of folder names and of the printed schedule.

`profiles.<name>.discovery` is the path of a discovery profile file for the PowerShell side: a JSON file of discovery options, never credentials. `run` does not use it, because `run` never starts discovery; it records the file's name in `run.json`. `schedule print` passes it to discovery as `-Profile <file>` in the entry it prints. [Profiles](azure-discovery.md#profiles) lists the keys the file may hold, among them `ResourceType`, `Location`, `GovernanceDetail`, `Cost`, `CostType`, `CostHistoryMonths` and `PrincipalNames`; the same options can be written after `--` in `schedule print`, where they win over the file. In a schedule, discovery prints plain progress lines because its output is not a terminal; add `-NoProgress` there (or `"NoProgress": true` in the file) for a quiet log.

A report type or export format that this version does not know is accepted with a note and passed on as written, so that formats added to `report` and `export` later work without a change here. The step fails if the command does not accept it.

### Which file is read, and what it may name

- `run`, `config` and `schedule` read the file named with `--config`, else `spartanatlas.config.json` in the current folder.
- `report`, `document`, `export`, `findings` and the other commands that write output read only its `branding` and `rules` blocks, from the same place.
- Whenever the file in the current folder is used without `--config`, one line on stderr says so: `spartanatlas: using ./spartanatlas.config.json from the current folder (branding and rules). --no-config ignores it.` A file you named needs no notice. `config` and `schedule` print none either: the file is what they are asked to read. The steps that `run` starts are given it by name, and `run.json` names it under `configuration`.
- `run` says the same on stderr, with `(run settings)`. A file that was found this way, and not named, may only name paths under its own folder: `output`, `snapshots.store`, `branding.logo`, `rules.file`, a profile's `discovery` and a document's `template`. A path outside it stops `run` with exit code 2 (`SA_CONFIG_INVALID`); for the other commands the logo is left out with a warning and a rule file is refused. Name the file with `--config` (or `SPARTANATLAS_CONFIG`) to allow such paths. The reason: the snapshot store is a full copy of the inventory, and a file that somebody else left in a folder must not be able to send it, or the reports, elsewhere.
- `--no-config` reads no configuration file at all: `run` then uses the defaults, and no branding or rules are applied unless given as options. It cannot be combined with `--config`.
- Every path in the file (`output`, `snapshots.store`, `branding.logo`, `rules.file`, `documents[].template`, `discovery`) is relative to the folder the file is in, not to the folder the command runs in.
- A logo, a rule file and a template must be regular files. A folder, a device, a pipe, or a link that leads nowhere or in a circle is refused, and so is a file over its size limit (logo 512 KB, rule file 1 MB, template 256 KB, the configuration itself 1 MB for the commands that read only branding and rules). Nothing is fetched from a network: an address in place of a path is an error.

`config validate` also reads the files the configuration names, the way the commands that use them do. A logo that cannot be used is a warning (`SA_BRANDING_UNUSABLE`): the name is still shown and everything is written without the logo. `run` gives the same warning on the console, in the log and under `warnings` in `run.json`, and still ends with 0. A rule file or a document template that cannot be used is an error in `config validate` (exit code 2, with the path of the setting); in `run` a bad rule file stops the run before anything is written and a bad template fails that document's step.

`config init` writes no `branding.logo`. To add one, put the image beside the configuration and name it relative to that file, for example `"logo": "brand/logo.png"` for `brand/logo.png` in the same folder as `spartanatlas.config.json`.

### No credentials, ever

The file never holds a credential. A setting whose name looks like one (`password`, `clientSecret`, `apiKey`, `token`, `connectionString`, `certificate`, and so on) is refused wherever it sits, and so is a value that looks like a secret under any name (a storage key, a bearer token, a sign-in inside an address). The message gives the path of the setting and never repeats the value:

```
spartanatlas: spartanatlas.config.json cannot be used:
  - profiles.weekly.clientSecret: "clientSecret" looks like a credential. Credentials never belong in spartanatlas.config.json: ... [SA_CONFIG_SECRET]
```

This is a filter by name and by the shape of the value, not a guarantee. Sign-in is described in [Azure discovery](azure-discovery.md#service-principal-sign-in).

## Run: one command for everything

```bash
node bin/spartanatlas.mjs run <inventory.json | folder> [--profile <name>] [--config <file>] [--out <folder>]
                              [--html-only] [--no-diagrams] [--jobs <n>]
                              [--log-format text|json] [--log-file <path>] [--quiet]
                              [--rules <file.json>] [--rule-set <name>] [--compare <earlier.json>] [--no-config]
```

In order, `run`:

1. reads the inventory and narrows it to the profile's selection (`--account`, `--group`, `--resource` and `--tag` on the command line replace it; `--subscription` and `--resource-group` are the same options under their Azure names, so `run inventory.json --group rg-prod-web` and `run inventory.json --resource-group rg-prod-web` do the same);
2. draws the diagrams with the index, the explorer and the pages beside them (`diagrams/index.html`);
3. writes each configured report (`reports/<type>.html`, and `.pdf` with `"pdf": true`);
4. writes the exports (`exports/`);
5. with a snapshot store, saves the inventory as a snapshot and compares it with the snapshot taken just before it (`changes/change-report.html`);
6. writes each configured document (`documents/<name>/`), in every format asked for. Its `changes` section compares with the inventory named with `--compare`, else with the previous snapshot of the store; with neither, the section is left out and the document says so;
7. writes `run.json` in the run's folder and a copy as `last-run.json` beside the runs.

With a rule file (`--rules`, or `rules` in the configuration) the reports, exports and documents also list the results of your own rules, as potential findings. The file is checked before anything is written: one that cannot be used ends the run with exit code 2 and `SA_RULES_INVALID`.

A document's PDF needs a browser, like every PDF. Without one the other formats are written, the PDF is listed in `run.json` as `not-printed` with `SA_PDF_UNAVAILABLE` and a warning, and the run still ends with 0: ask for `pdf` in `formats` only where a browser exists if you want it every time.

Each step is the same command you would type yourself (`render`, `report`, `export`, `diff`, `document`), started as its own process. A step that fails does not stop the others.

Output goes to `<output>/<run id>/`, where the run ID is the UTC start time and the profile, for example `out/runs/20261205-061500Z-weekly/`. With `--out <folder>` the run writes into exactly that folder instead, which is convenient when another tool always reads the same place; retention of runs does not apply then.

Reports are HTML unless you ask for PDF. A server usually has no browser to print with, and a missing PDF would otherwise make every scheduled run end with exit code 4.

A cost report is written only when the inventory holds cost. Otherwise the step is skipped with the reason: missing cost is not zero cost.

### Exit codes

| Code | Meaning | What was written |
|---|---|---|
| 0 | Everything that was configured was produced | everything, and `run.json` |
| 1 | Unexpected error | unknown; read the message |
| 2 | Usage or configuration error: a wrong option, no such profile, a configuration that is invalid or holds a credential | nothing |
| 3 | The inventory is missing, is not an inventory, lists no resources, or the selection matches nothing | nothing |
| 4 | A diagram, report, export or document step failed or timed out, or the PDF of a report could not be printed | every other step, and `run.json` naming the step |
| 5 | Outputs were written, but the snapshot could not be saved or compared, or the snapshot feature is missing from this copy | the outputs, and `run.json` |

When both 4 and 5 apply, the code is 4. The other commands keep their own codes (`report` ends with 4 when a PDF could not be printed, 3 when nothing matches).

### run.json

`run.json` (`spartanatlas.run/v1`) is the record of one run, for a scheduler or a monitoring script:

```json
{
  "schema": "spartanatlas.run/v1",
  "generator": "SpartanAtlas 1.1.0",
  "runId": "20261205-061500Z-weekly",
  "profile": "weekly",
  "status": "ok",
  "exitCode": 0,
  "startedAt": "2026-12-05T06:15:00.120Z",
  "finishedAt": "2026-12-05T06:15:41.870Z",
  "durationMs": 41750,
  "inventory": { "file": "contoso-2026-12-05.json", "bytes": 81234, "sha256": "…", "retrievedAt": "2026-12-05T06:14:52Z", "resources": 46, "links": 49, "findings": 23 },
  "configuration": "spartanatlas.config.json",
  "settings": { "diagrams": true, "reports": ["all"], "exports": ["all"], "pdf": false, "selection": { "subscription": null, "resourceGroup": null, "resource": null, "tags": [] }, "snapshotStore": true, "discoveryProfile": null, "organisation": "Contoso Outfitters" },
  "output": "/home/you/SpartanAtlas/out/runs/20261205-061500Z-weekly",
  "steps": [
    { "id": "diagrams", "status": "ok", "exitCode": 0, "durationMs": 30112, "outputs": [{ "path": "diagrams/index.html", "bytes": 41234 }], "entry": "diagrams/index.html" },
    { "id": "report:summary", "status": "ok", "exitCode": 0, "durationMs": 412, "outputs": [{ "path": "reports/summary.html", "bytes": 73302 }], "entry": "reports/summary.html" },
    { "id": "export", "status": "ok", "exitCode": 0, "durationMs": 380, "outputs": [] },
    { "id": "snapshot", "status": "ok", "exitCode": 0, "durationMs": 9, "outputs": [] },
    { "id": "compare", "status": "ok", "exitCode": 0, "durationMs": 520, "outputs": [{ "path": "changes/change-report.html", "bytes": 90211 }], "entry": "changes/change-report.html" }
  ],
  "snapshot": { "id": "20261205T061452Z-76c576eb", "alreadyStored": false, "previous": "20261128T061449Z-883c666d", "complete": true, "resourcesPartial": false, "notRead": [], "changes": { "identical": false, "resources": { "added": 2, "removed": 0, "modified": 5 }, "propertyChanges": 11, "links": { "added": 3, "removed": 1 }, "roleAssignments": { "added": 0, "removed": 0 }, "findings": { "new": 1, "resolved": 2 }, "containers": { "added": 0, "removed": 0 }, "leftFilter": null, "joinedFilter": null, "notCompared": { "resources": 0, "links": 0, "findings": 0, "containers": 0 } } },
  "warnings": [],
  "log": { "format": "json", "file": "/home/you/SpartanAtlas/out/logs/spartanatlas-weekly.jsonl" }
}
```

- `status` is `ok`, `partial` or `failed`; `exitCode` is the code in the table above.
- A step's `status` is `ok`, `skipped` (with the reason in `message`), `degraded` (HTML written, PDF not), `failed` or `unavailable`. A step with a problem has an `errorCode` from the list below and a `message`.
- `outputs` are paths relative to `output`, with their size. `entry` is the file to open first.
- `inventory` holds the file name, its size and SHA-256, and counts after the selection. It holds no resource. `resources` counts resources only; when the inventory has child records (read with `-ResourceDetail`) they are counted apart in `childRecords`, for example `"resources": 118, "childRecords": 13`. The key is absent when there are none. References to something that is not in the inventory are not resources and are in neither number.
- `snapshot.changes` holds counts only. What changed is in the change report. `notCompared` (`resources`, `links`, `findings`, `containers`) counts what one of the two inventories did not read or cover: those are never counted as added, removed or resolved, so `identical: true` with a number there means "no difference in what both read", not "nothing changed". `leftFilter` and `joinedFilter` are numbers only when both inventories carry the same tag filter (otherwise `null`): resources that no longer match it (deleted, or the tag was removed or changed) and that now match it (new, or newly tagged). They are never part of `resources.removed` or `resources.added`.
- `documents` lists each configured document with its `status` and one entry per format: `{ "format": "docx", "path": "documents/security/…-security-document.docx", "status": "written" }`. A format that was not written has `"path": null`, a status of `not-printed` (a PDF without a browser) or `failed`, and an `errorCode`. The step `document:<name>` carries the reason and `comparedWith`, the file name of the inventory its changes were compared with, or `null`.
- `rules` is `null`, or `{ "file", "set", "rules", "potentialFindings" }` for your own rule file. `inventory.findings` never includes them.
- `run.json` is written whole or not at all (to a temporary file, then renamed).

On Linux and macOS a run folder and everything in it are readable by you only (folders 0700, files 0600), like the snapshot store and the log file, whatever your account's default is; `last-run.json` is 0600 too. An output folder that already existed keeps its own access. On Windows the files inherit the access of the folder they are in.

The file can contain names you supplied (profile, selection, organisation) and, in a failed step's `message`, the reason the command gave, which can name a resource group or a resource. Treat it like the reports beside it.

### Retention

- **Runs.** With `retention.runs`, the oldest run folders of the same profile are removed after a run is written. Only folders this command created are touched: a direct subfolder of `output`, named like a run, that holds a `run.json` with the same run ID. Anything else in the folder is left alone.
- **Snapshots.** `run` never deletes a snapshot. With `retention.snapshots` or `retention.days`, it counts the snapshots beyond the rule (`snapshot.beyondRetention` in `run.json`) and the log gives the command that removes them: `spartanatlas snapshot prune --keep <n> --yes`. `schedule print` adds that command to the entry it prints, where you can see it and take it out. See [Snapshot history](snapshots.md).

## Logging

`run` and `serve` write one line per event to standard output.

| Option | Effect |
|---|---|
| `--log-format text` | `2026-12-05T06:15:00.120Z INFO  [report:summary] Step finished status=ok exitCode=0 durationMs=412 files=1` (default) |
| `--log-format json` | One JSON object per line: `time`, `level`, `step`, `message`, and `data` when there is any |
| `--log-file <path>` | Also append every line to this file. It is created readable by you only (mode 0600; on Windows it inherits the folder's access) |
| `--quiet` (`run`) | With `--log-file`: write the log only to the file, so a scheduler mails you only when something is wrong |

```json
{"time":"2026-12-05T06:15:00.532Z","level":"info","step":"report:summary","message":"Step finished","data":{"status":"ok","exitCode":0,"durationMs":412,"files":1}}
```

`level` is `info`, `warn` or `error`. `step` is `run`, `config`, `diagrams`, `report:<type>`, `export`, `snapshot`, `compare`, `compare:summary`, `retention`, `serve` or `api`.

`serve` logs one line per request. Requests it refuses (a `4xx` answer) cost a sender nothing, so at most 20 of them are logged in any 10 seconds; the next line written carries `refusedNotLogged` with how many were left out. The program keeps only its newest 1000 log entries in memory; the console and the log file receive every line.

What a log line can hold: step names, counts, durations, exit codes, error codes, file names and paths, a profile name, a snapshot ID. What it never holds:

- inventory content: no resource name, ID, property or tag. A failure whose reason names something from the inventory (a resource group that was not found, for example) is logged with its code only; the reason goes to the terminal (standard error) and to `run.json`;
- the API token, request headers, query strings or resource IDs from requests: the API logs the route template (`/v1/resources/{id}/impact`), the method, the status and the duration;
- values that look like secrets: every line passes through the same filter as the reports, text is cut to 300 characters and kept on one line.

Standard error carries what a person needs when something goes wrong, in the form `spartanatlas: <reason> [<code>]`. It is not the log; if you redirect it to a file, treat that file like a report.

### Error codes

The codes are stable: a code keeps its meaning between releases.

| Code | Meaning | Exit code |
|---|---|---|
| `SA_USAGE` | The command line is incomplete or has an option that does not apply | 2 |
| `SA_CONFIG_NOT_FOUND` | The configuration file was not found | 2 |
| `SA_CONFIG_INVALID` | The configuration is not valid JSON or breaks the `spartanatlas.config/v1` rules | 2 |
| `SA_CONFIG_SECRET` | The configuration holds a key or value that looks like a credential | 2 |
| `SA_CONFIG_EXISTS` | `config init` would replace an existing file | 2 |
| `SA_PROFILE_UNKNOWN` | The named profile is not in the configuration | 2 |
| `SA_INVENTORY_NOT_FOUND` | The inventory file or folder was not found, or the folder holds no inventory | 3 |
| `SA_INVENTORY_INVALID` | The file is not a SpartanAtlas inventory | 3 |
| `SA_INVENTORY_EMPTY` | The inventory lists no resources | 3 |
| `SA_SELECTION_EMPTY` | The selection matches nothing in the inventory | 3 |
| `SA_OUTPUT_UNWRITABLE` | The output folder or the log file cannot be written | 2 |
| `SA_STEP_FAILED` | A pipeline step ended with an error; the others still ran | 4 |
| `SA_STEP_TIMEOUT` | A pipeline step ran longer than an hour and was stopped | 4 |
| `SA_PDF_UNAVAILABLE` | A report was written as HTML but could not be printed to PDF | 4 (for a configured document: warning only) |
| `SA_DOCUMENT_INVALID` | A configured document could not be started: its template, its sections or the rule file cannot be used | 4 |
| `SA_DOCUMENT_FAILED` | A configured document was not written, or not in every format asked for | 4 |
| `SA_RULES_INVALID` | The rule file with your own rules cannot be used | 2 |
| `SA_BRANDING_UNUSABLE` | The logo named in the configuration cannot be used (missing, not a file, not an image, too large). Everything is written without it | warning only |
| `SA_SNAPSHOT_UNAVAILABLE` | A snapshot store is configured, but this copy has no snapshot feature | 5 |
| `SA_SNAPSHOT_PARTIAL` | A warning, not a failure. The snapshot was saved and compared, but the resource list of the inventory is partial (discovery could not read a subscription, or the resource query did not finish). A resource that is missing was not read; that does not show it is absent, and the comparison reports nothing as removed | 0 |
| `SA_SNAPSHOT_LOCKED` | Another SpartanAtlas command was writing to the snapshot store, so no snapshot was saved. The store is not damaged: run again later | 5 |
| `SA_SNAPSHOT_FAILED` | The snapshot could not be saved or compared | 5 |
| `SA_RETENTION_FAILED` | Old runs could not be removed, or the snapshot retention rule could not be checked | warning only |
| `SA_API_HOST_REFUSED` | `serve` was given an address other than this computer without `--allow-remote` | 2 |
| `SA_API_TOKEN_WEAK` | `SPARTANATLAS_API_TOKEN` is too short or has characters a header cannot carry | 2 |
| `SA_API_LISTEN_FAILED` | `serve` could not listen on the address or port | 1 |
| `SA_API_REQUEST_FAILED` | A request failed inside the server (HTTP 500) | server keeps running |
| `SA_INTERNAL` | An unexpected error | 1 |

## Schedules

`schedule print` prints entries for you to install. It writes no file, registers no task and changes no schedule; there is no `schedule install`.

```bash
node bin/spartanatlas.mjs schedule print --every week --at 06:15 --weekday mon --profile weekly -- -AllSubscriptions -Governance
```

Everything after the lone `--` is passed to discovery as written. The other form is `--discover-args="-AllSubscriptions -Governance"`: it needs the `=`, because an option value that starts with `-` is otherwise read as another option.

```bash
node bin/spartanatlas.mjs schedule print --every day --at 23:30 --no-discover     # only run, on the newest inventory
```

| Option | Meaning |
|---|---|
| `--every day\|week` | How often |
| `--at HH:MM` | When, in 24-hour form, in the local time of the computer that runs the schedule |
| `--weekday mon..sun` | The day, with `--every week` (default `mon`) |
| `--profile <name>`, `--config <file>` | Passed to `run`. The profile must exist |
| `-- <options>` or `--discover-args="<options>"` | Options for discovery. Letters, digits, spaces and `- _ = . , : / @ { }` only: this text goes into a command you will install, so quotes, `$`, `;`, `&`, `\|` and the like are refused. A profile's `discovery` file is passed first as `-Profile <file>`; options written here come after it and win |
| `--no-discover` | Print only the `run` part, for the newest inventory already in `inventories/` |
| `--dir <folder>` | The SpartanAtlas folder the schedule runs in (default: this one) |

It prints three entries that run the same thing: discovery, then `run` on the newest inventory with the log appended to `out/logs/spartanatlas-<profile>.jsonl`, then `snapshot prune` when the configuration sets a snapshot retention.

- **crontab** (Linux and macOS): one line for `crontab -e`.
- **systemd timer** (Linux): a `.service` and a `.timer` for `~/.config/systemd/user/`, with the two `systemctl --user` commands that enable it.
- **Task Scheduler** (Windows): a short PowerShell script to save, and a `schtasks /Create` command that runs it. The commands live in a script because `schtasks` accepts at most 261 characters after `/TR`. The command has no `/F`, so it does not replace a task that already exists.

The entry for the system you are on uses your real folders and the full path of the Node.js you ran the command with. The entries for other systems use an example folder; adjust it. Read an entry before you install it, and remove it the same way you added it (`crontab -e`, `systemctl --user disable --now <name>.timer`, `schtasks /Delete /TN "SpartanAtlas\<profile>"`).

### Signing in without a person

A scheduled discovery uses the Az sign-in saved for the account the schedule runs as. No credential goes into the schedule entry or into `spartanatlas.config.json`.

The sign-in script offers five ways; [Ways to sign in](azure-discovery.md#ways-to-sign-in) compares them. Two suit a schedule, because they neither prompt nor store a secret you must rotate:

- **Managed identity** (prefer it when discovery runs inside Azure): `Connect-SpartanAtlasAzure.ps1 -ManagedIdentity`, with `-ManagedIdentityClientId <client-id>` for a user-assigned identity. It works only on an Azure resource that has a managed identity holding Reader, such as a virtual machine or Azure Automation. Nothing is stored.
- **Service principal with a certificate** (prefer it outside Azure): sign in once with `Connect-SpartanAtlasAzure.ps1 -ServicePrincipal ... -CertificateThumbprint ...`, holding only the Reader role. See [Service principal sign-in](azure-discovery.md#service-principal-sign-in) and [Scheduled discovery](azure-discovery.md#scheduled-discovery).

The others, for completeness:

- **Existing session** (`-UseExistingSession`): for a pipeline whose earlier step already signed this PowerShell in. It signs nothing in, so the schedule depends on that step and on the session not having expired.
- **Browser and device code** (`-DeviceCode`): both need a person, so neither suits a schedule. A saved interactive session works until it expires, and then the scheduled discovery fails.
- **Service principal with a secret**: only through `SPARTANATLAS_CLIENT_SECRET`, supplied by your scheduler's own secret store. Read the caveats in [Azure discovery](azure-discovery.md#service-principal-sign-in).

## Local REST API

`serve` answers questions about one inventory over HTTP, for scripts and local tools. It is off unless you start it, and it stops with Ctrl+C.

```bash
node bin/spartanatlas.mjs serve inventories/<name>.json --port 8080
```

```
SpartanAtlas local API: http://127.0.0.1:8080   (read-only, GET only; Ctrl+C stops it)
  token: 3q2-7wEXAMPLEexampleEXAMPLEexampleEXAMPLE00
         shown once and kept only in memory; a new one is made at every start.
```

```bash
TOKEN='<the token printed at start>'
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/v1/summary
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8080/v1/resources?search=web&kind=virtualmachines&limit=20"
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8080/v1/findings?severity=high"
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/v1/openapi.json
```

A resource is addressed by the `id` from a list, percent-encoded. Each item in a list carries a ready `href`:

```bash
ID='azure:/subscriptions/11111111-1111-1111-1111-111111111111/resourcegroups/rg-prod-web/providers/microsoft.compute/virtualmachines/vm-web-01'
ENC=$(node -p 'encodeURIComponent(process.argv[1])' "$ID")
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8080/v1/resources/$ENC"
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8080/v1/resources/$ENC/dependencies?depth=2"
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8080/v1/resources/$ENC/impact"
```

| Option | Meaning |
|---|---|
| `<inventory.json>` | The inventory to serve. A folder gives the newest inventory in it |
| `--store <folder>` | A [snapshot store](snapshots.md): adds `/v1/snapshots`, and without an inventory serves the newest snapshot |
| `--port <n>` | Port. Default `0`: any free port, shown at start |
| `--host <address>` | Address to listen on. Default `127.0.0.1` |
| `--allow-remote` | Needed for any address that is not this computer. See [Remote access](#remote-access) |
| `--account`, `--group`, `--resource`, `--tag` | Serve only part of the inventory. `--subscription` and `--resource-group` are the same options under their Azure names |
| `--log-format`, `--log-file` | As for `run` |

### Endpoints

All are `GET`. All answer JSON. All need the token.

| Path | Answer |
|---|---|
| `/health` | `{ "status": "ok", "readOnly": true, "resources": 118, ... }`, with `childRecords` when the inventory has them, and whether cost and snapshots are available |
| `/v1/summary` | Counts and highlights, and `coverage`: which parts of discovery were read |
| `/v1/resources?search=&kind=&group=&limit=&offset=` | A page of resources. `search` matches name, type, ID and tag values; `kind` a resource type, its last part or its label; `group` a resource group |
| `/v1/resources/{id}` | One resource: where it is, its tags, its findings, how many links it has |
| `/v1/resources/{id}/dependencies?depth=` | What it depends on, nearest first, each with the path of links and whether the path is stated by configuration or inferred |
| `/v1/resources/{id}/impact?depth=` | What could be affected if it changed, failed or was removed. Potential impact read from configuration, not a prediction |
| `/v1/findings?severity=&kind=&certainty=&limit=&offset=` | Findings. `reported` comes from the provider's own services; `potential` is read from configuration and may be intended |
| `/v1/costs` | Cost for the period discovery read. `404 cost_not_available` when the inventory holds no cost: missing cost is never shown as zero |
| `/v1/snapshots` | Snapshots in the store: ID, time, resource count, label. `404 no_snapshot_store` without `--store` |
| `/v1/openapi.json` | The OpenAPI 3.1 description of all of the above |

Lists return `{ "total", "offset", "limit", "items" }`; `limit` is 100 by default and at most 1000. `{id}` also accepts a native ID or an exact name when it matches one resource; more than one match is `409 ambiguous` with the candidates. Errors are `{ "error": { "code", "message" } }`.

A part of discovery that was not read (not requested, denied, unavailable) has no findings in the API. `coverage` in `/v1/summary` and `/v1/findings` says which parts were read, so that "no findings" is not mistaken for "nothing to find".

### What protects it

| Protection | Behaviour |
|---|---|
| This computer only | Listens on `127.0.0.1`. Any other address is refused with `SA_API_HOST_REFUSED` unless you add `--allow-remote` |
| Token | A random 256-bit token made at every start, printed once on the terminal and kept only in memory. Sent as `Authorization: Bearer <token>`; not accepted in the URL, a cookie or any other header. Compared in constant time. Wrong or missing: `401` |
| Your own token | Set `SPARTANATLAS_API_TOKEN` (at least 32 characters) to choose it; it is then not printed, and it is removed from the server's environment after it is read. There is no `--token` option, because options show in the process list |
| Host check | The `Host` header must name this computer and the port, otherwise `421`. This stops a web page elsewhere from reaching the API by pointing its own domain name at `127.0.0.1` (DNS rebinding). It is checked before the token |
| No CORS | No `Access-Control-*` header is ever sent, and `OPTIONS` is refused, so a browser does not hand a response to another site's script |
| Read-only | `GET` only; anything else is `405`. A request with a body is `413`. The server has no code that writes |
| No files | Nothing is read from disk per request and no path in the API is a file path. `../../etc/passwd` as an ID is a name that matches nothing: `404` |
| Secrets | Every response passes through the same filter as the reports: a value that looks like a secret is replaced with `[secret: value not shown]`. A filter, not a guarantee |
| Limits | Request target at most 2048 characters (`414`), headers 8 KiB (`431`), 5 s to send headers and 10 s for the request (checked every second, so a slow connection is closed within about a second of its limit), idle connections closed after 15 s, 64 connections, a request with more than one `Host` header refused (`400`), lists at most 1000 items, unknown or repeated query parameters refused (`400`) |
| Headers | `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'` on every response |
| Shutdown | Ctrl+C or `SIGTERM`: stops accepting, lets requests in flight finish, closes what is left after 3 seconds, exits with 0 |

What it does not have: TLS, user accounts, rate limiting of wrong tokens (the token is too long to guess), or an audit trail beyond the request log. Anyone who can read the terminal where the token was printed, or the memory of your processes, can use the API while it runs. Stop it when you are done.

### Remote access

`--host <address> --allow-remote` listens on an address other computers can reach, and prints a warning. The connection is plain HTTP, so the token and every answer can be read on the network in between. Use it only on a network you trust, or put your own TLS proxy in front and keep `serve` on `127.0.0.1` behind it. The token, the Host check (the address you gave, or this computer's addresses for `0.0.0.0`), the read-only rule and the secret filter still apply.

## Docker

The `Dockerfile` builds an image of the command line. It holds the program and the pinned diagram renderer, and nothing else: no inventory, no output, no configuration, no credential. Those reach a container through folders you mount.

```bash
docker build -t spartanatlas .
docker run --rm spartanatlas                       # prints the help

# Reports, exports and diagrams from an inventory, with no network at all
docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/inventories:/data:ro" \
  -v "$PWD/out:/out" \
  spartanatlas run /data --out /out
```

- `/data` is where you mount inventories, read-only. `/out` is where a run writes. `/work` is the working folder; mount a `spartanatlas.config.json` there (`-v "$PWD/spartanatlas.config.json:/work/spartanatlas.config.json:ro"`) to use one.
- The container runs as the unprivileged `node` user (UID 1000), and the program files are owned by root. `--user "$(id -u):$(id -g)"` makes the files in `out/` yours when your UID is not 1000.
- `--network none` is safe for `run`, `render`, `report`, `export`, `diff` and `snapshot`: they contact nothing.
- The build fetches the renderer (Archify) from GitHub at the pinned tag and stops if the commit is not the pinned one. Apart from pulling the base image, that is the only network use of the default image, and it happens at build time.
- The base image is pinned by digest, and the `discovery` target pins the PowerShell package and the two Az modules by version, so two builds of the same `Dockerfile` start from the same bytes. The Debian packages that `apt-get` installs during the build (git and certificates in the build stage; what PowerShell depends on in the `discovery` target) are whatever Debian serves that day. To move to a newer base image, read its digest with `docker buildx imagetools inspect node:22-bookworm-slim` and change it in the `Dockerfile`. What a built image contains, and under which licenses, is in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

The local API in a container needs the container's own address, because `127.0.0.1` inside a container is not reachable from outside it. Publish the port to this computer only, and use the same port number on both sides (the Host check compares it):

```bash
docker run --rm -p 127.0.0.1:8080:8080 -v "$PWD/inventories:/data:ro" \
  spartanatlas serve /data --host 0.0.0.0 --port 8080 --allow-remote
```

Inside a container the server has to listen on `0.0.0.0`, or the published port reaches nothing; that is why `--allow-remote` is needed here and why the warning it prints appears. What keeps the API on this computer is then the `127.0.0.1:` in `-p`, on the host side, so keep it. Without it, Docker publishes the port on every network interface of the computer, and Docker's own firewall rules usually bypass a host firewall. The address the banner prints (`http://0.0.0.0:8080`) is the container's; from this computer use `http://127.0.0.1:8080` or `http://localhost:8080`.

### What the default image leaves out, and why

| Left out | Effect | If you need it |
|---|---|---|
| PowerShell and the Az modules | A container cannot run discovery. Run discovery on a computer with PowerShell and mount the inventory | `docker build --target discovery -t spartanatlas:discovery .` adds PowerShell 7 and Az.Accounts and Az.ResourceGraph at the tested versions |
| A browser | Reports are HTML and there are no PNG pictures; `"pdf": true` gives exit code 4 with `SA_PDF_UNAVAILABLE` | Print the HTML reports to PDF outside the container |
| Microsoft's Azure icons | Diagrams show each resource's readable type instead of the icon | Mount your copy and pass `--azure-icons` to `render`; see [Icons](icons.md) for the terms |

The trade-off is size and exposure. The default image is the Node.js slim base plus 27 MB (360 MB as Docker reports it), needs no network and holds no cloud tooling. The `discovery` target adds PowerShell and the Az modules and is about twice that (729 MB), and a container made from it signs in to Azure: it needs the network and a sign-in you provide when it runs (never at build time, never baked into the image). Keeping the two apart means the image most people run cannot reach a tenant at all.

### What was checked

Built and run on 5 December 2026 on one computer: Linux, x86-64, Docker Desktop with Docker Engine 29.9.3. Nothing was pushed and no registry was signed in to.

| Checked | Result |
|---|---|
| `docker build --check .` | No warnings |
| `docker build .` (default image) | Built. Docker reports 360 MB, of which the program and the renderer are 27 MB and the rest is the Node.js 22 base image |
| Help, `report --type summary --html-only`, `export` with the default formats, `run --no-diagrams`, each with `--network none --read-only --tmpfs /tmp` | Exit code 0. The governance sample gave `summary.html`, the seven export formats, and a `run.json` with six reports and 27 export files. The only network interface in the container was loopback |
| `run` with diagrams on the small `azure-vm-subnet` sample, same switches | Exit code 0, 7 diagram files |
| User | UID 1000 (`node`), not root. Writing to `/data` (mounted read-only) and to the program folder was refused |
| Where a run writes | `docker diff` after a run without `--read-only` listed no change in the container: everything went to `/out`. The mounted inventory had the same SHA-256 before and after |
| `serve --host 0.0.0.0 --allow-remote` with `-p 127.0.0.1:PORT:PORT` | The host listened on `127.0.0.1` only. With the token: 200. Without it: 401. With another `Host` name: 421. `POST`: 405. `docker stop` ended it in under a second with exit code 0 |
| `docker build --target discovery .` | Built, 729 MB. Inside it, PowerShell 7.6.10 lists Az.Accounts 5.5.5 and Az.ResourceGraph 1.3.0, `Search-AzGraph` loads, and `spartanatlas doctor` reports all three as expected |

Not checked: discovery itself in a container (no sign-in was made and no tenant was contacted), ARM computers (the PowerShell package source in the `discovery` target is x86-64 only), Docker on Windows or macOS, Podman, and a rootless Docker Engine.

One thing to know with Docker Desktop: it mounts only folders it shares with its virtual machine, which by default means your home folder. A folder outside that list was either refused ("mounts denied") or arrived empty, and the run then ended with exit code 3 and `SA_INVENTORY_NOT_FOUND`. Keep the inventories and the output folder under your home folder, add the folder under Settings, Resources, File sharing, or use named volumes.

To repeat the check with the sample:

```bash
docker build -t spartanatlas . && docker run --rm --network none --read-only --tmpfs /tmp \
  -v "$PWD/examples/azure-governance:/data:ro" -v "$PWD/out/docker:/out" \
  --user "$(id -u):$(id -g)" spartanatlas run /data/inventory.json --out /out --no-diagrams
```
