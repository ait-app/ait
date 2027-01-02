# Workspace Bot 后续工作

[管理者重设计](../archive/plans/workspace-bot-manager.md)的四个阶段均已实现。
工单、按 id 回读、跟随拉取请求和提问也已接入。现行行为见 [Bot 手册](../operations/bots.md)
与[规格](../architecture/bot.md)。以下保留待验收项和未决定的范围。

## 待验收

- [ ] 用**真实账号**核对 Telegram、飞书、QQ、微信的唤醒回复能否回到来源对话。
      [飞书与 Lark](../operations/bots.md#飞书接入) 群聊有回复锚点时优先使用话题。分别在中国区和国际区核对同一发送者的
      话题追问能否延续原对话、平台拒绝话题时能否回退普通回复，以及无锚点时的投递去向。
      检查 QQ 被动回复窗口和锚点过期后的投递状态。
      Telegram、飞书、Lark 和 QQ 已支持[图片输入](../operations/bots.md#图片)。核对真实应用的图片读取权限，区分下载失败与模型只收到路径的情况。
- [ ] 在**真实 Provider 会话**中检查交办。新 Bot 需先[配置允许启动的 Agent](../decisions/bot/adr-1088-bot-agent-configs.md)，
      新接入的外部聊天 [Channel](../decisions/bot/adr-1076-bot-channel-access.md) 默认只查看，交办前核对该入口的授权。
      检查 Bot 交办后是否结束本轮，能否按指针读全文、先读工单再跟进，
      并在回报用户后关闭工单。检查工作者是否调用 `ticket_report`、报告 PR 与受阻问题、
      接收回答并处理审查意见。
- [ ] 在**桌面和移动真机**上检查通知唤醒、任务列表和详情、外部对话切换及回答框。
      [组件用例](../../apps/mobile/src/bots/bot-chat.test.tsx)已覆盖从唤醒卡片打开任务和切换外部对话，
      仍需在[浏览器端到端用例](../../apps/mobile/e2e/browser/workspace-bots.spec.ts)中补齐上述场景。
- [ ] 在 GitHub、GitLab 的**真实仓库**中核对工单跟随，检查大型 PR 上 GitHub GraphQL
      的 `last` 窗口和 GitLab 只读最近 100 条备注的影响。具体未验证条件见
      [ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md#验证)。

## 待决定或完善

- **重启后重复唤醒**需区分两类记录。[通知与唤醒](../operations/bots.md#通知与唤醒)已对唤醒过的通知去重一小时。
  Bot 主动读过 Agent 结果的[观察记录](../../crates/bot/src/state.rs)只保存在内存中，重启后同一结果仍可能触发通知，需决定是否持久化。
  对话中只有唤醒通知头能打开 Agent 和定时任务，回复正文中的引用仍是纯文本。
- **未关闭的工单**在仍有未归档 Agent 时会持续占用名额。需决定如何处理这类工单、
  关闭或取消时是否提供一并停止 Agent 的选项，以及是否把定时任务启动的 Agent 纳入工单。
- **任务详情**不能打开其他 Workspace 的 Agent，名称依赖已加载的 Agent 目录。
  只有整台主机的访客可以读取任务，项目与 Workspace 访客无权读取。
- 同一 Bot 各入口**共享执行上下文与记忆**，见
  [ADR-306](../decisions/bot/adr-306-shared-bot-context-and-chat-reception.md)。
  需决定是否保留所有者专用记忆，以及如何显示外部聊天和发送者的名称。目前只显示 Channel 种类与标识。
- **PR 跟随**需区分工作区与 Bot 工单。[工作区跟进](../decisions/workspace/adr-1192-github-review.md)可用 GitHub 事件触发回读，
  [工单跟随](../../crates/bot/src/follow.rs)仍依赖轮询。验收工单时应核对审查意见是否送达工单的工作者。
  [GitHub App 审阅](../operations/github-bot-review.md)的 Webhook 尚未接入工单跟随。需改进本账号评论的识别，尤其是通过文件或转义文本提交的评论。
  连续 8 次找不到 PR 时已有处理规则，其他读取错误长期重试时是否主动提醒仍未决定。
- **降级后**旧 daemon 可能无法读取通知、工单枚举及共享上下文。还需考虑旧版无法解析的
  [管理范围](../decisions/bot/adr-1075-bot-manage-scope.md)、Channel 权限和 Agent 配置。
  写入[带图片的轮次](../decisions/bot/adr-1194-bot-input-pictures.md)后，不支持该格式的 daemon 无法加载 Bot 存储。需决定是否提供导出或清理工具。
  当前降级依赖升级前的完整备份，见[共享上下文](../operations/bots.md#按外部会话接收与共享上下文)。
- **Channel 后续工作**包括 Email、流式事件订阅、微信／iMessage／Webhook 富媒体和投递结果为 `uncertain`
  时的自动恢复。恢复需避免盲目重发，见
  [ADR-307](../decisions/bot/adr-307-bot-restart-recovery-and-delivery-drain.md)。
  Email 的线程、去重与防循环约束见[可行性分析](../archive/plans/bot-backend.md#email-可行性)，实施前需重新确认范围、协议与平台限制。
