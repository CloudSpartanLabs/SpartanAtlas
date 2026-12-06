#Requires -Version 7.4
# Pester tests for service principal sign-in (unattended runs). No Azure access is
# used: Connect-AzAccount is mocked, and every ID, tenant and secret is made up.

BeforeAll {
    . (Join-Path $PSScriptRoot 'Shared.ps1')
    $script:AppId = '55555555-5555-5555-5555-555555555555'
    $script:TenantId = '33333333-3333-3333-3333-333333333333'
    $script:Secret = 'fictional-secret-Zx9~not.real_0123'
    $script:Thumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'
    $script:SecretVariable = 'SPARTANATLAS_CLIENT_SECRET'
}

Describe 'Connect-SpartanAtlasServicePrincipal' {
    BeforeEach {
        $script:Seen = $null
        Mock -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount {
            # Record what Az was given. The password is read here only to prove it arrived as a SecureString.
            $script:Seen = [pscustomobject]@{
                ServicePrincipal      = [bool]$ServicePrincipal
                Tenant                = $Tenant
                ApplicationId         = $ApplicationId
                CertificateThumbprint = $CertificateThumbprint
                Subscription          = $Subscription
                HasCredential         = $null -ne $Credential
                UserName              = if ($Credential) { $Credential.UserName } else { $null }
                PasswordIsSecure      = if ($Credential) { $Credential.Password -is [securestring] } else { $false }
                PasswordMatches       = if ($Credential) { $Credential.GetNetworkCredential().Password -ceq $script:Secret } else { $false }
                SecretInEnvironment   = [System.Environment]::GetEnvironmentVariable('SPARTANATLAS_CLIENT_SECRET', 'Process')
            }
            [pscustomobject]@{ Context = 'fictional' }
        }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription {
            [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' }
        }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext { }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext {
            [pscustomobject]@{ Subscription = [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production' }; Tenant = [pscustomobject]@{ Id = '33333333-3333-3333-3333-333333333333' } }
        }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { throw 'service principal sign-in must never prompt' }
        [System.Environment]::SetEnvironmentVariable($script:SecretVariable, $null, 'Process')
    }
    AfterEach { [System.Environment]::SetEnvironmentVariable($script:SecretVariable, $null, 'Process') }

    Context 'with a client secret from the environment' {
        BeforeEach { [System.Environment]::SetEnvironmentVariable($script:SecretVariable, $script:Secret, 'Process') }

        It 'signs in with the secret as a SecureString and the application ID as the user name' {
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId
            $script:Seen.ServicePrincipal | Should -BeTrue
            $script:Seen.Tenant | Should -Be $script:TenantId
            $script:Seen.UserName | Should -Be $script:AppId
            $script:Seen.PasswordIsSecure | Should -BeTrue
            $script:Seen.PasswordMatches | Should -BeTrue
            $script:Seen.CertificateThumbprint | Should -BeNullOrEmpty
            $r.Method | Should -Be 'secret'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 1 -Exactly
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Read-Host -Times 0 -Exactly
        }

        It 'removes the secret from the process afterwards' {
            Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId | Out-Null
            [System.Environment]::GetEnvironmentVariable($script:SecretVariable, 'Process') | Should -BeNullOrEmpty
            $env:SPARTANATLAS_CLIENT_SECRET | Should -BeNullOrEmpty
        }

        It 'never shows the secret, the application ID or the tenant in anything it returns or prints' {
            $all = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -Verbose -Debug *>&1
            $text = ($all | ForEach-Object { ($_ | Out-String) + ($_ | ConvertTo-Json -Depth 4 -WarningAction SilentlyContinue) }) -join "`n"
            $text | Should -Not -Match ([regex]::Escape($script:Secret))
            $text | Should -Not -Match $script:AppId
            $text | Should -Not -Match $script:TenantId
            $text | Should -Match 'Atlas Fictional Production'
        }

        It 'returns only the sign-in method and the selected subscription' {
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId
            @($r.PSObject.Properties.Name) | Should -Be @('Method', 'SubscriptionCount', 'SubscriptionName')
            $r.SubscriptionName | Should -Be 'Atlas Fictional Production'
            $r.SubscriptionCount | Should -Be 1
        }

        It 'removes the secret and hides the details when sign-in fails' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount {
                throw "AADSTS7000215: Invalid client secret provided for app '55555555-5555-5555-5555-555555555555' in tenant 33333333-3333-3333-3333-333333333333. Trace ID: 66666666-6666-6666-6666-666666666666"
            }
            $err = $null
            try { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId } catch { $err = $_ }
            $err.Exception.Message | Should -Match '^SpartanAtlas: service principal sign-in failed\. Microsoft Entra error AADSTS7000215\.'
            $err.Exception.Message | Should -Match 'client secret is current'
            ($err | Out-String) | Should -Not -Match ([regex]::Escape($script:Secret))
            ($err | Out-String) | Should -Not -Match "$($script:AppId)|$($script:TenantId)|66666666"
            $err.Exception.InnerException | Should -BeNullOrEmpty -Because 'the original error names the application and tenant'
            [System.Environment]::GetEnvironmentVariable($script:SecretVariable, 'Process') | Should -BeNullOrEmpty
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
        }

        It 'removes the secret even when a parameter is wrong' {
            { Connect-SpartanAtlasServicePrincipal -ApplicationId 'not-a-guid' -Tenant $script:TenantId } | Should -Throw '*-ApplicationId*'
            [System.Environment]::GetEnvironmentVariable($script:SecretVariable, 'Process') | Should -BeNullOrEmpty
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'uses the certificate, not the secret, when both are given, and still removes the secret' {
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -CertificateThumbprint $script:Thumbprint
            $r.Method | Should -Be 'certificate'
            $script:Seen.HasCredential | Should -BeFalse
            [System.Environment]::GetEnvironmentVariable($script:SecretVariable, 'Process') | Should -BeNullOrEmpty
        }

        It 'selects the given subscription at sign-in without listing the others' {
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -SubscriptionId $script:Sub0
            $script:Seen.Subscription | Should -Be $script:Sub0
            $r.SubscriptionCount | Should -Be 1
            $r.SubscriptionName | Should -Be 'Atlas Fictional Production'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 0 -Exactly
        }

        It 'rejects a -SubscriptionId that is not one subscription ID' {
            { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -SubscriptionId 'Atlas Fictional Production' } | Should -Throw '*not a subscription ID*'
            { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -SubscriptionId "$($script:Sub0),$($script:Sub1)" } | Should -Throw '*selects one subscription*'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'selects the only enabled subscription' {
            Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId | Out-Null
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 1 -Exactly -ParameterFilter { $SubscriptionObject.Name -eq 'Atlas Fictional Production' }
        }

        It 'selects nothing, and asks nothing, when several subscriptions are visible' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription {
                [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' }
                [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Atlas Fictional Shared'; State = 'Enabled' }
                [pscustomobject]@{ Id = '44444444-4444-4444-4444-444444444444'; Name = 'Atlas Fictional Retired'; State = 'Disabled' }
            }
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId
            $r.SubscriptionCount | Should -Be 2
            $r.SubscriptionName | Should -BeNullOrEmpty
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 0 -Exactly
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Read-Host -Times 0 -Exactly
        }

        It 'explains when the service principal can see no enabled subscription' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription { }
            { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId } | Should -Throw '*cannot see any enabled subscription*Reader*'
        }

        It 'accepts a tenant given as a domain name' {
            Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant 'atlas-fictional.example' | Out-Null
            $script:Seen.Tenant | Should -Be 'atlas-fictional.example'
        }
    }

    Context 'without a client secret' {
        It 'stops with a clear message and does not prompt or call Azure' {
            { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId } |
                Should -Throw '*needs a client secret in the environment variable SPARTANATLAS_CLIENT_SECRET, or a certificate given with -CertificateThumbprint*'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Read-Host -Times 0 -Exactly
        }

        It 'treats a blank secret as missing' {
            [System.Environment]::SetEnvironmentVariable($script:SecretVariable, '   ', 'Process')
            { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId } | Should -Throw '*needs a client secret*'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'signs in with a certificate thumbprint' {
            $r = Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -CertificateThumbprint $script:Thumbprint
            $script:Seen.ServicePrincipal | Should -BeTrue
            $script:Seen.ApplicationId | Should -Be $script:AppId
            $script:Seen.CertificateThumbprint | Should -Be $script:Thumbprint
            $script:Seen.Tenant | Should -Be $script:TenantId
            $script:Seen.HasCredential | Should -BeFalse
            $r.Method | Should -Be 'certificate'
        }

        It 'accepts a thumbprint copied with spaces, colons or lower case' {
            Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -CertificateThumbprint 'ab cd ef 01 23 45 67 89 ab cd ef 01 23 45 67 89 ab cd ef 01' | Out-Null
            $script:Seen.CertificateThumbprint | Should -Be $script:Thumbprint
            Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -CertificateThumbprint 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01' | Out-Null
            $script:Seen.CertificateThumbprint | Should -Be $script:Thumbprint
        }

        It 'rejects <Name>' -ForEach @(
            @{ Name = 'a thumbprint that is too short'; Arguments = @{ ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = 'ABCDEF' }; Message = '*not a certificate thumbprint*' }
            @{ Name = 'a thumbprint that is not hexadecimal'; Arguments = @{ ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = ('Z' * 40) }; Message = '*not a certificate thumbprint*' }
            @{ Name = 'a missing application ID'; Arguments = @{ Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = '*needs -ApplicationId*' }
            @{ Name = 'an application ID that is not a GUID'; Arguments = @{ ApplicationId = 'atlas-app'; Tenant = '33333333-3333-3333-3333-333333333333'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = '*needs -ApplicationId*' }
            @{ Name = 'a missing tenant'; Arguments = @{ ApplicationId = '55555555-5555-5555-5555-555555555555'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = '*needs -Tenant*' }
            @{ Name = 'a tenant that is neither an ID nor a domain'; Arguments = @{ ApplicationId = '55555555-5555-5555-5555-555555555555'; Tenant = 'atlas fictional;x'; CertificateThumbprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }; Message = '*needs -Tenant*' }
        ) {
            { Connect-SpartanAtlasServicePrincipal @Arguments } | Should -Throw $Message
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'points at the certificate when certificate sign-in fails' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount { throw 'No certificate was found in the certificate store with thumbprint ABCDEF0123456789ABCDEF0123456789ABCDEF01' }
            $err = $null
            try { Connect-SpartanAtlasServicePrincipal -ApplicationId $script:AppId -Tenant $script:TenantId -CertificateThumbprint $script:Thumbprint } catch { $err = $_ }
            $err.Exception.Message | Should -Match 'certificate is installed for this user'
            $err.Exception.Message | Should -Not -Match $script:Thumbprint
        }
    }
}

Describe 'Sign-in script' {
    BeforeAll {
        $script:ConnectPath = Join-Path $PSScriptRoot '..' 'Connect-SpartanAtlasAzure.ps1'
        $script:ConnectAst = [System.Management.Automation.Language.Parser]::ParseFile($script:ConnectPath, [ref] $null, [ref] $null)
        $script:ConnectText = Get-Content -Raw -LiteralPath $script:ConnectPath
    }
    It 'has the service principal parameters and none that could carry a secret' {
        $names = @($script:ConnectAst.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath })
        foreach ($name in 'ServicePrincipal', 'ApplicationId', 'Tenant', 'CertificateThumbprint', 'SubscriptionId', 'UserName', 'UseDeviceAuthentication') { $names | Should -Contain $name }
        @($names | Where-Object { $_ -match 'secret|password|credential|key|token' }).Count | Should -Be 0
    }
    It 'handles service principal sign-in before any prompt' {
        $branch = $script:ConnectText.IndexOf('if ($ServicePrincipal) {')
        $branch | Should -BeGreaterThan 0
        $script:ConnectText.IndexOf('Read-Host') | Should -BeGreaterThan $branch
        $script:ConnectText.Substring($branch, $script:ConnectText.IndexOf('while (-not (Test-SpartanAtlasUserName') - $branch) | Should -Match '(?s)Connect-SpartanAtlasServicePrincipal.*\n    return\n\}'
    }
    It 'never reads the secret itself and never prints the application or tenant' {
        $script:ConnectText | Should -Not -Match 'GetEnvironmentVariable'
        @([regex]::Matches($script:ConnectText, '(?m)^.*Write-Host.*$') | Where-Object { $_.Value -match '\$ApplicationId|\$Tenant|\$CertificateThumbprint|CLIENT_SECRET' }).Count | Should -Be 0
    }
    It 'keeps interactive sign-in as it was' {
        $script:ConnectText | Should -Match ([regex]::Escape('$signIn = @{ AccountId = $UserName; SkipContextPopulation = $true }'))
        $script:ConnectText | Should -Match ([regex]::Escape('Connect-AzAccount @signIn -WarningAction SilentlyContinue | Out-Null'))
    }
    It 'mentions the new discovery options after sign-in' {
        foreach ($option in '-Governance', '-AllSubscriptions', '-ManagementGroupId', '-Tag ') { $script:ConnectText | Should -Match ([regex]::Escape($option)) }
    }
}

Describe 'Sign-in without a secret' {
    BeforeEach {
        $script:Seen = [System.Collections.Generic.List[object]]::new()
        Mock -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount {
            $script:Seen.Add([pscustomobject]@{ Keys = @($PesterBoundParameters.Keys | Sort-Object); Identity = [bool]$Identity; AccountId = $AccountId; Subscription = $Subscription; Tenant = $Tenant; Device = [bool]$UseDeviceAuthentication; ServicePrincipal = [bool]$ServicePrincipal; HasCredential = $null -ne $Credential })
        }
        $script:Visible = @(
            [pscustomobject]@{ Id = '11111111-1111-1111-1111-111111111111'; Name = 'Atlas Fictional Shared'; State = 'Enabled' }
            [pscustomobject]@{ Id = '44444444-4444-4444-4444-444444444444'; Name = 'Atlas Fictional Retired'; State = 'Disabled' }
            [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production'; State = 'Enabled' }
        )
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription { $script:Visible }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext { }
        $script:Context = [pscustomobject]@{ Account = [pscustomobject]@{ Id = 'adelev@contoso.example'; Type = 'User' }; Subscription = [pscustomobject]@{ Id = '00000000-0000-0000-0000-000000000000'; Name = 'Atlas Fictional Production' }; Tenant = [pscustomobject]@{ Id = '33333333-3333-3333-3333-333333333333' } }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Get-AzContext { $script:Context }
        Mock -ModuleName SpartanAtlas.AzureDiscovery Read-Host { throw 'this sign-in must never prompt' }
    }

    Context 'Connect-SpartanAtlasManagedIdentity' {
        It 'uses the system-assigned identity when no client ID is given, with no secret and no tenant' {
            $r = Connect-SpartanAtlasManagedIdentity -SubscriptionId $script:Sub0
            $script:Seen.Count | Should -Be 1
            $script:Seen[0].Identity | Should -BeTrue
            $script:Seen[0].AccountId | Should -BeNullOrEmpty
            $script:Seen[0].Subscription | Should -Be $script:Sub0
            $script:Seen[0].Keys | Should -Be @('ErrorAction', 'Identity', 'Subscription', 'WarningAction')
            $r.Method | Should -Be 'systemAssignedIdentity'
            $r.SubscriptionName | Should -Be 'Atlas Fictional Production'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Get-AzSubscription -Times 0 -Exactly
        }

        It 'uses the user-assigned identity with the given client ID' {
            $r = Connect-SpartanAtlasManagedIdentity -ClientId $script:AppId
            $script:Seen[0].Identity | Should -BeTrue
            $script:Seen[0].AccountId | Should -Be $script:AppId
            $script:Seen[0].HasCredential | Should -BeFalse
            $r.Method | Should -Be 'userAssignedIdentity'
            $r.SubscriptionCount | Should -Be 2 -Because 'a disabled subscription is not counted'
            $r.SubscriptionName | Should -BeNullOrEmpty -Because 'with two to choose from, none is selected'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 0 -Exactly
            ($r | ConvertTo-Json) | Should -Not -Match $script:AppId
        }

        It 'selects the only subscription the identity can see' {
            $script:Visible = @($script:Visible[2])
            $r = Connect-SpartanAtlasManagedIdentity
            $r.SubscriptionCount | Should -Be 1
            $r.SubscriptionName | Should -Be 'Atlas Fictional Production'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 1 -Exactly
        }

        It 'refuses a client ID that is not a GUID before contacting anything' {
            { Connect-SpartanAtlasManagedIdentity -ClientId 'my-identity' } | Should -Throw '*-ManagedIdentityClientId*GUID*'
            { Connect-SpartanAtlasManagedIdentity -SubscriptionId 'Atlas Fictional Production' } | Should -Throw '*not a subscription ID*'
            $script:Seen.Count | Should -Be 0
        }

        It 'explains a failure without repeating what Azure said' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount { throw "ManagedIdentityCredential authentication unavailable. AADSTS700016: identity $($script:AppId) not found in tenant 33333333-3333-3333-3333-333333333333 at http://169.254.169.254/metadata" }
            $err = $null
            try { Connect-SpartanAtlasManagedIdentity -ClientId $script:AppId } catch { $err = $_ }
            $err.Exception.Message | Should -Match 'managed identity sign-in failed\. Microsoft Entra error AADSTS700016\.'
            $err.Exception.Message | Should -Match 'user-assigned identity with this client ID is attached'
            $err.Exception.Message | Should -Not -Match "$($script:AppId)|33333333|169\.254"
        }

        It 'says so when the identity can see no subscription' {
            $script:Visible = @($script:Visible[1])
            { Connect-SpartanAtlasManagedIdentity } | Should -Throw '*this managed identity cannot see any enabled subscription*Reader*'
        }
    }

    Context 'Use-SpartanAtlasExistingSession' {
        It 'never signs in, and reports the subscription the session has' {
            $r = Use-SpartanAtlasExistingSession
            $script:Seen.Count | Should -Be 0
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 0 -Exactly
            $r.Method | Should -Be 'existingSession'
            $r.AccountType | Should -Be 'User'
            $r.SubscriptionName | Should -Be 'Atlas Fictional Production'
            ($r | ConvertTo-Json) | Should -Not -Match 'contoso|33333333'
        }

        It 'selects the subscription that was asked for' {
            Use-SpartanAtlasExistingSession -SubscriptionId $script:Sub1 | Out-Null
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext -Times 1 -Exactly -ParameterFilter { $Subscription -eq $script:Sub1 }
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'stops when there is no session, or a context without an account' {
            $script:Context = $null
            { Use-SpartanAtlasExistingSession } | Should -Throw '*found no Azure session*Sign in first*'
            $script:Context = [pscustomobject]@{ Account = $null; Subscription = $null }
            { Use-SpartanAtlasExistingSession } | Should -Throw '*found no Azure session*'
            Should -Invoke -ModuleName SpartanAtlas.AzureDiscovery Connect-AzAccount -Times 0 -Exactly
        }

        It 'explains when the session cannot select the subscription, without Azure text' {
            Mock -ModuleName SpartanAtlas.AzureDiscovery Set-AzContext { throw "Please provide a valid tenant or a valid subscription. Account adelev@contoso.example" }
            $err = $null
            try { Use-SpartanAtlasExistingSession -SubscriptionId $script:Sub1 } catch { $err = $_ }
            $err.Exception.Message | Should -Match 'cannot select that subscription'
            $err.Exception.Message | Should -Not -Match 'contoso'
        }

        It 'reports no subscription when the session has none selected' {
            $script:Context = [pscustomobject]@{ Account = [pscustomobject]@{ Id = 'x'; Type = 'ServicePrincipal' }; Subscription = $null }
            $r = Use-SpartanAtlasExistingSession
            $r.SubscriptionName | Should -BeNullOrEmpty
            $r.AccountType | Should -Be 'ServicePrincipal'
        }
    }
}
