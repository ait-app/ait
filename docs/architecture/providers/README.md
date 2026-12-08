# 各 Provider 的现行规格

本目录存放只关乎单个 Provider adapter 的规则。所有 Provider 共同遵守的契约、运行时与装配见
[Provider 规格](../provider.md)；这里的规则只陈述现状，决策过程见所引 ADR。

规则较多的 adapter 有自己的页面，其余直接写在本页：

- [Oh My Pi](omp.md)

## DeepSeek Harness

- DeepSeek Harness 默认启动原生 Web Host；仅在 `AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT=acp` 时使用
  ACP；两种模式都接受 Ait 每会话 MCP，原生 Host 经 `--patch` 叠加层、ACP 经 `mcpServers`
  （[ADR-232](../../decisions/providers/adr-232-agent-mcp-session-delivery.md)；[ADR-082](../../decisions/providers/adr-082-deepseek-harness-native-host.md) 取代
  [ADR-067](../../decisions/providers/adr-067-deepseek-harness-acp.md) 的默认传输；
  [DSH 手册](../../operations/deepseek-harness.md)）。
- DSH 非活动历史、导入检查与只读预览仅使用 `session/list`、`session/projections`、
  `session/page` 的非激活读取；固定截面分页游标绑定 provider/原生 ID/cwd/throughSeq，
  缺失权威投影时失败而不回退 follow。类型化 `provider.sessions.preview.get` 由快照
  `supportsSessionPreview` 逐 Provider 广告，浏览不创建或激活原生写入者
  （[ADR-240](../../decisions/providers/adr-240-dsh-inactive-history-preview.md)）。
- 原生 Host 支持会话回退（仅 `conversation`），ACP 传输不支持。回退调用 `session/fork`，把所选用户消息
  入队事件之前的事件前缀复制为新会话，原会话不变；新会话须与该前缀逐事件相同，否则失败。前缀必须结束在
  回合之外且收件箱为空，因此运行中追加或排队的消息、同一回合认领的第二条及以后的消息不能作为目标。
  Host 没有该端点时回退失败。根会话的 `parentSessionId` 只表示分叉来源，不作为父会话上报，分叉出的会话
  与普通会话一样可刷新、导入和恢复（`native/rewind.rs`）。

## OpenCode

- OpenCode 通过官方 `opencode acp` 运行；接受 1.x 与 2.0.25 及以上版本，其余版本报告不可用
  （[ADR-115](../../decisions/providers/adr-115-opencode-acp-provider.md)，最低版本已由
  [ADR-143](../../decisions/providers/adr-143-opencode-2-0-25-compatibility.md) 修订）。
  已验证归属的子会话可只读核对 V2 持久终态，以修复遗漏的完成通知
  （[ADR-237](../../decisions/providers/adr-237-opencode-child-terminal-readback.md)）。
- OpenCode 2.2.0 及以上且 ACP 提供历史加载与会话列表时支持会话回退（仅 `conversation`）。ACP 的
  `session/fork` 只能复制整个会话，因此截断由一次固定的
  `opencode api --standalone session.fork`（带 `before`）完成：该命令自带的私有服务随命令结束，不使用用户的
  后台服务，并在 Agent 的 confinement 与 Workspace 下运行。这是 ACP 之外唯一的原生写入；没有通用请求入口，
  1.18 的 HTTP 观测端点仍为只读。目标由 adapter 从 ACP 重放的历史中选定，只接受用户消息；分叉会话的
  消息 ID 全部更新，其余内容须与所选消息之前的行逐行相同，否则删除分叉并失败。分叉是顶层会话，不是
  子 Agent（`rewind.rs`、`launcher.rs` 的 `fork`）。

## Codex

- Codex 历史优先读取 `thread/timeline/list`，只在 `-32601` 或精确的 unknown-variant `-32600` 时
  回退 `thread/read`，其他错误保持可见
  （[ADR-191](../../decisions/providers/adr-191-codex-native-realtime-voice.md)，历史限制已由
  [ADR-192](../../decisions/providers/adr-192-codex-incremental-history-projection.md) 修订）。
  交互恢复前先用独立只读连接发现可信子会话；目录读取或校验失败只记录告警，不拒绝主会话恢复。
  查询在原生 writer 恢复之前完成，避免 Goal 已自动续跑后被辅助查询失败中断；只读历史访问不查询子目录。
- 后续提示词由 Codex 在预测模式的临时分叉中给出（`prediction.rs`）。会话以 `prompt_suggestions` 打开、主线程轮次完成
  且没有待回答的权限、问题或计划时，adapter 在下一次服务会话时对会话自己的 app-server 发 `thread/fork`
  （`ephemeral`、`excludeTurns`、`experimentalPredictionMode`、`experimentalDisablePredictionMcp` 均为真；预测模式要求
  父线程已在同一进程加载，不能另带配置覆盖、`path`、`lastTurnId` 或 `beforeTurnId`，缺 `excludeTurns` 返回 `-32600`），
  再在分叉上以 adapter 提供的预测指令开始一轮，取该轮最后一条 `agentMessage`。分叉保留父线程的工具与审批策略，因此
  这一轮带 `approvalPolicy: untrusted` 与 `sandboxPolicy: readOnly`，不覆盖推理强度。分叉线程的通知在子会话发现、
  权限、用量与 Timeline 之前截下，它请求的每一次审批都直接拒绝，它的 token 用量也因此不进入 Ait 的用量记录。只有会话
  仍空闲、预测轮次完成且回答非空时上报，期间会话的新轮次开始或结束都使其作废，被放弃的分叉不中断、自行结束。只对
  用户代理报告 0.174.0 及以上的 Codex 分叉（[ADR-995](../../decisions/providers/adr-995-codex-prompt-prediction.md)）。

## Oh My Pi

- Oh My Pi 每个会话由一个 `omp --mode rpc-ui` 进程经原生 JSONL RPC 驱动，不经过 ACP；整轮在
  `prompt_result` 加 `session_settled` 或 `get_state.isSettled` 核对后完成，最低版本 18.12.6。
  完整规则见 [Oh My Pi 现行规格](omp.md)
  （[ADR-180](../../decisions/providers/adr-180-omp-native-rpc-provider.md)、
  [ADR-194](../../decisions/providers/adr-194-omp-settlement-reconciliation.md)、
  [ADR-198](../../decisions/providers/adr-198-omp-interaction-progress.md)，均已由
  [ADR-248](../../decisions/providers/adr-248-omp-paseo-native-rpc.md) 修订）。

## Pi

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
  只有当前分支上的用户消息可作为目标；扩展命令处理的输入不能回退，
  扩展可经 `session_before_fork` 否决（`rewind.rs`）。
