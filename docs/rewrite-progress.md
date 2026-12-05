# 项目自有配置重写：工作记录

需求：`ones/docs/project-owned-configuration.md`。核心切换和“建项必须指定空间”已合并到 master（`719b8b3`）。后续步骤交给 Codex，见 `codex-handoff-project-owned-config.md`。
原则：直接重写，不留兼容层，不做数据迁移，`0001_baseline.sql` 原地修改。Codex 暂停后端；前端随后跟进。

## 设计决定（核心切换）

### 存储
- `project_config_revisions`
  - 新增 `definition jsonb NOT NULL`，即该版本使用的完整定义（`SpaceConfiguration`）。只改模块或视图的版本，原样复制上一版的定义。
  - 删除 `space_id`、`space_release_revision`、`definition_template_id`、`definition_template_revision`、`definition_project_revision` 及相关约束。
  - 发布元数据直接放在这张表上：`definition_draft_revision`（项目内唯一，用于幂等发布）、`preview_confirmation_digest`、`restored_from_revision`。
- 删除表 `project_definition_releases`。原先引用它的外键（跨空间关系、草稿恢复来源）改为引用 `project_config_revisions`。
- `project_definition_drafts` 保留，作为项目定义草稿。
- 删除整套空间配置：`space_config_drafts`、`space_config_releases`、`space_config_outbox`、`space_config_audit*`、`space_config_copies`、`space_template_copies`、`space_template_sync_links`、`space_template_sync_claims`，以及相关函数和触发器。
- 模板：
  - `snapshot.definition` 必填。
  - 删除 `space_release_revision`、`owns_definition`、`scope_space_id`、`source_owns_definition`。
  - 模板一律归属空间：`space_id NOT NULL`。内置模板保留在代码里。
- `projects.template_id` 和 `template_revision` 保留，作为来源版本，也是模板升级的基线。
- 建项时的权限组映射，一次性写进复制出来的定义。读取时不再做映射。

### 代码
- 运行时解析：`loadAdoptedSpaceRelease` 改为 `loadProjectDefinition`，直接读 `project_config_revisions.definition`。返回值永不为空，调用方删掉对 nil 的分支。
- 定义来源类型全部删除：`SpaceRelease`、`DefinitionSource`、`TemplateDefinitionSource`、`managedDefinitions`、`IndependentDefinitions`。删除 `Record` 上的 `SpaceReleaseRevision` 和 `DefinitionSource`。
- 老的内嵌定义：
  - `ProjectConfig.Types` 只作为从定义物化出来的运行时读模型。
  - `PUT /projects/{id}/configuration` 不再接受类型变更，只能改模块、视图、编号规则等项目层内容。
  - 删除 `projectSpaceDraft` 和 legacy 基线。
- 建项：
  - 输入为 `name`、`spaceId`（必填）、`templateId`/`templateRevision`（可选）。
  - 不选模板时用最小默认定义。
  - 内置模板改写为新模型的定义。
- 流程迁移的权限：项目管理员或空间管理员。

## 进度
- [ ] 核心切换（schema、代码、测试）
  - [x] schema：`0001_baseline.sql` 已改完，能在新库加载（139 张表，按计划删掉 10 张）。删掉的还有 `project_template_upgrade_state`：模板升级第 4 步重建。
  - [x] 删文件：空间配置、审计、复制、导入、同步、模板复制到空间、项目采用空间版本、模板升级（含 merge，第 4 步从 git 找回）、模板独立定义抓取。API 层对应 handler 和 worker 一并删除。
  - [x] 新文件 `project_definition_store.go`：`loadProjectDefinition`、`materializeProjectDefinition`、发布前校验。
  - [x] 跨空间模块：端点改为必须是具体项目，不再有模板端点和定义钉选；审计事件改写到两端项目（`project.cross_space_*`）。
  - [x] 生产代码已全部编译通过（`go build ./...`）。
    - 空间审计日志改名为 `space_audit_events` / `space_event_outbox` 后保留：空间仍是部门，需要审计。
    - 内置模板改为 `builtin_templates/*.json`，格式与模板快照一致。
    - `PublishConfig` 改为接收 `ProjectContentInput`，只改项目层内容。
    - 删除项目权限组映射表：映射在建项时一次性写进定义。
  - [x] 测试改写：
    - 内部单测、store_test 集成测试、api 与 api_test 测试都已编译通过。store 内部单测全部通过。
    - 集成测试 helper 在 `definition_fixtures_integration_test.go`（store_test）和 `definition_helpers_integration_test.go`（api_test）：先建空白项目，再保存并发布定义草稿。
    - 原来“发布新空间版本，项目仍停在旧版，再 adopt”的用例，改为：保存新的项目定义草稿，确认项目仍按已发布版本运行，再发布草稿。
    - 只测已删功能的测试已删除：模板升级、复制到空间、空间模板导入/同步、空间复制、独立定义、legacy 公式等。
    - 定义导入规划的单测改为调用项目模板导入规划器（`planProjectTemplateImport`），通过测试 helper `planDefinitionImport`，文件改名为 `definition_import_*_test.go`。
    - 修复一个改写引入的回归：`redactRestrictedDefinitionData` 在循环里改的是副本，成员会看到受限的可见性规则和默认值。已修复，有单测覆盖。
    - 用 staticcheck（U1000）清理了这次改动造成的死代码（8 个函数和 `ProjectConfig.TypeAvailabilitySpecified`）。另有 5 个函数在 master 上就只被测试使用，未动。
    - 空间审计的错误码改为 `space_audit_*`。模板抓取预览不再接受查询参数。
  - [x] 第一次全量回归（内存不足，跑到 store 包时被中止）暴露的问题，均已修复：
    - schema：`project_customer_non_link_event` 里还引用已删除的 lateral `field`；`check_cross_space_link_project_endpoints` 还调用已删除的函数。新增两个检查脚本：重建全部 SQL 函数体并校验，以及扫描 PL/pgSQL 里调用了不存在函数的地方。两项都已清零。
    - `demo.sql` 的种子数据补上了与投影表一致的 `definition`。
    - OpenAPI：删除 15 个失效路由、24 个孤立 schema；空间审计路径改为 `/spaces/{id}/audit`；新增 `ProjectContent` 作为 `PUT /configuration` 的请求体；去掉所有 spaceRelease、definitionSource、independentDefinitions 字段，并改写相关说明。
    - `POST /spaces` 原先接收复制字段后静默忽略，现在只接受 `name`。
    - 测试：cmd/ones 删掉已移除的命令；自动化测试的请求体不再带 types；store_test 里引用已删除表的查询全部改掉。
    - api 包全部通过（单测和 Postgres 测试）；cmd 包通过；store 内部单测通过。
  - [x] store 包 Postgres 集成测试（单独跑，`-p 1 -parallel 2`）首轮 103 个失败，已全部修复。主要做法：
    - 测试 fixture：定义草稿从第 1 版开始；旧式 `[]Type` 描述用 `legacyDefinition` 转成项目定义，经真实发布路径发布（`publishLegacyConfig`）。
    - 跨空间关联改为项目对项目：每个用例的端点补上 `ProjectID`；原来一条关系连多个对端项目的用例，改成一个对端或每个项目一条关系。
    - 删除只测旧概念的用例：空间托管项目、未托管/遗留项目、空间版本选择、旧客户端省略字段保留旧值等。
    - 生产代码修复：
      - 跨空间门禁：一个工作项可通过多条关系（每个对端项目一条）关联来源。关联变更会重查该工作项作为接收方的全部门禁；没有来源的关系不参与门禁，但至少要有一条关系有来源。
      - `project_config_revisions` 新增 `definition` 列后，编号分配与停留时长两处 SQL 的别名 `definition` 被解析成了这一列（编号永远不分配）。已改名。
      - 定义发布总是先跑预览；模板定义版本固定为 0；来源项目信息只对来源项目管理员可见；`workflow_migrated` 事件字段对齐。
    - staticcheck U1000 清零（另删了 master 上就未使用的 `readableFormulaField`、`scanViewWithAccessMode`）。
  - [ ] 全量回归后提交（当前全部改动未提交，都在 feature/project-owned-config 工作区）。
  - [x] 已提交 `951930e`（Make projects own their full definition）。
- [x] 建项必须指定空间：已提交 `7932907`。
- [x] 合并到 master（`719b8b3`）：与 Codex 的 `0520e4b` 合并；migrations 只保留 `0001_baseline.sql`（0002、0003、0004 已合入 baseline）。全量回归通过。
  - [x] 不传 `spaceId` 返回 400 `project_space_required`，删除自动建专属空间的逻辑。
  - [x] 空间成员（含管理员）都能在空间里建项和预检；不是空间成员返回 404 `space_not_found`。
  - [x] OpenAPI：`CreateProject.spaceId` 必填；建项和模板草稿接口不再接受已删除的 `spaceReleaseRevision`；空间审计投影删除已不存在的字段。
  - [x] 测试：store_test 新增 `createProjectInOwnSpace` / `previewProjectInOwnSpace`，按项目名建同名空间（同名复用，保证幂等重放落在同一空间）；只测“旧客户端不传空间”的用例已删除。
  - [x] 全量回归通过（store 包约 13 分钟、其余包、vet、staticcheck U1000）。
- 后续步骤交给 Codex，见 `codex-handoff-project-owned-config.md`。
  - 已确认：`blank` 内置模板就是空定义。
  - 工具脚本在 scratchpad：`ed.py`（精确替换）、`branch.py`（折叠 if/else）、`renum.py`（SQL 占位符重编号）、`schema/load.sh`（校验 schema）。
- [x] 模板升级到选中项目
- [x] 已有工作项升级（自动升级选项等）
- [x] 复用工作项
- [x] 命名整理

## 核心切换复核与收口

- 分支为 `feature/project-owned-hardening`，从 `719b8b3` 开始。
- 跨空间字段同步、节点同步和流程流转统一按定义发布版本判断任务状态。只改模块等项目内容时，保留已排队任务和节点同步预检。实际发布定义后，旧任务按预期失效。
- 项目管理员和所属空间管理员都能管理项目定义与内容。流程迁移使用单独授权，并检查所选工作项的可见性。跨空间授权保持双方独立确认。
- 自定义模板建项和预检使用同一套模板可见性判断。普通成员可以复制可见模板内容，复制含受限内容的完整模板需要空间管理员权限。目标权限组映射不改变这项规则。
- 模板发布按模板所属空间鉴权，来源项目只在采集时检查权限。建项默认复制所有可移植内容，自动化预设由目标项目按需启用。
- 单一基线约束模板主表、草稿、发布的定义对象，并要求工作项始终有流程快照。示例数据使用相同结构。删除缺失快照时回读旧内嵌流程的路径，更新 OpenAPI 和事件目录。
- 项目根目录的浏览器验收已改用项目定义 API。内容、软件、跨空间字段和跨空间关联四个旧界面场景已移出运行入口，随前端适配重写。
- `2a1b320` 修正跨空间同步和流转的定义版本判定。`df38c75` 提交项目鉴权、模板归属、流程快照和 API 契约收口。两笔提交位于 `feature/project-owned-hardening`，待评审。
- 同一临时库已通过两次基线初始化、55 个 PostgreSQL 函数的函数体验证和完整后端回归。API 223 项、存储层 600 项通过。独立启用的 Webhook 归档恢复演练按默认条件跳过。`go vet`、Staticcheck `U1000` 和验收脚本语法检查通过。本轮临时库已清理。

## 模板升级到选中项目

- 分支 `feature/template-upgrade`，提交 `a7f0ee6`，待评审。
- 自定义模板支持查询来源项目、按已发布版本批量预览和应用升级。项目本地修改默认保留。在用定义与受保护的共享视图不会被模板删除。冲突项目进入普通定义草稿，由项目管理员预览并确认。
- 新增 `project_template_project_bindings`、`project_template_upgrade_drafts` 两张单一基线表。定义、项目层内容和共享视图同事务发布，成功后更新模板来源版本。已有工作项继续使用原流程。
- OpenAPI 补齐 `/templates/{templateId}/upgrade-projects` 的列表、预览和应用接口。功能分支支持具有发布历史的自定义模板。系统内置模板继续使用代码内固定快照。
- 临时 PostgreSQL 库验证 143 张表和 55 个函数，存储层 604 项与 API 226 项通过。`go vet` 和 Staticcheck `U1000` 通过。单独启用的 Webhook 归档恢复演练按默认条件跳过。临时库已清理。

## 已有工作项升级

- 分支 `feature/work-item-workflow-upgrade`，提交 `a8aea3a`，待评审。项目定义发布默认保持已有工作项的流程版本。详情和列表支持 `hasNewWorkflowVersion`，列表可按该字段筛选。
- 发布预览显示自动升级、待确认和已完成数量。勾选自动升级后创建后台任务。任务逐批提交，失败时整批回滚并延迟重试。项目定义版本记录显示任务状态，可分页查看每项结果。
- 手动批量预览按被删节点、被删状态和需映射角色分组。一项过期或不满足前置条件时记录原因，其余可升级项继续。每条实际升级写入操作历史。
- 新增 `project_workflow_upgrade_jobs` 和 `project_workflow_upgrade_results`。临时 PostgreSQL 库验证 145 张表和 55 个函数，存储层 608 项与 API 226 项通过。`go vet` 和 Staticcheck `U1000` 通过。验收覆盖「提交 → 修复 → 验证」缩为两步、保留原字段、批量回滚重试、评审和交付物门禁。临时库已清理。

## 工作项类型复用

- 分支 `feature/work-item-type-reuse`，提交 `0056362`，待评审。支持从项目或自定义模板持续复用单个类型，复制并锁定其依赖定义。跨空间要求双方管理员分别授权，失去访问权限时暂停同步，解绑后保留可编辑副本。
- 源发布勾选自动升级时，目标同步定义后只处理被复用类型的工作项。后台同步、新版定义、审计和任务排队使用同一事务。
- 依赖额外工作项类型时返回 `work_item_type_reuse_requires_type_mapping`。本阶段允许复用一个类型，第二个类型需要先处理依赖。
- 新增 `work_item_type_reuses` 和 `work_item_type_reuse_components`，模板发布记录保存自动升级选择。OpenAPI 补齐创建、查询、审批和解绑接口。
- 临时 PostgreSQL 库验证 147 张表和 55 个函数，存储层 610 项与 API 226 项通过。`go vet` 和 Staticcheck `U1000` 通过。项目源与模板源均已验证实际工作项升级，与复用无关的类型仍使用各自原流程。临时库已清理。

## 项目定义命名整理

- 分支 `feature/project-definition-naming`，提交 `ed68a5e`，待评审。统一项目定义类型、校验器、错误码、OpenAPI 模型和测试命名。模板 DTO 使用 `definition`。空间成员、审计、跨空间路由和单一数据库基线保持原定义。
- 独立复核确认 247 个路由键和 operation ID 一致，637 个 OpenAPI 组件引用可解析。58 个验收脚本通过 Node 语法检查，浏览器验收随前端适配进行。
- 临时 PostgreSQL 库验证 147 张表和 55 个函数，存储层 610 项与 API 226 项通过。`go vet`、Staticcheck `U1000` 及改名后定向用例通过。临时库已清理。
- 四个功能分支的提交按模板升级、流程升级、类型复用和命名整理依次叠加。最终版本位于 `feature/project-definition-naming`，交由评审，master 保留原版本。

## 升级流程验收修正

- 后续修正位于 `feature/project-upgrade-hardening`，基于 `ed68a5e`，提交 `4f1e952`，待评审。工作树位于 `.dev-worktrees/definition-naming`。
- 发布预览在保存点内安装候选定义和运行时投影，使用真实校验路径计算升级数量，随后撤销全部投影写入。新增交付物类型、必填字段和默认值的预估与后台执行一致。
- 源连续发布时，类型复用按发布历史保留同一流程的自动升级选择。后来发布了不同流程并关闭自动升级时，不再沿用之前的选择。项目自动升级任务也允许经过流程未改变的后续定义发布。
- 复用循环检查按具体工作项类型的来源链执行。两个项目可互相复用各自独立维护的类型。返回原类型来源的复用链仍会被拒绝，解绑后类型成为本地定义。
- 定向 PostgreSQL 回归及独立代码复核通过。事件与审计复核确认复用生命周期记录、系统执行身份和目标配置公开事件已接通。
- 完整隔离库回归通过，存储层 613 项、API 226 项及其余后端包通过，`go vet` 和 Staticcheck `U1000` 通过。单独启用的 Webhook 归档恢复演练按默认条件跳过。临时库两次初始化与 55 个 SQL 函数体验证通过，临时库已清理。

## 消息通知底座

### 第 1 步　模板、权限渲染和收件人

- 分支 `feature/notification-content`，提交 `27fd623`。以已快进合并复用同步修正的 `master` 提交 `c95f4da` 为基点。
- `send_notification` 使用结构化模板与八类收件人。规则和试算返回逐类解析、跳过原因；实际通知按成员去重，默认排除触发人。站内读取按当前访问权限过滤工作项、渲染字段和公式。失去字段权限显示 `***`，流程迁移后遮蔽过期节点。
- `work_item.assignees_changed` 原已写内部事件，本次接入自动化及公开事件。普通工作项和任务使用同一事件，成员名单保留在内部审计。节点激活也可触发自动化。
- 单一基线将通知明细的 `message` 换成 `notification_template`，保存节点轮次和固定流程引用，并建立关注关系表供收件人解析。OpenAPI 更新动作、试算、通知内容和事件契约，沿用原有路由。
- 隔离 PostgreSQL 验证空库初始化和 55 个 SQL 函数体。存储层单独以 `-p 1 -parallel 2` 跑完 624 项，API 227 项及其余后端包通过。`go vet` 和 Staticcheck 2025.1.1 的 `U1000` 干净。可选的 Webhook 归档恢复演练按默认条件跳过，临时库已清理。

### 第 2 步　关注工作项

- 分支 `feature/notification-followers`，提交 `d206b1d`，父提交为 `27fd623`。成员可关注自己能读取的工作项，项目管理员可以代为增删。关注人与个人关注列表均分页并检查当前权限。
- 新增关注列表、关注和取消关注接口，以及按项目筛选个人关注的工作项接口。公开目录加入 `work_item.followed` 和 `work_item.unfollowed`，面向应用的事件为权限过滤后的工作项变更信号，关注人成员 ID 保存在内部审计。
- 新增 `member_follower_notifications`，按事件和收件人去重。状态、节点、人员分配、评论和生命周期通知与业务、审计和发件箱同事务写入。流程迁移只在状态变化或显式完成节点时通知。归档和回收站链接按当前权限返回，普通关注者收到通用删除提示。
- 定向回归覆盖分配与角色同时更新时的最终权限、角色范围节点失去读取权限、失败回滚与重放。独立复核通过。隔离 PostgreSQL 验证了 149 张表、55 个函数体和单一基线，存储层 630 项、API 229 项及其余包通过。`go vet` 和 Staticcheck `U1000` 通过，临时库已清理。

### 第 3 步　评论提及

- 分支 `feature/notification-mentions`，提交 `93274eb`，父提交为 `d206b1d`。评论创建和编辑可填写 `mentionMemberIds`，每条最多 20 位有效项目成员。编辑省略名单会保留当前值，`[]` 清空。接口返回排序后的当前名单。
- 新增 `record_comment_mentions` 与 `member_comment_mention_notifications`，保留首次提及，并保证再次提及同一成员只更新关系。评论正文、提及、通知、审计及事件同事务提交。创建评论时，对提及成员跳过该事件的关注通知。
- 现有评论接口和通知中心增加相应模型，公开目录加入 `work_item.comment_mentioned`。公开事件和工作项历史隐藏提及名单。评论删除或读取权限丢失后，提及通知隐藏。
- 独立复核与定向回归覆盖编辑增量、重新提及去重、幂等重放、当前权限、删除和通知写入失败回滚。隔离 PostgreSQL 验证 151 张表、55 个函数体和单一基线，存储层 633 项、API 231 项及其余包通过。`go vet` 和 Staticcheck `U1000` 通过，临时库已清理。

### 第 4 步　通知合并与通知中心

- 分支 `feature/notification-inbox`，提交 `5337f38`，父提交为 `93274eb`。自动化和关注通知按收件人、工作项、节点和来源合并十分钟内的未读活动。各次投递记录独立保存，按事件或规则运行去重，卡片指向时间最新的投递。评论提及独立投递。
- 通知主表增加最新来源、最新时间、合并次数和节点动作签名种子。自动化及关注通知的明细从一对一改为保留多次投递，列表和未读统计只读取最新可见详情。列表支持项目和类型筛选，新增独立未读数接口，全部已读可限定项目。
- 通知返回当前来源、触发人和可执行操作。节点动作与现有权限、当前轮次、工作项版本及可判断的完成门禁共用校验，签名令牌有效五分钟。提交操作沿用现有节点接口。
- 独立复核与定向测试覆盖并发合并、乱序投递、读后新通知、作用域、签名和节点门禁。隔离 PostgreSQL 验证 151 张表、55 个函数体和单一基线，存储层 639 项、API 233 项及其余包通过。`go vet` 和 Staticcheck `U1000` 通过，临时库已清理。

### 第 5 步　外部通知渠道

- 分支 `feature/notification-channels`，提交 `a922a97`，父提交为 `5337f38`。空间管理员可维护通用签名 Webhook 和飞书群机器人。创建、替换地址及重新启用时校验公网 DNS。每次投递重新解析，并使用本次校验通过的地址发起 HTTPS 连接。
- 新增 `notification_channels` 和 `notification_channel_deliveries`。渠道地址和飞书签名配置加密保存。空间作用域、渠道修订和投递配置版本独立校验。发件箱绑定来源规则运行，记录尝试次数、首次领取起算的 24 小时截止、租约、完成状态和脱敏原因。最多 10 次尝试。停用、删除或变更投递配置会取消待发任务。
- OpenAPI 新增空间渠道 CRUD、项目可用渠道查询和自动化 `send_channel_message`。渠道限本空间使用，动作不能随可移植模板复制。规则回执返回投递状态。试算检查来源权限和渠道可用性，实际出站由现有 `deliver-events` worker 驱动。
- 出站消息在投递时重新检查工作项的当前可见性。只展开能确认对项目成员普遍可读的直接字段。受限字段、公式、人员和其他无法验证依赖权限的内容显示 `***`。飞书机器人只附一个工作项链接。服务和 worker 从 `ONES_WEBHOOK_SIGNING_KEY` 读取 Base64 编码的 32 字节密钥，飞书链接使用 `ONES_NOTIFICATION_WORK_ITEM_URL_TEMPLATE` 中的 HTTPS 地址和两个 ID 占位符。
- 独立复核与定向回归覆盖 DNS 变化、权限变化、渠道停用、凭据脱敏、失败结算和租约恢复。隔离 PostgreSQL 验证 153 张表、55 个 SQL 函数体和单一基线。存储层 642 项、API 238 项及其余后端包通过。`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过，临时库已清理。

### 第 6 步　内置通知规则与终验

- 分支 `feature/notification-builtins`，提交 `7b6e9f8`，父提交为 `a922a97`。软件研发和内容制作模板分别在需求和镜头上增加可选人工节点流程。三个预置分别通知新激活节点的负责人、新增工作项负责人和节点截止前一天的负责人。空白模板不预置，原默认状态流和示例保留。
- 建项随默认模板部件导入预置，管理员选择已有项目授权的应用后激活。临期提醒默认使用 Asia/Shanghai 的 09:00。现有 `work_item.assignees_changed` 已接入第一阶段触发器。新增 `record_assignees.addedOnly` 先从私有审计取出本次加入的人，再确认他仍被指派并且能读该工作项。
- 增加按当前修订删除规则的 OpenAPI 操作。基线为 `automation_rules` 增加删除时间、租户成员和配对约束。`project_configuration_audit_allows` 纳入删除事件。规则删除同事务停止后续执行并取消未完成集合批次和待发渠道通知，保留修订和历史回执。原模板可激活成新规则。
- 终验调整第三阶段的提及去重范围。每次编辑只通知新增的人，移除后再加入会收到独立通知。同一事件仍按成员去重，首次提及记录保留。基线去除同评论及成员的唯一约束，改为保留反查索引。OpenAPI 的编辑说明已同步。
- 隔离定向测试通过两套模板的实际触发、启用前无执行、空白模板、现有默认流程和示例、负责人采纳与移除、规则删除保留成功回执和取消批次、提及重发去重。空库初始化、153 张表、55 个 SQL 函数和单一基线验证通过。全量回归存储层 645 项、API 238 项及其余后端包通过。`go vet` 和 Staticcheck `U1000` 通过。临时库已清理。

全量回归发现原配置测试夹具不能表示可选流程，已改用项目定义草稿发布，并检查现有三条通知预置仍然保留。

Claude 初审发现出站请求持锁和普通动态暴露关注身份的问题。最终版本在短事务授权后发送，按有效租约结算，并在普通动态分页前排除关注事件。定向回归和 Claude 复审通过，复审未发现新的合并阻塞。

审核材料见 `notification-foundation-review.md`。

## 度量底座

### 对标与实现边界

- 飞书的度量视图、工作项视图、全景视图和详情页都有图表入口。工作项与全景视图的图表从所在视图取数据，协作者可以建图和编辑。全景案例验证了同一指标可以绑定多个空间的工作项来源。[快速上手度量 2.0](https://www.feishu.cn/content/55brx13b) · [飞书项目度量模式](https://www.feishu.cn/content/669kk1p7) · [全景视图配置](https://www.feishu.cn/content/yr847dyo) · [多空间度量案例](https://www.feishu.cn/content/3g7n6lzm)
- 图表指南列出九种展示类型，并区分自动更新与手动更新。Ones 拆开查询和展示配置，透视使用同一次授权聚合的行列组合，快照在第五步引入项目公共范围和保留策略。[度量图表配置指南](https://www.feishu.cn/content/2k7dkz2g)
- 自动化 FAQ 链接到定时任务。推送操作的具体限制写在通知指南里，包括定时循环和单卡片十张图表。Ones 在第六步允许已授权的全景图表，仍限制一至十张并分别计算成员和渠道的数据范围。[自动化 FAQ](https://www.feishu.cn/content/h9i22jnk) · [通知操作指南](https://www.feishu.cn/content/134amwi3)
- 六步以包含通知底座的 `master` 提交 `7b6e9f8` 为父提交，每一步独立验证和提交。度量结果共用查询授权，详情页跟随项目定义发布。后续评审、计划、性能基准和 IM 深度集成按第三节单独推进。

### 第 1 步　通用图表和透视查询

- 分支 `feature/metrics-charts`，提交 `666c9c7`，父提交为 `7b6e9f8`。替换全景专用图表表为 `metric_charts`。租户内以 UUIDv7 标识图表，归属使用类型和同租户全景视图外键。查询与展示配置分别存储，保留修订控制、回收站、恢复与共享图表审计。
- 全景所有图表操作改为 `/open/v1/panorama-views/{viewId}/charts` 下的接口。写入需要 `display`，可用图表向读者返回展示配置，查询定义只向编辑者返回。内部审计资源统一为 `metric_chart`。
- 校验九种展示类型及查询映射。排序和 TopN 由客户端按配置展示，服务端返回完整的授权汇总。透视表从同一查询的分组返回稀疏行列坐标、原始桶和可下钻键，保留真正的空值，不补造缺失组合。
- 全量回归在空白临时 PostgreSQL 验证 153 张表、55 个 SQL 函数体和单一基线。存储层 648 项、API 241 项及其余后端包通过。`go vet` 和 使用 Go 1.25 编译的 Staticcheck 2025.1.1 `U1000` 通过。默认条件跳过可选 Webhook 归档恢复演练。临时库已清理。

### 第 2 步　项目视图度量模式

- 分支 `feature/metrics-project-views`，提交 `d8a6f22`，父提交为 `666c9c7`。项目视图支持 `metrics` 默认模式。新增 `/open/v1/projects/{projectId}/views/{viewId}/charts` 下的九个图表操作。
- `metric_charts` 增加项目和视图的复合归属外键。共享视图协作者与项目管理员可编辑，个人视图仅创建者可编辑。图表独立回收和恢复，视图进入回收站期间隐藏所属图表。共享图表的四类变更进入项目管理员的配置审计，详情仅包含归属、图表标识和修订号。
- 视图固定范围、原生筛选和图表条件同场生效。聚合、下钻和节点子任务的上级候选使用同一授权范围。`permissionFiltered` 表示当前调用者可能受权限筛选。使用不可读字段的图表隐藏展示及查询配置。
- 应用须具备 `work_items:read` 和当前项目授权，只能读取项目范围共享视图。应用下钻返回来源项目 ID。实际工时、贡献人、个人计划和人员负载使用成员身份。项目视图的 `metrics` 展示偏好随可移植视图设置复制，目标视图拥有独立图表集合。
- 独立复核后的最终树 `22879fa3f82bf174d552a338fcdb0932878d178c` 通过 PostgreSQL 全量回归。存储层 650 项，947.744 秒。API 242 项，109.875 秒。其余后端包、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过。空库有 153 张表、55 个 SQL 函数和单一基线，所有临时库已清理。

### 第 3 步　度量看板

- 分支 `feature/metrics-dashboards`，提交 `8d191c6`，父提交为 `d8a6f22`。空间和项目分别拥有看板，带租户与所属空间的复合外键约束归属。看板协作者可维护设置及图表，归属管理员管理权限、删除和恢复。直接项目授权在成员移出项目时级联清除。恢复看板保留各图表自己的删除状态。
- 看板图表在 `metric_charts` 增加同租户看板归属和数据源设置。自由布局存为 JSON 对象，按 PostgreSQL 转换后的内容限制为 8 KiB。语义相同的布局提交保留当前图表修订。看板和图表的变更分别写入所属范围的内部审计。
- 支持单项目、跨项目、项目视图和全景视图。空间看板仅使用本空间项目，包括引用视图解析后的来源。创建时间以 UTC 区间计，包含起点并排除截止点。负责人和项目类型在各自条件内匹配任一项，三个条件与来源视图及图表条件共同生效。节点和子任务先按上级工作项应用看板筛选。 [多维表格仪表盘筛选](https://www.feishu.cn/hc/zh-CN/articles/493084579750-%E5%9C%A8%E4%BB%AA%E8%A1%A8%E7%9B%98%E4%B8%AD%E7%AD%9B%E9%80%89%E6%95%B0%E6%8D%AE)
- 来源失权仅使相关图表不可用。项目内全员可见的看板可由获授权应用读取。直接读取已保存的全景图表还需全景视图全空间共享，以及对所有来源项目的当前授权。看板首次下钻和后续分页返回并校验图表、看板及数据源版本，来源定义变化时要求重新聚合。
- 独立复核后的最终树 `db2ca5926ec08d8975d5869b11c37360511a9f02` 通过 PostgreSQL 全量回归。存储层 654 项，974.34 秒。API 244 项，91.954 秒。其余后端包、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过。空库有 156 张表、55 个 SQL 函数和单一基线，临时库已清理。

### 第 4 步　工作项详情图表

- 分支 `feature/metrics-record-details`，提交 `8e038fe`，父提交为 `8d191c6`。项目和模板的工作项类型定义增加 `detailMetricCharts`，由现有草稿和发布接口维护。运行时借助 `project_type_detail_chart_ids` 为项目内的工作项类型及图表键分配 UUIDv7，配置仍由已发布定义提供。项目模板和类型复用在目标项目分配独立 ID，保留图表对相应字段、关系及流程的引用。
- 图表以当前工作项为锚点，按照原生直接子项、指定项目内关系及方向、指定流程及节点轮次的子任务选取记录。直接子项和节点任务若引用自定义字段，需要指定来源类型。列表和执行均校验当前读者权限，受限字段和节点使对应图表不可用。 [飞书项目详情页配置](https://www.feishu.cn/content/3g0b3pct)
- 新增 `/open/v1/projects/{projectId}/records/{recordId}/charts` 及图表查询、下钻接口。应用须具备 `work_items:read` 和项目授权，聚合与下钻共用锚点及目标记录权限。下钻绑定工作项、图表、定义版本、调用者和节点流程轮次。仅发布模块时保留详情图表定义版本。
- 独立复核后的最终树 `6729759d136dec6ce718378b345e87edd06c3bda` 通过 PostgreSQL 全量回归。存储层 659 项，985.773 秒。API 247 项，132.355 秒。其余后端包、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过。空库有 157 张表、55 个 SQL 函数和单一基线，临时库已清理。

### 第 5 步　手动快照

- 分支 `feature/metrics-snapshots`，提交 `6ffffcd`，父提交为 `8e038fe`。

- 全景视图、项目视图、度量看板和工作项详情四类图表支持 `live` 与 `snapshot`。手动刷新校验图表当前修订及编辑权限。详情图表由项目管理员刷新，并校验该工作项及图表的来源范围。既有实时查询默认使用 `live`。
- 新增 `metric_chart_snapshot_streams` 和 `metric_chart_snapshots`。普通图表按图表归属保留最近 12 次，详情图表按图表和具体工作项独立保留 12 次。一笔可重复读事务保存汇总、展示配置、时间、刷新人和公开范围证据，并裁剪本图表历史。并发刷新按同一序列写入，序列化冲突重跑完整刷新。空库有 159 张表、55 个 SQL 函数及单一基线。
- 计算使用项目公共工作项和字段。受限记录从候选集合排除。使用受限字段、关系汇总公式或需个人权限的工时及贡献人查询会在刷新时拒绝。公开节点和子任务校验所属工作项、节点和固定流程轮次。一份快照最多跟踪 10,000 条参与统计的工作项，超过上限需收窄查询。
- 新增 `POST /open/v1/metric-chart-snapshots:refresh`、`POST /open/v1/metric-chart-snapshots:history` 和 `GET /open/v1/metric-chart-snapshots/{snapshotId}`。历史列表返回刷新时间、图表修订和可用标记。明细读取按当前图表归属和来源权限复核，曾参与统计的记录、字段或节点失去公开权限时隐藏结果。查询配置变更后，当前图表需要重新刷新。切回实时可恢复下钻，历史仍保留。
- 独立复核后统一四类快照下钻拒绝顺序，并在基线里约束证据数组结构。定向 PostgreSQL 和 API 回归覆盖四类图表、权限收紧、固定快照、实时切换、受限字段、保留上限、事务回滚与并发刷新。
- 最终树 `e04b435e13f6d0daafab9935b2ac8ebc9e45189b` 通过 PostgreSQL 全量回归。存储层 662 项，943.771 秒。API 249 项，87.951 秒。其余后端包、`go vet` 和 Staticcheck `U1000` 通过。空库加载两次及 55 个 SQL 函数体验证通过，只有 `0001_baseline.sql` 一条迁移记录。可选 Webhook 归档恢复演练按默认条件跳过，临时库已清理。

### 第 6 步　定时度量推送与 CSV

- 分支 `feature/metrics-digests-export`，最终提交 `b090767`，父提交为 `6ffffcd`。

- 项目自动化新增 `automation.recurring_scheduled` 和 `send_metric_digest`。可按日、周、月和 IANA 时区定时，从项目视图、度量看板、全景视图选 1 至 10 张图表。只接受 1 至 50 个活跃项目成员或一个已启用的本空间渠道。触发器没有工作项筛选。预览只显示执行时点及状态。规则引用具体项目中的图表和收件人，存为项目规则。 [飞书项目操作之通知](https://www.feishu.cn/content/134amwi3) · [飞书项目定时任务](https://www.feishu.cn/content/5x7idv1f)
- 空库基线为 `automation_rule_revisions` 增加调度代次及激活时间，为 `automation_runs` 增加关联同代次规则修订的无工作项运行来源。规则、调度代次和本地日期唯一。既有 `run-automation` worker 在一次事务内记录执行和写入发件箱；无当前收件人记录跳过，确定的目标错误记录失败。修改摘要内容或当地时分会保留已完成日期，恢复启用在当前时刻之后计算时点。
- 站内新增 `member_metric_digest_notifications`，以类型化外键绑定执行来源和收件人。列表只提供标题及详情入口，详情按收件人当前权限读取各图表。渠道继续用 `deliver-events`、现有租约和签名适配器。预检核对规则修订的配置作者及应用当前项目授权，发送的数值来自项目公共可读范围。实际授权行的锁能识别撤权与预检重叠的情况。不可用的段落仅返回通用提示。
- `POST /open/v1/metric-charts:export` 支持成员和具备相应图表读取权限的应用。四类图表均可导出完整授权汇总，快照模式沿用当前快照。CSV 保留精确小数，对分组键按工作项导出规则防止被表格软件解释成公式，文件上限 10 MiB。详情图表可导出具体工作项的汇总。
- 站内及签名 Webhook 的结构化摘要每张图表保留至多三行，保留图表链接。飞书富文本适配器使用明文元素及独立图表链接，并约束编码后消息大小。已有可信工作项 URL 模板提供外部图表链接的站点地址。 [飞书自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)
- 初次交付通过 PostgreSQL 全量回归。存储层 667 项，980.314 秒。API 253 项，92.239 秒。Webhook 8 项及其余后端包、`go vet`、Staticcheck `U1000` 通过。空库两次加载、160 张表、55 个 SQL 函数体和单一基线通过校验。可选 Webhook 归档恢复演练按默认条件跳过。临时库已清理，渠道协议用受控传输验证。
- Claude 初审后在最后一步收口公共快照与其摘要、导出的历史行为。普通归档保留符合公开权限的旧结果，后续刷新排除归档记录。删除、收紧权限和原节点流程轮次失效仍隐藏历史结果。图形图表须使用完整分组，无法访问的快照 ID 统一使用不存在响应。审核材料记录具体取舍与复核。
- 最终树 `4580c9e4a72bd14be0ff069533808b576db77b7e` 与 Claude 复核对象一致。最终全量回归通过存储层 667 项，967.025 秒，API 253 项，89.24 秒，以及 Webhook 8 项和其余后端包。`go vet`、Staticcheck `U1000`、空库两次加载及 55 个 SQL 函数体校验通过，数据库基线只有 `0001_baseline.sql`。验证使用的临时库已清理。

## 计划表补齐（阶段三）

### 第 1 步　地区节假日

- 分支 `feature/plan-regional-holidays`，提交 `e45adb2`，父提交为包含度量底座的 `master` 提交 `4cd18e6`。
- 单一基线 `0001_baseline.sql` 末尾新增 `platform_admins`、`platform_holiday_calendars`、`platform_holiday_calendar_days` 及 `tenant_work_calendar_revisions` 的 `holidayRegion` 约束（共 162 张业务表 + 迁移账本，55 个 SQL 函数）。
- 内置中国大陆 2026 和 2027 年法定节假日与调休补班数据文件（`internal/store/builtin_holidays/CN-2026.json`、`CN-2027.json`），`Migrate` 自动幂等灌入，另提供 `ones grant-platform-admin` 与 `ones import-holidays` 运维命令。
- 新增 `/open/v1/holiday-calendars` 及 `/open/v1/holiday-calendars/{region}/{year}`（GET/PUT/DELETE），平台管理员可导入替换并校验日期年份一致且不重复。企业日历支持 `holidayRegion`，优先级为企业单日规则 > 地区节假日 > 每周工作日，预览返回 `source`（`rule`/`holiday`/`weekday`）、`holidayName` 与缺年标记 `holidayDataMissing` / `missingHolidayYears`。所有排期、工期和工作日计算统一经 `workCalendarEvaluator` 生效，节假日更新不自动重排已有计划。
- 全量回归通过：存储层 671 项（1124.639 秒）、API 及其他后端包共 286 项（API 93.685 秒），`go vet` 和 Staticcheck `U1000` 均干净。

## 评审管理第二阶段

### 第 1 步　共享评审要素库

- 分支 `feature/review-element-library`，提交 `6f1cd8c`，父提交 `4cd18e6`。项目和模板草稿新增 `reviewElements`。流程节点和节点资源可使用 `elementKey` 引用库定义，按需覆盖生成条件和完成要求。显式 `false` 和空条件数组分别保留。发布拒绝悬空引用，预览标记受影响的节点和资源。
- 发布的定义保留引用，运行时固定展开后的工作流。后续发布影响新生成的要素，已经生成的工作项与关联继续使用原版本。模板模拟用展开后的定义计算门禁，返回配置者提交的引用结构。受限读取按原有权限隐藏预填内容。
- 要素库纳入模板导入、项目复制、模板升级三方合并和工作项类型复用。复用把要素的目标类型复制为同一关系下的受管组件。源头移除要素后，已有工作项或本地配置仍依赖的组件保留并转为本地维护。再次引入时分配独立副本。
- `0001_baseline.sql` 为 `record_plan_generated_deliverables` 增加 `element_key`、`trimmable` 及约束，并允许类型复用记录 `reviewElement` 组件。现有项目和模板配置、预览、导入、升级与模拟接口已更新 OpenAPI。
- 经独立复核后的验证树 `c7b702b70babfb5a91264666223ee627e4e8a3ae` 通过临时 PostgreSQL 全量回归。存储层 680 项，1126.846 秒。API 256 项及其他后端包通过。空库连续两次加载、160 张表、55 个 SQL 函数体验证、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过。临时库已清理。

### 计划表补齐 第 2 步　关键路径

- 分支 `feature/plan-critical-path`，提交 `d28e8df`，父提交为 `e45adb2`。
- `GET /open/v1/projects/{projectId}/records/{recordId}/plan` 新增可选查询参数 `criticalPath=true`（默认不计算），复用排期引擎的 `scheduleLinked` 依赖边（`finish_to_start`、`finish_to_finish`）和企业工作日历（含地区节假日）执行标准 CPM 前推与倒推。
- 返回行级 `criticalPath`（`totalFloatWorkdays`、`critical`、无排期行 `skipped: true`）及计划级 `criticalPath`（`projectEndDate`、`criticalRowCount`、`criticalEdges`、`partial`）。已完成行按实际结束日期参与前推计算且不标为关键；读者可见的跨项目依赖对端作为外部固定约束参与计算但不出现在行中，不可见对端或隐藏子任务自动忽略并置 `partial: true`，防止通过时差反推隐藏信息。存在环依赖时返回 `409 plan_dependency_cycle` 并仅携带可见环行 ID（`details.rowIds`）。
- 2000 行合成计划基准测试 `BenchmarkRecordPlanCriticalPath2000Rows` 耗时约 1.91 ms/op（远低于 200 ms 上限）。全量回归通过：存储层 673 项（1148.978 秒）、API 及其他后端包共 288 项（API 96.625 秒），`go vet` 和 Staticcheck `U1000` 均干净。

### 计划表补齐 第 3 步　计划基线的配置和创建

- 分支 `feature/plan-baseline-config`，提交 `9b81657`，父提交为 `d28e8df`。
- 单一基线 `0001_baseline.sql` 末尾新增 `record_plan_baselines` 表及按工作项倒序索引（共 163 张业务表 + 迁移账本，55 个 SQL 函数）。基线行快照不保存标题等可读文本，读取时按读者当前权限实时解析标题并过滤不可见行（标记 `partial: true`）。工作项归档时保留基线，删除工作项时同事务清理基线。
- 工作项类型定义新增 `baseline`（`enabled`、`editorRoleIds`），走项目定义草稿与发布校验（角色须绑定到该类型），并在模板导入、复制、升级与类型复用中重写角色引用。
- 新增基线列表/创建/详情/修改/删除及批量创建（单次最多 50 项、逐项独立校验权限与上限）6 个接口；扩展 `plan/draft:publish` 支持同事务 `createBaseline`（基线超限或无权限时整笔回滚）。每工作项最多 10 个基线，超限返回 `409 plan_baseline_limit`。
- 注册并发布 `work_item.plan_baseline_created` 与 `work_item.plan_baseline_deleted` 领域事件（正文仅含 `baselineId`）。全量回归通过：存储层 675 项（1242.119 秒）、API 及其他后端包共 290 项（API 110.276 秒），`go vet` 和 Staticcheck `U1000` 均干净。

### 第 2 步　评审要素裁剪和补充

- 分支 `feature/review-element-trimming`，提交 `148de84`，父提交 `6f1cd8c`。节点可配置 `trimRoleIds`。有项目写权限的节点负责人、指定角色成员及项目管理员可在当前进行中轮次裁剪或补充。补充按固定定义和节点覆盖条件即时生成。同一节点的同一要素键在固定流程代次只生成一次。
- 裁剪沿用工作项回收站及依赖检查。有结论的要素和未开启裁剪的要素会拒绝。恢复时原节点仍处同一进行中轮次才重新绑定，否则只恢复工作项。自动和手动完成门禁排除已裁剪的绑定，并计算补充的必需要素。已有审计和事件事务记录操作，公开事件只带 ID，并校验两个工作项及来源节点权限。
- `0001_baseline.sql` 增加绑定状态、裁剪轮次、固定结论要求、键唯一索引和针对裁剪事件的公开投影。OpenAPI 新增节点 `review-elements:trim`、`review-elements:add`，项目和模板模拟支持 `trimmedNodeElementKeys`。
- 验证树 `804da47dfb361c3ad1b2a95ebfde69524e44f808` 的 API 258 项及其他后端包通过。首次存储层全量在一个排期预设用例初始化 schema 时超时，同一验证树在独立 PostgreSQL 重跑该用例和全部 686 项存储回归通过，存储全量耗时 1125.003 秒。`go vet`、Staticcheck `U1000`、空库两次加载及 56 个 SQL 函数体校验通过。可选 Webhook 归档恢复演练按默认条件跳过，临时数据库和容器已清理。

### 计划表补齐 第 4 步　基线对比与计划表附带基线日期

- 分支 `feature/plan-baseline-compare`，提交 `140d8e1`，父提交为 `9b81657`。
- 新增 `POST /open/v1/projects/{projectId}/records/{recordId}/plan/baselines:compare`，支持单基线对当前实时计划对比以及双基线对比。返回四种行状态（`added`/`removed`/`changed`/`unchanged`）、按企业工作日历（含地区节假日）计算的开始/结束/工期偏差（正数表示推迟）、估时变化和负责人变更标记，并支持 `changedOnly`、`minVarianceWorkdays`、`rowKinds` 筛选及整体汇总（推迟/提前/新增/删除行数和项目结束日期偏差）。
- `GET /open/v1/projects/{projectId}/records/{recordId}/plan` 新增 `baselineId` 查询参数（可与 `criticalPath=true` 同时使用），在 `RecordPlan` 附带基线摘要与 `baselinePartial`，在每条匹配可见行末尾附带 `baselineSchedule`。
- 读取和对比均按读者当前权限实时过滤，隐藏行不进入结果也不影响项目结束日期偏差，并标记 `partial: true`。
- 最终验证树 `6bc9f65cd85bf6fe17d5e76f6558c7aa163c7885` 全量回归通过：存储层 677 项（1153.406 秒）、API 及其他后端包共 290 项（API 91.527 秒），`go vet` 和 Staticcheck `U1000` 均干净；空库连续两次迁移验证 164 张表、55 个 SQL 函数体与单一基线通过，临时 schema 已清理。审核材料见 `docs/plan-table-review.md`。

### 第 3 步　计划表评审要素结论

- 分支 `feature/review-plan-element-gates`，提交 `266bf17`，父提交 `148de84`。计划表生成明细增加 `elementKey`、`requireConclusion`、`conclusionNodeId` 和 `gateState`。门禁状态区分满足、待完成或待结论、已产生不满足的结论以及裁剪。
- 节点汇总返回可见生成要素总数、已满足数量和正在阻塞的必需要素数。实际门禁依旧按全部证据计算。计划表任一要素或绑定结论不可读时，使用 `elementsHidden`，省略三个数量。受限来源节点省略要素明细和汇总。裁剪项按回收站读取权限展示，解除绑定后的普通工作项从原计划移除。
- 查询只加载当前读者可访问的来源和节点组合。OpenAPI 更新现有计划表返回契约，数据库基线和排期相关实现未涉及。
- 验证树 `a66acac522c472b825ed619950d412ee47cab159` 通过独立 PostgreSQL 全量回归。存储层 689 项，1173.899 秒。API 259 项及其他后端包、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过，临时容器已清理。

### 第 4 步　评审问题

- 分支 `feature/review-issues`，提交 `9957e0d`，父提交 `266bf17`。节点的 `issues` 配置选择普通工作项类型、与来源类型端点一致的关系和完成门禁。项目管理员或当前节点负责人提出问题时，工作项、关系、来源节点轮次、可选要素、事件及通知在同一事务内写入。
- `open_issues` 阻止节点完成。同节点旧轮次的问题持续生效，直到问题进入完成状态类别、归档或移入回收站。相同流程升级和显式跨流程节点映射保留门禁与原始来源。无关流程使用相同节点标识时各自保留各自的历史。问题关闭后自动节点重查，跨空间一次性动作恢复原任务和原来源事件。
- 新增现有项目工作项下的 `review-issues` 提出及分页读取接口。成员和具备工作项读取授权的应用按当前权限查询。权限先于分页，受限问题和关联要素不泄露身份或数量。合规的公开事件 `work_item.review_issue_raised` 只携带 ID。问题负责人和来源关注者沿用现有成员收件箱并去重，通知内容使用当前可读的问题。
- 在 `0001_baseline.sql` 末尾追加 `record_review_issues` 和 `member_review_issue_notifications`，并为公开事件新增同源同目标投影。保留受历史问题和本地配置使用的类型复用依赖。
- 验证树 `03c36b373f2cfbcc47a16dd4ff754e922c10eb5c` 通过独立 PostgreSQL 全量回归。存储层 697 项，1213.589 秒。API 261 项及其他后端包、`go vet` 和 Staticcheck `U1000` 通过。空库连续两次加载、162 张表、57 个 SQL 函数体验证通过。可选 Webhook 归档恢复演练按默认条件跳过，临时容器已清理。

### 第 5 步　可配置的评审通过规则

- 分支 `feature/review-conclusion-rules`，提交 `0891887`，父提交 `9957e0d`。比例规则保留 `more_than` 和 `at_least`，新增一票否决 `veto`、全票 `unanimous` 和可选最少票数 `quorum`。现有比例规则和个人结论路径保留，配置新规则时单人会签也可以按规则求值。
- `source: elements` 按固定结论绑定汇总，可用 `requiredElementsOnly` 只统计必需要素。未下结论的要素不进入比例及有效票数，仍会使全票未命中。裁剪项退出汇总，仍绑定的归档失败结论可继续否决。流程迁移为使用要素规则的节点开新轮次，并生成该代次的要素。
- 现有确认、能力预览、通知快捷操作和试跑共用同一求值逻辑。发布校验使用展开后的节点资源与规划交付物绑定。OpenAPI 补齐字段约束和模拟输入，数据库基线未变化。
- 验证树 `d91a1ea4872311f6d5202ca21dd97bf60cf1b899` 通过独立 PostgreSQL 全量回归。存储层 704 项，1154.083 秒。API 263 项及其他后端包、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档恢复演练按默认条件跳过，临时容器已清理。


### 交付前重放与回归

五个评审提交已重放到包含 Gemini 计划表的本地 `master`（`11edea9`），保留分支并依次对应 `cf8f900`、`f7dde45`、`07f89e1`、`78afe8e`、`5659f64`。最终树 `beb3d081f0d691d4a7d29bf0b173812afa4438c9` 的独立 PostgreSQL 回归通过。存储层 714 项，1184.007 秒。API 269 项及其他后端包、`go vet` 和 Staticcheck `U1000` 通过。空库连续加载两次，166 张表、57 个 SQL 函数体验证通过。另有 3 个复用同步定向回归通过。可选 Webhook 归档用例按默认条件跳过，临时容器已清理。


## 全局搜索第 1 步　搜索文档与索引维护

- 分支 `feature/search-index`，提交 `ed11a7a`，基线 `8aa0b4f`。在单一基线末尾增加 `search_documents`。通过现有迁移锁在数据库共享的 `extensions` schema 中安装 `pg_trgm`。独立应用 schema 使用带限定名的 GIN 操作符类。
- 工作项、描述字段、Markdown 评论及各类目录标题在各自业务事务内维护。归档状态保留在业务表并供查询实时读取。解绑但保留的历史文本可在重建时恢复，查询将继续检查当前绑定和权限。新增 `ones search-reindex [--project=ID]` 分批重建。
- 验证树 `0e4e5321cd8312f00828805d29cdb86fc9cef6a8`。PostgreSQL 17 空库连续两次加载，167 张表、57 个 SQL 函数体验证通过。全量执行 721 项存储层和 269 项 API 测试及其他后端包。全景度量参数和 200 项目全景 HTTP 两个用例首次超时，同一验证树使用 PostgreSQL 默认执行设置分别复跑通过。新建工作项的默认时间戳使用同一时钟，HTTP 测试对齐服务的路由时限，测试临时 schema 清理时限调整为 30 秒。 `go vet` 和 Staticcheck `U1000` 通过，临时容器已清理。可选 Webhook 归档用例按默认条件跳过。

## 性能与规模基准（阶段四）

### 第 1 步　规模数据生成器

- 分支 `feature/perf-seed`，提交 `663ccfb`，父提交为 `master` 的 `11edea9`。新增 `internal/bench` 包及 `ones bench-seed --scale=S|M|L --seed=N` 命令，在解析连接串与连接后双重校验 `current_database() = 'ones_bench'`，拒绝一切非 `ones_bench` 数据库。
- 通过真实 `CreateProject(software)` 与项目定义草稿发布构建原型配置（含状态流、节点流 `requirement-node-flow`、自定义数值/单选/公式字段以及 `participants` 读取受限的 `bug` 类型），随后以确定性种子（PCG + RFC 9562 UUIDv7）与流式分批 `pgx.CopyFrom` 生成租户、成员、空间、项目、工作项、父子层级、关联、节点轮次、评论、审计、成员通知、全景视图、项目度量视图、10 图表度量看板、跨项目计划依赖与自动化规则。同时修复 `record_plan_critical_path.go` 中跨项目节点前置排期查询误写表名的问题，复用 `loadRecordPlanSettings`。
- 在 `ones_bench` 实测全部三档规模并全部通过业务接口及三身份权限抽查：S 档（2 万工作项、4 万通知）两次 `--seed=42` 校验和完全一致（`5cd6e0be...`），耗时 48.97s，Go 峰值堆 21.3 MB；M 档（20 万工作项、100 万通知）总耗时 454.05s（7 分 34 秒，远低于 15 分钟目标，其中纯生成 312.8s），Go 峰值堆 18.7 MB / Sys 50.6 MB；L 档（100 万工作项、1000 万通知）总耗时 5898.55s，Go 峰值堆 45.0 MB / Sys 71.8 MB（远低于 1 GB 上限）。
- 验证树 `eca6510b63a8647ba919f3a0a7bd3ff95fda26f5` 通过 PostgreSQL 全量回归：存储层 677 项（1117.480s）、API 111.525s 及其他后端包共 295 项全部通过，`go vet` 与 Staticcheck `U1000` 均干净。

### 第 2 步　读取基准

- 分支 `feature/perf-read-bench`，提交 `8102e54`，父提交 `663ccfb`。新增 `ones bench-run --scenarios=... --duration=...` 命令，直接调用存储层覆盖全部 12 项核心读取场景，并内置本地 Kratos HTTP 服务对 5 项关键接口做 HTTP 对照；全部场景按项目管理员、受权限限制的普通成员、应用三种身份分别运行（成员专属接口验证应用拒绝并标记 `N/A`）。
- 集成 `pgx.QueryTracer` 捕获慢查询 SQL 与绑定参数，凡 p95 超出目标的存储层场景自动执行 `EXPLAIN (ANALYZE, BUFFERS)` 并输出 Markdown + JSON 双格式报告（含机器/PostgreSQL 参数、数据规模与提交号）。
- 在 M 档 `ones_bench`（20 万工作项、100 万通知）产出首份基准报告 `docs/perf/2026-12-01-M.md` 与 `.json`：12 项存储层场景中 9 项已达标，暴露 3 项超标场景——`panorama_metrics_100_2d`（管理员 p95 = 26,658.87 ms，受限成员超时，主因为 100 分支 `UNION ALL` 中 200 个相关 `field_options` 子查询触发 3,806 个 LLVM JIT 函数并导致 2040 kB 磁盘外部排序）、`project_view_charts`（管理员 p95 = 1,091.50 ms）与 `metric_board_10_charts`（管理员 582.81 ms / 受限成员 574.08 ms）。
- 验证树 `07645670439a32b0128f7b8e34d23fc58567a054` 通过 PostgreSQL 全量回归：存储层 677 项（1251.020s）、API 120.272s、bench 26.914s 及其他后端包共 297 项全部通过，`go vet` 与 Staticcheck `U1000` 均干净。

### 第 3 步　并发写入压测

- 分支 `feature/perf-write-load`，提交 `033fade`，父提交 `8102e54`。新增 `ones bench-write` 命令，支持 50 并发写入者同项目（`single_project_50w`）与 200 并发写入者分散 50 项目（`multi_project_200w`）混合压测（创建、更新字段、节点流转、评论 @提及），压测全程并行运行自动化执行与通知/Webhook 投递后台协程，并以 100ms 间隔采样 `pg_locks` + `pg_stat_activity` 锁等待。
- 压测结束后自动排空后台队列并对账 `audit_events`、`event_outbox`、`member_comment_mention_notifications`、`automation_runs` 及待投递积压数，输出 Markdown + JSON 双格式报告至 `docs/perf/2026-12-01-write.{md,json}`。
- 在 M 档 `ones_bench` 实测结果：两项场景均 **0 死锁**、**0 意外错误**、**100% 对账通过**且排空后积压均为 0（`single_project_50w` 成功提交 1,133 笔，@提及通知 333/333，自动化运行 379 次，吞吐 18.3 ops/s，p95 = 2,977.89 ms；`multi_project_200w` 成功提交 19,751 笔，@提及通知 5,228/5,228，自动化运行 6,324 次，吞吐 325.2 ops/s，p95 = 1,321.44 ms）。锁采样定位最大锁竞争点为项目级排他锁 `SELECT ... FROM projects p ... FOR UPDATE OF p`（单项目采样 21,042 次，多项目采样 2,071 次）。
- 验证树 `23637d34cd2a0b0a23a2d27ce2f6513eeed1388b` 通过 PostgreSQL 全量回归：存储层 677 项（1215.834s）、API 99.849s、bench 61.575s 及其他后端包共 298 项全部通过，`go vet` 与 Staticcheck `U1000` 均干净。

### 第 4 步　慢查询清单与修复

- 先将第 1–3 步重放到包含阶段二评审管理的 `master`（`8aa0b4f`，分别对应 `d1accb0`、`d8c7227`、`bc016dd`），随后在分支 `feature/perf-slow-queries` 提交 `a156ec9`。未改动任何评审管理代码，未新增数据库索引（保持 `0001_baseline.sql` 零变更），不改变任何接口行为和权限语义。
- 在 `panoramaColumnValue` 将 `select` 映射列的每行 `field_options` 相关子查询改为同事务已加载选项的参数化 JSONB 映射查表；提取 `entityTypeUnrestricted` 公共函数并在 `newRecordQueryStatementWithVisibility` 为管理员及已验证无限制类型省略冗余的 12 表 `recordVisibilitySQL` 子计划；新增 `disableWideUnionParallelism` 防止宽 `UNION ALL` 并行计划触发 64 MB `/dev/shm` 共享内存不足；在 `myWorkAssignedRecordsSQL` 使用 `AS MATERIALIZED` + `JOIN LATERAL` 消除 JSONB 谓词估算偏差导致的 `record_node_attempts` 全租户扫描风险。
- 在合并 `8aa0b4f` 后的 M 档 `ones_bench` 重测读取基准（`docs/perf/2026-12-02-M.{md,json}`）：**全部 12 项存储场景 + 5 项 HTTP 对照场景三身份 100% 达标**——`panorama_metrics_100_2d` 管理员从 `26,658.87 ms` 降至 `178.60 ms`（149×），受限成员从 >60s 超时降至 `165.91 ms`（>360×）；`project_view_charts` 管理员从 `1,091.50 ms` 降至 `59.99 ms`（18.2×）；`metric_board_10_charts` 管理员从 `582.81 ms` 降至 `72.82 ms`（8.0×）、受限成员从 `574.08 ms` 降至 `440.02 ms`。重测写入压测（`docs/perf/2026-12-02-write.{md,json}`）确认 0 死锁、0 意外错误、100% 对账通过且多项目写入无退化（325.2 → 330.4 ops/s）；完整慢查询清单及 `FOR UPDATE OF p` 项目级写锁结构性限制记录于 `docs/perf/slow-queries.md`。
- 验证树 `9ad2f60fb5991f7938485a50f8f521451b55b5ce` 通过合并 `8aa0b4f` 后的 PostgreSQL 全量回归：存储层 715 项（1185.201s）、API 95.005s、bench 50.580s 及其他后端包共 308 项全部通过，`go vet` 与 Staticcheck `U1000` 均干净。

### 第 5 步　文档与快速基准

- 分支 `feature/perf-docs-fast`，提交 `dcc71da`，父提交 `a156ec9`。新增 `ones bench-fast`（S 档重建校验 + 13 项关键读取/HTTP 场景）与 `--compare=<基线.json>` 报告对比能力（`internal/bench/compare.go`、`compare_test.go`），在 Markdown 与 JSON 报告中输出各场景/身份的 p95 差值、变化百分比及 `IMPROVED` / `STABLE` / `REGRESSED` 判定；`README.md` 新增「性能基准」章节说明 `ones_bench` 建库、数据生成、读写压测、快速基准与报告位置。
- 在 `ones_bench` 实测 `ones bench-fast --seed=42 --duration=2s`：从零生成 S 档数据 48.69s + 13 项读取/HTTP 基准 64.82s，**全程 113.54 秒（1 分 54 秒，远低于 5 分钟目标）**，13/13 场景三身份全部 PASS（`docs/perf/2026-12-02-S-fast.{md,json}`），并端到端验证 `--skip-seed --compare=...` 对比表输出正常。
- 最终验证树 `1e6ae770d76b32955a771932d49a42b21b1ae66e` 通过合并 `8aa0b4f` 后的 PostgreSQL 全量回归：存储层 715 项（1150.799s）、API 94.274s、bench 55.642s 及其他后端包共 310 项全部通过，`go vet` 与 Staticcheck `U1000` 均干净；所有 5 个分支已基于最新 `master`（`8aa0b4f`）叠成一条线，审核材料见 `docs/perf-review.md`。





## 全局搜索第 2 步　工作项搜索与联想

- 分支 `feature/search-api`，提交 `4ecfc7b`。新增 `POST /open/v1/search` 和 `GET /open/v1/search:suggest`，并更新 OpenAPI 路由契约。工作项搜索支持项目、空间、类型、创建人、参与人、时间、匹配范围、完成和归档筛选。1 至 2 字符仅匹配标题前缀。摘要用 Unicode 码点区间返回高亮。
- 读取时复用工作项和字段权限。仅授权片段进入排序、总数和摘要。应用还须通过有效凭证和项目授权。计数上限为 1000，后续页按排序、更新时间和稳定标识进行游标定位。
- 验证树 `b2b9dbd73cef0f08eb8ac716898a7f4be158a56f` 在独立 PostgreSQL 17 通过 724 项存储测试（1179.931 秒）、272 项 API 测试（101.521 秒）及其他后端包。`go vet` 和 Staticcheck `U1000` 通过。167 张表和 57 个 SQL 函数体验证通过。可选 Webhook 归档用例按默认条件跳过，临时容器已清理。


## 全局搜索第 3 步　视图、图表、看板和项目

- 分支 `feature/search-catalog`，提交 `6f03492`。四个分类均可查询。目录查询复用项目及空间访问、个人与受限视图、看板和图表归属权限，在排序和计数前筛除无权读取的对象。应用访问全景图表须持有所有来源项目的授权。
- 图表的实际归属与索引存储键独立，按项目筛选可找到该项目看板内的图表。结果返回对象标识、归属和相对 GET 路径。应用的项目命中使用项目目录加 ID。归档工作项使用成员可读的归档列表加 ID，应用沿用当前归档访问边界。
- 验证树 `9ddd094dd5663f8d2fde71d8bec696962a1a2d91` 在独立 PostgreSQL 17 通过 726 项存储测试（1205.162 秒）、272 项 API 测试（95.296 秒）及其他后端包。目录权限、图表归属、分组、归档链接的定向测试通过。167 张表、57 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档用例按默认条件跳过，临时容器已清理。


## 全局搜索第 4 步　最近访问

- 分支 `feature/search-recent`，提交 `d38408f`。单一基线末尾增加 `search_recent_items`。成员通过 `POST /open/v1/me/recent-items` 显式上报工作项、视图和看板，事务内按成员去重并裁剪到最新 100 条。
- `GET /open/v1/me/recent-items` 和空词建议共用已授权资源查询，实时处理人员、用户组、父级资源和回收状态。客户端不会收到被过滤的原始数量。连续访问同一对象更新最近访问时间。空词建议为成员返回 `recentItems`。
- 验证树 `b890ab7da7728f41d6bd6d968b5ce6a8dc031c04` 在独立 PostgreSQL 17 通过 728 项存储测试（1200.528 秒）、275 项 API 测试（85.538 秒）及其他后端包。并发 108 次上报、权限撤销、空词建议和 HTTP 路由契约定向验收通过。168 张表、57 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档用例按默认条件跳过，临时容器已清理。


## 全局搜索第 5 步　性能与契约

- 分支 `feature/search-validation`，提交 `c20f18a`。新增目录范围索引，缩小各目录分类的候选扫描范围。标题专用查询按唯一键直接分页，摘要只读取当页片段。工作项候选先关联当前授权项目，消除高命中计划的重复扫描，继续复用工作项类型权限。OpenAPI 和 README 补齐查询、索引和部署说明。
- M 档在 200,000 条工作项、1,000 名成员、200 个项目、20 个空间上实测。联想 p95 49.9–72.3 ms，普通首页 80.3–368.1 ms，重建 10,000 条 11.59 秒。高命中首页 p95 963.5 ms，超过 400 ms 目标，采样没有超时。最新 1,000 次写入对照为 33.07 秒到 36.63 秒，p95 分别为 56.50 ms 和 54.68 ms。
- 验证树 `eeaaa02d445fb54b2faadad7c8de9021049cbf82` 在独立 PostgreSQL 17 通过 728 项存储测试（1173.241 秒，另有两个性能用例按显式开启条件跳过）、275 项 API 测试（86.690 秒）及其他后端包。性能用例均在专用库实际运行。168 张表、57 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。可选 Webhook 归档用例按默认条件跳过，临时容器已清理。


## 全局搜索　叠加分支最终回归

- 在 `backend-search` 执行 `git rebase --update-refs master`，当前本地基线为 `8aa0b4f`，五步提交按顺序叠加，最终提交为 `c20f18a`。
- 最终树 `eeaaa02d445fb54b2faadad7c8de9021049cbf82` 再次通过 728 项存储测试（1143.209 秒）、275 项 API 测试（84.285 秒）及其他后端包。168 张应用表、57 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。两项按需性能测试已在专用库实测，最终回归容器已清理。
- 五步分支、测试和性能数据见 [全局搜索审核交接](./global-search-review.md)。


## 授权基座第 1 步　基线、权限目录与双世界测试

开工基线为 `6dbe5e374d633921a92695da9f6616f6db828b4e`。已从 master 核对阶段七末提交 `c20f18a` 和阶段四末提交 `6dbe5e3`，从该基线新建 `backend-authz` 的 `feature/authz`。HTTP 登记表核对 381 个 `method + path`，其中 99 个接受安装令牌。运维及进程入口单独登记 21 个命令。权限点文档由目录生成。

定向 PostgreSQL 验证使用同一读者和同一可见状态。工作项详情、字段、列表、CSV、回收站、只读计划草稿、全景查询、搜索、联想、最近访问、通知和客户事件已有真实 HTTP 对照。加密事件游标保留外形检查，两边分别用各自的游标翻到末页，再验证一次空尾页。负向对照故意包含无权行，断言框架能报告差异。计划、全景编辑者操作和其他确认差异在第 2 步验收。

### SQL 往返基线

使用阶段四回归的读场景作规模对照。以下为本仓库实际 store 方法在独立 PostgreSQL 17.7 上的固定小夹具数据，包含事务边界，计划由相同 SQL 和实参生成。该夹具用于复查查询往返和访问路径。

| 操作 | 数据查询 | 含事务边界 | 执行计划摘录 |
| --- | ---: | ---: | --- |
| 工作项详情 | 6 | 8 | 后续步骤按同一工作项重跑 |
| 工作项列表 | 5 | 7 | `records_query_created` 索引扫描，先限制选中记录再投影字段 |
| 计划树含关键路径 | 12 | 14 | 递归合并、`tasks_by_owner`、`task_dependencies_by_predecessor` |
| 两项目工作项查询 | 8 | 10 | 两个来源各用 `records_query_created` 和 Limit |

### 当前锁和投递边界

- 成员项目写入由 `projectRoleAccess` 锁项目行和直接成员行，再发新语句复核项目范围和成员状态。应用项目授权修改由 `lockApplicationProjectGrant` 按项目、安装顺序取锁，再修改 grant。评估后续改造时以实际授权事实行保持顺序，工作项写入沿用当前锁覆盖，避免额外的项目排他锁。
- 组织目录变更在目录操作中按稳定空间 ID、权限组 ID 顺序尝试 `NOWAIT`。现有撤权测试覆盖先撤直接空间授权和先撤评审资格。部门移动导致间接权限组失效的两种提交顺序仍要补验。
- 客户事件管理按项目、安装、订阅取锁。事件输出按订阅安装、授权代际和当前正文投影渲染。已有用例通过排队后撤权、借旧正文重放和发送前重验。Webhook 的最终检查在签名发送之前。实际 HTTP 请求一旦发出就进入网络边界。
- 个人通知按当前接收成员渲染。通知渠道按项目公共受众渲染，独立于读取配置的成员。阶段三和阶段六迁移时继续验证授权和因果归因，特别是安装身份和公共输出边界。

### 待单独验收

计划交付物标志与汇总、计划草稿编辑者的修订和重置、全景不可用来源数和编辑冲突、图表权限标志、草稿写接口的 read/write scope 矩阵，均按现状列为待修。关键路径远端隐藏端点、关系候选和导出上限待用只改变隐藏数据的成对场景定界。已知的客户事件旧游标会在删除隐藏尾部水位后返回 `event_cursor_history_changed`，现有恢复场景和普通读者的历史保证需要分别核实。

隐藏字段的搜索、联想和列表投影已有稳定夹具。正常写入隐藏字段是否通过全行 revision、时间与游标影响普通读者仍需独立验证。长词搜索的租户候选耗时差异需用无权项目数量对照实测。此前高命中首页 p95 为 963.5 ms 的样本用于尺度参考。

第 1 步提交 `4e30c7a4dd0a5b2c8671c991f185f2264999f975`，验证树 `5c33ad032552b41e3cb970eb975f4786b59f8b5e`。独立 PostgreSQL 连续加载两次基线，验证 168 张应用表和 57 个 SQL 函数体。730 项存储测试通过（1091.681 秒，另有 2 项按需性能测试跳过），282 项 API 测试通过（96.069 秒），另有 8 项基准框架测试通过。其余后端包、`go vet` 和 Staticcheck `U1000` 均通过。可选 Webhook 归档恢复用例按默认条件跳过。签出树已复核，测试容器和本次持有的回归锁已释放。

新增两项具体复查。仅写安装令牌能重置空草稿，保存、重置和发布也会在读 scope 复核前暴露修订冲突。v3 事件游标的认证加密负载含变长事件 ID，空 outbox 和只含首条内部事件的 outbox 都可返回空页，但游标分别为 50 和 98 字符。前者在草稿 scope 矩阵处理，后者需要单独验证固定长度游标。

### 第 2 步首项　计划评审要素的可见范围

读响应中的 `elementsTotal` 统计可读要素，可读且已裁剪的要素仍计入总数。满足数与阻塞数只统计有权读取门禁状态的要素。有生成配置且可读的节点在没有可见要素时返回三个零。受限节点仍可以有公开状态，汇总和详情沿用节点读取门禁。

此项只调整计划读取投影。写入及冲突仍由原命令鉴权和处理。重复读取同一可见状态的结果一致。由可见工作流表达的业务状态会随实际节点状态更新。

计划评审要素已提交 `4b0147bf867d3ca769afc5f673b2e05c8ae3c5c7`，验证树 `6287a98361d1bf8308ba595c2216c853bab45b65`。全量通过 730 项存储测试（1025.390 秒）、283 项 API 测试（94.012 秒）、其他后端包、`go vet` 和 Staticcheck `U1000`。两个按需性能测试和一个 Webhook 归档夹具按常规条件跳过。独立 PostgreSQL 空库基线及 57 个函数体均通过，容器和回归锁已清理。

`TestAuthorizationReviewElementRollupsHTTPNoninterferenceOnPostgres` 用真实 HTTP 覆盖隐藏绑定、不可读的结论和结论要求、编辑者读取归档要素。管理员正向对照证明要素或门禁实际改变。归档和裁剪状态可以独立确定公开门禁，受限归档结论走固定投影。隔离夹具固定可见业务状态和修订，另需验收正常写入是否经全行修订影响读者。

### 第 2 步　草稿安装令牌的读写范围

先独立修正 scope 门禁，再改草稿的可见修订和增量合并。GET 需要 `work_items:read`。保存、重置、发布需要 `work_items:read` 和 `work_items:write`，并在既有写入锁内、读取草稿或比较修订前复核。预演同样需要双 scope。单 scope 调用的授权拒绝与空草稿、非空草稿和输入修订无关。双 scope 安装仍需当前项目和草稿权限。授权通过后，过期修订继续按冲突返回，重放继续校验当前授权和预演哈希。

草稿 scope 的真实 HTTP 矩阵已通过 `TestRecordPlanDraftApplicationScopesHTTPOnPostgres`。测试使用同一安装的仅读、仅写和双 scope 令牌，对空草稿、已保存草稿、缺失根工作项以及匹配和过期修订逐项请求。仅写令牌即使拿到有效预演哈希也会先被拒绝。双 scope 正向覆盖保存、预演、发布和重置。现有共享草稿发布用例同时通过，提交前全量回归等待共享锁。

下一项的契约以调用者可见草稿为界。读响应的版本只反映当前可见变更。增量保存用该版本防止覆盖可见编辑，并在锁内把获准改动合并到最新完整草稿。隐藏变更不使可见版本失效。整份预演、发布、清空需要稳定的完整操作权限，在读取草稿内容前确认。若可见变更冲突，返回刷新后重试。重放重新校验调用者及可见版本。应用的读写 scope 与领域操作权限都要满足。

草稿 scope 修正已提交 `a054d04ff32c40aff7f516668a05734b793dd96c`，验证树 `654e4c1ba20656eb2c22fe8ccefead182e3ee48f`。全量通过 730 项存储测试（1101.794 秒）、284 项 API 测试（97.470 秒）、其余后端包、`go vet` 和 Staticcheck `U1000`。空库基线及 57 个函数体通过，临时容器和本次共享锁已释放。

### 第 2 步　草稿可见修订与增量保存

草稿 API 的 `revision` 改为基于当前调用者可见变更的定长字符串。保存校验可见修订，在事务中更新触及的单元格，保留无权编辑的单元格。内部数据库修订继续承担串行化和发布审计。全量预演、发布和清空的完整操作权限由直接项目管理员持有。项目编辑者和具备双 scope 的安装可按各自权限增量保存。配置中的角色仍用于正式计划的直接发布权限。完整操作在读取草稿前统一验权。冲突只因可观察的当前版本不匹配而返回，发布重放复核当前权限及预演哈希。

草稿增量实现已通过独立 PostgreSQL 定向回归，存储包 27.558 秒，API 包 11.294 秒。新增行级草稿表保留每个工作流代次的节点内容。范围内的数据库读取和写入使用活动行与当前流程绑定。内部草稿修订用于事务 CAS，对外版本绑定调用者和可读流程端点，只包含当前可见编辑。

`TestAuthorizationPlanDraftHTTPEditorNoninterferenceOnPostgres` 验证隐藏行和超出旧上限的暂存行均不改变响应，可见保存保留隐藏内容。两个请求使用同一令牌只成功一次。锁住草稿表后，受限调用者的完整操作仍立即拒绝。此外，真实用例分别覆盖同一行的隐藏槽位、隐藏依赖及关联的线上变动、保存与撤权的两种提交顺序、流程迁移复用节点 ID 和只读里程碑。全量回归已排队，使用独立库并遵守共享锁。

接口调用者需从读取响应取得草稿用的字符串版本。前端的数字类型声明属于后续前端适配。

草稿修正已提交 03d30929fbcfb58834b16d5683dab25c2e61691a，验证树 af4a4ecd3f46aaea1c8b544305733e5b7707c19b。全量通过 740 项存储测试（1201.126 秒，另有 2 项按需测试跳过）、286 项 API 测试（105.601 秒）、其余后端包、go vet 和 Staticcheck U1000。两次空库基线装载和 57 个函数体检查通过，验证容器及本次回归锁已释放。


### 第 2 步　全景和详情指标的权限范围

聚合和下钻只计算当前调用者可见的来源与行。全景的 permissionFiltered 依据安装身份或可见来源上的行读取规则。详情图表的标记依据当前项目访问身份。两个标记都与被剔除的来源数量无关。固定可见查询状态时，重复聚合、完整分页和重放旧游标应给出同样的响应。此项无写入口。可见查询条件或已授权数据改变后，继续使用现有冲突检测。

全景指标的双世界测试把目标空间、调用者、可见记录和内部版本固定，仅增加一个读者无权访问的来源。管理员对照需要能看到新来源并得到不同计数。计划交付物关系、关键路径与导出还有各自的双世界夹具，按独立改动验证。计划侧区分关系候选读取和完整发布。关键路径保留真正可见截断的 partial。导出的 500 条上限以同时通过工作项读取和导出规则的行计算，显式指定 ID 时继续遵循严格模式或跳过不可用项。


原实现的定向复现通过了前置授权和管理员对照。TestAuthorizationPanoramaMetricsHiddenDonorNoninterferenceOnPostgres 在全景聚合、下钻第一页和旧游标续页上均观察到响应差异。移除来源数量比较后，存储定向检查（7.090 秒）和 API 定向检查（6.457 秒）通过。详情图表的用例覆盖可见子项的聚合和续页，并确认管理员能看到新增关联。OpenAPI 保留公开快照固定返回 true 的口径。全量回归已排入共享锁。

其余三项已在同一个独立 PostgreSQL 容器通过 Go overlay 复现（API 用时 12.045 秒）。TestAuthorizationPlanDeliverableRelationsHTTPNoninterferenceOnPostgres 复现入向和出向关系各有一个隐藏端点时，连同原本可见目标一起从计划消失。TestAuthorizationCriticalPathHiddenDonorNoninterferenceOnPostgres 复现本地项目管理员的完整计划响应只因无权读取的后继依赖而改变。TestAuthorizationExportCapCountsOnlyExportableRowsOnPostgres 在普通查询和公式排序均复现第 501 个可读但不可导出项触发 400。当前修改尚未包含这三个修复。


三个修复补丁已在工作树外用 Go overlay 和独立 PostgreSQL 验证，覆盖原有导出、工作项业务线筛选、关键路径、交付物生成和完成逻辑。存储定向测试 15.642 秒，API 定向测试 12.049 秒，均通过。feature/authz 工作树目前只有全景指标这一项待回归改动，后续补丁分别应用并提交。

### 第 2 步　全景设置的可见修订与增量写入

TestAuthorizationPanoramaSettingsHTTPHiddenDonorWritesOnPostgres 在原实现真实复现。所有者保存一个协作者无法访问的来源后，协作者的详情、列表和记录分页响应改变，原有游标续页返回 stale_query_cursor。测试使用正常写入口和同一可见数据，不固定内部版本。定向 API 用时 7.402 秒，之后将验证原可见版本能继续编辑以及可见改动触发过期。

按用途定义全景版本。设置读写绑定调用者和可编辑投影，查询和续页绑定实际可见的来源、排序和可用字段映射。数据库修订只用于事务的并发控制。访问设置、回收和导航命令各自使用其能观察的状态。先校验现有视图权限，再加载可见来源并在相关锁内复核。保存表达增量，既有不可读筛选、字段映射和默认配置继续保留。完整操作需要独立授权。配置上限只能对调用者可观察的内容判定，不能从总来源数和整份占用量得出拒绝。相同可见状态允许旧版本继续操作，真实可见修改后用旧版本返回冲突。


全景设置拆开来源可读性和字段映射可读性。新增受保护映射后，调用者仍能读原有来源和列。设置版本由调用者、视图和可见设置计算，两边授权和可见设置相同时版本一致。初步实现通过纯 Go 单测，覆盖映射独立投影、来源保留和调用者绑定。在真实 PostgreSQL 上另证实原实现加入受保护字段映射后详情及查询响应均改变，旧版本重命名失败。该 HTTP 行为仍需在完整实现中复验。

普通创建关联的容量判断也通过真实 HTTP 复现。新增调用者不可读的关联后，出向上限和入向上限都能把同一请求从 201 变为 409。其读取列表仍相同。稳定地检查完整操作权限之后才能使用真实容量。成员已经能读取的同一关联可以安全地重放。层级关系、从关联视图添加和创建工作项时的初始关联仍需分别确认同类约束。此项与全景字段用例的定向复现共用独立 PostgreSQL，API 用时 9.797 秒。


全景记录查询的读取版本补丁已通过独立 PostgreSQL 定向验证。覆盖可见默认筛选、视图访问和固定范围成员，存储包用时 13.864 秒，相关 API 用时 6.287 秒。设置命令的单测确认省略保留原值、显式空列表只操作当前可见范围、列合并保留不可见映射，新列使用服务端 UUIDv7。该批设置单测用时 0.145 秒，仍需接入保存事务和公开接口后验证真实写入。

直接创建有数量上限的非层级关联已隔离验证修复，定向 API 用时 7.151 秒。新边的完整容量检查要求当前项目管理员。非管理员只能重放一条已可读取的同一关联。安装重放还得先证明 work_items:read。复用插入路径及层级图的授权检查仍待按各自命令验证。

全景指标待验证树 b4bf3434adfd057f0cc96fa236de9267de58a199 的全量回归中，TestProjectModelOnPostgres 在共享的两分钟上下文截止后失败。当时同机有多个 Go 编译进程，此后暂停并行定向任务。等待当前进程退出并释放回归锁，下一轮新建隔离库，先串行复跑该测试，再跑完整套件和静态检查。

## 阶段六：工作项批量导入

- 分支 `feature/import`（位于独立克隆 `backend-import`，基于最新 `master` `6dbe5e3`），共 5 步依次提交，待验收（未合并 `master`）。
- 第 1 步（模板、流式解析与导出对齐）：新增 `GET /open/v1/projects/{projectId}/record-import-template`（支持 `xlsx`/`csv`，按调用者可写字段生成两行表头，xlsx 带隐藏字典表与数据校验）；扩展 `POST /open/v1/projects/{projectId}/records:export` 支持 `format=xlsx` 和 `importable=true` 往返导入；流式解析 UTF-8 CSV（含 BOM）与 `excelize/v2` XLSX，严格执行 10 MB / 5000 行 / 200 列上限不截断。
- 第 2 步（导入会话、映射与预览）：新增 `record_import_sessions` 与 `record_import_rows` 单一基线表（7 天过期，不保留原始文件），提供 `POST /record-imports`、`GET /record-imports/{importId}`、`PUT .../mapping`、`POST .../preview`；支持全部字段类型解析、`__parent` 已有工作项或 `#行号` 引用（含环检测与层级校验）、按列暴露无写权限错误、不可见与不存在引用统一返回 `record_not_found`。
- 第 3 步（后台执行、取消、并发上限与错误报告）：抽出 `createRecordWithPipelineInTransaction` 与 `writeRecordWithLockedPeerProjects` 与 `Store.CreateRecord` 共用同一条事务创建链路；新增 `POST ...:apply`（校验 `previewHash` / 配置修订 / 映射修订，冲突返回 409 `stale_import_preview`，支持 `Idempotency-Key` 重放与冲突检测，按项目最多 1 个、按租户最多 3 个运行中任务限制）、`POST ...:cancel`（保留已创建项，未处理行标跳过）、`GET .../errors?format=csv|xlsx`（附带 `__import_error`/`错误说明` 列可直接改后重导）；后台 worker `RunNextRecordImport` 按 100 行一批事务断点续跑，行级 `SAVEPOINT` 隔离失败，SQL 拓扑顺序保证父行先于子行创建且父失败级联跳过子行。
- 第 4 步（事件、自动化、通知与审计）：导入创建的 `work_item.created` 在审计和客户订阅投影中携带 `origin: "import"` 与 `importId`；自动化 `work_item.created` 触发器新增 `includeImported`（默认 `false`，在 worker SQL 与预览规则中同时过滤，防止批量导入涌入大量自动化执行）；新增 `work_item.import_completed` 汇总审计与可订阅公开事件（配套 SQL 投影函数 `project_customer_record_import_event`，私密类型不外泄）；新增 `member_record_import_notifications` 与站内通知类型 `record_import_completed`，导入过程不给执行人逐条发通知，结束时给发起人发送一条汇总通知（含计数和有错时的 `errorReportUrl`）。
- 第 5 步（来源格式抽象、OpenAPI 与文档）：新增 `recordImportSource` 抽象接口与注册表（`internal/store/record_import_source.go`），本阶段仅注册原生 `ones` 适配器，上传、映射、预览与后台执行统一经由来源适配器调度，为后续外部系统迁移留出扩展点；补齐 `api/openapi.yaml`、`api/events.md` 和 `docs/record-import-review.md`。


首轮全景指标回归终止时，API 287 项通过（118.467 秒），存储包用时 1456.919 秒，因前述超时失败。重新取得回归锁后，同一代码树在独立 PostgreSQL 单独运行 TestProjectModelOnPostgres 通过（57.97 秒），全量套件仍在运行。

全景设置入口已在临时候选代码中实现按可见范围合并、事务内复核和独立版本。查询、指标、看板、固定成员、访问名单、工作量时间表与回收也已接上对应范围。公开图表固定发布时的来源并在读取时复核当前权限。回收恢复递增独立代数，以拒绝恢复前的旧命令。限制针对请求和可见成员，隐藏占用不参与拒绝。设置和回收的 OpenAPI 及成对 HTTP 夹具随改动更新。

独立评审发现三个额外边界。固定成员上限改按可见数量是否增长判定。工作量默认值编辑按顺序锁住提交团队和原先可读团队。保存看到新的来源权限时检查锁覆盖并要求重新取得当前版本。候选改动已完成补丁叠加、Go 格式和 Git 应用检查，编译与独立库定向回归已排队，位于当前全量回归之后。


全景指标和详情图表权限标记已提交 7716b27。独立 PostgreSQL 上串行复跑项目模型 57.97 秒通过。提交树 b4bf3434adfd057f0cc96fa236de9267de58a199 的存储回归 740 项（含 2 项跳过）用时 1152.673 秒，API 回归 287 项用时 117.218 秒，其余包、基线重复加载、go vet 与 Staticcheck U1000 均通过。全景设置候选正在等待共享回归锁。


第 3 步候选仅在临时补丁中准备。统一 HTTP 认证入口按路由目录核对凭据类别和解析出的主体，保留原有 CSRF、路径和会话错误顺序。工作项详情和计划草稿在事务内绑定权限点，移除重复的项目访问检查。安装令牌摘要改为 Store 内部字段，基准夹具通过正常的令牌解析获取身份。独立静态检查发现直接 Store 调用的无效项目 ID 错误和读取上下文绑定两处需要收紧，候选已修正并补上测试。第 2 步通过后才应用第 3 步补丁并验证。


全景合成候选 CC4F27E1 的 Store、API 编译通过。独立库定向回归失败，Store 用时 88.149 秒，API 用时 12.725 秒。已定位聚合与下钻共同版本误把下钻专用的空间显示名算入，导致同一授权视图报过期。候选修补同时核对已保存图表的可用性、事件最小载荷和审计对应、固定成员的可选数组、时间表版本和过期错误断言。旧事件断言仍期望不存在的修订号。候选目前未提交。独立且定向验证过的关键路径修复已应用，正在对暂存树 32e65a88f0d7e351500fc93d563177da25a0b620 做全量回归。


关键路径已提交 cd48207。可见范围过滤先于外部依赖的计数和截断，不可见的依赖变化不会改变 partial。独立 PostgreSQL 上，暂存树 32e65a88f0d7e351500fc93d563177da25a0b620 全量 Store 740 项（含 2 项跳过）用时 1100.09 秒，API 288 项用时 114.293 秒，其余包、基线重复加载、go vet 和 Staticcheck U1000 均通过。全景重试候选 A4EDA54D 已排队，修复聚合与下钻共用的版本、只读详情的列操作、固定成员的请求序列化，并对齐了事件契约文档。


全景候选 E878F4B1 已通过独立 PostgreSQL 定向回归，Store 用时 93.355 秒，API 用时 25.648 秒。其工作树变更已暂存为 03536009e197e52bdf8386b3ce55dad9d553042a，正在运行提交前全量回归。计划关联候选、有关联容量的命令、导出三个独立补丁已重放到这版代码并通过应用检查。现有父子关联的隐藏父项对照用例已准备，实际复现还要经过数据库测试。


全景设置与读取授权已提交 6ec91de。提交树 03536009e197e52bdf8386b3ce55dad9d553042a 的 Store 回归 749 项（含 2 项跳过）用时 1158.481 秒，API 291 项用时 139.577 秒。其余包、空库两次加载基线、57 个 SQL 函数定义、go vet 和 Staticcheck U1000 均通过。计划关联候选的独立补丁已进入下一轮回归。第 4 步的生命周期与公开规则两批候选仅保存到临时补丁。


计划关联候选已提交 0c46d51。提交树 02678084e5f166757ddd51b41cf956fbfaad7830 的 Store 749 项（含 2 项跳过）用时 1117.939 秒，API 292 项用时 142.634 秒。其余包、基线重复加载、go vet 和 Staticcheck U1000 均通过。导出补丁已应用，等待共享回归锁。同队列上有普通关联容量专项验证和父子关系的预期失败对照。


导出回归已取得锁，暂存树 be242f28aac47847ffc75c3a31f8fc88b89a0bcb 正在独立 PostgreSQL 上验证。关联容量首轮专项编译和 Store（31.521 秒）通过，API 的新增夹具因表单布局缺少字段分组失败，已在临时补丁补上并排队重试。父子关联对照将在这批 API 通过后单独运行。按完整类型图决定普通成员能否创建子项可能透露不可读的配置，这个方案目前只作评审。第 4 步两批候选已做静态核对，第 5 步已核对回收、团队工作量的共用选择器和固定字段规则，仍按阶段顺序应用。


导出授权已提交 5828a5c。提交树 be242f28aac47847ffc75c3a31f8fc88b89a0bcb 的 Store 749 项（含 2 项跳过）用时 1108.81 秒，API 293 项用时 142.980 秒。其余包、基线重复加载、go vet 和 Staticcheck U1000 均通过。补齐布局后，普通关联容量专项在同一临时库的 Store 用时 30.102 秒，API 用时 5.092 秒，均通过。父子专项按预期在定向 API 上复现 201 和 409 差异，唯一变量是另一条关系中的不可见父项，编辑者可见的工作项详情一致。普通关联容量已应用待全量回归，父子门禁分开用临时补丁等待专项反证。


父子关联候选取得下一次锁并先完成专项。补丁 E9300492 在已有普通关联容量变更上叠加，独立 PostgreSQL 的 Store 33.149 秒、API 9.458 秒均通过，包含原先暴露隐藏父项的新增请求、可见链接重试以及递归层级校验。正式工作树当前的暂存树 fe4917ecce6b7d2c467d136176b779eb719f4078 只包含普通关联容量，正在全量回归。父子候选会在其提交后单独应用和全量验证。


阶段十的普通成员快捷新建需要一项可见且经发布校验的前置保证。配置发布端可用完整层级类型图校验关闭隐藏深度分支。后续配置变更若破坏已声明保证，应在发布时阻止或显式撤销可见能力。当前阶段八 A 的父子候选用已有操作权限、精确可见重放和全新记录集合保证一致性。第 6 步前两个标记已有临时候选，类型复用来源只进审计上下文，跨空间前置唤醒只影响因果证据采集。


普通关联容量已提交 62ffd0e。暂存树 fe4917ecce6b7d2c467d136176b779eb719f4078 的 Store 749 项（含 2 项跳过）用时 1081.562 秒，API 295 项用时 146.629 秒。其余包、基线重复加载、go vet 和 Staticcheck U1000 均通过。已应用此前专项通过的父子关系修复，作为第 2 步最后一项进入独立全量回归。


父子关系全量回归已取得共享锁，暂存树 be1a62a64cbbcaed015cc7fce76358e5de467dba。第 3 步候选 63E7B677 已对当前工作树通过应用检查，定向验证已排队。本阶段仍以开工确认的 6dbe5e3 为基线。共享 master 此时由导入任务推进到 cd95099，feature/authz 与它的共同祖先仍为 6dbe5e3。


按用户追加的目标第七节，计划在当前父子提交验证后，以 cd95099 或当时更新的 master rebase feature/authz，复跑合成后的全量回归。导入的 9 个相关入口由 8 个 work_items:write 新路由和原 work_items:read 导出构成。登记、后台任务目录和真实 HTTP 会话及令牌对照已有临时候选。第 4 步同时迁移导入汇总的公开类型条件。第 6 步新增事务内的第 8 个标记 recordImportApp，复核授权代际、对端锁和终止审计。导入预览的关系上限和隐藏祖先也列入不干扰验证。


阶段八 A 第 2 步在原基线的最后提交为 f3b57df。父子权限暂存树 be1a62a64cbbcaed015cc7fce76358e5de467dba 的 Store 749 项（含 2 项跳过）用时 1117.259 秒，API 297 项用时 184.642 秒，其余包、基线和静态检查通过。第 3 步首轮独立编译已发现并修正一个测试发布夹具漏传项目 ID；API、authz 和 bench 编译通过，Store 定向测试随 rebase 后的候选重跑。已开始按第七节对齐 master。


feature/authz 已 rebase 到 cd95099，当前 tip 1b9a5c4，共重放 11 笔。新的登记提交 d2cd5b8 含 8 条新增导入路由、既有导出入口、导入权限点、共享后台任务目录和会话/安装令牌 HTTP 对照。导出合成提交 43e0f1f 保留 CSV/XLSX、可重导元数据，并先筛导出授权再计算行数和公式预算。rebase 后待测树 119e56202bdbb6ac024625d08433dada35cb154f，独立库已校验 172 张表和 58 个 SQL 函数。导入迁移函数、往返和批次恢复定向 Store 通过（9.867 秒），路由登记、生成文档和导入 HTTP 定向 API 通过（9.033 秒）。全量仍在运行，另外两类导入授权差异的专项对照在锁后排队。第 3 步候选已适配导入权限目录及应用凭证字段，第 4 步公共规则候选已包含导入汇总。


rebase 后的 1b9a5c4 已完整通过独立 PostgreSQL 回归。树 119e56202bdbb6ac024625d08433dada35cb154f 的 Store 共 773 项（含 2 项跳过），用时 1123.575 秒，API 302 项全部通过，用时 150.901 秒。其余包、基线双载和函数检查、go vet、Staticcheck U1000 均通过。单独的导入预览和导出表头对照已取得下一轮锁。


rebase 后的权限专项已复现隐藏类型的导出标签影响三种格式，以及隐藏祖先改变导入预览。导出表头修复暂存树 d10063e2880394c884d5e0efcf1113688391a0cf，三种数据格式的真实 HTTP 专项通过（6.138 秒），全量正在运行。导入上限对照初次因 CSV 第二行标签与目录不一致被当作数据，已补正，重跑排队。导入映射另有不可读字段 ID 与不存在 ID 的对照及候选修复，和预览一起保持可读但不可写的错误、管理员层级检查和普通任务的文件内归属。第 6 步的导入安装凭证和授权代际也已有临时候选与独立测试。


隐藏类型表头修复已提交 f296cd5。树 d10063e2880394c884d5e0efcf1113688391a0cf 的 Store 773 项（含 2 项跳过）用时 1107.583 秒，API 303 项全部通过（149.383 秒），其余包、双载、go vet 和 Staticcheck U1000 通过。修正过的原实现对照在独立库确认两项导入预览都会因隐藏上限或深度改变响应（4.658 秒）。不可读字段 ID 也在独立 API 对照中触发表头模式和映射错误差异（1.929 秒）。导入预览及映射一起进入提交前验证，OpenAPI 已记录上述边界。后续导入资源组需另验证先前有权读取的已存会话列在撤权后的读取投影。


导入授权首轮 Store 针对旧夹具失败。旧正例把一般关联与需要完整授权的可见父项放在同一行。已拆为可写的普通/跨空间关联正例和可见父项的层级授权拒绝断言，保留三组隐藏和不存在的对照。重跑树 efc69dc47ccd5aae1303316d5109402767459786 的 Store 专项 9.539 秒、API 专项 11.357 秒全部通过，完整回归进行中。第 3 步 rebase 后候选 935C208D 在合成副本通过 Store 25.339 秒、API 13.177 秒、authz 0.462 秒，编译同时覆盖 bench。


导入映射和预览授权已提交 cf46a9c，阶段八 A 第 2 步完成。提交树 efc69dc47ccd5aae1303316d5109402767459786 的 Store 773 项（含 2 项跳过）用时 1090.809 秒，API 306 项全部通过（145.871 秒）。其余包、基线双载、go vet 和 Staticcheck U1000 均通过。第 3 步已应用到工作树并进入正式回归，同一 SQL 夹具将重新记录详情、列表、计划树和多项目查询往返。


第 3 步正式验证树 2af07d139cef0422ff675b82ab0b1cb4c0db5cc3，专项 Store 用时 9.431 秒，API 用时 10.034 秒。相同夹具下详情数据查询从 6 降至 5，含事务语句从 8 降至 7。列表数据查询 5，计划树 12，跨项目 8，均与基线一致。非法主体组合、应用读写矩阵、拒绝顺序、导入登记及 HTTP 对照全部通过。完整回归仍在运行。第 4 步的行生命周期和公共规则已合成，等待独立 SQL/事件专项。


第 3 步已提交 81d44e8。正式验证树 2af07d139cef0422ff675b82ab0b1cb4c0db5cc3 的 Store 775 项（含 2 项跳过）用时 1093.668 秒，API 310 项用时 153.142 秒，authz 5 项用时 0.494 秒。其他包、空库双载、go vet 和 Staticcheck U1000 均通过。第 4 步两个候选叠加后的合成副本已经通过 Store 和 API 编译，正在独立库验证包括第七个客户事件函数的公共规则。


第 4 步两批叠加候选 7B5BC4AB 已通过独立库定向回归，Store 49.831 秒，API 2.296 秒。覆盖当前公开行判定、归档快照、回收及评审事件、跨空间双端、导入汇总、渠道和定时集合。已单独应用首批工作项行生命周期，进入该批提交前全量回归。

第 4 步首批已提交 e3d29ed。验证树 4de7b363537c93e4e62a391ef42a20d046d2e74d 的 Store 用时 1155.868 秒，计 775 项含 2 项性能测试跳过。API 310 项全部通过，用时 162.222 秒。基线两次加载、58 个 SQL 函数、其余包、go vet 和 Staticcheck U1000 均通过。公共投影第二批已暂存为 c5d970590f4214ce504dc0a2b717d8f594d2182e，正在独立 PostgreSQL 上跑全量。

第 5 步叠加公共投影的合成候选 3174E185 已通过独立库专项，Store 28.006 秒、API 14.802 秒。范围包括字段 SQL 与 Go 的规则对照、回收恢复、导入和导出权限，以及团队工作量批量授权。真实 PG 查询追踪验证同一项目多个工作项只发一次团队动作授权查询，并保留原有 500 条候选上限。同一基线夹具的详情、列表、计划和跨项目查询仍参加正式门禁。

第 6 步当前只有临时候选，包含类型复用审计、跨空间前置条件归因、跨项目节点重算、交付物自动轮次、自动化安装、指标摘要、导入安装以及最后的跨空间字段、状态和节点三类凭证。并行核对发现工作项的内部版本、公开更新时间和部分历史关联仍可反映不可读字段或筛选。第 7 步要用真实权限对照验证。已准备评论幂等隔离、关联历史、导入会话撤权和补拉游标的候选，待按序验证。

第 4 步公共投影已提交 a7e5631。验证树 c5d970590f4214ce504dc0a2b717d8f594d2182e 的 Store 专项用时 25.496 秒，Store 全量 775 项含 2 项性能测试跳过，用时 1113.67 秒。API 310 项全部通过，用时 163.071 秒。其他包、独立基线双载、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。当前 master 仍为 cd95099。

第 5 步拆为字段与操作两笔，分拆后比对合并补丁和已验证候选字节一致。第 6 步十一个独立变更已在临时副本完成顺序应用检查，含新增的 recordImportApp 与跨空间字段、状态、节点完成、人员及排期。合成补丁 9300B66E 已取得独立库专项锁，Store 编译通过。字段规则提交前全量排在其后。第 7 步另准备了空间和项目账号暂停后的准入校验、关系删除的筛选权限、公开补拉和 Webhook 的工作项内部修订去除、以及字段变更时钟候选。工作项跨入口的对外修订与写入 CAS 仍需整体核对。

第 5 步字段规则已提交 a1c7f25。验证树 29309d323e923519f978d082577ab40bdfe25c4d 的 Store 专项用时 14.636 秒，Store 全量 776 项含 2 项性能跳过，用时 1229.687 秒。API 310 项全部通过，用时 328.295 秒。独立基线加载、go vet、Staticcheck U1000 和其余包通过。详情、列表、计划树和跨项目基线的数据读取仍分别为 5、5、12、8 条。操作规则的正式回归等共享锁。

第 6 步合成候选 9300B66E 已通过真实 PostgreSQL 专项，Store 224.882 秒、API 14.743 秒，覆盖导入授权代际、系统节点重算、自动化归因、摘要及跨空间执行。独立静态复核确认第 5 步后按顺序应用的 11 份候选与专项的 101 个文件完全相同，各提交仍须单独全量回归。第 7 步首轮组合编译发现两份账号准入夹具误用 MemberSession，已改由已校验会话坐标构造 Store 主体，定向回归待重跑。更完整的工作项版本、通知和事件组合候选已通过应用检查，未进入正式工作树。

第 5 步操作规则已提交 47cbcc6，完成该步。验证树 ac074d84e17bd2fe93679f8d5f912d44acd8a25f 的 Store 专项用时 40.785 秒，Store 全量 778 项含 2 项性能跳过，用时 1222.657 秒。API 310 项全部通过，用时 197.426 秒。其他包、基线校验、go vet 和 Staticcheck U1000 均通过。批量团队工作量追踪确认每项目一次权限查询，详情、列表、计划和跨项目的基础读次数仍为 5、5、12、8。

第 6 步开始在 feature/authz 逐包运行独立全量和精确提交。第一包含类型复用审计，验证树 c0414a5f091706f24be90a184c44725f6ee38c7f。第 7 步核心候选编译找到三处旧字段夹具引用，包括历史的两个原始修订引用及一个错误的项目配置假响应。已修正独立候选，待重跑。第 7 步另外已准备平台、租户、应用、看板、全景、项目视图和计划读取的作用域接入，以及待验证的节点轮次版本与工作项批量和回收命令版本。当前 master 仍为 cd95099。

第 6 步类型复用归因已提交 7a7d30c。验证树 c0414a5f091706f24be90a184c44725f6ee38c7f 的 Store 专项通过（22.720 秒）。Store 全量 779 项含 2 项性能跳过，用时 1249.562 秒。API 310 项全部通过，用时 178.148 秒。其他包、基线双载、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。跨空间前置条件归因包已排队。第 7 步修正后的核心候选已取得共享锁，使用从 47cbcc6 导出的临时副本运行专项。

第 6 步前置条件归因专项通过（17.310 秒），验证树 226a9952def222c02a6e6e00735ed8326eb614fc 正在跑全量。第 7 步临时副本的 Store 和 API 编译通过，authz 单元测试还有三个旧项目上下文构造调用，已迁移并排队重跑。扩展作用域候选已在同一提交的独立副本中通过应用检查。已确认共享视图执行和完整排期不能借不可读的配置或关系决定普通调用者的结果。共享视图正在增加显式的条件执行受众，保留原配置与预期筛选。完整排期、归档和节点完成的读写契约仍需分别验证。

第 6 步跨空间前置条件归因已提交 006cb1e。验证树 226a9952def222c02a6e6e00735ed8326eb614fc 的 Store 全量 779 项含 2 项性能测试跳过，用时 1255.538 秒。API 310 项全部通过，用时 194.833 秒。其他包、基线双载、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。下一包是节点启动，和第 7 步独立候选一起等共享回归锁。

第 7 步核心候选 A933BCD9 已在独立 PostgreSQL 跑完首轮专项。Store 104.862 秒，API 39.947 秒，授权单元包通过。Store 的评论测试仍要求同一幂等键跨工作项冲突。API 有两处关联用例尝试发布平台本已禁止的受限筛选字段，一处导入类型夹具把必传数组编码为 null，一处仍期待客户事件包含内部行修订。修正后的第二轮 API 专项已通过导入、关联删除、原生工作项三项。历史专项改用接收字符串修订号的工作项响应类型，待重跑。

第 7 步正在按资源组合候选。通知和事件已产出相对第 6 步最终候选的独立补丁。视图、完整排期、工作项和节点候选已通过顺序应用检查。组合编译暴露了节点版本切换后仍使用原始数字的测试调用，正按操作者和实际轮次改用作用域修订号。完整归档、评审要素及视图成员权限的实现与成对用例已在临时副本准备。确认普通节点操作还会同步暴露隐藏门禁，已准备独立提交授权和持久化任务候选，接口切换及事务执行仍待验证。正式分支仍为 006cb1e，共享锁由搜索性能任务持有。

第 7 步核心候选第二轮 API 专项四项通过，共 12.441 秒。用例包括 `TestAuthorizationRecordHistoryRestrictedRelationSelectorOnPostgres`、`TestAuthorizationRecordLinkDeleteSelectorOnPostgres`、`TestAuthorizationRecordImportRevokedMetadataHTTPOnPostgres` 和 `TestNativeWorkItemHTTPOnPostgres`。关联用例先经正常发布获得公开筛选定义，再在临时库内部造出受限筛选资料验证拒绝规则。客户事件继续匹配同一审计事件 ID，响应体不含原始工作项修订。

评论幂等、事件游标和回收事件的 Store 专项已重新通过，用时 11.510 秒。第 6 步节点启动归因包取得共享锁，验证树 43d58e904e8a562a9cbea4a063da1725c6ca218a 完成基线双载和 61 个 SQL 函数校验。节点启动、跨项目唤醒及自动化因果 Store 专项通过，用时 31.048 秒，正在跑该提交的全量回归。第 7 步通知事件、配置身份、工作项内容关联的相对补丁已各自组合完成，分别涉及 32、36、18 个文件，待独立复核和正式回归。其余资源候选仍在临时副本验证。

独立复核发现普通事件续页此前会越过不可见尾部，恢复后若在该位置写入新可见事件可能漏读。修正后，普通游标按最后交付的事件推进，显式检查点仍保留调用者选定的起点。新候选 F810B6C7 的 Store 专项通过，用时 16.704 秒，覆盖隐藏位置复用、客户事件及 UUID 关联。复核同时发现停用账号仍能从 Store 直接看或撤销自己的令牌，已补活跃操作者校验和撤销锁顺序用例，待实库验证。节点持久化回执、会签和异步入口目前只在独立副本中组合验证。

配置身份和工作项内容的组合候选 9EF2EC82 在 PostgreSQL 通过 Store 专项，用时 20.550 秒。覆盖停用账号查询或撤回令牌、真实事务的撤销锁顺序、模板删除来源后的出处隐藏及恢复、个人关注租户作用域和评论。节点持久化回执、会签、批量回滚、评审要素带作用域授权的 Store 专项通过，用时 24.368 秒。节点接口、通知、撤回和工作器启动加入独立候选 D73AA8E5，API 专项正在验证。以上候选均未进入正式分支。

第 6 步节点启动归因已提交 b5ff517。验证树 43d58e904e8a562a9cbea4a063da1725c6ca218a 的 Store 全量 780 项含 2 项性能跳过，用时 1435.798 秒。API 310 项全部通过，用时 177.242 秒。其余包、基线双载、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。下一包绑定自动交付物的当前轮次，等待共享锁。

第 7 步节点异步入口、通知回执、撤回、共享视图度量和权限契约的 API 专项已通过，用时 15.581 秒。候选用项目内生成器重新生成了权限目录。普通计划的工作项、活动和设置修订号已与节点提交、身份及事件候选组合，包含同工作流版本重新绑定的并发校验，正在验证 PostgreSQL Store 专项。正式分支仍按第 6 步的逐凭证顺序推进。

第 6 步自动交付物归因已提交 `87429d2`。验证树 `9cc1f45dfaac244804623db3b0a6ae824e1be22d` 的 Store 专项用时 35.452 秒。Store 全量 782 项含 2 项性能测试跳过，用时 1251.819 秒。API 全量 310 项，用时 229.394 秒。其余包、迁移重复执行、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。下一包是按当前安装授权执行自动化，正等共享回归锁。

第 7 步组合候选修正旧计划和节点测试中的数字修订号。独立 PostgreSQL Store 专项通过，用时 48.259 秒，覆盖跨项目排期范围及撤回、计划设置版本、节点异步会签和权限变更、附件批量声明、归档与停用锁顺序。三处 HTTP 测试的回执断言也已修正并通过。评论、关注、历史及附件组的独立候选已通过 API 16.806 秒和 Store 23.666 秒专项。附件额度候选保留项目 250 MiB 总上限，按上传身份预留额度，新项目初始预留为零。项目视图及共用工作项修订号的独立补丁已过应用和语法检查，正在验证其余包的编译与测试依赖。这些候选尚未进入 `feature/authz`。

第 6 步自动化安装凭证的验证树为 `2005122a7ab5cf26e97968d763f9846e45aa9e70`。基线及 61 个 SQL 函数校验完成，Store 专项 74.463 秒，正在跑全量。第 7 步应用项目授权在独立 PostgreSQL 通过账号停用和管理员撤权各两种事务顺序，随账号与令牌检查共 10.541 秒。项目授权和完整计划写入随后共用同一个管理员授权锁，已排队重验。

第 7 步复核发现回收站原先根据全部类型是否配置恢复规则决定准入。现在按项目角色准入，并逐条检查可见性和显式恢复权限。`TestRecordRecycleAdmissionIgnoresHiddenTypePoliciesOnPostgres` 已通过。排期新增边、完整排期及草稿发布使用当前事务的租户拓扑授权。`TestDirectPlanTopologyRequiresCompleteAuthorityOnPostgres` 和 `TestDirectProjectAdministratorCannotObserveHiddenPlanTopologyOnPostgres` 已通过。现有边的精确删除、原样重试、现有日期规则的偏移编辑和普通草稿保存继续使用局部权限。普通创建或导入保留工作项本身，跨项目默认日期规则只在当前操作者拥有完整拓扑权限时应用。该候选的 API 专项通过，用时 8.818 秒。正在重跑调整后的旧模板、预设及回收站夹具和搜索、工时接入测试。

第 6 步自动化执行凭证已提交 `5358657`。验证树 `2005122a7ab5cf26e97968d763f9846e45aa9e70` 的 Store 全量 783 项含 2 项性能跳过，用时 1284.384 秒。API 全量 310 项，用时 229.855 秒。其余包、基线、61 个 SQL 函数、go vet 和 Staticcheck U1000 均通过。度量摘要的安装和发布者凭证包已排队。

第 7 步组合候选通过 API 12.222 秒和 Store 54.277 秒专项，覆盖管理员授权锁、排期与日期规则、工作项回收、任务模板、搜索和最近访问、工时及自动化规则。自动化审计继承的因果信息已从 `Principal` 移至当前事务与租户的上下文，Store 专项另通过 42.722 秒。独立视图包的 Store 专项通过 15.268 秒，API 验证发现固定成员更新曾返回存储修订号，已改用与视图读取一致的权限投影。正在重验该包及其后面的计划包。这些候选仍待正式分组全量回归。

第 7 步计划、节点、交付物和评审的独立候选通过临时 PostgreSQL 专项，API 14.534 秒，Store 127.794 秒。覆盖拓扑凭证的事务和租户隔离、跨项目依赖及排期撤回、四类节点意图、静默评审会签及评审要素正反例。第 6、7 步共 18 份候选按顺序从 47cbcc6 的归档重放后，与当前临时完整候选的源码和数据库基线一致。看板和全景独立候选还在执行 Store 专项。第 6 步度量摘要组已获得回归锁，验证树 445b5c5610b3ed9dc8eb66c3b3c28833b8de4676 的安装、发布者和快照专项通过，用时 18.679 秒，正在执行全量。

第 7 步看板、全景和度量的独立候选通过临时 PostgreSQL 专项，API 72.752 秒、Store 50.310 秒。HTTP 全景 200 项目用例也通过。最后一组复核确认最近访问的个人 upsert 锁还需覆盖撤权事实，目录搜索此前会用整行更新时间暴露隐藏设置。已补目标授权锁和独立的搜索摘要时间。原候选 HTTP 对照稳定捕获项目视图与全景的时间、日期窗口、续页和最近访问差异，修复候选的相同对照通过。同步撤权的双事务用例正在验证。

第 7 步最后一组的搜索与最近访问专项目标在临时 PostgreSQL 通过。API 8.819 秒，Store 34.935 秒。TestRecentSearchMarkSerializesRevocationOnPostgres 共四个真实事务场景，覆盖项目成员撤权和部门继承撤权各自两种顺序。撤权先提交时返回 recent_item_not_found，并保留原标记的时间。测试在修复前的候选确认项目撤权能越过等待的标记先提交。TestSearchCatalogRecencyIgnoresHiddenViewWritesOnPostgres 对照全部续页、日期窗口及最近访问；TestGlobalSearchCatalogPrivateChangesKeepPublishedTimestampOnPostgres 另覆盖项目配置、看板筛选和图表查询。可见改名推进搜索摘要时钟。

第 6 步指标摘要凭证已提交 82f7202。验证树 445b5c5610b3ed9dc8eb66c3b3c28833b8de4676 的 Store 专项 18.679 秒，全量 783 项含 2 项按需性能跳过，用时 1392.342 秒。API 310 项用时 189.862 秒，其他包、61 个 SQL 函数体、go vet 和 Staticcheck U1000 均通过。下一包是导入安装凭证，待共享回归锁。第 7 步七组最终补丁已复核顺序和校验摘要，在第 6 步最后一笔提交后进入全量门禁。

最近访问的独立评审发现与 SSO 会话发行的账户、成员锁顺序相反。已统一为成员行后账号行，并用真实 CreateMemberSession 和最近访问写入交错验证。新用例 TestRecentSearchMarkSharesSessionIssuanceLockOrderOnPostgres 及原四场景全部通过，Store 相关专项 32.397 秒。导入安装凭证的正式验证树 f715a4f0d93e3d1b31b0d0022cfb1de9aabb5c39 已通过 15 项 Store 专项，40.590 秒，正在跑全量。

第 6 步导入安装凭证已提交 9995e3f，正式移除 Principal.recordImportApp。验证树 f715a4f0d93e3d1b31b0d0022cfb1de9aabb5c39 的 Store 15 项专项通过（40.590 秒）。Store 全量 785 项含 2 项按需性能跳过，用时 1331.940 秒。API 310 项用时 173.946 秒，其他包、61 个 SQL 函数体、go vet 和 Staticcheck U1000 通过。下一包为跨空间字段同步，等待共享锁。第 7 步最终 18 份第 6、7 步补丁完整重放并再次与临时源码核对一致。

跨空间字段同步的正式验证树 1886b7642b0720ea02053cbcfdde6a6fa0fd70b9 已通过 Store 专项（19.776 秒）、786 项 Store 全量（含 2 项按需性能跳过，1329.184 秒）、迁移执行与 61 个 SQL 函数体验证。API 的 TestSavedPanoramaViewHTTP200ProjectsOnPostgres 首次查询超过固定客户端时限，提交门禁停止。暂存树保持一致，已将同树的全景用例、其余包和静态检查排入共享锁后的复验。该补丁只涉及跨空间字段同步、派生人员更新和写入事件证明。

跨空间字段同步已提交 a1aa150。相同暂存树 1886b7642b0720ea02053cbcfdde6a6fa0fd70b9 在新临时库复验，全景 200 项目的独立 HTTP 用例用时 53.868 秒，首个 100 行分页 2.34 秒。全量 API 310 项通过（204.992 秒），其余包和 go vet、Staticcheck U1000 均通过。合并同树的 Store 全量 786 项（含 2 项按需性能跳过，1329.184 秒），正式提交后状态同步凭证继续等共享锁。

跨空间状态同步已提交 28028a5。验证树 f1b75676cfcbad2492e0c2875655a6317d4b0bc1 通过 Store 专项 25.276 秒，Store 全量 787 项（含 2 项按需性能跳过）1272.315 秒，API 310 项 184.504 秒。其余包、61 个 SQL 函数体、go vet 和 Staticcheck U1000 通过。节点完成组继续等待搜索性能任务的共享锁。

跨空间节点完成已提交 `af3eb3e`。验证树 `f8358575ca6be2d6656b8f7761b43504e618826c` 通过 Store 专项 28.636 秒、Store 全量 789 项（含 2 项按需性能跳过）1270.659 秒、API 310 项 202.286 秒及其余包。迁移在临时数据库连续执行两次，172 条基线对象和 61 个 SQL 函数体复验通过，`go vet` 和 Staticcheck `U1000` 通过。第 6 步末组人员与排期待持有回归锁后启动。

第 7 步采用确认后的项目共享附件配额，每个项目 250 MiB。`TestProjectAttachmentSharedQuotaOnPostgres` 在临时库覆盖成员与应用争用剩余额度、过期暂存释放和项目隔离。日期默认值按创建人对显式来源和所用流程节点的实时读权限计算，待办仅在管理计划可见。日期对照新增来源工作项不可读时的锁隔离，以及管理员缺少间接关联项目权限时的稳定拒绝。两项新对照待完整候选通过临时库复验。

暂停前第 6 步人员与排期组的 Store 全量中断在 650 项。确认进程已终止、专用容器无连接后，已清理该容器和本任务的旧回归锁。使用同一暂存树 `ba3a4360c4e639358c781ae63c211fc14a2abb16` 的新临时库从头运行全量门禁，记录在 `.authz-step6_sync_assignment-af3eb3e-resume-397b4109.pending.log`。

用户确认后的附件与日期方案已在计划组快照和最终候选的独立 PostgreSQL 中通过。计划组 Store 26.150 秒、API 0.383 秒，最终候选 Store 25.722 秒、API 0.379 秒。覆盖共享额度并发、创建人持有来源项目角色但无工作项读取权时的隔离、可读里程碑和固定流程中间节点、不可读的间接项目归档前后的同一拒绝，以及管理员手动应用的一致排期。经独立核对，第 7 步前四个资源组与各自候选完全一致。第 6、7 步共 18 份补丁再次从第 5 步归档重放，结果与最终候选的后端源码和基线完全一致。候选的专项通过后，逐组正式全量门禁仍按共享回归锁执行。

第 6 步人员与排期已提交 `e02060d`，验证树 `ba3a4360c4e639358c781ae63c211fc14a2abb16`。临时库 Store 专项 17.204 秒，Store 全量 790 项（含 2 项按需性能跳过）1307.906 秒，API 310 项 190.448 秒。其余包、重复加载 172 张基线表、61 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。第 7 步从通知、事件补拉和投递组开始，已进入共享回归锁队列。

日期规则再补一组真实事务竞争。创建人读到来源后，先让创建事务在来源项目锁上等待，再提交权限组撤权。创建随后正常完成，返回与不可读来源场景一致，日期转待办。计划资源组 Store 31.105 秒、API 0.409 秒，最终候选 Store 29.436 秒、API 0.323 秒，18 份补丁重放与最终源码一致。授权审阅的锁依赖图和逐命令证据表已备好。第 7 步首组仍等待搜索性能任务释放回归锁。

第 7 步通知与事件组已取得回归锁，暂存树 `bd71def03d7920dbb21452012a14a5a0302b236d`。两个独立空库加载基线、172 张表及 61 个函数体检查通过。Store 专项 17.918 秒，覆盖跨空间客户事件、回收站事件、通知和普通游标在不可读尾部变化时的连续读取。正式全量仍在运行，日志为 `.authz-step7_events-e02060d-1b8abbdd.pending.log`。

通知与事件组首轮全量有两条 Store 用例沿用旧契约，API 310 项及其余包通过。更新用例后，客户事件续页验证后来获得可见权的事件仅交付一次，节点人员事件按 outbox 事件 ID 核对，并验证原始修订号未出现在客户正文。两个完整 Store 专项共 69.796 秒，精确事件数量复验 6.109 秒，事件 HTTP 专项 2.556 秒，均通过。首轮已释放回归锁，修正后的全量复验日志为 `.authz-step7_events-e02060d-21ad2ff6.pending.log`。

创建工作项的计划预检现按稳定项目顺序获取锁。仅用于读取日期的来源取共享锁，本项目及明确写入的目标取排他锁。创建对照持有另一把来源共享锁时，仍能从可读里程碑和已发布依赖链计算日期。最终候选 API 专项 3.359 秒，Store 专项 26.603 秒。更新后的第 6、7 步 18 份补丁重新从第 5 步归档重放，源码和 SQL 基线与最终候选一致。

`TestCreateWorkItemWithOutgoingDateDefaultsWaitsForAdministratorOnPostgres` 在最终候选的临时 PostgreSQL 通过，用时 3.00 秒。有下游排期写权的普通成员创建并重放成功，原有计划、返回日期和两端规则保持一致。完整授权的管理员应用后，三个计划返回一致的规则，新节点与下游工作项得到预期日期，待办清除。创建及导入的 OpenAPI 描述已反映当前来源读取和管理员待办约定。该批 API 1.346 秒，Store 13.139 秒。

相同专项在第 7 步计划组的独立快照复验通过，API 2.999 秒，Store 12.230 秒。18 份补丁再次重放，与最终候选一致。修正后的事件组已取得共享回归锁，验证树 `b7e99d3eed19bd75bb21c4c11ab1445bb640d255`，两份空库基线及 61 个 SQL 函数检查均通过。专项与全量记录在 `.authz-step7_events-e02060d-21ad2ff6.pending.log`。

第 7 步通知与事件组已提交 `aa082ed`。相同验证树的 Store 专项 74.883 秒，API 专项 4.748 秒。Store 全量 790 项（含 2 项按需性能跳过）1184.453 秒，API 310 项 157.427 秒。其他后端包、基线与 SQL 函数体、`go vet` 和 Staticcheck `U1000` 全部通过。配置与身份组已取得下一轮共享锁，暂存树 `5008b883961b5ef4af97f62fbb1406e63a6c2bdf`。该轮发现旧测试将只填应用 ID 的主体当作已认证安装。已确认真实安装在成员专属入口仍应收到 `403 application_operation_forbidden`，缺少安装凭据的主体收到 `401 invalid_token`。当前全量日志为 `.authz-step7_config_identity-aa082ed-86b7f4ff.pending.log`。

配置与身份组首轮全量在六个旧夹具上失败，其余 API 310 项通过。六个夹具改为注册应用、安装、签发和解析真实令牌，两处另验证不完整或混合身份返回 401。修正候选在临时库通过 Store 专项 72.943 秒、API 2.833 秒，18 份补丁重放与候选一致。原轮已释放锁，配置组重新排入完整门禁。静态复核同时确认详情表单、关联视图、个人排期和详情图表仍有公开原始修订号的路径，正按各自资源组补齐读协议、写入或续页校验与成对测试。

配置与身份组已提交 `71057b3`。验证树 `12e1941406ec2f37df3d6ca8ad27cabf3a0da29b` 的 Store 专项 82.928 秒、全量 794 项（含 2 项按需性能跳过）1184.099 秒，API 310 项 166.033 秒。其他包、两次基线加载、SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。评论、历史与附件组已取得回归锁，暂存树 `6a5523a47c3dda6c84f1849bcc9c072b20cbdbbd`，日志为 `.authz-step7_content-71057b3-15b0f647.pending.log`。

评论、历史与共享附件额度组已提交 `6067941`。Store 专项 16.182 秒，API 专项 13.041 秒。Store 全量 795 项（含 2 项按需性能跳过）1299.552 秒，API 313 项 158.414 秒。其余包、重复基线加载、SQL 函数体、`go vet` 和 Staticcheck `U1000` 均通过。工作项核心与视图组修复标题列和配置结构冲突的旧契约，并通过真实隐藏 PATCH 对照。最新快照 API 9.080 秒、Store 5.838 秒，正式暂存树 `0c7e0ddfa014ce99737546a283ea58f4d90a7993` 已开始回归。

个人排期、详情图表和全景的独立 PostgreSQL 组合专项通过，API 50.113 秒、Store 82.421 秒。全景 200 个项目首四页各 100 行，实测 1.439 至 1.817 秒。个人排期对照包含其他负责人改动自己的日期但公开汇总不变的场景。图表对照比较隐藏字段更新后的结果和续页，并验证可见改动会使原修订或游标失效。工作流迁移接口与工作器现使用调用者作用域修订，待最终组合专项验证。

工作项核心与视图组首轮全量发现模板发布目录漏传完整定义、模块默认视图预审混用当前与候选定义，以及恢复入口缺少字段时的错误分类变化。已补发布和预审使用的定义、恢复请求校验及旧测试夹具。读写基准造数补齐软删除的回收标记，并为共享视图设置明确的读者受众。修正后临时库 API 专项 33.952 秒、Store 67.651 秒，三项基准造数测试 28.157 秒，均通过。模块默认视图通过新公开汇总的预演、发布和普通成员查询。重放与候选一致，正式复验树 `11947d31b0a7edec5658a696b6faffab305cbcda` 已取得回归锁，日志 `.authz-step7_views_core-6067941-bbe7e141.pending.log`。

工作流迁移的组合专项验证空间管理者三种项目角色均按本人可读状态取得修订，隐藏字段更新后旧预览仍可使用且保留隐藏值。升级工作器及达到连续失败阈值后的阻断用例通过。真实应用安装在成员专属节点接口保持 403，测试使用其自身权限边界核对读取与提交。当前 18 份补丁的重放在 `.az7qa-a361.tmp/verified-bc1890be` 与最终候选完全一致。

工作项核心与视图组全量通过，已提交 `ee8c0f7`。正式树 `11947d31b0a7edec5658a696b6faffab305cbcda` 的 Store 专项 98.773 秒，API 专项 50.864 秒。Store 全量 799 项（含 2 项按需性能跳过）1185.445 秒，API 320 项 196.085 秒，基准包 8 项 29.286 秒。两个空库的 174 张表和 64 个函数体核对通过，其他包、`go vet` 和 Staticcheck `U1000` 通过。计划与节点组已开始验证树 `a0a58386f2dda153bb2d8c16ec6e1df349904373`，179 张表及 70 个 SQL 函数体检查通过，日志 `.authz-step7_plan_nodes-ee8c0f7-5685fb9b.pending.log`。

计划与节点组首轮 Store 共执行 816 项，8 项排期用例失败、2 项按需性能跳过。API 324 项和其他后端包通过。用例已调整为由执行命令的身份重新获取可见修订，验证只有项目管理员时完整预演拒绝，增加租户管理员权限后仍校验预演哈希的身份绑定。计划读取的里程碑截止日修改、节点覆盖任务日期能力也已按实际命令权限返回，节点负责人继续按节点权限读取任务。修正候选在独立 PostgreSQL 上的 12 个 Store 专项全部通过，用时 38.763 秒，API 专项 2.586 秒。第 6、7 步的 18 份补丁已重新从干净归档重放并与最终候选源码核对一致。重新全量验证的暂存树 `f1df55a7eb5b3483cb7ec7e4b59b3416b9b1053f` 已取得共享回归锁，日志 `.authz-step7_plan_nodes-ee8c0f7-64518ca5.pending.log`。

`f1df55a7` 的 Store 816 项（含 2 项按需跳过）、API 324 项、其他包、两份空库基线及 `go vet` 均通过。Staticcheck `U1000` 发现计划授权收敛后留下的旧前置校验包装函数无人调用，提交门禁据此停止。移除该函数后，计划、看板和最终运行时三个候选先后通过 `U1000`，计划候选的 Store 专项 22.090 秒、API 0.284 秒，18 份补丁也已从干净归档重放并与最终候选核对一致。修正后暂存树 `0f8221cd1039bd7d315b8cfe7e6f2781e88b3a13` 正在重新执行全量门禁，日志 `.authz-step7_plan_nodes-ee8c0f7-9bc4109e.pending.log`。

计划、节点、交付物及评审组已提交 `1d6abe6`，验证树 `0f8221cd1039bd7d315b8cfe7e6f2781e88b3a13`。Store 专项 72.818 秒，API 专项 5.455 秒。Store 全量 816 项（含 2 项按需性能跳过）1238.228 秒，API 324 项 191.679 秒，基准包 8 项 26.974 秒。179 张表、70 个 SQL 函数体、其余包、`go vet` 和 Staticcheck `U1000` 通过。看板、全景和图表组已取得回归锁，待验证树 `b1b63766d6a3beadeb8ab608190f34ce4aca2794`，日志 `.authz-step7_metric_panorama-1d6abe6-f274de1c.pending.log`。

看板、全景与图表组已提交 `7be3262`，验证树 `b1b63766d6a3beadeb8ab608190f34ce4aca2794`。Store 专项 21.645 秒，API 专项 12.532 秒。Store 全量 816 项（含 2 项按需性能跳过）1250.532 秒，API 326 项 194.896 秒，基准包 8 项 31.025 秒。其余包、两次基线加载、179 张表及 70 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。最后一组运行时与管理的暂存树 `595fe98409a979e76d1ac007700c2ca2e400ee6d`，通过 179 张表和 71 个函数体、Store 和 API 专项，日志 `.authz-step7_runtime_admin-7be3262-f2053f68.pending.log`。运行时首轮全量发现旧用例沿用普通成员归档权限，或以另一身份的工作项修订测试预检哈希。调整夹具后验证双管理员边界、工作项与预检凭证各自的身份绑定。

最后一组首轮全量共发现三条 Store 和一条 API 夹具需要更新。专项复验保留部门继承授权、撤权后拒绝及批量事务回滚。HTTP 用例使用真实隐藏字段 PATCH，逐字比较同一编辑者在更新前后的归档拒绝与无变化恢复响应，随后由管理员归档，编辑者从归档列表取得本人修订并完成非任务恢复，旧修订被拒绝。修正候选 Store 专项 16.176 秒、API 专项 8.703 秒，18 份补丁与干净归档重放结果一致。暂存树 `333929603d3a2223719da5fa310b6b80d954b792` 已进入最后一组正式全量，日志 `.authz-step7_runtime_admin-7be3262-a0819064.pending.log`。

第 7 步最后一组已提交 `a149e3d`，验证树 `333929603d3a2223719da5fa310b6b80d954b792`。Store 全量 823 项（含 2 项按需性能跳过）1234.925 秒，API 332 项 213.380 秒，基准包 8 项 26.948 秒。其余后端包、两份空库的 179 张表及 71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。`feature/authz` 已对齐最新本地 `master` `cd95099`，交付前独立全量正在运行。

授权交付前独立全量通过，`a149e3d` 基于 `cd95099`。Store 823 项（含 2 项按需性能跳过）1260.630 秒，API 332 项 205.802 秒，基准包 8 项 27.110 秒。其余后端包、两次空库加载、179 张表、71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 均通过。固定夹具数据查询为详情 6、列表 6、计划 14、两项目查询 9。20 万工作项的搜索对照及 1000 次真实创建对照均完成，授权版两项高命中搜索 p95 为 1023.53 和 1149.86 ms，master 为 895.25 和 901.91 ms。普通搜索与联想达到目标，全部 7 组零超时。数据和执行计划已写入授权交付文档。在同种子独立临时库补充阶段四快速基准前后对比。

阶段四 `bench-fast` 以种子 42 对比 13 个场景，源码分别来自 `cd95099` 和 `a149e3d` 的归档。计划表关键路径用例在三种身份下超出 500 ms，p95 为 1,297、1,777、1,207 ms。其余快速场景保持各自绝对时延目标。定位为活动修订对每个本地前置任务分别检查祖先与可见性，S 档 475 条依赖触发约 950 条额外 SQL。授权分支先完成批量修复和复测，树形视图仅完成现状与契约核对。

本地前置任务的可见性已改为批量查祖先，并按各前置任务独立判定完整可见路径。事务中的活动修订仍使用相同凭证内容，写入授权与锁沿用原验证。专项 Store 20.488 秒、API 8.213 秒，真实计划在 1 个和 8 个前置时 SQL 次数均为 20，隐藏祖先覆盖和单活动修订一致性通过。同种子的 S 档复测 13 个快速场景均达到目标，计划表三身份 p95 为 160.65、213.76、138.89 ms。待提交的暂存树 `0ff0d962c15f35b4c251a94f0a1982f5b5671823` 已进入全量门禁。

批量前置任务查询优化已提交 `969675d`。验证树 `0ff0d962c15f35b4c251a94f0a1982f5b5671823` 的 Store 全量 824 项（含 2 项按需性能跳过）1248.468 秒，API 332 项 212.160 秒，基准包 8 项 32.490 秒。179 张表、71 个 SQL 函数体、其余包、`go vet` 和 Staticcheck `U1000` 通过。以当前 `master` `cd95099` 再执行最终提交的独立全量和搜索对照。

`969675d` 的交付前独立全量已通过。Store 824 项（含 2 项按需性能跳过）1235.565 秒，API 332 项 201.697 秒，基准包 8 项 24.787 秒。其余包、两份空库及 71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。M 档搜索对照完成，授权版两项高命中搜索 p95 为 1007.91 和 1036.17 ms，master 为 909.60 和 879.46 ms。两版的这两项均高于 400 ms 目标，普通搜索与联想达标，7 组均无超时。 [授权交付记录](authorization-review.md)

## 阶段十　树形视图与排期模式

`feature/views` 从 `969675d` 开始。第 0 步完成现状和读取契约核对。第 1 步层级树配置通过临时库的草稿发布、模板升级、选择性导入、权限过滤与父子发布回归，Store 专项 15.607 秒、API 专项 0.223 秒。暂存树 `ba870b395111c64efcc779bde377b495d808e7ee` 已启动全量门禁，两份空库加载及 71 个 SQL 函数体已核对。 [树形视图交付记录](tree-views-review.md)

第 1 步提交 `3f4ed9a`。Store 全量 828 项，含两项按需跳过，用时 1269.302 秒。API 332 项，用时 211.087 秒。其他包、双空库基线、SQL 函数体、`go vet`、Staticcheck `U1000` 全部通过。第 2 步进入后代汇总实现。 [树形视图交付记录](tree-views-review.md)

第 2 步的定向验证覆盖多关系后代、10 层、10,000 条可见上限、换父与删除恢复，以及公共快照撤权和外发通知。对宽层级的 SQL 改为每层批量匹配关系，陈旧统计下的普通成员执行计划由约 10 秒降至 306.464 毫秒。工作项详情追踪定位到已有直接父子摘要查询，后续性能验证单独覆盖。暂存树 `43f8e7a20b6cb88cdb1725f75ef74351a82aa0f6` 正在隔离库跑全量门禁。 [树形视图交付记录](tree-views-review.md)

第 2 步提交 `dbcabb2`。Store 全量 840 项，含两项按需跳过，用时 1302.947 秒。API 332 项，用时 211.877 秒。其他包、双空库基线、SQL 函数体、`go vet`、Staticcheck `U1000` 通过。第 3 步开始实现树形视图、逐层投影和授权分页。 [树形视图交付记录](tree-views-review.md)

第 3 步提交 `03987f1`。Store 全量 847 项，含两项按需跳过，用时 1330.979 秒。API 335 项，用时 227.479 秒。其他包、双空库基线、71 个 SQL 函数体、`go vet`、Staticcheck `U1000` 通过。成员和应用的隐藏父子及字段更新对照、详情树续页与应用撤权通过。第 4 步开始实现排期视图。 [树形视图交付记录](tree-views-review.md)

第 4 步的第二轮隔离库专项已通过，Store 用时 14.232 秒，API 用时 9.095 秒。覆盖独立排期列、节点条件、时间窗口与游标、可见任务的隐藏祖先对照、模板创建、节点和任务拖动，以及成员与应用的隐藏日期和依赖对照。含跨项目开始至完成规则、对端节点筛选和嵌套关键路径修正的暂存树 `a23baae7fe22b454a8fc3afbaea5dc70d9f08c77` 已取得共享回归锁，两份空库基线和全部 71 个 SQL 函数体通过。 排期暂存树回归（历史临时记录 `.tree-views-step-4-a23baae7fe-1f8c6a8b.pending.log`）

第 4 步提交 `b28b033`。最终 Store 全量 853 项，含两项按需跳过，用时 1363.588 秒。API 339 项，用时 227.021 秒。最终专项覆盖跨项目 SF、对端节点筛选、隐藏祖先和现有排期写操作。其他包、双空库基线、全部 SQL 函数体、`go vet`、Staticcheck `U1000` 通过。第 5 步开始基准、OpenAPI 与交付验证。 [树形视图交付记录](tree-views-review.md)

第 5 步的宽层级权限专项和独立小型基准已通过。M 档种子 42 生成 20 万工作项。首轮按管理员、受限成员、应用顺序，树首屏 p95 为 218.43、194.48、165.87 毫秒，子项展开为 42.09、43.62、39.75 毫秒，排期为 504.23、497.95、466.59 毫秒。管理员排期未达 500 毫秒目标。一条实际 SQL 的执行计划显示 JIT 编译占 71.179 毫秒，排期读事务采用已有接口的事务级 JIT 设置后，用相同夹具复测。 首轮 M 档报告（历史临时记录 `.tree-views-bench-m-7270b37413-baseline.pending.md`）

复测 `cb6e3509cc` 的造数校验和与首轮一致。排期 p95 切换为 473.29、516.00、532.09 毫秒，三种身份的树查询仍达标。受限成员和应用的工作项投影在一个 900 行页面上重复执行了 1,800 次流程定义版本查找。下一轮把同一项目的版本查找合并为一次，并按可读直属任务决定是否读取计划树。 第二轮 M 档报告（历史临时记录 `.tree-views-bench-m-cb6e3509cc-acceptance.pending.md`）

暂存树 `a5845b269519fa641f34bebf9cab3fc47f7f62dc` 的隔离库专项通过，Store 14.343 秒，API 11.531 秒。M 档同种子复测九项全部达标，树首屏 p95 最高 132.63 毫秒，子项展开 37.76 毫秒，排期 352.27 毫秒。九份子项执行计划均验证使用父项复合索引与记录主键。第 5 步已进入同一暂存树的全量门禁，两份空库基线与 71 个 SQL 函数检查通过。 M 档最终报告（历史临时记录 `.tree-views-bench-m-a5845b2695-final.pending.md`） · 提交前回归（历史临时记录 `.tree-views-step-5-a5845b2695-3b2466fe.pending.log`）

第 5 步提交 `984c768`。Store 全量 854 项，含两项按需跳过，用时 1365.553 秒。API 339 项，用时 228.054 秒。基准包 8 项，用时 35.026 秒。其余包、双空库基线、全部 SQL 函数体、`go vet` 和 Staticcheck `U1000` 通过。正在按当前 `master` 执行交付前独立全量。 [树形视图交付记录](tree-views-review.md)

`feature/views` 最终提交 `984c768` 已在当前 `master` `cd95099` 上通过独立全量，验证树 `a5845b269519fa641f34bebf9cab3fc47f7f62dc` 与 M 档实测一致。Store 854 项，含两项按需跳过，用时 1351.893 秒。API 339 项，用时 229.565 秒。基准包 8 项，用时 30.342 秒。其余包、双空库基线、71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 全部通过。 [树形视图交付记录](tree-views-review.md) · 最终提交全量回归（历史临时记录 `.tree-views-final-984c7684f4-3c483c8a.pending.log`）

## 基座专项第 0 棒　主分支收口

`feature/authz` 的 `969675d` 与 `feature/views` 的 `984c768` 已依次快进合入本地 `master`。导入提交 `cd95099` 和阶段四提交 `6dbe5e3` 已在其历史上。搜索集成分支从 `984c768` 开出，保留 `feature/search-perf` 的五笔提交历史。 [基座专项规划](foundation-hardening-plan.md)

搜索合并提交 `0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5` 已快进至本地 `master`，冻结标签 `v0.9-pre-hardening-baseline` 指向同一提交。最终树 `e403ea6a91262c764f2d68c8ff4dbcb272104c38` 通过 Store、API、其余 Go 包、双空库、71 个 SQL 函数体、`go vet`、Staticcheck `U1000` 和 S 档 33 项基准。M 档七项搜索无超时，两项高命中场景 p95 为 611.26、611.46 毫秒，400 毫秒目标继续单列。阶段 8.5 先推进可重建门禁与测试提速试点，再安排仓库收编和 CI。 [基座专项规划](foundation-hardening-plan.md)

## 基座专项 Wave A　架构测绘和授权 SQL

`refactor/foundation-arch-authz` 从冻结 `master` `0fbf046` 创建，工作树为 `backend-arch`。C-A1 提交 `6b0dbe71dfa5330c0929b179a50cbe4ba5c72977`，验证树 `01442e0897c5843bbc8405a0eb7232f4f4c2fe97`。用 `go run -mod=readonly ./cmd/archmap -check` 可在该工作树重现冻结测绘。Go 图覆盖 647 个生产文件、7,201 个声明和 13,221 组跨边界引用。SQL 清单覆盖 178 张应用表、71 个函数、56 个触发器、387 条外键，Trigger Tier A/B/C 分别为 21/20/15。四条黄金链、通知归并锁序及区域节假日首切片建议已记录。 [Go 依赖](arch/dependency-map.md) · [表归属](arch/table-ownership.yaml) · [锁序与黄金链](arch/lock-and-cursor-map.md) · [上下文与切片](arch/context-map.md)

C-A1 在独立 PostgreSQL 上完成全量回归。Store 858 项通过、4 项按需跳过，用时 1,417.803 秒。API 339 项通过，用时 233.396 秒。测绘测试 4 项通过，门禁同时通过双空库、71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000`。库目录确认 179 张表（含迁移账本）、56 个用户触发器和 387 个外键。 C-A1 回归日志（历史临时记录 `.foundation-c-a1-01442e0897-43663f95.pending.log`）

C-A2 将工作项行、字段、公共可见性以及共用组/角色 SQL 谓词集中到 `internal/authzsql`。独立复核核对了 128 处直接调用和 8 份 SQL 模板。旧实现与新接口的 438 个参数组合生成相同 SQL，`go list -deps` 确认新包仅依赖标准库。隔离 PG 对照中，管理员详情、列表、计划、跨项目路径的数据查询数分别为 6、6、14、9，普通成员分别为 7、6、13、9，各路径另有两条事务控制语句。两边的查询数、采样计划算子与索引均一致。 [测试夹具](../backend/internal/store/authorization_read_baseline_test.go)

C-A2 提交 `42cf23125420ec8b60d04974402af8f15e6af993`，验证树 `ffc26856327fcd8fc7250ae1268969b8b923a076`。Store 858 项通过、4 项按需跳过，用时 1,347.771 秒。API 339 项通过，用时 228.289 秒。授权谓词专项 4 项、契约与权限不干扰专项、双空库、71 个 SQL 函数体、`go vet` 和 Staticcheck `U1000` 均通过。S 档 33 项过线。与冻结基线首轮相比，报告标记 10 项更快、16 项稳定、7 项更慢。 C-A2 回归日志（历史临时记录 `.foundation-c-a2-ffc2685632-76e166b5.pending.log`） · S 档报告（历史临时记录 `foundation-c-a2-candidate-S-ffc2685632-70b90d.md`）

S 档用同种子在新的临时库先复跑 `0fbf046`，再用 `42cf231` 的 Git 归档复测。33 项再次过线，报告标记 6 项更快、20 项稳定、7 项更慢，两轮慢项交集为管理员详情与历史、管理员 HTTP 工作项列表。复测 p95 分别为 26.08 → 31.68 毫秒、14.83 → 31.10 毫秒。SQL 往返和采样执行计划相同，端到端延迟差异的归因仍待分段采样。归档源码没有 Git 元数据，复测以已核对的 `42cf231` 源码树标识。 配对复测（历史临时记录 `foundation-c-a2-repeat-candidate-S-ffc2685632-d44954.md`）

C-A3 提交 `eae3798752e2b3c5902a6fcd4291c169a732aca5`，验证树 `46a76c9e4f94f8bcba91bd76a9b16d47afe6c056`。`go test -mod=readonly -count=1 ./internal/archguard` 运行统一架构门禁。`TestPackageGuardRejectsInvalidImports` 与 `TestArchitectureRejectsCrossOwnerSQL` 在临时模块上验证反向依赖和越界写入会被拒绝。`TestSQLRegistryDetectsChangedEffectsWithoutCountChanges` 核对对象数相同的函数与外键定义漂移。生成器 `-check` 在最终树仍能复现三个冻结产物。 [架构门禁说明](arch/architecture-guard.md)

C-A3 全量回归中 Store 858 项通过、4 项按需跳过，用时 1,342.877 秒。API 339 项通过，用时 230.432 秒。架构门禁 7 项通过，用时 43.190 秒。必跑用例全部执行，双空库、71 个 SQL 函数体、56 个用户触发器、387 条外键、`go vet` 和 Staticcheck `U1000` 通过。三笔提交均保留在 `refactor/foundation-arch-authz`，`master` 与冻结标签仍指向 `0fbf046`。Sync Gate 1 对齐文档和门禁接入位置，并确认 Wave B 示范切片采用区域节假日维护。 C-A3 回归日志（历史临时记录 `.foundation-c-a3-46a76c9e4f-fe425ae0.pending.log`）

## 基座专项 Wave A　工程止血、E4 提速试点与清扫审计（Gemini）

`chore/foundation-tooling-e4` 从冻结基线 `v0.9-pre-hardening-baseline`（`0fbf046`）新建工作树 `backend-eng`，仅触及工具链与测试夹具文件（零业务 Go/SQL 改动），未改动或合并 `master`，未删除 `.dev-worktrees` 或根目录临时文件。 [Gemini 执行计划](plan-gemini-foundation.md)

- **G-A1（可重建工具链与统一入口）**：提交 `0c1366b965daa79163172936a56db03a4019ed50`（验证树 `083b263fd52ed46cb38433414237d2bfc7c74a57`）通过 `backend-eng/tools.mod` + `tools.sum` 锁定 `honnef.co/go/tools/cmd/staticcheck@v0.6.1`（`2025.1.1`），彻底脱离 `backend/.dev-worktrees/metrics-verifier/staticcheck.exe`。根目录草拟 [scripts/task.ps1](../scripts/task.ps1)、[Makefile](../Makefile) 与 [deploy/docker/backend.Dockerfile](../deploy/docker/backend.Dockerfile)（Go 1.25 多阶段非 root 镜像，Sync Gate 1 统一入 Monorepo）。正向通过 `vet`、`lint`、`check-contracts`、`check-arch`（含跨工作树验证 `backend-arch` 架构门禁 30.18s 全绿）、`test-unit`、`check-schema`（双空库 + 幂等重跑 + `check_function_bodies=on` 校验 179 表/71 函数 + `audit-postgres-schema.sql` + `provision-runtime.sql` 非特权角色及拒权断言）与 Docker 构建/`ones migrate`/`ones search-reindex` 冒烟；负向验证防静默 `SKIP` 断言、破坏 SQL 函数体、给运行角色超授 `DELETE` 权限均精确拦截报错。
- **G-A2（E4 测试提速量化拆解与模板库克隆 A/B 试点）**：提交 `125a5e8baafb55ee11571348f3082a43d40cbc4f`（验证树 `8b73292374c4ef33ee11298e5a7855450005f908`）新增 `internal/store/testdb_harness_integration_test.go`（阶段计时插桩、独立双迁移/双种子幂等用例 `TestBaselineMigrateAndSeedIdempotencyOnPostgres`、并发安全 `testDBConfigFor` 与 4 种 `ONES_TEST_DB_MODE` 模式），仅调整 `postgres_integration_test.go` 与 `runtime_schema_integration_test.go` 2 处重连配置。21 项典型测试（22 次建库）6 轮受控 A/B 量化证实：`schema` 模式单次夹具 `1,783.8 ms` 中首次 `Migrate` 占 53.1%（`947.6 ms`）、`DROP SCHEMA CASCADE` 占 39.6%（`705.9 ms`），二次校验仅占 3.0%（`54.4 ms`）；切换 `template-filecopy` 后单次夹具降至 `57.3 ms`（31.1× 加速），全量 `./internal/store` 实测 **859 项通过 / 0 失败 / 4 允许跳过 / 0 意外跳过 / 0 残留库 / 0 残留角色**，耗时由 ~22.5–23.6 分钟降至 **11.96 分钟（717.34 秒，-47.2%）**，夹具总开销压至 **29.41 秒（4.1%）**，PG 容器内存结束值仅 **191.3 MiB**（降低 >50%）；据此定出拆包前正式验收线 ≤ 13 分钟并默认接入 `task.ps1 test-all` 与 `ci.yml`（保留 `schema` 一键回退）。 [E4 提速试点报告](e4-speedup-pilot.md)
- **G-A3（GitHub Actions CI 门禁草案与清扫前置审计）**：编写 [.github/workflows/ci.yml](../.github/workflows/ci.yml)（顶层无 `paths:` 过滤、内部 `dorny/paths-filter@v3`、`ci-gate` 为唯一 `if: always()` 必选聚合门禁、含 `go test -json` 防 `SKIP` 与 `docs-check` 死链校验），通过 Go `gopkg.in/yaml.v3` 语法/结构校验及 5 类 PR 场景模拟。完成 `authz-dateuser-pxdxco4a/` 5 个暂存文件与工作区对 `0fbf046` 的逐行导出比对，确认全部为旧中间快照且 `0fbf046` 严格覆盖（零遗漏修复）；同时完成独立仓 `backend-import/`、各旧 worktree、`backend/.dev-worktrees/`、`ArnoldVolumeDemo/`、618 项根目录临时文件、82 处文档死链与 6 个存量 `gofmt` 文件的全量盘点，具备进入 Sync Gate 1 单线程合仓条件。 [Sync Gate 1 清扫前置审计](cleanup-audit.md)
