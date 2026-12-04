# 术语

Ait 文档与源码中反复出现的名词。每条只给一句定义和进一步阅读的入口；有专页的概念以专页为准。

## 运行环境

| 术语           | 含义                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| Host           | 一台运行 daemon 的机器，即一个数据目录；全部业务数据的所有者。见 [Host](host.md)。                            |
| daemon         | Host 上的 Rust 服务进程。Cargo 包名与可执行文件为 `daemon`，安装包与发布归档中叫 `aitd`。                     |
| 数据目录       | 一台 Host 的全部持久状态所在的目录，同一时刻只由一个 daemon 进程独占。                                        |
| Client         | 连到 Host 的一方：Desktop、移动端、Web 或基于 SDK 的程序。Host 不保存客户端记录。见 [Client](client.md)。     |
| Desktop        | Electron 桌面应用。它既是一个 Client，也负责管理随应用内置的本机 daemon 进程。                                |
| 中心           | 账号服务：登录、Host 与节点的登记、分享授权，以及 Hub。源码在另一个仓库。                                     |
| Hub            | 中心提供的在线通道。在线业务只走 Hub access → 中心 → Hub serve → daemon，没有其他回退路径。见 [Hub](hub.md)。 |
| 链路、Hub 会话 | 链路是端点与中心之间可续传的逻辑连接；Hub 会话是链路上复用的一条端到端通道，承载一条业务连接。                |
| main、bulk     | Hub 链路的两种 lane：main 承载一切，bulk 只承载文件下载会话。                                                 |
| 票据           | 开一条新 Hub 链路所需的一次性凭据，由中心签发。                                                               |
| 节点           | 一方在 Hub 上的身份。Client 持有 access 节点，Host 持有 serve 节点。                                          |
| 机器授权       | 让一台 Host 归属某个账号并可以在线发布的授权，与用户的登录会话相互独立。                                      |
| 发布           | Host 凭机器授权注册节点、续租并维持 Hub serve 链路的状态。                                                    |
| Relay          | 旧的在线通道，已不承载业务。相关方法和名字（例如 `accountRelay`）只为兼容保留。                               |
| Peer           | 同账号下的另一台 Host。两台 daemon 可以经 Hub 的 peer 会话互相调用部分 MCP 工具。                             |
| 分享、访客     | Host 把一个 Workspace、一个 Project 或整台 Host 开放给其他账号；经分享连进来的连接是访客连接。                |

## 工作的组织

| 术语           | 含义                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| Project        | Host 上登记的一个根目录，Workspace 的分组单位。见 [Project](project.md)。                              |
| Workspace      | Project 之下的一个具体工作目录，Agent、终端、定时任务和 Bot 的归属单位。见 [Workspace](workspace.md)。 |
| checkout       | 一个目录的 Git 状态：仓库根、当前分支、远端，以及相对基础分支的差异。                                  |
| worktree       | Git 的 linked worktree。由 daemon 创建并管理的称为托管 worktree，放在数据目录的 `worktrees/` 下。      |
| 基础分支       | 一个 worktree 用来比较和合并的目标分支，是 worktree 自身的属性。                                       |
| Forge          | 代码托管平台（GitHub、GitLab 等）的统称；变更请求指其上的 PR 或 MR。                                   |
| 沙箱 Workspace | 启用了操作系统级写入限制的 worktree Workspace，其中的 Agent 进程只能写受允许的路径。                   |
| 记事本         | 每个 Workspace 一份的 Markdown 文件，人和模型读写同一份。                                              |

## 执行

| 术语         | 含义                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider     | 一种可以被 Ait 驱动的原生编码程序，例如 Codex、Claude Code、OpenCode。                                                                       |
| adapter      | 把一个 Provider 接入运行时的实现，每个 Provider 一个 crate。运行时不按 Provider 名称分支，只读 adapter 的声明。                              |
| Agent        | 一个 Provider 在某个目录中的可恢复运行实例及其对话，源码、协议与界面都用这个名字。见 [Agent](agent.md)。                                     |
| Session      | 一个 Agent 当前持有的活动原生会话，即源码里的 `AgentSession`。Agent 同一时刻有 0 或 1 个。见 [Agent 与 Session](agent.md#agent-与-session)。 |
| 原生会话     | Provider 自己的可恢复会话，认证、工具和权威历史都归它所有。Session 关闭后它仍然存在，可以再恢复。                                            |
| 受管、观测   | Agent 的两种管理方式：Ait 持有 writer 的可交互 Agent，与只读观测到的原生子执行。                                                             |
| 轮次（turn） | 从一条输入开始到 Provider 结束这次响应为止的一段执行。同一 Agent 同时只有一个前台轮次。                                                      |
| lane         | 运行时为每个 Agent 标识保留的串行执行通道，保证同一 Agent 的修改按顺序发生。Hub 的 lane 是另一回事。                                         |
| Timeline     | 一个 Agent 的对话在 Ait 一侧的持久展示记录。见 [Timeline](timeline.md)。                                                                     |
| attention    | Agent 需要用户注意的标记，原因为完成、出错或等待权限。它驱动通知和 Workspace 的活动状态。                                                    |
| 权限请求     | Provider 在执行中向用户发起的审批或结构化提问，回答之前该轮次停在原地。                                                                      |
| 模型预设     | 某个 Provider 之下一组命名的模型、思考等级与角色选择。见 [模型预设](model-preset.md)。                                                       |
| BTW 侧会话   | 附着在一个 Agent 上的辅助问答，不写入主 Timeline，不是独立的 Agent。                                                                         |
| 用量         | Provider 上报的 token 与额度消耗。Agent 上保存最近一次快照，用量账本累计每次模型请求。                                                       |
| MCP          | daemon 向 Agent 中的模型暴露的工具接口，用来读写 Workspace、创建 Agent、操作记事本等。                                                       |

## 自动化

| 术语         | 含义                                                                    |
| ------------ | ----------------------------------------------------------------------- |
| Bot          | 挂在一个 Workspace 上的常驻助手。见 [Bot](bot.md)。                     |
| Channel      | Bot 的一个消息入口：内置的 Ait 标签页，或一个外部平台账号。             |
| Conversation | Bot 的一个消息来源（Channel、对话方、发送者、线程）及其历史与回执路由。 |
| 工单         | Bot 委派给其他 Agent 的一件工作，连同分派和汇报历史。                   |
| 唤醒         | 由 Workspace 通知而不是用户输入发起的 Bot 轮次。                        |
| Schedule     | 属于一个 Workspace 的定时任务。见 [Schedule](schedule.md)。             |
| Run          | Schedule 的一次触发及其结果。                                           |

## 协议与持久化

| 术语     | 含义                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------- |
| 能力     | 一个可以协商的 RPC 方法名。握手时客户端声明自己理解和必需的能力，daemon 按实际安装的实现协商。 |
| feature  | 已有方法内的可选行为，用来表达行为差异而不新增方法名。                                         |
| 订阅     | 一条连接上对某类事件的持续接收，归物理连接所有，断开即释放。                                   |
| 幂等键   | 调用方为一次创建或发送提供的重试键。相同键加相同内容返回原结果，相同键加不同内容冲突。         |
| 回执     | 与一次写操作在同一事务中持久化的结果记录，使重试（包括重启后的重试）得到相同答案。             |
| 线路投影 | 一条持久记录发给客户端时的形状，通常补上运行期事实并去掉不该外泄的内容。                       |
| Paseo    | 客户端和若干协议形状的上游来源。源码中保留了它的命名和文件格式，例如把运行实例叫 Agent。       |

## 一词多义

下面这些词在不同位置指不同的东西，读代码时要看所在的 crate：

- **Session、会话**：文档里的 Session 专指 `AgentSession`。源码中同名的还有一条客户端连接（`model::session`）、
  Host 的运行租约（`host_link::Session`）和 Hub 会话，文档分别称它们为连接、租约和 Hub 会话。
  完整列表见 [Agent](agent.md#容易混淆的名称)。
- **目录（Catalog）**：Provider 目录（运行时发现的 Provider、模型与模式），或 Bot 的配置目录
  （`domain::bot::Catalog`）；“Agent 目录”指 Agent 的登记表。
- **Turn**：Provider 的一个前台轮次，或 Bot 的一条已接纳输入（`domain::bot::Turn`）。后者可能对应前者，
  但有自己的状态和投递回执。
- **Run**：Schedule 的一次触发。它通常引起某个 Agent 的一个轮次，但两者分别记录。
- **lane**：运行时里每个 Agent 的串行执行通道，或 Hub 链路的 `main`／`bulk`，或本机单连接模式下的出站队列。
- **hostId**：中心分配的 Host 标识，或某些接口里填的 `server_id`，见 [Host](host.md#三个标识)。
