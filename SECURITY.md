# Security policy

SpartanAtlas reads cloud inventories, so please report security problems privately.

## Reporting

Use **Report a vulnerability** on the repository's **Security** tab (GitHub private vulnerability reporting). Do not open a public issue or discussion.

Include what is affected (discovery, rendering or the generated diagram), the steps to reproduce with fictional data, and the impact.

## Supported versions

Only the latest commit on `main` receives fixes.

## Scope

In scope: discovery requesting more access than Reader, data sent anywhere other than the endpoints in `docs/azure-discovery.md`, script injection through inventory content in a generated diagram, and credentials or tokens written to an inventory or log.

Problems in Archify, Az PowerShell or PowerShell itself should be reported to those projects. Tell us too if they affect SpartanAtlas.
