---
id: ADR-1218
status: accepted
date: 2026-12-24
amends:
  - providers/adr-308-omp-host-orchestration.md
paths:
  - crates/provider/core/src/ports/native_mcp.rs
  - crates/provider/runtime/src/mcp_servers
  - packages/protocol/src/mcp-servers.ts
  - apps/mobile/src/mcp-servers
---

# ADR-1218：Host 管理各 Agent CLI 的原生 MCP 配置

- 关系：修订 [ADR-308](adr-308-omp-host-orchestration.md) 中「不新增通用 MCP 配置能力」一条。OMP 仍自行加载和运行其 MCP 服务器，
  Ait 只在所有者操作时修改它的用户级配置。

## 背景

用户在同一台机器上使用多个 Agent CLI，每个 CLI 都有自己的 MCP 配置文件、字段名和停用方式。
在各 CLI 间启停、同步同一个服务器需要逐个手工修改文件，Ait 此前只向自己启动的会话注入工具，不涉及这些配置。

这些文件属于用户和 CLI：CLI 会随时改写，内容里有注释、Ait 不认识的字段和明文凭据，写坏一个文件会让 CLI 无法启动。
写入它们还等于决定 CLI 之后会运行哪些程序。

## 决策

- **原生配置文件是唯一事实来源。** Ait 不保存一份服务器定义库再同步到各 CLI，否则用户或 CLI 直接修改文件后会出现两份不一致的事实。
  同名条目在各 CLI 中的差异如实显示，由用户选择以哪一份为准。
- **代存是唯一例外。** 没有单项停用开关的 CLI（目前是 Claude Code）停用条目时，原文移到 `<data-dir>/parked-mcp-servers.json`，
  文件仅所有者可读写。先保存再从原生文件删除，启用时先写回再清除；原生文件重新出现同名条目时以原生为准。
- **adapter 只翻译文本，运行时独占文件访问。** adapter 经 `provider-core` 的 `NativeMcp` 端口声明配置路径、解析条目、
  对单个名称应用一次修改。大小上限、原子替换、写前比对、冲突重试和多文件回滚只在 `provider` 运行时实现。运行时不按 provider id 分支。
- **只改目标条目。** 其余内容、顺序和注释保留；形状无法理解的文件上报为无法读取，任何操作都不写入。
- **含义会变的值不跨 CLI 写入。** 端口的 `rewrites` 声明某个值是否会被该 CLI 展开或执行。复制和保存要求来源与目标的判断一致，
  目标已经持有的值除外，避免字面量变成命令，或引用变成字面量。
- **只对 Host 所有者开放。** `agent.mcp.{list,get,set_enabled,save,remove}` 对所有访客拒绝，包括整机分享和读取，也不作为 daemon MCP 工具提供给模型。
  响应不含环境变量和请求头的值；保存时以 `null` 表示沿用 `source` 所指 CLI 中已有的值。
- **范围限于用户级配置。** 不含项目级配置、插件提供的服务器、MCP 市场，以及 Ait 自身代理或转发 MCP 流量。

## 后果

- 客户端经 `mcpServerManagement` 特性识别支持此功能的 Host，旧 Host 上页面提示需要更新。
- 改动对新打开的会话生效，Ait 不重载正在运行的会话；OAuth 登录状态不随复制迁移。
- 新 adapter 要参与管理，只需实现 `NativeMcp`；CLI 改变配置格式时，在对应 adapter 内跟进。
- 命令参数和地址不视为凭据，会原样返回给所有者。把密钥写在参数或地址中的用户会在界面上看到它们。
- 代存条目依赖 Ait 的数据目录。删除该目录会丢失 Claude Code 中已停用的条目，卸载前需要先重新启用。
