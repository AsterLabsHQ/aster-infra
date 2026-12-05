# 配置容器收敛方案（已被取代）

> 2026-11-29：用户确定改为「项目自有配置」模型，空间不再定义工作项。新方向见 `project-owned-configuration.md`，本文只保留作现状盘点。

状态：2026-11-29 经 Codex 评审后修订。原提案要删掉三个编辑入口，这个方向被否了。下面先写结论，后面的现状盘点保留作参考。

## 评审结论

- **三个编辑入口都保留，共用一套定义模型、校验和发布逻辑。** 三种能力都是产品明确要的：
  - 空间共享定义（A）。
  - 项目编辑自己的配置（B）。
  - 独立模板在卡片内编辑并发布（C）。

  运行时本来就只有一套模型（`loadAdoptedSpaceRelease`），所以收敛的对象改成编辑侧重复的代码：校验、差异预览、影响分析、历史对比、模拟各写了一份。入口本身不删。
- **项目自有定义（B）暂不退役。** 前端还没有入口，但已有 OpenAPI 和跨空间运行路径。先补前端入口，或者看实际调用量再定。
- **旧内嵌定义（D）暂不退役。** 空白建项和内置行业模板（`builtin_templates.go`）还靠它。要先把这两条路径改到空间定义上，再结合历史 `config_revision` 的引用情况决定何时删除。
- **同步链接选方案 b。** 保留跟随关系，worker 只更新目标空间草稿并发通知，目标空间管理员确认后才发布。目前跟随要显式开启，问题出在开启后每次更新都可能自动发布（`space_template_sync.go:237`）。
- **修正对标依据。** 原文写「飞书没有持续的配置同步」，这是错的。飞书「复用工作项」会自动同步其他空间源工作项的字段、流程、角色、表单配置，支持同步和解绑。它的典型场景是先在测试空间验证，再由管理员选时机同步到正式空间（[飞书 2025-06 更新](https://project.feishu.cn/home/blogs/newsbriefing202506)）。方案 b 和这个场景一致。

## 下一步

1. 同步链接改为只更新草稿（方案 b）。改动集中在 `space_template_sync.go`，需要基于主线最新版本做。
2. 编辑侧去重：把 B、C 的预览、影响、历史、模拟改成复用 A 的实现，按模块逐个提交。
3. B 的前端入口、D 的替代路径另行排期。

---

以下为原提案的现状盘点，结论以上文为准。

## 现状：同一份定义的四个家

| # | 容器 | 表 | 内容 | 谁在编辑 |
|---|---|---|---|---|
| A | 空间配置 | `space_config_drafts` / `space_config_releases` | `SpaceConfiguration`（类型、字段、角色、流程、表单、汇总、节点/任务资源） | 空间设置页（前端在用） |
| B | 项目自有定义 | `project_definition_drafts` / `project_definition_releases` | 同一个 `SpaceConfiguration`，从项目当前采用的版本复制出来后脱离空间 | 仅 API：`/projects/{id}/definition-draft*`、`/definition-releases*` 共 8 个端点。**前端没有调用** |
| C | 模板自带定义（independent） | `project_template_drafts/revisions.snapshot.definition` | 同一个 `SpaceConfiguration`，嵌在模板快照里 | 模板编辑；`IndependentDefinitions` 分支散布在 49 处后端非测试代码中 |
| D | 旧的项目内嵌类型 + 便携模板 | `project_config_revisions.snapshot.types`（`managedDefinitions()==false`）、`project_templates.space_id IS NULL` | 另一套类型模型 `Type`（字段、工作流直接内嵌），靠 `materializeProjectRelease` 和 `SpaceType` 互转 | `projects.space_id` 已经 `NOT NULL`，项目不会再走这条路；但便携模板和相关的 `space_id IS NULL` 分支仍在（约 20 个文件） |

`project_config_revisions` 用约束保证每个版本只能从 A、C、B 中三选一，或者都不选（即 D）。

## 现状：五种搬运机制

| 机制 | 表 / 端点 | 方向 |
|---|---|---|
| 空间复制 | `space_config_copies` | 空间 → 空间，一次性 |
| 模板复制到空间 | `space_template_copies`，`/templates/{id}/releases/{rev}/copy-space` | 模板 → 空间，一次性 |
| 模板导入草稿 | `/spaces/{id}/configuration/draft:import-template`、`/templates/{id}/draft:import-template`、`draft:import-project` | 模板或项目 → 草稿，一次性 |
| 模板同步链接 | `space_template_sync_links` / `_claims`，后台 worker | 源空间模板 → 目标空间，持续进行。**目标草稿干净时自动发布** |
| 模板升级 | `project_template_upgrade_state`（5 个版本计数、排除区段、模块基线、`legacy_view_mapping_incomplete`） | 模板 → 已建项目，三方合并 |

另有跨空间关联同步（`cross_space_sync_*`）。它同步的是工作项数据，不是配置，不在本方案范围内。

## 原提案的理由（第 2 条是编辑侧去重的依据，第 3 条由方案 b 解决）

1. ~~**对标偏差。**~~ 原文称飞书没有持续的配置同步。此说法有误，已在上文修正。
2. **每加一个定义字段要改 4 处以上。** 评审结论一期给节点加 `conclusion` 时，除了空间配置本身，还要改模板导入改写（`space_template_import_components.go`）、组件依赖收集、模板模拟试跑，以及节点资源的继承。B、C 两个家让所有校验、差异预览、影响分析、历史对比各写了一份（`project_definition_preview/impact/history/restore/simulation.go`，约 2500 行）。
3. **自动发布绕过审核。** 同步链接在目标草稿干净时会直接发布目标空间。也就是说，源空间管理员的改动无需目标空间管理员确认，就能进入目标空间的新建工作项。
4. **心智负担。** 管理员要先弄清「这个项目的字段到底改哪里」：空间、项目定义，还是模板？三者的发布版本号互不相通。

## 原提案（已否决，留档）

原提案的目标模型是「空间是唯一定义来源，模板只含项目层内容」，分三步删掉 B、D、C。这个方向已被否决，理由见上文。逐项删除清单和影响面统计已从本文移除。将来要退役 B 或 D 时，按当时的代码重新盘点。
