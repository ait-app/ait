---
id: ADR-324
status: accepted
date: 2026-11-29
amends:
  - workspace/adr-069-background-git-fetch.md
  - workspace/adr-217-event-driven-workspace-runtime.md
paths:
  - crates/filesystem
  - bins/daemon
---

# ADR-324：Workspace 运行时缓存的变化触发 checkout 状态推送，并携带 PR 状态

- 关系：扩展 [ADR-069](adr-069-background-git-fetch.md) 第 4 条的推送来源与负载；
  [ADR-217](adr-217-event-driven-workspace-runtime.md) 的缓存读取规则不变，只增加一个变化报告出口。
- 后续修订：[ADR-330](adr-330-workspace-base-branch-record.md) 把基础分支的变化加入第 2 条的报告条件。
- 后续修订：[ADR-1129](adr-1129-shared-checkout-pr-status.md) 将第 3、4 条的观测与报告规则扩展到前台 PR 查询。
- 修订说明（2026-12-07）：第 5 条的 60 秒最短间隔现在只约束轮次结束；缓存报告的本地变化距同一目录的上一次
  读取 5 秒后即读取。此前干净目录中的编辑、轮次中的提交要等满一分钟才到达 Git 控件，变更面板在这期间按过期的
  `isDirty` 选错比较方式。“后果”中“再受 60 秒最短间隔约束”与“本地变化每目录每分钟至多一次”随之过期；
  推送之后 Forge 也不再等完退避。现状见 [Workspace 规格](../../architecture/workspace.md)。
- 修订说明（2026-12-25）：第 7 条所说“客户端按 workspace 登记的目录寻址查询缓存”并不逐字成立。客户端在会话存储边界
  去掉目录的末尾分隔符并统一为正斜杠，登记的目录却可以带末尾分隔符，这类 Workspace 的推送因此一直存进没有界面读取的
  缓存项。事件中的目录仍是读取方的写法，改由客户端的缓存键统一写法。现状见 [Workspace 规格](../../architecture/workspace.md)。

## 背景

Git 主按钮、分组面板和 PR 面板读取 `checkout.status` 与 `checkout.pr.status`。客户端对这两份结果不设过期时间，
只在收到 `checkout.status.update`、重连或在界面内执行 Git 操作后刷新。daemon 只在两个时机推送：后台 fetch 之后
（每 180 秒，ADR-069）和 Agent 轮次结束时（每目录至多每分钟一次）。推送从不携带 PR 状态，客户端处理 `prStatus` 的分支
从未执行过。

因此在界面之外创建的 PR、CI 结果、评审和合并不会到达 Git 控件，轮次之外的提交最迟要等下一次 fetch。
侧边栏却是新的：Workspace 运行时缓存（ADR-068、ADR-217）已经按文件事件和退避轮询读取同一批 Git 与 Forge 事实，
只是结果不通向 checkout 状态。同一个 workspace 的侧边栏徽标与 Git 控件于是长期不一致。

## 决策

1. 运行时缓存把已经读到的变化报告给 checkout 状态发布者，不新增任何轮询。报告出口是
   `filesystem::git::service::git_fetch::changes::CheckoutChanges`，按目录合并，daemon 组合时把同一个句柄交给
   `LocalWorkspaceRuntime` 和 `GitFetch`。报告只登记目录和已编码的 PR 负载，缓存 worker 不等待随后的 Git 读取。
2. Git 事实在 HEAD 或 checkout 状态所含的事实（分支、远端、脏状态、领先与落后计数）变化时报告；
   diff 行数统计随每次编辑变化，不在其内。
3. PR 在成功的 Forge 读取与上一次成功读取不同时报告。比较的是完整读取结果，而不是侧边栏投影：投影不含 head SHA
   和 Forge 专属字段，而它们是 checkout 状态的使用方要显示的。比较时忽略检查的耗时：运行中的检查按读取时刻计算耗时，
   每次读取都不同，否则 CI 运行期间的每次轮询都会被当作变化。失败的读取不报告，客户端保留上次看到的 PR。
4. 每个缓存条目的首次读取不报告。开始读取的客户端自己请求状态，重连的客户端会让缓存失效后重新请求。
   首次 Forge 读取失败也算首次读取：此后第一次成功的读取照常报告，因为客户端自己的那次请求很可能同样失败了。
5. 发布者为被报告的目录读取本地状态并发布 `checkout.status.update`。本地变化与轮次结束共用每目录 60 秒的最短间隔；
   PR 变化立即读取：只有与上一次不同的 Forge 读取才会报告，本身很少发生，而提交刚占用过这一分钟的读取时，
   再等会让 PR 控件在创建 PR 之后继续过期。
6. 有 PR 变化的事件在负载中嵌套 `prStatus`，形状与 `checkout.pr.status.response` 的负载相同，并带空的 `requestId`：
   已发布的客户端用该响应的 schema 校验嵌套负载，缺少这个字段会丢弃整条事件。负载由报告方用 Forge 的编码生成，
   Git 能力组只转发它，因而不引用 Forge 的类型。状态与 PR 分别去重；没有新 PR 的事件不带 `prStatus`，
   客户端保留已有的 PR 状态。
7. 事件中的目录使用读取方给出的写法，而不是缓存键的规范化路径。客户端按 workspace 登记的目录寻址查询缓存，
   两者在符号链接路径下不同。
8. 后台 fetch 与本地状态读取会并发读取同一个 checkout。发布者给每次读取在开始时编号，开始得更早的读取不能覆盖
   已发布的较新状态；这样的读取或失败的读取所带的 PR 仍随已知的最新状态发布。该目录还没有发布过任何状态时，
   失败的读取所带的 PR 被丢弃，要等 PR 再次变化才会推送。

## 后果与验证

PR 变化到达 Git 控件的延迟等于 Forge 轮询间隔（30 至 120 秒退避）。轮次之外的本地提交先经缓存读取
（macOS 文件事件约 2 秒，其他平台 2 至 30 秒退避），再受 60 秒最短间隔约束。没有目录订阅的 checkout 不刷新，
与后台 fetch 的激活条件一致。

代价是每次报告多一次完整的状态读取（约 20 个 Git 进程），本地变化每目录每分钟至多一次。
其中一部分是重复的：移动了远端引用的 fetch 之后，缓存报告的变化会让刚被 fetch 读过的 checkout 再读一次；
轮次中途报告过变化的 checkout 在轮次结束后还会读一次。结果相同的读取不发布事件。
Forge 读取本身的抖动也会被当作变化各报告一次：GitHub 在重新计算可合并性期间返回 `UNKNOWN`，GitLab 的审批或
流水线读取偶尔失败时读取仍然成功但内容残缺；这与客户端直接请求得到的结果相同。
同一个 checkout 被两种写法读取时，只按最近一次的写法推送。PR 时间线仍没有独立的推送，客户端在收到变化的
`prStatus` 时让它失效；这条路径此前存在但从未触发。协议没有新增字段，旧客户端无需升级。

`crates/filesystem` 的测试覆盖报告的合并与等待、首次读取与 diff 统计不报告、相同与失败的 Forge 读取不报告、
运行中检查的耗时不报告、首次失败之后的成功读取会报告、PR 立即读取而本地变化受间隔约束、未变化的 PR 不重复发布、
较早的读取不覆盖较新的状态；`bins/daemon` 的进程测试用真实二进制验证提交之后 WebSocket 收到带新 PR 的事件。
捕获的事件负载通过了客户端 `CheckoutStatusUpdateSchema` 的校验。
