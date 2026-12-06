#Requires -Version 7.4
# Pester tests for -RuntimeDependencies: which targets the applications called, read
# from Application Insights data in Log Analytics. No Azure access is used: the Log
# Analytics query is answered by a mock from fictional fixtures.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:WorkspaceA = 'aaaaaaaa-0000-0000-0000-00000000000a'
    $script:WorkspaceB = 'aaaaaaaa-0000-0000-0000-00000000000b'
    $script:Web = "$($script:DemoGroup)/providers/Microsoft.Insights/components/appi-atlas-web"
    $script:Api = "$($script:DemoGroup)/providers/Microsoft.Insights/components/appi-atlas-api"
    function script:Get-RuntimeAnswer($call) {
        if ($call.Target -match $script:WorkspaceA) { return New-FakeRestResponse -Body (Read-Fixture 'runtime-appdependencies-a.json').body }
        New-FakeRestResponse -Body (Read-Fixture 'runtime-appdependencies-b.json').body
    }
    function script:New-FixtureError([string] $Name) { $f = Read-Fixture $Name; New-FakeRestResponse -Status $f.status -Body $f.body }
}

Describe 'Runtime dependencies' {
    # CR-30: a path is cut off with or without a scheme in front.
    It 'writes a target as a host only: <In>' -ForEach @(
        @{ In = 'host.example/path/secret'; Out = 'host.example' }
        @{ In = 'https://user:pw@host.example:443/path?x=1'; Out = 'host.example:443' }
        @{ In = 'user:pw@host.example/a/b'; Out = 'host.example' }
        @{ In = 'host.example'; Out = 'host.example' }
        @{ In = 'srv | db'; Out = 'srv | db' }
    ) {
        InModuleScope SpartanAtlas.AzureDiscovery -Parameters @{ In = $In; Out = $Out } { ConvertTo-SpartanAtlasDependencyTarget $In | Should -Be $Out }
    }

    BeforeEach {
        $script:Audience = [System.Collections.Generic.List[string]]::new()
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { $script:Audience.Add("$ResourceId".TrimEnd([char]47)); Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Set-FakeGraphFixture
        $script:GraphAnswer['resources'] = Get-FixtureRow 'runtime-resources.json'
        Reset-FakeRest
        $script:RestAnswer = { param($call) Get-RuntimeAnswer $call }
    }

    It 'is not read unless asked' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.Contains('runtime') | Should -BeFalse
        $inv.sections.Contains('runtime') | Should -BeFalse
        $script:RestCalls.Count | Should -Be 0
    }

    Context 'when the workspaces can be read' {
        BeforeEach { $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies }

        It 'asks each workspace once, with a POST to the Log Analytics query address and its own token audience' {
            @($script:RestCalls | ForEach-Object { "$($_.Method) $($_.Uri)" }) | Should -Be @(
                "POST https://api.loganalytics.azure.com/v1/workspaces/$($script:WorkspaceA)/query"
                "POST https://api.loganalytics.azure.com/v1/workspaces/$($script:WorkspaceB)/query"
            )
            @($script:Audience | Select-Object -Unique) | Should -Be @('https://api.loganalytics.io')
            foreach ($call in $script:RestCalls) { $call.Path | Should -BeNullOrEmpty }
        }

        It 'sends one fixed query that asks for counts and names only' {
            $body = $script:RestCalls[0].Body
            @($body.PSObject.Properties.Name) | Should -Be @('query', 'timespan')
            $body.query | Should -Be "AppDependencies`n| where isnotempty(Target)`n| summarize calls = sum(ItemCount) by source = tolower(_ResourceId), target = Target, type = DependencyType`n| top 1000 by calls desc"
            $body.query | Should -Not -Match '\b(Data|Name|Properties|OperationName|UserId|ClientIP|SessionId|ResultCode)\b' -Because 'no URL, SQL text or user detail is asked for'
            $body.query | Should -Not -Match '(?i)\.(set|delete|purge|ingest|create|alter|drop)\b|\bexternaldata\b|\bevaluate\b'
            $body.timespan | Should -Match '^\d{4}-\d\d-\d\dT\d\d:00:00Z/\d{4}-\d\d-\d\dT\d\d:00:00Z$'
            $script:RestCalls[1].Payload | Should -Be $script:RestCalls[0].Payload -Because 'nothing from a workspace is put into the query'
        }

        It 'writes application, target, kind and calls, merged across workspaces' {
            $script:Inv.sections.runtime.status | Should -Be 'ok'
            $script:Inv.sections.runtime.count | Should -Be 5
            $d = $script:Inv.runtime.dependencies
            $d.Count | Should -Be 5
            foreach ($one in $d) { @($one.Keys) | Should -Be @('source', 'target', 'type', 'calls', 'from', 'to') }
            $http = $d | Where-Object { $_.source -eq $script:Web -and $_.target -eq 'api.contoso.example' }
            $http.calls | Should -Be 972 -Because '912 in one workspace and 60 in the other, whatever the letter case of the target'
            $http.type | Should -Be 'HTTP'
            $http.source | Should -BeExactly $script:Web -Because 'the resource ID is written as discovery read it'
            ($d | Where-Object { $_.type -eq 'SQL' }).target | Should -Be 'sql-atlas-demo.database.windows.net | atlasdb'
            ($d | Where-Object { $_.type -eq 'Azure Service Bus' }).source | Should -Be $script:Api
            @($script:Inv.runtime.Keys) | Should -Be @('period', 'dependencies')
            $script:Inv.runtime.period.from | Should -Be $d[0].from
            $script:Inv.runtime.period.to | Should -Be $d[0].to
            ([datetime]$script:Inv.runtime.period.to - [datetime]$script:Inv.runtime.period.from).TotalHours | Should -Be 24
        }

        It 'never keeps a path, a query string or a row without a target' {
            $blob = $script:Inv.runtime.dependencies | Where-Object { $_.type -eq 'Azure blob' }
            $blob.target | Should -Be 'storage.contoso.example'
            ($script:Inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'fictional-signature|blob\.txt|sig='
            @($script:Inv.runtime.dependencies | Where-Object { -not $_.target }).Count | Should -Be 0
        }

        It 'leaves out applications outside what was read, and says so' {
            ($script:Inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'appi-elsewhere|99999999'
            $script:Inv.sections.runtime.message | Should -Match '1 rows belong to applications outside what was read'
        }

        It 'puts runtime before cost and sections, and the renderer accepts the file' {
            $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
            try {
                $script:Inv | Export-SpartanAtlasAzureInventory -Path $out | Out-Null
                (Get-Content -Raw $out | ConvertFrom-Json).runtime.dependencies.Count | Should -Be 5
                @($script:Inv.Keys)[-2] | Should -Be 'runtime'
                $script:Inv.complete | Should -BeTrue
                $node = Get-Command node -ErrorAction SilentlyContinue
                if ($node) {
                    & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $out | Out-Null
                    $LASTEXITCODE | Should -Be 0
                }
            }
            finally { Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue }
        }
    }

    It 'looks back the number of days asked for, up to 30' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies -RuntimeDependencyDays 7
        ([datetime]$inv.runtime.period.to - [datetime]$inv.runtime.period.from).TotalDays | Should -Be 7
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies -RuntimeDependencyDays 31 } | Should -Throw
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies -RuntimeDependencyDays 0 } | Should -Throw
    }

    It 'keeps only the applications of the resource group when narrowed to one' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo-2' -RuntimeDependencies
        $inv.sections.runtime.status | Should -Be 'empty'
        $inv.Contains('runtime') | Should -BeTrue
        $inv.runtime.dependencies.Count | Should -Be 0
        $inv.sections.runtime.message | Should -Match 'not proof that the applications call nothing'
    }

    It 'uses the address of the signed-in cloud when Az knows it' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional'; Environment = [pscustomobject]@{ AzureOperationalInsightsEndpoint = 'https://api.loganalytics.us/v1'; AzureOperationalInsightsEndpointResourceId = 'https://api.loganalytics.us' } } }
        Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies | Out-Null
        $script:RestCalls[0].Uri | Should -Be "https://api.loganalytics.us/v1/workspaces/$($script:WorkspaceA)/query"
        $script:Audience[0] | Should -Be 'https://api.loganalytics.us'

        Reset-FakeRest
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional'; Environment = [pscustomobject]@{ AzureOperationalInsightsEndpoint = 'http://evil.example/v1?x='; AzureOperationalInsightsEndpointResourceId = 'https://api.loganalytics.io' } } }
        Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies | Out-Null
        $script:RestCalls[0].Uri | Should -Be "https://api.loganalytics.azure.com/v1/workspaces/$($script:WorkspaceA)/query" -Because 'an address that is not a plain https host is not used'
    }

    Context 'when something cannot be read' {
        It 'says there is nothing to ask when no workspace was read, and asks nothing' {
            Set-FakeGraphFixture
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'unavailable'
            $inv.sections.runtime.message | Should -Match 'No Log Analytics workspace is among the resources'
            $inv.Contains('runtime') | Should -BeFalse
            $inv.complete | Should -BeTrue
            $script:RestCalls.Count | Should -Be 0
        }

        It 'never asks a workspace whose ID is not a GUID' {
            $rows = Get-FixtureRow 'runtime-resources.json'
            $rows[0].properties.customerId = "x/../../y' | take 1"
            $script:GraphAnswer['resources'] = , $rows
            Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies | Out-Null
            $script:RestCalls.Count | Should -Be 1
            $script:RestCalls[0].Uri | Should -Match "$($script:WorkspaceB)/query$"
        }

        It 'keeps what the other workspace returned when one refuses, and marks the inventory incomplete' {
            $script:RestAnswer = { param($call) if ($call.Target -match $script:WorkspaceB) { return New-FixtureError 'runtime-error-forbidden.json' }; Get-RuntimeAnswer $call }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'denied'
            $inv.sections.runtime.count | Should -Be 4
            $inv.sections.runtime.message | Should -Match 'read for 1 of 2 workspaces\. 1 denied: .*Log Analytics Reader'
            $inv.runtime.dependencies.Count | Should -Be 4
            $inv.complete | Should -BeFalse
            ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid'
        }

        It 'writes no runtime data when every workspace refuses' {
            $script:RestAnswer = { param($call) New-FixtureError 'runtime-error-forbidden.json' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'denied'
            $inv.sections.runtime.Contains('count') | Should -BeFalse
            $inv.Contains('runtime') | Should -BeFalse
            $inv.resources.Count | Should -Be 4 -Because 'the rest of the inventory is still written'
        }

        It 'treats a workspace without Application Insights data as having no calls, not as a failure' {
            $script:RestAnswer = { param($call) New-FixtureError 'runtime-error-no-table.json' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'empty'
            $inv.complete | Should -BeTrue
        }

        It 'accepts an answer without content as no data' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 204 -Body $null }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'empty'
        }

        It 'stops asking after throttling is not lifted, without waiting for ever' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 429 -Body @{ error = @{ code = 'TooManyRequests'; message = 'Too many requests.' } } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'error'
            $inv.sections.runtime.message | Should -Match 'kept throttling'
            $script:RestCalls.Count | Should -Be 4 -Because 'one try and three retries on the first workspace, none on the second'
        }

        It 'marks a partial answer as partial and keeps its rows' {
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'runtime-appdependencies-b.json').body
                if ($call.Target -match $script:WorkspaceB) { $body | Add-Member -NotePropertyName error -NotePropertyValue ([pscustomobject]@{ code = 'PartialError'; message = 'There were some errors when processing your query.' }) }
                $body
                | ForEach-Object { New-FakeRestResponse -Body $_ }
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $inv.sections.runtime.status | Should -Be 'error'
            $inv.sections.runtime.message | Should -Match 'returned only part of the answer'
            $inv.runtime.dependencies.Count | Should -Be 2
            $inv.complete | Should -BeFalse
        }

        It 'asks at most 20 workspaces in one run and says how many were left' {
            $rows = @(0..24 | ForEach-Object { [pscustomobject]@{ id = "$($script:DemoGroup)/providers/Microsoft.OperationalInsights/workspaces/log-$_"; name = "log-$_"; type = 'microsoft.operationalinsights/workspaces'; location = 'westus2'; resourceGroup = 'rg-atlas-demo'; subscriptionId = $script:Sub0; properties = [pscustomobject]@{ customerId = ('bbbbbbbb-0000-0000-0000-0000000000{0:d2}' -f $_) } } })
            $script:GraphAnswer['resources'] = , $rows
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 204 -Body $null }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -RuntimeDependencies
            $script:RestCalls.Count | Should -Be 20
            $inv.sections.runtime.message | Should -Match '5 more workspaces were not asked'
        }
    }

    It 'cuts a target down to a host or server name' -ForEach @(
        @{ In = 'api.contoso.example'; Out = 'api.contoso.example' }
        @{ In = 'https://api.contoso.example:8443/v1/users/42?token=abc'; Out = 'api.contoso.example:8443' }
        @{ In = 'api.contoso.example?key=abc#frag'; Out = 'api.contoso.example' }
        @{ In = 'https://adelev:fictional-pass@db.contoso.example/x'; Out = 'db.contoso.example' }
        @{ In = '  tcp:sql-atlas.database.windows.net,1433 | atlasdb '; Out = 'tcp:sql-atlas.database.windows.net,1433 | atlasdb' }
        @{ In = ''; Out = '' }
    ) {
        InModuleScope SpartanAtlas.AzureDiscovery -Parameters @{ In = $In; Out = $Out } {
            ConvertTo-SpartanAtlasDependencyTarget -Target $In | Should -Be $Out
        }
    }
}
