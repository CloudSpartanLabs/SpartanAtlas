#Requires -Version 7.4
# Pester tests for -GovernanceDetail: policy assignments, the definitions they use,
# exemptions, secure score, Defender for Cloud plans, role definitions and locks.
# No Azure access is used: every answer comes from the fictional fixtures.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Forbidden = (Read-Fixture 'arg-error-forbidden.json').message
    $script:Res1 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo02"
    $script:LockPath0 = "/subscriptions/$($script:Sub0)/providers/Microsoft.Authorization/locks?api-version=2016-09-01"
    $script:LockPath1 = "/subscriptions/$($script:Sub1)/providers/Microsoft.Authorization/locks?api-version=2016-09-01"
    $script:DetailSections = 'policyAssignments', 'policyDefinitions', 'policyExemptions', 'secureScores', 'defenderPlans', 'roleDefinitions', 'locks'
    function script:Get-LockAnswer($call) {
        if ($call.Target -match [regex]::Escape($script:Sub0)) { return New-FakeRestResponse -Body (Read-Fixture 'locks-sub-0.json').body }
        New-FakeRestResponse -Body @{ value = @() }
    }
}

Describe 'Governance detail' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Set-FakeGraphFixture
        Reset-FakeRest
        $script:RestAnswer = { param($call) Get-LockAnswer $call }
    }

    It 'is not read with -Governance alone' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        foreach ($name in $script:DetailSections) {
            $inv.sections.Contains($name) | Should -BeFalse
            $inv.governance.Contains($name) | Should -BeFalse
        }
        $script:RestCalls.Count | Should -Be 0
        @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Not -Contain 'policy-assignments'
    }

    Context 'when everything can be read' {
        BeforeEach { $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -GovernanceDetail }

        It 'includes -Governance and adds one section and one list per part' {
            @($script:Inv.sections.Keys) | Should -Be (@('resources', 'containers', 'advisor', 'policy', 'security', 'roleAssignments') + $script:DetailSections)
            foreach ($name in $script:DetailSections) {
                $script:Inv.sections[$name].status | Should -Be 'ok'
                $script:Inv.governance.Contains($name) | Should -BeTrue
            }
            $script:Inv.governance.advisor.Count | Should -Be 5
        }

        It 'reads only documented tables and only reads' {
            $keys = @($script:GraphCalls | ForEach-Object { $_.Key })
            $keys | Should -Be @('resources', 'resourcecontainers', 'advisorresources', 'policy-summary', 'policy', 'security-summary', 'security', 'role-assignments', 'role-definitions', 'policy-assignments', 'policy-definitions', 'policy-exemptions', 'secure-scores', 'defender-plans', 'role-definition-detail')
            foreach ($call in $script:GraphCalls) {
                $call.Query | Should -Not -Match '(?i)\b(set|delete|update|create|alter|drop|ingest|purge)\b'
                $call.Query | Should -Match '^(Resources|resourcecontainers|advisorresources|policyresources|securityresources|authorizationresources)\n'
            }
            ($script:GraphCalls | Where-Object Key -EQ 'secure-scores').Query | Should -Match "type =~ 'microsoft.security/securescores'"
            ($script:GraphCalls | Where-Object Key -EQ 'defender-plans').Query | Should -Match "type =~ 'microsoft.security/pricings'"
            ($script:GraphCalls | Where-Object Key -EQ 'policy-exemptions').Query | Should -Match "type =~ 'microsoft.authorization/policyexemptions'"
        }

        It 'writes policy assignments in the documented shape' {
            $a = $script:Inv.governance.policyAssignments
            $a.Count | Should -Be 5
            @($a[0].Keys) | Should -Be @('id', 'name', 'displayName', 'scope', 'policyDefinitionId', 'enforcementMode', 'definitionKind', 'notScopes')
            $baseline = $a | Where-Object { $_.name -eq 'atlas-baseline' }
            $baseline.definitionKind | Should -Be 'initiative'
            $baseline.scope | Should -Be "/subscriptions/$($script:Sub0)"
            $baseline.enforcementMode | Should -Be 'Default'
            $baseline.notScopes | Should -Be @("/subscriptions/$($script:Sub0)/resourceGroups/rg-atlas-sandbox")
            $audit = $a | Where-Object { $_.name -eq 'atlas-audit-tags' }
            $audit.definitionKind | Should -Be 'policy'
            , $audit.notScopes | Should -BeOfType [array]
            $audit.notScopes.Count | Should -Be 0
            ($a | Where-Object { $_.name -eq 'atlas-no-public-ip' }).enforcementMode | Should -Be 'DoNotEnforce'
        }

        It 'reads only the definitions that assignments use, and never puts an unsafe ID in a query' {
            $query = ($script:GraphCalls | Where-Object Key -EQ 'policy-definitions').Query
            $query | Should -Match "tolower\(id\) in \('/providers/microsoft.authorization/policydefinitions/aaaaaaaa-2222-0000-0000-000000000002', '/providers/microsoft.authorization/policysetdefinitions/aaaaaaaa-1111-0000-0000-000000000001', '/providers/microsoft.management/managementgroups/mg-atlas-prod/providers/microsoft.authorization/policydefinitions/atlas-deny-public-ip'\)"
            $query | Should -Not -Match 'project id //'
            ([regex]::Matches($query, "'")).Count % 2 | Should -Be 0
            $d = $script:Inv.governance.policyDefinitions
            $d.Count | Should -Be 3 -Because 'a definition nobody asked for is not kept'
            @($d[0].Keys) | Should -Be @('id', 'name', 'displayName', 'kind', 'policyType', 'scope', 'effect', 'effectIsParameter', 'policyCount')
            $script:Inv.sections.policyDefinitions.message | Should -Match '1 definition IDs have characters'
        }

        It 'reports the effect, the kind and where a definition lives' {
            $d = @{}
            foreach ($x in $script:Inv.governance.policyDefinitions) { $d[$x.name] = $x }
            $initiative = $d['aaaaaaaa-1111-0000-0000-000000000001']
            $initiative.kind | Should -Be 'initiative'
            $initiative.policyCount | Should -Be 3
            $initiative.effect | Should -BeNullOrEmpty
            $initiative.scope | Should -BeNullOrEmpty -Because 'a built-in definition has no scope'
            $initiative.policyType | Should -Be 'BuiltIn'
            $parameter = $d['aaaaaaaa-2222-0000-0000-000000000002']
            $parameter.kind | Should -Be 'policy'
            $parameter.effect | Should -Be 'Audit' -Because 'the default of the effect parameter'
            $parameter.effectIsParameter | Should -BeTrue
            $parameter.policyCount | Should -BeNullOrEmpty
            $custom = $d['atlas-deny-public-ip']
            $custom.effect | Should -Be 'deny'
            $custom.effectIsParameter | Should -BeFalse
            $custom.policyType | Should -Be 'Custom'
            $custom.scope | Should -Be '/providers/Microsoft.Management/managementGroups/mg-atlas-prod'
        }

        It 'writes policy exemptions with the scope they apply to' {
            $e = $script:Inv.governance.policyExemptions
            $e.Count | Should -Be 4
            @($e[0].Keys) | Should -Be @('id', 'name', 'displayName', 'scope', 'exemptionCategory', 'policyAssignmentId', 'expiresOn', 'policyDefinitionReferenceIds')
            $sub = $e | Where-Object { $_.name -eq 'atlas-waiver-sub' }
            $sub.scope | Should -Be "/subscriptions/$($script:Sub0)"
            $sub.exemptionCategory | Should -Be 'Waiver'
            $sub.expiresOn | Should -Be '2027-06-30T00:00:00Z'
            $sub.policyDefinitionReferenceIds | Should -Be @('ref-storage-https')
            $rg = $e | Where-Object { $_.name -eq 'atlas-mitigated-rg' }
            $rg.expiresOn | Should -BeNullOrEmpty -Because 'an exemption without an end date has none'
            $rg.exemptionCategory | Should -Be 'Mitigated'
            ($e | Where-Object { $_.name -eq 'atlas-waiver-st2' }).scope | Should -Be $script:Res1
        }

        It 'writes the secure score as Azure returned it, zero included' {
            $s = $script:Inv.governance.secureScores
            $s.Count | Should -Be 2
            @($s[0].Keys) | Should -Be @('id', 'subscriptionId', 'name', 'displayName', 'current', 'max', 'percentage', 'weight')
            $s[0].subscriptionId | Should -Be $script:Sub0
            $s[0].current | Should -Be 38.5
            $s[0].max | Should -Be 58
            $s[0].percentage | Should -Be 0.6638
            $s[0].weight | Should -Be 120
            $s[1].current | Should -Be 0
            $s[1].current | Should -Not -BeNullOrEmpty -Because 'a zero Azure returned stays a zero, not a missing value'
        }

        It 'writes the Defender for Cloud plans as they are set' {
            $p = $script:Inv.governance.defenderPlans
            $p.Count | Should -Be 3
            @($p[0].Keys) | Should -Be @('id', 'subscriptionId', 'name', 'pricingTier', 'subPlan')
            $p[0].name | Should -Be 'StorageAccounts'
            $p[0].pricingTier | Should -Be 'Standard'
            $p[0].subPlan | Should -Be 'PerStorageAccount'
            $p[1].pricingTier | Should -Be 'Free'
            $p[1].subPlan | Should -BeNullOrEmpty
        }

        It 'summarizes the roles that assignments use, once each, whatever the letter case' {
            $query = ($script:GraphCalls | Where-Object Key -EQ 'role-definition-detail').Query
            $query | Should -Match "name in~ \('dddddddd-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000002', 'dddddddd-0000-0000-0000-000000000003', 'dddddddd-0000-0000-0000-000000000009'\)"
            $r = $script:Inv.governance.roleDefinitions
            $r.Count | Should -Be 3
            @($r[0].Keys)[0..10] | Should -Be @('id', 'name', 'roleName', 'type', 'custom', 'actionCount', 'notActionCount', 'dataActionCount', 'notDataActionCount', 'hasWildcardAction', 'allowsEveryAction')
            $reader = $r[0]
            $reader.roleName | Should -Be 'Reader'
            $reader.type | Should -Be 'BuiltInRole'
            $reader.custom | Should -BeFalse
            $reader.actionCount | Should -Be 1
            $reader.hasWildcardAction | Should -BeTrue
            $reader.allowsEveryAction | Should -BeFalse
            $reader.actions | Should -Be @('*/read')
            $contributor = $r[1]
            $contributor.name | Should -Be 'dddddddd-0000-0000-0000-000000000002'
            $contributor.allowsEveryAction | Should -BeTrue
            $contributor.notActionCount | Should -Be 3
            $contributor.notActions.Count | Should -Be 3
            $script:Inv.sections.roleDefinitions.message | Should -Match '1 of 4 roles that assignments refer to were not returned'
        }

        It 'counts the actions of a large role without listing them' {
            $custom = $script:Inv.governance.roleDefinitions[2]
            $custom.roleName | Should -Be 'Atlas Custom Operator'
            $custom.custom | Should -BeTrue
            $custom.actionCount | Should -Be 24
            $custom.dataActionCount | Should -Be 1
            $custom.hasWildcardAction | Should -BeFalse
            $custom.Contains('actions') | Should -BeFalse
            $custom.Contains('dataActions') | Should -BeFalse
        }

        It 'lists locks with a GET per subscription and keeps only ID, name, subscription, scope and level' {
            @($script:RestCalls | ForEach-Object { "$($_.Method) $($_.Target)" }) | Should -Be @("GET $($script:LockPath0)", "GET $($script:LockPath1)")
            foreach ($call in $script:RestCalls) { $call.Payload | Should -BeNullOrEmpty }
            $l = $script:Inv.governance.locks
            $l.Count | Should -Be 4
            foreach ($one in $l) { @($one.Keys) | Should -Be @('id', 'name', 'subscriptionId', 'scope', 'level') }
            ($l | Where-Object { $_.name -eq 'atlas-sub-nodelete' }).scope | Should -Be "/subscriptions/$($script:Sub0)"
            ($l | Where-Object { $_.name -eq 'atlas-rg-readonly' }).level | Should -Be 'ReadOnly'
            ($l | Where-Object { $_.name -eq 'atlas-st2-nodelete' }).scope | Should -Be $script:Res1
            ($script:Inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'Fictional note|contoso\.example|applicationId'
        }

        It 'writes an inventory the SpartanAtlas renderer accepts' {
            $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
            try {
                $script:Inv | Export-SpartanAtlasAzureInventory -Path $out | Out-Null
                $round = Get-Content -Raw $out | ConvertFrom-Json
                $round.governance.locks.Count | Should -Be 4
                $round.governance.roleDefinitions[0].actions | Should -Be @('*/read')
                (Get-Content -Raw $out) | Should -Match '"notScopes": \[\]' -Because 'an empty list is written as a list'
                $node = Get-Command node -ErrorAction SilentlyContinue
                if ($node) {
                    & $node.Source (Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs') graph $out | Out-Null
                    $LASTEXITCODE | Should -Be 0
                }
            }
            finally { Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue }
        }
    }

    Context 'narrowed to one resource group' {
        BeforeEach { $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Containers -GovernanceDetail }

        It 'keeps what is on the group, inside it or above it' {
            @($script:Inv.governance.policyAssignments | ForEach-Object { $_.name } | Sort-Object) | Should -Be @('atlas-baseline', 'atlas-no-public-ip', 'atlas-prod-audit')
            @($script:Inv.governance.policyExemptions | ForEach-Object { $_.name } | Sort-Object) | Should -Be @('atlas-mitigated-rg', 'atlas-waiver-st2', 'atlas-waiver-sub')
            @($script:Inv.governance.locks | ForEach-Object { $_.name } | Sort-Object) | Should -Be @('atlas-rg-readonly', 'atlas-st2-nodelete', 'atlas-sub-nodelete')
            $script:Inv.governance.policyDefinitions.Count | Should -Be 3
            $script:Inv.sections.policyDefinitions.Contains('message') | Should -BeFalse -Because 'the unsafe ID belongs to an assignment outside the group'
        }
    }

    Context 'narrowed by tag' {
        It 'keeps an exemption or lock on a single resource only when that resource was read' {
            $script:GraphAnswer['resources'] = , @((Get-FixtureRow 'resources-sub-0.json') | Where-Object { $_.id -match 'statlasdemo01$' })
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag 'env=prod' -GovernanceDetail
            @($inv.governance.policyExemptions | ForEach-Object { $_.name }) | Should -Not -Contain 'atlas-waiver-st2'
            @($inv.governance.policyExemptions | ForEach-Object { $_.name }) | Should -Contain 'atlas-waiver-sub'
            @($inv.governance.locks | ForEach-Object { $_.name }) | Should -Not -Contain 'atlas-st2-nodelete'
            @($inv.governance.locks | ForEach-Object { $_.name }) | Should -Contain 'atlas-rg-readonly'
        }
    }

    Context 'when a part cannot be read' {
        It 'notes a refused part and still reads the others' {
            $script:GraphAnswer['policy-assignments'] = $script:Forbidden
            $script:GraphAnswer['secure-scores'] = @()
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -GovernanceDetail
            $inv.sections.policyAssignments.status | Should -Be 'denied'
            $inv.sections.policyDefinitions.status | Should -Be 'unavailable'
            $inv.sections.policyDefinitions.message | Should -Match 'Policy assignments were not read'
            $inv.sections.secureScores.status | Should -Be 'unavailable' -Because 'no score is not a score of zero'
            $inv.governance.Contains('secureScores') | Should -BeFalse
            $inv.sections.policyExemptions.status | Should -Be 'ok'
            $inv.sections.defenderPlans.status | Should -Be 'ok'
            $inv.sections.locks.status | Should -Be 'ok'
            ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid'
        }

        It 'reports empty lists as empty' {
            foreach ($key in 'policy-assignments', 'policy-exemptions', 'role-assignments') { $script:GraphAnswer[$key] = @() }
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body @{ value = @() } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -GovernanceDetail
            foreach ($name in 'policyAssignments', 'policyDefinitions', 'policyExemptions', 'roleDefinitions', 'locks') { $inv.sections[$name].status | Should -Be 'empty' }
            @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Not -Contain 'policy-definitions'
            @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Not -Contain 'role-definition-detail'
        }

        It 'keeps the locks of the subscription that could be read' {
            $script:RestAnswer = {
                param($call)
                if ($call.Target -match [regex]::Escape($script:Sub1)) { return New-FakeRestResponse -Status 403 -Body @{ error = @{ code = 'AuthorizationFailed'; message = "The client 'user@example.invalid' does not have authorization." } } }
                Get-LockAnswer $call
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -GovernanceDetail
            $inv.governance.locks.Count | Should -Be 4
            $inv.sections.locks.status | Should -Be 'denied'
            $inv.sections.locks.count | Should -Be 4
            $inv.sections.locks.message | Should -Match 'Locks were read for 1 of 2 subscriptions'
            ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid'
        }

        It 'follows the next page of locks, and only to the same list' {
            $script:RestAnswer = {
                param($call)
                if ($call.Target -match 'skiptoken') { return New-FakeRestResponse -Body @{ value = @(@{ id = "/subscriptions/$($script:Sub0)/providers/Microsoft.Authorization/locks/atlas-page-2"; name = 'atlas-page-2'; properties = @{ level = 'ReadOnly' } }) } }
                $body = (Read-Fixture 'locks-sub-0.json').body
                $body | Add-Member -NotePropertyName nextLink -NotePropertyValue "https://management.azure.com/subscriptions/$($script:Sub0)/providers/Microsoft.Authorization/locks?api-version=2016-09-01&`$skiptoken=abc"
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -GovernanceDetail
            $inv.governance.locks.Count | Should -Be 5
            $script:RestCalls.Count | Should -Be 2

            Reset-FakeRest
            $script:RestAnswer = {
                param($call)
                $body = (Read-Fixture 'locks-sub-0.json').body
                $body | Add-Member -NotePropertyName nextLink -NotePropertyValue 'https://evil.example/subscriptions/x/providers/Microsoft.Authorization/locks?api-version=2016-09-01'
                New-FakeRestResponse -Body $body
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -GovernanceDetail
            $script:RestCalls.Count | Should -Be 1
            $inv.sections.locks.status | Should -Be 'error'
            $inv.governance.Contains('locks') | Should -BeFalse
        }
    }

    It 'sends nothing but GET and POST through the REST helper' {
        InModuleScope SpartanAtlas.AzureDiscovery {
            { Invoke-SpartanAtlasRestRead -Method DELETE -Path '/subscriptions/x' } | Should -Throw
            { Invoke-SpartanAtlasRestRead -Method PUT -Path '/subscriptions/x' -Payload '{}' } | Should -Throw
            { Invoke-SpartanAtlasRestRead -Method PATCH -Path '/subscriptions/x' -Payload '{}' } | Should -Throw
        }
    }
}
