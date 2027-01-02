# 终端

终端是 daemon 在某个 [Workspace](workspace.md) 里启动并托管的一个本机 PTY 进程，连同它的屏幕状态。
PTY 由独立于 daemon 的终端宿主进程持有，所以终端跨 daemon 重启存活（[ADR-345](../decisions/daemon/adr-345-terminal-host-outlives-daemon.md)）。
它和 [Agent](agent.md) 是并列的两种执行：终端里跑的是 shell 或用户指定的命令，没有 Provider、对话和
[Timeline](timeline.md)。

## 标识

- 终端的 `id` 是 daemon 在创建时分配的 UUID，在终端存活期间保持不变，包括跨 daemon 重启。
- 每个终端另有一个活动令牌，只通过环境变量交给终端里的进程，用来证明“这条活动报告来自这个终端”。
  它不出现在任何列表或投影里。
- 订阅标识和二进制帧上的 `slot` 属于一条客户端连接，换一条连接后重新分配，不能用来指代终端。

## 层次

| 层             | 类型                                 | 位置                                                                                                   |
| -------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 服务与登记     | `Terminals`                          | [`terminal::service`](../../crates/terminal/src/service.rs)                                            |
| 进程端口与实现 | `Runtime`、`Process`、`LocalRuntime` | [`terminal::ports`](../../crates/terminal/src/ports.rs)、[`local`](../../crates/terminal/src/local.rs) |
| 终端宿主       | `HostRuntime`、宿主进程              | [`terminal::host`](../../crates/terminal/src/host.rs)                                                  |
| 活动状态       | `Activities`                         | [`terminal::activity`](../../crates/terminal/src/activity.rs)                                          |
| 连接上的状态   | `TerminalConnection`                 | [`terminal::connection`](../../crates/terminal/src/connection.rs)                                      |
| 线路投影       | `TerminalInfo`                       | [`terminal::protocol`](../../crates/terminal/src/protocol.rs)                                          |
| 客户端模型     | `TerminalInfoSchema`                 | [`messages.ts`](../../packages/protocol/src/messages.ts)                                               |

`terminal` crate 只依赖 `domain` 与 `model`，没有存储端口：终端的状态在 `Terminals` 的内存表里，
另有一份重建条目用的记录随进程保存在终端宿主的内存里。

## 归属

- **终端属于且只属于一个 Workspace。** 创建时给出 `workspaceId` 就用它；没给时取包含 `cwd` 的、
  根目录最深的活动 Workspace。`cwd` 必须在该 Workspace 的目录之内。归属在创建时确定，之后不变。
- **终端不属于 Agent。** 0.4.0 起，SDK 的 `createTerminal` 不再接受 `agentId`。旧调用会在发送前报错，
  daemon 仍拒绝直接请求中的非空 `agentId`。Agent 经 MCP 可以创建、读取和写入终端，
  但得到的仍是 Workspace 的终端，不随那个 Agent 结束。
- 访客终端的 `createdBy` 由 daemon 从已准入的账号和分享写入，随终端宿主记录一同接管。
  Workspace 和 Project 访客遇到缺少该字段的旧终端只能观看，不能认领。
- **连接只是观察者。** 一条连接持有的是订阅和“谁在决定窗口大小”，不是终端本身。

## 生命周期

- 客户端断开不影响终端，进程继续运行，重连后重新订阅即可。
- 进程自然退出后，终端从列表中消失，但屏幕内容还能读取，直到终端数量到达上限、这一项被腾出来为止。
  显式关闭则立刻不可读。
- Workspace 或它的 Project 被归档、移除时，其下的终端被杀掉。这由后台定期核对保证，不依赖有客户端在线。
- **终端跨 daemon 重启存活。** daemon 停机时只断开与终端宿主的连接；下一个 daemon 启动时接管宿主里的终端，
  `id`、名称、目录、Workspace、手动标题和屏幕内容不变，活动状态从未知开始。崩溃与更新同样如此。
- 宿主没有 daemon 连接满 60 秒就结束全部终端并退出，所以停止 daemon 而不再启动时，终端在一分钟后结束。
- 宿主协议不兼容时（宿主随旧版本启动且协议版本已变），新 daemon 请旧宿主连同终端一起关闭。
  无法使用宿主时（非 Unix 平台、套接字不可用）终端在 daemon 进程内运行，daemon 停机时被杀掉。

## 屏幕与流

一个终端的输出有两种读法，背后是同一份内存中的屏幕模型和一段有界的输出缓冲：

- **订阅**：先得到一份可以重建当前屏幕的恢复数据，然后是连续的输出帧。观察者落后到缓冲之外，或者窗口大小变了，
  会重新收到一份恢复数据，而不是缺了一段的输出。
- **抓取**：一次性读取已渲染的文本行，供 MCP 和不需要实时流的调用方使用。

缓冲是有界的，所以终端不保存完整的历史输出，滚动回看的行数也有上限。

## 活动与 attention

终端本身不知道里面的程序在忙什么。活动状态来自终端里的进程主动上报：它用环境变量里的地址和活动令牌，
向 daemon 的本机回环入口报告 `running`、`idle` 或 `needs-input`。

- 上报换算成终端的 `activity`：状态为 `working` 或 `idle`，外加可选的提醒原因 `finished`（忙完变闲）
  或 `needs_input`。没有上报过的终端没有 `activity`。
- 终端是 Workspace [活动状态](workspace.md#活动状态)的一个来源：`needs_input` 贡献 `needs_input`，
  `finished` 贡献 `attention`，`working` 贡献 `running`。
- 提醒原因变化时发布一条终端 attention 事件，推送通知和 [Bot](bot.md) 的 Workspace 通知都由它而来。
  客户端聚焦到这个终端时，提醒被清除。

这与 Agent 的 attention 是两套记录：Agent 的提醒持久保存在 Agent 记录上，终端的提醒只在内存里。

## 不变量

- 终端只存在于活动的 Workspace 之下；Workspace 不再活动，终端就被关闭。
- 没有磁盘状态。daemon 只在使用终端宿主时声明 `terminal-host-v1` 能力。
- 数量、窗口尺寸和单次输入都有上限，到达数量上限时只回收已退出或已关闭的终端，不会杀掉运行中的。
- 活动报告必须带对活动令牌，且只从本机回环接受。
- 经[分享](share.md#访客能做什么)连进来的访客可以观看范围内 Workspace 的终端，但只能操作自己创建的终端，
  整台 Host 的分享除外。

## 容易混淆的名称

- **Workspace 脚本的 `terminalId`**：形如 `terminal-<pid>-<序号>`，是脚本运行的逻辑标识。脚本是普通子进程，
  不是 PTY，也不在 `Terminals` 里。
- **窗口大小的 owner 与访客的“自己的终端”**：前者是当前决定窗口大小的那条连接，后者由创建终端时的账号和分享共同决定。
- **`PASEO_*` 环境变量**：终端进程得到的 `PASEO_TERMINAL_ID` 等变量沿用上游命名，与 Paseo 程序无关。
- **terminal 作形容词**：源码里 Agent 的“terminal 状态”指终态，与终端无关。
