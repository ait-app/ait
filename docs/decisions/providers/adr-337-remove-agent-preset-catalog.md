---
id: ADR-337
status: accepted
date: 2026-12-03
amends:
  - workspace/adr-029-daemon-metadata.md
  - providers/adr-031-daemon-provider.md
  - providers/adr-205-provider-execution-contracts.md
  - providers/adr-299-runtime-reads-adapter-capabilities.md
paths:
  - crates/domain
  - crates/provider/runtime
  - crates/provider/builtin
  - crates/model
  - bins/daemon
---

# ADR-337：删除 Agent 预设目录

- 修订：[ADR-029](../workspace/adr-029-daemon-metadata.md) 的“Agent presets 继续使用 `catalog.sqlite3`”，
  [ADR-031](adr-031-daemon-provider.md) 中 provider 各层的 Agent preset 部分（协议 DTO、`AgentCatalog` 端口、
  预设服务与 SQLite catalog），[ADR-205](adr-205-provider-execution-contracts.md) 的
  “预设 `AgentCatalog` 保持可由外部 crate 实现的端口”，
  [ADR-299](adr-299-runtime-reads-adapter-capabilities.md) 中为旧目录 schema 保留的内置 provider id 例外。

## 背景

独立 server 早期设计了一份 Agent 预设目录：每条预设记录驱动、模型和凭据引用，带不可变修订、
幂等回执和一个显式的全局默认项，存放在数据目录的 `catalog.sqlite3`，经 `agent.configure`、`agent.get`、
`agent.list`、`agent.default.get`、`agent.default.set` 五个方法读写。

接入 Paseo 的运行模型之后，执行一直没有接到这份目录上：

- 创建运行实例的请求携带 Provider 名称和一份会话配置，运行记录里没有预设的标识或修订号。
- 预设里的凭据引用只被校验和保存，没有任何代码解析它；驱动枚举只有 `codex` 一个取值，
  与实际安装了哪些 Provider adapter 无关。
- 五个方法由 daemon 安装并对外声明，但本仓库以及 `ait-server`、`ait-web`、`ait-release` 中的调用方只有测试。

目录因此只剩成本：daemon 每次启动都要打开并可能迁移这个数据库，文件格式不受支持时启动直接失败；
“Agent”一词在源码里同时指预设和运行实例，五个方法与运行实例的方法只差一个 `.request` 后缀。

## 决策

删除 Agent 预设目录的全部实现：

- `domain::agent` 及只为它存在的 `AgentId`、`OperationId`。
- `provider` 中的 `AgentCatalog` 端口、`Agents` 服务、五个方法的 RPC 与协议 DTO、SQLite catalog
  及其版本 1 到版本 2 的迁移。provider 的装配不再包含预设服务。
- `provider-builtin` 的 `runtime_provider_ids` 测试为目录 schema 中 `CHECK(driver='codex')` 保留的例外；
  运行时生产代码引用内置 provider id 不再有任何例外。
- 只有目录会返回的五个错误码：`agent_revision_not_found`、`agent_revision_conflict`、
  `agent_default_conflict`、`agent_disabled`、`agent_is_default`。

五个方法不再出现在可协商的能力中，按未知方法处理。

版本化 SQLite 存储共用的打开与错误映射保留在 `provider::storage`，错误类型由 `AgentError` 改为只含
存储失败的 `StoreError`，用量账本继续使用它。

daemon 不再读取、迁移或创建 `catalog.sqlite3`，也不删除已有的文件和升级时留下的
`catalog-v1-backup-*.sqlite3`。它们不含凭据，用户可以自行删除。

模型预设（[Provider 规格](../../architecture/provider.md#模型预设)）、Bot 的凭据引用和运行实例的
`agent.*.request` 方法都不属于这份目录，不受影响。

## 后果

- 线路协议少了五个方法和五个错误码。随仓库发布的客户端从未声明或调用它们；自行调用这组方法的外部程序
  需要停止使用。
- 新的数据目录里不再出现 `catalog.sqlite3`。回退到旧版本的 daemon 仍能打开原有文件，
  期间没有数据丢失，因为新版本没有改动它。
- daemon 启动不再因为这个文件损坏或格式不受支持而失败。
- 源码中的 Agent 只剩一个含义：运行实例。今后需要“可选用的执行配置”时应重新设计并接到执行路径上，
  而不是恢复这份目录。
