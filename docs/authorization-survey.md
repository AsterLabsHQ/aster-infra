# 阶段八「授权基座」调研与设计评审

**建议立项，调整草案的实施顺序。** 最先值得合并的三件事是：建立现状权限矩阵和不干扰测试，单独修正已经能观察到隐藏数据的响应，再收拢现有授权规则。工作项详情已经使用列表的行可见性谓词，重写这里收益有限。真正需要统一的是字段投影、操作策略、跨资源授权，以及写事务中对授权事实的复核。

本次核对基于 `master 8aa0b4f02a07505ed444813c1cc110a0e8140f24`。我阅读了两份指定文档，逐组追踪了 API、store、基线 SQL 和相关测试，并把完整草案及核验事实交给 Claude 做了独立评审。我们一致建议前移测试、保留事务内写授权、在核心签发委托凭据、把节点和评审要素登记为独立资源。下文标出了我对组缓存和能力谓词的进一步限定。全程只读，工作树干净，无提交。结论来自静态核对，未运行 PostgreSQL 回归或性能基准，规模与性能判断均为估算。[Claude 的设计草案](D:/workspace/Bubble/ones/docs/authorization-foundation.md) · [架构评审第 3.5 节](D:/workspace/Bubble/ones/docs/architecture-review.md)

## 一、会影响设计的事实修正

| 草案描述 | `8aa0b4f` 的实际行为 | 对阶段八的影响 |
|---|---|---|
| 单对象用 Go 判读，列表用 SQL | `records.go:Record` → `recordAccess.requireVisible` → `checkRecordVisibilityForDeletion` 已调用 `recordVisibilityForDeletionSQL`。列表的 `recordVisibilitySQL` 也到同一实现。普通详情随后由 `store.go:findRecord/lookupRecord` 排除归档项。`recordActionAccess` 负责操作策略。 | 保留行谓词。优先消除重复查询、统一字段与操作语义。把正常、归档、回收站作为明确的生命周期参数。 |
| 有效权限组已经预先算好 | `0001_baseline.sql` 的 `tenant_permission_group_effective_members` 是普通 `CREATE VIEW`，将直接成员与经部门祖先关系展开的成员 `UNION`。使用处还检查组启用、成员启用及 `permission_group_space_allows`。 | 性能基线须包含部门展开。读事务可以缓存有效组，依赖组权限的写入仍须锁定并复核。 |
| 项目角色有 `observer`；11 个操作均可使用所有选择器 | 实际是 `admin/editor/viewer`。`validateWorkItemActionPolicy` 禁止为 create 配 creator、assignees、role；transition、archive、restore、delete、recover、团队工时和团队负荷不接受 `Applications`。不同操作的空策略默认值也不同。 | 目录须登记每项操作的可用选择器、默认值、外层项目角色和输入限制。 |
| 项目公共可读要求类型的受众规则数组为空 | 六个客户事件 SQL 函数实际使用 `project_record_audience_allows(..., NULL)`。仅当规则**匹配当前行**才要求受众身份。类型有规则，但该行没有命中限制时，仍可能公开。渠道和度量也使用这种逐行语义。 | 公共规则必须接受实际记录。只取无规则类型会误删合法结果。 |
| 应用只能读“无任何限制的类型和字段”，尚未覆盖度量 | 应用没有成员权限组及工作项成员业务角色，但可读未命中限制的行、只限制写的字段，也能用 `work_items:read` 读多种图表、快照、CSV。安装时同意部分 scope、换令牌时再缩小范围都已实现。 | 区分资源是否开放、是否有独立 scope、这次安装能否读到具体对象。 |
| 七个标记多数绑定事务，且都是特权 | 只有 `automation`、`metricDigest`、`crossSpaceSync` 的结构显式保存 `*sql.Tx`。另有内部重算命令、因果提示和审计来源。`Principal` 还单独带 `automationCause`。 | 不宜做七个同构、可授予的 capability。 |
| 第 1 至 7 步都可以保持对外行为，同时全面满足不干扰 | 计划表 `ElementsHidden`、草稿 `ChangesUnavailable`、全景编辑者的 `UnavailableSources` 都有实际数据依赖。现有测试还明确要求其中几种响应。 | 等价重构和安全契约修正要分 PR。否则“旧测试全绿”和“隐藏数据不可观察”会给出相反验收结果。 |

主要证据见 [工作项读取与字段策略](D:/workspace/Bubble/ones/backend/internal/store/record_access.go)、[操作策略校验](D:/workspace/Bubble/ones/backend/internal/store/work_item_action_policy.go)、[受众 SQL](D:/workspace/Bubble/ones/backend/internal/store/migrations/0001_baseline.sql:875)、[有效组视图](D:/workspace/Bubble/ones/backend/internal/store/migrations/0001_baseline.sql:3773)。

## 二、授权判断点测绘

下表按**授权决策**分组。同一决策的 HTTP 包装、SQL 拼装和 store 调用合并列出。未特别注明的 Go 文件均位于 `internal/store`，SQL 函数均在 `internal/store/migrations/0001_baseline.sql`。这里区分三件事：谁能进入容器、能看见哪些对象或字段、对这些对象能执行哪些命令。

### 2.1 主体、管理范围和配置

| 资源 | 文件、函数及现行规则 | 单对象、列表与写入 |
|---|---|---|
| HTTP 身份与凭据 | `internal/api/server.go:authenticate/authorize/authorizedForSession/authorizedForMemberOrApplication`。成员 session、成员 bearer、安装 bearer 分开解析。cookie 写请求检查 CSRF，部分凭据操作只接受 session。健康检查、OpenAPI、登录回调、换令牌各有独立入口。 | HTTP 检查主体和凭据类别。对象授权在 store。直接调用 store、worker、重放不会经过路由中间件。 |
| 平台、租户、成员、组织 | `platform_holiday_calendar.go:requirePlatformAdmin` 控制平台日历维护；成员可读日历。`application_management.go:requireApplicationTenantAdmin[Write]` 被目录、组、应用等租户管理操作共用。`tenant_directory.go:TenantMembers/TenantMember/SetTenantMemberActive`、`organization_directory.go:OrganizationDirectory/ReplaceOrganizationDirectory` 管目录和停用。`member_access_tokens.go:authorizeMemberAccessTokens` 区分本人、管理他人及签发条件。 | 管理列表和详情多共用前置门禁；个人资料、凭据、日历读写各有不同权限。平台、租户管理员身份不自动赋予项目内容读权。 |
| 空间 | `spaces.go:spaceAccess/requireSpaceAdmin/Spaces/CreateSpace` 使用有效空间成员视图，考虑直接成员与部门授权。活跃租户成员可创建空间并成为管理员。`requireSpaceAdminPair` 按稳定顺序取得两端空间锁。 | 列表和详情共享 `space_effective_members`，查询分写。写路径等锁后用新语句重读有效角色。 |
| 空间申请与审批 | `space_access_policy.go:isActiveSpaceAccessApprover`、`space_access_requests.go:SubmitSpaceAccessRequest/DecideSpaceAccessRequest/requireSpaceAccessRequestReviewer`、`space_access_request_query.go:SpaceAccessRequests`、`space_access_request_detail.go:SpaceAccessRequestDetail`。申请人自己的记录、审批队列、管理历史分别授权。申请人失去普通空间访问后仍有查看本人申请的路径。 | 详情以申请人或当前有效审批人过滤；列表按 `mine/review` 及历史范围取数；决定申请还须锁范围、核申请状态和版本。 |
| 权限组、部门、业务线、计划团队 | `tenant_permission_groups.go` 管租户组，`space_user_groups.go:requireSpaceUserGroupWrite`、`space_department_grants.go:ReplaceSpaceDepartmentGrants` 管空间组和部门授权。`permission_group_usage.go:SpacePermissionGroupUsage` 连同历史引用投影限制可查范围。`business_line_node_grants.go:ReplaceSpaceBusinessLineNodeGrants/resolveBusinessLineNodeGrant` 分开管理授权和执行授权。`planning_teams.go:PlanningTeams/PlanningTeam` 区分空间用户可见摘要和租户管理详情。 | 组配置权限、查询组引用权限、成为有效组成员是三项决策。计划团队的列表和详情有意不等价。 |
| 项目、成员、工作区、模块 | `store.go:Projects/projectRoleAccess/projectAccessWithRole/Workspace` 检查活跃项目和空间、当前项目成员、未停用的租户成员；普通项目写排除 viewer。`membership.go:SetProjectMember/RemoveProjectMember` 管角色、最后管理员和移除后的关联清理。`modules.go:visibleProjectModules/filterModuleVisibility`、`record_schema.go:projectRecordSchema` 另按类型、模块组、字段及默认视图投影。 | 列表 SQL 和单项目 SQL 分写。工作区、schema、表单、单记录是不同投影。例如缺少具体记录时，schema 不能据业务角色推断某字段可读。 |
| 项目配置、模板、流程升级、类型复用 | `configuration.go:requireConfigAdmin` 要求**直接项目管理员**；`manageProjectConfiguration` 接受直接项目管理员或归属空间的有效管理员，返回真实项目角色。`project_definition.go:SaveProjectDefinitionDraft/PublishProjectDefinitionDraft`、`record_workflow_migration.go:prepareRecordWorkflowMigration`、`project_workflow_upgrade_jobs.go:processProjectWorkflowUpgrade` 分别处理配置、迁移与执行时复核。`project_template_lifecycle.go:captureProjectTemplate/PublishTemplateDraft`、`project_template_upgrade.go:ApplyTemplateUpgrade`、`work_item_type_reuse_source.go:loadWorkItemTypeReuseSource` 还查来源和目标。 | 能发布配置的空间管理员不会因此得到项目工作项的 admin 绕过。模板目录、草稿、发布、导入、跨空间批准、目标项目应用需要不同操作。后台升级按保存的成员重新鉴权。 |
| 管理审计、解释 | `project_configuration_audit.go:ProjectConfigurationAudit/ProjectConfigurationAuditEvent` 要求直接项目管理员；`space_audit.go:SpaceAudit/SpaceAuditEvent` 要求空间管理员。两个 `*_audit_projection.go` 对事件详情做白名单投影。`project_permission_preview.go:PreviewProjectPermissions` 为直接项目管理员解释指定成员，可涉及模块、类型、记录、字段和操作。 | 列表和详情共管理门禁并限制资源范围。普通记录历史另有字段和关联脱敏。不能把能看自己工作记录的权限上提成读原始审计表。 |
| 容器回收站 | `project_recycle_bin.go:ProjectLifecycle/ProjectRecycleBin` 共用 `projectLifecycleQuery`，要求直接项目管理员或归属空间管理员且空间仍有效。`space_recycle_bin.go:SpaceLifecycle/SpaceRecycleBin` 共用 `spaceLifecycleQuery`，允许租户或有效空间管理员。`project_template_recycle_bin.go:TemplateRecycleBin`、项目视图、全景、看板及图表的 `*_recycle_bin.go` 按各自宿主的管理权处理。 | 删除对象无法通过普通活跃容器查询，须用保留的成员关系和**当前**恢复权。回收、恢复、归档、解归档是不同操作。 |

### 2.2 工作项、字段和协作资源

| 资源 | 文件、函数及现行规则 | 单对象、列表与写入 |
|---|---|---|
| 工作项行读取 | `record_access.go:recordVisibilityAnyDeletionSQL/recordVisibilityForDeletionSQL` 组合项目 admin、类型读组、参与人可见性和逐行受众。SQL `project_record_is_participant` 查创建人、执行人、工作项业务角色。`project_record_audience_path_allows_with_candidate` 还处理匹配属性、组、主管链、关联记录参与者、递归与防环。节点负责人或关注者本身不构成这里的 participant。 | `records.go:Record`、`record_query.go:QueryRecords`、`my_work.go:MyWork` 和许多子查询已有同源行谓词。项目资格、活跃/归档条件和返回投影仍由各入口提供。 |
| 创建、修改、批量、流转 | `record_action_access.go:loadCreatableRecordType/loadCurrentRecordActionAccess/allowsActionWithGroups` 用**当前类型策略**、项目角色、创建人、执行人、工作项角色、有效组或应用开关。`records.go:prepareRecordCreation/updateRecordInTransaction` 根据实际 patch 叠加 update、batchUpdate、transition；`record_flow.go:authorizeRecordTransition/validateRecordRoleAssignments` 检查固定流程边、允许角色和角色分配权限。 | Go 为主，部分候选已有 SQL。创建没有现成记录；批量预演、正式应用和幂等重放有额外判断。`record_batch_update.go:checkProspectiveRecordAudience` 检查拟议状态，`record_visibility_audience.go:requireRecordAudienceAfterWrite` 检查实际写后受众。 |
| 归档、删除、恢复 | `record_lifecycle.go:ArchivedRecords/requireLifecycleAction` 管归档和解归档；`record_recycle_access.go:requireRecordRecyclePolicy/requireRecordRecycleAction/authorizeRecordRecycleReplay` 管删除及 recover。非 admin 须满足编辑者入口、显式策略及该行选择器；批量另查 batchUpdate。 | `record_recycle_bin.go:RecordRecycleBin` 用 `recordRecoveryGrantSQL` 在分页前筛选，命令走 Go，并可把恢复拒绝映射为不可见。这里确有 SQL/Go 双实现。 |
| 字段、表单、公式、附件 | `record_access.go:allowsField/allowsFieldWrite/fieldPolicies/checkPinnedFieldWrites/projectFieldForm`。读为 admin、无限制、角色或有效组命中；写需同时拥有读和写。当前字段优先，解绑后保留值依历史最近发布策略，固定表单另叠加当时策略。`record_formula_projection.go:projectFormulaFields/projectFormulaRows`、`record_rollups.go:buildRecordRollupPath` 还检查操作数、关系路径和目标项。`record_attachment_store.go:UploadWorkItemAttachment/DownloadWorkItemAttachment` 分别管项目写入的临时件和已挂载文件读取。 | 列表投影、搜索、筛选用 `record_query_sql.go:recordFieldReadableSQL/projectedValues`；详情、表单、历史部分用 Go。列表只选当前字段目录，详情可返回合法的历史保留字段。附件下载已经在**一条 SQL** 中联合记录、实际挂载、字段和未归档条件。 |
| 搜索、导出和跨项目查询 | `record_query_sql.go:addSearch/addViewSearch` 区分标题搜索与视图的可读字段搜索；`record_query_filter.go:buildRecordQueryFilter`、公式查询也限制可用字段。`cross_project_record_access.go:authorizeCrossProjectRecordSources` 按项目解析权限。`record_export.go:ExportRecords/readRecordExportPage/writePage` 在行可见与字段投影之外再判 `allowsExport`。 | 查询在分页前过滤；导出有显式 ID、`OmitUnavailable`、顺序和上限等契约。此提交可核验这些搜索入口。阶段七若另引入统一搜索、索引、补全或 facet，应在合并后的代码上补测绘。 |
| 本地关系、层级、关联视图 | `links.go:validateLinkDefinition/requireLinkEndpoints` 查关系定义和端点；`record_link_query.go:parameterizedRecordLinkReadFrom`、`record_link_candidates.go:ListRecordLinkCandidates` 查两端、候选、关系条件。`record_access.go:projectRecordReferences` 批量投影父项和前置项。`record_related_view_settings.go:recordRelatedViewSettingsEditAllowed` 另查配置的协作者、创建人或当前有效业务角色。 | 列表以 JOIN/EXISTS 筛边及对端，详情和命令组合检查。能看一条边、能挂载、能替换全部关联、能编辑视图设置，四项权限不同。 |
| 跨空间关系、跨项目依赖 | `cross_space_relations.go:CreateCrossSpaceRelation/transitionCrossSpaceRelation` 区分源侧提出、目标侧接受及撤销，核相应空间和项目管理员。`cross_space_record_link_query.go:readCrossSpaceLinkAnchorAccess/crossSpaceAccessibleProjects`、`cross_space_record_links.go:requireCrossSpaceCandidateScopes`、`cross_space_candidate_paths.go` 查两端及可读中介。`cross_project_plan_dependency_query.go:requireCrossProjectPlanEndpoint`、`record_plan_schedule_scope.go:maskScheduleScopeDiscoveryPeer` 屏蔽无权远端。 | 定义授权、两侧同步 grant、读取具体边、写具体边分别判断。列表要在排序和分页前过滤整条路径；写入须在同一事务复核实际端点、关系状态和方向。 |
| 评论、提及、关注、个人工作 | `record_comments.go:readRecordComments` 给单条及列表共用父项门禁。`record_comment_writes.go:writeRecordComment/changeRecordComment` 要成员、有项目写资格、父项可见且未归档；作者可改删，项目管理员可删他人评论。提及目标还要能读父项。`record_followers.go:SetRecordFollower/requireRecordFollowerTarget` 允许 viewer 关注自己，仅项目管理员可替他人操作，按**目标成员**权限复核。 | 评论写有独立门禁，不应改成要求工作项 `Update`。`RecordFollowers/FollowedRecords`、`MyWork` 用 SQL 过滤当前可见对象。外部应用没有评论、关注或个人工作入口。 |
| 工时、团队负荷 | `work_time_entries.go:authorizeWorkTimeEntryWrite/requireWorkTimeTracking/findOwnWorkTimeEntry` 校验父项、工时设置、相应节点和条目归属。`work_time_summary.go:requireTeamWorkTime` 与 `record_action_access.go:allowsTeamWorkload` 要求显式成员读策略，未配置时项目管理员也不能取得该项汇总。 | 自己的明细、团队汇总、负荷度量分别投影。`panorama_metric_subtask_workload.go:panoramaExpandedTeamWorkloadAllowedSQL` 已用 SQL 限候选，Go 还复核同一策略。 |
| 工作项历史、幂等回执 | `record_history.go:RecordHistory/recordHistoryPinnedHiddenFields/projectRecordHistoryEntry` 查父项、相关端点、当前和历史字段权限，私有关注活动另处理。`records.go:projectRecordReplay` 按当前角色及可见性投影旧回执。 | 历史列表先筛可显示事件，再对条目脱敏；幂等命中仍需重新授权。历史上能读和现在仍能读是两项事实。 |

### 2.3 节点、计划、交付物和评审

| 资源 | 文件、函数及现行规则 | 单对象、列表与写入 |
|---|---|---|
| 节点、投票、代办、指派 | `record_node_runtime.go:projectNodeFlowForAccess/prepareRecordNodeAction`、`record_node_capabilities.go:projectRecordNodeCapabilities` 查父项、项目写资格、transition、当前 attempt、自动/手动模式、负责人及投票条件；批量还有 batchUpdate。`business_line_node_grants.go:resolveBusinessLineNodeGrant` 查活跃业务线、祖先授权及继承；普通业务线管理员和 super_admin 的受限节点代办范围不同。`record_node_personal_plan.go:canReadRecordManualNode`、`record_node_assignees.go:canManageRestrictedRecordNode` 分开看和管理。 | 返回 `Can…` 的投影与执行时的锁后复核是两条路径。`restricted` 影响特定动作和内容；计划仍可能展示节点骨架，不能把整节点统一删掉。 |
| 节点任务、个人计划、任务模板 | `record_node_tasks.go:validateRecordTaskOwnerNode`、`record_node_personal_plan.go:loadRecordNodePersonalPlanScope` 区分看节点、挂任务、改模式、改自己的分配。`task_templates.go:filterVisibleTaskTemplates/TaskTemplateCatalog/applyTaskTemplateInTransaction` 对父子类型、字段、选择条件、目标节点和生成项分别判权。 | 模板存在不意味着该主体可应用。预演、回放、正式生成要校验当前父项和子项条件。外部应用能调用部分端点，但不能用受限节点或成员专属配置取得额外权限。 |
| 正式计划、排程、基线 | `record_plan.go:RecordPlanWithOptions/selectRecordPlanRows` 从可见根沿可见子项递归；`projectRecordPlanNodeDateAccess/projectRecordPlanTaskEditAccess` 分别判节点日期和子任务编辑。`record_plan_draft_permissions.go:requireRecordSchedulePublication` 还检查祖先发布权。`record_plan_baselines.go:canEditRecordPlanBaseline/projectStoredPlanBaselineRows` 将基线管理与按当前权限读取历史行分开。 | 计划是一棵经过授权的树，隐藏父项会切断该分支。跨项目排程还要取得全部必需端点。基线、比较、关键路径各自处理不可用对象、历史消失和真实截断。 |
| 计划草稿 | `record_plan_draft_access.go:loadRecordPlanDraftAccess/requireStoredRows/requireEdit` 核根项可见性、update、草稿行、节点 pin、配置版本；`record_plan_draft_permissions.go:recordPlanDraftPermissions` 按固定流程策略和根项角色区分 edit/publish。未配置策略沿用外层资格，显式空策略只给 admin，发布角色也可编辑。 | 读根、读草稿细节、保存、重置、预演、发布有不同语义。配置了角色策略的草稿拒绝应用。正式排期、交付物修改等旁路同样要过发布门禁。 |
| 交付物 | `record_plan_draft_deliverables.go:readDraftDeliverables/loadDraftDeliverableTargets`、`record_plan_deliverable_permissions.go:requireDeliverableFieldPublication/requireDeliverableLinkPublication` 检查锚点、目标、字段写、关系方向及正式发布权。`record_plan_generated_deliverable_projection.go:projectGeneratedPlanDeliverables` 检查来源、子项、已裁剪项的回收可见性，以及固定结论节点。 | 列表是多端点投影，写是领域命令。候选可读、可生成、可替换、可读结论、能驱动自动完成不能共用一个布尔值。 |
| 评审要素、评审问题 | `record_review_element_actions.go:prepareReviewNodeWrite/requireReviewNodeAuthority` 检查可写项目、可见父项、当前评审轮次、管理员/节点负责人，部分增删操作允许配置的 trim 角色。裁剪还查子项、结论状态及删除权限。`record_review_issues.go:requireReviewIssueNodeRead` 查当前和固定节点；提出问题不能直接借 trim 权。 | 问题列表另用记录谓词过滤问题及关联要素，历史也复查两端。一个人能看源工作项，并不足以披露问题 ID、结论、门禁计数或全部关联元素。 |

### 2.4 视图、度量和投递

| 资源 | 文件、函数及现行规则 | 单对象、列表与写入 |
|---|---|---|
| 项目视图 | `views.go:Views/findView`、`view_access.go:projectViewGrantJoinSQL/savedViewAccessibleSQL` 检查项目、类型、private 创建人、shared project/restricted、直接或组 viewer/collaborator。项目 admin 也不能凭 admin 身份读取他人的 private 视图。`applyProjectViewCapabilities/allowViewEdit` 区分编辑、删除、管理授权。 | 单条与列表已共用 SQL。依赖组协作者资格的写入会锁组重验。`record_query.go:loadRecordQueryView` 另明确拒绝应用传入普通保存视图 ID。 |
| 全景、工作量导航、看板 | `panorama_views.go:PanoramaViews/findPanoramaView`、`panorama_view_access.go:manageablePanoramaView/lockPanoramaGroupCollaborator` 查空间、创建人、共享模式及直接/组授权。`panorama_source_catalog.go`、`panorama_view_query.go:loadPanoramaQuerySources` 再查每个来源。`metric_boards.go:resolveMetricBoardScope/findMetricBoard/MetricBoards`、`metric_board_access.go:lockMetricBoardGroupCollaborator` 区分项目/空间看板、普通/受限范围和 collaborator。个人固定与发布空间导航另走 `panorama_workload_pins.go`、`panorama_workload_navigation_publication.go`。 | 各容器的单条/列表已有共用 SELECT。看容器、改定义、管 ACL、读来源数据分别授权。编辑者可看到的来源管理信息也是对外投影。 |
| 图表、钻取、快照 | `metric_chart_data.go:readSavedMetricChartData` 按项目视图、全景、看板、工作项详情四类宿主解析。`project_view_metric_charts.go:findProjectViewMetricOwner`、`panorama_metric_charts.go:findPanoramaMetricReadView` 有安装专用入口。`panorama_view_metrics.go:preparePanoramaMetrics` 及 `validateMetricPlanApplicationAccess` 限来源、字段和度量维度。`metric_chart_public_query.go:preparePublicMetricPlan`、`metric_snapshot_public_proof.go:validateMetricSnapshotPublicProof` 处理公共快照与复验。 | 图表元数据、实时结果、钻取、CSV、刷新和历史快照不能相互代替授权。历史快照可以保留已归档但仍公开的依据；记录删除、字段收紧等会让证明失效。 |
| 自动化规则及运行 | `automation_configuration.go:ListAutomationRules/readAutomationRule/PutAutomationRule/PauseAutomationRule` 等管理入口要求直接项目管理员。配置、模板激活、预演、运行记录与执行者选择属于管理范围。运行通过 `automation_principal.go:loadAutomationPrincipal` 解析安装授权。 | 读写规则的人和执行规则的安装是不同主体。规则保存时通过，不能取代运行时 grant 复核。 |
| 个人通知、渠道 | `member_notifications.go:MemberNotifications/MarkMemberNotificationRead`、`member_notification_count.go:CountUnreadMemberNotifications`、`member_notification_content.go:renderMemberNotificationContents` 按接收成员投影内容、链接、操作和未读计数。`notification_channels.go:readSpaceNotificationChannels/writeSpaceNotificationChannels` 要空间管理员；`ListProjectNotificationChannels` 仅给直接项目管理员返回可选择的启用渠道。`notification_channel_content.go:renderChannelNotification` 使用公共行及允许的字段。 | 管渠道、选渠道、产生消息、向某个收件人展示、按卡片操作分别授权。个人通知不能和外部共享渠道复用一个接收者。 |
| 客户事件、Webhook | `event_subscriptions.go:authorizeEventActor/eventSubscriptionAccess/activeEventSubscriptionGrant` 查安装或成员管理资格、订阅归属、项目 grant 代际；成员管理路径另查直接项目管理员。`event_subscription_feed.go:EventSubscriptionEvents`、基线 `subscription_customer_event`、`webhook_delivery_enqueue.go`、`webhook_delivery_worker.go:CheckWebhookDelivery` 在产生、读取、投递时检查相应范围及正文。 | 客户 feed、交付诊断、重放和内部 outbox 是不同资源。跨空间事件涉及双方项目，不能只凭订阅所在一侧授权。租约中的旧正文也要和当前投影比较。 |

## 三、七个 `Principal` 标记的实际语义

`model.go:Principal.IsApplication` 只要 `AppID`、`InstallationID` 或 token digest 任一非空就返回真。因此直接把成员 ID 和安装 ID 填进旧 `Principal`，会让大量既有调用进入“应用”分支，部分检查还要求成员为空。委托必须有独立构造和清晰语义。[Principal 定义](D:/workspace/Bubble/ones/backend/internal/store/model.go)

| 标记 | 签发、绑定、放宽与收紧 | 建议迁移 |
|---|---|---|
| `automation` | `automation_principal.go:loadAutomationPrincipal/readAutomationGrant` 以安装为执行者，核未撤安装、项目 editor grant、授权 ID 及 `events:read`、`work_items:read/write`。保存 tx、项目、配置版本、授权 ID、安装锁状态、可选 run。`automation_record_actions.go:applyAutomationRecordAction` 区分预演和正式执行，正式执行要求锁和 run。可用内部安装身份执行规则动作；仍受行、字段、`Applications` 和写后受众约束。`requireAutomationStatusTransition` 另绑定单记录、版本、workflow、from/to、dry-run，不能夹带无关 patch 或必填表单。 | **安装主体 + 事务内执行凭证**，流转再派生一次精确授权。保留预演无正式 run 的区别，审计同时记录应用和 run。规则所有者没有把自己的个人权限交给 worker。 |
| `metricDigest` | `metric_digest_authority.go:loadMetricDigestChannelPrincipal` 为**渠道摘要**签发。规则归属项目的 editor grant/授权 ID 在签发时验证；凭证自身存 tx、租户、空间、应用、安装、发布者。`metricDigestApplicationAccess` 仅允许无写锁的 `work_items:read`，可读同空间、空间公开模式看板。`metric_chart_data.go:readPublicSavedMetricChartData` 另证发布者可读完整声明来源、安装可读来源项目，锁 grant 和发布者成员行，结果取公共投影。个人摘要按普通成员读取。 | **只读安装能力 + 发布者证明 + 公共受众**。三者保留独立。凭证本身没有绑定一张图表，具体图表和来源仍须在使用处解析。 |
| `crossSpaceSync` | 字段、流程、节点同步 worker 分别在 `cross_space_sync_apply.go:applyCrossSpaceSyncJob`、`cross_space_flow_apply.go:loadAuthorizedCrossSpaceFlow`、`cross_space_node_sync_apply.go:loadAuthorizedCrossSpaceNodeSync` 核对双端授权、规则版本、实际关系、端点、工作流和任务状态。`matchesWrite/requireUpdate` 限相同 tx、项目、记录、job，要求无成员/安装、非 admin/editor，仅允许选定形状。字段 patch 的键集必须**完全相等**；其他模式绑定状态边、节点 attempt，或负责人变更与排期。公共端点、字段策略和领域前置条件仍检查。`events.go:appendEventWithChanges` 对派生事件也限资源和变化内容。 | **分成若干互斥的命令能力**。字段同步、状态边、节点完成、负责人同步各有载荷。按实际前置条件签发后继事件或内部命令，保留防再入和来源校验。这项最后迁移。 |
| `crossProjectNodeStart` | `cross_project_node_start_worker.go:RunNextCrossProjectNodeStart/consumeCrossProjectNodeStart` 取得具体任务、项目锁和记录，重查当前依赖。`records.go:updateRecordInTransaction`、`record_node_runtime.go:commitRecordNodeMutation` 在跨空间写后也会另建唤醒身份。bool 自身不绑定 tx、项目、记录或 job。作用是重算等待节点是否可启动、归因和抑制错误传播。 | 建成**重算指定目标节点的内部命令**。worker 领到 job 后在事务内验证目标和依赖。由跨空间写派生时只传唤醒所需坐标，不继承原写权限。 |
| `deliverableAutomaticNode` | `record_node_deliverable_completion.go:reconcileDeliverableAutomaticNodes` 建立系统 actor，实际提升发生在同一处构造的 `recordAccess{admin:true, writing:true}`。调用方持项目写锁，队列绑定 tx、租户、项目。候选可沿交付物/评审/依赖追到触发者不可见的来源项。`deliverableCompletionCandidates/checkDeliverableAutomaticNode` 检查固定自动节点、活跃未迁移 attempt、投票、交付和评审条件。 | 保留跨触发者可见范围的业务重算，收窄通用 admin：每个已验证的 attempt 派生一项完成命令。难点在递归副作用，绑定最初触发记录会误拒。 |
| `crossSpacePrerequisiteWake` | `cross_space_flow_apply.go:wakeCrossSpaceDeliverableAutomaticNode` 查当前 attempt 活跃且未迁移后置位；`reconcileDeliverableAutomaticNodes` 用它启用 `collectCause`。它要求重新收集成功前置条件的原因，不能凭唤醒事件证明条件已满足。 | 迁到**重算原因/因果上下文**。不登记为可授予的写权限。 |
| `workItemTypeReuseID` | `work_item_type_reuse_worker.go:RunNextWorkItemTypeReuse/applyWorkItemTypeReuse` 仍使用创建者 `MemberID`，并重验目标配置权、来源及必要的空间批准。`events.go:principalEventActor` 用此 ID 记 system/reuse 来源。允许修改被复用流程接管的组件的是另一个字段 `configScope.reuseWriteID`。 | 把前者放进**审计来源**，后者保留为复用命令的精确写范围。二者合并会把归因误当授权。 |

草案引用量也不能用来估算需要替换的 `if` 数量。按生产 `internal/store` 中直接的 `.字段名` 访问和结构体构造键统计，题列顺序的“文件数/出现数”分别为 **28/38、5/7、12/25、9/10、5/5、2/2、2/3**。这个口径包含审计和赋值，不计同前缀的类型、函数和 SQL 名称。因此 `crossSpaceSync` 的“240 处”不能解释成 240 个独立放权点。

## 四、重复规则及公共范围的收敛方式

| 重复处 | 可提取的同一规则 | 必须留在调用方的差异 |
|---|---|---|
| `activePermissionGroupSQL`、`activePermissionGroupIDs`、`matchesPermissionGroup`、SQL `project_record_audience_path_allows_with_candidate` | 当前租户、有效成员、活跃组、直接/部门成员、空间范围 | 单主体一次载入、多行 SQL、以每个收件人为主体、写时锁后复核，执行方式不同。空间组还要求本人具有对应空间资格。 |
| `recordAccess.allowsField` ↔ `recordFieldReadableSQL` ↔ schema、表单、历史投影 | admin、无限制、记录角色或有效组 | 当前字段目录、解绑字段的历史定义、固定表单、无记录 schema、公式依赖的输入事实不同。 |
| `recordActionAccess.allowsActionWithGroups` ↔ `recordRecoveryGrantSQL` ↔ `panoramaExpandedTeamWorkloadAllowedSQL`；导出、计划和预览还各自准备事实 | 同一组选项的匹配方式，可由一个操作定义产生 SQL 和 Go 求值 | create 没有行；recover 和团队统计需显式配置；viewer 的组匹配在部分**读操作**有效；批量要叠加单项操作；写命令还受载荷约束。 |
| `allowViewEdit`、`lockPanoramaGroupCollaborator`、`lockMetricBoardGroupCollaborator` | 直接/组 viewer、collaborator 及依赖组写时锁后重验 | 私有对象所有者、共享管理员、项目与空间、类型附加限制、删除与改 ACL 不能照搬。 |
| `checkProspectiveRecordAudience`、`requireRecordAudienceAfterWrite`、`follower_notifications.go` 的收件人查询与 SQL 受众递归 | 当前或候选记录如何判断参与人、读组和匹配受众 | 写前/拟议/写后状态和接收者不同。应显式传候选事实，不能拿写前记录或触发人的身份替代。 |
| 公共度量、渠道、定时自动化、六个事件 SQL 函数 | **类型 project 可见、无类型读组、空成员对这一行的受众判断通过**。公共字段另验无读角色/读组。 | 生命周期、宿主、端点、字段种类、允许披露的内容及捕获/发送时点。 |

公共范围建议先提取一个可在集合查询内使用的**公共行判定**，另提取公共字段判定，再由调用方叠加用途。SQL 里明确有六处：`project_cross_space_customer_event`、`project_customer_record_recycle_event`、`project_customer_review_element_event`、`project_customer_review_issue_event`、`project_customer_single_project_event`、`project_customer_work_item_event`。其中有的要两端都公开，有的还要原始及当前节点均不受限，有的须删除不可见 `ownerId` 或字段 ID。这些投影应继续在各自事件定义里。[六类事件投影](D:/workspace/Bubble/ones/backend/internal/store/migrations/0001_baseline.sql:582)

Go 侧也不止 `publicMetricRead` 一项。`metricPublicRecordVisibilitySQL` 为新聚合排除归档，`metricSnapshotRecordVisibilitySQL` 为历史证明允许仍公开的归档项；`renderChannelNotification` 控制字段类别和内容；`automationDeadlinePublicTypeSQL` 与 `automationScheduledAudienceSQL` 控制定时扫描候选。**公共受众是渲染边界，没有登录凭据或项目浏览权。** 调用者仍要先证明有权发布、管理渠道或消费订阅。未来给安装授予私有字段读权，也不能藉此扩大共享群消息和公共快照。[度量公共查询](D:/workspace/Bubble/ones/backend/internal/store/metric_chart_public_query.go:64) · [渠道投影](D:/workspace/Bubble/ones/backend/internal/store/notification_channel_content.go)

## 五、现有应用身份的完整入口与边界

**凭据链。** `POST /oauth/token` 是额外的换令牌入口，走安装客户端凭据。`application_credentials.go:IssueApplicationToken/ResolveApplicationToken/appInstallationAccess` 校验安装、secret 版本、期限、摘要和 scope；签发的访问令牌有效期为 900 秒，可比安装获批范围更小。`application_project_access.go:applicationProjectRevision` 对具体项目再检查活跃状态和 viewer/editor grant，写路径按项目→安装加锁。`application_grants.go:lockApplicationProjectGrant` 要求授权人同时具备租户管理员及直接项目管理员资格。安装的内部自动化与摘要身份见上一节，它们不经外部 bearer 路径。[凭据实现](D:/workspace/Bubble/ones/backend/internal/store/application_credentials.go) · [项目授权](D:/workspace/Bubble/ones/backend/internal/store/application_project_access.go)

以下按 `internal/api/server.go` 的 `authorizedForMemberOrApplication` 与 OpenAPI 的 **method + path** 配对，合计 **97 条**。数目表示声明接受安装身份的入口。能否成功还取决于 store、对象和输入。[路由表](D:/workspace/Bubble/ones/backend/internal/api/server.go:469) · [OpenAPI](D:/workspace/Bubble/ones/backend/api/openapi.yaml)

| OpenAPI 声明 | 条数 | 实际入口族 |
|---|---:|---|
| 有效身份，无额外 scope | 2 | `/me`、`event-types`。后者是事件类型目录。 |
| `projects:read` | 1 | 当前安装获授权的活跃项目列表。 |
| `events:read` | 2 | 自有订阅的事件流、checkpoint。 |
| `events:manage` | 6 | 订阅列表、创建、删除、验证、投递记录、重放。订阅资格还检查安装获批的 `events:read`、项目 grant 及授权代际。 |
| `work_items:read` | 46 | 项目与跨项目工作项查询、列表、详情、导出、schema、详情表单、附件下载、rollup；业务线、任务模板、计划、节点任务及个人计划、跨项目依赖和日期规则列表、草稿读、基线列/取/比；本地链接、关联视图读查、跨空间链接和候选、评审问题列表；项目视图、全景、项目看板和详情图表的开放读入口、查询、钻取、快照、CSV。 |
| `work_items:write` | 18 | 创建表单、创建和更新记录、批量更新预演/执行、附件上传、本地链接建/删/换、跨空间链接建/删、任务模板应用及排期预演、改计划、挂任务到节点、修改任务/活动/跨项目依赖。 |
| 同时要 `work_items:read`、`work_items:write` | 22 | 跨空间字段候选 GET/POST；计划日期规则、跨项目日期规则及套用预设；单/跨项目排程预演、应用、撤销和排程范围；草稿保存、重置、预演、发布；跨空间关联视图创建选项、挂载及预演、本地创建选项、从视图建链接、本地链接候选。 |

四个容易高估或低估应用权限的边界：

1. **项目 editor grant 只是上限。** 普通应用不能在创建/更新载荷中指定执行人、角色分配或角色表现覆盖，也不能用普通 PATCH 提交流转状态及流转表单。创建仅参与人可见类型会被拒绝。显式 action 的 `Applications` 不能解除这些限制。另一方面，只配置字段写限制不会阻止读该字段。`records.go:CreateRecord/normalizeRecordUpdate/updateRecordInTransaction`、`record_action_access.go:loadCreatableRecordType`。
2. **能读图表不意味着能浏览宿主或私有数据。** 应用可读满足约束的 shared/project 项目视图图表、所有声明来源项目均获授权的 shared/space 全景图表、项目公共看板。普通全景视图、私有/受限宿主、查询里的普通保存视图 ID、若干贡献者/个人排期/实际工时维度仍受限。应用可读基线及比较，不能管理基线；能走节点个人计划读入口，不能以成员身份修改个人分配。
3. **成员专属入口仍很多。** 评论、关注、个人通知、工时、常规节点办理、状态流转、归档与回收、评审要素增删、规则和渠道管理、容器及图表管理、配置、审批、审计等，普通安装均不能作为成员调用。尚无“应用代表某个成员”的凭据。开放 `comments:write` 将是产品行为变化。
4. **声明需要端到端验证。** 例如创建表单虽然是 GET，却声明写权限；带视图或跨空间初始关联的创建可能叠加读与对端授权。反方向上，`writeRecordPlanDraft` 的公共入口只查 write，`ResetRecordPlanDraft` 遇到空草稿直接返回，跳过非空分支内的读取校验。静态路径与 OpenAPI 的双 scope 契约有差异。应先以真实路由测试确认，再单独修正。[草稿重置](D:/workspace/Bubble/ones/backend/internal/store/record_plan_draft.go) · [草稿写门禁](D:/workspace/Bubble/ones/backend/internal/store/record_plan_draft_access.go)

## 六、对草案第三节的逐条评审

| 节 | 意见 | 建议落地方式 |
|---|---|---|
| **3.1 主体** | **修改** | 保留成员、安装、委托的身份区分，用私有字段和受控构造器排除非法组合。分开表示**执行者、代表的成员、这次命令的授权证据、输出受众、审计/因果来源**。自动化可以同时是安装执行者和指定 run；摘要可以同时带发布者证明及公共受众。`projectPublic` 只允许构造已绑定租户、项目集合的只读投影。 |
| **3.2 权限点目录** | **同意，补验收** | 代码登记资源、动作、父资源、主体、scope 组合、默认策略、生命周期、隐藏式拒绝，以及 preview/apply/replay 的差异。由同一目录生成文档和 OpenAPI。路由注册检查应允许明确声明 public、session-only、member-only。对受保护路由再用真实请求验证声明的权限点实际执行，并覆盖条件分支；worker 和直接 store 调用另登记。 |
| **3.3 判定接口** | **修改** | 以事务/读快照构造授权上下文。集合接口接结构化资源、操作和受控表别名，接入现有参数绑定器。按主键单查、批量事实、集合过滤可共用表达式。另设带**原状态、拟议状态、载荷及锁**的命令授权，处理 create、transition、批量、发布及重放。`Decision` 可有内部原因；HTTP 只返回契约允许的原因。`ScopeRestricted(subject, resourceType)` 缺项目、操作、来源集合及字段上下文，不能作为所有 `partial` 的实现。 |
| **3.4 应用身份** | **同意方向，拆为独立功能** | 细粒度 scope、安装可被授予资源权、用户委托、一次性操作令牌分别设计和上线。委托取成员当前权限 ∩ 安装获批范围及项目 grant ∩ 本次用户同意的 scope ∩ 令牌限制。安装自己的组/角色资格不能和成员资格取并集。主体表或关联表应具有明确种类和外键，授权给具体租户的**安装**。参与人、主管、投票、工时、人员通知等“自然人成员”语义单独保留。 |
| **3.5 自动检查** | **同意，前移并修订观察标准** | 对同一主体构造两个世界，保持合法可见数据、公开策略和业务状态等价，仅变更仍不可见的输入。比较状态码、错误体、字段有无、行、排序、计数、聚合、选项、能力标志、分页及全部续页。确定性响应可逐字节比；固定时钟和请求 ID，随机加密游标检查可观察外形与续页行为。加独立预期矩阵和故意移除一层过滤的负向样例，避免 `Check` 和 `Filter` 共用错误后仍能通过。 |
| **3.6 性能** | **同意先测，修改前提** | 权限组是普通视图。读快照中对一个成员、一个项目缓存有效组是可测的优化。多个收件人、项目范围变化及锁后写入不能共用该数组。`project_record_is_participant` 已能用执行人/角色分配索引；只有真实分布下的计划证明它是瓶颈，再引入事务维护的参与人表。即使物化，也仍需处理关联受众和主管链。 |
| **3.7 审计与解释** | **同意，限制解释面** | 延用配置变更审计和拒绝原因的内部日志，可按类别聚合拒绝次数。`Explain` 单独授权“谁可以解释哪个租户、项目、主体和对象”，以 `PreviewProjectPermissions` 的直接项目管理员边界起步；支持人员权限须显式授予、限定范围并审计。普通调用不返回命中的私有组名、关联 ID、规则值或隐藏对象存在性。审计新增真实执行者、代表成员、安装、授权代际、规则/run/job 和幂等关联。 |

与 Claude 有两点取舍需要写入决定记录。其一，Claude 建议把解析出的有效组用 `ANY($n)` 传给 SQL，我建议先用于**单主体、同一只读快照、同一项目作用域**，保留收件人集合查询与写时锁后重验。其二，Claude 建议能力尽可能可编译为 `Filter`；我建议仅为“选出哪些对象”提供谓词。精确字段 patch、一次节点 attempt、派生事件、领域状态变更应保留为受约束命令。SQL 能选出一行，不足以证明这次载荷合法。

## 七、草案第五节的五个决定

1. **单对象要不要全部调用列表谓词？** 行可见性共用；能做到时把谓词直接嵌入取数语句。已经取回一页记录、字段策略或一棵计划树时，按批计算决定。流程命令继续用 Go 校验载荷和锁后事实。已有同源 SQL 的地方不增加一次网络往返。
2. **能力是否一律绑定事务？** 不一律。基于锁、授权代际、当前 attempt 或未提交状态签发的一次写权限，必须在同一事务消费；本次签发的 `automation`、`metricDigest`、`crossSpaceSync` 证据保留现有限制。队列持久化 job/规则/目标坐标，消费时重新签发。审计来源和因果标记随事件传播，但不能接受为授权凭据。
3. **谁签发委托令牌？** **核心签发并撤销**，身份模块可独立成包。核心持有成员状态、安装、项目 grant 和用户同意记录，能一次校验并在写事务复核。IM 网关负责厂商回调验签和外部身份映射的入口；核心验证绑定关系及操作，避免把网关送来的裸 `MemberID` 当授权。
4. **字段读取是否生成 SQL 和 Go 两种形式？** **是。** 定义同一套字段授权语义，分别编译集合条件和内存投影。上下文明确当前/解绑历史/流程固定定义，绑定记录角色和有效组；公式另带依赖字段，rollup 另带路径。差分测试先对相同定义、相同事实比对，再测试列表和历史详情有意保留的差异。
5. **节点、交付物、评审是否独立资源？** **独立登记，组合父资源门禁。** 至少分 `node_attempt` 的读、普通办理、显式代办、指派，`deliverable` 的关联、生成、发布、结论读，`review_element` 的添加、裁剪，以及 `review_issue` 的读、提出。业务线节点 grant 是配置资源。各项都能回溯到父工作项，但可能还需要另一项工作项、当前与固定节点、流程轮次和发布权。

## 八、应单列验收的隐藏性、撤权与并发问题

### 8.1 已有的可观察差异

| 代码证据 | 可观察行为 | 建议处理 |
|---|---|---|
| `record_plan_generated_deliverable_projection.go:projectGeneratedPlanDeliverables`；`TestRecordReviewPlanGateStatesAndPrivateCountsOnPostgres` | 遇到不可见交付物或不可读结论才置 `ElementsHidden=true`，随后省略节点汇总。在可见结果相同的前提下，标记和响应形状仍能变化。 | 能安全定义“可见集合的汇总”就只汇总可见项；若业务需要完整门禁结论，只向有权读完整门禁的人返回，对其他读者固定省略。不要用命中隐藏行触发省略。 |
| `record_plan_draft.go:RecordPlanDraft`；`record_plan_draft_integration_test.go` | 有 edit 权的人遇到不可读的已存变更，会收到真实 revision、`ChangesUnavailable=true` 和变化的 `CanReset`。 | 把可见草稿投影与整份共享草稿的破坏性重置分开。受限读者不得从空头、标记、修订号或重置按钮推断隐藏单元格。保留全量替换的完整授权。 |
| `panorama_view_validation.go:projectPanoramaView`；`panorama_views_integration_test.go`、`panorama_view_access_integration_test.go` | 对能编辑容器但不能看全部来源的人，`UnavailableSources` 直接返回不可用来源数，保存还涉及 `RemoveUnavailableSources`。普通读者与编辑者行为不同。 | 普通协作者只能读写可见配置，可考虑按可见项增量更新并保留其余配置。删除全部来源要有完整管理权。编辑容器本身不应赋予统计隐藏来源的权限。 |
| `record_plan_critical_path.go:attachRecordPlanCriticalPath/loadCrossProjectCriticalConstraints`；`panorama_view_metrics.go:preparePanoramaMetrics` | 本地管理员可能因存在不可读远端依赖而得到不同 `partial`；部分 `permissionFiltered` 计算比较配置来源数与可访问来源数。 | 分开“本次计算允许的范围”“可见结果实际截断”和“缺失隐藏端点”。针对本地 admin、远端无权的组合做双世界测试。 |
| `record_plan_draft_deliverables.go:loadDraftDeliverableTargets`、`record_export.go:recordCSVExport.run/writePage` | 关系候选可能因隐藏端点而整项省略。导出先对可读行执行 500 条上限，再按 export 权限逐行筛选，可能使相同的可导出结果返回不同错误。 | 候选读取与全量替换分开。明确导出观察范围；若上限针对可导出行，须在计数和上限之前叠加 export 谓词。 |

前两项与全景来源计数已有测试或显式分支支持，适合先做独立修正。其余路径应先补最小成对数据和真实路由测试。历史快照 `available` 还承担撤权后的发布证明，关键路径 `partial` 还可能表示可见结果真正截断；不能用全局改名或固定返回 `false` 来解决。[计划交付物投影](D:/workspace/Bubble/ones/backend/internal/store/record_plan_generated_deliverable_projection.go:159) · [全景来源计数](D:/workspace/Bubble/ones/backend/internal/store/panorama_view_validation.go:297)

### 8.2 需要明确的安全契约

- **撤权的生效点。** 成员停用、移出项目、降级、部门移动、退出空间、安装卸载、grant 撤销后重授，都应在新请求及新写事务中生效。已开始的 repeatable-read 读取如何完成，要与“撤权提交后不能再提交依赖旧授权的新写入”分开规定。测试应使用两个真实事务控制提交顺序，覆盖部门变化使组或空间角色间接失效。已有依据是 `projectRoleAccess`、`spaceAccess`、`matchesPermissionGroup`、`SetTenantMemberActive` 及 `RemoveApplicationProjectGrant`。
- **锁顺序与缓存。** `writeProjectWithTenantGuardOptions` 的目录锁是按路径选用；成员项目写锁项目和成员，安装项目写按项目→安装，配置可能项目→归属空间，跨空间/多项目按稳定 ID 次序，组按排序加共享锁。组织目录变更还有 `NOWAIT` 和整事务重试。先画各入口的锁依赖图，再加委托的成员、安装和授权记录，不能机械插入一把“全局授权锁”。缓存以事务、主体、项目/空间、版本和用途隔离；锁等待后需新语句复核，提交、回滚、重试时丢弃旧决定。`recordAccess` 当前缓存只属于那个 access 实例，未做到“每个 HTTP 请求只查一次”。[项目锁](D:/workspace/Bubble/ones/backend/internal/store/store.go:45) · [目录变更锁](D:/workspace/Bubble/ones/backend/internal/store/organization_directory.go:367)
- **事件和 Webhook 按谁渲染。** 个人通知按当前接收成员，渠道按已授权发布范围与公共受众，客户事件按订阅安装及相应项目，委托写入的审计同时记应用和成员。创建 outbox 时的授权、抓取/租约时的授权、重放时的授权都要保留；跨空间事件需两侧资格。`CheckWebhookDelivery` 重验当前正文，网络发送发生在数据库事务之外，应把最后一次复核与不可撤回的发送边界写清楚。历史上捕获的信息不能因后来新增权限而自动扩大披露；曾经公开的信息也要能在撤权后停止后续交付。
- **版本与游标同样会泄露。** 对公开行只改隐藏字段，如果普通详情仍返回变化的全行 revision，或排序/游标随之变化，仍可能观察到变化。需分别定义读者可见版本与写入并发前置条件，避免简单删掉乐观锁。`encodeRecordQueryCursor` 可确定性比较；事件游标使用随机加密，feed 末页还可能推进内部 outbox 水位。测试要实际使用两边游标继续翻页，检查空页、长度、顺序和错误，不能要求随机密文字节相同，也不能把整个游标从测试中剔除。
- **委托、重放与幂等。** 用户授权码绑定客户端、回调、PKCE 和短时效；刷新时轮换并支持撤销。卡片操作凭据绑定 tenant、安装、成员、操作、资源、必要的载荷或版本、受众、期限、`kid`、一次性 ID；消费与业务写入/幂等结果原子关联。`createRecordIdempotencyIdentity` 目前在 member 与 installation 中二选一，`principalEventActor` 也有互斥归因。引入委托前要更新幂等键、游标作用域、审计列、日志投影和回执重放，避免同安装的不同成员共享结果。
- **公开内容与查询衍生值。** 隐藏字段不能影响可观察的搜索命中、高亮、候选、排序、分组、合计、公式错误或自动补全。隐藏关联也不能改变外显父子数量、人员列表或空状态。对于“隐藏记录已经触发了一个明确公开的业务状态变化”的场景，需将该状态是否获准公开写进产品契约。否则测试无法区分业务结果与泄露。
- **管理员与运维边界。** `Explain`、审计、权限组历史引用、工作流迁移预览、事件管线检查均可能比普通读更敏感。`InspectEventPipeline`、`OperatorImportHolidayCalendar` 这样的进程/运维入口另列信任边界。不可因为没有 `Principal` 参数就登记成开放资源，也不可把生产管理权限隐含赋给所有支持人员。

## 九、热点性能与改造量

这次没有采集执行计划，不能承诺百分比或毫秒数。源码足以判断哪些地方会增加往返、哪些地方可以减少往返。

| 热点 | 当前成本和建议 | 改造量 |
|---|---|---|
| `Record` 详情 | 先核项目 scope，再 `loadRecordAccess`，再 EXISTS 判行、`findRecord` 取实体，然后字段、引用、层级投影。可复用同一事务的项目事实，将读谓词直接嵌入主键取数，保留普通详情排除归档。再加独立 `Check` 会多一次往返。 | 小至中 |
| `QueryRecords`、筛选、公式、搜索 | 查询先过滤排序并 `LIMIT + 1`，再做字段投影；公式需要依赖事实。继续让 SQL 在分页前处理可见性和可筛选字段，批量投影公式。每行每字段调用 `Check` 会把一次集合查询变成与行数×字段数相关的查询。 | 中 |
| `ExportRecords` | `loadRecordExportMetadata` 已按页批读角色和策略，`writePage` 在 Go 判断 export。把 export 候选谓词下推可能减少无用行和组查询，同时会影响 500 条上限及显式 ID 的失败语义。先定契约与差分样例。 | 中 |
| `RecordPlanWithOptions`、草稿、排程 | `selectRecordPlanRows` 在递归前沿过滤；`projectRecordPlanTaskEditAccess` 已用 `ANY(ids)` 批取事实。保留递归和锁后校验，把多个动作作为一批布尔列或一次内存求值。预演、发布和重算不能复用过期的“可编辑”标记。 | 大 |
| 视图、看板、全景、附件 | `findView/findMetricBoard/findPanoramaView` 已复用各自列表 SQL，附件下载已一次 JOIN 联合鉴权。这里主要是收拢入口和规则，预期无须增加查询。全景多来源应逐项目批量解析。 | 容器小，多来源中至大 |
| 受众递归、组织组、通知扇出 | 已有 `record_assignees_by_member`、`record_role_assignments_by_member` 等索引。决定代价的还包括规则命中率、相关端点深度、部门展开、同一条 SQL 中有多少不同接收成员。只看 participant 函数的调用次数会误判。 | 测量中，若物化则大 |

建议阶段四基准补四组分布：公开大项目、参与人/组限制稀疏项目、带多跳关联受众的项目、全景或通知多主体查询。分别记录 SQL 往返数、`EXPLAIN (ANALYZE, BUFFERS)` 的实际行数与索引路径、冷热缓存延迟，以及撤权与写入竞争的锁等待。新 SQL helper 是否内联也要以实际计划为准。

## 十、建议的独立合并步骤

规模是评审估算。**小**约为 1–3 个工程日，**中**约为 3–7 日，**大**应继续按资源或命令族分成数个中型 PR。每个 PR 均从当前基线独立重建测试库、运行 Go 全量回归及启用 `ONES_TEST_DATABASE_URL` 的 PostgreSQL 集成测试；涉及路由的再跑 HTTP/OpenAPI 契约测试。测试被跳过不能作为数据库授权通过的证据。

| 顺序 | 可独立合并的内容 | 行为、主要风险与规模 |
|---|---|---|
| 1 | **冻结现状和测试框架。** 登记入口、主体、权限点、默认值、错码和观察字段；先接单记录/列表、字段、导出、回收、个人通知、公共事件、计划草稿和全景的成对夹具。 | 测试与目录，不改产品行为。把已知差异单列，避免给泄露写一个永久通过的黄金样例。中。 |
| 2 | **逐个修正已确认的对外差异。** 交付物标志与汇总、草稿不可用提示/重置、全景隐藏来源数各一 PR；关键路径、候选和导出先补证据再决定。 | 明确属于安全契约变更。更新 OpenAPI、对应测试和调用方假设。每项小至中。这一步不能塞进“等价重构”。 |
| 3 | **引入受控主体、授权上下文和目录。** 先接现有认证结果及两三个资源，给 public/session/member/installation 路由显式分类；独立列出 worker/运维入口。 | 等价重构。直接复用现有 evaluator，一次迁完一个纵向入口并删除其重复逻辑。中。 |
| 4 | **收拢工作项行和公共读规则。** 先统一行的生命周期参数，再抽公共行/字段 SQL，把六种事件、渠道、实时度量和快照分批接入。 | 保持逐行受众、双端检查、历史证明和事件正文形状。数据库只修改 `0001_baseline.sql`。中，宜分两至三个 PR。 |
| 5 | **统一字段与操作策略。** 字段当前/历史/固定定义先行；再迁 create/update/batch/transition、生命周期、export、团队统计。优先替换 recover 和 teamWorkload 已有的手写 SQL 副本。 | 每个动作族独立差分和全量回归。空策略、viewer、批量叠加、写后受众和成对字段读写是主要风险。大。 |
| 6 | **拆分七个标记。** 先移出 reuse 审计和 prerequisite wake 因果；再做跨项目唤醒、交付物重算；分别迁 automation、metricDigest；最后按字段/流程/节点拆 crossSpaceSync。 | 每个标记或命令族一次替换并删除旧字段/直接判断。验签发、错误作用域、事务、预演、过期任务、重入、审计和事件副作用。大。 |
| 7 | **逐类接其余资源。** 评论/关注/历史/附件；项目视图与 ACL；看板/全景/图表；计划/节点/交付物/评审；空间/项目配置/模板/审计；最后收拢通知、订阅和交付。 | 每组独立 PR。要求同时检查单条、列表、聚合、预览和写入口。保留专门的锁、查询和领域状态机。大。 |
| 8 | **细粒度 scope 与安装授权主体。** 先上线 scope 目录、安装同意及 grant 代际，再单独实现“安装可被授予资源读写权”。人专属关系仍用成员模型。 | 新功能。一次切换数据库和对外契约，不做旧 scope 回退、双写或隐式扩大已同意权限。中至大。 |
| 9 | **委托授权码与刷新。** 核心签发、同意记录、撤销、双主体审计、幂等键、实时交集鉴权一并上线。 | 新功能。先用少数明确动作验证覆盖成员移除、安装撤销、角色降级、授权重建及重放。大。 |
| 10 | **一次性 IM/卡片操作。** 接真实成员映射、限定动作和载荷、短时签名、单次消费及重试回执。 | 新功能。验证错租户、错安装、错成员、错资源、过期、并发双击和签发后撤权。中。 |

**建议与 Claude 对齐的合并门槛**：等价重构必须证明同一可见结果、同一授权边界、同一写事务约束；已知泄露必须以独立行为修正验收；应用新功能必须证明成员与安装任一侧撤权后，委托都不能继续取得原权限。这个顺序可以先交付可验证的授权基座，也给开放平台和 IM 留出清楚的接入边界。