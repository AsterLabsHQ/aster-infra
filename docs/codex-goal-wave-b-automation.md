# Codex #2 总目标：Wave B-2 第四域 — `automation` 域全量垂直拆包（`C-B1` 第四域）

本轮由 **Codex #2** 在独立工作树中完成 **`automation` 限界上下文**（自动化规则配置、模板激活、集合预览/批处理、事件/截止日期/循环日期/停留时长/度量摘要 6 条 Worker 队列）从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个正式 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

本任务在 `notification`（PR #17，`eb70bdb`）合入后启动，可直接复用已落地的 L2 `internal/notificationkit` 与 L2 `internal/eventkit`，与正在并行的 **Codex #1（`identity` 域 PR #16 变基）** 及 **Antigravity（`perf/search-dense-400ms`）** 物理文件零重叠。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B1` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `automation` 上下文边界与 L1–L5 依赖方向 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `automation` 的 11 张独占写表登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 自动化事件/日期/度量任务锁序（`FOR UPDATE OF p SKIP LOCKED`、规则发布水位、防环因果链） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\notification` | **PR #17 域包 + 协作者注入样板**（重点看 `inbox_collaborators.go`、`service.go` 与 `internal/api/notification_composition.go`） |
| `D:\Workspace\aster\aster-server\internal\notificationkit` | L2 共享通知写入契约（`automation` 可直接导入复用） |
| `D:\Workspace\aster\aster-server\internal\eventkit` | L2 共享事件目录与发件箱契约（`automation` 可直接导入复用） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与 `sameLayerEdges` 登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `eb70bdb`（PR #17 `notification` 域拆包合入后的主干）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 直接按 Codex 工作树目录约定新建独立工作树与分支（**不要复用其他 worktree**）：
   ```powershell
   git -C D:\Workspace\aster\aster-server worktree add C:\Users\99463\.codex\worktrees\aster-wave-b-automation\aster-server -b refactor/domain-automation origin/master
   ```
   若该目录已存在，先确认其干净且基于最新 `origin/master`，否则停下来问用户。
   **所有开发与测试只在 `C:\Users\99463\.codex\worktrees\aster-wave-b-automation\aster-server` 中进行**，绝不改动 `D:\Workspace\aster\aster-server` 或其他 worktree。

---

## 三、域边界、独占表与跨边界接缝（已按 `eb70bdb` 源码实查）

### 3.1 `automation` 独占写表（11 张，`table-ownership.yaml`）
- `automation_rules`
- `automation_rule_revisions`
- `automation_rule_progress`
- `automation_runs`
- `automation_template_activations`
- `automation_collection_batches`
- `automation_deadline_occurrences`
- `automation_deadline_series`
- `automation_dwell_occurrences`
- `automation_record_date_values`（目前由 Tier C DB 触发器维护，留待 `C-B4` 迁回）
- `automation_record_node_dates`（目前由 Tier C DB 触发器维护，留待 `C-B4` 迁回）

实查已确认：现有 26 个 `automation*.go` 文件自身执行的 SQL 写入全部落在上述 `automation` 归属表内（非本域动作均通过领域命令执行）。

### 3.2 待迁出源码锚点与 13 个待删除 `api.Store` 方法
- **Store 侧锚点（26 个生产文件）**：
  - 模型、配置、删除、模板与预览：`automation_model.go`、`automation_configuration.go`、`automation_rule_deletion.go`、`automation_template_model.go`、`automation_template_activation.go`、`automation_cause.go`、`automation_status_transition_model.go`、`automation_status_transition.go`
  - 集合规则与预览：`automation_collection.go`、`automation_collection_configuration.go`、`automation_collection_filters.go`、`automation_collection_filter_query.go`、`automation_collection_projection.go`
  - 执行、通知、动作与 6 条 Worker 队列：`automation_execution.go`、`automation_record_actions.go`、`automation_notification.go`、`automation_notification_node.go`、`automation_notification_write.go`、`automation_channel_receipts.go`、`automation_runs.go`、`automation_worker.go`、`automation_deadline.go`、`automation_deadline_nodes.go`、`automation_recurring_deadline.go`、`automation_dwell.go`、`automation_metric_digest_scheduler.go`
- **API 侧锚点（3 个生产文件）**：
  - `internal/api/automation.go`、`internal/api/automation_collection_validation.go`、`internal/api/automation_template_activation.go`
- **Worker 与启动入口**：
  - `cmd/ones/automation_worker.go`（6 条队列：`RunNextAutomation`、`RunNextDeadlineAutomation`、`RunNextRecurringDeadlineAutomation`、`RunNextDwellAutomation`、`RunNextAutomationCollection`、`RunNextMetricDigestAutomation`）与 `cmd/ones/main.go`
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 13 个方法（零转发壳子）**：
  1. `ListProjectAutomationTemplates`
  2. `ListProjectAutomationExecutors`
  3. `ActivateProjectAutomationTemplate`
  4. `ListAutomationRules`
  5. `GetAutomationRule`
  6. `GetAutomationRuleRevision`
  7. `PutAutomationRule`
  8. `DeleteAutomationRule`
  9. `PauseAutomationRule`
  10. `PreviewAutomationRule`
  11. `ListAutomationRuns`
  12. `PreviewAutomationCollection`
  13. `ListAutomationCollectionBatches`

### 3.3 过渡期零反向依赖接缝规则（`archguard` 铁律）
1. `internal/domain/automation`（L3 `SQLOwned, owner: "automation"`）与 `internal/api/automation`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/automation`。
2. **复用 PR #17 的 L2 `internal/notificationkit`**：
   - `internal/domain/automation` 直接消费 `notificationkit.Writer`（L5 组合根注入 `domain/notification` 实现）执行站内通知写入、渠道入队与删规则时的渠道投递取消，禁止直接写 `notification` 表。
3. **因果防环上下文与配置模板纯契约（`automationCause`、`automationExecution`、`AutomationTemplate`）**：
   - 既有 `internal/store` 的 `application_project_access.go`、`cross_project_*`、`cross_space_*`、`events.go` 读取 `automationCause` 与 `automationExecutionForActor` 做权限收窄与防环；`configuration.go` / `config_model.go` 持久化并校验 `ProjectConfig.AutomationTemplates`。
   - 参照 PR #17 的 **`internal/notificationkit`**（L2 `SQLForbidden`），可抽取轻量零 SQL 的 L2 契约包（如 `internal/automationkit`，或在 `internal/eventkit` 放因果键），承载纯值类型、context 键与纯模板结构校验，在 `internal/archguard/packages.go` 中按 L2 `SQLForbidden` 登记，让 `internal/domain/automation` 与过渡期 `internal/store` 共享同一套上下文键和模板模型、零重复定义。
4. **跨未拆域动作协作者（工作项写回、状态流转、度量摘要渲染、项目定义读取）**：
   - 参照 PR #17 的 `internal/domain/notification/inbox_collaborators.go` 与 `internal/api/notification_composition.go`，由 `internal/domain/automation` 定义窄事务内协作者接口（如 `Collaborators`：在调用方 `*sql.Tx` 内委派更新工作项、状态流转、加载项目配置/定义与渲染度量摘要），由 L5 组合根（`cmd/ones`、`internal/api/automation_composition.go`、`internal/testworld/automationfixture`）接入 `*store.Store`；待后续 `workitem`/`definition`/`query/metrics` 拆完后直接切换实现。
5. **测试夹具**：新增 **`internal/testworld/automationfixture`** 供既有 `store_test` 集成测试调用 `automation` 域。
6. **Tier C 触发器保留不动**：4 个自动化相关 DB 触发器（`records_sync_automation_date_values`、`record_plan_revisions_sync_automation_node_dates`、`records_sync_status_dwell_clock`、`record_node_attempts_sync_dwell_clock`）留待 `C-B4` 统一迁回，本轮严禁修改 `0001_baseline.sql`。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-automation`，3 笔清晰提交）

### 步骤 1：抽取 L2 共享契约（因果防环与模板模型）+ `internal/domain/automation`（规则配置、模板激活、预览、删除、暂停与运行列表）
1. 建立 L2 纯契约（因果防环上下文键、执行上下文与模板结构校验），在 `archguard` 登记并切换 `internal/store` 中的因果/模板引用。
2. 新建 `internal/domain/automation`，使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/authzsql`、`internal/notificationkit`、`internal/eventkit`，迁入全部 13 个管理/预览/列表方法（含规则删停时的 `notificationkit.Writer` 取消渠道投递与版本校验）。
3. 严守 M5 静态可检 SQL 契约，迁移/补齐对应的单元与 PG 17 集成测试。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/automation`（6 条 Worker 队列、集合批处理、动作/通知/摘要调度）与 CLI Worker 切换
1. 将事件触发、截止日期、循环日期、状态停留、集合批处理、度量摘要 6 条 Worker 执行引擎完整迁入 `internal/domain/automation`，严格保持 `lock-and-cursor-map.md` 的 `FOR UPDATE OF p SKIP LOCKED`、锁后重选首个事件、活安装/发布者实时复核、运行去重收据、保存点与防环因果语义 100% 等价。
2. 通过窄协作者接口委派工作项写入/状态流转/度量摘要渲染，通过 `notificationkit.Writer` 写入站内与渠道通知；切换 `cmd/ones/automation_worker.go` 与 `cmd/ones/main.go`。
3. 建立 `internal/testworld/automationfixture`，迁移/跑通全部事件、日期、循环日期、停留、集合、度量摘要、防环与撤权集成测试。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/automation`、挂载组合根并彻底删除 13 个旧 `api.Store` 方法
1. 参照 `internal/api/notification` 与 `internal/api/openplatform`，新建 `internal/api/automation`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` 与 `platform/errs`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`cmd/ones/main.go`、`internal/bench/*` 挂载 `automation` 适配器并完成全部 L5 协作者装配，确保 OpenAPI、路由、权限目录、CLI 进程目录和错误契约测试零漂移全过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/automation` 的同层边（以及 L2 契约包与 `automationfixture` 所需边）；如有维护写路径迁移同步更新 `docs/arch/active-write-paths.yaml`。
4. **彻底删除上述 13 个旧 `api.Store` 方法、旧的 3 个 `internal/api/automation*.go` 文件以及已迁出的 `*store.Store` 写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与正在收口的 Codex #1 `identity` 及 Antigravity `perf/search-dense-400ms` 严格隔离）**：
   - 严禁修改 **Codex #1 (`identity`)** 文件：`member_access_tokens*`、`member_oidc_*`、`member_sessions*`、`password_logins*`、`platform_admin*`、`tenant_profile*`、`tenant_directory*`、`organization_*`、`tenant_permission_groups*`、`internal/domain/identity/**`、`internal/api/identity/**`；
   - 严禁修改 **Antigravity (`G-B5`)** 文件：`internal/query/search/**`、`internal/api/search/**`；
   - 严禁修改 `0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库；
   - 若既有其他域的 `*_test.go` 直接调用已被删除的 `automation` 旧 `Store` 方法，**允许仅将其测试夹具调用改接 `automationfixture`**（保留原断言且不改其他域生产代码）。
   - 若提交 PR 前 `identity`（PR #16）或 `perf/search-dense-400ms` 已合入 `master`，请先将 3 笔提交干净 rebase 到最新 `origin/master` 并复跑门禁。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/automation`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='Automation'`
4. **不要在本地跑 `make test-all`**；3 步全部本地通过后推分支 `refactor/domain-automation` 创建**正式 PR（不要 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/automation`、`internal/api/automation`、`internal/testworld/automationfixture` 及新增 L2 契约包的文件清单，以及已删除的 13 个旧 `api.Store` 方法和 3 个旧 API 文件确认；
3. L5 协作者注入清单与 `internal/store` 零 `automation` 生产写路径残留确认；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex #2 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-automation.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `eb70bdb`），直接按 `C:\Users\99463\.codex\worktrees\aster-wave-b-automation\aster-server` 新建独立 worktree 和分支 `refactor/domain-automation`，按顺序分 3 笔提交完成 `automation` 域全量垂直拆包（L2 因果与模板契约 + 规则/模板/预览/删停管理域 → 6 条 Worker 队列与 L5 协作者/`notificationkit` 注入 + CLI 切换 → `internal/api/automation` 挂载与彻底删除 13 个旧 `api.Store` 方法及 3 个旧 API 文件），每步跑通本地门禁、`gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
