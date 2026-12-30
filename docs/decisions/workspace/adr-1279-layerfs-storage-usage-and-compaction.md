---
id: ADR-1279
status: accepted
date: 2026-12-30
amends:
  - workspace/adr-1195-workspace-storage-usage.md
  - workspace/adr-1269-layerfs-worktrees.md
paths:
  - crates/domain/src/workspace/worktrees.rs
  - crates/model/src/workspace/worktrees.rs
  - crates/filesystem/src/git/local/worktrees/layerfs
  - crates/filesystem/src/git/local/checkout/summary.rs
  - crates/metadata/src/worktrees/local.rs
  - crates/metadata/src/worktrees/ports/storage.rs
  - crates/metadata/src/worktrees/protocol/storage.rs
  - crates/metadata/src/worktrees/rpc/storage.rs
  - crates/metadata/src/worktrees/service/storage.rs
  - packages/protocol/src/workspace-storage.ts
  - apps/mobile/src/workspace-storage
---

# ADR-1279：存储面板展示 LayerFS 去重占用、按需压缩体检与 Linux 轮询快路

- 关系：扩展 [ADR-1195](adr-1195-workspace-storage-usage.md) 的 `workspace.storage.*` 协议与扫描服务，并沿用
  [ADR-1269](adr-1269-layerfs-worktrees.md) 的 `git-layerfs` 库封装边界。

## 背景

[ADR-1195](adr-1195-workspace-storage-usage.md) 用本地目录遍历（`du` 口径）估算每个 Workspace 的磁盘占用。
引入 [ADR-1269](adr-1269-layerfs-worktrees.md) 的 LayerFS 工作树后，出现三类问题：

1. 对 LayerFS FUSE/NFS 挂载点跑至多 4,000,000 条目的 `du` 遍历开销高，且按逻辑文件块累加会严重高估共享同一
   LayerFS Store 的多个工作树的真实磁盘占用，误导用户以为归档单个工作树就能立即释放整份逻辑体积。
2. 归档工作树或长时间运行后，Store 内可能积累可回收空间或需要运行 `store doctor` 检查；此前用户只能等待后台
   周期维护，无法在主机设置中手动触发压缩或健康检查。
3. Linux 缺少 macOS `FSEvents`，Workspace 运行时每 2–30 秒轮询 Git 侧边栏摘要；在大量空闲的 LayerFS FUSE
   工作树上反复启动 `git status` 会带来不必要的子进程与 FUSE 遍历开销。

## 决策

1. **端口与封装边界**：在 `domain::workspace::worktrees` 定义平台无关的 `LayerFS` 存储统计、压缩结果与体检结果
   类型，在 `model::workspace::worktrees` 定义 `LayerFsStorage` 端口，由 `filesystem` 的 `LocalManagedWorktrees`
   经 `git/local/worktrees/layerfs`（调用 `git-layerfs` 库并在非 Linux/macOS 提供空桩）实现，再由 daemon 注入
   `metadata` 的 `LocalDirectoryMeter` 与 `WorkspaceStorage`。`metadata` 与 `filesystem` 仍保持互不依赖，禁止
   跨层直接调用 `layerfs` CLI。
2. **存储扫描绕过 FUSE 遍历并附带 Store 汇总**：`LocalDirectoryMeter` 测量目录时优先查询
   `LayerFsStorage::workspace_usage`；命中时直接返回 LayerFS 报告的逻辑字节数并标明所属 `layerfsStore`，不再
   遍历挂载点；未命中或查询失败时回退原目录遍历。`WorkspaceStorage::scan` 同时在受 `Runtime::tasks` 跟踪的
   阻塞线程中查询 `LayerFsStorage::stores`，将去重后的 Store 物理占用、逻辑总大小、压缩后体积、可回收空间、
   已挂载工作区数与待压缩标记写入快照的 `layerfsStores`。无 LayerFS 数据时 `layerfsStore` 与 `layerfsStores`
   省略序列化，保持与旧客户端及无 LayerFS 主机的线协议兼容。即使没有未归档 Workspace，扫描仍收集遗留空闲
   Store 以便用户压缩回收空间。
3. **按需压缩与健康检查 RPC**：在 `metadata` 的 `worktrees` 能力组新增 `workspace.storage.compact.request` 与
   `workspace.storage.doctor.request`，可选参数 `{ store?: string }`，访客目标均为 `HostOperator`。客户端将其
   放在第五条拆分连接上，并通过独立派生的 `workspaceStorageLayerFs` 标志检测支持，避免破坏旧 daemon 的
   `workspaceStorage` 页面。两条请求在 `Runtime::tasks` 跟踪的阻塞线程上运行，不占用 3 个短任务额度；`compact`
   在服务内串行执行，成功后同步刷新内存快照中的 `layerfsStores`。
4. **Linux 空闲 LayerFS 工作树轮询快路**：在 `filesystem` 的 `LocalCheckout` 侧边栏摘要读取中，仅在 Linux 上
   维护有界的干净工作树缓存。对上次读取为干净（`is_dirty == false` 且存在 `HEAD`）的 LayerFS 工作树，记录其
   工作树目录（含 `dev`/`ino`）、`.git`、`HEAD`、`index`、`ait-base`、`layerfs.json` 及相关引用/配置文件的
   元数据指纹；下次轮询若指纹未变且 `LayerFs::is_dirty(work_tree) == Ok(Some(false))`，直接复用上次快照，跳过
   Git 子进程。任何引用、索引、挂载点、检查点记录或 overlay 变化都会立即失效并走完整 Git 读取。该快路留在
   `git::local` 内部，`workspace_runtime` 仍只依赖 `git::ports::summary::SummaryRuntime`。

## 后果

- LayerFS 主机的存储扫描不再遍历 FUSE 挂载点，面板可以同时展示逻辑总大小、实际磁盘占用、去重节省比例与可回收
  空间，并在共享同一 Store 的工作区行上明确提示需要压缩 Store 才能回收空间。
- 压缩期间 `git-layerfs` 会保存并临时卸载空闲工作树、压缩 Store 后自动重挂；仍有活跃句柄占用的工作区会跳过并
  在结果中报告 `busyWorkspaces`。
- Linux 上空闲 LayerFS 工作树的周期轮询不再反复触发 `git status` 遍历 FUSE 目录，同时任何文件写入、检查点或
  Git 引用更新都能在下一次轮询立即反映。
- 旧 daemon 不声明 `compact`/`doctor` 方法时，客户端隐藏这两个维护按钮，存储列表与归档流程不受影响。
