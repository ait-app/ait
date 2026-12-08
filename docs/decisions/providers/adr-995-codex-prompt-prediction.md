---
id: ADR-995
status: accepted
date: 2026-12-09
amends:
  - providers/adr-327-provider-prompt-suggestions.md
paths:
  - crates/provider/codex
  - crates/provider/core
  - crates/provider/runtime
  - crates/metadata/src/daemon/protocol.rs
  - crates/persistence/src/storage/daemon_config.rs
  - packages/protocol/src/messages.ts
  - packages/protocol/src/agent-types.ts
  - apps/mobile/src/components/provider-diagnostic-sheet.tsx
  - apps/mobile/src/composer/prompt-suggestion.tsx
---

# ADR-995：Codex 使用 `thread/sample` 预测后续提示词与按 Provider 开关

- 修订：[ADR-327](adr-327-provider-prompt-suggestions.md) 第 2、4、5 条：
  - 第 5 条对 Codex 改变：Codex 已接入，使用 app-server 原生 `thread/sample` 接口预测，指令由 Ait 提供；
    没有原生预测能力的 Provider 仍不显示建议，Ait 也不用其他模型代为生成。
  - 第 2 与第 4 条扩展：在保留主机总开关 `promptSuggestions` 的同时，增加按 Provider 开关
    `providers.<id>.promptSuggestions`（缺省继承主机开关），仅对声明 `supports_prompt_suggestions`
    的 Provider 在设置详情中展示。

## 背景

ADR-327 之后只有 Claude Code 产生后续提示词。Codex app-server 对 `thread/prediction/request`
仍返回 `-32601`，但自 0.164 起提供专为输入框预测设计的 `thread/sample` 与 `thread/sample/cancel`
（Codex 官方应用、T3 Code 与 Orca 均走该路径）：

- 父轮次 `turn/completed` 后，在原线程上发 `thread/sample`，带 `expectedTurnId`、客户端预测指令、
  `effort: "low"` 以及 `composer_predictions` 来源标记（`threadSource`、`turnTrigger` 与
  `responsesapiClientMetadata.generation_trigger = "composer_prediction"`）。
- `thread/sample` 复用原线程的模型与提示缓存（实测 18,756 输入 token 中命中 16,512），
  不创建新线程、不修改持久对话历史；模型试图调用工具时不执行并返回 `text: null`。
- 相比此前考虑的 `thread/fork` 预测模式分叉，无需维护分叉线程路由或拦截拒绝审批。
- 不同 Provider 的模型计费和套餐额度不同，用户需要能够单独开启或关闭 Claude Code 与 Codex 的预测。

## 决策

1. **Codex adapter 使用 `thread/sample` 异步采样。** 会话以 `AgentSessionSpec.prompt_suggestions` 打开、
   主线程轮次 `completed` 且没有待回答的权限、问题或计划时，adapter 在下一次 `service_realtime`
   通过非阻塞后台请求发 `thread/sample`（不阻塞会话和后续用户输入），参数与 Orca / Codex 测试一致：
   `effort: "low"`、`threadSource: "composer_predictions"`、`turnTrigger: "composer_predictions"`、
   `responsesapiClientMetadata: { "generation_trigger": "composer_prediction" }`，超时边界 45 秒。
   模型返回空或 `NO_PREDICTION` 时忽略；仅在会话仍空闲且未超时时上报 `AgentTurnEvent::PromptSuggestion`。
2. **新轮次取消与旧版降级。** 任何新轮次开始（用户提交或原生 `turn/started`）或超时都会作废在途采样，
   发 `thread/sample/cancel` 并丢弃迟到回复。若运行中的 Codex 进程以 `-32601` 或 unknown-variant
   `-32600` 拒绝 `thread/sample`，则在该进程生命周期内标记不支持并不再请求；进程重建时重置探测状态。
3. **能力声明与按 Provider 开关。** `AgentClient::supports_prompt_suggestions` 默认 `false`，仅 Claude Code
   与 Codex 返回 `true`，并在 Provider 快照中发布 `supportsPromptSuggestions`（遵循 ADR-299，客户端不硬编码
   Provider ID）。daemon 配置在 `providers.<id>.promptSuggestions` 支持可选布尔值（缺省继承主机总开关
   `promptSuggestions`）；运行时与客户端输入框仅在主机开关与对应 Provider 开关均未关闭时启用并展示建议。
   Provider 设置详情弹窗仅为 `supportsPromptSuggestions === true` 的 Provider 显示该开关；主机总开关关闭时
   该开关置灰并提示到 **主机 → 智能体** 重新开启。
4. **没有原生预测的 Provider 不显示建议。** 曾考虑让 Ait 用 metadata 生成器（生成标题所用的模型）为它们生成预测，
   已否决：每个轮次多一次在另一个模型上、没有提示缓存的请求，并且要把对话片段发给该模型，候选回退时还会发给另一个
   Provider。

## 后果

- 用户自己发起的 Codex 对话每个完成的轮次多一次 `effort: "low"` 的采样请求，复用提示缓存，计入用户的 Codex 套餐。
- 采样发生在前台轮次之外，其 token 用量不进入 Ait 的逐轮用量账本（与 Claude Code 的 `prompt_suggestion` 一致）。
- 定时任务在用户自己的 Codex Agent 上发起的轮次仍会采样一次，结果被运行时丢弃，与 ADR-327 所述 Claude Code 的情形相同。
- Codex 0.164 以下的版本（拒绝 `thread/sample` 后自动静默），以及 OpenCode、Pi、Oh My Pi、DeepSeek Harness、
  MiniMax Code 和 Antigravity 不显示建议。

现行规则见 [Provider 规格](../../architecture/provider.md#后续提示词建议)和
[Codex 规格](../../architecture/providers/README.md#codex)。
