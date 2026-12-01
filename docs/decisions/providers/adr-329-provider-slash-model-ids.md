---
id: ADR-329
status: accepted
date: 2026-12-01
amends:
  - providers/adr-180-omp-native-rpc-provider.md
  - providers/adr-082-deepseek-harness-native-host.md
  - providers/adr-248-omp-paseo-native-rpc.md
  - daemon/adr-148-daemon-mcp.md
paths:
  - crates/provider/native/src/model_route.rs
  - crates/provider/omp
  - crates/provider/deepseek-harness
  - crates/api/src/mcp
  - apps/mobile/src/provider-selection
  - apps/mobile/src/schedules/schedule-form-model.ts
  - apps/mobile/src/agent-profiles
  - apps/mobile/src/bots/bot-setup.tsx
  - apps/mobile/src/components/provider-preset-form.ts
  - apps/mobile/src/composer/vibe-model.ts
---

# ADR-329：OMP 与 DeepSeek Harness 的模型 ID 改为 `provider/model`

## 背景

MCP 的 `agent_create` 以 `provider/model` 选模型。八个 Provider 中六个的模型 ID 是普通字符串
（`claude`、`codex`、`antigravity`、`minimax-code`、`opencode`、`pi`），其中 Pi 已用
`<原生 provider>/<模型>`。OMP（[ADR-180](adr-180-omp-native-rpc-provider.md) 第 5 条）与
DeepSeek Harness（[ADR-082](adr-082-deepseek-harness-native-host.md)）用 `["provider","model"]`
JSON 字符串，于是组合成 `omp/["mafia","MiniMax-M78"]`：调用方要把带转义引号的 JSON 原样抄进另一段
JSON，拼法也无法从约定推出，Agent 只能逐个试。JSON 数组当初用来避免不同模型服务的同名模型冲突；
按第一个斜杠切分同样能区分，因为原生 provider 名不含斜杠，模型名可以含。OMP 自己的 `--model` 参数、
`model_change` 记录和角色选择器本来就是这个写法。

## 决策

- OMP 与 DeepSeek Harness 的模型 ID 为 `<原生 provider>/<模型>`，按第一个斜杠切分；模型目录、
  `runtimeInfo.model`、导入与回放得到的配置、预设和 Vibe worker 都输出这一形式。编解码在
  `provider_native::model_route`，两个 adapter 共用。
- 旧的 JSON 数组继续可读：adapter 在每个入口先按数组解析，再按斜杠解析，所以已保存的 Agent
  配置、预设、定时任务和 profile 不需要迁移。输出只用新形式；旧值在下一次模型变更或运行时信息
  回写时被替换。
- DeepSeek Harness 的 ACP profile 由上游给出模型选项的值，上游用 JSON 数组。adapter 在边界换成
  `provider/model`，选择时找回上游的原值再发送；不是数组的值原样透传。
- MCP 的 `provider_model_list` 给每个模型加 `providerModel`，即 `<Ait provider>/<模型 ID>`，
  可原样作为 `agent_create`、`provider_get` 与定时任务工具的 `provider` 参数。OMP 的值形如
  `omp/mafia/MiniMax-M78`。
- 客户端按 ID 查找模型时，把保存的 JSON 数组引用当作对应的 `provider/model`（标 `COMPAT(modelRouteIds)`），
  以兼容本地保存的 profile、收藏、定时任务和 Bot 执行设置。模型选择器、定时任务表单、profile 摘要和 Bot
  设置都经 `provider-selection/model-catalog` 的 `findModelByReference` / `isModelReference` 比较。

## 后果

所有 Provider 的 `provider/model` 组合都是不带引号的斜杠串。原生 provider 名含斜杠的模型无法表示；
OMP 与 DeepSeek Harness 目前都没有这样的名字，OMP 自己的选择器也无法表示它。升级后的主机向旧客户端
发送斜杠 ID：旧客户端按普通限定名处理，模型仍可选择，预设表单里的供应商分组依赖 `metadata`，不受影响。
[ADR-248](adr-248-omp-paseo-native-rpc.md) 第 2 条保留的“JSON 数组模型 ID”随之改为斜杠形式。
跨主机调用 `provider_model_list` 时，`providerModel` 由执行调用的主机添加；尚未升级的对端不返回该字段，
调用方按 `<provider>/<id>` 自行组合。
