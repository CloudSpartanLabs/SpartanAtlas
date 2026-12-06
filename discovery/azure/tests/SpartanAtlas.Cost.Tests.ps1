#Requires -Version 7.4
# Pester tests for -Cost: actual cost per resource and service from the Cost
# Management query API, read through Invoke-AzRestMethod. No Azure access is used:
# every answer comes from the fictional fixtures.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Res0 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo01"
    $script:Res1 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo02"
    $script:CostPath0 = "/subscriptions/$($script:Sub0)/providers/Microsoft.CostManagement/query?api-version=2026-06-01"
    $script:CostPath1 = "/subscriptions/$($script:Sub1)/providers/Microsoft.CostManagement/query?api-version=2026-06-01"

    # Answers cost queries from the fixtures: two pages for subscription 0, one for subscription 1.
    function script:Get-CostFixtureAnswer {
        param($call)
        if ($call.Target -match [regex]::Escape($script:Sub1)) { return New-FakeRestResponse -Body (Read-Fixture 'cost-sub-1.json').body }
        if ($call.Target -match 'skiptoken') { return New-FakeRestResponse -Body (Read-Fixture 'cost-page-2.json').body }
        New-FakeRestResponse -Body (Read-Fixture 'cost-page-1.json').body
    }
    function script:New-FixtureError([string] $Name, [hashtable] $Headers = @{}) {
        $fixture = Read-Fixture $Name
        New-FakeRestResponse -Status $fixture.status -Body $fixture.body -Headers $Headers
    }
}

Describe 'Cost' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Set-FakeGraphFixture
        Reset-FakeRest
    }

    Context 'the period' {
        It 'is the last full calendar month by default, in UTC' {
            $p = Get-SpartanAtlasCostPeriod -Now ([datetime]::new(2026, 12, 5, 9, 30, 0, [System.DateTimeKind]::Utc))
            $p.Name | Should -Be 'LastMonth'
            $p.From | Should -Be '2026-11-01'
            $p.To | Should -Be '2026-11-30'
            $p.Timeframe | Should -Be 'TheLastMonth'
        }

        It 'crosses the year and handles February' {
            $january = Get-SpartanAtlasCostPeriod -Name LastMonth -Now ([datetime]::new(2027, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc))
            $january.From | Should -Be '2026-12-01'
            $january.To | Should -Be '2026-12-31'
            $march = Get-SpartanAtlasCostPeriod -Name LastMonth -Now ([datetime]::new(2028, 3, 31, 23, 59, 0, [System.DateTimeKind]::Utc))
            $march.From | Should -Be '2028-02-01'
            $march.To | Should -Be '2028-02-29'
        }

        It 'covers this month so far, or the 30 full days that ended yesterday' {
            $now = [datetime]::new(2026, 12, 5, 9, 30, 0, [System.DateTimeKind]::Utc)
            $m = Get-SpartanAtlasCostPeriod -Name MonthToDate -Now $now
            $m.From | Should -Be '2026-12-01'
            $m.To | Should -Be '2026-12-05'
            $m.Timeframe | Should -Be 'MonthToDate'
            $d = Get-SpartanAtlasCostPeriod -Name Last30Days -Now $now
            $d.From | Should -Be '2026-11-05'
            $d.To | Should -Be '2026-12-04'
            $d.Timeframe | Should -Be 'Custom'
        }

        It 'refuses a period it does not know' {
            { Get-SpartanAtlasCostPeriod -Name 'LastYear' } | Should -Throw
            { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost -CostPeriod 'Forever' } | Should -Throw
        }
    }

    Context 'when it is not asked for' {
        It 'calls nothing but Resource Graph and writes no cost' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Governance
            $inv.Contains('cost') | Should -BeFalse
            $inv.sections.Contains('cost') | Should -BeFalse -Because 'a missing entry means not requested'
            $script:RestCalls.Count | Should -Be 0
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod -Times 0 -Exactly
        }
    }

    Context 'when every subscription can be read' {
        BeforeEach {
            $script:RestAnswer = { param($call) Get-CostFixtureAnswer $call }
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Cost
        }

        It 'asks Cost Management once per subscription and follows the next page' {
            @($script:RestCalls | ForEach-Object { $_.Target }) | Should -Be @(
                $script:CostPath0
                "/subscriptions/$($script:Sub0)/providers/Microsoft.CostManagement/query?api-version=2026-06-01&`$skiptoken=AQAAAA%3D%3D"
                $script:CostPath1
            )
            foreach ($call in $script:RestCalls) {
                $call.Method | Should -Be 'POST'
                $call.Uri | Should -BeNullOrEmpty -Because 'the request goes to Azure Resource Manager by path, never to a host named in an answer'
            }
        }

        It 'sends the documented read-only query: actual cost, no daily split, by resource and service' {
            $body = $script:RestCalls[0].Body
            $body.type | Should -Be 'ActualCost'
            $body.timeframe | Should -Be 'TheLastMonth'
            $body.PSObject.Properties['timePeriod'] | Should -BeNullOrEmpty
            $body.dataset.granularity | Should -Be 'None'
            $body.dataset.aggregation.totalCost.name | Should -Be 'PreTaxCost'
            $body.dataset.aggregation.totalCost.function | Should -Be 'Sum'
            @($body.dataset.grouping | ForEach-Object { "$($_.type):$($_.name)" }) | Should -Be @('Dimension:ResourceId', 'Dimension:ServiceName')
            $script:RestCalls[1].Payload | Should -Be $script:RestCalls[0].Payload -Because 'the next page is asked with the same query'
        }

        It 'writes the documented shape' {
            $c = $script:Inv.cost
            @($c.Keys) | Should -Be @('kind', 'period', 'subscriptions', 'resources')
            $c.kind | Should -Be 'actual'
            @($c.period.Keys) | Should -Be @('name', 'from', 'to')
            $c.period.name | Should -Be 'LastMonth'
            $c.period.from | Should -Match '^\d{4}-\d{2}-01$'
            $c.period.to | Should -Match '^\d{4}-\d{2}-(28|29|30|31)$'
            @($c.subscriptions[0].Keys) | Should -Be @('subscriptionId', 'scope', 'currency', 'total')
            $c.subscriptions[0].scope | Should -Be 'subscription'
            @($c.resources[0].Keys) | Should -Be @('id', 'subscriptionId', 'service', 'cost', 'currency')
            @($script:Inv.Keys)[-2] | Should -Be 'cost'
            @($script:Inv.Keys)[-1] | Should -Be 'sections'
        }

        It 'keeps one row per resource and service, with the ID as Azure returned it' {
            $r = $script:Inv.cost.resources
            $r.Count | Should -Be 5
            $first = @($r | Where-Object { $_.id -ieq $script:Res0 })
            $first.Count | Should -Be 2
            @($first | ForEach-Object { $_.service }) | Should -Be @('Bandwidth', 'Storage')
            $first[1].id | Should -BeExactly $script:Res0.ToLowerInvariant()
            $first[1].cost | Should -Be 12.3457 -Because 'amounts are rounded to four decimals'
            $first[1].currency | Should -Be 'USD'
            $first[1].subscriptionId | Should -Be $script:Sub0
            ($r | Where-Object { $_.subscriptionId -eq $script:Sub1 }).currency | Should -Be 'EUR'
            ($r | Where-Object { $_.subscriptionId -eq $script:Sub1 }).cost | Should -Be 7.25
            @($r | Where-Object { -not $_.id }).Count | Should -Be 0
        }

        It 'totals each subscription from every row Azure returned, per currency' {
            $s = $script:Inv.cost.subscriptions
            $s.Count | Should -Be 2
            $s[0].subscriptionId | Should -Be $script:Sub0
            $s[0].currency | Should -Be 'USD'
            $s[0].total | Should -Be 156.0457 -Because '12.345678 + 0.5 + 3.2 + 40 + 100.00001, rounded'
            $s[1].subscriptionId | Should -Be $script:Sub1
            $s[1].currency | Should -Be 'EUR'
            $s[1].total | Should -Be 7.25
        }

        It 'reports the section as read and says what is not listed' {
            $section = $script:Inv.sections.cost
            $section.status | Should -Be 'ok'
            $section.count | Should -Be 5
            $section.message | Should -Match '1 rows have no resource ID'
            @($script:Inv.sections.Keys)[-1] | Should -Be 'cost'
        }

        It 'writes an inventory the SpartanAtlas renderer accepts' {
            $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
            try {
                $script:Inv | Export-SpartanAtlasAzureInventory -Path $out | Out-Null
                $round = Get-Content -Raw $out | ConvertFrom-Json
                $round.cost.resources.Count | Should -Be 5
                $round.cost.subscriptions[0].total | Should -Be 156.0457
                (Get-Content -Raw $out) | Should -Match '"total": 156\.0457'
                $node = Get-Command node -ErrorAction SilentlyContinue
                if ($node) {
                    $cli = Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs'
                    & $node.Source $cli graph $out | Out-Null
                    $LASTEXITCODE | Should -Be 0
                }
            }
            finally { Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue }
        }
    }

    Context 'other periods' {
        It 'sends the dates only for a period Cost Management has no name for' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body (Read-Fixture 'cost-sub-1.json').body }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostPeriod Last30Days
            $body = $script:RestCalls[0].Body
            $body.timeframe | Should -Be 'Custom'
            $script:RestCalls[0].Payload | Should -Match ('"from":"' + [regex]::Escape($inv.cost.period.from) + 'T00:00:00\+00:00"')
            $script:RestCalls[0].Payload | Should -Match ('"to":"' + [regex]::Escape($inv.cost.period.to) + 'T23:59:59\+00:00"')
            $inv.cost.period.name | Should -Be 'Last30Days'
            (([datetime]$inv.cost.period.to) - ([datetime]$inv.cost.period.from)).Days | Should -Be 29

            Reset-FakeRest
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body (Read-Fixture 'cost-sub-1.json').body }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostPeriod MonthToDate
            $script:RestCalls[0].Body.timeframe | Should -Be 'MonthToDate'
            $inv.cost.period.name | Should -Be 'MonthToDate'
        }
    }

    Context 'when nothing was spent' {
        It 'says so without inventing a zero' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body (Read-Fixture 'cost-empty.json').body }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $inv.sections.cost.status | Should -Be 'empty'
            $inv.sections.cost.Contains('count') | Should -BeFalse
            $inv.cost.subscriptions.Count | Should -Be 0
            $inv.cost.resources.Count | Should -Be 0
            $inv.sections.cost.message | Should -Match 'had no cost in the period'
        }

        It 'accepts an answer without content' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 204 }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $inv.sections.cost.status | Should -Be 'empty'
        }
    }

    Context 'throttling' {
        It 'waits the time Cost Management asks for, then carries on' {
            $script:Throttle = 2
            $script:RestAnswer = {
                param($call)
                if ($script:Throttle -gt 0) {
                    $script:Throttle--
                    return New-FixtureError 'cost-error-throttled.json' @{ 'x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after' = '7'; 'x-ms-ratelimit-microsoft.costmanagement-entity-retry-after' = '11' }
                }
                Get-CostFixtureAnswer $call
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
            $inv.sections.cost.status | Should -Be 'ok'
            $inv.cost.resources.Count | Should -Be 1
            $script:RestCalls.Count | Should -Be 3
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 2 -Exactly -ParameterFilter { $Seconds -eq 11 }
        }

        It 'reads Retry-After, and falls back to 5, 15 and 30 seconds when no header says' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                $h = [System.Net.Http.HttpResponseMessage]::new().Headers
                Get-SpartanAtlasRetryAfter -Headers $h | Should -BeNullOrEmpty
                [void]$h.TryAddWithoutValidation('Retry-After', '10')
                Get-SpartanAtlasRetryAfter -Headers $h | Should -Be 10
                Get-SpartanAtlasRetryAfter -Headers @{ 'retry-after' = '2.2'; 'x-ms-request-id' = '99' } | Should -Be 3
                Get-SpartanAtlasRetryAfter -Headers @{ 'Retry-After' = 'Wed, 21 Oct 2026 07:28:00 GMT' } | Should -BeNullOrEmpty
            }
            $script:RestAnswer = { param($call) New-FixtureError 'cost-error-throttled.json' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 5 }
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 15 }
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 1 -Exactly -ParameterFilter { $Seconds -eq 30 }
            $inv.sections.cost.status | Should -Be 'error'
        }

        It 'gives up after three retries and does not ask the other subscriptions' {
            $script:RestAnswer = { param($call) New-FixtureError 'cost-error-throttled.json' @{ 'x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after' = '3' } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost
            $script:RestCalls.Count | Should -Be 4 -Because 'one request and three retries, for the first subscription only'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 3 -Exactly
            $inv.Contains('cost') | Should -BeFalse
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'read for 0 of 2 subscriptions'
            $inv.sections.cost.message | Should -Match 'kept throttling'
            $inv.sections.cost.message | Should -Match '1 not asked after the throttling'
            $inv.resources.Count | Should -Be 3 -Because 'the resources already read are kept'
        }

        It 'does not wait at all when asked to wait longer than a minute' {
            $script:RestAnswer = { param($call) New-FixtureError 'cost-error-throttled.json' @{ 'x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after' = '3400' } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $script:RestCalls.Count | Should -Be 1
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 0 -Exactly
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'asked to wait 3400 seconds'
        }
    }

    Context 'when Azure refuses or does not offer cost' {
        It 'reports a refusal as denied, names the role, and repeats no account detail' {
            $script:RestAnswer = { param($call) New-FixtureError 'cost-error-forbidden.json' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $inv.Contains('cost') | Should -BeFalse
            $inv.sections.cost.status | Should -Be 'denied'
            $inv.sections.cost.message | Should -Match 'Cost Management Reader'
            $text = $inv | ConvertTo-Json -Depth 30
            $text | Should -Not -Match 'example\.invalid'
            $script:RestCalls.Count | Should -Be 1 -Because 'a refusal is not retried'
        }

        It 'reports an unsupported offer as unavailable, in plain words' {
            $script:RestAnswer = { param($call) New-FixtureError 'cost-error-unsupported.json' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
            $inv.Contains('cost') | Should -BeFalse
            $inv.sections.cost.status | Should -Be 'unavailable'
            $inv.sections.cost.message | Should -Match 'does not offer cost for this type of subscription'
            $inv.sections.cost.message | Should -Not -Match $script:Sub1 -Because 'IDs in Azure error text are removed'
        }

        It 'maps the documented error codes' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                $case = { param($status, $code, $kind = 'other') Get-SpartanAtlasCostFailure -Result ([pscustomobject]@{ Status = $status; Kind = $kind; Code = $code; Detail = "Fictional message.`nCode: $code"; RetryAfter = $null }) }
                (& $case 400 'DisallowedOperation').Status | Should -Be 'unavailable'
                (& $case 400 'IndirectCostDisabled').Status | Should -Be 'unavailable'
                (& $case 404 'SubscriptionNotFound').Status | Should -Be 'unavailable'
                (& $case 401 'AccountCostDisabled' 'permission').Status | Should -Be 'denied'
                (& $case 401 'AccountCostDisabled' 'permission').Message | Should -Match 'view charges'
                (& $case 401 'RBACAccessDenied' 'permission').Status | Should -Be 'denied'
                (& $case 400 'BadRequest').Status | Should -Be 'error'
                (& $case 500 'InternalServerError').Status | Should -Be 'error'
            }
        }

        It 'reports a session that cannot make the request, without stopping discovery' {
            $script:RestAnswer = { param($call) throw 'Run Connect-AzAccount to login.' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'npm run signin'
            $inv.resources.Count | Should -Be 2
        }
    }

    Context 'when one of two subscriptions cannot be read' {
        BeforeEach {
            $script:RestAnswer = {
                param($call)
                if ($call.Target -match [regex]::Escape($script:Sub0)) { return New-FixtureError 'cost-error-forbidden.json' }
                Get-CostFixtureAnswer $call
            }
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost
        }

        It 'keeps the subscription that was read' {
            $script:Inv.cost.subscriptions.Count | Should -Be 1
            $script:Inv.cost.subscriptions[0].subscriptionId | Should -Be $script:Sub1
            $script:Inv.cost.resources.Count | Should -Be 1
            @($script:RestCalls | ForEach-Object { $_.Target }) | Should -Be @($script:CostPath0, $script:CostPath1)
        }

        It 'says honestly that the cost is partial' {
            $section = $script:Inv.sections.cost
            $section.status | Should -Be 'denied' -Because 'the section is not reported as fully read'
            $section.count | Should -Be 1
            $section.message | Should -Match 'Cost was read for 1 of 2 subscriptions'
            $section.message | Should -Match '1 denied'
        }

        It 'drops a subscription whose second page fails instead of keeping part of it' {
            Reset-FakeRest
            $script:RestAnswer = {
                param($call)
                if ($call.Target -match 'skiptoken') { return New-FakeRestResponse -Status 500 -Body @{ error = @{ code = 'InternalServerError'; message = 'Fictional failure.' } } }
                Get-CostFixtureAnswer $call
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost
            @($inv.cost.subscriptions | ForEach-Object { $_.subscriptionId }) | Should -Be @($script:Sub1)
            @($inv.cost.resources | Where-Object { $_.subscriptionId -eq $script:Sub0 }).Count | Should -Be 0
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'Reading cost failed'
        }
    }

    Context 'answers that cannot be trusted' {
        It 'does not follow a next page that is not this subscription''s cost query' -ForEach @(
            @{ Link = 'https://evil.example/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.KeyVault/vaults?api-version=1' }
            @{ Link = 'http://management.azure.com/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.CostManagement/query?api-version=2026-06-01&$skiptoken=x' }
            @{ Link = 'https://management.azure.com/subscriptions/11111111-1111-1111-1111-111111111111/providers/Microsoft.CostManagement/query?api-version=2026-06-01&$skiptoken=x' }
        ) {
            $script:BadLink = $Link
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'cost-page-1.json').body
                $body.properties.nextLink = $script:BadLink
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $script:RestCalls.Count | Should -Be 1
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'next page'
            $inv.Contains('cost') | Should -BeFalse
        }

        It 'stops when the same next page comes back again' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body (Read-Fixture 'cost-page-1.json').body }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost
            $script:RestCalls.Count | Should -Be 2
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'same next page twice'
        }

        It 'never turns a cost that is not a number into a number' {
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'cost-sub-1.json').body
                $body.properties.rows[0][0] = $null
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
            $inv.Contains('cost') | Should -BeFalse
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'not a number'
        }

        It 'reports columns it does not recognize' {
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'cost-sub-1.json').body
                $body.properties.columns[1].name = 'SomethingElse'
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
            $inv.sections.cost.status | Should -Be 'error'
            $inv.sections.cost.message | Should -Match 'columns SpartanAtlas does not recognize'
        }
    }

    Context 'narrowed discovery' {
        BeforeEach { $script:RestAnswer = { param($call) Get-CostFixtureAnswer $call } }

        # Changed on the Chief Architect's decision of 5 December 2026: with one resource group, cost is
        # asked at the resource group scope (least privilege) and every total is marked as the group's.
        It 'reads the cost of one resource group at the resource group scope, and marks the totals as those of the group' {
            $script:RestAnswer = {
                param($call)
                if (-not $call.Body.dataset.PSObject.Properties['grouping']) { return New-FakeRestResponse -Body @{ properties = @{ nextLink = $null; columns = @(@{ name = 'PreTaxCost'; type = 'Number' }, @{ name = 'Currency'; type = 'String' }); rows = @(, @(100.5, 'USD')) } } }
                if ($call.Target -match 'skiptoken') { return New-FakeRestResponse -Body (Read-Fixture 'cost-page-2.json').body }
                # The next page of a resource group query stays in the resource group.
                $body = (Read-Fixture 'cost-page-1.json').body
                $body.properties.nextLink = "https://management.azure.com/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-demo/providers/Microsoft.CostManagement/query?api-version=2026-06-01&`$skiptoken=abc"
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Cost -CostHistoryMonths 1
            $groupPath = "/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-demo/providers/Microsoft.CostManagement/query?api-version=2026-06-01"
            $script:RestCalls.Count | Should -Be 3 -Because 'two pages of rows and one monthly total'
            foreach ($call in $script:RestCalls) { $call.Path | Should -BeLike "/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-demo/providers/Microsoft.CostManagement/query`?api-version=2026-06-01*" -Because 'nothing is asked at the subscription scope' }
            $script:RestCalls[0].Path | Should -Be $groupPath
            $inv.cost.resources.Count | Should -Be 3
            @($inv.cost.resources | Where-Object { $_.id -notmatch '/resourcegroups/rg-atlas-demo/' }).Count | Should -Be 0
            @($inv.cost.subscriptions[0].Keys) | Should -Be @('subscriptionId', 'scope', 'resourceGroup', 'currency', 'total')
            $inv.cost.subscriptions[0].scope | Should -Be 'resourceGroup'
            $inv.cost.subscriptions[0].resourceGroup | Should -Be 'rg-atlas-demo'
            $inv.cost.history[0].scope | Should -Be 'resourceGroup'
            $inv.cost.history[0].resourceGroup | Should -Be 'rg-atlas-demo'
            $inv.sections.cost.status | Should -Be 'ok'
            $inv.sections.cost.count | Should -Be 3
            $inv.sections.cost.message | Should -Match "read at the scope of resource group 'rg-atlas-demo': each total is the total of that resource group, not of the subscription"
            $inv.sections.cost.message | Should -Not -Match 'whole subscription'
        }

        It 'follows the next page of a resource group only within that resource group' {
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'cost-sub-1.json').body
                $body.properties | Add-Member -Force -NotePropertyName nextLink -NotePropertyValue "https://management.azure.com/subscriptions/$($script:Sub0)/providers/Microsoft.CostManagement/query?api-version=2026-06-01&`$skiptoken=abc"
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Cost
            $script:RestCalls.Count | Should -Be 1 -Because 'a link that leaves the resource group scope is not followed'
            $inv.sections.cost.status | Should -Be 'error'
            $inv.Contains('cost') | Should -BeFalse
        }

        It 'keeps only the cost of the tagged resources that were read, and says so' {
            $script:GraphAnswer['resources'] = , @((Get-FixtureRow 'resources-sub-0.json') | Where-Object { $_.id -match 'statlasdemo01$' })
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag 'env=prod' -Cost
            $inv.resources.Count | Should -Be 1
            @($inv.cost.resources | ForEach-Object { $_.service }) | Should -Be @('Bandwidth', 'Storage')
            @($inv.cost.resources | Where-Object { $_.id -ine $script:Res0 }).Count | Should -Be 0
            $inv.sections.cost.count | Should -Be 2
            $inv.sections.cost.message | Should -Match 'narrowed to tagged resources'
            $inv.sections.cost.message | Should -Match '2 other rows left out'
        }

        It 'matches a cost row for a child of a resource that was read' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                $set = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
                [void]$set.Add('/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-atlas-demo/providers/Microsoft.Sql/servers/sql-atlas')
                Test-SpartanAtlasIdInSet -Id '/subscriptions/00000000-0000-0000-0000-000000000000/resourcegroups/rg-atlas-demo/providers/microsoft.sql/servers/sql-atlas/databases/db1' -Set $set | Should -BeTrue
                Test-SpartanAtlasIdInSet -Id '/subscriptions/00000000-0000-0000-0000-000000000000/resourcegroups/rg-atlas-demo/providers/microsoft.sql/servers/sql-atlas-2' -Set $set | Should -BeFalse
                Test-SpartanAtlasIdInSet -Id '' -Set $set | Should -BeFalse
            }
        }

        It 'reads cost for every subscription found under a management group' {
            $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Containers -Cost
            @($script:RestCalls | ForEach-Object { $_.Path } | Where-Object { $_ -notmatch 'skiptoken' }) | Should -Be @($script:CostPath0, $script:CostPath1)
            $inv.cost.subscriptions.Count | Should -Be 2
        }
    }
}

Describe 'Cost type and monthly history' {
    BeforeAll {
        # A total without grouping: a cost and a currency, as Cost Management returns for a query with no group-by.
        function script:New-TotalAnswer {
            param([object[]] $Row = @(, @(100.5, 'USD')))
            New-FakeRestResponse -Body @{ properties = @{ nextLink = $null; columns = @(@{ name = 'PreTaxCost'; type = 'Number' }, @{ name = 'Currency'; type = 'String' }); rows = $Row } }
        }
        function script:Test-TotalQuery($call) { -not $call.Body.dataset.PSObject.Properties['grouping'] }
    }
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Set-FakeGraphFixture
        Reset-FakeRest
    }

    It 'asks for amortized cost only with -CostType Amortized, and records which kind it read' {
        $script:RestAnswer = { param($call) Get-CostFixtureAnswer $call }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostType Amortized
        $script:RestCalls[0].Body.type | Should -Be 'AmortizedCost'
        $inv.cost.kind | Should -Be 'amortized'
        Reset-FakeRest
        $script:RestAnswer = { param($call) Get-CostFixtureAnswer $call }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
        $script:RestCalls[0].Body.type | Should -Be 'ActualCost'
        $inv.cost.kind | Should -Be 'actual'
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostType 'Forecast' } | Should -Throw
    }

    It 'lists the full calendar months before the current one, oldest first' {
        $months = @(Get-SpartanAtlasCostHistoryMonth -Months 3 -Now ([datetime]::new(2027, 2, 14, 8, 0, 0, [System.DateTimeKind]::Utc)))
        @($months | ForEach-Object { "$($_.From)..$($_.To)" }) | Should -Be @('2026-11-01..2026-11-30', '2026-12-01..2026-12-31', '2027-01-01..2027-01-31')
        @(Get-SpartanAtlasCostHistoryMonth -Months 0).Count | Should -Be 0
        @(Get-SpartanAtlasCostHistoryMonth -Months 12).Count | Should -Be 12
        { Get-SpartanAtlasCostHistoryMonth -Months 13 } | Should -Throw
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostHistoryMonths 13 } | Should -Throw
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost -CostHistoryMonths -1 } | Should -Throw
    }

    It 'reads no history unless asked' {
        $script:RestAnswer = { param($call) Get-CostFixtureAnswer $call }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub1 -Cost
        $script:RestCalls.Count | Should -Be 1
        $inv.cost.Contains('history') | Should -BeFalse
        $inv.sections.Contains('costHistory') | Should -BeFalse
    }

    Context 'with -CostHistoryMonths 3 for two subscriptions' {
        BeforeEach {
            $script:RestAnswer = {
                param($call)
                if (Test-TotalQuery $call) {
                    if ($call.Target -match [regex]::Escape($script:Sub1) -and $call.Payload -match '-01T00:00:00' -and @($script:RestCalls | Where-Object { (Test-TotalQuery $_) -and $_.Target -match [regex]::Escape($script:Sub1) }).Count -eq 2) { return New-TotalAnswer -Row @() }
                    return New-TotalAnswer -Row @(, @(100.123456, 'USD'))
                }
                Get-CostFixtureAnswer $call
            }
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost -CostType Amortized -CostHistoryMonths 3
            $script:Totals = @($script:RestCalls | Where-Object { Test-TotalQuery $_ })
        }

        It 'asks one total per subscription and month, with no grouping, for exact month dates' {
            $script:Totals.Count | Should -Be 6
            foreach ($call in $script:Totals) {
                $call.Body.type | Should -Be 'AmortizedCost'
                $call.Body.timeframe | Should -Be 'Custom'
                $call.Body.dataset.granularity | Should -Be 'None'
                $call.Body.dataset.aggregation.totalCost.name | Should -Be 'PreTaxCost'
                $call.Payload | Should -Match '"from":"\d{4}-\d{2}-01T00:00:00\+00:00","to":"\d{4}-\d{2}-(28|29|30|31)T23:59:59\+00:00"'
                $call.Path | Should -Match '^/subscriptions/[0-9a-f-]{36}/providers/Microsoft\.CostManagement/query\?api-version=2026-06-01$'
            }
            @($script:Totals[0..2] | Where-Object { $_.Target -match [regex]::Escape($script:Sub0) }).Count | Should -Be 3
        }

        It 'writes one record per subscription, month and currency, and none for a month without cost' {
            $h = $script:Inv.cost.history
            $h.Count | Should -Be 5
            @($h[0].Keys) | Should -Be @('from', 'to', 'subscriptionId', 'scope', 'currency', 'total')
        $h[0].scope | Should -Be 'subscription'
            $h[0].total | Should -Be 100.1235
            $h[0].currency | Should -Be 'USD'
            $h[0].from | Should -Match '^\d{4}-\d{2}-01$'
            @($h | ForEach-Object { $_.from }) | Should -Be @($h | ForEach-Object { $_.from } | Sort-Object) -Because 'oldest month first'
            @($h | Where-Object { $_.subscriptionId -eq $script:Sub1 }).Count | Should -Be 2
            @($script:Inv.cost.Keys) | Should -Be @('kind', 'period', 'subscriptions', 'resources', 'history')
            $script:Inv.sections.costHistory.status | Should -Be 'ok'
            $script:Inv.sections.costHistory.count | Should -Be 5
            $script:Inv.sections.costHistory.message | Should -Match '1 subscription months had no cost'
        }
    }

    It 'keeps the months already read when a subscription fails, and does not ask its other months' {
        $script:RestAnswer = {
            param($call)
            if (Test-TotalQuery $call) {
                if ($call.Target -match [regex]::Escape($script:Sub1)) { return New-FixtureError 'cost-error-forbidden.json' }
                return New-TotalAnswer
            }
            Get-CostFixtureAnswer $call
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost -CostHistoryMonths 2
        @($script:RestCalls | Where-Object { Test-TotalQuery $_ }).Count | Should -Be 3 -Because 'two months for the first subscription, one refused request for the second'
        $inv.cost.history.Count | Should -Be 2
        $inv.sections.costHistory.status | Should -Be 'denied'
        $inv.sections.costHistory.count | Should -Be 2
        $inv.sections.costHistory.message | Should -Match 'read for 2 of 4 subscription months'
        $inv.sections.cost.status | Should -Be 'ok' -Because 'the cost of the period itself was read in full'
    }

    It 'stops asking once Cost Management keeps throttling, with bounded waits' {
        $script:RestAnswer = {
            param($call)
            if (Test-TotalQuery $call) {
                if (@($script:RestCalls | Where-Object { Test-TotalQuery $_ }).Count -gt 2) { return New-FixtureError 'cost-error-throttled.json' @{ 'x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after' = '9' } }
                return New-TotalAnswer
            }
            Get-CostFixtureAnswer $call
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost -CostHistoryMonths 12
        @($script:RestCalls | Where-Object { Test-TotalQuery $_ }).Count | Should -Be 6 -Because 'two answers, then one request with three retries, then nothing more'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 3 -Exactly -ParameterFilter { $Seconds -eq 9 }
        $inv.cost.history.Count | Should -Be 2
        $inv.sections.costHistory.status | Should -Be 'error'
        $inv.sections.costHistory.message | Should -Match 'read for 2 of 24 subscription months'
        $inv.sections.costHistory.message | Should -Match 'Nothing more was asked after the throttling'
        $inv.cost.resources.Count | Should -Be 5 -Because 'the cost already read is kept'
    }

    It 'does not ask for history when the cost itself could not be read' {
        $script:RestAnswer = { param($call) New-FixtureError 'cost-error-forbidden.json' }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Cost -CostHistoryMonths 6
        $script:RestCalls.Count | Should -Be 1
        $inv.Contains('cost') | Should -BeFalse
        $inv.sections.costHistory.status | Should -Be 'unavailable'
    }

    It 'asks history only for the subscriptions whose cost was read' {
        $script:RestAnswer = {
            param($call)
            if ($call.Target -match [regex]::Escape($script:Sub0)) { return New-FixtureError 'cost-error-forbidden.json' }
            if (Test-TotalQuery $call) { return New-TotalAnswer -Row @(@(5, 'EUR'), @(1.5, 'USD')) }
            Get-CostFixtureAnswer $call
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Cost -CostHistoryMonths 1
        @($script:RestCalls | Where-Object { Test-TotalQuery $_ } | ForEach-Object { $_.Target }) | Should -Be @($script:CostPath1)
        @($inv.cost.history | ForEach-Object { "$($_.currency) $($_.total)" }) | Should -Be @('EUR 5', 'USD 1.5') -Because 'currencies are never added together'
        $inv.sections.costHistory.status | Should -Be 'ok'
    }
}
