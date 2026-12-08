# 目录同步

目录是 [Host](host.md) 向客户端提供的几张“当前有什么”的表：[Project](project.md)、
[Workspace](workspace.md) 和 [Agent](agent.md)。客户端的侧栏、任务看板和标签页都建在这几张表的本地副本上。
目录同步是让这份副本跟上 Host 的办法：重连时只补差量，在线时由事件推进。

目录不是存储。每张表都是从各自的持久记录现算出来的线路投影，同步用的序号和删除标记只在 daemon 内存里。

## 标识

- **集合**：按名字区分，目前是 `projects`、`workspaces`、`agents`，以及观测到的子 Agent 单独一个集合。
  序号在集合之内各自计数。
- **`generation`**：daemon 每次启动新生成的标识，所有集合共用。它变了就说明序号已经从头开始。
- **`syncSeq`**：集合内的序号。一行的内容变了，它才得到一个新的序号；删除也占一个序号。
- **检查点**是 `(generation, afterSeq)`。客户端每个集合各存一个，重连时带上。

## 层次

| 层           | 类型                                    | 位置                                                                              |
| ------------ | --------------------------------------- | --------------------------------------------------------------------------------- |
| 线路值       | `Cursor`、`Metadata`、`Mode`、`Removal` | [`domain::directory_sync`](../../crates/domain/src/directory_sync.rs)             |
| 序号分配     | `DirectorySync`                         | [`model::directory_sync`](../../crates/model/src/directory_sync.rs)               |
| 变更唤醒     | `Changes`                               | [`model::changes`](../../crates/model/src/changes.rs)                             |
| 客户端       | `DirectorySync`、各集合的副本           | [`runtime/directory-sync`](../../apps/mobile/src/runtime/directory-sync/index.ts) |
| 客户端检查点 | `DirectoryCheckpoint`                   | [`runtime/replica-cache`](../../apps/mobile/src/runtime/replica-cache/index.ts)   |

metadata 的 Project/Workspace 目录和 Provider 运行时的 Agent 目录共用同一个 `DirectorySync`，
所以它们的 `generation` 相同。

## 一次读取

每次读取，daemon 先用这张表当前的完整投影与上一次的结果对账，再按客户端给的检查点决定返回什么：

- **`snapshot`**：返回整张表，客户端用它替换本地副本。发生在没带检查点、`generation` 对不上，
  或检查点已经过期的时候；响应里的 `reason` 说明是哪一种。
- **`changes`**：只返回序号在检查点之后的行，外加这之后的删除标记。客户端逐条应用。

对账是按内容比较的：投影出来的 JSON 没变，这一行就保留原序号。所以一条记录被写了但对外形状没变，
客户端不会收到它。

删除标记只保留最近的若干条。检查点比最早保留的删除标记还旧时，daemon 无法保证没有漏掉删除，于是退回 `snapshot`。

## 在线时

带检查点的列表读取可以同时建立订阅。此后表有变化时，daemon 推送带着 `generation` 和序号的更新事件，
客户端据此推进检查点，不必再读。

- 订阅归物理连接所有，断开即失效；重连后带着检查点重新读取并订阅，缺的那一段由 `changes` 补上。
- daemon 不为离线的客户端保留事件。漏掉的内容靠下一次读取对账出来，而不是靠重放。
- 不支持订阅的连接由客户端定期带检查点轮询。

## 与分页的关系

同步读取返回整张表或它的差量，不分页。分页读取是另一种接口：用不透明的游标按排序键翻页，
给归档列表、搜索这类不需要常驻副本的读取使用。两种游标不能混用。

## 不变量

- daemon 重启总是引起一次 `snapshot`。同步状态不持久，客户端落盘的检查点只在同一次 daemon 运行内有用。
- `snapshot` 替换，`changes` 增补；`changes` 里没出现的行就是没变，不是被删了。
- 序号只在一个集合、一个 `generation` 内可比。
- 经[分享](share.md)进来的 Workspace 和 Project 访客不使用目录同步，它们按范围读取列表。

## 容易混淆的名称

- **目录**：本页的目录是 Project、Workspace、Agent 的列表。Provider 目录是发现到的 Provider 与模型，
  见 [Provider](provider.md#provider-目录)；文件系统目录则直接叫目录或路径。
- **游标**：目录的检查点、分页游标、[Timeline](timeline.md#标识) 的 `(epoch, seq)` 是三种不同的游标。
- **`generation`**：这里指 daemon 的一次运行。Provider 目录的 `generation`、Bot 对话的 `generation`、
  客户端传输层的连接代次各是各的。
- **Workspace 标签的同步**用的是另一套有界的变更日志，不走目录同步。
- **`DirectorySync`**：Rust 里是分配序号的那一侧，TypeScript 里是应用差量的那一侧，名字相同。
