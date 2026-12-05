# 阶段六交接：工作项批量导入第 3 至 5 步（给 Gemini / Antigravity 桌面版）

阶段六的第 1、2 步由 agy（Antigravity CLI）完成。它的沙箱连不上数据库，每一步都要等 Claude 代跑回归，太慢，所以剩下的第 3 至 5 步交给你。你能自己连数据库、自己跑回归，从头做到尾，不用中途等审核。

## 一、要读的文档

| 文档 | 用途 |
|---|---|
| `D:\workspace\Bubble\ones\docs\plan-agy-record-import.md` | 阶段六的完整计划。需求看第四节，步骤和验收看第五节。**第七节是给 agy 的指令，忽略它，以本文件为准** |
| `D:\workspace\Bubble\ones\docs\codex-handoff-project-owned-config.md` 第二至四节 | 通用规则 |
| `D:\workspace\Bubble\ones\docs\global-search-review.md` | 阶段七（搜索）已合并：工作项创建会在同一事务里写搜索文档，导入走公共创建路径，自然覆盖 |
| `D:\workspace\Bubble\ones\docs\perf-review.md` | 阶段四（你做的）已合并，基准框架在 master 上 |

## 二、当前状态

- **代码位置：** `D:\workspace\Bubble\ones\backend-import`。注意它是主仓库的**独立克隆**，不是 worktree，`origin` 指向 `D:\workspace\Bubble\ones\backend`。
- **已有的两个提交**，基于旧 master `8aa0b4f`：

| 步骤 | 分支 | 提交 | 回归 |
|---|---|---|---|
| 1 模板、文件解析、导出对齐 | `feature/import-templates-export` | `828e1f8` | Claude 代跑，全部通过 |
| 2 导入会话：映射和预览 | `feature/import-sessions-preview` | 由 Claude 提交，提交号见 `git log` | Claude 代跑，全部通过 |

- **第 2 步做了什么**（详细看代码和提交）：
  - 新增 `record_import_sessions`、`record_import_rows` 两张表，在 baseline 末尾 `-- record import (phase 6)` 一节；
  - 新增 4 个接口：上传、查询会话、修改映射、预览；
  - 预览和单条创建共用 `normalizeCreateRecordInput` 与 `prepareRecordCreation(..., write=false)`；
  - ID 表头模式下识别第二行名称表头：过半匹配就认作表头，不一致的列给 `label_header_mismatch` 提示。
- **master 已经前进到 `6dbe5e3`**，包含阶段七（全局搜索）和阶段四（性能基准）。

## 三、你要做的

### 第 0 步：整理分支、rebase
1. 在 `backend-import` 里执行 `git fetch origin`。
2. 从第 2 步的提交新建分支 `feature/import`，然后 rebase 到 `origin/master`。
3. 解决冲突。baseline 末尾阶段四、七、六各自的分节都要保留；`openapi.yaml`、`server.go`、`go.mod`/`go.sum` 都是合并两边。
4. 跑一遍全量回归（见第四节），通过后再开始第 3 步。

之后第 3、4、5 步都提交在 `feature/import` 这一个分支上，每步一个提交，**不要每步另开分支**。旧的两个分支不用管，合并时 Claude 会清理。

### 第 3 至 5 步

按 `plan-agy-record-import.md` 第四节第 3 至 5 小节和第五节的验收要点做：

| 步骤 | 内容 | 验收要点（摘自计划第五节，以计划为准） |
|---|---|---|
| 3 | 后台执行 | 和单条创建共用规则（测试覆盖必填、默认值、日期规则、初始状态）；中断后继续不重复；409 重新预览；取消；错误报告可以重新导入；并发上限 |
| 4 | 事件、自动化、通知、审计 | `origin` 和 `importId`；自动化默认不触发、配置后触发；完成通知；`work_item.import_completed` |
| 5 | 来源格式抽象、OpenAPI、文档 | 只有 `ones` 一种来源格式；OpenAPI 和 `docs/rewrite-progress.md` 更新 |

**补充要求：**
- **后台执行要真正复用 `CreateRecord` 的事务路径。** 包括搜索文档、事件发件箱、审计，不要另写一套插入逻辑。
  - 每行的创建要能证明：和用户手工单条创建产生的数据、事件、搜索文档一致。写一个对照测试。
- **权限：** 只用现有的访问判断函数，不要手写新的可见性或权限 SQL。
  - Codex 正在另一个目录做阶段八（授权基座），会统一所有权限规则；
  - 交付文档里要列一张表：本阶段新增的每个接口和权限判断点的资源、动作、入口、执行判断的函数、测试名。格式参照 `docs/authorization-survey.md` 第二节，方便阶段八收进它的入口登记表。
- **后台任务** 沿用现有 worker 的做法（参照 `cmd/ones` 里现有的 `run-*` 子命令和对应的 store 方法）。阶段九以后会统一后台任务框架，这里不要自己造一套新框架。
- **只改 `0001_baseline.sql`，不做兼容层**，库可以删了重建。
- 不要改评审相关的文件（计划第六节列的那些）。

## 四、回归和机器资源

- **每一步提交前跑全量回归：**
  - `internal/store` 单独跑：`go test -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store/`；
  - 再跑其余包、`go vet ./...`、`staticcheck -checks U1000 ./...`；
  - 改了 SQL 函数的，空库连续加载 baseline 两次，并在 `check_function_bodies` 下验证全部函数。
- **测试库：** `ONES_TEST_DATABASE_URL=postgres://ones:ones_local@127.0.0.1:55432/ones_test?sslmode=disable`。测试 schema 名是随机的，可以和别人共用。
- **回归锁（必须遵守）：** 这台机器只有 16 GB，Codex 也在跑回归。
  - 跑全量回归、`bench-*` 之前，先执行 `mkdir D:\workspace\Bubble\ones\.regress.lock`：
    - 创建成功才开始；
    - 已经存在就等一会儿再试，不要删别人的锁。
  - 在锁目录里写 `owner.txt`，内容是“gemini + 分支名 + 开始时间”。
  - 跑完（不管成功还是失败）立刻删掉锁目录。
  - 单个测试的小范围运行不需要锁。

## 五、交付

- **交付文档：** `D:\workspace\Bubble\ones\docs\record-import-review.md`，写法参照 `docs/global-search-review.md`，内容包括：
  - 五步的分支和提交（第 1、2 步写 rebase 后的新提交号）；
  - 每步的变更和关键测试名；
  - 第三节要求的权限判断点表；
  - 导入 1000 行和 5000 行（计划里的单次上限）的耗时粗测；
  - 已知限制。
- **交付前** 再 `git fetch origin`，如果 master 又前进了，就 rebase 并重跑一遍全量回归。
- 不要 push，不要合并 master。做完告诉用户，Claude 来验收。

## 六、给 Gemini 的指令（可直接粘贴）

> 按 `D:\workspace\Bubble\ones\docs\handoff-gemini-record-import.md` 接手阶段六“工作项批量导入”的第 3 至 5 步。代码在 `D:\workspace\Bubble\ones\backend-import`（主仓库的独立克隆）。先做第三节的第 0 步：从第 2 步的提交新建分支 `feature/import`，rebase 到 `origin/master`，跑通全量回归。然后按 `plan-agy-record-import.md` 第四、五节完成第 3、4、5 步，每步一个提交，都在 `feature/import` 上。每次跑全量回归前遵守第四节的回归锁。最后写 `docs/record-import-review.md`，不要合并 master，交给 Claude 验收。
