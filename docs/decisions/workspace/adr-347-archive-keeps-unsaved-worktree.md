---
id: ADR-347
status: accepted
date: 2026-12-05
amends:
  - workspace/adr-130-workspace-methods-owned-by-metadata.md
  - workspace/adr-293-archive-in-workspace-menu-reset-recommendation.md
paths:
  - crates/domain
  - crates/model
  - crates/filesystem
  - crates/metadata
  - crates/api
  - crates/provider/runtime
  - crates/bot
  - packages/protocol
  - packages/client
  - apps/mobile
---

# ADR-347：归档保留有未保存工作的托管 worktree，客户端给 6 秒撤销窗口

- 关系：修订 [ADR-130](adr-130-workspace-methods-owned-by-metadata.md) 中归档最后一个引用即删除 checkout 的顺序；
  扩展 [ADR-293](adr-293-archive-in-workspace-menu-reset-recommendation.md) 第 2 条的风险确认。
- 关联：[ADR-060](adr-060-workspace-create-worktree.md)

## 背景

归档托管 worktree 时，宿主关闭资源后直接 `git worktree remove --force` 并删除目录。未提交的改动、未跟踪的文件和
只在分离 `HEAD` 上的提交随之消失，归档恢复只能从分支重建 checkout，找不回它们。

客户端的风险确认读的是缓存的 checkout 状态：状态过期时不弹确认；Agent 的 `archiveOnFinish`、`workspace_archive`
MCP 工具、Bot 评审收尾和移除 Project 则完全没有确认，归档由 daemon 自己发起。保护只能放在删除发生的地方。

## 决策

1. 删除 checkout 前，daemon 通过新端口 `ManagedWorktrees::unsaved_changes` 统计两项：
   - 未提交路径：`git status --porcelain=v1 --untracked-files=normal` 列出的条目，不含被忽略的文件
     （构建输出和依赖目录会让每个 checkout 都显得有改动），也不含创建时从源 checkout 复制进来的未跟踪 `ait.json`。
   - 未推送提交：`HEAD` 上没有任何远端跟踪分支包含的提交；仓库没有远端时，改为没有任何本地分支包含的提交，
     只在分离 `HEAD` 上非零，因为删除 worktree 不删除分支。
2. 两项任一非零，或者无法检查（例如 Git 失败），归档仍把 Workspace 记录标为已归档，但保留 checkout 目录，
   也不运行 `worktree.teardown`。目录不存在时视为没有可丢失的内容。保留的 checkout 由现有恢复流程直接取消归档。
3. 只有确认过损失的人可以要求删除：`workspace.archive.request` 与 `workspace.worktree.archive.request` 新增可选
   `discardUnsaved`，缺省为假。`project.remove.request` 不接受它；MCP 工具不暴露它，Agent 不能替人确认。
   `WorktreeProvisioning::archive` 带同名参数，只有创建失败后的回滚传真，此时新 checkout 里没有任何人工作过。
   Agent 自动归档和 Bot 评审收尾传假。
4. 结果新增可选 `retainedCheckout`（`uncommittedFiles`、`unpushedCommits`、`inspectionError`），只在 checkout 因此被
   保留时出现。旧 daemon 忽略 `discardUnsaved` 并总是删除；旧客户端不发送它，新 daemon 因而总是保护，偏向安全一侧。
5. 客户端仍先按缓存状态做 ADR-293 的风险确认；用户在确认框里同意时才发送 `discardUnsaved: true`，没有弹框时发送假，
   由 daemon 用实时状态复查。daemon 保留 checkout 时客户端提示保留原因和恢复方式。
6. 客户端从侧边栏、标题菜单、命令面板和快捷键发起的归档先乐观隐藏 Workspace，显示带“撤销”的提示，6 秒后才发出请求。
   期间撤销则恢复隐藏的条目，不联系 daemon；窗口内关闭应用等于没有归档。撤销只是界面能力，daemon 发起的归档没有它。

## 后果

- 一次归档在删除前多两到三次只读 Git 调用。
- 不在 `.gitignore` 中的 setup 产物、Agent 留下的临时文件会让 checkout 被保留，直到用户恢复后再确认归档；
  这些目录占用磁盘，但不会丢数据。测试里的离线 Provider 与进程夹具把输出写进 checkout，因此由
  `.git/info/exclude` 忽略。
- 压缩合并后远端分支被删除时，分支上的提交会算作未推送，归档需要确认一次。
