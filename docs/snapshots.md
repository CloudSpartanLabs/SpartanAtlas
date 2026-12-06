# Snapshot history

A snapshot is one inventory, kept. `spartanatlas snapshot` copies inventories into a folder you choose, lists them, compares any two, shows how the counts move over time, and packs them into a `.zip` to move to another computer.

Everything stays in that folder on your machine. Nothing is uploaded, nothing runs in the background, and nothing is deleted unless you run `snapshot prune` with a rule you chose.

```bash
node bin/spartanatlas.mjs snapshot save inventories/<name>.json --label "before the firewall change"
node bin/spartanatlas.mjs snapshot list
node bin/spartanatlas.mjs snapshot compare                 # the two most recent
node bin/spartanatlas.mjs snapshot compare --since 2026-11-01
node bin/spartanatlas.mjs snapshot timeline
node bin/spartanatlas.mjs snapshot report                  # out/reports/snapshot-history.html
```

To build a history without thinking about it, add `snapshot save` after discovery in the scheduled command described in [Azure discovery](azure-discovery.md#scheduled-discovery).

## Where snapshots are kept

| Order | Source |
|---|---|
| 1 | `--store <folder>` on the command |
| 2 | the `SPARTANATLAS_SNAPSHOTS` environment variable |
| 3 | `./snapshots` in the current folder |

`snapshots/` is ignored by Git in this repository. A store holds full inventories, including any secret values Azure returned inside resource properties, so protect the folder the way you protect `inventories/`. Files are created readable by your account only where the operating system supports it.

```
<store>/index.json                      the manifest
<store>/inventories/<id>.json           the inventory, byte for byte as it was saved
<store>/inventories/<id>.meta.json      label, time added and sha256
```

A snapshot ID looks like `20261205T000000Z-76c576eb`: the time the inventory was retrieved (UTC, from `retrievedAt`) and the first eight digits of the file's SHA-256. IDs sort by time and contain nothing you typed. An inventory with no `retrievedAt` is filed under the time it was saved, and `show` says so.

## Commands

| Command | What it does |
|---|---|
| `snapshot save <inventory.json> [--label <text>]` | Checks that the file is a SpartanAtlas inventory, then copies it into the store. Saving the same file again copies nothing; a new `--label` replaces the old one |
| `snapshot list [--json]` | Every snapshot, oldest first |
| `snapshot show <id> [--json]` | One snapshot: scope, counts, cost, what was not read, formats, SHA-256. The file is checked against its SHA-256 first |
| `snapshot compare [<earlier> <later>]` | The same comparison, report and options as [`diff`](intelligence.md#compare-two-inventories): `--out`, `--html-only`, `--json`, `--title`. With no arguments it compares the two most recent |
| `snapshot compare --since <id\|date> [<later>]` | From that snapshot, or from the last one taken on or before that date, to the latest (or to `<later>`) |
| `snapshot timeline [--json]` | Resources, links, findings by severity and cost per currency for every snapshot |
| `snapshot report [--out <file.html>]` | The same numbers as one offline "History" page |
| `snapshot prune --keep <n>` \| `--older-than <days>` `[--yes] [--dry-run]` | See [Retention](#retention) |
| `snapshot export <id...> --out <file.zip>` or `--all --out <file.zip>` | Packs snapshots into one archive |
| `snapshot import <file.zip>` | Takes snapshots from an archive written by `export`. See [Importing](#importing) |
| `snapshot verify [--repair]` | Checks the store. See [Integrity and repair](#integrity-and-repair) |

Wherever a snapshot is expected you can give its ID, the start of its ID if that is unambiguous (four characters or more), `latest` or `previous`. `compare` also accepts an inventory file on either side, so a stored snapshot can be compared with a file that was never saved.

Exit codes: `0` success; `1` a mistake in the command, or input that was refused; `2` `verify` found a problem it did not repair; `3` nothing matched; `4` a PDF could not be printed (the HTML was still written); `5` another command is writing to the store.

## What the manifest records

`index.json` has the format `spartanatlas.snapshots/v1`:

```jsonc
{
  "format": "spartanatlas.snapshots/v1",
  "updated": "2026-12-05T18:00:00Z",
  "snapshots": [
    {
      "id": "20261205T000000Z-76c576eb",
      "taken": "2026-12-05T00:00:00Z",        // from the inventory's retrievedAt
      "takenFrom": "retrievedAt",
      "added": "2026-12-05T18:00:00Z",        // when it was saved here
      "label": "after the firewall change",
      "scope": { "text": "management group mg-atlas, 2 subscriptions", "subscriptions": 2, "managementGroup": true, "resourceGroup": false, "tagFilter": false },
      "counts": { "resources": 46, "links": 49, "containers": 12, "roleAssignments": 7, "findings": { "total": 23, "high": 4, "medium": 11, "low": 4, "info": 4 } },
      "cost": { "kind": "actual", "period": { "from": "2026-11-01", "to": "2026-11-30" }, "partial": false, "totals": [{ "currency": "USD", "amount": 2235.02 }] },
      "sha256": "76c576eb…",
      "bytes": 72197,
      "schemas": { "inventory": "spartanatlas.azure-inventory/v1", "graph": "spartanatlas.graph/v1" },
      "complete": true,                        // true, false, or null when the inventory does not say
      "resourcesPartial": false,               // true when the resource list itself is partial
      "notRead": [],                           // [{ "section": "policy", "status": "denied" }, ...]
      "file": "inventories/20261205T000000Z-76c576eb.json"
    }
  ]
}
```

- `cost` is `null` when the inventory has no cost. It is never written as zero. There is one total per currency; amounts in different currencies are never added.
- `notRead` lists every part of discovery that was not read, with its status from the inventory's [`sections`](inventory-format.md#sections), including parts that were simply not asked for.
- `complete` follows the inventory's own [`complete`](inventory-format.md#complete-and-incomplete): `false` when a part that was asked for was refused or failed (`denied` or `error`), `true` when the inventory says so, and `null` for an inventory written by an earlier version that does not say. A part that was not requested, or that does not exist for the scope, is listed in `notRead` and does not make the snapshot incomplete.
- `resourcesPartial` is `true` when the read of resources itself stopped part way (`sections.resources` is `denied` or `error`): the snapshot holds what was read until then. `list`, `show`, `timeline` and the History page flag such a snapshot, because a resource missing from it was not read and is not shown to be absent.
- `counts.resources` counts resources only. When the inventory has child records (read with `-ResourceDetail`), `counts.childRecords` holds their number and `list`, `show` and `timeline` print "118 resources and 13 child records"; the key is absent when there are none. `diff --json` and `snapshot compare --json` carry the same two numbers under `before` and `after`.
- `file` is written for people. SpartanAtlas never opens the path in `file`: it builds the path from the ID.

A manifest written by a later format (`spartanatlas.snapshots/v2`, …) is not read, rebuilt or overwritten by this version. The command stops and says so.

## Comparing

`snapshot compare` reads both inventories from the store (each checked against its SHA-256) and hands them to the same code as `diff`. The change report, the summary lines and `--json` are identical. See [Compare two inventories](intelligence.md#compare-two-inventories) for what is compared.

### Fields that change by themselves

Some fields change although nobody changed the resource. They are ignored, so a comparison shows changes that someone made. The list lives in one place, `VOLATILE_FIELDS` in [src/analysis/diff.mjs](../src/analysis/diff.mjs), and names are matched whole, ignoring case:

| Kind | Fields |
|---|---|
| Bookkeeping the platform rewrites | `etag`, `resourceGuid`, `systemData`, `changedTime`, `timestamp` |
| Provisioning | `provisioningState`, `provisioningTime`, `lastStatusChange` |
| Last modified or updated | every name that starts with `lastModified`, `modifiedDate`, `modifiedTime`, `modifiedOn`, `lastUpdatedTime`, `lastUpdated`, `updatedAt`, `updatedOn` |
| Moving windows and usage counters | `earliestRestoreDate`, `lastBackupTime`, `lastOwnershipUpdateTime`, `currentUsage`, `usedBytes`, `usedCapacity`, `usageState` |
| Status times | `time` inside an instance view or a list of statuses |

Three things are compared on purpose:

- **Creation times** (`timeCreated`, `creationTime`, `createdDate`). They do not move by themselves. One that changed under the same resource ID means the resource was deleted and created again, which is worth knowing.
- **Longer names that contain a volatile one**, such as `keyCreationTime` (a storage key was rotated) or `expirationDate`.
- **Tags.** A tag named `timestamp` or `etag` is your data and is compared like any other tag, also when a whole tag block appears or goes. Tag names match without regard to letter case (`Env` and `env` are one tag); tag values are compared as written.
- **Letter case.** A resource's own `id`, `type`, `location`, `resourceGroup` and `subscriptionId` match without regard to letter case, and a region also without its spaces. Everything else, including an ID that refers to another resource, is compared as written.

### Categories

Every property change belongs to one area (`network`, `security`, `identity`, `size`, `tags`, `other`), as before. The summary also gives five headings, each with the number of changes and of resources: `summary.byCategory.network`, `.security`, `.identity`, `.tags` and `.other` (size changes count under `other`). Tag changes are also listed on their own in `tags`, one row per tag name with `added`, `removed` or `changed`, even when a resource's whole tag block appeared or went away.

Links that were added or removed carry their `kind`, how they were derived, and the `evidence` they were read from (the field and line of the inventory).

### A partial resource list is not a list of deletions

If the read of resources stopped part way, a resource that is missing from the later inventory may simply not have been read. SpartanAtlas does not call it removed. What decides this is the resources section, not the inventory's overall `complete` flag:

| The later inventory says | Resources found only in the earlier one |
|---|---|
| `sections.resources` is `ok` or `empty`, whatever `complete` says (for example Advisor or cost was refused) | **removed**: the resource list was read in full |
| nothing about completeness (inventories from earlier versions, hand-made files) | **removed**, as before |
| `sections.resources` is `denied` or `error` (a partial resource list) | all listed as **not compared** |
| it was narrowed with a resource type or region filter that leaves the resource out | **not compared** when the resource is outside the filter; **removed** otherwise |

The same holds in the other direction: when the *earlier* inventory was partial or filtered, resources it could not have read are not reported as added. Links and findings of a resource that was not compared are left out too, so a finding is never reported as resolved because its resource was not read. The existing rule for governance is unchanged: Advisor, Policy, Defender for Cloud and role assignments are compared only when both inventories read them. Containers (management groups, subscriptions, resource groups) are compared only when neither side failed to read them.

Two inventories with different type or region filters also get the scope note at the top of the change report, like any other difference in scope. Regions are compared in Azure's short form, so `West US 3` and `westus3` are the same filter.

Resources that were left out are in `resources.notCompared` (`node`, `missingFrom`, `reason`: `resources-partly-read`, `subscription-not-read`, `outside-filter` or `outside-scope`), counted in `summary.notCompared`, and listed with the reason in the "Not compared" section of the change report.

Discovery does not say which subscriptions a partial read missed, so the whole resource list is treated as partial. If an inventory does name them (written by another tool), only resources of those subscriptions are left out:

```jsonc
"sections": { "resources": { "status": "error", "failedSubscriptions": ["<id>", { "subscriptionId": "<id>", "status": "error" }] } }
"sections": { "resources": { "status": "ok", "subscriptions": { "<id>": { "status": "denied" } } } }
"scope":    { "subscriptions": [{ "id": "<id>", "name": "…", "status": "error" }] }
```

Every report made from an inventory with a partial resource list says so: the scope line on the cover ends with "(partial: not every resource was read)", the coverage table shows resources as "Partly read", and the executive summary and the index page carry the sentence that a missing resource was not read and is not shown to be absent. The scope line also names resource type and region filters.

### For diagrams

`changeOverlay(diff)` in [src/analysis/diff.mjs](../src/analysis/diff.mjs) turns a comparison into the node IDs a diagram should mark:

```js
{ added: [nodeId], removed: [nodeId], modified: [nodeId], notCompared: [nodeId], links: { added: [edgeId], removed: [edgeId] } }
```

`added` and `modified` exist in the later snapshot's graph; `removed` exists only in the earlier one. `notCompared` must not be drawn as removed.

## Timeline and the History page

`snapshot timeline` prints one row per snapshot; `--json` gives the same as data; `snapshot report` writes it as one offline HTML page with the report cover, a table with the difference from the snapshot before, and two bar charts.

The numbers are what each snapshot recorded. Three rules keep them honest:

- A snapshot without cost shows "not read", never 0.
- When Advisor, Policy or Defender for Cloud was not read for a snapshot, its finding counts are marked: fewer findings there does not mean any were resolved.
- A snapshot with a partial resource list is marked "PARTIAL RESOURCE LIST": fewer resources or links in that row does not mean any were removed. A snapshot that is incomplete for another reason (for example Advisor was refused) is marked "INCOMPLETE"; its resource and link counts are whole.

A timeline does not check that two snapshots cover the same scope. `snapshot compare` does, and says so first when they differ.

## Retention

Retention is yours to decide. SpartanAtlas never removes a snapshot on its own, and `save` never replaces one.

```bash
node bin/spartanatlas.mjs snapshot prune --keep 12            # shows what would go
node bin/spartanatlas.mjs snapshot prune --keep 12 --yes      # deletes
node bin/spartanatlas.mjs snapshot prune --older-than 365 --yes
```

- `--keep <n>` keeps the newest `n` snapshots, by the time they were taken.
- `--older-than <days>` removes snapshots taken more than that many days ago.
- With both, a snapshot is removed only when both rules say so.
- Without `--yes` the command lists what would be deleted and deletes nothing. `--dry-run` does the same even when `--yes` is given.
- Without `--keep` or `--older-than` the command refuses to run.

Deleted snapshots are not moved to a recycle bin. To keep a copy first: `snapshot export --all --out <file.zip>`.

## Integrity and repair

- **Atomic writes.** Every file is written to a temporary file in the same folder and renamed into place. A crash or a full disk leaves the old file or the new one, not half of one.
- **Checked on read.** `show`, `compare` and `export` compare the inventory with its recorded SHA-256 and refuse a file that was changed after it was saved.
- **The inventories are the truth.** The manifest is an index of them. When `index.json` is missing or unreadable, `list`, `compare` and the other commands still work from the files and tell you to repair.

`snapshot verify` reports: a missing or corrupt manifest, an inventory that is missing or no longer matches its SHA-256, an inventory the manifest does not list (each such file is checked too, so a changed file is reported even when the manifest is gone), a meta file without its inventory, files that do not belong, and temporary files left by an interrupted write. It exits with 2 when it finds a problem. It suggests `--repair` only when a repair would change something; for a changed inventory or a file that does not belong it says to restore or remove the file yourself.

`snapshot verify --repair` writes the manifest again from the inventory files, writes missing meta files and removes leftover temporary files. It never changes or deletes an inventory: a file that fails its check stays where it is, is left out of the manifest, and is reported. Labels survive a repair because each is also kept in the small meta file beside the inventory; a snapshot whose meta file is gone keeps everything except its label.

## Importing

An archive from somewhere else is treated as untrusted. `snapshot import` reads it in memory with a reader written for that purpose ([src/util/zip-read.mjs](../src/util/zip-read.mjs)) and refuses the whole archive when any entry:

- has a name that is absolute, starts with a drive letter, or contains `..`, `.`, a backslash, an empty segment or a control character;
- is a symbolic link or another special file, is encrypted, or uses a compression method other than stored or deflate;
- appears twice (also when the names differ only by case), or is named differently in its own header;
- is anything other than `index.json` or `inventories/<id>.json`;
- would unpack to more than 256 MiB, or the archive to more than 1 GiB in total or more than 10,000 entries. Unpacking stops at the size the archive declares, so an archive that lies about its size is refused, not expanded;
- overlaps another entry, lies outside the file, or fails its CRC-32. ZIP64 and multi-disk archives are not read.

Then, before anything is written: each inventory must match the SHA-256 in the archive's `index.json` and the checksum in its own ID, must pass the same inventory check as every other command, and must be the inventory its name says it is. One failure rejects the archive and nothing is imported. Counts and completeness are worked out again from each inventory; only the label and the time added are taken from the archive, and the label is cleaned like any other.

A snapshot that is already in the store is skipped. Importing never overwrites.

## Labels

A label is free text for people: one line, at most 120 characters, with control characters removed. It is stored as text in the manifest and the meta file and is never part of a file name or path, so a label such as `../../x` is just a label. It is escaped wherever it is shown in HTML.

## Limits

- One writer at a time. `save`, `import`, `prune --yes` and `verify --repair` take a lock file (`<store>/.lock`, holding the process ID and the time). A second writer stops with exit code 5 and says who holds the lock; it does not wait. Reading (`list`, `show`, `compare`, `timeline`, `report`, `export`, a prune preview) is never blocked. A lock left behind by a process that was killed is taken over after 10 minutes, or delete the file yourself. A lock whose recorded time lies in the future is judged by the time of the file instead, so it is taken over like any other. The lock relies on exclusive file creation, which some network file systems do not guarantee: keep the store on a local disk.
- Archives are built and read in memory, and one archive is limited to 4 GiB (no ZIP64). Export a large history in parts.
- Each inventory is stored whole. There is no compression or de-duplication between snapshots inside the store.
- Export archives are not encrypted. They hold the same data as the inventories.
- A partial resource list is all-or-nothing for comparison: discovery does not record which subscriptions were missed, so no resource is reported as removed against such a snapshot.
- Scope is honoured when deciding "removed" and "added". A resource found in one inventory only is listed as not compared (`outside-scope`) when the other inventory was narrowed to subscriptions or a resource group that leave it out. Under a tag filter no missing resource is called removed, because a deleted resource and one that only lost the tag look the same in the file. When both inventories carry the same tag filter (same names and values; letter case is ignored), such resources get a category of their own: `resources.leftFilter` ("no longer matches the tag filter: deleted, or the tag was removed or changed") and `resources.joinedFilter` ("now matches the tag filter: new, or newly tagged"), counted in `summary.leftFilter` and `summary.joinedFilter`, printed by `diff` and `snapshot compare`, and listed in the "Tag filter" section of the change report. These keys exist only when the two filters are the same; `removed` and `added` are then empty, and links and findings of those resources are left out. When the tag filters differ, or only one side has one, the resources are listed as not compared (`outside-scope`). The same holds for subscriptions and resource groups: one that the other inventory's scope leaves out, or that is known only from resources the other inventory did not read, is in `containers.notCompared`, not in `containers.removed`. A management group scope is judged by the subscriptions the inventory lists for it.
- A finding is compared only when what it rests on was read on both sides: its resource, the records its evidence names and, for a finding about a subscription or resource group, the resources in it. Otherwise it is counted in `summary.notCompared.findings`, neither new nor resolved.
- `timeline` shows counts, not causes. Use `compare` for what changed.
