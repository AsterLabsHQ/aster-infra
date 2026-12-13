# Aster Infra & Docs (`aster-infra`)

Cross-repository infrastructure, local/production Docker Compose topology, observability collector configs, end-to-end acceptance test harness, and product/planning documentation for **Aster**.

## Layout

See the [development guidelines](AGENTS.md) for repository boundaries, infrastructure references and acceptance checks.

- `compose.yaml` — Multi-service local development stack (PostgreSQL 17, Kafka, observability, optional API server)
- `deploy/` — Dockerfiles, PostgreSQL runtime role provisioning (`deploy/postgres/provision-runtime.sql`), and OpenTelemetry collector configs (`deploy/observability/`)
- [`media/`](media/README.md) — Dedicated Linux media node, mTLS launcher, gVisor installation and isolation tests
- `scripts/acceptance/` — End-to-end acceptance suite (HTTP API scenarios, Webhook delivery, recovery and event relay)
- `docs/` — Product requirements, technical design, delivery & foundation hardening plans, progress records, and archived performance evidence (`docs/perf/`)

> Note: Frozen domain inventories and `table-ownership.yaml` live exclusively in [`AsterLabsHQ/aster-server/docs/arch/`](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch).

## Recommended Local Workspace Layout

```text
aster/
├── aster-server/   # https://github.com/AsterLabsHQ/aster-server
└── aster-infra/    # https://github.com/AsterLabsHQ/aster-infra
```

### Split services with discovery

The complete local stack now lives in **aster-server**. Run
`docker compose up -d --build` from its root, then `docker compose ps -a`.
Use its `docs/compose.md` for login, optional media and volume retention.
The [compatibility entry point](compose.all.yaml) needs the matching server
checkout next to this repository and Compose with `include` support. See the
[migration notes](docs/discovery.md#完整后端一键启动) before switching.

For the smaller stack with only the workflow worker, use `bash deploy/discovery/local.sh init`
for a separate local stack. See the [discovery guide](docs/discovery.md) for
private networking, generated credentials, startup, scaling and fault tests.
Run `bash deploy/discovery/check.sh` to validate the topology offline.
The default Compose stack and the pinned API acceptance server are unchanged.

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

### Server compatibility checks

[CI](.github/workflows/ci.yml) passes a pinned `server_ref` to the
[API acceptance workflow](.github/workflows/api-acceptance.yml) on pull
requests and pushes to `master`. The gate requires the full suite to pass.
On pull requests, the job first measures `cross-space-fields` alone on the
hosted runner in a separate database. Its logs include each request's
elapsed time and query parameters without cursor contents.

[Daily and manual runs](https://github.com/AsterLabsHQ/aster-infra/actions/workflows/api-acceptance.yml)
use the current `AsterLabsHQ/aster-server` master at checkout. They log the
resolved SHA and run the same full suite. The daily run is scheduled for
19:23 UTC (03:23 Singapore time the following day). To check the current
contract on demand, choose **Run workflow** on the infra default branch.
Failures appear on the run and in the failing scenario's logs.

When a server change affects the HTTP contract, the author of that change
owns the companion infra PR. After the server change merges, copy the full
40-character commit SHA from server master into `jobs.api-acceptance.with.server_ref`
in `.github/workflows/ci.yml`. Review the OpenAPI diff, update affected
fixtures and assertions, then run the suite against that exact checkout
with `-ServerRoot`. Include the server PR and test results in the infra PR.
The infra reviewer checks the SHA and the green PG17 gate before merging.

### Optional API container

`docker compose --profile fullstack up --build` starts PostgreSQL and
`aster-server`. The profile name is retained for existing callers. The API
uses single-organization addressing, defaults to `127.0.0.1:8080` and trusts
no forwarding proxies. The default authority follows `ASTER_SERVER_PORT`.
For a custom authority set `ONES_PRIMARY_DOMAIN` and send the matching `Host`.
This container profile is separate from the temporary loopback server used
by the acceptance runner.
