# Bot

Bot 是挂在一个 [Workspace](workspace.md) 上的常驻助手：它从若干 Channel 接收消息，在自己的隐藏
[Session](session.md) 里执行，把回复送回来源，并可以把工作委派给其他 Session。一个 Workspace 至多一个未退役的 Bot。

Bot 不是一种特殊的 Session。它是一组独立的记录，这些记录引用 Session 来完成执行。
生效规则见 [Bot 规格](../bot.md)，使用方式见 [Bot 手册](../../operations/bots.md)。

## 结构总览

```text
Bot（每个 Workspace 至多一个未退役）
├── Channel ×N        消息入口：内置的 Ait 标签页，或某个外部平台的账号
├── Conversation ×N   一个来源（Channel + 对话方 + 发送者 + 线程）的路由与历史
│   └── Turn ×N       一条已接纳的输入及其回复
├── Ticket ×N         一件委派出去的工作及其汇报
├── NotificationLog   这个 Bot 收到的 Workspace 事件
└── 记忆              每个 Workspace 一份 Markdown
```

全部类型定义在 [`domain::bot`](../../../crates/domain/src/bot.rs) 及其子模块，服务在
[`crates/bot`](../../../crates/bot/src)，文件存储在 `persistence`。

## 标识

`BotId`、`ChannelId`、`ConversationId`、`BotTurnId`、`TicketId` 都是 UUID
（[`domain` 的 `identity!` 宏](../../../crates/domain/src/lib.rs)）。

`BotId` 是内部的存储键与代次键：客户端始终用 `workspaceId` 寻址 Bot，线路投影不暴露 `BotId`。
移除后重新设置会得到一个新的 `BotId` 和空历史。

## 各记录的关键字段

**`Bot`**：`workspaceId`、`execution`（Provider、模型、模式、思考等级，凭据仍归 Provider 所有）、
`state`、`builtinChannelId`、`permissions`（可授予的 MCP 工具组与模式上限）、`wakeScope`
（哪些通知会唤醒它）。`state` 为 `active`、`paused`（带原因：用户暂停或目录丢失）或 `retired`。

**`Channel`**：归一个 Bot 独占的消息入口。`config` 是按平台区分的枚举（内置、Webhook、Telegram、飞书、
Lark、微信、QQ、iMessage、GitHub），只含非秘密配置，凭据另存。`cursor` 与 `syncToken` 记录在平台消息流中的位置，
在输入入队之后才推进。删除是软删除：`deleted` 的 Channel 保留路由身份，供历史回执引用。

**`Conversation`**：`channelId`、`peer`、`sender`、`thread` 四项合起来标识一个来源。它保存这个来源的历史与
回执路由，并记录执行所用的隐藏 Session（`sessionId`）、代次 `generation` 和该代固定的 `execution`。
`nextSequence` 给本来源的输入排序。

**`Turn`**：一条已接纳的输入。`messageId` 是来源平台的消息标识，用于去重。它有两个互相独立的状态：

- `status`（执行）：`queued`、`sending`、`running`、`needs_approval`，结束后为 `completed`、`failed`、
  `cancelled`，或需要显式核对的 `uncertain`。
- `delivery`（回复投递）：`pending`、`sending`、`delivered`、`uncertain`。

执行完成不等于回复已送达，所以两者分开记录。`messages` 保存这一轮产生的每条助手消息，`reply` 是最新一条的兼容字段。
`wake` 表示这一轮是由通知而不是用户输入发起的。

**`Ticket`**：Bot 委派出去的一件工作。`status` 为 `open`、`waiting` 或三种关闭状态（`done`、`failed`、
`cancelled`）。`assignments` 把工单连到正在处理它的 Session；Session 的实时状态从 Session 目录读，
不复制进工单。`reports` 是带序号的汇报历史，`waiting` 说明它在等用户做什么，`pulls` 是它跟随的拉取请求。

**通知**：`Notification` 是一条 Workspace 事件，`NotificationLog` 是一个 Bot 的有界近期日志，其中待处理的条目
构成收件箱。每条记录带 `WakeStatus`，说明它是否唤醒了 Bot 以及未唤醒的原因。

## 与 Session 的三种关系

1. **隐藏 Session**：Bot 自己执行用的 Session，记录上 `internal` 为真且 `owner` 指向 Bot
   （`SessionOwner`：`botId`、`conversationId`、`workspaceId`）。Provider 在每次私有执行操作前校验这个属主。
   它不出现在公开目录中，只能按完整标识只读查看。
2. **作用域内的 Session**：Bot 创建的工作 Session 带保留标签 `ait.bot.scope`，由 Bot 发起的还带
   `ait.bot.conversation`，处理工单的带 `ait.bot.ticket`。`ait.bot.` 前缀下的标签不能由 MCP 调用方或访客写入。
3. **共享的原生上下文**：一个 Bot 的所有来源共用一个原生执行上下文并按 Bot 级顺序串行执行，
   Conversation 只负责来源、历史与回执路由。`Catalog.contexts` 记录每个 Bot 当前的共享执行路由。

## 存储

根目录是数据目录下的 `workspace-bots/`：

- 配置目录 `Catalog`（全部 Bot、Channel、聊天接收策略和共享执行路由）整体原子写入；
  Conversation 与 Turn 的历史在各自的文件里。
- 工单一件一个文件（`tickets/<botId>/<ticketId>.json`），内存中只保留索引。
- 通知日志每个 Bot 一个文件（`notifications/<botId>.json`）。
- 记忆按 Workspace 存放（`memory/` 下以 `workspaceId` 的 SHA-256 命名），修订号是内容的 SHA-256。
- Channel 凭据在 `credentials/` 下单独保存，不进入上面任何一份记录。

若干字段在取默认值时不写入文件，以便旧版本 daemon 仍能加载；具体哪些字段、降级有什么后果见
[Bot 规格](../bot.md#持久化)。

## 不变量

- 一个 Workspace 至多一个未退役的 Bot；未设置 Bot 时不产生任何记录、隐藏 Session 或轮询。
- 退役是终态：移除 Bot 或归档 Workspace 都使 Bot 退役，历史留在磁盘但不再可读。
- 结果不明的工作不自动重放。daemon 重启时执行中的 Turn 和发送中的投递都改为 `uncertain`。
- 输入先持久接纳再确认：Turn 落盘之后才向来源确认或推进 Channel 的游标。
