#Requires -Version 7.4
# End-to-end tests of the two scripts, Invoke-SpartanAtlasAzureDiscovery.ps1 and
# Connect-SpartanAtlasAzure.ps1. Each run starts a separate PowerShell in which the
# only Az.Accounts and Az.ResourceGraph modules are stand-ins written to a temporary
# folder. They answer from the fictional fixtures and cannot reach Azure. The run
# stops before the script starts if a real Az module is visible.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Work = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas scripts $([guid]::NewGuid())"
    $script:Fake = Join-Path $script:Work 'modules'
    $script:Log = Join-Path $script:Work 'az-calls.log'
    $script:Secret = 'fictional-secret-Zx9~not.real_0123'
    $script:AppId = '55555555-5555-5555-5555-555555555555'
    $script:TenantId = '33333333-3333-3333-3333-333333333333'

    $accounts = Join-Path $script:Fake 'Az.Accounts' '5.99.0'
    $graph = Join-Path $script:Fake 'Az.ResourceGraph' '1.99.0'
    New-Item -ItemType Directory -Path $accounts, $graph -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $accounts 'Az.Accounts.psd1') -Value "@{ RootModule = 'Az.Accounts.psm1'; ModuleVersion = '5.99.0'; GUID = '77777777-7777-7777-7777-777777777771'; FunctionsToExport = '*' }"
    Set-Content -LiteralPath (Join-Path $accounts 'Az.Accounts.psm1') -Value @'
# Stand-in for Az.Accounts, used only by the SpartanAtlas tests. It cannot reach Azure.
# Has only the parameters the real Update-AzConfig has, so a parameter that does not exist fails here too.
function Update-AzConfig {
    [CmdletBinding()]
    param([bool] $EnableDataCollection, [bool] $EnableLoginByWam, [string] $LoginExperienceV2, [string] $Scope)
    if ($env:FAKE_AZ_CONFIG_LOG) { Add-Content -LiteralPath $env:FAKE_AZ_CONFIG_LOG -Value (($PSBoundParameters.Keys | Sort-Object | ForEach-Object { "$_=$($PSBoundParameters[$_])" }) -join ' ') }
}
# Stand-in for the two reads made with Invoke-AzRestMethod: the Cost Management query and Microsoft Graph getByIds.
function Invoke-AzRestMethod {
    [CmdletBinding(SupportsShouldProcess)]
    param($Path, $Uri, $ResourceId, $Method, $Payload)
    $target = if ($Uri) { "$Uri" } else { "$Path" }
    Add-Content -LiteralPath $env:FAKE_AZ_LOG -Value "rest $Method $target"
    $read = { param($name) Get-Content -Raw -LiteralPath (Join-Path $env:FAKE_AZ_FIXTURES $name) | ConvertFrom-Json }
    $status = 200
    if ($target -match '/directoryObjects/getByIds$') {
        if ($env:FAKE_AZ_DENY -eq 'graph') { throw 'No such host is known. (graph.microsoft.com:443)' }
        $body = (& $read 'principals-getbyids.json').body
    }
    elseif ($target -match 'Microsoft\.CostManagement/query') {
        if ($env:FAKE_AZ_DENY -eq 'cost' -and $target -match '00000000-0000-0000-0000-000000000000') { $denied = & $read 'cost-error-forbidden.json'; $status = $denied.status; $body = $denied.body }
        elseif ($target -match '11111111-1111-1111-1111-111111111111') { $body = (& $read 'cost-sub-1.json').body }
        elseif ($target -match 'skiptoken') { $body = (& $read 'cost-page-2.json').body }
        else { $body = (& $read 'cost-page-1.json').body }
    }
    elseif ($target -match 'Microsoft\.Authorization/locks\?') {
        if ($Method -ne 'GET') { throw 'The stand-in lists locks with GET only.' }
        $body = if ($target -match '00000000-0000-0000-0000-000000000000') { (& $read 'locks-sub-0.json').body } else { @{ value = @() } }
    }
    else { throw "The stand-in does not know the address '$target'." }
    [pscustomobject]@{ StatusCode = $status; Content = ($body | ConvertTo-Json -Depth 30); Headers = $null }
}
function Get-AzContext {
    if ($env:FAKE_AZ_NO_SESSION) { return }
    [pscustomobject]@{
        Name         = 'fictional'
        Account      = [pscustomobject]@{ Id = 'adelev@contoso.example'; Type = 'User' }
        Subscription = [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production' }
        Tenant       = [pscustomobject]@{ Id = '33333333-3333-3333-3333-333333333333' }
    }
}
function Get-AzSubscription {
    param($TenantId)
    [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Atlas Fictional Shared'; State = 'Enabled' }
    [pscustomobject]@{ Id = '44444444-4444-4444-4444-444444444444'; Name = 'Atlas Fictional Retired'; State = 'Disabled' }
    [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' }
}
function Set-AzContext { param($SubscriptionObject, $Subscription) Add-Content -LiteralPath $env:FAKE_AZ_LOG -Value 'set-context' }
# Only for the test that a single visible subscription is chosen without asking.
if ($env:FAKE_AZ_ONE_SUBSCRIPTION) { function Get-AzSubscription { param($TenantId) [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' } } }
function Connect-AzAccount {
    param([switch] $ServicePrincipal, $Credential, $Tenant, $ApplicationId, $CertificateThumbprint, $Subscription, $AccountId, [switch] $SkipContextPopulation, [switch] $UseDeviceAuthentication, [switch] $Identity)
    $secure = $Credential -and $Credential.Password -is [securestring]
    $more = ''
    if ($Identity) { $more += " identity=True accountId=$AccountId" }
    if ($UseDeviceAuthentication) { $more += " device=True accountId=$AccountId" }
    Add-Content -LiteralPath $env:FAKE_AZ_LOG -Value "connect servicePrincipal=$([bool]$ServicePrincipal) credential=$($null -ne $Credential) secure=$secure thumbprint=$([bool]$CertificateThumbprint) subscription=$([bool]$Subscription)$more"
}
'@
    Set-Content -LiteralPath (Join-Path $graph 'Az.ResourceGraph.psd1') -Value "@{ RootModule = 'Az.ResourceGraph.psm1'; ModuleVersion = '1.99.0'; GUID = '77777777-7777-7777-7777-777777777772'; FunctionsToExport = '*' }"
    Set-Content -LiteralPath (Join-Path $graph 'Az.ResourceGraph.psm1') -Value @'
# Stand-in for Az.ResourceGraph, used only by the SpartanAtlas tests. It answers from fixture files.
function Search-AzGraph {
    param($Query, $First, $SkipToken, [string[]] $Subscription, [string[]] $ManagementGroup)
    $table = ($Query -split "`n")[0].Trim().ToLowerInvariant()
    Add-Content -LiteralPath $env:FAKE_AZ_LOG -Value "graph $table subscriptions=$(@($Subscription | Where-Object { $_ }).Count) managementGroup=$($ManagementGroup -join ',')"
    if ($env:FAKE_AZ_DENY -and $table -eq $env:FAKE_AZ_DENY) {
        throw "Operation returned an invalid status code 'Forbidden'`nCode: AuthorizationFailed`nMessage: The client 'user@example.invalid' does not have authorization to perform this action."
    }
    $read = { param($name) @((Get-Content -Raw -LiteralPath (Join-Path $env:FAKE_AZ_FIXTURES $name) | ConvertFrom-Json).data) }
    $summary = $Query -match 'summarize|project id, resourceId, state'
    $rows = switch ($table) {
        'resources' {
            if ($ManagementGroup -or $Subscription -contains '00000000-0000-0000-0000-000000000000') { & $read 'resources-sub-0.json' }
            if ($ManagementGroup -or $Subscription -contains '11111111-1111-1111-1111-111111111111') { & $read 'resources-sub-1.json' }
        }
        'resourcecontainers' { & $read 'containers-subscriptions.json' }
        'advisorresources' { & $read 'governance-advisor.json' }
        'policyresources' { if ($Query -match "type =~ 'microsoft\.authorization/policyassignments'") { & $read 'governance-policy-assignments.json' } elseif ($Query -match "'microsoft\.authorization/policysetdefinitions'") { & $read 'governance-policy-definitions.json' } elseif ($Query -match "type =~ 'microsoft\.authorization/policyexemptions'") { & $read 'governance-policy-exemptions.json' } elseif ($Query -match 'summarize') { & $read 'governance-policy-summary.json' } elseif ($summary) { & $read 'governance-policy-states.json' } else { & $read 'governance-policy.json' } }
        'securityresources' { if ($Query -match "type =~ 'microsoft\.security/securescores'") { & $read 'governance-secure-scores.json' } elseif ($Query -match "type =~ 'microsoft\.security/pricings'") { & $read 'governance-defender-plans.json' } elseif ($Query -match 'summarize') { & $read 'governance-security-summary.json' } elseif ($summary) { @() } else { & $read 'governance-security.json' } }
        'authorizationresources' { if ($Query -match 'properties\.permissions') { & $read 'governance-role-definition-detail.json' } elseif ($Query -match 'roledefinitions') { & $read 'governance-role-definitions.json' } else { & $read 'governance-role-assignments.json' } }
        { $_ -in 'computeresources', 'dnsresources', 'networkresources', 'recoveryservicesresources', 'appserviceresources', 'kubernetesconfigurationresources', 'desktopvirtualizationresources' } { & $read "detail-$table.json" }
        default { throw "The stand-in does not know the table '$table'." }
    }
    [pscustomobject]@{ Data = @($rows); SkipToken = $null }
}
'@
    # Starts the script with the stand-in modules only. Arguments arrive as text, as they do from "pwsh -File".
    Set-Content -LiteralPath (Join-Path $script:Work 'run.ps1') -Value @'
param([string] $Fake, [string] $Script, [string] $ArgumentFile)
$env:PSModulePath = $Fake + [System.IO.Path]::PathSeparator + (Join-Path $PSHOME 'Modules')
foreach ($name in 'Az.Accounts', 'Az.ResourceGraph') {
    $found = @(Get-Module -ListAvailable -Name $name)
    if ($found.Count -ne 1 -or -not $found[0].Path.StartsWith($Fake, [System.StringComparison]::OrdinalIgnoreCase)) {
        Write-Output 'STOPPED: a real Az module is visible to this test run.'
        exit 99
    }
}
$arguments = Get-Content -Raw -LiteralPath $ArgumentFile | ConvertFrom-Json -AsHashtable
try { & $Script @arguments }
catch { Write-Output "FAILED: $($_.Exception.Message)"; exit 1 }
exit 0
'@

    function script:Invoke-ScriptRun {
        param([Parameter(Mandatory)] [string] $Name, [hashtable] $Arguments = @{}, [hashtable] $Environment = @{})
        $folder = Join-Path $script:Work ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $folder | Out-Null
        $argumentFile = Join-Path $folder 'arguments.json'
        Set-Content -LiteralPath $argumentFile -Value ($Arguments | ConvertTo-Json -Depth 5)
        Set-Content -LiteralPath $script:Log -Value ''
        $set = @{ FAKE_AZ_LOG = $script:Log; FAKE_AZ_FIXTURES = $script:Fixtures; FAKE_AZ_DENY = $null; FAKE_AZ_CONFIG_LOG = $null; FAKE_AZ_NO_SESSION = $null; FAKE_AZ_ONE_SUBSCRIPTION = $null; SSH_CONNECTION = $null; SSH_TTY = $null; SPARTANATLAS_CLIENT_SECRET = $null; SPARTANATLAS_YES = $null }
        foreach ($key in $Environment.Keys) { $set[$key] = $Environment[$key] }
        $saved = @{}
        foreach ($key in $set.Keys) { $saved[$key] = [System.Environment]::GetEnvironmentVariable($key, 'Process'); [System.Environment]::SetEnvironmentVariable($key, $set[$key], 'Process') }
        Push-Location -LiteralPath $folder
        try {
            $output = & $script:Pwsh -NoProfile -NonInteractive -File (Join-Path $script:Work 'run.ps1') -Fake $script:Fake -Script (Join-Path $PSScriptRoot '..' $Name) -ArgumentFile $argumentFile 2>&1
            $exit = $LASTEXITCODE
        }
        finally {
            Pop-Location
            foreach ($key in $saved.Keys) { [System.Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
        }
        $files = @(Get-ChildItem -LiteralPath $folder -Recurse -File -Filter '*.json' | Where-Object { $_.Name -ne 'arguments.json' })
        [pscustomobject]@{
            ExitCode  = $exit
            Output    = ($output | ForEach-Object { "$_" }) -join "`n"
            Files     = $files
            Inventory = if ($files.Count -eq 1) { Get-Content -Raw -LiteralPath $files[0].FullName | ConvertFrom-Json } else { $null }
            Calls     = @(Get-Content -LiteralPath $script:Log | Where-Object { $_ })
        }
    }
}

AfterAll {
    if ($script:Work -and (Test-Path -LiteralPath $script:Work)) { Remove-Item -LiteralPath $script:Work -Recurse -Force }
}

Describe 'Invoke-SpartanAtlasAzureDiscovery.ps1' {
    It 'reads only the subscription selected at sign-in by default, with its containers' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1'
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files.Count | Should -Be 1
        $r.Files[0].Name | Should -Match '^atlas-fictional-production-\d{8}-\d{4}\.json$'
        $r.Files[0].Directory.Name | Should -Be 'inventories'
        $r.Inventory.scope.subscriptionId | Should -Be $script:Sub0
        $r.Inventory.scope.subscriptionName | Should -Be 'Atlas Fictional Production'
        $r.Inventory.scope.subscriptions.Count | Should -Be 1
        $r.Inventory.resources.Count | Should -Be 2
        $r.Inventory.containers.resourceGroups.Count | Should -Be 3
        $r.Inventory.sections.containers.status | Should -Be 'ok'
        $r.Inventory.sections.advisor.status | Should -Be 'not-requested'
        $r.Inventory.PSObject.Properties['governance'] | Should -BeNullOrEmpty
        $r.Calls | Should -Be @('graph resources subscriptions=1 managementGroup=', 'graph resourcecontainers subscriptions=1 managementGroup=')
        $r.Output | Should -Match 'Reading all resource groups in subscription: Atlas Fictional Production'
        $r.Output | Should -Match 'Wrote 2 resources to '
        $r.Output | Should -Match 'Next: node bin/spartanatlas\.mjs render'
        $r.Output | Should -Match '-Governance'
        $r.Output | Should -Match '-AllSubscriptions'
        $r.Output | Should -Not -Match $script:TenantId
    }

    It 'reads several subscriptions given as one comma-separated value, with governance' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ SubscriptionId = "$($script:Sub0),$($script:Sub1)"; Governance = $true } -Environment @{ FAKE_AZ_DENY = 'policyresources' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files[0].Name | Should -Match '^2-subscriptions-\d{8}-\d{4}\.json$'
        $r.Inventory.scope.PSObject.Properties['subscriptionId'] | Should -BeNullOrEmpty
        @($r.Inventory.scope.subscriptions | ForEach-Object { $_.name }) | Should -Be @('Atlas Fictional Production', 'Atlas Fictional Shared')
        $r.Inventory.resources.Count | Should -Be 3
        $r.Inventory.governance.advisor.Count | Should -Be 5
        $r.Inventory.governance.roleAssignments.Count | Should -Be 7
        $r.Inventory.governance.securitySummary.unhealthy | Should -Be 3
        $r.Inventory.governance.PSObject.Properties['policy'] | Should -BeNullOrEmpty
        $r.Inventory.sections.policy.status | Should -Be 'denied'
        $r.Inventory.sections.security.status | Should -Be 'ok'
        $r.Output | Should -Match 'Reading all resource groups in 2 subscriptions'
        $r.Output | Should -Match 'Policy \(non-compliant\): denied\. The account cannot read policy states'
        $r.Output | Should -Match 'Advisor recommendations: 5'
        $r.Output | Should -Not -Match 'example\.invalid'
        (Get-Content -Raw -LiteralPath $r.Files[0].FullName) | Should -Not -Match 'example\.invalid'
        $node = Get-Command node -ErrorAction SilentlyContinue
        if ($node) {
            & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $r.Files[0].FullName | Out-Null
            $LASTEXITCODE | Should -Be 0
        }
    }

    It 'reads every enabled subscription only with -AllSubscriptions' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ AllSubscriptions = $true }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files[0].Name | Should -Match '^2-subscriptions-'
        @($r.Inventory.scope.subscriptions | ForEach-Object { $_.id }) | Should -Be @($script:Sub0, $script:Sub1)
        $r.Calls[0] | Should -Be 'graph resources subscriptions=2 managementGroup='
    }

    It 'reads a management group narrowed by tags' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ManagementGroupId = 'mg-atlas-platform'; Tag = 'env=prod,owner=' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files[0].Name | Should -Match '^mg-atlas-platform-tagged-\d{8}-\d{4}\.json$'
        $r.Inventory.scope.managementGroup | Should -Be '/providers/Microsoft.Management/managementGroups/mg-atlas-platform'
        $r.Inventory.scope.tags.env | Should -Be 'prod'
        $r.Inventory.scope.tags.owner | Should -Be ''
        $r.Inventory.scope.subscriptions.Count | Should -Be 2
        $r.Calls[0] | Should -Be 'graph resources subscriptions=0 managementGroup=mg-atlas-platform'
        $r.Output | Should -Match 'every subscription under management group: mg-atlas-platform'
        $r.Output | Should -Match 'Only resources tagged: env=prod, owner='
    }

    It 'reads one resource group by its ID, with governance for that group only' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ResourceGroupId = $script:DemoGroup; Governance = $true; OutFile = 'out/one group.json' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files[0].Name | Should -Be 'one group.json'
        $r.Inventory.scope.resourceGroup | Should -Be 'rg-atlas-demo'
        $r.Inventory.containers.resourceGroups.Count | Should -Be 1
        $r.Inventory.governance.advisor.Count | Should -Be 2
        $r.Inventory.governance.roleAssignments.Count | Should -Be 5
        $r.Output | Should -Match 'Reading resource group rg-atlas-demo in subscription: 00000000-0000-0000-0000-000000000000'
    }

    It 'stops before reading anything when <Name>' -ForEach @(
        @{ Name = '-AllSubscriptions is combined with -SubscriptionId'; Arguments = @{ AllSubscriptions = $true; SubscriptionId = '00000000-0000-0000-0000-000000000000' }; Message = '-AllSubscriptions.*cannot be combined' }
        @{ Name = '-AllSubscriptions is combined with -ManagementGroupId'; Arguments = @{ AllSubscriptions = $true; ManagementGroupId = 'mg-atlas-platform' }; Message = '-AllSubscriptions.*cannot be combined' }
        @{ Name = '-ResourceGroupId is combined with several subscriptions'; Arguments = @{ ResourceGroupId = '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-atlas-demo'; SubscriptionId = '00000000-0000-0000-0000-000000000000,11111111-1111-1111-1111-111111111111' }; Message = '-ResourceGroupId reads one resource group in one subscription' }
        @{ Name = 'a tag could alter the query'; Arguments = @{ Tag = "env=prod' or 1==1" }; Message = 'not allowed' }
        @{ Name = 'a subscription ID is not a GUID'; Arguments = @{ SubscriptionId = 'Atlas Fictional Production' }; Message = 'not a subscription ID' }
        @{ Name = 'the management group ID is not valid'; Arguments = @{ ManagementGroupId = "mg' | project id" }; Message = 'not a valid management group ID' }
        @{ Name = 'the resource group is given by name'; Arguments = @{ ResourceGroupName = 'rg-atlas-demo' }; Message = 'fully qualified ID with -ResourceGroupId' }
    ) {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments $Arguments
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match "FAILED: SpartanAtlas: .*$Message"
        $r.Files.Count | Should -Be 0
        @($r.Calls | Where-Object { $_ -match '^graph' }).Count | Should -Be 0
    }

    It 'reads cost and principal names only when asked, and says what it read' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ SubscriptionId = "$($script:Sub0),$($script:Sub1)"; Governance = $true; PrincipalNames = $true; Cost = $true }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $rest = @($r.Calls | Where-Object { $_ -match '^rest ' })
        $rest | Should -Be @(
            'rest POST https://graph.microsoft.com/v1.0/directoryObjects/getByIds'
            "rest POST /subscriptions/$($script:Sub0)/providers/Microsoft.CostManagement/query?api-version=2026-06-01"
            "rest POST /subscriptions/$($script:Sub0)/providers/Microsoft.CostManagement/query?api-version=2026-06-01&`$skiptoken=AQAAAA%3D%3D"
            "rest POST /subscriptions/$($script:Sub1)/providers/Microsoft.CostManagement/query?api-version=2026-06-01"
        )
        $r.Inventory.cost.kind | Should -Be 'actual'
        $r.Inventory.cost.period.name | Should -Be 'LastMonth'
        $r.Inventory.cost.resources.Count | Should -Be 5
        $r.Inventory.cost.subscriptions.Count | Should -Be 2
        $r.Inventory.sections.cost.status | Should -Be 'ok'
        $r.Inventory.governance.principals.Count | Should -Be 5
        @($r.Inventory.governance.principals[0].PSObject.Properties.Name) | Should -Be @('id', 'displayName', 'type')
        $r.Inventory.sections.principals.status | Should -Be 'ok'
        $r.Output | Should -Match 'Principal names: 5\. 2 of 7 principals have no name'
        $r.Output | Should -Match 'Cost rows \(resource and service\): 5'
        $r.Output | Should -Match 'Cost period: LastMonth, \d{4}-\d{2}-01 to \d{4}-\d{2}-\d{2} \(UTC\)'
        (Get-Content -Raw -LiteralPath $r.Files[0].FullName) | Should -Not -Match 'contoso\.example|userPrincipalName'
        $node = Get-Command node -ErrorAction SilentlyContinue
        if ($node) {
            & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $r.Files[0].FullName | Out-Null
            $LASTEXITCODE | Should -Be 0
        }
    }

    It 'reads the governance detail only with -GovernanceDetail, which includes -Governance' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ SubscriptionId = "$($script:Sub0),$($script:Sub1)"; GovernanceDetail = $true }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.governance.advisor.Count | Should -Be 5
        $r.Inventory.governance.policyAssignments.Count | Should -Be 5
        $r.Inventory.governance.policyDefinitions.Count | Should -Be 3
        $r.Inventory.governance.policyExemptions.Count | Should -Be 4
        $r.Inventory.governance.secureScores.Count | Should -Be 2
        $r.Inventory.governance.defenderPlans.Count | Should -Be 3
        $r.Inventory.governance.roleDefinitions.Count | Should -Be 3
        $r.Inventory.governance.locks.Count | Should -Be 4
        foreach ($name in 'policyAssignments', 'policyDefinitions', 'policyExemptions', 'secureScores', 'defenderPlans', 'roleDefinitions', 'locks') { $r.Inventory.sections.$name.status | Should -Be 'ok' }
        @($r.Calls | Where-Object { $_ -match '^rest ' }) | Should -Be @(
            "rest GET /subscriptions/$($script:Sub0)/providers/Microsoft.Authorization/locks?api-version=2016-09-01"
            "rest GET /subscriptions/$($script:Sub1)/providers/Microsoft.Authorization/locks?api-version=2016-09-01"
        )
        $r.Output | Should -Match 'Policy assignments: 5'
        $r.Output | Should -Match 'Locks: 4'
        (Get-Content -Raw -LiteralPath $r.Files[0].FullName) | Should -Not -Match 'contoso\.example|Fictional note'
        $node = Get-Command node -ErrorAction SilentlyContinue
        if ($node) {
            & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $r.Files[0].FullName | Out-Null
            $LASTEXITCODE | Should -Be 0
        }
    }

    It 'narrows by resource type and region, says so, and names the file as filtered' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ResourceType = 'Microsoft.Storage/storageAccounts,Contoso.Unknown/widgets'; Location = 'West US 2' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Files[0].Name | Should -Match '^atlas-fictional-production-filtered-\d{8}-\d{4}\.json$'
        $r.Inventory.scope.resourceTypes | Should -Be @('Microsoft.Storage/storageAccounts', 'Contoso.Unknown/widgets')
        $r.Inventory.scope.locations | Should -Be @('westus2')
        $r.Inventory.complete | Should -BeTrue
        $r.Output | Should -Match 'Only resources of type: Microsoft\.Storage/storageAccounts, Contoso\.Unknown/widgets'
        $r.Output | Should -Match 'Only resources in: westus2'

        $bad = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ResourceType = "Microsoft.Storage/storageAccounts' | project id" }
        $bad.ExitCode | Should -Be 1
        $bad.Output | Should -Match 'not a resource type'
        $bad.Calls.Count | Should -Be 0 -Because 'nothing is read when a filter is refused'
    }

    # Security review F7.
    It 'takes a relative OutFile from a profile, and any OutFile and -Force from the command line' {
        $profilePath = Join-Path $script:Work "profile-$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $profilePath -Value '{ "OutFile": "out/from-profile.json" }'
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Output | Should -Match 'from-profile\.json'

        $outside = Join-Path $script:Work "outside-$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $profilePath -Value '{ "OutFile": "/tmp/spartanatlas-f7-not-written.json" }'
        try {
            $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath; OutFile = $outside }
            $r.ExitCode | Should -Be 0 -Because $r.Output
            Test-Path -LiteralPath $outside | Should -BeTrue
            Test-Path -LiteralPath '/tmp/spartanatlas-f7-not-written.json' | Should -BeFalse
            $again = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath; OutFile = $outside }
            $again.ExitCode | Should -Be 1 -Because 'the file exists and nothing allowed replacing it'
            $forced = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath; OutFile = $outside; Force = $true }
            $forced.ExitCode | Should -Be 0 -Because $forced.Output
        }
        finally { Remove-Item -LiteralPath $outside -ErrorAction SilentlyContinue }
    }

    It 'takes options from a profile, and lets the command line win' {
        $profilePath = Join-Path $script:Work "profile-$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $profilePath -Value (@{ description = 'Fictional profile'; SubscriptionId = @($script:Sub0, $script:Sub1); Governance = $true; Cost = $true; CostPeriod = 'MonthToDate'; Location = 'westus2' } | ConvertTo-Json)
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath; CostPeriod = 'LastMonth' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.scope.subscriptions.Count | Should -Be 2
        $r.Inventory.scope.locations | Should -Be @('westus2')
        $r.Inventory.sections.advisor.status | Should -Be 'ok'
        $r.Inventory.cost.period.name | Should -Be 'LastMonth' -Because 'the command line wins over the profile'
        $r.Output | Should -Match 'Profile profile-[0-9a-f]+\.json: '
        $r.Output | Should -Not -Match '-CostPeriod is used only with -Cost'
    }

    It 'stops before reading anything when a profile is not acceptable: <Name>' -ForEach @(
        @{ Name = 'a credential'; Json = '{ "ClientSecret": "fictional-value-not-real" }'; Message = 'never holds credentials' }
        @{ Name = 'an unknown key'; Json = '{ "Goverance": true }'; Message = 'not a discovery option' }
        @{ Name = 'a value the option does not take'; Json = '{ "CostPeriod": "LastYear" }'; Message = "the value of 'CostPeriod' is not accepted" }
        @{ Name = 'a number out of range'; Json = '{ "CostHistoryMonths": 99 }'; Message = "the value of 'CostHistoryMonths' is not accepted" }
        # Security review F7: a profile may not replace a file or write outside the current folder.
        @{ Name = 'Force'; Json = '{ "Force": true }'; Message = 'may not allow an existing file to be replaced' }
        @{ Name = 'Force set to false'; Json = '{ "force": false }'; Message = 'may not allow an existing file to be replaced' }
        @{ Name = 'an absolute OutFile'; Json = '{ "OutFile": "/tmp/spartanatlas-f7-not-written.json" }'; Message = "'OutFile' must be a relative path below the current folder" }
        @{ Name = 'an OutFile that climbs out'; Json = '{ "OutFile": "out/../../spartanatlas-f7-not-written.json" }'; Message = "'OutFile' must be a relative path below the current folder" }
        @{ Name = 'an OutFile in the home folder'; Json = '{ "OutFile": "~/spartanatlas-f7-not-written.json" }'; Message = "'OutFile' must be a relative path below the current folder" }
        @{ Name = 'an OutFile on a drive'; Json = '{ "OutFile": "C:\\\\spartanatlas-f7-not-written.json" }'; Message = "'OutFile' must be a relative path below the current folder" }
    ) {
        $profilePath = Join-Path $script:Work "profile-$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $profilePath -Value $Json
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Profile = $profilePath }
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match $Message
        $r.Output | Should -Not -Match 'fictional-value-not-real'
        $r.Files.Count | Should -Be 0
        @($r.Calls | Where-Object { $_ -match '^(graph|rest) ' }).Count | Should -Be 0
    }

    It 'prints plain progress lines when the output is not a terminal, and none with -NoProgress' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Governance = $true }
        $r.Output | Should -Match '\.\.\. Resources: page 1, 2 rows so far'
        $r.Output | Should -Match '\.\.\. Governance: advisor'
        $quiet = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Governance = $true; NoProgress = $true }
        $quiet.ExitCode | Should -Be 0 -Because $quiet.Output
        $quiet.Output | Should -Not -Match '  \.\.\. '
    }

    It 'writes the inventory, marked incomplete, when a part is refused' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Governance = $true } -Environment @{ FAKE_AZ_DENY = 'advisorresources' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.complete | Should -BeFalse
        @($r.Inventory.incomplete | ForEach-Object { $_.section }) | Should -Be @('advisor')
        $r.Inventory.incomplete[0].status | Should -Be 'denied'
        $r.Inventory.resources.Count | Should -Be 2
        $r.Output | Should -Match 'this inventory is incomplete\. 1 part\(s\) could not be read'
        $r.Output | Should -Not -Match 'example\.invalid'
        $whole = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1'
        $whole.Inventory.complete | Should -BeTrue
        $whole.Output | Should -Not -Match 'incomplete'
    }

    It 'reads runtime dependencies only when asked, and says so when there is no workspace to ask' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ RuntimeDependencies = $true; RuntimeDependencyDays = 7 }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.sections.runtime.status | Should -Be 'unavailable'
        $r.Inventory.PSObject.Properties['runtime'] | Should -BeNullOrEmpty
        $r.Inventory.complete | Should -BeTrue
        @($r.Calls | Where-Object { $_ -match '^rest ' }).Count | Should -Be 0
        $r.Output | Should -Match 'Runtime dependencies \(application, target, kind\): unavailable\. No Log Analytics workspace'

        $plain = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ RuntimeDependencyDays = 7 }
        $plain.ExitCode | Should -Be 0 -Because $plain.Output
        $plain.Inventory.sections.PSObject.Properties['runtime'] | Should -BeNullOrEmpty
        $plain.Output | Should -Match '-RuntimeDependencyDays is used only with -RuntimeDependencies'
    }

    It 'reads resource detail only with -ResourceDetail, from the command line or a profile, and says what it added' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ResourceDetail = $true }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.sections.resourceDetail.status | Should -Be 'ok'
        $r.Inventory.sections.resourceDetail.count | Should -Be 13
        $r.Inventory.resources.Count | Should -Be ($r.Inventory.sections.resources.count + 13)
        @($r.Inventory.resources | Where-Object { $_.type -eq 'microsoft.network/dnszones/a' }).Count | Should -Be 1
        $r.Output | Should -Match 'Resource detail \(child and instance records\): 13\. 8 property values that can hold a secret were removed'
        (Get-Content -Raw -LiteralPath $r.Files[0].FullName) | Should -Not -Match 'not-real'
        @($r.Calls | Where-Object { $_ -match '^rest ' }).Count | Should -Be 0

        $plain = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1'
        $plain.Inventory.sections.PSObject.Properties['resourceDetail'] | Should -BeNullOrEmpty
        @($plain.Calls | Where-Object { $_ -match 'dnsresources|computeresources' }).Count | Should -Be 0

        $profile = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-profile-$([guid]::NewGuid()).json"
        try {
            Set-Content -LiteralPath $profile -Value '{ "ResourceDetail": true }' -Encoding utf8NoBOM
            $p = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ ProfilePath = $profile }
            $p.ExitCode | Should -Be 0 -Because $p.Output
            $p.Inventory.sections.resourceDetail.count | Should -Be 13
        }
        finally { Remove-Item -LiteralPath $profile -ErrorAction SilentlyContinue }
    }

    It 'still writes the inventory when cost is refused for one subscription and Graph cannot be reached' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ SubscriptionId = "$($script:Sub0),$($script:Sub1)"; Cost = $true; CostPeriod = 'MonthToDate' } -Environment @{ FAKE_AZ_DENY = 'cost' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.resources.Count | Should -Be 3
        $r.Inventory.cost.period.name | Should -Be 'MonthToDate'
        @($r.Inventory.cost.subscriptions | ForEach-Object { $_.subscriptionId }) | Should -Be @($script:Sub1)
        $r.Inventory.sections.cost.status | Should -Be 'denied'
        $r.Inventory.sections.cost.count | Should -Be 1
        $r.Output | Should -Match 'Cost rows \(resource and service\): denied\. Cost was read for 1 of 2 subscriptions'
        $r.Output | Should -Not -Match 'example\.invalid'

        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Governance = $true; PrincipalNames = $true } -Environment @{ FAKE_AZ_DENY = 'graph' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Inventory.sections.principals.status | Should -Be 'unavailable'
        $r.Inventory.governance.roleAssignments.Count | Should -Be 7
        $r.Inventory.governance.PSObject.Properties['principals'] | Should -BeNullOrEmpty
        $r.Output | Should -Match 'Principal names: unavailable\. Microsoft Graph could not be reached'
    }

    It 'warns when -PrincipalNames or -CostPeriod is given without the switch it belongs to, and reads neither' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ PrincipalNames = $true; CostPeriod = 'Last30Days' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Output | Should -Match '-PrincipalNames names the principals in role assignments'
        $r.Output | Should -Match '-CostPeriod is used only with -Cost'
        @($r.Calls | Where-Object { $_ -match '^rest ' }).Count | Should -Be 0
        $r.Inventory.PSObject.Properties['cost'] | Should -BeNullOrEmpty
        $r.Inventory.sections.PSObject.Properties['cost'] | Should -BeNullOrEmpty
    }

    It 'refuses a cost period it does not know before reading anything' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Arguments @{ Cost = $true; CostPeriod = 'LastYear' }
        $r.ExitCode | Should -Be 1
        $r.Files.Count | Should -Be 0
        $r.Calls.Count | Should -Be 0
    }

    It 'turns Az PowerShell data collection off for its own process, with a parameter that exists' -ForEach @(
        @{ Script = 'Invoke-SpartanAtlasAzureDiscovery.ps1'; Arguments = @{} }
        @{ Script = 'Connect-SpartanAtlasAzure.ps1'; Arguments = @{ ServicePrincipal = $true; ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' } }
    ) {
        $configLog = Join-Path $script:Work "config-$([guid]::NewGuid().ToString('N')).log"
        Set-Content -LiteralPath $configLog -Value ''
        $r = Invoke-ScriptRun -Name $Script -Arguments $Arguments -Environment @{ FAKE_AZ_CONFIG_LOG = $configLog }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        @(Get-Content -LiteralPath $configLog | Where-Object { $_ }) | Where-Object { $_ -match '^EnableDataCollection=False Scope=Process( |$)' } | Should -HaveCount 1
        $r.Output | Should -Not -Match 'could not turn off Az PowerShell data collection'
        (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' $Script)) | Should -Not -Match 'CollectTelemetry' -Because 'Update-AzConfig has no such parameter'
    }

    It 'asks to sign in when there is no session' {
        $r = Invoke-ScriptRun -Name 'Invoke-SpartanAtlasAzureDiscovery.ps1' -Environment @{ FAKE_AZ_NO_SESSION = '1' }
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match 'npm run signin'
        $r.Files.Count | Should -Be 0
    }
}

Describe 'Connect-SpartanAtlasAzure.ps1 -ServicePrincipal' {
    It 'signs in with the secret from the environment and never shows it' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ ServicePrincipal = $true; ApplicationId = $script:AppId; Tenant = $script:TenantId; SubscriptionId = $script:Sub0 } -Environment @{ SPARTANATLAS_CLIENT_SECRET = $script:Secret }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @('connect servicePrincipal=True credential=True secure=True thumbprint=False subscription=True')
        $r.Output | Should -Match 'Signed in as the service principal\. Discovery will read subscription: Atlas Fictional Production'
        $r.Output | Should -Match 'Next: npm run discover'
        $r.Output | Should -Not -Match ([regex]::Escape($script:Secret))
        $r.Output | Should -Not -Match "$($script:AppId)|$($script:TenantId)"
        (Get-ChildItem -LiteralPath $script:Work -Recurse -File | Where-Object { $_.Name -ne 'SpartanAtlas.Scripts.Tests.ps1' } | Select-String -SimpleMatch $script:Secret) | Should -BeNullOrEmpty -Because 'the secret is never written to a file'
    }

    It 'signs in with a certificate and lists the choices when several subscriptions are visible' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ ServicePrincipal = $true; ApplicationId = $script:AppId; Tenant = 'atlas-fictional.example'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @('connect servicePrincipal=True credential=False secure=False thumbprint=True subscription=False')
        $r.Output | Should -Match 'It can see 2 enabled subscriptions and none is selected'
        $r.Output | Should -Match '-SubscriptionId <id>'
        $r.Output | Should -Match '-AllSubscriptions'
        $r.Output | Should -Match '-ManagementGroupId <id>'
    }

    It 'stops without prompting when <Name>' -ForEach @(
        @{ Name = 'neither a secret nor a certificate is given'; Arguments = @{ ServicePrincipal = $true; ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = '33333333-3333-3333-3333-333333333333' }; Message = 'needs a client secret in the environment variable SPARTANATLAS_CLIENT_SECRET, or a certificate' }
        @{ Name = 'the application ID is missing'; Arguments = @{ ServicePrincipal = $true; Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = 'needs -ApplicationId' }
        @{ Name = 'the tenant is missing'; Arguments = @{ ServicePrincipal = $true; ApplicationId = '55555555-5555-5555-5555-555555555555'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = 'needs -Tenant' }
        @{ Name = 'a username is given as well'; Arguments = @{ ServicePrincipal = $true; UserName = 'admin@contoso.example'; ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = '33333333-3333-3333-3333-333333333333' }; Message = 'cannot be combined with -UserName' }
        @{ Name = 'service principal options are given without -ServicePrincipal'; Arguments = @{ ApplicationId = '55555555-5555-5555-5555-555555555555'; UserName = 'admin@contoso.example' }; Message = 'Add -ServicePrincipal' }
    ) {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments $Arguments
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match "FAILED: SpartanAtlas: .*$Message"
        @($r.Calls | Where-Object { $_ -match '^connect' }).Count | Should -Be 0
    }
}

Describe 'Connect-SpartanAtlasAzure.ps1 without a person or a secret' {
    It 'signs in with a device code when asked, as -DeviceCode or -UseDeviceAuthentication' -ForEach @(@{ Switch = 'DeviceCode' }, @{ Switch = 'UseDeviceAuthentication' }) {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ UserName = 'adelev@contoso.example'; $Switch = $true } -Environment @{ FAKE_AZ_ONE_SUBSCRIPTION = '1' }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @('connect servicePrincipal=False credential=False secure=False thumbprint=False subscription=False device=True accountId=adelev@contoso.example', 'set-context')
        $r.Output | Should -Match 'with the code shown below\. Enter it at https://microsoft\.com/devicelogin'
        $r.Output | Should -Match 'Discovery will read subscription: Atlas Fictional Production'
    }

    It 'signs in as the system-assigned managed identity' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ ManagedIdentity = $true; SubscriptionId = $script:Sub0 }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @('connect servicePrincipal=False credential=False secure=False thumbprint=False subscription=True identity=True accountId=')
        $r.Output | Should -Match 'Signed in as the system-assigned managed identity\. Discovery will read subscription: Atlas Fictional Production'
    }

    It 'signs in as a user-assigned managed identity when its client ID is given, and lists the choices' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ ManagedIdentityClientId = $script:AppId }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @("connect servicePrincipal=False credential=False secure=False thumbprint=False subscription=False identity=True accountId=$($script:AppId)")
        $r.Output | Should -Match 'Signed in as the user-assigned managed identity\. It can see 2 enabled subscriptions\. No subscription is selected'
        $r.Output | Should -Match '-AllSubscriptions'
        $r.Output | Should -Not -Match $script:AppId
    }

    It 'uses the existing session without signing in' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ UseExistingSession = $true }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        @($r.Calls | Where-Object { $_ -match '^connect' }).Count | Should -Be 0
        $r.Output | Should -Match 'no sign-in was done\. Discovery will read subscription: Atlas Fictional Production'
        $r.Output | Should -Not -Match 'contoso' -Because 'the account name is not printed'

        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ UseExistingSession = $true; SubscriptionId = $script:Sub1 }
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Calls | Should -Be @('set-context')
    }

    It 'stops, without signing in, when -UseExistingSession finds no session' {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments @{ UseExistingSession = $true } -Environment @{ FAKE_AZ_NO_SESSION = '1' }
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match 'found no Azure session'
        @($r.Calls | Where-Object { $_ -match '^connect' }).Count | Should -Be 0
    }

    It 'stops when <Name>' -ForEach @(
        @{ Name = 'two ways to sign in are given'; Arguments = @{ ManagedIdentity = $true; UseExistingSession = $true }; Message = 'choose one way to sign in\. -ManagedIdentity and -UseExistingSession cannot be combined' }
        @{ Name = 'a service principal and a managed identity are given'; Arguments = @{ ServicePrincipal = $true; ManagedIdentity = $true }; Message = 'choose one way to sign in' }
        @{ Name = 'a user name is given with a managed identity'; Arguments = @{ ManagedIdentity = $true; UserName = 'adelev@contoso.example' }; Message = '-ManagedIdentity takes no user name' }
        @{ Name = 'a device code is asked for with the existing session'; Arguments = @{ UseExistingSession = $true; DeviceCode = $true }; Message = '-UseExistingSession takes no user name, device code' }
        @{ Name = 'the managed identity client ID is not a GUID'; Arguments = @{ ManagedIdentityClientId = "abc' or 1" }; Message = '-ManagedIdentityClientId is the client ID' }
    ) {
        $r = Invoke-ScriptRun -Name 'Connect-SpartanAtlasAzure.ps1' -Arguments $Arguments -Environment @{ SPARTANATLAS_CLIENT_SECRET = $script:Secret }
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match "FAILED: SpartanAtlas: .*$Message"
        $r.Output | Should -Not -Match ([regex]::Escape($script:Secret))
        @($r.Calls | Where-Object { $_ -match '^connect' }).Count | Should -Be 0
    }
}
