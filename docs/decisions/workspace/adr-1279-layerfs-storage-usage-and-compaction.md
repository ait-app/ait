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

# ADR-1279：存储面板展示共享存储的去重占用、按需压缩体检与 Linux 轮询快路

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

1. **端口与封装边界**：在 `domain::workspace::worktrees` 定义 `SharedWorkspaceUsage`、`SharedStoragePoolUsage`、
   `SharedStorageCompactOutcome` 与 `SharedStorageDoctorOutcome`，在 `model::workspace::worktrees` 定义
   `SharedWorkspaceStorage` 端口，由 `filesystem` 的 `LocalManagedWorktrees` 经 `git/local/worktrees/layerfs`
   （调用 `git-layerfs` 库并在非 Linux/macOS 提供空桩）实现，再由 daemon 注入 `metadata` 的 `LocalDirectoryMeter`
   与 `WorkspaceStorage`。`metadata` 与 `filesystem` 仍保持互不依赖，禁止跨层直接调用 `layerfs` CLI。
2. **后端名称不出适配器**：LayerFS 是可替换的实现。`crates/filesystem` 之上的类型、协议字段、SDK 标志和产品文案都用
   “共享存储”与“存储池”（pool）命名，一个 LayerFS Store 对应一个存储池。产品界面中唯一写出 LayerFS 的地方是主机设置里
   选择 Git worktree 实现的下拉框。存储池 ID 只用于请求过滤和分组，不显示给用户。适配器把 `compact` 与 `doctor`
   的失败原文写入 daemon 日志，再清洗消息：去掉 `layerfs refused (<kind>): ` 前缀；仍含后端
   名称、Store 或其 ID 的体检消息不返回，客户端改用本地化的通用提示。`compact` 失败时客户端只收到 `project_io`。
3. **存储扫描绕过 FUSE 遍历并附带存储池汇总**：`LocalDirectoryMeter` 测量目录时优先查询
   `SharedWorkspaceStorage::workspace_usage`；命中时直接返回逻辑字节数并标明所属 `sharedPool`，不再遍历挂载点；
   未命中或查询失败时回退原目录遍历。`WorkspaceStorage::scan` 同时在受 `Runtime::tasks` 跟踪的阻塞线程中查询
   `SharedWorkspaceStorage::pools`，将每个存储池的物理占用、逻辑总大小、压缩后体积、可回收空间、使用中的工作区数
   （`activeWorkspaces`）与待压缩标记写入快照的 `sharedPools`。没有共享存储时省略 `sharedPool` 与 `sharedPools`，
   线协议与旧客户端兼容。即使没有未归档 Workspace，扫描仍收集遗留的空闲存储池以便用户压缩回收空间。
4. **按需压缩与健康检查 RPC**：在 `metadata` 的 `worktrees` 能力组新增 `workspace.storage.compact.request` 与
   `workspace.storage.doctor.request`，可选参数 `{ pool?: string }`，访客目标均为 `HostOperator`。客户端将其
   放在第五条拆分连接上，并通过独立派生的 `workspaceStorageMaintenance` 标志检测支持，避免破坏旧 daemon 的
   `workspaceStorage` 页面。两条请求在 `Runtime::tasks` 跟踪的阻塞线程上运行，不占用 3 个短任务额度；`compact`
   在服务内串行执行，成功后同步刷新内存快照中的 `sharedPools`。
5. **Linux 空闲 LayerFS 工作树轮询快路**：在 `filesystem` 的 `LocalCheckout` 侧边栏摘要读取中，仅在 Linux 上
   维护有界的干净工作树缓存。对上次读取为干净（`is_dirty == false` 且存在 `HEAD`）的 LayerFS 工作树，记录其
   工作树目录（含 `dev`/`ino`）、`.git`、`HEAD`、`index`、`ait-base`、`layerfs.json` 及相关引用/配置文件的
   元数据指纹；下次轮询若指纹未变且 `LayerFs::is_dirty(work_tree) == Ok(Some(false))`，直接复用上次快照，跳过
   Git 子进程。任何引用、索引、挂载点、检查点记录或 overlay 变化都会立即失效并走完整 Git 读取。该快路留在
   `git::local` 内部，`workspace_runtime` 仍只依赖 `git::ports::summary::SummaryRuntime`。

## 后果

- 存储扫描不再遍历 LayerFS 的 FUSE 挂载点，面板可以同时展示逻辑总大小、实际磁盘占用、去重节省比例与可回收
  空间，并在使用共享存储的工作区行上提示需要压缩才能回收空间。
- 压缩期间 `git-layerfs` 会保存并临时卸载空闲工作树、压缩 Store 后自动重挂；仍有活跃句柄占用的工作区会跳过并
  在结果中报告 `busyWorkspaces`。
- Linux 上空闲 LayerFS 工作树的周期轮询不再反复触发 `git status` 遍历 FUSE 目录，同时任何文件写入、检查点或
  Git 引用更新都能在下一次轮询立即反映。
- 旧 daemon 不声明 `compact`/`doctor` 方法时，客户端隐藏这两个维护按钮，存储列表与归档流程不受影响。
- 更换或新增去重存储后端时只需实现 `SharedWorkspaceStorage`，协议与界面不变。代价是部分底层诊断在界面上只有通用提示，
  排查时需要查看 daemon 日志中的原文。
