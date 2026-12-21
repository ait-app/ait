---
id: ADR-346
status: accepted
date: 2026-12-05
amends:
  - providers/adr-052-native-provider-capabilities.md
  - bot/adr-287-ticket-pull-request-follow-and-answers.md
paths:
  - crates/provider/runtime/src/service/agent_manager
  - crates/provider/runtime/src/protocol
  - crates/provider/runtime/src/rpc/agent_execution
  - crates/api/src/mcp
  - packages/protocol/src/messages.ts
---

# ADR-346：Agent 间消息默认 steer，steer 失败改为排队而不打断

- 关系：修订 [ADR-052](adr-052-native-provider-capabilities.md)：被原生拒绝的 steer 不再回退为中断后投递，而是留在持久输入队列里等当前轮次结束；
  重新引入 [ADR-287](../bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 11 节删除的 `activeTurnBehavior: "queue"`，语义改为「排在当前轮次之后，从不打断」。
- 后续修订：[ADR-1167](adr-1167-host-owned-input-queue-projection.md) 暴露宿主托管的 `inputQueue`、`queue_updated`、投递 `placement`、`agent.queue.update.request`、可选 `keepQueue` 取消与 `supportsSteer` 能力位。

## 背景

`agent.message.send.request` 省略 `activeTurnBehavior` 时中断目标的当前轮次。MCP 工具 `agent_prompt` 原样转发，
所以一个 Agent 给另一个正在工作的 Agent 发消息，会直接打断对方手上的活；Bot 给自己隐藏 Agent 的输入也硬编码为中断。
Paseo 为同一问题改过三次，最终是 Agent 间消息默认 steer、不支持中途转向的 Provider 回退排队，并给非 Agent 发送方一个显式的排队取值。

Ait 的 `steer` 名义上「原生拒绝时改回排队」（[轮次规格](../../architecture/turn.md#输入)），但代码在重新排队之后仍走中断路径；
已有排队输入时 steer 也会跳过追加、直接中断（ADR-287 第 11 节提到的「steer 退化为打断」）。在这个前提下把默认值改成 steer 不会减少打断。

## 决策

- **只有 `interrupt` 会取消当前轮次。** `steer` 在原生拒绝、正忙，或前面已有排队输入时，输入留在持久队列里，
  当前轮次结束后按登记顺序作为下一轮开始。结果不明的 steer 仍标为不确定，不重发。
- **新增 `queue`：** 登记进持久队列，当前轮次结束后开始，从不 steer、从不打断。Agent 空闲时与其他取值一样立即开始。
  收据指纹带投递方式，`queue` 与其他取值的同一消息标识互为幂等冲突。
- **MCP `agent_prompt` 缺省为 `steer`。** 默认值在 MCP 层补上，运行时 RPC 的缺省仍是 `interrupt`：
  客户端一直显式传投递方式，定时任务等 daemon 内部调用的行为不在本决策内改变。
- **Bot 的输入用 `queue`。** Bot 每条输入要作为独立一轮运行：steer 会把它并进别的轮次并丢掉结构化输出 schema，
  中断则会丢弃仍在进行的工作（例如重启后排入的继续指令）。

## 后果

- 不支持 steer 的 Provider 上，显式选择 `steer` 的用户消息从「打断后投递」变为「等当前轮次结束」。
  需要立即打断的发送方显式传 `interrupt`。
- 排队中的输入随 Agent 归档被取消，这与 ADR-287 删除旧 `queue` 时指出的风险相同；
  Agent 间消息本来就可能在对方归档时失效，发送方通过 `notifies` 或 `agent_wait` 得知结果。
- Bot 在隐藏 Agent 仍有轮次时，回复会从发送前记录的游标开始收集，可能包含前一轮剩余的消息；此前的中断路径也有同类窗口。
