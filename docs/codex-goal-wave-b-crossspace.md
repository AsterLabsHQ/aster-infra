# Codex #2 总目标：Wave B-2 第六域 — `crossspace` 域全量垂直拆包（`C-B2` 跨空间域）

本轮由 **Codex #2** 在独立工作树中完成 **`crossspace` 限界上下文**（跨空间关系生命周期、双端方向授权、字段/流转/节点同步规则配置、项目跨空间字段绑定与候选、记录级跨空间关联与关联视图挂接、以及异步跨空间同步队列 Worker）从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个正式 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

本任务在 `automation`（PR #19，`0d8e6f0`）合入后启动，可直接复用刚落地的 L2 `internal/automationkit` 与 `internal/eventkit`，与正在并行的 **Codex #1（PR #20 `importexport`）** 及 **Antigravity（PR #21 `query/panorama` 与 `query/workitem`）** 物理文件零业务重叠。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B2` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `crossspace` 上下文边界、L1–L5 依赖方向与跨空间双端验证黄金链 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `crossspace` 的 9 张独占写表及 Tier B 触发器登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 跨空间多项目确定性锁序（`ORDER BY id COLLATE "C" FOR UPDATE` / `SKIP LOCKED`）、关系撤销锁序与同步重入去重 |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\automation` | **PR #19 域包 + L5 协作者 + L2 `automationkit` 样板** |
| `D:\Workspace\aster\aster-server\internal\automationkit` | L2 共享自动化因果防环契约（`crossspace` 流转/节点同步可直接导入复用） |
| `D:\Workspace\aster\aster-server\internal\domain\notification` | **PR #17 事务内写入器（`WithNotificationWriter`）反向注入样板** |
| `D:\Workspace\aster\aster-server\internal\eventkit` | L2 共享事件目录（含 `IsCrossSpaceLinkEvent`） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与同层白名单登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `0d8e6f0`（PR #19 `automation` 合入后的主干）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 直接按 Codex 工作树目录约定新建独立工作树与分支（**不要复用其他 worktree**）：
   ```powershell
   git -C D:\Workspace\aster\aster-server worktree add C:\Users\99463\.codex\worktrees\aster-wave-b-crossspace\aster-server -b refactor/domain-crossspace origin/master
   ```
   若该目录已存在，先确认其干净且基于最新 `origin/master`，否则停下来问用户。
   **所有开发与测试只在 `C:\Users\99463\.codex\worktrees\aster-wave-b-crossspace\aster-server` 中进行**，绝不改动 `D:\Workspace\aster\aster-server` 或其他 worktree。

---

## 三、域边界、独占表与跨边界接缝（已按 `0d8e6f0` 源码实查）

### 3.1 `crossspace` 独占写表（9 张，`table-ownership.yaml`）
1. `cross_space_relations`
2. `cross_space_event_authorizations`
3. `cross_space_sync_directions`
4. `cross_space_flow_directions`
5. `cross_space_node_sync_directions`
6. `cross_space_sync_jobs`
7. `cross_space_record_links`
8. `project_cross_space_field_bindings`
9. `project_cross_space_field_binding_revisions`

### 3.2 待迁出源码锚点与 26 个待删除 `api.Store` 方法
- **Store 侧锚点（约 40 个 `*cross_space*` 生产文件）**：
  - 空间关系与绑定配置：`cross_space_relations.go`、`project_cross_space_field_bindings.go`、`project_cross_space_field_adoption.go`、`project_definition_cross_space_fields.go`
  - 三类同步配置与校验：`cross_space_sync_configuration.go`、`cross_space_sync_validation.go`、`cross_space_flow_configuration.go`、`cross_space_flow_validation.go`、`cross_space_flow_prerequisite.go`、`cross_space_node_sync_configuration.go`、`cross_space_node_sync_persistence.go`、`cross_space_node_sync_validation.go`、`cross_space_node_sync_snapshot.go`
  - 记录级跨空间关联、候选、筛选与关联视图挂接：`cross_space_record_links.go`、`cross_space_record_link_query.go`、`cross_space_record_fields.go`、`cross_space_record_field_forms.go`、`cross_space_candidate_paths.go`、`cross_space_candidate_scope.go`、`cross_space_candidate_shared_path.go`、`cross_space_related_view.go`、`cross_space_related_view_adjustable_candidates.go`、`cross_space_related_view_adjustments.go`、`cross_space_related_view_batch.go`、`cross_space_related_view_filter.go`、`cross_space_related_view_filter_write.go`、`record_create_cross_space_view.go`
  - 同步队列、生产器、唤醒与执行回写：`cross_space_sync_queue.go`、`cross_space_sync_receipts.go`、`cross_space_sync_apply.go`、`cross_space_flow_producer.go`、`cross_space_flow_target_wakeup.go`、`cross_space_flow_apply.go`、`cross_space_node_sync_job.go`、`cross_space_node_sync_producer.go`、`cross_space_node_sync_apply.go`、`cross_space_field_write.go`、`cross_space_status_write.go`、`cross_space_node_assignment_write.go`、`cross_space_node_completion.go`
- **API 侧锚点**：
  - 待删除的 6 个旧 API 文件：`internal/api/cross_space_relations.go`、`internal/api/cross_space_sync.go`、`internal/api/cross_space_flow.go`、`internal/api/cross_space_node_sync.go`、`internal/api/cross_space_fields.go`、`internal/api/record_create_cross_space_view.go`；
  - 共享处理器改接：`internal/api/record_related_view_attach.go`（L94/L103/L105 的 3 个跨空间挂接分支改接 `s.crossSpace`，本地关联视图分支保持不动）。
- **Worker 与启动入口**：
  - `cmd/ones/workflow_jobs.go` 中的 `RunNextCrossSpaceSync` 与 `cmd/ones/main.go`（**严禁改动 `RunNextRecordImport` 相关行，归 Codex #1 PR #20**）。
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 26 个方法（零转发壳子）**：
  - **关系生命周期（4）**：`CrossSpaceRelations`、`CreateCrossSpaceRelation`、`AcceptCrossSpaceRelation`、`RevokeCrossSpaceRelation`
  - **字段同步配置与运行回执（4）**：`ListCrossSpaceSync`、`ListCrossSpaceSyncRuns`、`SetCrossSpaceSyncGrant`、`SetCrossSpaceSyncRule`
  - **跨空间流转配置（3）**：`ListCrossSpaceFlows`、`SetCrossSpaceFlowGrant`、`SetCrossSpaceFlowRules`
  - **跨空间节点同步配置（3）**：`ListCrossSpaceNodeSync`、`SetCrossSpaceNodeSyncGrant`、`SetCrossSpaceNodeSyncRules`
  - **项目跨空间字段绑定与候选（3）**：`ProjectCrossSpaceFieldBindings`、`ReplaceProjectCrossSpaceFieldBindings`、`CrossSpaceFieldCandidates`
  - **记录级跨空间关联、候选、创建选项与关联视图挂接（9）**：`ListCrossSpaceRecordLinks`、`ListCrossSpaceRelatedViewCreateOptions`、`ListCrossSpaceLinkCandidates`、`CreateCrossSpaceRecordLink`、`DeleteCrossSpaceRecordLink`、`DeleteCrossSpaceFieldRecordLink`、`BatchCreateCrossSpaceLinksFromView`、`PreviewCrossSpaceRelatedViewAttach`、`ConfirmCrossSpaceRelatedViewAttach`

### 3.3 双向过渡接缝规则（`archguard` 铁律与零写残留）
1. `internal/domain/crossspace`（L3 `SQLOwned, owner: "crossspace"`）与 `internal/api/crossspace`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/crossspace`。
2. **新建 L2 零 SQL 共享契约包 `internal/crossspacekit`（参照 PR #17 `notificationkit` 与 PR #19 `automationkit`，在 `archguard/packages.go` 按 L2 `SQLForbidden` 登记）**：
   - 承载被 `internal/store` 与 `internal/domain/crossspace` 共享的纯模型/筛选结构/事件触发结构与事务内回调契约接口（`Hooks` / `Writer`）。
   - **重要兼容约束**：`internal/store` 中的 `project_definition_model.go`、`project_related_view_configuration.go`、`cross_project_record_query.go`、`follower_notifications.go` 等文件仍引用 `CrossSpaceRelatedViewFilter`、`ProjectCrossSpaceFieldDefinition`、`CrossSpaceFieldValue`、`CreateRecordCrossSpaceRelatedView` 等符号；请通过 `internal/store` 内的类型别名转发到 `crossspacekit`，**绝不顺手改动 `cross_project_record_query.go`、`record_import_*` 或 `panorama_*` 生产文件**（保证与 Antigravity / Codex #1 零冲突）。
3. **消除 `internal/store` 对 9 张 `crossspace` 表的全部生产写路径（经 `WithCrossSpaceHooks` / `WithCrossSpaceWriter` 注入，复用调用方 `*sql.Tx`）**：
   - **`events.go:178-231` 的全部 8 处跨空间事件生产/唤醒钩子**：
     - 评审问题关闭重挂接与目标唤醒（迁出 `record_review_issue_gates.go:106` 的 `UPDATE cross_space_sync_jobs` 与 `enqueueCrossSpaceFlowTargetWake`）；
     - 节点同步入队（`recordNodeAssigneesChangedEvent` / `recordRolesChangedEvent` / `work_item.plan_updated`）；
     - 跨空间事件授权快照（`SELECT capture_cross_space_event_authorizations(...)`）；
     - 关联变更/节点到达/流程迁移/字段更新/状态流转/节点完成触发的跨空间入队与唤醒；
   - **`project_definition.go:282` 的跨空间字段绑定采纳持久化**：将 `persistCrossSpaceFieldAdoption` 对 `project_cross_space_field_bindings` 与 `project_cross_space_field_binding_revisions` 的写入委托给注入的 `crossspace` 事务内写入器；
   - **`records.go`（`CreateWorkItem` / `UpdateWorkItem` 等）对 `cross_space_record_links` 的写路径**：同样委托给注入的 `crossspace` 事务内写入器，确保 `internal/store` 生产代码对 9 张 `crossspace` 表的 `INSERT`/`UPDATE`/`DELETE` 清零。
4. **`internal/domain/crossspace` 写回目标未拆域（L5 事务内 `Collaborators` 注入，参照 PR #19 `automation_collaborators.go`）**：
   - 实查确认 `cross_space_field_write.go:117`（`UPDATE records`）、`cross_space_status_write.go`、`cross_space_node_assignment_write.go`、`cross_space_node_completion.go` 会修改 `workitem` 表并写审计/事件；
   - 这些对非 `crossspace` 表的写操作与工作项/项目定义/评审门禁读取必须留在 L5 注入的同事务 `Collaborators` 后面，由 `internal/domain/crossspace` 严守 `SQLOwned, owner: "crossspace"`，同时直接复用 L2 `internal/automationkit` 传递因果防环上下文。
5. **测试夹具与冻结基线**：
   - 新增 **`internal/testworld/crossspacefixture`** 并在 `internal/archguard/packages.go` 登记，供既有 `store_test` / `api_test` 调用；
   - 严禁修改 `0001_baseline.sql`（Tier B 触发器 `cross_space_link_project_endpoints` 及已有 SQL 函数 `capture_cross_space_event_authorizations` / `cross_space_candidate_scope_allows` / `project_cross_space_customer_event` 保持原样）。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-crossspace`，3 笔清晰提交）

### 步骤 1：建立 L2 `internal/crossspacekit` 与 `internal/domain/crossspace` 配置与关系治理核心
1. 新建 L2 `internal/crossspacekit`（纯类型、筛选校验、事务内写入/事件钩子契约），在 `archguard/packages.go` 登记，并在 `internal/store` 保持最小类型别名以零破坏兼容未拆包。
2. 新建 `internal/domain/crossspace`，使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/authzsql`、`internal/eventkit`、`internal/automationkit`，迁入空间关系生命周期、三类同步（字段/流转/节点）双端授权与规则配置、以及项目跨空间字段绑定（覆盖前 16 个配置/绑定类方法，保持双端锁序与版本校验 100% 等价）。
3. 严守 M5 静态可检 SQL 契约，迁移/补齐单元与 PG 17 集成测试。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/crossspace` 记录级关联/候选/挂接、同步生产器与 `RunNextCrossSpaceSync` Worker
1. 迁入记录级跨空间关联 CRUD、候选路径/范围/共享路径查询、跨空间关联视图创建选项/预览/批量与确认挂接、运行回执查询（覆盖其余 10 个方法），以及完整同步队列执行器（`RunNextCrossSpaceSync`：字段同步、跨空间流转与前置条件/目标唤醒、节点同步、双端复核与因果防环）。
2. 将 `events.go:178-231`、`record_review_issue_gates.go:106`、`project_definition.go:282` 与工作项跨空间链接写入全部切到注入的 `crossspace` 事务内写入器，确认 `internal/store` 对 9 张 `crossspace` 表的生产写路径清零；目标工作项回写走 L5 事务内 `Collaborators`。
3. 切换 `cmd/ones/workflow_jobs.go` 中的 `RunNextCrossSpaceSync`（不动 `RunNextRecordImport` 行）与 `cmd/ones/main.go`；建立 `internal/testworld/crossspacefixture`，跑通全部跨空间关系、字段/流转/节点同步、双端授权/撤权、关联视图挂接与候选集成测试。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/crossspace`、挂载组合根并彻底删除 26 个旧 `api.Store` 方法
1. 参照 `internal/api/automation` 与 `internal/api/identity`，新建 `internal/api/crossspace`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` 与 `platform/errs`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/api/crossspace_composition.go`、`internal/api/record_related_view_attach.go`（仅 3 处跨空间挂接分支）、`cmd/ones/main.go`、`internal/bench/*` 挂载 `crossspace` 适配器并完成全部 L5 协作者与 `WithCrossSpaceHooks` 装配，确保 OpenAPI、370 条路由注册顺序、权限目录、CLI 进程目录和错误契约测试零漂移全过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/crossspace` 的同层边（以及 `crossspacekit` 与 `crossspacefixture` 所需边）；同步更新 `docs/arch/context-map.md`、`docs/arch/lock-and-cursor-map.md`、`docs/arch/active-write-paths.yaml` 锚点。
4. **彻底删除上述 26 个旧 `api.Store` 方法、6 个旧 `internal/api/*cross_space*.go`（及 `record_create_cross_space_view.go`）文件以及已迁出的 `*store.Store` 跨空间写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与正在跑 CI 的 Codex #1 `importexport` PR #20 及 Antigravity `query/panorama` PR #21 / `query/workitem` 严格隔离）**：
   - 严禁修改 **Codex #1 (`importexport`)** 相关文件：`internal/store/record_import_*`、`internal/api/record_import.go`、`internal/domain/importexport/**`、`internal/api/importexport/**`、`cmd/ones/workflow_jobs.go` 中的 `RunNextRecordImport` 相关行；
   - 严禁修改 **Antigravity Batch 3** 相关文件：`internal/store/record_query*`、`internal/store/cross_project_record_*`、`internal/store/record_export*`、`internal/store/panorama_*`、`internal/api/record_query.go`、`internal/api/cross_project_record_query.go`、`internal/api/panorama_*`、`internal/query/**`、`internal/api/workitemquery/**`、`internal/api/panorama/**`；
   - 严禁修改 `0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库；
   - 若既有其他域的 `*_test.go` 直接调用已被删除的 26 个旧 `crossspace` `Store` 方法，**允许仅将其测试夹具调用改接 `crossspacefixture`**（保留原断言且不改其他域生产代码）；
   - 若提交 PR 前 PR #20（`importexport`）或 Antigravity Batch 3 PR 已合入 `master`，请先将 3 笔提交干净 rebase 到最新 `origin/master` 并复跑门禁。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/crossspace`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='CrossSpace'`
4. **不要在本地跑 `make test-all`**；3 步全部本地通过后推分支 `refactor/domain-crossspace` 创建**正式 PR（不要 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/crossspace`、`internal/api/crossspace`、`internal/crossspacekit`、`internal/testworld/crossspacefixture` 的文件清单，以及已删除的 26 个旧 `api.Store` 方法和 6 个旧 API 文件确认；
3. 双向过渡接缝清单（`WithCrossSpaceHooks` 注入覆盖 `events.go` / `record_review_issue_gates.go` / `project_definition.go` / `records.go` + L5 目标工作项写回 `Collaborators`）以及 `internal/store` 对 9 张 `crossspace` 独占表生产写路径为零的确认；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex #2 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-crossspace.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `0d8e6f0`），直接按 `C:\Users\99463\.codex\worktrees\aster-wave-b-crossspace\aster-server` 新建独立 worktree 和分支 `refactor/domain-crossspace`，按顺序分 3 笔提交完成 `crossspace` 域全量垂直拆包（L2 `internal/crossspacekit` 与关系/三类同步配置/字段绑定域 → 记录级关联/候选/挂接、同步生产器、全量写路径切入 `WithCrossSpaceHooks` 与 `RunNextCrossSpaceSync` Worker 切换 + `crossspacefixture` → `internal/api/crossspace` 挂载、改接 `record_related_view_attach.go` 跨空间分支并彻底删除 26 个旧 `api.Store` 方法及 6 个旧 API 文件），每步跑通本地门禁、`gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
