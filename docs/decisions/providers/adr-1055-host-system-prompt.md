---
id: ADR-1055
status: accepted
date: 2026-12-14
paths:
  - crates/provider/core
  - crates/provider/runtime
  - crates/provider/claude
  - crates/provider/codex
  - crates/provider/opencode
  - crates/provider/omp
  - crates/provider/minimax
---

# ADR-1055：主机系统提示作为会话私有的启动覆盖层

## 背景

daemon 配置 `appendSystemPrompt` 可以保存和读取，设置页也写着“为所有智能体添加系统提示词”，但运行时从未读取它：
在 0.3.16 上用离线 Codex 夹具设置该字段后创建 Agent，`thread/start` 的 `developerInstructions` 只有 Agent 自己的
`systemPrompt`，主机文本没有出现在任何原生请求中。

把它接进会话启动时有三个约束：

- adapter 会把每次收到的配置与启动配置比较。Codex、OpenCode 与 Oh My Pi 发现系统提示变化时重启原生进程，
  MiniMax Code 直接拒绝输入和配置更新，Claude Code 只在启动参数中接收系统提示。
- Pi、DeepSeek Harness 与 Antigravity 在配置校验中拒绝任何系统提示。把主机文本写进它们的配置会让所有 Agent 无法创建。
- Agent record 的 `config.systemPrompt` 是用户为该 Agent 写的。把主机文本并入其中会在每次恢复时再追加一份，
  清空设置后也无法收回。

## 决策

1. **主机文本只进入启动配置。** 运行时在所有主会话启动共用的 `prepare_launch` 中读取 `appendSystemPrompt`，
   去除首尾空白后接在 Agent 自己的系统提示之后（中间空一行）；Agent 没有自己的系统提示时它就是系统提示。
   它不写入 Agent record、持久句柄或 Timeline，因此恢复、重启和导入都只有一份，清空设置后下一次启动不再携带。
2. **与 daemon MCP 绑定合并为一个启动覆盖层。** `agent_manager::mcp::LaunchOverlay` 保存本次启动的 MCP 绑定和主机文本，
   由存活会话持有，并叠加到该会话之后收到的每一份有效配置上（输入、配置更新、预设选择），
   使 adapter 始终看到与启动时相同的系统提示。设置的修改在 Agent 下一次启动时生效，不影响已启动的会话。
3. **是否可交付由 adapter 声明。** `AgentClient::supports_system_prompt`（默认 `false`）表示该 adapter 的会话把
   `StoredAgentConfig::system_prompt` 作为模型指令交付。Claude Code、Codex、OpenCode、Oh My Pi 与 MiniMax Code 声明它；
   其余 adapter 的会话照常启动且不带主机文本。运行时按声明决策，不比较 provider id
   （[ADR-299](adr-299-runtime-reads-adapter-capabilities.md)）。
4. **内部会话和只读历史不追加。** Bot 自己的隐藏会话只使用 Bot 的指令；读取归档 Agent 的历史不运行轮次。
   标题、摘要等元数据生成与 BTW 侧会话不经过 `prepare_launch`，同样不带主机文本。
   访客在共享工作区创建的 Agent 与其他 Agent 一样追加。
5. **超限时保留 Agent 自己的系统提示。** 系统提示合计不超过 64 KiB（各 adapter 共同接受的上限）且不含 NUL。
   主机文本自身超限或含 NUL、或与 Agent 自己的系统提示合计超限时不追加，只记录不含文本内容的告警，会话照常启动。

## 后果

主机系统提示对声明能力的五个 Provider 生效。用户修改设置后，已在运行的会话继续使用启动时的文本，
直到该 Agent 下一次启动（新建、关闭后恢复、daemon 重启）。三个不接受系统提示的 Provider 和 Bot 隐藏会话不带该文本，
设置页的说明文字尚未反映这一点。

主机文本在原生程序一侧的可见范围与 Agent 自己的系统提示相同：Claude Code 经进程参数接收，
Codex 把它保存在自己的线程历史中。访客创建的 Agent 也带主机文本，访客可以让 Agent 复述它；
这与该 Agent 的原生程序本来就会加载的用户级指令文件范围相同。

现行规则见 [Provider 规格](../../architecture/provider.md#主机系统提示)。
