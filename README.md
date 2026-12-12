# Aster Infra & Docs (`aster-infra`)

Cross-repository infrastructure, local/production Docker Compose topology, observability collector configs, end-to-end acceptance test harness, and product/planning documentation for **Aster**.

## Layout

- `compose.yaml` — Multi-service local development stack (PostgreSQL 17, Kafka, observability, optional API server)
- `deploy/` — Dockerfiles, PostgreSQL runtime role provisioning (`deploy/postgres/provision-runtime.sql`), and OpenTelemetry collector configs (`deploy/observability/`)
- `scripts/acceptance/` — End-to-end acceptance suite (HTTP API scenarios, Webhook delivery, recovery and event relay)
- `docs/` — Product requirements, technical design, delivery & foundation hardening plans, progress records, and archived performance evidence (`docs/perf/`)

> Note: Frozen domain inventories and `table-ownership.yaml` live exclusively in [`AsterLabsHQ/aster-server/docs/arch/`](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch).

## Recommended Local Workspace Layout

```text
aster/
├── aster-server/   # https://github.com/AsterLabsHQ/aster-server
└── aster-infra/    # https://github.com/AsterLabsHQ/aster-infra
```

### Local API acceptance

Use PowerShell 7, Docker Compose, Node.js 22.12 or later and the Go toolchain
specified in `aster-server/go.mod`. Run from this repository with the server
checkout next to it. The scenarios use Node built-ins and call the server
directly. No client build, npm packages or browser are required.

```powershell
docker compose up -d --wait postgres
pwsh -NoProfile -File scripts/acceptance/run.ps1
```

The runner builds the server, migrates a new temporary PostgreSQL 17 database,
redeems the owner's setup link and provisions three more member sessions.
It binds the API to `127.0.0.1:8081` by default. Each scenario uses its own
project data and receives the four sessions on standard input. The runner
reports failed scenarios, stops its processes, drops the temporary database
and exits nonzero on failure. PostgreSQL remains available for other work.
Set `ONES_POSTGRES_PORT` and `ONES_POSTGRES_PASSWORD` in the calling environment
if you override the Compose defaults.

```powershell
pwsh -File scripts/acceptance/run.ps1 -Scenario auth-bootstrap
pwsh -File scripts/acceptance/run.ps1 -Scenario "space-settings,record-links" -ApiPort 8181
pwsh -File scripts/acceptance/run.ps1 -ServerRoot ../aster-server -ExternalWorkflowWorker
```

The default is `-Scenario all`. See the list in [run.ps1](scripts/acceptance/run.ps1).
The external worker option exercises queued workflow execution. Scheduled
automation scenarios start a separate worker and wait for real minute boundaries.
Event relay, recovery and Webhook checks have separate entry points and also
accept `-ServerRoot`.

### Optional API container

`docker compose --profile fullstack up --build` starts PostgreSQL and
`aster-server`. The profile name is retained for existing callers. The API
uses single-organization addressing, defaults to `127.0.0.1:8080` and trusts
no forwarding proxies. The default authority follows `ASTER_SERVER_PORT`.
For a custom authority set `ONES_PRIMARY_DOMAIN` and send the matching `Host`.
This container profile is separate from the temporary loopback server used
by the acceptance runner.
