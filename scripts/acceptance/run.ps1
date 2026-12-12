param(
    [ValidateSet('all', 'auth-bootstrap', 'template-import', 'compound-fields', 'formula-fields', 'conditional-task-templates', 'conditional-workflows', 'conditional-role-defaults', 'workflow-resources', 'cross-space-paths', 'cross-space-sync', 'cross-space-flow', 'cross-space-flow-node', 'cross-space-flow-prerequisite', 'cross-space-node-sync', 'node-assignees', 'node-assignee-defaults', 'node-personal-plan', 'node-tasks', 'node-dynamic-plan', 'node-date-coverage', 'node-date-linkage', 'milestone-node', 'panorama-views', 'work-calendar', 'milestone-joint-schedule', 'node-date-change-linkage', 'template-date-rules', 'shared-plan-draft', 'generated-plan-deliverables', 'record-plan', 'business-lines', 'business-line-node-grants', 'business-line-forms', 'business-line-authoring', 'business-line-views', 'business-line-management', 'business-line-detail-forms', 'business-line-role-defaults', 'business-line-role-appearance', 'record-role-appearance', 'automation-deadlines', 'automation-collection', 'automation-status-transition', 'space-settings', 'work-item-type-lifecycle', 'space-user-groups', 'record-links', 'field-help', 'detail-relation-views', 'detail-relation-actions', 'cross-project-query')][string]$Scenario = 'all',
    [string]$BrowserPath = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    [int]$WebPort = 5174,
    [int]$ApiPort = 8081,
    [int]$DebugPort = 9237,
    [string]$ServerRoot = (Join-Path $PSScriptRoot '../../../aster-server'),
    [string]$WebRoot = (Join-Path $PSScriptRoot '../../../aster-web'),
    [switch]$ExternalWorkflowWorker
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$runId = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$runtime = Join-Path $repo ".ones-acceptance-$runId"
$database = "ones_acceptance_$runId"
$processes = @()
$browserProcess = $null
$serviceLogs = @()
$createdDatabase = $false
$failed = $false
$previousEnv = @{}
$nodePath = (Get-Command node).Source
$server = (Resolve-Path -LiteralPath $ServerRoot).Path
$frontend = (Resolve-Path -LiteralPath $WebRoot).Path
$apiListener = "127.0.0.1:$ApiPort"
$apiOrigin = ([Uri]"http://$apiListener").GetLeftPart([UriPartial]::Authority)
$apiAuthority = ([Uri]$apiOrigin).Authority

function Set-PilotEnvironment($name, $value) {
    if (!$previousEnv.ContainsKey($name)) {
        $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    [Environment]::SetEnvironmentVariable($name, $value)
}

function Wait-PilotHttp($uri) {
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline) {
        try { return Invoke-RestMethod -Uri $uri -TimeoutSec 2 } catch { Start-Sleep -Milliseconds 150 }
    }
    throw "No response from $uri"
}

function Complete-PilotSetup($uri, $token) {
    $password = [Guid]::NewGuid().ToString('N')
    $payload = @{ token = $token; password = $password } | ConvertTo-Json -Compress
    $null = Invoke-WebRequest -UseBasicParsing -Uri "$uri/open/v1/auth/password-setup:complete" -Method Post `
        -ContentType 'application/json' -Body $payload -SessionVariable loginSession
    $identity = Invoke-RestMethod -Uri "$uri/open/v1/auth/session" -WebSession $loginSession
    $cookie = $loginSession.Cookies.GetCookies([Uri]$uri)['ones_session']
    if (!$cookie -or !$identity.csrfToken -or !$identity.memberId) { throw 'Fixture login returned an incomplete session' }
    return @{ identity = $identity; cookie = "ones_session=$($cookie.Value)"; webSession = $loginSession }
}

function Write-PilotServiceFailures {
    foreach ($log in $serviceLogs) {
        if (!(Test-Path -LiteralPath $log -PathType Leaf)) { continue }
        Get-Content -LiteralPath $log -Tail 200 -ErrorAction SilentlyContinue | ForEach-Object {
            try { $entry = $_ | ConvertFrom-Json -ErrorAction Stop } catch { $entry = $null }
            if ($entry -and ($entry.level -in 'WARN', 'ERROR' -or $entry.status -ge 500)) {
                $summary = $entry | Select-Object event, operation, route, status, error_code, error_type, request_id, duration_ms
                Write-Output "$(Split-Path -Leaf $log) $($summary | ConvertTo-Json -Compress)"
            }
        }
    }
}

if (!(Test-Path -LiteralPath $BrowserPath -PathType Leaf)) { throw "Browser executable not found at $BrowserPath" }
$ports = @($WebPort..($WebPort + 3)) + @($ApiPort, $DebugPort)
if (($ports | Sort-Object -Unique).Count -ne $ports.Count) { throw 'Acceptance ports must be distinct' }
foreach ($port in $ports) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
    try { $listener.Start() } finally { $listener.Stop() }
}

Push-Location $repo
try {
    New-Item -ItemType Directory -Path $runtime | Out-Null
    $browserProfile = Join-Path $runtime 'browser'
    $binary = Join-Path $runtime 'ones-acceptance.exe'
    $assets = Join-Path $runtime 'assets'
    $databasePort = if ($env:ONES_POSTGRES_PORT) { $env:ONES_POSTGRES_PORT } else { '55432' }
    $databasePassword = if ($env:ONES_POSTGRES_PASSWORD) { $env:ONES_POSTGRES_PASSWORD } else { 'ones_local' }
    $encodedPassword = [Uri]::EscapeDataString($databasePassword)
    Set-PilotEnvironment 'ONES_PLAIN_HTTP' '1'
    Set-PilotEnvironment 'ONES_TENANT_ADDRESS_MODE' 'single'
    Set-PilotEnvironment 'ONES_PRIMARY_DOMAIN' $apiAuthority
    Set-PilotEnvironment 'ONES_AUTH_TRUSTED_PROXY_CIDRS' $null
    Set-PilotEnvironment 'ONES_DATABASE_URL' "postgres://ones:${encodedPassword}@127.0.0.1:${databasePort}/${database}?sslmode=disable"
    Set-PilotEnvironment 'ONES_ACCEPTANCE_CDP_URL' "http://127.0.0.1:$DebugPort"
    Set-PilotEnvironment 'ONES_ACCEPTANCE_OAUTH_URL' "$apiOrigin/oauth/token"
    $workflowWorkerMode = if ($ExternalWorkflowWorker) { 'external' } else { 'inline' }
    Set-PilotEnvironment 'ONES_WORKFLOW_JOBS' $workflowWorkerMode
    Set-PilotEnvironment 'ONES_WEBHOOK_SIGNING_KEY' $null

    Push-Location $server
    try {
        go build -mod=readonly -o $binary ./cmd/ones
        if ($LASTEXITCODE) { throw 'Backend build failed' }
    } finally { Pop-Location }
    Push-Location $frontend
    try {
        & $nodePath node_modules/typescript/bin/tsc -b
        if ($LASTEXITCODE) { throw 'Frontend type check failed' }
        & $nodePath node_modules/vite/bin/vite.js build --outDir $assets --emptyOutDir
        if ($LASTEXITCODE) { throw 'Frontend build failed' }
    } finally { Pop-Location }

    docker compose exec -T postgres createdb -U ones $database
    if ($LASTEXITCODE) { throw 'Could not create the acceptance database' }
    $createdDatabase = $true
    & $binary migrate
    if ($LASTEXITCODE) { throw 'Acceptance database migration failed' }
    $created = @(& $binary create-tenant "acceptance-$runId" '验收组织' `
        --owner-login 'acceptance-admin' --owner-name '验收管理员')
    if ($LASTEXITCODE) { throw 'Could not initialize the acceptance tenant' }
    $links = @($created | Where-Object { $_.StartsWith('password setup link: ') })
    $setup = $null
    if ($links.Count -ne 1 -or
        ![Uri]::TryCreate($links[0].Substring('password setup link: '.Length), [UriKind]::Absolute, [ref]$setup) -or
        $setup.Scheme -cne 'http' -or $setup.Authority -cne $apiAuthority -or $setup.AbsolutePath -cne '/' -or
        $setup.UserInfo -or $setup.Query -or $setup.Fragment -cnotmatch '^#password-setup=(ones_setup_[A-Za-z0-9_-]{43})$') {
        throw 'Expected one absolute password setup link on the acceptance API authority'
    }
    $initialSetup = $Matches[1]

    Set-PilotEnvironment 'ONES_HTTP_ADDR' $apiListener
    $apiLog = Join-Path $runtime 'api.stderr.log'
    $serviceLogs += $apiLog
    $processes += Start-Process -FilePath $binary -ArgumentList @('serve') -WindowStyle Hidden -PassThru -RedirectStandardError $apiLog
    Wait-PilotHttp "$apiOrigin/healthz" | Out-Null

    $admin = Complete-PilotSetup $apiOrigin $initialSetup
    $roles = @(@{ settings = 'ADMIN'; session = $admin })
    $fixtures = @(
        @{ settings = 'MEMBER_A'; login = 'acceptance-member-a'; name = '评审成员甲' },
        @{ settings = 'MEMBER_B'; login = 'acceptance-member-b'; name = '评审成员乙' },
        @{ settings = 'VIEWER'; login = 'acceptance-viewer'; name = '观察成员' }
    )
    $csrf = @{ 'X-CSRF-Token' = $admin.identity.csrfToken }
    foreach ($fixture in $fixtures) {
        $input = @{ name = $fixture.name; kind = 'human'; login = $fixture.login } | ConvertTo-Json -Compress
        $member = Invoke-RestMethod -Uri "$apiOrigin/open/v1/tenant/members" -Method Post -ContentType 'application/json' `
            -Headers $csrf -WebSession $admin.webSession -Body $input
        $invitation = Invoke-RestMethod -Uri "$apiOrigin/open/v1/tenant/members/$($member.id)/password-setup" -Method Post `
            -Headers $csrf -WebSession $admin.webSession
        $session = Complete-PilotSetup $apiOrigin $invitation.token
        if ($session.identity.memberId -ne $member.id) { throw 'Fixture session has the wrong member identity' }
        $roles += @{ settings = $fixture.settings; session = $session }
    }
    Set-PilotEnvironment 'ONES_ACCEPTANCE_ADMIN_MEMBER_ID' $admin.identity.memberId

    if ($ExternalWorkflowWorker) {
        $workerLog = Join-Path $runtime 'workflow.stderr.log'
        $serviceLogs += $workerLog
        $workflowWorker = Start-Process -FilePath $binary -ArgumentList @('run-workflow-jobs') -WindowStyle Hidden -PassThru -RedirectStandardError $workerLog
        $processes += $workflowWorker
    }

    for ($index = 0; $index -lt $roles.Count; $index++) {
        $role = $roles[$index]
        $web = $WebPort + $index
        $origin = "http://127.0.0.1:$web"
        Set-PilotEnvironment 'API_PROXY_TARGET' $apiOrigin
        Set-PilotEnvironment "ONES_ACCEPTANCE_$($role.settings)_URL" $origin
        Set-PilotEnvironment "ONES_ACCEPTANCE_$($role.settings)_ID" $role.session.identity.memberId
        Set-PilotEnvironment 'ONES_ACCEPTANCE_FIXTURE_COOKIE' $role.session.cookie
        Set-PilotEnvironment 'ONES_ACCEPTANCE_FIXTURE_CSRF' $role.session.identity.csrfToken
        $preview = Join-Path $PSScriptRoot 'preview-config.mjs'
        $processes += Start-Process -FilePath $nodePath -WorkingDirectory $frontend `
            -ArgumentList @('node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', [string]$web,
                '--outDir', ('"{0}"' -f $assets), '--config', ('"{0}"' -f $preview)) `
            -WindowStyle Hidden -PassThru
        $identity = Wait-PilotHttp "$origin/open/v1/me"
        if ($identity.id -ne $role.session.identity.memberId) { throw "Unexpected member on $origin" }
    }
    Set-PilotEnvironment 'ONES_ACCEPTANCE_FIXTURE_COOKIE' $null
    Set-PilotEnvironment 'ONES_ACCEPTANCE_FIXTURE_CSRF' $null

    $browserProcess = Start-Process -FilePath $BrowserPath -WindowStyle Hidden -PassThru `
        -ArgumentList @("--user-data-dir=`"$browserProfile`"", '--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run', `
            '--remote-debugging-address=127.0.0.1', "--remote-debugging-port=$DebugPort", 'about:blank')
    Wait-PilotHttp "http://127.0.0.1:$DebugPort/json/version" | Out-Null
    $automationWorkerStarted = $false
    foreach ($name in @('auth-bootstrap', 'template-import', 'compound-fields', 'formula-fields', 'conditional-task-templates', 'conditional-workflows', 'conditional-role-defaults', 'workflow-resources', 'cross-space-paths', 'cross-space-sync', 'cross-space-flow', 'cross-space-flow-node', 'cross-space-flow-prerequisite', 'cross-space-node-sync', 'node-assignees', 'node-assignee-defaults', 'node-personal-plan', 'node-tasks', 'node-dynamic-plan', 'node-date-coverage', 'node-date-linkage', 'milestone-node', 'panorama-views', 'work-calendar', 'milestone-joint-schedule', 'node-date-change-linkage', 'template-date-rules', 'shared-plan-draft', 'generated-plan-deliverables', 'record-plan', 'business-lines', 'business-line-node-grants', 'business-line-forms', 'business-line-authoring', 'business-line-views', 'business-line-management', 'business-line-detail-forms', 'business-line-role-defaults', 'business-line-role-appearance', 'record-role-appearance', 'automation-deadlines', 'automation-collection', 'automation-status-transition', 'space-settings', 'work-item-type-lifecycle', 'space-user-groups', 'record-links', 'field-help', 'detail-relation-views', 'detail-relation-actions', 'cross-project-query')) {
        if ($Scenario -ne 'all' -and $Scenario -ne $name) { continue }
        if (!$automationWorkerStarted -and $name -in @('automation-deadlines', 'automation-collection', 'automation-status-transition')) {
            $automationWorkerStarted = $true
            $automationLog = Join-Path $runtime 'automation.stderr.log'
            $serviceLogs += $automationLog
            $processes += Start-Process -FilePath $binary -ArgumentList @('run-automation') -WindowStyle Hidden -PassThru -RedirectStandardError $automationLog
        }
        Write-Output "Running acceptance scenario: $name"
        & $nodePath (Join-Path $PSScriptRoot "$name.mjs")
        if ($LASTEXITCODE) {
            Write-Warning "Acceptance scenario $name exited with code $LASTEXITCODE"
            Write-PilotServiceFailures
            $failed = $true
        }
    }
    if ($ExternalWorkflowWorker -and $workflowWorker.HasExited) { throw 'The independent workflow worker exited early' }
} catch {
    Write-PilotServiceFailures
    throw
} finally {
    if ($browserProcess) {
        if (!$browserProcess.HasExited) {
            # Edge's child processes can hold the isolated profile after the parent stops.
            & taskkill.exe /PID ([string]$browserProcess.Id) /T /F 2>$null | Out-Null
        }
        if (!$browserProcess.WaitForExit(5000)) {
            Write-Warning 'The isolated browser did not stop within five seconds'
            $failed = $true
        }
        $browserProcess.Dispose()
    }
    foreach ($process in $processes) {
        if (!$process.HasExited) { Stop-Process -InputObject $process -ErrorAction Continue }
        if (!$process.WaitForExit(5000)) {
            Write-Warning "Acceptance process $($process.Id) did not stop within five seconds"
            $failed = $true
        }
        $process.Dispose()
    }
    if ($createdDatabase) {
        docker compose exec -T postgres dropdb -U ones $database
        if ($LASTEXITCODE) { $failed = $true }
    }
    foreach ($name in $previousEnv.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnv[$name])
    }
    for ($attempt = 0; $attempt -lt 12; $attempt++) {
        $directory = Get-Item -LiteralPath $runtime -Force -ErrorAction SilentlyContinue
        if (!$directory) { break }
        $resolvedRuntime = (Resolve-Path -LiteralPath $directory.FullName).Path
        if ($resolvedRuntime -ne $runtime -or (Split-Path -Parent $resolvedRuntime) -ne $repo -or
            ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Refusing to remove an unexpected acceptance directory'
        }
        try {
            Remove-Item -LiteralPath $resolvedRuntime -Recurse -Force -ErrorAction Stop
            break
        } catch {
            if ($attempt -eq 11) {
                Write-Warning "Could not remove the isolated acceptance directory: $($_.Exception.Message)"
                $failed = $true
            } else {
                Start-Sleep -Milliseconds 250
            }
        }
    }
    Pop-Location
}
if ($failed) { exit 1 }
