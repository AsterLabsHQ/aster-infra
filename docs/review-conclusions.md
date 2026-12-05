# 评审管理：节点完成结论、评审要素与结论分支

对标依据：[飞书项目之工作项资源库（评审要素与节点结论）](https://www.feishu.cn/content/nzsk47fc) · [评审管理](https://www.feishu.cn/content/jywfbe3s)

## 飞书行为摘要

- 节点信息 → 节点完成属性中勾选「节点完成结论」，自定义结论选项，可选展示「节点完成意见」。
- 每位节点负责人填写个人完成结论；只有一人时，个人结论即整体结论。
- 多负责人时另给整体结论：独立填写，或按规则汇总个人结论（例：超过 50% 的个人结论为未通过 → 整体未通过）。
- 整体结论为已通过时节点可自动完成；节点完成后名称旁显示「已完成 / 已通过 / 未通过」。

## Ones 配置模型

结论配置挂在节点流节点上（`SpaceWorkflowNode.conclusion`），也可挂在节点资源上（`SpaceNodeResource.conclusion`），引用资源的节点继承资源的结论配置。自动完成节点不能配置结论。

```json
"conclusion": {
  "options": [
    {"id": "go", "name": "Go", "outcome": "passed"},
    {"id": "risk", "name": "Go with risk", "outcome": "passed"},
    {"id": "nogo", "name": "Not go", "outcome": "failed"}
  ],
  "comment": "optional",
  "overall": "rule",
  "rules": [{"optionId": "nogo", "whenOptionIds": ["nogo"], "comparison": "more_than", "percent": 50}],
  "fallbackOptionId": "go",
  "requirePass": true
}
```

| 字段 | 规则 |
|---|---|
| `options` | 2 至 10 个选项，ID 唯一，名称 1 至 40 字。`outcome` 为 `passed`、`failed` 或 `neutral`，决定节点完成后显示「已通过 / 未通过 / 已完成」。至少一个 `passed` 或 `neutral` 选项。 |
| `comment` | `none`（不展示意见）、`optional`、`required`。意见最多 1000 字。 |
| `overall` | 完成方式为 `any`（任一负责人确认）时省略，整体结论即确认人的个人结论。完成方式为 `all`（会签）时必填：`rule` 按规则汇总，`independent` 由完成会签的最后一位负责人另行选择整体结论。 |
| `rules` | 仅 `rule` 模式，1 至 10 条，按顺序求值，首条命中生效。命中条件：本轮有效个人结论中属于 `whenOptionIds` 的占比 `more_than`（超过）或 `at_least`（不少于）`percent`（0 至 100）。 |
| `fallbackOptionId` | 仅 `rule` 模式，所有规则都未命中时的整体结论。 |
| `requirePass` | 为真时，整体结论的 `outcome` 为 `failed` 时节点不完成：投票保留，节点停留在进行中并显示「整体结论未通过」，由负责人退回或业务线管理员代为完成。 |

## 运行时

- 确认请求（`POST …/nodes/{nodeId}:act`，`action=confirm`）新增 `conclusionId`、`comment`，`independent` 模式下完成会签的确认另需 `overallConclusionId`。
- 节点轮次保存当前个人结论与意见。每次确认或改票都在同一事务中写入工作项私有历史，保留此前的个人结论和意见以及本次提交内容。历史中的这项变更仅提交人及有权访问工作项的管理员可见，客户事件正文不包含意见或历史变更。
- 投票完成后计算整体结论并写入节点轮次 `conclusion`：`{optionId, outcome, source, decidedAt, decidedByMemberId}`，`source` 为 `single`、`rule`、`independent` 或 `override`。
- `requirePass` 未满足时，本次确认仍记录个人结论，但不提交完成表单；携带表单值会被拒绝。
- 代为完成（override）必须提供 `overallConclusionId`，`source=override`，不受 `requirePass` 约束。
- 节点能力新增：`conclusionRequired`、`completingConclusionIds`（选这些结论时本次确认会完成节点，前端据此决定是否显示完成表单）、`overallConclusionRequired`。
- 批量节点操作不支持配置了结论的节点，返回 `node_conclusion_batch_unsupported`。
- 退回、轮次失效、流程迁移沿用现有逻辑；新轮次从空结论开始。

## 事件

- `work_item.node_confirmed` 增加个人结论 `conclusionId`；修改已提交的结论时附 `conclusionRevised: true`；整体结论未通过而节点保持进行中时 `completed: false` 并附 `conclusionBlocked: true`。
- `work_item.node_completed` 增加 `conclusionId`、`conclusionOutcome`、`conclusionSource`。
- 完成意见只保存在节点轮次的投票中，通过节点流接口读取，不进入事件正文。

## 二期：评审要素

对标飞书「预设子工作项—从资源库添加」「可见条件（仅新建时生效）」「评审要素结论」控件。Ones 用已有的节点交付物承载评审要素：评审节点的 `planDeliverables.generate` 每一项就是一个预设要素，生成的工作项记录在 `record_plan_generated_deliverables`，不再另建父子关系或资源库。

| 能力 | Ones 实现 |
|---|---|
| 预设要素 | 生成条目已有类型、流程、标题和 `requireCompletion`。新增 `values`：预填目标类型已绑定字段（如评审清单），发布时与目标类型默认值合并后校验创建表单。 |
| 可见条件 | 新增 `conditions`：全部匹配来源工作项的字段值时才生成。字段须绑定到来源类型，且不能有读取限制（同节点分支，否则成员能从要素是否出现、节点能否完成推断出无权读取的值，`restricted_plan_deliverable_condition_field`），取值为选项 ID 或布尔值。只在生成时判断（新建，或流程升级开启新的交付物轮次），之后修改字段不增删要素。 |
| 完成门禁 | 带条件的必需条目只有在实际生成后才计入门禁；已生成后被删除或归档的仍然阻塞。模板模拟试跑按样例的创建值判断。 |
| 要素结论 | 生成条目新增 `conclusionNodeId`（须同时指定 `workflowId`）。生成时绑定要素的流程、配置版本、迁移轮次和结论节点。计划表的生成交付物从匹配该绑定的节点当前轮次读取整体结论，包括节点、选项名称、结果和阻塞状态。要素类型可通过结论选项表达 Go / Not go / Go with risk。 |
| 导入复制 | 预填值的字段键和条件字段随模板导入改写，并计入组件依赖。 |

未做：
- 跨节点、跨流程共享的要素资源库（飞书的「资源库」维护入口）。
- 运行时裁剪要素（飞书「子工作项裁剪」控件）。生成的交付物目前不能删除，回收会返回 `record_delete_blocked`，因此需要专门的裁剪操作：解除生成记录并回收非必需要素，必需要素是否允许裁剪也要先定规则。

## 三期：按结论分支与要素结论门禁

| 能力 | Ones 实现 |
|---|---|
| 按整体结论分支 | 节点连线新增 `conclusionIds`：来源节点以其中任一整体结论完成时走这条线，例如「不通过 → 返修」。计为条件分支，不能与字段条件 `condition` 或兜底 `otherwise` 同时配置，仍须有无条件或兜底出口。发布时校验来源节点（含节点资源继承来的配置）定义了这些结论选项。 |
| 要素结论门禁 | 生成条目新增 `requireConclusion`：`not_failed`（通过或中性）或 `passed`（仅通过）。要素完成后，还须其结论节点当前轮次已完成的整体结论满足要求，来源节点或任务才能完成，否则返回 `409 plan_deliverable_conclusion_unmet`。须同时开启 `requireCompletion` 并指定 `conclusionNodeId`；发布时校验该节点配置了完成结论且能给出所需结论。只认指定节点，是为了避免要素流程里有并行或先后多个评审节点时，门禁按节点开启顺序取到错误的结论（例如后开启的节点先通过、先开启的节点后否决）。回退会为节点开启新轮次，旧结论随之失效。如果要素流程的分支跳过了结论节点，要素没有结论，门禁会一直阻塞，配置时需注意。自动完成节点遇到未满足的结论要求时，按交付物未完成处理，保持等待。 |
| 流程迁移 | 携带已完成审批时，要求新旧节点的结论配置完全一致，并把整体结论一并带过去，分支随之保留。迁移不能直接完成配置了结论的新节点（`workflow_migration_node_conclusion_required`），须由负责人在新流程中确认。来源工作项仍使用要素的结论绑定时，预检和执行都会阻止要素迁移到其他流程或流程版本（`workflow_migration_pinned_review_element`）。迁移产生的无结论完成只走无条件或兜底出口。 |
| 模板模拟 | 输入新增 `taskDeliverableOutcomes`、`nodeDeliverableOutcomes`，为已完成的交付物指定结论结果（passed / neutral / failed）。门禁与运行时一致：先判断未完成，再判断结论；要求结论但未给结果的视为未下结论。自动完成节点遇到未满足的结论时保持等待。 |

## 后续期次

- 共享要素资源库：多个评审节点复用同一组要素定义。
- 要素裁剪：见二期「未做」。
- 计划表展示每个要素的结论要求（目前只展示实际结论）。
