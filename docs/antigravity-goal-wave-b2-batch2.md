# Antigravity 总目标：Wave B-2 第二批（纯后端读侧：`query/search` + `G-B5` `< 400 ms` + `query/schedule`）

本阶段在 `aster-server` `master@f706331`（已合入 `G-B1`、`G-B2`、`G-B3` OTel、`G-B4` `query/views` 与 Codex `openplatform`）基础上启动，**彻底不动 `aster-web`（前端已冻结）**，专注推进 2 条**纯后端、零文件重叠**的读侧轨道（与 Codex 正在并行的 `identity` 域写侧拆包零冲突）。

适合在 `D:\Workspace\aster\aster.code-workspace` 下用 `/swarm` 两路并行（或 `/goal` 顺序推进）；**每条轨道独立 worktree / 分支、独立 PR、各自等全部 GitHub Actions 检查（含 PG 17 全量回归）跑绿后合并 `master`**。

---

## 轨道 1（独立 worktree `aster-server-search`）：`G-B4` `internal/query/search` 读侧拆包 + `G-B5` 高命中搜索 `< 400 ms`

### 第一阶段 PR（分支 `refactor/query-search`）：抽出只读搜索查询层
- **目标架构**：
  1. 新建 L4 只读查询包 **`internal/query/search`**（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql`、`internal/platform/{db,errs}`；
  2. 新建 L5 只读 HTTP 适配器 **`internal/api/search`**（`SQLForbidden`，在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/search` 的同层边）；
  3. 迁出 3 个只读查询入口与对应源码（`global_search.go`、`global_search_catalog.go`、`global_search_model.go`、`global_search_records.go` 以及 `recent_search.go` 的只读查询 `RecentSearchItems`）：
     - `GlobalSearch`
     - `SuggestSearch`
     - `RecentSearchItems`
     - **写路径隔离**：`RecordRecentSearchItem`（写 `search_recent_items`）及 `search_documents.go` / `search_record_documents.go` / `search_reindex.go`（写 `search_documents`）属于写路径，**绝不放进 L4 `SQLReadOnly` 的 `internal/query/search`**，暂留 `internal/store`（或仅留最小写入口）；
  4. 删除 `api.Store` 与 `*store.Store` 中的旧 `GlobalSearch`、`SuggestSearch`、`RecentSearchItems` 方法及旧 `internal/api/search.go`（**零转发壳子**），同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*` 与集成测试；
  5. **硬验收**：全部 51 组黄金等价测试 + 隐藏数据变化前后整段翻页不干扰测试 + `make check-contracts` + `make check-arch` + `gofmt -l .` 零输出 + GitHub `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 全部跑绿后合并 `master`。

### 第二阶段 PR（分支 `perf/search-dense-400ms`，基于第一阶段合并后的 `master`）：`G-B5` 高命中搜索 p95 `< 400 ms`
- **目标基线**：第 0 棒冻结实测 M 档（20 万工作项 / 200 项目 / 100 授权项目，5 预热 + 40 计时）高命中全局首屏 `611.26 ms`、高命中工作项首屏 `611.46 ms` → 优化至 **双项 p95 `< 400 ms`**，且其余 5 项搜索场景（短标题联想、拼音首字母联想、标题搜索、正文搜索、评论搜索）无退化。
- **不可逾越语义红线**（见 `foundation-hardening-plan.md` 第 0 棒与 `G-B5`）：
  1. **授权可见性与调用者可见更新时间（`record_field_clocks`）必须在 `LIMIT` 截断前生效**，绝不可靠延迟校验破坏分页集合、排序、总数或续页游标；
  2. 任何新增/调整索引必须改 `0001_baseline.sql` 并过 `make check-schema`（空库双加载 + 71 函数体 + 审计 + 运行角色授权），且同机交替采样验证 **全量初建索引耗时** 与 **1,000 次工作项创建写入耗时** 无不可接受退化；
  3. 产出实测对照报告落盘至 `aster-server/docs/perf/search-dense-400ms.md`（或在 `aster-infra/docs/perf/` 留档，注意过 `docs-check`）；
  4. 51 组黄金等价测试 + 隐藏数据变化前后完整翻页不干扰测试 + 全量 `CI Gate` 绿灯后合并 `master`。

---

## 轨道 2（独立 worktree `aster-server-schedule`）：`G-B4` `internal/query/schedule` 排期视图读模型拆包

- **分支**：基于最新 `origin/master`（至少 `f706331`）新建独立 worktree `D:\Workspace\aster\aster-server-schedule` 与分支 `refactor/query-schedule`。
- **任务要求**：
  1. 新建 L4 只读查询包 **`internal/query/schedule`**（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql`、`internal/platform/{db,errs}`；若需复用 `internal/query/views` 中无状态的 L4 只读树形/视图查询核心，可在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记单向边 `{"internal/query/schedule", "internal/query/views"}`（保持无环）；
  2. 新建 L5 HTTP 适配器 **`internal/api/schedule`**（`SQLForbidden`，在 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/schedule` 的同层边）；
  3. 迁出项目视图排期（甘特）只读查询入口 **`QueryProjectViewSchedule`** 及关联读侧文件（`record_schedule_view.go`、`record_schedule_data.go`、`record_schedule_dependencies.go`、`record_schedule_projection.go` 与 `internal/api/project_schedule_view.go` 中的查询处理器；注意 `validateProjectViewScheduleSettingsJSON` 等视图配置写校验仍由视图设置接口使用，按需归置干净）；
  4. 彻底删除 `api.Store` 与 `*store.Store` 中的旧 `QueryProjectViewSchedule` 方法（**零转发壳子**），同步切换 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/bench/*` 与全部排期集成测试；
  5. **硬验收**：
     - 既有排期视图、跨项目依赖投影、双世界不干扰（含全部续页游标）集成测试全过；
     - SQL 往返数及热点 `EXPLAIN` 计划对照零未解释退化；
     - `make fmt-check`（外加 `gofmt -l .` 零输出）、`vet`、`lint`、`docs-check`、`check-contracts`、`check-arch`、`test-unit` 及定向 PG 17 集成测试通过；
     - 在无其他重型本地 PG 压测争抢时跑通 S 档 `make bench-fast`（33 项无退化）；
     - 推分支开 PR，等 GitHub Actions 8/8 检查全绿后合并 `master`。

---

## 并行隔离铁律（与 Codex `identity` 零冲突）

1. **彻底不动 `aster-web` 仓库**（前端已冻结）。
2. **严禁触碰 Codex `identity` 负责的任何文件**：`member_access_tokens*`、`member_oidc_*`、`member_sessions*`、`password_logins*`、`platform_admin*`、`tenant_profile*`、`tenant_directory*`、`organization_*`、`tenant_permission_groups*`、`internal/api/member_credentials.go`、`internal/api/member_sessions.go`、`internal/api/member_oidc_logout.go`、`internal/api/tenant_profile.go`、`internal/api/tenant_directory.go`、`internal/api/organization_directory.go`、`internal/api/permission_groups.go`、`internal/domain/identity/**`、`internal/api/identity/**`。
3. 轨道 1 与轨道 2 各自使用独立 worktree，**禁止在 `D:\Workspace\aster\aster-server` 主目录同时并发改文件**；合并前若 `origin/master` 前进，先干净合并/rebase 并核对 `gofmt -l .` 零输出。
4. Git 提交严禁个人邮箱，统一使用 `dearyangyu <66211919+dearyangyu@users.noreply.github.com>`；严禁在测试中引入高熵假密钥触发 `gitleaks`。
