---
id: ADR-961
status: accepted
date: 2026-12-06
supersedes: []
amends:
  - providers/adr-144-provider-error-reporting.md
  - providers/adr-162-codex-error-details.md
  - providers/adr-185-native-provider-failure-details.md
paths:
  - crates/provider/native/src/diagnostics.rs
  - crates/provider/native/src/diagnostics
  - crates/provider/codex/src/transport.rs
---

# ADR-961：JSON-RPC error 的 `data` 进入失败说明与诊断日志

## 背景

Codex app-server 和各 ACP Provider 以 JSON-RPC error 拒绝请求时，`message` 常常只是 `Internal error`
一类笼统说明，具体原因放在 `data` 里（例如 `data.details`）。
[ADR-185](adr-185-native-provider-failure-details.md) 只从 `data` 里挑 `message`、`error.message` 等已知字段，
其余丢弃；[ADR-144](adr-144-provider-error-reporting.md) 与 [ADR-162](adr-162-codex-error-details.md)
规定日志只记录结构化事实。结果是 Timeline 错误、`lastError` 和 daemon 日志里都没有原因，
每次都要绕开 Ait 直接运行原生 CLI 才能看到。

`data` 的字段没有跨 Provider 的约定，逐个字段放行跟不上各 CLI 的变化，这类故障又恰好发生在
还没适配的字段上。

## 决策

1. `code` 为整数的错误对象视为 JSON-RPC error，其 `data` 整体保留：字符串取原文，其他值取紧凑 JSON。
   其他形状的错误不读 `data`：OpenCode 的 `{name, data}` 等把请求头、响应正文放在同名字段里，
   仍只按 ADR-185 取明确的说明字段。
2. 失败说明在原因下一行追加 `data: …`，沿用既有的持久错误 Timeline、`lastError` 与 `turn_failed.error`，
   不增加 wire 字段。`data` 与原因共用 3072 字节预算，原因已占满时不显示 `data`，最终消息仍不超过
   4096 字节。错误没有可用 message 时，`data` 也足以替换此前的说明。
3. `Native provider diagnostic` 日志增加 `data` 字段，上限 3072 字节。这修订 ADR-144 第 1、4 条与
   ADR-162 第 4 条：日志不再只含结构化事实。原生 message、请求、stderr 原文仍不进日志；
   message 可能很长且已在失败说明中，`data` 才是日志里缺的那一部分。
4. `data` 与说明使用同一套处理：最多检查 32 KiB（序列化在此处截断，不构造完整载荷），
   脱敏已知凭据写法，URL 只留 origin，去掉控制字符，截断处明确标记。这修订 ADR-185 第 4 条
   “不收集 responseBody”的范围：JSON-RPC error 的 `data` 里出现的上游响应正文会被保留。
5. 日志聚合的重复判定加入 `data`：分类相同而 `data` 不同的诊断各记一条，不被 30 秒窗口合并。
   连接状态只保存 `data` 的哈希，`Diagnostics` 与 `Failure` 的 `Debug` 仍不输出原生文本。
6. Codex 自己保存失败说明，改经 `Diagnostics::observe_classified` 上报，使日志同样得到 `data`；
   其余 JSON-RPC 调用点已经走 `observe_native`，无需改动。
7. daemon 导出的 incident 按字段白名单收集，不含 `data`，本决策不改变它。

## 后果

走 JSON-RPC 的 Provider 返回笼统 message 时，原因可以直接在聊天错误通知和 daemon 日志里看到。

脱敏只认已知的凭据写法，`data` 又是任意载荷，daemon 日志和 `lastError` 因此可能含上游响应片段
乃至会话内容，分享日志前需要检查；供分享的 incident 导出不受影响。说明字段原本就有同样的残余风险，
本决策把它扩大到了日志。

`data` 里若恰好只有已被选作原因的 `message`，说明中会重复出现一次；为保持“整体保留”的规则不做去重。
