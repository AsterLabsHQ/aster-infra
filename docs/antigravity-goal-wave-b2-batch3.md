# Antigravity 总目标：Wave B-2 第三批（纯后端读侧：`query/workitem` + `query/panorama`）

本阶段在 `aster-server` `master@8100c20`（已合入 `G-B1`、`G-B2`、`G-B3` OTel、`G-B4` `query/views` / `query/search` / `query/schedule`、`G-B5` 密集搜索 `< 400 ms` 以及 Codex `openplatform` / `notification` / `identity`）基础上启动，**彻底不动 `aster-web`（前端已冻结）**，专注推进 2 条**纯后端、零业务冲突**的 `G-B4` 读侧轨道（与 Codex #1 正在并行的 `importexport` 及 Codex #2 正在收尾的 `automation` PR #19 物理文件零重叠）。

适合在 `D:\Workspace\aster\aster.code-workspace` 下用 `/swarm` 两路并行（或 `/goal` 顺序推进）；**每条轨道独立 worktree / 分支、独立 PR、各自等全部 GitHub Actions 检查（含 PG 17 全量回归）跑绿后合并 `master`**。

---

## 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-query-workitem`）：`G-B4` `internal/query/workitem`（工作项单项目列表/查询、跨项目查询与记录导出）

- **分支**：基于最新 `origin/master`（至少 `8100c20`）新建独立 worktree `D:\Workspace\aster\aster-server-query-workitem` 与分支 `refactor/query-workitem`。
- **目标架构与迁出清单**：
  1. 新建 L4 只读查询包 **`internal/query/workitem`**（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql`、`internal/platform/{db,errs}`。
  2. 新建 L5 HTTP 适配器 **`internal/api/workitemquery`**（`SQLForbidden`，命名与未来写侧 `internal/api/workitem` 明确区分；在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/workitemquery` 的同层边）。
  3. 迁出 3 个核心只读查询与导出入口（对应 4 条 HTTP 路由，见 `authorization_http_routes.go:498-513`）：
     - `QueryRecords`（`GET /open/v1/projects/{projectId}/records`、`POST /open/v1/projects/{projectId}/records:query`）
     - `QueryRecordsAcrossProjects`（`POST /open/v1/records:query`）
     - `ExportRecords`（`POST /open/v1/projects/{projectId}/records:export`）
  4. **源码锚点**：
     - Store 侧：`record_query.go`、`record_query_sql.go`、`record_query_filter.go`、`record_query_cursor.go`、`record_query_business_lines.go`、`cross_project_record_access.go`、`cross_project_record_query.go`、`cross_project_record_page.go`、`cross_project_record_sort.go`、`record_export.go`；
     - API 侧：`internal/api/record_query.go`、`internal/api/cross_project_record_query.go` 以及 `internal/api/record_batch.go` 中的 `exportRecords` 处理器（`record_batch.go` 中其余批量写接口保持不动！）。
     - **过渡期共享纯辅助提醒**：源码实查发现 `record_query_sql.go` / `record_query_cursor.go` 中少量纯构建辅助（如 `recordQueryChecksum`、`recordQueryStatement`）仍被尚未拆出的 `metrics` / `crossspace` / `related_view` 复用；请在 `internal/store` 仅保留最小共享 helper 或抽至无 SQL 辅助包，**严禁在 `store.Store` 保留任何 `QueryRecords` / `QueryRecordsAcrossProjects` / `ExportRecords` 转发壳子**。
  5. **彻底删除与接线**：
     - 删除 `api.Store` 与 `*store.Store` 中的旧 `QueryRecords`、`QueryRecordsAcrossProjects`、`ExportRecords` 方法（**零转发壳子**），删除旧 `internal/api/record_query.go` 与 `internal/api/cross_project_record_query.go`；
     - 同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*`（`verify.go`、`read_bench.go` 等），并按需新增 `internal/testworld/workitemqueryfixture`（在 `archguard/packages.go` 登记）供既有 `store_test` 集成测试调用。
  6. **硬验收**：
     - 单项目列表/筛选/公式排序/业务线筛选、跨项目映射查询、CSV/XLSX 记录导出、双世界不干扰（含全部续页游标与隐藏字段不泄露）集成测试全过；
     - SQL 往返数及热点 `EXPLAIN` 计划对照零未解释退化；
     - `make fmt-check`（外加 `gofmt -l .` 零输出）、`vet`、`lint`、`docs-check`、`check-contracts`、`check-arch`、`test-unit`、定向 PG 17 集成测试与 S 档 `make bench-fast`（33 项无退化）全过；
     - 推分支创建正式 PR（不要 Draft），等 GitHub Actions 8/8 检查全绿后合并 `master`。

---

## 轨道 2（独立 worktree `D:\Workspace\aster\aster-server-query-panorama`）：`G-B4` `internal/query/panorama`（全景视图只读查询、工时时间线、导航读与源选项读）

- **分支**：基于最新 `origin/master`（至少 `8100c20`）新建独立 worktree `D:\Workspace\aster\aster-server-query-panorama` 与分支 `refactor/query-panorama`。
- **目标架构与迁出清单**：
  1. 新建 L4 只读查询包 **`internal/query/panorama`**（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql`、`internal/platform/{db,errs}`。
  2. 新建 L5 HTTP 适配器 **`internal/api/panorama`**（`SQLForbidden`，在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/panorama` 的同层边）。
  3. **严格读写隔离**：只迁出以下 **5 个纯只读查询入口**（对应 5 条 HTTP 路由）：
     - `QueryPanoramaView`（`POST /open/v1/panorama-views/{viewId}/records:query`）
     - `QueryPanoramaWorkloadTimeline`（`POST /open/v1/panorama-views/{viewId}/workload-timeline:query`）
     - `QuerySpaceWorkloadTimeline`（`POST /open/v1/spaces/{spaceId}/workload-timeline:query`）
     - `PanoramaWorkloadNavigation`（`GET /open/v1/spaces/{spaceId}/workload-navigation`）
     - `PanoramaWorkloadSourceOptions`（`GET /open/v1/projects/{projectId}/workload-source-options`）
     - **写路径绝不放进 L4 `SQLReadOnly`**：`Create/Update/DeletePanoramaView`、`UpdatePanoramaViewAccess`、`UpdatePanoramaViewMembership`、`RestorePanoramaViewFromRecycleBin`、`Pin/UnpinPanoramaWorkloadView`、`SetPanoramaWorkloadNavigation` 以及所有度量看板/图表 CRUD 与快照刷新写路径均归属 `views` 写域，**本轮全部暂留 `internal/store` 与原 API 文件不动**。
     - **度量聚合与下钻留待下一批 `internal/query/metrics`**：`QueryPanoramaMetrics`、`DrilldownPanoramaMetrics` 以及全景/项目视图/度量看板/记录详情图表查询、下钻、快照历史与 CSV 导出留待 Batch 4 `query/metrics` 统一拆出（与本轨道边界清晰）。
  4. **源码锚点**：
     - Store 侧：`panorama_view_query.go`、`panorama_view_operations.go`、`panorama_view_read_membership.go`、`panorama_view_scoped_mappings.go`、`panorama_view_scoped_sources.go`、`panorama_record_read_revision.go`、`panorama_source_catalog.go`、`panorama_planning_teams.go`、`panorama_space_workload_sources.go`、`panorama_space_workload_timeline.go`、`panorama_workload_navigation.go`、`panorama_workload_source_options.go`、`panorama_workload_timeline.go`、`panorama_workload_timeline_cursor.go`、`panorama_workload_timeline_node_filters.go`、`panorama_workload_timeline_node_tasks.go`、`panorama_workload_timeline_projection.go`、`panorama_workload_view_defaults.go`（其中仍被未拆出的 `panorama_views.go` / `panorama_view_metrics.go` 复用的最小只读配置加载或类型 helper 请按需在 `internal/store` 保留最小份，避免循环依赖）；
     - API 侧：`internal/api/panorama_workload_timeline.go`、`internal/api/panorama_workload_source_options.go`、`internal/api/panorama_views.go` 中的 `queryPanoramaView`、`internal/api/panorama_workload_navigation.go` 中的 `panoramaWorkloadNavigation`。
  5. **彻底删除与接线**：
     - 删除 `api.Store` 与 `*store.Store` 中上述 5 个只读方法（**零转发壳子**），删除已清空的旧 `internal/api/panorama_workload_timeline.go` 与 `internal/api/panorama_workload_source_options.go`；
     - 同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*`（`verify.go`、`read_bench.go`），按需新增 `internal/testworld/panoramafixture`（在 `archguard/packages.go` 登记）供既有 `store_test` 集成测试调用。
  6. **硬验收**：
     - 全景视图查询、全景/空间工时时间线、未排期/筛选/节点任务、导航读、源选项、双世界不干扰（含全部续页游标）集成测试全过；
     - SQL 往返数及热点 `EXPLAIN` 计划对照零未解释退化；
     - `make fmt-check`（外加 `gofmt -l .` 零输出）、`vet`、`lint`、`docs-check`、`check-contracts`、`check-arch`、`test-unit`、定向 PG 17 集成测试与 S 档 `make bench-fast`（33 项无退化）全过；
     - 推分支创建正式 PR（不要 Draft），等 GitHub Actions 8/8 检查全绿后合并 `master`。

---

## 并行隔离铁律（与 Codex #1 `importexport`、Codex #2 `automation` 零冲突）

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁触碰 Codex 负责的任何文件**：
   - **Codex #1 (`importexport`)**：`internal/store/record_import_*`、`internal/api/record_import.go`、`internal/domain/importexport/**`、`internal/api/importexport/**`、`cmd/ones/workflow_jobs.go`；
   - **Codex #2 (`automation`)**：`internal/store/automation*`、`internal/domain/automation/**`、`internal/api/automation/**`、`internal/automationkit/**`、`cmd/ones/automation_worker.go`；
   - **冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. 轨道 1 与轨道 2 各自使用独立 worktree，**禁止在 `D:\Workspace\aster\aster-server` 主目录同时并发改文件**；后合入的轨道在合并前若 `origin/master` 前进（例如先合入了另一条轨道或 Codex PR），先干净合并/rebase 增量装配文件（`main.go`、`server.go`、`authorization_http_routes.go`、`archguard/packages.go`、`bench/*`）并核对 `gofmt -l .` 零输出、跑绿 CI 后再合并。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入高熵假密钥触发 `gitleaks`。
5. 若既有其他域的 `*_test.go` 直接调用被删除的 8 个旧只读方法，允许仅将其测试夹具调用改接对应的 `*fixture`，不改其他域生产代码。

---

## 给 Antigravity 窗口的启动指令（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b2-batch3.md` 并严格按其中轨道 1、轨道 2 与并行隔离铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `8100c20`，严禁触碰 `aster-web` 以及 Codex 正在进行的 `importexport` / `automation` 文件。
> 2. 为两条轨道分别创建独立 worktree 并行推进（可用 `/swarm` 两路并行或顺序完成）：
>    - 轨道 1（`D:\Workspace\aster\aster-server-query-workitem`，分支 `refactor/query-workitem`）：拆出 L4 `SQLReadOnly` `internal/query/workitem` 与 L5 `internal/api/workitemquery`，迁出 `QueryRecords`、`QueryRecordsAcrossProjects`、`ExportRecords`（4 条路由），彻底删除旧 `api.Store` 与 `*store.Store` 方法（零转发壳子）。
>    - 轨道 2（`D:\Workspace\aster\aster-server-query-panorama`，分支 `refactor/query-panorama`）：拆出 L4 `SQLReadOnly` `internal/query/panorama` 与 L5 `internal/api/panorama`，只迁出 5 个纯读入口（`QueryPanoramaView`、`QueryPanoramaWorkloadTimeline`、`QuerySpaceWorkloadTimeline`、`PanoramaWorkloadNavigation`、`PanoramaWorkloadSourceOptions`），严守读写隔离（全景/度量写路径与度量聚合留待下一批），彻底删除旧方法（零转发壳子）。
> 3. 每条轨道过全套本地门禁（含 `gofmt -l .` 零输出、`check-arch`、`check-contracts`、定向 PG 17 集成测试与 S 档 `bench-fast`），推分支开正式 PR，等 GitHub Actions 8/8 全绿后各自合并 `master`（后合入的一方先干净同步最新 `origin/master` 再过 CI），全部完成后汇总 PR 链接、删旧方法清单、SQL/基准验证结论汇报给我。
