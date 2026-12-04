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

## OpenCode

- OpenCode 通过官方 `opencode acp` 运行；接受 1.x 与 2.0.25 及以上版本，其余版本报告不可用
  （[ADR-115](../../decisions/providers/adr-115-opencode-acp-provider.md)，最低版本已由
  [ADR-143](../../decisions/providers/adr-143-opencode-2-0-25-compatibility.md) 修订）。
  已验证归属的子会话可只读核对 V2 持久终态，以修复遗漏的完成通知
  （[ADR-237](../../decisions/providers/adr-237-opencode-child-terminal-readback.md)）。

## Codex

- Codex 历史优先读取 `thread/timeline/list`，只在 `-32601` 或精确的 unknown-variant `-32600` 时
  回退 `thread/read`，其他错误保持可见
  （[ADR-191](../../decisions/providers/adr-191-codex-native-realtime-voice.md)，历史限制已由
  [ADR-192](../../decisions/providers/adr-192-codex-incremental-history-projection.md) 修订）。
  交互恢复前先用独立只读连接发现可信子会话；目录读取或校验失败只记录告警，不拒绝主会话恢复。
  查询在原生 writer 恢复之前完成，避免 Goal 已自动续跑后被辅助查询失败中断；只读历史访问不查询子目录。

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
