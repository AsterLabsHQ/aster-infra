param(
    [ValidateRange(1, 65535)][int]$ApiPort = 8475,
    [string]$ServerRoot = (Join-Path $PSScriptRoot '../../../aster-server'),
    [switch]$BrokerOutage
)

$ErrorActionPreference = 'Stop'
$serverCommand = & (Join-Path $PSScriptRoot 'server-command.ps1') -ServerRoot $ServerRoot
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$tokenBytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
$relayApiToken = 'ones_pat_' + [Convert]::ToBase64String($tokenBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$database = "ones_relay_acceptance_$suffix"
$topic = "ones-relay-acceptance-$suffix"
$runtime = Join-Path $repo ".ones-event-relay-$suffix"
$binary = Join-Path $runtime 'ones.exe'
$processes = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$previousEnv = @{}
$createdDatabase = $false
$createdTopic = $false
$ownsComposeProject = $false
$completed = $false
$relayCompose = @('compose')
$retentionMs = 3600000
$retentionBytes = 67108864

function Set-RelayEnvironment($name, $value) {
    if (!$previousEnv.ContainsKey($name)) {
        $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    [Environment]::SetEnvironmentVariable($name, $value)
}

function Invoke-RelayApi($method, $path, $body) {
    $options = @{ Method = $method; Uri = "http://$apiAuthority/open/v1$path"; TimeoutSec = 5;
        Headers = @{ Authorization = "Bearer $relayApiToken" } }
    if ($null -ne $body) {
        $options.ContentType = 'application/json'
        $options.Body = $body | ConvertTo-Json -Depth 18 -Compress
    }
    Invoke-RestMethod @options
}

function Update-RelaySpaceName($name) {
    $settings = Invoke-RelayApi 'GET' $settingsPath
    Invoke-RelayApi 'PUT' $settingsPath @{ name = $name; iconKey = $settings.iconKey;
        baseTimeZone = $settings.baseTimeZone; showLateNodes = $settings.showLateNodes; expectedRevision = $settings.revision } | Out-Null
}

function Read-RelayDatabase($query) {
    $result = docker @relayCompose exec -T postgres psql -U ones -d $database -A -t -v ON_ERROR_STOP=1 -c $query
    if ($LASTEXITCODE) { throw 'Event relay database assertion could not be read' }
    return ($result -join "`n").Trim()
}

function Write-RelayFailureDiagnostics {
    if ($createdDatabase) {
        try {
            $counts = Read-RelayDatabase @"
SELECT json_build_object(
    'queued', (SELECT count(*) FROM event_relay_queue),
    'published', (SELECT count(*) FROM event_relay_queue WHERE published_at IS NOT NULL),
    'pending', (SELECT count(*) FROM event_relay_queue WHERE published_at IS NULL),
    'inbox', (SELECT count(*) FROM event_projection_inbox),
    'projected', (SELECT COALESCE(sum(event_count),0) FROM event_projection_counts),
    'quarantined', (SELECT count(*) FROM event_projection_quarantine))
"@
            Write-Warning "Relay and projection counts at failure: $counts"
            $queue = Read-RelayDatabase @"
SELECT scope_kind, event_type, stream_sequence, attempt_count,
    CASE WHEN blocked_at IS NOT NULL THEN 'blocked'
         WHEN lease_token IS NOT NULL AND available_at > statement_timestamp() THEN 'leased'
         WHEN lease_token IS NOT NULL THEN 'lease_expired'
         WHEN available_at > statement_timestamp() THEN 'retry_waiting'
         ELSE 'ready' END,
    floor(extract(epoch FROM available_at - statement_timestamp()))::bigint AS available_in_seconds
FROM event_relay_queue WHERE published_at IS NULL
ORDER BY scope_kind, scope_id, stream_sequence LIMIT 20
"@
            if ($queue) {
                Write-Warning "Pending relay rows (scope|event type|sequence|attempts|state|seconds until available):`n$queue"
            } else { Write-Warning 'No unpublished relay rows at failure' }
        } catch { Write-Warning 'Could not read the pending relay rows at failure' }
    }
    foreach ($label in @('serve', 'relay-events', 'project-events', 'project-events-recovered', 'project-events-replay',
            'project-events-stale-offset', 'project-events-ahead-offset', 'rebuild-event-projection', 'project-events-rebuild', 'inspect')) {
        Write-RelayLogTail $label
    }
    if ($ownsComposeProject -and $createdTopic) { Write-RelayKafkaGroupDiagnostics }
}

function Write-RelayLogTail($label) {
    $errorLog = Join-Path $runtime "$label.stderr"
    if (!(Test-Path -LiteralPath $errorLog -PathType Leaf)) { return }
    Write-RelayDiagnosticLines $label @(Get-Content -LiteralPath $errorLog -Tail 12 -ErrorAction SilentlyContinue)
}

function Write-RelayDiagnosticLines($label, $lines) {
    $secrets = @($relayApiToken, $env:ONES_DATABASE_URL, $env:ONES_POSTGRES_PASSWORD, $env:ONES_KAFKA_SASL_PASSWORD) | Where-Object { $_ }
    foreach ($line in $lines) {
        $safeLine = "$line" -replace '(?i)\b(?:postgres(?:ql)?|kafka(?:\+ssl)?)://\S+', '[redacted connection URL]'
        foreach ($secret in $secrets) { $safeLine = $safeLine.Replace($secret, '[redacted]') }
        Write-Warning "${label}: $safeLine"
    }
}

function Write-RelayKafkaGroupDiagnostics {
    $PSNativeCommandUseErrorActionPreference = $false
    $runningBroker = docker @relayCompose --profile event-bus ps --status running --quiet kafka 2>$null
    if ($LASTEXITCODE -or !$runningBroker) {
        Write-Warning 'The isolated Kafka broker is stopped or unavailable for group diagnostics'
        return
    }
    foreach ($group in @($liveGroup, $replayGroup, $rebuildGroup) | Where-Object { $_ }) {
        foreach ($detail in @('state', 'offsets')) {
            $lines = docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh `
                --bootstrap-server kafka:19092 --describe --group $group --timeout 5000 "--$detail" 2>&1
            $status = $LASTEXITCODE
            Write-RelayDiagnosticLines "Kafka $group $detail (exit $status)" @($lines)
        }
    }
}

function Find-RelayPorts([int]$count, [int]$exclude) {
    $listeners = [System.Collections.Generic.List[System.Net.Sockets.TcpListener]]::new()
    try {
        while ($listeners.Count -lt $count) {
            $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
            $listener.Start()
            $port = $listener.LocalEndpoint.Port
            if ($port -eq $exclude) { $listener.Stop(); continue }
            $listeners.Add($listener)
            $port
        }
    } finally {
        foreach ($listener in $listeners) { $listener.Stop() }
    }
}

function Read-RelayInspection {
    $PSNativeCommandUseErrorActionPreference = $false
    $lines = & $binary inspect-event-pipeline 2> (Join-Path $runtime 'inspect.stderr')
    $exitCode = $LASTEXITCODE
    if (!$lines) { throw "Event pipeline inspection returned no JSON (exit $exitCode)" }
    return @{ exitCode = $exitCode; pipeline = ($lines -join "`n" | ConvertFrom-Json) }
}

function Test-RelayInspectionCaughtUp($expectedMessages, $group, [bool]$allowDuplicates = $false) {
    $inspection = Read-RelayInspection
    $pipeline = $inspection.pipeline
    if ($inspection.exitCode -ne 0 -or $pipeline.kafkaStatus -ne 'available') { return $false }
    $broker = $pipeline.kafka
    $postgres = $pipeline.postgres
    if (!$postgres.sampledAt -or $postgres.relay.pendingEvents -ne 0 -or
        $postgres.projection.topic -ne $topic -or $broker.topic -ne $topic -or $broker.consumerGroup -ne $group -or
        !$broker.sampledAt -or $broker.topicConfig.cleanupPolicy -ne 'delete' -or
        $broker.topicConfig.retentionMs -ne $retentionMs -or $broker.topicConfig.retentionBytes -ne $retentionBytes -or
        $broker.partitions.Count -ne 3) {
        throw 'Event pipeline inspection did not report the expected source scopes and topic configuration'
    }
    $wireCount = 0
    foreach ($partition in $broker.partitions) {
        $retained = $partition.endOffset - $partition.earliestOffset
        if ($retained -lt 0) { throw 'Event pipeline inspection reported invalid partition offsets' }
        $wireCount += $retained
        if ($retained -gt 0 -and ($partition.status -ne 'caught_up' -or
            $null -eq $partition.committedOffset -or $partition.committedOffset -ne $partition.endOffset -or $partition.lag -ne 0)) {
            return $false
        }
    }
    if ($wireCount -lt $expectedMessages -or (!$allowDuplicates -and $wireCount -ne $expectedMessages)) {
        throw "Kafka retained $wireCount records, expected $expectedMessages"
    }
    return $true
}

function Assert-RelayRetentionGap($group) {
    Set-RelayEnvironment 'ONES_KAFKA_EVENT_CONSUMER_GROUP' $group
    $inspection = Read-RelayInspection
    if ($inspection.exitCode -ne 0 -or $inspection.pipeline.kafka.consumerGroup -ne $group) {
        throw 'Could not inspect the stopped live group before moving the disposable topic start offset'
    }
    $lagging = $inspection.pipeline.kafka.partitions | Where-Object {
        $_.status -eq 'lagging' -and $null -ne $_.committedOffset -and $_.committedOffset -lt $_.endOffset -and
            $_.lag -eq ($_.endOffset - $_.committedOffset)
    } | Select-Object -First 1
    if (!$lagging) { throw 'The stopped live group did not retain an earlier commit on the disposable topic' }

    $newStart = $lagging.committedOffset + 1
    $deleteFile = Join-Path $runtime 'retention-gap.json'
    $deleteRecordOffsets = @{ version = 1; partitions = @(@{ topic = $topic; partition = $lagging.partition; offset = $newStart }) }
    [IO.File]::WriteAllText($deleteFile, ($deleteRecordOffsets | ConvertTo-Json -Depth 4 -Compress))
    $brokerDeleteFile = '/tmp/ones-relay-retention-gap.json'
    docker @relayCompose --profile event-bus cp $deleteFile "kafka:${brokerDeleteFile}" | Out-Null
    if ($LASTEXITCODE) { throw 'Could not stage the disposable topic offset fixture' }
    docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-delete-records.sh `
        --bootstrap-server kafka:19092 --offset-json-file $brokerDeleteFile | Out-Null
    if ($LASTEXITCODE) { throw 'Could not move the disposable topic start offset' }

    Wait-Relay 'operator inspection of a committed offset behind the retained window' {
        $after = Read-RelayInspection
        if ($after.exitCode -ne 0) { return $false }
        $partition = $after.pipeline.kafka.partitions | Where-Object { $_.partition -eq $lagging.partition }
        return ($partition.earliestOffset -eq $newStart -and $partition.committedOffset -eq $lagging.committedOffset -and
            $partition.endOffset -eq $lagging.endOffset -and $partition.status -eq 'offset_out_of_range' -and $null -eq $partition.lag)
    }

    $stale = Start-RelayProcess 'project-events' 'project-events-stale-offset'
    Wait-Relay 'stale consumer to stop at the retained boundary' {
        $stale.Refresh()
        return $stale.HasExited
    }
    $stale.WaitForExit()
    $log = Get-Content -LiteralPath (Join-Path $runtime 'project-events-stale-offset.stderr') | ForEach-Object {
        try { $_ | ConvertFrom-Json -ErrorAction Stop } catch { }
    }
    if ($stale.ExitCode -eq 0 -or !($log | Where-Object {
        $_.event -eq 'event.projection_failed' -and $_.stage -eq 'fetch' -and $_.topic -eq $topic -and $_.partition -eq $lagging.partition
    })) {
        throw 'Stale consumer did not report a fetch failure on the affected partition'
    }
    $afterExit = Read-RelayInspection
    $partition = $afterExit.pipeline.kafka.partitions | Where-Object { $_.partition -eq $lagging.partition }
    if ($afterExit.exitCode -ne 0 -or $partition.committedOffset -ne $lagging.committedOffset -or $partition.status -ne 'offset_out_of_range') {
        throw 'Stale consumer silently reset or advanced the out-of-range commit'
    }
    Write-Output 'Kafka consumer rejected an out-of-range commit without advancing the affected partition'
}

function Assert-RelayProjectionOffsetAhead($group) {
    if (!$BrokerOutage -or !$ownsComposeProject -or !$createdDatabase -or
        $composeProject -cne "ones-relay-outage-$suffix" -or $database -cne "ones_relay_acceptance_$suffix" -or
        $group -cne "ones-relay-acceptance-$suffix-replay") {
        throw 'Refusing to change a checkpoint outside the isolated recovery fixture'
    }
    Set-RelayEnvironment 'ONES_KAFKA_EVENT_CONSUMER_GROUP' $group
    $before = Read-RelayInspection
    if ($before.exitCode -ne 0 -or $before.pipeline.kafka.topic -ne $topic -or $before.pipeline.kafka.consumerGroup -ne $group) {
        throw 'Could not inspect the stopped replay group before simulating an older PostgreSQL snapshot'
    }
    $partition = $before.pipeline.kafka.partitions | Where-Object {
        $_.status -eq 'caught_up' -and $null -ne $_.committedOffset -and
        $_.committedOffset -eq $_.endOffset -and $_.committedOffset -gt $_.earliestOffset
    } | Select-Object -First 1
    if (!$partition) { throw 'No replay partition has an in-range commit with an earlier retained record' }

    $partitionID = [int]$partition.partition
    $brokerCommit = [long]$partition.committedOffset
    $earlierCheckpoint = $brokerCommit - 1
    $checkpointScope = "consumer='scope-activity-v1' AND group_id='$group' AND ""partition""=$partitionID"
    $changed = Read-RelayDatabase @"
WITH rewound AS (
    UPDATE event_projection_partition_offsets SET next_offset=$earlierCheckpoint
    WHERE $checkpointScope AND next_offset=$brokerCommit
      AND (SELECT count(*) FROM event_projection_partition_offsets WHERE $checkpointScope) = 1
    RETURNING 1
)
SELECT count(*) FROM rewound
"@
    if ($changed -ne '1') { throw 'The replay partition did not have exactly one checkpoint aligned with the broker' }

    $label = 'project-events-ahead-offset'
    $stale = Start-RelayProcess 'project-events' $label
    Wait-Relay 'consumer to stop when Kafka is ahead of PostgreSQL' {
        $stale.Refresh()
        return $stale.HasExited
    } -timeoutSeconds 75
    $stale.WaitForExit()
    $log = Get-Content -LiteralPath (Join-Path $runtime "$label.stderr") | ForEach-Object {
        try { $_ | ConvertFrom-Json -ErrorAction Stop } catch { }
    }
    if ($stale.ExitCode -eq 0 -or !($log | Where-Object {
        $_.event -eq 'event.projection_offset_ahead' -and $_.stage -eq 'assignment' -and $_.topic -eq $topic -and
        $_.consumer_group -eq $group -and $_.partition -eq $partitionID -and $_.committed_offset -eq $brokerCommit -and
        $_.durable_offset -eq $earlierCheckpoint -and $_.msg -eq 'broker offset ahead of PostgreSQL projection'
    })) {
        throw 'Consumer did not diagnose the valid Kafka commit ahead of PostgreSQL'
    }

    $after = Read-RelayInspection
    $position = $after.pipeline.kafka.partitions | Where-Object { $_.partition -eq $partitionID }
    if ($after.exitCode -ne 0 -or $after.pipeline.kafka.consumerGroup -ne $group -or !$position -or $position.committedOffset -ne $brokerCommit -or
        $position.earliestOffset -ne $partition.earliestOffset -or $position.endOffset -ne $partition.endOffset -or
        (Read-RelayDatabase "SELECT next_offset FROM event_projection_partition_offsets WHERE $checkpointScope") -ne [string]$earlierCheckpoint) {
        throw 'Consumer advanced the broker commit or PostgreSQL checkpoint after detecting the mismatch'
    }
    Write-Output 'Kafka consumer rejected an in-range broker commit ahead of PostgreSQL without advancing either offset'
}

function Assert-RelayProjectionRebuild($group) {
    if (!$BrokerOutage -or !$ownsComposeProject -or !$createdDatabase -or
        $composeProject -cne "ones-relay-outage-$suffix" -or $database -cne "ones_relay_acceptance_$suffix" -or
        $topic -cne "ones-relay-acceptance-$suffix" -or $group -cne "$topic-rebuild") {
        throw 'Refusing to change a projection outside the isolated recovery fixture'
    }

    $before = Read-RelayInspection
    if ($before.exitCode -ne 0 -or $before.pipeline.kafka.topic -ne $topic -or $before.pipeline.kafka.consumerGroup -ne $replayGroup) {
        throw 'Could not inspect the topic retention bounds before rebuilding the projection'
    }
    $retained = 0L
    foreach ($partition in $before.pipeline.kafka.partitions) {
        $retained += $partition.endOffset - $partition.earliestOffset
    }
    if ($retained -le 0) { throw 'The isolated topic has no retained messages for the fresh group' }

    # The new group may add checkpoints of its own. Existing checkpoint rows,
    # quarantine and canonical relay history must remain identical.
    $preservedRows = @"
SELECT jsonb_build_object(
 'offsets', (SELECT jsonb_agg(to_jsonb(row_data) ORDER BY to_jsonb(row_data)::text COLLATE "C")
             FROM event_projection_partition_offsets row_data WHERE group_id <> '$group'),
 'quarantine', (SELECT jsonb_agg(to_jsonb(row_data) ORDER BY to_jsonb(row_data)::text COLLATE "C")
                FROM event_projection_quarantine row_data),
 'queue', (SELECT jsonb_agg(to_jsonb(row_data) ORDER BY to_jsonb(row_data)::text COLLATE "C")
            FROM event_relay_queue row_data))
"@
    $beforeRows = Read-RelayDatabase $preservedRows
    $removed = Read-RelayDatabase @"
WITH fixture AS (
    SELECT i.tenant_id,i.scope_kind,i.event_id
    FROM event_projection_inbox i JOIN event_relay_queue q
      ON (i.tenant_id,i.scope_kind,i.scope_id,i.event_id,i.sequence) = (q.tenant_id,q.scope_kind,q.scope_id,q.event_id,q.stream_sequence)
    WHERE i.consumer='scope-activity-v1' AND i.tenant_id='$tenantId' AND i.scope_kind='project'
      AND i.scope_id='$($project.id)' AND i.event_type='work_item.created' AND q.published_at IS NOT NULL
    ORDER BY i.sequence LIMIT 1
), removed AS (
    DELETE FROM event_projection_inbox i USING fixture
    WHERE i.consumer='scope-activity-v1' AND (i.tenant_id,i.scope_kind,i.event_id) = (fixture.tenant_id,fixture.scope_kind,fixture.event_id)
    RETURNING 1
)
SELECT count(*) FROM removed
"@
    if ($removed -ne '1' -or (Read-RelayDatabase $caughtUp) -ne 'f') {
        throw 'The isolated projection fixture did not lose exactly one inbox row'
    }

    $PSNativeCommandUseErrorActionPreference = $false
    $reportLines = & $binary rebuild-event-projection 2> (Join-Path $runtime 'rebuild-event-projection.stderr')
    if ($LASTEXITCODE -or !$reportLines) { throw 'The isolated projection rebuild command failed' }
    $report = $reportLines -join "`n" | ConvertFrom-Json
    $expectedInbox = [long](Read-RelayDatabase 'SELECT count(*) FROM event_relay_queue WHERE published_at IS NOT NULL')
    $countRows = [long](Read-RelayDatabase "SELECT count(*) FROM event_projection_counts WHERE consumer='scope-activity-v1'")
    if ($report.inboxEvents -le 0 -or $report.inboxEvents -ne $expectedInbox -or $report.countRows -le 0 -or $report.countRows -ne $countRows -or
        (Read-RelayDatabase $caughtUp) -ne 't' -or (Read-RelayDatabase $preservedRows) -cne $beforeRows) {
        throw 'Projection rebuild did not restore the canonical published events and preserve existing checkpoints and quarantine'
    }

    Set-RelayEnvironment 'ONES_KAFKA_EVENT_CONSUMER_GROUP' $group
    $rebuiltConsumer = Start-RelayProcess 'project-events' 'project-events-rebuild'
    Wait-Relay 'fresh rebuild group to consume the retained Kafka history' {
        Assert-RelayProcess $rebuiltConsumer 'project-events-rebuild'
        return Test-RelayInspectionCaughtUp $retained $group
    }
    Stop-RelayProcess $rebuiltConsumer
    if ((Read-RelayDatabase $caughtUp) -ne 't' -or (Read-RelayDatabase $preservedRows) -cne $beforeRows) {
        throw 'The new group changed the rebuilt projection or existing recovery state'
    }
    Write-Output "Projection rebuilt from published PostgreSQL history. inbox=$($report.inboxEvents) count_rows=$($report.countRows) retained_kafka=$retained"
}

function Wait-Relay($label, [scriptblock]$ready, [int]$timeoutSeconds = 40) {
    $deadline = [DateTime]::UtcNow.AddSeconds($timeoutSeconds)
    do {
        if (& $ready) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $label"
}

function Start-RelayProcess($command, $label = $command) {
    $options = @{ PassThru = $true }
    if ($IsWindows) { $options.WindowStyle = 'Hidden' }
    $process = Start-Process -FilePath $binary -ArgumentList @($command) @options `
        -RedirectStandardError (Join-Path $runtime "$label.stderr") -RedirectStandardOutput (Join-Path $runtime "$label.stdout")
    $processes.Add($process)
    return $process
}

function Stop-RelayProcess($process) {
    if (!$process.HasExited) { Stop-Process -InputObject $process -ErrorAction Continue }
    if (!$process.WaitForExit(5000)) { throw 'Acceptance process refused to exit' }
}

function Assert-RelayProcess($process, $label) {
    if ($process.HasExited) {
        if (!$BrokerOutage) { Write-RelayLogTail $label }
        throw "Acceptance process exited early ($label)"
    }
}

Push-Location $repo
try {
    New-Item -ItemType Directory -Path $runtime | Out-Null
    Push-Location (Resolve-Path -LiteralPath $ServerRoot).Path
    try {
        go build -mod=readonly -o $binary $serverCommand
        if ($LASTEXITCODE) { throw 'Backend build failed' }
    } finally { Pop-Location }

    if ($BrokerOutage) {
        $composeProject = "ones-relay-outage-$suffix"
        $relayCompose += @('--file', (Join-Path $repo 'compose.yaml'), '--project-name', $composeProject)
        $explicitApiPort = if ($PSBoundParameters.ContainsKey('ApiPort')) { $ApiPort } else { 0 }
        $portCount = if ($explicitApiPort) { 2 } else { 3 }
        $ports = @(Find-RelayPorts $portCount $explicitApiPort)
        Set-RelayEnvironment 'ONES_POSTGRES_PORT' "$($ports[0])"
        Set-RelayEnvironment 'ONES_KAFKA_PORT' "$($ports[1])"
        Set-RelayEnvironment 'ONES_POSTGRES_PASSWORD' ([Guid]::NewGuid().ToString('N'))
        if (!$explicitApiPort) { $ApiPort = $ports[2] }
        $ownsComposeProject = $true
    }

    docker @relayCompose --profile event-bus up -d --wait postgres kafka
    if ($LASTEXITCODE) { throw 'Could not start PostgreSQL and Kafka' }
    docker @relayCompose exec -T postgres createdb -U ones $database
    if ($LASTEXITCODE) { throw 'Could not create the event relay acceptance database' }
    $createdDatabase = $true
    $topicConfigs = @()
    if ($BrokerOutage) {
        $topicConfigs = @('--config', 'cleanup.policy=delete', '--config', "retention.ms=$retentionMs", '--config', "retention.bytes=$retentionBytes")
    }
    docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:19092 `
        --create --topic $topic --partitions 3 --replication-factor 1 @topicConfigs | Out-Null
    if ($LASTEXITCODE) { throw 'Could not create the event relay acceptance topic' }
    $createdTopic = $true

    $pgPort = if ($env:ONES_POSTGRES_PORT) { $env:ONES_POSTGRES_PORT } else { '55432' }
    $pgPassword = if ($env:ONES_POSTGRES_PASSWORD) { $env:ONES_POSTGRES_PASSWORD } else { 'ones_local' }
    $kafkaPort = if ($env:ONES_KAFKA_PORT) { $env:ONES_KAFKA_PORT } else { '59092' }
    $encodedPassword = [Uri]::EscapeDataString($pgPassword)
    Set-RelayEnvironment 'ONES_DATABASE_URL' "postgres://ones:${encodedPassword}@127.0.0.1:${pgPort}/${database}?sslmode=disable"
    $apiListener = "127.0.0.1:$ApiPort"
    $apiAuthority = ([Uri]"http://$apiListener").Authority
    Set-RelayEnvironment 'ONES_HTTP_ADDR' $apiListener
    Set-RelayEnvironment 'ONES_PLAIN_HTTP' '1'
    Set-RelayEnvironment 'ONES_TENANT_ADDRESS_MODE' 'single'
    Set-RelayEnvironment 'ONES_PRIMARY_DOMAIN' $apiAuthority
    Set-RelayEnvironment 'ONES_AUTH_TRUSTED_PROXY_CIDRS' $null
    Set-RelayEnvironment 'ONES_WORKFLOW_JOBS' 'external'
    Set-RelayEnvironment 'ONES_KAFKA_BROKERS' "127.0.0.1:$kafkaPort"
    Set-RelayEnvironment 'ONES_KAFKA_TOPIC' $topic
    $liveGroup = "$topic-live"
    Set-RelayEnvironment 'ONES_KAFKA_EVENT_CONSUMER_GROUP' $liveGroup
    foreach ($name in @('ONES_WEBHOOK_SIGNING_KEY', 'ONES_KAFKA_TLS', 'ONES_KAFKA_SASL_MECHANISM',
            'ONES_KAFKA_SASL_USERNAME', 'ONES_KAFKA_SASL_PASSWORD')) {
        Set-RelayEnvironment $name $null
    }
    & $binary migrate
    if ($LASTEXITCODE) { throw 'Event relay acceptance database migration failed' }
    # The CLI also prints a one-time setup link. Keep the full output off the console.
    $created = (& $binary create-tenant 'event-relay' 'Event relay fixture tenant' --owner-login 'relay-admin' --owner-name 'Event relay fixture administrator') -join "`n"
    if ($LASTEXITCODE) { throw 'Could not create the event relay acceptance tenant' }
    $uuidV7 = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    $ids = [regex]::Match($created, "(?m)^tenant: ($uuidV7)\r?\nmember: ($uuidV7)\r?$")
    if (!$ids.Success) { throw 'Could not read the acceptance UUIDv7 tenant and member identifiers' }
    $tenantId = $ids.Groups[1].Value
    $adminMemberId = $ids.Groups[2].Value

    # Store only the digest of a short-lived member PAT in this disposable database.
    $tokenId = '01900000-0000-7000-8000-000000000001'
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($relayApiToken)))
    [void](Read-RelayDatabase @"
INSERT INTO member_access_tokens (id, tenant_id, member_id, name, digest, issued_by_member_id, expires_at)
VALUES ('$tokenId', '$tenantId', '$adminMemberId', 'Event relay acceptance', decode('$digest', 'hex'), '$adminMemberId', clock_timestamp() + interval '1 hour');
"@)
    $api = Start-RelayProcess 'serve'
    Wait-Relay 'API' {
        Assert-RelayProcess $api 'serve'
        try { return (Invoke-RelayApi 'GET' '/me').id -eq $adminMemberId } catch { return $false }
    }

    $space = Invoke-RelayApi 'POST' '/spaces' @{ name = 'Relay acceptance space' }
    $projectInput = @{ name = 'Relay acceptance project'; spaceId = $space.id }
    $preview = Invoke-RelayApi 'POST' '/projects:preview' $projectInput
    $projectInput.previewHash = $preview.previewHash
    $project = Invoke-RelayApi 'POST' '/projects' $projectInput
    $draftPath = "/projects/$($project.id)/definition-draft"
    $draft = Invoke-RelayApi 'GET' $draftPath
    $draft.configuration.types = @(@{ id = 'issue'; key = 'issue'; name = 'Issue'; roleIds = @(); workflowIds = @(); fieldBindings = @() })
    $saved = Invoke-RelayApi 'PUT' $draftPath @{
        revision = $draft.revision; baseProjectRevision = $draft.baseProjectRevision; configuration = $draft.configuration
    }
    $publishInput = @{ revision = $saved.revision; baseProjectRevision = $saved.baseProjectRevision }
    $definitionPreview = Invoke-RelayApi 'POST' "${draftPath}:preview" $publishInput
    if (!$definitionPreview.canPublish) { throw 'Relay acceptance project definition is invalid' }
    $publishInput.previewHash = $definitionPreview.previewHash
    Invoke-RelayApi 'POST' "${draftPath}:publish" $publishInput | Out-Null
    $recordsPath = "/projects/$($project.id)/records"
    $settingsPath = "/spaces/$($space.id)/settings"
    Invoke-RelayApi 'POST' $recordsPath @{ typeId = 'issue'; title = 'First committed item' } | Out-Null
    Update-RelaySpaceName 'Relay acceptance space before relay startup'
    if ($space.id -notmatch '^[0-9a-f-]{36}$' -or $project.id -notmatch '^[0-9a-f-]{36}$') {
        throw 'API did not return UUID identities for test scopes'
    }
    if ([int](Read-RelayDatabase 'SELECT count(*) FROM event_relay_queue WHERE published_at IS NULL') -lt 2) {
        throw 'Committed API changes did not leave durable relay work while the relay was stopped'
    }

    $relay = Start-RelayProcess 'relay-events'
    $consumer = Start-RelayProcess 'project-events'
    $caughtUp = @"
SELECT NOT EXISTS (SELECT 1 FROM event_relay_queue WHERE published_at IS NULL)
    AND (SELECT count(*) FROM event_projection_inbox) = (SELECT count(*) FROM event_relay_queue)
    AND (SELECT COALESCE(sum(event_count),0) FROM event_projection_counts) = (SELECT count(*) FROM event_relay_queue)
    AND NOT EXISTS (SELECT 1 FROM event_relay_queue q WHERE NOT EXISTS (
        SELECT 1 FROM event_projection_inbox i WHERE (i.tenant_id,i.scope_kind,i.scope_id,i.event_id,i.sequence,i.event_type,i.schema_version,i.occurred_at)
            = (q.tenant_id,q.scope_kind,q.scope_id,q.event_id,q.stream_sequence,q.event_type,q.schema_version,q.occurred_at)))
"@
    Wait-Relay 'initial Kafka projection' {
        Assert-RelayProcess $relay 'relay-events'
        Assert-RelayProcess $consumer 'project-events'
        return (Read-RelayDatabase $caughtUp) -eq 't'
    }

    $expectedCreates = 2
    $expectedSettingsUpdates = 2
    if ($BrokerOutage) {
        $healthyMessages = [int](Read-RelayDatabase 'SELECT count(*) FROM event_relay_queue')
        Wait-Relay 'operator inspection and live Kafka consumer offsets' {
            return Test-RelayInspectionCaughtUp $healthyMessages $liveGroup
        }

        # This project, its ports and all its containers and volumes were allocated above.
        docker @relayCompose --profile event-bus stop --timeout 10 kafka
        if ($LASTEXITCODE) { throw 'Could not stop the isolated Kafka broker' }
        Invoke-RelayApi 'POST' $recordsPath @{ typeId = 'issue'; title = 'First item while Kafka unavailable' } | Out-Null
        Invoke-RelayApi 'POST' $recordsPath @{ typeId = 'issue'; title = 'Second item while Kafka unavailable' } | Out-Null
        Update-RelaySpaceName 'Space changed while Kafka unavailable'
        $expectedCreates += 2
        $expectedSettingsUpdates++
        $expectedOutageEvents = 3

        if ((Read-RelayDatabase @"
SELECT (SELECT count(*) FROM records WHERE tenant_id='$tenantId' AND project_id='$($project.id)'
    AND title IN ('First item while Kafka unavailable','Second item while Kafka unavailable')) = 2
    AND (SELECT count(*) FROM event_relay_queue WHERE published_at IS NULL) = $expectedOutageEvents
    AND (SELECT count(*) FROM event_relay_queue WHERE published_at IS NULL AND scope_kind='project'
        AND scope_id='$($project.id)' AND event_type='work_item.created') = 2
    AND (SELECT count(*) FROM event_relay_queue WHERE published_at IS NULL AND scope_kind='space'
        AND scope_id='$($space.id)' AND event_type='space.settings_updated') = 1
    AND (SELECT count(*) FROM event_projection_inbox) = $healthyMessages
"@) -ne 't') { throw 'Writes made during the Kafka outage were not committed with an unpublished relay backlog' }

        # The poll lasts less than the 60-second lease. A released first lease or
        # a second claim therefore proves a durable retry even between polls.
        Wait-Relay 'timed out publish and durable relay retry' {
            Assert-RelayProcess $relay 'relay-events'
            return (Read-RelayDatabase @"
SELECT EXISTS (SELECT 1 FROM event_relay_queue WHERE published_at IS NULL AND blocked_at IS NULL
    AND attempt_count > 0 AND (lease_token IS NULL OR attempt_count > 1))
"@) -eq 't'
        }

        $offline = Read-RelayInspection
        $offlinePg = $offline.pipeline.postgres
        $heads = $offlinePg.relay.heads
        $pendingHeads = $heads.ready + $heads.leased + $heads.retryWaiting + $heads.blocked
        if ($offline.exitCode -eq 0 -or $offline.pipeline.kafkaStatus -ne 'unavailable' -or
            'kafka' -notin $offline.pipeline.PSObject.Properties.Name -or $null -ne $offline.pipeline.kafka -or
            !$offlinePg.sampledAt -or $offlinePg.relay.pendingEvents -ne $expectedOutageEvents -or
            !$offlinePg.relay.oldestPendingOccurredAt -or $null -eq $offlinePg.relay.oldestPendingAgeSeconds -or
            $offlinePg.relay.oldestPendingAgeSeconds -lt 0 -or $pendingHeads -ne 2 -or $heads.blocked -ne 0 -or
            $offlinePg.projection.topic -ne $topic -or $offlinePg.projection.quarantinedEvents -ne 0) {
            throw 'Offline inspection did not preserve the complete PostgreSQL backlog report with a nonzero exit'
        }

        docker @relayCompose --profile event-bus up -d --wait kafka
        if ($LASTEXITCODE) { throw 'Could not restart the isolated Kafka broker' }
        $projectionWorker = @{ process = $consumer; label = 'project-events'; restarted = $false }
        # franz-go uses a 45-second group session timeout, and the coordinator
        # may need that full interval after recovering a group with a lost member.
        # Allow another 30 seconds to rejoin, project the backlog, and settle offsets.
        $projectionRecoverySeconds = 45 + 30
        Wait-Relay 'relay recovery and projection resume' -timeoutSeconds $projectionRecoverySeconds -ready {
            Assert-RelayProcess $relay 'relay-events'
            if ($projectionWorker.process.HasExited -and !$projectionWorker.restarted) {
                $projectionWorker.label = 'project-events-recovered'
                $projectionWorker.process = Start-RelayProcess 'project-events' $projectionWorker.label
                $projectionWorker.restarted = $true
            }
            Assert-RelayProcess $projectionWorker.process $projectionWorker.label
            return (Read-RelayDatabase $caughtUp) -eq 't'
        }
        $consumer = $projectionWorker.process
        $recoverMessages = $healthyMessages + $expectedOutageEvents
        Wait-Relay 'recovered Kafka offsets and operator inspection' {
            return Test-RelayInspectionCaughtUp $recoverMessages $liveGroup $true
        }
    }

    $expectedMessages = [int](Read-RelayDatabase 'SELECT count(*) FROM event_relay_queue')
    $expectedWireMessages = $expectedMessages
    if ($BrokerOutage) {
        $recovered = Read-RelayInspection
        if ($recovered.exitCode -ne 0) { throw 'Could not read recovered broker offsets' }
        $expectedWireMessages = 0
        foreach ($partition in $recovered.pipeline.kafka.partitions) {
            $expectedWireMessages += $partition.endOffset - $partition.earliestOffset
        }
    }
    $wireMessages = docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-console-consumer.sh `
        --bootstrap-server kafka:19092 --topic $topic --from-beginning --max-messages $expectedWireMessages `
        --timeout-ms 8000 --property print.partition=true --property print.key=true
    if ($LASTEXITCODE -or $wireMessages.Count -ne $expectedWireMessages) { throw 'Could not read committed Kafka records' }
    $streams = @{}
    $wireSeen = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $canonicalHistory = $null
    $queueIdentities = (Read-RelayDatabase @"
SELECT tenant_id || '/' || scope_kind || '/' || scope_id || '/' || event_id FROM event_relay_queue
"@) -split "`n"
    $allowedFields = @('event_id', 'tenant_id', 'scope_kind', 'scope_id', 'type', 'schema_version', 'sequence', 'occurred_at')
    foreach ($line in $wireMessages) {
        $partition, $key, $body = $line -split "`t", 3
        if ($partition -notmatch '^Partition:[0-9]+$') { throw 'Unexpected Kafka partition output' }
        $event = $body | ConvertFrom-Json
        if (Compare-Object $allowedFields @($event.PSObject.Properties.Name)) { throw 'Kafka wire contains unexpected fields' }
        if ($key -ne "$($event.tenant_id)/$($event.scope_kind)/$($event.scope_id)") { throw 'Unexpected Kafka partition key' }
        $identity = "$key/$($event.event_id)"
        if ($identity -cnotin $queueIdentities) { throw 'The broker received an event outside the committed relay queue' }
        if ($wireSeen.ContainsKey($identity)) {
            if (!$BrokerOutage -or $wireSeen[$identity] -cne $line) { throw 'Event retry changed the Kafka envelope or partition' }
            continue
        }
        $wireSeen.Add($identity, $line)
        if ($BrokerOutage -and !$canonicalHistory -and $event.scope_kind -eq 'project' -and
            $event.scope_id -eq $project.id -and $event.type -eq 'work_item.created') {
            $canonicalHistory = @{ Key = $key; Body = $body; EventID = $event.event_id }
        }
        if (!$streams.ContainsKey($key)) { $streams[$key] = @{ partition = $partition; sequence = 0 } }
        $stream = $streams[$key]
        $stream.sequence++
        if ($stream.partition -ne $partition -or $stream.sequence -ne $event.sequence) { throw 'Kafka stream lost ordering' }
    }
    if ($streams.Count -lt 2 -or $wireSeen.Count -ne $expectedMessages) {
        throw 'The broker did not receive every committed event across its project and space streams'
    }

    Stop-RelayProcess $consumer
    $historyFixtures = @("$tenantId/project/$($project.id)|invalid historical project envelope",
        "$tenantId/space/$($space.id)|invalid historical space envelope")
    $quarantineCheck = "SELECT (SELECT count(*) FROM event_projection_quarantine WHERE stream='$topic' AND reason='invalid_envelope') = 2"
    if ($BrokerOutage) {
        if (!$canonicalHistory) { throw 'No committed project event was available for the divergent history fixture' }
        $outsideHistoryID = [Guid]::NewGuid().ToString()
        # Keep the original timestamp spelling and every other wire field intact.
        $eventIDPattern = '"event_id"\s*:\s*"' + [Regex]::Escape($canonicalHistory.EventID) + '"'
        if ([Regex]::Matches($canonicalHistory.Body, $eventIDPattern).Count -ne 1) {
            throw 'The canonical wire event does not contain exactly one matching event ID'
        }
        $outsideHistory = [Regex]::Replace($canonicalHistory.Body, $eventIDPattern, ('"event_id":"{0}"' -f $outsideHistoryID))
        $historyFixtures += "$($canonicalHistory.Key)|$outsideHistory"
        $quarantineCheck += " AND (SELECT count(*) FROM event_projection_quarantine WHERE stream='$topic' AND reason='outside_history') = 1"
    }
    $historyFixtures |
        docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-console-producer.sh `
            --bootstrap-server kafka:19092 --topic $topic --producer-property acks=all `
            --property parse.key=true --property 'key.separator=|'
    if ($LASTEXITCODE) { throw 'Could not send the Kafka history fixtures' }
    $replayGroup = "$topic-replay"
    Set-RelayEnvironment 'ONES_KAFKA_EVENT_CONSUMER_GROUP' $replayGroup
    $replay = Start-RelayProcess 'project-events' 'project-events-replay'
    Wait-Relay 'historical partitions and durable quarantine' {
        Assert-RelayProcess $replay 'project-events-replay'
        return (Read-RelayDatabase $quarantineCheck) -eq 't'
    }
    if ((Read-RelayDatabase $caughtUp) -ne 't') { throw 'Replaying history changed event counts' }
    if ($BrokerOutage -and (Read-RelayDatabase "SELECT EXISTS (SELECT 1 FROM event_projection_inbox WHERE event_id='$outsideHistoryID')") -ne 'f') {
        throw 'The divergent event entered the projection inbox'
    }
    Invoke-RelayApi 'POST' $recordsPath @{ typeId = 'issue'; title = 'Item after replay started' } | Out-Null
    Update-RelaySpaceName 'Relay acceptance space after replay'
    Wait-Relay 'new project and space events after Kafka replay' {
        Assert-RelayProcess $relay 'relay-events'
        Assert-RelayProcess $replay 'project-events-replay'
        if ((Read-RelayDatabase $caughtUp) -ne 't') { return $false }
        return (Read-RelayDatabase @"
SELECT EXISTS (SELECT 1 FROM event_projection_counts WHERE scope_kind='project' AND scope_id='$($project.id)'
    AND event_type='work_item.created' AND event_count=$expectedCreates)
    AND EXISTS (SELECT 1 FROM event_projection_counts WHERE scope_kind='space' AND scope_id='$($space.id)'
        AND event_type='space.settings_updated' AND event_count=$expectedSettingsUpdates)
"@) -eq 't'
    }
    if ($BrokerOutage) {
        $replayedMessages = [int](Read-RelayDatabase 'SELECT count(*) FROM event_relay_queue') + $historyFixtures.Count
        Wait-Relay 'historical replay consumer offsets' {
            return Test-RelayInspectionCaughtUp $replayedMessages $replayGroup $true
        }
        $inspection = Read-RelayInspection
        $quarantine = $inspection.pipeline.postgres.projection
        if ($inspection.exitCode -ne 0 -or $quarantine.quarantinedEvents -ne $historyFixtures.Count -or
            $quarantine.reasons.invalid_envelope -ne 2 -or $quarantine.reasons.invalid_key -ne 0 -or
            $quarantine.reasons.identity_conflict -ne 0 -or $quarantine.reasons.outside_history -ne 1) {
            throw 'Final inspection did not report the durable quarantines by reason'
        }
        Stop-RelayProcess $replay
        Stop-RelayProcess $relay
        Assert-RelayRetentionGap $liveGroup
        Assert-RelayProjectionOffsetAhead $replayGroup
        $rebuildGroup = "$topic-rebuild"
        Assert-RelayProjectionRebuild $rebuildGroup
        Write-Output 'Kafka event pipeline: isolated outage, committed backlog, relay recovery, retention gap, offsets, and partial offline inspection'
    }
    $completed = $true
    Write-Output 'Kafka event relay: committed backlog, project and space streams, replay deduplication, and durable quarantine'
} finally {
    $cleanupFailed = $false
    if ($BrokerOutage -and !$completed) {
        try { Write-RelayFailureDiagnostics }
        catch { Write-Warning 'Could not write the event relay failure diagnostics' }
    }
    foreach ($process in $processes) {
        try { Stop-RelayProcess $process }
        catch { Write-Warning $_; $cleanupFailed = $true }
        finally { $process.Dispose() }
    }
    if ($ownsComposeProject) {
        try {
            docker @relayCompose --profile event-bus down --volumes --remove-orphans | Out-Null
            if ($LASTEXITCODE) { throw "Could not remove isolated Compose project $composeProject" }
        } catch { Write-Warning $_; $cleanupFailed = $true }
    } else {
        if ($createdTopic) {
            docker @relayCompose --profile event-bus exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:19092 --delete --topic $topic | Out-Null
            if ($LASTEXITCODE) { Write-Warning 'Could not delete the isolated acceptance topic'; $cleanupFailed = $true }
        }
        if ($createdDatabase) {
            docker @relayCompose exec -T postgres dropdb -U ones $database
            if ($LASTEXITCODE) { Write-Warning 'Could not delete the isolated acceptance database'; $cleanupFailed = $true }
        }
    }
    foreach ($name in $previousEnv.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnv[$name])
    }
    $directory = Get-Item -LiteralPath $runtime -Force -ErrorAction SilentlyContinue
    if ($directory -and $directory.FullName -eq $runtime -and !$directory.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        try { Remove-Item -LiteralPath $directory.FullName -Recurse -Force }
        catch { Write-Warning $_; $cleanupFailed = $true }
    }
    Pop-Location
    if ($completed -and $cleanupFailed) { throw 'Event relay acceptance passed but cleanup failed' }
}
