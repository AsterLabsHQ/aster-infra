# 评审管理补齐第二阶段审核交接

评审实现位于 `D:/Workspace/Bubble/ones/backend-review`。此次以本地 `master` 的 `11edea9` 为基线，并确认其包含度量底座 `b090767`。最终提交为 `5659f64867e95bd894b1b4c96d2f2ad45e40df83`，五步各有一个叠加提交。此次交付只包含后端代码，分支保留待审核。

设计依据见 [实施计划](D:/Workspace/Bubble/ones/docs/plan-codex-review-management.md)、[通用规则](D:/Workspace/Bubble/ones/docs/codex-handoff-project-owned-config.md)第二至四节和 [工作记录](D:/Workspace/Bubble/ones/docs/rewrite-progress.md)。共享要素库和结论汇总参考飞书的资源库与评审节点，原生评审问题采用本项目的工作项、节点轮次和事件模型。 [飞书项目评审管理](https://www.feishu.cn/content/jywfbe3s) · [工作项资源库](https://www.feishu.cn/content/nzsk47fc)

## 分支和验证证据

| 步骤 | 分支 | 最终提交 | 单步验证树 | 存储测试 | API 测试 |
|---|---|---|---|---:|---:|
| 共享评审要素库 | `feature/review-element-library` | `cf8f900` | `c7b702b70babfb5a91264666223ee627e4e8a3ae` | 680 · 1126.846 秒 | 256 |
| 要素裁剪和补充 | `feature/review-element-trimming` | `f7dde45` | `804da47dfb361c3ad1b2a95ebfde69524e44f808` | 686 · 1125.003 秒 | 258 |
| 计划表结论要求 | `feature/review-plan-element-gates` | `07f89e1` | `a66acac522c472b825ed619950d412ee47cab159` | 689 · 1173.899 秒 | 259 |
| 评审问题 | `feature/review-issues` | `78afe8e` | `03c36b373f2cfbcc47a16dd4ff754e922c10eb5c` | 697 · 1213.589 秒 | 261 |
| 可配置的通过规则 | `feature/review-conclusion-rules` | `5659f64` | `d91a1ea4872311f6d5202ca21dd97bf60cf1b899` | 704 · 1154.083 秒 | 263 |

每步在提交前通过真实 PostgreSQL 存储层和其余后端包回归，存储包单独运行并使用 `-p 1 -parallel 2`。每步通过 `go vet` 和 Staticcheck `U1000`。第二步首次运行有一个排期预设用例在初始化临时库时超时。同一验证树在独立 PostgreSQL 容器中重跑该用例和全部存储测试均通过。

最终分支栈已对本地 `master` 执行 rebase。五个分支依次指向各自的单步提交，第一步的父提交为 `11edea9`。共用文件同时保留计划基线事件、计划表关键路径和基线选项，以及评审门禁和事件。随后在最终树 `beb3d081f0d691d4a7d29bf0b173812afa4438c9` 再次验证存储层 714 项、API 269 项及其他后端包。存储层耗时 1184.007 秒。`go vet` 和 Staticcheck `U1000` 通过。空库连续加载两次，166 张表、57 个 SQL 函数体验证通过，迁移表只有 `0001_baseline.sql`。可选 Webhook 归档恢复演练按默认条件跳过。临时库与容器已清理，开发库保持原状。

回归命令为 `go test -mod=readonly -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store`，其余包从 `go list -mod=readonly ./...` 排除该存储包后以同参数运行。基线函数体在回滚事务中用 `check_function_bodies=on` 重建。

## 每步的基线、API 和验收测试

### 1. 共享评审要素库

- 基线为生成绑定增加 `element_key`、`trimmable` 和约束。类型复用组件允许 `reviewElement`。
- 项目和模板草稿、发布、预览、模拟、模板导入和升级契约增加共享要素或引用信息。节点及节点资源支持 `elementKey`，保留直接配置。覆盖项保留显式 `false` 和空条件列表。
- 发布预览定位仍引用缺失要素的节点。运行时只展开所选流程并固定版本，模板复制、三方升级和类型复用改写依赖。源头删除配置时保留已有记录或本地流程仍使用的复制组件。
- 验收测试 `TestProjectReviewElementLibraryPinsGeneratedElementsOnPostgres`、`TestProjectReviewElementMissingLocations`、`TestReviewElementTemplateImportRewritesLibraryAndNodeResources`、`TestReviewElementTemplateSnapshotAndThreeWayUpgradeByKey`、`TestReviewElementTypeReuseOnPostgres`、`TestReviewElementTypeReuseRetainsGeneratedRecordsOnPostgres`、`TestReviewElementTypeReuseRetainsElementReferencedByLocalWorkflowOnPostgres`。

### 2. 要素裁剪和补充

- 基线增加生成绑定状态、裁剪轮次、固定的结论要求、要素键唯一约束，以及裁剪和补充事件的权限投影。
- 新增工作项节点下的 `review-elements:trim` 和 `review-elements:add`。节点配置新增 `trimRoleIds`，项目和模板试跑接受 `trimmedNodeElementKeys`。公开事件为 `work_item.review_element_trimmed` 和 `work_item.review_element_added`。
- 只有进行中的节点可调整要素。现有的回收站及依赖检查处理裁剪，原轮次仍进行时可恢复绑定。要素已有结论时拒绝裁剪。动态补充的必需要素也进入门禁。
- 验收测试 `TestRecordReviewElementTrimAndRestoreOnPostgres`、`TestRecordReviewElementTrimUnblocksAutomaticNodeOnPostgres`、`TestReviewElementEventsAndHistoryVisibilityOnPostgres`、`TestReviewElementSimulationReturnsAuthoredBindings`、`TestRecordReviewElementMutationRoutes`。

### 3. 计划表结论要求

- 基线无变化。计划表生成项增加 `elementKey`、`requireConclusion`、`conclusionNodeId`、`gateState`。
- 节点增加 `elementsTotal`、`elementsSatisfied`、`elementsBlocking`。任一要素或其受限结论不可读时，返回 `elementsHidden` 并省略数字。受限来源节点省略明细与汇总。
- 验收测试 `TestRecordReviewPlanGateStatesAndPrivateCountsOnPostgres`、`TestGeneratedPlanDeliverableGateState`、`TestSummarizeGeneratedPlanDeliverables`、`TestRecordPlanReviewElementGateTransport`。

### 4. 评审问题

- 基线末尾的 `-- review management (phase 2)` 段新增 `record_review_issues`、`member_review_issue_notifications`。保留问题原始节点轮次与生效门禁位置，并为公开事件新增权限投影。
- 节点配置 `issues.typeId`、`issues.relationId`、`issues.blockCompletion`。新增工作项节点下的 `POST/GET review-issues`，以及 `work_item.review_issue_raised` 事件。成员通知沿用现有收件箱。
- 创建普通问题工作项、关联、来源绑定、审计、事件及通知在同一事务中写入。旧轮次尚未关闭的问题继续阻塞。相同流程的迁移或显式节点映射可携带门禁。问题关闭后自动节点重新检查，一次性跨空间动作沿用原任务和来源事件。列表和事件先按权限过滤。
- 验收测试 `TestRecordReviewIssueTransactionAndVisiblePaginationOnPostgres`、`TestReviewIssuesBlockPreviousRoundsAndWakeAutomaticNodesOnPostgres`、`TestMemberReviewIssueNotificationsOnPostgres`、`TestReviewIssueEventAndHistoryPrivacyOnPostgres`、`TestProjectNodeReviewIssueTypeReuseOnPostgres`、`TestCrossSpaceFlowNodeExecutionOnPostgres`、`TestCrossSpaceFlowTargetWakeOnPostgres`。

### 5. 可配置的通过规则

- 基线无变化。现有流程节点、节点资源与试跑接口支持 `veto`、`unanimous`、`quorum`、`source: elements` 和可选的 `requiredElementsOnly`。比例规则显式填写 `percent`，一票否决和全票省略比例。
- 规则按配置顺序取首个命中项。比例和最少票数统计有效结果。仍未下结论的合格要素会使全票不命中。节点以其固定流程、当前生成绑定及子项固定结论求值，已裁剪项退出计算。仍绑定的归档失败结果可继续否决，迁移到新一轮时再生成结论证据。系统汇总使用全部合格证据，接口仍过滤原始明细。
- 验收测试 `TestReviewElementRulesUsePrivateEvidenceAndResolvedVotesOnPostgres`、`TestElementConclusionEvidenceArchiveAndMigrationOnPostgres`、`TestProjectNodeConclusionAdvancedRulesRunWithOneOwner`、`TestProjectNodeConclusionRuleValidationAndEffectiveBindings`、`TestReviewConclusionRuleConfigurationTransport`。

## 审核边界

- 五步均更新 `api/openapi.yaml` 和工作记录。评审分支保留单一数据库基线，不改 Gemini 负责的排期、日历、关键路径和计划基线实现。
- 此次目标工作树基线变更只在一次性测试库验证。类型复用和模板导入沿用现有配置依赖规则。历史固定流程可能引用已在当前项目显式撤掉的关系，提出新问题时会检查当前关系可用性。
- 请复核创建和裁剪事务、单独的历史轮次与门禁位置、普通记录及应用权限、收件箱权限撤销、跨空间任务恢复、系统求值与公开投影，以及最终五个提交的父子关系。

## 复用同步回归

本地 `master` 已包含 `c95f4da` 和 `4cd18e6`。草稿等待保留 30 秒重查且失败次数不增长，项目和源模板发布会重新调度已停止的复用。公开的 `syncStopped` 与业务错误码独立。最终验证树上的 `TestWorkItemTypeReuseStopsAfterConsecutiveFailuresOnPostgres`、`TestWorkItemTypeReuseSourceTemplatePublicationResumesStoppedSyncOnPostgres` 和 `TestWorkItemTypeReuseCrossSpaceConsentAndTemplateOnPostgres` 在全量回归前单独通过。

## 同一流程退回后的要素归属

同一流程内退回后，仍绑定的要素子项继续提供其固定结论。流程版本迁移到新代次时会重新生成证据。实施计划第 4.5 节使用了「本节点当前轮次」的表述，这一表述涉及退回后的每轮是否新建要素，独立审核结果如下。

## Claude 独立审核结果

Claude 已对 `11edea9..5659f64` 进行只读静态审核，未发现可复现的合并阻塞缺陷。其审查范围包括五段差异、提交链、要素裁剪和恢复、结论门禁、评审问题事务、权限投影及接口契约。测试结果以上文的本地回归为准。

- 同一流程内退回时，上一轮仍绑定的子项继续提供各自当前有效的结论，已裁剪子项保持排除。已归档但仍绑定的要素也会计入其有效结论。Claude 认为这一口径符合已有的交付物绑定规则，并建议在合并前确认文档中「当前轮次」指交付物代次，同时补专门的退回测试。如果产品要求每次退回都生成新要素，需要调整生成记录的轮次标识和门禁。
- 计划表目前省略已归档要素，节点可能返回 `elementsHidden`。已归档的必需要素仍可阻塞节点。跨流程迁移只用显式映射携带问题门禁，避免把不同流程中碰巧同名的节点视为同一个节点。
- Claude 还建议单独检查没有配置必须且绑定结论要素时的 `requiredElementsOnly` 规则，并统一部分 SQL JSON 列引用。第一至第四步的单步全量结果对应重放前的验证树，重放后的最终树已执行完整回归。

