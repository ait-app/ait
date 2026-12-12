---
id: ADR-1034
status: accepted
date: 2026-12-12
amends:
  - workspace/adr-138-workspace-owned-schedules.md
  - providers/adr-185-native-provider-failure-details.md
  - providers/adr-310-activity-driven-account-usage.md
paths:
  - crates/domain/src/schedule.rs
  - crates/provider/core
  - crates/provider/runtime
  - crates/schedule
  - bins/daemon/src/host/schedule.rs
  - packages/protocol/src/messages.ts
  - packages/protocol/src/agent-types.ts
  - packages/protocol/src/schedule
  - packages/client/src/daemon-client.ts
  - apps/mobile/src/runtime/replica-cache
  - apps/mobile/src/agent-stream
  - apps/mobile/src/panels
  - apps/mobile/src/components/schedules
---

# ADR-1034：订阅额度接力绑定原 Agent 的一次中断

## 背景

订阅额度恢复前，用户可能关闭客户端，或从另一台设备继续原任务。客户端倒计时无法在退出后执行，
仅凭 Agent 空闲也无法判断是否还需要接力。例如用户已手动完成任务，预约触发时 Agent 同样空闲。
同一个 Agent 还可能在此期间再次遇到额度限制，旧预约不能替新中断做决定。

## 决策

1. Provider 运行时只为可恢复会话的最终额度失败分配中断标识。优先使用本轮原生拒绝信息。
   扩展 [ADR-310](../providers/adr-310-activity-driven-account-usage.md) 第 3 项的会话用量读取时机，
   允许在失败会话关闭前限时核实该会话的额度，保留上游退避约束。Host 可能使用另一个账号，
   因此不能用 Host 快照代替。通用限流需要已用尽的适用订阅窗口佐证。
2. 扩展 [ADR-185](../providers/adr-185-native-provider-failure-details.md) 第 5 项，允许错误条目携带中断标识。
   聊天记录和本地缓存保留原生说明供展开查看。历史条目只说明当时的失败，是否仍可预约由当前 Agent 状态决定。
3. 客户端只在用户确认时间后创建预约。扩展 [ADR-138](adr-138-workspace-owned-schedules.md)
   第 1、4、7 项，允许 Workspace 定时任务携带可选的 `quotaFailureId`。有此标识的任务必须
   固定原 Agent，采用绝对时间单次触发。同一中断至多保留一条未完成预约，编辑时间也维持这一约束。
   省略标识的既有任务保留原语义。
4. 新输入或原生自主轮次开始时使中断失效。调度器通过宿主检查中断，将失效的预约直接结束。
   调度检查与投递之间仍可能出现新输入，故 Provider 必须在原 Agent 的串行输入通道内再次核对
   中断标识和空闲状态。若条件不满足，拒绝投递，不排队、不打断当前工作。

## 后果

主机持久化预约，客户端退出或重连不影响执行。原会话只保存中断标识、可选的窗口简称和恢复时间，
无需把账号读数写入定时任务。没有可靠恢复时间时由用户选择，调度器不轮询订阅服务。
到时仍未恢复或需要审批时沿用单次任务的失败规则，下一次接力需要用户重新确认。
旧版调度器无法校验中断标识，回退到旧版前应先取消未完成的接力预约。
