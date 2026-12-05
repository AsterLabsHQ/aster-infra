# PostgreSQL 全库结构审查

## 当前开发库

本节的开发库目录快照来自 `ones` 的基线建库审查。当前仓库从空库执行基线及后续迁移，包括关联视图实例设置和 `field_defs.help_links`。可从迁移后的数据库重新导出目录。 [基线 SQL](../backend/internal/store/migrations/0001_baseline.sql) · [关联视图设置迁移（原 0002_record_related_view_settings.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [填写说明链接迁移（原 0003_field_help_links.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [只读目录脚本](../scripts/audit-postgres-schema.sql)

当前基线中，`users.name` 记录账号姓名，`users.nickname` 记录可选昵称。`tenant_members.name` 记录租户内的称呼，自然人成员可留空，代理成员必填。三个字段都有长度和首尾空格校验。调整姓名或昵称会更新相应实体的 `updated_at` 和 `revision`。`users.id` 为原生 `uuid` 并强制为 UUIDv7。新租户和成员使用 UUIDv7 值，物理主键列类型为 `text`。账号创建人和来源保存在 `users`，生命周期由 `user_account_audit_events` 记录。密码登录和外部身份分别由 `user_password_logins` 和 `member_oidc_identities` 管理。 [身份数据模型](./technical-design.md#用户账号与租户成员模型)

用当前基线重建的 PostgreSQL 17.7 目录有 **149 张表、1,299 列、1,077 条约束、330 条外键、368 个索引**。约束均已验证，索引均有效且就绪。`field_defs.help_text` 是可选文本，数据库约束非空说明的长度、格式，项目按采用的配置版本提供说明。切换前的开发库保存在 `ones_before_field_help_c91e64a7`。

成员目录、会话、协作名单和审计中的成员名称按租户称呼、全局昵称、账号姓名的顺序读取。已绑定的 OIDC 账号加入其他租户时沿用全局资料。租户管理员可单独编辑自己租户的成员称呼。 `project_templates`、`project_views` 和 `panorama_views` 的创建人统一用 `created_by_member_id`，并通过复合外键约束租户归属。项目和空间名称在数据库中校验 1 至 120 个字符及首尾空格。 [基线 SQL](../backend/internal/store/migrations/0001_baseline.sql) · [OpenAPI](../backend/api/openapi.yaml)

复核了租户表之间的外键。两个只引用全局应用 ID 的外键用于应用安装和管理审计，应用可以被其他租户授权安装。工作项的 `title`、资源的 `name`、选项的 `label` 和配置键各有固定语义。剩余的结构差异集中在以下范围。

| 字段范围 | 当前结构与需要核实的行为 |
|---|---|
| 租户、项目、成员等系统 ID | 部分主键及引用仍为 `text`。物理类型要与复合外键、可见性函数、查询参数和事件引用一起调整。 |
| 创建及更新时间 | 部分字段可空。当前应用创建路径会写入时间，测试还覆盖了缺少记录时间时的读取。统一非空约束前要核实直接写入、种子及测试约定。 |
| 删除人与删除时间 | 空间、项目和模板要求两者成对，部分工作项、评论、视图和指标图表允许缺少删除人。现有删除命令会写入成员 ID。未来统一前需要定义系统操作的归因方式。 |

本机 Ones 实例的旧库盘点包含原开发库、三个评审库和两个禁止连接的早期快照。三个评审库仍各自记录上一版 146 张表的目录。禁止连接的快照只核对了库级元数据。

## 历史开发库与同版本重建库

此前 `ones_dev` 的 PostgreSQL 17.7 只读目录快照记录 **149 张表、1,297 列、1,072 条约束、330 条外键、368 个索引、34 个自定义触发器、7 个视图、59 个例程和 7 个序列**。该快照中未验证约束和无效或未就绪索引均为零。

用 PostgreSQL 17.7 的系统目录对照本机 `ones_dev` 与由真实 `ones migrate` 安装的隔离库。两库各有 **142 张表、1,200 列、1,002 条约束、315 条外键、346 个索引、29 个自定义触发器、5 个视图、52 个例程和 7 个序列**。全部导出项相同，未验证约束及未就绪或无效索引均为零。两库的 176 条迁移名称和 SHA-256 校验和逐一匹配仓库文件。 [逐表目录](#全表目录) · [只读目录脚本](../scripts/audit-postgres-schema.sql)

当时的开发库停在迁移 176。`users.id` 和 `records.id` 为原生 `uuid`，`tenants.id`、`tenant_members.id`、`spaces.id`、`projects.id` 为 `text`。按复合外键的列位置递归计算，租户主键的传递引用范围含根列共 132 张表、132 列，租户成员主键含根列共 47 张表、55 列。两组范围相互重叠，事件投影等无外键引用需要另列。

用正式 `ones migrate` 在独立空库安装到迁移 178 后，目录脚本核对了 144 张表、1,025 条约束，未验证约束及无效或未就绪索引均为零。`users` 有 14 列，`tenant_members` 有 17 列，登录绑定有 7 列。新增 `user_contacts` 和 `tenant_member_audit_events`。下方逐表目录记录迁移 176 的开发库。 [账号迁移（原 177_account_profile_and_login_lifecycle.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [成员迁移（原 178_tenant_member_profile.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)

剩余主键切换先核对关联列、复合约束、函数参数、Go 查询中的文本数组、事件投影、演示 ID 和测试数据。用同一轮原生类型切换验证跨租户外键、授权和事件投递。

脚本在一个只读快照中读取列顺序、默认值、约束、索引、触发器、RLS 策略、对象所有者、直接授权、视图选项、例程和序列定义，以及迁移账本。`-v audit_schema=<schema>` 可指定应用 schema，指定不存在的 schema 会得到空目录。隔离样本验证了 `PUBLIC` 和指定角色的策略、`USING`、`WITH CHECK` 及列级授权均可读出。对象的有效权限还取决于角色成员关系与默认权限，由运行账号验收单独核对。 [运行权限](#postgresql-运行权限) · [PostgreSQL 系统目录](https://www.postgresql.org/docs/17/catalogs.html)

## 139 与 169 历史库结构对比

| 项目 | 旧库 `ones` | 历史重建库 |
|---|---:|---:|
| PostgreSQL | 17.7 | 17.7 |
| 已执行迁移 | 139 | 169 |
| 应用表 | 126 | 141 |
| 应用视图 | 2 | 4 |
| 表字段 | 1,085 | 1,216 |
| 约束 | 905 | 1,010 |
| 外键 | 299 | 334 |
| 索引 | 315 | 353 |
| 自定义触发器 | 14 | 29 |

该次快照中，旧库 `ones` 的 139 条迁移与当时的仓库文件校验和一致。历史重建库新增 15 张表，共有表中 109 张结构一致、17 张有差异，旧库特有表为零。

## 已修的基础缺口

- `users` 增加 `created_at`、`updated_at`、`last_login_at` 及可选的 `avatar_url`、`locale`、`time_zone`。新账号有实际创建和修改时间，资料发生变化时更新修改时间。旧账号仅按仍保留、身份和成员匹配的成功 OIDC 会话回填可证实的登录时间。新会话与登录时间一起提交。成员启停仍按租户执行，资料不会因租户成员停用而丢失。 [账号迁移（原 163_user_profile_lifecycle.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [身份验证](../backend/internal/store/user_profile_lifecycle_integration_test.go)
- `projects` 和 `spaces` 补充创建和修改时间，配置头或设置实际变更时更新。历史项目仅从匹配的已提交创建审计恢复创建时间。历史空间的创建时间以及缺乏证据的修改时间保留为空。 [实体时间迁移（原 164_core_entity_timestamps.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)
- `records` 保留已有的创建、状态、归档、回收时间，新增由业务修订变化触发的修改时间。UUID 回填和重复写入原值沿用原修改时间。 [工作项修订写入](../backend/internal/store/records.go)
- `project_views`、`panorama_views`、`panorama_metric_charts` 补充创建和修改时间。配置修订、权限变更、删除与恢复按现有修订写入更新时间。历史创建时间要求审计条目能唯一匹配租户、容器和对象。`project_templates.updated_at` 记录模板根行的发布指针变更，`project_template_drafts.updated_at` 记录草稿修订变更。不可变的发布版已有 `published_at`。 [配置实体时间迁移（原 165_configuration_entity_lifecycle.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)
- `tenant_members.updated_at` 记录成员开通和启停时间。`tenant_permission_groups`、`tenant_departments` 与 `space_business_lines` 补充创建和修改时间。租户组与空间组分别使用各自审计，按租户、作用域、对象及修订匹配历史时间。已停用成员沿用可证实的停用时间。部门与业务线只在对象属性实际变化时更新时间。 [组织实体时间迁移（原 166_org_entity_timestamps.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)

空库安装及从本机 139 号结构升级至 169 均通过。实体时间的升级试验使用合成旧对象，验证原值保留、按审计作用域回填、未知或重复证据保留空值，以及新操作的时间更新。隔离 PostgreSQL 另验证了视图删除和恢复、模板草稿与发布的独立时间、OIDC 会话失败回滚，后端全套 Go 测试通过。 [配置生命周期测试](../backend/internal/store/configuration_entity_lifecycle_integration_test.go)

## 约束和边界

- 135 张表有 `tenant_id`，该字段均不可为空。其余七张是全局账号、租户根、SSO 身份映射、迁移账本、Kafka 分区进度和坐标隔离表，以及由全局事件 ID 关联归属的授权快照。Kafka 分区进度对应物理主题和消费组，单个分区可以承载多个租户的事件。投影更新和分区进度在同一事务写入。 [事件投影进度（原 174_event_projection_offsets.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)
- `idempotency_keys` 通过成员与安装二选一的约束和两条部分唯一索引确认业务身份，分别以租户、项目、调用者、操作与幂等键去重。共享应用安装以全局应用 ID 指向目录，安装、项目授权及操作者按租户绑定。 [幂等约束（原 017_application_actors.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [共享应用安装](../backend/internal/store/application_management.go)
- 当前两库均未启用 PostgreSQL 行级安全策略。租户边界由存储查询、权限校验和范围外键实现。目录证明约束已安装，读写入口还需覆盖拒绝用例。
- 精确命名为 `id` 的字段中有 36 个 `text`、9 个原生 `uuid` 和 1 个 `bigint`。`records` 和 `tasks` 共用原生 UUIDv7，工作项影子标识列计数为零。用户账号及其两个引用使用原生 `uuid`。数据库类型和生成规则分别核对。 [ID 迁移设计](./technical-design.md#系统-id配置键与业务编号)
- `automation_rules` 保存当前修订指针。规则时间由 `automation_rule_revisions.created_at` 保存，读取接口从当前修订返回 `updatedAt`。`tasks` 以同一作用域和 ID 扩展工作项，工作项根行保存业务更新时间。 [规则读取与写入](../backend/internal/store/automation_configuration.go) · [工序建模](../backend/internal/store/records.go)
- 第 175 号迁移将 Webhook 尝试次数、最近尝试时间、当前重试周期和截止时间的对应关系纳入三条数据库约束。已撤权投递可在首次尝试前或尝试后取消。真实 PostgreSQL 回归覆盖非法写入拒绝、重投保留累计次数与撤权取消；跨实例恢复演练复跑通过。 [状态约束（原 175_webhook_delivery_attempt_state.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [恢复演练](./recovery-drill.md#第-175-号迁移的-webhook-跨实例恢复)
- 第 176 号迁移转换全局账号主键和两个引用。旧文本账号的升级回归保留了用户资料、租户成员、OIDC 绑定和已签发会话。两个旧键归一化为同一个 UUID 时，数据库拒绝升级，并保留原键、关系、列类型和迁移账本。开发库原先已规范化的账号数据在升级前后摘要相同。 账号升级回归（历史文件 `native_user_identity_integration_test.go`，重构后已移除）

## 标识写入与对外字段

下面按现有写入路径分类全部名为 `id` 的列。UUID 版本表述为新生成值，历史值沿用存量映射。PostgreSQL 原生 `uuid` 存储所有有效 UUID 版本。 [UUIDv7 规范](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.7) · [PostgreSQL UUID](https://www.postgresql.org/docs/17/datatype-uuid.html)

| 数据库类型与生成来源 | 对应表 |
|---|---|
| 文本列，由 Go 生成 UUIDv7 | `panorama_metric_charts`、`projects`、`space_access_requests`、`tenant_departments`、`tenant_members`、`tenants` |
| 文本列，依创建路径分配或继承 | `spaces` 独立创建时用 UUIDv4，隐式建空间时沿用项目新 UUIDv7。`automation_rules` 的规则 ID 来自配置路径，模板实例化生成 UUIDv4。 |
| 文本列，由 Go 生成 UUIDv4 | `application_installations`、`applications`、`audit_events`、`automation_runs`、`cross_project_plan_schedule_applications`、`cross_space_record_links`、`cross_space_relations`、`event_subscriptions`、`panorama_views`、`project_attachments`、`project_templates`、`project_views`、`record_plan_schedule_applications`、`record_workflow_migrations`、`space_config_audit_events`、`space_template_sync_links`、`task_template_applications`、`tenant_permission_groups` |
| 文本列，由 Go 按租户、订阅和事件生成 UUIDv5 | `event_webhook_deliveries` |
| 文本列，由 SQL 生成 UUIDv4 | `cross_space_sync_jobs`、`member_notifications` |
| 文本配置标识 | `entity_types`、`field_defs`、`field_options`、`module_defs`、`project_record_number_series`、`relation_defs`、`space_business_lines` |
| 原生 UUID | `automation_collection_batches`、`cross_project_plan_date_rules`、`cross_project_plan_dependencies`、`record_comments`、`tenant_planning_teams`、`users`、`work_time_entries`。`records` 使用 UUIDv7，`tasks` 沿用其工作项 ID。新账号使用 UUIDv7。 |
| 数值 identity | `cross_project_node_start_jobs` |

169 号结构曾通过租户和项目范围下的文本 `id` 兼容历史引用，原生关系使用 `system_id`。计划草稿、节点指派、工时等业务入口补写原生 UUID 时，沿用可由 PostgreSQL 解析的原 ID。同项目归一化冲突返回业务错误。旧式自定义字符串仍分配新的原生 UUID。已有原生映射保留原值，诊断中的既有不一致继续作为批量回填拦截项，需按实际引用核对后处理。 [业务写入修复](../backend/internal/store/record_node_assignees.go) · [计划草稿回归](../backend/internal/store/record_plan_draft_integration_test.go)

预检也检查同租户、同项目下待回填的归一化 UUID 是否已被另一条工作项占用，占用者的旧 ID 可以是任意文本。发现冲突时，批量回填在写入前退出。诊断分别统计冲突组和去重后的受影响工作项数。隔离 PostgreSQL 验证了旧文本占用、同一条记录涉及两组冲突、跨项目独立及复合引用回填重跑。

本机 139 号库的只读诊断在租户、账号、成员、空间和项目表各统计到 1 条记录，其文本 ID 都能解析为 UUID。工作项为 0 条。历史 UUID 路径用隔离库中的合成旧工作项验收，含已有合法 UUID 的计划草稿保存、原生引用一致性和批量回填。成员目录 PostgreSQL 回归覆盖了独立租户的成员身份、启停时间以及登录后成员时间不变。 [成员生命周期测试](../backend/internal/store/tenant_directory_integration_test.go)

租户目录按当前租户和管理员权限读取租户成员 ID、显示名、管理身份、启用状态及成员时间字段。`updatedAt` 反映开通和启停，历史未知用 `null`。同一 OIDC 身份被加入另一个租户时，按既有规则共享账号显示名，并分配该租户自己的成员 ID。两处成员时间独立。账号资料和全局登录时间留在账号存储，OIDC 签发方与主体留在身份绑定存储。会话读取返回当前租户、成员、显示名、到期时间和 CSRF 值，登录凭据用 HttpOnly Cookie 携带。 [成员目录](../backend/internal/store/tenant_directory.go) · [成员登录](../backend/internal/api/member_sessions.go) · [OpenAPI](../backend/api/openapi.yaml)

## 外键和反向查询

以 164 号结构为基线筛出 186 条缺完整普通 B-tree 首部的外键。15 条级联或置空外键中，7 条已有能缩小查询范围的索引前缀。其余为 6 条删除成员时置空的记录、全景视图对空间的级联、模板日期规则对套用记录的级联。这些父对象的常规操作采用停用、回收或保留历史，物理清理时再按实际行数验证索引需求。 [PostgreSQL 外键约束](https://www.postgresql.org/docs/17/ddl-constraints.html#DDL-CONSTRAINTS-FK)

独立 PostgreSQL 17.7 的合成数据执行计划支持三条新增反向索引。数据规模和结果用于验证访问路径。

| 路径 | 对照证据 | 改动 |
|---|---|---|
| 查询成员可访问的项目，停用成员前锁定其项目 | 两个租户共 33 万条成员关系。项目列表访问的共享缓冲页从 3,878 降至 187，60 条项目 ID 与顺序一致。停用前锁项目的查询从 3,977 降至 363 页，项目 ID 与锁定顺序一致。 | 按租户、成员、项目建反向索引。 [成员反查迁移（原 167_project_member_reverse_lookup.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) |
| 工作项删除前检查任务模板日期规则 | 2 万条定义。无匹配时从扫描全表的 389 个共享缓冲页降至 13 个页。原主键覆盖父工作项，同时增加来源与目标索引后 PostgreSQL 可组合三条路径。验证同租户有引用和跨租户无引用的结果。 | 按租户、项目、来源或目标工作项 UUID 建两条索引。 [日期规则反查迁移（原 168_template_date_rule_reverse_lookup.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [删除校验](../backend/internal/store/record_recycle_dependencies.go) |

## 撤权后的读取

- 普通成员读取绑定类型的项目视图时，必须有该类型当前的读取权限。类型移除后，旧视图从列表隐藏，详情及按视图查询和导出返回 `404`。项目管理员仍可修复有权管理的失效视图。已停用且保留的类型沿用当前权限。 [视图回归](../backend/internal/store/views_integration_test.go) · [OWASP 授权检查](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- 来源项目管理员降权后，仍是空间管理员的成员可以读取独立模板草稿和发布版本的可移植配置，来源项目 ID 和修订从草稿、列表及发布版本响应中隐藏。旧式项目来源草稿继续按已发布的接口契约显示来源。 [模板回归](../backend/internal/store/project_template_capture_integration_test.go) · [OpenAPI](../backend/api/openapi.yaml)
- 工作项参与人失去可见资格后，先前取得的历史游标无法继续读取该工作项。项目及空间配置操作历史按当前管理员权限控制。 [工作项回归](../backend/internal/store/record_access_integration_test.go) · [项目配置审计回归](../backend/internal/store/project_configuration_audit_integration_test.go) · 空间配置审计回归（历史文件 `space_configuration_audit_integration_test.go`，重构后已移除）

## 继续核查和修复

| 问题 | 验收条件 |
|---|---|
| 容器删除与数据保留 | `projects`、`spaces`、`project_templates` 已有创建和修改时间。工作项、项目视图、全景视图和指标图表有回收及恢复路径，评论以删除标记保留线程。项目、空间及模板仍需确定删除后的引用、写入冻结、恢复和清理语义，项目与空间的归属决策会影响级联边界。按对象验证删除日志、恢复授权与事件重放。 |
| 跨主机与外部事件通道恢复 | 同机跨 PostgreSQL 实例已验证订阅续拉、历史回退、自动化重投去重和 Webhook 归档恢复。隔离 Kafka 已验证停机恢复、分叉消息隔离、有效偏移超前时拒绝消费以及从 PostgreSQL 重建。实际客户公网 Webhook 接收、多 broker 切换和跨主机部署仍待实测。 [恢复演练](./recovery-drill.md) |
| 约束与索引的运行时覆盖 | 用调用频率、实际规模和查询计划继续筛选其余外键与反向查询。物理清理入口的锁持有时间纳入对应的数据库验收。 |
| 目标环境部署 | 在目标环境按实际数据量、schema 和角色复核升级窗口与授权。合成数据的持锁和升级时间见下文。 |

## PostgreSQL 运行权限

迁移与应用运行使用各自的数据库角色。授权脚本仅在已迁移的专用 schema 内运行，按角色与对象逐项核对生效权限。运行角色可使用业务表、只读视图和分配序列值。审计和 outbox 以读取、追加为主，项目 outbox 的跨空间受众封存列有单独更新权限。应用代码继续执行按租户、项目和空间的授权检查。 [部署用法](../README.md#postgresql-运行账号) · [角色授权 SQL](../deploy/postgres/provision-runtime.sql)

第 171 号迁移把项目配置、项目定义、项目模板、空间配置、自动化规则、工作项固定流程和租户工作日历这七类版本纳入只读及追加规则。工作日历的归属外键阻止租户物理删除级联清除已发布日历。授权脚本与启动检查从同一个 PostgreSQL 视图读取策略。运行账号的已有更新和删除直授权由脚本收回，仍有生效过权时整笔回滚。对象所有权由迁移账号持有。 [版本权限迁移（原 171_runtime_append_only_policy.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)

以独立普通账号验证了七类发布路径，包括同一流程快照的重复引用和自动化规则从版本 1 发布到版本 2。数据库拒绝直接更新或删除七张表。授权回归覆盖表授权、列授权、`PUBLIC`、仅可切换的角色成员资格、对象所有者变更，以及授权脚本失败回滚和重复执行。 [运行权限回归](../backend/internal/store/runtime_schema_integration_test.go)

隔离 PostgreSQL 17 的默认 `public` 和自定义 schema 均通过验证。预检能识别来自 `PUBLIC`、角色成员资格或已有 grant option 的越权授权。实际 Go API 用普通运行账号创建工作项，并同时提交审计、outbox 和转发记录。SQL 验收覆盖迁移账本、持久表 DDL、清表及更新审计行的拒绝。 [PostgreSQL 角色成员资格](https://www.postgresql.org/docs/17/role-membership.html)

用本机 139 号结构和迁移账本恢复隔离库，以独立普通迁移账号运行实际 `ones migrate`。另一会话持有表锁时，`lock_timeout=1s` 返回 `55P03`。账本仍有 139 条，之前执行的建表也已回滚。单独设置 750 毫秒的迁移时限，同样能让受阻的迁移退出。释放锁后升级到 168，重跑成功且无未验证约束。普通运行账号可以读成员表，无权读取迁移账本、更新审计或在应用 schema 建对象。本机源库只读检查前后均为 139。 [迁移命令](../backend/cmd/ones/main.go) · [PostgreSQL 锁与会话时限](https://www.postgresql.org/docs/17/runtime-config-client.html#RUNTIME-CONFIG-CLIENT-STATEMENT)

迁移 169 增加只读就绪视图。API 和数据库后台进程在监听端口或领取任务前，核对首个有效 schema 中二进制所需的全部迁移名称，并检查当前账号对已安装应用对象的有效权限。失败原因写入结构化进程日志。对象被手工删除等结构漂移由目录审查发现。 [就绪视图（原 169_runtime_schema_readiness.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql) · [存储回归](../backend/internal/store/runtime_schema_integration_test.go) · [PostgreSQL 视图权限](https://www.postgresql.org/docs/17/sql-createview.html)

在 139 号结构的隔离副本中，实际 API 和工序后台进程均拒绝启动。升级后，缺少授权、只授权就绪视图、撤去工作项更新权限或首个 schema 错误时，API 仍拒绝启动。恢复正确 schema 和授权后，普通运行账号的 API 启动并成功读取已认证的租户信息，迁移账本仍对该账号不可读。 [启动检查](../backend/cmd/ones/main.go)

## 有数据量的升级演练

在 PostgreSQL 17.7 的独立库中恢复本机 139 号结构和账本。合成库覆盖两个租户、200 个项目、30 万条工作项、149,800 条关联、33 万条项目成员关系、4 万条任务、2 万条排期日期规则和 300,200 条审计记录。工作项包含归档记录、已有原生 UUID 和待回填的旧 ID。升级前对受测表执行 `ANALYZE` 并读取旧字段摘要，数据库报告大小为 822 MB。

独立迁移账号执行 `ones migrate`，从 139 升到 169 用时 **1.319 秒**。迁移事务可观测期间，按连接标识从 `pg_locks` 获取 54 组数据，样本间隔最大为 22.4 毫秒。下表记录同一事务中首次和末次观察到已授予锁的时间差，是观察到的持锁下界。单次演练期间没有并发业务写流量。 [迁移器](../backend/internal/store/migrate.go) · [PostgreSQL 锁视图](https://www.postgresql.org/docs/17/view-pg-locks.html) · [锁模式](https://www.postgresql.org/docs/17/explicit-locking.html)

| 对象 | 观察到的锁 | 持锁下界 |
|---|---|---:|
| `project_views` | `AccessExclusiveLock` | 1,036.2 毫秒 |
| `records` | `AccessExclusiveLock` | 910.9 毫秒 |
| `project_members` | `ShareRowExclusiveLock` | 1,015.2 毫秒 |
| `audit_events` | `ShareLock` | 659.0 毫秒 |
| `record_plan_template_date_rules` | `ShareLock` | 42.7 毫秒 |

升级后六类存量数据的行数和旧字段摘要一致。200 个项目从各自的创建审计回填创建时间，旧工作项保持原有 ID、UUID 映射与历史值。账本达到 169，重跑通过。应用 schema 中未验证约束数、无效或未就绪索引数均为零。本机数据库仍处于 139。目标环境用其数据量、硬件和并发负载复测部署窗口。 [创建时间回填（原 164_core_entity_timestamps.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)

另在独立 169 号库复跑项目与空间审计、工作项历史、普通关联和跨空间关联的权限回归。两个租户可各自持有文本 ID 相同的项目和关联端点。将本租户普通关联的目标原生 UUID 改为对端租户的值时，复合外键返回 `23503`。 [项目配置审计回归](../backend/internal/store/project_configuration_audit_integration_test.go) · [跨空间关联回归](../backend/internal/store/cross_space_record_links_integration_test.go)

### 存量 ID 与引用回填

在独立重建的同规模合成库升级到 169 后，以每批 5,000 条运行 `backfill-record-ids`。30 万条工作项中补齐 112,400 条原生 UUID，37,400 条沿用可解析的旧 ID，75,000 条旧字符串获得新 UUID。

接着在一条合成记录中设置错误映射，保持待回填工作项 UUID 数为零。`backfill-record-refs` 记录 `record_identity_backfill_blocked` 和一条不一致映射，五类引用的已提交计数均为零，149,800 条待回填关联保持原值。修正这条合成记录后，命令补齐全部普通关联。两条命令重跑均为零更新，旧文本标识、已有业务字段和审计记录通过摘要比对。独立的 PostgreSQL 回归继续覆盖任务、跨空间关联、跨项目排期依赖和日期规则。

只读诊断补充外键目录之外的固定路径，覆盖评论事件、跨空间关联审计、批量生命周期和工时登记回执、单项目及跨项目排期撤销回执、Webhook 重投载荷。诊断按来源输出引用数、无法解析数和格式错误数。旧 ID 在原租户和项目内精确匹配，跨空间关联的两端各用记录的项目。排期活动键保留旧工作项 ID，Webhook 项目以原订阅为准，源 outbox 清理后仍可盘点保留的投递。撤销还会检查当前计划和权限，重投还会检查原事件和订阅授权。

隔离 PostgreSQL 回归验证含冒号和花括号的旧工作项 ID 仍按原值解析，错项目与畸形活动键分别计数。Webhook 投递覆盖错误的端点项目、与订阅不一致的载荷项目以及源事件清理后的保留记录。盘点前后排期回执、撤销结果和保留投递的行版本保持一致。 [排期回归](../backend/internal/store/cross_project_plan_schedule_containment_integration_test.go) · [Webhook 回归](../backend/internal/store/cross_space_event_integration_test.go)

### 配置引用

项目跨项目日期默认规则的 JSON 包含对端项目、根工作项和活动键。只读诊断在记录的租户及对端项目内解析引用。隔离回归覆盖了错项目的诊断结果，以及正确配置在创建工作项时应用默认排期。固定视图和全景视图的成员关系由复合外键约束。 [配置回归](../backend/internal/store/project_cross_project_date_rule_bindings_integration_test.go)

### 原生工作项主键重建范围

从迁移 169 的隔离空库读取 PostgreSQL 目录，沿 `records.id` 及 `records.system_id` 的外键逐层追踪。文本主键链覆盖 32 张表、52 个文本列和 73 条外键。52 个列含 6 个生成列。伴随 UUID 链覆盖 19 张表、32 个 UUID 列和 31 条外键。两条链的统计各自包含起始列，部分外键同时出现在两条链上。

在可回滚的空库事务中单独修改 `records.id` 为 `uuid`，PostgreSQL 因任务的现有文本外键报 `42804`。重建按完整引用链推进，统一数据库列、生成列、依赖约束和应用访问契约。 [主键设计](./technical-design.md#开发期工作项主键重建) · [PostgreSQL 约束目录](https://www.postgresql.org/docs/17/catalog-pg-constraint.html)

在独立的 169 号空库中按目录重建了这条外键链。去掉重复的标识列后，链上为 34 张表、57 个原生 UUID 列，其中 6 个是生成列。逐条比较了规范化后的 64 条外键，列顺序、作用域和更新删除行为均匹配，约束均已验证。合成写入验证了工作项、任务归属、普通关联、排期的节点及任务分支、归档与恢复后的日期投影，并验证数据库拒绝非 UUIDv7 工作项及跨租户、跨项目的关联。

第二轮在隔离后端副本中用真实迁移执行器应用了原生 UUID 迁移候选。候选移除了已被更强约束覆盖的引用和重复索引，重建了权限、候选项、客户事件投影与唤醒函数，并纳入跨空间同步任务的 UUID 端点。审计表保留通用资源标识，从跨空间同步审计行派生 UUID 外键，约束其指向该任务的精确目标。入队仍只需要来源项目的写锁。 [迁移候选（原 170_native_work_item_identity.sql，已并入基线）](../backend/internal/store/migrations/0001_baseline.sql)

隔离空库迁移账本达到 170。命令行 `seed-demo` 创建了 7 条原生 UUIDv7 工作项。8 组 PostgreSQL 集成测试通过，覆盖工作项创建及幂等重试、子任务归属、跨项目外键、分页导出、普通及跨空间关联、跨空间字段与状态同步、节点与目标唤醒、软删除恢复、客户事件，以及 outbox 写入失败触发整笔事务回滚。测试也验证了审计记录引用错误的目标 UUID 时被外键拒绝。 [工作项集成测试](../backend/internal/store/native_record_integration_test.go) · [同步审计外键集成测试](../backend/internal/store/cross_space_sync_execution_integration_test.go)

第三轮将节点指派、排期和日期规则、交付物、自动化、工时、评论、视图统计与权限审计接入同一 UUID。Go 直接绑定 `uuid` 和 `uuid[]`，仅在审计、事件和历史 JSON 边界解析或序列化字符串。候选拒绝在活动定位、节点与子任务输入、记录游标等原生引用位置使用业务编号。 [排期活动解析](../backend/internal/store/record_plan_activity_dependencies.go) · [批量节点操作](../backend/internal/store/record_batch_node_action.go)

该轮在隔离副本移除 `record_identity_preflight*.go`、`record_system_id_backfill*.go` 和 `record_system_ref_backfill*.go`，以及对应的三个旧 CLI 命令。保留撤销重试、Webhook 持久化和端点权限测试，直接断言记录 UUID 与项目作用域。 [候选命令行](../backend/cmd/ones/main.go) · [撤销回执回归](../backend/internal/store/record_plan_schedule_undo_integration_test.go)

最终副本通过 28 组定向 PostgreSQL 测试及运行身份就绪回归，另通过 `go test -mod=readonly -p 1 ./... -count=1` 的非数据库套件。真实命令连续两次执行迁移和样例初始化均成功。隔离库账本为 170，样例有 7 条工作项且全为 UUIDv7，目录中的工作项影子标识列为零。验证副本与候选源码逐文件校验和一致。

最终版从独立 PostgreSQL 实例运行 547 项 Store 测试，全部通过且未跳过。实例扩大锁表容量，以并行执行各测试自身的建库迁移。保留历史迁移测试的 001–169 定义，现代业务测试使用原生 UUID。并发迁移测试持有一个未提交的项目写事务，确认 170 等待写入，且在项目提交后拒绝应用并保留原账本。 [并发迁移回归](../backend/internal/store/native_record_integration_test.go) · [PostgreSQL 锁管理](https://www.postgresql.org/docs/17/runtime-config-locks.html)

真实 HTTP 端到端测试通过，覆盖成员创建与幂等重试、工作项和子任务路径、应用令牌、关联、回收恢复、客户订阅与服务返回的 OpenAPI。错误版本、大小写或业务编号会在任务与工作项 ID 路径返回 400。普通关联事件使用独立关系资源 ID，其两个工作项端点从载荷取得。 [HTTP 验收](../backend/internal/api/native_work_item_http_integration_test.go) · [OpenAPI](../backend/api/openapi.yaml)

复跑真实 HTTP 删除时，服务生成的请求 ID、结构化访问日志与持久审计行匹配。访问日志记录租户、项目、成员、工作项和响应状态，保留路由模板。用审计事件 ID 追踪到 outbox 和客户订阅。客户事件仅公开契约允许的工作项数据，访问日志校验路由原文、查询参数、凭据与任务标题均未出现。 [删除关联回归](../backend/internal/api/native_work_item_http_integration_test.go)

170 已纳入主工程。本机 `ones_dev` 连续两次运行迁移和本地初始化均成功。`records.id` 为原生 `uuid`，初始化后的项目和工作项均为零。主工程二进制成功连接该库，健康检查通过，项目列表为空，服务返回的 OpenAPI 与源文件逐字节一致。旧 `ones` 库保留原项目和迁移 139。 [本地启动](../README.md#本地启动)

## 全表目录

下表列出第 174 号迁移下全部 142 张表，按用途归类。外键与索引列为数量。日期和时间列包含相应 PostgreSQL 类型的全部字段。最后一列表示本机 `ones_dev` 与同版本隔离重建库的目录结构是否一致。横线表示没有单独的日期或时间列，关联表和投影的生命周期随其写入用途核对。

应用视图为 `space_effective_members`、`tenant_permission_group_effective_members`、`tenant_planning_team_effective_members`、`runtime_schema_status` 和 `runtime_table_write_policy`。脚本也导出各视图定义。

从仓库根目录复查本机结构。

```powershell
Get-Content -Raw scripts/audit-postgres-schema.sql | docker compose exec -T postgres psql -X -U ones -d ones
```

### 身份、租户和应用

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `application_access_tokens` | digest | 1 / 2 | expires_at | 一致 |
| `application_installations` | tenant_id, id | 2 / 5 | created_at, revoked_at | 一致 |
| `application_project_grants` | tenant_id, installation_id, project_id | 2 / 3 | — | 一致 |
| `applications` | id | 1 / 2 | created_at | 一致 |
| `local_bootstrap_identity` | singleton | 1 / 1 | — | 一致 |
| `member_login_attempts` | state_digest | 1 / 2 | expires_at | 一致 |
| `member_oidc_identities` | issuer, subject | 1 / 1 | created_at | 一致 |
| `member_sessions` | digest | 2 / 4 | created_at, expires_at, revoked_at | 一致 |
| `tenant_admins` | tenant_id, member_id | 1 / 1 | granted_at | 一致 |
| `tenant_members` | tenant_id, id | 2 / 2 | disabled_at, created_at, updated_at | 一致 |
| `tenants` | id | 0 / 2 | created_at, updated_at | 一致 |
| `users` | id | 0 / 1 | created_at, updated_at, last_login_at | 一致 |

### 目录、用户组和空间成员资格

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `space_access_policies` | tenant_id, space_id | 1 / 1 | — | 一致 |
| `space_access_policy_approvers` | tenant_id, space_id, member_id | 2 / 1 | — | 一致 |
| `space_access_request_recipients` | tenant_id, space_id, request_id, member_id | 2 / 1 | — | 一致 |
| `space_access_requests` | tenant_id, space_id, id | 4 / 8 | created_at, decided_at | 一致 |
| `space_business_line_directories` | tenant_id, space_id | 1 / 1 | — | 一致 |
| `space_business_line_node_grant_revisions` | tenant_id, space_id, business_line_id | 1 / 1 | — | 一致 |
| `space_business_line_node_grants` | tenant_id, space_id, business_line_id, member_id | 2 / 1 | — | 一致 |
| `space_business_lines` | tenant_id, space_id, id | 2 / 1 | created_at, updated_at | 一致 |
| `space_department_grant_revisions` | tenant_id, space_id | 1 / 1 | — | 一致 |
| `space_department_grants` | tenant_id, space_id, department_id, role | 2 / 2 | — | 一致 |
| `space_members` | tenant_id, space_id, member_id | 2 / 2 | — | 一致 |
| `tenant_department_ancestors` | tenant_id, ancestor_id, descendant_id | 2 / 2 | — | 一致 |
| `tenant_department_members` | tenant_id, department_id, member_id | 2 / 2 | — | 一致 |
| `tenant_departments` | tenant_id, id | 2 / 4 | created_at, updated_at | 一致 |
| `tenant_member_reporting_lines` | tenant_id, member_id | 3 / 2 | — | 一致 |
| `tenant_organization_directories` | tenant_id | 1 / 1 | — | 一致 |
| `tenant_organization_directory_events` | tenant_id, revision | 2 / 1 | occurred_at | 一致 |
| `tenant_permission_group_departments` | tenant_id, group_id, department_id | 2 / 2 | — | 一致 |
| `tenant_permission_group_events` | tenant_id, group_id, revision | 2 / 1 | occurred_at | 一致 |
| `tenant_permission_group_members` | tenant_id, group_id, member_id | 2 / 2 | — | 一致 |
| `tenant_permission_groups` | tenant_id, id | 2 / 3 | created_at, updated_at | 一致 |
| `tenant_planning_team_departments` | tenant_id, team_id, department_id | 2 / 2 | — | 一致 |
| `tenant_planning_team_events` | tenant_id, team_id, revision | 2 / 1 | occurred_at | 一致 |
| `tenant_planning_team_members` | tenant_id, team_id, member_id | 2 / 1 | — | 一致 |
| `tenant_planning_team_spaces` | tenant_id, team_id, space_id | 2 / 2 | — | 一致 |
| `tenant_planning_teams` | tenant_id, id | 1 / 1 | created_at, updated_at | 一致 |
| `tenant_work_calendar_revisions` | tenant_id, revision | 2 / 1 | published_at | 一致 |

### 项目空间、发布版本和配置

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `entity_types` | tenant_id, project_id, id | 1 / 2 | — | 一致 |
| `field_defs` | tenant_id, project_id, type_id, id | 1 / 2 | — | 一致 |
| `field_options` | tenant_id, project_id, type_id, field_id, id | 1 / 1 | — | 一致 |
| `module_defs` | tenant_id, project_id, id | 2 / 2 | — | 一致 |
| `project_config_revisions` | tenant_id, project_id, revision | 5 / 4 | published_at | 一致 |
| `project_cross_project_date_rule_bindings` | tenant_id, project_id | 1 / 1 | — | 一致 |
| `project_cross_space_field_binding_revisions` | tenant_id, project_id | 1 / 1 | — | 一致 |
| `project_cross_space_field_bindings` | tenant_id, project_id, type_id, field_id | 2 / 2 | — | 一致 |
| `project_definition_drafts` | tenant_id, project_id | 2 / 1 | — | 一致 |
| `project_definition_releases` | tenant_id, project_id, revision | 2 / 2 | published_at | 一致 |
| `project_members` | tenant_id, project_id, member_id | 2 / 2 | — | 一致 |
| `project_permission_group_mappings` | tenant_id, project_id, source_group_id | 2 / 2 | — | 一致 |
| `project_record_flows` | tenant_id, project_id, config_revision, type_id, flow_key | 1 / 1 | — | 一致 |
| `project_record_number_series` | tenant_id, project_id, id | 1 / 2 | — | 一致 |
| `project_role_default_binding_members` | tenant_id, project_id, binding_key, member_id | 2 / 2 | — | 一致 |
| `project_role_default_binding_revisions` | tenant_id, project_id | 1 / 1 | — | 一致 |
| `project_template_drafts` | tenant_id, template_id | 5 / 1 | updated_at | 一致 |
| `project_template_revisions` | tenant_id, template_id, revision | 4 / 4 | published_at | 一致 |
| `project_template_upgrade_state` | tenant_id, project_id | 6 / 1 | — | 一致 |
| `project_templates` | tenant_id, id | 5 / 3 | created_at, updated_at | 一致 |
| `projects` | tenant_id, id | 4 / 5 | created_at, updated_at | 一致 |
| `relation_defs` | tenant_id, project_id, id | 3 / 2 | — | 一致 |
| `space_config_copies` | tenant_id, target_space_id | 3 / 2 | created_at | 一致 |
| `space_config_drafts` | tenant_id, space_id | 1 / 1 | — | 一致 |
| `space_config_releases` | tenant_id, space_id, revision | 1 / 2 | published_at | 一致 |
| `space_template_copies` | tenant_id, target_space_id | 4 / 2 | created_at | 一致 |
| `space_template_sync_claims` | tenant_id, target_space_id, kind, target_item_id | 1 / 2 | — | 一致 |
| `space_template_sync_links` | tenant_id, id | 6 / 4 | created_at, detached_at | 一致 |
| `spaces` | tenant_id, id | 1 / 1 | created_at, updated_at | 一致 |

### 视图、指标和访问绑定

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `panorama_metric_charts` | tenant_id, view_id, id | 2 / 3 | deleted_at, created_at, updated_at | 一致 |
| `panorama_view_group_grants` | tenant_id, view_id, group_id | 2 / 2 | — | 一致 |
| `panorama_view_member_grants` | tenant_id, view_id, member_id | 2 / 2 | — | 一致 |
| `panorama_view_records` | tenant_id, view_id, project_id, record_id | 2 / 2 | — | 一致 |
| `panorama_views` | tenant_id, id | 3 / 4 | deleted_at, created_at, updated_at | 一致 |
| `panorama_workload_view_pins` | tenant_id, member_id, view_id | 2 / 2 | pinned_at | 一致 |
| `project_view_group_grants` | tenant_id, project_id, view_id, group_id | 2 / 2 | — | 一致 |
| `project_view_member_grants` | tenant_id, project_id, view_id, member_id | 2 / 2 | — | 一致 |
| `project_view_records` | tenant_id, project_id, view_id, record_id | 2 / 2 | — | 一致 |
| `project_views` | tenant_id, project_id, id | 3 / 4 | deleted_at, created_at, updated_at | 一致 |

### 工作项、任务和计划

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `project_attachments` | tenant_id, project_id, id | 4 / 2 | uploaded_at, expires_at | 一致 |
| `record_assignees` | tenant_id, project_id, record_id, member_id | 2 / 3 | — | 一致 |
| `record_comments` | id | 3 / 2 | created_at, updated_at, deleted_at | 一致 |
| `record_links` | tenant_id, project_id, relation_id, source_id, target_id | 3 / 4 | — | 一致 |
| `record_node_assignees` | tenant_id, project_id, record_id, flow_config_revision, flow_key, node_id, member_id | 3 / 3 | — | 一致 |
| `record_node_attempts` | tenant_id, project_id, record_id, node_id, attempt | 1 / 5 | dwell_opened_at | 一致 |
| `record_node_personal_plan_revisions` | tenant_id, project_id, record_id, flow_config_revision, flow_key, workflow_epoch, node_id, revision | 3 / 2 | start_date, due_date, created_at | 一致 |
| `record_node_task_bindings` | tenant_id, project_id, task_id | 4 / 2 | — | 一致 |
| `record_plan_activity_dependencies` | tenant_id, project_id, target_record_id, target_node_id, predecessor_record_id, predecessor_node_id | 5 / 3 | — | 一致 |
| `record_plan_activity_durations` | tenant_id, project_id, record_id, node_id, flow_config_revision, flow_key, workflow_epoch | 1 / 1 | — | 一致 |
| `record_plan_drafts` | tenant_id, project_id, record_id | 1 / 1 | — | 一致 |
| `record_plan_generated_deliverables` | tenant_id, project_id, source_id, source_workflow_epoch, source_node_id, binding_id | 3 / 2 | created_at | 一致 |
| `record_plan_revisions` | tenant_id, project_id, record_id, revision | 1 / 1 | — | 一致 |
| `record_plan_schedule_applications` | tenant_id, project_id, record_id, id | 1 / 1 | created_at, undone_at | 一致 |
| `record_plan_template_date_rules` | tenant_id, project_id, parent_id, template_id, source_id, source_node_id, source_date, target_id, target_node_id, target_date | 4 / 3 | — | 一致 |
| `record_role_assignments` | tenant_id, project_id, record_id, role_id, member_id | 2 / 3 | — | 一致 |
| `record_workflow_migrations` | tenant_id, project_id, record_id, id | 6 / 2 | occurred_at | 一致 |
| `records` | tenant_id, project_id, id | 8 / 12 | created_at, archived_at, planned_start_date, planned_due_date, status_entered_at, deleted_at, updated_at | 一致 |
| `task_dependencies` | tenant_id, project_id, task_id, predecessor_id | 2 / 2 | — | 一致 |
| `task_template_applications` | tenant_id, project_id, parent_id, template_id | 2 / 2 | — | 一致 |
| `tasks` | tenant_id, project_id, id | 2 / 3 | — | 一致 |
| `work_time_entries` | tenant_id, id | 3 / 5 | work_date, created_at, updated_at, voided_at | 一致 |

### 跨项目计划和跨空间联动

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `cross_project_node_start_jobs` | id | 1 / 3 | ready_at | 一致 |
| `cross_project_plan_date_rules` | tenant_id, id | 6 / 5 | — | 一致 |
| `cross_project_plan_dependencies` | tenant_id, id | 6 / 7 | — | 一致 |
| `cross_project_plan_schedule_applications` | tenant_id, id | 1 / 1 | created_at, undone_at | 一致 |
| `cross_space_flow_directions` | tenant_id, relation_id, direction | 1 / 1 | — | 一致 |
| `cross_space_node_sync_directions` | tenant_id, relation_id, direction | 1 / 1 | — | 一致 |
| `cross_space_record_links` | tenant_id, id | 5 / 5 | — | 一致 |
| `cross_space_relations` | tenant_id, id | 8 / 7 | — | 一致 |
| `cross_space_sync_directions` | tenant_id, relation_id, direction | 1 / 1 | — | 一致 |
| `cross_space_sync_jobs` | tenant_id, id | 3 / 7 | next_attempt_at, created_at, updated_at, finished_at | 一致 |

### 自动化和通知

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `automation_collection_batches` | tenant_id, project_id, id | 2 / 6 | occurrence_date, scheduled_for, started_at, finished_at | 一致 |
| `automation_deadline_occurrences` | tenant_id, project_id, rule_id, rule_revision, record_id, source_date, node_id, node_attempt | 2 / 1 | source_date, created_at | 一致 |
| `automation_deadline_series` | tenant_id, project_id, rule_id, generation, record_id, node_id, node_attempt, source_date | 2 / 2 | source_date, next_local_date, created_at | 一致 |
| `automation_dwell_occurrences` | tenant_id, project_id, rule_id, rule_revision, record_id, node_id, entry_revision | 2 / 1 | created_at | 一致 |
| `automation_record_date_values` | tenant_id, project_id, record_id, field_id | 1 / 2 | value_date | 一致 |
| `automation_record_node_dates` | tenant_id, project_id, record_id, node_id | 2 / 3 | start_date, due_date | 一致 |
| `automation_rule_progress` | tenant_id, project_id, rule_id, rule_revision | 1 / 1 | — | 一致 |
| `automation_rule_revisions` | tenant_id, project_id, rule_id, revision | 5 / 2 | created_at, recurrence_started_at, recurrence_active_since, collection_active_since | 一致 |
| `automation_rules` | tenant_id, project_id, id | 2 / 1 | — | 一致 |
| `automation_runs` | tenant_id, project_id, id | 5 / 4 | processed_at, scheduled_for, source_entered_at, occurrence_date | 一致 |
| `automation_template_activations` | tenant_id, project_id, preset_id | 2 / 2 | — | 一致 |
| `member_automation_notifications` | tenant_id, notification_id | 2 / 2 | — | 一致 |
| `member_notifications` | tenant_id, id | 1 / 4 | created_at, read_at | 一致 |
| `member_space_access_notifications` | tenant_id, notification_id | 3 / 2 | — | 一致 |

### 审计、事件、幂等和迁移账本

| 表 | 主键列 | 外键 / 索引 | 日期和时间列 | 本地结构 |
|---|---|---:|---|---|
| `application_management_audit` | position | 5 / 1 | occurred_at | 一致 |
| `audit_events` | id | 6 / 16 | occurred_at | 一致 |
| `cross_space_event_authorizations` | event_id, installation_id | 1 / 1 | — | 一致 |
| `event_outbox` | position | 1 / 4 | occurred_at | 一致 |
| `event_projection_counts` | consumer, tenant_id, scope_kind, scope_id, event_type | 0 / 1 | — | 一致 |
| `event_projection_inbox` | consumer, tenant_id, scope_kind, event_id | 0 / 2 | occurred_at, processed_at | 一致 |
| `event_projection_partition_offsets` | consumer, cluster_id, topic_id, group_id, partition | 0 / 1 | updated_at | 一致 |
| `event_projection_quarantine` | consumer, stream, cluster_id, topic_id, partition, offset_id | 0 / 1 | quarantined_at | 一致 |
| `event_relay_queue` | tenant_id, scope_kind, scope_id, stream_sequence | 1 / 4 | occurred_at, available_at, published_at, blocked_at | 一致 |
| `event_relay_streams` | tenant_id, scope_kind, scope_id | 0 / 1 | — | 一致 |
| `event_subscriptions` | tenant_id, id | 2 / 3 | created_at, activated_at, revoked_at | 一致 |
| `event_webhook_deliveries` | tenant_id, subscription_id, id | 1 / 4 | occurred_at, created_at, deadline_at, next_attempt_at, last_attempt_at, lease_expires_at, finished_at | 一致 |
| `event_webhook_dispatch_progress` | tenant_id, subscription_id | 1 / 1 | scanned_at | 一致 |
| `idempotency_keys` | 无主键，使用两条部分唯一索引 | 3 / 2 | created_at | 一致 |
| `project_creation_idempotency` | tenant_id, member_id, key | 2 / 2 | created_at | 一致 |
| `schema_migrations` | name | 0 / 1 | applied_at | 一致 |
| `space_config_audit_events` | id | 4 / 6 | occurred_at | 一致 |
| `space_config_outbox` | position | 1 / 3 | occurred_at | 一致 |
