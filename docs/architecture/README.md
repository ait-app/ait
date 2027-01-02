# 当前 Ait 架构

本页描述当前组件关系；决策背景和历史取舍见 [ADR 索引](../decisions/README.md)。
各能力当前生效的约束及其 ADR 见现行规格：[Provider](provider.md)、[Workspace](workspace.md)、
[Bot](bot.md)、[连接与传输](connection.md)，单个 Provider 的规格在 [`providers/`](providers/README.md)。ADR 被接受后，结论并入对应规格。
Host、Project、Workspace、Agent、Bot 等概念对应哪些类型、存在哪里，见[关键概念](#关键概念)；名词释义见[术语](glossary.md)。
Rust 服务入口是 `bins/daemon`，Cargo package 和可执行文件均为 `daemon`；桌面安装包与独立发布归档将它命名为 `aitd`。
Electron 位于 `apps/desktop`，`apps/mobile` 提供桌面、Web 和移动端共享界面；SDK 与协议在 `packages/`。

每个 Workspace 有一份记事本：daemon 数据目录下的一个 Markdown 文件，由 `metadata` 的 `workspace.notepad.*` 方法与 `persistence` 的文件存储管理。
人在客户端的记事本 tab 中用文件编辑器打开它，Agent 经 MCP 的 `notepad_read` 与 `notepad_write` 读写同一个文件
（[ADR-296](../decisions/workspace/adr-296-workspace-notepad.md)、[ADR-297](../decisions/workspace/adr-297-notepad-file-in-data-directory.md)）。

Host 按请求测量各 Workspace 目录的磁盘占用：`metadata` 的 `workspace.storage.*` 方法在后台线程遍历目录，结果只留在内存里，
客户端在主机设置的“存储”分区轮询并从列表归档 Workspace。见[存储占用](workspace.md#存储占用)与
[ADR-1195](../decisions/workspace/adr-1195-workspace-storage-usage.md)。

工作区的桌面操作由 Agent 所在主机的 Provider 通过 stdio MCP 驱动，客户端展示已选目标主机。见[工作区桌面操作](provider.md#工作区桌面操作)。

## 关键概念

下表每个概念有一页，说明它是什么、由谁持有、存在哪里、经过哪几层投影到达客户端，以及读代码时容易混淆的同名类型。
这些页面只写标识、层次、按用途分组的关键字段和不变量；完整字段、默认值与序列化细节以所链接的源码为准。
Workspace、Provider 与 Bot 的结构写在各自规格的“结构”一节。

[分享](share.md)的授权由 Host 上的 [Cedar 策略](../../crates/authz/src/guest.cedar)统一判定，握手和请求共用组件的方法声明。Host 按分享保存角色或自定义权限，全局规则只能收紧自定义权限。中心负责路由、受众和设备验证，单会话写入还需要 [MCP 凭据检查](mcp.md#单会话共享写入)。方法声明与资源约束见 [ADR-1048](../decisions/daemon/adr-1048-share-permissions.md)。

表里有两类概念。一类是有持久记录的东西（Project、Workspace、Agent、Bot、Schedule、分享）；
另一类没有自己的记录，是进程内的状态或跨组件的约定（Client、Session、终端、轮次、attention、目录同步、MCP 接口）。
后一类最容易被当成“某张表里的一行”去找，所以表中写明了“无”。

| 概念                                 | 一句话定义                                                      | 持久位置（daemon 数据目录下）                 |
| ------------------------------------ | --------------------------------------------------------------- | --------------------------------------------- |
| [Host](host.md)                      | 一台运行 daemon 的机器，即一个数据目录；全部业务数据的所有者    | `server-id` 与整个数据目录                    |
| [Client](client.md)                  | 连到 Host 的一方；Host 一侧只有连接，没有客户端记录             | 无                                            |
| [Hub](hub.md)                        | 账号中心提供的在线通道；Client 与 Host 各自连到中心，由中心转发 | 无（票据与链路状态只在内存）                  |
| [分享](share.md)                     | 将单个 Agent、Workspace、Project 或整台 Host 分享给其他账号     | `hub/shares.json`，分享身份在中心             |
| [目录同步](directory.md)             | 客户端的 Project、Workspace、Agent 副本跟上 Host 的差量办法     | 无（序号只在 daemon 进程内）                  |
| [Project](project.md)                | 主机上登记的一个根目录，Workspace 的分组与共享配置的载体        | `projects/projects.json`                      |
| [Workspace](workspace.md#结构)       | Project 之下的一个具体工作目录（checkout、worktree 或普通目录） | `projects/workspaces.json`                    |
| [终端](terminal.md)                  | daemon 在一个 Workspace 里托管的 PTY 进程及其屏幕               | 无（在终端宿主进程内存里）                    |
| [Provider](provider.md#结构)         | 可由 adapter 接入的进程内或外部编码工具                         | 通用设置在 `config.json`，连接由 adapter 保存 |
| [Agent](agent.md)                    | 某个 Provider 在某个目录中的一次可恢复的运行实例及其对话        | `agents/agents.json`                          |
| [Session](agent.md#agent-与-session) | 一个 Agent 当前持有的活动原生会话，即 `AgentSession`            | 无（只在 daemon 进程内）                      |
| [轮次与输入](turn.md)                | 一段前台执行、发给 Agent 的一条提示词，以及执行中途的权限请求   | 改动摘要和收据在 `agents/timeline.sqlite3`    |
| [Timeline](timeline.md)              | 一个 Agent 的对话在 Ait 一侧的持久展示记录与输入收据            | `agents/timeline.sqlite3`                     |
| [attention 与通知](attention.md)     | Agent 或终端“需要人看一眼”的标记，以及由它引出的通知            | Agent 记录；推送令牌在 `push-tokens.json`     |
| [模型预设](model-preset.md)          | 某个 Provider 之下一组命名的模型、思考等级与角色选择            | daemon 配置，或 Provider 的原生库             |
| [用量](usage.md)                     | Agent 的上下文占用、账号的套餐额度、Host 的历史消耗三种读数     | Agent 记录；账本在 `agents/usage.sqlite3`     |
| [MCP 接口](mcp.md)                   | daemon 向 Agent 里的模型开放的工具，以及调用方的三种身份        | 无（凭据只在内存）                            |
| [Bot](bot.md#结构)                   | 挂在一个 Workspace 上的常驻助手及其 Channel、对话、工单         | `workspace-bots/`                             |
| [Schedule](schedule.md)              | 属于一个 Workspace 的定时任务及其运行历史                       | `schedules/schedules.json`                    |

其余名词的一句话定义和一词多义的情况见[术语](glossary.md)。

### 关系

```text
Client ──直连，或经 Hub──> Host（一个 daemon 数据目录）
  │                ├── Project ──1:N──> Workspace
  │                │                       ├──1:N──> Agent ──1:1──> Timeline
  │                │                       │            ├──0..1──> Session ──> 原生会话
  │                │                       │            │             └── 0..1 轮次 <── 输入队列
  │                │                       │            └──父子──> Agent
  │                │                       ├──1:N──> 终端
  │                │                       ├──0..1──> Bot ──> 隐藏 Agent、工单 ──> Agent
  │                │                       └──1:N──> Schedule ──每次触发──> Agent
  │                ├── Provider（adapter）──> 模型预设（由 Agent 按身份引用）
  │                └── 分享 ──> 单个 Agent、Workspace、Project 或整台 Host
  └── 本地副本 <──目录同步── Project、Workspace、Agent 的目录

Agent 里的模型 ──MCP 接口──> Host
Agent、终端 ──attention──> Workspace 活动状态、通知、Bot
```

- 所有标识都只在一台 Host 内有意义，客户端引用任何记录时都要带上 Host 的 `serverId`。
- Client 可以直连 Host，也可以经 [Hub](hub.md) 在线连接。两种方式到达 daemon 后走同一套准入与分发，
  下面这些记录不区分连接是怎么来的。
- Workspace 通过 `projectId` 属于且只属于一个 Project；多个 Workspace 可以共享同一个 Project。
  super workspace 属于每台 Host 上的一个合成 Project，它的每个成员另外引用一个真实的 Project
  （[Workspace](workspace.md#结构)）。
- Agent 通过可空的 `workspaceId` 归属 Workspace，另外自带 `cwd`。目录相同不代表归属相同：
  Workspace 的活动状态只按 `workspaceId` 汇总。
- Agent 之间有父子关系：一类是经编排接口创建的受管子 Agent，一类是从原生 Provider 观测到的只读子 Agent。
- Bot 和 Schedule 都不是 Agent，它们是独立的记录，通过引用 Agent 来完成执行。
- [终端](terminal.md)与 Agent 并列，都归属 Workspace，但终端没有持久记录；PTY 由独立的终端宿主进程持有，跨 daemon 重启存活。
- Agent 保存的是 [Provider](provider.md#结构) 的标识。Provider 本身没有记录，只有 adapter、发现到的目录和一段配置。
- 模型经 [MCP 接口](mcp.md)调用 Host 时不是 Client：没有连接和订阅，身份由注入会话的凭据决定。
- 经[分享](share.md)连进来的访客是一种受限的 Client，走同一套协议，每个请求受分享范围约束。
- Agent 直接保存 Provider 名称和一份会话配置，没有独立的“执行配置”记录可供引用。
  它按身份引用的只有[模型预设](model-preset.md)。
  Host 重启后，即使 Session 尚未恢复，Provider 的 adapter 也可以依据持久句柄拒绝与原生会话冲突的配置
  （[ADR-1260](../decisions/providers/adr-1260-saved-session-config-validation.md)）。
- 执行分三层：Agent 是持久的身份和记录，Session 是它存活时持有的活动原生会话（`AgentSession`），
  原生会话是 Provider 一侧可恢复的持久会话。客户端、Bot 和 Schedule 都按 Agent 寻址，只有运行时创建 Session，
  见 [Agent 与 Session](agent.md#agent-与-session)。
- Agent 这个名字沿用自 Paseo，源码、线路协议和界面都这样称呼运行实例。Session 专指 `AgentSession`；
  源码中其他名字带 Session 的类型（客户端连接、Host 的运行租约、Hub 会话等）见 [Agent](agent.md#容易混淆的名称)。

## Rust 能力边界

支持按需分页的 Provider 可以独立恢复已登记的原生会话。运行时按客户端需要读取展示窗口，
把更早的记录与续读游标一起写入 Timeline，输入和实时事件无需等待历史回放
（[ADR-1062](../decisions/providers/adr-1062-codex-on-demand-history.md)，[Provider 规格](provider.md#时间线与历史投影)）。

原生 Goal 由 adapter 持有，通过已有运行时快照和带外命令接入共享 composer 胶囊与卡片；
可用操作由原生能力声明，客户端不按 Provider 名称分支
（[ADR-303](../decisions/providers/adr-303-native-goal-composer-track.md)）。
Provider 预测的下一条提示词由 adapter 上报、运行时保存在 Agent 记录的运行时事实中并在下一轮开始时清除，
客户端在空输入框中以占位文字展示；是否向原生程序索取由运行时在会话启动时决定
（[ADR-327](../decisions/providers/adr-327-provider-prompt-suggestions.md)，[Provider 规格](provider.md#后续提示词建议)）。
主机系统提示（daemon 配置 `appendSystemPrompt`）由运行时在会话启动时接在 Agent 自己的系统提示之后，
只进入本次启动的配置，不写入 Agent 记录；只有声明 `supports_system_prompt` 的 adapter 的会话才追加
（[ADR-1055](../decisions/providers/adr-1055-host-system-prompt.md)，[Provider 规格](provider.md#主机系统提示)）。

| Crate                       | 职责                                            | 生产代码的内部依赖                                                                                                                                                                                                   |
| --------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`                    | 业务值、记录、不变量与纯投影                    | 无                                                                                                                                                                                                                   |
| `model`                     | 协作端口、协议、请求资源与共享协调              | `domain`                                                                                                                                                                                                             |
| `persistence`               | 原子文件、Registry、具体文件持久化适配器        | `model`、`domain`                                                                                                                                                                                                    |
| `metadata`                  | 基础连接、Project/Workspace、配置与生命周期     | `domain`、`model`                                                                                                                                                                                                    |
| `filesystem`                | 文件、Git、Forge、worktree/clone 本地适配器     | `domain`、`model`                                                                                                                                                                                                    |
| `provider-core`             | 适配器实现、运行时驱动的 Provider 端口与协议值  | `domain`、`model`                                                                                                                                                                                                    |
| `provider-native`           | 原生适配器共享的进程、沙箱、ACP 与媒体工具      | `provider-core`、`domain`                                                                                                                                                                                            |
| `provider`                  | Agent 运行时、执行、历史、摘要、技能与 MCP 注入 | `provider-core`、`domain`、`model`                                                                                                                                                                                   |
| `provider-ait`              | AIT Agent 进程内运行时、文件工具与命令审批      | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-antigravity`      | Antigravity 官方 AGY CLI 适配器                 | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-claude`           | Claude Code 原生 CLI 适配器                     | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-codex`            | Codex app-server 原生适配器                     | `provider-core`、`provider-native`、`domain`、`model`                                                                                                                                                                |
| `provider-codex-cloud`      | Codex Cloud 非交互 CLI 适配器                   | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-deepseek-harness` | DeepSeek Harness 原生 Web Host 与 ACP 适配器    | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-minimax`          | MiniMax Code 官方 ACP 适配器                    | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-omp`              | Oh My Pi 原生 RPC 适配器                        | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-opencode`         | OpenCode 2.x 官方 ACP 适配器                    | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-pi`               | Pi 原生 JSONL RPC 适配器                        | `provider-core`、`provider-native`、`domain`                                                                                                                                                                         |
| `provider-builtin`          | 内置 adapter 列表、可执行文件默认值与覆盖变量   | `provider`、`provider-ait`、`provider-antigravity`、`provider-claude`、`provider-codex`、`provider-codex-cloud`、`provider-deepseek-harness`、`provider-minimax`、`provider-omp`、`provider-opencode`、`provider-pi` |
| `terminal`                  | PTY、快照、活动与订阅                           | `domain`、`model`                                                                                                                                                                                                    |
| `voice`                     | 语音、听写、离线推理与媒体连接                  | `model`                                                                                                                                                                                                              |
| `bot`                       | Workspace Bot、Channel、隐藏 Agent 与消息协调   | `domain`、`model`、`provider`、`provider-core`                                                                                                                                                                       |
| `schedule`                  | 定时任务服务与协议                              | `domain`、`model`                                                                                                                                                                                                    |
| `browser`                   | 浏览器自动化与 TCP 隧道                         | `model`                                                                                                                                                                                                              |
| `relay`                     | Hub serve、peer 会话、下载 Relay、控制与传输    | `model`                                                                                                                                                                                                              |
| `host-link`                 | 机器授权、节点租约与发布协调                    | 无，通过 ports 调用适配器                                                                                                                                                                                            |
| `api`                       | HTTP/WebSocket、鉴权、分发与跨能力协调          | `domain`、`model`、`host-link` 及上述功能 crate；`persistence`、`provider-builtin` 仅测试使用                                                                                                                        |
| `daemon`                    | CLI/配置、进程锁、身份、服务组装与停机          | `api`、`domain`、`model`、`persistence`、`provider-builtin` 及功能 crate                                                                                                                                             |

适配器实现所属能力的 port，应用服务协调领域行为。功能 crate 的持久化由 daemon 注入；
相关测试可以使用 `persistence`。`bot → provider` 是明确允许的单向协作边，Provider 不反向依赖 Bot。
`provider-core` 只依赖 `domain` 与 `model`，`provider`、`provider-native`、`provider-ait`、`provider-antigravity`、`provider-claude`、`provider-codex`、`provider-codex-cloud`、`provider-deepseek-harness`、`provider-minimax`、`provider-omp`、`provider-opencode`、`provider-pi` 与 `bot` 直接从它导入端口与协议值，
不经 `provider` 转发（[ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
所有 `provider*` crate 的目录都在 `crates/provider/` 下，包名等于 `crates/` 之下的路径以连字符连接
（`crates/provider/codex` 即 `provider-codex`），唯一的例外是运行时 `provider`，目录为 `crates/provider/runtime`；其余 crate 的目录与包名一致（[ADR-273](../decisions/providers/adr-273-provider-crate-directory.md)）。
`provider-native` 只依赖 `provider-core` 与 `domain`，供 adapter 共享，`provider` 不依赖它。
进程内的 [AIT Agent](providers/README.md#ait-agent) 在 Unix 上复用它管理命令的进程组
（[ADR-1040](../decisions/providers/adr-1040-embedded-ait-agent.md)）。适配器每轮固定文件与命令审批策略，
默认逐次审批，规划模式只读。只有显式选择 YOLO 才能免确认运行主机命令，新会话不继承这项授权
（[ADR-1086](../decisions/providers/adr-1086-ait-agent-tool-modes.md)）。
`provider-ait`、`provider-antigravity`、`provider-claude`、`provider-codex`、`provider-codex-cloud`、`provider-deepseek-harness`、`provider-minimax`、`provider-omp`、`provider-opencode`、`provider-pi` 与 `provider` 之间没有生产依赖；`provider-builtin` 是唯一注册内置 adapter 的 crate，
daemon 经它注册全部内置 adapter，不直接依赖任何 adapter crate。运行时不按 provider id 分支：诊断来源、Catalog 标签与默认模式、
重启继续、子会话发现与导入模式都由 adapter 在 `AgentClient` 上按行为声明，`provider-builtin` 的守卫测试拒绝运行时生产代码引用内置 id
（[ADR-299](../decisions/providers/adr-299-runtime-reads-adapter-capabilities.md)）。`provider-antigravity`、`provider-claude`、`provider-codex`、`provider-codex-cloud`、`provider-deepseek-harness`、`provider-minimax`、`provider-omp`、`provider-opencode`、`provider-pi` 与 `provider-builtin` 仅以 dev 边启用
`provider` 的 `test-support` feature；反向只有 `provider` 以 dev 边启用 `provider-codex` 的 `test-support`，供运行时执行测试驱动 Codex 假程序。`provider-codex` 与 `provider-antigravity` 以 dev 边启用 `provider-native` 的 `test-support`，回放从真实 CLI 录下的 stdio 帧（[ADR-298](../decisions/providers/adr-298-provider-stdio-replay-transcripts.md)）。`api` 自身的集成测试与 `daemon` 以 dev 边启用 `api` 的 `test-support`，取得 `api::testing` 的完整离线服务；`api` 只在该 feature 下依赖 `persistence`（[ADR-1175](../decisions/daemon/adr-1175-complete-services-and-offline-test-services.md)）。非 dev 边启用会被依赖守卫拒绝。
Antigravity 的主会话由其 adapter 统一通过官方 ACP 运行，支持 ACP 的旧版仍可使用；缺失能力在对应操作提示升级，
1.5.15 修复后台任务和取消收尾，1.5.16 修复子代理审批转发；修复版本不是整项 Provider 的准入门槛。
旧 handle 按原 conversation 直接经 ACP 恢复，摘要与额度查询保持既有辅助命令边界（[ADR-312](../decisions/providers/adr-312-antigravity-acp-migration.md)）。
Antigravity 的交互审批通过现有 Provider 权限端口交给客户端，原样保留 AGY 的选项与授权范围，
由单一 ACP worker 回传用户选择；未决请求随取消、关闭、故障或轮次结束撤回
（[ADR-325](../decisions/providers/adr-325-antigravity-interactive-permissions.md)）。
原生子代理与 Orchestrator 观测由同一 owned AGY 进程的本地 harness 补足；runtime 仅按 adapter 声明
允许验证完整后代链后通过原 owner 控制，子项不取得 writer。委托额度查询按账号身份和共享池缓存，
未知模型映射与缺失总量不能推成健康（[ADR-331](../decisions/providers/adr-331-agy-owned-harness-observation.md)）。
`domain` 不含 Tokio、传输或存储实现；`model` 含异步请求资源，不属于纯领域层。
RPC envelope 的 JSON 编解码由 `model::rpc` 统一提供；metadata 与 filesystem 继续在各自
边界内定义错误码，并把错误值交给共享编码器。
依赖守卫见 [`dependencies.rs`](../../bins/daemon/tests/dependencies.rs)，具体依赖以各 Cargo.toml 为准。

每个功能 crate 对外提供完整 `Service`，API 按 crate 安装，组件声明方法和消息方向。
`implemented_methods()` 提供能力清单；metadata 声明基础连接方法。
请求进入系统时把方法名拆成 `model::methods::Method`，与不带生命周期参数、持有 `Arc<Runtime>`
和 `Outbound` 句柄的 `Context` 并列传递；
按命名空间路由到唯一所属组件，组件内再按后续段逐级消费，业务执行表也逐段匹配；
宿主进程内调用 Agent 执行时直接传 provider 的公开 `Operation`。
见 [ADR-1135](../decisions/daemon/adr-1135-segmented-method-routing.md)、
[ADR-1144](../decisions/daemon/adr-1144-segmented-service-tables.md)、
[ADR-1162](../decisions/daemon/adr-1162-segmented-events-and-closed-operations.md)、
[ADR-1244](../decisions/providers/adr-1244-typed-in-process-agent-operations.md)、
[ADR-1154](../decisions/daemon/adr-1154-owned-context-resources.md)、
[ADR-100](../decisions/daemon/adr-100-crate-level-service-installation.md)。

## 共享数据与持久化

- 业务记录和纯算法归 `domain`；Workspace、会话、创建回执、目录同步、摘要和存储端口归 `model`。
  连接 envelope、协议版本、错误码和预算归 `model::server`，方法元数据归 `model::methods`。
- `persistence` 实现 Registry、配置、push token、Agent runtime、Bot 和 schedule 的文件存储，以及创建回执的 SQLite 存储。
  功能服务负责流程，daemon 注入具体适配器；共享契约不执行文件 I/O。
- `agents/agents.json` 只接受含 `agents` 数组的文档，读取时保留原标签。`AgentsStatus` 缓存整份文档。
  结构性变更立即写入，用量、runtime 信息与输入
  时间戳经 `update_status` 延迟，每分钟或关闭时写出；未正常关闭的文件按 `lastChangedAt` 由
  daemon 启动时从 Timeline 补齐输入时间戳（[ADR-288](../decisions/daemon/adr-288-deferred-agent-status-writes.md)）。
- Provider 模型预设由 `provider-core` 定义端口、`provider` 按 `AgentClient::preset_backend` 分派：
  OMP 的原生库由 adapter 管理，其余 Provider 的 Ait 预设存于 daemon 配置。设置页与模型卡片共享同一查询，
  均在模型目录上方展示预设；应用时一次替换默认模型、思考等级及整套角色与备选模型链
  （[ADR-279](../decisions/providers/adr-279-provider-model-presets.md)，已由
  [ADR-286](../decisions/providers/adr-286-provider-preset-fallbacks-and-picker-priority.md) 修订）。
- `metadata` 拥有 Project/Workspace 登记、setup、worktree/recovery/GitHub provisioning RPC；
  本地 Git、Forge 与目录操作由 `filesystem` 通过 model 端口提供。
  同一 Host 上，Workspace 目录摘要、当前 PR 查询和 checkout 推送共享
  `WorkspaceRuntime` 中的完整 PR 观测
  （[ADR-1129](../decisions/workspace/adr-1129-shared-checkout-pr-status.md)）。
  GitHub 评审面板按需读取讨论、检查详情和已提交的文件。面板按 PR 身份与提交版本隔离这些数据，
  自动跟进与面板按 PR 地址共享 gh 事件流。事件触发[工作区观测](workspace.md)复查，轮询补齐遗漏。
  工作区注册表保存关联工作项、跟进设置和归档期限。
  注册表按 PR 单独保存已接受的自动修复提交。合并后的定时归档与手动归档共用 API 的资源清理流程。
  GitHub 读写共用宿主的 gh 登录。daemon 通过 `filesystem::forge::github_http::GithubHttp` 注入共享连接池。
  `filesystem` 用 octocrab 读取 github.com 的评审数据，按账号短暂保管令牌并核验请求目标。
  企业版、身份不明或直连不可用时由 gh 读取。PR 写操作由 gh 重新核对目标并执行。
  GitHub 时间线的只读事件和可回复讨论分开传输。
  GitHub 提交页按版本和分页游标隔离缓存。
  仓库候选项通过同一 GitHub 读取边界按需分页。
  从 PR 创建工作区时，Git 适配器负责分支跟踪和已提交的 setup 比较，目录服务负责首次派发时的活动状态。
  同一份 GitHub 评审摘要为任务和工作区提供作者及分支信息。
  可见的 GitHub 页面使用限定时长的 CLI 监听和前台轮询刷新。
  GitHub 短期版本凭据只允许复用不可变文件读取。
  GitHub 只读快照保存在宿主私有目录，按登录账号、仓库和版本隔离。写入必须核对最新版本。
  所有者首次核验账号时可一并取回有大小限制的首页快照，访客继续逐项检查权限。
  任务页与工作区在同一合并框确认方式和提交信息，宿主按编号、URL 和头提交拒绝过期写入。
  任务总览的 GitHub 标签与工作区共用评审面板。前者按仓库 PR 编号读取，后者由当前分支定位
  （[ADR-1192](../decisions/workspace/adr-1192-github-review.md)）。
  工作区提交合并、关闭等操作时，`filesystem` 在执行前重新解析分支关联的变更请求，核对其身份和状态
  （[ADR-1089](../decisions/workspace/adr-1089-pull-request-actions.md)）。
- `filesystem` 通过 `model` 的工作树观察接口提供轮次前后的净改动，`provider` 将其保存在 Timeline
  （[ADR-1092](../decisions/providers/adr-1092-turn-changes.md)）。LayerFS 工作树的两端是检查点；回滚和分叉由 `api` 组合：
  `provider` 暂停 Agent，`metadata` 校验并登记，`filesystem` 替换或复制文件
  （[ADR-1278](../decisions/workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md)）。
- `provider` 拥有原生历史适配、Timeline SQLite 展示索引和 preset catalog；沙箱 Workspace 的写入
  confinement 由 agent manager 解析，`provider_native::sandbox` 负责生成平台命令（Linux bubblewrap 见 [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)，macOS Seatbelt 见 [ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)，只读 Workspace 见 [ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）；
  原生 Provider 的认证、工具和会话仍由各原生程序持有，不能合并为一个通用数据库入口。

依赖与数据归属见 [ADR-102](../decisions/providers/adr-102-provider-metadata-independence.md)、
[ADR-111](../decisions/daemon/adr-111-domain-values-and-server-protocol.md)、
[ADR-112](../decisions/daemon/adr-112-persistence-crate.md)、
[ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)。
metadata 和 filesystem 内部按能力组组织，组间只引用 ports/protocol；各自的 module boundary 测试约束这一点。

## Provider 与工作区生命周期

`provider-builtin` 从空容器 `provider::Providers::empty` 开始，通过 `Providers::with` 组装[内置 adapter](provider.md#边界与装配)。
daemon 传入主机配置的读取函数，DeepSeek Harness 在启动时读取用户设置的命令，前台会话与辅助生成共享此配置
（[ADR-249](../decisions/providers/adr-249-omp-adapter-crate.md)、
[ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。可用性、模型和原生版本支持由运行时发现；操作说明见[文档索引](../README.md#agent-与工作区)。
OMP 的 Vibe coordinator 与会话私有 Ait MCP 桥在 adapter 内执行，共享子 Agent 投影；
归属已确认的配置命令经 runtime 的统一 configure/收据路径持久化
（[ADR-308](../decisions/providers/adr-308-omp-host-orchestration.md)）。
OMP 会话按当前原生命令来源和别名裁决内置入口与扩展，目录不明确时拒绝危险操作；
见 [ADR-302](../decisions/providers/adr-302-omp-command-ownership.md)。
每个稳定 Agent 身份的异步任务独占原生 session，不同身份独立执行；发现、已提交读取、完成等待
使用独立路径，阻塞存储操作离开专用 Tokio reactor。全局预算限制接纳和原生资源数量。
见 [ADR-091](../decisions/providers/adr-091-independent-session-execution.md)、
[ADR-205](../decisions/providers/adr-205-provider-execution-contracts.md)。

Agent registry 通过 `snapshot()` 与 `get_shared()` 提供已提交的不可变读视图；目录、
Workspace attention、生命周期检查和 Hub 摘要复用记录，写入成功后失效缓存。
旧视图保持有效，权限写入仍核对最新记录，见
[ADR-210](../decisions/providers/adr-210-committed-runtime-read-snapshots.md)。
原生子 Agent 仍以只读身份登记；支持控制的父会话可以在核验关系后通过自己的 writer
引导或停止子项，见 [ADR-300](../decisions/providers/adr-300-parent-owned-subagent-controls.md)。
会话导出同样是独立只读操作：完整读取已保存 Timeline，按类型渲染 Markdown/HTML，再通过类型化
Completion 把匿名 artifact 交给 API/Files 既有一次性下载管线，不调用原生导出或另建 token 系统。
新增 RPC/SDK、内部文件所有权、浏览器下载 CORS 与平台完成语义见
[ADR-239](../decisions/providers/adr-239-persisted-timeline-export-downloads.md)。

Provider 拥有摘要生成、主机级技能安装与原生会话 MCP 注入。daemon 注入配置、资源和端点；
API 的 `/mcp/agents` 适配到已有 Rust RPC，不另建业务服务或存储。工具名为 `<域>[_<子对象>]_<动作>`，只接受目录中公开的名字和参数
（[ADR-295](../decisions/daemon/adr-295-mcp-tool-naming-and-aliases.md)）。
经 MCP 创建、提示或等待另一个 Agent 的本机 Agent 登记在目标的 `ait.agent.waiters` 标签上；目标结束、失败、被停止、被归档或等待审批时，
daemon 的通知组件（`bins/daemon/src/host/agent_notices`）在等待者空闲时送入一条 `agent_notice` 输入，不打断进行中的一轮。
`crates/api` 经 `model::agent_wait::WaitObserver` 端口报告调用者已读到的结果，依赖方向不变。见
[Provider 规格](provider.md#等待者与通知)与 [ADR-338](../decisions/daemon/adr-338-agent-wait-notifications.md)。

账号用量的上游限流由 adapter 投影安全错误和重试时间，`provider` 按已验证账号在内存中遵守
等待期限，手动强刷也不能提前轮询；同账号成功快照继续保留
（[ADR-285](../decisions/providers/adr-285-account-usage-retry-delay.md)）。
Host 用量快照只在其 Provider 有活动或额度窗口重置后刷新，查询次数不随读取方的读取频率增长
（[ADR-310](../decisions/providers/adr-310-activity-driven-account-usage.md)）。

[聊天统计](usage.md#聊天统计)按 Agent 的读取权限查看当前活动 Session 的用量，
在 Session 结束时清空。生成速度使用请求内的计时样本
（[ADR-1171](../decisions/providers/adr-1171-agent-chat-statistics.md)）。

订阅额度耗尽时，[Provider 运行时](provider.md#错误与失败展示)记录这一次中断。用户确认后由
[Workspace 定时任务](workspace.md#定时任务归属)安排原 Agent 的一次接力。只有该中断仍有效且 Agent 空闲时才接收输入。
调度器自动删除已失效或已结算的接力预约，原会话保留接力消息
（[ADR-1034](../decisions/workspace/adr-1034-quota-resume.md)）。

BTW 侧会话的共享端口和 DTO 归 `provider-core`，辅助执行归 adapter，冻结显示上下文、
持久话题、收据与恢复归 `provider`。客户端浮窗调用同一协议，展开时将话题交给新会话草稿，
不复用或切换原主 writer，见 [ADR-278](../decisions/providers/adr-278-shared-btw-sessions.md)。
Provider 运行时行为测试归 `crates/provider/runtime`（执行与管理器测试驱动 `provider-codex` 的 Codex 假程序），共享工具的归 `crates/provider/native`，Antigravity 的归 `crates/provider/antigravity`，Claude Code 的归 `crates/provider/claude`，Codex 的归 `crates/provider/codex`，DeepSeek Harness 的归 `crates/provider/deepseek-harness`，MiniMax Code 的归 `crates/provider/minimax`，OMP 的归 `crates/provider/omp`，OpenCode 的归 `crates/provider/opencode`，Pi 的归 `crates/provider/pi`，
需要多个真实 adapter 的装配测试归 `crates/provider/builtin`；daemon 测试覆盖宿主、
传输和跨能力组合，见 [ADR-179](../decisions/providers/adr-179-provider-owned-tests.md)、
[ADR-249](../decisions/providers/adr-249-omp-adapter-crate.md)、
[ADR-270](../decisions/providers/adr-270-provider-crate-family.md)。

Pi 模型与推理偏好沿用配置持久化及下一条 prompt 前应用的流程；请求偏好与原生有效状态分别保存，
准入拒绝或 busy 时也在关闭 writer 前保存已知运行事实，见
[ADR-211](../decisions/providers/adr-211-pi-next-turn-reasoning-controls.md)。
模型预设与普通模型使用互斥的持久选择身份；切换普通模型时恢复原有独立设置，
预设的后续修改在新回合使用，见 [ADR-301](../decisions/providers/adr-301-preset-selection-identity.md)。

Pi 扩展 `notify` 由 provider 投影为持久化的会话通知；通知队列独立限额并让位于必要输出，
见 [ADR-220](../decisions/providers/adr-220-pi-extension-notifications.md)。

新定时任务保存固定 Workspace 身份，执行时校验归属，在该 Workspace 内选择或创建 Agent。
新建 Agent 的收尾不归档 Workspace；旧未绑定任务保留兼容分支，见[任务手册](../operations/schedules.md)。
Bot 持有独占 Channel 与隐藏 Provider session，普通 Agent API 不能接管；Workspace 归档使 Bot 退役（`retired`）并删除其记忆，见 [ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)。
Bot 与子树能启动的 Agent 由工作区所有者逐项授权。新列表默认为空，Host 按完整会话配置检查直接启动和定时任务，
见 [ADR-1088](../decisions/bot/adr-1088-bot-agent-configs.md)。
核心 Bot 方法保留已发布客户端的能力协商；旧单对话重置返回版本不兼容错误，不能扩大为共享上下文重置，见 [ADR-309](../decisions/bot/adr-309-bot-legacy-client-negotiation.md)。
Telegram、飞书、Lark、微信、QQ 和 iMessage 均接纳任意发送者，旧发送者列表仅兼容读取；
群聊仍需开启并遵守平台触发规则，QQ 全量推送也接纳普通群消息。见 [ADR-290](../decisions/bot/adr-290-open-channel-senders.md)。
飞书与国际版 Lark 共用消息传输实现，凭据验证、API、WebSocket 端点和账号独占按区域隔离，见 [ADR-272](../decisions/bot/adr-272-lark-channel.md)。
Telegram、飞书、Lark 与 QQ 的出站回复支持 Markdown 图片，图片由各平台原生接口发送；其他 Channel 当前保持文本投递（[ADR-292](../decisions/bot/adr-292-rich-media-channel-delivery.md)）。
Bot 的输入可以携带图片：Bot 标签页上传，Telegram、飞书、Lark 与 QQ 入站下载；图片路径总是随输入交给 Provider，会话接受图片时才内联内容（[ADR-1194](../decisions/bot/adr-1194-bot-input-pictures.md)）。
执行期间权限请求自动拒绝，重启后不重做结果不明的副作用输入，见[Bot 手册](../operations/bots.md)。
中心托管的 Webhook Channel 使用现有 serve 链路和受限服务会话，daemon 只保存端点；见 [ADR-233](../decisions/bot/adr-233-webhook-channel-center-endpoints.md)。
GitHub App Channel 在 Host 上保存导入的凭据并发现仓库安装（[ADR-322](../decisions/bot/adr-322-github-app-credential-setup.md)），
按最新 head 执行冻结比较（[ADR-323](../decisions/bot/adr-323-latest-github-review.md)），
将各阶段追加到持久的 PR 状态评论。详见
[Bot 规格](bot.md#github-pr-审阅状态)与 [ADR-321](../decisions/bot/adr-321-github-app-review-channel.md)。

Workspace 通知经 `Bots::notify` 进入活跃 Bot 的持久日志与收件箱，合并后在来源对话中唤醒一轮；未配置或暂停的 Bot 不写盘、不调用模型。
daemon 把 Agent／终端 attention（未经焦点过滤的提交后广播）与定时任务运行结果转成通知，来源对话由 `ait.bot.conversation` 标签与 `botConversation` 字段记录，
见 [ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md)。
Bot 交办的工作是工单（Ticket）：作用域 `agent_create` 打开或指派工单并写入 `ait.bot.ticket` 标签，Agent 经 `ticket_report` 汇报，
关于工单 Agent 的通知追加系统汇报；工单只由 Bot 或用户关闭，存储在每个工单一个文件中，见 [ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md)。

## 主机、连接与客户端

daemon 先预绑定 TCP 端口，再以 `instance.lock` 排他持有数据目录；锁覆盖本地令牌初始化、诊断采集和
运行时重启。`server-id` 稳定，`instance_id` 每个运行时变化。
启动配置、身份、故障证据及服务组装归 daemon。SIGINT/SIGTERM 与关闭 RPC 停止接纳、回收所属资源并释放锁。
本地 API token 自动持久化，显式 `AIT_SERVER_TOKEN` 优先；详细路径和恢复方式见[daemon 手册](../operations/daemon.md)。

所有 daemon 通过 `host-link` 自主管理机器授权、节点注册、续租和 Hub serve。
客户端协商 `publication.status/authorize/stop.request` 管理发布。0.4.0 已移除旧 Relay 控制接口。
Desktop/移动客户端批准 device authorization 后把待领取授权交给 daemon；客户端只维护自身 access 节点。
[用户登录续期](../operations/authing-client-login.md#登录保持)由共享客户端管理。中心保管 Authing 续期凭据，
客户端用新的 Ait 令牌更新自身 access 节点的授权期限。
退出客户端账号不撤销 daemon 授权；显式断开清除机器凭据，重启后也不会自动恢复发布。
见 [ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)。

| 通道                   | 当前用途                                                                          |
| ---------------------- | --------------------------------------------------------------------------------- |
| Hub access → Hub serve | 在线业务 RPC、终端、实时语音、浏览器隧道；协商后承载租约、Host 列表、可见性和下载 |
| 直接 TCP / SSH         | 经认证的 daemon 直连，优先单连接                                                  |

`@ait/client` 原生处理 Rust v1 握手、请求关联、订阅归属、消息分块和二进制路由。
业务 API 直接传递对象给 SDK 内部协议模块，仅在物理传输处编码/解析 JSON。
`apps/mobile/src/runtime/daemon-transport` 选择平台连接，不维护独立的协议兼容层。
Electron 的 `rust-daemon.ts` 继续只负责本机进程管理。见
[ADR-211](../decisions/clients/adr-211-sdk-native-daemon-protocol.md)。

远程桌面由同一账号下的两台 Ait Desktop 通过各自的 Hub 账号连接协商，按在线 Desktop 的节点标识选取目标。被控端 Electron 保存本机的无人值守访问设置，管理图形会话的录屏与键鼠权限，并在本机停止共享、锁屏或休眠时结束会话。见[连接规格](connection.md#远程桌面)。

在线业务只使用 Hub，无传统 Relay/Yamux 回退，见
[ADR-204](../decisions/clients/adr-204-hub-only-online-business-transport.md)。
Hub feature 协商与旧版本兼容见
[ADR-218](../decisions/clients/adr-218-hub-feature-negotiation.md)。
在线下载只走 Hub 下载会话，没有 Relay 回退，见
[ADR-326](../decisions/clients/adr-326-hub-only-account-downloads.md)。
中心拆成多个数据面时，客户端经可选 feature `redirect` 为其它数据面的 Host 另建链路，见
[ADR-314](../decisions/clients/adr-314-hub-cross-dp-routing.md)与[连接规格](connection.md#在线连接hub)。
官方服务的账号与 Host 身份跨入口共享。原生客户端持有账号入口偏好，daemon 按本机出口自主选路，见
[ADR-318](../decisions/clients/adr-318-official-service-entry.md)和
[ADR-319](../decisions/daemon/adr-319-daemon-official-entry.md)。
单连接将客户端活动心跳作为可丢弃的周期快照，worker 队列满时仍保留业务连接。
订阅清理拥有独立准入，主机采样独占一个受追踪任务并发布缓存，均不争抢普通业务容量。
SDK 负责按连接代次退避清理、限制订阅恢复并发，并持有审批的待确认状态，禁止未知结果重发。
见 [ADR-313](../decisions/daemon/adr-313-connection-cleanup-and-sampling.md)。
见 [连接与传输规格](connection.md#准入与分发)。
同账号的 daemon 还经 Hub 的 `peer` 会话互相调用部分 MCP 工具，接收方默认不接受（`mcp.acceptPeers`），
见 [ADR-305](../decisions/daemon/adr-305-cross-host-mcp-peer-sessions.md)、[连接规格](connection.md#跨主机-peer-会话)与
[MCP 手册](../operations/mcp.md#跨主机调用)。
Host 通过 `model::hub` 发布事件和目录摘要，`persistence` 保存发布 journal；中心方法由握手协商。
Desktop 内置 daemon 默认启用 Hub 原生通知，独立 daemon 默认直发，可用 `AIT_SERVER_HUB_NOTIFICATIONS` 覆盖。
是否为一次 `finished` attention 发通知由 provider 运行时在轮次结束时决定一次：静音时把该 attention 的时间戳写入
Agent 记录的 `mutedAttention` 并在事件载荷带 `muted: true`，连接的 `shouldNotify`、原生推送内容和 Hub 补发都只读取这一结果，不各自判断。
通知配置和凭据归属见[移动端通知](../operations/mobile-notifications.md)。

macOS/Linux Desktop 管理自己启动或验证接管的 daemon，Windows Desktop 只连接远端。
就绪探测失败保留存活的自有进程供重试；接管探测与新进程就绪共用 30 秒期限，失败时保留交接记录，
主进程每 30 秒重试接管。退出时只交接已输出就绪日志的进程，未就绪进程被停止。
见 [ADR-207](../decisions/clients/adr-207-desktop-daemon-readiness-ownership.md)。
一个桌面主进程管理多个窗口，Workspace 以主机与工作区身份在新窗口直接打开。
窗口导航和当前布局独立，保存时按记录合并；聊天草稿在本地输入未变化时同步，附件由主进程聚合所有窗口引用后回收。
见 [ADR-223](../decisions/clients/adr-223-desktop-workspace-windows.md)。
macOS 状态栏复用最早存活应用窗口的 Host 连接读取套餐额度；最后窗口关闭时隐藏保活，显式退出仍释放应用。
主进程校验展示快照，通过原生桥写入 App Group；WidgetKit 扩展只读快照，不持有凭据。
原生 Swift 仅承担 WidgetKit 展示与系统桥接，业务接口继续由现有客户端和 Rust daemon 提供。见
[ADR-333](../decisions/clients/adr-333-macos-usage-tray.md)。
桌面内置浏览器对本地 Workspace 直接联网，对远端 Workspace 的所有目标经对应 daemon 出站并解析 DNS，
见 [ADR-186](../decisions/clients/adr-186-workspace-browser-egress.md)。
Agent 经本机 MCP 调用桌面工作区标签，daemon 按窗口与标签归属转发，见[连接规格](connection.md#准入与分发)。
浏览器页面由渲染进程的 `<webview>` 承载，与其他 DOM 元素共用层叠顺序，菜单和浮层可以覆盖页面；profile、导航、弹窗、权限、键盘与上下文菜单策略由主进程在 guest attach 时统一安装，见 [ADR-317](../decisions/clients/adr-317-browser-webview-tag.md)。
地址栏把输入解析为网址，不像网址的内容交给本设备的默认搜索引擎；引擎在设置中选择（默认 Bing，可选 Google、百度，或含 `%s` 的自定义网址模板）。
Agent 经 CDP 发出的鼠标移动与按下由主进程转发给执行该命令的窗口，在页面上方绘制为不可交互的指针，不进入页面 DOM 与截图，可在设置中关闭。
浏览器直连先换取一次性 WebSocket 票据；连接所属订阅在关闭时释放。
来自其他机器的直连在握手时协商 `permessage-deflate` 并压缩较大的帧，本机回环不压缩，见[连接规格](connection.md#http-入口与鉴权)；Hub `rpc` 会话的较大 payload 在会话层端到端压缩，中心原样转发，见 [Hub 规格](hub.md#会话负载压缩)。
Hub 会话支持物理链路续传，超出恢复窗口后仍需重新建立会话和订阅。

Provider 模型目录在客户端共享一份按 Host+目录键控的快照缓存：选择器、Profile 编辑、定时任务与
设置入口打开时经同一单飞刷新，对发现时间超过 60 秒的 Provider 触发原生重新发现（年龄按 Host 时间戳
换算到客户端时钟；失败的 Provider 不受年龄限制），正在发现的不追加刷新，显式重试总是刷新；发现失败或
仍在 loading 时保留最近可用候选，刷新请求本身失败时只把没有模型的 Provider 标为错误，未知持久
模型/mode/thinking 值保持原样。连接更换、同 client 的 epoch/generation 变化和
cwd 切换中止旧刷新；generation/revision 单调保护不变
（[ADR-275](../decisions/providers/adr-275-shared-model-catalog-refresh.md)、
[ADR-339](../decisions/providers/adr-339-provider-catalog-without-cold-waits.md)）。

资源分享的范围由 Host 保存。AIT 用当前账号会话签发邀请，接收人的授权由中心保存
（[ADR-316](../decisions/clients/adr-316-ait-share-invitations.md)）。Hub 访客由 daemon 按分享范围准入。workspace/project 限制访问范围，
node 分享允许更广的节点操作，分享和账号授权保留给所有者，Bot 与定时任务仅可读取。
只有 Hub 传入访客身份。daemon 按账号和分享恢复 Agent 与终端的操作权，按账号分别保存 Workspace 和 Project
访客的已读状态，见 [ADR-1042](../decisions/daemon/adr-1042-hub-collaboration.md)。
创建访客 Agent／终端的任务在连接断开后仍完成归属记录与撤销检查；撤销逐页取消 Agent，
终端归属按存活状态清理。共享项目的配置文件和独立分享设置受保护，Forge 查询绑定到 checkout 远端。见
[ADR-208](../decisions/daemon/adr-208-workspace-share-guests.md)、[ADR-315](../decisions/daemon/adr-315-direct-share-recipients.md)。

原生实时语音由 Provider 拥有原生 thread、SDP、上游 WebRTC、音频协议及认证，voice 拥有媒体连接
和 PCM 消费确认，daemon 桥接端口，客户端采集与播放，见
[ADR-191](../decisions/providers/adr-191-codex-native-realtime-voice.md)。

## 兼容名称

源码与产物使用 daemon 名称；`server.*`、`server_info`、`/v1/server/info`、`AIT_SERVER_*` 与已有数据目录
保留协议兼容拼写。旧 CLI、独立 worker 和旧 Project SQLite 架构已退役，不属于当前 workspace。
历史边界应按 ADR 的修订关系阅读；早期移植和已完成方案见[归档](../archive/README.md)。

主机资源监控归 `metadata::daemon`，按需采样并由共享客户端展示（桌面为内容区底部状态栏，紧凑布局在侧栏）；缓存、历史和停刷规则见
[连接规格](connection.md#主机资源监控)与 [ADR-247](../decisions/daemon/adr-247-host-resource-monitor.md)。

Bot 的所有入口共用原生执行上下文，外部会话独立配置接收方式；消息来源与回复路由保留在轮次及工单上。详见 [Bot 规格](bot.md)和 [ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)。
启动时将结果不明的执行留在旧 generation，以新原生上下文继续未执行的输入；关闭时为正在发送的回执提供有限排空窗口，见 [ADR-307](../decisions/bot/adr-307-bot-restart-recovery-and-delivery-drain.md)。
