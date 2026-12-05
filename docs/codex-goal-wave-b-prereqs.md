# Codex 总目标：Wave B 硬前置两步（通知并发解耦 + 统一幂等收据）

以下两步由 Codex **按顺序连续完成**，中间不停下来等审核，全部完成后统一提一个 PR 交付：
1. **步骤 1（`C-C2` 提前落地）**：解除未读通知合并与标已读对项目排他锁的依赖，建立独立确定性细粒度串行规则 + 受控双事务并发测试；
2. **步骤 2（`M4` 前置落地）**：将散落在 7 个写路径文件中的 `idempotency_keys` 读写统一收口为事务内共享幂等收据操作，并补齐隔离与回滚验收测试。

这两步**完全不依赖** Antigravity 正在并行的 Wave B-1（`G-B1` `internal/platform` + `G-B2` 区域节假日示范切片），文件边界零重叠。中途只有遇到需要产品/契约拍板的冲突才停下来问。

---

## 一、要读的文档与源码锚点

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲（重点看 W3.4 未读通知合并并发解耦与全局冻结红线） |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期职责与 `C-C2` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | 限界上下文边界，重点看 `## Wave B · 核心域单一写入归属（M4）` 中关于 `idempotency_keys` 的契约 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 现有锁序地图（核对新增细粒度锁绝不与现有业务写锁成环） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | 架构门禁与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\Makefile` | 统一本地门禁入口（`fmt-check`、`vet`、`lint`、`check-contracts`、`check-arch`、`check-schema`、`test-unit`、`test-pkg`） |

---

## 二、开工前的检查

1. 确认 `D:\Workspace\aster\aster-server` 的远端为 `https://github.com/AsterLabsHQ/aster-server.git`，执行 `git fetch origin` 并核对 `origin/master` 至少包含提交 `eea8eb4`（仓库现代化基线）。
2. 记下当前 `origin/master` 的完整 SHA 作为本轮基线。
3. 在 `D:\Workspace\aster\aster-server` 目录下创建独立工作树与分支：
   ```powershell
   git worktree add ..\aster-server-codex -b refactor/codex-wave-b-prereqs origin/master
   ```
   - 如果 `D:\Workspace\aster\aster-server-codex` 已存在，先确认其干净且基于最新 `origin/master`，否则停下来询问用户。
   - **所有代码修改、编译和测试只在 `D:\Workspace\aster\aster-server-codex` 中进行**，不要改动 `D:\Workspace\aster\aster-server` 主工作目录，也不要再触碰旧目录 `D:\Workspace\Bubble\ones`。

---

## 三、分支与文件禁区

- **分支**：两步都在同一个分支 `refactor/codex-wave-b-prereqs` 上顺序推进，**每步一个（或一组清晰边界的）独立提交**，严禁直推或合并 `master`。
- **绝对禁区（与 Antigravity 的 Wave B-1 并行隔离）**：
  - 严禁修改：`cmd/ones/**`、`internal/platform/**`、`internal/api/**`、`internal/archguard/**`、`internal/archmap/**`、`internal/store/migrate.go`、`internal/store/platform_holiday_calendar*`、`internal/store/tenant_work_calendar.go`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
  - 严禁新增业务功能、新增跨领域数据库触发器、给 `Principal` 新增特权标记、给 `api.Store` 新增方法。
  - 如有必要调整 `0001_baseline.sql`（仅限步骤 1 的通知索引/锁序或步骤 2 的幂等收据约束），不得修改其他领域 DDL，并必须通过 `make check-schema`（空库双加载 + 71 函数体 + 审计 + 运行角色授权）以及核对 `make check-arch`。

---

## 四、具体执行步骤与硬验收标准

### 步骤 1：未读通知合并与标已读的独立并发串行化（`C-C2`）

**现有源码锚点**：
- `internal/store/member_notification_merge.go`（`memberNotificationMergeCTEs`，第 24–73 行明确依赖生产方 `projects` 排他锁串行化合并、新头插入与标已读）
- `internal/store/automation_notification_write.go`（第 44 行调用 `memberNotificationMergeCTEs`）
- `internal/store/follower_notifications.go`（第 138 行调用 `memberNotificationMergeCTEs`）
- `internal/store/member_notifications.go`（第 238 行 `MarkMemberNotificationRead`、第 282 行 `MarkAllMemberNotificationsRead`）
- 现有并发/合并测试：`internal/store/member_notifications_concurrency_integration_test.go`、`internal/store/member_notification_merge_integration_test.go`

**必须完成的要求**：
1. 解除 `memberNotificationMergeCTEs`、两处通知写入路径以及 `MarkMemberNotificationRead` / `MarkAllMemberNotificationsRead` 对生产方 `projects` 排他锁的隐式依赖。
2. 定义独立的、确定性排序的细粒度串行规则（例如按 `(tenant_id, recipient_member_id, ...)` 固定顺序加锁，或明确定义的归并键锁序），严格证明：
   - 并发写入合并多个收件人时按固定顺序取锁，绝不相互死锁；
   - 与 `MarkMemberNotificationRead`、`MarkAllMemberNotificationsRead` 并发时锁序一致，绝不与现有业务写锁成环（对照 `docs/arch/lock-and-cursor-map.md`）；
   - 保持当前项目锁不放松（降项目锁留到 Wave C SQ-6），本步不得引起任何既有通知行为、权限过滤或未读计数退化。
3. 编写**受控双事务并发集成测试**（真正用双连接/事务同步点控制交错，不靠纯随机 sleep），至少覆盖以下 4 类场景：
   - 同工作项/同归并键下两个并发生产者交错写通知（验证零丢合、零重复开新头、`merge_count` 精确、`latest_source_id`/`latest_at` 一致）；
   - 并发通知合并 vs `MarkMemberNotificationRead` 交错（验证已标已读的旧头不被再次并入，新事件开新未读头或先合并再标已读结果可线性化）；
   - 并发通知合并 vs `MarkAllMemberNotificationsRead` 交错（验证零死锁、零漏标、未读数与列表一致）；
   - 多收件人反序交错写入（验证固定锁序下零死锁）。
4. 独立提交，commit message 清晰说明锁序设计与验证覆盖面。

### 步骤 2：统一 `idempotency_keys` 事务内共享幂等收据操作（`M4`）

**现有源码锚点（7 个生产文件）**：
- `internal/store/records.go`（第 153、218 行）
- `internal/store/work_time_entries.go`（第 398、420 行）
- `internal/store/record_comment_writes.go`（第 36、76 行）
- `internal/store/record_batch_update.go`（第 274、347 行）
- `internal/store/record_batch_lifecycle.go`（第 308、360 行）
- `internal/store/link_replacement_receipt.go`（第 35、66 行）
- `internal/store/record_creation_cross_project_date_rules.go`（第 68 行）

**必须完成的要求**：
1. 在 `internal/store` 内抽取统一的事务内共享幂等收据操作（如 `idempotency_receipts.go`，按 `context-map.md` 第 42 行 `M4` 契约设计，接口清晰以便后续 Wave B-2 迁入独立包时零摩擦迁移），统一收拢 `idempotency_keys` 的查询、哈希冲突判定与落库，严格保留：
   - `operation`、`member_id` / `installation_id`（成员与外部应用安装主体隔离）、`project_id` 及适用 `record_id` 范围；
   - 与业务写入在同一个 `*sql.Tx` 中原子提交或回滚；
   - 符合 `architecture-guard.md` M5 静态可检 SQL 契约（不使用不可解析的动态拼接表名或语句）。
2. 上述 7 个生产文件全部切换调用该共享操作，删除各文件里的重复 SQL 与样板代码，**不留旧函数转发壳子**。
3. 补齐并运行专项集成测试，明确验证：
   - 同一主体 + 同一操作 + 同一键 + 同请求哈希的重放返回一致收据、不重复写业务；
   - 同一键但不同请求哈希返回冲突错误；
   - 不同操作、不同成员/不同应用安装主体使用相同键互不串扰；
   - 业务事务失败（或保存点回滚）时，幂等收据随事务一并回滚，不残留脏键。
4. 独立提交，与步骤 1 分开提交。

---

## 五、全局规则与验收命令

1. **不做兼容壳**：直接切换与清理，不保留旧转发包装函数。
2. **隐私**：Git 提交作者与代码中严禁出现任何个人邮箱（提交统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`）。
3. **每步提交前必跑本地门禁**（在 `D:\Workspace\aster\aster-server-codex` 执行）：
   - `make fmt-check`
   - `make vet`
   - `make lint`
   - `make check-contracts`
   - `make check-arch`
   - `make test-unit`
   - 针对本步改动包的真实 PG 17 集成测试（`make test-pkg PKG=./internal/store RUN='...'` 覆盖通知/合并/并发与幂等/创建/评论/工时/批量/关联相关用例）
   - 若修改了 `0001_baseline.sql`，必跑 `make check-schema`
4. **避免本地全量回归互抢内存**：由于 Antigravity 可能同时在本地运行 PostgreSQL 集成测试，本轮**不要在本地跑 `make test-all`**；两步都在本地通过上述检查后，直接 `git push -u origin refactor/codex-wave-b-prereqs` 并在 `AsterLabsHQ/aster-server` 创建 PR，由 GitHub Actions 的 **`CI Gate (Required Status Check)`**（真实 Ubuntu + PG 17 全量 867+ 集成回归）与 **`Security & Supply Chain`** 自动验收，等待全部检查跑绿。**不要自行合并 `master`**。

---

## 六、交付要求

两步全部完成且 PR 的 GitHub Actions 检查跑绿后，在最终回复里按以下固定清单汇报（不要长篇复述过程）：
1. PR 链接、分支名、基线 SHA、步骤 1 与步骤 2 各自的 Commit SHA；
2. 步骤 1 的锁序证明要点与新增双事务并发测试名称；
3. 步骤 2 统一切换的 7 个文件与共享幂等收据入口；
4. 本地门禁结果与 GitHub Actions `CI Gate` / `Security & Supply Chain` 运行链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex 的启动目标（直接粘贴发送）

> 忽略上一条只读预研消息，直接开始写代码交付。请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-prereqs.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`，新建独立 worktree `D:\Workspace\aster\aster-server-codex` 和分支 `refactor/codex-wave-b-prereqs`，按顺序连续完成步骤 1（未读通知合并与标已读的独立并发串行化 + 双事务并发测试）和步骤 2（7 个写路径文件的 `idempotency_keys` 统一收口为事务内共享幂等收据操作 + 集成测试），每步单独提交并跑通本地门禁与相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 开 PR 并等 GitHub Actions 的 `CI Gate` 和 `Security & Supply Chain` 全绿，不合并 `master`，按第六节清单汇报结果。
