# Codex 总目标：Wave B-2 第二棒 — `identity` 域全量垂直拆包（`C-B1` 第二域）

本轮由 Codex 独立完成 **`identity` 限界上下文**从 `internal/store` 与 `internal/api` 的全量垂直拆包，按 3 步顺序推进、交付为 **1 个干净 PR**（不要设成 Draft，不合并 `master`），中途只有遇到需要产品或契约拍板的冲突才停下来问。

---

## 一、要读的文档与样板源码

| 路径 | 用途 |
|---|---|
| `D:\Workspace\aster\aster-infra\docs\foundation-hardening-plan.md` | 阶段九总纲与冻结红线 |
| `D:\Workspace\aster\aster-infra\docs\plan-codex-foundation.md` | Codex 阶段九长期规划与 `C-B1` 验收口径 |
| `D:\Workspace\aster\aster-server\docs\arch\context-map.md` | `identity` 上下文边界与 L1–L5 依赖方向 |
| `D:\Workspace\aster\aster-server\docs\arch\table-ownership.yaml` | `identity` 的 25 张独占写表登记 |
| `D:\Workspace\aster\aster-server\docs\arch\lock-and-cursor-map.md` | 成员停用、目录、组、汇报线、会话与凭证锁序约束（必严格保持等价） |
| `D:\Workspace\aster\aster-server\docs\arch\architecture-guard.md` | `archguard` 依赖方向与 M5 静态可检 SQL 契约 |
| `D:\Workspace\aster\aster-server\internal\domain\openplatform` | **C-B1 首域样板**（PR #12 已确立的 L3 域包 + `testworld` fixture 模式） |
| `D:\Workspace\aster\aster-server\internal\api\openplatform` | **C-B1 API 窄接口样板**（L5 `SQLForbidden`，经 `internal/api/server.go` 挂载） |
| `D:\Workspace\aster\aster-server\internal\archguard\packages.go` | 分层分类与 `sameLayerEdges` 登记入口 |

---

## 二、开工前的检查

1. 在 `D:\Workspace\aster\aster-server` 执行 `git fetch --prune origin`，核对 `origin/master` 至少包含提交 `f706331`（PR #12 `openplatform` 域拆包合入后的主干）。若未包含，停下来通知用户。
2. 记下当前 `origin/master` 完整 SHA 作为本轮基线。
3. 在独立工作树 `D:\Workspace\aster\aster-server-codex` 中（或你现有的独立 Codex worktree，先确认工作区完全干净无未提交改动）切出新分支：
   ```powershell
   git fetch --prune origin
   git checkout -B refactor/domain-identity origin/master
   ```
   **所有开发与测试只在独立 worktree 中进行**，不要改动 `D:\Workspace\aster\aster-server` 主目录。

---

## 三、域边界、独占表与跨边界接缝（已按 `f706331` 源码实查）

### 3.1 `identity` 独占写表（25 张，`table-ownership.yaml`）
- **账户、登录、会话与令牌（10 张）**：`users`、`user_contacts`、`user_password_logins`、`user_password_setups`、`user_account_audit_events`、`member_access_tokens`、`member_login_attempts`、`member_oidc_identities`、`member_oidc_session_revocations`、`member_sessions`
- **租户、管理员与组织目录（11 张）**：`tenants`、`platform_admins`、`tenant_admins`、`tenant_members`、`tenant_member_audit_events`、`tenant_member_reporting_lines`、`tenant_organization_directories`、`tenant_organization_directory_events`、`tenant_departments`、`tenant_department_ancestors`、`tenant_department_members`
- **租户权限组（4 张）**：`tenant_permission_groups`、`tenant_permission_group_members`、`tenant_permission_group_departments`、`tenant_permission_group_events`

实查已确认：下面 10 个核心写路径文件只向 `identity` 归属表写入，**零跨领域写表**（成员停用/目录写路径对 `projects`/`spaces` 的锁定均为只读/防并发锁，完全符合 `archguard`）。

### 3.2 待迁出源码锚点与 29 个待删除 `api.Store` 方法
- **Store 侧锚点（10 个核心生产文件）**：
  - 凭证、密码与会话：`member_access_tokens.go`、`member_oidc_identities.go`、`member_sessions.go`、`password_logins.go`、`platform_admin.go`
  - 租户、成员、组织目录与权限组：`tenant_profile.go`、`tenant_directory.go`、`organization_directory.go`、`organization_reporting_lines.go`、`tenant_permission_groups.go`
- **API 侧锚点（7 个生产文件）**：
  - `internal/api/member_credentials.go`、`internal/api/member_sessions.go`、`internal/api/member_oidc_logout.go`、`internal/api/tenant_profile.go`、`internal/api/tenant_directory.go`、`internal/api/organization_directory.go`、`internal/api/permission_groups.go`
- **必须从 `internal/api/server.go` 的 `api.Store` 巨接口与 `*store.Store` 彻底删除的 29 个方法（零转发壳子）**：
  1. `Me`
  2. `ResolveMemberAccessToken`、`MemberAccessTokens`、`IssueMemberAccessToken`、`RevokeMemberAccessToken`
  3. `PasswordLogin`、`ChangePassword`、`SetTenantMemberLogin`、`IssuePasswordSetup`、`PasswordSetupInvitation`、`CompletePasswordSetup`
  4. `StartMemberLogin`、`ConsumeMemberLogin`、`CreateMemberSession`、`ResolveMemberSession`、`RevokeMemberSession`、`RevokeMemberProviderSession`
  5. `TenantProfile`
  6. `TenantMembers`、`TenantMember`、`CreateTenantMember`、`UpdateTenantMemberProfile`、`SetTenantMemberActive`
  7. `OrganizationDirectory`、`ReplaceOrganizationDirectory`
  8. `TenantPermissionGroups`、`TenantPermissionGroup`、`CreateTenantPermissionGroup`、`UpdateTenantPermissionGroup`

### 3.3 过渡期零反向依赖接缝规则（`archguard` 铁律）
1. `internal/domain/identity`（L3 `SQLOwned, owner: "identity"`）与 `internal/api/identity`（L5 `SQLForbidden`）**严禁导入 `internal/store`**；`internal/store` 也严禁反向导入 `internal/domain/identity`。
2. `internal/store` 的外部集成测试若需要造成员、密码、会话、成员令牌或组织目录夹具，参照 PR #12 的 **`internal/testworld/openplatformfixture`** 模式，新增 **`internal/testworld/identityfixture`**（`archguard` 允许测试代码经 `testworld` 调用生产域包）。
3. 成员令牌前缀（`MemberAccessTokenPrefix`）与认证解析切至 `internal/domain/identity`（并在 `internal/api/server.go` 经 `s.identity.ResolveMemberAccessToken` / `s.identity.ResolveMemberSession` 认证，与 PR #12 的 `s.openPlatform.ResolveApplicationToken` 保持对称）；若 `internal/store/views_test_helper_integration_test.go` 等既有测试辅助用到该前缀，经 `identityfixture` 暴露。
4. `permission_group_usage*.go` / `permission_group_historical_*.go` 属于空间/项目级引用统计投影（涉及 `SpacePermissionGroupUsage`），暂留在 `internal/store` 不强塞进 `identity`，只保留其只读引用即可；**`internal/store` 内不得残留任何对 `identity` 25 张独占表的写路径（迁移种子和基准造数除外，若有活跃写路径迁移同步登记 `docs/arch/active-write-paths.yaml`）**。
5. 保留 Tier B 安全护栏触发器（`users_revoke_credentials_on_disable`、`member_oidc_identities_revoke_sessions`、`users_audit_lifecycle`）原样不动。

---

## 四、3 步顺序执行与硬验收标准（同分支 `refactor/domain-identity`，3 笔清晰提交）

### 步骤 1：抽出 `internal/domain/identity`（账户、密码登录/重置、OIDC、会话、成员令牌与 `Me`）
1. 新建 `internal/domain/identity`，使用 `internal/platform/{db,errs,clock,id}`、`internal/authz`、`internal/memberoidc`，完整迁入 `Me`、密码登录/修改/首次设置、OIDC 登录/会话/回放/单点登出、成员个人访问令牌签发/列表/撤销/解析以及 `platform_admins` 检查。
2. 严守 `lock-and-cursor-map.md` 中会话、OIDC 和凭证的锁序（包括停用竞争的 `FOR NO KEY UPDATE` 与 advisory lock）和 M5 静态可检 SQL 契约。
3. 迁移/补齐对应的单元与 PostgreSQL 17 集成测试至 `internal/domain/identity`。
4. 独立提交 1。

### 步骤 2：补齐 `internal/domain/identity`（租户资料、成员目录与停用、组织目录/汇报线、租户权限组）
1. 迁入 `TenantProfile`、`TenantMembers`/`TenantMember`/`CreateTenantMember`/`UpdateTenantMemberProfile`/`SetTenantMemberActive`、`OrganizationDirectory`/`ReplaceOrganizationDirectory`、汇报线维护、以及 `TenantPermissionGroups` 增改查。
2. 严守 `lock-and-cursor-map.md` 第 19 行锁序（`tenants FOR NO KEY UPDATE`、成员停用按项目/空间 ID 排序锁权限面、部门/组/汇报线排序与 `NOWAIT` 护栏）。
3. 迁移/补齐对应的 PG 17 集成测试至 `internal/domain/identity`，新增 `internal/testworld/identityfixture` 供既有 `store_test` 复用。
4. 独立提交 2。

### 步骤 3：建立 `internal/api/identity`、挂载组合根与认证链路，彻底删除 29 个旧 `api.Store` 方法
1. 参照 `internal/api/openplatform` 与 `internal/api/planning`，新建 `internal/api/identity`（L5 `SQLForbidden`），定义窄接口直接消费 `authz.Subject` / `platform/errs` / `memberoidc`。
2. 在 `internal/api/server.go`、`internal/api/authorization_http_routes.go`、`cmd/ones/main.go`、`cmd/ones/member_oidc.go`、`internal/bench/*` 接入 `identity` 服务与 Cookie/Bearer 认证解析，确保全部 OpenAPI、路由、权限目录、CLI 进程目录和错误契约测试原样通过。
3. 在 `internal/archguard/packages.go` 的 `sameLayerEdges` 登记 `internal/api` 到 `internal/api/identity` 的同层边；如有维护写路径迁移同步更新 `docs/arch/active-write-paths.yaml`。
4. **删除上述全部 29 个旧 `api.Store` 方法、旧的 7 个 `internal/api/*.go` 文件以及已迁出的 `*store.Store` 写路径和方法，零转发壳子**。
5. 独立提交 3。

---

## 五、并行禁区与全局规则

1. **并行禁区（与 Antigravity Batch 2 完全隔离）**：
   - 严禁修改：`internal/query/search/**`、`internal/api/search/**`、`internal/query/schedule/**`、`internal/api/schedule/**`、`internal/store/global_search*`、`internal/store/recent_search*`、`internal/store/record_schedule_*`、`internal/api/search*.go`、`internal/api/project_schedule_view.go`、`Makefile`、`scripts/**`、`.github/**`、`deploy/**`，以及 `aster-web` / `aster-infra` 仓库。
   - 若 Antigravity 的 `query/search` 或 `query/schedule` PR 先合入 `master`，在 `cmd/ones/main.go`、`internal/api/server.go`、`internal/api/authorization_http_routes.go`、`internal/archguard/packages.go` 出现小幅注册冲突时，提 PR 前基于最新 `origin/master` 干净合并/rebase 并重跑门禁。
2. **格式与隐私铁律**：
   - 提交前务必跑 `gofmt -l .` 确认输出为空（确保 Ubuntu `StrictLF` 一次过）；
   - Git 提交作者严禁个人邮箱，统一使用 `-c user.name='dearyangyu' -c user.email='66211919+dearyangyu@users.noreply.github.com'`；
   - 测试夹具中避免使用高熵随机字符串触发 `gitleaks`。
3. **每步本地硬门禁**：
   - `make fmt-check`（外加 `gofmt -l .` 核零输出）、`make vet`、`make lint`、`make docs-check`、`make check-contracts`、`make check-arch`、`make test-unit`
   - 定向 PG 17 集成测试：`make test-pkg PKG=./internal/domain/identity`、`make test-pkg PKG=./internal/api/...`、`make test-pkg PKG=./cmd/ones`、`make test-pkg PKG=./internal/store RUN='Tenant|Organization|Password|Session|OIDC|AccessToken|PermissionGroup'`
4. **不要在本地跑 `make test-all`**（避免与 Antigravity 争抢本地 PG 内存）；3 步全部本地通过后推分支 `refactor/domain-identity` 并创建**正式 PR（不要开 Draft）**，等待 `CI Gate (Required Status Check)`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，**不要自行合并 `master`**。

---

## 六、交付要求

PR 的 8 项 GitHub Actions 检查全部跑绿后，按以下固定清单汇报：
1. PR 链接、分支名、基线 SHA、3 笔提交各自的 Commit SHA；
2. `internal/domain/identity`、`internal/api/identity`、`internal/testworld/identityfixture` 的文件清单，以及已删除的 29 个旧 `api.Store` 方法和 7 个旧 API 文件确认；
3. 过渡期保留在 `internal/store` 中的只读辅助清单（确认零 `identity` 写路径残留）；
4. 本地门禁与 GitHub Actions `CI Gate` / `Security & Supply Chain` / `Container Build & Smoke` 链接与结论；
5. 已知限制或需要人工拍板的事项（若无则写“无”）。

---

## 七、给 Codex 的启动目标（直接粘贴发送）

> 请阅读 `D:\Workspace\aster\aster-infra\docs\codex-goal-wave-b-identity.md` 并严格按其中第二至六节执行：先核对 `D:\Workspace\aster\aster-server` 的最新 `origin/master`（至少包含 `f706331`），在独立 worktree 中基于最新 `origin/master` 切出分支 `refactor/domain-identity`，按顺序分 3 笔提交完成 `identity` 域全量垂直拆包（账户/密码/OIDC/会话/成员令牌 → 租户资料/成员目录停用/组织汇报线/租户权限组 → `internal/api/identity` 挂载认证链路与彻底删除 29 个旧 `api.Store` 方法及 7 个旧 API 文件），每步跑通本地门禁与 `gofmt -l .` 零输出及相关 PG 17 集成测试，全部完成后推分支到 `AsterLabsHQ/aster-server` 创建正式 PR（不要 Draft）并等 `CI Gate`、`Security & Supply Chain`、`Container Build & Smoke` 全部跑绿，不合并 `master`，按第六节清单汇报结果。
