---
id: ADR-1281
status: accepted
date: 2026-12-30
amends:
  - workspace/adr-1269-layerfs-worktrees.md
paths:
  - crates/domain/src/workspace
  - crates/model/src/workspace/worktrees.rs
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/filesystem/src/git/local/worktrees
  - crates/metadata/src/worktrees
  - crates/provider/native/src/sandbox.rs
  - packages/protocol/src/isolated-directory.ts
  - apps/mobile/src/workspace/use-apply-directory.ts
---

# ADR-1281：非 Git 目录用 LayerFS 副本隔离，改动经冲突检查写回

- 关系：扩展 [ADR-1269](adr-1269-layerfs-worktrees.md)。第 1 条中 `git-layerfs` 除工作树外也管理非 Git 目录的副本；
  第 4 条的记录位置只对 Git 仓库成立，目录副本的记录与 Store 都在 LayerFS home 中。其余条目不变。

## 背景

隔离工作区一直以 `git worktree` 为前提，不在 Git 中的目录只能让 Agent 直接改原文件，也不能沙箱化。LayerFS 的副本
是写时复制的挂载点，不要求来源是仓库，`git-layerfs` 已提供从目录建立副本和把改动写回的接口。

没有 Git 就没有分支和合并，改动只能写回原目录，而原目录在此期间可能被别人改过。另外，已发布的客户端和 daemon
把 Workspace 的 `kind` 与 `sandbox` 解析为封闭枚举，新取值会让整份 Workspace 列表或登记表解析失败。

## 决策

1. Host 的工作树子命令为 `layerfs` 且系统是 Linux 或 macOS 时，`worktree` 来源可以是非 Git 目录：daemon 在托管根目录下
   建立它的 LayerFS 副本并登记 Workspace，`sandbox: worktree_writes` 同样可用。其他情况返回业务错误。
   `checkout.status.get` 以 `canIsolateDirectory` 告诉客户端某个非 Git 目录是否可用。
2. 不新增 `kind` 和 `sandbox` 取值。记录为 `kind: directory`、`isManagedWorktree: true`，`worktreeRoot` 是副本的挂载点，
   `mainRepoRoot` 是原目录；super workspace 之外只有这种记录同时满足前两项。判断集中在
   `PersistedWorkspaceRecord::is_isolated_directory`。客户端由描述符的可选字段 `isolatedDirectory` 识别，不自行推断。
3. 隔离目录始终按非 Git 目录对待，即使原目录后来成为仓库。Git 与 Forge 操作不以 `mainRepoRoot` 为仓库。
4. 沙箱只开放副本，不开放原目录；副本根目录的 `.git` 保持只读，受限进程不能把副本变成会由不受限 Git 执行命令的仓库。
   子目录中的仓库不受此保护。
5. 复制的是 Project 根目录，Workspace 打开其中与所选目录相同的相对位置。从副本再建副本时，来源改为原目录。
6. 写回是单独的请求 `workspace.directory.apply.request`，由用户主动触发。副本与原目录都改过且内容不同的文件是冲突；
   有任何冲突时不写任何文件并返回冲突列表，`force: true` 才以副本覆盖。比较的基线是创建时或上次写回时的内容。
7. 归档沿用托管工作树的归属判断和先卸载后删除的流程，只删除副本。尚未写回的改动随副本删除，daemon 不跟踪是否存在
   这样的改动，客户端归档前总是确认。在副本内打开的非 Git 目录也登记为隔离目录，因此同样能写回并在归档前确认；
   只有登记为隔离目录的 Workspace 归档时才删除副本。带 `autoArchive` 创建的 Agent 结束时只归档 Agent，保留隔离目录。
8. 写回能改动原目录中会在主机上执行命令的配置，所以只对所有者和获得整机操作授权的访客开放。

## 考虑过的方案

- 在原目录执行 `git init` 再建 worktree：会在用户目录里留下仓库，并受 `.gitignore` 影响漏掉文件。
- 新增 `kind: isolated_directory`：旧客户端无法解析含有它的列表。
- 归档时自动写回：归档也用于丢弃工作，且冲突需要用户决定。

## 后果

- 旧客户端把这类 Workspace 显示为普通目录，可以使用和归档，但没有写回入口，归档前也不提示未写回的改动。
- 写回不是原子的：中途失败时原目录可能只更新了一部分，再次写回会处理其余文件。
- 只写回文件，不写回空目录。
- 首次创建要读入整个目录，之后同一目录的副本共享相同内容。
- LayerFS 进程意外结束时，最近一次检查点之后的改动会丢失，与 LayerFS 工作树相同。
