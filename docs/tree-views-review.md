# 阶段十树形视图与排期模式交付记录

## 第 0 步　现状与契约

`feature/views` 从授权交付提交 `969675da1699cf05e7db0856765be30df29a48f3` 开始。Ones 延续项目自有定义，项目和模板中的层级树分别跟随各自的定义版本。飞书项目的公开资料用于核对层级视图、快捷创建、甘特依赖和局部拖动的契约。 [飞书项目树形视图](https://www.feishu.cn/content/6bd19mpn) · [飞书项目父子关系](https://www.feishu.cn/content/hu5sma8o) · [飞书项目计划表甘特图](https://www.feishu.cn/content/grqk0qn6) · [阶段十计划](plan-codex-tree-views.md)

### 现有能力

| 范围 | 当前代码与行为 |
| --- | --- |
| 结构 | `Relation.Hierarchy` 约定来源为父、目标为子。`record_links_hierarchy_single_parent` 以租户、项目和目标限制同项目的全关系单父。`checkRecordHierarchyInsert` 在写事务校验环与子树移动后的最大 10 条层级边。定义发布校验已有链接，再变更层级标记。 |
| 当前读取 | `loadRecordHierarchySummaries` 为详情及列表投影可见父项及活动直属子项数。独立的任务从 `tasks.owner_id` 取归属，节点下的任务还可以由 `record_node_task_bindings` 定位。 |
| 汇总 | `calculateRecordRollups` 在读取事务内实时求值，`children` 走任务归属，普通关系走相应链接。逐跳选择活动且可读的工作项，每跳最多 10,000 个候选。 |
| 项目视图 | `normalizeView` 接受 `list`、`board` 和 `metrics`。普通查询为 `POST /open/v1/projects/{projectId}/records:query`，详情关联视图为 `POST /open/v1/projects/{projectId}/records/{recordId}/related-views/{viewId}:query`。两者已有授权上下文与作用域修订。 |
| 已有关联写入 | `CreateRecordInput.InitialLinks` 与现有链接命令共用单父、深度和环检查。连接已有父项时继续验证完整层级权限。管理员可点击父项快捷建子，普通成员的相同请求按现有授权返回。行内编辑、流转和换父使用已有命令。 |
| 排期 | `OverallSchedule` 把普通工作项整体排期指向类型定义的日期范围字段。任务的计划日期、节点日期、跨项目依赖及关键路径由 `record_plan_*` 提供。 |

### 层级树配置

层级树使用定义内稳定 `id`。每棵树配置名称、根工作项类型和连续的下级。关系层的来源及目标类型应准确匹配上下层，可连续使用自引用关系。任务层选择一个启用的任务类型，走该类型的 `tasks.owner_id`，且位于末层。这样各层的字段、过滤器、排序和列都有明确的类型。无行业默认层级树，每个项目最多配置 10 棵，每棵最多显示 10 层，根为第 1 层。运行时已有的 10 条关系边约束继续由写入管辖。

定义草稿、发布、模板和模板升级共用同一数据结构。类型停用、关系移除或改为普通关系时，定义校验返回引用该对象的树标识。模板升级沿用按 ID 的三方合并。保存视图引用树和要显示的深度，服务端记录该层级前缀的结构。移除显示层或替换同层的类型和关系会使原视图标记 `stale`，单纯给树改名或修改显示范围之外的层级可继续使用。新建视图或显式重新绑定时校验当前结构。 [定义模型](../backend/internal/store/project_definition_model.go) · [关系发布校验](../backend/internal/store/record_hierarchy_configuration.go)

树作为一级定义对象参与选择性导入和变更预览。复制时逐层重写类型及关系 ID，重复出现的关系仍保留其层级位置。三方合并按树 ID 比较，层级顺序作为同一配置属性处理。项目成员读取定义时，整棵树所依赖的类型及关系均须可读。 [定义组件](../backend/internal/store/project_definition_import_components.go) · [模板升级合并](../backend/internal/store/project_template_upgrade_merge.go) · [定义权限投影](../backend/internal/store/record_flow_projection.go)

### 上下文、分页与不可见的父项

先按授权选择活动工作项和可读的层级边，再评估树每层的过滤器与搜索词。`hideEmptyAncestors` 在展开范围内有下一层的行生效。下表里的命中后代仅经过可读的中间项。末层只用自己的过滤结果。

| 本层匹配 | 存在匹配后代 | `hideEmptyAncestors=false` | `hideEmptyAncestors=true` |
| --- | --- | --- | --- |
| 是 | 是 | 保留普通行 | 保留普通行 |
| 是 | 否 | 保留普通行 | 隐藏有下一层配置的空父行 |
| 否 | 是 | 保留上下文行 | 保留上下文行 |
| 否 | 否 | 隐藏 | 隐藏 |

`context` 只标记本层不匹配、为解释可读后代而保留的行。`childCount` 只统计可见且匹配下一层过滤条件的直属子项。`hasChildren` 表示当前投影视图还能展开，涵盖本身未匹配而有命中后代的直属上下文子项，因此 `childCount=0` 时仍可有可见的下一层。

根候选规则同时适用于父链未配置、父链不存在和父项不可读。若视图根类型也配置在某个下级，所有这种类型的根候选均须直接匹配根层过滤与搜索词。这个判断只取决于层级配置和当前行，因此可见子项在父项缺席的两个世界使用同一根候选规则。此类树的下级行仍适用上下文表；根类型只配置在顶层的树也可在顶层返回上下文行。根行省略父项标识，排序和游标由同一组可见的字段决定。可读后代与可读祖先之间若隔着不可读的节点，遍历在断点结束。可见的祖先、上下文标记和计数只从连续的可读路径计算。关联视图以已授权的当前工作项为锚，当前树的投影以该锚点开始。

入口沿用 `:query` 操作形式。根和每个父项独立分页，所有游标绑定调用者、有效配置和对应父项。首屏按根分页，可附带请求指定的下一层范围，批量最多返回 2,000 行，触及上限时返回明确的截断状态。层级列按对应类型的字段政策投影，分组仅在根层使用一个可读字段。 [现有父子投影](../backend/internal/store/record_hierarchy_summary.go) · [工作项查询](../backend/internal/store/record_query.go)

### 后代汇总的读取与公共口径

后代汇总沿启用的层级关系实时遍历，最长 10 条边。某条分支遇到不可读、删除或归档的工作项时停止。换父、关系改为普通关联、归档、删除、恢复和字段写入通过下次读取反映。一跳的 10,000 条上限按去重后的可见后代计算。多关系路径可以到达不同类型，求和字段须绑定到所有可能的终点类型。关系降级时，发布校验要求管理员在同一份定义里同步调整引用。

现有成员通知有按收件人计算公式的路径。公共快照、外发通知和公共度量按项目公共可读范围计算后代汇总。公共路径逐跳检查工作项可读性，并核对数字字段和普通关系中用到的选择字段。快照证据涵盖实际参与公式计算的中间项、终点和公式筛选候选，读取历史结果时复检授权。外发通知只计算模板显式引用且具备公共证据的后代公式。财务或人员等受限字段的消息占位符沿用现有处理。 [实时汇总](../backend/internal/store/record_rollups.go) · [公共度量证明](../backend/internal/store/metric_chart_public_query.go)

### 甘特条与现有写命令

甘特读取复用视图的授权工作项范围，再投影窗口内的可读条目。工作项整体排期只要求读取对应的 `date_range` 字段。状态流类型未配置整体日期时只有树行。节点和任务按计划权限与配置显示。时间窗口最多 366 个自然日，每页最多 2,000 行工作项及排期活动。日期仅有起点或终点时保留实际值。只有预计工时的活动按未排期处理。

节点是否要求排期随固定流程版本保存，供显示与筛选。节点日期及负责人先按当前授权投影，再参与筛选。默认展示窗口内的可读节点日期、里程碑和已保存的估算节点。显式筛选未排期时，可包含尚未填写排期的节点。依赖只连接本次投影中有可读日期的活动条。跨项目端点使用实际计划坐标，并按同一窗口和返回行预算读取。现有开始至完成的跨项目日期规则可投影为 `SF` 依赖线，仍由现有日期规则执行。关键路径用完整的可见计划计算，沿用原 `partial` 规则，随后按视图和时间窗口裁剪展示。

| 甘特动作 | 现有写命令与凭证 |
| --- | --- |
| 移动、拉伸或新增普通工作项整体日期条 | `PATCH /open/v1/projects/{projectId}/records/{recordId}`，携带该操作者的工作项 `revision`，在 `values[dateRangeFieldId]` 写入 `{startDate,endDate}`。沿用字段读写、工作项更新及应用范围校验。该条是工作项字段，当前计划求解器以节点和任务作为活动，字段修改走工作项历史。 |
| 移动、拉伸、新增计划节点或任务日期条 | 由 `GET /plan/schedule-scope` 发现完整授权范围和活动修订。提交 `POST /plan/schedule:preview`，使用 `change.rowId` 和 `change.schedule={startDate,dueDate,estimateMinutes}`，保留现有工时估分。节点带管理员计划修订，任务带活动记录修订。`POST /plan/schedule:apply` 提交预演参数及 `previewHash`，`POST /plan/schedule:undo` 使用返回的 `applicationId`。 |
| 移动涉及跨项目依赖的活动 | 用 `POST /open/v1/cross-project-plan-schedules:preview`、`:apply`、`:undo` 处理同一联合计划。执行人是当前租户管理员及所有相关项目直接管理员。应用身份经当前授权读取条目及依赖。 |
| 调整固定里程碑 | 在完整计划设置中修改截止日，后续联动通过已有排期命令的 `milestoneNodeId` 以该截止日为锚计算。固定锚点保持独立于普通节点的起止日期。 |

树形查询使用独立的保存视图入口，沿用 `records:query` 命名。详情树通过现有 `related-views/{viewId}:query` 路由和当前锚点授权。所有新增 HTTP 入口和实际执行的权限点都纳入已有登记表。 [入口登记](../backend/internal/api/authorization_http_routes.go) · [排期求解输入](../backend/internal/store/record_plan_schedule_engine.go) · [跨项目排期输入](../backend/internal/store/cross_project_plan_schedule.go)

## 第 1 步　层级树配置

| 步骤 | 分支 | 提交 | 验证树 |
| --- | --- | --- | --- |
| 1 | `feature/views` | `3f4ed9a9351ee45167ba44055763d5e4a5817575` | `ba870b395111c64efcc779bde377b495d808e7ee` |

隔离 PostgreSQL 的 Store 全量 828 项，含两项按需跳过，用时 1269.302 秒。API 332 项，用时 211.087 秒。其他包、`go vet`、Staticcheck `U1000`、两份独立空库的 179 张表和全部 71 个 PostgreSQL 函数体均通过。 完整回归记录（历史临时记录 `.tree-views-step-1-ba870b3951-711248e2.pending.log`）

| 关键用例 | 覆盖范围 |
| --- | --- |
| `TestProjectHierarchyTreesLifecycleOnPostgres` | 草稿、发布和版本历史，重复关系层，删除关系、改为普通关系或停用任务类型的诊断 |
| `TestProjectHierarchyTreesTemplateUpgradeOnPostgres` | 同一棵树的本地变更与模板升级冲突、未改配置的项目正常升级 |
| `TestProjectHierarchyTreeSelectiveTemplateImportOnPostgres` | 按依赖选择性导入，复制时重写树、类型和关系标识 |
| `TestProjectHierarchyTreesRequireAllRuntimeDependenciesVisibleOnPostgres` | 读取定义时按工作项类型和关系权限投影整棵树 |
| `TestBatchProjectTemplateUpgradeOnPostgres`、`TestRecordHierarchyPublicationOnPostgres` | 批量模板升级和既有父子关系发布回归 |

## 第 2 步　后代汇总

`descendants` 的 `relationIds` 是 1 至 150 个不同的层级关系标识，保存时按标识排序。读取在原事务内逐层批量推进，每一层先检查活动状态和当前读权限，再计算剩余的可见条数。一个关系前缀可产生不同的终点类型，模板导入会重写路径中的关系标识。数量、状态分类和精确数字求和沿用既有返回类型。直接读取超限返回 `rollup_traversal_limit`，使用该汇总的公式省略计算值。 [汇总定义](../backend/internal/store/project_rollup.go) · [运行时查询](../backend/internal/store/record_rollups.go)

项目公共度量支持使用后代公式作为已有查询的筛选条件。快照保存实际评估过的公开工作项、关系选择字段及求和字段证据。读取历史时重新验证证据的权限。外发通知只在模板明确引用时计算具备公共证据的后代公式。改父项和归档后的后续读取和新快照按当前结构计算。可公开的历史快照沿用保存时的值。 [快照校验](../backend/internal/store/metric_snapshot_public_proof.go) · [通知投影](../backend/internal/store/notification_channel_content.go)

隔离库的一万条可见后代夹具保留陈旧表统计，执行计划验证同一递归层对关系只取一次，记录查找使用 `records_pkey`。普通成员执行计划由逐父项扫描的 9.949 秒降到批量前沿的 306.464 毫秒，管理员在超限场景为 65.060 毫秒。这些是独立样本的 SQL 执行时间。相同夹具的详情调用中，公式读取耗时 66.066 毫秒，已有直接父子摘要耗时 16.787 秒。临时库将摘要的入边和子项查询都改为复合主键查找后，候选 SQL 执行耗时 60.370 毫秒，代码修改和回归纳入第 5 步。 前沿执行计划（历史临时记录 `.tree-views-step2-cap-frontier.pending.log`） · 详情 SQL 跟踪（历史临时记录 `.tree-views-step2-detail-trace.pending.log`） · 摘要查询初测（历史临时记录 `.tree-views-step2-summary-both-preview.pending.log`）

| 步骤 | 分支 | 提交 | 验证树 |
| --- | --- | --- | --- |
| 2 | `feature/views` | `dbcabb2b6b0fadfb16e8b285ec8d093443127735` | `43f8e7a20b6cb88cdb1725f75ef74351a82aa0f6` |

隔离 PostgreSQL 的 Store 专项 49.392 秒，Store 全量 840 项，含两项按需跳过，用时 1302.947 秒。API 332 项，用时 211.877 秒。其余包、`go vet`、Staticcheck `U1000`、两份独立空库的 179 张表和 71 个 PostgreSQL 函数体均通过。 回归记录（历史临时记录 `.tree-views-step-2-43f8e7a20b-959cd220.pending.log`）

| 关键用例 | 覆盖范围 |
| --- | --- |
| `TestDescendantsRollupsLiveAndPermissionScopedOnPostgres` | 多关系和多层、普通成员与应用的隐藏分支对照、数值修改、换父、归档、删除、恢复、关系降级与提升 |
| `TestDescendantsRollupsDeduplicateOverlappingPathsAtMaximumDepthOnPostgres` | 最深 10 条边、多个起点重叠时按可见记录去重 |
| `TestDescendantsRollupsCapOnlyCountsVisibleUniqueRecordsOnPostgres` | 恰好 10,000 条、隐藏项不占用额度、超限抑制公式 |
| `TestDescendantsMetricSnapshotProofsOnPostgres` | 项目公共视野、隐藏中间项、使候选落选的证据、历史快照撤权复检 |
| `TestNotificationChannelPublicDescendantsFormulasOnPostgres` | 真实通知准备流程在发送时重新检查字段和路径，现有受限值占位符 |
| `TestDescendantRollupTemplateImportRewritesRelationDependencies` | 模板的依赖选择和 `relationIds` 重写 |

## 第 3 步　树形视图

条件视图可选层级树、连续显示深度及各层筛选、排序和列。根层沿用现有视图条件，并可按可读单选字段分组。保存时记录所选层级前缀的结构摘要。替换层级类型、关系或移除所选层级会使视图标记 `stale`。管理员可明确重新绑定，同项目定义发布可保留原视图和模块引用。模板建项与导入使用目标项目的类型、关系和字段标识。 [视图设置](../backend/internal/store/project_tree_view.go) · [下层权限投影](../backend/internal/store/project_view_settings_projection.go)

`POST /open/v1/projects/{projectId}/views/{viewId}/records:query-tree` 负责根分页和按父项分页。按照配置的整个显示范围计算搜索和上下文，`expandDepth` 控制本次预取。返回最多 2,000 行，截断时保留当前父项的展开能力或续页标识。详情 `related-views/{viewId}:query` 依据表单配置可返回以当前工作项为锚的树。普通工作项查询遇到树形保存视图会返回 `tree_view_query_required`。 [树查询](../backend/internal/store/record_tree_query.go) · [详情树](../backend/internal/store/record_related_view_read.go)

| 资源与动作 | 入口与凭据 | 执行判断 | PostgreSQL 验证 |
| --- | --- | --- | --- |
| 保存视图 `project_view.query_tree` | 保存视图树查询，成员和带 `work_items:read` 的应用安装 | `authorizeRecordResourceRead`、`findProjectTreeView`、`recordQueryStatement` 和字段投影 | `TestAuthorizationProjectAndRelatedTreeHTTPNoninterferenceOnPostgres` |
| 工作项与关联视图读取 | 详情关联查询，成员和带 `work_items:read` 的应用安装 | `readCrossSpaceLinkAnchorAccess`、`findConfiguredDetailLinkView`、`queryRecordTree` | `TestAuthorizationProjectAndRelatedTreeHTTPNoninterferenceOnPostgres` |
| 工作项创建与 `work_item_link.write` | 已有创建请求的 `InitialLinks` | 当前关系授权、单父约束、层级深度和环检查 | `TestRecordHierarchyLinkWritesOnPostgres` |

2,050 个直属子项的临时夹具验证了 2,000 行返回限制和同父项续页。初次执行因根候选入边查询超过 150 秒取消。入边和候选工作项改用租户、项目和资源的复合键读取后，同一专项连造数和校验共 2.83 秒。 批量专项记录（历史临时记录 `.tree-views-step3-core-keyed.pending.log`）

暂存树 `f1d3238d1a3e2b236fb95c6ad9db90ba714a2c91` 的隔离库专项已通过。Store 覆盖层级上下文与分页、2,000 行限额、项目定义失效、受限视图设置、带初始关系的创建事务和含详情树的类型复用，共 15.064 秒。API 在同一成员和真实应用安装下分别引入隐藏父项、隐藏子项和隐藏字段更新，逐字核对返回，还验证应用撤权及详情树续页，共 3.379 秒。全量门禁见同一份记录。 暂存树回归记录（历史临时记录 `.tree-views-step-3-f1d3238d1a-4d6ceb48.pending.log`）

| 步骤 | 分支 | 提交 | 验证树 |
| --- | --- | --- | --- |
| 3 | `feature/views` | `03987f1c7946c5f0fb01cece7d7fba81275a85fb` | `f1d3238d1a3e2b236fb95c6ad9db90ba714a2c91` |

Store 全量 847 项，含两项按需跳过，用时 1330.979 秒。API 335 项，用时 227.479 秒。基准包 8 项，用时 33.118 秒。其他包、`go vet`、Staticcheck `U1000`、两个空库基线的 179 张表和 71 个 PostgreSQL 函数体均通过。 完整回归记录（历史临时记录 `.tree-views-step-3-f1d3238d1a-4d6ceb48.pending.log`）

| 关键用例 | 覆盖范围 |
| --- | --- |
| `TestProjectTreeContextAndSiblingPaginationOnPostgres`、`TestProjectTreeBatchExpansionIsBoundedOnPostgres` | 上下文、逐层过滤、公式筛选与排序、分组、按父项翻页和批量行数限制 |
| `TestProjectTreeViewSelectedPrefixStalesWithoutRewritingOnPostgres`、`TestScopedProjectTreeViewEditsPreserveProtectedLayerSettingsOnPostgres` | 绑定失效与重绑、共同编辑保全受限视图配置 |
| `TestWorkItemTypeReuseRewritesDetailTreeDependencyOnPostgres` | 源版本绑定了详情表单时，目标复用重写树、表单和关系标识 |
| `TestAuthorizationProjectAndRelatedTreeHTTPNoninterferenceOnPostgres` | 成员和应用的隐藏父子与字段更新对照、应用撤权、详情树分页和公开修订 |

## 第 4 步　排期模式

保存的列表和树形视图可启用排期设置。列表和树根可配置排期列，树的下级按层配置。省略列采用通用字段投影，显式空数组只保留系统行数据。排期设置与普通列各自保存。可见范围内的协作者可调整展示列，受限列及管理员专属筛选保留在原设置中。模板携带可移植排期设置，复制时按目标字段重写。项目成员的负责人筛选只在项目视图中设置。 [排期设置](../backend/internal/store/project_view_schedule_settings.go) · [权限投影](../backend/internal/store/project_view_settings_projection.go)

节点名称筛选使用不区分大小写的子串匹配。每个筛选维度同时生效，状态和负责人各允许匹配其中任意一个值。任务开关控制排期活动条。工作项树中显式配置的任务层仍按该层条件和权限返回。

`POST /open/v1/projects/{projectId}/views/{viewId}/records:query-schedule` 使用客户端提供的日期窗口，游标绑定窗口、读者和保存视图。一个工作项整体日期条叠在该工作项行上，节点、任务和对端活动各占一行。每页最多 2,000 个展示行，超过上限返回 `truncated`。整体日期条的写入可使用其公开 `revision`。计划活动的 `planRootId` 和 `activityId` 提供读坐标。拖动前通过写操作的 `schedule-scope` 获取完整授权范围及活动修订。可见任务的上级链在权限断点结束，读坐标对应最高可读祖先。 [端点与分页](../backend/internal/store/record_schedule_view.go) · [批量授权投影](../backend/internal/store/record_schedule_data.go) · [OpenAPI](../backend/api/openapi.yaml)

关键路径使用未按甘特窗口裁剪的可读活动。可读计划的不完整标记沿用原规则。跨项目对端的节点和任务仍检查各自的项目、工作项、任务祖先和节点权限。窗口与节点筛选决定最终展示，两端必须同时出现在返回的活动条中才生成线。开始至完成的跨项目日期规则以 `start_to_finish` 供界面绘制，关键路径继续使用已有计划依赖。 [跨项目边与关键路径](../backend/internal/store/record_schedule_dependencies.go)

| 资源与动作 | 入口与凭据 | 执行判断 | PostgreSQL 验证 |
| --- | --- | --- | --- |
| 保存视图 `project_view.query_schedule` | 排期查询，成员和带 `work_items:read` 的应用安装 | `authorizeRecordResourceRead`、保存视图受众、`recordFieldReadableSQL`、`projectRecordPlanNodeDateAccess` | `TestAuthorizationGanttHiddenDatesDependenciesAndPeersHTTPOnPostgres`、`TestProjectScheduleQueriesUseDisplayColumnsAndAuthorizedNodeFiltersOnPostgres` |
| 计划端点读取 | 同一排期查询，遵循源和目标项目范围 | `recordVisibilityInLifecycleSQL`、`crossProjectPlanEndpointReader.visible`、可读任务祖先投影 | `TestAuthorizationGanttHiddenDatesDependenciesAndPeersHTTPOnPostgres`、`TestProjectScheduleTaskWithHiddenOwnerUsesVisiblePlanCoordinatesOnPostgres` |
| 工作项整体日期与计划活动写入 | 已有工作项 PATCH、计划 `schedule-scope` 和预演、应用、撤销命令 | 现有字段写入授权、当前活动作用域修订、管理员计划修订、项目锁 | `TestProjectViewScheduleDragCommandsHTTPOnPostgres` |
| `project_view.edit` 和模板设置 | 已有保存视图设置和模板创建入口 | `prepareScheduleUpdate`、`validateSubmittedScheduleColumns`、模板字段映射 | `TestProjectScheduleViewScopedSettingsPreserveHiddenColumnsOnPostgres`、`TestProjectScheduleViewTemplateRoundTripOnPostgres` |

| 步骤 | 分支 | 提交 | 验证树 |
| --- | --- | --- | --- |
| 4 | `feature/views` | `b28b0333ea22b5200c8038514cea805ea8ebc2dc` | `a23baae7fe22b454a8fc3afbaea5dc70d9f08c77` |

Store 专项 12.966 秒，API 专项 10.318 秒，覆盖隐藏祖先、跨项目 SF 和对端节点筛选。Store 全量 853 项，含两项按需跳过，用时 1363.588 秒。API 339 项，用时 227.021 秒。基准包 8 项，用时 31.044 秒。其他包、`go vet`、Staticcheck `U1000`、两份空库基线的 179 张表和全部 71 个 PostgreSQL 函数体均通过。 排期全量回归（历史临时记录 `.tree-views-step-4-a23baae7fe-1f8c6a8b.pending.log`）

## 第 5 步　性能与接口契约

M 档沿用阶段四的 20 个空间、200 个项目、20 万工作项及最大项目 5 万工作项。最大项目内补充层级关系和计划节点日期作为验收数据。树形首屏读取 50 个根和两层共 950 行。宽根有 80 个可见子项，第一页返回 50 行及续页标识。排期窗口读取相同的 950 条工作项行和 900 条节点条。管理员、受限成员和应用使用真实权限主体，逐样本校验页大小和节点条。子项查询的执行计划在计时后从实际 SQL 和参数取得。 [夹具](../backend/internal/bench/tree_fixture.go) · [基准场景](../backend/internal/bench/tree_read_bench.go)

直接父子摘要按复合键取当前工作项、父项和活动直属子项，继续用原有可见性规则。复用的索引包括 `record_links_hierarchy_single_parent` 和 `records_pkey`。隔离库专项覆盖管理员、普通成员及应用的详情和列表，以及 10,000 条的宽层级夹具，Store 共 19.565 秒。小型库基准和重复造数核对共 23.248 秒。 层级摘要专项（历史临时记录 `.tree-views-step5-summary-targeted.pending.log`） · 基准夹具专项（历史临时记录 `.tree-views-step5-tiny-bench.pending.log`）

OpenAPI 对齐单层树定义、有效父项层级、根排序选项、游标绑定和详情的列表、树两种返回形式。指标图表若引用树形视图，查询时返回不可用，图表元数据与回收操作继续可用。树本身通过树查询或排期查询执行。 [接口契约](../backend/api/openapi.yaml) · [视图指标校验](../backend/internal/store/project_view_metrics.go)

首轮基准使用暂存树 `7270b374133473e8062b390d7647350db1bc3429`。树形首屏与子项展开的六组数据达标。排期 p95 按管理员、受限成员、应用顺序为 504.23、497.95、466.59 毫秒。管理员的节点数据查询执行计划用时 106.363 毫秒，其中 71.179 毫秒用于编译 186 个 JIT 函数。排期查询在确认访问权限后，沿用已有在线查询的事务级 `SET LOCAL jit = off`，并用相同种子、数据和采样规则复测。 首轮报告与 SQL 计划（历史临时记录 `.tree-views-bench-m-7270b37413-baseline.pending.md`） · [排期读取事务](../backend/internal/store/record_schedule_view.go)

第二轮排期 p95 为 473.29、516.00、532.09 毫秒。900 条子项的投影在取工作流版本标记时重复查询当前项目的定义版本，共执行 1,800 次子查询。新投影每批取一次发布定义，再按各行固定流程版本比较。排期页先批量查找可读直属任务，其余计划直接使用已加载的根记录。新增的隐藏子任务对照验证两条路径的返回一致。流程版本专项覆盖纯模块更新、部分流程发布和旧流程下线。 第二轮报告与 SQL 计划（历史临时记录 `.tree-views-bench-m-cb6e3509cc-acceptance.pending.md`） · [批量流程版本](../backend/internal/store/record_query_sql.go) · [任务计划批量读取](../backend/internal/store/record_schedule_data.go) · 最终专项（历史临时记录 `.tree-views-step5-final-targeted.pending.log`）

第三轮以同一种子在 PostgreSQL 17.7 上实测暂存树 `a5845b269519fa641f34bebf9cab3fc47f7f62dc`。三轮数据校验和一致。性能计时覆盖 Store 查询，HTTP 端到端单独验收。三种身份的树首屏和子项展开各采 55 次。排期按管理员、受限成员、应用分别采 27、25、26 次，所有样本成功。报告内的 `gitCommit` 记录开始计时时的分支头 `b28b033`，运行器记录的暂存树标识了实际编译代码。 第三轮报告与原始计划（历史临时记录 `.tree-views-bench-m-a5845b2695-final.pending.md`） · 结构化结果（历史临时记录 `.tree-views-bench-m-a5845b2695-final.pending.json`）

| M 档场景 | 实际行数 | p95 目标 | 管理员 p95 | 受限成员 p95 | 应用 p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 首屏 50 个根，展开两层 | 950 | 300 ms | 127.52 ms | 132.63 ms | 105.60 ms |
| 展开单个父项的第一页 | 50 | 150 ms | 23.88 ms | 37.76 ms | 37.35 ms |
| 排期窗口，包含 900 个节点条 | 1,850 | 500 ms | 338.93 ms | 352.27 ms | 336.80 ms |

九份实际子项 SQL 计划均通过 `record_links_by_source_anchor` 按租户、项目及来源工作项查关系，并使用 `records_pkey` 取对应子项。树首屏的展开 SQL 执行 6.739 至 8.638 毫秒，子项单页 0.572 至 1.133 毫秒，排期中的树层展开 6.059 至 8.864 毫秒。 子项执行计划（历史临时记录 `.tree-views-bench-m-a5845b2695-final.pending.md`）

| 步骤 | 分支 | 提交 | 验证树 |
| --- | --- | --- | --- |
| 5 | `feature/views` | `984c7684f4c28fe1a533a0853a45681dc07f2173` | `a5845b269519fa641f34bebf9cab3fc47f7f62dc` |

Store 专项 26.687 秒，API 专项 13.883 秒。Store 全量 854 项，含两项按需跳过，用时 1365.553 秒。API 339 项，用时 228.054 秒。基准包 8 项，用时 35.026 秒。其他包、`go vet`、Staticcheck `U1000`、两份空库基线的 179 张表和 71 个 PostgreSQL 函数体通过。 第 5 步全量回归（历史临时记录 `.tree-views-step-5-a5845b2695-3b2466fe.pending.log`）

| 关键用例 | 覆盖范围 |
| --- | --- |
| `TestSeedDatabaseDeterminismAndVerificationOnPostgres`、`TestRunReadBenchEndToEndOnPostgres` | 新增三项基准、小库数据可重复性、三种身份的有效数据与真实 SQL 计划 |
| `TestRecordHierarchyReadVisibilityOnPostgres`、`TestDescendantsRollupsCapOnlyCountsVisibleUniqueRecordsOnPostgres` | 按行权限读取父子摘要、大量直属关系与聚合上限 |
| `TestRecordWorkflowVersionOnPostgres`、`TestProjectScheduleTaskWithHiddenOwnerUsesVisiblePlanCoordinatesOnPostgres` | 工作流版本投影、隐藏子任务、隐藏祖先、不同读取路径的相同输出 |
| `TestProjectTreeMetricChartsBecomeUnavailableOnPostgres` | 树型来源的图表查询、快照、看板、回收与恢复 |
| `TestAuthorizationProjectAndRelatedTreeHTTPNoninterferenceOnPostgres`、`TestAuthorizationGanttHiddenDatesDependenciesAndPeersHTTPOnPostgres` | 跨身份分页标识、详情树、隐藏字段与依赖、SF 依赖及对端权限 |

## 最终交付验证

`feature/views` 在本地最新 `master` `cd950998b53ea4c651529c3e90f7ef9c95f65139` 上完成交付前复验。最终提交 `984c7684f4c28fe1a533a0853a45681dc07f2173`，验证树 `a5845b269519fa641f34bebf9cab3fc47f7f62dc`，与 M 档最终验证使用的源码树一致。授权基座分支的交付提交为 `969675da1699cf05e7db0856765be30df29a48f3`。 [授权交付记录](authorization-review.md)

独立 PostgreSQL 的 Store 全量 854 项，含两项按需跳过，用时 1351.893 秒。API 339 项，用时 229.565 秒。基准包 8 项，用时 30.342 秒。其余包、`go vet`、Staticcheck `U1000`、两份空库基线的 179 张表及全部 71 个 PostgreSQL 函数体通过。授权读取专项在固定夹具上的详情、列表、计划和跨项目读取分别使用 6、6、14、9 条数据查询。 最终提交全量回归（历史临时记录 `.tree-views-final-984c7684f4-3c483c8a.pending.log`）

## 验收边界

树形视图的数据源是单个项目及该项目选定的层级树。跨项目的甘特数据以获授权的依赖对端活动返回。单个计划的关键路径沿用 500 条可见任务后代的上限，超出时按当前计划读取规则标记 `partial`。M 档采样覆盖上述三项指定读取场景，工作项和节点日期使用同一确定性夹具。
