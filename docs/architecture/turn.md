# 轮次与输入

轮次（turn）是从一条输入开始、到 Provider 结束这次响应为止的一段前台执行。输入是发给 [Agent](agent.md)
的一条提示词；权限请求是 Provider 在轮次中途向用户要的一次审批或回答。三者是 Agent 执行时最常打交道的概念，
但都不是独立的持久记录：轮次只活在 daemon 进程里，输入持久化为 [Timeline](timeline.md) 库里的收据，
权限请求留在原生会话手中。

生效规则见 [Provider 规格](provider.md#执行与会话所有权)；轮次结束后怎样提醒用户见 [attention 与通知](attention.md)。

## 标识

- **轮次标识**由 adapter 给出，运行时不分配，只校验非空、不过长，并且与当前活动轮次一致。
  它可能是原生 Provider 的轮次 ID，也可能只是 adapter 自己生成的 UUID，所以不能假定它在原生一侧有意义。
- **消息标识**（`messageId`）标识一条输入。客户端给出时它就是这条输入的幂等键，没给时由 daemon 生成。
- **权限请求标识**是 adapter 给请求的 `id`，只在发起它的那个原生会话内有效，与 RPC 请求的 `request_id` 无关。

## 层次

| 层             | 类型                                                                       | 位置                                                                                                   |
| -------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| adapter 事件   | `AgentTurnEvent`                                                           | [`provider_core::ports::agent_session`](../../crates/provider/core/src/ports/agent_session.rs)         |
| 输入的内容     | `AgentPrompt`                                                              | [`provider_core::protocol::prompt`](../../crates/provider/core/src/protocol/prompt.rs)                 |
| 发送与队列请求 | `SendRequest`、`ActiveTurnBehavior`、`QueueUpdateRequest`、`CancelRequest` | [`provider::protocol::agent_execution`](../../crates/provider/runtime/src/protocol/agent_execution.rs) |
| 进程内轮次状态 | `LiveAgent`                                                                | [`provider::service::agent_manager`](../../crates/provider/runtime/src/service/agent_manager.rs)       |
| 输入收据与队列 | `input_receipts` 表                                                        | [`provider::storage::timeline::inbox`](../../crates/provider/runtime/src/storage/timeline/inbox.rs)    |
| Ait 写的输入   | `Origin`、`Envelope`                                                       | [`domain::input_envelope`](../../crates/domain/src/input_envelope.rs)                                  |
| 线路事件       | `AgentStreamEventPayloadSchema`                                            | [`messages.ts`](../../packages/protocol/src/messages.ts)                                               |
| 权限请求的形状 | `AgentPermissionRequest`                                                   | [`agent-types.ts`](../../packages/protocol/src/agent-types.ts)                                         |

## 轮次

轮次没有状态枚举，也没有记录。`LiveAgent` 上有没有当前轮次标识，就是“轮次开着还是没开”；
adapter 报告完成、取消或失败这三种终止事件之一，轮次才算结束。

- **同一个 Agent 同时只有一个前台轮次。** 已有轮次时再开始一个会被拒绝为忙。
- **`lastStatus` 不等于轮次状态。** 发出输入时记录变为 `running`；轮次终止时，还有排队输入就保持 `running`，
  失败变 `error`，否则变 `idle`。所以 `running` 不保证此刻有轮次开着，轮次结束也不保证变成 `idle`。
- **取消要等 Provider 确认。** 取消请求缺省（`keepQueue: false`）先撤回还没送到原生一侧的排队输入，再请 adapter 中断当前轮次；
  显式传 `keepQueue: true` 时保留排队输入并在空闲时维持 `lastStatus` 为 `running`，待当前轮次结束后继续执行。
  轮次在 adapter 报告终止事件时才结束，取消请求本身的响应不代表已经停下。
- **轮次不跨重启。** daemon 重启后没有任何轮次。记录仍为 `running` 而又没有进程持有的 Agent，
  按 adapter 的声明要么排入一条继续指令，要么记为被重启中断的错误；原始输入从不重放。

客户端从两处得知轮次：流事件 `turn_started`、`turn_completed`、`turn_failed`、`turn_canceled`，
以及 Agent 快照里的 `activeTurn`。事件可能错过，重连后以快照为准。

### 文件改动

宿主在 Git 工作树根目录观察轮次开始和结束时的磁盘内容，将净改动作为 [Timeline](timeline.md) 的展示条目保存。
在 LayerFS 工作树中，两端各保存一个检查点，条目带上结束时的检查点，请求审批时也另存一次；客户端可以据此把文件回滚到
这一轮，或从这一轮分叉出新 Workspace（见 [Workspace 规格](workspace.md#轮次检查点)）。
轮次本身仍只在进程内有效。观察范围、并发限制与估算回退见 [Provider 规格](provider.md#时间线与历史投影)。

## 输入

一条输入包含文本、图片和附件，可以带一个要求结构化输出的 schema。模型、模式等配置不随输入传递：
它们是 Agent 的期望配置，修改后在下一个轮次生效。

**先落收据，再碰原生。** 每条输入在写给原生 Provider 之前，先在 Timeline 库里登记一条收据，
键是 Agent 标识加消息标识，并带内容指纹：

- 同一消息标识、内容相同的重试返回已有结果，不会让 Provider 再执行一次；内容不同则是幂等冲突。
- 收据同时是持久的输入队列。每个 Agent 的输入按登记顺序排队，Agent 空闲时取队首认领，认领之后才写给原生。
- 认领之前先启动原生会话，这一步没有向原生写入任何内容。Provider 暂不可用、会话启动失败或超时、会话名额已满算临时失败：
  输入留在队首、后面的输入不越过它，隔 2、4、8、16 秒再试，第 5 次仍失败才把这条输入记为失败。Provider 或宿主明确拒绝的启动
  （没有可恢复的原生会话、配置被拒绝等）立即失败；认领之后的写入失败从不重试。`idle` 输入与重启后的续跑指令不保留重试。
  分类依据见 [`retry.rs`](../../crates/provider/runtime/src/service/agent_manager/delivery/retry.rs)。
- 输入到达终态后，收据里的提示词正文被清除，只留下结果。

**Agent 正忙时怎么办**由发送方选择（`ActiveTurnBehavior`）：

- `interrupt`（RPC 缺省）：中断当前轮次，让新输入开始下一轮。只有这一种会取消当前轮次。
- `steer`（MCP `agent_prompt` 缺省）：把输入追加进当前轮次。原生一侧拒绝、正忙或前面已有排队输入时留在队列里，
  当前轮次结束后开始；结果不明时不自动重发。
- `queue`：排在当前轮次之后，从不追加、从不打断。Bot 发给自己隐藏 Agent 的输入用它。
- `idle`：只在 Agent 完全空闲时接受，否则报错，从不打断或排队。

**投递落位与宿主队列投影：** `agent.message.send.response` 可选返回 `messageId` 与 `placement`（`started`、`steering`、`queued`），
标明该输入已开始新轮次、已写入当前轮次中途引导，还是留在持久队列里。非观测受管 Agent 快照包含
`inputQueue: { nextTurn, nextStep }`，变更经 `queue_updated` 流事件推送（线协议外层为 `agent.stream`）：

- `nextTurn` 来自 SQLite `input_receipts`（schema v10 新增 `policy`、`delivery`、`created_at`）中未认领、非创建、非重启续跑的 FIFO 行；
  摘要剥离 `author.deviceKind`，只带图片和附件计数。队首若因会话启动临时失败等待退避重试，摘要额外携带可选 `startRetry: { attempt, maxAttempts }`
  （仅存进程内，重试推进或失败出队时推送 `queue_updated`；非重启续跑在耗尽失败时在时间线错误条目保留未发送正文，但 `lastError` 仍保持简短失败原因）。
- `nextStep` 记录进程内已接纳、等待原生规范 `user_message` 确认的 `steer` 摘要，在规范条目落库、轮次结束或会话释放时退役。
- `agent.queue.update.request` 支持对未认领的 `nextTurn` 输入执行 `edit`（原地改写文本、保留顺序与附件并拒绝空白文本）、
  `remove` 与 `steer`，失败返回 `queue-item-not-found`、`steer-unavailable` 或 `invalid-input`。
- `supportsSteer` 能力位由 adapter 声明（缺省 `false`，观测、内部与归档 Agent 强制为 `false`）；
  客户端通过 `server_info.features.agentInputQueue` 探测宿主是否支持队列控制。

**重启后**，普通的排队输入仍在队列里；随创建请求一起提交、尚未开始的首条输入被取消；
已认领但结果未知的输入标为不确定，不会重放。

### Ait 写的输入

不是所有输入都是人打的。定时任务的提示词、Bot 的指令与唤醒、工单上的拉取请求动态和回答、
等待者通知，都是 Ait 代写的输入。它们用同一种围栏标记：整条输入包在一个 `<ait-input kind="…">` 标签里，
模型据此区分，Timeline 据此把它显示成它本来的样子。

- 围栏必须位于输入开头才算数。用户正文里引用的同名标签只是文本；Ait 包进去的正文会转义，无法提前闭合围栏。
- 展示投影把 `user_message` 条目的 `text` 换成围栏里给人看的正文，并加上 `origin` 说明来源。
- 只有定时任务（含 heartbeat）这一种来源会把轮次标成后台轮次，其余来源的轮次与人直接发起的同等对待。

## 权限请求

权限请求在 Rust 一侧是不解释的 JSON，由 adapter 产生、由客户端展示；它的形状定义在协议包里，
种类 `kind` 为 `tool`、`plan`、`question`、`mode` 或 `other`。可选的动作和授权范围原样来自 Provider，
Ait 不规定“一次”或“始终”这样的范围。

- **待处理的请求在原生会话手里。** 运行时不保存它们，Agent 快照里的 `pendingPermissions`
  是向活动 Session 现问的。Session 关闭或 daemon 重启后，原生的工具审批随之失效。
  例外由 adapter 自己声明：能把提问或计划确认持久保存在原生一侧的 Provider，可以在重启后重新给出这些请求。
- **请求不改变 `lastStatus`**，只在 Agent 上置 attention，原因为 `permission`。
- **回答只管这一次。** 一个请求只接受一次回答；Provider 自己撤回请求时，按拒绝结算。
- **有三种调用方不会看到请求。** Bot 的隐藏 Agent 的请求在发布前直接回复拒绝；
  原生子 Agent 的请求归到持有它的受管 Agent 名下，经父会话回答；定时任务运行中遇到审批会取消该轮并记为失败，
  遇到提问则等待用户回答。
- **无人值守时两种做法有意不同。** Bot 的隐藏 Agent 拒绝后继续跑：Bot 的权限上限事先已定，
  拒绝是这条上限的一部分，Agent 看到拒绝后可以改用别的办法并在回复里说明；原生子 Agent 的请求也走同一会话，一并拒绝。
  定时任务则取消并失败：任务本来要做的操作没被批准时，带着拒绝跑完的轮次会被记成成功，
  用户只看 Run 的状态发现不了这次少做了事；失败的 Run 带着原因，用户调整模式或授权后下次即可正常运行。
  定时任务一侧见 `bins/daemon/src/host/schedule.rs` 的 `finish_turn`，Bot 一侧见
  `crates/provider/runtime/src/service/agent_manager/streaming.rs` 的 `permission_requested`。

轮次在终止时如果还有待处理的请求，不算正常结束：不会产生“完成”的提醒，Agent 保持需要用户处理的状态。

## 不变量

- 一个 Agent 同时至多一个前台轮次；同一 Agent 的输入按登记顺序执行。
- 收据先于原生写入，认领先于发送。因此崩溃可能留下“不确定”的输入，但不会出现没有收据的已执行输入。
- 结果不明的输入、轮次和回答都不自动重试。
- 轮次标识、权限请求标识都不持久，不能跨 Session 引用。

## 容易混淆的名称

- **Turn**：本页的轮次是 Provider 的前台轮次。`domain::bot::Turn` 是 Bot 的一条已接纳输入，
  有自己的执行状态和投递状态；BTW 侧会话也有自己的轮次。它们可能对应一个 Provider 轮次，但分别记录。
- **Run**：[Schedule](schedule.md) 的一次触发。它通常引起一个轮次，但 Run 的状态由 Schedule 自己结算。
- **`messageId` 与 `request_id`**：前者是输入的持久幂等键，后者只在一条连接内关联响应。
- **收据**：本页的输入收据在 Timeline 库里。创建回执、Bot 的投递回执、BTW 的收据是各自独立的机制，
  见[术语](glossary.md#一词多义)。
- **压缩**：Timeline 的 `compaction` 条目是 Provider 原生的上下文压缩；`agent.context.compact.request`
  是为导入的对话生成续接摘要的一次摘要生成，不经过任何轮次。
