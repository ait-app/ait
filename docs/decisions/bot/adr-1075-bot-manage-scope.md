---
id: ADR-1075
status: accepted
date: 2026-12-15
amends:
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - bot/adr-1046-bot-workspace-creation-and-agent-groups.md
paths:
  - crates/domain/src/bot.rs
  - crates/domain/src/bot/permissions.rs
  - crates/api/src/mcp/scope.rs
  - crates/api/src/capabilities.rs
  - crates/bot/src/instructions.rs
  - packages/protocol/src/bot
  - packages/client/src/protocol
  - apps/mobile/src/bots
---

# ADR-1075：Bot 可只指挥自己启动的 Agent

- 关系：修订 [ADR-215](adr-215-bot-permissions-and-scoped-mcp.md) 第 4 节“指挥范围”与已接受风险第 1 项；
  修订 [ADR-1046](adr-1046-bot-workspace-creation-and-agent-groups.md) 第 3 节的 `manage_agents`。

## 背景

ADR-215 让 `agent_prompt`、`agent_update`、`agent_mode_set` 作用于作用域内的任何 Agent，包括用户启动、使用共享令牌的 Agent。
用户启动的 Agent 保留各自的原生权限，所以 Bot 的一句提示可以触及超出 Bot 自身限制的能力；设置页只能用一段警告说明。
Bot 权限重设计中，用户确认把“只指挥 Bot 自己启动的 Agent”作为可选范围，并让新 Bot 的默认“助手”级别使用它。

## 决策

1. **`BotPermissions.manageScope`。** 取值 `bot`（只限带根 Workspace `ait.bot.scope` 标签的 Agent，即 Bot 与其子树创建的 Agent）或 `all`（作用域内所有 Agent）。
   字段可省略，省略读作 `all`，且 `all` 不写出；因此已保存的配置、未带该字段的 `bot.setup` 与旧 Host、旧客户端都保持原行为。
   `BotPermissions::default()` 为 `bot`：未携带权限的 `bot.setup` 新建的 Bot 只指挥自己的 Agent。
   存储中没有 `permissions` 的更早 Bot 读作 `BotPermissions::legacy()`，即默认分组加 `all`。
2. **路由。** `manageScope = bot` 时，`ManageAgents` 分组的三个工具在解析出目标 Agent 后检查其 `ait.bot.scope` 是否等于调用者的根 Workspace，
   不等则返回引导性拒绝，请用户在 Ait 中操作或在 Bot 设置中允许指挥所有 Agent。读取、`Stop` 分组与 ADR-280 的可见范围规则不变。
3. **指令。** 授予 `ManageAgents` 且范围为 `bot` 时，Bot 指令说明只能指挥自己与其 Agent 启动的 Agent，用户的 Agent 需要输入时告诉用户。
4. **能力发现。** Host 宣告 `workspace-bot-manage-scope-v1`，客户端特性 `workspaceBotManageScope`。客户端只在该特性下发送 `manageScope`，
   并把“指挥 Agent”显示为“关闭 / 只限 Bot 启动的 / 所有 Agent”；“助手”级别要求 `bot`，“管理者”要求 `all`，新 Bot 默认 `bot`。

## 后果

- 默认配置下 Bot 不再能向用户手动启动的 Agent 发提示或改设置，ADR-215 已接受风险第 1 项只在用户选择“所有 Agent”时存在。
- 已有 Bot 读作 `all`，在支持该特性的客户端上与“助手”不再匹配，显示为“自定义”，直到用户选择级别或范围。
- 不认识该字段的旧客户端无法解析带 `manageScope: "bot"` 的 Bot 视图，降级到不认识该字段的 daemon 时也无法读取这样保存的 Bot（实验功能，与 ADR-1046 第 4 节同样接受）。
- 范围检查是 MCP 层授权，不改变原生权限：Bot 启动的 Agent 在允许运行命令的模式下仍可绕过（ADR-215 已接受的风险）。

## 验证

只运行受影响范围的测试：`domain` 的 Bot 权限与存储、`bot` crate、`api` 的 MCP 与能力测试，客户端协议特性与移动端 bots 测试；未运行完整 Rust Workspace 测试。

## Test coverage

未测量覆盖率：本次未请求覆盖率统计。
