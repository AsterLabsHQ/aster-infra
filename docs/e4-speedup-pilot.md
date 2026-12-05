# E4 测试提速：量化拆解与模板库克隆 A/B 试点报告（G-A2）

> **实验日期**：2026-12-05（按交叉审核反馈补充口径说明与夹具加固）
> **代码基线**：`backend` `master` 冻结提交 `0fbf046dd4dd3e15ed7c62a4e078aa89d94a58f5`（标签 `v0.9-pre-hardening-baseline`），实验分支 `chore/foundation-tooling-e4`（工作树 `backend-eng`）
> **核心结论**：**收益显著，可作为独占 PG 17 实例的显式提速模式启用**；单包 `./internal/store` 全量耗时由历史区间 **1,342.9–1,417.8 秒（22.4–23.6 分钟）**降至 **717.34 秒（11.96 分钟，降幅 46.6%–49.4%；含编译外层耗时 746.77 秒）**，建库夹具总开销由 ~856 秒压缩至 **29.41 秒（占进程时长 4.1%）**，PG 容器结束内存采样仅 **191.3 MiB**。现阶段将 **≤ 13 分钟**作为**本机观察目标**；正式 CI 验收阈值须在设定前用同一候选提交在 Windows 和 Ubuntu 上成对实测 `schema` 与 `template-filecopy`（留存原始 JSON、残留查询和内存采样）后再定稿。

---

## 一、实验设计与夹具加固要点

### 1.1 硬件与运行参数
- **宿主机**：Windows 工作站（16 GB 级别内存保护策略，遵守 `.regress.lock` 独占回归锁）
- **Go 工具链**：`go1.25.0`（`backend/go.mod` 固定版本）
- **PostgreSQL**：独立临时 Docker 容器 `postgres:17-alpine`（PostgreSQL 17.7），启动参数：
  - `--tmpfs /var/lib/postgresql/data:rw,size=805306368`（768 MiB tmpfs）
  - `-e POSTGRES_INITDB_ARGS=--locale=en_US.utf8`
  - `-c max_wal_size=192MB -c shared_buffers=96MB`
- **并发参数**：`-p 1 -parallel 2`；模板模式额外配置信号量上限 `ONES_TEST_DB_MAX_CLONES=4`。

### 1.2 四种夹具模式（`ONES_TEST_DB_MODE`）与 Blocker #3 加固
实现位于 [testdb_harness_integration_test.go](../backend/internal/store/testdb_harness_integration_test.go) 与 [testdb_harness_test.go](../backend/internal/store/testdb_harness_test.go)（分支 `chore/foundation-tooling-e4`）：
1. **`schema`（默认/基线）**：每次调用 `openProjectModelTestDB` 执行 `CREATE SCHEMA` → 第 1 次 `Migrate` + `SeedDemo` → 第 2 次 `Migrate` + `SeedDemo` → 测试本体 → `DROP SCHEMA CASCADE`。
2. **`schema-once`（对照：仅去二次校验）**：保留每次 `CREATE SCHEMA` + 第 1 次 `Migrate` + `SeedDemo` + `DROP SCHEMA CASCADE`，跳过夹具内第 2 次 `Migrate` + `SeedDemo`（由独立用例 `TestBaselineMigrateAndSeedIdempotencyOnPostgres` 专门验证双加载与双种子幂等性）。
3. **`template-wal`** / **`template-filecopy`**：
   - **连接配置无损复制**：废弃字符串 URI 重拼，全程复制 `pgx.ConnConfig.Copy()` 后仅调整 `Database` 与 `RuntimeParams["search_path"]`，完整保留含保留字符凭据、IPv6、Unix socket、多主机 `Fallbacks`、TLS 验证与连接参数；运行时重连通过并发安全的 `testDBConfigFor(t, db)` 复用当前克隆配置。
   - **基于 `template0` 构建并封存**：`CREATE DATABASE <tpl> WITH TEMPLATE template0` → 建独立业务 schema → 1 次 `Migrate`（含 `extensions.pg_trgm`）+ 1 次 `SeedDemo` + `ANALYZE` → 关闭连接 → `ALTER DATABASE <tpl> ALLOW_CONNECTIONS false` → 终止并等待零活跃后端 → `ALTER DATABASE <tpl> IS_TEMPLATE true`，由同一所有者按 `STRATEGY WAL_LOG` / `FILE_COPY` 克隆。
   - **即时 LIFO 清理与退出码传播**：获取并发槽位、建库/建 schema、打开连接均在创建后第一时间注册 `t.Cleanup`，按“关闭连接 → 删除库/schema → 释放并发槽位”严格 LIFO 回收；`TestMain` 结束时检查模板库删除错误并主动核验当次 `runID` 的残留数据库与残留角色，任一异常即强制返回非零退出码。
   - **每克隆独立运行角色名**：`runtime_schema_integration_test.go` 使用 `testRuntimeRoleName(t)`（`ones_rt_<runID>_<uniq>_runtime`），防止并发克隆在全局 `pg_roles` 上冲突。

### 1.3 四类必覆边界与新增故障注入验收
1. **多连接重连与运行角色授权**：`TestRuntimeSchemaReadinessOnPostgres`（独立运行角色名 + `testDBConfigFor` 重连 + 权限漂移拒启动）。
2. **`pg_trgm` 的 `extensions` 隔离与中文 trigram**：`TestSearchTrigramSchemaIsolationOnPostgres`（2 个 `t.Parallel()` 子测试验证 `extensions.pg_trgm`、隔离 `search_path`、`search_documents_content_trgm` 索引计划）。
3. **双事务锁顺序与并发撤权竞争**：覆盖令牌撤权/停用、通知合并串行化、草稿依赖组撤权、最近访问 100 条并发裁剪、空间访问并发决策、归档与租户停用锁序、导入取消并发等 6 项高并发测试。
4. **配置保留、故障回滚、清理退出码与并发隔离专项**：新增 `TestCloneConnConfigPreservesCredentialsTLSAndParams`、`TestFinalizeTestMainExitCodeReflectsCleanupFailure` 与 `TestHarnessLifecycleCleanupAndConcurrencyOnPostgres`（含保留字符密码实测、迁移/播种失败清理、建库后故障清理与槽位释放、清理失败非零退出码、残留角色审计、封存模板拒直连及 3 并发克隆隔离）。

---

## 二、21 项典型测试 6 轮受控 A/B 实测与阶段拆解

预编译同一份 `go test -c` 二进制（消除编译抖动），在同一临时 PG 17 容器内交替执行 6 轮，共匹配 **21 项集成测试 / 22 次 `openProjectModelTestDB` 调用**。**全 6 轮均为 `ExitCode=0`、`Passed=21`、`Failed=0`、`Skipped=0`、`LeakedDBs=0`、`LeakedRoles=0`**。

### 2.1 六轮原始数据对比表

| 轮次 | 模式 | 总 Wall (s) | 夹具总耗时 (ms) | 模板初始化 (ms) | Create (ms) | Migrate1 (ms) | Seed1 (ms) | Migrate2 (ms) | Seed2 (ms) | Drop (ms) | 测试体累计 (ms) | 结束 PG 内存 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 | `schema` | 148.10 | 40,291 | 0 | 192 | 21,582 | 1,503 | 1,014 | 172 | 15,826 | 108,538 | 449.8 MiB |
| R2 | `schema-once` | 145.16 | 38,761 | 0 | 220 | 21,356 | 1,638 | 0 | 0 | 15,546 | 106,247 | 504.4 MiB |
| R3 | `template-wal` | 100.44 | 2,633 | 1,075 | 1,055 | 0 | 0 | 0 | 0 | 503 | 96,186 | 333.9 MiB |
| R4 | `template-filecopy` | 111.33 | 2,461 | 1,247 | 776 | 0 | 0 | 0 | 0 | 436 | 107,044 | 335.3 MiB |
| R5 | `schema`（复测） | 153.87 | 38,196 | 0 | 197 | 20,112 | 1,447 | 1,043 | 161 | 15,233 | 116,512 | 485.7 MiB |
| R6 | `template-filecopy`（复测） | 99.60 | 2,442 | 1,134 | 767 | 0 | 0 | 0 | 0 | 540 | 95,371 | 400.9 MiB |

### 2.2 基线 `schema` 模式单次建库耗时拆解（R1+R5 44 次调用均值）

| 阶段 | 单次平均耗时 | 占夹具耗时比例 | 技术归因 |
|---|---:|---:|---|
| **首次 `Migrate`（`0001_baseline.sql`）** | **947.6 ms** | **53.1%** | 解析并创建 178 张应用表、387 条外键、71 个 SQL 函数、56 个触发器与数百个索引 |
| **`DROP SCHEMA ... CASCADE`** | **705.9 ms** | **39.6%** | 递归遍历 `pg_depend` 依赖图逐对象清理 178 表/387 外键/71 函数，造成严重目录锁与系统表膨胀 |
| **首次 `SeedDemo`** | **67.0 ms** | **3.8%** | 写入演示租户/项目/工作项与初始搜索索引 |
| **二次 `Migrate`（校验和核对）** | **46.8 ms** | **2.6%** | 仅核对 `schema_migrations` 校验和 |
| **`CREATE SCHEMA`** | **8.8 ms** | **0.5%** | 创建空命名空间 |
| **二次 `SeedDemo`（幂等跳过）** | **7.6 ms** | **0.4%** | 检测到演示租户已存在直接跳过 |
| **单次夹具合计** | **1,783.8 ms** | **100.0%** | **92.7% 耗时集中在首次 `Migrate`（53.1%）与 `DROP SCHEMA CASCADE`（39.6%）** |

- `schema-once`（仅去二次校验）单次仅省 **54.4 ms（约 3.0%）**，印证了 Codex 关于二次迁移/种子占比很低的判断。
- `template-filecopy` **不含一次性模板初始化（1.11–1.25 s）的单次夹具成本**降至 **57.3 ms**（克隆 35.1 ms + `DROP DATABASE WITH (FORCE)` 22.2 ms，约 31.1× 提速）。

---

## 三、全量 `./internal/store` `template-filecopy` 整包实测

在独占 `.regress.lock` 与全新临时 PG 17 容器中完整执行 `./internal/store`（`-p 1 -parallel 2 -count=1 -timeout 30m`）：

| 指标 | 历史 `schema` 区间（Wave A C-A1/C-A2/C-A3） | `template-filecopy` 实测（首轮 `125a5e8`） | 变化与口径说明 |
|---|---|---|---|
| 通过 / 失败 / 允许跳过 / 意外跳过 | 858 / 0 / 4 / 0 | **859 / 0 / 4 / 0** | 零失败、零意外跳过 |
| `openProjectModelTestDB` 调用次数 | 480 次 | **480 次** | — |
| 测试进程 Wall 耗时 | `1,342.9 – 1,417.8 s`（22.4–23.6 min） | **717.34 s（11.96 min）**（含编译外层 `746.77 s`） | 相对历史区间降幅 **46.6%–49.4%** |
| 建库与清理总开销（`total_harness_ms`） | ~856 s（按 1,784 ms × 480 推算） | **29.41 s**（init `1.11 s` + clone `15.28 s` + drop `13.02 s`） | 仅占测试进程 Wall 时长 4.1% |
| 测试体累计时间（`test_body_ms`） | — | **667.95 s**（`-parallel 2` 下可重叠的各测试体累计时长） | 主要剩余时间已在测试本体 |
| 并发活跃克隆峰值（`peak_active_clones`） | — | **2**（模板库体积 18.16 MiB） | 磁盘与内存余量充裕 |
| PG 容器结束内存采样（`docker stats`） | 450–504 MiB（22 次试点后即达此值） | **191.3 MiB**（启动 67.86 MiB，结束后采样值） | 消除单库 `pg_depend` 膨胀 |
| 结束后残留库 / 残留运行角色 | 0 / 0 | **0 / 0** | 100% 干净回收 |

### 3.1 首轮 `template-filecopy` 原始 Profile JSON
```json
{
  "calls": 480,
  "create_ms": 15284,
  "drop_ms": 13019,
  "migrate1_ms": 0,
  "migrate2_ms": 0,
  "mode": "template-filecopy",
  "peak_active_clones": 2,
  "seed1_ms": 0,
  "seed2_ms": 0,
  "template_init_ms": 1106,
  "template_size_bytes": 19038735,
  "test_body_ms": 667953,
  "total_harness_ms": 29411,
  "wall_ms": 717343
}
```

---

## 四、启用边界与验收口径

1. **独占实例 vs 外部共享实例策略（重要）**
   - `STRATEGY FILE_COPY` 在 PostgreSQL 15+ 中会触发**实例级 `CHECKPOINT`**；
   - 因此 **CI（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）对独占 PG 17 服务容器显式传入 `-TestDbMode template-filecopy`**；[scripts/task.ps1](../scripts/task.ps1) `test-all` 仅在自建独占临时 PG 容器时默认启用 `template-filecopy`；
   - **当调用方传入外部 `-DatabaseUrl` 时，默认保持 `schema` 模式**，必须由调用方显式指定 `-TestDbMode template-filecopy`（或 `ONES_TEST_DB_MODE=template-filecopy`）才启用。
2. **本机观察目标与 CI 正式阈值制定方式**
   - **本机观察目标**：拆包前单体 `./internal/store` **≤ 13 分钟**（全仓含 `internal/api` ≤ 17 分钟）；Wave B 按领域拆包后按子包并行回归目标 1–2 分钟/模块。
   - **正式 CI 阈值前置条件**：在把 CI 耗时线写死为硬门禁前，须使用同一候选提交在 **Windows 和 Ubuntu** 上分别成对跑 `schema` 与 `template-filecopy`，留存原始 `E4_PROFILE_JSON`、残留库/角色查询结果与内存采样后再正式落盘。
