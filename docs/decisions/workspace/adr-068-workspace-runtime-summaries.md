---
id: ADR-068
status: accepted
date: 2026-10-02
paths:
  - crates/filesystem
  - crates/metadata
  - apps/mobile
---

# ADR-068：Workspace 侧边栏运行时摘要

状态说明：Accepted；刷新间隔与唤醒规则于 2026-11-07 修订，见决策中标注修订的条目；macOS 文件事件、
专用唤醒信号与合并 Git 读取见 [ADR-217](adr-217-event-driven-workspace-runtime.md)。

后续修订：[ADR-104](adr-104-filesystem-model-collaboration.md) 将 `WorkspaceRuntimeSource` 移入 `model::workspace::runtime`（快照类型现位于
`domain::workspace::runtime`），[ADR-113](adr-113-filesystem-capability-groups.md) 将 `filesystem::local::workspace_runtime` 改为
`filesystem::workspace_runtime`；决策中的 metadata 端口与模块路径以此为准。

后续修订：[ADR-1190](adr-1190-workspace-runtime-through-ports.md) 将实现改名为 `WorkspaceRuntime`，只经 Git 与 Forge 端口读取，
`LocalCheckout` 和 `LocalForge` 由 daemon 组合根注入。

修订说明（2026-12-07）：2026-11-07 修订条目中“未改变 Git 身份的 Forge 事件最多约 125 秒才出现”不再包括推送：
当前分支在 `origin` 上的跟踪引用移动时，Forge 距上一次读取满 30 秒即再读并重新退避；只发生在网页上的事件
（创建或合并 PR、评审）仍按原间隔轮询，除非远端分支随之移动或删除并被下一次后台 fetch 取回。现状见 [Workspace 规格](../../architecture/workspace.md)。

## 背景

Paseo 的 workspace 行已经支持增删行数、分支、PR/MR 合并状态和 CI 检查结果。Ait 的
目录投影一直省略 `diffStat`、`gitRuntime`、`githubRuntime`，因此现有 UI 没有可显示的数据。
直接在每次目录订阅轮询中运行 Git 或 Forge CLI，会阻塞目录读取并重复请求远端。

另一个状态问题出现在客户端仍持有旧 Agent turn 时：workspace 目录已经返回较新的
`done` 状态，侧边栏仍无条件回退到旧 Agent 的 `running`，切换 workspace 也不能清除标记。
空闲的原生会话投影还省略 `activeTurn`，没有明确传达旧 turn 已结束。

## 决策

- 在 `metadata` 定义消费方拥有的 `WorkspaceRuntimeSource` 只读 port，以及 Git、
  Forge 和 diff 摘要类型。目录服务只读取缓存、映射现有 DTO；domain 不依赖 Git/CLI。
- `filesystem::local::workspace_runtime` 实现 port，复用 `LocalCheckout` 和
  `LocalForge`。`daemon` 在组合根安装一个共享实例，跨连接和目录 clone 合并读取。
- 按规范化 cwd 缓存最多 1024 个目录。同一列表的同一 cwd 只投影一次。Git 和 Forge
  各最多两个后台 worker，按队列顺序读取；不阻塞目录订阅轮询。超过 5 秒无人请求的排队
  任务跳过；没有读者时不启动周期性刷新。
- （2026-11-07 修订）刷新间隔按 cwd 指数退避：Git 从 2 秒、Forge 从 30 秒起，每次读取
  结果未变就翻倍，上限分别为 30 秒和 120 秒；结果一旦变化即回到起始间隔，Git 身份
  改变时 Forge 也重置。只有读取改变了缓存事实（或首次完成）才唤醒共享的目录
  `Changes`。原实现每次读取完成都唤醒，导致 Workspace/Agent 目录与 Hub 重新投影、
  再次排入到期读取，几十个 workspace 时两个 Git worker 持续满载并每秒启动数十个
  `git` 进程。代价是长期空闲的 checkout 在外部编辑后最多约 35 秒（30 秒上限加 5 秒
  目录审计）才更新侧边栏；未改变 Git 身份的 Forge 事件（网页上创建/合并 PR、评审、
  `gh auth login`）在长期稳定后最多约 125 秒才出现，此前约为 35 秒。
- Git 使用比较基点到工作树的 `--numstat -z`，包含已提交、暂存和未暂存改动。与右侧
  base diff 复用同一比较引用选择规则：未限定的基准分支优先使用 origin 跟踪引用，
  fetch 到合并结果后即可清除已合入的统计，不要求本地 main 同步移动。无比较
  分支时回退到 HEAD；unborn checkout 也支持。未跟踪文件按有界流读取计算文本行数，
  共享既有 4 MiB 预算，使用 `memchr` 的 SIMD 计数；二进制不计文本行数。
- 复用现有 Forge 平台识别、CLI 登录、超时和错误分类。分支、remote 或 HEAD 改变时
  清除旧 PR/MR，并拒绝旧身份的在途查询结果；临时网络失败保留同一身份的成功结果。
  无 CLI、未登录或无 remote 时保留本地 Git 信息，不虚构 change request。
- 快照、创建/打开响应与 `workspace.update` 使用现有协议和目录 sequence。明确返回
  nullable runtime 字段，让不存在/被删除的 Git 信息能够清除客户端旧值；不把刷新时间
  写入目录比较值，避免无事实变化时产生重复事件。
- 原生会话空闲时明确投影 `activeTurn: null`。客户端回退 Agent activity 时检查进入时间：
  已有同一时刻或更新的 workspace `done` 状态就结束旧标记；新 Agent 活动仍可覆盖前一轮
  的完成状态。缺少时间的旧协议维持原有回退行为。

## 后果与验证

没有新增凭证存储、目录写入或 Git 修改操作。冷缓存先返回 workspace 元数据，再由现有
订阅推送 runtime 摘要；Forge 信息可能滞后一个缓存周期。升级 server 可补齐摘要与空闲
turn 投影，旧 activity 的客户端收敛修复需要同步构建客户端。

验证范围、运行命令及 Test coverage 见[实施报告](../../archive/reports/workspace/workspace-sidebar-runtime.md)。
