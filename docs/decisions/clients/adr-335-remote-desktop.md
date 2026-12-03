---
id: ADR-335
status: accepted
date: 2026-12-03
paths:
  - crates/desktop
  - crates/host-link
  - apps/desktop/src/features/remote-desktop
  - apps/desktop/src/settings/desktop-settings.ts
  - apps/mobile/src/desktop/components/desktop-permissions-section.tsx
  - apps/mobile/src/remote-desktop
  - packages/protocol/src/remote-desktop.ts
---

# ADR-335：通过 Hub 与 WebRTC 共享主机桌面

## 背景

用户需要在 Ait 中查看和控制 macOS 或 Linux 当前登录的图形桌面，包括主机所有者外出后连接自己的电脑。账号已经能通过 Hub 找到自己的主机，机器授权由 daemon 持有。被控端用户决定是否允许所有者免逐次批准，操作系统管理屏幕录制和输入权限。

## 决策

- 控制端的远程桌面入口沿用 [ADR-141](adr-141-experimental-workspace-bots.md) 的客户端测试功能开关，默认关闭。
- Rust daemon 在主机所有者已认证的连接上转发桌面信令。账号连接沿用 Hub 的 owner 会话，Guest 和 Automation 连接无权发起共享。daemon 用当前系统用户的私有 Unix 套接字把协商绑定到 Electron。发起请求的业务连接结束时，daemon 关闭对应的套接字，Electron 随之结束共享。
- 被控端 Electron 同时只接受一个待审批或正在共享的会话。默认由本机用户核对请求码，逐次批准查看或控制。本机用户也可以在没有共享请求或会话时，在 Ait Desktop 的权限设置中开启主机级无人值守访问。开启后，所有已通过主机所有者认证的控制端均可请求查看或控制，Ait 使用被控端保存的设置代替逐次批准。
- Electron 的沙箱窗口采集视频并建立 WebRTC 连接。无人值守访问使用主显示器或系统 portal 选定的屏幕。只有确认输入目标与捕获的显示器一致，Electron 才为控制会话启用键鼠。macOS 使用 Quartz，X11 使用 XTEST，Wayland 使用桌面 portal。操作系统可以要求用户选择屏幕、批准输入或拒绝访问。
- Electron 只在当前可用的图形登录会话中共享。被控端显示共享状态，并允许本机用户停止，也可同时关闭无人值守访问。锁屏或休眠撤销待处理请求和当前共享。恢复后需要新请求，并按主机当前的权限设置处理。
- 已发布的机器使用账号中心的 Host 租约换取短期 TURN 凭据，两端由 ICE 协商直连或中继。临时凭据可以通过现有认证信令交给查看端。账号凭据与 coturn 签名密钥均不进入信令。自托管主机可显式覆盖 ICE 配置。

## 后果

独立启动的 daemon 可以发布 Host。有图形会话且通过私有套接字连接到 Electron 时才能分享屏幕。用户可在任一端结束会话。视频占用的中继带宽取决于 ICE 选择的路径。使用步骤、权限和中心部署见[远程桌面](../../operations/remote-desktop.md)。
