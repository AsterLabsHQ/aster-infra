# Aster Multi-Repo Workspace Guide

## Repository Map (`AsterLabsHQ`)

| Repository | Local Folder | Responsibility |
| --- | --- | --- |
| `AsterLabsHQ/aster-server` | `aster/aster-server` | Go backend engine, PostgreSQL 17 baseline, `api/openapi.yaml`, `docs/arch/` single source, backend & Docker CI |
| `AsterLabsHQ/aster-web` | `aster/aster-web` | React + TypeScript + Vite client, non-root Nginx production container, frontend CI |
| `AsterLabsHQ/aster-infra` | `aster/aster-infra` | Docker Compose topology, observability configs, acceptance harness, cross-cutting docs |
| `AsterLabsHQ/.github` | — | Organization profile, shared YAML Issue Forms, PR template, `SECURITY.md` |

## Quick Bootstrap

For the complete backend alone, run `docker compose up -d --build` in the
`aster-server` checkout. The steps below are for cross-repository development.

1. Clone `aster-infra` and `aster-server` side by side under `aster/` for [API acceptance](../README.md#local-api-acceptance). The client checkout is optional.
2. Open `aster.code-workspace` in VS Code / Antigravity for unified multi-root search, Go/TS tooling, and LF formatting.
3. Start local PostgreSQL 17:
   ```bash
   cd aster-infra
   docker compose up -d
   ```
4. Optional profiles:
   - Event bus (Kafka 4.1): `docker compose --profile event-bus up -d`
   - Containerized API (PostgreSQL + `aster-server`): `docker compose --profile fullstack up --build`

## Cross-Repo Contract Flow

- `aster-server/api/openapi.yaml` is the **sole source of truth** for HTTP APIs (enforced on every backend PR by `TestOpenAPIMatchesRegisteredRoutes`).
- `aster-web/scripts/sync-openapi.ps1` syncs the pinned OpenAPI contract from `../aster-server/api/openapi.yaml` for TypeScript SDK generation.
- `aster-server/docs/arch/table-ownership.yaml` is the **sole source of truth** for domain table ownership (enforced atomically by `tools/archguard` and `cmd/archmap -check`).
