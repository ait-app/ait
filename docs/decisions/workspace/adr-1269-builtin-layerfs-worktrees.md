---
id: ADR-1269
status: accepted
date: 2026-12-29
paths:
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/filesystem/src/git/local/worktrees
  - bins/daemon/src/host.rs
---

# ADR-1269：LayerFS 工作树由 daemon 内置后端管理

## 背景

托管工作树的子命令可以替换，但只替换 `git worktree` 中的 `worktree`，要求外部命令与它兼容。LayerFS 的工作树是挂载点：
重启后要重新挂载，删除前要先卸载，进程意外结束时 2.0.1 会丢弃未提交到 Store 的内容。这些步骤不在 `git worktree` 的接口里，
按普通目录删除挂载点还会删掉其中的文件。要求每个用户另装 `git-layerfs` 也多了一个需要对齐版本的程序。

## 决策

1. 子命令为 `layerfs` 时，由 `filesystem` crate 的 `git/local/worktrees/layerfs` 直接调用未修改的官方 `layerfs` CLI（2.0.1 及以上），
   仅支持 Linux 与 macOS。Git 登记和列举仍用 `git worktree`。其他子命令的约定不变。
2. LayerFS home 位于 `<worktrees>/.layerfs`，不使用用户自己的 LayerFS home。工作树的记录和检查点快照在其私有 Git 目录，
   仓库的 Store 和共享基线记录在公共 Git 目录的 `layerfs/`。归属按记录判断，与当前设置无关。
3. 删除时，挂载表读不到、归属无法判断或卸载失败都视为错误，保留文件。
4. 重挂后的文件只有在 HEAD、索引和未完成的合并状态都与检查点一致时才沿用；否则检出 `HEAD`，先另存会被覆盖的未提交改动。
5. 启动时的重挂不阻塞 daemon：最多等待 20 秒，未挂载的目录在此期间只读。

## 后果

- 用户只需安装官方 LayerFS；Ait 需要跟随其 CLI 的变化。
- LayerFS 2.0.1 的进程意外结束时，最近一次检查点之后未提交的改动会丢失。
- 工作树处于重挂或长时间保存时，删除会返回可重试的错误。
