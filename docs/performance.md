# Performance and scale

What SpartanAtlas does with 100, 1,000, 10,000 and 50,000 resources: how long each command takes, how much memory it needs, how large the files are, and where the limits are. Every number on this page was measured; what was not measured is listed as such.

## What was measured, and how

- **Inventories:** fictional, written by `scripts/make-scale-inventory.mjs` from a fixed seed, so the same size always gives the same file. The mix is the one a real estate has: many small resource groups and a few very large ones, hub-and-spoke networks with peerings, virtual machines with interfaces and disks, storage, SQL, Key Vaults, web apps, private endpoints, role assignments, policy, Advisor and Defender findings, tags, cost, child records, resource types SpartanAtlas has no special handling for, and resources nothing links to. A 50,000-resource inventory has 40 subscriptions and about 2,800 resource groups.
- **Harness:** `npm run bench -- --sizes 100,1000,10000,50000 --out <folder outside the repository>`. Each stage is the command a user types, started as its own process. The harness records wall time, the peak memory of that process (resident set size), the bytes written and the exit code, and writes `bench.json` and `bench.md`. It deletes what a stage wrote after measuring it; `--keep` leaves the files. Without `--out` it works in a new folder under the system temp directory, prints the table and removes the folder.
- **Disk:** the four sizes together write more than 10 GB, almost all of it at 50,000 resources (the largest single stage, `render --no-classic`, writes 1.4 GB). Because each stage's output is deleted before the next, the run needs about 1.5 GB free, not 10.
- **Machine:** AMD Ryzen 9 9900X (24 logical cores), 59 GB RAM, Linux 7.0, Node v26.14.0. Measured on 2026-12-06.
- **Honesty about the timings:** the workstation was doing other work during the runs. The table shows the faster of two complete runs for time and the higher of the two for memory; between the two runs a stage differed by up to 1.85 times. Read the times as "about", and the shape (how a column grows from one size to the next) as the result. Memory and file sizes were stable between runs.

## Results

Each cell: wall time / peak memory / bytes written. Reports are written as HTML (`--html-only`); printing to PDF was not measured.

| Stage | 100 | 1,000 | 10,000 | 50,000 |
|---|---|---|---|---|
| inventory file | 162 KB | 1.3 MB | 12.5 MB | 63.3 MB |
| graph | 0.08 s / 85 MB / 541 KB | 0.19 s / 123 MB / 4.3 MB | 1.06 s / 274 MB / 40.8 MB | 6.88 s / 658 MB / 207.2 MB |
| validate | 0.05 s / 74 MB / 111 B | 0.06 s / 83 MB / 112 B | 0.14 s / 170 MB / 113 B | 0.86 s / 554 MB / 113 B |
| findings | 0.07 s / 86 MB / 8 KB | 0.17 s / 126 MB / 60 KB | 0.90 s / 294 MB / 543 KB | 5.55 s / 863 MB / 2.6 MB |
| search | 0.08 s / 83 MB / 12 KB | 0.17 s / 123 MB / 139 KB | 0.90 s / 295 MB / 1.3 MB | 5.46 s / 785 MB / 6.1 MB |
| trace (hub network) | 0.07 s / 82 MB / 14 KB | 0.17 s / 120 MB / 111 KB | 0.92 s / 280 MB / 1.1 MB | 4.95 s / 745 MB / 5.2 MB |
| coverage | 0.06 s / 80 MB / 8 KB | 0.06 s / 81 MB / 9 KB | 0.11 s / 110 MB / 9 KB | 0.30 s / 281 MB / 9 KB |
| access | 0.08 s / 85 MB / 4 KB | 0.17 s / 123 MB / 11 KB | 0.97 s / 269 MB / 83 KB | 4.41 s / 624 MB / 405 KB |
| diff (5% changed) | 0.10 s / 107 MB / 72 KB | 0.30 s / 183 MB / 103 KB | 2.13 s / 445 MB / 358 KB | 11 s / 1368 MB / 1.4 MB |
| snapshot save | 0.08 s / 86 MB / 163 KB | 0.18 s / 126 MB / 1.3 MB | 1.03 s / 288 MB / 12.5 MB | 4.75 s / 985 MB / 63.3 MB |
| report summary | 0.08 s / 87 MB / 92 KB | 0.18 s / 126 MB / 99 KB | 1.07 s / 311 MB / 162 KB | 5.17 s / 810 MB / 433 KB |
| report governance | 0.08 s / 87 MB / 125 KB | 0.18 s / 128 MB / 290 KB | 1.05 s / 313 MB / 1.4 MB | 4.70 s / 776 MB / 5.5 MB |
| report audit | 0.08 s / 88 MB / 164 KB | 0.18 s / 130 MB / 667 KB | 1.06 s / 330 MB / 5.2 MB | 5.14 s / 796 MB / 25.1 MB |
| report cost | 0.08 s / 84 MB / 94 KB | 0.17 s / 123 MB / 116 KB | 1.00 s / 294 MB / 259 KB | 4.58 s / 766 MB / 1.0 MB |
| report network | 0.08 s / 87 MB / 126 KB | 0.18 s / 129 MB / 294 KB | 1.03 s / 321 MB / 2.1 MB | 4.64 s / 870 MB / 10.6 MB |
| report details (split above 2,000 resources) | 0.09 s / 101 MB / 950 KB | 0.25 s / 221 MB / 8.1 MB | 1.46 s / 390 MB / 101.9 MB | 7.36 s / 1143 MB / 501.3 MB |
| report details `--split never` (one page) | as above | as above | 1.62 s / 880 MB / 79.3 MB | 7.85 s / 3719 MB / 398.7 MB |
| document full (html,md,docx) | 0.14 s / 112 MB / 836 KB | 0.54 s / 289 MB / 5.7 MB | 2.88 s / 751 MB / 21.4 MB | 11 s / 2000 MB / 50.8 MB |
| export (default formats) | 0.20 s / 120 MB / 2.4 MB | 0.77 s / 270 MB / 17.7 MB | 7.03 s / 944 MB / 166.5 MB | 38 s / 2811 MB / 834.3 MB |
| export xlsx | 0.11 s / 94 MB / 55 KB | 0.34 s / 142 MB / 250 KB | 2.79 s / 411 MB / 2.0 MB | 13 s / 1220 MB / 10.6 MB |
| export csv | 0.09 s / 92 MB / 195 KB | 0.22 s / 138 MB / 1.5 MB | 1.49 s / 357 MB / 14.8 MB | 6.30 s / 1157 MB / 75.5 MB |
| export drawio | 0.09 s / 92 MB / 374 KB | 0.21 s / 140 MB / 2.7 MB | 1.44 s / 448 MB / 26.5 MB | 5.68 s / 1371 MB / 131.8 MB |
| export vsdx | 0.11 s / 98 MB / 94 KB | 0.33 s / 200 MB / 495 KB | 2.42 s / 504 MB / 4.0 MB | 12 s / 1468 MB / 19.4 MB |
| export docx | 0.10 s / 94 MB / 16 KB | 0.24 s / 138 MB / 46 KB | 1.69 s / 393 MB / 314 KB | 7.10 s / 1273 MB / 1.4 MB |
| export svg | 0.09 s / 95 MB / 789 KB | 0.23 s / 148 MB / 5.2 MB | 1.47 s / 449 MB / 48.0 MB | 6.58 s / 1424 MB / 236.5 MB |
| export json | 0.10 s / 96 MB / 979 KB | 0.28 s / 172 MB / 7.4 MB | 2.50 s / 453 MB / 70.8 MB | 8.23 s / 1219 MB / 359.2 MB |
| explore | 0.09 s / 91 MB / 144 KB | 0.22 s / 134 MB / 796 KB | 2.26 s / 363 MB / 7.2 MB | 5.75 s / 1114 MB / 36.1 MB |
| atlas diagrams | 0.08 s / 85 MB / 3.3 MB | 0.24 s / 164 MB / 13.7 MB | 2.98 s / 425 MB / 111.7 MB | 7.81 s / 1289 MB / 457.2 MB |
| run (reports, exports, snapshot; diagrams off) | 0.68 s / 104 MB / 2.7 MB | 1.72 s / 192 MB / 18.7 MB | 11 s / 372 MB / 198.8 MB | 52 s / 1197 MB / 989.8 MB |
| render `--no-classic` | 0.14 s / 123 MB / 8.9 MB | 0.52 s / 281 MB / 46.0 MB | 3.08 s / 533 MB / 308.5 MB | 17 s / 1931 MB / 1398.3 MB |
| render (all diagrams, default `--jobs`) | 61 s / 187 MB / 22.7 MB | 305 s / 422 MB / 122.5 MB | not run | not run |

Notes on the rows:

- **atlas diagrams** are the diagram pages `render` writes (overview, network, security, one per subscription, one per resource group), timed on their own.
- **render `--no-classic`** writes everything `render` writes except the architecture diagrams: the atlas diagrams with a view per resource group, a details page per resource group, the explorer, the reports beside them and the index.
- **render (all diagrams)** also lays out one architecture diagram per resource group with the vendored layout engine. That engine takes seconds per group by design, so it was run only at 100 and 1,000 resources. It was not run at 10,000 or 50,000: with thousands of groups it would take from tens of minutes to hours. For an estate that size use `render --no-classic`, or render one subscription or resource group at a time.
- **report details** is one page up to 2,000 resources and an index with one page per resource group above that (see the limits below). The three rows `report details`, `run` and `render --no-classic` were measured in a third run, after the split was added.
- **run** is `spartanatlas run` with every report, the Excel, CSV and JSON exports and a snapshot, diagrams off.
- Every command first reads and normalises the inventory. At 50,000 resources that is about 4 to 5 seconds and 600 to 800 MB, which is why even `search` takes that long.

### Opened in a browser

Headless Chrome on the same machine, pages opened from disk:

| Page | Size | Loads in | Then |
|---|---|---|---|
| Explorer, 10,000 resources | 7 MB | 0.4 s | a search answers in about 60 ms |
| Explorer, 50,000 resources | 36 MB | 1.2 s | a search answers in about 150 ms, selecting a resource in about 160 ms; 65 MB of script memory; no errors |
| Audit report, 10,000 | 5 MB | 1.3 s | scrolls at once |
| Audit report, 50,000 | 26 MB | 9 s | scrolls at once |
| Network report, 50,000 | 11 MB | 0.6 s | scrolls at once |
| Details report, 1,000 | 8 MB | 1.4 s | scrolls at once |
| Details report, 10,000, one page (`--split never`) | 83 MB | 20 s | a jump to the middle of the page takes about 0.6 s |
| Details report, 50,000, one page (`--split never`) | 418 MB | did not finish loading in 5 minutes | not usable |
| Details report, 50,000, split: the index | 0.6 MB | 0.2 s | 2,743 links, scrolls at once |
| Details report, 50,000, split: the largest group page (3,625 resources) | 23 MB | 5.6 s | scrolls at once |
| Details report, 50,000, split: an ordinary group page (37 resources) | 0.3 MB | 0.1 s | scrolls at once |

The explorer stays usable at 50,000 resources because it lists the first 200 matches and says how many there are. The details report as one page is not usable from about 10,000 resources, which is why it is split above 2,000: the index opens at once and a group's page holds only that group. One very large resource group still makes one large page.

## What was made faster

Found by this measurement and fixed without changing a byte of the output (the outputs of all five samples and of the 10,000 and 50,000 inventories were compared before and after). Times at 50,000 resources, both measured in the same session on the same code apart from the fix:

| Command | Before | After | What it was |
|---|---|---|---|
| `explore` | 30 s | 6 to 7 s | every resource was tested against every scope that carries a role assignment |
| `report --type details` | 54 s | 9 to 10 s | every resource searched the whole list of links |
| `run` (reports, exports, snapshot) | 144 s | 52 to 58 s | the two above |
| details as one page per group (`report`, `render`) | 132 s | 7 to 11 s | every group filtered every node, link, finding, cost row and permission, and every page indexed the whole inventory again (found when the split was added; the same code serves `render`) |
| `export --format drawio` | 12 s | 6 to 9 s | every resource-group page searched the whole list of links |
| `export --format svg` | 14 s | 7 to 8 s | the same |
| `export --format vsdx` | 17 s | 12 to 16 s | the same; the rest is compression |
| atlas diagrams | 11 s | 8 to 9 s | the same, per page |
| `export --format json` | 2,990 MB | 1,220 MB | the file was built as one text in memory; it is now written piece by piece |
| `graph --out` | 1,360 MB | 630 to 660 MB | the same; about a second slower at this size |

Nothing that remains grows faster than the inventory, as far as these four sizes show.

## Limits and guards

Nothing is cut silently. Where there is a limit, the command or the page says so.

| Where | Limit | What happens |
|---|---|---|
| `report --type details`; the all-resources details page of `render` | More than 2,000 resources and child records in more than one group | Written as an index and one page per group (`<report>-groups/`), and the command says that it was split and why. `--split never` writes the single page, `--split always` splits whatever the size. Nothing is left out either way |
| Any single HTML report, and the details report with `--split never` | A page of 50 MB or more is slow to open; 200 MB or more may not open at all | The command says so when it writes such a page, with the size, and suggests narrowing or the Excel/CSV export and the explorer. The page is still written whole |
| Any single output built as one text (the details report with `--split never` above roughly 60,000 resources) | About 500 MB of text, a limit of the JavaScript engine | The command stops with exit code 1 and says the output is too large to write as one file, that nothing was cut, and how to narrow it. Measured at 100,000 resources |
| `export --format json`, `graph --out` | None found: written piece by piece | 100,000 resources: a 751 MB export in 28 s with 2.2 GB of memory |
| `export --format xlsx` | 1,048,575 rows and 16,384 columns per sheet (the Excel format) | The export stops and names the table; no workbook is written. Use `--format csv`, which has no row limit. Not reached at 100,000 resources |
| `export --format drawio` | One file with a page per resource group; 30 MB or more is slow in draw.io | The command says so, with the size. Narrow to a subscription or resource group for a file draw.io opens comfortably. Whether draw.io opens the 132 MB file of 50,000 resources was not tested |
| `export --format vsdx` | One page per resource group (about 2,700 pages at 50,000) | The file is written whole. Whether Visio opens a file with that many pages was not tested |
| `export --format svg` | One file per page | No limit found |
| Explorer | Lists the first 200 matches | The count line says "showing the first 200" and the total |
| Atlas diagrams | Draws at most 400 resources at once and 48 per box | A "more" tile and the status line say how many are waiting; a page per subscription for the first 200 subscriptions and per resource group for the first 2,000, and `render` prints a line when there are more |
| `document` | Tables stop at 15, 200 or 5,000 rows and resource pages at 0, 400 or 2,000, by detail level | The document counts what is left out and points to the exports |
| PDF | Printing is done by the browser found on the computer | Not measured. A report of tens of megabytes means thousands of pages; expect it to be slow or to fail, and narrow the report instead. `--html-only` skips printing |

## Memory

Up to 10,000 resources every command stays under 1 GB. At 50,000 these go above 2 GB: `export` with the default formats (2.8 GB), `document --profile full` (2.0 GB) and `report --type details --split never` (3.7 GB; split, the default at that size, it needs 1.1 GB). Node's default memory limit was enough for every run on this page; on a computer with 8 GB or less, write the formats one at a time (`--format xlsx`, then `--format csv`).

## Guidance for large inventories

- Start with `explore`: one page, usable at 50,000 resources.
- The summary, governance, audit, cost and network reports cover the whole estate on one page each. The details report splits itself by resource group above 2,000 resources; `--subscription`, `--resource-group`, `--resource` and `--tag` narrow any of them.
- `render --no-classic` gives the atlas diagrams, the details and the explorer for the whole estate in seconds.
- Add `--html-only` when you do not need the PDF.
- For the whole inventory as data, use `export --format xlsx`, `csv` or `json`.
- `render --jobs <n>` lays out several resource groups at a time; the default leaves one core free and uses at most 8. Render one subscription or resource group at a time when the estate is large.
- In `spartanatlas.config.json`, `"classic": false` makes the diagrams step of `run` leave out the architecture diagrams, and `"diagrams": false` leaves out the whole step.

## Not measured

- **Discovery of a real tenant.** No tenant was contacted for this page or by any test. How long `npm run discover` takes against 10,000 or 50,000 real resources is not known; it depends on Azure Resource Graph paging and throttling. Paging is tested only against mocked responses in the Pester tests.
- **Printing to PDF** at any of these sizes. A split details report prints one PDF per resource group, each a browser start; at thousands of groups expect that to take a long time, and use `--html-only`.
- **Opening the large draw.io and Visio files** in draw.io and Visio.
- **The architecture diagrams** at 10,000 and 50,000 resources.
- **Windows and macOS.** The numbers are from one Linux workstation.
- **The local API (`serve`)** under load.

## Tests

`test/scale.test.mjs` runs 1,000 fictional resources through the command line in the normal suite and checks counts (resources, rows in every export, findings, comparison results), not times. It also holds the tests of the split details report (threshold, every link resolves, the same bytes below the threshold, same-named groups) and of `render --no-classic`. The same test with 10,000 resources runs with `npm run test:slow` (`SPARTANATLAS_SLOW_TESTS=1`). 50,000 is a bench run, not a test.
