---
id: ADR-1292
status: accepted
date: 2027-01-02
amends:
  - providers/adr-1224-agent-events-after-committed-observations.md
paths:
  - crates/provider/runtime/src/rpc/agent_execution/scheduling.rs
  - crates/provider/runtime/src/service/agent_execution/lane.rs
  - crates/provider/runtime/src/service/agent_manager
---

# ADR-1292：会话 lane 只在运行时观测可能变化时重建

## 背景

[ADR-1224](adr-1224-agent-events-after-committed-observations.md) 让 lane 每次后台排空后先存入各 Agent 的
运行时观测，再发出事件。有活动轮次时每 25 ms 排空一次，每次都重建并比较完整快照。流式输出的绝大多数
排空只带来文本或工具增量，这些增量只进 Timeline，不改变观测。实测八个 Agent 同时流式输出时，重建占 22% 的 CPU。

快照的部分来源没有变更通知，例如 Provider 的设置目录和原生会话的控制项，所以不能只靠事件判断。

## 决策

1. 后台排空改用 `ExecutionState::commit_drain()`。以下任一情况照旧执行完整的 `commit()`：
   - 排空处理了 `Progress` 以外的事件，或仍有事件待结算；
   - 有排队输入，其栅栏只能由提交解除；
   - 存在侧会话运行器；
   - 自上次提交后，lane 处理过请求；
   - 任一所属 Agent 的持久记录、当前轮次、存活、中断或退役状态变了；
   - 距上次完整提交已满 250 ms，与空闲 lane 的排空周期相同。
2. 都不满足时跳过重建，直接发出暂存的事件。此时只有增量事件，已存入的观测仍与它们一致，
   ADR-1224 的顺序保证不变。
3. 前台请求、围栏后的 `reconcile` 和关闭仍无条件提交。

## 后果

- 没有事件通知的变化，在流式期间最迟约 250 ms 后可见，此前为 25 ms；空闲时不变。
- 新增会改变快照的状态时，如果它不产生原生事件，也不写入 Agent 记录，要么接受这一延迟，
  要么加入 `commit_drain()` 的判断。

## Test coverage

未测量覆盖率。测试覆盖：无变化时跳过，排队输入、记录变化和审计到期时重建；只有增量以外的事件才标记观测过期。
