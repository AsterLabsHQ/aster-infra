#Requires -Version 7.4

$ErrorActionPreference = 'Stop'
$previousEnvironment = @{}
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$fixtureSource = Join-Path $PSScriptRoot 'keycloak'
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$runtime = Join-Path $repo ".ones-keycloak-$suffix"
$project = "onesoidc$suffix"
$database = 'ones_oidc_acceptance'
$tls = Join-Path $runtime 'tls'
$realm = Join-Path $runtime 'realm'
$ones = Join-Path $runtime 'ones.exe'
$browser = Join-Path $runtime 'fixture.exe'
$emptyEnv = Join-Path $runtime 'compose.env'
$compose = @('compose', '--project-name', $project, '--env-file', $emptyEnv, '-f', (Join-Path $fixtureSource 'compose.yaml'))
$ownsComposeProject = $false
$ownsRuntime = $false
$server = $null
$uuidV7 = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'

function Set-FixtureEnvironment([string]$name, $value) {
    if (!$previousEnvironment.ContainsKey($name)) {
        $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    [Environment]::SetEnvironmentVariable($name, $value, 'Process')
}

function Get-FixturePorts {
    $listeners = [System.Collections.Generic.List[System.Net.Sockets.TcpListener]]::new()
    try {
        1..4 | ForEach-Object {
            $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
            $listener.Start()
            $listeners.Add($listener)
            $listener.LocalEndpoint.Port
        }
    } finally {
        foreach ($listener in $listeners) { $listener.Stop() }
    }
}

function Invoke-FixtureCompose {
    & docker @compose @args
    if ($LASTEXITCODE) { throw "Isolated Compose operation failed (exit $LASTEXITCODE)" }
}

function Read-FixtureDatabase([string]$query) {
    $result = Invoke-FixtureCompose exec -T database psql -X -U ones -d $database -A -t -v ON_ERROR_STOP=1 -c $query
    return ($result -join "`n").Trim()
}

function Invoke-FixtureOnes {
    & $ones @args
    if ($LASTEXITCODE) { throw "Isolated Ones command failed (exit $LASTEXITCODE)" }
}

function New-FixtureTenant([string]$slug, [string]$name, [string]$login) {
    # The CLI also prints a one-time setup link. Keep the full output off the console.
    $created = (Invoke-FixtureOnes 'create-tenant' $slug $name $login 'Fixture Administrator') -join "`n"
    $ids = [regex]::Match($created, "(?m)^tenant: ($uuidV7)\r?\nmember: ($uuidV7)\r?$")
    if (!$ids.Success) { throw 'The tenant creation command did not return UUIDv7 identifiers' }
    return @{tenant = $ids.Groups[1].Value; member = $ids.Groups[2].Value}
}

function Invoke-FixtureBrowser([string]$command) {
    & $browser $command $tls
    if ($LASTEXITCODE) { throw "Isolated OIDC $command failed (exit $LASTEXITCODE)" }
}

try {
    [void](New-Item -ItemType Directory -Path $runtime)
    $ownsRuntime = $true
    [void](New-Item -ItemType Directory -Path $tls, $realm)
    New-Item -ItemType File -Path $emptyEnv | Out-Null
    $providerPort, $dbPort, $apiPort, $httpsPort = Get-FixturePorts
    $issuer = "https://localhost:$providerPort/realms/ones-fixture"
    $redirect = "https://127.0.0.1:$httpsPort/open/v1/auth/oidc/callback"
    $clientSecret = [Guid]::NewGuid().ToString('N')
    $dbPassword = [Guid]::NewGuid().ToString('N')
    $userPassword = [Guid]::NewGuid().ToString('N')
    $providerAdminPassword = [Guid]::NewGuid().ToString('N')
    $subject = [Guid]::NewGuid().ToString()
    @{
        realm = 'ones-fixture'; enabled = $true; sslRequired = 'all'; loginTheme = 'keycloak'
        clients = @(@{
            clientId = 'ones-fixture'; protocol = 'openid-connect'; enabled = $true
            publicClient = $false; clientAuthenticatorType = 'client-secret'; secret = $clientSecret
            standardFlowEnabled = $true; implicitFlowEnabled = $false; directAccessGrantsEnabled = $false
            redirectUris = @($redirect)
            attributes = @{
                'pkce.code.challenge.method' = 'S256'
                'backchannel.logout.url' = "https://host.docker.internal:$httpsPort/open/v1/auth/oidc/backchannel-logout"
                'backchannel.logout.session.required' = 'true'
            }
        })
        users = @(@{
            id = $subject; username = 'ones-fixture'; enabled = $true
            firstName = 'Ones'; lastName = 'Fixture'; email = 'ones-fixture@example.test'; emailVerified = $true
            credentials = @(@{ type = 'password'; value = $userPassword; temporary = $false })
        })
    } | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $realm 'ones-fixture-realm.json') -Encoding utf8

    Push-Location (Join-Path $repo 'backend')
    try {
        & go build -o $browser (Join-Path $fixtureSource 'browser.go')
        if ($LASTEXITCODE) { throw 'Could not build the isolated OIDC browser fixture' }
        & go build -o $ones ./cmd/ones
        if ($LASTEXITCODE) { throw 'Could not build Ones' }
    } finally { Pop-Location }
    Invoke-FixtureBrowser 'certs'

    # Ignore any shared workspace configuration, including database, app token and workers.
    Get-ChildItem Env:ONES_* | ForEach-Object { Set-FixtureEnvironment $_.Name $null }
    $environment = @{
        ONES_KEYCLOAK_FIXTURE_DIR = $runtime
        ONES_KEYCLOAK_FIXTURE_PORT = "$providerPort"
        ONES_KEYCLOAK_FIXTURE_DB_PORT = "$dbPort"
        ONES_KEYCLOAK_FIXTURE_DB_PASSWORD = $dbPassword
        ONES_KEYCLOAK_FIXTURE_USER_PASSWORD = $userPassword
        ONES_KEYCLOAK_FIXTURE_ADMIN_PASSWORD = $providerAdminPassword
        ONES_KEYCLOAK_FIXTURE_SUBJECT = $subject
        ONES_KEYCLOAK_FIXTURE_HTTPS_ADDR = "127.0.0.1:$httpsPort"
        ONES_DATABASE_URL = "postgres://ones:${dbPassword}@127.0.0.1:$dbPort/${database}?sslmode=disable"
        ONES_HTTP_ADDR = "127.0.0.1:$apiPort"
        ONES_MIGRATION_TIMEOUT = '90s'
        ONES_WORKFLOW_JOBS = 'external'
        ONES_OIDC_ISSUER = $issuer
        ONES_OIDC_CLIENT_ID = 'ones-fixture'
        ONES_OIDC_CLIENT_SECRET = $clientSecret
        ONES_OIDC_REDIRECT_URL = $redirect
        ONES_OIDC_CA_FILE = (Join-Path $tls 'ca.pem')
    }
    foreach ($entry in $environment.GetEnumerator()) { Set-FixtureEnvironment $entry.Key $entry.Value }
    $ownsComposeProject = $true
    Invoke-FixtureCompose up -d --wait --wait-timeout 90
    Invoke-FixtureBrowser 'discover'
    Invoke-FixtureOnes 'migrate'
    $identity = New-FixtureTenant 'oidc-fixture' 'OIDC test tenant' 'oidc-fixture-admin'
    $otherIdentity = New-FixtureTenant 'oidc-unbound' 'Unbound OIDC test tenant' 'oidc-unbound-admin'
    $identity.user = Read-FixtureDatabase "SELECT user_id FROM tenant_members WHERE tenant_id = '$($identity.tenant)' AND id = '$($identity.member)'"
    if ($identity.user -cnotmatch "^$uuidV7$") {
        throw 'The OIDC fixture member has no UUIDv7 account identifier'
    }
    Invoke-FixtureOnes 'bind-member-oidc' $identity.tenant $identity.member $issuer $subject
    Set-FixtureEnvironment 'ONES_KEYCLOAK_FIXTURE_TENANT' $identity.tenant
    Set-FixtureEnvironment 'ONES_KEYCLOAK_FIXTURE_MEMBER' $identity.member
    Set-FixtureEnvironment 'ONES_KEYCLOAK_FIXTURE_OTHER_TENANT' $otherIdentity.tenant

    $server = Start-Process -FilePath $ones -ArgumentList 'serve' -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $runtime 'ones.stdout') -RedirectStandardError (Join-Path $runtime 'ones.stderr')
    Invoke-FixtureBrowser 'login'
    $linkedCount = Read-FixtureDatabase @"
SELECT json_build_object('total', count(*), 'revoked', count(*) FILTER (WHERE session.revoked_at IS NOT NULL))
FROM member_sessions session
JOIN tenant_members member ON (session.tenant_id, session.member_id) = (member.tenant_id, member.id)
JOIN member_oidc_identities identity ON (session.issuer, session.subject, member.user_id) = (identity.issuer, identity.subject, identity.user_id)
JOIN users account ON account.id = identity.user_id
WHERE session.tenant_id = '$($identity.tenant)' AND session.member_id = '$($identity.member)'
    AND account.id = '$($identity.user)' AND identity.issuer = '$issuer' AND identity.subject = '$subject'
    AND account.last_login_at IS NOT NULL AND member.last_login_at IS NOT NULL
"@ | ConvertFrom-Json
    $sessionCount = Read-FixtureDatabase 'SELECT count(*) FROM member_sessions'
    if ($linkedCount.total -ne 3 -or $linkedCount.revoked -ne 2 -or $sessionCount -ne '3') {
        throw 'Expected three linked sessions and exactly two revocations in PostgreSQL'
    }
    Write-Output 'PostgreSQL confirmed three sessions linked to the expected member and account, with only the two targeted sessions revoked.'
} catch {
    if ($server) {
        $log = Join-Path $runtime 'ones.stderr'
        if (Test-Path -LiteralPath $log -PathType Leaf) {
            # Only emit the documented structured process/access fields needed for diagnosis.
            Get-Content -LiteralPath $log -Tail 15 | ForEach-Object {
                $entry = $_ | ConvertFrom-Json -ErrorAction SilentlyContinue
                if ($entry) { Write-Warning "Ones event=$($entry.event) operation=$($entry.operation) route=$($entry.route) status=$($entry.status) code=$($entry.error_code)" }
            }
        }
    }
    throw
} finally {
    try {
        if ($server -and !$server.HasExited) { $server.Kill(); [void]$server.WaitForExit(10000) }
        if ($ownsComposeProject) { Invoke-FixtureCompose down --volumes --remove-orphans }
    } finally {
        foreach ($entry in $previousEnvironment.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
        }
        if ($ownsRuntime -and (Test-Path -LiteralPath $runtime)) {
            $resolved = (Resolve-Path -LiteralPath $runtime).Path
            $fixtureItem = Get-Item -LiteralPath $resolved -Force
            if ((Split-Path -Parent $resolved) -ne $repo -or (Split-Path -Leaf $resolved) -ne ".ones-keycloak-$suffix" -or
                ($fixtureItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
                throw 'Refusing to remove a directory outside the generated fixture location'
            }
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
