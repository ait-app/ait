# Timeline

Timeline 是一个 [Agent](agent.md) 的对话在 Ait 这一侧的持久展示记录：用户输入、助手回复、推理、
工具调用、TODO、通知等条目，按提交顺序编号。客户端看到的对话就是它的投影。

Timeline 不是权威历史。权威历史在原生 Provider 手里，Timeline 的条目可以从原生历史重建；
它独自持有的只有输入收据。生效规则见 [Provider 规格](provider.md#时间线与历史投影)。

## 标识

- 一个 Agent 一条 Timeline，以 Agent 标识为键，没有单独的 Timeline 标识。
- **epoch**：一代 Timeline 的不透明标识。原生历史被改写（例如回退）时旧的一代整体退役，换一个新的 epoch。
- **seq**：一代之内的序号，已提交的行从 1 开始，只增不改。
- **游标**是 `(epoch, seq)` 的组合。epoch 对不上说明这段历史已被替换，游标作废，客户端必须重新读取，
  不能把旧序号套到新一代上。
- 条目自身的 `key` 是 adapter 给出的稳定投影标识，在一个 Agent 内唯一；同一条目重复到达时靠它去重。

## 层次

| 层             | 类型                        | 位置                                                                                       |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| adapter 产出   | `NativeItem`                | [`provider_core::protocol::timeline`](../../crates/provider/core/src/protocol/timeline.rs) |
| 存储与已提交行 | `Timeline`、`Row`           | [`provider::storage::timeline`](../../crates/provider/runtime/src/storage/timeline.rs)     |
| 查询与游标     | `Cursor`、`FetchRequest` 等 | [`provider::protocol::timeline`](../../crates/provider/runtime/src/protocol/timeline.rs)   |
| 条目内容的形状 | `AgentTimelineItem`         | [`agent-types.ts`](../../packages/protocol/src/agent-types.ts)                             |

各 adapter 把原生事件翻译成 `NativeItem`，运行时给它分配序号后落盘。`NativeItem` 只有四项：`key`、
可选的原生 `turnId`、`timestamp`，以及 `item`。`item` 在 Rust 一侧是不解释的 JSON，
它的形状由协议包里的 `AgentTimelineItem` 定义。

## 条目种类

`item.type` 决定条目种类：

- `user_message`：一条输入。由 Ait 自己生成的输入（定时任务、Bot 指令等）带 `origin`，此时 `text` 只含给人看的正文。
  由人经一条连接提交的输入带 `sender`，见[输入发送人](#输入发送人)。
- `assistant_message`、`reasoning`：助手文本与推理文本。
- 工具调用：一次工具调用的完整生命周期，以 `callId` 标识。
- `todo`：原生任务列表的完整快照，不是增量。
- `compaction`：原生上下文压缩的开始与结束。
- `notification`、`error`：宿主或 Provider 给出的提示与失败。
- `plugin`：插件追加的展示条目，带 `pluginId`、`kind` 和版本，不属于 Provider 的提示词历史。

## 存储的两层

数据在 `agents/timeline.sqlite3`，按用途分成几组表：

- **源行**（`entries`）：按 seq 保存的不可变 `NativeItem`，是其他各层的来源。`progress` 保存尚未定稿的
  增量条目（流式文本和进行中的工具快照），`retired_entries` 保存被替换掉的旧一代。
- **展示投影**（`display_*`）：由源行算出的、客户端实际读取的条目。投影把同一轮中同一个 `callId` 的工具生命周期
  合并成一条，把相邻的同一条助手消息或推理片段合并成一条。因此一条展示条目对应一段 seq 区间，而不是一个 seq。
- **输入收据**（`input_receipts`）：每条输入的幂等记录和排队状态，见下节。
- **输入发送人**（`input_senders`）：谁提交了哪条输入，见[输入发送人](#输入发送人)。
- **原生子 Agent 描述**（`provider_subagents`）：从父 Agent 的对话里观测到的原生子执行。

查询接口返回的永远是展示投影，请求里的 `projection` 字段只为兼容旧客户端而保留。

## 输入收据

输入收据不是展示数据，是 Timeline 库里唯一不能从原生历史重建的部分。它同时是 Agent 的持久输入队列，
排队和打断的语义见[轮次与输入](turn.md#输入)：

- 键是 Agent 标识加客户端给出的消息标识，并带内容指纹。同一消息标识重复提交时，
  内容相同则返回已有结果，不会让 Provider 重复执行。
- 状态从 `queued` 经 `claimed` 走到终态，也可以在排队时被取消。排队的收据带着提示词正文，构成该 Agent
  的持久输入队列；到达终态后正文被清除。
- daemon 重启后，普通的排队输入仍在；随创建请求提交、尚未开始的首条输入被取消；已认领但结果未知的输入
  标为不确定。重启时被中断的那一轮，其原始用户输入不会重放。

## 输入发送人

共享的 Agent 可以有不止一个人给它发消息：所有者，以及[分享](share.md)放进来的访客。谁发的由 daemon 的连接层决定，
不由客户端声明：连接层在每个带输入的请求（发消息、创建 Agent、创建 Workspace 时附带的首个 Agent）上写入
`sender`，并删掉请求里原有的同名参数。所有者的连接（Hub 所有者会话和本地连接）写 `kind: "owner"`，
访客连接写 `kind: "guest"` 和中心在访客会话上断言的账号、用户名、显示名、群组；中心的自动化会话不写。
`sender` 只用于展示，任何授权判断都不读它。

发送人不能写进 `user_message` 的源行：源行是 Provider 产出的，校验原生历史时逐字段比较，多一个字段会让每次校验都换代。
所以它单独存在 `input_senders` 里，只在生成展示副本（展示投影和实时事件）时合并进条目，做法与 `origin` 相同。
一条源行按下面的顺序找它的输入：

1. 行上的客户端消息标识 `clientMessageId`。
2. 行没有带回客户端消息标识时，取它所在那一轮里、按接纳顺序排下一个还没对上的输入。
   每次开始一轮或向进行中的轮次追加输入时，都按实际接纳顺序登记。没有署名的输入也占一个位置；同一回执重试时沿用原位置。
3. 对上一次之后，记下行的原生消息标识（没有则记行的 key）。原生历史重建后即使两样都不带，也能凭它找回。

一条输入的发送人以第一次登记为准，重试不能改写；它随 Agent 一起删除。没有发送人的输入（定时任务、Bot、
其他 Agent 经 MCP 发来的、语音、升级前的历史）展示时不带 `sender`。“是不是我发的”由客户端按当前连接判断，
因为同一条消息对不同的读者答案不同：所有者连接上 `owner` 是自己，访客连接上 `userId` 与本账号相同的 `guest` 是自己。
客户端的账号标识取自 Hub `welcome` 的 `user_id`；访问令牌的 `sub` 是带前缀的另一个字符串，不能拿来比较。

Timeline 还在内存里记着每个 Agent 最近接纳的那条输入的发送人，供 Host 在发布这一轮的事件时告诉中心是谁触发的，
见 [Hub](hub.md#消息类型)。它不持久化：daemon 重启后到下一条输入之前，事件不带触发人。
决策过程见 [ADR-982](../decisions/daemon/adr-982-input-senders.md)。

## 不变量

- 源行里没有发送人，展示副本里才有；存下来的 `user_message` 必须与 Provider 写的一致。
- 源行只追加。校验原生历史时，未变的前缀之后只追加新行；发现改写才在一个事务里退役旧 epoch 并启用新 epoch，
  提交之后才通知订阅者历史已被替换。Provider 撤回已流出的条目时同样换代：删除这些 key 的源行与增量行，
  其余行保留原 seq（[ADR-958](../decisions/providers/adr-958-retract-discarded-provider-output.md)）。
- 单个条目和单次查询响应都有字节上限。超限时返回资源耗尽错误，不截断条目，也不返回无法推进游标的空页。
- Agent 记录中的输入时间戳是延迟落盘的，崩溃后由 Timeline 里的 `user_message` 行补齐，见
  [Agent 的存储](agent.md#存储)。
