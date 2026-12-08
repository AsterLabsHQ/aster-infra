# Codex 阶段 2 总目标：Wave B 收官（`C-B4` 跨包去重、显式 `usecase`、15 个 Tier C 触发器迁回与彻底退役 `internal/store` → 签收单 A）

本阶段在 **Batch 9（`planning` 排期核心 3 个 PR，全仓 178/178 张应用表写权独立、`api.Store` 归零）** 与 **阶段 1 加固 PR** 合入 `origin/master` 之后启动，由 **Codex** 完成整个 **Wave B（签收单 A）** 的最终收口。**严禁触碰 `aster-web`（前端已冻结）**。

本阶段体量较大，必须按 **3 个严格串行的正式 PR（2A → 2B → 2C）** 稳步落地，每个 PR 均需通过全部本地门禁与 GitHub Actions 8/8，**保持开放（非 Draft、不自行合并）**，或按用户指令逐个合入后再开启下一子阶段：

- **PR 2A（跨包重复代码收拢 + 纯共享包收敛）**：消除 Wave B 拆包期间在 `domain/*` 与 `query/*` 间复制的 ~6,900 行过渡重复代码（公式、筛选、日期/标识符校验、项目角色权限访问等），为 Wave C 并发降锁建立单一权威实现；
- **PR 2B（4 个显式 L4 `internal/usecase/*` 跨域编排 + 15 个 Tier C 业务触发器迁回 Go）**：把隐式跨领域数据库触发器全部迁回 Go 事务内显式执行，清理 `0001_baseline.sql` 中的 Tier C 触发器并刷新 `table-ownership.yaml` / `archmap`；
- **PR 2C（事件扇出剥离 + 彻底退役 `internal/store` 与 `api.Store` → 签收单 A）**：把 `events.go` 中残留的跨域业务联动迁入对应 `usecase` / 领域，物理删除 `internal/store` 生产代码与 `api.Store` 遗留外壳，只保留迁移基线与运行时 Schema 检查工具。

---

## 一、开工前提与工作树约定

1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，确认 `origin/master` 已包含 Batch 9 全部 3 个 PR（确认 `api.Store` 业务方法已归 0、178/178 张应用表在 `internal/store` 生产代码中直接 SQL 写入为 0）。若未满足，立即停止并通知用户。
2. 每次子阶段使用独立 Codex 工作树（绝不改 `D:\Workspace\aster\aster-server` 主目录）：
   - PR 2A：`C:\Users\99463\.codex\worktrees\aster-wave-b-cb4-dedup\aster-server`（分支 `refactor/wave-b-dedup-shared`）
   - PR 2B：`C:\Users\99463\.codex\worktrees\aster-wave-b-cb4-usecase-triggers\aster-server`（分支 `refactor/wave-b-usecase-and-triggers`）
   - PR 2C：`C:\Users\99463\.codex\worktrees\aster-wave-b-cb4-retire-store\aster-server`（分支 `refactor/wave-b-retire-legacy-store`）
3. 统一 Git 提交作者：`dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入高熵假密钥触发 `gitleaks`。
4. **反套壳铁律**：禁止引入任何新的反向转发壳或把已迁出的逻辑重新塞回 `internal/store`。

---

## 二、PR 2A：跨包重复代码收拢与单一权威实现（为 Wave C 铺路）

Wave B 快速拆包期间，为了尽快断开各领域与 `internal/store` 的耦合，多个 `internal/domain/*` 与 `internal/query/*` 复制了相同工具逻辑（跨包重复函数约 236 组、~6,900 行，例如公式引擎 4–5 份、`projectRoleAccess` 6 份、`validDefinitionIDs` 10 份、日期校验多处副本导致边界漂移）。在进入 Wave C 锁改造前必须收成单一权威实现：

1. **建立 / 收敛 L2 纯共享契约与校验包（`SQLForbidden`，按需在 `archguard/packages.go` 登记）**：
   - **公式与表达式纯逻辑**（如 `internal/formulakit`）：收拢 `query/workitem`、`query/views`、`query/panorama`、`domain/workitem`、`domain/definition` 中重复的公式 AST、校验、求值与类型推导逻辑（零 SQL、纯函数）；
   - **日期、标识符与配置通用校验**（如扩展 `internal/configmodel` 或 `internal/platform/validate`）：统一 `validDefinitionIDs`、`validScheduleDate`（强制 `Year() > 0` 与日期上下界一致）、`configIdentifier`、`configText`、`changedRecordFields` 语义比较等公共辅助；
   - **公共权限 SQL 片段与角色校验**（扩展 `internal/authz` / `internal/authzsql`）：将分散在 6 个包里的 `projectRoleAccess` / 项目成员角色检查与历史停用字段权限查询收敛为统一实现，保证后续 Wave C 改锁策略时只改一处、绝不漏改；
   - 将 `internal/store/definition_config_collaborators.go` 中仅做纯校验/diff/模拟的无状态函数收归 `internal/configmodel` / `internal/domain/definition`，消除 `definition.WithConfigRuntime(store.DefinitionConfigRuntime())`。
2. **新增重复漂移守护检查**：在测试或 `scripts/task.ps1` 中补充重复核心辅助检查清单，避免后续新增漂移副本。
3. **本地维护同步**：若本地存在 `D:\Workspace\aster\review\codex-goal-stage1-security-and-audit.md` 第三节的阶段 2 增补清单，一并核对并按其要求同步合入（严禁在公开 PR 描述中透露敏感细节）。
4. **验收**：`gofmt -l .` 零输出 + 全套 7 项本地门禁 + PG 17 全量集成回归 + 净删数千行重复生产代码 + GitHub Actions 8/8 全绿。

---

## 三、PR 2B：4 个显式 L4 `internal/usecase/*` 编排 + 15 个 Tier C 触发器迁回 Go

### 3.1 落地 4 个显式 L4 `internal/usecase/*` 跨域强一致编排
在 `internal/usecase/` 下按 `docs/arch/context-map.md` 与 `foundation-hardening-plan.md` W3.2 落地 4 个显式跨域编排用例（在 `archguard/packages.go` 登记为 L4；`usecase` 只负责开启事务、校验并发锁序、协调多个 L3 `domain/*` 服务与 L2 `eventkit`、不直接写裸 SQL）：
1. `internal/usecase/workitemcreate`（`CreateWorkItem`：工作项创建 + 初始关联 + 交付物/待应用日期规则 + 任务模板 + 搜索同步；同时作为 `importexport` 逐行 `SAVEPOINT` 调用的唯一主干）；
2. `internal/usecase/nodecomplete`（`CompleteWorkflowNode`：候选节点台账 + 评审问题/交付物/跨空间门禁 + 自动完成保存点局部回滚 + 跨项目节点启动入队 + 事件产出）；
3. `internal/usecase/reviewaction`（`RaiseReviewIssue` & `TrimReviewElement`：评审问题创建/绑定/门禁竞争）；
4. `internal/usecase/planschedule`（`PublishPlanDraft` & `ApplyCrossProjectSchedule`：跨聚合排期预览哈希复核与原子提交）。

### 3.2 迁出全部 15 个 Tier C 数据库业务触发器回 Go 显式事务逻辑
对照 `docs/arch/table-ownership.yaml` 中登记的全部 **15 个 Tier C 触发器**，逐类迁入对应领域或 `usecase` / `eventkit` 的同事务 Go 代码，随后从 `internal/store/migrations/0001_baseline.sql` 移除这 15 个触发器及其孤立触发器函数，并运行 `go run ./cmd/archmap` 刷新架构清单与指纹：

1. **`eventkit`（2 个）**：`event_outbox`（`5392`）与 `space_event_outbox`（`5394`）上的 `enqueue_event_relay` → 显式迁入 `eventkit.AppendProjectAuditAndOutboxTx` 与 `eventkit.AppendSpaceEventOutbox` 同事务写入 `event_relay_queue`（**严格保持 `event_relay_streams` 行锁顺序与 `stream_sequence` 语义不变，尾置取号留给 Wave C `C-C1`**）；
2. **`notification`（2 个）**：`space_access_requests` 上的 `produce_space_access_review_notifications`（`5323`）与 `produce_space_access_result_notification`（`5321`）→ 显式迁入 `domain/definition` 提交/审批空间访问申请时的 `notificationkit.Writer` 同事务调用；
3. **`search`（5 个）**：`metric_boards`（`6585`）、`metric_charts`（`5303`）、`panorama_views`（`5315`）、`project_views`（`5335`）、`projects`（`5343`）上的 `set_search_metadata_changed_at` → 在对应 `domain/views`、`domain/definition` 的 `UPDATE` 语句中显式更新 `search_metadata_changed_at = clock_timestamp()`（仅在受监控列实际变化时触发，与原触发器语义 100% 等价）；
4. **`automation`（4 个）**：
   - `sync_record_status_dwell_clock`（`5357`）与 `sync_record_node_dwell_clock`（`5349`）→ 迁入 `domain/workitem` / `usecase` 显式维护 `status_entered_at` / `status_entered_revision` 及节点停留时钟；
   - `sync_automation_record_date_values`（`5355`）与 `sync_automation_record_node_dates`（`5351`）→ 通过 `automationkit.Writer` 在工作项属性/排期/节点日期变动同事务内显式同步；
5. **`planning`（2 个）**：`enqueue_cross_project_node_starts_from_attempt`（`5291`）与 `enqueue_cross_project_node_starts_from_task`（`5293`）→ 显式迁入 `usecase/nodecomplete` 与工作项状态完成路径，通过 `planningkit` 同事务入队 `cross_project_node_start_jobs`。

> **特别注意**：本 PR 是 Wave B 唯一被明确授权修改 `0001_baseline.sql` 与重跑 `cmd/archmap` 的节点，且**只允许移除上述 15 个 Tier C 触发器**（Tier A 21 个与 Tier B 20 个继续原样保留！）；必须补齐每类触发器迁移后的同事务原子性与回滚集成测试，核对 `table-ownership.yaml` 中 `trigger_tiers.C == 0`。

---

## 四、PR 2C：剥离事件扇出并彻底退役 `internal/store` 与 `api.Store`（签收单 A！）

1. **彻底拆分 `events.go` 的 `appendProjectEventWithChanges`**：
   - `internal/eventkit` 收口四项职责：集中事件目录（`api/events.md` 校验）、项目与空间统一发件协议、发生时客户事件快照封顶（消除旧 `payload` 兜底）、幂等消费回执；
   - 将原 `events.go` 中混杂的 4 类通知扇出（关注者通知、评论 @ 提及通知、评审问题通知、导入完成通知）与 `crossspace` 事件钩子彻底移出 `internal/store/events.go`，回归各自领域/`usecase` 或统一 L4 事件分发器；
2. **彻底删除 `internal/store` 上帝包与 `api.Store`**：
   - 将 `Migrate`、`SeedDemo`、`CheckRuntimeSchema`、`0001_baseline.sql`、`demo.sql` 迁入 **`internal/platform/schema`**（或 `internal/platform/db/schema`，按 L1 在 `archguard/packages.go` 登记）；
   - 将仍残留的既有集成测试（`internal/store/*_test.go`）按归属域全部迁入对应的 `internal/domain/*`、`internal/query/*`、`internal/usecase/*` 或 `internal/api/*` 集成测试套件（确保测试覆盖率不降反升，严禁删测试凑数！）；
   - **物理删除整个 `internal/store` 目录**，从 `internal/archguard/packages.go` 移除 `legacyStorePackage` 豁免分支，从 `internal/api/server.go` 删除空壳 `Store` 接口与全部 `s.storage` 引用；
3. **签收单 A 退出硬指标**：
   - `internal/store` 目录不存在，`api.Store` 不存在；
   - `docs/arch/table-ownership.yaml` 中 `trigger_tiers.C == 0`；
   - 全仓 396 条 HTTP 路由注册 SHA-256 100% 一致（若同步了公开契约修订如 `WorkItemSnapshot` 须同步更新 `api/openapi.yaml` 并过 `check-contracts`）；
   - 全部 7 项本地门禁 + PG 17 全量回归 + 双世界不干扰测试 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿；
   - 保持 PR 开放（不自行合并），汇报完整签收单 A 核验报告等待主审审核。
