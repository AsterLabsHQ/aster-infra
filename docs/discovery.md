# 双网关与领域服务的本机联调

默认的 `compose.yaml` 和原有验收流程保持不变。静态模式按同级 `aster-server/docs/services.md` 启动，使用 `ONES_*_URL`，无需注册中心。完整后端和精简环境分别使用独立的 Compose 项目。

## 完整后端一键启动

在同一目录检出支持 Discovery 的 `aster-server` 和本仓，保持 `../aster-server/deploy/docker/backend.Dockerfile` 可用。以下命令均在 `aster-infra` 根目录执行。使用支持健康和一次性任务依赖的 Docker Compose v2 与 BuildKit，首次构建需要访问镜像仓库和 Go 模块代理。构建器会并行编译多个 Go 入口，请预留充足的内存和磁盘空间。确保回环端口 18080、18081、19000 空闲，内网段 `172.28.145.0/24` 可用。不要同时运行下文的精简拓扑。无需本机 Go、预制镜像、手配 IP、创建环境文件或预先执行初始化脚本。

```bash
docker compose -f compose.all.yaml up -d --build
docker compose -f compose.all.yaml ps -a
curl -fsS http://localhost:18080/healthz
curl -fsS -H 'Host: localhost:18080' http://localhost:18081/healthz
```

[单文件 Compose](../compose.all.yaml) 使用独立项目 `aster-all`。五个初始化任务 `credentials`、`migrate`、`provision`、`tenant`、`kafka-init` 正常退出码均为 0。等两网关健康后再登录。下表列出默认的 17 个常驻容器。

| 服务 | 用途 |
| --- | --- |
| business-gateway、openapi-gateway | 成员和应用入口，分别为 18080 与 18081，使用同一组织 Host `localhost:18080` |
| identity、project、workitem、planning、insights | 领域 HTTP、双向 TLS 身份 RPC 和动态发现，与下文的服务边界一致 |
| postgres、nacos、kafka、minio | PostgreSQL 17、注册中心、Kafka 4.1.1 单节点三分区主题 `aster-events`、私有 S3 桶 `aster-files` |
| workflow-jobs、automation、deliver-events | 工作流、自动化、Webhook 和通知投递 |
| file-jobs、relay-events、project-events | 上传与回收、事件中继、Kafka 投影 |

仅两个网关与 S3 签名请求端口发布到回环。对象服务采用 pgsty 的 MinIO 兼容发行版，关闭管理界面。对象桶沿用应用生成的待确认标签回收规则，未完成的分片由 MinIO 的 48 小时超时策略清理。应用在内网访问 `http://minio:9000`，宿主浏览器和工具直接使用签名 URL 中的 `http://127.0.0.1:19000`。不启动旧单体、前端、可观测性采集器或外部通知接收端。

### 首次登录

以下 Bash 命令需要 curl 与 jq。一次性链接有效期 72 小时，保存在专用卷的 `/seed/owner.txt`。在私有终端直接读入变量，为本机组织管理员 `local-admin` 设置 10 至 256 个字符的密码，并用服务端签发的 Cookie 请求项目列表。命令不输出链接或口令。下次直接使用相同账号和密码向业务网关 `POST /open/v1/auth/session`，JSON 字段为 `login` 和 `password`。

```bash
(
  set -euo pipefail
  umask 077
  cookies=$(mktemp)
  trap 'rm "$cookies"' EXIT
  token=$(docker compose -f compose.all.yaml run --rm --no-deps -T --entrypoint cat tenant /seed/owner.txt </dev/null |
    sed -n 's/.*#password-setup=//p')
  read -rs -p '设置 local-admin 密码 ' password
  printf '\n'
  printf '%s\n%s\n' "$token" "$password" | jq -Rn '{token:input,password:input}' |
    curl -fsS -o /dev/null -c "$cookies" -H 'Content-Type: application/json' \
      --data-binary @- http://localhost:18080/open/v1/auth/password-setup:complete
  curl -fsS -b "$cookies" http://localhost:18080/open/v1/projects
)
```

### 持久化和可选媒体

命名卷分别保存数据库、注册信息、对象、事件、随机密钥与内部证书。重复运行启动命令可重试失败的初始化，`docker compose -f compose.all.yaml down` 保留卷。只在明确丢弃整套本机数据时使用 `down -v`。不要单独重置密钥卷、改变已初始化的网段或把凭据交给不受信任的容器。服务镜像以非 root 用户读取对应的只读凭据。开发证书有效期 14 天。到期后先执行 `docker compose -f compose.all.yaml down`，再运行启动命令，让初始化任务更换内部证书并让服务重新加载。原账号、口令与业务数据均保留。

媒体预览需要按[专用媒体节点说明](../media/README.md)在独立 Linux 主机部署 gVisor 启动器，配置沙箱镜像、资源限制、可信网络和 TLS 1.3 双向认证。准备启动器的 HTTPS 源地址和独立证书目录，目录含 `ca.pem`、`client.pem`、`client.key` 且容器 uid 10001 可读。客户端证书的 DNS SAN 须匹配启动器配置。下列示例的主机名和目录需替换为真实部署值。

```bash
export ONES_MEDIA_LAUNCHER_URL=https://media.example.invalid:9443
export ASTER_MEDIA_CERT_DIR=/etc/aster/media-client
docker compose -f compose.all.yaml --profile media up -d --build
```

此配置只添加 `media-jobs` 协调进程，不会在 Compose 宿主安装特权运行时。没有专用节点时保留默认配置，原件上传和下载可用。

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
