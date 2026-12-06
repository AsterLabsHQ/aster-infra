# Codex 总目标：Wave B-2 第一棒 — `openplatform` 域全量垂直拆包（`C-B1` 首切片）

本轮由 Codex 独立完成 **`openplatform` 限界上下文**从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个干净 PR**（不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B1` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `openplatform` 上下文边界与 L1–L5 依赖方向 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `openplatform` 的 8 张独占写表登记 |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\docs\arch\active-write-paths.yaml` | 活跃写路径迁移登记格式（G-B2 已确立） |
| `D:\Workspace\aster\aster-server\internal\domain\planning\holiday_calendar.go` | **G-B2 域层样板**（使用 `platform/db`、`platform/errs`、`platform/clock`、`platform/id`） |
| `D:\Workspace\aster\aster-server\internal\api\planning\holiday_calendar.go` | **G-B2 API 窄接口样板**（消费 `authz.Subject`，挂载至 `internal/api/server.go`） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 包分层分类规则与 `sameLayerEdges` 登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含以下 4 个基线提交：
   - `abad59f`（PR #6：通知并发锁序 + 统一幂等收据）
   - `723a49c`（PR #7：`G-B1` `internal/platform` 五子包与按角色配置）
   - `ae2aa8d`（PR #8：`G-B2` 区域节假日首个示范切片）
   - `653b1ef`（PR #9：Docker 冒烟 PG TCP 就绪修复）
   若缺失任一提交，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 复用独立工作树 `D:\Workspace\aster\aster-server-codex`（先确认工作区完全干净无未提交改动）：
   ```powershell
   git -C D:\Workspace\aster\aster-server-codex fetch --prune origin
   git -C D:\Workspace\aster\aster-server-codex checkout -B refactor/domain-openplatform origin/master
   ```
   若该 worktree 不存在则从 `D:\Workspace\aster\aster-server` 执行 `git worktree add ..\aster-server-codex -b refactor/domain-openplatform origin/master`。
   **所有开发与测试只在 `D:\Workspace\aster\aster-server-codex` 中进行**，不要改动 `D:\Workspace\aster\aster-server`。

---

## 三、域边界、独占表与跨边界接缝（已按 `653b1ef` 源码实查）

### 3.1 `openplatform` 独占写表（8 张，`table-ownership.yaml`）
- `applications`
- `application_installations`
- `application_access_tokens`
- `application_project_grants`
- `application_management_audit`
- `event_subscriptions`
- `event_webhook_deliveries`
- `event_webhook_dispatch_progress`

### 3.2 待迁出源码锚点与 21 个待删除 `api.Store` 方法
- **Store 侧锚点（11 个生产文件）**：
  - 应用与授权：`application_management.go`、`application_credentials.go`、`application_grants.go`、`application_project_access.go`
  - 事件订阅：`event_subscriptions.go`、`event_subscription_catalog.go`、`event_subscription_cursor.go`、`event_subscription_feed.go`
  - Webhook 投递：`webhook_deliveries.go`、`webhook_delivery_enqueue.go`、`webhook_delivery_worker.go`
- **API 侧锚点（3 个生产文件）**：`internal/api/applications.go`、`internal/api/application_oauth.go`、`internal/api/event_subscriptions.go`
- **Worker 入口**：`cmd/ones/webhook_worker.go`、`cmd/ones/main.go`
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 21 个方法（零转发壳子）**：
  1. `Applications`、`CreateApplication`
  2. `ApplicationInstallations`、`InstallApplication`、`RotateApplicationSecret`、`UninstallApplication`
  3. `ApplicationProjectGrants`、`SetApplicationProjectGrant`、`RemoveApplicationProjectGrant`
  4. `ApplicationIdentity`、`IssueApplicationToken`、`ResolveApplicationToken`
  5. `EventSubscriptions`、`CreateEventSubscription`、`DeleteEventSubscription`
  6. `EventSubscriptionEvents`、`EventSubscriptionCheckpoint`
  7. `PrepareWebhookVerification`、`ActivateVerifiedWebhook`
  8. `WebhookDeliveries`、`ReplayWebhookDelivery`

### 3.3 过渡期零反向依赖接缝规则（`archguard` 铁律）
`internal/archguard/packages.go` 强制禁止 `internal/store` 导入 L3 `internal/domain/openplatform`，且禁止 `internal/domain/openplatform` 导入 `internal/store`。处理 4 处既有跨界引用时严格遵循以下规则：
1. **Webhook 共享结果与退避辅助（`WebhookDeliveryResult`、`WebhookLeaseDuration`、`webhookOutcome`）**：目前被 `notification_channel_delivery.go` 与 `notification_channel_sender.go` 复用。将无 DB 依赖的纯协议/退避类型与函数上提至 L1 **`internal/webhook`**（`archguard` 已允许 `internal/store` 与 `internal/domain/openplatform` 共同导入 `internal/webhook`）。
2. **其他旧域只读使用的应用权限辅助**：`application_project_access.go` 中的 `applicationOperationForbidden`、`applicationProjectRevision`、`applicationProjects`、`applicationProjectViewVisibilitySQL`，以及 `appInstallationAccess`、`customerOutboxPayloadSQL`、`subscriptionEventTypes` 仍被尚未拆包的旧 `internal/store` 文件读取。这些**只读辅助/常量**可在 `internal/store` 保留最小只读定义（或将纯 SQL/错误辅助下沉至 L1/L2），**绝不能保留任何对 `openplatform` 8 张独占表的写路径或旧公开方法在 `internal/store` 中**。
3. **测试与 `SeedDemo` 辅助**：如 `ensureFixtureTenantAdmin` 等迁移/种子钩子，参照 G-B2 在 `internal/store/migrate.go` 中引入的 `store.MigrationHook` 与 L5 组合根注入模式处理，不破坏空库双加载和 `SeedDemo` 幂等性。
4. **若需由 `internal/store` 读 `openplatform` 状态**：一律通过 L5 组合根注入函数型接口（参照 `store.WithRegionalHolidays`），禁止违规导入。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-openplatform`，3 笔清晰提交）

### 步骤 1：抽出 `internal/domain/openplatform`（应用、安装、OAuth 令牌、项目授权与管理审计）
1. 新建 `internal/domain/openplatform`（L3 `SQLOwned, owner: "openplatform"`），使用 `internal/platform/{db,errs,clock,id}` 与 `internal/authz`，实现应用创建/列表、安装/轮换密钥/卸载、应用项目授权增删查、OAuth 令牌签发与解析（`IssueApplicationToken` / `ResolveApplicationToken` / `ApplicationIdentity`）及 `application_management_audit` 写入。
2. 所有 SQL 必须严格符合 `architecture-guard.md` M5 静态可检契约（不得出现不可解析动态表名或语句）。
3. 迁移/补齐对应的单元与 PostgreSQL 17 集成测试至 `internal/domain/openplatform`，确保授权代际撤销、停用成员、密钥轮换与不干扰语义 100% 等价。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/openplatform`（事件订阅、游标补拉、Webhook 校验/入队/投递/重放/归档）与 Worker 切换
1. 将共享的 Webhook 投递结果与退避纯逻辑迁入 L1 `internal/webhook`（同步更新 `notification_channel_*` 引用）。
2. 在 `internal/domain/openplatform` 实现订阅生命周期、加密游标补拉（`EventSubscriptionEvents` / `EventSubscriptionCheckpoint`）、Webhook 校验激活、投递列表/重放、以及后台 Worker 方法（`EnqueueWebhookDeliveries` / `DeliverNextWebhook` / `ArchiveWebhookDeliveries`），复用 `internal/authzsql` 保障客户侧事件披露与撤权不干扰等价。
3. 切换 `cmd/ones/webhook_worker.go` 与 `cmd/ones/main.go` 组装入口，将对应测试迁入 `internal/domain/openplatform`（覆盖游标绑定、撤权截断、重放租约与归档）。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/openplatform`、挂载组合根并彻底删除旧 `store` / `api.Store` 方法
1. 参照 `internal/api/planning/holiday_calendar.go`，新建 `internal/api/openplatform`（L5 `SQLForbidden`），定义窄接口并直接消费 `authz.Subject` / `platform/errs`。
2. 在 `internal/api/server.go` 和 `internal/api/authorization_http_routes.go` 挂载 `openplatform` 路由与认证解析，确保 `TestOpenAPIMatchesRegisteredRoutes`、`TestGeneratedPermissionDocumentMatchesCatalog`、`TestAuthorizationProcessCatalogMatchesCommands` 等全部契约测试原样通过（OpenAPI 零漂移）。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 中登记 `{"internal/api", "internal/api/openplatform"}`；若有活跃维护/动态写路径迁移，同步更新 `docs/arch/active-write-paths.yaml`。
4. **删除上述全部 21 个旧 `api.Store` 方法、旧 `internal/api/{applications,application_oauth,event_subscriptions}.go` 以及已迁出的 `*store.Store` 写路径和旧方法，严禁保留转发壳子**；同步切换 `internal/bench` 与 API 集成测试调用方。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与 Antigravity 的 Wave B-2 并行隔离）**：
   - 严禁修改：`internal/platform/telemetry/**`、`internal/query/**`、`internal/store/views.go`、`internal/store/record_tree_query*`、`internal/store/project_view*`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库。
   - 若因 Antigravity 先合入 `G-B3` / `G-B4` 导致 `cmd/ones/main.go`、`internal/api/server.go`、`internal/archguard/packages.go` 出现小幅注册冲突，提 PR 前基于最新 `origin/master` 干净 rebase 并重跑门禁即可。
2. **冻结红线**：严禁新增产品功能、严禁新增跨领域数据库触发器、严禁给 `api.Store` 新增方法、严禁出现个人邮箱（Git 提交统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`）。
3. **每步本地硬门禁**（在 `D:\Workspace\aster\aster-server-codex` 执行）：
   - `make fmt-check`
   - `make vet`
   - `make lint`
   - `make check-contracts`
   - `make check-arch`（确认 `internal/domain/openplatform` 与 `internal/api/openplatform` 零导入 `internal/store` 且零越界写表）
   - `make test-unit`
   - 针对改动包的 PG 17 集成测试（`make test-pkg PKG=./internal/domain/openplatform`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='Application|Subscription|Webhook|NotificationChannel'`）
4. **不要在本地跑 `make test-all`**（避免与 Antigravity 并行跑本地 PG 抢内存）；全部 3 步通过本地门禁后推分支 `refactor/domain-openplatform` 开 PR，由 GitHub Actions 的 **`CI Gate (Required Status Check)`**、**`Security & Supply Chain`**、**`Container Build & Smoke`** 完成全量 PG 17 验收，全部跑绿后保持 PR 打开、**不要自行合并 `master`**。

---

## 六、交付要求

PR 的全部 GitHub Actions 检查跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/openplatform`、`internal/api/openplatform`、`internal/webhook` 的文件清单，以及已删除的 21 个旧 `api.Store` 方法和旧文件确认；
3. 过渡期保留在 `internal/store` 中的最小只读辅助清单（确认零 `openplatform` 写路径残留）；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-cb1.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `653b1ef`），在独立 worktree `D:\Workspace\aster\aster-server-codex` 基于最新 `origin/master` 切出分支 `refactor/domain-openplatform`，按顺序分 3 笔提交完成 `openplatform` 域全量垂直拆包（应用/安装/令牌/授权域 → 事件订阅/Webhook 投递域与 Worker → `internal/api/openplatform` 挂载与彻底删除 21 个旧 `api.Store` 方法及旧写路径），每步跑通本地门禁与相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 开 PR 并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
