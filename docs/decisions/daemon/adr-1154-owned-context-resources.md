---
id: ADR-1154
status: accepted
date: 2026-12-20
amends:
  - daemon/adr-037-daemon-model-context.md
paths:
  - crates/api
  - crates/browser
  - crates/filesystem
  - crates/metadata
  - crates/model
  - crates/provider/runtime
  - crates/relay
  - crates/schedule
  - crates/terminal
  - crates/voice
---

# ADR-1154：Context 持有 Runtime 与 Outbound，去掉生命周期参数

- 背景：ADR-037 定义的 `Context<'a>` 借用 `&'a Runtime` 与 `&'a Outbound`，其余字段均已持有
  所有权。生命周期参数因此出现在每个分发签名上，需要把输出交给后台任务时只能先 clone 再消费 Context。
  用户要求去掉这个生命周期参数，把 Runtime 改为 `Arc`。
- 范围：只改 Context 的字段类型与随之变化的签名；方法名、路由、准入、错误码与消息顺序不变。

## 决策

- `Context.runtime` 改为 `Arc<Runtime>`，`Context.outbound` 改为持有一个 `Outbound` 句柄；
  `Context` 不再带生命周期参数，各 crate 的 dispatcher 直接接收 `Context`。
- API 构造 Context 时克隆 `Shared` 中已有的 `Arc<Runtime>` 和连接的 `Outbound` 句柄
  （`Outbound` 本身由 `Arc` 与 mpsc `Sender` 组成），每个请求只多一次引用计数与一次句柄克隆。
- 需要把输出或请求 ID 交给后台任务、之后不再使用 Context 的分支直接移走字段，不再克隆；
  响应后还要发送事件的分支通过 `context.outbound` 响应和发送。
- 向下层传递时仍借用 `&Outbound`、`&Runtime`，不把所有权扩散到连接内部函数。

## 后果与验证

分发签名不再出现生命周期参数，后台任务可以直接取走 Context 的字段。分发 future 仍借用各 crate
的 `State` 与连接订阅表，因此整条分发链不会因此变为 `'static`。Context 在分发完成时释放，与原借用
对象的存续范围一致；一次性 RPC 适配器仍按请求 ID 等待响应，不依赖输出通道关闭。

测试覆盖：现有 Context 单元测试（`respond`、`workspace`、`call`）及 schedule、relay、voice、
metadata、provider、filesystem、browser、API 连接分发的单元测试通过；`clippy -D warnings` 无告警。
