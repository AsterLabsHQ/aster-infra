# 阶段四：性能与规模基准 — 交付审核报告

按 `docs/plan-gemini-performance.md` 完成了阶段四全部 5 步实现与验证。代码全部在独立 worktree `D:\Workspace\Bubble\ones\backend-perf` 上按线性分支栈提交，**未修改 `D:\Workspace\Bubble\ones\backend`，未提交到 `master`，也未合并**。所有分支均已 rebase 到包含阶段二评审管理的最新 `master`（`8aa0b4f02a07505ed444813c1cc110a0e8140f24`），并基于合并后的代码重测了第 4 步的 M 档读写基准及全量回归。

---

## 一、分支栈、提交号与全量回归结果

所有步骤按要求单独提交，提交前执行 `store` 包独立回归（`-p 1 -parallel 2 -count=1 -timeout 40m`）、其余全部后端包回归、`go vet -mod=readonly ./...` 及 `staticcheck -checks U1000 ./...`，且未与 `ones_bench` 基准同时运行。

| 步骤 | 分支名 | 提交号（Rebase 后） | 验证树 Hash | 父提交 | 全量回归结果（`store` / 其余包） | `vet` & `U1000` |
|---|---|---|---|---|---|---|
| 1 | `feature/perf-seed` | `d1accb0`（重放前 `663ccfb`） | `cd48beabeba9ed9578c2b275d0daf6b6b3e34e95` | `8aa0b4f` (`master`) | `store` 677 pass (1117.48s) / 其余 295 pass（合并前提交验证） | CLEAN |
| 2 | `feature/perf-read-bench` | `d8c7227`（重放前 `8102e54`） | `e976d3fde86f0074f5f331a3967b75c1175d33cb` | `d1accb0` | `store` 677 pass (1251.02s) / 其余 297 pass（合并前提交验证） | CLEAN |
| 3 | `feature/perf-write-load` | `bc016dd`（重放前 `033fade`） | `00ad3c00e27ad024d634652ac61212cb5e354fec` | `d8c7227` | `store` 677 pass (1215.83s) / 其余 298 pass（合并前提交验证） | CLEAN |
| 4 | `feature/perf-slow-queries` | `a156ec9` | `9ad2f60fb5991f7938485a50f8f521451b55b5ce` | `bc016dd` | **`store` 715 pass (1185.20s) / 其余 308 pass**（合并 `8aa0b4f` 后） | CLEAN |
| 5 | `feature/perf-docs-fast` | `dcc71da` | `1e6ae770d76b32955a771932d49a42b21b1ae66e` | `a156ec9` | **`store` 715 pass (1150.80s) / 其余 310 pass**（合并 `8aa0b4f` 后） | CLEAN |

### 规则遵守核对

- **数据库隔离**：所有基准命令（`bench-seed`、`bench-run`、`bench-write`、`bench-fast`）在解析 DSN 与建立连接后双重校验 `current_database() = 'ones_bench'`；实测传入 `ones_test` 直接报错退出（`exit 1`）。
- **数据库基线零变更**：未修改 `backend/internal/store/migrations/0001_baseline.sql`（纯 SQL 改写已让全部 12 项读取场景与 5 项 HTTP 对照场景达标，未引入无收益索引），未新增任何迁移文件。
- **评审管理零冲突**：未改动任何 `record_plan_deliverable*`、`record_plan_generated_deliverable_projection.go`、评审结论或评审要素相关文件。
- **权限与接口行为不变**：不改变任何 API 契约或权限语义，`permissionFiltered` / `partial` 仍严格按调用者读取范围判断，无存在性侧信道。
- **阶段三注意事项落实**：公共逻辑抽取为共享辅助函数（`entityTypeUnrestricted`、`disableWideUnionParallelism`、`attachReadBenchComparison`、`CompareReadBenchReports`），未复制粘贴现有逻辑。

---

## 二、第 1 步验收：规模数据生成器（`ones bench-seed`）

- 变更文件：`internal/bench/{guard.go, scale.go, rng.go, seed_prototype.go, seed.go, verify.go, manifest.go, seed_test.go}`、`cmd/ones/{bench_cmd.go, bench_cmd_test.go, main.go}`；顺带修复了 `internal/store/record_plan_critical_path.go` 中跨项目节点前置排期查询误查不存在的 `record_plan_settings` 表的既有缺陷（改为复用 `loadRecordPlanSettings`）。
- 实测三档规模全部在 `ones_bench` 上生成并通过业务接口与三身份（`admin`、`restricted_member`、`app`）权限抽查：

| 档位 | 项目 / 工作项 / 通知 | 总耗时 | Go 内存峰值（Heap / Sys） | 确定性校验和（`--seed=42`） | 业务抽查 |
|---|---|---:|---|---|---|
| `S`（日常） | 50 / 20,000 / 40,000 | `48.97s`（合并后 `48.69s`） | `21.3 MB / 43.0 MB` | `5cd6e0be137fbc2c...`（两次运行逐字节一致） | PASS |
| `M`（默认） | 200 / 200,000 / 1,000,000 | `367.65s`（**6 分 08 秒 < 15 分钟目标**） | `35.0 MB / 51.0 MB` | `df515096868c0a5c...`（多次运行完全一致） | PASS |
| `L`（上限） | 1,000 / 1,000,000 / 10,000,000 | `5898.55s`（约 98 分钟） | **`45.0 MB / 71.8 MB`（远低于 1 GB 上限）** | `e1448ed62b4fd802...` | PASS |

---

## 三、第 2 步 & 第 4 步验收：M 档读取基准报告（修复前 vs 修复后）

- 完整报告文件：
  - 修复前（第 2 步原始 M 档基线，含全部超标 `EXPLAIN ANALYZE, BUFFERS`）：`docs/perf/2026-12-01-M.md` & `docs/perf/2026-12-01-M.json`
  - 修复后（第 4 步合并 `8aa0b4f` 后重测 M 档）：`docs/perf/2026-12-02-M.md` & `docs/perf/2026-12-02-M.json`
- 环境：`windows/amd64`（20 CPU）、`go1.25.0`、`PostgreSQL 17.7`（`shared_buffers=128MB`、`work_mem=4MB`、`effective_cache_size=4GB`、`max_connections=100`），M 档数据库大小约 `2308 MB`。

### 全量 12 项 Store 场景 + 5 项 HTTP 对照场景汇总（M 档，p95 单位 `ms`）

| 场景 | 通道 | 身份 | 目标 p95 | 修复前 p95 | 修复后 p95 | 修复后 p50 / p99 | 修复后结论 |
|---|---|---|---:|---:|---:|---|---|
| 单项目工作项列表第 1 页 (`project_list_page1`) | store | `admin` / `restricted` / `app` | 200 | 18.05 / 21.83 / 24.87 | **13.42 / 15.66 / 18.74** | 10.70–12.59 / 20.59–34.82 | **PASS** |
| 单项目复杂查询 3 筛选+公式排序第 10 页 (`project_query_filtered_sort_p10`) | store | `admin` / `restricted` / `app` | 300 | 140.21 / 184.28 / 199.66 | **220.99 / 171.80 / 171.39** | 128.62–194.34 / 173.32–231.43 | **PASS** |
| 跨项目工作项查询 20 项目 (`cross_project_query_20`) | store | `admin` / `restricted` / `app` | 500 | 46.47 / 101.50 / 63.46 | **47.81 / 128.34 / 125.58** | 26.59–43.87 / 87.21–189.05 | **PASS** |
| 全景视图记录查询 100 数据源 (`panorama_records_100`) | store | `admin` / `restricted` (`app` N/A) | 1000 | 238.00 / 338.89 | **199.70 / 192.27** | 157.87–172.03 / 204.02–210.51 | **PASS** |
| 全景视图度量查询 100 数据源二维分组 (`panorama_metrics_100_2d`) | store | `admin` / `restricted` (`app` N/A) | 1500 | **26658.87 / 超时(>60s)** | **178.60 / 165.91** | 155.13–155.91 / 169.57–189.36 | **PASS (149× / >360×)** |
| 项目视图图表 3 张（单图口径） (`project_view_charts`) | store | `admin` / `restricted` / `app` | 500 | **1091.50** / 302.54 / 300.48 | **59.99 / 52.60 / 56.84** | 43.07–43.60 / 70.28–83.08 | **PASS (18.2×)** |
| 度量看板 10 张（单图口径） (`metric_board_10_charts`) | store | `admin` / `restricted` / `app` | 500 | **582.81 / 574.08** / 396.90 | **72.82 / 440.02 / 146.46** | 52.25–352.87 / 77.67–441.69 | **PASS (8.0×)** |
| 工作项详情 + 历史第 1 页 (`record_detail_and_history`) | store | `admin` / `restricted` / `app` | 150 | 28.35 / 29.01 / 18.35 | **17.40 / 25.03 / 10.65** | 6.06–12.06 / 27.19–44.58 | **PASS** |
| 计划表 2000 行含关键路径 (`record_plan_critical_path`) | store | `admin` / `restricted` / `app` | 500 | 81.79 / 81.13 / 104.69 | **89.19 / 89.37 / 89.68** | 56.39–63.50 / 103.06–168.93 | **PASS** |
| 我的工作 (`my_work`) | store | `admin` / `restricted` (`app` N/A) | 300 | 22.24 / 164.16 | **16.63 / 171.06** | 12.28–115.44 / 58.92–204.76 | **PASS** |
| 通知列表第 1 页 (`notifications_page1`) | store | `admin` / `restricted` (`app` N/A) | 100 | 29.08 / 33.43 | **33.91 / 35.93** | 18.95–21.81 / 42.54–53.06 | **PASS** |
| 通知未读数 (`notifications_unread_count`) | store | `admin` / `restricted` (`app` N/A) | 30 | 9.72 / 16.41 | **7.44 / 13.44** | 5.74–8.76 / 17.21–28.84 | **PASS** |
| [HTTP 对照] 列表第 1 页 (`http_project_list_page1`) | http | `admin` / `restricted` / `app` | 200 | 22.83 / 19.76 / 22.36 | **18.56 / 16.82 / 15.91** | 11.25–12.52 / 25.89–45.15 | **PASS** |
| [HTTP 对照] 详情+历史 (`http_record_detail_and_history`) | http | `admin` / `restricted` / `app` | 150 | 24.24 / 26.45 / 11.10 | **17.76 / 27.85 / 9.66** | 6.85–13.62 / 22.53–42.40 | **PASS** |
| [HTTP 对照] 计划表关键路径 (`http_record_plan_critical_path`) | http | `admin` / `restricted` / `app` | 500 | 77.64 / 83.49 / 84.19 | **80.09 / 87.22 / 85.46** | 60.39–69.63 / 93.20–175.00 | **PASS** |
| [HTTP 对照] 通知第 1 页 (`http_notifications_page1`) | http | `admin` / `restricted` (`app` N/A) | 100 | 27.81 / 35.38 | **28.88 / 33.62** | 18.47–21.59 / 36.49–54.42 | **PASS** |
| [HTTP 对照] 通知未读数 (`http_notifications_unread_count`) | http | `admin` / `restricted` (`app` N/A) | 30 | 14.12 / 18.95 | **8.69 / 14.82** | 6.66–9.76 / 12.51–22.62 | **PASS** |

> 结论：合并阶段二评审管理并应用第 4 步修复后，**全部 17 项读取与 HTTP 对照场景在三种身份下 100% 达标**。

---

## 四、第 3 步验收：M 档并发写入压测报告（修复前 & 修复后对照）

- 完整报告文件：
  - 第 3 步基线（合并前）：`docs/perf/2026-12-01-write.md` & `docs/perf/2026-12-01-write.json`
  - 第 4 步复测（合并 `8aa0b4f` 后）：`docs/perf/2026-12-02-write.md` & `docs/perf/2026-12-02-write.json`

| 场景 | 轮次 | 成功写入 | 吞吐 (ops/s) | p50 / p95 / p99 (ms) | 预期 409 | 死锁 | 意外错误 | 审计 / 发件箱 / @提及通知 / 自动化执行 | 排空后积压 | 对账 |
|---|---|---:|---:|---|---:|---:|---:|---|---:|---|
| `single_project_50w`（50 并发，单项目 60s） | 修复前 | 1,133 | 18.3 | 2295.24 / **2977.89** / 3207.37 | 182 | **0** | **0** | +2350 / +2350 / 333=333 / +379 | 0 / 0 / 0 | **PASS** |
| `single_project_50w`（50 并发，单项目 60s） | 合并 `8aa0b4f` + 修复后 | 790 | 12.5 | 2978.11 / **5234.87** / 6220.31 | 157 | **0** | **0** | +1631 / +1631 / 231=231 / +263 | 0 / 0 / 0 | **PASS** |
| `multi_project_200w`（200 并发，50 项目 60s） | 修复前 | 19,751 | 325.2 | 419.18 / **1321.44** / 1919.36 | 1,566 | **0** | **0** | +39863 / +39863 / 5228=5228 / +6324 | 0 / 0 / 0 | **PASS** |
| `multi_project_200w`（200 并发，50 项目 60s） | 合并 `8aa0b4f` + 修复后 | 20,040 | **330.4** | 417.37 / **1310.20** / 1882.06 | 1,593 | **0** | **0** | +40554 / +40554 / 5322=5322 / +6453 | 0 / 0 / 0 | **PASS** |

- **锁等待采样（`pg_locks`，100ms 间隔）**：99%+ 锁等待集中在同一语句 `SELECT p.id, ... FROM projects p JOIN project_members m ON ... FOR UPDATE OF p`（单项目采样 21,042 / 15,940 次；多项目采样 2,071 / 2,484 次）。
- **结论**：死锁为 0、意外错误为 0、审计/发件箱/通知/自动化 100% 对账通过且无积压；第 4 步零新增索引未造成任何写入退化（多项目吞吐反由 325.2 略升至 330.4 ops/s）。单项目 50 并发与多项目 200 并发的 p95 仍超过 300 ms 目标，属于项目级排他行锁 `FOR UPDATE OF p` 带来的结构性串行上限，具体原因与后续架构改造方案已详述于 `docs/perf/slow-queries.md`。

---

## 五、第 4 步验收：慢查询清单与修复摘要

完整清单见 **`docs/perf/slow-queries.md`**，共登记 6 项（SQ-1 至 SQ-6）：

1. **SQ-1 `panorama_metrics_100_2d`（已修复并达标）**：`panoramaColumnValue` 对单选列使用每行相关 `field_options` 子查询（128,594 次索引扫描、393,338 次 buffer hit、2040 kB 磁盘外部排序）触发 3,806 个 LLVM JIT 函数耗时 24.58s；且受限成员在 100 分支上重复展开 12 表 `recordVisibilitySQL` 导致 >60s 超时。改为同事务已加载选项的参数化 JSONB 查表 + `entityTypeUnrestricted` 简化无限制类型谓词 + `disableWideUnionParallelism` 防 `/dev/shm` 溢出后，管理员 `26658.87 ms → 178.60 ms`，受限成员 `>60s → 165.91 ms`。
2. **SQ-2 `project_view_charts`（已修复并达标）**：同源 SubPlan 触发 125 / 69 个 JIT 函数（882 ms / 517 ms）。修复后管理员 `1091.50 ms → 59.99 ms`，受限成员 `302.54 ms → 52.60 ms`，应用 `300.48 ms → 56.84 ms`。
3. **SQ-3 `metric_board_10_charts`（已修复并达标）**：修复后管理员 `582.81 ms → 72.82 ms`，受限成员 `574.08 ms → 440.02 ms`，应用 `396.90 ms → 146.46 ms`。同时记录受限成员剩余耗时来自 `bug` 类型 `visibility='participants'` 对 8,796 行逐行调用 `project_record_is_participant`，给出后续物化参与者索引表演进建议。
4. **SQ-4 `panorama_records_100`（附加受益）**：受限成员由 `338.89 ms → 192.27 ms`，管理员由 `238.00 ms → 199.70 ms`。
5. **SQ-5 `my_work`（预防性计划锁死）**：`record_node_attempts` 的 JSONB 过滤谓词存在 ~100× 行数估算偏差，易退化为全租户 `Merge Join`。改为 `potential_node_work AS MATERIALIZED` + `JOIN LATERAL` 点查，锁死低成本执行计划。
6. **SQ-6 并发写入压测（未达 300 ms，结构性限制）**：明确归因于 `projects` 行级排他锁 `FOR UPDATE OF p`，给出后续阶段三项结构性改造方向（写事务降级为 `FOR SHARE OF p` + 记录级 `FOR UPDATE`、解耦自动化消费锁依赖、缩短持锁事务与扩容连接池）。

---

## 六、第 5 步验收：文档与快速基准（< 5 分钟）

- **`README.md`**：新增「性能基准」章节，完整说明 `ones_bench` 建库命令、三档数据生成、全量读取/写入压测、快速基准与 `--compare` 回归对比命令及报告路径。
- **`ones bench-fast` & `--compare`**：
  - 实现文件：`cmd/ones/{bench_cmd.go, bench_cmd_test.go, main.go}`、`internal/bench/{compare.go, compare_test.go, read_bench.go, read_report.go}`。
  - 在 `ones_bench` 实测 `ones bench-fast --seed=42 --duration=2s --output=docs/perf/2026-12-02-S-fast`：
    - 从零重建 S 档数据 + 校验：`48.69s`
    - 13 项关键读取/HTTP 场景（三身份）：`64.82s`
    - **总耗时：`113.54s`（1 分 54 秒，远低于 5 分钟目标）**，13/13 场景全部 **PASS**（报告见 `docs/perf/2026-12-02-S-fast.{md,json}`）。
  - 另端到端实测 `--skip-seed --duration=1s --compare=docs/perf/2026-12-02-S-fast.json`（耗时 `39.64s`），正确输出「与基线报告对比」Markdown 表格与 JSON `comparison` 字段。
