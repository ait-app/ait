---
id: ADR-327
status: accepted
date: 2026-12-01
paths:
  - crates/provider/core
  - crates/provider/runtime
  - crates/provider/claude
  - crates/metadata/src/daemon/protocol.rs
  - crates/persistence/src/storage/daemon_config.rs
  - packages/protocol/src/messages.ts
  - apps/mobile/src/composer
---

# ADR-327：Provider 预测的后续提示词作为宿主持有的输入建议

- 后续修订：[ADR-995](adr-995-codex-prompt-prediction.md) 修订第 2、4、5 条：Codex 通过原生 `thread/sample`
  预测，指令由 Ait 提供；新增按 Provider 开关 `providers.<id>.promptSuggestions`（仅对声明
  `supports_prompt_suggestions` 的 Provider 显示）；没有原生预测的 Provider 仍不显示建议，Ait 也不用其他模型生成。
- 修订说明（2026-12-08）：“后果”所说的是否预测只由 Ait 的主机设置决定，在 Claude Code 2.1.331 上不成立：
  规划模式、限额被拒和请求按额外用量计费时它仍不预测，现状见
  [Provider 规格](../../architecture/provider.md#后续提示词建议)。
- 修订说明（2026-12-08）：第 4 条的“不显示额外提示行”仍成立，但桌面输入框有焦点时，建议文字末尾同一行会显示一个
  Tab 键帽，见 [Provider 规格](../../architecture/provider.md#后续提示词建议)。

## 背景

Claude Code 在一轮结束后可以预测用户的下一条提示词（stream-json 的 `prompt_suggestion` 消息），
Codex app-server 协议也声明了 `thread/prediction/request` 与 `thread/prediction/updated`。
Ait 没有为这类结果留出通道：adapter 丢弃未知消息，客户端的输入框只有固定占位文字。

实测结果决定了下面的边界：

- Claude Code 2.1.325 只有在初始化请求带 `promptSuggestions: true` **并且**进程环境
  `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true` 时才发出预测；只给其一都不发。预测在该轮 `result`
  之后约一两秒到达。Claude Code 自己还会跳过一部分轮次：对话不足两轮回复、提示缓存未命中（带工具的会话
  第二轮仍在写缓存，通常第三轮起才有），以及预测未通过它自身过滤（例如预测过程试图调用工具）时都不发出，
  所以并非每轮都有预测。`set_prompt_suggestions_paused` 在这个版本里只应答、不生效。
- Codex 0.172.0 对 `thread/prediction/request` 返回 `-32601 not implemented yet`，目前无法取得预测。
- 每条预测都是一次额外的模型请求，计入用户的套餐。

## 决策

1. **端口只增加一个事件和一个启动开关。** `AgentTurnEvent::PromptSuggestion(String)` 表示 Provider
   为刚结束的轮次预测的下一条提示词，在前台轮次之外上报，不进入 Timeline。
   `AgentSessionSpec.prompt_suggestions` 表示宿主会展示预测；adapter 只在它为真时向原生程序索取，
   该字段与 `confinement` 一样不随 Agent 持久化。不能产生预测的 adapter 无需任何改动。
2. **是否索取由运行时在启动会话时决定一次。** 条件为：交互式启动（读取归档历史不算）、Agent 不是内部会话、
   没有“由其他 Agent、定时任务运行或 Bot 启动”的标签（与后台完成通知复用同一组标签），并且 daemon 配置
   `promptSuggestions` 未关闭（缺省为开启）。判定放在所有主会话启动共用的 `prepare_launch` 中。
3. **建议的生命周期归宿主。** 运行时把建议写入 Agent 记录的 `runtimeInfo.extra.promptSuggestion`
   （与 `lastUsage` 相同的宿主事实，经延迟状态写入），Provider 再次上报运行时信息时保留它；
   任何新轮次开始时清除，包括宿主提交的输入和 Provider 自行开始的轮次。下列预测直接丢弃且不使会话失败：
   轮次已被后续轮次取代、该轮由定时任务发起、该轮失败或被取消、设置已关闭、文本为空、超过 2000 字符或含控制字符。
   修改设置后，已启动的会话在下次启动前仍可能产生预测，但不再被保存；此前保存的建议留在记录上直到该 Agent 的下一轮。
   命令目录变化导致输入准入被回滚时没有轮次运行，被清除的建议随之恢复。
4. **客户端只读取这一事实，不设 Provider 白名单。** 草稿为空且 Agent 没有活动轮次或在途提交时，
   输入框以建议的首行代替占位文字；桌面按 Tab（不显示额外提示行）、紧凑布局点按「使用建议」即可把完整建议填入草稿，
   填入后是普通文本，不会自动发送。客户端同时读取主机的 `promptSuggestions`：关闭后立即不再展示已保存的建议，未上报该设置的旧 daemon 视为开启。Shift+Tab 与命令补全的按键优先级不变。
5. **Codex 暂不接入。** 协议已声明但原生程序尚未实现；待其可用后在 `provider-codex`
   内把通知映射为同一事件即可，运行时与客户端无需改动。Ait 不自行编写提示词去生成预测。

## 后果

用户在自己发起的 Claude Code 对话里，每轮结束多一次小的模型请求，可在
**设置 → 主机 → 智能体 → 建议后续提示词** 关闭。强制开启的环境变量同时绕过 Claude Code 自己的
`promptSuggestionEnabled` 用户设置和它对长期未采纳建议的退避，因此是否预测只由 Ait 的主机设置决定。
定时任务在用户自己的 Agent 上发起的轮次仍会让 Claude Code 预测一次（进程启动时已开启，且暂停控制不生效），
其结果被丢弃；这部分开销在原生暂停控制可用后再消除。

现行规则见 [Provider 规格](../../architecture/provider.md#后续提示词建议)。
