# Codex #1 总目标：Wave B-2 第五域 — `importexport` 域全量垂直拆包（`C-B1` 外围域收官）

本轮由 **Codex #1** 在独立工作树中完成 **`importexport` 限界上下文**（记录导入模板下载、会话创建与映射、预览、异步批量执行/取消/错行导出、后台 Worker 与过期清理）从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个正式 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

本任务在 `identity`（PR #16，`8100c20`）合入后启动，是 `C-B1` 五个外围/支撑域（`openplatform`、`notification`、`identity`、`automation`、`importexport`）的**最后一块拼图**。源码实查确认 `record_import_sessions` 与 `record_import_rows` 在其他所有生产文件中**零引用**，与正在收尾的 **Codex #2（PR #19 `automation`）** 及 **Antigravity（Batch 3 `query/workitem` + `query/panorama`）** 物理文件零重叠。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B1` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `importexport` 上下文边界、L1–L5 依赖方向与导入逐行保存点黄金链 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `importexport` 的 2 张独占写表登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 批量导入锁序（先锁应用安装证明再锁队列会话、多项目确定性锁序、逐行 `SAVEPOINT`） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\notification` | **PR #17 域包 + L5 协作者注入样板**（重点看 `inbox_collaborators.go`、`service.go`、`internal/api/notification_composition.go`） |
| `D:\Workspace\aster\aster-server\internal\domain\identity` | **PR #16 域包 + `identityfixture` 样板** |
| `D:\Workspace\aster\aster-server\internal\notificationkit` | L2 共享通知写入契约（`RecordImportWrite`，`importexport` 可直接导入复用） |
| `D:\Workspace\aster\aster-server\internal\eventkit` | L2 共享事件目录与发件箱契约 |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与同层白名单登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `8100c20`（PR #16 `identity` 合入后的主干）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 直接按 Codex 工作树目录约定新建独立工作树与分支（**不要复用其他 worktree**）：
   ```powershell
   git -C D:\Workspace\aster\aster-server worktree add C:\Users\99463\.codex\worktrees\aster-wave-b-importexport\aster-server -b refactor/domain-importexport origin/master
   ```
   若该目录已存在，先确认其干净且基于最新 `origin/master`，否则停下来问用户。
   **所有开发与测试只在 `C:\Users\99463\.codex\worktrees\aster-wave-b-importexport\aster-server` 中进行**，绝不改动 `D:\Workspace\aster\aster-server` 或其他 worktree。

---

## 三、域边界、独占表与跨边界接缝（已按 `8100c20` 源码实查）

### 3.1 `importexport` 独占写表（2 张，`table-ownership.yaml`）
- `record_import_sessions`
- `record_import_rows`

实查已确认：除 `record_import_*.go` 外，全仓其余生产文件对上述 2 张表的直接引用为 **0**。

### 3.2 待迁出源码锚点与 8 个待删除 `api.Store` 方法
- **Store 侧锚点（9 个生产文件）**：
  - 来源格式适配、解析与模板：`record_import_source.go`（保持 CSV/XLSX 来源格式抽象可扩展）、`record_import_parser.go`、`record_import_template.go`
  - Schema、值校验与可见性裁剪：`record_import_schema.go`、`record_import_values.go`、`record_import_visibility.go`
  - 会话生命周期、预览、异步执行、应用安装证明与过期清理：`record_import_sessions.go`、`record_import_execution.go`、`record_import_application_execution.go`
- **API 侧锚点（1 个生产文件，8 条 HTTP 路由，见 `authorization_http_routes.go:514-521`）**：
  - `internal/api/record_import.go`
- **Worker 与启动入口**：
  - `cmd/ones/workflow_jobs.go`（`RunNextRecordImport`）、`cmd/ones/main.go` 以及 `CleanupExpiredRecordImports`
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 8 个方法（零转发壳子）**：
  1. `RecordImportTemplate`
  2. `CreateRecordImport`
  3. `RecordImport`
  4. `UpdateRecordImportMapping`
  5. `PreviewRecordImport`
  6. `ApplyRecordImport`
  7. `CancelRecordImport`
  8. `RecordImportErrors`

### 3.3 过渡期零反向依赖接缝与安全护栏（`archguard` 铁律）
1. `internal/domain/importexport`（L3 `SQLOwned, owner: "importexport"`）与 `internal/api/importexport`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/importexport`。
2. **应用安装事务级执行证明（极重要安全护栏，零退化！）**：
   - 源码实查确认 `internal/store/application_credentials.go:56` 与 `internal/store/application_project_access.go:34` 通过 `recordImportApplicationExecutionFrom(ctx)` 强制校验后台异步导入批次持有当前 `*sql.Tx` 内的活安装证明（`application_installations FOR UPDATE`、`actor_authorization_id == current grantID`、活范围交集与已锁项目集合）。
   - 拆包时必须 **100% 等价保留该证明链**：可通过轻量零 SQL 的 L2 契约包（如 `internal/importexportkit`，在 `archguard` 按 L2 `SQLForbidden` 登记）共享上下文证明结构，或在 L5 协作者事务入口内绑定原 `recordImportApplicationExecution` 证明并在调用 `loadRecordAccess` / `createRecordWithPipelineInTransaction` 前强制校验，确保 `record_import_application_integration_test.go` 与所有撤权/变更授权测试 100% 通过。
3. **跨未拆域动作协作者（工作项创建保存点、项目/跨空间定义加载、预览受众校验与完成事件）**：
   - 参照 PR #17 `notification` 样板，由 `internal/domain/importexport` 定义窄事务内协作者接口（如 `Collaborators`），由 L5 组合根（`cmd/ones`、`internal/api/importexport_composition.go`、`internal/testworld/importexportfixture`）接入 `*store.Store`：
     - **单行导入创建主干**：在调用方 `*sql.Tx` 与每行 `SAVEPOINT import_row`（失败 `ROLLBACK TO SAVEPOINT import_row` + `RELEASE SAVEPOINT import_row`，成功 `RELEASE SAVEPOINT import_row`）内委派共享 `createRecordWithPipelineInTransaction`（含多项目确定性锁序与日期规则发现），保持与手工创建工作项走完全一致的验证、交付物生成与事件链路；
     - **项目/定义/跨空间依赖读取与预览检查**：加载项目定义/工作项类型/活跃跨空间关系对端、目标记录可见性、成员目录及前瞻受众检查；
     - **自动化防递归守卫**：保留对自动化执行上下文禁止触发导入接口的拦截（若提交 PR 前 PR #19 `automation` 已合入主干，rebase 后可直接复用 `internal/automationkit`；否则通过协作者或轻量回调注入）；
     - **完成/取消事件与站内通知**：复用 `internal/notificationkit` 与事件发件协作者，保持 `record_import.completed` 审计/事件摘要与 `member_record_import_notifications`（含私密类型 `customer_visible = false` 语义）100% 等价。
4. **测试夹具**：新增 **`internal/testworld/importexportfixture`** 并在 `internal/archguard/packages.go` 登记，供既有 `store_test` 与 `api_test` 集成测试调用 `importexport` 域。
5. **严禁修改 `0001_baseline.sql`**：表结构与外键保持冻结基线不变。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-importexport`，3 笔清晰提交）

### 步骤 1：建立 `internal/domain/importexport`（来源格式解析、模板下载、Schema/值/可见性校验、会话创建/查询/映射/预览与错行导出）
1. 新建 `internal/domain/importexport`（及必要时的零 SQL L2 契约包），使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/authzsql`、`internal/eventkit`、`internal/notificationkit`。
2. 迁入来源格式抽象（CSV/XLSX）、模板生成、列映射、预览校验与错行导出（`RecordImportTemplate`、`CreateRecordImport`、`RecordImport`、`UpdateRecordImportMapping`、`PreviewRecordImport`、`RecordImportErrors`）。
3. 严守 M5 静态可检 SQL 契约，迁移/补齐对应的单元与 PG 17 集成测试。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/importexport`（异步执行、取消、逐行 `SAVEPOINT` 批处理 Worker 与过期清理）及 CLI 切换
1. 迁入 `ApplyRecordImport`（含幂等键校验与冲突检测）、`CancelRecordImport`、`RunNextRecordImport`（含批次限流/时间预算、安装证明锁序、多项目确定性锁序、每行 `SAVEPOINT import_row` 局部回滚、重试与终态事件/通知）以及 `CleanupExpiredRecordImports`。
2. 切换 `cmd/ones/workflow_jobs.go` 与 `cmd/ones/main.go` 的 `RunNextRecordImport` 调用，保持 `workflow_jobs_test.go` 全过。
3. 建立 `internal/testworld/importexportfixture`，迁移/跑通全部导入会话、模板导出、批量执行、保存点局部回滚、应用安装撤权/授权变更、事件与通知集成测试。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/importexport`、挂载组合根并彻底删除 8 个旧 `api.Store` 方法
1. 参照 `internal/api/notification` 与 `internal/api/identity`，新建 `internal/api/importexport`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` 与 `platform/errs`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/api/importexport_composition.go`、`cmd/ones/main.go` 挂载 `importexport` 适配器并完成全部 L5 协作者装配，确保 OpenAPI、370 条路由注册顺序、权限目录、CLI 进程目录和错误契约测试零漂移全过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/importexport` 的同层边（以及 `importexportfixture` 与必要 L2 契约包边）；如有维护写路径迁移同步更新 `docs/arch/active-write-paths.yaml` 与 `docs/arch/context-map.md` / `docs/arch/lock-and-cursor-map.md` 锚点。
4. **彻底删除上述 8 个旧 `api.Store` 方法、旧 `internal/api/record_import.go` 文件以及已迁出的 `*store.Store` 导入写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与 Codex #2 `automation` PR #19 及 Antigravity `query/workitem` + `query/panorama` 严格隔离）**：
   - 严禁修改 **Codex #2 (`automation`)** 相关文件：`internal/store/automation*`、`internal/domain/automation/**`、`internal/api/automation/**`、`internal/automationkit/**`、`cmd/ones/automation_worker.go`；
   - 严禁修改 **Antigravity Batch 3** 相关文件：`internal/store/record_query*`、`internal/store/cross_project_record_*`、`internal/store/record_export*`、`internal/store/panorama_*`、`internal/api/record_query.go`、`internal/api/cross_project_record_query.go`、`internal/api/panorama_*`、`internal/query/**`、`internal/api/workitemquery/**`、`internal/api/panorama/**`；
   - 严禁修改 `0001_baseline.sql`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库；
   - 若既有其他域的 `*_test.go` 直接调用已被删除的 `importexport` 旧 `Store` 方法，**允许仅将其测试夹具调用改接 `importexportfixture`**（保留原断言且不改其他域生产代码）；
   - 若提交 PR 前 `automation`（PR #19）或 Antigravity Batch 3 PR 已合入 `master`，请先将 3 笔提交干净 rebase 到最新 `origin/master` 并复跑门禁。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/importexport`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='RecordImport'`
4. **不要在本地跑 `make test-all`**；3 步全部本地通过后推分支 `refactor/domain-importexport` 创建**正式 PR（不要 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/importexport`、`internal/api/importexport`、`internal/testworld/importexportfixture`（及如有新增 L2 契约包）的文件清单，以及已删除的 8 个旧 `api.Store` 方法和旧 `internal/api/record_import.go` 确认；
3. 应用安装事务证明、每行 `SAVEPOINT import_row` 与 L5 协作者注入清单，以及 `internal/store` 对 `record_import_sessions` / `record_import_rows` 生产写路径为零的确认；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex #1 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-importexport.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `8100c20`），直接按 `C:\Users\99463\.codex\worktrees\aster-wave-b-importexport\aster-server` 新建独立 worktree 和分支 `refactor/domain-importexport`，按顺序分 3 笔提交完成 `importexport` 域全量垂直拆包（来源解析/模板/Schema 与会话预览错行导出 → 异步执行/取消/逐行 SAVEPOINT Worker 与应用安装事务证明 + CLI 切换 + `importexportfixture` → `internal/api/importexport` 挂载与彻底删除 8 个旧 `api.Store` 方法及旧 `internal/api/record_import.go`），每步跑通本地门禁、`gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
