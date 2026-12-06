# Antigravity 总目标：Wave B-2 第四批（`G-B4` 读侧终极收官 `query/metrics` + `planning` 治理与工时写域切片）

本阶段在 `aster-server` `master@4fc0d7b`（已合入 `G-B1`~`G-B3`、`G-B4` `query/views` / `query/search` / `query/schedule` / `query/panorama`、`G-B5` 密集搜索 `< 400 ms` 以及 `openplatform` / `notification` / `identity` / `automation` / `crossspace`）基础上启动，**彻底不动 `aster-web`（前端已冻结）**，推进 2 条**纯后端、零业务重叠**的高价值轨道（与 Codex #1 正在并行的 `definition` 第一切片空间与治理、以及待收口的 PR #20 `importexport` / PR #22 `query/workitem` 物理文件零冲突）：

- **轨道 1**：`G-B4` 读侧最后一块拼图 **`internal/query/metrics` + `internal/api/metrics`**（拆完后 **`G-B4` 全部读侧 100% 收官**）；
- **轨道 2**：顺手扩展 Antigravity 自己在 PR #8 建立的 **`internal/domain/planning` + `internal/api/planning`**，一口气拿下**租户工作日历 + 排期团队 + 工时记录**（7 张独占写表零外部写者、13 个 `api.Store` 方法、彻底删除 3 个旧 API 文件）。

适合在 `D:\Workspace\aster\aster.code-workspace` 下用 `/swarm` 两路并行（或 `/goal` 顺序推进）；**每条轨道独立 worktree / 分支、独立 PR、各自等全部 GitHub Actions 检查（含 PG 17 全量回归）跑绿后合并 `master`**。

---

## 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-query-metrics`）：`G-B4` `internal/query/metrics`（度量查询、下钻、快照读与 CSV 导出，`G-B4` 收官）

- **分支**：基于最新 `origin/master`（至少 `4fc0d7b`）新建独立 worktree `D:\Workspace\aster\aster-server-query-metrics` 与分支 `refactor/query-metrics`。
- **目标架构与迁出清单**：
  1. 新建 L4 只读查询包 **`internal/query/metrics`**（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql`、`internal/platform/{db,errs}`。如复用 `internal/query/panorama` 中无状态的只读全景源/日历/负载投影纯逻辑，可在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记单向边 `internal/query/metrics` 到 `internal/query/panorama`（保持无环，参照 `query/schedule` 到 `query/views`）。
  2. 新建 L5 HTTP 适配器 **`internal/api/metrics`**（`SQLForbidden`，在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/metrics` 的同层边）。
  3. **严格读写隔离**：只迁出以下 **14 个纯只读查询 / 下钻 / 快照读 / CSV 导出入口**：
     - 全景度量即时查询与下钻（2）：`QueryPanoramaMetrics`、`DrilldownPanoramaMetrics`
     - 全景图表查询与下钻（2）：`QueryPanoramaMetricChart`、`DrilldownPanoramaMetricChart`
     - 项目视图图表查询与下钻（2）：`QueryProjectViewMetricChart`、`DrilldownProjectViewMetricChart`
     - 度量看板图表查询与下钻（2）：`QueryMetricBoardChart`、`DrilldownMetricBoardChart`
     - 工作项详情图表列表、查询与下钻（3）：`RecordDetailMetricCharts`、`QueryRecordDetailMetricChart`、`DrilldownRecordDetailMetricChart`
     - 快照只读与图表导出（3）：`MetricChartSnapshotHistory`、`MetricChartSnapshot`、`ExportMetricChartCSV`
  4. **写路径与摘要接缝严禁越界**：
     - 所有 CRUD 写方法（`Create/Update/Delete*MetricBoard*`、`Create/Update/Delete*MetricChart*`、`Restore*FromRecycleBin`、`UpdateMetricBoardAccess`、`RefreshMetricChartSnapshot`）以及列表/详情配置读（`MetricBoards`、`MetricBoard`、`MetricBoardAccess`、`MetricBoardRecycleBin`、`PanoramaMetricCharts`、`PanoramaMetricChart`、`ProjectViewMetricCharts`、`ProjectViewMetricChart`、`MetricBoardCharts`、`MetricBoardChart`、`*RecycleBin`）均归属 `views` 写域，**本轮全部暂留 `internal/store` 与原 API 文件不动**。
     - **自动化度量摘要保护**：实查确认 `internal/store/metric_digest_authority.go`、`metric_digest_content.go`、`metric_chart_data.go` 中的 `metricDigestChartReadFrom(ctx)` 仍被 `application_credentials.go:53`、`application_project_access.go:22`、`metric_boards.go:203` 与 `automation` 摘要调度使用；`RefreshMetricChartSnapshot` 也依赖内部图表计算辅助。请保留 `internal/store` 中上述摘要鉴权与快照刷新所需的最小内部 helper，确保自动化摘要与快照刷新集成测试 100% 不受破坏。
  5. **彻底删除与接线**：
     - **彻底删除 `api.Store` 与 `*store.Store` 中上述 14 个旧只读方法（零转发壳子）**；
     - 删除已清空的 3 个旧 API 文件：`internal/api/panorama_metric_drilldown.go`、`internal/api/record_detail_metric_charts.go`、`internal/api/metric_chart_export.go`；并从 `internal/api/panorama_metrics.go`、`internal/api/project_view_metric_charts.go`、`internal/api/metric_board_charts.go`、`internal/api/metric_chart_snapshots.go` 迁出对应的查询/下钻/快照读处理器；
     - 同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*`（`verify.go`、`read_bench.go` 等），并按需新增 `internal/testworld/metricsfixture`（在 `archguard/packages.go` 登记）供既有 `store_test` 集成测试调用。
  6. **硬验收**：
     - 全景度量（含公式、团队/工作项/子任务/个人计划负载、实际工时）、项目视图图表、10 图表度量看板、记录详情图表、快照读取、CSV 导出、双世界不干扰（含全部下钻续页游标与隐藏字段不泄露）集成测试全过；
     - SQL 往返数及热点 `EXPLAIN` 计划对照零未解释退化；
     - `make fmt-check`（外加 `gofmt -l .` 零输出）、`vet`、`lint`、`docs-check`、`check-contracts`、`check-arch`、`test-unit`、定向 PG 17 集成测试与 S 档 `make bench-fast`（33 项无退化）全过；
     - 推分支创建正式 PR（不要 Draft），等 GitHub Actions 8/8 检查全绿后合并 `master`。

---

## 轨道 2（独立 worktree `D:\Workspace\aster\aster-server-planning-gov`）：`C-B3` 前置扩展 `internal/domain/planning`（租户工作日历 + 排期团队 + 工时记录）

- **分支**：基于最新 `origin/master`（至少 `4fc0d7b`）新建独立 worktree `D:\Workspace\aster\aster-server-planning-gov` 与分支 `refactor/domain-planning-governance`。
- **独占写表（7 张 `planning` 归属表，`table-ownership.yaml`）**：
  1. `tenant_work_calendar_revisions`
  2. `tenant_planning_teams`
  3. `tenant_planning_team_members`
  4. `tenant_planning_team_departments`
  5. `tenant_planning_team_spaces`
  6. `tenant_planning_team_events`
  7. `work_time_entries`
  *(源码实查已确认：除本切片所属的 `tenant_work_calendar.go`、`planning_teams.go`、`work_time_entries.go` 外，全仓其余 `internal/store` 生产文件对这 7 张表的直接 SQL 写入为 **0**！)*
- **目标架构与迁出清单**：
  1. 直接扩展 L3 **`internal/domain/planning`**（`archguard` 强制 `SQLOwned, owner: "planning"`，**零导入 `internal/store`**）与 L5 **`internal/api/planning`**（`SQLForbidden`），复用 Antigravity 在 PR #8 已建好的区域节假日查询逻辑（`platform_holiday_calendars`），消除 `tenant_work_calendar.go` 经 `store` 绕回 `planning` 的间接路径。
  2. 迁出以下 **13 个 `api.Store` 方法**与对应源码锚点（`tenant_work_calendar.go`、`planning_teams.go`、`my_work_time.go`、`work_time_entries.go`、`work_time_entry_model.go`、`work_time_summary.go`、`work_time_summary_model.go`、`work_time_daily_limit.go`、`work_time_tracking.go`、`record_node_work_time.go`）：
     - **租户工作日历（3）**：`TenantWorkCalendar`、`UpdateTenantWorkCalendar`、`PreviewTenantWorkCalendar`
     - **排期团队（4）**：`PlanningTeams`、`PlanningTeam`、`CreatePlanningTeam`、`UpdatePlanningTeam`
     - **工时记录与汇总（6）**：`MyWorkTime`、`ListWorkTimeEntries`、`WorkTimeSummary`、`CreateWorkTimeEntry`、`UpdateWorkTimeEntry`、`VoidWorkTimeEntry`
  3. **过渡接缝规则（`archguard` 铁律）**：
     - 实查确认 `work_time_entries.go:152` 写共享幂等收据（`idempotency_keys`，由 PR #6 M4 统一）并在 `work_time_entries.go:396` 调用 `appendEvent` 记录 `work_time_entry.*` 审计/事件；
     - 参照 `internal/domain/notification` 与 `internal/domain/automation` 样板，由 `internal/domain/planning` 定义窄事务内协作者接口（如 `WorkTimeCollaborators`：在调用方 `*sql.Tx` 内委派工作项/项目授权加载、`idempotency_keys` 收据认领与 `appendEvent` 发件），由 L5 组合根（`cmd/ones/main.go`、`internal/api/planning_composition.go`、`internal/testworld/planningfixture`）注入 `*store.Store`；
     - 若仍有尚未拆出的排期核心（`record_plan_schedule.go` 等）需要读取租户工作日历或工作项工时，保留只读 `SELECT` 或在 L2 共享纯类型（严禁 `internal/store` 反向导入 `internal/domain/planning`，且严禁保留任何对上述 7 张表的生产写 SQL）。
  4. **彻底删除与接线**：
     - **彻底删除 `api.Store` 与 `*store.Store` 中上述 13 个旧方法（零转发壳子）**；
     - **彻底删除已清空的 3 个旧 API 文件**：`internal/api/work_calendar.go`、`internal/api/planning_teams.go`、`internal/api/work_time_entries.go`；
     - 同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*` 并新增 `internal/testworld/planningfixture`（在 `archguard/packages.go` 登记）供既有 `store_test` / `api_test` 调用；
     - 确认 `internal/store` 生产代码对上述 7 张 `planning` 表的 `INSERT`/`UPDATE`/`DELETE` 为 **0**。
  5. **硬验收**：
     - 租户工作日历（含节假日联动预览、不自动重排既有排期）、排期团队（含部门/成员/空间可见性与审计事件）、工时记录（含幂等键冲突/重试、单日上限校验、节点工时归属、作废乐观版本与 `MyWorkTime` 汇总）及双世界不干扰集成测试全过；
     - `make fmt-check`（外加 `gofmt -l .` 零输出）、`vet`、`lint`、`docs-check`、`check-contracts`、`check-arch`、`test-unit` 与定向 PG 17 集成测试全过；
     - 推分支创建正式 PR（不要 Draft），等 GitHub Actions 8/8 检查全绿后合并 `master`。

---

## 并行隔离铁律（与 Codex #1 `definition` 空间切片零冲突）

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁触碰以下并行文件与冻结禁区**：
   - **Codex #1 (`definition` 空间与治理切片)**：`internal/store/space*.go`（不含 `panorama_space_workload*`）、`internal/store/business_line_node_grants.go`、`internal/store/permission_group_*usage*.go`、`internal/api/space*.go`、`internal/api/business_line*.go`、`internal/domain/definition/**`、`internal/api/definition/**`、`internal/definitionkit/**`；
   - **在途 PR #20 (`importexport`) 与 PR #22 (`query/workitem`)**：`internal/store/record_import_*`、`internal/store/record_query*`、`internal/store/cross_project_record_*`、`internal/store/record_export*`、`internal/api/record_import.go`、`internal/api/record_query.go`、`internal/api/cross_project_record_query.go`；
   - **冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. 轨道 1 与轨道 2 各自使用独立 worktree，**禁止在 `D:\Workspace\aster\aster-server` 主目录同时并发改文件**；后合入的一方合并前先干净同步最新 `origin/master`（含先合入的另一条轨道或 PR #20/#22）、核对 `gofmt -l .` 零输出并跑绿 CI 后再合并。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入高熵假密钥触发 `gitleaks`。
5. 若既有其他域的 `*_test.go` 直接调用被删除的 27 个旧方法，允许仅将其测试夹具调用改接 `metricsfixture` / `planningfixture`，不改其他域生产代码。

---

## 给新 Antigravity 会话的启动指令（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b2-batch4.md` 并严格按其中轨道 1、轨道 2 与并行隔离铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `4fc0d7b`，严禁触碰 `aster-web` 以及 Codex #1 正在进行的 `definition` 空间切片与在途 `importexport` / `query/workitem` 文件。
> 2. 为两条轨道分别创建独立 worktree 并行推进（可用 `/swarm` 两路并行或顺序完成）：
>    - 轨道 1（`D:\Workspace\aster\aster-server-query-metrics`，分支 `refactor/query-metrics`）：拆出 L4 `SQLReadOnly` `internal/query/metrics` 与 L5 `internal/api/metrics`，迁出 14 个纯读度量查询/下钻/快照读/CSV 导出方法（严守读写隔离，保留 `metric_digest_authority` 与写侧 CRUD 不动），彻底删除 14 个旧 `api.Store` / `*store.Store` 方法及 3 个已清空旧 API 文件（零转发壳子），完成 `G-B4` 读侧全部收官。
>    - 轨道 2（`D:\Workspace\aster\aster-server-planning-gov`，分支 `refactor/domain-planning-governance`）：扩展 L3 `SQLOwned (owner: "planning")` `internal/domain/planning` 与 L5 `internal/api/planning`，迁出租户工作日历（3）、排期团队（4）、工时记录与汇总（6）共 13 个方法及 7 张 `planning` 独占写表（工时幂等收据与事件走 L5 事务内协作者），彻底删除 13 个旧 `api.Store` / `*store.Store` 方法及 `work_calendar.go` / `planning_teams.go` / `work_time_entries.go` 三个旧 API 文件（零转发壳子），确保 `internal/store` 对这 7 张表生产写路径清零。
> 3. 每条轨道过全套本地门禁（含 `gofmt -l .` 零输出、`check-arch`、`check-contracts`、定向 PG 17 集成测试，轨道 1 另跑 S 档 `bench-fast`），推分支开正式 PR，等 GitHub Actions 8/8 全绿后各自合并 `master`（后合入的一方先干净同步最新 `origin/master` 再过 CI），全部完成后汇总 PR 链接、删旧方法清单与验证结论汇报给我。
