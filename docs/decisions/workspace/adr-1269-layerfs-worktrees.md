---
id: ADR-1269
status: accepted
date: 2026-12-29
paths:
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/filesystem/src/git/local/worktrees
  - bins/daemon/src/host.rs
---

# ADR-1269：LayerFS 工作树由 git-layerfs 库管理

- 后续修订：[ADR-1278](adr-1278-layerfs-turn-checkpoints-and-rewind.md) 在轮次两端和请求审批时另存检查点，并可回滚到某一轮或从它分叉出新的工作树。
- 后续修订：[ADR-1279](adr-1279-layerfs-storage-usage-and-compaction.md) 通过后端无关的 `SharedWorkspaceStorage` 端口公开占用查询、按需压缩、健康检查与 Linux 轮询快路。
- 后续修订：[ADR-1280](adr-1280-automatic-layerfs-build-cache-sharing.md) 将后台维护接入忙碌工作区集合与空闲去抖触发，
  在无用户开关和按钮的前提下由 `git-layerfs` 自动将静止空闲工作树的构建产物提升为共享热基线。
- 后续修订：[ADR-1281](adr-1281-layerfs-isolated-directory-workspaces.md) 让同一个库也管理非 Git 目录的隔离副本，
  其记录与 Store 都在 LayerFS home 中。

## 背景

托管工作树的子命令可以替换，但只替换 `git worktree` 中的 `worktree`，要求外部命令与它兼容。LayerFS 的工作树是挂载点：
重启后要重新挂载，删除前要先卸载，进程意外结束时 2.0.1 会丢弃未提交到 Store 的内容。这些步骤不在 `git worktree` 的接口里，
按普通目录删除挂载点还会删掉其中的文件。要求每个用户另装 `git layerfs` 命令，多了一个需要对齐版本的程序；
把它的崩溃恢复逻辑抄进 Ait，则同一个问题要在两处修。

## 决策

1. 子命令为 `layerfs` 时，`filesystem` crate 通过 Rust 库 `git-layerfs` 管理工作树，Cargo 依赖固定到提交号。库调用未修改的官方
   `layerfs` CLI（2.0.1 及以上）。Git 登记和列举仍用 `git worktree`。其他子命令的约定不变。
2. 创建、归属判断、卸载、恢复、检查点和压缩都属于该库；Ait 只提供数据目录与程序路径、转换错误，并决定何时调用。
   库的行为需要改变时改库并更新提交号，不在 Ait 内绕过。
3. 该库只在 Linux 与 macOS 上是依赖；其他系统上创建 LayerFS 工作树返回错误，其余操作按普通 Git 工作树处理。
4. LayerFS home 位于 `<worktrees>/.layerfs`，与用户自己的 `git layerfs` 分开。工作树的记录和检查点快照在其私有 Git 目录，
   仓库的 Store 和共享基线记录在公共 Git 目录的 `layerfs/`，每个 LayerFS home 各有一份。归属按记录判断，与当前设置无关；
   数据在另一个 home 中的工作树不由 Ait 删除。
5. 删除时，挂载表读不到、归属无法判断或卸载失败都视为错误，保留文件。
6. 启动时的重挂不阻塞 daemon：最多等待 20 秒，未挂载的目录在此期间只读。

## 后果

- 用户只需安装官方 LayerFS；命令行与 Ait 共用一份恢复逻辑和测试，跟随 LayerFS CLI 的变化由库负责。
- 修复库中的问题需要先发布库的提交，再更新 Ait 的依赖。
- LayerFS 2.0.1 的进程意外结束时，最近一次检查点之后未提交的改动会丢失。
- 仓库正在重挂或保存时，删除 LayerFS 工作树最多等待一分钟，之后返回可重试的错误；普通工作树不受影响。
