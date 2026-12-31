---
id: ADR-1282
status: accepted
date: 2026-12-30
amends:
  - providers/adr-299-runtime-reads-adapter-capabilities.md
  - providers/adr-312-antigravity-acp-migration.md
paths:
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/runtime/src/service/agent_manager.rs
  - crates/provider/runtime/src/service/agent_execution/lane.rs
  - crates/provider/antigravity
  - crates/provider/minimax
  - crates/provider/deepseek-harness
  - crates/provider/opencode
---

# ADR-1282：ACP 会话完全空闲时回收原生进程并在下次输入透明重连

## 背景

`aitd` 此前在会话完成一轮后持续持有原生 ACP 子进程（如 `agy acp`、`mcode acp`、`dsh --profile acp`、`opencode acp`），直到会话显式关闭、归档或 daemon 退出。
在多会话长驻场景下，多个空闲 `agy acp` 进程会持续占用原生实例并阻塞外部自动切号工具（如 `switch-only + auto-switch` 等待 `agy` 退出）及 CLI 升级，必须手动停掉或回收会话。

若由运行时直接调用 `AgentManager::close`，会把 Agent 状态写为 `closed`、丢弃进程内 `LaunchOverlay` 与启动环境，并打断活跃会话的只读能力查询（例如 `accepts_images` 与账号用量检查）。因此需要在不注销活会话的前提下，把“是否回收空闲传输进程以及如何重连”交回 adapter 边界。

## 决策

沿用 [ADR-299](adr-299-runtime-reads-adapter-capabilities.md) 的能力声明模式，不在运行时按 provider id 分支：

- **扩展 `AgentSession` 端口**：新增 `AgentSession::release_idle(&mut self)`，默认空操作。只有可安全关闭并重连的 adapter 覆盖该钩子。
- **在执行 lane 的完全空闲边界触发**：`AgentExecution` lane 在后台 `poll` 完成事件排空与排队输入派发之后、提交 `state.commit()` 之前，若无待处理 lane 命令与挂起操作，调用 `AgentManager::release_idle_sessions()`。
  - 运行时仅对已注册且无进行中轮次、无排队/待处理输入、无待确认审批、无未决子项控制、无独占操作、无前台/实时语音占用、无预设刷新的会话生效。
  - 调用前先持久化最新原生句柄；释放失败仅记录警告，不丢弃活会话注册，也不改变 `idle` 状态。
  - 连续排队轮次（含 `keepQueue` 取消后的后续输入）在派发阶段先于空闲回收执行，继续复用热连接。
- **ACP adapter 各自守住原生后台活动并在下次输入透明重连**：
  - 仅在握手声明可恢复能力（`sessionCapabilities.resume`，OpenCode 亦兼容 `loadSession`）时发送 `session/close` 并回收子进程，同时保留会话身份、配置、用量与图片能力判断；缺少恢复能力的旧版 CLI 保持连接不释放。
  - Antigravity 存在活跃 `IsDaemon: true` 命令或定时任务时保持连接直至退出；同进程 harness 仍有后台任务或运行中子代理时至多等待 5 秒收尾宽限，到期回收并清除过期 `backgroundTasks`；驻留释放期间保留 `supportsSteer` 能力宣告，`/btw` 读取历史且未运行时释放未消费的空闲辅助进程。
  - OpenCode 存在运行中后台子会话时保持连接；MiniMax Code 存在未完成的 `.mcp.json` 审批列表请求时保持连接。
  - 下一条用户输入到来时，各 ACP adapter 按原会话标识自动通过 `session/resume`（或 OpenCode 的 `session/load`）重新拉起子进程并恢复会话（Antigravity 同步重建同进程 harness）。

## 后果

- 会话完成并进入 `idle`（唤醒 `agent.finish.wait.request`）时，可恢复的 ACP 子进程已关闭并回收，不再长驻阻塞外部切号或 CLI 升级。
- 非空闲队列续发不产生重连开销；空闲后的下一次发言会增加一次原生 `session/resume`（或 `session/load`）冷启动延迟，对调用方与时间线保持透明。
- 仅在连接上存在活跃常驻守护任务或后台子代理期间才会保留子进程，任务退出后下一轮空闲检查自动回收。
