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

## 背景

原来的分享范围回答了访客能接触哪些资源，却无法分别表达观察、投递任务和协作。
整台 Host 的旧授权还允许管理主机。把新权限交给未知版本的中心或默认为旧值会扩大授权。
同一条时间线可以由不同人输入，单靠 Agent 创建者也无法判断某条消息的作者。

## 决策

- 中心确认来访账号、分享和持钥设备，Host 以本机已接受的设置复核身份、范围和权限。
  新分享需要中心显式声明协议能力。旧授权维持原有语义，所有者权限不能通过新角色授予。
- RPC 所属组件声明读写动作。Host 的授权层对已经准入的访客执行通过模式校验的 Cedar 规则，
  拒绝优先。API 继续检查具体资源与创建者，并裁剪结果。授予动作不能越过这两层检查。
- 提交者走专用任务接口，Host 决定任务的执行参数并只返回回执。单会话分享绑定完整 Agent ID，
  只提供查看者和协作者两档。工作区或项目的读写权限不授予操作所有者 Agent 的权限。
- 复用 [ADR-215](../bot/adr-215-bot-permissions-and-scoped-mcp.md) 的作用域凭据注册表。
  单会话范围不包含工作区工具。接受写入分享后，新的原生会话禁用配置和继承的 MCP 服务。
  已经打开的会话必须在空闲时重新打开并确认权限收窄，才能接收协作者的纯文本输入。
  执行前再次检查授权和实际会话配置。任一步失败都拒绝输入。撤销后下次打开时重新按所有者配置决定凭据。
- 只有 Host 能为人类输入确定作者，持久化的输入回执按 Agent 和客户端消息 ID 对应时间线项。
  缺少可验证记录时不推断作者。设备名称和客户端类型都不能证明操作者的账号或硬件属性。

## 后果

改角色或访问规则会结束旧连接，客户端需重连。撤销授权仍按既有创建授权清理资源。
规则与分享共用已有 Host 存储及版本写入顺序。已验证设备表示中心校验过注册密钥的签名。
具有执行权的任务仍可能以 Host 的操作系统账号运行，所有者只能把执行权授予可信任的人。
