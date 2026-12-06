#Requires -Version 7.4
# Pester tests for read-only Azure discovery. No Azure access is used: every Az
# call is mocked with the fictional fixtures in ./fixtures.

BeforeAll {
    # Stubs so the module imports and mocks bind even where Az modules are not installed.
    if (-not (Get-Command Search-AzGraph -ErrorAction SilentlyContinue)) {
        function global:Search-AzGraph { param($Query, $First, $SkipToken, $Subscription, $ManagementGroup) }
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

Describe 'Initialize-SpartanAtlasAzModule' {
    BeforeEach {
        $script:Need = @(@{ Name = 'Az.Accounts'; MinimumVersion = '5.0.0' }, @{ Name = 'Az.ResourceGraph'; MinimumVersion = '1.0.0' })
        Mock -ModuleName SpartanAtlas.AzureDiscovery Import-Module { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Write-Host { }
        $env:SPARTANATLAS_YES = $null
    }
    AfterEach { $env:SPARTANATLAS_YES = $null }
    It 'only imports when every module is installed' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { [pscustomobject]@{ Name = $Name; Version = [version]'9.9.9' } }
        Initialize-SpartanAtlasAzModule -Module $script:Need
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 0
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Import-Module -Times 2
    }
    It 'installs a missing or too-old module for the current user when the user agrees' {
        $script:Installed = @{}
        Mock -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource { $script:Installed["$Name"] = $true }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { if ($script:Installed["$Name"]) { [pscustomobject]@{ Name = $Name; Version = [version]'9.9.9' } } elseif ($Name -eq 'Az.Accounts') { [pscustomobject]@{ Name = $Name; Version = [version]'4.0.0' } } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { '' }
        Initialize-SpartanAtlasAzModule -Module $script:Need
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 2 -ParameterFilter { $Scope -eq 'CurrentUser' -and $Repository -eq 'PSGallery' }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 1 -ParameterFilter { $Name -eq 'Az.Accounts' -and $Version -eq '[5.0.0, )' }
    }
    # Security review F18b.
    It 'installs nothing when the input is closed and nothing said yes' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { $null }
        { Initialize-SpartanAtlasAzModule -Module $script:Need } | Should -Throw '*-Repository PSGallery*'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 0
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Import-Module -Times 0
    }
    It 'does not install or update a module that already meets the minimum, so an exact version the user installed stays' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { [pscustomobject]@{ Name = $Name; Version = if ($Name -eq 'Az.Accounts') { [version]'5.0.0' } else { [version]'1.0.0' } } }
        $env:SPARTANATLAS_YES = '1'
        Initialize-SpartanAtlasAzModule -Module $script:Need
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 0
    }
    It 'stops before importing when the install step did not leave the minimum version' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { }
        $env:SPARTANATLAS_YES = '1'
        { Initialize-SpartanAtlasAzModule -Module $script:Need } | Should -Throw '*still not installed after the install step*'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 1 -ParameterFilter { $Repository -eq 'PSGallery' -and $Scope -eq 'CurrentUser' }
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Import-Module -Times 0
    }
    It 'installs without asking when SPARTANATLAS_YES is 1' {
        $script:Installed = @{}
        Mock -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource { $script:Installed["$Name"] = $true }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { if ($script:Installed["$Name"]) { [pscustomobject]@{ Name = $Name; Version = [version]'9.9.9' } } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { throw 'should not ask' }
        $env:SPARTANATLAS_YES = '1'
        Initialize-SpartanAtlasAzModule -Module $script:Need
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 2
    }
    It 'stops with the install command when the user declines' {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-Module { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { 'n' }
        { Initialize-SpartanAtlasAzModule -Module $script:Need } | Should -Throw '*Install-PSResource Az.Accounts, Az.ResourceGraph -Scope CurrentUser*'
        Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Install-PSResource -Times 0
    }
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

Describe 'ConvertFrom-SpartanAtlasResourceGroupId' {
    It 'splits a fully qualified resource group ID into subscription and name' {
        $r = ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-production-westus'
        $r.SubscriptionId | Should -Be ([guid]'00000000-0000-0000-0000-000000000000')
        $r.Name | Should -Be 'rg-production-westus'
    }
    It 'accepts any letter case and a trailing slash' {
        $r = ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId ' /SUBSCRIPTIONS/00000000-0000-0000-0000-000000000000/resourcegroups/rg-app/ '
        $r.Name | Should -Be 'rg-app'
    }
    It 'rejects a bare resource group name and explains the expected form' {
        { ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId 'rg-production-westus' } |
            Should -Throw '*fully qualified ID, for example /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus*'
    }
    It 'rejects an ID that points below the resource group' {
        { ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app/providers/Microsoft.Compute/virtualMachines/vm1' } |
            Should -Throw '*not a resource group ID*'
    }
    It 'rejects a name that could alter the query' {
        { ConvertFrom-SpartanAtlasResourceGroupId -ResourceGroupId "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg' or 1==1" } |
            Should -Throw '*not a valid Azure resource group name*'
    }
}

Describe 'Get-SpartanAtlasAzureInventory' {
    BeforeEach {
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { [pscustomobject]@{ Name = 'fictional' } }
        # A throttled request is retried after a pause; do not really wait in tests.
        Mock -ModuleName SpartanAtlas.AzureDiscovery Wait-SpartanAtlasRetry { }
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
    It 'makes a file name that is valid on Windows, macOS and Linux' {
        $now = [datetime]'2026-12-04T19:05:00'
        $windowsInvalid = [char[]]'<>:"/\|?*'
        $labels = @('Prod: Sales? *East* <EU> | "A/B" \ C', "Contoso Produ`u{00E7}`u{00E3}o (A`u{00E7}`u{00E3}o)", "tab`tand`nnewline", '...', ':?*')
        foreach ($label in $labels) {
            $leaf = Split-Path -Leaf (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel $label -ResourceGroupName 'rg.(x)_y' -Now $now)
            $leaf | Should -Match '^[a-z0-9-]+-20261204-1905\.json$'
            $leaf.IndexOfAny($windowsInvalid) | Should -Be -1
            $leaf.IndexOfAny([System.IO.Path]::GetInvalidFileNameChars()) | Should -Be -1
        }
        Split-Path -Leaf (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel ':?*' -Now $now) | Should -Be 'azure-20261204-1905.json'
    }
    It 'never produces a reserved Windows device name' {
        $leaf = Split-Path -Leaf (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'CON' -Now ([datetime]'2026-12-04T19:05:00'))
        $leaf | Should -Be 'con-20261204-1905.json'
    }
    It 'shortens long names so the path stays well under the Windows 260-character limit' {
        $leaf = Split-Path -Leaf (Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel ('a' * 200) -ResourceGroupName ('b' * 90) -Now ([datetime]'2026-12-04T19:05:00'))
        $leaf.Length | Should -BeLessOrEqual 140
    }
    It 'uses the platform path separator' {
        $p = Get-SpartanAtlasDefaultInventoryPath -SubscriptionLabel 'x' -Now ([datetime]'2026-12-04T19:05:00')
        $p | Should -Be ('inventories' + [System.IO.Path]::DirectorySeparatorChar + 'x-20261204-1905.json')
    }
}

Describe 'Get-SpartanAtlasNodePath' {
    BeforeEach {
        $script:savedNode = $env:SPARTANATLAS_NODE
        $script:savedNpmNode = $env:npm_node_execpath
    }
    AfterEach {
        $env:SPARTANATLAS_NODE = $script:savedNode
        $env:npm_node_execpath = $script:savedNpmNode
    }
    It 'prefers the Node that started discovery, even in a folder with spaces' {
        $dir = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas node $([guid]::NewGuid())"
        New-Item -ItemType Directory -Path $dir | Out-Null
        try {
            $fake = Join-Path $dir 'node.exe'
            Set-Content -LiteralPath $fake -Value '' -NoNewline
            $env:SPARTANATLAS_NODE = $fake
            $env:npm_node_execpath = $null
            Get-SpartanAtlasNodePath | Should -Be $fake
        }
        finally { Remove-Item -LiteralPath $dir -Recurse -Force }
    }
    It 'falls back to node on PATH when no Node path is set or the path is missing' {
        $env:SPARTANATLAS_NODE = Join-Path ([System.IO.Path]::GetTempPath()) 'spartanatlas-no-such-node'
        $env:npm_node_execpath = $null
        Get-SpartanAtlasNodePath | Should -Be 'node'
    }
}

Describe 'Discovery scripts' {
    It 'are UTF-8 without a byte order mark and parse without errors' {
        $files = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..') -File | Where-Object Extension -In '.ps1', '.psm1') + @(Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.ps1')
        $files.Count | Should -BeGreaterThan 3
        foreach ($f in $files) {
            $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
            ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) | Should -BeFalse -Because $f.Name
            $errors = $null
            [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref] $null, [ref] $errors) | Out-Null
            @($errors).Count | Should -Be 0 -Because $f.Name
        }
    }
    It 'turn off the sign-in broker only outside Windows' {
        foreach ($name in 'Connect-SpartanAtlasAzure.ps1', 'Invoke-SpartanAtlasAzureDiscovery.ps1') {
            $text = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' $name)
            $text | Should -Match '(?s)if \(-not \$IsWindows\) \{\s*try \{ Update-AzConfig -EnableLoginByWam \$false'
        }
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

Describe 'Fix round 1 regressions' {
    # CR-34: a status number inside a name is not a status.
    It 'classifies <Text> as <Kind>' -ForEach @(
        @{ Text = "Resource 'vm-403' was not found"; Kind = 'other' }
        @{ Text = 'The storage account st401 could not be read'; Kind = 'other' }
        @{ Text = 'Status: 503 Service Unavailable while reading vm 429'; Kind = 'other' }
        @{ Text = 'Response status code does not indicate success: 403 (Forbidden).'; Kind = 'permission' }
        @{ Text = 'StatusCode: 403'; Kind = 'permission' }
        @{ Text = 'HTTP 401'; Kind = 'authentication' }
        @{ Text = 'Status: 429 (Too Many Requests)'; Kind = 'throttled' }
        @{ Text = 'Operation returned an invalid status code 429'; Kind = 'throttled' }
    ) {
        $record = try { throw $Text } catch { $_ }
        Get-SpartanAtlasErrorKind -ErrorRecord $record | Should -Be $Kind
    }

    # CR-29: a relative path is resolved by PowerShell, so a PowerShell drive works as the current location.
    It 'writes to a relative path when the current location is a PowerShell drive' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "spartanatlas-drive-$([guid]::NewGuid())"
        New-Item -ItemType Directory -Path $root | Out-Null
        New-PSDrive -Name AtlasTest -PSProvider FileSystem -Root $root | Out-Null
        Push-Location AtlasTest:/
        try {
            $file = [ordered]@{ format = 'spartanatlas.azure-inventory/v1'; resources = @() } | Export-SpartanAtlasAzureInventory -Path 'rel/inv.json'
            $file.FullName | Should -Be (Join-Path $root 'rel' 'inv.json')
            Test-Path -LiteralPath (Join-Path $root 'rel' 'inv.json') | Should -BeTrue
            { [ordered]@{ format = 'x'; resources = @() } | Export-SpartanAtlasAzureInventory -Path 'rel/inv.json' } | Should -Throw '*exists*'
        }
        finally { Pop-Location; Remove-PSDrive -Name AtlasTest -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
