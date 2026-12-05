#Requires -Version 7.4
# Pester tests for read-only Azure discovery. No Azure access is used: every Az
# call is mocked with the fictional fixtures in ./fixtures.

BeforeAll {
    # Stubs so the module imports and mocks bind even where Az modules are not installed.
    if (-not (Get-Command Search-AzGraph -ErrorAction SilentlyContinue)) {
        function global:Search-AzGraph { param($Query, $First, $SkipToken, $Subscription) }
    }
    if (-not (Get-Command Get-AzContext -ErrorAction SilentlyContinue)) {
        function global:Get-AzContext { param() }
    }
    Import-Module (Join-Path $PSScriptRoot '..' 'SpartanAtlas.AzureDiscovery.psm1') -Force

    $script:Fixtures = Join-Path $PSScriptRoot 'fixtures'
    function script:Read-Fixture([string] $Name) {
        Get-Content -Raw -LiteralPath (Join-Path $script:Fixtures $Name) | ConvertFrom-Json
    }
    $script:Sub = [guid]'00000000-0000-0000-0000-000000000000'
}

Describe 'New-SpartanAtlasResourceGraphQuery' {
    It 'scopes the query to the selected subscription' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub
        $q | Should -Match "subscriptionId =~ '00000000-0000-0000-0000-000000000000'"
        $q | Should -Not -Match 'resourceGroup =~'
    }
    It 'adds the resource group filter when one is selected' {
        $q = New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub -ResourceGroupName 'rg-atlas-demo'
        $q | Should -Match "resourceGroup =~ 'rg-atlas-demo'"
    }
    It 'rejects a resource group name that could alter the query' {
        { New-SpartanAtlasResourceGraphQuery -SubscriptionId $script:Sub -ResourceGroupName "rg' or 1==1" } |
            Should -Throw '*not a valid Azure resource group name*'
    }
}

Describe 'Get-SpartanAtlasAzureInventory' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
    }

    It 'follows the skip token across pages and keeps every resource' {
        $p1 = Read-Fixture 'arg-page-1.json'
        $p2 = Read-Fixture 'arg-page-2.json'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph {
            if ($SkipToken -eq 'fictional-skip-token-page-2') { [pscustomobject]@{ Data = $p2.data; SkipToken = $null } }
            else { [pscustomobject]@{ Data = $p1.data; SkipToken = $p1.skipToken } }
        }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub -ResourceGroupName 'rg-atlas-demo' -PageSize 2
        $inv.resources.Count | Should -Be 4
        $inv.collectedWith.pages | Should -Be 2
        $inv.format | Should -Be 'spartanatlas.azure-inventory/v1'
        $inv.scope.resourceGroup | Should -Be 'rg-atlas-demo'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph -Times 2 -Exactly
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph -Times 1 -Exactly -ParameterFilter { $SkipToken -eq 'fictional-skip-token-page-2' -and $First -eq 2 }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph -Times 2 -Exactly -ParameterFilter { $Subscription -contains '00000000-0000-0000-0000-000000000000' }
    }

    It 'returns a valid empty inventory and warns when nothing comes back' {
        $empty = Read-Fixture 'arg-empty.json'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { [pscustomobject]@{ Data = $empty.data; SkipToken = $null } }
        $inv = Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub -WarningVariable warn -WarningAction SilentlyContinue
        $inv.resources.Count | Should -Be 0
        "$warn" | Should -Match 'no resources returned'
        "$warn" | Should -Match 'Reader'
    }

    It 'explains a permission error without echoing account details' {
        $f = Read-Fixture 'arg-error-forbidden.json'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { throw $f.message }
        $err = $null
        try { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub -ResourceGroupName 'rg-atlas-demo' } catch { $err = $_ }
        $err | Should -Not -BeNullOrEmpty
        $err.FullyQualifiedErrorId | Should -Match 'SpartanAtlas.Discovery.permission'
        $err.Exception.Message | Should -Match 'denied read access'
        $err.Exception.Message | Should -Match 'Reader'
        $err.Exception.Message | Should -Not -Match 'example.invalid'
    }

    It 'reports throttling separately' {
        $f = Read-Fixture 'arg-error-throttled.json'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { throw $f.message }
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub } | Should -Throw '*throttled*'
    }

    It 'reports an unrecognized error with its original message' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { throw "Operation returned an invalid status code 'BadRequest'" }
        $err = $null
        try { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub } catch { $err = $_ }
        $err.FullyQualifiedErrorId | Should -Match 'SpartanAtlas.Discovery.other'
        $err.Exception.Message | Should -Match 'query failed on page 1: .*BadRequest'
    }

    It 'reports a subscription the account cannot find' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { throw 'Code: SubscriptionNotFound' }
        $err = $null
        try { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub } catch { $err = $_ }
        $err.FullyQualifiedErrorId | Should -Match 'SpartanAtlas.Discovery.subscription'
        $err.Exception.Message | Should -Match 'was not found'
    }

    It 'refuses to run without an Azure session' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { $null }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph { throw 'should not be called' }
        { Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub } | Should -Throw '*Connect-AzAccount*'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph -Times 0 -Exactly
    }
}

Describe 'Resolve-SpartanAtlasSubscription' {
    It 'uses the subscription given on the command line without reading the context' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { throw 'should not be called' }
        $r = Resolve-SpartanAtlasSubscription -SubscriptionId $script:Sub
        $r.Id | Should -Be $script:Sub
        $r.FromContext | Should -BeFalse
    }
    It 'falls back to the one subscription selected at sign-in' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext {
            [pscustomobject]@{ Subscription = [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Fictional Sub' } }
        }
        $r = Resolve-SpartanAtlasSubscription
        $r.Id | Should -Be ([guid]'11111111-1111-1111-1111-111111111111')
        $r.Name | Should -Be 'Fictional Sub'
        $r.FromContext | Should -BeTrue
    }
    It 'asks to sign in when there is no session' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { $null }
        { Resolve-SpartanAtlasSubscription } | Should -Throw '*npm run signin*'
    }
    It 'asks to choose a subscription when the session has none' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Subscription = $null } }
        { Resolve-SpartanAtlasSubscription } | Should -Throw '*no subscription is selected*'
    }
}

Describe 'Get-SpartanAtlasDefaultInventoryPath' {
    It 'names a whole-subscription inventory after the subscription and time' {
        $p = Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Fictional Sub - Main' -Now ([datetime]'2026-12-04T19:05:00')
        $p | Should -Be (Join-Path 'inventories' 'fictional-sub-main-20261204-1905.json')
    }
    It 'adds the resource group when one is selected' {
        $p = Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'Fictional Sub' -ResourceGroupName 'rg-Atlas_Demo' -Now ([datetime]'2026-12-04T19:05:00')
        $p | Should -Be (Join-Path 'inventories' 'fictional-sub-rg-atlas-demo-20261204-1905.json')
    }
}

Describe 'Test-SpartanAtlasUserName' {
    It 'accepts a sign-in name and rejects other text' {
        Test-SpartanAtlasUserName 'admin@contoso.example' | Should -BeTrue
        Test-SpartanAtlasUserName 'admin' | Should -BeFalse
        Test-SpartanAtlasUserName 'a b@c.d' | Should -BeFalse
    }
}

Describe 'Export-SpartanAtlasAzureInventory' {
    It 'writes JSON that the SpartanAtlas renderer accepts' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        $p1 = Read-Fixture 'arg-page-1.json'
        $p2 = Read-Fixture 'arg-page-2.json'
        Mock -ModuleName SpartanAtlas.AzureDiscovery Search-AzGraph {
            if ($SkipToken) { [pscustomobject]@{ Data = $p2.data; SkipToken = $null } }
            else { [pscustomobject]@{ Data = $p1.data; SkipToken = $p1.skipToken } }
        }
        $out = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-test-$([guid]::NewGuid()).json"
        try {
            Get-SpartanAtlasAzureInventory -SubscriptionId $script:Sub -ResourceGroupName 'rg-atlas-demo' |
                Export-SpartanAtlasAzureInventory -Path $out | Out-Null
            $round = Get-Content -Raw $out | ConvertFrom-Json
            $round.resources.Count | Should -Be 4
            $round.resources[0].properties | Should -Not -BeNullOrEmpty
            { Export-SpartanAtlasAzureInventory -Inventory ([ordered]@{ a = 1 }) -Path $out } | Should -Throw '*exists*'

            $node = Get-Command node -ErrorAction SilentlyContinue
            if ($node) {
                $cli = Join-Path $PSScriptRoot '..' '..' '..' 'bin' 'spartanatlas.mjs'
                $graph = & $node.Source $cli graph $out | ConvertFrom-Json
                $LASTEXITCODE | Should -Be 0
                ($graph.edges | Where-Object kind -eq 'subnet').Count | Should -Be 1
            }
        }
        finally { Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue }
    }
}
