---
id: ADR-1222
status: accepted
date: 2026-12-24
amends:
  - providers/adr-091-independent-session-execution.md
  - providers/adr-210-committed-runtime-read-snapshots.md
paths:
  - crates/model/src/events.rs
  - crates/provider/runtime
---

# ADR-1222：会话 lane 先提交运行时观测，再发出 Agent 事件

## 背景

[ADR-091](adr-091-independent-session-execution.md) 让每个 Agent 身份由一个 lane 独占原生 session。
其他读取不进入该 lane：独立读取用会话所有者发布的运行时观测，覆盖 `status`、attention、
`activeTurn`、`pendingPermissions`、`inputQueue` 等控制字段
（[ADR-210](adr-210-committed-runtime-read-snapshots.md) 决策 4）。

lane 在后台排空原生 session 时，一边处理一边经 Timeline 的 `EventHub` 发出 `agent_stream`
事件。运行时观测要等这一轮的其余工作（排队输入投递等）完成后，才由 `publish()` 提交。
客户端收到 `permission_requested` 后立即重连并 `agent.get`，就会读到还没有这条审批的旧观测。
daemon 进程测试 `controls_route_over_websocket_and_pending_approvals_survive_client_reconnect`
在 CI 上因此偶发失败。

## 决策

1. `model::events::EventHub::scoped()` 返回共享同一组观察者、但有自己暂存区的句柄。`hold()` 之后，
   这个作用域的发布按顺序暂存；`release()` 把它们按原顺序发出，并恢复直接发布。其他句柄不受影响。
2. 拥有会话的 lane（`AgentManager::fork(Some(owner))`）使用 `Timeline::scoped()`。
   其他读取 fork 和模板状态仍直接发布。
3. lane 的后台排空（`poll`）、围栏后的 `reconcile` 和关闭先 `hold_events()`，结束时改用
   `ExecutionState::commit()`，按下面的顺序执行：
   - 先存入各 Agent 的运行时观测，此时独立读取已经能看到，但不唤醒等待者；
   - 再发出暂存的事件；
   - 最后唤醒完成等待者和目录观察者。

   发布失败时，暂存的事件仍然发出，不会丢失。
   `Owners::publish` 因此只存入观测，唤醒由新增的 `Owners::wake` 负责；`ExecutionState::publish()`
   仍是“存入后立即唤醒”。

4. 前台请求的处理（含请求前的排空与派发）不暂存事件。请求期间提前发布会解除 `pending` 栅栏，
   让等待者在请求完成前被唤醒；创建进度等事件也必须在响应之前送达。

## 后果

- 后台排空发出的 Agent 事件，晚于该轮观测的提交，早于等待者被唤醒。所以收到事件后发起的
  独立读取能看到事件所描述的状态；等待返回时，这一轮的事件也已全部送达。
- 这些事件的送达从“处理到即发出”推迟到该轮排空结束，增加的是同一轮内其余工作的耗时。
  同一 lane 内事件的相对顺序不变，不同 lane 之间互不阻塞。
- 前台请求期间产生的事件仍可能早于下一次提交，差距最多一个轮询周期（有活动时 25 ms）。
  这一点保留在前台请求的栅栏语义里，没有改变。
- 验证：`model` 的 `EventHub` 作用域单测、`Owners` 存入与唤醒分离的单测、`cargo test -p provider`、
  `cargo test -p daemon --test process`。
