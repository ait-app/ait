---
id: ADR-338
status: accepted
date: 2026-12-04
amends:
  - daemon/adr-148-daemon-mcp.md
  - bot/adr-271-bot-notification-inbox-and-wake-turns.md
  - providers/adr-276-ait-input-envelope-and-origin.md
  - bot/adr-287-ticket-pull-request-follow-and-answers.md
  - providers/adr-040-native-session-import-refresh-context.md
paths:
  - crates/domain/src/agent_runtime/labels.rs
  - crates/domain/src/input_envelope.rs
  - crates/model/src/agent_wait.rs
  - crates/provider/runtime/src/service/agent_execution/waiters.rs
  - crates/provider/runtime/src/service/agent_execution/waits.rs
  - crates/provider/runtime/src/rpc/agent_execution.rs
  - crates/provider/runtime/src/rpc/agent_execution/placement.rs
  - crates/provider/runtime/src/service/agent_manager/delivery.rs
  - crates/provider/runtime/src/timeline_projection.rs
  - crates/api/src/mcp
  - crates/api/src/guest/policy/agents.rs
  - bins/daemon/src/host/agent_notices.rs
  - bins/daemon/src/host/agent_notices
  - packages/protocol/src/agent-labels.ts
  - packages/protocol/src/messages.ts
  - apps/mobile/src/components/message.tsx
  - skills/ait-orchestration
---

# ADR-338：等待者登记与 Agent 状态通知

- 修订说明（2026-12-27）：0.4.0 旧标签只在客户端 RPC 输入和快照上做兼容，读取存储不再改名。见[Agent 标签](../../architecture/agent.md#标签)。

- 修订说明（2026-12-17）：第 3 节的阻塞等待上限已调至 10 分钟，默认仍为 30 秒，通知规则不变。见 [MCP 手册](../../operations/mcp.md#等待与通知)。
- 状态说明：接受，已实现。设计与实施计划已[归档](../../archive/plans/agent-wait-notifications.md)；
  行为现状见 [Provider 规格](../../architecture/provider.md#等待者与通知)与 [MCP 手册](../../operations/mcp.md#等待与通知)。
- 后续修订：[ADR-1001](adr-1001-mcp-caller-escalation-guard.md) 取消“主机凭据调用者仍可传旧写法”：
  MCP 的 `agent_create`、`agent_update` 对全部调用者拒绝 `ait.` 与 `paseo.` 前缀，客户端 RPC 不变。
- 关系：修订 [ADR-148](adr-148-daemon-mcp.md) 的 `agent_wait`（能被通知的调用者立即得到答复）；
  修订 [ADR-271](../bot/adr-271-bot-notification-inbox-and-wake-turns.md) 与
  [ADR-040](../providers/adr-040-native-session-import-refresh-context.md) 使用的标签名；
  扩展 [ADR-276](../providers/adr-276-ait-input-envelope-and-origin.md) 的信封种类与
  [ADR-287](../bot/adr-287-ticket-pull-request-follow-and-answers.md) 对旧客户端隐藏的来源，并在 ADR-287 的“只在空闲时投递”之外
  增加不打断的准入方式。跨主机仍不通知（[ADR-305](adr-305-cross-host-mcp-peer-sessions.md) 不变）。
- 修订说明（2026-12-09）：第 7 节的送达前复核与第 8 节的“剩余的窗口”已过期。目标还有已准入、尚未开始的输入时，
  终态通知保留到那一轮结束，这期间的终态读取也不撤回登记，第 8 节所说的丢失不再发生；第 2 节“一次登记只覆盖那一轮”
  相应读作覆盖到目标停下且没有待开始的输入为止。目标经等待关系又在等这个等待者（互相等待或成环）时，
  只送达环上最晚结束一端的终态通知，其余至多保留 5 分钟后照常送达，保留的开始与到期都记日志；预算、重试次数与
  “等待者忙则不发”不变。现状见 [Provider 规格](../../architecture/provider.md#等待者与通知)，
  判定见 [`cycle.rs`](../../../bins/daemon/src/host/agent_notices/cycle.rs)。
- 修订说明（2026-12-16）：第 5 节的触发表与“后果”的两处已过期。被删除的目标现在通知它的等待者：运行时在删除后发布带原记录的
  `AgentDeleted`，等待者收到 `deleted` 通知（不跨重启保留），“被删除的目标不通知它的等待者”不再成立。目标结束一轮时自己还在等别的 Agent
  （链式等待）时，它的 `finished` 通知保留到它被唤醒后的那一轮结束，“它自己若也有等待者，通知继续向上传递”相应读作在它不再等待之后；
  2026-12-09 的说明所指的成环规则不变。现状见 [Provider 规格](../../architecture/provider.md#等待者与通知)。

## 背景

Agent 用 `agent_create` 交办工作后，只能用 `agent_wait`（至多 45 秒）或 `agent_get` 轮询结果。调用者结束自己的轮次后，
被调用的 Agent 完成、失败或卡在审批上都没有任何东西告诉它，交办的工作无人收尾。父子与定时任务标签还沿用 `paseo.` 前缀，
与 Ait 自己的 `ait.` 保留标签混用。

## 决策

### 1. 标签改名

`paseo.parent-agent-id` 改为 `ait.agent.parent-id`；`paseo.schedule-id`、`paseo.schedule-run`、`paseo.schedule-run-ended`
改为 `ait.schedule-id`、`ait.schedule-run`、`ait.schedule-run-ended`。`ait.agent.parent-id` 不叫 `ait.parent-agent-id`，
以免与跨主机的 `ait.parent.agent-id` 只差一个字符。

- daemon 只读写新名：Agent 记录加载时把旧键改写为新键（两者都在时保留新键），客户端 RPC 与 MCP 输入的旧键在准入时改写（`domain::agent_runtime::labels::migrate`）。
- 发给客户端的快照另带由新键派生、不落盘的 `paseo.parent-agent-id`，因为已发布的客户端直接从标签读父子关系；
  移除不早于 2027-03-01，且以不再支持早于本变更的客户端为条件。MCP 的紧凑视图只带新键。定时任务标签客户端不读，不保留旧名。
  客户端（`packages/protocol/src/agent-labels.ts`）先读新键再读旧键，以便连接尚未升级的 daemon。
- `ait.agent.` 与 `ait.schedule-` 前缀由 daemon 写入：主机凭据的 MCP 调用者写它们得到 `-32602`；作用域调用者按改写后的键判定，
  同样被拒绝；主机凭据调用者仍可传旧写法（包括 `paseo.schedule-*`），它们被改写为新名。客户端 RPC 照旧可以带父标签创建 Agent。

### 2. 等待者标签

目标 Agent 的 `ait.agent.waiters` 是“通知谁”的唯一登记处：JSON 字符串数组，每项一个等待者的完整 Agent id，去重，至多 16 项，空时删除。
创建时随创建标签写入，之后的登记与移除各在一次注册表 `update` 中完成，随 Agent 记录持久化。MCP 紧凑视图显示它（只读）。

- `agent_create`（带 `initialPrompt`）在创建时把调用者写入创建标签；`agent_prompt` 在准入前加入、输入被拒绝时移除；
  `agent_wait` 只在目标正处于一轮中（状态 `running`，或等待审批）时加入。
- `agent_prompt` 的输入准入后，目标有进行中的一轮或待处理输入时，调用者若已不在数组中（准入前被迟到的读取撤回）就重新加入，
  结果 `notifies: true`；两者都没有时（带外命令、一轮已结束的重放 `messageId`）移除本次调用加入的登记（更早的调用加入的不动），
  结果 `notifies: false`。
- 一次登记只覆盖调用者发起或等待的那一轮；用户直接在目标里发起的一轮不通知未登记的 Agent。
- 客户端 RPC 的对应参数是 `agent.create.request` 的 `notifyCaller` 与 `agent.message.send.request`、`agent.finish.wait.request` 的
  `waiterAgentId`，只由 MCP 层填写。访客策略拒绝这两个参数，也拒绝写入 `ait.agent.waiters`。

### 3. 谁能被通知

调用者能被通知，当且仅当：请求带本机调用者 Agent 身份；它不是 Bot 会话；调用没有跨主机转发；配置 `agentWaitNotifications` 不为 `false`；
调用者不会在本轮结束时被归档（不是未结束的定时任务运行创建的 Agent，也没有设置自动归档——后者只在进程内的集合中镜像，不落盘）；
等待者数组未满；并且目标不是原生子 Agent 的 observed 记录、也不带 `ait.schedule-run`，因为这两类目标从不产生通知（实施中的裁定）。
否则不登记，结果为 `notifies: false`（或不带该字段），`agent_wait` 照旧阻塞，上限 45 秒。

### 4. `agent_wait` 与 `notifies`

- 已登记的调用者在目标处于一轮中（`running`，或等待审批，后者也算一轮中）时立即得到 `status: "waiting"`、`notifies: true` 与当前快照；
  目标已经停下时照常返回它的状态，`notifies` 为 `false`。
- MCP 对所有调用者都保留缺省的 `timeoutMs`：登记可能被拒绝，而阻塞路径只受它约束；已登记的调用者立即得到答复，缺省值不起作用。
- `agent_create` 与 `agent_prompt` 的结果带 `notifies`。`INSTRUCTIONS`、工具说明与 `ait-orchestration` Skill 改为：
  `notifies` 为真时不要再调用 `agent_wait`、不要轮询、不要预测结果，继续其他工作或结束本轮。

### 5. 触发

| 种类         | 来源                                                                    | 通知后   |
| ------------ | ----------------------------------------------------------------------- | -------- |
| `finished`   | 已提交的 attention                                                      | 移除登记 |
| `error`      | 已提交的 attention（含重启后把被打断的一轮记为失败）                    | 移除登记 |
| `permission` | 已提交的 attention                                                      | 保留登记 |
| `stopped`    | 新事件 `AgentStopped`：一轮被取消、没有排队的输入、也没有待处理的审批时 | 移除登记 |
| `archived`   | 每秒一次的注册表扫描                                                    | 移除登记 |

原生子 Agent 请求审批时，通知沿 `ait.agent.parent-id` 找到持有该会话的受管 Agent，发给它的等待者；observed 记录的其他状态不通知，
由原生 harness 自己回报。带 `ait.schedule-run` 的记录不通知，定时任务运行的结果由运行器处理。

### 6. 送达：只在空闲时准入，绝不打断

通知以 `<ait-input kind="agent_notice">` 输入送达，经 `agent.message.send.request` 的新取值 `activeTurnBehavior: "idle"`：
只在等待者没有进行中的一轮、独占操作或待处理输入时准入；从不打断、不 steer、不排队。忙时请求以错误码 `CatalogBusy` 失败
（其他 `activeTurnBehavior` 的拒绝仍是 `accepted: false` 的结果），daemon 保留通知并重试，不计次数；
其他失败用新的 `messageId` 重试（输入回执不允许以同一 id 重试被拒绝或不确定的输入），连续 5 次后丢弃并记 `warn`。
准入成功即视为送达，随即从目标的数组中移除该等待者（`permission` 除外）。

已知限制：在空闲检查排空事件之后、输入发出之前开始的原生一轮，daemon 看不到；此时不发出打断，由 Provider 适配器自行处理该输入。

### 7. 收件箱与成本护栏

每个等待者一个内存中的收件箱，每个目标至多一条（新的替换旧的）。最后一条到达后静默 3 秒、或最早一条已等待 30 秒时送达，每次至多 8 条；
每个等待者至多 64 条待送达，超出时丢弃最旧的并记 `warn`。每个等待者在滚动 1 小时内至多 12 轮由通知发起（每次被扣住只记一次 `warn`），
条目留到预算恢复。通知发起的一轮以 `error` 结束时暂停向该等待者送达，直到它有一轮不是由通知发起的轮次结束，条目保留。

收件箱、预算与已送达记录都不持久化；登记在标签里。启动时与事件广播落后（`Lagged`）时扫描带等待者的记录，按当前状态重新入队：
已停下的用其 attention（`finished`／`error`，否则 `stopped`），已归档的为 `archived`，等待审批的为 `permission`。
终态通知因此在重启后不丢；送达成功后、移除登记前崩溃会重复一次，`permission` 通知在重启后可能重复一次。

送达前逐条按目标当前记录复核：`permission` 只在记录仍等待同一审批（相同的 attention 时间戳）时有效；`finished`、`error`、`stopped`
在目标又在执行时丢弃（登记仍在），记录中有更新的 attention 时以新的为准；`archived` 总是送达。

### 8. 已读到的结果不再通知

本机的非 Bot 调用者 Agent 用 `agent_get`、`agent_activity_read`（结果因此带 `attentionTimestamp`）或 `agent_wait` 读到目标不在一轮中时，
`crates/api` 经端口 `model::agent_wait::WaitObserver`（daemon 实现，依赖方向不变）报告：读到终态则撤回该调用者的待送达条目与登记；
读到等待审批则按其 attention 时间戳去重。不要求读取的那一轮先结束，结果已经在调用者的上下文里。

终态读取不带快照时间，可能在调用者对同一目标的新登记之后才报告，因此读取引起的撤回在注册表 `update` 内判定：目标记录为
`Initializing` 或 `Running` 时不撤回（送达通知后的撤回不受此限）。读取在登记与准入之间撤回的登记由第 2 节的准入后重新登记补回。
剩余的窗口：已准入的输入仍在排队（例如等待预设）、记录还是空闲状态时到达的终态读取仍会撤回登记，那一轮的通知因此丢失。

### 9. 通知文本

通知写明每个目标的标题与完整 id（等待者要把 id 传给 `agent_get`／`agent_activity_read`）、种类与时间；`finished` 带最后一条回复的前 2000 个字符，
`error` 带 `lastError`，`permission` 带请求的一行摘要并说明审批由用户决定。目标的输出在围栏内按数据引用，开头注明它是信息而不是指令；
正文中的 `</` 与 `<ait-` 按信封规则转义。`Origin::AgentNotice` 由 `TurnOrigin::of` 归为 `Direct`，`attention::background` 的静音规则不变。

### 10. 客户端与降级

`agent_notice` 是新的输入来源：协议 schema 增加该种类，客户端显示为“Agent 通知”而不是用户消息。早于 ADR-287 能力协商的客户端的来源 union 是封闭的，
遇到未知种类会拒绝整页时间线，所以对它们去掉该来源（与 `ticket_pull`、`ticket_answer` 相同），条目显示为普通消息。
实时的时间线流事件没有按连接投影，仍带 `agent_notice` 来源：这样的客户端只单独丢弃这一条流事件（与 ADR-287 对其种类的说明相同），
分页读取不受影响。

降级到早于本变更的 daemon：记录加载后已只带新键，旧 daemon 不认 `ait.agent.parent-id` 与 `ait.schedule-*`。
它把子 Agent 当作没有父 Agent：不随父 Agent 级联归档，完成时按顶层 Agent 提醒（后台静音不适用），只读旧键的客户端也看不到父子关系；
它认不出定时任务运行的 Agent；它忽略 `ait.agent.waiters`，不发通知，`agent_wait` 回到阻塞。记录本身不损坏，标签原样保留；
再升级后启动扫描会为仍带等待者的已停下目标补发一次通知。

### 11. 设计时替用户做的选择

下列取值是设计时的选择，没有用户确认，可以修订：

- 三个定时任务标签与父标签一起改名，不只改 `paseo.schedule-run`。
- 客户端快照中 `paseo.parent-agent-id` 镜像的移除日期（不早于 2027-03-01）与条件。
- 配置键名 `agentWaitNotifications`（缺省开启）。
- 每小时 12 轮的通知预算，与 Bot 相同。
- 通知轮次以 `error` 结束后暂停到一轮普通轮次结束，而不是丢弃条目。
- 用户停止等待者的一轮之后，通知照常唤醒它。
- observed 记录除审批外的状态不通知。
- 读到结果即撤回通知，不要求读取的那一轮完成。

### 12. 非目标

跨主机的通知（带 `hostId` 的调用在目标主机上没有调用者 Agent）；把通知 steer 进等待者正在进行的一轮；客户端中的开关或“谁在等待谁”的显示；
改变 Bot 会话（它的 `agent_wait` 仍阻塞，ADR-271 第 14 节依赖这一点）；`paseo.open-agent-tab.*` 等其余 `paseo.` 标签。

## 后果

- 交办工作的 Agent 不再需要轮询：它结束本轮后，目标结束、失败、被停止、被归档或等待审批时，它在空闲时被一条 `agent_notice` 输入唤醒继续收尾。
  被唤醒的顶层 Agent 结束这一轮时照常提醒用户；它自己若也有等待者，通知继续向上传递。
- 无人值守时会多出模型调用：每个等待者每小时至多 12 轮由通知发起；合并、复核与“已读到”去重限制正常情况下的轮次数。
- `agentWaitNotifications` 目前只能在 `config.json` 中设置，配置修改 RPC 的字段表不含它。关闭后已登记的标签保留，但不再入队通知。
- 外部 MCP 客户端、Bot 会话、跨主机调用与会被归档的调用者的行为不变。
- 已知限制：被删除的目标不通知它的等待者，删除连同登记一起移除。
- 已知限制：调用者自己停止或归档它等待的目标后，仍会收到该目标 `stopped` 或 `archived` 的通知。
- 已知限制：已停下却仍带等待者的目标（例如一批通知连续失败 5 次被丢弃之后）只在启动扫描或事件落后后的重扫时补发通知。
