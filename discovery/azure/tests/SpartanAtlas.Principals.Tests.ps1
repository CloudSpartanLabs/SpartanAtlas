#Requires -Version 7.4
# Pester tests for -PrincipalNames: display names of the principals in role
# assignments, from Microsoft Graph getByIds through Invoke-AzRestMethod. No Azure or
# Graph access is used: every answer comes from the fictional fixtures.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:GetByIds = 'https://graph.microsoft.com/v1.0/directoryObjects/getByIds'
    function script:Get-PrincipalId([int] $Number) { 'ffffffff-0000-0000-0000-{0:d12}' -f $Number }
}

Describe 'Principal names' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { Invoke-FakeGraph -Query $Query -First $First -SkipToken $SkipToken -Subscription $Subscription -ManagementGroup $ManagementGroup }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod { Invoke-FakeRest -Path $Path -Uri $Uri -Method $Method -Payload $Payload }
        Set-FakeGraphFixture
        Reset-FakeRest
    }

    Context 'when they are not asked for' {
        It 'never calls Microsoft Graph and records no name' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Governance
            $inv.governance.Contains('principals') | Should -BeFalse
            $inv.sections.Contains('principals') | Should -BeFalse -Because 'a missing entry means not requested'
            $script:RestCalls.Count | Should -Be 0
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Invoke-AzRestMethod -Times 0 -Exactly
        }

        It 'reads nothing without -Governance, and says why' {
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -PrincipalNames
            $script:RestCalls.Count | Should -Be 0
            $inv.Contains('governance') | Should -BeFalse
            $inv.sections.principals.status | Should -Be 'not-requested'
            $inv.sections.principals.message | Should -Match '-Governance'
        }
    }

    Context 'when Microsoft Graph answers' {
        BeforeEach {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Body (Read-Fixture 'principals-getbyids.json').body }
            $script:Inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0, $script:Sub1 -Containers -Governance -PrincipalNames
        }

        It 'asks once, by ID, for the distinct principals of the role assignments' {
            $script:RestCalls.Count | Should -Be 1
            $call = $script:RestCalls[0]
            $call.Uri | Should -Be $script:GetByIds
            $call.Path | Should -BeNullOrEmpty
            $call.Method | Should -Be 'POST'
            @($call.Body.ids) | Should -Be @(1..7 | ForEach-Object { Get-PrincipalId $_ })
            @($call.Body.types) | Should -Be @('user', 'group', 'servicePrincipal')
            @($call.Body.PSObject.Properties.Name) | Should -Be @('ids', 'types')
        }

        It 'keeps only the ID, the display name and the kind of each principal' {
            $p = $script:Inv.governance.principals
            $p.Count | Should -Be 5
            foreach ($one in $p) { @($one.Keys) | Should -Be @('id', 'displayName', 'type') }
            @($p | ForEach-Object { $_.id }) | Should -Be @(1, 2, 3, 5, 6 | ForEach-Object { Get-PrincipalId $_ })
            $p[0].displayName | Should -Be 'Atlas Platform Readers'
            $p[0].type | Should -Be 'Group'
            $p[1].displayName | Should -Be 'Adele Vance (fictional)'
            $p[1].type | Should -Be 'User'
            $p[1].id | Should -BeExactly (Get-PrincipalId 2) -Because 'IDs are matched without regard to letter case and written in lower case'
            $p[2].type | Should -Be 'ManagedIdentity'
            $p[4].type | Should -Be 'ServicePrincipal'
        }

        It 'writes no sign-in name, e-mail address or other directory field anywhere' {
            $text = $script:Inv | ConvertTo-Json -Depth 30
            $text | Should -Not -Match 'contoso\.example'
            $text | Should -Not -Match 'userPrincipalName|mailNickname|givenName|surname|mobilePhone|jobTitle|appId|servicePrincipalNames|alternativeNames|odata'
            $text | Should -Not -Match '555 0100'
            $text | Should -Not -Match 'not asked for' -Because 'a kind of object that was not asked for is not kept'
        }

        It 'says how many principals have no name' {
            $section = $script:Inv.sections.principals
            $section.status | Should -Be 'ok'
            $section.count | Should -Be 5
            $section.message | Should -Match '2 of 7 principals have no name'
            @($script:Inv.sections.Keys)[-1] | Should -Be 'principals'
            @($script:Inv.governance.Keys)[-1] | Should -Be 'principals'
        }

        It 'leaves the role assignments as they were' {
            $r = $script:Inv.governance.roleAssignments
            $r.Count | Should -Be 7
            @($r[0].Keys) | Should -Be @('id', 'scope', 'principalId', 'principalType', 'roleDefinitionId', 'roleName')
        }
    }

    Context 'batches' {
        It 'asks for at most the batch size in one request' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                $script:Asked = [System.Collections.Generic.List[int]]::new()
                Mock Invoke-AzRestMethod {
                    $body = $Payload | ConvertFrom-Json
                    $script:Asked.Add(@($body.ids).Count)
                    $value = @($body.ids | ForEach-Object { @{ '@odata.type' = '#microsoft.graph.group'; id = $_; displayName = "Group $_" } })
                    [pscustomobject]@{ StatusCode = 200; Content = (@{ value = $value } | ConvertTo-Json -Depth 5); Headers = $null }
                }
                $assignments = @(1..5 | ForEach-Object { @{ principalId = ('ffffffff-0000-0000-0000-{0:d12}' -f $_) } }) + @(@{ principalId = 'FFFFFFFF-0000-0000-0000-000000000001' }, @{ principalId = 'not-a-guid' }, @{ principalId = $null })
                $part = Read-SpartanAtlasPrincipalSection -RoleAssignment $assignments -BatchSize 2
                @($script:Asked) | Should -Be @(2, 2, 1)
                $part.Section.status | Should -Be 'ok'
                $part.Section.count | Should -Be 5
                $part.Section.Contains('message') | Should -BeFalse
                $script:PrincipalBatchSize | Should -Be 1000 -Because 'Microsoft Graph accepts at most 1000 IDs in one request'
            }
        }

        It 'reads nothing when no role assignment names a principal' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                Mock Invoke-AzRestMethod { throw 'not expected' }
                $part = Read-SpartanAtlasPrincipalSection -RoleAssignment @()
                $part.Section.status | Should -Be 'empty'
                Should -Invoke Invoke-AzRestMethod -Times 0 -Exactly
            }
        }

        It 'keeps the names already read when a later batch fails' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                $script:Batch = 0
                Mock Invoke-AzRestMethod {
                    $script:Batch++
                    if ($script:Batch -gt 1) { return [pscustomobject]@{ StatusCode = 403; Content = '{"error":{"code":"Authorization_RequestDenied","message":"Insufficient privileges to complete the operation."}}'; Headers = $null } }
                    $body = $Payload | ConvertFrom-Json
                    $value = @($body.ids | ForEach-Object { @{ '@odata.type' = '#microsoft.graph.user'; id = $_; displayName = 'Fictional Person' } })
                    [pscustomobject]@{ StatusCode = 200; Content = (@{ value = $value } | ConvertTo-Json -Depth 5); Headers = $null }
                }
                $assignments = @(1..3 | ForEach-Object { @{ principalId = ('ffffffff-0000-0000-0000-{0:d12}' -f $_) } })
                $part = Read-SpartanAtlasPrincipalSection -RoleAssignment $assignments -BatchSize 2
                $part.Section.status | Should -Be 'denied'
                $part.Section.count | Should -Be 2
                $part.Section.message | Should -Match 'Names were read for 2 of 3 principals'
                $part.Lists.principals.Count | Should -Be 2
            }
        }
    }

    Context 'when Microsoft Graph refuses or cannot be reached' {
        It 'reports a refusal as denied and keeps the role assignments, with IDs only' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 403 -Body @{ error = @{ code = 'Authorization_RequestDenied'; message = "Insufficient privileges to complete the operation for user@example.invalid." } } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PrincipalNames
            $inv.sections.principals.status | Should -Be 'denied'
            $inv.sections.principals.message | Should -Match 'Directory\.Read\.All'
            $inv.sections.principals.message | Should -Match 'object IDs only'
            $inv.governance.Contains('principals') | Should -BeFalse
            $inv.governance.roleAssignments.Count | Should -Be 7
            $inv.sections.roleAssignments.status | Should -Be 'ok'
            ($inv | ConvertTo-Json -Depth 30) | Should -Not -Match 'example\.invalid'
            $script:RestCalls.Count | Should -Be 1
        }

        It 'reports names withheld by Graph as denied' {
            $script:RestAnswer = {
                param($call)
                $value = @($call.Body.ids | ForEach-Object { @{ '@odata.type' = '#microsoft.graph.user'; id = $_; displayName = $null } })
                New-FakeRestResponse -Body @{ value = $value }
            }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PrincipalNames
            $inv.sections.principals.status | Should -Be 'denied'
            $inv.sections.principals.message | Should -Match 'without their names'
            $inv.governance.Contains('principals') | Should -BeFalse
        }

        It 'reports a Graph that cannot be reached as unavailable and carries on' {
            $script:RestAnswer = { param($call) throw 'No such host is known. (graph.microsoft.com:443)' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PrincipalNames
            $inv.sections.principals.status | Should -Be 'unavailable'
            $inv.sections.principals.message | Should -Match 'could not be reached'
            $inv.governance.roleAssignments.Count | Should -Be 7
            $inv.resources.Count | Should -Be 2
        }

        It 'waits as long as Retry-After says, at most three times' {
            $script:RestAnswer = { param($call) New-FakeRestResponse -Status 429 -Body @{ error = @{ code = 'TooManyRequests'; message = 'Too many requests.' } } -Headers @{ 'Retry-After' = '10' } }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PrincipalNames
            $script:RestCalls.Count | Should -Be 4
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry -Times 3 -Exactly -ParameterFilter { $Seconds -eq 10 }
            $inv.sections.principals.status | Should -Be 'error'
            $inv.sections.principals.message | Should -Match 'kept throttling'
            $inv.governance.Contains('principals') | Should -BeFalse
        }

        It 'does not ask for names when the role assignments could not be read' {
            $script:GraphAnswer['role-assignments'] = (Read-Fixture 'arg-error-forbidden.json').message
            $script:RestAnswer = { param($call) throw 'not expected' }
            $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub0 -Governance -PrincipalNames
            $script:RestCalls.Count | Should -Be 0
            $inv.sections.roleAssignments.status | Should -Be 'denied'
            $inv.sections.principals.status | Should -Be 'unavailable'
        }
    }

    Context 'the Microsoft Graph address' {
        It 'is the one of the signed-in cloud, and only an https host' {
            InModuleScope SpartanAtlas.AzureDiscovery {
                Mock Get-AzContext { [pscustomobject]@{ Environment = [pscustomobject]@{ ExtendedProperties = @{ MicrosoftGraphUrl = 'https://graph.microsoft.us/' } } } }
                Get-SpartanAtlasGraphEndpoint | Should -Be 'https://graph.microsoft.us'
                Mock Get-AzContext { [pscustomobject]@{ Environment = [pscustomobject]@{ ExtendedProperties = @{ MicrosoftGraphUrl = 'http://graph.example/path?x=1' } } } }
                Get-SpartanAtlasGraphEndpoint | Should -Be 'https://graph.microsoft.com'
                Mock Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
                Get-SpartanAtlasGraphEndpoint | Should -Be 'https://graph.microsoft.com'
            }
        }
    }
}
