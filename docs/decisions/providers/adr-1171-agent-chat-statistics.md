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
  - crates/provider/runtime/src/service/agent_manager/ledger
  - crates/provider/runtime/src/service/agent_manager/ledger.rs
  - crates/provider/runtime/src/rpc/agent_execution
  - packages/protocol/src/messages.ts
  - packages/client/src/daemon-client.ts
  - apps/mobile/src/usage
  - apps/mobile/src/components/agent-statistics.tsx
  - apps/mobile/src/status-bar
---

# ADR-1171：当前会话的聊天用量与生成速度

- 扩展 [ADR-246](adr-246-harness-usage-ledger.md) 的请求事件。Host 账本格式、历史汇总与账号额度沿用原契约。

## 背景

上下文快照在每次上报时替换，覆盖范围因提供方而异，无法用于求和。同一 Agent 可以先后持有多个
Session，按 Agent 查询历史明细会将不同 Session 混在一起。聊天需要当前会话的消耗和当前或最近一轮的性能。

## 决策

- 活动 Session 的生命周期同时界定聊天统计的范围。运行时在写入 Host 账本的同时按请求事件更新内存计数，
  逐轮去重。拒绝启动的调用不计入。子流单独统计，推理等子集只作拆分。
- `agent.statistics.get` 走 Agent 只读权限，仅允许按 Agent 标识访问当前 Session。
  关闭后查询返回空统计，读取不会启动或恢复会话。客户端按方法协商，旧 Host 保留提供方快照。
- 适配器随请求报告可用字段和可选计时。一次轮次内仅聚合同一范围的生成 token 数和时间，
  区分内容与全部输出。保留分子、分母与样本数。首段文字延迟按 Host 的单调时钟测量。

## 后果

Host 重启或 Session 被释放后，会话计数清空。查看详情无需扫描存储，Host 用量页仍能查询持久账本。
去重集合仅保留当前轮次的有限个请求段标识，超限后标为下限。计时样本不足时仍可查看已知用量。
