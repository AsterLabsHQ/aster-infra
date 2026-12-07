# Antigravity 总目标：Wave B-2 第五批（`search` 写域 + `review` 域 + `views` 写域，三路零冲突并行）

本阶段在 `aster-server` `master@fec3c10`（`G-B4` 全部 6 个读侧查询包已 100% 收官，`C-B1` 五域、`crossspace`、`definition` 空间切片、`planning` 治理与工时均已合入）基础上启动，**彻底不动 `aster-web`（前端已冻结）**，并行推进 3 条**纯后端、零业务文件重叠**的写域轨道，一口气拿下 **21 张表、砍掉 60 个 `api.Store` 方法与 15 个旧 API 文件**，同时为下一批 `definition` 第二切片（项目/草稿/模板）铺平全部 `searchkit` / `viewskit` L2 契约：

- **轨道 1**：`internal/domain/search` + L2 `internal/searchkit` + 扩展 `internal/api/search`（2 表、1 个 `api.Store` 方法 + CLI `ReindexSearch` + 全仓搜索文档事务内索引器）
- **轨道 2**：`internal/domain/review` + L2 `internal/reviewkit` + `internal/api/review`（2 表、4 个 `api.Store` 方法 + 删 2 个旧 API 文件）
- **轨道 3**：`internal/domain/views` + L2 `internal/viewskit` + 扩展 `internal/api/views`（17 表、**55 个 `api.Store` 方法** + 删 **12 个旧 API 文件**）

适合在 `D:\Workspace\aster\aster.code-workspace` 下用 `/swarm` 三路并行（或分 2–3 个 Antigravity 窗口并行）；**每条轨道独立 worktree / 分支、独立 PR、各自等全部 GitHub Actions 8/8（含 PG 17 全量回归）跑绿后合并 `master`**（推荐轨道 1 `search` 与轨道 2 `review` 先快速合入，轨道 3 `views` 合并前同步最新 `origin/master` 并直连 `domain/search`）。

---

## 轨道 1（独立 worktree `D:\Workspace\aster\aster-server-domain-search`）：`search` 写域全量垂直拆包

- **分支**：基于最新 `origin/master`（至少 `fec3c10`）新建独立 worktree `D:\Workspace\aster\aster-server-domain-search` 与分支 `refactor/domain-search`。
- **独占写表（2 张，`table-ownership.yaml`）**：
  1. `search_documents`
  2. `search_recent_items`
- **源码锚点与待删除旧入口**：
  - Store 侧（5 个生产文件）：`recent_search.go`、`search_documents.go`、`search_catalog_documents.go`、`search_record_documents.go`、`search_reindex.go`；
  - API 侧（1 个待删除旧文件）：`internal/api/search_recent.go`；
  - CLI 入口：`cmd/ones/main.go:186`（`ReindexSearch` 切到 `domain/search`）；
  - **必须从 `api.Store` 与 `*store.Store` 彻底删除的方法（零转发壳子）**：`RecordRecentSearchItem`（以及 `*store.Store.ReindexSearch`）。
- **架构与接缝规则（`archguard` 铁律）**：
  1. 新建 L2 零 SQL 共享契约包 **`internal/searchkit`**（在 `internal/archguard/packages.go` 按 L2 `SQLForbidden` 登记），定义事务内索引写入器接口（`Writer`：`WriteCatalogTitle`、`SyncRecordText`、`SyncRecordComment`、`RemoveRecordDocuments`、`SyncRecordDocumentsBatch`、`SeedDemoRecordDocuments`、`SeedDemoCatalogDocuments`）；
  2. 新建 L3 **`internal/domain/search`**（`SQLOwned, owner: "search"`，**零导入 `internal/store`**），使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/authzsql`、`internal/searchkit`，完整迁入 `RecordRecentSearchItem`、`ReindexSearch`、搜索文本标准化/拼音切分以及上述 7 类 `search_documents` 事务内写入实现；
  3. 扩展现有 L5 **`internal/api/search`**（`SQLForbidden`），挂载 `POST /open/v1/search/recent-items`（删除旧 `internal/api/search_recent.go`）；
  4. 通过 `store.WithSearchWriter(searchDomain.Writer())` 在 L5 组合根（`cmd/ones/main.go`、`internal/api/`、`internal/store/migrate.go` 种子入口、`internal/testworld/searchfixture`）注入写入器，让未拆出的 `internal/store` 调用方（`records.go`、`record_comment_writes.go`、`record_recycle_bin.go`、`record_node_runtime.go`、`cross_space_field_write.go`、`configuration.go`、`project_recycle_bin.go`、`migrate.go` 以及视图/模板文件）在同一 `*sql.Tx` 中委托写入；
  5. **确认 `internal/store` 生产代码对 `search_documents` 与 `search_recent_items` 的直接 SQL 写入清零**；5 个 Tier C 目录搜索元数据触发器（`*_touch_search_metadata`）留待 `C-B4` 迁回，**本轮严禁修改 `0001_baseline.sql`**。
- **硬验收**：`gofmt -l .` 零输出 + 全部 7 项本地门禁 + 定向 PG 17 集成测试（`./internal/domain/search`、`./internal/query/search`、`./internal/api/...`、`./cmd/ones`、`./internal/store RUN='Search'`）+ GitHub Actions 8/8 全绿后合并 `master`。

---

## 轨道 2（独立 worktree `D:\Workspace\aster\aster-server-domain-review`）：`review` 域全量垂直拆包

- **分支**：基于最新 `origin/master`（至少 `fec3c10`）新建独立 worktree `D:\Workspace\aster\aster-server-domain-review` 与分支 `refactor/domain-review`。
- **独占写表（2 张，`table-ownership.yaml`）**：
  1. `record_review_issues`
  2. `record_node_review_stamps`
- **源码锚点与待删除旧入口**：
  - Store 侧：`record_review_element_actions.go`、`record_review_element_history.go`、`record_review_issues.go`、`record_review_issue_gates.go`、`record_review_issue_history.go`、`record_review_issue_migration.go`（注：`project_review_elements.go`、`project_node_review_issues.go`、`internal/api/review_conclusion_rules.go`、`internal/api/review_element_configuration.go` 属于项目定义配置，暂留给 `definition` 第二切片不动！）；
  - API 侧（2 个待删除旧文件）：`internal/api/record_review_elements.go`、`internal/api/record_review_issues.go`；
  - **必须从 `api.Store` 与 `*store.Store` 彻底删除的 4 个方法（零转发壳子）**：
    1. `TrimRecordReviewElement`
    2. `AddRecordReviewElement`
    3. `RaiseRecordReviewIssue`
    4. `RecordReviewIssues`
- **架构与接缝规则（`archguard` 铁律）**：
  1. 新建 L2 零 SQL 共享契约包 **`internal/reviewkit`**（在 `archguard/packages.go` 按 L2 `SQLForbidden` 登记），定义事务内钩子接口（承接 `record_review_issue_migration.go:58` 在工作流迁移时对 `record_review_issues` 的更新，以及节点完成前阻断评审问题门禁查询，如需要）；
  2. 新建 L3 **`internal/domain/review`**（`SQLOwned, owner: "review"`，**零导入 `internal/store`**），完整迁入评审要素裁剪/新增、提评审问题与问题列表查询；
  3. **严守黄金链 2 事务与并发门禁语义（见 `docs/arch/lock-and-cursor-map.md`）**：`RaiseRecordReviewIssue` 在同一 `*sql.Tx` 内先获取与节点完成一致的门禁锁点，通过 L5 注入的窄事务内 `Collaborators` 委派创建问题工作项与写入 `appendEvent`（`record_review_issue.raised` / `record_review_element.added` / `trimmed`，保持 `member_review_issue_notifications` 通知与事件契约 100% 等价）；
  4. 新建 L5 **`internal/api/review`**（`SQLForbidden`，在 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/review` 的同层边），删除旧 `internal/api/record_review_elements.go` 与 `internal/api/record_review_issues.go`，新增 **`internal/testworld/reviewfixture`** 供既有 `store_test` / `api_test` 调用；
  5. **确认 `internal/store` 生产代码对 `record_review_issues` 与 `record_node_review_stamps` 的直接 SQL 写入清零**。
- **硬验收**：评审要素裁剪/新增、提评审问题、问题闭合解除节点门禁、提问题与完成节点并发竞争、双世界不干扰集成测试 + 7 项本地门禁 + `gofmt -l .` 零输出 + GitHub Actions 8/8 全绿后合并 `master`。

---

## 轨道 3（独立 worktree `D:\Workspace\aster\aster-server-domain-views`）：`views` 写域全量垂直拆包

- **分支**：基于最新 `origin/master`（至少 `fec3c10`）新建独立 worktree `D:\Workspace\aster\aster-server-domain-views` 与分支 `refactor/domain-views`。
- **独占写表（17 张，`table-ownership.yaml`）**：
  - 项目视图（4）：`project_views`、`project_view_records`、`project_view_member_grants`、`project_view_group_grants`
  - 全景视图与工作负荷钉选（5）：`panorama_views`、`panorama_view_records`、`panorama_view_member_grants`、`panorama_view_group_grants`、`panorama_workload_view_pins`
  - 度量看板、图表与快照（7）：`metric_boards`、`metric_board_member_grants`、`metric_board_group_grants`、`metric_charts`、`metric_chart_snapshot_streams`、`metric_chart_snapshots`、`project_type_detail_chart_ids`
  - 关联视图设置（1）：`record_related_view_settings`
- **必须从 `api.Store` 与 `*store.Store` 彻底删除的 55 个方法（零转发壳子）**：
  - **项目视图写与访问/回收站（8）**：`ProjectViewAccess`、`UpdateProjectViewAccess`、`CreateView`、`UpdateView`、`UpdateFixedViewMembership`、`DeleteView`、`ViewRecycleBin`、`RestoreViewFromRecycleBin`
  - **全景视图 CRUD、成员、访问、回收站与钉选/导航发布（14）**：`PanoramaViews`、`PanoramaView`、`PanoramaViewAccess`、`UpdatePanoramaViewAccess`、`CreatePanoramaView`、`UpdatePanoramaView`、`DeletePanoramaView`、`PanoramaViewRecycleBin`、`RestorePanoramaViewFromRecycleBin`、`UpdatePanoramaViewMembership`、`PanoramaWorkloadViewPins`、`PinPanoramaWorkloadView`、`UnpinPanoramaWorkloadView`、`SetPanoramaWorkloadNavigation`
  - **全景图表配置 CRUD 与回收站（7）**：`PanoramaMetricCharts`、`PanoramaMetricChart`、`CreatePanoramaMetricChart`、`UpdatePanoramaMetricChart`、`DeletePanoramaMetricChart`、`PanoramaMetricChartRecycleBin`、`RestorePanoramaMetricChartFromRecycleBin`
  - **项目视图图表配置 CRUD 与回收站（7）**：`ProjectViewMetricCharts`、`ProjectViewMetricChart`、`CreateProjectViewMetricChart`、`UpdateProjectViewMetricChart`、`DeleteProjectViewMetricChart`、`ProjectViewMetricChartRecycleBin`、`RestoreProjectViewMetricChartFromRecycleBin`
  - **度量看板配置、访问、回收站与图表配置 CRUD（16）**：`MetricBoards`、`MetricBoard`、`CreateMetricBoard`、`UpdateMetricBoard`、`DeleteMetricBoard`、`MetricBoardRecycleBin`、`RestoreMetricBoardFromRecycleBin`、`MetricBoardAccess`、`UpdateMetricBoardAccess`、`MetricBoardCharts`、`MetricBoardChart`、`CreateMetricBoardChart`、`UpdateMetricBoardChart`、`DeleteMetricBoardChart`、`MetricBoardChartRecycleBin`、`RestoreMetricBoardChartFromRecycleBin`
  - **图表快照刷新（1）**：`RefreshMetricChartSnapshot`
  - **工作项关联视图设置（2）**：`GetRecordRelatedViewSettings`、`PutRecordRelatedViewSettings`
- **待删除的 12 个旧 `internal/api/*.go` 文件 + 1 个部分瘦身文件**：
  - 彻底删除：`project_view_access.go`、`view_recycle_bin.go`、`panorama_views.go`、`panorama_view_membership.go`、`panorama_workload_pins.go`、`panorama_workload_navigation.go`、`panorama_metrics.go`、`project_view_metric_charts.go`、`metric_boards.go`、`metric_board_charts.go`、`metric_chart_snapshots.go`、`record_related_view_settings.go`；
  - 瘦身 `internal/api/views_and_task_templates.go`：迁出 `CreateView` / `UpdateView` / `UpdateFixedViewMembership` / `DeleteView`，仅保留 3 个任务模板处理器（`TaskTemplateCatalog` / `PreviewTaskTemplateSchedule` / `ApplyTaskTemplate`）。
- **架构与接缝规则（`archguard` 铁律）**：
  1. 新建 L2 零 SQL 共享契约包 **`internal/viewskit`**（在 `archguard/packages.go` 按 L2 `SQLForbidden` 登记），定义 `Writer` 接口并通过 `store.WithViewsWriter(...)` 反向注入，承接尚在 `internal/store` 的 3 处定义发布期写入：
     - `project_detail_metric_chart.go:219`（写 `project_type_detail_chart_ids`）
     - `project_template_upgrade_publication.go:179,182`（写 `project_views`）
     - `template_views.go:267`（写 `project_views`）
     确保 `internal/store` 生产代码对全部 **17 张 `views` 独占表**的直接 SQL 写入清零！
  2. 新建 L3 **`internal/domain/views`**（`SQLOwned, owner: "views"`，**零导入 `internal/store`**）并扩展 L5 **`internal/api/views`**（`SQLForbidden`），复用既有 L2 `internal/definitionkit`（`SpaceAuditWriter` 承接 `metric_boards` / `panorama_views` / `metric_charts` 的空间审计写入，直接对接 `domain/definition`！）；
  3. **目录搜索标题写入（`writeCatalogSearchTitle`）与快照计算协作者**：
     - 在 `internal/domain/views` 定义窄事务内协作者接口（`CatalogSearchTitleWriter` + `SnapshotCalculator` + 必要项目/空间只读鉴权辅助），由 L5 组合根注入；
     - 若轨道 1（`domain/search`）已先合入 `master`，同步 `origin/master` 后 L5 直接将 `CatalogSearchTitleWriter` 接到 `domain/search`；`SnapshotCalculator` 复用已有只读度量计算逻辑完成 `RefreshMetricChartSnapshot`（确保 `metric_digest_authority.go` 与自动化度量摘要测试 100% 不受破坏）；
  4. 新增 **`internal/testworld/viewsfixture`**（在 `archguard/packages.go` 登记）供既有 `store_test` / `api_test` 调用；
  5. 严禁触碰 `ReadRecordRelatedView` / `QueryRecordRelatedView` / `LocalRelatedView*`（归 `workitem` 关联读与 `record_links`）；5 个 Tier C 目录搜索触发器留在 `0001_baseline.sql` 不动。
- **硬验收**：项目视图/固定视图/访问/回收站、全景视图/成员/访问/钉选/导航发布、度量看板/图表/回收站/访问、快照刷新与历史、关联视图设置及双世界不干扰集成测试 + 7 项本地门禁 + `gofmt -l .` 零输出 + S 档 `make bench-fast` + GitHub Actions 8/8 全绿后合并 `master`。

---

## 并行隔离铁律

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁修改冻结基础设施**：`0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`。
3. **三条轨道物理隔离**：
   - 轨道 1（`search`）不碰 `views` / `panorama` / `metric` / `review` 写逻辑；
   - 轨道 2（`review`）不碰 `search` / `views` / `panorama` / `metric` 文件；
   - 轨道 3（`views`）不碰 `search_*.go` / `recent_search.go` / `record_review_*.go`（仅通过 L5 协作者接口调用 `CatalogSearchTitleWriter`）。
   - 三条轨道各自使用独立 worktree，**禁止在 `D:\Workspace\aster\aster-server` 主目录同时并发改文件**；后合入的轨道合并前先干净同步最新 `origin/master`（如轨道 3 合并前同步已合入的轨道 1/2，解决标准装配文件增量接线、核对 `gofmt -l .` 零输出并跑绿 8/8 CI 后合并），合并后清理各自的临时 worktree 与本地分支。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入高熵假密钥触发 `gitleaks`。
5. 若既有其他域的 `*_test.go` 直接调用被删除的 60 个旧 `Store` 方法，允许仅将其测试夹具调用改接对应的 `searchfixture` / `reviewfixture` / `viewsfixture`，不改其他域生产代码。

---

## 给 Antigravity 会话的启动指令（直接粘贴发送）

### 方式 A：单窗口 `/swarm` 三路并行一次吃下（推荐）
> 请阅读 `D:\Workspace\aster\aster-infra\docs\antigravity-goal-wave-b2-batch5.md` 并严格按其中轨道 1、轨道 2、轨道 3 与并行隔离铁律执行：
> 1. 先在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含 `fec3c10`，严禁触碰 `aster-web` 与冻结基础设施文件。
> 2. 为三条零冲突轨道分别创建独立 worktree 并行推进（用 `/swarm` 三路并行；建议轨道 1 `search` 与轨道 2 `review` 跑绿先合入 `master`，轨道 3 `views` 合并前干净同步最新 `origin/master` 并直连 `domain/search`）：
>    - 轨道 1（`D:\Workspace\aster\aster-server-domain-search`，分支 `refactor/domain-search`）：建立 L2 `internal/searchkit` + L3 `internal/domain/search`（2 表 `search_documents`/`search_recent_items`）+ 扩展 L5 `internal/api/search`，迁出 `RecordRecentSearchItem`、CLI `ReindexSearch` 及全部 `search_documents` 事务内写入（经 `WithSearchWriter` 注入），删旧 `internal/api/search_recent.go` 并确认 `internal/store` 对 2 张搜索表零生产写入。
>    - 轨道 2（`D:\Workspace\aster\aster-server-domain-review`，分支 `refactor/domain-review`）：建立 L2 `internal/reviewkit` + L3 `internal/domain/review`（2 表 `record_review_issues`/`record_node_review_stamps`）+ L5 `internal/api/review` + `reviewfixture`，迁出 4 个评审方法（保留同事务门禁锁序与问题创建协作者），彻底删旧 4 方法与 2 个旧 API 文件，确认 `internal/store` 对 2 张评审表零生产写入。
>    - 轨道 3（`D:\Workspace\aster\aster-server-domain-views`，分支 `refactor/domain-views`）：建立 L2 `internal/viewskit` + L3 `internal/domain/views`（17 表）+ 扩展 L5 `internal/api/views` + `viewsfixture`，迁出全部 55 个视图/全景/看板/图表/快照刷新/关联视图设置方法（复用 `definitionkit.SpaceAuditWriter`、`WithViewsWriter` 承接 3 处定义发布期写入、通过协作者接目录搜索标题写入与快照计算），彻底删除 55 个旧 `api.Store` / `*store.Store` 方法与 12 个已清空旧 API 文件（零转发壳子），确认 `internal/store` 对 17 张 `views` 表零生产写入。
> 3. 每条轨道过全套本地门禁（含 `gofmt -l .` 零输出、`check-arch`、`check-contracts`、定向 PG 17 集成测试，轨道 3 另跑 S 档 `bench-fast`），推分支开正式 PR，等 GitHub Actions 8/8 全绿后各自合并 `master`，并清理各自临时 worktree 与本地已合分支，最后汇总 3 个 PR 链接、删旧方法与写路径清零审计结论汇报给我。
