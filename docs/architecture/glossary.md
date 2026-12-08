# 术语

Ait 文档与源码中反复出现的名词。每条只给一句定义和进一步阅读的入口；有专页的概念以专页为准。

## 运行环境

| 术语           | 含义                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Host           | 一台运行 daemon 的机器，即一个数据目录；全部业务数据的所有者。见 [Host](host.md)。                                  |
| daemon         | Host 上的 Rust 服务进程。Cargo 包名与可执行文件为 `daemon`，安装包与发布归档中叫 `aitd`。                           |
| 数据目录       | 一台 Host 的全部持久状态所在的目录，同一时刻只由一个 daemon 进程独占。                                              |
| Client         | 连到 Host 的一方：Desktop、移动端、Web 或基于 SDK 的程序。Host 不保存客户端记录。见 [Client](client.md)。           |
| Desktop        | Electron 桌面应用。它既是一个 Client，也负责管理随应用内置的本机 daemon 进程。                                      |
| 中心           | 账号服务：登录、Host 与节点的登记、分享授权，以及 Hub。源码在另一个仓库。                                           |
| Hub            | 中心提供的在线通道。在线业务只走 Hub access → 中心 → Hub serve → daemon，没有其他回退路径。见 [Hub](hub.md)。       |
| 链路、Hub 会话 | 链路是端点与中心之间可续传的逻辑连接；Hub 会话是链路上复用的一条端到端通道，承载一条业务连接。                      |
| main、bulk     | Hub 链路的两种 lane：main 承载一切，bulk 只承载文件下载会话。                                                       |
| 票据           | 开一条新 Hub 链路所需的一次性凭据，由中心签发。                                                                     |
| 节点           | 一方在 Hub 上的身份。Client 持有 access 节点，Host 持有 serve 节点。                                                |
| 机器授权       | 让一台 Host 归属某个账号并可以在线发布的授权，与用户的登录会话相互独立。                                            |
| 发布           | Host 凭机器授权注册节点、续租并维持 Hub serve 链路的状态。                                                          |
| Relay          | 旧的在线通道，已不承载业务。相关方法和名字（例如 `accountRelay`）只为兼容保留。                                     |
| Peer           | 同账号下的另一台 Host。两台 daemon 可以经 Hub 的 peer 会话互相调用部分 MCP 工具。                                   |
| 分享、访客     | Host 把一个 Workspace、一个 Project 或整台 Host 开放给其他账号；经分享连进来的连接是访客连接。见 [分享](share.md)。 |
| 邀请           | 所有者经中心签发的链接，让指定的人接受一条直接分享。只是中心的记录，daemon 不参与。                                 |
| 远程桌面       | 同一账号下一台 Ait Desktop 控制另一台的图形桌面。两端都是 Desktop，信令走 Hub，不经过 daemon。                      |

## 工作的组织

| 术语           | 含义                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| Project        | Host 上登记的一个根目录，Workspace 的分组单位。见 [Project](project.md)。                                        |
| Workspace      | Project 之下的一个具体工作目录，Agent、终端、定时任务和 Bot 的归属单位。见 [Workspace](workspace.md)。           |
| checkout       | 一个目录的 Git 状态：仓库根、当前分支、远端，以及相对基础分支的差异。                                            |
| worktree       | Git 的 linked worktree。由 daemon 创建并管理的称为托管 worktree，放在数据目录的 `worktrees/` 下。                |
| 基础分支       | 一个 worktree 用来比较和合并的目标分支，是 worktree 自身的属性。                                                 |
| Forge          | 代码托管平台（GitHub、GitLab 等）的统称；变更请求指其上的 PR 或 MR，由所在仓库加编号确定。                       |
| 沙箱 Workspace | 启用了操作系统级写入限制的 worktree Workspace，其中的 Agent 进程只能写受允许的路径。                             |
| 记事本         | 每个 Workspace 一份的 Markdown 文件，人和模型读写同一份。                                                        |
| 终端           | daemon 在一个 Workspace 里托管的 PTY 进程，不跨 daemon 重启。见 [终端](terminal.md)。                            |
| 项目配置       | 项目根目录下的 `ait.json`，随仓库走。定义 setup、teardown、脚本，以及摘要生成的提示。                            |
| 脚本、服务     | 项目配置里命名的命令。服务是长期运行并占用端口的脚本；两者都是普通子进程，运行记录只在内存。                     |
| setup          | 新建 worktree 之后自动执行的初始化命令。来自变更请求的 Workspace 要先经用户信任才执行。                          |
| 活动状态       | Workspace 在侧栏显示的状态桶，由其下 Agent 和终端的状态即时汇总，不落盘。                                        |
| Workspace 标签 | 整台 Host 共用的一组带颜色的名字，Workspace 按名字引用。与 Agent 的标签是两回事。                                |
| 工作区浏览器   | Desktop 内嵌的浏览器标签页，归属一个 Workspace。页面与登录态在 Desktop 一侧，daemon 只转发自动化调用和出站连接。 |

## 执行

| 术语          | 含义                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider      | 一种可以被 Ait 驱动的原生编码程序，例如 Codex、Claude Code、OpenCode。见 [Provider](provider.md#结构)。                                      |
| Provider 目录 | 运行时按目录发现并缓存的 Provider、模型与模式，只在内存。见 [Provider](provider.md#provider-目录)。                                          |
| adapter       | 把一个 Provider 接入运行时的实现，每个 Provider 一个 crate。运行时不按 Provider 名称分支，只读 adapter 的声明。                              |
| Agent         | 一个 Provider 在某个目录中的可恢复运行实例及其对话，源码、协议与界面都用这个名字。见 [Agent](agent.md)。                                     |
| Session       | 一个 Agent 当前持有的活动原生会话，即源码里的 `AgentSession`。Agent 同一时刻有 0 或 1 个。见 [Agent 与 Session](agent.md#agent-与-session)。 |
| 原生会话      | Provider 自己的可恢复会话，认证、工具和权威历史都归它所有。Session 关闭后它仍然存在，可以再恢复。                                            |
| 受管、观测    | Agent 的两种管理方式：Ait 持有 writer 的可交互 Agent，与只读观测到的原生子执行。                                                             |
| 轮次（turn）  | 从一条输入开始到 Provider 结束这次响应为止的一段执行。同一 Agent 同时只有一个前台轮次。见 [轮次与输入](turn.md)。                            |
| lane          | 运行时为每个 Agent 标识保留的串行执行通道，保证同一 Agent 的修改按顺序发生。Hub 的 lane 是另一回事。                                         |
| Timeline      | 一个 Agent 的对话在 Ait 一侧的持久展示记录。见 [Timeline](timeline.md)。                                                                     |
| attention     | Agent 或终端需要用户注意的标记。它驱动通知和 Workspace 的活动状态。见 [attention 与通知](attention.md)。                                     |
| 通知          | attention 变化时当场决定的一次投递：在线客户端的本地通知，或发到推送令牌的原生推送。Host 不保存通知。                                        |
| Agent 标签    | Agent 记录上的字符串键值。`ait.` 开头的键由 Ait 保留，承载父子、等待者、定时任务、Bot 与访客归属。见 [Agent](agent.md#标签)。                |
| 任务          | 任务看板上的一项，就是一个未归档的 Agent；父子关系和状态都从 Agent 推导，没有单独的任务记录。                                                |
| 输入          | 发给 Agent 的一条提示词，以消息标识为幂等键，先登记收据再写给 Provider。见 [轮次与输入](turn.md#输入)。                                      |
| 权限请求      | Provider 在执行中向用户发起的审批或结构化提问。待处理的请求留在原生会话手中，不由 Ait 保存。见 [轮次与输入](turn.md#权限请求)。              |
| 模型预设      | 某个 Provider 之下一组命名的模型、思考等级与角色选择。见 [模型预设](model-preset.md)。                                                       |
| BTW 侧会话    | 附着在一个 Agent 上的辅助问答，不写入主 Timeline，不是独立的 Agent。                                                                         |
| 用量          | 三种读数的统称：Agent 的用量快照、账号的套餐额度、Host 的用量账本。见 [用量](usage.md)。                                                     |
| MCP           | daemon 向 Agent 中的模型暴露的工具接口，用来读写 Workspace、创建 Agent、操作记事本等。见 [MCP 接口](mcp.md)。                                |
| 摘要生成      | 用模型一次性生成标题、分支名、提交信息或拉取请求描述。隔离执行、禁用工具，不创建 Agent，也不保存结果。                                       |
| Skill         | 随 Ait 分发、安装到各 Provider 技能目录的一组指引文件。按 Host 安装，没有按 Agent 或 Workspace 的选择。                                      |
| 语音、听写    | 听写把音频转成输入框里的文字；语音模式是与一个 Agent 的实时对话。两者的状态都归一条连接所有，断开即结束。                                    |

## 自动化

| 术语         | 含义                                                                    |
| ------------ | ----------------------------------------------------------------------- |
| Bot          | 挂在一个 Workspace 上的常驻助手。见 [Bot](bot.md)。                     |
| Channel      | Bot 的一个消息入口：内置的 Ait 标签页，或一个外部平台账号。             |
| Conversation | Bot 的一个消息来源（Channel、对话方、发送者、线程）及其历史与回执路由。 |
| 工单         | Bot 委派给其他 Agent 的一件工作，连同分派和汇报历史。                   |
| 唤醒         | 由 Workspace 通知而不是用户输入发起的 Bot 轮次。                        |
| Schedule     | 属于一个 Workspace 的定时任务。见 [Schedule](schedule.md)。             |
| heartbeat    | Agent 经 MCP 给自己设的定时任务：目标是这个 Agent 本身的 Schedule。     |
| Run          | Schedule 的一次触发及其结果。                                           |

## 协议与持久化

| 术语     | 含义                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------- |
| 能力     | 一个可以协商的 RPC 方法名。握手时客户端声明自己理解和必需的能力，daemon 按实际安装的实现协商。        |
| feature  | 已有方法内的可选行为，用来表达行为差异而不新增方法名。                                                |
| 订阅     | 一条连接上对某类事件的持续接收，归物理连接所有，断开即释放；错过的事件不重放。                        |
| 幂等键   | 调用方为一次创建或发送提供的重试键。相同键加相同内容返回原结果，相同键加不同内容冲突。                |
| 回执     | 一次写操作的持久结果记录，在产生副作用之前写入，使重试（包括重启后的重试）得到相同答案。              |
| 创建回执 | 创建 Workspace 或 Agent 时的回执，记录意图、进度和预留的标识，存在 `creations/` 下。                  |
| 目录     | Host 上 Project、Workspace、Agent 的当前列表。客户端保存副本并增量同步。见 [目录同步](directory.md)。 |
| 下载授权 | 一次性的短时下载令牌，授权读取一个文件或一份生成的导出内容，不持久。                                  |
| 线路投影 | 一条持久记录发给客户端时的形状，通常补上运行期事实并去掉不该外泄的内容。                              |
| Paseo    | 客户端和若干协议形状的上游来源。源码中保留了它的命名和文件格式，例如把运行实例叫 Agent。              |

## 一词多义

下面这些词在不同位置指不同的东西，读代码时要看所在的 crate：

- **Session、会话**：文档里的 Session 专指 `AgentSession`。源码中同名的还有一条客户端连接（`model::session`）、
  Host 的运行租约（`host_link::Session`）和 Hub 会话，文档分别称它们为连接、租约和 Hub 会话。
  完整列表见 [Agent](agent.md#容易混淆的名称)。
- **目录**：中文的“目录”对应三个词。Directory 是 Project、Workspace、Agent 的列表（[目录同步](directory.md)）；
  Catalog 是 Provider 目录（运行时发现的 Provider、模型与模式）或 Bot 的配置目录（`domain::bot::Catalog`）；
  还有文件系统的目录。“Agent 目录”指第一种。
- **Turn**：Provider 的一个前台轮次，或 Bot 的一条已接纳输入（`domain::bot::Turn`）。后者可能对应前者，
  但有自己的状态和投递回执。
- **Run**：Schedule 的一次触发。它通常引起某个 Agent 的一个轮次，但两者分别记录。
- **lane**：运行时里每个 Agent 的串行执行通道，或 Hub 链路的 `main`／`bulk`，或本机单连接模式下的出站队列。
- **hostId**：中心分配的 Host 标识，或某些接口里填的 `server_id`，见 [Host](host.md#三个标识)。
- **Host**：一台运行 daemon 的机器。工作区浏览器的 browser host 是一个注册了浏览器能力的 Desktop 窗口，
  远程桌面的 host 是被控的那台 Desktop，都不是这个意思。
- **任务**：任务看板上的任务是一个 Agent；定时任务是 Schedule；Bot 委派的工作叫工单。
  Rust 源码里的 task 多指 Tokio 任务。
- **heartbeat、心跳**：MCP 的 heartbeat 是以 Agent 自己为目标的 Schedule；连接心跳是客户端周期上报的在场快照；
  外部平台的保活也叫 heartbeat。
- **标签**：Agent 标签是一个 Agent 上的键值；Workspace 标签是整台 Host 共用的名字加颜色。
  客户端的标签页（tab）又是另一个词。
- **回执（Receipt）**：创建回执、Timeline 的输入收据、Bot 的投递回执、BTW 的收据是四套独立的机制，
  各有各的键和存储；会话导出里的 `Receipt` 则只是一次下载的交接，与幂等无关。
- **generation**：目录同步里是 daemon 的一次运行；Provider 目录里是发现缓存的一代；Bot 的 Conversation
  里是原生上下文的一代。
- **发布**：Host 凭机器授权在线（[Host](host.md#在线发布状态)）；Host 把分享列表告诉中心（[分享](share.md#生命周期)）；
  Host 把事件摘要发给中心。三者都叫发布。
- **grant**：分享里是分享标识加来访账号；Hub 里是开一条新链路的一次性凭据；下载里是一次性令牌对应的授权。
- **摘要**：摘要生成是模型产出标题等文本；Workspace 的“运行时摘要”是侧栏用的 checkout 与活动状态；
  发给中心的“目录摘要”是 Host 事件的精简投影。
- **Provider**：默认指编码程序。语音设置里的 speech provider 指语音识别与合成的后端。
- **Profile**：客户端的 `AgentProfile` 是保存下来的一组启动选择；个别 Provider 有自己原生的 profile。
- **Catalog 里的 `source`、预设的 `source`**：前者说明 Provider 条目是否内置，后者是模型预设的来源层。
