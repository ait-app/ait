---
id: ADR-321
status: accepted
date: 2026-11-11
amends:
  - bot/adr-139-workspace-bots-and-owned-channels.md
  - bot/adr-213-single-workspace-manager-bot.md
  - bot/adr-306-shared-bot-context-and-chat-reception.md
paths:
  - apps/mobile/src/bots
  - bins/daemon/src/host/bot.rs
  - crates/api
  - crates/bot
  - crates/domain/src/bot.rs
  - crates/filesystem/src/git/local/worktrees
  - packages/protocol/src/bot
---

# ADR-321：GitHub App Channel 执行冻结版本的 PR Review

- 状态：Accepted
- 日期：2026-11-11
- 后续修订：[ADR-322](adr-322-github-app-credential-setup.md) 支持导入 PEM 和发现仓库的安装；
  [ADR-323](adr-323-latest-github-review.md) 规定只运行最新 head 的审阅。

## 背景

Workspace Bot 需要服务多个 GitHub 仓库，并在 PR 评论中通过 `@bot review` 召唤，或在 PR
把 GitHub App 账号选为 reviewer 时自动执行 review。GitHub 事件由公网 webhook 到达，而
Bot 执行依赖本地 Project、Provider 隐藏会话和受 daemon 管理的 worktree。

事件接纳与执行之间可能经过排队，PR 分支也可能继续更新。若仅按分支名检出，模型实际审阅
的版本可能不同于触发事件；若评论和 reviewer 指派分别执行，同一版本还会重复计费和发言。

## 决策

每个 GitHub Channel 对应一个 GitHub App installation，并可包含多个 `repository -> projectId`
绑定。一个 Bot 可拥有多个 Channel，因此既支持一个 installation 下的多仓库，也支持多个
GitHub 组织或 installation。每个仓库单独配置允许触发 review 的 GitHub login。

公网入口由 center 为 Channel 签发，`ait-server` 校验 700 KiB 请求上限和 GitHub
`X-Hub-Signature-256` HMAC，再将原始 body 作为持久化 delivery 排队。Host 上线后，center 只通过
受限 service session 的 `bot.github.webhook.receive.request` 转发；daemon 按 workspace 和 Channel
重新解析并校验相同签名、installation、仓库和发送者允许列表。GitHub App private key 只保存环境
凭据引用；center 签发的 webhook secret 只保存于 server 与 Host 的私有 credential store，不写入
公开的 Bot Channel 记录。

创建 GitHub Channel 使用 `bot.channel.github.create.request`。`bot.channel.types` 的 `supported`
保持旧客户端可识别的列表；客户端在 Host 声明该方法时（`features.workspaceBotGithubSetup`）才显示
GitHub 入口。该方法与 Bot 配置方法共用独立的拆分连接，不占用原有四条连接的 64 个方法额度。center 原子签发 URL 和一次性显示的
secret；Host 成功持久化 Channel 与 secret 后才完成创建，失败则回收 center endpoint。删除 Channel
时 Host 同步回收 endpoint。center 以 GitHub delivery ID 做持久化去重和重试，daemon 继续以
`channel + repository + pull number + head SHA` 避免同一代码版本重复执行 review。

Channel 接纳三种触发：

- `issue_comment.created`，且 PR 评论包含 `@<app> review`；其后文本作为附加 review mandate。
- `pull_request.review_requested`，且 `requested_reviewer` 是当前 App bot。GitHub 目前不允许把 App
  bot 请求为 reviewer（接口返回成功但不添加），保留该触发以便 GitHub 日后支持。
- `pull_request.assigned`，且 `assignee` 是当前 App bot；为兼容也接受指向 PR 的 `issues.assigned`。

接纳时固定 PR 的 base/head SHA。幂等键为 `channel + repository + pull number + head SHA`；同一
head 先到的评论召唤或 reviewer 指派拥有该轮次，后续触发复用已有回执。新 head 会产生新的
review。

执行前由 metadata 的 `WorktreeProvisioning` 创建 daemon 管理的临时 Workspace。Review 会话
记录该 Workspace 为执行位置，并保留自己的 Provider 会话：它不使用 ADR-306 的 Bot 共享执行上下文，
既不等待也不阻塞该 Bot 在共享上下文中的轮次。GitHub 查询
和 Git fetch 都必须与接纳的 base/head SHA 一致，否则轮次失败，不审阅漂移后的代码。Provider
隐藏会话在临时 Workspace 中以只读 mandate 执行，并要求返回 summary 与可定位 finding 的
结构化 JSON；原生支持 output schema 的 Provider 同时使用 schema 约束，其余 Provider 使用同一
JSON prompt。无法核对冻结 diff 或解析审阅结果时，状态为结果无法确认。Bot 使用 GitHub pull-request review API 发布总评和 inline comments；行定位失效
导致 422 时降级为普通 PR 评论。投递成功后归档临时 Workspace。执行准备失败也在 PR 留下安全
的失败说明。

## 结果

- GitHub App 权限至少需要读取 metadata/pull requests，以及写 pull requests/issues；订阅 Issue
  comments 与 Pull request 事件。PR 代码由 Host 已登录的 GitHub CLI 和 Project remote 拉取，
  不使用 installation token，因此 Host 账号需能读取绑定仓库。
- review 会话不是 Bot 的管理会话：它使用独立的 reviewer 指令（只保留 Workspace memory），自己读取
  冻结检出；新建会话时要求严格 MCP 配置，Codex 同时关闭继承插件和 ChatGPT Apps。环境无法满足该
  配置时审阅停止。被拒绝 MCP 的会话会移除 `ait` 的工具预授权。
- 每个 PR 维护一份持久状态记录（`ReviewStatus`，按 channel + 仓库 + PR），新状态追加到记录中，
  渲染时为过期状态加删除线。Channel worker 按隐藏标记查找或创建评论并整体 PATCH，接近长度上限时续写
  新评论。GitHub 的 `pull_request.synchronize` 只更新已有状态。旧 head 的审阅仍能完成。
  失败与结果无法确认也追加到同一份记录。
- 冻结的是 head：base 分支在接纳后前进时，只要求接纳时的 base 仍是该分支的祖先，比较基准不变。
- 发布区分「GitHub 未处理」（限流、401、连接失败，可安全重试）与结果不明的失败（不重试、投递记为
  uncertain）；结果无法确认的 review 也在 PR 留言。
- App private key 是多行 PEM：Host 只对该引用接受换行（`Credentials::resolve_key`），其他凭据
  仍拒绝控制字符，避免进入 HTTP 头。
- GitHub App installation 是 Channel 的账号身份；同一 daemon 不允许两个启用 Channel 同时
  占用同一个 installation。
- daemon 不暴露无需 token 的 GitHub HTTP 入口；center 是唯一公网入口，并以平台签名认证、持久化
  队列和受限 Host service session 形成两段信任边界。
- Bot 不 merge、approve、request changes、push 或修改 checkout；后续若增加这些能力，需要新的
  显式授权与决策。
- 临时 Workspace 与冻结 SHA 扩展了 Bot、worktree 和 API 的边界，故由本 ADR 记录并在文档索引
  中公开。
