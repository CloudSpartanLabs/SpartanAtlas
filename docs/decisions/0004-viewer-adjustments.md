# 0004: Adjust Archify's viewer after rendering

Date: 2026-12-04. Status: accepted.

## Context

The milestone 1 review found viewer problems in Archify 3.3.4's output for the sample, a tall, narrow diagram:

1. Selecting a resource zoomed the diagram, and the drawing was cut off at its right edge. The passport could cover the selected resource.
2. The passport showed Archify's semantic chip ("BACKEND", "CLOUD") and the internal component ID, neither of which describes an Azure resource.
3. At 390 px wide, the zoom controls scrolled out of view inside the floating toolbar.
4. The passport's controls came after every resource and toolbar control in the Tab order. Following the VM to its subnet took 40 key presses at 1280 px and 42 at 390 px.

Causes, read from Archify's viewer (`archify/assets/template.html` at v3.3.4):

- For a narrow diagram, the reader layout sets `data-reader-narrow` and limits the SVG's width to `--archify-diagram-max-width`, centred in the panel. The camera clips a zoomed SVG to its own box (`clipToViewport`) and frames a focused resource inside that box (`frameDesktop`), so it had no room beside the passport and cut off everything past the box's edge.
- `.diagram-nav` is absolutely positioned with `overflow-x: auto` and a hidden scrollbar.
- The passport (`#focus-chip`) comes after the diagram and toolbar in document order.

None of these is configurable through Archify's diagram input.

## Decision

`src/render/viewer.mjs` adds one `<style>` and one `<script>` block to the rendered page, after icons and before `archify check`. It does not edit Archify's markup or scripts.

1. For a narrow diagram, the SVG box spans the panel. Its height is set from the same width variable and the diagram's viewBox, so the drawing keeps its size and position, while the camera's clip and framing use the whole panel.
2. `#focus-kind` and `#focus-id` are hidden. The resource type already appears under the name.
3. At 560 px and below, outside presentation and embedded modes, the toolbar sits below the diagram and wraps, with the zoom buttons kept together on their own row.
4. When a resource is selected, Tab from it enters the passport, Tab from the passport's last control goes to the next resource, and Shift+Tab reverses both. Only visible controls count, and the Tab key is taken over only when focus actually moves, so a control the viewer has hidden (for example in the Explain view) never traps focus. Other keys and the rest of the Tab order are unchanged.

## Consequences

- With the sample, the keyboard trace from vm-web-01 to snet-web takes 26 key presses at 1280 px and 28 at 390 px, including the **relations** button. When zoomed, the drawing now reaches the panel's right edge instead of stopping partway across, and the selected resource is framed beside the passport. Archify still clips a zoomed drawing at the bottom of the SVG box, about 70 px above the panel's bottom edge at 1280 px.
- The adjustments depend on Archify's markup and script: `.diagram-container`, `#focus-chip`, `#focus-kind`, `#focus-id`, `.diagram-nav`, `data-reader-narrow`, `data-present`, `data-embed`, `--archify-diagram-max-width`, focusable node groups with `aria-pressed`, and `Archify.focus.active()`. The end-to-end test checks that these strings are present in the rendered page. It does not check behavior: the script does nothing if the viewer changes, rather than failing. After an Archify upgrade, repeat the browser checks of the viewer: keyboard tracing at 1280 and 390 px, Tab and Shift+Tab through the passport, Explain, Escape, theme, presentation mode and zoom, with no network requests or console errors.
- Still open upstream: arrow labels at 390 px are small until the reader zooms in, and the node index in the side panel repeats every resource in the Tab order.
- These are workarounds. If Archify fixes them upstream, remove the matching rule.
