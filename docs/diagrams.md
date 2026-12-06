# Atlas diagrams

`render` writes two kinds of diagram from one inventory:

- the **architecture diagrams**, one per resource group, drawn by the bundled Archify (unchanged);
- the **atlas diagrams**, described here: interactive pages drawn by SpartanAtlas itself, for the whole environment and for the questions a per-group picture cannot answer.

Every atlas diagram is one HTML file. It holds its data, script and styles inside itself, carries a Content-Security-Policy that allows nothing from the network, and works from a folder, a USB stick or an e-mail attachment. Nothing is fetched and nothing is sent.

The policy names the page's one script by its SHA-256 hash; no other script and no inline event handler can run. The explorer page does the same. The architecture diagrams, which the layout engine writes, get a policy when `render` finishes them: the engine's scripts by hash, fonts and images only from inside the page (`data:`, and `blob:` for the picture downloads the page makes in memory), nothing from anywhere else. The links to the engine's project and to licence texts on those pages are ordinary links: nothing follows them unless you select one.

```bash
node bin/spartanatlas.mjs render examples/azure-governance/inventory.json --out out/governance/index.html
```

The index page lists them under **Diagrams**. `--no-atlas` leaves them out.

## When an architecture diagram cannot be laid out

The layout engine behind the architecture diagrams refuses a diagram it cannot draw readably: a link that would run through an unrelated resource, two links that would share one path, text that would be too small. `render` first tries its more compact layouts. If the group is still refused, only that group's architecture page is left out:

- the command line prints one `warning:` line for the group, with the engine's reason codes, and a count at the end;
- the index page marks the group "architecture diagram not drawn", links its name to its Atlas view, and lists the reason codes;
- its resource details, its Atlas view and everything else are written as usual, and `render` ends with exit code 0.

An inventory with a single group follows the same rule. When its only architecture diagram is refused, the file named by `--out` becomes an index page that says so and links the Atlas view, the resource details and the other pages; the command line prints the warning and the paths of what was written.

`render` ends with exit code 1 only when nothing could be drawn at all: every group refused and `--no-atlas` given, or the engine itself missing.

## Without the architecture diagrams

`render --no-classic` leaves out the architecture diagrams, the one step that takes seconds per group. Everything else is written: the atlas diagrams with one view per group, the details pages, the explorer, the reports beside them and the index. On the index a group's name opens its atlas view, and nothing is reported as "could not be laid out", because nothing was attempted. A large estate renders in seconds this way ([Performance and scale](performance.md)): 50,000 fictional resources in about 20 seconds, where the architecture diagrams of 1,000 take five minutes.

`run` does the same with `"classic": false` in its configuration ([Automation](automation.md)). `--no-classic` together with `--no-atlas` would leave no diagram at all and is a usage error (exit code 1).

## Several groups at a time

The layout engine takes most of the time of `render`, and it works on one architecture diagram at a time. `render` therefore lays out several groups side by side: by default one fewer than the processor cores available, at most 8.

`--jobs <n>` sets the number (1 to 64). `--jobs 1` lays out one group after the other. `run` accepts `--jobs` too, or `"jobs"` in its configuration, and hands it to its diagrams step; a value outside 1 to 64 is a usage error before anything runs (exit code 1 for `render`, 2 for `run`).

The number changes only how long `render` takes. The files are byte for byte the same, and the warnings and the summary are printed in the same order of groups. Stopping `render` (Ctrl-C) stops the engines it started and removes the diagrams they were in the middle of writing. Each engine under way uses its own memory, so on a computer with little memory a lower number is the safer choice.

## Diagram types

| Diagram | File | What it shows |
|---|---|---|
| Environment overview | `atlas-overview.html` | Management groups, subscriptions and resource groups, with what each holds. Empty groups are shown. Opens with every group closed. |
| Management groups and access | `atlas-hierarchy.html` | The hierarchy only, with the role assignments made at each scope, how many are inherited from above, and how many are privileged. No resources are drawn. |
| Subscription | `atlas-account-<name>.html` | One per subscription: its groups and resources, and a "Linked outside" box for what they are linked to elsewhere. |
| Resource group | `groups/<group>.atlas.html` | The atlas alternative to that group's architecture diagram. Linked from the index as "Atlas view". |
| Resource | `atlas-resource.html` | With `--resource <name or ID>`: that resource and everything within `--depth` links of it (default 2, at most 6). |
| Network architecture | `atlas-network.html` | Virtual networks, their subnets with address ranges and security groups, and the resources placed in each subnet through their interfaces. Peerings link the network boxes. Public addresses and network resources outside a subnet have their own boxes. |
| Identity and permissions | `atlas-identity.html` | Principals on the left, the scopes they hold a role on to the right, one link per role assignment. Privileged roles are drawn heavier. |
| Security architecture | `atlas-security.html` | Resources with a finding, public addresses, security groups, firewalls, private endpoints and what they are attached to. Opens with the security overlay on. |
| Infrastructure dependencies | `atlas-dependency.html` | Every resource and link, arranged in columns: what depends on others to the left, what is depended on to the right. |
| Links across boundaries | `atlas-cross-boundary.html` | Only the links that cross a resource group or a subscription, and the resources at their ends. |
| By region, by category | `atlas-by-region.html`, `atlas-by-category.html` | The same resources grouped by region and category, or by category and type. |
| Applications | `atlas-applications.html`, `atlas-app-<name>.html` | With `--app-tag` or `--app-pattern`: one box per application, and one page per application (the first 100). |

A diagram that has nothing to show is not written: no network diagram without a virtual network, no identity diagram when no role assignments were read. When role assignments were not read, the hierarchy says "not read" on every scope; it never shows none.

A link on these diagrams is **configured connectivity, not verified reachability**. Solid lines are references read from a property; dashed lines are inferred, and say why.

## Using a diagram

- **Zoom and pan:** wheel, drag the background, the buttons, or the keyboard: arrow keys pan, `+` and `-` zoom, `0` fits, `f` is full screen, `/` goes to search, `Esc` clears the selection.
- **Detail:** *Overview* closes every box that holds resources and shows counts by category. *Standard* draws resources and folds network interfaces, disks and extensions into the resource that owns them, as a "+2" on its card. *Full* draws everything.
- **Open and close:** select a box header, or use Open all and Close all. Links to a closed box are drawn to the box, once, with the number they stand for.
- **Search and filter:** by text (name, type, ID, tag), category, type, subscription, resource group, region, tag, findings and severity; link kinds and reference or inferred links can be switched off. The diagram draws only what matches.
- **Select** a resource, a box or a link for its details: key facts, cost, tags, findings, every link with its evidence, and links to the details page and the architecture diagram.
- **Explore dependencies** from a selected resource: direct links, depends on, used by, and possible impact, to a number of hops. The rules are those of `trace`: each link kind has a direction, and kinds such as peering are followed one step and not beyond. Possible impact is read from configuration; it is not a prediction.
- **Keyboard:** every card, box and link can be reached with Tab and activated with Enter or Space. `Alt` with `I`, `J`, `K`, `L` moves the focused card or box.
- **Print:** the page prints the diagram as it is on screen, followed by the legend. Light and dark follow the system setting.

### Size guard

A diagram never draws more than 400 resources at once, and never more than 48 in one box. The rest stay behind a "N more" tile in their box; select it to show more of that box, or filter. The status line says when the guard is active. At most 1,500 link lines are drawn; further ones are counted. Both limits can be changed in a template.

## Overlays

| Overlay | What it adds |
|---|---|
| Security | A marker on each resource with a finding: a solid triangle for a finding **reported** by a provider service, a dashed outline triangle for a **potential exposure**, each with the highest severity as a letter. The two differ by shape, not by colour alone. Closed boxes count both. The legend states: "potential exposure: read from configuration, not a confirmed risk". |
| Changes | With `--compare <earlier.json>`: added (+), modified (~) and removed (−) resources. Removed resources are drawn in their own box, since they are no longer in the inventory. When part of the earlier inventory could not be compared, the command line says how many resources were left unmarked for that reason. |
| Cost | When the inventory holds cost: the amount on each resource and box, with a bar scaled within its own currency. Amounts in different currencies are never added together; a box that holds two currencies shows two totals. Cost that was not read is not shown as zero. |
| Cross-boundary links | Links that cross a resource group or subscription are drawn in their own colour with a diamond at the middle, so they stand out from the links inside a group. |

## Your own layout

Drag any card or box. A box grows to hold what you move in it, and what is placed automatically flows around what you placed.

- **In the browser:** your positions, open and closed boxes and view are kept in this browser's local storage, separately for each diagram and each scope. *Reset layout* discards them.
- **Save layout** downloads a `.layout.json` file (`spartanatlas.layout/v1`). **Load layout** applies one.
- **On the command line:** `--layout <file>` (repeatable) applies a saved layout when the page is generated, so the layout travels with the report. Each file names its diagram and is applied to that one.

```bash
node bin/spartanatlas.mjs render inventory.json --layout network.layout.json --layout overview.layout.json
```

A layout survives a new discovery. Positions apply to the resources and boxes that still exist. Resources that are new are placed automatically and marked "new" (a layout saved by the page records which resources it knew). Positions for resources that are gone are dropped, and both the command line and the page list them.

A layout file is checked strictly before anything is applied: it must be an object of the expected format and for this diagram; positions must be finite numbers within the canvas; unknown keys, other value types, more than 200,000 positions or more than 32 MB are refused with a message. IDs are only ever compared with the diagram's own IDs.

```json
{
  "format": "spartanatlas.layout/v1",
  "diagram": "network",
  "detail": "standard",
  "collapsed": { "<box id>": true },
  "positions": { "<resource or box id>": { "x": 320, "y": 96 } },
  "view": { "x": 0, "y": 0, "k": 1 },
  "known": ["<resource id>"]
}
```

Positions are relative to the box that holds the item.

## Applications

An application is a set of resources that belong together, across resource groups and subscriptions.

- `--app-tag <tagName>`: the value of that tag names the application. The tag name is compared without regard to case.
- `--app-pattern "<regex>"`: a regular expression matched against each resource name, ignoring case. The first capture group names the application; without one, the match does.

```bash
node bin/spartanatlas.mjs render inventory.json --app-tag application
node bin/spartanatlas.mjs render inventory.json --app-pattern "^[a-z]+-([a-z0-9]+)-(?:prod|dev)"
```

Resources that match nothing stay on the Applications diagram in a "not part of an application" box, so nothing disappears. Each application page also shows what the application is linked to outside itself.

The pattern is treated as untrusted input: at most 200 characters, no back-references, no repeated group that itself repeats or offers alternatives (the shapes that can take exponential time), names cut to 256 characters, and the whole match runs isolated with a time limit of 1.5 seconds. A pattern that is refused or stopped ends the run with a message.

## Templates

`--diagram-template <file.json>` chooses which diagrams are written and how they open. Every entry except `format` is optional. The default, written out, is [examples/diagram-template.json](../examples/diagram-template.json):

```json
{
  "format": "spartanatlas.diagram-template/v1",
  "diagrams": ["overview", "hierarchy", "accounts", "groups", "resource", "network", "identity", "security", "dependency", "cross-boundary", "applications", "by-region", "by-category"],
  "overlays": { "security": false, "change": true, "cost": false, "crossBoundary": false },
  "colours": {},
  "limits": { "maxNodes": 400, "perBox": 48 },
  "depth": 2
}
```

| Entry | Values |
|---|---|
| `title` | Text put before each diagram's title, 1 to 120 characters. |
| `diagrams` | Any of the types above. |
| `detail` | `overview`, `standard` or `full`. Without it each diagram chooses: overview when it is large, standard otherwise. `--detail` on the command line wins. |
| `overlays` | Which overlays are on when a page opens. An overlay with no data stays off. |
| `colours` | `accent` and one per category (`network`, `compute`, `data`, `storage`, `integration`, `security`, `identity`, `management`, `other`), each a six-digit hex value such as `#1d4ed8`. Nothing else is accepted. |
| `limits` | `maxNodes` 20 to 2000, `perBox` 4 to 500. |
| `depth` | 1 to 6, for the resource diagram. |
| `description` | Free text for your own notes. |

A template with an unknown entry or a value out of range is refused, and every problem is listed at once.

## Options

| Option | Meaning |
|---|---|
| `--detail overview\|standard\|full` | The detail level every atlas diagram opens with. |
| `--compare <earlier.json>` | Mark what changed since an earlier inventory. |
| `--layout <file>` | Apply a saved layout. Repeatable. |
| `--app-tag <name>`, `--app-pattern "<regex>"` | Application diagrams. One or the other. |
| `--diagram-template <file>` | Types, detail, overlays, colours, limits. |
| `--resource <name or ID>`, `--depth <n>` | The resource diagram. |
| `--no-atlas` | Do not write atlas diagrams. |
| `--no-classic` | Do not lay out the architecture diagrams; write the atlas diagrams, details, explorer and index. Not together with `--no-atlas`. |
| `--jobs <n>` | How many architecture diagrams to lay out at once (default: cores available minus one, at most 8). The output does not depend on it. |

The selection options of `render` (`--subscription`, `--resource-group`, `--tag`) narrow the atlas diagrams as they narrow everything else.

## Scale

Measured on a generated, fictional inventory of 10,200 resources, 10,000 links, 100 resource groups and 4 subscriptions (the test `test/visual-atlas.test.mjs` builds it and holds the limits):

| Step | Measured |
|---|---|
| All 51 atlas pages written (every type, 4 subscriptions, 40 applications) | about 0.4 s |
| Largest page | 4.6 MB (41 MB for all 51) |
| Page opens in headless Chrome, to the load event | about 0.1 s for the overview, 0.2 s for the network diagram |
| First layout; layout with everything open (capped at 400 resources) | 3 ms each |
| Open all, change detail level, filter, reveal a resource, possible impact | 3 to 32 ms each |

The numbers are from one Linux workstation and will differ on yours. What keeps the page usable is the size guard: the whole inventory is in the page and searchable, and at most 400 resources are drawn at a time.

## Limits

- The layout is deterministic packing, not a routed drawing: links are straight or gently curved lines and can cross cards. Use the architecture diagrams where clean routing matters, the atlas where navigation does.
- A resource appears once per diagram. On the network diagram a virtual machine is placed in the subnet of its first interface.
- The change overlay comes from `render --compare`. The `diff` command writes its change report as before and does not write atlas pages.
- Up to 200 subscription pages and 100 application pages are written per run; the command line says when more exist.
- Icons from an official icon set are embedded only when given with `--azure-icons`, up to 1.5 MB per page; otherwise each category has its own shape and colour.
- The pages were checked in headless Chrome 1500 by 900, at 700 pixels wide, in dark mode and in print. They have not been checked in Firefox or Safari.
