# 0001: Render with the pinned Archify command line, then add icons

Date: 2026-12-03. Status: accepted.

## Context

The milestone requires the official Archify skill and renderer, an offline diagram, official provider icons, and visible evidence for each link. Archify 3.3.4 renders an "architecture" diagram from a JSON input and provides `validate`, `render` and `check` commands.

Archify's own icon options do not fit:

- `icon` accepts only Archify's built-in symbols.
- `brand` accepts a catalogue name or an `https` URL that Archify fetches. The fetch allows PNG, JPEG, WebP and ICO, not SVG, and it needs the network.

Archify connections accept a label but no explanation or source reference. Component `sources` require pinned repository metadata, which does not fit a user's own inventory file.

## Decision

1. `npm run setup` clones Archify at tag `v3.3.4` (commit `0bca221f`) into `vendor/archify/` and runs `archify doctor`. Nothing from Archify is committed here.
2. `src/render/archify-ir.mjs` is the only module that knows Archify's input format. It maps:
   - each link to a connection labelled with the source field
   - inferred links and links to unresolved resources to `variant: "dashed"` with a label that says which
   - resource groups to `region` boundaries labelled "membership only"
   - each resource's full evidence (field, record and inventory line) to the component's `explanation`, shown by the viewer's Explain button
3. Rendering runs `archify validate` and `archify render`, then replaces Archify's corner symbol on each mapped component with the official SVG as an `<image>` data URI, adds the project mark as the page icon, and runs `archify check` on the result.
4. Archify's update check is turned off (`ARCHIFY_UPDATE_CHECK_DISABLED=1`) so rendering contacts nothing.

## Consequences

- Rendering is offline and reproducible after setup.
- `archify finalize` and `deliver` are not used. Their delivery receipts would not match the HTML after icons are added. `archify check` runs on the final file instead, without `--require-provenance`.
- Icon replacement depends on Archify's markup (`data-semantic-sigil` inside `<g id="node-…">`). Upgrading Archify requires rerunning `npm test`, which covers the replacement and the end-to-end render.
- Archify 3.3.4's architecture renderer ignores `meta.views`, so SpartanAtlas does not emit guided views. The VM to subnet path is followed through the passport's Outgoing links.
- Archify's viewer shows its own semantic type chip (for example "BACKEND") in the passport. The legend labels are renamed for infrastructure. The chip is not configurable, so SpartanAtlas hides it after rendering (see 0004).
