# Workspace 现行规格

本页覆盖 Project/Workspace 登记与生命周期、本地 Git/Forge/worktree 适配器、checkout 刷新、
侧边栏运行时摘要、沙箱化 worktree 和定时任务的 Workspace 归属，只陈述当前生效的规则。
决策背景与修订历史见所引 ADR；ADR 被后续 ADR 修订时，本页按修订后的规则陈述并同时引用两者。

## 结构

Workspace 是 Project 之下的一个具体工作目录：仓库的主 checkout、一个 linked worktree，或一个普通目录。
super workspace 是其中一种普通目录：daemon 在托管根目录下新建它，并在里面为选中的每个 Project 各建一个
worktree（[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)），之后可以逐个加入或移除成员
（[ADR-1236](../decisions/workspace/adr-1236-super-workspace-members.md)）。
隔离目录是另一种：非 Git 目录在托管根目录下的 LayerFS 副本，改动可以写回原目录
（[ADR-1281](../decisions/workspace/adr-1281-layerfs-isolated-directory-workspaces.md)）。
它是 [Agent](agent.md)、[终端](terminal.md)、[定时任务](schedule.md)、[Bot](bot.md) 和记事本的归属单位，
也是侧边栏里的一行。

### 标识

- `workspaceId`：不透明字符串，新分配的形如 `wks_` 加 16 位十六进制（8 个随机字节），由
  [`generate_workspace_id`](../../crates/domain/src/workspace/registry.rs) 生成。读取时也接受历史 ID。
- `workspaceId` 与目录不是一一对应的：同一目录可以登记多个 Workspace。凡是按归属做的事（活动状态、
  attention、Agent 归属）都以 `workspaceId` 为准，不按路径相等推断。

### 层次

| 层            | 类型                          | 位置                                                                                     |
| ------------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| 持久记录      | `PersistedWorkspaceRecord`    | [`domain::workspace::records`](../../crates/domain/src/workspace/records.rs)             |
| 登记端口      | `WorkspaceRegistry`           | [`model::workspace::registry`](../../crates/model/src/workspace/registry.rs)             |
| 文件实现      | `FileBackedWorkspaceRegistry` | [`persistence`](../../crates/persistence/src/storage/registry/workspaces.rs)             |
| 变更事件      | `WorkspaceMutation`           | [`domain::workspace::registry`](../../crates/domain/src/workspace/registry.rs)           |
| checkout 快照 | `WorkspaceRuntimeSnapshot`    | [`domain::workspace::runtime`](../../crates/domain/src/workspace/runtime.rs)             |
| 活动状态      | `WorkspaceStateBucket`        | [`domain::workspace::activity`](../../crates/domain/src/workspace/activity.rs)           |
| 线路投影      | `WorkspaceDescriptorPayload`  | [`domain::workspace::protocol`](../../crates/domain/src/workspace/protocol/workspace.rs) |
| 客户端模型    | `WorkspaceDescriptor`         | [`session-store.ts`](../../apps/mobile/src/stores/session-store.ts)                      |

理解这个结构的关键是区分三类来源不同的数据，它们在线路投影里被拼成一个对象：

1. **持久记录**：存在 `projects/workspaces.json`，只有身份、位置、命名和归档等用户或创建流程决定的事实。
2. **checkout 快照**：Git 与 Forge 的只读观测（当前分支、是否有改动、领先落后、diff 统计、PR 与检查）。
   它是缓存，不落进 Workspace 记录，字段缺失可能只是还没刷新完。
3. **活动状态**：由各活动来源即时汇总出的一个桶，同样不落盘。

### 关键字段

项目的 `kind` 为 `git` 或 `non_git`。Workspace 描述必须给出 `workspaceDirectory`，
不能用项目根目录补齐。checkout 摘要显式给出 `worktreeRoot` 和 `mainRepoRoot`，无对应根时为 `null`。

持久记录 `PersistedWorkspaceRecord`：

- 归属与位置：`projectId`、`cwd`、`kind`。`kind` 为 `local_checkout`、`worktree` 或 `directory`。
  `cwd` 是用户选中的目录，可能是仓库的子目录。
- checkout 事实：`worktreeRoot`（checkout 的准确根，目录被删后仍保留）、`mainRepoRoot`（linked worktree
  对应的主仓库）、`branch`、`baseBranch`、`isManagedWorktree`（worktree 是否由本 daemon 创建和管理）。
  0.4.0 起只写新键。为保留管理归属，读旧登记文件和接收 0.3.x Host 消息时仍识别 `isPaseoOwnedWorktree`，
  移除条件见[0.5.0 清理计划](../plans/compatibility-0.5.md)。
- 命名：`displayName` 是创建时推导出的持久名字，`title` 是显式覆盖，空字符串仍算覆盖。
  `autoName` 表示这个 Workspace 还有资格按首条提示词自动命名，手动改标题后清除。
- 整理：`pinnedAt`、`labels`。`labels` 区分“字段缺省”和“空数组”，null 不合法。
- 信任与隔离：`untrustedSource` 记录需要显式信任决定的来源（目前是来自变更请求的 checkout）；
  操作系统级的写入限制等级记在 `sandbox`（沙箱化 worktree）或 `readOnly`（只读 Workspace）上，
  未沙箱化和历史记录两个字段都没有。
- 成员：`superWorkspace.members` 只出现在 super workspace 上，每个成员记下所属 Project、目录名和它自己的
  checkout 事实。此时记录本身的 `kind` 是 `directory`，`worktreeRoot`、`branch` 等字段为空。
  这份列表就是 super workspace 的配置，没有第二份清单：setup、teardown、归档清理和访客保护都从它推导。
- 隔离目录：`kind` 是 `directory` 而 `isManagedWorktree` 为真，`worktreeRoot` 是副本的挂载点，`mainRepoRoot` 是原目录
  （不是仓库），`branch` 与 `baseBranch` 为空。super workspace 之外没有别的记录是这个组合。
- 时间：`createdAt`、`updatedAt`、`archivedAt`；`autoArchivedChangeRequestUrl` 记录已经触发过自动归档的变更请求。

线路投影 `WorkspaceDescriptorPayload` 在此之上增加：

- 内嵌的 Project 字段（名称、根路径、类型）和一份 `ProjectPlacementPayload`，见 [Project](project.md#嵌入其他结构时的形状)。
- `status`、`statusEnteredAt`、`activityAt`：活动状态及其进入时间。
- `diffStat`、`gitRuntime`、`githubRuntime`、`forge`：来自 checkout 快照。
- `scripts`：Workspace 脚本与服务的运行状态。
- `superWorkspace`：成员的 Project、目录名、checkout 根和分支，不含主机上的其他位置信息。
- `isolatedDirectory`：只出现在隔离目录上，`sourceDirectory` 是原目录。

### 活动状态

`WorkspaceStateBucket` 有五个值，优先级从高到低为 `needs_input`、`failed`、`running`、`attention`、`done`。
每个活动来源实现 `WorkspaceActivitySource`，报告若干“某个 `workspaceId` 当前处于某个桶”的贡献；
目录服务对每个 Workspace 取优先级最高的一个，并记住进入该桶的时间。

当前的来源是 Agent（Provider 运行时）和[终端](terminal.md#活动与-attention)。Agent 一侧只看未归档、非内部、非观测的 Agent：
根 Agent 按自己的状态和 attention 贡献一个桶，子 Agent 只在运行时向根 Agent 所在的 Workspace 贡献
`running`。所以 Bot 的隐藏 Agent 不影响 Workspace 状态，子 Agent 的完成或失败也不会单独把 Workspace 标成
`done` 或 `failed`。活动状态与 Agent 记录上的 attention 字段的关系见
[attention 与通知](attention.md#workspace-活动状态)。

### 不变量与生命周期

- 创建有三种来源：登记一个已有目录，新建一个 linked worktree，或新建一个 super workspace。
  后两种先执行 Git 再登记记录，登记失败时移除刚建的 checkout。以非 Git 目录新建 worktree 时，
  得到的是[隔离目录](#隔离目录)。
- 归档是软删除：记录保留并写入 `archivedAt`，之后才清理托管 worktree 的 checkout。
  `worktreeRoot`、`baseBranch` 等字段在归档后保留，供恢复时使用。
- 移除 Project 会归档它名下所有未归档的 Workspace。
- Workspace 的写入限制等级存在记录里，但真正允许写哪些路径是在每次启动 Session 时由记录推导的
  （[`domain::workspace::sandbox`](../../crates/domain/src/workspace/sandbox.rs)），不随 Agent 持久化。

### 容易混淆的名称

- **`kind: worktree` 与 `isManagedWorktree`**：前者只说这个目录是一个 linked worktree；后者才说它由本 daemon
  创建和管理。用户自己建好再登记进来的 worktree 是前者而不是后者，归档时不会被清理。
- **`cwd` 与 `worktreeRoot`**：用户选中的目录和 checkout 的根。选中的是仓库子目录时两者不同。
- **super workspace 与 `kind`**：super workspace 没有自己的 `kind`，判断依据是记录或描述符上有没有
  `superWorkspace`。它的 `cwd` 不在任何仓库里，所以没有 checkout 快照；Git 事实在各成员自己的目录里。
- **隔离目录与 `kind`**：隔离目录同样没有自己的 `kind`。daemon 内用
  `PersistedWorkspaceRecord::is_isolated_directory` 判断，客户端看描述符上有没有 `isolatedDirectory`。
- **`baseBranch` 与 `baseRefName`**：记录上的 `baseBranch` 是创建时定下的比较基准；checkout 快照里变更请求的
  `baseRefName` 是那个变更请求的目标分支。两者可以不同。
- **Project 的 `kind` 与目录此刻的 Git 状态**：`kind` 是 daemon 创建、打开或恢复该 Project 的 Workspace 时写下的记录，
  之后在目录里执行 `git init` 或删掉 `.git` 都不会更新它。判断此刻能否新建 worktree 要读
  `checkout.status.get`：新建 Workspace 页选中 Project 后重新读取其目录，据此列出隔离级别
  （[`isolation.ts`](../../apps/mobile/src/screens/new-workspace/isolation.ts)），读取返回前暂用记录的 `kind`。
- **`PullSnapshot` 与 `WorkspacePullRequestSnapshot`**：前者是 Forge 适配器对一个变更请求的一次读取，
  后者是 checkout 快照里“这个 Workspace 当前的变更请求”。
- **Workspace 标签与 Agent 标签**：Workspace 的 `labels` 是一组标签名，名字和颜色的目录在整台 Host 上共用，
  存在 `projects/workspace-labels.json`；[Agent 的标签](agent.md#标签)是记录上的键值表，两者没有关系。
- **脚本的 `terminalId`**：Workspace 脚本运行的逻辑标识，不是[终端](terminal.md#容易混淆的名称)。
- **活动状态里的 `attention`**：五个桶之一，由 Agent 和终端的提醒汇总而来；它不是 Agent 记录上的
  attention 字段本身。

## 归属与依赖

- `metadata` 与 `filesystem` 的生产代码只依赖 `domain`、`model`，`persistence` 仅限测试；两者互不依赖，
  由 [`dependencies.rs`](../../bins/daemon/tests/dependencies.rs) 守卫
  （[ADR-104](../decisions/workspace/adr-104-filesystem-model-collaboration.md)、
  [ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)）。
- 全部 `workspace.*`/`project.*` 方法归 `metadata`，包括 worktree、recovery 与 GitHub clone；
  `filesystem` 只实现 `model::workspace::{worktrees,provisioning}` 中的端口（`LocalManagedWorktrees`、
  `LocalGithubProjects`、`LocalForge`），由 daemon 注入 metadata
  （[ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)）。
- 两个 crate 都按能力组组织（filesystem 为 `git`、`forge`、`files`），组之间只能引用对方的
  `ports` 与 `protocol`，`support` 不依赖任何组，filesystem 顶层的 `workspace_runtime` 不引用任何组的
  `local` 层；各自的 `tests/module_boundaries.rs` 强制执行
  （[ADR-113](../decisions/workspace/adr-113-filesystem-capability-groups.md)、
  [ADR-131](../decisions/workspace/adr-131-metadata-capability-groups.md)、
  [ADR-136](../decisions/workspace/adr-136-single-area-layer-flattening.md)、
  [ADR-283](../decisions/workspace/adr-283-shared-rpc-codecs.md)、
  [ADR-1190](../decisions/workspace/adr-1190-workspace-runtime-through-ports.md)）。RPC JSON 编解码统一从
  `model::rpc` 导入。
- 单连接调度中，只有归属 crate 已声明的 `workspace.worktree.`、`workspace.recovery.`、
  `workspace.directory.`、`workspace.github.`、`project.github.` 方法进入文件操作队列，长时间 clone/checkout 不阻塞目录读取
  （[ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)）。

## 登记与生命周期

- `workspace.create.request` 以 `idempotencyKey` 写持久创建回执：相同意图重放已有结果（包括重启后），
  同一 key 携带不同意图返回 `idempotency_conflict`（[ADR-060](../decisions/workspace/adr-060-workspace-create-worktree.md)）。
  回执按键存入 `creations/receipts.sqlite3`。首次启动在同一事务中导入旧 JSON，保留原文件作为升级前备份
  （[ADR-294](../decisions/daemon/adr-294-sqlite-creation-receipts.md)）。
- Worktree 创建先执行 Git，再登记 Workspace；调用方预留的 `workspaceId` 已存在时拒绝，登记失败时移除
  刚创建的 worktree（[ADR-060](../decisions/workspace/adr-060-workspace-create-worktree.md)）。
- 创建时显式给出的 `projectId` 必须与来源目录相符。Project 根目录在 Git 仓库中时，来源目录必须属于
  同一个仓库：包括该仓库的 linked worktree，不包括嵌在根目录里的其他仓库（如子模块）；两处都按共享的
  Git 目录判断。Project 根目录不在 Git 中时，来源目录必须在根目录之内。不相符时返回 `project_mismatch`，
  不登记记录。Worktree 来源在任何 Git 操作之前完成这项校验，未知或已归档的 Project 也在此时拒绝，
  来源目录本身不在 Git 仓库中，又不能建立[隔离目录](#隔离目录)时返回 `not_git_repository`；省略 `cwd` 时使用 Project 根目录。
  MCP `workspace_create` 不传 `path` 时，`local` 沿用调用者 cwd；worktree 在给出 `projectId` 时不沿用
  调用者 cwd（它可能属于另一个仓库），没有 `projectId` 时才沿用。
- 新建托管 worktree 时，Git 之后、登记之前按源 checkout 根目录的 `.worktreeinclude`（gitignore 语法）
  复制 Git 忽略的本地文件，不覆盖已有文件，目标上级目录是符号链接时创建失败；fork PR 和恢复归档的
  worktree 不复制（[ADR-342](../decisions/workspace/adr-342-worktreeinclude-local-files.md)）。
- 带初始 Agent 的创建请求从预留 Workspace ID 起贡献 `running` 状态。协调器完成首次派发、
  失败或被取消后释放临时状态并通知订阅者。后续状态由 Agent 和终端提供，空工作区不受影响。
- 从 PR 创建工作区时，若单分支克隆只跟踪目标分支，宿主在 PR 专属远端跟踪来源分支，
  保留 `origin` 的抓取范围和独立推送地址。镜像重写为本地路径时仍用配置的 GitHub 地址识别链接。
- 只有首次成功创建 worktree 才启动 metadata `workspace_automation` 中的 setup；setup 失败不撤销创建，
  创建完成也不表示 setup 已完成（[ADR-060](../decisions/workspace/adr-060-workspace-create-worktree.md)、
  [ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)）。
- `source.kind: "super_workspace"` 带 1 到 16 个互不相同的 `projectIds`，Host 以 feature
  `workspace-super-v1` 声明。目录是 `<data-dir>/worktrees/<name>`，名字必须含连字符，以此与同一层的仓库
  哈希目录和点开头的内部目录区分；成员在 `<name>/<仓库目录名>`，各自从默认基准新建与目录同名的分支。
  名字已被目录占用、或在任一成员仓库里不能再建成本地分支时加数字后缀，成员不会接着已有分支继续。
  未知、已归档、不在 Git 中或指向同一仓库的 Project 在创建目录之前拒绝；任何成员或登记失败时移除整个
  目录、注销已建成员并删除这次创建新建的分支。同一请求创建的初始 Agent 在这个目录中启动，忽略草稿的
  `cwd`（[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)）。
- super workspace 的 setup 与 teardown 按成员执行：读每个成员 checkout 里的 `ait.json`，在该成员目录中
  运行并使用该成员的变量；super workspace 目录自身的 `ait.json` 不执行。某个成员的配置读不出来时两个
  阶段都只跳过那个成员，结束后报告这个配置错误；运行时一个成员在第一条失败的命令处停止，其余成员继续，
  报告第一处失败（[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)）。
- super workspace 的成员用 `workspace.member.add.request` 和 `workspace.member.remove.request` 修改，
  各带 `workspaceId` 与 `projectId`，一次一个成员，Host 以 feature `workspace-super-members-v1` 声明。
  加入沿用创建时对 Project 的检查和目录命名，分支仍取 super workspace 目录的名字：仓库里没有这个分支时
  从默认基准新建，已经有时检出它（被别处检出则拒绝），所以移除过的成员可以原样加回来；之后只为新成员
  启动 setup。移除先执行该成员的 teardown，再删除 checkout 并从仓库注销，最后改记录；分支保留，
  未提交的改动随 checkout 删除。最后一个成员、目录之内还有另一个未归档 Workspace 的成员不能移除；
  这个 Workspace 的 setup 还在运行或另一个成员变更还没结束时，两个请求都拒绝。失败的加入移除这次建出的
  checkout，只删除这次新建的分支（[ADR-1236](../decisions/workspace/adr-1236-super-workspace-members.md)）。
- `workspace.get.request` 按准确 ID 读取单个 Workspace，返回 `ready`、`archived` 或 `missing`；
  不创建、不恢复，也不枚举完整目录（[ADR-126](../decisions/workspace/adr-126-workspace-target-read.md)）。
- 打开 Workspace 的目录读取（`project.list`、同步模式 `workspace.list` 的冷读取与续读、`workspace.get`）
  有本地线路预算：`crates/metadata/src/directory/service/directory/tests/wire_budgets.rs` 用 200 个带 Git
  与 PR 事实的 Workspace 测量编码后的结果字节与返回行数，读法和提高上限的方式见
  [Provider 规格](provider.md#时间线与历史投影)。同步模式忽略 `page.limit`，冷读取随目录规模增长。
- `workspace.worktree.create.request` 的首轮提示和附件只从 `firstAgentContext` 读取。
  归档时由 `scope`、托管归属和存活引用决定能否清理目录。旧的 `deleteWorktreeFromDisk` 不影响决策。
- 归档托管 worktree 时先把 Workspace 记录标记为已归档，再由宿主实现的 `WorktreeArchiveCleanup` 关闭
  相关资源；清理失败保留 checkout，仍有未归档 Workspace 引用时也不删除 checkout
  （[ADR-130](../decisions/workspace/adr-130-workspace-methods-owned-by-metadata.md)）。
  删除 checkout 时先把目录改名移入托管根目录下的 `.trash/`，执行 `git worktree prune` 注销后立即返回，
  文件在后台线程删除；大型 checkout 因此不再让归档请求超时，也不会长期占用 worktree 服务与任务额度。
  daemon 启动时清空上次未删完的 `.trash/`；无法改名（跨卷、Windows 上文件被占用）时退回原地同步删除。
- super workspace 按整个目录清理：`cwd` 在这个目录之内的任何 Workspace 归档时，只有目录内已没有未归档的
  Workspace 才移除目录并注销每个成员，此时每个成员的 teardown 都会执行，成员分支保留。
  `workspace.worktree.archive.request` 以 `scope: worktree` 指向目录之内的路径时拒绝，单个成员只能用
  `workspace.member.remove.request` 移除；目录移除后，其中的 Workspace 都不能恢复
  （[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)）。

## 隔离目录

- `worktree` 来源的目录不在 Git 中时，Host 的[工作树子命令](../operations/daemon.md#git-工作树子命令)为 `layerfs` 且系统是 Linux 或 macOS
  就建立 LayerFS 副本，否则返回 `not_git_repository`，错误文字说明需要启用 LayerFS。分支、基准和变更请求参数同样以
  `not_git_repository` 拒绝（[ADR-1281](../decisions/workspace/adr-1281-layerfs-isolated-directory-workspaces.md)）。
- `checkout.status.get` 只对非 Git 目录返回 `canIsolateDirectory`：平台、子命令设置和目录位置都允许时为真，
  不检查 `layerfs` 程序是否已安装，缺少程序在创建时报错。包含托管根目录的目录，以及托管根目录内不属于任何副本的目录，不能隔离。
- 复制的来源是 Project 根目录；没有给出 `projectId` 时是包含所选目录的最内层非 Git Project，再没有则为所选目录新建 Project。
  Workspace 的 `cwd` 是副本中相同的相对位置。所选目录在另一个副本内时，先换算成原目录中的位置，再从原目录复制。
- `workspace.directory.apply.request`（`workspaceId`，可选 `force`）把创建或上次写回之后的改动写回原目录，返回 `written`、
  `deleted` 和 `conflicts`。两边都改过且内容不同的文件是冲突，路径相对于原目录；有冲突时不写任何文件，`force: true` 以副本覆盖。
  Workspace 不存在、已归档、只读或不是隔离目录，以及原目录已不存在时，结果带 `error` 与 `errorCode`。不写回空目录。写回中途失败时已写入的文件保留，可以重试。
- 客户端在方法名被声明时得出 `workspaceDirectoryApply`，不新增 `features` 字符串。访客目标是 `HostOperator`。
  Workspace 标题栏菜单提供“应用改动回原目录”，有冲突时列出文件，确认后才以 `force` 重发。
- 在副本内打开的非 Git 目录同样登记为隔离目录；副本内的 Git 仓库按普通 checkout 登记，归档它不删除副本。
- 归档在目录内没有其他未归档 Workspace 时卸载并删除副本，不触碰原目录；之后不能恢复。带 `autoArchive` 创建的 Agent
  结束时保留它的隔离目录。Host 不报告副本里是否还有未写回的改动，
  所以客户端归档隔离目录前总是确认。

## Git 操作与重置

- Host 的[工作树子命令设置](../operations/daemon.md#git-工作树子命令)同时用于托管工作树的创建、列举、
  归档和恢复，以及切换分支和合并时对分支占用情况的查询。只替换 `git worktree` 中的 `worktree`，
  参数顺序和输出解析保持不变。单次创建或恢复过程中，清理操作沿用开始时选定的子命令。
- 子命令为 `layerfs` 时由 [`git-layerfs`](https://github.com/KirisameLonnet/git-layerfs) 库管理工作树，它调用官方
  `layerfs` CLI；`filesystem` crate 的 `git/local/worktrees/layerfs` 只负责适配
  （[ADR-1269](../decisions/workspace/adr-1269-layerfs-worktrees.md)）。Git 登记、列举仍用 `git worktree`。LayerFS home 位于 `<worktrees>/.layerfs`；
  每个工作树的记录（`layerfs.json`、检查点快照）在其私有 Git 目录，每个仓库的 Store 和共享基线在公共 Git 目录的
  `layerfs/`；隔离目录的记录与 Store 都在 LayerFS home 中。归属按这些记录判断，与当前设置无关。
- 删除托管工作树前先确认其中没有挂载：读不到挂载表、归属无法判断或卸载失败时返回错误并保留文件，不退回按普通目录删除。
- daemon 启动时先把未挂载的工作树目录设为只读，再在后台重挂，最多等待 20 秒；之后每 2 分钟执行后台维护
  （保存检查点、重挂失去 LayerFS 进程的工作树、回收空闲 Store，并为静止空闲的工作树自动提升共享构建缓存基线）。
  重挂后的文件只有在 HEAD、索引和未完成的合并状态都与该检查点一致时才沿用，否则检出 `HEAD`。
- LayerFS 工作树还在每一轮的两端保存检查点，见[轮次检查点](#轮次检查点)。
- 后台维护每次都会汇总未归档且处于忙碌状态的 Workspace 根路径（包含运行中的 Agent 或原生子 Agent、活动终端前台任务、
  以及正在运行的受管 `scripts` / `setup`，super workspace 同时覆盖全部成员路径）传给 `git-layerfs`，采样失败时保守沿用上次集合；
  忙碌工作区只保存检查点、绝不参与缓存基线提升。工作区从忙碌转为空闲时，daemon 通过非阻塞变更信号先去抖 5 秒保存检查点，
  再等待 15 秒静止窗口确认无新写入后触发热基线提升，重新变忙则取消待执行阶段；该能力不暴露任何用户开关或按钮
  （[ADR-1269](../decisions/workspace/adr-1269-layerfs-worktrees.md)、
  [ADR-1280](../decisions/workspace/adr-1280-automatic-layerfs-build-cache-sharing.md)）。
  新建工作树已通过 LayerFS 热基线继承 `target/` 时，`scripts/seed-worktree-target.mjs` 直接跳过而不改动已有产物；
  与主仓库跨设备时同样安全跳过，不做普通整目录拷贝。
- Linux 上缺少 macOS `FSEvents`，Workspace 运行时每 2–30 秒轮询侧边栏 Git 摘要。对上次为干净状态的 LayerFS 工作树，
  `LocalCheckout` 在工作树元数据、`HEAD`、`index`、`layerfs.json` 与相关引用/配置均未变化且
  `Worktrees::is_dirty(path) == Ok(Some(false))` 时复用上次快照，避免在空闲挂载点上反复启动 Git 子进程；任意引用、
  挂载点、检查点或 overlay 改动都会立即回退完整读取（[ADR-1279](../decisions/workspace/adr-1279-layerfs-storage-usage-and-compaction.md)）。
- Workspace 的基础分支是 worktree 的属性，记在该 checkout 私有 Git 目录的 `ait-base` 文件中
  （[ADR-330](../decisions/workspace/adr-330-workspace-base-branch-record.md)）。checkout 状态的 `baseRef`、侧边栏计数、
  提交历史、未指定基准的 diff 与本地合并、未指定目标的 PR 创建和重置都先读它，没有记录、内容不合法或记录的分支在本地和 `origin` 都不存在时才用仓库默认分支
  （`origin/HEAD`，否则本地 `main`／`master`，否则当前分支）。记录随 worktree 保留，分支改名、切换或新建都不影响它。
  创建时写入：新建分支记录所选的本地或 `origin` 分支，PR／MR 检出记录目标分支，检出已有分支不记录，
  归档恢复按 Workspace 记录的 `base_branch` 重写，该字段优先保存创建时记录的分支。
  `checkout.set_base.request` 改写文件，分支必须在本地或 `origin` 存在，客户端从公布的方法列表判断支持；
  客户端在变更面板的仓库行选择它：当前分支选择器之后是基础分支选择器，分支列表由宿主按输入筛选，宿主不支持时不显示。
  带 `workspaceId` 时同时改写该 Workspace 记录的 `base_branch`，Workspace 不存在、已归档或登记在别的目录时先行拒绝。
  daemon 启动时为没有文件的未归档托管 worktree 按记录补写，保存的是提交、标签或 worktree 自己的分支时跳过；
  补写只读常规文件，只写进反向指回该 worktree 的 Git 目录，只为确认旧记录里的裸名字是分支才启动 Git。
- 变更面板的 diff 有三种比较：`all` 是基础分支的合并基点对工作区，含暂存、未暂存和未跟踪文件；`uncommitted` 是 HEAD 对工作区；
  `base` 是合并基点对 HEAD。默认随工作区是否有改动取 `uncommitted` 或 `base`，`all` 由用户选择，
  手动选择在工作区的脏状态翻转时失效并回到默认。检出分支时 `all` 与侧边栏的行数统计取同一比较（游离 HEAD 时侧边栏只对 HEAD 计数）：
  没有基础分支、基础分支不指向任何提交或没有共同祖先时退回 HEAD，首次提交前退回空树，这些情况下 `base` 会报错而 `all` 不会。
  宿主以 `checkout-diff-all-v1` 声明支持，旧宿主上客户端不显示该项。
  撤销改动只在 `uncommitted` 下提供：其余两种比较列出的文件可能只有已提交的改动，撤销对它们无效。
- 切换分支按固定顺序拒绝：分支不存在；本地分支已被另一个 worktree 检出（错误带上该 worktree 的路径）；
  工作区有未合并路径（`MergeConflict`）；子模块被移动、新增或删除；工作区有未提交的变更。
  只有最后一种的错误信息含“uncommitted”，客户端据此提示先 stash 再切换，前四种 stash 解决不了，所以先报。
  判断只读一次不带 `--ignore-submodules` 的状态，仓库配置忽略的子模块工作区差异不参与，已暂存的子模块变更仍然拒绝；状态超出输出上限时只区分未合并路径，其余按未提交的变更报告。
  子模块自身工作区里的改动不阻止切换：检出不动它，stash 也存不了它。stash 之后切换仍然失败时，
  客户端只取回这次新存的 stash（比较保存前后的 stash 列表，Git 没有可存内容时也报告成功），
  取不回就在同一条提示里说明变更还在 stash 里。
- `checkout.reset_workspace.request` 只接受托管 worktree，且 `workspaceId`、`cwd`、未归档状态和
  创建时分支名（记录的 `display_name`）都必须与登记记录一致。远端查询或 fetch 在本地变更前完成，
  失败时本地分支、HEAD 和文件保持原状
  （[ADR-083](../decisions/workspace/adr-083-reset-workspace-to-origin-default.md)、
  [ADR-092](../decisions/workspace/adr-092-reset-same-named-remote-branch.md)）。
- 重置把工作区切回初始分支，`git reset --hard` 到 origin 上的基础分支（没有记录时为 origin 默认分支），再执行
  `git clean -ffd` 删除未跟踪文件与嵌套仓库；不使用 `-x`，忽略文件保留。生效的基础分支只在本地存在、
  不在 origin 上时，重置在任何本地改动之前拒绝，未指定目标的 PR 创建同样拒绝
  （[ADR-083](../decisions/workspace/adr-083-reset-workspace-to-origin-default.md) 2026-10-19 修订、
  [ADR-330](../decisions/workspace/adr-330-workspace-base-branch-record.md)）。
- 只有本地变更前的 `ls-remote` 观察到 origin 同名分支时，才用 `--force-with-lease` 和 `--no-follow-tags`
  推送到该提交，不创建远端分支。推送失败时本地重置不回滚，错误说明远端未完成；只有完整成功才更新
  记录中的分支（[ADR-092](../decisions/workspace/adr-092-reset-same-named-remote-branch.md)）。
- 重置成功后写入 `branch.<initial>.ait-reset-at`，并清除该分支的 `remote`、`merge`、`pushRemote`、
  `gh-merge-base`。Forge 读取（GitHub `createdAt`、GitLab 与 CNB `created_at`）不再关联创建时间早于或等于
  该时间、或缺少创建时间的 PR/MR
  （[ADR-146](../decisions/workspace/adr-146-reset-workspace-change-request-association.md)）。
- 客户端右上角的 Git 控制是一个分体按钮，下拉面板同时是变更面板的 Git 菜单
  （[ADR-304](../decisions/workspace/adr-304-workspace-git-control-grouped-panel-and-rebase.md)）。面板先是只读摘要（分支、基础分支与状态），
  随后是分组的动作，每个动作只占一行，不含分支选择：不能执行的动作变淡但仍可按，原因在悬停提示里，按下后以提示说明。主按钮始终可按，取第一个匹配的状态：
  冲突、提交、分叉时的变基到远端、仅落后时的拉取、状态未知、打开的 PR 上的推送或合并 PR、查看 PR、创建 PR、基础分支上的推送、重置工作区。
  冲突、状态未知以及一键修复不适用的分叉与落后只显示状态名并打开面板；动作不能执行时落到下一行（需要推送而推送不可用的打开 PR 显示“查看 PR”，不显示“合并 PR”）。
  按钮上的拉取要求 `upstreamRef` 等于 `branchStatus.remoteRef`，否则显示的计数与拉取的引用会不一致。合并方式按宿主和项目记在设备上，不进入项目设置。
  “合并 PR”要求当前分支与上游同步。没有上游时，只有同名远端分支存在且领先、落后计数均为零才算同步。
  本地有未提交的修改时，主按钮仍优先推荐“提交”，用户可以从 Git 菜单或 PR 面板合并远端已推送的提交。
  本地有未解决的冲突或 PR 存在冲突时，两个入口都禁止直接合并。
  是否要求跟上目标分支由 Forge 判定，工作区选作比较基准的分支前进不单独阻止合并。
  GitHub 的合并状态随 PR 刷新，允许的合并方式取自 PR 目标仓库。读不到仓库设置时仍按 PR 状态判断，并提供全部合并方式。
  只有宿主未提供详细合并能力时，客户端才回退到 PR 的 `mergeable` 标记。
  PR 已合并、工作区干净、与同名远端分支一致且没有活动 Agent 时推荐重置，但只限可以执行重置的托管 worktree
  （[ADR-084](../decisions/workspace/adr-084-workspace-primary-git-action.md)、
  [ADR-293](../decisions/workspace/adr-293-archive-in-workspace-menu-reset-recommendation.md)）。
  归档不属于 Git 操作：入口在左侧栏的 Workspace 菜单、标题左侧的 Workspace 操作菜单、命令面板和快捷键，非 Git Workspace 同样可用。
- Workspace 列表的 PR 徽标只读取目录摘要，PR 面板读取 checkout 详情。两者由同一份 Host 观测生成，
  客户端共用草稿状态和 CI 判断规则，包括需手动操作的检查。
- `filesystem` 的 Forge 读取入口在仓库权限核验后，直连 github.com 读取 PR 与 Issue 列表、搜索和详情、
  时间线、提交、选择器候选项、检查、作业、日志、文件比较所需的版本、远端补丁与文件内容及额度。
  列表、搜索、详情和工作区按分支查询共用 gh 的目标仓库选择。先读取远端的 `gh-resolved` 默认值。
  未配置时，从 Git 展开 `url.*.insteadOf` 后的 github.com 拉取地址中依次优先选择 `upstream`、`github`、
  `origin`（名称不区分大小写），其余同级按 Git 的输出顺序选择。分支查询另外匹配推送远端，以区分同名的 fork 分支。
  配置冲突、无法确定仓库或分支、主机不明、企业版或无法确认登录名时沿用 gh。
  写入及写前核验、事件监听、登录与账号管理、Bot 跟进继续使用 gh。Git 操作、GitLab 和 CNB 沿用各自的适配器。
- `filesystem` 的同步 Forge 工作线程将读取交给专用的 Tokio 运行时，通过通道接收结果。octocrab 经 Tower
  调用 `filesystem::forge::github_http::GithubHttp`。daemon 在 `bins/daemon/src/host/github.rs` 实现并注入
  该端口，负责 reqwest 连接池和系统代理。GitHub 请求、凭据、限流和 gh 回退均由 Forge 管理。
  更换凭据时只重建鉴权客户端。GraphQL 结果按 gh 的字段结构映射，沿用原有解析、
  RPC 和快照键。REST 的 ETag 与响应按账号、请求路径（含查询参数）和 `Accept` 在内存中配对。
  304 只复用对应资源，讨论、评审和检查各自刷新。
- 宿主按快照对应的登录名调用 `gh auth token --hostname github.com --user <登录名>`。同一账号的并发读取共用
  一次取令牌操作，换账号后重新取令牌。设置 `GH_TOKEN`、`GITHUB_TOKEN` 或对应的企业版令牌环境变量时走 gh 并停用磁盘快照。
  令牌以 `SecretString` 在内存中缓存至多 60 秒，禁止写入磁盘、日志、错误、调试输出、命令参数、子进程环境或 RPC。
  鉴权头标为敏感，仅限 `https://api.github.com`。daemon 关闭 reqwest 自动跳转，由 octocrab 跟随作业日志跳转。
  Forge 在每次发送前核验协议与主机（含端口），拒绝带鉴权头的跨源请求及非 HTTPS 跳转。
- gh 自行轮换凭据。取令牌进程独立运行，等待超过 800 毫秒、请求取消、客户端断开或宿主退出都不终止它。
  轮换仍在进行时仅本次回退 gh，后续读取可立即加入同一次轮换或使用已取得的令牌。
  401 时丢弃该令牌，重新取得后只重试一次。再次 401、取令牌确实失败、连接、代理或证书故障时，
  本次和随后 3 分钟内该账号的读取交给 gh。限流、权限不足、404 和 GraphQL 业务错误按原错误类型返回。
  `ait::github_read` 的 debug 日志按次记录操作类型、所走路径和原因，仅使用固定值，不含凭据、请求参数或仓库内容。
  Forge 只从 GitHub API 同源响应头读取 `Retry-After` 和 `X-RateLimit-*`，更新宿主的退避时间和预取额度。
  主机退避期间，时间线、检查和日志等远端读取在选择直连或 gh 前即停止。本地快照和专用额度查询仍可用。
- GitHub PR 面板按 URL 与头提交匹配讨论和检查，文件比较还绑定目标分支的提交
  （[ADR-1192](../decisions/workspace/adr-1192-github-review.md)）。打开面板才取评审摘要，
  查看文件时从共同祖先比较到头提交，展开上下文时读同一提交的文件内容。本地缺少对象时按相同版本访问 GitHub，
  未提交的修改不会混入评审。过时的评论保留原始补丁。旧宿主缺少摘要时沿用原时间线。
- 评论草稿仅保留在当前客户端窗口的内存中，按主机、工作项 URL 和讨论隔离。行内草稿和评审队列还绑定头提交与基准提交，
  每条行内草稿按路径、补丁侧和行号区分。过期版本只供查看和复制，不会进入新版本的评审请求。
  提交评审的弹窗绑定相同的 URL、头提交和基准提交。单条或批量写入行评前由宿主用刚读取的基准提交再次校验。
- 启用 `github-check-parts-v1` 时，检查页并行读取 `overview` 和 `log`，先返回的部分可独立显示。
  宿主按账号和仓库区分运行作业列表与按 ID 补查的单个作业，两者共用 12 项缓存，最多复用一分钟。
  已完成的步骤与日志尾部按运行、作业 ID 和分片使用同一宿主快照预算。
  运行的作业列表有多页且首页没有目标时，按作业 ID 单独查询并核对运行 ID、作业 ID 和完成状态。
  旧版因截断而缓存的空步骤会重新查询。
  旧宿主仍一次返回详情。列表中的已知信息可先显示，未完成的读取不代表空内容。
- 重跑 GitHub Actions 需要远端写权限。宿主核对开放的 PR 与头提交，再从对应仓库确认作业所属的运行和提交。
  可重试已成功、失败或取消的单个作业，批量重试仅限含失败检查的运行。查看检查时只读取所选作业的日志末尾，
  去除终端控制序列，最多返回 150 行和 32 KiB。失败作业沿用 `failedJobs` 中的日志，成功作业通过检查详情的可选 `logTail` 返回。
  跨提交的重跑需要刷新后重新选择。检查日志与评审内容视为不可信外部数据，手动交接会预览选择的材料和提示词。
  交接材料绑定选择时的 PR 版本。读取或预览期间版本改变后需重新选择。查询仍使用仓库路径，提示词使用接收 Agent
  的工作目录或关联工作区目录。手动交接保留用户的排队、中断或引导设置。
- `checkout.github.browse.request` 按仓库读取开放的 Issue、PR 及详情。PR 列表一次读取草稿、合并和评审状态，
  复用详情的检查解析规则，仅返回检查状态和评审人摘要。任务总览按 PR 编号取得详情中的
  `prStatus` 和时间线，共用工作区的会话、检查和文件视图，无需切分支或新建工作区。任务页的文件、重试、
  评审写入请求携带 `prNumber`，宿主在当前仓库按编号解析，再核对 URL 和提交。省略编号时沿用工作区分支。
  编号读取不覆盖工作区的 PR 观测。`workspace.create` 的
  worktree 来源可以附带 `linkedWork`，创建时与工作树一同持久化。MCP 的 `workspace_create` 接受正整数
  `issue`。在唯一匹配的活动工作区启用关闭引用时，宿主创建 PR 会补上 `Fixes #N`。
- `checkout.github.change.request` 使用 Git 远端写权限。Issue 指派和评论按 `number` 查询，核对开放状态和地址。
  Issue 评论通过宿主取得的节点 ID 发布。PR 操作核对地址、
  开放状态和头提交，行内评审还校验基准提交、路径、行号范围和补丁侧。通过 GitHub 节点 ID 操作讨论时校验所属 PR。
  通过标准输入提交 JSON。客户端不接触 gh 凭据。`github.account.request` 只向宿主所有者报告登录名、权限与额度。
  遇到限流时按主机暂停读取，直到配额重置。读取出错时保留可显示的历史值，跟进器不会据此行动。
- 协商 `github-merge-v1` 后，时间线可携带 `summary.merge`。`checkout.github.change.request` 的合并、
  更新分支、自动合并、转为可评审、重开和删除已合并的来源分支均绑定编号、URL 和 head SHA。
  宿主在写前用 gh 重新解析目标和权限，立即合并仅接受 `CLEAN` 或 `UNSTABLE`，REST 合并再传 `sha`，
  更新和开启自动合并传 `expectedHeadOid`。删除前确认来源引用仍指向已核对的头提交。旧宿主保留旧入口。
- `github-cache-v1` 在宿主数据目录的 `github-review-v1` 内缓存成功的列表、详情、时间线与按编号读取的文件比较。
  Unix 目录权限 0700，文件权限 0600，临时文件原子替换。键包括 GitHub 主机、本机 gh 当前账号、远端、仓库、
  类型、编号和筛选参数，比较另含 base 和 head SHA。无法确认账号或无法保证权限时关闭落盘。启动和写入时清理，
  最多 256 项、128 MiB、7 天。客户端按账号隔离查询，`cacheOnly` 只读快照，刷新失败保留旧内容并禁止依赖版本的写操作。
  缓存不得绕过访客的 Git 与仓库权限校验。
  所有者首次请求 `identity` 并指定 `cacheOnly` 时，可选的 `data.initial` 返回默认 PR 列表和前 3 条中已缓存的详情、
  时间线，合计读取上限 512 KiB。客户端只填入对应账号的只读快照。超出预算、旧宿主和访客按需逐项读取。
  所有者的远端浏览、时间线和文件比较读取在通过权限检查后交给宿主跟踪的任务。最多接收 8 个，至多 2 个并发使用共享短任务预算。
  账号核验及本地快照读取不排在这些网络调用之后。写入与工作区状态观察仍按原顺序执行。
- GitHub 列表空闲时准备前三个 PR，悬停 150 毫秒后提高对应 PR 的优先级，当前 PR 准备文件和提交第一页。工作区 PR 在确认账号、可见性和配额后也准备提交第一页。队列最多两个任务，前台不排队。跳过一分钟内的快照。配额未知、低于 20% 或可能使用移动网络时停止。
- `github-events-v1` 在 `checkout.github.browse` 续租，要求同一账号的详情记录和 URL、编号吻合。多个窗口共用监听，12 秒续租，30 秒无续租时停止。gh 负责断线重连，24 小时重建，退出时终止进程。首次连接、重连及六类事件按秒合并，`checkout.github.changed` 通知可见页面更新。评论只刷新会话，其他事件还刷新详情和列表。宿主子进程退出且租约仍有效时重新启动。续租失败或名额不足时继续轮询，前四次快速失败后分别等待 2、4、8、12 秒，连续五次起改为每 3 分钟重试。续租成功后恢复正常续租，子进程确认连接或收到事件后重置失败计数，等待期间租约到期仍会停止。明确不支持时停止重试。页面可见时每 60 秒刷新，检查运行时为 20 秒。
- PR 的 `createdAt`、`commitCount`、`headOwner`、`baseOwner`、`authorAssociation` 及 `associations` 均为可选字段。缺少时间时不显示更新时间作为创建时间。
- `checkout.github.browse` 的 `choices` 用仓库、编号和 URL 约束目标，按 field、query 和 cursor 隔离缓存。评审人查询仓库协作者。
- `github-edit-deltas-v1` 使用 `addNames` 和 `removeNames` 表示选择器打开后明确增删的名称。描述使用 `originalBody` 核对保存前重读的原文。旧宿主不开放这两类编辑，新宿主拒绝无基准的整组替换。
- `checkout.github.browse` 的 `commits` 按 GitHub 游标读取提交标题、作者、日期、地址和检查状态。响应与当前 head 不一致时拒绝，旧宿主隐藏提交标签。
- `summary.events` 将推送、强推、请求评审、标签、指派、改标题、草稿状态、Issue 关联和 PR 生命周期事件按时间混排。相邻同类且同一操作人的事件合并展示，`earlierEvents` 提示历史截断。
- 主机设置 `github.prFollow` 默认关闭，所有者可用 `workspace.pr_follow.set.request` 单独覆盖。
  开启跟进或符合自动归档条件的工作区，按检出分支实际对应的开放 github.com PR 监听事件。
  同一 PR 的工作区和页面共用一个 `gh event listen --follow` 进程。宿主按需监听，不限制已连接的 PR 数量。
  最多同时建立三个连接，gh 确认连接或收到事件后即可开始下一个。30 秒内未连上则结束本次尝试并退避重试。
  gh 提示可能达到账号订阅上限时，宿主暂停新连接 3 分钟，期间仍可复用已连接的监听。
  工作区停止跟进且无需自动归档、被归档或切换 PR 后释放原监听。宿主不会删除 GitHub 上的订阅。
  连接建立、重连和状态事件只唤醒该 PR 对应的工作区。复查可共享事件后发起的读取，事件前启动的旧查询不能覆盖新结果。
  普通评论只刷新前台讨论。每 30 秒检查工作区、设置和归档期限，按目录的缓存和退避节奏补查状态，
  因此不支持事件、订阅配额不足或漏收事件时仍能跟进。CI 结束、评审要求修改和合并按 PR、提交和事件类型去重，
  通过 Agent 时间线通知。仅自动修复模式会发送失败的检查和日志尾。接收方为用户指定的工作区 Agent 或有本次推送记录的
  Agent，发送前核对空闲状态和干净的本地 HEAD。按 `idle` 方式投递，忙时拒绝且不计次数，下轮重新核对。
  同一提交最多发送一次，每个 PR 另有可配置的总上限。工作区按 PR 地址保存已接受的提交集合，
  从旧记录中迁移仍在的修复回执，与最近 128 条通知分开保管。提交集合不发送给客户端。
- 开启 `autoArchiveAfterMerge` 后，托管工作树首次观察到合并时写入五分钟期限。侧栏可取消。期限到达后，
  仅当工作区 Agent 空闲、HEAD 与 PR 一致且工作树干净时，才交给 API 再核对归档目标、期限和所有权。
  工作区标记为归档后，沿用手动归档流程，先清理 Bot、Agent、终端和自动化任务。删除托管工作树前按信任规则
  执行 `worktree.teardown`，仍有活跃工作区引用时保留检出目录。取消或归档后记录该 PR 的 URL，
  手动恢复不会重复归档。
- 宿主公布 `checkout.pr.update.request` 时，面板允许把草稿转为可评审、
  合并非草稿或关闭仍开放的变更请求。合并沿用 Git 控件的条件与方式，面板在合并和关闭前要求确认。
  宿主在写入前重新解析当前分支的变更请求，拒绝 URL 与面板不符、已关闭、已合并或状态不允许的操作。
  操作成功后客户端刷新 checkout 与 PR 状态。旧客户端的合并请求可以省略预期 URL
  （[ADR-304](../decisions/workspace/adr-304-workspace-git-control-grouped-panel-and-rebase.md)、
  [ADR-1089](../decisions/workspace/adr-1089-pull-request-actions.md)）。
- `checkout.rebase.request` 把分支变基到 `branchStatus` 使用的优先远端同名分支，客户端不传引用，从公布的方法列表判断支持。
  宿主在进行中的操作、不在分支上、没有远端、已跟踪文件有改动、推送会发往该远端分支以外的位置（按 `push` 的解析追到回退到 `origin`）、fetch 后远端分支不存在时拒绝，
  各用独立错误。它执行 `git rebase --rebase-merges --no-fork-point`，关闭 `rebase.updateRefs`；成功后若被替换的提交已被远端跟踪引用包含，就重置回原位并拒绝，
  因此推送后又在本地变基到基础分支的分支不会被重复发布，但也不会被修复。它不推送，成功后由普通推送完成
  （[ADR-304](../decisions/workspace/adr-304-workspace-git-control-grouped-panel-and-rebase.md)）。
- 本地 Git 适配器不让进行中的操作、仓库配置和同名标签改变一次读取或写入的含义：
  - 拉取与变基一样，在有未合并路径或进行中的变基、合并、cherry-pick、revert、序列时拒绝且不改动 checkout；
    拉取自身因冲突停下时撤销。“全部提交”在有未合并路径时按冲突拒绝，不执行 `git add -A`；冲突已全部暂存的合并照常提交。
  - checkout 与 Forge 的 Git 调用固定 `core.fsmonitor=false` 和 `safe.bareRepository=explicit`，
    树里一个没有工作区的 Git 目录不算 checkout。checkout 读取另固定 `diff.relative=false`，生成补丁的读取带 `--no-textconv`。
    worktree 适配器不固定 `safe.bareRepository`，它要在链接 worktree 的裸公共目录里运行。
  - 当前分支名取自 `git branch --show-current`。交给 Git 比较、合并或推送的分支写成完整引用
    （`refs/heads/<分支>`、`refs/remotes/origin/<分支>`、`HEAD:refs/heads/<分支>`），同名标签不会被当成分支；
    合并提交的说明仍按分支短名生成。
- `Forge::pull_request(cwd, number)` 按编号读取 `cwd` 的 origin 仓库中的一个 PR/MR，供跟随它的 Bot 工单使用：
  状态（合并、关闭、打开；GitLab 的 `locked` 为打开）、头提交、至多 100 个检查与最新的审查活动，本账号写的条目带标记，
  每个条目带作者在仓库中的权限（能写入、其他人、机器人）；结果为中性的 `domain::forge::PullSnapshot`。
  GitHub 为一次 `gh api graphql`，GitLab 为一次 `glab mr view`、流水线、按 `sort=desc` 的最新备注、`glab api user` 与备注作者的成员权限，
  CNB 为 `cnb pulls get-pull`、提交状态、评论与审查、`cnb users get-user-info` 与 `cnb members list-all-members`（成员读取失败只让作者权限保持未确认）。
  其中任何一次失败都使整次读取失败。PR 不存在为 `NotFound`，
  CLI 缺失、未登录或没有支持的远端为“不可用”；调用会阻塞，调用方在阻塞线程上执行。该读取不受 ADR-146 的重置时间过滤，
  因为调用方点名了编号（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md) 第 2 节）。
- `forge.search.request` 在 `cwd` 的 origin 仓库中搜索 Issue 与 PR/MR，默认只返回打开的条目（输入区的选择器与链接
  自动附加使用）。可选的 `state: "all"` 同时返回已合并和已关闭的条目（GitHub 的 gh 回退使用 `--state all`，GitLab 为 `--all`，CNB 为 `--state all`），
  供客户端按编号查找对话中链接指向的条目；不识别该字段的旧 daemon 仍只搜索打开的条目。条目可带作者登录名与头像地址，
  PR 另带增删行数与变更文件数（GitHub 取自列表字段，头像为 `https://<host>/<login>.png`，应用账号无头像；
  GitLab 与 CNB 列表不提供行数与文件数），以及是否为草稿 `isDraft`（GitHub 取 `isDraft`，GitLab 取 `draft`，CNB 取 `is_wip`；Issue 不带）。CNB 的 Issue 由 `--keyword` 搜索，变更请求没有服务端关键字过滤，由 daemon 按标题、正文与编号过滤（带关键字时按最近更新最多读 3 页、每页 100 条）。这些字段均可缺省，旧客户端忽略它们。
- 后台 fetch 只服务于已激活的目录订阅，按规范化 `git-common-dir` 合并仓库，每 180 秒执行一次
  `git fetch origin --prune --quiet`。全进程最多两个并发，单次限 120 秒并禁用凭据提示；
  它从不修改 HEAD、索引或工作树。无 origin 的目录跳过
  （[ADR-069](../decisions/workspace/adr-069-background-git-fetch.md)）。
- 两次 fetch 之间，daemon 在两种情况下读取本地 checkout 状态（不 fetch），有变化时发布
  `checkout.status.update`：Agent 一轮以完成或失败结束时读取该 Agent 的 `cwd`；Workspace 运行时缓存
  发现某个目录的 HEAD、分支、脏状态或领先落后计数变化时读取该目录。轮次结束只是推测有变化，
  距同一目录的上一次读取至少 60 秒；缓存报告的是已经发生的变化，距上一次读取至少 5 秒，
  因为客户端按推送来的 `isDirty` 选择变更面板的比较方式，除重连和界面内的 Git 操作外不会自行刷新。同一目录待执行的请求合并为
  一次读取，按其中最早到期的时间执行；与后台 fetch 共用“上次发布”记录，任一来源只在状态变化时发布。
- 后台轮询或前台查询读到的当前 PR 与上一次成功读取不同时，daemon 立即读取该目录的状态，并在同一条
  `checkout.status.update` 中以 `prStatus` 携带新的 PR 状态，Git 控件和 PR 面板据此更新。
  比较时忽略检查的耗时（运行中的检查每次读取都不同）；缓存条目的首次读取和失败的 Forge 读取不触发推送，
  首次读取失败之后的第一次成功读取照常推送。并发的状态读取按开始的先后排序，较早开始的读取不覆盖已发布的
  较新状态。没有目录订阅的 checkout 不做周期性刷新
  （[ADR-324](../decisions/workspace/adr-324-checkout-status-push-from-runtime-cache.md)）。
- `checkout.status.update` 及其 `prStatus` 中的目录是读取方给出的写法，通常是 Workspace 登记的 `cwd`。它可以带末尾
  分隔符（#1231 之前从项目根目录新建的 worktree 都这样登记），Windows 上使用反斜杠；客户端的界面读到的却是会话存储
  规范化后的目录，不带末尾分隔符并统一为正斜杠。客户端因此不按事件中的文本逐字寻址：状态、PR、提交和 PR 时间线的
  缓存键都经 [`checkoutCacheDirectory`](../../apps/mobile/src/git/checkout-cache-directory.ts) 取同一写法，
  否则推送会存进没有界面读取的缓存项，侧边栏已更新而 Git 控件和 PR 面板停在旧状态。Diff 由订阅路由匹配，不按目录寻址。

## Checkout 刷新与背压

- 前台 Checkout 操作经 `model::Runtime::run_checkout` 使用独立的单任务额度排队，后台轮询另有
  `checkout_poll_jobs`；等待或执行 Git 都不占用全局 `jobs`
  （[ADR-132](../decisions/workspace/adr-132-checkout-refresh-admission-and-backpressure.md)）。
- Checkout 成功响应和 diff 更新经 `Outbound::send_waiting` 等待已有输出预算，拥堵时不断开连接；
  超出单帧预算立即拒绝，断线或取消结束等待
  （[ADR-132](../decisions/workspace/adr-132-checkout-refresh-admission-and-backpressure.md)）。
- Diff 语法 token 由 filesystem 的 checkout adapter 生成，只携带与主题无关的语法角色，颜色由客户端决定
  （[ADR-071](../decisions/workspace/adr-071-checkout-diff-syntax-highlighting.md)）。
- 一次 Diff 的已提交快照由两个 `git cat-file` 批量读取，文件并行解析；adapter 按 patch 文本记住每个文件的
  结果，订阅轮询只处理变化的文件。快照超出输出预算时先去掉 token，再从最大的文件起折叠为 `too_large`，
  文件列表本身超预算才返回 `diffTooLarge`（[ADR-1161](../decisions/workspace/adr-1161-large-diff-loading.md)）。
  服务端耗时用 `cargo bench -p filesystem --bench checkout_diff` 跟踪。

## 运行时摘要与唤醒

- 目录服务只从 `model::workspace::runtime::WorkspaceRuntimeSource` 读取缓存，不阻塞也不执行 Git。
  daemon 在组合根安装一个共享的 `filesystem::workspace_runtime::WorkspaceRuntime`，并注入它使用的
  `LocalCheckout` 与 `LocalForge`；缓存本身只依赖 Git 与 Forge 端口
  （[ADR-068](../decisions/workspace/adr-068-workspace-runtime-summaries.md)、
  [ADR-1190](../decisions/workspace/adr-1190-workspace-runtime-through-ports.md)）。
- 当前 PR 的完整结果由运行时缓存持有。后台轮询和 `checkout.pr.status.request` 在同一处更新目录摘要与推送，
  主动查询在返回前写入。首次加载面板可以传 `preferCached: true`，按规范化目录、分支、HEAD 和远端匹配，
  复用未失效且不足 30 秒的成功结果或共用正在读取的结果。手动刷新、重连、操作后重新查询和未传该字段的
  旧客户端直接查询 Forge。相同结果的提前刷新不推迟后台轮询。成功写入使旧观测失效，较早开始的读取
  不能覆盖新结果。临时错误保留同一 Git 身份下的上次成功摘要，确认没有 PR 则清除
  （[ADR-1129](../decisions/workspace/adr-1129-shared-checkout-pr-status.md)）。
- 缓存按规范化 cwd 最多保留 1024 项。Git 与 Forge 各最多两个后台 worker，按 FIFO 读取；超过 5 秒
  无人请求的排队任务跳过，没有读者时不刷新
  （[ADR-068](../decisions/workspace/adr-068-workspace-runtime-summaries.md)）。
- 刷新间隔按 cwd 指数退避：Git 从 2 秒到 30 秒，Forge 从 30 秒到 120 秒，结果未变就翻倍，变化即
  回到起点；Git 身份变化同时重置 Forge
  （[ADR-068](../decisions/workspace/adr-068-workspace-runtime-summaries.md) 2026-11-07 修订、
  [ADR-217](../decisions/workspace/adr-217-event-driven-workspace-runtime.md)）。
- 当前分支在 `origin` 上的跟踪引用（`refs/remotes/origin/<分支>`）移动而 Git 身份未变时，即本机推送或
  fetch 到别人的推送，PR 的头提交和检查随之变化：Forge 距上一次读取满 30 秒即再读一次（上一次读取
  已超过 30 秒的条目，例如空闲退避中的条目，立即读取），之后从 30 秒重新退避。已显示的 PR 保留到
  新的读取完成。跟踪引用的提交取自侧边栏已有的那次 `for-each-ref`，不依赖分支是否配置了上游；
  只跟随 `origin`，推送到其他远端不触发。
- 只有改变已发布事实的读取（或首次完成）才唤醒，并且只通知 `Directory::workspace_changes`。
  checkout 事实不唤醒 Agent 目录或 Hub 投影
  （[ADR-217](../decisions/workspace/adr-217-event-driven-workspace-runtime.md)）。
- 仅 macOS 用 `FSEvents` 把缓存条目标记为 dirty；全部根路径都被监视的条目，Git 轮询上限放宽到
  5 分钟。其他平台只轮询，上限保持 30 秒。侧边栏 Git 读取使用 `--no-optional-locks`，自身不写仓库
  （[ADR-217](../decisions/workspace/adr-217-event-driven-workspace-runtime.md)）。

## Agent 的 Workspace 标识

- 归属某个 Workspace 的 Agent，其原生进程环境里有 `AIT_WORKSPACE_ID`，值为该 Workspace 的 id；
  不归属任何 Workspace 时该变量被删除。Agent 用它调用 `workspace_rename`、`workspace_archive`
  等作用于自身 Workspace 的 MCP 工具（[ADR-344](../decisions/workspace/adr-344-agent-workspace-id-environment.md)）。
- 运行时在每次创建、恢复、BTW 侧会话与 rewind 启动前，由 `provider::service::agent_manager::confinement`
  按记录的 `workspaceId` 写入 `AgentSessionSpec.workspace_id`，不随 Agent 持久化；adapter 在会话进程上
  调用 `provider_native::workspace::export`，宿主的值优先于调用方的环境覆盖
  （[ADR-344](../decisions/workspace/adr-344-agent-workspace-id-environment.md)）。
- 该变量只用于定位，不是凭据：MCP 调用仍按凭据（主机凭据下再加 `X-Ait-Agent-Id`）鉴别调用者。

## 轮次检查点

LayerFS 工作树中的轮次把结束时的文件存成检查点，并记在 Timeline 的 `ait/turn-changes` 条目里
（[轮次规格](turn.md#文件改动)）。Host 以 feature `workspace-turn-checkpoints-v1` 声明下面两个请求
（[ADR-1278](../decisions/workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md)）：

- `workspace.turn.rewind.request`（`workspaceId`、`commit`）把整个 checkout 的文件换成检查点中的内容，包括 Git 忽略的文件；
  `HEAD`、分支和对话不变，暂存区在 `HEAD` 未变时恢复到当时的内容，否则重置为 `HEAD`。执行前先保存当前文件，保存失败就不替换。使用这个 checkout 的任何 Workspace 有轮次在运行时返回
  `workspace_busy`；空闲的原生会话先关闭，由下一条输入恢复。终端或脚本仍占用目录时返回错误，Ait 不结束它们。
- `workspace.turn.fork.request`（`sourceWorkspaceId`、`commit`、可选 `branchName` 与 `title`）建立新的 LayerFS 工作树和 Workspace：
  文件取自检查点，新分支从来源当前的 `HEAD` 开始。分支名缺省为来源分支名加 `-fork`，重名时加后缀。
  新 Workspace 沿用来源的 Project、写入限制、基础分支和等待信任的状态，随后启动 setup；登记失败时移除工作树和新分支。
- 只读、已归档的 Workspace 和 super workspace 都拒绝；在 super workspace 目录本身运行的轮次没有检查点。
  检查点属于来源工作树，工作树删除后不能再使用。
- 客户端在这一轮的改动卡片展开后显示「回滚文件到此轮」和「从此轮分叉工作区」；没有声明 feature、没有写入权限、只读的时间线
  或没有检查点的轮次不显示。回滚先确认，分叉成功后打开新 Workspace。

## 沙箱

- 隔离级别有两个，都不新增 Workspace kind：`worktree_writes` 只用于新建的 worktree 或隔离目录，`read_only` 只用于
  已有目录；错配由 metadata 以业务错误拒绝。创建请求在对应 source 的 `sandbox` 字段上携带级别
  （[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- 记录与描述符把 `worktree_writes` 写在 `sandbox`，把 `read_only` 写成 `readOnly: true`，缺省时都不
  序列化。已发布的 daemon 和客户端把 `sandbox` 解析为封闭枚举，新取值会让整份 Registry 或 Workspace
  列表解析失败，所以不能给 `sandbox` 增加取值；新增级别沿用 `domain::workspace::sandbox::split`
  的做法（[ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- 只有 macOS/Linux 且装有 metadata 的 daemon 声明 `workspace-sandbox-v1` 和 `workspace-readonly-v1`。
  其他平台上，带 sandbox 的创建在任何 Git 操作和记录写入前就被 metadata 拒绝
  （[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)、
  [ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- MCP `workspace_create` 的 `isolation` 只接受 `local`、`worktree`、`sandboxed-worktree`、`readonly`；
  未知值，或 `local`、`readonly` 搭配 worktree 参数，返回 `InvalidMessage`
  （[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- 只读 Workspace 与同一目录上的普通 Workspace 共用 `cwd`，只能按 id 进入：`workspace.open`
  按目录复用或恢复 Workspace 时跳过它
  （[ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- 每次创建、恢复或 rewind 原生进程前，`provider::service::agent_manager::confinement` 从 Registry
  重新推导 confinement（优先 `worktreeRoot`），不随 Agent 持久化。Registry 读取失败或适配器未声明
  `supports_write_confinement` 时拒绝启动；目前声明支持的有 Claude Code、Codex、Pi、Oh My Pi、
  OpenCode、MiniMax Code、Antigravity（[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-311](../decisions/providers/adr-311-antigravity-worktree-sandbox.md)）。
- `provider_native::sandbox::command` 构造平台命令，适配器配置完命令后用 `sandbox::spawn` 启动。
  macOS 用 `/usr/bin/sandbox-exec -p` 加内联 profile，Linux 用 `/usr/bin/bwrap`（需支持
  `--disable-userns`），其他平台返回 `Unavailable`。Linux 的 `--die-with-parent` 绑定创建进程的
  线程。daemon 用[常驻线程](../../crates/provider/native/src/sandbox/linux/launcher.rs)启动
  bubblewrap，避免 Tokio 回收空闲线程时中断会话，同时保留 daemon 退出时的进程清理。
  任何失败都不退化为不受限运行（[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)）。
- 沙箱化进程还禁止读取 daemon 数据目录，包括 `local-api.token`、Bot 与 Hub 凭据和 Timeline 数据库；
  `worktrees`、`uploads`、`agents/provider-images` 与 `notepads` 四个用户内容子树保持可读，隐藏树内的可写目录也
  自动可读。daemon 把数据目录注入 `AgentManager`。
  [读取限制](../../crates/domain/src/workspace/sandbox.rs)在进程启动时生效，升级后须由新 daemon 重新启动已有 Agent。
  macOS 追加 `file-read*` 拒绝与例外放行，Linux 用
  `--tmpfs` 或 `--ro-bind /dev/null` 遮盖其余条目，隐藏区域中的符号链接使启动失败
  （[ADR-1143](../decisions/workspace/adr-1143-sandbox-daemon-state-read-boundary.md)）。
- `domain::workspace::sandbox::WritePolicy::worktree` 允许写 worktree、私有与公共 Git 目录，并保持
  `.git` 指针、公共 `config`/`hooks`/`config.worktree`、私有 `config.worktree` 与 `commondir` 只读。
  公共目录的 `worktrees` 与 `modules` 整体只读，因为其他检出的配置、hooks 与 `commondir` 指针在那里；
  自身私有 Git 目录在其中重新开放，后端按“保护、重新开放、再保护其中条目”的顺序生效。Provider 配置文件
  另行保护（[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)）。
- 隔离目录的 `worktree_writes` 用 `WritePolicy::isolated_directory`：只开放副本，原目录与其他副本保持只读；
  副本根目录的 `.git` 不可写，子目录中的仓库不受此保护
  （[ADR-1281](../decisions/workspace/adr-1281-layerfs-isolated-directory-workspaces.md)）。
- `WritePolicy::read_only` 不开放任何项目位置，并保护 Workspace 根，使它在共享临时目录或 Provider
  状态目录内时仍然只读；严格位于根之内的 Provider 状态目录、`TMPDIR` 和前缀重新开放，与根相等的
  位置保持只读。后端还要阻止重命名根的祖先目录（macOS 以 `literal` 拒绝，Linux 绑定为挂载点）。
  Provider 状态目录和临时目录的可写范围与沙箱化 worktree 相同
  （[ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)）。
- 只读 Workspace 中的 MCP 调用者只能使用只读工具、写 daemon 协作记录的工具，以及作用于自身
  Workspace 内 Agent 的工具；终端、脚本、Workspace 与 Schedule 的创建和修改被拒绝，Provider 查询工具
  不能指定 `cwd`。沙箱化 worktree 和
  只读 Workspace 的调用者都不能调用其他主机。两者都按调用者 Agent 判断：注入的 Agent 令牌确定调用者，
  主机凭据下由 `X-Ait-Agent-Id` 指明，不是权限边界
  （[ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)、
  [ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)）。
- 受限会话中 Codex sandbox 固定为 `danger-full-access`，Claude Code 合并 `sandbox.enabled: false`，
  Antigravity 传入 `--settings {"enableTerminalSandbox":false}`，以避免嵌套沙箱失败；写入边界由外层沙箱提供
  （[ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)、
  [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)、
  [ADR-311](../decisions/providers/adr-311-antigravity-worktree-sandbox.md)）。

## Workspace 记事本

每个 Workspace 有且只有一份记事本：daemon 数据目录下的一个 Markdown 文件，不在检出目录中；人和 Agent 读写的是同一个文件
（[ADR-296](../decisions/workspace/adr-296-workspace-notepad.md)、[ADR-297](../decisions/workspace/adr-297-notepad-file-in-data-directory.md)）。

- 文件为 `<data-dir>/notepads/<Workspace ID>/notepad.md`（ID 中小写字母、数字、`_`、`-` 以外的字节写作 `%XX`），经
  `model::workspace::notepad::NotepadStore` 注入，由 `persistence` 的 `FileNotepadStore` 实现。它不进入 Git，不受重置和沙箱写入限制影响。
  缺失时第一次读取会创建空文件。0.4.0 不再访问检出目录中的 `.ait-notebook.md`。
  要导入旧正文，请先在 0.3.30 中打开对应 Workspace 的记事本。
  Workspace 归档期间记事本保留但不可经 `workspace.notepad.*` 读写，恢复后内容仍在；Workspace 记录被移除时删除它的目录。
- 文件的内容就是记事本的全部状态：`revision` 是由正文算出的不透明字符串，`updatedAt` 是文件的修改时间。
- `workspace.notepad.get.request` 与 `workspace.notepad.write.request` 归 `metadata` 的 `notepad` 能力组，只接受未归档的 Workspace，
  否则返回 `WorkspaceNotFound`。`get` 返回 `path`、`directory`、`revision`、`text` 与 `updatedAt`；文件大于 1 MiB 或不是 UTF-8 时失败。
- `write` 的 `replace`（默认）要求 `expected` 等于当前 `revision`（记事本为空时可省略），允许空文本；`append` 在末尾追加一段并由服务端写入
  `[作者 · 时间]`，不需要 `expected`。修订号不符或写入后超过 256 KiB 返回 `accepted: false`、`error` 与当前 `revision`。
  写入以临时文件加重命名完成，重命名前发现文件已被别人改动时按新的内容重新决定。
- 作者为可选的 `author`，缺省为 `user`，只用于 `append` 的署名；MCP 层按凭据填写，主机凭据下取 `X-Ait-Agent-Id`，只是说明而不是身份证明。
- 访客按 Workspace 分享使用这两个方法，请求中的 `author` 被移除；访客的 `fs.explorer.request`、`fs.file.subscribe.request` 与
  `fs.file.write.request` 还可以把所分享 Workspace 的记事本目录作为 `cwd`。Bot 作用域内两个工具总是可用，受限于外部对话的调用者除外，
  见 [Bot 规格](bot.md#工具分组与模式上限)；工具见 [MCP 手册](../operations/mcp.md#workspace-记事本)。
- 客户端提供一个由 `experimentalFeatures` 开关保护的 `notebook` Workspace tab，每个 Workspace 最多一个，tab 布局保留在客户端。
  它用 `get` 取得记事本文件的位置，然后用与打开文件相同的文件面板打开它：实时更新、带条件的保存、冲突提示和 Markdown 预览都来自文件面板。
  Web 与桌面端默认进入编辑，原生移动端的文件面板没有编辑器，只显示渲染后的预览。主机没有 `workspaceNotepad` 特性时提示需要更新主机。

## 存储占用

Host 按请求测量每个未归档 Workspace 的目录占用，客户端在主机设置的“存储”分区按大小列出并从列表归档
（[ADR-1195](../decisions/workspace/adr-1195-workspace-storage-usage.md)）。

- `workspace.storage.scan.request` 启动一次扫描，`workspace.storage.get.request` 只读取；参数都是空对象，都立即返回同一份快照：
  `state`（`idle`、`scanning`、`complete`）、`startedAt`、`completedAt` 与 `entries`。已有扫描在运行时 `scan` 不再启动，返回正在
  运行的那一次；没有未归档的 Workspace 时直接返回 `complete`。两个方法归 `metadata` 的 `worktrees` 能力组，由独立的
  `WorkspaceStorage` 服务实现：它自己持有登记表与托管 worktree 的句柄，不等待创建 worktree 时持有的 `Worktrees` 锁。
- 每个条目对应扫描开始时未归档的一个 Workspace，按登记顺序排列：`workspaceId`、`path`（`worktreeRoot`，没有时为 `cwd`；
  Git checkout 的路径是解析后的根目录，可能与 `workspaceDirectory` 不同）、`reclaimPath`、`status`（`pending`、`measured`、
  `missing`、`failed`）、仅在 `measured` 时存在的 `bytes`，以及 `truncated`。扫描开始后归档的 Workspace 仍留在快照里，由客户端
  按自己的 Workspace 列表过滤。
- `reclaimPath` 是归档会删除的目录，来自归档使用的同一个归属判断（`archive_ownership` 的根目录）；归档从不删除文件时为 `null`
  （用户自己的 checkout、自建的 worktree 或普通目录）。托管 worktree 是它自己的目录，与 `path` 逐字节相同；super workspace 以及
  `cwd` 在 super workspace 目录之内的 Workspace 是整个 super workspace 目录，后者因此是 `path` 的上级目录，即使 super workspace
  记录本身已经归档、不在快照里。归档会删除同一个目录的条目带有相同的字符串，客户端据此分组，不访问文件系统；几条记录对同一个
  会被删除的目录写法不同（例如经过符号链接）时，它们的 `path` 也统一成其中第一条的写法，只在同一次扫描内保证一致。它不保证归档这一个
  Workspace 就释放空间：目录在最后一个引用它的未归档 Workspace 归档之后才删除（见[登记与生命周期](#登记与生命周期)）。
  协议要求这个字段必须出现，缺失的条目被客户端拒绝，避免把“缺字段”读成“文件会保留”。
- 测量口径与 `du` 相同：Unix 上累加已分配的块（`st_blocks × 512`），硬链接的文件只计一次，不跟随目录之下的符号链接
  （`path` 自身是链接时解析），不进入其他文件系统，读不出的子目录跳过；其他平台累加文件长度。APFS 上的写时复制克隆按完整
  大小计入，删除后实际释放的空间可能更少。一个目录最多访问 4,000,000 个条目，超出时 `truncated: true`，`bytes` 是下限。
  文件存放在共享去重存储中的 worktree 不遍历：`LocalDirectoryMeter` 先调用 `SharedWorkspaceStorage::workspace_usage` 取得逻辑
  字节数与所属存储池 `sharedPool`，不在共享存储中或查询失败时才遍历。扫描同时在阻塞线程中收集每个存储池的 `physicalBytes`、
  `logicalBytes`、`storedBytes`、`reusableBytes`、`activeWorkspaces` 与 `needsCompact`，随快照的 `sharedPools` 返回；没有存储池时
  省略，已无未归档 Workspace 时仍报告待压缩的空闲存储池
  （[ADR-1279](../decisions/workspace/adr-1279-layerfs-storage-usage-and-compaction.md)）。
- 共享存储目前由 LayerFS 工作树后端实现，这一点只有 `crates/filesystem` 知道。`domain`、`model`、`metadata`、协议、SDK 与客户端
  用共享存储与存储池命名；存储池 ID 只用于请求过滤和分组，不显示给用户。适配器把 `compact` 与 `doctor` 的失败原文写入日志，
  再去掉后端的错误前缀；仍含后端名称、Store 或其 ID 的体检消息不返回，客户端改用通用提示。`compact` 失败只返回
  `project_io`。产品界面中只有主机设置的 Git worktree 实现下拉框写出 LayerFS。
- 多个 Workspace 共用同一个 `path` 时只遍历一次，各条目报告同一个值；一个 `path` 在另一个之内（在 super workspace 目录里
  打开的 Workspace）时两个条目各自报告完整大小。汇总因此不能对各行求和：按不同的路径计数，并去掉位于另一个路径之内的。
- 遍历在 `Runtime::tasks` 跟踪的阻塞线程上进行，同时最多 4 个目录，不占短任务额度，期间不持有任何服务锁；`get` 不取任务
  额度，`scan` 只在读取登记表和归属时排队一个额度。`workspace.storage.compact.request` 与
  `workspace.storage.doctor.request`（可选 `{ pool?: string }`）也在 `Runtime::tasks` 跟踪的阻塞线程上运行，不占用短任务
  额度；`compact` 在服务内串行执行，成功后同步更新快照中的 `sharedPools`。daemon 排空时遍历在 256 个条目之内停止，
  快照停在 `scanning`。结果只保存在内存里：daemon 重启后回到 `idle`，不写盘，也不发事件，客户端在 `scanning` 期间轮询 `get`。
- 四个方法的访客目标都是 `HostOperator`，只有整机操作者可用，按 Workspace 或 Project 分享的访客看不到所有 Workspace 的路径和大小。
  不新增 `features` 字符串：客户端在 `get`/`scan` 都被声明且自己不是受限访客时得出 `workspaceStorage`，在 `compact`/`doctor`
  都被声明且不是受限访客时额外得出 `workspaceStorageMaintenance`；主机没有声明 `get`/`scan` 时提示更新主机，受限访客看到的说明见
  本节最后一条。SDK 把它们放在拆分连接的第五条连接上，因为前四条已用满每条连接 64 个能力的预算。没有对应的 MCP 工具。
- 客户端的“存储”分区（`/settings/hosts/<serverId>/storage`）进入时读取上一次结果，点击后才开始扫描，扫描期间每秒读取一次。
  当快照包含 `sharedPools` 时，页面顶部展示 **共享工作区存储** 卡片，对比逻辑总大小、实际磁盘占用、去重节省空间与可回收
  空间，并提供“压缩回收空间”与“健康检查”按钮及结果反馈；带有 `sharedPool` 的工作区行标注共享存储提示，说明归档单个工作区
  不会立即释放整份逻辑大小，需要压缩来回收空间。列表从大到小排列，尚在测量的排在其后，目录不存在或读不出的排在最后；归档
  不会删除文件的行照常列出并标明。
- 这个页面上的每一次归档都先确认一次，不沿用侧边栏“干净的 worktree 直接归档”的规则：行被归档后下面的行上移，第二次点击会落在
  另一个 Workspace 上，所以单行归档的确认以 Workspace 名称为标题，并写明会删除的目录与释放的大小，不删除文件时也确认。扫描期间
  大小陆续到达会让行重新排序，这期间选择与批量归档不可用，单行归档仍然可用，因此一次不结束的扫描不会挡住归档。一次归档进行中
  不再开始另一次。
- 批量归档只确认一次，然后逐个发送 `workspace.archive.request`，因为每条连接的请求队列容不下一次突发，失败的行保持选中。
  `reclaimPath` 为 `null` 的行先发送：先归档外层的托管 worktree 时它仍被里面的 Workspace 引用而保留，之后再没有 Workspace 会
  删除它。出于同样的原因，里面的 Workspace 归档失败后，外层的行不再发送，与失败的行一起报告为未归档。
- 客户端按“会删除哪些目录”来措辞，不按大小：一个 `reclaimPath` 在所有引用它的 Workspace（同一 `reclaimPath` 或 `path` 在其内的
  行，以及扫描之后才出现、`workspaceDirectory` 在其内的 Workspace）都被选中时算作删除。目录没有测出大小时仍然说明会删除、大小
  未知；被截断或只测到其中一部分时写成“超过”。扫描时不存在（`missing`）的目录不计入释放的大小，但仍然提示：归档时它若已经
  回来（例如扫描期间拔掉的磁盘），Host 照样删除。未提交的更改对所有可能被删除的目录提示，不看 Workspace 的种类。
- “不会删除任何文件”只在 `reclaimPath` 为 `null` 时说，因为那是 Host 自己的归属判断。客户端认为目录仍被其他 Workspace 占用时
  只说“只要这些 Workspace 还在其中，目录就保留，否则归档会删除它”，不作保证（单行归档列出它们的名字，批量归档列出这些目录）：客户端按文本比较路径，Host 按
  解析后的路径和自己的登记表判断，两者可以不一致（经符号链接打开的 Workspace 实际位于目录之外，或另一个客户端刚归档了最后
  一个占用者），而且不一致时 Host 会删除。
- 提交是否保留取决于它在哪里：worktree 里分支上的提交留在所属的仓库，未推送的也不算丢失；游离 HEAD 上的提交在 worktree 删除
  后没有引用，确认因此只对“分支上的提交”作保证。`local_checkout` 是自带 `.git` 的独立仓库，它在会被删除的目录里时，确认写明它
  连同全部提交一并删除，包括从未推送的。会被删除的目录不只是这一行自己的 worktree 时（打开在 super workspace 目录上的普通
  Workspace、`path` 在 `reclaimPath` 之下的行，或里面还有别的 checkout 的 worktree），确认写明目录里的所有内容都会删除，包括
  每个 worktree 及其未提交的更改和克隆在其中的仓库及其提交，因为客户端看不到其他成员的更改，也看不到没有作为 Workspace 打开的
  内容。super workspace 自己的行在这句之后再接侧边栏的文案，列出成员项目。隔离目录的行写明尚未写回原目录的改动会丢失。
- 按 Project 或 Workspace 分享的访客看到“仅整机操作者可见”的说明而不是“更新主机”；客户端的 Workspace 列表尚未加载完时不显示
  “没有 Workspace”，扫描之后新增的 Workspace 以一行提示说明需要重新计算。

## 定时任务归属

- 新建任务必须提供 `workspaceId`，已绑定的 `workspaceId` 不能改成另一个。目标变更由宿主的
  `schedule::ports::Runner::resolve` 校验归属，运行期间修改目标返回 `schedule_running`
  （[ADR-138](../decisions/workspace/adr-138-workspace-owned-schedules.md)、
  [任务手册](../operations/schedules.md)）。
- [订阅额度接力](../operations/schedules.md#订阅额度接力)必须绑定已有 Agent 的一次限额中断，
  使用一次性触发时间。同一中断至多有一条未结束的预约，不能改发其他 Agent 或转换成周期任务。
  客户端默认在预计恢复时间上加两分钟，自定义时间直接使用。等待期间原中断失效时删除预约，
  触发后仍由 Provider 在输入准入时复核。接力结算后从列表移除，调度器下次检查时清除记录。
  清理失败时重试，重启时先处理和报告中断的运行。普通计划和原会话的历史保留
  （[ADR-1034](../decisions/workspace/adr-1034-quota-resume.md)）。
- 已绑定的新 Agent 任务在现有 Workspace 的实际目录中创建 Agent，不创建 Workspace 或 worktree。
  `archiveOnFinish` 只归档该次新建的 Agent，所属 Workspace 不被归档；只有旧版未绑定任务保留
  创建并归档独立 Workspace 的分支（[ADR-138](../decisions/workspace/adr-138-workspace-owned-schedules.md)、
  [任务手册](../operations/schedules.md)）。
- 每次运行结算写盘后（含打开存储时记为失败的中断运行）调用 `schedule::ports::Runner::settled`；worker 启动时对仍保留的 15 分钟内结束的运行再调用一次，
  弥补关闭或崩溃前未送达的报告，观察者按运行 id 去重。daemon 据此向 Workspace Bot
  提交运行结果通知（[ADR-271](../decisions/bot/adr-271-bot-notification-inbox-and-wake-turns.md) 第 13 节）。
