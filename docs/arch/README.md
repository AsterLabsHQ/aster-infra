# Architecture Inventories & Table Ownership (Single Source of Truth)

The backend owns the [architecture documents](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch). Use `context-map.md` for domain boundaries, `table-ownership.yaml` for current write ownership and `architecture-guard.md` for dependency rules. The backend verifies the current model and frozen inventories with `go run -mod=readonly ./cmd/archmap -check` and `tools/archguard`.

Do not maintain duplicate copies of `table-ownership.yaml` in this repository.
