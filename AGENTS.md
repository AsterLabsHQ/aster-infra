# aster-infra 开发约定

本仓负责部署拓扑、公共基础设施、跨仓验收与产品文档。先看[工作区指南](docs/workspace-guide.md)确认归属。Go 业务代码在 `aster-server`，完整前端在 `aster-web`。

## 架构与领域引用

- 同级检出后端时先读 `../aster-server/AGENTS.md`。查领域归属用 `aster-server/docs/arch/context-map.md`，查表的写入所有者用 `aster-server/docs/arch/table-ownership.yaml`。本仓只保留[架构资料入口](docs/arch/README.md)。
- HTTP 契约以 `aster-server/api/openapi.yaml` 为准。领域规则、权限校验和事务边界由后端实现。验收脚本通过公开接口验证行为，场景准备与数据库断言遵循现有夹具约定。
- 更新跨仓契约时同步相关场景，按[版本兼容流程](README.md#server-compatibility-checks)核对 CI 固定的后端提交。脚本复用[命令选择器](scripts/acceptance/server-command.ps1)，优先构建 `./cmd/server`。`./cmd/ones` 只兼容历史版本。

## 基建引用

| 范围 | 维护入口 | 变更时核对 |
| --- | --- | --- |
| 启动与构建 | [Compose](compose.yaml) · [本地运行说明](README.md) | 默认 PostgreSQL 17，按需启用 `fullstack`、`event-bus`、`observability`。核对构建上下文与后端入口 |
| 完整本机环境 | [单文件 Compose](compose.all.yaml) · [启动和登录](docs/discovery.md#完整后端一键启动) · [初始化](deploy/all/) | 执行 `bash deploy/all/check.sh`，改动初始化还需隔离冷启动和保留卷重建 |
| 服务发现 | [私有网络与进程](compose.discovery.yaml) · [启动和凭据](docs/discovery.md) · [验收](scripts/acceptance/discovery.sh) | 运行 `bash deploy/discovery/check.sh`，跨仓改动另跑真实注册、鉴权及故障恢复演练 |
| 数据库 | [运行角色授权](deploy/postgres/provision-runtime.sql) · [结构审计](scripts/audit-postgres-schema.sql) | 迁移与运行角色分离，和后端基线、权限测试保持一致 |
| 可观测性 | [Collector 配置](deploy/observability/collector.yaml) · [日志验收](scripts/acceptance/collector-logs.ps1) | 保留 Kratos 结构化日志、请求和链路标识，避免输出凭据或完整连接串 |
| 异步投递与恢复 | [事件中继](scripts/acceptance/event-relay.ps1) · [恢复演练](scripts/acceptance/recovery.ps1) · [Webhook](scripts/acceptance/webhook.ps1) | 核对重放幂等、租约、消费水位及恢复后的隔离性 |
| 媒体节点 | [部署与隔离](media/README.md) · [Go 模块](media/go.mod) | 保持独立部署边界，包路径跟随仓库下的模块目录 |

后续新增基建组件时，在表中补充配置、运行说明和验收入口。应用内的适配器与 Wire Provider 由后端维护，在后端的基建引用中登记。

## 按改动验证

- 修改部署配置时执行 `docker compose config -q`，并按 [CI](.github/workflows/ci.yml) 校验受影响的 profile 组合。
- 修改 API 场景时按[本地验收说明](README.md#local-api-acceptance)启动 PostgreSQL，用 `pwsh -File scripts/acceptance/run.ps1 -ServerRoot ../aster-server` 跑验收。可用 `-Scenario` 定位场景，工作进程变更另测 `-ExternalWorkflowWorker`。
- 消息中继、恢复和 Webhook 使用各自的专项脚本与隔离测试资源。先确认脚本要求的运行环境，结束后只清理本次创建的资源。真实密钥与本地环境文件不入库。
