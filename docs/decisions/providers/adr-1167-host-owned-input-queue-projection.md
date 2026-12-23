---
id: ADR-1167
status: accepted
date: 2026-12-21
amends:
  - providers/adr-346-agent-messages-steer-by-default.md
  - providers/adr-052-native-provider-capabilities.md
paths:
  - crates/provider/runtime/src/storage/timeline
  - crates/provider/runtime/src/service/agent_manager
  - crates/provider/runtime/src/service/agent_execution
  - crates/provider/runtime/src/protocol/agent_execution.rs
  - crates/provider/runtime/src/dispatch/agent_execution.rs
  - crates/provider/runtime/src/rpc/agent_execution.rs
  - crates/provider/runtime/src/rpc/agent_runtime.rs
  - crates/provider/claude/src/lib.rs
  - crates/provider/codex/src/lib.rs
  - crates/provider/minimax/src/session.rs
  - crates/provider/omp/src/lib.rs
  - crates/provider/pi/src/lib.rs
  - packages/protocol/src/agent-types.ts
  - packages/protocol/src/messages.ts
  - packages/client/src/daemon-client.ts
  - packages/client/src/protocol/methods.ts
  - packages/client/src/protocol/messages.ts
---

# ADR-1167：宿主托管输入队列投影、投递落位与队列控制

- 关系：修订 [ADR-346](adr-346-agent-messages-steer-by-default.md) 与
  [ADR-052](adr-052-native-provider-capabilities.md)：把输入队列、`steer` 是否可用及投递的实际落位从宿主内部状态提升为公开协议契约，
  并允许取消当前轮次时显式保留排队输入。
- 后续修订：[ADR-1207](adr-1207-queued-input-start-retry-status.md) 为 `AgentQueuedInput` 增加可选 `startRetry` 字段以区分会话启动重试与普通排队。

## 背景

[ADR-346](adr-346-agent-messages-steer-by-default.md) 让 `steer` 失败时留在持久输入队列里，不再中断当前轮次；
但 `agent.message.send.response` 只返回 `accepted: true`，客户端不知道一条消息是已经开始新轮次、
已提交到当前轮次中途引导，还是仍在持久队列里等待。受管 Agent 快照也没有暴露宿主队列，
客户端只能在本地维持一套队列状态，既容易和多端不一致，也无法如实区分“排队”和“引导”。

同时，取消请求总会清空未认领的排队输入；而照 DSH 交互只停止当前轮次时，需要显式保留排队消息。
各 Provider 是否支持 `steer` 之前也没有统一能力位。

## 决策

- **受管 Agent 快照与流事件暴露 `inputQueue`：**
  - 非观测受管 Agent 快照（`agent.get.request` 与 `RUNTIME_OVERLAY_FIELDS`）携带 `inputQueue: { nextTurn, nextStep }`。
  - 队列变更后经 `agent_stream` 发布 `queue_updated` 事件（线协议外层为 `agent.stream`）。
  - `nextTurn` 投影自 SQLite `input_receipts` 中未认领、非创建、非重启续跑的 FIFO 行；摘要剥离 `author.deviceKind`，
    只保留 `imageCount` / `attachmentCount`，不暴露图片 base64 载荷。
  - `nextStep` 记录进程内已接纳、等待原生规范 `user_message` 确认的 `steer` 输入；
    规范条目落库、轮次结束或会话释放时退役，并受容量上限约束。
- **`agent.message.send.response` 返回投递落位：** 新增向后兼容的可选字段 `messageId` 与
  `placement`（`started | steering | queued`），让客户端按宿主事实决定消息落在时间线还是队列条。
- **新增 `agent.queue.update.request` / `agent.queue.update.response`：**
  - 对未认领的 `nextTurn` 输入支持 `edit`、`remove`、`steer` 三种操作。
  - `edit` 原地更新文本并保留 FIFO 顺序与附件、重算指纹并校验队列字节预算，拒绝空白文本。
  - 操作失败返回结构化错误码 `queue-item-not-found`、`steer-unavailable` 或 `invalid-input`；
    `steer` 遇原生忙则重新排队，结果不明仍标记收据不确定、不重发。
  - 为遵守 legacy 拆分连接的 64-capability 预算，`packages/client` 把 `agent.queue.update.request`
    放在拆分连接 channel 4 并设置 `retryAdmission: false`。
- **`agent.cancel.request` 新增可选 `keepQueue`：** 缺省 `false` 保持原有清空排队输入行为；
  设为 `true` 时只请求中断当前轮次，保留 `nextTurn` 队列并在空闲时保持 `lastStatus` 为 `running`。
- **新增能力位 `supportsSteer`：** 缺省 `false`；`claude`、`codex`、`omp`、`pi` 声明为 `true`，
  `minimax` 按握手能力动态声明；观测、内部与已归档 Agent 强制为 `false`。
- **Timeline schema 升至 v10：** `input_receipts` 幂等新增 `policy`、`delivery`、`created_at` 三列；
  取消与重新排队会清空 `delivery`。

## 后果

- 旧客户端与旧服务端继续兼容：新增字段均为可选，`sendAgentMessage()` 与缺省 `cancelAgent(id)` 语义不变；
  客户端通过 `server_info.features.agentInputQueue` 判断宿主是否支持队列控制。
- 每个受管 Agent 快照新增一个布尔能力位 `supportsSteer`，`wire_budgets.rs` 基线同步计入 `STEER_CAPABILITY_BYTES`。
- `nextStep` 只在进程内跟踪已写入原生的 `steer` 摘要，不跨进程重启持久化；真正的输入事实仍由原生会话和 `input_receipts` 决定。
- 后续客户端 UI 改造和 AGY `steer` 接入可以建立在这一份宿主契约之上。
