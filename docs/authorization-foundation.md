# 阶段八：授权基座设计（草案 v1，已被取代）

> 本文是 Claude 最初的草案，其中有若干事实不准确：单对象读取其实已经复用了列表谓词；有效权限组是普通视图，不是预先算好的；项目角色是 `viewer`，不是 `observer`；公共范围是按行判断受众；应用身份的边界也不准确。修正见 `authorization-survey.md`，执行计划以 `plan-codex-authorization.md` 为准。

写于 2026-12-02，基于 master `8aa0b4f`。

用户的要求：权限是重中之重，基座一定要做好；后面还要接应用身份。本文是 `architecture-review.md` 第 3.5 节的展开，单独作为阶段八，排在模块化重构（阶段九）之前。

安排：阶段四、七验收合并以后马上开始。Codex 实现，Claude 规划和验收。Codex 动手前，先评审本文，并完成第四节的第 1 步“测绘”，把异议和发现写成文档，和 Claude 对齐设计后再写代码。

## 一、现状盘点

### 1.1 主体
- **成员**：`Principal.MemberID`。
- **应用安装**：`AppID`、`InstallationID`、`AppTokenDigest`。安装有 5 个粗粒度的 scope：
  - `projects:read`
  - `work_items:read`
  - `work_items:write`
  - `events:read`
  - `events:manage`
  
  另外按项目授予角色（`application_project_grants.role`，`viewer` 或 `editor`）。
- **系统执行者**：作为特殊标记挂在 `Principal` 上，共 7 种：

| 标记 | 含义 | 引用 |
|---|---|---|
| `automation` | 自动化执行：以某个应用安装的身份，绑定到某个事务、某个项目和这次执行 | 28 个文件 36 处 |
| `metricDigest` | 度量定时推送 | 11 个文件 18 处 |
| `crossSpaceSync` | 跨空间同步任务：限定在某个工作项、某些字段、某次流转、某个节点 | 20 个文件 240 处 |
| `crossProjectNodeStart` | 跨项目的节点启动 | 12 个文件 16 处 |
| `deliverableAutomaticNode` | 交付物自动完成节点 | 8 个文件 14 处 |
| `crossSpacePrerequisiteWake` | 跨空间前置条件满足后唤醒 | 3 个文件 3 处 |
| `workItemTypeReuseID` | 工作项类型复用 | 3 个文件 4 处 |

- **“项目公共可读范围”**：一个隐含的主体，用来生成发到通知渠道的内容和度量快照。它在 Go 里是 `recordAccess.publicMetricRead`；在 SQL 里，基线中至少有 6 个函数各自重复写了“`visibility = 'project'` 且 `read_group_ids` 为空且受众规则为空”这组条件（`0001_baseline.sql` 第 627 至 837 行一带）。

### 1.2 权限来源
- **租户**：平台管理员、租户管理员。
- **空间**：访问策略、访问申请和审批、按部门授权。
- **项目**：成员角色 `admin`、`editor`、`observer`。
- **权限组**（`tenant_permission_groups`）：可以限定在某个空间，有效成员已经预先算好（`tenant_permission_group_effective_members`）。
- **工作项上的关系**：创建人、执行人、业务角色（`RoleIDs`），以及“参与人”（`project_record_is_participant`）。
- **工作项类型的策略**：
  - 读取限制 `read_group_ids`；
  - 可见性 `project` 或参与人可见；
  - 受众规则 `visibility_rules`，按属性判断；
  - 字段的读写，按角色和权限组控制；
  - 操作策略 `WorkItemActionPolicy`，共 11 个操作：创建、更新、批量更新、导出、流转、归档、恢复、删除、回收站恢复、团队工时、团队负荷。每个操作可以按项目编辑者、创建人、执行人、应用、角色、权限组配置。
- **节点**：业务线的节点授权（`business_line_node_grants`）、节点负责人。
- **其他对象各自的规则**：视图、看板、全景、计划表草稿、交付物、评审要素，各自在自己的文件里判断。

### 1.3 判断方式
- 列表靠 SQL 谓词：`recordVisibilitySQL`、`activePermissionGroupSQL`、字段读取谓词（`record_query_sql.go`）。
- 单个对象靠 Go：`recordAccess`、`recordActionAccess`。

### 1.4 应用身份的现状
- 应用的读取上限是“没有任何限制的类型和字段”：应用没有权限组，也没有角色，所以带读取限制的类型、带权限的字段，应用永远读不到。也没有任何办法单独授权给某个应用。
- 不能代表某个成员操作。没有“应用代表成员”的委托令牌，飞书的 `user_access_token` 就属于这种。
- scope 太粗，没有覆盖评论、视图、度量、搜索、通知等资源。

## 二、问题
1. **系统执行者的特权是散落的特殊判断**，业务代码里有 300 多处“是不是某种特殊身份”。新增一种执行者，就要在很多地方补判断。
2. **规则有多份实现。** 单个对象用 Go，列表用 SQL；“公共可读范围”在多个 SQL 函数里重复。是否一致只能靠测试发现。
3. **没有权限点目录。** 系统里有哪些操作、各自由什么决定，没有一个地方能查到。
4. **应用身份的模型撑不起后面的需求。** 没有委托、不能单独授权、scope 太粗。IM 网关和开放平台都会被卡住。
5. **“不暴露被隐藏的数据”只靠人工审核把关。** 没有一类测试能自动发现这种泄露。

## 三、设计

### 3.1 主体统一建模

```go
type Subject struct {
    Tenant     string
    Kind       SubjectKind  // member | application | delegated | system | projectPublic
    Member     string       // member、delegated
    App        AppRef       // application、delegated：应用、安装、授权的 scope
    Capability *Capability  // system：声明式的能力
    Project    string       // projectPublic：哪个项目的公共范围
}
```

- **`delegated`（应用代表成员）**：有效权限 = 成员的权限 ∩ 应用的 scope ∩ 应用在该项目的授权。审计同时记录成员和应用。IM 网关、开放平台的用户令牌、飞书卡片回调都用这一种。
- **`system`（系统执行者）**：不再给 `Principal` 加标记，改成携带一个 `Capability`。
  - 能力写明：名称；作用范围（租户、项目、工作项、任务）；允许的操作和字段；绑定的事务；由谁签发（哪个任务、哪个规则、哪次执行）。
  - 现有 7 个标记，每个对应一种能力。
  - 自动化保持现在的语义：以应用安装的身份执行，同时带上执行记录。
- **`projectPublic`（项目公共可读范围）**：成为正式的主体。通知渠道和度量快照的内容按它来计算。规则只有一份，SQL 里重复的条件全部改成调用它。

### 3.2 权限点目录
- 每种资源类型登记它的操作，例如：
  - `work_item`：`read`、`create`、`update`、`transition`、`archive`、`delete`、`export`……
  - `field`：`read`、`write`；
  - 其他资源：`comment`、`view`、`chart`、`board`、`panorama`、`plan`、`review_element`、`automation_rule`、`notification_channel`、`application`……
- 每个操作写明：
  - 由哪些规则决定；
  - 哪些主体类型可以用；
  - 对应的应用 scope；
  - 是否允许系统能力。
- 目录是代码（Go 常量加注册表），同时从中生成：
  - 一份文档，`docs/permissions.md`；
  - OpenAPI 里每个接口需要的 scope。
- 每个接口声明自己用到的权限点，并由测试检查：没有声明的接口不能注册路由。

### 3.3 判断接口

```go
type Authorizer interface {
    // 单个对象
    Check(ctx, tx, subject, action, ref ResourceRef) (Decision, error)
    // 列表：返回 SQL 谓词片段和参数
    Filter(subject, action, resourceType, alias string) (Predicate, error)
    // 解释：结论、依据、哪条规则、缺什么
    Explain(ctx, tx, subject, action, ref ResourceRef) (Explanation, error)
}
```

- **单对象和列表只有一份规则。** 优先方案：单个对象的判断直接把列表谓词作用到这一行上，即 `SELECT <predicate> FROM records WHERE id = $1`，从根本上保证两边一致。只有确实需要 Go 逻辑的规则（极少）才另写，并且要有对照测试。
- **操作策略（`WorkItemActionPolicy`）也编译成谓词。** 角色、权限组、创建人、执行人在 SQL 里都能表达。这样“能操作的工作项”也可以在列表里直接过滤，例如批量操作的候选范围。
- **请求内缓存。** 同一个请求里，有效权限组、项目角色、字段策略只查一次（`recordAccess` 现在已经这样做了，搬进授权模块）。
- **结论里不带数据。** `Decision` 只有允许或拒绝、原因码。“读者的范围受限”这类标记由策略推出，不由数据推出。授权模块提供 `ScopeRestricted(subject, resourceType)`，各处的 `partial`、`elementsHidden` 统一用它。

### 3.4 应用身份
- **三种凭据，统一解析成 `Subject`：**
  1. 应用令牌（客户端凭据）→ `application`；
  2. 用户授权令牌（授权码加 PKCE，带刷新）→ `delegated`；
  3. 短期签名的操作令牌（通知卡片、IM 回调）→ `delegated`，只允许令牌里写明的那一个操作。签名密钥由服务端密钥派生。
- **scope 改成按权限点目录生成。** 格式是 `资源:操作` 的组合，例如：
  - `work_items:read`、`work_items:write`、`comments:write`；
  - `views:read`、`metrics:read`、`search:read`；
  - `events:read`。
  
  安装时由管理员同意，可以只授予一部分。
- **允许把应用加入权限组、授予业务角色。** 这样带读取限制的类型和字段，也可以明确地授权给某个应用。默认仍然只能读公开的部分。
- **应用身份的审计。** 每次写入都记录应用、安装、授权 ID；委托的情况下还要记录成员。

### 3.5 “不暴露被隐藏的数据”的自动检查
- **不干扰测试（noninterference）。** 对每一个列表、详情、聚合、搜索接口：
  1. 准备一个受限的读者；
  2. 对读者看不到的数据做任意修改，包括新增、删除、改字段值、改关联；
  3. 断言读者看到的响应**逐字节不变**，包括总数、游标、标记和排序。
  
  做成通用的测试框架，新接口接入只需要登记。
- **差分测试。** 随机生成策略配置和数据，对比 `Check` 的结果和 `Filter` 的结果，两边必须一致。
- **权限矩阵测试。** 主体类型 × 操作 × 策略配置 → 预期结论，表格驱动。

### 3.6 性能
- 参与人判断现在是每一行调用一次函数（`project_record_is_participant`）。如果阶段四测出它是瓶颈，就改成在事务内维护一张参与人表，按 `(tenant, project, member)` 建索引。
- 有效权限组已经预先算好，这一点保持。
- 授权模块对列表谓词做 `EXPLAIN` 回归：阶段四的基准里加授权相关的场景。

### 3.7 审计和解释
- 权限配置的变更已经有审计，保持。
- 拒绝不逐条落库，以免被刷，只在请求日志里带原因码。
- `Explain` 接口给管理员用（扩展现有的权限预览），也给支持人员排查问题用。

## 四、实施步骤

| 步骤 | 内容 | 验收 |
|---|---|---|
| 1 | 测绘：列出所有权限判断点（Go 和 SQL），把 7 个系统标记各自的语义整理成能力定义，画出现有规则到目标模型的对应表 | 对应表；没有对应上的判断点清单 |
| 2 | 授权模块骨架：`Subject`、权限点目录、`Authorizer`；先接工作项的读取和字段读取，单对象改用列表谓词 | 全量回归；差分测试 |
| 3 | 把操作策略编译成谓词；接入工作项的全部操作 | 全量回归；权限矩阵测试 |
| 4 | 系统标记改成能力，逐个替换，并删掉旧的标记 | 全量回归；`Principal` 上不再有特殊标记 |
| 5 | `projectPublic` 主体；消除 SQL 里重复的公共范围条件 | 全量回归；基线函数不再重复这组条件 |
| 6 | 视图、看板、全景、计划表、评审等其他资源接入 | 全量回归 |
| 7 | 不干扰测试框架；把现有的列表、详情、聚合接口全部登记进去 | 框架能抓到人为注入的泄露 |
| 8 | 应用身份：细粒度 scope、委托令牌、应用加入权限组和角色、审计 | OpenAPI；令牌流程的集成测试 |

第 1 至 7 步不改变外部行为。第 8 步是新功能。

## 五、待讨论的问题
1. 单对象判断全部改用列表谓词，额外的查询开销能不能接受？还是对热点路径保留 Go 实现，再加对照测试？
2. 能力对象绑定事务（现在的标记大多绑定了 `tx`）。这个约束要不要保留成为通用规则？
3. 委托令牌放在核心里签发，还是放到一个独立的身份服务？
4. 字段读取在列表里是 SQL 过滤，在详情里是 Go 投影。是否统一成同一份规则定义生成两种形式？
5. 节点负责人、节点授权、交付物和评审要素的权限，应该放进工作项的权限点，还是单独作为资源类型？
