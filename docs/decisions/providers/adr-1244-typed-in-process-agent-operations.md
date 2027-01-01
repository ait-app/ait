---
id: ADR-1244
status: accepted
date: 2026-12-25
amends:
  - daemon/adr-1162-segmented-events-and-closed-operations.md
paths:
  - crates/provider/runtime/src/service/agent_execution.rs
  - crates/provider/runtime/src/service/agent_execution/operation.rs
  - crates/provider/runtime/src/dispatch/agent_execution.rs
  - crates/api
  - bins/daemon/src/host
---

# ADR-1244：进程内调用 Agent 执行时直接传 `Operation`

## 背景

[ADR-1162](../daemon/adr-1162-segmented-events-and-closed-operations.md) 让组件内部改用封闭的操作枚举，
但保留了宿主内部命令 `AgentExecution::execute(&str, Value)`。daemon（schedule、Agent 通知、voice、
follow）、api（访客策略、分享、Workspace 创建、Provider 可用性）与测试因此用字符串点名操作，拼错的
名称要到运行时才回复 `method_not_found`；RPC 路径先把请求解码成 `Method`，再 `as_str()` 转回名称，
由 `execute` 再解析一次。

## 决策

1. provider 的 `service::agent_execution::Operation` 改为公开枚举，每个变体的文档写明它对应的线上
   方法名，`as_str()` 公开，供测试替身与诊断使用；`parse` 仍只在 crate 内。
2. `AgentExecution::execute` 接收 `Operation`。进程内调用方直接写变体。
3. RPC 分发在 `dispatch::agent_execution` 入口用 `Operation::parse` 解码一次，未知名称照旧回复
   `method_not_found`。
4. daemon 的 schedule `AgentRpc`、Agent 通知 `Execution` 端口与 api 分享清理的执行闭包也携带
   `Operation`。
5. 访问判断（`Access`、`Target`）与权限检查不变；方法名、错误码与线上协议不变。

## 后果与验证

宿主内部新增或改名操作时，所有进程内调用方由编译器检查。测试替身仍可按 `as_str()` 的名称匹配。

测试覆盖：provider、provider-codex、provider-minimax、provider-omp、provider-pi 单元测试，
api 库测试与 daemon `host::` 单元测试覆盖全部改动的调用点。
