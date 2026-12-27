---
id: ADR-074
status: accepted
date: 2026-10-01
amends:
  - clients/adr-061-app-ait-e2e-remove-relay-plugin.md
paths:
  - crates/relay
  - apps/desktop
---

# ADR-074：账户发现与按需反向中继

- 修订说明（2026-12-27）：0.4.0 已移除 Relay 控制 RPC 及 `/api/relay/control`，机器授权和断开使用 `publication.*` 或 `/api/device/authorization`。见[授权与发布](../../architecture/connection.md#授权与发布)。

- 后续调度与恢复修订：[ADR-313](../daemon/adr-313-connection-cleanup-and-sampling.md)。

> 主机授权与租约归属已由 [ADR-201](../daemon/adr-201-daemon-owned-publication.md) 修订：daemon 自主管理发布，客户端退出不撤销机器授权；显式断开后需重新授权。以下保留原决策背景。

> 普通业务传输已由 [ADR-204](../clients/adr-204-hub-only-online-business-transport.md) 修订：仅使用 Hub，传统 Relay 仅保留独立下载与控制。

- 后续主机持久化与多台访问修订：[ADR-122](adr-122-persistent-online-service-hosts.md)。
- 后续边界修订：[ADR-108](../daemon/adr-108-relay-rpc-and-metadata-connection-methods.md) 将控制 RPC 移入 relay，允许其仅依赖 model 的共享请求契约。
- 修订：[ADR-061](adr-061-app-ait-e2e-remove-relay-plugin.md) 中不再提供中继连接的产品范围；旧公钥中继协议及配对格式继续停用。
- 后续：[ADR-075](adr-075-relay-protocol-modules.md) 明确协议模块职责；[ADR-076](adr-076-android-account-relay.md) 将账户会话移入共享 SDK 并扩展 Android 客户端。

## 背景

远程访问需要在账户登录后发现在线电脑，并在用户选择目标时建立连接。
主机可能位于无法接受入站连接的网络中，因此通过账户中心协调主动发起的控制连接和反向数据连接。
主机发现独立于 HostRuntime；用户明确添加的主机进入持久注册表并独立恢复访问，见 ADR-121。

## 决策

### 账户、凭据与发现

桌面主进程提供默认账户 API 地址 `https://dash.ait-app.com:8443/api`。
登录时省略地址或传入空白地址会使用默认值，账户快照将该地址提供给界面。
登录、发现、控制和数据连接都保留 `/api` 前缀及端口，WSS 地址从同一 HTTPS 基址派生。
应用不内置凭据；恢复账户时沿用已保存的服务地址，不自动迁移到默认地址。

Host 设置页和添加主机对话框提供邮箱、密码登录，服务设置允许覆盖中心地址。
账户 IPC 接收 `email` 和 `password`；邮箱去除首尾空白并转为小写后，连同原样保留的密码
发送到 `/v1/auth/login`。桌面主进程持有用户 JWT 并续租节点授权。
JWT 持久化依赖操作系统安全存储；安全存储可用且已保存凭据有效时，自动恢复节点激活。
账户会话状态机的共享与平台注入方式由 ADR-076 补充。

### 控制连接与反向数据通道

账户登录后自动注册节点。具有本地 Rust 运行时的节点建立一条出站控制 WSS，
并为每次访问建立独立的反向数据 WSS。中心使用 HTTPS/WSS，按同一账户下的节点会话
授权连接双方；该设计以账户中心可信为前提。

`relay` crate 通过经过认证的本地 API 接收一次性控制授权。只有 `api` 依赖 `relay`；
`relay` 不依赖其他 workspace crate，依赖守卫检查这一约束。它只使用实际本地运行时的
地址和令牌，不接受中心指定的任意本地目标。
控制连接断开时，取消属于该控制代次的访问；退出账户或节点租约到期时，取消该节点的
全部入站和出站访问。旧中继 URL、公钥配对格式不复用。

### 单连接调度

必需能力 `connection.single.v1` 选择单条物理业务 WebSocket，能力提议最多包含
512 个不重复条目（原为 256，由 [ADR-282](../daemon/adr-282-single-connection-capability-budget.md)
按方法目录扩容修订）。连接内部按 metadata/browser/schedule、terminal/voice、filesystem、
provider 分为四个执行组，保持各组内操作顺序，避免慢 Git 操作阻塞终端和 ping。

每组保留 16 个订阅的预算，单条逻辑连接最多持有 64 个订阅。所有执行组处理完释放请求后
才确认释放，观察者仍由物理连接持有。每组入站队列由 [ADR-120](../daemon/adr-120-single-connection-startup-admission.md)
修订为 16 个槽位，以接纳 Workspace 启动时在首个响应前发出的短请求突发；超过队列预算的 RPC
仍返回可重试的资源错误。出站字节和消息预算由
整条连接共享，并计入正在写出的消息。物理连接的写入器轮流处理四组输出。
请求在执行前进行准入检查；事件或二进制输出溢出时关闭连接，不丢弃用户输入。
网络重连不重放写操作。

### 独立下载与窗口边界

下载使用独立会话，从固定的本地令牌认证 HTTP 端点流式写入桌面主进程持有的临时文件。
用户凭据和中继凭据均由主进程持有，只有可信应用窗口能够调用账户 IPC。
导航、关闭窗口、切换 Host 和退出账户都会取消对应传输。

## 后果与验证

桌面客户端可以通过账户发现在线电脑，主机无需开放入站端口。
账户中心承担发现和授权职责，本地 daemon 仍校验业务握手与请求。
中继故障和账户失效具有明确的取消范围，客户端不会因自动重连而重复提交业务写入。

中心端设计与 API 由同级仓库 `ait-server` 的 `docs/architecture.md` 维护。
本仓库的初版测量见[账户主机中继验证](../../archive/reports/clients/account-host-relay-validation.md)，
协议模块整理后的测量见[协议重构验证](../../archive/reports/clients/relay-protocol-refactor-validation.md)。
各报告中的测试与覆盖率仅对应注明的源码版本。
