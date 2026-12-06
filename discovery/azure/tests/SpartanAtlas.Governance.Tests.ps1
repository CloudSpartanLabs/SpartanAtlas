#Requires -Version 7.4
# Pester tests for the -Governance sections: Advisor, policy, Defender for Cloud and
# role assignments. No Azure access is used.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:Forbidden = (Read-Fixture 'arg-error-forbidden.json').message
    $script:Res0 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo01"
    $script:Res1 = "$($script:DemoGroup)/providers/Microsoft.Storage/storageAccounts/statlasdemo02"
}

Describe 'Governance sections' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Set-FakeGraphFixture
    }

    Context 'when everything can be read' {
        BeforeEach {
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Governance
        }

        It 'reads every section and counts what it kept' {
            $s = $script:Inv.sections
            @($s.Keys) | Should -Be @('resources', 'containers', 'advisor', 'policy', 'security', 'roleAssignments')
            $s.advisor.status | Should -Be 'ok'
            $s.advisor.count | Should -Be 5
            $s.policy.status | Should -Be 'ok'
            $s.policy.count | Should -Be 3
            $s.security.status | Should -Be 'ok'
            $s.security.count | Should -Be 3
            $s.roleAssignments.status | Should -Be 'ok'
            $s.roleAssignments.count | Should -Be 7
            @($script:Inv.governance.Keys) | Should -Be @('advisor', 'policy', 'policySummary', 'security', 'securitySummary', 'roleAssignments')
        }

        It 'reads only the documented tables, with the same subscriptions as the resources' {
            @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Be @('resources', 'resourcecontainers', 'advisorresources', 'policy-summary', 'policy', 'security-summary', 'security', 'role-assignments', 'role-definitions')
            foreach ($call in $script:GraphCalls) {
                $call.Subscription | Should -Be @($script:Sub0, $script:Sub1)
                $call.First | Should -Be 1000
            }
            ($script:GraphCalls | Where-Object Key -EQ 'advisorresources').Query | Should -Match "type =~ 'microsoft.advisor/recommendations'"
            ($script:GraphCalls | Where-Object Key -EQ 'policy').Query | Should -Match "type =~ 'microsoft.policyinsights/policystates'"
            ($script:GraphCalls | Where-Object Key -EQ 'policy').Query | Should -Match "state =~ 'NonCompliant'"
            ($script:GraphCalls | Where-Object Key -EQ 'security').Query | Should -Match "type =~ 'microsoft.security/assessments'"
            ($script:GraphCalls | Where-Object Key -EQ 'security').Query | Should -Match "state =~ 'Unhealthy'"
            ($script:GraphCalls | Where-Object Key -EQ 'role-assignments').Query | Should -Match "type =~ 'microsoft.authorization/roleassignments'"
            ($script:GraphCalls | Where-Object Key -EQ 'role-definitions').Query | Should -Match "type =~ 'microsoft.authorization/roledefinitions'"
        }

        It 'never sends a query that changes anything' {
            foreach ($call in $script:GraphCalls) {
                $call.Query | Should -Not -Match '(?i)\b(set|delete|update|create|alter|drop|ingest|purge)\b'
                $call.Query | Should -Match '^(Resources|resourcecontainers|advisorresources|policyresources|securityresources|authorizationresources)\n'
            }
        }

        It 'writes Advisor recommendations in the documented shape' {
            $a = $script:Inv.governance.advisor
            @($a[0].Keys) | Should -Be @('id', 'resourceId', 'category', 'impact', 'problem', 'solution')
            $a[0].resourceId | Should -Be $script:Res0
            $a[0].category | Should -Be 'Security'
            $a[0].impact | Should -Be 'High'
            $a[0].problem | Should -Be 'Storage account allows public blob access'
            $a[0].solution | Should -Be 'Disable public blob access'
        }

        It 'lists only non-compliant policy states and counts every state' {
            $p = $script:Inv.governance.policy
            @($p[0].Keys) | Should -Be @('id', 'resourceId', 'complianceState', 'policyAssignmentName', 'policyAssignmentId', 'policyDefinitionName', 'policyDefinitionAction')
            @($p | Where-Object { $_.complianceState -ne 'NonCompliant' }).Count | Should -Be 0
            $p[0].policyAssignmentName | Should -Be 'atlas-baseline'
            $p[0].policyDefinitionAction | Should -Be 'audit'
            $sum = $script:Inv.governance.policySummary
            @($sum.Keys) | Should -Be @('compliant', 'nonCompliant', 'exempt', 'other')
            $sum.compliant | Should -Be 40
            $sum.nonCompliant | Should -Be 3
            $sum.exempt | Should -Be 2
            $sum.other | Should -Be 5
        }

        It 'lists only unhealthy assessments, trims long descriptions and counts by status' {
            $s = $script:Inv.governance.security
            @($s[0].Keys) | Should -Be @('id', 'resourceId', 'name', 'severity', 'status', 'description')
            @($s | Where-Object { $_.status -ne 'Unhealthy' }).Count | Should -Be 0
            $s[0].name | Should -Be 'Storage accounts should restrict network access'
            $s[0].severity | Should -Be 'High'
            $s[0].description.Length | Should -Be 300
            $s[1].description | Should -Be 'Require secure transfer.'
            ($script:GraphCalls | Where-Object Key -EQ 'security').Query | Should -Match 'substring\(tostring\(properties\.metadata\.description\), 0, 300\)'
            $sum = $script:Inv.governance.securitySummary
            @($sum.Keys) | Should -Be @('healthy', 'unhealthy', 'notApplicable')
            $sum.healthy | Should -Be 25
            $sum.unhealthy | Should -Be 3
            $sum.notApplicable | Should -Be 6
        }

        It 'adds the role name to each assignment, matching the definition without regard to case or scope' {
            $r = $script:Inv.governance.roleAssignments
            @($r[0].Keys) | Should -Be @('id', 'scope', 'principalId', 'principalType', 'roleDefinitionId', 'roleName')
            $byScope = @{}
            foreach ($x in $r) { $byScope[$x.scope] = $x }
            $byScope["/subscriptions/$($script:Sub0)"].roleName | Should -Be 'Reader' -Because 'upper-case ID under a subscription matches the built-in definition'
            $byScope[$script:DemoGroup].roleName | Should -Be 'Contributor' -Because 'the definition ID differs only in letter case'
            $byScope[$script:Res0].roleName | Should -Be 'Atlas Custom Operator'
            $byScope[$script:Res0].principalType | Should -Be 'ServicePrincipal'
            $byScope['/'].roleName | Should -BeNullOrEmpty -Because 'no definition was returned for it'
            $byScope['/'].roleDefinitionId | Should -Match 'dddddddd-0000-0000-0000-000000000009$'
            $script:Inv.sections.roleAssignments.Contains('message') | Should -BeFalse
        }

        It 'writes an inventory the SpartanAtlas renderer accepts' {
            $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
            try {
                $script:Inv | Export-SpartanAtlasAzureInventory -Path $out | Out-Null
                $round = Get-Content -Raw $out | ConvertFrom-Json
                $round.governance.roleAssignments.Count | Should -Be 7
                $round.sections.security.status | Should -Be 'ok'
                $round.containers.managementGroups.Count | Should -Be 3
                $round.scope.subscriptions.Count | Should -Be 2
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

    It 'is not read without -Governance' {
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers
        $inv.Contains('governance') | Should -BeFalse
        foreach ($name in 'advisor', 'policy', 'security', 'roleAssignments') { $inv.sections[$name].status | Should -Be 'not-requested' }
        @($script:GraphCalls | ForEach-Object { $_.Key }) | Should -Be @('resources', 'resourcecontainers')
    }

    It 'reports <Section> as empty when Azure returns nothing' -ForEach @(
        @{ Section = 'advisor'; Key = 'advisorresources'; List = 'advisor' }
        @{ Section = 'policy'; Key = 'policy-summary'; List = 'policy' }
        @{ Section = 'roleAssignments'; Key = 'role-assignments'; List = 'roleAssignments' }
    ) {
        $script:GraphAnswer[$Key] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections[$Section].status | Should -Be 'empty'
        $inv.sections[$Section].Contains('count') | Should -BeFalse
        $inv.governance[$List].Count | Should -Be 0
        ($inv.governance | ConvertTo-Json -Depth 5) | Should -Match ('"{0}":\s*\[\s*\]' -f $List)
        foreach ($other in @('advisor', 'policy', 'security', 'roleAssignments') | Where-Object { $_ -ne $Section }) { $inv.sections[$other].status | Should -Be 'ok' }
    }

    It 'writes zero policy counts when there are no policy states' {
        $script:GraphAnswer['policy-summary'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.governance.policySummary.compliant | Should -Be 0
        $inv.governance.policySummary.nonCompliant | Should -Be 0
        @($script:GraphCalls | Where-Object Key -EQ 'policy').Count | Should -Be 0 -Because 'there is nothing to list'
    }

    It 'reports policy as read, with nothing listed, when every state is compliant' {
        $script:GraphAnswer['policy-summary'] = @([pscustomobject]@{ state = 'Compliant'; records = 12 })
        $script:GraphAnswer['policy'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.policy.status | Should -Be 'ok'
        $inv.sections.policy.count | Should -Be 0
        $inv.governance.policySummary.compliant | Should -Be 12
    }

    It 'reports security as unavailable when Defender for Cloud returns nothing at all' {
        $script:GraphAnswer['security-summary'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.security.status | Should -Be 'unavailable'
        $inv.sections.security.message | Should -Be 'Defender for Cloud returned no assessments. It may not be enabled on these subscriptions.'
        $inv.governance.Contains('security') | Should -BeFalse
        $inv.governance.Contains('securitySummary') | Should -BeFalse
        @($script:GraphCalls | Where-Object Key -EQ 'security').Count | Should -Be 0
    }

    It 'reports security as read, with nothing listed, when every assessment is healthy' {
        $script:GraphAnswer['security-summary'] = @([pscustomobject]@{ state = 'Healthy'; records = 9 })
        $script:GraphAnswer['security'] = @()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.security.status | Should -Be 'ok'
        $inv.sections.security.count | Should -Be 0
        $inv.governance.securitySummary.healthy | Should -Be 9
        $inv.governance.securitySummary.unhealthy | Should -Be 0
    }

    It 'reports <Section> as denied, keeps the others, and never repeats account details' -ForEach @(
        @{ Section = 'advisor'; Key = 'advisorresources'; Lists = @('advisor'); Label = 'Advisor recommendations' }
        @{ Section = 'policy'; Key = 'policy-summary'; Lists = @('policy', 'policySummary'); Label = 'policy states' }
        @{ Section = 'policy'; Key = 'policy'; Lists = @('policy', 'policySummary'); Label = 'policy states' }
        @{ Section = 'security'; Key = 'security-summary'; Lists = @('security', 'securitySummary'); Label = 'Defender for Cloud assessments' }
        @{ Section = 'security'; Key = 'security'; Lists = @('security', 'securitySummary'); Label = 'Defender for Cloud assessments' }
        @{ Section = 'roleAssignments'; Key = 'role-assignments'; Lists = @('roleAssignments'); Label = 'role assignments' }
    ) {
        $script:GraphAnswer[$Key] = $script:Forbidden
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance
        $inv.sections[$Section].status | Should -Be 'denied'
        $inv.sections[$Section].message | Should -Be "The account cannot read $Label. Ask for the Reader role on the scope."
        foreach ($list in $Lists) { $inv.governance.Contains($list) | Should -BeFalse }
        foreach ($other in @('advisor', 'policy', 'security', 'roleAssignments') | Where-Object { $_ -ne $Section }) { $inv.sections[$other].status | Should -Be 'ok' }
        $inv.sections.resources.status | Should -Be 'ok'
        $inv.sections.containers.status | Should -Be 'ok'
        $inv.resources.Count | Should -Be 2
        ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid|does not have authorization'
    }

    It 'reports <Section> as unavailable when Azure does not offer it for the scope' -ForEach @(
        @{ Section = 'advisor'; Key = 'advisorresources' }
        @{ Section = 'policy'; Key = 'policy-summary' }
        @{ Section = 'security'; Key = 'security-summary' }
        @{ Section = 'roleAssignments'; Key = 'role-assignments' }
    ) {
        $script:GraphAnswer[$Key] = "Operation returned an invalid status code 'BadRequest'`nCode: InvalidQuery`nMessage: The table is not supported for subscription 00000000-0000-0000-0000-000000000000."
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections[$Section].status | Should -Be 'unavailable'
        $inv.sections[$Section].message | Should -Match '^Azure does not offer '
        $inv.sections[$Section].message | Should -Match 'code InvalidQuery'
        foreach ($other in @('advisor', 'policy', 'security', 'roleAssignments') | Where-Object { $_ -ne $Section }) { $inv.sections[$other].status | Should -Be 'ok' }
    }

    It 'reports <Section> as an error with a safe message for any other failure' -ForEach @(
        @{ Section = 'advisor'; Key = 'advisorresources' }
        @{ Section = 'policy'; Key = 'policy' }
        @{ Section = 'security'; Key = 'security' }
        @{ Section = 'roleAssignments'; Key = 'role-assignments' }
    ) {
        $script:GraphAnswer[$Key] = "Operation returned an invalid status code 'InternalServerError' for user@example.invalid in tenant 33333333-3333-3333-3333-333333333333`nCode: ServerError`nMessage: second line with 44444444-4444-4444-4444-444444444444"
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections[$Section].status | Should -Be 'error'
        $inv.sections[$Section].message | Should -Match 'InternalServerError'
        $inv.sections[$Section].message | Should -Match 'code ServerError'
        $inv.sections[$Section].message | Should -Not -Match 'example\.invalid|33333333|44444444|second line'
        $inv.sections[$Section].message.Length | Should -BeLessOrEqual 400
        foreach ($other in @('advisor', 'policy', 'security', 'roleAssignments') | Where-Object { $_ -ne $Section }) { $inv.sections[$other].status | Should -Be 'ok' }
        $inv.resources.Count | Should -Be 2
    }

    It 'reports a section that stays throttled as an error after retrying, and reads the rest' {
        $script:GraphAnswer['policy-summary'] = (Read-Fixture 'arg-error-throttled.json').message
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.policy.status | Should -Be 'error'
        $inv.sections.policy.message | Should -Match 'throttling'
        @($script:GraphCalls | Where-Object Key -EQ 'policy-summary').Count | Should -Be 4
        $inv.sections.security.status | Should -Be 'ok'
        $inv.sections.roleAssignments.status | Should -Be 'ok'
    }

    It 'reports an expired session in a section without stopping' {
        $script:GraphAnswer['advisorresources'] = 'Run Connect-AzAccount to login.'
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.advisor.status | Should -Be 'error'
        $inv.sections.advisor.message | Should -Match 'npm run signin'
        $inv.sections.policy.status | Should -Be 'ok'
    }

    It 'still writes the resources when every governance section fails' {
        foreach ($key in 'resourcecontainers', 'advisorresources', 'policy-summary', 'security-summary', 'role-assignments') { $script:GraphAnswer[$key] = $script:Forbidden }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance
        $inv.resources.Count | Should -Be 2
        $inv.governance.Count | Should -Be 0
        ($inv | ConvertTo-Json -Depth 5) | Should -Match '"governance":\s*\{\s*\}'
        foreach ($name in 'containers', 'advisor', 'policy', 'security', 'roleAssignments') { $inv.sections[$name].status | Should -Be 'denied' }
    }

    It 'survives a section that fails in an unexpected way' {
        $script:GraphAnswer['advisorresources'] = { param($call) [pscustomobject]@{ Data = @(42, 'not a row'); SkipToken = $null } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-SpartanAtlasPolicySection { throw 'unexpected for user@example.invalid' }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.policy.status | Should -Be 'error'
        $inv.sections.policy.message | Should -Not -Match 'example\.invalid'
        $inv.sections.security.status | Should -Be 'ok'
        $inv.sections.roleAssignments.status | Should -Be 'ok'
        $inv.resources.Count | Should -Be 2
    }

    It 'still stops when the resources themselves cannot be read' {
        $script:GraphAnswer['resources'] = $script:Forbidden
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Containers -Governance } | Should -Throw '*denied read access*'
        $script:GraphCalls.Count | Should -Be 1
    }

    It 'keeps the assignments and says so when role names cannot be read' {
        $script:GraphAnswer['role-definitions'] = $script:Forbidden
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance
        $inv.sections.roleAssignments.status | Should -Be 'ok'
        $inv.sections.roleAssignments.count | Should -Be 7
        $inv.sections.roleAssignments.message | Should -Match 'Role names could not be read'
        @($inv.governance.roleAssignments | Where-Object { $_.roleName }).Count | Should -Be 0
        $inv.governance.roleAssignments[0].roleDefinitionId | Should -Not -BeNullOrEmpty
    }

    It 'follows the skip token in a governance section' {
        $rows = Get-FixtureRow 'governance-advisor.json'
        $script:GraphAnswer['advisorresources'] = {
            param($call)
            if ($call.SkipToken -eq 'fictional-advisor-2') { [pscustomobject]@{ Data = @($rows[3..4]); SkipToken = $null } }
            else { [pscustomobject]@{ Data = @($rows[0..2]); SkipToken = 'fictional-advisor-2' } }
        }.GetNewClosure()
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PageSize 3
        $inv.governance.advisor.Count | Should -Be 5
        @($script:GraphCalls | Where-Object Key -EQ 'advisorresources').Count | Should -Be 2
        @($script:GraphCalls | Where-Object Key -EQ 'advisorresources')[1].First | Should -Be 3
    }

    It 'reads governance for many subscriptions in the same batches' {
        $ids = 1..3 | ForEach-Object { [guid]('aaaaaaaa-0000-0000-0000-00000000000{0}' -f $_) }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $ids -SubscriptionBatchSize 2 -Governance -WarningAction SilentlyContinue
        @($script:GraphCalls | Where-Object Key -EQ 'role-assignments').Count | Should -Be 2
        @($script:GraphCalls | Where-Object Key -EQ 'policy-summary').Count | Should -Be 2
        $inv.governance.policySummary.compliant | Should -Be 80 -Because 'the counts of each batch are added'
        $inv.governance.roleAssignments.Count | Should -Be 14
        @($inv.governance.roleAssignments | ForEach-Object { $_.id })[0] | Should -BeLessOrEqual @($inv.governance.roleAssignments | ForEach-Object { $_.id })[1]
    }

    It 'reads governance for a management group through -ManagementGroup' {
        $inv = Get-SpartanAtlasAzureInventory -ManagementGroupId 'mg-atlas-platform' -Governance
        $inv.sections.advisor.status | Should -Be 'ok'
        foreach ($call in $script:GraphCalls) { $call.ManagementGroup | Should -Be @('mg-atlas-platform'); $call.Subscription.Count | Should -Be 0 }
    }

    Context 'narrowed to one resource group' {
        BeforeEach {
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Containers -Governance
        }

        It 'asks Azure only for records in that resource group' {
            $clause = [regex]::Escape("| where resourceId =~ '$($script:DemoGroup)' or resourceId startswith '$($script:DemoGroup)/'")
            foreach ($key in 'advisorresources', 'policy-summary', 'policy', 'security-summary', 'security') {
                ($script:GraphCalls | Where-Object Key -EQ $key).Query | Should -Match $clause
            }
        }

        It 'keeps only records about resources in that resource group' {
            # rg-atlas-demo-2 starts with the same text and must not be mistaken for rg-atlas-demo.
            $script:Inv.governance.advisor.Count | Should -Be 2
            $script:Inv.governance.policy.Count | Should -Be 2
            $script:Inv.governance.security.Count | Should -Be 2
            foreach ($list in 'advisor', 'policy', 'security') {
                foreach ($record in $script:Inv.governance[$list]) { $record.resourceId | Should -BeLike "$($script:DemoGroup)/*" }
            }
            $script:Inv.sections.advisor.count | Should -Be 2
        }

        It 'keeps role assignments on the group, inside it and above it, and no others' {
            $scopes = @($script:Inv.governance.roleAssignments | ForEach-Object { $_.scope })
            $scopes | Should -Contain "/subscriptions/$($script:Sub0)"
            $scopes | Should -Contain $script:DemoGroup
            $scopes | Should -Contain $script:Res0
            $scopes | Should -Contain "$($script:GroupPrefix)mg-atlas-prod"
            $scopes | Should -Contain '/'
            $scopes | Should -Not -Contain "$($script:DemoGroup)-2"
            $scopes | Should -Not -Contain "$($script:GroupPrefix)mg-atlas-other"
            $script:Inv.sections.roleAssignments.count | Should -Be 5
        }

        It 'keeps every management group assignment Azure returned when the hierarchy is not known' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -ResourceGroupName 'rg-atlas-demo' -Governance
            @($inv.governance.roleAssignments | ForEach-Object { $_.scope }) | Should -Contain "$($script:GroupPrefix)mg-atlas-other"
            @($inv.governance.roleAssignments | ForEach-Object { $_.scope }) | Should -Not -Contain "$($script:DemoGroup)-2"
        }
    }

    Context 'narrowed by tags' {
        BeforeEach {
            # Only the first storage account carries the tag.
            $script:GraphAnswer['resources'] = @((Get-FixtureRow 'resources-sub-0.json')[0])
            $script:GraphAnswer['policy-summary'] = Get-FixtureRow 'governance-policy-states.json'
            $script:GraphAnswer['security-summary'] = @(
                [pscustomobject]@{ id = 'a1'; resourceId = $script:Res0.ToUpperInvariant(); state = 'Unhealthy' }
                [pscustomobject]@{ id = 'a2'; resourceId = $script:Res0; state = 'Healthy' }
                [pscustomobject]@{ id = 'a3'; resourceId = $script:Res1; state = 'Unhealthy' }
            )
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Tag 'env=prod' -Governance
        }

        It 'keeps governance only for the resources that were read' {
            $script:Inv.resources.Count | Should -Be 1
            $script:Inv.governance.advisor.Count | Should -Be 1
            $script:Inv.governance.advisor[0].resourceId | Should -Be $script:Res0
            $script:Inv.governance.policy.Count | Should -Be 1
            $script:Inv.governance.security.Count | Should -Be 1
            $script:Inv.sections.advisor.status | Should -Be 'ok'
        }

        It 'counts the summaries over those resources only' {
            $script:Inv.governance.policySummary.nonCompliant | Should -Be 1
            $script:Inv.governance.policySummary.compliant | Should -Be 1
            $script:Inv.governance.policySummary.exempt | Should -Be 0
            $script:Inv.governance.securitySummary.unhealthy | Should -Be 1 -Because 'resource IDs match without regard to letter case'
            $script:Inv.governance.securitySummary.healthy | Should -Be 1
            ($script:GraphCalls | Where-Object Key -EQ 'policy-summary').Query | Should -Match 'project id, resourceId, state'
            ($script:GraphCalls | Where-Object Key -EQ 'policy-summary').Query | Should -Not -Match 'summarize'
        }

        It 'does not filter role assignments by tag' {
            $script:Inv.governance.roleAssignments.Count | Should -Be 7
        }
    }
}

Describe 'Messages kept in the inventory' {
    It 'keep the first line and the error code, without sign-in names or IDs' {
        InModuleScope SpartanAtlas.AzureDiscovery {
            $m = Protect-SpartanAtlasMessage -Text "Failure for 'user@example.invalid' (object 11111111-1111-1111-1111-111111111111)`nCode: SomethingBroke`nMessage: more"
            $m | Should -Be "Failure for '[removed]' (object [id]) (code SomethingBroke)"
            (Protect-SpartanAtlasMessage -Text ('x' * 1000)).Length | Should -Be 300
            Protect-SpartanAtlasMessage -Text '' | Should -Be 'No detail was returned.'
        }
    }
}
