# 用量

“用量”在 Ait 里指三样互不相同的东西，分别回答三个问题：这个 [Agent](agent.md) 的上下文用了多少、
这个账号的套餐额度还剩多少、这台 [Host](host.md) 历史上一共消耗了多少。它们来源不同、存的地方不同，
数字也不能互相换算。

生效规则见 [Provider 规格](provider.md#账号用量)。

## 三种用量

|            | Agent 用量快照                                   | 账号用量                               | 用量账本                           |
| ---------- | ------------------------------------------------ | -------------------------------------- | ---------------------------------- |
| 回答的问题 | 这个 Agent 最近一次上报的 token 与上下文占用     | 某个 Provider 账号的套餐额度与重置时间 | 这台 Host 按天、按模型累计的 token |
| 语义       | 替换值，新值覆盖旧值                             | 只读的外部事实，定期重新查询           | 可累加，每次模型请求记一笔         |
| 标识       | Agent 标识                                       | Provider 加原生账号身份的摘要          | Agent 标识加请求段标识             |
| 存在哪里   | Agent 记录的运行时信息里，延迟落盘               | 只在内存                               | `agents/usage.sqlite3`             |
| 谁写入     | 运行时，收到 adapter 的用量事件时                | 运行时向 adapter 查询后缓存            | 运行时，经 `UsageLedger` 端口      |
| 线路上     | Agent 快照的 `lastUsage`、流事件 `usage_updated` | `provider.usage.list` 的结果           | `provider.usage.ledger` 的结果     |

## 层次

| 层           | 类型                              | 位置                                                                                                         |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 快照的形状   | `AgentUsage`                      | [`provider_core::protocol::usage`](../../crates/provider/core/src/protocol/usage.rs)                         |
| 账号身份     | `UsageIdentity`、`PreparedUsage`  | [`provider_core::ports::account_usage`](../../crates/provider/core/src/ports/account_usage.rs)               |
| 账号用量缓存 | `UsageCache`                      | [`agent_manager::usage`](../../crates/provider/runtime/src/service/agent_manager/usage.rs)                   |
| 请求用量     | `RequestUsage`                    | [`provider_core::ports::usage_ledger`](../../crates/provider/core/src/ports/usage_ledger.rs)                 |
| 账本端口     | `UsageLedger`、`CallSource`       | [`provider::ports::usage_ledger`](../../crates/provider/runtime/src/ports/usage_ledger.rs)                   |
| 账本存储     | `SqliteUsageLedger`               | [`provider::storage::usage_ledger`](../../crates/provider/runtime/src/storage/usage_ledger.rs)               |
| 客户端       | `Agent.lastUsage`、Usage 页的查询 | [`session-store.ts`](../../apps/mobile/src/stores/session-store.ts)、[`usage/`](../../apps/mobile/src/usage) |

## Agent 用量快照

adapter 在轮次中上报 `AgentUsage`：输入、缓存输入、输出的 token 数，费用，以及上下文窗口的上限和已用量。
运行时每次收到都整份替换上一份，从不累加。

- 它没有自己的字段。快照存在 Agent 记录的 `runtimeInfo.extra.lastUsage` 里，属于 Host 附在 Provider 运行信息旁的事实；
  Provider 重新上报运行信息时，这一项被带过去，不会丢。
- 写入是延迟的，和 `runtimeInfo` 一样在定期刷新或关闭时落盘，崩溃后可能落后。
- 这是最近一次的读数，不是累计值；要看一段时间的总量得看账本。

## 账号用量

账号用量是原生 Provider 账号的套餐读数：若干额度窗口、余额和它们的重置时间。Ait 不计算它，只向 adapter 查询后转述。

- **身份只在内存里比较。** 账号身份是 Provider 与原生身份材料的 SHA-256 摘要，不序列化、不写日志。
  缓存按 Provider 标识存放，换了账号或凭据来源就丢弃旧读数，不把一个账号的额度显示给另一个账号。
- **不落盘。** 凭据和额度缓存都不持久，daemon 重启后重新查询。
- **读取方决定不了新鲜度。** 是否重新查询由这台 Host 上该 Provider 的活动和额度窗口的重置时间决定，
  提高读取频率拿不到更新的数据。
- 活动的 Session 有自己的一份读数，按该会话的认证上下文查询。按 Agent 查询而它没有活动 Session 时，
  结果是不可用，不会拿 Host 的登录顶替。

## 用量账本

账本记录这台 Host 上每一次模型调用和其中每个请求的 token 用量，用来回答“过去一段时间花了多少”。

- **调用与请求两级。** 一次调用通常就是一个[轮次](turn.md)，调用标识取轮次标识；一次调用里有若干请求，
  请求以 Agent 标识加请求段标识去重，重复上报不会重复计数。
- **按来源归类。** 每次调用带一个来源，例如用户、Bot、定时任务或摘要生成。摘要生成不属于任何 Agent，它的 Agent 标识为空。
- **明细有期限，日汇总没有。** 调用和请求的明细保留一段时间后清除，按天、Provider、模型和来源的汇总长期保留。
- **只是旁路。** 写入经过有界队列，队列满或文件打不开时丢弃这笔记录并继续，不影响轮次。
  所以账本可能少记，不会多记；每行都带一个状态，说明它是精确值、下限还是缺失。
- 账本里没有文本、路径或凭据，也不上报给中心。

## 聊天统计

聊天通过 `agent.statistics.get` 按 Agent 的读取权限查看当前活动 [Session](agent.md#agent-与-session)。
累计值从这次 Session 启动后收到的请求计算，当前或最近一轮单独提供速度和延迟。
关闭后重新打开同一 Agent 从头统计。查询不会启动或恢复会话，拒绝启动的调用和摘要不参与。
同一调用内带有子流标识的请求单列，缺少独立记录的子 Agent 无法从父级获得自己的统计。

- 输入由普通输入、缓存读取与缓存写入组成。缓存读取占比使用三者之和作分母。
  一小时缓存写入是写入的子集，推理是输出的子集。重复分段只记一次。
- 运行中、缺少请求、非请求级边界或覆盖不完整时，用量显示为已知下限，省略读取占比。
  明细区分显式零与未上报。部分请求缺少输入、输出或缓存计数时保留已知下限，全部缺失的字段留空。
- 仅当当前 Session 的每个主请求都上报费用时才显示合计。缺少费用时留空，避免带入上次会话保存的费用。
- 子 Agent 用量不完整时，单独标记子 Agent 的已知下限，主请求的缓存读取占比仍按主请求的覆盖情况计算。
- 原生计时齐全时，用首 token 后的输出量除以剩余请求时长。流式估算取同一请求首末有效增量之间的时长，
  假定首帧一个 token，忽略单帧和短于 100 毫秒的区间。Codex 同一消息的内容计数只对应内容生成速度。
  多个样本先分别相加再相除，部分采样显示覆盖数。仅有请求耗时的均速包含等待，单独标注。
- 首个 token 延迟来自请求。首段文字延迟从 Host 开始记录调用算到第一次收到非空助手文字。
  整轮耗时包含工具与等待，不能用作生成时长。
- 桌面状态栏的会话项只显示上下文占比。悬停或点击可查看详情，窄屏点按聊天输入框的上下文环。
  只有展开详情且轮次进行中时定期读取。旧 Host 继续显示带来源标记的用量快照。

## 不变量

- 三种用量互不派生：账本不从快照累加而来，账号额度也不由账本推算。
- 快照是替换值，账本是累加值。把快照相加，或者拿账本的某一行当作当前上下文占用，都是错的。
- 账号用量从不持久化，也从不跨账号复用。

## 容易混淆的名称

- **`lastUsage` 出现两次**：线路上的 Agent 快照既有顶层的 `lastUsage`，`runtimeInfo.extra` 里也有同一份，前者是后者的投影。
- **`provider.usage.list`、`provider.usage.get`、`provider.usage.ledger`**：前两个读账号用量
  （`get` 用于委派前查看额度池与模型的对应），第三个读账本。
- **`UsageStatus`**：账本一行的可信程度；账号用量条目的 `status` 则表示这次查询是否成功。
- **调用来源里的 heartbeat**：账本的来源枚举里有这一项，但 heartbeat 触发的轮次按所属 Agent 的来源记账，
  见 [Schedule](schedule.md#与其他结构的关系)。
