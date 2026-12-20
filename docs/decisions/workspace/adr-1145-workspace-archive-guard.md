---
id: ADR-1145
status: accepted
date: 2026-12-20
amends:
  - workspace/adr-130-workspace-methods-owned-by-metadata.md
paths:
  - crates/api
  - crates/domain
  - crates/filesystem
  - crates/metadata
  - crates/model
  - crates/provider/runtime
  - crates/terminal
  - packages/protocol
  - packages/client
  - apps/mobile
---

# ADR-1145：归档前由 daemon 检查会丢失的改动和被打断的运行活动

## 背景

归档 Workspace 和移除 Project 原本在没有任何检查的情况下写入 `archivedAt`，随后由 API 的
`workspace_archive` 协调关闭 Agent、终端和脚本，并以 `git worktree remove --force` 删除托管
checkout。未提交的改动、游离 HEAD 上不在分支里的提交会直接消失，仍在运行的活动会被打断而请求
仍报告成功。唯一的保护是移动端根据缓存快照弹出的脏工作区确认框，MCP `workspace_archive`、
CLI 调用和 `project.remove` 都绕过了它。Paseo（#13413）把这类检查放在归档路径上并要求显式确认。

归档的记录写入与托管 checkout 清理分属 metadata 与 API；只改其中一边无法保证检查结果在真正清理前
仍然成立。共享 checkout 可能被多个 Workspace 引用，单个 Workspace 的归档未必会删除它；已归档记录
的清理重试则不应再次被拦截。

## 决策

1. **API 在既有归档协调中做前置检查，并用一把归档锁串行化。** `workspace.archive.request`、
   `project.remove.request`、`workspace.worktree.archive.request` 与只读的
   `workspace.archive.inspect.request` 共用 `Shared.archive` 互斥锁；检查与后续写入、清理在同一个
   临界区内，其他并发归档或移除不能改变引用和运行状态。
2. **只报告本次归档真正会丢掉或打断的东西。**
   - 未提交改动或未跟踪文件；
   - 游离 HEAD 上不能被其他引用到达的提交；分支上的未推送提交不警告，归档不删除分支；
   - 未归档且处于 `Initializing` 或 `Running` 的 Agent；
   - 正在运行的非空 Workspace 脚本、运行中的 setup、尚未退出或关闭的终端。
   共享 checkout 只在整组归档会移除最后一个未归档引用时检查。已经归档的记录在重试清理时不再检查。
   从未登记的托管 checkout 仍检查 Git，直接返回不带 Workspace ID 的警告。脚本运行状态从进程表读取，
   不依赖当前配置文件能否解析，进程查询失败时拒绝归档。
   MCP 调用者的 Agent 不计入运行中的 Agent。
3. **存在未确认风险时拒绝，并保持旧客户端可读的响应形状。** 警告按 `kind` 标记来源，并带
   `workspaceId` 与数量（适用时）。`workspace.archive.request` 返回 `archivedAt: null` 和
   `warnings`；`project.remove.request` 返回 `accepted: false`、空的
   `removed_workspace_ids` 与按 Workspace 分组的 `blocked`；`workspace.worktree.archive.request`
   返回 `NOT_ALLOWED` 与 `warnings`。显式 `force` 放行全部风险。归档锁内也覆盖 archive 和 remove
   请求的检查失败路径。
4. **新增 API 声明的只读 `workspace.archive.inspect.request`。** 它在 `WorkspaceManage` 权限下
   对一起归档的 `workspaceIds` 计算同样的检查结果：每个 Workspace 返回自己的警告，缺失的
   Workspace 在对应条目里返回 `error`。该方法不进 metadata 的方法清单，声明归属与 ADR-130 的差异
   由本文修订。
5. **MCP 默认拒绝并提供 `force`。** `workspace_archive` 工具目录新增 `force` 布尔参数，工具结果
   带出 `warnings`；以 Agent 身份调用时通过 `Actor::Agent` 调用 RPC，使检查排除调用者自身。
6. **移动端逐项确认风险。** 单个 Workspace 归档可带 `confirmedWarnings`。daemon 在锁内重查，
   每项风险的种类、Workspace ID 和数量都要与确认项匹配。移动端本地脏文件提示只确认未提交改动，
   遇到未确认风险时展示 daemon 返回的完整警告，确认后再重试，不发送全局 `force`。
   TS 客户端通过 `ProjectRemoveError.blocked` 保留项目移除的逐工作区警告，允许显式强制重试。

## 后果

- 归档与移除的响应新增可选的警告、`blocked` 字段以及请求上的 `force`；旧客户端仍能解析响应，
  但遇到风险时会收到拒绝并在界面显示错误，需要新客户端或显式 `force` 才能继续。
- checkout 清理前的 Git 查询（`git status`、`git rev-list`）只对本次会移除的托管 checkout 执行，
  失败时按有风险处理；共享 checkout 和已归档记录不增加查询。
- 归档、移除与检查在 API 层共用归档锁，不再与另一笔并发归档交错。
- 运行中的 Agent、脚本、setup、终端和未保存改动不再被静默破坏；分支上的未推送提交仍然安全，
  归档不删除分支。
- 仍需在接入新归档入口时调用同一检查；绕过 API 直接改 metadata 记录不会触发它。
