# 计划表补齐（阶段三）交付审核

本次交付对应 `docs/plan-gemini-plan-table.md` 第五节与第七节。起点为包含度量底座（`b090767`）的 `master` 提交 `4cd18e6e40c77a800a9ae06a6e34b33ce6688f37`。四个阶段按顺序建立独立分支并叠成一条提交链，每个分支均独立通过全量 PostgreSQL 回归、`go vet` 与 Staticcheck `U1000`；`master` 保持原样未合并。

交付时再次核对 `master` 仍停留在 `4cd18e6`，无需 rebase；如阶段二（评审管理）后续先合入 `master`，再按第六节规则 rebase 后复跑回归即可。

最终验证树（`feature/plan-baseline-compare` HEAD `140d8e1`）：`6bc9f65cd85bf6fe17d5e76f6558c7aa163c7885`。

## 分支与全量回归

| 步骤 | 分支 | 提交 | PostgreSQL store | API 及其他后端包 | 静态检查 |
| --- | --- | --- | --- | --- | --- |
| 1 地区节假日 | `feature/plan-regional-holidays` | `e45adb2ce31e8ec92a2d36ed719b386a0763b1a2` | 671 项，1124.639 秒 | 286 项（API 93.685 秒） | `go vet` / `staticcheck U1000` 通过 |
| 2 关键路径 | `feature/plan-critical-path` | `d28e8df8d2648151c49a707930fd64cf64a5d788` | 673 项，1148.978 秒 | 288 项（API 96.625 秒） | `go vet` / `staticcheck U1000` 通过 |
| 3 基线配置与创建 | `feature/plan-baseline-config` | `9b816571072601e2205629fd7a893708d16c3b55` | 675 项，1242.119 秒 | 290 项（API 110.276 秒） | `go vet` / `staticcheck U1000` 通过 |
| 4 基线对比与计划表附带 | `feature/plan-baseline-compare` | `140d8e1930611cf97e727b5a54c42aebff23adb8` | 677 项，1153.406 秒 | 290 项（API 91.527 秒） | `go vet` / `staticcheck U1000` 通过 |

- 每步均按交接文档命令将存储层与其余后端包分开运行：`go test -mod=readonly -v -p 1 -parallel 2 -count=1 -timeout 40m`。
- 最终基线空库连续两次执行 `ones migrate` 验证通过：共 164 张表（含 `schema_migrations`）、55 个 SQL 函数全部通过 `SET LOCAL check_function_bodies = on` 重建校验，`internal/store/migrations/` 仅保留 `0001_baseline.sql` 一个文件，临时验证 schema 已清理。
- 第 2 步 2000 行合成计划性能基准 `BenchmarkRecordPlanCriticalPath2000Rows` 实测 `1.91 ms/op`（`1909126 ns/op`，`1397287 B/op`），远低于 200 ms 上限。

## 数据库基线与事件变化

所有新增表与约束统一追加在 `backend/internal/store/migrations/0001_baseline.sql` 末尾的 `-- plan table (phase 3)` 区块内，不新增迁移文件：

| 步骤 | 基线变化 |
| --- | --- |
| 1 | 新增 `platform_admins`（平台管理员）、`platform_holiday_calendars`（地区+年份主表，带地区格式、年份范围和修订号约束）、`platform_holiday_calendar_days`（日期+工作日标记+名称，约束日期落在当年且唯一）；为 `tenant_work_calendar_revisions` 追加 `tenant_work_calendar_holiday_region_check` 校验 `settings->>'holidayRegion'`。新增内置数据文件 `internal/store/builtin_holidays/CN-2026.json`、`CN-2027.json`，在 `store.Migrate` 中幂等灌入（`ON CONFLICT DO NOTHING`）。 |
| 2 | 无表结构变更。 |
| 3 | 新增 `record_plan_baselines` 表及 `record_plan_baselines_by_record` 索引（UUIDv7 主键、名称 1–60 字、描述 ≤500 字、`rows` JSONB 数组且不保存标题文本、外键 `ON DELETE CASCADE` 至 `records`）。工作项软删除（`record_recycle_bin.go`）同事务删除所属基线，归档保留。注册公开领域事件 `work_item.plan_baseline_created` 与 `work_item.plan_baseline_deleted`（载荷仅含 `baselineId`），同步更新 `api/events.md`。 |
| 4 | 无表结构变更。 |

## 接口与 OpenAPI 变化

| 步骤 | 接口及 OpenAPI 契约变化 |
| --- | --- |
| 1 | 新增 `GET /open/v1/holiday-calendars`、`GET/PUT/DELETE /open/v1/holiday-calendars/{region}/{year}`；`TenantWorkCalendarSettings` 增加 `holidayRegion`；`POST /open/v1/tenant/work-calendar:preview` 响应增加 `holidayRegion`、`holidayDataMissing`、`missingHolidayYears` 及逐日 `source`（`weekday`/`holiday`/`rule`）和 `holidayName`。新增运维命令 `ones grant-platform-admin` 与 `ones import-holidays`。 |
| 2 | `GET /open/v1/projects/{projectId}/records/{recordId}/plan` 增加查询参数 `criticalPath=true`；`RecordPlan` 与 `RecordPlanRow` 末尾追加 `criticalPath` 字段（`RecordPlanCriticalPath`、`RecordPlanRowCriticalPath`、`RecordPlanCriticalEdge`）；`Error` 补充可选 `details` 以在 `409 plan_dependency_cycle` 返回仅含可见行的 `details.rowIds`。 |
| 3 | `ProjectWorkItemType` 增加 `baseline`（`ProjectWorkItemBaselinePolicy`: `enabled`、`editorRoleIds`）；`POST /open/v1/projects/{projectId}/records/{recordId}/plan/draft:publish` 增加可选 `createBaseline` 请求字段与 `baseline` 响应字段；新增 6 个路由：`GET/POST /open/v1/projects/{projectId}/records/{recordId}/plan/baselines`、`GET/PATCH/DELETE /open/v1/projects/{projectId}/records/{recordId}/plan/baselines/{baselineId}`、`POST /open/v1/projects/{projectId}/plan-baselines:batch-create`。 |
| 4 | 新增 `POST /open/v1/projects/{projectId}/records/{recordId}/plan/baselines:compare`（支持单基线对当前计划、双基线互比及 `changedOnly`/`minVarianceWorkdays`/`rowKinds` 筛选）；`GET /open/v1/projects/{projectId}/records/{recordId}/plan` 增加查询参数 `baselineId`，`RecordPlan` 追加 `baseline`/`baselinePartial`，`RecordPlanRow` 末尾追加 `baselineSchedule`。 |

## 验收测试入口

| 步骤 | 测试文件与用例名 | 覆盖要点 |
| --- | --- | --- |
| 1 | `internal/store/platform_holiday_calendar_test.go`：`TestBuiltinHolidayCalendarsAreValid`、`TestWorkCalendarEvaluatorPrecedence` | 内置 CN 2026/2027 数据校验；企业规则 > 节假日 > 每周工作日优先级 |
| 1 | `internal/store/platform_holiday_calendar_integration_test.go`：`TestPlatformHolidayCalendarAndPreviewOnPostgres`、`TestRecordPlanScheduleUsesRegionalHolidaysWithoutAutoRescheduleOnPostgres` | 平台管理员鉴权、年份/重日校验、预览来源/节假日名/缺年标记、排期跨 2026 国庆假期自动跳过与补班计算、节假日变更不重排已有计划 |
| 1 | `internal/api/holiday_calendar_test.go`：`TestHolidayCalendarTransportAndValidation`、`TestHolidayCalendarOpenAPI` | 严格 JSON 校验、路由、OpenAPI 契约与 `holidayRegion` 传输校验 |
| 2 | `internal/store/record_plan_critical_path_test.go`：`TestComputeRecordPlanCriticalPathCases`、`BenchmarkRecordPlanCriticalPath2000Rows` | FS/FF、多条关键路径、已完成行实际结束日期且非关键、无排期行 `skipped=true`、环报错 `409 plan_dependency_cycle`、2000 行 <200ms（实测 1.91ms） |
| 2 | `internal/store/record_plan_critical_path_integration_test.go`：`TestRecordPlanCriticalPathOnPostgres` | 默认不计算、隐藏子任务置 `partial=true` 不泄露日期/时差、可见与不可见跨项目对端约束、数据库环依赖报错 |
| 2 | `internal/api/record_plan_critical_path_test.go`：`TestRecordPlanCriticalPathTransport`、`TestRecordPlanCriticalPathOpenAPI` | `criticalPath` 查询参数校验、`details.rowIds` 错误透传、OpenAPI 契约 |
| 3 | `internal/store/record_plan_baselines_integration_test.go`：`TestRecordPlanBaselineConfigAndLifecycleOnPostgres`、`TestRecordPlanBaselineDraftPublishAndBatchCreateOnPostgres` | 定义校验与模板导入角色改写、管理员与角色权限、10 个上限 `409 plan_baseline_limit`、库内无标题快照与读取实时权限过滤 `partial=true`、归档保留与删除清理、创建/删除事件、草稿发布同事务建基线与失败回滚、批量创建逐项独立裁决 |
| 3 & 4 | `internal/api/record_plan_baselines_test.go`：`TestRecordPlanBaselineTransportAndValidation`、`TestRecordPlanBaselineOpenAPI` | 基线 CRUD、批量创建、草稿发布 `createBaseline`、基线对比与 `plan?baselineId=` 传输校验及 OpenAPI 契约 |
| 4 | `internal/store/record_plan_baseline_compare_test.go`：`TestComputeRecordPlanBaselineComparison` | `added`/`removed`/`changed`/`unchanged` 四种状态、工作日开始/结束/工期偏差、估时与负责人变更、筛选条件与汇总统计 |
| 4 | `internal/store/record_plan_baseline_compare_integration_test.go`：`TestRecordPlanBaselineCompareAndOverlayOnPostgres` | 基线对当前计划、基线对基线、筛选汇总、读取按当前权限过滤且隐藏任务不泄露到 `projectEndVarianceWorkdays`、计划表同时启用 `criticalPath=true&baselineId=...` |

## 取舍与并行分工核对

- **平台管理员边界**：现有代码仅有 `tenant_admins`，本次新增 `platform_admins(user_id)` 表及 `ones grant-platform-admin` 运维命令，确保只有平台管理员可读写全平台节假日数据，普通租户管理员、普通成员与应用身份均返回 `403 platform_admin_required`。
- **工作日索引加速**：关键路径与基线对比共用 `workdayCalendarIndex` 一次性构建 `[minDate, maxDate]` 的工作日序号映射，所有前推/倒推与工作日偏差均为 O(1) 整数运算，兼顾节假日准确性与 2000 行规模毫秒级响应。
- **基线快照不存可读文本**：`record_plan_baselines.rows` 仅存结构化标识、日期、工期、估时、负责人与依赖；读取和对比时按读者当前权限实时解析标题、过滤不可见行并清理依赖列表中的不可见引用，标记 `partial: true`。
- **与阶段二（Codex 评审管理）冲突边界核对**：未改动任何 `record_plan_deliverable*`、`record_plan_generated_deliverable_projection.go` 或评审结论相关文件；`0001_baseline.sql` 仅在末尾 `-- plan table (phase 3)` 追加；`RecordPlanRow` 仅在结构体末尾追加 `CriticalPath` 与 `BaselineSchedule`，未重排任何已有字段；`docs/rewrite-progress.md` 仅在末尾追加。

## 审核修复

针对 Claude 初审提出的 4 项意见，在 `feature/plan-baseline-compare` 上新增修复提交 `86994be316f34e50278a2fd5d51ca923440d0986`（最终复审验证树：`b1068fcf34a3ae7440a604559a42660a2062a6fa`）：

1. **【必须】校准 `internal/store/builtin_holidays/CN-2027.json`（国办发明电〔2026〕10号）**：
   - 逐条核对 2027 年全部七个节假日共 34 条日期：
     - 元旦：`01-01`～`01-03` 放假（3 天）；
     - 春节：补上 `02-13`（周六），`02-05`～`02-13` 放假调休（9 天），`01-31`、`02-14` 上班；
     - 清明节：`04-03`～`04-05` 放假（3 天）；
     - 劳动节：`05-01`～`05-05` 放假调休（5 天），`05-08` 上班；
     - 端午节：删掉 `06-06`（补班）、`06-10`、`06-11`（假期），仅保留 `06-09`（周三）放假 1 天；
     - 中秋节：`09-15`（周三）放假 1 天；
     - 国庆节：`10-01`～`10-07` 放假调休（7 天），`09-26`、`10-09` 上班。
   - 在 `TestBuiltinHolidayCalendarsAreValid` 中补充对 2027 年条数、春节 `02-13` 与端午仅 `06-09` 的显式断言。

2. **【必须】基线投影兼容已软删除（回收站）任务**：
   - 在 `internal/store/record_access.go` 新增 `recordVisibilityAnyDeletionSQL`（保留全部类型/权限组/参与者/可见性规则，不附带 `deleted_at IS NULL`）。
   - `internal/store/record_plan_baselines.go` 的 `projectStoredPlanBaselineRows` 改为查询 `records` 中所有存在行并同步计算可见性：已移入回收站的任务若按当前规则对读者可见，仍在基线中显示实时标题，从而在基线对比中正确标为 `removed`；对无权查看的受限任务即使删除也不显示；仅当记录已从 `records` 彻底物理清除时才隐藏并置 `partial: true`。
   - 在 `TestRecordPlanBaselineCompareAndOverlayOnPostgres` 补充回归：建基线 → 软删除公开任务和受限任务 → 普通读者对比中公开已删任务标为 `removed` 且受限已删任务不出现、管理员均可见为 `removed`；彻底物理清除任务后即使管理员也标记 `partial: true` 且省略该行。

3. **【建议】`partial` 改为按读者权限范围判定（对齐度量底座 `permissionFiltered`）**：
   - 删除 `hasHiddenRecordPlanDescendants` 全量未过滤计数查询，消除「可见数 ≠ 实际数」带来的隐藏行存在性探测。
   - 关键路径（`record_plan_critical_path.go`）、基线读取（`record_plan_baselines.go`）与基线对比（`record_plan_baseline_compare.go`）统一改为：`!access.admin || access.actor.IsApplication()` 即标记 `partial: true`（跨项目依赖对非对端项目管理员同样按 `!peerAccessible || !peerAdmin` 置 `partial: true`），不再依赖是否实际存在隐藏行；计划表截断（`truncated`）与基线记录物理清除仍照实标记 `partial: true`。
   - 同步更新 `api/openapi.yaml` 中四处 `partial` / `baselinePartial` 描述，并更新 `TestRecordPlanCriticalPathOnPostgres` 与 `TestRecordPlanBaselineCompareAndOverlayOnPostgres` 断言。

4. **【规则】内联 `tenant_work_calendar_holiday_region_check` 约束**：
   - 从 `0001_baseline.sql` 末尾移除 `ALTER TABLE tenant_work_calendar_revisions ADD CONSTRAINT tenant_work_calendar_holiday_region_check ...`，直接写进 `CREATE TABLE tenant_work_calendar_revisions` 定义体内。

**复审回归结果（提交 `86994be` / 树 `b1068fcf34a3ae7440a604559a42660a2062a6fa`）**：
- PostgreSQL `internal/store`：677 项通过，0 失败（1281.847 秒）。
- API 及其他后端包：290 项通过，0 失败（`internal/api` 116.748 秒）。
- `go vet ./...` 与 Staticcheck `U1000` 均干净通过。
- 空库连续两次执行 `ones migrate` 与 `SET LOCAL check_function_bodies = on` 验证通过（164 张表、55 个 SQL 函数、1 条迁移记录 `0001_baseline.sql`），临时验证 schema 已清理。`master` 仍保持 `4cd18e6` 未合并。
