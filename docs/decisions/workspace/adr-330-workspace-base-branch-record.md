---
id: ADR-330
status: accepted
date: 2026-12-01
amends:
  - workspace/adr-083-reset-workspace-to-origin-default.md
  - workspace/adr-324-checkout-status-push-from-runtime-cache.md
paths:
  - crates/filesystem
  - bins/daemon
  - crates/metadata
  - crates/domain
  - packages/protocol
  - packages/client
  - apps/mobile
---

# ADR-330：Workspace 的基础分支记录在 worktree 的 Git 目录中

- 关系：修订 [ADR-083](adr-083-reset-workspace-to-origin-default.md) 第 3 条的重置目标；
  扩展 [ADR-324](adr-324-checkout-status-push-from-runtime-cache.md) 第 2 条的报告条件。
- 关联：[ADR-060](adr-060-workspace-create-worktree.md)、[ADR-217](adr-217-event-driven-workspace-runtime.md)、
  [ADR-304](adr-304-workspace-git-control-grouped-panel-and-rebase.md)
- 修订说明（2026-12-12）：第 6 条的“Git 面板在摘要下增加‘基础分支’一行”不再适用。基础分支在变更面板的仓库行选择，
  排在当前分支选择器之后；Git 面板只在摘要里显示它。现状见 [Workspace 规格](../../architecture/workspace.md#git-操作与重置)。

## 背景

创建 Workspace 时选择的分支只决定新分支从哪里开始。创建时的比较基准写进了 Workspace 记录的 `base_branch`，
但只有归档恢复读取它。checkout 状态的 `baseRef`、侧边栏计数、提交历史、默认 diff、本地合并、PR 目标和重置
都取仓库默认分支（`origin/HEAD`，否则本地 `main`／`master`，否则当前分支）。

从 `develop` 或发布分支创建的 Workspace 因此显示相对 `main` 的差异，PR 开向 `main`，重置也回到 `main`。
唯一能改变它的是 `git remote set-head`，对仓库的所有 Workspace 同时生效。

## 决策

1. 基础分支是 worktree 的属性，记在该 checkout 私有 Git 目录（`git rev-parse --absolute-git-dir`）下的
   `ait-base` 文件中，内容是一个短分支名。考虑过另外两个位置：
   - 分支级 Git 配置（`branch.<name>.ait-base`，与 `ait-reset-at` 同类）随 `git branch -m` 迁移，但 Agent 在
     Workspace 内 `git checkout -b` 之后新分支没有记录，又回到默认分支；每次侧边栏读取还要多启动一个 `git config`。
   - Workspace 记录归 `metadata`，而 checkout 方法按 `cwd` 寻址、归 `filesystem`（ADR-130）。状态读取要跨 crate
     查记录，不属于任何 Workspace 的 checkout 也用不上。

   文件读取不启动进程，侧边栏摘要本来就取得了这个目录；worktree 删除时文件随目录消失；macOS 上运行时缓存监视
   这个目录，写入之后立即重新读取，其他平台等下一次退避轮询。

2. 记录只保存 checkout 适配器接受的保守字符集内的分支名。缺失、过长或不合法的内容按没有记录处理，回到默认分支，
   所以已有的 worktree 行为不变。记录的分支在本地和 `origin` 都不存在时同样被忽略：发布分支合并后被删除很常见，
   不值得让状态、历史和 diff 在用户改选之前全部报错。记录本身保留，分支重新出现后恢复生效。
3. 创建时写入记录：
   - 新建分支：解析到的本地分支或 `origin` 分支。标签、提交和其他远端上的分支不记录。
   - PR／MR 检出：其目标分支。
   - 检出已有分支：不记录，沿用默认分支；该分支已被别处检出而另建副本时记录原分支。
   - 归档恢复：按 Workspace 记录的 `base_branch` 重新写入，因为旧 worktree 的 Git 目录已经删除。
     为此创建结果单独带回所记录的分支，登记时优先于比较基准保存：PR／MR 检出的比较基准是目标提交，
     检出已有分支的比较基准是该分支自身，两者都不能当作基础分支写回。本决策之前登记的记录保存的是比较基准，
     恢复时只有它解析为另一个分支才写入。
   - 目录型 Workspace：新建分支时写入，检出已有分支时清除，记录跟随该目录最近一次由 Ait 发起的分支操作。
4. 读取记录的位置：checkout 状态、侧边栏摘要、提交历史、未指定基准的 diff 与本地合并、未指定目标的 PR 创建、重置。
   请求显式传入的 `baseRef` 仍然优先。PR 创建不把当前分支自身当作目标；记录的分支只在本地存在时拒绝并点名该分支，
   不改开向默认分支。
5. 重置落在生效的基础分支上。该分支只在本地存在、`origin` 上没有时，重置在任何本地改动之前拒绝，不回退到默认分支：
   确认提示写的是这个分支，悄悄换成另一个分支会丢弃用户没有同意丢弃的内容。没有记录或记录按第 2 条被忽略时，
   状态显示的就是默认分支，重置仍是 ADR-083 的默认分支。
6. 新增 `checkout.set_base.request`（`cwd`、`baseRef`、可选的 `workspaceId`）。它接受本地或 `origin` 分支的名字或引用，
   分支必须存在；客户端按公布的方法列表判断支持（`checkoutSetBase`）。带 `workspaceId` 时，登记在该目录的 Workspace
   记录的 `base_branch` 一并改写：worktree 里的文件是 Git 读取使用的那一份，Workspace 记录是持久的那一份，
   归档恢复和下面的补写都以它为准。Workspace 不存在、已归档或登记在别的目录时，在写入任何一份之前拒绝。Git 面板在摘要下增加“基础分支”一行，打开由宿主筛选的分支页。
   分连接模式下该方法走第 5 条连接：文件连接的 hello 已经用满 64 个能力。
7. 运行时缓存在基础分支变化时也报告 checkout 变化。只比较计数不够：新旧基础分支可能指向同一个提交。
8. daemon 启动时为没有记录的托管 worktree 补写：未归档、由服务端拥有、Workspace 记录保存了可用基础分支的 worktree，
   把该分支写进它的 Git 目录。本决策之前创建的 Workspace 由此取得创建时选择的分支，记录丢失的 worktree 也由此恢复。
   保存的是提交、标签或 worktree 自己的分支时跳过；旧版本把分支以外的起点按原样保存成裸名字，
   所以裸名字要先确认此刻是本地或 `origin` 分支。补写从 worktree 的 `.git` 指针文件读出 Git 目录，
   只对裸名字启动 Git，因此每次启动都执行，不设一次性标记。它在服务组合阶段同步执行，所以只读常规文件
   （放在那里的 FIFO 会让 daemon 无法启动），并且只接受反向指回该 worktree 的 Git 目录：改写过的 `.git`
   指针不能把写入引到别处。

## 后果与验证

- 本决策之前创建的 Workspace 中，保存值不可用的仍与默认分支比较，需要在 Git 面板里选一次：按原样检出已有分支的，
  以及 2026-11-28（#883）之后检出的 GitHub PR（保存的是目标提交）。此前检出的 PR、GitLab MR 和已检出分支的副本
  保存的是分支名，会被补写。
- 不经客户端直接改写 worktree 里的文件不会进入 Workspace 记录，归档再恢复会回到记录里的基础分支。
- 文件写入成功而 Workspace 记录未能保存时（记录同时被归档、移走，或登记表写入失败），请求报错并说明 checkout
  已经改用新分支；状态显示新分支，归档再恢复则回到记录里的旧值。
- 记录的分支只在本地存在、`origin` 上没有时，状态与比较照常，重置和 PR 创建被拒绝并点名该分支。
- 主 checkout 的记录不随手动切换分支变化，切到别的分支后仍与记录的分支比较，直到再次选择。

`crates/filesystem` 的测试覆盖记录的读写与非法内容、各创建方式与恢复写入的记录、状态／历史／diff／摘要／合并使用记录、
分支消失后回到默认分支、
记录随改名和新分支保留且不影响同仓库的其他 worktree、重置到记录的分支及 `origin` 缺少该分支时不改动本地、
PR 目标取记录、只有基础分支变化时的缓存报告、改写 Workspace 记录及其拒绝条件，以及已有 worktree 的补写与跳过条件。
`bins/daemon` 的进程测试用真实二进制验证选定的基础分支写入 Workspace 记录，并在重启后补写回 worktree。
客户端测试覆盖方法路由、能力开关、面板行与分支页。
