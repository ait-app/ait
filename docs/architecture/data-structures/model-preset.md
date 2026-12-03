# Provider 模型预设

模型预设是某个 Provider 之下一组命名的模型选择：主模型、思考等级，以及各模型角色和备选模型链。
应用一个预设等于一次替换这一整组选择，但不改变模式、权限等无关配置。

它和 [Agent](agent.md) 不是一回事。Agent 是独立目录里带版本的执行配置；模型预设从属于某个 Provider，
没有版本，按名字识别，并且真的被 [Session](session.md) 引用。生效规则见
[Provider 规格](../provider.md#模型预设)。

## 标识

预设没有独立的 ID。识别一个预设需要三项：

- **Provider**：预设不跨 Provider。
- **来源层 `source`**：`ait`（Ait 自己保存）、`global`（原生程序的全局库）或 `project`（原生程序的项目级库）。
- **名字 `name`**：在一个 Provider 的一个来源层内唯一。

同名预设可以同时存在于不同来源层，所以只凭名字不能确定是哪一个。对于项目级来源，
解析哪一层生效还取决于目录，Session 因此连同目录一起记录所选预设。

## 层次

| 层               | 类型                                                               | 位置                                                                                    |
| ---------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 内容与限额       | `ProviderPreset`                                                   | [`domain::preset`](../../../crates/domain/src/preset.rs)                                |
| 存储能力与来源   | `PresetBackend`、`PresetDescriptor`、`PresetSource`、`PresetEntry` | [`provider_core::ports::preset`](../../../crates/provider/core/src/ports/preset.rs)     |
| 运行时服务       | `PresetService`                                                    | [`provider::service::presets`](../../../crates/provider/runtime/src/service/presets.rs) |
| Session 中的选择 | `ModelPresetState`、`ModelPresetReference`                         | [`domain::agent_runtime`](../../../crates/domain/src/agent_runtime.rs)                  |

## 两种存储归属

每个 adapter 声明自己的预设存在哪里（`PresetBackend`），运行时据此分派，不按 Provider 名称分支：

- **`ait`**：Provider 没有原生预设库。预设作为 `providers.<id>.modelPresets` 保存在 daemon 配置里，
  由运行时的 `PresetService` 管理。
- **`native`**：Provider 自己有预设库，由 adapter 读写原生文件。adapter 把原生定义投影成同一个
  `ProviderPreset` 形状，Ait 不另存一份。

`PresetDescriptor` 用四个布尔值说明这个库支持哪些操作（新建、原地修改、删除、重命名），
外加不可用时给用户看的原因。原生库通常只暴露保存与删除，重命名在那里不是原子操作，所以单独列出。

## 关键字段

`ProviderPreset`：

- `name`：预设名。
- `model`：必填的主模型。
- `thinkingOptionId`：可选的思考或推理强度选项。
- `featureValues`：Provider 功能值的映射，角色和备选链也放在这里：
  - `modelRole.<角色>` 给某个角色指定模型，有哪些角色由各 Provider 自己定义。
  - `modelFallback.<角色>` 的值为 `"native"`（沿用原生行为）或一个有序的备选模型选择器数组。

这个形状故意与客户端的选择包一致，所以应用预设就是把这几项复制过去。

读取列表时返回的 `PresetEntry` 在预设内容之外带上 `source` 和 `editable`。这两项只是读取投影，
说明这条定义归哪一层、能否通过所属库的编辑入口修改，不会写回预设内容。

## Session 如何引用预设

Session 记录的 `modelPreset`（`ModelPresetState`）保存的是**身份和恢复信息**，不是预设内容的副本：

- `selected`（`ModelPresetReference`）：所选预设的 `name`、`source`，解析生效层所用的目录 `cwd`，
  以及绑定这次选择的 Session 目录 `agentCwd`（新建 worktree 时两者不同）。
  用户手动改了某个角色之后，选择变成自定义，这一项清空。
- `baseline` 与 `baselineThinking`：第一次选中预设之前，用户原本的角色、备选链和思考等级。
  切回普通模型时用它们恢复。
- `owned`：哪些字段目前仍由预设掌管，离开预设时只恢复这些字段。

记录里另有 `configRevision`，是期望配置的单调修订号，用来拒绝基于过期读取的预设操作。

## 不变量

- **按身份引用，不按值猜测。** 宿主持久化的是预设的身份。后续回合读取所选预设的**当前**内容，
  所以编辑预设会影响已经选中它的 Session。
- **缺失时明确报错。** 来源变化或预设不存在时报错，不静默换成另一层的同名预设。
- **普通模型与预设互斥。** 一个 Session 要么使用独立的模型设置，要么选中一个预设；
  后者期间独立设置被保存在 `baseline` 中等待恢复。
- **写入前校验。** 名字、模型路由、功能值的数量与大小都有上限，重复名字被拒绝；
  同一 daemon 上对 Ait 库的读改写共用一把串行锁。
- **坏记录不阻断整个库。** 指向失效模型或不支持的思考等级的预设在选择时标为不可用，
  但仍然可以查看、修复或删除。
