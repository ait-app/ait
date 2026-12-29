---
id: ADR-1174
status: accepted
date: 2026-12-21
amends:
  - providers/adr-312-antigravity-acp-migration.md
  - providers/adr-331-agy-owned-harness-observation.md
paths:
  - crates/provider/antigravity/src/harness.rs
  - crates/provider/antigravity/src/harness/bridge.rs
  - crates/provider/antigravity/src/acp.rs
  - crates/provider/antigravity/src/acp/turn.rs
  - crates/provider/antigravity/src/acp/projection.rs
  - crates/provider/antigravity/src/acp/history.rs
---

# ADR-1174：AGY 经同进程 harness 接通主会话轮中插话与原生步骤编号对齐

- 关系：修订 [ADR-312](adr-312-antigravity-acp-migration.md) 与
  [ADR-331](adr-331-agy-owned-harness-observation.md) 中“ACP 独占用户输入接纳”的边界：
  主会话首条输入、图片、会话 MCP、审批答复与轮次结算仍由 ACP 负责；
  活跃轮次中的纯文本插话（`steer_input` / `steer_turn`）经同一受管 AGY 进程的本地 harness
  `SendUserCascadeMessage` 提交给主会话。

修订说明（2026-12-28）：实测 AGY 1.6.4 的 `SendUserCascadeMessage` 在省略 `cascadeConfig`
时不会沿用 ACP 会话配置，会回退为默认权限策略并丢失 `--dangerously-skip-permissions`、
`--sandbox=false`、会话级 HTTP MCP 与工作区路径。`harness::bridge::Bridge` 现按轮次记录
执行与步骤基线并锁存本轮首个 ACP 执行配置（优先从流式 `stepsUpdate` 或分页
`GetCascadeTrajectorySteps` 捕获本轮首个 `CORTEX_STEP_TYPE_USER_INPUT` 的
`userInput.userConfig`，同时兼容 `executorMetadatas` 中的 `cascadeConfig`，避免 AGY 1.6.4
在工具执行期间尚未写入 `executorMetadatas` 时一直返回 `Busy`），仅在已捕获有效配置时携带它调用
`SendUserCascadeMessage`（未就绪时返回 `Busy` 退回排队，绝不裸发）；子代理 `guide` 同样携带目标
子代理自身的 `cascadeConfig`。见 [harness.rs](../../../crates/provider/antigravity/src/harness.rs)
与 [bridge.rs](../../../crates/provider/antigravity/src/harness/bridge.rs)。

补充修订（2026-12-28）：实测 AGY 1.6.4 的 `SendUserCascadeMessage` 在携带 `media: [{mimeType, inlineData}]`
与合并附件后的 `items` 时支持完整富输入插话（包括在等待非 daemon `schedule` / 后台命令期间立即唤醒，
以及纯图片插话）；`Session::steer_input` 现支持文本、文本附件与图片，并持久化 `imageSources`。
受管进程干净确认 `session/cancel` 后复用同一 ACP 连接与 harness（吸收迟到取消工具更新，
将取消工具投影为 `canceled`），`daemons.rs` 同步支持 `IsDaemon: true` 的常驻 `schedule`，
同进程 harness 将 `backgroundTasksUpdate` 投影到 `runtimeInfo.extra.backgroundTasks` 供前端展示等待状态。

## 背景

实测 AGY 1.5.30 表明：在 `session/prompt` 运行中再发送第二个 `session/prompt` 虽然能插话，
但 AGY 会立刻以 `end_turn` 提前结束第一个 RPC，导致 Ait 误判轮次已结束。
而向同进程 harness 发送 `SendUserCascadeMessage` 时，原 `session/prompt` RPC 保持打开，
消息在下一个 step 边界被原生接纳并由 ACP 发出 `user_message_chunk`。

同时，实时投影与回放投影对带原生 `messageId`（如 `step-N`）的助手消息使用了各自独立的 turn 前缀，
无法共享同一规范身份。

## 决策

- **主会话纯文本插话走同进程 harness：**
  - `harness::Client::steer_root` 向 `self.root` 发送一次 `SendUserCascadeMessage` 并携带 `clientMessageId`，
    不做任何重试；超时或 5xx 返回 `Failed`（交由运行时将收据标记为不确定）。
  - `Bridge::steer_root` 在 harness 未连接时返回 `Busy`；`Session::steer_input` 对非活跃轮次、
    带图片/附件的富输入以及 harness 明确拒绝（`Rejected`）同样返回 `Busy`，
    由运行时保留在持久输入队列中等待下一轮执行，不丢失附件也不静默打断当前轮次。
  - `Session::control_settings` 按 `harness.connected()` 动态声明 `supportsSteer`。
- **插话消息在原生接纳时落库：**
  - `Projection` 在有待确认插话且收到 `user_message_chunk` 匹配后，先 flush 前序助手消息，
    再发出携带 `clientMessageId` 的 `user_message`，从而触发宿主 `retire_pending_steers` 与客户端确认。
  - 没有待确认插话时继续忽略 `user_message_chunk`，避免重复记录由 `start()` 写入的轮次首条输入。
- **助手步骤编号对齐，工具卡片保持 turn 作用域：**
  - 实时与回放投影（`acp/history.rs`）对带原生 `messageId`（如 `step-N`）的 `assistant_message`
    统一使用 `native:antigravity:<session>:<messageId>` 规范 key。
  - `tool_call` key 保持 turn 作用域，避免同一会话跨轮次重复 tool ID 时在时间线内发生冲突。

## 后果

- AGY 会话在 harness 已连接时可支持真正的轮中纯文本插话（`supportsSteer: true`），
  不会再提前结束 `session/prompt` 或导致插话消息错位。
- harness 断开或包含图片/附件的输入自动安全排队，不会误打断或丢失载荷。
- 轮次首条输入、审批、MCP、图片与终态结算继续完全遵循 ADR-312 / ADR-320 / ADR-325 / ADR-331。
