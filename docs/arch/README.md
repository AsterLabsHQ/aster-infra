# Architecture Inventories & Table Ownership (Single Source of Truth)

The frozen architecture inventories (`table-ownership.yaml`, `dependency-map.md`, `lock-and-cursor-inventory.md`) and domain boundary guard specifications are maintained as a **single source of truth** inside [`AsterLabsHQ/aster-server/docs/arch/`](https://github.com/AsterLabsHQ/aster-server/tree/master/docs/arch) so every backend PR atomically enforces `cmd/archmap -check` and `internal/archguard`.

Do not maintain duplicate copies of `table-ownership.yaml` in this repository.