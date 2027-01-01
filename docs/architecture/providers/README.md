# 各 Provider 的现行规格

本目录存放只关乎单个 Provider adapter 的规则。所有 Provider 共同遵守的契约、运行时与装配见
[Provider 规格](../provider.md)；这里的规则只陈述现状，决策过程见所引 ADR。

规则较多的 adapter 有自己的页面，其余直接写在本页：

- [Oh My Pi](omp.md)

## AIT Agent

- `ait-agent` 在 daemon 中运行 Rust 版 `pi-embedded`，由 `pi-ai` 按连接类型调用模型。
  adapter 直接消费 `pi-agent` 事件。三个依赖固定在同一修订。外部 Pi 的命令、凭证和历史各自独立
  （[ADR-1040](../../decisions/providers/adr-1040-embedded-ait-agent.md)）。
- 同一主机的 AIT Agent 可以保存多个具名连接。每个连接独立保存类型、地址和密钥，选择器按连接名称分组。
  OpenAI Chat Completions、OpenAI Responses、DeepSeek、Anthropic Messages 和 Google Gemini 可自动发现或手动指定模型。
  Azure OpenAI Responses 手动指定部署名，Vertex AI Express 和 Bedrock ConverseStream 使用 API Key 和手动填写的模型 ID。
  `refresh` 仅接收连接 UUID，重新拉取并原子替换该连接的模型列表。失败时沿用本地列表。
  模型目录读取、会话启动和恢复都不额外请求列表。连接文件位于数据目录的 `agents/ait-agent/connections.json`。
- 自动发现的模型以连接 UUID 和上游模型 ID 派生稳定的本地 UUID，列表顺序变化不影响已选模型。
  首个手动指定的模型保留原连接 UUID，其余模型以相同规则派生。第一个模型作为默认值。
  已选模型失效后必须重新选择，不能自动切换到另一模型或供应商。
- 适配器按协议、连接地址和模型 ID 查询 Pi 内置目录，通过 `thinkingOptions` 暴露可用的推理等级。
  无法确认等级时隐藏选择器。默认值不携带推理参数，显式选择由 `pi-ai` 映射到请求。
  每轮开始时校验并固定等级，工具调用沿用本轮选择。切换模型时，输入栏通过已有的
  `agent.config.apply` 同时清除不兼容的等级。
- 上下文窗口优先采用连接返回的容量，其次取 Pi 目录中同名模型的最小容量，未知时使用 32,768 tokens。
  自动压缩和 `/compact` 由 Pi 保留最近一轮并记录摘要，完整历史仍在检查点中。
  摘要使用同一模型的默认推理设置，禁用工具，与普通请求共享每轮 32 次的上限。
- 每个会话按 UUID 取得独占文件锁。活动轮次恢复同一目录下 `sessions/<uuid>.json` 的检查点，
  核对会话 ID 和工作目录。完整消息、压缩边界、工具阶段和会话状态变化时原子落盘。
  工具开始执行前必须写入执行标记，取得结果后再写入结果。流式增量、进度和用量通知仅更新内存，
  下一次写入包含累积用量。没有恢复状态变化的轮次结束通知不单独写盘。
  重启后沿用主机已保存的时间线，Pi 检查点只负责恢复模型上下文。打开历史不抢占写入者。
  中断后保留已记录的工具结果，补齐缺失结果并标明不确定性，
  不重新提交上一轮输入或审批。下一次用户输入开始新一轮。
- 新建工作区选中内嵌 Agent 时，只提供本地目录和项目支持的普通工作树。已有沙箱或只读偏好时，
  先要求用户明确选择位置，并为其他 Provider 保留原偏好。工作区的操作系统隔离与 Agent 的只读工具模式独立。
- 每轮从工作区根目录读取 `AGENTS.md`，按模型窗口限制长度。项目规则沿用文件工具的路径检查，
  不改变权限模式或代替审批。摘要请求不包含项目规则，压缩后的对话使用当前规则。
- 对话与摘要失败时，适配器只向运行时传递错误分类、HTTP 状态和固定提示。
  同为 HTTP 429 时，明确的额度耗尽信息优先于限流提示。
- `plan` 只注册 `ls`、`find`、`read_file`、`search_files`。模型可回答问题或提出实施和验证计划。
  旧会话的 `read-only` 解析为 `plan`，不再单列。
  默认 `review` 逐次审批文件修改和 Bash 命令。`acceptEdits` 自动批准文件修改，Bash 仍逐次审批。
  仅 `yolo` 声明为无人值守模式，文件修改和 Bash 均免确认。客户端切换快捷键跳过该模式，
  新建会话和分叉都不继承它。自动批准只作用于当轮已知工具，沿用 Pi 的审批记录和中断恢复流程。
  文件工具使用工作目录句柄，遍历时排除受保护路径和符号链接。
  分页读取返回整份文件的版本。局部替换要求原文唯一匹配，审批后按完整版本校验并原子替换。
- Bash 需要审批时展示完整命令和工作目录。运行命令时在项目根目录启动主机 Bash，使用主机用户权限，
  可访问项目外的文件和网络。退出、取消或超时会终止该进程组。要求 OS 写入隔离的工作区拒绝启动。
  详见 [AIT Agent 操作说明](../../operations/ait-agent.md)。

## Claude Code

- 交互恢复校验会话 UUID、常规文件和首个主链工作目录。只有带新建标记且尚未写入的会话允许缺少文件。
  最近窗口用于补充用量、任务和已验证的子任务信息。恢复不了这些展示信息时仍可继续发送。
- 时间线从 JSONL 文件末尾分块倒读，以字节位置和边界摘要续读。通常每页读取 100 条记录或 4 MiB，
  工具结果与对应调用一起读取。完整导入和显式检查仍受 128 MiB 和 65536 条记录限制。
  最多保留 512 条非 UUID 客户端输入映射，优先保留近期输入，较早的消息可由原生 UUID 标识。
- 会话回退（`conversation`）定位原生 `user` 记录、已吸收的 mid-turn steer（`attachment` 中
  `queued_command` 的 `source_uuid`）或持久化的有界提交锚点（`promptAnchors`，上限 64，在原生回显或
  `command_lifecycle` 确认后移除），把目标之前的主链前缀分叉为新会话并重映射 `queued_command.source_uuid`；
  前缀停在未闭合的 `tool_use` 或活跃尾部时补写中断 `tool_result` 与合成收尾 assistant（回放时隐藏）以保持分叉可恢复。
  文件回退（`files` / `both`）对非原生消息仅在目标之后无工具调用时视为无变更，或在首次 `tool_use` 前存在带
  `file-history-snapshot` 的后续 `user` 记录时复用该检查点，否则拒绝而不误报成功（`rewind.rs`）。

## DeepSeek Harness

- DeepSeek Harness 默认启动原生 Web Host；仅在 `AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT=acp` 时使用
  ACP；两种模式都接受 Ait 每会话 MCP，原生 Host 经 `--patch` 叠加层、ACP 经 `mcpServers`
  （[ADR-232](../../decisions/providers/adr-232-agent-mcp-session-delivery.md)；[ADR-082](../../decisions/providers/adr-082-deepseek-harness-native-host.md) 取代
  [ADR-067](../../decisions/providers/adr-067-deepseek-harness-acp.md) 的默认传输；
  [DSH 手册](../../operations/deepseek-harness.md)）。
- DSH 非活动历史、导入检查与只读预览仅使用 `session/list`、`session/projections`、
  `session/events`（旧版 Host 为 `session/page`）的非激活读取；固定截面分页游标绑定 provider/原生 ID/cwd/throughSeq，
  缺失权威投影时失败而不回退 follow。类型化 `provider.sessions.preview.get` 由快照
  `supportsSessionPreview` 逐 Provider 广告，浏览不创建或激活原生写入者
  （[ADR-240](../../decisions/providers/adr-240-dsh-inactive-history-preview.md)）。
- 已登记 Agent 的时间线沿用固定截面和分页校验。取得可展示内容即可返回，工具结果缺少对应调用时
  继续向前取页。翻看旧消息无需另行查找最新活动状态。交互恢复沿用原生订阅。
- 原生 Host 支持会话回退（仅 `conversation`），ACP 传输不支持。回退调用 `session/fork`，把所选用户消息
  入队事件之前的事件前缀复制为新会话，原会话不变；新会话须与该前缀逐事件相同，否则失败。前缀必须结束在
  回合之外且收件箱为空，因此运行中追加或排队的消息、同一回合认领的第二条及以后的消息不能作为目标。
  Host 没有该端点时回退失败。根会话的 `parentSessionId` 只表示分叉来源，不作为父会话上报，分叉出的会话
  与普通会话一样可刷新、导入和恢复（`native/rewind.rs`）。

## OpenCode

- 0.4.0 起只支持 OpenCode 2.x，最低 2.0.25。通过官方 `opencode acp` 运行，
  新进程在共享数据库初始化期间串行启动。使用 CLI 管理的凭据时，配额查询通过 `opencode auth export` 读取，
  不再回退到 `auth.json`。版本检测见 [launcher.rs](../../../crates/provider/opencode/src/launcher.rs)。
  已验证归属的子会话可只读核对 V2 持久终态，以修复遗漏的完成通知
  （[ADR-237](../../decisions/providers/adr-237-opencode-child-terminal-readback.md)）。
- ACP 的 `session/load` 仍传输整段会话。交互恢复只提取输入、压缩标识和子任务关联。
  回放时仅目标会话的内容更新续期等待，其他控制请求沿用原有期限。时间线按原生条目键向前取页，
  每次保留最多 100 条 ACP 展示记录。长会话结算只发布已确认的新轮次，不用局部结果替换整段时间线。
  原生输入与客户端消息的映射最多保留 4096 条，优先保留当前轮次及最近的原生输入。
- OpenCode 2.2.0 及以上且 ACP 提供历史加载与会话列表时支持会话回退（仅 `conversation`）。ACP 的
  `session/fork` 只能复制整个会话，因此截断由一次固定的
  `opencode api --standalone session.fork`（带 `before`）完成：该命令自带的私有服务随命令结束，不使用用户的
  后台服务，并在 Agent 的 confinement 与 Workspace 下运行。这是 ACP 之外唯一的原生写入，没有通用请求入口。
  目标由 adapter 从 ACP 重放的历史中选定，只接受用户消息。分叉会话的
  消息 ID 全部更新，其余内容须与所选消息之前的行逐行相同，否则删除分叉并失败。分叉是顶层会话，不是
  子 Agent（`rewind.rs`、`launcher.rs` 的 `fork`）。

## Codex

- 助手回复中独占一行的 `visualize` 引用由客户端 Markdown 层解析，Timeline 保留原文。
  客户端通过 Host 文件接口读取工作区或 `~/.codex/visualizations/<线程>/` 下不超过 1 MiB 的 HTML，
  复用文件预览的隔离环境，仅支持自包含内容。交互状态只在当前预览内保留，不回传给模型。
  其他位置或无法预览的文件显示为链接。
- 显式选择目录内的模型时，按会话账号下该模型的 `supportedReasoningEfforts` 校验思考等级。
  只换模型而不给等级时，已保存的等级沿用到提供它的新模型；新模型不提供时，运行时改存为该模型的
  默认等级，不拒绝这次换模型（对所有 Provider 生效）。与模型一起显式给出的等级仍按上述规则校验。
  未指定模型或隐藏模型不在目录里时，`persistent` 等内置等级由 Codex 解析。
- OpenCode、DeepSeek Harness、MiniMax Code 与 Antigravity 在创建、恢复会话或开始轮次时，遇到所选
  模型不提供的思考等级（例如沿用自另一个模型的等级）不拒绝，会话按该模型自身的等级运行，
  `runtimeInfo.thinkingOptionId` 给出实际等级；模型不存在等其他选择仍然拒绝。DeepSeek Harness 与
  Antigravity 的选择校验（修改配置、应用预设、带等级覆盖的恢复）仍拒绝这样的等级；显式恢复时，
  已保存而非本次指定的等级不阻止恢复。
  自定义等级须在预检和会话的模型目录中均有声明，未指定模型时按目录默认项校验。
  只读历史保留原生等级，不依赖当前账号仍能选择它。启动、恢复和 `thread/settings/updated`
  返回的实际等级用于运行状态，不覆盖用户给下一轮保存的选择。
  （[ADR-034](../../decisions/providers/adr-034-agent-config-session-events.md)）
- Codex CLI 0.177 起，加载项目指令有独立的 5 分钟预算。启动、恢复、派生普通线程时给原生加载
  留出这段时间。临时线程、禁用项目指令的请求和其他 RPC 仍使用 20 秒超时。
- Codex 历史优先读取 `thread/timeline/list`，只在 `-32601` 或精确的 unknown-variant `-32600` 时
  回退 `thread/read`，其他错误保持可见
  （[ADR-191](../../decisions/providers/adr-191-codex-native-realtime-voice.md)，历史限制已由
  [ADR-192](../../decisions/providers/adr-192-codex-incremental-history-projection.md) 修订）。
  [ADR-1062](../../decisions/providers/adr-1062-codex-on-demand-history.md) 取消会话累计展示字节限制。
  已登记 Agent 的交互恢复设置 `excludeTurns: true`，展示历史[按需分页加载](../provider.md#时间线与历史投影)。
  读取前核对线程 ID 和工作目录，每次请求最多 100 行。纯元数据页和跨页语音关联可能需要继续读取。
  单次窗口或完整回放仍限制为 32768 条原生记录和 512 页，独立翻页不累计这些计数。
  交互恢复前先用独立只读连接发现可信子会话；目录读取或校验失败只记录告警，不拒绝主会话恢复。
  查询在原生 writer 恢复之前完成，避免 Goal 已自动续跑后被辅助查询失败中断；只读历史访问不查询子目录。
- app-server 的每条 stdout 行上限 256 MiB（含换行），是出站请求上限 64 MiB 的四倍：`thread/resume`、
  `thread/read` 与历史页把多条输入的内联图片放在同一行，不能沿用 ACP 的 8 MiB，也不能只按单条输入的预算。
  填满上限仍未换行的一行按协议失败并关闭该连接，只有所属会话失败；不丢弃该行后继续读取（`transport.rs`）。
- 后续提示词由 Codex 通过 app-server 原生 `thread/sample` 异步采样给出（`prediction.rs`）。会话以
  `prompt_suggestions` 打开、主线程轮次 `completed` 且没有待回答的权限、问题或计划时，adapter 在下一次
  `service_realtime` 经非阻塞后台请求发 `thread/sample`（带 `expectedTurnId`、客户端预测指令、
  `effort: "low"`、`threadSource: "composer_predictions"`、`turnTrigger: "composer_predictions"` 与
  `responsesapiClientMetadata.generation_trigger = "composer_prediction"`），复用原线程的模型与提示缓存、
  不创建新线程也不执行工具。采样结果在会话仍空闲、未超过 45 秒边界且文本非空、非 `NO_PREDICTION` 时上报；
  新轮次开始或超时发 `thread/sample/cancel` 并丢弃迟到回复。若当前进程以 `-32601` 或 unknown-variant
  `-32600` 拒绝 `thread/sample`，则在该进程内停用采样直到重建传输层
  （[ADR-995](../../decisions/providers/adr-995-codex-prompt-prediction.md)）。
- 停止发 `turn/interrupt`，Codex 中止轮次后才应答并发出终止通知。首次停止得到应答 2 秒后轮次仍未结束时，
  再次停止不再重发请求：adapter 关闭该 app-server，把轮次记为已取消，并撤销它留下的权限请求和子 Agent。
  请求本身因超时或进程退出而关闭连接时同样处理，不再报告为轮次失败。下一条提示词、带外命令或语音会话之前，
  adapter 启动新进程并 `thread/resume` 原线程；恢复失败时会话保持无进程，下次重试（`lib.rs` 的 `retire_turn`、
  `relaunch`）。未轮询的原生输出随进程丢弃。
- Codex 在首个轮次才写入线程的 rollout，此前只有创建它的进程认识该线程。会话在首个轮次开始前把持久句柄的
  adapter 私有元数据标为 `unsavedThread`。只有带该标记的句柄，且 Codex 以精确的
  `thread not loaded: <id>` 或 `no rollout found for thread id <id>` 拒绝时，读取历史才返回空历史并保留标记，
  交互恢复才改用 `thread/start` 新建线程接替，持久句柄随之换成新线程 ID。没有标记的线程遇到同样的拒绝仍然失败
  （`native_sessions.rs`）。
- `sleep` 条目（`durationMs`）在实时流和历史回放里都是一行工具调用，摘要为等待时长。失败的
  `commandExecution` 带正数 `exitCode` 时，错误文本为 `Command exited with code <n>`；没有启动的命令
  （`-1`）和其他原生工具仍用通用文本（`provider-native` 的 `tool_detail`）。

## CodexCloud

- `codex-cloud` 复用 Host 的 Codex CLI 和 ChatGPT 登录。每轮通过标准输入提交提示词，按行读取
  `codex exec --cloud --json` 的回复。首次收到 `thread.started` 后，原生线程 UUID 取代草稿的本地标识。
  后续进程只按这个 UUID 续聊，沿用创建时的环境和模型。恢复状态写入 `metadata.cloudBinding`，
  仍可读取旧版 `nativeHandle` 中的对象。Host 重启后，首次续聊前也会核对模型和环境绑定，空草稿仍可更改。
  Timeline 保存本机收到的消息，CLI 不提供历史回放。
  一条完整的助手消息可能只是进度说明，成功还需要本轮完成事件和进程正常退出。
- 模型选择器保留 `Cloud default`，此时由云端选模型。若 `exec` 支持 `--model`，适配器还会在当前目录读取
  `codex debug models` 的可见模型，只在创建线程时传入选中的模型 ID。CLI 目录不保证云端账号有权使用每个模型。
  目录读取失败时仍可使用云端默认值。只有 `exec` 支持 `--effort` 时才展示思考等级，指定模型时还需该模型支持。
- 普通 Workspace 自动模式要求当前目录所属仓库有 GitHub.com 的 `origin`。指定已保存环境时，
  本地目录可以没有 Git 仓库。云端使用自己的 checkout，不同步本地分支、未推送提交或工作树修改。
- super workspace 的成员由 Host 按 Workspace ID 读取登记记录，忽略未登记目录。两种模式都先解析
  所有成员的 GitHub 来源，只发送去除凭据后的仓库名。自动模式从首个成员启动，指定环境模式使用所选环境。
  CLI 只能选一个环境，适配器在同一线程中先用独立一轮要求云端核对并补齐所有仓库，保留已有修改。
  只有回复涵盖全部仓库且每项都有完整的 HEAD 提交号，才发送用户输入和图片。这是云端助手的报告，
  Host 无法独立检查其工作树，也不会修改已发布环境的配置。准备未完成的线程恢复后仍须通过检查。
- 审批和补充输入需要在 Codex 交互客户端处理。断线可能发生在云端接受任务之后，适配器不自动重投。
  停止时先请求 CLI 中断当前轮次；退出或断线本身不能证明远端已停止。

## Oh My Pi

- Oh My Pi 每个会话由一个 `omp --mode rpc-ui` 进程经原生 JSONL RPC 驱动，不经过 ACP；整轮在
  `prompt_result` 加 `session_settled` 或 `get_state.isSettled` 核对后完成，最低版本 18.12.6。
  完整规则见 [Oh My Pi 现行规格](omp.md)
  （[ADR-180](../../decisions/providers/adr-180-omp-native-rpc-provider.md)、
  [ADR-194](../../decisions/providers/adr-194-omp-settlement-reconciliation.md)、
  [ADR-198](../../decisions/providers/adr-198-omp-interaction-progress.md)，均已由
  [ADR-248](../../decisions/providers/adr-248-omp-paseo-native-rpc.md) 修订）。

## Pi

- 已登记会话的保存路径失效时，在对应会话目录按 v3 文件头的会话 ID 和工作目录查找唯一匹配项。
  该查找不读取历史正文。必须恢复的会话缺失或存在多个匹配项时拒绝启动。
- Pi 的模型与 thinking 修改在下一条 prompt 前应用；slash 命令每次请求用临时
  `pi --mode rpc --no-session` 进程探测，不缓存结果
  （[ADR-156](../../decisions/providers/adr-156-pi-native-rpc-provider.md)，已由
  [ADR-211](../../decisions/providers/adr-211-pi-next-turn-reasoning-controls.md)、
  [ADR-219](../../decisions/providers/adr-219-pi-slash-command-discovery.md) 修订）。
- Pi 支持会话回退（仅 `conversation`）：临时 `pi --mode rpc` 进程打开原会话并调用 `fork`，在同一会话目录
  生成只含所选用户消息之前历史的新会话文件，原对话不变；新会话的投影须与该前缀完全相同，否则失败。
  回退到第一条消息之前时 Pi 不写文件，下一条 prompt 以新 ID 创建会话。导入的用户消息以原生条目 ID 寻址；
  实时发送的用户消息在 `messageId` 中记录 Pi 接受 prompt 之前的会话文件长度
  （`native:pi:<turn>:user@<sessionId>:<offset>`），回退时取该偏移之后的第一条用户记录，依赖会话文件只追加。
  中途 steering 的本地投影行（`native:pi:<turn>:steer:<n>`）不带该偏移，仅在历史回放后可按原生条目回退。
  只有当前分支上的用户消息可作为目标；扩展命令处理的输入不能回退，
  扩展可经 `session_before_fork` 否决（`rewind.rs`）。
- 运行中追加输入调用原生 `steer`，文本与图片沿用 prompt 的富输入格式；以 `/` 开头、传入非活动 turn、
  带结构化输出或当前模型不支持图片时拒绝。原生返回 `queued` 或 `handled` 后立即在当前回合投影一行带
  `clientMessageId` 与 `imageSources` 的用户消息，行键按 `steer:<序号>` 区分同一回合的多次输入；
  投影不等待 Pi 原生回显，也不重复处理 Pi 的用户消息事件。明确拒绝把输入交还运行时排队，其余失败关闭会话。
- `abort` 与 `steer` 等涉及活动回合的控制请求等待响应时按到达顺序直接消费原生事件，不写入控制请求的
  有界缓冲；流式输出突发不会因缓冲溢出关闭写入者。`abort` 后仍在 10 秒结算预算内消费事件直到
  `agent_settled`，超时或读取失败关闭会话。
