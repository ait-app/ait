# Hub

Hub 是账号中心提供的在线通道。不在同一网络里的 [Client](client.md) 与 [Host](host.md) 各自向中心拨出一条
WebSocket，中心在两者之间转发。在线业务只有这一条路：Hub access → 中心 → Hub serve → daemon。

本页只写这个仓库看得到的那一半：daemon 的 serve 端点和客户端的 access 端点各自收发什么、怎么鉴权、
什么时候多开一条专用链路。中心内部如何路由不在本仓库，见 `ait-server` 仓库的 `docs/hub-protocol.md`。
生效规则见[连接规格](connection.md#在线连接hub)。

## 端点、链路、会话

- **端点**有两种角色。Client 是 **access** 端点，Host 是 **serve** 端点；两种端点都只连中心，彼此不直连。
  一个端点在 Hub 上的身份叫节点（`node_id`）。
- **链路（link）**是端点与中心之间的一条逻辑连接，由中心在 `welcome` 里分配 `link` 标识。
  链路不等于物理 WebSocket：断线后可以在宽限期内换一条物理连接续上，链路和其上的会话都还在。
- **会话（session）**是链路上复用的一条端到端通道，标识 `s` 是发起方生成的 UUID。
  一个会话就是一条业务连接：对 daemon 来说，它与一条本机 WebSocket 连接走同一套准入和分发。
- **帧（frame）**是链路上的最小单位，一帧就是一条 WebSocket Binary 消息。

协议名是 `ait-hub-v1`，路径是 `/v1/hub`。

## 层次

| 层                    | 类型                                                | 位置                                                                                                                |
| --------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| serve 帧              | `Outbound`、`Inbound`、`SessionKind`、`PayloadKind` | [`relay::hub::wire`](../../crates/relay/src/hub/wire.rs)                                                            |
| serve 链路            | `Grant`、`Status`，以及重放与续传状态               | [`relay::hub`](../../crates/relay/src/hub/mod.rs)、[`link`](../../crates/relay/src/hub/link.rs)                     |
| serve 会话            | 桥接到本机 API、下载、peer 调用                     | [`relay::hub::session`](../../crates/relay/src/hub/session.rs)                                                      |
| serve 会话压缩        | `Payload`、`inflate`                                | [`relay::hub::deflate`](../../crates/relay/src/hub/deflate.rs)                                                      |
| serve 专用链路        | `Lane`、`Tickets`                                   | [`relay::hub::bulk`](../../crates/relay/src/hub/bulk.rs)                                                            |
| 中心调用端口          | `Center`、`LinkState`、`Scope`                      | [`model::hub`](../../crates/model/src/hub.rs)                                                                       |
| serve 票据            | `HubTicket`、`BulkTickets`                          | [`host_link::types`](../../crates/host-link/src/types.rs)、[`device/http.rs`](../../bins/daemon/src/device/http.rs) |
| access 帧             | `HubOutboundHeader`、`HubInboundHeader`、`HubHost`  | [`hub/frame.ts`](../../packages/client/src/hub/frame.ts)                                                            |
| access 链路           | `HubLink`、`HubTicket`、`HubLinkState`              | [`hub/link.ts`](../../packages/client/src/hub/link.ts)                                                              |
| access 会话解压       | `inflateHubPayload`、`hubInflateSupported`          | [`hub/inflate.ts`](../../packages/client/src/hub/inflate.ts)                                                        |
| access 票据与链路编排 | `AccountSession`                                    | [`account-session.ts`](../../packages/client/src/account-session.ts)                                                |

serve 端点的实现放在 `relay` crate 里，这个名字是历史遗留：旧的 Relay 通道已经不承载业务。

## 帧格式

```text
header_len: u16 大端 | header: JSON | payload: 原始字节
```

- header 最大 4 KiB，payload 最大 1 MiB。更大的业务消息由业务协议自己分块，见
  [分块与背压](connection.md#分块与背压)。
- header 的 `t` 字段决定帧的种类，其余字段因种类而异。未知字段被忽略；access 端点连未知种类也忽略。
- payload 的含义由帧种类决定：会话帧里是被搬运的业务消息，中心调用里是参数或结果，推送里是一份快照。

## 消息类型

帧分成四组。前两组是通道本身，后两组是端点与中心之间的账号级服务，不经过对端。

**链路级**：建立、保活和结束一条链路。

| 帧             | 方向          | 用途                                                                                                                            |
| -------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `hello`        | 端点 → 中心   | 物理连接上的第一帧。声明版本 `v`、要启用的 feature 列表 `f`，续传时带 `resume{link, recv}`                                      |
| `welcome`      | 中心 → 端点   | 接受链路。给出 `link`、是否续上 `resumed`、`resume_token`、宽限期、已启用的 feature、中心支持的调用方法、链路所属账号 `user_id` |
| `ack`          | 双向          | 累计确认：对方的有序帧已收到第 `a` 号                                                                                           |
| `ping`、`pong` | access ⇄ 中心 | 应用层探活。serve 端点不发 ping，靠中心的 WebSocket ping 和空闲超时判断链路存活                                                 |
| `error`        | 中心 → 端点   | 中心结束这条链路并给出原因，例如 `replaced`（同一节点的链路被另一个进程接管）                                                   |
| `lane`         | 中心 → serve  | 提示 serve 端点去开一条专用链路，见[专用链路](#通用链路与专用链路)                                                              |

**会话级**：在链路上开、用、关一条端到端通道。两种端点用同一组帧。

| 帧       | 用途                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| `open`   | 发起会话。带会话标识 `s`、目标节点 `to`、会话种类 `k`、可选的接收窗口 `w`；payload 是会话的第一条消息                 |
| `accept` | 目标接受会话；payload 是目标的第一条回复。`za`、`z` 见[会话负载压缩](#会话负载压缩)                                   |
| `msg`    | 会话内的一条消息。`pt` 为 `text` 或 `binary`，对应被搬运的那条业务 WebSocket 消息的类型；带 `z` 时 payload 是压缩过的 |
| `close`  | 结束会话并给出 `code`                                                                                                 |
| `credit` | 流控：本端已向本地交付的累计字节数 `c`，按帧里实际携带的 payload 长度计                                               |

**中心调用**：端点调用中心自己提供的方法，与会话无关。

| 帧      | 方向        | 用途                                                    |
| ------- | ----------- | ------------------------------------------------------- |
| `call`  | 端点 → 中心 | 带调用标识 `id` 和方法名 `method`，payload 是 JSON 参数 |
| `reply` | 中心 → 端点 | 按 `id` 回答，payload 是结果或错误                      |

- serve 端点用它**发布**：分享设置、事件、目录摘要、可被 peer 调用的状态、自动化配置
  （`hub.shares.publish`、`hub.events.publish`、`hub.directory.publish`、`hub.peers.publish` 等）。
- access 端点用它**订阅和查询**账号级数据：推送注册、跨 Host 的事件订阅、Project／Workspace／Agent
  的目录列表、分享与群组（方法清单见 [`hub/account.ts`](../../packages/client/src/hub/account.ts) 的
  `HUB_ACCESS_METHODS`）。
- 只有中心在 `welcome.center_methods` 里声明过的方法才会被调用。调用以业务回复为完成，传输层的 `ack` 不算。
- 发布一轮结束的 attention 或一条权限请求时，Host 用 `userId`、`groupId` 告诉中心这一轮是谁的输入触发的
  （见 [Timeline](timeline.md#输入发送人)）；所有者用 `welcome.user_id`。中心只在能确认这个人确实经某个分享
  访问这台 Host 时才给事件标注，否则当作没说。旧中心不认识这两个参数，所以只对 `welcome` 带了 `user_id` 的中心发送。

**状态与推送**：单向的账号级通知。

| 帧                         | 方向          | 用途                                                              |
| -------------------------- | ------------- | ----------------------------------------------------------------- |
| `state`                    | access → 中心 | 上报本端是否可见，以及当前聚焦的 Host、Agent 或终端               |
| `hosts`                    | 中心 → access | 账号下的 Host 列表与在线状态，全量快照或按版本号 `ver` 递增的增量 |
| `groups`、`share_presence` | 中心 → access | 账号所在的群组，以及别人分享给本账号的资源                        |
| `event`                    | 中心 → access | 某台 Host 发布的一条事件，带订阅标识 `sub` 和业务游标 `cursor`    |
| `desktop`                  | 中心 → access | 远程桌面的信令                                                    |
| `share_status`             | 中心 → serve  | 本 Host 已发布分享的授权结果变化                                  |

### 有序帧与无序帧

`open`、`accept`、`msg`、`close`、`call`、`reply` 和各种推送带序号 `seq`，每条链路的每个方向各有一个序号空间。
它们会被确认，断线后未确认的会重放，重复到达的按序号丢弃。

`hello`、`welcome`、`ack`、`ping`、`pong`、`error`、`credit`、`lane`、`state` 不带序号，丢了不重放：
它们要么只对当前物理连接有意义，要么携带的是累计值或最新值，下一帧自然覆盖。

`event` 的 `cursor` 是业务游标，与 `seq` 无关：链路重建后序号从头开始，订阅方凭游标补读。

## 会话种类

`open` 的 `k` 决定这条会话搬运什么。缺省是 `rpc`；serve 端点遇到不认识的种类以 `unsupported` 关闭。

| `k`        | 谁发起               | `open` 的 payload  | 之后的消息                                                                     |
| ---------- | -------------------- | ------------------ | ------------------------------------------------------------------------------ |
| `rpc`      | access               | 业务握手的 hello   | `accept` 带回 daemon 的握手应答，此后原样搬运业务 WebSocket 的文本与二进制消息 |
| `download` | access               | 一次性的下载 token | daemon 发响应头、二进制分块和结束标记，接收方写完文件后回一条完成确认          |
| `peer`     | 另一台 Host 的 serve | 版本声明 `{"v":1}` | JSON 请求与回复，见 [peer 会话](connection.md#跨主机-peer-会话)                |

也就是说，Hub 并不理解业务。`rpc` 会话里跑的就是与本机 WebSocket 完全相同的协议，握手、能力协商、
订阅都在会话内部照常进行；Hub 只负责把消息按顺序送到。

中心在转给 serve 端点的 `open` 上附加调用方的身份，daemon 据此决定准入：

- 什么都不带：账号所有者自己的会话。
- `visitor`：经分享来的访客会话。access 端点在 `open` 里用 `share` 指明凭哪条分享，中心核实后换成 `visitor`。
- `service`：中心自己发起的服务会话，目前只有 `automation`。
- `peer`：发起 peer 会话的那台 Host 的身份。

## 鉴权

鉴权分三步，每一步用的凭据都不一样。

**一、取得票据。** 开一条新链路需要一张中心签发的一次性票据（64 位十六进制）。两种端点请求的是同一个接口
`POST /v1/node-sessions/{id}/hub-tickets`，凭的身份不同：

- serve：Host 先凭[机器授权](host.md#在线发布状态)注册节点，得到节点会话（`host_link::Session`）。
  之后用机器的访问 JWT 请求票据，请求体是 `{"ep":"serve"}`。
- access：用户登录后，这台设备注册成账号下的一个 access 节点，同样得到节点会话。
  之后用用户的登录凭据请求票据，请求体是 `{"ep":"access"}`。

注册节点的响应通常已经附带第一张票据，注册后的首次连接直接用它，不必再请求一次。
票据的响应同时给出中心支持的 `hub_features`；缺少本端必需的 feature 时直接失败，不降级建链。

**二、建立链路。** 端点向中心的 `/v1/hub` 发起 WebSocket，票据放在 `Authorization: Bearer` 请求头里；
浏览器不能设置请求头，改用子协议 `ait.ticket.<票据>`。中心以 401 或 403 拒绝升级表示凭据无效，
端点不会拿同一份凭据重试。连接建立后端点发 `hello`，中心回 `welcome`；
`welcome.f` 没有包含全部必需的 feature 时端点主动放弃这条链路。

**三、续传。** `welcome` 带回一个 `resume_token`。物理连接断开后，端点在宽限期内重新拨号，
这次出示的是 `resume_token` 而不是新票据，并在 `hello.resume` 里报出链路标识和已收到的序号。
`welcome.resumed` 为真表示续上了，双方重放未确认的帧；为假表示中心已经丢弃旧链路，
此前的会话全部作废，这是一条全新的链路。access 端点用 `resume_token` 连续失败两次后改用新票据。

链路建立以后，**会话不再单独出示凭据**。链路已经证明了节点身份，谁能向谁开会话由中心裁决：
同一账号下的节点之间可以，持有有效分享的访客可以。Host 信任中心附在 `open` 上的身份（上一节），
但仍然自己执行约束：访客能触及的范围由 Host 在准入时解析并持续校验，见 [Client](client.md#访客)。
下载另有一层：`download` 会话必须出示一张先前经 RPC 向这台 Host 申请的一次性下载 token，
访客的 token 只对申请它的那个访客有效。

所有对外可见的状态（serve 的 `Status`、access 的 `HubAccountSnapshot`）都不含票据、`resume_token` 或节点凭据。

## 通用链路与专用链路

一个端点平时只有一条 **main** 链路。文件下载会另开一条 **bulk** 链路，
目的只有一个：不让大文件的数据排在同一条连接的 RPC 前面。

| 内容                                         | main | bulk |
| -------------------------------------------- | ---- | ---- |
| `rpc` 会话（全部业务 RPC、订阅、终端、上传） | ✓    |      |
| `download` 会话                              | 退路 | ✓    |
| `peer` 会话                                  | ✓    |      |
| 中心调用 `call`／`reply`                     | ✓    |      |
| `state`、`hosts`、`event` 等状态与推送       | ✓    |      |
| 节点会话的租约                               | ✓    |      |

bulk 链路是一条完整的 Hub 链路，有自己的票据、`link` 标识、序号空间和续传，
但它声明的 feature 恰好只有 `credit` 和 `download`，上面只允许开 `k:"download"` 的会话。

两种端点开 bulk 链路的时机不同：

- **access 端点主动开。** 第一次下载时，客户端以 `{"ep":"access","lane":"bulk"}` 请求一张 bulk 票据并建链，
  之后并发的下载共用它。它最多等 5 秒；连不上就把这次下载开在 main 链路上，并在一段时间内不再尝试 bulk。
  bulk 链路上的会话已满时同样退回 main。60 秒没有会话后 bulk 链路自行关闭，下次下载再开。
- **serve 端点被动开。** daemon 的 main 链路只有在拿得到 bulk 票据时才声明 feature `bulk`。
  中心需要时在 main 链路上发一帧 `lane{lane:"bulk"}`，daemon 收到后以 `{"ep":"serve","lane":"bulk"}`
  请求票据并开第二条链路，同一时刻最多一条。中心认为它空闲时以 `idle` 关闭；main 链路结束时它也结束。
  开不成只记日志：中心等不到 bulk 链路时会把下载会话发到 main 链路上。

所以“下载走 bulk”是尽力而为的优化，不是必经之路：两端的 main 链路都能承载下载会话。

access 端点还可能有第三种链路。中心拆成多个数据面时，到其他数据面所服务的 Host 的会话开在一条通往该数据面的
main 链路上；这种链路不上报 `state`、不订阅分享，空闲 60 秒关闭，并且那些 Host 的下载不走 bulk。

## 会话负载压缩

`rpc` 会话里的大消息（文件内容、diff、提交列表、握手应答）可以压缩后搬运。压缩在会话层、端到端：
发送端点压缩 payload，接收端点解压，中心照旧只读 header、原样转发 payload，不解压也不重新压缩
（[ADR-1002](../decisions/daemon/adr-1002-websocket-frame-compression.md)）。

- **feature `deflate`。** 可选，只用于 main 链路；bulk 链路声明它会被中心以 `invalid_hello` 拒绝。中心在 `hub_features` 里通告它，端点才在 `hello.f` 里声明；
  `welcome.f` 回显后才启用。任何一步缺了，链路照常建立，收发的字节与没有这个 feature 时相同。
  access 端点还要求运行时有 `DecompressionStream("deflate-raw")`：浏览器、Electron 和 Node 有，
  React Native（Hermes）没有，所以手机 App 的会话不压缩。
- **每个会话协商一次。** access 端点在 `rpc` 会话（含访客会话）的 `open` 里带 `za: true`，表示它能解压。
  中心只把 `za` 转给同样启用了 `deflate` 的 serve 链路。daemon 收到后在 `accept` 里也带 `za: true`。
  `download`、`peer` 会话和中心自己发起的会话不协商。
- **`z: true` 标记压缩过的 payload。** 它出现在 `accept` 和 `msg` 上，只发给声明过 `za` 的一方；`open` 的 payload 从不压缩。
  payload 是一条完整的 raw DEFLATE 流（RFC 1951），每帧独立，帧与帧之间不共享上下文，所以重放、去重都不受影响。
  `pt` 描述的是解压后的消息类型。
- **谁压缩。** daemon 压缩不小于 1 KiB、压缩后严格变小的 `accept` 和 `msg` payload（level 3），其余原样发送。
  access 端点目前只解压、不压缩；daemon 已能解压，将来的客户端可以直接启用。
- **上限和坏帧。** 解压结果不得超过 payload 上限（1 MiB），边解压边计数，超过即停。流损坏、流后有多余字节、超限、
  或会话没有协商却收到 `z`，只结束这一个会话：daemon 以 `invalid_message` 关闭，access 端点以 `failed` 关闭；
  链路和其它会话不受影响。中心不转发发给未声明 `za` 一方的 `z` 帧，并以链路级 `error` 结束发送它的那条链路。
- **流控按线上字节计。** 窗口 `w` 和累计 `credit` 都按帧里实际携带的 payload 长度计，也就是压缩后的长度。
- **顺序。** access 端点的解压是异步的：一旦有帧在解压，同一链路上之后到达的有序帧都排在它后面，按到达顺序交付，
  `close` 不会越过尚未交付的消息。序号、确认和去重仍在帧到达时完成。

## 可靠性、流控与限额

- **确认与重放。** 接收方定期发累计 `ack`。发送方保留未确认的有序帧以备续传重放，上限 8 MiB；
  到达上限后暂停从本地会话读取，直到对方确认。
- **流控。** 会话的 `open` 带接收窗口 `w` 时这条会话受流控，对方在 `accept.w` 里给出自己的窗口。
  每一方最多发出“对方最新的累计 `credit` 加上对方窗口”那么多字节。窗口最大 1 MiB，
  恰好容得下一条最大的消息。客户端发起的会话都声明窗口。
- **会话数。** 每条链路最多 16 个普通会话；peer 会话另算，发起和接受各最多 8 个。
- **中心调用。** 同时最多 16 个，合计 2 MiB，30 秒超时；超时的调用结果未知。
- **重连。** 续传按指数退避，上限 8 秒。serve 端点收到 `replaced` 后让出 5 分钟再接管，
  避免两个进程争抢同一个节点。

## 租约与状态

节点会话是一份有期限的租约。链路存在期间（在线或续传中）由中心续租，daemon 不再经 HTTP 续租；
链路不存在时才由 `host-link` 自己续。这是 feature `lease` 的含义。

各层暴露的状态：

- serve：`Status`，包含是否在线、是否正在连接、当前 `link`、最近的失败和中心给出的拒绝原因。
- 中心调用：`LinkState`，包含当前的发布范围 `Scope`（中心地址加节点会话）和中心声明的方法。
  发布范围变了，旧范围下排队的数据不会发给新的中心或新的节点会话。
- access：`HubLinkState`，取值为 `stopped`、`connecting`、`online`、`reconnecting`、`unavailable`。

## 容易混淆的名称

- **会话**：Hub 会话是链路上的一条通道；节点会话（`host_link::Session`）是租约；
  原生会话属于 Provider，由 [Agent](agent.md) 持有。三者无关。
- **lane**：Hub 的 lane 指 `main` 或 `bulk` 链路；运行时的 lane 是每个 Agent 的串行执行通道；
  本机连接的“四条 lane”是单连接模式下的出站队列。
- **链路与连接**：链路是逻辑的，物理 WebSocket 可以换；“新链路”意味着会话全部作废，“续传”不是。
- **调用**：`call`／`reply` 是端点对中心的调用；业务 RPC 是 `rpc` 会话内部搬运的消息，中心不解释。
- **票据、token**：Hub 票据开链路，`resume_token` 续链路，下载 token 授权一次文件读取，
  JWT 用来向中心的 HTTP 接口证明身份。四者不能互换；本机浏览器认证用的一次性票据又是另一种，与 Hub 无关。
- **Relay**：`relay` crate 现在实现的是 Hub serve 端点；客户端连接方式 `accountRelay` 走的也是 Hub。
