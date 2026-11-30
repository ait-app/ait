---
id: ADR-326
status: accepted
date: 2026-11-30
amends:
  - clients/adr-204-hub-only-online-business-transport.md
  - clients/adr-218-hub-feature-negotiation.md
paths:
  - packages/client
  - apps/desktop/src/daemon
  - apps/mobile/src/runtime/daemon-transport
---

# ADR-326：在线下载只走 Hub 会话

- 修订：[ADR-204](adr-204-hub-only-online-business-transport.md) 的“专用文件下载仍是独立功能”，
  [ADR-218](adr-218-hub-feature-negotiation.md) 的“旧 Host 继续走 `/v1/hosts/{hostId}/relay-downloads`”和
  “按 Host 逐个判断……走旧下载路由”。

## 背景

[ADR-218](adr-218-hub-feature-negotiation.md) 把在线下载改为 `k:"download"` Hub 会话，同时让客户端对
`hosts[].f` 不含 `download` 的旧 Host 保留 `/v1/hosts/{hostId}/relay-downloads` 和配对的下载 WSS。
这条回退在三处客户端各有一份：桌面主进程、原生 App 和网页。它还覆盖了两种与旧版本无关的情况：
Hub 链路尚未就绪时直接改走旧路由，以及 Host 在会话中回 `unsupported` 时重新走旧路由。
Hub 下载自 0.2.1 起随 daemon 发布，当前客户端要求的中心也始终声明 `download`，旧路由只剩维护成本。

## 决策

客户端的在线下载只有一条路径：`AccountSessionManager.openHubDownload` 打开的 Hub 下载会话，
bulk 链路不可用时退回 main 链路的规则不变。删除 `openDownload`、`closeVisit`、下载 WSS 的配对阶段
（`relay.ready`）以及网页端的票据子协议连接。

不能打开会话时直接失败并说明原因，不再尝试其它路由：未登录或账号已挂起、Host 属于其它服务、
Hub 链路未就绪、Host 不在线、Host 的 `f` 不含 `download`；会话被 Host 以 `unsupported` 关闭时同样失败。
后两种提示用户升级 Host。

直连和 SSH 主机的下载（`/api/files/download`）不受影响。

## 后果

- 早于 0.2.1 的 Host 不能再向当前客户端提供在线下载，需要升级；它们的业务会话不受影响。
- Hub 链路还在连接时发起的下载最多等待五秒，之后失败，由用户重试，不再由旧路由兜底。
- 客户端不再请求 `/v1/hosts/{hostId}/relay-downloads`、`/v1/relay/sessions/{id}/client` 和
  `DELETE /v1/relay/sessions/{id}`。中心为旧客户端保留这些入口及其到 Hub 下载的桥接，本仓库不改动中心。
- Android 的 `with-account-relay-websocket` 配置插件仍在：它对全部原生 WebSocket 关闭重定向跟随，
  其中只匹配旧下载路径的 `Origin` 处理已无请求可匹配。移除它需要重新生成原生工程并在设备上验证，留待单独处理。
- HTTP 续租（`/v1/node-sessions/{id}/renew`）不在本次范围：它在 Hub 链路不存在时维持节点会话，
  与旧版本兼容无关。
