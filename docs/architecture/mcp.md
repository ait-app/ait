# MCP 接口

MCP 接口是 daemon 向 [Agent](agent.md) 里的模型开放的一组工具：读写 Workspace、创建和等待其他 Agent、
操作终端与记事本等。它不是另一套业务服务，每个工具都翻译成已有的 RPC 方法在进程内执行，所以也没有自己的存储。

读这一页要先分清方向：这里说的是“daemon 作为 MCP server，Agent 作为调用方”。Agent 配置里用户自己填的
MCP server（`config.mcpServers`）是反过来的一回事，与本页无关。

使用方式和工具清单见 [MCP 手册](../operations/mcp.md)，注入规则见
[Provider 规格](provider.md#技能与-mcp-注入)，Bot 凭据的规则见 [Bot 规格](bot.md#作用域-mcp-凭据)。

## 调用方

一次调用是谁发起的，由它出示的凭据决定，一共四种：

| 调用方     | 凭据                                            | 能做什么                                            |
| ---------- | ----------------------------------------------- | --------------------------------------------------- |
| Host 级    | daemon 的本机令牌                               | 这台 Host 上的全部工具，可以指明任意调用方 Agent    |
| Agent 自身 | 运行时为普通 Agent 的一个会话签发的 Agent 令牌  | 与 Host 级相同的工具，但只能以这个 Agent 的身份调用 |
| 作用域内   | [Bot](bot.md) 服务签发给某个 Agent 的作用域凭据 | 只有该 Bot 当前授权的工具组和 Workspace             |
| Peer Host  | 无；由中心在 Hub 的 peer 会话上认证             | 只有标记为可跨主机的工具，且接收方必须显式开启接受  |

容易想错的几点：

- **注入给普通 Agent 的不是本机令牌，也不是一个大家共用的值。** 运行时每打开一个要注入的会话就签发一个只指向该
  Agent 的令牌，会话结束即作废；它只在 MCP 入口上有效，只存在于 daemon 内存。凭它看到的工具与本机令牌相同，
  但调用方 Agent 固定为令牌所属的 Agent，不能声称是别的 Agent，也不能变成没有调用方的 Host 级调用
  （[ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)）。
- **作用域凭据同样每个 Agent 一个。** 它分两类：Bot 自己的隐藏 Agent，以及 Bot 作用域内的 Agent 及其后代；
  后者若正在处理工单，还能使用汇报工单的工具。同一个 Agent 至多持有一份，新签发的使旧的失效；
  凭据只存在于 daemon 内存，重启后在会话重新打开时重新签发。
- **Peer 没有本机的调用方 Agent。** 它以不带调用上下文的 Host 级身份运行，也不会被再转发一跳。对端只能调用目录中带 `peer` 标记的 26 个工具（含终端与工作区文件工具），且针对明确只读 Workspace 的变更调用会被拒绝。

## 调用的是哪个 Agent

调用方 Agent 回答“我是哪个 Agent”，daemon 据此取得调用上下文：默认的 Workspace、父子关系的父方、
等待登记的等待者。它从哪里来取决于凭据：

- Agent 令牌和作用域凭据的调用方由凭据决定。请求头 `X-Ait-Agent-Id` 可以省略，带了就必须与凭据一致，否则拒绝。
- Host 级调用方用 `X-Ait-Agent-Id` 指明，可以填任何公开的 Agent，也可以不填。**对本机令牌，这个请求头是上下文，
  不是权限边界。** 唯一的例外是带 Bot 作用域标签的 Agent，非作用域的凭据不能替它调用，它必须用自己的凭据。
- Bot 的隐藏 Agent 不出现在公开目录中，所以它没有调用上下文记录；它的上下文来自凭据里的 Bot 和对话。

因此依赖“调用方是谁”的限制（只读 Workspace 里的 Agent 不能经 MCP 改动 Host，Agent 不能经 MCP
[给自己提权](#不变量)）对注入的凭据是确定生效的，对本机令牌只是尽力而为。这仍然不是沙箱：能运行命令的 Agent
读得到本机令牌文件，再以 Host 级身份调用（[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 的已接受风险）。
其余的隔离来自作用域凭据，以及根本不注入：访客创建的 Agent（见[分享](share.md#访客能做什么)）和 adapter
不支持会话私有 MCP 的 Provider 都得不到这个接口，Host 的配置也可以对普通 Agent 关闭注入。

## 单会话共享写入

[分享](share.md#访客能做什么)只授权一个会话时，工作区级 MCP 工具均超出范围。Provider 通过独立的 `AgentShares` 接口
以弱引用查询本机分享记录。aitd 启动时先加载分享记录，再恢复排队输入和签发会话凭据。
创建写入分享与接收输入都要检查适配器声明的 `supports_mcp_isolation` 能力。
存在已接受的单会话协作者时，Provider 在申请 Bot 凭据前先为新会话清空 MCP 服务和工具预授权，
禁止继承本机配置。原始配置保存在 Agent 记录中，撤销后下次打开时恢复。
已打开的会话必须空闲且可恢复。Provider 在该 Agent 的执行队列内关闭旧进程、重新打开会话并验证
实际绑定。向原生进程投递前再次核对 Agent ID、分享和来访账号。若授权失效或仍有所有者凭据，拒绝输入。
这项限制不隔离本机命令执行，写入仍只应授予可信任的人。见 [ADR-1048](../decisions/daemon/adr-1048-share-permissions.md)。

## 层次

| 层           | 类型                            | 位置                                                                                                    |
| ------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 入口与认证   | `Principal`                     | [`api::mcp`](../../crates/api/src/mcp.rs)                                                               |
| 工具目录     | `Tool`、`catalog.json`          | [`api::mcp::catalog`](../../crates/api/src/mcp/catalog.rs)                                              |
| 工具访问表   | `TOOLS`、`ToolAccess`、`Holder` | [`domain::bot::permissions`](../../crates/domain/src/bot/permissions.rs)                                |
| Agent 令牌   | `AgentTokens`、`AgentToken`     | [`provider::service::agent_mcp::tokens`](../../crates/provider/runtime/src/service/agent_mcp/tokens.rs) |
| 作用域凭据   | `Caller`、`CallerKind`、`Grant` | [`bot::mcp`](../../crates/bot/src/mcp.rs)                                                               |
| 作用域约束   | `Scope`                         | [`api::mcp::scope`](../../crates/api/src/mcp/scope.rs)                                                  |
| 工具到 RPC   | `dispatch`                      | [`api::mcp::tools`](../../crates/api/src/mcp/tools.rs)                                                  |
| Peer         | `Identity`、`Request`           | [`model::peer`](../../crates/model/src/peer.rs)、[`api::mcp::peer`](../../crates/api/src/mcp/peer.rs)   |
| 注入到会话   | `AgentMcp`、`Binding`           | [`provider::service::agent_mcp`](../../crates/provider/runtime/src/service/agent_mcp.rs)                |
| 凭据决定端口 | `McpScopes`、`McpAccess`        | [`provider::ports::mcp_scope`](../../crates/provider/runtime/src/ports/mcp_scope.rs)                    |

## 注入

Agent 不自己去找这个接口，是运行时在打开 [Session](agent.md#agent-与-session) 时把它写进去的：

- 运行时为每个 Session 决定一次绑定：Agent 令牌、作用域凭据，或不注入。绑定只活在这个 Session 里，
  关闭时释放，从不写进 Agent 记录。Agent 令牌随绑定签发和作废，所以同一个 Agent 重新打开会话拿到的是新令牌，
  打开失败的会话不留下令牌。
- 绑定作用在**生效配置**上，即每次启动、每条输入和每次改配置时临时算出的那份；Agent 记录里的期望配置 `config`
  不含 daemon 的地址和令牌。所以从记录里看不出一个 Agent 有没有被注入。
- 用作用域凭据还是 Agent 令牌，由 Bot 服务经 `McpScopes` 端口回答，运行时不认识 Bot。

## 工具目录

- 工具清单是随二进制内嵌的一份 JSON，名字的形式是 `<域>[_<子对象>]_<动作>`。一个工具声明它依赖的 RPC 方法，
  只有这些方法在这台 daemon 上都已实现，工具才出现。
- 调用方看到的清单按凭据裁剪：Host 级看到除 Bot 与工单专用工具之外的全部；作用域内调用方只看到授权工具组里的工具，
  访问表里没登记的工具一律只给 Host 级。
- 改名后的旧工具名作为别名继续接受，在权限判断之前先换成新名。

## 存储

接口自己不保存任何东西。Agent 令牌、作用域凭据、别名使用计数都在内存里。调用留下的持久痕迹只在它创建或修改的业务记录上，
其中与调用关系有关的是被创建 Agent 的[标签](agent.md#标签)：父 Agent、Bot 作用域，
以及跨主机创建时指向远端父 Agent 的一对标签。

## 不变量

- 入口是无状态的请求—响应，没有 MCP 会话，也不向调用方推送；等待另一个 Agent 的结果靠有界阻塞的等待工具
  和[等待者通知](provider.md#等待者与通知)。
- 作用域内调用方不能传目录参数，位置只能由它被授权的 Workspace 推导。
- Bot 的作用域凭据只在这个 Bot 仍是该 Workspace 当前的活动 Bot 时有效。
- MCP 调用与普通连接共用同一个并发预算，有统一的超时。
- Agent 令牌只能以它所属的 Agent 调用；它与作用域凭据一样，请求头不能把调用方换成别的 Agent（[ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)）。
- 有调用方 Agent 的非作用域调用（Agent 令牌，或指明了调用方的本机令牌）不能把这个 Agent 或它的后代改到高于它自己的
  权限模式，不能改它们携带权限的 feature，也不能答复它自己会话里的权限请求；无法比较的模式按拒绝处理。
  没有调用方 Agent 的调用与谱系之外的目标不在此限，作用域内调用方另由授权约束
  （[ADR-1001](../decisions/daemon/adr-1001-mcp-caller-escalation-guard.md)，判断在
  [`api::mcp::escalation`](../../crates/api/src/mcp/escalation.rs)）。
- 任何调用方都不能写 `ait.` 或 `paseo.` 前缀的[标签](agent.md#标签)：父子关系等只由 daemon 记录。

## 容易混淆的名称

- **`config.mcpServers` 与本接口**：前者是用户给 Agent 配的外部 MCP server；本接口以名字 `ait` 注入，
  用户自己配了同名条目时，Agent 令牌的注入让位于用户的条目，作用域凭据则总是覆盖。
- **`Caller`、`caller`、`callerAgentId`**：分别是作用域凭据解析出的身份、调用上下文里那条 Agent 记录、
  以及传给创建请求用来写父子标签的 Agent 标识。
- **`Scope`、`Scopes`、`ait.bot.scope`**：一次请求的作用域约束、Bot 的凭据登记表、标记 Agent 属于某个 Bot 作用域的标签。
- **`session_id`**：作用域凭据里的 `session_id` 是 Bot 隐藏 Agent 的标识，不是 Session。
- **`hostId`**：跨主机工具参数里的 `hostId` 是对方的 `server_id`，见 [Host](host.md#三个标识)。
- **MCP 调用方与 Client**：MCP 调用方不是[Client](client.md#其他接入方)，没有连接、握手和订阅。
