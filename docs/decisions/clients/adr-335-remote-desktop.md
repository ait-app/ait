---
id: ADR-335
status: accepted
date: 2026-12-03
paths:
  - crates/desktop
  - crates/host-link
  - apps/desktop/src/features/remote-desktop
  - apps/mobile/src/remote-desktop
  - packages/protocol/src/remote-desktop.ts
---

# ADR-335：通过 Hub 与 WebRTC 共享主机桌面

## 背景

用户需要在 Ait 中查看和控制 macOS 或 Linux 当前登录的图形桌面。账号已经能通过 Hub 找到自己的主机，机器授权由 daemon 持有。屏幕录制和输入授权由操作系统和当前图形用户决定。

## 决策

- 控制端的远程桌面入口沿用 [ADR-141](adr-141-experimental-workspace-bots.md) 的客户端测试功能开关，默认关闭。
- Rust daemon 在主机所有者已认证的连接上转发桌面信令。账号连接沿用 Hub 的 owner 会话，Guest 和 Automation 连接无权发起共享。daemon 用当前系统用户的私有 Unix 套接字把协商绑定到 Electron。发起请求的业务连接结束时，daemon 关闭对应的套接字，Electron 随之结束共享。
- 被控端 Electron 负责整台主机的共享准入，同一时间只接受一个待审批或正在共享的会话。被控端用户每次核对请求码，选择批准查看或批准控制。Electron 的沙箱窗口采集视频并建立 WebRTC 连接。只有获得控制批准后，Electron 主进程才接收该会话的键鼠事件并调用系统输入接口。
- 显示器选择、系统权限和锁屏监听归 Electron 所在的图形会话。macOS 使用 Quartz，X11 使用 XTEST，Wayland 使用桌面 portal。控制要求能够确认输入目标就是捕获的显示器。Linux 通过系统 D-Bus 确认图形登录会话可用，再显示审批窗口。锁屏撤销当前请求和共享，解锁后重新征得本机同意。
- 已发布的机器使用账号中心的 Host 租约换取短期 TURN 凭据，两端由 ICE 协商直连或中继。临时凭据可以通过现有认证信令交给查看端。账号凭据与 coturn 签名密钥均不进入信令。自托管主机可显式覆盖 ICE 配置。

## 后果

独立启动的 daemon 可以发布 Host。有图形会话且通过私有套接字连接到 Electron 时才能分享屏幕。用户可在任一端结束会话。视频占用的中继带宽取决于 ICE 选择的路径。使用步骤、权限和中心部署见[远程桌面](../../operations/remote-desktop.md)。
