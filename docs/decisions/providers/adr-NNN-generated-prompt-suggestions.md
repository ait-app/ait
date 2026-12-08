---
id: ADR-NNN
status: accepted
date: 2026-12-08
amends:
  - providers/adr-327-provider-prompt-suggestions.md
paths:
  - crates/provider/core
  - crates/provider/runtime
  - crates/provider/codex
  - crates/provider/claude
  - crates/domain/src/summary.rs
---

# ADR-NNN：Codex 在预测分叉中预测，其余 Provider 的后续提示词由 Ait 生成

- 修订：[ADR-327](adr-327-provider-prompt-suggestions.md) 第 5 条（Codex 暂不接入、Ait 不自行编写提示词去生成预测）
  被取代；第 1 至 4 条的事件、保存、清除与客户端展示不变，生成的建议走同一条路径。

## 背景

ADR-327 之后只有 Claude Code 产生后续提示词，其余 Provider（Codex、OpenCode、Pi、Oh My Pi、DeepSeek Harness、
MiniMax Code、Antigravity）的用户从未看到建议。实测：

- Codex 0.174.0 对 `thread/prediction/request` 仍返回 `-32601 not implemented yet`，但 Codex 应用在客户端预测：
  父轮次 `turn/completed` 之后对同一 app-server 中已加载的父线程调用 `thread/fork`
  （`ephemeral`、`excludeTurns`、`experimentalPredictionMode` 同时为真；缺 `excludeTurns` 时返回 `-32600`），
  再在分叉上 `turn/start` 一条由客户端提供的预测指令，读取分叉的 `agentMessage`。分叉保留完整对话，实测
  18,626 个输入 token 中 16,256 个命中提示缓存，约 3.3 秒、18 个输出 token 给出预测，且不出现在 `thread/list`。
  预测模式要求父线程在同一进程中已加载，不能与配置覆盖、`path`、`lastTurnId` 或 `beforeTurnId` 同用。
- 其他 Provider 既没有预测事件，也没有可复用的分叉预测模式。
- 标题、分支名和提交信息已经通过共享的 metadata 生成器调用便宜模型（[ADR-058](adr-058-daemon-metadata-generation.md)、
  [ADR-101](adr-101-provider-summary-generator.md)），候选顺序、预算与原生隔离都已存在。

## 决策

1. **adapter 声明自己是否预测。** `AgentClient::predicts_prompts()`（默认 `false`）表示 adapter 在会话以
   `AgentSessionSpec.prompt_suggestions` 打开时自己上报 `AgentTurnEvent::PromptSuggestion`。Claude Code 与 Codex 声明为真，
   运行时按声明决定，不比较 provider id。
2. **Codex 在会话自己的 app-server 上用预测模式分叉。** 轮次完成且没有待回答的权限、问题或计划时，adapter 在下一次
   服务会话时分叉并开始预测轮次；分叉另加 `experimentalDisablePredictionMcp`，指令要求不使用工具。分叉保留父线程的
   工具（Codex 稳定特性 `prediction_preserve_parent_tools`）与审批策略，因此预测轮次以只读 sandbox
   （`sandboxPolicy: readOnly`）和 `untrusted` 审批运行，它请求的每一次审批都被直接拒绝；实测这两项不影响提示缓存与预测结果。
   预测轮次不覆盖推理强度：实测即使配置为 `xhigh`，分叉也不产生推理 token。分叉线程的通知
   一律在会话的流、Timeline、用量与权限处理之前截下，它发出的原生请求直接拒绝；只有在会话仍空闲、预测轮次完成且
   回答非空时上报，期间开始或结束的会话轮次使其作废。只对已知支持预测模式的 Codex 0.174.0 及以上版本分叉。
3. **其余 adapter 由运行时用 metadata 生成器预测。** 轮次结束且 ADR-327 的判定为保存（用户发起、非内部、
   无自动化标签、非定时任务轮次、轮次完成、设置未关闭）、而 adapter 不自己预测时，运行时以新的
   `SummaryKind::PromptSuggestion` 请求共享生成器。源材料是用户最后一条消息的开头与 Agent 最终回复的结尾
   （各数千字符以内，输入信封只取正文，凭据形态的文本被遮蔽）；候选与标题相同：用户配置的 metadata 生成 Provider
   优先，其次是该 Agent 自身 Provider 的便宜模型，再其次是其他 Provider。输出为 `{"suggestion": string|null}`，
   `null` 或空串表示不建议；每个候选只请求一次，不做修复重试。全主机同时最多两次生成，满额时该轮不生成。
4. **生成结果遵守与原生预测相同的生命周期。** 生成任务挂在该 Agent 的活动会话上，不占用会话的执行通道；
   下一轮开始（宿主提交或 Provider 自行开始）或会话关闭时取消。完成时只在仍无活动轮次、设置仍开启时经
   `suggestions::text` 校验后写入 `runtimeInfo.extra.promptSuggestion`；失败、超时或沉默只记日志。
5. **预测指令共享。** 什么是好的预测（预测用户会输入什么而不是应该做什么、示例、不评价不提问不以 Agent 口吻、
   不引入新想法、一句 2 至 12 个词并沿用用户的语言与风格、下一步不明显或话题敏感时沉默）定义为
   `provider_core::ports::agent_session::PROMPT_PREDICTION`，运行时与 Codex 各自只补充回答与沉默的方式。
   这一条取代 ADR-327 第 5 条的“Ait 不自行编写提示词”。客户端不能请求这一种类：`SummaryKind` 不经过线路协议，
   客户端可触发的生成只有提交信息与 PR 文案。

## 后果

- 每个符合条件的已完成轮次多一次模型请求。Codex 的预测在同一模型的临时分叉里进行，复用提示缓存，计入用户的
  Codex 套餐；其余 Provider 的预测使用标题所用的 metadata 生成模型（未配置时是该 Provider 的便宜模型），
  与标题一样把对话片段发给该模型，候选回退时可能发给另一个 Provider。
- Codex 分叉的 token 用量与它的其他事件一起被截下，因此不出现在 Ait 的用量记录中，但仍计入用户的 Codex 套餐。
- Claude Code 仍自己预测，规划模式、限额被拒或请求按额外用量计费时不预测；Ait 不替它补生成。
- 定时任务在用户自己的 Codex Agent 上发起的轮次仍会让 Codex 分叉预测一次，结果被运行时丢弃，与 ADR-327 所述
  Claude Code 的情形相同。Codex 0.174.0 以下的版本没有建议。
- 生成的建议在客户端与原生预测无从区分，主机设置 `promptSuggestions` 同时控制两者。

现行规则见 [Provider 规格](../../architecture/provider.md#后续提示词建议)。
