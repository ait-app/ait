# attention 与通知

attention 是“这里有事需要人看一眼”的标记。它出现在两种东西上：[Agent](agent.md)（轮次结束、出错或等待审批）
和[终端](terminal.md)（里面的程序忙完了或在等输入）。同一个标记向下游驱动三件事：
[Workspace](workspace.md) 在侧栏里的活动状态、给人的通知、以及 [Bot](bot.md) 收到的 Workspace 通知。

通知不是独立的记录。Host 不保存“发过哪些通知”，每条通知都是 attention 变化时当场决定的一次投递。

## 层次

| 层             | 类型                                               | 位置                                                                                                                                                           |
| -------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent 上的标记 | `requiresAttention` 等字段、`AgentAttentionReason` | [`domain::agent_runtime`](../../crates/domain/src/agent_runtime.rs)                                                                                            |
| 终端上的标记   | `Activities`                                       | [`terminal::activity`](../../crates/terminal/src/activity.rs)                                                                                                  |
| 是否静音       | `TurnOrigin`                                       | [`agent_manager::attention`](../../crates/provider/runtime/src/service/agent_manager/attention.rs)                                                             |
| 事件与在场     | `SessionEvents`、`Heartbeat`                       | [`model::session`](../../crates/model/src/session.rs)                                                                                                          |
| Workspace 汇总 | `WorkspaceStateBucket`、`WorkspaceActivitySource`  | [`domain::workspace::activity`](../../crates/domain/src/workspace/activity.rs)、[`model::workspace::attention`](../../crates/model/src/workspace/attention.rs) |
| 推送令牌与投递 | `PushTokens`                                       | [`metadata::push`](../../crates/metadata/src/push/service.rs)                                                                                                  |
| 经中心的通知   | `EventPublisher`                                   | [`model::hub`](../../crates/model/src/hub.rs)                                                                                                                  |
| 线路事件       | `AgentAttentionRequiredMessageSchema`              | [`messages.ts`](../../packages/protocol/src/messages.ts)                                                                                                       |

## 标记本身

Host 所有者的 Agent attention 使用持久记录上的四个字段：`requiresAttention`、`attentionReason`（`finished`、`error` 或
`permission`）、`attentionTimestamp`，以及 `mutedAttention`。

- **`attentionTimestamp` 是这次提醒的身份。** 下游凡是要判断“还是不是同一次提醒”，比的都是它。
- **`mutedAttention` 记的是一个时间戳，不是开关。** 它只在与当前的 `attentionTimestamp` 相等时表示“这次提醒不通知”；
  下一次提醒换了时间戳，旧值自然失效，不需要清除。
- **提醒在轮次终止时写入，在下一条输入发出时清除。** 用户在客户端把 Agent 标为已读也会清除它。
- 内部 Agent（例如 Bot 的隐藏 Agent）不对外呈现 attention，也不产生事件。

终端的 attention 只在内存里，随终端进程的活动上报而变，见[终端](terminal.md#活动与-attention)。

## 访客的个人已读

[Workspace 和 Project 访客](share.md#访客能做什么)看到同一次执行，各自决定是否已读。
所有者首次手动改变提醒时，Agent 记录用 `sharedAttention` 保存原始状态，新的执行替换它。
访客读取详情、目录和工作区汇总时，daemon 只叠加当前账号对当前版本的标记。
工作区清除只消耗该访客的可清除提醒，标为未读选最近完成且已读的根 Agent。待审批、运行中、失败等工作区状态优先。

访客标记留在 Host 的 `hub/shares.json`，每个账号对每个 Agent 仅保留一个版本，总计最多 16,384 条，优先淘汰最旧记录。
它们不改变分享发布版本。整台 Host 的分享、终端活动和推送通知仍沿用 Host 原有机制。

## 从标记到通知

```text
轮次终止 / 权限请求 / 终端上报
        │  先提交到记录（Agent）或内存表（终端）
        ▼
attention 事件（Agent 或终端各一种）
        ├──> Workspace 活动状态：重新汇总，不落盘
        ├──> Bot：成为所属 Workspace 的 Bot 的一条通知
        ├──> 等待者通知：告诉正在等这个 Agent 的其他 Agent
        └──> 给人的通知
               ├─ 连接上的事件带 shouldNotify，由那个客户端弹本地通知
               └─ 原生推送，由 Host 直接发或交给中心发
```

事件总是在标记提交之后发布，所以下游读到事件时，记录里已经是新状态。

## 要不要通知，通知谁

是否值得打扰人只判断一次，结果随事件走，各条投递路径只读结果，不各自再判断：

- **静音。** 一次 `finished` 提醒如果来自后台工作，并且用户关闭了后台 Agent 通知，就被静音：
  记录写入 `mutedAttention`，事件载荷带 `muted: true`。后台工作指定时任务发起的轮次，
  或者由别的 Agent、定时任务运行、Bot 创建的 Agent 的轮次。出错和权限请求从不静音。
- **已经在看。** 如果有一个可见的客户端正聚焦在这个 Agent 或终端上，就不通知任何人。
  “在看”来自连接心跳里的聚焦项，见 [Client](client.md#连接上的状态)。
- **只通知一处。** 在订阅了通知的连接里，只有最近活跃的那一条收到 `shouldNotify: true`，
  其余连接收到同一事件但不弹通知。所以一个用户开着多个客户端时只响一次。

给人的通知有两条并行的路径：

- **连接上的事件。** 被选中的那个在线客户端自己弹本地通知。
- **原生推送。** 发给登记过推送令牌的设备，正处于前台的客户端的令牌被跳过。发送前按记录再核对一遍：
  Agent 已归档、提醒已被清除、时间戳对不上或被静音的，都不发。

原生推送由谁发是二选一：Host 配置为由中心发送通知时，事件交给中心，Host 自己不再推送；否则由 Host 直接发。
Desktop 内置的 daemon 默认交给中心，独立 daemon 默认直发。

## 推送令牌

推送令牌是客户端登记在 Host 上的一段不透明字符串，加一个到期时间，存在数据目录的 `push-tokens.json` 里。
它不绑定用户、设备或 Agent：Host 只知道“往这些令牌发”，令牌指向哪台设备是推送服务的事。
登记是有租期的，在线客户端的心跳为它续期，长期不出现的令牌自行过期；推送服务报告已注销的令牌被剔除。

## Workspace 活动状态

Workspace 的状态不是存出来的，是每次由各来源的 attention 和运行状态汇总出来的一个桶，
见 [Workspace](workspace.md#活动状态)。与本页有关的两点：

- Agent 的 `permission` 对应 `needs_input`，`error` 对应 `failed`，`finished` 对应 `attention`；
  终端的 `needs_input` 和 `finished` 分别对应 `needs_input` 和 `attention`。
- 只有根 Agent 的 attention 计入 Workspace，子 Agent 只在运行时贡献 `running`。
  任务看板对每个 Agent 单独算桶，所以看板上的状态可以比 Workspace 的更细。

## 不变量

- 一次 attention 事件至多让一个连接弹通知；被静音或已聚焦时一个也没有。
- 通知的决定在 Host 上、在标记提交时做出。客户端和中心不重新判断是否静音。
- 推送在发出前对照记录复核，过期的事件不会变成通知。
- attention 标记本身持久（Agent）或随进程（终端）；通知不持久，也不补发给当时不在线的客户端——
  它们重连后从记录里读到的是标记，不是通知。

## 容易混淆的名称

- **attention 与 `attention` 桶**：前者是 Agent 或终端上的标记，后者是 Workspace 活动状态五个桶中的一个，
  只对应“已完成、待查看”。
- **`requiresAttention` 与 `lastStatus`**：权限请求置 attention 但不改 `lastStatus`；`error` 既是状态也是提醒原因。
- **已读**：客户端的“标为已读”清除的是 Agent 记录上的 attention，没有单独的已读状态。
- **Bot 的通知**：`domain::bot::Notification` 是 Bot 收到的一条 Workspace 事件，存在 Bot 的通知日志里，
  与发给人的通知是两回事，只是来源相同。
- **等待者通知（`agent_notice`）**：发给另一个 Agent 的一条输入，见 [Provider 规格](provider.md#等待者与通知)。
- **心跳**：这里的心跳是客户端连接的在场快照；MCP 的 heartbeat 是一种定时任务。
