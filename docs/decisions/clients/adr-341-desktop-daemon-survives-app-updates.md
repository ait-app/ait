---
id: ADR-341
status: accepted
date: 2026-12-05
amends:
  - clients/adr-128-desktop-daemon-keep-running.md
paths:
  - apps/desktop
---

# ADR-341：桌面应用更新不中断运行中的 Agent

- 后续修订：[ADR-345](../daemon/adr-345-terminal-host-outlives-daemon.md) 让终端跨 daemon 重启存活；daemon 声明 `terminal-host-v1` 时，空闲检查只看 Agent。
- 关系：修订 [ADR-128](adr-128-desktop-daemon-keep-running.md)：交接记录增加启动它的应用版本；「立即重启以更新」不再停止内置 daemon，而是沿用 ADR-128 的交接与接管；新版本接管旧版本 daemon 后，在其空闲时换用新二进制。

## 背景

Provider 进程（Codex app-server、Claude Code、ACP 等）和终端 PTY 都是 daemon 的子进程，轮次不跨 daemon 重启（见[轮次](../../architecture/turn.md#轮次)）。
桌面的「立即重启以更新」在 `quitAndInstall` 之前无条件调用 `stopDesktopDaemon("app_update")`，所以每次发布更新都会中断所有运行中的 Agent：
只有 Codex 会在重启后排入继续指令，其余 Provider 的轮次记为被重启中断的错误，终端全部被杀掉。

即使开启「退出后保持守护进程运行」，退出时交接的旧 daemon 会被新版本原样接管并一直运行旧二进制，直到用户手动重启。

Orca 的做法是让持有会话的后台进程独立于应用更新存活：新版本重新连接旧进程，旧一代进程继续服务它已有的会话，不在没有证据时把它当成可以回收的进程。
Ait 的 daemon 已经是可以脱离桌面存活的独立进程组（ADR-128），缺的是更新路径对它的使用，以及接管后何时换成新二进制的规则。

## 决策

- **更新时交接而不是停止。** `install_app_update` 在 `quitAndInstall` 之前对桌面自有且仍存活的 daemon 执行 ADR-128 的交接（写 `desktop-daemon.json`、释放子进程句柄），与「退出后保持运行」开关无关：
  这次退出紧接着就会由新版本重新启动。交接失败（未就绪、凭据不完整等）时照旧停止 daemon，不留下无法连接的进程。
  用户普通退出时触发的「退出时安装更新」仍按开关决定停止或交接，因为那是用户自己的退出选择。
- **交接记录带上应用版本。** 桌面以打包的 `aitd` 启动 daemon 时记下自身的应用版本，交接时写入记录的 `appVersion`。
  没有该字段的记录来自更早的桌面版本，一律视为旧版本。使用 `AITD_BIN` 覆盖或开发构建时不记录版本，也不做下面的延迟升级。
- **空闲时再换二进制。** 接管到的 daemon 的 `appVersion` 与当前应用版本不同，就标记为待升级。主进程每 30 秒检查一次，开启内置 daemon 管理时：
  - 用该 daemon 自己的认证接口确认没有工作会被打断：`agent.list.request` 中没有 `running` 或 `initializing` 的活动 Agent（等待权限回答的 Agent 状态仍是 `running`），
    `terminal.list.request` 中没有活动状态为 `working` 的终端。只开着空闲 shell 的终端不阻止升级。
  - 两项查询都成功且确认空闲时，才经认证的关闭 RPC 停止旧 daemon，并在同一监听地址、同一 token 上启动新二进制；客户端按普通重启重连。
  - 任一查询失败、超时或返回无法识别的结果都按忙碌处理，保留旧 daemon。宁可晚升级，也不在不确定时中断 Agent。
- 检查只用已发布版本都有的 `agent.list.request` 与 `terminal.list.request`，不新增 daemon 协议。

## 后果

- 从包含本决策的版本起，下一次「立即重启以更新」不再中断运行中的 Agent 和终端；新版本启动后连接到同一 daemon，`server_id`、PID 与端口不变，Agent 完成当前工作后 daemon 自动换成新版本。
  从更早版本升级到本版本的那一次仍由旧版本的代码执行更新，照旧会停止 daemon。
- 待升级期间客户端连接的是旧版本 daemon，Host 设置页沿用已有的版本不一致提示；新客户端须继续按能力协商使用旧 daemon（已是现有约束）。
- Agent 持续忙碌时旧 daemon 会一直运行，直到出现空闲时刻、用户手动重启 daemon，或用户退出 Ait 且未开启保持运行。
- 升级发生时仍在运行的空闲 shell 会随 daemon 重启结束，与此前任何 daemon 重启相同。
- macOS 与 Linux 上旧 daemon 的可执行文件被更新替换后进程照常运行；只有它在空闲前按 `current_exe` 新启动的辅助进程（如离线语音 worker）可能受影响，换到新二进制后恢复。
  Windows 桌面不附带内置 daemon（[ADR-184](adr-184-windows-desktop-without-daemon.md)），不受影响。
- 验证见 `apps/desktop/src/daemon/rust-daemon.test.ts` 的 “deferred upgrade” 用例和 `apps/desktop/src/daemon/daemon-manager.test.ts` 的更新交接用例。
