# Schedule

Schedule 是属于一个 [Workspace](workspace.md) 的定时任务：按某个节奏，把一段固定的提示词发给一个已有的
[Agent](agent.md)，或每次新建一个 Agent 来执行。每次触发产生一条 Run，记录在任务自己的历史里。

归属规则见 [Workspace 规格](workspace.md#定时任务归属)，使用方式见[任务手册](../operations/schedules.md)。

## 标识

- Schedule 的 `id` 和每条 Run 的 `id` 都是 UUID 字符串。
- `workspaceId` 在创建时确定，之后不能改到另一个 Workspace。只有早于 Workspace 归属的旧文档没有这个字段。

## 层次

| 层       | 类型                                   | 位置                                                              |
| -------- | -------------------------------------- | ----------------------------------------------------------------- |
| 领域记录 | `Schedule`、`Run`、`Cadence`、`Target` | [`domain::schedule`](../../crates/domain/src/schedule.rs)         |
| 引擎     | 接纳、结算与推进下一次触发             | [`schedule::engine`](../../crates/schedule/src/engine.rs)         |
| 执行端口 | `Runner`                               | [`schedule::ports`](../../crates/schedule/src/ports.rs)           |
| 文件存储 | 带版本号的 `schedules/schedules.json`  | [`persistence`](../../crates/persistence/src/storage/schedule.rs) |

`schedule` crate 只依赖 `domain` 与 `model`，不认识 Provider。“在某个 Workspace 里对某个 Agent 执行一次”
由 daemon 实现的 `Runner` 端口完成，所以 Schedule 记录里的执行目标是自描述的数据，而不是对运行时对象的引用。

## 关键字段

`Schedule`：

- 内容：`name`、`prompt`。提示词对每次触发都相同。
- 节奏 `cadence`，三种形态：
  - `once`：在一个绝对时刻执行一次。
  - `every`：固定毫秒间隔，按真实经过时间滚动，不换算成 Cron。
  - `cron`：五字段表达式加可选的 IANA 时区（缺省为 UTC）；日期字段与星期字段必须同时匹配。
- 目标 `target`，两种形态：
  - `agent`：发给一个已登记的 Agent（`agentId`）。旧写法 `self` 读入时归一成它。
  - `new-agent`：每次触发在所属 Workspace 里新建一个 Agent，`config` 是交给宿主的创建配置。
- 准入状态 `status`：`active`（自动触发）、`paused`（只接受手动运行）、`completed`（终态，不能恢复也不能手动运行）。
- 时间与限制：`startAt`（周期任务最早的自动触发时间）、`nextRunAt`、`lastRunAt`、`pausedAt`、
  `expiresAt`（到期后不再接纳）、`maxRuns`（运行次数上限）。
- Bot 归属：`botScope` 与 `botConversation` 只在创建时写入，表示这个任务由某个 Bot 的作用域调用方创建。
  每次触发都重新核对该 Bot 当前的授权，新建的 Agent 落在它的作用域内，运行结果通知到对应的对话。
- 历史：`runs`，内嵌在任务记录里。

`Run`：`scheduledFor`（计划触发时间）与 `startedAt`（实际接纳时间）分开记录，`endedAt` 在结算时写入。
`status` 为 `running`、`succeeded` 或 `failed`。`agentId` 与 `workspaceId` 记录这次实际用到的 Agent
和 Workspace，`output` 与 `error` 是最终文本输出和可以展示的失败原因。

## 不变量与生命周期

- **同一任务同时只有一条运行中的 Run。** 已有 Run 处于 `running` 时，新的触发被拒绝。
- **历史有界且内嵌。** Run 追加到任务记录中并在结算时原地更新；历史达到上限后任务转为 `completed`，
  不会无限增长，也没有独立的运行表。
- **`completed` 由多种原因到达**：一次性任务执行完、达到 `maxRuns`、超过 `expiresAt`、节奏算不出下一次触发，
  或者执行目标已经不存在。成功、失败和手动运行都计入次数。
- **遇到审批即失败，遇到提问则等待。** 轮次里出现 `tool`、`plan` 或 `mode` 等需要批准的请求时，daemon 取消该轮，
  Run 记为失败，原因是 Agent 在等待授权；只有提问时一直等用户在 Agent 上回答。这里不像 Bot 那样拒绝后继续，
  原因见[轮次与输入](turn.md#权限请求)。
- **界面的手动运行在启动后就应答。** 运行可以持续任意久，客户端请求却有超时，所以界面用
  `schedule.run_once.start.request`，再从运行历史读取结果；`schedule.run_once.request` 等到结算才应答，
  供需要结果的 MCP `schedule_run` 使用。
- **手动运行不推进节奏。** 只有自动触发在结算后计算下一次 `nextRunAt`。
- **目标变更要过宿主校验。** 修改任务时由 `Runner::resolve` 核对 Workspace 归属和目标是否属于该 Workspace；
  新建 Agent 的位置被固定为该 Workspace 当前的实际目录。
- **结算之后才通知。** Run 的结算落盘后才调用 `Runner::settled`；worker 启动时会对不久前结束的 Run
  再报告一次以弥补崩溃前丢失的报告，观察者按 Run 的 `id` 去重。daemon 重启时仍在 `running` 的 Run
  记为失败。

## 与其他结构的关系

- Workspace：任务属于 Workspace。`new-agent` 目标直接使用该 Workspace 的目录，不另建 Workspace 或 worktree。
- Agent：由任务发起的输入在 [Timeline](timeline.md) 中带有 `origin`，展示时与人输入的消息区分开；
  它引起的是后台轮次，见[轮次与输入](turn.md#ait-写的输入)。任务新建的 Agent 带有记录任务和运行的
  [标签](agent.md#标签)。
- heartbeat：MCP 的 heartbeat 不是另一种记录，而是目标为调用方自己的 Schedule（`agent` 目标）；
  MCP 的 `schedule_create` 建的则是 `new-agent` 目标。两者在这一层之下是同一种任务，
  受同样的不变量约束；客户端读到的任务列表里两者都在，MCP 的 `schedule_list` 只列 `new-agent` 任务，
  `heartbeat_list` 只列调用方自己的。
- [Bot](bot.md)：Run 结算后，daemon 向 Workspace 的 Bot 提交一条运行结果通知。
