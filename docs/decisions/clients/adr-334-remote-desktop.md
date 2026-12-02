---
id: ADR-334
status: accepted
date: 2026-12-02
paths:
  - crates/desktop
  - crates/desktop-input
  - crates/host-link
  - apps/desktop/src/features/remote-desktop
  - apps/mobile/src/remote-desktop
  - packages/protocol/src/remote-desktop.ts
---

# ADR-334：通过 Hub 与 WebRTC 共享主机桌面

## 背景

用户需要在 Ait 中查看和控制 macOS 或 Linux 当前登录的图形桌面。账号已经能通过 Hub 找到自己的主机，机器授权由 daemon 持有。屏幕录制和输入授权由操作系统和当前图形用户决定。

## 决策

- 控制端的远程桌面入口沿用 [ADR-141](adr-141-experimental-workspace-bots.md) 的客户端测试功能开关，默认关闭。
- 控制端在已认证的 daemon 业务连接上协商 `desktop.config.request`、`desktop.offer.request` 和 `desktop.close.request`。账号连接沿用 Hub 的 owner 会话。每个主机最多有一个待审批或正在共享的桌面，会话跟随发起它的业务连接。Guest 和 Automation 连接无权发起桌面共享。
- 内置 daemon 通过当前系统用户的私有 Unix 套接字向 Electron 提交请求。被控端每次核对请求码并在本机确认查看或控制。沙箱窗口通过 Electron 和 Chromium 获取显示器视频。查看端收到 WebRTC 视频流，主机只在用户授权控制后把有序 DataChannel 的键鼠事件交给 Rust 输入助手。macOS 使用 Quartz，Linux X11 使用 XTEST，Wayland 使用桌面 portal。
- 锁屏撤销当前请求和共享，解锁后重新征得本机同意。Linux 主机在显示审批窗口前，通过系统 D-Bus 确认当前图形登录会话可用，并在共享期间持续监听。键鼠控制还要求主机能够将捕获画面唯一对应到输入目标显示器。
- 已发布的机器使用账号中心的 Host 租约换取短期 TURN 凭据，两端由 ICE 协商直连或中继。临时凭据可以通过现有认证信令交给查看端。账号凭据与 coturn 签名密钥均不进入信令。自托管主机可显式覆盖 ICE 配置。

## 后果

独立启动的 daemon 可以发布 Host。有图形会话且通过私有套接字连接到 Electron 时才能分享屏幕。用户可在任一端结束会话。视频占用的中继带宽取决于 ICE 选择的路径。使用步骤、权限和中心部署见[远程桌面](../../operations/remote-desktop.md)。
