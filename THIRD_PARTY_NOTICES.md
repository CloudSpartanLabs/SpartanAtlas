# Third-party notices

SpartanAtlas is original work by The Vibe Spartan, copyright CloudSpartan Technology Services, LLC, licensed under the PolyForm Shield License 1.0.0 (see `LICENSE`). That license covers SpartanAtlas only. The third-party work below keeps its own license or terms, listed with each entry. Nothing listed here is stored in this repository unless the entry says so.

## File formats written without third-party code

The Excel (`.xlsx`, Office Open XML), Word (`.docx`, Office Open XML), Visio (`.vsdx`, Open Packaging Conventions with Visio XML), CSV, draw.io (`.drawio`, mxGraph XML), SVG and JSON exports are written by SpartanAtlas's own code in `src/export/` and `src/util/zip-write.mjs`. No library is bundled or downloaded for them, and SpartanAtlas still has no npm dependencies. The formats were written from their public descriptions, with no code or sample files taken from them: ECMA-376 / ISO/IEC 29500 (Office Open XML), Microsoft Learn "Introduction to the Visio file format (.vsdx)" and the Visio XML schema reference (https://learn.microsoft.com/en-us/office/client-developer/visio/introduction-to-the-visio-file-formatvsdx), Microsoft's [MS-VSDX] open specification, and the W3C SVG specification. PNG pictures are rendered by a browser already on your computer (see "Web browser" below). An SVG or PNG picture embeds Microsoft's Azure icons only when you have supplied the icon package (see "Microsoft Azure architecture icons"). draw.io files name shapes from the Azure library that ships with draw.io / diagrams.net (`img/lib/azure2/...`); the shapes themselves are not included in the file or in this repository. "Excel", "Word", "Visio", "draw.io" and "Lucidchart" are trademarks of their owners and are named only to say which programs open the files.

## Azure Resource Inventory (reference only)

[Azure Resource Inventory](https://github.com/microsoft/ARI) (MIT License, Copyright (c) Microsoft Corporation) was read as a reference for which capabilities an Azure inventory tool is expected to have. No code, queries, report layouts or other material from it are used in SpartanAtlas.

## Cloudockit (reference only)

Cloudockit is a commercial product and trademark of its owner. Its public web pages were read as a reference for which capabilities an infrastructure documentation tool is expected to have ([docs/comparison.md](docs/comparison.md) lists the pages). The product was not installed or run, and no code, text, templates, icons, diagrams or other material from it is included in SpartanAtlas.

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

## PowerShell and the Az modules (discovery only, installed on your computer)

Azure discovery runs in PowerShell 7 (MIT License, Copyright (c) Microsoft Corporation) with the Az.Accounts and Az.ResourceGraph modules (Apache License 2.0, Copyright (c) Microsoft Corporation; https://aka.ms/azps-license). SpartanAtlas does not include them. You install PowerShell yourself, and `npm run signin` or `npm run discover` offer to install the two modules for your account from the PowerShell Gallery. The versions tested are in [docs/azure-discovery.md](docs/azure-discovery.md#prerequisites). Every other command works without them.

## Container image (only when you build one)

This repository ships a `Dockerfile`, not an image. An image you build with it contains software that is not part of SpartanAtlas and keeps its own licenses:

- The base image `node:22-bookworm-slim`, pinned by digest `sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`: Node.js (MIT License, with its bundled components under their own licenses, listed in Node.js's `LICENSE`) on Debian 12 packages (each under its own license, in `/usr/share/doc/*/copyright` inside the image).
- Archify, as described above, fetched at the pinned commit while the image is built.
- Only in the optional `discovery` target: PowerShell 7 (MIT License, Copyright (c) Microsoft Corporation) from Microsoft's package source, and the Az.Accounts and Az.ResourceGraph modules (Apache License 2.0, Copyright (c) Microsoft Corporation) from the PowerShell Gallery, at the versions named in the `Dockerfile`.

If you pass an image on to someone else, those licenses apply to what you pass on. SpartanAtlas publishes no image.

## Development tools (not shipped)

Pester (Apache License 2.0) runs the discovery tests, and Playwright may be used during development. LibreOffice was used to open the Word and Visio exports as a check. None of them is part of the application, its diagrams or its reports, and none is needed to use it.

## Web browser (PDF reports and PNG pictures only)

`spartanatlas export --format png` renders pictures, and `spartanatlas report` and `npm run demo -- -Full` print PDFs, with a Chrome, Edge, Chromium or Brave browser already installed on your computer. SpartanAtlas does not include or download a browser.
