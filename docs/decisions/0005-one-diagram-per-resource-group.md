# 0005: Render a whole subscription as one diagram per resource group

Date: 2026-12-04. Status: accepted.

## Context

Discovery now reads every resource group in a subscription by default. In the first live run, the whole subscription rendered as one Archify architecture diagram failed Archify's output check (`composition/desktop-readability`): the diagram was 1,538 px wide, and its text would be drawn at about 5 px on a desktop screen. Each resource group rendered on its own passed every check.

## Decision

1. When a graph has more than one group, `render` splits it with `src/graph/split.mjs`. Each group's graph keeps the group's resources, every resource in another group or outside the inventory that one of its links names, and every link with an end in the group. Only the group itself is drawn as a boundary.
2. `src/render/archify-ir.mjs` draws a resolved resource that belongs to no group in the graph as an outside node, labelled "<type>, other group" and tagged with its group's name. Its Explain text names the diagram that draws it in full. A cross-group link therefore appears in both groups' diagrams, with its evidence.
3. `render` writes the full graph to `<out>.graph.json`, one diagram per group to `groups/<slug>.html` beside the output, and an index page at `--out`. The index page is plain HTML with no script and lists each group's resources, links, links to other groups and references outside the inventory. Each diagram gets a link back to the index (`src/render/viewer.mjs`).
4. A graph with one group renders to one diagram, as before.
5. Long generated names (a GUID, or a hex run of 16 or more characters) are cut to their first 8 characters on the diagram. The Explain text keeps the full name. Labels still longer than about 36 characters get an explicit node width.

## Consequences

- A subscription of any size renders, as long as each resource group fits Archify's checks. A single very large group could still fail. Splitting such a group (for example by virtual network) is future work.
- The graph format is unchanged. Splitting is a rendering step.
- There is no single picture of the whole subscription. The index page is the overview.
