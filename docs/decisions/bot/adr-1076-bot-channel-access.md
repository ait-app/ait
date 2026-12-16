---
id: ADR-1076
status: accepted
date: 2026-12-15
amends:
  - bot/adr-290-open-channel-senders.md
  - bot/adr-306-shared-bot-context-and-chat-reception.md
paths:
  - crates/domain/src/bot.rs
  - crates/domain/src/bot/permissions.rs
  - crates/bot/src/mcp.rs
  - crates/bot/src/state/catalog.rs
  - crates/bot/src/execution.rs
  - crates/bot/src/instructions.rs
  - crates/api/src/mcp.rs
  - crates/api/src/mcp/scope.rs
  - crates/api/src/capabilities.rs
  - packages/protocol/src/bot
  - packages/client/src/protocol
  - apps/mobile/src/bots
---

# ADR-1076：外部 Channel 可单独收窄 Bot 权限

- 关系：修订 [ADR-290](adr-290-open-channel-senders.md) 决策末项“新发送者使用 Bot 已配置的权限”；
  修订 [ADR-306](adr-306-shared-bot-context-and-chat-reception.md) 中作用域凭据按本轮来源绑定的规则。

## 背景

ADR-290 取消发送者白名单后，任何能给外部账号发消息或在群里提及 Bot 的人，都能使用 Bot 在 Ait 中的全部工具，
包括新建和指挥 Agent、运行脚本与终端。权限设置只能整体调低 Bot，无法只限制外部入口。
Bot 权限重设计中，用户确认外部 Channel 可以单独设置为“与 Ait 相同 / 只查看 / 只对话”，
新接入的 Channel 默认只查看，已有 Channel 保持与 Ait 相同。

## 决策

1. **`Channel.access`。** 取值 `same`、`observe`、`chat`。字段可省略，省略读作 `same`，且 `same` 不写出，
   已保存的 Channel 与旧 Host 读到的数据都不变。内置 Channel 始终是 `same`。
2. **交集而非替换。** 实际可用工具同时满足 Bot 的 `BotPermissions` 与 Channel 的 `access`，Channel 永远不会比 Bot 本身更大。
   - `observe`：`observe` 分组中只读的工具（不含 `notepad_write`），以及 Bot 专属的 `bot_overview`、`bot_ticket_list`。
     不含 `bot_read`、Bot 记忆与工单更新，外部发送者不能借此回读 Ait 内的对话或改写记忆。
   - `chat`：不使用任何 Ait 工具。
3. **按本轮来源判定。** ADR-306 已在每轮开始前把共享隐藏 Agent 的凭据绑定到本轮 Conversation；
   `Scopes::origin` 同时记录该 Conversation 的 Channel，`Scopes::grant_for` 在每次 MCP 请求时按已发布 Catalog 中
   该 Channel 的 `access` 收窄。修改立即对下一次请求生效，无需重新签发凭据。绑定到已不存在的 Channel 读作 `observe`；
   没有绑定来源的凭据（不在轮次中）保持 Bot 授权，与此前一致。子树 Agent 不受影响：只有 `same` 来源的轮次能创建或指挥它们，
   ADR-280 对外部来源子树的已有限制继续有效。
4. **默认值。** `bot.channel.create` 与各平台接入流程新建的 Channel 未指定 `access` 时，聊天类 Channel 为 `observe`；
   GitHub 审阅 Channel 已按名单接纳发送者，保持 `same`。`bot.channel.update` 可携带 `access`，省略时保持原值。
5. **指令与来源元数据。** 输入的可信来源元数据在 `access` 不为 `same` 时带上该字段；Bot 指令说明其含义，
   并要求在对方需要更多权限时说明可由 Bot 主人在 Ait 中放开。
6. **能力发现。** Host 宣告 `workspace-bot-channel-access-v1`，客户端特性 `workspaceBotChannelAccess`。
   客户端只在该特性下显示每个外部 Channel 的“权限”三选一（GitHub Channel 不显示），改动立即保存并按 Channel 串行。

## 后果与兼容

- 外部入口的风险与 Bot 本身的权限分开设置。共享上下文仍不是内容隔离：`same` 来源轮次读到的内容可能在后续外部轮次中被复述，
  这与 ADR-306 一致，本决策只限制外部轮次能调用的工具。
- 写出 `access` 后旧版 daemon 的 `deny_unknown_fields` 无法加载该 Catalog，回退需恢复升级前的 workspace-bots 目录备份，与 ADR-306 相同。
- 新 daemon 搭配旧客户端时，新建的聊天 Channel 为 `observe` 且旧客户端无法修改，需要升级客户端。
