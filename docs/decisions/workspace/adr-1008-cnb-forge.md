---
id: ADR-1008
status: accepted
date: 2026-12-09
amends:
  - workspace/adr-066-gitlab-forge.md
paths:
  - crates/filesystem
  - crates/api
  - crates/domain
  - crates/bot
  - packages/protocol
  - packages/client
  - apps/mobile
---

# ADR-1008：通过 cnb CLI 支持 CNB Forge

## 背景

Ait 已有 GitHub 与 GitLab 两个 forge adapter（[ADR-066](adr-066-gitlab-forge.md)）。CNB
（cnb.cool 与自建实例）是团队实际使用的第三个代码托管平台，它的 `cnb` CLI 提供
pulls、issues、members、build 与 users 模块命令，认证保存在本机登录态里。

CNB 与前两个平台的差异决定了不能照搬现有子模块：

- CLI 的模块命令即使请求失败也以 0 退出，失败只体现在响应的 `status` 字段里。
- 编号、评论与审查 id 都是字符串，协议里的数字 id 需要自己派生。
- 变更请求页面是 `/-/pulls/<n>`，与 GitHub 的 `/pull/<n>`、GitLab 的
  `/-/merge_requests/<n>` 都不同。
- 没有自动合并 API，只有流水线里的 `git:auto-merge` 步骤。
- 检查没有数字 id，构建由 commit status 的日志 URL 里的构建 sn 标识。

## 决策

- 仍由 `filesystem::local::forge` 实现现有 `ForgeRuntime` port，新增 `cnb` 子模块，不新增
  能力组，不把 CLI 或平台规则移入 domain。认证复用 Host 上 `cnb` CLI 的登录态，daemon
  不保存 token。
- `cnb.cool` 直接选择 adapter；未知域名在 `gh`／`glab` 探测之后执行
  `cnb status --host <host>`。该命令恒以 0 退出，因此按输出文本判定是否已登录，同时接受
  中文与英文两种提示。环境变量里的 token（`CNB_TOKEN` 等）会让该命令对任何 host 都报告
  已登录，而它实际只访问 `CNB_API_ENDPOINT` 指向的实例：adapter 再探测一个不可能登录的
  host `cnb.invalid`，若它也报告已登录，则只接受与 `CNB_API_ENDPOINT` 同 host 的域名；
  第二次探测失败时同样不接受。探测沿用 ADR-066 的 5 秒超时、128 个 host 的进程内缓存与
  失败结果 30 秒重试。
- `cnb` 模块命令没有 `--host` 参数。CLI 自己依次按 checkout 任意 remote 的 host、
  `CNB_API_ENDPOINT`、最近一次保存的登录选择实例，因此可能访问到 origin 以外的实例。
  adapter 每次调用都把 `GIT_DIR` 指向非仓库以隐藏 remote，并在 daemon 自己的
  `CNB_API_ENDPOINT` 不是目标 host 时把它设为 `https://api.<host>`，同时显式传
  `--repo <project_path>`。目标 host 没有登录时 CLI 仍会回退到最近一次登录，所以读到的
  变更请求必须满足 `base.repo.web_url` 的 host 等于目标 host，否则按未登录处理。
- CLI 没有可用登录时以非 0 退出并只输出中文提示；提示中含 `cnb login` 的失败按未登录
  分类。
- 每次请求都带 `--verbose` 取响应信封，并按信封的 `status` 分类失败（401 未登录、403 禁止、
  404 不存在），不依赖退出码；`merged: false` 的 200 响应同样按拒绝处理。用户输入通过独立
  argv 传递，不拼接 shell。
- 状态、搜索、创建、合并、讨论、检查详情与跟随读取投影到现有中立协议。`forgeSpecific`
  携带 CNB 自己的 `mergeableState`、`blockedOn`、`isWip`、`ban`、`checksState`、`buildSn`
  与 `buildUrl`，客户端据此推导合并能力，不从 CI 结果推断可合并性。
- 自动合并：CNB 没有对应 API，adapter 恒返回 `Invalid` 并指向流水线的 `git:auto-merge`。
  `can_write` 对 CNB 返回“不支持”，写权限由跟随读取用 `cnb members list-all-members`
  判定；这次读取失败只让作者权限保持未确认，不使整次读取失败。
- 检查详情：协议需要数字 id，因此用 32 位 FNV-1a 摘要把构建 sn 与 stage id 变成稳定的
  数字 id；详情按变更请求编号解析（`change_request_number`，或把 `check_run_id` 当编号）。
- checkout：`origin` 上的 `refs/pull/<n>/head` 优先，源分支 ref 回退；head 仓库与 base
  仓库不同即视为 fork，标记为不可信 setup 来源并给出 push remote。
- 协议与客户端：manifest 增加 `cnb` 定义（`changeRequestAbbrev` 为 `PR`、`iconKind` 为
  `cnb`、`cloudHosts` 为 `cnb.cool`、登录命令 `cnb login --host`）；daemon 用独立的
  `forge-cnb-v1` 公布，客户端的 `forgeProviders` 接受 `forge-gitlab-v1` 或
  `forge-cnb-v1`，因此只认识其中一个标记的旧客户端行为不变。
- Bot 跟随（[ADR-287](../bot/adr-287-ticket-pull-request-follow-and-answers.md)）的引用解析
  接受 `/-/pulls/<n>`，未登录提示同时列出 `cnb status --host`。

## 使用与后果

在运行 Ait server 的 Host 上安装 `cnb`，并执行 `cnb login`（自建实例用
`cnb login --host <host>`）。自建 host 未登录或 CLI 不可用时无法完成平台识别，返回
`no_remote`；已识别的平台可以显示 `cli_missing` / `unauthenticated` 状态。

已知边界：

- 没有自动合并；客户端只提供直接合并，且要求 CNB 自己报告的
  `mergeable_state`／`blocked_on`／`is_wip`／`ban` 全部允许。
- 评论没有单条锚点，时间线与跟随条目的链接指向变更请求页面。
- 变更请求列表不能按源分支过滤：当前分支的变更请求先在最近更新的 100 条里找；仓库
  超过一页且其中没有打开的匹配项时，再读最多 3 页打开的变更请求。来自 fork 的变更请求
  只在本地分支跟踪 origin 以外的 remote（即该变更请求的 checkout）时才算当前分支的。
- 评论与审查列表按时间升序分页，跟随读取从最后一页往前取最新的条目；待提交（pending）
  与已撤销（dismissed）的审查不进入跟随条目。
- 变更请求列表没有服务端关键字过滤：Issue 用 `--keyword` 搜索，PR 由 daemon 按标题、正文
  与编号过滤，带关键字时按最近更新每页读 100 条、最多 3 页，更早的条目搜不到；列表也不
  提供增删行数、变更文件数与头像。
- 客户端不显示“Open checks”入口：没有确认到 CNB 的检查页 URL 形状。

验证范围：离线的伪 `cnb` 子进程回归测试，以及对真实仓库 `ait-app/ait-server` 的只读读取
（状态、搜索、讨论、跟随读取、检查详情与 checkout 解析）。公开仓库
`cnb/skills/cnb-skill` 的 #816（17 个审查、40 条行内评论）确认了：行内评论不出现在普通
评论列表里，评论与审查按时间升序分页，可合并的变更请求报告 `blocked_on: "unblocked"`。
实例选择用只含伪造登录的临时 `HOME` 对 CLI 1.18.1 验证。未验证：创建与合并等写操作、
自建实例、pending 与 dismissed 审查的真实样本、代理与 SSO 部署。
