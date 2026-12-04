# 0002: Use a user-supplied copy of the official Azure icons

Date: 2026-12-03. Status: accepted.

## Context

Microsoft's terms permit use of the Azure architecture icons in architectural diagrams, training materials or documentation, and reserve all other rights. They do not clearly permit redistributing the icon package inside an open-source tool's repository.

## Decision

- The repository stores only the mapping from Azure types to file names in the package, plus the package version, SHA-256 and retrieval date.
- Users supply the package, either with `npm run icons:azure -- --accept-microsoft-icon-terms` (downloads to the ignored `vendor/icons/azure/` and checks the SHA-256) or with `--azure-icons <zip or folder>`.
- Generated diagrams embed the icons they show, which is the permitted diagram use. They never fetch icons from another host.
- Without the package, or for an unmapped type, a resource shows a generic symbol and a readable type label.

## Revisit when

Microsoft grants explicit permission to bundle the icons, or its terms change. Check the terms whenever icons are added or a release uses them (see `docs/icons.md`).
