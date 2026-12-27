---
id: ADR-1260
status: accepted
date: 2026-12-27
amends:
  - providers/adr-299-runtime-reads-adapter-capabilities.md
paths:
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/runtime/src/service/agent_manager.rs
  - crates/provider/runtime/src/service/agent_manager/preset_selection.rs
  - crates/provider/codex-cloud
---

# ADR-1260 恢复会话前由 adapter 校验配置与持久句柄的绑定

## 背景

CodexCloud 在线程创建时确定模型和环境。Host 重启后，Agent 已有持久句柄，但还没有活动 Session。
这时单独看模型和环境，两者都可能是合法选择。若先保存变更，等到续聊才检查原线程的绑定，
用户会收到配置成功的响应，却无法再用这份配置恢复原线程。切换模型预设也能触发同一问题。

## 决策

沿用 [ADR-299](adr-299-runtime-reads-adapter-capabilities.md) 的职责划分，扩展 adapter 的行为声明。
运行时在无活动 Session 时保存配置前，以及解析出预设的有效配置后，把持久句柄和候选配置交给
`AgentClient::accepts_saved_config` 校验。adapter 只读已有数据，无需启动原生进程或访问网络。
默认实现允许通过，活动 Session 继续校验运行中的约束。

CodexCloud 在配置校验与恢复时共用同一套绑定规则。空草稿可重新选择模型和环境。
取得原生线程 UUID 后，任何与原模型或环境冲突的更改都会在写入前被拒绝。

## 后果

运行时无需解释各 Provider 的私有持久化数据。SDK 把 `nativeHandle` 约定为可选字符串，
CodexCloud 将结构化状态保存在 `metadata.cloudBinding`，并兼容旧句柄中的对象。
新建或重新保存的会话若要在旧 Host 上恢复，旧 Host 也需要支持读取该字段。
