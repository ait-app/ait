# 分享

分享是 [Host](host.md) 的所有者把自己的一部分资源开放给其他账号：一个 [Workspace](workspace.md)、
一个 [Project](project.md)、一条 Agent 时间线或整台 Host。经分享连进来的连接是访客连接，来访的账号是访客。

分享涉及两方的记录。Host 保存“我分享了什么、分享给谁”，中心保存分享的身份、邀请和接受情况，并替访客转发连接。
Host 不信任中心的断言：每条访客连接在准入时都对照本机的设置再校验一遍。准入的生效规则见
[连接规格](connection.md#在线连接hub)。

## 标识

一条分享先后有两个标识，分属两方，容易混用：

- **`settingId`**：Host 在用户创建这条设置时生成的 UUID，编辑期间保持不变。中心按它记录撤销，
  所以被撤销的设置不会复活；重新分享得到的是一条新设置和新的 `settingId`。
- **`shareId`**：中心接受一条设置后分配的 UUID，由 Host 记下。访客连接、客户端的连接方式和访客创建的资源
  引用的都是它。还没有被中心接受的设置没有 `shareId`，也不放行任何人。

在 Host 本地，一条设置由资源种类、资源标识和群组三项唯一确定；不经群组的直接分享群组为空。
一次授权（grant）是 `shareId` 加来访账号的 `userId`：访客创建的 Agent 和终端按它归属，也按它清理。

## 层次

| 层             | 类型                                             | 位置                                                                                                                                 |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 范围与线路值   | `ShareScope`、`Published`、`Visitor`、`Audience` | [`model::share`](../../crates/model/src/share.rs)                                                                                    |
| 本机设置       | `Setting`、`ShareState`                          | [`api::shares::setting`](../../crates/api/src/shares/setting.rs)                                                                     |
| 设置簿与存储   | `Shares`                                         | [`api::shares`](../../crates/api/src/shares.rs)                                                                                      |
| 在线的访客授权 | `VisitorGrant`、`Guests`                         | [`api::shares::guests`](../../crates/api/src/shares/guests.rs)                                                                       |
| 访客连接       | `guest::Session`                                 | [`api::guest`](../../crates/api/src/guest.rs)                                                                                        |
| 方法策略       | `Rule`、`Decision`                               | [`api::guest::policy`](../../crates/api/src/guest/policy.rs)                                                                         |
| 向中心发布     | `Publisher`                                      | [`host::hub::shares`](../../bins/daemon/src/host/hub/shares.rs)                                                                      |
| 客户端         | `HubShare`、`AccountRelayHostConnection`         | [`hub/account.ts`](../../packages/client/src/hub/account.ts)、[`host-connection.ts`](../../apps/mobile/src/types/host-connection.ts) |

## 关键字段

一条设置（`Setting`，发布给中心时是 `Published`）：

- 范围 `ShareScope` 包括 `workspace`、`project`、`agent` 和 `node`。Project 分享包含它名下现有和将来的 Workspace；
  `node` 是整台 Host，资源标识为空。
- 受众 `audience`：`group`（一个群组的全部成员）、`members`（群组中列出的成员）或 `people`
  （不经群组的直接分享，接受邀请的人由中心保存，Host 一侧不列名单）。
- 新分享默认为查看者（`viewer`）。任务提交者（`submitter`）只投递任务并查看自己的状态，
  协作者（`collaborator`）能共同开发，默认不授予审批、Git push 和其他远端变更操作。
  自定义（`custom`）按分享显式限定能力。旧分享的 `operate` 保留原范围下的能力，新分享菜单不提供这个选项。
- 状态 `ShareState`：`pending`（尚未被中心确认）、`accepted`、`rejected`（中心拒绝，附原因码）、
  `revoked`（所有者在别处撤销；留在本机只为说明原因，不再发布也不放行）。

中心为 `Visitor` 确认来访账号、`shareId`、资源种类与标识、群组和可选的已验证设备。显示名和用户名只用于署名。
发布、中心的分享列表和来访断言中的 `permission` 固定为 `operate`，兼容只接受这个值的旧中心和旧 Host。
真实权限只存在 Host 本机的 `hub/shares.json`。准入时 Host 忽略中心传入的权限，在同一把锁下读取本机授权和访问规则、
登记访客连接。后续范围解析、Agent 写入检查及 RPC 策略全部使用这份本机授权。

会话里的每条用户输入按发送者标记。所有者和访客来自连接身份，Agent 通过 MCP 创建会话或发消息时，
Host 仅信任绑定到该 Agent 的会话凭据，包括 Bot 子树凭据。仅持有守护进程令牌的调用方可以通过
`X-Ait-Agent-Id` 指定上下文，但不能据此署名。其他会话只显示 `Agent · 短 ID`，避免暴露会话标题。
首条和后续输入都按目标 Agent 与消息 ID 匹配已接受的回执。Host 忽略请求中自填的作者，
拒绝使用当前或历史时间线中已有的消息 ID 新建署名回执。无法匹配的历史消息不补写作者。

## 谁保存什么

| 位置                    | 内容                                                                 |
| ----------------------- | -------------------------------------------------------------------- |
| Host，`hub/shares.json` | 全部设置及其状态、已知群组和访客的个人已读记录                       |
| Host，只在内存          | 在线的访客连接和中心最近一次回报的拒绝名单                           |
| 终端宿主                | 随进程存活的访客终端创建授权 `createdBy`                             |
| Host，Agent 记录的标签  | 访客创建的 Agent 的归属：`ait.guest.share-id` 与 `ait.guest.user-id` |
| 中心                    | `shareId`、邀请、直接分享的接受者、撤销记录、群组成员关系            |
| 客户端                  | 别人分享给我的资源，表现为一台临时的 Host，不落盘                    |

邀请完全是中心的记录：客户端用账号会话向中心为某个 `shareId` 签发邀请链接，daemon 不参与，也没有对应的类型。

## 生命周期

- **发布。** Host 在新链路建立或发布内容变化后发送完整列表。仅修改权限会结束原连接，无须重新发布。
  工作区、项目和整台 Host 的受限分享沿用中心原有的资源与受众能力。仅单会话另需 `agent-shares-v1`；
  中心逐条回报接受或拒绝。回报按 `settingId` 匹配，所以迟到的回报不会落到一条重新创建的设置上。
- **撤销立即生效。** 所有者移除分享时，Host 不等中心确认就结束对应的访客连接。归档 Workspace 或移除 Project
  同时移除它上面的分享。
- **访客留下的资源。** 撤销后，这次授权名下的终端被杀掉，Agent 被取消但对话历史保留。
  创建与撤销竞争时，创建完成后再核对一次授权，晚到的终端和 Agent 同样被清理；这些工作不随访客连接断开而中止。
- **重启。** daemon 从接管的终端和 Agent 的标签重建授权，再做第一次发布。已失效的授权按撤销清理。

## 访客能做什么

访客连接与普通连接走同一套协议。组件在 `MethodSpec` 上声明消息方向、动作和资源类型。
未声明访客用途的方法只对所有者开放，旧整机授权可用的管理方法须显式标记。
Host 先核实已接受的分享、资源和受众，再由 [Cedar 内置策略](../../crates/authz/src/guest.cedar)
检查撤销状态和设备绑定。握手按相同策略筛选可用方法，每次分发重新判定。
API 负责解析路径、完整标识和创建者标签，将资源事实交给 Cedar 复核，再固定参数并裁剪响应。
内置拒绝规则限制任务收件箱、单会话、项目管理及其他访客创建的资源。
[授权层](../../crates/authz/src/lib.rs) 校验最多 64 条结构化规则并生成 Cedar 策略。规则可匹配来访账号、
本次分享的群组、已验证的安装标识或客户端类别。资源匹配使用中心分配的分享 ID。
夜间为 Host 本地 22 时到次日 8 时，周末为周六和周日。拒绝优先，规则不能授予管理权、绕过准入或扩大资源范围。
未验证的客户端不匹配设备允许规则，按匹配设备拒绝规则处理。修改规则会结束现有访客连接。
所有者通过 `share.list.response.verifiedClients` 得知 Host 所连中心是否声明 `verified-clients-v1`。
缺失时禁用新增设备限制，保留解除入口。已有锁继续拒绝未验证设备，包括使用旧客户端的已绑定安装。
设备限制仅保存在 Host，旧客户端修改角色时省略该字段会保留原限制。
修改设备限制或跨过定时规则的生效边界会断开相关连接，已有订阅须重新获得授权。
访问规则页向所有者显示最近十条请求或终端输入的拒绝记录。记录仅保存在内存，不含请求参数和未知方法名。
预设角色允许所有者在内置边界内通过全局规则调整授权。自定义分享把完整的能力选择保存在 Host 的这条设置上，
全局规则只能收紧它。修改任意能力会结束原连接。握手与逐请求授权均由 Cedar 判定。
“仅自己”按账号和分享同时匹配，列表与历史强制带上这两个标签，按 ID 访问和订阅逐个核实归属。
关闭会话访问时，客户端依据握手能力跳过 Agent 目录加载。创建、操作和审批是不同能力，审批要求能操作本人会话。
文件编辑与 Git 本地操作、推送分别授权。自定义里的推送权限不包含远端 PR 管理。
详见 [ADR-1048](../decisions/daemon/adr-1048-share-permissions.md)。

- 仅提交任务的连接只允许握手、提交和查询本人回执。多工作区目标要求提交者明确给出工作区标识。
  提交后 Host 直接创建 Agent，无单独的任务审批步骤。Host 构造创建参数，返回 ID、创建时间、提交者输入的首行摘要和生命周期状态，不转发 Agent 输出。
- 单会话链接绑定完整 Agent ID。查看者只读时间线，返回时移除 Agent 快照，不能访问目录或同级会话。
  协作者可在支持 MCP 隔离的 Provider 的可恢复会话空闲时发送纯文本。Host 强制空闲投递，禁止斜杠命令，
  丢弃附加参数。访客不能审批请求、打断工作、修改配置或订阅其他事件。发送前必须通过
  [MCP 凭据检查](mcp.md#单会话共享写入)。当前轮次已经启动时，移除分享会关闭访客连接，保留所有者的会话。

- Workspace 和 Project 访客能读范围内的 Workspace、Agent 和终端，只能操作**自己这次授权创建的** Agent 和终端。
  客户端对其他人的 Agent 和终端展示只读状态。同一账号经过另一条分享也受此限制。
  访客可以独立标记已读和未读，见 [attention](attention.md#访客的个人已读)。
- 创建 Agent 时位置被固定在范围内，环境变量、MCP server 定义、Provider 私有选项、worktree 选项和保留标签都被拒绝；
  访客的 Agent 不注入 daemon 的 [MCP 接口](mcp.md)。
- Project 访客不能创建 super workspace，也不能归档位于其他 Project 的 super workspace 目录之内的 Workspace：
  两者都越过所分享的 Project。访客不能改写的项目配置文件包括这台 Host 上每个 super workspace 成员 checkout
  的 `ait.json`，不论访客经由哪个 Workspace 到达它（[ADR-1160](../decisions/workspace/adr-1160-super-workspace.md)）。
- 只有所有者，以及以 `operate` 或 `collaborator` 角色分享整台 Host 的访客可以给 super workspace 加入或移除
  成员：成员是另一个 Project 的 checkout。整台 Host 分享的其他角色，以及 Project、Workspace 和 Agent 分享的
  访客得到 `forbidden`（[ADR-1236](../decisions/workspace/adr-1236-super-workspace-members.md)）。
- 把[隔离目录](workspace.md#隔离目录)的改动写回原目录只对所有者和获得整机操作授权的访客开放：原目录可能含有会在主机上执行命令的配置
  （[ADR-1281](../decisions/workspace/adr-1281-layerfs-isolated-directory-workspaces.md)）。
- 把 Workspace 的文件回滚到某一轮、从某一轮分叉 Workspace，需要整台 Host 或 Project 分享的 `operate` 或 `collaborator`
  角色，来源 Workspace 必须在分享范围内（[ADR-1278](../decisions/workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md)）。
- Workspace 和 Project 的访客不能订阅整台 Host 的事件，也不能使用[目录同步](directory.md)的游标；
  客户端对这类连接改用按范围的读取。
- 旧版 `operate` 整台 Host 的访客可以调用绝大多数方法，但分享、发布、推送等账号所有者的操作仍被排除，Bot 和定时任务只读。
  `GuestTarget::HostOperator` 限定整机授权，读写规则仍按方法声明的动作生效。例如，拒绝读会拦截主机状态查询，
  拒绝写会拦截文件上传和项目配置修改。Provider 连接列表需要读权限，其他连接操作还需写权限。
  只有服务更新、重启和关闭使用 `Admin`，不受读写规则限制。允许读写的规则不能授予整机管理权限。
  整机操作者可直接向所有者的普通 Agent 发消息，包括 Bot 创建的公开子 Agent。隐藏的 Bot 会话仍不可操作，
  Bot 作用域内的 Agent 仍不开放单会话写入分享。Provider 在入队前和实际投递前向 Host 复核原授权、
  设备限制和当前写入规则。重启时，队列等待本地分享记录加载完毕。授权失效后，队列中尚未投递的消息不会启动新轮次。
- 被拒绝的请求统一回答“禁止”，不透露资源是否存在。

这套策略限制的是访客能调用哪些方法，不是沙箱：有执行权限的访客可以经范围内的终端和 Agent
以 Host 用户的身份运行任意命令，那些进程不受这张策略表约束。

## 客户端眼中的分享

客户端把每个别人分享来的资源显示成一台临时的 Host，其 `serverId` 形如 `shared:<shareId>`，不保存到 Host 列表。
它的连接方式是带 `shareId` 的 `accountRelay`（见 [Host](host.md#客户端眼中的-host)）。
所以同一台物理 Host，所有者看到的 `serverId` 与访客看到的不同；访客一侧的标识不能拿去和所有者一侧的对应。

访客连接成功时，Host 在 `server_info` 顶层返回本次授权的 `share_permission`。客户端将它映射为
`sharePermission`，按分享独立显示角色和任务收件箱。客户端从握手声明的方法生成 `shareCapabilities`，
据此显示单会话输入框、任务提交和终端输入入口。群组首次开启分享时直接提交选定角色。连接前或断线后不显示权限标签。
已完成握手的旧 Host 缺少该字段时才沿用 `operate`。客户端不根据中心列表推断权限。
旧客户端可能显示多余的操作入口，Host 仍逐次执行本机策略。

所有者可从 Agent 的「共享中」菜单查看单会话授权和覆盖当前会话的工作区、项目、整机授权，按来源管理。
菜单只列出已生效且包含会话访问的授权。自定义「仅自己」要求创建者标签匹配该分享，提交者和禁用会话的授权不计入。
此处展示授权范围，具体账号和设备的逐请求判定仍由 Host 执行。仅直接分享的单会话显示相应访问记录和共享写入的 MCP 提示。

所有者的前台会话入口每 15 秒向已连接的 Host 刷新授权列表，窗口重新获得焦点和打开菜单时也会刷新。
同一 Host 的共享写入提示复用这份列表。其他客户端修改授权时，Host 立即执行新的访问限制，入口显示可能稍后更新。

单会话时间线响应提供 `agentRunning` 供访客在运行期间轮询，
不返回 Agent 快照或开放订阅。每条访客连接第一次成功读取时间线时，Host 在内存中记录打开时间、账号、分享和可用的已验证设备 ID 与显示名。
所有者刷新分享列表时可从 `timelineVisits` 得到最多 64 条仍连接的访问记录。
连接断开或被撤销后即不再返回。
`recentDevices` 另按分享、账号和设备保留最近 64 条不同设备的验证准入信息，仅供所有者选设备。该列表不落盘，
不参与授权，撤销授权时清除对应记录。客户端从当前已加载的时间线提取访客发言时间，不额外保存消息或推断访客仍在查看。

## 不变量

- 只有本机状态为 `accepted`、且 `shareId` 与来访断言一致的设置才放行访客。
- 被撤销的设置既不再发布，也不再放行；再次分享是一条新设置。
- 访客创建的 Agent 带有分享和账号标签，有姓名时还带有 `ait.guest.display-name`，访客自己不能写这个前缀下的标签。

## 容易混淆的名称

- **`settingId`、`shareId`、`shared:<shareId>`**：分别是 Host 的设置标识、中心的分享标识和客户端临时 Host 的键。
- **`rejected`、`revoked`、denied**：中心拒绝了这条设置；所有者撤销了这条设置；中心通知某个来访账号已失去访问权，
  而分享本身仍然有效。
- **grant**：分享里的 grant 是 `shareId` 加账号；下载授权（`DownloadGrant`）和 Hub 的 `Grant` 是别的东西。
- **`guest::Session`**：一条访客连接的作用域，不是 [Session](agent.md#agent-与-session)。
- **发布**：这里指 Host 把分享列表告诉中心；[Host](host.md#在线发布状态) 页的“发布”指 Host 凭机器授权在线。
