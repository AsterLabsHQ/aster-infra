# 阶段八 A 授权基座交付记录

本次代码全部在 `backend-authz` 的 `feature/authz`。开工基线 `6dbe5e3` 为阶段四快速基准收尾，已包含阶段七全局搜索 M 档验证 `c20f18a`。导入合入后将前 11 笔提交重放到 `cd95099`，并在重放后的 `1b9a5c4` 上通过完整回归。表格分别记载当时实际测试的提交及验证树。 [阶段计划](plan-codex-authorization.md) · [进度](rewrite-progress.md) · [权限目录](../backend/api/permissions.md)

## 最终交付状态

`feature/authz` 最终提交 `969675da1699cf05e7db0856765be30df29a48f3`，当前 master 基线 `cd950998b53ea4c651529c3e90f7ef9c95f65139`，全量验证树 `0ff0d962c15f35b4c251a94f0a1982f5b5671823`。Store 824 项，含 2 项按需跳过，1235.565 秒，API 332 项，201.697 秒，基准包 8 项，24.787 秒。其余包、两次独立空库加载、179 张表和 71 个 SQL 函数体、`go vet` 与 Staticcheck `U1000` 均通过。Store 的两项按需性能测试另在 M 档执行，运维包的 Webhook 归档恢复夹具按默认条件跳过。回归与测量使用隔离 PostgreSQL，主工作区开发数据库保持原样。

计划可见性批量修正 `969675d` 的提交前验证树为 `0ff0d962c15f35b4c251a94f0a1982f5b5671823`。该次 Store 824 项，含 2 项按需跳过，1248.468 秒，API 332 项，212.160 秒，其余包、双空库、`go vet` 和 Staticcheck `U1000` 全部通过。

最终树再次执行基线追踪。工作项详情 6 条数据查询，共 8 条语句。工作项列表 6 条数据查询，共 8 条语句。含关键路径的计划 14 条数据查询，共 16 条语句。两项目查询 9 条数据查询，共 11 条语句。执行计划记录了 `records_query_created`、`task_dependencies_by_predecessor`、`tasks_by_owner`。列表与计划的调用者修订通过 `loadWorkItemRevisions` 按记录 ID 集合加载，计划活动的修订由 `loadPlanActivityRevisions` 按端点批量加载。上面的查询数来自固定小样本。 [列表实现](../backend/internal/store/record_query.go) · [计划修订](../backend/internal/store/record_plan_public_revision.go)

### 阶段四快速基准复验

使用 `bench-fast --seed=42 --duration=2s`，为每个版本独立建立 S 档数据库，工作项 20,000 条。修复后三种身份共 33 个适用测项通过各自时延目标。表中的 p95 顺序为管理员、受限成员、安装，单位为 ms。空位表示场景不接受该身份。

| 场景 | 目标 | master p95 | 修复后 p95 |
| --- | ---: | ---: | ---: |
| `project_list_page1` | 200 | 36.92／30.47／28.63 | 20.62／30.93／18.73 |
| `project_query_filtered_sort_p10` | 300 | 89.92／118.27／84.95 | 134.63／101.68／92.55 |
| `cross_project_query_20` | 500 | 50.61／44.82／53.32 | 50.51／69.18／52.65 |
| `panorama_records_100` | 1000 | 70.64／45.40／— | 108.28／84.09／— |
| `panorama_metrics_100_2d` | 1500 | 36.81／26.57／— | 60.74／32.32／— |
| `project_view_charts` | 500 | 21.23／14.79／13.91 | 26.02／18.45／14.89 |
| `record_detail_and_history` | 150 | 19.20／23.91／9.74 | 20.68／18.29／18.83 |
| `record_plan_critical_path` | 500 | 103.84／86.08／117.10 | 160.65／213.76／138.89 |
| `my_work` | 300 | 18.26／155.14／— | 37.16／199.10／— |
| `notifications_page1` | 100 | 42.15／37.32／— | 18.13／20.30／— |
| `notifications_unread_count` | 30 | 8.73／5.96／— | 3.74／5.38／— |
| `http_project_list_page1` | 200 | 13.82／28.41／17.17 | 20.76／27.41／34.50 |
| `http_notifications_unread_count` | 30 | 13.38／16.03／— | 8.93／4.83／— |

首次授权候选的计划表 p95 为 1297.29／1777.45／1206.83 ms，超过 500 ms 目标。修订投影此前为单个计划内的每个前置任务查询祖先和可见性。批量修复在同一查询中按前置任务分组，分别验证归属和祖先可读性。直接写入入口仍在既有事务锁下执行授权。

`TestRecordPlanActivityRevisionsBatchLocalTaskPredecessorsOnPostgres` 提交 1 个和 8 个前置任务，真实的计划读取都用了 20 条 SQL。测试还验证隐藏祖先下的新依赖对普通成员的修订无影响、管理员可见新依赖、单活动与计划读取的修订相同。 [批量校验](../backend/internal/store/task_dependency_edits.go) · [回归用例](../backend/internal/store/authorization_plan_activity_queries_integration_test.go)

本次测量覆盖 S 档快速场景和独立 M 档搜索夹具。阶段四完整 M 档读写场景、并发吞吐及隐藏数据量变化下的延迟属于不同负载。 [阶段四基准](perf-review.md)

### M 档搜索和写入对比

同一隔离 PostgreSQL 17.7 容器，`en_US.utf8`。每个版本用独立 schema，均包含 20 个空间、200 个项目、1,000 名成员、200,000 个工作项。最大项目 50,000 项，搜索用普通读者可访问 100 个项目。读取每场景预热 5 次，采样 40 次。

| 场景 | master p95 | feature/authz p95 | 变化 | 目标 | 超时次数，master／authz |
| --- | ---: | ---: | ---: | ---: | ---: |
| 中文短标题联想 `接口` | 44.54 ms | 30.70 ms | -31.1% | 150 ms | 0／0 |
| 拼音首字母联想 `jkps` | 91.73 ms | 77.76 ms | -15.2% | 150 ms | 0／0 |
| 标题搜索首屏 `接口评审` | 191.68 ms | 179.96 ms | -6.1% | 400 ms | 0／0 |
| 描述搜索首屏 `连通依赖证据` | 113.41 ms | 209.15 ms | +84.4% | 400 ms | 0／0 |
| 评论搜索首屏 `检索批注意见` | 68.32 ms | 173.82 ms | +154.4% | 400 ms | 0／0 |
| 高命中搜索首屏 `容量密集` | 909.60 ms | 1007.91 ms | +10.8% | 400 ms | 0／0 |
| 高命中工作项搜索首屏 `容量密集` | 879.46 ms | 1036.17 ms | +17.8% | 400 ms | 0／0 |

| 场景 | master | feature/authz | 变化 |
| --- | ---: | ---: | ---: |
| 写入 200,000 项基准夹具 | 86.12 秒 | 76.67 秒 | -11.0% |
| 首次构建 200,000 项索引 | 57.91 秒 | 62.18 秒 | +7.4% |
| 重建单项目 10,000 项索引 | 3095.16 ms | 3209.04 ms | +3.7% |
| 创建 1,000 个工作项总耗时 | 29483.01 ms | 23843.44 ms | -19.1% |
| 创建单项 p95，预热 20 次 | 49.12 ms | 41.15 ms | -16.2% |

执行计划将搜索输入与可见性一起用于候选查询。下列记录保留两个版本实际使用的计划索引及查询执行时间。

- `master` 执行记录 `default execution_ms=497.264 jit_ms=0.000`、`jit_off execution_ms=437.628 jit_ms=0.000`、`work_mem_16mb execution_ms=434.243 jit_ms=0.000`。索引 `search_documents_content_trgm`。
- `feature/authz` 执行记录 `default execution_ms=735.489 jit_ms=0.000`、`jit_off execution_ms=606.334 jit_ms=0.000`、`work_mem_16mb execution_ms=583.303 jit_ms=0.000`。索引 `record_field_clocks_pkey`、`search_documents_content_trgm`。

master超过既定 p95 目标的场景为高命中搜索首屏、高命中工作项搜索首屏。

授权分支超过既定 p95 目标的场景为高命中搜索首屏、高命中工作项搜索首屏。

首次比较的高命中执行计划可见约 24,552 个去重候选逐项核对字段时钟，累计约 98 ms，索引探测已包含在内。该聚合在单条 SQL 中执行。字段时钟投影同时用于二级排序、时间筛选、游标和响应。 [阶段七粗测](global-search-review.md#m-档粗测) · [搜索字段时钟](../backend/internal/store/global_search_records.go) · [排序和游标](../backend/internal/store/global_search.go)

## 第 1 步　冻结入口和建立成对验证

登记提交 `d2cd5b8`。开工清单有 381 条 HTTP 方法与路径组合，99 条接受安装令牌，另有 21 个运维与进程入口。重放后的清单有 389 条 HTTP 组合，107 条接受安装令牌。导入涉及九条 HTTP 入口。新增的八条是模板、创建、读取、映射、预演、应用、取消和错误报告，安装令牌需要 `work_items:write`。既有 `POST /open/v1/projects/{projectId}/records:export` 扩展为支持可回导格式，安装继续使用 `work_items:read`。目录登记了八个导入 HTTP 动作、`record_import.execute` 与既有 `work_item.export`。任务登记包含 `RunNextRecordImport`。权限文档从同一目录生成。 [HTTP 入口](../backend/internal/api/authorization_http_routes.go) · [权限目录](../backend/api/permissions.md)

原登记提交 `4e30c7a` 的独立 PostgreSQL 回归通过。Store 通过 730 项（1091.681 秒，另有 2 项按需性能测试跳过），API 通过 282 项（96.069 秒），基准工具通过 8 项。空库两次加载、168 张应用表、57 个 SQL 函数体、其余后端包、`go vet` 和 Staticcheck `U1000` 均通过。可选 Webhook 归档恢复夹具按默认条件跳过。重放后入口、权限文档和导入 HTTP 专项通过（API 9.033 秒）。重放累计全量见第 2 步。

真实 HTTP 成对夹具固定可见行、调用者和可见时间。确定性正文逐页比较，隐藏与不存在的工作项使用相同的错误契约。事件游标检查不透明外形，两边各用自己的游标走完整续页和空尾页。负向对照故意包含读者无权读取的行，并确认比较能发现差异。

| 范围 | 关键夹具 |
| --- | --- |
| 路由、进程、工作器与权限文档 | `TestOpenAPIMatchesRegisteredRoutes`、`TestAuthorizationHTTPBoundariesRejectUnacceptedCredentials`、`TestAuthorizationProcessCatalogMatchesCommands`、`TestAuthorizationWorkflowWorkerCatalogMatchesRunner`、`TestGeneratedPermissionDocumentMatchesCatalog` |
| 工作项详情、详情表单字段与选项、字段结构、分页列表、CSV、回收站、全景记录分页、搜索与排序、联想、最近访问 | `TestAuthorizationWorkItemHTTPNoninterferenceOnPostgres` |
| 成员通知和客户事件补拉 | `TestAuthorizationNotificationNoninterferenceHTTPOnPostgres`、`TestAuthorizationEventFeedNoninterferenceHTTPOnPostgres` |
| 只读计划草稿、导入会话与安装 scope | `TestAuthorizationPlanDraftHTTPReadOnlyNoninterferenceOnPostgres`、`TestAuthorizationImportSessionHTTPNoninterferenceOnPostgres`、`TestAuthorizationImportInstallationWriteScopeHTTPOnPostgres` |
| 比较器本身的全部续页、事件空尾页及错误体 | `TestCaptureComparesEveryObservablePage`、`TestCaptureFollowsOpaqueCursorAndProbesFeedTerminal`、`TestCaptureComparesErrorExceptRequestID` |

## 第 2 步　已提交的对外行为修正

其余读取权限和正常业务结果仍由各领域命令验证。下表的冲突与重放规则适用于对应修正涉及的入口。

| 提交 | 修正前 | 修正后及关键测试 |
| --- | --- | --- |
| `e86a8a3` 计划评审要素 | 不可读绑定或固定结论可改变隐藏标志、节点计数和门禁。 | 汇总采用当前读者可读的要素，零值稳定为 0。受限固定结论及其影响的门禁按当前权限投影，公开业务节点状态保留。管理员正向对照确认底层变化。 `TestAuthorizationReviewElementRollupsHTTPNoninterferenceOnPostgres`、`TestRecordReviewPlanGateStatesAndVisibleCountsOnPostgres`。 |
| `29eb7a6` 计划草稿安装 scope | 单写安装可触及草稿，空草稿路径与非空路径可能出现不同结果。 | GET 需读 scope。保存、重置、预演和发布在探测草稿及比较版本前要求读写双 scope，再逐项验证当前项目授权和领域操作权限。空草稿和非空草稿的拒绝一致。 `TestRecordPlanDraftApplicationScopesHTTPOnPostgres`。 |
| `5723692` 计划草稿编辑与并发 | 整份修订、不可用标志与重置能力可反映隐藏单元。隐藏部分也可能使普通保存冲突。 | 对外用调用者可见编辑的定长修订，内部分开维护事务版本。保存只合并授权单元，保留隐藏值；可见冲突仍失败。普通编辑者可增量写，完整预演、发布和清空在读取状态前检查直接项目管理员权。重放继续验证当前权限和预演哈希。 `TestAuthorizationPlanDraftHTTPEditorNoninterferenceOnPostgres`、`TestPlanDraftScopedDependencyReplacementRechecksGroupRevocationOnPostgres`、`TestPlanDraftHiddenOnlySetsDoNotChangeScopedSaveOnPostgres`。 |
| `0a22647` 指标标志 | 全景或详情指标能从候选源的原始数量差观察到隐藏来源。 | 全景标志来自当前身份和可见来源的行策略，详情图表使用当前项目访问身份。聚合和下钻只处理可读行，已有公开快照口径保留。 `TestAuthorizationPanoramaMetricsHiddenDonorNoninterferenceOnPostgres`。 |
| `6eb5ffe` 关键路径 | 不可读外部依赖影响截断和 `partial`。 | 当前读者的可见性过滤先于计数、截断和计算。 `TestAuthorizationCriticalPathHiddenDonorNoninterferenceOnPostgres`。 |
| `4247b3b` 全景设置与查询 | 不可用来源数、受保护字段映射、完整设置版本和保存冲突可反映无权状态；原游标可变成过期。 | 查询、设置、回收、导航各自绑定其可见状态。省略设置保留原值，增量编辑保留隐藏来源与映射。关联授权复核和真实可见冲突继续有效。正常隐藏写入后的旧游标可续读，恢复后旧设置命令失效。 `TestAuthorizationPanoramaSettingsHTTPHiddenDonorWritesOnPostgres`、`TestAuthorizationPanoramaProtectedFieldMappingHTTPNoninterferenceOnPostgres`、`TestFixedPanoramaMembershipLimitIgnoresFilteredPinHTTPOnPostgres`。 |
| `9356dd3` 交付物关系选项 | 一条不可见边可让包含可见端点的选项整体消失。 | 先按当前关联与筛选权限过滤可读端点，再分页或限制选项。完整写入仍走实际关系和发布校验。 `TestAuthorizationPlanDeliverableRelationsHTTPNoninterferenceOnPostgres`。 |
| `43e0f1f` 导出上限 | 不可导出的行可占用行数或公式预算。 | 先选择实际可导出行，再计算行数和公式预算。重放到导入基线后覆盖 CSV、XLSX 和可重导输出。 `TestAuthorizationExportCapCountsOnlyExportableRowsOnPostgres`。 |
| `2f6a0a2` 普通关联容量 | 隐藏边占满入向或出向容量会把同一普通请求从成功改成冲突。 | 既有受限位置先检查完整容量权限；全新端点及可证明安全的单槽替换继续使用精确规则。普通成员可重放已可读的同一有效链接，安装重放另需读 scope。 `TestAuthorizationBoundedLinkCreateHTTPNoninterferenceOnPostgres`、`TestAuthorizationBoundedRelationCommandsHTTPNoninterferenceOnPostgres`。 |
| `1b9a5c4` 父子关系 | 隐藏父项、链深或层级图可改变新增结果。 | 新增涉及既有项的层级关联需直接项目管理员权限，已有可读同边仍可精确重放。批次可以在全新且层级关系封闭的已暂存集合中建立父子关系。对完整图的唯一父项、深度及成环校验保留。 `TestAuthorizationHierarchyParentAddHTTPNoninterferenceOnPostgres`、`TestAuthorizationHierarchyInitialLinkHTTPOnPostgres`。 |
| `f296cd5` 导出字段标签 | 不可读类型的字段标签可改变导出表头。 | 字段标签和类型提示按当前可读类型计算，并对照确有权限的管理员。 `TestAuthorizationExportHeadersIgnoreUnreadableTypesOnPostgres`。 |
| `cf46a9c` 导入映射与预览 | 不可读字段 ID 与不存在的 ID 可引出不同的预览或错误。隐藏容量、祖先和深度也可改变预览结果。 | 不可读字段和未知字段使用同一拒绝契约，可读但不可写的错误保留。预览在探测容量与层级前使用与实际写入一致的授权边界；管理员依然看到实际约束，文件内父子归属可用。 `TestAuthorizationRecordImportHiddenMappingHTTPNoninterferenceOnPostgres`、`TestAuthorizationImportPreviewBoundedRelationNoninterferenceOnPostgres`、`TestAuthorizationImportPreviewHierarchyNoninterferenceOnPostgres`。 |

相关 API 契约随以上修订更新。前端接口适配另计。普通成员面向已有父项的快捷创建仍需未来的、可见且经发布验证的授权保证。 [OpenAPI](../backend/api/openapi.yaml)

### 第 2 步回归记录

每行列出实际完成回归的提交，用时为秒。前十条修正重放前分别通过全量，重放后以合成树再次验证。日志中的项目数口径随记录包含或另列跳过项，下表采用用时以避免混用。

| 当前提交 | 有记录的验证提交 | Store | API |
| --- | --- | ---: | ---: |
| `e86a8a3` | `4b0147b` | 1025.390 | 94.012 |
| `29eb7a6` | `a054d04` | 1101.794 | 97.470 |
| `5723692` | `03d3092` | 1201.126 | 105.601 |
| `0a22647` | `7716b27` | 1152.673 | 117.218 |
| `6eb5ffe` | `cd48207` | 1100.090 | 114.293 |
| `4247b3b` | `6ec91de` | 1158.481 | 139.577 |
| `9356dd3` | `0c46d51` | 1117.939 | 142.634 |
| `43e0f1f` | `5828a5c` | 1108.810 | 142.980 |
| `2f6a0a2` | `62ffd0e` | 1081.562 | 146.629 |
| `1b9a5c4` | `f3b57df` | 1117.259 | 184.642 |
| `1b9a5c4` | 重放后的 `1b9a5c4`，树 `119e5620` | 1123.575 | 150.901 |
| `f296cd5` | `f296cd5`，树 `d10063e2` | 1107.583 | 149.383 |
| `cf46a9c` | `cf46a9c`，树 `efc69dc4` | 1090.809 | 145.871 |

上述已完成的全量验证记录包括其他后端包、独立基线加载、`go vet` 和 Staticcheck `U1000` 通过。重放后的 `1b9a5c4` 及本步最终 `cf46a9c` 各执行 773 项 Store 测试（含 2 项性能测试跳过），API 分别通过 302、306 项。重放库核对了 172 张表和 58 个 SQL 函数。 [原验证记录](rewrite-progress.md)

## 第 3 步　受控主体与事务上下文

提交 `81d44e8`，验证树 `2af07d13`。HTTP 认证依据路由登记核对凭据类别与主体，保留既有路径、会话和 CSRF 错误顺序。工作项详情和计划草稿命令使用受控主体、权限点和同一事务的作用域，安装仍需有效凭据、项目 grant 和 action scope。委托类型可表示，HTTP 尚无可签发或构造委托主体的入口。权限文档及 OpenAPI 路由契约继续由测试核对。

`TestAuthorizationHTTPRejectsMismatchedCredentialSubjects`、`TestAuthorizationHTTPPreservesPathCSRFAndSessionOrdering`、`TestRecordAuthorizationRejectsMixedAndUnverifiedSubjectsOnPostgres`、`TestRecordPlanDraftStoreAuthorizationBoundaryOnPostgres` 和 `TestAuthorizationContextBindsTransactionAndPermissionPoint` 覆盖类型、真实路由及直接 Store 边界。Store 775 项（含 2 项跳过）1093.668 秒，API 310 项 153.142 秒，authz 5 项 0.494 秒。空库双载、其他包、`go vet` 和 Staticcheck `U1000` 通过。

## 第 4 步　行生命周期与公共投影

`e3d29ed` 将活跃、未删除含归档、仅已删除及历史受众判定共用到行规则，保留查询与历史入口各自的选择。`a7e5631` 把公共类型、行和字段判定抽到基线中的 `project_public_record_type_allows`、`project_public_record_allows`、`project_public_field_allows`。七个客户事件 SQL 函数（含 `project_customer_record_import_event`）、通知渠道、实时指标、快照和自动化集合使用相同的授权语义；具体端点、生命周期和历史证明由入口继续组合。

`TestConditionalVisibilityOnPostgres` 配置三条类型受众规则，验证未命中任何规则的记录能被当前订阅和 Webhook 读取，以及改为受限后停止投递。`TestMetricSnapshotPublicObjectAndFormulaProofsOnPostgres` 验证归档后历史快照仍可用、新聚合排除归档贡献者；`TestCrossSpaceCustomerEventsOnPostgres` 验证任一端私有就不公开跨空间关联；`TestProjectModelOnPostgres/customer_event_projections_retain_privacy_across_release_and_queue_changes` 验证当前字段、父关联和旧队列正文。`TestWorkItemRecycleCustomerEventsOnPostgres`、`TestNotificationChannelRendersOnlyLiveProjectPublicValues`、`TestAutomationCollectionOnPostgres` 为相邻防回归用例。

| 提交 | 验证树 | Store（含 2 项性能跳过） | API |
| --- | --- | --- | --- |
| `e3d29ed` | `4de7b363` | 775 项，1155.868 秒 | 310 项，162.222 秒 |
| `a7e5631` | `c5d97059` | 775 项，1113.670 秒 | 310 项，163.071 秒 |

两批的其余包、空库双载、`go vet` 和 Staticcheck `U1000` 均通过。首批校验 58 个 SQL 函数体，公共投影提交校验 61 个。 [验证记录](rewrite-progress.md)

## 第 5 步　统一字段规则与动作策略

`a1c7f25` 收拢字段当前、历史及流程固定语义，保留 SQL 集合筛选和 Go 逐项投影。精确 patch 需要同时满足读取与写入策略，固定定义的限制与当前定义叠加，保留独立命令校验。`47cbcc6` 对齐恢复等动作的 SQL 与 Go 选择器，团队工作量按项目批量授权。关键用例为 `TestCurrentRecordFieldPolicySQLGoParityOnPostgres`、`TestRecordRecoverSQLGoSelectorParityOnPostgres`、`TestPanoramaNodeTeamWorkloadBatchesActionAuthorizationOnPostgres`。团队追踪确认同一项目多个对象仅发一次动作权限查询，候选上限仍为 500 条。

| 提交 | 验证树 | Store（含 2 项性能跳过） | API |
| --- | --- | --- | --- |
| `a1c7f25` | `29309d32` | 776 项，1229.687 秒 | 310 项，328.295 秒 |
| `47cbcc6` | `ac074d84` | 778 项，1222.657 秒 | 310 项，197.426 秒 |

两批的其余包、基线校验、`go vet` 和 Staticcheck `U1000` 通过。 [验证记录](rewrite-progress.md)

### 已复核的 SQL 往返

`TestAuthorizationReadBaselineOnPostgres` 在独立 PostgreSQL 17.7 的固定小夹具上追踪实际 Store 调用。数据查询与事务边界分别计数，执行计划使用捕获的 SQL 与参数。第 3 步明确复测到详情少一条数据查询，其余一致。第 5 步再次记录数据查询为 5、5、12、8。以下数字仅适用该夹具。

| 路径 | 第 1 步数据查询／含事务边界 | 第 3 步数据查询／含事务边界 | 第 5 步数据查询 | 第 1 步执行计划摘录 |
| --- | ---: | ---: | ---: | --- |
| 工作项详情 | 6／8 | 5／7 | 5 | 固定单条工作项 |
| 工作项列表 | 5／7 | 5／7 | 5 | `records_query_created`，先限制记录后投影字段 |
| 含关键路径的计划树 | 12／14 | 12／14 | 12 | 递归合并，`tasks_by_owner`、`task_dependencies_by_predecessor` |
| 两项目工作项查询 | 8／10 | 8／10 | 8 | 两来源分别使用 `records_query_created` 与 Limit |

该试验用于确定查询往返和访问路径。生产规模下搜索候选耗时、跨租户或无权项目数量相关的延迟，以及工作项写并发吞吐需独立测量。 [基线追踪](../backend/internal/store/authorization_read_baseline_test.go) · [进度记录](rewrite-progress.md)

## 第 6 步　已提交的系统执行边界

以下提交均在新建临时数据库中连续调用迁移两次。日志记录 61 个 SQL 函数体复验、全部后端包、`go vet` 和 Staticcheck `U1000` 通过。Store 总数含 2 项按需性能跳过。套件记录与 Git 提交的树哈希一一对应。

| 提交 | 行为和证据 | 验证树 | Store | API |
| --- | --- | --- | --- | --- |
| `7a7d30c` | 类型复用保留被记录的创建者作为执行主体；系统归因绑定工作器事务和允许的审计事件。 `TestWorkItemTypeReuseAuditIsScopedToWorkerEvents`、`TestWorkItemTypeReuseProjectOnPostgres`。 | `c0414a5f` | 779 项，1249.562 秒 | 310 项，178.148 秒 |
| `006cb1e` | 跨空间前置唤醒改为把当前因果证据传给交付物重算。来源标志从主体移除，保留既有归因和领域门禁。 `TestCrossSpaceFlowPrerequisitesOnPostgres`、`TestCrossSpaceFlowTargetWakeOnPostgres`。 | `226a9952` | 779 项，1255.538 秒 | 310 项，194.833 秒 |
| `b5ff517` | 跨项目节点启动重新锁定目标工作项并读取现行前置状态，只给确实发生的新激活提供事件证明。一次唤醒保留整个工作项的候选重算。 `TestNodeStartEventProofRequiresExactActivation`、`TestCrossProjectNodeStartsOnPostgres`、`TestCrossProjectNodeStartWorkerRetryOnPostgres`。 | `43d58e90` | 780 项，1435.798 秒 | 310 项，177.242 秒 |
| `87429d2` | 每次自动交付物完成绑定确切的工作项、节点轮次及允许的后续激活，审计归因也持有同一证明。 `TestDeliverableNodeCompletionBindsCurrentAttempt`、`TestDeliverableNodeEventAuditOnlyAttestsItsCompletionAndActivations`、`TestDeliverablesAutomaticallyCompleteNodeOnPostgres`。 | `9cc1f45d` | 782 项，1251.819 秒 | 310 项，229.394 秒 |
| `5358657` | 自动化使用当前安装及对应的运行、项目、来源工作项、动作和授权代际。执行凭证只能在本次事务内消费。 `TestAutomationActionRequiresItsTransactionRuleSourceAndMode`、`TestAutomationStatusTransitionDeliverableCausationOnPostgres`。 | `2005122a` | 783 项，1284.384 秒 | 310 项，229.855 秒 |
| `82f7202` | 指标摘要分别检查已发布的配置来源、发布者和当前安装。事务证据绑定目标看板、图表及所有来源；交付渠道按当前公共范围投影。 `TestMetricDigestRechecksGrantRowsAcrossRepeatableReadOnPostgres`、`TestMetricDigestChannelChecksEveryPanoramaAndSpaceBoardSourceOnPostgres`、`TestMetricDigestInboxAndChannelUseCurrentAudienceOnPostgres`。 | `445b5c56` | 783 项，1392.342 秒 | 310 项，189.862 秒 |
| `9995e3f` | 导入队列持久化所批准的安装授权代际，worker 在该批写入事务中按项目及动作签发并消费凭证，移除 `Principal.recordImportApp`。 `TestRecordImportApplicationExecutionIsTransactionAndProjectBound`、`TestRecordImportApplicationGrantEpochAndSecretRotationOnPostgres`、`TestRecordImportWorkItemCreatedOriginAndSummaryEventOnPostgres`。 | `f715a4f0` | 785 项，1331.940 秒 | 310 项，173.946 秒 |
| `a1aa150` | 字段同步绑定同一事务、目标记录与修订、确切字段值和派生人员变更。 `TestCrossSpaceFieldWriteIsBoundToCheckedScopeAndValues`、`TestCrossSpaceFieldAuditOnlyAttestsAppliedChangesAndRefills`、`TestCrossSpaceSyncExecutionOnPostgres`。 | `1886b764` | 786 项，1329.184 秒 | 310 项，204.992 秒 |
| `28028a5` | 状态同步命令只消费已验证的状态边和当前工作项。审计证明绑定实际发生的流转，目标流转需要自动归档时仍需完整拓扑权限。 `TestCrossSpaceStatusCommandOnlyAppliesItsCheckedEdge`、`TestCrossSpaceStatusAuditOnlyAttestsTheAppliedTransitionAndAutomaticArchive`、`TestCrossSpaceStatusCannotArchiveTargetOnPostgres`。 | `f1b75676` | 787 项，1272.315 秒 | 310 项，184.504 秒 |
| `af3eb3e` | 节点同步绑定当前接收方节点轮次与通过授权的确切命令，审计和后续交付物更新消费同一事务证明。 `TestCrossSpaceNodeCompletionReceiptUsesTheCheckedAttemptAndSuccessors`、`TestCompletedRecordCauseOnlyReachesItsScopedDeliverableRecheck`。 | `f8358575` | 789 项，1270.659 秒 | 310 项，202.286 秒 |
| `e02060d` | 人员和排期同步绑定当前的项目、记录、节点和确切写入集合，完成 `Principal` 上八个登记系统标记的迁移。 `TestCrossSpaceNodeAssignmentWriteOwnsItsCheckedRosterAndSchedule`、`TestCrossSpaceNodeSyncExecutionOnPostgres`、`TestCrossSpaceSyncRefillsNodeAssigneesOnPostgres`。 | `ba3a4360` | 790 项，1307.906 秒 | 310 项，190.448 秒 |

跨空间字段同步首次 API 全量在全景 200 项目的请求中达到客户端时限。同一暂存树在新临时库单独通过该用例（测试用时 53.40 秒，首个 100 行分页 2.34 秒），再通过其余包的完整回归和静态检查。表格中的 Store 与 API 用时分别来自同一树的两次运行。

人员和排期组在暂停后对同一暂存树重新执行完整门禁。审计与因果数据仍随事件传播，写入权由实际命令和当前事务的证明判断。第 6 步八个系统标记均已从 `Principal` 移除，原先额外携带的自动化因果数据在第 7 步继续收敛至事务上下文。 [计划](plan-codex-authorization.md#五实施步骤与验收阶段八-a) · [已验证树与专项记录](rewrite-progress.md)

## 第 7 步　其余资源入口

### 已提交资源组

| 资源组 | 提交与验证树 | Store | API | 代表性用例 |
| --- | --- | --- | --- | --- |
| 通知、事件补拉及投递 | `aa082ed` · `b7e99d3eed19bd75bb21c4c11ab1445bb640d255` | 790 项，含 2 项按需性能跳过，1184.453 秒 | 310 项，157.427 秒 | `TestEventSubscriptionCursorHistoryOnPostgres`、`TestAuthorizationEventFeedNoninterferenceHTTPOnPostgres`、`TestRecordNodeLinkedRoleAssigneesOnPostgres`、`TestCrossSpaceCustomerEventsOnPostgres` |
| 配置与身份 | `71057b3` · `12e1941406ec2f37df3d6ca8ad27cabf3a0da29b` | 794 项，含 2 项按需性能跳过，1184.099 秒 | 310 项，166.033 秒 | `TestApplicationProjectGrantWritesSerializeActorAuthorityOnPostgres`、`TestMemberAccessTokenRevocationAndSuspensionLockOrderOnPostgres`、`TestCrossSpaceFlowConfigurationOnPostgres`、`TestSpaceUserGroupDirectoryOnPostgres` |
| 评论、历史与附件 | `6067941` · `6a5523a47c3dda6c84f1849bcc9c072b20cbdbbd` | 795 项，含 2 项按需性能跳过，1299.552 秒 | 313 项，158.414 秒 | `TestRecordCommentsOnPostgres`、`TestRecordHistoryDoesNotExposeFollowerIdentityOnPostgres`、`TestProjectAttachmentSharedQuotaOnPostgres`、`TestAuthorizationRecordCommentIdempotencyIsParentScopedOnPostgres` |
| 项目视图、工作项核心和关联 | `ee8c0f7` · `11947d31b0a7edec5658a696b6faffab305cbcda` | 799 项，含 2 项按需性能跳过，1185.445 秒 | 320 项，196.085 秒 | `TestDetailFormAndRelatedViewRevisionsIgnoreHiddenEditsOnPostgres`、`TestCrossProjectRecordQueryHTTP200ProjectsOnPostgres`、`TestProjectTemplateViewCriteriaOnPostgres/module_default_view_uses_candidate_rollup`、`TestTaskTemplateBaselinePinOnPostgres` |
| 计划、节点、交付物与评审 | `1d6abe6` · `0f8221cd1039bd7d315b8cfe7e6f2781e88b3a13` | 816 项，含 2 项按需性能跳过，1238.228 秒 | 324 项，191.679 秒 | `TestCreateWorkItemDateDefaultsRespectSourceVisibilityOnPostgres`、`TestCreateWorkItemWithOutgoingDateDefaultsWaitsForAdministratorOnPostgres`、`TestRecordNodePersonalPlanOnPostgres`、`TestRecordNodeIntentAtomicGroupAndGrantABAOnPostgres`、`TestRecordPlanSharedDraftPublicationOnPostgres`、`TestApplyRecordPlanPendingDateRulesHTTP` |
| 看板、全景与图表 | `7be3262` · `b1b63766d6a3beadeb8ab608190f34ce4aca2794` | 816 项，含 2 项按需性能跳过，1250.532 秒 | 326 项，194.896 秒 | `TestMetricBoardSourceIntersectionOnPostgres`、`TestSavedPanoramaChartApplicationReadsRequireEverySourceGrantOnPostgres`、`TestAuthorizationDetailMetricRevisionNoninterferenceOnPostgres`、`TestAuthorizationPanoramaProtectedFieldMappingHTTPNoninterferenceOnPostgres`、`TestSavedPanoramaViewHTTP200ProjectsOnPostgres` |
| 运行时权限、管理、导入与搜索 | `a149e3d` · `333929603d3a2223719da5fa310b6b80d954b792` | 823 项，含 2 项按需跳过，1234.925 秒 | 332 项，213.380 秒 | `TestRecentSearchMarkSerializesRevocationOnPostgres`、`TestWorkItemLifecycleRevisionHTTPNoninterferenceOnPostgres`、`TestProjectConfigurationAndMigrationManagersOnPostgres`、`TestAuthorizationRecordImportRevokedMetadataHTTPOnPostgres` |

以上各组均通过其余后端包、两份独立空库基线加载、SQL 函数体检查、`go vet` 和 Staticcheck `U1000`。前三组检查 61 个函数体，工作项核心组检查 64 个，计划和图表组检查 70 个，运行时组检查 71 个。事件组复验按最后交付位置续读，同时用内部事件 ID 核对客户正文省略原始修订。配置身份组用真实凭据区分已认证安装的成员专属入口拒绝与无效主体的身份拒绝。

### 管理、身份与工时

| 入口 | 主体、上下文与实际判定 | 关键测试及证据 |
| --- | --- | --- |
| 平台节假日配置；租户成员、部门、权限组及工作日历 | 成员。平台用 `platform_holiday_calendar.go::requirePlatformAdmin` 验当前成员关联的活动全局账号和平台管理员，再建平台 context。租户读写由 `administration_authorization.go::requireTenantManagement` / `requireTenantManagementWrite` 控制。后者先锁目录，成员和授权事实仍由 SQL 或领域命令验证。受影响项目、部门层级和日历 CAS 留在各自写入流程。 | `TestPlatformHolidayCalendarAndPreviewOnPostgres`、`TestTenantProvisioningOnPostgres`、`TestTenantWorkCalendarOnPostgres`。 |
| 成员访问令牌 | `member_access_tokens.go::authorizeMemberAccessTokens` 用 `member_access_token.manage` tenant context。有效本人可查、可撤销自己的令牌，有效租户管理员仍可查或撤销停用目标的令牌；人类本人签发，智能体由管理员签发。写执行先锁租户目录，再锁操作者关联账号，再处理令牌行。 | `TestMemberIdentityOnPostgres`、`TestMemberAccessTokenRevocationAndSuspensionLockOrderOnPostgres`。组合候选 `9EF2EC82` 的 Store 专项记录通过，20.550 秒。 |
| 应用注册、安装、审批、轮换及卸载 | 成员与当前租户管理员。`application_management.go` 走 `authorizeApplicationManagement` 构造 `application.manage` tenant context。管理写先锁目录；安装作用域交集、秘密代际、删除令牌和卸载后的订阅联动留在安装写事务。客户端换令牌是独立入口，`IssueApplicationToken` 验客户端凭据及已批准 scopes，`liveApplicationIdentityForActor` 在实际入口重新验证活跃令牌、混合身份禁用及应用坐标。 | `TestProjectModelOnPostgres/application_identities_and_project_grants_remain_tenant_isolated`、`TestOpenAPIMatchesRegisteredRoutes`。应用项目授权变更的锁交错见下表。 |
| 应用项目授权列表、添加、降权和删除 | 列表 ApplicationProjectGrants 用 application.manage tenant context，限定当前租户管理员、同租户安装和活跃项目。写入 lockApplicationProjectGrant 先经 lockTenantAdminSubject 锁当前目录、全局账号和租户管理员授权行，然后锁直接项目管理员授权、项目及安装。移除在相同事务撤销关联订阅。 | TestApplicationProjectGrantWritesSerializeActorAuthorityOnPostgres 覆盖全局账号停用和管理员撤权的两种真实提交顺序；TestRecordAuthorizationRejectsMixedAndUnverifiedSubjectsOnPostgres 约束直接 Store 凭据。 |
| 自动化规则、修订、运行及配置预演 | 仅成员。写入规则、暂停、删除及启用模板经 authorizeAutomationRuleManagement 绑定 automation_rule.manage，并在项目锁内检查直接项目管理员。读取、运行记录和集合预演使用已有的直接管理门禁。实际自动化命令再检查狭窄安装执行凭证、运行和授权代际。因果上下文绑定事务与租户。 | TestAutomationRuleDeletionOnPostgres、TestAutomationStatusTransitionGuardsOnPostgres、TestAutomationCollectionOnPostgres、TestAutomationCausationThroughLocalTaskDependencyOnPostgres。 |
| 个人工时列表、项目记录工时的新增／更正／作废 | 成员。个人总览 `MyWorkTime` 先检查当前租户成员，合计、时间段与列表共用 `myWorkTimeVisibleEntries`，以个人作者、活跃项目、项目成员和可见行筛选。项目列表 `ListWorkTimeEntries` 检查项目和记录后只列本人未作废条目。写 `writeWorkTimeEntry` 先锁目录与项目，`authorizeWorkTimeEntryWrite` 检查活动记录和 Update 动作，`changeWorkTimeEntry` 限制到本人条目；节点模式、工作流 epoch 和本人每日登记总量是额外领域规则。个人日额度包含作者曾有权登记的历史条目。写权限在真实 Store 入口通过 work_time.write_own 绑定主体、项目和本次动作。 | `TestMyWorkTimeOnPostgres`、`TestWorkTimeEntriesOnPostgres`、`TestWorkTimeDailyLimitOnPostgres`、`TestRequiredNodeWorkTimeOnPostgres`。 |
| 团队工时汇总及视图度量 | 成员。`WorkTimeSummary` 先检查当前项目与工作项，再通过 `requireTeamWorkTime` 检查显式类型策略。管理员也需要类型启用。节点汇总还匹配当前可访问节点与流程 epoch，避免混入历史轮次。跨记录的看板团队工时走批量授权选择器。 | `TestTeamWorkTimeSummaryOnPostgres`、`TestPanoramaNodeTeamWorkloadBatchesActionAuthorizationOnPostgres`。后一个用例验证每个项目共用一次动作授权查询。 |

### 跨项目、跨空间与回收站

| 入口 | 主体、上下文与实际判定 | 关键测试及证据 |
| --- | --- | --- |
| 跨项目工作项集合 | 成员或安装。 `authorizeCrossProjectRecordSources` 一次选择请求中的全部项目，用当前有效成员／直接项目角色或活安装的 `work_items:read` 及逐项目 grant。任一项目不匹配时按不存在处理。每来源仍用工作项、字段、筛选、排序和映射策略，跨项目列表不对任一来源放弃授权。组合权限针对来源集合，尚无独立目录点。 | `TestCrossProjectRecordQueryOnPostgres`、`TestCrossProjectRecordSortOnPostgres`、`TestCrossProjectRecordSharedCriteriaOnPostgres`、`TestSuspendedAccountProjectSourceAdmissionOnPostgres`。 |
| 跨项目和局部计划依赖、日期规则 | 读取时先证根项再逐端投影，写入按顺序锁命名项目，复核精确端点写权限。新增边、打开既有边排期、完整图求解和规则预设经 authorizePlanTopology 锁活租户拓扑授权，并在同一事务验证。现有边的精确移除、无变更重放和现有日期规则偏移编辑继续走局部授权。 | TestPlanTopologyProofIsBoundToItsTransactionAndTenant、TestDirectPlanTopologyRequiresCompleteAuthorityOnPostgres、TestDirectProjectAdministratorCannotObserveHiddenPlanTopologyOnPostgres、TestProjectCrossProjectDateRuleBindingsOnPostgres。独立临时库专项通过。 |
| 完整计划的发现、预演、写入、撤回 | 成员。 `record_plan_schedule_authority.go` 和 `complete_project_authority.go` 要求活动租户管理员同时是发起项目的直接管理员，跨项目命令还查各命名项目的同等授权与具体写端点。 `authorizeCrossProjectScheduleReceiptAnchor` 先验证恢复凭证的发起项目，再加载内容。普通活动日期编辑仍按其作用域授权。 | `TestCrossProjectPlanScheduleScopeOnPostgres`、`TestCrossProjectPlanScheduleUndoOnPostgres`、`TestCrossProjectPlanScheduleChangeContainmentOnPostgres`。 |
| 跨空间定义、双方确认、撤销和同步配置 | 成员。 `CrossSpaceRelations` 查当前有效空间管理员；`CreateCrossSpaceRelation` 还查来源直接项目管理和目标读取。确认方使用 `requireCrossSpaceEndpointProjectAdmin`，在目录、稳定排序项目和空间锁内复核；保留一方对失效关系的撤销能力。字段、流程和节点配置的方向、双方批准及精确检查保留于各同步领域。上层 `requireSpaceAdmin` 确认操作方空间身份，后续领域命令按动作检查双方项目、空间及当前协议状态。 | `TestCrossSpaceRelationsOnPostgres`、`TestCrossSpaceRelationTypeLifecycleOnPostgres`、`TestCrossSpaceSyncConfigurationOnPostgres`、`TestCrossSpaceFlowConfigurationOnPostgres`、`TestCrossSpaceNodeSyncConfigurationOnPostgres`。已知 worker 组合专项与管理入口证据分开。 |
| 跨空间工作项关联、字段候选、关联视图 | 以对应路由允许的成员／安装为准。 `CreateCrossSpaceRecordLink` 和 `DeleteCrossSpaceRecordLink` 查两端项目和工作项，按路径检查跨空间协议及字段条件；写侧用 `requireCrossSpaceLinkRecordUpdate`、方向/工作流范围及关联视图的当前字段、查询、修订证明。读侧候选、关系列表、字段形式和自动动作分别执行合适的领域条件。 | `TestCrossSpaceRecordLinksOnPostgres`、`TestCrossSpaceFieldCandidateScopesOnPostgres`、`TestCrossSpaceRelatedViewOnPostgres`、`TestCrossSpaceRelatedViewBatchOnPostgres`、`TestCrossSpaceRelatedViewFilterWritesOnPostgres`。测试存在。 |
| 工作项回收站、普通归档、恢复与批量预演 | 项目角色决定是否进入回收站。recordRecoveryGrantSQL 先匹配工作项可见性及显式恢复动作再分页；写入在目录和项目锁内复核作用域修订及记录级授权。真正改变完整拓扑的命令再经 requireRecordLifecycleTopology 校验。 | TestRecordRecycleAdmissionIgnoresHiddenTypePoliciesOnPostgres、TestRecordRecycleBinOnPostgres、TestRecordRecoverSQLGoSelectorParityOnPostgres、TestWorkItemArchiveAndTenantSuspensionLockOrderOnPostgres、TestWorkItemRecycleRevisionHTTPABAOnPostgres。 |
| 空间、项目、项目模板回收站 | 成员。 `spaceLifecycleQuery`、`projectLifecycleQuery`、`templateManageableToMember` 只在当前有效的角色与适用容器内选择已删除对象。恢复和删除在目录及容器锁内重读授权和生命周期。生命周期态可选择与正常活动项目不同的上级恢复授权；模板有归属空间时，`changeTemplateLifecycle` 使用 `project_template.manage` space context。 | `TestSpaceRecycleBinOnPostgres`、`TestProjectRecycleBinOnPostgres`、`TestProjectTemplateRecycleBinOnPostgres`、`TestProjectTemplateCapturePreviewAndProvenanceOnPostgres`。 |
| 视图、全景、看板、图表回收站 | 视图项目成员和相应所有者／管理员。 `ViewRecycleBin`、`RestoreViewFromRecycleBin` 独立使用 `project_view.read_deleted`、`project_view.restore` context。全景 `panoramaSpaceAccess` 选择空间中的 `panorama_view.read_deleted`／`restore`。看板走其当前位置；嵌套图表通过当前父视图、看板权限和被删除图表本身的事实，防止跨容器还原。 | `TestViewRecycleBinsOnPostgres`、`TestMetricBoardLifecycleAndAccessOnPostgres`、`TestMetricBoardChartLifecycleOnPostgres`、`TestPanoramaMetricChartRecycleBinOnPostgres`。 |

### 搜索与最近访问

| 入口 | 主体、上下文与实际判定 | 关键测试及证据 |
| --- | --- | --- |
| 全局搜索、联想、每类别分页 | searchTenantContext 绑定 global_search.query / global_search.suggest、请求租户及受控主体。loadGlobalSearchAccess 验当前成员或活安装令牌，以权限点目录中的两种 scope 选择可读类别和项目。搜索按访问权选来源、行和片段，再计分、计数和分页。workItemSearchTimestamp 投影可见字段时钟，selectCatalogRows 使用独立搜索摘要时钟。 | TestAuthorizationWorkItemHTTPNoninterferenceOnPostgres、TestSearchRecencyIgnoresHiddenWorkItemEditsOnPostgres、TestSearchCatalogRecencyIgnoresHiddenViewWritesOnPostgres、TestGlobalSearchCatalogPrivateChangesKeepPublishedTimestampOnPostgres、TestGlobalSearchCatalogChartsFollowOwnerAndApplicationAccessOnPostgres。 |
| 最近访问标记、列表及空联想 | 成员身份绑定 recent_item.mark / recent_item.read。标记锁本人历史写顺序，然后按当前可见目标锁目录、当前成员行、账号行、实际项目及空间、资源及其权限组，重新使用 recentSearchVisibility 检查同一归属。列表和空联想共用 readRecentSearchItems，每次再按当前权限投影。持久化保留本人最近 100 个标记，返回项可更少。 | TestRecentSearchMarkSerializesRevocationOnPostgres、TestRecentSearchMarkSharesSessionIssuanceLockOrderOnPostgres、TestRecentSearchItemsExplicitMarksAndCurrentPermissionsOnPostgres、TestRecentSearchItemsConcurrencyKeepsTheLatestHundredOnPostgres、TestBlankSearchSuggestionTransportsRecentItems。 |
| 重建索引 | 运维进程，`search-reindex` 命令来自独立进程登记，调用 `Store.ReindexSearch`；不接收 HTTP 成员、安装或委托。重建负责保留索引的必要素材，查询及投影继续独立授权。 | `TestAuthorizationProcessCatalogMatchesCommands`、`TestSearchReindexProjectAndDatabaseOnPostgres`。大规模耗时和候选隐藏数量的延迟对照未在本地图确认。 |

### 其他资源组

| 入口 | 主体、上下文与实际判定 | 关键测试及证据 |
| --- | --- | --- |
| 评论、关注、关联历史和附件 | 评论、关注、历史仅成员。评论使用父工作项项目 context，读取父项，作者／管理员检查仍在命令；幂等键包含父工作项。关注名单走项目 `follower.read`，`FollowedRecords` 走 `follower.list_personal` tenant context 并按每行归属授权。历史 `RecordHistory` 检查父项、当前及历史字段、相关两端和关联筛选。附件下载 `authorizeRecordResourceRead` 检查读 scope、当前字段和实际挂载。有上传权的成员和安装共用项目 250 MiB，额度校验在同一个项目写锁下进行。 | `TestAuthorizationRecordCommentIdempotencyIsParentScopedOnPostgres`、`TestRecordFollowersApplyCurrentReadAccessAndPaginateOnPostgres`、`TestAuthorizationRecordHistoryRestrictedRelationSelectorOnPostgres`、`TestProjectAttachmentSharedQuotaOnPostgres`。 |
| 项目视图设置、查询、固定成员与 ACL | 成员。 `projectViewRole` 绑定操作和项目。设置读写只投影授权字段和作用域修订；共享视图管理 ACL 使用独立权限点。 `projectViewMayQuery` 在 `record_query.go` 和度量路径使用显式查询受众，保存／发布前验证供共享受众读取的字段、公式与关联。固定成员添加需要完整集合权限，允许按授权移除精确可见成员。 | `TestAuthorizationSavedViewScopedSettingsWriteOnPostgres`、`TestAuthorizationSavedViewPrivateCriteriaQueryNoninterferenceOnPostgres`、`TestAuthorizationProjectViewMetricsIgnoreProtectedSettingsOnPostgres`、`TestAuthorizationProjectViewCursorIgnoresProtectedSettingsOnPostgres`、`TestAuthorizationFixedViewMembershipScopedRemovalOnPostgres`。已有共享视图度量 API 专项，全量结果见本步资源组表。 |
| 看板、全景、图表和下钻 | metricTenantLookup 将资源 ID 定位限制在调用者租户，随后验证实际项目或空间、身份及每来源权限。panoramaMemberReadScope 与 panoramaSpaceAccess 分别绑定成员租户查找和空间操作。聚合、下钻和快照维持确定来源和公共证明。 | TestMetricBoardSourceIntersectionOnPostgres、TestSavedPanoramaChartApplicationReadsRequireEverySourceGrantOnPostgres、TestAuthorizationPanoramaProtectedFieldMappingHTTPNoninterferenceOnPostgres、TestSavedPanoramaViewHTTP200ProjectsOnPostgres。独立候选临时库 API 72.752 秒、Store 50.310 秒。 |
| 普通计划、草稿与基线 | `RecordPlan` 走 `authorizePlanRecordRead` 并投影任务、节点、交付物选项；基线列表、详情和比较走 `authorizeRecordResourceRead`，历史对象仍用当前可读投影。 `UpdateRecordPlan` 需要完整设置授权。草稿增量写使用调用者可见修订，完整清空、预演和发布另需租户与项目管理员授权。工作项计划按这套完整授权返回里程碑截止日修改和节点覆盖任务日期的能力。 | `TestRecordPlanRestrictedSettingsAndActivityRevisionOnPostgres`、`TestAuthorizationPlanBaselineHidesCaptureRecordRevisionOnPostgres`、`TestAuthorizationPlanDraftHTTPEditorNoninterferenceOnPostgres`。组合 Store 48.259 秒的专项覆盖普通计划设置版本。 |
| 创建时的跨项目日期默认值与管理员待办 | `planCreateRecordDateRuleSources` 在锁定来源项目之前用计划读权限验证显式来源。`prepareCreateRecordDateRuleSchedule` 在写事务复核来源和固定流程链，只排新工作项。其余情况通过 `markRecordCreateDateRulesPending` 保存待办，创建契约不暴露该状态。`ApplyRecordPlanPendingDateRules` 先验证租户拓扑权限和完整范围的直接项目管理员权限，再按稳定顺序锁定项目，应用预设、写日期与清理待办在同一事务完成。 | `TestCreateWorkItemDateDefaultsRespectSourceVisibilityOnPostgres`、`TestCreateWorkItemWithOutgoingDateDefaultsWaitsForAdministratorOnPostgres`、`TestApplyRecordPlanPendingDateRulesHTTP`、`TestProjectCrossProjectDateRuleBindingsOnPostgres`、`TestCrossProjectPlanScheduleScopeOnPostgres`。 |
| 节点轮次、交付物和评审 | 节点动作入口在项目 context 限定成员和操作，锁内按当前尝试结合节点、父权限和提交意图。 `EnqueueRecordNodeIntent`、`RunNextRecordNodeIntent`、`WithdrawRecordNodeIntent` 分别管理一次性受控提交、执行和撤回；通知路径额外匹配当前签名、接收人和尝试。评审问题读取用 `review_issue.read` context，筛历史固定节点权限后才分页。交付物内部执行绑定已验证轮次；新增／裁剪评审要素还要求完整权限。 | `TestRecordNodeIntentAtomicGroupAndGrantABAOnPostgres`、`TestRecordNodeIntentPrivateReviewRendezvousOnPostgres`、`TestPinnedReviewIssuesDoNotChangePublicNodePageOnPostgres`、`TestAddReviewElementRequiresCompleteAuthorityBeforeHiddenBindingOnPostgres`。 |
| 空间、项目配置、模板和审计 | 当前有效空间管理员经 `requireScopedSpaceAdmin`；项目配置 `manageProjectConfiguration` 绑定项目并区分直接项目和可管理的空间管理员。模板出处详情和列表另要求当前活动来源项目的直接管理员。审计按权限点及容器授权筛选历史保留。 `space_effective_members` 与项目成员的活动全局账号检查限制暂停的关联用户。 | `TestSuspendedAccountSpaceAdmissionOnPostgres`、`TestSuspendedAccountProjectSourceAdmissionOnPostgres`、`TestSpaceSettingsOnPostgres`、`TestProjectTemplateCapturePreviewAndProvenanceOnPostgres`。 |
| 通知、客户补拉、订阅管理、Webhook | 成员通知在 `authorizeMemberNotification` 绑定租户、当前接收者及源；渠道管理绑定空间／项目，实际渲染使用公共受众。 `authorizeEventActor` 与订阅项目绑定当前租户及项目双管理员或活安装、事件 scope 和授权代际。普通游标按最后交付位置续读，登记或检查点保持显式起点。 `CheckWebhookDelivery` 在网络发送前重投影并比较当前有效正文。 | `TestAuthorizationNotificationNoninterferenceHTTPOnPostgres`、`TestEventSubscriptionCursorHistoryOnPostgres`、`TestMemberNotificationReadMarksRecheckRevokedReviewerAfterLockOnPostgres`、`TestConditionalVisibilityOnPostgres`。 |
| 新增导入会话入口及撤权后返回值 | HTTP 登记接受成员或持有 `work_items:write` 的安装。模板和创建要求当前项目写及类型创建权。映射、预演、应用与应用重放限发起者。读取、取消和错误报告允许发起者或直接项目管理员，同时要求当前项目写权。会话归属、输入映射和已锁修订由导入命令验证。首次应用验证预演、类型和字段后入队，精确重放返回当前投影。`projectRecordImportSession` 负责当前字段与类型的响应投影。`writeRecordImportBatchProjects` 逐批复核当前项目与安装授权代际，再用该事务签发执行证明。 | `TestAuthorizationRecordImportRevokedMetadataHTTPOnPostgres`、`TestAuthorizationImportInstallationWriteScopeHTTPOnPostgres`、`TestAuthorizationImportPreviewHierarchyNoninterferenceOnPostgres`、`TestPermissionCatalogImportUsesOnlyWriteScope`、`TestRecordImportTemplateOnPostgres`、`TestRecordExportFormatAndImportableAlignmentOnPostgres`。 |

### 客户端契约

1. **完整拓扑授权**　项目直接管理员能处理精确可见的既有活动和边。创建涉及完整图的新依赖、完整草稿发布和求解，需要当前租户拓扑授权与相关项目授权。工作项创建对可读的显式日期输入和本地已发布依赖进行同步计算，取日期的来源项目使用共享锁。输入不可用或整组规则涉及既有工作项变更时，创建照常进行，管理员在工作项计划中查看待办并确认应用。跨项目定向的写权限和完整拓扑在同一事务内复核。待办自动应用安排在阶段九。
2. **附件额度**　成员和安装有当前项目上传权即可使用共享 250 MiB。超额统一返回 `attachment_quota_exceeded`，允许上传者通过该结果判断本次是否有足够额度。上传、挂载、下载和过期清理仍分别检查其权限和状态。
3. **节点异步执行**　普通节点意图返回稳定接收回执，由内部工作器按当前审批轮次、授权代际和作用域重新验证。完整流程和评审要素的写权限持续独立。组和会签企图按完整批次提交。
4. **搜索摘要时间**　项目、项目视图、全景、看板、图表以名称、可见归属和自身生命周期为摘要的更新时间来源。受限设置、筛选和来源不推进摘要时间。工作项仍按调用者可见的字段和头部取时间。标记授权按目录、项目或空间、目标和权限组锁的顺序串行。
5. **前端对接**　工作项、计划活动等对外修订是作用域字符串，完整计划的数据库版本仅供对应管理命令使用。前端接线时需按 OpenAPI 使用各动作返回的修订字段，并根据计划能力标志展示操作。 [OpenAPI](../backend/api/openapi.yaml)

### 作用域修订与并发

| 入口 | 对外修订与锁内保证 | 成对对照 |
| --- | --- | --- |
| 详情表单、关联视图、候选和挂载 | 以当前调用者的可见工作项状态签发 `recordRevision` 与 `anchorRevision`。同一范围的写入和续页使用对应证明。共享视图保留明确的标题列配置，发布移除被引用字段仍返回原有的兼容性冲突。 | `TestDetailFormAndRelatedViewRevisionsIgnoreHiddenEditsOnPostgres`、`TestAuthorizationBoundedRelationCommandsHTTPNoninterferenceOnPostgres`、`TestProjectModelOnPostgres/private_and_shared_saved_views` |
| 节点个人排期 | `recordRevision` 与 `revision` 为调用者绑定的字符串。计划摘要使用可见汇总和本人排期，账本序号及原始工作项版本仍用于内部事务和审计。 | `TestRecordNodePersonalPlanOnPostgres`、`TestRecordNodePersonalPlanHTTP`、`TestRecordNodeDynamicPlanOnPostgres` |
| 详情图表、全景列表和钻取 | 详情图表锚点和各来源记录按读取主体签发修订，钻取游标绑定当前锚点修订。来源批量授权按各项目事实计算。 | `TestAuthorizationDetailMetricRevisionNoninterferenceOnPostgres`、`TestPanoramaMetricDrilldownOnPostgres`、`TestSavedPanoramaViewHTTP200ProjectsOnPostgres` |
| 工作流迁移和升级工作器 | 预演用 `expectedRevision` 或返回当前可读修订。应用检查每项提交的作用域修订，工作器也在授权范围内取得该证明。实际写入继续使用事务内的原始记录版本。 | `TestProjectConfigurationAndMigrationManagersOnPostgres`、`TestRecordWorkflowMigrationRoutes`、`TestProjectWorkflowAutomaticUpgradeOnPostgres` |

完整排期的预演、发现和应用继续使用数据库版本校验。入口先验证租户拓扑权限与相关项目的直接管理员授权。客户事件存储保有原始内部修订，补拉、Webhook 领取和发出前复核都会用同一客户投影剥离工作项的内部序号。投递诊断只返回投递元数据。

## 成对验证与覆盖边界

第 1、2 步描述的真实 HTTP 对照比较可见的各页和错误，游标分别沿两次响应取用，直到末页。以下路径还以实际的隐藏数据写入或相互竞争的事务验证外部可观察结果。

| 范围 | 证据 |
| --- | --- |
| 正常写入隐藏字段 | `TestWorkItemRevisionCoreHTTPNoninterferenceOnPostgres` 发送真实 PATCH，再比较详情修订、列表和跨项目排序的全部续页。`TestSearchRecencyIgnoresHiddenWorkItemEditsOnPostgres` 验证内部修订与时间确实推进，并覆盖低权限搜索排序、时间筛选、计数、续页、联想和最近访问。作者能看到相应变化。 |
| Webhook 已排队才撤权 | `TestProjectModelOnPostgres/verified_webhooks_keep_durable_leases,_retry_and_revocation_boundaries` 验证已领取、待领取、投递前复核和重授权后不可恢复旧投递。`TestCrossSpaceCustomerEventsOnPostgres` 验证对端授权和跨空间关系的撤销。发送工作器 `sendWebhookDelivery` 只在 `CheckWebhookDelivery` 放行后调用网络 Sender。 |
| Webhook 领取后旧正文 | `TestProjectModelOnPostgres/customer_event_projections_retain_privacy_across_release_and_queue_changes` 保留活动授权，修改正文可见性，验证投递前复核拒绝旧正文，同一个投递 ID 重新领取时只提供当前可公开的正文，并核对项目变为不可读后的重放。默认回归的撤权与旧正文断言止于 Store 的发送前复核，工作器调用 Sender 的条件已通过源码核对。 |
| 部门间接撤权 | `TestRecentSearchMarkSerializesRevocationOnPostgres` 交错两笔真实事务，涵盖直接项目撤权与部门继承撤权各自的两种提交顺序。`TestRecentSearchMarkSharesSessionIssuanceLockOrderOnPostgres` 另核对最近访问和 SSO 会话签发使用相同的成员、账号锁顺序。 |

其余专项覆盖边界包括 Webhook 工作器级 Sender 调用次数、仍可见投递在字段权限收紧后手动重放的专门用例，以及看板与空间分别撤权时的两种锁竞争顺序。详情图表已有真实隐藏字段更新前后的聚合和全部钻取页对照。项目视图度量和全景仍沿用各自的受限字段、受限来源及游标对照。搜索基准按固定数据分布测量延迟，隐藏数据规模变化时的时序侧信道需另行测量。

可选 Webhook 归档恢复和大样本搜索用例各有运行条件。阶段八 B 接续委托令牌、用户同意、细粒度应用 scope 和通用权限解释。跨项目日期待办的自动应用安排到阶段九，现阶段由管理员应用。

## 锁依赖与撤权证据

图中箭头表示同一命令中显式获取的先后顺序。项目行和项目成员行并列出现时由同一条 SQL 锁定。图中标注“按需”的行锁由该入口实际使用的权限或归属决定。租户目录的读写协调锁落在 `tenants` 行，普通受保护写入使用 `FOR SHARE`，目录替换和成员停用使用与之冲突的 `FOR NO KEY UPDATE`。源码位置以 `backend-authz/internal/store` 为基准。

### 普通写入、应用授权与身份

```mermaid
flowchart TB
  subgraph ordinary["普通项目命令"]
    direction TB
    W0["目录共享锁（由入口选择）"] --> W1{"主体"}
    W1 -->|成员| W2["项目与直属成员 FOR UPDATE"]
    W1 -->|安装| W3["有 grant 的项目 FOR UPDATE"]
    W3 --> W4["安装 FOR UPDATE"] --> W5["复查活令牌、scope 与 grant"]
    W2 --> W6["复查成员与项目状态，按需锁权限组"]
  end
  subgraph grants["设置或撤销应用项目授权"]
    direction TB
    A0["目录共享锁"] --> A1["操作者关联账号 FOR SHARE"]
    A1 --> A2["租户管理员授权 FOR SHARE"] --> A3["项目与操作者直属成员 FOR UPDATE"]
    A3 --> A4["目标安装 FOR UPDATE"] --> A5["更新 grant，按需撤销订阅并写审计"]
  end
  subgraph identity["签发、撤销与停用"]
    direction TB
    I0["个人令牌写入的目录共享锁"] --> I1["有账号时锁操作者账号 FOR NO KEY UPDATE"]
    I1 --> I2["复查操作者权限，写令牌行"]
    I3["OIDC provider 会话 advisory lock（有会话号时）"] -.-> I4["登录先锁租户成员 FOR NO KEY UPDATE"]
    I4 --> I5["全局账号 FOR NO KEY UPDATE"] --> I6["OIDC 绑定 FOR NO KEY UPDATE，再签发会话"]
    I7["租户成员停用的目录排他锁"] --> I8["按受影响范围锁项目及空间"] --> I9["停用成员并撤销本租户会话，停用期间令牌解析拒绝"]
  end
```

### 目录、最近访问和后台写入

```mermaid
flowchart TB
  subgraph directory["权限组和目录变更"]
    direction TB
    D0["直接编辑租户权限组：目录共享锁"] --> D1["权限组 FOR UPDATE"] --> D2["替换成员或部门，推进修订"]
    D3["组织目录替换：目录排他锁"] --> D4["汇报线变更时按项目 ID 锁项目 NOWAIT"]
    D4 --> D5["部门变更时按 ID 锁空间与部门权限组 NOWAIT"]
    D5 --> D6["更新目录与继承成员事实"]
  end
  subgraph recent["最近访问标记"]
    direction TB
    R0["同租户同成员 advisory lock"] --> R1["目录共享锁"] --> R2["成员后账号，各 FOR SHARE"]
    R2 --> R3["解析目标真实归属，按需锁项目和直属成员"]
    R3 --> R4["归属空间 FOR SHARE"] --> R5["按目标类型锁资源及相关权限组"]
    R5 --> R6["新语句复查同一目标，再写入并裁剪历史"]
  end
  subgraph jobs["导入和跨空间同步"]
    direction TB
    J0["导入：目录共享锁"] --> J1["有日期来源的成员导入按需锁账号"]
    J1 --> J2["按 C 排序锁已准入项目，只读来源用共享锁"] --> J3["安装执行锁安装，成员执行锁定当前项目成员"]
    J3 --> J4["导入会话 FOR UPDATE SKIP LOCKED"] --> J5["绑定批次凭证，复核写权限后写行"]
    X0["跨空间同步：目录共享锁"] --> X1["按 C 排序锁两项目 SKIP LOCKED"]
    X1 --> X2["两个端点均在时按 C 排序锁空间"] --> X3["同步任务 FOR UPDATE SKIP LOCKED"]
    X3 --> X4["有效端点的关系 FOR SHARE"] --> X5["复查授权和任务证据，写入目标或更新任务状态"]
  end
```

### 跨项目日期的两种命令

```mermaid
flowchart TB
  subgraph create["工作项创建时同步计算"]
    direction TB
    C0["只读预检显式来源的逐项日期和读取权限"] --> C1{"来源完整可用"}
    C1 -->|是| C2["写事务先锁目录，成员再锁账号"]
    C2 --> C3["按 C 排序加锁，创建目标与显式写入项目用写锁，只读来源用共享锁"]
    C3 --> C4["复查目标角色或锁安装，复查来源及所需权限组"]
    C4 --> C5["计算固定流程所需链路，仅写新工作项计划"]
    C1 -->|否| C6["同一创建事务不带日期来源锁，按原目标权限创建"]
    C6 --> C7["适用默认值时保存管理员待办"]
    C4 -->|锁后复核不通过| C7
  end
  subgraph pending["管理员应用待办"]
    direction TB
    P0["只读发现当前固定流程、绑定及各相关项目的直接管理员权限"] --> P1["写事务锁目录、操作者账号与租户管理员授权"]
    P1 --> P2["按项目 ID 锁项目与直属管理员授权"]
    P2 --> P3["复核待办修订及项目范围，再判依赖端点和日期"]
    P3 --> P4["同一事务写规则、日期及审计并清待办"]
  end
```

创建预检失败后，用户显式提供的跨空间字段或关联视图仍按自己的授权路径取得必要项目锁。选择使用只读日期来源时，创建和导入按同一项目 ID 顺序取得混合锁，连续相同模式合为一条查询。导入凭证允许按已锁范围读取，只读项目的条目无法授权写请求。手动应用发现阶段在按日期规则端点生命周期裁剪前验证原始关联项目，仍保留因端点非活动而未加入计划的项目，在写阶段一并锁定。锁后的新原始关联若越出已锁范围，命令以通用范围错误退出，保留待办。完整联合排期与手动应用继续遵循当前的 8 个计划根上限。

| 入口 | 源码执行点 | 回归证据 |
| --- | --- | --- |
| 普通成员和安装写，项目成员变更，共享附件配额 | `events.go:261` 选择目录锁，`store.go:45` 锁项目和直属成员并复查状态。`application_project_access.go:21` 先锁项目，`application_credentials.go:170` 锁安装及复查活令牌。`membership.go:143` 在项目锁下移除成员。`record_attachment_store.go:31` 在 `READ COMMITTED` 中对项目总量检查和写入。 | `TestProjectAttachmentSharedQuotaOnPostgres` 在共享项目锁后同时放开成员和安装上传，只接受一笔。`TestWorkItemArchiveAndTenantSuspensionLockOrderOnPostgres` 用真实的租户成员停用入口验证两种提交顺序。 |
| 应用项目授权变更 | `application_grants.go:111` 经 `administration_authorization.go:51` 获取目录、账号及租户管理员授权锁，再调用 `configuration.go:12` 及 `application_management.go:275`。`application_grants.go:81` 删除授权并处理归属订阅。 | `TestApplicationProjectGrantWritesSerializeActorAuthorityOnPostgres` 以两种锁竞争顺序覆盖操作者全局账号停用及租户管理员撤权。该测试的停用和撤权由数据库事务夹具驱动。 |
| 个人令牌、会话与成员停用 | `member_access_tokens.go:75` 和 `:125` 保护个人令牌写入，`:224` 在解析时检查成员及账号状态。`member_sessions.go:40` 的 OIDC 路径在成员后锁账号，再锁绑定。`tenant_directory.go:266` 和 `:367` 负责成员停用，按受影响范围锁容器并撤销会话。 | `TestMemberAccessTokenRevocationAndSuspensionLockOrderOnPostgres` 验证令牌撤销与真实的租户成员停用双提交顺序。`TestMemberProviderSessionLogoutOnPostgres` 验证 provider 会话撤销。`TestRecentSearchMarkSharesSessionIssuanceLockOrderOnPostgres` 通过实际 OIDC 会话签发验证成员先于账号。 |
| 权限组与组织目录 | `record_visibility_audience.go:30` 在已准入项目事务内按 ID 共享锁定待求值权限组。`tenant_permission_groups.go:181` 锁组后再修改成员和部门。`organization_directory.go:98`、`:367`、`:381` 以及 `organization_reporting_lines.go:102` 按实际目录改动决定所需容器和组锁。 | `TestPlanDraftScopedDependencyReplacementRechecksGroupRevocationOnPostgres` 验证草稿的精确替换与直接权限组撤销两种顺序。`TestRecentSearchMarkSerializesRevocationOnPostgres` 另验真实部门成员变化引起的间接撤权。 |
| 最近访问 | `recent_search.go:53` 串行用户历史写入，`:119` 锁当前成员和账号，`:147` 锁真实归属，`:187` 按资源种类取资源锁及相关权限组锁。写入前在同一事务重新投影。 | `TestRecentSearchMarkSerializesRevocationOnPostgres` 分别以直接项目成员和部门继承视图做双顺序事务，对比时间戳及撤权后查询结果。`TestRecentSearchItemsConcurrencyKeepsTheLatestHundredOnPostgres` 校验同成员历史裁剪。 |
| 工作项导入 worker | `record_import_execution.go:806` 排序锁项目和当前安装或成员，再锁定会话。`record_import_application_execution.go:23` 从当前安装读取执行凭证，凭证作用域绑定本批事务、项目和批准时的授权代际。 | `TestRecordImportApplicationGrantEpochAndSecretRotationOnPostgres` 分别覆盖秘密轮换后已审批批次仍能运行、撤权再授权后旧批次停止及历史审计归因。此处验证分批顺序场景。 |
| 跨空间同步 worker | `cross_space_sync_queue.go:223` 先锁目录、项目和空间，再锁任务与已接纳关系。`spaces.go:111` 对两个空间排稳定顺序。关系接受或撤销由 `cross_space_relations.go:267` 在同一项目和空间顺序下更新。 | `TestCrossSpaceSyncExecutionOnPostgres`、`TestCrossSpaceFlowNodeExecutionOnPostgres` 和 `TestCrossSpaceNodeSyncExecutionOnPostgres` 验证任务证据、处理前撤权或解绑、轮次与写入回滚，具体覆盖以用例断言为准。 |
| 日期同步及管理员待办 | `record_creation_cross_project_date_rules.go:87` 先做已显式绑定来源的只读预检，`:127` 在需要时锁成员账号，`:280` 在写事务复查日期输入的可读性。`cross_space_record_fields.go::lockRecordCreationProjects` 在安装锁前按顺序取得各项目的读写锁。`record_plan_pending_date_rules_apply.go:69` 与 `:187` 分开范围发现和锁内命令。`record_plan_schedule_authority.go:35` 按项目 ID 锁齐管理员范围，`cross_project_plan_schedule_snapshot.go:166` 在写阶段校验关联项目集合。 | `TestCreateWorkItemDateDefaultsRespectSourceVisibilityOnPostgres` 覆盖只读来源可并用共享锁、不可读来源项目行被占用、预检通过后权限组撤权先提交、不可读内容变化后的创建回包和日期、可读来源的链路计算、部分管理范围的稳定拒绝、管理员应用与重放。`TestRecordImportApplicationExecutionIsTransactionAndProjectBound` 检查只读凭证无法写来源项目。HTTP 契约见 `TestApplyRecordPlanPendingDateRulesHTTP`。 |

并发证据仍有边界。最近访问的双顺序夹具覆盖工作项和部门继承的项目视图，空间或看板撤权的独立双顺序尚未单测。日期夹具覆盖来源权限在只读预检后、项目写锁前被撤销的顺序。日期写入先锁权限组、手动范围在发现后才增加关联的并发场景尚未单测。导入的授权代际测试在批次之间变更 grant，尚未用数据库阻塞夹具同时争用安装和导入会话。跨空间同步验证先撤权或解绑后执行及审计失败整笔回滚，未用同一个夹具覆盖关系更新先后提交的所有组合。
