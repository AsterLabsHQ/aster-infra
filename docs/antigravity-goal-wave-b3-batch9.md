# Antigravity 总目标：Wave B-3 第九批（`planning` 排期核心全量收官 → 全仓 178/178 张表 100% 独立、`api.Store` 归零！）

本阶段在 `aster-server` `master@c9d7bfa`（13 个领域已有 12 个 100% 货真价实收官、160/178 张应用表独立、`workitem` 20/20 表已彻底去壳真迁入 `internal/domain/workitem`、`api.Store` 仅剩 38 个全属 `planning` 的方法）基础上启动，**彻底不动 `aster-web`（前端已冻结）**。

本批负责收官最后一个未独立写域 **`planning` 排期核心（剩余全部 18 张表、38 个 `api.Store` 方法、10 个旧 `internal/api/*.go` 处理器文件、1 个后台 Worker `RunNextCrossProjectNodeStart`、约 65 个 `internal/store` 文件 / 19,100 行代码）**。

为了**坚决杜绝套壳**、确保每个 PR 体积适中（约 5,000–7,000 行）且稳健推进，本批按排期内核依赖层次严格拆为 **三阶段严格串行 PR（Phase 1 → Phase 2 → Phase 3）**：

- **Phase 1 · 轨道 1（`planning` 4A — 基础排期层：任务模板、节点任务绑定、计划树读取/设置/依赖/日期规则/关键路径与计划基线）**：20 个 `api.Store` 方法、删 5 个旧 API 文件、物理删除 `internal/store` ~25 个生产文件；
- **Phase 2 · 轨道 2（`planning` 4B — 中间协作层：共享计划草稿与交付物生成 + 跨项目依赖/日期规则/预设与待应用规则）**：11 个 `api.Store` 方法、删 3 个旧 API 文件、物理删除 `internal/store` ~22 个生产文件；
- **Phase 3 · 轨道 3（`planning` 4C — 顶层智能排期与大收官：单项目/跨项目智能排期与撤销 + `RunNextCrossProjectNodeStart` Worker + 直连 `workitem` 全部 `PlanningHooks`）**：7 个 `api.Store` 方法 + 1 个 Worker、删最后 2 个旧 API 文件、**`api.Store` 正式归零（397 → 0）**、**`internal/store` 对全仓全部 178/178 张应用表的直接 SQL 写入彻底清零！**

---

## 铁红线（永久生效，验收逐条核查，绝不通融）

1. **严禁任何“整命令反向套壳”**：绝不允许创建 `store.PlanningCommandEngine`、`store.*Runtime` 或通过 L5 回调把整条 `planning` 命令转回 `internal/store` 执行，所有业务逻辑必须真正迁入 `internal/domain/planning` 并从 `internal/store` 物理删除旧实现文件。
2. **只允许两类合法 L5 协作者**：
   - 已独立领域的 L2 契约直连：`workitemkit`（`RecordCommandWriter` / `LinkWriter` / 工作项只读与管道）、`definitionkit`、`searchkit`、`reviewkit`、`eventkit`；
   - 尚未在 Batch 10 (`C-B4`) 收敛的 `events.go` 项目事件扇出（`AppendPlanningProjectEventTx`）。
3. **硬数量验收**：三阶段全部合入后：
   - **`api.Store` 方法数 = 0**（全仓无任何 `internal/api/*.go` 处理器调用 `s.storage.*`）；
   - **`cmd/ones/workflow_jobs.go` 全部 6 条后台 Worker 全部运行在各领域 Service 上**（零 `*store.Store` Worker）；
   - **`internal/store` 对全仓全部 178 张应用表直接 SQL 写入 = 0**；
   - **`internal/store` 生产 Go 文件数必须从当前 315 个实打实下降至 ≤ 245 个**（净物理删除 70+ 个 `planning` 生产文件！）；
   - `internal/planningkit`、`internal/domain/planning`、`internal/api/planning` 生产代码对 `internal/store` 导入数 = **0**；
   - 迁移前后 396 条 HTTP 路由注册 SHA-256 100% 一致。

---

## Phase 1 · 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-planning-core-1`）：`planning` 4A（任务模板、节点任务绑定、计划树读取/设置/依赖/日期规则与计划基线）

- **分支**：基于最新 `origin/master`（至少 `c9d7bfa`）新建独立 worktree `D:\Workspace\aster\aster-server-planning-core-1` 与分支 `refactor/domain-planning-core-1`。
- **必须真正迁入 `internal/domain/planning` 并从 `api.Store` / `*store.Store` 彻底删除的 20 个方法（零转发壳子）**：
  - **任务模板（3）**：`TaskTemplateCatalog`、`PreviewTaskTemplateSchedule`、`ApplyTaskTemplate`
  - **节点任务绑定（3）**：`ListRecordNodeTasks`、`GetRecordTaskNodeBinding`、`SetRecordTaskNode`
  - **计划树读写、活动版本、依赖与日期规则（7）**：`RecordPlan`、`RecordPlanWithOptions`、`RecordPlanActivityRevision`、`UpdateRecordPlan`、`UpdateRecordPlanTaskDependencies`、`UpdateRecordPlanActivityDependencies`、`UpdateRecordPlanDateRules`
  - **计划基线（7）**：`ListRecordPlanBaselines`、`RecordPlanBaseline`、`CreateRecordPlanBaseline`、`UpdateRecordPlanBaseline`、`DeleteRecordPlanBaseline`、`BatchCreateRecordPlanBaselines`、`CompareRecordPlanBaselines`
- **待物理删除的 5 个旧 `internal/api/*.go` 文件**：
  - `internal/api/views_and_task_templates.go`
  - `internal/api/record_node_tasks.go`
  - `internal/api/record_plan.go`
  - `internal/api/record_plan_date_rules.go`
  - `internal/api/record_plan_baselines.go`
- **硬性物理删除清单（`internal/store` 侧，合并前逐个核对已删除）**：
  - 任务模板系列：`task_templates.go`、`task_template_schedule.go`、`task_template_schedule_rules.go`、`task_template_date_rules_runtime.go`、`task_template_initial_links.go`、`task_template_node_dependencies.go`、`task_template_node_ownership.go`、`task_template_node_runtime.go`（`task_template_model.go` 若仍被 `definition_config_collaborators.go` 引用可保留纯模型或下沉 `configmodel`，严禁残留写逻辑）
  - 节点任务与依赖：`record_node_tasks.go`、`record_node_task_binding_revision.go`、`task_dependency_edits.go`
  - 计划核心读写、关键路径与日期规则：`record_plan.go`、`record_plan_settings.go`、`record_plan_critical_path.go`、`record_plan_activity_revision.go`、`record_plan_activity_runtime.go`、`record_plan_activity_duration.go`、`record_plan_activity_dependencies.go`、`record_plan_date_rules.go`、`record_plan_public_revision.go`、`record_plan_generated_deliverable_projection.go`
  - 计划基线：`record_plan_baselines.go`、`record_plan_baseline_compare.go`
- **关键架构接缝**：
  1. 在 `internal/planningkit` 导出 Phase 2/3 尚未迁出的 `internal/store` 草稿与排期文件所需的**只读/子写入接口**（例如读取计划树、写活动工期/依赖/计划设置、删工作项基线），通过 `store.WithPlanningWriter(...)` 供 Phase 2/3 过渡使用；
  2. `ApplyTaskTemplate` 创建子任务与 `UpdateRecordPlanActivityDependencies` 递增根记录修订号，**直接通过 `workitemkit`（`domain/workitem` 管道）完成**，不再经 `store` 绕行；
  3. 确认 `internal/store` 对 `task_template_applications`、`task_dependencies`、`record_plan_template_date_rules`、`record_node_task_bindings`、`record_plan_revisions`、`record_plan_activity_durations`、`record_plan_baselines` 7 张表的直接 SQL 写入清零（注：`workitem_writer.go:465` 清理基线改走 `planningkit`）。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成回归（任务模板、节点任务绑定、计划树、关键路径、活动依赖、基线及双世界不干扰测试）+ 核对上述 5 个 API 文件与 22+ 个 `store` 文件物理删除 + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。

---

## Phase 2 · 轨道 2（基于 Phase 1 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-planning-core-2`）：`planning` 4B（共享计划草稿与交付物生成 + 跨项目依赖/日期规则/预设与待应用规则）

> **前置条件**：必须在 Phase 1 轨道 1 **已合入 `origin/master`** 后，基于最新 `origin/master` 启动。

- **分支**：基于合入 Phase 1 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-planning-core-2` 与分支 `refactor/domain-planning-core-2`。
- **必须真正迁入 `internal/domain/planning` 并从 `api.Store` / `*store.Store` 彻底删除的 11 个方法（零转发壳子）**：
  - **共享计划草稿（5）**：`RecordPlanDraft`、`SaveRecordPlanDraft`、`ResetRecordPlanDraft`、`PreviewRecordPlanDraft`、`PublishRecordPlanDraft`
  - **跨项目计划依赖与日期规则（6）**：`ListCrossProjectPlanDependencies`、`UpdateCrossProjectPlanDependency`、`ListCrossProjectPlanDateRules`、`UpdateCrossProjectPlanDateRule`、`ApplyRecordPlanCrossProjectDateRulePresets`、`ApplyRecordPlanPendingDateRules`
- **待物理删除的 3 个旧 `internal/api/*.go` 文件**：
  - `internal/api/record_plan_draft.go`
  - `internal/api/cross_project_plan_dependencies.go`
  - `internal/api/cross_project_plan_date_rules.go`
- **硬性物理删除清单（`internal/store` 侧，合并前逐个核对已删除）**：
  - 共享草稿全套（12 文件）：`record_plan_draft.go`、`record_plan_draft_access.go`、`record_plan_draft_assignees.go`、`record_plan_draft_cells.go`、`record_plan_draft_deliverables.go`、`record_plan_draft_dependencies.go`、`record_plan_draft_details.go`、`record_plan_draft_engine.go`、`record_plan_draft_locks.go`、`record_plan_draft_permissions.go`、`record_plan_draft_revision.go`、`record_plan_draft_storage.go`、`record_plan_draft_visibility.go`（共 13 文件）
  - 交付物生成与完成（3 文件）：`record_plan_deliverable_completion.go`、`record_plan_deliverable_generation.go`、`record_plan_deliverable_permissions.go`
  - 跨项目依赖/日期规则/预设/待应用规则（7 文件）：`cross_project_plan_dependencies.go`、`cross_project_plan_dependency_query.go`、`cross_project_plan_date_rules.go`、`cross_project_plan_date_rules_query.go`、`record_plan_cross_project_date_rule_presets.go`、`record_plan_pending_date_rules_apply.go`、`record_create_date_rule_pending.go`
- **关键架构接缝**：
  1. 共享草稿发布（`PublishRecordPlanDraft`）与交付物生成更新工作项字段/排期，**直接通过 `workitemkit` 调用 `domain/workitem`**；
  2. 确认 `internal/store` 对 `record_plan_drafts`、`record_plan_draft_cells`、`record_plan_generated_deliverables`、`cross_project_plan_dependencies`、`cross_project_plan_date_rules`、`record_plan_pending_date_rules` 6 张表的直接 SQL 写入清零；
  3. 严格保持跨项目加锁顺序（租户级 advisory lock 判环 + 项目确定性排序锁）与预览哈希校验 100% 等价。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成回归（共享草稿、交付物生成、跨项目依赖/日期规则/预设/待应用规则与双世界不干扰测试）+ 核对上述 3 个 API 文件与 23 个 `store` 文件物理删除 + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。

---

## Phase 3 · 轨道 3（基于 Phase 2 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-planning-core-3`）：`planning` 4C 大收官（智能排期与撤销 + `RunNextCrossProjectNodeStart` Worker + 消灭 `WorkItemPlanningHooks` → `api.Store` 归零、178/178 表 100% 独立！）

> **前置条件**：必须在 Phase 2 轨道 2 **已合入 `origin/master`** 后，基于最新 `origin/master` 启动。

- **分支**：基于合入 Phase 2 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-planning-core-3` 与分支 `refactor/domain-planning-core-3`。
- **必须真正迁入 `internal/domain/planning` 并从 `api.Store` / `*store.Store` 彻底删除的最后 7 个 HTTP 方法 + 1 个后台 Worker（零转发壳子）**：
  - **单项目排期与撤销（4）**：`DiscoverRecordPlanScheduleScope`、`PreviewRecordPlanSchedule`、`ApplyRecordPlanSchedule`、`UndoRecordPlanSchedule`
  - **跨项目排期与撤销（3）**：`PreviewCrossProjectPlanSchedule`、`ApplyCrossProjectPlanSchedule`、`UndoCrossProjectPlanSchedule`
  - **最后一个后台 Worker（1）**：`RunNextCrossProjectNodeStart`（`cmd/ones/workflow_jobs.go` 切为直接由 `*planning.Service` 执行，`workflowJobRepository` 不再依赖 `*store.Store`！）
- **待物理删除的最后 2 个旧 `internal/api/*.go` 处理器文件**：
  - `internal/api/record_plan_schedule.go`
  - `internal/api/cross_project_plan_schedule.go`
- **硬性物理删除清单（`internal/store` 侧，合并前逐个核对已删除）**：
  - 单项目排期与撤销（10 文件）：`record_plan_schedule.go`、`record_plan_schedule_authority.go`、`record_plan_schedule_change_containment.go`、`record_plan_schedule_change_engine.go`、`record_plan_schedule_containment_engine.go`、`record_plan_schedule_containment_scope.go`、`record_plan_schedule_engine.go`、`record_plan_schedule_milestone_engine.go`、`record_plan_schedule_scope.go`、`record_plan_schedule_snapshot.go`、`record_plan_schedule_undo.go`（共 11 文件）
  - 跨项目排期与撤销（4 文件）：`cross_project_plan_schedule.go`、`cross_project_plan_schedule_containment.go`、`cross_project_plan_schedule_snapshot.go`、`cross_project_plan_schedule_undo.go`
  - 节点排期联动与后台 Worker（5 文件）：`record_plan_node_containment.go`、`record_plan_node_start_command.go`、`record_plan_node_start_runtime.go`、`record_node_presets.go`、`cross_project_node_start_worker.go`
- **收官直连与归零核查**：
  1. **彻底移除 `store.WorkItemPlanningHooks(repo)`**：将 `workitem_writer.go:348` 中指向 `planning` 的全部钩子（`InsertTask` 写 `tasks`、`RecordPendingDateRule`、`InsertNodePresetDependencies`、`CleanupDeletedRecordPlanData`、`UpdateGeneratedDeliverables`、`requireRecordSchedulePublication`、`requireDeliverableFieldPublication`、跨项目节点启动入队等）全部由 `domain/planning` 实现并在 `internal/api/workitem_composition.go` 中**直连 `domain/planning`**；
  2. **`api.Store` 接口正式归零（0 个方法）**：清除 `internal/api/server.go` 中空壳 `Store` 接口与全部遗留 `s.storage` 字段（如仅剩内部测试/事件过渡辅助则明确标注留待 Batch 10 `C-B4` 彻底删除 `internal/store`）；
  3. **全仓 178/178 张应用表写路径清零审计**：确认 `internal/store` 生产代码对全部 **29 张 `planning` 表**以及全仓全部 **178 张应用表**的直接 `INSERT`/`UPDATE`/`DELETE` 为 **0**；
  4. **硬数量指标**：`internal/store` 生产 Go 文件数从 315 实打实降至 **≤ 245 个**；全仓无任何 `PlanningCommandEngine` / 反向命令套壳；396 条 HTTP 路由注册 SHA-256 100% 不变。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁（含 `staticcheck U1000`、`check-arch`、`check-contracts`）+ 全量 PG 17 集成回归（单项目/跨项目排期、里程碑联动、排期撤销、`RunNextCrossProjectNodeStart` 并发协调、双世界不干扰）+ S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地已合分支。

---

## 交付隔离铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. 三阶段严格串行、各自独立 worktree，合入后清理各自临时 worktree 与本地分支，确保主仓最终干净对齐 `origin/master`。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁高熵假密钥触发 `gitleaks`。
5. 若既有其他域 `*_test.go` 直接调用被删除的 38 个旧 `Store` 方法或 `RunNextCrossProjectNodeStart`，仅允许将其测试夹具改接 `planningfixture`，严禁保留 `store` 转发壳。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b3-batch9.md` 并严格按其中“铁红线”与 Phase 1 → Phase 2 → Phase 3 三阶段串行方案执行 `planning` 排期核心全量真搬迁：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `c9d7bfa`，严禁触碰 `aster-web` 与任何冻结基础设施文件（`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`）。
> 2. **硬性反套壳红线（绝不通融）**：严禁任何 `store.PlanningCommandEngine` 或 L5 整命令反向回调套壳，所有排期业务逻辑必须真实迁入 `internal/domain/planning` 并从 `internal/store` 物理删除旧生产文件。
> 3. **Phase 1 · 轨道 1**（独立 worktree `D:\Workspace\aster\aster-server-planning-core-1`，分支 `refactor/domain-planning-core-1`）：
>    - 真迁入任务模板（3）、节点任务绑定（3）、计划树读写/设置/依赖/日期规则（7）与计划基线（7）共 20 个方法至 `internal/domain/planning` 与 `internal/api/planning`；物理删除 5 个旧 API 文件（`views_and_task_templates.go`、`record_node_tasks.go`、`record_plan.go`、`record_plan_date_rules.go`、`record_plan_baselines.go`）与清单中 22+ 个 `internal/store` 生产文件；通过 `workitemkit` 直连 `domain/workitem`，通过 `planningkit` 给 Phase 2/3 暴露窄过渡读/写接口；过 7 项本地门禁 + PG 17 集成回归 + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 4. **Phase 2 · 轨道 2**（Phase 1 合入后基于最新 `origin/master` 新建 `D:\Workspace\aster\aster-server-planning-core-2`，分支 `refactor/domain-planning-core-2`）：
>    - 真迁入共享计划草稿（5）与跨项目依赖/日期规则/预设/待应用规则（6）共 11 个方法；物理删除 3 个旧 API 文件（`record_plan_draft.go`、`cross_project_plan_dependencies.go`、`cross_project_plan_date_rules.go`）与清单中 23 个 `internal/store` 生产文件（13 个草稿文件 + 3 个交付物文件 + 7 个跨项目文件）；过 7 项本地门禁 + PG 17 集成回归 + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 5. **Phase 3 · 轨道 3**（Phase 2 合入后基于最新 `origin/master` 新建 `D:\Workspace\aster\aster-server-planning-core-3`，分支 `refactor/domain-planning-core-3`）：
>    - 真迁入单项目/跨项目智能排期与撤销（7）+ 最后一个后台 Worker `RunNextCrossProjectNodeStart`（切 `cmd/ones/workflow_jobs.go` 直跑 `*planning.Service`）；彻底移除 `store.WorkItemPlanningHooks(repo)` 并让 `internal/api/workitem_composition.go` 直连 `domain/planning`；物理删除最后 2 个旧 API 文件（`record_plan_schedule.go`、`cross_project_plan_schedule.go`）与清单中 20 个 `internal/store` 生产文件；
>    - **大收官硬核对**：`api.Store` 遗留方法数 = **0**、`internal/store` 对全仓全部 **178/178 张应用表**直接 SQL 写入 = **0**、`internal/store` 生产 Go 文件数从 315 降至 **<= 245 个**、396 条 HTTP 路由注册 SHA-256 不变、过本地 7 项门禁 + PG 17 全量回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合入 `master` 并清理 worktree。
> 6. 全程统一使用提交作者 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；全部完成后汇总 3 个 PR 链接、38 个方法 + 1 个 Worker 迁移清单、`internal/store` 剩余生产文件总数以及全仓 178/178 表零写入审计结论汇报给我。
