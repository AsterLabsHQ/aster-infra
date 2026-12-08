# Codex 阶段 4 总目标：Wave D 生产运行底座、微服务就绪与终局联合验收（`W4.1` + `W4.2` + `W4.3` + `W4.4`）

本阶段在 **Wave C（签收单 B & C 全部通过并合入 `origin/master`）** 之后启动，由 **Codex** 完成整个夯实基座工程的最后一段冲刺。**注意：`aster-web` 已冻结（未来独立重写），因此跳过原计划 W4.4 中的前端 `openapi-typescript` SDK 与页面对齐，聚焦 100% 后端运行底座、部署拓扑与增量迁移规范。**

本阶段按 **3 个清晰独立 PR（4A → 4B → 4C）** 顺序交付，每个 PR 均过全套本地门禁与 GitHub Actions 8/8，**保持开放（非 Draft、不自行合并）**交主审复核：

- **PR 4A（`W4.1 internal/platform/jobs` 统一后台任务框架与队列公平隔离）**
- **PR 4B（`W4.2 internal/platform/filestore` 外置网盘式附件改造与撤权双口径验收）**
- **PR 4C（`W4.3` 首批独立部署服务拓扑与契约固化 + `W4.4` 数据库增量迁移切换点 + 终局端到端联合验收）**

---

## 一、开工前提与工作树约定

1. 核对 `origin/master` 已包含 Wave C 全部 PR（签收单 B & C 已完成）。
2. 独立 Codex 工作树（绝不改 `D:\Workspace\aster\aster-server` 主目录）：
   - PR 4A：`C:\Users\99463\.codex\worktrees\aster-wave-d-jobs\aster-server`（分支 `feat/wave-d-platform-jobs`）
   - PR 4B：`C:\Users\99463\.codex\worktrees\aster-wave-d-filestore\aster-server`（分支 `feat/wave-d-platform-filestore`）
   - PR 4C：`C:\Users\99463\.codex\worktrees\aster-wave-d-delivery-e2e\aster-server`（分支 `feat/wave-d-services-and-migrations`）
3. 统一 Git 提交作者：`dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入触发 `gitleaks` 的高熵假密钥。

---

## 二、PR 4A（`W4.1`）：`internal/platform/jobs` 统一后台任务框架与多租户防饿死治理

### 2.1 框架核心契约（L1 `internal/platform/jobs`）
抽象统一后台任务运行时与作业调度语义（保留各业务独立的参数表与结果表，先以 `record_import` 与 `workflow_upgrade` 试点验证语义等价，再统一接入全部 `workflow_jobs`、`automation_worker`、`webhook_delivery`、`notification_channel_delivery`）：
1. **租约与心跳续期（Lease & Heartbeat）**：支持超时自动回收、重复认领幂等安全、进程强杀重启不改变最终业务结果；
2. **超时独立事务记账（根治“超时不记失败/不退避”顽疾）**：任务执行超时或返回非领域错误且原 `ctx` 已取消时，统一使用 `context.WithoutCancel(ctx)` + 独立短超时新事务写入 `attempts + 1` 与指数退避 `available_at`，达到最大重试上限后转入终态/死信队列（`blocked` / DLQ），绝不允许单条超时任务永久霸占全局队首（覆盖节点意图、工作流升级、跨项目节点启动、类型复用、导入批次、全部自动化队列）；
3. **多租户 / 多端点公平调度与熔断（根治单租户慢端点饿死全局）**：
   - Webhook 投递与通知渠道投递拆分为独立并发循环，按订阅 / 渠道 / 租户实施轮转公平调度与在途并发上限，连续超时自动对单个慢订阅/慢渠道触发退避或熔断；
   - 自动化 6 个队列（事件、到期、周期到期、停留、集合、度量摘要）使用独立协程与独立退避，单队列报错不再限速其余队列；
   - 导入任务每批成功后推进 `available_at` 实现多租户轮转，避免单个 5,000 行大导入长期独占循环；
   - 将 `CleanupExpiredRecordImports` 接入周期维护任务，并对已过期或项目已进回收站的 `running` 导入会话自动收尾释放并发名额，统一各处 `running` 计数口径；
   - 限制单安装/单项目的有效 Webhook 订阅数与未完成导入会话数上限；
4. **可观测与优雅退出**：统一导出 OTel 队列积压、任务耗时、重试、熔断与 DLQ 低基数指标；收到 `SIGTERM` 立即停止认领新任务并等待在途任务在停机预算内收尾。

### 2.2 专项验收（任务框架签收）
- 覆盖故障注入集成测试：**进程中断重启**、**多副本重复认领**、**超时记账与退避进 DLQ**、**单租户慢端点不阻塞其他租户投递**、**过期 `running` 导入会话自动释放名额**、**单自动化队列故障不影响其余 5 队列**；
- 顺带清理低危运维维护项（过期密码会话周期清理、修改密码同步撤销未使用密码设置链接、“最后一位管理员”校验对齐全局账号 `users.status = 'active'`、外置 HTTP 入口 TraceContext 采样策略保护、投影重建兼容未标发布已消费事件、CSV 错误报告防公式前缀往返还原与物理行号/`1904` 日期系统修正、通知标已读携带客户端快照版本避免吞并新合并内容）；
- 过 7 项本地门禁 + PG 17 全量回归 + GitHub Actions 8/8 全绿。

---

## 三、PR 4B（`W4.2`）：`internal/platform/filestore` 外置网盘式附件改造

### 3.1 架构与存储改造
1. 新建 L1 **`internal/platform/filestore`** 外部对象存储适配器接口（支持预签名上传/下载 URL、对象存在与元数据校验、对象删除；提供 S3/MinIO 兼容实现与本地开发轻量适配器）；
2. **核心数据库去 `BYTEA`**：
   - `project_attachments` 仅保存元数据（`external_file_id`、文件名、内容类型、字节大小、SHA-256、绑定工作项与字段、解绑/回收时间），移除 PostgreSQL `BYTEA` 正文存储与旧的项目 250 MiB `SUM` 永久配额锁；
   - 记录附件从字段移除的时间，配合异步孤儿回收任务释放已移除/未绑定过期对象与元数据（彻底解决移除附件永久占配额问题，同时兼容工作项回收站恢复语义）。
3. **两阶段上传 + 孤儿对象回收**：
   - 申请上传凭证 → 客户端直传外部文件服务 → 核心校验对象存在/大小/摘要并落库绑定；
   - 失败注入测试覆盖“对象已上传外部服务但核心 DB 事务回滚”后的孤儿文件自动回收路径。
4. **下载与撤权双口径契约（强制实测）**：
   - **撤权后申请新下载链接**：核心每次签发短时下载链接前实时校验工作项可见性、附件字段读取权限与当前绑定关系，撤权后必须**立即拒绝（403/404）**；
   - **撤权前已签发的旧下载链接**：按约 **60 秒短时签名 TTL** 自然失效（到期前已开始的传输允许完成，过期或断线重连必须回核心重新鉴权）。

### 3.2 专项验收（附件改造签收）
- 集成测试覆盖：两阶段直传与绑定、上传中断/DB 回滚孤儿回收、移除附件后配额释放与回收站恢复保护、撤权双口径（撤权后新申请立即拒绝 + 旧短时链接 60 秒 TTL 窗口到期拒绝）；
- 过 7 项本地门禁 + PG 17 全量回归 + GitHub Actions 8/8 全绿。

---

## 四、PR 4C（`W4.3` + `W4.4`）：独立服务拓扑、增量迁移切换点与终局端到端联合验收

### 4.1 首批独立部署服务拓扑与边界固化（`W4.3`）
1. 在核心限界上下文边界固化 L2 契约包（核验零跨上下文泄漏 DB 行结构或越权 `*sql.Tx`）；评估并整理 `go.work`（若单模块已足够简洁则在文档明确演进边界，不制造无谓嵌套 `go.mod` 触发 `archguard` 违规）；
2. 在 `aster-server/deploy/`（及配套 `aster-infra` 部署说明）为以下 3 类独立部署形态完成标准配置、最小权限角色与网络隔离方案：
   - **`ones-dispatcher`**（独立部署 `deliver-events` 与外部出站投递，施加独立出口防火墙 / 防 SSRF / 限流熔断配置）；
   - **`ones-import-worker`**（独立运行大文件流式导入，与在线 `serve` API 物理隔离 CPU/内存）；
   - **`ones-im-gateway`**（定稿独立服务接入骨架与内部协议契约文档，为后续 IM 集成做好零耦合准备）。

### 4.2 数据库增量迁移切换点（`W4.4`）
1. 冻结 `0001_baseline.sql` 校验和，启用严格向前增量迁移机制（`0002_*.sql` 及以后不可变 checksum 校验）并落地 Expand-Contract 零停机迁移规范文档；
2. 将 `deploy/postgres/provision-runtime.sql` 纳入迁移/发布自动化校验与回滚演练脚本，验证运行时最小权限角色对全部只追加历史表拒绝 `UPDATE`/`DELETE`。

### 4.3 终局端到端联合验收（全底座串行闭环）
编写并跑通完整的自动化端到端联合验收测试（覆盖真实 PostgreSQL 17 + Kafka/Event Relay + 本地对象存储适配器 + OTel Collector）：
> **成员更新带外部附件的工作项 → 并发写入下事件按尾置提交顺序落盘 → 自动化规则经统一任务框架触发 → 站内通知与外部 Webhook 经隔离调度送达 → OTel 采集到完整 Trace 与低基数 Metrics → 管理员撤权后再次申请附件下载链接被立即拒绝（同时验证旧 60 秒短时链接到期失效边界）。**

过全套本地门禁、Docker 冒烟、Security 扫描与 GitHub Actions 8/8 全绿，保持 PR 开放，提交完整的**基座夯实终局验收报告**等待主审最终签收！
