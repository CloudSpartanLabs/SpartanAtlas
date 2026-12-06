# SpartanAtlas, Cloudockit and Azure Resource Inventory

A feature comparison for people choosing an Azure discovery and documentation tool. It states what each tool's own public material says, with the source beside each statement. It does not rank the tools.

- **Checked on 2026-12-05.** Every statement about Cloudockit, Azure Resource Inventory (ARI) and Lucidchart was read on that date from the public page listed under [Sources](#sources). Those products change; check the source before relying on a row.
- **Not tested.** Cloudockit and ARI were not installed or run for this page. Their columns repeat what their publishers document, not behaviour observed here.
- **Trademarks.** Cloudockit is a product and trademark of its owner (the site footer names Lansweeper Canada inc. [C1]). Azure Resource Inventory is a Microsoft open-source project, and Microsoft, Azure, Visio, Excel and Word are trademarks of the Microsoft group of companies. Lucidchart is a trademark of Lucid Software Inc. draw.io and diagrams.net belong to their owner. SpartanAtlas is not affiliated with, endorsed by or sponsored by any of them.
- **No code or assets used.** SpartanAtlas contains no code, text, templates, icons, diagrams or other assets from Cloudockit or ARI. Both were consulted only as public references for what such tools do.

## How to read the SpartanAtlas column

Every SpartanAtlas cell ends with one or two of these states.

| State | Meaning |
|---|---|
| Existing | In a published release (1.0.x) |
| Improved | In a published release and extended in the unreleased 1.1.0 line |
| Newly implemented | Added in the unreleased 1.1.0 line; not in a published release yet |
| Fully tested locally | Covered by the automated tests on fictional data and run by hand on the bundled samples ([acceptance checklist](acceptance-checklist.md)), on Linux. It says nothing about a real environment |
| Awaiting real-environment validation | Built and tested against fictional data or mocked Azure responses only. Not yet confirmed against a real tenant, or in the third-party program named |
| Externally blocked | Cannot be finished or confirmed from here: it depends on something outside the project, which the cell names |
| Future roadmap | Proposed in [the roadmap](roadmap.md); not built |

"Not available" means SpartanAtlas does not do this and the roadmap does not propose it; such a cell has no state. The 1.1.0 line is local development work: none of it has been through the project's macOS and Windows CI runners yet.

## Status of each product

| | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Publisher's stated status | Active. 1.0.1 is published; 1.1.0 is unreleased local work | The home page carries the notice "Cloudockit is reaching end of life. New sales and trials are no longer available." No end date is given on the page [C1]. The release notes list v25.2, dated September 2026, as the latest release [C11] | Active: version 3.6.16 in the module manifest [A12]; last push to the repository 2026-11-23 [A13] |
| Licence | PolyForm Shield 1.0.0, source-available, free to use (Existing) | Commercial, licensed per user [C27] | MIT [A9] |
| Clouds and platforms documented | Azure (Existing). AWS, Google Cloud, VMware, Hyper-V, Kubernetes, on-premises, Microsoft Entra ID and Microsoft 365: Future roadmap, Azure first | Azure, AWS, Google Cloud, Hyper-V, VMware [C1][C8] | Azure [A1] |
| Where it runs | Your computer: Linux, macOS, Windows (Existing). A Dockerfile to build your own image (Newly implemented; built and run on Linux only) | Hosted service, a Windows desktop application, or a container in your environment [C8] | PowerShell 7 on Windows, Linux, macOS and Azure Cloud Shell [A1] |
| Where your data goes | Stays on your computer; no upload, no telemetry (Existing) | Hosted version: data passes through the vendor's environment. Desktop and container: local data flow [C20] | Local files; with `-Automation`, to a storage account you name [A7] |

## Discovery

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Access needed | Reader (Existing). Optional parts need their own read roles and are opt-in: Cost Management Reader, Log Analytics Reader, directory read access (Newly implemented, Awaiting real-environment validation). No write role for anything | Reader for general documentation; several optional features are documented as needing more, for example Billing Reader for billing, Security Reader for Security Center data, Contributor on an App Service to read its settings for dependency detection, and a write role on an AKS cluster to read inside it [C21] | Read access to the resources [A1]; Security Reader or equivalent for Security Center data [A6] |
| Scopes | One resource group or one subscription (Existing). Several subscriptions, all visible subscriptions, a management group, and filters by tag, resource type and region (Newly implemented, Awaiting real-environment validation) | One or several subscriptions; filters by resource group and tag [C20][C28] | Tenant, subscription, resource group, management group, tag key and value [A8] |
| Sign-in | Interactive browser sign-in (Existing). Device code, managed identity, an existing session, service principal with certificate or secret (Newly implemented, Awaiting real-environment validation) | Microsoft Entra application for scheduled and API use [C15][C16]; a knowledge-base article covers managed identity [C29] | Interactive, device login, service principal with secret or certificate; managed identity when run in an Automation Account [A7][A8] |
| Azure Government and other sovereign clouds | Future roadmap. The code reads endpoint addresses from the signed-in cloud, but no run has confirmed it | Not found in the pages checked | `-AzureEnvironment` parameter [A8] |
| Resource types | Every resource Azure Resource Graph returns for the scope is inventoried with all its properties. 151 types are recognised by name, 133 have type-specific key facts and 93 have relationship mappings ([Azure coverage](azure-coverage.md)) (Improved, Fully tested locally) | "over 300 types of resources" and "more than 75 Azure workloads" stated [C7]; the Azure workload list is on [C9] | 96 type rows in the supported-types page, across 14 categories [A2] |
| Microsoft Entra ID content | Display names and kinds for principals on role assignments, opt-in (Newly implemented, Awaiting real-environment validation). Users, groups, applications, Conditional Access: Future roadmap | Entra ID and Conditional Access Policies are listed Azure workloads; needs extra permissions [C9][C21] | Not listed in the supported types [A2] |
| Inside a Kubernetes cluster (pods, services) | Future roadmap. Today the cluster is documented as an Azure resource only | Documented, with a write role on the cluster [C21][C26] | Not listed [A2] |
| Missing data and denied parts | Recorded per part and shown as not read, never as zero or "no findings" (Newly implemented, Fully tested locally; real denials: Awaiting real-environment validation) | Not found in the pages checked | Not found in the pages checked |

## Diagrams

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Interactive diagram per resource group | Existing | Diagram with one tab per resource group [C18] | Not listed; see the three diagram types below [A4] |
| Whole-estate diagram | Atlas overview diagram of the whole inventory, and an overview page in the draw.io and Visio exports (Newly implemented, Fully tested locally) | "Global" diagram with detailed and overview tabs [C18] | "Resources view": subscriptions with their resources [A4] |
| Network topology | Network topology page and report, and an atlas network diagram (Newly implemented, Fully tested locally). Effective routes and effective security rules are not read: Future roadmap | Network workloads and a sample virtual-network diagram [C9][C10] | Network topology diagram at subnet level; by default only peered networks, all with `-DiagramFullEnvironment` [A4][A11] |
| Management group and subscription hierarchy | Atlas hierarchy diagram from management groups to resource groups, with role assignments on each scope (Newly implemented, Fully tested locally) | "Resources Hierarchy" tab; can include permissions [C18] | "Organization view" from management groups to resource groups [A4] |
| By location, by resource type, by application | Atlas diagrams by region and by category, and application diagrams grouped by a tag value or a name pattern (Newly implemented, Fully tested locally) | One tab per location, per workload type, or per application defined by tags or names [C18][C28] | Not listed [A4] |
| Levels of detail | Compact layout for large groups (Existing). Overview, standard and full detail on atlas diagrams (Newly implemented, Fully tested locally) | Overview versus detailed tabs [C18]; "3 different levels" stated [C2] | Default versus `-DiagramFullEnvironment` [A4] |
| User-defined diagram layouts | A diagram template chooses diagram types, overlays, colours and limits; shapes can be dragged and the layout saved to a file (Newly implemented, Fully tested locally). No editor for nesting rules | "Tailored Diagrams": choose component types and nesting, save as templates [C13][C18] | Edit by hand in draw.io [A4] |
| Regenerate while keeping manual edits | A saved atlas layout is applied again on the next render; positions of resources that still exist are kept (Newly implemented, Fully tested locally). Edits made in draw.io or Visio files are not carried over: Not available | Documented for Visio files only [C18][C2] | Not listed |
| Finding markers on diagrams | Reported and potential findings marked on resources (Newly implemented, Fully tested locally) | Warning flags with detail in shape data [C14][C18] | Not listed |
| Change markers on diagrams | Added, removed and modified resources marked on atlas diagrams with `--compare` (Newly implemented, Fully tested locally) | Change flags, with Track Changes [C18] | Not listed |
| Every link labelled with the field that states it | Existing | Not found in the pages checked | Not found in the pages checked |
| 3D diagrams | Not available | Listed on product pages [C7]; the v25.1 release notes say 3D diagrams were removed [C11] | Not listed |

## Diagram and document formats

| Format | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| HTML, offline | Existing | HTML documents [C3]; Markdown and HTML renderers added in v25.1 [C11] | Not listed |
| PDF | Existing (printed by a local browser). No password protection | PDF documents and PDF diagrams; password-protected PDF in two of three versions [C3][C20] | Not listed |
| draw.io (`.drawio`) | Newly implemented, Awaiting real-environment validation: XML and layout are checked by tests; opening it in draw.io is a step of the acceptance checklist and was not done during development | Native draw.io XML, or a draw.io file converted from Visio [C18] | draw.io XML; three files [A1][A4] |
| Visio (`.vsdx`) | Newly implemented, Awaiting real-environment validation: the package is checked by tests and opens in LibreOffice Draw; it has not been opened in Microsoft Visio | Yes; the format with the fullest feature set in the vendor's table [C18] | An older Visio script is kept under "LegacyFunctions" in the repository [A10]; not in the current documentation |
| Lucidchart | No direct integration. Lucid documents importing `.drawio`, `.xml` exported from draw.io, and `.vsdx` files [L1]; importing a SpartanAtlas file into Lucidchart has not been tried: Awaiting real-environment validation | Creates Lucidchart diagrams through the user's Lucid OAuth client; not available for scheduled runs [C22] | Not listed |
| SVG, PNG | One picture per diagram page; PNG needs a local browser (Newly implemented, Fully tested locally) | PNG icons can replace vector shapes in large diagrams [C18]; image export not found | Through draw.io's own export [A4] |
| Word (`.docx`) | Newly implemented, Awaiting real-environment validation: the package is checked by tests and opens in LibreOffice Writer; it has not been opened in Microsoft Word | Yes [C3] | Not listed |
| Excel (`.xlsx`) | Newly implemented, Awaiting real-environment validation: the package and its XML are checked by tests; it has not been opened in Microsoft Excel | Asset export with a tab per component type and a warnings tab; "high-level" reports over time [C6][C24] | The main output: an overview sheet, a sheet per resource type, charts [A3] |
| CSV | Newly implemented, Fully tested locally | CSV of the rule catalogue [C14]; asset CSV not found | Not listed |
| JSON | Inventory and graph files with published formats (Existing). A JSON export of the graph and tables with a schema (Newly implemented, Fully tested locally) | Normalised JSON of objects, links and metadata [C6][C23] | Not listed as an output |

## Documents and reports

| Content | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Per-resource technical detail | Details report (Existing) | Component and application sections [C3] | One worksheet per resource type [A3] |
| Executive summary | Newly implemented, Fully tested locally | Yes [C3] | Overview sheet with counts and charts [A3] |
| Security and governance report | Newly implemented, Fully tested locally on fictional data; the Azure data behind it: Awaiting real-environment validation | "Compliance" section with rule results [C3] | Advisor, Policy and SecurityCenter sheets [A5][A6][A14] |
| IT audit evidence with file hash and source field per statement | Newly implemented, Fully tested locally. It is evidence of what was read, not a compliance certification | "Audit" reports described as encrypted PDF files [C5] | Not listed |
| Network report | Newly implemented, Fully tested locally | Network workload sections [C9] | Network sheets and diagram [A2][A4] |
| Change report | Newly implemented, Fully tested locally | "Changes" document [C3] | Not listed |
| Cost report | Newly implemented, Fully tested locally on fictional data; reading cost from Azure: Awaiting real-environment validation | "Billing" document and section [C3] | Cost columns with `-IncludeCosts` [A8] |
| Choose sections and their order | `document`: nine audience profiles over twenty sections, a section list, exclusions, and JSON templates (Newly implemented, Fully tested locally). No splitting of a document by tag | "Tailored Documents": select and order sections, split by tag, workload or resource group [C19] | Not listed; `-Lite` and skip switches [A8] |
| Own logo, cover and styles | Organisation name, logo, accent colour and classification label on reports and documents (Newly implemented, Fully tested locally). No Word template as a style source | Word document supplying cover, colours and styles [C19] | Not listed |
| Wording that separates reported, potential and inferred | Newly implemented, Fully tested locally | Not found in the pages checked | Not found in the pages checked |

## Dependencies and analysis

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Links read from resource fields | Existing; across resource groups and subscriptions, and from more configuration fields (Improved, Fully tested locally) | "Native" dependencies read from properties [C2] | Network relationships in the diagrams [A4] |
| Links read from application settings and connection strings | Not available. Reading application settings needs more than Reader, and SpartanAtlas does not ask for it | "Configured" dependencies; needs Contributor on the App Service [C2][C21] | Not listed |
| Links from monitoring data | Targets that Application Insights recorded calls to, read from Log Analytics, opt-in (Newly implemented, Awaiting real-environment validation). The calling application is not yet the origin of the link: Future roadmap | "Advanced" detection using Application Insights [C2][C26] | Not listed |
| Dependency and possible-impact tracing | Newly implemented, Fully tested locally | Not found in the pages checked | Not listed |
| Offline explorer with search and filters | Newly implemented, Fully tested locally | Not found in the pages checked | Excel filtering [A3] |

## Change tracking

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Compare two points in time | `diff` of two inventory files, with partial and narrowed inventories reported as not compared (Newly implemented, Fully tested locally) | Compare a scan with a saved snapshot [C12][C20] | Suggested practice: keep dated reports [A3] |
| Managed snapshot store with retention | Local snapshot store with integrity check, export, import and a prune command that deletes only on request (Newly implemented, Fully tested locally) | Snapshot saved to the user's cloud storage [C12] | Not listed |
| Trend over several snapshots | Snapshot timeline and history page; monthly cost history when discovery read it (Newly implemented, Fully tested locally). Change counts per snapshot on the timeline: Future roadmap | "High-level" Excel reports showing change over periods; needs Track Changes and a schedule [C24] | Not listed |

## Findings, security and governance

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Azure Advisor recommendations | Newly implemented, Awaiting real-environment validation | Via Security Center and Advisor permissions [C21] | Advisor sheet, on by default [A5]; AdvisorScore and Reservation Advisor sheets [A14] |
| Azure Policy | Non-compliance, and with `-GovernanceDetail` assignments, definitions and exemptions (Newly implemented, Awaiting real-environment validation) | "Policies" workload [C9] | Policy sheet, on by default [A8][A14] |
| Microsoft Defender for Cloud | Assessments, and with `-GovernanceDetail` secure score and plans (Newly implemented, Awaiting real-environment validation). Alerts and regulatory compliance status are not read | Rules extracted from Azure Security Center [C14] | With `-SecurityCenter`: recommendations; the documentation also names alerts and regulatory compliance status [A6] |
| Role assignments | Role assignments, and with `-GovernanceDetail` role definitions and locks; shown as assigned, not effective (Newly implemented, Awaiting real-environment validation) | "Role Assignments" and "Custom Role Definitions" workloads [C9] | Not listed in the supported types [A2] |
| Built-in configuration checks | Exposure, unused resources, broad roles; labelled potential (Newly implemented, Fully tested locally) | Built-in rules [C14] | Not listed as checks; data columns only |
| User-defined rules | A JSON rule file: conditions on type, tags and properties, combined with `allOf`, `anyOf` and `not`; results are labelled as your own rules (Newly implemented, Fully tested locally). No rule editor | Rule editor with AND/OR and nested groups; import and export as JSON; custom standards [C14][C20] | Not listed |
| Framework-named content | Not available. SpartanAtlas makes no certification or compliance claims | Rules described with names such as HIPAA and PCI [C5] | FedRAMP and StateRAMP inventory workbook functions in the repository [A10][A15] |
| Quota usage | Future roadmap | Not found in the pages checked | "Quota Usage" sheet [A14] |
| Service health, support tickets | Not available | Not found in the pages checked | "Outages" and "Support Tickets" sheets [A14] |

## Cost

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Cost by subscription, group, resource | Actual cost per resource, service, group, subscription and tag, per currency, opt-in (Newly implemented, Awaiting real-environment validation) | High-level and per-component billing; grouping by a tag [C3][C17] | Subscription cost detail with `-IncludeCosts`, needs Az.CostManagement [A8] |
| Cost trend | Monthly totals for up to the months asked for with `-CostHistoryMonths` (Newly implemented, Awaiting real-environment validation). Forecasts and budgets: Future roadmap | Stated in the billing description [C3][C24] | Not listed |
| Reservation and savings recommendations | Through Advisor findings, and potential savings from unused resources that have a cost (Newly implemented, Awaiting real-environment validation). Reservation coverage: Future roadmap | "Reservations" workload [C9] | "Reservation Advisor" sheet [A14] |

## Automation

| Capability | SpartanAtlas | Cloudockit | ARI |
|---|---|---|---|
| Scheduled runs | `run` for your own cron, systemd timer or Task Scheduler; `schedule print` prints the entries and installs nothing (Newly implemented, Fully tested locally; the printed entries were never installed: Awaiting real-environment validation) | Built-in scheduler in the desktop and container versions [C16][C20] | Azure Automation runbook; GitHub Actions and Azure DevOps guides [A7] |
| API | Local, read-only REST API with a bearer token, on this computer only unless you say otherwise, off by default (Newly implemented, Fully tested locally). It cannot start a discovery | REST API to start a generation and test credentials; call limits by licence in the hosted version [C15] | PowerShell cmdlets [A12] |
| Container image | A Dockerfile to build the image yourself (Newly implemented; built and run on Linux x86-64). No published image: Externally blocked while the work is local only | Yes [C8] | Not listed |
| Delivery of outputs | Local folder only (Existing). Uploading or e-mailing: Not available | E-mail, vendor storage, customer storage, SharePoint, OneDrive, GitHub, Azure DevOps, callback URL and others [C25][C20] | Local folder, or a storage container in automation mode [A7] |

## Lucidchart import, as documented by Lucid

SpartanAtlas does not connect to Lucidchart. These are Lucid's own statements about files it imports, checked 2026-12-05:

| File | What Lucid documents | Source |
|---|---|---|
| Visio | `.vsdx` from Visio 2013 or later, `.vsd` from Visio 2007 or later, `.vdx` from Visio 2003 or later. Lucid notes that `.vsdx` tends to import with greater fidelity | [L1] |
| draw.io | `.drawio` or `.xml`, which "must have been exported from Draw.io"; `.xml` from other tools is not accepted. The troubleshooting article lists compressed and uncompressed `.xml` | [L1][L2] |
| Size limit | 100 MB per imported file | [L2] |
| CSV, Excel | Not a diagram import. CSV and Excel (`.xlsx`) can be linked as data sets to shapes; 3 MB limit for uploaded Excel and CSV files | [L3] |
| Images | `.jpeg` and `.png` are rebuilt into shapes by Lucid's AI feature; not available on FedRAMP accounts | [L1] |
| PDF | Importing a PDF as an editable diagram is not supported | [L1] |

Lucid states that anyone can import, and that editing an imported diagram needs a paid plan [L1]. Whether a file written by SpartanAtlas imports correctly has not been confirmed.

## Sources

All read on 2026-12-05.

**Cloudockit** (cloudockit.com)

- [C1] Home page: <https://www.cloudockit.com/>
- [C2] Editable diagrams: <https://www.cloudockit.com/automated-editable-diagrams/>
- [C3] Technical documentation: <https://www.cloudockit.com/autogenerated-technical-documentation/>
- [C4] Scheduling and API: <https://www.cloudockit.com/schedule-diagram-document-generation/>
- [C5] Audit, compliance and security reports: <https://www.cloudockit.com/azure-aws-gcp-monitoring/>
- [C6] Asset normalization: <https://www.cloudockit.com/cloud-asset-normalization/>
- [C7] Cloudockit for Azure: <https://www.cloudockit.com/cloud-azure/>
- [C8] Versions: <https://www.cloudockit.com/versions/>
- [C9] Workloads: <https://www.cloudockit.com/workloads/>
- [C10] Samples: <https://www.cloudockit.com/samples/>
- [C11] Release notes: <https://www.cloudockit.com/cloudockit-release-notes/>
- [C12] Track Changes: <https://www.cloudockit.com/knowledge-base/track-changes/>
- [C13] Tailored Diagrams basics: <https://www.cloudockit.com/knowledge-base/tailored-diagrams/>
- [C14] Compliance Rules: <https://www.cloudockit.com/knowledge-base/compliance-rules/>
- [C15] Cloudockit API: <https://www.cloudockit.com/knowledge-base/cloudockit-api/>
- [C16] Schedule documents and diagrams generation: <https://www.cloudockit.com/knowledge-base/schedule-document-diagrams-generation/>
- [C17] Retrieve billing information: <https://www.cloudockit.com/knowledge-base/retrieve-billing-information/>
- [C18] How to best use Cloudockit diagrams: <https://www.cloudockit.com/knowledge-base/how-to-best-use-cloudockit-diagrams/>
- [C19] Generate documentation using your own template: <https://www.cloudockit.com/knowledge-base/createtemplate/>
- [C20] Supported features across versions: <https://www.cloudockit.com/knowledge-base/version-comparisons/>
- [C21] Permissions needed: <https://www.cloudockit.com/knowledge-base/which-permissions-are-needed-to-generate-documentation-with-cloudockit/>
- [C22] Lucidchart access configuration: <https://www.cloudockit.com/knowledge-base/lucidchart-access-configuration/>
- [C23] JSON file format description: <https://www.cloudockit.com/knowledge-base/cloudockit-json-file-format-description/>
- [C24] How to configure Excel reports: <https://www.cloudockit.com/knowledge-base/how-to-configure-high-level-powerpoint-excel-reports/>
- [C25] Choosing your drop-off location: <https://www.cloudockit.com/knowledge-base/choosing-your-drop-off-location/>
- [C26] Document generation hints: <https://www.cloudockit.com/knowledge-base/document-generation-hints/>
- [C27] FAQ: <https://www.cloudockit.com/knowledge-base/faq/>
- [C28] Organize and filter your documents: <https://www.cloudockit.com/knowledge-base/organize-and-filter-your-documents/>
- [C29] Setting up managed identity authentication (title only; article not reviewed): <https://www.cloudockit.com/knowledge-base/setting-up-managed-identity-authentication/>

**Azure Resource Inventory** (github.com/microsoft/ARI, branch `main`)

- [A1] README: <https://github.com/microsoft/ARI/blob/main/README.md>
- [A2] Supported resource types: <https://github.com/microsoft/ARI/blob/main/docs/advanced/resource-types.md>
- [A3] Excel reports: <https://github.com/microsoft/ARI/blob/main/docs/features/excel-reports.md>
- [A4] Network diagrams: <https://github.com/microsoft/ARI/blob/main/docs/features/network-diagrams.md>
- [A5] Azure Advisor: <https://github.com/microsoft/ARI/blob/main/docs/features/azure-advisor.md>
- [A6] Security Center: <https://github.com/microsoft/ARI/blob/main/docs/features/security-center.md>
- [A7] Automation: <https://github.com/microsoft/ARI/blob/main/docs/advanced/automation.md>
- [A8] Parameters: <https://github.com/microsoft/ARI/blob/main/docs/user-guide/parameters.md>
- [A9] Licence: <https://github.com/microsoft/ARI/blob/main/LICENSE>
- [A10] Repository file list: <https://github.com/microsoft/ARI/tree/main/Modules>
- [A11] `Invoke-ARI` parameter help: <https://github.com/microsoft/ARI/blob/main/Modules/Public/PublicFunctions/Invoke-ARI.ps1>
- [A12] Module manifest: <https://github.com/microsoft/ARI/blob/main/AzureResourceInventory.psd1>
- [A13] Repository page: <https://github.com/microsoft/ARI>
- [A14] Worksheet names in the reporting and API modules: <https://github.com/microsoft/ARI/tree/main/Modules/Private/3.ReportingFunctions> and <https://github.com/microsoft/ARI/tree/main/Modules/Public/InventoryModules/APIs>
- [A15] `Invoke-AzureRAMPInventory`: <https://github.com/microsoft/ARI/blob/main/Modules/Public/PublicFunctions/Invoke-AzureRAMPInventory.ps1>

**Lucid** (help.lucid.co)

- [L1] Import files into Lucidchart (page dated 2026-11-04): <https://help.lucid.co/hc/en-us/articles/16389149809428>
- [L2] Troubleshooting: Import diagrams into Lucidchart (page dated 2026-10-29): <https://help.lucid.co/hc/en-us/articles/21381214243604>
- [L3] Link data to a Lucidchart document (page dated 2026-10-22): <https://help.lucid.co/hc/en-us/articles/16493391394068-Link-data-to-a-Lucidchart-document>

"Not found in the pages checked" means the capability was not mentioned on the pages listed above. It does not mean the product lacks it.
