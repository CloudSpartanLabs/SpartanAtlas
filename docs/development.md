# Develop and test

```bash
npm test              # graph, normalizer, renderer and end-to-end render tests (Node)
npm run test:pwsh     # discovery tests with Pester; no Azure access, uses fixtures
npm run doctor        # checks Node, Archify, the icon package and discovery readiness
npm run test:slow     # the tests that render whole samples with the real layout engine (minutes; SPARTANATLAS_SLOW_TESTS=1)
npm run check         # npm test, the slow tests, the Pester tests and the samples with PDF reports, in one go
npm run sample:governance   # the governance sample end to end: render, every report and export, the change report
```

Set-up is in [Installation](installation.md); the rules for a change and where each kind of change goes are in [CONTRIBUTING.md](../CONTRIBUTING.md); the module map and data formats are in [How it works](how-it-works.md#module-map); the owner's end-to-end check is the [acceptance checklist](acceptance-checklist.md).

GitHub Actions runs `npm test`, `npm run demo` and `npm run demo -- -Full` on Ubuntu, macOS and Windows (Node 24, plus Node 20 and 26 on Ubuntu), and the Pester tests on all three, when a pull request is ready for review and on each push to it. On a draft pull request the jobs are skipped, so work in a draft and test locally with `npm run check`; click **Ready for review** when you want CI. It also runs on each published release; the README's CI badge shows that run, so it reflects the latest release. You can also start it from Actions → CI → **Run workflow**. A pull request needs CI to pass before it is merged. Each run uploads its demo output as an artifact ([.github/workflows/ci.yml](../.github/workflows/ci.yml)). CI uses no cloud credentials.

The [wiki](https://github.com/CloudSpartanLabs/SpartanAtlas/wiki) is generated from `docs/` on every push to `main` ([.github/workflows/wiki.yml](../.github/workflows/wiki.yml)). Edit the files in `docs/`, not the wiki.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, published on every push to `main` that changes it ([.github/workflows/pages.yml](../.github/workflows/pages.yml)). After changing the renderer or the samples, run `npm run demo:publish` with the icon package installed and commit `demo/`.

`redact()` (src/report/facts.mjs) replaces the value under any key whose name looks secret, so an object you pass through it must not use such a name for ordinary data: a key containing "token", "secret" or "password" has its value replaced (the local API's OpenAPI security scheme is called `bearerAuth` for that reason).

## Adding a provider

SpartanAtlas has one provider today, Azure. Nothing below adds another; it describes the contract that keeps the shared code free of Azure's words, so that another one can be added without touching it.

A provider is three things under its own names:

1. **Discovery** (`discovery/<name>/`): reads the provider, read-only, and writes an inventory whose `format` is `spartanatlas.<name>-inventory/v1`.
2. **An adapter** (`src/providers/<name>/`): turns that inventory into the graph ([Graph format](graph-format.md)), with `provider: "<name>"` on every source and node and IDs that start with `<name>:`.
3. **A profile** (`src/providers/<name>/profile.mjs`), registered in `src/providers/registry.mjs`: every word and key of the provider that shared code shows or reads.

Shared code never imports from `src/providers/<name>/`. It imports `src/providers/registry.mjs` and asks:

| Function | Answers |
|---|---|
| `profileOf(graph)` | The profile for a graph, an inventory, a comparison result or a node. An unknown provider gets the generic profile; nothing that names a provider gets the default provider's |
| `providerProfile(name)` | The profile by name |
| `normalizeInventory(text, options)` | The graph, by the adapter of the provider the inventory names |
| `sectionKeys(profile, role)`, `sectionKey`, `sectionOf` | The parts of discovery that play a role (`resources`, `containers`, `reported`, `permissions`, `cost`, `cost-history`, `principals`), under the provider's own key names |
| `sourceLabel(profile, source)` | Who reported a finding. A source the profile does not know is shown as the graph names it |
| `kindLabel(profile, kind)` | What a container or scope kind is called |
| `discoveryHint(profile, key)` | The sentence that says how to get a part of discovery that was not requested |
| `hasRole(profile, node, ...roles)` | Whether a node is a network, a subnet, a public address, a gateway and so on: from `node.role`, else from the profile's type table |
| `optionValue(values, 'account' \| 'group')` | The value of a neutral command-line option, whichever name it was typed under |

### The profile contract

Every profile has the same keys as `src/providers/generic-profile.mjs`; start from a copy of it. A test compares the shapes.

| Key | Holds |
|---|---|
| `name`, `displayName` | The provider's name as the graph writes it, and as people read it |
| `terms` | Words in sentences and headings: `account`, `accounts`, `Account`, `anAccount`, the same for `group` and `container`, `root`, `hierarchy`, `providerServices`, `reportedBy`, `method`, `nativeType`, `titlePrefix` and the rest |
| `keys` | Names of table columns and JSON fields that carry a provider word: `account` (`subscription`), `group` (`resourceGroup`), `containerPath`, `crossesAccount` and so on. They keep exports stable for the provider's users |
| `containerKinds` | Label of each container and scope kind of the graph (`management-group`, `account`, `group`, `resource`, `root`, `other`) |
| `findingSources` | Per finding source: `label`, `short` and the discovery `section` it is read in |
| `sections` | The parts of discovery in display order: `key` (the name in `inventory.sections`), `role`, `label`, `missing` (what a reader loses without it) and `option` (the discovery switch that requests it, or `null`) |
| `summaries` | Panels for the totals a provider reports beside its findings (for Azure: policy compliance, security assessments) |
| `permissions` | Which roles count as privileged, which scope kinds are broad, the order of scopes, the cost reader role |
| `text` | Whole sentences that name the provider or its services |
| `relationshipText` | Wording per link kind |
| `inventory` | Readers for the provider's inventory: `scopeText`, `scopeKey`, `scopeParts`, `scopeAccounts`, `unreadAccounts`, `recordsByNode`, `parseNativeId`, `parentNetworkName`, `topLevelFields`, and `normalize` (the adapter) |
| `facts` | Key facts per resource type, and the fact shown under a name on a diagram |
| `network` | `roles` (resource type to network role), the heading for what sits beside the networks, the subnets the provider reserves |
| `icons`, `drawio` | Where the provider's icon package is and which file belongs to a type; the draw.io stencil per type |
| `governance`, `cost`, `coverage` | Wording and readers of the governance detail, the cost report and the `coverage` command |
| `cli` | `aliases` (the provider's own option names for `--account` and `--group`), the discovery options, the discovery script for schedules, and the provider's lines of `--help` |

Rules:

- A profile is data and small pure functions. It reads no file and contacts nothing.
- A word shown to a reader comes from `terms` or `text`; a key written to a file comes from `keys`. Shared code spells neither.
- Pass the profile down (`{ profile }`), or resolve it once at the entry point with `profileOf(graph)`. Do not import a provider's profile in shared code.
- An adapter that cannot tell a network role from the type alone may write `role` on the node ([Graph format](graph-format.md#nodes)).
- `--subscription` and `--resource-group` are Azure's names for `--account` and `--group`. A new provider adds its own names to `cli.aliases`; the neutral options always work.

`test/provider-neutral.test.mjs` enforces this. It scans the shared folders for provider words outside comments and fails on any that is not on its short allow-list (each entry says why it is there), checks that every profile has the generic profile's shape, and runs a hand-written graph of an invented provider, "examplecloud", through the reports, exports, explorer and analysis: no Azure word may come out, and the neutral ones must.

How to contribute is in [CONTRIBUTING.md](../CONTRIBUTING.md).
