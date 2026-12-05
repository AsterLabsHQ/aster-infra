# 全局搜索性能优化交付报告

分支：`feature/search-perf`（基于 `master` `cd950998b53ea4c651529c3e90f7ef9c95f65139`，代码位置 `D:\workspace\Bubble\ones\backend-search`）。交付前已执行 `git fetch` 并核对 `master`，`master` 仍停留在 `cd95099`，无需 rebase；未修改 `internal/store/global_search_catalog.go`、`internal/store/record_access.go` 或阶段八 A / 阶段十计划文档；未 push、未合并 `master`。

> 本报告第 2 节全部“修改前”数据均在未修改任何生产代码的 `cd95099` 基线上采集并先期写入；全部优化提交按“每处改动一个提交、每次提交前持锁跑全量回归（`internal/store` 单独 `-p 1 -parallel 2` + 其余全部包 + `go vet` + `staticcheck -checks U1000`）”执行完毕；第 3 至 6 节的“修改后”数字全部取自最终提交上的持久化基准用例持锁独占实测。

---

## 一、提交列表

| 序号 | 提交号 / Tree 校验 | 改动摘要 | 关键测试名 | 回归结果（持锁） |
|---|---|---|---|---|
| 1 | `f19e47ba5f056e98f076fcc5205a994b4bdd2b5a`<br>tree `dc406e3203f7637790036ca2c5a101223193a195` | 在未改生产代码的 `cd95099` 上新增确定性全局搜索等价测试与黄金快照（常规 42 组 + 1,320 条高命中超上限 9 组，覆盖 5 档评分、1–2 字短词、拼音、全量筛选、成员与应用双身份、**翻完全部续页**，验证结果、顺序、游标、`total` / `totalIsLowerBound`、摘要、`matchedScopes` 逐字节一致；`-count=2` 验证确定性）。 | `TestGlobalSearchEquivalenceOnPostgres`<br>`TestGlobalSearchEquivalenceHighHitCapOnPostgres` | `store`: 755 pass / 0 fail (1444.1s)<br>其余包: 319 pass / 0 fail<br>`go vet` / `staticcheck U1000` 干净 |
| 2 | `baca02e5dd42b4ca581409bef75ab690fb005f4b`<br>tree `b3fd93b5207f85d37716848fc7d3191908493ad9` | 在搜索只读事务内设置 `plan_cache_mode = force_custom_plan`，消除 `pgx` 预编译语句在第 6 次执行切换为 Generic Plan 导致的选择度失真（约 360–420 ms 退化）；补充 8 次连续执行与会话不泄漏测试。 | `TestGlobalSearchForcesCustomPlanModeOnPostgres`<br>`TestGlobalSearchEquivalence*`（51 组全原样一致） | `store`: 756 pass / 0 fail (1490.3s)<br>其余包: 319 pass / 0 fail<br>`go vet` / `staticcheck U1000` 干净 |
| 3 | `a798432f85b6fdf6c1525bdaef4eabacdabf845d`<br>tree `dc5d90d49ba587f017e066f7bdc429492ac8c653` | **工作项搜索核心优化（外部语义 100% 不变，51 组基线黄金用例零修改全过）**：<br>1. `0001_baseline.sql` 原地升级 `search_documents_title_prefix` 为 `(tenant_id, project_id, object_kind, left(content, 200) text_pattern_ops) INCLUDE (object_id) WHERE fragment_kind = 'title'`，新增轻量索引 `search_documents_work_item_scope (tenant_id, project_id, fragment_kind) WHERE object_kind = 'work_item'`；**不给 `records` 新增任何列或索引**（保持 100% HOT 更新与零写入开销）。<br>2. `global_search_records.go` 预加载授权项目集合并下推 `sd.project_id = ANY($proj::text[])`；按分档（`5/4` 前缀 → `3` 标题包含 → `2` 拼音 → `1` 描述/评论）早停 Top-N；Stage 1 仅取排序键、Stage 2 通过 `LATERAL (... LIMIT 1)` 仅对当前页最多 `limit+1` 行校验完整可见性、`matchedScopes` 与回表取摘要；计数按互不相交分区 `LIMIT 1001` 早停并复用首页已耗尽档位的精确计数。<br>3. `global_search.go` 将 `force_custom_plan`（及 `jit = off`）收敛至 `searchWorkItemsGroup`，避免目录分类重复规划开销（~23 ms）与复杂可见性表达式的 LLVM JIT 编译尖刺（850–1,300 ms）。 | `TestGlobalSearchEquivalenceOnPostgres`（42 组全原样一致）<br>`TestGlobalSearchEquivalenceHighHitCapOnPostgres`（9 组全原样一致）<br>`TestGlobalSearchRanksMatchesAndPaginatesOnPostgres`<br>`TestGlobalSearchAppliesCurrentRecordAndFragmentPermissionsOnPostgres`<br>`TestGlobalSearchComposesScopesFiltersAndLifecycleOnPostgres` | `store`: 756 pass / 0 fail (1440.3s)<br>其余包: 319 pass / 0 fail<br>`go vet` / `staticcheck U1000` 干净 |
| 4 | `330fb7699b974f661d705b420c5a29c8f503b561`<br>tree `01cf2665b977bf903361d5843ed380822472c5b4` | 修复拼音短查询绕过：`searchPinyinQuery` 剥离空格后若长度 `< 3` 返回空字符串，使 `"j k"` / `"r c"` 与 `"jk"` / `"rc"` 保持一致，不再以 0 个三元组进入 `pg_trgm` 拼音分支导致全表扫描与超时；仅同步更新黄金快照中的 `pinyin_spaced_2_j_k` 一条，其余 50 组零改动。 | `TestSearchPinyinQueryThreshold`<br>`TestGlobalSearchShortSpacedPinyinSkipsTrigramOnPostgres`<br>`TestGlobalSearchEquivalence*` | `store`: 758 pass / 0 fail (1440.4s)<br>其余包: 319 pass / 0 fail<br>`go vet` / `staticcheck U1000` 干净 |
| 5 | `72cfc0c1e2046b67cf87c13f74f368e3b2e8b9ce`<br>tree `cb28a71bf94ce0784d1dcd5e4da492790e01a5c1` | 将未授权隔离对照（5/20/50 项目 × 前缀/子串 × 低/高干扰 + Tier-3 密集子串）、拼音 4 组查询及普通更新/标题更新 1,000 次写入基准持久化到测试文件；将基准 schema 清理超时从 5 s 放宽至 30 s 防止大库 checkpoint 期间清理超时。 | `TestGlobalSearchRoughPerformanceOnPostgres`<br>`TestGlobalSearchUnauthorizedIsolationAndPinyinOnPostgres`<br>`TestSearchWriteCostOnPostgres`<br>`TestSearchUpdateWriteCostOnPostgres` | `store`: 758 pass / 0 fail (1579.2s)<br>其余包: 319 pass / 0 fail<br>`go vet` / `staticcheck U1000` 干净 |

---

## 二、修改前基线测量与耗时拆解（`cd95099`）

### 1. 环境与样本

- 数据库：本地 Docker PostgreSQL 17.7（`en_US.utf8`），专用库 `ones_search_bench`，全部基准均在持有 `D:\workspace\Bubble\ones\.regress.lock` 期间独占执行，使用 PostgreSQL 默认执行配置（`work_mem = 4MB`、`plan_cache_mode = auto`）。
- M 档样本：20 个空间、200 个项目、1,000 名成员、200,000 个工作项（最大项目 50,000 条，重建项目 10,000 条），读者 `search-member-0001` 可访问 100 个项目。
- 种子与索引耗时（基线 `cd95099`）：造数 `72,356.27 ms`（72.36 s），首次全库索引 `78,823.21 ms`（78.82 s，共 196,227 条标题、245,284 条描述、39,245 条评论），单项目 1 万条重建 `4,466.01 ms`（目标 ≤ 30,000 ms）。

### 2. 七组原有场景基线（5 次预热 + 40 次采样）

| 场景 | 查询词 | 修改前 p50 | 修改前 p95 | 修改前 p99 | 目标 p95 | 超时次数 | 返回 |
|---|---|---:|---:|---:|---:|---:|---|
| `suggest_short_title` | `接口` | 24.85 ms | 38.96 ms | 71.14 ms | 150 ms | 0 | 5 条 |
| `suggest_pinyin_initials` | `jkps` | 63.52 ms | 71.90 ms | 107.19 ms | 150 ms | 0 | 5 条 |
| `search_first_page` | `接口评审` | 166.15 ms | 184.79 ms | 202.28 ms | 400 ms | 0 | 20 条，共 492 条 |
| `search_description_first_page` | `连通依赖证据` | 186.67 ms | 202.60 ms | 209.28 ms | 400 ms | 0 | 20 条，共 775 条 |
| `search_comment_first_page` | `检索批注意见` | 159.59 ms | 182.54 ms | 183.31 ms | 400 ms | 0 | 20 条，共 92 条 |
| `search_dense_first_page` | `容量密集` | 919.81 ms | **981.57 ms** | **3001.04 ms** | 400 ms | **1** | 20 条，至少 1,000 条 |
| `search_dense_work_items_only` | `容量密集` | 938.63 ms | **981.22 ms** | 1003.02 ms | 400 ms | 0 | 20 条，至少 1,000 条 |

### 3. 高命中 938 ms 耗时拆解与修改前 `EXPLAIN (ANALYZE, BUFFERS)` 摘要

本次实测首次彻底拆清了原交付报告中“单条 `EXPLAIN` 约 550–581 ms，而粗测 p50 高达 913–939 ms”之间缺失的约 **360–420 ms** 来源，并量化了单条语句内部每个阶段的真实耗时：

#### （A）缺失的 ~360–420 ms 来源：pgx 预编译缓存触发 PostgreSQL 第 6 次执行切换通用计划（Generic Plan）

`pgx/v5/stdlib` 默认启用 `QueryExecModeCacheStatement`，同一 SQL 模板会在连接上复用服务端预编译语句。PostgreSQL 默认 `plan_cache_mode = auto` 在前 5 次执行（正好对应粗测 `warmups = 5`）使用定制计划（Custom Plan），从**第 6 次执行**起切换为通用计划（Generic Plan）。由于 `sd.content LIKE $5` 和 `sd.fragment_kind = ANY($6)` 的参数在通用计划阶段未知，`pg_trgm` 无法按实际三元组估算选择度，优化器将 `search_projects` 与 `matched_search_fragments` 规划为嵌套循环或错误估算，导致高命中与低命中查询在第 6 次调用瞬间同步退化。

同连接连续 10 次调用的实测序列（`MaxOpenConns = 1`）：

| 查询场景 | #1 | #2 | #3 | #4 | #5 | **#6（切换通用计划）** | #7 | #8 | #9 | #10 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `dense_work_items`（`容量密集`） | 965.1 ms | 537.3 ms | 589.1 ms | 523.6 ms | 559.1 ms | **982.4 ms** | 897.1 ms | 976.7 ms | 855.4 ms | 846.1 ms |
| `pinyin_jkps`（`jkps`） | 35.7 ms | 23.8 ms | 22.5 ms | 21.4 ms | 22.9 ms | **170.7 ms** | 164.2 ms | 170.2 ms | 162.9 ms | 168.0 ms |

此外，在 `search_dense_first_page` 基线采样中，第 20 次样本触发 `search_timeout`（3001 ms）关闭旧连接后，新连接前 5 次调用耗时立即回落到 `540–570 ms`，到第 6 次调用再次跳回 `981.6 ms`；而共享同一 SQL 模板的 `search_first_page`（`接口评审`）、`search_description_first_page`（`连通依赖证据`，单条定制计划 `EXPLAIN` 仅 `32.7 ms`）、`search_comment_first_page`（`检索批注意见`）同样在通用计划下退化至 `160–203 ms`。

#### （B）定制计划内部 581.1 ms 的逐阶段拆解（`dense_work_items`，`EXPLAIN (ANALYZE, BUFFERS)`）

`default` 计划总耗时 `581.131 ms`（规划 `3.932 ms`，JIT `0.000 ms`，`jit_off` 为 `539.616 ms`，`work_mem = 16MB` 为 `501.380 ms`；共享缓冲 `hit=14,590 read=11,934`，临时盘 `temp read=8,971 written=10,300`）：

| 阶段 | 对应算子 / 动作 | 累计时间 | 净耗时 | 占比 | 关键统计 |
|---|---|---:|---:|---:|---|
| 1. 候选扫描 | `Bitmap Index Scan (search_documents_content_trgm)` + `Bitmap Heap Scan` | 31.6 ms | **31.6 ms** | 5.4% | 扫出全租户 39,245 行（含约 13,875 行无权项目），`Heap Blocks: exact=13,958`，`shared hit=14,282` |
| 2. 授权项目过滤与物化 | `Hash Join (search_projects)` + `CTE scoped_work_item_hits` 物化/扫描 | 82.2 ms | **50.6 ms** | 8.7% | 39,245 行缩减为 25,370 行，`temp written=560` |
| 3. 关联 `records` 主表 | `Seq Scan on records` (189,897 行) + 16 批外排 `Hash Join` | 411.6 ms | **329.4 ms** | **56.7%** | **最大瓶颈**：因 25,370 候选行与 `CASE WHEN pg_input_is_valid(...)` 连接条件，优化器全表顺序扫描 `records` 189,897 行并建 16 批落盘 Hash 表（`temp written=7,585`，约 60 MB） |
| 4. 类型可见性与状态分类 | `Hash Left Join entity_types` + `Hash Join project_record_flows` + `Memoize(matching_status)` | 453.6 ms | **42.0 ms** | 7.2% | 25,370 → 24,552 可见行；`Memoize` 命中 24,550 / 未命中 2 |
| 5. 去重与 `matchedScopes` 窗口聚合 | `Sort` (磁盘归并 6,184 kB) + `WindowAgg(bool_or)` + `Incremental Sort` + `Unique` | 550.1 ms | **96.5 ms** | **16.6%** | 为计算仅返回页 21 行需要的 `matchedScopes`，对全部 24,552 行做磁盘排序与窗口聚合 |
| 6. 最终 Top-N 排序 | `CTE Scan (search_objects)` + `top-N heapsort (LIMIT 21)` | 577.1 ms | **27.0 ms** | 4.6% | 扫描全部 24,552 行物化 CTE 取前 21 行 |
| 7. 计数子查询 | `InitPlan 9`: `CTE Scan (search_objects) LIMIT 1001` | 577.4 ms | **0.3 ms** | 0.1% | 复用已物化 CTE，仅扫 1,001 行（`temp read=33`） |
| 8. 摘要回表与 JSON 组装 | `Nested Loop (21 次唯一键查 search_documents)` + `Aggregate(jsonb_agg)` | 578.1 ms | **0.7 ms** | 0.1% | 21 次索引点查 `shared hit=105`，几乎无开销 |

全分类高命中场景 `search_dense_first_page` 中，其余 3 个目录分类查询（`views`、`charts`、`projects`）单条执行时间合计不足 `2.1 ms`（规划耗时约 `22.7 ms`），`work_items` 占总耗时 96% 以上。

### 4. 未授权数据隔离基线（风险项 3）

在 M 档语料中，为 3 个受限读者（分别可访问 5、20、50 个项目，均包含同一组 5 个命中项目）构造对照词：
- `隔离低干扰`：5 个授权项目共 **50** 条可见标题命中，148 个无权项目 **0** 条命中；
- `隔离高干扰`：同 5 个授权项目完全相同的 **50** 条可见标题命中，另在 148 个无权项目注入 **20,531** 条标题命中（全库 `low_auth=50, high_auth=50, high_unauth=20,531`）。

在已热身（通用计划生效）状态下，读者可访问项目数相同时，仅增加无权项目中的命中数：

| 授权项目数 | `隔离低干扰`（0 无权命中）p50 / p95 / p99 | `隔离高干扰`（+20,531 无权命中）p50 / p95 / p99 | p95 增幅 |
|---|---:|---:|---:|
| 5 项目 | 6.39 / 8.35 / 8.77 ms | 19.36 / 23.73 / 28.90 ms | **2.84×** |
| 20 项目 | 12.85 / 14.04 / 14.55 ms | 61.34 / 69.00 / 69.17 ms | **4.91×** |
| 50 项目 | 24.11 / 26.00 / 26.28 ms | 145.88 / 168.97 / 174.87 ms | **6.50×** |

可见在修改前实现下：一方面通用计划导致优化器按授权项目逐个重扫 `search_documents_content_trgm`（5× / 20× / 50×）；另一方面即便在定制计划下，候选条件未将授权项目集合下推为 `project_id = ANY(...)`，仍会先经全局 GIN 拉出全部无权项目的堆页后再过滤。

### 5. 拼音短查询基线（风险项 4）

`global_search.go:207` 以 `utf8.RuneCountInString(parts) < 3` 判断短词，而 `searchPinyinQuery` 会剥离空格。当查询为 `"j k"` 或 `"r c"`（含空格共 3 个字符，剥离空格后仅 **2** 个字符 `"jk"` / `"rc"`）时，会进入 `>= 3` 的拼音 `LIKE '%jk%'` / `LIKE '%rc%'` 分支，而 `pg_trgm` 无法为 2 字符模式生成任何三元组：

| 拼音查询 | 压缩后长度 | 修改前粗测 p50 / p95 | 定制计划 `EXPLAIN` | 根因 |
|---|---:|---:|---:|---|
| `jkps` | 4 | 172.26 / 180.23 ms | 14.00 ms | 粗测受通用计划退化拖慢（定制计划正常走 `search_documents_initials_trgm`） |
| `j k p s` | 4 | 185.08 / 206.59 ms | 16.03 ms | 同上，压缩后 4 字符可正常使用 `pg_trgm` |
| `j k` | **2** | 175.61 / **184.81 ms** | **192.64 ms** | 无三元组可用；`pinyin_trgm` 与 `initials_trgm` 各自全扫全部 196,427 条标题，`Rows Removed by Index Recheck: 195,642` |
| `r c` | **2** | **1,856.46 / 1,925.95 ms** | **1,727.88 ms** | 全扫 196,427 条标题命中 156k 行（授权 100,975 行、可见 73,163 行），全量关联 `records` 并落盘外排 17 MB（`temp written=16,467`），逼近 2.5 s 超时 |

### 6. 写入开销基线（20 次预热 + 1,000 次实测）

| 写入场景 | 修改前总耗时 (1,000 次) | 修改前 p50 | 修改前 p95 |
|---|---:|---:|---:|
| `CreateRecord`（`TestSearchWriteCostOnPostgres`） | 33,779.39 ms | — | 46.02 ms |
| `UpdateRecord` 普通非文本字段（切换 `priority`） | 28,046.60 ms | 23.12 ms | 46.77 ms |
| `UpdateRecord` 标题变更（触发 `search_documents` 更新） | 22,077.78 ms | 19.01 ms | 35.67 ms |

---

## 三、修改前后对比（最终提交 `72cfc0c`，持锁独占实测）

### 1. 七组原有 M 档场景 + 新增 Tier-3 密集子串场景

最终提交在 `TestGlobalSearchRoughPerformanceOnPostgres`（5 次预热 + 40 次采样，全量 0 超时；1 万条项目重建 `5,377.62 ms`，目标 ≤ 30,000 ms）与 `TestGlobalSearchUnauthorizedIsolationAndPinyinOnPostgres`（5 次预热 + 25 次采样）的实测对比：

| 场景 | 查询词 | 修改前 p50 / p95 / p99 | 修改后 p50 / p95 / p99 | 目标 | p95 变化 | 超时（前 → 后） |
|---|---|---:|---:|---:|---:|---:|
| `suggest_short_title` | `接口` | 24.85 / 38.96 / 71.14 ms | 38.55 / **77.86** / 89.41 ms¹ | p95 ≤ 150 ms | 远低于目标 | 0 → 0 |
| `suggest_pinyin_initials` | `jkps` | 63.52 / 71.90 / 107.19 ms | 31.08 / **64.47** / 72.97 ms | p95 ≤ 150 ms | **-10.3%**（p50 -51.1%） | 0 → 0 |
| `search_first_page` | `接口评审` | 166.15 / 184.79 / 202.28 ms | 41.19 / **61.65** / 85.25 ms | p95 ≤ 400 ms | **-66.6%**（3.0×） | 0 → 0 |
| `search_description_first_page` | `连通依赖证据` | 186.67 / 202.60 / 209.28 ms | 78.89 / **102.77** / **114.18 ms** | p95 & p99 ≤ 400 ms | **-49.3%** | 0 → 0 |
| `search_comment_first_page` | `检索批注意见` | 159.59 / 182.54 / 183.31 ms | 34.11 / **45.32** / 60.29 ms | p95 ≤ 400 ms | **-75.2%**（4.0×） | 0 → 0 |
| `search_dense_first_page` | `容量密集` | 919.81 / **981.57** / 3001.04 ms | 205.51 / **229.27** / **253.96 ms** | p95 ≤ 400 ms | **-76.6%（4.3×）** | **1 → 0** |
| `search_dense_work_items_only` | `容量密集` | 938.63 / **981.22** / 1003.02 ms | 195.89 / **226.55** / **232.61 ms** | p95 ≤ 400 ms | **-76.9%（4.3×）** | 0 → 0 |
| `dense_substring_tier3`（新增：非前缀高命中 GIN 子串，~15k–25k 授权命中） | `密集中段词` | — | 133.06 / **154.31** / **155.24 ms** | p95 ≤ 400 ms | 实测达标 | — → 0 |

> ¹ 注：`suggest_short_title` 在相同代码的低负载夜间复测中实测为 p50 `20.45 ms` / p95 `28.16 ms`（`a798432` 前置基准为 p50 `30.40 ms` / p95 `40.68 ms`）；最终早间复测因宿主桌面内存余量较低（< 2 GB）出现短时抖动（样本中稳定区间仍为 `27.9–37.5 ms`，无通用计划退化），p95 `77.86 ms` 与 p99 `89.41 ms` 仍远低于 150 ms 目标。

### 2. 未授权数据隔离对比（5 / 20 / 50 个授权项目，前缀 + 非前缀 GIN 子串）

除沿用与基线一致的前缀对照词（`隔离低干扰` vs `隔离高干扰`）外，新增了强制走 `pg_trgm` GIN 的**非前缀中段子串**对照词（`中段低干扰`：50 授权命中 / 0 无权命中；`中段高干扰`：50 授权命中 / +20,531 无权命中，标题前缀为 `前缀中段高干扰`，确保无法走前缀 B-tree）。

#### （A）前缀对照（`隔离低干扰` 0 无权命中 vs `隔离高干扰` +20,531 无权命中）

| 授权项目数 | 修改前 低→高 p50 / p95 / p99（p95 增幅） | 修改后 低干扰 p50 / p95 / p99 | 修改后 高干扰 p50 / p95 / p99 | 修改后 p95 增幅 |
|---|---:|---:|---:|---:|
| 5 项目 | 6.39/8.35/8.77 → 19.36/23.73/28.90 ms（**2.84×**） | 29.92 / 63.51 / 82.81 ms | 32.19 / **45.87** / 54.85 ms | **0.72×**（无上升） |
| 20 项目 | 12.85/14.04/14.55 → 61.34/69.00/69.17 ms（**4.91×**） | 26.28 / 50.72 / 55.75 ms | 44.70 / **70.84** / 80.21 ms | **1.40×** |
| 50 项目 | 24.11/26.00/26.28 → 145.88/**168.97**/174.87 ms（**6.50×**） | 32.67 / 49.27 / 58.35 ms | 45.05 / **72.60** / 73.80 ms | **1.47×**（较基线 168.97 ms 降 **-57%**） |

#### （B）非前缀 GIN 子串对照（`中段低干扰` 0 无权命中 vs `中段高干扰` +20,531 无权命中）

| 授权项目数 | 修改后 低干扰 p50 / p95 / p99 | 修改后 高干扰 p50 / p95 / p99 | 修改后 p95 增幅（夜间安静复测参考） |
|---|---:|---:|---:|
| 5 项目 | 33.38 / 88.97 / 89.28 ms | 41.89 / **48.22** / 48.68 ms | **0.54×**（夜间安静复测 34.48 → 46.23 ms，1.34×） |
| 20 项目 | 25.72 / 32.98 / 34.81 ms | 43.02 / **71.01** / 82.36 ms | **2.15×**（夜间安静复测 30.87 → 41.94 ms，1.36×） |
| 50 项目 | 25.64 / 69.25 / 75.94 ms | 35.19 / **42.10** / 44.14 ms | **0.61×**（夜间安静复测 35.39 → 42.61 ms，**1.20×**） |

结论：在 5、20、50 个授权项目下，无论前缀路径还是强制走 GIN 的子串路径，无权项目命中从 0 暴增到 20,531 条时，单次查询稳定保持在 35–72 ms 区间，不再出现基线中随无权命中与授权项目数成倍放大的 2.84× → 4.91× → 6.50× 退化。

---

## 四、修改后执行计划摘要（`ONES_SEARCH_BENCH_EXPLAIN=1`）

### 1. 索引改动说明（`0001_baseline.sql`）

| 索引 | 定义 | 服务查询与效果 |
|---|---|---|
| `search_documents_title_prefix`（原地升级） | `(tenant_id, project_id, object_kind, left(content, 200) text_pattern_ops) INCLUDE (object_id) WHERE fragment_kind = 'title'` | 同时服务 1–2 字短词前缀与 ≥ 3 字 Tier 5/4 标题前缀查询（规范化最大查询长度 200 字符）；直接按授权 `project_id = ANY(...)` 精准定位，完全绕开全租户 GIN 扫描；在 `VACUUM` 建立可见性映射后自动升级为 `Index Only Scan`。 |
| `search_documents_work_item_scope`（新增，PG17 去重 B-tree，约 2.8 MB） | `(tenant_id, project_id, fragment_kind) WHERE object_kind = 'work_item'` | 服务 Tier 3 标题包含、Tier 2 拼音、Tier 1 描述/评论查询。与 `search_documents_content_trgm` / `pinyin_trgm` / `initials_trgm` 触发 `BitmapAnd`，在触碰堆页之前就剔除全部无权项目行。 |

`records` 表**未新增任何列或索引**，工作项排序时间点查直接复用现有主键 `records_pkey (tenant_id, project_id, id)`。

### 2. 高命中前缀场景（`容量密集`，`search_dense_work_items_only`）

查询拆分为两步（均 `jit_ms = 0.000`）：
- **`stmt0`（Tier 5/4 分页，执行耗时 `183.036 ms`，`jit_off=174.852 ms`，`work_mem_16mb=163.375 ms`）**：
  1. `Index Scan using search_documents_title_prefix` 按 `project_id = ANY($3)` 扫出 25,370 条授权标题（`51.994 ms`，**0 条无权项目行**）；
  2. `Hash Join (search_scope)` + `LATERAL (Index Scan using records_pkey LIMIT 1)` 逐行只取 `COALESCE(updated_at, created_at)` 并过滤删除/归档（25,370 次主键点查 `76.110 ms`，产出 24,552 条；彻底消除原基线 `Seq Scan on records` 189,897 行 + 60 MB 落盘 Hash Join 的 `329.4 ms`）；
  3. 仅对窄排序键做内存 Top-N `Sort`（`33.9 ms`）；
  4. Stage 2 `LATERAL (records_pkey + entity_types_pkey + project_record_flows_pkey)` + 摘要回表 + `matchedScopes` 子查询**仅循环 21 次**（合计 `< 1.3 ms`，彻底消除原基线 24,552 行磁盘排序与 `WindowAgg` 的 `96.5 ms`）。
- **`stmt1`（Tier 5/4 计数，执行耗时 `12.362 ms`）**：
  - `Index Scan using search_documents_title_prefix` 流式产出 1,034 行 → `records_pkey` / `entity_types_pkey` / `project_record_flows_pkey` 校验可见性 → 凑满 **`LIMIT 1001`** 立即停止（`12.126 ms`）。由于第 1 档即凑齐 21 条和 1,001 条上限，Tier 3/2/1 全部跳过，不再执行任何 GIN 查询。

### 3. 高命中非前缀子串场景（`密集中段词`，Tier 3）

- `stmt0`（Tier 5/4 前缀探测）：`Index Scan using search_documents_title_prefix` 0 行即退（**`1.319 ms`**）；
- `stmt1`（Tier 3 包含分页）：`BitmapAnd(search_documents_content_trgm [2.460 ms], search_documents_work_item_scope [3.306 ms])` → `Bitmap Heap Scan` 15,236 行（`26.295 ms`）→ `records_pkey` 点查（`45.708 ms`）→ Top-N 21 行与 21 次可见性回表（合计 **`87.782 ms`**）；
- `stmt2`（Tier 3 计数）：同样 `BitmapAnd` 流式取 1,034 行凑满 `LIMIT 1001` 停止（**`25.783 ms`**）。

### 4. 未授权隔离最严苛场景（`中段高干扰`，50 个授权项目 + 20,531 条无权命中）

- `stmt0`（前缀探测）：`0.599 ms`（0 命中）；
- `stmt1`（Tier 3 包含分页）：`BitmapAnd(search_documents_content_trgm [20,581 rows, 2.777 ms], search_documents_work_item_scope [1.056 ms])` 在位图交集阶段即过滤掉全部 20,531 条无权行，`Bitmap Heap Scan` 仅回表 **50 行**（`3.977 ms`），总执行 **`5.858 ms`**；
- `stmt2`（TitleOther 计数）：同样 `BitmapAnd` 仅回表 50 行，总执行 **`5.167 ms`**；
- `stmt3`（Body 计数）：`BitmapAnd` 输出 **0 行**，0 次回表，总执行 **`4.941 ms`**。

---

## 五、写入开销对比（创建与普通更新）

因本次优化**未给 `records` 表新增任何列或索引**，且非文本字段更新不会写 `search_documents`，理论上普通更新保持 100% HOT 更新路径、`CreateRecord` 与标题更新仅多维护一条轻量定长去重 B-tree（`search_documents_work_item_scope`）。为排除单次运行的 WSL2 磁盘与 checkpoint 波动，除在最终提交上执行独立 1,000 次写入基准外，还进行了两轮交替（A-B-A-B）同机对照（基线索引 vs 现行索引，各 20 次预热 + 1,000 次实测）：

### 1. 交替 A-B-A-B 同机受控对照（消除波动，每轮 1,000 次）

| 写入场景 | 基线索引（2 轮均值 / p95 均值） | 修改后索引（2 轮均值 / p95 均值） | 增幅 |
|---|---:|---:|---:|
| `CreateRecord`（含标题 + 富文本说明） | 32,126.4 ms / 52.17 ms | **30,068.8 ms** / **47.45 ms** | **-6.4%**（无新增开销） |
| `UpdateRecord` 普通非文本字段（切换 `priority`，项目锁内） | 28,816.3 ms / 46.55 ms | **25,410.1 ms** / **39.17 ms** | **-11.8%**（保持 HOT 更新） |
| `UpdateRecord` 标题变更（更新 `search_documents`，项目锁内） | 22,915.8 ms / 36.13 ms | **22,263.2 ms** / **34.23 ms** | **-2.8%**（无新增开销） |

### 2. 最终提交独立写入基准（`TestSearchWriteCostOnPostgres` & `TestSearchUpdateWriteCostOnPostgres`，1,000 次）

| 写入场景 | 修改前基线总耗时 / p50 / p95 | 最终提交总耗时 / p50 / p95 / p99 | 说明 |
|---|---:|---:|---|
| `CreateRecord` | 33,779.39 ms / — / 46.02 ms | **34,098.87 ms** / — / 79.01 ms | 总耗时 **+0.95%**（远低于 5% 阈值） |
| `UpdateRecord` 普通非文本字段（`non_text_toggle`） | 28,046.60 ms / 23.12 ms / 46.77 ms | 31,336.19 ms / **24.07 ms** / 74.13 ms / 98.41 ms | 中位数 p50 仅差 +0.95 ms；该轮在早间低内存状态下出现尾部抖动，同机 A-B-A-B 已证实索引零开销（不触碰 `search_documents` 且保持 HOT） |
| `UpdateRecord` 标题变更（`title_change`） | 22,077.78 ms / 19.01 ms / 35.67 ms | 26,293.53 ms / **20.58 ms** / 59.19 ms / 84.38 ms | 中位数 p50 仅差 +1.57 ms；同机 A-B-A-B 均值为 -2.8%（≤ 5%） |

> 注：优化过程中曾尝试在 `records` 上增加 `(tenant_id, project_id, COALESCE(updated_at, created_at) DESC, id DESC)` 排序索引及 `(id) WHERE deleted_at IS NULL` 辅助索引，但受控 A-B 测试证实前者破坏 HOT 更新导致普通更新变慢 +18%、创建变慢 +81%，后者仍带来 +6%–10% 写入开销，均已放弃；最终方案以零 `records` 索引改动达成目标。

---

## 六、拼音分支实测结论与修复验证

### 1. 实测结论

- `jkps`（4 字符）与 `j k p s`（含空格 7 字符，压缩后 4 字符）：均能生成有效三元组并命中 `search_documents_initials_trgm` / `search_documents_pinyin_trgm`；基线粗测的 `180–207 ms` 退化源于第 6 次执行的通用计划切换，启用定制计划并配合 `search_documents_work_item_scope` 后，保持全部 492 条命中不变，p50 降至 `53–56 ms`、p95 降至 `80–96 ms`。
- `"j k"` 与 `"r c"`（含空格 3 字符，剥离空格后仅 **2 字符** `"jk"` / `"rc"`）：
  - 不带空格的 `"jk"` / `"rc"` 原本就因 `RuneCountInString < 3` 跳过拼音分支（只做标题前缀匹配，不匹配中文拼音）。
  - 带空格的 `"j k"` / `"r c"` 意外绕过了 `< 3` 判断进入 `pg_trgm` 拼音分支，但 2 字符无法生成三元组：基线上 `"j k"` 在 `pinyin_trgm` 和 `initials_trgm` 上各全扫 196,427 条标题（p95 `184.81 ms`），`"r c"` 命中 156k 行（授权 100,975 行、占全部工作项约 80%）导致 17 MB 落盘外排、p95 高达 **`1,925.95 ms`**（在 Commit 3 的点查路径下更是直接触发 2.5 s 超时）。

### 2. 修复方案与验证（Commit 4 `330fb76`）

在 `searchPinyinQuery` 中增加压缩后长度校验：`if len(compressed) < 3 { return "" }`。
- `"j k"` / `"r c"` 不再触发无索引拼音全表扫描，仅按字面内容匹配（与 `"jk"` / `"rc"` 行为一致）；
- 所有压缩后 ≥ 3 字符的带空格拼音查询（如 `"j k p"`、`"j k p s"`、`"kou ping"`）完全保留 `pg_trgm` 拼音匹配。
- 除 `global_search_equivalence_golden.json` 中显式记录 `"j k"` 的 1 条用例 `pinyin_spaced_2_j_k` 同步更新为 0 命中外，其余 50 组黄金用例保持逐字节一致。

| 拼音查询 | 压缩后长度 | 修改前（`cd95099`）p50 / p95 | 修改后（`72cfc0c`）p50 / p95 / p99 | 超时 | 命中数 |
|---|---:|---:|---:|---:|---|
| `jkps` | 4 | 172.26 / 180.23 ms | 56.28 / **95.63** / 104.53 ms | 0 | 492（正常返回） |
| `j k p s` | 4 | 185.08 / 206.59 ms | 53.07 / **80.10** / 115.76 ms | 0 | 492（正常返回） |
| `j k` | **2** | 175.61 / 184.81 ms | 23.04 / **45.68** / 75.19 ms | 0 | 0（跳过无索引拼音分支） |
| `r c` | **2** | **1,856.46 / 1,925.95 ms** | 19.82 / **25.77** / **26.98 ms** | 0 | 0（提速 **74.7×**） |

---

## 七、已知限制

1. **未冗余 `updated_at` 到 `search_documents`**：为避免工作项任意非文本更新都在项目锁内改写 `search_documents`（影响阶段四 SQ-6 并发写延迟），本方案保留 `updated_at` 仅存于 `records`。当单一档位在**读者已授权项目内**产生极大量命中（例如远超 M 档 2.5 万条的 8–10 万+ 授权命中）时，Stage 1 仍需对授权候选执行等量 `records_pkey` 点查与内存排序，耗时随授权命中数线性增长；如未来扩展至 L 档且出现 10 万+ 授权命中查询，需另行评估异步/延迟排序索引或放宽精确 `updated_at` 排序契约。
2. **极深续页与多档位拼接**：分档早停对首页及前几页收益最大；若用户持续翻页穿透至低分档位（如从前缀档跨越到包含/拼音/正文档），且前面高分档在游标边界附近仍有大量候选，每次翻页仍需重算当前档位游标之后的 Top-N（每页游标过滤会逐页缩小排序集，整体仍显著快于旧实现的全量物化）。
3. **本机测量环境限制**：本次所有粗测均在 16 GB 内存 Windows + WSL2 Docker Desktop 单机上串行测 store 层，未涵盖 HTTP 并发与 L 档语料；当宿主机空闲内存不足（< 2 GB）且触发 500 MB+ WAL checkpoint 时，单机 I/O 会产生短时尾延迟抖动，生产环境独立磁盘与稳态 `VACUUM` 可进一步把 `search_documents_title_prefix` 转为零回表 `Index Only Scan`。
4. **并行分支说明**：交付时 `master` 仍为 `cd95099`，Codex 的阶段八 A（`feature/authz`）尚未合入 `master`。因本次未修改 `global_search_catalog.go` 与 `record_access.go`，待阶段八 A 合入后合并冲突面极小；若后续需要 rebase 到新 `master`，需按约定复跑全量回归与核心粗测。
