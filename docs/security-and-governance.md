# Security and governance

SpartanAtlas shows what Azure's own services report and what your configuration says. It is read-only: it never enables a service, changes a setting or remediates anything.

## Collect governance data

```bash
npm run discover -- -Governance                       # the subscription chosen at sign-in
npm run discover -- -AllSubscriptions -Governance     # every enabled subscription you can see
```

`-Governance` adds four read-only queries through Azure Resource Graph:

| Part | Resource Graph table | What is kept |
|---|---|---|
| Azure Advisor | `advisorresources` | Recommendations: category, impact, problem, solution |
| Azure Policy | `policyresources` | Non-compliant policy states, and counts of every state |
| Microsoft Defender for Cloud | `securityresources` | Unhealthy assessments, and counts by status |
| Role assignments | `authorizationresources` | Who (by principal ID and type) holds which role at which scope |

Without `-Governance`, SpartanAtlas still runs its own configuration checks on the resources it read.

## Permissions

| To read | Needs |
|---|---|
| Resources, resource groups, subscriptions | **Reader** on the scope |
| Management groups | Reader on the management group (Management Group Reader also works) |
| Advisor, Policy states, role assignments | Reader on the scope |
| Defender for Cloud assessments | Reader, or **Security Reader**, on the scope |
| Policy assignments and exemptions, secure score, Defender plans, role definitions, locks (`-GovernanceDetail`) | Reader on the scope |
| Display names of principals (`-PrincipalNames`) | Directory read access in Microsoft Entra ID |

Cost (`-Cost`) and runtime dependencies (`-RuntimeDependencies`) need their own read roles. Every option, its smallest role and what a refusal looks like are in [Authentication and permissions](authentication.md).

Nothing needs a write permission. Do not grant Contributor or Owner for SpartanAtlas.

## When data is missing

Each part is read on its own. If Azure refuses one, or it does not exist, the others are still written and the inventory records what happened:

| Status | Meaning | What to do |
|---|---|---|
| Read | The part was read | |
| Read: nothing returned | Read, and Azure returned no records | |
| Not read: access denied | The account lacks the permission | Ask for the role in the table above |
| Not available | The data does not exist for this scope. Defender for Cloud returns no assessments when no plan evaluates the subscription; some recommendations need a paid Defender plan | Decide whether you want that service. SpartanAtlas never turns it on |
| Not read: error | Another failure, with Azure's message | Run again; see [troubleshooting](troubleshooting.md) |
| Not requested | Discovery ran without `-Governance` | Run it with `-Governance` |

Every report and the Excel Summary sheet carry this table. A part that was not read is never presented as "no findings".

Azure Resource Graph returns only what the account can read and does not say what it left out. An inventory is therefore evidence of what was visible to that account at that time.

## Identity and access

Role assignments are mapped to scopes: management group, subscription, resource group or resource. When the principal is a managed identity in the inventory (system-assigned or user-assigned), the assignment is linked to that resource, so tracing shows, for example, a virtual machine running as an identity that holds a role on a key vault.

Users, groups and applications appear by directory object ID and type. When discovery is run with `-PrincipalNames`, the inventory also carries each principal's display name, and reports, exports and the finding about a broad role show "Name (type)" with the ID beneath. A display name is personal data: only the name and type are read and shown, nothing else about the person. A principal without a name, and every principal when names were not requested or could not be read, is shown by its ID as before, and the "What was read" table says which it was (row "Principal names"). Comparisons between two inventories key on the ID, never on the name. Group memberships and the rest of Microsoft Entra ID are not read ([roadmap](roadmap.md)).

## Governance detail

Discovery with `-GovernanceDetail` adds seven lists: policy assignments, the definitions and initiatives they name, policy exemptions, the Defender for Cloud secure score, Defender for Cloud plans, role definitions, and management locks. Each is read on its own and has its own row under "What was read". A list that was not requested, was denied or failed is said to be so; it never appears as an empty table, a zero or a clean result.

The security and governance report then adds:

| Section | What it shows |
|---|---|
| Azure Advisor recommendations by category | Five tables: Cost, Security, Reliability (Azure calls it HighAvailability), Performance and Operational excellence. Shown whenever Advisor was read, with or without `-GovernanceDetail` |
| Azure Policy | Assignments with their scope, definition, enforcement and excluded scopes. Definitions and initiatives, with the number of policies in each initiative. Non-compliant states per assignment, and the non-compliant resources. Exemptions with their end date |
| Microsoft Defender for Cloud | The secure score per subscription with the numbers exactly as returned (current, maximum, the fraction, the weight), and "not returned" for a subscription or a number Azure did not return. The plans as they exist, with tier and sub-plan |
| Role definitions and access | Each assigned role: built-in or custom, whether it has wildcard actions or allows every action. The role assignments on each resource group and those inherited from its subscription and the management groups above. The access matrix: principal, scope and role, capped in the report, complete in the export |
| Management locks | Each lock, its scope and its level |

The same detail is shown per resource: the explorer and the details report gain "Access at or above this scope", "Policy state" and "Locks" for every resource, and the command line answers for a resource, a resource group or a subscription:

```bash
node bin/spartanatlas.mjs access <inventory.json> kv-prod-atlas       # a resource, by name or ID
node bin/spartanatlas.mjs access <inventory.json> rg-prod-data        # a resource group
node bin/spartanatlas.mjs access <inventory.json> <subscription name or ID>
node bin/spartanatlas.mjs access <inventory.json>                     # the access matrix
node bin/spartanatlas.mjs findings <inventory.json> --category reliability
```

How to read it:

- **Assigned is not effective.** A role assignment is shown as "assigned at or above this scope", with "inherited from" naming the resource group, subscription or management group it comes from. SpartanAtlas does not say that a principal has access: deny assignments, conditions on an assignment, group membership in Microsoft Entra ID and Privileged Identity Management activation are not read.
- **Exemption dates are measured from the inventory.** "Expired" and "expires within 30 days" compare the end date with the time the inventory was retrieved, not with today. An old inventory therefore shows the state as it was on that day.
- **A count of 0 non-compliant states** means none was reported for that assignment in this inventory. It does not mean that every resource was evaluated.
- **A plan is stated, never recommended.** The plans table shows what exists (Standard is the paid tier). SpartanAtlas does not suggest turning a plan on, and never turns one on.
- **No lock is not a finding.** Locks are listed where they exist; a resource without one is not flagged.
- **A score that was not returned is not zero.** A subscription with no secure score has "not returned" in every number.

Narrowing to a resource group, subscription, resource or tag keeps the assignments, exemptions and locks that are on, inside or above the selection.

## Security markers on the diagrams

`render` marks resources on the architecture diagrams, so exposure is visible where the resource is drawn:

| Marker | Meaning |
|---|---|
| ▲ in a solid pill, and a heavier resource name | A security finding reported by an Azure service (Defender for Cloud) |
| △ in a dashed pill | potential exposure: read from configuration, not a confirmed risk |

The letter in the pill is the highest severity among those findings: H high, M medium, L low, I informational. Reported and potential differ in shape and text, not only in colour. Each diagram carries a "Security markers on this map" card with this legend and an "Exposure on this diagram" list that names each marked resource, its findings, and links to its entry on the details page. Zoomed in, and in the passport, the resource also shows the marker in words, for example `▲ reported: high` or `△ potential: medium`. Unused resources, Advisor recommendations and policy states are not marked; they stay in the reports. A diagram with nothing to mark is unchanged. `--no-findings-on-diagram` leaves the markers out.

## What SpartanAtlas checks itself

See [Findings](intelligence.md#findings) for the list. Each check reads named fields only, points at the exact field in the inventory, and is worded as a possibility.

## What it never does

- Enable Defender for Cloud plans, policies, diagnostic settings or any paid service.
- Create, change or delete a resource, a role assignment or a policy.
- Connect to your resources, scan ports or test credentials.
- Send inventories, findings or usage data anywhere.
