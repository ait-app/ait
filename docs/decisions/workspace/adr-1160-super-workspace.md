---
id: ADR-1160
status: accepted
date: 2026-12-21
amends:
  - workspace/adr-060-workspace-create-worktree.md
  - workspace/adr-130-workspace-methods-owned-by-metadata.md
paths:
  - crates/domain/src/workspace
  - crates/model/src/workspace/worktrees.rs
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/metadata/src/worktrees/service/worktrees.rs
  - crates/metadata/src/worktrees/service/worktrees
  - crates/metadata/src/directory
  - crates/metadata/src/automation
  - crates/api/src/capabilities.rs
  - crates/api/src/guest/policy
  - crates/provider/runtime/src/rpc/agent_execution/workspace_creation.rs
  - packages/protocol/src/super-workspace.ts
  - apps/mobile/src/screens/new-workspace
---

# ADR-1160：跨多个 Project 的 super workspace

- 关系：在 [ADR-060](adr-060-workspace-create-worktree.md) 的统一创建入口上增加第三种来源；directory 与
  worktree 来源不变。归档时“仍有未归档 Workspace 引用就不删除 checkout”的规则
  （[ADR-130](adr-130-workspace-methods-owned-by-metadata.md)）扩展到整个 super workspace 目录。
- 后续修订：[ADR-1235](adr-1235-super-workspace-members.md) 让成员可以在创建之后加入和移除（加入时接着已有的
  同名分支），合成 Project 只在名下有未归档的 Workspace 时登记为活动，客户端不再把它列为项目。
  第 3、4、12、14 条按该 ADR 理解。

## 背景

一个任务经常要同时改几个仓库，例如协议、服务端和客户端各在一个仓库。此前一个 Workspace 只对应一个目录或
一个 checkout：要么让 Agent 在其中一个仓库里启动、再靠绝对路径去改别的仓库的主 checkout，要么手工在某个
目录下给每个仓库建 worktree 再把它登记成目录 Workspace，归档时还得自己清理。

## 决策

### 建模

1. super workspace 不新增 Workspace `kind`。记录仍是 `kind: directory`，`cwd` 是托管根目录下新建的目录，
   另加可选的 `superWorkspace.members`，每个成员记下所属 Project、目录名、checkout 根、主仓库根、分支和
   基础分支。描述符同样保持 `workspaceKind: "directory"`，另加可选的 `superWorkspace`。原因与
   [ADR-340](adr-340-read-only-workspace-isolation.md) 第 4 条相同：已发布的 daemon 与客户端把 `kind`
   解析为封闭枚举，新取值会让旧 daemon 整份 Registry 加载失败、旧客户端整份 Workspace 列表解析失败。
   代价是旧客户端把它显示为普通目录 Workspace；降级到旧 daemon 后，记录一经重写就丢失成员信息，
   该目录不再随归档清理。
2. 目录布局为 `<data-dir>/worktrees/<name>/<成员名>`。托管根目录的第一层原本只有仓库哈希目录（base36，
   不含连字符）和以点开头的内部目录，所以 super workspace 的目录名必须含连字符且不以点开头，两类目录只凭
   名字就能区分。`<name>` 取请求的 `worktreeSlug`，缺省时与 worktree 一样随机生成，不含连字符时加
   `super-` 前缀。这个名字同时是每个成员的分支名，所以它在托管根目录下已被占用、或在任一成员仓库里
   不能再建成本地分支（同名分支已存在，或存在 `<name>/…` 这样的分支）时，依次尝试数字后缀，直到两处
   都空闲。目录用“创建即占用”分配，两次并发创建不会共用一个目录。
3. 成员目录名取该 Project 仓库根目录的名字，按不区分大小写比较，重名时加 `-2`、`-3`。每个成员都从各自
   仓库的默认基准新建一个与目录同名的分支，所以同一个 super workspace 在各仓库里的分支同名。名字已被
   占用时该成员创建失败，不会接着已有分支继续：归档保留分支，重用名字不应把旧工作带进新的 Workspace。
4. 每台 Host 有一个合成 Project 承载全部 super workspace：`projectKey` 固定为 `ait-super-workspace`，
   `kind: non_git`。它的根目录是托管根目录下专用的空目录 `.super-workspaces`，不是托管根目录本身：
   Project 分享让访客可达 Project 根目录之下的全部路径（[ADR-1048](../daemon/adr-1048-share-permissions.md)），
   以托管根目录为根就等于把这台 Host 的所有托管 worktree 一起分享出去。因此客户端只按 `projectKey` 识别
   这个 Project，不依赖它的根路径。目录服务按根目录复用或刷新 Project 时保留这个 key；
   这个 Project 不能作为 worktree 或成员的来源，也不承载目录 Workspace：directory 来源按 `projectId` 选中它、
   或按它的根目录解析到它时，以 `invalid_request` 拒绝。它名下还有未归档的 Workspace 时，
   `project.remove.request` 返回 `accepted: false` 并说明原因：移除 Project 只归档记录、不动磁盘文件，
   会让这些目录和成员 worktree 失去归属。全部归档后可以移除，下一次创建 super workspace 时重新登记。

### 创建

5. `workspace.create.request` 接受 `source.kind: "super_workspace"`，带 1 到 16 个互不相同的 `projectIds`
   和可选的 `worktreeSlug`。未知或已归档的 Project、不在 Git 仓库中的 Project、两个 Project 指向同一个
   仓库、选中合成 Project 自身，都在创建目录和改动任何仓库之前拒绝，错误码沿用 worktree 来源的
   `unknown_project`、`archived_project`、`not_git_repository` 和 `invalid_request`。
6. 成员逐个执行 `git worktree add`（沿用 Host 的工作树子命令设置），全部成功后才登记 Workspace。任何
   一步失败，包括登记失败，都移除整个目录、注销已建成员，并删除为它们新建的分支，包括失败的那个成员
   自己已经建出的分支（分支上已有别处到达不了的提交时保留）；回滚本身失败时返回单独的回滚错误，
   不报告创建成功。Registry 在记录落盘之后才
   通知观察者，观察者失败时记录已经存在，此时不回滚，创建按成功返回。创建回执、幂等重放和
   `workspaceId` 预留与 ADR-060 相同。
7. Host 以 feature `workspace-super-v1` 声明这项能力，客户端只在声明时提供该类型并发送该来源。
   `WorktreeProvisioning::create_super` 有默认实现，返回 `unsupported_capability`，没有托管 worktree
   适配器的宿主不需要改动。
8. 同一请求创建的初始 Agent 在新建的 Workspace 目录中启动，忽略草稿里的 `cwd`：创建之前目录还不存在，
   客户端只能填某个成员 Project 的根目录。

### Setup 与 teardown

9. `worktree.setup` 与 `worktree.teardown` 按成员执行：读取每个成员 checkout 里的 `ait.json`，在该成员的
   目录中运行，分支、checkout 路径和源仓库等变量取该成员的值。super workspace 目录自身不属于任何仓库，
   其中的 `ait.json` 不执行。整个 Workspace 仍只分配一个端口。
10. 两个阶段对每个成员都只有一次机会：teardown 之后 checkout 就被删除；setup 没有针对已信任 Workspace
    的重跑入口。所以某个成员的 `ait.json` 读不出来时只跳过它自己，其余成员照常执行，结束后把这个配置
    错误作为本次的失败原因报告（此时其他成员若也失败，teardown 的那条错误只写入日志）；没有任何成员
    可执行时直接返回配置错误。运行时一个成员在自己第一条失败的命令处停止，其余成员照常执行，最终报告
    第一处失败；取消则停止全部。

### 归档

11. 清理的所有权单位是整个 super workspace 目录，不是单个成员。`cwd` 落在这个目录之内的任何 Workspace
    （包括用户把某个成员目录单独打开而登记的 Workspace）归档时都按目录判断：目录内已没有未归档的
    Workspace 时才移除目录，并对每个成员的仓库注销 worktree；此时运行的 teardown 取 super workspace 的
    记录，所以每个成员的 teardown 都会执行。成员分支不删除。
12. `workspace.worktree.archive.request` 以 `scope: worktree` 指向 super workspace 目录之内的路径时拒绝：
    成员不能脱离它所在的 super workspace 单独移除。

### 访客

13. Project 分享的访客请求 `super_workspace` 来源时返回 `forbidden`，因为它跨越 Project；整台 Host 的分享
    不受限。访客对项目配置文件的保护覆盖这台 Host 上每个 super workspace 的每个成员 checkout，不论
    super workspace 属于哪个 Project、是否已归档：访客可以经由另一个 Project 的 Workspace 到达成员目录，
    而目录移除之前成员的 teardown 仍会执行。Project 分享的访客也不能归档位于其他 Project 的
    super workspace 目录之内的 Workspace，因为那可能移除整个目录并执行其他成员的 teardown。

### 客户端

14. 合成 Project 在侧边栏、设置、命令中心和任务板中排在其他 Project 之前，并且不作为新建 Workspace、
    定时任务或 GitHub Bot 仓库的来源。它的根目录是空的内部目录，所以客户端不打开它、不把它列为推荐
    路径，Project 设置页也不读写其中的 `ait.json`。归档 super workspace 每次都要求确认，见下面的缺口。

## 已知缺口

- super workspace 的 `cwd` 不是 Git 仓库，所以没有 Git 面板、diff 统计和变更请求状态。需要这些界面时，
  把成员目录单独打开为 Workspace；它与 super workspace 共用 checkout，归档规则见第 11 条。
- 描述符不携带成员是否有未提交改动或未推送提交，客户端无法像 worktree 那样只在有风险时提示，
  因此每次归档都确认。
- 没有沙箱化或只读变体：`sandbox` 与 `readOnly` 仍只用于 worktree 与 directory 来源。
- MCP `workspace_create` 不支持这个来源。
- 归档并移除目录后不能恢复：`workspace.recovery` 只重建单个托管 worktree，目录内的 Workspace（包括单独
  打开的成员）都报告为不可恢复。成员分支仍留在各自仓库里，可以重新检出。
- daemon 在创建中途被终止时，已建的目录和成员没有记录，启动时也不会清理，需要手工移除。
