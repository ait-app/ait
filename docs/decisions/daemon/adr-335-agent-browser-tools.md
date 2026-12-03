---
id: ADR-335
status: accepted
date: 2026-12-03
amends:
  - daemon/adr-047-daemon-schedule-browser.md
  - daemon/adr-295-mcp-tool-naming-and-aliases.md
paths:
  - crates/browser
  - crates/api/src/mcp
  - apps/mobile/src/desktop/browser
  - apps/desktop/src/features/browser-automation
---

# ADR-335：Agent 通过 MCP 操作桌面工作区浏览器

## 背景

桌面端已有浏览器自动化执行器，daemon 已有按连接关联请求和回调的 broker。已登录页面和文件上传需要明确的授权边界，尤其是一个桌面窗口同时连接多台 Host 时。

## 决策

- 浏览器工具沿用 Paseo 的 `browser_*` 名称与参数，以便复用现有工具展示、提示和操作流程。发现与执行均读取当前 Host 的 `browserTools.enabled`，默认关闭。普通 Agent 继承经过解析的调用者工作区，Bot 凭据和跨 Host MCP 转发不授予浏览器权限。
- daemon 通过 `workspace-browser-tools-v1` 宣告支持带 `workspaceScoped` 的注册。只有明确承诺按来源 Host 和工作区隔离的桌面窗口才能执行 Agent 请求。旧桌面可正常注册，旧 daemon 收到原有注册格式。
- 多个可建标签的窗口同时连接时，Agent 显式选择窗口。窗口 ID 的有效期与注册相同。已知标签的后续操作绑定原窗口，断线后通过重新列举获取新的归属。
- 执行器在本机浏览器中运行，页面沿用工作区的网络路由和登录状态。文件上传要求桌面和工作区共享本机文件系统，并在传给 Chromium 前解析文件真实路径。截图在 MCP 结果中交付为图片。

## 后果

Agent 和用户可以在同一个工作区标签页上交接操作。桌面断开时服务端返回可重试的错误。多个工作区的标签查询各自更新自己的路由记录。
