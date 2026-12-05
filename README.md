# Aster Infra & Docs (`aster-infra`)

Cross-repository infrastructure, local/production Docker Compose topology, observability collector configs, end-to-end acceptance test harness, and product/planning documentation for **Aster**.

## Layout

- `compose.yaml` — Multi-service local development stack (PostgreSQL 17, Kafka, observability, backend/frontend wiring)
- `deploy/` — Dockerfiles, PostgreSQL runtime role provisioning (`deploy/postgres/provision-runtime.sql`), and OpenTelemetry collector configs (`deploy/observability/`)
- `scripts/acceptance/` — End-to-end acceptance suite (Keycloak OIDC, Webhook recovery, event relay, and browser workflows)
- `docs/` — Product requirements, technical design, delivery & foundation hardening plans, progress records, and archived performance evidence (`docs/perf/`)

> Note: Frozen domain inventories and `table-ownership.yaml` live exclusively in [`AsterLabsHQ/aster-server/docs/arch/`](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch).

## Recommended Local Workspace Layout

```text
aster/
├── aster-server/   # https://github.com/AsterLabsHQ/aster-server
├── aster-web/      # https://github.com/AsterLabsHQ/aster-web
└── aster-infra/    # https://github.com/AsterLabsHQ/aster-infra
```