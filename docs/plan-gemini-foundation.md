# 底层基座夯实执行计划（给 Gemini）

> **编制日期**：2026-12-05
> **上游主纲**：[foundation-hardening-plan.md](foundation-hardening-plan.md)（v1.1，含 Codex 复核修正与用户已拍板决定）
> **搭档计划**：[plan-codex-foundation.md](plan-codex-foundation.md)（Codex 负责全仓测绘、SQL 权限谓词提取、核心写侧 DDD 拆包、事件顺序与通知并发解耦、SQ-6 降锁与安全验收）
> **开工基线**：本地 `backend` `master` 冻结提交 **`0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5`**，标签 **`v0.9-pre-hardening-baseline`**（第 0 棒已完成，含阶段八 A `969675d`、阶段十 `984c768` 与搜索整合 `0fbf046`）。

---

## 一、定位与分工边界

### 1.1 Gemini 负责的核心主线
发挥在**工程基础设施、性能基准/压测、读侧查询优化、任务/文件适配与前后端契约工程化**上的优势，承接以下 6 大块工作：
1. **阶段 8.5 工程化止血与 Monorepo 收编**：固定工具链（脱离 `.dev-worktrees`）、统一 `Makefile`/`scripts/task.ps1`、`Dockerfile`、GitHub Actions（`ci-gate` 聚合门禁 + 内部路径分流）、E4 测试提速量化拆解与模板库克隆 A/B 试点、清理前置审计（含 `authz-dateuser-pxdxco4a` 5 文件比对）、Monorepo 无损合仓与大扫除；
2. **L1 平台底座（`internal/platform`）与首个示范纵向切片**：`TxManager`/扫描辅助、按进程角色配置化（消除 `main.go` 硬编码 `MaxOpenConns(16)` 和 `10s` 超时）、标准错误目录、首个低耦合纵向切片；
3. **读侧查询包（`internal/query/*`）全量拆包与搜索高命中 `< 400 ms` 独立优化**：消费 Codex 提取的 SQL 权限谓词接口，迁出视图/树形/甘特/度量/全景/搜索/工作项查询，严守双世界不干扰与执行计划零退化；
4. **可观测性三支柱（E5）**：OTel Metrics + Distributed Tracing 全链路透传并接入 `deploy/observability/collector.yaml`（SQ-6 降锁前必就绪）；
5. **SQ-6 压测与性能诊断搭档**：升级 `internal/bench` 适配新模块入口，补齐并发通知合并/后台消费干扰压测，对 Codex 的每批降锁产出 M 档 `single_project_50w` / `multi_project_200w` 吞吐、p95、锁等待与全量对账报告；
6. **底座基础设施与工程演进（第 4 棒）**：统一后台任务框架（`internal/platform/jobs`）、外部网盘式文件服务适配器（`internal/platform/filestore`）、独立服务容器化拓扑与 `go.work` 骨架（`ones-dispatcher` / `ones-import-worker` / `ones-im-gateway`）、前端 OpenAPI → TypeScript SDK 自动生成与漂移校验。

### 1.2 与 Codex 的零冲突边界矩阵

| 波次 | Gemini 主导文件 / 范围 | Codex 主导文件 / 范围 | 严禁越界红线 |
|---|---|---|---|
| **Wave A（阶段 8.5-前，可并行）** | `Makefile`、`scripts/task.ps1`、`.github/workflows/ci.yml`、`deploy/docker/`、`backend/go.mod`（仅 `tool` 工具段）、`postgres_integration_test.go`（E4 试点）、`docs/e4-speedup-pilot.md`、`docs/cleanup-audit.md` | `scripts/archmap/`、`docs/arch/*`（测绘报告 + DDD 三件套）、`internal/authz`（提取行/字段 SQL 权限谓词接口）、架构守护测试 `arch_guard_test.go` | Gemini **不改任何业务 SQL/生产逻辑，且在 Sync Gate 1 前不删 `.dev-worktrees`**；Codex 不改构建脚本、CI 和测试建库夹具 |
| **Sync Gate 1（单线程合仓窗口）** | 主导执行：合并 Wave A → 离线备份 → Monorepo 无损收编 → 按审计清单大扫除 → 启用 GitHub Actions `ci-gate` | 暂停本地旧 worktree 提交，复核合仓后历史完整性、`authz-dateuser-pxdxco4a` 5 文件比对结论与 `ci-gate` | 合仓期间禁止向旧 `backend`/`frontend` 独立库追加提交；合仓后全部切到统一根仓库分支 |
| **Wave B（阶段九-上 & 九-中前半）** | `internal/platform/**`、首个低耦合示范切片（如 `holidaycalendar`）、`internal/query/**` + 读侧 `internal/api/*` 路由、OTel Metrics/Tracing + `deploy/observability/**`、搜索 `< 400 ms` 独立优化 | 写侧 `internal/domain/**`、`internal/usecase/**`、写侧 `internal/api/**`、Tier C 15 个 DB 触发器回迁、退役 `internal/store` 与 `api.Store` | Gemini 拆读侧必须**先等 Codex 合入 SQL 权限谓词接口**；双方删除 `internal/store` 旧方法严格按 `table-ownership.yaml` 分域切片，小步高频合入 `master` |
| **Wave C（事件/通知并发 → SQ-6）** | `internal/bench/**` 适配与新增压测场景、OTel 锁/连接池观测看板、每批 SQ-6 独立压测/对账/热点分析报告 | `internal/eventkit`、`stream_sequence` 尾置、通知合并与标已读独立串行化（签收单 B）、SQ-6 按 4 批命令族降锁与双事务正确性测试 | 签收单 B 未过前不启动 SQ-6 压测签收；压测均在专用 `ones_bench` 库持锁独占执行 |
| **Wave D（阶段九-下）** | `internal/platform/jobs`、`internal/platform/filestore`、独立服务部署配置与 `go.work`、`frontend/` OpenAPI → TS SDK 自动生成 | 附件撤权双口径与失败注入安全验收、各上下文 `contract` 边界审计、增量迁移切换规范、终局联合验收 | 附件与任务框架各自独立签收；不混入阶段五 IM 业务功能开发 |

---

## 二、全局纪律（强制执行）

1. **分支纪律（用户已确认 A）**：**所有工作均在单独分支进行，严禁在 `master` 直接开发或直推**；每一步/每个独立切片经全量验证与审核后再合并 `master`。
2. **新功能冻结**：严禁新增产品特性、严禁新增跨领域数据库触发器、严禁给 `Principal` 新增特权标记、严禁给 `api.Store` 巨接口新增方法。
3. **分提交、零兼容壳**：等价重构、性能调优、工具链改动分开提交；删旧方法不留转发壳子。
4. **回归锁与内存保护**：在 E4 提速落地并确认内存余量前，跑全量回归、M 档基准或 `bench-*` 前必须获取根目录 `.regress.lock`（写入 `owner.txt`：`gemini + 分支名 + 开始时间`），结束立即释放；`internal/store` 拆包前继续以 `-p 1 -parallel 2` 串行跑。
5. **隐私与工具规范**：提交信息和代码中不得出现任何个人邮箱；不做静默跳过数据库测试的假绿灯。

---

## 三、分波次详细工作计划

### Wave A：工程止血前置、E4 量化试点与清理审计（与 Codex Wave A 并行，约 2 天）

> **开工方式**：从 `v0.9-pre-hardening-baseline` (`0fbf046`) 新建 worktree `D:\Workspace\Bubble\ones\backend-eng`，拉分支 `chore/foundation-tooling-e4`（根目录文件先在工作区草拟，Sync Gate 1 统一入 Monorepo）。

| 步骤 | 工作内容 | 关键实现要点 | 硬验收标准 |
|---|---|---|---|
| **G-A1** | **可重建工具链与统一入口（W1.1）** | 1. 在 `backend/go.mod` 通过 `tool` 指令（或固定版本脚本）锁定 `staticcheck` 版本，彻底摆脱对 `backend/.dev-worktrees/metrics-verifier/staticcheck.exe` 的路径依赖；<br>2. 编写 `scripts/task.ps1` + 根目录 `Makefile`（薄转发），提供 `fmt-check` / `vet` / `lint` / `check-contracts` / `check-schema` / `check-arch`（预留） / `test-unit` / `test-pkg` / `test-all` / `bench-fast`；<br>3. `check-schema` 覆盖：隔离空库连续双加载 `0001_baseline.sql` + `check_function_bodies=on` 验证全部 71 个函数体 + [audit-postgres-schema.sql](../scripts/audit-postgres-schema.sql) + [provision-runtime.sql](../deploy/postgres/provision-runtime.sql) 对独立非特权运行角色授权与 `CheckRuntimeSchema` 检查；<br>4. 新增 `deploy/docker/backend.Dockerfile`（Go 1.25 多阶段构建，单二进制支持全部进程子命令）。 | 1. 临时改名/隔离 `.dev-worktrees` 验证全套本地命令仍零报错运行；<br>2. `check-schema` 故意改坏 1 个 SQL 函数体或给运行角色多授写权时必报错；<br>3. Docker 镜像可正常构建并运行 `ones migrate` / `ones serve`。 |
| **G-A2** | **E4 测试提速：量化拆解 + 模板库克隆 A/B 试点（W1.2）** | 1. 给 `openProjectModelTestDB` 插桩采点，量化单次及批量测试中 `CREATE SCHEMA`、首次 `Migrate`（7,138 行 DDL）、首次 `SeedDemo`（含搜索索引）、第二次校验、测试本体、`DROP SCHEMA CASCADE` 各占耗时；<br>2. 单列 `TestBaselineMigrateAndSeedIdempotencyOnPostgres` 覆盖双加载与双种子幂等性；<br>3. 在独立实验提交上实现 `TestMain` 模板库克隆原型（预装 `extensions.pg_trgm`、1 次 `Migrate`+`SeedDemo`+`ANALYZE`、断开模板库活跃连接、按测试 `CREATE DATABASE ... TEMPLATE` + 信号量限并发 + `DROP DATABASE ... WITH (FORCE)`）；<br>4. 抽取 20+ 典型测试做 A/B 对照，必覆：① 多连接重连；② `provision-runtime.sql` 运行角色授权；③ `search_schema_integration_test` 的 `pg_trgm` 隔离；④ 双事务锁/撤权竞争；<br>5. 输出 `docs/e4-speedup-pilot.md`，**依据实测收益决定是否全量切换并定出正式验收线**（6–10 分钟仅作参考目标）。 | 1. 耗时拆解数据精确到阶段占比；<br>2. A/B 试点 4 类边界零失败、无孤儿连接/残留库、16 GB 机器内存峰值可控；<br>3. 若 A/B 收益显著则合入方案，否则给出替代提速结论。 |
| **G-A3** | **GitHub Actions `ci.yml` 草案与清理前置审计（W1.4 / W1.5）** | 1. 编写 `.github/workflows/ci.yml`：**顶层 `on: [pull_request, push]` 不设 `paths:` 过滤**；内部由 `changes`（`dorny/paths-filter`）决定 `docs-check` / `frontend-check` / `backend-fast` / `backend-pg-integration` 是否运行；由**始终运行的唯一必选检查作业 `ci-gate`（`if: always()`）**汇总上报结果；`backend-pg-integration` 解析 `go test -json` 实现防静默 `SKIP` 断言；<br>2. **导出并逐文件比对 `authz-dateuser-pxdxco4a/` 的 5 个暂存文件**与 `0fbf046` 差异，写入 `docs/cleanup-audit.md`（若发现任何未合入有效修正，立即提报给 Codex/用户）；<br>3. 核查 `backend-import/`（独立仓库）无独有提交/stash、盘点 `docs/` 中指向 `.pending.log`/`.pending.md` 的所有死链及处置方案。 | 1. `docs/cleanup-audit.md` 逐项覆盖 5 个暂存文件 diff 结论、`backend-import` 核验、520+ 根目录杂物清单及 `ArnoldVolumeDemo/` 移出方案；<br>2. `ci.yml` 通过语法与逻辑检查，确认纯文档 PR 下 `ci-gate` 绿灯不挂起。 |

---

### Sync Gate 1：Monorepo 无损收编与工作区大扫除（约 0.5 天，Gemini 主导、Codex 复核）

> **前提**：Wave A（Gemini `G-A1~G-A3` + Codex `C-A1~C-A3`）均验收合入 `backend` `master`，且 `docs/cleanup-audit.md` 确认零未合入遗漏。

| 步骤 | 操作内容 | 硬验收标准 |
|---|---|---|
| **G-S1** | **整目录离线备份**（`backend/.git`、`frontend/.git`、`docs/`、`deploy/`、`scripts/`、根目录配置文件）。 | 备份可校验还原，未动原工作区前不删任何内容 |
| **G-S2** | **无损合仓为统一 Monorepo**：在临时目录初始化唯一根仓库，用“临时克隆 `git mv` 入子目录 + `git merge --allow-unrelated-histories`”无损并入 `backend/` 与 `frontend/` 全部提交历史；将 `docs/`、`deploy/`、`scripts/`、`compose.yaml`、`README.md`、`Makefile`、`.github/workflows/ci.yml`、统一 `.gitignore`、统一 `.gitattributes`（LF/CRLF 规则）纳入根仓库。 | `git log --follow backend/internal/store/store.go` 与 `git log --follow frontend/src/App.tsx` 完整保留全量历史；根目录 `git status` 干净 |
| **G-S3** | **按 `docs/cleanup-audit.md` 执行大扫除**：移出 `ArnoldVolumeDemo/`；清理 `authz-dateuser-pxdxco4a/`、`backend-import/`、`backend-plan/`、旧 worktree（`backend-authz`/`backend-search`/`backend-perf`/`backend-eng`/`backend-arch`）、`backend/.dev-worktrees/`、520+ `.authz-*`/`.tree-views-*` 杂物；修复 `rewrite-progress.md` 与 `tree-views-review.md` 中的失效 `.pending.*` 相对链接。 | 根目录干净无残留；无 Markdown 失效链接；全套 `make` 门禁在无 `.dev-worktrees` 环境下全绿 |
| **G-S4** | **GitHub 仓库与 `master` 保护验证**：推送至 GitHub，开启 `master` Branch Protection（禁止直推、仅将 `ci-gate` 设为 Required Status Check）；开 2 个验证 PR（纯文档 PR + 故意破坏契约/跳过 DB 测试 PR）。 | 纯文档 PR 秒过不挂起；故意违规 PR 必红拦截 |

---

### Wave B：平台底座、示范切片、读侧拆包、E5 可观测性与搜索 `< 400 ms`（约 2–3 周）

> **开工方式**：均在统一 Monorepo 的单独分支按切片推进（如 `refactor/platform-base`、`refactor/slice-holiday-calendar`、`refactor/query-views`、`feat/observability-otel`、`perf/search-dense-400ms`），每切片独立 PR 过 `ci-gate` 后合并。

| 步骤 | 工作内容 | 依赖前置 | 硬验收标准 |
|---|---|---|---|
| **G-B1** | **提取 `internal/platform`（W2.4）**：<br>1. `platform/db`：`TxManager`（读写事务、隔离级别、保存点、重试）、通用行扫描 helper；<br>2. `platform/config`：**按进程角色参数化配置**（`serve` / `run-workflow-jobs` / `run-automation` / `deliver-events` / `relay-events` / `project-events`），彻底替换 `cmd/ones/main.go` 中硬编码的 `MaxOpenConns(16)`、`MaxIdleConns(8)`、`HTTP Timeout(10s)`，覆盖必填校验、启动失败诊断与密钥脱敏；<br>3. `platform/errs`（标准化错误码与 E6 HTTP 状态/`details`/隐藏式拒绝/`WWW-Authenticate` 映射）、`platform/clock`、`platform/id`。 | Sync Gate 1 | 各进程角色配置单测全覆；错误码契约测试覆盖全部公共错误；`go vet`/全量回归通过 |
| **G-B2** | **首个低耦合纵向示范切片（W2.4）**：选定 `platform_holiday_calendars`（或 `planning_teams`，以 Codex 测绘报告为准），一次搬完 `internal/domain/<ctx>` + `internal/api/<ctx>`（窄接口）+ 测试 + 切 `cmd/ones`/`bench` 调用方 + 删 `store.Store` 和 `api.Store` 旧方法，**正式点亮 Codex 编写的 `make check-arch` 门禁**。 | `G-B1` + Codex 架构门禁合入 | 新包零导入 `internal/store`；旧方法彻底删除；故意引入 1 处越界依赖或越界写表时 `ci-gate` 必红 |
| **G-B3** | **可观测性三支柱 E5（W3.3，必须在 Wave C SQ-6 前完工！）**：<br>1. **OTel Metrics**（严禁高基数 tenant/member/record ID 作标签）：HTTP 请求/错误/分路由延迟、`sql.DBStats` 连接池饱和度与等待耗时、关键事务耗时、PG 锁等待/慢查询计数、`event_outbox` / `event_relay_queue` 积压与最老事件年龄、Worker 执行耗时与重试；<br>2. **OTel Distributed Tracing**：HTTP 入口关联 `X-Request-ID` 与 `trace_id`，透传至 SQL Span、Outbox 头、Kafka 消息头、Worker 与 Webhook 出站；<br>3. 升级 [deploy/observability/collector.yaml](../deploy/observability/collector.yaml) 补全 metrics + traces pipeline。 | `G-B1` | 本地 Compose 一键跑通 1 次请求从 API → DB → Outbox → Kafka → Worker 的完整 Trace 与指标采集；无高基数标签告警 |
| **G-B4** | **读侧查询包全量拆包（W3.1，`internal/query/*`）**：按切片依次迁出：`query/views`（含树形）→ `query/schedule`（甘特）→ `query/metrics` & `query/panorama` → `query/search` → `query/workitem`（列表/跨项目/导出），消费 Codex 提取的 SQL 权限谓词接口，保留同步搜索索引与批量授权，逐切片删旧 `store`/`api.Store` 方法。 | Codex 完成 SQL 权限谓词提取（`C-A2`） | 每切片过**双世界不干扰测试（含全部续页）**；详情/列表/计划/跨项目 SQL 往返数及热点执行计划无未解释退化；S 档 `bench-fast` 33 项全过 |
| **G-B5** | **独立性能单：高命中搜索 p95 `< 400 ms`**（承接第 0 棒遗留的 `611 ms → < 400 ms`）：在 `query/search` 上分析 `record_field_clocks` 聚合瓶颈，评估受控索引或等价早停边界优化，**严守“可见更新时间在截断前生效、不改变分页与游标”硬红线**，同步做全量初建索引交替采样确认写入维护成本。 | `G-B4` 中的 `query/search` | M 档 7 项搜索全达标（高命中 `< 400 ms`）、51 组黄金等价与隐藏数据变化前后整段翻页不干扰全过、创建/更新写入开销回归在阈值内 |

---

### Wave C：SQ-6 压测护航与性能诊断（配合 Codex Wave C，约 1–2 周）

> **前提**：Codex 完成事件提交顺序改造与通知合并并发解耦（**签收单 B** 通过），Gemini 的 E5 OTel 锁等待/连接池指标已就位。

| 步骤 | 工作内容 | 硬验收标准 |
|---|---|---|
| **G-C1** | **升级 `internal/bench` 与压测场景扩充**：将 `bench-seed` / `bench-run` / `bench-write` / `bench-fast` 全面切到拆包后的新模块入口；在 `bench-write` 中新增“高频并发通知合并 vs 标已读”与“后台自动化并行消费期间前台写入延迟”采样维度。 | `ones_bench` 校验护栏保留；S 档与 M 档造数校验和与基线一致 |
| **G-C2** | **SQ-6 四批次独立压测、观测取证与全量对账**：对 Codex 交付的 4 批降锁分支逐批在 `ones_bench` 持锁独占跑 M 档 `single_project_50w` 与 `multi_project_200w`，采集吞吐、p50/p95/p99、`pg_locks` 锁等待热点、OTel 连接池等待、后台队列排空耗时及审计/事件/通知/自动化全量对账，产出每批对比报告存入 `docs/perf/`，协助定位任何锁热点转移（如从 `projects` 转移至 `project_members` 或 `event_relay_streams`）。 | 最终**签收单 C**：死锁 = 0、意外错误 = 0、全量对账 100% PASS，附实测吞吐与延迟改善对比报告 |

---

### Wave D：基础设施底座、微服务部署拓扑与前端 SDK 自动化（约 2–3 周）

| 步骤 | 工作内容 | 依赖前置 | 硬验收标准 |
|---|---|---|---|
| **G-D1** | **统一后台任务框架（`internal/platform/jobs`，W4.1）**：抽象公共任务运行引擎（租约 Lease 与心跳续期、超时回收、指数退避重试、最大重试入死信 DLQ、优雅取消、按角色独立并发上限与背压、OTel 指标）；保留各业务自有参数表与结果表，先用 `record_import` 与 `workflow_upgrade` 两类任务完成等价试点，再统一接入其余 `workflow_jobs`、`automation_worker` 与 `webhook_delivery`。 | Wave C 完成 | 进程强杀重启、多实例重复认领、运行中取消均不改变最终业务结果；无任务饿死或重复副作用 |
| **G-D2** | **附件外部网盘式文件服务适配（`internal/platform/filestore`，W4.2）**：设计外部文件服务适配器接口（含本地轻量 mock / MinIO 兼容适配器）；`project_attachments` 去掉 `BYTEA` `content` 与项目 250 MiB `SUM` 配额锁，改为两阶段上传（申请凭证 → 直传 → 绑定）+ 孤儿回收任务；下载改为核心实时鉴权后签发约 **60 秒**短时签名地址（安全与撤权双口径由 Codex 联合验收）。 | Wave C 完成 | 失败注入（已传文件但 DB 事务回滚）触发孤儿回收；全量回归与附件集成测试全过 |
| **G-D3** | **前端 OpenAPI → TypeScript SDK 自动生成与漂移门禁（W4.4）**：在**第 2 棒/Wave B 契约冻结后即可并行启动**——引入 `openapi-typescript`（或等价工具）从 `contracts/`（`openapi.yaml`）自动生成 `frontend/src/api/generated/`，接入 GitHub Actions `frontend-check` 漂移检测，逐步替代 3,005 行手写 `frontend/src/api.ts`，并搭建核心主链路（空间/项目定义 → 工作项 → 流程 → 视图）对齐骨架。 | Sync Gate 1 + OpenAPI 契约冻结 | 重新生成零 diff；手写旧 API 客户端有序退场；`tsc -b && vite build` 在 CI 全绿 |
| **G-D4** | **独立服务部署拓扑与 `go.work` 预备（W4.3）**：完成 `ones-dispatcher`（独立出站隔离域，限流熔断防 SSRF）与 `ones-import-worker`（重型批处理独立容器）的部署清单与 Compose 拓扑；启用根目录 `go.work`、`libs/go/`（事件信封/签名/OTel 公共模块）与 `services/ones-im-gateway/` 空骨架，准备迎接后续阶段五 IM 集成。 | `G-D1` + Codex 契约审查 | `services/ones-im-gateway` 编译验证无法 import `backend/internal/...`；多容器本地联调通过 |

---

## 四、交付清单与审核约定

每完成一个波次或独立切片，Gemini 须提供以下审核材料（写入对应交付记录并同步更新 `docs/rewrite-progress.md`）：
1. 分支名、提交号与验证树 SHA；
2. `make` / `ci-gate` 完整验证结果（真实 PG 集成测试零跳过、空库双加载、71 个 SQL 函数体、`go vet`、`staticcheck`）；
3. 涉及性能或测试耗时的改动，必须附带**同机受控 A/B 实测对比表**（`docs/e4-speedup-pilot.md`、`docs/perf/*.md`）；
4. 不直接提交或合并 `master`，审核通过后再合入。
