# Changelog

## 1.0.0 (2026-12-05)

First stable release.

- **Discovery:** read-only Azure discovery through Azure Resource Graph, for the whole subscription chosen at sign-in or one resource group given by its fully qualified resource ID (`/subscriptions/{subscriptionId}/resourceGroups/<name>`). Az.Accounts and Az.ResourceGraph are installed for your account on first use, after asking.
- **Diagrams:** one interactive diagram per resource group plus an index page, with every arrow labelled by the field that creates the link, and a compact layout when a group is too large to read.
- **Details and reports:** a details page for each resource (key facts, links, all properties) and a styled PDF report with `-Full`. Secret values are never included, only their names.
- **Install:** one-line installers for Linux, macOS (`install.sh`) and Windows (`install.ps1`) that check for Git and Node.js 20+, ask before installing them, and fetch Microsoft's official Azure icons.
- **Platforms:** tested on Linux, macOS and Windows with Node 20, 24 and 26 and PowerShell 7.6.
- **Samples:** three fictional samples, published as live samples on GitHub Pages.
