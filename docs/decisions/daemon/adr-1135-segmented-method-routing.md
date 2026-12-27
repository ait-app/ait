---
id: ADR-1135
status: accepted
date: 2026-12-19
amends:
  - daemon/adr-093-consumable-request-context.md
paths:
  - crates/api
  - crates/bot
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

# ADR-1135：按方法名分段逐级路由请求

- 修订说明（2026-12-27）：0.4.0 已移除 Relay 控制 RPC 及 `/api/relay/control`，机器授权和断开使用 `publication.*` 或 `/api/device/authorization`。见[授权与发布](../../architecture/connection.md#授权与发布)。

- 后续修订：[ADR-1162](adr-1162-segmented-events-and-closed-operations.md) 让客户端事件同样按命名空间路由。
- 背景：ADR-093 让每个入口依次尝试 `&mut Option<Context>`，各入口再用完整方法名列表或
  `METHODS` 成员判断是否处理。同一归属因此在声明、入口判断和执行分支里各写一遍，
  未匹配的请求最坏要经过全部入口。用户要求方法名在请求进入系统时就拆分一次，由独立结构承载，
  从 `Context` 中拿出来，再按前缀逐级分配，不在底层整串匹配，并推广到整个系统的 dispatch。
- 范围：修订 ADR-093 的分发方式与 `Context` 的内容；方法名、消息方向、capability 协商、校验顺序、
  worker 归属和跨能力收尾不变。

## 决策

### 入口拆分与 `Method`

`model::methods::Method` 持有完整方法名和一个“已消费位置”。`Method::new` 在请求进入系统时
（API 校验通过、构造 `model::Request` 时）去掉 `.request` 后缀，只拆分这一次：

- `split()` 返回尚未消费的第一段和其余部分；
- `rest()` 消费一段，交给下一级；
- `path()` 是尚未消费的部分，`as_str()` 始终是完整名称，用于日志、准入、guest 策略和仍按全名
  匹配的 service。

`model::Request { id, method, params }` 只是入口形态，`into_parts()` 把它拆成 `Method` 和
`model::Payload { id, params }`。`Context.request` 改为 `Payload`，不再携带方法名；方法与
`Context` 并列传递，`Context::call`／`rpc` 也显式接收方法，并把 `&Method` 交给业务操作。

### 逐级路由

API 只按命名空间（必要时加第二段）选出唯一所属组件：工作区带 Agent 创建、工作区／Project／
worktree 归档、share 与 rules、publication（安装发布控制时也接管 `relay.stop`）、relay、schedule、
bot、browser、voice、filesystem（`checkout`、`directory`、`file`、`forge`、`fs`、`github`）、
provider（`agent`、`provider`）、terminal，其余基础连接、daemon、server、session、project、
workspace 等命名空间归 metadata。没有所属组件的命名空间返回 `not_implemented`。

各 crate 的 `dispatch(method, context, …)` 返回投递错误 `QueueError`。只拥有一个命名空间的组件
（relay、schedule、browser、voice、terminal）收到已消费命名空间的 `Method`；跨多个命名空间的组件
（filesystem、provider、metadata、bot 等）收到完整 `Method`，自己消费。每一级 `match method.split()`
选择分支，再把 `method.rest()` 交给下一级；filesystem 的 checkout 执行函数接收 `checkout` 之后的
位置，forge、files 从根段匹配。所属命名空间下的未知方法按原请求 ID 回复 `method_not_found`，
由于校验已拒绝未注册名称，正常请求不会到达这里。

删除 `DispatchError`、`Context::assert_unhandled`、`methods::namespace` 和各入口重复的完整方法名
列表；`METHODS` 只用于能力发现、协议校验和 worker 选择，不再决定执行分支。

## 后果与验证

新增方法只需在所属组件声明并在对应分段下加一个分支；新增命名空间还需在 API 路由中登记。
方法名只在入口分配一次，路由过程不再分配内存，`rest()` 只移动位置。bot、provider 与 metadata 的组件内部执行表
也已按同一方式分段（[ADR-1144](adr-1144-segmented-service-tables.md)）。

测试覆盖：`Method` 去后缀与逐段消费；每个已声明请求都路由到声明它的组件并且不落到
`method_not_found`；未知命名空间没有所属组件并只回复一次 `not_implemented`；`relay.stop` 随发布
控制切换归属；工作区组合请求先于 metadata；投递失败立即传播。daemon 进程测试继续验证完整
WebSocket 路径。
