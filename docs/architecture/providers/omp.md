# Oh My Pi 现行规格

本页列出 `crates/provider/omp` 当前生效的行为规则，供修改 OMP adapter 前核对。规则只陈述现状；
决策过程见 [ADR-248](../../decisions/providers/adr-248-omp-paseo-native-rpc.md) 及其修订的
[ADR-180](../../decisions/providers/adr-180-omp-native-rpc-provider.md)、
[ADR-194](../../decisions/providers/adr-194-omp-settlement-reconciliation.md)、
[ADR-198](../../decisions/providers/adr-198-omp-interaction-progress.md)，crate 边界见
[Provider 规格](../provider.md#边界与装配)，安装和配置见[运维文档](../../operations/oh-my-pi.md)。
行为以 Paseo 的 OMP Provider 为基线，并按真实 OMP 18.18.8 校正；最低支持版本为 18.12.6。

```mermaid
flowchart LR
  A[AgentManager] --> B[OmpClient / Session]
  B -->|JSONL RPC v2 或 v1| C["omp --mode rpc-ui（每会话一个）"]
  C --> D[OMP 原生工具、扩展、MCP 与模型]
  C --> E[OMP 会话 JSONL 与子 Agent 记录]
  B -.只读.-> E
```

## 进程与传输

- 每个会话一个未修改的 `omp --mode rpc-ui` 进程，由 argv 启动，不经过 shell；环境为 daemon
  环境加上 Agent 的私有覆盖，私有覆盖不进入持久配置（`transport`）。模型目录与命令发现各用一个
  `--no-session` 临时进程，完成后关闭（`session::probe`）。
- 启动参数顺序：`--mode rpc-ui --approval-mode <档位> --allow-home`，然后依次是可选的 `--smol`/`--slow`/`--plan <模型>`、
  `--model <provider/id>`、`--thinking <级别>`、`--no-session` 或 `--session <会话文件>`、
  `--append-system-prompt <文本>`（`config::launch_arguments`）。`--allow-home` 防止 OMP 在工作目录为
  `~` 时自动切到临时目录：AIT 会以工作目录为根启动 OMP，而历史读取会拒绝记录 cwd 与工作目录不符的会话。
- 握手：等待 `ready`（默认 20 秒）。OMP 宣告支持 v2 且帧尺寸为 1 MiB / 64 MiB 时，发送
  `negotiate_protocol`，并要求返回 v2；否则留在 v1。随后依次执行 `set_ask_dialog`、
  `set_subagent_subscription`（`events`，被拒绝时退到 `progress`）、
  `set_event_filter`（`events: null`、`messageUpdates: "delta"`）、`get_state`、恢复模型与 Fast。
  OMP 拒绝前三项不算失败（`session::prepare`）。
- `set_event_filter` 让主会话的 `message_update` 只带增量：`message` 缩为 `{role}`，行键与时间取自正在
  流式输出的助手消息的 `message_start`；没有这样的消息时该增量不显示，完整文本仍由 `message_end` 给出。
  不请求时 OMP 每次更新都重复整条已累积的消息，长回复的输出量按平方增长，Ait 读取落后时 OMP 需要暂存积压，
  投递失败即中途退出。旧版 OMP 拒绝该命令或不回显 `delta` 时继续发送完整消息，两种形态得到相同的行；
  `events` 必须显式给出，`null` 表示不按事件类型过滤。子 Agent 事件不经过该过滤（`stream::message_update`）。
- 请求默认超时 60 秒；模型发现中的 `get_available_models` 不设超时，恢复时的同一请求受请求超时约束。
  `rpcTimeoutMs` 同时替换 ready 与请求超时。
- 每条物理 stdout 行上限 64 MiB，超过即关闭连接。v2 分块按身份、顺序、数量（≤256）、单块
  256 KiB、总长 64 MiB 与规范 base64 校验，重组后必须是带 `type` 的 UTF-8 JSON 对象。
  无效 JSON、非对象、无 `type` 和坏分块只记录并丢弃（`framing`）。
- 出站命令行上限 64 MiB。等待响应期间缓冲的帧上限 64 MiB。
- 后台写入（状态核对、用量读取、用户消息身份查询、对话自动回复）失败或超时后，stdin 可能留有半行命令：
  连接作废，不再写入，下一次轮询使当前回合以明确原因失败。
- 关闭进程时先结束 stdin，再向进程组发 SIGTERM，2 秒后发 SIGKILL。意外退出时保留 stderr 末尾
  8 KiB，失败说明引用其中至多 2 KiB 的完整行，并经脱敏。
- 沙箱 Workspace 中，进程受写入 confinement 约束（`sandbox`）。可写：配置根目录（`$HOME/$PI_CONFIG_DIR`
  或 `~/.omp`）、`PI_CODING_AGENT_DIR`（默认 `~/.omp/agent`）与 `$XDG_DATA_HOME/omp`（未设置时
  `~/.local/share/omp`）。其中 OMP 之后会遵从或执行的条目只读：agent 目录（默认的与
  `PI_CODING_AGENT_DIR`）的 `config.yml`、`config.yaml`、`settings.json`、`models.yml`、`models.yaml`、
  `models.json`、`mcp.json`、`.mcp.json`、`.env` 与 `extensions`、`hooks`、`tools`、`plugins`；配置根目录的
  `.env`、`plugins`、`natives`、`python-env`；XDG data 根目录的 `natives`、`plugins`、`python-env`。
  默认 profile 另保护两个根目录下的 `profiles`；命名 profile 的会话不保护 `profiles`
  （ADR-248 第 11 条）。缺少 `config.yml` 时的 `settings.json` 迁移在受限会话中被拒绝，OMP 记录警告后照常运行。

## 模型角色与预设

- 角色目录并发读取公开的 `omp config list --json` 与 `omp models --kind all --json`，合并 OMP 内置角色集、
  `modelTags`/`modelRoles`/`cycleOrder` 以及预设或 `retry.fallbackChains` 引用的自定义角色；推理模型补齐
  `auto` 与 `off` 等级。预设库由 `provider-omp` 实现 `provider-core` 的预设端口，复用按工作目录缓存的角色目录，
  读取原生全局与项目 `modelPresets`，项目同名条目优先且只读。
- 管理界面经统一预设 RPC 保存或删除全局记录，双向投影 `modelRoles`（`modelRole.<role>`）与按角色有序备选模型链
  `fallbackChains`（`modelFallback.<role>`，支持 `provider/model[:effort]`、`provider/*` 通配与 `@role` 别名）；
  使用 OMP 的公开 `config` 命令，不直接编辑用户配置文件，不为元数据启动 RPC 探针。原生库读取失败时显示原因，
  不回退到 Ait 存储。
- 角色选择的模型选项只发送基础 `provider/model` 与 `metadata.efforts`，不逐个展开 `:effort` 选项；
  客户端读取 `provider.features.list` 时展开回具体 `:effort` 选项，保持预设编辑、profile 与 Bot 的取值兼容。
  已保存的 `:effort` 赋值在后端仍解析为具体选项；活动会话的角色快照只含继承、未分配与已选值，不重复模型目录。
  整个目录特性控制在 800 KiB 内，留在 900 KiB RPC 响应预算之下。
- 预设切换复用私有 `--config` overlay，按需生成 `modelRoles` 与 `retry.fallbackChains`：遗漏角色与备选链回继承
  `native`（不写入 overlay），显式 `unset` 写 `null`，默认模型与思考等级随预设一起应用；原生 `model_changed`
  同步更新会话已选模型快照，确保切回原预设默认模型时仍触发切换；会话仍用 `rpc-ui`
  （[ADR-279](../../decisions/providers/adr-279-provider-model-presets.md)，已由
  [ADR-286](../../decisions/providers/adr-286-provider-preset-fallbacks-and-picker-priority.md) 修订）。
- 显式分配 advisor 模型时，同一会话 overlay 同时设置 `advisor.enabled: true`；显式 `unset`
  同时关闭 advisor，`native` 不覆盖原生开关。仅保存预设不改变开关，应用预设或角色选择才生效，
  不改写全局或项目设置；活动轮次沿用当前配置，下一轮按已有重启路径应用。原生目录确认支持开关且
  advisor 模型可解析时，在功能菜单暴露独立的 `advisorEnabled` 开关；手动关闭覆盖自动启用，清空模型
  始终关闭，未分配可用模型时不能单独启用。

## 会话与恢复

- 持久句柄：`session_id` 为 OMP 的 `sessionId`，不写 `native_handle`；metadata 含 `cwd`、
  `sessionFile`、`inputIds`、`empty`、`createdAt`。恢复时仍接受旧句柄的 `native_handle`
  作为会话文件的回退。`inputIds` 按消息时间只保留最新 4096 条；旧句柄中更多的条目在恢复时同样
  只保留最新 4096 条，不使恢复失败。
- 交互恢复只校验文件头、会话身份和工作目录，并从句柄恢复输入关联。当前任务状态来自原生
  `get_state`，不要求先投影历史分支。
- 恢复只传 `--session <文件>`，不传 `--model`：OMP 用会话记录的模型启动。随后若所选模型与当前模型
  不同、且在请求超时内出现在 `get_available_models` 中，则 `set_model`，否则保留 OMP 的模型并
  记录日志；迟到的模型列表作为无关联响应被忽略。
  恢复后 `sessionId` 与句柄不一致视为失败。
- 恢复后的进程在首个 `agent_start` 或本地提交 prompt 之前，不把会话事件当作实时输出；
  已有对话由历史显示。
- 会话启动与切换时，私有扩展通过公开的 `sessionManager.ensureOnDisk` 提前建立原生文件，
  使没有用户 prompt、也没有助手回复的 Goal 在停止后仍可恢复；目标状态仍只由 OMP 写入原生日志。
  缺少该 API 的旧 OMP 仍允许重新打开未写入文件的空 Agent；已提交过输入但会话文件丢失时返回错误，
  不新建替代对话，也不重发输入。
- 模型、推理级别与 Fast 在空闲时用 RPC 原地修改。模式、系统提示或 provider options 变化时，
  在回合之间重启进程：先启动并读取新进程，再关闭旧进程；有会话文件时用 `--session`，并带上
  当前模型、推理级别和 Fast。新进程启动失败时保留旧进程；有待回复的内置命令时拒绝重启。
- 进程意外退出时，当前回合失败并附带退出原因；下一次输入由运行时从会话文件重新启动 OMP。
- 会话回退（仅 `conversation`）用原生 `branch`：临时 OMP 进程以默认设置打开原会话文件（不加载 Ait 扩展，
  带 Agent 的 confinement 与 Workspace），`branch {entryId}` 写出只含所选用户消息之前历史的新会话文件，
  条目 ID 不变，原会话保留。目标须唯一对应一条原生用户 `message` 条目，按 `messageId` 或行键匹配，
  否则在启动进程前拒绝。OMP 19.4 在读到下一行输入后才回复会话切换命令，因此紧随其后发送 `get_state`，
  它同时报告新会话的 ID 与文件。新会话的历史须与原会话截断前的行完全相同，否则失败。
  `fork` 会保留所选消息，不用于回退（`rewind.rs`、`history/cut.rs`）。

## 回合与结算

- prompt 只等待写入完成。OMP 的确认（`response`）表示接纳；确认失败使该回合失败，输入不自动重发。
- 回合只在收到当前 prompt 的关联 `prompt_result` 和 `session_settled` 后完成；`prompt_result`
  带 `sessionSettled: true` 时直接完成。上一轮迟到的 `session_settled` 不能结束下一轮，
  中间的 `agent_end` 不结束回合。
- 结算通知缺失时，按 [ADR-194](../../decisions/providers/adr-194-omp-settlement-reconciliation.md)
  在事件排空后每 2 秒至多发一次后台 `get_state`；只有 `isSettled: true` 且没有矛盾事实时才收尾。
  已收到关联结果时保留其结果；两次相隔至少 2 秒的空闲确认后仍无结果，按协议失败结束。
  请求超时内没有回答的核对被放弃并重新发出。
- 回合进行中超过 10 分钟没有原生事件时，按提供方静默失败结束（`Timeout`、`provider_idle`，
  消息为 `OMP provider idle deadline exceeded`）。等待用户回答或工具结果（助手 `message_end` 的
  `toolUse` 到下一次 `agent_start`/`turn_start`）不计静默；`agent_end` 后由空闲核对接管；
  `response` 只是控制请求的答复，不算活动。超时后向 OMP 发送 `abort`，丢弃该轮残留帧直到
  `abort` 答复，再接受下一条 prompt。
- 任一后台 `get_state`（包括回合结束后的读取）报告另一个 UUID 形式的 `sessionId` 时，例如扩展命令
  切换了会话，Ait 跟随新会话：持久句柄改用新的 `sessionId` 与 `sessionFile`，发布运行信息；排队事件与
  当前回合延续，旧会话未完成的工具标为结束。非 UUID 的会话 ID 仍按协议失败处理。
- 本地命令（确认中 `agentInvoked: false`）没有 `prompt_result` 和 `session_settled`，
  立即进入空闲核对；结算时先回显输入，再显示去除 ANSI 并修剪过的 `command_output`。
  该输出是一张命令卡（`tool_call` + `plain_text`），不是助手正文；同一文本仍是该回合的最终文本
  （`Completed`），供空闲状态与通知摘要使用。
  确认或 `prompt_result` 报告 `agentInvoked: false` 时，该 prompt 的待确认输入移出队列，客户端消息 ID
  留给本地回显；OMP 18.18.8 会在本地命令后立即运行此时接受的 steer，该 steer 保留自己的 ID。
- 同一 prompt 在接纳后又收到一次 `response success: false` 时，按 `prompt_result{status: error}` 处理。
  其他无关联的 `response` 不属于任何回合，被忽略。
- 助手消息以错误结束时，失败说明为 OMP 的原因加 `stopReason`、模型、`responseModel`、
  `responseId` 和至多 500 个字符的部分输出，并经脱敏和限长；分类只依据 OMP 的原因。
- 回合结束时仍没有 `toolResult` 的工具不再等待结果：OMP 已结束的保留其显示结果，其余标为已取消。
  回合失败、取消或进程断开时，运行中的子 Agent 也标为已取消。
- 已注册的 Ait MCP 与 Vibe `host_tool_call` 由 adapter 执行并返回原生结果；未知 host tool 与
  `host_uri_request` 仍拒绝。并行调用和拒绝队列有界，达到拒绝队列上限时暂停原生读取。
- 没有活动回合时到达的 `agent_start`（例如 OMP 自行恢复的队列）开始一个自主回合，按同样的规则结算。
  Goal create/resume 写入后至首个 `agent_start` 之间也保留前台准入，避免等待完成过早返回或新输入抢跑；
  原生拒绝、暂停、清除或对应的已结算状态读取消除等待。停止此窗口内的 Goal 会暂停原生目标并中止
  可能已开始的执行，保留目标供显式恢复。`agent_end` 不表示 Goal 已结束，只有原生结算释放回合。

## 取消与追加输入

- 取消只等待 `abort` 写入。同一回合重复取消是幂等的；进程已退出时视为已停止。
- 以下任一情况确认取消：`abort` 确认后的结算、关联结果或空闲核对；或 `abort` 确认后到达的
  `agent_start`。后一种情况说明 OMP 保留了排队的 steer 和 follow-up，并立即开始新的运行：
  被取消的回合以 Cancelled 结束，新的运行成为自主回合，排队输入保留各自的客户端消息 ID。
  运行时尚未看到该回合时，`pending_foreground` 为 true，运行时不会把新输入作为 prompt 提交。
- 取消确认最多等待 5 秒；超时后报告失败，由会话所有者关闭原生进程组。
- 新输入需要中断当前会话时，运行时最多等待 10 秒完成取消写入。超时后先关闭原生会话，关闭成功后
  从持久输入队列继续投递。OMP 传输在等待 SIGTERM 时保留进程组，关闭被打断后仍可继续清理。
- 等待 prompt 接纳不设超时：OMP 可在接纳前等待用户回答对话（ADR-198）。prompt 写入受请求超时约束，
  进程退出由轮询发现，用户取消仍受上述 5 秒确认上限约束。
- 追加输入用 `steer` 写入后立即返回，每个回合至多 128 个未确认请求。以 `/` 开头的命令文本
  不作为 steer 发送，而是交还运行时，作为新的 prompt 投递；已知命令（内置命令与 Ait 屏蔽的命令）
  由 `handles_out_of_band` 报告为带外答复，运行时因此不会为它中断当前回合。OMP 在写入后拒绝时，
  显示带脱敏原因的警告通知，回合继续；输入不重新排队。
- `abort` 到达时 OMP 尚未取出的 steer 会被 OMP 丢弃；它的待确认记录在回合结束时清除。

## 内置斜杠命令

- `/compact [说明]`、`/autocompact [on|off|toggle]`、`/handoff [说明]`、`/steer <消息>`、
  `/follow-up <消息>` 在输入队列之外执行，只等待写入（`commands`、`session/slash`）。
  其他斜杠文本作为普通 prompt 发送。
- `/compact` 显示自己的压缩开始与完成行，隐藏 OMP 的手动压缩事件；同时只允许一个。
  `/autocompact` 不带参数时读取 `get_state` 后切换。失败显示脱敏的 `[Error] …` 命令说明。
  这些命令不接受图片或附件。
- `/steer`、`/follow-up` 在空闲时开始新回合；回合进行中时以 `prompt{streamingBehavior}` 排队，
  迟到的拒绝与 steer 相同，显示为警告。
- 命令身份由当前原生会话提供的来源与别名决定，菜单隐藏不抹去名称归属。只有来源明确、
  不存在其他声明者时，Ait 才能把对应内置命令交给自己的控件或带外处理；扩展命令继续交给
  原生会话，来源不明或冲突无法判定时拒绝并保留输入。排队输入在真正发送前重新检查归属，
  进程替换会使旧目录失效。目录不可用时不得使用另一个探测进程的结果冒充活动会话
  （[ADR-302](../../decisions/providers/adr-302-omp-command-ownership.md)）。
- 原生进程不提供原子的目录版本检查与执行；即使在写入前核对，原生扩展仍可能在核对后自主变化。
  界面会刷新和失效旧目录，并在清空或归档前重新查询，但不能消除原生接口中的最后竞态窗口。

## 交互

所有对话共用 permission 事件、待处理快照和响应端口（`interactions`）。同时最多 32 个打开的对话，
单个答案不超过 64 KiB。超过 64 KiB 的问题以 `{cancelled: true}` 回复并显示警告，回合继续；工具审批
只需请求 ID 与选项标签作答，不受此限，卡片上的命令与写入内容截断到 16 KiB（OMP 18.18.8 已把
`Command:`、`Path:`、`Content:` 各截断到 2000 个字符）。原生 `timeout` 设定过期时间（上限 24 小时），
`cancel` 撤回对应对话，回合结束或会话关闭时剩余对话全部解决。

- **工具审批**：满足以下两个条件的 `select` 映射为带 shell、edit 或 write 详情的工具权限：
  标题首行为 `Allow tool: bash|edit|write`；选项包含 `Deny` 和一次性批准（`Approve` 或
  `Approve Once`），其余选项都是 `Approve …` 或 `Always Approve …` 范围。详情取自标题后续行：
  `Command:`、`File:`，或 `Path:` 加 `Content:`；write 内容去掉 OMP 附加的目录列表。
  范围选项作为额外的允许动作；未选动作时，允许选一次性批准，拒绝选 `Deny`。不满足条件的
  `select` 是通用问答（`interactions/approval`）。
- **`ask` 表单（OMP 19.1+）**：`ask` 工具发一个 `method: "form"` 请求，`html` 是整张 `<form>`，
  与 `set_ask_dialog` 无关。按 OMP `html-form/parse.ts` 的规则读出有名字段：同名 radio/checkbox
  成组，`select` 默认首个可用选项，hidden 与按钮不是字段，两项以上的 radio/checkbox 组可填 Other
  （已有以 Other 开头的选项时除外）。每个字段是同一张卡上的一个问题，答案格式为数组、以字段名为键
  （重名依次加 `#2`、`#3`）；问题取字段标签，否则取本节内紧邻的文字、fieldset 图例、唯一选项标签、
  字段名，其余文字作说明。卡片不能预选，预选项标为 `Recommended`；单选或文本留空时提交 OMP 的预设值。
  回答为 `{data}`：选项标签换回 `value`，checkbox 组与多选 `select` 为数组；hidden 字段由 OMP 补回。
  没有有名字段的表单直接回 `{data: {}}`；图片与 SVG 不显示，64 KiB 上限按卡片计算（`interactions/form`）。
- **`ask` 字段（OMP 18）**：从助手的 toolCall 或 `tool_execution_start` 起，到 `tool_execution_end` 止，
  带 `Other (type your own)` 或 `Done selecting` 的 `select` 显示为一张问题卡；多选卡的答案格式为数组。
  用户作答后，回放状态机自动回应 OMP 的后续请求：逐个选择、`Done selecting`、Other 之后的
  `input`/`editor`。需要至少选一项的多选字段在出现 Done 前就显示为多选（`interactions/ask`）。
  启用 `set_ask_dialog` 后，结构化 `ask` 请求按问题列表映射。
- **通用问答**：`select` 为单选，保留选项说明；`confirm` 为 Yes/No 问题，回答为 `{confirmed}`；
  `input` 为文本，placeholder 提到 optional 或 skip 时允许空答案；`editor` 为多行文本，保留换行。
  拒绝回答为 `{cancelled: true}`。
- `notify` 显示为对应级别的通知；`open_url` 显示为带链接与说明的助手消息；`setStatus`、
  `setWidget`、`setTitle`、`set_editor_text` 也不需要回复。其他方法（例如更新版本 OMP 的对话方法）
  以 `{cancelled: true}` 立即答复，避免 OMP 一直等待；答复后不保留待处理对话。

## 时间线投影

实时事件与历史使用同一套投影（`stream`、`events`、`tool_detail`）；Progress 与 Timeline 分离，
锚点键确定。

| 原生输出                                     | 共享展示                         | 规则                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户消息                                     | 用户消息                         | `messageId` 为原生条目 ID。实时事件不带 ID，先暂存，经后台 `get_branch_messages` 按文本查得；2 秒内查不到时沿用锚点键。重复广播只显示一次。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `skill-prompt`（用户发起）                   | 用户消息 `/skill:<名称> <参数>`  | 消耗该次输入的客户端消息身份；实时与历史均以锚点键为 `messageId`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 助手文本 / thinking                          | 回复 / Thinking                  | 只使用 `text_delta` 与 `thinking_delta`；保留原生消息与轮次身份。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 工具                                         | 工具卡                           | bash→shell，read→read（http(s)→fetch），edit→edit + diff（多文件编辑按 `perFileResults` 每个文件一行，后续行 callId 为 `<id>:file:N`），write→write（`local://`、压缩包条目、数据库行等非文件目标→unknown），find/grep/ls/glob/ast_grep/web_search→search，task→sub_agent，ask/yield/wait/think 等→plain_text，`xd://`→实际执行的工具，`proc://` 与其他→unknown。`tool_execution_end` 即时结束实时行，`toolResult` 记录同一结果；`isError` 或 `web_search` 的 `details.error` 判为失败。同一会话重复使用的原生调用 ID（如 Kimi 每次回复都从 `read:0` 编号）第 N 次重复时 callId 为 `<id>#N`，各自成行；首次使用保持原 ID。 |
| `todo` 工具、`todo_reminder`、`todoPhases`   | Todo 列表                        | 不显示 todo 工具行；丢弃 abandoned，blocked 附带原因，与上一份相同的列表不再显示。连接时和每轮结束后读取 `get_state.todoPhases`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `<system-notice>` 自定义消息                 | 通知                             | 包括 `async-result`；`<task-result>` 显示为 “Background job <id> <status>” 并按状态定级，其余正文附在通知后。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `advisor` 自定义消息                         | `advisor` 工具行                 | 每条建议带严重级别标签。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 其他可见自定义消息                           | 以 `customType` 命名的文本工具行 | `display: false` 不显示。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `notice`、重试、回退、目标、压缩             | 通知 / 状态工具行 / 压缩行       | 仅实时显示；重试、回退与目标行使用稳定 callId，压缩开始与结束共用 compactionId。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 命令答复（`command_output`、Ait 自身的答复） | 命令卡                           | `tool_call` + `plain_text`，`callId` 每次唯一，`metadata.source` 为 `omp_command`；`name` 是命令名，摘要取答复首行，全文可展开。不作助手正文；答复同时是该回合的最终文本（`Completed`），供空闲状态与通知摘要使用。                                                                                                                                                                                                                                                                                                                                                                                                        |
| 输出图片                                     | 图片工件                         | `blob:sha256` 从 OMP 数据根目录的 `blobs` 读取，单张上限 32 MiB。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## 输入

- prompt 和 steer 的文本块按顺序以空行连接，图片按顺序放入 `images`，不论当前模型是否接受图片；
  没有图片时省略该键（`prompt`）。对文本模型，OMP 18.18.8 自行把图片存为 `local://image-<hash>.webp`，
  并在用户消息前追加 `display: false` 的 `image-attachment-description` 自定义消息；该消息按上表不显示，
  用户消息照常显示图片（ADR-248 第 10 条）。
- 不接受输出 schema、任意每会话 MCP server 或工具策略覆盖；仅接收 runtime 注入的 Ait HTTP MCP；系统提示上限 64 KiB。

## 历史、会话列表与子 Agent

- 会话目录：`PI_CODING_AGENT_SESSION_DIR`，否则为 OMP 数据根目录下的 `sessions`。数据根目录为已存在的
  XDG `omp[/profiles/<名称>]`（仅在使用默认 agent 目录时），否则为 agent 目录。不读取
  `settings.json` 的 `sessionDir`。profile 取 `OMP_PROFILE`（即使为空），否则取 `PI_PROFILE`；
  OMP 不接受的名称被拒绝（`history/paths`）。
- 读取会话文件分两遍：先建立 id、parent、`activeLeafId` 与偏移的索引，再只重读当前分支。
  当前叶子取最后一个条目的 `activeLeafId`（指向已知条目时；为 null 表示空分支），否则取最后一个
  不是任何条目父节点的条目。损坏或不完整的行、重复 ID（后者为准）、悬空的父节点和环都被容忍；
  无法投影的单个条目被跳过。时间线按固定文件长度和摘要续读，每页重建轻量分支索引，
  再按偏移读取当前窗口的正文。通常每页读取 100 个非控制条目或 4 MiB，同一时间戳的消息沿用分支内序号。
  完整检查仍限制单个文件为 64 MiB、131072 个条目（`history/reader`）。
- 投影：丢弃 system、只含 `<system-reminder>` 的 developer 消息和控制条目；`bashExecution` 为 shell 行；
  `compaction` 为压缩行；其他 developer 消息、未知角色与未知条目为 `[类型] 文本` 行；
  分支上没有结果的工具调用显示为运行中。原生调用 ID 会跨运行重复，所以每条 `toolResult` 只配给它之前
  同 ID、尚无结果的最近一次调用，不按 ID 判断整条分支。
- 会话列表每个文件只读开头 64 KiB 与末尾 256 KiB，全部列表共用 256 MiB 读取预算；标题依次取原生
  title、可读的文件名、首条 prompt；预览 160 个字符；子会话不作为可导入会话列出（`history/listing`）。
- 子 Agent 记录位于 `<父会话文件去掉 .jsonl>/<任务名>.jsonl`。子 Agent ID 为
  `<父会话 ID>/<任务名>`（更深层继续追加），实时与历史一致；task 卡片用同一 ID 指向子 Agent。
  `subagents(cwd)` 从当前分支的 task 结果与 `async-result` 结果关联子会话，最多 4 层、4096 个。
  实时子 Agent 每个会话跟踪 256 个；新的子 Agent 先替换最早的已结束子 Agent（宿主时间线保留其记录），
  全部仍在运行时丢弃新子 Agent 的帧并记录调试日志，不使回合失败。
  标题为 “agent · 模型 (provider)”，描述取任务说明；子 Agent 的正文增量以进度事件发布
  （`history/children`、`subagents`）。
- 已接纳且仍由本进程管理的父会话可以通过原生控制引导或停止其运行中的子 Agent；
  发出控制前重新核验成员身份，并通过父会话 writer 异步关联回执。

## 用量与运行信息

- 回合进行中每 3 秒在后台读取一次 `get_session_stats`；回合结束、`/compact`、`/handoff` 和
  `model_changed` 之后再各读一次；只在数值变化时发布。回合结果最多保留 2 秒，以便最终用量先于结果发布。
  OMP 拒绝该命令时，该会话改用 `get_state.contextUsage` 加消息累计的 token/cost（`usage`）。
- 每条带 `usage` 的实时 assistant 消息在回合终态之前生成一条用量账本分段（`RequestUsage`，
  `omp:<turn>:<responseId 或 时间戳:序号>`）；历史回放、子 Agent 流和 token 全为零的中止消息不生成。
- 回合进行中，`runtime_info` 返回最近验证的状态；`model_changed` 之后的下一次后台状态读取会刷新运行信息。

## 能力、目录与诊断

- 能力：流式文本与推理、会话持久化与列表、工具调用、动态模式、会话回退（`conversation`）为 true；
  MCP server、文件回退与 `both` 回退为 false。
  Ait 支持写入 confinement 与会话导入。
- 模式 `full`/`write`/`ask`/`ask-cached` 对应 `--approval-mode` 的 `yolo`/`write`/`always-ask`/
  `always-ask-cached`；未选择时为 `yolo`。
- 特性只有 Fast：仅当原生状态以布尔值报告 `fastModeEnabled` 与 `fastModeActive` 时出现；
  `set_fast_mode` 被拒绝时保留 OMP 的值。草稿不提供特性。
- 模型目录最多 8192 项。模型 ID 为 `provider/id`，按第一个斜杠切分，与 OMP 自己的选择器相同；
  [ADR-329](../../decisions/providers/adr-329-provider-slash-model-ids.md) 之前保存的
  `[provider, modelId]` JSON 字符串仍可读。标签取名称的最后一段，描述同为 `provider/id`，
  metadata 含 `provider`、`modelId`。非推理模型没有推理选项；未报告级别的
  推理模型提供全部 8 个级别（默认 medium）；否则提供 `auto` 加其报告的级别，默认取 `thinking.defaultLevel`。
- provider options 只接受 `smolModel`、`slowModel`、`planModel`（非空、≤1024 字节、无控制字符）
  与 `rpcTimeoutMs`（1 至 2147483647）。旧特性键 `autoCompaction`、`autoRetry`、`slowMode`
  与 `transport: acp|rpc` 被接受但忽略。
- 可用性只检查程序路径是否可执行。诊断运行 `omp --version`（不经 shell，5 秒超时，至多 1 KiB，
  只取第一行），按 18.12.6 判定版本是否受支持，并报告 profile、配置根目录、agent 目录、agent 数据库
  与 XDG 根目录；不启动会话进程，不输出 stderr 或环境变量值，报告不超过 4096 字节（`diagnostic`）。

## 暂缓与已知限制

- 未实现：通用 MCP server 配置、迟到 steer 拒绝后的重新排队、终端组件 UI。
- 已知限制：
  - 会话回退：`/skill:` 输入在 OMP 中不是用户消息条目，不能作为目标；子 Agent 转录不随分支复制，
    分支中保留的任务卡读不到子历史；运行中追加的消息若使保留的历史停在未完成的工具调用上，回退失败。
  - 同一回合中先 `/follow-up` 后 `/steer` 时，客户端 ID 按写入顺序分配，而 OMP 先投递 steer。
  - 空闲时运行 `/compact` 期间发送的 prompt 不受保护。
  - OMP 18 的 HTML `ask` 中预先勾选的复选项无法回放：OMP 的 `select` 不带勾选状态。
  - OMP 19 的 `ask` 表单不能清空预设的文本，单选题留空即采用预设选项。
  - 子 Agent 的实时用户消息使用锚点键作为 ID，历史中则使用原生 ID。

## Vibe 与宿主编排

[ADR-308](../../decisions/providers/adr-308-omp-host-orchestration.md) 修订宿主工具限制。
`/vibe on` 与 `/vibe off` 是确认后完成的带外模式控制；`/vibe <任务>` 先启用再送原生前台回合。
完整命令目录不存在或私有扩展缺失时拒绝，不退化为普通聊天。同名扩展保留原生所有权。
主会话只保留 read/todo、Ait MCP 与五个 Vibe 工具；模型使用 `@smol`/`@task` 对应角色及其思考设置。
最多保留 32 个 worker、8 个并行 Vibe 调用，单个答案 16 KiB。完成通知进入原生 follow-up 队列。
worker 的 `parentSession` 绑定父文件，恢复校验父身份；启动中的 worker 也受退出和取消控制。
恢复只显示历史 worker，先前运行状态标为取消，Vibe 默认关闭。

Ait MCP 从 runtime 注入配置连接，最多 512 个工具、16 个并行调用、单个响应 4 MiB，禁用 HTTP
重定向。工具名前缀 `mcp__ait__`，实际调用保留 Agent scope，故 `agent_create` 可选择其他 Provider
并由现有 Ait 子 Agent 管理器登记。Vibe 切换保留这些工具，worker 配置去掉父 MCP 凭据。
daemon 以 JSON-RPC 错误拒绝调用时，工具结果带上它的原文与错误码，模型据此修正参数；
无应答、非 2xx 状态或无法解析的响应说明原因，并提示先核对当前状态再重试。
`/advisor on|off|toggle` 与无参数切换通过最新持久配置生成补丁；验证失败不改变开关。
它更新下一轮配置，不强制重启正在运行的原生回合。
