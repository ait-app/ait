---
id: ADR-331
status: accepted
date: 2026-12-01
amends:
  - providers/adr-312-antigravity-acp-migration.md
  - providers/adr-300-parent-owned-subagent-controls.md
paths:
  - crates/provider/antigravity
  - crates/provider/core
  - crates/provider/runtime
  - crates/api/src/mcp
  - packages/protocol
  - apps/mobile/src
---

# ADR-331：AGY 同进程观测与经过验证的后代控制

后续修订：[ADR-1165](adr-1165-agy-harness-runtime-gating.md) 移除版本号与内置 protobuf schema 预检，改为默认启用同进程 harness 扩展并仅在捕获运行期错误时关闭受影响能力；其余边界不变。
后续修订：[ADR-1174](adr-1174-agy-harness-root-steering.md) 允许主会话活跃轮次中的纯文本插话经同进程 harness `SendUserCascadeMessage` 提交，并动态声明 `supportsSteer`。

## 背景

ACP 负责 AGY 主会话，但其转发的子工具事件不足以建立原生父子目录，Orchestrator 内部交接也不应
被解释为子代理或用户修改了选定模型。独立启动 CLI 会产生另一个 writer，无法补足这些身份语义。
ADR-300 的直接子节点限制还使原生递归后代无法通过已有 owner 接受控制。

## 决策

修订 ADR-312 的主通道边界：ACP 继续独占输入接纳、图片、会话 MCP、审批答复和轮次结算；
AGY adapter 可以连接自己启动的同一进程的本地 harness，读取原生状态并发送子项控制。
端点仅从该次启动明确指定的私有日志取得，不扫描或接管其他进程；连接绕过系统 HTTP 代理，
禁止跳转，限定请求和流帧大小。原生版本及 schema 不匹配时失去扩展能力，主 ACP 会话保持可用。

- 子项必须同时具有原生创建结果和一致的父子、根会话元数据。历史与状态归统一 observed Agent，
  打开子项不创建 writer；工具启动回执不能替代子项终态。Shell、辅助 headless 及角色交接不登记子项。
- 修订 ADR-300 的直接子节点限制：adapter 显式选择支持后代控制时，runtime 沿已验证且当前有效的
  observed 链回溯同一个 live owner。跨树、孤儿、环、陈旧关系均拒绝；其他 adapter 保持原限制。
  控制能力取活动会话的真实声明，权限不能从持久快照复活。控制接纳、原生回执和目标终态分别记录；
  不确定的写入不自动重发，停止单项不解释为停止整树。
- Orchestrator 配置与运行事实分离。角色由原始规划／执行模型对、execution ID、step index 与实际生成
  模型关联；通用响应类型和助手文字不是角色依据。迟到记录只能补足对应执行，不能覆盖较新的事实。
  观测失效显示未知，不修改 Profile、Preset 或用户选定模型，也不从第二通道重复累计用量。
- 审批保留真实请求者和原 owner。只有原生子身份及调用身份均经过核验才归到子视图；答复仍通过原
  writer，不能借审批打开 observed writer，或将无法归属的子请求默认为主请求。
- 子代理工具能力在原生创建前限定，运行中权限更改必须得到原生确认并明确生效时点。无独立子会话
  setter 时，不用全局 preset 或父会话模式变更假装指定子项的权限变更。
- 委托前额度查询复用账号身份绑定的 usage cache。额度池与模型的关联必须有来源；绝对总量、模型
  关联或新鲜度未知时明确返回未知。消耗速度只比较同账号、同池、同重置周期的连续原生快照，本机
  token ledger 不等同整个账号额度。耗尽不解释为登录丢失，不静默改用另一模型。
- 原生 SQLite 使用短只读事务读取已核验 conversation 的元数据，包含 WAL 中的已提交变更；
  不使用 immutable 模式，不扫描未知会话，不读取工具 payload 或隐藏推理。恢复数据进入与实时流
  相同的阶段映射器；静态快照只提供历史事实，不能恢复当前阶段、控制权或审批归属。
- `/btw` 经独立辅助 ACP 进程创建原生 SIDE_QUESTION 分支，主会话不被恢复或接管。侧问答冻结
  可读上下文和已核验模型选择，关闭工具及 MCP；取消仅回收侧问答所属进程组。

## 后果

AGY 私有 schema 的适配和验证留在 provider-antigravity，不进入共享 ACP 层；runtime 只使用类型化
端口和 adapter 声明，不按 provider 名分支。内部接口兼容失败不会重放用户输入；它也不能算作完整
功能验收通过。实现与发布门槛继续由[工作计划](../../plans/agy-orchestration.md)跟踪。
