#Requires -Version 7.2
param(
    [string]$ServerRoot = (Join-Path $PSScriptRoot '../../../aster-server'),
    [switch]$SeparateInstance,
    [switch]$Webhook
)

$ErrorActionPreference = 'Stop'
$serverCommand = & (Join-Path $PSScriptRoot 'server-command.ps1') -ServerRoot $ServerRoot
$PSNativeCommandUseErrorActionPreference = $false

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$server = (Resolve-Path -LiteralPath $ServerRoot).Path
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$primaryDomain = 'recovery.test'
$primarySlug = "recovery-$suffix"
$primaryHost = "$primarySlug.$primaryDomain"
$foreignHost = "demo.$primaryDomain"
$source = "ones_recovery_src_$suffix"
$target = "ones_recovery_dst_$suffix"
$role = "ones_recovery_role_$suffix"
$archive = "/tmp/ones_recovery_$suffix.dump"
$runtime = Join-Path $repo ".ones-recovery-$suffix"
$binary = Join-Path $runtime 'ones.exe'
$webhookFixture = Join-Path $runtime 'webhook-fixture.json'
$password = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$port = if ($env:ONES_POSTGRES_PORT) { $env:ONES_POSTGRES_PORT } else { '55432' }
$ownerPassword = if ($env:ONES_POSTGRES_PASSWORD) { $env:ONES_POSTGRES_PASSWORD } else { 'ones_local' }
$targetContainerName = "ones-recovery-postgres-$suffix"
$targetOwnerPassword = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$targetContainerID = ''
$targetPort = ''
$previousEnv = @{}
$processes = [Collections.Generic.List[Diagnostics.Process]]::new()
$databases = [Collections.Generic.List[string]]::new()
$createdRole = $false
$createdArchive = $false
$createdDirectory = $false
$completedDrill = $false

function Set-RecoveryEnvironment($name, $value) {
    if (!$previousEnv.ContainsKey($name)) {
        $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    [Environment]::SetEnvironmentVariable($name, $value)
}

function Use-RecoveryDatabase($database, [switch]$Owner) {
    $user = if ($Owner) { 'ones' } else { $role }
    $destination = $SeparateInstance -and $database -eq $target
    $databasePort = if ($destination) { $targetPort } else { $port }
    $secret = if (!$Owner) { $password } elseif ($destination) { $targetOwnerPassword } else { $ownerPassword }
    Set-RecoveryEnvironment 'ONES_DATABASE_URL' ('postgres://{0}:{1}@127.0.0.1:{2}/{3}?sslmode=disable' -f $user, [Uri]::EscapeDataString($secret), $databasePort, $database)
}

function Get-RecoveryPgExec($database) {
    if ($SeparateInstance -and $database -eq $target) {
        return @('exec', '-i', $targetContainerID)
    }
    @('compose', 'exec', '-T', 'postgres')
}

function Invoke-RecoveryPg($database, $sql) {
    $pgExec = Get-RecoveryPgExec $database
    $result = $sql | docker @pgExec psql -X -qAt -v ON_ERROR_STOP=1 -U ones -d $database
    if ($LASTEXITCODE) { throw "PostgreSQL assertion failed in $database" }
    $result
}

function New-RecoveryMemberToken($tenant, $member) {
    $bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
    $token = 'ones_pat_' + [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($token)))
    $id = [Guid]::NewGuid().ToString('D')
    # Persist the fixture digest before backup so the restored API authenticates the same credential.
    Invoke-RecoveryPg $source @"
INSERT INTO member_access_tokens (id, tenant_id, member_id, name, digest, issued_by_member_id)
VALUES ('$id', '$tenant', '$member', 'Recovery fixture', decode('$digest', 'hex'), '$member');
"@ | Out-Null
    $token
}

function Start-RecoveryProcess($command, $label) {
    $options = @{
        FilePath = $binary; ArgumentList = $command; PassThru = $true
        RedirectStandardOutput = Join-Path $runtime "$label.stdout"
        RedirectStandardError = Join-Path $runtime "$label.stderr"
    }
    if ($IsWindows) { $options.WindowStyle = 'Hidden' }
    $process = Start-Process @options
    $processes.Add($process)
    $process
}

function Stop-RecoveryProcess($process) {
    $process.Refresh()
    if (!$process.HasExited) {
        Stop-Process -Id $process.Id
        if (!$process.WaitForExit(5000)) { throw "Recovery process $($process.Id) did not stop" }
    }
}

function Wait-Recovery($description, $process, [scriptblock]$condition) {
    $until = [DateTime]::UtcNow.AddSeconds(15)
    while ([DateTime]::UtcNow -lt $until) {
        $process.Refresh()
        if ($process.HasExited) { throw "$description process exited with code $($process.ExitCode)" }
        $result = & $condition
        if ($result) { return $result }
        Start-Sleep -Milliseconds 150
    }
    throw "Timed out waiting for $description"
}

function Start-RecoveryApi($database, $label) {
    Use-RecoveryDatabase $database
    $process = Start-RecoveryProcess 'serve' $label
    Wait-Recovery 'API health' $process {
        try { (Invoke-WebRequest -Uri "$baseUrl/healthz" -TimeoutSec 2 -SkipHttpErrorCheck).StatusCode -eq 200 }
        catch { $false }
    } | Out-Null
    $process
}

function Invoke-RecoveryApi($method, $path, $bearer, $body = $null, [int]$status = 200, [string]$organizationHost = $primaryHost) {
    $options = @{
        Method = $method; Uri = "$baseUrl/open/v1$path"; TimeoutSec = 5; SkipHttpErrorCheck = $true
        Headers = @{ Authorization = "Bearer $bearer"; Host = $organizationHost }
    }
    if ($null -ne $body) {
        $options.ContentType = 'application/json'
        $options.Body = $body | ConvertTo-Json -Depth 16 -Compress
    }
    $response = Invoke-WebRequest @options
    $data = if ($response.Content) { $response.Content | ConvertFrom-Json }
    if ($response.StatusCode -ne $status) {
        throw "$method $($path.Split('?')[0]) returned $($response.StatusCode) $($data.code), wanted $status"
    }
    $data
}

function Get-RecoveryAppToken($credentials, $organizationHost) {
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(('{0}:{1}' -f $credentials.clientId, $credentials.clientSecret)))
    $options = @{
        Method = 'Post'; Uri = "$baseUrl/oauth/token"; TimeoutSec = 5; SkipHttpErrorCheck = $true
        Headers = @{ Authorization = "Basic $basic"; Host = $organizationHost }
        ContentType = 'application/x-www-form-urlencoded'; Body = 'grant_type=client_credentials'
    }
    $response = Invoke-WebRequest @options
    if ($response.StatusCode -ne 200) { throw "Application OAuth returned $($response.StatusCode)" }
    ($response.Content | ConvertFrom-Json).access_token
}

function New-RecoveryCustomer($memberToken, $projectId, $organizationHost) {
    $scopes = @('events:read', 'events:manage', 'work_items:read', 'work_items:write')
    $app = Invoke-RecoveryApi 'POST' '/applications' $memberToken @{ name = 'Recovery app'; visibility = 'private'; scopes = $scopes } 201 $organizationHost
    $credentials = Invoke-RecoveryApi 'POST' '/application-installations' $memberToken @{ applicationId = $app.id; scopes = $scopes } 201 $organizationHost
    $installationId = $credentials.installation.id
    Invoke-RecoveryApi 'PUT' "/application-installations/$installationId/projects/$projectId" $memberToken @{ role = 'editor' } -organizationHost $organizationHost | Out-Null
    $access = Get-RecoveryAppToken $credentials $organizationHost
    $feed = Invoke-RecoveryApi 'POST' '/subscriptions' $access @{
        installationId = $installationId; projectId = $projectId; eventTypes = @('work_item.created')
    } 201 $organizationHost
    @{ Credentials = $credentials; Subscription = $feed.subscription; Access = $access; Host = $organizationHost }
}

function Get-RecoveryPage($customer, $cursor, [int]$limit = 20, [int]$status = 200) {
    $escaped = [Uri]::EscapeDataString($cursor)
    Invoke-RecoveryApi 'GET' "/subscriptions/$($customer.Subscription.id)/events?limit=$limit&cursor=$escaped" $customer.Access $null $status $customer.Host
}

function Get-RecoveryPageEntries($page) {
    ($page.items | ForEach-Object {
        if (!$_.event_id) { throw 'Customer feed item is missing its event ID' }
        "$($_.event_id)|$($_.type)|$($_.resource.id)|$($_.resource.revision)"
    }) -join ','
}

function Assert-RecoveryScope($primary, $foreign, $cursor) {
    $escaped = [Uri]::EscapeDataString($cursor)
    $foreignFeed = "/subscriptions/$($foreign.Subscription.id)/events?cursor=$escaped"
    $invisible = Invoke-RecoveryApi 'GET' $foreignFeed $primary.Access $null 404 $primary.Host
    $wrongCursor = Invoke-RecoveryApi 'GET' $foreignFeed $foreign.Access $null 400 $foreign.Host
    if ($invisible.code -ne 'event_subscription_not_found' -or $wrongCursor.code -ne 'invalid_cursor') {
        throw 'Tenant or subscription cursor scope did not survive the feed request'
    }
}

function Assert-RecoveryForkCursor($customer, $cursor) {
    $problem = Get-RecoveryPage $customer $cursor -Status 410
    if ($problem.code -ne 'event_cursor_history_changed') {
        throw "Expected event_cursor_history_changed from the restored feed, got $($problem.code)"
    }
}

function New-RecoveryProject {
    $space = Invoke-RecoveryApi 'POST' '/spaces' $token @{ name = 'Recovery customer space' } 201
    $project = Invoke-RecoveryApi 'POST' '/projects' $token @{ name = 'Recovery customer project'; spaceId = $space.id } 201
    $draftPath = "/projects/$($project.id)/definition-draft"
    $draft = Invoke-RecoveryApi 'GET' $draftPath $token
    $draft.configuration.types = @(
        @{ id = 'request'; key = 'request'; name = 'Request'; workflowIds = @('standard'); defaultWorkflowId = 'standard' },
        @{ id = 'follow_up'; key = 'follow_up'; name = 'Follow-up'; workflowIds = @('standard'); defaultWorkflowId = 'standard' }
    )
    $draft.configuration.workflows = @(@{
        id = 'standard'; key = 'standard'; name = 'Standard'; initialStatusId = 'open'
        statuses = @(@{ id = 'open'; name = 'Open'; category = 'todo' }, @{ id = 'done'; name = 'Done'; category = 'done' })
        transitions = @(@{ from = 'open'; to = 'done' })
    })
    $saved = Invoke-RecoveryApi 'PUT' $draftPath $token @{
        revision = $draft.revision; baseProjectRevision = $draft.baseProjectRevision; configuration = $draft.configuration
    }
    $publishInput = @{ revision = $saved.revision; baseProjectRevision = $saved.baseProjectRevision }
    $preview = Invoke-RecoveryApi 'POST' "${draftPath}:preview" $token $publishInput
    if (!$preview.canPublish) { throw 'Recovery acceptance project definition is invalid' }
    $publishInput.previewHash = $preview.previewHash
    Invoke-RecoveryApi 'POST' "${draftPath}:publish" $token $publishInput | Out-Null
    $project
}

function Get-RecoveryDigest($database) {
    Invoke-RecoveryPg $database @'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT format('SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(row_data)::text, chr(10) ORDER BY to_jsonb(row_data)::text COLLATE "C"), %L), %L)), %L) FROM %I.%I AS row_data',
    c.relname, '', 'UTF8', 'hex', n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname COLLATE "C" \gexec
SELECT format('SELECT %L, last_value, is_called FROM %I.%I', c.relname, n.nspname, c.relname)
FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' ORDER BY c.relname COLLATE "C" \gexec
COMMIT;
'@
}

function Get-RecoveryPositions($database, $projectId, $pendingId) {
    $uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    if ($projectId -cnotmatch $uuid -or $pendingId -cnotmatch $uuid) { throw 'Unexpected application resource ID' }
    $json = Invoke-RecoveryPg $database @"
WITH runs AS (
    SELECT * FROM automation_runs WHERE project_id = '$projectId' AND rule_id = 'recovery-rule'
), effects AS (
    SELECT run.id, to_jsonb(run) AS receipt, to_jsonb(item) AS result, to_jsonb(audit) AS audit, to_jsonb(event) AS event
    FROM runs run
    JOIN records item ON (item.tenant_id, item.project_id, item.id) = (run.tenant_id, run.project_id, run.result_record_id)
    JOIN audit_events audit ON (audit.tenant_id, audit.project_id, audit.actor_automation_run_id, audit.resource_id) =
        (run.tenant_id, run.project_id, run.id, item.id::text) AND audit.event_type = 'work_item.created'
    JOIN event_outbox event ON (event.tenant_id, event.project_id, event.event_id) = (audit.tenant_id, audit.project_id, audit.id)
)
SELECT json_build_object(
    'cursor', (SELECT last_position FROM automation_rule_progress WHERE project_id = '$projectId' AND rule_id = 'recovery-rule'),
    'outbox', (SELECT count(*) FROM event_outbox WHERE project_id = '$projectId'),
    'tail', (SELECT max(position) FROM event_outbox WHERE project_id = '$projectId'),
    -- Rule progress uses project stream sequences. The global outbox position is for the fork check only.
    'streamTail', (SELECT max(stream_sequence) FROM event_relay_queue
        WHERE scope_kind = 'project' AND scope_id = '$projectId' AND event_type = 'work_item.created'),
    'pending', (SELECT event.stream_sequence FROM event_relay_queue event JOIN audit_events audit ON audit.id = event.event_id
        WHERE event.scope_kind = 'project' AND event.scope_id = '$projectId'
            AND audit.resource_id = '$pendingId' AND audit.event_type = 'work_item.created'),
    'runs', (SELECT count(*) FROM runs),
    'effects', (SELECT count(*) FROM effects),
    'effectDigest', (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(effects)::text, chr(10) ORDER BY id), ''), 'UTF8')), 'hex') FROM effects)
);
"@
    $json | ConvertFrom-Json
}

function Wait-RecoveryRuleCursor($worker, $database, $projectId, $recordId) {
    # A receipt commits before the runner consumes its own follow-up event.
    # Stopping it in between can leave that event leased in the backup.
    Wait-Recovery 'automation rule cursor' $worker {
        $state = Get-RecoveryPositions $database $projectId $recordId
        if ($state.streamTail -and $state.cursor -eq $state.streamTail) { $state }
    }
}

function Wait-RecoveryAutomation($worker, $runPath, $recordId) {
    Wait-Recovery 'automation receipt' $worker {
        $matching = @((Invoke-RecoveryApi 'GET' $runPath $token).items | Where-Object sourceRecordId -eq $recordId)
        if ($matching.Count -gt 1) { throw 'Automation produced duplicate receipts' }
        if ($matching.Count -eq 1) {
            if ($matching[0].status -ne 'succeeded' -or !$matching[0].resultRecordId) {
                throw "Automation produced a terminal failure: $($matching[0].status) $($matching[0].reasonCode)"
            }
            $matching[0]
        }
    }
}

function Invoke-RecoveryWebhookFixture($database, [ValidateSet('seed', 'source', 'restore')][string]$mode) {
    $expectedDatabase = if ($mode -eq 'restore') { $target } else { $source }
    if (!$Webhook -or $database -cne $expectedDatabase -or $database -cnotmatch '^ones_recovery_(src|dst)_[0-9a-f]{12}$') {
        throw 'Refusing to run the Webhook fixture outside the isolated recovery database'
    }
    Use-RecoveryDatabase $database
    Set-RecoveryEnvironment 'ONES_WEBHOOK_RECOVERY_MODE' $mode
    Set-RecoveryEnvironment 'ONES_WEBHOOK_RECOVERY_FIXTURE' $webhookFixture
    Push-Location $server
    try {
        # Older revisions keep the archive fixture in the executable package.
        $fixturePackage = if (Test-Path -LiteralPath './test/testworld/openplatformfixture/webhook_archive_test.go' -PathType Leaf) {
            './test/testworld/openplatformfixture'
        } else {
            $serverCommand
        }
        $output = @(& go test -mod=readonly $fixturePackage -run '^TestWebhookArchiveRecoveryFixture$' -count=1 -timeout 90s -v 2>&1)
        $status = $LASTEXITCODE
    } finally { Pop-Location }
    $marker = "WEBHOOK_RECOVERY_$($mode.ToUpperInvariant())_OK"
    if ($status -ne 0 -or @($output | Where-Object { "$_" -ceq $marker }).Count -ne 1 -or
        !($output | Where-Object { "$_" -match '^--- PASS: TestWebhookArchiveRecoveryFixture \(' })) {
        foreach ($line in $output | Select-Object -Last 12) {
            $safe = "$line" -replace '(?i)\bpostgres(?:ql)?://\S+', '[redacted connection URL]'
            $safe = $safe.Replace($env:ONES_WEBHOOK_SIGNING_KEY, '[redacted signing key]')
            Write-Warning $safe
        }
        throw "Webhook recovery fixture failed in phase $mode (go test exit $status)"
    }
    Write-Output $marker
}

function Get-RecoveryWebhookState($database, $fixture) {
    $uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    if ($fixture.tenantId -cnotmatch $uuid -or $fixture.subscriptionId -cnotmatch $uuid) {
        throw 'Unexpected Webhook recovery fixture identity'
    }
    $scope = "tenant_id = '$($fixture.tenantId)' AND subscription_id = '$($fixture.subscriptionId)'"
    Invoke-RecoveryPg $database @"
SELECT jsonb_build_object(
    'deliveryCount', count(*),
    'deliveryDigest', encode(sha256(convert_to(coalesce(string_agg(to_jsonb(row_data)::text, chr(10) ORDER BY id COLLATE "C"), ''), 'UTF8')), 'hex'),
    'dispatchDigest', (SELECT encode(sha256(convert_to(to_jsonb(progress)::text, 'UTF8')), 'hex')
        FROM event_webhook_dispatch_progress progress WHERE $scope))
FROM event_webhook_deliveries row_data WHERE $scope
"@
}

Push-Location $repo
try {
    New-Item -ItemType Directory -Path $runtime | Out-Null
    $createdDirectory = $true
    Push-Location $server
    try {
        go build -mod=readonly -o $binary $serverCommand
        if ($LASTEXITCODE) { throw 'Backend build failed' }
    } finally { Pop-Location }

    $mainDatabases = if ($SeparateInstance) { @($source) } else { @($source, $target) }
    foreach ($database in $mainDatabases) {
        docker compose exec -T postgres createdb -U ones -T template0 $database
        if ($LASTEXITCODE) { throw "Could not create isolated database $database" }
        $databases.Add($database)
    }
    Invoke-RecoveryPg $source "CREATE ROLE $role LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$password';" | Out-Null
    $createdRole = $true
    if ($SeparateInstance) {
        $sourceContainerID = docker compose ps -q postgres
        if ($LASTEXITCODE -or @($sourceContainerID).Count -ne 1 -or $sourceContainerID -cnotmatch '^[0-9a-f]{64}$') {
            throw 'Could not identify the source PostgreSQL container'
        }
        $imageID = docker inspect --format '{{.Image}}' $sourceContainerID
        if ($LASTEXITCODE -or $imageID -cnotmatch '^sha256:[0-9a-f]{64}$') {
            throw 'Could not identify the source PostgreSQL image'
        }
        $targetContainerID = docker create --name $targetContainerName --label "ones.recovery=$suffix" `
            --publish '127.0.0.1::5432' --tmpfs /var/lib/postgresql/data `
            --env 'POSTGRES_USER=ones' --env "POSTGRES_PASSWORD=$targetOwnerPassword" $imageID
        if ($LASTEXITCODE -or $targetContainerID -cnotmatch '^[0-9a-f]{64}$') {
            throw 'Could not create the isolated destination PostgreSQL container'
        }
        docker start $targetContainerID | Out-Null
        if ($LASTEXITCODE) { throw 'Could not start the isolated destination PostgreSQL container' }
        $binding = docker port $targetContainerID 5432/tcp
        if ($LASTEXITCODE -or $binding -cnotmatch '^127\.0\.0\.1:([1-9][0-9]{0,4})$') {
            throw 'Could not determine the destination PostgreSQL loopback port'
        }
        $targetPort = $Matches[1]
        $until = [DateTime]::UtcNow.AddSeconds(45)
        do {
            # The image's initialization server listens only on a Unix socket.
            docker exec $targetContainerID pg_isready -q -h 127.0.0.1 -U ones -d postgres
            if (!$LASTEXITCODE) { break }
            if ([DateTime]::UtcNow -ge $until) { throw 'Timed out waiting for the destination PostgreSQL server' }
            Start-Sleep -Milliseconds 250
        } while ($true)
        docker exec $targetContainerID createdb -U ones -T template0 $target
        if ($LASTEXITCODE) { throw "Could not create isolated destination database $target" }
        # pg_dump includes database-object grants, but does not export cluster roles.
        Invoke-RecoveryPg $target "CREATE ROLE $role LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$password';" | Out-Null
    }
    Set-RecoveryEnvironment 'ONES_TENANT_ADDRESS_MODE' 'subdomain'
    Set-RecoveryEnvironment 'ONES_PRIMARY_DOMAIN' $primaryDomain
    Set-RecoveryEnvironment 'ONES_PLAIN_HTTP' $null
    Set-RecoveryEnvironment 'ONES_AUTH_TRUSTED_PROXY_CIDRS' $null
    $webhookSigningKey = if ($Webhook) { [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) }
    Set-RecoveryEnvironment 'ONES_WEBHOOK_SIGNING_KEY' $webhookSigningKey
    Set-RecoveryEnvironment 'ONES_WORKFLOW_JOBS' 'external'
    Use-RecoveryDatabase $source -Owner
    foreach ($command in @('migrate', 'seed-demo')) {
        & $binary $command
        if ($LASTEXITCODE) { throw "Preparing source failed at $command" }
    }
    $created = @(& $binary create-tenant $primarySlug 'Recovery source tenant' --owner-login $primarySlug --owner-name 'Recovery admin')
    if ($LASTEXITCODE) { throw 'Could not provision the recovery source tenant' }
    $uuidV7 = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    $identity = @{}
    foreach ($line in $created) {
        if ($line -cmatch "^(tenant|member): ($uuidV7)$") { $identity[$Matches[1]] = $Matches[2] }
    }
    if ($identity.Count -ne 2) { throw 'Recovery source tenant did not return UUIDv7 identities' }
    $token = New-RecoveryMemberToken $identity.tenant $identity.member
    $foreignToken = New-RecoveryMemberToken 'demo' 'producer'
    Get-Content -Raw -LiteralPath 'deploy/postgres/provision-runtime.sql' |
        docker compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U ones -d $source -v app_schema=public -v "runtime_role=$role"
    if ($LASTEXITCODE) { throw 'Could not provision the ordinary runtime role' }

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        $apiPort = ([Net.IPEndPoint]$listener.LocalEndpoint).Port
    } finally { $listener.Stop() }
    $baseUrl = "http://127.0.0.1:$apiPort"
    Set-RecoveryEnvironment 'ONES_HTTP_ADDR' "127.0.0.1:$apiPort"

    $foreignProject = Invoke-RecoveryPg $source "SELECT id FROM projects WHERE tenant_id = 'demo'"
    $api = Start-RecoveryApi $source 'foreign-api'
    $foreign = New-RecoveryCustomer $foreignToken $foreignProject $foreignHost
    $foreignRecord = Invoke-RecoveryApi 'POST' "/projects/$foreignProject/records" $foreignToken @{ typeId = 'shot'; title = 'Other tenant event' } 201 $foreignHost
    $foreignPage = Get-RecoveryPage $foreign $foreign.Subscription.startCursor
    if ($foreignPage.items.Count -ne 1 -or $foreignPage.items[0].resource.id -ne $foreignRecord.id) {
        throw 'Second tenant did not have its own customer event'
    }
    Stop-RecoveryProcess $api

    $api = Start-RecoveryApi $source 'source-api'
    $project = New-RecoveryProject
    $primary = New-RecoveryCustomer $token $project.id $primaryHost
    $recordsPath = "/projects/$($project.id)/records"
    $rulePath = "/projects/$($project.id)/automation-rules/recovery-rule"
    $runsPath = "$rulePath/runs"
    $rule = Invoke-RecoveryApi 'PUT' $rulePath $token @{
        name = 'Recovery follow-up'; installationId = $primary.Credentials.installation.id; expectedRevision = 0; enabled = $true
        trigger = @{ eventType = 'work_item.created'; typeId = 'request' }
        action = @{ kind = 'create_record'; typeId = 'follow_up'; title = 'Generated recovery follow-up' }
    }
    $first = Invoke-RecoveryApi 'POST' $recordsPath $token @{ typeId = 'request'; title = 'Processed before backup' } 201
    $worker = Start-RecoveryProcess 'run-automation' 'source-worker'
    $done = Wait-RecoveryAutomation $worker $runsPath $first.id
    Wait-RecoveryRuleCursor $worker $source $project.id $first.id | Out-Null
    Stop-RecoveryProcess $worker
    $checkpoint = Get-RecoveryPage $primary $primary.Subscription.startCursor 1
    if (!$checkpoint.hasMore -or $checkpoint.items.Count -ne 1 -or $checkpoint.items[0].resource.id -ne $first.id) {
        throw 'Expected a partial page after the original trigger'
    }

    $pending = Invoke-RecoveryApi 'POST' $recordsPath $token @{ typeId = 'request'; title = 'Pending at backup' } 201
    $before = Get-RecoveryPositions $source $project.id $pending.id
    $suffixPage = Get-RecoveryPage $primary $checkpoint.nextCursor
    if ($before.runs -ne 1 -or $before.effects -ne 1 -or !$before.pending -or $before.cursor -ge $before.pending -or
        $before.streamTail -ne $before.pending -or $suffixPage.items.Count -ne 2 -or
        $suffixPage.items[0].resource.id -ne $done.resultRecordId -or $suffixPage.items[1].resource.id -ne $pending.id) {
        throw 'Source did not preserve exactly one processed and one pending trigger'
    }
    Assert-RecoveryScope $primary $foreign $checkpoint.nextCursor
    Stop-RecoveryProcess $api

    if ($Webhook) { Invoke-RecoveryWebhookFixture $source 'seed' }
    $sourceDigest = @(Get-RecoveryDigest $source)
    $createdArchive = $true
    $dumpTime = Measure-Command {
        docker compose exec -T postgres pg_dump -U ones --format=custom "--file=$archive" $source
        if ($LASTEXITCODE) { throw 'pg_dump failed' }
    }
    if ($Webhook) {
        Invoke-RecoveryWebhookFixture $source 'source'
        $webhookIdentity = Get-Content -Raw -LiteralPath $webhookFixture | ConvertFrom-Json
        $webhookSourceState = Get-RecoveryWebhookState $source $webhookIdentity
        $state = $webhookSourceState | ConvertFrom-Json
        if ($state.deliveryCount -ne 4 -or $state.deliveryDigest -cnotmatch '^[0-9a-f]{64}$' -or
            $state.dispatchDigest -cnotmatch '^[0-9a-f]{64}$') {
            throw 'Expected four source Webhook deliveries and a dispatch checkpoint after the source fixture'
        }
    }

    # Advance the old source once after the snapshot. The restored worker will use
    # the same next outbox position for a different, recovered automation result.
    $api = Start-RecoveryApi $source 'source-fork-api'
    $primary.Access = Get-RecoveryAppToken $primary.Credentials $primary.Host
    $sourceOnlyItem = Invoke-RecoveryApi 'POST' $recordsPath $token @{ typeId = 'follow_up'; title = 'Acknowledged on source after backup' } 201
    $sourceOnlyPage = Get-RecoveryPage $primary $suffixPage.nextCursor
    $sourceFork = Get-RecoveryPositions $source $project.id $pending.id
    if ($sourceOnlyPage.hasMore -or !$sourceOnlyPage.nextCursor -or $sourceOnlyPage.items.Count -ne 1 -or
        !$sourceOnlyPage.items[0].event_id -or $sourceOnlyPage.items[0].resource.id -ne $sourceOnlyItem.id -or
        $sourceFork.outbox -ne $before.outbox + 1 -or $sourceFork.tail -le $before.tail -or
        $sourceFork.runs -ne $before.runs -or $sourceFork.effects -ne $before.effects -or
        $sourceFork.cursor -ne $before.cursor -or $sourceFork.pending -ne $before.pending -or
        $sourceFork.effectDigest -cne $before.effectDigest) {
        throw 'The source fork must acknowledge exactly one post-backup event without processing automation'
    }
    Stop-RecoveryProcess $api

    $archiveBytes = docker compose exec -T postgres stat -c %s $archive
    if ($LASTEXITCODE -or $archiveBytes -notmatch '^[0-9]+$') { throw 'Could not measure recovery archive' }
    if ($SeparateInstance) {
        $transfer = Join-Path (Split-Path -Leaf $runtime) 'transfer.dump'
        docker cp "${sourceContainerID}:$archive" $transfer
        if ($LASTEXITCODE -or (Get-Item -LiteralPath $transfer).Length -ne [long]$archiveBytes) {
            throw 'Could not copy the custom archive from the source container'
        }
        docker cp $transfer "${targetContainerID}:$archive"
        if ($LASTEXITCODE) { throw 'Could not copy the custom archive to the destination container' }
    }
    $pgExec = Get-RecoveryPgExec $target
    $restoreTime = Measure-Command {
        docker @pgExec pg_restore -U ones --exit-on-error --single-transaction "--dbname=$target" $archive
        if ($LASTEXITCODE) { throw 'pg_restore failed' }
    }

    Use-RecoveryDatabase $target -Owner
    & $binary migrate
    if ($LASTEXITCODE) { throw 'Migration rerun on the restored database failed' }
    $targetDigest = @(Get-RecoveryDigest $target)
    if (($sourceDigest -join [char]10) -cne ($targetDigest -join [char]10)) {
        throw 'Restored table data or sequence state differs from the source'
    }
    if ($Webhook) { Invoke-RecoveryWebhookFixture $target 'restore' }
    $migrations = Invoke-RecoveryPg $target 'SELECT count(*) FROM schema_migrations'
    $tableCount = $sourceDigest.Count - @($sourceDigest | Where-Object { $_ -match '\|[tf]$' }).Count
    if ($SeparateInstance) { Write-Output 'Source and restored database ran in separate PostgreSQL instances on this machine.' }
    Write-Output "Database restored. migrations=$migrations tables=$tableCount sequences=$($sourceDigest.Count - $tableCount) archive_bytes=$archiveBytes dump_ms=$([int]$dumpTime.TotalMilliseconds) restore_ms=$([int]$restoreTime.TotalMilliseconds)"

    $api = Start-RecoveryApi $target 'restored-api'
    $primary.Access = Get-RecoveryAppToken $primary.Credentials $primary.Host
    $foreign.Access = Get-RecoveryAppToken $foreign.Credentials $foreign.Host
    $restoredPage = Get-RecoveryPage $primary $checkpoint.nextCursor
    if ((Get-RecoveryPageEntries $restoredPage) -cne (Get-RecoveryPageEntries $suffixPage) -or $restoredPage.hasMore) {
        throw 'The pre-backup customer cursor did not resume the same events'
    }
    if ((Get-RecoveryPageEntries (Get-RecoveryPage $foreign $foreign.Subscription.startCursor)) -cne (Get-RecoveryPageEntries $foreignPage)) {
        throw 'The second tenant feed changed after restore'
    }
    Assert-RecoveryScope $primary $foreign $checkpoint.nextCursor
    Assert-RecoveryForkCursor $primary $sourceOnlyPage.nextCursor
    Write-Output 'Customer cursors resumed the same event IDs and rejected cross-tenant access and cursor reuse.'

    $workers = @((Start-RecoveryProcess 'run-automation' 'restored-worker-a'), (Start-RecoveryProcess 'run-automation' 'restored-worker-b'))
    $completed = Wait-RecoveryAutomation $workers[0] $runsPath $pending.id
    foreach ($worker in $workers) {
        $worker.Refresh()
        if ($worker.HasExited) { throw 'A restored automation worker exited before verification' }
    }
    $fresh = Get-RecoveryPage $primary $restoredPage.nextCursor
    $allRuns = @((Invoke-RecoveryApi 'GET' $runsPath $token).items)
    $created = Invoke-RecoveryApi 'GET' "$recordsPath/$($completed.resultRecordId)" $token
    if ($completed.ruleRevision -ne $rule.revision -or $allRuns.Count -ne 2 -or
        @($allRuns | Where-Object { $_.id -eq $done.id -and $_.resultRecordId -eq $done.resultRecordId }).Count -ne 1 -or
        $created.typeId -ne 'follow_up' -or $fresh.items.Count -ne 1 -or $fresh.items[0].resource.id -ne $created.id) {
        throw 'Replayed automation did not keep the old receipt and add exactly one result/event'
    }
    $after = Wait-RecoveryRuleCursor $workers[0] $target $project.id $pending.id
    if ($after.runs -ne 2 -or $after.effects -ne 2 -or $after.outbox -ne $before.outbox + 1 -or
        $after.pending -ne $before.pending -or $after.cursor -ne $before.pending + 1 -or $after.tail -le $before.tail) {
        throw 'Restored automation cursor, receipt or outbox did not advance as expected'
    }
    if ($after.tail -ne $sourceFork.tail -or !$fresh.items[0].event_id -or
        $fresh.items[0].event_id -ceq $sourceOnlyPage.items[0].event_id) {
        throw 'The restored fork did not reuse the source outbox position with a different event ID'
    }
    Assert-RecoveryForkCursor $primary $sourceOnlyPage.nextCursor
    Write-Output 'The restored feed rejected the post-backup source cursor both before and after its position was reused on the restored branch.'

    foreach ($worker in $workers) { Stop-RecoveryProcess $worker }
    # Rewind just the isolated clone to redeliver the same trigger to a fresh worker.
    $rewound = Invoke-RecoveryPg $target @"
WITH rewound AS (
    UPDATE automation_rule_progress SET last_position = $($before.cursor)
    WHERE project_id = '$($project.id)' AND rule_id = 'recovery-rule' AND last_position = $($after.cursor)
    RETURNING 1
)
SELECT count(*) FROM rewound;
"@
    if ($rewound -ne '1') { throw 'Could not rewind the isolated rule cursor' }
    $worker = Start-RecoveryProcess 'run-automation' 'restored-worker-restarted'
    Wait-Recovery 'automation redelivery' $worker { (Get-RecoveryPositions $target $project.id $pending.id).cursor -eq $after.cursor } | Out-Null
    Stop-RecoveryProcess $worker
    $afterRestart = Get-RecoveryPositions $target $project.id $pending.id
    $sourceAfter = Get-RecoveryPositions $source $project.id $pending.id
    if (($afterRestart | ConvertTo-Json -Compress) -cne ($after | ConvertTo-Json -Compress) -or
        ($sourceAfter | ConvertTo-Json -Compress) -cne ($sourceFork | ConvertTo-Json -Compress) -or
        (Get-RecoveryPage $primary $fresh.nextCursor).items.Count -ne 0) {
        throw 'Worker redelivery generated extra work or affected the source'
    }
    Write-Output "Automation recovered exactly one pending effect and deduplicated a forced redelivery. receipts=$($before.runs)->$($after.runs) outbox=$($before.outbox)->$($after.outbox) rule_cursor=$($before.cursor)->$($after.cursor) outbox_tail=$($before.tail)->$($after.tail)"
    if ($Webhook) {
        if ((Get-RecoveryWebhookState $source $webhookIdentity) -cne $webhookSourceState) {
            throw 'Destination Webhook recovery changed source delivery rows or dispatch state'
        }
        Write-Output 'Webhook delivery rows and dispatch state on the source stayed unchanged after destination recovery.'
    }
    $completedDrill = $true
} catch {
    foreach ($file in Get-ChildItem -LiteralPath $runtime -Filter '*.stderr' -ErrorAction SilentlyContinue) {
        foreach ($line in Get-Content -LiteralPath $file.FullName -Tail 4) {
            Write-Warning ($line -replace '(?i)\bpostgres(?:ql)?://\S+', '[redacted connection URL]')
        }
    }
    throw
} finally {
    $cleanupErrors = [Collections.Generic.List[string]]::new()
    try {
        foreach ($process in $processes) {
            try { Stop-RecoveryProcess $process } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
        if ($createdArchive) {
            try {
                if ($archive -cnotmatch '^/tmp/ones_recovery_[0-9a-f]{12}\.dump$') { throw 'Unexpected cleanup archive' }
                docker compose exec -T postgres rm -f -- $archive
                if ($LASTEXITCODE) { throw 'Could not remove temporary recovery archive' }
            } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
        foreach ($database in $databases) {
            try {
                if ($database -cnotmatch '^ones_recovery_(src|dst)_[0-9a-f]{12}$') { throw 'Unexpected cleanup database' }
                docker compose exec -T postgres dropdb -U ones --if-exists --force $database
                if ($LASTEXITCODE) { throw "Could not remove isolated database $database" }
            } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
        if ($createdRole) {
            try {
                if ($role -cnotmatch '^ones_recovery_role_[0-9a-f]{12}$') { throw 'Unexpected cleanup role' }
                Invoke-RecoveryPg 'postgres' "DROP ROLE $role;" | Out-Null
            } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
        if ($targetContainerID) {
            try {
                if ($targetContainerID -cnotmatch '^[0-9a-f]{64}$' -or $targetContainerName -cnotmatch '^ones-recovery-postgres-[0-9a-f]{12}$') {
                    throw 'Unexpected cleanup container'
                }
                $containerName = docker inspect --format '{{.Name}}' $targetContainerID
                if ($LASTEXITCODE -or $containerName -cne "/$targetContainerName") { throw 'Could not verify the destination container identity' }
                docker rm --force --volumes $targetContainerID | Out-Null
                if ($LASTEXITCODE) { throw 'Could not remove the isolated destination PostgreSQL container' }
            } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
        if ($createdDirectory) {
            try {
                $directory = (Resolve-Path -LiteralPath $runtime).Path
                if ((Split-Path -Parent $directory) -ne $repo -or (Split-Path -Leaf $directory) -cnotmatch '^\.ones-recovery-[0-9a-f]{12}$') {
                    throw 'Unexpected cleanup directory'
                }
                Remove-Item -LiteralPath $directory -Recurse -Force
            } catch { $cleanupErrors.Add($_.Exception.Message) }
        }
    } finally {
        foreach ($name in $previousEnv.Keys) { [Environment]::SetEnvironmentVariable($name, $previousEnv[$name]) }
        Pop-Location
    }
    foreach ($failure in $cleanupErrors) { Write-Warning $failure }
    if ($completedDrill -and $cleanupErrors.Count) { throw 'Recovery passed but temporary cleanup failed' }
}
