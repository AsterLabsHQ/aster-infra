# Antigravity 总目标：Wave B-3 第八批（`workitem` 核心状态机全量收官 20/20 表 + `Ping` 脱钩）

本阶段在 `aster-server` `master@a8ca75a`（`G-B4` 6/6、`C-B1`、`C-B2` 含 `definition` 34/34、`eventkit` 9/9、`workitem` 外围 7/20 已全部收官；全仓 147/178 张应用表独立，`api.Store` 遗留方法降至 69 个）基础上，**彻底不动 `aster-web`（前端已冻结）**，全力攻坚并 **100% 收官 `workitem` 核心写域（全部 20/20 张表）**！

经实仓耦合审计，剩余 69 个 `api.Store` 方法精准分为三块：`Ping`（1）+ `workitem` 核心（30）+ `planning` 排期核心（38），且 `planning` 对 `workitem` 仅有 4 处显式事务写入调用。因此先由本批收官 `workitem` 并导出 `workitemkit.RecordCommandWriter`，下一批（Batch 9）拆 `planning` 排期核心时即可直接零桥接调用 `domain/workitem`。

为避免单 PR 超过 15,000 行代码引起合并与排错风险，本批拆成 **两阶段两轨道（严格串行，零冲突演进）**：

- **Phase 1 · 轨道 1（先落只读访问与投影基座）**：`workitem` 3A — 迁出 `Ping` 脱钩 + 9 个纯只读工作项聚合/表单/Schema/Rollups/历史/MyWork/Workspace 接口（零 SQL 写入，共砍 **10 个** `api.Store` 方法、删 `collaboration.go` 与 `record_forms.go`），提前在 `internal/domain/workitem` 建立共享的 `recordAccess`、`recordActionAccess`、公式投影与表单元数据内核；
- **Phase 2 · 轨道 2（基于轨道 1 合入后的最新 `origin/master`，收官 `workitem` 20/20 表）**：`workitem` 3B — 迁出剩余全部 **21 个**工作项核心写方法（CRUD、归档/回收站、4 套批量操作、节点流/意图与 `RunNextRecordNodeIntent` Worker、工作流迁移）及跨领域写协作者，彻底删掉 7 个旧 API 文件，使 `internal/api/server.go` 零 `s.storage.*` 调用，**`internal/store` 生产代码对全部 20 张 `workitem` 表的直接 SQL 写入彻底清零！**

本批全部合入后，全仓将推进至 **160 / 178 张应用表独立（89.9%）**（13 个领域已有 **12 个 100% 收官**），`api.Store` 遗留方法从 **69 → 38**，且剩余 38 个方法 **100% 全部归属 `planning` 核心排期**（Batch 9 一战即可把表写权清至 178/178）。

---

## Phase 1 · 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-workitem-reads`）：`workitem` 3A（`Ping` 脱钩 + 工作项只读聚合、表单、Schema、Rollups 与历史）

- **分支**：基于最新 `origin/master`（至少 `a8ca75a`）新建独立 worktree `D:\Workspace\aster\aster-server-workitem-reads` 与分支 `refactor/domain-workitem-reads`。
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 10 个方法（零转发壳子）**：
  1. `Ping`（`internal/api/server.go:419` 直接对注入的 `*platformdb.TxManager` /健康探针回调做 `PingContext`，摆脱对 `api.Store.Ping` 的依赖）
  2. `MyWork`（删旧 `internal/api/collaboration.go`，将其剩余 `applicationIdentity` 归并入 `internal/api/openplatform` 或 `server.go`）
  3. `Workspace`（从 `internal/api/server.go` 迁出）
  4. `Record`（从 `internal/api/server.go` 迁出）
  5. `ProjectRecordSchema`、`CreateRecordForm`、`RecordDetailForm`（彻底删除 `internal/api/record_forms.go`）
  6. `RecordRollups`、`ArchivedRecords`、`RecordHistory`（从 `internal/api/record_lifecycle.go` 迁出只读 3 处理器，暂留 `SetRecordArchived` 给轨道 2）
- **源码锚点（Store 侧，全为纯只读 SQL，零表写入）**：
  - `internal/store/my_work.go`（158 行）、`internal/store/store.go`（`Workspace`、`Ping`）、`internal/store/records.go`（`Record`）、`internal/store/record_schema.go`（167 行）、`internal/store/record_forms.go`（704 行）、`internal/store/record_rollups.go`（327 行）、`internal/store/record_history.go`（443 行）、`internal/store/record_lifecycle.go`（`ArchivedRecords`）、`internal/store/record_access.go`、`internal/store/record_action_access.go`、`internal/store/record_formula_projection.go`、`internal/store/record_formula_query.go`、`internal/store/record_detail_layout.go`、`internal/store/record_detail_metric_charts.go`、`internal/store/record_hierarchy_summary.go`、`internal/store/record_flow_projection.go`
- **架构与接缝规则（`archguard` 铁律）**：
  1. 扩展已有 L3 **`internal/domain/workitem`**（`SQLOwned, owner: "workitem"`，**零导入 `internal/store`**）与 L5 **`internal/api/workitem`**（`SQLForbidden`）以及 `internal/testworld/workitemfixture`；
  2. 完整迁入行级/字段级非干扰权限校验（`recordAccess`、`recordActionAccess`、`retired` 历史字段权限兜底）、公式求值与 Rollup 聚合、创建/详情表单投影、`RecordHistory` 隐私变更裁剪、`MyWork` 与 `Workspace`；
  3. 仅在必要处保留极窄只读协作者（如 `record_detail_metric_charts` 的节点任务归属/只读查询），绝不修改任何写路径，也不触碰 `planning` 文件；
  4. 迁移前后 396 条 HTTP 路由注册 SHA-256 100% 一致。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成测试（`./internal/domain/workitem`、`./internal/api/workitem`、`./internal/api`、原 `internal/store` 的表单/Rollup/历史/归档/MyWork/Workspace 与双世界不干扰套件）+ GitHub Actions 8/8 全绿后合入 `master`，随即清理本轨道 worktree 与本地分支。

---

## Phase 2 · 轨道 2（基于轨道 1 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-workitem-core`）：`workitem` 3B（核心写状态机全量收官 20/20 表）

> **前置条件**：必须在 Phase 1 轨道 1（`workitem` 3A）**已合入 `origin/master`** 后，基于最新 `origin/master` 启动，直接复用轨道 1 已迁入 `internal/domain/workitem` 的只读/鉴权/公式/投影基座，避免大规模重复与合并冲突。

- **分支**：基于合入轨道 1 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-workitem-core` 与分支 `refactor/domain-workitem-core`。
- **独占写表清零目标（剩余全部 13 张 `workitem` 表，实现 20/20 全域写权清零！）**：
  1. 核心记录与编号/幂等（3）：`records`、`project_record_number_series`、`idempotency_keys`
  2. 指派与流程角色（2）：`record_assignees`、`record_role_assignments`
  3. 节点流与意图队列（4）：`record_node_attempts`、`record_node_assignees`、`record_node_intents`、`record_node_intent_items`
  4. 工作流迁移（1）：`record_workflow_migrations`
  5. *(注：`record_field_clocks`、`record_assignment_clocks`、`record_node_roster_stamps` 这 3 张时钟/戳表当前由 PG 触发器维护，留待 `C-B4` 迁回 Go；**本轮严禁修改 `0001_baseline.sql`**。)*
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 21 个 HTTP 方法 + 1 个后台 Worker（零转发壳子）**：
  - **工作项核心生命周期与回收站（6）**：`CreateWorkItem`、`UpdateWorkItem`、`SetRecordArchived`、`DeleteRecord`、`RecordRecycleBin`、`RestoreRecordFromRecycleBin`
  - **4 套批量操作预览与执行（8）**：`PreviewRecordBatchUpdate`、`ApplyRecordBatchUpdate`、`PreviewRecordBatchTransition`、`ApplyRecordBatchTransition`、`PreviewRecordBatchLifecycle`、`ApplyRecordBatchLifecycle`、`PreviewRecordNodeIntentBatch`、`EnqueueRecordNodeIntentBatch`
  - **节点流、意图队列与节点指派（5 + 1 Worker）**：`RecordNodeSubmissionFlow`、`EnqueueRecordNodeIntent`、`EnqueueRecordNodeNotificationIntent`、`WithdrawRecordNodeIntent`、`SetRecordNodeAssignees` + 后台 Worker **`RunNextRecordNodeIntent`**（`cmd/ones/workflow_jobs.go` 切为直接由 `*workitem.Service` 执行！）
  - **工作流迁移（2）**：`PreviewRecordWorkflowMigration`、`ApplyRecordWorkflowMigration`
- **待彻底删除的 7 个旧 `internal/api/*.go` 文件 + 1 个彻底清空 `s.storage` 的文件**：
  - 彻底删除：`record_lifecycle.go`、`record_recycle_bin.go`、`record_batch.go`、`record_batch_transition.go`、`record_batch_lifecycle.go`、`record_batch_node_action.go`、`record_node_flow.go`、`record_workflow_migration.go`（注：共 **8 个**旧处理器文件全部清退；若 `record_filter_validation.go` 仅被 `workitem` 使用则一并迁入，仍被其他包复用则保留）；
  - 瘦身 `internal/api/server.go`：移除 `CreateWorkItem`、`UpdateWorkItem` 处理器，使 `internal/api/server.go` 对 `s.storage.*` 的直接调用降为 **0**！
- **架构与接缝规则（`archguard` 铁律）**：
  1. **反向注入消除 `planning` 对 `records` 的最后 4 处跨表写入**：
     在 L2 **`internal/workitemkit`** 扩展 `RecordCommandWriter`（`CreateRecordTx`、`UpdateRecordTx`、`BumpRecordRevisionTx`）并经 `store.WithWorkItemWriter(...)` 注入，承接尚未拆出的 `planning` 4 处写入：
     - `internal/store/record_plan_activity_dependencies.go:372`（`UPDATE records SET revision = revision + 1`）
     - `internal/store/record_plan_draft_deliverables.go:644`（`updateRecordInTransaction`）
     - `internal/store/record_plan_schedule.go:371`（`updateRecordInTransaction`）
     - `internal/store/task_templates.go:537`（`createRecordInTransaction`）
     从而确保 **`internal/store` 生产代码对全部 20 张 `workitem` 表的直接 SQL 写入彻底清零！**
  2. **把全仓已独立域的协作者全面改接直连 `domain/workitem`（大面积清退 `store.*Collaborators`）**：
     - `definition`：`PersistRecordNumberSeriesTx`、`TemplateSampleSeeder`、`WorkflowUpgradeBatchExecutor`、`ClearInactiveMemberAssignmentsTx`、`ClearMemberRecordRolesTx`、`InvalidateMemberNodeVotesTx` 全部直连 `domain/workitem`；
     - `search`（`searchkit.Writer`）、`definition`（`definitionkit.ProjectRecordFlowWriter`）、`review`（`reviewkit`）、`crossspace`（`crossspacekit`）、`notification`（`notificationkit`）、`automation`、`importexport` 的工作项写协作者均通过 L2 契约 / L5 组合根直连 `domain/workitem`，摆脱 `internal/store/definition_collaborators.go`、`definition_config_collaborators.go`、`cross_space_*_write.go`、`review_collaborators.go` 等对 `records`/`record_assignees` 的直接写入；
  3. **仅对尚未拆出的 `planning` 保留 5 处极窄 L5 事务协作者**（待 Batch 9 `planning` 核心拆出后直连 `domain/planning`）：
     - `InsertTaskOnCreate`（原 `records.go:646` 写 `tasks`）
     - `RecordPendingDateRuleOnCreate`（原 `record_create_date_rule_pending.go:16` 写 `record_plan_pending_date_rules`）
     - `InsertNodePresetDependencies`（原 `record_node_presets.go:24` 写 `record_plan_activity_dependencies`）
     - `CleanupDeletedRecordPlanData`（原 `record_recycle_bin.go:190,194` 清理 `cross_project_node_start_jobs` 与 `record_plan_baselines`）
     - `PlanDeliverableAndScheduleHooks`（原 `requireRecordSchedulePublication`、`requireDeliverableFieldPublication`、`record_plan_generated_deliverables` 同步及跨项目节点启动入队）；
     以及对尚未收敛至 `C-B4` 的项目事件扇出（`events.go` `appendProjectEventWithChanges`）保留 L5 事务协作者；
  4. **严守全部黄金并发链与锁序（零语义退化）**：
     - `CreateWorkItem` / `UpdateWorkItem` / 节点提交 / 批量更新与流转 / 工作流迁移 / 回收站软删恢复保持既有锁序（`projects FOR UPDATE` → 编号序列 → `records ORDER BY id COLLATE "C" FOR UPDATE`）与 `idempotency_keys` 幂等回放；
     - `RunNextRecordNodeIntent` 保持 `FOR UPDATE SKIP LOCKED`、fence 校验、rendezvous 语义与失败状态机；
     - 迁移前后 396 条 HTTP 路由注册 SHA-256 100% 一致；
  5. **强烈建议分 3 笔清晰提交推进**（参考 PR #33 的高成功率节奏），每笔均可独立编译并过快速门禁：
     - Commit 1：工作项核心写引擎（`CreateWorkItem`/`UpdateWorkItem`/归档/回收站/编号/幂等/节点流与意图/Worker）+ `workitemkit.RecordCommandWriter` 反向注入承接 `planning` 4 处写 `records`；
     - Commit 2：4 套批量预览与执行、工作流迁移、以及 `definition`/`crossspace`/`review`/`automation`/`importexport` 写协作者直连 `domain/workitem`；
     - Commit 3：L5 `internal/api/workitem` 适配器挂载、彻底删除 21 个旧 `api.Store`/`*store.Store` 方法 + 1 个 Worker + 8 个旧 API 处理器文件、清理死代码与旧 `internal/store` 写文件，核对 `internal/store` 对全部 **20 张 `workitem` 表**直接 SQL 写入清零。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁（含 `staticcheck U1000`、`check-arch`、`check-contracts`）+ 全量定向 PG 17 集成回归（`./internal/domain/workitem`、`./internal/api/workitem`、`./internal/api`、`./cmd/ones`、跨空间/评审/自动化/导入/定义联动与工作项双事务并发套件）+ S 档 `make bench-fast` + 确认 `internal/store` 对全部 **20 张 `workitem` 表**直接 SQL 写入为 0 + GitHub Actions 8/8 全绿后合入 `master`，随即清理临时 worktree 与本地已合分支。

---

## 并行隔离与交付铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. **两阶段严格串行隔离**：
   - Phase 1（轨道 1 `workitem-reads`）先开独立 worktree 完成、跑绿 8/8 CI 合入 `master` 并清理 worktree；
   - Phase 2（轨道 2 `workitem-core`）必须基于合入轨道 1 后的最新 `origin/master` 新建独立 worktree 启动；
   - 严禁触碰 `planning` 排期核心（留给 Batch 9 一体化收官）。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入触发 `gitleaks` 的高熵假密钥。
5. 若既有其他域的 `*_test.go` 直接调用本批删除的 31 个旧 `Store` 方法或 `RunNextRecordNodeIntent`，仅允许将其测试夹具调用改接 `workitemfixture`，不改其他域生产代码。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b3-batch8.md` 并严格按其中 Phase 1（轨道 1）→ Phase 2（轨道 2）及交付铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `a8ca75a`，严禁触碰 `aster-web` 与任何冻结基础设施文件（`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`）。
> 2. **先执行 Phase 1 · 轨道 1**（独立 worktree `D:\Workspace\aster\aster-server-workitem-reads`，分支 `refactor/domain-workitem-reads`）：
>    - 将 `Ping` 从 `api.Store` 脱钩，并在 `internal/domain/workitem` 与 `internal/api/workitem` 迁入全部 9 个纯只读工作项接口（`MyWork`、`Workspace`、`Record`、`ProjectRecordSchema`、`CreateRecordForm`、`RecordDetailForm`、`RecordRollups`、`ArchivedRecords`、`RecordHistory`），同步在 `domain/workitem` 建立共享的 `recordAccess` / `recordActionAccess` / 公式投影 / 表单基座；
>    - 彻底删除上述 10 个旧 `api.Store` / `*store.Store` 方法与 `internal/api/collaboration.go`、`internal/api/record_forms.go`（零转发壳子，不动写路径与 `planning`）；过本地 7 项门禁与 PG 17 集成测试，推 PR 等 GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 3. **Phase 1 合入 `origin/master` 后，再启动 Phase 2 · 轨道 2**（基于最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-workitem-core`，分支 `refactor/domain-workitem-core`）：
>    - 建议分 3 笔清晰提交，把剩余全部 21 个工作项核心写方法（CRUD、归档/回收站、4 套批量操作、节点流/意图与指派、工作流迁移）+ 后台 Worker `RunNextRecordNodeIntent`（切至 `cmd/ones/workflow_jobs.go` 直跑 `*workitem.Service`）全部迁入 `internal/domain/workitem` 与 `internal/api/workitem`；
>    - 在 `internal/workitemkit` 扩展 `RecordCommandWriter` 反向注入承接 `planning` 4 处写 `records`；将 `definition`、`crossspace`、`review`、`automation`、`importexport` 的工作项写协作者全面改接直连 `domain/workitem`；仅对未拆出的 `planning` 5 处窄写钩子与 `events.go` 事件扇出留极窄 L5 协作者；
>    - 彻底删除 21 个旧 `api.Store` / `*store.Store` 方法、1 个 Worker 与 8 个旧 API 处理器文件（使 `internal/api/server.go` 零 `s.storage.*` 调用），确认 `internal/store` 生产代码对全部 **20 张 `workitem` 表**直接 SQL 写入清零、396 条 HTTP 路由注册 SHA-256 不变；过本地 7 项门禁 + PG 17 集成回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地已合分支。
> 4. 全程统一使用提交作者 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；全部完成后汇总 2 个 PR 链接、31 个删旧方法 + 1 个 Worker 迁移清单，以及 `internal/store` 对全部 **20/20 `workitem` 表**写路径清零审计结论汇报给我。
