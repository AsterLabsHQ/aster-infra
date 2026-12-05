# 搜索性能优化交接（给 Gemini / Antigravity 桌面版）

阶段七“全局搜索”已经合并到 master（Codex 做的，验收见 `docs/global-search-review.md`）。有一项没达标：**高命中查询第一页的 p95 约 960 ms，目标是 400 ms。** 这次只做这件事，以及和它直接相关的两个遗留风险。

## 一、要读的文档和代码

| 位置 | 用途 |
|---|---|
| `D:\workspace\Bubble\ones\docs\global-search-review.md` 第 5 节、“M 档粗测”和“Claude 只读审核” | 现状数字、执行计划分析、遗留风险 |
| `D:\workspace\Bubble\ones\docs\plan-codex-global-search.md` | 搜索的需求和对外契约，性能目标在第 4 小节 |
| `internal/store/global_search.go` | 候选片段（`matchedFragments`）、分页语句（`pageStatement`）、游标 |
| `internal/store/global_search_records.go` | 工作项候选的可见性筛选（`workItemRows`） |
| `internal/store/global_search_model.go` | `searchTotalCap = 1000` 等常量 |
| `internal/store/global_search_benchmark_test.go` | 粗测入口 `TestGlobalSearchRoughPerformanceOnPostgres`，`ONES_SEARCH_BENCH_EXPLAIN=1` 会输出执行计划 |
| `internal/store/search_write_cost_benchmark_test.go` | 写入开销对照 `TestSearchWriteCostOnPostgres` |
| `internal/store/migrations/0001_baseline.sql` 约第 6465 行 | `search_documents` 表和索引 |

## 二、现状和已知原因

M 档数据：20 个空间、200 个项目、20 万工作项；读者能访问 100 个项目。搜索词“容量密集”出现在约五分之一的标题里。

| 场景 | p50 | p95 | 目标 p95 |
|---|---:|---:|---:|
| 高命中首页「容量密集」 | 913 ms | **964 ms** | 400 ms |
| 高命中，仅工作项分类 | 914 ms | **966 ms** | 400 ms |
| 描述首页「连通依赖证据」 | 115 ms | 368 ms（p99 459 ms） | 400 ms |
| 其余四组（建议、标题、评论） | — | 都达标 | — |

**已知原因（来自交付报告）：**
1. 内容 GIN 索引取出约 3.9 万个候选，按授权项目过滤后剩约 2.5 万，最后约 2.4 万条进入去重、可见性判断和排序。
2. 排序键是 `score DESC, updated_at DESC, ...`。`updated_at` 在 `records` 表上，不在 `search_documents` 上，所以只能先把全部候选连上 `records`、逐行判断可见性，再整体排序，然后取 20 条。
3. 单条语句的执行计划耗时约 550 ms。粗测量到的 913 ms 里，其余部分还没有拆清楚，可能来自计数子查询、JSON 组装、取摘要等。

**可以考虑的方向（只是线索，不是要求，以你的实测为准）：**
- `score` 只有 1 到 5 几个档位，可以按档位从高到低取，凑够一页就停；
- 把对象的排序时间冗余到 `search_documents` 上，让高命中词可以按时间索引顺序扫描、边扫边过滤，凑够一页就停。低命中词仍然走 GIN。两条路径怎么切换，要有依据；
- 把授权项目约束推到候选层（见第三节第 3 条）；
- 计数和分页共用同一批候选，不重复计算。

## 三、要做的事

**先测量，再动手。** 第 1 项的结论写进交付文档以后，再改代码。

1. **重新测基线。** 机器换过了（交付报告是在 Linux 容器里测的），先在当前 master 上把 7 组场景重跑一遍，作为“修改前”的数字。用 `EXPLAIN (ANALYZE, BUFFERS)` 把高命中场景的 913 ms 拆开：候选、可见性、排序、计数、JSON 组装、取摘要，各占多少。
2. **高命中两个场景 p95 降到 400 ms 以内。** 其余 5 组不能变慢；描述首页的 p95 和 p99 都要回到 400 ms 以内。
3. **未授权数据不能影响耗时**（审核遗留风险）。现在的执行计划可能先从 GIN 取出整个租户的匹配，再按授权项目过滤。要求：
   - 加一个粗测场景：读者只能访问少数项目，而大量命中都在他看不到的项目里；
   - 读者能访问的项目数相同时，未授权命中从少变多，p95 不应明显上升，写出对比数字。
4. **拼音分支实测**（审核遗留风险）。带空格的字母查询压缩后可能不到 3 个字符，可能用不上三元组索引。实测一下，需要的话就修。
5. **写入开销。** 如果给 `search_documents` 加列、加索引，或者工作项更新时要同步维护排序键，就要测：
   - `CreateRecord` 1000 次，和修改前比；
   - **普通更新**的开销。如果每次更新都要改写搜索文档，要单独测，因为它发生在项目锁内（阶段四 SQ-6）。
   - 写入开销增加超过 5% 的，要写明理由。

## 四、硬约束

- **对外结果不变：** 同样的输入，返回的条目、顺序、游标、`total` 和 `totalIsLowerBound`、摘要、`matchedScopes` 都要和现在完全一致。
  - 动手前先写一个等价测试：用确定性的夹具覆盖高命中、低命中、1 至 2 字短词、拼音、各种筛选（类型、创建人、参与人、归档、已完成）、成员和应用两种身份，**翻完全部续页**；用当前实现的输出作为预期，改完以后必须全部一致。
  - 如果你认为必须改排序或计数的语义才能达标，先停下来，写清理由告诉用户，不要自己改。
- **权限判断不能变：**
  - `recordTypeVisibilitySQL`、`recordFieldReadableSQL`、`projectScopes` 的语义，以及应用授权的判断，都不能改。可以调整它们在查询里的执行位置和顺序，但结果必须相同。
  - 不要改 `internal/store/global_search_catalog.go` 和 `internal/store/record_access.go`。Codex 正在 `feature/authz` 上改这两个文件（阶段八 A），改了会冲突。确实需要改的话，先告诉用户。
- **不做兼容：** 只改 `0001_baseline.sql`，不留旧实现、不加回退开关，库可以删了重建。
- **不要改**阶段八 A、阶段十的计划文档。

## 五、分支、回归和机器资源

- **代码位置：** `D:\workspace\Bubble\ones\backend-search`。它是主仓库 `backend` 的 worktree，Claude 已经从 master `cd95099` 建好分支 `feature/search-perf` 并切换过去。所有提交都放在这个分支上，每处修改一个提交。
- **每次提交前跑全量回归：**
  - `internal/store` 单独跑：`go test -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store/`；
  - 再跑其余包、`go vet ./...`、`staticcheck -checks U1000 ./...`；
  - 改了 SQL 函数的，空库连续加载 baseline 两次，并在 `check_function_bodies` 下验证全部函数。
- **测试库：** `ONES_TEST_DATABASE_URL=postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable`。粗测用专用库，入口变量是 `ONES_SEARCH_BENCH_DATABASE_URL`。
- **回归锁（必须遵守）：** 这台机器只有 16 GB，Codex 也在跑回归，而且跑得很频繁。
  - 跑全量回归和**任何粗测**之前，先执行 `mkdir D:\workspace\Bubble\ones\.regress.lock`：
    - 创建成功才开始；
    - 目录已经存在，就等一会儿再试，不要删别人的锁。
  - 在锁目录里写 `owner.txt`，内容是“gemini + 分支名 + 开始时间”。
  - 跑完（不管成功还是失败）立刻删掉锁目录。
  - 粗测必须持锁跑：别人的回归同时在跑，数字就不可信。
  - 单个测试的小范围运行不需要锁。

## 六、交付

- **交付文档：** `D:\workspace\Bubble\ones\docs\search-perf-review.md`，内容包括：
  - 提交列表，每个提交的改动和关键测试名；
  - 第三节第 1 项的耗时拆解和修改前的执行计划摘要；
  - 修改前后对比表：7 组原有场景，加上第三节第 3 项的未授权对比，都写 p50、p95、p99；
  - 修改后的执行计划摘要；
  - 写入开销对比（创建、普通更新）；
  - 拼音分支的实测结论；
  - 已知限制。
- **交付前** `git fetch`。如果 master 前进了（Codex 的阶段八 A 合并以后，`global_search*` 附近可能有冲突），就 rebase 后重跑全量回归和粗测。
- 不要 push，不要合并 master。做完告诉用户，Claude 来验收。

## 七、给 Gemini 的指令（可直接粘贴）

> 按 `D:\workspace\Bubble\ones\docs\handoff-gemini-search-perf.md` 做全局搜索的性能优化：高命中查询第一页 p95 从约 960 ms 降到 400 ms 以内，同时处理未授权数据影响耗时和拼音短查询两个遗留风险。代码在 `D:\workspace\Bubble\ones\backend-search`，分支 `feature/search-perf` 已经建好。先测量、拆解耗时并写进交付文档，再改代码；动手前先写等价测试，保证对外结果、顺序、游标、计数完全不变；不要改权限判断的语义，也不要改 `global_search_catalog.go` 和 `record_access.go`（Codex 正在改）。全量回归和粗测都要持回归锁。每处修改一个提交，不要 push、不要合并 master，做完写 `docs/search-perf-review.md` 并告诉用户。
