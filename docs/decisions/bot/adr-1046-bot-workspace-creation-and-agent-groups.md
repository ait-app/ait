---
id: ADR-1046
status: accepted
date: 2026-12-13
amends:
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - bot/adr-222-single-agent-mode-no-bot-workspaces.md
paths:
  - crates/domain/src/bot.rs
  - crates/domain/src/bot/permissions.rs
  - crates/api/src/mcp
  - crates/api/src/capabilities.rs
  - crates/bot/src/instructions.rs
  - crates/bot/src/service.rs
  - crates/bot/src/state/catalog.rs
  - packages/protocol/src/bot
  - packages/client/src/protocol
  - apps/mobile/src/bots
  - apps/mobile/src/stores/workspace-layout-storage.ts
---

# ADR-1046：Workspace 管理者并入 Bot：Bot 可在本项目创建 Workspace，Agent 权限拆分

后续修订：[ADR-1075](adr-1075-bot-manage-scope.md) 让 `manage_agents` 可限定为 Bot 自己启动的 Agent。

- 关系：修订 [ADR-222](adr-222-single-agent-mode-no-bot-workspaces.md) 第 2–4 节（Bot 不创建 Workspace）
  与 [ADR-215](adr-215-bot-permissions-and-scoped-mcp.md) 的 `agents` 分组；移除 0.3.9 加入的实验性
  Workspace 管理者标签页（PR 963，未立 ADR）。

## 背景

PR 963 在 Bot 旁边加了一个实验性的“Workspace 管理者”标签页：一个带 `ait.workspace-manager` 标签的普通
Agent，按协调者指令在当前 Workspace 启动 Agent，或在同一 Project 新建 Workspace 后启动 Agent，并在破坏性或对外的操作前征求同意。
它与 Bot 的定位（每个 Workspace 的管理者，见 [ADR-213](adr-213-single-workspace-manager-bot.md)）重复，
用户决定去掉独立标签页，把功能并入 Bot。Bot 已有任务、通知、Channel 与权限，缺的是 ADR-222 去掉的“新建 Workspace”。
用户同时要求能单独关闭 Bot 的 Workspace 创建与 Agent 创建；原 `agents` 分组把创建与提示、改设置绑在一起。

## 决策

1. **删除 Workspace 管理者标签页。** 标签类型 `workspace_manager`、面板、启动器入口与 `ait.workspace-manager` 标签的客户端隐藏全部移除。
   布局存储仍接受已保存的 `workspace_manager` 标签并把它读成 Bot 标签（严格模式的 schema 否则会丢掉整个布局），
   兼容到 2027-06-30。已创建的管理者 Agent 不再被隐藏，作为普通 Agent 出现，用户可以归档。
2. **新分组 `create_workspaces`（默认关闭）授予 `workspace_create`。** 作用域调用只能新建 `worktree` 或 `sandboxed-worktree`
   隔离的 Workspace；`projectId` 固定为根 Workspace 的项目（请求其他项目、给出 `path`、根不属于项目或带 `idempotencyKey` 均返回 `Forbidden`），
   worktree 从项目根切出。新建成功后 Workspace 记入 Bot 的 `workspaces`，Bot 及其子树可在其中启动 Agent；
   每个 Bot 至多记录 64 个（`ResourceExhausted`），归档后自动移出作用域（沿用 ADR-222 第 4 节保留的机制）。
   分组只决定工具是否可见，子树 Agent 与 Bot 同受此限。
3. **`agents` 拆为 `create_agents`（`agent_create`）与 `manage_agents`（`agent_prompt`、`agent_update`、`agent_mode_set`）。**
   两者默认开启。`agents` 退役：协议与存储仍接受，规范化时替换为两个新分组；未规范化的旧配置按两个分组授权。
   关闭 `create_agents` 时 Bot 指令说明不能启动 Agent，请用户自行启动或在设置中开启。
4. **能力发现。** Host 在 `workspace-bots-v2` 之外宣告 `workspace-bot-permission-groups-v1`；客户端据此显示分组后的新开关，
   否则仍显示单个 Agents 开关且不提供 Workspace 创建。不认识新分组的旧客户端无法解析使用了新分组的 Bot 视图（实验功能，接受）。
   降级到不认识新分组的 daemon 时，已保存的新分组无法读取（同上）。
5. **确认规则并入 Bot 指令。** Bot 在用户没有要求的破坏性或对外操作（取消或归档 Agent、删除定时任务、合并 PR、在 Ait 之外发消息、改生产环境）前先询问并等待同意；
   用户要求的工作（包括为它开 PR）不再额外确认。开启 `create_workspaces` 时，指令说明何时为独立或并行的工作新建 worktree Workspace 并在其中启动 Agent。

## 后果

- ADR-222 第 2 节（`workspace_create` 为 `HostOnly`）与第 3 节（不再新增 Workspace 记录）失效；其单一模式的决定不变。
- Bot 新建的 Workspace 与 Agent 都是普通的 Ait 对象，在 Ait 中可见、可接管。
- 允许能运行命令的模式时，Agent 仍可用原生命令绕过这些限制（ADR-215、ADR-222 已接受的风险）。

## 验证

只运行受影响范围的测试：`domain` 的 Bot 权限、`bot` crate、`api` 的 MCP 与作用域测试，以及移动端 bots、布局存储、面板与标签页测试；未运行完整 Rust Workspace 测试。

## Test coverage

未测量覆盖率：本次未请求覆盖率统计。
