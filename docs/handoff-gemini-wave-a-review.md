# Gemini Wave A 审核修订交接

2026-12-05 · G-A1 工具链、G-A2 PostgreSQL 测试夹具、G-A3 CI 与清扫审计

**当前结论：暂缓 Sync Gate 1 正式切换。** Gemini 隔离候选 `c05bd13` 已有全量回归与镜像冒烟证据。外部库默认模式、实际文档链接、架构清单入口及正式验收证据仍有缺口，详见末尾的修订复核。

## 对照版本与工作范围

| 对象 | 位置 | 审核版本 |
| --- | --- | --- |
| 冻结基线 | `backend` 的 `master`，标签 `v0.9-pre-hardening-baseline` | `0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5` |
| Gemini G-A1 | `backend-eng` 的 `chore/foundation-tooling-e4` | `0c1366b965daa79163172936a56db03a4019ed50`，树 `083b263fd52ed46cb38433414237d2bfc7c74a57` |
| Gemini G-A2 | 同上 | `125a5e8baafb55ee11571348f3082a43d40cbc4f`，树 `8b73292374c4ef33ee11298e5a7855450005f908` |
| Codex C-A1–C-A3 | `backend-arch` 的 `refactor/foundation-arch-authz` | `eae3798752e2b3c5902a6fcd4291c169a732aca5` |

G-A3 的 CI、统一命令和审计材料目前位于工作区根目录。验收时把两条分支和根目录交付都放进同一个候选仓，PostgreSQL 与 Docker 测试使用独立临时实例。正式合仓、修改 `master` 和清扫原目录留到门禁复核之后。 [Gemini 基座计划](plan-gemini-foundation.md) · [Wave A 进度](rewrite-progress.md)

## L2 管理员延迟复测

冻结基线 `0fbf046` 对照 Codex 隔离候选 `2fdc8fe`。两版用同一份探针、同一个临时 PostgreSQL 17.7 实例和一次播种的 S/42 数据（50 个项目、20,000 条工作项）。四组顺序为 AB、BA、AB、BA。每组每版、每场景热身 50 次后采样 700 次，共每版每场景 2,800 个串行样本。采前采后业务数据指纹一致，两版响应内容和 SQL 指纹、调用次数一致。

| 指标（基线 → 候选） | 管理员详情 + 历史 | 管理员 HTTP 列表 |
| --- | ---: | ---: |
| 端到端 p95，各轮中位数 | 48.69 → 48.05 ms | 35.07 → 32.46 ms |
| 配对 p95 差的中位数与范围 | −4.09 ms（−19.89 至 +15.08） | −4.57 ms（−10.67 至 +4.83） |
| 连接池排队和热身后新建连接 | 0 → 0 | 0 → 0 |
| 客户端驱动 SQL，平均 | 27.67 → 27.93 ms | 18.61 → 17.71 ms |
| PostgreSQL 规划 + 执行，平均 | 5.48 → 5.51 ms | 5.04 → 5.06 ms |
| 响应处理，平均 | Store 其余处理 0.37 → 0.40 ms | 服务端映射 + JSON 编码 0.11 → 0.13 ms |

两个场景均有三组候选 p95 更低、一组更高，本次未复现稳定的 p95 退化。详情的配对 p50 中位差为 +0.85 ms。候选 p95 更高的轮次中，最慢 5% 样本的增加主要落在驱动 SQL 区间（详情 +6.70 ms，HTTP 列表 +5.58 ms）。该区间包含往返和读行。PostgreSQL 统计是整轮平均，不能排除单次数据库尾延迟，也不能区分网络和调度。HTTP 短阶段受本机计时粒度影响，小数差值仅供量级参考。此结果适用于串行暖池条件，L2 当前不构成 Sync Gate 1 阻断。

证据包含 8 份采样 JSON、分段报告、运行日志、数据指纹、探针及汇总脚本，共 19 个条目，均已逐文件核对。SHA-256 为 `dad8adced3117b1922f2d60680c7847fcd85812aa9762c73630c27fb360400c2`。 [L2 复测证据包](perf/l2-wave-a-0fbf046-2fdc8fe.zip)

## 阻断项与验收

### 1. PR 路径分流缺少权限

`.github/workflows/ci.yml` 第 18、33、196 行。工作流只授予 `contents: read`。`dorny/paths-filter@v3` 在 `pull_request` 中通过 API 读取文件清单，需要 `pull-requests: read`。`changes` 失败会让所有 PR 的聚合检查失败。

给 `changes` 作业显式授予 `contents: read` 和 `pull-requests: read`。聚合检查应校验分流输出确实为 `true` 或 `false`。保留顶层无路径过滤、PR 内部分流、推送 `master` 全跑和聚合作业 `if: always()` 的结构。

**验收**：候选仓的纯文档 PR 只运行相应检查且聚合通过。故意破坏契约的 PR 运行后端检查且聚合失败。当前作业显示名为 `CI Gate (Required Status Check)`，配置唯一 Required Status Check 时以候选仓 Actions 实际上报的检查名为准。如果候选仓缺少远端或权限，回交时明确这项尚未验证。 [CI 草稿](../.github/workflows/ci.yml) · [paths-filter 官方说明](https://github.com/dorny/paths-filter/blob/v3.0.2/README.md#supported-workflows)

### 2. `go test -json` 漏判子测试跳过

`scripts/task.ps1` 第 162–225 行。现有分支只检查测试名不含 `/` 的 `skip`。权限检查等子测试跳过时，父测试依然可能 `PASS`。包级跳过也只打印，`AllowSkipPattern` 仅凭测试名匹配。

按包名与完整测试路径精确匹配允许清单。对预期执行的包和验收用例确认收到终态，区分正常的 `[no test files]`。保留原生命令非零退出检查。

**验收**：分别验证允许跳过、意外跳过、子测试跳过但父测试通过、必跑用例缺失，以及失败、panic、编译失败和超时。使用现有运行角色集成测试验证子测试跳过能使门禁失败。 [统一任务脚本](../scripts/task.ps1)

### 3. 模板夹具的连接配置、隔离与回收

`backend-eng/internal/store/testdb_harness_integration_test.go` 第 157–172、202–281、305–357、365–419 行。夹具把解析后的 DSN 重拼成 URI，可能丢失特殊字符转义、IPv6 或 Unix socket、多主机与 TLS 验证设置。schema 清理在迁移和播种后才注册。模板克隆在拿到并发槽位、建立数据库后仍有失败路径未完成清理注册。模板库最终删除错误被忽略。

复制 `pgx.ConnConfig` 后调整目标库名和受控的 `search_path`，运行时重连沿用当前夹具的连接配置。资源一创建就注册清理，按关闭连接、删除库或 schema、释放并发槽位的顺序处理，确保超时和失败路径也能回收。使用 `template0` 构建模板，关闭并封存模板连接，由所有者克隆。清理失败要反映在退出状态，整包结束后查验数据库和角色残留。运行角色使用每个克隆独有的名字。

**验收**：覆盖含保留字符的凭据、已有 TLS 或连接参数的配置、建库后故障、迁移或播种失败、清理失败和并发克隆隔离。重跑运行角色、`extensions.pg_trgm`、隔离的 `search_path`、中文 trigram 与授权读取基线用例。验证通过后，CI 对独占 PG 17 服务显式传 `-TestDbMode template-filecopy`。外部 `-DatabaseUrl` 保持由调用方显式启用该模式，`FILE_COPY` 会触发实例级 checkpoint。 [统一任务脚本](../scripts/task.ps1) · [PostgreSQL CREATE DATABASE](https://www.postgresql.org/docs/17/sql-createdatabase.html) · [pgx ConnConfig.Copy](https://pkg.go.dev/github.com/jackc/pgx/v5#ConnConfig.Copy)

### 4. Windows 格式检测与现有 CI 门禁失败

`scripts/task.ps1` 第 409–445 行。Windows PowerShell 7 缺少 `$env:OS` 时会误走严格 LF 分支。本次检查的 PATH `gofmt` 与实际运行的 Go 版本也不同。修正平台检测后仍有 6 个基线文件未格式化。文档门禁另会命中 82 处旧引用。

用当前 Go 工具链中的 `gofmt`，纳入版本化的换行规则，并让 `.gitattributes` 变更触发相关检查。Makefile 当前允许回退到 Windows PowerShell 5.1，平台检测需兼容两个入口，例如使用 `[Environment]::OSVersion.Platform`。如果统一使用 `$IsWindows`，应将 Makefile 和脚本的要求一起更新到 PowerShell 7。单独整理六个格式文件和旧引用。文档正则命中数为 30 处临时路径和 52 处旧工作树路径，修订后再按候选仓实际文件检查相对链接。

**验收**：Windows 和 Ubuntu 的干净检出均通过 `fmt-check -StrictLF`。Windows 去掉 `OS` 环境变量后也能正确识别平台。纯文档 PR 通过。 [格式与链接清单](cleanup-audit.md) · [CI 草稿](../.github/workflows/ci.yml)

### 5. 先验证可恢复归档，再切换与清扫

`docs/cleanup-audit.md` 第五节当前把合并放在备份前，把清扫放在最终回归前。修订为以下顺序。

1. 离线归档并验证恢复 Git 元数据、refs、reflog、暂存区、工作区和验收证据。
2. 在隔离候选仓合入两条 Wave A 分支和根目录交付。确认 `git cat-file -e '0fbf046^{commit}'` 可读取原冻结提交。从候选仓的 `backend/` 模块运行 `go run -mod=readonly ./cmd/archmap -check`。明确 `table-ownership.yaml` 的唯一维护位置。若采用仓库根目录的 `docs/arch`，校验命令加 `-out ../docs/arch`，守卫也应读取同一份清单。
3. 完成格式、文档、全量回归、镜像和真实 PR 门禁验证，提交证据供复核。
4. 正式切换后按已核验的清单清扫，保留 `.github` 等交付目录。

`backend-import` 的 `cd95099` 已在冻结主线。`12ab9b57` 和 `828e1f81` 仍可在独立仓库读取，在 `backend` 不可读取。完整归档应覆盖这两个提交对象。`authz-dateuser-pxdxco4a` 的五份暂存内容和五份工作区内容已逐一核对，两份工作区文件与基线完全相同，其余差异未发现独有修复。归档应保留两套原始文件，并把审计表述改为“本次比对未发现独有修复”。另有四份历史回放脚本引用旧 Staticcheck 二进制，归档时一并记录。 [清扫审计](cleanup-audit.md) · [Codex 线架构清单审查](wave-a-codex-review.md)

## 同批建议

- **Schema 门禁**。目前双库迁移、A 库重跑、打开 `check_function_bodies` 重验 `public` 函数体、审计 SQL、受限角色登录和三项拒权都有实现。建议从 `template0` 建库，核对两库以及 A 重跑前后的结构指纹与迁移校验和。现有表和函数只校验数量下限，审计 JSON 只校验 schema 和基线迁移存在。清理时独立尝试删除每个对象，并让清理失败阻断验收。Ubuntu 首跑记录 PG、`psql` 版本和 55 分钟作业预算。 [统一任务脚本](../scripts/task.ps1) · [CI 草稿](../.github/workflows/ci.yml)
- **命令契约与镜像**。`check-arch` 和 `check-contracts` 要确保指定入口实际执行，Makefile 和 CI 对架构门禁使用同一严格契约。`backend.Dockerfile` 已是双阶段并使用 `10001:10001` 运行，Go 1.25 和 Alpine 的小版本标签会继续更新。固定已验收镜像版本或 digest，在候选仓用同一镜像验证 `migrate`、`search-reindex` 和 `serve` 健康检查。Go 1.27 的 `TrailerPrefix` 问题已核对相应依赖源码，本次未重现该镜像的编译报错。 [Makefile](../Makefile) · [Dockerfile](../deploy/docker/backend.Dockerfile) · [镜像固定说明](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions)
- **E4 的验收口径**。六轮数据可复算 schema 模式 `1,783.8 ms`、首次迁移 `53.1%`、清理 `39.6%`、二次迁移与播种约 `3.0%`。`57.3 ms` 是不含模板初始化的单次夹具成本。报告的全量 `717.34 s` 对历史区间降幅约 `46.6%–49.4%`，含编译外层是 `746.77 s`。`191.3 MiB` 是结束采样，`667.95 s` 是可重叠的测试体累计时间。把 **≤ 13 分钟**作为本机观察目标。设 CI 阈值前，用同一候选提交在 Windows 和 Ubuntu 分别成对跑 `schema` 和 `template-filecopy`，保留原始 JSON、残留查询和内存采样。 [E4 试点数据](e4-speedup-pilot.md)

## 首轮独立验证与回交要求

两笔 Gemini 提交和树哈希已核对，变更限于工具模块和三个测试文件，与 `eae3798` 的改动路径无交集。`tools.mod` 不触发嵌套 `go.mod` 守卫。用 Gemini 的工具模块在 `backend-arch` 实测 Staticcheck `2025.1.1 (0.6.1)`，U1000 通过。`check-arch -StrictArch` 通过，用时 `68.784 s`，三份 `archmap -check` 冻结清单均可复现。以上验证在各自当前工作树上完成。

回交请逐项列出五个阻断的**修订提交、分支、验收命令、退出码和证据位置**，并附候选仓提交或树哈希。全量结果单列 `./internal/store` 的 `-p 1 -parallel 2`、其余包、`vet`、U1000、严格架构检查、临时 PG 残留核验、镜像健康检查和真实 PR 门禁。

## Gemini 最新修订复核

复核对象为 Gemini 隔离 Monorepo 分支 `candidate/wave-a-integration`，提交 `c05bd13b66625dcccf39ad326751b0018bbb0228`，树 `2aa9b07d36caef0940f18249483af7f9b2df6308`。确认冻结 `0fbf046`、Codex 的 M2 `2be0f31` 与 Gemini 夹具修订 `07a48f3` 均为其祖先。候选仍需带入 Codex 文档提交 `c03b6d3` 的 L1 和后续阶段约定，以及本页 L2 证据包。

| 首轮阻断 | 最新复核 | 剩余验收 |
| --- | --- | --- |
| 1. PR 路径分流 | 已授予 `changes` 作业 `pull-requests: read`，`ci-gate` 已检查布尔输出。独立本地模拟 5 类分流和聚合结果符合预期。 | 候选仓当前无远端。真实 GitHub Actions 纯文档 PR、破坏契约 PR、Ubuntu runner 及分支保护的 Required Status Check 尚无运行证据。 |
| 2. 子测试跳过门禁 | 已按包名和完整测试名检查，覆盖子测试、包终态与必跑用例。独立模拟 8 类事件通过，隔离全量无意外跳过。 | 已关闭。 |
| 3. 模板夹具 | 连接配置复制、封存、清理顺序和残留检查已修订。独占 PG 17 的 `template-filecopy` 全量通过。 | **仍阻断。** 外部 `-DatabaseUrl` 默认 `schema` 时，新增全量测试仍硬编码 `FILE_COPY`。模板也仍标记为 `IS_TEMPLATE true`。 |
| 4. 格式与文档 | 候选 `c06c937` 修了 6 个格式文件并纳入 `.gitattributes`，Windows 删除 `OS` 变量后实跑 `fmt-check -StrictLF` 通过。`c05bd13` 清理原 82 处引用，默认 `docs-check` 通过。 | **仍待验收。** `docs-check -VerifyDocTargets` 实跑找到 96 个缺失目标。当前 CI 只运行默认卫生检查，实际目标校验仍需通过。 |
| 5. 归档和切换顺序 | 清扫文档已改成先归档恢复核验，再演练与切换。候选保留冻结对象，现有本地回归与镜像证据可核对。 | **仍待验收。** 尚未取得完整离线归档及恢复记录，需覆盖 `backend-import` 独有提交和孤儿库索引、工作区两套原始内容。 |

### 切换前需要处理的差异

- **外部测试库模式。** `TestHarnessLifecycleCleanupAndConcurrencyOnPostgres` 在第 822、919 行直接选择 `testDBModeTemplateFileCopy`，绕过 `test-all` 对外部库的默认 `schema` 策略。拆出只在独占模板模式运行的生命周期测试，并保留 schema 默认路径的覆盖。第 414 行设置 `IS_TEMPLATE true` 会放宽克隆权限。模板保持 `ALLOW_CONNECTIONS false` 且 `IS_TEMPLATE false` 即可由所有者克隆。分别用临时独占实例验收默认 schema 和显式模板路径。 [PostgreSQL CREATE DATABASE](https://www.postgresql.org/docs/17/sql-createdatabase.html#SQL-CREATEDATABASE-ISTEMPLATE)
- **实际文档目标。** 原 82 处清扫引用已处理，另有 96 个现存缺失目标，例如 `delivery-plan.md` 第 22 行的废弃迁移链接。按目标逐条改成当前文件或标明历史位置，并在候选干净检出运行 `docs-check -VerifyDocTargets`。正式文档门禁应明确覆盖范围。
- **M1 的默认架构入口。** `6aa2d19` 后只跟踪仓根 `docs/arch`。在候选 `backend/` 实跑 `archmap -check` 返回 1，指定 `-out ../docs/arch` 后三份冻结清单通过并返回 0。`archmap` 默认仍指向模块内 `docs/arch`，`archguard` 在根清单缺失时也会回退到模块内。合仓候选应让默认生成、默认检查和守卫都使用仓根路径，并断言根清单缺失时门禁失败。把 `c03b6d3` 的文档改动接到该位置。 [Codex 架构复核](wave-a-codex-review.md)
- **恢复和远端门禁。** 恢复抽检要能读取 `12ab9b57`、`828e1f81`，恢复孤儿库的五份暂存和五份工作区文件，并记录 refs、标签及 reflog。当前候选保有冻结提交对象，冻结标签仍需纳入最终候选或归档恢复验收。取得真实 PR 门禁运行记录后再复核正式切换。 [清扫审计](cleanup-audit.md)

### 已验证的运行证据

Gemini 的 `candidate-full-regression.log` 显示双空库结构指纹一致、71 个函数体和受限角色检查通过。Store 862 项通过、4 项按预期跳过，API 339 项全过。库和角色零残留，`vet`、U1000、9 项契约和严格架构门禁通过。候选镜像冒烟日志记录 `migrate`、`search-reindex` 和非 root `serve` 的 `/healthz` 返回 200。镜像日志未绑定候选提交 SHA，最终整合后应将镜像验证和回归证据统一绑定到待切换提交。此轮复核核对了已有全量和镜像记录，独立复跑了局部检查。
