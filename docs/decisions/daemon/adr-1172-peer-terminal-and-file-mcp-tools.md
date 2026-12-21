---
id: ADR-1172
status: accepted
date: 2026-12-21
amends:
  - daemon/adr-295-mcp-tool-naming-and-aliases.md
  - daemon/adr-305-cross-host-mcp-peer-sessions.md
paths:
  - crates/api/src/mcp
  - crates/api/src/mcp.rs
  - crates/api/src/guest/policy/resources.rs
  - crates/domain/src/bot/permissions.rs
  - crates/filesystem/src/files
  - packages/protocol/src/paseo-tool-presentation
  - skills/ait-orchestration
---

# ADR-1172：跨主机 MCP 开放终端与工作区文件工具

将受管终端与工作区文件操作纳入 `aitd` 的跨主机（`peer`）MCP 工具目录，使同账号主机和 Hub MCP（如 Gemini `@Ait`）可以在不启动本地编码 Agent 会话的情况下，直接管理目标工作区的终端与文本文件。配套中心侧改动见 [ait-server PR #33](https://github.com/ait-app/ait-server/pull/33)。

## 背景

[ADR-305](adr-305-cross-host-mcp-peer-sessions.md) 将跨主机调用限制在 13 个编排工具（`agent_*`、`workspace_*`、`provider_*`、`profile_list`），终端不跨主机，MCP 目录中也没有直接读写工作区文件的工具。远程客户端若要在目标工作区打开终端调试或直接编辑文件，只能委托本地编码 Agent 会话间接执行，无法满足直接操作终端与文件的场景。

此外，现有 `fs.explorer.request` 只支持整文件预览（512 KiB，无分页），`fs.file.write.request` 只覆盖已有文件且缺乏字面量局部替换，难以在 Hub `peer` 会话的 1 MiB 单消息上限下安全高效地完成读写与编辑。

## 决策

### 1. 命名词表扩展（修订 ADR-295）

- 在 [ADR-295](adr-295-mcp-tool-naming-and-aliases.md) 的域词表中新增 `file`（共 8 个工具：`file_list`、`file_search`、`file_read`、`file_edit`、`file_write`、`file_create`、`file_rename`、`file_delete`），动作词表新增 `edit` 与 `search`。
- 8 个 `file_*` 工具在 `domain::bot::permissions::TOOLS` 中统一登记为 `HostOnly`，不静默扩大 Workspace Bot 或子树凭据权限；`file_delete` 标记 `destructive: true`。
- `terminal_list` 与 `terminal_create` 增加可选参数 `agentId`；`terminal_send` 增加可选布尔参数 `submit`（为 `true` 时在 `keys` 后追加 `\r`）。

### 2. 跨主机工具集合与边界（修订 ADR-305）

- 将 5 个 `terminal_*` 工具与 8 个 `file_*` 工具标记 `"peer": true`，使跨主机可调用工具从 13 个扩展到 26 个；`hostId` 路由说明同步覆盖终端与文件工具。脚本、定时任务、心跳、权限审批、记事本、Bot 与工单工具仍不跨主机，且对端仍不能二次转发（拒绝 `hostId`）。
- **统一位置解析**：`terminal_list`、`terminal_create` 与全部 `file_*` 共享 `resolve_placement`，支持 `workspaceId`、`agentId` 或 `cwd`。传入 `agentId` 时经 `agent.get.request`（`publicOnly: true`）解析其所属 Workspace，并在分发下游 RPC 前剥离 `agentId`（`terminal.create.request` 拒绝非空 `agentId`）；`agentId` 与 `workspaceId` 不一致，或 `cwd` 越出所选 Workspace 时拒绝。
- **对端准入与只读保护**：peer 调用 `terminal_create` 与 `file_*` 必须至少提供 `workspaceId`、`agentId` 或 `cwd` 之一；peer 对明确指向 `readOnly: true` Workspace（或无法读取的 Workspace）的变更型终端与文件调用返回拒绝，只读查询保持放行。
- **Bot 作用域隔离**：Bot 作用域调用者在 `terminal_list`/`terminal_create` 传入 `agentId` 时，必须经过 `reachable` 与授权 Workspace 校验后再转换为规范 `workspaceId` 并移除 `agentId`，防止借 `agentId` 越权。
- 接受 `mcp.acceptPeers` 的安全语义不变：打开开关仍意味着信任本账号的全部主机；与本机 Host 级对齐，允许在 `terminal_create` 与 `file_*` 中传 `cwd`（文件访问仍严格经 `LocalFiles::scoped` 与 `DaemonState` 限制在 `cwd` 之内并屏蔽 `local-api.token` 与数据库）。

### 3. 文件系统 RPC 契约与访客保护

- 在 `crates/filesystem/src/files` 新增两个方法：
  - `fs.file.read.request`（读权限）：按行分页读取 UTF-8 文本（默认 200 行 / 64 KiB，上限 2000 行 / 256 KiB，单文件读取上限 4 MiB），按 UTF-8 字符边界截断并返回 `revision`。
  - `fs.file.edit.request`（写权限）：对已有 UTF-8 文本（上限 1 MiB）执行字面量替换，默认要求唯一匹配（含重叠检测），`replaceAll: true` 替换全部非重叠匹配，原子临时文件持久化并在写入前二次校验版本锁。
- 向后兼容扩展 `fs.file.write.request`（`expectedModifiedAt` 变为可选，新增 `createIfMissing` 与 `createParents`）与 `fs.entry.create.request`（新增 `content` 与 `createParents`）。覆盖已有文件仍强制要求 `expectedRevision` 或 `expectedModifiedAt`，否则返回冲突；新建文件默认允许在缺少版本锁时独占创建（`persist_noclobber`）。
- MCP 层将 `file_edit` 与 `file_write` 的结果扁平化为顶层 `accepted`/`conflict`/`error`，使 `tool_result` 对冲突和错误统一标记 `isError: true`；`file_search` 始终传递解析后的 `cwd`，防止回落到 `$HOME`。
- 访客策略 `crates/api/src/guest/policy/resources.rs` 将 `fs.file.edit.request` 纳入项目配置文件（`ait.json`、`paseo.json`）保护分支，与 `fs.file.write.request` 一致。

## 后果

- 修订 [ADR-295](adr-295-mcp-tool-naming-and-aliases.md)：域词表增加 `file`，动作词表增加 `edit`、`search`。
- 修订 [ADR-305](adr-305-cross-host-mcp-peer-sessions.md)：跨主机工具从 13 个扩展到 26 个，新增统一 `agentId` 定位解析与只读 Workspace 变更保护；权限模型和单跳约束不变。
- `crates/filesystem` 的文件方法数从 11 个增至 13 个，现有桌面与 Web 客户端继续发送 `expectedModifiedAt` 时行为保持兼容。
- 混布期间未升级的旧版 `aitd` 对新工具返回 `-32602 "Unknown or unavailable tool"`，由 Hub MCP（`ait-server` PR #33）翻译为明确的版本升级提示。
- 本决策不引入新的独立远程会话实体；终端与文件仍归属 Workspace（或调用者指定的 `cwd`）。
