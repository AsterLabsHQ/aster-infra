#Requires -Version 7.4
# Usage: pwsh -File scripts/acceptance/collector-logs.ps1

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$testID = [guid]::NewGuid().ToString('N').Substring(0, 10)
$testDir = Join-Path $workspace ".ones-otel-smoke-$testID"
$projectName = "onesotelreview$testID"
$source = Join-Path $testDir 'source'
$sink = Join-Path $testDir 'sink'
$sourceLog = Join-Path $source 'ones-smoke.jsonl'
$rotatedLog = "$sourceLog.1"
$retiredSource = Join-Path $source 'ones-smoke.verification-only'
$capture = Join-Path $sink 'logs.jsonl'
$configPath = Join-Path $workspace 'deploy/observability/compose.yaml'
$override = Join-Path $testDir 'override.yaml'
$saturationConfig = Join-Path $testDir 'saturation.yaml'
$saturationOverride = Join-Path $testDir 'saturation-override.yaml'
$sinkConfig = Join-Path $testDir 'sink.yaml'
$emptyEnvironment = Join-Path $testDir 'smoke.env'
[void](New-Item -ItemType Directory -Path $testDir, $source, $sink)
$compose = @('compose', '--project-name', $projectName, '--env-file', $emptyEnvironment, '-f', $configPath)
function Invoke-ReviewCompose {
    & docker @compose @args
    if ($LASTEXITCODE -ne 0) { throw "isolated docker compose $($args -join ' ') failed: $LASTEXITCODE" }
}
function Add-SmokeRecord([string] $tag, [string] $severity, [string] $message = 'synthetic log message', [string] $path = $sourceLog) {
    $line = [ordered]@{
        time = '2026-11-28T10:15:01.123456789+08:00'
        level = $severity
        msg = $message
        service = 'ones'
        event = 'api.request_completed'
        request_id = ("otel-smoke-$tag")
        status = 202
        duration_ms = 1.25
        resource_ids = [ordered]@{ attachmentId = 'ones-test-attachment'; memberId = 'ones-test-member' }
    } | ConvertTo-Json -Compress
    [System.IO.File]::AppendAllText($path, $line + [char]10, [System.Text.UTF8Encoding]::new($false))
}
function Get-SmokeRecords {
    if (-not (Test-Path -LiteralPath $capture)) { return }
    foreach ($line in Get-Content -LiteralPath $capture) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        try { $request = $line | ConvertFrom-Json -AsHashtable -Depth 40 } catch { continue }
        foreach ($resource in $request.resourceLogs) {
            foreach ($scope in $resource.scopeLogs) {
                foreach ($log in $scope.logRecords) {
                    $attributes = @{}
                    foreach ($attribute in $log.attributes) { $attributes[$attribute.key] = $attribute.value }
                    $resources = @{}
                    foreach ($attribute in $resource.resource.attributes) { $resources[$attribute.key] = $attribute.value }
                    [pscustomobject]@{ Log = $log; Attrs = $attributes; Resource = $resources; Marker = $attributes.request_id.stringValue }
                }
            }
        }
    }
}
function Wait-Smoke([string] $label, [scriptblock] $predicate, [int] $seconds = 35) {
    $until = [DateTime]::UtcNow.AddSeconds($seconds)
    while ([DateTime]::UtcNow -lt $until) {
        if (& $predicate) { return }
        Start-Sleep -Milliseconds 400
    }
    throw "timed out waiting for $label"
}
function Get-CollectorMetrics {
    $collectorID = @(Invoke-ReviewCompose ps -q collector)[0]
    if ($collectorID -notmatch '^[0-9a-f]{12,64}$') { return @{} }
    $metrics = @(& docker run --rm --pull never --network "container:$collectorID" $probeImage wget -T 3 -qO- http://127.0.0.1:8888/metrics 2>$null)
    if ($LASTEXITCODE -ne 0) { return @{} }
    $values = @{}
    foreach ($line in $metrics) {
        if ($line -match '^(otelcol_exporter_queue_(?:size|capacity)|otelcol_exporter_enqueue_failed_log_records|otelcol_receiver_accepted_log_records)(?:_total)?(?:\{[^}]*\})? ([0-9]+(?:\.[0-9]+)?)$') {
            $values[$Matches[1]] += [double]::Parse($Matches[2], [Globalization.CultureInfo]::InvariantCulture)
        }
    }
    return $values
}
$previousLogDirectory = $env:ONES_LOG_DIR
$previousEndpoint = $env:ONES_OTLP_LOGS_ENDPOINT
try {
    Set-Content -LiteralPath $emptyEnvironment -Value '# Isolated smoke configuration' -Encoding utf8NoBOM
    $env:ONES_LOG_DIR = $source
    $env:ONES_OTLP_LOGS_ENDPOINT = 'http://capture:4318/v1/logs'
    $base = Invoke-ReviewCompose config --format json | ConvertFrom-Json -AsHashtable
    $collectorImage = $base.services.collector.image
    $probeImage = $base.services.'collector-state-init'.image
    @'
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  file:
    path: /smoke-sink/logs.jsonl
    append: true
    flush_interval: 100ms
service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [file]
'@ | Set-Content -LiteralPath $sinkConfig -Encoding utf8NoBOM
    $sinkPath = $sink.Replace('\', '/')
    $sinkConfigMount = $sinkConfig.Replace('\', '/')
    @"
services:
  collector:
    restart: "no"
  capture:
    image: "$collectorImage"
    user: "0:0"
    command: ["--config=/smoke-capture.yaml"]
    volumes:
      - type: bind
        source: "$sinkConfigMount"
        target: /smoke-capture.yaml
        read_only: true
      - type: bind
        source: "$sinkPath"
        target: /smoke-sink
"@ | Set-Content -LiteralPath $override -Encoding utf8NoBOM
    $compose += @('-f', $override)
    $services = @(Invoke-ReviewCompose config --services)
    if ((($services | Sort-Object) -join ',') -ne 'capture,collector,collector-state-init') { throw "unrecognized compose services: $services" }
    $effective = (Invoke-ReviewCompose config --format json | ConvertFrom-Json -AsHashtable)
    if ($effective.name -ne $projectName -or @($effective.services.Values | Where-Object { $_.ports }).Count -ne 0) {
        throw 'unexpected project scope or published Collector port'
    }
    Invoke-ReviewCompose run --rm --no-deps collector validate --config=/etc/otelcol-contrib/ones.yaml
    Add-SmokeRecord 'baseline' 'WARN' ("第一行" + [char]10 + "第二行")
    [System.IO.File]::AppendAllText($sourceLog, 'NOT-JSON-synthetic-sensitive-fixture' + [char]10, [System.Text.UTF8Encoding]::new($false))
    Invoke-ReviewCompose up -d capture collector
    Wait-Smoke 'pre-existing log' { @(Get-SmokeRecords | Where-Object Marker -eq 'otel-smoke-baseline').Count -eq 1 }
    $baseline = @(Get-SmokeRecords | Where-Object Marker -eq 'otel-smoke-baseline')[0]
    if ($baseline.Log.body.stringValue -ne ("第一行" + [char]10 + "第二行") -or
        $baseline.Log.severityText -ne 'WARN' -or
        [string]$baseline.Log.timeUnixNano -ne '1795832101123456789' -or
        $baseline.Resource.'service.name'.stringValue -ne 'ones' -or
        $baseline.Attrs.event.stringValue -ne 'api.request_completed' -or
        $baseline.Log.eventName -ne 'api.request_completed' -or
        [string]$baseline.Attrs.status.intValue -ne '202' -or
        [double]$baseline.Attrs.duration_ms.doubleValue -ne 1.25 -or
        @($baseline.Attrs.resource_ids.kvlistValue.values | Where-Object { $_.key -eq 'attachmentId' -and $_.value.stringValue -eq 'ones-test-attachment' }).Count -ne 1) {
        throw 'log typing, message or resource differed from the source'
    }
    if (@(Invoke-ReviewCompose logs --no-color collector | Select-String -SimpleMatch 'NOT-JSON-synthetic-sensitive-fixture').Count -gt 0) {
        throw 'malformed synthetic raw input was echoed into collector logs'
    }
    if (@(Get-SmokeRecords).Count -ne 1) { throw 'malformed log was exported' }
    Write-Host 'Collected the existing JSON line with typed metadata and quietly dropped malformed input.'

    Invoke-ReviewCompose kill -s KILL collector
    Add-SmokeRecord 'collector-down-1' 'INFO'
    Add-SmokeRecord 'collector-down-2' 'ERROR'
    Invoke-ReviewCompose up -d --force-recreate collector
    Wait-Smoke 'logs written while collector was killed' {
        $markers = @(Get-SmokeRecords | Select-Object -ExpandProperty Marker)
        'otel-smoke-collector-down-1' -in $markers -and 'otel-smoke-collector-down-2' -in $markers
    }
    $resumed = @(Get-SmokeRecords | Select-Object -ExpandProperty Marker)
    if ($resumed.Count -ne 3 -or @($resumed | Where-Object { $_ -eq 'otel-smoke-baseline' }).Count -ne 1) {
        throw "collector restart did not resume at the persisted file position: $resumed"
    }
    Write-Host 'After SIGKILL and recreation, collected two records written during the stop without repeating the baseline.'

    Invoke-ReviewCompose stop capture
    foreach ($i in 1..20) { Add-SmokeRecord "sink-offline-$i" 'INFO' }
    Wait-Smoke 'all twenty offline logs to enter the export pipeline' {
        $metrics = Get-CollectorMetrics
        $metrics.otelcol_exporter_queue_size -gt 0 -and $metrics.otelcol_receiver_accepted_log_records -ge 22
    }
    $queued = (Get-CollectorMetrics).otelcol_exporter_queue_size
    Write-Host "Collector queued $queued bytes while the downstream was stopped."
    Invoke-ReviewCompose kill -s KILL collector
    Move-Item -LiteralPath $sourceLog -Destination $retiredSource
    Invoke-ReviewCompose up -d --force-recreate collector
    Wait-Smoke 'queued logs to reappear after recreate without the source file' { (Get-CollectorMetrics).otelcol_exporter_queue_size -gt 0 }
    Invoke-ReviewCompose up -d capture
    Wait-Smoke 'all twenty queued offline records to reach the recovered sink' {
        $markers = @(Get-SmokeRecords | Where-Object { $_.Marker -like 'otel-smoke-sink-offline-*' } | Select-Object -ExpandProperty Marker -Unique)
        $markers.Count -eq 20
    }
    $sent = @(Get-SmokeRecords | Where-Object { $_.Marker -like 'otel-smoke-sink-offline-*' })
    Write-Host "Outage recovery delivered all 20 distinct events after recreation with the source hidden. Total deliveries in this run: $($sent.Count)."

    $rotationTags = @('rotation-before', 'rotation-old-tail', 'rotation-reopened')
    Add-SmokeRecord $rotationTags[0] 'INFO' 'original writer before rename'
    Wait-Smoke 'the active log before rotation' { @(Get-SmokeRecords | Where-Object Marker -eq 'otel-smoke-rotation-before').Count -eq 1 }
    Move-Item -LiteralPath $sourceLog -Destination $rotatedLog
    Add-SmokeRecord $rotationTags[1] 'INFO' 'old writer after rename' $rotatedLog
    Add-SmokeRecord $rotationTags[2] 'INFO' 'new writer after reopen'
    Wait-Smoke 'the rotated tail and reopened log' {
        $markers = @(Get-SmokeRecords | Select-Object -ExpandProperty Marker)
        'otel-smoke-rotation-old-tail' -in $markers -and 'otel-smoke-rotation-reopened' -in $markers
    }

    # Keep the production receiver, exporter and storage. Only the test queue capacity changes.
    $queueCapacity = 32 * 1024
    $collectorConfig = Get-Content -LiteralPath (Join-Path (Split-Path -Parent $configPath) 'collector.yaml') -Raw
    $queueSetting = [regex]::new('(?m)^(\s*queue_size: )[0-9]+(?=\s*$)')
    if ($queueSetting.Matches($collectorConfig).Count -ne 1) { throw 'expected exactly one numeric Collector queue capacity' }
    $queueSetting.Replace($collectorConfig, '${1}' + $queueCapacity) | Set-Content -LiteralPath $saturationConfig -Encoding utf8NoBOM
    $saturationConfigMount = $saturationConfig.Replace('\', '/')
    @"
services:
  collector:
    volumes:
      - type: bind
        source: "$saturationConfigMount"
        target: /etc/otelcol-contrib/ones.yaml
        read_only: true
"@ | Set-Content -LiteralPath $saturationOverride -Encoding utf8NoBOM
    $compose += @('-f', $saturationOverride)
    Invoke-ReviewCompose stop capture
    Invoke-ReviewCompose up -d --force-recreate collector
    Wait-Smoke 'the disposable queue capacity' { (Get-CollectorMetrics).otelcol_exporter_queue_capacity -eq $queueCapacity }

    $expectedSaturation = [System.Collections.Generic.List[string]]::new()
    $filler = 'x' * 3072
    $saturation = $null
    # Append one small batch per observed receiver poll so each can fit when capacity returns.
    foreach ($index in 1..20) {
        $before = Get-CollectorMetrics
        $tag = "saturation-$index"
        Add-SmokeRecord $tag 'INFO' $filler
        $expectedSaturation.Add("otel-smoke-$tag")
        Wait-Smoke "admission or backpressure for $tag" {
            $now = Get-CollectorMetrics
            $now.otelcol_receiver_accepted_log_records -gt [double]$before.otelcol_receiver_accepted_log_records -or
                $now.otelcol_exporter_enqueue_failed_log_records -gt 0
        }
        $metrics = Get-CollectorMetrics
        if ($metrics.otelcol_exporter_enqueue_failed_log_records -gt 0) {
            $saturation = $metrics
            break
        }
    }
    if (-not $saturation -or $saturation.otelcol_exporter_queue_size -lt ($queueCapacity * 0.75)) {
        throw "did not observe a saturated queue and enqueue refusals: $($metrics | ConvertTo-Json -Compress)"
    }
    foreach ($index in 1..3) {
        $tag = "saturation-trailing-$index"
        Add-SmokeRecord $tag 'INFO' $filler
        $expectedSaturation.Add("otel-smoke-$tag")
    }
    Write-Host "Observed $($saturation.otelcol_exporter_enqueue_failed_log_records) refused log records with $($saturation.otelcol_exporter_queue_size) queued bytes of $queueCapacity."
    Invoke-ReviewCompose up -d capture
    Wait-Smoke 'the saturated backlog and trailing source records to reach the recovered sink' {
        $observed = @(Get-SmokeRecords | Where-Object { $_.Marker -like 'otel-smoke-saturation-*' } | Select-Object -ExpandProperty Marker -Unique)
        $observed.Count -eq $expectedSaturation.Count -and @($expectedSaturation | Where-Object { $_ -notin $observed }).Count -eq 0
    } 90
    Wait-Smoke 'the recovered queue to drain' { (Get-CollectorMetrics).otelcol_exporter_queue_size -eq 0 }
    $markers = @(Get-SmokeRecords | Select-Object -ExpandProperty Marker)
    foreach ($tag in $rotationTags) {
        $deliveries = @($markers | Where-Object { $_ -eq "otel-smoke-$tag" }).Count
        if ($deliveries -ne 1) {
            throw "rotation marker $tag was delivered $deliveries times"
        }
    }
    $saturationDeliveries = @($markers | Where-Object { $_ -like 'otel-smoke-saturation-*' }).Count
    Write-Host "Rename and reopen delivered both files and retained checkpoints across restart. Queue saturation recovered all $($expectedSaturation.Count) distinct source records in $saturationDeliveries deliveries."
} catch {
    $failure = $_
    & docker @compose ps -a
    & docker @compose logs --no-color --tail 16 collector collector-state-init capture
    throw $failure
} finally {
    & docker @compose down --volumes --remove-orphans --timeout 6
    $cleanupExit = $LASTEXITCODE
    $env:ONES_LOG_DIR = $previousLogDirectory
    $env:ONES_OTLP_LOGS_ENDPOINT = $previousEndpoint
    $resolved = (Resolve-Path -LiteralPath $testDir).Path
    $expected = [System.IO.Path]::GetFullPath((Join-Path $workspace ".ones-otel-smoke-$testID"))
    if ($resolved -eq $expected -and (Split-Path -Parent $resolved) -eq $workspace) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
    if ($cleanupExit -ne 0) { throw "could not tear down isolated Compose project $projectName" }
}
