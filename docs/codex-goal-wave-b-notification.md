# Codex #2 总目标：Wave B-2 并行棒 — `notification` 域全量垂直拆包（`C-B1` 第三域）

本轮由 **Codex #2** 在独立工作树中完成 **`notification` 限界上下文**（成员站内收件箱 + 空间/项目通知渠道与投递 Worker）从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个正式 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

本任务与正在并行的 **Codex #1（`identity` 域）**、**Antigravity 轨道 1（`query/search` + `G-B5`）**、**Antigravity 轨道 2（`query/schedule`）** 物理文件零重叠。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B1` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `notification` 上下文边界与 L1–L5 依赖方向 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `notification` 的 10 张独占写表登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | **未读通知归并、项目+收件人事务 advisory lock、单条/批量标读与通知渠道锁序**（PR #6 已确立，严禁破坏） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\openplatform` | **C-B1 域包与 Worker 样板**（PR #12 已确立） |
| `D:\Workspace\aster\aster-server\internal\api\openplatform` | **C-B1 API 窄接口样板**（L5 `SQLForbidden`） |
| `D:\Workspace\aster\aster-server\internal\webhook\delivery_policy.go` | L1 共享 Webhook 投递结果与退避策略（PR #12 已提取，供通知渠道复用） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与 `sameLayerEdges` 登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `f706331`（已含 PR #6 通知并发锁、PR #7 `platform`、PR #8 `planning`、PR #10 OTel、PR #11 `query/views`、PR #12 `openplatform`）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. **新建独立的 Codex #2 工作树与分支**（绝对不要复用 Codex #1 的 `aster-server-codex`！）：
   ```powershell
   git -C D:\Workspace\aster\aster-server worktree add D:\Workspace\aster\aster-server-codex-notification -b refactor/domain-notification origin/master
   ```
   若该目录已存在，先确认其干净且基于最新 `origin/master`，否则停下来问用户。
   **所有开发与测试只在 `D:\Workspace\aster\aster-server-codex-notification` 中进行**，绝不改动 `D:\Workspace\aster\aster-server` 或其他 worktree。

---

## 三、域边界、独占表与跨边界接缝（已按 `f706331` 源码实查）

### 3.1 `notification` 独占写表（10 张，`table-ownership.yaml`）
- **站内收件箱（8 张）**：
  - `member_notifications`
  - `member_space_access_notifications`
  - `member_automation_notifications`
  - `member_follower_notifications`
  - `member_comment_mention_notifications`
  - `member_review_issue_notifications`
  - `member_record_import_notifications`
  - `member_metric_digest_notifications`
- **通知渠道与投递（2 张）**：
  - `notification_channels`
  - `notification_channel_deliveries`

### 3.2 待迁出源码锚点与 11 个待删除 `api.Store` 方法
- **Store 侧锚点（站内通知 + 渠道配置与投递）**：
  - 站内收件箱与标读：`member_notifications.go`、`member_notification_count.go`、`member_notification_content.go`、`member_notification_sources.go`、`member_notification_merge.go`、`member_metric_digest.go`、`notification_authorization.go`
  - 通知渠道与投递：`notification_channels.go`、`notification_channel_changes.go`、`notification_channel_config.go`、`notification_channel_content.go`、`notification_channel_delivery.go`、`notification_channel_sender.go`、`notification_template.go`
  - 事件/自动化触发的通知写入器：`follower_notifications.go`、`follower_notification_content.go`、`comment_mention_notifications.go`、`member_review_issue_notifications.go`、`member_record_import_notifications.go`、`automation_notification_write.go`
- **API 侧锚点（2 个生产文件）**：
  - `internal/api/member_notifications.go`、`internal/api/notification_channels.go`
- **Worker 与启动配置入口**：
  - `cmd/ones/main.go`、`cmd/ones/webhook_worker.go`（`WithNotificationChannels`、`NewNotificationChannelSender`、`RunNextNotificationChannelDelivery`）
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 11 个方法（零转发壳子）**：
  1. `MemberNotifications`
  2. `MemberMetricDigest`
  3. `CountUnreadMemberNotifications`
  4. `MarkMemberNotificationRead`
  5. `MarkAllMemberNotificationsRead`
  6. `ListSpaceNotificationChannels`
  7. `GetSpaceNotificationChannel`
  8. `CreateSpaceNotificationChannel`
  9. `UpdateSpaceNotificationChannel`
  10. `DeleteSpaceNotificationChannel`
  11. `ListProjectNotificationChannels`
- **明确不迁入本域的接口**：
  - `EnqueueRecordNodeNotificationIntent`（写入 `workitem` 域表 `record_node_intents`）保留在 `internal/store`，留待后续 `workitem` 拆包；其用到的 `member_notification_actions.go` 签名/校验逻辑可通过 L5 注入回调或最小只读辅助保持 100% 兼容。

### 3.3 过渡期零反向依赖接缝规则（`archguard` 铁律）
1. `internal/domain/notification`（L3 `SQLOwned, owner: "notification"`）与 `internal/api/notification`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/notification`。
2. **与尚未拆包的 `events.go` / `automation_*` 接缝（关键！）**：
   - 目前仍在 `internal/store` 的 `events.go`（调用关注、提及、评审问题、导入完成通知写入）与 `automation_*`（`automation_record_actions.go`、`automation_metric_digest_scheduler.go`、`automation_rule_deletion.go` 调用自动化站内通知写入、渠道入队、取消待投递任务）不能直接 import `internal/domain/notification`。
   - 严格沿用 G-B2 的 **`store.WithRegionalHolidays` 依赖倒置模式**：由 `internal/domain/notification` 暴露显式的事务内写命令，在 L5 组合根（`cmd/ones`、`internal/bench`、测试夹具）通过 `store.WithNotificationWriter(...)`（函数型回调接口，接收调用方 `*sql.Tx`）注入 `*store.Store`。
   - 对 `automation_model.go` / `automation_collection_projection.go` / `automation_configuration.go` 仅做只读校验或收件人预览的纯函数（如 `validateNotificationTemplate`、`resolveAutomationNotificationRecipients`、`requireProjectNotificationChannel`），可保留最小只读辅助或下沉纯校验逻辑，**但 `internal/store` 内不得残留对 `notification` 10 张归属表的写路径**（同步确认 `automation_rule_deletion.go` 取消渠道投递也经注入回调委派给 `notification` 域）。
3. **测试夹具**：参照 PR #12 的 `internal/testworld/openplatformfixture`，新增 **`internal/testworld/notificationfixture`** 供既有 `store_test` 集成测试注入和调用 `notification` 域。
4. **Tier C 触发器保留不动**：空间审批的两个 DB 触发器（`produce_space_access_review_notifications`、`produce_space_access_result_notification`）按总规划留到 `C-B4` 统一迁回，本轮不改 `0001_baseline.sql`。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-notification`，3 笔清晰提交）

### 步骤 1：抽出 `internal/domain/notification`（通知渠道管理、加解密配置、出站 Sender 与投递 Worker）
1. 新建 `internal/domain/notification`，复用 L1 `internal/webhook`（含 `delivery_policy.go`）与 `internal/platform/{db,errs,clock,id}`、`internal/authz`，实现空间/项目通知渠道的 6 个 CRUD/查询方法、Webhook/飞书凭据加解密配置、渠道出站发送器及 `RunNextNotificationChannelDelivery` Worker、事务内渠道入队与取消待投递接口。
2. 严格遵守 M5 静态可检 SQL 契约，切换 `cmd/ones/webhook_worker.go` 与 `cmd/ones/main.go` 的渠道配置与投递入口。
3. 迁移/补齐渠道配置、权限、加密脱敏与投递重试的单元和 PG 17 集成测试至 `internal/domain/notification`。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/notification`（成员收件箱查询/计数/摘要/标读 + PR #6 并发锁 + 全部事务内通知写入器）
1. 将 `MemberNotifications`、`MemberMetricDigest`、`CountUnreadMemberNotifications`、`MarkMemberNotificationRead`、`MarkAllMemberNotificationsRead` 迁入 `internal/domain/notification`，**完整保留 PR #6 确立的 `lockMemberNotificationRecipients` 物理键排序事务 advisory lock、`memberNotificationMergeCTEs` 与读可见性权限过滤**（消费 `internal/authzsql`）。
2. 将关注、提及、评审问题、批量导入、度量摘要、自动化站内通知 6 类事务内写入器迁入 `internal/domain/notification`，并通过 L5 注入钩子接入 `internal/store` 的 `events.go` 与 `automation_*`；新增 `internal/testworld/notificationfixture` 供 `store_test` 使用。
3. 迁移并发锁测试（含 PR #6 的 `TestMemberNotificationWritersAndReadMarksShareRecipientLocksOnPostgres`）、归并测试、撤权不干扰测试及渠道/站内通知测试，确保 100% 等价。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/notification`、挂载组合根并彻底删除 11 个旧 `api.Store` 方法
1. 参照 `internal/api/openplatform` 与 `internal/api/planning`，新建 `internal/api/notification`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` 与 `platform/errs`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`cmd/ones/main.go`、`internal/bench/*` 挂载 `notification` 适配器并完成全部 L5 钩子装配，确保 OpenAPI、路由、权限目录、CLI 进程目录和错误契约测试零漂移全过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/notification` 的同层边；如有维护写路径迁移同步更新 `docs/arch/active-write-paths.yaml`。
4. **彻底删除上述 11 个旧 `api.Store` 方法、旧 `internal/api/member_notifications.go` 与 `internal/api/notification_channels.go` 以及已迁出的 `*store.Store` 写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则（四线并行严格隔离）

1. **并行禁区（严禁触碰其他三条并行线的文件）**：
   - 严禁修改 **Codex #1 (`identity`)** 生产文件：`member_access_tokens*`、`member_oidc_*`、`member_sessions*`、`password_logins*`、`platform_admin*`、`tenant_profile*`、`tenant_directory*`、`organization_*`、`tenant_permission_groups*`、`internal/api/member_credentials.go`、`internal/api/member_sessions.go`、`internal/api/member_oidc_logout.go`、`internal/api/tenant_profile.go`、`internal/api/tenant_directory.go`、`internal/api/organization_directory.go`、`internal/api/permission_groups.go`；
   - 严禁修改 **Antigravity (`query/search` + `query/schedule`)** 生产文件：`global_search*`、`recent_search*`、`record_schedule_*`、`internal/api/search*.go`、`internal/api/project_schedule_view.go`、`internal/query/**`；
   - 严禁修改 `0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库；
   - 若既有其他域的 `*_test.go` 直接调用已被删除的 `notification` 旧 `Store` 方法，**允许仅将其测试夹具调用改接 `notificationfixture`**（保留原断言且不改其他域生产代码）。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**（在 `D:\Workspace\aster\aster-server-codex-notification` 执行）：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/notification`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='Notification|Follower|CommentMention|MetricDigest|ReviewIssueNotification|RecordImportEvents'`
4. **不要在本地跑 `make test-all`**（避免与其他并行窗口抢占 16 GB 内存）；3 步全部通过后推分支 `refactor/domain-notification` 创建**正式 PR（不要 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/notification`、`internal/api/notification`、`internal/testworld/notificationfixture` 的文件清单，以及已删除的 11 个旧 `api.Store` 方法和 2 个旧 API 文件确认；
3. 过渡期保留在 `internal/store` 的只读辅助与 L5 注入钩子清单（确认零 `notification` 表写路径残留，且 PR #6 并发锁用例全部保留通过）；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex #2 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-notification.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `f706331`），新建独立 worktree `D:\Workspace\aster\aster-server-codex-notification` 和分支 `refactor/domain-notification`（绝不复用 Codex #1 的工作树），按顺序分 3 笔提交完成 `notification` 域全量垂直拆包（通知渠道与投递 Worker → 成员收件箱/PR #6 并发锁/6 类事务内通知写入器与 L5 注入钩子 → `internal/api/notification` 挂载与彻底删除 11 个旧 `api.Store` 方法及 2 个旧 API 文件），每步跑通本地门禁、`gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
