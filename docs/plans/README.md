# 未完成工作

这里只保留尚需实施、决策或验收的工作。已完成或被取代的设计见[归档](../archive/README.md)。
2026-12-19 复核了下列六份计划和索引中的独立待办。实网、真机及人工验收单独列出。

| 计划                                                            | 已有进展                                                                                   | 剩余工作                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| [AGY 编排与原生子代理](agy-orchestration.md)                    | 已支持编排、子代理、额度查询和 `/btw`，离线用例覆盖 MCP 令牌重新绑定                       | 子项权限、交接顺序、并发与重启、升级回退、AGY 多端界面验收           |
| [Workspace Bot 后续工作](workspace-bot-followups.md)            | [管理者重设计](../archive/plans/workspace-bot-manager.md)、工单与 PR 跟随已实现            | 真实平台、会话与仓库验收，PR 跟随改进、重启与降级、Channel 能力      |
| [用 Ait 开发 Ait](ait-on-ait.md)                                | 已有脚本输出、运行记录、参数与 teardown，可从 PR 面板合并                                  | 关联本地验证与 PR、构建缓存、配置来源、移动端停止脚本及沙箱验收      |
| [远程 Workspace 打开性能](remote-workspace-open-performance.md) | 可先显示缓存页、按需补读原生历史，模型目录已预热并落盘                                     | TCP、SSH、Hub 实网基线，存储读取与投影量，跨平台验收                 |
| [客户端登录续期](relay-client-session-persistence.md)           | 主线已实现续期与节点授权同步，模拟 Authing 下已验证双标签页续期                            | 中心部署、真实 Authing 授权、安装包与多设备验收                      |
| [审查遗留事项](review-followups.md)                             | 归档时已[停止脚本并清理运行记录](../../crates/metadata/src/automation/local/retirement.rs) | 11 月 13 日审查余 10 项，另有 2 项待确认、等待超时策略和文档人工复核 |

## PR #612 后续

[分拆契约和清单](../archive/plans/pr612-split/README.md)已归档。以下能力只在部分场景或 Provider 中实现，实施前需按当前主线重新确定范围。

- DeepSeek Harness 与 MiniMax 仍缺 [BTW](../operations/btw.md#provider-接入) 和[原生 Goal](../architecture/provider.md#原生-goal)。
  [会话导出](../architecture/provider.md#会话导出)仍缺 OMP 原生 HTML 与 DSH ZIP。
- [桌面状态栏](../../apps/mobile/src/status-bar/session-group.tsx)已显示当前会话的上下文用量和费用。
  [套餐用量](../architecture/provider.md#账号用量)跟随左侧监控的主机，已接入 [MiniMax Code 订阅](../operations/minimax-code.md#订阅用量)。
  只读统计（#650）仍需分清当前会话、轮次、账号和子 Agent 的统计范围，避免重复累加。
- [OMP](../architecture/providers/omp.md#交互)已有表单和多行输入，[AGY](../operations/antigravity.md#提问)已有提问卡片。
  启动问答、密文输入与草稿恢复（#657）、临时 widget 和编辑器状态同步仍待核对。
- [DSH 输入](../../crates/provider/deepseek-harness/src/native/content.rs)把文件链接转为文本，附件上传回执仍待接入。
  DSH 命令、历史对象选择、Provider 账号对象与引导式 Goal 仍需确认范围。

## Provider 测试与用量

- Codex 文本对话和 [Antigravity ACP](../../crates/provider/antigravity/src/acp/tests/native.rs)
  已接入[录制回放](../operations/provider-replay.md)。Pi 与其余 ACP adapter 仍待接入，
  Codex 待补录工具调用、审批、取消与恢复。定期对新 CLI 版本重新录制和比对的方案未定。
- [Harness 用量账本](../archive/plans/harness-call-usage.md)的价格表费用估算尚未排期。
  [Provider crate 拆分](../archive/plans/provider-crate-split.md)后，运行时测试仍依赖 `provider-codex`，
  用脚本化客户端替换 Codex 假程序的工作也未排期。

## MCP 与连接

- [跨主机 MCP 设计](../archive/plans/cross-host-mcp.md)已归档。需确认账号中心 `ait-server` 的部署情况，
  再用两台真实主机按[原验收步骤](../archive/plans/cross-host-mcp-plan.md#验收)核对[跨主机调用](../operations/mcp.md#跨主机调用)、
  远程父子关系及关闭接收后的拒绝行为。跨主机完成通知与级联归档不在范围内。
- [工具命名和 Workspace 记事本](../archive/plans/mcp-catalog-reorganization.md)已实现。
  记事本仍需变更事件、并发编辑合并、投递、已读位置和 Project 级支持。定时任务、终端和待处理权限列表待补分页。
  需决定是否将 `agent_mode_set` 并入 `agent_update`，并在发布后更新 ait-web 公开文档中的工具名。
- [WebSocket 直连与 Hub RPC 压缩](../decisions/daemon/adr-1002-websocket-frame-compression.md)已实现。
  待确认中心发布 `deflate` 后的实际传输字节数、Android 和 iOS 真机直连协商，以及同机反向代理的回环判定。
  React Native 的 Hub 会话仍缺解压支持，需决定是否引入 JS 或原生实现。
  客户端发往 daemon 的消息、`download` 与 `peer` 会话仍未压缩。
- **daemon 凭据隔离**仍待解决。普通 Agent 自动注入的 [MCP 令牌](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)已绑定调用者，
  会话绑定释放时令牌失效。Worktree 沙箱限制写入，同一系统用户下的进程仍可能读到临时 MCP 配置。
  能运行命令的 Agent 还可能读取
  `local-api.token`，以主机身份绕过 Bot 限制。见 [MCP 调用方](../architecture/mcp.md#调用方)、
  [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 和 [Worktree 沙箱](../decisions/workspace/adr-223-linux-worktree-sandbox.md)。

## 兼容性清理

- 计划在 **0.4.0 移除 `paseo.json` 兼容**。目前缺少 `ait.json` 时 daemon 仍[读取旧文件](../operations/workspace-automation.md#文件位置与读取规则)。
  删除 `LEGACY_PROJECT_CONFIG_FILE_NAME`、读取回退、新 Worktree 的配置复制回退、访客写保护中的旧文件名及对应测试。
  同步操作手册，给 [ADR-062](../decisions/clients/adr-062-ait-runtime-paths.md) 等记录该回退的 ADR 加修订说明。
  CHANGELOG 写明迁移方式，可在项目设置中保存一次写入 `ait.json`，或直接重命名文件。
- 计划在 **0.4.0 移除[旧 MCP 工具名](../operations/mcp.md#旧工具名)**：删除
  [`catalog.rs`](../../crates/api/src/mcp/catalog.rs) 中的别名、旧参数名改写和调用计数日志及对应测试，
  给 [ADR-295](../decisions/daemon/adr-295-mcp-tool-naming-and-aliases.md) 加修订说明。
- 计划在 **0.4.0 清理从 Paseo 照搬的协议文件**：[`workspace.rs`](../../crates/domain/src/workspace/protocol/workspace.rs)
  与 [`records.rs`](../../crates/domain/src/workspace/records.rs) 去掉仍被接受的旧线上取值，
  逐个变体的 `rename` 改为 `rename_all`，`is_paseo_owned_worktree` 等 Paseo 命名与兼容字段一并改名或删除，
  并用协议测试固定新的线上格式。
- 计划在 **0.4.0 移除一次性数据迁移**，从更早版本直接升级到 0.4.0 的数据不再自动转换：
  - `agents.json` 的旧裸数组格式，以及读取已存记录时把 `paseo.` 标签键改写为新名
    （[`status.rs`](../../crates/persistence/src/storage/agent_runtime/status.rs)，
    给 [ADR-288](../decisions/daemon/adr-288-deferred-agent-status-writes.md) 加修订说明）。
    客户端 RPC 输入的旧键改写和快照中的 `paseo.parent-agent-id` 按下一条的期限处理。
  - 新记事本从检出目录的 `.ait-notebook.md` 导入初始内容
    （[`notepad/service.rs`](../../crates/metadata/src/notepad/service.rs) 与
    [`storage/notepad.rs`](../../crates/persistence/src/storage/notepad.rs)，
    给 [ADR-297](../decisions/workspace/adr-297-notepad-file-in-data-directory.md) 加修订说明）。
  - 启动时丢弃 v1 多 Bot 存储 `<data>/bots` 中的隐藏 Agent
    （[`bot::legacy`](../../crates/bot/src/legacy.rs) 及 daemon 中的调用）。
  - 删除对应测试，CHANGELOG 写明需先经过一个 0.3.x 版本启动一次完成迁移。
- 计划在 **0.4.0 移除 OpenCode 1.x 支持**，只保留 2.0.25 及以上。删除前按当时的发布情况再确认一次
  （2026-11 npm 上 `opencode-ai` 的 latest 仍是 1.19.6）。
  删除 [`launcher.rs`](../../crates/provider/opencode/src/launcher.rs) 的 1.x 分支
  （`agent`/`prompt` 旧配置键、关闭 question 工具、跳过启动锁）和 `supported` 的 1.x 判断，
  [`quota.rs`](../../crates/provider/opencode/src/quota.rs) 的旧 `auth.json` 读取，
  [`observation.rs`](../../crates/provider/opencode/src/observation.rs) 只给 1.18 的只读补充观测，
  以及对应测试和“需要 1.x 或 2.x”的提示文字。
  给 [ADR-115](../decisions/providers/adr-115-opencode-acp-provider.md)、
  [ADR-143](../decisions/providers/adr-143-opencode-2-0-25-compatibility.md)、
  [ADR-159](../decisions/providers/adr-159-opencode-acp-native-observation.md) 等记录 1.x 行为的 ADR 加修订说明。
- [Agent 等待与通知](../operations/mcp.md#等待与通知)的[设计](../archive/plans/agent-wait-notifications.md)
  和[实施计划](../archive/plans/agent-wait-notifications-plan.md)已归档。客户端快照中的 `paseo.parent-agent-id`
  不早于 2027-03-01 且停止支持变更前的客户端后移除。
