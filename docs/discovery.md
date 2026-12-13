# 双网关与领域服务的本机联调

默认的 `compose.yaml` 和原有验收流程保持不变。静态模式按同级 `aster-server/docs/services.md` 启动，使用 `ONES_*_URL`，无需注册中心。完整后端和精简环境分别使用独立的 Compose 项目。

## 完整后端一键启动

完整后端由 `aster-server` 的 `compose.yaml` 维护。单独检出服务仓即可启动。在其根目录执行 `docker compose up -d --build` 和 `docker compose ps -a`。首次登录、网关探测、证书续期与媒体配置见服务仓 `docs/compose.md`。

旧入口 [compose.all.yaml](../compose.all.yaml) 通过 Compose 的 `include` 加载同级服务仓的配置，要求支持该语法的 Compose 和配套版本的服务仓。迁移时先用原入口 `docker compose -f compose.all.yaml down` 保留卷，再切换到服务仓启动。两处管理同一个 `aster-all` 项目，保持原容器引擎、项目名和整组卷。启用媒体时停机也加 `--profile media`，请使用绝对路径指定客户端证书目录。不要同时启动精简环境，两个网关端口相同。

本仓默认的 `docker compose up -d` 继续只启动开发数据库。使用 `bash deploy/all/check.sh` 对比两个完整后端入口，使用 `bash deploy/discovery/check.sh` 单独验证精简配置。

## 精简环境

精简动态模式额外加载 [Compose 覆盖文件](../compose.discovery.yaml)，使用独立的 Compose 项目 `aster-discovery`、私有网络、数据卷和本机生成的凭据。仅用于本地开发。

### 初次启动

同级检出带服务发现支持的 `aster-server` 和本仓。需要 Bash、OpenSSL、jq、Docker 和支持 `!reset` 的 Docker Compose v2。确保 18080 和 18081 空闲、默认网段 `172.28.144.0/24` 不冲突。先取消当前终端已有的同名环境变量，防止覆盖文件中的值。以下命令均在本仓根目录执行。

```bash
bash deploy/discovery/check.sh
bash deploy/discovery/local.sh init
bash deploy/discovery/local.sh ps
curl -fsS http://localhost:18080/healthz
curl -fsS -H 'Host: localhost:18080' http://localhost:18081/healthz
curl -i -H 'Host: localhost:18080' -d grant_type=client_credentials http://localhost:18081/oauth/token
```

[启动脚本](../deploy/discovery/local.sh)只在全新目录和空卷上执行一次 `init`。它为注册中心开启鉴权并初始化专属命名空间，迁移 PostgreSQL 17，建立本机组织、管理员 `local-admin` 和受限数据库角色，随后从服务仓 Dockerfile 构建双网关、五服务和独立的 workflow worker。初始化会等待七个 HTTP 进程各自通过健康检查。两次网关探测应返回 200，缺少 Basic 身份的令牌交换应返回 401。订阅建立期间可能短暂返回 502。

管理员的一次性密码设置链接保存在 `.ones-discovery-local/owner.txt`。本拓扑只提供 API，未启动前端。可使用链接中 `#password-setup=` 后的值完成设置。以下命令在私有终端执行，避免将口令放入命令行、日志或版本库。

```bash
(
  set -euo pipefail
  umask 077
  tenant=.ones-discovery-local
  token=$(sed -n 's/.*#password-setup=//p' "$tenant/owner.txt")
  read -rs -p '设置管理员密码 ' password
  printf '\n'
  printf '%s\n%s\n' "$token" "$password" | jq -Rn '{token:input,password:input}' |
    curl -fsS -o /dev/null -c "$tenant/cookies" -H 'Content-Type: application/json' \
      --data-binary @- http://localhost:18080/open/v1/auth/password-setup:complete
  curl -fsS -b "$tenant/cookies" http://localhost:18080/open/v1/projects
)
```

### 网络与凭据

| 入口 | 地址 | 约束 |
| --- | --- | --- |
| 业务网关 | `127.0.0.1:18080` | 账号、会话和成员令牌，使用 `Host: localhost:18080` |
| 开放网关 | `127.0.0.1:18081` | OAuth 和安装凭据，保留相同组织 Host，剥离 Cookie |
| 五个 HTTP 服务 | 容器内 8101 到 8105 | identity、project、workitem、planning、insights 按序，信任网关内网地址 .10 和 .11 |
| 身份 RPC | 容器内 9101 | Protobuf、双向 TLS，独立信任根，服务端名 `aster.identity` |
| 注册中心 | `nacos:8848` 与 `nacos:9848` | 前者用于控制面和鉴权，后者是 SDK 所需的 gRPC 连接，均留在内部网络 |
| 数据库 | `postgres:5432` | 仅服务、worker 与初始化程序需要，网关无数据库和 RPC 私钥 |

Nacos 固定使用 .2，防止重建容器时持久化的 Raft 节点地址失效。已初始化的项目须保持网段不变。网关使用固定的 .10、.11 作为可信代理来源。其余容器从网段的上半段（.128/25）分配地址，避免扩容或重建时占用网关 IP。服务按实际容器 IP 和不同实例 ID 注册临时节点。Nacos 2.5.2 单机模式使用命名卷保存配置的账号与命名空间。应用账号只在 `aster-local` 命名空间获得读写权限，默认组 `ASTER`、集群 `DEFAULT`。网关订阅 `aster.<角色>.http`，四个资源服务订阅 `aster.identity.grpcs` 并直接校验身份。业务流量不经过注册中心。HTTP 和控制面使用隔离网络内的明文连接，切勿发布到公网。若自定义端口或网段，在每次调用脚本前统一导出 `ASTER_BUSINESS_PORT`、`ONES_PRIMARY_DOMAIN`、`ASTER_OPENAPI_PORT` 和 `ASTER_NETWORK_PREFIX` 中对应变量，并同步修改请求 Host。

[凭据脚本](../deploy/discovery/prepare.sh)生成私有目录和随机密码，删除签发用的 CA 私钥。两个 14 天有效的叶证书及密钥通过单文件只读挂载供 uid 10001 读取，目录权限为 0700。仅四个资源服务共享本机客户端证书。不要上传该目录、渲染后的 Compose 配置或容器环境。过期时重建可丢弃的环境，或另行签发并同时替换 CA 和两个叶证书与密钥后重建服务。生产部署应独立管理可信网络、工作负载证书和密钥轮换。

### 扩缩容、故障与清理

```bash
bash deploy/discovery/local.sh up -d --scale planning=2 planning
bash deploy/discovery/local.sh logs --tail=20 planning
bash deploy/discovery/local.sh up -d --scale planning=1 planning
bash deploy/discovery/local.sh down
bash deploy/discovery/local.sh up -d
```

- 两个网关的 `/healthz` 检查身份服务的 HTTP 链路。单个服务的 `/healthz` 检查数据库，注册中心探针同时检查 readiness 和 SDK 端口。数据库故障时应单独处理未就绪的实例。
- 正常停机会注销，进程崩溃后由临时注册机制摘除。后台订阅变化存在传播时间。停用、不健康、错误协议和零权重实例均被过滤。无可用实例时返回 502，超时返回 504。失败的写请求不会切换副本重放。
- 动态模式忽略静态服务 URL。注册中心离线由 SDK 检出后，后台检查清空候选，恢复后自动重注册并重新订阅。启动时注册或订阅失败，排查凭据、命名空间和内部网络后用 `up -d` 重新启动退出的进程。
- `down` 保留数据和凭据。仅在确认丢弃本机测试数据时执行 `bash deploy/discovery/local.sh down -v`，再删除本项目的 `.ones-discovery-local` 目录，才可以重新 `init`。不要单独删除仍在使用的密钥。此拓扑不修改既有 Kafka、异步任务或数据库事务边界。

## 隔离验收

Linux 下使用 Go 1.26.12、Bash、OpenSSL、jq 和本地容器引擎。可设置 `SERVER_ROOT` 指定服务仓。脚本自行构建服务二进制，在临时网络内运行真实注册中心、数据库、双网关和多副本服务，不占用宿主机端口，不依赖上述已启动的环境。它会对临时实例执行停用、终止、重启和令牌撤销，并在退出时删除该次资源。使用 Podman 时直接指定私网 IP 连接注册中心和数据库，服务间寻址始终经订阅完成。

```bash
bash scripts/acceptance/discovery.sh
# 或使用本机 rootless Podman
CONTAINER_ENGINE=podman bash scripts/acceptance/discovery.sh
```
