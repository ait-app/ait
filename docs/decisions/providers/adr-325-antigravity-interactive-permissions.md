---
id: ADR-325
status: accepted
date: 2026-11-30
amends:
  - providers/adr-312-antigravity-acp-migration.md
paths:
  - crates/provider/antigravity
  - packages/protocol/src/provider-manifest.ts
---

# ADR-325：Antigravity 原生交互审批

## 背景

ADR-312 的普通模式延续无人值守时直接拒绝审批的策略，导致 Local Permissions 无法完成
本应等待用户确认的工具操作。官方 ACP 支持客户端显示原生允许和拒绝选项；Ait 已有通用审批卡片与
Provider 权限端口，不需要另建权限协议。
参见 [AGY ACP 权限说明](https://antigravity.google/docs/ide/extensions/acp#permissions)。

## 决策

修订 ADR-312“配置切换与权限边界”中普通模式自动拒绝原生审批的部分：

- 交互会话将 `session/request_permission` 交给现有 Provider 权限链路，保留原生选项的 ID、标签和
  允许／拒绝语义，等待用户选择后回传该选项。选项数量和授权范围由 AGY 决定；Ait 不替用户选项，
  不把一次允许扩大为 Full Access，也不自行修改原生全局权限规则。
- 读写 ACP 仍由单一 worker 持有；审批答复必须关联当前未决请求，并在写入原生连接后确认。
  无效、过期或行为与选项不符的答复被拒绝，不能改变工具输入或授权后续调用。
- 取消先以 ACP `cancelled` 撤回未决回调，再发送 `session/cancel`。关闭、故障和 prompt 终态都清理
  未决请求并发布对应撤回事件；恢复客户端可从现有 snapshot 取得仍有效的审批。
- 用户拒绝显示普通信息卡片，保留原生工具拒绝状态；原生正常结束，包括空回复，不转成整轮错误。
  认证、传输和协议故障仍按真实失败处理。
- Full Access 继续由显式的 `--dangerously-skip-permissions` 实现；AGY 本地规则已允许或拒绝的调用
  继续由原生处理。无人值守 Bot 保留 runtime 的自动拒绝策略。

## 后果

Local Permissions、Accept Edits、Auto 和 Plan 中需要确认的操作可以使用相同的原生审批体验。
依赖与 Provider 协议没有新增边界，原生凭据和权限规则仍归 AGY；仅替换 adapter 的交互审批策略，
不为后台 Bot 引入用户等待。
