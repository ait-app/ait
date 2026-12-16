---
id: ADR-1089
status: accepted
date: 2026-12-16
amends:
  - workspace/adr-304-workspace-git-control-grouped-panel-and-rebase.md
paths:
  - apps/mobile/src/git
  - crates/filesystem/src/forge
  - packages/client
  - packages/protocol
---

# ADR-1089：将 PR 面板的写操作绑定到用户看到的变更请求

## 背景

PR 面板从 checkout 快照读取当前分支的变更请求。用户在面板中确认合并或关闭时，
工作区可能已切换分支，原分支也可能关联了新的 PR。仅按工作目录解析目标会误操作另一条请求。
同一编号还可能出现在不同仓库，尤其是从 fork 提交的 PR。

## 决策

1. 用宿主先前返回的 PR URL 作为写入前提。转为可评审和关闭共用 `checkout.pr.update.request`，
   必须携带 `expectedUrl`。合并保留 `checkout.pr.merge.request`，新客户端也传入该字段。
   为兼容旧客户端，只有原合并接口允许省略它。客户端根据宿主公布的方法列表决定是否显示面板操作。
2. 宿主根据 checkout 重新查找当前变更请求，确认它有编号、仍然开放，且 URL 与客户端提供的值一致。
   客户端传入的 URL 只用于比对。执行命令时使用宿主查到的目标，沿用对应 Forge 的仓库解析与登录态。
   只有草稿可转为可评审，草稿不可直接合并。CNB 转为可评审时移除最新标题开头的
   [`[WIP]` 标记](https://docs.cnb.cool/zh/build/internal-steps/git/reviewer.html)。
   标记缺失或移除后标题为空时，宿主拒绝写入。
3. 扩展 [ADR-304](adr-304-workspace-git-control-grouped-panel-and-rebase.md) 第 6 条，
   PR 面板沿用 Git 控件的合并条件和已选方式。面板在合并与关闭前确认请求编号和标题。
   写入成功后通过已有的 checkout 查询刷新状态。

## 后果

分支切换或工作区重置后，过期操作会失败，用户可以刷新后重新选择。旧宿主仍能展示草稿状态。
URL 约束的是变更请求的身份，同一请求的头提交在确认后仍可能变化。最终合并权限与分支保护由 Forge 执行。
