---
id: ADR-1195
status: accepted
date: 2026-12-22
amends:
  - workspace/adr-130-workspace-methods-owned-by-metadata.md
paths:
  - crates/metadata/src/worktrees/service/storage.rs
  - crates/metadata/src/worktrees/local.rs
  - crates/metadata/src/worktrees/ports/storage.rs
  - crates/metadata/src/worktrees/protocol/storage.rs
  - crates/metadata/src/worktrees/rpc/storage.rs
  - packages/protocol/src/workspace-storage.ts
  - apps/mobile/src/workspace-storage
---

# ADR-1195：按请求测量 Workspace 目录的磁盘占用

修订说明（2026-12-22）：访客目标 `Legacy` 已改名为 `HostOperator`，含义不变。
后续修订：[ADR-1279](adr-1279-layerfs-storage-usage-and-compaction.md) 为 LayerFS 工作树增加免遍历逻辑占用、`layerfsStores` 汇总与按需压缩/健康检查方法。

- 关系：在 [ADR-130](adr-130-workspace-methods-owned-by-metadata.md) 划定的 `metadata` Workspace 方法中增加
  `workspace.storage.*`；归档的行为与归属判断不变。后台工作加轮询读取的形状沿用
  [ADR-247](../daemon/adr-247-host-resource-monitor.md) 的主机资源监视。

## 背景

托管 worktree 和 super workspace 留在 Host 的数据目录里，带着各自的依赖与构建产物，磁盘往往是被它们占满的。
用户此前只能在侧边栏逐个归档，看不到哪个 Workspace 占了多少空间，也不知道归档哪些才能腾出空间。

目录大小只能靠遍历得到。一个大型 checkout 的遍历以秒到分钟计，而 daemon 每条连接的每条通道串行处理请求、
队列只有 16 个位置，短任务额度只有 3 个：同步遍历会阻塞同一连接上的其他请求，并在客户端超时。

## 决策

1. 新增两个方法 `workspace.storage.scan.request` 与 `workspace.storage.get.request`，参数为空对象，都立即返回
   同一份快照。`scan` 启动扫描（已有扫描运行时返回那一次），`get` 只读取；客户端在 `scanning` 期间轮询 `get`。
   不新增事件：进度只对正在看这个页面的客户端有用，轮询让它在重连和多客户端下不需要任何补发逻辑。
2. 扫描归 `metadata` 的 `worktrees` 能力组，由独立的 `WorkspaceStorage` 服务实现。放在这个组里是因为
   `reclaimPath` 必须与归档使用同一个归属判断（`archive_ownership`），而能力组之间不能互相访问 `service` 层；
   不并入 `Worktrees` 是因为后者的锁在创建 Git worktree 期间一直被持有。
   条目给出归档会删除的目录（`reclaimPath`）而不是一个布尔值：在 super workspace 目录里打开的 Workspace 归档时
   删除的是整个目录，包含其他项目的 worktree，客户端只有知道是哪个目录才能如实提示。
3. 遍历通过端口 `DirectoryMeter` 进行，本地适配器只用标准库：口径与 `du` 相同（已分配块、硬链接计一次、
   不跟随符号链接、不跨文件系统），每个目录有条目预算，超出时报告下限并置 `truncated`。预算和不跨文件系统
   用来约束被登记为 Workspace 的主目录或挂载点。
4. 遍历在 `Runtime::tasks` 跟踪的阻塞线程上进行，最多同时 4 个目录，不占短任务额度，不持有服务锁，
   daemon 排空时随 `Runtime::cancellation` 停止。同一时间只有一次扫描。
5. 结果只保存在内存中，daemon 重启后丢失。大小随时在变，持久化一份过期的数字只会误导；重新计算由用户发起。
6. 两个方法的访客目标是 `Legacy`：快照包含 Host 上所有 Workspace 的路径和大小，只有整机操作者可见。
   不新增 `features` 字符串，客户端按方法名是否被声明判断；不提供 MCP 工具。
7. 快照按 Workspace 给出条目，不做汇总。共用目录或嵌套目录的去重由客户端完成，“可释放”的估算也在客户端：
   它取决于用户选中了哪些 Workspace，而选择只存在于客户端。
8. 归档沿用已有的 `workspace.archive.request`，批量归档由客户端逐个发送。不增加批量归档方法：归档要关闭
   Agent 与终端并运行 teardown，逐个进行让每一个的失败单独可见，也不会撑满连接的请求队列。

## 后果

- 首次查看需要用户点击并等待；大型 Host 上一次扫描可能持续数分钟，期间占用磁盘 IO。
- `reclaimPath` 非空不保证归档单个 Workspace 就释放空间，目录在最后一个引用它的未归档 Workspace 归档后才删除；
  写时复制的克隆按完整大小计入，实际释放的空间可能更少。界面上的“可释放”是估算。
- 快照是扫描开始时的 Workspace 集合，之后归档或新建的 Workspace 要到下一次扫描才反映；客户端按自己的
  Workspace 列表过滤已归档的条目。
- `reclaimPath` 为 `null` 是 Host 对“归档不删除文件”的唯一保证。目录是否仍被其他 Workspace 占用由客户端按文本比较
  路径估计，Host 按解析后的路径和自己的登记表判断，两者可以不一致；界面因此只在 `null` 时说文件会保留，其余情况
  写明会删除什么，或在什么条件下保留（[规格](../../architecture/workspace.md#存储占用)）。
- 非 Unix 平台没有已分配块，按文件长度累加，稀疏文件会被高估。
- 旧 daemon 不声明这两个方法，客户端提示更新主机。
