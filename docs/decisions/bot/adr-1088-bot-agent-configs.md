---
id: ADR-1088
status: accepted
date: 2026-12-16
amends:
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - bot/adr-222-single-agent-mode-no-bot-workspaces.md
paths:
  - crates/domain/src/bot/permissions.rs
  - crates/bot
  - crates/api/src/mcp
  - bins/daemon/src/host/schedule.rs
  - packages/protocol/src/bot
  - packages/client/src/protocol
  - apps/mobile/src/bots
---

# ADR-1088：Bot 逐项授权 Agent 启动配置

## 背景

每个 Provider 一个模式无法区分同一模型的不同推理等级，也无法约束会改变权限或费用的会话选项。
从就绪 Provider 推导默认授权还会让用户在切换工具分组时意外放开所有模型。

## 决策

1. 修订 [ADR-222](adr-222-single-agent-mode-no-bot-workspaces.md) 第 1 条。新授权随 Bot 保存完整的
   `agentConfigs` 列表。列表从空开始，权限级别只改变工具分组与指挥范围。保存具体值，避免日后个人偏好或预设变化改变授权。
2. 修订 [ADR-215](adr-215-bot-permissions-and-scoped-mcp.md) 第 1、4、5、7、8 节。Host 从调用者提供的
   Provider、模型及可选设置中匹配唯一条目，按该条目的完整设置创建 Agent。Bot 指令列出可用组合。
   Bot 与子树使用同一限制，已有 Agent 的设置修改和定时任务的目标也受约束，任务逐次复核，避免撤销后继续启动。
3. 以 `workspace-bot-agent-configs-v1` 协商。仅有 `modes` 的旧记录缺少模型，自动猜测会改变已有任务的执行条件。
   保留其原语义并显示范围，用户清空旧授权或添加第一条配置时整体替换。两类授权互斥，切换后拒绝缺少新字段的权限更新。

## 后果

同一模型可以同时授权多组配置。调用有歧义时须补充设置。用户需升级 Host 和客户端才能编辑新列表。
旧版严格解码器不能读取带新字段的配置，降级前需恢复升级前的 Bot 数据备份。新列表不终止已运行的 Agent，
也不改变 Bot 自己的隐藏会话、Channel 权限或工作区范围。
