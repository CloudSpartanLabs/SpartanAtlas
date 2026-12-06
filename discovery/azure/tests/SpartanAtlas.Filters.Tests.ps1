#Requires -Version 7.4
# Pester tests for the resource type and region filters, discovery profiles, progress
# output, and inventories that are written although a part could not be read.
# No Azure access is used.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Forbidden = (Read-Fixture 'arg-error-forbidden.json').message
    $script:Res0 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo01"
    $script:Work = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas filters $([guid]::NewGuid())"
    New-Item -ItemType Directory -Path $script:Work | Out-Null
    function script:New-ProfileFile([string] $Json) {
        $path = Join-Path $script:Work "$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $path -Value $Json
        $path
    }
    $script:Allowed = @{ SubscriptionId = 'list'; ManagementGroupId = 'text'; Tag = 'list'; Governance = 'switch'; Cost = 'switch'; CostPeriod = 'text'; CostHistoryMonths = 'number' }
}

AfterAll {
    if ($script:Work -and (Test-Path -LiteralPath $script:Work)) { Remove-Item -LiteralPath $script:Work -Recurse -Force }
}

Describe 'Resource type and region filters' {
    It 'accepts any resource type written like one, known or not, and drops repeats' {
        @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType 'Microsoft.Compute/virtualMachines', 'microsoft.compute/VIRTUALMACHINES', ' Microsoft.Sql/servers/databases ') | Should -Be @('Microsoft.Compute/virtualMachines', 'Microsoft.Sql/servers/databases')
        @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType 'Contoso.Unknown_Provider/brand-new.things') | Should -Be @('Contoso.Unknown_Provider/brand-new.things')
        @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType 'a.b/c,d.e/f; g.h/i' -SplitComma) | Should -Be @('a.b/c', 'd.e/f', 'g.h/i')
        @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType @()).Count | Should -Be 0
        @(ConvertTo-SpartanAtlasResourceTypeList -ResourceType $null).Count | Should -Be 0
    }

    It 'rejects a resource type that <Name>' -ForEach @(
        @{ Name = 'has a quote'; Value = "Microsoft.Compute/virtualMachines' or 1==1" }
        @{ Name = 'has a pipe'; Value = 'Microsoft.Compute/virtualMachines | project id' }
        @{ Name = 'has a space'; Value = 'Microsoft.Compute/virtual Machines' }
        @{ Name = 'has no type after the namespace'; Value = 'Microsoft.Compute' }
        @{ Name = 'has a backslash'; Value = 'Microsoft.Compute\virtualMachines' }
        @{ Name = 'has a line break'; Value = "Microsoft.Compute/virtualMachines`n| project id" }
        @{ Name = 'ends with a line break'; Value = "Microsoft.Compute/virtualMachines`n" }
        @{ Name = 'has a parenthesis'; Value = 'Microsoft.Compute/virtualMachines)' }
        @{ Name = 'has a comment'; Value = 'Microsoft.Compute/vm//x' }
        @{ Name = 'is too long'; Value = ('a.b/' + ('c' * 200)) }
    ) {
        { ConvertTo-SpartanAtlasResourceTypeList -ResourceType $Value } | Should -Throw '*not a resource type*'
        { New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -ResourceType $Value } | Should -Throw '*not a resource type*'
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceType $Value } | Should -Throw '*not a resource type*'
    }

    It 'writes regions as Azure does and rejects anything else' {
        @(ConvertTo-SpartanAtlasLocationList -Location 'West US 2', 'westus2', 'GLOBAL') | Should -Be @('westus2', 'global')
        @(ConvertTo-SpartanAtlasLocationList -Location 'eastus,northeurope' -SplitComma) | Should -Be @('eastus', 'northeurope')
        foreach ($bad in "westus' or 1==1", 'west-us', 'westus|x', "westus`n", 'west/us', ('a' * 61)) {
            { ConvertTo-SpartanAtlasLocationList -Location $bad } | Should -Throw '*not an Azure region name*'
        }
    }

    It 'adds one condition for the types and one for the regions, before the projection' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -ResourceType 'Microsoft.Compute/virtualMachines', 'Contoso.Unknown/widgets' -Location 'westus2', 'global' -Tag 'env=prod'
        $lines = $q -split "`n"
        $lines | Should -Contain "| where type in~ ('Microsoft.Compute/virtualMachines', 'Contoso.Unknown/widgets')"
        $lines | Should -Contain "| where location in~ ('westus2', 'global')"
        [array]::IndexOf($lines, "| where location in~ ('westus2', 'global')") | Should -BeLessThan ([array]::IndexOf($lines, ($lines | Where-Object { $_ -match '^\| project' })))
        (New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0) | Should -Not -Match 'type in~|location in~' -Because 'nothing changes without the filters'
    }

    Context 'in discovery' {
        BeforeEach {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
            Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
            Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
            Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
            Set-FakeGraphFixture
            Reset-FakeRest
        }

        It 'sends the filters and records them in the scope' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceType 'Microsoft.Storage/storageAccounts' -Location 'West US 2'
            $script:GraphCalls[0].Query | Should -Match "type in~ \('Microsoft.Storage/storageAccounts'\)"
            $script:GraphCalls[0].Query | Should -Match "location in~ \('westus2'\)"
            $inv.scope.resourceTypes | Should -Be @('Microsoft.Storage/storageAccounts')
            $inv.scope.locations | Should -Be @('westus2')
            $plain = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
            $plain.scope.Contains('resourceTypes') | Should -BeFalse
            $plain.scope.Contains('locations') | Should -BeFalse
        }

        It 'returns a resource of a type it has never heard of exactly as Azure returned it' {
            $odd = [pscustomobject]@{
                id = "$($script:DemoGroup)/providers/Contoso.Unknown/widgets/widget-01"; name = 'widget-01'; type = 'contoso.unknown/widgets'; location = 'westus2'
                resourceGroup = 'rg-atlas-demo'; subscriptionId = $script:Sub0; kind = 'Weird,Kind'; sku = [pscustomobject]@{ name = 'X9'; nested = [pscustomobject]@{ deep = @(1, 'two', $null) } }
                tags = [pscustomobject]@{ 'odd key' = 'v' }; identity = $null; zones = @('1'); managedBy = ''; properties = [pscustomobject]@{ futureThing = [pscustomobject]@{ list = @([pscustomobject]@{ a = 1 }); flag = $true }; emptyText = '' }
            }
            $script:GraphAnswer['resources'] = , @($odd)
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceType 'Contoso.Unknown/widgets'
            $inv.resources.Count | Should -Be 1
            $r = $inv.resources[0]
            $r.type | Should -BeExactly 'contoso.unknown/widgets'
            ($r.properties | ConvertTo-Json -Depth 20 -Compress) | Should -BeExactly ($odd.properties | ConvertTo-Json -Depth 20 -Compress)
            ($r.sku | ConvertTo-Json -Depth 20 -Compress) | Should -BeExactly ($odd.sku | ConvertTo-Json -Depth 20 -Compress)
            $r.kind | Should -Be 'Weird,Kind'
            $r.tags.'odd key' | Should -Be 'v'
        }

        It 'keeps governance and cost only for the resources that passed the filter, and says so' {
            $script:GraphAnswer['resources'] = , @((Get-FixtureRow 'resources-sub-0.json') | Where-Object { $_.id -match 'statlasdemo01$' })
            $script:RestAnswer = {
                param($call)
                if ($call.Target -match 'skiptoken') { return New-FakeRestResponse -Body (Read-Fixture 'cost-page-2.json').body }
                New-FakeRestResponse -Body (Read-Fixture 'cost-page-1.json').body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Location 'westus2' -Governance -Cost
            @($inv.governance.advisor | Where-Object { $_.resourceId -ine $script:Res0 }).Count | Should -Be 0
            @($inv.cost.resources | Where-Object { $_.id -ine $script:Res0 }).Count | Should -Be 0
            $inv.cost.resources.Count | Should -Be 2
            $inv.sections.cost.message | Should -Match 'narrowed to the resources matching the tag, type and region filters'
        }

        It 'names a filtered file so it is not mistaken for a full one' {
            $now = [datetime]::new(2026, 12, 5, 9, 30, 0)
            (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Atlas Prod' -Now $now -Filtered) | Should -Match 'atlas-prod-filtered-20261205-0930\.json$'
            (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Atlas Prod' -Now $now -Tagged -Filtered) | Should -Match 'atlas-prod-tagged-filtered-20261205-0930\.json$'
            (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Atlas Prod' -Now $now) | Should -Match 'atlas-prod-20261205-0930\.json$'
        }

        It 'checks the filters when the selection is worked out' {
            $s = Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0 -ResourceType 'a.b/c,d.e/f' -Location 'West US,eastus'
            $s.ResourceType | Should -Be @('a.b/c', 'd.e/f')
            $s.Location | Should -Be @('westus', 'eastus')
            { Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0 -ResourceType "a.b/c' | project id" } | Should -Throw '*not a resource type*'
            (Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0).ResourceType.Count | Should -Be 0
        }
    }
}

Describe 'Discovery profiles' {
    It 'reads options with the names the script uses, whatever the letter case' {
        $path = New-ProfileFile '{ "managementgroupid": "mg-atlas-platform", "Governance": true, "Tag": ["env=prod", "owner="], "SubscriptionId": "00000000-0000-0000-0000-000000000000", "CostHistoryMonths": 3, "description": "Fictional production profile" }'
        $o = Read-SpartanAtlasDiscoveryProfile -Path $path -Allowed $script:Allowed
        @($o.Keys | Sort-Object) | Should -Be @('CostHistoryMonths', 'Governance', 'ManagementGroupId', 'SubscriptionId', 'Tag')
        $o.ManagementGroupId | Should -Be 'mg-atlas-platform'
        $o.Governance | Should -BeTrue
        $o.Governance | Should -BeOfType [bool]
        $o.Tag | Should -Be @('env=prod', 'owner=')
        , $o.SubscriptionId | Should -BeOfType [string[]]
        $o.CostHistoryMonths | Should -Be 3
    }

    It 'refuses a key that could hold a credential or sign-in detail: <Key>' -ForEach @(
        @{ Key = 'ClientSecret' }, @{ Key = 'password' }, @{ Key = 'SPARTANATLAS_CLIENT_SECRET' }, @{ Key = 'Tenant' }, @{ Key = 'ApplicationId' }
        @{ Key = 'CertificateThumbprint' }, @{ Key = 'AccessToken' }, @{ Key = 'UserName' }, @{ Key = 'apiKey' }, @{ Key = 'Credential' }
    ) {
        $path = New-ProfileFile "{ `"$Key`": `"fictional-value-not-real`" }"
        $err = $null
        try { Read-SpartanAtlasDiscoveryProfile -Path $path -Allowed $script:Allowed } catch { $err = $_ }
        $err.Exception.Message | Should -Match 'never holds credentials or sign-in details'
        $err.Exception.Message | Should -Not -Match 'fictional-value-not-real' -Because 'the value is never repeated'
    }

    It 'refuses a profile in which <Name>' -ForEach @(
        @{ Name = 'a key is not an option'; Json = '{ "Governence": true }'; Message = 'not a discovery option' }
        @{ Name = 'a switch is not true or false'; Json = '{ "Governance": "yes" }'; Message = 'must be true or false' }
        @{ Name = 'a number is text'; Json = '{ "CostHistoryMonths": "3" }'; Message = 'must be a whole number' }
        @{ Name = 'a text is a list'; Json = '{ "ManagementGroupId": ["a", "b"] }'; Message = 'must be a text' }
        @{ Name = 'a list holds something that is not text'; Json = '{ "Tag": [1, 2] }'; Message = 'a text or a list of texts' }
        @{ Name = 'a list is an object'; Json = '{ "Tag": { "env": "prod" } }'; Message = 'a text or a list of texts' }
        @{ Name = 'an option is given twice'; Json = '{ "Cost": true, "cost": false }'; Message = 'more than once|not valid JSON' }
        @{ Name = 'the file is not JSON'; Json = 'ManagementGroupId = mg'; Message = 'not valid JSON' }
        @{ Name = 'the file is a list'; Json = '["Governance"]'; Message = 'must be one JSON object' }
    ) {
        $path = New-ProfileFile $Json
        { Read-SpartanAtlasDiscoveryProfile -Path $path -Allowed $script:Allowed } | Should -Throw -ExpectedMessage "*SpartanAtlas:*"
        $err = $null
        try { Read-SpartanAtlasDiscoveryProfile -Path $path -Allowed $script:Allowed } catch { $err = $_ }
        $err.Exception.Message | Should -Match $Message
    }

    It 'says when the file is missing' {
        { Read-SpartanAtlasDiscoveryProfile -Path (Join-Path $script:Work 'none.json') -Allowed $script:Allowed } | Should -Throw '*was not found*'
    }
}

Describe 'Progress' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Write-Progress { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Write-Host { }
        Set-FakeGraphFixture
    }

    It 'prints nothing unless asked' {
        Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance | Out-Null
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Progress -Times 0 -Exactly
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Host -Times 0 -Exactly
    }

    It 'prints a plain line per part and page for a log, without resource details' {
        $script:Lines = [System.Collections.Generic.List[string]]::new()
        Mock -ModuleName SpartanAtlas.AzureDiscovery Write-Host { $script:Lines.Add("$Object") }
        Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance -Progress Lines | Out-Null
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Progress -Times 0 -Exactly
        $text = $script:Lines -join "`n"
        $text | Should -Match '\.\.\. Resources: page 1, 2 rows so far'
        $text | Should -Match '\.\.\. Management groups, subscriptions and resource groups'
        $text | Should -Match '\.\.\. Governance: advisor'
        $text | Should -Match '\.\.\. Governance: roleAssignments: page 1'
        $text | Should -Not -Match 'statlasdemo|00000000-0000'
    }

    It 'shows a progress bar in a terminal and closes it' {
        Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Progress Bar | Out-Null
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Progress -ParameterFilter { $Activity -eq 'SpartanAtlas discovery' -and $Status -eq 'Resources' }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Progress -Times 1 -Exactly -ParameterFilter { $Completed }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Host -Times 0 -Exactly
    }
}

Describe 'Incomplete discovery' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Write-Warning { }
        Set-FakeGraphFixture
        Reset-FakeRest
    }

    It 'marks an inventory complete when everything asked for was read' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Governance
        $inv.complete | Should -BeTrue
        $inv.Contains('incomplete') | Should -BeFalse
        $plain = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
        $plain.complete | Should -BeTrue -Because 'parts that were not asked for do not make it incomplete'
    }

    It 'marks it incomplete, with the reasons, when a part was refused or failed' {
        $script:GraphAnswer['policy-summary'] = $script:Forbidden
        $script:GraphAnswer['advisorresources'] = 'Something unexpected happened.'
        $script:GraphAnswer['security-summary'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.complete | Should -BeFalse
        @($inv.incomplete | ForEach-Object { $_.section }) | Should -Be @('advisor', 'policy')
        @($inv.incomplete[0].Keys) | Should -Be @('section', 'status', 'message')
        $inv.incomplete[1].status | Should -Be 'denied'
        $inv.incomplete[1].message | Should -Be $inv.sections.policy.message
        $inv.sections.security.status | Should -Be 'unavailable'
        @($inv.incomplete | ForEach-Object { $_.section }) | Should -Not -Contain 'security' -Because 'what Azure does not offer for the scope is not a failed read'
        $inv.resources.Count | Should -Be 2
        $inv.governance.roleAssignments.Count | Should -Be 7
    }

    It 'counts a partly read cost as incomplete' {
        $script:RestAnswer = {
            param($call)
            if ($call.Target -match [regex]::Escape($script:Sub0)) { $f = Read-Fixture 'cost-error-forbidden.json'; return New-FakeRestResponse -Status $f.status -Body $f.body }
            New-FakeRestResponse -Body (Read-Fixture 'cost-sub-1.json').body
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost
        $inv.complete | Should -BeFalse
        $inv.incomplete[0].section | Should -Be 'cost'
        $inv.cost.resources.Count | Should -Be 1
    }

    It 'keeps the resources already read when a later page fails, and says the inventory is partial' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($call.SkipToken) { throw $script:Forbidden }
            [pscustomobject]@{ Data = (Get-FixtureRow 'resources-sub-0.json'); SkipToken = 'next' }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers
        $inv.resources.Count | Should -Be 2
        $inv.sections.resources.status | Should -Be 'denied'
        $inv.sections.resources.count | Should -Be 2
        $inv.sections.resources.failedSubscriptions | Should -Be @($script:Sub0) -Because 'a subscription read only in part is named too'
        $inv.sections.resources.message | Should -Match 'Only part of the resources was read: the read stopped at request 2'
        $inv.complete | Should -BeFalse
        $inv.incomplete[0].section | Should -Be 'resources'
        $inv.sections.containers.status | Should -Be 'ok' -Because 'the other parts are still read'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Write-Warning -Times 1 -Exactly
        ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid'
    }

    It 'keeps the subscriptions already read when a later batch fails' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($call.Subscription -contains $script:Sub1) { throw 'Something unexpected happened.' }
            [pscustomobject]@{ Data = (Get-FixtureRow 'resources-sub-0.json'); SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -SubscriptionBatchSize 1
        $inv.resources.Count | Should -Be 2
        $inv.sections.resources.status | Should -Be 'error'
        $inv.complete | Should -BeFalse
        $inv.sections.resources.failedSubscriptions | Should -Be @($script:Sub1) -Because 'only the subscription that was not read is named'
    }

    It 'names every subscription of the request that failed and of those not sent' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($call.Subscription -contains $script:Sub0) { return [pscustomobject]@{ Data = (Get-FixtureRow 'resources-sub-0.json'); SkipToken = $null } }
            throw 'Something unexpected happened.'
        }
        $third = '22222222-2222-2222-2222-222222222222'
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1, $third -SubscriptionBatchSize 1
        $inv.sections.resources.failedSubscriptions | Should -Be @($script:Sub1, $third)
        (($inv | ConvertTo-Json -Depth 30) | ConvertFrom-Json).sections.resources.failedSubscriptions.Count | Should -Be 2
        $whole = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
        $whole.sections.resources.Contains('failedSubscriptions') | Should -BeFalse
    }

    It 'names every known subscription when a management group read is cut short' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($call.SkipToken) { throw $script:Forbidden }
            [pscustomobject]@{ Data = (Get-FixtureRow 'resources-sub-0.json'); SkipToken = 'next' }
        }
        $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Containers
        $inv.complete | Should -BeFalse
        $inv.sections.resources.failedSubscriptions | Should -Contain $script:Sub0
        $inv.sections.resources.failedSubscriptions | Should -Contain $script:Sub1
    }

    # CR-06: without the list of subscriptions, only those that already returned a resource
    # are known; naming them would say that a subscription never reached was read in full.
    It 'leaves failedSubscriptions out under a management group when the subscriptions could not be listed: <Name>' -ForEach @(
        @{ Name = 'containers not asked for'; Containers = $false; Deny = $false }
        @{ Name = 'containers refused'; Containers = $true; Deny = $true }
    ) {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($call.SkipToken) { throw $script:Forbidden }
            [pscustomobject]@{ Data = (Get-FixtureRow 'resources-sub-0.json'); SkipToken = 'next' }
        }
        if ($Deny) { $script:GraphAnswer['resourcecontainers'] = $script:Forbidden }
        $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Containers:$Containers
        $inv.complete | Should -BeFalse
        $inv.resources.Count | Should -BeGreaterThan 0
        $inv.sections.resources.Contains('failedSubscriptions') | Should -BeFalse
        $inv.sections.resources.message | Should -Match 'Only part of the resources was read'
        $inv.sections.resources.message | Should -Match 'a resource of any subscription may be missing'
    }

    It 'still stops when nothing at all could be read' {
        $script:GraphAnswer['resources'] = $script:Forbidden
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 } | Should -Throw '*denied read access*'
    }
}
