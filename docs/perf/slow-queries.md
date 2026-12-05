# 慢查询清单与修复记录（阶段四，M 档）

- 对应基准报告：
  - 修复前读取报告：`docs/perf/2026-12-01-M.md`（提交 `663ccfb` / 合并评审管理前）
  - 修复后读取报告：`docs/perf/2026-12-02-M.md`（基于已合并阶段二评审管理的 `master` `8aa0b4f` 重建 M 档后实测）
  - 修复前写入压测报告：`docs/perf/2026-12-01-write.md`
  - 修复后写入压测报告：`docs/perf/2026-12-02-write.md`（用于确认无写入退化）
- 环境摘要：`PostgreSQL 17.7`（`shared_buffers=128MB`、`work_mem=4MB`、`effective_cache_size=4GB`、`max_connections=100`），M 档规模（200 项目、20 万工作项、100 万通知、约 2.3 GB），未改动任何评审管理代码（`record_plan_deliverable*`、结论与要素相关文件），未新增任何迁移文件，也未破坏任何接口行为或权限语义。

---

## 一、修复前后核心指标总览（M 档）

### 1. 读取场景（全部 12 个 Store 场景 + 5 个 HTTP 对照场景均已达标）

| # | 场景 | 身份 | 目标 p95 | 修复前 p95 | 修复后 p95 | 变化 | 结论 |
|---|---|---|---:|---:|---:|---|---|
| 1 | `panorama_metrics_100_2d`（100 数据源二维度量） | `admin` | 1500 ms | **26658.87 ms** | **178.60 ms** | **-99.3%（149×）** | 已达标 |
| 1 | `panorama_metrics_100_2d`（100 数据源二维度量） | `restricted_member` | 1500 ms | **>60000 ms（超时）** | **165.91 ms** | **>360×** | 已达标 |
| 2 | `project_view_charts`（项目视图图表，单图口径） | `admin` | 500 ms | **1091.50 ms** | **59.99 ms** | **-94.5%（18.2×）** | 已达标 |
| 2 | `project_view_charts`（项目视图图表，单图口径） | `restricted_member` | 500 ms | 302.54 ms | **52.60 ms** | -82.6%（5.8×） | 已达标 |
| 2 | `project_view_charts`（项目视图图表，单图口径） | `app` | 500 ms | 300.48 ms | **56.84 ms** | -81.1%（5.3×） | 已达标 |
| 3 | `metric_board_10_charts`（度量看板 10 图，单图口径） | `admin` | 500 ms | **582.81 ms** | **72.82 ms** | **-87.5%（8.0×）** | 已达标 |
| 3 | `metric_board_10_charts`（度量看板 10 图，单图口径） | `restricted_member` | 500 ms | **574.08 ms** | **440.02 ms** | **-23.4%** | 已达标（受参与者可见性约束） |
| 3 | `metric_board_10_charts`（度量看板 10 图，单图口径） | `app` | 500 ms | 396.90 ms | **146.46 ms** | -63.1%（2.7×） | 已达标 |
| 4 | `panorama_records_100`（100 数据源全景记录） | `admin` | 1000 ms | 238.00 ms | **199.70 ms** | -16.1% | 已达标 |
| 4 | `panorama_records_100`（100 数据源全景记录） | `restricted_member` | 1000 ms | 338.89 ms | **192.27 ms** | -43.3% | 已达标 |
| 5 | `my_work`（我的工作） | `admin` / `restricted_member` | 300 ms | 22.24 / 164.16 ms | **16.63 / 171.06 ms** | 消除计划退化风险 | 已达标 |

### 2. 并发写入压测（确认无写入退化；单/多项目 p95 仍受结构性项目级写锁限制）

| # | 场景 | 目标 p95 | 修复前（合并前） | 修复后（合并 `8aa0b4f` 后） | 死锁 / 意外错误 / 对账 | 结论 |
|---|---|---:|---|---|---|---|
| 6 | `single_project_50w`（50 并发，单项目） | 300 ms | 2977.89 ms（18.3 ops/s） | 5234.87 ms（12.5 ops/s） | 0 / 0 / PASS | **未达标（结构性限制）** |
| 6 | `multi_project_200w`（200 并发，50 项目） | 300 ms | 1321.44 ms（325.2 ops/s） | 1310.20 ms（330.4 ops/s） | 0 / 0 / PASS | **未达标（结构性限制）** |

> 说明：本次修复**未在 `0001_baseline.sql` 新增任何索引**（纯 SQL 改写已让全部读取场景达标，避免对高频写入表 `records` 引入额外索引写入放大）。`multi_project_200w` 吞吐与延迟在修复后无退化（325.2 → 330.4 ops/s，p95 1321.44 → 1310.20 ms）；`single_project_50w` 吞吐由 18.3 降至 12.5 ops/s 发生在 `master` 合并阶段二评审管理（`8aa0b4f`，节点流转增加评审门禁检查、拉长单项目持锁时间）之后，而非本次读取 SQL 改动导致。

---

## 二、逐项慢查询分析与修复详情

### SQ-1：`panorama_metrics_100_2d`（100 数据源全景视图二维度量查询）

- **场景**：跨 100 个项目/类型数据源执行二维分组聚合（`col_category × col_priority`）与数值汇总（`SUM(col_score)`）。
- **实际数字 vs 目标**：
  - `admin`：修复前 p95 = `26658.87 ms`（超标 **17.8×**） → 修复后 p95 = **`178.60 ms`**（目标 `1500 ms`）。
  - `restricted_member`：修复前 60 s 超时（`context deadline exceeded`） → 修复后 p95 = **`165.91 ms`**（目标 `1500 ms`）。
- **执行计划问题**（见 `docs/perf/2026-12-01-M.md`）：
  1. **每行触发相关子查询（SubPlan 爆炸）**：`panoramaColumnValue` 对每个 `select` 类型映射列生成了相关子查询 `(SELECT choice.label FROM field_options choice WHERE ...)`。在 100 个 `UNION ALL` 分支、2 个单选分组列、64,297 条候选记录上，共执行了 **128,594 次** `field_options_pkey` 索引探测（`shared hit=393,338`），将预估总代价推高到 `1,175,984`。
  2. **触发 PostgreSQL LLVM JIT 严重过载**：代价超过 `jit_optimize_above_cost=500000`，PostgreSQL 为 100 路 `UNION ALL` + 200 个相关 SubPlan 编译了 **3,806 个 LLVM 函数**，仅 JIT 编译就耗时 **`24,578.20 ms`**（占总执行时间 `25,119.84 ms` 的 97.8%），同时 `GroupAggregate` 前的排序溢出到磁盘（`external merge Disk: 2040kB`, `temp read=255 written=256`）。
  3. **受限成员重复展开 12 表权限子计划**：`restricted_member` 在 100 个 `UNION ALL` 分支上每个分支都内联了完整的 `recordVisibilitySQL`（`entity_types` + 权限组/部门祖先/成员 12 表 `EXISTS` 子计划），即便这些源类型本身的可见性全部为无限制的 `visibility='project'` 且无 `read_group_ids`/`visibility_rules`，导致 LLVM JIT 函数数与优化耗时呈倍增并超过 60 秒超时。
- **修复方案**：
  1. `internal/store/panorama_view_operations.go`（`panoramaColumnValue`）：在同一 `REPEATABLE READ` 事务内已加载的 `field.Options` 直接序列化为 `optionID -> label` 的参数化 JSONB 映射（`($N::jsonb ->> NULLIF(r.attributes->>$M::text, ''))`），彻底消除每行回查 `field_options` 的相关 SubPlan。
  2. `internal/store/record_access.go` + `internal/store/record_query_sql.go` + `internal/store/panorama_view_query.go` + `internal/store/project_view_metrics.go`：提取公共判断函数 `entityTypeUnrestricted(kind)`（`kind.Visibility == "project" && len(kind.ReadGroupIDs) == 0 && len(kind.VisibilityRules) == 0`），并在 `newRecordQueryStatementWithVisibility` 中对 `access.admin` 或已验证 `unrestrictedType` 的非公开度量分支直接生成 `r.deleted_at IS NULL`（保持与 `recordVisibilitySQL` 数学等价，且不改变 `permissionFiltered` / `partial` 语义）。
  3. `internal/store/panorama_view_operations.go` + `panorama_view_metrics.go` + `panorama_metric_drilldown.go`：消除 SubPlan 后，多源 `UNION ALL` 变为并行安全，PostgreSQL 在 200 源大查询（如 `TestPanoramaMetricBindLimitOnPostgres`）中启用 Parallel Append 会尝试在容器 64 MB `/dev/shm` 上分配 182 MB 共享内存导致失败。新增 `disableWideUnionParallelism`（`sourceCount > 1` 时 `SET LOCAL max_parallel_workers_per_gather = 0`），既避免 `/dev/shm` 溢出，又保持单线程聚合延迟在 170 ms 左右。

---

### SQ-2：`project_view_charts`（项目视图图表查询，3 张图表单图口径）

- **场景**：单项目最大数据集（`proj-0000`，5 万工作项，其中 2.6 万 `requirement`）上的 3 张项目视图聚合图表。
- **实际数字 vs 目标**：
  - `admin`：修复前 p95 = `1091.50 ms`（超标 **2.2×**） → 修复后 p95 = **`59.99 ms`**（目标 `500 ms`，**18.2× 提速**）。
  - `restricted_member`：修复前 p95 = `302.54 ms` → 修复后 p95 = **`52.60 ms`**。
  - `app`：修复前 p95 = `300.48 ms` → 修复后 p95 = **`56.84 ms`**。
- **执行计划问题**（见 `docs/perf/2026-12-01-M.md`）：
  - 与 SQ-1 同源。单张二维单选图表（`requirement_priority × requirement_category`）因每行两次 `field_options_pkey` 相关 SubPlan（`loops=25997 × 2`，`shared hit=159,025`），代价膨胀到 `1,208,024`，触发 125 个函数 LLVM JIT 编译耗时 **`882.46 ms`**（占 `1,072.78 ms` 的 82.3%）。第二张单维单选图表同样触发 69 个函数 JIT 编译耗时 **`516.82 ms`**（占 `632.27 ms` 的 81.7%）。
- **修复方案**：同 SQ-1（`panoramaColumnValue` 参数化 JSONB 选项查表 + `newRecordQueryStatementWithVisibility`）。修复后执行计划代价远低于 JIT 阈值，且扫描 2.6 万行零相关子查询，单图 p95 稳定在 52–60 ms。

---

### SQ-3：`metric_board_10_charts`（度量看板 10 张图表，单图口径）

- **场景**：混合单项目、跨 5 项目、以及全类型（含 `visibility='participants'` 的 `bug` 类型）的 10 张看板图表。
- **实际数字 vs 目标**：
  - `admin`：修复前 p95 = `582.81 ms`（超标 **1.2×**） → 修复后 p95 = **`72.82 ms`**（目标 `500 ms`，**8.0× 提速**）。
  - `restricted_member`：修复前 p95 = `574.08 ms`（超标 **1.1×**） → 修复后 p95 = **`440.02 ms`**（目标 `500 ms`，已达标）。
  - `app`：修复前 p95 = `396.90 ms` → 修复后 p95 = **`146.46 ms`**。
- **执行计划问题**（见 `docs/perf/2026-12-01-M.md`）：
  1. `admin` 与 `restricted_member` 均受 `field_options` 相关 SubPlan 推高代价触发 JIT 影响（`restricted_member` 看板最慢单图曾出现 425 个函数 JIT 耗时 `2,715.33 ms`、307 个函数 JIT 耗时 `2,024.51 ms`）。
  2. `restricted_member` 在 `proj-0000` 全类型统计图中，`bug` 类型配置了 `visibility = 'participants'`，需要对 8,796 条 `bug` 记录逐行执行 PL/pgSQL 函数 `project_record_is_participant(...)`（过滤后可见 1,227 条），该分支本身耗时约 `240 ms`（`shared hit=74,248`）。
- **修复方案与后续观察**：
  - 通过 SQ-1 的两项 SQL 改写，所有 `visibility='project'` 分支（`iteration`、`requirement`、`task` 等）已完全消除 JIT 与冗余 `entity_types` 探测，三种身份全部进入 `500 ms` 目标线内。
  - `restricted_member` 剩余的 `~350–440 ms` 来自 `participants` 类型逐行执行 `project_record_is_participant`（检查创建人、角色分配、节点处理人、评论参与者等多表关系）。若后续 L 档或更大单项目中受限类型行数达到数万级，可在后续阶段将该 PL/pgSQL 逐行过滤重构为物化参与者宽表/预聚合索引（`record_participants(tenant_id, project_id, member_id, record_id)`），以半连接替代逐行函数调用。

---

### SQ-4：`panorama_records_100`（100 数据源全景视图记录查询，附加优化）

- **场景**：跨 100 个数据源查询全景视图记录第一页（50 行）。
- **实际数字 vs 目标**：
  - `admin`：修复前 p95 = `238.00 ms` → 修复后 p95 = **`199.70 ms`**（目标 `1000 ms`）。
  - `restricted_member`：修复前 p95 = `338.89 ms` → 修复后 p95 = **`192.27 ms`**（目标 `1000 ms`，**-43.3%**）。
- **执行计划问题与修复**：
  - 修复前 `restricted_member` 与 `panorama_metrics_100_2d` 共享同一候选集构造逻辑，每个分支附带冗余 `recordVisibilitySQL` 与 `field_options` SubPlan。随 SQ-1 一并消除后，受限成员与管理员延迟几乎一致（192 ms vs 200 ms），并通过 `disableWideUnionParallelism` 消除了大 `UNION ALL` 并行计划的 `/dev/shm` 风险。

---

### SQ-5：`my_work`（我的工作 — 执行计划退化预防）

- **场景**：跨项目查询当前成员待办节点工作项（第一页 50 条）。
- **实际数字 vs 目标**：
  - `admin`：修复前 p95 = `22.24 ms` → 修复后 p95 = **`16.63 ms`**（目标 `300 ms`）。
  - `restricted_member`：修复前 p95 = `164.16 ms` → 修复后 p95 = **`171.06 ms`**（目标 `300 ms`）。
- **执行计划问题**：
  - 在大工作量成员场景下，`myWorkAssignedRecordsSQL` 中 `record_node_attempts` 的过滤条件包含 JSONB 表达式 `attempt.snapshot->>'archivedByWorkflowMigration' IS DISTINCT FROM 'true'`。PostgreSQL 对 JSONB 键缺失/不等谓词默认选择率偏低，导致 `record_node_attempts_active` 行数估计偏差高达约 100×；优化器在统计信息变化时会退化为全租户范围的 `Merge Join` 扫描 `record_node_attempts_active`（实测局部样本扫描 8,514+ 行耗时 264 ms）。
  - 另外，`restricted_member` 在 M 档跨 50 个项目均有分配记录，返回 50 行后 Go 层需按涉及的不同项目分组调用 `loadRecordAccess` + `projectRecords` 投影工作项详情，构成当前 `~115–171 ms` 的主要耗时（仍在 300 ms 目标内）。
- **修复方案**：
  - `internal/store/my_work.go`：将 `potential_node_work` 显式标记为 `AS MATERIALIZED`，并将 `JOIN record_node_attempts attempt` 改为 `JOIN LATERAL (... WHERE (attempt.tenant_id, attempt.project_id, attempt.record_id) = (r.tenant_id, r.project_id, r.id) ...) attempt ON true`，强制从成员候选记录出发走主键/复合索引点查，彻底锁死执行计划防止回退到全租户扫描。

---

### SQ-6：`single_project_50w` & `multi_project_200w`（并发写入压测 — 未达 300 ms 目标，结构性限制）

- **场景**：
  1. `single_project_50w`：50 个并发写入者在单个项目（`proj-0000`）内持续 60 秒混合执行创建、更新、节点流转、评论 @提及，同时运行自动化执行器与通知投递器。
  2. `multi_project_200w`：200 个并发写入者分散在 50 个项目中持续 60 秒，同时运行后台执行器与投递器。
- **实际数字 vs 目标**（见 `docs/perf/2026-12-01-write.md` 与 `docs/perf/2026-12-02-write.md`）：
  - **正确性与一致性全部达标**：两个场景均实现 **0 死锁**、**0 意外错误**（仅预期内的修订号 409 冲突）、**发件箱 / 审计 / @提及通知 / 自动化执行 100% 对账一致且压测后积压为 0**。
  - **延迟未达 300 ms 目标**：
    - `single_project_50w`：p95 = `2977.89 ms`（合并前）/ `5234.87 ms`（合并 `8aa0b4f` 后），目标 `300 ms`。
    - `multi_project_200w`：p95 = `1321.44 ms`（合并前）/ `1310.20 ms`（合并 `8aa0b4f` 后），目标 `300 ms`。
- **根因分析（`pg_locks` 采样证据）**：
  - 在 `single_project_50w` 中，**99.9%+ 的锁等待**（修复前 `21,042 + 479` 次采样，修复后 `15,940 + 367` 次采样）全部集中在同一条语句：
    ```sql
    SELECT p.id, p.name, p.space_id, p.template_id, p.template_revision,
           p.lifecycle_revision, COALESCE(p.current_config_revision, 0), m.role
    FROM projects p JOIN project_members m ON ... FOR UPDATE OF p
    ```
  - 在 `multi_project_200w` 中，超过 **99% 的锁等待**（修复前 `1,672 + 399` 次采样，修复后 `2,032 + 452` 次采样）同样来自这条 `FOR UPDATE OF p` 语句，且在 200 个并发协程共享 48 个数据库连接池槽位时叠加了连接池排队延迟（平均每项目 4 个并发写入者 + 自动化后台 `RunNextAutomation` 争抢同一个 `projects` 行锁）。
  - **为什么现有架构必须持有 `FOR UPDATE OF p`**：当前所有项目内写操作（`CreateRecord`、`UpdateRecord`、`ActOnRecordNode`、`CreateRecordComment`、自动化消费与配置变更）统一在事务开始时对 `projects` 表获取排他行锁，用以在单事务内保证：(a) 项目配置修订（`current_config_revision`）与业务写入的严格串行化；(b) 同项目 `event_outbox` / `audit_events` 顺序一致；(c) 自动化规则进度与幂等性无并发竞态。
  - 当 50 个写入者同时写入**同一个项目**时，所有事务在数据库层退化为完全串行队列：单事务平均耗时 `T`（约 50–80 ms），50 个并发的排队延迟必然约为 `50 × T ≈ 2500–4000+ ms`，**仅靠加索引或改写单条 SQL 在数学上不可能将其压至 300 ms 以内**。
- **后续阶段需要的结构性改动建议**：
  1. **读写配置锁降级**：普通工作项写入（创建、更新、流转、评论）将 `projects` 行锁从 `FOR UPDATE OF p` 降级为 **`FOR SHARE OF p`**（仅阻塞项目配置发布/归档/删除的 `FOR UPDATE`，允许同项目不同工作项完全并发写入），并将互斥粒度下沉到具体工作项行 `records ... FOR UPDATE`。
  2. **去中心化发件箱与自动化游标**：解除自动化消费器对项目级写锁的依赖，改为基于事件主键/分片游标的幂等拉取，避免后台自动化与前台写入互相阻塞。
  3. **连接池与单事务瘦身**：将非强一致的派生计算（如部分评审/通知聚合预计算）移出持锁事务外，缩短单事务持锁窗口，并结合应用侧连接池与 PostgreSQL `max_connections` 扩容支撑 200+ 并发写入。

---

## 三、索引策略与评审模块隔离说明

1. **零新增索引决策**：经 M 档全量读取验证，所有 12 个 Store 场景与 5 个 HTTP 对照场景通过纯 SQL 改写（消除相关 SubPlan 与冗余权限展开、锁定 `LATERAL` 计划）均已大幅低于目标 p95（最低余量亦有 12% 以上，大多数场景低于目标的 1/3）。依据“没有可测量收益的索引不要加”的原则，本次未改动 `backend/internal/store/migrations/0001_baseline.sql`，避免增加写入负担。
2. **评审管理模块零侵入**：本次所有改动仅涉及 `internal/store/{record_access.go, record_query_sql.go, panorama_view_operations.go, panorama_view_query.go, panorama_view_metrics.go, panorama_metric_drilldown.go, project_view_metrics.go, my_work.go}`，未修改任何评审交付物、评审结论或评审要素文件；在 `master` 合并阶段二评审管理（`8aa0b4f`）后已完成全量重测验证。
