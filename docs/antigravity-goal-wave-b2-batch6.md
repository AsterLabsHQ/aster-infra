# Antigravity 总目标：Wave B-2 第六批（`planning` 第三切片 + `definition` 第二切片全量收官 `C-B2`）

本阶段在 `aster-server` `master@f170eb0`（`G-B4` 6/6 全部收官、108/178 张应用表写权独立、`api.Store` 已瘦身至 148 个方法、`searchkit` / `reviewkit` / `viewskit` / `definitionkit` / `crossspacekit` 全齐）基础上启动，**彻底不动 `aster-web`（前端已冻结）**。

由于 `definition` 剩余 21 张表与 51 个 `api.Store` 方法（外加 2 个后台 Worker、约 15,000 行生产代码）中，`project_definition` 与 `project_templates` / `template_upgrade` / `CreateProject` 紧密互调、不宜在中间硬切临时桥接，而项目治理/成员/回收站/权限预览/审计与 `planning` 跨项目日期规则绑定均可完全零冲突独立拆出，本批采用**两波三轨道（Phase 1 两路零冲突并行 → Phase 2 一举收官 `definition` 全域）**：

- **Phase 1 并行 · 轨道 1（优先合入）**：`planning` 第三切片 — 新建 L2 `internal/planningkit` + 扩展 `internal/domain/planning` 与 `internal/api/planning`（2 张表、4 个 `api.Store` 方法、删 2 个旧 API 文件），为 Phase 2 的 `CreateProject` 直接提供 `planningkit` 跨项目日期规则绑定写契约；
- **Phase 1 并行 · 轨道 2（与轨道 1 零冲突并行）**：`definition` 第二切片前半 — 项目列表、项目回收站、成员管理、权限预览、项目权限组与项目配置审计（13 个 `api.Store` 方法 + `ApplyProjectMemberDeactivation` 直连 `domain/identity`，删 4 个旧 API 文件并瘦身 `collaboration.go` / `server.go`）；
- **Phase 2 接续（基于轨道 1+2 合入后的最新 `origin/master`）· 轨道 3**：`definition` 第二切片后半 — 建项、配置与定义草稿/预览/模拟/发布/版本/回滚、工作流升级后台 Worker、工作项类型复用、全部模板/草稿/导入/模拟/发布/回收站/模板升级（38 个 `api.Store` 方法 + 2 个后台 Worker，删 9 个旧 API 处理器文件，**全部剩余 21 张 `definition` 表在 `internal/store` 的直接 SQL 写入彻底清零，完成 `definition` 34/34 表 100% 收官与整个 `C-B2` 里程碑！**）。

本批全部合入后，全仓将推进至 **131 / 178 张应用表独立（73.6%）**，`api.Store` 遗留方法从 **148 → 93（正式跌破 100，已清除 76.6%）**，只剩最后两大写域（`workitem` 20 表 + `planning` 排期核心 18 表）与 `eventkit`/`C-B4` 收尾。

---

## Phase 1 · 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-planning-bindings`）：`planning` 第三切片与 `internal/planningkit`

- **分支**：基于最新 `origin/master`（至少 `f170eb0`）新建独立 worktree `D:\Workspace\aster\aster-server-planning-bindings` 与分支 `refactor/domain-planning-bindings`。
- **独占写表（2 张，`table-ownership.yaml`）**：
  1. `project_cross_project_date_rule_bindings`
  2. `record_node_personal_plan_revisions`
- **源码锚点与待删除旧入口**：
  - Store 侧（2 个生产文件）：`internal/store/project_cross_project_date_rule_bindings.go`（356 行）、`internal/store/record_node_personal_plan.go`（407 行）；
  - API 侧（2 个待删除旧文件）：`internal/api/project_cross_project_date_rule_bindings.go`、`internal/api/record_node_personal_plan.go`；
  - **必须从 `api.Store` 与 `*store.Store` 彻底删除的 4 个方法（零转发壳子）**：
    1. `ProjectCrossProjectDateRuleBindings`
    2. `ReplaceProjectCrossProjectDateRuleBindings`
    3. `GetRecordNodePersonalPlan`
    4. `UpdateRecordNodePersonalPlan`
- **架构与接缝规则（`archguard` 铁律）**：
  1. 新建 L2 零 SQL 共享契约包 **`internal/planningkit`**（在 `internal/archguard/packages.go` 按 L2 `SQLForbidden` 登记；若需引用 `internal/authz`，在 `sameLayerEdges` 显式登记 `internal/planningkit` 到 `internal/authz`），定义跨项目日期规则绑定类型与事务内契约（`CrossProjectDateRuleBinding`、`DateRuleBindingsWriter`：含校验/对端项目按序加锁 `LockPeerProjects` 与落库 `PersistBindings`，供 `store.WithPlanningWriter(...)` 反向注入及后续轨道 3 `domain/definition` 的 `CreateProject` 直连！）；
  2. 扩展已有 L3 **`internal/domain/planning`**（`SQLOwned, owner: "planning"`，**零导入 `internal/store`**），迁入上述 4 个读写命令及 `LockPeerProjects` / `PersistBindings` 事务内实现；项目级事件写入通过 L5 窄事务协作者委派 `appendEvent`（待 `C-B4` 收敛）；
  3. 扩展已有 L5 **`internal/api/planning`**（`SQLForbidden`），挂载这 4 条 HTTP 路由，删除旧 `internal/api/project_cross_project_date_rule_bindings.go` 与 `internal/api/record_node_personal_plan.go`（仍被 `configuration.go` 复用的建项请求校验器按需保留或挪入公共校验），同步扩展 `internal/testworld/planningfixture`；
  4. **确认 `internal/store` 生产代码对 `project_cross_project_date_rule_bindings` 与 `record_node_personal_plan_revisions` 的直接 SQL 写入清零**（原 `configuration.go:296,394` 经 `store.WithPlanningWriter(...)` 委托至 `domain/planning`）；严禁触碰 `record_plan_baselines`、`record_node_tasks` 及排期引擎文件。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成测试（`./internal/domain/planning`、`./internal/api/planning`、`./internal/api`、`./internal/store` 相关日期规则绑定与节点个人计划套件）+ GitHub Actions 8/8 全绿后**优先合入 `master`**，随即清理本轨道 worktree 与本地分支。

---

## Phase 1 · 轨道 2（独立 worktree `D:\Workspace\aster\aster-server-definition-projects`）：`definition` 2A（项目治理、生命周期、成员、权限预览与配置审计）

- **分支**：基于最新 `origin/master`（至少 `f170eb0`）新建独立 worktree `D:\Workspace\aster\aster-server-definition-projects` 与分支 `refactor/domain-definition-projects`（与轨道 1 零文件重叠，可同步并行推进；若轨道 1 先合入，合前干净同步最新 `origin/master`）。
- **本轨道迁入的 13 个 `api.Store` / `*store.Store` 方法 + 1 个跨域停用钩子（零转发壳子）**：
  - **项目列表与回收站（5）**：`Projects`、`ProjectLifecycle`、`ProjectRecycleBin`、`DeleteProject`、`RestoreProjectFromRecycleBin`
  - **项目成员与停用清理（4 + 1）**：`ProjectMembers`、`MemberCandidates`、`SetProjectMember`、`RemoveProjectMember` + `ApplyProjectMemberDeactivation`（`cmd/ones/main.go:166` 的 `identity.WithProjectMemberDeactivation` 直接改接 `domain/definition`，摆脱对 `store.ApplyProjectMemberDeactivation` 的依赖！）
  - **权限预览与项目权限组（2）**：`PreviewProjectPermissions`、`ProjectPermissionGroups`
  - **项目配置审计（2）**：`ProjectConfigurationAudit`、`ProjectConfigurationAuditEvent`
- **源码锚点与待删除/瘦身旧文件**：
  - Store 侧：`internal/store/project_recycle_bin.go`、`internal/store/project_recycle_dependencies.go`、`internal/store/membership.go`、`internal/store/identity_transactions.go`、`internal/store/project_permission_preview.go`、`internal/store/project_configuration_audit.go`、`internal/store/tenant_permission_groups.go`、`internal/store/store.go`（仅移出 `Projects`；**`Workspace` 属于工作项+关联聚合读，留给后续 `workitem` 切片不动**）；
  - API 侧删除 4 个旧文件：`internal/api/project_recycle_bin.go`、`internal/api/project_permission_preview.go`、`internal/api/scoped_permission_groups.go`、`internal/api/configuration_audit.go`（将 `readConfigurationAuditQuery` 迁入 `internal/api/definition` 供空间审计与项目配置审计共用）；
  - API 侧瘦身 2 个文件：`internal/api/collaboration.go`（移除 4 个项目成员处理器，仅保留 `applicationIdentity` 与 `myWork`）、`internal/api/server.go`（移除 `projects` 处理器与 13 个 `api.Store` 接口声明）。
- **架构与接缝规则（`archguard` 铁律）**：
  1. 扩展已有 L3 **`internal/domain/definition`**（`SQLOwned, owner: "definition"`，**零导入 `internal/store`**）与 L5 **`internal/api/definition`**（`SQLForbidden`），以及 `internal/testworld/definitionfixture`；
  2. 项目软删/恢复同步目录搜索标题**直接通过 `searchkit.Writer` 接入 `domain/search`**（不再绕回 `internal/store`）；
  3. 项目成员移除与租户成员停用触发的 `record_assignees` 清理与 `records` 修订号递增（原 `membership.go:220-238`），以及项目事件写入（`appendEvent`），在 `internal/domain/definition` 中定义为极窄的 L5 事务内协作者接口（待后续 `workitem` 与 `eventkit` 独立后直连）；
  4. 本轨道不触碰 `configuration.go`、`config_persistence.go`、`project_definition*.go`、`project_template*.go`、`work_item_type_reuse*.go`、`project_workflow_upgrade_jobs.go`（全部留给 Phase 2 轨道 3 一次性完整收口）。
- **硬验收**：项目列表（成员/应用双身份）、项目回收站软删/依赖拦截/恢复、成员增删改与停用联动、权限预览与项目权限组、项目配置审计及双世界不干扰测试 + 7 项本地门禁 + `gofmt -l .` 零输出 + GitHub Actions 8/8 全绿后合入 `master`，随即清理本轨道 worktree 与本地分支。

---

## Phase 2 · 轨道 3（基于轨道 1+2 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-definition-config`）：`definition` 2B 全量收官（配置/定义/模板/升级/工作流升级/类型复用）

> **前置条件**：必须在 Phase 1 的轨道 1（`planningkit`）与轨道 2（`definition` 2A）**均已合入 `origin/master`** 后，基于最新 `origin/master` 启动，严禁在旧基线上盲干导致大规模冲突。

- **分支**：基于合并轨道 1+2 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-definition-config` 与分支 `refactor/domain-definition-config`。
- **独占写表清零目标（剩余全部 21 张 `definition` 表，实现 34/34 全域写权清零！）**：
  1. 项目核心与成员（3）：`projects`、`project_creation_idempotency`、`project_members`
  2. 项目配置与定义版本（8）：`entity_types`、`field_defs`、`field_options`、`module_defs`、`relation_defs`、`project_config_revisions`、`project_definition_drafts`、`project_record_flows`
  3. 工作流自动升级与跨项目类型复用（4）：`project_workflow_upgrade_jobs`、`project_workflow_upgrade_results`、`work_item_type_reuses`、`work_item_type_reuse_components`
  4. 项目模板与模板升级（6）：`project_templates`、`project_template_drafts`、`project_template_revisions`、`project_template_lifecycle_audit`、`project_template_project_bindings`、`project_template_upgrade_drafts`
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 38 个 HTTP 方法 + 2 个后台 Worker（零转发壳子）**：
  - **建项与项目配置（4）**：`CreateProject`、`PreviewProjectCreation`、`Config`、`PublishConfig`
  - **项目定义草稿、预览、模拟、发布、版本、对比、回滚与工作流升级状态（10）**：`ProjectDefinitionDraft`、`SaveProjectDefinitionDraft`、`PreviewProjectDefinitionDraft`、`SimulateProjectDefinitionDraft`、`PublishProjectDefinitionDraft`、`ProjectDefinitionReleases`、`ProjectDefinitionRelease`、`ProjectWorkflowUpgrade`、`CompareProjectDefinitionReleases`、`RestoreProjectDefinitionDraft`
  - **工作项类型复用（5）**：`WorkItemTypeReuses`、`IncomingWorkItemTypeReuses`、`CreateWorkItemTypeReuse`、`ApproveWorkItemTypeReuse`、`DetachWorkItemTypeReuse`
  - **项目模板列表、捕获、创建、回收站、草稿、导入、校验、模拟、发布、版本与升级（19）**：`Templates`、`PreviewProjectTemplateCapture`、`CreateTemplate`、`TemplateRecycleBin`、`DeleteTemplate`、`RestoreTemplateFromRecycleBin`、`TemplateDrafts`、`TemplateDraft`、`SaveTemplateDraft`、`PreviewProjectTemplateImport`、`ImportProjectTemplate`、`ValidateTemplateDraftPublication`、`SimulateTemplateDraft`、`PublishTemplateDraft`、`TemplateReleases`、`TemplateRelease`、`TemplateUpgradeProjects`、`PreviewTemplateUpgrade`、`ApplyTemplateUpgrade`
  - **后台 Worker（2）**：`RunNextProjectWorkflowUpgrade`、`RunNextWorkItemTypeReuse`（`cmd/ones/workflow_jobs.go` 与 `cmd/ones/main.go` 切为直接由 `*definition.Service` 执行！）
- **待删除的 9 个旧 `internal/api/*.go` 处理器文件**：
  - 彻底删除：`configuration.go`、`project_definition_draft.go`、`project_definition_release.go`、`work_item_type_reuse.go`、`project_templates.go`、`template_simulation.go`、`project_template_recycle_bin.go`、`project_template_import.go`、`project_template_upgrade.go`；
  - 其余纯请求校验辅助文件（`configuration_validation.go`、`detail_metric_chart_configuration.go`、`field_help_links.go`、`formula_configuration.go`、`project_schedule_view.go`、`project_tree_view.go`、`review_conclusion_rules.go`、`review_element_configuration.go`、`work_time_tracking_configuration.go`）按需迁入 `internal/api/definition`，凡仍被未拆出的 `workitem` / `planning` 处理器复用的校验函数保留可调用，确保零破坏；
  - **严禁触碰**：`Workspace`（`workitem` 读聚合）、`ProjectRoleDefaultBindings` / `ReplaceProjectRoleDefaultBindings`（归 `workitem`）、`TaskTemplateCatalog` / `PreviewTaskTemplateSchedule` / `ApplyTaskTemplate`（归 `workitem`/`planning`）。
- **架构与接缝规则（`archguard` 铁律）**：
  1. **反向注入消除最后 1 处 `internal/store` 写入**：在 L2 **`internal/definitionkit`** 新增 `ProjectRecordFlowWriter` 接口并通过 `store.WithProjectRecordFlowWriter(...)` 注入，承接 `internal/store/record_flow.go:116`（`pinRecordFlow`）写入 `project_record_flows`，从而确保 **`internal/store` 生产代码对全部 34 张 `definition` 表的直接 SQL 写入彻底清零**；
  2. **直连全部已独立领域（禁止再绕 `store`）**：
     - `domain/search`（`searchkit.Writer`）：`CreateProject` 写入项目搜索标题；
     - `domain/views`（`viewskit.Writer`）：`CreateProject` 初始化共享视图、`PublishConfig` / `PublishProjectDefinitionDraft` 同步 `project_type_detail_chart_ids`、`ApplyTemplateUpgrade` 更新共享视图；
     - `domain/planning`（轨道 1 交付的 `planningkit`）：`CreateProject` 对端项目锁与 `project_cross_project_date_rule_bindings` 持久化；
     - `domain/crossspace`（`crossspacekit`）：定义发布期跨空间字段采纳；
     - `domain/definition` 自身 `definitionkit` / `domain/identity`：空间校验与权限组引用解析；
  3. **仅对尚未拆出的 `workitem` / `eventkit` 保留极窄 L5 事务协作者**：
     - `RecordNumberSeriesWriter`：承接 `config_persistence.go:91` 写入 `project_record_number_series`（归 `workitem`）；
     - `TemplateSampleSeeder`：承接 `CreateProject` 的 `IncludeSampleData` 样例工作项创建（`workitem`）；
     - `WorkflowUpgradeBatchExecutor`：承接 `RunNextProjectWorkflowUpgrade` 在事务内对 `records` 执行批次工作流迁移评估与应用（`workitem`），作业认领（`FOR UPDATE OF job SKIP LOCKED`）、结果落表（`project_workflow_upgrade_results`）与作业状态流转完全留在 `domain/definition`；
     - `ProjectEventAppender`：承接项目级 `appendEvent`（待 `C-B4` 收敛至 `eventkit`）；
  4. **锁顺序与事务语义零退化**：
     - `CreateProject` 保持原锁顺序与隔离级别（`ReadCommitted`、`lockTenantDirectory` → `projectCreationReplay` → peer project locks → space/template locks → insert）；
     - `RunNextWorkItemTypeReuse` 保留 `SAVEPOINT apply_type_reuse` 与失败回滚/退避语义；
     - `RunNextProjectWorkflowUpgrade` 保留 `FOR UPDATE OF job SKIP LOCKED` 与 superseded/blocked/finished 状态机；
     - 迁移前后 396 条 HTTP 路由注册 SHA-256 100% 一致；
  5. **建议按 3 笔逻辑清晰的分阶段提交推进**（参考 PR #24 的节奏），每笔提交都可独立编译与过门禁：
     - Commit 1：配置/定义模型、校验、草稿/预览/模拟/发布/版本/回滚与 `CreateProject`、`ProjectRecordFlowWriter` 注入；
     - Commit 2：模板全生命周期（列表/捕获/创建/草稿/导入/校验/模拟/发布/回收站/模板升级）、工作流升级后台 Worker 与工作项类型复用（含 Worker）；
     - Commit 3：L5 `internal/api/definition` 适配器挂载、删除 38 个旧 `api.Store` / `*store.Store` 方法与 9 个旧 API 文件、清理全部死代码与临时桥接、`definitionfixture` 迁移与 `cmd/ones/workflow_jobs.go` 切换。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁（含 `staticcheck U1000` 零死代码、`check-arch`、`check-contracts`）+ 全量定向 PG 17 集成测试（`./internal/domain/definition`、`./internal/api/definition`、`./internal/api`、`./cmd/ones`、原 `internal/store` 建项/配置/定义/模板/升级/类型复用/工作流升级全部集成测试）+ S 档 `make bench-fast` + 核对 `internal/store` 对全部 **34 张 `definition` 表**直接 SQL 写入为 0 + GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地分支。

---

## 并行隔离与交付铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. **两波严格隔离**：
   - Phase 1（轨道 1 `planning-bindings` 与轨道 2 `definition-projects`）物理隔离，分别使用独立 worktree，绝不在 `D:\Workspace\aster\aster-server` 主目录并发修改；
   - Phase 2（轨道 3 `definition-config`）**必须等轨道 1 与轨道 2 均已合入 `origin/master` 后再切出 worktree 启动**；
   - 每条轨道合入后清理各自临时 worktree 与本地分支，保证最终 `aster-server` 主仓干净对齐 `origin/master`。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入触发 `gitleaks` 的高熵假密钥。
5. 若既有其他域的 `*_test.go` 直接调用本批删除的 55 个旧 `Store` 方法（4 + 13 + 38）或 2 个后台 Worker，仅允许将其测试夹具调用改接 `planningfixture` / `definitionfixture`，不改其他域生产代码。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

### 推荐方式：单窗口按 Phase 1（`/swarm` 双路并行）→ Phase 2（主线收官）连续跑完

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b2-batch6.md` 并严格按其中 Phase 1（轨道 1、轨道 2）→ Phase 2（轨道 3）及隔离交付铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `f170eb0`，严禁触碰 `aster-web` 与任何冻结基础设施文件（`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`）。
> 2. **先执行 Phase 1（两路零冲突并行，使用 `/swarm` 开两个独立 worktree）**：
>    - 轨道 1（`D:\Workspace\aster\aster-server-planning-bindings`，分支 `refactor/domain-planning-bindings`）：新建 L2 `internal/planningkit`（`SQLForbidden`），扩展 `internal/domain/planning` 与 `internal/api/planning`，迁出 `ProjectCrossProjectDateRuleBindings`、`ReplaceProjectCrossProjectDateRuleBindings`、`GetRecordNodePersonalPlan`、`UpdateRecordNodePersonalPlan`（彻底删旧 4 方法与 2 个旧 API 文件，经 `WithPlanningWriter` 承接 `CreateProject` 的跨项目日期规则绑定，确认 `internal/store` 对 `project_cross_project_date_rule_bindings` 与 `record_node_personal_plan_revisions` 零生产写入），8/8 CI 全绿后**优先合入 `master`** 并清理 worktree。
>    - 轨道 2（`D:\Workspace\aster\aster-server-definition-projects`，分支 `refactor/domain-definition-projects`）：扩展 `internal/domain/definition` 与 `internal/api/definition`，迁出 13 个项目治理/回收站/成员/权限预览/配置审计方法及 `ApplyProjectMemberDeactivation`（`cmd/ones/main.go` 的 `identity.WithProjectMemberDeactivation` 直连 `domain/definition`，搜索标题直连 `domain/search`，彻底删旧 13 方法与 4 个旧 API 文件、瘦身 `collaboration.go` 与 `server.go`，不动 `Workspace`），轨道 1 合入后干净同步 `origin/master`，8/8 CI 全绿后合入 `master` 并清理 worktree。
> 3. **Phase 1 两条轨道全部合入 `origin/master` 后，再启动 Phase 2 轨道 3**（基于最新 `origin/master` 新建 `D:\Workspace\aster\aster-server-definition-config`，分支 `refactor/domain-definition-config`）：
>    - 建议分 3 笔清晰提交，把剩余全部 38 个建项/配置/定义草稿与发布/类型复用/模板与模板升级方法 + 2 个后台 Worker（`RunNextProjectWorkflowUpgrade`、`RunNextWorkItemTypeReuse`）全部迁入 `internal/domain/definition` 与 `internal/api/definition`，彻底删除 38 个旧 `api.Store` / `*store.Store` 方法与 9 个旧 API 处理器文件；
>    - 在 `internal/definitionkit` 增加 `ProjectRecordFlowWriter` 反向注入承接 `record_flow.go:116`，直连 `domain/search`、`domain/views`、`domain/planning`（`planningkit`）、`domain/crossspace`，仅对未拆出的 `workitem` / `eventkit` 留极窄 L5 协作者；
>    - 确认 `internal/store` 生产代码对全部 **34 张 `definition` 表**直接 SQL 写入清零、396 条 HTTP 路由注册 SHA-256 不变、本地 7 项门禁 + PG 17 集成回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地已合分支。
> 4. 全部完成后汇总 3 个 PR 链接、55 个删旧方法与 2 个 Worker 迁移清单、`internal/store` 对 2 张 `planning` 表与全部 34 张 `definition` 表写路径清零审计结论汇报给我。
