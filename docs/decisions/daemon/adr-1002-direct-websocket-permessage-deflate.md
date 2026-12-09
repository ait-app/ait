---
id: ADR-1002
status: accepted
date: 2026-12-09
paths:
  - crates/api/src/deflate.rs
  - crates/api/src/deflate
  - crates/api/src/lib.rs
  - apps/desktop/src/daemon/account-ipc.ts
---

# ADR-1002：直连 WebSocket 在传输层协商 permessage-deflate

- 范围：daemon 的 `/v1/ws` 升级与客户端到 daemon 的直连；不改应用协议、Hub 线路格式和中心。
- 关系：不修订既有决策。[ADR-098](../clients/adr-098-acknowledged-client-chunks.md) 的 1 MiB 帧与消息上限不变，它们在压缩连接上的适用方式见决策 5。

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

| 做法                                   | 结论                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 应用层协商 codec（Paseo 的做法）       | 要改协议和全部客户端，iOS 还需原生模块；标准扩展已能覆盖直连，暂不引入第二套压缩                     |
| 压缩路径换用另一 WebSocket 引擎        | yawc、soketto 支持该扩展，但两条路径的上限、关闭握手、写缓冲和错误语义要逐项重新对齐，并新增一个引擎 |
| 在 tungstenite 之下改写帧（本决策）    | 协议状态机、上限与错误路径仍是同一个 tungstenite；只新增 `flate2`（工作区已有）和一段帧头解析        |
| 在监听器的字节流上切换，沿用 axum 升级 | 需要在 HTTP 输出中定位 101 响应的边界，读方向存在竞态；改动面也超出升级处                            |

## 决策

1. **只在传输层压缩。** `/v1/ws` 应答客户端提出的 `permessage-deflate`；应用协议不新增 feature、能力或压缩标志。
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

## 后果

- 实测（debug daemon，Node `ws` 8 经局域网地址直连）：文件读取、目录列表、提交列表与 600 KiB 的 diff 合计线上字节减少 88.7%，
  单项 74%–92%；125 字节的 ping 不变。Chromium 148 以浏览器票据升级后协商成功并正确收发。
- 在线（Hub）流量没有变化：中心的 Hub 端点和 daemon 的 serve 链路都是 axum/tungstenite。后续见[未完成工作](../../plans/README.md)。
- 经同机反向代理到达的远程客户端按回环处理，不压缩。
- 压缩占用连接任务的 CPU：level 3 在 Apple M 系列上约 170–300 MB/s，一个 1 MiB 帧约 6 ms；
  level 6 只多省约 1 个百分点，耗时为 2.4 倍。
- 每条压缩连接在首次压缩或解压时各分配一个 deflate 状态，之后复用；超过 64 KiB 的收发缓冲在帧送出后释放。
- `api` 多了一段自行维护的帧头解析与 RFC 7692 处理。tungstenite 或 axum 实现该扩展后应改用上游实现并删除 `deflate/frames.rs`。
- 回滚：删除 `upgrade` 中的 `deflate::Offer` 分支即恢复为全部走 axum 升级，协议与客户端无需改动。
