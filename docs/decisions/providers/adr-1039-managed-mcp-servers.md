---
id: ADR-1039
status: accepted
date: 2026-12-12
amends:
  - providers/adr-202-agent-mcp-injection.md
paths:
  - bins/daemon/src/host/managed_mcp.rs
  - bins/daemon/src/host/managed_mcp
  - crates/api/src/guest/policy
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/runtime/src/service/managed_mcp.rs
  - crates/provider/runtime/src/service/agent_manager
  - packages/protocol/src/managed-mcp.ts
  - packages/client/src/daemon-client.ts
  - apps/mobile/src/screens/settings/mcp
  - apps/mobile/src/composer/draft
---

# ADR-1039：主机托管第三方 MCP 服务器，按原生会话交付

- 补充说明（2026-12-13）：插件市场沿用同一主机清单。为允许重命名并避免把用户导入的同名连接误认成市场安装项，
  主机另存可选的目录标记。标记只用于展示安装状态，不授予权限。详见[现行规格](../../architecture/provider.md#主机托管的第三方-mcp)。

## 背景

同一项目的多个 Provider 可能使用同一个外部工具。让客户端分别改写原生配置会把凭据扩散到多个文件，
也无法保证远程工作区使用正确的程序和环境。导入现有配置时，用户还需要能继续在 Ait 之外使用原来的 CLI。

## 决策

扩展 [ADR-202](adr-202-agent-mcp-injection.md) 的会话绑定，允许主机所有者另行选择第三方服务器。
内置 `ait` 的开关、凭据和授权规则保持独立。Provider runtime 管理每台主机的清单和选择规则，
daemon 实现读取本机 CLI、解析可执行文件和探测连接的端口。原生 adapter 决定能交付哪些传输。

清单和凭据保存在 daemon 数据目录的同一个私有文件中，以便一批导入能原子提交。
所有者通过单独的 RPC 管理，访客即使共享整台主机也不能使用。预览和读取只返回摘要。
确认导入时重新读取源文件，按主机进程内带随机盐的摘要核对所选定义。源文件有变化时拒绝过期的选择。
只复制可表达且经用户选定的配置，不改写源文件，也不复制 OAuth 登录态。

项目默认值由主机根据 Workspace 记录解析。草稿只保存按服务器 ID 指定的开关。
受管项使用单独的原生名称，避免原生 CLI 把同名连接的地址和凭据递归合并。
在原生会话打开时绑定，在会话重建时重新选择。沿用 [ADR-232](adr-232-agent-mcp-session-delivery.md)
的交付方式，Agent 持久配置和原生持久句柄不保存受管连接。

## 后果

这一方案无需常驻代理。原生 Provider 需要取得连接凭据，同一系统用户及其启动的进程仍可能读到它们。
移除配置不能撤回已交付给进程的凭据，紧急撤销需要在上游服务操作。
原生 CLI 也可能独立加载原始配置，用户在两处同时启用时会看到重复工具。
项目默认值只影响 Ait 的选择，不能限制原生 CLI 自己的访问权限。
详见[现行规格](../../architecture/provider.md#主机托管的第三方-mcp)和[使用手册](../../operations/mcp.md#导入和管理第三方-mcp-服务器)。
