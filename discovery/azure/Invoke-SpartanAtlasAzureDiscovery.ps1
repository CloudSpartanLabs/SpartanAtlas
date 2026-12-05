#Requires -Version 7.4
<#
.SYNOPSIS
Read-only Azure discovery for SpartanAtlas.

.DESCRIPTION
Exports the resources in one subscription (optionally one resource group) from
Azure Resource Graph to a local JSON inventory. Render it with:
    node bin/spartanatlas.mjs render <OutFile>

Requires an Az session with Reader on the scope. Sign in first with Connect-AzAccount.
Contacts Microsoft Entra ID (sign-in, done by Connect-AzAccount) and Azure Resource
Manager (management.azure.com) only. Disables Az PowerShell data collection for this
process.

.EXAMPLE
pwsh ./discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -SubscriptionId <guid> -ResourceGroupName rg-app -OutFile inventories/rg-app.json
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [guid] $SubscriptionId,
    [string] $ResourceGroupName,
    [Parameter(Mandatory)] [string] $OutFile,
    [switch] $Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Tested with Az.Accounts 5.5.5 and Az.ResourceGraph 1.3.0 on PowerShell 7.6.10 (see docs/azure-discovery.md).
Import-Module Az.Accounts -MinimumVersion 5.0.0
Import-Module Az.ResourceGraph -MinimumVersion 1.0.0
Import-Module (Join-Path $PSScriptRoot 'SpartanAtlas.AzureDiscovery.psm1') -Force

# Keep this run's telemetry off without changing the user's saved Az configuration.
try { Update-AzConfig -CollectTelemetry $false -Scope Process | Out-Null } catch { Write-Verbose "Could not set Az telemetry off: $_" }

$inventory = Get-SpartanAtlasAzureInventory -SubscriptionId $SubscriptionId -ResourceGroupName $ResourceGroupName
$file = Export-SpartanAtlasAzureInventory -Inventory $inventory -Path $OutFile -Force:$Force
Write-Host "Wrote $($inventory.resources.Count) resources to $($file.FullName)"
Write-Host "Next: node bin/spartanatlas.mjs render `"$OutFile`""
