---
id: ADR-1207
status: accepted
date: 2026-12-23
amends:
  - providers/adr-1167-host-owned-input-queue-projection.md
paths:
  - crates/provider/runtime/src/storage/timeline
  - crates/provider/runtime/src/service/agent_manager
  - packages/protocol/src/agent-types.ts
  - packages/protocol/src/messages.ts
  - apps/mobile/src/composer
---

# ADR-1207：排队输入投影暴露会话启动重试状态

- 关系：修订 [ADR-1167](adr-1167-host-owned-input-queue-projection.md)：
  在 `AgentQueuedInput` / `QueuedInputSummary` 上新增可选字段 `startRetry`，
  区分“等待当前轮次结束的排队”与“会话启动临时失败后的退避重试”。

## 背景

`#1003` 让认领前的临时会话启动失败（Provider 暂不可用、启动失败或超时、会话名额已满）
将输入留在 `input_receipts`（`state = 'queued'`）中按 2、4、8、16 秒退避重试至多 5 次。
[ADR-1167](adr-1167-host-owned-input-queue-projection.md) 将 `input_receipts` 投影为
`inputQueue.nextTurn` 后，客户端无法分辨一条位于 `nextTurn` 的消息是在等待正在执行的轮次，
还是 Agent 本身空闲但 `resume()` 连续失败正在重试；空闲时渲染普通排队条与禁用的引导按钮，
会让人误以为模型仍在工作。

## 决策

- **`AgentQueuedInput` 新增可选 `startRetry` 字段：**
  形状为 `{ attempt: number, maxAttempts: number }`（Rust 侧为 `QueuedInputRetry`，定义在
  `storage::timeline::inbox`，不引入从存储层到服务层的反向依赖）。
  - 仅在进程内 `StartRetries` 记录了对应队首消息的失败次数时填写（`attempt` 为已失败次数，
    `maxAttempts` 为总尝试上限），正常排队时省略该字段，保持向后兼容与 SQLite schema 不变。
  - `remove_queued` 删除正在重试的队首消息时同步清理其重试记录。
- **后台重试推进与最终失败补发 `queue_updated`：**
  `session_started()` 在 `selected.is_none()` 分支记录重试次数以及最终耗尽失败后，
  都必须发布 `queue_updated`，让客户端实时更新尝试次数并在失败后立即清空队列栏。
- **客户端区分展示：**
  `HostQueueDock` 在队首携带 `startRetry` 时即使只有一条也展示重试状态提示，
  且仅在轮次活跃（`showSteer` 为 `true`）时显示引导按钮。

## 后果

- 旧客户端与旧服务端继续兼容：`startRetry` 为可选字段，无该字段时按普通排队渲染。
- `startRetry` 只反映进程内当前的启动重试进度，不跨进程重启持久化；
  重试次数耗尽后仍沿用既有终态回执与错误报告策略，并在非重启续跑的时间线错误条目中保留未发送正文。
