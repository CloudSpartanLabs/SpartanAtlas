# Authentication and permissions

Only discovery signs in. Every other command reads the inventory file and needs no account. This page says how to sign in, the smallest role each discovery option needs, and what a refusal looks like. The full detail of each option is in [Azure discovery](azure-discovery.md).

> None of the sign-in ways or roles below, except the browser sign-in and Reader on one subscription, has been run against a real tenant. They were built from Microsoft's documentation and tested with Azure mocked. The [acceptance checklist](acceptance-checklist.md#part-2-live-checks-with-your-own-azure-sign-in) has a check for each.

## Five ways to sign in

`npm run signin` runs `discovery/azure/Connect-SpartanAtlasAzure.ps1`. Use one way at a time; giving two stops with "choose one way to sign in" before any sign-in.

| Way | Command | Prompts | Stores a secret | Use it when |
|---|---|---|---|---|
| Browser (default) | `npm run signin` | Yes | No | You are at your own computer. On Windows the Windows sign-in window opens; on macOS and a Linux desktop, a browser tab |
| Device code | `npm run signin -- -DeviceCode` | Yes: a code to enter at `https://microsoft.com/devicelogin` on any device | No | The computer has no browser (SSH, a container). Chosen automatically over SSH and on Linux without a display. Some organizations block this flow with Conditional Access |
| Managed identity | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentity [-ManagedIdentityClientId <client-id>] [-SubscriptionId <id>]` | No | No | Discovery runs on an Azure resource that has a managed identity (a virtual machine, Azure Automation, Container Apps). Without the client ID the system-assigned identity is used. It works nowhere else |
| Existing session | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -UseExistingSession [-SubscriptionId <id>]` | No | No | This PowerShell is already signed in (`Connect-AzAccount`, or a pipeline step). Nothing is signed in; the script checks that a session exists |
| Service principal | `pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <app-id> -Tenant <tenant> -CertificateThumbprint <thumbprint>` | No | A certificate in your store, or a client secret in `SPARTANATLAS_CLIENT_SECRET` | Unattended runs outside Azure. Prefer the certificate ([details](azure-discovery.md#service-principal-sign-in)) |

Add `-Tenant <tenant-id-or-domain>` to the browser or device code sign-in when your account belongs to more than one directory.

What is true for every way:

- Your password and multifactor prompts are handled by Microsoft's sign-in page. SpartanAtlas never sees them.
- A client secret is never a parameter. It is read only from `SPARTANATLAS_CLIENT_SECRET`, never printed or written, and removed from the script's process after use.
- Az PowerShell keeps the session in its own store so that `npm run discover` can use it. `Disconnect-AzAccount` removes it.
- The managed identity, existing session and service principal ways print the subscription name only, never the account, client ID or tenant.
- For an unattended run inside Azure prefer a managed identity; outside Azure, a service principal with a certificate ([Automation](automation.md#signing-in-without-a-person)).

`npm run doctor` says whether a sign-in is saved, without printing who.

## The smallest role for each option

Assign roles on the scope that is read: the resource group, the subscriptions or the management group. **Nothing needs a write permission. Do not grant Contributor or Owner for SpartanAtlas.**

| Discovery option | Reads | Smallest role | Where |
|---|---|---|---|
| (none) | Resources, resource groups, subscriptions, management groups | **Reader** | The scope. For a management group, Reader on it (Management Group Reader also works) |
| `-Tag`, `-ResourceType`, `-Location` | A narrower set of the same | Reader | The scope |
| `-Governance` | Advisor recommendations, policy states, Defender for Cloud assessments, role assignments | Reader. Defender for Cloud data is also readable with **Security Reader** | The scope |
| `-GovernanceDetail` | Policy assignments, definitions and exemptions, secure score, Defender plans, role definitions, management locks | Reader (Security Reader also accepted for the Defender parts) | The scope |
| `-ResourceDetail` | Child and instance records from seven more Resource Graph tables | Reader | The scope |
| `-Cost`, `-CostHistoryMonths` | Cost per resource and service; monthly totals | **Cost Management Reader**. With an Enterprise Agreement the enrollment must also have "AO view charges" on. Microsoft's role table also lists Reader as able to read cost; whether Reader alone is enough has not been confirmed here | Each subscription; with `-ResourceGroupId`, that resource group |
| `-RuntimeDependencies` | Which targets Application Insights recorded calls to | **Log Analytics Reader** (the action `Microsoft.OperationalInsights/workspaces/query/read`) | Each Log Analytics workspace in scope |
| `-PrincipalNames` (with `-Governance`) | Display name and kind of the principals in role assignments | Directory read access: Microsoft Graph **`Directory.Read.All`**. A member user can usually read names; a guest or a service principal often needs a directory role such as **Directory Readers** | Microsoft Entra ID, not Azure Resource Manager |

The three options that need more than Reader (`-Cost`, `-RuntimeDependencies`, `-PrincipalNames`) are off unless you ask for them.

## What a refusal looks like

Discovery does not stop when one part is refused. The part is recorded in the inventory under `sections.<name>` with a status and a message, the rest is read, and the file is written with `"complete": false`.

| What was refused | Console | In the inventory | In reports |
|---|---|---|---|
| Every resource (no Reader anywhere in scope) | `SpartanAtlas: Azure denied read access to ... Ask for the Reader role`. No file is written | | |
| Some resources | Nothing: Azure Resource Graph leaves out what the account cannot read and reports no error. Discovery warns only when the result is empty | Fewer resources than the portal shows | An inventory is evidence of what was visible to that account at that time |
| A governance part (Advisor, Policy, Defender, role assignments) | `<Part>: denied. ...` naming Reader, and the warning `this inventory is incomplete` | `sections.<part>.status` is `denied` | "Not read: access denied" in the "What was read" table. Never "no findings" |
| Defender for Cloud returns nothing | `Defender for Cloud (unhealthy): unavailable. ...` | `unavailable` | "Not available". SpartanAtlas never turns a plan on |
| Cost (401, 403, `AuthorizationFailed`, `RBACAccessDenied`) | `Cost rows (resource and service): denied. ...` asking for Cost Management Reader | `sections.cost.status` is `denied` | The cost report says cost was not read and shows no amounts. Never zero |
| Cost, Enterprise Agreement without view charges | `denied`, with the "view charges" message | `denied` | As above |
| Cost, an offer Cost Management does not cover | `unavailable` | `unavailable` | "Not available" |
| Cost for some subscriptions only | The status of what failed, with "Cost was read for N of M subscriptions" | A failure status with a `count` | "Partly read", listing what was read |
| Principal names (Graph 401 or 403) | `Principal names: denied. ...` naming directory read access | `sections.principals.status` is `denied` | Role assignments show object IDs; the "What was read" table says why |
| Microsoft Graph cannot be reached | `Principal names: unavailable. ...` | `unavailable` | As above |
| Runtime dependencies (no Log Analytics Reader) | `Runtime dependencies ...: denied. ...` | `sections.runtime.status` is `denied` | The dependency section says the data was not read |
| No Log Analytics workspace in scope | `unavailable. No Log Analytics workspace is among the resources that were read` | `unavailable` | As above |
| Management locks for some subscriptions | `Locks: denied. ...` with "Locks were read for N of M subscriptions" | `denied` with a `count` | "Partly read" |
| One `-ResourceDetail` table | The table and the reason, and "n of 7 tables were read" | `sections.resourceDetail` names the table; `complete` is false | Child records of that table are "not compared" in a comparison, never "removed" |

Sign-in failures:

| Situation | Message |
|---|---|
| No saved session when discovery starts | `SpartanAtlas: no Azure session. Run npm run signin` |
| Session expired | `SpartanAtlas: the Azure session is missing or expired` |
| Signed in, but the account sees no enabled subscription | `SpartanAtlas: signed in as ..., but this account cannot see any enabled subscription` |
| Service principal or managed identity sign-in fails | Microsoft's `AADSTS` code only. The message leaves out the application and tenant on purpose; look the code up in Microsoft's documentation |
| Managed identity used outside Azure | `managed identity sign-in failed. ... Check that this resource has a system-assigned identity turned on` |
| `-UseExistingSession` without a session | `-UseExistingSession found no Azure session` |
| Device code blocked by Conditional Access | Microsoft's sign-in page refuses; use another way |

Permission errors do not repeat the account or object ID that Azure includes in its own message.

## Sovereign clouds

Azure Government and Azure operated by 21Vianet are not tested. The code takes the Microsoft Graph and Log Analytics addresses from Az's environment data for the signed-in cloud, but no run has confirmed it ([roadmap](roadmap.md)).
