---
id: ADR-1042
status: accepted
date: 2026-12-13
amends:
  - daemon/adr-208-workspace-share-guests.md
paths:
  - crates/api
  - crates/domain/src/agent_runtime.rs
  - crates/model
  - crates/provider/runtime
  - crates/terminal
  - packages/protocol
  - apps/mobile
---

# ADR-1042：同一工作区的访客归属与个人已读

## 背景

[ADR-208](adr-208-workspace-share-guests.md) 把访客的操作权绑定到账号和分享。现有 Hub 会话在进程内准入，
本机 WebSocket 仍支持旧的访客头。终端宿主允许进程跨 daemon 重启存活，连接和内存里的归属却会消失。
多人共用 Agent 目录时，一人清除提醒还会替其他人标为已读。

## 决策

- 修订访客准入。Host 保留唯一所有者。只有 Hub 桥可以提交访客身份，API 继续按本机已接受的分享复核。
  本机升级拒绝旧访客头，避免旧调用方意外获得所有者权限。请求上下文携带准入时确定的身份，私有分发也沿用它。
- 修订资源恢复。终端宿主随进程保存创建授权，daemon 接管后与 Agent 标签一起恢复并复查。
  客户端可根据创建授权和当前连接提前禁用操作。即使账号相同，经另一条分享也不能接管原进程，
  因为撤销一条分享必须能准确终止它带来的工作。姓名仅用于展示。
- Workspace、Project 访客的阅读记录按 Host 上的账号和 Agent 保存。轮次有自己的提醒版本，
  账号从两条分享进入同一工作区会看到同一份已读状态。Owner 首次手动改变状态时保留原始提醒，
  使未连接的访客也能独立阅读。新的执行状态替换原始提醒，旧记录随版本失效。待审批仍然需要实际处理。
- 保留整台 Host 分享原有的管理语义。个人已读仅影响范围受限的目录与详情，不向中心发布，也不触发全局通知。

## 后果

终端和 Agent 的控制权可跨连接恢复。缺少创建授权的旧终端在受限客户端中只读。
本机分享簿有界保存访客阅读记录，淘汰后该账号重新看到执行时的提醒。
所有参与者仍共用工作目录和系统账号，因此只应向可信协作者授予操作权。

## 后续修订

[ADR-1048](adr-1048-share-permissions.md) 为新分享增加角色和访问规则，保留旧授权范围，并将消息作者绑定到输入回执。
