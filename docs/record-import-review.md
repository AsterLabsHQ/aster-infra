# 工作项批量导入（阶段六）审核交接

实现位于 `D:/Workspace/Bubble/ones/backend-import`（主仓库的独立克隆），单一分支 `feature/import`，基于最新 `origin/master` 的 `6dbe5e374d633921a92695da9f6616f6db828b4e`（包含阶段七全局搜索与阶段四性能基准）。五步及一轮验收修复共 6 个顺序叠加提交，最后一笔为 `cd950998b53ea4c651529c3e90f7ef9c95f65139`；未推送、未合并 `master`，主仓库 `D:/Workspace/Bubble/ones/backend` 保持原样未动。基线仍为单一的 `0001_baseline.sql`（171 张应用表、58 个应用函数，较 `6dbe5e3` 新增 3 张导入相关表与 1 个客户事件 SQL 投影函数）。所有全量回归、基线校验与粗测均严格遵守 `D:/workspace/Bubble/ones/.regress.lock` 回归锁，在独立临时 schema 上执行并自动清理。

相关文档：[实施计划](D:/Workspace/Bubble/ones/docs/plan-agy-record-import.md) · [接手说明](D:/Workspace/Bubble/ones/docs/handoff-gemini-record-import.md) · [一轮验收意见](D:/Workspace/Bubble/ones/docs/handoff-gemini-record-import-fix1.md) · [OpenAPI](D:/Workspace/Bubble/ones/backend-import/api/openapi.yaml) · [事件说明](D:/Workspace/Bubble/ones/backend-import/api/events.md) · [进度记录](D:/Workspace/Bubble/ones/docs/rewrite-progress.md)

## 一、分支和验证

> 注：第 1、2 步由上一轮交付于旧基线（原提交 `5897d2f`、`12ab9b5`）；本轮按接手说明第 0 步从 `12ab9b5` 拉出 `feature/import` 并 `rebase` 到最新 `origin/master`（`6dbe5e3`），解决 `go.mod` 与 `0001_baseline.sql` 合并冲突后重跑全量回归，再在 `feature/import` 上依次提交第 3、4、5 步及第一轮验收修复。

| 步骤 | 分支 | 交付提交 | 提交前验证树 | `internal/store` 全量 | 其余包（含 `internal/api`） | `go vet` / `staticcheck U1000` |
|---|---|---|---|---|---|---|
| 1. 模板、流式解析、导出对齐（rebase） | `feature/import` | `ae744629d9b694248569a58e1b0a430881aa25a0` | `e58fd7b4c3f55ef743f1f5c1b5902ecfeecba222` | 见第 2 步合并验证 | 见第 2 步合并验证 | 干净 |
| 2. 导入会话、映射与预览（rebase） | `feature/import` | `549c55c4772a75cdd94dc3f47a2cae94d634a05e` | `6ce4c1c377e9ed3edc9b5db0abb95875f73376ef` | 742 通过，0 失败（1300.107s） | 318 通过，0 失败 | 干净 |
| 3. 后台执行、取消、并发与错误报告 | `feature/import` | `c8fbafa2fce828bbd88c29f97b983affc0e92954` | `17fcf6e5fa99fc98edb557adbca3ec65f816be07` | 746 通过，0 失败（1288.352s） | 318 通过，0 失败 | 干净 |
| 4. 事件、自动化、通知与审计 | `feature/import` | `4b0f86c61aeb797912d0aa269fc9410d83cf2538` | `2d279020a0cc0c9b313b06349fa68295c2205178` | 750 通过，0 失败（1319.836s） | 319 通过，0 失败 | 干净 |
| 5. 来源格式抽象、OpenAPI 与文档 | `feature/import` | `0f774df2c9709d05f910dee75e1a7b069c11251d` | `4d24c84fb47c85c445298f14b92920a86c78fb53` | 752 通过，0 失败（1286.736s） | 319 通过，0 失败（`internal/api` 99.430s，`internal/bench` 77.631s） | 干净 |
| 6. 验收修复：批次 200 ms 时间预算 | `feature/import` | `cd950998b53ea4c651529c3e90f7ef9c95f65139` | `623107ec3902c19d93a45d293b0c2b3c13a189e6` | 753 通过，0 失败（1250.191s） | 319 通过，0 失败（`internal/api` 118.613s，`internal/bench` 84.430s） | 干净 |

回归说明：
- 每一步提交前均独立执行 `go test -mod=readonly -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store`，随后执行其余后端包全量（`cmd/ones`、`internal/api`、`internal/bench`、`internal/eventbus`、`internal/kafkaevents`、`internal/memberoidc`、`internal/webhook`）、`go vet -mod=readonly ./...` 与 `staticcheck -checks U1000 ./...`。
- 第 4 步新增 SQL 函数 `project_customer_record_import_event` 并修改 `project_customer_event` 后，通过 `TestRecordImportBaselineSQLFunctionsOnPostgres` 在全新空 schema 上连续两次执行 `store.Migrate`（验证基线幂等装载），并在回滚事务中开启 `SET LOCAL check_function_bodies = on` 重新校验该 schema 内全部 32 个 SQL 函数体，全部通过。
- 交付前执行 `git fetch origin`，确认 `origin/master` 仍为 `6dbe5e374d633921a92695da9f6616f6db828b4e`，与 `feature/import` 基线一致，无需二次 rebase。未改动任何评审管理相关文件。

## 二、每步变更和关键验收

### 1. 模板、文件解析与导出对齐（`ae74462`）

- 引入 `github.com/xuri/excelize/v2`，支持 UTF-8 CSV（兼容 BOM）与 XLSX 流式读写，不把整文件和全部行同时缓存在内存中。
- 新增模板下载接口 `GET /open/v1/projects/{projectId}/record-import-template?typeId=...&format=xlsx|csv`：第 1 行为字段 ID（沿用 `__title`、`__assignees`、`__schedule`、`__parent` 等内置列），第 2 行为字段名称，仅包含调用者可写字段；XLSX 模板含隐藏选项表、单选/多选下拉校验与表头保护提示。
- 扩展 `POST /open/v1/projects/{projectId}/records:export` 支持 `format=xlsx` 与 `importable=true`（输出带字段 ID 行），导出的 CSV/XLSX 改数后可直接往返导入新建。
- 表头识别支持第 1 行字段 ID 匹配与第 1 行唯一显示名匹配（重名或未知报错）；严格校验 10 MB / 5000 数据行 / 200 列上限，超出直接拒绝、不截断。
- 关键测试：
  - `TestRecordImportCSVStreamingAndLimits`、`TestRecordImportXLSXStreamingAndDateCells`、`TestRecordImportHeaderMatching`、`TestRecordImportDisplayNameHeaderRecognition`、`TestBuildRecordImportXLSXTemplateMetadata`
  - `TestRecordImportTemplateOnPostgres`、`TestRecordExportFormatAndImportableAlignmentOnPostgres`
  - `TestRecordImportTemplateAndAlignedExportRoutes`

### 2. 导入会话：上传、映射与预览（`549c55c`）

- 基线 `0001_baseline.sql` 末尾新增 `-- record import (phase 6)` 分节，建立 `record_import_sessions` 与 `record_import_rows` 两张表；原始上传文件流式逐行落库后即丢弃，会话 TTL 7 天。
- 新增接口：`POST /open/v1/projects/{projectId}/record-imports`（multipart 上传）、`GET .../record-imports/{importId}`、`PUT .../record-imports/{importId}/mapping`、`POST .../record-imports/{importId}/preview`。
- 支持全部字段类型解析（文本、富文本、数字、日期与日期时间含 `YYYY-MM-DD`/`YYYY/MM/DD`/XLSX 日期、布尔、单选、多选 `|` 分隔、成员仅按 ID 或登录账号匹配、排期 `开始 ~ 结束`、关联工作项与跨空间关联按 ID），公式/自动计算/只读列和无写权限列整列报错，不静默丢弃。
- 支持 `__parent` 引用已有工作项 ID 或同文件 `#行号`，预览阶段完整检查行号越界、环路、层级规则与父行错误级联，并输出 `previewHash` 与当时配置修订号。
- 关键测试：
  - `TestRecordImportValueParsers`、`TestRecordImportParentGraphValidation`、`TestEvaluateRecordImportColumnMappings`
  - `TestRecordImportSessionUploadMappingAndFieldTypesOnPostgres`、`TestRecordImportParentReferencesAndCyclesOnPostgres`、`TestRecordImportPermissionsAndPrivacyOnPostgres`
  - `TestRecordImportSessionRoutes`

### 3. 后台执行、取消、并发上限与错误报告（`c8fbafa`）

- 从 `Store.CreateRecord` 抽出公共事务管道 `createRecordWithPipelineInTransaction`（`internal/store/records.go`）与 `writeRecordWithLockedPeerProjects`（`internal/store/cross_space_record_fields.go`），单条创建与批量导入共用同一套校验、默认值、编号、流程版本固定、跨项目日期规则、搜索索引同步（`syncRecordSearchText`）、事件与审计链路。
- `record_import_sessions` 增加 `actor_scopes text[]`，并在 `Principal` 上增加事务绑定的 `recordImportApp`（`internal/store/model.go`、`application_credentials.go`、`record_import_execution.go`），确保应用发起的导入在后台执行时不受短期访问令牌过期影响，同时实时校验安装未撤销、项目 grant 有效且取「实时授权范围 ∩ Apply 时令牌范围」交集。
- 新增接口：
  - `POST /open/v1/projects/{projectId}/record-imports/{importId}:apply`（202 Accepted，校验 `previewHash`、配置修订与映射修订，变化返回 `409 stale_import_preview`；校验 `Idempotency-Key` 重放与冲突；通过 `pg_advisory_xact_lock` 严格执行每项目最多 1 个、每租户最多 3 个运行中任务限制）
  - `POST /open/v1/projects/{projectId}/record-imports/{importId}:cancel`（200 OK，已创建项保留，剩余 `pending` 行标为 `skipped`）
  - `GET /open/v1/projects/{projectId}/record-imports/{importId}/errors?format=csv|xlsx`（流式输出原始失败/跳过行并附加 `__import_error`/`错误说明` 列，改完可直接重导）
- 后台 worker `RunNextRecordImport` 接入 `cmd/ones/workflow_jobs.go`：每批 100 行一个事务断点续跑，行级 `SAVEPOINT import_row` 隔离单行 4xx 失败，SQL 拓扑查询保证 `#行号` 父行先于子行创建且父行失败/跳过时子行自动标 `skipped`（`parent_row_failed`），临时故障指数退避最多重试 10 次。
- 关键测试：
  - `TestRecordImportExecutionSharedCreateRecordParityOnPostgres`
  - `TestRecordImportExecutionParentOrderResumeAndRowFailureOnPostgres`
  - `TestRecordImportExecutionStalePreviewCancelIdempotencyAndConcurrencyOnPostgres`
  - `TestRecordImportErrorReportReimportRoundTripAndAppExecutionOnPostgres`
  - `TestWorkflowJobsRunner`（`cmd/ones/workflow_jobs_test.go`）

### 4. 事件、自动化、通知与审计（`4b0f86c`）

- 导入创建的每条工作项在 `work_item.created` 事件（审计与客户订阅/Webhook 投影）中附加 `origin: "import"` 和 `importId`；手工 `CreateRecord` 不含这两项字段。
- 自动化 `work_item.created` 触发器新增 `includeImported`（默认 `false`）：仅允许配置在 `work_item.created` 上（其他事件类型在 API JSON 校验与 store 校验均拒绝），在 `automationQueue` SQL 与 `automationTriggerMatches`（worker + 规则预演）两处同时过滤批量导入事件，避免数千条导入瞬间涌入自动化队列。
- 新增事件 `work_item.import_completed`（资源类型 `record_import`，载荷含 `importId`、`typeId`、`status`、`totalRows`、`createdRows`、`failedRows`、`skippedRows`）：按导入任务写入一条汇总审计，并在 `0001_baseline.sql` 新增 `project_customer_record_import_event`（接入 `project_customer_event`），仅当目标工作项类型为 `visibility = 'project'` 且无读权限组限制时向客户订阅公开，私密类型不外泄。
- 新增 `member_record_import_notifications` 表与站内通知类型 `record_import_completed`：导入过程不给执行人逐条发站内通知；任务在正常结束、取消或失败终止时给发起人（成员身份）发一条汇总通知，含计数与有错误/跳过行时的 `errorReportUrl`，并遵循当前项目成员资格可见性。
- 关键测试：
  - `TestRecordImportWorkItemCreatedOriginAndSummaryEventOnPostgres`
  - `TestRecordImportAutomationIncludeImportedOnPostgres`
  - `TestRecordImportCompletionNotificationAndNoPerAssigneeSpamOnPostgres`
  - `TestRecordImportBaselineSQLFunctionsOnPostgres`
  - `TestRecordImportAutomationAndNotificationAPI`

### 5. 来源格式抽象、OpenAPI 与文档（`0f774df`）

- 新增 `internal/store/record_import_source.go`，抽象 `recordImportSource` 接口（`Name`、`MatchHeaders`、`EvaluateMappings`、`ParseRow`）及注册表 `resolveRecordImportSource` / `SupportedRecordImportSources`，本阶段仅注册原生 `ones` 适配器；上传解析、映射更新、预览与后台执行统一经由来源适配器调度，后续扩展 Jira 或通用 CSV 只需新增适配器，无需改导入流程。
- 更新 `api/openapi.yaml`、`api/events.md` 与 `docs/rewrite-progress.md`，补齐全部路由、请求/响应 schema、事件契约、通知类型与自动化触发器字段，通过 `TestOpenAPIMatchesRegisteredRoutes`。
- 关键测试：
  - `TestRecordImportSourceRegistryOnlySupportsOnes`、`TestRecordImportOnesSourceAdapterRoundTrip`
  - `TestOpenAPIMatchesRegisteredRoutes`

## 三、授权判断点测绘

参照 `docs/authorization-survey.md` 第二节口径，列出阶段六全部新增入口、后台执行点、事件投影和通知读取点的授权规则与覆盖测试。

| 资源 / 操作 | HTTP / Store / Worker 入口 | 强制执行函数与现行规则 | 覆盖测试 |
|---|---|---|---|
| 导入模板下载 | `GET /open/v1/projects/{projectId}/record-import-template`<br>`Store.RecordImportTemplate` (`record_import_template.go`) | 路由 `authorizedForMemberOrApplication`；store 禁止 `actor.automation`；`authorizeRecordForm(..., write=true)` 校验活跃项目/空间、成员非 viewer 或应用持有 `work_items:write` + editor grant；`access.loadCreatableRecordType(..., false)` 校验目标类型创建权（含动作策略与成员/应用限制）；`loadRecordImportSchemaContext` 通过 `access.allowsFieldWrite` 过滤，模板仅输出调用者有写权限的列（应用另屏蔽成员专属内置列）。 | `TestRecordImportTemplateOnPostgres`<br>`TestRecordImportTemplateAndAlignedExportRoutes` |
| 可导入对齐导出 | `POST /open/v1/projects/{projectId}/records:export`<br>`Store.ExportRecords` (`record_export.go`) | 沿用既有 `ExportRecords` 权限路径：`work_items:read` / 项目成员可读、`recordVisibilitySQL` 行可见性、`allowsExport` 导出策略与字段读权限投影；`format=xlsx` 与 `importable=true` 仅改变输出编码与第 1 行字段 ID 表头，不放宽任何读写范围。 | `TestRecordExportFormatAndImportableAlignmentOnPostgres`<br>`TestRecordImportTemplateAndAlignedExportRoutes` |
| 创建导入会话（上传） | `POST /open/v1/projects/{projectId}/record-imports`<br>`Store.CreateRecordImport` (`record_import_sessions.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`authorizeRecordForm(..., write=true)` + `access.loadCreatableRecordType(..., false)`；记录发起人身份（`actor_member_id` 或 `actor_application_id`/`actor_installation_id`）；表头经 `loadRecordImportSchemaContext` 校验每列写权限，无写权或只读列直接标 `status="error"` 整列报错，不静默丢弃。 | `TestRecordImportPermissionsAndPrivacyOnPostgres`<br>`TestRecordImportSessionRoutes` |
| 查询导入会话 / 状态 | `GET /open/v1/projects/{projectId}/record-imports/{importId}`<br>`Store.RecordImport` (`record_import_sessions.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`authorizeRecordForm(..., write=false)`（应用需 `work_items:read`）；会话归属校验 `access.admin \|\| sessionActorMatches(actor, ...)`（非本人且非项目管理员返回 `404 record_import_not_found`，不暴露会话存在性）。 | `TestRecordImportPermissionsAndPrivacyOnPostgres`<br>`TestRecordImportSessionRoutes` |
| 修改列映射 | `PUT /open/v1/projects/{projectId}/record-imports/{importId}/mapping`<br>`Store.UpdateRecordImportMapping` (`record_import_sessions.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`writeProject(..., ApplicationScopeWorkItemsWrite)` 锁项目并校验写资格；仅发起人本人（`sessionActorMatches`）可改；复核 `loadCreatableRecordType` 并经来源适配器重评所有列写权限（未授权列报错）。 | `TestRecordImportPermissionsAndPrivacyOnPostgres`<br>`TestRecordImportSessionRoutes` |
| 预览导入校验 | `POST /open/v1/projects/{projectId}/record-imports/{importId}/preview`<br>`Store.PreviewRecordImport` (`record_import_sessions.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`authorizeRecordForm(..., write=true)` + `sessionActorMatches`（仅发起人）+ `loadCreatableRecordType`；引用已有父工作项、本地关联项、跨空间关联项时分别经 `access.requireRecordVisibility` 与 `crossSpaceAccessibleProjects` + 目标项可见性检查，**不可见工作项与不存在工作项统一返回 `record_not_found`**（无存在性侧信道）。 | `TestRecordImportPermissionsAndPrivacyOnPostgres`<br>`TestRecordImportParentReferencesAndCyclesOnPostgres` |
| 提交执行导入 | `POST /open/v1/projects/{projectId}/record-imports/{importId}:apply`<br>`Store.ApplyRecordImport` (`record_import_execution.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`pg_advisory_xact_lock` 串行租户并发检查；`projectRevisionForScope(..., ApplicationScopeWorkItemsWrite, true)` 锁项目并校验写权；仅发起人本人（`sessionActorMatches`）；锁内复核 `previewHash`/`configRevision`/`mappingRevision` 与 `loadCreatableRecordType(..., true)`；应用身份通过 `liveApplicationIdentityForActor` 捕获本次令牌 `actor_scopes` 供后台交集鉴权。 | `TestRecordImportExecutionStalePreviewCancelIdempotencyAndConcurrencyOnPostgres`<br>`TestRecordImportErrorReportReimportRoundTripAndAppExecutionOnPostgres` |
| 取消导入任务 | `POST /open/v1/projects/{projectId}/record-imports/{importId}:cancel`<br>`Store.CancelRecordImport` (`record_import_execution.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`writeProject(..., ApplicationScopeWorkItemsWrite)`；允许发起人本人或当前项目管理员（`access.admin \|\| sessionActorMatches`）取消，其他人返回 `404 record_import_not_found`。 | `TestRecordImportExecutionStalePreviewCancelIdempotencyAndConcurrencyOnPostgres` |
| 下载错误报告 | `GET /open/v1/projects/{projectId}/record-imports/{importId}/errors`<br>`Store.RecordImportErrors` (`record_import_execution.go`) | 路由 `authorizedForMemberOrApplication`；禁止 `actor.automation`；`authorizeRecordForm(..., write=true)`；允许发起人本人或项目管理员（`access.admin \|\| sessionActorMatches`），其他人返回 `404 record_import_not_found`。 | `TestRecordImportErrorReportReimportRoundTripAndAppExecutionOnPostgres` |
| 后台分批执行 | Worker `Store.RunNextRecordImport` (`record_import_execution.go`) | 每批在写事务内重建发起人 `Principal`（成员按实时 `tenant_members` + `project_members` 重验；应用通过 `recordImportAppInstallationAccess` 绑定当前 `tx`，实时查 `application_installations.revoked_at IS NULL` 与 `authorized_scopes ∩ actor_scopes`）；锁定目标项目与对端项目后重验 `projectRevisionForScope`、`loadCreatableRecordType`；每行经共享 `createRecordWithPipelineInTransaction` 执行全部字段写权、关联可见性、受众规则与动作策略；撤销安装或失去权限后任务立即终止。 | `TestRecordImportExecutionSharedCreateRecordParityOnPostgres`<br>`TestRecordImportErrorReportReimportRoundTripAndAppExecutionOnPostgres` |
| 自动化规则 `includeImported` | `PUT /open/v1/projects/{projectId}/automation-rules/{ruleId}`<br>`Store.PutAutomationRule` / `RunNextAutomation` / `PreviewAutomationRule` | 沿用既有直接项目管理员配置门禁；新增规则形状校验（`validateAutomationTriggerJSON`、`validateAutomationTriggerShape`、`validateMetricDigestAutomation`）限制仅 `work_item.created` 可设 `includeImported`；执行与预演均遵守 `includeImported` 开关与既有安装执行权。 | `TestRecordImportAutomationIncludeImportedOnPostgres`<br>`TestRecordImportAutomationAndNotificationAPI` |
| 客户事件 `work_item.import_completed` 与 `work_item.created` | `EventSubscriptionEvents` / Webhook<br>SQL `project_customer_event` → `project_customer_record_import_event` (`0001_baseline.sql`) | `work_item.created` 的 `origin`/`importId` 经既有 `project_customer_work_item_event` 公共行与受众校验后投影；`work_item.import_completed` 经 `project_customer_record_import_event` 校验会话存在、信封与计数字段一致，且要求目标类型 `visibility = 'project' AND cardinality(read_group_ids) = 0`（私密或受限类型只记内部审计，不进客户事件流）。 | `TestRecordImportWorkItemCreatedOriginAndSummaryEventOnPostgres`<br>`TestRecordImportBaselineSQLFunctionsOnPostgres` |
| 导入完成站内通知 | `GET /open/v1/me/notifications` / `MarkMemberNotificationRead`<br>`member_notifications.go` / `member_record_import_notifications.go` | 沿用成员专属门禁（拒绝应用）；入库仅写给活跃的发起成员（`actor_member_id`、未禁用且仍在项目内）；读取与标已读经 `memberNotificationVisibility` 实时复核项目活跃与当前项目成员资格（移出项目即不可见，会话过期级联删除后亦不可见）。 | `TestRecordImportCompletionNotificationAndNoPerAssigneeSpamOnPostgres`<br>`TestRecordImportAutomationAndNotificationAPI` |

## 四、1,000 行与 5,000 行导入粗测及前台并发更新延迟

测试环境：本机 PostgreSQL 17.7（`ones_test` 独立临时 schema，测完自动 `DROP SCHEMA`），单项目单类型（含 `__title`、`priority` 单选、`__assignees`、`__schedule`、`evidence` 文本 5 列），后台 worker 串行执行全部事务（包含搜索索引同步、事件与审计写入），通过临时 Go `-overlay` 夹具在持有 `.regress.lock` 期间独占运行，不改动仓库树。

### 4.1 批次 200 ms 时间预算改造前后对比（`cd95099`）

第一轮验收将后台执行批次由单纯 `100 行/批` 改为「`recordImportExecuteBatchSize = 100` 行或从拿到项目 `FOR UPDATE` 锁起 `recordImportBatchTimeBudget = 200 ms`，先到为准（每批至少处理 1 行）」；新增不依赖真实耗时的确定性测试 `TestRecordImportExecutionTimeBudgetResumesOneRowPerBatchOnPostgres`（注入时间预算 `0`，验证每批恰好处理 1 行且父行顺序、错误计数、断点续跑和无重复创建均正确）。

| 场景 | 版本 | 文件大小 | 上传（`Create`） | 预览（`Preview`） | 入队（`Apply`） | 后台执行（`RunNext`） | 批次数 | 单批均时 | 端到端总耗时 | 执行吞吐 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 行 CSV | 修改前（100 行/批） | 88,983 B | 140 ms | 2.397 s | 25 ms | 23.301 s | 10 | ~2.33 s | **25.863 s** | 42.9 rows/s |
| 1,000 行 CSV | 修改后（100 行 / 200 ms） | 88,983 B | 172 ms | 2.812 s | 16 ms | 28.057 s | 121 | **232 ms** | **31.057 s** | 35.6 rows/s |
| 1,000 行 XLSX | 修改前（100 行/批） | 30,272 B | 62 ms | 1.907 s | 9 ms | 23.724 s | 10 | ~2.37 s | **25.702 s** | 42.2 rows/s |
| 1,000 行 XLSX | 修改后（100 行 / 200 ms） | 30,272 B | 57 ms | 2.013 s | 11 ms | 22.808 s | 98 | **233 ms** | **24.889 s** | 43.8 rows/s |
| 5,000 行 CSV | 修改前（100 行/批） | 448,983 B | 215 ms | 10.907 s | 14 ms | 1m51.450 s | 50 | ~2.23 s | **2m2.586 s** | 44.9 rows/s |
| 5,000 行 CSV | 修改后（100 行 / 200 ms） | 448,983 B | 187 ms | 10.498 s | 11 ms | 1m51.869 s | 483 | **232 ms** | **2m2.565 s** | 44.7 rows/s |

### 4.2 5,000 行导入期间同项目前台更新延迟

同一项目内预建一条工作项，通过独立数据库连接对其连续执行 50 次普通 `UpdateRecord`：先在空闲状态采集基线，再在 5,000 行 CSV 后台导入启动并完成首批后连续执行 50 次更新（确认全部 50 次更新均在导入进行中完成：结束时导入进度为 `518 / 5,000`，窗口总耗时 `12.508 s`，后台完整导入共 `1m58.245 s` / 506 批）。

| 场景 | 样本数 | p50 | p95 | 最大值 | 均值 | 目标（p95） |
|---|---:|---:|---:|---:|---:|---|
| 空闲基线（无导入） | 50 | 19 ms | 58 ms | 86 ms | 25 ms | — |
| 5,000 行导入期间并发更新 | 50 | **240 ms** | **328 ms** | **378 ms** | 250 ms | ≤ 500 ms（达标） |

观察结论：
- 引入 200 ms 时间预算后，单批项目锁平均持有时间由 ~2.2–2.4 s 降至 **~232 ms**（降幅约 10×），而 5,000 行导入端到端总耗时几乎不变（`2m2.586 s` → `2m2.565 s`，吞吐稳定在 ~44.7 rows/s）。
- 5,000 行导入期间同项目连续 50 次前台更新的 `p95 = 328 ms`、`max = 378 ms`，稳定满足 `p95 ≤ 500 ms` 目标；PostgreSQL 锁队列在批次提交间隙有序让渡给前台写请求。

## 五、对阶段八的影响

1. **`Principal.recordImportApp` 事务绑定应用执行凭证**：
   - `Principal` 新增 `recordImportApp *recordImportAppAuthority`（持有当前 `tx` 与 Apply 时捕获的 `scopes`），是继 `automation`、`metricDigest`、`crossSpaceSync` 等之后的第 8 个系统标记。
   - 其形态符合 `plan-codex-authorization.md` 第二节第 4 条“安装主体＋事务内执行凭证”的方向，需在阶段八 A 第 6 步随其余系统标记一并收进统一的主体模型。
   - 撤权边界：应用访问令牌在 Apply 之后过期或单独被撤销，**不会**中止已排队的后台导入；只有应用安装本身被撤销（`application_installations.revoked_at IS NOT NULL`）、项目 grant 失效，或安装授权范围收窄导致 `authorized_scopes ∩ actor_scopes` 不再满足 `work_items:write` 时，后台导入才会中止。
2. **`project_customer_record_import_event` 客户事件公共类型判定**：
   - `0001_baseline.sql` 新增的 SQL 函数 `project_customer_record_import_event` 沿用了现有客户事件投影的公共类型条件 `kind.visibility = 'project' AND cardinality(kind.read_group_ids) = 0`，需在阶段八 A 第 4 步与其他客户事件公共投影函数一并收拢到共享公共范围判定中。
   - 生命周期边界：该函数直接关联 `record_import_sessions` 校验会话与计数；当导入会话 7 天过期并被物理删除后，对应的 `work_item.import_completed` 汇总事件将不再出现在客户订阅补拉结果里。

## 六、已知限制

1. **来源格式范围**：本阶段已抽象 `recordImportSource` 适配器层，但仅内置 `ones` 一种来源格式；外部系统（如 Jira、飞书项目原生导出、通用无约定 CSV）留待后续新增适配器。
2. **只新建、不覆盖**：批量导入只创建新工作项，不支持按工作项 ID 或编号匹配并更新已有记录；导出的文件回导也会生成新记录。
3. **硬性规模上限**：单次导入上限为 10 MB、5,000 数据行、200 列，超出直接拒绝，不做截断；需要导入更多数据时须拆分为多批。
4. **成员匹配口径**：成员字段与 `__assignees` 仅按成员 ID 或登录账号匹配，刻意不按显示名匹配（避免同名误指派）。
5. **应用身份限制**：与单条 `CreateRecord` 一致，应用发起的导入不支持设置负责人（`__assignees`）和流程角色分配等成员专属字段，且仅能导入允许应用创建的工作项类型；应用发起的导入不会生成成员站内通知，需通过轮询会话接口或订阅 `work_item.import_completed` 获取结果。
6. **会话过期清理**：`record_import_sessions` 默认记录 7 天 `expires_at` 并在读写/执行查询中过滤已过期会话（依赖 `ON DELETE CASCADE` 级联清理明细行与通知引用），当前尚未接入独立的定时物理清理任务来定期 `DELETE` 过期行，可在后续运维清理任务中统一补齐。
7. **错误报告口径**：任务未提交执行前，`GET .../errors` 输出预览校验不通过的行；提交执行（`queued_at IS NOT NULL`）后，输出执行阶段 `failed` 与 `skipped` 的行。
