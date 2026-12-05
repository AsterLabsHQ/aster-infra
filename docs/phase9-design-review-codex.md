# 阶段九方案评审（Codex CLI，2026-12-02，只读）

评审对象：`architecture-review.md` 第三、四节和 4.1 节。Claude 已核对第一节列出的源码事实。采纳情况见 `architecture-review.md` 第七节。会话 ID `01a23551-97d1-7da2-8c2f-be084f966db6`，可以续接讨论。

## 一、总体判断

**同意采用模块化单体，建议退回修改阶段九的实施路线。** 保留一个 PostgreSQL 库、一份基线、一个核心程序和多个进程角色，符合当前的事务与授权要求。草案需要改的主要是三处：**按业务命令划写边界，按受众划读边界，在降低项目锁之前先解决事件游标的提交顺序。**

有三个足以改变排期的源码事实：

1. **通用的 `ValidateTransition → AfterTransition` 无法表达现有流转。** 末节点可能正是整项完成的前置条件。代码必须先写候选节点台账，再检查整项门禁，最后才发事件。自动完成还有局部回滚语义。只测试参与者的注册顺序，证明不了这些行为。[节点流转](../backend/internal/store/record_node_runtime.go#L748) · [自动完成保存点](../backend/internal/store/record_node_deliverable_completion.go#L137)
2. **SQ-6 同时是事件正确性改造。** 当前生产者依赖项目锁使同项目的 `event_outbox.position` 可以充当消费水位。只把锁改为共享，两个事务就可能先后取号、反序提交，Webhook 或拉取订阅读到大号并推进后，永久跳过晚提交的小号。这个反例在零死锁、最终积压为零时也可能成立。[生产者的顺序约定](../backend/internal/store/events.go#L158) · [Webhook 水位](../backend/internal/store/webhook_delivery_enqueue.go#L84) · [拉取订阅](../backend/internal/store/event_subscription_feed.go#L173)
3. **草案的开工基线过时。** 它写于 `8aa0b4f`，本次读取的 `backend` HEAD 为 `6dbe5e3`。搜索已有多条同步写路径，八 A 已在独立工作树建立授权登记和契约测试，导入也已有事务内创建管线。另有一处排期差异：本轮背景提到六、八 A，架构文档和总计划都把**阶段十树形视图与排期**列为已确认前置。按现有书面决定，应在三者合并后重新测绘。[阶段九排期](../docs/architecture-review.md#L145) · [总计划](../docs/next-phase-plan.md#L23) · [导入调用点](../backend/internal/store/record_import_execution.go#L945)

以下结论来自只读源码和文档核查。本次没有改文件，也没有运行编译、测试或压测。并发反例是对**拟议改造**的推演，文中的性能数字是阶段四的历史结果。

## 二、逐题意见

### 1. 模块划分：修改。保留单体，重画依赖方向

| 草案边界 | 源码中的反例 | 建议边界 |
|---|---|---|
| `definition → workitem` 单向，按文件归表 | 定义发布的 `persistDefinitionRecordFlows` 和创建记录的 `pinRecordFlow` 都写 `project_record_flows`。[发布](../backend/internal/store/record_flow_version.go#L37) · [创建](../backend/internal/store/record_flow.go#L111) | 定义模块拥有不可变流程版本和固定版本的操作，工作项保存所选版本及运行状态。搬迁时逐项验证默认流程、显式选择、旧版本固定和流程升级。 |
| `workitem` 在下，`plan/review` 在上，允许 `review → plan` | 节点完成读跨空间前置、交付物、评审问题、工时。反方向上，交付物和问题创建子工作项，评审裁剪还直接更新交付物绑定并删除子项。[完成门禁](../backend/internal/store/record_node_runtime.go#L332) · [评审裁剪](../backend/internal/store/record_review_element_actions.go#L211) | 在这些包之上放具体的应用用例，如“完成节点”“发起评审问题”“裁剪要素”。用例持有事务，显式调用各所有者的窄操作。`cmd/ones` 负责组装，业务顺序写在用例里。 |
| `crossspace`、`automation` 是单向扩展 | 工作项发事件时会建立跨空间任务；跨空间和自动化执行时又调用 `updateRecordInTransaction`。跨空间消费还有项目、空间、任务、关系的既定锁序。[入队](../backend/internal/store/events.go#L174) · [消费](../backend/internal/store/cross_space_sync_queue.go#L197) · [自动化写回](../backend/internal/store/automation_status_transition.go#L59) | 源命令原子记录变化和必须建立的待办。执行器在自己的事务中重新取得授权，调用同一工作项命令，原子记录结果。命令接收明确的因果来源，避免写回再次触发自身。 |
| `metrics`、`views` 是可优先搬走的叶子 | `readSavedMetricChartData` 按全景、项目视图、看板、详情分派；反过来，项目视图和全景都使用公共度量查询计划。[图表分派](../backend/internal/store/metric_chart_data.go#L18) · [项目视图度量](../backend/internal/store/project_view_metrics.go#L100) | 视图、看板和全景各管配置、版本、发布与 ACL。按用例组织记录查询、报表计算和搜索，允许这些只读查询直接组合登记过的多表事实。 |
| 身份、角色、授权、审计、日历一并进入 `kernel` | 权限组使用报告会解析 `ProjectDefinition`、草稿和模板。租户工作日历也有修改、预览和排期计算。整体下沉会让内核反向依赖业务模型。[权限组引用报告](../backend/internal/store/permission_group_usage_references.go#L23) · [租户日历](../backend/internal/store/tenant_work_calendar.go#L139) | 集中授权语义和事件协议。组织成员、授权事实的管理、配置治理、工作日历各有写入所有者；权限影响报告放查询侧。审计统一写入和归因，读取继续执行对应的披露规则。 |

**独立服务可以保留两个明确结论。** IM 网关适合独立承接厂商验签、限流和重试；现有 Kafka 信封只有事件元数据，没有可直接发群的授权正文。核心应按渠道和受众生成待发内容，成员回调依阶段八 B 的委托契约推进。搜索目前继续用 PostgreSQL，并保留同步索引契约。附件对象存储、公共任务框架分别立项，不能用“拆包前后行为相同”验收。[Kafka 信封](../backend/internal/eventbus/event.go#L61) · [八 A/B 边界](../docs/plan-codex-authorization.md#L57)

### 2. 聚合与锁：同意工作项作运行时聚合根，修改“一项一锁覆盖全部写入”

| 对象 | 建议的聚合与一致性边界 |
|---|---|
| 工作项、状态流、节点流 | `records` 是单个运行实例的根。状态流的当前状态、固定流程引用、节点流当前轮次及 `record_node_attempts` 的变更，须与 `records.revision` 的比较更新同事务。流程**定义**由定义模块发布。节点轮次同时是独立的授权资源，授权资源与聚合根可以不同。[运行时持久化](../backend/internal/store/record_node_runtime.go#L748) · [阶段八资源约定](../docs/plan-codex-authorization.md#L46) |
| 计划表 | 展示的计划树是跨记录读模型。共享草稿 `record_plan_drafts` 有自己的版本。发布是跨聚合命令，须锁后重算 `previewHash`，应用多项排期、更新计划修订、清草稿、按需建基线并发事件，整笔提交。跨项目排期也要保留原有原子范围。[草稿发布](../backend/internal/store/record_plan_draft.go#L224) · [跨项目排期](../backend/internal/store/cross_project_plan_schedule.go#L139) |
| 交付物 | 交付物本身是可独立流转的工作项。`record_plan_generated_deliverables` 表达来源、绑定、两端流程代际、结论节点和裁剪状态，建议归计划交付物模块。创建子项、校验普通创建权限、写绑定、完成初始关联必须同事务。评审通过该模块操作绑定。[生成交付物](../backend/internal/store/record_plan_deliverable_generation.go#L94) |
| 评审 | 评审围绕来源工作项的节点轮次组织。评审问题自身也是工作项，`record_review_issues` 保存问题与来源、轮次、门禁的绑定。发起问题须原子创建子项、绑定、关联并推进来源版本。完成节点与新增阻断问题必须争用同一个门禁锁点。自动完成受阻时，应保留已写入的触发事实，只回滚候选完成。[发起问题](../backend/internal/store/record_review_issues.go#L117) · [候选完成的局部回滚](../backend/internal/store/record_node_deliverable_completion.go#L137) |

**SQ-6 要按命令制定锁表。** 当前成员写路径实际是 `FOR UPDATE OF p, m`，等待后还用新语句复核活跃状态。建议普通更新以项目共享锁稳定配置与生命周期，锁定相关授权事实、工作项根并保留版本比较；配置发布、归档、删除仍与相应写入互斥。成员、安装 grant、权限组和间接撤权均要有各自的锁与复核路径。若只降 `p` 而同一成员仍在 `m` 上互斥，热点也可能转移。[当前项目与成员锁](../backend/internal/store/store.go#L45) · [写时复核](../backend/internal/store/record_access.go#L188) · [八 A 锁契约](../docs/plan-codex-authorization.md#L31)

至少有三个例外要单列。创建时没有现成的 `records` 行，幂等键竞争与 `project_record_number_series` 取号要分别保证。多项命令按稳定的租户、项目、记录顺序取锁，锁后重验候选集合。图判环还涉及尚不存在的边，当前代码已有租户级 advisory lock 保护加边；按记录 ID 排序不能替代这把锁的作用。类似地，项目附件的 `SUM(size_bytes)` 配额检查也不能直接套普通记录共享锁。[创建与幂等](../backend/internal/store/records.go#L134) · [取号](../backend/internal/store/record_numbering.go#L35) · [依赖图锁](../backend/internal/store/record_plan_activity_dependencies.go#L372) · [附件配额](../backend/internal/store/record_attachment_store.go#L40)

### 3. 事件底座：同意集中协议，反对把现有发件函数整体下沉

`appendEventWithChanges` 目前既生成客户快照、写 `audit_events` 和 `event_outbox`，又创建关注、提及、评审通知，捕获跨空间双方授权，并按事件类型安排同步。空间还有 `space_audit_events`、`space_event_outbox`。自动化直接轮询 PostgreSQL，Kafka 投影则会核对数据库中的权威历史。把这个函数搬进 kernel，会把通知、跨空间和评审一并带进去。[项目事件](../backend/internal/store/events.go#L131) · [空间事件](../backend/internal/store/space_audit.go#L235) · [Kafka 投影](../backend/internal/store/event_projection.go#L34)

建议统一以下四个契约：

- **事件目录。** 每个类型登记所有者、版本、作用域、资源及修订、因果标识、载荷定义、可订阅受众、投影器与消费者。区分私有审计详情、已提交事件元数据、可对外正文。`internal/eventbus` 保留传输信封，`internal/kafkaevents` 和 `internal/webhook` 保留传输实现。领域声明事实，目录统一校验并生成文档。
- **事务发件。** 业务写入、审计、对外披露所需的发生时快照、必须产生的事件或待办同事务提交。先保留项目与空间两种作用域及其存储，统一追加协议即可。消费者按“消费者身份＋事件 ID”或等价业务唯一键去重，效果与回执原子提交；外部网络按可重复投递设计。
- **订阅与披露。** 发生时快照限制历史消息所能披露的上限，投递时再按当前权限收窄。个人通知按收件成员，渠道按获准发布范围与公共受众，客户事件按订阅安装，跨空间须核两端及授权代际。Webhook 每次发送、重试、重放前重验正文，网络发送放行是撤权的最后边界。现有 `customerOutboxSnapshotSQL` 对部分事件保留原始 `payload` 兜底；应在合并基线上核对所有可外发生产者，补齐快照后直接删除该旧数据分支。[订阅快照](../backend/internal/store/event_subscription_feed.go#L26) · [跨空间客户事件](../backend/internal/store/migrations/0001_baseline.sql#L1215) · [Webhook 复核](../backend/internal/store/webhook_delivery_worker.go#L98) · [渠道复核](../backend/internal/store/notification_channel_delivery.go#L225)
- **顺序。** 在放松项目锁前，让拉取订阅、Webhook 入队、规则启用起点及自动化进度使用可证明的提交顺序。首选验证现有按作用域分配的 `stream_sequence` 是否能覆盖这些路径，并把串行段压到事务尾；个别消费者也可使用持久待办逐项认领。不能用“等缺号补齐”修复：回滚会产生空号，定时自动化本身也取用同一序列。`RunNextAutomation` 当前仍排他锁项目，因此既要重新验证正确性，也要测它会阻塞多少前台写入。[流序号分配](../backend/internal/store/migrations/0001_baseline.sql#L406) · [规则起点](../backend/internal/store/automation_configuration.go#L242) · [自动化认领](../backend/internal/store/automation_worker.go#L95) · [定时任务取号](../backend/internal/store/automation_worker.go#L190)

**钩子与事件的分界，看失败时应当回滚什么。** 会使原命令非法的检查、返回成功时必须存在的绑定或索引、需要看到未提交候选状态的计算，写成显式事务步骤。可以延迟、具备重试与幂等语义的动作，通过持久事件或待办执行。例如 `@提及` 含无资格收件人时，现行代码会拒绝整条评论；发送可以延迟，资格检查必须留在评论事务。自动化写回可以晚于源事件，但写回效果、运行回执和消费进度仍须在消费事务内协调。[提及校验](../backend/internal/store/comment_mention_notifications.go#L11) · [自动化执行](../backend/internal/store/automation_worker.go#L126)

### 4. 跨模块读：反对普遍导出裸 SQL 片段，同意少量受控授权谓词

建议允许**专门的只读查询包**直接读登记过的事实表，由它拥有完整查询、连接顺序、参数绑定、执行计划和索引需求。授权模块提供结构化的资源、主体或受众、生命周期、受控别名及参数绑定；写模块公开必要的事实契约。普通数据库视图适合稳定且与读者无关的事实。物化视图、索引表适合昂贵的候选计算，最终行、字段、片段、聚合和分页仍应在同一读快照内完成授权过滤。

搜索是合适的验收样本。`global_search_records.go` 同时检查记录、字段、评论、固定流程；`global_search.go` 随后去重、打分、计数、分页并取片段。先 `LIMIT` 再删不可见项会改变排名和游标。即使重查了当前行权，异步索引里的旧文字仍可能出现在摘要里。因此本轮保留创建、更新、评论、节点变更、回收等路径的同步刷新。全景按来源项目批量解算权限；度量历史快照还需验证当前可披露的记录、字段、节点和当时固定的流程版本。[搜索候选](../backend/internal/store/global_search_records.go#L27) · [搜索排名与正文](../backend/internal/store/global_search.go#L333) · [评论索引写入](../backend/internal/store/record_comment_writes.go#L61) · [历史快照证明](../backend/internal/store/metric_snapshot_public_proof.go#L183)

验收应包含“双世界”对照：只改变读者无权看到的数据，比较行、字段、错误、排序、总数、选项、摘要和**全部续页**。另保留详情 SQL 往返数、全景多来源和 SQ-1 至 SQ-5 的实际执行计划与 p95。按行或按字段回调 `Can` 的实现，即使结果集正确，也可能使热点读路径退化。[阶段八不干扰测试契约](../docs/plan-codex-authorization.md#L92) · [读性能基线](../docs/perf/slow-queries.md#L41)

### 5. 搬迁：反对“先搬整个 kernel，再搬外围，最后一次性拆 API”

Go 的方法必须定义在接收者所属包。把若干文件改成 `package plan`，既不能继续给 `*store.Store` 定义方法，也会失去未导出的 `recordAccess`、`scanner` 和夹具。当前 `Store` 还持有通知渠道配置；`internal/bench` 直接构造 `*store.Store` 并注册 API，草案“bench 不受影响”的判断不成立。[Store 和共享辅助函数](../backend/internal/store/store.go#L11) · [API 大接口](../backend/internal/api/server.go#L16) · [基准组装](../backend/internal/bench/read_bench.go#L177)

建议每次搬**一个能从真实入口验收的用例**：

1. 先找该用例的强连通调用组，并列出 DTO、未导出方法、SQL、触发器、测试和所有调用者。纯扫描与事务辅助可放小型技术包；带主体、权限缓存、锁状态的 `recordAccess` 留在授权或用例边界。单模块 helper 随模块走，跨域需求用窄接口表达。
2. 新模块定义自己的服务和输入输出。事务只由顶层用例开启、提交和重试；需要看到同一未提交状态的操作显式接收同一个 `*sql.Tx`。保存点、隔离级别和锁后复核保留原语义。尤其要覆盖阶段六批次持锁、逐行保存点、事务内调用创建管线的路径。[导入执行](../backend/internal/store/record_import_execution.go#L696)
3. 同一提交切换 API 小接口、CLI、worker、bench 和测试调用者，删除原 receiver 方法。尚未搬迁的业务可以继续在 `store` 中实施；已经搬出的业务只保留一个实现。跨域黑盒场景放组装层测试，模块白盒测试随实现移动，共用数据库夹具只依赖公开入口或数据库初始化包，避免测试反向导入业务。
4. 依赖规则从第一个切片开始生效。表归属登记须覆盖 SQL 函数、触发器、级联、动态 SQL、初始化与重建路径。基线里，写 `records`、`record_node_attempts`、`record_plan_revisions` 已能触发跨项目任务或自动化日期维护。可用 SQL 解析和数据库目录核对登记，对动态路径补集成验证；字符串扫描只能作为提示。[数据库触发器](../backend/internal/store/migrations/0001_baseline.sql#L4955)

### 6. 阶段八衔接：接收八 A 的实际交付，删除草案第 2.5 步的重复设计

保留 `internal/authz` 作为逻辑上的共享授权内核。`backend-authz` 已有权限点、HTTP 凭据类型、进程入口；`authorizationHTTPBindings` 同时绑定声明和真实中间件，还有 OpenAPI 对照、凭据拒绝和权限文档生成测试。API 拆包时，各子包提供绑定，由组合根汇成同一份登记。验收要查 `method + path + 凭据类别 + scope + 实际执行`，并覆盖直接调用业务服务和 worker 的路径。[路由绑定](../backend/internal/api/authorization_http_routes.go#L31) · [真实路由契约](../backend/internal/api/authorization_http_contract_test.go#L35) · [文档生成校验](../backend/internal/api/permissions_document_test.go#L11)

草案 §3.5 应直接引用八 A 的三类接口：**集合谓词、单对象读取、带载荷与锁的命令授权**。字段策略在确有双求值器的地方共享 SQL 和内存语义；创建、精确 patch、流转、重放保留命令校验。七个特殊标记分别涉及审计、因果、内部重算和事务凭证，不能都做成可授予能力。`projectPublic` 是有作用域的渲染受众。通用 `Explain`、委托令牌签发及新 scope 沿用独立产品验收。**待验证的是八 A 合并时的实际完成度**：按最终 SHA 对照交付报告、具体调用点和测试，不把当前工作树或 master 旧行为写成阶段九黄金样例。[八 A 已定决策](../docs/plan-codex-authorization.md#L17) · [调研对缓存、撤权和披露的约束](../docs/authorization-survey.md#L166)

### 7. 工程化：E1、E2、E4、E6 的最小闭环先于搬包

| 项目 | 调整与验收 |
|---|---|
| **E1、E2　入口与 CI** | 先接已有 `scripts/acceptance/run.ps1`、基线校验与受限内存下的分包串行回归。CI 的 PostgreSQL 作业必须确认数据库测试实际执行；缺少 `ONES_TEST_DATABASE_URL` 时现有测试会 `Skip`。改动模块和反向依赖可用于快速反馈，每个可交付切片仍跑全量。Windows 换行与工具版本固定，避免格式噪声。[既有验收入口](../scripts/acceptance/run.ps1) · [环境与回归约定](../docs/codex-handoff-project-owned-config.md#L52) |
| **E4　测试隔离** | 先抽夹具、测耗时。当前已经按测试创建 schema、设置连接 `search_path`、执行 `Migrate/SeedDemo`，且一个顶层测试串行运行许多共享场景。拆之前先识别共享前置状态。对模板库克隆做小规模对照，检验数据库创建权限、连接清理、并发资源及 `pg_trgm` 的 `extensions` schema。拟上线的方案还得覆盖多连接、提交可见性和撤权竞争，单事务回滚夹具无法替代这些测试。[现有夹具](../backend/internal/store/postgres_integration_test.go#L26) · [扩展隔离测试](../backend/internal/store/search_schema_integration_test.go#L10) |
| **E6　契约与生成** | 从八 A 的生成入口继续。指定每份契约的权威来源、固定生成工具版本、重生成后检查差异。OpenAPI 当前是嵌入的 YAML，可做一致性验证，无须先引入全量代码生成。错误码同时冻结 HTTP 状态、`details`、隐藏式拒绝与 `WWW-Authenticate`；仅登记错误码字符串不够。[OpenAPI 嵌入](../backend/api/contract.go#L6) · [权限文档生成](../backend/internal/api/permissions_document.go#L12) · [错误映射](../backend/internal/api/server.go#L1064) |
| **E3　静态检查** | 搬前固定 Go 和检查器版本，保留已有 vet、U1000 门槛；全量规则先测出存量，再用独立提交清理，避免在移动文件时同时大面积改业务。依赖和表写入规则应各有一个故意违规就会失败的样例。 |
| **E5　可观测性** | 已有结构化访问日志。SQ-6 前优先补项目锁等待、连接池等待、事务耗时、发件箱积压、最老待办年龄及重试次数，才能识别热点是否转移。链路用请求 ID、事件 ID、运行 ID 关联；租户、成员、记录 ID 不作高基数指标标签。[现有访问日志](../backend/internal/api/access_log.go#L81) · [历史锁采样](../docs/perf/slow-queries.md#L124) |

还缺**配置与发布验证**。`cmd/ones` 按进程角色读取环境变量、构造 store 和 worker，应明确各角色的必填配置、默认值、启动失败行为和密钥脱敏。未来每个候选制品用空库装载唯一基线，检查函数体、运行时角色授权和各进程启动。`Migrate` 第二次执行会按 checksum 跳过已应用脚本，不能用它代替 `check_function_bodies=on` 的函数体验证。运行时授权脚本也应随基线校验。[进程配置](../backend/cmd/ones/main.go#L84) · [迁移校验](../backend/internal/store/migrate.go#L40) · [运行时角色配置](../deploy/postgres/provision-runtime.sql#L28)

### 8. 领域驱动：同意战术取舍，修改“模块表就是限界上下文”

保留手写 SQL、集合可见性和按需接口。建议增加三件有直接价值的产物：一份统一术语表，明确“流程定义版本、工作项流程代际、节点轮次、计划修订、授权代际”；一份上下文关系图，分别标出命令、只读依赖、事件；一份命令一致性表，列出每条关键命令的所有者、前置事实、锁、写集合、失败范围、事件和披露受众。

包与表的归属用于约束实现，聚合按不变量划分，限界上下文按业务语言和决策所有权划分。例如“评审问题”在工作项域是可流转记录，在评审域是某轮门禁的阻断依据。保留这两种模型，远比给同一行数据加两个 repository 接口更有价值。[问题记录与门禁绑定](../backend/internal/store/record_review_issues.go#L117)

## 三、建议的修订版路线

下表的验收是**实施阶段**要做的工作。每个合并单元均要求全量回归、启用真实 PostgreSQL 的集成测试、无旧接口转发；等价搬迁与授权修正、存储变更、并发语义变更分别提交。

| 步骤 | 工作 | 验收 |
|---|---|---|
| **0　固定起点** | 在六、八 A、十的实际合并提交上重新测绘。除 Go 调用图外，画出写表、触发器、读投影、锁、游标和真实入口。优先追踪“导入创建并生成交付物”“提问题与完成节点竞争”“跨空间写回”“规则消费并产新事件”。 | 每条链能从 API、worker 或 CLI 追到数据库和对外结果。八 A 已知安全修正进入基线，未验证项列出负责人和验证方法。 |
| **1　建立回归闭环** | 完成 E1/E2/E4/E6 的最小集合，记录功能、权限、读写性能基线。 | 能从空库复现；必跑数据库测试零跳过；模板克隆是否有收益有实测；权限文档、路由及函数体验证能发现故意引入的差异。 |
| **2　最小公共依赖与第一个切片** | 提取事务和扫描辅助，沿用八 A 授权契约。选经调用图确认的小用例，从 API/CLI 到存储、测试一次搬完，同时启用包依赖与表归属检查。 | 新包不导入原 `store` 以取回实现；旧方法删除；服务、worker、bench 与测试都用新入口；第二个切片能照此独立交付。 |
| **3　分离查询与写入** | 先选一个真实跨域查询，再搬视图、度量、搜索等读用例。保留现有同步索引与批量授权。 | 单条、列表、汇总、导出、全部续页通过权限对照；SQL 往返与热点执行计划无未解释退化。 |
| **4　显式化强一致命令** | 依次拆工作项创建、节点完成、评审问题、交付物和计划发布。按用例接入导入、自动化、跨空间；同步更新 API 小接口。 | 门禁失败不留下半成品；自动完成受阻保留触发事实；重试不重复创建；直接服务调用与 HTTP 使用同一授权路径。 |
| **5　事件与顺序** | 集中目录、追加协议、消费回执与外发复核。项目锁保持原语义，先替换依赖 identity 提交顺序的水位。 | 用受控双事务覆盖反序提交、回滚缺号、规则或订阅启停、慢消费者、重复投递；撤权后重放旧正文不能发送，重授权不会复活旧授权代际。 |
| **6　单独实施 SQ-6** | 按命令族降锁。先做不同既有工作项的普通更新，再处理创建、多项排期、自动化和跨项目写。 | 双事务覆盖同根冲突、不同根并行、撤权先后、配置发布、问题新增对节点完成、图加边和幂等键竞争。重跑 `single_project_50w` 与 `multi_project_200w`，对账审计、事件、通知、自动化，报告吞吐、p95、锁等待和池等待。历史 p95 分别约 **5.23 秒、1.31 秒**，300 ms 是否达到以实测为准。[SQ-6 历史数据](../docs/perf/slow-queries.md#L114) |
| **7　独立验收基础设施变更** | 附件对象存储单列上传确认、哈希与配额预留、失效与孤儿回收、下载撤权。任务框架先复用现有 worker 循环，对比至少两种任务的认领、保存点、重试、取消语义后再抽共性。 | 附件失败注入覆盖“已有对象但数据库提交失败”；下载满足选定的撤权契约。任务重启、重复认领和取消不改变业务效果。每项均可单独验收。[现有附件授权下载](../backend/internal/store/record_attachment_store.go#L66) · [现有 worker 组装](../backend/cmd/ones/workflow_jobs.go#L19) |

## 四、需要用户拍板的问题

1. **阶段九是否维持阶段十合并后启动？** 我的建议是维持已确认顺序。树形视图、后代汇总、排期会直接改变本轮要划定的查询和计划边界。若排期已变，需明确使用哪个合并 SHA 作为验收基线。
2. **同项目事件需要什么顺序承诺？** 建议保留现有订阅和自动化可观察到的项目内顺序，接受事务尾部一个很短的串行分配点。若要放宽为仅同工作项有序，需要单独批准订阅游标、规则启停和跨项自动化的产品语义变化。
3. **对象存储下载的撤权要求是什么？** 当前每次下载都联查工作项和字段权限。若要求撤权后下一次下载立即拒绝，建议由核心逐次授权并代理读取；若接受已签发 URL 在短 TTL 内仍有效，再选预签名直下。这个决定应先于存储实现。[当前下载边界](../backend/internal/store/record_attachment_store.go#L75)
4. **阶段九的完成条件是否包含对象存储、通用任务框架和 SQ-6 的 300 ms？** 建议模块化及权限等价重构先独立验收，SQ-6 单列正确性与性能结果，附件和任务框架各自验收。这样 Claude 可以分别判断“边界是否成立”“并发是否安全”“产品行为是否接受”。

---

# 第二轮：三个决定的通俗解释和主流系统对照（联网检索）

| 问题 | 用户的选择 | 我的结论 |
|---|---|---|
| 两次修改，订阅方先看到哪一次？ | 保留项目内有序 | **保留，但写清范围。** 同一项目主动补拉时，按提交顺序返回有权看到的事件。Webhook 主动推送可能乱序、重复。内部必须保证应处理的事件不会被跳过。 |
| 成员被撤权后，刚拿到的附件链接还能用多久？ | 核心授权后签发约 1 分钟的地址 | **合适，前提是接受这 1 分钟的窗口。** 撤权后立即停止签发新地址。已经签出的地址，在剩余有效期内仍可用于发起下载。 |
| 阶段九怎样算完成？ | 模块化与权限等价、SQ-6、对象存储、任务框架分别验收 | **同意。** 四项各有通过条件，最后再用一条真实业务流程检验它们能否一起工作。 |

### 一、事件顺序：补拉有序，推送允许乱序，两条渠道都要能核对遗漏

**一句话：同一项目发生两次修改，我们要决定客户能按顺序查到什么，以及主动发给客户的两条消息能否先后颠倒。**

张三把需求改为“已完成”，保存成功后，李四把截止日期改为周五。客户系统有两种收法。它主动来 ONES **补拉**，应先读到状态变化，再读到日期变化。如果由 ONES 主动推送到客户的网址，也就是 **Webhook**，第一条可能因网络超时而重发，客户可能先收到日期变化。这正是 ONES 已写入的公开契约。上一轮我把两种渠道合称“项目内有序”，范围说得过宽。[ONES 事件契约](../backend/api/events.md#L99)

**主流系统的公开做法**

| 平台 | 接收方可以依赖什么 |
|---|---|
| 飞书开放平台、飞书项目 | 开放平台仅对明确标为有序的部分事件等前一条确认后再发下一条。成功接收也可能重复，v1 用 `uuid`、v2 用 `header.event_id` 去重。飞书项目工作项 Webhook 单独规定超时最多重试 3 次，用 `header.uuid` 去重；对整个项目保证送达顺序，**未找到公开说明**。工作项 OpenAPI 可主动查询。[开放平台事件概述](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide) · [飞书项目 Webhook](https://www.feishu.cn/content/49fq0rvm) · [工作项查询](https://project.feishu.cn/b/helpcenter/1p8d7djs/19pti4e2) |
| Jira Cloud、GitHub | Jira 对指定失败最多重试 5 次，重试沿用租户内相同的 `X-Atlassian-Webhook-Identifier`；项目级严格顺序**未找到公开说明**。GitHub 明确投递可能乱序，重投沿用 `X-GitHub-Delivery`，可据此去重。[Jira Webhook](https://developer.atlassian.com/cloud/jira/platform/webhooks/#retry-policy) · [GitHub 顺序](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/troubleshooting-webhooks#webhooks-deliveries-are-out-of-order) · [GitHub 去重](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks#use-the-x-github-delivery-header) |
| Stripe、Slack | Stripe 明确不保证顺序，建议记住已处理的事件 ID，必要时通过 API 回查对象。Slack 将投递描述为尽力而为，常规失败重试 3 次，提供全局唯一的 `event_id`；工作区严格顺序**未找到公开说明**。[Stripe 投递行为](https://docs.stripe.com/webhooks#event-ordering) · [Slack Events API](https://docs.slack.dev/apis/events-api/) |

**ONES 的四种消费者，需求各不相同。**

- **拉取订阅**需要项目内稳定顺序。客户保存“上次读到哪里”，下次从那里继续。范围限于该项目、该订阅、当时仍允许披露的事件；跨项目没有共同先后。**Webhook** 也要把应投递的事件逐条排入队列，但不必等客户确认第一条才发第二条，否则客户一个超时就会堵住该订阅后面的所有消息。[补拉实现](../backend/internal/store/event_subscription_feed.go#L173) · [Webhook 入队](../backend/internal/store/webhook_delivery_enqueue.go#L84) · [发送与重试](../backend/internal/store/webhook_delivery_worker.go#L56)
- **自动化**目前按每条规则的处理进度找下一条匹配事件。漏掉一次“进入已完成”，可能就少执行一次动作；两条无关规则无需互相等候。**通知**更关心一次有效的 `@提及` 通知正确的人，以及重试不会再提醒一次；不同工作项的提醒没有按整个项目排队送达的必要。[自动化进度](../backend/internal/store/automation_worker.go#L25) · [提及通知](../backend/internal/store/comment_mention_notifications.go#L11)

**建议保留现有对外契约。** 同步最新看板的客户，收到推送后可按事件 ID 去重，再回查工作项，用新版本更新本地状态。要逐次执行“每次进入已完成就记一笔”的客户，应按序补拉并逐个事件 ID 记账；只查最终状态会丢失中间动作。一次保存还可能产生多个合法事件，共享同一个工作项版本，所以版本号不能代替事件 ID。内部则要在放松项目锁前证明：即使两个写入先后取号、反序提交，也不会因为进度已越过小号而漏处理。这个成本值得承担，要求客户的网络请求也严格排队则收益很小。[ONES 去重与版本约定](../backend/api/events.md#L99) · [当前写入顺序依赖](../backend/internal/store/events.go#L158)

### 二、附件下载：一分钟限制的是发起下载的时间

**一句话：用户点击下载时，ONES 查一次当前权限，再给浏览器一个短期可用的取件地址；产品要接受这个地址能在多久之内继续使用。**

例如，张三 **10:00:00** 获准下载报价单，拿到一个 **10:01:00** 到期的地址。**10:00:10** 管理员撤掉他的权限。此后张三回 ONES 再点下载，应立即被拒绝。但他或收到转发链接的人，在 **10:00:50** 仍可能用旧地址开始下载。以 S3 为例，只要请求在到期前开始，传输可以跨过到期时刻；过期后断线重试，则要回 ONES 重新授权。[S3 有效期与断线行为](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html#PresignedUrl-Expiration)

| 平台 | 官方说明 |
|---|---|
| 飞书云文档 | 文档图片、多维表格附件等**素材**可以按权限换取有效 **24 小时**的临时下载链接。这个时长适用于该素材接口。[飞书素材临时下载链接](https://open.feishu.cn/document/server-docs/docs/drive-v1/media/batch_get_tmp_download_url.md) |
| Jira Cloud、GitHub | Jira 下载附件要满足项目、工单及适用的私密评论权限，接口可直接返回内容或跳转。GitHub 私有仓库的 release 资源要求仓库内容读取权，接口可直接传文件或跳转。两家对该跳转地址的固定有效期均**未找到公开说明**。[Jira 附件 API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-attachments/#api-rest-api-3-attachment-content-id-get) · [GitHub release 资源 API](https://docs.github.com/en/rest/releases/assets#get-a-release-asset) |
| Amazon S3、Google Cloud Storage | 两者都允许签发者设置有效期，持有地址的人可以在有效期内使用。S3 通过 SDK 签发、GCS 使用 V4 签名时，上限均可到 7 天。**一分钟是 ONES 的产品选择。** [S3 预签名地址](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) · [GCS 签名地址](https://cloud.google.com/storage/docs/access-control/signed-urls) |

**建议采用约 60 秒。** ONES 当前下载会同时检查工作项可见性、附件字段读取权以及该文件是否仍绑定在这个字段上。保留这三项检查，每次点击通过后才签发地址，让对象存储承担文件传输。代价是链接可短暂转发，过期或断线时要重新取地址。若产品要求“撤权后的下一秒，连旧地址发起的新请求也必须失败”，才值得让每次文件请求都经过可实时鉴权的下载入口，并承担相应带宽和运维成本。[ONES 当前下载权限检查](../backend/internal/store/record_attachment_store.go#L66)

### 三、阶段九验收：四项分别签收，最后联验一条业务流程

**一句话：负责人应当能分别判断“权限有没有变”“并发有没有改善”“附件能否安全下载”“后台任务能否可靠恢复”。**

例如，拆包后，原来看不到报价单的人依然看不到，说明这条权限行为保住了。同项目 50 人同时保存仍然很慢，说明并发优化还没过。如果只有一张阶段九验收单，团队既说不清哪项已经交付，也难以判断该改哪部分。DORA 对小批量交付的建议也是让每批变化都能单独测试、观察和验证。这里的四项划分是针对 ONES 的工程判断。[DORA 小批量交付](https://dora.dev/capabilities/working-in-small-batches/)

| 单独签收的项目 | 负责人看什么证据 |
|---|---|
| **模块化与权限等价** | 用同一批身份、数据和操作，对照重构前后的详情、搜索、导出和错误响应。尤其检查隐藏记录能否通过数量、排序或附件被推断出来。 |
| **SQ-6 并发优化** | 同项目多人写入时，记录大多数人及较慢请求各等多久；同时核对每项成功操作应有的审计、事件、自动化结果。速度提高但漏触发一次，仍不通过。[既有压测基线](../docs/perf/slow-queries.md#L114) |
| **附件对象存储** | 用上面的撤权时间线实测新旧链接，再测上传中断、配额和过期重试。权限、文件完整性与清理分别有结果。 |
| **后台任务框架** | 在一次任务中途停止执行进程再启动，观察任务能否恢复，已完成的业务动作会不会重复。 |

**维持分开验收。** 成本是多准备几组验收数据、多做一次联验，收益是发现问题时能定位责任。四项仍有先后依赖，尤其 SQ-6 放松锁之前必须先证明事件不漏。最终用一条业务流程串起来即可，例如“成员更新带附件的工作项 → 自动化触发 → 通知送达 → 撤权后再点附件”。本轮核对了公开文档和本地源码，未改文件，未运行编译、测试或压测。
