# Workspace

Workspace 是 Project 之下的一个具体工作目录：仓库的主 checkout、一个 linked worktree，或一个普通目录。
它是 Session、终端、定时任务、Bot 和记事本的归属单位，也是侧边栏里的一行。

登记、Git 操作、checkout 刷新和沙箱的生效规则见 [Workspace 规格](../workspace.md)；本页只说明结构。

## 标识

- `workspaceId`：不透明字符串，新分配的形如 `wks_` 加 16 位十六进制（8 个随机字节），由
  [`generate_workspace_id`](../../../crates/domain/src/workspace/registry.rs) 生成。读取时也接受历史 ID。
- `workspaceId` 与目录不是一一对应的：同一目录可以登记多个 Workspace。凡是按归属做的事（活动状态、
  attention、Session 归属）都以 `workspaceId` 为准，不按路径相等推断。

## 层次

| 层            | 类型                          | 位置                                                                                        |
| ------------- | ----------------------------- | ------------------------------------------------------------------------------------------- |
| 持久记录      | `PersistedWorkspaceRecord`    | [`domain::workspace::records`](../../../crates/domain/src/workspace/records.rs)             |
| 登记端口      | `WorkspaceRegistry`           | [`model::workspace::registry`](../../../crates/model/src/workspace/registry.rs)             |
| 文件实现      | `FileBackedWorkspaceRegistry` | [`persistence`](../../../crates/persistence/src/storage/registry/workspaces.rs)             |
| 变更事件      | `WorkspaceMutation`           | [`domain::workspace::registry`](../../../crates/domain/src/workspace/registry.rs)           |
| checkout 快照 | `WorkspaceRuntimeSnapshot`    | [`domain::workspace::runtime`](../../../crates/domain/src/workspace/runtime.rs)             |
| 活动状态      | `WorkspaceStateBucket`        | [`domain::workspace::activity`](../../../crates/domain/src/workspace/activity.rs)           |
| 线路投影      | `WorkspaceDescriptorPayload`  | [`domain::workspace::protocol`](../../../crates/domain/src/workspace/protocol/workspace.rs) |
| 客户端模型    | `WorkspaceDescriptor`         | [`session-store.ts`](../../../apps/mobile/src/stores/session-store.ts)                      |

理解这个结构的关键是区分三类来源不同的数据，它们在线路投影里被拼成一个对象：

1. **持久记录**：存在 `projects/workspaces.json`，只有身份、位置、命名和归档等用户或创建流程决定的事实。
2. **checkout 快照**：Git 与 Forge 的只读观测（当前分支、是否有改动、领先落后、diff 统计、PR 与检查）。
   它是缓存，不落进 Workspace 记录，字段缺失可能只是还没刷新完。
3. **活动状态**：由各活动来源即时汇总出的一个桶，同样不落盘。

## 关键字段

持久记录 `PersistedWorkspaceRecord`：

- 归属与位置：`projectId`、`cwd`、`kind`。`kind` 为 `local_checkout`、`worktree` 或 `directory`。
  `cwd` 是用户选中的目录，可能是仓库的子目录。
- checkout 事实：`worktreeRoot`（checkout 的准确根，目录被删后仍保留）、`mainRepoRoot`（linked worktree
  对应的主仓库）、`branch`、`baseBranch`、`isPaseoOwnedWorktree`（worktree 是否由本 daemon 创建和管理；
  字段名保留 Paseo 拼写以兼容已有文件）。
- 命名：`displayName` 是创建时推导出的持久名字，`title` 是显式覆盖，空字符串仍算覆盖。
  `autoName` 表示这个 Workspace 还有资格按首条提示词自动命名，手动改标题后清除。
- 整理：`pinnedAt`、`labels`。`labels` 区分“字段缺省”和“空数组”，null 不合法。
- 信任与隔离：`untrustedSource` 记录需要显式信任决定的来源（目前是来自变更请求的 checkout）；
  `sandbox` 记录操作系统级的写入限制等级，未沙箱化和历史记录都没有这个字段。
- 时间：`createdAt`、`updatedAt`、`archivedAt`；`autoArchivedChangeRequestUrl` 记录已经触发过自动归档的变更请求。

线路投影 `WorkspaceDescriptorPayload` 在此之上增加：

- 内嵌的 Project 字段（名称、根路径、类型）和一份 `ProjectPlacementPayload`，见 [Project](project.md#嵌入其他结构时的形状)。
- `status`、`statusEnteredAt`、`activityAt`：活动状态及其进入时间。
- `diffStat`、`gitRuntime`、`githubRuntime`、`forge`：来自 checkout 快照。
- `scripts`：Workspace 脚本与服务的运行状态。

## 活动状态

`WorkspaceStateBucket` 有五个值，优先级从高到低为 `needs_input`、`failed`、`running`、`attention`、`done`。
每个活动来源实现 `WorkspaceActivitySource`，报告若干“某个 `workspaceId` 当前处于某个桶”的贡献；
目录服务对每个 Workspace 取优先级最高的一个，并记住进入该桶的时间。

当前的来源是 Session（Provider 运行时）和终端。Session 一侧只看未归档、非内部、非观测的 Session：
根 Session 按自己的状态和 attention 贡献一个桶，子 Session 只在运行时向根 Session 所在的 Workspace 贡献
`running`。所以 Bot 的隐藏会话不影响 Workspace 状态，子 Session 的完成或失败也不会单独把 Workspace 标成
`done` 或 `failed`。

## 不变量与生命周期

- 创建有两种来源：登记一个已有目录，或新建一个 linked worktree。worktree 先执行 Git 再登记记录，
  登记失败时移除刚建的 worktree。
- 归档是软删除：记录保留并写入 `archivedAt`，之后才清理托管 worktree 的 checkout。
  `worktreeRoot`、`baseBranch` 等字段在归档后保留，供恢复时使用。
- 移除 Project 会归档它名下所有未归档的 Workspace。
- Workspace 的写入限制等级存在记录里，但真正允许写哪些路径是在每次启动 Session 时由记录推导的
  （[`domain::workspace::sandbox`](../../../crates/domain/src/workspace/sandbox.rs)），不随 Session 持久化。
