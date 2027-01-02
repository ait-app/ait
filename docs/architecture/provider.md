# Provider 现行规格

本页列出 `crates/provider` 下的 provider 家族及其在 `model`、`api`、`bins/daemon` 中的对接契约当前生效的规则，
供修改 Provider 代码前核对。每条规则只陈述现状；决策背景、被修订的旧规则和验证记录见所引 ADR。
组件总览见[当前架构](README.md)。

## 工作区桌面操作

Codex 和 Claude Code 在草稿功能查询中报告主机上的 Cua Driver 可用性，旧主机缺省时隐藏入口。普通工作区的草稿可以单独启用该驱动；已创建会话从持久化的 MCP 配置投影目标标记。系统权限和工具执行结果由主机上的驱动报告。见 [ADR-965](../decisions/providers/adr-965-workspace-host-computer-use.md)。

## 结构

Provider 可以是进程内的 AIT Agent，也可以是外部编码程序，如 Codex、Claude Code、OpenCode。Ait 一侧没有“Provider 记录”：
一个 Provider 由三样东西构成，即注册到运行时的 adapter、运行时为它发现并缓存的目录条目，
以及 daemon 配置中以它的标识为键的一段设置。[Agent](agent.md) 只保存 Provider 的标识，认证、工具和原生会话
由 adapter 或外部程序管理。

### 标识

- Provider 标识是一个普通字符串，由 adapter 的 `AgentClient::provider` 给出；注册时拒绝空值、控制字符和重复值。
  Agent 记录的 `provider`、目录条目的 `provider` 和配置键 `providers.<id>` 用的是同一个字符串。
- 标识不等于 crate 名，例如 `provider-minimax` 的标识是 `minimax-code`。内置 adapter 只在
  [`provider_builtin`](../../crates/provider/builtin/src/lib.rs) 中列出。
- Provider 的集合在进程启动时固定为已注册的 adapter。daemon 配置接受并原样保存任意 `providers.<id>` 条目，
  但没有对应 adapter 的条目不会成为 Provider；目录条目的 `source` 目前恒为 `builtin`。

### 层次

| 层           | 类型                                          | 位置                                                                                                   |
| ------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| adapter 端口 | `AgentClient`                                 | [`provider_core::ports::agent_session`](../../crates/provider/core/src/ports/agent_session.rs)         |
| 发现结果     | `Details`                                     | [`provider_core::protocol::provider`](../../crates/provider/core/src/protocol/provider.rs)             |
| 运行时容器   | `Providers`                                   | [`provider::composition`](../../crates/provider/runtime/src/composition.rs)                            |
| 目录缓存     | `Catalog`                                     | [`provider::service::provider_catalog`](../../crates/provider/runtime/src/service/provider_catalog.rs) |
| 配置         | `providers.<id>`，经 `DaemonConfigStore` 读写 | [`model::storage::daemon_config`](../../crates/model/src/storage/daemon_config.rs)                     |
| 线路投影     | `ProviderSnapshotEntry`                       | [`agent-types.ts`](../../packages/protocol/src/agent-types.ts)                                         |
| 客户端       | `useProvidersSnapshot`                        | [`use-providers-snapshot.ts`](../../apps/mobile/src/hooks/use-providers-snapshot.ts)                   |

### adapter

adapter 是把一个 Provider 接入运行时的实现，对外只有一个 `AgentClient`。它上面的调用按用途分四组：

- **身份与可用性**：标识、原生程序当前能否启动，以及不可用时给用户看的诊断。
- **行为声明**：不做 I/O 的方法，回答“这个 adapter 支持什么、遇到某种情况该怎么处理”。运行时只读这些声明，
  不按标识分支；新 adapter 的特殊行为加在这里，而不是加在运行时里。
  保存模型选择或应用模型预设时，adapter 可通过 `accepts_saved_config` 检查持久句柄中的绑定，
  无需先启动原生会话。默认不额外限制选择，活动会话仍通过 `validate_config_update` 校验
  （[ADR-1260](../decisions/providers/adr-1260-saved-session-config-validation.md)）。
- **发现**：返回 `Details`，即模型、模式和功能三个列表。三者在 Rust 一侧都是不解释的 JSON，
  形状由协议包里的 `AgentModelDefinition`、`AgentMode` 和 `AgentFeature` 定义；思考等级是模型定义的一部分。
- **会话与辅助调用**：创建或恢复 [Session](agent.md#agent-与-session)，以及不经过 Session 的原生历史、
  模型预设、账号用量、摘要生成和 BTW。

### Provider 目录

Provider 目录（Catalog）是运行时缓存的发现结果，客户端的模型、模式选择器读的就是它。

- **成功发现的条目落盘。** Host 把每个 scope 下 `ready` 的条目保存在数据目录的 `agents/provider-catalog.json`，
  重启后作为初始条目（列在 `refreshing` 中）直到本次发现完成；失败不覆盖已保存的条目。`generation` 仍是每个进程
  新生成的标识，客户端另按 Host 和目录缓存一份
  （[ADR-343](../decisions/providers/adr-343-persisted-provider-catalog.md)）。
- **按目录作用域缓存。** 同一个 Provider 在不同目录下能用的模型和模式可以不同，所以目录以规范化后的 `cwd` 为键，
  没有 `cwd` 时用 home 目录；作用域数量有上限，超出时淘汰最旧的一个。
- **条目状态是四选一。** `status` 为 `loading`、`ready`、`unavailable`（原生程序不可用，`error` 里是 adapter 的诊断）
  或 `error`（可用性检查或发现失败，adapter 可以用 `discovery_failure` 说明原因）。“正在重新发现”不是一个状态：它记在快照的 `refreshing` 列表里，
  此时条目仍保留上一次的 `status` 和内容。
- **功能不在条目里。** 条目带模型和模式，功能列表单独查询，因为它还取决于具体的会话配置。
- `snapshotHash` 不含各条目的发现时间，内容没变时客户端可以凭它跳过整份快照。

发现的并发、复用和冷启动规则见[执行与会话所有权](#执行与会话所有权)。

### 配置

`providers.<id>` 保存在数据目录的 `config.json` 里，可以在运行中修改。存储层只要求标识非空、值是对象；
其中由 Rust 读取的只有 Ait 保存的[模型预设](model-preset.md#两种存储归属) `modelPresets`，以及挑选摘要生成候选时的
`enabled`。原生程序的路径不在这里：它来自进程环境变量 `AIT_SERVER_*_BIN`，在启动时读取一次。

模型连接由工作区主机通过 `AgentClient::model_connections` 管理
（[ADR-1040](../decisions/providers/adr-1040-embedded-ait-agent.md)）。客户端在 `provider.connection.request` 中传入
`provider` 和 `action`，支持 `list`、`test`、`save`、`refresh` 和 `delete`。只有测试和保存接收密钥。
响应只包含连接 ID、名称、接口地址、模型列表和兼容旧客户端的首个模型 ID。测试成功时返回空列表。未实现端口的 adapter 返回不支持。
保存、刷新或删除后客户端更新该 Provider 的模型目录。通用配置、Agent 记录和目录快照都不承载连接密钥。

### 容易混淆的名称

- **Provider 与 adapter**：Provider 指编码工具，adapter 指接入它的 crate。文档里说“Provider 支持某能力”，
  实际含义是它的 adapter 声明了这项能力。
- **目录（Catalog）**：除 Provider 目录外，源码里还有 Bot 的配置目录（`domain::bot::Catalog`）、
  一个 Session 的斜杠命令目录，以及若干 adapter 私有的同名结构；“Agent 目录”指 Agent 的登记表。
- **Profile**：客户端的 `AgentProfile` 是一组保存下来的启动选择；DeepSeek Harness 的 profile 是它原生的配置档。
  两者都不是 Provider。
- **`AGENT_PROVIDER_DEFINITIONS`**：协议包里的静态清单，只提供标签和模式的外观，不代表这台 Host 上有哪些 Provider。
  Host 上实际有什么以目录为准。

## 原生 Goal

当前目标通过 `runtimeInfo.extra.goal` 的规范快照投影，`null` 确认清除，缺省不承诺支持。
客户端在变更统计旁复用 composer track 胶囊和卡片，展示目标、状态、已知预算及用量，
只提供快照声明的操作；操作不覆盖输入草稿，状态以原生确认为准。
卡片先展示状态、格式化用量和普通字重的目标正文，再展示横向操作栏；长正文独立滚动，
编辑态原地切换，保留可见的取消/保存操作，只读目标不渲染空操作栏。
Codex 支持读取、编辑、暂停、恢复、清除；OMP 复用原生 RPC Goal 控制器提供读取、创建、
暂停、恢复、移除，并在会话私有配置中启用 RPC 自动续跑；当前原生接口不支持编辑已有目标。
OMP 的 Goal RPC 支持以当前进程 `get_state.goal` 的有效结构（含 null）确认，不依赖补全目录列出
`goal`；完整目录没有同名或别名声明时补充宿主入口，扩展占用、来源不明和冲突仍按原生归属裁决。
已有 Goal 在恢复时从原生状态读取，客户端不需要重新提交目标或等待下一次 Goal 更新通知。
创建 Agent 的首条 slash 输入先进入创建收据，在活动命令目录就绪后再决定带外或前台投递，
因此 `/goal` 可以直接作为初始输入；同名扩展仍按其原生归属执行。普通已排队输入的归属变化
仍要求用户重试，不因这条创建路径而改作带外操作。
其他 adapter 提供同一能力后复用卡片，无需客户端白名单
（[ADR-303](../decisions/providers/adr-303-native-goal-composer-track.md)）。

## 模型预设

Composer 的“功能”入口使用与模式选择相同的搜索下拉菜单，收纳当前 Provider 的功能开关和可用操作。
模型角色与备选链只在模型设置中配置，不作为功能菜单条目。菜单复用斜杠命令目录的支持、来源和归属过滤，
操作项先填入输入框并保留草稿，提交时沿用原有路由；打开菜单不执行命令。

- `domain::preset` 定义内容与存储限额，`provider-core::ports::preset` 定义存储能力、来源与错误；
  `AgentClient::preset_backend` 无 I/O 声明存储归属，运行时 `PresetService` 经 daemon 注入的配置端口管理
  Ait 库，adapter 管理原生库，读写不再重复调用 `describe`。
  `provider.presets.describe/list/save/delete.request` 是统一管理入口，SDK 仅在四个方法齐全时暴露
  `server_info.features.providerPresets`，旧 Host 不显示新增功能
  （[ADR-279](../decisions/providers/adr-279-provider-model-presets.md)，已由
  [ADR-286](../decisions/providers/adr-286-provider-preset-fallbacks-and-picker-priority.md) 修订）。
- Ait 库位于 `providers.<id>.modelPresets`，每个 Provider 至多 64 项；名字与思考选项最多
  256 字节，模型路由最多 16 KiB，每项特性至多 128 个且序列化后不超过 64 KiB。除布尔值与角色字符串外，
  `modelFallback.<role>` 接受 `"native"` 或至多 32 项（单项不超过 2048 字节、无控制字符）的有序备选模型选择器数组。
  写入前校验，重复名字拒绝；同一 daemon 的读改写共用串行锁。列表中的 `source`、`editable` 仅是读取投影，不写回预设内容。
- 设置与模型卡片共享按 Host、Provider、cwd 分隔的查询，并发读取 `describe` 与 `list`，写入后失效相关缓存。
  Provider 设置页与模型卡片均在模型列表上方显示模型预设，只要当前 Provider 存有预设且存储未报错即可直接选择，
  多供应商模型统一展示上游供应商与模型名；AgentProfile 继续独立提供启动配置。
- 失效模型或不支持的思考等级在模型卡片中标为不可用并禁止应用；记录仍能在设置中查看、修复或删除，
  不因一条旧记录阻断整个预设库。
- 普通模型与模型预设是互斥选择：宿主持久化预设身份，不按模型值猜测；切回普通模型时
  恢复预设接管前的独立设置。后续回合读取所选预设的当前内容；来源变化或预设缺失时明确
  报错，不静默切换到同名条目。预设控制模型、思考等级、角色及备选链，不改变模式、权限等
  无关配置（[ADR-301](../decisions/providers/adr-301-preset-selection-identity.md)）。
- Claude Code 的角色来自其原生环境变量，不由 adapter 自造词汇：`modelRole.` 前缀下共 8 个开关，
  依次为 `subagent`（`CLAUDE_CODE_SUBAGENT_MODEL`）、`workflow`
  （`CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`）、`subagent-effort`（`CLAUDE_CODE_SUBAGENT_EFFORT`，
  等级集为 `low`/`medium`/`high`/`xhigh`/`max`）、`small-fast`（`ANTHROPIC_SMALL_FAST_MODEL`）与
  `opus`/`sonnet`/`haiku`/`fable`（`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL`）。主模型不在其中：
  它就是 `config.model`。选项除缓存的模型别名外还有 `native`（继承，默认，不写任何变量）与 `unset`
  （显式清空，写空字符串）；已存但当前不可解析的值仍保留在选项中并标为不可用，不静默丢弃。这些键经
  `--settings` 的 `env` 传给 Claude Code 子进程，只写这一份命令行配置，从不改用户的
  `~/.claude/settings.json`；变量名单由 adapter 持有，`provider-native` 只负责按给定名字与值写入。

## 边界与装配

- provider 家族的 crate 都在 `crates/provider/<目录>`，包名等于 `crates/` 之下的路径以连字符连接
  （`crates/provider/codex` 即 `provider-codex`）；唯一的例外是运行时，包名保持 `provider`，目录为
  `crates/provider/runtime`。`crates/provider` 本身不是 package：根 `Cargo.toml` 用 `exclude`
  把它从 `crates/*` 中排除并逐个列出成员，新增 provider crate 时在 `members` 与 `[workspace.dependencies]`
  各加一行；漏写 `members` 时 Cargo 不报错，由依赖守卫的成员检查发现
  （[ADR-273](../decisions/providers/adr-273-provider-crate-directory.md)）。
- `provider` 的生产依赖只有 `provider-core`、`domain` 与 `model`，不依赖 `provider-native`、任何 adapter
  或 `metadata`，也不反向依赖 `bot`；`persistence`（dev 依赖，以及只由 `test-support` 启用的可选依赖）与带
  `test-support` 的 `provider-codex`（dev 依赖）仅供测试使用。依赖守卫是 `bins/daemon/tests/dependencies.rs`
  （[ADR-102](../decisions/providers/adr-102-provider-metadata-independence.md)、
  [ADR-089](../decisions/providers/adr-089-provider-owned-composition.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- 内置 adapter 列表只在 `crates/provider/builtin`。装配从空容器
  `provider::Providers::empty` 开始，
  用 `Providers::with` 依次追加 `provider-ait` 的 `AitClient`、`provider-opencode` 的 `OpenCodeClient`、`provider-codex` 的 `CodexClient`、
  `provider-codex-cloud` 的 `CodexCloudClient`、
  `provider-claude` 的 `ClaudeClient`、`provider-deepseek-harness` 的 `DeepSeekHarnessClient`、`provider-antigravity` 的 `AntigravityClient`、`provider-minimax` 的 `MiniMaxClient`、`provider-omp` 的 `OmpClient` 与 `provider-pi` 的 `PiClient`，共享同一图片目录（`AitClient` 和 `OpenCodeClient` 不接收该目录）；
  注册顺序只决定故障证据中 Harness 段的顺序。daemon 在 `compose_providers` 中通过 `providers_with_launch_commands`
  传入当前主机的命令读取函数和按 Workspace ID 查询 super workspace 成员目录的函数。
  故障证据仍通过 `provider_builtin::providers` 取得默认程序和环境变量。
  `Providers` 是运行时的 adapter 容器，
  负责注册与摘要生成器装配。`provider-builtin` 的生产依赖只有 `provider`、`provider-ait`、`provider-antigravity`、`provider-claude`、`provider-codex`、`provider-codex-cloud`、`provider-deepseek-harness`、`provider-minimax`、`provider-omp`、`provider-opencode` 与 `provider-pi`。
  可执行文件默认值与 `AIT_SERVER_*_BIN` 覆盖随 adapter 列表维护（OMP 的经 `provider_omp::installed_program`）。
  运行时不按 provider id 分支，只读取 adapter 在 `AgentClient` 上按行为声明的决定（默认值即非特殊 adapter 的行为）：
  `harness_evidence` 给出故障证据的程序覆盖变量、默认程序、日志目录覆盖变量与 `NativeLogs`
  （OpenCode、Codex、Claude、DeepSeek Harness、Antigravity、Pi 声明），`Providers::harness_evidence` 按注册顺序组成
  收集器，daemon 启动诊断收集器时调用；`catalog_presentation` 给出 Catalog 条目的 `label`、`description` 与
  `defaultModeId` 来源（DeepSeek Harness 取发现的默认模式，Antigravity 固定 `default`，OMP 固定 `full`，CodexCloud 与 MiniMax Code 不设）；
  `continues_interrupted_turns`（Codex）决定重启后是否排入继续指令；`live_subagents_are_complete`（OpenCode）
  允许活动会话已报告子会话时跳过原生子会话发现；`imported_session_mode`（Claude 与 Antigravity 为 `default`，默认 `read-only`）
  是导入会话缺少模式时记录的模式。`provider-builtin` 的 `runtime_provider_ids` 测试从注册的 adapter 取得 id，
  扫描 `crates/provider/runtime/src` 的非测试源码，引用内置 id 即失败，没有例外。`runtime_decisions` 测试断言各 adapter 的声明等于迁移前运行时写死的值
  （[ADR-299](../decisions/providers/adr-299-runtime-reads-adapter-capabilities.md)）。
  构造与注册不启动原生进程，也不创建存储
  （[ADR-089](../decisions/providers/adr-089-provider-owned-composition.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)、
  [daemon 手册](../operations/daemon.md#provider-与扩展能力)）。
- 会话是否接受内联图片由 `AgentSession::accepts_images` 回答，默认否；各 adapter 的回答与自身 `start_input` 对图片的判断共用同一条件。
  运行时投递 Bot 的输入前据此决定是否保留内联图片。`provider-native` 的图片库渲染内联图片时，先引用 Bot 输入目录
  （`provider_core::protocol::prompt::BOT_INPUT_IMAGES`）中内容相同的文件，没有时才另存一份
  （[ADR-1194](../decisions/bot/adr-1194-bot-input-pictures.md)）。
- 原生 adapter 共享的进程、沙箱、ACP、图片、诊断与用量工具在 `crates/provider/native`，生产依赖只有
  `provider-core` 与 `domain`，只公开 adapter 用到的项；`provider` 不依赖它
  （[ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。它的 `test-support` feature
  在 Unix 上公开 `provider_native::replay`（stdio 录制回放对端 `StdioPeer`），不启用任何依赖，adapter 只以 dev 边启用
  （[ADR-298](../decisions/providers/adr-298-provider-stdio-replay-transcripts.md)）。
- Antigravity 的 adapter 在 `crates/provider/antigravity`，生产依赖为 `provider-core`、`provider-native` 与
  `domain`（`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `AntigravityClient`；
  `provider` 与 daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它：设置
  `AIT_SERVER_ANTIGRAVITY_BIN` 时直接使用该程序，否则用 `AntigravityClient::installed` 查找已安装的 `agy`。
  Antigravity 测试与 AGY 假程序、协议回放样本和工具卡片样本归 `provider-antigravity`，需要 `AgentManager`
  或 Timeline 的场景使用 `provider::testing`
  （[ADR-087](../decisions/providers/adr-087-antigravity-cli-provider.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
  主会话统一走官方 ACP，不保留 headless 主会话兼容层；旧版与无法识别版本号的 CLI 仍按握手能力使用，
  不因低于 1.5.15 禁用整个 Provider。没有 ACP 命令时提示升级；缺少图片能力仅拒绝图片输入，缺少恢复能力
  仍允许当前会话继续，但不能恢复或切换配置。旧版涉及后台命令、子代理、取消时在时间线提示升级到 1.5.15，
  这些显示通知不会成为模型输入。仅对原生明确标记 `IsDaemon: true` 且正在执行的 `run_command`，
  在无待决审批和取消请求的正常 `end_turn` 时确认启动，保留同一连接上原轮次与调用的对应关系，
  后续退出状态归入原工具卡。其余未完成工具仍失败收尾，不自动重发。
  ACP 缺失原生子代理关联信息时，仅经自己启动进程的私有日志定位同进程 harness；不再做版本号或二进制
  schema 预检，扩展能力默认开启，仅在运行期连接、身份校验、流读取、`/btw` 或子项控制捕获错误时记录告警并
  关闭受影响扩展，主会话保持可用，不自动切换传输重发（[ADR-1165](../decisions/providers/adr-1165-agy-harness-runtime-gating.md)）。
  AGY 1.6 起 harness 拒绝不带 CSRF token 的请求：每次启动生成一个随机 token，只经该进程的环境变量交付，
  不读取 AGY 写在用户目录中的 token；token 失配时插话、`/btw` 与子项控制一并失效，插话改为排队。
  原生创建结果与父子元数据共同确认子项
  身份和递归关系，子项保持只读 observed，不因打开历史创建 writer。Orchestrator 使用原始角色模型对、
  execution ID、step indices 和实际生成模型建立事实，迟到元数据不倒退当前阶段，运行事实不反写配置
  （[ADR-331](../decisions/providers/adr-331-agy-owned-harness-observation.md)）。
  已核验的原生 SQLite 元数据通过短只读事务补录阶段交接，重新读取活动尾部以处理原位更新；
  schema 不匹配或预算超限不返回不完整的阶段判断。历史数据进入同一映射器，不累计用量，
  静态读取不恢复实时状态或子项控制权。子工具历史以原生 trajectory 为唯一来源，ACP 的同一子工具
  转发不重复提交到不可变 Timeline；子审批仍保留实际请求者并通过主 writer 答复。
  无标记旧 handle 与 `metadata.transport = "acp"` handle 均直接经 ACP 恢复原 conversation，不重放历史。
  原生会话列举与导入通过官方 ACP 的 `session/list`（按 canonical `cwd` 过滤并排除摘要会话）与 `session/load`
  只读回放完成，旧版 CLI 缺失对应能力时按握手结果自动降级；`supports_history_replay` 保持 `false`。
  配置变更在轮次边界恢复并整体确认最终模型、思考等级及模式后生效，后续选项不得重置已确认值；
  ACP 每轮用量只提交一个账本 segment，累计展示保存于可选 `metadata.acpUsage`，与上下文占用独立；
  结构化摘要（headless `--json-schema`）、账号额度（`agy usage`）与未接入能力保持原边界
  （[ADR-312](../decisions/providers/adr-312-antigravity-acp-migration.md)）。
  BTW 使用独立辅助 ACP 进程的原生 SIDE_QUESTION，不恢复主 conversation；按原生模型目录
  精确确认冻结模型与思考强度，禁用工具与 MCP。取消只回收辅助进程组，问答保存在既有侧话题存储。
  原生工具审批进入现有 `PermissionRequested` / `PermissionResolved` 链路，保留 AGY 给出的选项与授权范围；
  未经选择不回复、不执行。取消时回传 ACP `cancelled`，关闭、故障和轮次结束清空未决请求，过期选择拒绝。
  用户拒绝展示普通信息卡片，不将原生正常结束升级为 Provider 故障；无人值守 Bot 保持 runtime 的自动拒绝策略
  （[ADR-325](../decisions/providers/adr-325-antigravity-interactive-permissions.md)）。
  原生 `ask_question` 只对声明 `elicitation.form` 的客户端以 `elicitation/create` 表单发出，否则在聊天中
  以文字提问；主会话初始化时声明该能力，BTW 辅助进程不声明。表单与审批共用未决请求和
  `PermissionRequested`（`kind: "question"`）链路：`q<n>` 选项与 `q<n>_other` 自由回答折叠为一个问题，
  按原生顺序排列，回答由 `provider_native::acp_questions` 转回原生字段。关闭提问回传 `decline` 且不显示
  权限拒绝卡片，取消回传 `cancel`；提问界面无法展示的表单以 JSON-RPC 错误拒绝，由 AGY 改为文字提问。
  AGY 可在同一步骤先请求审批再提问；提问到达时撤回同一 `toolCallId` 尚未回答的审批并发布 `PermissionResolved`，
  不向 AGY 补发答复
  （[Antigravity 操作手册](../operations/antigravity.md#提问)）。
  会话配置中的 MCP 只接受 HTTP 项，随 ACP `session/new` 与 `session/resume` 的 `mcpServers` 交付，
  不以 AGY 声明 `mcpCapabilities.http` 为前提
  （[ADR-320](../decisions/providers/adr-320-antigravity-agent-mcp-over-acp.md)）。
  支持 `sessionCapabilities.resume` 的会话在完全空闲时由 `AgentSession::release_idle` 关闭并回收
  `agy acp` 子进程（若存在活动 `IsDaemon: true` 命令/定时任务则保持连接，同进程 harness 仍有后台任务
  或运行中子代理时至多等待 5 秒收尾宽限；驻留释放期间保留 `supportsSteer` 能力宣告），下次输入时按同一
  conversation UUID 自动经 `session/resume` 重连并重新绑定 harness；`/btw` 读取历史时同步释放未消费的
  空闲辅助进程。
- Claude Code 的 adapter 在 `crates/provider/claude`，生产依赖为 `provider-core`、`provider-native` 与
  `domain`（`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `ClaudeClient`；
  `provider` 与 daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它，可执行文件默认 `claude`，
  由 `AIT_SERVER_CLAUDE_BIN` 覆盖。Claude 测试与 Claude Code、钥匙串假程序归 `provider-claude`，需要执行
  worker、`AgentManager` 或 Timeline 的场景使用 `provider::testing`
  （[ADR-050](../decisions/providers/adr-050-claude-code-provider.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- Codex 的 adapter 在 `crates/provider/codex`，生产依赖为 `provider-core`、`provider-native`、`domain` 与
  `model`（实时语音端点 `model::realtime`；`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开
  `CodexClient`；daemon 不依赖它。`provider-builtin` 用 `Providers::with` 追加它，可执行文件默认 `codex`，由
  `AIT_SERVER_CODEX_BIN` 覆盖，共享同一图片目录。Codex 测试与 app-server 假程序归 `provider-codex`，需要执行
  worker、`AgentManager` 或 Timeline 的场景使用 `provider::testing`。`provider-codex` 的 `test-support` feature
  在 Unix 上公开 `provider_codex::testing`（`Fixture`，其客户端使用离线实时媒体；大历史样本
  `codex_history`）；`provider` 只以 dev 边启用它，用 Codex 假程序驱动运行时的执行与管理器测试，
  这是运行时唯一的 adapter dev 依赖
  （[ADR-032](../decisions/providers/adr-032-daemon-native-provider-execution.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- [CodexCloud](providers/README.md#codexcloud) 的 adapter 在 `crates/provider/codex-cloud`，生产依赖为
  `provider-core`、`provider-native` 与 `domain`。它复用 Codex 可执行文件，通过 `exec --cloud` 启动线程。
  只有该 adapter 读取 Host 提供的成员目录，用于在首轮任务前核对云端仓库。CLI 替身及会话恢复测试也在该 crate。
- DeepSeek Harness 的 adapter 在 `crates/provider/deepseek-harness`，生产依赖为 `provider-core`、`provider-native`
  与 `domain`（`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开
  `DeepSeekHarnessClient`；`provider` 与 daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它：
  设置 `AIT_SERVER_DEEPSEEK_HARNESS_BIN` 时固定使用该程序，否则快照声明 `supportsLaunchCommand`，
  adapter 启动前读取[主机启动命令](../operations/deepseek-harness.md#启动命令)。
  缺省时 `DeepSeekHarnessClient::installed` 在每次启动前确认已找到的 CLI、桌面包或 npx 安装仍可执行，失效时重新查找。
  会话和它的账号查询共用启动时的命令，单次辅助生成的配置读取和执行也共用同一命令。
  `AIT_SERVER_DEEPSEEK_HARNESS_PROFILE` 选择 Web Host profile，
  `AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT=acp` 改用 ACP。DSH 测试与 ACP、Web Host、元数据假程序归
  `provider-deepseek-harness`，需要执行 worker、`AgentManager` 或 Timeline 的场景使用 `provider::testing`；
  共享的 Agent MCP 注入检查在 `provider::testing::agent_mcp`
  （[ADR-082](../decisions/providers/adr-082-deepseek-harness-native-host.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- 面向多个模型服务的 adapter（OMP、DeepSeek Harness）用 `<原生 provider>/<模型>` 作模型 ID，按第一个斜杠切分；
  编解码在 `provider_native::model_route`，同时读取此前保存的 `["provider","model"]` JSON 字符串，输出只用斜杠形式。
  DeepSeek Harness 的 ACP profile 在边界把上游的数组值换成该形式，选择时发回上游原值
  （[ADR-329](../decisions/providers/adr-329-provider-slash-model-ids.md)）。
- MiniMax Code 的 adapter 在 `crates/provider/minimax`，生产依赖为 `provider-core`、`provider-native` 与
  `domain`（`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `MiniMaxClient`；
  `provider` 与 daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它，可执行文件默认 `mcode`，
  由 `AIT_SERVER_MINIMAX_CODE_BIN` 覆盖。MiniMax 测试归 `provider-minimax`，需要执行 worker 或
  `AgentManager` 的场景使用 `provider::testing`
  （[ADR-197](../decisions/providers/adr-197-minimax-code-acp.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
  原生模型目录按推理变体（`m:<厂商>:<模型>:v:<变体>`）重复列出同一模型；adapter 只向 AIT 列出模型，
  用功能开关 `thinking_mode` 在推理与非推理变体之间切换，思考选项只含原生思考等级。当前模型
  另一侧变体不存在或已知被原生拒绝时不显示开关，被拒绝的变体回退到同一模型的其他变体；旧配置中的完整原生值和此前的
  思考选项（`off`、`thinking`、`thinking:<等级>`）仍按原含义应用
  （[MiniMax Code 操作手册](../operations/minimax-code.md)）。
  `ask_user` 问卷按步骤折叠为提问，回答与 Antigravity 一样由 `provider_native::acp_questions` 转回原生字段。
- Oh My Pi 的 adapter 在 `crates/provider/omp`，生产依赖为 `provider-core`、`provider-native` 与 `domain`
  （`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `OmpClient` 与
  `installed_program`；`provider` 与 daemon 都不依赖它，它也不依赖 daemon。`provider-builtin` 用
  `Providers::with` 追加 `OmpClient`，共享同一图片目录。OMP 从 `provider-core` 导入 ports 与 protocol 值，
  从 `provider-native` 导入共享工具。OMP 测试归
  `provider-omp`；需要 `AgentManager` 或 Timeline 的场景使用 `provider::testing`，它只在 dev-only 的
  `test-support` feature 下编译，非 dev 依赖边启用或转发该 feature 会被依赖守卫拒绝
  （[ADR-249](../decisions/providers/adr-249-omp-adapter-crate.md)，已由
  [ADR-248](../decisions/providers/adr-248-omp-paseo-native-rpc.md) 修订）。
- OpenCode 的 adapter 在 `crates/provider/opencode`，生产依赖为 `provider-core`、`provider-native` 与
  `domain`（`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `OpenCodeClient`；
  `provider` 与 daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它，可执行文件默认 `opencode`，
  由 `AIT_SERVER_OPENCODE_BIN` 覆盖。只支持 [OpenCode 2.x（最低 2.0.25）](providers/README.md#opencode)。
  OpenCode 测试与 ACP、子会话假程序和工具卡片、工具历史样本归
  `provider-opencode`，需要执行 worker、`AgentManager`、Timeline、所有权 lane 或 Provider 目录的场景使用
  `provider::testing`
  （[ADR-115](../decisions/providers/adr-115-opencode-acp-provider.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- [AIT Agent](providers/README.md#ait-agent) 的 adapter 在 `crates/provider/ait`，工作区生产依赖为
  `provider-core`、`provider-native` 与 `domain`。它公开 `AitClient`，以 daemon 数据目录为参数，按轮次创建进程内运行时。
- Pi 的 adapter 在 `crates/provider/pi`，生产依赖为 `provider-core`、`provider-native` 与 `domain`
  （`model`、`persistence` 与带 `test-support` 的 `provider` 仅测试使用），只公开 `PiClient`；`provider` 与
  daemon 都不依赖它。`provider-builtin` 用 `Providers::with` 追加它，可执行文件默认 `pi`，由
  `AIT_SERVER_PI_BIN` 覆盖，共享同一图片目录。原生会话导入、列表与恢复使用的目录写法由 `AgentClient::cwd_lookup`
  决定：Pi 返回 `CwdLookup::Requested`（客户端请求的写法），其余 adapter 用默认的 `Canonical`，运行时不按
  provider id 判断。Pi 测试与 RPC 假程序和工具卡片样本归 `provider-pi`，需要执行
  worker、`AgentManager`、Timeline、Provider 目录或 Agent MCP 注入辅助的场景使用 `provider::testing`
  （[ADR-156](../decisions/providers/adr-156-pi-native-rpc-provider.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- 摘要生成器只收录实现结构化辅助生成的 adapter；每次生成是 `AgentClient::generate_summary` 的一次性隔离调用，
  不创建 Session，也不进入 Agent registry。生成接口
  `SummaryGenerator` 的共享契约在 `model::summary`
  （[ADR-101](../decisions/providers/adr-101-provider-summary-generator.md)、
  [ADR-099](../decisions/providers/adr-099-provider-owned-auxiliary-models.md)）。

## 执行与会话所有权

- BTW 使用 `provider-core::ports::side_questions::SideQuestions`，由 adapter 的
  `AgentClient::create_side_questions` 提供独立 runner，未接入的 adapter 返回 unavailable。
  运行时统一管理 `agent.side_question.ask/cancel/history/transfer`、持久收据、单活跃轮次与重启收尾。
  新话题冻结已保存的可读主上下文、provider 与模型，后续追问复用原快照及问答，不写主 Timeline
  或输入 FIFO。投影限额不删除持久话题；只读 transfer 将完整问答交给新会话草稿，不触发推理或
  重绑原生 session。关闭浮窗只取消辅助轮次，历史可显式重开
  （[ADR-278](../decisions/providers/adr-278-shared-btw-sessions.md)、[操作说明](../operations/btw.md)）。
- BTW 使用独立的 `side:{agentId}` 执行 lane；等待辅助探测或接受确认不阻塞主 writer 的轮询、取消
  与下一条输入。归档和删除以稳定 Agent 身份同时覆盖两条 lane。侧执行和探测共享单独的 8 个许可，
  闲置 60 秒后回收 runner，持久历史仍可读取；[创建辅助 runner](../../crates/provider/runtime/src/service/agent_manager/side_flow.rs)
  有独立的 30 秒预算，不占用发送后的确认时间。发送问题前失败
  返回已拒绝收据，可由用户重新提交。发送后的接受确认超过 10 秒时保留未确认收据并核对事实，
  不重发问题。临时启动环境仅在内存中按 Agent 共享，不写入侧话题或收据。

- 执行器在准入时把 wire 方法转换为封闭的 `Operation` 枚举；`access()` 与 `target()` 对每个操作
  穷举分类，新增操作不能按名称前缀获得读权限。子会话列表与子时间线以 `parentAgentId` 定位，
  归父 Agent 的会话所有者处理（[ADR-205](../decisions/providers/adr-205-provider-execution-contracts.md)）。
- 每个稳定 Agent 身份由一个会话 lane 独占原生 writer，同一 lane 内的修改保序；get/list/wait、
  Catalog 与发现查询不进入会话 lane；archive、delete、items.close 和 Workspace 退役作为相关 lane
  的屏障执行（[ADR-091](../decisions/providers/adr-091-independent-session-execution.md)，修订
  [ADR-088](../decisions/providers/adr-088-provider-catalog-startup-isolation.md)、
  [ADR-032](../decisions/providers/adr-032-daemon-native-provider-execution.md) 的全局串行）。
- Host 替换 Workspace 的文件时用 `pause_workspaces` 设置同样的屏障：有 Agent 正在运行或启动时放弃，否则关闭这些 Workspace
  的空闲原生会话并保持屏障，直到返回的句柄被释放；期间的输入排队，随后由恢复流程重启会话
  （[ADR-1278](../decisions/workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md)）。
- 普通原生执行与 Timeline 请求在连接 worker 内同步接纳，再由受追踪的任务等待响应；
  慢速会话操作不占用该连接的 Provider worker。`agent.create.request` 的原生启动同样只占用执行
  响应槽，创建观察与订阅建立仍在各自入口完成，掉线不取消已接纳的创建（其收据照常结算）。
  显式历史压缩仍在原入口完成；同一 Agent 的操作顺序由执行器保持。
- 执行器使用专用 Tokio current-thread runtime 驱动原生 I/O，会话操作与存储读取经
  `spawn_blocking` 离开 reactor
  （[ADR-091](../decisions/providers/adr-091-independent-session-execution.md)）。
- 预算：命令接纳 64、执行响应槽 64、Catalog 响应槽 64、原生会话 32、历史读取 8、直接读取 16、显式 Provider
  查询 16；Catalog 每 Provider 并发 4、总并发 16、待发现 64，进行中的发现合并重复刷新。
  执行与 Catalog 的响应槽分别保留到响应投递，防止后台等待任务无界增长
  （[ADR-091](../decisions/providers/adr-091-independent-session-execution.md)）。
- 快照读取复用任何已发现的条目，只为从未发现的条目启动发现；过期由显式刷新处理。客户端在发现进行中
  每秒轮询快照，按年龄重新发现会让慢 Provider 拖住的 scope 永远不收敛。单个 Provider 的模型、模式、功能
  查询仍对超过 60 秒的条目重新发现。待发现已满时，快照读取与刷新照常应答，未能启动的条目保持现值、由之后的
  读取启动；只有单个 Provider 查询返回 `catalog_busy`。daemon 状态与诊断里的 Provider 可用性取已发现条目的现值：
  超过 60 秒的条目照常在后台重新发现，但只等待还没有结果（`loading`）的条目，所以桌面核对接管身份的状态查询
  不随发现耗时变慢；对外的 `provider.available.list.request` 仍等待重新发现。发现期限（默认 30 秒）只计原生工作，不计排队等待
  并发预算的时间。
- 是否已安装是整台 Host 的状态，与目录无关：任一 scope 发现某个 Provider 为 `ready` 时，其余仍记为 `unavailable`
  的 scope 立即各自重新发现并推送，所以在 daemon 运行期间安装的 Provider，在设置页刷新一次后各 Workspace 的选择器
  都能选到。`error` 可能只属于某个目录，不随之重试。
- daemon 启动后立即在后台发现 home 目录。新目录 scope 的初始条目依次取磁盘上该 scope 保存的条目、
  home（其次是最近发现的其他 scope）发现为 `ready` 的条目、磁盘上 home 保存的条目，标为 `refreshing` 并立即发现本目录；
  单个 Provider 的模型、模式、功能查询仍等待本目录的发现
  （[ADR-339](../decisions/providers/adr-339-provider-catalog-without-cold-waits.md)、
  [ADR-343](../decisions/providers/adr-343-persisted-provider-catalog.md)）。
- 会话 lane 后台排空原生 session 时暂存 Agent 事件：先存入运行时观测，再按原顺序发出事件，
  最后唤醒完成等待者。因此收到事件后的独立读取已能看到事件所描述的控制字段；前台请求期间的事件
  不暂存（[ADR-1224](../decisions/providers/adr-1224-agent-events-after-committed-observations.md)）。
  只处理了流式增量的排空不重建观测，最迟 250 ms 做一次完整提交
  （[ADR-1292](../decisions/providers/adr-1292-observations-on-change.md)）。
- 会话 lane 在排空事件与派发排队输入之后、提交状态之前，若无待处理的 lane 级请求或控制，通过
  `AgentManager::release_idle_sessions` 为完全空闲的已注册会话先持久化最新句柄，再调用
  `AgentSession::release_idle`（默认空操作）。支持会话恢复的 ACP adapter（Antigravity、MiniMax Code、
  DeepSeek Harness ACP 模式与 OpenCode）在无活动后台守护进程或子会话时发送 `session/close` 并回收
  空闲子进程，同时保留运行时活动注册、`idle` 状态与会话级启动覆盖层；下一次输入透明通过
  `session/resume`（OpenCode 兼容仅支持 `loadSession` 时用 `session/load`）重连回同一原生对话
  （[ADR-1282](../decisions/providers/adr-1282-idle-acp-transport-release.md)）。
- 独立读取只在 Provider、原生持久句柄、配置和 runtime 信息完全一致时复用会话所有者发布的
  动态模式与功能；比较用的配置只存在内存中，不进入响应或事件
  （[ADR-205](../decisions/providers/adr-205-provider-execution-contracts.md)）。
- 目录与单条读取使用 registry 的 `snapshot()` / `get_shared()` 已提交不可变视图
  （[ADR-210](../decisions/providers/adr-210-committed-runtime-read-snapshots.md)）。视图包含
  尚未落盘的状态更新：`lastUsage`、`runtimeInfo` 与用户输入时间戳经 `update_status` 延迟写入，
  其余字段立即写入；启动时由 Timeline 的 `user_message` 补齐输入时间戳
  （[ADR-288](../decisions/daemon/adr-288-deferred-agent-status-writes.md)）。
- 经 adapter 验证的原生后代登记为只读 observed Agent，身份由 Provider、根原生 session 与原生子 ID
  派生。带 `agentId` 的写操作在原生副作用前返回 `UnsupportedCapability`；未加载的 observed 历史
  路由到根 Agent 的 lane，打开子会话不会启动子 writer
  （[ADR-209](../decisions/providers/adr-209-observed-subagent-normalization.md)，修订 ADR-041/052
  的子会话边界）。子项的运行状态只由观测它的活动会话更新，会话关闭时自行结束仍在运行的子项。
  daemon 未关闭会话就停止（崩溃或被杀）后，缓存里留下的 `running` 在下次启动时结算为结果未知的已结束
  （与 Codex 报告 idle/notLoaded 时相同），否则它会一直让 Workspace 显示运行中；已确认的终态不变。
  回退与原生会话刷新会停止原生会话：关闭后 adapter 仍报告为 `running` 的子项由宿主记为 `canceled`
  并通知订阅者，因为回退换了原生身份后不再有会话报告它们。
- 支持控制的活动父会话可引导或停止其当前运行的原生子 Agent：宿主先校验父子关系与观测版本，
  再通过父会话的单一 writer 发出类型化请求。等待原生回执不阻塞权限操作；结果不确定时不重放。
  observed 子项本身仍不可写。adapter 默认仅支持直接子项，显式支持后代时须沿当前 observed 链回溯
  同一 live owner，拒绝跨树、孤儿、环和陈旧身份；活动会话能力优先于 catalog，失去 owner 后撤回控制
  （[ADR-300](../decisions/providers/adr-300-parent-owned-subagent-controls.md)、
  [ADR-331](../decisions/providers/adr-331-agy-owned-harness-observation.md)）。
- Bot 的隐藏 Agent（`internal` 且有 `owner`）的权限请求在发布前直接回复原生 deny；请求缺少 ID 或
  拒绝失败时该轮按失败结算。只有 get、timeline、时间线搜索和 prompts 可以按完整 ID 寻址隐藏 Agent
  （[ADR-145](../decisions/bot/adr-145-bot-permission-denial.md)，第 3、4 条已由
  [ADR-213](../decisions/bot/adr-213-single-workspace-manager-bot.md)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 修订；
  [ADR-221](../decisions/bot/adr-221-read-only-bot-session-inspection.md)；
  [Bot 手册](../operations/bots.md)）。
- 执行器启动、接纳请求前收尾没有本进程 writer 的 `running` 记录：未归档、非内部、有有效句柄
  且无待处理持久权限、adapter 声明 `continues_interrupted_turns` 的会话（目前只有 Codex）向持久 FIFO 放入一次身份稳定的继续指令（已有排队输入时不追加）；
  其余写入固定的重启中断错误并转为 `error`。原始用户输入从不重放，写盘失败使启动失败
  （[ADR-175](../decisions/providers/adr-175-restore-provider-recovery.md) 第 2 项已由
  [ADR-177](../decisions/providers/adr-177-codex-restart-continuation.md) 对 Codex 修订，
  [ADR-299](../decisions/providers/adr-299-runtime-reads-adapter-capabilities.md) 改为按声明判断）。
- 沙箱 Workspace 中，adapter 未声明 `supports_write_confinement` 时创建或恢复返回
  `ConfinementUnsupported`，失败关闭；目前仅 DeepSeek Harness 未声明
  （[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)、
  [ADR-311](../decisions/providers/adr-311-antigravity-worktree-sandbox.md)）。共享的 slash 命令发现路径
  不传入写入限制（[ADR-219](../decisions/providers/adr-219-pi-slash-command-discovery.md)）。

## 等待者与通知

- 登记处是目标 Agent 的 `ait.agent.waiters`（JSON 数组，完整 Agent id，去重，至多 16 项，空时删除），随记录持久化；
  创建时写在创建标签里，之后的登记与移除各是一次注册表 `update`。`agent.create.request` 的 `notifyCaller`（需有首条输入）与 `agent.message.send.request`、
  `agent.finish.wait.request` 的 `waiterAgentId` 由 MCP 层填写；等待只在目标处于一轮中（`running` 或等待审批）时登记。
  一次登记覆盖到目标停下且没有已准入、尚未开始的输入为止：一轮结束时还有排队输入（包括被拒绝后排队、单独成为一轮的 steer）
  不产生终态通知，登记留到最后一轮结束；`permission` 通知不移除登记。`agent.message.send.request` 准入后，目标有一轮或待处理输入时
  补回缺失的登记（`notifies: true`），都没有时（带外命令、已结束的重放）移除本次加入的登记（`notifies: false`）。
- `service/agent_execution/waiters.rs` 判定调用者能否被通知：非内部、未归档、不是目标本身、不是未结束的定时任务运行创建的 Agent、
  没有设置自动归档（进程内镜像，不落盘）、`agentWaitNotifications` 不为 `false`；目标不是 observed 记录、不带 `ait.schedule-run`
  （这两类从不产生通知，与 daemon 侧的入队规则保持一致）。不能登记时调用者得到 `notifies: false`，`agent_wait` 照旧有界阻塞。
- 一轮被取消、没有排队的输入、也没有待处理审批时，运行时发布 `AgentStopped`；`finished`、`error`、`permission` 取自已提交的 attention，
  归档由 daemon 每秒扫描注册表发现。原生子 Agent 只有审批会通知，发给持有该会话的受管 Agent 的等待者。
- `agent.delete.request` 移除记录后，运行时发布 `AgentDeleted`，带上删除前的记录：登记随记录一起消失，daemon 只能从这份记录得知该通知谁。
  它的等待者收到 `deleted` 通知，替换尚未送达的终态通知；送达后没有登记可移除。删除不留下可重扫的状态，
  事件广播落后或 daemon 在送达前重启时这条通知丢失。
- `activeTurnBehavior: "idle"` 只在 Agent 没有进行中的一轮、独占操作或待处理输入时准入，先排空已到的事件，否则请求以错误码 `CatalogBusy` 失败
  （其他取值的拒绝仍是 `accepted: false` 的结果）；
  它从不打断、steer 或排队。空闲检查与输入发出之间开始的原生一轮 daemon 看不到，此时不打断，由适配器处理该输入。
- daemon 的收件箱只在内存中：每个目标保留最新一条，静默 3 秒或最早一条等待 30 秒时送达，一次至多 8 条，每个等待者至多 64 条，
  每小时至多 12 轮由通知发起；通知轮次以 `error` 结束后暂停，直到一轮普通轮次结束。
  忙时重试不计次，其他失败换新的 `messageId` 重试，5 次后丢弃。启动与事件落后时按带等待者的记录重建，终态通知不因重启丢失，
  可能重复一次。
- 送达前逐条按目标当前记录复核。终态通知在目标又在一轮中时丢弃（登记仍在，那一轮结束时再通知）；目标还有已准入、尚未开始的输入
  （`AgentExecution::awaits_turn`）时保留，等那一轮结束。保留的通知留在收件箱里，不算失败、不耗预算，同批的其他通知照常送达。
- 还在等别人的目标不算完成。等待关系就是各记录的 `ait.agent.waiters`，送达一轮的结束前按一次注册表快照判断
  （[`cycle.rs`](../../bins/daemon/src/host/agent_notices/cycle.rs)）。目标的 `finished` 通知在它还会被唤醒时保留：它自己的收件箱里有待送达的通知，
  或它登记在某个未归档的 Agent 上，而那个 Agent 在一轮中或有已准入、尚未开始的输入。这样的保留不设时限：目标被唤醒后，保留的通知因它又在一轮中而丢弃
  （登记仍在），它真正结束时再通知。目标登记的 Agent 都已停下、又没有通知在路上时（结束已提交而事件尚未入队，或登记比它的通知留得久），
  至多再保留 10 秒。`error`、`stopped`、`archived`、`deleted` 与 `permission` 不因此保留。保留开始时记一条 `info`。
- 互相等待不互相唤醒。目标直接或经其他 Agent 又在等这个等待者时，它停下只是在等对方，
  此时告知等待者只会让环上的 Agent 轮流空转，上一条的规则也不适用。环上只有最晚结束的一端的终态通知送达（仍在一轮中的成员算更晚，时间相同按 id），
  其余保留；送达即移除被唤醒一方的登记，环随之解开，剩下的链按上一条处理。`permission`、`archived` 与 `deleted` 从不因成环保留。
  一次保留至多 5 分钟：开始时记一条 `info`，到期仍成环时记 `warn` 并照常送达。
- 本机非 Bot 调用者用 `agent_get`、`agent_activity_read` 或 `agent_wait` 读到目标不在一轮中时，经 `WaitObserver` 撤回终态通知、按 attention 时间戳去掉已读的审批通知。
  读取引起的撤回（`AgentExecution::release_settled_waiter`）在目标记录为 `Initializing` 或 `Running`、或目标还有已准入未开始的输入时不做，
  迟到的读取不撤回新一轮的登记。
- 通知的轮次来源为 `Direct`，结束时按 Agent 自身的标签决定是否静音；`agent_notice` 对未协商 ADR-287 能力的连接隐藏来源。
  决策与降级后果见 [ADR-338](../decisions/daemon/adr-338-agent-wait-notifications.md)。

## 时间线与历史投影

- 由 daemon 发起的 Git 工作树根目录轮次，在发出输入前观察工作树。若本轮出现编辑、写入、Shell 或终端输入记录，
  在终态结算时再次观察。文件系统适配器使用私有索引和对象目录比较轮内提交、未跟踪文件和轮前脏文件，
  不计忽略文件、嵌套仓库与子模块。重叠轮次、无基线、冲突、脏文件需要过滤器或预算超限时放弃观察。
  宿主把完整结果存成一条随原生轮次保留的 Timeline plugin 记录，空列表清除本轮工作区内的工具估算。大补丁可省略，
  文件清单不截断。客户端保留工作区外的工具记录，点击文件查看该轮补丁。详见 [ADR-1092](../decisions/providers/adr-1092-turn-changes.md)。
- LayerFS 工作树（含其子目录）中的轮次改用两端的检查点比较，记录带可选的 `checkpoint: { backend, commit }`。原生请求用户审批时、
  没有留下这条记录的轮次结束时，在后台另存检查点，不阻塞审批或终态。保存失败只写日志
  （[ADR-1278](../decisions/workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md)）。

- 原生会话、认证与历史由原生程序持有；provider 的 Timeline SQLite 包含可重建的展示索引，
  也持有避免输入重复执行的收据和宿主记录的改动摘要。schema v9 在 v8 的预设创建首条输入收据标记基础上增加原生历史续读游标。旧数据库自动升级，
  不支持直接用旧版本打开已升级的数据库。历史校验时未变的原生前缀只追加；改写则在同一事务中退役旧 epoch、换新 epoch，保留宿主失败通知
  与 plugin 条目，提交后才发布 `agent.timeline.replacement`
  （[ADR-040](../decisions/providers/adr-040-native-session-import-refresh-context.md)、
  [ADR-125](../decisions/providers/adr-125-durable-timeline-projection-pages.md)）。
- 流式增量提交时只写入 `progress` 源行并发布事件，展示索引允许落后；分页读取和写入完成条目前，先在同一事务里把
  `display_sources` 最大 seq 之后的增量行按连续片段合并进索引，读到的页面与逐条维护时一致。各 SQLite 连接缓存
  编译好的语句，并启用 QPSG，避免绑定新值时重新编译。耗时用
  `cargo bench -p provider --features test-support --bench timeline_stream` 跟踪
  （[ADR-1249](../decisions/providers/adr-1249-deferred-stream-projection.md)）。
- 原生程序丢弃已流出的输出时，adapter 发出 `AgentTurnEvent::Retracted` 列出条目 key，运行时删除对应的已提交行与
  增量行并按上一条换代；没有命中的 key 不换代。Claude Code 在无法解析的工具调用后丢弃整条回复重试，
  用重试提示的 `retracted_message_uuids` 和下一条回复的 `supersedes` 指明被丢弃的 assistant 记录；
  这些回复不在原生 transcript 里，Ait 也不再显示，也不作为本轮结果
  （[ADR-958](../decisions/providers/adr-958-retract-discarded-provider-output.md)）。
- 单个序列化 `NativeItem` 上限 768 KiB，Timeline 查询响应上限 900 KiB；超限返回
  `ResourceExhausted`，不截断条目也不返回无法推进游标的空页
  （[ADR-090](../decisions/providers/adr-090-timeline-entry-and-page-budgets.md)，修订 ADR-039；
  Codex MCP 超大字段预览见 [ADR-140](../decisions/providers/adr-140-codex-mcp-display-previews.md)）。
- Agent 目录同步的快照和增量都按请求的 `page.limit` 与编码字节数分页。客户端在同一连接上用
  `pageInfo.nextCursor` 读取同一批结果，收完全部页后提交检查点。订阅从这批结果的检查点继续交付变更。
- 打开会话的读取有本地线路预算：`crates/provider/runtime/src/rpc/tests/wire_budgets.rs` 用确定的合成数据
  （约 900 条的单个长轮次、40 个已完成轮次、200 个 Agent 的目录）测量 Timeline tail、更早一页、重连后的
  `after` 追赶与 epoch 变更后的追赶，以及 Agent 目录读取，比较编码后 JSON 结果的字节数和返回行数与同文件的
  `CEILINGS` 表；不含 WebSocket envelope，也不计时。测试日志每行打印
  `wire budget | 读取 | bytes 实测 / 上限 | rows 实测 / 上限`，超出即失败。确需增长时只改表中一行，并在
  PR 描述写明实测值与原因；不要为压低数字改变分页或载荷行为。
- `allowCached` 仅在已有持久条目且没有未完成的 rewind 替换时走独立读取，响应以
  `historyNeedsRefresh` 标明尚未完成原生校验；daemon 以 `agent-timeline-cached-reads-v1` 宣告
  （[ADR-133](../decisions/providers/adr-133-cached-timeline-first.md)）。
- Codex、Claude Code、Oh My Pi、DeepSeek Harness 原生 Host 和 OpenCode 通过 `supports_history_pages`
  独立读取已登记 Agent 的展示窗口。首次打开可先显示缓存，
  随后校验最近窗口。`historyNeedsRefresh` 表示最近窗口尚待校验，`hasOlder` 同时覆盖本地和原生更早记录。
  `before` 到达已存起点才请求上游，续读游标只保存在服务端。补页沿用 epoch 和已有序号，序号为正且起点可以大于 1。
  读取失败保留已存页和游标。网页版对话大纲从已存用户消息生成，向前补入用户消息时更新。
  输入、Bot 和交互恢复直接使用原生会话，实时事件继续追加。搜索、分叉、导入、
  显式刷新与未完成的 rewind 替换仍要求完整历史
  （[ADR-1062](../decisions/providers/adr-1062-codex-on-demand-history.md)）。
- 服务端投影按 `callId` 合并同一 turn 的工具生命周期，合并相邻且同一 turn 的 assistant/reasoning
  片段（assistant 还需 `messageId` 一致）。一条回复流出途中记下的 `notification` 或 `plugin` 条目不把它拆开：
  同一 turn、同一非空 `messageId` 的 assistant 片段之间的源行全部属于这两类条目（跳过的展示条目至多 16 条）时仍合并为一条，
  它的 `sourceSeqRanges` 因此不连续，其间新建的条目排在它后面；用户消息、推理、工具调用、其他消息和源行序号的缺口照旧分隔。
  `after` 页的起点或终点落在这样一条回复内部时改由源行逐条返回，追赶中的客户端不会再收到游标之前的文本。
  跨工具调用的每轮单一 Thinking 由共享客户端组合
  （[ADR-125](../decisions/providers/adr-125-durable-timeline-projection-pages.md)、
  [ADR-196](../decisions/providers/adr-196-provider-output-semantics.md)）。
- `agent.fork_context.request` 的边界在完整投影中依次定位：cursor 不属于当前 epoch 时拒绝（替换后的旧边界仍失效）；
  取恰好结束于 cursor 的条目；再取源行包含 cursor 的 assistant/reasoning 文本条目的末尾，请求带 `messageId`
  时该条目须是同一条 assistant 消息；再取最后一个同 `messageId` 的 assistant 条目；都不满足时拒绝，
  因此落在工具生命周期中间且没有可用 `messageId` 的 cursor 仍被拒绝。按包含关系取末尾是因为流式文本提交时
  只保存尚未流出的后缀（通常为空），未收到提交行或旧客户端跳过空事件后持有的 cursor 会停在条目末尾之前；Paseo 拒绝这类 cursor。
- 定位后只投影该序号及之前的源行：边界之后仍在更新的工具生命周期按边界时的状态导出，不再像 Paseo 那样拒绝。
  Codex 的长时命令会在 assistant 评论之后继续输出，拒绝会让同一轮内多数位置无法分叉。
- Ait 自己写入的输入（定时任务与心跳运行、Bot 指令前缀与唤醒通知、工单的 PR 输入与回答、等待的 Agent 的通知）统一为 `<ait-input kind=…>` 信封。
  runtime 在发布、读取投影与会话标题处调用 `domain::input_envelope`，把信封内的正文与 `origin`
  一并输出；存储行保留发送时的原文，重放与原生历史导入得到同样投影
  （[ADR-276](../decisions/providers/adr-276-ait-input-envelope-and-origin.md)）。
- 原生角色与事件类型由 adapter 解释，客户端不按文本猜测用途；例如 OMP `async-result` 的
  `<system-notice>` 投影为 `notification`
  （[ADR-196](../decisions/providers/adr-196-provider-output-semantics.md)，OMP 部分已由
  [ADR-248](../decisions/providers/adr-248-omp-paseo-native-rpc.md) 修订）。
- 留在 `user_message` 正文里的 harness 注入块（如导入的 Claude 会话中的 `<system-reminder>`）只在展示时折叠：
  客户端把标签名含 `-` 或 `_`、开标签位于行首且配对闭标签位于行尾的块显示为可展开的标签名，
  条目类型与 `text` 不变，复制与回退仍使用原文；导入列表的标题与提示词预览去掉这些块。
- Claude Code 的 transcript 重放遵循原生程序的写法：
  - 会话身份是文件名 `<UUID>.jsonl`，不是记录里的 `sessionId`。分叉出的 transcript（如 Claude Desktop 的
    fork）开头是从父会话复制的记录，仍带父会话的 `sessionId`；列举、导入、分页和恢复都按文件名识别它，
    不因记录的 `sessionId` 不同而拒绝。子 Agent 的 transcript 不在此列：`<UUID>/subagents/` 下的记录仍须带该
    会话自己的 `sessionId`，分叉时一并复制过来的子 transcript 会让这个会话的子 Agent 读取被拒绝。
  - `isMeta`、`isSynthetic` 与 `noCommandRan` 的 `user` 记录不是用户消息。`noCommandRan` 标在其他宿主经 SDK
    切换模型时 Claude Code 写下的 `/model` 命令记录上；Ait 在启动参数中设置模型，自己的会话不产生这种记录。
  - 子 Agent 以 `SubagentHandback` 调用结束运行时，最后一条 assistant 记录停在 `tool_use`。该调用的结果已送达
    （不是错误，其后没有新的提示）且 sidecar 标 `finished: true` 的子 Agent 重放为 `completed`，其历史不再视为活动。
- adapter 识别原生压缩开始/结束并输出 `compaction` 条目；原生执行结束时仍未关闭的压缩标为
  `failed`（[ADR-150](../decisions/providers/adr-150-provider-compaction-lifecycle.md)）。
  开始与结束是两行，可能落在不同的时间线分页里，客户端只能靠相同的 `compactionId` 把加载标记收尾，
  所以实时流里同一次压缩的两行必须带同一个 ID。Claude 的转录重放只有结束行，不带 ID。

## 错误与失败展示

- 会话失败时，协调层在关闭原生会话前取得安全诊断与说明，提交一条 key 以
  `host:provider-failure:` 开头的 `error` Timeline 条目，再写 `lastError` 与 `turn_failed.error`；
  条目身份在重试间稳定。原生声明仍在重试的诊断不作为最终失败原因
  （[ADR-144](../decisions/providers/adr-144-provider-error-reporting.md)，展示策略已由
  [ADR-185](../decisions/providers/adr-185-native-provider-failure-details.md) 修订）。
- 会话启动前就确认 Provider 自身未登录时，adapter 返回 `AgentSessionError::SignInRequired`：RPC 错误码为
  `provider_sign_in_required`，排队输入的失败说明、Provider 快照与额度页给出同一条登录提示。
  排队输入仍按启动重试处理，因为钥匙串可能稍后解锁。目前由 Antigravity 上报。
- 启动原生进程失败时，按操作系统错误区分“程序不可用”和“Host 资源不足”：文件描述符、进程数或内存耗尽
  （`EMFILE`、`ENFILE`、`EAGAIN`、`ENOMEM`）返回 `AgentSessionError::Failed`、分类为 `HostResources`，
  不说明程序是否已安装；其余启动错误仍是 `Unavailable`。可用性探测本身要启动进程的 adapter
  遇到资源不足时应让 `is_available` 返回错误，目录条目记为 `error` 而不是 `unavailable`；目前 Pi 这样处理
  （[`spawn_failure`](../../crates/provider/native/src/diagnostics.rs)）。
- 订阅额度拒绝只在轮次最终失败、没有后续排队输入且有可恢复身份时产生接力提示。优先使用
  adapter 上报的拒绝窗口。没有重置时间时，在关闭前限时读取该 Session 的用量，沿用账号退避，
  不用 Host 登录替代。多个适用窗口同时耗尽时取最晚的有效重置时间。仅有通用限流或余额错误时，
  必须有已耗尽的适用窗口佐证。用量预警、上下文过长及原生重试不触发接力。
  Agent 只保存中断标识、可选窗口简称与重置时间，不保存账号读数。新输入开始或原生自主轮次开始后，
  该标识失效。接力在 Agent 的串行输入通道内再次核对标识并要求空闲，避免打断手动输入
  （[ADR-1034](../decisions/workspace/adr-1034-quota-resume.md)）。
- Codex 每次声明正在重试（`error` 通知的 `willRetry` 为真）时，adapter 提交一条 key 以
  `host:provider-failure:retry:` 开头的 `error` Timeline 条目，因此与最终失败条目一样在历史重写时保留。
  说明取脱敏后的 `error.message`（Codex 的重试进度），加上已识别分类的固定说明和“正在自动重试”；
  它不写 `lastError`，不改变轮次状态，恢复后留在聊天里。重试原因只在 `additionalDetails` 中，
  该字段仅用于细化流中断这类宽泛分类，不展示也不进日志
  （[`retry_notice`](../../crates/provider/native/src/diagnostics/failure.rs)）。
- 原生失败说明只取明确的错误字段：检查上限 32 KiB，原因上限 3072 字节，脱敏凭据与 URL；
  最终消息不超过 4096 字节且不含控制字符。日志只记录结构化事实，`Failure` 的 `Debug` 不输出说明
  （[ADR-185](../decisions/providers/adr-185-native-provider-failure-details.md)，延续
  [ADR-162](../decisions/providers/adr-162-codex-error-details.md)；Pi thinking 拒绝的专用说明见
  [ADR-211](../decisions/providers/adr-211-pi-next-turn-reasoning-controls.md)）。
- Codex 的 `userPromptSubmit` hook 拦下（`blocked`）或中止（`stopped`）提示词时，原生轮次仍以
  `completed` 结束且不含任何条目。适配器读取 `hook/completed`，把这一轮报告为失败，失败说明取 hook
  自身的输出并按上一条的规则截断与脱敏；其他 hook 结果不影响轮次
  （[`hooks.rs`](../../crates/provider/codex/src/hooks.rs)）。

## 原生 TODO

- 所有 Provider 使用同一 Timeline `todo` 完整快照：`items` 中保留文本、完成标记、可选原生 ID、
  `pending` / `in_progress` / `completed` 状态与 active form。空列表明确清空；没有快照不改变状态。
  原生程序拥有任务与写入行为，Ait 只投影和展示，不创建通用 TODO 工具或另建任务数据库
  （[ADR-277](../decisions/providers/adr-277-provider-todo-snapshots.md)）。
- 原生接入：Claude 的 TodoWrite 与 TaskCreate/TaskUpdate/TaskList、Codex 的原生 plan、
  OMP 的 phases、DSH Host 的 `todo/write`、Pi 官方 TODO 扩展的成功 `todo` 结果
  `details.todos`（保留 ID，失败不更新）；OpenCode、MiniMax 与 DSH ACP 的标准
  `sessionUpdate:"plan"` 复用 `provider-native::todo::snapshot`。共享转换和 OMP 映射上限为 1024 项、
  单项文本 8192 字节、序列化后 128 KiB；超限或无效状态按原生协议错误处理。
- 客户端兼容原生工具 `TodoWrite` / `todo_write` / `update_plan`，保留进行中状态与 active form；
  不对 Provider 名称设展示白名单。新私有协议需要 adapter 明确映射，不能把任意扩展或普通文本
  当成规范任务事件。未安装任务扩展的 Pi、未上报任务的 Antigravity 不显示 TODO。
- composer 的共享胶囊轨道在非空快照后显示 `TODO 已完成/总数`，点击打开任务卡片；
  宽屏为 popover，紧凑屏为 sheet。卡片只读、完整换行显示任务文字，清空后移除胶囊。
  已加载的旧历史窗口不回写当前任务；切换 Timeline epoch 会清除失效任务。
- Timeline 页响应的可选 `taskSnapshot` 独立携带当前任务与 epoch、源序号，从同一持久投影读取；
  `null` 表示该代尚无 TODO，省略字段表示旧 daemon。任务早于当前聊天页时仍可恢复，旧响应不覆盖
  已接收的更新快照，不增加独立数据库或原生会话读操作。
- 大型旧 TODO 与其所在聊天页重复后可能超出既有 900 KiB 响应预算：优先返回完整快照；必要时
  使用 `{epoch,seq,entrySeq}` 引用同页的规范 TODO，客户端验证后读取该行。若超大 TODO 与另一条
  独立大记录无法同时装入响应，仅省略可选快照，继续允许读取历史页，不把省略误报为无任务。

### 原生结构与卡片呈现

| 原生来源                                          | 实际任务结构                                     | Ait 卡片                                                                                                         |
| ------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Claude TodoWrite、Codex plan、ACP、DSH todo/write | 有序的文本和状态列表；任务文本可以含编号或多行   | 保留源顺序、编号和多行正文，状态图标独立展示                                                                     |
| Claude TaskCreate/TaskList                        | 有原生 ID 的列表；依赖不是父子树                 | 保留原生列表和创建顺序，不按字符串 ID 排序或生成依赖树                                                           |
| OMP phases                                        | `phase.name → phase.tasks[]`，不是递归任务树     | `group:{id,title}` 保留阶段，阶段标题显示进度，任务缩进并使用阶段序号；完整 phases 优先于只含未完成项的 reminder |
| Pi 官方 TODO 扩展                                 | `details.todos:[{id,text,done}]`                 | 保留 ID 身份与完成状态，界面按任务顺序编号，复用同一卡片                                                         |
| 兼容工具                                          | 成功的 TodoWrite/todo_write/update_plan 完整输入 | AGY、Pi、ACP、OpenCode 转成同一规范快照；未知或失败工具不更改任务                                                |

文本中显式的 `1.`、`1.1`、`1.1.1` 编号进入对齐的序号栏；只有对应父编号同在列表中才缩进。
不把日期、任意 ID 或一段多行文字猜成可独立完成的子任务。原生字符串保留在快照中，展示处理不改写存储。
无显式文本编号时从 1 开始编号；ID 可能是 adapter 的零基内部身份，不能直接解释成展示序号。
界面使用 Ait 的 muted/foreground 字体、等宽序号栏、共享状态图标和间距，不给每行增加独立卡片边框。

原生格式依据：[ACP v1 plan](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/agent-plan.mdx)、
[OMP TODO 工具](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/tools/todo.ts)、
[Pi 官方扩展示例](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/todo.ts)。
DSH 以安装包 `@deepseek-ai/dsh-tool-todo` 的 `todo/write` 日志契约为准。

## 后续提示词建议

- Provider 为刚结束的轮次预测的下一条用户提示词经 `AgentTurnEvent::PromptSuggestion` 上报，
  运行时写入 `runtimeInfo.extra.promptSuggestion`，下一轮开始时清除；它不进入 Timeline，
  Provider 再次上报运行时信息时保留（[ADR-327](../decisions/providers/adr-327-provider-prompt-suggestions.md)）。
- 只有 `AgentSessionSpec.prompt_suggestions` 为真时 adapter 才向原生程序索取预测，因为每条预测是一次额外的
  模型请求。运行时在会话启动时判定：交互式启动、非内部会话、Agent 不是由其他 Agent、定时任务运行或 Bot 启动，
  且 daemon 总配置 `promptSuggestions`（缺省开启）与对应 Provider 的 `providers.<id>.promptSuggestions`
  （缺省继承主机配置）均未关闭。
- 不展示的预测直接丢弃，不使会话失败：被后续轮次取代、由定时任务发起的轮次、失败或取消的轮次、
  设置已关闭、空文本、超过 2000 字符或含控制字符。
- 只有声明 `supports_prompt_suggestions` 的 adapter（当前为 Claude Code 与 Codex）产生预测，并在 Provider
  快照中发布 `supportsPromptSuggestions`；其余 Provider 不显示建议，Ait 也不用其他模型替它们生成
  （[ADR-995](../decisions/providers/adr-995-codex-prompt-prediction.md)）。
- Claude Code 需要初始化请求的 `promptSuggestions` 与环境变量 `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true`
  同时存在；它在对话不足两轮回复、提示缓存未命中或预测未通过自身过滤时不发出，因此并非每轮都有结果。
  环境变量只跳过它的用户设置和未采纳退避，不跳过下列条件：规划模式、有待确认的权限请求、限额状态为拒绝，
  以及该请求按额外用量（overage）计费（Claude Code 2.1.331）。按模型计费不同，同一账号可能一个模型有建议、
  另一个模型始终没有。
- Codex 通过原生 `thread/sample`（`effort: "low"` 与 `composer_predictions` 来源标记）在原线程上异步采样，
  复用同一模型和提示缓存、不修改对话历史也不执行工具，计入用户的 Codex 套餐但不进入 Ait 的逐轮用量账本；
  新轮次开始时发 `thread/sample/cancel` 取消在途采样，旧版不支持该方法时在该进程内静默停用。规则见
  [Codex 规格](providers/README.md#codex)。
- 客户端在草稿为空且没有活动轮次或在途提交时，用建议的首行代替输入框占位文字；桌面按 Tab、紧凑布局点按「使用建议」
  把完整建议填入草稿，不自动发送。桌面不另起提示行：输入框有焦点时（失焦时 Tab 到不了输入框），建议文字末尾同一行跟一个
  装饰性的 Tab 键帽，该行放不下或被输入框裁掉时不显示，读屏仍只读占位文字。
  主机总开关或对应 Provider 开关关闭时，客户端立即不再展示已保存的建议。Provider 设置详情仅为
  `supportsPromptSuggestions` 为真的 Provider 显示独立开关。其他 adapter 上报同一事件后无需客户端改动。

## 主机系统提示

- daemon 配置 `appendSystemPrompt`（**设置 → 主机 → 系统提示词**）是主机追加给 Agent 的系统提示。运行时在会话
  启动时读取它，去除首尾空白后接在 Agent 自己的 `systemPrompt` 之后（中间空一行）；Agent 没有自己的系统提示时，
  它就是会话的系统提示。空文本表示没有。
- 文本只进入本次启动的原生运行时设置，与 daemon MCP 注入同属会话私有的启动覆盖层
  （`agent_manager::mcp::LaunchOverlay`）：不写入 Agent record、持久句柄或 Timeline，因此恢复、重启或导入
  都只追加一份，清空设置后下一次启动不再携带。
- 会话在整个存活期内沿用启动时取得的文本，之后的每次输入与配置更新都叠加同一份：adapter 会把收到的配置与启动
  配置比较，MiniMax Code 等拒绝中途变化的系统提示。设置的修改在 Agent 下一次启动（新建、关闭后恢复、daemon
  重启）时生效。
- 只有声明 `supports_system_prompt` 的 adapter 的会话才追加，当前为 Claude Code、Codex、OpenCode、Oh My Pi 与
  MiniMax Code；Pi、DeepSeek Harness 与 Antigravity 拒绝系统提示，它们的会话照常启动且不带该文本。
- 不追加的会话：只读历史的启动（不运行轮次）和内部会话（Bot 自己的隐藏会话只使用 Bot 的指令）。标题、摘要等
  元数据生成与 BTW 侧会话不经过该启动路径，同样不带该文本。访客在共享工作区创建的 Agent 与其他 Agent 一样追加。
- 系统提示合计不超过 64 KiB（各 adapter 共同接受的上限）且不含 NUL。主机文本自身超限或含 NUL 时不追加；
  与 Agent 自己的系统提示合计超限时保留 Agent 自己的、不追加主机文本。两种情况都只记录告警（不含文本内容），
  会话照常启动。
- 决策过程见 [ADR-1055](../decisions/providers/adr-1055-host-system-prompt.md)。

## 技能与 MCP 注入

- `ait-orchestration` Skill 编译进 provider。daemon 启动时先恢复事务，自动分发开启时按保存的
  selection（缺省 `all`）只新增和更新、不删除；失败记录告警并继续启动
  （[ADR-129](../decisions/providers/adr-129-provider-owned-skills.md)、
  [ADR-199](../decisions/providers/adr-199-bundled-skill-distribution.md)、
  [Skill 手册](../operations/agent-skills.md)）。
- daemon MCP 只在交互式打开会话时注入，且仅限声明 `supports_agent_mcp` 的 adapter；当前内置 adapter
  全部声明，各自的交付方式见 [MCP 手册](../operations/mcp.md#provider-自动注入)。注入配置只进入
  原生运行时设置，不写入 record 或持久句柄；策略在会话打开时读取，用户自定义的 `ait` 项优先于 Agent 令牌
  （[ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md)、
  [ADR-232](../decisions/providers/adr-232-agent-mcp-session-delivery.md)、
  [ADR-320](../decisions/providers/adr-320-antigravity-agent-mcp-over-acp.md)）。
- 普通 Agent 的每次会话打开都签发一个只指向该 Agent 的令牌，由会话的绑定持有，绑定释放（关闭、归档、打开失败、
  daemon 退出）即作废；API 只在 `/mcp/agents` 接受它，并以令牌所属的 Agent 为调用者
  （[ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md) 已由
  [ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md) 修订）。
- Bot 会话与 Bot 子树改用作用域凭据并覆盖用户的 `ait` 项；Bot 会话不受 `injectIntoAgents` 控制，
  无法交付时移除 `ait` 项而不回退到普通 Agent 的令牌。带访客分享标签的 Agent 一律移除 `ait` 项
  （[ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md) 已由
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 修订；
  [ADR-208](../decisions/daemon/adr-208-workspace-share-guests.md)）。
- MCP 配置不得出现在原生进程参数中；Claude 的 `--mcp-config` 只接收 transport 持有的私有临时文件
  路径（[ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md)）。

## 会话导出

- 上下文详情中的导出入口读取整个已保存 Timeline，而不是当前 UI 页。选择 Markdown/HTML，以及
  全部持久条目或仅用户/助手消息和语音转写；消息正文、持久 host/result cards 和附件引用保持可读。
  不包含尚未保存的 UI 状态，不自动抓取附件，也不是原生 OMP HTML 或 DSH ZIP 导出。
- 新增类型化 `agent.timeline.export.request`、`agent.timeline.export.cancel.request` 和 SDK 方法。
  `agentTimelineExport` 同时要求两个协商方法；旧 Host 不发请求，旧客户端仍读取原有消息。
  独立读取 canonical entries/progress 的事务快照，不刷新 Provider、不创建 writer、不发送输入、
  不打断活动轮次；完整分页超过 20,000 行或 16 MiB 时明确失败，不静默截断。
- Provider 通过类型化 Completion 交接已生成的匿名文件，API 复用 Files 一次性 grant 与现有
  visitor/download 授权。客户端实际接收与 receipt 一致的字节后才完成；浏览器只报告交给下载器，
  不能冒充已写入磁盘。取消/到期/失败释放文件，artifact 丢失不得自动重新导出。
- 接口、内部所有权、HTTP 限定 CORS 扩展及各平台完成语义见
  [ADR-239](../decisions/providers/adr-239-persisted-timeline-export-downloads.md)；
  原生手机和打包桌面验证限制见 [task26 记录](../archive/plans/pr612-split/task26.json)。

## 账号用量

- Host 用量缓存归 `AgentManager`，账号身份是只在内存比较的 SHA-256 摘要。整个 Host 最多四路原生查询，共用
  25 秒截止时间（[ADR-119](../decisions/providers/adr-119-native-account-usage-and-codex-speed.md)
  的缓存策略已由 [ADR-167](../decisions/providers/adr-167-account-scoped-successful-usage.md)、
  [ADR-219](../decisions/providers/adr-219-shared-account-usage-cache.md) 修订）。
- Host 快照在其 Provider 有活动（调用开始、请求用量、调用结束）或某个窗口的重置时间已过之后才算过期。
  过期的快照只回答 5 分钟，未过期的回答 30 分钟；此后的读取等待新查询，凭据源可验证时同时到达的读取共用一次，手动强刷随时查询。
  会话快照只保留 5 分钟。失败的读取按连续失败次数退避，60 秒起每次翻倍，最长 15 分钟且不超过快照的保留时间，
  强刷可提前重试。
  读取方不能靠提高读取频率取得更新的数据：中心每 5 分钟读取一次，查询次数由 Host 自己的活动决定
  （[ADR-310](../decisions/providers/adr-310-activity-driven-account-usage.md)）。
- Codex 用量查询进程在上游限流后保留；其他拒绝、传输失败、超时和取消丢弃进程，下次读取时重建。
- 错误报告的有效未来 `nextRefreshAt` 暂停同账号轮询，最长一小时；Runtime 在收到报告时转为
  单调时钟截止时间，普通读取和手动强刷均遵守，账号或凭据源变化仍先隔离历史。
  截止时间之后，非强制读取还要等失败退避结束。
  Claude HTTP 429 显示明确的临时限流错误，按 `Retry-After` 秒数或 HTTP 日期等待；缺失、无效、
  零或过期值至少等待六十秒，最长一小时。同账号 `lastSuccessful` 保留原成功时间，正常报告的
  `nextRefreshAt` 不限制强刷（[ADR-285](../decisions/providers/adr-285-account-usage-retry-delay.md)）。
- Claude 用量 GET 使用原生客户端格式的 `User-Agent` 和 JSON 请求头，版本来自有界的
  `claude --version`，同时标明 Ait 调用者；版本读取失败时只发送 Ait 标识，不猜测 CLI 版本。
- 客户端设置中每台 Host 的 Usage 页显示该 Host 的套餐用量、用量历史和本机显示偏好。
  桌面底部状态栏的用量摘要跟随左侧监控所选的 Host，点击打开该 Host 的 Usage 页。
  主机离线、不支持用量查询或切换后尚无数据时隐藏摘要，不显示其他主机的用量。
  紧凑布局的摘要在侧栏底部按钮上方，可在设置中单独选择主机。两种布局都只显示已固定的窗口，全部取消固定即隐藏。
- macOS 状态栏面板按在线 Host 分别展示套餐额度，调用 `provider.usage.list`，不读取调用账本，
  不跨设备相加额度，也不在账号身份未知时合并套餐。最多四路并发读取，每台设备独立回填。普通连接心跳保留进行中的读取。默认按设备分组展示，机器下拉框可筛选单台设备的全部提供方。每分钟读共享缓存，手动刷新强制更新。
  菜单栏只显示 Ait 图标；供 Widget 展示的固定项按 Host 与 Provider 身份持久保存，设备离线时不静默切换到其他账号。未知、失败、重置后未更新的
  额度不作为零或满额展示。快照五分钟未更新即失效，Widget 的实际重绘由系统调度；Widget 无网络或凭据。
  签名与共享快照边界见 [ADR-333](../decisions/clients/adr-333-macos-usage-tray.md)。

## Harness 用量账本

- 每台 Host 在 `agents/usage.sqlite3` 记录调用与请求级 token 用量；请求用量可累加，ADR-052 的
  `AgentUsage` 快照仍是替换值（`lastUsage`、`usage_updated` 不变）。账本经 `UsageLedger` 端口写入，
  失败只记日志，不影响轮次（[ADR-246](../decisions/providers/adr-246-harness-usage-ledger.md)）。
- 桶互斥：`input` 不含缓存读写，`reasoning` 与 `cache_write_1h` 为子集、不计入合计；请求以
  `(agent_id, segment_id)` 幂等，汇总仅在插入生效时更新。
- `usage_status`：每个请求均为 `request` 边界且 `complete`、且至少一个，为 `exact`；无请求或提供方不上报
  token 用量为 `missing`；其余为 `lower_bound`。失败、取消或被中断的调用至多为 `lower_bound`。
  只存提供方报告的费用。
- `calls` 与 `requests` 保留 90 天，`daily_usage`（UTC 日）无限期；不含文本、路径或凭据，不进入 Hub outbox。
  Host 汇总查询为 `provider.usage.ledger`，客户端按 `features.providerUsageLedger` 协商，在该 Host 的 Usage 页
  按 24h、7d、30d 显示合计、每日 token 与按提供方、模型、日期的明细。
- `agent.statistics.get` 按 Agent 只读权限查询当前活动 Session，客户端按 `features.agentStatistics` 协商。
  查询发往持有会话的现有 lane。没有活动会话时返回空统计，不新建 lane 或恢复原生会话。
  适配器随请求报告可用计数和生成区间，运行时记录 Host 观察到首段文字的耗时。
  会话统计只保留在内存，复用请求用量事件，账本格式和查询范围不变。见[聊天统计](usage.md#聊天统计)和
  [ADR-1171](../decisions/providers/adr-1171-agent-chat-statistics.md)。

## 测试归属

- 按断言的行为确定测试归属。协议、发现、执行、权限、原生历史、恢复与回退测试放在
  [所属 adapter](../../crates/provider/) 的模块旁。共享工具归 `crates/provider/native`，运行时归
  `crates/provider/runtime`。daemon 只测宿主生命周期、传输和跨能力组合
  （[ADR-179](../decisions/providers/adr-179-provider-owned-tests.md)、
  [ADR-249](../decisions/providers/adr-249-omp-adapter-crate.md)、
  [ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。
- stdio JSON 行协议的 adapter 可用 `provider_native::replay::StdioPeer` 回放真实 CLI 的录制：录制文件
  （`ait-stdio-replay` NDJSON，按启动序号记 `spawn`、`stdin`、`stdout` 原样帧）归所属 adapter crate，
  由默认忽略的录制测试驱动真实 adapter 对真实 CLI 生成。Codex 使用只含凭据副本的隔离配置，
  样本放在 `tests/fixtures/replay/`。Antigravity ACP 的[样本](../../crates/provider/antigravity/src/tests/fixtures/acp-native.ndjson)随 adapter 测试保存。
  回放离线运行，adapter 发出与录制不符的帧（除请求 `id` 与 `{{any}}` 外逐值比较）即失败。
  其余场景仍用手写假 CLI（[ADR-298](../decisions/providers/adr-298-provider-stdio-replay-transcripts.md)、
  [操作说明](../operations/provider-replay.md)）。
- 需要多个真实 adapter 与真实运行时协作的装配测试归 `crates/provider/builtin`，经 `provider::testing`
  读取装配结果；运行时测试用桩 adapter 验证目录与容器行为，adapter 自身的端口值在该 adapter 的测试中断言
  （[ADR-270](../decisions/providers/adr-270-provider-crate-family.md)）。

## 各原生适配器的特有约束

只关乎单个 adapter 的规则在 [`providers/`](providers/README.md)，Oh My Pi 另有[完整规格](providers/omp.md)。

## 原生命令对应宿主配置

adapter 可通过 `AgentSession::command_config_patch` 将归属已确认的 slash 命令转换为配置补丁。
runtime 提供最新持久配置，复用 configure 校验、持久化和快照发布，命令收据保持幂等，不生成
普通用户消息或中断当前回合。返回 None 时继续原有带外执行路径；见
[ADR-308](../decisions/providers/adr-308-omp-host-orchestration.md)。
