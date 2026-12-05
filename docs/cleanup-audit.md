# Sync Gate 1 工作区清扫与合仓前置审计报告（G-A3）

> **审计日期**：2026-12-05（按交叉审核反馈修订）
> **对照基线**：`backend` `master` 冻结提交 `0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5`（标签 `v0.9-pre-hardening-baseline`）
> **状态说明**：本报告仅做只读审计与清单定稿；**在离线归档完成校验且隔离候选仓通过全量回归、镜像健康检查与门禁复核前，严禁修改 `master` 或删除任何原目录/工作树/临时文件**。

---

## 一、`authz-dateuser-pxdxco4a/` 5 个暂存文件逐项比对结论（关键）

已分别导出 `authz-dateuser-pxdxco4a/` 的**暂存区版本（`:0:<file>`）**与**工作区版本**，并与冻结基线 `0fbf046` 逐行比对：其中 2 个工作区文件与基线完全一致，其余工作区与暂存区差异均为早期中间快照，**本次比对未发现独有修复**。离线归档时仍须**完整保留暂存区与工作区两套原始文件**以便日后追溯。

| 文件 | 工作区 vs `0fbf046` | 暂存区（`:0:`）vs `0fbf046` | 技术判定 |
|---|---|---|---|
| `internal/store/records.go` | **0 差异**（完全一致） | 仅 1 行旧调用签名差异（`applyCreateRecordDateRules` 多传已移除的 `configRevision` 参数） | 本次比对未发现独有修复 |
| `internal/store/project_cross_project_date_rule_bindings_integration_test.go` | **0 差异**（完全一致） | 缺少最终测试里的 `peer_to_local` 初始排期断言与源任务日期夹具 | 本次比对未发现独有修复 |
| `internal/store/cross_space_record_fields.go` | 工作区仍是旧内联 `FOR UPDATE OF p` 全项目排他锁；`0fbf046` 已重构为 `lockRecordCreationProjects`（对只读日期源降为 `FOR SHARE OF p`，仅锚点与写目标取 `FOR UPDATE OF p`） | 更早期版本，尚未加入 `lockCreateRecordDateRuleMemberAccount` | 本次比对未发现独有修复 |
| `internal/store/record_creation_cross_project_date_rules.go` | 工作区未按可见性预查源项目（`planCreateRecordDateRuleSources` 直接遍历绑定）；`0fbf046` 已升级为通过 `readCreateRecordDateRuleSources` 预检可读端点，确保不可读源不贡献项目锁 | 更早期版本（146 行差异均已被 `0fbf046` 取代） | 本次比对未发现独有修复 |
| `internal/store/record_import_execution.go` | 工作区仍是旧内联 `FOR UPDATE OF p` SQL；`0fbf046` 已复用统一的 `lockRecordCreationProjects(..., true)` 与新 `planCreateRecordDateRuleSources` | 更早期版本 | 本次比对未发现独有修复 |

**归档与处置要求**：离线归档须完整保留 `authz-dateuser-pxdxco4a/` 的 `.git` 索引（5 份暂存内容）与工作区（5 份原始文件），确认归档可还原并在正式切换完成后移除原目录。

---

## 二、子仓库、Worktree 与外部目录核查清单

| 目录 | 类型 | 当前状态（2026-12-05） | 离线归档与正式切换后处理方式 |
|---|---|---|---|
| `backend/` | 主 Git 仓库（`master` `0fbf046`） | 干净；含 `feature/authz`、`feature/views`、`feature/search-perf` 全量历史 | 完整归档 `.git`（含 refs/reflog/objects）；作为核心后端无损并入根 Monorepo 的 `backend/` |
| `frontend/` | 独立 Git 仓库（`master` `8d68432`） | 干净；含 3 笔历史提交 | 完整归档 `.git`；无损并入根 Monorepo 的 `frontend/` |
| `backend-import/` | **独立 Git 仓库（非 worktree）** | 工作区干净（0 dirty、0 stash）；`cd95099` 已在冻结主线，但历史提交 **`12ab9b57`**（`feat: add record import sessions with column mapping and preview`）与 **`828e1f81`**（`feat: add record import templates, streaming parser and export round-trip`）仅可在该独立仓库读取、在 `backend/` 不可读取 | **完整归档其 `.git`（确认可读取 `12ab9b57` 与 `828e1f81` 提交对象）**；正式切换完成后直接移除目录（**不可用 `git worktree remove`**） |
| `backend-perf/` | `backend` worktree（detached `6dbe5e3`） | 干净（0 dirty）；`6dbe5e3` 为 `master` 祖先 | 纳入离线归档；正式切换后 `git worktree remove` + `prune` |
| `backend-authz/` | `backend` worktree（`feature/views` `984c768`） | 干净（0 dirty）；`984c768` 为 `master` 祖先 | 纳入离线归档；正式切换后 `git worktree remove` + `prune` |
| `backend-search/` | `backend` worktree（`integration/search-hardening` `0fbf046`） | 干净（0 dirty）；`0fbf046` 即当前 `master` | 纳入离线归档；正式切换后 `git worktree remove` + `prune` |
| `backend-eng/` | Wave A Gemini worktree（`chore/foundation-tooling-e4`） | 活跃（含 G-A1/G-A2 及修订提交） | 合入候选仓并通过门禁、正式切换后移除 |
| `backend-arch/` | Wave A Codex worktree（`refactor/foundation-arch-authz` `eae3798`） | 干净（已完结 C-A1/C-A2/C-A3） | 合入候选仓并通过门禁、正式切换后移除 |
| `backend-plan/` | 空目录 | 空（0 文件） | 正式切换后直接删除 |
| `authz-dateuser-pxdxco4a/` | 无提交孤儿目录 | 本次比对未发现独有修复（见第一节） | 完整归档两套原始文件（暂存区 + 工作区）；正式切换后直接删除 |
| `backend/.dev-worktrees/` | 嵌套残留目录 | 仅含 `metrics-verifier/staticcheck.exe`（15.4 MB）与空目录 `notification-verify/`；G-A1 已用 `backend/tools.mod` 固定 `staticcheck v0.6.1` 彻底替代 | 纳入离线归档；正式切换后整目录移除 |
| `ArnoldVolumeDemo/` | 外部 3D 素材目录 | 4 个文件（`Beam.exr`、`Beauty.png`、`RedBeam.ma`、`Volume.png`，约 4.2 MB）；用户已确认与 Ones 无关 | 移出 `D:\Workspace\Bubble\ones`，不纳入 Monorepo |

---

## 三、根目录临时杂物、历史 Staticcheck 脚本与文档失效链接盘点

### 3.1 根目录点文件/临时目录与 4 份历史 Staticcheck 脚本
- **数量与体积**：共 **618 项**（**582 个临时文件**约 **75.33 MB** + **36 个临时目录**），主要为 `.authz-*`、`.tree-views-*`、`.foundation-*`、`.az7qa-*`、`.metrics-claude-*` 等过程补丁、临时脚本与回归原始日志。
- **4 份引用旧 `staticcheck.exe` 的历史回放脚本（归档时显式记录）**：
  1. `.authz-final-rebase-gate.pending.ps1`
  2. `.authz-stage6-gate-template.pending.ps1`
  3. `.authz-stage7-early-gate-template.pending.ps1`
  4. `.authz-step6-field-api-retry-gate.pending.ps1`
- **处理原则**：完整纳入离线归档并保留验收证据，**绝不入 Git**；正式切换清扫时保留 `.github/` 等正式交付目录，清空其余 618 项，并在 Monorepo 根目录 `.gitignore` 中明确屏蔽 `.ones-*`、`.regress.lock/`、`*.pending.*`、`*.tmp.*`。

### 3.2 文档中指向根目录临时文件与待拆 Worktree 的相对链接清单（共 82 处）
以下 82 处相对链接（30 处根目录临时路径 + 52 处旧 worktree 路径）会被 `scripts/task.ps1 -Task docs-check` 与 `.github/workflows/ci.yml` 拦截，须在候选仓单独立提交修正并按候选仓实际文件逐一校验：

| 文档 | 待修复死链数 | 类别 | 涉及行号与目标模式 | 处置方式 |
|---|---:|---|---|---|
| [tree-views-review.md](tree-views-review.md) | **19 处** | 根目录隐藏临时文件 | L70、L86(×3)、L92、L115、L117、L123、L153、L159(×2)、L163、L165(×2)、L167(×2)、L175、L181、L195（指向 `../.tree-views-*.pending.{log,md,json}`） | 保留正文表格中的提交号、验证树与实测数据，移除指向本地临时日志的超链接改为纯文本注明 |
| [rewrite-progress.md](rewrite-progress.md) | **11 处** | 根目录隐藏临时文件 | L744、L748、L750、L752(×2)、L756（`../.tree-views-*`）；L768、L772(×2)、L774、L778（Codex Wave A 的 `../.foundation-c-a{1,2,3}-*.pending.log` 与 `../.az7qa-a361.tmp/*.md`） | 保留正文完整结论，移除指向本地临时日志/目录的超链接 |
| [tree-views-review.md](tree-views-review.md) | **33 处** | 旧 worktree 路径 | L22、L24、L41、L47、L62、L82、L84、L105、L107、L134、L138、L140、L157、L161、L163、L165（指向 `../backend-authz/...`） | 统一替换为 Monorepo 永久路径 `../backend/...` |
| [authorization-review.md](authorization-review.md) | **12 处** | 旧 worktree 路径 | L3、L11(×2)、L35(×2)、L70(×2)、L74(×2)、L107、L172、L265（指向 `../backend-authz/...`） | 统一替换为 `../backend/...` |
| [phase9-design-review-codex.md](phase9-design-review-codex.md) | **6 处** | 旧 worktree 路径 | L13、L72、L78、L88（指向 `../backend-authz/...`） | 统一替换为 `../backend/...` |
| [rewrite-progress.md](rewrite-progress.md) | **1 处** | 旧 worktree 路径 | L770（指向 `../backend-arch/internal/store/authorization_read_baseline_test.go`） | 统一替换为 `../backend/internal/store/authorization_read_baseline_test.go` |

---

## 四、格式规范与换行配置待办（候选仓独立提交验证）

1. **6 个基线存量 `gofmt` 未格式化文件**（存在于冻结基线 `0fbf046`，使用 Go 1.25.0 工具链自带 `gofmt` 检出）：
   - `internal/bench/seed.go`
   - `internal/bench/seed_prototype.go`
   - `internal/bench/seed_test.go`
   - `internal/store/notification_template.go`
   - `internal/store/platform_holiday_calendar_test.go`
   - `internal/store/record_plan_topology_entrypoints_integration_test.go`
2. **版本化 `.gitattributes` 换行规则**：在 Monorepo 根目录纳入统一 `.gitattributes`（`*.go text eol=lf`、`*.sql text eol=lf`、`*.yaml text eol=lf`、`*.yml text eol=lf`、`*.md text eol=lf`、`*.ts text eol=lf`、`*.tsx text eol=lf`、`*.sh text eol=lf`、`*.ps1 text eol=crlf`），并已在 `.github/workflows/ci.yml` 中配置 `.gitattributes` 变更同时触发 `docs-check`、`frontend-check` 与 `backend-fast`（`fmt-check -StrictLF`）。

---

## 五、Sync Gate 1 标准执行顺序（先验证可恢复归档，再候选仓验收，最后切换与清扫）

1. **离线归档并验证可恢复性（动任何原仓库前必做）**
   - 完整归档 Git 元数据、全部 refs、reflog、暂存区、工作区与验收证据，明确覆盖：
     - `backend/.git` 与 `frontend/.git` 全量对象/引用/reflog；
     - `backend-import/.git`（验证归档可恢复并可读出 `12ab9b57`、`828e1f81`、`cd95099`）；
     - `authz-dateuser-pxdxco4a/` 两套原始文件（5 份暂存区内容 + 5 份工作区内容）；
     - `backend/.dev-worktrees/`、4 份历史 Staticcheck 脚本、全部 618 项根目录过程产物与 `docs/`/`deploy/`/`scripts/`。
   - 在临时目录执行归档还原抽检（验证 `git fsck` 与关键提交对象可读）后再进入下一步。
2. **在隔离候选仓合入两条 Wave A 分支与根目录交付**
   - 在隔离目录初始化统一 Monorepo，无损并入 `backend/`（含 `0fbf046`、Gemini `chore/foundation-tooling-e4` 与 Codex `refactor/foundation-arch-authz`）、`frontend/` 与根目录交付（`Makefile`、`scripts/`、`deploy/`、`.github/`、`docs/`、`.gitattributes`、`.gitignore`、`compose.yaml`、`README.md`）。
   - 确认 `git cat-file -e '0fbf046^{commit}'` 可直接读取原冻结提交且 `git log --follow` 历史完整。
   - 明确 `table-ownership.yaml` 的**唯一维护位置**为仓根 `docs/arch/table-ownership.yaml`（移除 `backend/docs/arch/` 重复副本，令 `archguard` 读取同一份清单），并在候选仓 `backend/` 目录实测通过 `go run -mod=readonly ./cmd/archmap -check -out ../docs/arch` 与 `go test -mod=readonly -count=1 ./internal/archguard`。
3. **在候选仓完成全套门禁与镜像验证并提交证据复核**
   - 单独提交整理 6 个基线格式文件与 82 处旧文档引用，按候选仓实际文件校验相对链接，验证干净检出通过 `fmt-check -StrictLF` 与 `docs-check`；
   - 在独立临时 PG 17 实例完成全量回归（`./internal/store -p 1 -parallel 2`、其余包、`vet`、`staticcheck U1000`、`check-contracts`、`check-arch -StrictArch`、`check-schema` 与 0 残留库/角色核验）；
   - 用固定基础镜像 digest 的 `deploy/docker/backend.Dockerfile` 构建镜像，在独立临时 PG 17 容器验证 `ones migrate`、`ones search-reindex` 与 `ones serve` 的 `GET /healthz` 健康检查；
   - 推送候选远端验证真实 GitHub Actions PR 门禁（纯文档 PR 绿灯、破坏契约 PR 红灯、核对 Required Status Check 名称 `CI Gate (Required Status Check)`），全部证据提交复核。
4. **复核批准后正式切换并清扫原工作区**
   - 正式切换工作区到已验证的 Monorepo；
   - 按第二节与第三节核验清单清扫旧 worktree、`backend-import/`、`authz-dateuser-pxdxco4a/`、`backend/.dev-worktrees/`、618 项根目录临时杂物并移出 `ArnoldVolumeDemo/`，**严格保留 `.github/` 等交付目录**；
   - 清扫后再复跑一次本地快门禁确认工作区干净可用，正式宣布进入 Wave B。
