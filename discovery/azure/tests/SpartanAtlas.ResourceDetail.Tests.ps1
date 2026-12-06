#Requires -Version 7.4
# Pester tests for -ResourceDetail: child and instance records from the other Azure
# Resource Graph tables, added to resources. No Azure access is used.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Forbidden = (Read-Fixture 'arg-error-forbidden.json').message
    $script:Tables = 'computeresources', 'dnsresources', 'networkresources', 'recoveryservicesresources', 'appserviceresources', 'kubernetesconfigurationresources', 'desktopvirtualizationresources'
    $script:Vmss = "$($script:DemoGroup)/providers/Microsoft.Compute/virtualMachineScaleSets/vmss-atlas-web"
}

Describe 'Resource detail' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { throw 'resource detail must not use REST' }
        Set-FakeGraphFixture
    }

    It 'is not read unless asked' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance
        $inv.sections.Contains('resourceDetail') | Should -BeFalse
        $inv.resources.Count | Should -Be 2
        foreach ($table in $script:Tables) { @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Not -Contain $table }
    }

    Context 'when every table can be read' {
        BeforeEach { $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceDetail }

        It 'reads each documented table once, with a query that only reads' {
            @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Be (@('resources') + $script:Tables)
            foreach ($call in @($script:GraphCalls | Select-Object -Skip 1)) {
                $call.Query | Should -Match '^[a-z]+\n(\| where type in~ \([a-z0-9\./'', ]+\)\n)?\| order by id asc$'
                $call.Query | Should -Not -Match '(?i)\b(set|delete|update|create|alter|drop|ingest|purge)\b'
                $call.Subscription | Should -Be @($script:Sub0)
            }
            ($script:GraphCalls | Where-Object Key -EQ 'computeresources').Query | Should -Be "computeresources`n| order by id asc"
            ($script:GraphCalls | Where-Object Key -EQ 'desktopvirtualizationresources').Query | Should -Be "desktopvirtualizationresources`n| where type in~ ('microsoft.desktopvirtualization/hostpools/sessionhosts')`n| order by id asc"
            ($script:GraphCalls | Where-Object Key -EQ 'recoveryservicesresources').Query | Should -Not -Match 'backupjobs|alerts|deleted|protectableitems'
            ($script:GraphCalls | Where-Object Key -EQ 'networkresources').Query | Should -Not -Match 'effective|snapshots|goalstates|packetcaptures'
        }

        It 'adds the records to resources in the shape of a resource, in ID order' {
            $script:Inv.resources.Count | Should -Be 15 -Because '2 resources and 13 detail records; the one already in Resources is not added again'
            $ids = @($script:Inv.resources | ForEach-Object { $_.id })
            $sorted = [string[]]$ids.Clone()
            [array]::Sort($sorted, [System.StringComparer]::OrdinalIgnoreCase)
            $ids | Should -Be $sorted
            $instance = $script:Inv.resources | Where-Object { $_.id -eq "$($script:Vmss)/virtualMachines/0" }
            @($instance.Keys) | Should -Be @('id', 'name', 'type', 'location', 'resourceGroup', 'subscriptionId', 'sku', 'zones', 'properties')
            $instance.type | Should -Be 'microsoft.compute/virtualmachinescalesets/virtualmachines'
            $instance.sku.name | Should -Be 'Standard_B2s'
            $instance.properties.networkProfile.networkInterfaces[0].id | Should -Be "$($script:Vmss)/virtualMachines/0/networkInterfaces/nic0"
            $instance.Contains('tenantId') | Should -BeFalse
        }

        It 'keeps the record from Resources when a table returns the same ID' {
            $same = @($script:Inv.resources | Where-Object { $_.id -match '(?i)statlasdemo01$' })
            $same.Count | Should -Be 1
            ($same[0].properties | ConvertTo-Json -Depth 5) | Should -Not -Match 'must not replace'
        }

        It 'takes the resource group and subscription from the ID when the table has no such column' {
            $record = $script:Inv.resources | Where-Object { $_.type -eq 'microsoft.network/privatednszones/a' }
            $record.resourceGroup | Should -Be 'rg-atlas-demo-2'
            $record.subscriptionId | Should -Be $script:Sub0
            $record.location | Should -BeNullOrEmpty
            $record.properties.aRecords[0].ipv4Address | Should -Be '10.0.2.5'
        }

        It 'removes every value that can hold a secret, and says how many' {
            $text = $script:Inv | ConvertTo-Json -Depth 40
            $text | Should -Not -Match 'not-real'
            $config = ($script:Inv.resources | Where-Object { $_.type -eq 'microsoft.web/sites/config' }).properties
            $config.Contains('appSettings') | Should -BeTrue -Because 'the property stays, without its value'
            $config.appSettings | Should -BeNullOrEmpty
            $config.connectionStrings | Should -BeNullOrEmpty
            $config.azureStorageAccounts | Should -BeNullOrEmpty
            $config.publishingUsername | Should -BeNullOrEmpty
            $config.linuxFxVersion | Should -Be 'NODE|22-lts'
            $config.vnetName | Should -Be 'vnet-atlas'
            $config.ipSecurityRestrictions[0].action | Should -Be 'Allow'
            $flux = ($script:Inv.resources | Where-Object { $_.type -eq 'microsoft.kubernetesconfiguration/fluxconfigurations' }).properties
            $flux.configurationProtectedSettings | Should -BeNullOrEmpty
            $flux.gitRepository.httpsUser | Should -BeNullOrEmpty
            $flux.gitRepository.url | Should -Be 'https://git.contoso.example/atlas/gitops'
            $vm = ($script:Inv.resources | Where-Object { $_.id -eq "$($script:Vmss)/virtualMachines/0" }).properties
            $vm.osProfile.adminPassword | Should -BeNullOrEmpty
            $vm.osProfile.adminUsername | Should -Be 'atlasadmin'
            $script:Inv.sections.resourceDetail.message | Should -Match '8 property values that can hold a secret were removed'
        }

        It 'reports one status for the whole and one per table' {
            $section = $script:Inv.sections.resourceDetail
            $section.status | Should -Be 'ok'
            $section.count | Should -Be 13
            @($section.tables.Keys) | Should -Be $script:Tables
            $section.tables.computeresources.status | Should -Be 'ok'
            $section.tables.computeresources.count | Should -Be 3
            $section.tables.dnsresources.count | Should -Be 3
            $script:Inv.sections.resources.count | Should -Be 2 -Because 'the count of the Resources table itself does not change'
            $script:Inv.complete | Should -BeTrue
            @($script:Inv.sections.Keys)[0..1] | Should -Be @('resources', 'containers') -Because 'existing sections keep their place'
        }

        It 'writes an inventory the SpartanAtlas renderer accepts' {
            $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
            try {
                $script:Inv | Export-SpartanAtlasAzureInventory -Path $out | Out-Null
                (Get-Content -Raw $out | ConvertFrom-Json).resources.Count | Should -Be 15
                $node = Get-Command node -ErrorAction SilentlyContinue
                if ($node) {
                    & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $out | Out-Null
                    $LASTEXITCODE | Should -Be 0
                }
            }
            finally { Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue }
        }
    }

    Context 'narrowed discovery' {
        It 'asks only for the resource group when discovery is narrowed to one' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -ResourceDetail
            foreach ($call in @($script:GraphCalls | Where-Object { $_.Key -in $script:Tables })) {
                $call.Query | Should -Match ([regex]::Escape("| where id startswith '/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-demo/'"))
            }
            $inv.sections.resourceDetail.status | Should -Be 'ok'
        }

        It 'keeps only records below a resource that was read when narrowed by tag, type or region' {
            $scaleSet = [pscustomobject]@{ id = $script:Vmss; name = 'vmss-atlas-web'; type = 'microsoft.compute/virtualmachinescalesets'; location = 'westus2'; resourceGroup = 'rg-atlas-demo'; subscriptionId = $script:Sub0; properties = [pscustomobject]@{} }
            $script:GraphAnswer['resources'] = , @($scaleSet)
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag 'env=prod' -ResourceDetail
            @($inv.resources | ForEach-Object { $_.type } | Sort-Object -Unique) | Should -Be @('microsoft.compute/virtualmachinescalesets', 'microsoft.compute/virtualmachinescalesets/virtualmachines', 'microsoft.compute/virtualmachinescalesets/virtualmachines/networkinterfaces')
            $inv.resources.Count | Should -Be 4
            $inv.sections.resourceDetail.count | Should -Be 3
            $inv.sections.resourceDetail.message | Should -Match '11 records are not below a resource that was read and were left out'
            $inv.sections.resourceDetail.tables.dnsresources.status | Should -Be 'empty'
        }

        It 'reads a management group through the management group scope' {
            Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -ResourceDetail | Out-Null
            ($script:GraphCalls | Where-Object Key -EQ 'dnsresources').ManagementGroup | Should -Be @('mg-atlas-platform')
        }
    }

    Context 'when a table cannot be read' {
        It 'keeps the other tables, names the one that failed and marks the inventory incomplete' {
            $script:GraphAnswer['dnsresources'] = $script:Forbidden
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceDetail
            $section = $inv.sections.resourceDetail
            $section.status | Should -Be 'denied'
            $section.count | Should -Be 10
            $section.message | Should -Match '6 of 7 tables were read\. Not read: dnsresources'
            $section.tables.dnsresources.status | Should -Be 'denied'
            $section.tables.dnsresources.message | Should -Match 'Reader'
            $section.tables.computeresources.status | Should -Be 'ok'
            $inv.resources.Count | Should -Be 12
            $inv.complete | Should -BeFalse
            @($inv.incomplete | ForEach-Object { $_.section }) | Should -Be @('resourceDetail')
            ($inv | ConvertTo-Json -Depth 40) | Should -Not -Match 'example\.invalid'
        }

        It 'treats a table Azure does not have here as unavailable, not as a failure' {
            $script:GraphAnswer['desktopvirtualizationresources'] = "InvalidQuery: The table 'desktopvirtualizationresources' does not exist or is not valid."
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceDetail
            $inv.sections.resourceDetail.status | Should -Be 'ok'
            $inv.sections.resourceDetail.tables.desktopvirtualizationresources.status | Should -Be 'unavailable'
            $inv.sections.resourceDetail.message | Should -Match 'Azure does not offer these tables here: desktopvirtualizationresources'
            $inv.complete | Should -BeTrue
        }

        It 'says empty when no table returns anything, and adds nothing' {
            foreach ($table in $script:Tables) { $script:GraphAnswer[$table] = @() }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceDetail
            $inv.sections.resourceDetail.status | Should -Be 'empty'
            $inv.resources.Count | Should -Be 2
        }

        It 'follows the pages of a table and retries when throttled' {
            $script:Tries = 0
            $script:GraphAnswer['dnsresources'] = {
                param($call)
                $rows = Get-FixtureRow 'detail-dnsresources.json'
                if (-not $call.SkipToken) { $script:Tries++; if ($script:Tries -eq 1) { throw (Read-Fixture 'arg-error-throttled.json').message }; return [pscustomobject]@{ Data = @($rows[0]); SkipToken = 'next' } }
                [pscustomobject]@{ Data = @($rows[1], $rows[2]); SkipToken = $null }
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceDetail
            $inv.sections.resourceDetail.tables.dnsresources.count | Should -Be 3
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly
        }
    }

    It 'builds a query only from checked parts' {
        InModuleScope SpartanAtlas.AzureDiscovery {
            { New-SpartanAtlasResourceDetailQuery -Table "dnsresources | project id" } | Should -Throw '*not a Resource Graph table name*'
            { New-SpartanAtlasResourceDetailQuery -Table 'dnsresources' -Types "a/b' or 1==1" } | Should -Throw '*not a resource type*'
            { New-SpartanAtlasResourceDetailQuery -Table 'dnsresources' -ScopePrefix "/subscriptions/x/resourceGroups/rg' | take 1" } | Should -Throw '*not allowed*'
            foreach ($entry in $script:ResourceDetailTables) { { New-SpartanAtlasResourceDetailQuery -Table $entry.Table -Types $entry.Types } | Should -Not -Throw }
        }
    }

    # CR-28: the value is removed whatever its type, not only text and numbers.
    It 'removes a secret-named value that is an object or a list' {
        InModuleScope SpartanAtlas.AzureDiscovery {
            $count = 0
            $in = '{"adminPassword":{"value":"fictional-not-real-1"},"sharedKeys":["fictional-not-real-2","fictional-not-real-3"],"connectionString":{"type":"x","value":"Server=a;Password=fictional-not-real-4"},"password":"fictional-not-real-5","list":[{"primaryKey":{"value":"fictional-not-real-6"}}],"disablePasswordAuthentication":true,"normal":"n"}' | ConvertFrom-Json
            $out = Remove-SpartanAtlasDetailSecret -Value $in -Count ([ref] $count)
            $count | Should -Be 5
            ($out | ConvertTo-Json -Depth 9) | Should -Not -Match 'not-real'
            foreach ($name in 'adminPassword', 'sharedKeys', 'connectionString', 'password') { $out.Contains($name) | Should -BeTrue; $out[$name] | Should -BeNullOrEmpty }
            $out.list[0].primaryKey | Should -BeNullOrEmpty
            $out.disablePasswordAuthentication | Should -BeTrue
            $out.normal | Should -Be 'n'
        }
    }

    It 'does not remove a value only because its name mentions a key or a secret store' {
        InModuleScope SpartanAtlas.AzureDiscovery {
            $count = 0
            $in = [pscustomobject]@{ keyVaultUri = 'https://kv-atlas.vault.azure.net'; secretUri = 'https://kv-atlas.vault.azure.net/secrets/db'; keySource = 'Microsoft.Keyvault'; passwordAuthenticationEnabled = $false; disablePasswordAuthentication = $true; secretPermissions = @('get', 'list'); sharedKey = 'x1'; nested = @([pscustomobject]@{ primaryKey = 'x2'; name = 'kept' }); empty = [pscustomobject]@{ password = '' } }
            $out = Remove-SpartanAtlasDetailSecret -Value $in -Count ([ref] $count)
            $count | Should -Be 2
            $out.keyVaultUri | Should -Be 'https://kv-atlas.vault.azure.net'
            $out.secretUri | Should -Match '/secrets/db$'
            $out.keySource | Should -Be 'Microsoft.Keyvault'
            $out.disablePasswordAuthentication | Should -BeTrue
            $out.secretPermissions | Should -Be @('get', 'list')
            $out.sharedKey | Should -BeNullOrEmpty
            $out.nested[0].primaryKey | Should -BeNullOrEmpty
            $out.nested[0].name | Should -Be 'kept'
            $out.empty.password | Should -Be ''
        }
    }
}
