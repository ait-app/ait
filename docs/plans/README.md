# 未完成工作

这里只保留尚需实施、决策或验收的工作。已完成或被取代的设计见[归档](../archive/README.md)。
各计划分别列出实现进度和验收条件。跨计划的独立待办见表后各节。

| 计划                                                            | 已有进展                                                                                   | 剩余工作                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| [AGY 编排与原生子代理](agy-orchestration.md)                    | 已有编排、子代理、额度查询与 `/btw`，AGY 1.6.4 已实测轮中图文插话                          | 子项权限、交接顺序、并发与重启、升级回退、AGY 多端界面验收           |
| [Workspace Bot 后续工作](workspace-bot-followups.md)            | [管理者重设计](../archive/plans/workspace-bot-manager.md)、工单、PR 跟随和图片输入已实现   | 真实平台、会话与仓库验收，PR 跟随改进、重启与降级、Channel 能力      |
| [用 Ait 开发 Ait](ait-on-ait.md)                                | GitHub 合并核对头提交，LayerFS 可共享构建缓存，移动端已接入受管脚本停止接口                | 本地验证与 PR 关联、其他后端的缓存、配置来源、脚本重启与沙箱验收     |
| [远程 Workspace 打开性能](remote-workspace-open-performance.md) | 可先显示缓存页、按需补读历史，Web 已修复工具行合并时丢失阅读位置的问题                     | TCP、SSH、Hub 实网基线，存储读取与投影量，跨平台验收                 |
| [客户端登录续期](relay-client-session-persistence.md)           | 首个包含续期与节点授权同步的标签为 v0.3.23，模拟 Authing 下已验证双标签页                  | 中心部署、真实 Authing 授权、安装包与多设备验收                      |
| [审查遗留事项](review-followups.md)                             | 归档时已[停止脚本并清理运行记录](../../crates/metadata/src/automation/local/retirement.rs) | 11 月 13 日审查余 10 项，另有 2 项待确认、等待超时策略和文档人工复核 |
| [0.5.0 兼容性清理](compatibility-0.5.md)                        | [0.4.0 清理](../archive/plans/compatibility-0.4.md)已归档，旧登记仍可读                    | 逐项核对旧数据、Host 和客户端的退役条件，再移除保护并回归            |

## PR #612 后续

[分拆契约和清单](../archive/plans/pr612-split/README.md)已归档。以下能力只在部分场景或 Provider 中实现，实施前需按当前主线重新确定范围。

- DeepSeek Harness 与 MiniMax 仍缺 [BTW](../operations/btw.md#provider-接入) 和[原生 Goal](../architecture/provider.md#原生-goal)。
  [会话导出](../architecture/provider.md#会话导出)仍缺 OMP 原生 HTML 与 DSH ZIP。
- #650 所列的统计范围已由[聊天统计](../architecture/usage.md#聊天统计)明确。用量按当前 Session 累计，速度与延迟按当前或最近一轮计算，
  子流单列，[账号额度](../architecture/provider.md#账号用量)独立查询。缺少独立记录时不能从父级推算子 Agent 的用量。
  [桌面状态栏](../../apps/mobile/src/status-bar/session-group.tsx)常驻显示上下文占比，费用在详情中按上报情况显示。
  套餐用量跟随左侧监控的主机，已接入 [MiniMax Code 订阅](../operations/minimax-code.md#订阅用量)和 [OpenCode Go](../../crates/provider/opencode/src/quota.rs)。
- [OMP](../architecture/providers/omp.md#交互)已有表单和多行输入，[AGY](../operations/antigravity.md#提问)已有提问卡片。
  OMP 对不支持的对话请求会回复取消。启动问答、密文输入与草稿恢复（#657）、临时 widget 和编辑器状态同步仍待核对。
- [DSH 输入](../../crates/provider/deepseek-harness/src/native/content.rs)把文件链接转为文本，附件上传回执仍待接入。
  DSH 已可[配置启动命令](../operations/deepseek-harness.md#启动命令)。会话内命令、历史对象选择、Provider 账号对象与引导式 Goal 仍需确认范围。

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
  需决定是否将 `agent_mode_set` 并入 `agent_update`。0.4.0 已移除[旧工具名](../operations/mcp.md#旧工具名)，仍需核对 ait-web 公开文档和客户端允许清单。
- [WebSocket 直连与 Hub RPC 压缩](../decisions/daemon/adr-1002-websocket-frame-compression.md)已实现。
  待确认中心发布 `deflate` 后的实际传输字节数、Android 和 iOS 真机直连协商，以及同机反向代理的回环判定。
  React Native 的 Hub 会话仍缺解压支持，需决定是否引入 JS 或原生实现。
  客户端发往 daemon 的消息、`download` 与 `peer` 会话仍未压缩。
- **daemon 凭据隔离**已覆盖部分场景。普通 Agent 的[会话令牌](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)绑定调用者，释放绑定时失效。
  macOS 和 Linux 的[沙箱](../architecture/workspace.md#沙箱)已限制进程读取 daemon 数据目录，包括 `local-api.token`。
  [变更日志](../../CHANGELOG.md#0325---2026-12-22)记录了首次包含该限制的版本 [v0.3.25](https://github.com/ait-app/ait/releases/tag/v0.3.25)。
  升级 daemon 后还需[重启已有 Agent](../decisions/workspace/adr-1143-sandbox-daemon-state-read-boundary.md)。
  仍需处理同一系统用户下临时 MCP 配置的可读性，以及未受沙箱限制的进程读取本机令牌后以 [Host 身份](../architecture/mcp.md#调用的是哪个-agent)绕过 [Bot 限制](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md)的风险。

## 兼容性清理

- 旧配置、Agent 与记事本的迁移顺序见[升级指引](../operations/daemon.md#从-03x-及更早版本升级到-040)。
- [Agent 等待与通知的设计](../archive/plans/agent-wait-notifications.md)和[实施计划](../archive/plans/agent-wait-notifications-plan.md)已归档。
  旧父标签 `paseo.parent-agent-id` 不早于 2027-03-01 且停止支持变更前的客户端后移除。
  `paseo.open-agent-tab.<clientId>` 仍在记录打开的标签页，不能随旧父标签删除。
