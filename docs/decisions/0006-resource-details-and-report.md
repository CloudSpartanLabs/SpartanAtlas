# 0006: Resource details pages and the PDF report

Date: 2026-12-04. Status: accepted.

## Context

The owner asked for more than a resource's name and type: its IPs, VM size and other facts, a page that explains each resource end to end when its icon is selected, and a well-organized PDF of every property for a subscription or one resource group, with secrets named but never shown.

## Decision

1. Discovery also returns `kind`, `sku`, `tags`, `identity`, `zones` and `managedBy` for each resource. Resource Graph does not return secret values for these columns or for `properties` in general, but some types and tags can hold them.
2. `src/report/facts.mjs` owns two things. `redact()` replaces every string or number whose property name or content looks secret with a fixed marker, and returns only the property paths. `keyFacts()` lists a resource's important facts per type, read from the redacted copy. Lists and objects under secret-sounding names (`osProfile.secrets`, `permissions.secrets`) are opened, not hidden, because they hold references and permission names. On/off values and plain URLs are never treated as secrets. The first live subscription had none, and every candidate the first rules flagged was checked and found harmless.
3. `src/report/details-page.mjs` writes one self-contained HTML page: summary, contents by resource group, then per resource its key facts, links with their source field, and all properties grouped by top-level property. The same page has print styles and is the source of the PDF.
4. The diagram shows one headline fact under the type, puts key facts at the start of the Explain text, and gives each resource two Archify drill-downs: its details, then the page's top. Two entries keep a plain click for selecting the resource, since Archify turns a node with one entry into a link. The viewer script makes the icon open the first entry.
5. `report` writes the HTML and prints it to PDF with a Chromium-based browser already installed, in headless mode. SpartanAtlas adds no PDF library or other dependency. `npm run discover -- -Full` calls `report` after writing the inventory.

## Consequences

- Secret detection is by name and value pattern, so it can miss a secret stored under an ordinary name or flag a harmless value. The README says where the rules are. Tests cover the cases found so far.
- A report includes every property, so large subscriptions produce long PDFs.
- PDF printing needs Chrome, Edge or Chromium. Without one, the HTML report is still written and the command exits with code 4.

## Addendum, 2026-12-04: readable layouts for crowded groups

The headline facts and the two drill-down entries make nodes wider, and the enterprise sample's links (peerings, private endpoints, snapshots) add neighbours from other groups. A crowded resource group could then fail Archify's readability check. `render` now tries layouts in order until one passes: as designed; without the fact under each type; also with arrow labels shortened to their last two field segments (`…subnet.id`); and finally with only the group's own resources, leaving links to other groups to the passport and details pages. The command output names every group that needed a fallback. The details pages and the PDF are never shortened.
