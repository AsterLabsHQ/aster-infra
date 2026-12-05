# Ones 底层基座夯实专项规划（阶段 8.5 + 阶段九执行主纲）

> **编制日期**：2026-12-03（**2026-12-04 v1.1 修订**：已吸收 Codex 基于最新源码的复核意见，更新 `feature/views` 最终提交 `984c768`、搜索分页正确性、通知合并并发依赖、清理前置校验、GitHub Actions 聚合门禁、E4 量化试点、SQL 权限谓词提取与附件撤权双口径）
> **开工基线**　本地 `master` 已合入授权、树形视图与搜索优化。冻结提交为 `0fbf046`，标签为 `v0.9-pre-hardening-baseline`。阶段 8.5 从下文第 1 棒开工。
> **并行分工执行计划**（2026-12-05）：[Gemini 执行计划](plan-gemini-foundation.md)（工程底座、E4 试点、Monorepo 合仓清扫、`internal/platform`、读侧 `query/*`、OTel 可观测性、SQ-6 压测与基础设施） · [Codex 执行计划](plan-codex-foundation.md)（全仓测绘、SQL 权限谓词提取、架构门禁、核心写侧拆包与 `usecase`、事件顺序与通知并发解耦、SQ-6 降锁与安全验收）。
> **核心决策**：本轮收口合并后**全面冻结新功能开发**，集中精力按本规划夯实底层基座，向**高内聚低耦合、领域驱动（DDD）、可平滑演进的微服务架构**迈进。
> **与既有文档的关系**：本规划吸收并整合 [architecture-review.md](./architecture-review.md)（含第七节评审定稿）、[phase9-design-review-codex.md](./phase9-design-review-codex.md) 与 [next-phase-plan.md](./next-phase-plan.md)，并补齐了代码实查与 Codex 复核中暴露的关键工程与并发风险。执行期如与早期草案冲突，以本规划为准。

---

## 一、现状基线与冻结红线

### 1.1 现状快照（截至 2026-12-04，基于 `master` `cd95099` 与 `feature/views` `984c768`）

| 维度 | 实测基线 | 主要痛点 |
|---|---|---|
| **代码形态** | `backend/internal/store` 单包 **468+ 正式文件（11 万+ LOC，占后端 >80%）+ 539+ 测试文件（10 万+ LOC）**；`internal/api` 单包依赖 ~390+ 方法的巨型 `api.Store` 接口 | 无物理限界上下文边界；写入路径与 `appendEventWithChanges` 聚集大量跨域硬编码回调；SQL 行/字段权限谓词仍在 `store` 内 |
| **数据库规模** | `feature/views` (`984c768`) 基线已达 **7,138 行 SQL：178 张应用表（含 `schema_migrations` 共 179 表）、71 个 PL/pgSQL 函数、56 个触发器、387 条外键** | 跨领域业务触发器与 387 条跨表外键形成隐式强耦合，是拆包和未来拆微服务的最大障碍 |
| **并发瓶颈** | `store.go` 普遍持有 `FOR UPDATE OF p, m` 项目排他锁；M 档压测 `single_project_50w` 仅 **12.5 ops/s（p95 5,235 ms）**，`multi_project_200w` p95 **1,310 ms** | **`event_outbox.position` 消费水位**与**未读通知合并/标已读（`member_notification_merge.go`）**均隐式依赖项目排他锁；不先解耦这两条路径无法安全降锁 |
| **测试耗时** | `openProjectModelTestDB` 在 `internal/store` 中被调用 **472 次**，每次新建 schema 并执行首次 7,138 行基线 DDL + 首次 `SeedDemo`（第二次迁移仅校验 checksum、第二次种子检测已存在即跳过）；`984c768` 全量回归 **Store 854 项（1,352s）+ API 339 项（230s）≈ 26 分钟** | 反馈周期过长，且 16 GB 单机内存被迫靠 `.regress.lock` 文件串行排队；需先量化拆解建库/DDL/种子/测试本体耗时再决定投入 |
| **仓库与工程化** | 根目录 `d:\Workspace\Bubble\ones` **无 `.git`**，`docs/`、`deploy/`、`scripts/`、`compose.yaml`、`README.md` 全部未入版本控制；根目录堆积 **520+ 临时文件/补丁/日志**、独立仓库 `backend-import/`、含未交付暂存改动的 `authz-dateuser-pxdxco4a/`，且现有门禁脚本依赖 `backend/.dev-worktrees/metrics-verifier/staticcheck.exe`；全仓**无 CI、无 `Makefile`、无 `Dockerfile`** | 文档与部署脚本裸奔无回溯；工具链不可独立重建，规范缺乏自动门禁 |
| **运行与观测** | `cmd/ones/main.go` 硬编码 `MaxOpenConns(16)` / `MaxIdleConns(8)` / HTTP `Timeout(10s)`；Kratos v3 仅作 HTTP 路由壳子；仅有 JSON 访问日志，缺少 Metrics 与 Trace | 无法按进程角色独立调优；多进程/未来多服务排障缺乏锁等待、池等待与全链路 Trace |
| **前后端状态** | `frontend/` 停留在 `2026-11-29`（手写 3,005 行 `src/api.ts`），落后后端 6+ 个大阶段（301+ OpenAPI 路径） | 契约手工维护，前后端断层持续扩大 |

### 1.2 夯实期「新功能冻结令」

自第 0 棒合入 `master` 起，直到第 3 棒核心验收签收前，执行以下冻结纪律：
1. **停止新增业务域与产品功能**（不再往 `internal/store` 或 `0001_baseline.sql` 塞新产品特性）；
2. **禁止新增跨领域数据库触发器**、**禁止在 `Principal`/主体模型上新增特权标记**、**禁止给 `api.Store` 巨接口新增方法**；
3. **等价重构、安全/授权修正、存储变更、并发语义变更必须分提交、分验收**，不留旧函数转发壳子；
4. 所有阶段性合并单元均须在**真实 PostgreSQL 17** 上通过全量回归，严禁跳过必跑集成测试。

---

## 二、目标架构：微服就绪的 DDD 模块化内核 + 有选择的独立微服务

### 2.1 架构定调

鉴于工作项、流程运行时、计划表、评审门禁之间存在**同事务强一致（含保存点局部回滚）**，以及列表、树形、全景、度量、搜索依赖**同一读快照下的 SQL 集合权限谓词与不干扰安全契约**，当前**不直接把核心域拆成十几个分布式服务**，而是采取**双轨演进架构**：

1. **核心事务集群 `ones-core`**：先建成**强物理边界、零越界写表、契约驱动的 DDD 模块化单体（Modular Monolith）**；每个限界上下文只通过显式 Contract（DTO / 命令 / 错误码 / 领域事件）对外交互，进程内先直调，未来随业务/团队规模扩张可无缝套 Kratos gRPC/Protobuf 拆出独立服务。
2. **边缘与异构支撑域**：对安全边界独立、外网 I/O 异构、资源画像差异大的能力，**明确拆为独立微服务（Macro-services）**，通过 Kafka 事件总线与签名内部 API/委托令牌协作。

### 2.2 目标服务与分层拓扑

```mermaid
flowchart TD
    Client["Web 工作台 / OpenAPI 客户端 / 外部 IM 回调"] --> APILayer

    subgraph Core["ones-core（强边界 DDD 模块化单体 · 多进程角色可独立扩缩）"]
        APILayer["L5 API 子包层: internal/api/{context}<br/>路由注册 · 凭据边界 · 窄接口 · OpenAPI/权限契约校验"]
        AppLayer["L4 读写分离层:<br/>写侧 usecase（显式事务编排） | 读侧 query（视图/树形/度量/全景/搜索）"]
        DomainLayer["L3 限界上下文领域包（各自拥有表归属，禁止越界写他域表）:<br/>identity · definition · workitem · planning · review · crossspace · automation · notification · openplatform · importexport"]
        KernelLayer["L2 共享内核:<br/>internal/authz（主体/权限点/集合谓词） · internal/eventkit（事件目录/提交序发件箱）"]
        PlatformLayer["L1 技术底座:<br/>internal/platform（Tx单元/按角色配置/DB连接池/错误目录/OTel指标与链路/统一任务框架）"]

        APILayer --> AppLayer
        AppLayer --> DomainLayer
        DomainLayer --> KernelLayer
        KernelLayer --> PlatformLayer
        AppLayer --> KernelLayer
    end

    PlatformLayer --> PG[("PostgreSQL 17<br/>单库 · 按模块登记表归属 · 逐步去业务触发器")]
    KernelLayer --> Kafka[("Kafka 事件总线<br/>Outbox 事务发件箱保证不丢")]

    Kafka --> IMGW["ones-im-gateway（独立服务）<br/>飞书/企微/钉钉 SDK · 验签 · 限流 · 卡片回调"]
    IMGW -->|"委托令牌 / 签名内部 API"| APILayer

    Core -->|"核心鉴权 + 60s 短时签名凭证"| FileSvc["外部网盘式文件服务<br/>（替代 PG BYTEA 附件存储）"]

    Kafka --> Dispatcher["ones-dispatcher（独立出站隔离域）<br/>Webhook 推送 · 自动化外网动作 · 熔断防 SSRF"]
    Core -.->|"重型批处理独立弹性池"| ImportWorker["ones-import-worker<br/>大文件 Excel/CSV 流式导入"]
    Kafka -.->|"中期/远期按需外拆预留"| Future["ones-analytics（读副本报表） / ones-iam / ones-search（ES）"]
```

### 2.3 限界上下文与依赖方向铁律

| 层级 | 包路径 | 职责范围 | 允许依赖 |
|---|---|---|---|
| **L1 技术底座** | `internal/platform/...` | 数据库连接池与 `TxManager`、按角色配置、时钟与 UUIDv7、标准错误目录、OTel Metrics/Tracing、通用后台任务框架 | 标准库与第三方基础设施库（零业务依赖） |
| **L2 共享内核** | `internal/authz`<br>`internal/eventkit` | **仅放契约与求值语义**：主体类型、权限点目录、集合谓词构造、事件目录与事务发件协议、审计归因信封。**不放业务表 CRUD 或配置治理** | L1 |
| **L3 领域模块** | `internal/domain/<ctx>`<br>`identity` / `definition` / `workitem` / `planning` / `review` / `crossspace` / `automation` / `notification` / `openplatform` / `importexport` | 各自维护聚合不变量、本域表读写、本域校验与窄操作；模块间**禁止循环依赖**，禁止直接 `INSERT/UPDATE/DELETE` 他域表 | L1、L2，及白名单允许的极少量单向读契约 |
| **L4 应用与查询** | `internal/usecase/...`<br>`internal/query/...` | **`usecase`**：持有顶层事务与保存点，按显式顺序编排跨域强一致命令（如“完成节点”“发起评审问题”“批量导入行”）；<br>**`query`**：按受众组织的只读查询（列表、树形、甘特、度量、全景、搜索、导出），直接组合登记表事实与 `authz` 谓词，拥有完整 SQL 执行计划 | L1、L2、L3 |
| **L5 接入与组装** | `internal/api/<ctx>`<br>`cmd/ones` | HTTP 路由与 DTO 转换（各子包只依赖窄接口，向组合根汇总路由和权限绑定）；进程角色组装（`serve` / `run-workflow-jobs` / `run-automation` / `deliver-events` / `relay-events` / `project-events` / CLI） | L1–L4 |

---

## 三、分棒实施路线图（共 5 棒，分棒独立签收）

```mermaid
flowchart LR
    B0["第 0 棒<br/>多线收口合并<br/>与基线冻结<br/>(1-2天)"]
    B1["第 1 棒 (阶段8.5)<br/>工具可重建 + E4试点<br/>Monorepo清扫与CI门禁<br/>(2-3天)"]
    B2["第 2 棒 (阶段9-上)<br/>全仓测绘 + SQL谓词提取<br/>首个切片与架构门禁<br/>(1周)"]
    B3["第 3 棒 (阶段9-中)<br/>读写分离 + 用例层 + 去触发器<br/>事件与通知并发 → SQ-6<br/>(3-4周)"]
    B4["第 4 棒 (阶段9-下)<br/>统一任务 + 外部网盘<br/>微服务契约 + 前端SDK<br/>(2-3周)"]

    B0 --> B1 --> B2 --> B3 --> B4
```

---

### 第 0 棒：多线收口合并、搜索正确性整合与基线冻结（1–2 天）

#### 0.1 推荐合并顺序（最小化冲突面）

当前三线基于 `master` (`cd95099`) 的实查关系：
- `feature/authz`（最终提交 `969675d`）已完结，改动覆盖全仓数百文件；
- `feature/views`（最终提交 `984c768`，M 档树形与排期基准全通过，见 [tree-views-review.md](./tree-views-review.md)）已完结，直接堆叠在 `feature/authz` 之上；
- `feature/search-perf`（`72cfc0c`，5 笔提交）仅改动 **10 个文件**，与 `feature/views` 重叠的仅有 **5 个文件**：
  1. `internal/store/global_search.go`
  2. `internal/store/global_search_records.go`
  3. `internal/store/global_search_benchmark_test.go`
  4. `internal/store/global_search_integration_test.go`
  5. `internal/store/migrations/0001_baseline.sql`

按以下顺序推进本地 `master`，搜索在集成分支验收后推进主分支。
1. **`feature/authz` (`969675d`) 已快进合入 `master`。**
2. **`feature/views` (`984c768`) 已快进合入 `master`。** 包含阶段十第 1–5 步。
3. **`feature/search-perf`（5 笔提交）已通过 `integration/search-hardening` 合入 `master`。** 双亲合并提交 `0fbf046` 保留两条提交历史，复用搜索优化时先验证分页语义。
   - **硬性语义边界**（见 `global_search.go:378`）：**授权可见性与调用者可见的更新时间（`record_field_clocks`）直接决定哪些工作项入页、如何排序、以及续页游标从何继续**，因此**必须在 `LIMIT` 截断之前生效**，绝不能简单推迟到 `limit+1` 取页后才校验；除非为新的早停/分档算法给出严格等价性证明（证明其不改变任何页集合、排序、总数与游标）。
   - **取页后可延迟加载的内容**：仅限于**展示载荷**（摘要正文片段、高亮、`matchedScopes` 详情等不影响入页和排序的字段）。
   - **索引与计划优化保留**：保留 `search_documents_title_prefix`、`search_documents_work_item_scope` 项目下推、`force_custom_plan` / `jit = off` 以及短拼音阈值修复（`330fb76`）。
   - **验收口径分离**：鉴于旧 `master`（`cd95099`）上两个高命中场景本身已为 `909.60 ms` / `879.46 ms`（见 [authorization-review.md](./authorization-review.md)），第 0 棒合并验收以**分页等价、隐藏数据变化前后的整段翻页不干扰、且相比 `feature/views` 无退化**为准；将叠加 `record_field_clocks` 后的高命中 `< 400 ms` 登记为**独立的性能优化目标**，不卡死基线冻结。
4. **已在 `0fbf046` 建立本地标签 `v0.9-pre-hardening-baseline`。** 基座专项从这里开始冻结新增业务功能。

#### 0.2 退出验收标准
- [x] `feature/authz` (`969675d`)、`feature/views` (`984c768`)、`feature/search-perf` 的成果在 `master` 可追溯，关联分支无待合入工作。
- [x] 隔离 PostgreSQL 全量回归零失败，必跑测试零跳过。双空库、全部 71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。
- [x] 搜索专项验证隐藏数据变化前后的完整分页与黄金等价结果。M 档和 S 档记录见下一节，高命中 p95 `< 400 ms` 转入独立性能任务。

#### 0.3 搜索整合实测

对照 `feature/views` 的提交 `984c768` 与集成树 `e403ea6a91262c764f2d68c8ff4dbcb272104c38`。双方使用 PG 17.7 和同一套 M 档夹具，共 20 万工作项、200 个项目，检索成员有 100 个项目的权限。两次运行均生成 480,756 条搜索片段。每项使用 5 次预热、40 次计时。

| 搜索场景 | 基线 p95 | 集成 p95 |
|---|---:|---:|
| 短标题联想 | 53.13 ms | 43.74 ms |
| 拼音首字母联想 | 88.77 ms | 44.80 ms |
| 标题搜索 | 198.67 ms | 46.81 ms |
| 正文搜索 | 236.21 ms | 63.70 ms |
| 评论搜索 | 193.93 ms | 38.09 ms |
| 高命中全局首屏 | 1,137.85 ms | 611.26 ms |
| 高命中工作项首屏 | 1,100.00 ms | 611.46 ms |

七项对照均无超时。首轮的短标题查询多做了项目范围预取及计划切换，最终改为直接使用已授权项目的关联与前缀索引。长查询保留项目范围下推、自定义计划及短拼音阈值修正。两份原始黄金结果保持一致，新增完整翻页对照验证成员与应用的结果、总数、返回匹配范围和游标。

高命中 p95 `< 400 ms` 作为独立性能任务，优化前后都要通过可见时间排序与分页对照。1 万条索引重建为 3.68 秒对 3.68 秒，全量初建索引为 66.91 秒对 96.75 秒。全量初建需要同机交替采样，确认新增索引的写入维护成本。

同一创建接口的 1,000 次写入样本在基线两轮分别为 28.03 秒和 41.78 秒，p95 分别为 42.98 毫秒和 70.80 毫秒。最终集成树为 37.62 秒，p95 为 54.90 毫秒，落在两轮基线区间内。

最终集成树的隔离 PostgreSQL 全量回归通过。Store 共 862 项，858 项通过、4 项按需性能用例跳过，用时 1,359.884 秒。API 339 项全部通过，用时 228.924 秒。所有必跑用例均执行。双空库加载通过，基线含 179 张表，71 个 SQL 函数体通过校验，`go vet` 与 Staticcheck `U1000` 通过。M 档另行执行了读搜索和创建写入基准。

S 档 `bench-fast --seed=42 --duration=2s` 覆盖 13 个场景、33 个适用身份组合，全部通过，总耗时 123.35 秒。S 档报告生成于提交前，报告头取的是当时的 `HEAD` `984c768`。运行前后均核对暂存树 `e403ea6a…`，与冻结提交的源码树一致。其他按需验证中，补充拼音与隔离压测、更新写入压测和 Webhook 归档恢复演练保留原有启动条件。

---

### 第 1 棒（阶段 8.5）：工具可重建、测试提速试点、Monorepo 收编与工程闭环（2–3 天）

> **核心顺序原则（Codex 复核修正）**：**先让本地验收工具可独立重建（脱离 `.dev-worktrees` 里的旧可执行文件）+ 同步完成 E4 耗时拆解与 A/B 试点，再执行 Monorepo 合仓与工作区清扫**，避免清扫前误删工具依赖或未比对的暂存改动。

#### W1.1 先立门禁与可重建工具链（E1 / E3 / E6）

1. **工具版本固定与独立可重建（清扫前必做）**：
   - 现有部分门禁脚本硬引用了 `backend/.dev-worktrees/metrics-verifier/staticcheck.exe`；在任何清理动作之前，先通过 `backend/go.mod` 的 `tool` 声明（Go 1.24+ 原生支持）或固定版本脚本统一托管 `staticcheck` 与 linter 工具，做到**任意干净环境零手工拷二进制即可复现**。
2. **统一任务入口**：提供跨平台 `scripts/task.ps1` + 根目录 `Makefile`（薄转发，Windows/Linux 一致），覆盖：
   - `make fmt` / `make fmt-check`（`gofmt` 检查）
   - `make vet`（`go vet ./...`）
   - `make lint`（固定版本 `staticcheck`；先保留 `U1000` 强门禁，再评估全量规则存量后单开提交清零）
   - `make check-contracts`：运行 `TestOpenAPIMatchesRegisteredRoutes`、`TestGeneratedPermissionDocumentMatchesCatalog`、`TestPermissionCatalogHasUnambiguousDecisionPoints`、`TestAuthorizationProcessCatalogMatchesCommands`、`TestAuthorizationWorkflowWorkerCatalogMatchesRunner`
   - `make check-schema`：在隔离临时库执行**空库连续双加载基线** + `check_function_bodies=on` 验证全部 71 个函数体 + 运行 [audit-postgres-schema.sql](../scripts/audit-postgres-schema.sql) + 验证 [provision-runtime.sql](../deploy/postgres/provision-runtime.sql) 对独立非特权运行角色的授权和 `CheckRuntimeSchema` 就绪检查
   - `make check-arch`（第 2 棒接入内容）：包依赖方向 + 表写归属守护测试
   - `make test-unit`（零外部依赖秒级单测）
   - `make test-pkg PKG=./internal/...`（单包隔离 PG 集成测试）
   - `make test-all`（全量回归，支持自动获取/释放独占锁，防 OOM）
   - `make bench-fast`（S 档快速性能回归）
3. **多阶段 `Dockerfile`**：在 `deploy/docker/backend.Dockerfile` 提供可复现的 Go 1.25 多阶段构建镜像（精简 runtime 镜像，入口为 `/usr/local/bin/ones`，通过启动参数切换 `serve` / `run-workflow-jobs` / `run-automation` / `deliver-events` / `relay-events` / `project-events` / `migrate`）。
4. **E6 错误码契约目录化**：冻结 HTTP 状态码、错误 `code`、`details` 结构、隐藏式拒绝（`404` 掩蔽）与 `WWW-Authenticate` 响应头，纳入契约测试。

#### W1.2 测试提速专项（E4，先量化拆解 + A/B 试点，再定投入与验收线）

**实查现状**：[postgres_integration_test.go](../backend/internal/store/postgres_integration_test.go#L31-L60) 中的 `openProjectModelTestDB` 在 `internal/store` 中被调用 **472 次**，每次新建 schema 并循环两次调用 `Migrate` + `SeedDemo`。核对 [migrate.go](../backend/internal/store/migrate.go#L41-L69) 可知，**第二次 `Migrate` 仅核对校验和、第二次 `SeedDemo` 检测到已有数据即跳过导入与搜索索引重建**，因此真正耗时来自 **472 次重复执行 `CREATE SCHEMA` + 首次 7,138 行基线 DDL + 首次 `SeedDemo` 与搜索索引 + 测试本体**。

**三步推进策略**：
1. **第 1 步：量化拆解（先拿数据再投入）**：给 `openProjectModelTestDB` 临时插桩采点，量化单次及全量回归中 `CREATE SCHEMA`、首次 `Migrate`、首次 `SeedDemo`、第二次校验、测试本体及 `DROP SCHEMA CASCADE` 各自占比，确认真实大头。
2. **第 2 步：模板库克隆小范围 A/B 试点**：
   - 将“双次迁移与双次种子幂等性”收拢为独立专测，其余测试只在必要时跑一次；
   - 在 `TestMain` 试点创建一次模板数据库（预装 `extensions.pg_trgm`、1 次 `Migrate` + `SeedDemo` + `ANALYZE`，随后确保模板库**零活跃连接**以遵守 PostgreSQL `CREATE DATABASE ... TEMPLATE` 约束），每测试克隆独立库并在结束后 `DROP DATABASE ... WITH (FORCE)`，以并发信号量控制活跃库数适配 16 GB 内存；
   - **A/B 试点必覆 4 类边界**：① 多连接并发与重连；② `provision-runtime.sql` 运行角色授权与 `CheckRuntimeSchema`；③ `pg_trgm` 在 `extensions` schema 的隔离性（`search_schema_integration_test`）；④ 锁竞争与提交可见性测试。
3. **第 3 步：根据实测定验收线**：将单包压缩至 **6–10 分钟**作为参考目标，**正式验收线以 A/B 实测收益与稳定性为准**；第 3 棒拆包后，改动单模块可进一步降至 **1–2 分钟**级别。

#### W1.3 Monorepo 工程化架构与无损收编

当前根目录 `d:\Workspace\Bubble\ones` 无 `.git`，`backend/` 和 `frontend/` 各自建库，导致 `docs/`、`deploy/`、`scripts/`、`compose.yaml`、`README.md` 完全裸奔。结合“DDD + 微服务演进 + 前后端契约联动”目标，工程整体正式向 **Monorepo** 收敛。

**1. 渐进式目标目录布局（先合仓保稳定，再随阶段九/微服务平滑归位）**

```text
ones/                          # 唯一根 Git 仓库（master 受保护，禁止直推）
├── .github/workflows/         # GitHub Actions（始终运行的汇总门禁 + 内部路径分流）
├── contracts/                 # 契约唯一真相源（第 2-4 棒逐步汇聚：openapi/、events/、permissions/、proto/）
├── backend/                   # 核心服务 ones-core（单 go.mod，内部按 L1-L5 强边界分包；待独立服务起盘后可并入 services/）
├── services/                  # 独立微服务孵化区（第 4 棒/阶段五启用：im-gateway/、dispatcher/、import-worker/）
├── libs/go/                   # 跨服务共享的稳定 Go 公共包（启用 go.work 后承载事件信封、签名、OTel 封装）
├── frontend/                  # React/Vite 工作台（第 2 棒后自动消费 contracts/ 生成的 TS SDK）
├── deploy/                    # docker/、observability/、postgres/
├── scripts/                   # acceptance/、archmap/、task.ps1
├── docs/                      # arch/、perf/、主纲与评审记录
├── Makefile                   # 统一跨平台工程入口
├── go.work                    # 多独立微服务起盘时启用 Go Workspace
└── compose.yaml
```

**2. Go 模块策略（避免“过早多 `go.mod` 地狱”与“代码越界引用”）**
- **第 1–3 棒（夯实 `ones-core` 阶段）**：核心域维持**单个 `backend/go.mod`**，由 `go list` 架构门禁 + 表写归属检查强制 L1–L5 边界，避免频繁跨 module 改版本号的维护税；
- **第 4 棒起（孵化 `services/ones-im-gateway` 等独立微服务时）**：启用根目录 **`go.work`**，每个独立服务各自独立 `go.mod`，跨服务复用代码仅允许通过 `libs/go/*` 与 `contracts/` 暴露——编译器天然阻止独立服务导入 `backend/internal/...`。

**3. 无损合仓操作步骤（保留前后端完整 Git 历史）**
1. **先做整目录离线备份**（归档 `backend/.git`、`frontend/.git`、`docs/`、`deploy/`、`scripts/`）；
2. 在新建的临时合并目录中初始化统一根仓库 `ones`：
   - 采用“临时克隆 `git mv` 入子目录 + `git merge --allow-unrelated-histories`”分别无损并入 `backend/` 与 `frontend/` 全部提交历史；
   - 将根目录的 `docs/`、`deploy/`、`scripts/`、`compose.yaml`、`README.md`、`.gitignore`、`.gitattributes` 作为独立提交纳入同一仓库；
   - 统一 `.gitattributes`（强制 `*.go`、`*.sql`、`*.yaml`、`*.md`、`*.sh`、`*.ts`、`*.tsx` 使用 `LF`，`*.ps1` 使用 `CRLF`），杜绝跨平台换行噪声；
   - 完善根目录 `.gitignore`（屏蔽 `.ones-*`、`.regress.lock/`、`*.pending.*`、`*.tmp.*`、构建产物、IDE 缓存）；
3. 核验 `git log --follow backend/internal/store/store.go` 与 `git log --follow frontend/src/App.tsx` 均能完整追溯历史后切换工作区，并**在单独分支上继续后续工程化改造**。

#### W1.4 工作区大扫除清单（须在 W1.1 工具独立可重建后执行）

清理前先做两项安全核对：
1. **[rewrite-progress.md](./rewrite-progress.md) 与 [tree-views-review.md](./tree-views-review.md) 中存在约 20+ 处指向根目录 `.pending.log` / `.pending.md` 的相对链接**：确认关键数据摘要已保留在正文后，统一清理失效相对链接（或极少量关键报告归档至 `docs/archive/` 后更新链接），不把原始大日志入库。
2. **`authz-dateuser-pxdxco4a/` 含 5 个已暂存改动（`AM`）且与已交付分支存在差异**：**清理前必须先导出完整 diff 并逐文件比对 `master`（合并后）**，确认其中每处改动均已被覆盖或另有记录后再移除。

| 待清理对象 | 实查现状 | 处理方式 |
|---|---|---|
| `authz-dateuser-pxdxco4a/` | 无提交孤儿库，含 **5 个与交付分支不同的暂存文件** | **先导出 patch 并逐项与合并后 `master` 比对确认无漏改**，再删除 |
| `backend-import/` | **独立 Git 仓库（非 worktree）**，`HEAD = cd95099` | 核对无独有提交、stash 或未提交改动后直接移除目录（不走 `git worktree remove`） |
| `backend-perf/`、`backend-search/`、`backend-authz/` | `backend` 的 Git worktree | 待第 0 棒全部合入 `master` 后，执行 `git worktree remove` + `git worktree prune` |
| `backend-plan/` | 空目录 | 直接删除 |
| `backend/.dev-worktrees/`（`metrics-verifier`、`notification-verify`） | 嵌套历史 worktree（被旧脚本引用其中的 `staticcheck.exe`） | **在 W1.1 完成固定版本工具可重建且所有脚本不再引用该路径后**，再移除清理 |
| `.authz-*` / `.tree-views-*` / `.az7qa-*` / `.metrics-claude-*` | 约 **520+ 项**临时目录、补丁、脚本与日志 | 核对无未提交有效代码并修正文档死链后全部删除 |
| `ArnoldVolumeDemo/` | 与本项目无关的 Maya/EXR 3D 素材目录 | **已确认无关**：移出本仓库目录，不纳入 Ones Monorepo |

#### W1.5 CI 流水线（E2，已定：GitHub Actions + 始终运行的聚合门禁 + 主分支保护）

新增 `.github/workflows/ci.yml`（本地 `Makefile` / `scripts/task.ps1` 跑同款检查），并开启 GitHub **`master` 分支保护**（禁止直推与 force-push，强制 PR + 必选检查全绿）。

**关键避坑设计（GitHub 必选检查规则）**：**严禁在携带 Required Status Checks 的工作流顶层 `on: pull_request` 上配置 `paths:` / `paths-ignore:`**（否则纯文档 PR 会跳过整个工作流，导致必选检查永远挂起无法合并）。采用以下标准结构：
1. **顶层触发无路径过滤**（`on: [pull_request, push]`），首作业 `changes`（`dorny/paths-filter`）秒级识别改动路径；
2. **工作流内部按路径条件决定各重型作业是否运行**：
   - `docs-check`：改 `docs/**` / `README.md` 时运行文档结构与链接检查；
   - `frontend-check`：改 `frontend/**` 或 `contracts/**` 时运行 `tsc -b && vite build` 及 OpenAPI → TS SDK 漂移检查；
   - `backend-fast`：改 `backend/**` / `contracts/**` / `deploy/**` / `scripts/**` 时运行 `fmt-check` + `vet` + `lint` + `check-contracts` + `check-arch` + `test-unit`；
   - `backend-pg-integration`（启动 `postgres:17-alpine` service）：同上路径变化时运行 `check-schema`（空库双加载 + 71 个函数体 + 运行账号授权脚本）与全量 Go 集成测试，并加入**防静默跳过断言**（解析 `go test -json`，白名单按需压测/恢复演练之外任何数据库集成测试出现 `SKIP` 直接判失败）；
3. **唯一必选检查作业 `ci-gate`（`if: always()`，`needs: [changes, docs-check, frontend-check, backend-fast, backend-pg-integration]`）**：始终运行，核对每个子作业结果均为 `success` 或因路径过滤合法 `skipped` 后上报绿灯；GitHub Branch Protection 只将 **`ci-gate`** 设为 Required Status Check，既省算力又杜绝文档 PR 卡死。

#### 第 1 棒退出验收标准
- [ ] 本地门禁工具链完全可重建（脱离 `.dev-worktrees/metrics-verifier/staticcheck.exe`），新人按 `README.md` 一条命令跑通全套检查；
- [ ] 产出 E4 耗时拆解与模板库克隆 A/B 试点对比报告（含多连接重连、运行角色授权、`pg_trgm` 隔离与内存峰值），定出正式验收线；
- [ ] `authz-dateuser-pxdxco4a` 5 个文件完成导出比对，根目录成为统一干净 Monorepo，前后端历史可追溯，无死链；
- [ ] GitHub Actions `ci-gate` 经实测：纯文档 PR 秒过不挂起；故意注入 1 处越权/契约不一致/跳过数据库测试时必红。

#### 开工批次与交付顺序

| 批次 | 依赖 | 交付与验收 |
|---|---|---|
| W1-A · 本地门禁 | 第 0 棒冻结提交 | 固定 Go 和 Staticcheck 工具版本，先接通格式、静态检查、契约、双空库、运行角色及全量回归。用干净工作树重建工具和运行门禁。单独模拟数据库地址缺失，确认必跑集成测试跳过时门禁返回失败。 [Go 工具依赖说明](https://go.dev/ref/mod#go-mod-file-tool) |
| W1-B · 测试提速试点 | 与 W1-A 使用同一份冻结源码 | 选 20 个代表性 Store 用例，用同一 PG17 镜像、并发和种子测旧夹具与模板库，分别记录初始化、种子、测试、清理耗时和内存峰值。覆盖连接池重连、运行角色、`pg_trgm` 和锁可见性，依据试点决定全量推广条件。 [PostgreSQL 模板数据库](https://www.postgresql.org/docs/17/manage-ag-templatedbs.html) |
| W1-C · 仓库收编演练 | W1-A 可脱离旧工作树运行，W1-B 有实测结果 | 先列出各仓库的 refs、stash、工作树差异及根目录独有文件，导出并逐项核对在途改动。另建临时仓库演练，验证前后端历史、源码树和文档链接，保存原目录与可恢复备份后再安排切换。 |
| W1-D · CI 门禁 | 收编演练通过，GitHub 目标仓库就绪 | 用本地同一入口验收文档、前端和后端路径，确认仅文档改动会产生 `ci-gate` 结果，契约漂移或必跑测试跳过会报红。目标仓库接入后验证分支保护。 [GitHub 必选检查说明](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) |

W1-B 对克隆库重新应用数据库级 `GRANT` 与 `ALTER DATABASE` 设置。角色由整个 PG 实例共享，修改权限的用例使用各自的测试角色。 [数据库克隆规则](https://www.postgresql.org/docs/17/sql-createdatabase.html) · [角色作用域](https://www.postgresql.org/docs/17/database-roles.html)

阶段九从冻结提交测绘表归属、授权谓词、锁序与消费游标。优先验证事件提交顺序、消费水位和通知并发对账，再进入 SQ-6 降低项目写锁粒度。新增业务功能与正式前端设计等基座验收后排期。

---

### 第 2 棒（阶段九-上）：全仓自动化测绘、DDD 三件套与架构门禁（约 1 周）

#### W2.1 自动化测绘（基于第 0 棒冻结 SHA）

编写并入库一个轻量的测绘工具 `scripts/archmap/`（基于 Go `golang.org/x/tools/go/packages` 与 AST + SQL 解析），产出以下 4 份真实数据报告（存 `docs/arch/`）：
1. **Go 符号与文件依赖图**：按目标限界上下文标注现有 `internal/store/*.go` 与 `internal/api/*.go` 的归属，统计全部跨上下文函数调用与共享数据结构，列出强连通环路及拆解方案。
2. **178 张表写归属登记表（`table-ownership.yaml`）**：每张表唯一归属一个限界上下文；同步覆盖 **71 个 SQL 函数、56 个触发器、级联外键、动态 SQL、初始化与重建路径**。
3. **锁序与游标依赖地图**：画出所有涉及多行/多表/多项目锁的入口锁序，以及所有消费游标（`event_outbox.position`、`stream_sequence`、分页游标）的提交顺序前提。
4. **四条端到端黄金追踪链（API/Worker/CLI → 事务/锁 → 表/触发器 → 事件/对外响应）**：
   - 链 1：批量导入逐行保存点创建工作项并生成计划交付物；
   - 链 2：并发“发起阻断评审问题”与“完成节点（含自动完成保存点局部回滚）”；
   - 链 3：跨空间字段/流转/节点写回与双端授权复核；
   - 链 4：自动化规则消费事件 → 写回工作项 → 产生新事件与防环因果链路。

#### W2.2 DDD 战略三件套产物

1. **统一术语表（`docs/arch/ubiquitous-language.md`）**：严格界定易混淆核心概念——如**流程定义版本（Definition Config Revision）**、**工作项流程代际（Pinned Flow / Migration Generation）**、**节点轮次（Node Attempt）**、**计划修订（Plan Revision / Caller Revision）**、**授权代际（Authorization Generation）**、**发生时快照 vs 投递时复核**。
2. **上下文关系图（`docs/arch/context-map.md`）**：明确标出各限界上下文之间的三种交互通道——**同步命令编排（Usecase）**、**只读查询投影（Query）**、**异步领域事件（Event）**。
3. **命令一致性表（`docs/arch/command-consistency.md`）**：逐条列出关键写命令的所有者、前置事实、锁对象与顺序、写表集合、失败回滚范围（整事务 vs 保存点）、产出事件与披露受众。

#### W2.3 56 个数据库触发器三层治理矩阵（为低耦合与微服务铺路）

| 治理分级 | 覆盖范围（实查 56 个触发器） | 处置策略 |
|---|---|---|
| **Tier A：长期保留（单表技术不变式，21 个）** | 各类 `*_touch_updated_at`、`*_touch`、`*_update_profile_timestamp`、`records_immutable_collection_position`、`project_record_number_series_immutable_identity`、`panorama_views_preserve_scope`、`project_views_preserve_scope` | 保持在数据库层，作为底层数据完整防线，不跨领域 |
| **Tier B：核内暂留、待写路径统一后再评估（安全/时钟/版本戳护栏，20 个）** | 阶段八 A 新增的 `*_sync_field_clocks`、`*_touch_header_clock`、`*_sync_assignment_clock`、`*_advance_*_stamp`、`*_mutation_stamp`、`*_rotate_node_intent_grant`、`users_revoke_credentials_on_disable`、`member_oidc_identities_revoke_sessions`、`users_audit_lifecycle`、`cross_space_link_project_endpoints` | **短期绝不贸然删除**（它们是防止任一写路径遗漏安全/不干扰时钟的刚性护栏）；待第 3 棒把全部写路径收敛到唯一领域命令后，逐类评估是否留在核内 |
| **Tier C：优先迁回应用用例层 / 异步事件层（跨领域业务副作用，15 个）** | ① 空间审批产通知（2）：`produce_space_access_review_notifications`、`produce_space_access_result_notification`；<br>② 跨项目计划入队（2）：`cross_project_node_starts_after_node_completion`、`cross_project_node_starts_after_task_change`；<br>③ 自动化域表同步（4）：`records_sync_automation_date_values`、`record_plan_revisions_sync_automation_node_dates`、`records_sync_status_dwell_clock`、`record_node_attempts_sync_dwell_clock`；<br>④ 搜索元数据维护（5）：`metric_boards/metric_charts/panorama_views/project_views/projects_touch_search_metadata`；<br>⑤ 发件箱中继（2）：`relay_event_outbox_insert`、`relay_space_event_outbox_insert` | **在第 3 棒随对应领域拆包逐个回迁 Go 用例层或 `eventkit` 统一追加协议**，消除数据库里的隐式跨领域写副作用 |

> **跨限界上下文外键纪律**：在 `table-ownership.yaml` 中同时标注 387 条外键的归属。核内强一致域（如 `workitem` ↔ `definition`）可保留数据库 FK 护航；未来拟外拆支撑域（`notification`、`openplatform`、`automation`、`search`、`importexport`）新增表禁止对核心表建立级联删除或反向硬外键，逐步以逻辑 ID + 领域事件治理。

#### W2.4 提取 `internal/platform`、提炼 SQL 权限谓词接口与首个纵向切片

1. **提取 `internal/platform`**：
   - `platform/db`：`TxManager`（支持只读快照、隔离级别、保存点、事务重试）、通用行扫描 helper；
   - `platform/config`：**按进程角色拆出结构化配置**，彻底干掉 `cmd/ones/main.go` 里硬编码的 `MaxOpenConns(16)`、`MaxIdleConns(8)`、`HTTP Timeout(10s)`，统一校验必填环境变量、默认值、启动失败诊断和密钥脱敏；
   - `platform/errs`：标准化领域/公共错误目录（与 E6 错误契约绑定）；
   - `platform/clock` & `platform/id`：可注入时钟与 UUIDv7 生成器。
2. **固化 `internal/authz` 并提取 SQL 权限谓词（拆读侧前必做前置！）**：
   - 承接阶段八 A 交付的 `Subject`、权限点目录与 HTTP 路由绑定机制，支持多个 API 子包分别注册并在组合根汇聚校验；
   - **关键前置**：目前行可见性谓词（`record_access.go:37` `recordVisibilitySQL` / `recordVisibilityInLifecycleSQL`）与字段读取权限谓词（`record_query_sql.go:251` `recordFieldReadableSQL`）仍驻留在 `internal/store`。**必须在第 3 棒拆离 `internal/query/*` 之前，把这两类 SQL 权限谓词抽成可复用的结构化接口（归入 `internal/authz` 或 `internal/authzsql`）**，确保后续只读查询包零反向依赖 `store`、也不复制 SQL 权限片段。
3. **跑通首个纵向切片（Vertical Slice）**：
   - 从测绘报告中挑选 1 个依赖最少、边界最清晰的真实用例（推荐：`platform_holiday_calendars` 节假日管理 或 `planning_teams` 规划团队），**在同一提交内完成**：
     - 新建 `internal/domain/<ctx>` + `internal/api/<ctx>`（窄接口）+ 独立数据库集成测试；
     - 同步切换 `cmd/ones`、API 组合根、CLI 与 `internal/bench` 调用方；
     - **直接删除 `*store.Store` 与 `api.Store` 上的旧方法**（零转发壳子）。
4. **同提交上线两道硬架构门禁测试（接入 `make check-arch` 与 CI）**：
   - **包依赖方向检查**：基于 `go list -json ./...`，强制验证 L1→L5 分层依赖方向、新包严禁反向导入旧 `internal/store`、同层跨包依赖严格受白名单约束且无环；
   - **表写归属检查**：扫描新模块中的 SQL 写语句及触发器/函数登记表，越界写他域表直接失败。

#### 第 2 棒退出验收标准
- [ ] 四份测绘报告与 DDD 三件套完成并入库 `docs/arch/`；
- [ ] 进程配置与 DB 连接池参数化完成，启动配置测试覆盖各进程角色；
- [ ] 行/字段 SQL 权限谓词已从 `store` 提取为独立可复用接口并通过回归对照；
- [ ] 首个纵向切片端到端交付，旧 `store` 方法已删，新包零导入 `internal/store`；
- [ ] 故意引入 1 处反向包依赖和 1 处越界写表时，`make check-arch` 与 CI 必红。

---

### 第 3 棒（阶段九-中）：读写分离、显式用例层、去触发器、可观测性与 SQ-6（3–4 周）

> **执行原则**：按纵向切片小步快跑，每完成一个切片即合并验证；严禁开一个持续数周的巨型重构分支。

#### W3.1 分离只读查询侧（`internal/query/...`）
- 顺序：先选 1 个典型跨域读用例验证模式，再依次迁出：**项目视图与树形视图 (`query/views`)** → **甘特排期读模型 (`query/schedule`)** → **度量与看板/全景 (`query/metrics`, `query/panorama`)** → **全局搜索 (`query/search`)** → **工作项列表/跨项目查询/导出 (`query/workitem`)**。
- 约束：
  - 允许只读查询包直接读取已登记的事实表，拥有完整 SQL、连接顺序、索引依赖与执行计划；
  - 统一调用 `internal/authz` 集合谓词，保留现有批量授权与搜索同步索引契约；
  - 每个读切片迁完必须通过**双世界不干扰测试（含全部续页）**以及 SQL 往返数 / 热点 `EXPLAIN` 对照，零未解释性能退化。

#### W3.2 写侧按限界上下文拆包 + 显式 `usecase` 编排层 + 退役上帝包
- 迁移顺序（从外围低耦合向核心收敛，逐个切片删除 `store.Store` 和 `api.Store` 旧方法）：
  1. **外围支撑域**：`openplatform`（应用/安装/订阅/Webhook）→ `notification`（通知/渠道）→ `automation`（规则与执行）→ `importexport`（导入会话与适配，保持来源格式抽象独立）→ `identity`（租户/成员/组织/权限组/OIDC/会话）；
  2. **配置与跨空间域**：`definition`（空间/项目/项目定义草稿与发布/模板/不可变流程版本/类型复用）→ `crossspace`（跨空间关系与同步协调）；
  3. **强一致核心域（引入显式 `internal/usecase/...` 编排层）**：依次拆分 `workitem`、`planning`、`review`，并将跨域强一致命令迁入显式用例：
     - `CreateWorkItem`（工作项创建 + 初始关联 + 交付物生成 + 任务模板 + 搜索同步，同时作为批量导入逐行保存点调用的唯一主干）；
     - `CompleteWorkflowNode`（候选节点台账 + 评审问题/交付物/跨空间门禁 + 自动完成保存点局部回滚 + 事件产出）；
     - `RaiseReviewIssue` & `TrimReviewElement`（问题创建/绑定/门禁竞争）；
     - `PublishPlanDraft` & `ApplyCrossProjectSchedule`（跨聚合排期预览哈希复核与原子提交）。
- **同步迁出 Tier C 数据库业务触发器（15 个）**：随对应领域迁出，把空间访问通知、跨项目节点启动入队、自动化日期/停留时钟同步、目录搜索元数据更新与发件箱中继显式写进 `usecase` 或 `eventkit` 统一追加逻辑，并删除对应 DB 触发器，配对补齐原子性与集成测试。
- **彻底退役旧壳**：最后一个切片完成后，删除 `internal/store` 上帝包与 `internal/api/server.go` 中的巨型 `Store` 接口，所有 API 子包完全自治。

#### W3.3 可观测性三支柱落地（E5，必须在 SQ-6 之前完成！）
1. **OTel Metrics（低基数原则，禁止把 tenant/member/record ID 作为指标标签）**：
   - HTTP 层：请求量、错误码分布、分路由延迟直方图；
   - 数据库层：`sql.DBStats` 连接池使用率与等待耗时、关键事务耗时分布、PostgreSQL 锁等待采样/慢查询计数；
   - 事件与任务层：`event_outbox` / `event_relay_queue` 积压量、最老未处理事件年龄、Worker 执行耗时、重试与隔离计数。
2. **OTel Distributed Tracing**：
   - HTTP 入口提取/生成 `trace_id`（与现有 `X-Request-ID` 关联），透传至 SQL 查询注释/Span、Outbox 信封头、Kafka 消息头、Worker 与 Webhook 出站请求；
   - 接入现有 [deploy/observability/collector.yaml](../deploy/observability/collector.yaml)（扩展 metrics + traces pipeline），本地 Compose 一键可查单次请求从 API → DB → Outbox → Kafka → 消费者的完整链路。

#### W3.4 统一事件底座（`internal/eventkit`）、提交顺序改造与通知并发解耦（SQ-6 必过前置！）
1. **拆分 `appendEventWithChanges`**：
   - `internal/eventkit` 统一四项契约：① **集中事件目录**（所有者、版本、作用域、资源修订、因果标识、载荷定义、可订阅受众，自动生成/校验 `api/events.md`）；② **事务发件协议**（项目与空间双作用域统一追加，吸收 `relay_*_outbox` 触发器逻辑）；③ **发生时快照封顶 + 投递前复核**（补齐所有可外发生产者快照，删除旧 `payload` 兜底分支）；④ **幂等消费回执**。
   - 通知、提及、评审、导入完成、跨空间入队等业务反应从 `eventkit` 彻底剥离，各自回归所属用例或消费者模块。
2. **解开事件提交顺序与项目排他锁的耦合**：
   - **对外契约不变**（已拍板）：补拉订阅保证**同项目内按提交顺序**返回；Webhook 允许重试与乱序，接收方按 `event_id` 去重、按资源修订号判先后；
   - **内部硬约束**：拉取订阅、Webhook 入队、自动化规则进度、通知**绝不能因双事务反序提交或回滚缺号而永久跳过任何事件**；
   - **关键实现约束**（Codex 复核补充）：现有 `event_relay_queue.stream_sequence` 已通过 `event_relay_streams` 行锁按作用域分配并持锁到提交（`0001_baseline.sql:406`），但当前在 `event_outbox` 插入时即触发取号。将取号段**后移至事务提交尾部**并切换全链路水位时，必须完整覆盖 4 类边界：
     1. 批量导入的**逐行保存点回滚**（子保存点回滚不得污染或错位已分配序列）；
     2. **跨项目写入的固定锁序**（多作用域 `event_relay_streams` 行严格按 `(tenant_id, scope_kind, scope_id)` 排序加锁防死锁）；
     3. **补拉订阅游标切换**（`event_subscription_feed.go:144` 稳定续页语义）；
     4. **自动化规则与订阅启停水位衔接**（启停边界不漏、不重放历史）。
   - **专项验收**：受控双事务测试覆盖**反序提交、事务回滚造成空号、保存点回滚、规则/订阅启停临界、慢消费者、重复投递、撤权后旧正文重放拦截**。
3. **解开未读通知合并与标已读对项目排他锁的依赖（Codex 复核关键补漏！）**：
   - 现状（`member_notification_merge.go:24`）：未读通知的合并匹配、插入与“标已读”命令的并发串行化**目前依赖生产方持有的项目排他锁**。
   - **降锁前置要求**：在进入 W3.5 缩小项目锁之前，必须为未读通知的合并、插入与标已读定义**独立的细粒度串行规则**（例如按收件人/归并键的确定性行锁或 advisory lock 序，不依赖 `projects` 排他锁），并用**受控双事务并发测试**验证“并发写入合并 vs 并发标已读”零丢合、零错标已读、零死锁。

#### W3.5 SQ-6 按命令族渐进降锁（须在签收单 B 通过后启动，独立压测验收）
严格按命令族逐步把 `FOR UPDATE OF p, m` 下沉，**绝不一刀切**：

| 批次 | 命令族 | 锁策略改造 | 并发与正确性专项验证 |
|---|---|---|---|
| **批次 1** | 不同既有工作项的普通更新（字段/评论/关注） | `projects` 降为 `FOR SHARE` 稳定配置与生命周期；锁目标 `records` 行 + 乐观 `revision` 比较；锁相关授权事实行（`project_members` / `application_project_grants`）防止热点转移至单成员行 | 双事务覆盖同记录冲突、不同记录并行、写入与撤权竞争、写入与配置发布/归档互斥、并发通知合并与标已读 |
| **批次 2** | 工作项创建（含批量导入） | `projects` `FOR SHARE`；独立细粒度锁 `project_record_number_series` 取号 + 唯一索引保护 `idempotency_keys` 竞争 | 并发重复幂等键竞争、并发连续取号无冲突、导入逐行保存点回滚与尾置序号一致 |
| **批次 3** | 节点流转、评审问题、交付物与多项排期 | 节点完成与新增阻断问题争用同一工作项/门禁锁点；多项/跨项目命令按 `(tenant_id, project_id, record_id)` 稳定排序取锁；依赖图加边继续保留租户级 advisory lock 判环 | 提问题 vs 完成节点并发竞争、多项排期死锁=0、图判环无漏环 |
| **批次 4** | 自动化消费与跨空间写回 | 审视 `RunNextAutomation` 与 `cross_space_sync` 锁范围，消除后台消费长期持项目排他锁阻塞前台写入 | 压测后台并行消费期间前台写入延迟与事件零遗漏 |

#### 第 3 棒退出验收标准（分三张签收单，严格按序签收）
- [ ] **签收单 A（模块化与权限等价）**：`internal/store` 与巨型 `api.Store` 退役；Tier C 15 个跨领域触发器清零；全量回归 + 双世界不干扰测试全过；单模块测试达标。
- [ ] **签收单 B（事件顺序、通知并发与可观测性——SQ-6 硬前置）**：双事务反序提交/回滚缺号/保存点回滚零跳过；未读通知合并与标已读独立并发验证通过；OTel Metrics & Trace 在本地 Compose 跑通全链路。
- [ ] **签收单 C（SQ-6 并发压测）**：重跑 M 档 `single_project_50w` 与 `multi_project_200w`，死锁 = 0，意外错误 = 0，审计/事件/通知/自动化全量对账 100% 通过，输出吞吐、p95/p99、锁等待与连接池等待改善报告。

---

### 第 4 棒（阶段九-下）：底座设施完备、微服务就绪与生产演进准备（2–3 周）

#### W4.1 统一后台任务框架（`internal/platform/jobs`）
- 梳理并统一现有 `workflow_jobs`（5 类）、`automation_worker`（6 队列）、`record_import`、`webhook_delivery` 的公共运行模式：
  - 统一的作业表契约/接口：租约（Lease）与心跳续期、超时自动回收、指数退避重试、最大重试入死信（DLQ）、优雅取消、每角色独立并发上限与背压、统一 OTel 指标；
  - 保留各业务自己的参数表与结果表，先用两种典型任务（如 `record_import` 与 `workflow_upgrade`）验证语义等价后再全量迁移。

#### W4.2 附件改造：对接外部网盘式文件服务（按 2026-12-03 拍板方向）
- 在 `internal/platform/filestore` 定义外部文件服务适配器接口（本地开发提供轻量 mock/MinIO 兼容适配器）：
  - 核心库 `project_attachments` 仅存元数据（`external_file_id`、文件名、大小、SHA256、绑定关系），彻底移除 PostgreSQL `BYTEA` `content` 存储与项目内 250 MiB `SUM` 配额锁；
  - 上传采用两阶段提交（申请上传凭证 → 直传文件服务 → 核心校验并绑定），配孤儿文件异步回收任务；
  - **下载与撤权双口径契约**（对齐 [phase9-design-review-codex.md](./phase9-design-review-codex.md#二附件下载一分钟限制的是发起下载的时间)）：
    - **撤权后申请新下载链接**：核心每次签发前实时校验工作项可见性、附件字段读取权与文件绑定关系，撤权后必须**立即拒绝**；
    - **使用撤权前已签发的旧下载链接**：按已约定的约 **60 秒**短时签名有效期自然失效（允许到期前开始的传输完成，过期或断线重连须回核心重新鉴权）；
    - 失败注入覆盖“文件已上传外部服务但核心 DB 事务失败回滚”的孤儿回收路径。

#### W4.3 微服务边界契约化与首批独立服务准备
1. **为 Kratos 真正落地内部契约**：
   - 在各核心限界上下文边界固化 `contract` 包（或 Protobuf IDL），严禁跨上下文传递数据库行结构或 `*sql.Tx`（仅 `usecase` 编排层内可控传递）；
   - 为以下明确独立部署的微服务完成标准部署拓扑与网络边界隔离：
     - **`ones-dispatcher`**（将 `deliver-events` 与外部出站动作独立部署，施加独立出口防火墙/防 SSRF/限流熔断策略）；
     - **`ones-import-worker`**（独立运行大文件流式导入，与在线 API 计算资源物理隔离）；
     - **`ones-im-gateway`**（完成独立仓库/服务骨架与内部协议定稿，为后续恢复阶段五 IM 深度集成做好零耦合接入准备）。

#### W4.4 前端契约生成与数据库迁移切换里程碑
1. **前端止损与契约自动化（已定：第 2 棒后并行启动契约生成与主链路对齐）**：
   - **第 2 棒完成 OpenAPI / 权限契约 CI 冻结后**，即可单独拉前端分支引入 `openapi-typescript`（或等价工具）自动生成 `frontend/src/api/generated/` 类型与客户端，替代 3,005 行手写 `frontend/src/api.ts`，并在 GitHub Actions 中校验前后端契约漂移；
   - 随后按“空间/项目定义 → 工作项与流程 → 树形/计划表/度量/搜索”并行小步对齐前端核心页面，不阻塞后端第 3、4 棒的核内重构，待第 4 棒底座完备后完成端到端联验。
2. **数据库迁移切换点（上线前必过）**：
   - 明确**首次灰度/试点环境部署前**为 `0001_baseline.sql` 冻结日；
   - 冻结后切换为严格向前增量迁移（`0002_*.sql`、不可变 checksum）+ Expand-Contract 零停机变更规范，并将 `provision-runtime.sql` 纳入发布流水线自动执行与回滚演练。

#### 第 4 棒退出验收与终局联合验收
- [ ] **任务框架签收**：进程强杀重启、重复认领、运行中取消均不改变最终业务效果；
- [ ] **附件改造签收**：上传中断/DB 回滚孤儿回收通过；撤权双口径实测通过（撤权后申请新链接立即拒绝，撤权前已签发链接按约 60 秒 TTL 窗口失效）；
- [ ] **终局端到端联合验收（全底座串行闭环）**：
  > 成员更新带附件的工作项（外部网盘） → 并发写入下事件按序落盘 → 自动化规则触发（统一任务框架） → 站内与 Webhook 通知送达（出站隔离） → OTel 查到完整 Trace 与指标 → 管理员撤权后再申请新附件下载链接被立即拒绝（同时核对旧短时链接到期失效边界）。

---

## 四、执行纪律与多 Agent 协同约定

1. **职责清晰，单点权威**：
   - 所有跨棒进度、冻结基线 SHA、验签记录统一登记在本计划配套的进度表（或合入 Monorepo 后的 `docs/rewrite-progress.md`）；
   - 每棒开工前必须核对上一棒的退出验收清单全部打勾。
2. **小批量提交原则**：
   - 单次合并不超过 1 个独立切片或 1 个明确机制改造；
   - 严禁在同一提交里混做“搬代码 + 改业务逻辑 + 改授权语义”。
3. **测试与基准保护**：
   - 在 E4 测试提速完成前继续遵守回归独占锁，避免 16 GB 机器 OOM；
   - 每次涉及查询、索引、锁改造的合并单元，均须附带 `bench-fast` 对比结果。

---

## 五、用户已拍板决定（2026-12-03）

| 序号 | 决策项 | 已确认结论 |
|---|---|---|
| 1 | 根目录 `ArnoldVolumeDemo/` | 与本项目无关，收编 Monorepo 时直接移出、不入库 |
| 2 | CI 承载环境 | 采用 **GitHub Actions**（`.github/workflows/ci.yml`，始终运行的聚合门禁 `ci-gate` + 工作流内部路径分流 + `master` 分支保护），本地保留同款 `Makefile` / `scripts/task.ps1` 入口 |
| 3 | 前端重启与对齐策略 | 采纳建议：**第 2 棒契约冻结 + CI 门禁上线后**，启动 OpenAPI → TypeScript SDK 自动生成并并行小步对齐核心主链路，不等到第 4 棒末尾一口气补账 |
| 4 | 分支纪律（已确认 A） | **所有开发必须在单独分支上进行，严禁直接在 `master` 主分支开发或直推**；经完整回归验证与审核后再合并 `master` |
| 5 | 仓库形态 | 正式向 **Monorepo** 工程架构靠拢：统一根仓库、集中契约（`contracts/`）、核心单 `go.mod` → 独立微服务启用 `go.work` + `services/` + `libs/go/` |

---

## 六、Codex 源码复核修订摘要（2026-12-04 v1.1）

以下 6 项经逐条核对最新源码（`master` `cd95099`、`feature/authz` `969675d`、`feature/views` `984c768`）后已全部吸收进本规划：

1. **基线更新**：锁定 `feature/views` 最终交付提交 `984c768`（178 应用表 / 71 函数 / 56 触发器 / 854 Store + 339 API 回归全过）。
2. **搜索分页正确性修正（第 0 棒）**：授权与 `record_field_clocks` 可见更新时间必须在 `LIMIT` 截断前生效（仅展示内容可后加载）；合并验收覆盖隐藏数据变化前后的整段翻页不干扰，高命中 `< 400 ms` 单独列为后续性能优化目标。
3. **事件顺序与通知合并并发双前置（W3.4 → W3.5）**：补充 `stream_sequence` 移至事务尾部的 4 项难点（导入保存点、跨项目锁序、游标切换、启停水位），并补齐此前遗漏的**未读通知合并与标已读对项目排他锁的依赖（`member_notification_merge.go`）**，独立双事务并发验收通过后再推进 SQ-6 降锁。
4. **先立工具再合仓清扫 + CI 聚合门禁（W1.1 / W1.4 / W1.5）**：先固定 `staticcheck` 版本脱离 `.dev-worktrees` 依赖；清理前先导出比对 `authz-dateuser-pxdxco4a` 的 5 个暂存文件；明确 `backend-import` 为独立仓库而非 worktree；GitHub Actions 改用顶层无路径过滤 + 内部 `paths-filter` + 始终运行的 `ci-gate` 汇总作业，避免纯文档 PR 必选检查挂起。
5. **E4 测试提速先量化、再 A/B 定验收线（W1.2）**：修正二次迁移/种子跳过事实，先量化建 schema/首次迁移/首次种子/测试本体占比，试点覆盖多连接重连、运行角色授权和 `pg_trgm` 隔离后再定正式验收线。
6. **两项显式边界补齐（W2.4 / W4.2）**：拆读侧之前先将仍在 `store` 中的行/字段 SQL 权限谓词提取为可复用接口；附件验收明确区分“撤权后申请新链接立即拒绝”与“撤权前已签发链接约 60 秒 TTL 窗口失效”。
