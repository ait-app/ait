---
id: ADR-1236
status: accepted
date: 2026-12-25
amends:
  - workspace/adr-1160-super-workspace.md
paths:
  - crates/domain/src/workspace
  - crates/model/src/workspace/worktrees.rs
  - crates/filesystem/src/git/local/worktrees.rs
  - crates/metadata/src/worktrees
  - crates/metadata/src/automation
  - crates/api/src/capabilities.rs
  - crates/api/src/guest/policy
  - packages/protocol/src/super-workspace.ts
  - apps/mobile/src/screens/workspace
---

# ADR-1236：super workspace 的成员可以增删，合成 Project 只在有 Workspace 时存在

- 关系：修订 [ADR-1160](adr-1160-super-workspace.md)。第 3 条“成员不会接着已有分支继续”只对创建成立，
  向已有 super workspace 加入成员时改为检出同名分支；第 4 条的合成 Project 不再长期登记；第 12 条
  “成员不能脱离它所在的 super workspace 单独移除”只约束 `workspace.worktree.archive.request`，
  成员改由本 ADR 的请求移除；第 14 条的客户端呈现相应收窄。其余条目不变。

## 背景

ADR-1160 的 super workspace 在创建时定下成员，之后不能更改。任务做到一半才发现还要改另一个仓库时，只能
归档重建，或者手工在目录里再加一个 worktree：记录不知道它，它的 setup 与 teardown 不执行，归档时也不会从
仓库注销。成员列表其实已经记在 Workspace 记录上，缺的是修改它的入口。

承载 super workspace 的合成 Project 则一经登记就留在项目列表里。最后一个 super workspace 归档之后，
侧边栏和项目设置里仍有一个空的 “Super Workspaces”。它不是用户添加的项目，没有可配置的内容，也不能作为
新建工作的来源，和普通 Project 排在一起只会让人以为它是一个项目。

## 决策

### 成员列表

1. 成员列表就是 super workspace 的配置，唯一来源仍是 Workspace 记录上的 `superWorkspace.members`，
   不另设配置文件：setup、teardown、归档清理和访客保护都已经从这份记录推导，第二份清单只会与它不一致。
2. 修改走两个请求，`workspace.member.add.request` 与 `workspace.member.remove.request`，各带
   `workspaceId` 和 `projectId`，一次只改一个成员，各自原子。没有采用“提交整份期望列表”的形式：一次请求
   里有多处 Git 操作时，部分失败既不能干净回滚，也说不清记录应该停在哪一步。结果与
   `workspace.worktree.create` 同形（`workspace`、`error`、`errorCode`），成功后照常发布
   `workspace.update`。Host 以 feature `workspace-super-members-v1` 声明。
3. 同一个 Workspace 同一时刻只处理一个成员变更，期间到达的第二个以 `invalid_request` 拒绝，否则一次变更
   的 setup 或 teardown 会落在另一次的中间。变更一经受理就不随发起它的连接断开而中止。
4. 加入成员沿用创建时的检查（未归档的 Git Project、不是合成 Project、不与已有成员同仓库、至多 16 个）
   和目录命名规则。分支仍取 super workspace 目录的名字，使各成员分支同名这一点不变：仓库里没有这个分支时
   从默认基准新建；已经有时检出它，被别处检出时以 `branch_already_checked_out` 拒绝。创建时不接着已有
   分支，是因为新 Workspace 不应带入旧工作，而且可以换一个目录名避开；加入成员时目录名已经固定，同名分支
   最常见的来历正是这个成员先前被移除，接着它继续才能把成员加回来。失败时移除这次建出的 checkout，
   只删除这次新建的分支。
5. 记录落盘之后只为新成员启动 setup，其余成员不重跑；setup 失败不撤销加入，与创建一致。
6. 移除成员的顺序是：执行该成员的 teardown（尽力而为，失败只记日志），删除它的 checkout 并从仓库注销，
   再把它从记录里去掉。checkout 删除失败时记录不变并返回错误；checkout 已经不在不算错误，所以中途失败后
   可以重试。分支保留，与归档一致。未提交的改动随 checkout 一起删除，请求本身不检查，由客户端每次确认。
7. 以下情况在动磁盘之前拒绝：移除最后一个成员（应当归档整个 Workspace）；成员目录之内还有另一个未归档的
   Workspace（先归档它，否则它会失去目录）；这个 Workspace 的 setup 还在运行（setup 同一时刻只运行一次，
   也不能在成员自己的 setup 运行时删掉它）。Workspace 的 Agent 和终端不会因为成员变化而停止。
8. 只有所有者，以及以 `operate` 或 `collaborator` 角色分享整台 Host 的访客可以增删成员。整台 Host 分享的
   其他角色，以及 Project、Workspace 和 Agent 分享的访客得到 `forbidden`：成员是另一个 Project 的
   checkout，加入它就越过了所分享的范围，移除它会删掉磁盘上的工作。

### 合成 Project

9. 合成 Project 只在名下有未归档的 Workspace 时处于活动状态。一次归档使它名下不再有未归档的 Workspace 时，
   daemon 把这条 Project 记录归档；下一次创建 super workspace 时恢复同一条记录，`projectId`、自定义名称
   和它上面的分享都不变。归档而不是删除，是为了让已归档的 super workspace 仍能解析到自己的 Project，也避免
   每空一次就换一个标识。列表与事件不需要新规则：已归档的 Project 本来就不出现在 `project.list` 和
   `workspace.list` 里，归档这一变更对客户端就是 `project.update` 的 `remove`。
10. 这项检查与 super workspace 的创建在同一把锁内执行，不会出现 Workspace 登记在已归档 Project 之下的情况。
    重新打开一个已归档 super workspace 的目录走同一条路径，恢复的是它原来的 Project。daemon 启动时对已经
    为空的合成 Project 做同样的处理，覆盖旧版本留下的记录。
11. 客户端不把合成 Project 当作项目：它不出现在项目设置列表里，没有项目设置页，侧边栏的分组标题没有项目
    菜单；它只是 super workspace 的分组，名下没有 Workspace 时不显示（旧 daemon 仍会列出空的合成
    Project）。分组仍排在其他 Project 之前，标题上的新建入口仍打开选中 super workspace 类型的新建页。
    Workspace 设置页列出成员，并在 Host 声明 feature、在线且会话有权限时提供加入与移除。

## 已知缺口

- 移除成员不检查未提交的改动和未推送的提交，描述符也不携带这些事实，所以客户端每次都确认。
- 成员目录里正在运行的进程不会被停止；终端的当前目录落在被移除的成员里时，目录在它脚下消失。
- 创建在回复之后才启动 setup。紧接着创建回复加入的成员，自己的 setup 可能被跳过；daemon 记一条警告，
  成员保留。
- MCP 没有对应的工具。
- daemon 在加入成员中途被终止时，已建出的 checkout 没有记录，需要手工移除；在移除中途被终止时，
  记录可能仍列着一个 checkout 已经不在的成员，再移除一次即可。
- 历史记录里过去的会话仍以合成 Project 的名字标注所属项目。
