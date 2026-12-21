---
id: ADR-1171
status: accepted
date: 2026-12-21
amends:
  - providers/adr-246-harness-usage-ledger.md
paths:
  - crates/provider/core/src/ports/usage_ledger.rs
  - crates/provider/native/src/usage
  - crates/provider/runtime/src/ports/usage_ledger.rs
  - crates/provider/runtime/src/storage/usage_ledger.rs
  - crates/provider/runtime/src/storage/usage_ledger
  - crates/provider/runtime/src/service/agent_manager/ledger.rs
  - crates/provider/runtime/src/rpc/agent_execution
  - packages/protocol/src/messages.ts
  - packages/client/src/daemon-client.ts
  - apps/mobile/src/usage
  - apps/mobile/src/components/agent-statistics.tsx
  - apps/mobile/src/status-bar
---

# ADR-1171：按 Agent 读取聊天用量与生成速度

- 修订 [ADR-246](adr-246-harness-usage-ledger.md) 的请求记录、明细格式和查询范围。Host 日汇总与账号额度沿用原契约。

## 背景

上下文快照在每次上报时替换。它可能覆盖一次请求、整轮或整段会话，无法用于求和。
Host 日汇总丢弃了 Agent 身份。聊天需要在授权范围内查看本轮和历史用量，还要区分生成时间、工具等待与首段文字延迟。

## 决策

- 在 `UsageLedger` 端口增加按 Agent 查询明细的能力。`agent.statistics.get` 走 Agent 只读权限，
  在同一 Agent 内选择指定轮次、最近轮次或保留期内的全部轮次。读取走已有账本队列，原生会话保持原状。
  客户端按方法协商支持情况，旧 Host 只提供已有快照。
- 账本第二版给请求增加计数字段的可用性、请求计时和生成样本，给调用增加首段文字延迟。
  旧记录原地迁移，未采集的时间与没有来源依据的零值保持未知。日汇总继续沿用原格式。
- 聚合只使用同一计量范围内的生成 token 数与耗时之和。区分内容与全部输出，已标识的子流单独累计。
  保留分子、分母与样本数，客户端可表达采样范围。记录不包含原始消息或逐帧内容。

## 后果

Agent 历史受明细保留期限制，删除明细后无法从日汇总恢复。不同提供方可展示的指标有所差异。
流式样本受分帧和缓冲影响，速度显示为估算值。没有足够样本的请求仍可计入用量。
只读查询与写入复用一个有界队列，繁忙时允许统计暂时不可用。
