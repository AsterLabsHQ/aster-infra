#Requires -Version 7.4
param([string]$ServerRoot = (Join-Path $PSScriptRoot '../../../aster-server'))

$ErrorActionPreference = 'Stop'
$serverCommand = & (Join-Path $PSScriptRoot 'server-command.ps1') -ServerRoot $ServerRoot
$previousEnvironment = @{}
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$fixtureSource = Join-Path $PSScriptRoot 'webhook'
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$project = "oneswebhook$suffix"
$networkName = '{0}_fixture' -f $project
$database = "ones_webhook_$suffix"
$runtime = Join-Path $repo ".ones-webhook-$suffix"
$tls = Join-Path $runtime 'tls'
$fixture = Join-Path $runtime 'webhook-fixture.exe'
$emptyEnv = Join-Path $runtime 'compose.env'
$compose = @('compose', '--project-name', $project, '--env-file', $emptyEnv, '-f', (Join-Path $fixtureSource 'compose.yaml'))
$ownsProject = $false
$ownsRuntime = $false

function Set-FixtureEnvironment([string]$name, $value) {
    if (!$previousEnvironment.ContainsKey($name)) {
        $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    [Environment]::SetEnvironmentVariable($name, $value, 'Process')
}

function Invoke-FixtureDocker {
    & docker --host $dockerEndpoint @args
    if ($LASTEXITCODE) { throw "Isolated Docker operation failed (exit $LASTEXITCODE)" }
}

function Invoke-FixtureCompose {
    Invoke-FixtureDocker @compose @args
}

function Assert-FixtureNetwork([string[]]$services) {
    $network = (Invoke-FixtureDocker network inspect --format '{{json .}}' $networkName) | ConvertFrom-Json -AsHashtable
    if ($network.Internal -ne $true -or $network.EnableIPv6 -ne $false -or $network.Driver -cne 'bridge' -or
        $network.Labels['com.docker.compose.project'] -cne $project -or
        $network.IPAM.Config.Count -ne 1 -or $network.IPAM.Config[0].Subnet -cne $subnet -or
        $network.Options['com.docker.network.bridge.inhibit_ipv4'] -cne 'true') {
        throw 'The fixture must own its internal-only bridge and the expected lab subnet'
    }

    $ids = @()
    foreach ($service in $services) {
        $id = (Invoke-FixtureCompose ps --all --quiet $service)
        if ($id -cnotmatch '^[0-9a-f]{64}$') { throw "Expected one fixture container for $service" }
        $container = (Invoke-FixtureDocker inspect --format '{{json .}}' $id) | ConvertFrom-Json -AsHashtable
        if ($container.Config.Labels['com.docker.compose.project'] -cne $project -or
            $container.Config.Labels['com.docker.compose.service'] -cne $service -or
            $container.HostConfig.NetworkMode -cne $networkName -or
            $container.HostConfig.PortBindings.Count -or
            $container.NetworkSettings.Networks.Count -ne 1 -or
            !$container.NetworkSettings.Networks.Contains($networkName)) {
            throw "The fixture container for $service is not confined to the internal bridge"
        }
        $ids += $id
    }
    if (@($network.Containers.Keys | Where-Object { $_ -and $_ -notin $ids }).Count) {
        throw 'Unexpected container attached to the fixture bridge'
    }
}

try {
    $dockerEndpoint = if ($env:DOCKER_HOST -and !$env:DOCKER_CONTEXT) {
        $env:DOCKER_HOST
    } else {
        & docker context inspect --format '{{(index .Endpoints "docker").Host}}'
        if ($LASTEXITCODE) { throw 'Could not inspect the active Docker context' }
    }
    if ($dockerEndpoint -cnotin @('npipe:////./pipe/docker_engine', 'npipe:////./pipe/dockerDesktopLinuxEngine')) {
        throw 'This fixture requires a local Windows Docker Desktop context'
    }
    Set-FixtureEnvironment 'DOCKER_CONTEXT' $null
    $engine = (Invoke-FixtureDocker version --format '{{.Server.Version}} {{.Server.Os}} {{.Server.Arch}}').Split(' ')
    if ($engine.Count -ne 3 -or $engine[1] -cne 'linux' -or $engine[2] -cnotin @('amd64', 'arm64')) {
        throw 'This fixture requires a local Linux Docker engine with an amd64 or arm64 architecture'
    }
    foreach ($image in @('postgres:17-alpine', 'alpine:latest')) {
        $architecture = Invoke-FixtureDocker image inspect --format '{{.Architecture}}' $image
        if ($architecture -cne $engine[2]) { throw "Install a local $($engine[2]) image for $image first" }
    }

    [void](New-Item -ItemType Directory -Path $runtime)
    $ownsRuntime = $true
    New-Item -ItemType Directory -Path $tls | Out-Null
    New-Item -ItemType File -Path $emptyEnv | Out-Null

    Push-Location (Resolve-Path -LiteralPath $ServerRoot).Path
    try {
        Set-FixtureEnvironment 'GOOS' 'windows'
        Set-FixtureEnvironment 'GOARCH' (& go env GOHOSTARCH)
        Set-FixtureEnvironment 'CGO_ENABLED' '0'
        $goSource = Join-Path $fixtureSource 'fixture.go'
        & go build -mod=readonly -o $fixture $goSource
        if ($LASTEXITCODE) { throw 'Could not build the host Webhook certificate fixture' }
        & $fixture tls $tls
        if ($LASTEXITCODE) { throw 'Could not generate the fixture CA and server certificate' }

        Set-FixtureEnvironment 'GOOS' 'linux'
        Set-FixtureEnvironment 'GOARCH' $engine[2]
        & go build -mod=readonly -o (Join-Path $runtime 'webhook-fixture') $goSource
        if ($LASTEXITCODE) { throw 'Could not build the Linux Webhook fixture' }
        & go build -mod=readonly -o (Join-Path $runtime 'ones') $serverCommand
        if ($LASTEXITCODE) { throw 'Could not build the Linux Ones binary' }
    } finally { Pop-Location }

    # These public-class addresses belong only to the isolated fixture bridge
    # during the run. No DNS answers or routes are installed outside it.
    $prefix = Get-Random -Minimum 0 -Maximum 16
    $firstAddress = $prefix * 16
    $subnet = "192.0.1.$firstAddress/28"
    $receiverIP = "192.0.1.$($firstAddress + 14)"
    $ownerPassword = [guid]::NewGuid().ToString('N')
    $runtimePassword = [guid]::NewGuid().ToString('N')
    $tokenBytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
    $apiToken = 'ones_pat_' + [Convert]::ToBase64String($tokenBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $signingKey = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $settings = @{
        ONES_WEBHOOK_FIXTURE_DIR = $runtime
        ONES_WEBHOOK_FIXTURE_DATABASE = $database
        ONES_WEBHOOK_FIXTURE_OWNER_PASSWORD = $ownerPassword
        ONES_WEBHOOK_FIXTURE_OWNER_DSN = 'postgres://ones:{0}@database:5432/{1}?sslmode=disable' -f $ownerPassword, $database
        ONES_WEBHOOK_FIXTURE_RUNTIME_DSN = 'postgres://ones_webhook_runtime:{0}@database:5432/{1}?sslmode=disable' -f $runtimePassword, $database
        ONES_WEBHOOK_FIXTURE_API_TOKEN = $apiToken
        ONES_WEBHOOK_FIXTURE_SIGNING_KEY = $signingKey
        ONES_WEBHOOK_FIXTURE_SUBNET = $subnet
        ONES_WEBHOOK_FIXTURE_DYNAMIC_RANGE = "192.0.1.$firstAddress/29"
        ONES_WEBHOOK_FIXTURE_GATEWAY = "192.0.1.$($firstAddress + 1)"
        ONES_WEBHOOK_FIXTURE_RECEIVER_IP = $receiverIP
    }
    foreach ($setting in $settings.GetEnumerator()) { Set-FixtureEnvironment $setting.Key $setting.Value }
    $spec = (Invoke-FixtureCompose config --format json) | ConvertFrom-Json -AsHashtable
    if ($spec.networks.Count -ne 1 -or $spec.networks.fixture.internal -ne $true -or
        $spec.networks.fixture.name -cne $networkName -or $spec.networks.fixture.external -or
        $spec.networks.fixture.enable_ipv6 -or
        $spec.networks.fixture.driver_opts['com.docker.network.bridge.inhibit_ipv4'] -cne 'true' -or
        @($spec.services.Values | Where-Object { $_.ports -or $_.extra_hosts -or $_.network_mode -or
            $_.networks.Count -ne 1 -or !$_.networks.Contains('fixture') }).Count) {
        throw 'Fixture Compose configuration requests unexpected network access'
    }
    $ownsProject = $true
    Invoke-FixtureCompose up --detach --wait --wait-timeout 60 database
    Assert-FixtureNetwork @('database')

    Invoke-FixtureCompose run --rm --no-deps migration migrate
    # The CLI also prints a one-time setup link. Keep the full output off the console.
    $created = (Invoke-FixtureCompose run --rm --no-deps migration create-tenant `
        'webhook-fixture' 'Webhook fixture tenant' --owner-login 'webhook-admin' --owner-name 'Webhook fixture administrator') -join "`n"
    $uuidV7 = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    $ids = [regex]::Match($created, "(?m)^tenant: ($uuidV7)\r?\nmember: ($uuidV7)\r?$")
    if (!$ids.Success) { throw 'Could not read the isolated UUIDv7 tenant and member identifiers' }
    $tenantId = $ids.Groups[1].Value
    $memberId = $ids.Groups[2].Value

    # Bootstrap only the disposable owner credential. The API resolves it through the member token store.
    $tokenId = '01900000-0000-7000-8000-000000000001'
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($apiToken)))
    $provisionToken = @"
INSERT INTO member_access_tokens (id, tenant_id, member_id, name, digest, issued_by_member_id, expires_at)
VALUES ('$tokenId', '$tenantId', '$memberId', 'Webhook acceptance', decode('$digest', 'hex'), '$memberId', clock_timestamp() + interval '1 hour');
"@
    Invoke-FixtureCompose exec -T database psql -X -U ones -d $database -v ON_ERROR_STOP=1 -c $provisionToken

    $provisionRole = "CREATE ROLE ones_webhook_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$runtimePassword';"
    Invoke-FixtureCompose exec -T database psql -X -U ones -d $database -v ON_ERROR_STOP=1 -c $provisionRole
    Get-Content -Raw -LiteralPath (Join-Path $repo 'deploy/postgres/provision-runtime.sql') |
        & docker --host $dockerEndpoint @compose exec -T database psql -X -U ones -d $database -v ON_ERROR_STOP=1 -v app_schema=public -v runtime_role=ones_webhook_runtime
    if ($LASTEXITCODE) { throw 'Could not provision the isolated runtime database role' }

    Invoke-FixtureCompose create receiver api worker exercise
    Assert-FixtureNetwork @('database', 'receiver', 'api', 'worker', 'exercise')
    Invoke-FixtureCompose start receiver exercise
    # Inspect only the fixture's local routing table and DNS alias.
    $networkProbe = @'
test -z "$(ip -4 route show default)"
test -z "$(ip -6 route show default)"
matches=$(nslookup receiver.webhook.test | awk '/^Name:/ { answer=1; next } answer && /^Address:/ { print $2 }')
test "$matches" = "$1"
'@
    Invoke-FixtureCompose exec -T exercise /bin/sh -ec $networkProbe probe $receiverIP
    Assert-FixtureNetwork @('database', 'receiver', 'api', 'worker', 'exercise')
    Write-Output 'The Webhook fixture is confined to a single internal bridge with no default route or published ports.'
    Invoke-FixtureCompose start api worker
    Assert-FixtureNetwork @('database', 'receiver', 'api', 'worker', 'exercise')
    Invoke-FixtureCompose exec -T exercise /tmp/webhook-fixture exercise
} catch {
    if ($ownsProject) {
        try { Invoke-FixtureCompose logs --tail 20 receiver api worker } catch { Write-Warning 'Could not read isolated Webhook service logs' }
    }
    throw
} finally {
    try {
        if ($ownsProject) { Invoke-FixtureCompose down --volumes --remove-orphans }
    } finally {
        foreach ($entry in $previousEnvironment.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
        }
        if ($ownsRuntime -and (Test-Path -LiteralPath $runtime)) {
            $fixtureItem = Get-Item -LiteralPath $runtime -Force
            $resolved = (Resolve-Path -LiteralPath $fixtureItem.FullName).Path
            if ($resolved -cne $runtime -or (Split-Path -Parent $resolved) -cne $repo -or
                ($fixtureItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'Refusing to remove a directory outside the generated Webhook fixture location'
            }
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
