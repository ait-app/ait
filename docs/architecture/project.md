# Project

Project 是主机上登记的一个根目录：一个 Git 仓库或一个普通目录。它本身不承载执行，只做两件事：
把指向同一仓库的 Workspace 归成一组，以及承载这一组共享的名称、图标和项目配置。

生命周期规则见 [Workspace 规格](workspace.md#登记与生命周期)。

## 标识

- `projectId`：不透明字符串，新分配的形如 `prj_` 加 16 位十六进制（8 个随机字节）。读取时也接受没有前缀的历史 ID，
  因此不能靠前缀判断合法性。
- `projectKey`：分组键，和 `projectId` 是两回事。有可解析的 Git remote 时为 `remote:<host>/<path>`，
  否则为 `host:<serverId>:<目录>`；所选目录在仓库子目录中时追加 `#subdir:<相对路径>`。
  它由 [`derive_project_key`](../../crates/domain/src/workspace/identity.rs) 从 checkout 事实推导，
  用于跨 Workspace、跨主机识别“同一个仓库”，可以为空。
  固定值 `ait-super-workspace`（`SUPER_WORKSPACE_PROJECT_KEY`）不是推导出来的：它标识每台 Host 上承载全部
  super workspace 的那个合成 Project（[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)）。

## 层次

| 层         | 类型                                | 位置                                                                                     |
| ---------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| 持久记录   | `PersistedProjectRecord`            | [`domain::workspace::records`](../../crates/domain/src/workspace/records.rs)             |
| 登记端口   | `ProjectRegistry`                   | [`model::workspace::registry`](../../crates/model/src/workspace/registry.rs)             |
| 文件实现   | `FileBackedProjectRegistry`         | [`persistence`](../../crates/persistence/src/storage/registry/projects.rs)               |
| 变更事件   | `ProjectMutation`                   | [`domain::workspace::registry`](../../crates/domain/src/workspace/registry.rs)           |
| 线路投影   | `WorkspaceProjectDescriptorPayload` | [`domain::workspace::protocol`](../../crates/domain/src/workspace/protocol/workspace.rs) |
| 客户端模型 | `ProjectDescriptor`                 | [`session-store.ts`](../../apps/mobile/src/stores/session-store.ts)                      |

持久记录存为 `projects/projects.json` 中的一个 JSON 数组，形状与 Paseo 的 registry 文件兼容；
文件在第一次成功变更前不会被创建。持久记录到线路投影的转换是
[`projection.rs`](../../crates/domain/src/workspace/protocol/projection.rs) 中的纯函数。

## 关键字段

持久记录 `PersistedProjectRecord`：

- 位置：`rootPath`、`kind`。`rootPath` 保留登记时的写法，registry 比较路径时不解析符号链接。
  `kind` 只有 `git` 和 `non_git` 两种；线路协议额外接受历史值 `directory`，但不会写入记录。
- 名称：`displayName` 是从目录推导的名字，`customName` 是用户覆盖。`customName` 为 null 才回退到
  `displayName`，空字符串仍然算覆盖。
- 分组与外观：`projectKey`、`customIconRevision`。
- 时间：`createdAt`、`updatedAt`、`archivedAt`，都是不做日期校验的字符串。`archivedAt` 必须出现但可为 null，
  空字符串按未归档处理。

另有两份数据挂在 Project 上，但不在这条记录里：

- 项目配置：项目根目录下的 `ait.json`，随仓库走而不在 daemon 数据目录中。读写用文件的修改时间和大小
  作为乐观并发的修订号（[`domain::storage::project`](../../crates/domain/src/storage/project.rs)）。
  宿主可在配置读写成功时返回 `hasUncommittedWorktreeSetupChanges`。它只比较当前配置和 HEAD
  中的 `worktree.setup` 命令。无法读取或解析提交时省略该字段，客户端应将缺失视为未知。
- 自定义图标：图片字节由 `persistence` 的图标存储保存，记录里只留 `customIconRevision`。

## 嵌入其他结构时的形状

Project 很少单独出现在线路上，更多是被别的结构携带：

- `WorkspaceDescriptorPayload` 直接内嵌 Project 的名称、根路径和类型字段，客户端不需要再查一次 Project。
- `ProjectPlacementPayload` 是“这个东西放在哪个 Project 和 Workspace 里”的摘要（`projectKey`、
  `projectName`、`workspaceName` 和一份精简的 checkout 事实），Workspace 和 Agent 的目录条目都带它。

## 不变量与生命周期

- 按根目录分配：`get_or_create_active_by_root` 复用根路径等价的、最早创建的未归档 Project，没有才分配新标识。
  所以同一根目录正常情况下只对应一个活动 Project。
- 移除不是归档：`project.remove.request` 先归档该 Project 下所有未归档的 Workspace，再把 Project 记录从文件中删除，
  并清掉自定义图标。Project 不存在时移除视为成功。只有合成 Project 会被归档，见下。
- 变更事件在落盘之后发布。观察者失败时返回 `Observer` 错误，但那次写入已经提交，不会回滚。
- 合成 Project 在第一次创建 super workspace 时登记，`kind` 为 `non_git`。它的根目录是托管根目录下专用的
  空目录 `.super-workspaces`，不是它名下 Workspace 所在的位置：Project 分享可达根目录之下的全部路径，
  以托管根目录为根会把所有托管 worktree 一起分享出去。因此只能按 `projectKey` 识别它，不能按根路径。
  按根目录复用或刷新 Project 时保留这个 key，它也不能作为新建 worktree 或 super workspace 成员的来源，
  directory 来源解析到它时以 `invalid_request` 拒绝。名下还有未归档的 Workspace 时移除它会被拒绝
  （`accepted: false`），因为移除不动磁盘文件，会让成员 worktree 失去归属。
- 合成 Project 只在名下有未归档的 Workspace 时处于活动状态：一次归档使它名下不再有未归档的 Workspace 时，
  daemon 把它的记录归档，客户端收到的是 `project.update` 的 `remove`；下一次创建 super workspace 时恢复
  同一条记录，`projectId` 不变。daemon 启动时对已经为空的合成 Project 做同样的处理。客户端不把它当作
  项目：它只是 super workspace 的分组，排在其他 Project 之前，不出现在项目设置里，名下没有 Workspace 时
  不显示（[ADR-1236](../decisions/workspace/adr-1236-super-workspace-members.md)）。
