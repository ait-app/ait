---
id: ADR-1162
status: accepted
date: 2026-12-20
amends:
  - daemon/adr-1135-segmented-method-routing.md
  - daemon/adr-1144-segmented-service-tables.md
paths:
  - crates/api
  - crates/provider/runtime
  - crates/schedule
  - crates/terminal
  - crates/voice
---

# ADR-1162：客户端事件分段路由，组件内部改用封闭的操作枚举

- 背景：ADR-1135 与 ADR-1144 之后，terminal `rpc::execute`、schedule 的执行表与 worker 队列、
  voice 的请求和事件处理、provider 的 catalog／presets／skills 与观察保护仍按完整方法名整串匹配；
  provider 还会把已解码的 `Operation` 用 `as_str()` 转回名称，再在下游重新匹配。客户端事件
  （`ClientMessage::Event`）不在 ADR-1135 范围内，API 用一串 `if method == ...` 分发。
  用户要求把这些剩余位置收尾。
- 范围：只改组件内部的匹配方式与函数签名；方法名、消息方向、能力协商、worker 归属、错误码不变。

## 决策

- 客户端事件：API 在入口把事件名构造成 `Method`，先统一判断“已声明为事件且本连接已协商”，
  再按命名空间路由：`dictation`、`voice` 归 voice（收到未消费的 `Method`，自己匹配
  `dictation.stream.*` 与 `voice.audio.*`），`push.register`、`session.heartbeat` 归 metadata，
  `terminal.input` 归 terminal。其余事件与未协商的事件仍由 `validation::placeholder` 给出错误。
- terminal：`rpc::execute` 接收已消费 `terminal` 的 `&Method`。
- voice：`Connection::request` 接收已消费 `voice` 的 `&Method`；dictation 事件只拿到 `stream`
  之后的一段。
- schedule：`protocol::Operation` 是公开的封闭枚举，dispatch 在入口用 `Operation::parse` 解码一次，
  未知名称回复 `method_not_found`。`Schedules::execute`、worker 命令与待校验请求都携带
  `Operation`，`Engine::request` 对它穷尽匹配。
- provider：已解码的 `Operation` 不再转回名称。观察保护直接匹配 `Operation`；catalog 读取改用
  `provider_catalog::Query`，preset 编辑改用 `presets::Request`，二者都是封闭枚举，由执行表逐个
  映射。skills 删除整名常量，`Skills::execute` 接收未消费的 `&Method`，按 `agent.skills.<操作>`
  分段匹配。测试辅助接口仍按名称调用 catalog，内部经 `Operation::parse` 解码。
- 宿主内部命令（`AgentExecution::execute(&str)`）维持 ADR-1144 的约定。
- 后续修订：[ADR-1244](../providers/adr-1244-typed-in-process-agent-operations.md) 让 `AgentExecution::execute` 直接接收公开的 `Operation`。

## 后果与验证

组件内部不再有按完整方法名匹配的执行表；跨层传递的是已解码的枚举，新增操作时编译器要求
每个穷尽匹配给出处理。客户端事件与请求使用同一种命名空间路由。

测试覆盖：schedule 每个已声明方法都能解码为互不相同的 `Operation`，多出、缺少或未知的段
不能解码；schedule、terminal、voice、provider 现有单元测试，API 连接测试，以及 daemon 进程测试中的
push、terminal、session 与 schedule 用例通过。
