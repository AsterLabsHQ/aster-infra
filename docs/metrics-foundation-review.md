# 度量底座交付审核

本次交付对应 `next-phase-plan.md` 第二节。起点为包含通知底座的 `master` 提交 `7b6e9f85693fc30d3c612a44965f8fbe5604f9c0`。各阶段按顺序建立独立分支，每个分支在上一步提交之上增加一次验收后的提交。

## 分支和回归

| 步骤 | 分支 | 提交 | PostgreSQL store | API |
| --- | --- | --- | --- | --- |
| 1 通用图表、展示配置和透视 | `feature/metrics-charts` | `666c9c79af9d0c90738cb68ed3f531ca7e304bc2` | 648 项，886.757 秒 | 241 项，93.745 秒 |
| 2 项目视图度量 | `feature/metrics-project-views` | `d8a6f22c4a3348726d410219aaeff2997138114b` | 650 项，947.744 秒 | 242 项，109.875 秒 |
| 3 度量看板 | `feature/metrics-dashboards` | `8d191c62b300ec1c5b819dfd5d15bbcd00c50b18` | 654 项，974.34 秒 | 244 项，91.954 秒 |
| 4 工作项详情图表 | `feature/metrics-record-details` | `8e038fef2b2f1934f89fadf9fb59efdde8381003` | 659 项，985.773 秒 | 247 项，132.355 秒 |
| 5 手动快照 | `feature/metrics-snapshots` | `6ffffcde141cbeb4ee7d7142bffc6796f2ff3a50` | 662 项，943.771 秒 | 249 项，87.951 秒 |
| 6 定时推送与 CSV | `feature/metrics-digests-export` | `b090767455999a17ecfe6ff6700d006c484934c7` | 667 项，967.025 秒 | 253 项，89.24 秒 |

存储包和其余后端包分别执行 `go test -mod=readonly -p 1 -parallel 2 -count=1 -timeout 40m`。每步验证空库加载、重复运行基线和 `check_function_bodies=on`，并运行 `go vet` 及用 Go 1.25 编译的 Staticcheck 2025.1.1 `U1000`。表中各阶段的后端包和静态检查均通过，可选 Webhook 归档恢复演练按默认条件跳过，临时库已清理。

## 数据库与事件

| 步骤 | 基线变化 |
| --- | --- |
| 1 | `metric_charts` 替代 `panorama_metric_charts`。主键为租户和 UUIDv7，带类型的归属通过同租户外键绑定全景视图。查询定义和展示配置各存 JSONB，保留修订、软删除、恢复及索引。空库有 153 张表和 55 个 SQL 函数，迁移记录只有 `0001_baseline.sql`。 |
| 2 | `metric_charts` 用租户、项目与视图的复合外键约束项目视图归属。全景和项目视图归属互斥。`project_configuration_audit_allows` 新增四种共享图表事件，操作日志只投影归属与版本。仍为 153 张表、55 个 SQL 函数及单一基线。 |
| 3 | 新增 `metric_boards` 和两类授权表，绑定同租户空间、项目、成员及用户组。项目成员移除时，在同一事务级联清除看板直接授权。图表增加 `metric_board_id` 外键与 `board_settings`。内部看板和图表事件进入归属审计。空库有 156 张表、55 个 SQL 函数和单一基线。 |
| 4 | 新增 `project_type_detail_chart_ids`，用租户、项目、类型、图表键关联独立 UUIDv7。定义真实发布或建项时在同事务分配，图表配置保存在现有版本化定义中。空库有 157 张表、55 个 SQL 函数和单一基线。 |
| 5 | `metric_charts.update_mode` 约束枚举，定义图表随定义保存同一配置。新增 `metric_chart_snapshot_streams` 和 `metric_chart_snapshots`，同租户外键绑定图表及详情锚点，存储范围校验、结果、时间、刷新人和按序保留状态。空库有 159 张表、55 个 SQL 函数和单一基线。 |
| 6 | `automation_rule_revisions` 和 `automation_runs` 增加可核验的调度代次及运行来源。约束记录每个规则及代次本地日期的一次执行。新增 `member_metric_digest_notifications`，将收件人及收件箱条目绑定到度量摘要执行。现有外发队列区分两种运行来源并加对应外键。空库有 160 张表、55 个 SQL 函数和单一基线。 |

第一步将内部全景图表审计资源统一为 `metric_chart`，变更详情仅保留图表、归属和修订标识。

## API 与 OpenAPI

| 步骤 | 接口及契约 |
| --- | --- |
| 1 | 将全景图表集合的九个操作迁至 `/open/v1/panorama-views/{viewId}/charts`，覆盖列表、创建、详情、更新、删除、回收站、恢复、查询及下钻。图表写入需要 `display`，可用图表提供展示配置，查询定义仅向编辑者返回。透视图表的聚合响应带稀疏行列数据和原始下钻键。 |
| 2 | 在 `/open/v1/projects/{projectId}/views/{viewId}/charts` 增加九个图表操作。保存视图允许 `metrics`，图表增加 `project_view` 归属和权限过滤标记。应用的下钻条目显示来源项目 ID，成员条目显示来源项目对象。 |
| 3 | 新增空间和项目看板的列表、创建和回收站，以及 `/open/v1/metric-boards/{boardId}` 下的详情、更新、权限、删除、恢复和图表接口。图表可选择四种数据源。看板查询和下钻使用 `boardRevision`、`chartRevision`、`sourceRevision`。已保存全景图表的四个读取操作支持具备全部来源项目授权的应用。 |
| 4 | 项目和模板定义接受 `detailMetricCharts`。在 `/open/v1/projects/{projectId}/records/{recordId}/charts` 增加列表及已保存查询、下钻。下钻验证工作项、图表和定义修订。共享 `MetricChartOwner` 增加 `work_item_type_detail`。 |
| 5 | 四类图表增加 `updateMode`。新增 `POST /open/v1/metric-chart-snapshots:refresh`、`POST /open/v1/metric-chart-snapshots:history` 和 `GET /open/v1/metric-chart-snapshots/{snapshotId}`。历史和详情沿用当前图表读取权限，刷新需要成员编辑权和当前修订。已保存查询提供 `snapshot` 摘要，快照模式禁止下钻。 |
| 6 | 项目自动化新增 `automation.recurring_scheduled` 和 `send_metric_digest`，预览允许省略工作项及事件标识。执行返回 `originKind`。新增 `GET /open/v1/me/notifications/{notificationId}/metric-digest` 和 `POST /open/v1/metric-charts:export`，OpenAPI 明确配置约束、可用和不可用段落、CSV 类型和行数头。 |

## 验收入口

第一步的展示约束、路由和响应契约见 `metric_chart_display_test.go`。透视行列键、空值和数据格见 `metric_chart_pivot_integration_test.go`。全景图表查询、下钻、回收站和删除恢复权限由相应现有 PostgreSQL 集成测试覆盖。

第二步覆盖 `TestProjectViewMetricChartTransport`、`TestProjectViewMetricChartLifecycleOnPostgres` 与 `TestProjectViewMetricsCombineOwnerFiltersAndReaderScopeOnPostgres`。验证视图与图表筛选交集、公式范围、成员及应用权限、游标、回收恢复、操作日志和事务回滚。

第三步覆盖 `TestMetricBoardRoutesAndStrictBodies`、`TestMetricBoardOpenAPIScopes`、`TestMetricBoardLifecycleAndAccessOnPostgres`、`TestMetricBoardChartLifecycleOnPostgres`、`TestMetricBoardSourceIntersectionOnPostgres` 与 `TestSavedPanoramaChartApplicationReadsRequireEverySourceGrantOnPostgres`。验证筛选、公式视图、空间边界、独立图表失效、成员移除、无权限来源锁、相关视图版本、布局和回收。

第四步覆盖 `TestRecordDetailMetricScopesOnPostgres`、`TestProjectDetailMetricChartRegistryOnPostgres`、`TestDetailMetricChartIDsStayLocalToTemplateAndTypeReuseTargetsOnPostgres` 与 `TestTemplateImportRewritesDetailMetricChartReferences`。验证三类来源权限、当前轮次、归档锚点、内容独立发布、注册事务、模板和类型复用。

第五步覆盖 `TestMetricChartSnapshotTransport`、`TestMetricChartSnapshotOpenAPI`、`TestSavedMetricSnapshotReadModesOnPostgres`、`TestMetricSnapshotStorageOnPostgres` 与 `TestMetricSnapshotPublicObjectAndFormulaProofsOnPostgres`。验证模式切换、历史权限、保留裁剪、并发冲突、固定证据、成员和应用授权，以及捕获前排除受限字段和记录。

第六步覆盖 `TestAutomationMetricDigestOccurrencesOnPostgres`、`TestMetricDigestInboxAndChannelUseCurrentAudienceOnPostgres`、`TestMetricDigestChannelChecksEveryPanoramaAndSpaceBoardSourceOnPostgres`、`TestMetricDigestRechecksGrantRowsAcrossRepeatableReadOnPostgres` 和 `TestMetricChartCSVUsesAuthorizedBucketShapeAndExactDecimals`。验证并发调度、发件箱事务、撤权、跨来源单图表失效、全景快照、CSV 的精确小数和表格公式防护，及 10 张图表的飞书消息编码。四类图表 CSV 行为也在快照集成测试中验证。

## 取舍

- 排序和 TopN 是展示配置。后端校验后保存，并返回完整的授权聚合，客户端据此展示。透视沿用同一次分组查询的结果，缺失的行列组合留空，因此分组键仍可用于下钻。 [度量图表配置指南](https://www.feishu.cn/content/2k7dkz2g)
- 可见数据的聚合和下钻基于同一读取权限。调用方得到的权限过滤标记描述授权范围，避免传达被限制记录是否存在。该策略支持需求指定的部分授权下钻。 [快速上手度量 2.0](https://www.feishu.cn/content/55brx13b)
- 项目视图的 `metrics` 视图模式随可移植配置复制。附着图表是目标视图的独立配置，由当前视图协作者维护。应用按活跃项目授权读取项目范围共享视图，实际工时和成员排班类指标保留成员身份要求。
- 看板的时间筛选作用于工作项创建时间，负责人作用于工作项指派成员。节点和子任务根据相同条件筛选其上级工作项。项目范围应用可读取全员可见的项目看板。空间看板的可见性沿用空间成员身份。来源配置在写入及读取时各自校验，空间看板使用本空间来源。 [多维表格仪表盘筛选](https://www.feishu.cn/hc/zh-CN/articles/493084579750-%E5%9C%A8%E4%BB%AA%E8%A1%A8%E7%9B%98%E4%B8%AD%E7%AD%9B%E9%80%89%E6%95%B0%E6%8D%AE)
- 详情图表度量当前工作项的直接子项、指定项目内关系及固定节点轮次上的子任务记录。自定义字段需要确定的来源类型，以便发布校验和模板导入重写。可移植图表键属于工作项类型，在目标项目独立分配 UUIDv7。 [飞书项目详情页配置](https://www.feishu.cn/content/3g0b3pct)
- 手动快照每个图表及其具体详情锚点独立保留 12 次，能记录一整年的月度结果。每次最多保存 10,000 条参与记录的权限证据。快照查询配置变更后需重新刷新。统计来源工作项归档后，只要其公开权限保持，历史数值仍可读，下一次刷新会排除已归档项。图表归属、项目和详情锚点仍须满足正常读取条件。删除来源工作项、收紧权限或节点失去原流程轮次时，历史元数据保留，聚合结果隐藏。实际工时、贡献人、团队排班和依赖关联授权的公式继续通过实时模式计算。 [度量图表配置指南](https://www.feishu.cn/content/2k7dkz2g)
- 定时摘要支持全景图表，用于已授权的跨项目汇报。每个周期最多一条执行，停机恢复只处理最近一次错过的有效时点。暂停停止新调度，已排队的渠道投递仍按当前授权进行预检，删除规则会取消未完成的投递。 [飞书项目操作之通知](https://www.feishu.cn/content/134amwi3) · [飞书项目定时任务](https://www.feishu.cn/content/5x7idv1f)
- 站内消息在打开详情时读取实时图表。通知收件箱不保存个人聚合结果，撤权后的详情继续使用最新权限。要固定数值，可将对应图表设为快照。渠道会核对配置作者的完整来源访问及应用的来源授权，逐图表使用公共数据。空间看板可发到同一空间的渠道。版本锁和数据库事务保护投递预检，外部发送在事务结束后进行。
- CSV 导出统一使用授权分组表，保留透视图表的原始分组组合。每条记录表示一个聚合桶，包含分组键、行数和配置的指标。不同阅读权限可产生不同 CSV，详情锚点和快照模式沿用现有图表规则。
- 图形图表使用完整查询分组，避免客户端把多维分组中的平均值等指标合并成错误结果。数据表可选择显示列。推送提供经鉴权的图表 API 链接，界面链接跟随后续前端路由。CSV 和摘要列标采用固定的分组、指标标识，过滤条件、公式和映射表达式仍按图表编辑权限读取。

## Claude 审核

Claude 只读审核了初版六步提交，终点为 `f46494e`，会话 `1f1de65b-656d-4019-9592-72e261f31536`。审核未找到必须改代码才能合并的缺陷，提出普通归档会清空季度快照可读结果、图形维度折叠可能造成错误汇总等问题。最终集成修正保留仍公开的归档记录证据，收紧图形维度，统一无法访问的快照 ID 响应，并补充自动化已有应用授权要求。Claude 审核依据代码与交付材料，本地回归由 Codex 在临时 PostgreSQL 运行。

Claude 对最终候选树 `4580c9e4a72bd14be0ff069533808b576db77b7e` 完成只读复核，会话 `be289df4-63c5-4414-8ecc-e1d635f169af`，结论为可以合并。复核提醒整项目归档仍会触发正常归属权限，以及试验期保存的部分分组图形需改成完整分组后重新保存。该树随后通过全量 PostgreSQL 回归和静态检查，最终提交为 `b090767`。

阶段明细见 `rewrite-progress.md`。
