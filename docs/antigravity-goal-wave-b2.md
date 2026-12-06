# Antigravity 总目标：Wave B-2 并行推进（前端 TS SDK + E5 可观测性 + 首个读侧查询切片）

本阶段在 Wave B-1（`G-B1` `internal/platform` `723a49c`、`G-B2` 区域节假日切片 `ae2aa8d`、`docker.yml` TCP 就绪修复 `653b1ef`）全部合并 `master` 后启动，**与 Codex 的 `openplatform` 写侧拆包（`refactor/domain-openplatform`）完全零文件冲突并行推进**。

包含 3 条独立交付轨道（适合在多根工作区 `D:\Workspace\aster\aster.code-workspace` 下用 `/swarm` 并行或按序 `/goal` 推进；**每条轨道单独开分支、提独立 PR、等全部 GitHub Actions 检查绿灯后合并 `master`**）：

---

## 轨道 1（`aster-web` 独立仓库，零后端冲突）：`G-D3` 前端 OpenAPI → TypeScript SDK 自动化与漂移门禁

- **仓库与分支**：`D:\Workspace\aster\aster-web`，基于 `origin/master` 拉分支 `feat/openapi-ts-sdk`。
- **任务要求**：
  1. 复用并完善 `scripts/sync-openapi.ps1`，从 `../aster-server/api/openapi.yaml` 同步受管契约副本（如 `contracts/openapi.yaml`）；
  2. 在 `package.json` 固定版本引入 `openapi-typescript`（及配套轻客户端工具，如 `openapi-fetch` 或极简 fetch 封装），新增 `npm run api:generate` 与 `npm run api:check`（重新生成并断言 `src/api/generated/` 零漂移）；
  3. 生成 `src/api/generated/` 类型定义，并提供类型安全的新客户端入口（与现有 `src/api.ts` 共存、不破坏任何现有页面编译，为后续逐步替代 3,005 行手写 `src/api.ts` 铺路）；
  4. 将 `npm run api:check` 接入 `aster-web/.github/workflows/ci.yml`（作为 `Frontend typecheck and build` 必跑门禁），确保未来契约漂移必红；
  5. 确认 `npm run typecheck`、`npm run build`、非 root Nginx 容器 `/healthz` 冒烟、`Security & Supply Chain`（`gitleaks` + `npm audit`）全部绿灯，合并 `aster-web` `master` 并验证 GHCR 发布。

---

## 轨道 2（`aster-server` + `aster-infra`）：`G-B3` E5 可观测性三支柱（Wave C SQ-6 硬前置）

- **分支与隔离**：
  - 后端：`D:\Workspace\aster\aster-server`（如与轨道 3 并行请使用独立 worktree），基于 `origin/master`（至少 `653b1ef`）拉分支 `feat/observability-otel`；
  - 基础设施：`D:\Workspace\aster\aster-infra`，拉分支 `feat/observability-collector`。
- **任务要求**：
  1. 新建 L1 平台包 `internal/platform/telemetry`（`archguard` 自动归类 L1，零业务依赖），提供按配置开关的 OTel MeterProvider / TracerProvider 初始化与优雅关闭；
  2. **OTel Metrics（严守低基数红线，严禁把 `tenant_id`/`member_id`/`record_id`/`project_id` 作为指标属性）**：
     - HTTP 层：请求计数、错误码分布、按路由模板分组的延迟直方图；
     - 数据库层：定期采集 `sql.DBStats`（`OpenConnections`、`InUse`、`Idle`、`WaitCount`、`WaitDuration`）及关键事务耗时/慢查询计数；
     - 事件与 Worker 层：`event_outbox` / `event_relay_queue` 积压与最老未处理事件年龄指标、Worker 执行耗时与重试计数；
  3. **OTel Distributed Tracing**：
     - HTTP 中间件提取/生成 `trace_id` 并与现有 `X-Request-ID` 双向关联记录在结构化日志中；
     - 透传 trace 上下文至数据库执行、Outbox/Kafka 消息头与 Worker 消费链路；
  4. 升级 `aster-infra/deploy/observability/collector.yaml` 补全 `metrics` + `traces` pipeline，并在 `aster-infra/compose.yaml` 中确保配置通过 `docker compose config -q`；
  5. 补齐单测（覆盖低基数属性校验、无 exporter 时的安全 noop 降级、trace context 透传），在 `aster-server` 开 PR 过全量 `CI Gate` + `Security & Supply Chain` + `Container Build & Smoke` 后合并。

---

## 轨道 3（`aster-server` 独立 worktree）：`G-B4` 首个读侧查询包切片 — `internal/query/views`

- **分支与隔离**：若与轨道 2 并行，从 `D:\Workspace\aster\aster-server` 新建独立 worktree `D:\Workspace\aster\aster-server-query` 拉分支 `refactor/query-views`（基于 `origin/master`，至少 `653b1ef`）。
- **任务要求**：
  1. 新建 L4 只读查询包 `internal/query/views`（`archguard` 强制 `SQLReadOnly`，**零导入 `internal/store`**），直接消费 `internal/authz`、`internal/authzsql` 与 `internal/platform/{db,errs}`；
  2. 迁出**项目视图列表/详情/树形视图查询**相关只读查询路径（参照 `docs/arch/context-map.md` 与 `docs/arch/dependency-map.md` 的 `views` 读入口，如 `record_tree_query*` / `project_view` 读投影），经窄只读端口接入 `internal/api/views`（在 `internal/archguard/packages.go` 登记 `{"internal/api", "internal/api/views"}`）并同步删除对应旧 `api.Store` 与 `*store.Store` 只读方法，**零转发壳子**；
  3. 严格通过：
     - **双世界不干扰测试（含全部续页游标）**；
     - 关键查询 SQL 往返数及 `EXPLAIN` 计划对照零未解释退化；
     - `make fmt-check`、`vet`、`lint`、`check-contracts`、`check-arch`、`test-unit` 及真实 PG 17 集成测试；
     - S 档 `make bench-fast`（33 项无退化，跑前确认无其他重型 PG 进程同机争抢）；
  4. 推分支开 PR，等 GitHub Actions `CI Gate` + `Security & Supply Chain` + `Container Build & Smoke` 全绿后合并 `master`。

---

## 并行红线（与 Codex 零冲突约束）

1. **严禁触碰 Codex `openplatform` 负责的文件**：`internal/store/application_*`、`internal/store/event_subscription_*`、`internal/store/webhook_*`、`internal/api/applications.go`、`internal/api/application_oauth.go`、`internal/api/event_subscriptions.go`、`cmd/ones/webhook_worker.go`、`internal/domain/openplatform/**`、`internal/api/openplatform/**`。
2. **禁止直推 `master`**；提交作者统一使用 GitHub noreply（`dearyangyu <66211919+dearyangyu@users.noreply.github.com>`），严禁任何个人邮箱或高熵测试假密钥触发 `gitleaks`。
3. 轨道 2 与轨道 3 合并前若 `origin/master` 前进，先干净 rebase 再合并；每条轨道独立开 PR、独立验绿、独立合并。
