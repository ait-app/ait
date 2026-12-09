---
id: ADR-1002
status: accepted
date: 2026-12-09
amends:
  - clients/adr-218-hub-feature-negotiation.md
paths:
  - crates/api/src/deflate.rs
  - crates/api/src/deflate
  - crates/api/src/lib.rs
  - apps/desktop/src/daemon/account-ipc.ts
  - crates/relay/src/hub/deflate.rs
  - crates/relay/src/hub/wire.rs
  - packages/client/src/hub/inflate.ts
  - packages/client/src/hub/frame.ts
---

# ADR-1002：WebSocket 帧压缩——直连用 permessage-deflate，Hub 用会话层 deflate

- 范围：daemon 的 `/v1/ws` 升级与客户端到 daemon 的直连；Hub `rpc` 会话的 payload（daemon 的 serve 端点、客户端的 access 端点，
  以及中心对两个新 header 字段的转发与校验）。不改业务协议。
- 修订：[ADR-218](../clients/adr-218-hub-feature-negotiation.md) 的 feature 集合，增加可选 feature `deflate`。
  [ADR-098](../clients/adr-098-acknowledged-client-chunks.md) 的 1 MiB 帧与消息上限不变，它们在压缩连接上的适用方式见决策 5 和决策 11。

## 背景

文件内容、diff 和时间线页是未压缩的 JSON 文本帧。Paseo 0.20.0（#12117、#12134）为此加了应用层帧 codec：
在 hello 中协商，压缩不小于 1 KiB 的帧，并跳过本机连接。Paseo 选应用层是因为它的 relay 端到端加密（传输层只看得到密文），
并且要覆盖没有传输层压缩的 iOS。

Ait 的情况不同：

- 直连 `/v1/ws` 是标准 WebSocket，浏览器、Electron、Node `ws` 等客户端在握手中默认提出 `permessage-deflate`（RFC 7692），
  daemon 不应答所以从未生效；桌面 Hub 链路还显式关闭了它。
- 在线流量只经 Hub（[ADR-204](../clients/adr-204-hub-only-online-business-transport.md)），帧由中心明文转发。
  Hub 两端的服务端都是中心，不在本仓库。
- axum 0.8 的 `WebSocketUpgrade` 不能协商扩展；tungstenite 0.29（0.30 亦然）不实现 RFC 7692，收到 RSV1 置位的帧即报协议错误。

考虑过的做法：

| 做法                                     | 结论                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 直连也用应用层协商 codec（Paseo 的做法） | 要改业务协议和全部客户端；标准扩展已能覆盖直连，直连不引入第二套压缩                                 |
| 压缩路径换用另一 WebSocket 引擎          | yawc、soketto 支持该扩展，但两条路径的上限、关闭握手、写缓冲和错误语义要逐项重新对齐，并新增一个引擎 |
| 在 tungstenite 之下改写帧（本决策）      | 协议状态机、上限与错误路径仍是同一个 tungstenite；只新增 `flate2`（工作区已有）和一段帧头解析        |
| 在监听器的字节流上切换，沿用 axum 升级   | 需要在 HTTP 输出中定位 101 响应的边界，读方向存在竞态；改动面也超出升级处                            |

Hub 路径考虑过的做法：

| 做法                                         | 结论                                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 中心的 `/v1/hub` 也协商 `permessage-deflate` | 中心要对每个大帧先解压再压缩一次，两跳各算一遍；中心的重放缓冲里存的仍是明文；iOS 的那一跳仍不压缩 |
| 在业务协议的 hello 里协商（Paseo 的做法）    | 要改业务协议；Hub 的 `accept` payload（握手应答，约 19 KiB）在业务协商完成之前就发出，压不到       |
| 在 Hub 会话层端到端压缩（本决策）            | 中心只多认两个 header 字段，不碰 payload，不为压缩付 CPU；中心的重放缓冲里存的是压缩后的字节       |

## 决策

直连 `/v1/ws`（决策 1–7）：

1. **直连只在传输层压缩。** `/v1/ws` 应答客户端提出的 `permessage-deflate`；应用协议不新增 feature、能力或压缩标志。
   不提出扩展的客户端不会收到压缩帧，握手与帧行为与此前相同。
2. **只对非回环来源协商。** 监听器报告的来源地址是回环或未知时不应答扩展：本机连接（内置 daemon、同机反向代理、SSH 转发）
   压缩只耗 CPU。只接受 HTTP/1.1 握手。
3. **应答固定为 `server_no_context_takeover; client_no_context_takeover`。** 每条消息是独立的 deflate 流：
   每连接状态有界，压缩后不变小的消息可以原样发出。offer 只允许这两个参数和 `client_max_window_bits`；
   带 `server_max_window_bits` 或未知参数的 offer 被拒绝（`flate2` 的默认后端不能缩小压缩窗口），逐个尝试后续 offer，都不可接受则不压缩。
4. **被接受的握手由 `api` 自行应答。** `deflate::Offer` 在 axum 的 `WebSocketUpgrade` 之前取走升级句柄的副本；
   来源与 Host 校验、鉴权、axum 的握手校验、访客准入和连接准入的顺序不变，子协议仍按 axum 的选择回显。
   升级后在同一份上限配置下直接运行 tungstenite，消息类型转换回 axum 的 `Message`，`serve_frames` 不区分两种连接。
5. **帧改写层只转换它认得的帧。** 压缩消息被解压成普通分片交给 tungstenite；其余帧原样透传，包括超过帧上限、
   未掩码或保留位非法的帧，由 tungstenite 按原有路径拒绝。因此 1 MiB 上限对线上帧和解压后的消息分别生效，
   解压输出按 16 KiB 一步交给 tungstenite，超限在累计到上限时终止，不会先完整解压。
6. **daemon 只压缩值得压缩的帧。** 不小于 1 KiB、不超过帧上限、未分片的数据帧以 level 3 压缩，变小才发送压缩结果；
   控制帧和其余数据帧不变。压缩在连接任务内同步完成。
7. **客户端不加开关。** 是否提出扩展由平台的 WebSocket 实现决定。桌面 Hub 链路不再显式关闭它，
   `maxPayload` 继续限制解压后的帧。

Hub 会话（决策 8–13）；线上规则见 [Hub 规格](../../architecture/hub.md#会话负载压缩)，中心一侧见 `ait-server` 仓库的
`docs/hub-protocol.md` 与它的 ADR-011：

8. **Hub 在会话层端到端压缩。** `ait-hub-v1` 增加可选 feature `deflate`，只用于 main 链路。发送端点压缩 `rpc` 会话的
   payload，接收端点解压；中心不解压、不重新压缩，只转发并校验两个新 header 字段。`download`、`peer` 会话和中心自己
   发起的会话不参与。
9. **`deflate` 永远是可选 feature。** 中心在 `hub_features` 里通告它，端点才在 `hello.f` 里声明，`welcome.f` 回显后才启用；
   缺任何一步链路都照常建立，旧中心收到的 `hello` 逐字节不变。它不属于 ADR-218“必须声明”的集合。
10. **每个会话协商一次，方向各自独立。** `za: true` 表示“我能解压”：access 端点放在 `open` 里，daemon 放在 `accept` 里。
    `z: true` 标记一帧的 payload 是压缩过的，只出现在 `accept` 和 `msg` 上，只能发给声明过 `za` 的一方；`open` 的 payload 从不压缩。
    中心只把 `za` 转给启用了 `deflate` 的 serve 链路，不转发发给未声明一方的 `z` 帧（并以链路级 `error` 结束发送方的链路），所以新旧端点和新旧中心任意组合时，
    不参与的一方收发的字节不变，三方可以按任意顺序发布。
11. **每帧是一条独立、完整的 raw DEFLATE 流。** 帧之间不共享压缩上下文，重放、去重和丢弃都不影响后续帧。
    发送方只压缩不小于 1 KiB 且压缩后严格变小的 payload。接收方有上界地解压：结果超过 payload 上限（1 MiB）、流损坏或
    流后有多余字节时，只结束这一个会话（daemon 用 `invalid_message`，access 端点用既有的 `failed`），链路和其它会话不受影响。
12. **流控按线上字节计。** `credit` 的窗口与累计值按帧里实际携带的 payload 长度计，中心的记账不变。
13. **daemon 压缩并解压；客户端只解压。** daemon 以 level 3 压缩 `accept` 和 `msg`，在会话任务内同步完成。access 端点用运行时的
    `DecompressionStream("deflate-raw")` 解压，没有它的运行时（React Native 的 Hermes）不声明 feature；不为此引入依赖。
    解压是异步的，链路把之后到达的有序帧排在未完成的解压后面，交付顺序与到达顺序一致。客户端发往 daemon 的消息通常很小，
    暂不压缩；daemon 已能解压，以后的客户端可以直接启用。

## 后果

- 实测（debug daemon，Node `ws` 8 经局域网地址直连）：文件读取、目录列表、提交列表与 600 KiB 的 diff 合计线上字节减少 88.7%，
  单项 74%–92%；125 字节的 ping 不变。Chromium 148 以浏览器票据升级后协商成功并正确收发。
- 在线（Hub）流量在三方都发布后才压缩：中心通告并转发 `deflate`、daemon 压缩、客户端解压。中心发布之前，
  daemon 和客户端的行为与此前逐字节相同。手机 App（React Native）的 Hub 会话不压缩，后续见[未完成工作](../../plans/README.md)。
- Hub 上压缩后的 payload 也减少中心的重放缓冲占用；中心的 CPU 开销只是多解析两个 header 字段。
- 桌面 Hub 链路提出的 `permessage-deflate` 仍无人应答（中心不实现），不影响上面的会话层压缩。
- 经同机反向代理到达的远程客户端按回环处理，不压缩。
- 压缩占用连接任务的 CPU：level 3 在 Apple M 系列上约 170–300 MB/s，一个 1 MiB 帧约 6 ms；
  level 6 只多省约 1 个百分点，耗时为 2.4 倍。
- 每条压缩连接在首次压缩或解压时各分配一个 deflate 状态，之后复用；超过 64 KiB 的收发缓冲在帧送出后释放。
- `api` 多了一段自行维护的帧头解析与 RFC 7692 处理。tungstenite 或 axum 实现该扩展后应改用上游实现并删除 `deflate/frames.rs`。
- 回滚：直连删除 `upgrade` 中的 `deflate::Offer` 分支即恢复为全部走 axum 升级，协议与客户端无需改动。
  Hub 上任何一方停止通告或声明 `deflate`（中心从 `hub_features` 去掉它即可）就恢复为不压缩，另外两方无需改动。
