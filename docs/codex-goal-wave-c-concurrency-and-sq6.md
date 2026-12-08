# Codex 阶段 3 总目标：Wave C 高并发去锁、事件尾置提交顺序与百万级压测（`C-C1` + `C-C3` SQ-6 + `G-C1/G-C2` → 签收单 B & C）

本阶段在 **Wave B 签收单 A（PR 2A/2B/2C 全部合入 `origin/master`，`internal/store` 已退役、Tier C 触发器已清零）** 通过后启动，由 **Codex** 主导完成最核心的并发与性能攻坚（**严禁触碰 `aster-web`**）。

> **前置已达成项（无需重复建设）**：
> - 未读通知合并与标已读的收件人级 advisory lock 解耦已于 PR #6（`abad59f`）完成；
> - OTel Metrics（低基数）与 Distributed Tracing 已于 PR #10（`1955e30`）与 `aster-infra` PR #5 落地。

本阶段严格拆为 **2 个阶段性签收里程碑（3 个顺序 PR：3A → 3B-1/3B-2 → 3C）**，每步必须配对受控双事务并发测试，**PR 保持开放（非 Draft、不自行合并）**交主审复核：

- **PR 3A（`C-C1` → 签收单 B）**：解开事件提交顺序与项目排他锁的耦合——将 `event_relay_queue.stream_sequence` 分配后移至事务提交尾部，完整覆盖 4 类边界并过全套双事务反序提交/回滚缺号/保存点回滚测试；
- **PR 3B（`C-C3` SQ-6 四批次渐进降锁 + 高并发热点性能优化）**：严格按 4 命令族批次将 `projects FOR UPDATE` 下沉为 `FOR SHARE` + 细粒度行锁/乐观锁，并顺手消除已知高并发性能瓶颈（`Workspace` N+1、自动化排除事件不推水位、大导入预览缓存定义、多副本导入日期规则租约、批量修改定义缓存）；
- **PR 3C（`G-C1/G-C2` → 签收单 C）**：重跑 M 档 `single_project_50w`（50 万）与 `multi_project_200w`（200 万）全量并发压测与全链路对账，输出吞吐、p95/p99、锁等待与连接池等待改善报告。

---

## 一、开工前提与工作树约定

1. 核对 `origin/master` 已完成 **签收单 A**（`internal/store` 已退役，`trigger_tiers.C == 0`，全部本地门禁与 CI 全绿）。
2. 新建独立 Codex 工作树（严禁修改 `D:\Workspace\aster\aster-server` 主目录）：
   - PR 3A：`C:\Users\99463\.codex\worktrees\aster-wave-c-stream-sequence\aster-server`（分支 `perf/wave-c-tail-stream-sequence`）
   - PR 3B：`C:\Users\99463\.codex\worktrees\aster-wave-c-sq6-locks\aster-server`（分支 `perf/wave-c-sq6-lock-reduction`）
   - PR 3C：`C:\Users\99463\.codex\worktrees\aster-wave-c-m-scale-bench\aster-server`（分支 `perf/wave-c-m-scale-signoff`）
3. 统一 Git 提交作者：`dearyangyu <66211919+dearyangyu@users.noreply.github.com>`。

---

## 二、PR 3A（`C-C1` → 签收单 B）：`stream_sequence` 尾置分配与事件提交顺序解耦

### 2.1 对外与内部硬契约
- **对外不变**：补拉订阅保证**同项目内按提交顺序**返回；Webhook 允许重试与乱序，接收方按 `event_id` 去重、按资源修订号判先后。
- **内部零遗漏**：拉取订阅、Webhook 入队、自动化规则进度、通知**绝不能因双事务反序提交或事务回滚缺号而永久跳过任何事件**。

### 2.2 改造要点（对照 `foundation-hardening-plan.md` W3.4 与 `docs/arch/lock-and-cursor-map.md`）
1. **事务尾部取号**：
   - 将原在 `event_outbox` 插入点立即锁定 `event_relay_streams` 分配 `stream_sequence` 的逻辑，改为在事务内暂存本事务待发事件列表，于**事务提交前最后一步（Commit Hook / TxManager 尾置钩子）**统一分配 `stream_sequence` 并写入 `event_relay_queue`（及统一切换消费水位）；
   - 将项目排他锁持有与序号连续性彻底解耦，为 PR 3B 降级 `projects FOR UPDATE` 铺平道路。
2. **必须完整覆盖的 4 类边界**：
   1. **批量导入逐行 `SAVEPOINT` 回滚**：子保存点回滚时必须同步丢弃该子保存点内暂存的待发事件，绝不污染或错位已提交行的序列；
   2. **跨项目写入的固定锁序**：单事务涉及多个项目/空间作用域发件时，尾置取号严格按 `(tenant_id, scope_kind, scope_id) COLLATE "C"` 升序锁定 `event_relay_streams`，保证跨项目并发零死锁；
   3. **补拉订阅游标切换**：`event_subscription_feed` 保持稳定续页语义，不因并发未提交事务早拿大号导致漏读后提交的小号；
   4. **自动化规则与订阅启停水位衔接**：新建/启停规则或订阅时的起始水位与尾置序号一致，不漏、不重放历史。
3. **专项双事务并发测试（签收单 B 必过）**：
   - 受控双事务测试覆盖：**反序提交**、**事务回滚造成空号**、**`SAVEPOINT` 局部回滚**、**规则/订阅启停临界**、**慢消费者**、**重复投递**、**撤权后旧正文重放拦截**；
   - 复核未读通知合并与标已读双事务并发测试（验证不依赖 `projects` 排他锁）与本地 OTel Compose Trace/Metrics 链路通过。
4. 过 7 项本地门禁 + PG 17 全量回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿，保持 PR 开放等待签收单 B 核验。

---

## 三、PR 3B（`C-C3` SQ-6）：按 4 命令族渐进削减 `projects FOR UPDATE` + 热点性能优化

> **铁律**：必须在 PR 3A（签收单 B）合入后启动；**严格按以下 4 个批次提交推进（可为同 PR 内 4 笔独立提交，或拆成 3B-1 [批次 1+2] 与 3B-2 [批次 3+4] 两个 PR）**，绝不一刀切！每批次必须自带受控双事务并发测试。

| 批次 | 命令族 | 目标锁策略 | 必过双事务并发测试 |
|---|---|---|---|
| **批次 1** | 不同既有工作项的普通更新（字段 / 评论 / 关注） | `projects` 降为 `FOR SHARE` 稳定配置与生命周期；锁目标 `records` 行 + 乐观 `revision` 比较；锁相关授权事实行（`project_members` / `application_project_grants`）防止热点集中到单成员行 | 同记录冲突、不同记录并行不互斥、写入与撤权竞争、写入与配置发布/归档互斥、并发通知合并与标已读 |
| **批次 2** | 工作项创建（含批量导入） | `projects` 降为 `FOR SHARE`；独立细粒度锁 `project_record_number_series` 连续取号 + 唯一索引保护 `idempotency_keys` 竞争 | 并发重复幂等键竞争、并发连续取号无空号/无冲突、批量导入逐行 `SAVEPOINT` 回滚与尾置序号一致 |
| **批次 3** | 节点流转、评审问题、交付物与多项排期 | 节点完成与新增阻断评审问题争用同一工作项/门禁锁点；多项与跨项目命令严格按 `(tenant_id, project_id, record_id)` 升序取锁；依赖图加边保留租户级 advisory lock 判环 | 提评审问题 vs 完成节点并发竞争、多项排期死锁 = 0、并发加依赖图判环无漏环 |
| **批次 4** | 自动化消费与跨空间写回 | 审视并缩小 `RunNextAutomation` 与 `RunNextCrossSpaceSync` 锁范围，消除后台消费长期持项目排他锁阻塞前台写入 | 后台并行消费期间前台写入延迟稳定 + 事件与同步零遗漏 |

### 同期收口的 5 项高并发性能与数据一致性优化
在 SQ-6 压测前顺手修复以下实查确认的性能/并发瓶颈，避免拖累 M 档压测成绩：
1. **`Workspace` N+1 消除**：将 `projectRecordReferences` 改为整批收集引用后一次查询（同时惠及 `MyWork` 与归档列表），并为 `Workspace` 评估合理边界保护；
2. **自动化排除事件水位推进**：`internal/domain/automation/worker.go` 无可触发候选时将 `last_position` 推进至已扫描最高位置（或建立可触发标记部分索引），防止被排除事件（导入/自动化来源）反复全表重扫；
3. **批量修改事务内缓存项目定义**：在 `recordAccess` 上按 `configRevision` 缓存当前事务已加载的 `ProjectDefinition`，消除 50 行批量更新反序列化 100 次 1 MiB 定义的开销；
4. **大文件导入预览复用定义**：`internal/domain/importexport/preview.go` 在同事务内复用项目定义与权限数据，防止接近 5,000 行上限时同步预览超时；
5. **多副本导入日期规则一致**：在 `internal/domain/importexport/worker.go` 持锁后校验批次行是否均有预检计划（缺失则提前切批交下一轮预检，或预检前加会话租约），防止多副本并发处理同一导入会话时部分行遗漏日期规则。

同步更新 `docs/arch/lock-and-cursor-map.md` 与 `docs/arch/lock-and-cursor-inventory.md`，过 7 项本地门禁 + 全量 PG 17 并发回归 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿。

---

## 四、PR 3C（`G-C1/G-C2` → 签收单 C）：M 档 50w / 200w 全量压测与对账签收

1. 在干净对齐 SQ-6 后的 `origin/master` 上执行 M 档基准压测：
   - **`single_project_50w`**（单项目 50 万工作项读写混合并发）；
   - **`multi_project_200w`**（多项目 200 万工作项读写混合并发）。
2. **签收单 C 硬指标**：
   - **死锁数 = 0**；
   - **意外 5xx / 内部错误数 = 0**；
   - **全量对账 100% 通过**（审计日志、Outbox/Relay、站内通知、Webhook 投递、自动化执行计数无一漏丢或错乱）；
   - 对比 Wave A 基线（`docs/perf/`），输出完整 Markdown 报告至 `aster-server/docs/perf/wave-c-sq6-m-scale.md`（包含吞吐 TPS、p50/p95/p99 延迟、PG 锁等待、连接池等待耗时、`bench-fast` 对照与复现命令）。
3. 过全套 CI 门禁并保持 PR 开放，等待主审核验签收单 C。
