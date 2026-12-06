#Requires -Version 7.4
# Shared setup for the discovery tests. Dot-source it in BeforeAll:
#     . (Join-Path $PSScriptRoot 'Shared.ps1')
# No Azure access is used: every Az command is a stub here and a Pester mock in the
# tests, answered from the fictional fixtures in ./fixtures.

# Stubs so the module imports and mocks bind even where the Az modules are not installed.
if (-not (Get-Command Search-AzGraph -ErrorAction SilentlyContinue)) {
    function global:Search-AzGraph { param($Query, $First, $SkipToken, $Subscription, $ManagementGroup) }
}
if (-not (Get-Command Get-AzContext -ErrorAction SilentlyContinue)) {
    function global:Get-AzContext { param() }
}
if (-not (Get-Command Get-AzSubscription -ErrorAction SilentlyContinue)) {
    function global:Get-AzSubscription { param($TenantId) }
}
if (-not (Get-Command Set-AzContext -ErrorAction SilentlyContinue)) {
    function global:Set-AzContext { param($SubscriptionObject, $Subscription) }
}
if (-not (Get-Command Connect-AzAccount -ErrorAction SilentlyContinue)) {
    function global:Connect-AzAccount { param([switch] $ServicePrincipal, $Credential, $Tenant, $ApplicationId, $CertificateThumbprint, $Subscription) }
}
if (-not (Get-Command Invoke-AzRestMethod -ErrorAction SilentlyContinue)) {
    function global:Invoke-AzRestMethod { [CmdletBinding(SupportsShouldProcess)] param($Path, $Uri, $ResourceId, $Method, $Payload) }
}
Import-Module (Join-Path $PSScriptRoot '..' 'SpartanAtlas.AzureDiscovery.psm1') -Force

$script:Fixtures = Join-Path $PSScriptRoot 'fixtures'
$script:Sub0 = '00000000-0000-0000-0000-000000000000'
$script:Sub1 = '11111111-1111-1111-1111-111111111111'
$script:RootGroup = '22222222-2222-2222-2222-222222222222'
$script:GroupPrefix = '/providers/Microsoft.Management/managementGroups/'
$script:DemoGroup = "/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-demo"

function script:Read-Fixture([string] $Name) {
    Get-Content -Raw -LiteralPath (Join-Path $script:Fixtures $Name) | ConvertFrom-Json
}

function script:Get-FixtureRow([string] $Name) {
    , @((Read-Fixture $Name).data)
}

# The fake Resource Graph. $script:GraphAnswer maps a query (see Get-GraphKey) to what
# Search-AzGraph returns for it: rows, a text to throw as the error, or a script block
# that is given the call. $script:GraphCalls records every call.
$script:GraphAnswer = @{}
$script:GraphCalls = [System.Collections.Generic.List[object]]::new()

function script:Get-GraphKey([string] $Query) {
    $table = ($Query -split "`n")[0].Trim().ToLowerInvariant()
    switch ($table) {
        'policyresources' {
            if ($Query -match "type =~ 'microsoft\.authorization/policyassignments'") { 'policy-assignments' }
            elseif ($Query -match "'microsoft\.authorization/policysetdefinitions'") { 'policy-definitions' }
            elseif ($Query -match "type =~ 'microsoft\.authorization/policyexemptions'") { 'policy-exemptions' }
            elseif ($Query -match 'summarize|project id, resourceId, state') { 'policy-summary' } else { 'policy' }
        }
        'securityresources' {
            if ($Query -match "type =~ 'microsoft\.security/securescores'") { 'secure-scores' }
            elseif ($Query -match "type =~ 'microsoft\.security/pricings'") { 'defender-plans' }
            elseif ($Query -match 'summarize|project id, resourceId, state') { 'security-summary' } else { 'security' }
        }
        'authorizationresources' { if ($Query -match 'roledefinitions') { if ($Query -match 'properties\.permissions') { 'role-definition-detail' } else { 'role-definitions' } } else { 'role-assignments' } }
        default { $table }
    }
}

function script:Reset-FakeGraph {
    $script:GraphAnswer = @{}
    $script:GraphCalls = [System.Collections.Generic.List[object]]::new()
}

function script:Invoke-FakeGraph {
    param($Query, $First, $SkipToken, $Subscription, $ManagementGroup)
    $call = [pscustomobject]@{
        Key             = Get-GraphKey $Query
        Query           = $Query
        First           = $First
        SkipToken       = $SkipToken
        Subscription    = @($Subscription | Where-Object { $_ })
        ManagementGroup = @($ManagementGroup | Where-Object { $_ })
    }
    $script:GraphCalls.Add($call)
    $answer = $script:GraphAnswer[$call.Key]
    if ($answer -is [scriptblock]) { return (& $answer $call) }
    if ($answer -is [string]) { throw $answer }
    [pscustomobject]@{ Data = @($answer | Where-Object { $null -ne $_ }); SkipToken = $null }
}

# Answers every query from the fixtures: two subscriptions with resources, containers and governance.
function script:Set-FakeGraphFixture {
    Reset-FakeGraph
    $script:GraphAnswer['resources'] = {
        param($call)
        $rows = @()
        if ($call.ManagementGroup.Count -gt 0 -or $call.Subscription -contains $script:Sub0) { $rows += Get-FixtureRow 'resources-sub-0.json' }
        if ($call.ManagementGroup.Count -gt 0 -or $call.Subscription -contains $script:Sub1) { $rows += Get-FixtureRow 'resources-sub-1.json' }
        [pscustomobject]@{ Data = $rows; SkipToken = $null }
    }
    $script:GraphAnswer['resourcecontainers'] = Get-FixtureRow 'containers-subscriptions.json'
    $script:GraphAnswer['advisorresources'] = Get-FixtureRow 'governance-advisor.json'
    $script:GraphAnswer['policy-summary'] = Get-FixtureRow 'governance-policy-summary.json'
    $script:GraphAnswer['policy'] = Get-FixtureRow 'governance-policy.json'
    $script:GraphAnswer['security-summary'] = Get-FixtureRow 'governance-security-summary.json'
    $script:GraphAnswer['security'] = Get-FixtureRow 'governance-security.json'
    $script:GraphAnswer['role-assignments'] = Get-FixtureRow 'governance-role-assignments.json'
    $script:GraphAnswer['role-definitions'] = Get-FixtureRow 'governance-role-definitions.json'
    $script:GraphAnswer['policy-assignments'] = Get-FixtureRow 'governance-policy-assignments.json'
    $script:GraphAnswer['policy-definitions'] = Get-FixtureRow 'governance-policy-definitions.json'
    $script:GraphAnswer['policy-exemptions'] = Get-FixtureRow 'governance-policy-exemptions.json'
    $script:GraphAnswer['secure-scores'] = Get-FixtureRow 'governance-secure-scores.json'
    $script:GraphAnswer['defender-plans'] = Get-FixtureRow 'governance-defender-plans.json'
    $script:GraphAnswer['role-definition-detail'] = Get-FixtureRow 'governance-role-definition-detail.json'
    foreach ($table in 'computeresources', 'dnsresources', 'networkresources', 'recoveryservicesresources', 'appserviceresources', 'kubernetesconfigurationresources', 'desktopvirtualizationresources') { $script:GraphAnswer[$table] = Get-FixtureRow "detail-$table.json" }
}

# The fake REST endpoint behind Invoke-AzRestMethod (Cost Management and Microsoft
# Graph). $script:RestAnswer is a script block that is given each call (Target, Method,
# Payload, Body) and returns what New-FakeRestResponse builds, or throws.
# $script:RestCalls records every call.
$script:RestAnswer = $null
$script:RestCalls = [System.Collections.Generic.List[object]]::new()

function script:Reset-FakeRest {
    $script:RestAnswer = $null
    $script:RestCalls = [System.Collections.Generic.List[object]]::new()
}

# An answer shaped like the one Invoke-AzRestMethod returns: StatusCode, Content, and
# real HttpResponseHeaders.
function script:New-FakeRestResponse {
    param([int] $Status = 200, $Body, [hashtable] $Headers = @{})
    $message = [System.Net.Http.HttpResponseMessage]::new()
    foreach ($name in $Headers.Keys) { [void]$message.Headers.TryAddWithoutValidation($name, "$($Headers[$name])") }
    $content = if ($null -eq $Body) { '' } elseif ($Body -is [string]) { $Body } else { $Body | ConvertTo-Json -Depth 30 }
    [pscustomobject]@{ StatusCode = $Status; Content = $content; Headers = $message.Headers; Method = 'POST'; Version = '1.1' }
}

function script:Invoke-FakeRest {
    param($Path, $Uri, $Method, $Payload)
    $call = [pscustomobject]@{
        Path    = $Path
        Uri     = if ($Uri) { "$Uri" } else { $null }
        Target  = if ($Uri) { "$Uri" } else { "$Path" }
        Method  = "$Method"
        Payload = $Payload
        Body    = if ($Payload) { $Payload | ConvertFrom-Json } else { $null }
    }
    $script:RestCalls.Add($call)
    if ($null -eq $script:RestAnswer) { throw 'The test did not expect a REST call.' }
    & $script:RestAnswer $call
}
