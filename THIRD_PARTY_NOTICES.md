# Third-party notices

SpartanAtlas is original work by The Vibe Spartan, copyright CloudSpartan Technology Services, LLC, licensed under the PolyForm Shield License 1.0.0 (see `LICENSE`). That license covers SpartanAtlas only. The third-party work below keeps its own license or terms, listed with each entry. Nothing listed here is stored in this repository unless the entry says so.

## Archify

- Project: https://github.com/tt-a1i/archify
- Version: 3.3.4 (tag `v3.3.4`, commit `0bca221f87be336615c56f1e93dcb16a038e5ec7`)
- License: Apache License 2.0. Some historical contributions remain under MIT, as described in Archify's `NOTICE` and `LICENSE-MIT`.
- Copyright (c) 2026 tt-a1i (Archify); Copyright (c) 2025 Cocoon AI
- How it is used: `npm run setup` clones the release into `vendor/archify/`, which Git ignores. `bin/spartanatlas.mjs` runs Archify's command line tool to validate, render and check diagrams. Generated diagram HTML contains Archify's viewer runtime and templates. When you share a diagram, Archify's license and notices apply to that runtime. Archify's `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md` are in `vendor/archify/` after setup.

## Microsoft Azure architecture icons

- Source: https://learn.microsoft.com/en-us/azure/architecture/icons/
- Package: Azure Public Service Icons V25, SHA-256 `f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339`
- Terms: Microsoft permits use of the icons in architectural diagrams, training materials or documentation, and reserves all other rights.
- How they are used: you supply the package (see `docs/icons.md`). It is not stored in this repository. Diagrams you generate embed the icons they show.
- Microsoft, Azure and the icons are trademarks or property of Microsoft. Their use does not imply endorsement.

## Development tools (not shipped)

Pester and Playwright may be used during development. They are not part of the application, its diagrams or its reports.

## Web browser (PDF reports only)

`spartanatlas report` and `npm run demo -- -Full` print PDFs with a Chrome, Edge or Chromium browser already installed on your computer. SpartanAtlas does not include or download a browser.
