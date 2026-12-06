# Acceptance checklist

The owner's own check of SpartanAtlas before anything is published. Work through it in order and tick each box only when you saw the expected result yourself.

- **Part 1** needs no Azure account. Every command in it was run as written, on Linux, against the bundled fictional samples while this page was written, and gave the result stated. Exceptions are marked "not run during development".
- **Part 2** requires your own Azure sign-in; nothing in it was run during development.
- **Part 3** is how to look at what changed, go back, and publish.

Run every command from the repository root. Part 1 writes only under `out/acceptance/`, which Git ignores; delete that folder when you are done. On Windows PowerShell type `npm.cmd` for `npm`; the commands starting with `node` are the same, and the `for` loops and `curl` lines are written for bash (Git Bash works).

A step fails when the command ends with another exit code than stated, prints an error, or the result differs. Note the step number and the exact output.

## Part 1: Local checks, no Azure

### 1. Install and readiness

- [ ] **1.1** Fetch the renderer (once; needs Git and the network).

  ```bash
  npm run setup
  ```

  Expected: ends with `Archify 3.3.4 ready at vendor/archify (commit 0bca221f87be)`.

- [ ] **1.2** Optional: Microsoft's Azure icons. Not run during development on this checkout (the icons were already installed).

  ```bash
  npm run icons:azure -- --accept-microsoft-icon-terms
  ```

  Expected: the package is downloaded into `vendor/icons/`. Without it every later step still passes; diagrams show type labels.

- [ ] **1.3** Readiness.

  ```bash
  npm run doctor
  ```

  Expected: exit code 0. `ok` lines for Node.js (20 or later), Archify (pinned v3.3.4) and, when installed, the icons. The PowerShell, Az module and sign-in lines are `ok`, `info` or `warn`: they matter only for Part 2. No account, tenant or subscription is printed.

### 2. Test suites

- [ ] **2.1** Node tests.

  ```bash
  npm test
  ```

  Expected: `fail 0`. At the time of writing: 615 tests, 611 passed, 4 skipped (the slow ones), under a minute.

- [ ] **2.2** Discovery tests with Azure mocked (needs PowerShell 7 and Pester 5.5 or later; contacts nothing).

  ```bash
  npm run test:pwsh
  ```

  Expected: `Tests Passed: 450, Failed: 0`, in about a minute and a half.

- [ ] **2.3** Slow tests: whole samples through the real layout engine (several minutes).

  ```bash
  npm run test:slow
  ```

  Expected: `fail 0`. At the time of writing: 15 tests, 15 passed.

### 3. Every sample through the analysis commands

- [ ] **3.1** Graph, validation, summary, findings, search, access and coverage for the five samples.

  ```bash
  for s in azure-vm-subnet azure-subscription azure-enterprise azure-governance azure-landing-zone; do
    node bin/spartanatlas.mjs graph examples/$s/inventory.json --out out/acceptance/$s/graph.json &&
    node bin/spartanatlas.mjs validate out/acceptance/$s/graph.json &&
    node bin/spartanatlas.mjs report examples/$s/inventory.json --type summary --html-only --out out/acceptance/$s/summary.pdf &&
    node bin/spartanatlas.mjs findings examples/$s/inventory.json | tail -n 1 &&
    node bin/spartanatlas.mjs search examples/$s/inventory.json vm | tail -n 1 &&
    node bin/spartanatlas.mjs access examples/$s/inventory.json | tail -n 1 &&
    node bin/spartanatlas.mjs coverage examples/$s/inventory.json | head -n 3 || echo "FAILED: $s"
  done
  ```

  Expected: no `FAILED` line. For each sample: `valid spartanatlas.graph/v1`, a summary written as HTML, and a findings count of 0, 3, 2, 23 and 9 in that order. `access` lists role assignments for azure-governance (7) and azure-landing-zone (4); for the other three it says role assignments were not read, which is correct: those inventories have none.

- [ ] **3.2** Trace dependencies and possible impact.

  ```bash
  node bin/spartanatlas.mjs trace examples/azure-vm-subnet/inventory.json vm-web-01
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json snet-web
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json vm-web-01 --to kv-prod-atlas
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json snet-web --depth 2 --json
  ```

  Expected: "depends on" and "could be affected" lists, ending with the sentence that this is potential impact read from configuration. The third command prints a two-step chain: `vm-web-01 —runs as managed identity→ id-web`, `id-web —holds a role on→ kv-prod-atlas`. The fourth prints JSON.

- [ ] **3.3** Search and findings filters, and your own rules.

  ```bash
  node bin/spartanatlas.mjs search examples/azure-governance/inventory.json web
  node bin/spartanatlas.mjs search examples/azure-governance/inventory.json --kind virtualmachines --region westus3
  node bin/spartanatlas.mjs search examples/azure-governance/inventory.json --tag owner=web-team --with-findings
  node bin/spartanatlas.mjs search examples/azure-governance/inventory.json --min-cost 200
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --kind unused
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --kind exposure --severity high,medium
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --rules examples/rules/example-rules.json
  ```

  Expected counts, in order: 14, 3, 4 and 3 resources; 5, 5 and 73 findings. The rule results are labelled as your own rules.

- [ ] **3.4** Access for a resource, a resource group and a subscription.

  ```bash
  node bin/spartanatlas.mjs access examples/azure-governance/inventory.json kv-prod-atlas
  node bin/spartanatlas.mjs access examples/azure-governance/inventory.json rg-prod-data
  node bin/spartanatlas.mjs access examples/azure-governance/inventory.json "Atlas Outfitters Production"
  ```

  Expected: assignments on the scope and "inherited from" the scopes above, each ending with "Assigned, not effective".

- [ ] **3.5** Coverage matrix.

  ```bash
  node bin/spartanatlas.mjs coverage
  ```

  Expected: 151 types recognised, 133 with key facts, 93 with relationship mappings.

- [ ] **3.6** An inventory without resources: one rule.

  ```bash
  node bin/spartanatlas.mjs report test/fixtures/empty-inventory.json --html-only --out out/acceptance/empty/report.pdf
  node bin/spartanatlas.mjs export test/fixtures/empty-inventory.json --out out/acceptance/empty/export
  node bin/spartanatlas.mjs findings test/fixtures/empty-inventory.json
  node bin/spartanatlas.mjs search test/fixtures/empty-inventory.json vm
  ```

  Expected: the first two end with exit code 3 and `... lists no resources, so there is nothing to report.` (`to export.`), and `out/acceptance/empty/` is not created. The last two end with exit code 0, print `This inventory lists no resources.` and then `0 finding(s)` and `0 resource(s) match.`

- [ ] **3.7** A name or selection that is not there.

  ```bash
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json no-such-resource
  node bin/spartanatlas.mjs export examples/azure-governance/inventory.json --resource-group no-such-group --out out/acceptance/empty/export
  node bin/spartanatlas.mjs export examples/azure-governance/inventory.json --tag env=no-such-value --out out/acceptance/empty/export
  node bin/spartanatlas.mjs search examples/azure-vm-subnet/inventory.json --min-cost 1
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --tag env=no-such-value
  ```

  Expected: the first four end with exit code 3 and one line each: no resource matches that name; `Resource group "no-such-group" is not in this inventory. Groups: ...`; `No resource matches that selection.`; `--min-cost needs cost data.` The last ends with exit code 0, `No resource matches that selection.` and `0 finding(s)`; `search` with the same `--tag` does the same and ends with `0 resource(s) match.`

- [ ] **3.8** An option or value a command does not know is refused with one line.

  ```bash
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --no-such-option
  node bin/spartanatlas.mjs findings examples/azure-governance/inventory.json --kind no-such-kind
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json vm-web-01 --resource-group rg-prod-web
  node bin/spartanatlas.mjs trace examples/azure-governance/inventory.json vm-web-01 --format xlsx
  node bin/spartanatlas.mjs no-such-command
  node bin/spartanatlas.mjs run examples/azure-governance/inventory.json --no-such-option
  node bin/spartanatlas.mjs help trace
  ```

  Expected: exit code 1 for the first five: `Unknown option '--no-such-option'. Run "spartanatlas --help" for the options.`; `--kind "no-such-kind" is not known. Use: ...`; `trace does not narrow an inventory, so --group does not apply ...`; `--format does not apply to trace. Run "spartanatlas help trace" for its options.`; `unknown command "no-such-command". Commands: ...`. Exit code 2 for `run`, with the `Unknown option` line and `[SA_USAGE]`. The last prints the purpose of `trace`, its options and one example, exit code 0. No stack trace anywhere.

### 4. Reports

- [ ] **4.1** Each report type as HTML.

  ```bash
  for t in details summary governance audit network cost; do
    node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type $t --html-only --out out/acceptance/reports/$t.pdf || echo "FAILED: $t"
  done
  ```

  Expected: six `.html` files in `out/acceptance/reports/`, each command ending with `46 resources in 7 resource group(s), 1 without resources`. Open each: a cover, the scope, a "What was read" table. No real names: the sample is Atlas Outfitters.

- [ ] **4.2** PDF, and cost by a tag (needs Chrome, Edge, Chromium or Brave).

  ```bash
  node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type summary --out out/acceptance/reports/summary.pdf
  node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type cost --cost-tag owner --out out/acceptance/reports/cost-by-owner.pdf
  ```

  Expected: exit code 0 and two PDFs with "Page N of M" footers. Without a browser: `PDF not written: ...`, exit code 4, and the HTML is there.

- [ ] **4.3** A cost report on an inventory without cost says so.

  ```bash
  node bin/spartanatlas.mjs report examples/azure-vm-subnet/inventory.json --type cost --html-only --out out/acceptance/reports/no-cost.pdf
  ```

  Expected: exit code 0; the page says cost was not read and shows no amounts, never zero.

- [ ] **4.4** The details report, split into one page per resource group. Above 2,000 resources this happens by itself; `--split always` shows it on a sample.

  ```bash
  node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type details --html-only --split always --out out/acceptance/reports/split/details.pdf
  node bin/spartanatlas.mjs report examples/azure-governance/inventory.json --type details --html-only --split never --out out/acceptance/reports/unsplit/details.pdf
  ```

  Expected: the first prints `Wrote out/acceptance/reports/split/details.html and 6 pages in out/acceptance/reports/split/details-groups/`; the index links each resource group's page and the pages link back. The second writes one `details.html` and no folder.

### 5. Documents

- [ ] **5.1** Every profile, in HTML, Word and Markdown.

  ```bash
  for p in it-admin it-management cloud-architect security auditor executive msp consultant full; do
    node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --profile $p --out out/acceptance/documents/$p | head -n 1 || echo "FAILED: $p"
  done
  ```

  Expected: nine folders, each with `inventory-<profile>-document.html`, `.docx` and `.md`. Open one `.docx` in Word: headings, tables, a table of contents (right-click, Update Field for page numbers). Opening in Microsoft Word was not done during development; LibreOffice Writer was used.

- [ ] **5.2** PDF, chosen sections, a comparison, a template, branding.

  ```bash
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --profile executive --format all --out out/acceptance/documents/executive-all
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --sections overview,network,findings --format md --out out/acceptance/documents/sections
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --profile auditor --compare examples/azure-governance/baseline.json --format html --out out/acceptance/documents/compare
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --template examples/templates/security-review.json --format html --out out/acceptance/documents/template
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --profile msp --format html --organization "Contoso Managed Services" --logo assets/brand/spartanatlas-helm.png --accent "#0b5cab" --classification "Internal" --out out/acceptance/documents/branded
  ```

  Expected: the first adds a `.pdf`; the second has three sections; the third has a "changes" section; the last shows "Contoso Managed Services", the logo and "Internal" on the cover, beside "Generated with SpartanAtlas". It prints no warning about the accent colour: the labels on the dark cover are a lighter blue of `#0b5cab` and Word headings use `#0b5cab` itself ([Branding](documentation.md#branding)).

- [ ] **5.3** A light accent colour.

  ```bash
  node bin/spartanatlas.mjs document examples/azure-governance/inventory.json --profile executive --format html,docx --accent "#5ed6b4" --out out/acceptance/documents/accent-light
  ```

  Expected: exit code 0 and no warning. The light green is used as it is on the dark cover of the HTML page and as a darker green for the Word headings. All text can be read. The Word file was not opened in Microsoft Word during development.

### 6. Exports

- [ ] **6.1** Every format.

  ```bash
  node bin/spartanatlas.mjs export examples/azure-governance/inventory.json --format all --out out/acceptance/export
  ```

  Expected: exit code 0 and, in `out/acceptance/export/`:

  | File | Open with | Look at |
  |---|---|---|
  | `inventory.xlsx` | Excel (or LibreOffice Calc) | 19 sheets, a Summary sheet first; no repair prompt |
  | `csv/` (21 files) | Any spreadsheet | The same tables |
  | `inventory.drawio` | draw.io / diagrams.net | An overview page and one page per resource group, editable |
  | `inventory.vsdx` | Visio (or LibreOffice Draw) | The same pages; plain boxes and connectors |
  | `inventory.docx` | Word (or LibreOffice Writer) | Headings, tables, table of contents |
  | `svg/` and `png/` (9 each) | A browser | One picture per diagram page. No `png/` without a browser, with a note |
  | `inventory.json` | A text editor | `"schema": "spartanatlas.export/v1"` |

  Opening the files in Excel, Visio, Word and draw.io was not done during development (tests check the packages; LibreOffice opened the Visio and Word files). Importing into Lucidchart was not tried.

- [ ] **6.2** Part of an inventory, and plain shapes.

  ```bash
  node bin/spartanatlas.mjs export examples/azure-governance/inventory.json --resource-group rg-prod-web --format xlsx --out out/acceptance/export-rg
  node bin/spartanatlas.mjs export examples/azure-governance/inventory.json --resource vm-web-01 --format drawio --plain-shapes --out out/acceptance/export-vm
  ```

  Expected: exit code 0; the workbook holds only `rg-prod-web` and the resources linked to it, marked as context.

### 7. Diagrams

- [ ] **7.1** The smallest sample (seconds).

  ```bash
  node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/acceptance/render/vm-subnet/index.html
  ```

  Expected: exit code 0. Open `index.html`: the architecture diagram, with every arrow labelled by its field; `index.atlas-overview.html` and the other atlas pages; `index.details.html`. Follow [the walk-through](samples.md#walk-through-the-smallest-sample).

- [ ] **7.2** A multi-group sample, one diagram at a time and several at a time.

  ```bash
  node bin/spartanatlas.mjs render examples/azure-subscription/inventory.json --out out/acceptance/render/subscription-j1/index.html --jobs 1
  node bin/spartanatlas.mjs render examples/azure-subscription/inventory.json --out out/acceptance/render/subscription-j4/index.html --jobs 4
  ```

  Expected: both exit 0 and write the same pages: `index.html`, `groups/` with one diagram per resource group, `atlas-*.html`, `details.html`, `explore.html`, `summary.html`, `network.html`. The second is faster (measured here: 19 s and 13 s).

- [ ] **7.3** Change markers and application diagrams (about two minutes).

  ```bash
  node bin/spartanatlas.mjs render examples/azure-governance/inventory.json --out out/acceptance/render/governance/index.html --compare examples/azure-governance/baseline.json --app-tag owner --jobs 4
  ```

  Expected: the output includes `change overlay: 3 added, 4 modified, 3 removed since baseline.json` and `applications: 5 by tag "owner"`. `atlas-overview.html` marks the changed resources; `atlas-applications.html` lists five applications; `governance.html` and `cost.html` exist.

- [ ] **7.4** Classic diagrams only, and without security markers.

  ```bash
  node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/acceptance/render/classic/index.html --no-atlas --no-findings-on-diagram
  ```

  Expected: exit code 0 and no `index.atlas-*.html` files.

- [ ] **7.4a** Atlas diagrams only: everything except the architecture diagrams, in about a second.

  ```bash
  node bin/spartanatlas.mjs render examples/azure-governance/inventory.json --no-classic --out out/acceptance/render/no-classic/index.html
  node bin/spartanatlas.mjs render examples/azure-governance/inventory.json --no-classic --no-atlas --out out/acceptance/render/none/index.html
  ```

  Expected: the first says `architecture diagrams left out: --no-classic` and writes `index.html`, `atlas-*.html`, `details.html`, `explore.html`, `summary.html`, `network.html`, `governance.html`, `cost.html` and the pages of each resource group in `groups/`; the index links each group's atlas view. The second is refused with exit code 1: `--no-classic and --no-atlas together leave no diagram to write.`

- [ ] **7.5** Detail level and a diagram template.

  ```bash
  node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/acceptance/render/detail/index.html --detail full --diagram-template examples/diagram-template.json
  ```

  Expected: exit code 0; the atlas pages open at the full detail level.

- [ ] **7.6** The explorer on its own.

  ```bash
  node bin/spartanatlas.mjs explore examples/azure-governance/inventory.json --out out/acceptance/explore.html
  ```

  Expected: `46 resources, 49 links`. Open it: search, filter, select a resource and trace it. It works with the network disconnected.

- [ ] **7.7** The two larger samples (a few minutes each; optional if 2.3 passed).

  ```bash
  node bin/spartanatlas.mjs render examples/azure-enterprise/inventory.json --out out/acceptance/render/enterprise/index.html
  node bin/spartanatlas.mjs render examples/azure-landing-zone/inventory.json --out out/acceptance/render/landing-zone/index.html
  ```

  Expected: exit code 0; 16 and 19 resource group diagrams. If a line says some architecture diagrams "could not be laid out and were skipped", the index marks them "architecture diagram not drawn" and links their atlas view; that is a notice, not a failure, but note which groups.

### 8. Save a layout and load it again

- [ ] **8.1** In a browser (not run during development: the button was not clicked by hand; the file format and `--layout` were tested with a file written by hand). Open `out/acceptance/render/vm-subnet/index.atlas-overview.html`, drag `vm-web-01` somewhere else, choose **Save layout**, and move the downloaded `overview.layout.json` to `out/acceptance/`.

  Expected: reloading the page keeps the position (it is stored in the browser for that file), and the downloaded file starts with `"format": "spartanatlas.layout/v1"`.

- [ ] **8.2** Apply the saved layout to a new render.

  ```bash
  node bin/spartanatlas.mjs render examples/azure-vm-subnet/inventory.json --out out/acceptance/render/layout/index.html --layout out/acceptance/overview.layout.json
  ```

  Expected: a line `layout overview.layout.json applied to index.atlas-overview.html: N position(s) kept, 0 dropped ...`, and the page opens with `vm-web-01` where you left it.

### 9. Snapshots

- [ ] **9.1** Save, list, show.

  ```bash
  node bin/spartanatlas.mjs snapshot save examples/azure-governance/baseline.json --label "baseline" --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot save examples/azure-governance/inventory.json --label "current" --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot list --store out/acceptance/store
  ```

  Expected: IDs `20261114T000000Z-b89ad2d4` and `20261205T000000Z-9b5e7c1b`; `2 snapshot(s) in out/acceptance/store, oldest first.` On Linux and macOS, `ls -ld out/acceptance/store` shows `drwx------`.

- [ ] **9.2** Compare, timeline, history page.

  ```bash
  node bin/spartanatlas.mjs snapshot compare --store out/acceptance/store --html-only --out out/acceptance/snapshot-change.pdf
  node bin/spartanatlas.mjs snapshot timeline --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot report --store out/acceptance/store --out out/acceptance/history.html
  ```

  Expected: `resources: 3 added, 3 removed, 4 modified` and `total USD 2121.26 -> 2235.02`; a two-row timeline; a history page with two bar charts.

- [ ] **9.3** Prune shows what would go and deletes nothing.

  ```bash
  node bin/spartanatlas.mjs snapshot prune --keep 1 --dry-run --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot prune --keep 1 --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot list --store out/acceptance/store
  ```

  Expected: both prune commands name the older snapshot and say nothing was deleted; the list still has two.

- [ ] **9.4** Export, import into a second store, verify.

  ```bash
  node bin/spartanatlas.mjs snapshot export --all --out out/acceptance/store.zip --store out/acceptance/store
  node bin/spartanatlas.mjs snapshot import out/acceptance/store.zip --store out/acceptance/store2
  node bin/spartanatlas.mjs snapshot verify --store out/acceptance/store2
  ```

  Expected: two snapshots exported and imported; `No problems found.`

### 10. Comparison

- [ ] **10.1** Two inventories.

  ```bash
  node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json examples/azure-governance/inventory.json --html-only --out out/acceptance/change.pdf
  ```

  Expected: `resources: 3 added, 3 removed, 4 modified`, findings and cost lines, and `out/acceptance/change.html`.

- [ ] **10.2** A later inventory that was narrowed to one resource type. The first line writes the test file from the sample.

  ```bash
  node -e "const fs=require('fs');const i=JSON.parse(fs.readFileSync('examples/azure-governance/inventory.json','utf8'));i.scope.resourceTypes=['Microsoft.Compute/virtualMachines'];i.resources=i.resources.filter(r=>r.type.toLowerCase()==='microsoft.compute/virtualmachines');fs.writeFileSync('out/acceptance/narrowed.json',JSON.stringify(i,null,1))"
  node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json out/acceptance/narrowed.json --html-only --out out/acceptance/change-narrowed.pdf
  ```

  Expected: a note that the later inventory was narrowed and that the resources outside that filter "are listed as not compared, not as removed".

- [ ] **10.3** A later inventory whose resource list is partial.

  ```bash
  node -e "const fs=require('fs');const i=JSON.parse(fs.readFileSync('examples/azure-governance/inventory.json','utf8'));i.resources=i.resources.slice(0,20);i.complete=false;i.sections=i.sections||{};i.sections.resources={status:'error',count:20,message:'Only part of the resources was read'};fs.writeFileSync('out/acceptance/partial.json',JSON.stringify(i,null,1))"
  node bin/spartanatlas.mjs diff examples/azure-governance/baseline.json out/acceptance/partial.json --html-only --out out/acceptance/change-partial.pdf
  ```

  Expected: the resources that were not read are "listed as not compared, not as removed", and the report says the list is partial.

### 11. Automation

- [ ] **11.1** Configuration.

  ```bash
  node bin/spartanatlas.mjs config init --config out/acceptance/spartanatlas.config.json
  node bin/spartanatlas.mjs config validate --config out/acceptance/spartanatlas.config.json
  node bin/spartanatlas.mjs config init --config out/acceptance/spartanatlas.config.json
  ```

  Expected: written; valid, with profiles `weekly` and `prod-web`; the third command refuses with exit code 2 and `[SA_CONFIG_EXISTS]`.

- [ ] **11.2** An unattended run.

  ```bash
  node bin/spartanatlas.mjs run examples/azure-governance/inventory.json --no-config --no-diagrams --html-only --out out/acceptance/run
  ```

  Expected: exit code 0, a final log line `Run finished status=ok exitCode=0`, and `out/acceptance/run/run.json` with `"format": "spartanatlas.run/v1"`: diagrams skipped, six reports, the export, snapshot skipped.

- [ ] **11.3** Schedule entries are printed, never installed.

  ```bash
  node bin/spartanatlas.mjs schedule print --every week --at 06:15 --weekday mon --no-discover
  ```

  Expected: a cron line, a systemd timer and a `schtasks` command as text. `crontab -l` is unchanged.

- [ ] **11.4** The local API. In one terminal:

  ```bash
  node bin/spartanatlas.mjs serve examples/azure-governance/inventory.json --port 48931 --no-config
  ```

  Expected: it prints `http://127.0.0.1:48931` and a `token:` line. In a second terminal, with that token:

  ```bash
  curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:48931/v1/summary
  curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer <token>" http://127.0.0.1:48931/v1/summary
  curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer <token>" http://127.0.0.1:48931/v1/summary
  ```

  Expected: `401`, `200`, `405`. Press Ctrl+C in the first terminal: it stops with exit code 0.

- [ ] **11.5** The API refuses another address unless told.

  ```bash
  node bin/spartanatlas.mjs serve examples/azure-governance/inventory.json --host 0.0.0.0 --no-config
  ```

  Expected: exit code 2 and `[SA_API_HOST_REFUSED]`; nothing listens.

- [ ] **11.6** An implicit configuration file is announced.

  ```bash
  cp out/acceptance/spartanatlas.config.json out/acceptance/run/spartanatlas.config.json
  (cd out/acceptance/run && node ../../../bin/spartanatlas.mjs report ../../../examples/azure-vm-subnet/inventory.json --type summary --html-only --out implicit.pdf)
  (cd out/acceptance/run && node ../../../bin/spartanatlas.mjs report ../../../examples/azure-vm-subnet/inventory.json --type summary --html-only --out implicit.pdf --no-config)
  ```

  Expected: the first report command prints `spartanatlas: using ./spartanatlas.config.json from the current folder (branding). --no-config ignores it.`, and the report carries the organisation name from that file; the second prints no notice and carries none.

- [ ] **11.7** A logo that cannot be used is a warning, not a silent gap. The first line writes a configuration that names a logo file that does not exist.

  ```bash
  node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync('out/acceptance/spartanatlas.config.json','utf8'));c.branding={...c.branding,logo:'no-such-logo.png'};fs.writeFileSync('out/acceptance/logo.config.json',JSON.stringify(c,null,2))"
  node bin/spartanatlas.mjs config validate --config out/acceptance/logo.config.json
  node bin/spartanatlas.mjs run examples/azure-vm-subnet/inventory.json --config out/acceptance/logo.config.json --no-diagrams --html-only --out out/acceptance/run-logo
  ```

  Expected: `config validate` says the file is valid and adds `warning: branding.logo: The logo "no-such-logo.png" cannot be used ... [SA_BRANDING_UNUSABLE]`, exit code 0. `run` logs a `WARN` line with `code=SA_BRANDING_UNUSABLE`, prints the same sentence, writes the reports without a logo and ends with `Run finished status=ok exitCode=0`.

### 12. Docker (optional)

- [ ] **12.1** Build and run with no network. Docker Desktop shares only your home folder by default, so the test data goes there.

  ```bash
  docker build -t spartanatlas .
  docker run --rm spartanatlas
  mkdir -p "$HOME/spartanatlas-acceptance/in" "$HOME/spartanatlas-acceptance/out"
  cp examples/azure-governance/inventory.json "$HOME/spartanatlas-acceptance/in/"
  docker run --rm --network none --user "$(id -u):$(id -g)" -v "$HOME/spartanatlas-acceptance/in:/data:ro" -v "$HOME/spartanatlas-acceptance/out:/out" spartanatlas run /data --no-diagrams --out /out
  ```

  Expected: the build ends without error; the second command prints the help; the last ends with `Run finished status=ok exitCode=0` and `$HOME/spartanatlas-acceptance/out/run.json` exists. Delete `$HOME/spartanatlas-acceptance` afterwards. Checked on Linux x86-64 only.

### 13. Clean up

- [ ] **13.1**

  ```bash
  rm -rf out/acceptance
  git status --short
  ```

  Expected: `git status` lists nothing under `out/`, `inventories/` or `snapshots/`.

## Part 2: Live checks with your own Azure sign-in

**Requires your own Azure sign-in; nothing here was run during development.** Every discovery option added since 1.0 was built from Microsoft's documentation and tested with Azure mocked. These checks are how that becomes verified. They only read. Use a subscription you are allowed to read, and do not paste real names, IDs or output into an issue.

How to read a run:

- **Console.** After `Wrote N resources to <file>` discovery prints one line per part: `<Part>: <count>` when it was read, or `<Part>: <status>. <message>` when not. The warning `this inventory is incomplete` means a part was refused or failed.
- **Inventory.** `sections.<name>.status` is `ok`, `empty`, `denied`, `unavailable`, `error` or `not-requested`. A failure status with a `count` means the part was read partly. `complete` is `false` when any part is `denied` or `error`.
- **One section:** `pwsh -c "(Get-Content -Raw <file> | ConvertFrom-Json).sections.cost"`
- **After each check:** `node bin/spartanatlas.mjs render <file>` must finish without error.
- A check passes only when the values agree with the Azure portal where the step says so. A plausible number is not a pass.
- `<sub>` is a subscription ID; `<rg-id>` is `/subscriptions/<sub>/resourceGroups/<name>`. Roles are assigned on the scope that is read. Add `-Verbose` to see pages and retries.

### L1. Sign-in and a plain run

| | Check | Command | Minimum role | Look at | A failure looks like |
|---|---|---|---|---|---|
| [ ] | L1.1 Browser sign-in and one subscription | `npm run signin`, then `npm run discover` | Reader on the subscription | `Signed in as <name>. Discovery will read subscription: ...`; `Wrote N resources to inventories/...json`; `complete` is `true`; N agrees with "All resources" in the portal (hidden types can make a small difference) | `Azure denied read access ... Ask for the Reader role` and no file; a warning that Az data collection could not be turned off |
| [ ] | L1.2 Nothing is written to Azure | After L9.1, open the subscription's Activity log, filtered to the identity and the time of the run | Reader | No write, delete or action operation by that identity | Any operation other than a read. Stop and report it |
| [ ] | L1.3 No account detail in the file | Search the inventory of L9.1 for the tenant ID, the account name and, with a service principal, its application ID | | None found outside a resource's own `properties` | The account or application ID in `scope`, a `sections` message or `collectedWith` |
| [ ] | L1.4 One resource group | `npm run discover -- -ResourceGroupId <rg-id>` | Reader on that resource group | Only that group's resources | `is not a valid ...` when a bare name was given |
| [ ] | L1.5 Several subscriptions, all, a management group | `npm run discover -- -SubscriptionId <sub>,<sub>`; `npm run discover -- -AllSubscriptions`; `npm run discover -- -ManagementGroupId <name>` | Reader on each; Reader on the management group | `scope.subscriptions` lists each; the hierarchy appears in the executive summary | Fewer subscriptions than expected (only enabled ones in the signed-in tenant are read) |

### L2. Governance

| | Check | Command | Minimum role | Look at | A failure looks like |
|---|---|---|---|---|---|
| [ ] | L2.1 Findings and role assignments | `npm run discover -- -Governance` | Reader (Security Reader also works for Defender for Cloud) | `Advisor recommendations: n`, `Policy (non-compliant): n`, `Defender for Cloud (unhealthy): n`, `Role assignments: n`; compare three of each with the portal | `Defender for Cloud (unhealthy): unavailable` when no plan evaluates the subscription; `denied` naming Reader |
| [ ] | L2.2 Policy assignments | `npm run discover -- -GovernanceDetail` (also for L2.3 to L2.8) | Reader | Three `governance.policyAssignments[]` against Policy, Assignments in the portal: name, scope, enforcement mode, excluded scopes | Those fields empty on every record |
| [ ] | L2.3 Policy definitions and initiatives | | Reader | Records with `policyType: "BuiltIn"`; an initiative's `policyCount` equals the portal's | `N of M definitions that assignments refer to were not returned`; `error` with a query-size message |
| [ ] | L2.4 Policy exemptions | | Reader | `exemptionCategory` is `Waiver` or `Mitigated`; `expiresOn` matches | `null` everywhere. `empty` is right when there are none |
| [ ] | L2.5 Secure score | | Reader or Security Reader | `current` and `max` match Defender for Cloud, Secure score. Note whether `percentage` is a fraction or a percentage | `unavailable` although the portal shows a score |
| [ ] | L2.6 Defender for Cloud plans | | Reader or Security Reader | `pricingTier` is `Standard` where the portal shows On | `unavailable` with plans visible in the portal |
| [ ] | L2.7 Role definitions | | Reader | Reader role: `actions: ["*/read"]`; Owner: `allowsEveryAction: true`; a custom role: `custom: true` | Every count 0; `custom` is `null` |
| [ ] | L2.8 Locks | Use locks that already exist at subscription, resource group and resource level | Reader | Each lock with the right `scope` and `level`; no lock notes anywhere in the file | Only subscription-level locks; `Locks: denied`; `Locks were read for N of M subscriptions` |

### L3. Cost

Minimum role for the section: **Cost Management Reader** on each subscription (on the resource group for L3.6). With an Enterprise Agreement the enrollment must have "AO view charges" on.

| | Check | Command | Look at | A failure looks like |
|---|---|---|---|---|
| [ ] | L3.1 Last month | `npm run discover -- -Cost` | `Cost period: ..., actual cost.`; each `cost.subscriptions[].total` equals Cost analysis in the portal (Actual cost, last month, same currency). Repeat on each agreement type you have (EA, MCA, pay-as-you-go, CSP) | `error` with `columns SpartanAtlas does not recognize`, or naming the api-version; a total that does not match |
| [ ] | L3.2 Reader alone | The same, with an identity that has only Reader | Whether `sections.cost.status` is `ok` or `denied`. Microsoft's pages disagree; either result is information, and it settles one sentence in [Authentication and permissions](authentication.md#the-smallest-role-for-each-option) | |
| [ ] | L3.3 Other periods | `npm run discover -- -Cost -CostPeriod MonthToDate`; then `-CostPeriod Last30Days` | `cost.period` is the first of this month to today, then the 30 days ending yesterday (UTC); totals match the portal | `error` only for `Last30Days` |
| [ ] | L3.4 Paging | `npm run discover -- -Cost -Verbose` on the subscription with the most resources | More than one request; the total still matches | `error` with `link to the next page that is not ...`; a total lower than the portal |
| [ ] | L3.5 Amortized cost and history | `npm run discover -- -Cost -CostType Amortized -CostHistoryMonths 3` | `cost.kind` is `amortized`; one `cost.history[]` record per month, subscription and currency, matching the portal | `costHistory` `error` with `read for N of M subscription months`; totals that do not match |
| [ ] | L3.6 Resource-group scope | `npm run discover -- -ResourceGroupId <rg-id> -Cost -CostHistoryMonths 1`, with Reader and Cost Management Reader on that group only | The message says cost was read at the scope of the resource group; the total equals Cost analysis for that group | `denied`; `error` with the next-page message |
| [ ] | L3.7 Throttling and unsupported offers | `npm run discover -- -AllSubscriptions -Cost -CostHistoryMonths 12 -Verbose`; and `-Cost` on a sponsorship or student subscription if you have one | When throttled: `waiting N seconds before retry`, at most three per request, and the run always ends. Unsupported offer: `unavailable` | The run hangs; an unsupported offer shown as `error` or `denied` |
| [ ] | L3.8 The cost report | `node bin/spartanatlas.mjs report <file> --type cost` on the inventory of L3.5 | Totals per currency equal the portal; nothing is converted or summed across currencies | Amounts that differ from `cost.subscriptions[].total` |

### L4. Principal names

| | Check | Command | Minimum role | Look at | A failure looks like |
|---|---|---|---|---|---|
| [ ] | L4.1 A member user | `npm run discover -- -Governance -PrincipalNames` | Reader, and directory read access (otherwise the Directory Readers role) | `Principal names: n`; records have only `id`, `displayName`, `type`; a managed identity is `ManagedIdentity`, a group `Group`, a person `User` | `Principal names: denied`; `unavailable. Microsoft Graph could not be reached`; a managed identity shown as `ServicePrincipal` |
| [ ] | L4.2 Only the name is kept | Search that inventory for the sign-in name and e-mail address of a user who has a role assignment | | Neither is found | Any `@` address coming from `governance.principals` |
| [ ] | L4.3 Guest, and service principal without a directory role | The same, signed in as each | Reader | `denied` is expected; role assignments keep their object IDs and the file is written | No file |
| [ ] | L4.4 More than 1000 principals | The same on such a scope, if you have one | | `sections.principals.count` plus the "have no name" number equals the distinct `principalId` values in the role assignments | A different sum |

### L5. Runtime dependencies

Minimum role: Reader on the scope and **Log Analytics Reader** on each Log Analytics workspace in it.

| | Check | Command | Look at | A failure looks like |
|---|---|---|---|---|
| [ ] | L5.1 It reads | `npm run discover -- -RuntimeDependencies -Verbose` on a scope with a workspace-based Application Insights component that has traffic | `Runtime dependencies (application, target, kind): n`; `runtime.period` is the last 24 hours | `denied` although the role is there; `unavailable. The Log Analytics query service could not be reached`; `unavailable. No Log Analytics workspace ...` (right only when the scope has none) |
| [ ] | L5.2 What the rows hold | The same inventory | Every `source` is an Application Insights component that is also in `resources`; every `target` is a host name or `server \| database`, with no path, no `?` and no user part. Compare the main targets with the Application map in the portal | A target with a path or query string |
| [ ] | L5.3 Longer period, and an empty workspace | `npm run discover -- -RuntimeDependencies -RuntimeDependencyDays 7` on a scope that also has a workspace without application data | The period spans 7 days; the empty workspace does not fail the section | `Dependency data was read for N of M workspaces` because of that workspace |
| [ ] | L5.4 Not a paid read | Read the "Basic table support" and Auxiliary rows on <https://learn.microsoft.com/azure/azure-monitor/reference/tables/appdependencies> | Both say No | Either says Yes: queries would be charged per GB scanned, and the option needs a plan check first |

### L6. Filters, profiles, progress, partial reads

| | Check | Command | Look at | A failure looks like |
|---|---|---|---|---|
| [ ] | L6.1 Type and region | `npm run discover -- -ResourceType Microsoft.Compute/virtualMachines,Microsoft.Network/virtualNetworks -Location <region>` | `Only resources of type: ...`, `Only resources in: ...`; the file name contains `-filtered`; the count equals the portal's filtered list | Zero resources for a region that has some; `not a resource type` for a real type |
| [ ] | L6.2 Tags | `npm run discover -- -Tag <name>=<value>` | Only resources with that tag; `scope.tags` is set | Resources without the tag |
| [ ] | L6.3 A type SpartanAtlas has no icon for | `npm run discover -- -ResourceType <such a type>` | Full `properties`, `sku` and `kind`; the render completes | A render error |
| [ ] | L6.4 A profile file | Save `{ "SubscriptionId": ["<sub>"], "Governance": true }` and run `npm run discover -- -Profile <file> -Cost` | `Profile <file>: SubscriptionId, Governance`; cost is read as well. Then add `"ClientSecret": "x"`: the run stops with `A profile never holds credentials` and does not print the value | The value printed; the run continuing |
| [ ] | L6.5 Progress | `npm run discover` in a terminal; `npm run discover > run.log`; `npm run discover -- -NoProgress > run.log`. Repeat on Windows | A progress bar that goes away; plain lines in the log without control characters; none with `-NoProgress` | Control characters in the log |
| [ ] | L6.6 A refused part | `npm run discover -- -Governance -Cost` with Reader and no cost role | `this inventory is incomplete. 1 part(s) could not be read`; the file is written; `incomplete[0].section` is `cost`; the cost report says cost was not read | No file; cost shown as zero |
| [ ] | L6.7 A read that stops part-way | Only if it happens (throttling that does not lift) | The file is written; `sections.resources` has a failure status and a `count`; a later `diff` lists the missing resources as not compared | No file; resources reported as removed |

### L7. Resource detail

Minimum role: Reader. Nothing else.

| | Check | Command | Look at | A failure looks like |
|---|---|---|---|---|
| [ ] | L7.1 Every table answers | `npm run discover -- -ResourceDetail -Verbose` on a scope with a scale set (Uniform), a DNS zone with records, a Recovery Services vault with a protected VM and a web app | `Resource detail (child and instance records): n`; under `sections.resourceDetail.tables` each of the 7 tables is `ok` or `empty` | A table `error` about an unknown table or column. `unavailable` is expected only in a sovereign cloud |
| [ ] | L7.2 The counts are right | The same inventory | DNS record sets of one zone, instances of one scale set and a vault's backup items equal the portal | A type missing although the portal shows such items |
| [ ] | L7.3 Flexible scale set | | Its instances are ordinary virtual machines and do not appear twice | The same VM under two IDs |
| [ ] | L7.4 No secret in the file | Search the inventory for a known app setting value, a connection string password and a storage key of the scope | None found; `microsoft.web/sites/config` records have no `appSettings` or `connectionStrings` | Any real secret value: stop, delete the file, report the property path (never the value) |
| [ ] | L7.5 Narrowing | `npm run discover -- -ResourceDetail -ResourceGroupId <rg-id>`; then `npm run discover -- -ResourceDetail -Tag env=prod` | Every added record is in that group; then below a tagged resource | `error` mentioning `startswith`; records of an untagged zone |
| [ ] | L7.6 One table refused, and size | `npm run discover -- -ManagementGroupId <name> -ResourceDetail` on the largest scope you have | The other tables keep their counts; note the run time and the number of records | A run that never ends on `dnsresources`; a report that becomes unusable |

### L8. Other ways to sign in

Each needs only Reader on what will be mapped. After each, run `npm run discover` to confirm the session works.

| | Check | Command | Look at | A failure looks like |
|---|---|---|---|---|
| [ ] | L8.1 Device code | `npm run signin -- -DeviceCode` | A code to enter at `https://microsoft.com/devicelogin` | Microsoft's page refuses where Conditional Access blocks the flow |
| [ ] | L8.2 Managed identity, system-assigned | On an Azure resource with that identity: `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentity -SubscriptionId <sub>` | `Signed in as the system-assigned managed identity. ...`; no client ID or tenant printed. Run it once outside Azure too | Outside Azure: `managed identity sign-in failed. ...`, with no raw Azure text or IDs |
| [ ] | L8.3 Managed identity, user-assigned | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentityClientId <client-id> -SubscriptionId <sub>` | `Signed in as the user-assigned managed identity. ...` | `Check that the user-assigned identity with this client ID is attached to this resource` |
| [ ] | L8.4 Existing session | `pwsh -c "Connect-AzAccount; ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -UseExistingSession"`; again in a fresh shell after `Disconnect-AzAccount` | `Using the Azure session that is already signed in; no sign-in was done.` Without one: `-UseExistingSession found no Azure session` | A browser opening |
| [ ] | L8.5 Service principal | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <id> -Tenant <tenant> -CertificateThumbprint <thumbprint>` | `Signed in as the service principal.`; no application ID or tenant printed | An `AADSTS` code, without the application or tenant |
| [ ] | L8.6 One way at a time | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentity -UseExistingSession` | Stops with `choose one way to sign in` before any sign-in | A sign-in starting |

### L9. Everything together

| | Check | Command | Minimum role | Look at |
|---|---|---|---|---|
| [ ] | L9.1 Whole run | `npm run discover -- -GovernanceDetail -PrincipalNames -Cost -CostHistoryMonths 3 -RuntimeDependencies -ResourceDetail`, then `node bin/spartanatlas.mjs render <file>` | Reader, Cost Management Reader, Log Analytics Reader on the workspaces, directory read access | Every printed part is a count or an explained status; `complete` is `true`; the render finishes; then do L1.2 and L1.3 |
| [ ] | L9.2 The outputs on real data | `node bin/spartanatlas.mjs run <file> --no-config --out out/live-run`, and open the reports, the Excel, Visio and Word files in Microsoft's programs | | Names and numbers agree with the portal; nothing that looks like a secret is shown; the Office files open without a repair prompt |
| [ ] | L9.3 A real change | Run L9.1 again on another day and `node bin/spartanatlas.mjs diff <earlier> <later>` | | The changes you know about are listed; nothing that did not change is reported as changed (report any property that changes on every run) |
| [ ] | L9.4 Unattended | The entries from `node bin/spartanatlas.mjs schedule print --every week --at 06:15`, installed by you, with a managed identity or a certificate | Reader | A run at the scheduled time; `run.json` with `"status": "ok"` |
| [ ] | L9.5 Sovereign cloud | Only if you have one: `Connect-AzAccount -Environment AzureUSGovernment`, the sign-in script with `-UseExistingSession`, then L9.1 | | `sections.cost`, `principals`, `runtime` and `locks` are read. Otherwise this stays unverified |
| [ ] | L9.6 macOS and Windows | Part 1 on each | | The same results as on Linux |

When a live check passes, record it in the Results table of [Azure discovery](azure-discovery.md#results) without identifiers: the date, the scope type, the PowerShell and module versions, and what completed.

## Part 3: Review, rollback and publication

Nothing has been pushed. The work is on a local branch, and a pre-push hook blocks every push.

- [ ] **R1** See what is on the branch since the last published commit.

  ```bash
  git log --oneline e160aac..HEAD
  git status --short
  ```

  Expected: the checkpoint commits of this work, and any files not committed yet.

- [ ] **R2** The backup reference of the earlier state exists.

  ```bash
  git show-ref refs/backup/wave0-1
  ```

  Expected: one line with a commit ID. `git diff refs/backup/wave0-1 --stat` shows what changed since that checkpoint.

- [ ] **R3** To go back (only if you decide to; these discard work).

  ```bash
  git stash --include-untracked          # keep uncommitted work aside first
  git switch -c before-enhancements e160aac     # a branch at the last published commit, to compare or continue from
  ```

  Expected: the tree is as it was at `e160aac`. Your feature branch is untouched; `git switch -` returns to it. Not run during development.

- [ ] **R4** The push safeguard works.

  ```bash
  cat .git/hooks/pre-push
  ```

  Expected: the hook that prints `SpartanAtlas: push blocked by the local-only safeguard` and exits 1 unless `SPARTANATLAS_ALLOW_PUSH=1` is set.

- [ ] **R5** To publish, after Parts 1 and 2 and your own review (owner only; not run during development):

  ```bash
  SPARTANATLAS_ALLOW_PUSH=1 git push origin <branch>
  ```

  Expected: the push goes through. CI then runs on the pull request once it is marked ready for review ([Platforms](platforms.md#ci)); that is the first time the 1.1.0 work meets the macOS and Windows runners.
