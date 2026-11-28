# GitHub Bot PR Review

一个 Workspace Bot 可以创建多个 GitHub Channel；一个 Channel 对应一个 GitHub App
installation，并可绑定该 installation 中的多个仓库。每个仓库必须映射到 daemon 已登记的
Project。

## GitHub App

创建 GitHub App，并配置：

- Repository permissions：Metadata read、Pull requests read/write、Issues read/write（发布失败
  说明时使用 issue comment）。
- Subscribe to events：Issue comment、Pull request。PR 的 assign 属于 Pull request 事件。
- Webhook URL：创建 GitHub Channel 后由 Ait 界面返回的 center URL。必须配置为 GitHub App 的
  webhook：仓库级 webhook 的事件不带 `installation`，会被忽略。
- Webhook secret：与 URL 同时一次性显示；复制到 GitHub App 后妥善保存。

拉取 PR 代码不使用 App 的 installation token，而是使用 Host 上已登录的 GitHub CLI（`gh auth
login`）和 Project 的 git remote。该账号必须能读取每个绑定的仓库；私有仓库和来自 fork 的 PR 也
一样。

GitHub 不会自动重投失败的投递。center 暂时无法接收（例如 502、429）或 Host 离线超过 30 分钟时，
在 GitHub App 的 `Advanced → Recent Deliveries` 中手动 Redeliver；delivery ID 不变，center 会把
已失败的记录重新排队。

`ait-server` 原样验证请求体和 `X-Hub-Signature-256`，限制请求体为 700 KiB，并持久化 delivery；
Host 在线后通过受限 service session 接收事件并再次校验签名。无需把 daemon 暴露到公网。

在 GitHub App 设置复制 **Client ID**。App private key 和 webhook secret 都是秘密。

## Channel 配置

在 Bot 的 `Settings → Channels` 中添加 GitHub Channel。填写 Client ID，选择
**上传 .pem** 或 **粘贴 PEM**，再添加安装已授权的仓库及对应的 Host Project。为各仓库填写允许发起
review 的 GitHub login。

执行 review 的 Host 使用 App JWT 查询各仓库的 Installation ID 和 GitHub App slug。一个 Channel
的仓库须属于同一个安装。首次保存后界面会显示可用于 PR 评论的命令，例如 `@ait-bot review`。

私钥保存到 Host 的私有凭据目录，Channel 保存凭据引用。编辑已有 Channel 时可以保留或替换私钥。
支持 GitHub 下载的 PKCS#1 RSA PEM 以及 PKCS#8，大小上限为 16 KiB。

首次保存后，界面显示 center 签发的真实 webhook URL 和仅显示一次的 secret。复制二者并配置到
GitHub App；关闭结果页后不会再次返回 secret。重新打开设置时只显示私钥替换入口。

仍显示 Bot mention 的 Host 需要填 GitHub App 网址末尾的 slug，例如 `github.com/apps/ait-bot`
对应 `ait-bot`。更早的 Host 还需要数字 App ID、Installation ID 和环境变量引用。启动 daemon
前注入：

```sh
export AIT_SERVER_CREDENTIAL_GITHUB_APP_PRIVATE_KEY="$(cat app.private-key.pem)"
```

旧环境变量可以保留原有换行，也可以用字面 `\n` 表示换行。旧 Channel 可继续使用原引用。支持导入
私钥的 Host 通过 `bot.channel.github.configure.request` 接收 `clientId`、`privateKey` 和仓库绑定。
旧调用方继续使用 `bot.channel.github.create.request`。

同一 installation 在一个 daemon 中只能由一个未删除的 Channel 占用。需要连接其他组织或另一个
installation 时，在同一个 Bot 下创建另一个 Channel。

## 触发与结果

允许列表中的用户可以：

- 在 PR 评论 `@ait-review review`，后续文字会作为附加 review mandate；
- 把 PR assign 给 `ait-review[bot]`。

GitHub 不允许把 App 的 bot 账号请求为 reviewer：`requested_reviewers` 接口会返回成功但不添加
（2026-11-28 实测）。daemon 仍接受指向该 bot 的 `pull_request.review_requested`，以便 GitHub 日后
支持时直接生效。

review 会话使用独立的 reviewer 指令和 Workspace memory，按固定提交审阅本地检出。
会话使用严格的工具配置。Codex 的继承 MCP、插件和 ChatGPT Apps 在该会话中禁用。
Provider 无法接受所需工具配置时，审阅会话无法启动。

对于私有仓库，daemon 运行账号必须同时能调用已登录的 `gh` 和认证 Git remote。
使用 HTTPS remote 时，可通过 `gh auth setup-git` 为该账号配置 Git 凭据助手。

Bot 在接纳请求时从 GitHub 查询当前 base/head SHA，创建临时 worktree，返回 summary 与 inline findings，
确认发布结果后归档 worktree。同一 Channel 已接纳的 GitHub 投递重投时会被去重；同一提交的多个
请求共用一次审阅。被取消或因提交过期而跳过发布的审阅，在恢复到该提交后可以重新请求。每个 PR 只保留
最新提交的审阅任务。推送新提交后，旧任务取消，新任务由评论或指派触发。base 分支在接纳后继续前进时，只要冻结的 base 仍在 base 分支历史中，
就按接纳时的 `base...head` 审阅。head 必须与接纳时完全一致。

Bot 以带 inline finding 的 PR review 发布已确认的结果。无法读取冻结 diff、无法解析审阅结果或投递结果
无法确认时，状态评论会注明，推送新提交后可再次触发。
Bot 不会 merge、approve、request changes 或 push。

发布时遇到 GitHub 限流（429，或带 `Retry-After` / `x-ratelimit-remaining: 0` 的 403）、installation
token 被拒（401）或连接失败，Bot 按 GitHub 给出的等待时间重试，单次最多 5 次、每次最多等待 60 秒；
这些情况下 GitHub 尚未处理请求，不会重复发布。5xx 等结果不明的失败不重试。review 被 422 拒绝时
（常见于 inline 位置失效），先把 findings 并入正文重发 review，仍被拒绝才改为普通 PR 评论。
installation token 缓存 55 分钟。

## 状态评论

Bot 在 PR 上创建一条状态评论。每个提交有一段，每次变化追加一行，包含 emoji 和 UTC 时间。
已有状态行全部保留，失效时加删除线。推送新提交时，旧提交追加 ⏭️ 已过期。发布前会重新检查 PR
的 head，以免过期结果被发到 GitHub。

状态包括 📥 已请求、⏳ 已排队、📦 准备检出、🔍 审阅中、⏸️ 限流重试、✅ 已发布、❌ 失败、
⚠️ 结果无法确认和 🚫 已取消。发布时显示各级别的问题数量，以及 GitHub 返回的 review 链接。
审阅中会显示 Provider，以及本次运行选定的模型和推理档位。失败原因和无法确认的提示也追加到状态评论。
通过评论触发时，Bot 会给触发评论加 👀。

创建 Channel 时可选择审阅语言，默认英文，也可选简体中文。每次审阅启动时固定摘要、行内评论和
降级评论所用的语言。状态评论按 Channel 的当前语言渲染。daemon 重启后按隐藏标记或已保存的评论 ID 继续同步。评论达到 48 KiB 时折叠较早的提交，接近 60 KiB 时另起评论续写并互相链接。
更新最多每 3 秒合并一次。状态同步失败时，review 仍可发布。
