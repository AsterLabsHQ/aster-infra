# 基座专项 Wave A（Codex 线）交叉审核报告

> **审核日期**：2026-12-05
> **审核对象**：工作树 `backend-arch`，分支 `refactor/foundation-arch-authz`，提交区间 `0fbf046..eae3798`（含 C-A1 `6b0dbe7`、C-A2 `42cf231`、C-A3 `eae3798`）
> **对照基线**：`backend` `master` 冻结提交 `0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5`（标签 `v0.9-pre-hardening-baseline`）
> **审核方式**：只读源码级审查 + 独立命令复跑校验（未修改任何文件、未改动 `master`）
> **审核结论**：**✅ 可以进入 Sync Gate 1（0 项硬阻断）**；建议在 Sync Gate 1 合仓收口时同步解决 `M1`（唯一真相源路径对齐）与 `M2`（补齐 `pgconn.Pipeline` 拦截，约 2 行），并在 Wave B 首切片落地前对齐 `M3–M5`。

---

## 一、独立复跑验证记录

在 `backend-arch`（分支 `refactor/foundation-arch-authz`，工作树干净）执行只读复核命令：

| 验证项 | 命令 | 结果 | 关键证据 |
|---|---|---|---|
| C-A1 测绘可复现 | `go run -mod=readonly ./cmd/archmap -check` | **PASS** | `dependency-map.md`、`table-ownership.yaml`、`lock-and-cursor-inventory.md` 三份冻结产物 100% 重现一致 |
| C-A3 架构门禁套件 | `go test -mod=readonly -count=1 -v ./internal/archguard` | **PASS** | 7/7 全部通过（`38.765s`），含两个走统一入口 `CheckArchitecture` 的负向自测 |
| C-A2 授权 SQL 单测与零外部依赖 | `go test -mod=readonly -count=1 -v ./internal/authzsql` 与 `go list -deps` | **PASS** | 4/4 通过（`0.501s`）；`internal/authzsql` 仅依赖 Go 标准库 |
| 静态检查 | `go vet -mod=readonly ./...` | **PASS** | 全仓零告警 |
| 基线 DDL 对象实盘核对 | 扫描 `internal/store/migrations/0001_baseline.sql` | **PASS** | 实有 **178** 应用表（含迁移账本 179）、**7** 视图、**71** 函数、**56** 触发器（Tier A=21 / B=20 / C=15）、**387** 外键，与 [table-ownership.yaml](arch/table-ownership.yaml) 完全一致 |
| 锁序文档源码锚点核对 | 校验 [lock-and-cursor-map.md](arch/lock-and-cursor-map.md) 全量行号链接 | **PASS** | 共 **106** 处源码锚点，**0** 断链、**0** 越界 |

---

## 二、问题清单（按严重程度排序）

### 高优先级 / 硬阻断（Critical / Blocker）

**无（0 项）**。未发现破坏授权等价性、锁安全或基线行为的缺陷。

---

### 中优先级（Medium — 不阻断 Wave A，但 Sync Gate 1 或 Wave B 首切片前需处理）

#### [M1 · C-A3 / Sync Gate 1] `docs/arch/` 存在两套副本且 `archguard` 硬编码读 `backend/` 内路径，合仓即断
- **源码位置**：
  - `backend-arch/internal/archguard/sql_registry.go:18, 63`（`const tableRegistryPath = "docs/arch/table-ownership.yaml"`，相对 Go 模块根读取）
  - `backend-arch/cmd/archmap/main.go:22`（`-out` 默认 `"docs/arch"`）
  - 对比工作区根 `docs/arch/` 与 `backend-arch/docs/arch/`
- **实测证据**：两处均存有 8 份架构产物；除 `table-ownership.yaml` 与 `architecture-guard.md` 哈希一致外，其余 6 份 `.md` 文件字节哈希已不一致（相对源码链接前缀分别为 `../../backend/...` 与 `../../...`）。Sync Gate 1 合入统一 Monorepo 后，若删除 `backend/docs/arch/` 仅留仓根 `docs/arch/`，`go test ./internal/archguard` 会立即因找不到 `backend/docs/arch/table-ownership.yaml` 而红灯；若两份并存，Wave B 修改表归属将持续漂移。
- **处理建议**：Sync Gate 1 合仓时将唯一真相源收口到仓根 `docs/arch/`，同步调整 `sql_registry.go`（与 `writes_test.go` `copyArchitectureFixture`）按 `../docs/arch/table-ownership.yaml` 解析（或兼容单仓/Monorepo 路径），并删除 `backend/docs/arch/` 重复目录。

#### [M2 · C-A3] `internal/archguard/writes.go` 漏拦截 `pgconn.Pipeline` 与 `SQLUnmanaged` 自定义签名包装器
- **源码位置**：
  - `backend-arch/internal/archguard/writes.go:175-188`（`pgconn` 方法表）
  - `backend-arch/internal/archguard/writes.go:197-223`（`resolveSQLInterface`）
- **实测证据**：
  1. 对当前 `go.mod` 锁定的 `github.com/jackc/pgx/v5/pgconn` 执行 `go doc pgconn.PgConn` 与 `go doc pgconn.Pipeline` 证实，驱动提供 `(*PgConn).StartPipeline(ctx) *Pipeline` 及 `Pipeline.SendQueryParams(sql, ...)` / `SendPrepare(name, sql, ...)` / `SendQueryPrepared(...)`（另 `(*PgConn).Conn()` 暴露底层 `net.Conn`），但 `writes.go:175-188` 未登记这些方法。受管包（哪怕是 `SQLReadOnly` / `SQLForbidden`）调用 `pgConn.StartPipeline(ctx).SendQueryParams("DELETE FROM records", ...)` 可零报错绕过 `CheckArchitecture`。
  2. `resolveSQLInterface` 仅识别首个返回值类型为 `database/sql.{Result,Rows,Row,Stmt}`、`pgx.{Rows,Row}` 或 `pgconn.CommandTag` 且方法名精确匹配 `Exec/Query/QueryRow/Prepare/*Context/CopyFrom` 的本地接口。若 `SQLUnmanaged` 层（`cmd/ones` / `internal/api` / `internal/store`）通过自定义返回签名（例如仅返 `error`）或闭包函数把 SQL 执行能力注入 L3/L4，门禁不会报错。
- **处理建议**：在 `writes.go:186` 的 `opaqueSQLSink` 列表顺手补入 `"StartPipeline"`, `"SendPrepare"`, `"SendQueryParams"`, `"SendQueryPrepared"`, `"Conn"`（最小改动约 2 行，建议顺带补 1 条测试探针）；同时在 Wave B 评审规范中禁止 `SQLUnmanaged` 向 L3/L4 注入泛化 raw-SQL 执行接口。

#### [M3 · C-A1 / C-A3] 区域节假日维护适合做 Wave B 首切片，但落地时会撞上 2 个真实门禁约束
- **源码位置**：
  - [docs/arch/context-map.md](arch/context-map.md#L30-L34)
  - `backend-arch/internal/archguard/packages.go:294-296`
  - `backend-arch/internal/archmap/sql_paths.go:28` 与 `backend-arch/internal/archguard/sql_registry.go:128-130`
  - `backend-arch/internal/store/migrate.go:66`、`tenant_work_calendar.go:110`、`platform_holiday_calendar.go:365-467`
- **评估与证据**：
  - **选型成立**：`platform_holiday_calendars` 与 `platform_holiday_calendar_days` 仅有 2 张写表、0 条业务入站外键、全部 SQL 集中在单一文件 `platform_holiday_calendar.go`，明显比 `tenant_planning_teams`（至少 5 条外键耦合）更适合作为 Wave B 首个端到端示范切片。
  - **2 个需提前定案的实操耦合点**：
    1. `packages.go:294` 规定 `legacyStorePackage`（`internal/store`）仅允许依赖 L1/L2，**禁止 import L3 `internal/domain/planning`**。但启动内置节假日种子（`store.Migrate` → `seedBuiltinHolidayCalendars`，被 480+ 集成测试夹具直接调用）与租户工作日历只读查询（`tenant_work_calendar.go:110`）仍留在 `internal/store`，无法直接调 `internal/domain/planning`，需在切片设计中明确通过 L1/L2 窄回调或过渡期接口桥接；
    2. 一旦从 `internal/store` 移除 `seedBuiltinHolidayCalendars`，`archguard` 的 `compareSQLInventory`（`WritePaths` 对比）会立刻触发漂移报错，须同步更新 `sql_paths.go` 与 `table-ownership.yaml`。

#### [M4 · C-A1] `tasks` 归属文档与 YAML 登记不一致，且 `idempotency_keys` 存在跨域直接写入
- **源码位置**：
  - [docs/arch/context-map.md](arch/context-map.md#L9) vs `backend-arch/internal/archmap/sql_ownership.go:45` 与 `backend-arch/internal/store/records.go:675`
  - `backend-arch/internal/archmap/sql_ownership.go:37` vs `backend-arch/internal/store/work_time_entries.go:420`
- **实测证据**：
  1. `context-map.md:9` 将“任务”列为 `workitem` 独占业务事实，且 `records.go:675` 在创建工作项主干事务内直接执行 `INSERT INTO tasks`；但 `sql_ownership.go:45` 与 `table-ownership.yaml` 将 `tasks` 归属给了 `planning`。
  2. `idempotency_keys` 在 `sql_ownership.go:37` 归属 `workitem`，但实际扫描发现归属 `planning` 的 `work_time_entries.go:420` 也直接执行 `INSERT INTO idempotency_keys`。
- **处理建议**：在 Wave B 拆 `workitem` / `planning` 之前统一修订 `context-map.md` 与 `table-ownership.yaml`，明确 `tasks` 的单一写主（或走 `usecase` 编排），并评估将 `idempotency_keys` 划归 `platform` 或统一走共享幂等写命令。

#### [M5 · C-A3] 静态 SQL 表达式解析对 Wave B 动态查询与 `platform/db` helper 存在严格限制（需提前约定写法）
- **源码位置**：
  - `backend-arch/internal/archguard/sql_expression.go:45-78, 94-129`
  - `backend-arch/internal/archguard/packages.go:192-193, 201-202, 311-315`
- **实测证据**：
  - `sql_expression.go` 仅接受常量、函数内不可变局部变量的 `+` 拼接与 9 个已登记 `authzsql` 谓词调用；**不支持**包级 `var` SQL 模板（`variable.Parent() != pkg.Scope()`，而现有 `store` 中如 `record_history.go:150`、`record_review_issues.go:325` 大量使用包级 `var`）、`strings.Join`/`strings.Builder`/`fmt.Sprintf` 动态拼条件，以及传 `query string` 参数的 `platform/db` 通用扫描 helper（调用点会因 `opaque SQL statement` 报错）。
  - 同理，`internal/platform/*` 子包互引（如 `platform/jobs` 引 `platform/db`）或 `internal/query/*` 共享内部子包均会触发同层未登记拦截，须在 `sameLayerEdges` 显式登记。另外 `internal/usecase` 当前配置为 `SQLReadOnly`（允许直接查 SQL），建议确认是否收紧为 `SQLForbidden`（纯编排不直连 SQL）。
- **说明**：这是刻意的 fail-closed 严格设计，不构成安全漏洞，但需要在 Wave B 启动 `G-B1` (`platform/db`) 和 `G-B4` (`query/*`) 前明确可验证的静态拼装/白名单写法规范。

---

### 低优先级 / 核查确认项（Low / Info）

#### [L1 · C-A1 黄金链] 黄金链 2 漏记外层保存点 `SAVEPOINT apply_node_intent`
- **源码位置**：[docs/arch/lock-and-cursor-map.md](arch/lock-and-cursor-map.md#L64-L65) vs `backend-arch/internal/store/record_node_intent_worker.go:134-145`。
- **核查结论**：四条黄金链从 HTTP/CLI 入口到锁序、写表、事件/通知与对外投影整体均可一一对应真实源码。仅黄金链 2 描述了自动完成的 `SAVEPOINT deliverable_automatic_node`，未提及意图 worker 外层的 `SAVEPOINT apply_node_intent`。Wave C 实现 `stream_sequence` 事务尾置取号与保存点回滚覆盖时，需把该保存点与导入、自动完成、跨空间写回、自动化动作一并纳入验证集合。

#### [L2 · C-A2 授权等价性与 S 档延迟归因] `internal/authzsql` 等价性通过；两项管理员慢点确认为短采样尾抖动
- **授权等价性核对**：逐项审查 `6b0dbe7..42cf231` 涉及的 102 个 `internal/store/*.go` 文件及 128 处调用点：
  - 生命周期（`Active` / `NotDeleted` / `Deleted` / `Historical`）、应用身份（`NULL::text` / `false`）、直接角色与间接权限组、过滤与分页顺序均与原实现 **100% 等价**；
  - `internal/authzsql/references.go` 无任何 raw SQL 片段构造器，`Table` / `Param` / `Column` / `Ref` 严格校验标识符与标量形态，`preventShadow` 完整防护了 `visibility_type`、`public_kind`、`access_group`、`access_group_member`、`access_member`、`role_grant`、`requested` 别名遮蔽。
  - 看板/全景对象级组授权（`metric_boards.go:140`、`panorama_view_access.go:51`）仍内联在 `store` 中，不属于工作项行/字段谓词，Wave B 拆 `query/views` 时可按需复用 `authzsql.ActivePermissionGroup`。
- **两项 S 档管理员延迟偏高归因（已核实）**：
  1. **源码证明**：`record_history.go:150` 的 `recordHistoryQuery` 为进程启动期仅求值一次的包级 `var`，零每请求开销；`internal/api/` 在 `6b0dbe7..42cf231` 中 **0 字节变动**；管理员详情与列表路径每请求仅在 `work_item_version.go:102, 117` 调用 `authzsql.FieldReadable`/`RowVisible` 生成与基线字节级完全一致的 SQL（Go 侧校验开销 `< 3 µs`）。
  2. **数据证明**：核对两轮 S 档报告（`.az7qa-a361.tmp/foundation-c-a2-candidate-S-ffc2685632-70b90d.md` 与 `repeat`）发现，第二轮中同底层 Store 查询 `project_list_page1`（`admin`）**反快 -38.9%**（`21.58 → 13.19 ms`），而完全不走 `authzsql` 的 `notifications_unread_count`（`admin`）却也跳涨 **+83.2%**（`7.21 → 13.20 ms`）；两项管理员场景的 `p50` 几乎无变化（`10.97 vs 12.37 ms`、`10.93 vs 15.60 ms`，距 150–200 ms 目标线仍有 5–6× 余量）。可确认为 Windows/Docker 2 秒短采样（约 112–135 次迭代）下少量尾部抖动触发 `compare.go`（`≥20% 且 >5ms`）告警，**并非 C-A2 代码退化**。

#### [L3 · C-A3 统一门禁入口与漂移检测覆盖范围]
- **统一入口确认**：
  - `TestPackageGuardRejectsInvalidImports`（`backend-arch/internal/archguard/packages_test.go:75`）覆盖反向分层、未登记同层、外部测试反向、直引 `store`、经未分类中间包传递引 `store` 五类违规，全部调用统一入口 `CheckArchitecture(ctx, root)`；
  - `TestArchitectureRejectsCrossOwnerSQL`（`backend-arch/internal/archguard/writes_test.go:62`）覆盖跨域 `INSERT`/`UPDATE`、引号内/表目标位注入 `authzsql` 谓词，以及在完整仓库副本中真实篡改 `0001_baseline.sql` 触发器定义（`AFTER → BEFORE`），同样走统一入口 `CheckArchitecture(ctx, root)`。
- **漂移检测覆盖面**：
  - 函数与触发器均比对全 token 级 `DefinitionSHA256`（含函数体、`WHEN` 条件、`UPDATE OF` 列、行/语句级作用域等），即使对象总数不变也能精确检出定义漂移；
  - 外键当前比对列/目标/动作/`DeleteSets`/`Deferrability` 但未存 `DefinitionSHA256`（未显式解析 `MATCH FULL` / `NOT VALID`），在单基线冻结期已被 `sql_sha256` 兜底；未来 Wave B/D 移除 Tier C 触发器或开启增量迁移（`0002_*.sql`）时，需同步演进 `sql_registry.go:55` 的单文件冻结校验及 `DROP TRIGGER/CONSTRAINT` 语义解析。
  - `runtimeSQLCommand`（`internal/archmap/sql_runtime.go:121-156`）暂不识别 PostgreSQL 14+ 的 CTE `SEARCH` / `CYCLE` 子句，表现为 fail-closed 报错，无绕过风险。

#### [L4 · 与 Gemini Wave A（`backend-eng` / `125a5e8`）合入兼容性确认]
- `rejectNestedGoModules` 仅扫描 `internal`、`cmd`、`api` 下的 `go.mod`，与 `backend-eng` 根目录新增的 `tools.mod` / `tools.sum` **完全无冲突**；
- C-A2 新增的 `authorization_read_baseline_test.go` 走 `openProjectModelTestDBWithTracer`，与 `backend-eng` 的 E4 `template-filecopy` 测试夹具天然兼容（参见 [e4-speedup-pilot.md](e4-speedup-pilot.md)）；
- `scripts/task.ps1 -Task check-arch -BackendDir backend-arch` 已实地验证可自动发现并跑绿全部 7 项 `internal/archguard` 测试。

---

## 三、进入 Sync Gate 1 的行动建议

1. **审核通过**：同意将 Codex Wave A（`refactor/foundation-arch-authz` / `eae3798`）与 Gemini Wave A（`chore/foundation-tooling-e4` / `125a5e8`）合并至 `backend` `master` 并启动 Sync Gate 1（合仓清单见 [cleanup-audit.md](cleanup-audit.md)）；
2. **随手修复项（建议在合仓前或合仓收口一并完成）**：
   - 补齐 `M2`：`internal/archguard/writes.go` 将 `pgconn.StartPipeline` / `SendPrepare` / `SendQueryParams` / `SendQueryPrepared` / `Conn` 加入 `opaqueSQLSink`；
   - 收口 `M1`：Monorepo 合仓后统一唯一真相源为仓根 `docs/arch/`，调整 `archguard` 读取 `../docs/arch/table-ownership.yaml` 并删去 `backend/docs/arch/` 副本；
3. **Wave B 启动前对齐**：按 `M3`、`M4`、`M5` 确认区域节假日切片的 `store.Migrate` 桥接方式、`tasks`/`idempotency_keys` 归属口径，以及动态查询/通用扫描 helper 的 `archguard` 契约。
