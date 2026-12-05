# 阶段六：工作项批量导入（给 Gemini / Antigravity CLI）

Codex 刚交付阶段二“评审管理”（待审核），Antigravity 桌面端在做阶段四“性能与规模基准”。本阶段和它们并行，分工见第六节。

## 一、背景

- 项目背景、代码约定、测试方法见 `plan-gemini-plan-table.md` 第一、二节，以及 `codex-handoff-project-owned-config.md` 第二至四节。
- 以往审核发现的问题，这次请注意：
  1. **外部资料要按官方来源核对，不能凭推测写。**
  2. **按权限过滤的结果，不能暴露“有被隐藏的数据”。**
  3. **不要复制粘贴现有逻辑。** 要复用现有函数的行为，就抽出公共部分。
- 现状：
  - 只有导出，没有导入。导出是同步的 CSV，最多 500 条（`internal/store/record_export.go`，接口见 `internal/api/server.go`）。
  - 已有“预览 + 应用”的批量模式：`record_batch_update.go` 等，带 `previewHash`、配置修订号和幂等键。导入沿用这个模式。
  - 单条创建是 `Store.CreateRecord`（`internal/store/records.go`），包含必填校验、默认值、日期规则、工作流初始状态、事件、审计。**导入的每一行必须走同一套创建规则**，不能另写一份；如果现有函数不适合批量调用，就把它拆成“校验 / 规划”和“写入”两部分，单条创建和导入共用。
  - 已有后台任务的写法可参考：`cross_space_sync_jobs`、`project_workflow_upgrade_jobs`。

## 二、飞书项目的做法（参考）

- [飞书项目的批量操作](https://www.feishu.cn/content/1j1aowmc)、[空间信息设置 FAQ](https://www.feishu.cn/content/2lj7g0qq)、[工作项高级配置](https://www.feishu.cn/content/se3xal6e)
- 要点：
  - 由空间管理员在空间配置里用“Excel 导入”，支持需求、缺陷、版本、迭代和自定义工作项；
  - 可以下载按当前空间配置生成的模板；上传文件的表头只要是模板的子集即可，但必须带字段 ID；
  - 多选字段的多个值用 `|` 分隔；
  - 只新建，不覆盖已有数据；导入后创建时间就是导入时间；
  - 官方建议每次 500 条以内。

## 三、通用规则

- 不做兼容、回退和迁移，只改 `0001_baseline.sql`。新表写在 baseline 末尾，用 `-- record import (phase 6)` 注释标出来。
- 每一步单独开分支、单独提交。提交前跑全量回归（store 包单独跑，`-p 1 -parallel 2`），`go vet` 和 staticcheck U1000 要干净。
- 不要提交到 master，也不要合并。
- 机器内存紧：解析文件要流式处理，不要把整个文件和全部行同时攒在内存里。

## 四、需求

### 1. 模板与文件解析
- 支持 `.xlsx` 和 `.csv`（UTF-8，可带 BOM）。xlsx 用 `github.com/xuri/excelize/v2` 的流式读写。
- **模板下载**：`GET /projects/{id}/record-import-template?typeId=...&format=xlsx|csv`
  - 第 1 行是字段 ID（内置列沿用导出的 `__title`、`__assignees`、`__schedule` 等），第 2 行是字段名称，从第 3 行开始是数据；
  - 只包含读者能写的字段；
  - xlsx 模板里给单选、多选字段加下拉校验，给第 1 行加保护提示，可选值放在隐藏的 sheet。
- **导出与导入对齐**：导出增加 `format=xlsx`，并且可以选择“导出为可导入格式”（带字段 ID 行），导出的文件改几列后能直接导回来（只新建）。
- **上传文件的表头**：第 1 行是字段 ID 就按 ID 匹配；不是的话按第 1 行的唯一字段名称匹配，名称重复或者找不到就报列错误。上传的列只要是模板的子集即可。
- **上限**：文件 10 MB；每次 5000 行；200 列。超出直接拒绝，不要截断。

### 2. 导入会话：上传、映射、预览
- `POST /projects/{id}/record-imports`（multipart：文件 + `typeId`）创建导入会话。解析结果逐行存进数据库，不保留原文件；会话 7 天后清理。
- `GET /projects/{id}/record-imports/{importId}` 返回列和字段的映射、每列的识别结果。
- `PUT .../mapping` 修改映射：某列对应哪个字段，或者忽略。
- `POST .../preview` 逐行校验，不写入，返回：
  - 可创建的行数、有错误的行数；
  - 每个错误的行号、列、错误码、说明；
  - `previewHash` 和当时的配置修订号。
- **值的解析，每种字段类型都要有测试：**
  - 文本、数字、日期和日期时间（接受 `2026-12-01`、`2026/12/01`，以及 xlsx 的日期单元格）、布尔（是/否、true/false）；
  - 单选、多选按选项名称或选项 ID 匹配，多选用 `|` 分隔；
  - 成员按成员 ID 或登录账号匹配，**不按显示名匹配**（同名太常见）；
  - 排期是“开始 ~ 结束”；
  - 关联工作项字段按工作项 ID；
  - 公式、自动计算、只读的字段不能导入，列直接报错。
- **父子层级**：可以有一列 `__parent`，填已有工作项的 ID，或者填本文件里另一行的行号（写成 `#12`）。行号引用要检查循环和层级规则，被引用行有错时，引用它的行也报错。
- **权限**：
  - 需要对该工作项类型有创建权限，并且对每个导入列都有写权限；
  - 没有写权限的列整列报错，不能静默丢弃；
  - 应用身份按授权范围；
  - 引用已有工作项（父工作项、关联字段）时，读者看不到的工作项和不存在的工作项**报同一个错**，不能暴露它是否存在。

### 3. 执行导入（后台任务）
- `POST .../apply`，带 `previewHash` 和幂等键。配置修订号或映射变了，返回 409，要求重新预览。
- 在后台任务里分批执行（每批 100 行一个事务），任务可以从中断处继续：每一行的结果都落库，同一行不会建两次。
- 行级失败（比如执行时被其他人改了配置以外的数据导致校验不过）记到该行，不影响其他行；全部失败时任务状态为失败。
- 行号引用的父子关系：先建父，再建子；父行失败，子行跳过并注明原因。
- **任务状态**：`GET .../record-imports/{importId}` 返回进度（总数、已创建、失败、跳过）和状态（`pending`、`running`、`succeeded`、`partially_succeeded`、`failed`、`canceled`）；可以取消，已创建的保留。
- **错误报告**：`GET .../errors?format=csv|xlsx` 下载原始行加一列错误说明，修改后可以直接重新导入。
- **并发**：每个项目同时最多 1 个运行中的导入任务，每个租户最多 3 个。

### 4. 事件、自动化和通知
- 每条导入的工作项照常发 `work_item.created` 事件（开放平台、Webhook 需要），事件里带 `origin: "import"` 和 `importId`。
- 自动化的“工作项创建”触发器默认**不**对导入的工作项生效，避免几千条规则执行一起涌入；规则可以配置 `includeImported: true` 打开。
- 不给导入工作项的执行人逐条发站内通知；导入完成时给发起人发一条通知，包含结果计数和错误报告链接。
- 审计按导入任务记一条汇总，每条工作项的创建照常有记录，带 `importId`。
- 新增事件 `work_item.import_completed`。

### 5. 为以后的“从其他系统迁移”留扩展点
- 列映射这一层抽象成“来源格式”：本阶段只有 `ones`（本系统模板）这一种。以后加 Jira、CSV 通用格式时，只需要新增来源格式，把它的列和值翻译成本系统字段，不改导入流程。
- 不需要实现其他来源格式。

## 五、实施顺序与验收

| 步骤 | 内容 | 验收要点 |
|---|---|---|
| 1 | 模板、文件解析、导出对齐 | xlsx 和 csv 的流式解析；ID 表头和名称表头；上限；导出的文件可以导回 |
| 2 | 导入会话：映射和预览 | 每种字段类型的解析；`__parent` 行号引用和循环；写权限按列报错；不可见与不存在同一个错误 |
| 3 | 后台执行 | 和单条创建共用规则（测试覆盖必填、默认值、日期规则、初始状态）；中断后继续不重复；409 重新预览；取消；错误报告可以重新导入；并发上限 |
| 4 | 事件、自动化、通知、审计 | `origin` 和 `importId`；自动化默认不触发、配置后触发；完成通知；`work_item.import_completed` |
| 5 | 来源格式抽象、OpenAPI、文档 | 只有 `ones` 一种来源格式；OpenAPI 和 `docs/rewrite-progress.md` 更新 |

## 六、和其他并行任务的规则

- **起点**：从最新的 master 拉分支，分支前缀用 `feature/import-*`。
- **不要改**评审相关的文件（`record_plan_deliverable*`、`record_plan_generated_deliverable_projection.go`、结论和要素相关的文件）。
- 阶段四会在 baseline 末尾加索引，你在末尾加导入的表，各自用注释分节，rebase 时两段都保留。
- **交付前**：先 rebase 到最新的 master，再跑一遍全量回归。

## 七、给 agy 的指令

> 按 `D:\workspace\Bubble\ones\docs\plan-agy-record-import.md` 实现阶段六“工作项批量导入”。代码在 `D:\workspace\Bubble\ones\backend-import` 里改（这是独立的 git worktree，当前在 master 上，detached），不要动其他目录的代码。文档在 `D:\workspace\Bubble\ones\docs`。
>
> 1. 先读第一节的三点注意事项和现状。
> 2. 第五节共 5 步，按顺序全部做完，中间不用停下来等审核：第 1 步从 master 拉新分支，之后每一步从上一步的分支拉；每一步单独提交，提交前跑全量回归，vet 和 staticcheck U1000 要干净。
> 3. 测试数据库：`ONES_TEST_DATABASE_URL=postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable`。staticcheck 用 `GOTOOLCHAIN=go1.25.0 <路径>/staticcheck.exe -checks U1000 ./...`。
> 4. 不要提交到 master，也不要合并。
> 5. 全部完成后，写 `docs/record-import-review.md`，列出每一步的分支名、提交号、回归结果和关键测试名，交给 Claude 审核。
