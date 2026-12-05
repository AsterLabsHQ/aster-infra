# 阶段六验收意见（第一轮）：给 Gemini

Claude 已审阅 `feature/import`（`ae74462`..`0f774df`）和 `docs/record-import-review.md`。以下几项都做得好，不用改：
- 后台导入复用 `createRecordWithPipelineInTransaction`，并有对照测试；
- 行级保存点、父行先建、409 重新预览、幂等、并发上限；
- 应用身份在后台执行时，每次都实时校验安装状态，并取实时授权范围与令牌范围的交集；
- 权限判断点表齐全。

**只有一项必须修改，修完即可合并。**

## 一、必须修改：批次持有项目排他锁的时间过长

**现状：** `writeRecordImportBatchProjects` 对目标项目执行 `FOR UPDATE`（`projectRevisionForScope(..., lock=true)` 及对端项目的 `FOR UPDATE OF p`），然后在同一个事务里处理最多 100 行。按你的粗测，每行约 23 ms，所以每批持锁约 2.2 秒。导入 5000 行要 2 分钟左右，这段时间里同项目所有人的普通保存，每次都可能被挡住 2 秒多。这和阶段四发现的 SQ-6（项目行排他锁导致同项目写入串行）叠加，会直接变成用户可感知的卡顿。

**要求：**
1. **批次改成“行数上限＋时间预算”双上限。** 每批最多 100 行，或者从拿到项目锁起累计耗时达到时间预算就结束本批并提交，先到哪个算哪个。时间预算用常量 `recordImportBatchTimeBudget`，取 200 ms，并且至少处理 1 行，保证有进展。提交后 worker 照常立刻领取下一批。PostgreSQL 的锁等待队列是先来先得，前台写入会在两批之间拿到锁。
2. **测试：**
   - 一个不依赖真实耗时的测试：把时间预算注入为 0，验证每批只处理 1 行，并且断点续跑、父行顺序、计数都正确。可以沿用 `runNextRecordImportWithBatchSize` 的写法，再加一个预算参数；不要用 sleep 做断言。
   - 已有的执行类测试全部保持通过。
3. **重新粗测并写进 `record-import-review.md` 第四节：**
   - 1000 行和 5000 行的端到端耗时、批次数、吞吐，并和修改前对比；
   - **前台写入延迟：** 5000 行导入进行期间，另起一个连接，对同项目一条已有工作项连续做 50 次普通更新，报告这些更新的 p50、p95、最大值。导入前先跑一组同样的更新作为空闲基线。目标是 p95 ≤ 500 ms。
   - 粗测仍然用临时夹具，不提交进仓库。

## 二、文档补充（不改代码）

在 `record-import-review.md` 加一节“对阶段八的影响”，写明下面两点：
- `Principal` 新增了 `recordImportApp`（事务绑定的应用执行凭证）。它是继 `metricDigest` 等之后的第 8 个系统标记，形态符合 `plan-codex-authorization.md` 第二节第 4 条“安装主体＋事务内执行凭证”的方向，需要阶段八 A 第 6 步一并收进统一的主体模型。另外写明：应用令牌在 Apply 之后过期或被撤销，不会中止导入；只有安装被撤销或授权范围收窄才会中止。
- 新的 SQL 函数 `project_customer_record_import_event` 沿用了现有的公共类型条件 `visibility = 'project' AND cardinality(read_group_ids) = 0`，需要阶段八 A 第 4 步一并收拢。另外写明：会话 7 天过期删除以后，这条汇总事件不再出现在补拉结果里。

## 三、规则

- 每处修改单独一个提交，提交在 `feature/import` 上。
- 提交前跑全量回归，遵守回归锁（`handoff-gemini-record-import.md` 第四节）。
- 交付前 `git fetch origin`；master 如果前进了，就 rebase 后重跑全量回归。
- 不要 push，不要合并 master。做完告诉用户。

## 四、给 Gemini 的指令（可直接粘贴）

> 阶段六第一轮验收意见在 `D:\workspace\Bubble\ones\docs\handoff-gemini-record-import-fix1.md`。只有一项必须修改：导入批次持有项目排他锁约 2.2 秒，会让同项目其他人保存时卡住。请改成“100 行或 200 ms 时间预算，先到为准”，补不依赖真实耗时的测试，重新粗测 1000 行和 5000 行的耗时，以及导入期间同项目前台更新的 p50、p95、最大值（目标 p95 ≤ 500 ms）。另外按第二节在 `record-import-review.md` 补“对阶段八的影响”。仍然在 `feature/import` 上提交，遵守回归锁，不要合并 master，做完告诉用户。
