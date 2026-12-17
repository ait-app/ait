---
id: ADR-1048
status: accepted
date: 2026-12-13
amends:
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - daemon/adr-208-workspace-share-guests.md
  - daemon/adr-1042-hub-collaboration.md
paths:
  - crates/authz
  - crates/bot/src/mcp.rs
  - crates/model
  - crates/api
  - crates/provider/runtime
  - crates/provider/core
  - crates/relay
  - bins/daemon
  - packages/protocol
  - packages/client
  - apps/desktop
  - apps/mobile
---

# ADR-1048：分享角色、访客访问规则与输入署名

修订说明（2026-12-18）　[分享规格](../../architecture/share.md#访客能做什么)将分享用途命名为查看者、任务提交者、协作者，并允许按分享自定义权限。自定义选择代表所有者明确设置的上限，避免全局允许规则重新启用已关闭的能力。Host 保留完整配置并在握手和分发阶段应用，中心仍只接收占位值。单会话仍限定为查看者和协作者。

修订说明（2026-12-16）　[分享规格](../../architecture/share.md#访客能做什么)统一了握手与分发的授权入口，单会话写入改由 [Provider](../../architecture/mcp.md#单会话共享写入) 直接查询分享记录。

## 背景

原来的分享范围回答了访客能接触哪些资源，却无法分别表达观察、投递任务和协作。
整台 Host 的旧授权还允许管理主机。新旧客户端和中心需要共存，不能让中心协议的占位值扩大本机授权。
同一条时间线可以由不同人输入，单靠 Agent 创建者也无法判断某条消息的作者。

## 决策

- 中心只确认账号、受众、资源和可验证的设备身份。实际权限仅由 Host 在 `hub/shares.json` 保存并执行。
  Host 发布、中心列表和访客断言一律沿用 `operate`。Host 忽略传入的权限，在准入时以本机设置确定授权。
  访客从 `server_info.share_permission` 读取授权，只有旧 Host 已握手且缺少字段时才按 `operate` 处理。
- 工作区、项目和整机分享沿用已有中心能力。单会话和已验证设备分别协商 `agent-shares-v1` 和
  `verified-clients-v1`。未签名的登录不继承设备身份，也不能更改已绑定设备的身份信息。
  客户端可按中心时间重签一次。密钥或类型不匹配时使用新安装标识和新密钥注册，原设备和相关限制保留。
- RPC 所属组件声明动作和资源类型。Host 用同一份注册表和通过模式校验的 Cedar 策略决定
  访客准入、握手能力和实际访问。API 解析资源和创建者，传入可信事实并裁剪结果。内置拒绝优先于所有者的允许规则。
- 提交者走专用任务接口，Host 决定任务的执行参数并只返回回执。单会话分享绑定完整 Agent ID，
  只提供查看者和协作者两档。工作区或项目的读写权限不授予操作所有者 Agent 的权限。
- Provider 独立查询分享授权与适配器的 MCP 隔离能力，再处理 [ADR-215](../bot/adr-215-bot-permissions-and-scoped-mcp.md) 的 Bot 凭据。
  aitd 重启时，Provider 等待 Host 加载本地分享记录后再恢复队列和签发凭据。
  单会话范围不包含工作区工具。接受写入分享后，新的原生会话禁用配置和继承的 MCP 服务。
  已经打开的会话必须在空闲时重新打开并确认权限收窄，才能接收协作者的纯文本输入。
  执行前再次检查授权和实际会话配置。任一步失败都拒绝输入。撤销后下次打开时重新按所有者配置决定凭据。
- Host 从连接确定所有者和访客，从 MCP 会话凭据确定发送消息的 Agent。请求头只能提供上下文，不能证明作者身份。
  其他会话只显示调用方的短 ID。
  首条和后续输入只使用已接受的回执，按目标 Agent 和客户端消息 ID 匹配时间线项。
  不允许用新回执认领历史消息，忽略业务参数中自填的作者。
  缺少可验证记录时不推断作者。设备名称和客户端类型都不能证明操作者的账号或硬件属性。

## 后果

改角色或访问规则会结束旧连接，客户端需重连。撤销授权仍按既有创建授权清理资源。
规则与分享共用已有 Host 存储及版本写入顺序。已验证设备表示中心校验过注册密钥的签名。
具有执行权的任务仍可能以 Host 的操作系统账号运行，所有者只能把执行权授予可信任的人。
