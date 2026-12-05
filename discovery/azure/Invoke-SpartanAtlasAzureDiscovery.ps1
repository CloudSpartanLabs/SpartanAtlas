#Requires -Version 7.4
<#
.SYNOPSIS
Read-only Azure discovery for SpartanAtlas.

.DESCRIPTION
Exports the resources in one subscription (optionally one resource group) from
Azure Resource Graph to a local JSON inventory. Render it with:
    node bin/spartanatlas.mjs render <OutFile>

Requires an Az session with Reader on the scope. Sign in first with npm run signin
(Connect-SpartanAtlasAzure.ps1), which also selects the subscription; or pass
-SubscriptionId after Connect-AzAccount.
Contacts Microsoft Entra ID (sign-in, done by Connect-AzAccount) and Azure Resource
Manager (management.azure.com) only. Disables Az PowerShell data collection for this
process.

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
npm run discover -- -Full
Reads every resource group, then writes a PDF report of every resource with all of
its properties (secret values removed) to out/reports/.

.EXAMPLE
npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus -Full
The same report for one resource group.
#>
[CmdletBinding()]
param(
    [Nullable[guid]] $SubscriptionId,
    # One resource group, as its fully qualified ID:
    # /subscriptions/{subscriptionId}/resourceGroups/<name>
    [string] $ResourceGroupId,
    # Replaced by -ResourceGroupId; kept only to explain the change.
    [string] $ResourceGroupName,
    [string] $OutFile,
    [switch] $Force,
    # Also write a details report (PDF and HTML) of every resource read: key facts,
    # links and all properties, with secret values removed.
    [switch] $Full
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Tested with Az.Accounts 5.5.5 and Az.ResourceGraph 1.3.0 on PowerShell 7.6.10 (see docs/azure-discovery.md).
Import-Module (Join-Path $PSScriptRoot 'SpartanAtlas.AzureDiscovery.psm1') -Force
# Installs Az.Accounts and Az.ResourceGraph for this user first if they are missing (asks).
Initialize-SpartanAtlasAzModule -Module @{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }, @{ Name = 'Az.ResourceGraph'; MinimumVersion = '1.0.0' }

# Keep this run's telemetry off without changing the user's saved Az configuration.
try { Update-AzConfig -CollectTelemetry $false -Scope Process | Out-Null } catch { Write-Verbose "Could not set Az telemetry off: $_" }
# The Az 5 sign-in broker (WAM) needs a native library that Az.Accounts does not ship
# for Linux and macOS, so token refresh can fail there with "Unable to load shared
# library 'msalruntime'". Turn it off on those systems only, matching npm run signin;
# on Windows the broker stays on (Microsoft's default).
if (-not $IsWindows) {
    try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Verbose "Could not turn off the sign-in broker: $_" }
}

if ($ResourceGroupName) {
    throw "SpartanAtlas: give the resource group as its fully qualified ID with -ResourceGroupId, for example: npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/$ResourceGroupName. In the Azure portal it is under the resource group's Properties, as Resource ID."
}
$ResourceGroupName = $null
if ($ResourceGroupId) {
    $rg = ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId $ResourceGroupId
    if ($SubscriptionId -and [guid]$SubscriptionId -ne $rg.SubscriptionId) {
        throw 'SpartanAtlas: -SubscriptionId and the subscription in -ResourceGroupId differ. Leave out -SubscriptionId; the resource group ID already names its subscription.'
    }
    $SubscriptionId = $rg.SubscriptionId
    $ResourceGroupName = $rg.Name
}
$subscription = Resolve-SpartanAtlasSubscription -SubscriptionId $SubscriptionId
$label = if ($subscription.Name) { $subscription.Name } else { [string]$subscription.Id }
$scope = if ($ResourceGroupName) { "resource group $ResourceGroupName" } else { 'all resource groups' }
Write-Host "Reading $scope in subscription: $label"
if (-not $OutFile) { $OutFile = Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel $label -ResourceGroupName $ResourceGroupName }
$inventory = Get-SpartanAtlasAzureInventory -SubscriptionId $subscription.Id -ResourceGroupName $ResourceGroupName -SubscriptionName $subscription.Name
$file = Export-SpartanAtlasAzureInventory -Inventory $inventory -Path $OutFile -Force:$Force
Write-Host "Wrote $($inventory.resources.Count) resources to $($file.FullName)"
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
