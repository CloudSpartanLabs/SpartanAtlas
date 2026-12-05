#Requires -Version 7.4
<#
.SYNOPSIS
Sign in to Azure for SpartanAtlas discovery with your username, then choose the
subscription to read.

.DESCRIPTION
Asks for your sign-in name (for example name@company.com) and signs you in with
Microsoft Entra ID. The password and any multifactor prompt are handled by
Microsoft's sign-in page, never by this script. With a desktop session, a browser
opens with your name filled in (on Windows, the Windows sign-in window); without
one (for example over SSH), or with -UseDeviceAuthentication, you enter a code at
https://microsoft.com/devicelogin.

After sign-in it lists the enabled subscriptions the account can see and saves the
one you choose as the current Az context. npm run discover then reads only that
subscription unless you pass -SubscriptionId.

Contacts Microsoft Entra ID and Azure Resource Manager only. Az PowerShell data
collection is turned off for this process.

.EXAMPLE
npm run signin
#>
[CmdletBinding()]
param(
    [string] $UserName,
    [string] $Tenant,
    [switch] $UseDeviceAuthentication
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'SpartanAtlas.AzureDiscovery.psm1') -Force
# Installs Az.Accounts and Az.ResourceGraph for this user first if they are missing (asks).
Initialize-SpartanAtlasAzModule -Module @{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }, @{ Name = 'Az.ResourceGraph'; MinimumVersion = '1.0.0' }

# This process only: no Az telemetry, and no Az subscription menu (this script asks instead).
try { Update-AzConfig -CollectTelemetry $false -Scope Process | Out-Null } catch { Write-Verbose "Could not set Az telemetry off: $_" }
try { Update-AzConfig -LoginExperienceV2 Off -Scope Process | Out-Null } catch { Write-Verbose "Could not turn off the Az login menu: $_" }
# The Az 5 sign-in broker (WAM) needs a native library that Az.Accounts does not ship
# for Linux and macOS, so browser and device-code sign-in fail there with "Unable to
# load shared library 'msalruntime'". Use the standard browser flow on those systems.
# On Windows the broker is Microsoft's default and supports device-based Conditional
# Access, so it stays on. Discovery makes the same choice, so it can reuse the token.
if (-not $IsWindows) {
    try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Verbose "Could not turn off the sign-in broker: $_" }
}

while (-not (Test-SpartanAtlasUserName $UserName)) {
    if ($UserName) { Write-Host "'$UserName' is not a sign-in name. Use the form name@company.com." }
    $line = Read-Host 'Azure username (for example name@company.com)'
    if ($null -eq $line) { throw 'SpartanAtlas: no username was entered. Run npm run signin in a terminal.' }
    $UserName = $line.Trim()
}

# No desktop to open a browser on: a Linux session without a display, or any SSH session.
$overSsh = [bool]($env:SSH_CONNECTION -or $env:SSH_TTY)
$noDesktop = $overSsh -or ($IsLinux -and -not $env:DISPLAY -and -not $env:WAYLAND_DISPLAY)
$signIn = @{ AccountId = $UserName; SkipContextPopulation = $true }
if ($Tenant) { $signIn.Tenant = $Tenant }
if ($UseDeviceAuthentication -or $noDesktop) {
    $signIn.UseDeviceAuthentication = $true
    Write-Host "Sign in as $UserName with the code shown below."
} elseif ($IsWindows) {
    Write-Host "A Windows sign-in window will open (it can appear behind this terminal). Sign in as $UserName."
} else {
    Write-Host "A browser window will open. Sign in as $UserName."
}
Connect-AzAccount @signIn -WarningAction SilentlyContinue | Out-Null

$subscriptions = @(Get-AzSubscription -WarningAction SilentlyContinue | Where-Object { $_.State -eq 'Enabled' } | Sort-Object Name)
if ($subscriptions.Count -eq 0) {
    throw "SpartanAtlas: signed in as $UserName, but this account cannot see any enabled subscription. Ask for the Reader role on the subscription or resource group to map."
}

if ($subscriptions.Count -eq 1) {
    $chosen = $subscriptions[0]
} else {
    Write-Host ''
    Write-Host 'Subscriptions this account can see:'
    for ($i = 0; $i -lt $subscriptions.Count; $i++) {
        Write-Host ('  [{0}] {1}' -f ($i + 1), $subscriptions[$i].Name)
    }
    $chosen = $null
    while (-not $chosen) {
        $answer = Read-Host "Subscription to map (1-$($subscriptions.Count))"
        if ($null -eq $answer) { throw 'SpartanAtlas: no subscription was chosen. Run npm run signin in a terminal.' }
        $answer = $answer.Trim()
        $n = 0
        if ([int]::TryParse($answer, [ref] $n) -and $n -ge 1 -and $n -le $subscriptions.Count) { $chosen = $subscriptions[$n - 1] }
        else { Write-Host "Enter a number from 1 to $($subscriptions.Count)." }
    }
}

Set-AzContext -SubscriptionObject $chosen -WarningAction SilentlyContinue | Out-Null
Write-Host ''
Write-Host "Signed in as $UserName. Discovery will read subscription: $($chosen.Name)"
Write-Host 'Next: npm run discover                                      (all resource groups)'
Write-Host '  or: npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/<name>   (one resource group, by its full resource ID)'
