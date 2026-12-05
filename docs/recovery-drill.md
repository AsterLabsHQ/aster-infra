# PostgreSQL 逻辑备份恢复演练

## 第 175 号迁移的 Webhook 跨实例恢复

在同一台机器的两个独立 PostgreSQL 17 实例之间执行 `pg_dump` 和 `pg_restore`，核对了 175 条迁移、142 张表和 7 个序列。源库在备份前保留已确认、等待重试、正在发送三种投递，以及一条尚未入队的 outbox 事件。第 175 号迁移的投递状态约束在两侧均生效。 [恢复脚本](../scripts/acceptance/recovery.ps1) · [演练用例](../backend/cmd/ones/webhook_archive_fixture_test.go)

恢复库跳过备份中已确认的投递，按原计划重试暂时失败的投递，并在租约到期后重新领取正在发送的投递。旧租约的确认被拒绝。备份后先在源库投递尚未入队的事件，再在恢复库处理同一事件，两次的投递 ID、事件 ID、请求体摘要和派生密钥摘要一致。重扫未增加投递行，源库的投递和扫描状态在目标恢复期间保持一致。

```powershell
pwsh -NoProfile -File ./scripts/acceptance/recovery.ps1 -SeparateInstance -Webhook
```

恢复演练使用进程内模拟发送端。另有 HTTP 客户端回归校验重试时稳定 ID 与原始请求体的 HMAC 签名。真实外部接收端及跨主机部署待验证。 [签名回归](../backend/internal/webhook/client_test.go)

第 176 号账号主键迁移后复跑通过。归档恢复核对了 176 条迁移、142 张表和 7 个序列，普通运行账号可从恢复库继续订阅续拉、自动化和 Webhook 投递。 账号升级回归（历史文件 `native_user_identity_integration_test.go`，重构后已移除）

## 第 174 号迁移的 Kafka 进度核对与投影重建

在真实 Kafka 的隔离主题保留原消费组提交偏移，将测试 PostgreSQL 对应分区进度回拨一位。原偏移仍在 Kafka 的有效范围内，重启时消费者记录 `event.projection_offset_ahead` 并退出，Kafka 和 PostgreSQL 的位置均保持原值。数据库回归还验证投影、隔离记录和分区进度在失败时一同回滚。 [分区进度](../backend/internal/store/event_projection_offsets.go) · [演练脚本](../scripts/acceptance/event-relay.ps1#L227)

随后从测试库删除一条活动投影记录，运行真实的 `ones rebuild-event-projection`。命令从 PostgreSQL 恢复了完整的 9 条收件记录及 5 行计数，旧分区进度、隔离记录和转发队列保持一致。新消费组读完仅剩的 6 条 Kafka 记录后，投影仍与 PostgreSQL 中已发布的事件逐项一致。 [重建用例](../scripts/acceptance/event-relay.ps1#L287)

## 第 172 号迁移的跨实例恢复

同一台机器上的源 PostgreSQL 和目标 PostgreSQL 运行在独立容器中。目标使用与源库相同的 PostgreSQL 17 镜像，并单独创建运行角色。归档通过二进制文件传输，恢复保留应用对象的授权，普通运行账号成功启动 API 和自动化进程。 [跨实例验收脚本](../scripts/acceptance/recovery.ps1#L2)

本轮归档 743,215 字节，备份 484 毫秒，恢复 885 毫秒。核对了 172 条迁移记录、141 张表的数据摘要和 7 个序列状态。两个租户的订阅续拉与隔离通过，恢复库在位置复用前后均拒绝备份后的旧游标。待处理自动化仅追加一条回执和一条事件，强制重投后的工作项、回执、审计及 outbox 摘要一致。

```powershell
pwsh -NoProfile -File ./scripts/acceptance/recovery.ps1 -SeparateInstance
```

跨主机网络、部署密钥及外部接收端需要在部署环境验证。

## Kafka 停机与 Webhook 回归

使用独立 Compose 项目停掉 Kafka。期间提交的两条工作项和一项空间变更留在 PostgreSQL 的待发队列。Kafka 恢复后补发并追平消费组，重放保持原投影计数，两条无效信封进入隔离记录。前移隔离主题的保留起点后，旧消费者在受影响分区报告读取错误并退出，原提交偏移保持不变。演练保留原 Kafka 卷。 [停机演练](../scripts/acceptance/event-relay.ps1)

Webhook 的 PostgreSQL 回归覆盖并发领取、`503` 后的持久重试、租约过期后接管、旧确认失效、人工重投及撤权。签名用例检查原始请求体、重定向处理和重试时限。 [Webhook 数据库回归](../backend/internal/store/event_subscription_integration_test.go) · [签名回归](../backend/internal/webhook/client_test.go)

第 173 号迁移后的演练在同一主题注入一条格式有效的分叉消息。它复用真实工作项事件的分区键与流序号，事件 ID 对应另一条历史。消费者将其记为 `outside_history`，收件箱保留正确事件，投影计数保持一致。该用例使用真实 Kafka，并在隔离主题中模拟分叉消息。 [Kafka 与 PostgreSQL 分叉用例](../scripts/acceptance/event-relay.ps1)

PostgreSQL 与 Kafka 进度不一致的验收见第 174 号迁移。 [数据库回退边界](./technical-design.md#事件链路诊断与恢复)

## 第 172 号迁移的事件历史回退验证

隔离源库完成备份后再写入事件并保存客户游标。恢复库首次收到该游标时没有对应位置，返回 `410 event_cursor_history_changed`。待处理自动化随后在恢复库生成另一事件，复用了同一位置。再次提交原游标仍返回 410。与备份历史一致的游标继续补拉原有事件，恢复库的新事件也可正常读取。 [恢复场景脚本](../scripts/acceptance/recovery.ps1)

本次同实例归档 743,218 字节，备份 553 毫秒，单事务恢复 1,078 毫秒。重跑迁移后 172 条账本、141 张表的数据摘要和 7 个序列状态一致。跨租户拒绝、待处理自动化执行与强制重投去重均通过。 [补拉契约](../backend/api/events.md#客户订阅的公开事件)

## 第 171 号迁移的订阅和自动化恢复

在 PostgreSQL 17.7 的同一实例创建两个隔离库。源库通过真实 API 配置两个租户的应用身份、项目授权和补拉订阅。主租户先执行一次生成工作项的自动化，再留一个待处理触发事件。源库停止写入后执行备份。恢复后的 API 与自动化进程沿用部署授权脚本配置的普通运行账号。

| 检查项 | 实测 |
| --- | --- |
| 归档与重跑 | 归档 742,889 字节。备份 474 毫秒，单事务恢复 972 毫秒。重跑迁移后 171 条账本、141 张表数据摘要和 7 个序列值及调用状态一致。 |
| 客户身份与补拉 | 两个应用均以原安装凭据重新换取 OAuth 令牌。备份前保存的分页游标在恢复库继续返回相同的两条事件，事件 ID、顺序及资源修订一致。第二租户仍能读取自己的事件。跨租户读取订阅返回 404，混用两个订阅的游标返回 400。 |
| 待处理自动化 | 原回执和结果工作项保留。恢复库只增加一条回执、一个生成工作项、一条对应审计和一个公开事件。规则游标从 5 推进到触发事件位置 7，项目 outbox 从 6 条变为 7 条。 |
| 强制重投 | 只回拨隔离恢复库中的规则进度，再用新的真实 worker 进程处理同一触发。规则游标重新推进到 7。回执、生成工作项、审计和 outbox 联合摘要保持一致，客户继续补拉得到空页，源库的回执及事件保持原值。 |

使用本地 Compose PostgreSQL 和 PowerShell 7.2 以上版本运行。脚本生成独立库、运行角色和归档，并在结束后清理。 [可执行演练](../scripts/acceptance/recovery.ps1)

```powershell
pwsh -NoProfile -File ./scripts/acceptance/recovery.ps1
```

第 171 号迁移演练覆盖与备份相符的游标及数据库内自动化队列。后续的事件历史回退验证记录在上节。 [客户事件恢复](../backend/api/events.md#客户订阅的公开事件)

## 第 170 号迁移恢复结果

本地 PostgreSQL 17.7 使用独立源库和恢复目标。源库先装载演示配置，普通运行账号再通过真实 API 写入一条工作项和一条归属于它的子任务，并将子任务移入回收站。备份时共有 9 条工作项、3 条任务扩展、4 条关系、3 条审计和 3 条 outbox 事件。

| 检查项 | 实测 |
| --- | --- |
| 自定义格式归档 | 732,820 字节 |
| 备份和恢复 | `pg_dump` 465 毫秒，`pg_restore --single-transaction` 961 毫秒 |
| 表数据及序列 | 141 张表的行数和 SHA-256 一致。7 个序列的值、调用状态及所属列一致。 |
| 迁移重跑 | 170 条账本不变，目录、表数据和序列比对再次通过。 |
| 目录差异 | 6 条 CHECK 的 `AND` 和 8 个触发器条件的 `OR` 在恢复后重新结合。逐条核对操作数、顺序和其余定义。其余目录数据一致。 |
| 运行权限与工作项 | 普通运行账号启动 API 后，根工作项保留原 UUID，已删除的任务返回 404。回收站恢复保留原 UUID 与父项归属。目标库 outbox 从 3 增至 4，源库保持 3。运行账号能读工作项，迁移账本不可读，已有审计行不可更新。 |

这次验证覆盖同实例逻辑恢复、工作项恢复和新事件追加。 [PostgreSQL 备份](https://www.postgresql.org/docs/17/app-pgdump.html) · [PostgreSQL 恢复](https://www.postgresql.org/docs/17/app-pgrestore.html)

## 第 23 条迁移时的历史演练

2026 年 11 月 25 日在本地 Docker PostgreSQL 17.7 上使用合成数据完成演练。源库和恢复目标在同一实例内，均为独立临时数据库。合成项目先后采用空间发布版本 1 和 2，保留旧工作项的工作流版本。样本包括仅参与者可读的数据、按角色保护的字段、项目关系、应用编辑者授权、事件拉取订阅、一条已完成自动化和一条待处理触发。

| 检查项 | 实测 |
| --- | --- |
| 自定义格式归档 | 160,078 字节，已计算 SHA-256 |
| `pg_dump` | 955 毫秒 |
| `pg_restore` | 749 毫秒 |
| 迁移重复执行 | 4,005 毫秒，含 `go run` 启动时间。23 条迁移台账完整，数据与序列校验结果保持一致 |
| 数据和序列比对 | 48 张表的清单、行数和摘要一致，5 个序列的状态一致 |

备份快照包含 2 份空间发布、3 份项目配置修订、12 条工作项、5 条关系和各 13 条审计与 outbox 事件。恢复后，旧工作项的流程版本仍是 1，新工作项是 2。普通编辑者无法读取受限字段、仅参与者可见记录或其他租户项目，拥有实例角色的成员仍能读取授权字段。关系汇总返回 `12.35`，备份前取得的事件游标在恢复库返回与源库相同的 2 条后续事件。

恢复目标保留原始自动化回执及规则版本。执行器处理待办触发一次，回执从 1 条变为 2 条，两条均可追溯至审计和 outbox。outbox 序号从 13 增至 14，规则游标推进到触发事件 13。再次处理返回空队列，源库仍有 1 条回执。两份临时数据库及归档在演练后清理。

上述耗时对应本机合成样本。客户数据规模、异机恢复、外部服务连通性和生产恢复目标仍需试点验收。

## 演练步骤

在本地 Compose 的 PostgreSQL 容器中创建两个独立数据库，分别用作源库和恢复目标。源库先运行 `migrate`、`bootstrap-local` 和 `seed-demo`，再通过 Store 创建合成工作项。源库与目标库均使用 `template0`，业务服务和常驻 worker 保持原有连接。为每轮演练生成唯一数据库名。

```powershell
$container = 'ones-postgres-1'
$tag = [guid]::NewGuid().ToString('N').Substring(0, 12)
$sourceDb = "ones_d12_src_$tag"
$restoreDb = "ones_d12_dst_$tag"
$archive = "/tmp/ones_d12_$tag.dump"

docker exec $container createdb -U ones -T template0 $sourceDb
if ($LASTEXITCODE) { throw 'Could not create the isolated source' }
docker exec $container createdb -U ones -T template0 $restoreDb
if ($LASTEXITCODE) { throw 'Could not create the isolated restore target' }
```

将临时进程的 `ONES_DATABASE_URL` 指向 `$sourceDb`，在 `backend` 下运行 `go run ./cmd/ones migrate`。本地合成数据可以在同一终端设置 `ONES_DEMO=1`，再执行 `bootstrap-local` 和 `seed-demo`。建立验收业务数据后停止向源库写入，记录备份时的表和序列基线。

```powershell
$dumpTime = Measure-Command {
    docker exec $container pg_dump -U ones --format=custom --file=$archive $sourceDb
    if ($LASTEXITCODE) { throw 'pg_dump failed' }
}
docker exec $container sha256sum $archive
if ($LASTEXITCODE) { throw 'Could not hash the archive' }

$restoreTime = Measure-Command {
    docker exec $container pg_restore -U ones --exit-on-error --single-transaction --dbname=$restoreDb $archive
    if ($LASTEXITCODE) { throw 'pg_restore failed' }
}
```

`pg_dump` 的自定义格式记录数据库结构与数据的一致快照。恢复指向预先创建的空库，使用单事务提交。PostgreSQL 集群级角色、表空间以及其他数据库需要按部署另行保护。 [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) · [PostgreSQL 17 pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)

## 恢复验收

1. 比对表清单和每张表的行数及 SHA-256。使用 UTC 会话，将每行转换为 `to_jsonb(row)::text`，按 `C` 排序规则排序，再逐行加入摘要。比对序列清单、`last_value` 和 `is_called`。
2. 临时将 `ONES_DATABASE_URL` 指向 `$restoreDb`，运行 `go run ./cmd/ones migrate`，再次比对表和序列基线。迁移台账 `schema_migrations` 保存原有校验值和执行时间。
3. 通过项目和其他租户身份检查旧工作项的流程版本、项目当前采用版本、关系及角色指派。普通成员的字段和记录读取仍应遵循项目与实例权限。
4. 在恢复目标用备份前的事件游标读取后续事件，核对源库同一页的事件 ID。查看已成功的自动化回执及引用的规则版本。只在恢复目标执行处于待处理状态的自动化，确认新增一条回执、outbox 序号继续增长、执行游标追上触发事件。再次处理应返回空队列。
5. 收尾时删去本轮专用的两个数据库和归档路径。保留演练的时间、摘要比对结果和失败记录。

备份包含成员及应用授权等敏感数据。生产恢复仍需从密钥管理和部署配置恢复 Webhook 签名密钥、OIDC 客户端配置及数据库访问配置，并验证外部提供方连通性。逻辑备份恢复从归档快照开始，生产的连续恢复和可接受数据丢失窗口需要按部署另行验证。 [PostgreSQL 17 SQL Dump](https://www.postgresql.org/docs/17/backup-dump.html)
