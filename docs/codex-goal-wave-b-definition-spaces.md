# Codex #1 总目标：Wave B-2 第七域 — `definition` 域第一切片（空间生命周期与治理，`C-B2`）

本轮由 **Codex #1** 在独立工作树中完成 **`definition` 限界上下文的第一切片（空间与治理）**（空间生命周期与回收站、空间设置与成员、空间访问审批策略与申请、空间部门授权、空间用户组与权限组引用统计、空间/项目业务线与节点授权、空间审计与空间发件箱）从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个正式 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

`definition` 域总计 34 张表，拆分为 2 个有序切片推进：本轮第一切片拿下全部 **13 张 `space*` 独占表与 35 个空间/业务线 `api.Store` 方法**；后续第二切片在此基础上承接剩余 21 张项目定义/草稿/发布/模板/类型复用表。源码实查确认本切片与正在跑 CI 的 **PR #20（`importexport`）**、**PR #22（`query/workitem`）**、**PR #23（`crossspace`）** 物理文件**零业务重叠**。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B2` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `definition` 上下文边界与 L1–L5 依赖方向 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `definition` 的 34 张表登记（本切片独占其中 13 张 `space*` 表）与 2 个 Tier C 空间审批通知触发器登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 空间回收站、访问申请审批、部门授权/业务线修订与用户组锁序（含 `FOR UPDATE OF g NOWAIT`） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\identity` | **PR #16 域包与 `internal/identitycontract` 样板**（`CreateSpaceUserGroup` / `UpdateSpaceUserGroup` 可直接经 L5 复用 `domain/identity`） |
| `D:\Workspace\aster\aster-server\internal\domain\notification` | **PR #17 事务内写入器（`WithNotificationWriter`）反向注入与 `notification_composition.go` 样板** |
| `D:\Workspace\aster\aster-server\internal\eventkit` | L2 `SQLOwned (owner: "eventkit")` 发件箱包（本轮补 `AppendSpaceEventOutbox` 承接 `space_event_outbox` 写入） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与同层白名单登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `a93e910`（PR #21 `query/panorama` 与 PR #19 `automation` 合入后的主干）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 直接按 Codex 工作树目录约定新建独立工作树与分支（**不要复用其他 worktree**）：
   ```powershell
   git -C D:\Workspace\aster\aster-server worktree add C:\Users\99463\.codex\worktrees\aster-wave-b-definition-spaces\aster-server -b refactor/domain-definition-spaces origin/master
   ```
   若该目录已存在，先确认其干净且基于最新 `origin/master`，否则停下来问用户。
   **所有开发与测试只在 `C:\Users\99463\.codex\worktrees\aster-wave-b-definition-spaces\aster-server` 中进行**，绝不改动 `D:\Workspace\aster\aster-server` 或其他 worktree。

---

## 三、域边界、独占表与跨边界接缝（已按 `a93e910` 源码实查）

### 3.1 本切片独占写表（13 张 `definition` 归属 `space*` 表，`table-ownership.yaml`）
1. `spaces`
2. `space_members`
3. `space_audit_events`
4. `space_access_policies`
5. `space_access_policy_approvers`
6. `space_access_requests`
7. `space_access_request_recipients`
8. `space_department_grants`
9. `space_department_grant_revisions`
10. `space_business_lines`
11. `space_business_line_directories`
12. `space_business_line_node_grants`
13. `space_business_line_node_grant_revisions`

实查已确认：除本切片所属的 `space*.go` 与 `business_line_node_grants.go` 外，全仓其余 `internal/store` 生产文件对上述 13 张表的直接 SQL 写入为 **0**；唯一越表写入仅 `space_audit.go:268` 的 `INSERT INTO space_event_outbox`（归 `eventkit`）。

### 3.2 待迁出源码锚点与 35 个待删除 `api.Store` 方法
- **Store 侧锚点**：
  - 空间核心、设置、回收站与依赖检查：`spaces.go`、`space_settings.go`、`space_recycle_bin.go`、`space_recycle_dependencies.go`
  - 空间访问策略与审批申请：`space_access_policy.go`、`space_access_requests.go`、`space_access_request_detail.go`、`space_access_request_query.go`
  - 空间部门授权、用户组与权限组引用/部门搜索：`space_department_grants.go`、`space_user_groups.go`、`permission_group_usage.go`、`permission_group_historical_usage.go`、以及 `tenant_permission_groups.go` 中的 `SpacePermissionGroups`、`organization_directory.go` 中的 `SearchSpacePermissionGroupDepartments`
  - 空间/项目业务线与节点授权：`space_business_lines.go`、`business_line_node_grants.go`（`record_create_business_line.go`、`project_business_line_form.go` 暂留 `store` 留待 `workitem` / 第二切片；`record_query_business_lines.go` 归 Antigravity PR #22 禁区！）
  - 空间审计：`space_audit.go`、`space_audit_projection.go`
- **API 侧锚点**：
  - 待删除的 **10 个旧 API 文件**：`internal/api/spaces.go`、`internal/api/space_settings.go`、`internal/api/space_recycle_bin.go`、`internal/api/space_access.go`、`internal/api/space_department_grants.go`、`internal/api/space_user_groups.go`、`internal/api/space_permission_group_usage.go`、`internal/api/space_organization_department_search.go`、`internal/api/business_lines.go`、`internal/api/business_line_node_grants.go`；
  - 共享文件拆离：`internal/api/scoped_permission_groups.go` 迁出 `spacePermissionGroups` 至 `internal/api/definition`，保留 `projectPermissionGroups` 留待第二切片。
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 35 个方法（零转发壳子）**：
  - **空间基础与成员（6）**：`Spaces`、`CreateSpace`、`SpaceMembers`、`SpaceMemberCandidates`、`SetSpaceMember`、`RemoveSpaceMember`
  - **空间设置与回收站（6）**：`SpaceSettings`、`UpdateSpaceSettings`、`SpaceLifecycle`、`SpaceRecycleBin`、`DeleteSpace`、`RestoreSpaceFromRecycleBin`
  - **空间访问策略与审批申请（6）**：`SpaceAccessPolicy`、`ReplaceSpaceAccessPolicy`、`SpaceAccessRequests`、`SpaceAccessRequestDetail`、`SubmitSpaceAccessRequest`、`DecideSpaceAccessRequest`
  - **空间部门授权（2）**：`SpaceDepartmentGrants`、`ReplaceSpaceDepartmentGrants`
  - **空间用户组、权限组列表/引用与部门搜索（8）**：`SpacePermissionGroups`、`SpacePermissionGroupUsage`、`SpacePermissionGroupHistoricalUsage`、`SearchSpacePermissionGroupDepartments`、`SpaceUserGroups`、`SpaceUserGroup`、`CreateSpaceUserGroup`、`UpdateSpaceUserGroup`
  - **空间/项目业务线与节点授权（5）**：`SpaceBusinessLines`、`ReplaceSpaceBusinessLines`、`ProjectBusinessLines`、`SpaceBusinessLineNodeGrants`、`ReplaceSpaceBusinessLineNodeGrants`
  - **空间审计（2）**：`SpaceAudit`、`SpaceAuditEvent`

### 3.3 跨边界接缝规则（`archguard` 铁律与零写残留）
1. `internal/domain/definition`（L3 `SQLOwned, owner: "definition"`）与 `internal/api/definition`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/definition`。
2. **`space_event_outbox` 写入收口至 L2 `internal/eventkit`**：
   - 实查确认 `space_audit.go:268` 执行 `INSERT INTO space_event_outbox`，该表归属 `eventkit`。
   - 在 `internal/eventkit/outbox.go`（L2 `SQLOwned, owner: "eventkit"`）新增 `AppendSpaceEventOutbox(ctx, tx, ...)`，由 `internal/domain/definition` 在同一 `*sql.Tx` 中先写 `space_audit_events`（`definition` 表）再调 `eventkit.AppendSpaceEventOutbox`（`eventkit` 表），100% 符合 `archguard` 表写归属。
3. **新建 L2 零 SQL 共享契约包 `internal/definitionkit`（在 `archguard/packages.go` 按 L2 `SQLForbidden` 登记）**：
   - 定义 `SpaceAuditWriter` / `AppendSpaceEventTx` 契约，供尚未拆出的 `internal/store` 调用方（`metric_boards.go`、`metric_board_charts.go`、`panorama_views.go`、`panorama_metric_charts.go`、`project_recycle_bin.go`、`project_template_import.go`、`project_template_lifecycle.go`、`project_template_recycle_bin.go`）通过 `store.WithSpaceAuditWriter(...)` 反向注入，复用调用方 `*sql.Tx`；
   - 同步将 `internal/api/notification_composition.go:15` 的 `AppendAudit` 切到 `domain/definition` 的空间事件写入器（彻底清除 `internal/store` 中对 `space_audit_events` 与 `space_event_outbox` 的生产 SQL 写入）；
   - 将被 `project_configuration_audit*.go` 复用的纯查询/投影辅助（`SpaceAuditQuery`、`normalizeSpaceAuditQuery`、`addSpaceAuditValue`、`addSpaceAuditEnum`、`projectSpaceAuditFields` 等）放进 `internal/definitionkit`，并在 `internal/store` 保留类型别名，不改动第二切片的业务语义。
4. **空间用户组直接经 L5 复用 `domain/identity`（零经过 `store`）**：
   - `CreateSpaceUserGroup` / `UpdateSpaceUserGroup` 直接定义消费 `internal/identitycontract` 的窄接口，由 L5 组合根（`cmd/ones/main.go`、`internal/api/definition_composition.go`、`internal/testworld/definitionfixture`）直接注入 `domain/identity`（原 `store.WithSpacePermissionGroupMutations` 若无其他调用方可同步清理！）。
5. **未拆域协作者与 Tier C 触发器保留**：
   - 空间回收站依赖校验（检查活跃项目、模板、跨空间关系等）与权限组引用统计（读取视图/看板/项目节点引用）属于只读查询，在 `internal/domain/definition` 中严守 M5 静态 SQL 只读读取即可（无需反向写）；
   - 2 个 Tier C 空间审批通知触发器（`produce_space_access_review_notifications`、`produce_space_access_result_notification`）留待 `C-B4` 统一迁回 Go，**本轮严禁修改 `0001_baseline.sql`**。
6. **测试夹具**：新增 **`internal/testworld/definitionfixture`** 并在 `internal/archguard/packages.go` 登记，供既有 `store_test` / `api_test` 调用。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-definition-spaces`，3 笔清晰提交）

### 步骤 1：补齐 L2 `eventkit` 空间发件箱 + L2 `definitionkit` + `internal/domain/definition` 空间核心与审批审计
1. 在 `internal/eventkit/outbox.go` 新增 `AppendSpaceEventOutbox`；新建 L2 `internal/definitionkit`（`SpaceAuditWriter` 契约与共享纯审计查询/投影辅助），在 `archguard/packages.go` 登记。
2. 新建 `internal/domain/definition`，使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/authzsql`、`internal/eventkit`、`internal/identitycontract`、`internal/definitionkit`，迁入空间基础与成员、设置、回收站与依赖检查、访问策略与审批申请、以及空间审计读写与 `AppendSpaceEventTx`（共 20 个方法）。
3. 严守 M5 静态可检 SQL 契约，迁移/补齐对应的单元与 PG 17 集成测试。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/definition` 部门授权、空间用户组/权限组引用、业务线与节点授权，并切换空间审计写入器
1. 迁入空间部门授权、空间用户组 CRUD（L5 直接注入 `domain/identity`）、空间权限组列表/引用统计/历史引用/部门搜索、空间与项目业务线目录以及业务线节点授权（剩余 15 个方法，完整保留 `FOR UPDATE OF g NOWAIT`、部门祖先闭包与血缘锁序语义）。
2. 通过 `store.WithSpaceAuditWriter(...)` 切换 `internal/store` 中的 `appendSpaceEvent` 遗留调用方，并切换 `internal/api/notification_composition.go` 的渠道审计回调；确认 `internal/store` 生产代码对全部 13 张 `space*` 表及 `space_event_outbox` 的 SQL 写路径清零。
3. 建立 `internal/testworld/definitionfixture`，迁移/跑通全部空间生命周期、回收站、成员、访问审批与通知触发器联动、部门授权、用户组、权限组引用、业务线、节点授权与空间审计集成测试。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/definition`、挂载组合根并彻底删除 35 个旧 `api.Store` 方法与 10 个旧 API 文件
1. 参照 `internal/api/identity` 与 `internal/api/automation`，新建 `internal/api/definition`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` 与 `platform/errs`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/api/definition_composition.go`、`internal/api/scoped_permission_groups.go`（仅拆出 `spacePermissionGroups`）、`cmd/ones/main.go`、`internal/bench/*` 挂载 `definition` 适配器并完成全部 L5 装配，确保 OpenAPI、全部注册路由顺序、权限目录、CLI 进程目录和错误契约测试零漂移全过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/definition` 的同层边（以及 `definitionkit`、`definitionfixture` 与所需边）；同步更新 `docs/arch/context-map.md`、`docs/arch/lock-and-cursor-map.md`、`docs/arch/active-write-paths.yaml` 锚点。
4. **彻底删除上述 35 个旧 `api.Store` 方法、10 个旧 `internal/api/*.go` 文件以及已迁出的 `*store.Store` 空间写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与正在跑 CI 的 PR #20 `importexport`、PR #22 `query/workitem`、PR #23 `crossspace` 严格隔离）**：
   - 严禁修改 **PR #20 (`importexport`)** 相关文件：`internal/store/record_import_*`、`internal/domain/importexport/**`、`internal/api/importexport/**`、`internal/importexportkit/**`、`cmd/ones/workflow_jobs.go`；
   - 严禁修改 **PR #22 (`query/workitem`)** 相关文件：`internal/store/record_query*`、`internal/store/cross_project_record_*`、`internal/store/record_export*`、`internal/api/record_query.go`、`internal/api/cross_project_record_query.go`、`internal/query/workitem/**`、`internal/api/workitemquery/**`；
   - 严禁修改 **PR #23 (`crossspace`)** 相关文件：`internal/store/*cross_space*`、`internal/api/*cross_space*`、`internal/domain/crossspace/**`、`internal/api/crossspace/**`、`internal/crossspacekit/**`；
   - 严禁修改 `0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库；
   - 若既有其他域的 `*_test.go` 直接调用已被删除的 35 个旧 `space*` / `business_line*` `Store` 方法，**允许仅将其测试夹具调用改接 `definitionfixture`**（保留原断言且不改其他域生产代码）；
   - 若提交 PR 前 PR #20 / PR #22 / PR #23 合入 `master`，请先将 3 笔提交干净 rebase 到最新 `origin/master` 并复跑门禁。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/definition`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='Space|BusinessLine|PermissionGroup'`
4. **不要在本地跑 `make test-all`**；3 步全部本地通过后推分支 `refactor/domain-definition-spaces` 创建**正式 PR（不要 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/definition`、`internal/api/definition`、`internal/definitionkit`、`internal/testworld/definitionfixture` 及 `internal/eventkit` 变更文件清单，以及已删除的 35 个旧 `api.Store` 方法和 10 个旧 API 文件确认；
3. 接缝清单（`eventkit.AppendSpaceEventOutbox`、`WithSpaceAuditWriter`、`notification_composition.go` 切换、以及 `CreateSpaceUserGroup`/`UpdateSpaceUserGroup` 直连 `domain/identity`）与 `internal/store` 对 13 张 `space*` 表及 `space_event_outbox` 生产写路径为零的确认；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex #1 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-definition-spaces.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `a93e910`），直接按 `C:\Users\99463\.codex\worktrees\aster-wave-b-definition-spaces\aster-server` 新建独立 worktree 和分支 `refactor/domain-definition-spaces`，按顺序分 3 笔提交完成 `definition` 域第一切片（空间生命周期与治理）全量垂直拆包（L2 `eventkit.AppendSpaceEventOutbox` + L2 `internal/definitionkit` + 空间基础/成员/设置/回收站/访问审批/空间审计 → 部门授权/空间用户组直连 `domain/identity`/权限组引用与部门搜索/业务线与节点授权 + `WithSpaceAuditWriter` 切换 + `definitionfixture` → `internal/api/definition` 挂载并彻底删除 35 个旧 `api.Store` 方法与 10 个旧 API 文件），每步跑通本地门禁、`gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
