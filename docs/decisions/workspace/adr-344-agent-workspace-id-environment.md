---
id: ADR-344
status: accepted
date: 2026-12-05
paths:
  - crates/provider/core
  - crates/provider/native
  - crates/provider/runtime
  - crates/provider/claude
  - crates/provider/codex
  - crates/provider/omp
  - crates/provider/pi
  - crates/provider/opencode
  - crates/provider/minimax
  - crates/provider/antigravity
  - crates/provider/deepseek-harness
---

# ADR-344：Agent 进程通过 `AIT_WORKSPACE_ID` 得知自己的 Workspace

## 背景

MCP 已经提供 `workspace_rename`、`workspace_archive` 和 `workspace_create`，但 Agent 不知道自己属于哪个
Workspace：调用只自动携带 `X-Ait-Agent-Id`。`workspace_rename` 省略 `workspaceId` 时可以凭调用者推导，
`workspace_archive` 则必须显式给出 id；Agent 里的 shell 脚本、技能和子进程也没有任何途径取得它。
Paseo 0.16.0（#8939）为此向 Agent 进程注入 Workspace id。

Agent 的 Workspace 归属记录在 `PersistedAgentRuntimeRecord.workspaceId`，只有运行时知道；
原生进程由各 adapter 启动，`AgentEnvironment` 只承载调用方给的临时覆盖，并且只在创建时生效，
恢复会话不经过它，不支持它的 adapter 还会拒绝非空覆盖。

## 决策

1. **端口在 `AgentSessionSpec` 上增加 `workspace_id`。** 它与 `confinement`、`prompt_suggestions`
   一样只描述这一次启动，不随 Agent 持久化。运行时在每次创建、恢复、BTW 侧会话和 rewind 启动前，由
   `agent_manager::confinement` 按记录里的 `workspaceId` 填写，与推导沙箱 confinement 是同一个入口，
   所以所有启动路径一致，Agent 改变归属后下一次启动即使用新值。
2. **adapter 在每个承载 Agent 会话的原生进程上调用 `provider_native::workspace::export`。**
   有 Workspace 时设置 `AIT_WORKSPACE_ID`，没有时删除该变量，使嵌套运行的 daemon 不会把自己所在 Agent
   的 Workspace 传给无归属的 Agent。调用放在应用 `AgentEnvironment` 覆盖之后，宿主给出的标识优先。
   同一会话内的重启（Codex 的配置重连、OMP 的重启）沿用首次启动的值。只做模型目录探测、
   用量或版本查询等不承载 Agent 的辅助进程不设置。
3. **它是定位信息，不是凭据。** 变量只给出 id；调用 MCP 仍凭 `X-Ait-Agent-Id` 与 MCP 令牌，
   只读和沙箱 Workspace 的工具限制照旧按调用者判断。

## 后果

- 所有内置 adapter（Claude Code、Codex、Pi、Oh My Pi、OpenCode、MiniMax Code、Antigravity、
  DeepSeek Harness 的 ACP 与原生 Host）都导出该变量；新增 adapter 须在会话进程上调用同一个函数。
- `AgentSessionSpec` 多了一个字段，构造它的代码都要显式给出 `workspace_id`，大多为 `None`，
  由运行时在启动前覆盖。
- MCP `workspace_archive` 与 `workspace_rename` 的说明提示 Agent 从该变量取得自己的 Workspace。
