# Antigravity 总目标：Wave B-3 第八批补强（Batch 8B — `workitem` 核心写逻辑彻底去壳真搬迁）

本阶段在 `aster-server` `master@6f17c90`（PR #37 已真迁 `workitem` 3A 只读路径，PR #38 已升级至 Go 1.26.11，PR #39 已挂载 `internal/api/workitem` 路由并把底层 SQL 写入挪入 `record_writers*.go`）基础上启动，**彻底不动 `aster-web`（前端已冻结）**。

## 为什么必须做 Batch 8B？（独立审计实锤）

独立审计发现 PR #39 通过 `internal/api/workitem_composition.go:32` 的 `domainworkitem.WithRecordCommandEngine(store.WorkItemCommandEngine(repo))` 走了反向套壳捷径：
- `internal/domain/workitem/commands.go` 中 20 个写命令全部是单行转发壳子，调回 `internal/store/workitem_command_engine.go`；
- 真正的 8,000+ 行核心业务逻辑（`records.go`、`record_lifecycle.go`、`record_recycle_bin.go`、`record_batch_*.go`、`record_node_runtime.go`、`record_node_intent*.go`、`record_workflow_migration*.go` 等）原封不动留在 `internal/store` 里（`internal/store` 生产文件数仅从 400 降到 397）。

如果不把这层反向套壳彻底拆空，后续 `C-B4` 退场删除 `internal/store` 时根本删不掉。因此本批执行**彻底去壳真搬迁**，按体量拆为**两阶段严格串行 PR**，确保每次搬迁体积可控、100% 货真价实、零套壳：

- **Phase 1 · 轨道 1（核心 CRUD + 归档/回收站 + 4 套批量操作真搬迁）**：把 `CreateWorkItem`、`UpdateWorkItem`、归档/回收站与全部 4 套批量操作的完整业务逻辑真正迁入 `internal/domain/workitem`，从 `RecordCommandEngine` 移除对应 14 个命令回调，并**硬删除** `internal/store` 中已搬空的 14+ 个生产文件；
- **Phase 2 · 轨道 2（节点流/意图执行核心 + 工作流迁移真搬迁 + 彻底消灭 `WorkItemCommandEngine`）**：把剩余 6 个写命令与 `RunNextRecordNodeIntent` 内部执行核心、工作流迁移及跨领域工作项写协作者全部迁入 `internal/domain/workitem`，**彻底删除 `internal/store/workitem_command_engine.go`、`workitemkit.RecordCommandEngine` 与 `domainworkitem.WithRecordCommandEngine`**，以及 `internal/store` 中全部 19+ 个节点流与工作流迁移生产文件！

---

## 铁红线（从 Batch 8B 起全仓永久生效）

1. **严禁任何“整命令反向套壳”**：禁止以 `store.*CommandEngine`、`store.*Runtime` 或 L5 回调的形式，把整条领域写命令（`CreateWorkItem`、`UpdateWorkItem`、批量、节点流、工作流迁移等）转回 `internal/store` 执行。
2. **只允许两种合法 L5 协作者**：
   - 跨领域窄写钩子：指向**尚未拆出**的 `planning`（仅限 5 处：`InsertTaskOnCreate`、`RecordPendingDateRuleOnCreate`、`InsertNodePresetDependencies`、`CleanupDeletedRecordPlanData`、`PlanDeliverableAndScheduleHooks`）或尚未收敛的 `events.go` 项目事件扇出；
   - 已独立领域的 L2 契约直连（`searchkit`、`definitionkit`、`reviewkit`、`crossspacekit`、`notificationkit`、`eventkit`、`planningkit`）。
3. **硬数量验收**：本批两阶段全部合入后，**`internal/store` 生产 Go 文件数必须从当前 397 个实打实下降至 ≤ 330 个**，且全仓零出现 `WorkItemCommandEngine` / `RecordCommandEngine` / `WithRecordCommandEngine`。

---

## Phase 1 · 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-1`）：核心 CRUD、归档/回收站与 4 套批量操作真搬迁

- **分支**：基于最新 `origin/master`（至少 `6f17c90`）新建独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-1` 与分支 `refactor/domain-workitem-deshell-core`。
- **必须真正迁入 `internal/domain/workitem`（禁止再经 `WorkItemCommandEngine` 调回 `store`）的 14 个命令**：
  1. **核心 CRUD 与编号/幂等（2）**：`CreateWorkItem`、`UpdateWorkItem`（以及内部 `CreateRecordTx` / `UpdateRecordTx` 事务入口，供 `workitemkit.RecordCommandWriter` 直接调用，彻底承接 `planning` 的 4 处写 `records`！）
  2. **归档与回收站（4）**：`SetRecordArchived`、`DeleteRecord`、`RecordRecycleBin`、`RestoreRecordFromRecycleBin`
  3. **全部 4 套批量预览与执行（8）**：`PreviewRecordBatchUpdate`、`ApplyRecordBatchUpdate`、`PreviewRecordBatchTransition`、`ApplyRecordBatchTransition`、`PreviewRecordBatchLifecycle`、`ApplyRecordBatchLifecycle`、`PreviewRecordNodeIntentBatch`、`EnqueueRecordNodeIntentBatch`
- **硬性删除清单（合并前必须核对以下生产文件已从 `internal/store` 彻底删除，一个不留！）**：
  - `internal/store/records.go`
  - `internal/store/record_lifecycle.go`
  - `internal/store/record_lifecycle_topology.go`
  - `internal/store/record_recycle_bin.go`
  - `internal/store/record_recycle_access.go`
  - `internal/store/record_recycle_dependencies.go`
  - `internal/store/record_batch_update.go`
  - `internal/store/record_batch_transition.go`
  - `internal/store/record_batch_lifecycle.go`
  - `internal/store/record_batch_lifecycle_order.go`
  - `internal/store/record_batch_node_action.go`
  - `internal/store/record_numbering.go`
  - `internal/store/record_create_business_line.go`
  - `internal/store/record_create_cross_space_view.go`
  - *(连同上述文件独占的 `record_attachment_fields.go`、`record_field_values.go`、`record_flow.go`、`record_flow_fields.go`、`idempotency_receipts.go` 能一并迁走并删空的尽量同期删空；若仍被 Phase 2 节点流/工作流迁移暂用，则标明留待 Phase 2 清零。)*
- **协作者直连要求**：
  - 从 `workitemkit.RecordCommandEngine` 删除上述 14 个字段；
  - `definition` 的 `TemplateSampleSeeder`、`ClearInactiveMemberAssignmentsTx`、`ClearMemberRecordRolesTx` 以及 `importexport`、`automation`、`crossspace` 的工作项创建/更新入口改直连 `internal/domain/workitem`；
  - `internal/domain/workitem/link_view_commands.go` 的挂载调整改直接调本包内 `updateRecordInTransaction`，移除对 `store.WorkItemLinkCollaborators` 中该回调的依赖。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成回归（`./internal/domain/workitem`、`./internal/api/workitem`、`./internal/api`、原 `internal/store` 批量/生命周期/回收站/建项/更新与双事务并发套件）+ 核对上述 14 个 `internal/store` 文件已彻底删除 + GitHub Actions 8/8 全绿后合入 `master`，随即清理本轨道 worktree 与本地分支。

---

## Phase 2 · 轨道 2（基于 Phase 1 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-2`）：节点流/意图核心、工作流迁移真搬迁与彻底消灭 `WorkItemCommandEngine`

> **前置条件**：必须在 Phase 1 轨道 1 **已合入 `origin/master`** 后，基于最新 `origin/master` 启动。

- **分支**：基于合并 Phase 1 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-2` 与分支 `refactor/domain-workitem-deshell-flow`。
- **必须真正迁入 `internal/domain/workitem` 的剩余全部 6 个写命令 + Worker 内核 + 跨领域写逻辑**：
  1. **节点流、指派与意图执行引擎（4 + Worker 内核）**：`RecordNodeSubmissionFlow`、`EnqueueRecordNodeIntent`、`EnqueueRecordNodeNotificationIntent`、`SetRecordNodeAssignees`，以及 `RunNextRecordNodeIntent` 的全部权限/Fence/Rendezvous/提交执行逻辑（消除 `ClaimNodeIntentAuthority` / 回调 `store` 执行节点动作！）；
  2. **工作流迁移（2）**：`PreviewRecordWorkflowMigration`、`ApplyRecordWorkflowMigration`；
  3. **跨领域工作项写协作者全部直连 `domain/workitem`**：
     - `definition`：`WorkflowUpgradeBatchExecutor`、`InvalidateMemberNodeVotesTx`；
     - `review`：评审要素裁剪/新增与提评审问题的工作项创建及节点门禁查询；
     - `crossspace`：`cross_space_field_write.go`、`cross_space_node_assignment_write.go`、`cross_space_node_completion.go`、`cross_space_status_write.go`、`cross_space_sync_apply.go` 等涉及 `records`/`record_node_*` 写逻辑收归 `domain/workitem` 协作者实现。
- **铁红线删除清单（验收逐项核查，缺一不可！）**：
  1. **彻底删除**：
     - `internal/store/workitem_command_engine.go`
     - `workitemkit.RecordCommandEngine` 类型及 `domainworkitem.WithRecordCommandEngine` 函数（全仓 grep 为 0）
  2. **彻底删除 `internal/store` 中全部节点流、工作流迁移与剩余 `workitem` 写文件**：
     - `record_node_runtime.go`、`record_node_runtime_state.go`、`record_node_persistence.go`
     - `record_node_assignees.go`、`record_node_assignee_defaults.go`、`record_node_assignee_refill.go`
     - `record_node_deliverable_audit.go`、`record_node_deliverable_completion.go`
     - `record_node_intent.go`、`record_node_intent_fences.go`、`record_node_intent_rendezvous.go`、`record_node_intent_worker.go`、`record_node_notification_intent.go`
     - `record_workflow_migration.go`、`record_workflow_migration_groups.go`、`record_workflow_migration_nodes.go`、`record_workflow_migration_persistence.go`、`record_workflow_migration_preview_hash.go`、`record_workflow_migration_roles.go`
     - `record_flow.go`、`record_flow_fields.go`、`record_field_values.go`、`record_attachment_fields.go`、`idempotency_receipts.go`（若 Phase 1 尚有留存，Phase 2 全部清零）
  3. **硬数量指标**：`internal/store` 生产 Go 文件数实打实降至 **≤ 330 个**；`internal/store` 对全部 **20 张 `workitem` 表**直接 SQL 写入继续保持 **0**；`internal/domain/workitem`、`internal/workitemkit`、`internal/api/workitem` 对 `internal/store` 导入数为 **0**。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁（含 `staticcheck U1000`、`check-arch`、`check-contracts`）+ 全量 PG 17 集成回归（重点覆盖节点提交并发竞争、Rendezvous、工作流迁移、跨空间同步、评审门禁、定义升级 Worker）+ S 档 `make bench-fast` + 核对 396 条 HTTP 路由 SHA-256 不变 + GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地已合分支。

---

## 交付隔离铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. 两阶段严格串行、各自独立 worktree，合入后清理各自临时 worktree 与本地分支。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁高熵假密钥触发 `gitleaks`。
5. 若既有其他域 `*_test.go` 直接调用被删除的 `internal/store` 内部函数，允许将其测试夹具改接 `workitemfixture`，严禁通过保留 `store` 转发壳敷衍。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b3-batch8b.md` 并严格按其中“铁红线”与 Phase 1 → Phase 2 两阶段方案执行 `workitem` 彻底去壳真搬迁：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `6f17c90`，严禁触碰 `aster-web` 与任何冻结基础设施文件。
> 2. **硬性红线**：严禁任何“整命令反向套壳”——绝不允许通过 `store.*CommandEngine` 或 L5 回调把整条领域写命令转回 `internal/store` 执行，必须把真实业务逻辑完整搬进 `internal/domain/workitem` 并从 `internal/store` 物理删除旧实现文件。
> 3. **先执行 Phase 1 · 轨道 1**（独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-1`，分支 `refactor/domain-workitem-deshell-core`）：
>    - 把 `CreateWorkItem`、`UpdateWorkItem`、归档/回收站（4）及全部 4 套批量操作（8）共 14 个写命令的完整业务逻辑真正迁入 `internal/domain/workitem`，从 `workitemkit.RecordCommandEngine` 删除这 14 个字段，并物理删除 `internal/store` 中的 `records.go`、`record_lifecycle.go`、`record_lifecycle_topology.go`、`record_recycle_*.go`、`record_batch_*.go`、`record_numbering.go`、`record_create_business_line.go`、`record_create_cross_space_view.go` 等已搬空文件；将 `definition`/`importexport`/`automation`/`crossspace` 的基础工作项读写入口直连 `domain/workitem`；
>    - 过本地 7 项门禁与 PG 17 集成回归，推 PR 等 GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 4. **Phase 1 合入 `origin/master` 后，再启动 Phase 2 · 轨道 2**（基于最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-workitem-deshell-2`，分支 `refactor/domain-workitem-deshell-flow`）：
>    - 把剩余 6 个写命令（节点流/指派/意图、工作流迁移）、`RunNextRecordNodeIntent` 全部内部执行逻辑以及 `definition`/`review`/`crossspace` 节点流写协作者真正迁入 `internal/domain/workitem`；
>    - **彻底删除 `internal/store/workitem_command_engine.go`、`workitemkit.RecordCommandEngine`、`domainworkitem.WithRecordCommandEngine`** 以及 `internal/store` 中全部 `record_node_runtime*.go`、`record_node_persistence.go`、`record_node_assignee*.go`、`record_node_deliverable_*.go`、`record_node_intent*.go`、`record_node_notification_intent.go`、`record_workflow_migration*.go` 等 19+ 个生产文件；
>    - 验收核对：`internal/store` 生产 Go 文件数实打实从 397 降至 **≤ 330 个**，全仓 grep `WorkItemCommandEngine` / `RecordCommandEngine` 为 0，`internal/store` 对全部 20 张 `workitem` 表直接 SQL 写入为 0，396 条 HTTP 路由 SHA-256 不变，过本地 7 项门禁 + PG 17 全量回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 5. 全程统一使用提交作者 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；完成后汇总 2 个 PR 链接、已删除的 `internal/store` 生产文件清单与 `internal/store` 剩余生产文件总数汇报给我。
