# Codex 总目标：授权基座（阶段八 A）+ 树形视图与排期模式（阶段十）

两个阶段由同一个 Codex **按顺序**完成：
1. 先做阶段八 A；
2. 阶段八 A 完成、交付文档写好后，直接接着做阶段十，不用等审核。

两份都做完后交给 Claude 审核。中途只有遇到计划里写明“需要用户拍板”的事才停下来问。

## 一、要读的文档

| 文档 | 用途 |
|---|---|
| `D:\workspace\Bubble\ones\docs\codex-handoff-project-owned-config.md` 第二至四节 | 通用规则 |
| `D:\workspace\Bubble\ones\docs\plan-codex-authorization.md` | 阶段八 A 的执行计划（设计决定、四条契约、七个步骤、验收标准） |
| `D:\workspace\Bubble\ones\docs\authorization-survey.md` | 你之前做的授权测绘和评审，阶段八 A 的设计依据 |
| `D:\workspace\Bubble\ones\docs\plan-codex-tree-views.md` | 阶段十的执行计划 |
| `D:\workspace\Bubble\ones\docs\work-item-hierarchy.md` | 父子工作项的现有设计，阶段十的前提 |
| `D:\workspace\Bubble\ones\docs\perf-review.md`、`docs\perf\slow-queries.md` | 阶段四的基准框架和慢查询结论；授权改动不能让这些场景退化 |
| `D:\workspace\Bubble\ones\docs\global-search-review.md` | 阶段七（搜索），阶段八 A 第 1 步要把搜索入口登记进来 |

两份计划里的具体要求，以计划文档为准。本文件只规定顺序、位置和全局规则。

## 二、开工前的检查

1. 确认 `D:\workspace\Bubble\ones\backend` 的 master 已经包含阶段七和阶段四：
   - `git log --oneline master` 里能看到 `perf(search): bound candidate work and measure M-scale latency`（阶段七最后一步）；
   - 也能看到 `feat: add ones bench-fast S-scale preset and report p95 comparison`（阶段四最后一步）。

   **如果没有，停下来告诉用户**，说 Claude 还没合并阶段四、七，不要自己合。
2. 记下这个 master 的 SHA，作为阶段八 A 的基线（计划第 1 步要求）。
3. 新建 worktree：在 `backend` 目录执行 `git worktree add ../backend-authz -b feature/authz master`。如果 `backend-authz` 已经存在，先检查它是不是干净的、是不是基于这个 master，不是的话停下来问。

## 三、分支

一共两个分支，都在 `D:\workspace\Bubble\ones\backend-authz` 里：

| 分支 | 起点 | 内容 |
|---|---|---|
| `feature/authz` | 上面记下的 master | 阶段八 A 的七步，每步一个（或一组）提交 |
| `feature/views` | `feature/authz` 的最终提交 | 阶段十的第 1 至 5 步，每步一个提交 |

不要每一步另开分支。不要提交到 master，不要合并。

## 四、全局规则

- **不做兼容：** 不加回退层、兼容层或旧数据迁移；数据库可以删了重建；只改 `0001_baseline.sql`。
- **每一步提交前都跑全量回归：**
  - `internal/store` 单独跑：`go test -p 1 -parallel 2 -count=1 -timeout 40m ./internal/store/`；
  - 再跑其余包、`go vet ./...`、Staticcheck `-checks U1000`；
  - 改了 SQL 函数的，空库连续加载 baseline 两次，并在 `check_function_bodies` 下验证全部函数。
- **回归锁（这台机器只有 16 GB，同时还有别的任务在跑）：**
  - 跑全量回归、性能基准或 `bench-*` 命令前，先执行 `mkdir D:\workspace\Bubble\ones\.regress.lock`：
    - 创建成功才开始跑；
    - 目录已经存在，说明别的任务正在跑，等一会儿再试，不要删别人的锁。
  - 跑完（不管成功还是失败）立刻删掉这个目录。
  - 锁目录里写一个 `owner.txt`，内容是“codex + 分支名 + 开始时间”，方便排查。
  - 单个包、单个测试的小范围运行不需要锁。
- **安全问题阻断验收：** 已确认的隐藏数据泄露、撤权后仍可写、越权投递，都不能只写进“已知限制”，必须修掉（阶段八计划第四节第 4 条）。
- **隐私：** 提交信息和代码里不要出现任何个人邮箱。

## 五、交付

| 阶段 | 交付文档 | 什么时候写 |
|---|---|---|
| 八 A | `D:\workspace\Bubble\ones\docs\authorization-review.md` | 阶段八 A 七步全部完成后写完，然后开始阶段十 |
| 十 | `D:\workspace\Bubble\ones\docs\tree-views-review.md` | 阶段十全部完成后写完 |

- 两份文档的内容要求见各自计划的“交付”一节。
- 写法参照 `docs/global-search-review.md`：分支和提交表、每步的变更和关键测试、性能数字、已知限制和证据缺口。
- `backend/api/permissions.md` 由权限点目录生成，跟着代码提交；阶段十新增的权限点也要进去。
- 两个阶段都要更新共享的 `D:\workspace\Bubble\ones\docs\rewrite-progress.md`，不要在 worktree 里另生成一份。

全部完成后，在最后的回复里写清：两个分支各自的最终提交号、最后一次全量回归的结果、两份交付文档的路径，以及需要用户或 Claude 决定的事项。

## 六、给 Codex 的目标（可直接粘贴）

> 按 `D:\workspace\Bubble\ones\docs\codex-goal-authz-and-tree-views.md` 依次完成阶段八 A“授权基座”和阶段十“树形视图与排期模式”。先做第二节的开工检查，然后按 `plan-codex-authorization.md` 在 `backend-authz` 的 `feature/authz` 分支上完成七步，写好 `docs/authorization-review.md`。再从 `feature/authz` 的最终提交拉 `feature/views`，按 `plan-codex-tree-views.md` 完成阶段十，写好 `docs/tree-views-review.md`。每一步提交前跑全量回归，跑之前遵守第四节的回归锁。不合并 master，全部完成后交给 Claude 审核。

## 七、开工后 master 的变化（2026-12-02 追加）

阶段六（工作项批量导入）已经合并，master 前进到 `cd95099`。对你的影响：
1. **交付前 rebase：** `feature/authz` 交付前 rebase 到最新 master，重跑全量回归；`feature/views` 从 rebase 后的 `feature/authz` 拉出。
2. **入口登记：** 导入新增 9 个 HTTP 入口和 1 个后台 worker（`RunNextRecordImport`），权限判断点表见 `docs/record-import-review.md` 第三节，收进入口登记表和权限点目录，接入不干扰测试。
3. **第 8 个系统标记：** `Principal.recordImportApp`（事务绑定的应用执行凭证），在第 6 步和其余标记一起收进统一主体模型。
4. **公共读规则：** 新 SQL 函数 `project_customer_record_import_event` 沿用了公共类型条件，在第 4 步一起收拢。

