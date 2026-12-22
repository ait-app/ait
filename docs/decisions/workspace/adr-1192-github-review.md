---
id: ADR-1192
status: accepted
date: 2026-12-22
amends:
  - workspace/adr-1089-pull-request-actions.md
  - workspace/adr-1129-shared-checkout-pr-status.md
paths:
  - apps/mobile/src/git/pull-request-panel
  - apps/mobile/src/screens/tasks-screen.tsx
  - crates/filesystem/src/forge
  - crates/filesystem/src/git
  - crates/domain/src/workspace
  - crates/metadata
  - crates/persistence
  - crates/provider/runtime/src/storage/timeline.rs
  - bins/daemon/src/host
  - crates/api/src/mcp
  - packages/client
  - packages/protocol
---

# ADR-1192：任务总览与工作区共用 GitHub 评审，并按提交跟进 PR

## 背景

用户可以在任务总览中评审尚未检出的 PR。工作区可能有本地修改或未推送的提交，当前分支关联的 PR
也可能与列表中选中的不同。阅读日志、写行内评语或等待检查结束期间，作者可能推送新版本。
仅凭仓库路径、PR 地址或上次读取的检查结果，无法确定后续操作是否仍对准用户看到的版本。

## 决策

1. 扩展 [ADR-1129](adr-1129-shared-checkout-pr-status.md) 的共享观测。工作区仍按分支定位 PR。
   任务总览按仓库和编号读取，结果与分支观测隔离。讨论、作业详情和补丁按需加载，文件比较与上下文展开绑定
   PR 地址、头提交和基准提交。客户端根据宿主能力选择入口，旧宿主缺少评审摘要时继续展示原时间线。
2. 扩展 [ADR-1089](adr-1089-pull-request-actions.md) 的写入检查。宿主用本机 gh 身份执行远端操作，
   核对仓库、目标地址和开放状态。评审写入和重跑还需匹配头提交，行内评审另核对基准提交、路径、侧和行号范围。
   重跑前向对应仓库确认运行、作业与提交的归属。允许重试已结束的成功、失败或取消的单个作业，批量操作只重试失败项。
3. 未发布的评论和评审队列由当前客户端窗口保管。按主机及工作项地址区分讨论，行内评语和评审队列还按提交版本区分。
   旧版本草稿只供核对和复制。检查日志、PR 描述和评论均作为外部数据处理，手动交给 Agent 前由用户预览和选择。
4. 新建 worktree 时一同持久化关联工作项。宿主所有者可配置工作区跟进模式和接收通知的 Agent。
   跟进器与目录共享观测、进行中的查询和退避。对每个 PR 按提交和事件类型去重，只有单独启用自动修复后才发送修复任务。
   配额耗尽或刷新失败时，历史快照仅供显示。
5. 合并后自动归档需要单独开启。先记录可撤销的五分钟期限，到期再次核对工作区活动、提交和工作树状态。
   取消或归档后保留已处理的 PR 地址，避免恢复工作区时重复触发。
6. 任务和工作区共用 GitHub 合并策略与确认表单。按编号重新取得 PR、权限和可选方法，校验地址和头提交。
   合并和更新分支由 GitHub 再核对头提交。不绕过保护规则，不自动同步本地工作树。
7. 宿主在通过原有访问检查后，按 gh 账号和仓库保存 GitHub 读取结果。先显示已保存内容，再分开更新详情和时间线。
   旧结果不授予写权限。共享读取通道可并行运行，变更仍走原有串行入口。
8. GitHub 任务页的后台队列最多运行两个读取。按需读取和预取使用相同的键，配额低于 20% 或连接可能按流量计费时停用预取。详情提供的 URL 和两个提交 SHA 只在同一账户和仓库下为不可变 diff 读取提供 30 秒的版本凭据。

## 后果

查看另一个 PR 无需切换工作树。首次打开补丁和日志需要额外的宿主读取。日志片段受行数与字节预算限制，
没有错误标记时可能仍需打开 GitHub 查看完整作业。过期的操作需要用户刷新并重新核对。
未发布的文字不会写入工作区或同步到其他设备，窗口关闭或应用刷新后无法恢复。
