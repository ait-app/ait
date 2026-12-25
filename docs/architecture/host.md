# Host

Host 是一台运行着 Ait daemon 的机器，更准确地说是一个 daemon 数据目录：本机的 [Project](project.md)、
[Workspace](workspace.md)、[Agent](agent.md)、文件和原生 Provider 会话都归它所有。
所有业务记录都以 Host 为边界，标识只在一台 Host 内有意义。

进程、锁和启动配置见 [daemon 手册](../operations/daemon.md)，连接与发布规则见[连接规格](connection.md)。

## 三个标识

同一台 Host 有三个层次不同的标识，是最常见的混淆来源：

| 标识                 | 谁分配                      | 稳定性             | 用途                                            |
| -------------------- | --------------------------- | ------------------ | ----------------------------------------------- |
| `server_id`          | daemon 自己，首次启动时生成 | 随数据目录长期稳定 | Host 的本地身份；客户端用它作 Host 记录的键     |
| `instance_id`        | daemon 自己，每次进程启动   | 每次启动都变       | 区分同一 Host 的不同运行                        |
| `host_id`、`node_id` | 账号中心，机器授权时分配    | 随授权绑定稳定     | 在线发布：中心据此路由到这台 Host 的 serve 节点 |

- `server_id` 保存在数据目录的 `server-id` 文件里，是一个非全零的 UUID。文件已存在或内容无效时 daemon 不会覆盖它
  （[`identity.rs`](../../bins/daemon/src/instance/identity.rs)）。
- 没有机器授权的 Host 只有前两个标识，本地 API 照常可用，只是不能经账号在线访问。
- 名称只是标签，从不作为身份键。
- 字段名不能说明用的是哪一个：跨主机 MCP 调用里的 `hostId` 填的是对方的 `server_id`，
  而客户端 `accountRelay` 连接里的 `hostId` 是中心分配的那一个。

## 层次

| 层                | 类型                                                   | 位置                                                                   |
| ----------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| 握手公布的身份    | `ServerInfo`                                           | [`model::server`](../../crates/model/src/server.rs)                    |
| 在线发布状态      | `Machine`、`Binding`、`Credential`、`State`、`Session` | [`host_link::types`](../../crates/host-link/src/types.rs)              |
| 分享              | `ShareScope`、`Published`、`Visitor`                   | [`model::share`](../../crates/model/src/share.rs)                      |
| 客户端保存的 Host | `HostProfile`、`HostConnection`                        | [`host-connection.ts`](../../apps/mobile/src/types/host-connection.ts) |

## 握手公布的身份：`ServerInfo`

每条连接握手成功后，daemon 返回一份不含秘密的 `ServerInfo`：

- 身份：`server_id`、`instance_id`、`version`（软件版本，与线路协议版本是两回事）、`listen`（实际绑定的地址）。
- 状态：`lifecycle`，`ready` 或 `draining`（已开始关闭，拒绝新工作）。
- 能力：`capabilities` 是可以协商的全部方法（包括已声明但未实现的占位），`implemented_capabilities`
  是组件声明了处理器的方法，即 `capabilities` 去掉 `connection.single.v1`，`features` 表达已有方法内的可选行为。判断“这台 Host 能不能做某事”要看后两者。
- 预算：`limits`，daemon 实际执行的传输上限。

## 在线发布状态

Host 要能被账号下的客户端在线访问，需要机器授权。这部分状态由 `host-link` 管理，与业务记录完全分开：

- `Machine`：Host 向中心声明的自己（`server_id`、显示名、平台、应用版本）。
- `Binding`：中心为一次授权分配的不可变绑定（`node_id`、`host_id`、`server_id`、`grant_id`）。
- `Credential`：长期的刷新凭据加上绑定。访问用的 JWT 只在内存里。
- `State`：可以从崩溃中恢复的整份凭据快照，包含 `disconnected` 标记和尚未完成的操作 `pending`。
  显式断开后只留下 `disconnected`，重启也不会自动恢复发布。
- `Session`（`host_link` 里的）：一次运行期间的**租约**，有到期时间并需要续租，与长期授权是两回事。
  它不是 [Agent](agent.md) 页所说的 Agent。

Host 凭这份租约向中心取票并维持 serve 链路，客户端的在线连接由此到达 daemon。帧、鉴权和链路的细节见
[Hub](hub.md)。

## 分享

Host 可以把一个 Workspace、一个 Project 或整台 Host 分享给其他账号。分享的设置保存在 Host，
分享的身份、邀请和接受情况保存在中心；访客连接到达时，Host 对照本机设置再校验一遍。
结构、生命周期和访客的权限见[分享](share.md)。

## 客户端眼中的 Host

客户端为每台已知的 Host 保存一条 `HostProfile`，以 `serverId` 为键，包含标签、外观和一组连接方式
`connections`，以及首选的那一个。同一台 Host 可以同时有多种连接方式：

- `accountRelay`：经账号在线连接，携带中心地址和 `hostId`；访客访问时另带 `shareId`。
  名字沿用旧称，实际只走 [Hub](hub.md)。
- `directTcp`、`directSocket`、`directPipe`：直接连到 daemon 的 TCP 端口、Unix socket 或命名管道。
- `remoteSsh`：经 SSH 连到远端 daemon。

所以客户端的 Host 记录和 daemon 自己的身份只靠 `serverId` 对应，连接方式是客户端一侧的事。

## 数据目录

一个数据目录就是一台 Host 的全部持久状态。`instance.lock` 保证同一时刻只有一个 daemon 进程持有它；
各存储在使用期间都依赖这把锁。与各概念页相关的内容：

| 路径                         | 内容                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| `server-id`、`instance.lock` | Host 身份与独占锁                                                                            |
| `config.toml`、`config.json` | 启动配置；可在运行中修改的 daemon 配置（含 Ait 模型预设）                                    |
| `projects/`                  | [Project](project.md) 与 [Workspace](workspace.md) 的登记、项目图标                          |
| `agents/`                    | [Agent](agent.md) 记录、[Timeline](timeline.md)、侧会话、[用量](usage.md)账本、Provider 目录 |
| `schedules/`                 | [Schedule](schedule.md)                                                                      |
| `workspace-bots/`            | [Bot](bot.md) 的全部记录                                                                     |
| `creations/`                 | 创建 Workspace 与 Agent 的幂等回执                                                           |
| `notepads/`                  | Workspace 记事本                                                                             |
| `worktrees/`                 | 托管 worktree 的 checkout                                                                    |
| `device/`、`hub/`            | 机器授权凭据；[分享](share.md)设置与向中心上报的重试记录                                     |
| `push-tokens.json`           | 客户端登记的推送令牌，见 [attention 与通知](attention.md#推送令牌)                           |
| `skills-state/`              | 已分发 Skill 的状态                                                                          |

Provider 目录落盘后供重启沿用（[ADR-343](../decisions/providers/adr-343-persisted-provider-catalog.md)）。
不在这张表里的状态都不跨重启：[终端](terminal.md)、账号用量缓存、连接和订阅只在进程内存里。
daemon 内这些路径的名称集中在 `bins/daemon/src/data_layout.rs`，读写同一文件的代码都从那里取路径。

完整的路径、环境变量和恢复方式以 [daemon 手册](../operations/daemon.md)为准。

## 不变量

- 业务标识不跨 Host。`projectId`、`workspaceId`、Agent 标识只在分配它的 Host 上有意义；
  跨 Host 识别同一个仓库靠的是 `projectKey`，不是这些标识。
- 一个数据目录同一时刻只有一个 daemon。`server_id` 跟着数据目录走：复制数据目录会得到两个相同身份的 Host。
- 文件工具不能访问数据目录，即使工作区根包含它；只有 `worktrees/`、上传文件所在的 `uploads/`、
  Timeline 所引用图片所在的 `agents/provider-images/` 与记事本所在的 `notepads/` 例外
  （[ADR-956](../decisions/workspace/adr-956-file-access-excludes-daemon-state.md)）。
  Project 图标的自动发现同样不读取数据目录，只有 `worktrees/` 例外。
- 在线发布是可选的附加状态。清除机器凭据不影响任何业务记录。
