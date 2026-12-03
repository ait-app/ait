# Session

Session 是某个 Provider 在某个目录中的一次可恢复的运行实例，连同它的对话。界面上的一个 Agent 标签页、
任务看板上的一个任务、Bot 背后的隐藏会话，都是一个 Session。

> 源码、线路协议和其他文档把它叫作 Agent：记录类型是 `PersistedAgentRuntimeRecord`，标识字段是
> `agentId`，方法是 `agent.*.request`，客户端类型是 `Agent`。本目录统一称 Session，
> 把 Agent 一词留给[配置预设](agent.md)，见[命名约定](README.md#命名约定)。

执行、所有权和恢复的生效规则见 [Provider 规格](../provider.md#执行与会话所有权)；本页只说明结构。

## 标识

一个 Session 涉及两个不同的标识，分属 Ait 和原生 Provider：

- **Session 标识**（字段名 `id`，线路上是 `agentId`）：Ait 分配和持有的稳定身份。受管 Session 的标识由创建请求
  指定或由服务端生成 UUID；观测到的子 Session 的标识由 Provider、根原生会话和原生子 ID 派生，形如
  `observed_<sha256>`，重复观测得到同一个值。
- **原生会话标识**（`persistence.sessionId`）：Provider 自己的会话 ID，用于恢复。它在原生会话建立后才出现，
  而且可能变化（例如原生会话回退之后），不能用来寻址 Session。

## 层次

| 层             | 类型                                  | 位置                                                                                                      |
| -------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 持久记录       | `PersistedAgentRuntimeRecord`         | [`domain::agent_runtime`](../../../crates/domain/src/agent_runtime.rs)                                    |
| 登记端口       | `AgentRuntimeRegistry`                | [`domain::agent_runtime::registry`](../../../crates/domain/src/agent_runtime/registry.rs)                 |
| 文件实现       | `FileBackedAgentRuntimeRegistry`      | [`persistence`](../../../crates/persistence/src/storage/agent_runtime.rs)                                 |
| 进程内活动状态 | `LiveAgent`（由 `AgentManager` 持有） | [`provider::service::agent_manager`](../../../crates/provider/runtime/src/service/agent_manager.rs)       |
| 原生会话句柄   | `AgentSession`、`AgentSessionSpec`    | [`provider_core::ports::agent_session`](../../../crates/provider/core/src/ports/agent_session.rs)         |
| 对话内容       | `Timeline` 的行                       | [`provider::storage::timeline`](../../../crates/provider/runtime/src/storage/timeline.rs)                 |
| 线路投影       | `AgentSnapshotPayload`                | [`provider::protocol::agent_lifecycle`](../../../crates/provider/runtime/src/protocol/agent_lifecycle.rs) |
| 客户端模型     | `Agent`                               | [`session-store.ts`](../../../apps/mobile/src/stores/session-store.ts)                                    |

这些层回答的问题不同：

- **持久记录**是 Session 的全部长期事实，进程重启后只剩它。没有活动进程的 Session 仍然有完整的记录，
  状态为 `closed`。
- **`LiveAgent`** 只在 daemon 持有该 Session 的原生进程时存在。它包着一份记录的副本，加上原生会话句柄、
  当前轮次、待处理的事件和许可等运行期状态。同时存活的数量有上限。
- **`AgentSession`** 是各 Provider adapter 实现的 trait 对象，代表一个活动的原生会话。关闭它只释放资源，
  不删除原生历史。
- **[Timeline](timeline.md)** 保存对话的展示投影。它是追加式的索引，权威历史仍在原生 Provider 手里。
- **线路投影**从记录出发，补上只有活动时才知道的事实（当前轮次、可用模式、待处理权限、能力标志），
  并去掉不该外泄的内容。

## 关键字段

持久记录 `PersistedAgentRuntimeRecord`：

- 归属与位置：`provider`、`cwd`、`workspaceId`。`workspaceId` 可为空；有值时 Session 归属该
  [Workspace](workspace.md)。
- 生命周期：`lastStatus`，取值 `initializing`、`idle`、`running`、`error`、`closed`，缺省为 `closed`。
  `archivedAt` 是软删除时间。`lastError` 是可以展示给用户的最近一次错误。
- 三份容易混淆的配置数据：
  - `config`（`StoredAgentConfig`）：**期望**配置，即用户选的模式、模型、思考等级、功能开关、
    系统提示词和 MCP server 定义。
  - `runtimeInfo`（`StoredAgentRuntimeInfo`）：Provider 上报的**实际**生效值。两者不一致是正常的，
    例如用户未指定模型时只有 `runtimeInfo` 里有模型。
  - `persistence`（`AgentPersistenceHandle`）：恢复原生会话所需的句柄，包含原生会话标识和
    Provider 私有的元数据。
- 模型预设：`modelPreset` 记录所选 Provider [模型预设](model-preset.md#session-如何引用预设)的身份，以及离开预设时要恢复的原有设置；
  `configRevision` 是期望配置的单调修订号，用来拒绝过期的预设读取。
- 展示：`title`、`titleOrigin`（标题来自提示词还是来自生成；手动或原生标题没有这个字段，以保护手动修改）、
  `labels`（任意字符串键值，也承载委派关系等元数据）。
- 提醒：`requiresAttention`、`attentionReason`（`finished`、`error`、`permission`）、`attentionTimestamp`。
  `mutedAttention` 记下一次不应触发通知的提醒的时间戳，只有与当前 `attentionTimestamp` 相等时才生效。
- 时间：`createdAt`、`updatedAt`、`lastActivityAt`、`lastUserMessageAt`，都是字符串。
- 可见性与归属：`internal` 为真的记录不出现在公开目录中；`owner` 是内部 Session 的持久属主，
  Bot 的隐藏会话即 `internal` 且有 `owner`。
- 观测：`observation`（`ObservedAgent`）只在观测到的子 Session 上出现，见下节。

启动原生会话时用的 `AgentSessionSpec` 由 `provider`、`cwd`、`config` 加两项**从不持久化**的值组成：
由 Workspace 记录推导的写入限制，以及是否向 Provider 索取下一条提示词的预测。

## 受管与观测

Session 分两种，线路投影用 `management` 字段区分：

- **受管（managed）**：Ait 持有交互式 writer，可以发送输入、取消和恢复。
- **观测（observed）**：从某个受管 Session 的原生进程里观测到的子执行，只读。它的 `observation` 记录
  根 Session、直接父 Session、原生子 ID、观测到的执行状态和观测通道的健康度。这份绑定只用来读历史，
  不授予独立恢复或修改子执行的权力。

父子关系有两个来源：受管子 Session 的父标识写在 `paseo.parent-agent-id` 标签里；观测子 Session 的父标识
来自经过校验的 `observation`。线路投影的 `parentAgentId` 优先取 `observation` 中的父标识，没有时才取标签，
所以观测子 Session 的父子关系不受用户可编辑的标签影响。

## 存储

| 文件（数据目录下）              | 内容                                                    |
| ------------------------------- | ------------------------------------------------------- |
| `agents/agents.json`            | 全部 Session 记录，外加最近变更时间和是否正常关闭的标记 |
| `agents/timeline.sqlite3`       | 对话的展示投影                                          |
| `agents/side-questions.sqlite3` | BTW 侧会话的话题与收据                                  |
| `agents/usage.sqlite3`          | 用量账本                                                |

`agents.json` 整份缓存在内存中，写入分两档：结构性变更立即落盘，用量、`runtimeInfo` 和输入时间戳延迟到
定期刷新或关闭时写出。因此崩溃后文件里的这几项可能落后，启动时由 Timeline 补齐输入时间戳。
读取方拿到的是已提交的不可变快照，其中已经包含尚未落盘的延迟更新。

## 不变量与生命周期

- 标识创建后不变，创建时拒绝与已有记录或活动 Session 重复的标识。
- `closed` 不是结束：它只表示当前没有原生进程持有这份记录，凭 `persistence` 可以再次恢复。
  归档写入 `archivedAt` 并保留记录，删除才移除记录。
- 每个 Session 标识同一时刻只有一个交互式 writer；同一 Session 的修改按顺序执行，
  不同 Session 之间互不阻塞。
- 环境变量形式的启动凭据只保存在内存中，不写入记录。
- Session 不引用 [Agent](agent.md) 预设，见 [Agent 与 Session 的关系](agent.md#与-session-的关系)。

## 容易混淆的名称

源码中名字带 Session 的类型很多，下面这些都**不是**本页所说的 Session：

| 名称                                                                            | 实际含义                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `AgentSession`（`provider-core`）及各 adapter 内的 `Session`                    | 一个活动的原生 Provider 会话，是 Session 的运行期句柄 |
| `persistence.sessionId`、`runtimeInfo.sessionId`                                | 原生 Provider 的会话 ID                               |
| `SessionEvents`、`SessionConnection`、`SessionSubscription`（`model::session`） | 客户端连接的在线状态与事件订阅                        |
| `SessionState`（客户端 `session-store.ts`）                                     | 客户端针对一台主机保存的全部状态，按 `serverId` 索引  |
| `host_link::Session`                                                            | 主机的运行租约，与长期授权相区别                      |
| `relay` 中 Hub 的 `Session`                                                     | Hub 内一个会话任务持有的状态                          |
| `api::guest::Session`、`api::automation::Session`                               | 一条访客连接或自动化连接的作用域                      |
| BTW 侧会话                                                                      | 附着在某个 Session 上的辅助问答，不是独立的 Session   |
