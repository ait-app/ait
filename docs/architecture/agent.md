# Agent

Agent 是某个 Provider 在某个目录中的一次可恢复的运行实例，连同它的对话。界面上的一个 Agent 标签页、
任务看板上的一个任务、Bot 背后的隐藏 Agent，都是一个 Agent。

源码中的记录类型是 `PersistedAgentRuntimeRecord`，标识字段是 `agentId`，方法是 `agent.*.request`，
客户端类型是 `Agent`。Agent 存活时持有一个 Session，即活动的原生会话，见 [Agent 与 Session](#agent-与-session)。

执行、所有权和恢复的生效规则见 [Provider 规格](provider.md#执行与会话所有权)；本页只说明结构。
Agent 执行时的[轮次与输入](turn.md)、[attention 与通知](attention.md)和[用量](usage.md)各有一页。

## 标识

一个 Agent 涉及两个不同的标识，分属 Ait 和原生 Provider：

- **Agent 标识**（字段名 `id`，线路上是 `agentId`）：Ait 分配和持有的稳定身份。受管 Agent 的标识由创建请求
  指定或由服务端生成 UUID；观测到的子 Agent 的标识由 Provider、根原生会话和原生子 ID 派生，形如
  `observed_<sha256>`，重复观测得到同一个值。
- **原生会话标识**（`persistence.sessionId`）：Provider 自己的会话 ID，用于恢复。它在原生会话建立后才出现，
  而且可能变化（例如原生会话回退之后），不能用来寻址 Agent。

## Agent 与 Session

**Session** 是一个 Agent 当前持有的活动原生会话，对应源码里的 `AgentSession`。Agent 是持久的身份和记录，
Session 是它正在运行的那一段：

```text
客户端、Bot、Schedule、MCP
        │  都按 Agent 标识寻址；Bot 用的是它的隐藏 Agent
        ▼
Agent（持久记录，agents/agents.json）
        │  存活时持有 0..1 个，由 AgentManager 创建或恢复
        ▼
Session（AgentSession，只在 daemon 进程内）
        │  由各 Provider adapter 实现
        ▼
原生会话（Provider 自己的进程与持久历史，由 persistence.sessionId 指向）
```

- **只有 `AgentManager` 创建 Session。** 它调用 adapter 的 `AgentClient::create_session` 或 `resume_session`，
  把得到的 `AgentSession` 放进 `LiveAgent`。Bot 和 Schedule 不直接接触 Session：Bot 的每个执行操作都带着
  隐藏 Agent 的标识并校验属主，Schedule 把输入发给一个 Agent。
- **一个 Agent 同一时刻有 0 或 1 个 Session，一生中可以先后有多个。** 状态为 `closed` 的 Agent 只剩持久记录；
  再次使用时凭 `persistence` 恢复出一个新的 Session。观测到的子 Agent 没有自己的交互式 Session，
  Ait 只读取它的历史。
- **Session 不等于原生会话。** Session 是进程内的句柄，关闭它只释放资源；原生会话是 Provider 一侧可恢复的
  持久会话，认证、工具和权威历史都归它所有，它的标识还可能在恢复或回退后变化。
- **同时存活的 Session 数量有上限**，每个 Session 占用一个许可。

adapter 的入口 `AgentClient` 上还有几类调用不经过 Session，也不登记 Agent：

| 调用                    | 用途                                                       |
| ----------------------- | ---------------------------------------------------------- |
| `discover`              | 发现 Provider 是否可用，以及它的模型和模式                 |
| `list_sessions`         | 列出可导入的原生会话                                       |
| `create_side_questions` | BTW 侧问答的独立 runner，不创建也不恢复主 writer           |
| `generate_summary`      | 标题、分支名、提交信息等的一次性结构化生成，隔离且禁用工具 |

## 层次

| 层             | 类型                                  | 位置                                                                                                   |
| -------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 持久记录       | `PersistedAgentRuntimeRecord`         | [`domain::agent_runtime`](../../crates/domain/src/agent_runtime.rs)                                    |
| 登记端口       | `AgentRuntimeRegistry`                | [`domain::agent_runtime::registry`](../../crates/domain/src/agent_runtime/registry.rs)                 |
| 文件实现       | `FileBackedAgentRuntimeRegistry`      | [`persistence`](../../crates/persistence/src/storage/agent_runtime.rs)                                 |
| 进程内活动状态 | `LiveAgent`（由 `AgentManager` 持有） | [`provider::service::agent_manager`](../../crates/provider/runtime/src/service/agent_manager.rs)       |
| Session        | `AgentSession`、`AgentSessionSpec`    | [`provider_core::ports::agent_session`](../../crates/provider/core/src/ports/agent_session.rs)         |
| 对话内容       | `Timeline` 的行                       | [`provider::storage::timeline`](../../crates/provider/runtime/src/storage/timeline.rs)                 |
| 线路投影       | `AgentSnapshotPayload`                | [`provider::protocol::agent_lifecycle`](../../crates/provider/runtime/src/protocol/agent_lifecycle.rs) |
| 客户端模型     | `Agent`                               | [`session-store.ts`](../../apps/mobile/src/stores/session-store.ts)                                    |

这些层回答的问题不同：

- **持久记录**是 Agent 的全部长期事实，进程重启后只剩它。没有活动进程的 Agent 仍然有完整的记录，
  状态为 `closed`。
- **`LiveAgent`** 只在 daemon 持有该 Agent 的原生进程时存在。它包着一份记录的副本，加上 Session、
  当前轮次、待处理的事件和许可等运行期状态。同时存活的数量有上限。
- **Session（`AgentSession`）** 是各 Provider adapter 实现的 trait 对象，代表一个活动的原生会话。关闭它只释放资源，
  不删除原生历史。
- **[Timeline](timeline.md)** 保存对话的展示投影。它是追加式的索引，权威历史仍在原生 Provider 手里。
- **线路投影**从记录出发，补上只有活动时才知道的事实（当前轮次、可用模式、待处理权限、能力标志），
  并去掉不该外泄的内容。

## 关键字段

持久记录 `PersistedAgentRuntimeRecord`：

- 归属与位置：`provider`、`cwd`、`workspaceId`。`workspaceId` 可为空；有值时 Agent 归属该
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
- 模型预设：`modelPreset` 记录所选 Provider [模型预设](model-preset.md#agent-如何引用预设)的身份，以及离开预设时要恢复的原有设置；
  `configRevision` 是期望配置的单调修订号，用来拒绝过期的预设读取。
- 展示：`title`、`titleOrigin`（标题来自提示词还是来自生成；手动或原生标题没有这个字段，以保护手动修改）、
  `labels`（任意字符串键值，也承载委派关系等元数据，见[标签](#标签)）。
- 提醒：`requiresAttention`、`attentionReason`（`finished`、`error`、`permission`）、`attentionTimestamp`。
  `mutedAttention` 记下一次不应触发通知的提醒的时间戳，只有与当前 `attentionTimestamp` 相等时才生效。
  这些字段怎样变成通知见 [attention 与通知](attention.md)。
- 时间：`createdAt`、`updatedAt`、`lastActivityAt`、`lastUserMessageAt`，都是字符串。
- 可见性与归属：`internal` 为真的记录不出现在公开目录中；`owner` 是内部 Agent 的持久属主，
  Bot 的隐藏 Agent 即 `internal` 且有 `owner`。
- 观测：`observation`（`ObservedAgent`）只在观测到的子 Agent 上出现，见下节。

启动 Session 时用的 `AgentSessionSpec` 由 `provider`、`cwd`、`config` 加两项**从不持久化**的值组成：
由 Workspace 记录推导的写入限制，以及是否向 Provider 索取下一条提示词的预测。

## 受管与观测

Agent 分两种，线路投影用 `management` 字段区分：

- **受管（managed）**：Ait 持有交互式 writer，可以发送输入、取消和恢复。
- **观测（observed）**：从某个受管 Agent 的原生进程里观测到的子执行，只读。它的 `observation` 记录
  根 Agent、直接父 Agent、原生子 ID、观测到的执行状态和观测通道的健康度。这份绑定只用来读历史，
  不授予独立恢复或修改子执行的权力。

父子关系有两个来源：受管子 Agent 的父标识写在 `ait.agent.parent-id` [标签](#标签)里；观测子 Agent 的父标识
来自经过校验的 `observation`。线路投影的 `parentAgentId` 优先取 `observation` 中的父标识，没有时才取标签，
所以观测子 Agent 的父子关系不受用户可编辑的标签影响。

## 标签

`labels` 是 Agent 记录上的字符串键值表。用户和客户端可以放任意键，但 `ait.` 前缀下的键由 Ait 自己写，
用来记录一个 Agent 是谁、因为什么创建的。它们是这些关系唯一的持久载体，没有另外的关系表：

| 键                                                              | 含义                                                        | 由谁写                         |
| --------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------ |
| `ait.agent.parent-id`                                           | 创建或观测到这个 Agent 的父 Agent                           | daemon，创建和观测时           |
| `ait.agent.waiters`                                             | 等着被通知的 Agent 标识，JSON 数组                          | daemon，登记和结算等待时       |
| `ait.schedule-id`、`ait.schedule-run`、`ait.schedule-run-ended` | 创建它的[定时任务](schedule.md)和那一次运行，及运行结束时间 | daemon，定时任务新建 Agent 时  |
| `ait.bot.scope`、`ait.bot.conversation`、`ait.bot.ticket`       | 所属的 [Bot](bot.md) 作用域、发起它的对话、它在处理的工单   | Bot 的作用域内创建时           |
| `ait.guest.share-id`、`ait.guest.user-id`                       | 创建它的[分享](share.md)授权                                | daemon，访客创建时             |
| `ait.parent.server-id`、`ait.parent.agent-id`                   | 跨主机创建时，另一台 Host 上的父 Agent                      | 接收方 daemon，peer 调用创建时 |

容易想错的几点：

- **保留是在入口上执行的，不是在记录上。** [MCP 接口](mcp.md)拒绝任何调用方写 `ait.` 前缀及其旧写法所在的
  `paseo.` 前缀；访客连接拒绝写 `ait.guest.`、`ait.bot.`、`ait.parent.` 前缀和等待者名单。
  记录层本身只是一张键值表，不区分保留键，客户端 RPC 仍可以写。
- **更新是合并，不能删除。** 修改 Agent 时给出的标签并入已有的表，同名键被覆盖，没有删除单个键的请求。
  只有解除委派关系这一个专门的操作会移除父标签和下面说的标签页标签。
- **旧名 `paseo.*` 只在客户端 RPC 输入时改写。** 父标识和三个定时任务标签的旧写法在接收请求时改写为新名，
  新旧并存时以新名的值为准；MCP 调用方连旧写法也不能写。发给客户端的快照另外带一份由新键派生的 `paseo.parent-agent-id`，
  供旧客户端读取，不落盘。读盘时保留原标签。RPC 和快照的保护见[0.5.0 清理计划](../plans/compatibility-0.5.md)。
- **`paseo.open-agent-tab.<clientId>` 不是遗留。** 客户端用它记下“哪个客户端打开着这个子 Agent 的标签页”，
  键名沿用上游前缀，仍在使用，也不在改写之列。
- **观测子 Agent 的父标签每次更新时被重写**为 `observation` 中的父标识，所以改它没有效果。

## 存储

| 文件（数据目录下）              | 内容                                                  |
| ------------------------------- | ----------------------------------------------------- |
| `agents/agents.json`            | 全部 Agent 记录，外加最近变更时间和是否正常关闭的标记 |
| `agents/timeline.sqlite3`       | 对话的展示投影                                        |
| `agents/side-questions.sqlite3` | BTW 侧会话的话题与收据                                |
| `agents/usage.sqlite3`          | 用量账本                                              |

`agents.json` 必须是含 `agents` 数组的对象。0.4.0 遇到旧裸数组时拒绝读取并保留原文件，
升级前需先用 0.3.30 启动并正常关闭一次。整份文档缓存在内存中，结构性变更立即落盘，用量、`runtimeInfo` 和输入时间戳延迟到
定期刷新或关闭时写出。因此崩溃后文件里的这几项可能落后，启动时由 Timeline 补齐输入时间戳。
读取方拿到的是已提交的不可变快照，其中已经包含尚未落盘的延迟更新。

## 不变量与生命周期

- 标识创建后不变，创建时拒绝与已有记录或活动 Agent 重复的标识。
- `closed` 不是结束：它只表示当前没有原生进程持有这份记录，凭 `persistence` 可以再次恢复。
  归档写入 `archivedAt` 并保留记录，删除才移除记录。
- 每个 Agent 标识同一时刻只有一个交互式 writer；同一 Agent 的修改按顺序执行，
  不同 Agent 之间互不阻塞。
- 环境变量形式的启动凭据只保存在内存中，不写入记录。
- 有 `workspaceId` 的 Agent，每次启动原生进程都带 `AIT_WORKSPACE_ID`；该值从记录推导，不另行保存
  （[Workspace 标识](workspace.md#agent-的-workspace-标识)）。

## 容易混淆的名称

Session 专指 `AgentSession`。源码中其他名字带 Session 的类型都**不是**它，也不是 Agent：

| 名称                                                                            | 实际含义                                             |
| ------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `persistence.sessionId`、`runtimeInfo.sessionId`                                | 原生 Provider 的会话 ID                              |
| `SessionEvents`、`SessionConnection`、`SessionSubscription`（`model::session`） | 客户端连接的在线状态与事件订阅                       |
| `SessionState`（客户端 `session-store.ts`）                                     | 客户端针对一台主机保存的全部状态，按 `serverId` 索引 |
| `host_link::Session`                                                            | 主机的运行租约，与长期授权相区别                     |
| `relay` 中 Hub 的 `Session`                                                     | Hub 内一个会话任务持有的状态                         |
| `api::guest::Session`、`api::automation::Session`                               | 一条访客连接或自动化连接的作用域                     |
| BTW 侧会话                                                                      | 附着在某个 Agent 上的辅助问答，不是独立的 Agent      |
