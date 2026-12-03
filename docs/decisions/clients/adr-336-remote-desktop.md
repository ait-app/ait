---
id: ADR-336
status: accepted
date: 2026-12-03
paths:
  - apps/desktop/src/features/remote-desktop
  - apps/desktop/src/settings/desktop-settings.ts
  - apps/mobile/src/desktop/components/desktop-permissions-section.tsx
  - apps/mobile/src/remote-desktop
  - apps/desktop/src/daemon/account-ipc.ts
  - packages/client/src/hub
---

# ADR-336：同一账号的 Ait Desktop 通过 Hub 协商远程桌面

## 背景

用户需要从自己的另一台电脑查看或控制当前登录的 macOS 或 Linux 图形桌面。在线账号已有独立于 daemon 的 Hub 连接，能标识每个登录的客户端。桌面采集、输入授权和本机设置均属于图形登录会话。

## 决策

- 控制端入口沿用客户端的[测试功能开关](adr-141-experimental-workspace-bots.md)。在「设置 → 在线服务 → 远程桌面」列出同一账号下其他在线的 macOS 和 Linux Ait Desktop，按 access 节点标识选择目标。
- 两端各用自己的账号主 Hub WebSocket 连接发现桌面、传递 WebRTC 的提议、应答及停止通知。Hub 核对双方的账号、节点与会话，限定每次请求的参与者。这个流程可以在没有已发布主机的电脑间使用。
- 被控端 Electron 对每次查看或控制征求本机批准，也允许本机用户在没有请求或会话时开启整机无人值守访问。设置只保存在被控端。共享期间显示状态，允许随时停止或同时关闭无人值守访问。锁屏或休眠撤销待处理请求并结束当前共享。
- Electron 的沙箱窗口采集屏幕并建立 WebRTC 连接。查看会话只传输视频。控制会话确认输入目标后，通过 macOS Quartz、X11 XTEST 或 Wayland 桌面 portal 操作键鼠。系统管理自身的录屏和输入授权。
- 控制端为所选目标向账号中心申请临时 ICE 配置。中心给被控端单独签发一份配置，随提议送达。TURN 签名密钥由中心保管，浏览器的 ICE 代理根据网络状况选择直连或中继。

## 后果

远程桌面依赖在线服务、两端运行中的 Ait Desktop 和可用的图形登录会话。它的生命周期独立于本机 daemon。公网转发所需带宽取决于 ICE 选中的链路。被控系统可能继续要求选屏或批准控制。使用步骤与部署见[远程桌面](../../operations/remote-desktop.md)。
