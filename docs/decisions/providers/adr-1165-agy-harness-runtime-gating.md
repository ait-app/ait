---
id: ADR-1165
status: accepted
date: 2026-12-21
amends:
  - providers/adr-331-agy-owned-harness-observation.md
paths:
  - crates/provider/antigravity
---

# ADR-1165：AGY 同进程 harness 默认开启，仅在捕获运行期错误时关闭

## 背景

ADR-331 在连接同进程 AGY 本地 harness 前，同时要求版本号与内置 protobuf 描述符满足事前校验，
失败时在启动阶段撤回 `/btw`、Orchestrator 阶段与原生子代理观测／控制。但 AGY CLI 更新频繁，
按版本号或整份描述符指纹（甚至字段级预检契约）在启动前拒绝连接，会导致新版本在没有任何实际故障
的情况下默认丢失这些扩展能力。

## 决策

修订 ADR-331 中关于版本与 schema 预检的要求，其余进程归属、回环地址、身份校验、只读 SQLite 和
不重试输入等边界不变：

- **默认启用，不再做版本或二进制 schema 预检**：移除 `harness` 对 AGY 版本号与可执行文件内嵌
  protobuf 契约的前置准入检查，也不在 Provider 诊断中提前扫描二进制或宣告扩展不可用。
- **在真实运行期边界校验并按错误关闭**：
  - 连接前仍只从本进程私有 `--log-file` 读取回环 HTTP 端口，禁用系统代理和重定向，并通过
    `GetConversationMetadata` 确认 `rootConversationId` 与主会话一致；任一步失败记录告警并仅停用
    受影响扩展，主 ACP 会话继续可用。
  - `/btw` 仍通过独立的辅助 ACP 进程启动，在 `bind` 或 `side_model` 捕获错误时关闭辅助进程组；
    被拒绝（`Rejected`）时映射为 `Unavailable`，瞬时通信或服务端错误保留 `Failed`，并继续执行
    `verify_side` 与禁工具检查。
  - 观测流与子项控制仍校验原生父子关系和 Connect 帧格式；初始轨迹快照、流读取或子项控制捕获错误时
    记录告警，根流出错时将 bridge 标为断开并将 Orchestrator 状态置为 `unknown`，不重试输入。
- **SQLite 恢复按需提取模型枚举**：`harness/schema.rs` 仅在执行可选的 SQLite 历史恢复时，
  有界读取 `codeium_common.proto` 以解析 `Model` 枚举；读取或解析失败只跳过该次恢复，不影响实时扩展。

## 后果

- AGY 发布新版本后无需等待 Ait 更新版本表或重跑预检即可继续使用 `/btw`、Orchestrator 阶段和
  原生子代理观测／控制；只有真正遇到不兼容响应或连接错误时才会自动降级并留存日志。
- 不再依赖 `sha2` crate 做整文件指纹校验，仅保留 `memchr` 与 `harness/history/wire.rs` 的有界读取。
- 若未来 AGY 修改私有 RPC 语义但未返回 HTTP 错误，仍依赖运行期身份校验、禁工具检查和状态机边界
  失败关闭；诊断不再在未发起会话时预先报告扩展可用性。
