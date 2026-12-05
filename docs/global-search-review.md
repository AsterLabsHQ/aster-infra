# 全局搜索阶段七审核交接

实现位于 `D:/Workspace/Bubble/ones/backend-search`，基于本地 `master` 的 `8aa0b4f02a07505ed444813c1cc110a0e8140f24`。五步各有一个叠加提交，最后一笔为 `c20f18a87cee7e7ef4e2117cfb901225082c0834`。Claude 已完成只读审核。Git 历史确认五笔原提交均已进入 master，当前 master 为 6dbe5e3。下表保留交付时的分支名和验证记录。基线仍为单一的 `0001_baseline.sql`。所有测试和粗测使用临时 PostgreSQL。

实施计划和部署说明记录了搜索边界。用户端可用四个分类搜索，调用者在各分类内翻页。现有工作项、字段、评论、视图和图表权限在每次读取的快照中生效，匹配范围、排名、计数和高亮均使用获准片段。短词采用可见对象标题的前缀匹配。公开 API 返回稳定对象标识、归属和相对 GET 路径。 [实施计划](D:/Workspace/Bubble/ones/docs/plan-codex-global-search.md) · [OpenAPI](D:/Workspace/Bubble/ones/backend-search/api/openapi.yaml) · [部署说明](D:/Workspace/Bubble/ones/README.md) · [飞书项目全局搜索](https://www.feishu.cn/content/4uteveck)

## 分支和验证

| 步骤 | 分支 | 交付提交 | 提交前验证树 | 存储用例 | API 用例 |
|---|---|---|---|---:|---:|
| 搜索文档与维护 | `feature/search-index` | `ed11a7a3f4264373bc11cd4f1a9559fabc3de749` | `0e4e5321cd8312f00828805d29cdb86fc9cef6a8` | 721 | 269 |
| 工作项搜索与建议 | `feature/search-api` | `4ecfc7b7c7996c8b40f8212efcf497dcc2be478f` | `b2b9dbd73cef0f08eb8ac716898a7f4be158a56f` | 724 | 272 |
| 视图、图表、看板和项目 | `feature/search-catalog` | `6f034926ae46ea95ca5a788aad01439ee8880e89` | `9ddd094dd5663f8d2fde71d8bec696962a1a2d91` | 726 | 272 |
| 最近访问 | `feature/search-recent` | `d38408fd0589a4fc6f79f2774a6e89bf003e42ac` | `b890ab7da7728f41d6bd6d968b5ce6a8dc031c04` | 728 | 275 |
| 性能与契约 | `feature/search-validation` | `c20f18a87cee7e7ef4e2117cfb901225082c0834` | `eeaaa02d445fb54b2faadad7c8de9021049cbf82` | 728（另 2 项按需启用） | 275 |

每步都执行全量后端回归和 `go vet`、Staticcheck `U1000`。存储包独立运行，使用 `-mod=readonly -p 1 -parallel 2 -count=1 -timeout 40m`。第一步全量中的两个全景规模用例出现测试超时，同一代码树以默认 PostgreSQL 执行配置单独复跑后通过，耗时分别为 100.474 秒和 46.753 秒。第二至五步存储层全量分别用时 1179.931、1205.162、1200.528 和 1173.241 秒，API 包分别用时 101.521、95.296、85.538 和 86.690 秒。已将临时 schema 清理限时调整到 30 秒，并将两项集成 HTTP 用例的路由时限对齐运行配置。空库连续加载两次，并在回滚事务中开启 `check_function_bodies` 验证全部应用 SQL 函数。

交付前执行 `git rebase --update-refs master`。基线仍是 `8aa0b4f`，五个分支的提交哈希一致。 最终树 `eeaaa02d445fb54b2faadad7c8de9021049cbf82` 再次通过全量回归，存储包 728 项（1143.209 秒），API 275 项（84.285 秒），其他后端包、`go vet` 和 Staticcheck `U1000` 均通过。基线含 168 张应用表、57 个应用函数。可选 Webhook 归档恢复和两个性能夹具按普通回归配置跳过，性能夹具在专用库单独启用。

## 每步变更和关键验收

### 1. 搜索文档、写入和重建

固定 `extensions` schema 承载 `pg_trgm`，已有数据库迁移锁串行化安装。应用 schema 通过限定名使用 GIN 操作符类。每个文档片段存源对象和源字段或评论的稳定键。Markdown 规范化使用渲染文本，标题补充全拼和首字母。搜索写入走业务事务。归档状态从源记录读取，工作项软删除清理索引，恢复按现有源数据构建。解绑后的留存文本在重建时保留可重新绑定的片段，检索须通过当前字段绑定判断。

- 扩展和规范化 `TestSearchTrigramSchemaIsolationOnPostgres`、`TestSearchDocumentNormalizationAndPinyin`。
- 写入和恢复 `TestWorkItemSearchFragmentsFollowTransactionalWritesOnPostgres`、`TestRecordNodeSubmissionUpdatesSearchFragmentsOnPostgres`、`TestCatalogSearchDocumentsTrackTitlesAndLifecycleOnPostgres`、`TestProjectTemplateUpgradeSharedViewOwnershipOnPostgres`。
- 重建 `TestSearchReindexProjectAndDatabaseOnPostgres`、`TestSearchReindexRetainsUnboundDescriptionOnPostgres`。

### 2. 工作项查询

`POST /open/v1/search` 与 `GET /open/v1/search:suggest` 支持工作项权限、字段级匹配、排序、Unicode 码点高亮和游标。应用只读授权项目内能读取的记录和字段。成员评论走现有读取边界。可见结果计数超过 1000 时返回下界。超时返回 `503 search_timeout`。

- `TestGlobalSearchRanksMatchesAndPaginatesOnPostgres`、`TestGlobalSearchAppliesCurrentRecordAndFragmentPermissionsOnPostgres`、`TestGlobalSearchComposesScopesFiltersAndLifecycleOnPostgres`。
- `TestGlobalSearchHTTPTransport`、`TestGlobalSearchRejectsAmbiguousTransportBeforeStorage`、`TestSuggestSearchHTTPTransportAndApplicationIdentity`。

### 3. 目录资源

目录查询复用视图、图表和看板的来源权限。个人视图只返回给所有者。应用查全景图表须持有每个来源项目的授权。看板图表按真实所属项目筛选，使用物理索引键读取摘要。归档工作项和项目目录按现有成员与应用访问面生成路径，通过对象 ID 定位集合内资源。图表结果指独立保存的图表，工作项详情中依赖当前工作项上下文的图表定义随详情接口读取。

- `TestGlobalSearchCatalogViewsAndProjectsRespectLiveAccessOnPostgres`。
- `TestGlobalSearchCatalogChartsFollowOwnerAndApplicationAccessOnPostgres`。

### 4. 最近访问

成员显式 POST 上报三类对象。按成员串行去重和保留最近 100 条。GET 和空词建议共用当前业务资源读取检查，回收或撤权后隐藏对应条目。读详情的路径保持只读。

- `TestRecentSearchItemsExplicitMarksAndCurrentPermissionsOnPostgres`、`TestRecentSearchItemsConcurrencyKeepsTheLatestHundredOnPostgres`。
- `TestRecentSearchItemsHTTPTransport`、`TestRecentSearchItemTransportRejectsInvalidAndApplicationCalls`、`TestBlankSearchSuggestionTransportsRecentItems`。

### 5. 性能和部署

标题查询使用唯一标题片段直接分页。摘要先缩小到当页对象，再按完整索引键获取片段。目录专用索引限制目录标题的查询范围，2 字标题词可用短前缀索引等值查询。工作项命中片段先与授权项目匹配，再连接可见性和状态，减少高命中查询的重复扫描。 运行方式、数据库权限和接口约定已写入 README 和 OpenAPI。

- `TestGlobalSearchRoughPerformanceOnPostgres`、`TestSearchWriteCostOnPostgres`、`TestOpenAPIMatchesRegisteredRoutes`。

## M 档粗测

在 PostgreSQL 17.7（`en_US.utf8`）和 20 个 Docker 逻辑 CPU、约 7.65 GiB 的 Linux 容器环境中测量。首次全库索引用时 82.98 秒，共索引 196,227 个未删除标题、245,284 个描述片段和 39,245 个评论片段。独立 1 万条项目重建用时 **11.59 秒**，目标 30 秒。

| 场景 | p50 | p95 | p99 | 目标 p95 | 返回 |
|---|---:|---:|---:|---:|---:|
| 短词建议「接口」 | 21.9 ms | 49.9 ms | 110.5 ms | 150 ms | 5 条 |
| 拼音建议 `jkps` | 63.0 ms | 72.3 ms | 102.9 ms | 150 ms | 5 条 |
| 标题首页「接口评审」 | 170.9 ms | 195.3 ms | 205.3 ms | 400 ms | 20 条，共 492 条 |
| 描述首页「连通依赖证据」 | 115.2 ms | 368.1 ms | 459.0 ms | 400 ms | 20 条，共 775 条 |
| 评论首页「检索批注意见」 | 64.2 ms | 80.3 ms | 93.4 ms | 400 ms | 20 条，共 92 条 |
| 高命中首页「容量密集」 | 913.3 ms | **963.5 ms** | 988.6 ms | 400 ms | 20 条，至少 1,000 条 |
| 高命中，仅工作项分类 | 914.3 ms | **965.8 ms** | 972.7 ms | 400 ms | 20 条，至少 1,000 条 |

全部七组均为 40 次测量、零超时。高命中样本的搜索词在约五分之一的合成标题中出现，两个高命中场景均超出目标。默认执行计划确认内容 GIN 索引生效，候选数 39,245 条。授权项目过滤后为 25,370 条候选，最终有 24,552 条进入去重和排名。按项目先物化候选移除了原执行计划中的 200 次候选重扫。单条默认计划耗时 550.8 ms，JIT 为 0 ms，关闭 JIT 耗时 504.1 ms，临时提升排序内存的单条计划耗时 479.6 ms。运行配置使用 PostgreSQL 默认执行设置。

最新写入对照中，1000 次 `CreateRecord` 总耗时由 **33.07 秒**到 **36.63 秒**，增加约 10.8%。单次 p95 分别为 56.50 ms 和 54.68 ms。第一次对照的总耗时分别为 29.59 秒和 27.14 秒，p95 分别为 36.16 ms 和 41.24 ms。两轮存在运行波动，报告保留实测数值作为粗测。

性能测试用专用 `ones_search_bench`，入口接受 `ONES_SEARCH_BENCH_DATABASE_URL`。读取按同一成员串行执行 store 层实际业务方法。每个场景预热 5 次，采样 40 次。样本覆盖 20 个空间、200 个项目、1,000 名成员和 200,000 个工作项。读者可访问 100 个项目。最大项目有 50,000 条，重建用单独的 10,000 条项目。样本混有参与人权限、归档和删除、已完成状态、富文本和评论。本次数字覆盖 store 层串行调用。HTTP、并行负载及阶段四定义的其他数据量维度待纳入统一基准。基线写入从搜索第一步的父提交导出，同 PostgreSQL 实例上独立 schema，前后均预热 20 次并计时 1,000 次真实 `CreateRecord`。

```powershell
go test -mod=readonly -p 1 -parallel 1 -count=1 -timeout 45m -v ./internal/store -run '^Test(GlobalSearchRoughPerformance|SearchWriteCost)OnPostgres$'
```

设 `ONES_SEARCH_BENCH_EXPLAIN=1` 可复跑专用数据并输出高命中工作项查询的执行计划摘要。 [基准测试](D:/Workspace/Bubble/ones/backend-search/internal/store/global_search_benchmark_test.go) · [写入对照](D:/Workspace/Bubble/ones/backend-search/internal/store/search_write_cost_benchmark_test.go)

## Claude 只读审核

审核范围为 `8aa0b4f..c20f18a` 五步提交，Claude Code 回执 `46eab99b-fd45-4f09-b3d4-cb659e397203`。Claude 未找到可复现的合并阻塞缺陷。它核对了扩展初始化、索引写入、权限和计数、目录路径、最近访问及粗测数据的一致性。审核基于代码和差异，未独立重跑回归、性能用例或执行计划。

- **长词查询的计时风险。** 当前执行计划可能先从文本 GIN 取出整个租户的匹配，再按授权项目筛选。未授权数据仍可能影响查询耗时或是否达到超时阈值。结果、摘要和计数均经过权限筛选。Claude 提出的候选层项目约束需用无权项目扩大数据量的对照样本验证，也要重测高命中场景。 [片段匹配](D:/Workspace/Bubble/ones/backend-search/internal/store/global_search.go:178) · [项目授权筛选](D:/Workspace/Bubble/ones/backend-search/internal/store/global_search_records.go:50)
- **性能偏差。** 高命中首页 p95 为 963.5–965.8 ms，超过 400 ms 目标。带空格的字母查询压缩后可能不足三个字符，Claude 推断该拼音分支可能无法有效使用三元组索引，此项待实测。 [拼音候选条件](D:/Workspace/Bubble/ones/backend-search/internal/store/global_search.go:207)
- **部署补验。** Claude 提交结果后，使用独立 PostgreSQL 17.7 容器实际验证由 DBA 将 `pg_trgm` 从 `public` 移至 `extensions`，无数据库 `CREATE` 权限的迁移角色可在自有应用 schema 装载基线，只有应用表 `SELECT` 权限的读取角色能执行中文 `LIKE` 查询。执行计划显示 `Bitmap Index Scan on search_documents_content_trgm`，四字样本可生成五个三元组。 [部署说明](D:/Workspace/Bubble/ones/README.md:58)
- **后续检查。** Claude 建议关注频繁重建造成的索引写入开销及目录陈旧文档，以及阶段六合并后导入是否仍走公共创建路径。双字前缀、首选多音字读音和规范化摘要是当前行为。工作项同一事务内共用创建时间，稳定标识用于排序消歧。
