# Contributing to SpartanAtlas

Thanks for helping. Where to go:

| You want to | Use |
|---|---|
| Report something that does not work | [Issues](https://github.com/CloudSpartanLabs/SpartanAtlas/issues/new/choose) |
| Request a feature or a new platform | [Discussions, Ideas](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions/new?category=ideas) |
| Ask a question | [Discussions, Q&A](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions/new?category=q-a) |
| Report a security problem | [SECURITY.md](SECURITY.md), privately |

## Data

Use only fictional or sanitized data in issues, discussions, fixtures, screenshots and logs. Never post real inventories, resource names, IP addresses, subscription or tenant IDs, or account names.

## Set up

You need Git and Node.js 20 or later. PowerShell 7.6 with Pester is needed only for the discovery tests, and Chrome, Edge, Chromium or Brave only for PDF and PNG output ([Installation](docs/installation.md)).

```bash
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git && cd SpartanAtlas
npm run setup        # once: fetches the pinned diagram renderer (Archify) into vendor/archify
npm run doctor       # what is installed and what is missing
```

There is no `npm install`: SpartanAtlas has no npm dependencies, at run time or for development.

## Test

| Command | What it runs | Roughly how long |
|---|---|---|
| `npm test` | The Node.js tests (`test/*.test.mjs`, Node's own test runner): graph, adapter, analysis, reports, exports, command line, local API, snapshots | About a minute |
| `npm run test:slow` | The tests that render whole samples with the real layout engine (`SPARTANATLAS_SLOW_TESTS=1`) | Several minutes |
| `npm run test:pwsh` | The discovery tests with Pester. Azure is mocked; nothing is contacted and no sign-in is used | One to two minutes |
| `npm run check` | All three, then `npm run demo:full` (the demo samples with PDF reports) | The longest; run it before a pull request |

A test is never weakened, deleted or skipped to make a run pass. If a test is wrong, fix it and say why in the commit.

[Develop and test](docs/development.md) describes CI, the wiki, the live samples and the provider contract in detail. This page is the short version of the rules.

## Rules for every change

- **Read-only.** Nothing may write to a cloud provider, enable a service or remediate anything. A new discovery read must work with a read role, and a `POST` that only reads must be listed in [SECURITY.md](SECURITY.md#discovery-is-read-only) and in [docs/azure-discovery.md](docs/azure-discovery.md#endpoints-contacted).
- **Local.** No telemetry, no uploads, no network reference in a generated file.
- **No new dependencies.** No npm package at run time or in development. PowerShell discovery uses Az.Accounts and Az.ResourceGraph only. Open a discussion first if you believe one is needed.
- **Fixtures are fictional.** Invented names (Atlas Outfitters, Contoso-style), subscription IDs such as `00000000-0000-0000-0000-000000000000` and `11111111-1111-1111-1111-111111111111`, documentation address ranges. The demo script and a test refuse anything else.
- **Evidence and wording.** A link exists only when a field states it, and carries that field as evidence. Output separates what a provider service reported from what is potential, inferred or unresolved. Configured is not reachable; assigned is not effective. Data that was not read is never shown as zero, absent or resolved. No output claims compliance with or certification against any standard.
- **Secrets and escaping.** Every value copied from an inventory into output goes through `redact()` or `redactText()` (`src/report/facts.mjs`) and is escaped for the format it is written into. Generated pages keep their Content-Security-Policy.
- **Shared code is provider-neutral.** See the next section.
- **Docs in the same change.** Update the README and the page under `docs/` when behaviour, commands or prerequisites change. `docs/azure-coverage.md` is generated: run `node scripts/build-coverage-doc.mjs`, never edit it by hand.

## Provider-neutral shared code

Everything outside `src/providers/<name>/` and `discovery/<name>/` is shared: `src/graph`, `src/analysis`, `src/export`, `src/report`, `src/render`, `src/cli`, `src/snapshot`, `src/automation`, `src/server`. Shared code never spells a provider's word ("subscription", "resource group", "Azure Advisor") and never imports from a provider's folder. It asks the provider profile:

```js
import { profileOf } from '../providers/registry.mjs';
const t = profileOf(graph).terms;   // t.account is "subscription" for Azure
```

`test/provider-neutral.test.mjs` is the guard. It fails when a provider's word appears in shared code outside its short allow-list, checks that every profile has the generic profile's shape, and runs an invented provider through the reports and exports. The contract is in [Develop and test](docs/development.md#adding-a-provider).

## Where things go

| To add | Edit | And |
|---|---|---|
| An Azure resource type (label, category, icon) | `AZURE_TYPES` in `src/providers/azure/types.mjs` | Key facts in `src/providers/azure/facts-coverage.mjs`. A record of the type in a sample or in `test/fixtures/azure-coverage-fixture.mjs`, and the type in `TESTED_TYPES` in `src/providers/azure/coverage.mjs`: a type counts as specialised only when a test exercises it. Then `node scripts/build-coverage-doc.mjs` |
| A relationship rule | `RELATION_RULES` (a field holds a resource ID) or `CONFIG_RELATIONS` (a setting names a resource another way) in `src/providers/azure/relations.mjs` | The Microsoft Learn page that documents the property, in the rule. Wording for the link kind in the profile. A fixture record and a test in `test/relations.test.mjs`. A configuration-derived link is made only when exactly one resource matches, and is marked inferred |
| A configuration check | `src/providers/azure/checks.mjs` | Certainty `potential`, the lowest severity that can be defended, evidence pointing at the exact field, wording such as "may be" or "looks". A test in `test/checks.test.mjs` for the finding and for a record that must not produce it |
| A document section | `SECTIONS` in `src/report/sections.mjs` | Return blocks, not markup: the HTML, Word and Markdown renderers do the rest. Add it to the profiles it belongs in, say so when its data was not read, and cover it in `test/document.test.mjs`. `document --list` then shows it; update [docs/documentation.md](docs/documentation.md) |
| A report type or export format | `src/report/` or `src/export/`, registered in `src/cli/` | Our own writer on `src/util/zip-write.mjs` for a zipped format. Say in [docs/reports-and-exports.md](docs/reports-and-exports.md) how it was checked and with which program |
| A command | Its own file under `src/cli/`, registered with one line in `bin/spartanatlas.mjs` | The usage line and help text, a test in `test/cli-*.test.mjs`, and an example in [docs/user-guide.md](docs/user-guide.md) that runs on a sample |
| A discovery option | `discovery/azure/SpartanAtlas.AzureDiscovery.psm1` and the two scripts | Off by default if it needs more than Reader or reads personal data. Its own entry in `sections` with a status, so a refusal is recorded and the rest is still written. Pester tests with Azure mocked. The role it needs in [docs/authentication.md](docs/authentication.md), the shape in [docs/inventory-format.md](docs/inventory-format.md) |
| A provider | `discovery/<name>/`, `src/providers/<name>/` with an adapter and `profile.mjs`, one line in `src/providers/registry.mjs` | Start from `src/providers/generic-profile.mjs`. See [Adding a provider](docs/development.md#adding-a-provider). Azure is the only provider today; the [roadmap](docs/roadmap.md) lists the others as proposals |

## Commits and pull requests

Commit subjects in this repository are one plain sentence in sentence case that says what changed, without a type prefix and without a full stop: "Discover every resource group by default and render one diagram per group", "Give CI jobs 45 minutes: rendering three samples with PDF reports takes up to 20". Explain the why in the body when the subject cannot. A commit made with an AI assistant says so in a `Co-Authored-By` trailer.

Pull requests are reviewed by the maintainer. Open an issue or discussion first for anything larger than a small fix. Before opening one:

```bash
npm run check       # Node tests, slow tests, discovery tests and the samples with PDF reports
```

Open it as a draft while you work. CI runs on Linux, macOS and Windows when you mark it ready for review.

## License

SpartanAtlas is licensed under PolyForm Shield 1.0.0 (see [LICENSE](LICENSE)). By contributing, you agree that your contribution is licensed under the same terms, and that CloudSpartan Technology Services, LLC may also offer it under other licenses, such as a commercial license.
