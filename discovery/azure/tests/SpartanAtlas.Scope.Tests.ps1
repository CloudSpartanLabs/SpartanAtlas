#Requires -Version 7.4
# Pester tests for what discovery reads: several subscriptions, a management group,
# tag filters, containers, batching and throttling. No Azure access is used.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
}

Describe 'ConvertTo-SpartanAtlasTagFilter' {
    It 'reads name=value entries in order' {
        $f = ConvertTo-SpartanAtlasTagFilter -Tag 'env=prod', 'owner=team-a'
        @($f.Keys) | Should -Be @('env', 'owner')
        $f['env'] | Should -Be 'prod'
        $f['owner'] | Should -Be 'team-a'
    }
    It 'treats an empty value, or a bare name, as "the tag exists"' {
        (ConvertTo-SpartanAtlasTagFilter -Tag 'env=')['env'] | Should -Be ''
        (ConvertTo-SpartanAtlasTagFilter -Tag 'env')['env'] | Should -Be ''
    }
    It 'keeps everything after the first = as the value' {
        (ConvertTo-SpartanAtlasTagFilter -Tag 'note=a=b')['note'] | Should -Be 'a=b'
    }
    It 'splits a comma-separated entry only when asked, as pwsh -File passes a list' {
        @((ConvertTo-SpartanAtlasTagFilter -Tag 'env=prod,owner=team-a' -SplitComma).Keys) | Should -Be @('env', 'owner')
        (ConvertTo-SpartanAtlasTagFilter -Tag 'env=prod,owner=team-a')['env'] | Should -Be 'prod,owner=team-a'
    }
    It 'returns nothing to filter on when no tag is given' {
        (ConvertTo-SpartanAtlasTagFilter -Tag $null).Count | Should -Be 0
        (ConvertTo-SpartanAtlasTagFilter -Tag @()).Count | Should -Be 0
        (ConvertTo-SpartanAtlasTagFilter -Tag ' ').Count | Should -Be 0
    }
    It 'rejects <Name>, which could alter the query' -ForEach @(
        @{ Name = 'a single quote in the value'; Entry = "env=prod' or 1==1 //" }
        @{ Name = 'a single quote in the name'; Entry = "env'] != '' or tags['x=prod" }
        @{ Name = 'a double quote'; Entry = 'env="prod"' }
        @{ Name = 'a backslash'; Entry = 'env=prod\' }
        @{ Name = 'a pipe'; Entry = 'env=prod | project id' }
        @{ Name = 'a backtick'; Entry = 'env=`prod' }
        @{ Name = 'a line feed'; Entry = "env=prod`n| where 1==1" }
        @{ Name = 'a carriage return'; Entry = "env=prod`r" }
        @{ Name = 'a tab'; Entry = "env=pr`tod" }
        @{ Name = 'a Unicode line separator'; Entry = "env=prod`u{2028}x" }
    ) {
        { ConvertTo-SpartanAtlasTagFilter -Tag $Entry } | Should -Throw '*not allowed*'
        { New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -Tag $Entry } | Should -Throw '*not allowed*'
    }
    It 'rejects an entry without a tag name' {
        { ConvertTo-SpartanAtlasTagFilter -Tag '=prod' } | Should -Throw '*has no tag name*'
    }
    It 'rejects the same tag twice, whatever the letter case' {
        { ConvertTo-SpartanAtlasTagFilter -Tag 'env=prod', 'ENV=test' } | Should -Throw '*more than once*'
    }
    It 'rejects a name or value longer than Azure allows' {
        { ConvertTo-SpartanAtlasTagFilter -Tag ('n' * 513) } | Should -Throw '*too long*'
        { ConvertTo-SpartanAtlasTagFilter -Tag ('env=' + ('v' * 257)) } | Should -Throw '*too long*'
    }
}

Describe 'New-SpartanAtlasResourceGraphQuery with tags and several subscriptions' {
    It 'adds one condition per tag, all of which must match' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -Tag 'env=prod', 'owner=team-a'
        $q | Should -Match ([regex]::Escape("| where tags['env'] =~ 'prod'"))
        $q | Should -Match ([regex]::Escape("| where tags['owner'] =~ 'team-a'"))
        $q | Should -Match "subscriptionId =~ '00000000-0000-0000-0000-000000000000'"
    }
    It 'asks only that the tag exists when the value is empty' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -Tag 'env='
        $q | Should -Match ([regex]::Escape("| where isnotnull(tags['env'])"))
        $q | Should -Not -Match '=~ '''''
    }
    It 'keeps the tag conditions before the projection' {
        $lines = (New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Tag 'env=prod') -split "`n"
        $lines[0] | Should -Be 'Resources'
        $lines[-2] | Should -Match '^\| project id, name, type'
        $lines[-1] | Should -Be '| order by id asc'
        ($lines | Where-Object { $_ -match "tags\['env'\]" }).Count | Should -Be 1
    }
    It 'does not name the subscriptions in the query when there are several or none' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub0, $script:Sub1
        $q | Should -Not -Match 'subscriptionId =~'
        $q | Should -Not -Match '00000000|11111111'
        (New-SpartanAtlasResourceGraphQuery) | Should -Not -Match 'subscriptionId =~'
    }
}

Describe 'ConvertTo-SpartanAtlasSubscriptionIdList' {
    It 'accepts one ID, several values, and one value holding several' {
        @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $script:Sub0).Count | Should -Be 1
        @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $script:Sub0, $script:Sub1).Count | Should -Be 2
        $list = @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId "$($script:Sub0), $($script:Sub1);$($script:RootGroup)")
        $list.Count | Should -Be 3
        $list[1] | Should -Be ([guid]$script:Sub1)
    }
    It 'drops repeats and returns nothing for no input' {
        @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $script:Sub0, $script:Sub0.ToUpperInvariant()).Count | Should -Be 1
        @(ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId $null).Count | Should -Be 0
    }
    It 'rejects a value that is not a subscription ID' {
        { ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId 'Atlas Fictional Production' } | Should -Throw '*not a subscription ID*'
        { ConvertTo-SpartanAtlasSubscriptionIdList -SubscriptionId "$($script:Sub0)' or 1==1" } | Should -Throw '*not a subscription ID*'
    }
}

Describe 'Assert-SpartanAtlasManagementGroupName' {
    It 'accepts a short ID or the full ID and returns the short one' {
        Assert-SpartanAtlasManagementGroupName -Name 'mg-atlas_platform.(1)' | Should -Be 'mg-atlas_platform.(1)'
        Assert-SpartanAtlasManagementGroupName -Name '/providers/Microsoft.Management/managementGroups/mg-atlas-prod' | Should -Be 'mg-atlas-prod'
        Assert-SpartanAtlasManagementGroupName -Name $script:RootGroup | Should -Be $script:RootGroup
    }
    It 'rejects <Name>' -ForEach @(
        @{ Name = 'a quote'; Value = "mg' or 1==1" }
        @{ Name = 'a space'; Value = 'mg atlas' }
        @{ Name = 'a slash'; Value = 'mg/atlas' }
        @{ Name = 'a pipe'; Value = 'mg|atlas' }
        @{ Name = 'more than 90 characters'; Value = ('m' * 91) }
        @{ Name = 'a trailing dot'; Value = 'mg-atlas.' }
        @{ Name = 'a line break'; Value = "mg-atlas`nx" }
    ) {
        { Assert-SpartanAtlasManagementGroupName -Name $Value } | Should -Throw '*not a valid management group ID*'
    }
}

Describe 'Resolve-SpartanAtlasDiscoveryScope' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext {
            [pscustomobject]@{ Subscription = [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Atlas Fictional Shared' }; Tenant = [pscustomobject]@{ Id = '33333333-3333-3333-3333-333333333333' } }
        }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription {
            [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Atlas Fictional Shared'; State = 'Enabled' }
            [pscustomobject]@{ Id = '44444444-4444-4444-4444-444444444444'; Name = 'Atlas Fictional Retired'; State = 'Disabled' }
            [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' }
        }
    }
    It 'reads only the subscription selected at sign-in by default' {
        $s = Resolve-SpartanAtlasDiscoveryScope
        $s.Mode | Should -Be 'subscription'
        $s.SubscriptionId.Count | Should -Be 1
        $s.SubscriptionId[0] | Should -Be ([guid]$script:Sub1)
        $s.Label | Should -Be 'Atlas Fictional Shared'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
    }
    It 'reads one given subscription without looking at the session' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { throw 'should not be called' }
        $s = Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0
        $s.Mode | Should -Be 'subscription'
        $s.Label | Should -Be $script:Sub0
    }
    It 'reads several given subscriptions, never more' {
        $s = Resolve-SpartanAtlasDiscoveryScope -SubscriptionId "$($script:Sub0),$($script:Sub1)"
        $s.Mode | Should -Be 'subscriptions'
        $s.SubscriptionId.Count | Should -Be 2
        $s.Label | Should -Be '2 subscriptions'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
    }
    It 'reads every enabled subscription only with -AllSubscriptions, in the signed-in directory' {
        $s = Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions
        $s.Mode | Should -Be 'subscriptions'
        $s.SubscriptionId | Should -Be @([guid]$script:Sub0, [guid]$script:Sub1)
        $s.SubscriptionName | Should -Be @('Atlas Fictional Production', 'Atlas Fictional Shared')
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 1 -Exactly -ParameterFilter { $TenantId -eq '33333333-3333-3333-3333-333333333333' }
    }
    It 'treats -AllSubscriptions as one subscription when only one is enabled' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription { [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' } }
        $s = Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions
        $s.Mode | Should -Be 'subscription'
        $s.Label | Should -Be 'Atlas Fictional Production'
    }
    It 'explains when -AllSubscriptions finds no enabled subscription or no session' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription { [pscustomobject]@{ Id = '44444444-4444-4444-4444-444444444444'; Name = 'x'; State = 'Disabled' } }
        { Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions } | Should -Throw '*cannot see any enabled subscription*'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { $null }
        { Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions } | Should -Throw '*npm run signin*'
    }
    It 'reads a management group without choosing subscriptions itself' {
        $s = Resolve-SpartanAtlasDiscoveryScope -ManagementGroupId 'mg-atlas-platform'
        $s.Mode | Should -Be 'managementGroup'
        $s.ManagementGroupId | Should -Be 'mg-atlas-platform'
        $s.SubscriptionId.Count | Should -Be 0
        $s.Label | Should -Be 'management group mg-atlas-platform'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
    }
    It 'rejects a management group ID that could alter the query' {
        { Resolve-SpartanAtlasDiscoveryScope -ManagementGroupId "mg' or 1==1" } | Should -Throw '*not a valid management group ID*'
    }
    It 'rejects -AllSubscriptions with -SubscriptionId or -ManagementGroupId' {
        { Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions -SubscriptionId $script:Sub0 } | Should -Throw '*-AllSubscriptions*cannot be combined*'
        { Resolve-SpartanAtlasDiscoveryScope -AllSubscriptions -ManagementGroupId 'mg-atlas-platform' } | Should -Throw '*-AllSubscriptions*cannot be combined*'
    }
    It 'rejects -SubscriptionId with -ManagementGroupId' {
        { Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0 -ManagementGroupId 'mg-atlas-platform' } | Should -Throw '*either -SubscriptionId or -ManagementGroupId*'
    }
    It 'rejects -ResourceGroupId with <Name>' -ForEach @(
        @{ Name = 'several subscriptions'; Extra = @{ SubscriptionId = '00000000-0000-0000-0000-000000000000,11111111-1111-1111-1111-111111111111' } }
        @{ Name = '-AllSubscriptions'; Extra = @{ AllSubscriptions = $true } }
        @{ Name = '-ManagementGroupId'; Extra = @{ ManagementGroupId = 'mg-atlas-platform' } }
    ) {
        { Resolve-SpartanAtlasDiscoveryScope -ResourceGroupId $script:DemoGroup @Extra } | Should -Throw '*-ResourceGroupId reads one resource group in one subscription*'
    }
    It 'takes the subscription from the resource group ID and rejects a different -SubscriptionId' {
        $s = Resolve-SpartanAtlasDiscoveryScope -ResourceGroupId $script:DemoGroup
        $s.ResourceGroupName | Should -Be 'rg-atlas-demo'
        $s.SubscriptionId[0] | Should -Be ([guid]$script:Sub0)
        (Resolve-SpartanAtlasDiscoveryScope -ResourceGroupId $script:DemoGroup -SubscriptionId $script:Sub0).ResourceGroupName | Should -Be 'rg-atlas-demo'
        { Resolve-SpartanAtlasDiscoveryScope -ResourceGroupId $script:DemoGroup -SubscriptionId $script:Sub1 } | Should -Throw '*differ*'
    }
    It 'checks the tags and returns them as name=value entries' {
        (Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0 -Tag 'env=prod,owner').Tag | Should -Be @('env=prod', 'owner=')
        (Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0).Tag.Count | Should -Be 0
        { Resolve-SpartanAtlasDiscoveryScope -SubscriptionId $script:Sub0 -Tag "env=prod' or 1==1" } | Should -Throw '*not allowed*'
    }
}

Describe 'Get-SpartanAtlasDefaultInventoryPath for wider scopes' {
    BeforeAll { $script:Now = [datetime]'2026-12-04T19:05:00' }
    It 'names a file for several subscriptions after how many there are' {
        Get-SpartanAtlasDefaultInventoryPath -SubscriptionCount 12 -Now $script:Now | Should -Be (Join-Path 'inventories' '12-subscriptions-20261204-1905.json')
    }
    It 'names a file for a management group after the group' {
        Get-SpartanAtlasDefaultInventoryPath -ManagementGroupId 'MG-Atlas_Platform' -Now $script:Now | Should -Be (Join-Path 'inventories' 'mg-atlas-platform-20261204-1905.json')
    }
    It 'marks a file narrowed by tags' {
        Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Fictional Sub' -Tagged -Now $script:Now | Should -Be (Join-Path 'inventories' 'fictional-sub-tagged-20261204-1905.json')
        Get-SpartanAtlasDefaultInventoryPath -SubscriptionCount 3 -Tagged -Now $script:Now | Should -Be (Join-Path 'inventories' '3-subscriptions-tagged-20261204-1905.json')
    }
    It 'still names one subscription after its label when the count is one' {
        Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Fictional Sub' -SubscriptionCount 1 -Now $script:Now | Should -Be (Join-Path 'inventories' 'fictional-sub-20261204-1905.json')
    }
    It 'needs something to name the file after' {
        { Get-SpartanAtlasDefaultInventoryPath -Now $script:Now } | Should -Throw '*-SubscriptionLabel, -SubscriptionCount or -ManagementGroupId*'
    }
}

Describe 'Get-SpartanAtlasAzureInventory across subscriptions' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Set-FakeGraphFixture
    }

    It 'keeps the single-subscription scope and adds the list of subscriptions' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -SubscriptionName 'Atlas Fictional Production'
        $inv.scope.subscriptionId | Should -Be $script:Sub0
        $inv.scope.subscriptionName | Should -Be 'Atlas Fictional Production'
        $inv.scope.subscriptions.Count | Should -Be 1
        $inv.scope.subscriptions[0].id | Should -Be $script:Sub0
        $inv.scope.subscriptions[0].name | Should -Be 'Atlas Fictional Production'
        $inv.scope.Contains('managementGroup') | Should -BeFalse
        $inv.scope.Contains('tags') | Should -BeFalse
        $inv.resources.Count | Should -Be 2
        $script:GraphCalls.Count | Should -Be 1
        $script:GraphCalls[0].Query | Should -Match "subscriptionId =~ '00000000-0000-0000-0000-000000000000'"
        $script:GraphCalls[0].Subscription | Should -Be @($script:Sub0)
    }

    It 'reads several subscriptions in one request when they fit in a batch' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -SubscriptionName 'Atlas Fictional Production', 'Atlas Fictional Shared'
        $inv.resources.Count | Should -Be 3
        $inv.scope.Contains('subscriptionId') | Should -BeFalse
        $inv.scope.Contains('subscriptionName') | Should -BeFalse
        $inv.scope.subscriptions.Count | Should -Be 2
        $inv.scope.subscriptions[1].id | Should -Be $script:Sub1
        $inv.scope.subscriptions[1].name | Should -Be 'Atlas Fictional Shared'
        $script:GraphCalls.Count | Should -Be 1
        $script:GraphCalls[0].Subscription | Should -Be @($script:Sub0, $script:Sub1)
        $script:GraphCalls[0].Query | Should -Not -Match 'subscriptionId =~'
    }

    It 'reads many subscriptions in batches and never names one twice' {
        $ids = 1..5 | ForEach-Object { [guid]('aaaaaaaa-0000-0000-0000-00000000000{0}' -f $_) }
        $script:GraphAnswer['resources'] = {
            param($call)
            $rows = @($call.Subscription | ForEach-Object { [pscustomobject]@{ id = "/subscriptions/$_/resourceGroups/rg-atlas-x/providers/Microsoft.Storage/storageAccounts/st1"; name = 'st1'; type = 'microsoft.storage/storageaccounts'; location = 'westus3'; resourceGroup = 'rg-atlas-x'; subscriptionId = $_; properties = [pscustomobject]@{} } })
            [pscustomobject]@{ Data = $rows; SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $ids -SubscriptionBatchSize 2
        $script:GraphCalls.Count | Should -Be 3
        $script:GraphCalls[0].Subscription.Count | Should -Be 2
        $script:GraphCalls[1].Subscription.Count | Should -Be 2
        $script:GraphCalls[2].Subscription.Count | Should -Be 1
        @($script:GraphCalls | ForEach-Object { $_.Subscription } | Sort-Object -Unique).Count | Should -Be 5
        $inv.resources.Count | Should -Be 5
        $inv.scope.subscriptions.Count | Should -Be 5
        $inv.collectedWith.pages | Should -Be 3
    }

    It 'puts the rows of every batch in one order, by id' {
        $script:GraphAnswer['resources'] = {
            param($call)
            # The second subscription sorts before the first, and letter case must not matter.
            $name = if ($call.Subscription -contains $script:Sub1) { @('B-two', 'a-one') } else { @('d-four', 'C-three') }
            $rows = @($name | Sort-Object | ForEach-Object { [pscustomobject]@{ id = "/subscriptions/x/$_"; name = $_; type = 't'; properties = $null } })
            [pscustomobject]@{ Data = $rows; SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -SubscriptionBatchSize 1
        @($inv.resources | ForEach-Object { $_.name }) | Should -Be @('a-one', 'B-two', 'C-three', 'd-four')
    }

    It 'follows the skip token inside every batch' {
        $script:GraphAnswer['resources'] = {
            param($call)
            $sub = $call.Subscription[0]
            if ($call.SkipToken) { [pscustomobject]@{ Data = @([pscustomobject]@{ id = "/subscriptions/$sub/b"; name = 'b'; type = 't'; properties = $null }); SkipToken = $null } }
            else { [pscustomobject]@{ Data = @([pscustomobject]@{ id = "/subscriptions/$sub/a"; name = 'a'; type = 't'; properties = $null }); SkipToken = "fictional-token-$sub" } }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -SubscriptionBatchSize 1 -PageSize 1
        $inv.resources.Count | Should -Be 4
        $inv.collectedWith.pages | Should -Be 4
        @($script:GraphCalls | Where-Object { $_.SkipToken -eq "fictional-token-$($script:Sub1)" }).Count | Should -Be 1
        @($script:GraphCalls | Where-Object { $_.SkipToken -eq "fictional-token-$($script:Sub1)" })[0].Subscription | Should -Be @($script:Sub1)
        @($script:GraphCalls | Where-Object { $_.First -ne 1 }).Count | Should -Be 0
    }

    It 'reads a management group through -ManagementGroup and records it' {
        $script:GraphAnswer['resourcecontainers'] = Get-FixtureRow 'containers-management-group.json'
        $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Containers
        $inv.scope.managementGroup | Should -Be '/providers/Microsoft.Management/managementGroups/mg-atlas-platform'
        $inv.scope.subscriptions.Count | Should -Be 2
        @($inv.scope.subscriptions | ForEach-Object { $_.name }) | Should -Be @('Atlas Fictional Production', 'Atlas Fictional Shared')
        $inv.scope.Contains('subscriptionId') | Should -BeFalse
        $inv.resources.Count | Should -Be 3
        foreach ($call in $script:GraphCalls) {
            $call.ManagementGroup | Should -Be @('mg-atlas-platform')
            $call.Subscription.Count | Should -Be 0
            $call.Query | Should -Not -Match 'subscriptionId =~'
        }
    }

    It 'lists the subscriptions of a management group from the resources when containers are not read' {
        $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform'
        @($inv.scope.subscriptions | ForEach-Object { $_.id }) | Should -Be @($script:Sub0, $script:Sub1)
        $inv.scope.subscriptions[0].name | Should -BeNullOrEmpty
    }

    It 'records the tag filter and sends it in the query' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag 'env=prod', 'owner='
        $inv.scope.tags['env'] | Should -Be 'prod'
        $inv.scope.tags['owner'] | Should -Be ''
        $script:GraphCalls[0].Query | Should -Match ([regex]::Escape("tags['env'] =~ 'prod'"))
        $script:GraphCalls[0].Query | Should -Match ([regex]::Escape("isnotnull(tags['owner'])"))
        ($inv | ConvertTo-Json -Depth 20 | ConvertFrom-Json).scope.tags.env | Should -Be 'prod'
    }

    It 'never sends a tag that could alter the query' {
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag "env=prod' or 1==1" } | Should -Throw '*not allowed*'
        $script:GraphCalls.Count | Should -Be 0
    }

    It 'rejects a selection that is missing or contradicts itself' {
        { Get-SpartanAtlasAzureInventory } | Should -Throw '*give -SubscriptionId or -ManagementGroupId*'
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ManagementGroupId 'mg-atlas-platform' } | Should -Throw '*not both*'
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -ResourceGroupName 'rg-atlas-demo' } | Should -Throw '*only together with the one subscription*'
        { Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -ResourceGroupName 'rg-atlas-demo' } | Should -Throw '*only together with the one subscription*'
        $script:GraphCalls.Count | Should -Be 0
    }

    It 'says which sections were read and marks the rest as not requested' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
        $inv.sections.resources.status | Should -Be 'ok'
        $inv.sections.resources.count | Should -Be 2
        foreach ($name in 'containers', 'advisor', 'policy', 'security', 'roleAssignments') { $inv.sections[$name].status | Should -Be 'not-requested' }
        $inv.Contains('containers') | Should -BeFalse
        $inv.Contains('governance') | Should -BeFalse
        $script:GraphAnswer['resources'] = @()
        (Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -WarningAction SilentlyContinue).sections.resources.status | Should -Be 'empty'
    }

    It 'explains an error for several subscriptions without naming one' {
        $script:GraphAnswer['resources'] = (Read-Fixture 'arg-error-forbidden.json').message
        $err = $null
        try { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 } catch { $err = $_ }
        $err.FullyQualifiedErrorId | Should -Match 'SpartanAtlas.Discovery.permission'
        $err.Exception.Message | Should -Match 'denied read access to 2 subscriptions'
        $err.Exception.Message | Should -Not -Match 'example.invalid'
    }
}

Describe 'Throttling' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Set-FakeGraphFixture
        $script:Throttled = (Read-Fixture 'arg-error-throttled.json').message
        $script:Failures = 0
    }

    It 'waits and tries again, with a longer wait each time, then carries on' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if ($script:Failures -lt 2) { $script:Failures++; throw $script:Throttled }
            [pscustomobject]@{ Data = Get-FixtureRow 'resources-sub-0.json'; SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
        $inv.resources.Count | Should -Be 2
        $inv.collectedWith.pages | Should -Be 1
        $script:GraphCalls.Count | Should -Be 3
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 2 -Exactly
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 5 }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 15 }
    }

    It 'retries the page that was throttled, with its skip token' {
        $script:GraphAnswer['resources'] = {
            param($call)
            if (-not $call.SkipToken) { return [pscustomobject]@{ Data = @([pscustomobject]@{ id = '/a'; name = 'a'; type = 't'; properties = $null }); SkipToken = 'fictional-token-2' } }
            if ($script:Failures -lt 1) { $script:Failures++; throw $script:Throttled }
            [pscustomobject]@{ Data = @([pscustomobject]@{ id = '/b'; name = 'b'; type = 't'; properties = $null }); SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0
        @($inv.resources | ForEach-Object { $_.name }) | Should -Be @('a', 'b')
        @($script:GraphCalls | Where-Object { $_.SkipToken -eq 'fictional-token-2' }).Count | Should -Be 2
    }

    It 'gives up after three retries and says so' {
        $script:GraphAnswer['resources'] = $script:Throttled
        $err = $null
        try { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 } catch { $err = $_ }
        $err.FullyQualifiedErrorId | Should -Match 'SpartanAtlas.Discovery.throttled'
        $script:GraphCalls.Count | Should -Be 4
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 3 -Exactly
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 30 }
    }

    It 'does not retry an error that is not throttling' {
        $script:GraphAnswer['resources'] = (Read-Fixture 'arg-error-forbidden.json').message
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 } | Should -Throw '*denied read access*'
        $script:GraphCalls.Count | Should -Be 1
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 0 -Exactly
    }

    It 'retries a throttled governance read too' {
        $script:GraphAnswer['advisorresources'] = {
            param($call)
            if ($script:Failures -lt 1) { $script:Failures++; throw $script:Throttled }
            [pscustomobject]@{ Data = Get-FixtureRow 'governance-advisor.json'; SkipToken = $null }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.advisor.status | Should -Be 'ok'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly
    }
}

Describe 'Containers' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Set-FakeGraphFixture
    }

    It 'writes subscriptions, resource groups and management groups in the documented shape' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers
        $c = $inv.containers
        @($c.Keys) | Should -Be @('managementGroups', 'subscriptions', 'resourceGroups')
        $c.subscriptions.Count | Should -Be 2
        @($c.subscriptions[0].Keys) | Should -Be @('subscriptionId', 'name', 'state', 'managementGroup')
        $c.subscriptions[0].subscriptionId | Should -Be $script:Sub0
        $c.subscriptions[0].name | Should -Be 'Atlas Fictional Production'
        $c.subscriptions[0].state | Should -Be 'Enabled'
        $c.resourceGroups.Count | Should -Be 3
        @($c.resourceGroups[0].Keys) | Should -Be @('id', 'name', 'subscriptionId', 'location', 'tags')
        $c.resourceGroups[0].id | Should -Be $script:DemoGroup
        $c.resourceGroups[0].location | Should -Be 'westus3'
        $c.resourceGroups[0].tags.env | Should -Be 'demo'
        @($c.managementGroups[0].Keys) | Should -Be @('id', 'name', 'displayName', 'parent')
        $inv.sections.containers.status | Should -Be 'ok'
        $inv.sections.containers.count | Should -Be 8
        $script:GraphCalls[1].Key | Should -Be 'resourcecontainers'
        $script:GraphCalls[1].Subscription | Should -Be @($script:Sub0, $script:Sub1)
    }

    It 'builds the management group chain from the subscriptions, so it needs no management group access' {
        $c = (Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers).containers
        $c.managementGroups.Count | Should -Be 3
        $byName = @{}
        foreach ($g in $c.managementGroups) { $byName[$g.name] = $g }
        $byName['mg-atlas-prod'].id | Should -Be "$($script:GroupPrefix)mg-atlas-prod"
        $byName['mg-atlas-prod'].displayName | Should -Be 'Atlas Production'
        $byName['mg-atlas-prod'].parent | Should -Be "$($script:GroupPrefix)mg-atlas-platform"
        $byName['mg-atlas-platform'].parent | Should -Be "$($script:GroupPrefix)$($script:RootGroup)"
        $byName[$script:RootGroup].displayName | Should -Be 'Tenant Root Group'
        $byName[$script:RootGroup].parent | Should -BeNullOrEmpty
        $c.subscriptions[0].managementGroup | Should -Be "$($script:GroupPrefix)mg-atlas-prod"
        $c.subscriptions[1].managementGroup | Should -Be "$($script:GroupPrefix)mg-atlas-platform"
        # Every parent that is named exists in the list.
        foreach ($g in $c.managementGroups) { if ($g.parent) { @($c.managementGroups | Where-Object id -EQ $g.parent).Count | Should -Be 1 } }
    }

    It 'merges management group rows with the chains without repeating a group' {
        $script:GraphAnswer['resourcecontainers'] = Get-FixtureRow 'containers-management-group.json'
        $c = (Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Containers).containers
        $c.managementGroups.Count | Should -Be 3
        @($c.managementGroups | Where-Object name -EQ 'mg-atlas-prod')[0].parent | Should -Be "$($script:GroupPrefix)mg-atlas-platform"
        @($c.managementGroups | Where-Object name -EQ 'mg-atlas-platform')[0].displayName | Should -Be 'Atlas Platform'
    }

    It 'leaves the parent group empty for a subscription with no chain' {
        $script:GraphAnswer['resourcecontainers'] = @([pscustomobject]@{ id = "/subscriptions/$($script:Sub0)"; name = 'Atlas Fictional Production'; type = 'microsoft.resources/subscriptions'; subscriptionId = $script:Sub0; properties = [pscustomobject]@{ state = 'Enabled' } })
        $c = (Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers).containers
        $c.subscriptions[0].managementGroup | Should -BeNullOrEmpty
        $c.managementGroups.Count | Should -Be 0
        $c.resourceGroups.Count | Should -Be 0
    }

    It 'writes an empty tag set for a resource group without tags, and arrays even for one item' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers
        $empty = @($inv.containers.resourceGroups | Where-Object { $_.name -eq 'rg-atlas-empty' })[0]
        ($empty | ConvertTo-Json -Compress) | Should -Match '"tags":\{\}' -Because 'tags is an object, never null'
        $one = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Containers | ConvertTo-Json -Depth 30
        $one | Should -Match '"resourceGroups":\s*\['
        $one | Should -Match '"subscriptions":\s*\['
    }

    It 'keeps only the selected resource group when discovery is narrowed to one' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'RG-Atlas-Demo' -Containers
        $inv.containers.resourceGroups.Count | Should -Be 1
        $inv.containers.resourceGroups[0].name | Should -Be 'rg-atlas-demo'
        $inv.containers.subscriptions.Count | Should -Be 2 -Because 'the fake graph returns both; Azure returns only the one in scope'
        $script:GraphCalls[1].Query | Should -Match "name =~ 'RG-Atlas-Demo'"
    }

    It 'fills in the subscription name from the containers when it was not given' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers
        $inv.scope.subscriptionName | Should -Be 'Atlas Fictional Production'
        $inv.scope.subscriptions[0].name | Should -Be 'Atlas Fictional Production'
        $inv.scope.subscriptions.Count | Should -Be 1 -Because 'a subscription that was not selected is never added to the scope'
    }

    It 'notes a refused container read and still returns the resources' {
        $script:GraphAnswer['resourcecontainers'] = (Read-Fixture 'arg-error-forbidden.json').message
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance
        $inv.resources.Count | Should -Be 2
        $inv.Contains('containers') | Should -BeFalse
        $inv.sections.containers.status | Should -Be 'denied'
        $inv.sections.containers.message | Should -Match 'Reader'
        $inv.sections.containers.message | Should -Not -Match 'example.invalid|11111111'
        $inv.sections.advisor.status | Should -Be 'ok'
    }

    It 'reports an empty container read' {
        $script:GraphAnswer['resourcecontainers'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers
        $inv.sections.containers.status | Should -Be 'empty'
        $inv.containers.subscriptions.Count | Should -Be 0
    }
}
