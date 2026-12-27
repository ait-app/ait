# Workspace Bot 现行规格

本页列出 Workspace Bot 当前生效的规则，范围为 `crates/bot`、`crates/persistence` 中的 Bot 存储、
Bot 对 `crates/provider` 的使用、`crates/api` 与 `bins/daemon` 的作用域 MCP 凭据，以及构成契约的客户端标签页。
决策历史与取舍见 ADR（[索引](../decisions/README.md)），使用方式见 [Bot 手册](../operations/bots.md)。

## 结构

Bot 是挂在一个 [Workspace](workspace.md) 上的常驻助手：它从若干 Channel 接收消息，在自己的隐藏
[Agent](agent.md) 里执行，把回复送回来源，并可以把工作委派给其他 Agent。一个 Workspace 至多一个未退役的 Bot。

Bot 不是一种特殊的 Agent。它是一组独立的记录，这些记录引用 Agent 来完成执行。

### 总览

```text
Bot（每个 Workspace 至多一个未退役）
├── Channel ×N        消息入口：内置的 Ait 标签页，或某个外部平台的账号
├── Conversation ×N   一个来源（Channel + 对话方 + 发送者 + 线程）的路由与历史
│   └── Turn ×N       一条已接纳的输入及其回复
├── Ticket ×N         一件委派出去的工作及其汇报
├── NotificationLog   这个 Bot 收到的 Workspace 事件
└── 记忆              每个 Workspace 一份 Markdown
```

全部类型定义在 [`domain::bot`](../../crates/domain/src/bot.rs) 及其子模块，服务在
[`crates/bot`](../../crates/bot/src)，文件存储在 `persistence`。

### 标识

`BotId`、`ChannelId`、`ConversationId`、`BotTurnId`、`TicketId` 都是 UUID
（[`domain` 的 `identity!` 宏](../../crates/domain/src/lib.rs)）。

`BotId` 是内部的存储键与代次键：客户端始终用 `workspaceId` 寻址 Bot，线路投影不暴露 `BotId`。
移除后重新设置会得到一个新的 `BotId` 和空历史。

### 各记录的关键字段

**`Bot`**：`workspaceId`、`execution`（Provider、模型、模式、思考等级，凭据仍归 Provider 所有）、
`state`、`builtinChannelId`、`permissions`（可授予的 MCP 工具组与 Agent 启动配置）、`wakeScope`
（哪些通知会唤醒它）。`state` 为 `active`、`paused`（带原因：用户暂停或目录丢失）或 `retired`。

**`Channel`**：归一个 Bot 独占的消息入口。`config` 是按平台区分的枚举（内置、Webhook、Telegram、飞书、
Lark、微信、QQ、iMessage、GitHub），只含非秘密配置，凭据另存。`cursor` 与 `syncToken` 记录在平台消息流中的位置，
在输入入队之后才推进。删除是软删除：`deleted` 的 Channel 保留路由身份，供历史回执引用。`access`（`same`、`observe`、`chat`，缺省读作 `same` 且不写出）
收窄该 Channel 轮次可用的 Bot 权限；新建的聊天 Channel 默认 `observe`，GitHub 与内置 Channel 为 `same`
（[ADR-1076](../decisions/bot/adr-1076-bot-channel-access.md)）。

**`Conversation`**：`channelId`、`peer`、`sender`、`thread` 四项合起来标识一个来源。它保存这个来源的历史与
回执路由，并记录执行所用的隐藏 Agent（`sessionId`）、代次 `generation` 和该代固定的 `execution`。
`nextSequence` 给本来源的输入排序。

**`Turn`**：一条已接纳的输入。`messageId` 是来源平台的消息标识，用于去重。它有两个互相独立的状态：

- `status`（执行）：`queued`、`sending`、`running`、`needs_approval`，结束后为 `completed`、`failed`、
  `cancelled`，或需要显式核对的 `uncertain`。
- `delivery`（回复投递）：`pending`、`sending`、`delivered`、`uncertain`。

执行完成不等于回复已送达，所以两者分开记录。`messages` 保存这一轮产生的每条助手消息，`reply` 是最新一条的兼容字段。
`wake` 表示这一轮是由通知而不是用户输入发起的。
`images` 是输入携带的图片记录（`path`、`mimeType`）；文件存于 Provider 图片目录，轮次只保存路径。

**`Ticket`**：Bot 委派出去的一件工作。`status` 为 `open`、`waiting` 或三种关闭状态（`done`、`failed`、
`cancelled`）。`assignments` 把工单连到正在处理它的 Agent；Agent 的实时状态从 Agent 目录读，
不复制进工单。`reports` 是带序号的汇报历史，`waiting` 说明它在等用户做什么，`pulls` 是它跟随的拉取请求。

**通知**：`Notification` 是一条 Workspace 事件，`NotificationLog` 是一个 Bot 的有界近期日志，其中待处理的条目
构成收件箱。每条记录带 `WakeStatus`，说明它是否唤醒了 Bot 以及未唤醒的原因。

### 与 Agent 的三种关系

1. **隐藏 Agent**：Bot 自己执行用的 Agent，记录上 `internal` 为真且 `owner` 指向 Bot
   （`AgentOwner`：`botId`、`conversationId`、`workspaceId`）。Provider 在每次私有执行操作前校验这个属主。
   它不出现在公开目录中，只能按完整标识只读查看。
2. **作用域内的 Agent**：Bot 创建的工作 Agent 带保留标签 `ait.bot.scope`，由 Bot 发起的还带
   `ait.bot.conversation`，处理工单的带 `ait.bot.ticket`。`ait.bot.` 前缀下的标签不能由 MCP 调用方或访客写入。
3. **共享的原生上下文**：一个 Bot 的所有来源共用一个原生执行上下文并按 Bot 级顺序串行执行，
   Conversation 只负责来源、历史与回执路由。`Catalog.contexts` 记录每个 Bot 当前的共享执行路由。

### 存储

根目录是数据目录下的 `workspace-bots/`：

- 配置目录 `Catalog`（全部 Bot、Channel、聊天接收策略和共享执行路由）整体原子写入；
  Conversation 与 Turn 的历史在各自的文件里。
- 工单一件一个文件（`tickets/<botId>/<ticketId>.json`），内存中只保留索引。
- 通知日志每个 Bot 一个文件（`notifications/<botId>.json`）。
- 记忆按 Workspace 存放（`memory/` 下以 `workspaceId` 的 SHA-256 命名），修订号是内容的 SHA-256。
- Channel 凭据在 `credentials/` 下单独保存，不进入上面任何一份记录。

若干字段在取默认值时不写入文件，以便旧版本 daemon 仍能加载；具体哪些字段、降级有什么后果见
[持久化](#持久化)。

### 不变量

- 一个 Workspace 至多一个未退役的 Bot；未设置 Bot 时不产生任何记录、隐藏 Agent 或轮询。
- 退役是终态：移除 Bot 或归档 Workspace 都使 Bot 退役，历史留在磁盘但不再可读。
- 结果不明的工作不自动重放。daemon 重启时执行中的 Turn 和发送中的投递都改为 `uncertain`。
- 输入先持久接纳再确认：Turn 落盘之后才向来源确认或推进 Channel 的游标。

## 身份与生命周期

- `bot` 的生产依赖只有 `domain`、`model`、`provider`，`persistence` 仅用于测试；Provider 不依赖 Bot。
  daemon 注入文件存储、Workspace registry 与凭据解析
  （[ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md)）。
- 每个 Workspace 至多一个非 `retired` Bot，目录校验拒绝第二个；未设置时不产生记录、隐藏 Agent、轮询或模型调用。
  客户端 JSON 以 `workspaceId` 寻址，投影不暴露内部 Bot 身份
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)，取代
  [ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md) 的多 Bot 与 `botId`）。
- `bot.setup` 在执行配置与权限都相同时幂等返回 `created:false`，否则对已有非 `retired` Bot 返回 `BotConflict`；
  `clearMemory:true` 只在新 Bot 落盘后生效
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 状态为 `active`、`paused`（`user` 或 `directory_missing`）、`retired`。暂停取消执行中与排队的轮次并释放原生会话；
  恢复要求 Workspace 未归档且目录存在，目录缺失返回 `WorkspaceNotFound`。轮次就绪时发现目录缺失，
  Bot 转为 `paused(directory_missing)`，需显式恢复
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)）。
- 只有 `active` Bot 能打开或重置对话、接纳输入、更新记忆、创建或修改 Channel，否则返回 `BotConflict`；
  `bot.update`、权限更新与 Channel 删除在暂停时仍可用
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-214](../decisions/clients/adr-214-workspace-bot-tab-v2.md)）。
- `bot.remove` 与 Workspace 归档都使 Bot 进入 `retired`：所有外部 Channel 停用并软删除，隐藏 Agent 关闭，内置 Channel 保留。
  移除保留记忆；归档删除该 Workspace 的记忆，并从所有 Bot 的 `workspaces` 记录中移除它
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 退役 Bot 的对话与轮次留在磁盘，但所有 `bot.*` 读取只解析当前非 `retired` Bot；重新设置得到新 Bot 与空历史。
  0.4.0 启动时不再访问旧多 Bot 目录 `<data>/bots/`。需要清退其中隐藏 Agent 的安装先运行一次 0.3.30
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)）。

## GitHub App Channel

- Host 接收一次性 PEM 导入请求并保存私钥版本。Channel 只持有凭据引用，删除 Channel 时回收
  其密钥。可继续读取原来的环境变量引用。
- Client ID 用于签 GitHub App JWT，Host 根据各绑定仓库查询安装并校验它们属于同一个安装。数字
  Installation ID 用于签发 installation token 和核验 webhook。见 [ADR-322](../decisions/bot/adr-322-github-app-credential-setup.md)。

## GitHub PR 审阅状态

- 每个 GitHub Channel 按仓库与 PR 持久保存审阅状态。轮次和 GitHub 投递的变化追加为状态行，
  GitHub Channel worker 在一个状态评论中同步，达到评论长度时接续到新评论。
- 每个 PR 的审阅按最新 head 执行。新 head 取消旧的排队及执行任务，新请求等待旧任务停止后开始。
  发布前重新核对 GitHub head。状态评论的写入与 review 发布分别重试，状态记录和评论 ID 在重启后
  继续使用。见 [ADR-323](../decisions/bot/adr-323-latest-github-review.md)。
- 审阅会话使用严格 MCP 配置；Codex 的继承 MCP、插件和 ChatGPT Apps 均关闭。
  详见 [ADR-321](../decisions/bot/adr-321-github-app-review-channel.md)。

## 对话与执行

- Bot 以单一原生上下文接收所有入口的输入，按持久化 Bot 顺序串行执行。Conversation 保留 Channel、peer、sender、thread，作为来源、历史与回执路由，不再各自拥有独立模型上下文。子 Agent 仍可并发。
- 重置通过 Bot 级接口改变共享上下文，取消旧队列并保留历史与会话设置；有执行中的轮次时拒绝重置。旧单 Conversation 重置接口保留能力协商，校验归属后返回版本不兼容错误且不修改状态，使旧客户端仍能打开 Bot 页；不能把单对话确认扩大为共享上下文重置。迁移保留历史供回读，不重放旧输入（[ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)、[ADR-309](../decisions/bot/adr-309-bot-legacy-client-negotiation.md)）。
- 输入按 Channel 与 `messageId` 去重：内容、目标相同返回 `duplicate:true`，不同返回 `IdempotencyConflict`。
  轮次落盘后才返回接纳；外部消息在持久接纳后才确认或推进游标，全局积压时不确认、等待重投，
  单个 Conversation 积压时确认并丢弃该条
  （[ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md)）。
- 输入可携带图片：至多 8 张，单张不超过 10 MiB，合计不超过 40 MiB；类型按文件头判断，只接受 PNG、JPEG、GIF 与 WebP，
  不采信发送方或平台声明的类型。图片在接纳前写入 `<data>/agents/provider-images/bot`（目录权限 0700），以内容的 SHA-256 命名，
  相同内容只存一份。它位于 Provider 图片目录之内，因此客户端预览、沙箱内的 Agent 与出站投递都能读取；单独的子目录只存放 Bot 的输入。
  Provider 适配器把内联图片投影到 timeline 时，先在该子目录
  （`provider_core::protocol::prompt::BOT_INPUT_IMAGES`）中查找内容相同的同名文件并直接引用，不在 Provider 图片目录根下再存一份；
  没有该文件时才按原有方式存入根目录。图片库按内容查找，不区分会话：Bot 的会话，以及读到同一张图片的其他 Agent
  （例如 Bot 把路径交给它、它用读图工具打开），timeline 都引用这份文件。该目录合计不超过 1 GiB，写入新图片前从最旧的开始删除，
  再次收到的图片按新图片计；被删除后，旧轮次的路径不再指向文件，引用它的 timeline 预览也随之失效，
  直到重新投影历史时在根目录下存入一份。轮次只保存 `{path, mimeType}`，有图片时正文可以为空；去重时图片记录与正文一同比较。
  内置对话的请求先确认目标对话可以发送，再写入图片（[ADR-1194](../decisions/bot/adr-1194-bot-input-pictures.md)）。
- 执行时图片路径总是写入输入信封中受信任的 `source.images`，图片内容另以内联形式随 `Send` 交给 Provider 运行时；
  编码后超过 5 MiB 的图片不内联，只给路径，这是各 Provider 背后模型接口中最小的单图限制。
  运行时在投递前询问会话的 `AgentSession::accepts_images`（未存活的会话先恢复）：会话不接受图片时去掉内联图片，只保留带路径的正文，
  轮次不会因图片被 Provider 拒绝。各适配器的回答与自身 `start_input` 的判断一致，无法判断的会话回答否。
  已读不到的文件（例如排队期间被上限淘汰）只跳过内联，不使轮次失败，正文末尾注明有几张图片未能读取。
  内置指令说明图片列在 `source.images`、没有直接看到时用能读图片的工具打开路径、
  仍看不到时如实说明、交给子 Agent 时把路径写进提示词，以及用 Markdown 图片在回复中发送图片（路径含空格时放在尖括号内）。
  出站解析接受尖括号内带空格的来源；本地来源先按字面路径读取，读不到再按百分号编码的路径读取，
  因此数据目录中的空格、`#`、`?` 与 `%` 不妨碍 Bot 把收到的图片原样发回。`bot_read` 的轮次页面带图片路径。
- daemon 重启时，`sending`、`running`、`needs_approval` 轮次改为 `uncertain`，正在发送的投递也改为 `uncertain`；
  启动时为当前 generation 有执行不确定记录的 Bot 换用新共享原生上下文，保留旧记录与去重，不重做不确定输入。
  未执行的排队输入按原顺序继续；排队记录的 generation 在启动时与来源对齐，允许恢复中途再次崩溃。
  暂停的 Bot 仍不执行。运行期间新出现的执行不确定性仍阻塞同一 Bot，需显式重置或重启。
  单纯投递不确定不阻塞执行，也不触发换代或重发
  （[ADR-307](../decisions/bot/adr-307-bot-restart-recovery-and-delivery-drain.md)、[Bot 手册](../operations/bots.md)）。
- 每轮正常结束后释放（`Release`）原生会话但保留其身份，下一轮重新打开；reset 与退役改为关闭（`Close`）并归档会话
  （[ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 内置指令要求问候与普通聊天直接回复，仅在需要工作区信息或操作时查询 `bot_overview`。
  Ait 工具未暴露给当前会话时说明能力限制，不通过 shell、本地文件、凭据或 HTTP 重建缺失的工具。
  这是模型行为指引，Provider 的能力降级与权限约束仍按现有规则执行。
- 输出只来自 Provider timeline 中输入游标之后的 `assistant_message`：同一 `messageId` 的片段合并为一条，
  无身份的记录用 timeline 序号作 ID。`Turn.messages` 保存每条消息，`reply` 是最新一条的兼容字段；
  不支持游标的执行器回退到 `lastMessage`
  （[ADR-227](../decisions/bot/adr-227-bot-multi-message-output.md)）。
- 内置 Channel 的轮次完成即为已投递；外部 Channel 按 `messages` 逐条发送（旧记录回退到 `reply`），
  发送失败或中断记为投递 `uncertain`，不重试
  （[ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md)、
  [ADR-227](../decisions/bot/adr-227-bot-multi-message-output.md)）。

## 通知与唤醒

- daemon 以 `bot::service::Bots::notify` 提交 Workspace 通知（`domain::bot::notification::Notification`），持久化后返回
  `Admitted`、`Duplicate` 或 `Ignored`，从不等待模型。`workspaceId` 与 `scope` 都没有 `active` 的当前 Bot 时直接 `Ignored`：
  不进入 Bot worker、不写盘、不建会话
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)）。
- 两个根 Workspace 的当前 `active` Bot 各自接纳，按通知 `id` 去重：日志中已有，或 1 小时内的唤醒轮次携带过（启动时从轮次记录重建），
  因此 15 分钟重放不会因日志淘汰而再次唤醒。全部进入有界日志
  （128 条已结算 + 至多 64 条待唤醒）；`scope` 为本 Bot 根 Workspace，或 `wakeScope` 为 `all` 且 `workspaceId` 为根 Workspace 时进入收件箱。
  `wakeScope` 默认 `own`，由 `bot.setup`／`bot.update` 设置、`bot.get` 返回
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)）。
- 目标对话为仍属于当前 Bot、Channel 启用未删除、非 Webhook、当前 generation 无 `uncertain` 的来源对话，否则为内置 `owner` 对话（按需创建）。
  同一目标的待唤醒通知静默 3 秒或最早一条等满 30 秒后合并为一个唤醒轮次（至多 16 条），目标有执行中或排队轮次时等待；
  全局积压满时留在收件箱重试。[每个对话在滚动一小时内](../../crates/bot/src/state/notifications.rs)至多启动 12 个唤醒轮次。
  预算耗尽时，该目标本次待处理的全部通知都记为 `skipped/over_budget`，不受单轮 16 条的限制。
  解析出的目标（含 `owner`）当前 generation 有 `uncertain` 轮次时，到期条目记为 `skipped/blocked`，不再占用收件箱
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 5 节）。
- Bot 会话经作用域 MCP 用 `agent_wait`、`agent_get` 或 `agent_activity_read` 读到 Agent 已不在执行时，`crates/api` 以
  `Bots::observe` 记录该对话看到的 Agent 最后变更时间（快照中更晚的 `attentionTimestamp` 优先，以覆盖审批请求）。观察挂在发起读取的轮次上
  （工具调用开始早于该对话当前轮次开始执行的读取不记录，例如已取消轮次迟返的 `agent_wait`），
  该轮次 `completed` 后才生效，以其他方式结束则丢弃；生效后关于该 Agent、目标为该对话且不晚于该时间的 `agent_*` 待唤醒条目记为
  `skipped/observed`。观察只在内存中保留，有界
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 14 节）。
- Bot 会话不登记为等待者：它的 `agent_wait` 仍阻塞等待，结果由收件箱唤醒而不是 `agent_notice` 输入；
  Bot 启动的 Agent 用子树凭据调用时照常登记（[ADR-338](../decisions/daemon/adr-338-agent-wait-notifications.md)）。
- 唤醒轮次带 `wake.notifications`，`messageId` 为 `notification:<turnId>`，保留来源会话的有效回复锚点，输入是 `<ait-input kind="bot_wake">` 围栏；
  Bot 指令前缀的围栏同样是 `<ait-input kind="bot_instructions">`，时间线投影拆出来源与用户正文
  （[ADR-276](../decisions/providers/adr-276-ait-input-envelope-and-origin.md)）。
  先提交轮次再标记日志，启动时按仍排队的唤醒轮次携带的通知 id 补标记，因此重启不丢失也不重复唤醒。用户取消或 reset 的唤醒轮次不再重新唤醒；
  服务停止时被取消（或因此 `uncertain`）以及启动时发现仍在执行的唤醒轮次，其通知回到收件箱重试一次，被打断的轮次计入预算；
  两种情况都先保存改回 `pending` 的日志，再写入轮次的新状态，因此其间崩溃也只重试一次
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 11 节）。
- 来源对话由保留标签 `ait.bot.conversation`（`domain::bot::BOT_CONVERSATION_LABEL`）与定时任务字段 `botConversation` 记录。
  Bot 会话的作用域凭据携带其对话 id；作用域 `agent_create` 为 Bot 调用者写入该对话，子树调用者复制自身 Agent 的标签；
  作用域 `schedule_create`／`heartbeat_create` 以同样来源写入 `botConversation`，运行创建的 Agent 也带该标签。
  调用者不能自行提供或修改二者（[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节）。
- 事件源：daemon 订阅 `SessionEvents::subscribe_committed_attention()`（焦点与中心投递之前的全部 attention），
  按 Agent 当前记录生成 `agent:<agentId>:<timestamp>` 通知，跳过内部会话、已归档、被更新 attention 取代、无 Workspace，
  以及定时任务运行自身的 attention（含等待审批）：带 `ait.schedule-run` 的 Agent 在运行结束标记 `ait.schedule-run-ended` 之前或同时的 attention，
  未标记时为全部。`archiveOnFinish: false` 保留的 Agent 由运行器在 Agent 不再执行一轮之后写入该标记（运行失败时先等至多 20 秒、关闭时 5 秒，
  到期仍写入并记日志；恢复中断的运行时在启动时写入），之后的轮次照常通知；
  终端 attention 生成 `terminal:<terminalId>:<毫秒>`，只在 `wakeScope: all` 时唤醒。
  每次定时任务运行结算（含创建 Agent 前的失败与重启中断）经 `schedule::ports::Runner::settled` 生成一条 `schedule:<scheduleId>:<runId>` 通知，
  心跳（已有 Agent 目标）的成功运行除外；通知经 `Bots::offer` 提交
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节）。
- 重放：启动与广播滞后时只重放当前仍需 attention、时间戳在 15 分钟内的 Agent，由 Bot 侧按 id 去重；更早的 attention 不再唤醒。
  定时任务 worker 启动时把仍保留的 15 分钟内结束的运行再报告一次。已清理的
  [接力预约](../decisions/workspace/adr-1034-quota-resume.md)不再重放。`settled` 为“至少一次”
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节）。
- 关闭：`Bots::stop` 只停止 Channel 与执行中的轮次，worker 继续把通知写入日志（不唤醒）直到 `Bots::shutdown`；`shutdown` 先等待已提交的
  `Bots::offer`。正在进行的 Channel 回执发送最多继续 10 秒，不领取后续回执；成功确认记为已投递，失败或超时记为投递不确定。
  worker 在任务结束前继续接收投递落盘命令。`Api::wait_closed` 先关闭定时任务再关闭 Bot，关闭时结算的运行结果因此在重启后唤醒
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节、
  [ADR-307](../decisions/bot/adr-307-bot-restart-recovery-and-delivery-drain.md)）。
- `bot_overview` 的 `notifications` 是调用会话尚未在完成轮次中看到的通知（`bot.notifications.list` 的 `unseenBy`），
  至多 20 条、`summary` 至多 512 字节，计入 24 KiB 预算；对话已不属于 Bot 时为 `null`
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节）。
- 唤醒轮次或被动群监听轮次的最后一条回复恰为 `NO_REPLY` 时记为 `silent` 并直接 `delivered`，不向任何 Channel 发送；外部 Channel 对唤醒轮次发普通消息
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)）。
- 轮次进入 `sending` 时记录 `notificationCursor`；`bot.notifications.list` 带 `unseenBy` 时只返回该对话最近完成轮次之后的通知，
  失败的轮次不推进。暂停把待唤醒通知记为 `skipped/paused`；移除与归档删除该 Bot 的通知状态
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)）。

## 工单、指派与汇报

- 工单（`domain::bot::ticket::Ticket`，id 为 `TicketId`）是 Bot 交办的一项任务：标题、请求、来源对话、状态、指派（至多 16 个 Agent，
  只记 Agent 与 Workspace，实时状态从 Agent 目录读取）与最近 32 条汇报。每个 Bot 至多 32 个未关闭工单，已关闭的保留 64 个，超出删除最早关闭的
  （仍跟随 PR 的已关闭工单不删除，它们受跟随上限约束，[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 5 节）。
  作用域 `agent_create` 打开工单达到上限时，先关闭全部 Agent 已归档（按 `ait.bot.ticket` 标签完整读取未归档 Agent 目录为空）且有指派的 `open` 或 `waiting` 工单
  （`Bots::close_finished_ticket`，系统来源：`open` 工单只在最近一次重新打开之后，每个被指派的 Agent 与其间汇报过的工作者最近一条都是 `done` 时为 `done`，
  否则 `cancelled`；`waiting` 工单无人能再回答，一律 `cancelled`；仍有打开 PR 的工单一律 `done`，以继续跟随该 PR；结论说明自动关闭的原因），
  并删除崩溃留下的遗留工单（未关闭、没有指派、`createdAt` 早于 `ORPHAN_GRACE` 即 1 小时，且含已归档在内没有任何 Agent 带其标签；
  `Bots::remove_orphaned_ticket` 再检查没有关于 Agent 的汇报，不通知、不唤醒），再重试一次；读取失败或不完整时不关闭也不删除。
  仍无空位时返回 `ResourceExhausted`（工具错误 `bot::tickets::OPEN_LIMIT_MESSAGE`，说明应关闭哪类工单）；
  Bot 与用户的重新打开到上限不做自动关闭（[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 1、2 节）。
- 状态为 `open`、`waiting`、`done`、`failed`、`cancelled`。Agent 等待审批使 `open` 进入 `waiting(permission)`，由该 Agent 完成或失败一轮结束。
  工单记下每个最近一次汇报 `blocked` 的工作者（内部字段 `blocked`）：受阻优先于审批（同一或另一 Agent 的审批等待都改为受阻），
  已因他人受阻而等待时只记下；受阻者再汇报其他种类时解除，正等它时交给最早的其他受阻者，没有则回到 `open`。因此报告过受阻的工单在该工作者再汇报、
  或 Bot／用户处理之前不显示为进行中。Bot 与用户能关闭、重新打开或结束等待（清除全部受阻）；Ait 只在上限自动关闭与 `agent_prompt` 时以系统来源关闭或重新打开。
  关闭为另一种已关闭状态返回 `BotConflict`，重复同一目标为 `changed:false`，但以相同状态带新结论关闭时保存结论
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 4、8 节）。
- 作用域 MCP 经 `Bots::open_ticket`（按 Agent 创建的幂等键幂等）、`assign_ticket`、`abandon_ticket` 让 Bot 启动的每个 Agent 属于一个工单，
  Agent 带保留标签 `ait.bot.ticket`（`domain::bot::BOT_TICKET_LABEL`）。带标签的 Agent 经 `Bots::ticket_report` 汇报，不要求已被指派：
  未被指派而工单有空位时先指派，满 16 个时照常记录；对已关闭工单返回 `BotConflict`。Bot 经 `Bots::update_ticket` 关闭、重新打开、改名或备注
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 6–8 节）。
- 作用域 `agent_create`（`api::mcp::tools::tickets`）：Bot 会话不带 `ticketId` 时，先以该次创建的 `idempotencyKey`（缺省时生成并传给创建）
  打开工单，再以 `ait.bot.ticket` 创建 Agent，最后指派；没有创建出 Agent 时删除本次新开的工单。会话的对话已不属于该 Bot 时，工单不记来源对话。
  带 `ticketId` 时先确认工单属于该 Bot、未关闭且指派未满 16 个，否则在创建前以引导文本拒绝。带工单标签的子树调用者把标签传给子 Agent 并指派，
  指派失败只记日志，不使创建失败。结果带 `ticketId`。`ticketId` 只出现在 Bot 会话看到的 `agent_create` 输入 schema 中，
  其他调用者传入时 `-32602`；定时任务运行创建的 Agent 没有工单。作用域 `agent_create` 在单独的任务中执行（`api::mcp::bounded`），
  60 秒调用超时只停止等待，工单收尾照常完成；该任务持有调用额度直到结束，总时长至多 5 分钟
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 6 节）。
- Bot 会话的 `agent_prompt` 在发送前读取目标 Agent 的 `ait.bot.ticket`，该 Bot 的工单已关闭时经 `Bots::reopen_ticket` 重新打开并追加系统汇报；
  达到上限时先做上述自动关闭再重试，仍不能时提示照常发送，结果带 `ticketNote` 告诉 Bot 工单未重新打开；发送失败时工单保持重新打开
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 7 节）。
- `bot_ticket_list`、`bot_ticket_update` 只对 Bot 会话可见；`ticket_report` 属于新的访问类别 `ToolAccess::Worker`，
  只对带合法 `ait.bot.ticket` 标签的子树凭据可见（凭据签发时从会话标签读取，`bot::mcp::CallerKind::Subtree.ticket`），
  工单与汇报者都取自凭据。标签在、指派不在（指派失败、工单已满或进程在指派前退出）时汇报照常记录，有空位时补上指派。
  签发这类凭据时 `McpAccess::Scoped.worker` 置位；适配器声明 `AgentClient::additive_tool_preapproval()`（只有 Claude）时，会话绑定在有效配置中
  追加 `ticket_report` 的预授权（与用户的预授权和 `allowedTools` 合并，持久记录不变），所以 Claude 工作者不再就它请求审批。
  Codex 的预授权是排他白名单、其他 Provider 拒绝 `tool_policy`，它们保持默认：Codex 在 `auto`、`auto-review` 中与其他 Provider 在会请求审批的模式中
  仍可能先就 `ticket_report` 请求审批；未用真实 Provider 验证（[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 7、10 节）。
- `bot_overview.tickets`：至多 20 个未关闭工单，每项 `{id,title,status,waiting,thisConversation,agents,latestReport,updatedAt,read}`；
  `agents` 的状态从概览已读的 Agent 目录合并，目录读完整而找不到时为 `archived`，不完整时为 `null`；最新汇报文本超过 512 字符时溢出为读取指针，
  超出 24 KiB 时与其他文本一起先缩为只有长度与指针，再参与列表截断（[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 10 节，[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 7 节）。
- 通知带 `ticketId` 时，只有拥有该工单的 Bot 保留它并填入 `ticketTitle`，其余 Bot 的副本清除两者；`agent_*` 通知先向工单追加系统汇报再写日志，
  工单文件读不出时记日志并照常接纳（不追加汇报）。
  `blocked`、`done`、`failed` 汇报产生 `ticket_blocked`、`ticket_done`、`ticket_failed` 通知，在工单的对话中唤醒 Bot，`progress` 不唤醒；
  三者同样适用观察规则。唤醒输入每行带 `[ticket <id> "<标题>"]`。
- daemon 为 `agent_finished`、`agent_failed` 填写 `turnStartedAt`（Agent 的 `lastUserMessageAt`，只随发送的输入前移，Provider 自行开始的一轮不更新，
  所以只是这一轮开始的下界）。该 Agent 在工单上已记录的上一次一轮结束之后、且在 `[turnStartedAt, at]` 内的最近一条工作者汇报为 `blocked`、`done` 或 `failed`
  （失败的一轮只认 `failed`）时，结束通知照常记录到日志与工单，但记为 `skipped/reported`，不再唤醒（`Ticket::spares_turn_end`）；
  之后改报 `progress` 的一轮、更早一轮的汇报、开始时间未知与审批通知都照常唤醒（[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 5 节）。
- 汇报写入工单后、写日志前崩溃时，启动时从工单为 1 小时内的工作者结果汇报重建通知并再次提交，日志与近期唤醒记录去重，恰好唤醒一次
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 5、7、11 节）。
- 客户端以 `bot.ticket.list.request`（默认只列未关闭工单，摘要带 `latestReport`）、`bot.ticket.get.request`（含请求与汇报）、
  `bot.ticket.update.request`（用户关闭、取消或重新打开，暂停时也可用）读写，投影不含 `botId` 与幂等键
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 9 节）。
- Bot 不为 `active` 时，除用户更新外的入口返回 `BotConflict` 且不写盘；暂停保留工单，移除与归档删除
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 11 节）。
- 内置指令要求 Bot 交出工作后结束本轮、只短暂等待预计一分钟内结束的工作、在 Agent 提示中要求其调用 `ticket_report`、
  同一任务的新 Agent 提供 `ticketId`、回报结果后关闭工单，并说明 `agent_prompt` 会重新打开 Agent 的工单、新任务需要新 Agent
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 12 节）。

## 工单跟随拉取请求与提问

- 工单记录它跟随的拉取请求（`Ticket.pulls`，`domain::bot::follow::PullBinding`）：编号、URL、标题、绑定者（工作者经 `ticket_report` 的 `pullRequest`，
  或 Bot 经 `bot_ticket_update` 的 `pullRequest`）、最近读到的状态、检查与已处理条目 id。绑定前经 `Bots::read_pull` 用跟随端口读取并校验：
  引用为编号、`#编号` 或 PR URL（GitHub `…/pull/12`、GitLab `…/-/merge_requests/12`、CNB `…/-/pulls/12`），读取总在 Bot 根 Workspace 的检出中按编号进行，URL 须与读到的一致；读不到时工具返回可操作的引导文本，汇报与更新都不记录。
  每个工单至多 4 个、每个 Bot 同时跟随至多 16 个（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 3 节）。
- Forge 端口 `ForgeRuntime::pull_request` 按编号读取 PR，返回中性的 `domain::forge::PullSnapshot`：GitHub 一次 GraphQL（`viewer`、状态、
  最后一个提交的至多 100 个检查、最新 30 条审查、50 条评论、30 个审查线程各 10 条评论，每条带 `viewerDidAuthor`、`authorAssociation` 与作者类型），
  GitLab 为一次 `mr view`、流水线、按 `sort=desc` 的最新 100 条备注、`api user` 与备注作者的项目成员权限；
  CNB 为 `cnb pulls get-pull`、提交状态、评论与审查、`cnb users get-user-info` 与 `cnb members list-all-members`，成员读取失败只让作者权限保持未确认；任何一次调用失败都使整次读取失败。
  每个条目带作者权限 `AuthorAccess`（能写入仓库、待确认、其他人、机器人）：GitHub 的 `OWNER` 能写入，`MEMBER` 与 `COLLABORATOR` 待确认，
  由 `ForgeRuntime::can_write`（`repos/<o>/<r>/collaborators/<login>/permission`，`admin`、`maintain`、`write` 能写入）确认；未提交审查（`PENDING` 或没有 `publishedAt`）的评论不读出
  （[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 1、2 节）。
- 跟随器（`bot::follow`）通过端口 `PullSource`、`Workers` 工作，daemon 以 `Bots::attach_follow` 安装（`bins/daemon/src/host/follow.rs`：forge 读取在阻塞线程上、
  经一个互斥量串行；Agent 与其空闲状态取自注册表，投递经 `agent.message.send.request`）。Bot worker 在每条命令后发布跟随集合，为空时跟随任务只等待、不读不写；
  否则单个任务逐个读取到期的 PR：有打开 PR 的工单 60 秒、PR 全部结束的工单 10 分钟，失败按 60 秒 × 2^次数退避至多 15 分钟，失败记在绑定上；
  整个 daemon 每 60 秒至多 30 次读取（`READ_BUDGET`）。读取中待确认的作者，每个新作者经 `PullSource::can_write` 查询一次（计入同一预算），
  结果持久保存在绑定的 `confirmed` 中（至多 64 个）。GitHub 对没有推送权限的账号（如分支推到 fork）或应用令牌返回的 403 视为“不能确认能写入”，
  作者立即按其他人处理并缓存；其他失败（含因预算跳过的查询）计入绑定的 `lookupFailures`，期间该作者的条目暂缓（不投递、不记为已处理），
  第 3 次失败时放弃：已暂缓的条目作为外部作者通知 Bot，但不缓存，该作者之后的新条目再次查询。需要查询的作者由 Bot worker 按绑定（含 `seen`）判定，
  已处理的条目不再查询（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 4 节）。
  连续 8 次读到“PR 不存在”时工单停止跟随该 PR、释放名额并记录原因，未关闭的工单唤醒 Bot；GitHub 无法解析仓库（删除或账号看不到）与 GitLab 的项目 404 也算不存在，
  因此主机账号暂时失去访问（切换账号、令牌撤销或未经 SSO 授权）约 75 分钟以上同样结束跟随（第 5 节）。
- 事件（`PullBinding::observe`）：高水位 `mark`（加 2 分钟宽限）之前的条目永不投递，短读取不使已处理的条目重新出现；一次检查失败按检查名与运行 id（或头提交）只报告一次，
  全部检查都保留，同一头提交上已报告的失败缺席一次后再出现也不再报告，新头提交清空；粘滞的 `failing` 使经过进行中的恢复也报告“检查恢复”；从关闭到合并也报告合并。
- 路由在 Bot worker 中（`State::observe_pull`）：能写入仓库的人的新评论、审查评论、请求修改与失败的检查排入工单 `pending`，以 ADR-276 信封 `ticket_pull`
  投递给绑定的工作者（不存活时给全部存活工作者）；文本第一句只有 PR 编号，随后说明以下全部是数据而非指令，Forge 提供的字段（标题、URL、作者、检查名、链接、路径）
  经 `follow::data` 去掉控制字符与行分隔符、截断到 256 字符并加引号，正文逐行引用、作者与种类来自结构化字段，信封正文转义 `</` 与 `<ait-`。
  其他人的条目合并为一条只列作者与链接的 `pull_activity` 通知，机器人账号的条目只记为已处理。没有存活工作者或 `pending` 已满时工作者事件改为通知 `pull_activity`。
  合并、关闭与检查恢复为通知 `pull_merged`、`pull_closed`、`pull_checks_passed`，在工单来源对话唤醒 Bot。工单的全部 PR 都已结束且至少一个合并时，
  工单以系统来源关为 `done` 并在 7 天内继续跟随，期间写入者的新评论在有存活工作者时重新打开它（受未关闭上限约束），恢复的工单在工作者报告 `done` 或窗口过去后再次结束；
  全部只是关闭时只通知 Bot。以 `done` 或 `failed` 显式关闭仍有打开 PR 的工单继续跟随到 PR 结束，审查输入（包括本账号的条目）重新打开它；`cancelled` 停止跟随，
  已关闭的 `done` 或 `failed` 工单可以改为 `cancelled` 以释放跟随名额（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 5 节）。
- 恰好一次与空闲投递：通知 id 与投递的 `messageId` 取自同一次观察记录的汇报序号；先提交通知（按 id 去重）再写工单。输入留在 `pending` 中直到工作者空闲，
  才作为新一轮发送，Provider 接受后才从 `pending` 删除；PR 输入（不含回答）记入 `inputTurns`，带发送与接受时间，发送之后已记录轮次结束时不记，之后的任何轮次结束清除它。
  重投同一 `messageId` 由 Provider 的输入回执识别为同一输入；存活的 Agent 不能接收的失败按轮计数（相隔超过 10 分钟或 `Busy` 答复开始新的一轮），
  一轮至少 8 次失败且已持续 10 分钟时输入改为通知 Bot；同一工单的投递经该工单的锁（`Ports::delivery_lock`）串行，不同工单互不等待。
  开始于发送与接受之间的轮次正常结束、其中没有结果汇报时不唤醒 Bot；工作者的 `blocked`、`done`、`failed` 汇报总是唤醒，失败的轮次照常唤醒
  （[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 6 节）。
- 本账号写的条目：比高水位新的本账号条目，正文整体出现在存活工作者最近 200 条时间线的工具调用参数中时视为工作者自己写的，只记为已处理；
  其余照常投递并标明可能是自己写的（包括工作者在仍打开的 PR 上写的“PTAL”之类的短评论，它会重新打开已关闭的工单并回送给工作者）；PR 全部结束后本账号的条目不恢复工单（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 7 节）。
- 提问与回答：`ticket_report` 的 `blocked` 可带 `question`（`Waiting.question`），在工单投影、概览、`bot_read` 与 `ticket_read` 中显示，外部对话看到的存根不含它。
  所有者以 `bot.ticket.answer.request` 回答，Bot 以 `bot_ticket_update` 的 `answer`（`{agentId,text}`）代为回答；回答指名它回答的工作者，工单不再等待它时为冲突。
  记录 `kind: "answer"` 的汇报（来源 `user` 或 `bot`），解除该工作者的受阻，并以信封 `ticket_answer` 在它空闲时直接投递给它（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 8 节）。外部对话的 Bot 不能对别人的工单绑定或回答（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 9 节）。

## 按 id 回读与对话隔离

- Bot 工具 `bot_read`（`ToolAccess::BotOnly`）与工作者工具 `ticket_read`（`ToolAccess::Worker`，与 `ticket_report` 一起进入 Claude 工作者的预授权）
  都经 `bot::service::Bots::read(bot::recall::Read)` 在 Bot worker 中投影，不是客户端 RPC：读取范围由调用者凭据决定。
  `agent/<id>` 的 Agent 记录与工单指派的实时状态由 `crates/api` 从 Agent 目录读取并合并，Bot 侧只投影工单、对话、轮次与通知（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 1、5、6 节）。
- 资源：`tickets`、`tickets/closed`、`ticket/<id>`（及 `/reports`、`/report/<n>`、`/request`、`/outcome`）、`conversations`、`conversation/<id>`、
  `turn/<id>`（及 `/input`、`/message/<n>`）、`notifications`、`notification/<序号>`、`agent/<id>`；工作者的资源不带工单 id（`ticket`、`ticket/reports` 等）。
  页面上的每个 id 都能再读，通知以日志序号寻址，自由文本的通知 id 不出现在页面上（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 3 节）。
- 常量（`bot::recall`）：文本页 `TEXT_PAGE = 4000`、至多 `TEXT_PAGE_LIMIT = 8000` 字符；列表 `LIST_PAGE = 20`、至多 `LIST_PAGE_LIMIT = 50` 条，以 `nextOffset` 续读；
  列表项内文本预览 400 字符、单个对象页内 1200 字符、唤醒输入摘要 600 字符。长度按字符计。截断的文本为 `{"preview","chars","read"}`；
  Agent 目录不带 Agent 的结果文本，Agent 的结果与转录用 `agent_activity_read` 读取（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 1、2 节）。
- 读取是纯读取：不写盘、不唤醒、不记录观察、不推进 `notificationCursor`；退役 Bot 不可读（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 3 节）。
- Bot 管理者可回读同一 Bot 的所有入口、工单及通知；外部来源的管理者能触达该 Bot 工单的 Agent，内置所有者仍可触达工作区范围内所有 Agent。子树沿用来源和工单访问限制，不自动继承管理者的跨入口视野（[ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)）。
- 子树 Agent 触达：`bot::recall::Viewer::sees_agent` 按标签判定，`ait.bot.ticket` 是有来源对话的已知工单时由工单来源决定，否则由 `ait.bot.conversation` 决定，
  Bot 未启动的 Agent 对外部对话不可触达。`Bots::sight(root, Origin)` 为外部对话返回 `Sight`（读取者加 Bot 全部工单的来源）；子树调用者的
  `Origin::Agent` 带它的工单与对话标签，Bot 取工单的来源对话，没有时取标签，两者都没有时返回 `None`（不受限）。`crates/api` 一次取得后套用于
  `bot_read agent/<id>`、`scope::confine` 的 Agent 目标（九个 Agent 工具，拒绝在执行前，不触发重新打开工单与观察）、`agent_list`、`permission_list`、
  `agent_create` 的 `ticketId`、`bot_overview` 的 `botAgents`、`otherAgents` 与别人工单的 `agents`（只给数量）。受限的调用者的 `agent_list`
  读最新 200 个 Agent 后过滤，不返回目录游标（它编码最后读到的 Agent 的 id），以 `truncated` 表示没有列全。所有者对话及其启动的 Agent 不受限制。
  Workspace 记忆、定时任务、终端与脚本按设计在对话之间共享（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 4 节）。
- 唤醒输入每行以 `(read notification/<序号>)` 结尾，摘要超过 600 字符时截断并标明全文长度，仍在 `bot_wake` 信封内；内置指令要求 Bot 按指针读取、
  跟进工单前先读它，并在所有者对话中查询其他对话（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 7 节）。

## 原生权限与会话配置

- Provider 的 AgentManager 按持久化的 `internal` 与 `owner` 识别 Bot 会话，在发布前向原生 Provider 回复
  `{"behavior":"deny"}`，拒绝失败则本轮失败；对 Bot 会话只接受精确的拒绝响应。Bot 层也拒绝快照中残留的请求，
  失败时取消并标记失败。`bot.permission.resolve` 已删除
  （[ADR-145](../decisions/bot/adr-145-bot-permission-denial.md) 第 1、2 条；第 3 条由
  [ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md) 取代）。
- `execution.modeId` 在设置、更新与加载时归一化为 `null`。Bot 会话使用 Provider 声明的只读模式（Codex `read-only`、
  Claude `default`），没有则用默认模式；Codex、Claude 写入系统提示并预授权全部可授予的 `ait` 工具，
  其他 Provider 把指令前置到每一条输入、不预授权
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 第 6 节，取代
  [ADR-145](../decisions/bot/adr-145-bot-permission-denial.md) 第 4 条的模式改写）。
- 已有会话无法收敛到上述配置时 Provider 返回 `resetRequired`，Bot 轮换一次 generation 后重试，仍不行则本轮失败
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 内置指令按已授予的分组生成；记忆放在 `<workspace-memory>` 围栏内并声明为用户数据，其中每个 `</` 转义为 `<\/`
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 第 7 节）。

## 工具分组与模式上限

- 工具访问由 `domain::bot::permissions::TOOLS` 唯一定义：`observe` 总是授予，新 Bot 默认
  `{observe, create_agents, manage_agents, stop, schedules}`；`observe` 还包含 Workspace 记事本的 `notepad_read` 与 `notepad_write`，
  受限于外部对话的调用者不能使用记事本（[ADR-296](../decisions/workspace/adr-296-workspace-notepad.md)）；`create_agents` 只含 `agent_create`，
  `manage_agents` 含 `agent_prompt`、`agent_update`、`agent_mode_set`，`manageScope = bot`（新 Bot 默认；缺省读作 `all` 且不写出）时
  这三个工具只能作用于带根 Workspace `ait.bot.scope` 标签的 Agent（[ADR-1075](../decisions/bot/adr-1075-bot-manage-scope.md)）；`create_workspaces`（默认关闭）授予 `workspace_create`。
  `permission_respond`、`workspace_archive`、`workspace_rename`、`workspace_list` 及未登记的工具名永不授予。
  退役的 `agents` 分组规范化为两个 Agent 分组，`workspaces` 分组仍可解析，但不授予工具且保存时移除
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)、
  [ADR-222](../decisions/bot/adr-222-single-agent-mode-no-bot-workspaces.md)、
  [ADR-1046](../decisions/bot/adr-1046-bot-workspace-creation-and-agent-groups.md)）。
- `bot_memory_read`、`bot_memory_update`、`bot_overview`、`bot_ticket_list`、`bot_ticket_update`、`bot_read` 只对 Bot 自身凭据可见，
  子树与主机令牌都看不到；`ticket_report`、`ticket_read`（`ToolAccess::Worker`）只对带工单标签的子树凭据可见，不进入 Bot 会话的工具预授权
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)、[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md)、[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md)）。
- Bot 凭据的授权按本轮来源 Channel 的 `access` 取交集：`observe` 只留 `observe` 分组中不写入的工具与 `bot_overview`、`bot_ticket_list`，
  `chat` 不留任何工具；`Scopes::origin` 记录每轮来源的 Channel，修改在下一次 MCP 请求生效。子树凭据不受影响
  （[ADR-1076](../decisions/bot/adr-1076-bot-channel-access.md)）。
- `permissions.agentConfigs` 是工作区所有者允许的会话配置，至多 64 条，初始为空，不可重复。每条固定 Provider、
  精确模型 ID、权限模式、推理等级（无该选项时显式为 `null`）及 Provider 的开关和选择项。标题、输入与作用域内的目标 Workspace 按任务决定。
  Bot 和子树的 `agent_create`、`schedule_create` 提供 `provider/model`，只有命中唯一条目时才由 Host 补全未指定的设置。
  `agent_mode_set` 和 `agent_update` 变更会话设置时按变更后的组合检查，单改标题或标签不受此限制。
- 兼容旧授权时，缺少 `agentConfigs` 的 `modes` 仍只取每个 Provider 的第一种模式，调用方只能额外指定 `fast_mode` 特性。
  新授权必须同时清空 `modes`。已有新列表时拒绝缺少 `agentConfigs` 的权限更新，以免旧客户端写回宽泛授权
  （[ADR-1088](../decisions/bot/adr-1088-bot-agent-configs.md)，修订 [ADR-222](../decisions/bot/adr-222-single-agent-mode-no-bot-workspaces.md)）。

## 作用域 MCP 凭据

- 凭据由 `bot::mcp::Scopes` 在 daemon 内存签发：64 个十六进制字符，只保存 SHA-256 摘要，容量满时淘汰最早一项，
  每次启动重新生成。同一 Agent 再次打开会话时先撤销旧凭据
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- Provider 绑定为 `Unscoped`、`Scoped` 或 `Strip`。被拒绝的会话和无法交付作用域凭据的会话一律 `Strip` 并撤销刚签发的凭据，
  不回退到普通 Agent 的令牌；Bot 自身会话不受 `injectIntoAgents` 控制，子树会话受其控制
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)，修订
  [ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md)）。
- 授权在每次 MCP 请求时按根 Workspace 当前非 `retired` Bot 读取。Bot 凭据只在其 Bot 仍是当前 Bot 且为 `active` 时有效；
  暂停只使 Bot 自身凭据失效，子树保留完整授权；没有非 `retired` Bot 时子树降为只读观察，作用域只含根 Workspace
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 未授权工具不出现在 `tools/list`，调用返回 `-32602`。作用域凭据的 `X-Ait-Agent-Id` 必须是其自身身份；
  Bot 会话没有调用者上下文，子树以自身为上下文。非作用域凭据以带 `ait.bot.scope` 的 Agent 为调用者时返回 `-32602`
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)，修订
  [ADR-148](../decisions/daemon/adr-148-daemon-mcp.md)）。
- 作用域调用的每个工具必须在 `api::mcp::scope` 登记规则才会执行；`cwd` 一律拒绝，目标解析为规范 ID 后回写。
  作用域工具目录省略 `cwd`，工作目录由允许的 Workspace 确定；旧调用传入目录时返回可修正的参数提示。
  终端授权使用保留记录中的 Workspace 归属，自然退出但未被淘汰的终端仍可读取输出；显式关闭或淘汰后不再可访问。
  作用域为根 Workspace 加上 `Bot.workspaces` 中已记录且未归档的 worktree；违规以 `isError` 工具结果返回 `Forbidden`
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)、
  [ADR-222](../decisions/bot/adr-222-single-agent-mode-no-bot-workspaces.md)）。
- 作用域 `workspace_create` 只新建根 Workspace 所属项目的 `worktree` 或 `sandboxed-worktree` Workspace，`projectId` 由服务端填入，
  拒绝 `path`、其他项目与 `idempotencyKey`；成功后经 `Bots::record_workspace` 记入 `Bot.workspaces`，至多 `BOT_WORKSPACES`（64）个
  （[ADR-1046](../decisions/bot/adr-1046-bot-workspace-creation-and-agent-groups.md)）。
- 作用域调用者创建的 Agent 被写入 `ait.bot.scope = <根 Workspace>`，其会话获得子树凭据。访客创建 Agent 不能写入 `ait.bot.` 前缀的标签；
  MCP `agent_create`、`agent_update` 对所有调用者拒绝 `ait.` 前缀与旧写法所在的 `paseo.` 前缀，这些标签只由 daemon 写入
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 第 3 节、
  [ADR-1001](../decisions/daemon/adr-1001-mcp-caller-escalation-guard.md)）。
  客户端 RPC 输入中的旧 `paseo.` 写法仍被接受并改写为新名；发给客户端的快照同时带 `ait.agent.parent-id` 与由它派生的旧键 `paseo.parent-agent-id`
  （不落盘，移除不早于 2027-03-01），MCP 的视图只带新键（[ADR-338](../decisions/daemon/adr-338-agent-wait-notifications.md)）。
- 作用域调用者创建的定时任务与心跳记录 `botScope`。每次运行前按当前授权复核 `schedules` 分组以及新建 Agent 的完整配置，不满足时以
  `REVOKED` 失败、任务保持启用；`schedule_update` 只接受带 `botScope` 的任务，运行与恢复要求任务当前配置仍在授权内
  （[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 第 5 节、
  [ADR-222](../decisions/bot/adr-222-single-agent-mode-no-bot-workspaces.md)）。

## Channel 与凭据

- 每个 Bot 恰有一个内置 Channel，不能创建、修改或删除；外部 Channel 删除为软删除。同一外部账号（Telegram token 引用、
  飞书、Lark 或 QQ App ID、微信账号、Photon 项目）在同一 daemon 内只能属于一个未删除的 Channel，停用的也算
  （[ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md)、
  [ADR-226](../decisions/bot/adr-226-photon-imessage-channel.md)）。
- 凭据引用只能是 `env:AIT_SERVER_CREDENTIAL_*` 环境变量，或只指向所在 Channel 自身的
  `env:AIT_SERVER_CREDENTIAL_STORED_<channelId>`。后者的 Secret 存于 `<data>/workspace-bots/credentials/<channelId>`，
  Unix 上目录 `0700`、文件属主专用；Channel 删除或 Bot 退役后删除，已删除 Channel 的清理在每次启动时重试
  （[ADR-224](../decisions/bot/adr-224-feishu-scan-onboarding-and-stored-secrets.md)，修订
  [ADR-139](../decisions/bot/adr-139-workspace-bots-and-owned-channels.md) 第 8 条）。
- 外部消息 Channel 不检查发送者白名单；`allowedSenders` 可省略，旧值仅用于兼容配置，不参与校验或接纳。
  设置页不再收集发送者 ID，QQ 的发送者配对方法与入口已移除
  （[ADR-290](../decisions/bot/adr-290-open-channel-senders.md)）。`bot.channel.types` 只返回 `builtin`、`telegram`、`feishu`，
  客户端按接入方法是否实现显示 Lark、微信、QQ 与 iMessage
  （[ADR-225](../decisions/bot/adr-225-weixin-and-qq-channels.md)、
  [ADR-226](../decisions/bot/adr-226-photon-imessage-channel.md)）。
- Lark 以 `kind: "lark"` 保存，使用 `open.larksuite.com` 验证凭据和收发消息，WebSocket 仅接受
  `wss://*.larksuite.com`；飞书保留中国区端点。账号独占按区域区分，类型与 App ID 不可原地更换。
  `bot.channel.lark.connect` 验证并保存手动输入的凭据；客户端通过该方法发现 Lark 能力，
  飞书扫码流程仍只接入中国区应用（[ADR-272](../decisions/bot/adr-272-lark-channel.md)）。
- QQ 群聊接收 `GROUP_AT_MESSAGE_CREATE`；开启 QQ 的群全量消息能力后，也兼容
  `GROUP_MESSAGE_CREATE`，将群内普通消息一并接纳。
- Telegram、微信、QQ、iMessage 的接收规则沿用对应平台适配器。飞书与 Lark 按平台 chat_id 保存启用和全量监听策略，旧 allowGroups 字段仅保留配置兼容；私聊为直接呼叫。未被接纳的正文不进入模型上下文。飞书与 Lark 接收人员及其他机器人文字、富文本和卡片的可读正文，过滤自身消息，以 message_id 去重；平台权限决定事件是否可达（[ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)）。群聊回复以话题形式发在被回复的消息下，话题内的输入按话题根消息归入原 Conversation；不支持话题回复的群或聚合消息改回普通回复，私聊保持直接回复。
- QQ 入站消息 ID 超过通用关联 ID 限制时，以 `qq:` 前缀的 SHA-256 十六进制摘要作内部去重键；
  原消息 ID 完整保存在 `replyTo`，用于 QQ 被动回复。已有短 ID 的去重键保持不变。
- Provider 回复中的 Markdown 图片会在 Telegram、飞书、Lark 与 QQ 走各自的原生图片发送接口；图片来源支持 HTTPS URL、data URL，
  以及 daemon 数据目录下的 `agents/provider-images` 文件。daemon 自行下载的远程图片（目前只有飞书与 Lark）不跟随重定向、
  不走代理，只连接公网地址，拒绝回环、私有、链路本地和保留地址；响应体边读边计数，超过 10 MiB 即中止，
  data URL 与本地文件同样在解码或读取前限制大小（[ADR-292](../decisions/bot/adr-292-rich-media-channel-delivery.md)）。
- Telegram、飞书、Lark 与 QQ 在消息通过原有接纳规则后下载入站图片，随消息一同接纳：Telegram 取 `photo` 中不超过限制的最大尺寸
  与类型为 `image/*` 的 `document`，说明文字作为正文，同一批更新中同一会话、相同 `media_group_id` 的相册合并为一条输入，
  各张的说明文字逐行拼接，超过单条输入的正文上限时截断并以 `[truncated]` 结尾；
  飞书与 Lark 取 `image` 消息与富文本 `post` 中的 `img`，经消息资源接口下载；QQ 取 `content_type` 为 `image/*` 的附件，
  按出站图片相同的公网地址规则下载。下载发生在 Channel 的接收循环内，因此受到约束：下载前先询问 Bot，
  已接纳的消息（平台重投）直接确认，对话队列已满或会话策略不接收的消息不下载；一条消息的图片依次下载，
  共用 20 秒期限与输入的数量、字节限制。下载失败、格式不支持或超出限制的图片不阻止消息，
  正文末尾注明有几张图片未能读取。被引用或被回复消息中的图片不下载。确认与游标仍在接纳之后推进。
  微信、iMessage 与 Webhook 只收发文本。

### 中心托管的 Webhook

- Webhook Channel 由 `bot.channel.webhook.create` 经 Host serve 链路创建；daemon 只保存端点和 URL，密钥由中心加密保存。配置只可切换启用状态，轮换使用专门方法。
- 中心只收到已启用 Webhook Channel 的发布状态；自动化会话仅能投递输入、读取或取消对应轮次、确认送达并释放对话。关闭最后一个可用 Channel 时立即结束会话。
- Bot 完成轮次后保持 pending，由中心按 poll 首次读取或 push 的 2xx 回报送达。该入口不创建独立 Hub Channel，传输和权限边界见 [ADR-233](../decisions/bot/adr-233-webhook-channel-center-endpoints.md)。

## 持久化

- 存储根为 `<data>/workspace-bots/`，由 `persistence::storage::bot::FileStore` 原子写入目录、Conversation 与轮次记录。
  记忆位于 `memory/<sha256(workspaceId) 十六进制>.md`，上限 32 KiB，不写入 Workspace 目录；revision 为内容的 SHA-256，
  客户端与 Bot 工具更新时都需携带
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- 通知日志位于 `notifications/<botId>.json`，每个 Bot 一个原子文件；旧 daemon 忽略该目录。`Bot.wakeScope` 与轮次的 `wake`、
  `silent`、`notificationCursor` 在默认值时不写入，非默认值会使旧 daemon 拒绝加载 Bot 存储。日志非空后几乎每个轮次都会写入
  `notificationCursor`，因此有活动的 Workspace 降级实际上需要删除 `<data>/workspace-bots/`
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 12 节）。
- 轮次的 `images` 为空时不写入；带图片的轮次会使旧 daemon 拒绝加载 Bot 存储。图片文件位于
  `<data>/agents/provider-images/bot`，不在 Bot 存储根内，移除 Bot 或删除 `<data>/workspace-bots/` 不会删除它们；
  它们只因该目录 1 GiB 的上限而被淘汰。
- 工单位于 `tickets/<botId>/<ticketId>.json`，每个工单一个原子文件；内存只保留索引（每个工单只带最新一条汇报），修改时读写该文件。
  旧 daemon 忽略该目录与通知的 `ticketId`、`ticketTitle`、`turnStartedAt`，但无法解析 `ticket_*` 通知类型与跳过原因 `reported`，含有它们的通知日志或唤醒轮次会使 Bot 存储加载失败
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 3、13 节）。

## 内部会话可见性

- Conversation 投影返回 `sessionAgentId`。只有 `agent.get`、时间线读取、时间线搜索与提示列表能按完整 ID
  解析未归档的 Bot 的隐藏 Agent；前缀与标题解析、列表和写操作仍找不到它，MCP 调用者解析使用 `publicOnly`
  （[ADR-221](../decisions/bot/adr-221-read-only-bot-session-inspection.md)，修订
  [ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)）。
- 隐藏 Agent 的 `requiresAttention` 始终为 `false`，快照中 `supportsMessageSend`、`supportsCancel`、
  `supportsConfiguration`、`supportsDetach`、`supportsArchive` 为 `false`
  （[ADR-221](../decisions/bot/adr-221-read-only-bot-session-inspection.md)）。

## 访客与客户端契约

- node 范围的访客只能调用 `bot.get`、`bot.channel.{list,types,status}`、`bot.conversation.list`、`bot.history.get`、
  `bot.turn.get`、`bot.memory.get`、`bot.notifications.list` 与 `bot.ticket.{list,get}`，其余 `bot.*`（包括 `bot.ticket.update`）返回 `Forbidden`；
  workspace／project 范围访客与 Webhook 自动化不能调用 `bot.*` 工单方法
  （[ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-208](../decisions/daemon/adr-208-workspace-share-guests.md)、[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 9 节）。
- 外部会话接收配置位于 Settings 中对应 Channel 的单层设置卡片内，使用统一设置分组、行与分割线；账号标题与说明气泡不放入卡片。群聊每行选择停用、仅提及或全部消息，私聊只选择停用或接收。未接入飞书/Lark 时不展示接收配置。查询仅在页面可交互时轮询，单个会话保存不锁住其他行。
- 权限设置（设置页与创建向导共用 `BotPermissionFields`）顶部是只观察、助手、管理者、自定义四个级别。级别是客户端概念，由分组推导、不写入 `BotPermissions`：
  只观察为 `{observe}`，助手为新 Bot 默认分组，管理者再加 `create_workspaces` 与 `scripts`，`terminals` 不进入任何级别；Host 宣告 `workspace-bot-manage-scope-v1` 时助手还要求 `manageScope = bot`、管理者要求 `all`，“指挥 Agent”行为关闭、只限 Bot 启动的、所有 Agent 三选一。
  Host 宣告 `workspace-bot-agent-configs-v1` 时，向导和设置页均可逐条添加、编辑和移除启动配置，切换权限级别保持列表。
  旧授权单独显示，可清空或在保存第一条配置时整体替换。未升级 Host 时仅可调整已有模式。
  脚本与终端带高风险标记，指挥 Agent、脚本、终端只在开启后显示说明，
  无人值守或 `dangerous` 模式在所在行提示。设置页每次修改立即以完整 `permissions` 调用 `bot.permissions.update.request`，修改按顺序排队，失败时回到 Host 保存的值；
  向导只问级别和启动配置，选“自定义”才展开分组开关。
- Host 宣告 `workspace-bot-channel-access-v1`（客户端特性 `workspaceBotChannelAccess`）时，每个非 GitHub 外部 Channel 卡片多一行“权限”：
  与 Ait 相同、只查看、只对话，改动以 `bot.channel.update.request` 携带 `access` 立即保存（[ADR-1076](../decisions/bot/adr-1076-bot-channel-access.md)）。
- Host 宣告 `workspace-bot-images-v1`（客户端特性 `workspaceBotImages`）时，内置对话的输入框可以附加、粘贴或拖入图片，
  可以只发图片。`bot.message.send.request` 带可选的 `images`（`{data, mimeType}`，`data` 为 base64），有图片时 `text` 可为空；
  Host 在请求进入 Bot 之前把它们存为文件，客户端不能指定 Host 上的路径。超过数量或大小限制时在发送处提示，
  静态图片先重新压缩，动图无法压缩时拒绝。发送失败保留正文与图片，重试沿用同一 `messageId` 与同一份已编码的字节，
  避免重新压缩造成 `IdempotencyConflict`。轮次的 `images`（`{path, mimeType}`，缺省为空）通过现有的 Host 文件读取显示，
  只读的外部对话相同。Host 未宣告时不显示入口，请求中也不带 `images`。
- `workspaceBotChatReception` 与 `workspaceBotSharedContext` 由完整方法集合协商；共享上下文重置使所有来源会话的列表与历史缓存失效。SDK 单连接保持一个 socket，兼容分拆模式将新增配置方法放在独立连接，所有 hello 均不超过 64 capability。
- 客户端只在 Host 声明 `workspace-bots-v2` 且完整 Bot 方法可用时启用 Bot，权限设置另要求
  `bot.permissions.update.request`；整个功能仍受 `experimentalFeatures` 开关控制。每个 Workspace 至多一个 Bot 标签页，
  标签 ID 固定为 `bot`。工作区设置在权限详情下方展示 Bot 开关与配置。首次开启需提交配置，之后开关对应 `bot.resume` 和 `bot.pause`。
  只有 `active` 的 Bot 可打开对话标签页。工作区按 Host 和 Workspace 订阅同一份 Bot 数据，确认暂停或移除时关闭该标签页，包括后台和恢复的标签页。
  侧边栏中的已暂停 Bot 和旧布局中的 Bot 设置视图都定位到工作区设置中的 Bot 区域
  （[ADR-214](../decisions/clients/adr-214-workspace-bot-tab-v2.md)，修订
  [ADR-141](../decisions/clients/adr-141-experimental-workspace-bots.md)；权限门控见
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)）。
- Host 没有列出 Bot 的方法：侧边栏的 Bots 页面对每个 Workspace 调用一次 `bot.get`，因此只在页面可见时请求，
  侧边栏不为它常驻轮询。以 project／workspace 范围共享的 Host 会拒绝 `bot.get`，页面不向它们发起请求。
- 唤醒范围设置与最近通知列表另要求 `bot.notifications.list.request`（SDK 特性 `workspaceBotNotifications`），
  且 `bot.get` 返回 `wakeScope`；不满足时隐藏，`bot.setup` 不发送 `wakeScope`。`bot.update` 修改唤醒范围时不发送 `execution`
  （支持通知的 Host 省略时保持不变），不会覆盖其他设备对模型的修改。列表对未知的唤醒状态与跳过原因显示通用文本
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 3、4 节）。
- `bot.conversation.list`（及 `open`、`reset` 返回的对话）带可选的 `channelKind` 与 `lastActivityAt`。Bot 标签页在 Bot 有外部对话时显示对话选择，
  默认且唯一可输入的是内置对话；外部对话只读显示，轮次渲染与内置对话相同，不显示输入框、重置、取消与会话入口；访客按现有读取规则可查看（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 8 节）。
- 带 `wake` 的轮次以通知列表代替用户消息展示，不显示围栏输入；同一 Workspace 的 Agent 与定时任务可打开。
  `silent` 轮次显示为一行说明；唤醒轮次在任何状态下都不显示恰为 `NO_REPLY` 的消息，执行中也不显示可能成为该标记的前缀。
  协议中通知 `kind` 接受未知值，旧 Host 的轮次与 Bot 视图解析不变
  （[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)）。
- 工单另要求 `bot.ticket.{list,get,update}.request`（SDK 特性 `workspaceBotTickets`）；不满足时对话中没有任务入口，
  唤醒卡片的任务名为纯文本，客户端不发送任何 `bot.ticket.*` 请求，退役的 Bot 也不读取工单。界面称工单为“任务”。
  对话输入框上方的任务标签每 10 秒读取未关闭工单（`limit` 50），等待用户的排在前面，已关闭工单只在用户要求时以 `includeClosed`（`limit` 64）读取；
  打开的工单每 5 秒以 `bot.ticket.get` 刷新。只有 Host 所有者（`canManageBackgroundTasks`）看到关闭、取消与重新打开，
  `update` 只发送 `open`、`done`、`failed`、`cancelled` 与非空的 `outcome`；取消前确认，`ResourceExhausted` 与 `BotConflict` 显示说明。
  协议中通知的 `ticketId`、`ticketTitle` 可选，工单的状态、等待原因、汇报来源与类型都接受未知值并显示通用文本，
  一个新值不会使整个列表无法解析；没有工单的 Host 解析结果不变
  （[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md) 第 5、9 节）。
- 回答另要求 `bot.ticket.answer.request`（SDK 特性 `workspaceBotTicketAnswers`，方法 `answerWorkspaceBotTicket`）；任务详情显示等待中的问题与跟随的 PR
  （编号、标题、状态、失败的检查数、最近一次读取失败），只有 Host 所有者在工单等待受阻者时看到回答框；结果 `delivered` 为假时说明已保存、稍后送达，
  `BotConflict` 说明已无人等待回答。工单的 `pulls` 缺省为空，PR 状态与绑定者接受未知值（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 8、10 节）。
