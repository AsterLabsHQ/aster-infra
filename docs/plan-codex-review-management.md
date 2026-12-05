# 阶段二：评审管理补齐（给 Codex）

和 Gemini 并行开发。Gemini 做阶段三“计划表补齐”，见 `plan-gemini-plan-table.md`。两边的分工和冲突规则见第五节。

## 一、通用规则

沿用 `codex-handoff-project-owned-config.md` 第二至四节：
- 不做兼容、回退和迁移，只改 `0001_baseline.sql`，数据库删了重建；
- 每一步单独开分支、单独提交，提交前跑全量回归，`go vet` 和 staticcheck U1000 要干净；
- 不要提交到 master，也不要合并；
- 每一步都更新 `api/openapi.yaml` 和 `docs/rewrite-progress.md`。

只做后端。

## 二、现状

`docs/review-conclusions.md` 的一到三期已经完成：
- 节点完成结论：有个人结论和整体结论，整体结论可以按规则汇总（占比 `more_than` / `at_least`），也可以独立填写；有 `requirePass`。
- 评审要素：用节点交付物 `planDeliverables.generate` 承载，支持预填值、可见条件（只在生成时判断）、要素结论绑定（`conclusionNodeId`）。
- 按结论分支（连线上的 `conclusionIds`），以及要素结论门禁（`requireConclusion`）。

该文档“后续期次”列出了没做的部分，这次补齐。

## 三、飞书的做法（参考）

- [飞书项目之评审管理](https://www.feishu.cn/content/jywfbe3s)
- [工作项资源库（评审要素与节点结论）](https://www.feishu.cn/content/nzsk47fc)
- [综合评审案例](https://www.feishu.cn/content/improve-efficiency-of-comprehensive-review)

要点：
- **资源库：** 评审要素在资源库里只维护一次。评审节点通过“预设子工作项—从资源库添加”选用，多个节点用同一组要素时可以批量配置。删除资源后，已关联的实例解除绑定，可以自由编辑。
- **裁剪：** “子工作项裁剪”控件放在节点的完成表单里，用户可以在预设的基础上增删要素，可以单独配置裁剪权限。
- **汇总规则：** 示例是“超过 50% 的个人结论为未通过，整体就是未通过”。
- **结论展示：** “评审要素结论”控件在评审节点上展示各要素的结论。
- **评审问题：** 飞书通过文档评论加插件同步，没有原生功能。Ones 做成原生能力。

## 四、需求

### 1. 共享评审要素库
- 项目定义里新增**要素库**：一组要素定义，每个要素有稳定的键（key）。要素定义的内容和现在的 `planDeliverables.generate` 条目一样：类型、流程、标题、预填值、可见条件、`requireCompletion`、`conclusionNodeId`、`requireConclusion`。
- 评审节点（节点流节点或节点资源）的 `planDeliverables.generate` 条目可以改为**引用**要素库里的要素（`elementKey`），同时允许在引用处覆盖可见条件和 `requireCompletion`。直接写完整条目的方式保留，两种方式并存。
- 要素库属于项目定义，走定义的草稿和发布流程。修改要素后，所有引用它的节点在下一次发布时一起生效。已经生成的要素工作项不受影响，只影响之后的生成。
- 发布校验：
  - 引用的键必须存在；
  - 被引用的要素不能删除，返回明确的错误码，并列出引用它的节点；
  - 原有对条目的校验规则全部适用于展开后的结果。
- 模板导入、复制、升级（三方合并）、工作项类型复用：要素库随定义复制，字段键和类型引用按现有规则改写，并计入组件依赖。
- 要素库中的要素可以配置“是否允许裁剪”（第 2 点）。

### 2. 要素裁剪
- 新增运行时操作，在评审节点的当前轮次上**裁剪**或**补充**要素：
  - **裁剪：** 解除生成记录和门禁的绑定，把要素工作项移入回收站。
  - **补充：** 从要素库选一个本节点没有生成过的要素，立即生成。补充的要素同样按可见条件判断是否生成；条件不满足时，返回错误码，说明条件不满足。
- 规则：
  - 只能在节点进行中时操作，节点完成后不能再裁剪。
  - 要素定义里 `trimmable=false` 的要素（默认值）不能裁剪。必需要素（`requireCompletion=true`）只有在 `trimmable=true` 时才能裁剪。
  - 已经有结论的要素不能裁剪，避免把“不通过”的要素裁掉来绕过门禁。
  - 权限：节点负责人，或者节点配置的 `trimRoleIds` 里的角色；项目管理员始终可以。
  - 被裁剪的要素从回收站恢复时，重新绑定回原节点轮次。如果节点已经进入新轮次或已完成，就不能恢复绑定，只恢复成普通工作项。
- 每次裁剪和补充都写入工作项历史，并产生事件 `work_item.review_element_trimmed` 和 `work_item.review_element_added`，事件正文只带 ID。
- 门禁计算排除已裁剪的要素。
- 现在回收生成的交付物会返回 `record_delete_blocked`，这个规则保留，裁剪是唯一的移除途径。
- 模板模拟试跑支持指定裁剪掉的要素键。

### 3. 计划表展示要素的结论要求
- `RecordPlanGeneratedDeliverable` 增加：
  - `elementKey`（来自要素库时才有）；
  - `requireConclusion`；
  - `conclusionNodeId`；
  - `gateState`：`satisfied`、`pending`（未完成或未下结论）、`unmet`（结论不满足）、`trimmed`。
- 节点行增加汇总：`elementsTotal`、`elementsSatisfied`、`elementsBlocking`（阻塞完成的要素数）。
- 有读取限制的要素工作项，按现有规则处理，读者看不到就不计入明细，但汇总数要说明“部分要素不可见”（`elementsHidden: true`），不能直接暴露数量。

### 4. 评审问题
- 评审节点可以配置**评审问题**：
  - `issues.typeId`：问题对应的工作项类型；
  - `issues.relationId`：问题和来源工作项之间的关系，必须是项目定义里已有的关系；
  - `issues.blockCompletion`：`none`，或者 `open_issues`（有未关闭的问题时，节点不能完成，返回 `409 review_issues_open`）。
- 评审问题本身就是工作项。新增接口：在节点当前轮次上**提出问题**。它会创建一个指定类型的工作项，带上关系，并记录来源节点、轮次和可选的要素（`elementRecordId`）。
- 列表接口：按节点轮次列出问题，包括状态、负责人和关联要素。按读者权限过滤；同样不能暴露不可见问题的数量。
- “未关闭”的判断：问题工作项的状态类别不是完成类（`done`）。问题被删除或归档，视为关闭。
- 节点退回、开启新轮次时，旧轮次的问题保留，并继续关联在旧轮次上；新轮次的门禁只看新轮次的问题，加上旧轮次中还未关闭的问题（防止退回后绕过）。
- 通知：问题创建时，复用通知底座，通知问题负责人和关注者，不新建通知机制。
- 事件：`work_item.review_issue_raised`。

### 5. 可配置的通过规则
- 节点整体结论的汇总规则在现有的占比规则之外，新增：
  - `veto`（一票否决）：任一有效个人结论属于 `whenOptionIds`，就命中；
  - `unanimous`（全票）：全部有效个人结论属于 `whenOptionIds`，才命中；
  - `quorum`（最少票数）：规则级可选字段，有效个人结论少于 N 时，这条规则不参与求值。
- **按要素结论汇总：** 规则新增 `source: elements`，按本节点当前轮次已生成、未裁剪的要素的结论结果（`passed` / `failed` / `neutral`）参与计算，可以和上面的规则类型组合，例如“任一必需要素未通过，整体就不通过”。
  - 要素没有下结论时，不参与比例计算；但是 `unanimous` 视为不满足。
  - 读者权限不影响汇总：汇总是系统行为，按全部要素计算。但读取接口只返回读者能看到的明细。
- 规则仍然按顺序求值，首条命中生效，最后用 `fallbackOptionId` 兜底。
- 发布校验：`veto` 和 `unanimous` 不需要 `percent`；`source: elements` 要求节点上至少有一个配置了结论绑定的要素。

## 五、和 Gemini 并行的规则

- **起点：** 等度量底座合并后，从最新的 master 拉分支。分支前缀用 `feature/review-*`。
- **范围：** 你负责评审、结论、节点交付物、要素生成和门禁。计划表的排期、依赖、日历、基线、关键路径归 Gemini，不要改 `record_plan_schedule*`、`tenant_work_calendar*`，也不要改基线和关键路径相关的文件。
- **共享文件：** `0001_baseline.sql`、`api/openapi.yaml`、`server.go`、`record_plan.go`、`docs/rewrite-progress.md` 两边都会改：
  - 新表写在 `0001_baseline.sql` 末尾，加一段注释 `-- review management (phase 2)` 标出来；
  - `RecordPlanRow` 只加你需要的字段，不要重排已有字段；
  - `rewrite-progress.md` 只在末尾追加。
- **交付前：** 先 rebase 到最新的 master，如果 Gemini 的分支先合并了，以合并后的 master 为准，解决冲突后再跑一遍全量回归。

## 六、实施顺序与验收

| 步骤 | 内容 | 验收要点 |
|---|---|---|
| 1 | 要素库 | 引用和覆盖展开正确；删除被引用的要素被拒绝；模板导入、升级、类型复用时的改写；已生成的要素不受后续修改影响 |
| 2 | 要素裁剪和补充 | 权限；`trimmable` 和必需要素规则；已有结论的不能裁；门禁排除已裁剪的要素；回收站恢复的两种情况；历史和事件；模拟试跑 |
| 3 | 计划表结论要求 | 四种 `gateState`；节点汇总；有不可见要素时不泄露数量 |
| 4 | 评审问题 | 配置校验；提出问题的事务（工作项、关系、轮次绑定一起提交）；`open_issues` 门禁；退回后旧问题仍然阻塞；通知；权限过滤 |
| 5 | 通过规则 | `veto`、`unanimous`、`quorum`；`source: elements` 的各种组合；未下结论的要素的处理；发布校验 |

## 七、给 Codex 的指令

> 按 `docs/plan-codex-review-management.md` 实现评审管理补齐（阶段二），通用规则见 `docs/codex-handoff-project-owned-config.md` 第二至四节。
>
> 1. 先确认 master 已经包含度量底座（`feature/metrics-digests-export` 的 `b090767`），再开始。
> 2. 第六节共 5 步，按顺序全部做完，中间不用停下来等审核：
>    - 第 1 步从 master 拉新分支，之后每一步从上一步的分支拉，叠成一条线；
>    - 每一步单独提交，提交前跑全量回归（store 包单独跑，`-p 1 -parallel 2`），vet 和 staticcheck U1000 要干净。
> 3. Gemini 同时在做计划表，遵守第五节的分工和冲突规则。
> 4. 不要提交到 master，也不要合并。
> 5. 全部完成后，写 `docs/review-management-review.md`，列出每一步的分支名、提交号、回归结果、基线变化、接口变化和验收测试名，交给 Claude 审核。
