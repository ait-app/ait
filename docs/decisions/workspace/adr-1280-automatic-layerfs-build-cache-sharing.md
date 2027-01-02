---
id: ADR-1280
status: accepted
date: 2026-12-30
amends:
  - workspace/adr-1269-layerfs-worktrees.md
paths:
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/filesystem/src/git/local/worktrees/layerfs
  - crates/metadata/src/automation/local.rs
  - bins/daemon/src/host.rs
  - bins/daemon/src/host/layerfs_upkeep.rs
  - scripts/seed-worktree-target.mjs
---

# ADR-1280：LayerFS 工作树空闲时自动共享构建缓存基线

## 背景

[ADR-1269](adr-1269-layerfs-worktrees.md) 让托管 LayerFS 工作树按仓库共享一份干净的源码基线（`base.json`），
新建工作树时不必重复检出全部已跟踪文件。但被 Git 忽略的构建和依赖产物（如 `target/`、`node_modules/`）
不会进入冷基线；每次新建工作树仍需冷编译，或者依赖宿主卷上的 CoW 克隆脚本（而在 FUSE / loopback NFS 挂载点上
与主仓库跨设备，无法零拷贝克隆）。

若把“生成热基线”做成手动按钮或配置开关，既向用户暴露了底层文件系统实现细节，也容易在构建中途触发而污染共享缓存。
我们需要一套完全在后台自动运行、零用户感知、并且绝不采样进行中构建的跨组件边界。

## 决策

1. **零用户暴露原则**：不向客户端、RPC、MCP 或 Host 配置新增任何“热基线 / warm base”开关、按钮或命令；
   缓存基线提升完全由后台维护自动完成。
2. **忙碌工作区边界（`filesystem` 与 `daemon`）**：
   - `LocalManagedWorktrees` 提供 `sync_worktrees_idle(&[PathBuf])`，通过 `git-layerfs` 的 `Worktrees::maintain_idle`
     执行保存检查点、重挂、空闲热缓存提升与 Store 压缩；原 `sync_worktrees()` 委托给 `sync_worktrees_idle(&[])`。
   - `bins/daemon` 在后台维护循环中聚合所有未归档且处于忙碌状态的 Workspace 的工作树根路径（`worktreeRoot`、`cwd`、
     super workspace 各成员的 `worktreeRoot` 与 `cwd`，以及运行中 Agent 的 `cwd`）作为 `busy_roots` 传入：
     - 任一未归档的运行中 Agent 或原生子 Agent（含 `WorkspaceStateBucket::Running` 与运行中记录）；
     - 任一活动终端前台任务（`WorkspaceStateBucket::Running`）；
     - 任一正在运行的受管 Workspace 脚本（`scripts`）或初始化（`setup`），由 `LocalWorkspaceAutomation::active_workspace_ids` 提供。
   - 采样任一来源失败时保守沿用上一次的 `busy_roots`，不因瞬时读取失败而放宽保护。
   - `busy_roots` 覆盖的工作树照常保存检查点，但绝不参与热基线提升。
3. **空闲去抖与静止确认**：
   - 除每 2 分钟的周期维护外，daemon 订阅目录变更与 `LocalWorkspaceAutomation` 活动变更（非阻塞 `watch` 信号，
     不阻塞轮次结算或脚本退出）。
   - 当某工作区从忙碌转为空闲时，先经 5 秒去抖执行一次检查点保存，再经 15 秒静止窗口执行一次确认维护；
     期间若该工作区重新变忙，立即取消待执行的去抖或确认阶段。
   - 实际是否满足静止无新写入、无活跃构建锁（如 `target/.cargo-lock`、`.next/lock`）、非稀疏检出、含可共享的
     Git 忽略产物以及剥离瞬态增量缓存与刷新冷却窗口，继续由 `git-layerfs` 库统一裁决（延续 ADR-1269 第 2 条）。
4. **与工作树种子脚本协同**：`scripts/seed-worktree-target.mjs` 在工作树已存在 `target/`（包括由 LayerFS 热基线
   CoW 继承的目录）时直接跳过，不改写已有产物；跨设备（如首个尚无热基线的 LayerFS 挂载点与宿主机主仓库之间）
   继续遵守零拷贝／安全跳过契约，不回退为普通整目录拷贝。

## 后果

- 同一仓库中首个完成构建并转为空闲的 LayerFS 工作区会在约 20 秒内自动提炼为共享热基线，后续新建的 LayerFS 工作树
  直接秒级 CoW 继承构建与依赖缓存，同时保持源码干净且在树变化时由 `git-layerfs` 自动失效本地 workspace crate 的
  Cargo 指纹。
- 后台维护任务随 daemon 停机或重启取消，不再残留无人管理的常驻线程。
- 尚未产生热基线前的首个 LayerFS 工作树仍需冷构建一次，之后所有后续工作树自动受益。
