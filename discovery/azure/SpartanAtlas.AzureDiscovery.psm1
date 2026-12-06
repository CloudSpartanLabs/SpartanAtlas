#Requires -Version 7.4
# SpartanAtlas read-only Azure discovery.
# Queries Azure Resource Graph for the explicitly selected subscription(s) or
# management group, optionally narrowed to one resource group or to tags, and returns
# a spartanatlas.azure-inventory/v1 object (docs/inventory-format.md). Every read goes
# through Search-AzGraph, with four exceptions that are asked for by name and are off
# by default:
#   -GovernanceDetail  management locks, which Resource Graph does not hold: a GET to
#                    Azure Resource Manager per subscription (Invoke-AzRestMethod).
#   -Cost            actual cost per resource, from the Cost Management query API
#                    (Invoke-AzRestMethod). The request is a POST because that is how
#                    Azure takes a query; it reads and changes nothing.
#   -PrincipalNames  display names of the users, groups and applications that role
#                    assignments name, from Microsoft Graph (directoryObjects/getByIds,
#                    also a POST that only reads).
#   -RuntimeDependencies  which targets the applications called, from Application
#                    Insights data in the Log Analytics workspaces that were read: one
#                    fixed query per workspace (a POST that only reads), returning
#                    application, target, kind and a count. No URL, SQL text or user.
# It never writes to Azure, never enables a service, and never records the signed-in
# tenant, account or credentials. Names of people are personal data: without
# -PrincipalNames none is read and role assignments carry object IDs only; with it,
# the inventory holds each principal's object ID, display name and kind, and nothing
# else about it (no sign-in name, no e-mail address). Resource records are copied as
# Azure returns them, so a resource's own properties can name a tenant ID.

Set-StrictMode -Version Latest

$script:InventoryFormat = 'spartanatlas.azure-inventory/v1'
# What Write-SpartanAtlasProgress shows: None, Bar or Lines; and the part being read.
$script:ProgressMode = 'None'
$script:ProgressStage = ''
$script:MaxPageSize = 1000
# Azure Resource Graph accepts at most 1000 subscriptions in one query (Microsoft's
# documented limit), so longer lists are read in batches. 500 stays well inside it.
$script:SubscriptionBatchSize = 500
# Seconds to wait before each retry of a throttled request. Resource Graph counts
# requests in 5-second windows, so the first wait already clears one window.
$script:ThrottleRetryDelays = @(5, 15, 30)
# Cost Management query API version: the latest listed in Microsoft's REST reference on
# 5 December 2026 (https://learn.microsoft.com/rest/api/cost-management/query/usage).
$script:CostApiVersion = '2026-06-01'
# A throttled cost or Microsoft Graph request is retried at most this many times, and
# only when the service asks for a wait no longer than MaxRetryWaitSeconds.
$script:MaxRestRetries = 3
$script:MaxRetryWaitSeconds = 60
# A bound on the pages followed for one subscription's cost, so a faulty link cannot loop.
$script:MaxCostPages = 500
# Microsoft Graph getByIds accepts at most 1000 IDs in one request.
$script:PrincipalBatchSize = 1000
# Management locks list API version: the only one Microsoft's REST reference offers
# (https://learn.microsoft.com/rest/api/resources/management-locks/list-at-subscription-level).
$script:LockApiVersion = '2016-09-01'
# A role's actions are listed in full only when it has this many or fewer in all.
$script:RoleActionListLimit = 20
# Runtime dependencies (-RuntimeDependencies): how many workspaces one run asks, and how many rows each may return.
$script:MaxRuntimeWorkspaces = 20
$script:MaxRuntimeRows = 1000
# Resource detail (-ResourceDetail): the other Azure Resource Graph tables that hold child
# and instance records the Resources table does not return, in the order they are read.
# Every table and type is on Microsoft's list of Resource Graph tables and resource types.
# Types = $null reads every type of the table; otherwise only the ones named, which leaves
# out records that are jobs, alerts, deleted items, snapshots or computed "effective" rules.
$script:ResourceDetailTables = @(
    [pscustomobject]@{ Table = 'computeresources'; Label = 'virtual machine scale set instances'; Types = $null }
    [pscustomobject]@{ Table = 'dnsresources'; Label = 'DNS record sets'; Types = $null }
    [pscustomobject]@{ Table = 'networkresources'; Label = 'firewall policy rule collection groups, network manager and network security perimeter records'; Types = @(
            'microsoft.network/firewallpolicies/rulecollectiongroups'
            'microsoft.network/networkmanagers/connectivityconfigurations'
            'microsoft.network/networkmanagers/networkgroups'
            'microsoft.network/networkmanagers/networkgroups/staticmembers'
            'microsoft.network/networkmanagers/securityadminconfigurations'
            'microsoft.network/networkmanagers/routingconfigurations'
            'microsoft.network/networksecurityperimeters/profiles'
            'microsoft.network/networksecurityperimeters/profiles/accessrules'
            'microsoft.network/networksecurityperimeters/resourceassociations'
            'microsoft.network/networksecurityperimeters/links'
        )
    }
    [pscustomobject]@{ Table = 'recoveryservicesresources'; Label = 'backup and replication items and policies'; Types = @(
            'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers'
            'microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems'
            'microsoft.recoveryservices/vaults/backuppolicies'
            'microsoft.recoveryservices/vaults/replicationfabrics/replicationprotectioncontainers/replicationprotecteditems'
            'microsoft.recoveryservices/vaults/replicationpolicies'
            'microsoft.recoveryservices/vaults/replicationrecoveryplans'
            'microsoft.dataprotection/backupvaults/backupinstances'
            'microsoft.dataprotection/backupvaults/backuppolicies'
        )
    }
    [pscustomobject]@{ Table = 'appserviceresources'; Label = 'App Service site configuration'; Types = @('microsoft.web/sites/config', 'microsoft.web/sites/slots/config') }
    [pscustomobject]@{ Table = 'kubernetesconfigurationresources'; Label = 'Kubernetes extensions and Flux configurations'; Types = @('microsoft.kubernetesconfiguration/extensions', 'microsoft.kubernetesconfiguration/fluxconfigurations') }
    [pscustomobject]@{ Table = 'desktopvirtualizationresources'; Label = 'Azure Virtual Desktop session hosts'; Types = @('microsoft.desktopvirtualization/hostpools/sessionhosts') }
)
# In a detail record, a property with one of these names is removed whole, wherever it is:
# Azure defines it as a place for secrets or sign-in details.
$script:DetailSecretContainers = 'protectedsettings', 'configurationprotectedsettings', 'appsettings', 'connectionstrings', 'azurestorageaccounts', 'publishingusername', 'publishingpassword'
# ... and so is a value whose property name says it is a secret.
$script:DetailSecretName = 'password|passphrase|pwd$|secret(?!s?(permission|uri|url|name|identifier|ref|version|store|provider))|sharedkey|accesskey|accountkey|primarykey|secondarykey|presharedkey|privatekey|sshprivate|connectionstring|sastoken|sasuri|sasurl|bearertoken|accesstoken|refreshtoken|clientcertificate$|httpsuser$|httpskey$'
$script:GuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
$script:ManagementGroupIdPrefix = '/providers/Microsoft.Management/managementGroups/'
$script:ClientSecretVariable = 'SPARTANATLAS_CLIENT_SECRET'

function Initialize-SpartanAtlasAzModule {
    <#
    Imports the Az modules discovery needs. A module that is missing or older than
    its minimum version is installed first, after asking, from the PowerShell
    Gallery for the current user only (no administrator rights), on Windows, macOS
    and Linux. Set SPARTANATLAS_YES=1, or pass -Yes, to install without asking.
    Nothing is installed without one of those three acts by the user, and nothing is
    installed or updated when the minimum is already met: to stay on an exact version,
    install that version yourself first. The repository is always the one registered
    as PSGallery, and the version is the newest at or above the minimum, because
    Microsoft supports only the newest Az release. After installing, the version found
    is checked again before anything is imported.
    #>
    [CmdletBinding()]
    param(
        # Each entry: @{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }
        [Parameter(Mandatory)] [hashtable[]] $Module,
        [switch] $Yes
    )
    $missing = @()
    foreach ($m in $Module) {
        $min = [version]$m.MinimumVersion
        $found = @(Get-Module -ListAvailable -Name $m.Name | Where-Object { $_.Version -ge $min })
        if ($found.Count -eq 0) { $missing += $m }
    }
    if ($missing.Count -gt 0) {
        $names = ($missing | ForEach-Object { "$($_.Name) $($_.MinimumVersion) or later" }) -join ', '
        $manual = 'Install-PSResource ' + (($missing | ForEach-Object { $_.Name }) -join ', ') + ' -Scope CurrentUser -Repository PSGallery -TrustRepository'
        Write-Host "SpartanAtlas needs these PowerShell modules, which are not installed: $names."
        Write-Host 'They would be installed from the PowerShell Gallery (repository PSGallery), newest version, for your account only.'
        $agree = $Yes -or $env:SPARTANATLAS_YES -eq '1'
        if (-not $agree) {
            $answer = Read-Host 'Install them now for your account only, from the PowerShell Gallery? [Y/n]'
            # No answer at all (input closed, as in an unattended run) is not agreement.
            $agree = $null -ne $answer -and $answer -notmatch '^(n|no)$'
        }
        if (-not $agree) {
            throw [System.InvalidOperationException]::new("SpartanAtlas: the Az modules are required. Install them in pwsh with: $manual")
        }
        foreach ($m in $missing) {
            Write-Host "Installing $($m.Name)..."
            if (Get-Command Install-PSResource -ErrorAction SilentlyContinue) {
                Install-PSResource -Name $m.Name -Version "[$($m.MinimumVersion), )" -Repository PSGallery -Scope CurrentUser -TrustRepository -Quiet
            } else {
                Install-Module -Name $m.Name -MinimumVersion $m.MinimumVersion -Repository PSGallery -Scope CurrentUser -Force -AllowClobber
            }
            # What was installed is checked, not assumed, before it is imported.
            $min = [version]$m.MinimumVersion
            if (@(Get-Module -ListAvailable -Name $m.Name | Where-Object { $_.Version -ge $min }).Count -eq 0) {
                throw [System.InvalidOperationException]::new("SpartanAtlas: $($m.Name) $($m.MinimumVersion) or later is still not installed after the install step. Install it in pwsh with: $manual")
            }
        }
    }
    foreach ($m in $Module) {
        Import-Module $m.Name -MinimumVersion $m.MinimumVersion -Global
    }
}

function New-SpartanAtlasResourceGraphQuery {
    <#
    Builds the read-only resource query. One subscription is named in the query, as
    before. Several subscriptions or a management group are not: Search-AzGraph is
    given that scope directly (-Subscription or -ManagementGroup), so the query text
    stays short however many subscriptions are read. -Tag takes name=value entries
    (see ConvertTo-SpartanAtlasTagFilter); every one must match.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [guid[]] $SubscriptionId,
        [string] $ResourceGroupName,
        [string[]] $Tag,
        # Only these resource types (Microsoft.Compute/virtualMachines). Any type is accepted, known to SpartanAtlas or not.
        [string[]] $ResourceType,
        # Only these regions (westus2).
        [string[]] $Location
    )
    $lines = @('Resources')
    $ids = @($SubscriptionId | Where-Object { $null -ne $_ })
    if ($ids.Count -eq 1) { $lines += "| where subscriptionId =~ '$($ids[0])'" }
    if ($ResourceGroupName) {
        Assert-SpartanAtlasResourceGroupName -Name $ResourceGroupName
        $lines += "| where resourceGroup =~ '$ResourceGroupName'"
    }
    if ($Tag) {
        $filter = ConvertTo-SpartanAtlasTagFilter -Tag $Tag
        foreach ($name in $filter.Keys) {
            # Names and values were checked above: no quote, backslash, pipe or line break.
            if ($filter[$name] -eq '') { $lines += "| where isnotnull(tags['$name'])" }
            else { $lines += "| where tags['$name'] =~ '$($filter[$name])'" }
        }
    }
    # Types and regions were checked: letters, digits, dot, hyphen, underscore and slash only.
    $types = @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType $ResourceType)
    if ($types.Count -gt 0) { $lines += "| where type in~ ($((@($types) | ForEach-Object { "'$_'" }) -join ', '))" }
    $regions = @(ConvertTo-SpartanAtlasLocationList -Location $Location)
    if ($regions.Count -gt 0) { $lines += "| where location in~ ($((@($regions) | ForEach-Object { "'$_'" }) -join ', '))" }
    $lines += '| project id, name, type, location, resourceGroup, subscriptionId, kind, sku, tags, identity, zones, managedBy, properties'
    $lines += '| order by id asc'
    $lines -join "`n"
}

function ConvertTo-SpartanAtlasResourceTypeList {
    <#
    Turns -ResourceType entries into a list of distinct resource types, such as
    Microsoft.Compute/virtualMachines or Microsoft.Sql/servers/databases. There is no
    list of known types: any type is accepted as long as it is written like one
    (a namespace, then one or more names, of letters, digits, dot, hyphen and
    underscore), so it can never change the query. With -SplitComma one entry may hold
    several, separated by commas or semicolons.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string[]] $ResourceType, [switch] $SplitComma)
    $entries = @($ResourceType | Where-Object { $null -ne $_ })
    if ($SplitComma) { $entries = @($entries | ForEach-Object { $_ -split '[,;]' }) }
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $entries) {
        # Only spaces are trimmed: a line break or tab is never silently dropped.
        $text = $entry.Trim(' ')
        if (-not $text) { continue }
        if ($text.Length -gt 200 -or $text -notmatch '^[A-Za-z0-9][A-Za-z0-9_\-\.]*(/[A-Za-z0-9][A-Za-z0-9_\-\.]*)+\z') {
            throw [System.ArgumentException]::new('SpartanAtlas: a -ResourceType entry is not a resource type. Write it as Azure does, for example Microsoft.Compute/virtualMachines; separate several with commas.')
        }
        if ($seen.Add($text)) { $text }
    }
}

function ConvertTo-SpartanAtlasLocationList {
    <#
    Turns -Location entries into a list of distinct region names as Azure writes them:
    lower case, no spaces (westus2). "West US 2" is accepted and becomes westus2.
    Only letters and digits are allowed, so a region can never change the query.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string[]] $Location, [switch] $SplitComma)
    $entries = @($Location | Where-Object { $null -ne $_ })
    if ($SplitComma) { $entries = @($entries | ForEach-Object { $_ -split '[,;]' }) }
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($entry in $entries) {
        $text = ($entry -replace ' ', '').ToLowerInvariant()
        if (-not $text) { continue }
        if ($text.Length -gt 60 -or $text -notmatch '^[a-z0-9]+\z') {
            throw [System.ArgumentException]::new('SpartanAtlas: a -Location entry is not an Azure region name. Use the short name, for example westus2 or global; separate several with commas.')
        }
        if ($seen.Add($text)) { $text }
    }
}

function Read-SpartanAtlasDiscoveryProfile {
    <#
    Reads a discovery profile: a JSON file whose keys are discovery options, so the
    same selection can be run again. Returns option name -> value, with names as the
    script spells them. -Allowed says which options may appear and what each takes:
    'switch' (true or false), 'text', 'list' (text or a list of texts) or 'number'.
    A key that is not an option stops discovery, and so does anything that looks like
    a credential or sign-in detail: a profile never holds those. "description" is
    allowed and ignored.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param(
        [Parameter(Mandatory)] [string] $Path,
        [Parameter(Mandatory)] [System.Collections.IDictionary] $Allowed
    )
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw [System.ArgumentException]::new('SpartanAtlas: the profile file was not found. Give the path of a JSON file with -Profile.')
    }
    if ((Get-Item -LiteralPath $Path).Length -gt 1MB) { throw [System.ArgumentException]::new('SpartanAtlas: the profile file is larger than 1 MB, which is not a discovery profile.') }
    try { $data = Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable -Depth 5 }
    catch { throw [System.ArgumentException]::new('SpartanAtlas: the profile is not valid JSON. It must be one JSON object, for example { "ManagementGroupId": "mg-platform", "Governance": true }.') }
    if ($data -isnot [System.Collections.IDictionary]) { throw [System.ArgumentException]::new('SpartanAtlas: the profile must be one JSON object whose keys are discovery options.') }
    $names = @($Allowed.Keys | ForEach-Object { "$_" } | Sort-Object)
    $options = [ordered]@{}
    foreach ($key in @($data.Keys)) {
        $name = "$key".Trim().TrimStart('-')
        if ($name -ieq 'description') { continue }
        if ($name -match '(?i)secret|password|passwd|credential|token|key|certificate|thumbprint|applicationid|clientid|tenant|username|account') {
            throw [System.ArgumentException]::new("SpartanAtlas: the profile has the key '$name'. A profile never holds credentials or sign-in details; sign in with npm run signin and keep only discovery options in the profile.")
        }
        # Replacing an existing file is decided at the command line, never by a file.
        if ($name -ieq 'Force') {
            throw [System.ArgumentException]::new("SpartanAtlas: the profile has the key 'Force'. A profile may not allow an existing file to be replaced; give -Force on the command line when you mean it.")
        }
        $canonical = @($names | Where-Object { $_ -ieq $name })
        if ($canonical.Count -ne 1) {
            throw [System.ArgumentException]::new("SpartanAtlas: the profile has the key '$name', which is not a discovery option. Allowed: $($names -join ', ').")
        }
        $name = $canonical[0]
        if ($options.Contains($name)) { throw [System.ArgumentException]::new("SpartanAtlas: the profile gives '$name' more than once.") }
        $value = $data[$key]
        $kind = "$($Allowed[$name])"
        $wrong = { param([string] $expected) throw [System.ArgumentException]::new("SpartanAtlas: in the profile, '$name' must be $expected.") }
        switch ($kind) {
            'switch' { if ($value -isnot [bool]) { & $wrong 'true or false' }; $options[$name] = [bool]$value }
            'number' { if ($value -isnot [int] -and $value -isnot [long]) { & $wrong 'a whole number' }; $options[$name] = [int]$value }
            'text' { if ($value -isnot [string] -or -not $value.Trim()) { & $wrong 'a text' }; $options[$name] = $value }
            'list' {
                $items = @($value)
                if ($null -eq $value -or $value -is [System.Collections.IDictionary] -or @($items | Where-Object { $_ -isnot [string] }).Count -gt 0) { & $wrong 'a text or a list of texts' }
                $options[$name] = [string[]]$items
            }
            default { throw [System.ArgumentException]::new("SpartanAtlas: the option '$name' cannot be set from a profile.") }
        }
    }
    $options
}

function Write-SpartanAtlasProgress {
    <#
    Says what discovery is doing, when asked to: a progress bar in a terminal ('Bar'),
    or plain lines when the output is a file or a log ('Lines'). Nothing by default.
    Never prints resource details, only the part being read and how much so far.
    #>
    [CmdletBinding()]
    param([string] $Status, [switch] $Completed)
    if ($script:ProgressMode -eq 'Bar') {
        if ($Completed) { Write-Progress -Activity 'SpartanAtlas discovery' -Completed }
        else { Write-Progress -Activity 'SpartanAtlas discovery' -Status "$($script:ProgressStage)" -CurrentOperation $Status }
    }
    elseif ($script:ProgressMode -eq 'Lines' -and -not $Completed) {
        Write-Host ("  ... {0}{1}" -f $script:ProgressStage, $(if ($Status) { ": $Status" } else { '' }))
    }
}

function ConvertTo-SpartanAtlasTagFilter {
    <#
    Turns -Tag entries (name=value) into an ordered name -> value table. An empty value
    (name= or just name) means "the tag exists". Entries are checked strictly so a name
    or value can never change the query: no single or double quote, backslash, pipe,
    backtick, line break or other control character. With -SplitComma one entry may
    hold several, separated by commas, which is how "pwsh -File" and npm pass a list.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param(
        [string[]] $Tag,
        [switch] $SplitComma
    )
    $filter = [ordered]@{}
    $entries = @($Tag | Where-Object { $null -ne $_ })
    if ($SplitComma) { $entries = @($entries | ForEach-Object { $_ -split ',' }) }
    foreach ($entry in $entries) {
        if ($entry -match '[''"\\|`\p{Cc}\u2028\u2029]') {
            throw [System.ArgumentException]::new('SpartanAtlas: a -Tag entry contains a character that is not allowed (quote, backslash, pipe, backtick or line break). Use the form name=value, for example -Tag env=prod.')
        }
        $text = $entry.Trim()
        if (-not $text) { continue }
        $at = $text.IndexOf('=')
        $name = if ($at -lt 0) { $text } else { $text.Substring(0, $at).Trim() }
        $value = if ($at -lt 0) { '' } else { $text.Substring($at + 1).Trim() }
        if (-not $name) {
            throw [System.ArgumentException]::new("SpartanAtlas: the -Tag entry '$text' has no tag name. Use the form name=value, for example -Tag env=prod.")
        }
        if ($name.Length -gt 512 -or $value.Length -gt 256) {
            throw [System.ArgumentException]::new('SpartanAtlas: a -Tag entry is too long. Azure tag names have at most 512 characters and values at most 256.')
        }
        if (@($filter.Keys | Where-Object { $_ -ieq $name }).Count -gt 0) {
            throw [System.ArgumentException]::new("SpartanAtlas: the tag '$name' is given more than once in -Tag.")
        }
        $filter[$name] = $value
    }
    $filter
}

function Assert-SpartanAtlasManagementGroupName {
    <#
    Checks a management group name (its ID in the Azure portal): 1-90 letters, digits,
    '-', '_', '.', '(' and ')', not ending in '.'. Also accepts the full ID,
    /providers/Microsoft.Management/managementGroups/<name>. Returns the name.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)] [string] $Name)
    $short = $Name.Trim()
    if ($short.StartsWith($script:ManagementGroupIdPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        $short = $short.Substring($script:ManagementGroupIdPrefix.Length)
    }
    if ($short -notmatch '^[A-Za-z0-9_\-\.\(\)]{1,90}$' -or $short.EndsWith('.')) {
        throw [System.ArgumentException]::new('SpartanAtlas: that is not a valid management group ID. Give its short ID (letters, digits, - _ . ( ), at most 90 characters), as shown in the Azure portal under Management groups.')
    }
    $short
}

function ConvertTo-SpartanAtlasSubscriptionIdList {
    <#
    Turns -SubscriptionId values into a list of distinct GUIDs. One value may hold
    several IDs separated by commas, semicolons or spaces, which is how "pwsh -File"
    and npm pass a list.
    #>
    [CmdletBinding()]
    [OutputType([guid])]
    param([string[]] $SubscriptionId)
    $ids = [System.Collections.Generic.List[guid]]::new()
    foreach ($entry in @($SubscriptionId | Where-Object { $null -ne $_ })) {
        foreach ($part in ($entry -split '[,;\s]+')) {
            if (-not $part) { continue }
            $id = [guid]::Empty
            if ($part -notmatch "^$($script:GuidPattern)$" -or -not [guid]::TryParse($part, [ref] $id)) {
                throw [System.ArgumentException]::new('SpartanAtlas: -SubscriptionId takes subscription IDs (GUIDs such as 00000000-0000-0000-0000-000000000000), separated by commas for several. One of the values given is not a subscription ID.')
            }
            if (-not $ids.Contains($id)) { $ids.Add($id) }
        }
    }
    $ids.ToArray()
}

function Assert-SpartanAtlasResourceGroupName {
    [CmdletBinding()]
    param([Parameter(Mandatory)] [string] $Name)
    # Azure resource group names: 1-90 chars of letters, digits, '_', '-', '.', '(' and ')', not ending in '.'.
    if ($Name.Length -gt 90 -or $Name -notmatch '^[\p{L}\p{Nd}_\-\.\(\)]+\z' -or $Name.EndsWith('.')) {
        throw [System.ArgumentException]::new("SpartanAtlas: '$Name' is not a valid Azure resource group name.")
    }
}

function ConvertFrom-SpartanAtlasResourceGroupId {
    <#
    Splits a fully qualified resource group ID,
    /subscriptions/{subscriptionId}/resourceGroups/<name>, into the subscription ID
    and the resource group name. Discovery takes the full ID so the subscription is
    never ambiguous. In the Azure portal it is under the resource group's
    Properties, as Resource ID.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)] [string] $ResourceGroupId)
    $guid = $script:GuidPattern
    $m = [regex]::Match($ResourceGroupId.Trim(), "^/subscriptions/($guid)/resourceGroups/([^/]+)/?$", 'IgnoreCase')
    if (-not $m.Success) {
        throw [System.ArgumentException]::new("SpartanAtlas: '$ResourceGroupId' is not a resource group ID. Give the fully qualified ID, for example /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus. In the Azure portal it is under the resource group's Properties, as Resource ID.")
    }
    $name = $m.Groups[2].Value
    Assert-SpartanAtlasResourceGroupName -Name $name
    [pscustomobject]@{ SubscriptionId = [guid]$m.Groups[1].Value; Name = $name }
}

function Get-SpartanAtlasErrorKind {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)] [System.Management.Automation.ErrorRecord] $ErrorRecord)
    $text = @($ErrorRecord.Exception.Message, "$($ErrorRecord.Exception.InnerException)", "$($ErrorRecord.ErrorDetails)") -join ' '
    # A status number counts only where it is said to be a status ("Status: 403",
    # "StatusCode 403", "HTTP 403", "403 (Forbidden)"), not inside a name such as vm-403.
    $status = { param([string] $Number, [string] $Phrase) "(?i)(?<![\w\-\.])(status\s*code|statuscode|status|http(/\d(\.\d)?)?|response\s*code)\s*[:=]?\s*\(?$Number\b|(?<![\w\-\.])$Number\s*\(?\s*($Phrase)" }
    if ($text -match 'AuthorizationFailed|AuthorizationPermissionMismatch|Forbidden|does not have (the )?authorization|InsufficientPermissions' -or $text -match (& $status '403' 'Forbidden')) { return 'permission' }
    if ($text -match 'Run Connect-AzAccount|No (Azure )?(subscription|account)s? (found|context)|AADSTS|token .*expired|Unauthorized' -or $text -match (& $status '401' 'Unauthorized')) { return 'authentication' }
    if ($text -match 'SubscriptionNotFound|InvalidSubscriptionId') { return 'subscription' }
    if ($text -match 'RateLimiting|TooManyRequests|throttl' -or $text -match (& $status '429' 'Too\s*Many')) { return 'throttled' }
    'other'
}

function Test-SpartanAtlasUserName {
    # A sign-in name such as name@company.com. Used only as a sign-in hint.
    param([string] $UserName)
    return [bool]($UserName -match '^[^@\s]+@[^@\s]+\.[^@\s]+$')
}

function Resolve-SpartanAtlasSubscription {
    <#
    Returns the subscription discovery reads: the -SubscriptionId given, otherwise the
    one subscription selected in the saved Az context (by npm run signin or
    Connect-AzAccount). Never falls back to every subscription the account can see.
    #>
    param([Nullable[guid]] $SubscriptionId)
    if ($SubscriptionId) { return [pscustomobject]@{ Id = [guid]$SubscriptionId; Name = $null; FromContext = $false } }
    $context = Get-AzContext -ErrorAction SilentlyContinue
    if (-not $context) {
        throw [System.InvalidOperationException]::new('SpartanAtlas: no Azure session. Run npm run signin (or Connect-AzAccount), then try again.')
    }
    $sub = $context.Subscription
    if (-not $sub -or -not $sub.Id) {
        throw [System.InvalidOperationException]::new('SpartanAtlas: no subscription is selected. Run npm run signin and choose one, or pass -SubscriptionId.')
    }
    return [pscustomobject]@{ Id = [guid]$sub.Id; Name = $sub.Name; FromContext = $true }
}

function Get-SpartanAtlasDefaultInventoryPath {
    <#
    The inventory path used when -OutFile is not given:
    inventories/<subscription>[-<resource-group>]-<yyyyMMdd-HHmm>.json for one
    subscription, inventories/<n>-subscriptions-<date>.json for several
    (-SubscriptionCount), or inventories/<management-group>-<date>.json
    (-ManagementGroupId), under the Git-ignored inventories/ folder. A tag filter adds
    -tagged, so a narrowed file is not mistaken for a full one.
    Names are reduced to lowercase ASCII letters,
    digits and hyphens, so the file name is valid on Windows, macOS and Linux (no
    : ? * < > | " \ /, and never a reserved device name such as CON or NUL).
    #>
    param(
        [string] $SubscriptionLabel,
        [string] $ResourceGroupName,
        [datetime] $Now = (Get-Date),
        [string] $Folder = 'inventories',
        [ValidateRange(0, 100000)] [int] $SubscriptionCount = 0,
        [string] $ManagementGroupId,
        [switch] $Tagged,
        # Narrowed by resource type or region.
        [switch] $Filtered
    )
    $slug = {
        param([string] $text)
        $s = ($text.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
        if ($s.Length -gt 60) { $s = $s.Substring(0, 60).Trim('-') }
        if ($s) { $s } else { 'azure' }
    }
    if ($ManagementGroupId) { $name = & $slug (Assert-SpartanAtlasManagementGroupName -Name $ManagementGroupId) }
    elseif ($SubscriptionCount -gt 1) { $name = "$SubscriptionCount-subscriptions" }
    elseif ($SubscriptionLabel) { $name = & $slug $SubscriptionLabel }
    else { throw [System.ArgumentException]::new('SpartanAtlas: give -SubscriptionLabel, -SubscriptionCount or -ManagementGroupId to name the inventory file.') }
    if ($ResourceGroupName) { $name += '-' + (& $slug $ResourceGroupName) }
    if ($Tagged) { $name += '-tagged' }
    if ($Filtered) { $name += '-filtered' }
    return Join-Path $Folder ('{0}-{1}.json' -f $name, $Now.ToString('yyyyMMdd-HHmm'))
}

function Get-SpartanAtlasNodePath {
    <#
    The Node.js executable to run bin/spartanatlas.mjs with: SPARTANATLAS_NODE (set by
    scripts/pwsh.mjs), else npm_node_execpath (set by npm), else node on PATH. Paths
    may contain spaces (C:\Program Files\nodejs\node.exe); call it with the & operator.
    #>
    [OutputType([string])]
    param()
    foreach ($candidate in @($env:SPARTANATLAS_NODE, $env:npm_node_execpath)) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    'node'
}

function Wait-SpartanAtlasRetry {
    # The pause before a throttled request is tried again. A function of its own so
    # tests can replace it and run without waiting.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [int] $Seconds)
    Start-Sleep -Seconds $Seconds
}

function Invoke-SpartanAtlasGraphQuery {
    <#
    Runs one read-only Azure Resource Graph query and returns every row. Shared by
    every part of discovery, so each one:
      - reads the subscriptions in batches (Resource Graph limits how many one query
        may name) or reads one management group;
      - follows the skip token until the last page;
      - waits and retries when Resource Graph throttles the request;
      - reports a failure as data (Failed, Kind from Get-SpartanAtlasErrorKind, Page,
        Detail) instead of throwing, so the caller decides whether it is fatal.
    Rows from several batches are put in one order, by id, so the file is stable.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [string] $Query,
        [string[]] $Subscription = @(),
        [string] $ManagementGroup,
        [ValidateRange(1, 1000)] [int] $PageSize = $script:MaxPageSize,
        [ValidateRange(1, 1000)] [int] $BatchSize = $script:SubscriptionBatchSize
    )
    $result = [pscustomobject]@{
        Rows      = [System.Collections.Generic.List[object]]::new()
        Pages     = 0
        Failed    = $false
        Kind      = $null
        Page      = 0
        Detail    = $null
        Exception = $null
        # When it failed: the subscriptions of the request that failed and of those not sent. Empty for a management group.
        Unread    = [string[]]@()
    }
    $batches = [System.Collections.Generic.List[object]]::new()
    if ($ManagementGroup) { $batches.Add($null) }
    else {
        $all = @($Subscription | Where-Object { $_ })
        if ($all.Count -eq 0) { throw [System.ArgumentException]::new('SpartanAtlas: no subscription or management group was given to read.') }
        for ($i = 0; $i -lt $all.Count; $i += $BatchSize) {
            $last = [Math]::Min($i + $BatchSize, $all.Count) - 1
            $batches.Add([string[]]@($all[$i..$last]))
        }
    }

    foreach ($batch in $batches) {
        $skipToken = $null
        do {
            $result.Pages++
            $params = @{ Query = $Query; First = $PageSize; ErrorAction = 'Stop' }
            if ($ManagementGroup) { $params.ManagementGroup = @($ManagementGroup) } else { $params.Subscription = $batch }
            if ($skipToken) { $params.SkipToken = $skipToken }
            $response = $null
            $attempt = 0
            while ($true) {
                try {
                    $response = Search-AzGraph @params
                    break
                }
                catch {
                    $caught = $_
                    $kind = Get-SpartanAtlasErrorKind -ErrorRecord $caught
                    if ($kind -eq 'throttled' -and $attempt -lt $script:ThrottleRetryDelays.Count) {
                        $seconds = $script:ThrottleRetryDelays[$attempt]
                        $attempt++
                        Write-Verbose "SpartanAtlas: Azure Resource Graph throttled the request; waiting $seconds seconds before retry $attempt."
                        Wait-SpartanAtlasRetry -Seconds $seconds
                        continue
                    }
                    $result.Failed = $true
                    $result.Kind = $kind
                    $result.Page = $result.Pages
                    $result.Exception = $caught.Exception
                    $result.Detail = @($caught.Exception.Message, "$($caught.Exception.InnerException)", "$($caught.ErrorDetails)") -join ' '
                    $at = $batches.IndexOf($batch)
                    if (-not $ManagementGroup -and $at -ge 0) { $result.Unread = [string[]]@($batches[$at..($batches.Count - 1)] | ForEach-Object { $_ }) }
                    return $result
                }
            }
            if ($null -ne $response) {
                $data = if ($response.PSObject.Properties['Data']) { $response.Data } else { $response }
                foreach ($row in @($data)) { if ($null -ne $row) { $result.Rows.Add($row) } }
                $skipToken = if ($response.PSObject.Properties['SkipToken']) { $response.SkipToken } else { $null }
            }
            else { $skipToken = $null }
            Write-Verbose "SpartanAtlas: page $($result.Pages), $($result.Rows.Count) rows so far."
            Write-SpartanAtlasProgress -Status "page $($result.Pages), $($result.Rows.Count) rows so far"
        } while ($skipToken)
    }

    if ($batches.Count -gt 1 -and $result.Rows.Count -gt 1) {
        # Each batch arrives ordered by id; put the batches in one order, the same on every system.
        $sorted = @(Get-SpartanAtlasSortedItem -Item $result.Rows.ToArray() -Field 'id')
        $result.Rows = [System.Collections.Generic.List[object]]::new([object[]]$sorted)
    }
    $result
}

function Get-SpartanAtlasSortedItem {
    # Orders rows or records by one text field, ignoring letter case, the same way on every system.
    [CmdletBinding()]
    param([object[]] $Item = @(), [Parameter(Mandatory)] [string] $Field)
    if ($Item.Count -lt 2) { return $Item }
    $keys = [string[]]::new($Item.Count)
    $items = [object[]]::new($Item.Count)
    for ($i = 0; $i -lt $Item.Count; $i++) {
        $keys[$i] = "$(Get-SpartanAtlasProperty -InputObject $Item[$i] -Path $Field)"
        $items[$i] = $Item[$i]
    }
    [System.Array]::Sort([System.Array]$keys, [System.Array]$items, [System.Collections.IComparer][System.StringComparer]::OrdinalIgnoreCase)
    $items
}

function Get-SpartanAtlasProperty {
    # Reads a nested value by name, without regard to letter case, or $null when any step is missing.
    [CmdletBinding()]
    param(
        $InputObject,
        [Parameter(Mandatory)] [string[]] $Path
    )
    $current = $InputObject
    foreach ($step in $Path) {
        if ($null -eq $current) { return $null }
        if ($current -is [System.Collections.IDictionary]) {
            $key = @($current.Keys | Where-Object { "$_" -ieq $step } | Select-Object -First 1)
            if ($key.Count -eq 0) { return $null }
            $current = $current[$key[0]]
        }
        else {
            $property = $current.PSObject.Properties[$step]
            if (-not $property) { return $null }
            $current = $property.Value
        }
    }
    $current
}

function Protect-SpartanAtlasMessage {
    <#
    Makes an Azure error message safe to keep in the inventory and to print: the first
    line and the error code only, with sign-in names and IDs (client, object, tenant,
    subscription) removed, at most 300 characters.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string] $Text)
    if (-not $Text) { return 'No detail was returned.' }
    $lines = @($Text -split "\r?\n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($lines.Count -eq 0) { return 'No detail was returned.' }
    $message = $lines[0]
    $code = [regex]::Match($Text, '(?m)^\s*Code:\s*([A-Za-z0-9_\.]+)')
    if ($code.Success -and $message -notmatch "\b$([regex]::Escape($code.Groups[1].Value))\b") { $message = "$message (code $($code.Groups[1].Value))" }
    $message = $message -replace '[^\s''"<>(),;]+@[^\s''"<>(),;]+', '[removed]'
    $message = $message -replace $script:GuidPattern, '[id]'
    $message = $message -replace '(?i)\b[a-z0-9][a-z0-9-]*\.onmicrosoft\.(com|us|cn|de)\b', '[tenant]'
    if ($message.Length -gt 300) { $message = $message.Substring(0, 297) + '...' }
    $message
}

function Get-SpartanAtlasSectionFailure {
    <#
    The "sections" entry for a part of discovery that could not be read: denied,
    unavailable or error, with a plain-language message. Never contains account details.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param(
        [Parameter(Mandatory)] $Result,
        # What was being read, as it reads in a sentence: 'policy states'.
        [Parameter(Mandatory)] [string] $Label
    )
    switch ($Result.Kind) {
        'permission'     { return [ordered]@{ status = 'denied'; message = "The account cannot read $Label. Ask for the Reader role on the scope." } }
        'authentication' { return [ordered]@{ status = 'error'; message = 'The Azure session is missing or expired. Run npm run signin, then try again.' } }
        'subscription'   { return [ordered]@{ status = 'error'; message = 'A selected subscription was not found for the signed-in account.' } }
        'throttled'      { return [ordered]@{ status = 'error'; message = "Azure Resource Graph kept throttling the read of $Label. Wait a few minutes and run discovery again." } }
    }
    $detail = Protect-SpartanAtlasMessage -Text $Result.Detail
    if ("$($Result.Detail)" -match 'NotRegistered|not registered|NotSupported|not supported|UnsupportedTable|(table|type) .{0,80}(not found|does not exist|is not valid|not recognized)|not (enabled|onboarded|licensed)|NoRegisteredProviderFound') {
        return [ordered]@{ status = 'unavailable'; message = "Azure does not offer $Label for this scope. Detail: $detail" }
    }
    [ordered]@{ status = 'error'; message = "Reading $Label failed. Detail: $detail" }
}

function Test-SpartanAtlasIdInScope {
    # True when an Azure ID is the scope itself or below it. Letter case is ignored.
    [CmdletBinding()]
    [OutputType([bool])]
    param([string] $Id, [string] $ScopePrefix)
    if (-not $ScopePrefix) { return $true }
    if (-not $Id) { return $false }
    $scope = $ScopePrefix.TrimEnd('/')
    $Id.Equals($scope, [System.StringComparison]::OrdinalIgnoreCase) -or $Id.StartsWith("$scope/", [System.StringComparison]::OrdinalIgnoreCase)
}

function Get-SpartanAtlasScopeClause {
    <#
    The query line that keeps only rows whose ID column is one resource group or below
    it; nothing when discovery is not narrowed. The prefix is built from a GUID and a
    checked resource group name, so it cannot change the query.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)] [string] $Column, [string] $ScopePrefix)
    if (-not $ScopePrefix) { return }
    if ($ScopePrefix -notmatch "^/subscriptions/$($script:GuidPattern)/resourceGroups/[\p{L}\p{Nd}_\-\.\(\)]+\z") {
        throw [System.ArgumentException]::new('SpartanAtlas: the resource group scope is not valid.')
    }
    "| where $Column =~ '$ScopePrefix' or $Column startswith '$ScopePrefix/'"
}

function ConvertTo-SpartanAtlasRecord {
    # Copies the named columns of a Resource Graph row into an ordered record. Empty text becomes null.
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param($Row, [Parameter(Mandatory)] [string[]] $Field)
    $record = [ordered]@{}
    foreach ($name in $Field) {
        $value = Get-SpartanAtlasProperty -InputObject $Row -Path $name
        if ($value -is [string] -and $value -eq '') { $value = $null }
        $record[$name] = $value
    }
    $record
}

function ConvertTo-SpartanAtlasContainerSet {
    <#
    Builds the inventory "containers" section from resourcecontainers rows: management
    groups, subscriptions and resource groups. Management groups are taken from each
    subscription's managementGroupAncestorsChain (direct parent first), so the hierarchy
    is complete even when the account cannot read management groups themselves; rows
    for management groups, when Azure returns them, add their names and parents.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param(
        [object[]] $Row = @(),
        # When discovery is narrowed to one resource group, only that one is kept.
        [string] $ResourceGroupName
    )
    $groups = @{}
    $subscriptions = [System.Collections.Generic.List[object]]::new()
    $resourceGroups = [System.Collections.Generic.List[object]]::new()
    $toGroupId = {
        param([string] $nameOrId)
        if (-not $nameOrId) { return $null }
        $script:ManagementGroupIdPrefix + ($nameOrId.TrimEnd('/') -split '/')[-1]
    }
    $addGroup = {
        param([string] $name, [string] $displayName, [string] $parentId)
        if (-not $name) { return }
        $id = & $toGroupId $name
        $key = $id.ToLowerInvariant()
        if (-not $groups.ContainsKey($key)) {
            $groups[$key] = [ordered]@{ id = $id; name = ($id -split '/')[-1]; displayName = $null; parent = $null }
        }
        if ($displayName -and -not $groups[$key].displayName) { $groups[$key].displayName = $displayName }
        if ($parentId -and -not $groups[$key].parent) { $groups[$key].parent = $parentId }
    }

    foreach ($item in @($Row | Where-Object { $null -ne $_ })) {
        $type = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'type')".ToLowerInvariant()
        switch ($type) {
            'microsoft.management/managementgroups' {
                $parent = & $toGroupId "$(Get-SpartanAtlasProperty -InputObject $item -Path 'properties', 'details', 'parent', 'id')"
                & $addGroup "$(Get-SpartanAtlasProperty -InputObject $item -Path 'name')" "$(Get-SpartanAtlasProperty -InputObject $item -Path 'properties', 'displayName')" $parent
            }
            'microsoft.resources/subscriptions' {
                $chain = @(Get-SpartanAtlasProperty -InputObject $item -Path 'properties', 'managementGroupAncestorsChain' | Where-Object { $null -ne $_ })
                $chainIds = @($chain | ForEach-Object { & $toGroupId "$(Get-SpartanAtlasProperty -InputObject $_ -Path 'name')" })
                for ($i = 0; $i -lt $chain.Count; $i++) {
                    $parent = if ($i + 1 -lt $chain.Count) { $chainIds[$i + 1] } else { $null }
                    & $addGroup "$(Get-SpartanAtlasProperty -InputObject $chain[$i] -Path 'name')" "$(Get-SpartanAtlasProperty -InputObject $chain[$i] -Path 'displayName')" $parent
                }
                $state = Get-SpartanAtlasProperty -InputObject $item -Path 'properties', 'state'
                $subscriptions.Add([ordered]@{
                    subscriptionId  = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'subscriptionId')"
                    name            = Get-SpartanAtlasProperty -InputObject $item -Path 'name'
                    state           = if ($state) { "$state" } else { $null }
                    managementGroup = if ($chainIds.Count -gt 0) { $chainIds[0] } else { $null }
                })
            }
            'microsoft.resources/subscriptions/resourcegroups' {
                $name = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'name')"
                if ($ResourceGroupName -and $name -ine $ResourceGroupName) { continue }
                $tags = Get-SpartanAtlasProperty -InputObject $item -Path 'tags'
                $resourceGroups.Add([ordered]@{
                    id             = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'id')"
                    name           = $name
                    subscriptionId = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'subscriptionId')"
                    location       = Get-SpartanAtlasProperty -InputObject $item -Path 'location'
                    tags           = if ($null -ne $tags) { $tags } else { [ordered]@{} }
                })
            }
        }
    }

    [ordered]@{
        managementGroups = @(Get-SpartanAtlasSortedItem -Item @($groups.Values) -Field 'id')
        subscriptions    = @(Get-SpartanAtlasSortedItem -Item $subscriptions.ToArray() -Field 'subscriptionId')
        resourceGroups   = @(Get-SpartanAtlasSortedItem -Item $resourceGroups.ToArray() -Field 'id')
    }
}

function Read-SpartanAtlasContainerSection {
    # Reads management groups, subscriptions and resource groups from the resourcecontainers table.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ResourceGroupName)
    $lines = @(
        'resourcecontainers'
        "| where type in~ ('microsoft.management/managementgroups', 'microsoft.resources/subscriptions', 'microsoft.resources/subscriptions/resourcegroups')"
    )
    if ($ResourceGroupName) {
        Assert-SpartanAtlasResourceGroupName -Name $ResourceGroupName
        $lines += "| where type !~ 'microsoft.resources/subscriptions/resourcegroups' or name =~ '$ResourceGroupName'"
    }
    $lines += '| project id, name, type, location, subscriptionId, tags, properties'
    $lines += '| order by id asc'
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) {
        return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'management groups, subscriptions and resource groups'); Value = $null }
    }
    $set = ConvertTo-SpartanAtlasContainerSet -Row $read.Rows.ToArray() -ResourceGroupName $ResourceGroupName
    $count = $set.managementGroups.Count + $set.subscriptions.Count + $set.resourceGroups.Count
    $section = if ($count -eq 0) { [ordered]@{ status = 'empty' } } else { [ordered]@{ status = 'ok'; count = $count } }
    [pscustomobject]@{ Section = $section; Value = $set }
}

function Select-SpartanAtlasGovernanceRecord {
    <#
    Turns governance rows into records and keeps the ones inside the scope discovery
    was narrowed to: below one resource group (-ScopePrefix), and, with a tag filter,
    only about resources that were read (-ResourceIdSet).
    #>
    [CmdletBinding()]
    param(
        [object[]] $Row = @(),
        [Parameter(Mandatory)] [string[]] $Field,
        [string] $ScopePrefix,
        [System.Collections.Generic.HashSet[string]] $ResourceIdSet
    )
    foreach ($item in @($Row | Where-Object { $null -ne $_ })) {
        $record = ConvertTo-SpartanAtlasRecord -Row $item -Field $Field
        $resourceId = "$($record['resourceId'])"
        if (-not (Test-SpartanAtlasIdInScope -Id $resourceId -ScopePrefix $ScopePrefix)) { continue }
        if ($null -ne $ResourceIdSet -and -not $ResourceIdSet.Contains($resourceId)) { continue }
        $record
    }
}

function Read-SpartanAtlasAdvisorSection {
    # Azure Advisor recommendations, from the advisorresources table.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ScopePrefix, [System.Collections.Generic.HashSet[string]] $ResourceIdSet)
    $lines = @(
        'advisorresources'
        "| where type =~ 'microsoft.advisor/recommendations'"
        '| extend resourceId = tostring(properties.resourceMetadata.resourceId)'
    )
    $lines += @(Get-SpartanAtlasScopeClause -Column 'resourceId' -ScopePrefix $ScopePrefix)
    $lines += '| project id, resourceId, category = tostring(properties.category), impact = tostring(properties.impact), problem = tostring(properties.shortDescription.problem), solution = tostring(properties.shortDescription.solution)'
    $lines += '| order by id asc'
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'Advisor recommendations'); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ advisor = @() } } }
    $records = @(Select-SpartanAtlasGovernanceRecord -Row $read.Rows.ToArray() -Field 'id', 'resourceId', 'category', 'impact', 'problem', 'solution' -ScopePrefix $ScopePrefix -ResourceIdSet $ResourceIdSet)
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ advisor = $records } }
}

function Get-SpartanAtlasStateCount {
    <#
    Counts rows by state for a summary. A row is either a ready count from Azure
    (state, records) or, with a tag filter, one item (state, resourceId) that is
    counted only when it is about a resource that was read.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([object[]] $Row = @(), [string] $ScopePrefix, [System.Collections.Generic.HashSet[string]] $ResourceIdSet)
    $counts = @{}
    $total = 0
    foreach ($item in @($Row | Where-Object { $null -ne $_ })) {
        $total++
        $state = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'state')".ToLowerInvariant()
        $records = Get-SpartanAtlasProperty -InputObject $item -Path 'records'
        if ($null -eq $records) {
            $resourceId = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'resourceId')"
            if (-not (Test-SpartanAtlasIdInScope -Id $resourceId -ScopePrefix $ScopePrefix)) { continue }
            if ($null -ne $ResourceIdSet -and -not $ResourceIdSet.Contains($resourceId)) { continue }
            $records = 1
        }
        $counts[$state] = [long]$counts[$state] + [long]$records
    }
    @{ Counts = $counts; Rows = $total }
}

function Read-SpartanAtlasPolicySection {
    # Azure Policy compliance, from the policyresources table: non-compliant states, and counts over every state.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ScopePrefix, [System.Collections.Generic.HashSet[string]] $ResourceIdSet)
    $label = 'policy states'
    $base = @(
        'policyresources'
        "| where type =~ 'microsoft.policyinsights/policystates'"
        '| extend resourceId = tostring(properties.resourceId), state = tostring(properties.complianceState)'
    )
    $base += @(Get-SpartanAtlasScopeClause -Column 'resourceId' -ScopePrefix $ScopePrefix)
    # Counts come ready from Azure. With a tag filter each state is read (id, resource, state) and counted here.
    $summaryTail = if ($null -ne $ResourceIdSet) { @('| project id, resourceId, state', '| order by id asc') } else { @('| summarize records = count() by state') }
    $summary = Invoke-SpartanAtlasGraphQuery @Graph -Query (($base + $summaryTail) -join "`n")
    if ($summary.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $summary -Label $label); Lists = [ordered]@{} } }
    $counted = Get-SpartanAtlasStateCount -Row $summary.Rows.ToArray() -ScopePrefix $ScopePrefix -ResourceIdSet $ResourceIdSet
    $counts = $counted.Counts
    $policySummary = [ordered]@{ compliant = 0; nonCompliant = 0; exempt = 0; other = 0 }
    foreach ($state in $counts.Keys) {
        $key = switch ($state) { 'compliant' { 'compliant' } 'noncompliant' { 'nonCompliant' } 'exempt' { 'exempt' } default { 'other' } }
        $policySummary[$key] = [long]$policySummary[$key] + [long]$counts[$state]
    }
    if ($counted.Rows -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ policy = @(); policySummary = $policySummary } } }

    $lines = $base + @(
        "| where state =~ 'NonCompliant'"
        '| project id, resourceId, complianceState = state, policyAssignmentName = tostring(properties.policyAssignmentName), policyAssignmentId = tostring(properties.policyAssignmentId), policyDefinitionName = tostring(properties.policyDefinitionName), policyDefinitionAction = tostring(properties.policyDefinitionAction)'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label $label); Lists = [ordered]@{} } }
    $fields = 'id', 'resourceId', 'complianceState', 'policyAssignmentName', 'policyAssignmentId', 'policyDefinitionName', 'policyDefinitionAction'
    $records = @(Select-SpartanAtlasGovernanceRecord -Row $read.Rows.ToArray() -Field $fields -ScopePrefix $ScopePrefix -ResourceIdSet $ResourceIdSet |
        Where-Object { "$($_['complianceState'])" -ieq 'NonCompliant' })
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ policy = $records; policySummary = $policySummary } }
}

function Read-SpartanAtlasSecuritySection {
    # Microsoft Defender for Cloud assessments, from the securityresources table: unhealthy ones, and counts by status.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ScopePrefix, [System.Collections.Generic.HashSet[string]] $ResourceIdSet)
    $label = 'Defender for Cloud assessments'
    $base = @(
        'securityresources'
        "| where type =~ 'microsoft.security/assessments'"
        '| extend resourceId = tostring(coalesce(properties.resourceDetails.Id, properties.resourceDetails.id, properties.resourceDetails.ResourceId)), state = tostring(properties.status.code)'
    )
    $base += @(Get-SpartanAtlasScopeClause -Column 'resourceId' -ScopePrefix $ScopePrefix)
    $summaryTail = if ($null -ne $ResourceIdSet) { @('| project id, resourceId, state', '| order by id asc') } else { @('| summarize records = count() by state') }
    $summary = Invoke-SpartanAtlasGraphQuery @Graph -Query (($base + $summaryTail) -join "`n")
    if ($summary.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $summary -Label $label); Lists = [ordered]@{} } }
    if ($summary.Rows.Count -eq 0) {
        return [pscustomobject]@{
            Section = [ordered]@{ status = 'unavailable'; message = 'Defender for Cloud returned no assessments. It may not be enabled on these subscriptions.' }
            Lists   = [ordered]@{}
        }
    }
    $counts = (Get-SpartanAtlasStateCount -Row $summary.Rows.ToArray() -ScopePrefix $ScopePrefix -ResourceIdSet $ResourceIdSet).Counts
    $securitySummary = [ordered]@{
        healthy       = [long]$counts['healthy']
        unhealthy     = [long]$counts['unhealthy']
        notApplicable = [long]$counts['notapplicable']
    }

    $lines = $base + @(
        "| where state =~ 'Unhealthy'"
        '| project id, resourceId, name = tostring(properties.displayName), severity = tostring(properties.metadata.severity), status = state, description = substring(tostring(properties.metadata.description), 0, 300)'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label $label); Lists = [ordered]@{} } }
    $records = @(Select-SpartanAtlasGovernanceRecord -Row $read.Rows.ToArray() -Field 'id', 'resourceId', 'name', 'severity', 'status', 'description' -ScopePrefix $ScopePrefix -ResourceIdSet $ResourceIdSet |
        Where-Object { "$($_['status'])" -ieq 'Unhealthy' })
    foreach ($record in $records) {
        $text = $record['description']
        if ($text -is [string] -and $text.Length -gt 300) { $record['description'] = $text.Substring(0, 300) }
    }
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ security = $records; securitySummary = $securitySummary } }
}

function Read-SpartanAtlasRoleAssignmentSection {
    <#
    Role assignments from the authorizationresources table, with the role name added
    from the role definitions (matched by role definition ID, ignoring letter case).
    Principal names are not read. For one resource group, keeps assignments made on
    the group, inside it, or above it (its subscription and management groups).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [hashtable] $Graph,
        [string] $ScopePrefix,
        # IDs of the management groups above the subscription, when known.
        [string[]] $AncestorGroupId
    )
    $label = 'role assignments'
    $lines = @(
        'authorizationresources'
        "| where type =~ 'microsoft.authorization/roleassignments'"
        '| project id, scope = tostring(properties.scope), principalId = tostring(properties.principalId), principalType = tostring(properties.principalType), roleDefinitionId = tostring(properties.roleDefinitionId)'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label $label); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ roleAssignments = @() } } }

    $definitionLines = @(
        'authorizationresources'
        "| where type =~ 'microsoft.authorization/roledefinitions'"
        '| project id, roleName = tostring(properties.roleName)'
        '| order by id asc'
    )
    $definitions = Invoke-SpartanAtlasGraphQuery @Graph -Query ($definitionLines -join "`n")
    $byId = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $byGuid = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    if (-not $definitions.Failed) {
        foreach ($definition in $definitions.Rows) {
            $id = "$(Get-SpartanAtlasProperty -InputObject $definition -Path 'id')"
            $roleName = "$(Get-SpartanAtlasProperty -InputObject $definition -Path 'roleName')"
            if (-not $id -or -not $roleName) { continue }
            $byId[$id] = $roleName
            # The same role is listed under each scope it is read from; its last segment is the same everywhere.
            $last = ($id.TrimEnd('/') -split '/')[-1]
            if (-not $byGuid.ContainsKey($last)) { $byGuid[$last] = $roleName }
        }
    }

    $records = [System.Collections.Generic.List[object]]::new()
    foreach ($item in $read.Rows) {
        $record = ConvertTo-SpartanAtlasRecord -Row $item -Field 'id', 'scope', 'principalId', 'principalType', 'roleDefinitionId'
        $scope = "$($record['scope'])"
        if ($ScopePrefix) {
            $inside = Test-SpartanAtlasIdInScope -Id $scope -ScopePrefix $ScopePrefix
            $above = $scope -eq '/' -or ($scope -and (Test-SpartanAtlasIdInScope -Id $ScopePrefix -ScopePrefix $scope))
            if (-not $above -and $scope.StartsWith($script:ManagementGroupIdPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                # A management group is above the resource group when it is one of the subscription's ancestors.
                $above = $null -eq $AncestorGroupId -or @($AncestorGroupId | Where-Object { $_ -ieq $scope.TrimEnd('/') }).Count -gt 0
            }
            if (-not $inside -and -not $above) { continue }
        }
        $definitionId = "$($record['roleDefinitionId'])"
        $roleName = $null
        if ($definitionId) {
            $found = $null
            if ($byId.TryGetValue($definitionId, [ref] $found)) { $roleName = $found }
            elseif ($byGuid.TryGetValue(($definitionId.TrimEnd('/') -split '/')[-1], [ref] $found)) { $roleName = $found }
        }
        $record['roleName'] = $roleName
        $records.Add($record)
    }
    $section = [ordered]@{ status = 'ok'; count = $records.Count }
    if ($definitions.Failed) { $section.message = 'Role names could not be read, so each assignment shows its role definition ID only.' }
    [pscustomobject]@{ Section = $section; Lists = [ordered]@{ roleAssignments = $records.ToArray() } }
}

function Get-SpartanAtlasRetryAfter {
    <#
    The number of seconds a throttled answer asks the caller to wait, or nothing when
    it does not say. Reads Retry-After and every header whose name ends in
    -retry-after (Cost Management uses
    x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after) and returns the longest.
    Accepts the headers Invoke-AzRestMethod returns or a name -> value table.
    #>
    [CmdletBinding()]
    param($Headers)
    if ($null -eq $Headers) { return }
    $pairs = if ($Headers -is [System.Collections.IDictionary]) { $Headers.GetEnumerator() } else { $Headers }
    $longest = $null
    foreach ($pair in $pairs) {
        if ($null -eq $pair -or -not $pair.PSObject.Properties['Key']) { continue }
        if ("$($pair.Key)" -notmatch '(?i)(^|-)retry-after$') { continue }
        foreach ($value in @($pair.Value)) {
            $seconds = 0.0
            if (-not [double]::TryParse("$value".Trim(), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref] $seconds)) { continue }
            if ($seconds -lt 0 -or $seconds -gt 86400) { continue }
            $whole = [int][Math]::Ceiling($seconds)
            if ($null -eq $longest -or $whole -gt $longest) { $longest = $whole }
        }
    }
    $longest
}

function Invoke-SpartanAtlasRestRead {
    <#
    Sends one read-only request through Invoke-AzRestMethod (Az.Accounts) and returns
    the answer as data: Ok, Status, Body, or Kind, Code and Detail when it failed. It
    never throws. Used only for reads: the three Azure offers as POST (the Cost
    Management query, Microsoft Graph getByIds and the Log Analytics query) and the
    GET that lists management locks. None changes anything. No other method is accepted.
    A throttled (429) or temporarily unavailable (503) answer is retried after the
    time the service asks for, at most $script:MaxRestRetries times and never after a
    wait longer than $script:MaxRetryWaitSeconds, so it cannot loop without end.
    #>
    [CmdletBinding()]
    param(
        # A path on Azure Resource Manager, without the host name.
        [string] $Path,
        # A full address, for Microsoft Graph.
        [string] $Uri,
        # The query, for a POST. A GET sends none.
        [string] $Payload,
        [ValidateSet('POST', 'GET')] [string] $Method = 'POST',
        # With -Uri: the service the sign-in token is for, when it is not Microsoft Graph (Log Analytics).
        [string] $ResourceId,
        # What is being called, for the verbose log: 'Cost Management'.
        [string] $Service = 'Azure'
    )
    $result = [pscustomobject]@{ Ok = $false; Status = 0; Body = $null; Kind = $null; Code = $null; Detail = $null; RetryAfter = $null; Thrown = $false; ErrorText = $null }
    $call = @{ Method = $Method; Confirm = $false; ErrorAction = 'Stop' }
    if ($Method -eq 'POST') { $call.Payload = $Payload }
    if ($Uri) { $call.Uri = $Uri; if ($ResourceId) { $call.ResourceId = $ResourceId } } else { $call.Path = $Path }
    $attempt = 0
    while ($true) {
        $response = $null
        try { $response = Invoke-AzRestMethod @call }
        catch {
            $result.Thrown = $true
            $result.Kind = Get-SpartanAtlasErrorKind -ErrorRecord $_
            $result.Detail = @($_.Exception.Message, "$($_.Exception.InnerException)", "$($_.ErrorDetails)") -join ' '
            return $result
        }
        $status = 0
        if ($null -ne $response -and $response.PSObject.Properties['StatusCode']) { $status = [int]$response.StatusCode }
        $content = if ($null -ne $response -and $response.PSObject.Properties['Content']) { "$($response.Content)" } else { '' }
        $result.Status = $status
        if ($status -ge 200 -and $status -lt 300) {
            if ($content.Trim()) {
                try { $result.Body = $content | ConvertFrom-Json -Depth 64 }
                catch {
                    $result.Kind = 'other'
                    $result.Detail = "$Service returned an answer that is not valid JSON."
                    return $result
                }
            }
            $result.Ok = $true
            return $result
        }
        if ($status -eq 429 -or $status -eq 503) {
            $headers = if ($response.PSObject.Properties['Headers']) { $response.Headers } else { $null }
            $asked = Get-SpartanAtlasRetryAfter -Headers $headers
            $seconds = if ($null -ne $asked) { [Math]::Max(1, $asked) } else { $script:ThrottleRetryDelays[[Math]::Min($attempt, $script:ThrottleRetryDelays.Count - 1)] }
            if ($attempt -lt $script:MaxRestRetries -and $seconds -le $script:MaxRetryWaitSeconds) {
                $attempt++
                Write-Verbose "SpartanAtlas: $Service answered $status; waiting $seconds seconds before retry $attempt of $($script:MaxRestRetries)."
                Wait-SpartanAtlasRetry -Seconds $seconds
                continue
            }
            $result.Kind = 'throttled'
            $result.RetryAfter = $asked
            $result.Detail = "$Service answered $status."
            return $result
        }
        # Any other answer is an error. Azure and Graph both describe it as { "error": { "code", "message" } }.
        $code = $null
        $message = $null
        # The whole error as text, for a caller that must tell one cause from another. Never written to the inventory.
        $result.ErrorText = $content
        if ($content.Trim()) {
            try {
                $parsed = $content | ConvertFrom-Json -Depth 64
                $code = Get-SpartanAtlasProperty -InputObject $parsed -Path 'error', 'code'
                $message = Get-SpartanAtlasProperty -InputObject $parsed -Path 'error', 'message'
            }
            catch { $message = $null }
        }
        $result.Code = if ($code) { "$code" } else { $null }
        $firstLine = if ($message) { "$message" } else { "$Service answered $status." }
        $result.Detail = if ($code) { "$firstLine`nCode: $code" } else { $firstLine }
        $result.Kind = if ($status -eq 401 -or $status -eq 403) { 'permission' } else { 'other' }
        return $result
    }
}

function Get-SpartanAtlasCostPeriod {
    <#
    The dates a -CostPeriod name covers, in UTC, which is how Cost Management counts
    days. LastMonth is the last full calendar month, MonthToDate is the first of this
    month up to today, Last30Days is the 30 full days that ended yesterday. Timeframe
    is the Cost Management name for the period, or Custom when the dates are sent.
    #>
    [CmdletBinding()]
    param(
        [ValidateSet('LastMonth', 'MonthToDate', 'Last30Days')] [string] $Name = 'LastMonth',
        [datetime] $Now = [DateTime]::UtcNow
    )
    $today = [datetime]::new($Now.Year, $Now.Month, $Now.Day, 0, 0, 0, [System.DateTimeKind]::Utc)
    $firstOfMonth = [datetime]::new($Now.Year, $Now.Month, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
    switch ($Name) {
        'MonthToDate' { $from = $firstOfMonth; $to = $today; $timeframe = 'MonthToDate' }
        'Last30Days' { $from = $today.AddDays(-30); $to = $today.AddDays(-1); $timeframe = 'Custom' }
        default { $from = $firstOfMonth.AddMonths(-1); $to = $firstOfMonth.AddDays(-1); $timeframe = 'TheLastMonth' }
    }
    $invariant = [System.Globalization.CultureInfo]::InvariantCulture
    [pscustomobject]@{
        Name      = $Name
        From      = $from.ToString('yyyy-MM-dd', $invariant)
        To        = $to.ToString('yyyy-MM-dd', $invariant)
        Timeframe = $timeframe
    }
}

function New-SpartanAtlasCostQueryBody {
    <#
    The body of the Cost Management query: actual cost for the period, not split by
    day, summed per resource ID and service name. A query may group by at most two
    columns, which is exactly these two. -CostType Amortized asks for amortized cost
    (reservations and savings plans spread over the time they cover) instead of
    actual cost. -Total asks for the total only, with no grouping.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)] $Period,
        [ValidateSet('Actual', 'Amortized')] [string] $CostType = 'Actual',
        [switch] $Total
    )
    $body = [ordered]@{ type = if ($CostType -eq 'Amortized') { 'AmortizedCost' } else { 'ActualCost' }; timeframe = $Period.Timeframe }
    if ($Period.Timeframe -eq 'Custom') {
        $body.timePeriod = [ordered]@{ from = "$($Period.From)T00:00:00+00:00"; to = "$($Period.To)T23:59:59+00:00" }
    }
    $body.dataset = [ordered]@{
        granularity = 'None'
        aggregation = [ordered]@{ totalCost = [ordered]@{ name = 'PreTaxCost'; function = 'Sum' } }
    }
    if (-not $Total) {
        $body.dataset.grouping = @(
            [ordered]@{ type = 'Dimension'; name = 'ResourceId' }
            [ordered]@{ type = 'Dimension'; name = 'ServiceName' }
        )
    }
    $body | ConvertTo-Json -Depth 10 -Compress
}

function Get-SpartanAtlasCostFailure {
    <#
    Turns a failed cost read into a section status (denied, unavailable or error) and
    a plain message. Azure's own text goes through Protect-SpartanAtlasMessage.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)] $Result)
    $detail = Protect-SpartanAtlasMessage -Text $Result.Detail
    $code = "$($Result.Code)"
    $text = "$($Result.Detail)"
    $unsupported = 'Cost Management does not offer cost for this type of subscription (for example sponsorship, student and classic CSP offers).'
    if ($Result.Kind -eq 'throttled') {
        $wait = if ($null -ne $Result.RetryAfter) { " It asked to wait $($Result.RetryAfter) seconds." } else { '' }
        return [pscustomobject]@{ Status = 'error'; Throttled = $true; Message = "Cost Management kept throttling the request; it allows a limited number of queries for the whole directory.$wait Wait, then run discovery again." }
    }
    if ($Result.Kind -eq 'authentication') {
        return [pscustomobject]@{ Status = 'error'; Throttled = $false; Message = 'The Azure session is missing or expired. Run npm run signin, then try again.' }
    }
    if ($code -in 'AccountCostDisabled', 'DepartmentCostDisabled') {
        return [pscustomobject]@{ Status = 'denied'; Throttled = $false; Message = 'The Enterprise Agreement administrator has not turned on "view charges" for this account, so cost cannot be read.' }
    }
    if ($code -in 'SubscriptionTypeNotSupported', 'DisallowedOperation', 'IndirectCostDisabled') {
        return [pscustomobject]@{ Status = 'unavailable'; Throttled = $false; Message = "$unsupported Detail: $detail" }
    }
    if ($Result.Kind -eq 'permission' -or $code -in 'AuthorizationFailed', 'RBACAccessDenied', 'BillingAccessDenied', 'Unauthorized') {
        return [pscustomobject]@{ Status = 'denied'; Throttled = $false; Message = 'The account cannot read cost. Ask for the Cost Management Reader role on the subscription; with an Enterprise Agreement the administrator must also turn on "AO view charges".' }
    }
    if ($text -match '(?i)offer (type|id)|subscription type|not supported|unsupported') {
        return [pscustomobject]@{ Status = 'unavailable'; Throttled = $false; Message = "$unsupported Detail: $detail" }
    }
    if ($Result.Status -eq 404 -or $code -in 'SubscriptionNotFound', 'NotFound') {
        return [pscustomobject]@{ Status = 'unavailable'; Throttled = $false; Message = "Cost Management has no cost for this subscription: its type may not be supported, or it was created less than 48 hours ago. Detail: $detail" }
    }
    [pscustomobject]@{ Status = 'error'; Throttled = $false; Message = "Reading cost failed. Detail: $detail" }
}

function Read-SpartanAtlasSubscriptionCost {
    <#
    Reads the cost rows of one subscription from the Cost Management query API,
    following nextLink until the last page. Returns Failed with the answer that failed,
    or Rows: one per resource ID and service, with Id, Service, Cost (decimal, as Azure
    returned it) and Currency. When any page fails, no row of the subscription is
    kept, so a subscription is never recorded with part of its cost.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [string] $SubscriptionId,
        [Parameter(Mandatory)] [string] $Body,
        # Ask at the scope of this resource group instead of the whole subscription.
        [string] $ResourceGroupName,
        # The query has no grouping: rows carry a cost and a currency only.
        [switch] $Total
    )
    $out = [pscustomobject]@{ Failed = $false; Result = $null; Rows = [System.Collections.Generic.List[object]]::new(); Pages = 0 }
    $fail = {
        param([string] $detail)
        $out.Failed = $true
        $out.Result = [pscustomobject]@{ Ok = $false; Status = 0; Kind = 'other'; Code = $null; Detail = $detail; RetryAfter = $null }
        $out.Rows.Clear()
        $out
    }
    $scopePath = "/subscriptions/$SubscriptionId"
    if ($ResourceGroupName) { $scopePath += "/resourceGroups/$([uri]::EscapeDataString($ResourceGroupName))" }
    $base = "$scopePath/providers/Microsoft.CostManagement/query"
    $path = "$base`?api-version=$($script:CostApiVersion)"
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    while ($path) {
        if ($out.Pages -ge $script:MaxCostPages) { return (& $fail "Cost Management returned more than $($script:MaxCostPages) pages.") }
        [void]$seen.Add($path)
        $out.Pages++
        $read = Invoke-SpartanAtlasRestRead -Path $path -Payload $Body -Service 'Cost Management'
        if (-not $read.Ok) {
            $out.Failed = $true
            $out.Result = $read
            $out.Rows.Clear()
            return $out
        }
        $properties = Get-SpartanAtlasProperty -InputObject $read.Body -Path 'properties'
        $rows = @(Get-SpartanAtlasProperty -InputObject $properties -Path 'rows' | Where-Object { $null -ne $_ })
        if ($rows.Count -gt 0) {
            $index = @{}
            $columns = @(Get-SpartanAtlasProperty -InputObject $properties -Path 'columns')
            for ($i = 0; $i -lt $columns.Count; $i++) {
                $columnName = "$(Get-SpartanAtlasProperty -InputObject $columns[$i] -Path 'name')".ToLowerInvariant()
                if ($columnName -and -not $index.ContainsKey($columnName)) { $index[$columnName] = $i }
            }
            $costAt = @('pretaxcost', 'cost', 'totalcost' | Where-Object { $index.ContainsKey($_) } | ForEach-Object { $index[$_] } | Select-Object -First 1)
            if ($costAt.Count -eq 0 -or (-not $Total -and -not $index.ContainsKey('resourceid'))) {
                return (& $fail 'Cost Management returned columns SpartanAtlas does not recognize (no cost or no ResourceId column).')
            }
            $idAt = if ($index.ContainsKey('resourceid')) { $index['resourceid'] } else { [int]::MaxValue }
            $serviceAt = if ($index.ContainsKey('servicename')) { $index['servicename'] } else { -1 }
            $currencyAt = if ($index.ContainsKey('currency')) { $index['currency'] } else { -1 }
            foreach ($row in $rows) {
                $cells = @($row)
                $amount = [decimal]0
                $raw = if ($costAt[0] -lt $cells.Count) { $cells[$costAt[0]] } else { $null }
                # A cost that is missing or not a number is never replaced by a guess.
                if ($null -eq $raw -or -not [decimal]::TryParse(([string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{0}', $raw)), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref] $amount)) {
                    return (& $fail 'Cost Management returned a cost that is not a number.')
                }
                $service = if ($serviceAt -ge 0 -and $serviceAt -lt $cells.Count -and "$($cells[$serviceAt])") { "$($cells[$serviceAt])" } else { $null }
                $currency = if ($currencyAt -ge 0 -and $currencyAt -lt $cells.Count -and "$($cells[$currencyAt])") { "$($cells[$currencyAt])" } else { $null }
                $out.Rows.Add([pscustomobject]@{
                    Id       = if ($idAt -lt $cells.Count) { "$($cells[$idAt])" } else { '' }
                    Service  = $service
                    Cost     = $amount
                    Currency = $currency
                })
            }
        }
        $next = "$(Get-SpartanAtlasProperty -InputObject $properties -Path 'nextLink')"
        $path = $null
        if ($next) {
            # The next page is asked from Azure Resource Manager again, by path, so the
            # request can never be sent to another host whatever the link says.
            $link = $null
            $relative = if ([uri]::TryCreate($next, [System.UriKind]::Absolute, [ref] $link) -and $link.Scheme -eq 'https') { $link.PathAndQuery } else { $null }
            if (-not $relative -or -not $relative.StartsWith("$base`?", [System.StringComparison]::OrdinalIgnoreCase)) {
                return (& $fail 'Cost Management returned a link to the next page that is not a cost query for this subscription.')
            }
            if ($seen.Contains($relative)) { return (& $fail 'Cost Management returned the same next page twice.') }
            $path = $relative
        }
    }
    $out
}

function Test-SpartanAtlasIdInSet {
    # True when an Azure ID, or a resource above it, is in the set (a cost row can name a child of a resource that was read).
    [CmdletBinding()]
    [OutputType([bool])]
    param([string] $Id, [Parameter(Mandatory)] [AllowEmptyCollection()] [System.Collections.Generic.HashSet[string]] $Set)
    $candidate = "$Id".TrimEnd('/')
    $guard = 0
    while ($candidate -and $guard -lt 64) {
        if ($Set.Contains($candidate)) { return $true }
        $cut = $candidate.LastIndexOf('/')
        if ($cut -le 0) { break }
        $candidate = $candidate.Substring(0, $cut)
        $guard++
    }
    $false
}

function Read-SpartanAtlasCostSection {
    <#
    Actual cost per resource and service for a period, read from the Cost Management
    query API one subscription at a time. A subscription that cannot be read is
    counted and explained in the message; the others are kept. Once Cost Management
    keeps throttling, the remaining subscriptions are not asked, because the limit is
    shared by the whole directory. Amounts are Azure's own, rounded to four decimals.
    #>
    [CmdletBinding()]
    param(
        [string[]] $SubscriptionId = @(),
        [Parameter(Mandatory)] $Period,
        [ValidateSet('Actual', 'Amortized')] [string] $CostType = 'Actual',
        # Read cost at the scope of this resource group (one subscription), not of the subscription.
        [string] $ResourceGroupName,
        # Keep only rows for resources in or below this resource group.
        [string] $ScopePrefix,
        # Keep only rows for resources that were read (discovery narrowed by tag, type or region).
        [System.Collections.Generic.HashSet[string]] $ResourceIdSet,
        # What the resources were narrowed to, as it reads in the message.
        [string] $NarrowedTo = 'tagged resources'
    )
    $ids = @($SubscriptionId | Where-Object { $_ })
    if ($ids.Count -eq 0) {
        return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'No subscription is known for this scope, so cost was not read.' }; Value = $null; ReadSubscriptionId = @(); Stopped = $false }
    }
    $body = New-SpartanAtlasCostQueryBody -Period $Period -CostType $CostType
    $readIds = [System.Collections.Generic.List[string]]::new()
    $accounts = [System.Collections.Generic.List[object]]::new()
    $merged = [ordered]@{}
    $failures = [ordered]@{}
    $readCount = 0
    $returned = 0
    $withoutId = 0
    $outside = 0
    $withoutRows = 0
    $skipped = 0
    $stopped = $false
    $position = 0
    foreach ($id in $ids) {
        $position++
        if ($stopped) { $skipped++; continue }
        Write-SpartanAtlasProgress -Status "subscription $position of $($ids.Count)"
        $read = Read-SpartanAtlasSubscriptionCost -SubscriptionId $id -Body $body -ResourceGroupName $ResourceGroupName
        if ($read.Failed) {
            $failure = Get-SpartanAtlasCostFailure -Result $read.Result
            if (-not $failures.Contains($failure.Status)) { $failures[$failure.Status] = [pscustomobject]@{ Subscriptions = 0; Message = $failure.Message } }
            $failures[$failure.Status].Subscriptions++
            if ($failure.Throttled) { $stopped = $true }
            continue
        }
        $readCount++
        $readIds.Add($id)
        $returned += $read.Rows.Count
        if ($read.Rows.Count -eq 0) { $withoutRows++; continue }
        # The total is everything Azure returned for the subscription, before any narrowing.
        $totals = [ordered]@{}
        foreach ($row in $read.Rows) {
            $currencyKey = "$($row.Currency)"
            if (-not $totals.Contains($currencyKey)) { $totals[$currencyKey] = [pscustomobject]@{ Currency = $row.Currency; Total = [decimal]0 } }
            $totals[$currencyKey].Total += $row.Cost
            if (-not $row.Id) { $withoutId++; continue }
            if ($ScopePrefix -and -not (Test-SpartanAtlasIdInScope -Id $row.Id -ScopePrefix $ScopePrefix)) { $outside++; continue }
            if ($null -ne $ResourceIdSet -and -not (Test-SpartanAtlasIdInSet -Id $row.Id -Set $ResourceIdSet)) { $outside++; continue }
            $key = "$id|$($row.Id)|$($row.Service)|$currencyKey".ToLowerInvariant()
            if ($merged.Contains($key)) { $merged[$key].Cost += $row.Cost }
            else { $merged[$key] = [pscustomobject]@{ SortKey = "$($row.Id)`t$($row.Service)`t$currencyKey`t$id"; Id = $row.Id; SubscriptionId = $id; Service = $row.Service; Cost = $row.Cost; Currency = $row.Currency } }
        }
        foreach ($currencyKey in $totals.Keys) {
            $account = [ordered]@{ subscriptionId = $id; scope = if ($ResourceGroupName) { 'resourceGroup' } else { 'subscription' } }
            if ($ResourceGroupName) { $account.resourceGroup = $ResourceGroupName }
            $account.currency = $totals[$currencyKey].Currency
            $account.total = [double][Math]::Round($totals[$currencyKey].Total, 4)
            $accounts.Add($account)
        }
    }

    $resources = @(Get-SpartanAtlasSortedItem -Item @($merged.Values) -Field 'SortKey' | ForEach-Object {
        [ordered]@{ id = $_.Id; subscriptionId = $_.SubscriptionId; service = $_.Service; cost = [double][Math]::Round($_.Cost, 4); currency = $_.Currency }
    })

    $notes = [System.Collections.Generic.List[string]]::new()
    $failedCount = 0
    foreach ($status in $failures.Keys) { $failedCount += $failures[$status].Subscriptions }
    if ($failedCount -gt 0 -or $skipped -gt 0) {
        $notes.Add("Cost was read for $readCount of $($ids.Count) subscriptions.")
        foreach ($status in $failures.Keys) { $notes.Add("$($failures[$status].Subscriptions) $status`: $($failures[$status].Message)") }
        if ($skipped -gt 0) { $notes.Add("$skipped not asked after the throttling.") }
    }
    if ($readCount -gt 0) {
        if ($withoutRows -gt 0) { $notes.Add("$withoutRows of the subscriptions read had no cost in the period.") }
        if ($ResourceGroupName) {
            $notes.Add("Cost was read at the scope of resource group '$ResourceGroupName': each total is the total of that resource group, not of the subscription.")
            if ($null -ne $ResourceIdSet) { $notes.Add("Discovery was narrowed to $NarrowedTo, so only the cost of resources that were read is listed ($outside other rows left out).") }
        }
        elseif ($ScopePrefix -or $null -ne $ResourceIdSet) {
            $what = if ($ScopePrefix) { 'one resource group' } else { $NarrowedTo }
            $notes.Add("Discovery was narrowed to $what, so only the cost of resources that were read is listed ($outside other rows left out). Each total is for the whole subscription.")
        }
        if ($withoutId -gt 0) { $notes.Add("$withoutId rows have no resource ID (for example purchases); they count toward the totals and are not listed.") }
    }

    $section = [ordered]@{}
    if ($readCount -eq $ids.Count) { $section.status = if ($returned -eq 0) { 'empty' } else { 'ok' } }
    else { $section.status = if ($failures.Count -eq 1) { @($failures.Keys)[0] } else { 'error' } }
    if ($readCount -gt 0 -and $section.status -ne 'empty') { $section.count = $resources.Count }
    if ($notes.Count -gt 0) { $section.message = $notes -join ' ' }
    $value = $null
    if ($readCount -gt 0) {
        $value = [ordered]@{
            kind          = $CostType.ToLowerInvariant()
            period        = [ordered]@{ name = $Period.Name; from = $Period.From; to = $Period.To }
            subscriptions = $accounts.ToArray()
            resources     = $resources
        }
    }
    [pscustomobject]@{ Section = $section; Value = $value; ReadSubscriptionId = $readIds.ToArray(); Stopped = $stopped }
}

function Get-SpartanAtlasCostHistoryMonth {
    # The full calendar months before the current one, oldest first, as periods to ask Cost Management for (UTC).
    [CmdletBinding()]
    param(
        [ValidateRange(0, 12)] [int] $Months = 0,
        [datetime] $Now = [DateTime]::UtcNow
    )
    $firstOfMonth = [datetime]::new($Now.Year, $Now.Month, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
    $invariant = [System.Globalization.CultureInfo]::InvariantCulture
    for ($back = $Months; $back -ge 1; $back--) {
        $from = $firstOfMonth.AddMonths(-$back)
        [pscustomobject]@{
            Name      = 'Month'
            From      = $from.ToString('yyyy-MM-dd', $invariant)
            To        = $from.AddMonths(1).AddDays(-1).ToString('yyyy-MM-dd', $invariant)
            Timeframe = 'Custom'
        }
    }
}

function Read-SpartanAtlasCostHistorySection {
    <#
    The total cost of each subscription for each of the last full calendar months,
    for a trend. One small query (a total, no grouping) per subscription and month,
    which Cost Management counts as one query unit each. A subscription that fails is
    not asked for its remaining months, and once Cost Management keeps throttling
    nothing more is asked; the months already read are kept and the message says what
    is missing. A month without cost has no record: it is never written as zero.
    #>
    [CmdletBinding()]
    param(
        [string[]] $SubscriptionId = @(),
        [Parameter(Mandatory)] [object[]] $Month,
        [ValidateSet('Actual', 'Amortized')] [string] $CostType = 'Actual',
        # Ask at the scope of this resource group instead of the whole subscription.
        [string] $ResourceGroupName
    )
    $ids = @($SubscriptionId | Where-Object { $_ })
    $months = @($Month | Where-Object { $null -ne $_ })
    $records = [System.Collections.Generic.List[object]]::new()
    $failures = [ordered]@{}
    $asked = 0
    $answered = 0
    $withoutCost = 0
    $stopped = $false
    foreach ($id in $ids) {
        foreach ($period in $months) {
            if ($stopped) { break }
            $asked++
            $body = New-SpartanAtlasCostQueryBody -Period $period -CostType $CostType -Total
            $read = Read-SpartanAtlasSubscriptionCost -SubscriptionId $id -Body $body -Total -ResourceGroupName $ResourceGroupName
            if ($read.Failed) {
                $failure = Get-SpartanAtlasCostFailure -Result $read.Result
                if (-not $failures.Contains($failure.Status)) { $failures[$failure.Status] = [pscustomobject]@{ Subscriptions = 0; Message = $failure.Message } }
                $failures[$failure.Status].Subscriptions++
                if ($failure.Throttled) { $stopped = $true }
                # The rest of this subscription's months would fail the same way.
                break
            }
            $answered++
            $totals = [ordered]@{}
            foreach ($row in $read.Rows) {
                $currencyKey = "$($row.Currency)"
                if (-not $totals.Contains($currencyKey)) { $totals[$currencyKey] = [pscustomobject]@{ Currency = $row.Currency; Total = [decimal]0 } }
                $totals[$currencyKey].Total += $row.Cost
            }
            if ($totals.Count -eq 0) { $withoutCost++ }
            foreach ($currencyKey in $totals.Keys) {
                $record = [ordered]@{ from = $period.From; to = $period.To; subscriptionId = $id; scope = if ($ResourceGroupName) { 'resourceGroup' } else { 'subscription' } }
                if ($ResourceGroupName) { $record.resourceGroup = $ResourceGroupName }
                $record.currency = $totals[$currencyKey].Currency
                $record.total = [double][Math]::Round($totals[$currencyKey].Total, 4)
                $records.Add([pscustomobject]@{
                    SortKey = "$($period.From)`t$id`t$currencyKey"
                    Record  = $record
                })
            }
        }
    }
    $expected = $ids.Count * $months.Count
    $history = @(Get-SpartanAtlasSortedItem -Item $records.ToArray() -Field 'SortKey' | ForEach-Object { $_.Record })
    $notes = [System.Collections.Generic.List[string]]::new()
    if ($answered -lt $expected) {
        $notes.Add("The monthly totals were read for $answered of $expected subscription months.")
        foreach ($status in $failures.Keys) { $notes.Add("$($failures[$status].Subscriptions) subscriptions $status`: $($failures[$status].Message)") }
        if ($stopped) { $notes.Add('Nothing more was asked after the throttling.') }
    }
    if ($withoutCost -gt 0) { $notes.Add("$withoutCost subscription months had no cost and have no record.") }
    $section = [ordered]@{}
    if ($expected -eq 0) { $section.status = 'unavailable'; $notes.Add('No subscription could be asked for its monthly totals.') }
    elseif ($answered -eq $expected) { $section.status = if ($history.Count -eq 0) { 'empty' } else { 'ok' } }
    else { $section.status = if ($failures.Count -eq 1) { @($failures.Keys)[0] } else { 'error' } }
    if ($answered -gt 0 -and $section.status -ne 'empty') { $section.count = $history.Count }
    if ($notes.Count -gt 0) { $section.message = $notes -join ' ' }
    [pscustomobject]@{ Section = $section; Value = if ($answered -gt 0) { $history } else { $null } }
}

function Test-SpartanAtlasScopeKept {
    <#
    Whether a governance item made at -Scope belongs in a narrowed inventory. Without
    narrowing, always. For one resource group: the scope is the group, inside it, or
    above it (its subscription, a management group above it, or the root). With a tag
    filter: a scope that is a single resource is kept only when that resource was read.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param(
        [string] $Scope,
        [string] $ScopePrefix,
        [string[]] $AncestorGroupId,
        [System.Collections.Generic.HashSet[string]] $ResourceIdSet
    )
    $at = "$Scope".TrimEnd('/')
    if ($ScopePrefix) {
        $inside = Test-SpartanAtlasIdInScope -Id $at -ScopePrefix $ScopePrefix
        $above = "$Scope" -eq '/' -or ($at -and (Test-SpartanAtlasIdInScope -Id $ScopePrefix -ScopePrefix $at))
        if (-not $above -and $at.StartsWith($script:ManagementGroupIdPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $above = $null -eq $AncestorGroupId -or @($AncestorGroupId | Where-Object { $_ -ieq $at }).Count -gt 0
        }
        if (-not $inside -and -not $above) { return $false }
    }
    if ($null -ne $ResourceIdSet -and $at -match '(?i)/resourceGroups/[^/]+/providers/') {
        return (Test-SpartanAtlasIdInSet -Id $at -Set $ResourceIdSet)
    }
    $true
}

function Get-SpartanAtlasParentScope {
    # The scope an item was created at, from its own ID: everything before /providers/<namespace>/<type>/<name>. '/' for the root.
    [CmdletBinding()]
    [OutputType([string])]
    param([string] $Id, [Parameter(Mandatory)] [string] $TypeSegment)
    $at = "$Id".LastIndexOf("/providers/$TypeSegment/", [System.StringComparison]::OrdinalIgnoreCase)
    if ($at -lt 0) { return $null }
    if ($at -eq 0) { return '/' }
    "$Id".Substring(0, $at)
}

function Read-SpartanAtlasPolicyAssignmentSection {
    # Policy and initiative assignments, from the policyresources table.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ScopePrefix, [string[]] $AncestorGroupId)
    $lines = @(
        'policyresources'
        "| where type =~ 'microsoft.authorization/policyassignments'"
        '| project id, name, displayName = tostring(properties.displayName), scope = tostring(properties.scope), policyDefinitionId = tostring(properties.policyDefinitionId), enforcementMode = tostring(properties.enforcementMode), notScopes = properties.notScopes'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'policy assignments'); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ policyAssignments = @() } } }
    $records = [System.Collections.Generic.List[object]]::new()
    foreach ($item in $read.Rows) {
        $record = ConvertTo-SpartanAtlasRecord -Row $item -Field 'id', 'name', 'displayName', 'scope', 'policyDefinitionId', 'enforcementMode'
        if (-not $record['scope']) { $record['scope'] = Get-SpartanAtlasParentScope -Id "$($record['id'])" -TypeSegment 'Microsoft.Authorization/policyAssignments' }
        if (-not (Test-SpartanAtlasScopeKept -Scope "$($record['scope'])" -ScopePrefix $ScopePrefix -AncestorGroupId $AncestorGroupId)) { continue }
        $record['definitionKind'] = if ("$($record['policyDefinitionId'])" -match '(?i)/policySetDefinitions/') { 'initiative' } else { 'policy' }
        $record['notScopes'] = @(Get-SpartanAtlasProperty -InputObject $item -Path 'notScopes' | Where-Object { $_ } | ForEach-Object { "$_" })
        $records.Add($record)
    }
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ policyAssignments = $records.ToArray() } }
}

function Read-SpartanAtlasPolicyDefinitionSection {
    <#
    The policy definitions and initiatives that the assignments read refer to, from
    the policyresources table. Only those: the IDs are named in the query, in batches,
    after a strict check so an ID can never change the query. The effect is the one
    written in the policy rule, or the default of its "effect" parameter.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [hashtable] $Graph,
        [object[]] $Assignment = @(),
        [ValidateRange(1, 200)] [int] $BatchSize = 50
    )
    $safe = "^(/providers/Microsoft\.Management/managementGroups/[A-Za-z0-9_\-\.\(\)]{1,90}|/subscriptions/$($script:GuidPattern))?/providers/Microsoft\.Authorization/policy(Set)?Definitions/[A-Za-z0-9_\-\.\(\)~ ]{1,128}$"
    $wanted = [System.Collections.Generic.SortedSet[string]]::new([System.StringComparer]::Ordinal)
    $refused = 0
    foreach ($one in @($Assignment | Where-Object { $null -ne $_ })) {
        $definitionId = "$(Get-SpartanAtlasProperty -InputObject $one -Path 'policyDefinitionId')".Trim()
        if (-not $definitionId) { continue }
        if ($definitionId -match "(?i)$safe") { [void]$wanted.Add($definitionId.ToLowerInvariant()) } else { $refused++ }
    }
    if ($wanted.Count -eq 0) {
        $section = [ordered]@{ status = 'empty' }
        if ($refused -gt 0) { $section.message = "$refused definition IDs have characters SpartanAtlas does not put in a query, so they were not read." }
        return [pscustomobject]@{ Section = $section; Lists = [ordered]@{ policyDefinitions = @() } }
    }
    $ids = [string[]]@($wanted)
    $found = [ordered]@{}
    for ($i = 0; $i -lt $ids.Count; $i += $BatchSize) {
        $last = [Math]::Min($i + $BatchSize, $ids.Count) - 1
        $list = (@($ids[$i..$last]) | ForEach-Object { "'$_'" }) -join ', '
        $lines = @(
            'policyresources'
            "| where type in~ ('microsoft.authorization/policydefinitions', 'microsoft.authorization/policysetdefinitions')"
            "| where tolower(id) in ($list)"
            '| project id, name, type, displayName = tostring(properties.displayName), policyType = tostring(properties.policyType), effect = tostring(properties.policyRule.then.effect), effectDefault = tostring(properties.parameters.effect.defaultValue), policyCount = array_length(properties.policyDefinitions)'
            '| order by id asc'
        )
        $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
        if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'policy definitions'); Lists = [ordered]@{} } }
        foreach ($item in $read.Rows) {
            $id = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'id')"
            $key = $id.ToLowerInvariant()
            if (-not $id -or $found.Contains($key) -or -not $wanted.Contains($key)) { continue }
            $initiative = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'type')" -match '(?i)policysetdefinitions$'
            $segment = if ($initiative) { 'Microsoft.Authorization/policySetDefinitions' } else { 'Microsoft.Authorization/policyDefinitions' }
            $scope = Get-SpartanAtlasParentScope -Id $id -TypeSegment $segment
            $effect = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'effect')".Trim()
            $parameterized = $effect -match '^\[.*\]$'
            if ($parameterized) {
                $default = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'effectDefault')".Trim()
                $effect = if ($effect -match "(?i)^\[parameters\('effect'\)\]$" -and $default) { $default } else { '' }
            }
            $count = Get-SpartanAtlasProperty -InputObject $item -Path 'policyCount'
            $record = ConvertTo-SpartanAtlasRecord -Row $item -Field 'id', 'name', 'displayName'
            $record['kind'] = if ($initiative) { 'initiative' } else { 'policy' }
            $record['policyType'] = if ("$(Get-SpartanAtlasProperty -InputObject $item -Path 'policyType')") { "$(Get-SpartanAtlasProperty -InputObject $item -Path 'policyType')" } else { $null }
            # Where the definition lives: a management group or subscription, or null for one that Azure provides.
            $record['scope'] = if ($scope -and $scope -ne '/') { $scope } else { $null }
            $record['effect'] = if ($initiative -or -not $effect) { $null } else { $effect }
            $record['effectIsParameter'] = [bool]$parameterized
            $record['policyCount'] = if ($initiative -and $null -ne $count) { [long]$count } else { $null }
            $found[$key] = $record
        }
    }
    $records = @(Get-SpartanAtlasSortedItem -Item @($found.Values) -Field 'id')
    $section = [ordered]@{ status = 'ok'; count = $records.Count }
    $notes = @()
    $missing = $ids.Count - $records.Count
    if ($missing -gt 0) { $notes += "$missing of $($ids.Count) definitions that assignments refer to were not returned (the account may not read where they are defined)." }
    if ($refused -gt 0) { $notes += "$refused definition IDs have characters SpartanAtlas does not put in a query, so they were not read." }
    if ($notes.Count -gt 0) { $section.message = $notes -join ' ' }
    [pscustomobject]@{ Section = $section; Lists = [ordered]@{ policyDefinitions = $records } }
}

function Read-SpartanAtlasPolicyExemptionSection {
    # Policy exemptions, from the policyresources table.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph, [string] $ScopePrefix, [string[]] $AncestorGroupId, [System.Collections.Generic.HashSet[string]] $ResourceIdSet)
    $lines = @(
        'policyresources'
        "| where type =~ 'microsoft.authorization/policyexemptions'"
        '| project id, name, displayName = tostring(properties.displayName), exemptionCategory = tostring(properties.exemptionCategory), policyAssignmentId = tostring(properties.policyAssignmentId), expiresOn = tostring(properties.expiresOn), policyDefinitionReferenceIds = properties.policyDefinitionReferenceIds'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'policy exemptions'); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ policyExemptions = @() } } }
    $records = [System.Collections.Generic.List[object]]::new()
    foreach ($item in $read.Rows) {
        $source = ConvertTo-SpartanAtlasRecord -Row $item -Field 'id', 'name', 'displayName', 'exemptionCategory', 'policyAssignmentId', 'expiresOn'
        $scope = Get-SpartanAtlasParentScope -Id "$($source['id'])" -TypeSegment 'Microsoft.Authorization/policyExemptions'
        if (-not (Test-SpartanAtlasScopeKept -Scope "$scope" -ScopePrefix $ScopePrefix -AncestorGroupId $AncestorGroupId -ResourceIdSet $ResourceIdSet)) { continue }
        $expires = $source['expiresOn']
        # PowerShell turns a date it recognizes into a date value; write it back as text, in UTC.
        if ($expires -is [datetime]) { $expires = $expires.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ', [System.Globalization.CultureInfo]::InvariantCulture) }
        elseif ($expires -is [System.DateTimeOffset]) { $expires = $expires.UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ssZ', [System.Globalization.CultureInfo]::InvariantCulture) }
        $record = [ordered]@{ id = $source['id']; name = $source['name']; displayName = $source['displayName']; scope = $scope; exemptionCategory = $source['exemptionCategory']; policyAssignmentId = $source['policyAssignmentId']; expiresOn = $expires }
        $record['policyDefinitionReferenceIds'] = @(Get-SpartanAtlasProperty -InputObject $item -Path 'policyDefinitionReferenceIds' | Where-Object { $_ } | ForEach-Object { "$_" })
        $records.Add($record)
    }
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ policyExemptions = $records.ToArray() } }
}

function ConvertTo-SpartanAtlasNumber {
    # A number as Azure returned it, or null when it returned none. Never a guess.
    [CmdletBinding()]
    param($Value)
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    $number = 0.0
    if ([double]::TryParse(([string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{0}', $Value)), [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref] $number)) { return $number }
    $null
}

function Read-SpartanAtlasSecureScoreSection {
    # The Defender for Cloud secure score of each subscription, from the securityresources table.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph)
    $lines = @(
        'securityresources'
        "| where type =~ 'microsoft.security/securescores'"
        '| project id, name, subscriptionId, displayName = tostring(properties.displayName), current = properties.score.current, max = properties.score.max, percentage = properties.score.percentage, weight = properties.weight'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'the Defender for Cloud secure score'); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) {
        return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'Defender for Cloud returned no secure score. It may not be enabled on these subscriptions.' }; Lists = [ordered]@{} }
    }
    $records = @($read.Rows | ForEach-Object {
        $record = ConvertTo-SpartanAtlasRecord -Row $_ -Field 'id', 'subscriptionId', 'name', 'displayName'
        foreach ($field in 'current', 'max', 'percentage', 'weight') { $record[$field] = ConvertTo-SpartanAtlasNumber -Value (Get-SpartanAtlasProperty -InputObject $_ -Path $field) }
        $record
    })
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ secureScores = $records } }
}

function Read-SpartanAtlasDefenderPlanSection {
    # The Defender for Cloud plan (pricing tier) of each subscription, as it is set now, from the securityresources table. Nothing is changed.
    [CmdletBinding()]
    param([Parameter(Mandatory)] [hashtable] $Graph)
    $lines = @(
        'securityresources'
        "| where type =~ 'microsoft.security/pricings'"
        '| project id, name, subscriptionId, pricingTier = tostring(properties.pricingTier), subPlan = tostring(properties.subPlan)'
        '| order by id asc'
    )
    $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
    if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'Defender for Cloud plans'); Lists = [ordered]@{} } }
    if ($read.Rows.Count -eq 0) {
        return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'Defender for Cloud returned no plans for these subscriptions.' }; Lists = [ordered]@{} }
    }
    $records = @($read.Rows | ForEach-Object { ConvertTo-SpartanAtlasRecord -Row $_ -Field 'id', 'subscriptionId', 'name', 'pricingTier', 'subPlan' })
    [pscustomobject]@{ Section = [ordered]@{ status = 'ok'; count = $records.Count }; Lists = [ordered]@{ defenderPlans = $records } }
}

function Read-SpartanAtlasRoleDefinitionSection {
    <#
    The roles that the role assignments read refer to, from the authorizationresources
    table: name, built-in or custom, how many actions each has, and whether any is a
    wildcard. The actions themselves are listed only for a role with few of them
    ($script:RoleActionListLimit or fewer in all), so the file stays small.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [hashtable] $Graph,
        [object[]] $RoleAssignment = @(),
        [ValidateRange(1, 500)] [int] $BatchSize = 200
    )
    $wanted = [System.Collections.Generic.SortedSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($one in @($RoleAssignment | Where-Object { $null -ne $_ })) {
        $last = ("$(Get-SpartanAtlasProperty -InputObject $one -Path 'roleDefinitionId')".TrimEnd('/') -split '/')[-1].ToLowerInvariant()
        if ($last -match "^$($script:GuidPattern)$") { [void]$wanted.Add($last) }
    }
    if ($wanted.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ roleDefinitions = @() } } }
    $names = [string[]]@($wanted)
    $found = [ordered]@{}
    for ($i = 0; $i -lt $names.Count; $i += $BatchSize) {
        $last = [Math]::Min($i + $BatchSize, $names.Count) - 1
        $list = (@($names[$i..$last]) | ForEach-Object { "'$_'" }) -join ', '
        $lines = @(
            'authorizationresources'
            "| where type =~ 'microsoft.authorization/roledefinitions'"
            "| where name in~ ($list)"
            '| project id, name, roleName = tostring(properties.roleName), roleType = tostring(properties.type), permissions = properties.permissions'
            '| order by id asc'
        )
        $read = Invoke-SpartanAtlasGraphQuery @Graph -Query ($lines -join "`n")
        if ($read.Failed) { return [pscustomobject]@{ Section = (Get-SpartanAtlasSectionFailure -Result $read -Label 'role definitions'); Lists = [ordered]@{} } }
        foreach ($item in $read.Rows) {
            $name = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'name')".ToLowerInvariant()
            # The same role is returned once for every scope it is read from; one record is enough.
            if (-not $wanted.Contains($name) -or $found.Contains($name)) { continue }
            $lists = [ordered]@{ actions = @(); notActions = @(); dataActions = @(); notDataActions = @() }
            foreach ($permission in @(Get-SpartanAtlasProperty -InputObject $item -Path 'permissions' | Where-Object { $null -ne $_ })) {
                foreach ($field in @($lists.Keys)) {
                    $lists[$field] += @(Get-SpartanAtlasProperty -InputObject $permission -Path $field | Where-Object { $_ } | ForEach-Object { "$_" })
                }
            }
            $allowed = @($lists.actions) + @($lists.dataActions)
            $total = $allowed.Count + @($lists.notActions).Count + @($lists.notDataActions).Count
            $roleType = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'roleType')"
            $record = [ordered]@{
                id                  = "$(Get-SpartanAtlasProperty -InputObject $item -Path 'id')"
                name                = $name
                roleName            = if ("$(Get-SpartanAtlasProperty -InputObject $item -Path 'roleName')") { "$(Get-SpartanAtlasProperty -InputObject $item -Path 'roleName')" } else { $null }
                type                = if ($roleType) { $roleType } else { $null }
                custom              = if ($roleType) { $roleType -match '(?i)custom' } else { $null }
                actionCount         = @($lists.actions).Count
                notActionCount      = @($lists.notActions).Count
                dataActionCount     = @($lists.dataActions).Count
                notDataActionCount  = @($lists.notDataActions).Count
                hasWildcardAction   = @($allowed | Where-Object { $_.Contains('*') }).Count -gt 0
                allowsEveryAction   = @($lists.actions | Where-Object { $_ -eq '*' }).Count -gt 0
            }
            if ($total -le $script:RoleActionListLimit) { foreach ($field in $lists.Keys) { $record[$field] = @($lists[$field]) } }
            $found[$name] = $record
        }
    }
    $records = @(Get-SpartanAtlasSortedItem -Item @($found.Values) -Field 'name')
    $section = [ordered]@{ status = 'ok'; count = $records.Count }
    $missing = $names.Count - $records.Count
    if ($missing -gt 0) { $section.message = "$missing of $($names.Count) roles that assignments refer to were not returned." }
    [pscustomobject]@{ Section = $section; Lists = [ordered]@{ roleDefinitions = $records } }
}

function Read-SpartanAtlasLockSection {
    <#
    Management locks, one subscription at a time. Azure Resource Graph has no table for
    locks, so they are read with the Azure Resource Manager list operation (a GET):
    every lock in the subscription, on the subscription, a resource group or a
    resource. Only the lock's ID, name, level and scope are kept, not its notes. A
    subscription that cannot be read is counted in the message; the others are kept.
    #>
    [CmdletBinding()]
    param(
        [string[]] $SubscriptionId = @(),
        [string] $ScopePrefix,
        [System.Collections.Generic.HashSet[string]] $ResourceIdSet
    )
    $ids = @($SubscriptionId | Where-Object { $_ })
    if ($ids.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'No subscription is known for this scope, so locks were not read.' }; Lists = [ordered]@{} } }
    $records = [System.Collections.Generic.List[object]]::new()
    $failures = [ordered]@{}
    $readCount = 0
    $stopped = $false
    foreach ($id in $ids) {
        if ($stopped) { continue }
        $base = "/subscriptions/$id/providers/Microsoft.Authorization/locks"
        $path = "$base`?api-version=$($script:LockApiVersion)"
        $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $mine = [System.Collections.Generic.List[object]]::new()
        $failed = $null
        $pages = 0
        while ($path) {
            if ($pages -ge $script:MaxCostPages -or -not $seen.Add($path)) { $failed = [pscustomobject]@{ Kind = 'other'; Status = 0; Code = $null; Detail = 'Azure returned a list of locks that does not end.'; Thrown = $false }; break }
            $pages++
            $read = Invoke-SpartanAtlasRestRead -Method GET -Path $path -Service 'Azure Resource Manager'
            if (-not $read.Ok) { $failed = $read; break }
            foreach ($lock in @(Get-SpartanAtlasProperty -InputObject $read.Body -Path 'value' | Where-Object { $null -ne $_ })) {
                $lockId = "$(Get-SpartanAtlasProperty -InputObject $lock -Path 'id')"
                if (-not $lockId) { continue }
                $scope = Get-SpartanAtlasParentScope -Id $lockId -TypeSegment 'Microsoft.Authorization/locks'
                if (-not (Test-SpartanAtlasScopeKept -Scope "$scope" -ScopePrefix $ScopePrefix -AncestorGroupId @() -ResourceIdSet $ResourceIdSet)) { continue }
                $level = "$(Get-SpartanAtlasProperty -InputObject $lock -Path 'properties', 'level')"
                $mine.Add([ordered]@{ id = $lockId; name = "$(Get-SpartanAtlasProperty -InputObject $lock -Path 'name')"; subscriptionId = $id; scope = $scope; level = if ($level) { $level } else { $null } })
            }
            $next = "$(Get-SpartanAtlasProperty -InputObject $read.Body -Path 'nextLink')"
            $path = $null
            if ($next) {
                $link = $null
                $relative = if ([uri]::TryCreate($next, [System.UriKind]::Absolute, [ref] $link) -and $link.Scheme -eq 'https') { $link.PathAndQuery } else { $null }
                if (-not $relative -or -not $relative.StartsWith("$base`?", [System.StringComparison]::OrdinalIgnoreCase)) { $failed = [pscustomobject]@{ Kind = 'other'; Status = 0; Code = $null; Detail = 'Azure returned a link to the next page that is not the list of locks of this subscription.'; Thrown = $false }; break }
                $path = $relative
            }
        }
        if ($null -ne $failed) {
            $status = 'error'
            $why = "Reading locks failed. Detail: $(Protect-SpartanAtlasMessage -Text $failed.Detail)"
            if ($failed.Kind -eq 'permission') { $status = 'denied'; $why = 'The account cannot read locks. Ask for the Reader role on the subscription.' }
            elseif ($failed.Kind -eq 'authentication') { $why = 'The Azure session is missing or expired. Run npm run signin, then try again.' }
            elseif ($failed.Kind -eq 'throttled') { $why = 'Azure Resource Manager kept throttling the request. Wait a few minutes and run discovery again.'; $stopped = $true }
            if (-not $failures.Contains($status)) { $failures[$status] = [pscustomobject]@{ Subscriptions = 0; Message = $why } }
            $failures[$status].Subscriptions++
            continue
        }
        $readCount++
        $records.AddRange($mine)
    }
    $locks = @(Get-SpartanAtlasSortedItem -Item $records.ToArray() -Field 'id')
    $section = [ordered]@{}
    if ($readCount -eq $ids.Count) { $section.status = if ($locks.Count -eq 0) { 'empty' } else { 'ok' } }
    else { $section.status = if ($failures.Count -eq 1) { @($failures.Keys)[0] } else { 'error' } }
    if ($readCount -gt 0 -and $section.status -ne 'empty') { $section.count = $locks.Count }
    if ($readCount -lt $ids.Count) {
        $notes = @("Locks were read for $readCount of $($ids.Count) subscriptions.")
        foreach ($status in $failures.Keys) { $notes += "$($failures[$status].Subscriptions) $status`: $($failures[$status].Message)" }
        $section.message = $notes -join ' '
    }
    $lists = [ordered]@{}
    if ($readCount -gt 0) { $lists.locks = $locks }
    [pscustomobject]@{ Section = $section; Lists = $lists }
}

function Remove-SpartanAtlasDetailSecret {
    <#
    Returns a copy of a detail record's value without the properties that can hold a
    secret: the containers Azure defines for secrets (protectedSettings, appSettings,
    connectionStrings and so on) and any value whose property name says it is a password,
    key, token or connection string, whatever the value is (text, number, object or
    list; only true/false is kept, as it is a setting). The property stays, with the value null, so a
    reader can see that something was there. $Count is raised by one for each removal.
    Azure Resource Graph already leaves most such values out; this makes sure.
    #>
    [CmdletBinding()]
    param($Value, [ref] $Count, [int] $Depth = 0)
    if ($null -eq $Value -or $Depth -gt 40) { return $Value }
    if ($Value -is [string] -or $Value -is [ValueType]) { return $Value }
    if ($Value -is [System.Collections.IDictionary] -or $Value -is [System.Management.Automation.PSCustomObject]) {
        $copy = [ordered]@{}
        $isMap = $Value -is [System.Collections.IDictionary]
        $names = if ($isMap) { @($Value.Keys) } else { @($Value.PSObject.Properties | ForEach-Object { $_.Name }) }
        foreach ($key in @($names)) {
            $name = "$key"
            # Assigned as statements, so a list with one item stays a list.
            if ($isMap) { $inner = $Value[$key] } else { $inner = $Value.PSObject.Properties[$name].Value }
            $squashed = ($name -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
            # An object read from JSON turns into empty text, so the test is not on its text.
            $hasValue = if ($null -eq $inner) { $false } elseif ($inner -is [string]) { $inner -ne '' } elseif ($inner -is [System.Collections.ICollection]) { $inner.Count -gt 0 } else { $true }
            if ($hasValue -and ($squashed -in $script:DetailSecretContainers -or ($inner -isnot [bool] -and $squashed -match $script:DetailSecretName))) {
                $copy[$name] = $null
                $Count.Value++
                continue
            }
            $copy[$name] = Remove-SpartanAtlasDetailSecret -Value $inner -Count $Count -Depth ($Depth + 1)
        }
        return $copy
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        return , @(foreach ($item in $Value) { Remove-SpartanAtlasDetailSecret -Value $item -Count $Count -Depth ($Depth + 1) })
    }
    $Value
}

function New-SpartanAtlasResourceDetailQuery {
    <#
    The read-only query for one of the detail tables: the table, the resource types to
    keep (when the table is not read whole), the resource group when discovery is
    narrowed to one, in a stable order. Nothing typed by the user is put into it except
    a resource group name that was already checked.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)] [string] $Table,
        [string[]] $Types,
        [string] $ScopePrefix
    )
    if ($Table -notmatch '^[a-z]+$') { throw [System.ArgumentException]::new('SpartanAtlas: not a Resource Graph table name.') }
    $lines = @($Table)
    $kept = @($Types | Where-Object { $_ })
    foreach ($type in $kept) { if ($type -notmatch '^[a-z0-9\./]+$') { throw [System.ArgumentException]::new('SpartanAtlas: not a resource type.') } }
    if ($kept.Count -gt 0) { $lines += "| where type in~ ($((@($kept) | ForEach-Object { "'$_'" }) -join ', '))" }
    if ($ScopePrefix) {
        if ($ScopePrefix -match "['\\|`n`r]") { throw [System.ArgumentException]::new('SpartanAtlas: the scope has characters that are not allowed.') }
        $lines += "| where id startswith '$($ScopePrefix.TrimEnd('/'))/'"
    }
    $lines += '| order by id asc'
    $lines -join "`n"
}

function Read-SpartanAtlasResourceDetailSection {
    <#
    Child and instance records that the Resources table does not return, from the other
    documented Azure Resource Graph tables ($script:ResourceDetailTables). Only with
    -ResourceDetail. Each table is read on its own, so one that is refused or missing
    does not lose the others. Records come back in the shape of a resource record.
    Returns Section (with one entry per table under "tables") and Records.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [hashtable] $Graph,
        [string] $ScopePrefix,
        # IDs already in the inventory: a record with one of them is not added again.
        [Parameter(Mandatory)] [AllowEmptyCollection()] [System.Collections.Generic.HashSet[string]] $KnownId,
        # When discovery is narrowed by tag, type or region: keep a record only below a resource that was read.
        [System.Collections.Generic.HashSet[string]] $ParentIdSet
    )
    $tables = [ordered]@{}
    $records = [System.Collections.Generic.List[object]]::new()
    $removed = 0
    $outside = 0
    foreach ($entry in $script:ResourceDetailTables) {
        $script:ProgressStage = "Resource detail: $($entry.Table)"
        Write-SpartanAtlasProgress
        try {
            $read = Invoke-SpartanAtlasGraphQuery @Graph -Query (New-SpartanAtlasResourceDetailQuery -Table $entry.Table -Types $entry.Types -ScopePrefix $ScopePrefix)
            if ($read.Failed) { $tables[$entry.Table] = Get-SpartanAtlasSectionFailure -Result $read -Label $entry.Label; continue }
            $added = 0
            foreach ($row in $read.Rows) {
                $id = "$(Get-SpartanAtlasProperty -InputObject $row -Path 'id')".TrimEnd('/')
                $type = "$(Get-SpartanAtlasProperty -InputObject $row -Path 'type')"
                if (-not $id -or -not $type) { continue }
                if ($null -ne $ParentIdSet -and -not (Test-SpartanAtlasIdInSet -Id $id -Set $ParentIdSet)) { $outside++; continue }
                if (-not $KnownId.Add($id)) { continue }
                $record = [ordered]@{ id = $id; name = Get-SpartanAtlasProperty -InputObject $row -Path 'name'; type = $type }
                $location = Get-SpartanAtlasProperty -InputObject $row -Path 'location'
                $record.location = if ("$location") { $location } else { $null }
                $group = "$(Get-SpartanAtlasProperty -InputObject $row -Path 'resourceGroup')"
                if (-not $group -and $id -match '(?i)/resourceGroups/([^/]+)') { $group = $Matches[1] }
                $record.resourceGroup = if ($group) { $group } else { $null }
                $subscription = "$(Get-SpartanAtlasProperty -InputObject $row -Path 'subscriptionId')"
                if (-not $subscription -and $id -match "(?i)^/subscriptions/($($script:GuidPattern))") { $subscription = $Matches[1] }
                $record.subscriptionId = if ($subscription) { $subscription } else { $null }
                foreach ($column in 'kind', 'sku', 'tags', 'identity', 'zones', 'managedBy') {
                    $value = Get-SpartanAtlasProperty -InputObject $row -Path $column
                    if ($null -ne $value) { $record[$column] = $value }
                }
                $record.properties = Remove-SpartanAtlasDetailSecret -Value (Get-SpartanAtlasProperty -InputObject $row -Path 'properties') -Count ([ref] $removed)
                $records.Add($record)
                $added++
            }
            $tables[$entry.Table] = if ($added -eq 0) { [ordered]@{ status = 'empty' } } else { [ordered]@{ status = 'ok'; count = $added } }
        }
        catch {
            $tables[$entry.Table] = [ordered]@{ status = 'error'; message = "Reading $($entry.Label) failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
        }
    }
    $failed = @($tables.Keys | Where-Object { $tables[$_].status -in 'denied', 'error' })
    $missing = @($tables.Keys | Where-Object { $tables[$_].status -eq 'unavailable' })
    $section = [ordered]@{}
    if ($failed.Count -gt 0) {
        $kinds = @($failed | ForEach-Object { $tables[$_].status } | Select-Object -Unique)
        $section.status = if ($kinds.Count -eq 1) { $kinds[0] } else { 'error' }
        if ($failed.Count -lt $tables.Count) { $section.count = $records.Count }
    }
    elseif ($missing.Count -eq $tables.Count) { $section.status = 'unavailable' }
    elseif ($records.Count -eq 0) { $section.status = 'empty' }
    else { $section.status = 'ok'; $section.count = $records.Count }
    $notes = @()
    if ($failed.Count -gt 0) { $notes += "$($tables.Count - $failed.Count) of $($tables.Count) tables were read. Not read: $($failed -join ', '). See tables for why." }
    if ($missing.Count -gt 0) { $notes += "Azure does not offer these tables here: $($missing -join ', ')." }
    if ($outside -gt 0) { $notes += "$outside records are not below a resource that was read and were left out." }
    if ($removed -gt 0) { $notes += "$removed property values that can hold a secret were removed." }
    if ($notes.Count -gt 0) { $section.message = $notes -join ' ' }
    $section.tables = $tables
    [pscustomobject]@{ Section = $section; Records = $records.ToArray() }
}

function Get-SpartanAtlasLogAnalyticsEndpoint {
    <#
    The Log Analytics query address of the signed-in cloud and the service its token
    is for, as Az.Accounts knows them; Microsoft's documented public address when it
    does not say. Base ends with the version, without a trailing slash.
    #>
    [CmdletBinding()]
    param()
    $context = Get-AzContext -ErrorAction SilentlyContinue
    $environment = Get-SpartanAtlasProperty -InputObject $context -Path 'Environment'
    $base = "$(Get-SpartanAtlasProperty -InputObject $environment -Path 'AzureOperationalInsightsEndpoint')".TrimEnd('/')
    $resource = "$(Get-SpartanAtlasProperty -InputObject $environment -Path 'AzureOperationalInsightsEndpointResourceId')".TrimEnd('/')
    if ($base -notmatch '^https://[A-Za-z0-9\.\-]+(/v1)?$' -or $resource -notmatch '^https://[A-Za-z0-9\.\-]+$') {
        $base = 'https://api.loganalytics.azure.com/v1'
        $resource = 'https://api.loganalytics.io'
    }
    if ($base -notmatch '/v1$') { $base = "$base/v1" }
    [pscustomobject]@{ Base = $base; ResourceId = $resource }
}

function ConvertTo-SpartanAtlasDependencyTarget {
    <#
    The target of a dependency as it may be written: a host or server name, never a
    path, a query string or anything after it. Application Insights records the
    target as a host (or "server | database" for SQL); this makes sure of it.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string] $Target)
    $text = "$Target".Trim()
    if ($text -match '^[A-Za-z][A-Za-z0-9+\.\-]*://([^/?#\s]+)') { $text = $Matches[1] }
    $text = ($text -split '[?#]', 2)[0]
    # A path is never kept, with or without a scheme in front: host.example/path.
    $text = ($text -split '/', 2)[0]
    # user:password@host is never kept.
    if ($text -match '^[^/|\s]*@(.+)$') { $text = $Matches[1] }
    $text = $text.Trim()
    if ($text.Length -gt 256) { $text = $text.Substring(0, 256) }
    $text
}

function Read-SpartanAtlasRuntimeSection {
    <#
    Which targets the applications called, read from the Application Insights data
    (table AppDependencies) of the Log Analytics workspaces that discovery read. Only
    with -RuntimeDependencies. One fixed, read-only query per workspace returns, for
    each application, target and kind of dependency, how many calls were recorded in
    the period: counts and names only. The request URL, the SQL text and every other
    detail Application Insights keeps are never asked for. At most
    $script:MaxRuntimeWorkspaces workspaces are asked and each returns at most
    $script:MaxRuntimeRows rows. A workspace that cannot be read is counted in the
    message; the others are kept.
    #>
    [CmdletBinding()]
    param(
        # The resources discovery read; the workspaces are taken from them.
        [object[]] $Resource = @(),
        # The subscriptions that were read: a row is kept only when its application is in one of them.
        [string[]] $SubscriptionId = @(),
        [string] $ScopePrefix,
        [ValidateRange(1, 30)] [int] $Days = 1,
        [datetime] $Now = [DateTime]::UtcNow
    )
    $invariant = [System.Globalization.CultureInfo]::InvariantCulture
    $end = $Now.ToUniversalTime()
    $end = [datetime]::new($end.Year, $end.Month, $end.Day, $end.Hour, 0, 0, [System.DateTimeKind]::Utc)
    $from = $end.AddDays(-$Days).ToString('yyyy-MM-ddTHH:mm:ssZ', $invariant)
    $to = $end.ToString('yyyy-MM-ddTHH:mm:ssZ', $invariant)
    $period = [ordered]@{ from = $from; to = $to }

    $names = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $workspaces = [System.Collections.Generic.List[string]]::new()
    $seenWorkspace = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($one in @($Resource | Where-Object { $null -ne $_ })) {
        $id = "$(Get-SpartanAtlasProperty -InputObject $one -Path 'id')"
        if ($id) { $names[$id] = $id }
        if ("$(Get-SpartanAtlasProperty -InputObject $one -Path 'type')" -ine 'microsoft.operationalinsights/workspaces') { continue }
        $customer = "$(Get-SpartanAtlasProperty -InputObject $one -Path 'properties', 'customerId')"
        if ($customer -match "^$($script:GuidPattern)$" -and $seenWorkspace.Add($customer)) { $workspaces.Add($customer.ToLowerInvariant()) }
    }
    if ($workspaces.Count -eq 0) {
        return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'No Log Analytics workspace is among the resources that were read, so there is no dependency data to ask for.' }; Value = $null }
    }
    $asked = @($workspaces | Select-Object -First $script:MaxRuntimeWorkspaces)
    $prefixes = @($SubscriptionId | Where-Object { $_ } | ForEach-Object { "/subscriptions/$_/".ToLowerInvariant() })
    $endpoint = Get-SpartanAtlasLogAnalyticsEndpoint
    # A fixed query: nothing from the command line or from Azure is put into it.
    $query = @(
        'AppDependencies'
        '| where isnotempty(Target)'
        '| summarize calls = sum(ItemCount) by source = tolower(_ResourceId), target = Target, type = DependencyType'
        "| top $($script:MaxRuntimeRows) by calls desc"
    ) -join "`n"
    $payload = [ordered]@{ query = $query; timespan = "$from/$to" } | ConvertTo-Json -Compress

    $merged = [ordered]@{}
    $failures = [ordered]@{}
    $readCount = 0
    $outside = 0
    $capped = 0
    $stopped = $false
    $position = 0
    foreach ($workspace in $asked) {
        $position++
        if ($stopped) { continue }
        Write-SpartanAtlasProgress -Status "workspace $position of $($asked.Count)"
        $read = Invoke-SpartanAtlasRestRead -Uri "$($endpoint.Base)/workspaces/$workspace/query" -ResourceId $endpoint.ResourceId -Payload $payload -Service 'Log Analytics'
        $partial = $false
        if (-not $read.Ok) {
            # A workspace that has never received Application Insights data has no such table.
            $noTable = $read.Status -eq 400 -and "$($read.ErrorText)" -match 'AppDependencies'
            if (-not $noTable) {
                $status = 'error'
                $why = "Reading dependency data failed. Detail: $(Protect-SpartanAtlasMessage -Text $read.Detail)"
                if ($read.Kind -eq 'permission') { $status = 'denied'; $why = 'The account cannot query the workspace. Ask for the Log Analytics Reader role on the workspace.' }
                elseif ($read.Kind -eq 'authentication') { $why = 'The Azure session is missing or expired, or has no token for Log Analytics. Run npm run signin, then try again.' }
                elseif ($read.Kind -eq 'throttled') { $why = 'Log Analytics kept throttling the request. Wait a few minutes and run discovery again.'; $stopped = $true }
                elseif ($read.Thrown) { $status = 'unavailable'; $why = 'The Log Analytics query service could not be reached from this machine.' }
                if (-not $failures.Contains($status)) { $failures[$status] = [pscustomobject]@{ Workspaces = 0; Message = $why } }
                $failures[$status].Workspaces++
                continue
            }
        }
        elseif ($null -ne (Get-SpartanAtlasProperty -InputObject $read.Body -Path 'error')) { $partial = $true }
        $table = @(Get-SpartanAtlasProperty -InputObject $read.Body -Path 'tables' | Where-Object { $null -ne $_ }) | Select-Object -First 1
        $columns = @(Get-SpartanAtlasProperty -InputObject $table -Path 'columns' | ForEach-Object { "$(Get-SpartanAtlasProperty -InputObject $_ -Path 'name')" })
        $at = @{}
        foreach ($name in 'calls', 'source', 'target', 'type') { $at[$name] = [array]::IndexOf($columns, $name) }
        $rows = @(Get-SpartanAtlasProperty -InputObject $table -Path 'rows' | Where-Object { $null -ne $_ })
        if ($rows.Count -gt 0 -and ($at.Values | Where-Object { $_ -lt 0 })) {
            if (-not $failures.Contains('error')) { $failures['error'] = [pscustomobject]@{ Workspaces = 0; Message = 'Log Analytics returned an answer without the expected columns.' } }
            $failures['error'].Workspaces++
            continue
        }
        if ($rows.Count -ge $script:MaxRuntimeRows) { $capped++ }
        foreach ($row in $rows) {
            $cells = @($row)
            $source = "$($cells[$at.source])".Trim()
            $target = ConvertTo-SpartanAtlasDependencyTarget -Target "$($cells[$at.target])"
            if (-not $source -or -not $target) { continue }
            $lower = $source.ToLowerInvariant()
            $inScope = if ($ScopePrefix) { $lower.StartsWith($ScopePrefix.ToLowerInvariant().TrimEnd('/') + '/') } else { @($prefixes | Where-Object { $lower.StartsWith($_) }).Count -gt 0 }
            if (-not $inScope) { $outside++; continue }
            if ($names.ContainsKey($source)) { $source = $names[$source] }
            $calls = ConvertTo-SpartanAtlasNumber -Value $cells[$at.calls]
            $kind = "$($cells[$at.type])".Trim()
            $key = "$lower`n$($target.ToLowerInvariant())`n$($kind.ToLowerInvariant())"
            if ($merged.Contains($key)) { if ($null -ne $calls) { $merged[$key].calls = [long]$merged[$key].calls + [long]$calls } }
            else { $merged[$key] = [ordered]@{ source = $source; target = $target; type = if ($kind) { $kind } else { $null }; calls = if ($null -ne $calls) { [long]$calls } else { $null }; from = $from; to = $to } }
        }
        if ($partial) {
            if (-not $failures.Contains('error')) { $failures['error'] = [pscustomobject]@{ Workspaces = 0; Message = 'Log Analytics returned only part of the answer.' } }
            $failures['error'].Workspaces++
        }
        else { $readCount++ }
    }
    $dependencies = @($merged.Values | Sort-Object @{ Expression = { $_.source.ToLowerInvariant() } }, @{ Expression = { $_.target.ToLowerInvariant() } }, @{ Expression = { "$($_.type)" } })
    $section = [ordered]@{}
    if ($readCount -eq $asked.Count) { $section.status = if ($dependencies.Count -eq 0) { 'empty' } else { 'ok' } }
    else { $section.status = if ($failures.Count -eq 1) { @($failures.Keys)[0] } else { 'error' } }
    $anything = $readCount -gt 0 -or $dependencies.Count -gt 0
    if ($anything -and $section.status -ne 'empty') { $section.count = $dependencies.Count }
    $notes = @()
    if ($readCount -lt $asked.Count) {
        $notes += "Dependency data was read for $readCount of $($asked.Count) workspaces."
        foreach ($status in $failures.Keys) { $notes += "$($failures[$status].Workspaces) $status`: $($failures[$status].Message)" }
    }
    if ($workspaces.Count -gt $asked.Count) { $notes += "$($workspaces.Count - $asked.Count) more workspaces were not asked: one run asks at most $($script:MaxRuntimeWorkspaces)." }
    if ($capped -gt 0) { $notes += "$capped workspaces returned the limit of $($script:MaxRuntimeRows) rows, so only their most-called dependencies are listed." }
    if ($outside -gt 0) { $notes += "$outside rows belong to applications outside what was read and were left out." }
    if ($section.status -eq 'empty') { $notes += 'No dependency call was recorded in the period. That is not proof that the applications call nothing: they may not send telemetry to these workspaces.' }
    if ($notes.Count -gt 0) { $section.message = $notes -join ' ' }
    $value = if ($anything) { [ordered]@{ period = $period; dependencies = $dependencies } } else { $null }
    [pscustomobject]@{ Section = $section; Value = $value }
}

function Get-SpartanAtlasGraphEndpoint {
    # The Microsoft Graph address of the signed-in cloud (public, US Government or China), without a trailing slash.
    [CmdletBinding()]
    [OutputType([string])]
    param()
    $context = Get-AzContext -ErrorAction SilentlyContinue
    $extended = Get-SpartanAtlasProperty -InputObject $context -Path 'Environment', 'ExtendedProperties'
    $url = "$(Get-SpartanAtlasProperty -InputObject $extended -Path 'MicrosoftGraphUrl')".TrimEnd('/')
    if ($url -match '^https://[A-Za-z0-9\.\-]+$') { return $url }
    'https://graph.microsoft.com'
}

function Read-SpartanAtlasPrincipalSection {
    <#
    Display names for the principals that role assignments name, read from Microsoft
    Graph (directoryObjects/getByIds) in batches. Only with -PrincipalNames, because
    the name of a person is personal data. Of everything Graph returns, only the
    object ID, the display name and the kind of principal are kept: no sign-in name,
    no e-mail address, nothing else. When Graph refuses or cannot be reached, the
    role assignments keep their object IDs and discovery carries on.
    #>
    [CmdletBinding()]
    param(
        [object[]] $RoleAssignment = @(),
        [ValidateRange(1, 1000)] [int] $BatchSize = $script:PrincipalBatchSize
    )
    $wanted = [System.Collections.Generic.SortedSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($assignment in @($RoleAssignment | Where-Object { $null -ne $_ })) {
        $principalId = "$(Get-SpartanAtlasProperty -InputObject $assignment -Path 'principalId')".Trim().ToLowerInvariant()
        if ($principalId -match "^$($script:GuidPattern)$") { [void]$wanted.Add($principalId) }
    }
    if ($wanted.Count -eq 0) { return [pscustomobject]@{ Section = [ordered]@{ status = 'empty' }; Lists = [ordered]@{ principals = @() } } }
    $ids = [string[]]@($wanted)
    $uri = "$(Get-SpartanAtlasGraphEndpoint)/v1.0/directoryObjects/getByIds"
    $found = [ordered]@{}
    $unnamed = 0
    $failure = $null
    for ($i = 0; $i -lt $ids.Count; $i += $BatchSize) {
        $last = [Math]::Min($i + $BatchSize, $ids.Count) - 1
        $payload = [ordered]@{ ids = [string[]]@($ids[$i..$last]); types = @('user', 'group', 'servicePrincipal') } | ConvertTo-Json -Depth 5 -Compress
        $read = Invoke-SpartanAtlasRestRead -Uri $uri -Payload $payload -Service 'Microsoft Graph'
        if (-not $read.Ok) { $failure = $read; break }
        foreach ($object in @(Get-SpartanAtlasProperty -InputObject $read.Body -Path 'value' | Where-Object { $null -ne $_ })) {
            $objectId = "$(Get-SpartanAtlasProperty -InputObject $object -Path 'id')".Trim().ToLowerInvariant()
            if (-not $wanted.Contains($objectId) -or $found.Contains($objectId)) { continue }
            $type = switch -Regex ("$(Get-SpartanAtlasProperty -InputObject $object -Path '@odata.type')") {
                '(?i)\.user$' { 'User'; break }
                '(?i)\.group$' { 'Group'; break }
                '(?i)\.servicePrincipal$' { if ("$(Get-SpartanAtlasProperty -InputObject $object -Path 'servicePrincipalType')" -ieq 'ManagedIdentity') { 'ManagedIdentity' } else { 'ServicePrincipal' }; break }
                default { $null }
            }
            if (-not $type) { continue }
            $displayName = Get-SpartanAtlasProperty -InputObject $object -Path 'displayName'
            # Graph returns the object without its name when the account may not read that kind of object.
            if ($displayName -isnot [string] -or -not $displayName.Trim()) { $unnamed++; continue }
            $displayName = $displayName.Trim()
            if ($displayName.Length -gt 256) { $displayName = $displayName.Substring(0, 256) }
            $found[$objectId] = [ordered]@{ id = $objectId; displayName = $displayName; type = $type }
        }
    }
    $principals = @(Get-SpartanAtlasSortedItem -Item @($found.Values) -Field 'id')
    $idsOnly = 'Role assignments show object IDs only.'
    if ($null -ne $failure) {
        $detail = Protect-SpartanAtlasMessage -Text $failure.Detail
        $status = 'error'
        if ($failure.Kind -eq 'permission') {
            $status = 'denied'
            $why = 'The account cannot read names from Microsoft Entra ID. It needs directory read access (Microsoft Graph Directory.Read.All).'
        }
        elseif ($failure.Kind -eq 'throttled') { $why = 'Microsoft Graph kept throttling the request. Wait a few minutes and run discovery again.' }
        elseif ($failure.Thrown -or $failure.Status -eq 0) {
            $status = 'unavailable'
            $why = "Microsoft Graph could not be reached with this sign-in. Detail: $detail"
        }
        else { $why = "Reading principal names failed. Detail: $detail" }
        if ($principals.Count -eq 0) {
            return [pscustomobject]@{ Section = [ordered]@{ status = $status; message = "$why $idsOnly" }; Lists = [ordered]@{} }
        }
        return [pscustomobject]@{
            Section = [ordered]@{ status = $status; count = $principals.Count; message = "Names were read for $($principals.Count) of $($ids.Count) principals, then: $why" }
            Lists   = [ordered]@{ principals = $principals }
        }
    }
    if ($principals.Count -eq 0 -and $unnamed -gt 0) {
        return [pscustomobject]@{
            Section = [ordered]@{ status = 'denied'; message = "Microsoft Graph returned the principals without their names, which it does when the account may not read them. It needs directory read access (Microsoft Graph Directory.Read.All). $idsOnly" }
            Lists   = [ordered]@{}
        }
    }
    $section = [ordered]@{ status = 'ok'; count = $principals.Count }
    $missing = $ids.Count - $principals.Count
    if ($missing -gt 0) { $section.message = "$missing of $($ids.Count) principals have no name: they were deleted, are in another directory, are of a kind that is not read, or the account may not read them." }
    [pscustomobject]@{ Section = $section; Lists = [ordered]@{ principals = $principals } }
}

function Resolve-SpartanAtlasDiscoveryScope {
    <#
    Works out what one discovery run reads from its parameters and rejects
    combinations that contradict each other. Returns the subscription IDs and names,
    the management group, the resource group, the tag entries, and a label for
    messages. Discovery never goes beyond what is selected here: every subscription
    the account can see is read only with -AllSubscriptions.
    #>
    [CmdletBinding()]
    param(
        [string[]] $SubscriptionId,
        [switch] $AllSubscriptions,
        [string] $ManagementGroupId,
        [string] $ResourceGroupId,
        [string[]] $Tag,
        [string[]] $ResourceType,
        [string[]] $Location
    )
    $ids = @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $SubscriptionId)
    if ($AllSubscriptions -and ($ids.Count -gt 0 -or $ManagementGroupId)) {
        throw [System.ArgumentException]::new('SpartanAtlas: -AllSubscriptions reads every subscription the account can see, so it cannot be combined with -SubscriptionId or -ManagementGroupId. Give only one of them.')
    }
    if ($ManagementGroupId -and $ids.Count -gt 0) {
        throw [System.ArgumentException]::new('SpartanAtlas: give either -SubscriptionId or -ManagementGroupId, not both. -ManagementGroupId already reads every subscription under that management group.')
    }
    $resourceGroupName = $null
    if ($ResourceGroupId) {
        if ($AllSubscriptions -or $ManagementGroupId -or $ids.Count -gt 1) {
            throw [System.ArgumentException]::new('SpartanAtlas: -ResourceGroupId reads one resource group in one subscription, so it cannot be combined with several subscriptions, -AllSubscriptions or -ManagementGroupId.')
        }
        $rg = ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId $ResourceGroupId
        if ($ids.Count -eq 1 -and $ids[0] -ne $rg.SubscriptionId) {
            throw [System.ArgumentException]::new('SpartanAtlas: -SubscriptionId and the subscription in -ResourceGroupId differ. Leave out -SubscriptionId; the resource group ID already names its subscription.')
        }
        $ids = @($rg.SubscriptionId)
        $resourceGroupName = $rg.Name
    }
    $filter = ConvertTo-SpartanAtlasTagFilter -Tag $Tag -SplitComma
    $tags = @($filter.Keys | ForEach-Object { "$_=$($filter[$_])" })

    $names = @()
    $group = $null
    $mode = 'subscription'
    if ($ManagementGroupId) {
        $group = Assert-SpartanAtlasManagementGroupName -Name $ManagementGroupId
        $mode = 'managementGroup'
        $label = "management group $group"
    }
    elseif ($AllSubscriptions) {
        $context = Get-AzContext -ErrorAction SilentlyContinue
        if (-not $context) {
            throw [System.InvalidOperationException]::new('SpartanAtlas: no Azure session. Run npm run signin (or Connect-AzAccount), then try again.')
        }
        # Only the directory that is signed in: Resource Graph cannot read another one in the same run.
        $tenant = Get-SpartanAtlasProperty -InputObject $context -Path 'Tenant', 'Id'
        $listed = if ($tenant) { Get-AzSubscription -TenantId "$tenant" -WarningAction SilentlyContinue } else { Get-AzSubscription -WarningAction SilentlyContinue }
        $enabled = @($listed | Where-Object { "$($_.State)" -eq 'Enabled' } | Sort-Object { "$($_.Id)" })
        if ($enabled.Count -eq 0) {
            throw [System.InvalidOperationException]::new('SpartanAtlas: the signed-in account cannot see any enabled subscription. Ask for the Reader role on the subscriptions to map.')
        }
        $ids = @($enabled | ForEach-Object { [guid]"$($_.Id)" })
        $names = @($enabled | ForEach-Object { "$($_.Name)" })
    }
    elseif ($ids.Count -le 1) {
        $one = if ($ids.Count -eq 1) { Resolve-SpartanAtlasSubscription -SubscriptionId $ids[0] } else { Resolve-SpartanAtlasSubscription }
        $ids = @($one.Id)
        $names = @($one.Name)
    }
    if ($mode -ne 'managementGroup') {
        if ($ids.Count -gt 1) { $mode = 'subscriptions'; $label = "$($ids.Count) subscriptions" }
        else { $label = if ($names.Count -gt 0 -and $names[0]) { $names[0] } else { "$($ids[0])" } }
    }
    [pscustomobject]@{
        Mode              = $mode
        SubscriptionId    = [guid[]]$ids
        SubscriptionName  = [string[]]$names
        ManagementGroupId = $group
        ResourceGroupName = $resourceGroupName
        Tag               = [string[]]$tags
        ResourceType      = [string[]]@(ConvertTo-SpartanAtlasResourceTypeList -ResourceType $ResourceType -SplitComma)
        Location          = [string[]]@(ConvertTo-SpartanAtlasLocationList -Location $Location -SplitComma)
        Label             = $label
    }
}

function Connect-SpartanAtlasServicePrincipal {
    <#
    .SYNOPSIS
    Sign in to Azure as a service principal, for unattended or scheduled discovery.
    .DESCRIPTION
    Never prompts. Uses a certificate (-CertificateThumbprint) or, without one, the
    client secret in the environment variable SPARTANATLAS_CLIENT_SECRET. The secret
    is never a parameter, is never printed or logged, is handed to Connect-AzAccount as
    a SecureString, and the variable is removed from this process afterwards, whether
    sign-in worked or not. Returns the selected subscription's name and how many
    enabled subscriptions the principal can see; no account or tenant detail.
    #>
    [CmdletBinding()]
    param(
        [string] $ApplicationId,
        [string] $Tenant,
        [string] $CertificateThumbprint,
        [string] $SubscriptionId
    )
    $plain = $null
    $secure = $null
    $connect = $null
    $method = $null
    try {
        $application = [guid]::Empty
        if (-not $ApplicationId -or $ApplicationId -notmatch "^$($script:GuidPattern)$" -or -not [guid]::TryParse($ApplicationId, [ref] $application)) {
            throw [System.ArgumentException]::new('SpartanAtlas: service principal sign-in needs -ApplicationId, the application (client) ID of the service principal, a GUID.')
        }
        if (-not $Tenant -or ($Tenant -notmatch "^$($script:GuidPattern)$" -and $Tenant -notmatch '^[A-Za-z0-9]([A-Za-z0-9\-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9\-]*[A-Za-z0-9])?)+$')) {
            throw [System.ArgumentException]::new('SpartanAtlas: service principal sign-in needs -Tenant, the directory (tenant) ID or its domain name, for example contoso.onmicrosoft.com.')
        }
        $connect = @{ ServicePrincipal = $true; Tenant = $Tenant }
        if ($SubscriptionId) {
            $selected = @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $SubscriptionId)
            if ($selected.Count -ne 1) { throw [System.ArgumentException]::new('SpartanAtlas: sign-in selects one subscription. Give a single subscription ID with -SubscriptionId.') }
            $connect.Subscription = "$($selected[0])"
        }
        if ($CertificateThumbprint) {
            $thumbprint = ($CertificateThumbprint -replace '[\s:]', '').ToUpperInvariant()
            if ($thumbprint -notmatch '^[0-9A-F]{40,64}$') {
                throw [System.ArgumentException]::new('SpartanAtlas: -CertificateThumbprint is not a certificate thumbprint. Give the 40 hexadecimal characters shown for the certificate.')
            }
            $connect.ApplicationId = "$application"
            $connect.CertificateThumbprint = $thumbprint
            $method = 'certificate'
        }
        else {
            $plain = [System.Environment]::GetEnvironmentVariable($script:ClientSecretVariable, 'Process')
            if ([string]::IsNullOrWhiteSpace($plain)) {
                throw [System.InvalidOperationException]::new("SpartanAtlas: service principal sign-in needs a client secret in the environment variable $($script:ClientSecretVariable), or a certificate given with -CertificateThumbprint. The secret is never taken as a parameter.")
            }
            $secure = [System.Security.SecureString]::new()
            foreach ($character in $plain.ToCharArray()) { $secure.AppendChar($character) }
            $secure.MakeReadOnly()
            $connect.Credential = [System.Management.Automation.PSCredential]::new("$application", $secure)
            $method = 'secret'
        }
        try {
            Connect-AzAccount @connect -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null
        }
        catch {
            # Azure's own text names the application and tenant; keep only its error code.
            $code = [regex]::Match("$($_.Exception.Message)", 'AADSTS\d+')
            $hint = if ($code.Success) { " Microsoft Entra error $($code.Value)." } else { '' }
            $what = if ($method -eq 'certificate') { 'the certificate is installed for this user and has not expired' } else { 'the client secret is current' }
            throw [System.InvalidOperationException]::new("SpartanAtlas: service principal sign-in failed.$hint Check the application ID and tenant, and that $what.")
        }
    }
    finally {
        # Remove the secret from this process whatever happened. The shell that started
        # this process keeps its own copy; clear it there too when it is no longer needed.
        [System.Environment]::SetEnvironmentVariable($script:ClientSecretVariable, $null, 'Process')
        $plain = $null
        if ($connect -is [hashtable]) { $connect.Remove('Credential') }
        $secure = $null
    }

    $count = 0
    if (-not $SubscriptionId) {
        $enabled = @(Get-AzSubscription -WarningAction SilentlyContinue | Where-Object { "$($_.State)" -eq 'Enabled' } | Sort-Object Name)
        $count = $enabled.Count
        if ($count -eq 0) {
            throw [System.InvalidOperationException]::new('SpartanAtlas: signed in, but this service principal cannot see any enabled subscription. Give it the Reader role on the subscription or resource group to map.')
        }
        if ($count -eq 1) { Set-AzContext -SubscriptionObject $enabled[0] -WarningAction SilentlyContinue | Out-Null }
    }
    else { $count = 1 }
    $context = Get-AzContext -ErrorAction SilentlyContinue
    [pscustomobject]@{
        Method            = $method
        SubscriptionCount = $count
        SubscriptionName  = if ($count -eq 1) { Get-SpartanAtlasProperty -InputObject $context -Path 'Subscription', 'Name' } else { $null }
    }
}

function Select-SpartanAtlasSignedInSubscription {
    <#
    After a sign-in that must not prompt: says how many enabled subscriptions the
    identity can see, and selects the only one when there is exactly one. With
    -SubscriptionGiven the sign-in already selected it. -Who names the identity in
    the message when it can see none.
    #>
    [CmdletBinding()]
    param([switch] $SubscriptionGiven, [Parameter(Mandatory)] [string] $Who)
    $count = 1
    if (-not $SubscriptionGiven) {
        $enabled = @(Get-AzSubscription -WarningAction SilentlyContinue | Where-Object { "$($_.State)" -eq 'Enabled' } | Sort-Object Name)
        $count = $enabled.Count
        if ($count -eq 0) {
            throw [System.InvalidOperationException]::new("SpartanAtlas: signed in, but $Who cannot see any enabled subscription. Give it the Reader role on the subscription or resource group to map.")
        }
        if ($count -eq 1) { Set-AzContext -SubscriptionObject $enabled[0] -WarningAction SilentlyContinue | Out-Null }
    }
    $context = Get-AzContext -ErrorAction SilentlyContinue
    [pscustomobject]@{
        SubscriptionCount = $count
        SubscriptionName  = if ($count -eq 1) { Get-SpartanAtlasProperty -InputObject $context -Path 'Subscription', 'Name' } else { $null }
    }
}

function Connect-SpartanAtlasManagedIdentity {
    <#
    .SYNOPSIS
    Sign in to Azure with the managed identity of the Azure resource this runs on.
    .DESCRIPTION
    Never prompts and uses no secret: Azure gives the token to the resource itself
    (a virtual machine, Azure Automation, Container Apps, a self-hosted agent on
    Azure). Without -ClientId the system-assigned identity is used; with it, the
    user-assigned identity that has that client ID. Works only on such a resource.
    Returns the selected subscription's name and how many enabled subscriptions the
    identity can see; no account or tenant detail.
    #>
    [CmdletBinding()]
    param(
        # Client ID of a user-assigned managed identity. Leave out for the system-assigned one.
        [string] $ClientId,
        [string] $SubscriptionId
    )
    $connect = @{ Identity = $true }
    if ($ClientId) {
        $client = [guid]::Empty
        if ($ClientId -notmatch "^$($script:GuidPattern)$" -or -not [guid]::TryParse($ClientId, [ref] $client)) {
            throw [System.ArgumentException]::new('SpartanAtlas: -ManagedIdentityClientId is the client ID of a user-assigned managed identity, a GUID. Leave it out to use the system-assigned identity.')
        }
        $connect.AccountId = "$client"
    }
    if ($SubscriptionId) {
        $selected = @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $SubscriptionId)
        if ($selected.Count -ne 1) { throw [System.ArgumentException]::new('SpartanAtlas: sign-in selects one subscription. Give a single subscription ID with -SubscriptionId.') }
        $connect.Subscription = "$($selected[0])"
    }
    try {
        Connect-AzAccount @connect -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null
    }
    catch {
        # Azure's own text can name the identity and tenant; keep only its error code.
        $code = [regex]::Match("$($_.Exception.Message)", 'AADSTS\d+')
        $hint = if ($code.Success) { " Microsoft Entra error $($code.Value)." } else { '' }
        $which = if ($ClientId) { 'that the user-assigned identity with this client ID is attached to this resource' } else { 'that this resource has a system-assigned identity turned on' }
        throw [System.InvalidOperationException]::new("SpartanAtlas: managed identity sign-in failed.$hint It works only on an Azure resource with a managed identity (for example a virtual machine or Azure Automation). Check $which.")
    }
    $chosen = Select-SpartanAtlasSignedInSubscription -SubscriptionGiven:([bool]$SubscriptionId) -Who 'this managed identity'
    [pscustomobject]@{
        Method            = if ($ClientId) { 'userAssignedIdentity' } else { 'systemAssignedIdentity' }
        SubscriptionCount = $chosen.SubscriptionCount
        SubscriptionName  = $chosen.SubscriptionName
    }
}

function Use-SpartanAtlasExistingSession {
    <#
    .SYNOPSIS
    Use the Azure session that is already there, without signing in.
    .DESCRIPTION
    For a shell where Connect-AzAccount was already run, or a pipeline step that signs
    in before this one. Never calls Connect-AzAccount and never prompts. Checks that
    an Az context with an account exists and stops with a clear message when there
    is none. With -SubscriptionId it selects that subscription in the session.
    Whether the session's token is still valid is known only when Azure is first
    asked, so an expired session is reported by discovery, not here.
    Returns the kind of account and the selected subscription's name; no account
    name or tenant detail.
    #>
    [CmdletBinding()]
    param([string] $SubscriptionId)
    $context = Get-AzContext -ErrorAction SilentlyContinue
    if (-not $context -or -not (Get-SpartanAtlasProperty -InputObject $context -Path 'Account')) {
        throw [System.InvalidOperationException]::new('SpartanAtlas: -UseExistingSession found no Azure session in this PowerShell. Sign in first (Connect-AzAccount, or npm run signin), or leave out -UseExistingSession.')
    }
    if ($SubscriptionId) {
        $selected = @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $SubscriptionId)
        if ($selected.Count -ne 1) { throw [System.ArgumentException]::new('SpartanAtlas: sign-in selects one subscription. Give a single subscription ID with -SubscriptionId.') }
        try { Set-AzContext -Subscription "$($selected[0])" -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null }
        catch { throw [System.InvalidOperationException]::new('SpartanAtlas: the existing session cannot select that subscription. Check the subscription ID and that the signed-in account can see it, or sign in again.') }
        $context = Get-AzContext -ErrorAction SilentlyContinue
    }
    [pscustomobject]@{
        Method           = 'existingSession'
        AccountType      = "$(Get-SpartanAtlasProperty -InputObject $context -Path 'Account', 'Type')"
        SubscriptionName = Get-SpartanAtlasProperty -InputObject $context -Path 'Subscription', 'Name'
    }
}

function Get-SpartanAtlasAzureInventory {
    <#
    .SYNOPSIS
    Read Azure resources through Azure Resource Graph: one or more subscriptions, one
    management group, or one resource group, optionally narrowed to tags.
    .DESCRIPTION
    Read-only. Requires an existing Az session (Connect-AzAccount) with Reader access to the scope.
    Returns an ordered dictionary in spartanatlas.azure-inventory/v1 format (docs/inventory-format.md).

    -Containers also reads management groups, subscriptions and resource groups.
    -Governance also reads Advisor recommendations, policy compliance, Defender for
    Cloud assessments and role assignments. Each of these is read on its own; one that
    fails is explained in "sections" and does not stop the others. Only a failure to
    read the resources stops discovery.
    -GovernanceDetail reads all of -Governance and, in addition, policy assignments,
    the policy definitions and initiatives they use, policy exemptions, the Defender
    for Cloud secure score and plans as they are set now, the role definitions that
    assignments use, and management locks (the one part that is not in Resource
    Graph: an Azure Resource Manager GET per subscription). Nothing is changed.
    -PrincipalNames, with -Governance, also reads the display names of the principals
    in the role assignments from Microsoft Graph. Names of people are personal data,
    so this is never done unless asked. Only the object ID, display name and kind of
    each principal are kept.
    -Cost also reads the actual cost of the period per resource and service, from the
    Cost Management query API, one subscription at a time. It needs the Cost Management
    Reader role. With a resource group or tag filter, only the cost of the resources
    that were read is listed. -CostType Amortized reads amortized instead of actual
    cost. -CostHistoryMonths adds each subscription's total for that many full
    calendar months. Neither switch writes to Azure or turns on a service.
    #>
    [CmdletBinding()]
    param(
        [guid[]] $SubscriptionId,
        [string] $ResourceGroupName,
        # Display names only, in the same order as -SubscriptionId, recorded in the inventory scope.
        [string[]] $SubscriptionName,
        [ValidateRange(1, 1000)] [int] $PageSize = $script:MaxPageSize,
        # Read every subscription under this management group instead of -SubscriptionId.
        [string] $ManagementGroupId,
        # name=value entries; only resources carrying every one are read.
        [string[]] $Tag,
        # Only resources of these types. Any type is accepted and returned untouched.
        [string[]] $ResourceType,
        # Only resources in these regions (short names: westus2).
        [string[]] $Location,
        # Say what is being read: Bar (a progress bar) or Lines (plain lines, for a log).
        [ValidateSet('None', 'Bar', 'Lines')] [string] $Progress = 'None',
        [switch] $Containers,
        [switch] $Governance,
        # More governance, and -Governance itself: policy assignments, the definitions they
        # use, exemptions, secure score, Defender plans, role definitions and locks.
        [switch] $GovernanceDetail,
        # With -Governance: also read the display names of the principals in role assignments (Microsoft Graph).
        [switch] $PrincipalNames,
        # Also read actual cost per resource and service (Cost Management), per subscription.
        [switch] $Cost,
        # LastMonth is the last full calendar month; MonthToDate; Last30Days ends yesterday. In UTC.
        [ValidateSet('LastMonth', 'MonthToDate', 'Last30Days')] [string] $CostPeriod = 'LastMonth',
        # Actual cost, or amortized cost (reservations and savings plans spread over the time they cover).
        [ValidateSet('Actual', 'Amortized')] [string] $CostType = 'Actual',
        # With -Cost: also read each subscription's total for this many full calendar months before the current one.
        [ValidateRange(0, 12)] [int] $CostHistoryMonths = 0,
        # Also read child and instance records from the other Azure Resource Graph tables (scale set instances, DNS record sets, backup items and more) and add them to resources.
        [switch] $ResourceDetail,
        # Also read which targets the applications called, from Application Insights data in the Log Analytics workspaces read. Counts and names only.
        [switch] $RuntimeDependencies,
        # With -RuntimeDependencies: how many days back to look.
        [ValidateRange(1, 30)] [int] $RuntimeDependencyDays = 1,
        # How many subscriptions one Resource Graph request names.
        [ValidateRange(1, 1000)] [int] $SubscriptionBatchSize = $script:SubscriptionBatchSize
    )

    $ids = @($SubscriptionId | Where-Object { $null -ne $_ } | ForEach-Object { "$_" } | Select-Object -Unique)
    $group = $null
    if ($ManagementGroupId) {
        if ($ids.Count -gt 0) { throw [System.ArgumentException]::new('SpartanAtlas: give either -SubscriptionId or -ManagementGroupId, not both.') }
        $group = Assert-SpartanAtlasManagementGroupName -Name $ManagementGroupId
    }
    elseif ($ids.Count -eq 0) {
        throw [System.ArgumentException]::new('SpartanAtlas: give -SubscriptionId or -ManagementGroupId. Discovery reads only what is selected.')
    }
    if ($ResourceGroupName) {
        if ($group -or $ids.Count -ne 1) { throw [System.ArgumentException]::new('SpartanAtlas: a resource group can be read only together with the one subscription it is in.') }
        Assert-SpartanAtlasResourceGroupName -Name $ResourceGroupName
    }
    $tagFilter = ConvertTo-SpartanAtlasTagFilter -Tag $Tag
    $typeFilter = @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType $ResourceType)
    $locationFilter = @(ConvertTo-SpartanAtlasLocationList -Location $Location)
    # With any of these filters, governance and cost are kept only for the resources that were read.
    $narrowedToResources = $tagFilter.Count -gt 0 -or $typeFilter.Count -gt 0 -or $locationFilter.Count -gt 0
    $narrowedTo = if ($typeFilter.Count -eq 0 -and $locationFilter.Count -eq 0) { 'tagged resources' } else { 'the resources matching the tag, type and region filters' }
    $single = -not $group -and $ids.Count -eq 1
    $script:ProgressMode = $Progress
    $script:ProgressStage = 'Resources'

    if (-not (Get-AzContext -ErrorAction SilentlyContinue)) {
        throw [System.InvalidOperationException]::new('SpartanAtlas: no Azure session. Run npm run signin (or Connect-AzAccount), then try again.')
    }

    $graph = @{ PageSize = $PageSize; BatchSize = $SubscriptionBatchSize }
    if ($group) { $graph.ManagementGroup = $group } else { $graph.Subscription = [string[]]$ids }

    $queryIds = if ($single) { [guid[]]@($ids[0]) } else { $null }
    $query = New-SpartanAtlasResourceGraphQuery -SubscriptionId $queryIds -ResourceGroupName $ResourceGroupName -Tag $Tag -ResourceType $typeFilter -Location $locationFilter
    $scopeText = if ($group) { "management group '$group'" }
    elseif (-not $single) { "$($ids.Count) subscriptions" }
    elseif ($ResourceGroupName) { "resource group '$ResourceGroupName' in subscription $($ids[0])" }
    else { "subscription $($ids[0])" }

    $read = Invoke-SpartanAtlasGraphQuery @graph -Query $query
    # A read that fails after some pages keeps what was already read; the inventory then says it is incomplete.
    $resourcesPartial = $null
    if ($read.Failed -and $read.Rows.Count -gt 0) {
        $resourcesPartial = Get-SpartanAtlasSectionFailure -Result $read -Label 'all of the resources'
        Write-Warning "SpartanAtlas: only part of the resources was read for $scopeText ($($read.Rows.Count) so far). The inventory is written and marked incomplete."
    }
    elseif ($read.Failed) {
        $script:ProgressMode = 'None'
        $kind = $read.Kind
        $message = switch ($kind) {
            'permission'     { "SpartanAtlas: Azure denied read access to $scopeText. Ask for the Reader role on that scope." }
            'authentication' { 'SpartanAtlas: the Azure session is missing or expired. Run npm run signin, then try again.' }
            'subscription'   { if ($single) { "SpartanAtlas: subscription $($ids[0]) was not found for the signed-in account." } else { "SpartanAtlas: a subscription in $scopeText was not found for the signed-in account." } }
            'throttled'      { 'SpartanAtlas: Azure Resource Graph throttled the request. Wait a minute and try again.' }
            default          { "SpartanAtlas: Azure Resource Graph query failed on page $($read.Page): $(Protect-SpartanAtlasMessage -Text $read.Exception.Message)" }
        }
        $err = [System.Management.Automation.ErrorRecord]::new(
            [System.InvalidOperationException]::new($message, $read.Exception),
            "SpartanAtlas.Discovery.$kind",
            [System.Management.Automation.ErrorCategory]::ReadError,
            $scopeText)
        $PSCmdlet.ThrowTerminatingError($err)
    }
    $rows = $read.Rows
    $page = $read.Pages

    if ($rows.Count -eq 0) {
        Write-Warning "SpartanAtlas: no resources returned for $scopeText. The scope may be empty, or the signed-in account may lack Reader access (Azure Resource Graph omits what you cannot read)."
    }

    $resources = @($rows | ForEach-Object {
        $row = $_
        $record = [ordered]@{}
        # Optional columns are kept only when Resource Graph returned them.
        foreach ($column in 'id', 'name', 'type', 'location', 'resourceGroup', 'subscriptionId', 'kind', 'sku', 'tags', 'identity', 'zones', 'managedBy', 'properties') {
            $p = $row.PSObject.Properties[$column]
            if ($p -and ($null -ne $p.Value -or $column -in 'id', 'name', 'type', 'location', 'resourceGroup', 'subscriptionId', 'properties')) { $record[$column] = $p.Value }
            elseif (-not $p -and $column -in 'location', 'resourceGroup', 'subscriptionId', 'properties') { $record[$column] = $null }
        }
        $record
    })

    $sections = [ordered]@{
        resources       = if ($null -ne $resourcesPartial) { [ordered]@{ status = $resourcesPartial.status; count = $resources.Count; message = "Only part of the resources was read: the read stopped at request $($read.Page). $($resourcesPartial.message)" } } elseif ($resources.Count -eq 0) { [ordered]@{ status = 'empty' } } else { [ordered]@{ status = 'ok'; count = $resources.Count } }
        containers      = [ordered]@{ status = 'not-requested' }
        advisor         = [ordered]@{ status = 'not-requested' }
        policy          = [ordered]@{ status = 'not-requested' }
        security        = [ordered]@{ status = 'not-requested' }
        roleAssignments = [ordered]@{ status = 'not-requested' }
    }

    # Resource detail: only when asked. The records join resources, so everything after
    # this (scope, governance, cost) sees them as resources that were read.
    if ($ResourceDetail) {
        try {
            $knownId = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
            foreach ($resource in $resources) { if ($resource['id']) { [void]$knownId.Add("$($resource['id'])".TrimEnd('/')) } }
            $detailArgs = @{ Graph = $graph; KnownId = $knownId }
            if ($ResourceGroupName -and $single) { $detailArgs.ScopePrefix = "/subscriptions/$($ids[0])/resourceGroups/$ResourceGroupName" }
            if ($narrowedToResources) { $detailArgs.ParentIdSet = [System.Collections.Generic.HashSet[string]]::new($knownId, [System.StringComparer]::OrdinalIgnoreCase) }
            $part = Read-SpartanAtlasResourceDetailSection @detailArgs
            $sections.resourceDetail = $part.Section
            if ($part.Records.Count -gt 0) { $resources = @(Get-SpartanAtlasSortedItem -Item (@($resources) + @($part.Records)) -Field 'id') }
        }
        catch {
            $sections.resourceDetail = [ordered]@{ status = 'error'; message = "Reading resource detail failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
        }
    }

    $containerSet = $null
    if ($Containers) {
        $script:ProgressStage = 'Management groups, subscriptions and resource groups'
        Write-SpartanAtlasProgress
        $part = Read-SpartanAtlasContainerSection -Graph $graph -ResourceGroupName $ResourceGroupName
        $sections.containers = $part.Section
        $containerSet = $part.Value
    }

    # Every subscription read, with its name where one is known.
    $subscriptions = [ordered]@{}
    $givenNames = @($SubscriptionName)
    for ($i = 0; $i -lt $ids.Count; $i++) {
        $name = if ($i -lt $givenNames.Count -and $givenNames[$i]) { $givenNames[$i] } else { $null }
        $subscriptions[$ids[$i].ToLowerInvariant()] = [ordered]@{ id = $ids[$i]; name = $name }
    }
    if ($containerSet) {
        foreach ($sub in $containerSet.subscriptions) {
            $key = "$($sub.subscriptionId)".ToLowerInvariant()
            if (-not $key) { continue }
            if ($subscriptions.Contains($key)) { if (-not $subscriptions[$key].name) { $subscriptions[$key].name = $sub.name } }
            elseif ($group) { $subscriptions[$key] = [ordered]@{ id = "$($sub.subscriptionId)"; name = $sub.name } }
        }
    }
    if ($group) {
        foreach ($resource in $resources) {
            $key = "$($resource['subscriptionId'])".ToLowerInvariant()
            if ($key -and -not $subscriptions.Contains($key)) { $subscriptions[$key] = [ordered]@{ id = "$($resource['subscriptionId'])"; name = $null } }
        }
    }
    $subscriptionList = @($subscriptions.Values)
    # Which subscriptions the partial read did not finish, so that a later comparison does
    # not take their missing resources for deleted ones. Under a management group the
    # failed request names no subscription, so every subscription of the group is listed,
    # but only when the list of them was read (the containers). Without it the only
    # subscriptions known are those that already returned a resource, and listing them
    # would say that one never reached was read in full. The field is then left out,
    # which means: any resource may be missing.
    if ($null -ne $resourcesPartial) {
        $unread = @($read.Unread | Where-Object { $_ })
        if ($unread.Count -eq 0 -and $group -and $containerSet -and $sections.containers.status -eq 'ok' -and -not $sections.containers.Contains('message')) {
            $unread = @($containerSet.subscriptions | ForEach-Object { "$($_.subscriptionId)" } | Where-Object { $_ })
        }
        if ($unread.Count -gt 0) { $sections.resources.failedSubscriptions = [string[]]@($unread | ForEach-Object { $_.ToLowerInvariant() } | Select-Object -Unique) }
        else { $sections.resources.message = "$($sections.resources.message) The subscriptions of the scope could not be listed, so a resource of any subscription may be missing.".Trim() }
    }

    $scope = [ordered]@{}
    if ($subscriptionList.Count -eq 1) {
        $scope.subscriptionId = $subscriptionList[0].id
        if ($subscriptionList[0].name) { $scope.subscriptionName = $subscriptionList[0].name }
    }
    $scope.subscriptions = $subscriptionList
    if ($group) { $scope.managementGroup = $script:ManagementGroupIdPrefix + $group }
    if ($ResourceGroupName) { $scope.resourceGroup = $ResourceGroupName }
    if ($tagFilter.Count -gt 0) { $scope.tags = $tagFilter }
    if ($typeFilter.Count -gt 0) { $scope.resourceTypes = [string[]]$typeFilter }
    if ($locationFilter.Count -gt 0) { $scope.locations = [string[]]$locationFilter }

    if ($GovernanceDetail) { $Governance = $true }
    $governanceLists = [ordered]@{}
    if ($Governance) {
        $scopePrefix = if ($ResourceGroupName) { "/subscriptions/$($ids[0])/resourceGroups/$ResourceGroupName" } else { $null }
        # With a tag filter, governance is kept only for the resources that were read.
        $resourceIdSet = $null
        if ($narrowedToResources) {
            $resourceIdSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
            foreach ($resource in $resources) { if ($resource['id']) { [void]$resourceIdSet.Add("$($resource['id'])") } }
        }
        $ancestors = $null
        if ($scopePrefix -and $containerSet) {
            $ancestors = @()
            $next = @($containerSet.subscriptions | Where-Object { "$($_.subscriptionId)" -ieq $ids[0] } | ForEach-Object { $_.managementGroup })
            $guard = 0
            while ($next.Count -gt 0 -and $next[0] -and $guard -lt 50) {
                $ancestors += $next[0]
                $guard++
                $current = $next[0]
                $next = @($containerSet.managementGroups | Where-Object { $_.id -ieq $current } | ForEach-Object { $_.parent })
            }
        }
        $readers = [ordered]@{
            advisor         = { Read-SpartanAtlasAdvisorSection -Graph $graph -ScopePrefix $scopePrefix -ResourceIdSet $resourceIdSet }
            policy          = { Read-SpartanAtlasPolicySection -Graph $graph -ScopePrefix $scopePrefix -ResourceIdSet $resourceIdSet }
            security        = { Read-SpartanAtlasSecuritySection -Graph $graph -ScopePrefix $scopePrefix -ResourceIdSet $resourceIdSet }
            roleAssignments = { Read-SpartanAtlasRoleAssignmentSection -Graph $graph -ScopePrefix $scopePrefix -AncestorGroupId $ancestors }
        }
        if ($GovernanceDetail) {
            $lockIds = [string[]]@($subscriptionList | ForEach-Object { "$($_.id)" } | Where-Object { $_ -match "^$($script:GuidPattern)$" })
            $readers.policyAssignments = { Read-SpartanAtlasPolicyAssignmentSection -Graph $graph -ScopePrefix $scopePrefix -AncestorGroupId $ancestors }
            # The two below use what the readers before them returned.
            $readers.policyDefinitions = {
                if (-not $governanceLists.Contains('policyAssignments')) { return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'Policy assignments were not read, so the definitions they use are not known.' }; Lists = [ordered]@{} } }
                Read-SpartanAtlasPolicyDefinitionSection -Graph $graph -Assignment @($governanceLists['policyAssignments'])
            }
            $readers.policyExemptions = { Read-SpartanAtlasPolicyExemptionSection -Graph $graph -ScopePrefix $scopePrefix -AncestorGroupId $ancestors -ResourceIdSet $resourceIdSet }
            $readers.secureScores = { Read-SpartanAtlasSecureScoreSection -Graph $graph }
            $readers.defenderPlans = { Read-SpartanAtlasDefenderPlanSection -Graph $graph }
            $readers.roleDefinitions = {
                if (-not $governanceLists.Contains('roleAssignments')) { return [pscustomobject]@{ Section = [ordered]@{ status = 'unavailable'; message = 'Role assignments were not read, so the roles they use are not known.' }; Lists = [ordered]@{} } }
                Read-SpartanAtlasRoleDefinitionSection -Graph $graph -RoleAssignment @($governanceLists['roleAssignments'])
            }
            $readers.locks = { Read-SpartanAtlasLockSection -SubscriptionId $lockIds -ScopePrefix $scopePrefix -ResourceIdSet $resourceIdSet }
        }
        foreach ($name in $readers.Keys) {
            $script:ProgressStage = "Governance: $name"
            Write-SpartanAtlasProgress
            try {
                $part = & $readers[$name]
                $sections[$name] = $part.Section
                foreach ($list in $part.Lists.Keys) { $governanceLists[$list] = $part.Lists[$list] }
            }
            catch {
                # Nothing a single section does may stop the others or lose the resources already read.
                $sections[$name] = [ordered]@{ status = 'error'; message = "Reading this section failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
            }
        }
    }

    # Display names of principals: only when asked, and only for the role assignments that were read.
    if ($PrincipalNames) {
        if (-not $Governance) {
            $sections.principals = [ordered]@{ status = 'not-requested'; message = 'Principal names are read together with role assignments. Add -Governance.' }
        }
        elseif (-not $governanceLists.Contains('roleAssignments')) {
            $sections.principals = [ordered]@{ status = 'unavailable'; message = 'Role assignments were not read, so there are no principals to name.' }
        }
        else {
            $script:ProgressStage = 'Principal names'
            Write-SpartanAtlasProgress
            try {
                $part = Read-SpartanAtlasPrincipalSection -RoleAssignment @($governanceLists['roleAssignments'])
                $sections.principals = $part.Section
                foreach ($list in $part.Lists.Keys) { $governanceLists[$list] = $part.Lists[$list] }
            }
            catch {
                $sections.principals = [ordered]@{ status = 'error'; message = "Reading principal names failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message) Role assignments show object IDs only." }
            }
        }
    }

    # Cost: only when asked, one subscription at a time, so one that fails does not lose the others.
    $costValue = $null
    if ($Cost) {
        $script:ProgressStage = 'Cost'
        Write-SpartanAtlasProgress
        try {
            $costArgs = @{
                SubscriptionId = [string[]]@($subscriptionList | ForEach-Object { "$($_.id)" } | Where-Object { $_ -match "^$($script:GuidPattern)$" })
                Period         = Get-SpartanAtlasCostPeriod -Name $CostPeriod
                CostType       = $CostType
            }
            if ($ResourceGroupName) { $costArgs.ScopePrefix = "/subscriptions/$($ids[0])/resourceGroups/$ResourceGroupName"; $costArgs.ResourceGroupName = $ResourceGroupName }
            if ($narrowedToResources) {
                $costArgs.NarrowedTo = $narrowedTo
                $costIdSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
                foreach ($resource in $resources) { if ($resource['id']) { [void]$costIdSet.Add("$($resource['id'])".TrimEnd('/')) } }
                $costArgs.ResourceIdSet = $costIdSet
            }
            $part = Read-SpartanAtlasCostSection @costArgs
            $sections.cost = $part.Section
            $costValue = $part.Value
            if ($CostHistoryMonths -gt 0) {
                # Monthly totals, only for the subscriptions whose cost could be read just now.
                if ($null -eq $costValue) {
                    $sections.costHistory = [ordered]@{ status = 'unavailable'; message = 'Cost could not be read, so the monthly totals were not asked for.' }
                }
                elseif ($part.Stopped) {
                    $sections.costHistory = [ordered]@{ status = 'error'; message = 'Cost Management was throttling, so the monthly totals were not asked for. Wait, then run discovery again.' }
                }
                else {
                    $script:ProgressStage = 'Monthly cost totals'
                    Write-SpartanAtlasProgress
                    try {
                        $history = Read-SpartanAtlasCostHistorySection -SubscriptionId $part.ReadSubscriptionId -Month @(Get-SpartanAtlasCostHistoryMonth -Months $CostHistoryMonths) -CostType $CostType -ResourceGroupName $ResourceGroupName
                        $sections.costHistory = $history.Section
                        if ($null -ne $history.Value) { $costValue.history = @($history.Value) }
                    }
                    catch {
                        $sections.costHistory = [ordered]@{ status = 'error'; message = "Reading the monthly totals failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
                    }
                }
            }
        }
        catch {
            $costValue = $null
            $sections.cost = [ordered]@{ status = 'error'; message = "Reading cost failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
        }
    }

    # Runtime dependencies: only when asked; one workspace at a time.
    $runtimeValue = $null
    if ($RuntimeDependencies) {
        $script:ProgressStage = 'Runtime dependencies'
        Write-SpartanAtlasProgress
        try {
            $runtimeArgs = @{ Resource = @($resources); SubscriptionId = @($scope.subscriptions | ForEach-Object { "$($_.id)" } | Where-Object { $_ }); Days = $RuntimeDependencyDays }
            if ($ResourceGroupName -and $single) { $runtimeArgs.ScopePrefix = "/subscriptions/$($ids[0])/resourceGroups/$ResourceGroupName" }
            $part = Read-SpartanAtlasRuntimeSection @runtimeArgs
            $sections.runtime = $part.Section
            $runtimeValue = $part.Value
        }
        catch {
            $runtimeValue = $null
            $sections.runtime = [ordered]@{ status = 'error'; message = "Reading runtime dependencies failed. Detail: $(Protect-SpartanAtlasMessage -Text $_.Exception.Message)" }
        }
    }

    $inventory = [ordered]@{
        format        = $script:InventoryFormat
        provider      = 'azure'
        source        = 'azure-resource-graph'
        scope         = $scope
        retrievedAt   = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        collectedWith = [ordered]@{
            powershell       = "$($PSVersionTable.PSVersion)"
            azAccounts       = "$(Get-Module Az.Accounts | Select-Object -First 1 | ForEach-Object { $_.Version })"
            azResourceGraph  = "$(Get-Module Az.ResourceGraph | Select-Object -First 1 | ForEach-Object { $_.Version })"
            pages            = $page
        }
    }
    # Whether everything that was asked for was read. A part Azure refused, or that
    # failed, makes the inventory incomplete; a part Azure does not offer for the
    # scope (unavailable) or that was not asked for does not.
    $reasons = @(foreach ($name in $sections.Keys) {
        $part = $sections[$name]
        if ($part.status -in 'denied', 'error') {
            [ordered]@{ section = $name; status = $part.status; message = if ($part.Contains('message')) { $part.message } else { $null } }
        }
    })
    $inventory.complete = $reasons.Count -eq 0
    if ($reasons.Count -gt 0) { $inventory.incomplete = $reasons }
    Write-SpartanAtlasProgress -Completed
    $script:ProgressMode = 'None'
    if ($containerSet) { $inventory.containers = $containerSet }
    $inventory.resources = $resources
    if ($Governance) { $inventory.governance = $governanceLists }
    if ($null -ne $runtimeValue) { $inventory.runtime = $runtimeValue }
    if ($null -ne $costValue) { $inventory.cost = $costValue }
    $inventory.sections = $sections
    $inventory
}

function Export-SpartanAtlasAzureInventory {
    <#
    .SYNOPSIS
    Write an inventory to a JSON file (UTF-8, no BOM). Refuses to overwrite unless -Force.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory, ValueFromPipeline)] [System.Collections.IDictionary] $Inventory,
        [Parameter(Mandatory)] [string] $Path,
        [switch] $Force
    )
    process {
        # Resolved by PowerShell, so a relative path also works when the current location
        # is a PowerShell drive or a network share, which .NET cannot use as a base path.
        $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
        if ((Test-Path -LiteralPath $full) -and -not $Force) {
            throw [System.IO.IOException]::new("SpartanAtlas: $Path exists. Use -Force to replace it.")
        }
        if ($PSCmdlet.ShouldProcess($full, 'Write SpartanAtlas inventory')) {
            $dir = Split-Path -Parent $full
            if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
            $json = $Inventory | ConvertTo-Json -Depth 100
            [System.IO.File]::WriteAllText($full, $json + "`n", [System.Text.UTF8Encoding]::new($false))
            Get-Item -LiteralPath $full
        }
    }
}

Export-ModuleMember -Function Initialize-SpartanAtlasAzModule, ConvertFrom-SpartanAtlasResourceGroupId, ConvertTo-SpartanAtlasTagFilter, ConvertTo-SpartanAtlasSubscriptionIdList, Assert-SpartanAtlasManagementGroupName, Resolve-SpartanAtlasDiscoveryScope, Connect-SpartanAtlasServicePrincipal, Connect-SpartanAtlasManagedIdentity, Use-SpartanAtlasExistingSession, Get-SpartanAtlasDefaultInventoryPath, Get-SpartanAtlasNodePath, New-SpartanAtlasResourceGraphQuery, Get-SpartanAtlasAzureInventory, Export-SpartanAtlasAzureInventory, Get-SpartanAtlasErrorKind, Resolve-SpartanAtlasSubscription, Test-SpartanAtlasUserName, Get-SpartanAtlasCostPeriod, Get-SpartanAtlasCostHistoryMonth, ConvertTo-SpartanAtlasResourceTypeList, ConvertTo-SpartanAtlasLocationList, Read-SpartanAtlasDiscoveryProfile
