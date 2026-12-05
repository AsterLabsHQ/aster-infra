# 交接：项目自有配置的后续步骤（给 Codex）

需求原文：`D:\workspace\Bubble\ones\docs\project-owned-configuration.md`（下称“需求文档”）。本文不重复需求，只写接手需要知道的现状、规则、每一步从哪里下手，以及怎么验收。

## 一、现状

需求文档第十二节的实施顺序里，第 1～3 步已经完成。另外加做了“建项必须指定空间”这一步。

- 代码在 `D:\workspace\Bubble\ones\backend`（git 仓库根目录就是 `backend`）。这两次提交原来在分支 `feature/project-owned-config` 上。
- 已有两次提交：
  - `951930e Make projects own their full definition`：核心切换。
  - `7932907 Require a space when creating a project`：不传 `spaceId` 返回 400 `project_space_required`；空间成员（含管理员）可以建项。
- 这两次提交已经和 master 上 Codex 的 `0520e4b`（评审要素钉住流程版本）合并到 master，合并提交 `719b8b3`。合并时做过的调整：
  - 0004 迁移合进了 baseline；
  - Codex 的测试改成“用项目定义建项、发布新项目定义”，不再“采用空间版本”。
- 之后每一步从 master 拉新分支，例如 `feature/template-upgrade`。**不要直接提交到 master。**
- 进度记录在 `D:\workspace\Bubble\ones\docs\rewrite-progress.md`，每完成一步都要更新。

### 已经成立的模型
- **项目定义：**
  - 每个项目的完整定义存在 `project_config_revisions.definition`（jsonb），包括类型、字段、角色、流程、表单、关系。
  - 每次发布产生一个新的项目版本。
  - 只有修改了定义的发布才带 `definition_draft_revision`；只改模块等项目层内容的发布不带。
- **定义草稿：** 按项目编辑，代码在 `project_definition*.go`。发布时总会先跑预览。
- **模板：**
  - 建项时把模板复制进项目，只复制一次。
  - 项目上记着来源：`projects.template_id` / `template_revision`。这就是第五节模板升级的基线。
  - 模板的定义版本号固定为 0，编辑进度看草稿版本号。
- **内置模板：** 放在 `internal/store/builtin_templates/*.json`。`blank` 是空定义，这一点用户已经确认。
- **空间：** 空间就是部门，有空间管理员、空间成员和用户组，还有自己的审计表 `space_audit_events` / `space_event_outbox`。空间里不放任何工作项定义。
- **跨空间关联：** 项目对项目，两端都必须是具体项目。审计事件写到两端项目（`project.cross_space_*`）。
- **`PUT /configuration`：** 请求体是 `ProjectContent`，只包含模块、任务模板、自动化模板和编号系列。

## 二、必须遵守的规则（用户明确要求）

1. **不做任何兼容、回退或迁移。**
   - 数据库需要改时，直接改 `internal/store/migrations/0001_baseline.sql`，删库重建，不写迁移脚本，不转换旧数据。
   - `migrations` 目录里只有 `0001_baseline.sql` 一个文件，**不要新增 `0002_xxx.sql` 这类迁移文件**。原来的 0002、0003 和 Codex 新增的 0004 都已经合进 baseline 并删除。
   - 加列、加约束，直接写进对应的 `CREATE TABLE`。新表引用的主键、唯一约束如果是在文件后面才用 `ALTER TABLE` 加的，新表就放在文件末尾。
   - baseline 改了以后，已有的数据库会因为校验和不一致而拒绝启动，这是预期行为：删库重建即可。
   - 被取代的表、字段、接口、代码和测试，在同一次改动里删掉。
   - 不要为“旧客户端”“旧数据”保留任何分支。
   - 用户原话：“不需要回退，兼容任何旧数据，要是数据库需要更新直接删除重建就好，就是这么暴力”。
2. **每一步单独提交。** 全量回归通过后才能提交。
3. **不要直接提交到 master，也不要自己合并。** 每一步在单独的分支上提交，交给 Claude 审核，用户确认后再合并。
4. **新功能先对照新模型。** 不要再用这些已删除的概念：空间发布版本（`SpaceReleaseRevision`、`AdoptProjectSpaceRelease`、`SpaceDraft`）、模板同步、定义来源。要拿项目定义，读 `project_config_revisions.definition`，或者用 `loadProjectDefinition`。
5. **命名：**
   - 界面上：空间级的叫“空间设置”，项目级的叫“项目设置”，其中定义部分叫“工作项配置”。
   - 代码里：新代码不要再用 `Space*` 给项目级定义命名。
6. **隐私：** 不要把用户的邮箱、姓名写进代码、提交信息或外部请求。

## 三、环境与测试（Windows）

- **Python：** `python` 命令是个空壳，要用 `py -I`。
- **换行符：** 很多文件是 CRLF。直接 `gofmt -l` 会把它们全部报出来，格式化时要保留每个文件原来的换行符。
- **测试库：** `postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable`，就在开发用的容器 `ones-postgres-1` 里，库名 `ones_test`。每个测试会在里面建一个临时 schema，跑完自动删除。开发库是同一实例里的 `ones`，不要拿它跑测试。集成测试通过环境变量 `ONES_TEST_DATABASE_URL` 启用，不设这个变量时只跑单测。
- **内存：** 机器内存紧，一次 `go test ./...` 跑全部会被杀掉。按下面的方式分开跑：
  ```sh
  export ONES_TEST_DATABASE_URL='postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable'
  go test -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store/          # 约 13 分钟
  go test -p 1 -parallel 2 -count=1 -timeout 40m $(go list ./... | grep -v '/internal/store$')
  ```
- **静态检查：**
  - `go vet ./...` 要干净。
  - staticcheck 的 U1000（无用代码）要清零。用 go1.25 编译：`GOTOOLCHAIN=go1.25.0 go run honnef.co/go/tools/cmd/staticcheck@latest -checks U1000 ./...`。
- **schema 改动后：** 在空库上加载一遍 baseline，确认没有报错。PL/pgSQL 函数体要用 `SET check_function_bodies = on` 重新创建一遍，这样才能发现函数里引用了已删除的列或函数。

## 四、已知的坑

- **SQL 别名不要用 `definition`。** `project_config_revisions` 现在有一列叫 `definition`。在同一个查询或外层查询里，把 `jsonb_array_elements(...)` 的结果起别名为 `definition`、却不写列名时，PostgreSQL 会把 `definition` 解析成这一列。这个问题导致过两个 bug：工作项编号从不分配，停留时长查不到状态。别名一律写成 `xxx(item)` 这种带列名的形式，引用时也带上前缀。
- **一个工作项可以通过多条跨空间关系关联来源**（每个对端项目一条）。门禁和唤醒逻辑要按工作项所有关系整体判断，参考 `cross_space_flow_prerequisite.go` 和 `cross_space_flow_target_wakeup.go`。
- **store_test 的测试 fixture：**
  - `definition_fixtures_integration_test.go`：
    - `createProjectFromDefinition`：从定义建项。
    - `publishProjectDefinition`：发布项目定义。
    - `editProjectDefinition`：修改项目定义。
    - `reviseWorkflow`：让流程产生结构变化。光改流程名称不算定义变化，不会触发流程迁移。
  - `legacy_types_fixtures_integration_test.go`：`legacyDefinition` / `publishLegacyConfig` 把旧式 `[]Type` 描述转成项目定义，再走真实的发布路径。
  - `project_space_fixtures_integration_test.go`：`createProjectInOwnSpace` / `previewProjectInOwnSpace` 给没指定空间的测试建一个和项目同名的空间，同名的会复用。
  - 名字里的 `space…` / `legacy…` 都是旧叫法，第 7 步统一改名（见下）。

## 五、待做事项（按顺序）

### 第 0 步：只发布模块也会让跨空间同步失效（小修，先做）
- **问题：** 跨空间同步用两端项目的 `current_config_revision` 作为“定义版本”。代码在：
  - `cross_space_sync_queue.go` 的 `crossSpaceSyncEpochSQL`；
  - 各个 `*Catalog.revision`；
  - `cross_space_node_sync_configuration.go` 里的 `ExpectedDefinitionRevision`。

  只发布模块、不改定义，这个版本号也会变。结果已排队的同步任务被判为过期，节点同步配置也要求重新确认。
- **改法：** “定义版本”改成该项目最近一次修改了定义的发布版本：`project_config_revisions` 里不大于当前版本、且带 `definition_draft_revision` 的最大 revision，再加上版本 1（建项时的版本）。所有地方统一用一个 SQL 片段或函数来取。
- **验收：** 新增集成测试。场景是两个项目已建立同步或流转，其中一端只发布模块，之后同步仍然正常执行；而发布定义后，旧任务按预期被判为过期。

### 第 1 步：模板升级到选中项目（需求文档第五节）
- **可以参考的旧实现：** 已在 `951930e` 删除，从它的父提交 `f55d885` 里找回来读：
  - `internal/store/project_template_upgrade.go`
  - `project_template_upgrade_merge.go`（三方合并，可复用）
  - `project_template_upgrade_provenance.go`
  - `project_template_upgrade_views.go`
  - 以及 `internal/api/project_template_upgrade.go`

  旧实现是“项目跟随模板”的模式，和跟随状态有关的表和代码都不要恢复。
- **新流程：**
  1. 在模板的“已创建项目”列表里勾选项目，选择目标版本。
  2. 为每个项目生成升级预览：从项目的来源版本到目标版本，模板改了什么，再标出和项目自己的修改冲突的地方。
  3. 生成升级草稿。草稿复用项目定义草稿和项目层内容的发布路径，不要另造一套发布逻辑。
  4. 没有冲突的项目可以批量发布；有冲突的项目留在草稿状态，交给项目管理员处理。
  5. 发布后，把项目的 `template_revision` 更新为目标版本。
- **三方合并的三份输入：**
  - base：模板的来源版本快照（`project_template_revisions`）；
  - theirs：模板的目标版本；
  - ours：项目当前的定义和项目层内容。
- **冲突处理：**
  - 默认保留项目的修改，管理员可以逐项改为采用模板。
  - 模板删除了某项、但项目还在使用（例如有工作项在用这个字段），默认不删，并标出来提示。
- **权限：** 模板管理员或空间管理员可以批量发起；项目管理员只能升级自己的项目。
- **范围：** 只改定义和项目层内容，不改工作项数据。
- **验收：**
  - 集成测试覆盖：有冲突和无冲突、模板删除仍在使用的项、未勾选的项目不受影响、权限、并发（预览之后项目又变了，要求重新预览）。
  - 补上 OpenAPI。

### 第 2 步：已有工作项升级（需求文档第六节）
- **基础：** 现有的 `record_workflow_migration*.go` 已经支持预览、节点映射、指定节点完成和角色映射。
- **要补的：**
  1. 定义发布时加一个选项“发布后自动升级可直接对应的未完成工作项”，默认关闭。
     - 预览时返回三个预计数量：将自动升级 X 条、需要确认 Y 条、已完成的 Z 条不处理。
     - 发布后在后台分批执行。参考现有 worker 的写法（`cmd/ones` 里的 worker 注册）。
     - 结果写进发布记录，每条工作项也写一条操作历史。
  2. “使用旧流程版本”的标记：列表和详情里返回一个标记字段，列表支持按它筛选。工作项的流程版本看 `records.flow_config_revision` 和 `project_record_flows`。
  3. 批量升级预览按当前所在位置分组：
     - 被删除的节点：每个节点选一次去向（移到新流程的某个节点，或视为结束、直接完成），同组统一应用；
     - 需要映射的角色：每个角色选一次；
     - 已完成的工作项默认不升级，可以手动勾选。
  4. 新增的节点可以设置插入后的状态，例如直接设为已完成。
- **规则：**
  - 字段值和节点表单的值都不丢；被删节点表单里的值保留在工作项数据中。
  - 升级不可逆。
  - 工作项在预览之后被别人改过的，升级时跳过并提示重新预览。
  - 前置条件不满足的工作项单独列出原因，不阻塞其他工作项。
  - 权限：空间管理员和项目管理员。
- **验收：** 至少要有需求文档 6.5 的示例（提交 → 修复 → 验证，改成提交 → 修复）的端到端集成测试。

### 第 3 步：复用工作项（需求文档第七节）
- **规则：**
  - 项目新建类型时可以选择“复用”一个源类型。源可以是模板的类型，也可以是另一个项目的类型。
  - 复用的类型会同步源的字段、流程、角色、表单。这些内容在本项目里只读，定义草稿的校验要拒绝修改它们。
  - 源发布新版本后，同步到所有复用它的项目：
    - 新建工作项用新版本；
    - 已有工作项按第 2 步升级。源发布时勾了自动升级的，各项目中能直接对应的工作项一并升级；需要确认的进各项目自己的待确认清单。
  - 可以解绑，解绑后变成项目自己的可编辑副本，不能恢复。
- **注意：**
  - 模板同步链接（`space_template_sync*`）在第 1 步之前已经删除，不要恢复。复用是新的机制，按类型粒度设计表结构。
  - 跨空间复用要校验权限：发起人对源要有读权限；源在别的空间时，还要两个空间的管理员都同意。
  - 同步在后台执行，要保证幂等，可以失败重试。
- **验收：** 集成测试覆盖：复用、源发布后同步、只读校验、解绑、源被删除或无权访问时的处理。

### 第 4 步：命名整理（单独一次纯重命名提交）
- **改名范围：**
  - `SpaceConfiguration` → `ProjectDefinition`，`SpaceType` / `SpaceField` / `SpaceWorkflow` / `SpaceRole` / `SpaceForm` / `SpaceFieldBinding` 等同理去掉 `Space`。
  - 相关的函数名、文件名、错误码（比如 `space_configuration_limit` 这类其实是项目级的）、OpenAPI schema 名、JSON 字段 `spaceConfiguration`。
  - 测试 fixture 的旧名字：`spaceDefinitionDraft`、`publishAccessPolicyRelease`、`adoptDefinition`、`legacyDefinition`、`publishLegacyConfig` 等，改成反映现状的名字。能直接写项目定义的测试就不要再经过 `[]Type` 转换。
- **注意：** 真正属于空间的东西不要改名，包括空间成员、空间审计、空间用户组、跨空间关系等。
- **验收：** 除了改名以外没有行为变化，全量回归通过，staticcheck U1000 清零。

### 前端（在后端之后，另行安排）
需求文档最后一段列了前端要做的事。新建项目入口放在空间页面里，自动带上当前空间 ID，用户不需要手填。

## 六、交付给 Claude 审核时请附上

1. 分支名和提交号。
2. 回归结果：store 包、其余包、`go vet`、staticcheck U1000 的输出摘要。
3. schema 改了什么：表、列、约束、函数，以及 baseline 在空库上加载通过的说明。
4. 新增或删除的接口，以及 OpenAPI 的改动。
5. 和需求文档不一致或自己做了取舍的地方，单独列出来说明理由。

## 七、第一轮审核意见（2026-11-30，审核到 `130db4f`）

审核范围：`2a1b320`、`df38c75`、`a7f0ee6`、`a8aea3a`、`0056362`、`ed68a5e`、`4f1e952`、`130db4f`。

结论：
- 规则都遵守了：没有迁移文件，没有兼容层，旧概念没有回来。
- 全量回归、go vet、staticcheck U1000 都通过。
- 父子层级 `130db4f` 不在交接范围内，用户已同意一起合并。

请在新分支上补下面两项（都不阻塞合并）：

1. **模板升级：补测试，确认不会删掉项目自己的共享视图。**
   - 背景：`finishProjectTemplateUpgrade` 会把不在合并结果里的项目共享视图标成已删除。`readTemplateUpgradeProjectViews` 读的是项目的**全部**共享视图。按三方合并，只存在于项目这一侧的视图会保留，但现在没有测试覆盖。这里一旦出错就是丢用户数据。
   - 要求：在 `project_template_upgrade_integration_test.go` 里补三个场景：
     - 项目自己新建的共享视图，升级后仍在；
     - 模板原有、新版本删除、项目没改过的视图，升级后被删除；
     - 模板原有、新版本删除、但项目改过的视图，升级时报冲突，默认保留。
2. **后台流程升级任务：不要无限重试。**
   - 背景：`RunNextProjectWorkflowUpgrade` 失败后按退避重试，最长 5 分钟一次，但从不放弃。遇到永久性错误时，任务会一直重跑。
   - 要求：
     - 连续失败达到上限（例如 10 次）后，把任务标成 `blocked` 并记下错误码；
     - 发布记录里能看到这个状态；
     - 补一个测试。复用同步的 worker（`RunNextWorkItemTypeReuse`）如果也是同样的写法，一并处理。

### 修正验收

- `fix/project-upgrade-review` 从 `master` 的 `130db4f` 建立，以上两项已提交 `0f03d3f`，待评审。
- 模板升级的 PostgreSQL 测试覆盖项目自建视图保留、未修改的模板视图进入回收站，以及本地改过的模板视图产生冲突并默认保留。
- 自动流程升级和类型复用同步均在连续失败 10 次后停止调度，成功时清零失败计数。定义发布记录显示流程升级的 `blocked` 状态，任务详情返回 `workflow_upgrade_retry_exhausted`。复用保留已知业务错误码，未知错误耗尽时返回 `work_item_type_reuse_retry_exhausted`。
- 单一数据库基线补充复用失败计数和停止调度约束，OpenAPI 说明相关状态与错误码。空库两次初始化与 55 个函数体验证、619 项 store 测试、227 项 API 测试、`go vet` 和 Staticcheck U1000 均通过。临时库已清理。

### 草稿等待与同步恢复复审

- `fix/project-upgrade-review` 的 `c95f4da` 修复草稿等待耗尽复用重试次数的问题。目标项目有未发布草稿时继续按间隔检查，等待不增加连续失败次数。实际执行失败达到 10 次后停止调度。
- 发布目标项目定义、源项目定义或源模板新版本时，相关已停止同步会立即重新调度并清零失败次数。复用同步自身发出的定义发布只唤醒下游。恢复沿用现有数据库字段，OpenAPI 新增 `syncStopped` 用于区分等待与停止，并保留原业务错误码。
- 隔离 PostgreSQL 回归覆盖连续 12 次草稿等待、第 10 次执行失败后停止，以及三种发布分别恢复已停止同步。620 项 store 测试、227 项 API 测试、`go vet` 和 Staticcheck U1000 均通过。临时库已清理。

