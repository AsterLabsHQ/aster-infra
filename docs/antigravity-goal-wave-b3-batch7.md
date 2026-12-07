# Antigravity 总目标：Wave B-3 第七批（`eventkit` 全量收官 + `workitem` 第一/二切片）

本阶段在 `aster-server` `master@2bf4ecc`（`G-B4` 6/6、`C-B1`、`C-B2` 含 `definition` 34/34 表全部收官；全仓 131/178 张应用表独立，`api.Store` 遗留方法降至 93 个）基础上正式进入 **Wave B-3（`C-B3` 核心写域攻坚）**，**彻底不动 `aster-web`（前端已冻结）**。

本批采用**两波三轨道（Phase 1 两路零冲突并行 → Phase 2 接续扩充 `domain/workitem`）**，先收官全仓公共事件底座 `eventkit` 并剥离 `workitem` 外围协作/附件/角色默认绑定与关联关系/本地关联视图，一口气再拿下 **16 张表（9 + 6 + 1）、砍掉 24 个 `api.Store` 方法与 9 个旧 API 文件**，为后续最终两大战役（`workitem` 核心状态机 + `planning` 核心排期引擎）大幅清障减重：

- **Phase 1 并行 · 轨道 1（优先合入）**：`eventkit` 全量收官（9 张表、`cmd/ones/event_workers.go` 与 OTel `EventBacklogSnapshot` 彻底脱离 `*store.Store`，`internal/store` 对全部 9 张 `eventkit` 表写路径清零）
- **Phase 1 并行 · 轨道 2（与轨道 1 零冲突并行）**：`workitem` 第一切片（评论 + 关注 + 附件 + 项目角色默认绑定；新建 L2 `internal/workitemkit`、L3 `internal/domain/workitem`、L5 `internal/api/workitem`、`workitemfixture`；6 张表、12 个 `api.Store` 方法、删 4 个旧 API 文件，并让 `domain/definition` 直连 `domain/workitem` 的角色默认绑定）
- **Phase 2 接续（基于轨道 1+2 合入后的最新 `origin/master`）· 轨道 3**：`workitem` 第二切片（关联关系 `record_links` + 本地关联视图读写/候选/挂载调整；1 张表、12 个 `api.Store` 方法、删 5 个旧 API 文件）

本批全部合入后，全仓将推进至 **147 / 178 张应用表独立（82.6%）**（13 个领域已有 **11 个 100% 收官**），`api.Store` 遗留方法从 **93 → 69（累计清除 82.6%）**，只剩最后两大核心状态机（`workitem` 核心 13 表 + `planning` 排期核心 18 表）与 `C-B4` 触发器/用例收尾。

---

## Phase 1 · 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-eventkit`）：`eventkit` 全量写权与事件管道收官

- **分支**：基于最新 `origin/master`（至少 `2bf4ecc`）新建独立 worktree `D:\Workspace\aster\aster-server-eventkit` 与分支 `refactor/domain-eventkit`。
- **独占写表（全部 9 张 `eventkit` 表，`table-ownership.yaml`）**：
  1. `audit_events`
  2. `event_outbox`
  3. `event_relay_queue`
  4. `event_relay_streams`
  5. `event_projection_inbox`
  6. `event_projection_counts`
  7. `event_projection_partition_offsets`
  8. `event_projection_quarantine`
  9. `space_event_outbox`（已归 `internal/eventkit/outbox.go`）
- **源码锚点（共 7 个文件，仅 ~836 行）**：
  - `internal/store/events.go`（`INSERT INTO audit_events` + `INSERT INTO event_outbox` + OTel `event_outbox.append` span）
  - `internal/store/event_relay.go`、`internal/store/event_projection.go`、`internal/store/event_projection_offsets.go`、`internal/store/event_projection_rebuild.go`、`internal/store/event_pipeline_inspection.go`、`internal/store/event_backlog_metrics.go`
  - 进程入口：`cmd/ones/event_workers.go`、`cmd/ones/main.go:177`（`EventBacklogSnapshot`）、`cmd/ones/main.go:231,233`（`runEventRelay`、`runEventProjection`、`rebuildEventProjection`、`inspectEventPipeline`）
- **架构与接缝规则（`archguard` 铁律）**：
  1. 扩展已有 L2 **`internal/eventkit`**（`SQLOwned, owner: "eventkit"`，**零导入 `internal/store`**），新建 `*eventkit.Service`（使用 `internal/platform/db`、`internal/platform/telemetry`、`internal/eventbus`、`internal/kafkaevents`）：
     - 完整迁入事件中继租约队列（`event_relay_queue`）、Broker 投影消费者/分区偏移/隔离队列/投影重建（`event_projection_*`）、管道巡检（`InspectEventPipeline`）与 OTel 积压指标（`EventBacklogSnapshot`）；
     - **消除 L2 循环依赖**：`event_backlog_metrics.go` 原引用 `automationkit.EventOriginSQL`，因 `automationkit` 已单向依赖 `eventkit`，请将 `EventOriginSQL` 常量下沉至 `internal/eventkit` 并在 `internal/automationkit` 保留常量别名（零环、零重复）；
     - 新增 `eventkit.AppendProjectAuditAndOutboxTx(ctx, tx, entry)`（完整保留 `INSERT INTO audit_events`、`INSERT INTO event_outbox` 与原 OTel `event_outbox.append` producer span），让 `internal/store/events.go` 的 `appendProjectEventWithChanges` 委托调用它，**暂保留 `events.go` 内的 `snapshotCustomerEvent` 及 4 类通知 / `crossspace` 事务内联动直至 `C-B4` 收敛**；
  2. 将 `cmd/ones/event_workers.go` 与 `cmd/ones/main.go` 的 5 处事件运行/巡检/积压指标入口全部切至 `*eventkit.Service`，`cmd/ones/event_workers.go` **彻底移除对 `internal/store` 的导入**；
  3. **确认 `internal/store` 生产代码对全部 9 张 `eventkit` 表的直接 `INSERT`/`UPDATE`/`DELETE` 清零**（严禁修改 `0001_baseline.sql` 中的 `event_relay_streams` 相关触发器，留待 `C-B4`）；
  4. 本轨道不触碰 `internal/api/record_lifecycle.go`（`RecordHistory` 读接口留给后续 `workitem` 核心切片），与轨道 2 零文件重叠。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成测试（`./internal/eventkit`、`./cmd/ones`、原 `internal/store` 全部事件中继/投影/重建/巡检/积压指标测试）+ GitHub Actions 8/8 全绿后**优先合入 `master`**，随即清理本轨道 worktree 与本地分支。

---

## Phase 1 · 轨道 2（独立 worktree `D:\Workspace\aster\aster-server-workitem-collab`）：`workitem` 第一切片（评论、关注、附件、角色默认绑定）

- **分支**：基于最新 `origin/master`（至少 `2bf4ecc`）新建独立 worktree `D:\Workspace\aster\aster-server-workitem-collab` 与分支 `refactor/domain-workitem-collab`（与轨道 1 零文件重叠，可同步并行推进；若轨道 1 先合入，合前干净同步最新 `origin/master`）。
- **独占写表清零目标（6 张 `workitem` 表，`internal/store` 生产写入清零）**：
  1. `record_comments`
  2. `record_comment_mentions`
  3. `record_followers`
  4. `project_attachments`
  5. `project_role_default_binding_members`
  6. `project_role_default_binding_revisions`
  *(注：`CreateRecordComment` 同事务写入的 `idempotency_keys` 同样归 `workitem` 所有，可直接由 `internal/domain/workitem` 合法写入。)*
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 12 个方法（零转发壳子）**：
  - **评论与 @ 提及（5）**：`RecordComments`、`RecordComment`、`CreateRecordComment`、`UpdateRecordComment`、`DeleteRecordComment`
  - **关注关系（3）**：`RecordFollowers`、`SetRecordFollower`、`FollowedRecords`
  - **项目工作项附件（2）**：`UploadWorkItemAttachment`、`DownloadWorkItemAttachment`
  - **项目角色默认成员绑定（2）**：`ProjectRoleDefaultBindings`、`ReplaceProjectRoleDefaultBindings`
- **待删除的 4 个旧 `internal/api/*.go` 文件**：
  - `internal/api/record_comments.go`、`internal/api/record_followers.go`、`internal/api/record_attachments.go`、`internal/api/project_role_default_bindings.go`
- **源码锚点（Store 侧）**：
  - `record_comments.go`、`record_comment_writes.go`、`record_comment_mentions.go`、`record_followers.go`、`record_attachment_store.go`、`record_attachment_fields.go`（`claim/unclaim` 写 SQL 迁入 `domain/workitem`）、`project_role_default_bindings.go`
- **架构与接缝规则（`archguard` 铁律）**：
  1. 新建 L2 零 SQL 共享契约包 **`internal/workitemkit`**（在 `internal/archguard/packages.go` 按 L2 `SQLForbidden` 登记；若需引用 `internal/authz`，在 `sameLayerEdges` 显式登记 `internal/workitemkit` 到 `internal/authz`），定义：
     - `AttachmentClaimWriter`（承接 `internal/store/record_attachment_fields.go:141` 在工作项创建/更新时对 `project_attachments` 的绑定认领，经 `store.WithWorkItemWriter(...)` 注入）；
     - `RoleDefaultBindingsWriter`（承接 `ClearProjectRoleDefaultMemberTx` 与定义发布期失效绑定裁剪，**直接将 `internal/api/definition_composition.go` 中的 `WithProjectRoleDefaultCollaborator` 与 `ClearProjectRoleDefaultMember` 改连 `domain/workitem`**，消掉两处 `store` 桥接！）；
  2. 新建 L3 **`internal/domain/workitem`**（`SQLOwned, owner: "workitem"`，**零导入 `internal/store`**），完整迁入上述 12 个读写命令与 2 个内部写契约：
     - 评论创建/编辑/删除同步搜索索引**直连 `domain/search`（`searchkit.Writer.SyncRecordComment`）**；
     - 评论 @ 提及与关注事件通知通过既有 `notificationkit` / L5 项目事件协作者保持 100% 等价语义；
     - `CreateRecordComment` 完整保留幂等键 `idempotency_keys` 事务内回放语义与双世界不干扰行/字段可见性校验；
  3. 新建 L5 **`internal/api/workitem`**（`SQLForbidden`，在 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/workitem` 的同层边），删除 4 个旧 `internal/api/*.go` 文件；新增 **`internal/testworld/workitemfixture`** 供既有测试调用；
  4. **确认 `internal/store` 生产代码对上述 6 张 `workitem` 表的直接 SQL 写入清零**；本轨道严禁触碰 `links.go`、`link_replacement.go`、`record_link*.go`、`record_related_view*.go`、`records.go` 核心读写与任何 `planning` 文件。
- **硬验收**：评论 CRUD + 幂等重放 + @ 提及通知 + 评论搜索索引、关注/取消关注/我关注的列表、附件上传/下载/归属认领、角色默认绑定读写/成员移除联动/定义发布裁剪及双世界不干扰集成测试 + 7 项本地门禁 + `gofmt -l .` 零输出 + GitHub Actions 8/8 全绿后合入 `master`，随即清理本轨道 worktree 与本地分支。

---

## Phase 2 · 轨道 3（基于轨道 1+2 合入后的最新 `origin/master`，独立 worktree `D:\Workspace\aster\aster-server-workitem-links`）：`workitem` 第二切片（关联关系 `record_links` 与本地关联视图）

> **前置条件**：必须在 Phase 1 的轨道 1（`eventkit`）与轨道 2（`workitem` 第一切片）**均已合入 `origin/master`** 后，基于最新 `origin/master` 启动，确保直接复用已建好的 `internal/workitemkit`、`internal/domain/workitem`、`internal/api/workitem` 与 `workitemfixture`，零冲突演进。

- **分支**：基于合并轨道 1+2 后的最新 `origin/master` 新建独立 worktree `D:\Workspace\aster\aster-server-workitem-links` 与分支 `refactor/domain-workitem-links`。
- **独占写表清零目标（1 张 `workitem` 表，`internal/store` 生产写入清零）**：
  - `record_links`（原 `links.go:131,190`、`link_replacement.go:156`）
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 12 个方法（零转发壳子）**：
  - **基础关联 CRUD 与替换（4）**：`ListRecordLinks`、`CreateLink`、`DeleteLink`、`ReplaceLink`
  - **候选与新建选项（2）**：`ListRecordLinkCandidates`、`LocalRelatedViewCreateOptions`
  - **本地关联视图挂载、调整与批量关联（4）**：`PreviewLocalRelatedViewAttach`、`ConfirmLocalRelatedViewAttach`、`CreateRecordLinkFromView`、`BatchCreateRecordLinksFromView`
  - **本地关联视图读写查询（2）**：`ReadRecordRelatedView`、`QueryRecordRelatedView`
- **待删除的 5 个旧 `internal/api/*.go` 文件**：
  - `internal/api/record_links.go`、`internal/api/record_link_candidates.go`、`internal/api/record_link_view_create_options.go`、`internal/api/record_related_view_attach.go`、`internal/api/record_related_view_read.go`
  - *(注：`internal/api/related_view_source_filters.go` 如仅被上述 5 个文件使用则同步迁入 `internal/api/workitem` 并删除，若仍被 `internal/api/views` 或其他包复用则保留共享。)*
- **源码锚点（Store 侧，~3,600 行）**：
  - `links.go`、`link_replacement.go`、`link_replacement_receipt.go`、`record_link_candidates.go`、`record_link_query.go`、`record_link_views.go`、`record_link_view_commands.go`、`record_link_view_create_options.go`、`record_link_view_attach_preview.go`、`record_related_view_*.go`、`related_view_source_workflow.go`
- **架构与接缝规则（`archguard` 铁律）**：
  1. 在 **`internal/workitemkit`** 扩展 `LinkWriter` 接口（经 `store.WithWorkItemWriter(...)` 反向注入，承接尚未拆出的 `records.go` / `task_templates.go` / `record_plan_deliverable_generation.go` 在事务内创建/删除 `record_links` 及层级环校验），从而保证 **`internal/store` 生产代码对 `record_links` 的直接 SQL 写入彻底清零**；
  2. 扩展 L3 **`internal/domain/workitem`**（`SQLOwned, owner: "workitem"`，**零导入 `internal/store`**）与 L5 **`internal/api/workitem`**（`SQLForbidden`），同步扩展 `workitemfixture`；
  3. 仅对 `record_related_view_attach_adjustment.go:291` 调 `updateRecordInTransaction` 及层级关系/事件回调留极窄的 L5 事务协作者（待 Batch 8 `workitem` 核心状态机迁入 `domain/workitem` 后原地直调消除）；
  4. 严格保持 `ReplaceLink` 幂等键（`idempotency_keys`）、父子层级无环与基数上限校验、字段可见性对关联目标/候选与本地关联视图筛选的非干扰不变量，以及 396 条 HTTP 路由注册 SHA-256 100% 不变。
- **硬验收**：关联 CRUD/替换幂等/层级环与基数约束、候选查询、本地关联视图读/查询/选项/挂载预览/确认调整/批量关联、双世界不干扰集成测试 + 7 项本地门禁 + `gofmt -l .` 零输出 + S 档 `make bench-fast` + 确认 `internal/store` 对 `record_links` 直接 SQL 写入清零 + GitHub Actions 8/8 全绿后合入 `master`，随即清理临时 worktree 与本地已合分支。

---

## 并行隔离与交付铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. **两波严格隔离**：
   - Phase 1（轨道 1 `eventkit` 与轨道 2 `workitem-collab`）物理隔离，分别使用独立 worktree，绝不在 `D:\Workspace\aster\aster-server` 主目录并发修改；
   - Phase 2（轨道 3 `workitem-links`）**必须等轨道 1 与轨道 2 均已合入 `origin/master` 后再切出 worktree 启动**；
   - 每条轨道合入后清理各自临时 worktree 与本地分支，保证最终 `aster-server` 主仓干净对齐 `origin/master`。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入触发 `gitleaks` 的高熵假密钥。
5. 若既有其他域的 `*_test.go` 直接调用本批删除的 24 个旧 `Store` 方法，仅允许将其测试夹具调用改接 `workitemfixture`（或 `eventkit`），不改其他域生产代码。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

### 推荐方式：单窗口按 Phase 1（`/swarm` 双路并行）→ Phase 2（主线收官）连续跑完

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b3-batch7.md` 并严格按其中 Phase 1（轨道 1、轨道 2）→ Phase 2（轨道 3）及隔离交付铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `2bf4ecc`，严禁触碰 `aster-web` 与任何冻结基础设施文件（`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`）。
> 2. **先执行 Phase 1（两路零冲突并行，使用 `/swarm` 开两个独立 worktree）**：
>    - 轨道 1（`D:\Workspace\aster\aster-server-eventkit`，分支 `refactor/domain-eventkit`）：扩展 L2 `internal/eventkit`（`SQLOwned, owner: "eventkit"`，零导入 `internal/store`），迁入事件中继、投影消费/偏移/隔离/重建、管道巡检、`EventBacklogSnapshot`（将 `EventOriginSQL` 下沉至 `eventkit` 避免 L2 循环依赖）以及 `AppendProjectAuditAndOutboxTx`，将 `cmd/ones/event_workers.go` 与 `cmd/ones/main.go` 事件入口全部切离 `*store.Store`，确认 `internal/store` 对全部 **9 张 `eventkit` 表**直接 SQL 写入清零；过本地门禁与 PG 17 测试，推 PR 等 8/8 CI 全绿后**优先合入 `master`** 并清理 worktree。
>    - 轨道 2（`D:\Workspace\aster\aster-server-workitem-collab`，分支 `refactor/domain-workitem-collab`）：新建 L2 `internal/workitemkit` + L3 `internal/domain/workitem` + L5 `internal/api/workitem` + `workitemfixture`，迁出 12 个评论/关注/附件/项目角色默认绑定方法（彻底删旧 12 方法与 4 个旧 API 文件；通过 `workitemkit` 承接附件认领并让 `domain/definition` 直连 `domain/workitem` 的角色默认绑定；评论索引直连 `domain/search`），确认 `internal/store` 对 `record_comments`、`record_comment_mentions`、`record_followers`、`project_attachments`、`project_role_default_binding_members`、`project_role_default_binding_revisions` 共 6 张表直接 SQL 写入清零；轨道 1 合入后干净同步 `origin/master`，过本地门禁与 PG 17 测试，推 PR 等 8/8 CI 全绿后合入 `master` 并清理 worktree。
> 3. **Phase 1 两条轨道全部合入 `origin/master` 后，再启动 Phase 2 轨道 3**（基于最新 `origin/master` 新建 `D:\Workspace\aster\aster-server-workitem-links`，分支 `refactor/domain-workitem-links`）：
>    - 扩展 `internal/workitemkit`（`LinkWriter`）、`internal/domain/workitem`、`internal/api/workitem` 与 `workitemfixture`，迁出 12 个关联关系与本地关联视图方法（`ListRecordLinks`、`CreateLink`、`DeleteLink`、`ReplaceLink`、`ListRecordLinkCandidates`、`LocalRelatedViewCreateOptions`、`PreviewLocalRelatedViewAttach`、`ConfirmLocalRelatedViewAttach`、`CreateRecordLinkFromView`、`BatchCreateRecordLinksFromView`、`ReadRecordRelatedView`、`QueryRecordRelatedView`），彻底删旧 12 方法与 5 个旧 API 文件，确认 `internal/store` 对 `record_links` 直接 SQL 写入清零；
>    - 过本地 7 项门禁、PG 17 集成回归、S 档 `make bench-fast` 与 GitHub Actions 8/8 全绿后合入 `master`，清理临时 worktree 与本地已合分支。
> 4. 全程统一使用提交作者 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；全部完成后汇总 3 个 PR 链接、24 个删旧方法清单，以及 `internal/store` 对 9 张 `eventkit` 表与 7 张 `workitem` 表写路径清零审计结论汇报给我。
