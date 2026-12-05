#Requires -Version 7.4
# SpartanAtlas read-only Azure discovery.
# Queries Azure Resource Graph for one explicitly selected subscription, optionally
# narrowed to one resource group, and returns a spartanatlas.azure-inventory/v1 object.
# It never writes to Azure and never records tenant, account or credential details.

Set-StrictMode -Version Latest

$script:InventoryFormat = 'spartanatlas.azure-inventory/v1'
$script:MaxPageSize = 1000

function Initialize-SpartanAtlasAzModule {
    <#
    Imports the Az modules discovery needs. A module that is missing or older than
    its minimum version is installed first, after asking, from the PowerShell
    Gallery for the current user only (no administrator rights), on Windows, macOS
    and Linux. Set SPARTANATLAS_YES=1, or pass -Yes, to install without asking.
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
        $manual = 'Install-PSResource ' + (($missing | ForEach-Object { $_.Name }) -join ', ') + ' -Scope CurrentUser -TrustRepository'
        Write-Host "SpartanAtlas needs these PowerShell modules, which are not installed: $names."
        $agree = $Yes -or $env:SPARTANATLAS_YES -eq '1'
        if (-not $agree) {
            $answer = Read-Host 'Install them now for your account only, from the PowerShell Gallery? [Y/n]'
            $agree = $answer -notmatch '^(n|no)$'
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
        }
    }
    foreach ($m in $Module) {
        Import-Module $m.Name -MinimumVersion $m.MinimumVersion -Global
    }
}

function New-SpartanAtlasResourceGraphQuery {
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)] [guid] $SubscriptionId,
        [string] $ResourceGroupName
    )
    $lines = @(
        'Resources'
        "| where subscriptionId =~ '$SubscriptionId'"
    )
    if ($ResourceGroupName) {
        Assert-SpartanAtlasResourceGroupName -Name $ResourceGroupName
        $lines += "| where resourceGroup =~ '$ResourceGroupName'"
    }
    $lines += '| project id, name, type, location, resourceGroup, subscriptionId, kind, sku, tags, identity, zones, managedBy, properties'
    $lines += '| order by id asc'
    $lines -join "`n"
}

function Assert-SpartanAtlasResourceGroupName {
    [CmdletBinding()]
    param([Parameter(Mandatory)] [string] $Name)
    # Azure resource group names: 1-90 chars of letters, digits, '_', '-', '.', '(' and ')', not ending in '.'.
    if ($Name.Length -gt 90 -or $Name -notmatch '^[\p{L}\p{Nd}_\-\.\(\)]+$' -or $Name.EndsWith('.')) {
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
    $guid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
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
    if ($text -match 'AuthorizationFailed|AuthorizationPermissionMismatch|Forbidden|\b403\b|does not have (the )?authorization|InsufficientPermissions') { return 'permission' }
    if ($text -match 'Run Connect-AzAccount|No (Azure )?(subscription|account)s? (found|context)|AADSTS|token .*expired|Unauthorized|\b401\b') { return 'authentication' }
    if ($text -match 'SubscriptionNotFound|InvalidSubscriptionId') { return 'subscription' }
    if ($text -match 'RateLimiting|TooManyRequests|\b429\b|throttl') { return 'throttled' }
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
    inventories/<subscription>[-<resource-group>]-<yyyyMMdd-HHmm>.json, under the
    Git-ignored inventories/ folder. Names are reduced to lowercase ASCII letters,
    digits and hyphens, so the file name is valid on Windows, macOS and Linux (no
    : ? * < > | " \ /, and never a reserved device name such as CON or NUL).
    #>
    param(
        [Parameter(Mandatory)] [string] $SubscriptionLabel,
        [string] $ResourceGroupName,
        [datetime] $Now = (Get-Date),
        [string] $Folder = 'inventories'
    )
    $slug = {
        param([string] $text)
        $s = ($text.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
        if ($s.Length -gt 60) { $s = $s.Substring(0, 60).Trim('-') }
        if ($s) { $s } else { 'azure' }
    }
    $name = & $slug $SubscriptionLabel
    if ($ResourceGroupName) { $name += '-' + (& $slug $ResourceGroupName) }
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

function Get-SpartanAtlasAzureInventory {
    <#
    .SYNOPSIS
    Read the resources in one Azure subscription or resource group through Azure Resource Graph.
    .DESCRIPTION
    Read-only. Requires an existing Az session (Connect-AzAccount) with Reader access to the scope.
    Returns an ordered dictionary in spartanatlas.azure-inventory/v1 format.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [guid] $SubscriptionId,
        [string] $ResourceGroupName,
        # Display name only, recorded in the inventory scope for page titles.
        [string] $SubscriptionName,
        [ValidateRange(1, 1000)] [int] $PageSize = $script:MaxPageSize
    )

    if (-not (Get-AzContext -ErrorAction SilentlyContinue)) {
        throw [System.InvalidOperationException]::new('SpartanAtlas: no Azure session. Run npm run signin (or Connect-AzAccount), then try again.')
    }

    $query = New-SpartanAtlasResourceGraphQuery -SubscriptionId $SubscriptionId -ResourceGroupName $ResourceGroupName
    $scopeText = if ($ResourceGroupName) { "resource group '$ResourceGroupName' in subscription $SubscriptionId" } else { "subscription $SubscriptionId" }

    $rows = [System.Collections.Generic.List[object]]::new()
    $skipToken = $null
    $page = 0
    do {
        $page++
        $params = @{
            Query        = $query
            First        = $PageSize
            Subscription = @("$SubscriptionId")
            ErrorAction  = 'Stop'
        }
        if ($skipToken) { $params.SkipToken = $skipToken }
        try {
            $response = Search-AzGraph @params
        }
        catch {
            $caught = $_
            $kind = Get-SpartanAtlasErrorKind -ErrorRecord $caught
            $message = switch ($kind) {
                'permission'     { "SpartanAtlas: Azure denied read access to $scopeText. Ask for the Reader role on that scope." }
                'authentication' { 'SpartanAtlas: the Azure session is missing or expired. Run npm run signin, then try again.' }
                'subscription'   { "SpartanAtlas: subscription $SubscriptionId was not found for the signed-in account." }
                'throttled'      { 'SpartanAtlas: Azure Resource Graph throttled the request. Wait a minute and try again.' }
                default          { "SpartanAtlas: Azure Resource Graph query failed on page ${page}: $($caught.Exception.Message)" }
            }
            $err = [System.Management.Automation.ErrorRecord]::new(
                [System.InvalidOperationException]::new($message, $caught.Exception),
                "SpartanAtlas.Discovery.$kind",
                [System.Management.Automation.ErrorCategory]::ReadError,
                $scopeText)
            $PSCmdlet.ThrowTerminatingError($err)
        }
        if ($null -ne $response) {
            $data = if ($response.PSObject.Properties['Data']) { $response.Data } else { $response }
            foreach ($row in @($data)) { if ($null -ne $row) { $rows.Add($row) } }
            $skipToken = if ($response.PSObject.Properties['SkipToken']) { $response.SkipToken } else { $null }
        }
        else { $skipToken = $null }
        Write-Verbose "SpartanAtlas: page $page, $($rows.Count) resources so far."
    } while ($skipToken)

    if ($rows.Count -eq 0) {
        Write-Warning "SpartanAtlas: no resources returned for $scopeText. The scope may be empty, or the signed-in account may lack Reader access (Azure Resource Graph omits what you cannot read)."
    }

    $scope = [ordered]@{ subscriptionId = "$SubscriptionId" }
    if ($SubscriptionName) { $scope.subscriptionName = $SubscriptionName }
    if ($ResourceGroupName) { $scope.resourceGroup = $ResourceGroupName }

    [ordered]@{
        format        = $script:InventoryFormat
        provider      = 'azure'
        source        = 'azure-resource-graph'
        scope         = $scope
        retrievedAt   = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        collectedWith = [ordered]@{
            powershell       = "$($PSVersionTable.PSVersion)"
            azAccounts       = "$((Get-Module Az.Accounts | Select-Object -First 1).Version)"
            azResourceGraph  = "$((Get-Module Az.ResourceGraph | Select-Object -First 1).Version)"
            pages            = $page
        }
        resources     = @($rows | ForEach-Object {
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
    }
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
        $full = [System.IO.Path]::GetFullPath($Path, (Get-Location).Path)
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

Export-ModuleMember -Function Initialize-SpartanAtlasAzModule, Get-SpartanAtlasDefaultInventoryPath, Get-SpartanAtlasNodePath, New-SpartanAtlasResourceGraphQuery, Get-SpartanAtlasAzureInventory, Export-SpartanAtlasAzureInventory, Get-SpartanAtlasErrorKind, Resolve-SpartanAtlasSubscription, Test-SpartanAtlasUserName
Export-ModuleMember -Function ConvertFrom-SpartanAtlasResourceGroupId, Get-SpartanAtlasDefaultInventoryPath, Get-SpartanAtlasNodePath, New-SpartanAtlasResourceGraphQuery, Get-SpartanAtlasAzureInventory, Export-SpartanAtlasAzureInventory, Get-SpartanAtlasErrorKind, Resolve-SpartanAtlasSubscription, Test-SpartanAtlasUserName
