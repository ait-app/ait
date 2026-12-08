---
id: ADR-995
status: accepted
date: 2026-12-09
amends:
  - providers/adr-327-provider-prompt-suggestions.md
paths:
  - crates/provider/codex
---

# ADR-995：Codex 在预测模式的临时分叉中预测后续提示词

- 修订：[ADR-327](adr-327-provider-prompt-suggestions.md) 第 5 条只对 Codex 改变：Codex 已接入，预测指令由 Ait
  提供；第 1 至 4 条不变，没有原生预测的 Provider 仍不显示建议。

## 背景

ADR-327 之后只有 Claude Code 产生后续提示词。Codex 0.174.0 对 `thread/prediction/request` 仍返回
`-32601 not implemented yet`，但 Codex 应用在客户端预测。对 0.174.0 app-server 的实测：

- 父轮次 `turn/completed` 之后，对同一 app-server 中已加载的父线程调用 `thread/fork`，`ephemeral`、`excludeTurns`、
  `experimentalPredictionMode` 同时为真（缺 `excludeTurns` 返回 `-32600`）。预测模式要求父线程在同一进程中已加载，
  不能与配置覆盖、`path`、`lastTurnId` 或 `beforeTurnId` 同用；`experimentalDisablePredictionMcp` 关闭分叉中的 MCP。
- Codex 程序没有内置的预测提示词：客户端在分叉上 `turn/start` 一条预测指令，再读取分叉的 `agentMessage`。
- 分叉保留完整对话：18,626 个输入 token 中 16,256 个命中提示缓存，约 3.3 秒、18 个输出 token 给出预测，
  分叉不出现在 `thread/list`。
- 分叉保留父线程的工具（稳定特性 `prediction_preserve_parent_tools`）与审批策略。预测轮次的 `turn/start` 接受
  `approvalPolicy: untrusted` 与 `sandboxPolicy: readOnly`，缓存命中与预测结果不变；即使配置 `xhigh`，分叉也不产生
  推理 token。

## 决策

1. **Codex adapter 在会话自己的 app-server 上用预测模式分叉。** 会话以 `AgentSessionSpec.prompt_suggestions` 打开、
   主线程轮次完成且没有待回答的权限、问题或计划时，adapter 在下一次服务会话时分叉（另加
   `experimentalDisablePredictionMcp`），再在分叉上开始一轮。与 Codex 应用一样，预测指令由 Ait 提供，以 Claude Code
   的预测要求为蓝本，只存在于 Codex adapter 中。只对报告 0.174.0 及以上版本的 Codex 分叉。
2. **预测轮次不能行动。** 这一轮以只读 sandbox 和 `untrusted` 审批运行，不覆盖推理强度；分叉请求的每一次审批都被直接拒绝。
3. **分叉的事件不属于会话。** 分叉线程的通知在子会话发现、权限、用量与 Timeline 之前截下。只有会话仍空闲、预测轮次
   完成且回答非空时上报 `AgentTurnEvent::PromptSuggestion`；期间会话轮次开始或结束都使它作废，被放弃的分叉不中断、
   自行结束。运行时按 ADR-327 保存、丢弃与清除，客户端无需改动。
4. **没有原生预测的 Provider 不显示建议。** 曾考虑让 Ait 用 metadata 生成器（生成标题所用的模型）为它们生成预测，
   已否决：每个轮次多一次在另一个模型上、没有提示缓存的请求，并且要把对话片段发给该模型，候选回退时还会发给另一个
   Provider。

## 后果

- 用户自己发起的 Codex 对话每个完成的轮次多一次请求，在同一模型的临时分叉中进行，复用提示缓存，计入用户的 Codex 套餐。
- 分叉的 token 用量与它的其他事件一起被截下，因此不出现在 Ait 的用量记录中。
- 定时任务在用户自己的 Codex Agent 上发起的轮次仍会分叉预测一次，结果被运行时丢弃，与 ADR-327 所述 Claude Code 的
  情形相同。
- Codex 0.174.0 以下的版本，以及 OpenCode、Pi、Oh My Pi、DeepSeek Harness、MiniMax Code 和 Antigravity 不显示建议。

现行规则见 [Provider 规格](../../architecture/provider.md#后续提示词建议)和
[Codex 规格](../../architecture/providers/README.md#codex)。
