# Timeline

Timeline 是一个 [Agent](agent.md) 的对话在 Ait 这一侧的持久展示记录：用户输入、助手回复、推理、
工具调用、TODO、通知等条目，按提交顺序编号。客户端看到的对话就是它的投影。

Timeline 不是权威历史。权威历史在原生 Provider 手里，Timeline 的原生展示条目可以从原生历史重建。
输入收据和[轮次改动摘要](../decisions/providers/adr-1092-turn-changes.md)由宿主持有。生效规则见 [Provider 规格](provider.md#时间线与历史投影)。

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
  合并成一条，把相邻的同一条助手消息或推理片段合并成一条；一条助手消息流出途中记下的通知或 plugin 条目不把它拆开。
  因此一条展示条目对应一段或几段 seq 区间，而不是一个 seq。流式增量只写 `progress`，投影在下一次分页读取或
  下一条完成条目写入时补上（[ADR-1249](../decisions/providers/adr-1249-deferred-stream-projection.md)）。
- **输入收据**（`input_receipts`）：每条输入的幂等记录和排队状态，见下节。
- **原生子 Agent 描述**（`provider_subagents`）：从父 Agent 的对话里观测到的原生子执行。

查询接口返回的永远是展示投影，请求里的 `projection` 字段只为兼容旧客户端而保留。

## 输入收据

输入收据不是展示数据，不能从原生历史重建。它同时是 Agent 的持久输入队列，
排队和打断的语义见[轮次与输入](turn.md#输入)：

- 键是 Agent 标识加客户端给出的消息标识，并带内容指纹。同一消息标识重复提交时，
  内容相同则返回已有结果，不会让 Provider 重复执行。
- 状态从 `queued` 经 `claimed` 走到终态，也可以在排队时被取消。排队的收据带着提示词正文，构成该 Agent
  的持久输入队列；到达终态后正文被清除。
- daemon 重启后，普通的排队输入仍在；随创建请求提交、尚未开始的首条输入被取消；已认领但结果未知的输入
  标为不确定。重启时被中断的那一轮，其原始用户输入不会重放。

## 不变量

- 源行只追加。校验原生历史时，未变的前缀之后只追加新行；发现改写才在一个事务里退役旧 epoch 并启用新 epoch，
  提交之后才通知订阅者历史已被替换。Provider 撤回已流出的条目时同样换代：删除这些 key 的源行与增量行，
  其余行保留原 seq（[ADR-958](../decisions/providers/adr-958-retract-discarded-provider-output.md)）。
- 单个条目和单次查询响应都有字节上限。超限时返回资源耗尽错误，不截断条目，也不返回无法推进游标的空页。
- Agent 记录中的输入时间戳是延迟落盘的，崩溃后由 Timeline 里的 `user_message` 行补齐，见
  [Agent 的存储](agent.md#存储)。

## 输入署名

Host 按连接身份记录所有者或访客作者，后者包含账号和分享标识，以及准入时已知的所有者账号、群组和已验证设备信息。
名字只用于显示，访客的账号短标识始终保留。访客查看所有者的输入时，客户端取对应分享上的所有者信息。
作者保存在输入回执的独立列中，
清理已投递的提示文本后仍保留。写入时间线时仅按同一 Agent 的客户端消息 ID 关联回执，
不采信原生历史自带的作者。未匹配的旧记录和自动输入不补署名。见[分享](share.md)。
