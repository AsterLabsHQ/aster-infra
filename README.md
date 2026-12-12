# Aster Infra & Docs (`aster-infra`)

Cross-repository infrastructure, local/production Docker Compose topology, observability collector configs, end-to-end acceptance test harness, and product/planning documentation for **Aster**.

## Layout

- `compose.yaml` — Multi-service local development stack (PostgreSQL 17, Kafka, observability, backend/frontend wiring)
- `deploy/` — Dockerfiles, PostgreSQL runtime role provisioning (`deploy/postgres/provision-runtime.sql`), and OpenTelemetry collector configs (`deploy/observability/`)
- `scripts/acceptance/` — End-to-end acceptance suite (Webhook recovery, event relay, and browser workflows)
- `docs/` — Product requirements, technical design, delivery & foundation hardening plans, progress records, and archived performance evidence (`docs/perf/`)

> Note: Frozen domain inventories and `table-ownership.yaml` live exclusively in [`AsterLabsHQ/aster-server/docs/arch/`](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch).

## Recommended Local Workspace Layout

```text
aster/
├── aster-server/   # https://github.com/AsterLabsHQ/aster-server
├── aster-web/      # https://github.com/AsterLabsHQ/aster-web
└── aster-infra/    # https://github.com/AsterLabsHQ/aster-infra
```

### Local fullstack Host and acceptance

The fullstack profile uses single-organization addressing. Open the Web UI at
`http://localhost:5173` by default. To use `127.0.0.1` in the browser instead,
set `ONES_PRIMARY_DOMAIN=127.0.0.1` in `.env` and recreate the fullstack
services. Use a bare host because the Web proxy forwards the hostname without
the port. For a direct request to the containerized API, send the configured
`ONES_PRIMARY_DOMAIN` as the `Host` header. The backend trusts forwarding headers
from the fixed Web proxy IP on the dedicated `fullstack-proxy` bridge.

Start PostgreSQL with `docker compose up -d --wait postgres`, install the Web
dependencies with `npm ci` in `aster-web`, then run
`pwsh -File scripts/acceptance/run.ps1` from this repository. The browser runner
uses an isolated database and a loopback API with the configured acceptance
port. Run `-Scenario auth-bootstrap` to verify just the setup link and the
four browser member sessions. For separate checkouts, supply `-ServerRoot`
and `-WebRoot`. The event
relay, recovery and Webhook scripts also accept `-ServerRoot`.