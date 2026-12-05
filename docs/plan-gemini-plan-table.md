# 阶段三：计划表补齐（给 Gemini）

和 Codex 并行开发。Codex 做阶段二“评审管理补齐”，见 `plan-codex-review-management.md`。两边的分工和冲突规则见第六节。

## 一、项目背景（第一次接手请先读）

- Ones 是对标飞书项目的项目管理系统。后端用 Go 和 PostgreSQL，代码在 `backend/`。
- 现在只做后端，前端暂停。
- 必读文档：
  - `docs/codex-handoff-project-owned-config.md` 第二至四节：必须遵守的规则、环境与测试命令、已知的坑。**规则对你同样适用。**
  - `docs/next-phase-plan.md`：整体路线，本文是其中的阶段三。
  - `README.md`：本地运行和测试。
- 代码约定（照着现有代码写）：
  - 业务代码在 `backend/internal/store`，HTTP 接口在 `backend/internal/api`，路由在 `internal/api/server.go`。
  - 业务错误用 `invalid(code, 中文消息)`、`conflict(...)` 等函数构造，错误码用蛇形英文，消息用中文。
  - 写操作用事务；读取用 `RepeatableRead` 只读事务。权限检查在 store 层做。
  - 数据库只有一个文件 `internal/store/migrations/0001_baseline.sql`，直接改它，不写迁移。
  - 需要数据库的测试命名为 `*_integration_test.go`，用现有的 fixture 建租户、项目和工作项（见交接文档第四节）。
  - 每一步都要更新 `api/openapi.yaml`（有测试检查路由和 OpenAPI 是否一致）和 `docs/rewrite-progress.md`。

## 二、通用规则

- 不做兼容、回退和迁移，只改 `0001_baseline.sql`，数据库删了重建。
- 每一步单独开分支、单独提交，提交前跑全量回归：
  ```sh
  export ONES_TEST_DATABASE_URL='postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable'
  go test -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store/
  go test -p 1 -parallel 2 -count=1 -timeout 40m $(go list ./... | grep -v '/internal/store$')
  go vet ./...
  GOTOOLCHAIN=go1.25.0 go run honnef.co/go/tools/cmd/staticcheck@latest -checks U1000 ./...
  ```
  store 包一次大约 15 分钟。机器内存紧，不要一次跑 `go test ./...`。
- 不要提交到 master，也不要合并。
- 不要把用户的邮箱、姓名写进代码、提交信息或外部请求。

## 三、现状

- **计划表：** `GET/PUT /open/v1/projects/{projectId}/records/{recordId}/plan`，模型是 `RecordPlan` / `RecordPlanRow`（`internal/store/record_plan.go`）。行包括节点、任务和里程碑，带排期 `Schedule`（开始日期、截止日期、估时）、工期（工作日）、实际开始和结束时间。
- **依赖：**
  - 节点前序 `PredecessorIDs`；
  - 任务依赖 `TaskDependencies` 和活动依赖 `ActivityDependencies`，类型有 `finish_to_start`、`finish_to_finish`；
  - 跨项目依赖：`cross_project_plan_dependencies*`。
- **排期引擎：** 自动排期和联动调整在 `record_plan_schedule_engine.go`，依赖边是 `recordPlanScheduleEdge`，按工作日计算用 `workCalendarEvaluator`。另外还有计划草稿（`record_plan_draft*`）和撤销（`record_plan_schedule_undo.go`）。
- **企业日历：** `tenant_work_calendar.go`，包括工作日（周一到周日）、单日规则（某天上班或休息，可以重复）、标准日工时。**没有法定节假日数据**，节假日只能手工一条条加。
- **没有：** 关键路径、计划基线。

## 四、飞书的做法（参考）

- [项目基线管理](https://www.feishu.cn/content/0xtdyh0l)
- [计划表甘特图](https://www.feishu.cn/content/grqk0qn6)
- [计划表使用指南](https://www.feishu.cn/content/gr65y51b)
- [自动排期](https://www.feishu.cn/content/hqzulqdc)

要点：
- **基线：**
  - 工作项类型要先打开“启用基线管理”。
  - 创建方式有两种：发布计划表时勾选“创建基线”；或者在基线管理里手动创建，填写名称和描述。可以批量创建。
  - 每个工作项最多 10 个基线。
  - “基线编辑授权角色”可以新增、删除、编辑基线；没有这个权限的人也能选择已有的基线做对比。
  - 基线记录所有节点（包括子流程节点）的排期。
  - 对比的维度：开始时间、结束时间、工期、估分的偏差，节点增删，负责人，节点类型。可以按偏差筛选。
- **关键路径：**
  - 有依赖关系的一串任务，决定项目的最短工期，可以有多条。
  - 判定方法：后继开始 − 前序结束 > 0，说明有可宽延时间，前序就不是关键任务。
  - 依赖类型：FS、FF、SF。
- **节假日：** 标准日历在国内包含双休和法定节假日，海外只含双休。企业可以自定义日历。

## 五、需求

### 1. 地区节假日
- 新增平台级的**节假日日历**：
  - 按地区（例如 `CN`）和年份保存一组日期，每个日期标记为休息（法定节假日）或上班（调休补班），附带名称（如“国庆节”）。
  - 由平台管理员通过接口导入或替换某地区某年的数据。导入要校验：日期都在该年份内，不重复。
  - 仓库里附带一份中国大陆 2026 和 2027 年的数据文件，并提供一个导入命令或启动时的种子数据。不要在运行时访问外部网站。
- 企业日历新增 `holidayRegion`（可以为空）：
  - 选了地区后，判断某天是否上班的优先级是：企业单日规则 > 地区节假日 > 每周工作日。
  - 日历预览接口（现有的 `WorkCalendarPreview`）返回每一天的来源（`weekday` / `holiday` / `rule`）和节假日名称。
- 排期引擎、工期计算、自动化里按工作日计算的地方，全部通过 `workCalendarEvaluator` 读取合并后的结果。不要在别处另写一套判断。
- 某地区某年的数据缺失时，按“只有每周工作日”计算，日历预览要标记该年 `holidayDataMissing: true`，方便前端提示。
- 节假日数据变更后，已经排好的计划不自动重排（和修改企业日历的现有行为一致）。

### 2. 关键路径
- 在计划表读取结果里增加关键路径信息，由请求参数 `criticalPath=true` 开启（计算有成本，默认不算）。
- **计算方法：** 标准关键路径法（CPM）：
  - 图：计划表里有排期的行（节点、任务、里程碑）作为点；节点前序、任务依赖、活动依赖中参与排期联动的边（`scheduleLinked` 不为 false）作为边。直接复用排期引擎的边，不要另外拼。
  - 依赖类型：`finish_to_start`、`finish_to_finish`。时间单位是工作日，按企业日历计算。
  - 前推算出最早开始和最早完成，倒推算出最晚开始和最晚完成。项目结束时间取所有行最晚的计划结束日期。
  - **总时差** = 最晚开始 − 最早开始（工作日）。总时差 ≤ 0 的行是关键行；两个关键行之间、并且时差也为 0 的边是关键边。可以有多条关键路径。
  - 已完成的行：按实际结束日期参与计算，本身不标记为关键。
  - 没有排期的行不参与计算，返回 `criticalPath.skipped=true`。
  - 跨项目依赖：读者能读到的对端行作为固定的外部约束参与计算（按对端的计划日期），对端本身不出现在结果里。读不到的对端忽略，并在结果里标记 `partial: true`。
- **结果：**
  - 每行：`totalFloatWorkdays`、`critical`；
  - 关键边列表：`criticalEdges: [{predecessorId, successorId, kind}]`；
  - 汇总：项目结束日期、关键行数。
- **权限：** 只用读者能看到的行计算。如果有读者看不到的行，结果标记 `partial: true`，不能通过时差推断出隐藏行的存在或日期。
- **环：** 如果依赖有环（理论上排期引擎会阻止），返回 `409 plan_dependency_cycle`，并带上环上的行 ID（只包括读者能看到的）。
- 规模：单个计划表 2000 行以内，要在 200 毫秒内算完。加一个基准测试。

### 3. 计划基线
- 工作项类型的定义里新增：
  - `baseline.enabled`：是否启用基线；
  - `baseline.editorRoleIds`：能创建、改名、删除基线的项目角色。项目管理员始终可以。
  - 这些配置走项目定义的草稿和发布流程，模板导入时按现有规则改写角色引用。
- **创建：**
  - 方式一：手动创建，填写名称（1–60 字）和描述（最多 500 字）。
  - 方式二：发布计划草稿时带 `createBaseline: {name, description}`，在同一个事务里创建。
  - 每个工作项最多 10 个基线。满了就返回 `409 plan_baseline_limit`，不自动删除旧的。
  - 批量创建：传多个工作项 ID，每个单独判断权限和上限，返回每个工作项的结果（成功或错误码）。一次最多 50 个。
- **内容：** 创建时保存计划表所有行的快照：
  - 行 ID、类型（节点、任务、里程碑）、节点 ID 或任务工作项 ID、父行；
  - 计划开始和结束日期、计划工期（工作日）、估时；
  - 负责人 ID 列表、前序和依赖；
  - 计划表的版本号（`recordRevision`）和创建时间。
  - **不要**保存标题等可读内容的副本。读取时，标题和是否可见按读者**当前**的权限实时取（和通知底座“读取时按当前权限计算”的原则一致）。读者现在看不到的行，在基线里也不显示，并标记 `partial: true`。
  - 基线一旦创建，内容不能修改。只能改名称和描述，或者删除。
- **对比：** 新增对比接口，参数是基线 ID，或者两个基线 ID（基线和基线对比）。不传第二个就和当前计划对比。
  - 每行返回：
    - 状态：`added`（基线里没有）、`removed`（当前计划里没有了）、`changed`、`unchanged`；
    - 开始偏差、结束偏差、工期偏差（工作日，正数表示推迟）；
    - 估时的变化；
    - 负责人是否变化。
  - 支持筛选：只看有变化的行、按偏差阈值、按行类型。
  - 汇总：推迟的行数、提前的行数、新增和删除的行数、项目结束日期的偏差。
  - **权限：** 能读计划表的人就能读基线、做对比；创建、改名和删除需要第 3 点开头的编辑权限。
- 计划表读取时可以带 `baselineId`，在每一行附上该基线的计划日期，方便甘特图同时画两条。
- 工作项删除时，基线一起删除；归档时保留。
- 事件：`work_item.plan_baseline_created` 和 `work_item.plan_baseline_deleted`，事件正文只带 ID。

## 六、和 Codex 并行的规则

- **起点：** 等度量底座合并后，从最新的 master 拉分支。分支前缀用 `feature/plan-*`。
- **范围：** 你负责排期、依赖、日历、关键路径和基线。评审、结论、节点交付物、要素生成和门禁归 Codex，不要改 `record_plan_deliverable*`、`record_plan_generated_deliverable_projection.go`，也不要改结论相关的文件。
- **共享文件：** `0001_baseline.sql`、`api/openapi.yaml`、`server.go`、`record_plan.go`、`docs/rewrite-progress.md` 两边都会改：
  - 新表写在 `0001_baseline.sql` 末尾，加一段注释 `-- plan table (phase 3)` 标出来；
  - `RecordPlanRow` 只加你需要的字段，不要重排已有字段；
  - `rewrite-progress.md` 只在末尾追加。
- **交付前：** 先 rebase 到最新的 master，如果 Codex 的分支先合并了，以合并后的 master 为准，解决冲突后再跑一遍全量回归。

## 七、实施顺序与验收

| 步骤 | 内容 | 验收要点 |
|---|---|---|
| 1 | 地区节假日 | 导入校验；优先级（企业规则 > 节假日 > 每周工作日）；预览的来源和名称；缺少年份数据时的标记；排期引擎用上节假日（例如国庆假期跨过时工期正确） |
| 2 | 关键路径 | 两种依赖类型；多条关键路径；已完成的行；无排期的行；跨项目约束；`partial` 不泄露隐藏行；环的报错；2000 行的基准测试 |
| 3 | 基线的配置和创建 | 定义的草稿和发布；角色权限；10 个上限；随草稿发布创建（同一个事务）；批量创建 |
| 4 | 基线对比 | 四种行状态；三种偏差按工作日计算；基线和基线对比；筛选和汇总；读取时按当前权限过滤；计划表附带基线日期 |

## 八、给 Gemini 的指令

> 按 `docs/plan-gemini-plan-table.md` 实现计划表补齐（阶段三）。先读第一节列出的文档，规则和测试方法见 `docs/codex-handoff-project-owned-config.md` 第二至四节。
>
> 1. 先确认 master 已经包含度量底座（`feature/metrics-digests-export` 的 `b090767`），再开始。
> 2. 第七节共 4 步，按顺序全部做完，中间不用停下来等审核：
>    - 第 1 步从 master 拉新分支，之后每一步从上一步的分支拉，叠成一条线；
>    - 每一步单独提交，提交前跑全量回归（store 包单独跑，`-p 1 -parallel 2`），vet 和 staticcheck U1000 要干净。
> 3. Codex 同时在做评审管理，遵守第六节的分工和冲突规则。
> 4. 不要提交到 master，也不要合并。
> 5. 全部完成后，写 `docs/plan-table-review.md`，列出每一步的分支名、提交号、回归结果、基线变化、接口变化和验收测试名，交给 Claude 审核。
