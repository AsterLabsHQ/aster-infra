# 消息通知底座交付审核

范围为 `master` 的 `c95f4da` 至 `feature/notification-builtins` 的 `7b6e9f8`。`c95f4da` 已包含 `fix/project-upgrade-review` 的快进合并。下面六个分支按表中顺序相接，每个分支比其父分支多一个提交。

| 阶段 | 分支 | 提交 | PostgreSQL store | API |
| --- | --- | --- | --- | --- |
| 模板与收件人 | `feature/notification-content` | `27fd623` | 624 项，867.318 秒 | 227 项，130.631 秒 |
| 关注 | `feature/notification-followers` | `d206b1d` | 630 项，833.772 秒 | 229 项，86.645 秒 |
| 评论提及 | `feature/notification-mentions` | `93274eb` | 633 项，829.869 秒 | 231 项，81.798 秒 |
| 合并与通知中心 | `feature/notification-inbox` | `5337f38` | 639 项，863.741 秒 | 233 项，89.027 秒 |
| 外部渠道 | `feature/notification-channels` | `a922a97` | 642 项，859.293 秒 | 238 项，92.296 秒 |
| 内置模板与终验 | `feature/notification-builtins` | `7b6e9f8` | 645 项，862.261 秒 | 238 项，90.596 秒 |

每阶段以新 PostgreSQL 库独立执行。存储包和其余包分别用 `go test -mod=readonly -p 1 -parallel 2 -count=1 -timeout 40m` 通过。其余 Go 包、`go vet` 与 Go 1.25 编译的 Staticcheck 2025.1.1 `U1000` 检查均通过。需要额外启用的 Webhook 归档恢复演练按默认条件跳过。每阶段临时库均已清理。

## 数据库与事件

| 阶段 | 基线变化和约束 |
| --- | --- |
| 1 | `member_automation_notifications` 保存结构化模板和节点轮次对应的固定流程引用。`record_followers` 使用租户、项目、工作项及成员复合键和反查索引。规则修订允许节点激活及负责人变更。 |
| 2 | `member_follower_notifications` 用项目事件和收件人去重，关联工作项、收件人、发件箱事件和通知主表。 |
| 3 | `record_comment_mentions` 保存当前活跃关系、首次提及修订和移除时间。`member_comment_mention_notifications` 关联评论、提及、事件与收件人。最终验收后可对同一评论的不同修订分别投递，同一事件仍只投递一次。 |
| 4 | `member_notifications` 增加最新来源、最新时间、合并次数及节点动作签名种子。自动化和关注通知明细保留多个不可变投递。两处空间申请通知 SQL 函数写入新时间列。 |
| 5 | `notification_channels` 保存租户、空间、UUIDv7、凭据密文、修订和投递配置版本、启停和软删除。主键和外键验证空间作用域及渠道类型。`notification_channel_deliveries` 按来源规则运行唯一，引用同租户同空间渠道，约束租约、尝试次数、重试截止与终态。增设到期任务和未结算渠道索引。 |
| 6 | `automation_rules` 增加删除时间和删除者，约束二者成对出现，删除者引用本租户成员。`project_configuration_audit_allows` 增加 `automation.rule_deleted`。移除同一评论与成员的通知唯一约束，保留查询索引以及按项目事件和收件人的唯一约束。 |

各阶段只修改 `internal/store/migrations/0001_baseline.sql`。空库加载和重复运行迁移命令通过，最终为 153 张表、55 个 SQL 函数，打开 `check_function_bodies` 重新创建所有函数成功。公开应用事件新增 `work_item.assignees_changed`、`work_item.followed`、`work_item.unfollowed` 和 `work_item.comment_mentioned` 的订阅契约。成员和提及名单保留在内部审计。

## API

| 阶段 | 路由及 OpenAPI |
| --- | --- |
| 1 | 现有自动化动作、模板、试算和通知详情升级至结构化消息。模板限 500 字符、20 个引用，收件人可组合八类并返回逐类解析和跳过原因。 |
| 2 | 新增 `GET /open/v1/me/followed-work-items`、`GET /open/v1/projects/{projectId}/records/{recordId}/followers` 和单成员路由的 `PUT`、`DELETE`。 |
| 3 | 评论的现有创建和编辑操作新增 `mentionMemberIds`，最多 20 位成员。编辑时省略保持原名单，空列表清空。 |
| 4 | `GET /open/v1/me/notifications` 支持按项目和类型筛选，`POST /open/v1/me/notifications:mark-all-read` 支持限定项目。新增 `GET /open/v1/me/notifications/unread-count`。详情返回最新来源、触发人、合并次数和带轮次、版本、五分钟签名的节点动作。 |
| 5 | 新增空间通知渠道列表、创建、读取、更新、删除，以及项目可选渠道列表。渠道地址、签名密钥只写。规则新增 `send_channel_message`，运行回执返回 `channelDelivery`。 |
| 6 | 新增 `DELETE /open/v1/projects/{projectId}/automation-rules/{ruleId}?revision=...`。规则回执、批次回执和规则修订的历史读取保留。增加 `addedOnly` 收件人选项及触发器约束，更新评论编辑重提及及预设重新激活契约。 |

## 验收入口

| 需求 | 后端场景 |
| --- | --- |
| 4.1 与 4.2 | `TestNotificationTemplateUsesLiveFieldAndRecordPermissions`、`TestAutomationNotificationRecipientSelectorsOnPostgres`、`TestAutomationNotificationOnWorkItemAssigneeChange` 检查实时字段脱敏、撤权隐藏、试算、触发人和新增负责人。 |
| 4.3 | `TestRecordFollowersApplyCurrentReadAccessAndPaginateOnPostgres`、`TestFollowerNotificationLifecycleAndLiveVisibilityOnPostgres`、`TestRecordFollowerNotificationsCommitWithWorkItem` 检查权限、通知和回滚。`TestRecordHistoryDoesNotExposeFollowerIdentityOnPostgres` 检查关注身份及分页。 |
| 4.4 | `TestRecordCommentMentionEditsAndIdempotencyOnPostgres` 与 `TestCommentMentionSuppressesSameEventFollowerNotification` 检查编辑增量、重提及、同事件去重、关注抑制和删除后隐藏。 |
| 4.5 与 4.6 | `TestMemberNotificationMergeSerializesAndKeepsReceiptsOnPostgres`、`TestMemberNotificationFiltersAndProjectMarkRead`、`TestMemberNotificationActionsUseLiveNodeAuthorizationOnPostgres` 检查并发、读态切分、范围筛选和节点实时门禁。 |
| 4.7 | `TestNotificationChannelDeliveryLifecycleOnPostgres` 与 `TestNotificationChannelRendersOnlyLiveProjectPublicValues` 检查渠道启停、重试租约、当前权限与字段遮蔽。生命周期测试覆盖外部请求挂起时同项目可写且取消回执生效。Webhook 包使用模拟 DNS 和 HTTP 校验地址防护、签名和飞书回执。 |
| 4.8 | `TestBuiltinNotificationPresetsRunFromProjectTemplatesOnPostgres` 与 `TestAutomationRuleDeletionOnPostgres` 分别验证两套模板实际触发、规则删除、重新激活并保留历史。 |

## 取舍和验证重点

- 内置模板创建项目时导入预置规则。由项目管理员从现有自动化模板入口选择已授权的应用安装并激活，规则版本继续绑定其授权。空白项目不含预置规则。软件研发的需求和内容制作的镜头各提供可选人工节点流程，原默认状态流程和示例保留。节点临期默认在到期前一天的 09:00（Asia/Shanghai），规则可编辑。
- `work_item.assignees_changed` 原来已经存在于内部审计。第一步将它接入自动化及公开事件，普通工作项与任务共用。预置规则开启 `record_assignees.addedOnly`，用内部事件的前后名单求差集，再核对当前仍指派且有读取权限的成员。公开有效载荷为空对象。
- 站内通知按收件人实时渲染。外发时没有收件人身份，按公共可读范围展开直接字段，对受限值和无法证明依赖权限的公式、人员或结构化字段用 `***`。飞书消息使用唯一工作项链接。传输回归使用注入网络层及模拟回执，未向真实群发送消息。[飞书自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)
- 出站适配接收结构化消息，站内收件人以成员 ID 解析，节点动作保留签名回调锚点。本期仅提供空间级渠道，外部账号映射、真实 IM 卡片回调、工作项绑定群等按需求留待后续。
- 第一轮实现曾对同一评论和成员终身去重。终验以每次编辑的新增名单为准，重新添加成员会发独立提及通知，保持同事件去重与关注通知抑制。
- 删除已激活的项目规则会停止后续执行，并在事务内取消运行中的集合批次及待发渠道消息。历史修订、回执和站内已送达消息保留。项目管理员可再次激活原预设，系统生成独立的新规则。原配置测试改为编辑真正的项目定义草稿，以覆盖可选节点流程不因修改默认流程而丢失。

各阶段验收细节和临时库验证摘要见 `rewrite-progress.md`。

## Claude 审核

Claude 对 `49aa245` 的六步提交进行了只读审核，会话 `7bfed24a-6c32-49cf-b2ae-fa9501f67a32`。复审针对精确代码树 `ccc2ed0995d7149843eb2836104e7e0bc8eab883`，会话 `03c9c6b6-d18d-4656-8cde-69abeae6456f`。Claude 确认下面两项已解决，复审未发现新的合并阻塞。测试证据来自本地隔离 PostgreSQL 回归和 Go 检查。

- 外部 HTTP 曾持有项目和渠道行锁。现以短事务完成当前授权、内容渲染和租约检查，提交后再发请求，结算时仅按有效租约更新投递。新回归在请求挂起期间写入同一项目并停用渠道，验证已排队和在途回执取消。迟到的成功响应保留取消结果。
- 普通工作项动态曾暴露关注者及操作者。候选事件在分页前排除关注和取消关注。内部审计保留完整事件，开放订阅保留匿名化信号。新回归用每页一条检查普通动态、当前关注列表、审计和公开信号。
- 已通过预检授权的外部请求可能在撤销时处于发送途中。取消确定本地回执和后续重试的状态。接收方已处理但响应丢失时，重试可能造成重复。通用 Webhook 重试携带相同投递 ID，供接收方去重。飞书自定义机器人没有同等去重接口。
- 建项后的预置需选择已授权执行应用，默认状态流程上的工作项可以触发负责人变更规则。节点流转和节点临期仅适用于新增的可选节点流程。初始创建时同时指定负责人属于创建操作，`work_item.assignees_changed` 由后续指派变更触发。
- 评论更新按需求第四节处理本次新增提及。明确提交名单时校验其中每位成员，省略名单的正文编辑保留原名单。进度文档中第三步的首次提及去重是当时阶段状态，最终结果以每次事件去重。
- 未读数接口直接返回当前可见未读行的精确计数，使用未读索引，省去标题渲染和附件加载。本轮没有做高未读量压测。
