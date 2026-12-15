# Client

Client 是连到 [Host](host.md) 上的一方：Ait Desktop、移动端和 Web 界面，以及基于 SDK 的其他程序。
Host 持有全部业务数据，Client 只持有连接、订阅和一份可以随时重建的本地副本；
这份副本怎样跟上 Host 见[目录同步](directory.md)。

和其他概念不同，**daemon 一侧没有持久的 Client 记录**。Host 不登记“有哪些客户端”，
它只认识一条条已认证的连接。协议与准入规则见[连接规格](connection.md)。

客户端在本地为安装生成 P-256 密钥，分别使用浏览器的 IndexedDB、移动系统的安全存储或桌面系统密钥服务。
注册和申请访问票据时签名覆盖用途、时间和随机数。中心校验后，经 Hub 传给 Host 的访客身份才包含设备。
没有对应证明的旧安装不获得设备身份。账号设置可以查看公钥指纹并撤销其他安装。见[分享](share.md)。

## 标识

- `client_id`：客户端在 `hello` 里自报的标签，只用于诊断。它**不是身份**，不参与认证或授权，
  也不能用来把同一个客户端的多条连接关联起来。
- `connection_id`：daemon 为每条握手成功的连接新分配的标识，随连接结束而失效。
- 认证身份来自别处：本地 API 的 Bearer 令牌、浏览器的一次性票据，或者经账号在线连接时由中心断言的账号。
  在线连接时，Client 在 [Hub](hub.md) 上有自己的 access 节点，与 Host 的 serve 节点相对。

## 层次

| 层                 | 类型                                                        | 位置                                                                       |
| ------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| 握手               | `Hello`、`ServerInfo`                                       | [`model::server`](../../crates/model/src/server.rs)                        |
| 在线状态与订阅     | `SessionConnection`、`SessionSubscription`、`SessionEvents` | [`model::session`](../../crates/model/src/session.rs)                      |
| 心跳与事件种类     | `Heartbeat`、`SessionEventKind`                             | [`domain::session::protocol`](../../crates/domain/src/session/protocol.rs) |
| 访客               | `Visitor`                                                   | [`model::share`](../../crates/model/src/share.rs)                          |
| 客户端 SDK         | `DaemonClient`                                              | [`daemon-client.ts`](../../packages/client/src/daemon-client.ts)           |
| 客户端的每主机状态 | `SessionState`                                              | [`session-store.ts`](../../apps/mobile/src/stores/session-store.ts)        |

这里的 `Session*` 类型说的都是“一条客户端连接”，与 [Agent](agent.md) 无关。

## 连接上的状态

一条连接在 daemon 一侧只有三样东西，全部在内存里，断开即释放：

**协商结果。** `Hello` 给出协议版本范围、`capabilities`（客户端理解的方法）和 `required_capabilities`
（缺了就无法工作的方法）。daemon 按实际安装的能力协商，缺少任何一项必需能力就拒绝握手。
结果按**每条物理连接**分别计算，同一客户端的两条连接可以协商出不同的能力集。

**在线状态。** 客户端周期性发送 `Heartbeat`，报告设备类型、应用是否可见、最近活动时间，
以及当前聚焦的 Agent 和终端。daemon 据此判断某个客户端是否“正在看着”，
从而决定一次提醒要不要变成推送通知（见 [attention 与通知](attention.md)）。心跳是可以丢弃的快照：没有确认，队列满时允许丢掉，
超过三分钟没有心跳的连接不再算在线。连接还可以登记一个推送令牌。

**订阅。** 订阅归物理连接所有，重连后必须重新订阅。每个订阅选择若干事件种类（`SessionEventKind`，
例如 Project 更新、Agent 的 attention、权限请求、checkout 状态），其中 Workspace setup 的订阅限定到一个 Workspace。
订阅建立时先处于暂停状态，对应的 RPC 响应进入发送队列之后才激活，保证客户端先收到响应再收到事件。
暂停期间到达的事件先攒在这个订阅自己的有界队列里；激活之后事件直接进入连接的发送队列，订阅不再另外缓冲。
任何一处放不下，结束的都是整条连接而不是单个订阅：daemon 不为跟不上的客户端丢弃或重放事件，
客户端重连后重新读取并订阅。

持久的业务状态（Agent 是否需要提醒、Workspace 状态）都留在各自的记录里，不放在连接上。

## 访客

访客是经[分享](share.md)连进来的其他账号。访客连接和普通连接走同一套协议，区别在于它带着一个
`Visitor`。中心断言来访账号、所凭的分享、资源种类与标识，以及可选的设备身份。
Host 忽略中心的权限占位值，按本机授权准入，在欢迎消息中返回实际权限。

Host 在准入时把 `Visitor` 解析成这条连接能触及的范围：单个 Agent、一个 Workspace 及其目录、一个 Project 及其名下的
Workspace，或整台 Host。此后这条连接上的每个请求都受这个范围约束。`Visitor` 中的显示名和用户名只用于署名，
从不参与授权。分享被撤销时，对应的访客连接立即结束。访客能调用哪些方法见[分享](share.md#访客能做什么)。

## 客户端一侧的数据

`DaemonClient` 是 SDK 里代表“到一台 Host 的一个逻辑连接”的对象，负责握手、请求关联、订阅归属、
消息分块和重连。重连会换一条物理连接，所以 SDK 按连接代次管理订阅的恢复和清理。

界面层为每台已连接的 Host 保存一份 `SessionState`，以 `serverId` 为键。它是 Host 数据的本地副本，包括：

- 握手得到的 `serverInfo`。
- 目录：`projects`、`workspaces`、`agents`（即这台 Host 上的 [Agent](agent.md)）。
- 每个 Agent 的对话窗口、[Timeline](timeline.md) 游标和待处理的权限请求。
- 当前聚焦的 Agent 与终端，也就是心跳里上报的那两项。

因为各 Host 的标识互不相通，客户端里任何引用 Agent、Workspace 或 Project 的地方都要同时带上 `serverId`。

客户端另外长期保存的只有 Host 列表（见 [Host](host.md#客户端眼中的-host)）、账号会话和界面偏好。

## 其他接入方

以下几类也会调用 Host，但不是上面说的 Client，走的入口和授权方式各不相同：

- **MCP 调用方**：Agent 里的模型经 daemon 的 [MCP 接口](mcp.md)调用工具，凭的是注入该 Agent 会话的凭据；
  Bot 作用域内的调用方还受 Bot 权限限制。
- **Peer**：同账号下另一台 Host 的 daemon，经 Hub 的 peer 会话调用本机的部分 MCP 工具，接收方默认不接受。
- **外部平台**：消息经 [Bot](bot.md) 的 Channel 进入，从不直接成为连接。

## 不变量

- Host 上没有需要清理的客户端记录。客户端消失后，留下的只有它创建的业务记录。
- 请求的 `request_id` 只在一条连接内关联响应，不是持久的幂等键。需要幂等的操作各自定义幂等键和回执：
  输入的收据在 [Timeline](timeline.md#输入收据) 库里，创建 Workspace 与 Agent 的回执在 `creations/` 下，
  其余见[术语](glossary.md#一词多义)。
- 断线不取消已经接纳的操作。例如创建 Agent 的请求被接纳后，客户端掉线，创建照常完成并结算回执。
