# 底层基座夯实执行计划（给 Codex）

> **编制日期**：2026-12-05
> **上游主纲**：[foundation-hardening-plan.md](foundation-hardening-plan.md)（v1.1，已完整吸收你 2026-12-04 源码复核的 6 项修正）
> **搭档计划**：[plan-gemini-foundation.md](plan-gemini-foundation.md)（Gemini 负责工具链/CI/E4 提速/Monorepo 合仓清扫、`internal/platform`、读侧 `query/*` 拆包、OTel 可观测性、SQ-6 压测护航、任务框架与外部网盘适配、前端 TS SDK）
> **开工基线**：本地 `backend` `master` 冻结提交 **`0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5`**，标签 **`v0.9-pre-hardening-baseline`**（已包含你交付的阶段八 A `969675d`、阶段十 `984c768` 与第 0 棒搜索整合 `0fbf046`）。

---

## 一、定位与分工边界

### 1.1 Codex 负责的核心主线
发挥你在**授权安全模型、不干扰验证、强一致事务边界、并发锁序正确性与核心领域源码掌控**上的优势，承接以下 6 大块硬骨头：
1. **全仓自动化测绘与 DDD 战略三件套（W2.1 / W2.2）**：基于冻结基线 `0fbf046`，产出 Go 调用图与环路清单、178 张应用表写归属登记表（覆盖 71 函数/56 触发器/387 外键）、锁序与游标地图、4 条黄金追踪链及 DDD 三件套（统一术语表、上下文关系图、命令一致性表）；
2. **提取 SQL 权限谓词接口 + 架构守护门禁测试（W2.4 前置）**：将仍在 `internal/store` 中的行可见性（`record_access.go:37`）和字段可读性（`record_query_sql.go:251`）SQL 谓词提炼为可复用接口（解锁 Gemini 拆读侧 `query/*`），并实现 `go list` 依赖方向检查与表写归属扫描测试；
3. **写侧限界上下文拆包、显式 `usecase` 编排层与 Tier C 触发器回迁（W3.2）**：从外围向核心依次拆出 `openplatform` / `notification` / `automation` / `importexport` / `identity` / `definition` / `crossspace` → 强一致核心 `workitem` / `planning` / `review` + 显式 `usecase`（含保存点局部回滚与门禁竞争），同步回迁 15 个 Tier C 跨领域 DB 触发器，彻底退役 `internal/store` 上帝包与 `api.Store` 巨接口（**签收单 A**）；
4. **事件提交顺序改造与未读通知并发解耦（W3.4，SQ-6 硬前置）**：集中 `internal/eventkit` 四契约、拆分 `appendEventWithChanges`、将 `stream_sequence` 取号后移至事务尾部（覆盖导入保存点、跨项目锁序、补拉游标切换与规则启停水位），并**为未读通知合并与标已读（`member_notification_merge.go:24`）设计独立细粒度串行规则 + 双事务验证**（**签收单 B**）；
5. **SQ-6 按命令族渐进降锁（W3.5）**：分 4 批将 `FOR UPDATE OF p, m` 下沉，每批用受控双事务证明并发安全与零死锁，配合 Gemini 完成 M 档压测与全量对账（**签收单 C**）；
6. **底座安全边界收口与终局联合验收（第 4 棒）**：附件撤权双口径（撤权后申请新链接立即拒绝 vs 撤权前已签发链接约 60 秒 TTL 窗口）与失败注入验收、核心上下文内部 `contract` 审查（零泄漏 `*sql.Tx` / DB 行结构）、数据库冻结切增量迁移规范、终局端到端联合验收。

### 1.2 与 Gemini 的零冲突边界矩阵

| 波次 | Codex 主导文件 / 范围 | Gemini 主导文件 / 范围 | 严禁越界红线 |
|---|---|---|---|
| **Wave A（阶段 8.5-前，可并行）** | `scripts/archmap/`（或 `backend/cmd/archmap/`）、`docs/arch/*`、`internal/authz`（提取行/字段 SQL 权限谓词接口）、`internal/archguard`（或架构门禁测试文件） | `Makefile`、`scripts/task.ps1`、`.github/workflows/ci.yml`、`deploy/docker/`、`backend/go.mod` 工具段、`postgres_integration_test.go`（E4 试点）、`docs/e4-speedup-pilot.md`、`docs/cleanup-audit.md` | Codex 不改 `Makefile`/CI/测试建库夹具，也不触碰根目录清扫；Gemini 不改任何业务 Go/SQL 逻辑 |
| **Sync Gate 1（单线程合仓窗口）** | 复核 Gemini 的 `authz-dateuser-pxdxco4a` 5 文件比对结论、Monorepo 历史完整性与 `ci-gate` 规则；合仓期间暂停旧 worktree 提交 | 主导执行 Monorepo 无损收编、工作区大扫除与 GitHub `ci-gate` 启用 | 合仓完成后全部切换至统一 Monorepo 根目录分支开发 |
| **Wave B（阶段九-上 & 九-中前半）** | 写侧 `internal/domain/**`、`internal/usecase/**`、写侧 `internal/api/**`、Tier C 15 个 DB 触发器回迁、退役 `internal/store` 与 `api.Store` | `internal/platform/**`、首个示范切片、读侧 `internal/query/**` + 读侧 `internal/api/*`、OTel Metrics/Tracing、搜索 `< 400 ms` 独立优化 | 先等 Gemini 合入 `internal/platform` 与示范切片后再大规模拆写侧包；双方按 `table-ownership.yaml` 划分各自要删除的旧 `store` 方法，小切片高频合入 `master` |
| **Wave C（事件/通知并发 → SQ-6）** | `internal/eventkit`、`stream_sequence` 尾置、通知合并与标已读独立串行化（签收单 B）、SQ-6 按 4 批降锁与双事务测试 | `internal/bench/**` 升级、OTel 锁/池观测看板、每批 SQ-6 M 档压测与对账报告 | 签收单 B 必须先独立验收通过，才允许动项目排他锁（SQ-6） |
| **Wave D（阶段九-下）** | 附件撤权双口径与失败注入安全验收、核心 `contract` 边界审计、增量迁移切换规范、终局联合验收 | `internal/platform/jobs`、`internal/platform/filestore`、独立服务容器配置与 `go.work`、`frontend/` TS SDK 自动生成 | 附件与任务框架各自独立签收；严禁混入新业务功能 |

---

## 二、全局纪律（强制执行）

1. **分支纪律（用户已确认 A）**：**严禁直接在 `master` 主分支开发或提交**；每个波次/切片开独立分支，经完整验证与审核后再合并 `master`。
2. **新功能冻结**：严禁新增产品特性、严禁新增跨领域数据库触发器、严禁给主体新增特权标记、严禁给 `api.Store` 巨接口新增方法。
3. **等价重构与语义变更严格分提交**：搬包/抽接口与授权修正、存储结构变更、并发锁语义变更绝不混在同一提交；删旧方法不留转发壳子。
4. **全量回归与锁纪律**：
   - 在 E4 测试提速正式合入前，跑全量回归前必须先获取 `D:\Workspace\Bubble\ones\.regress.lock`（写 `owner.txt`：`codex + 分支名 + 开始时间`），结束立刻释放；
   - 隔离 PostgreSQL 全量回归零失败、必跑测试零跳过；改动 `0001_baseline.sql` 时必须验证空库双加载 + `check_function_bodies=on` 全部 SQL 函数体；`go vet` 与 `staticcheck` 干净。
5. **隐私**：提交信息和代码中不得出现任何个人邮箱。

---

## 三、分波次详细工作计划

### Wave A：全仓自动化测绘、SQL 权限谓词提取与架构门禁（与 Gemini Wave A 并行，约 2–3 天）

> **开工方式**：在 `backend` 中确认 `HEAD` 为 `v0.9-pre-hardening-baseline` (`0fbf046`)，新建 worktree `D:\Workspace\Bubble\ones\backend-arch`，拉分支 `refactor/foundation-arch-authz`。

| 步骤 | 工作内容 | 关键技术要求 | 硬验收标准 |
|---|---|---|---|
| **C-A1** | **全仓自动化测绘 + DDD 战略三件套（W2.1 / W2.2）** | 1. 编写可重复执行的测绘工具（基于 `go/packages` + AST + SQL 解析，不手工估算），基于 `0fbf046` 产出并落盘至 `docs/arch/`：<br>   - `dependency-map.md`：现有 `internal/store/*.go` 与 `internal/api/*.go` 映射到目标限界上下文的归属表、跨上下文调用清单与强连通环路拆解方案；<br>   - `table-ownership.yaml`：**178 张应用表唯一写归属登记**（同步覆盖 **71 个 SQL 函数、56 个触发器[按 Tier A 21 / Tier B 20 / Tier C 15 核实]、387 条外键**、级联、动态 SQL 与初始化/重建路径）；<br>   - `lock-and-cursor-map.md`：所有多行/多表/多项目写锁序（含 `member_notification_merge.go`）、消费游标（`event_outbox.position`、`stream_sequence`、分页游标）依赖；<br>   - 四条黄金追踪链（API/Worker/CLI → 事务/锁 → 表/触发器 → 事件/对外结果）：① 导入逐行保存点创建工作项并生成交付物；② 提评审问题与完成节点（含自动完成保存点）并发竞争；③ 跨空间写回与双端复核；④ 自动化消费后再产新事件与防环。<br>2. 产出 DDD 三件套：`docs/arch/ubiquitous-language.md`（统一术语表）、`docs/arch/context-map.md`（区分命令/只读查询/事件）、`docs/arch/command-consistency.md`（关键命令的所有者/前置事实/锁/写集合/失败回滚范围/事件与披露受众）。 | 1. 178 张表、71 函数、56 触发器 100% 归属无遗漏；<br>2. 四条黄金链每条均附真实源码文件与行号，可从入口追到库与对外输出；<br>3. 选定并确认 Wave B 首个低耦合示范切片给 Gemini（如 `platform_holiday_calendars` 或 `planning_teams`）。 |
| **C-A2** | **提取 SQL 权限谓词为可复用接口（W2.4 核心前置）** | 1. 将仍驻留在 `internal/store` 中的工作项行可见性谓词（`record_access.go:37` `recordVisibilitySQL` / `recordVisibilityInLifecycleSQL` / `recordRowAudienceSQL` 等）与字段读取权限谓词（`record_query_sql.go:251` `recordFieldReadableSQL` / `recordQueryFieldReadableSQL` 等），提取为结构化、受控别名与参数绑定的可复用接口（放在 `internal/authz` 或独立包 `internal/authzsql`）；<br>2. 保持 `internal/store` 现有调用方直接切到新接口，**零 SQL 语义改变、零额外查询往返**；<br>3. 为后续 Gemini 拆离 `internal/query/*` 消除对 `internal/store` 的反向依赖障碍。 | 1. 等价重构：全量回归通过、既有不干扰测试与授权契约测试全过；<br>2. 详情/列表/计划/跨项目 SQL 往返数及执行计划对照零退化；<br>3. 新谓词包零导入 `internal/store`。 |
| **C-A3** | **实现两道架构守护门禁测试（W2.4）** | 1. **包依赖方向检查**：基于 `go list -json ./...`，强制检查 L1→L5 分层方向、新包严禁导入旧 `internal/store`、同层跨包依赖严格受白名单约束且无环；<br>2. **表写归属检查**：基于 `table-ownership.yaml`，扫描新模块中 SQL 写语句及基线函数/触发器登记，越界写他域表直接报错；<br>3. 提供可由 `make check-arch` 直接调用的入口，并附**两个负向自测用例**（故意引入反向包依赖 / 故意越界写他域表时门禁必红）。 | 1. 正常状态下 `make check-arch` 绿灯通过；<br>2. 两个负向样例均能可靠触发失败；<br>3. 门禁逻辑不依赖任何本地绝对路径或临时二进制。 |

---

### Sync Gate 1：复核 Monorepo 合仓与清理审计（约 0.5 天）

- 复核 Gemini 导出的 `authz-dateuser-pxdxco4a` 5 个暂存文件 diff，确认 `0fbf046` 中无遗漏安全或业务修正；
- 核对合仓后 `docs/arch/*`、历史提交与 GitHub Actions `ci-gate` 生效状态；
- 停止使用 `backend-arch` 旧 worktree，后续所有波次均在统一 Monorepo 根仓库开独立分支推进。

---

### Wave B：写侧限界上下文拆包、显式 `usecase` 层与 Tier C 触发器回迁（约 2–3 周）

> **前提**：Sync Gate 1 完成，且 Gemini 已合入 `internal/platform`（`G-B1`）与首个示范切片（`G-B2`）。按独立纵向切片小步提交，每切完一个域立即在同提交删除 `store.Store` 和 `api.Store` 旧方法，**零转发壳**。

| 步骤 | 工作内容 | 关键技术要求 | 硬验收标准 |
|---|---|---|---|
| **C-B1** | **外围与支撑域写侧拆包 + API 子包化** | 依次按切片搬迁：`openplatform`（应用/安装/订阅/Webhook）→ `notification`（站内通知/渠道配置与投递）→ `automation`（规则配置与执行）→ `importexport`（导入会话、映射与来源格式适配抽象）→ `identity`（租户/成员/组织/权限组/OIDC/会话/令牌）。<br>每个领域对应拆分 `internal/api/<ctx>` 子包，只依赖窄接口，向 API 组合根注册路由与权限点绑定（保持 `TestOpenAPIMatchesRegisteredRoutes` 与 `TestGeneratedPermissionDocumentMatchesCatalog` 持续全绿）。 | 每搬完 1 个上下文即独立 PR 合并；`make check-arch` 强制新包零导入 `store`、零越界写表；全量回归通过 |
| **C-B2** | **配置域与跨空间域拆包** | 依次搬迁：`definition`（空间、项目生命周期、项目定义草稿/预览/模拟/发布/版本历史、模板与升级、不可变流程版本 `project_record_flows`、工作项类型复用）→ `crossspace`（跨空间关系、授权审批、字段/流转/节点同步协调）。 | `project_record_flows` 归属清晰（定义域管不可变版本，工作项域只存选定版本与运行态）；跨空间双端授权与撤权测试全过 |
| **C-B3** | **核心强一致域拆包 + 显式 `internal/usecase/*` 编排层** | 依次拆分 `workitem`、`planning`、`review`，并在其上建立显式 `internal/usecase/*` 应用用例层（由顶层用例持有 `*sql.Tx`、保存点与重试，按写明顺序调用各领域窄操作）：<br>1. `CreateWorkItem`（含初始关联、交付物生成、任务模板、搜索同步；批量导入逐行保存点走同一主干）；<br>2. `CompleteWorkflowNode`（候选节点台账 → 评审问题/交付物/跨空间门禁 → 自动完成保存点局部回滚 → 事件产出）；<br>3. `RaiseReviewIssue` & `TrimReviewElement`（问题创建、绑定与节点门禁竞争）；<br>4. `PublishPlanDraft` & `ApplyCrossProjectSchedule`（锁后重算 `previewHash` 与跨聚合原子提交）。 | 门禁失败零半成品；自动完成受阻保留触发事实；重试不重复创建；直接调用服务与 HTTP 走同一授权路径；HTTP 与 Store 不干扰测试全过 |
| **C-B4** | **回迁 Tier C 15 个跨领域数据库触发器 + 退役上帝包（签收单 A）** | 随对应领域迁出（或单独收口提交），将 15 个 Tier C 触发器显式迁回 Go `usecase` 或 `eventkit` 并在 `0001_baseline.sql` 中删除：<br>- 空间审批通知（2）：`produce_space_access_review_notifications`、`produce_space_access_result_notification`；<br>- 跨项目节点启动（2）：`cross_project_node_starts_after_node_completion`、`cross_project_node_starts_after_task_change`；<br>- 自动化同步（4）：`records_sync_automation_date_values`、`record_plan_revisions_sync_automation_node_dates`、`records_sync_status_dwell_clock`、`record_node_attempts_sync_dwell_clock`；<br>- 目录搜索元数据（5）：`metric_boards/metric_charts/panorama_views/project_views/projects_touch_search_metadata`；<br>- 发件箱中继（2，可与 `C-C1` 协同）：`relay_event_outbox_insert`、`relay_space_event_outbox_insert`。<br>配合 Gemini 完成读侧收尾后，**正式删除 `internal/store` 上帝包与 `internal/api/server.go` 巨型 `Store` 接口**。 | **签收单 A 通过**：<br>- `internal/store` 与巨型 `api.Store` 退役；<br>- Tier C 触发器清零（Tier A 21 个与 Tier B 20 个安全护栏按盘点保留）；<br>- 空库双加载 + 函数体校验 + 全量回归 + 双世界不干扰全过；<br>- 核实单模块测试耗时达标 |

---

### Wave C：事件顺序 + 通知合并并发解耦（签收单 B）→ SQ-6 按命令族降锁（签收单 C）（约 2 周）

> **强约束**：`C-C1` 与 `C-C2` 必须合为 **签收单 B** 独立验收通过（且 Gemini 的 E5 OTel 指标已上线），**之后才允许启动 `C-C3`（SQ-6 降锁）**。

| 步骤 | 工作内容 | 关键技术要求 | 硬验收标准 |
|---|---|---|---|
| **C-C1** | **统一 `internal/eventkit` 与事件提交顺序改造（W3.4）** | 1. 拆分 `appendEventWithChanges`：`eventkit` 仅保留四项统一契约（集中事件目录 + 事务发件协议 + 发生时快照封顶与投递前复核[删旧 `payload` 兜底分支] + 幂等消费回执），所有通知/跨空间/评审业务回调彻底回归所属模块；<br>2. 在保持现有项目排他锁的前提下，将补拉订阅、Webhook 入队、自动化规则进度等水位从 `event_outbox.position`（identity）切换为可证明提交顺序的分配机制（复用 `event_relay_queue.stream_sequence`，并将串行取号段**从插入时后移至事务提交前最尾部**）；<br>3. 必须显式覆盖 4 项难点：① 批量导入逐行保存点回滚；② 跨项目写入时多个 `event_relay_streams` 行的固定锁序 `(tenant_id, scope_kind, scope_id)`；③ 补拉订阅游标切换（`event_subscription_feed.go:144`）；④ 规则与订阅启停水位衔接。 | 受控双事务测试全覆盖：反序提交、回滚造成空号、保存点回滚、规则/订阅启停临界、慢消费者、重复投递、撤权后旧正文重放拦截；对外契约保持补拉同项目提交有序、Webhook 允许乱序按 `event_id` 去重 |
| **C-C2** | **未读通知合并与标已读的独立并发串行化（W3.4 关键补漏）** | 1. 解除 [member_notification_merge.go](../backend/internal/store/member_notification_merge.go#L24) 对生产方项目排他锁的隐式依赖；<br>2. 为未读通知的匹配合并、新头插入与成员“标已读 / 全部标已读”定义**独立的细粒度串行规则**（例如按 `(tenant_id, recipient_member_id, kind)` 或明确定义的归并键确定性锁序，不依赖 `projects` 排他锁，且不与业务写锁成环）；<br>3. 编写受控双事务并发测试覆盖：同工作项双生产者并发合并、合并与单条标已读竞争、合并与全部标已读竞争、零死锁与零计数偏差。 | **签收单 B 通过**：<br>- `C-C1` + `C-C2` 全部受控双事务并发测试通过；<br>- 审计/事件/通知全量对账 100% 一致；<br>- 此时项目排他锁仍未放松，确认零行为退化 |
| **C-C3** | **SQ-6 按 4 批命令族渐进降锁（W3.5）** | 严禁一刀切，每批独立提交、双事务并发验证，并交 Gemini 跑 M 档 `single_project_50w` / `multi_project_200w` 压测与对账：<br>- **批次 1（不同既有工作项普通更新/评论/关注）**：`projects` 降 `FOR SHARE` 稳定配置与生命周期，互斥下沉至目标 `records` 行 + 乐观 `revision`，同时明确锁相关授权事实行（`project_members` / `application_project_grants` 等）并防单成员行锁热点转移；<br>- **批次 2（工作项创建与批量导入）**：`projects` `FOR SHARE`，`project_record_number_series` 独立细粒度取号 + 唯一索引防 `idempotency_keys` 竞争；<br>- **批次 3（节点流转、评审问题、交付物与多项/跨项目排期）**：节点完成与新增阻断问题争用同一门禁锁点；多项命令按 `(tenant_id, project_id, record_id)` 固定排序取锁；依赖图加边保留租户级 advisory lock 判环；<br>- **批次 4（自动化消费与跨空间写回）**：收窄 `RunNextAutomation` 与 `cross_space_sync` 锁范围，消除后台消费阻塞前台写入。 | **签收单 C 通过**（与 Gemini 联签）：<br>- 全部双事务并发竞争用例（同根冲突、不同根并行、撤权先后、配置发布互斥、提问题 vs 完成节点、图判环、幂等键竞争、通知合并 vs 标已读）全过；<br>- M 档 `single_project_50w` 与 `multi_project_200w` 死锁 = 0、意外错误 = 0、全量对账 PASS、吞吐与 p95 显著改善 |

---

### Wave D：安全边界收口、契约审计与终局联合验收（配合 Gemini Wave D，约 1–2 周）

| 步骤 | 工作内容 | 硬验收标准 |
|---|---|---|
| **C-D1** | **附件外部网盘改造的安全与撤权双口径验收（W4.2）**：审查 Gemini 实现的 `filestore` 适配器并补齐/验证安全测试——严格区分：① **撤权后申请新下载链接**（核心实时校验可见性、字段读权与绑定，必须立即拒绝）；② **使用撤权前已签发的旧链接**（按已约定约 **60 秒**短时签名有效期窗口自然失效，不混淆两种契约）；③ 失败注入（文件已落盘外部服务但核心 DB 提交失败回滚，孤儿回收可靠清理、隐藏工作项不泄露）。 | 两条撤权时间线实测通过；不干扰测试覆盖附件元数据与下载拒绝契约 |
| **C-D2** | **核心上下文 `contract` 边界审计与微服接口定稿（W4.3）**：逐一审计 `domain`/`usecase` 对外暴露的内部服务契约，确认零跨上下文传递 DB 行结构或 `*sql.Tx`（仅 `usecase` 编排层内可控使用）；核对 `ones-im-gateway` 的委托令牌 / 签名内部调用边界与未来阶段八 B 无冲突。 | 边界审计报告零阻塞项；`make check-arch` 覆盖契约层约束 |
| **C-D3** | **数据库迁移切换规范与发布校验（W4.4）**：撰写《`0001_baseline.sql` 冻结与增量迁移切换规范》（明确首个灰度/生产环境部署前冻结基线，之后切 `0002_*.sql` + Expand-Contract 零停机变更，并将 `provision-runtime.sql` 纳入发布流水线自动验证）。 | 规范文档落盘，发布校验脚本在模拟增量迁移上跑通 |
| **C-D4** | **终局端到端联合验收**：与 Gemini 共同运行串行全链路验收（成员更新带附件工作项 → 并发写入下事件按序落盘 → 统一任务框架触发自动化 → 出站隔离送达通知 → OTel 查到完整 Trace 与指标 → 撤权后申请新附件链接立即拒绝 & 核对旧短时链接 60s 失效）。 | 四张独立签收单 + 终局联验全部打勾，解除新功能冻结令 |

---

## 四、交付与审核约定

1. 每步交付写明：分支名、提交号、验证树 SHA、关键新增/变更测试名、全量回归与 `make check-arch` 结果、已知限制与证据缺口；
2. 同步更新共享进度文档 `docs/rewrite-progress.md`；
3. 不直接提交或合并 `master`，审核签收后再合入。

---

## 五、给 Codex 的首轮启动指令（Wave A，可直接粘贴）

> 请阅读 `D:\Workspace\Bubble\ones\docs\foundation-hardening-plan.md` 与 `D:\Workspace\Bubble\ones\docs\plan-codex-foundation.md`，按其中 **Wave A（C-A1、C-A2、C-A3）** 开工：
> 1. 先确认本地 `D:\Workspace\Bubble\ones\backend` 的 `master` 指向 `v0.9-pre-hardening-baseline`（`0fbf046`）且工作区干净，从 `0fbf046` 新建 worktree `D:\Workspace\Bubble\ones\backend-arch`，拉出独立分支 `refactor/foundation-arch-authz`（**严禁在 `master` 直接开发或提交**）。
> 2. 与 Gemini 并行分工：Gemini 正在做阶段 8.5 的工具链/CI/E4 测试提速试点与清扫审计，**请不要修改 `Makefile`、`scripts/task.ps1`、CI 配置、测试建库夹具，也不要清理根目录临时文件或 `.dev-worktrees`**。
> 3. 按顺序完成 Wave A 三项交付（每项单独提交，提交前持 `.regress.lock` 跑全量回归、双空库与 71 函数校验、`go vet` 和 `staticcheck U1000`）：
>    - **C-A1**：编写可重复执行的测绘工具，基于 `0fbf046` 产出 `docs/arch/dependency-map.md`、`docs/arch/table-ownership.yaml`（覆盖 178 应用表、71 函数、56 触发器、387 外键）、`docs/arch/lock-and-cursor-map.md`（含 4 条黄金链与 `member_notification_merge.go`）、以及 DDD 三件套（`ubiquitous-language.md`、`context-map.md`、`command-consistency.md`），并明确推荐 Wave B 的首个低耦合示范切片；
>    - **C-A2**：将 `internal/store` 中的工作项行可见性与字段读取 SQL 权限谓词（`record_access.go`、`record_query_sql.go`）提取为可复用结构化接口（归入 `internal/authz` 或 `internal/authzsql`，新包零导入 `store`），等价重构并通过全量回归与查询往返数核对；
>    - **C-A3**：实现基于 `go list` 的包依赖方向检查与基于 `table-ownership.yaml` 的表写归属守护测试（附两个故意违规必红的负向自测）。
> 4. 不合并 `master`，完成后列出提交号、验证树、回归结果和产出文档路径，等待进入 Sync Gate 1（Monorepo 合仓）。
