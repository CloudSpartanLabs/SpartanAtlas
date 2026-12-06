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
one (for example over SSH), or with -DeviceCode, you enter a code at
https://microsoft.com/devicelogin on any device.

After sign-in it lists the enabled subscriptions the account can see and saves the
one you choose as the current Az context. npm run discover then reads only that
subscription unless you pass -SubscriptionId.

For unattended or scheduled runs, -ServicePrincipal signs in as a service principal
and never prompts. Give -ApplicationId and -Tenant, and either a certificate
(-CertificateThumbprint, recommended) or a client secret in the environment variable
SPARTANATLAS_CLIENT_SECRET. The secret is never a parameter, is never printed, logged
or written by SpartanAtlas, and the variable is removed from this process after use
(clear it in the calling shell or scheduler too). As with interactive sign-in, Az
PowerShell keeps the session in its own store so that npm run discover can use it;
run Disconnect-AzAccount to remove it. The service principal needs only the Reader
role on what it maps.

-ManagedIdentity signs in as the managed identity of the Azure resource this runs
on (a virtual machine, Azure Automation, Container Apps): no secret, no prompt. Add
-ManagedIdentityClientId for a user-assigned identity; without it the
system-assigned one is used. It works only on such a resource.

-UseExistingSession does not sign in at all. It checks that this PowerShell already
has an Azure session (for example from Connect-AzAccount, or from a pipeline step
that signed in) and, with -SubscriptionId, selects the subscription to read.

Whichever way you sign in, the identity needs only the Reader role on what it maps.

Contacts Microsoft Entra ID and Azure Resource Manager only. Az PowerShell data
collection is turned off for this process.

.EXAMPLE
npm run signin

.EXAMPLE
npm run signin -- -DeviceCode
Shows a code to enter at https://microsoft.com/devicelogin, for a machine without a browser.

.EXAMPLE
pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ManagedIdentity -SubscriptionId <guid>
On an Azure resource with a system-assigned managed identity. For a user-assigned
identity add -ManagedIdentityClientId <client-id>.

.EXAMPLE
pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -UseExistingSession
Signs in nowhere; checks that an Azure session exists and says what discovery will read.

.EXAMPLE
pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <guid> -Tenant <tenant-id-or-domain> -CertificateThumbprint <thumbprint>
Signs in with a certificate from the current user's certificate store.

.EXAMPLE
pwsh ./discovery/azure/Connect-SpartanAtlasAzure.ps1 -ServicePrincipal -ApplicationId <guid> -Tenant <tenant-id-or-domain> -SubscriptionId <guid>
Signs in with the client secret in SPARTANATLAS_CLIENT_SECRET and selects one subscription.
#>
[CmdletBinding()]
param(
    [string] $UserName,
    [string] $Tenant,
    # Sign in with a code entered at https://microsoft.com/devicelogin instead of a browser here.
    [Alias('DeviceCode')] [switch] $UseDeviceAuthentication,
    # Sign in as the managed identity of the Azure resource this runs on. Never prompts.
    [switch] $ManagedIdentity,
    # Client ID of a user-assigned managed identity. Without it the system-assigned identity is used.
    [string] $ManagedIdentityClientId,
    # Do not sign in: use the Azure session this PowerShell already has.
    [switch] $UseExistingSession,
    # Unattended sign-in as a service principal. Never prompts.
    [switch] $ServicePrincipal,
    # The service principal's application (client) ID.
    [string] $ApplicationId,
    # Sign in with this certificate instead of the secret in SPARTANATLAS_CLIENT_SECRET.
    [string] $CertificateThumbprint,
    # With -ServicePrincipal, -ManagedIdentity or -UseExistingSession: the subscription to select.
    [string] $SubscriptionId
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'SpartanAtlas.AzureDiscovery.psm1') -Force
# Installs Az.Accounts and Az.ResourceGraph for this user first if they are missing (asks).
Initialize-SpartanAtlasAzModule -Module @{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }, @{ Name = 'Az.ResourceGraph'; MinimumVersion = '1.0.0' }

# This process only: no Az telemetry, and no Az subscription menu (this script asks instead).
try { Update-AzConfig -EnableDataCollection $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Warning 'SpartanAtlas: could not turn off Az PowerShell data collection for this run. To turn it off yourself: Update-AzConfig -EnableDataCollection $false' }
try { Update-AzConfig -LoginExperienceV2 Off -Scope Process | Out-Null } catch { Write-Verbose "Could not turn off the Az login menu: $_" }
# The Az 5 sign-in broker (WAM) needs a native library that Az.Accounts does not ship
# for Linux and macOS, so browser and device-code sign-in fail there with "Unable to
# load shared library 'msalruntime'". Use the standard browser flow on those systems.
# On Windows the broker is Microsoft's default and supports device-based Conditional
# Access, so it stays on. Discovery makes the same choice, so it can reuse the token.
if (-not $IsWindows) {
    try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { Write-Verbose "Could not turn off the sign-in broker: $_" }
}

if ($ManagedIdentityClientId) { $ManagedIdentity = $true }
$ways = @(@{ Name = '-ServicePrincipal'; On = [bool]$ServicePrincipal }, @{ Name = '-ManagedIdentity'; On = [bool]$ManagedIdentity }, @{ Name = '-UseExistingSession'; On = [bool]$UseExistingSession } | Where-Object { $_.On } | ForEach-Object { $_.Name })
if ($ways.Count -gt 1) {
    $env:SPARTANATLAS_CLIENT_SECRET = $null
    throw "SpartanAtlas: choose one way to sign in. $($ways -join ' and ') cannot be combined."
}
if ($ManagedIdentity -or $UseExistingSession) {
    if ($UserName -or $UseDeviceAuthentication -or $ApplicationId -or $CertificateThumbprint -or $Tenant) {
        throw "SpartanAtlas: $($ways[0]) takes no user name, device code, tenant, application ID or certificate. Only -SubscriptionId can be added$(if ($ManagedIdentity) { ', and -ManagedIdentityClientId for a user-assigned identity' })."
    }
    $nextSteps = {
        param($SubscriptionName, $Who)
        if ($SubscriptionName) {
            Write-Host "$Who Discovery will read subscription: $SubscriptionName"
            Write-Host 'Next: npm run discover          (add -Governance, -Tag name=value or -ResourceGroupId <id> as needed)'
        } else {
            Write-Host "$Who No subscription is selected."
            Write-Host 'Next: npm run discover -- -SubscriptionId <id>[,<id>]   (the subscriptions to read)'
            Write-Host '  or: npm run discover -- -AllSubscriptions             (every subscription it can see)'
            Write-Host '  or: npm run discover -- -ManagementGroupId <id>       (every subscription under one management group)'
        }
    }
    Write-Host ''
    if ($ManagedIdentity) {
        $signedIn = Connect-SpartanAtlasManagedIdentity -ClientId $ManagedIdentityClientId -SubscriptionId $SubscriptionId
        $kind = if ($signedIn.Method -eq 'userAssignedIdentity') { 'user-assigned' } else { 'system-assigned' }
        $who = "Signed in as the $kind managed identity."
        if (-not $signedIn.SubscriptionName) { $who += " It can see $($signedIn.SubscriptionCount) enabled subscriptions." }
        & $nextSteps $signedIn.SubscriptionName $who
    } else {
        $session = Use-SpartanAtlasExistingSession -SubscriptionId $SubscriptionId
        & $nextSteps $session.SubscriptionName 'Using the Azure session that is already signed in; no sign-in was done.'
    }
    return
}
if ($ServicePrincipal) {
    if ($UserName -or $UseDeviceAuthentication) {
        # Do not leave the secret behind when the command line itself is wrong.
        $env:SPARTANATLAS_CLIENT_SECRET = $null
        throw 'SpartanAtlas: -ServicePrincipal signs in without a person, so it cannot be combined with -UserName or -UseDeviceAuthentication.'
    }
    $signedIn = Connect-SpartanAtlasServicePrincipal -ApplicationId $ApplicationId -Tenant $Tenant -CertificateThumbprint $CertificateThumbprint -SubscriptionId $SubscriptionId
    Write-Host ''
    if ($signedIn.SubscriptionName) {
        Write-Host "Signed in as the service principal. Discovery will read subscription: $($signedIn.SubscriptionName)"
        Write-Host 'Next: npm run discover          (add -Governance, -Tag name=value or -ResourceGroupId <id> as needed)'
    } else {
        Write-Host "Signed in as the service principal. It can see $($signedIn.SubscriptionCount) enabled subscriptions and none is selected."
        Write-Host 'Next: npm run discover -- -SubscriptionId <id>[,<id>]   (the subscriptions to read)'
        Write-Host '  or: npm run discover -- -AllSubscriptions             (every subscription it can see)'
        Write-Host '  or: npm run discover -- -ManagementGroupId <id>       (every subscription under one management group)'
    }
    return
}
if ($ApplicationId -or $CertificateThumbprint -or $SubscriptionId) {
    throw 'SpartanAtlas: -ApplicationId, -CertificateThumbprint and -SubscriptionId are for service principal sign-in. Add -ServicePrincipal, or leave them out to sign in with your username.'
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
    Write-Host "Sign in as $UserName with the code shown below. Enter it at https://microsoft.com/devicelogin on any device."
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
Write-Host '  or: npm run discover -- -Governance                         (also Advisor, policy, Defender for Cloud, role assignments)'
Write-Host '  or: npm run discover -- -AllSubscriptions                   (every subscription you can see; or -SubscriptionId <id>,<id>, -ManagementGroupId <id>)'
Write-Host '  or: npm run discover -- -Tag env=prod                       (only resources with that tag)'
