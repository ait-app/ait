# 连接与传输现行规格

本页列出 daemon 的 HTTP/WebSocket 协议、准入、背压、Hub 在线连接、机器授权、本地入口和客户端 SDK
协议归属中当前生效的规则。每条规则均已对照现有代码；决策背景与修订历史见所引 ADR，
修改传输代码前应先确认不违反本页规则。组件总览见[当前架构](README.md)。

## 远程桌面

远程桌面的双方都是登录同一账号的 macOS 或 Linux Ait Desktop。控制端通过主 Hub 账号连接发现其他在线 Desktop 的 access 节点，按节点标识选择被控端。Hub 核对账号和节点身份，将 WebRTC 信令交给双方已认证的 access 连接。无须发布主机、配对或启动 daemon。控制端为目标节点申请临时 ICE 配置。Hub 将中心为被控端单独签发的配置随提议送达。视频和键鼠事件通过 WebRTC 直连或经 TURN 中继传输。

被控端 Electron 同时只接受一个待批准或正在共享的会话。默认每次查看或控制均须在本机批准。仅在当前无请求或会话时，用户可在被控端权限设置中开启本机的无人值守访问。开启后，同一账号下的其他桌面客户端可请求查看或控制主显示器或系统 portal 选定的屏幕。控制会话需要确认输入目标与捕获显示器一致。

任一端停止、账号信令连接失效、被控端锁屏或休眠时结束共享并释放按键。关闭无人值守访问会立即结束以该方式发起的请求或会话。解锁或唤醒后需重新发起连接。见 [ADR-336](../decisions/clients/adr-336-remote-desktop.md)。

## 协议与握手

- 连接 envelope、协议版本、错误码、ID 校验和公开预算归 `model::server`；方法名称与消息方向
  由各组件以 `model::methods::MethodSpec` 声明，API 汇总并拒绝重复声明，不存在中心方法目录
  （[ADR-111](../decisions/daemon/adr-111-domain-values-and-server-protocol.md)、
  [ADR-095](../decisions/daemon/adr-095-component-method-declarations.md)）。
- 每条物理连接的首条消息必须是 `hello`，当前限时 10 秒；否则 daemon 发送无 `request_id` 的
  `invalid_message` 后关闭。协议主版本须为 1，缺少任一 `required_capabilities` 时拒绝握手；
  成功后返回 `server_info`，包含新的 `connection_id` 与本连接协商结果
  （[daemon 手册](../operations/daemon.md#websocket-与能力)）。
- `info.capabilities` 是全部组件声明的方法加 `connection.single.v1`，`implemented_capabilities`
  含全部功能 crate 声明的方法、基础连接方法及 relay、publication、shares 方法，不随宿主组装变化；行为差异用 `features`
  表达，不新增方法名（[ADR-100](../decisions/daemon/adr-100-crate-level-service-installation.md)、
  [ADR-108](../decisions/daemon/adr-108-relay-rpc-and-metadata-connection-methods.md)）。
- 单连接模式的 hello 通常回显整份 `info.capabilities`，因此能力提议预算
  `model::server::single::MAX_CAPABILITIES` 必须大于当前方法目录；超出预算按 `invalid_message`
  拒绝握手。普通分拆连接的每通道提议上限仍为 64
  （[ADR-282](../decisions/daemon/adr-282-single-connection-capability-budget.md)）。
- 请求校验顺序固定：未知名称 `method_not_found`，方向错误 `invalid_message`，未协商
  `unsupported_capability`，已声明但未安装 `not_implemented`。`server.status.unsubscribe` 沿用
  `server.status.subscribe` 的协商（[ADR-026](../decisions/daemon/adr-026-canonical-paseo-websocket-surface.md)、
  [ADR-095](../decisions/daemon/adr-095-component-method-declarations.md)）。
- `request_id` 只关联本连接内的响应，非空、最多 128 字节且不含控制字符，不是持久幂等键；
  幂等键由具体创建或发送方法定义（[daemon 手册](../operations/daemon.md#websocket-与能力)）。
- 订阅归物理连接所有，断开即释放，重连须重新订阅；`subscription.release.request` 幂等。
  单连接模式下释放请求经各 worker 的独立清理队列，当前操作结束后优先执行，全部实际释放才返回响应。
  清理最多 32 个在途操作，不争抢普通业务队列；客户端按连接代次保留任务，专用退避最多等待 60 秒，
  到期才对同一连接触发一次受控重连，旧代清理不得影响新连接
  （[daemon 手册](../operations/daemon.md#websocket-与能力)、
  [ADR-108](../decisions/daemon/adr-108-relay-rpc-and-metadata-connection-methods.md)、
  [ADR-313](../decisions/daemon/adr-313-connection-cleanup-and-sampling.md)）。

## HTTP 入口与鉴权

- 全部路由先校验 `Host` 与 `Origin`；除 `/healthz`、`/readyz` 及文件下载、终端活动上报等自带
  凭据的内部入口外，均要求 Bearer。重复的认证头返回 400；URL 查询参数一律拒绝，只有使用一次性
  token 的 `GET /api/files/download` 例外（[daemon 手册](../operations/daemon.md#http-与浏览器认证)）。
- 浏览器以 Bearer 和已允许的 Origin 调用 `POST /v1/auth/ws-ticket`，得到 30 秒有效、绑定 Origin、
  单次使用的票据，再以 `ait.ticket.<ticket>` 子协议升级 `/v1/ws`；长期 Bearer 不进入 URL 或子协议。
  额外页面来源只接受显式配置的规范 HTTP loopback origin
  （[ADR-049](../decisions/clients/adr-049-app-rust-browser-transport.md)）。
- `/api/files/download` 的 GET 与 OPTIONS 复用同一来源校验，向已允许的 Origin 返回精确 CORS；
  仅允许 GET 与 Authorization 请求头，不允许 cookies/credentials。预检与被拒绝的来源不消费
  一次性 token，真实 GET 继续校验原有 grant/visitor binding；此限定扩展见
  [ADR-239](../decisions/providers/adr-239-persisted-timeline-export-downloads.md)。
- 本机 WebSocket 只接受所有者连接，带旧 `x-ait-guest` 请求头的升级一律返回 403。
  访客只能从进程内 Hub 桥准入，见 [ADR-1042](../decisions/daemon/adr-1042-hub-collaboration.md)。
  访客的分享停止准入时，其连接立即结束（[ADR-208](../decisions/daemon/adr-208-workspace-share-guests.md)）。
- WebSocket 单条消息与单帧上限均为 `MAX_MESSAGE_BYTES`（1 MiB），超出部分只能走分块协议；
  实际预算在 `server_info.limits` 公布（[ADR-098](../decisions/clients/adr-098-acknowledged-client-chunks.md)）。
- `/v1/ws` 只在传输层压缩：来源地址不是回环、且 HTTP/1.1 握手提出可接受 offer 的客户端协商 `permessage-deflate`，
  应答固定为 `server_no_context_takeover; client_no_context_takeover`，每条消息独立压缩。daemon 只压缩不小于 1 KiB、
  不超过帧上限且压缩后变小的完整数据帧。回环来源、未提出扩展或 offer 带 `server_max_window_bits` 的客户端按未压缩连接处理，
  握手与帧行为不变；应用协议没有压缩开关。1 MiB 上限对线上帧和解压后的消息分别生效，超限、非法帧与未压缩连接走同一条
  tungstenite 错误路径。Hub 会话另在会话层压缩，见[在线连接](#在线连接hub)
  （[ADR-1002](../decisions/daemon/adr-1002-websocket-frame-compression.md)）。

## 准入与分发

- 每个业务连接在升级前取得准入：draining 时返回 503，同时连接数达到 `MAX_CONNECTIONS`（64）时
  返回 429。`/readyz` 在 draining 时同样返回 503（[daemon 手册](../operations/daemon.md#http-与浏览器认证)）。
- 校验通过的请求在入口把方法名拆成 `model::methods::Method`，一次拆分、逐级消费；`Context` 携带
  `Payload`（请求 ID 与参数）、`Arc<Runtime>` 与连接的 `Outbound` 句柄，不带生命周期参数
  （[ADR-1154](../decisions/daemon/adr-1154-owned-context-resources.md)），方法与它并列传递。API 按命名空间（必要时加第二段）选出唯一所属组件，
  crate 内每级用 `method.split()` 选择分支，再把 `method.rest()` 交给下一级；组件内部的业务执行表
  同样逐段匹配，不再整串比较方法名，跨层传递已解码的封闭操作枚举（[ADR-1144](../decisions/daemon/adr-1144-segmented-service-tables.md)、
  [ADR-1162](../decisions/daemon/adr-1162-segmented-events-and-closed-operations.md)）。所属命名空间下的未知方法回复
  `method_not_found`，没有所属组件的命名空间回复 `not_implemented`；业务错误只响应一次，投递失败立即传播
  （[ADR-1135](../decisions/daemon/adr-1135-segmented-method-routing.md)，修订
  [ADR-093](../decisions/daemon/adr-093-consumable-request-context.md)）。
- 建立连接时按协商的能力设置 Provider 连接的 `with_ticket_origins`：没有协商 `bot.ticket.answer.request` 的旧客户端，
  其 `agent.timeline.get`／`search` 结果中 Bot 工单输入（`ticket_pull`、`ticket_answer`）的用户消息不带 `origin`，
  因为旧客户端封闭的来源 schema 会使整页失败；新客户端的来源 schema 把未知种类降级为 `other`。
  标志按每条物理连接自己协商的能力计算：分连接模式下时间线在第 0 条连接、`bot.ticket.answer.request` 在第 3 条，
  所以退回分连接的新客户端在分页时间线中也看不到这两种来源（实时事件仍带）。hello 的 `client_id` 只是诊断标签，不能用来在连接之间共享标志，
  第 0 条连接已有 64 个能力（分连接上限），因此这是已记录的限制
  （[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 13 节）。
- 客户端事件同样在入口构造 `Method`：已声明为事件且本连接已协商的事件按命名空间路由，`dictation`、`voice`
  归 voice，`push.register` 与 `session.heartbeat` 归 metadata，`terminal.input` 归 terminal；其余事件按校验结果回复错误
  （[ADR-1162](../decisions/daemon/adr-1162-segmented-events-and-closed-operations.md)）。
- hello 的 `required_capabilities` 含 `connection.single.v1` 时，一个 socket 承载四个有界 worker
  （默认、终端与语音、文件与长耗时操作、Provider）。worker 按所属 crate 的方法声明选择，只负责
  并发与订阅隔离，worker 内仍走同一分段路由（[ADR-1135](../decisions/daemon/adr-1135-segmented-method-routing.md)）。
- 单连接每个 worker 队列容量为 16，组内保持顺序。RPC 超出队列时返回可重试的
  `resource_exhausted`，不自动重放。队列满时允许丢弃活动快照 `session.heartbeat`，其他事件、
  响应或二进制帧无法入队时结束连接。`connection.ping` 在路由层直接回答，不等待业务 worker。
  （[ADR-120](../decisions/daemon/adr-120-single-connection-startup-admission.md)、
  [ADR-291](../decisions/daemon/adr-291-best-effort-activity-heartbeats.md)）
- Provider 的普通原生执行与 Timeline 请求在 worker 内按接收顺序完成有界接纳，响应由受追踪的
  任务独立投递；等待慢速原生操作不阻塞后续 Provider 查询或订阅释放。`agent.create.request` 与
  带初始 Agent 的 `workspace.create.request` 同样只占用接纳路径：原生会话启动在工作区预配完成后
  由受追踪任务等待，期间 metadata worker 继续处理目录与列表读取，掉线不取消已接纳的创建。
  同一 Agent 的修改仍由 [Provider 执行器](provider.md)保序，连接所有的订阅状态仍由所属 worker 管理。
- 已接纳 RPC 的 `Context.call` 排队等待共享短任务额度（3 个）；直接 `Runtime.run` 在额度用尽时拒绝。
  等待可被停机取消，已开始的阻塞任务在客户端断线后仍被追踪完成
  （[ADR-134](../decisions/daemon/adr-134-admitted-rpc-job-waiting.md)）。

## 分块与背压

- 每条连接的出站队列最多 256 条、4 MiB（含正在写出的帧），入队失败即结束该连接；单连接模式的
  四条 lane 公平轮转并共享同一预算。WebSocket 写出超过 5 秒结束连接；进程内 Hub 会话无写超时，
  依靠会话 credit 与有界队列背压（[ADR-120](../decisions/daemon/adr-120-single-connection-startup-admission.md)、
  [ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)）。
- daemon 以 feature `client-message-chunks-v1` 宣告分块。超过 1 MiB 的 JSON envelope 以 `0x30`
  二进制帧发送，每块最多 256 KiB，每条连接同时只组装一条消息；收到 `connection.chunk.ack`
  后才发下一块。完整消息最多 64 MiB，60 秒绝对期限，全 daemon 组装预算 256 MiB，断线不重放
  （[ADR-098](../decisions/clients/adr-098-acknowledged-client-chunks.md)）。
- 文件上传帧使用 `0x40`–`0x42`，daemon 处理后返回 `connection.upload.ack {requestId, opcode}`；
  旧 opcode `0x10`–`0x12` 仍被接受但不确认（[ADR-098](../decisions/clients/adr-098-acknowledged-client-chunks.md)）。

## 在线连接（Hub）

中心只按资源和受众路由，线上权限字段固定为 `operate`。单会话分享需要 `agent-shares-v1`，
限定设备需要 `verified-clients-v1`。访客握手报告 Host 本机的 `share_permission` 和可用的方法，
每个请求仍按当前主机时间与目标复查。权限修改会结束原有连接。见[分享](share.md)。

- 官方账号的身份和已保存的 Host 记录跨大陆、海外入口共享。新登录的自动入口通过免登录的地区推荐选择，
  手动选择独立保存。单次浏览器登录绑定所选入口。已登录客户端切换官方入口时保留用户凭据并重新注册链路，
  自建服务仍用自己的服务地址识别。Web 延续站点同源账号链路。见
  [ADR-318](../decisions/clients/adr-318-official-service-entry.md)。
- daemon 首次需要在线发布时自主探测官方入口。本次运行的机器请求共用选定入口，
  Hub 连接使用签发对应 serve 票据的入口。见
  [ADR-319](../decisions/daemon/adr-319-daemon-official-entry.md)。
- 在线业务只经 Hub access → 中心 → Hub serve → daemon，没有传统 Relay、Yamux 或其他回退。
  客户端最多等待 Hub 就绪 5 秒；链路不可用、中心不匹配或目标无 serve 节点时明确失败，由既有重连处理
  （[ADR-204](../decisions/clients/adr-204-hub-only-online-business-transport.md)，修订
  [ADR-074](../decisions/clients/adr-074-account-host-relay.md)、
  [ADR-180](../decisions/daemon/adr-180-hub-serve-endpoint.md)）。
- Hub `rpc` 会话的 payload 端到端压缩：三方都启用可选 feature `deflate` 且 access 端点在 `open` 里声明 `za` 时，
  daemon 把不小于 1 KiB、压缩后变小的 `accept` 和 `msg` payload 作为独立的 raw DEFLATE 流发送（`z`），客户端解压；
  中心原样转发。窗口与 `credit` 按压缩后的字节计，解压结果仍受 1 MiB 上限约束，坏帧只结束所在会话。
  没有 `DecompressionStream` 的客户端（React Native）、旧中心和旧端点不参与，收发的字节不变。规则见
  [Hub 规格](hub.md#会话负载压缩)（[ADR-1002](../decisions/daemon/adr-1002-websocket-frame-compression.md)）。
- Host 端每个 Hub 会话由 API 在进程内服务，与本机 WebSocket 共用 `serve_frames`、连接准入和访客
  约束，不再拨本地 WebSocket；访客身份直接传入，不经 `x-ait-guest` 请求头
  （[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)，修订
  [ADR-180](../decisions/daemon/adr-180-hub-serve-endpoint.md)、
  [ADR-208](../decisions/daemon/adr-208-workspace-share-guests.md)）。
- 直接分享沿用同一访客连接。AIT 使用当前平台的账号会话向中心签发邀请，桌面端通过主进程执行该请求
  （[ADR-316](../decisions/clients/adr-316-ait-share-invitations.md)）。
  中心保存已接受邀请的接收人，并随授权变化推送 `share_status`。
  daemon 继续校验分享身份、资源范围及 `denied`。旧中心拒绝含直接分享的发布时，daemon 在当前逻辑链路
  仅发布群组分享，建立新逻辑链路时再尝试发布完整列表
  （[ADR-315](../decisions/daemon/adr-315-direct-share-recipients.md)）。
- daemon 的 serve 链路始终声明 `lease`、`credit`、`download`，能取得 bulk 票据时再声明 `bulk`；
  中心未声明或未启用其中任一项时链路失败，不降级。客户端要求中心 `hub_features` 含全部六项，
  `welcome.f` 不完整也拒绝（[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)）。
  可选 feature `peer` 不在这六项之内，见[跨主机 peer 会话](#跨主机-peer-会话)；可选 feature `redirect` 见下文跨数据面一条。
- 中心拆成多个数据面（DP）时，`hub_features` 含 `redirect` 的中心让 main access 链路声明它；`welcome.f` 含它时，
  `hosts` 把其它 DP 服务的 Host 列为在线并带 `dp`、`hub_url`、`center`。到这类 Host 的会话在一条到该 DP 的 access 链路上打开：
  票据仍向账号 center 申请，连接 `hub_url`；该链路不上报 `state`、不订阅分享，60 秒无会话即关闭。
  应用回到前台时各链路独立探测。首次握手前取消会话会丢弃待发的 `open`，连接失败时等待的会话立即失败。
  accept 之前收到 `close{code:"redirect"}` 时，会话转到 `redirect.center` 的链路并以原业务 hello 重发 `open`；
  同一节点、`epoch` 不回退、不指回拒绝方，至多三次，否则以 `redirect` 关闭。其它 DP 的 Host 的下载不经 bulk 链路
  （[ADR-314](../decisions/clients/adr-314-hub-cross-dp-routing.md)）。
- Hub 会话独立于物理链路：断线后用 `resume_token` 在中心宽限期内续传，未确认重放缓冲上限 8 MiB，
  缓冲满时暂停读取本地会话；续连按 250 ms 至 8 s 退避。收到中心 `replaced` 后让出 5 分钟再接管
  （[ADR-180](../decisions/daemon/adr-180-hub-serve-endpoint.md)、
  [ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)）。
- 访问链路按中心给出的 `pingMs`（默认 20 秒）发应用层 ping，15 秒无 pong 即断开物理连接并续传；
  回到前台时的探活只等 3 秒（[ADR-180](../decisions/daemon/adr-180-hub-serve-endpoint.md)）。
- Hub 链路存在（在线或续传中）时由中心续租，daemon 不发 HTTP renew；链路不存在或刚轮换 JWT 时
  才 renew（[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)）。
- daemon 只以 Hub `k:"download"` 会话提供下载，在中心提示后走独立 bulk 链路；daemon 不再建立
  `/v1/relay/control` 或下载 Relay（[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)）。
- 客户端的在线下载同样只开 Hub 下载会话，bulk 链路不可用时退回 main 链路，没有其它路由：Hub 链路未就绪
  （最多等待 5 秒）、Host 不在线、`hosts[].f` 不含 `download` 或会话以 `unsupported` 关闭时下载失败并说明原因，
  后两种提示升级 Host（[ADR-326](../decisions/clients/adr-326-hub-only-account-downloads.md)，修订
  [ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)）。
- 访问端从 Hub `hosts` 帧取得 Host 列表与在线状态，不再连接 `/v1/relay/channel`
  （[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)，修订
  [ADR-154](../decisions/clients/adr-154-account-status-channel.md)）。
- `relay.status/start/stop.request` 与 `/api/relay/control` 只为兼容保留：状态恒为离线，start 被拒绝
  （托管时 `relay_managed`/409，否则 `not_implemented`/410），stop 在自主发布的 daemon 上执行完整断开
  （[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)、
  [ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)）。
  客户端只提议 `relay.status.request`，`onlineServiceSync` 也只看它；daemon 为仍要求三者齐全的
  已发布客户端保留 start/stop，计划在 0.4.0 移除全部退役的 Relay control 方法。

## 跨主机 peer 会话

同账号的 daemon 经 Hub 互相调用 MCP 工具（[ADR-305](../decisions/daemon/adr-305-cross-host-mcp-peer-sessions.md)，用法见
[MCP 手册](../operations/mcp.md#跨主机调用)；中心一侧见 `ait-server` 仓库的 `docs/hub-protocol.md` 第 11.8 节与
`docs/decisions/adr-008-hub-peer-sessions.md`）。

- feature `peer` 可选：中心的 `hub_features` 含它时 main serve 链路才声明，bulk 链路不参与；旧中心上链路照常建立，
  `host_list` 只有本机。`peer` 会话 `k:"peer"` 只在 serve 链路之间开，发起方打开时声明 1 MiB 的接收窗口。
  对端身份（`host_id`、`server_id`、`name`）由中心填入转给目标的 `open`，接收方只凭它授权。
- 会话内是独立的小协议：`open` 与 `accept` 的 payload 为 `{"v":1}`，之后每条 UTF-8 JSON 文本 `msg` 是请求 `{id, tool, arguments, caller?}`
  或回复 `{id, result}`／`{id, error:{code, message}}`；超过 1 MiB 的回复以 `-32000` 替换，不分块。接收方自己产生的错误码只有 `-32001`
  （当前不接受，随后以 `peer_disabled` 关闭会话）、`-32000` 与 `-32002`（此刻无法执行，调用未执行）；其余 `error` 是工具调用自己的拒绝。
- 每条链路发起的与接受的 peer 会话各至多 8 个，不占每链路 16 个普通会话；每个会话至多同时 16 个调用。发起方的会话空闲 60 秒后以 `done` 关闭，
  对每台目标最多保持一个，调用以请求 id 复用它。
- 接受每个格式正确的 peer 会话，逐次调用时读取当前的 `mcp.enabled` 与 `mcp.acceptPeers` 决定是否执行（中心的发布可能滞后）。
  发布 `hub.peers.publish` 在每条新逻辑链路上重复（中心把新链路视为不接受），每次变化后重复，链路仍在而超时时重试。
- 发现用 `hub.peers.list`，结果缓存 5 秒，没有按未知目标刷新；`hostId` 是 daemon 的 `serverId`。
- `api` 只依赖 `model::peer::Peers` 端口，由 `relay` 实现、daemon 组装；`api` 不接触 Hub 帧。一次转发调用共用一个期限，
  通常为 55 秒，`agent_wait` 长等待按 [MCP 入口的规则](#本地入口)延长。主机查询和路由也计入期限。
  请求发出后被放弃的调用以“结果未知”结束，从不重放。

## 授权与发布

- 所有启动方式组装同一个 `host-link` 发布服务。无机器授权时本地 API 照常可用，状态为
  `unauthorized`；授权写入后 daemon 自行领取凭据、注册节点、续租并维护 Hub serve
  （[ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)，修订
  [ADR-087](../decisions/clients/adr-087-headless-device-authorization.md)、
  [ADR-200](../decisions/daemon/adr-200-headless-independent-transports.md)）。
- 运行中只能经 Bearer 认证的 `PUT /api/device/authorization` 或已协商的
  `publication.authorize.request` 写入授权；相同 `request_id` 重试幂等。`mode: initial` 不替换已有
  授权，也不覆盖显式断开；客户端只交接 device code，不持有机器 refresh 凭据
  （[ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)、
  [无人值守 daemon](../operations/headless-daemon.md#运行中的授权与统一断开)）。
- `DELETE /api/device/authorization`、兼容的 Hub/Relay control `DELETE`、`publication.stop.request`
  与 `relay.stop.request` 都是完整断开：先停链路与续租，再清除内存和持久化机器凭据，只保留
  `disconnected` 标记；中心撤销最多等 5 秒，失败不阻止本地清除。重启后不自动发布
  （[ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)，修订
  [ADR-140](../decisions/daemon/adr-140-headless-local-api-token.md)、
  [ADR-180](../decisions/daemon/adr-180-hub-serve-endpoint.md)）。
- 发布状态查询（`GET /api/device/authorization`、`publication.status.request`）只返回身份、绑定和
  链路状态，不返回任何秘密（[ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)）。

## 本地入口

- 所有启动方式优先使用 `AIT_SERVER_TOKEN`（32–256 字节可见 ASCII）；未设置时原子生成并复用
  `<data-dir>/local-api.token`（0600，不覆盖已发布文件，拒绝符号链接与过宽权限）。环境覆盖不改写该文件，
  本地 token 与机器授权相互独立（[ADR-140](../decisions/daemon/adr-140-headless-local-api-token.md)，由
  [ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md) 推广到全部启动方式；
  [daemon 手册](../operations/daemon.md#启动与配置)）。
- MCP 位于同一 TCP 监听的 `/mcp/agents`，为无状态 Streamable HTTP。工具调用上限通常为 60 秒，HTTP 上限为 65 秒。
  只有通过校验的 `agent_wait` 请求等待超过 45 秒时，跨主机转发、工具调用和 HTTP 的期限才各增加超出部分。
  等待 10 分钟时，三者分别为 610、615、620 秒。读取请求体和配置仍共用原来的 65 秒期限。接受 daemon
  token、每个会话一个的 Agent 令牌或 Bot 作用域凭据；后两者只被 MCP 路由接受，调用者 Agent 由凭据决定。
  `X-Ait-Agent-Id` 只在 daemon token 下指明调用上下文，不是权限边界
  （[ADR-148](../decisions/daemon/adr-148-daemon-mcp.md)、
  [ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)、
  [ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)、[MCP 手册](../operations/mcp.md)）。
  另一类调用者是经 Hub peer 会话到达的同账号其他主机，只能调用带跨主机标记的工具（含 `agent_*`、`workspace_*`、`terminal_*`、`file_*`、`provider_*` 与 `profile_list`，共 26 个），不经 HTTP 入口。
- 浏览器工具按 Host 显式启用。daemon 从调用者 Agent 记录取得工作区，桌面窗口以来源 Host 和工作区限定标签。多窗口建标签需要明确选择；标签列举汇总已应答窗口并单列失败窗口，标签路由记录有上限，满时淘汰最久未确认的记录，详见 [ADR-335](../decisions/daemon/adr-335-agent-browser-tools.md)。
- 可选 MCP Unix socket 只暴露 `/mcp/agents`，HTTP authority 固定为 `localhost`，鉴权与 TCP 的 MCP
  路由相同。父目录须为当前用户所有的 0700 非符号链接目录，socket 为 0600；只回收无监听者的旧
  socket，停止时只删除本次绑定的 device/inode
  （[ADR-203](../decisions/daemon/adr-203-mcp-unix-socket.md)、[MCP 手册](../operations/mcp.md#unix-socket-监听)）。

## 客户端 SDK 归属

- `@ait/client` 原生拥有 Rust v1 握手、能力目录、请求关联、订阅物理归属、错误投影、消息分块和
  上传确认；`transportFactory` 只收发原始帧。`apps/mobile/src/runtime/daemon-transport` 只选择
  Electron IPC、原生 WebSocket、浏览器票据或账号 Hub，不解析业务协议。业务写入不因断线自动重放
  （[ADR-211](../decisions/clients/adr-211-sdk-native-daemon-protocol.md)，修订
  [ADR-044](../decisions/clients/adr-044-paseo-client-rust-transport.md)、
  [ADR-094](../decisions/clients/adr-094-canonical-ait-client-methods.md)）。
- 直连、SSH 和本机 daemon 先以 `connection.single.v1` 建立单连接，daemon 拒绝时回退分拆连接并按端点
  记住；Hub 会话始终为单连接（[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)，
  修订 [ADR-211](../decisions/clients/adr-211-sdk-native-daemon-protocol.md) 的“直连与 SSH 保留四通道”）。
  Bot 配置方法使用独立的第 5 条分拆连接，原有四条连接路由不变，各连接保持 64 capability 预算；
  前四条连接的预算用满后新增的方法（如 `checkout.set_base.request`）也走第 5 条。
  单连接模式仍使用四个内部 worker，Bot 配置调用进入文件 lane，socket 数量和 worker 数量不对应
  （[ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)）。

## 主机资源监控

- `metadata::daemon` 拥有 `HostSampler` 端口、缓存和历史；Rust 本地适配器读取 OS 计数，
  daemon 使用独立的单任务阻塞采样预算，仍受关闭任务追踪，不占共享短任务额度。
  读取缓存不等待采样锁，返回最近结果及原时间戳，首次没有结果时返回暂不可用错误。
  鉴权 RPC `daemon.host_stats.request` 根据能力协商开放。
- 按需采样最短间隔两秒，磁盘三十秒；历史最多九十点、最近三分钟，不持久化。
  CPU 和网速首次观测、停采十秒后恢复时返回 null，下一次采样再给出速率。
- 客户端按主机隔离缓存；默认跟随工作区，也可固定主机。离线或刷新失败时保留最后采样时间，
  摘要不冒充实时读数；仅在状态栏（桌面）或侧栏（紧凑布局）挂载且页面可见时刷新，主机离线时停刷。
  摘要和详情在桌面显示于内容区底部状态栏，详情向上展开；紧凑布局的摘要在侧栏底部按钮上方，详情为底部面板。每主机只保留一个监控请求，
  摘要与详情合并读取；业务订阅恢复完成后才启动监控。
- 计数来自 daemon 所在 OS，容器不保证与配额一致；不枚举进程。macOS 额外报告内核内存压力
  `memoryPressurePercent`（`100 − kern.memorystatus_level`），客户端有该值时以「内存压力」取代占用率，
  其他平台为 `null` 并保持占用率（[ADR-1112](../decisions/daemon/adr-1112-macos-memory-pressure.md)）。
  平台统计口径和权限、生命周期边界见 [ADR-247](../decisions/daemon/adr-247-host-resource-monitor.md)。

## 恢复与操作确认

SDK 每主机最多同时恢复四个订阅，先恢复连接事件及会话时间线，再恢复目录。
释放或再次断链取消过期任务，旧代结果不进入新代缓存。已有内容与草稿继续保留，
连接和消息刷新期间标为待更新；一次恢复超过两秒才显示一条中性提示，结束后自动消失。
全局恢复提示覆盖会话内连带同步错误，原生执行失败仍保留在对应会话中。

审批共用 60 秒确认预算，五秒后显示等待主机确认；结构化问题的独立超时不变。
明确拒绝允许重试，传输中断或到期只表示结果待确认。待确认期间保持操作身份并禁用重复提交，
只读核对 Agent 快照、解决事件与时间线；权限消失本身不算成功。
发送与审批均不自动重发，计划实施沿用原有稳定输入 ID 与持久去重。
兼容与生命周期依据见 [ADR-313](../decisions/daemon/adr-313-connection-cleanup-and-sampling.md)。
