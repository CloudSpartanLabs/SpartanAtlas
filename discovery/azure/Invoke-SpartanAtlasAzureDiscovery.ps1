#Requires -Version 7.4
<#
.SYNOPSIS
Read-only Azure discovery for SpartanAtlas.

.DESCRIPTION
Exports the resources in one subscription (optionally one resource group) from
Azure Resource Graph to a local JSON inventory. Render it with:
    node bin/spartanatlas.mjs render <OutFile>

It reads only what is selected: the subscription chosen at sign-in, or the
subscriptions given with -SubscriptionId, or every subscription under
-ManagementGroupId. Every subscription the account can see is read only when
-AllSubscriptions is given. -Tag narrows the read to resources carrying those tags.
-ResourceType and -Location narrow it to those resource types and regions.
-Profile reads these options from a JSON file.
Management groups, subscriptions and resource groups are always read as well.
-Governance adds Advisor recommendations, policy compliance, Defender for Cloud
assessments and role assignments; a part that Azure refuses or does not offer is
noted in the inventory ("sections") and the rest is still written.
-PrincipalNames, with -Governance, adds the display names of the users, groups and
applications in the role assignments, read from Microsoft Graph. Names of people are
personal data, so this is off unless you ask; only the object ID, display name and
kind are kept. It needs permission to read the directory.
-Cost adds the actual cost of each resource for -CostPeriod (default LastMonth, the
last full calendar month), read from Cost Management one subscription at a time. It
needs the Cost Management Reader role on each subscription.

Resources and governance are read through Azure Resource Graph. Cost is read with the
Cost Management query API and principal names with Microsoft Graph getByIds; both are
POST requests that only read. Nothing is written to Azure and no service is turned on.

Requires an Az session with Reader on the scope. Sign in first with npm run signin
(Connect-SpartanAtlasAzure.ps1), which also selects the subscription; or pass
-SubscriptionId after Connect-AzAccount.
Contacts Microsoft Entra ID (sign-in, done by Connect-AzAccount) and Azure Resource
Manager (management.azure.com) only, and Microsoft Graph (graph.microsoft.com) only
with -PrincipalNames. Disables Az PowerShell data collection for this process.

.EXAMPLE
pwsh ./discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1
Reads every resource group in the subscription selected at sign-in and writes
inventories/<subscription>-<date>.json.

.EXAMPLE
pwsh ./discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus
Reads one resource group only. Give its fully qualified resource ID (Azure portal:
the resource group's Properties, Resource ID); the subscription comes from the ID.

.EXAMPLE
pwsh ./discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -SubscriptionId <guid> -OutFile inventories/sub.json
Reads every resource group in another subscription without signing in again.

.EXAMPLE
npm run discover -- -SubscriptionId <guid>,<guid>
Reads several subscriptions into inventories/<n>-subscriptions-<date>.json.

.EXAMPLE
npm run discover -- -AllSubscriptions -Governance
Reads every enabled subscription the signed-in account can see, with Advisor,
policy, Defender for Cloud and role assignments.

.EXAMPLE
npm run discover -- -GovernanceDetail
Everything -Governance reads, and also policy assignments, the definitions they use,
exemptions, the secure score, Defender for Cloud plans, role definitions and locks.

.EXAMPLE
npm run discover -- -Governance -PrincipalNames
Also reads the display names of the principals in the role assignments.

.EXAMPLE
npm run discover -- -Cost
Also reads what each resource cost in the last full calendar month.

.EXAMPLE
npm run discover -- -AllSubscriptions -Cost -CostPeriod MonthToDate
Cost so far this month, for every subscription the account can see. Other periods:
LastMonth (default) and Last30Days (the 30 full days that ended yesterday, UTC).

.EXAMPLE
npm run discover -- -Cost -CostType Amortized -CostHistoryMonths 6
Amortized cost for last month, and each subscription's total for the six full
months before this one.

.EXAMPLE
npm run discover -- -ManagementGroupId mg-atlas-platform
Reads every subscription under one management group.

.EXAMPLE
npm run discover -- -Tag env=prod,owner=team-a
Reads only resources that carry both tags. "name=" (no value) means the tag exists
with any value. Tag names are matched exactly as written; values ignore letter case.

.EXAMPLE
npm run discover -- -ResourceType Microsoft.Compute/virtualMachines,Microsoft.Network/virtualNetworks -Location westus2
Reads only virtual machines and virtual networks in one region.

.EXAMPLE
npm run discover -- -Profile profiles/production.json -Cost
Reads the options in a JSON file, then adds -Cost. An option given on the command
line wins over the same option in the file.

.EXAMPLE
npm run discover -- -Full
Reads every resource group, then writes a PDF report of every resource with all of
its properties (secret values removed) to out/reports/.

.EXAMPLE
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus -Full
The same report for one resource group.
#>
[CmdletBinding()]
param(
    # One or more subscription IDs (GUIDs). Several: separate them with commas.
    [string[]] $SubscriptionId,
    # Every enabled subscription the signed-in account can see. Never the default.
    [switch] $AllSubscriptions,
    # Every subscription under this management group (its short ID).
    [string] $ManagementGroupId,
    # One resource group, as its fully qualified ID:
    # /subscriptions/{subscriptionId}/resourceGroups/<name>
    [string] $ResourceGroupId,
    # Replaced by -ResourceGroupId; kept only to explain the change.
    [string] $ResourceGroupName,
    # Only resources with these tags, as name=value. Several: separate them with commas.
    [string[]] $Tag,
    # Only resources of these types, for example Microsoft.Compute/virtualMachines.
    # Several: separate them with commas. Any type is accepted.
    [string[]] $ResourceType,
    # Only resources in these regions, by short name, for example westus2. Several:
    # separate them with commas.
    [string[]] $Location,
    # A JSON file holding any of these options, so a selection can be run again:
    # { "ManagementGroupId": "mg-platform", "Governance": true, "Tag": ["env=prod"] }.
    # Options given on the command line win over the file. A profile never holds
    # credentials or sign-in details.
    [Alias('Profile')] [string] $ProfilePath,
    # Do not show progress while reading.
    [switch] $NoProgress,
    # Also read Advisor, policy compliance, Defender for Cloud and role assignments.
    [switch] $Governance,
    # Everything -Governance reads, and also: policy assignments, the definitions and
    # initiatives they use, exemptions, the Defender for Cloud secure score and plans,
    # the role definitions in use, and management locks. Read-only.
    [switch] $GovernanceDetail,
    # With -Governance: also read the display names of the principals in the role
    # assignments from Microsoft Graph. Names of people are personal data; off by default.
    [switch] $PrincipalNames,
    # Also read the actual cost of each resource from Cost Management (read-only).
    [switch] $Cost,
    # The period for -Cost: LastMonth (the last full calendar month), MonthToDate or
    # Last30Days (the 30 full days that ended yesterday). Days are counted in UTC.
    [ValidateSet('LastMonth', 'MonthToDate', 'Last30Days')] [string] $CostPeriod = 'LastMonth',
    # For -Cost: Actual (default), or Amortized, which spreads reservations and
    # savings plans over the time they cover.
    [ValidateSet('Actual', 'Amortized')] [string] $CostType = 'Actual',
    # For -Cost: also read each subscription's total for this many full calendar
    # months before the current one (0 to 12), for a trend. One small query per
    # subscription and month.
    [ValidateRange(0, 12)] [int] $CostHistoryMonths = 0,
    # Also read the child and instance records that Azure keeps in other Resource Graph
    # tables and add them to the resources: virtual machine scale set instances, DNS
    # record sets, backup and replication items, firewall policy rule collection
    # groups, App Service site configuration, Kubernetes extensions, Azure Virtual
    # Desktop session hosts. Reader is enough. Off by default.
    [switch] $ResourceDetail,
    # Also read which targets your applications called, from the Application Insights
    # data in the Log Analytics workspaces that are read: for each application, target
    # and kind of dependency, how many calls. Counts and names only; no URL, no SQL
    # text. Needs the Log Analytics Reader role on the workspaces. Off by default.
    [switch] $RuntimeDependencies,
    # With -RuntimeDependencies: how many days back to look (1 to 30).
    [ValidateRange(1, 30)] [int] $RuntimeDependencyDays = 1,
    [string] $OutFile,
    [switch] $Force,
    # Also write a details report (PDF and HTML) of every resource read: key facts,
    # links and all properties, with secret values removed.
    [switch] $Full
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Discovery uses the saved Az session and never needs the sign-in secret: drop it so
# that nothing this script starts (Node, the browser that prints the PDF) inherits it.
Remove-Item Env:SPARTANATLAS_CLIENT_SECRET -ErrorAction SilentlyContinue

# Tested with Az.Accounts 5.5.5 and Az.ResourceGraph 1.3.0 on PowerShell 7.6.10 (see docs/azure-discovery.md).
Import-Module (Join-Path $PSScriptRoot 'SpartanAtlas.AzureDiscovery.psm1') -Force
# Installs Az.Accounts and Az.ResourceGraph for this user first if they are missing (asks).
Initialize-SpartanAtlasAzModule -Module @{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }, @{ Name = 'Az.ResourceGraph'; MinimumVersion = '1.0.0' }

# Keep this run's telemetry off without changing the user's saved Az configuration.
try { Update-AzConfig -EnableDataCollection $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Warning 'SpartanAtlas: could not turn off Az PowerShell data collection for this run. To turn it off yourself: Update-AzConfig -EnableDataCollection $false' }
# The Az 5 sign-in broker (WAM) needs a native library that Az.Accounts does not ship
# for Linux and macOS, so token refresh can fail there with "Unable to load shared
# library 'msalruntime'". Turn it off on those systems only, matching npm run signin;
# on Windows the broker stays on (Microsoft's default).
if (-not $IsWindows) {
    try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Verbose "Could not turn off the sign-in broker: $_" }
}

# A profile fills in the options that were not given on the command line.
if ($ProfilePath) {
    $profileOptions = Read-SpartanAtlasDiscoveryProfile -Path $ProfilePath -Allowed @{
        SubscriptionId = 'list'; AllSubscriptions = 'switch'; ManagementGroupId = 'text'; ResourceGroupId = 'text'; Tag = 'list'; ResourceType = 'list'; Location = 'list'
        Governance = 'switch'; GovernanceDetail = 'switch'; PrincipalNames = 'switch'; Cost = 'switch'; CostPeriod = 'text'; CostType = 'text'; CostHistoryMonths = 'number'; ResourceDetail = 'switch'; RuntimeDependencies = 'switch'; RuntimeDependencyDays = 'number'
        OutFile = 'text'; Full = 'switch'; NoProgress = 'switch'
    }
    # A profile is a file someone else may have written. It may choose what is read, but
    # it may not make discovery replace a file, nor write outside the current folder:
    # those two are for the person at the command line to decide.
    if ($profileOptions.Contains('OutFile') -and -not $PSBoundParameters.ContainsKey('OutFile')) {
        $profileOut = "$($profileOptions['OutFile'])"
        $here = [System.IO.Path]::TrimEndingDirectorySeparator($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath('.'))
        $inside = $false
        if ($profileOut.Trim() -and -not [System.IO.Path]::IsPathRooted($profileOut) -and $profileOut -notmatch '^\s*~' -and $profileOut -notmatch '^[A-Za-z0-9]+:' -and @($profileOut -split '[\\/]' | Where-Object { $_ -eq '..' }).Count -eq 0) {
            $target = [System.IO.Path]::GetFullPath((Join-Path $here $profileOut))
            $inside = $target.StartsWith($here + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::Ordinal)
        }
        if (-not $inside) {
            throw "SpartanAtlas: in the profile, 'OutFile' must be a relative path below the current folder, for example inventories/platform.json, with no '..'. To write somewhere else, give -OutFile on the command line."
        }
    }
    $taken = @()
    foreach ($option in $profileOptions.Keys) {
        if ($PSBoundParameters.ContainsKey($option)) { continue }
        try { Set-Variable -Name $option -Value $profileOptions[$option] -ErrorAction Stop }
        catch { throw "SpartanAtlas: in the profile, the value of '$option' is not accepted. Run Get-Help ./discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -Parameter $option to see what it takes." }
        $PSBoundParameters[$option] = $profileOptions[$option]
        $taken += $option
    }
    Write-Host "Profile $(Split-Path -Leaf $ProfilePath): $(if ($taken.Count -gt 0) { $taken -join ', ' } else { 'nothing taken; every option was also given on the command line' })"
}

if ($ResourceGroupName) {
    throw "SpartanAtlas: give the resource group as its fully qualified ID with -ResourceGroupId, for example: npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/$ResourceGroupName. In the Azure portal it is under the resource group's Properties, as Resource ID."
}
# Works out the selection and rejects combinations that contradict each other.
$selection = Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $SubscriptionId -AllSubscriptions:$AllSubscriptions -ManagementGroupId $ManagementGroupId -ResourceGroupId $ResourceGroupId -Tag $Tag -ResourceType $ResourceType -Location $Location
$ResourceGroupName = $selection.ResourceGroupName
$label = $selection.Label
$scope = if ($ResourceGroupName) { "resource group $ResourceGroupName" } else { 'all resource groups' }
switch ($selection.Mode) {
    'managementGroup' { Write-Host "Reading $scope in every subscription under management group: $($selection.ManagementGroupId)" }
    'subscriptions'   { Write-Host "Reading $scope in $label" }
    default           { Write-Host "Reading $scope in subscription: $label" }
}
if ($selection.Tag.Count -gt 0) { Write-Host "Only resources tagged: $($selection.Tag -join ', ')" }
if ($selection.ResourceType.Count -gt 0) { Write-Host "Only resources of type: $($selection.ResourceType -join ', ')" }
if ($selection.Location.Count -gt 0) { Write-Host "Only resources in: $($selection.Location -join ', ')" }
if (-not $OutFile) {
    $pathArgs = @{ ResourceGroupName = $ResourceGroupName; Tagged = ($selection.Tag.Count -gt 0); Filtered = ($selection.ResourceType.Count -gt 0 -or $selection.Location.Count -gt 0) }
    switch ($selection.Mode) {
        'managementGroup' { $pathArgs.ManagementGroupId = $selection.ManagementGroupId }
        'subscriptions'   { $pathArgs.SubscriptionCount = $selection.SubscriptionId.Count }
        default           { $pathArgs.SubscriptionLabel = $label }
    }
    $OutFile = Get-SpartanAtlasDefaultInventoryPath @pathArgs
}
if ($GovernanceDetail) { $Governance = [switch]$true }
if ($PrincipalNames -and -not $Governance) { Write-Warning 'SpartanAtlas: -PrincipalNames names the principals in role assignments, which are read with -Governance. Add -Governance; no name is read in this run.' }
foreach ($option in 'CostPeriod', 'CostType', 'CostHistoryMonths') {
    if ($PSBoundParameters.ContainsKey($option) -and -not $Cost) { Write-Warning "SpartanAtlas: -$option is used only with -Cost. Cost is not read in this run." }
}
if ($PSBoundParameters.ContainsKey('RuntimeDependencyDays') -and -not $RuntimeDependencies) { Write-Warning 'SpartanAtlas: -RuntimeDependencyDays is used only with -RuntimeDependencies. Runtime dependencies are not read in this run.' }
# A progress bar in a terminal; plain lines when the output goes to a file or a log.
$progress = if ($NoProgress) { 'None' } elseif ([Console]::IsOutputRedirected -or -not [Environment]::UserInteractive) { 'Lines' } else { 'Bar' }
$read = @{ ResourceGroupName = $ResourceGroupName; Tag = $selection.Tag; ResourceType = $selection.ResourceType; Location = $selection.Location; Progress = $progress; Containers = $true; Governance = $Governance; GovernanceDetail = $GovernanceDetail; PrincipalNames = $PrincipalNames; Cost = $Cost; CostPeriod = $CostPeriod; CostType = $CostType; CostHistoryMonths = $CostHistoryMonths; ResourceDetail = $ResourceDetail; RuntimeDependencies = $RuntimeDependencies; RuntimeDependencyDays = $RuntimeDependencyDays }
if ($selection.Mode -eq 'managementGroup') { $read.ManagementGroupId = $selection.ManagementGroupId }
else { $read.SubscriptionId = $selection.SubscriptionId; $read.SubscriptionName = $selection.SubscriptionName }
$inventory = Get-SpartanAtlasAzureInventory @read
$file = Export-SpartanAtlasAzureInventory -Inventory $inventory -Path $OutFile -Force:$Force
Write-Host "Wrote $($inventory.resources.Count) resources to $($file.FullName)"
if (-not $inventory.complete) {
    Write-Warning "SpartanAtlas: this inventory is incomplete. $($inventory.incomplete.Count) part(s) could not be read; what was read is in the file, and each part below says why."
}
# What else was read, and what Azure refused or does not offer for this scope.
$sectionNames = [ordered]@{ resources = 'Resources'; resourceDetail = 'Resource detail (child and instance records)'; containers = 'Management groups, subscriptions, resource groups'; advisor = 'Advisor recommendations'; policy = 'Policy (non-compliant)'; security = 'Defender for Cloud (unhealthy)'; roleAssignments = 'Role assignments'; policyAssignments = 'Policy assignments'; policyDefinitions = 'Policy definitions and initiatives in use'; policyExemptions = 'Policy exemptions'; secureScores = 'Secure scores'; defenderPlans = 'Defender for Cloud plans'; roleDefinitions = 'Role definitions in use'; locks = 'Locks'; principals = 'Principal names'; cost = 'Cost rows (resource and service)'; costHistory = 'Monthly cost totals'; runtime = 'Runtime dependencies (application, target, kind)' }
foreach ($name in $sectionNames.Keys) {
    # Cost and principal names have an entry only when they were asked for.
    if (-not $inventory.sections.Contains($name)) { continue }
    $section = $inventory.sections[$name]
    if ($section.status -eq 'not-requested') { continue }
    # The resource count is already printed above; say more only when the read was cut short.
    if ($name -eq 'resources' -and -not $section.Contains('message')) { continue }
    $note = if ($section.Contains('message')) { " $($section.message)" } else { '' }
    $text = if ($section.status -eq 'ok') { if ($note) { "$($section.count).$note" } else { "$($section.count)" } } elseif ($section.status -eq 'empty') { 'none' } else { "$($section.status).$note" }
    Write-Host ('  {0}: {1}' -f $sectionNames[$name], $text)
}
if ($Full) {
    $repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..' '..')).ProviderPath
    # The Node that started this script (set by scripts/pwsh.mjs or npm), else node on PATH.
    $node = Get-SpartanAtlasNodePath
    Write-Host 'Writing the full resource report (secret values are never included)...'
    Push-Location -LiteralPath $repo
    try { & $node (Join-Path $repo 'bin' 'spartanatlas.mjs') report $file.FullName }
    finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { Write-Warning "The report was not completed (exit code $LASTEXITCODE). The inventory is still at $($file.FullName)." }
}
Write-Host "Next: node bin/spartanatlas.mjs render `"$OutFile`""
if ($inventory.Contains('cost')) { Write-Host "  Cost period: $($inventory.cost.period.name), $($inventory.cost.period.from) to $($inventory.cost.period.to) (UTC), $($inventory.cost.kind) cost." }
if (-not $Governance) { Write-Host '  More: add -Governance for Advisor, policy, Defender for Cloud and role assignments.' }
elseif (-not $GovernanceDetail) { Write-Host '  More: -GovernanceDetail adds policy assignments and exemptions, secure score, Defender plans, role definitions and locks.' }
if (-not $Cost) { Write-Host '  Cost: add -Cost for what each resource cost last month (needs Cost Management Reader).' }
if ($selection.Mode -eq 'subscription' -and -not $ResourceGroupName) { Write-Host '  Wider: -SubscriptionId <id>,<id>, -ManagementGroupId <id> or -AllSubscriptions. Narrower: -Tag name=value, -ResourceType <type>, -Location <region>.' }
