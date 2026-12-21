---
id: ADR-1190
status: accepted
date: 2026-12-21
amends:
  - workspace/adr-068-workspace-runtime-summaries.md
  - workspace/adr-113-filesystem-capability-groups.md
paths:
  - crates/filesystem
  - bins/daemon/src/host.rs
---

# ADR-1190：Workspace 运行时缓存只依赖 Git 与 Forge 端口

## 背景

[ADR-113](adr-113-filesystem-capability-groups.md) 允许顶层模块组合多个组的具体类型，
`workspace_runtime` 因此直接持有 `LocalCheckout` 与 `LocalForge`，并调用 local 层的
`CheckoutIdentity::read`。[ADR-068](adr-068-workspace-runtime-summaries.md) 写明它“复用
`LocalCheckout` 和 `LocalForge`”。缓存、准入和退避逻辑与本地 Git/CLI 适配器绑在一起，
模块边界测试也只能把它列为可以引用 `local` 的例外。

## 决策

- `git::ports::summary` 新增 `SummaryRuntime`（`sidebar_summary`、`identity`），并拥有
  `GitSummary`、`CheckoutIdentity`、`GitDirs`；`LocalCheckout` 实现它。
- `LocalWorkspaceRuntime` 改名 `WorkspaceRuntime`，构造时接收 `Box<dyn SummaryRuntime>` 与
  用于读取当前 PR 的 `Box<dyn ForgeRuntime + Sync>`；`forge_service` 接收独立操作（含写入
  校验）使用的 `Box<dyn ForgeRuntime>`。daemon 组合根注入 `LocalCheckout` 与 `LocalForge`，
  行为不变。
- `workspace_runtime` 仍是顶层模块，可以组合各组的 `ports`、`protocol` 与 `service`，但生产代码
  不再引用任何组的 `local` 层；测试代码可以用本地适配器搭夹具。
  `crates/filesystem/tests/module_boundaries.rs` 强制执行，并用合成样例验证。
  此条修订 ADR-113 第 3 条“只有顶层模块可以同时组合多个组的具体类型”对 `workspace_runtime`
  的适用范围，以及 ADR-068 中“复用 `LocalCheckout` 和 `LocalForge`”的写法。

## 后果

- 缓存逻辑可以换用其他 Git 或 Forge 适配器，具体选择集中在组合根。
- 已接受 ADR（如 ADR-217、ADR-324）正文中的 `LocalWorkspaceRuntime` 指现在的 `WorkspaceRuntime`。
- 验证：`cargo test -p filesystem --lib`、`cargo test -p filesystem --test module_boundaries`。
