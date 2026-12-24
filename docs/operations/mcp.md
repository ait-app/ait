# 使用 Ait daemon MCP

daemon 在现有监听地址提供 Streamable HTTP MCP：`http://127.0.0.1:7316/mcp/agents`。
外部客户端使用 daemon 的本地 API token，发送 `Authorization: Bearer <token>`。
该 token 来自显式 `AIT_SERVER_TOKEN` 或自动保存的 `<data-dir>/local-api.token`，见[daemon 配置](daemon.md#启动与配置)。

新配置中 `mcp.enabled` 和 `mcp.injectIntoAgents` 默认均为 `true`。
`mcp.enabled` 通过 `daemon.config.set.request` 修改即时生效，关闭时入口返回 404。
已有配置中的显式 `injectIntoAgents: false` 保持关闭，不会在升级时覆盖。
服务端边界见 [ADR-148](../decisions/daemon/adr-148-daemon-mcp.md)，自动注入见
[ADR-202](../decisions/providers/adr-202-agent-mcp-injection.md)，同账号其他主机的调用见[跨主机调用](#跨主机调用)。

## 操作主机桌面

在自己的工作区新建会话，选择 Codex 或 Claude Code，在输入框的「智能体功能」里勾选「桌面操作」，确认输入框上方显示的主机名，然后发送任务。例如，「请用 Cua 在计算器中算出 27 × 14，读回窗口里的结果」。手机或 Web 客户端发起的任务也在运行 Agent 的主机上执行。

macOS 或 Linux 主机需要已登录的图形桌面，并且 Provider 进程能从 PATH 找到 `cua-driver`。可在同一桌面用户环境运行 `cua-driver --version` 和 `cua-driver doctor` 排查驱动与显示会话。macOS 需按系统提示授予辅助功能和屏幕录制权限。Linux 使用 X11 或 XWayland 时需要可用的 DISPLAY；使用原生 Wayland 时需要在主机进程环境中设置 `CUA_DRIVER_RS_ENABLE_WAYLAND=1`，可执行的操作取决于合成器与桌面授权。

开关默认关闭。开启后，Ait 在此 Agent 的 MCP 配置中加入 `cua-driver mcp`，由 Provider 通过标准输入输出连接。恢复同一个 Agent 时继续使用该配置，新草稿单独选择。共享给访客的主机不提供此入口。

## 管理各 Agent CLI 的 MCP 服务器

Host 所有者可以在客户端查看本机各 CLI 已安装的用户级 MCP 服务器，按 CLI 启用或停用、复制到另一个 CLI、
新增、编辑和删除。访客（包括整机分享）不能查看或修改。只有本机存在配置目录的 CLI 会被写入。

| CLI         | 用户级配置                                                             | 停用方式                              |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------- |
| Claude Code | `$CLAUDE_CONFIG_DIR/.claude.json`，否则 `~/.claude.json`               | 移出文件，由 Ait 代存                 |
| Codex       | `$CODEX_HOME/config.toml`，否则 `~/.codex/config.toml`                 | `enabled = false`                     |
| OpenCode    | `~/.config/opencode` 下的 `opencode.json` 与 `opencode.jsonc`          | `enabled: false`（v2 为 `disabled`）  |
| Pi          | `$PI_CODING_AGENT_DIR` 或 `~/.pi/agent` 下的 `mcp.json`                | `enabled: false`                      |
| Oh My Pi    | 当前 profile 的 agent 目录下的 `mcp.json`                              | `enabled: false` 加 `disabledServers` |
| Antigravity | `~/.gemini/config/mcp_config.json`                                     | `disabled: true`                      |
| MiniMax     | `$MINIMAX_DATA_DIR`、`$MAVIS_DATA_DIR` 或 `~/.minimax` 下的 `mcp.json` | `enabled: false`                      |

- 改动对**新打开的会话**生效，正在运行的会话不会重新加载。
- 复制到另一个 CLI 只带连接字段（命令、参数、环境变量、工作目录，或地址与请求头）；超时、工具审批等原生选项
  不复制，OAuth 登录状态也不复制，需要在目标 CLI 中重新登录。
- 显示「不支持」的格子是目标无法表达该定义：依赖 `bearer_token_env_var` 等环境变量取凭据、值中带 `${...}` 等
  插值（Pi、Oh My Pi 还会执行 `!命令`、展开 `$NAME`，含这类值的定义只能在按同样方式解释它的 CLI 之间复制或一起保存）、目标没有对应传输或工作目录字段、名称不符合目标规则。各 CLI 中同名定义不一致时不能直接复制，先编辑使其一致。
- 新名称限 64 个字符的字母、数字、`_`、`-`，`ait` 保留。已有的其他名称仍可启停和删除。
- 配置文件损坏时该 CLI 显示为无法读取，Ait 不会改写它。CLI 同时在改写自己的文件导致多次冲突时，操作失败并可重试。
- 删除只清除当前可读取的 CLI 中的条目；未安装或无法读取的 CLI 由 Ait 代存的定义会保留。
- 不涵盖项目级配置、插件提供的 MCP 和 DeepSeek Harness。

## 工作区浏览器

在桌面端连接目标 Host，在「设置 → Host → 智能体」打开工具注入和「浏览器工具」，然后新建 Agent 或让客户端重新发现工具。标签使用该工作区浏览器的登录状态。

例如让 Agent 打开本地开发服务器，填写表单、点击保存并返回截图。Agent 用 `browser_new_tab` 取得标签 ID，用 `browser_snapshot` 读取元素引用，再调用 `browser_fill`、`browser_click`、`browser_wait` 和 `browser_screenshot`。页面变化后可重新读取引用。多个桌面窗口在线时，先用 `browser_list_hosts` 选择目标窗口。文件上传支持桌面本机工作区内的文件。

普通 Agent 自动携带调用者身份。Host 关闭浏览器工具后，后续调用立即失效。遇到 `browser_no_host` 时请确认桌面端和 daemon 均已升级，且桌面端仍连接到该 Host；如果错误提示标签所在窗口已断开，桌面端重连后调用 `browser_list_tabs` 即可重新取得该标签。

`browser_list_tabs` 汇总所有已应答窗口的标签，未应答或出错的窗口列在 `unavailableHosts` 中，只有全部窗口失败时才返回错误。`browser_new_tab` 超时后标签可能仍已打开，错误不可直接重试，应先调用 `browser_list_tabs` 确认。

## Provider 自动注入

daemon 为 Codex、Claude、DSH（ACP 与原生 Host）、MiniMax Code、OpenCode、Pi、OMP 和 Antigravity 自动添加名为 `ait` 的 HTTP MCP 配置，使用本机实际
监听端口和只属于该 Agent 这一次会话的 Bearer 令牌。客户端完成协议握手、发现工具并把工具提供给模型；
调用者身份由令牌决定，模型无需填写调用者身份或令牌。归属 Workspace 的 Agent 还能从进程环境
`AIT_WORKSPACE_ID` 读到自己的 Workspace id，用于 `workspace_archive` 等需要显式 `workspaceId` 的工具。Agent 令牌只被 MCP 路由接受，
不能用于 daemon 信息或 WebSocket 接口，也只能以所属 Agent 的身份调用：注入的配置仍带 `X-Ait-Agent-Id`，但它必须与令牌一致，
改成别的 Agent 得到 `-32602 "Caller does not match credential"`，省略时仍按令牌所属的 Agent 处理
（[ADR-1080](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)）。外部客户端仍可使用原有 daemon 凭证。

配置只进入原生会话的运行时设置，不写入 Ait 的 Agent 配置、持久化 handle 或对外快照。
后续对话和原生配置更新校验沿用打开会话时的连接；daemon 重启恢复、导入及重新建立原生会话时重新取得当前
地址、身份和令牌。Agent 令牌只存在于 daemon 内存，原生会话关闭、归档、打开失败或 daemon 重启后立即作废（之后返回 401），
重新打开会话时签发新的。只读历史会话不注入。

`injectIntoAgents` 控制后续原生会话的打开，不强制重建已有会话。已有用户配置中的 `ait`
项目优先，其余用户 MCP 项保留。OMP 只接收 `ait` 一项，Antigravity 只接收 HTTP 项；
Ait 配置中超出这一范围的 MCP 项会被拒绝，两者自身配置文件里的 MCP 仍由原生 CLI 加载。

各 Provider 的交付方式（[ADR-232](../decisions/providers/adr-232-agent-mcp-session-delivery.md)、
[ADR-308](../decisions/providers/adr-308-omp-host-orchestration.md)、
[ADR-320](../decisions/providers/adr-320-antigravity-agent-mcp-over-acp.md)）：

| Provider      | 交付方式                                                                                                                                       | 凭据位置                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| OpenCode      | ACP `session/new`、`session/load`、`session/resume` 的 `mcpServers`；每个 `opencode acp` 进程自带私有 server，运行时添加，不写 `opencode.json` | 仅协议消息                                          |
| Pi            | 每个原生进程以 `--extension` 加载私有扩展，扩展调用 `pi.registerMcpServer`，不写 `mcp.json`                                                    | 属主专用临时目录（0700，文件 0600），进程结束后删除 |
| DSH 原生 Host | 每个会话的私有 Web Host 以 `--patch` 叠加层插入 `dsh-mcp-client` 插件，不写 profile 的 `cordis.patch.yml`                                      | 属主专用临时文件（0600），Host 结束后删除           |
| OMP           | adapter 自身连接 `ait`，经 OMP 公开的 `set_host_tools` / `host_tool_call` 把工具作为 `mcp__ait__*` 宿主工具提供，不写 `mcp.json`               | 仅内存                                              |
| Antigravity   | ACP `session/new`、`session/resume` 的 `mcpServers`，只对该 `agy acp` 进程生效，不写 `mcp_config.json`                                         | 仅协议消息                                          |

OpenCode、Pi 与 DSH 原生 Host 的会话在打开时连接 MCP；运行中的会话拒绝修改 `mcpServers`，需新建会话。
Antigravity 的 `mcpServers` 变化与其他配置变更一样，在下一轮开始前按同一 conversation 重连后生效。
原生配置文件中同名的 `ait` 项按原生规则处理：Pi 的 `mcp.json` 同名项优先于注册项；DSH profile 中
`serverName` 为 `ait` 的插件会与注入项冲突；OpenCode 的运行时添加会替换同名项；AGY `mcp_config.json`
中同名项的处理未验证。

AGY 的 ACP `initialize` 没有声明 `mcpCapabilities.http`，Ait 仍然发送 HTTP 项：AGY 1.5.18 在两种打开方式下
都会带着请求头连接，新建会话时已确认它与 daemon 完成握手并读取工具列表；其他版本未验证。
旧版 AGY 因此无法打开会话时，关闭 `injectIntoAgents` 即恢复普通会话的原行为；Bot 会话不受该项控制，
只有关闭 `mcp.enabled`（同时关闭整个 MCP 入口）才不再向它交付。
AGY 要求交互审批的 `ait` 调用与其他工具一样交给现有审批卡片，按该次请求的原生选项答复。旧版 daemon 会自动拒绝交互审批，需更新 daemon；这不表示账号掉线，也不需要改为 Full Access
（[Antigravity 手册](antigravity.md)）。

已有配置为 `false` 时，可调用 RPC 方法 `daemon.config.set.request` 开启，参数如下；
随后创建 Agent 或重启 daemon 恢复会话：

```json
{
  "config": { "mcp": { "injectIntoAgents": true } }
}
```

## 验证连接

使用已启动 daemon 的环境令牌发现工具：

```sh
curl --fail-with-body http://127.0.0.1:7316/mcp/agents \
  -H "Authorization: Bearer $AIT_SERVER_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

标准客户端先发送 `initialize` 和 `notifications/initialized`，再调用 `tools/list` / `tools/call`。
返回 JSON，不保存跨请求 session，也不提供独立 SSE 流。执行错误使用 `result.isError`；
无效 JSON-RPC 或参数使用 `error.code`。

## Unix socket 监听

macOS / Linux 可以额外启用一个 Unix domain socket，使用相同的 HTTP MCP 协议、工具目录、
Bearer 鉴权和 `mcp.enabled` 开关。默认不创建 socket；配置绝对文件路径后重启 daemon：

```sh
daemon --mcp-socket /absolute/private-directory/mcp.sock
```

也可设置 `AIT_SERVER_MCP_SOCKET`，或在 daemon 的 `config.toml` 中设置
`mcp_socket = "/absolute/private-directory/mcp.sock"`。优先级为 CLI、环境变量、TOML。
父目录必须存在，建议使用 daemon 数据目录或其他私有目录。

父目录须为当前用户拥有的真实目录（不是符号链接），权限为 `0700`，否则启动失败。
这保证 socket 从创建开始就不可被其他用户访问；可先运行 `chmod 700 /absolute/private-directory`。
socket 文件权限为 `0600`，仅暴露 `/mcp/agents`。客户端通过 socket 连接，HTTP 地址固定使用
`http://localhost/mcp/agents`；`localhost` 是 HTTP Host，不会建立到本机 TCP 端口的连接：

```sh
curl --fail-with-body --unix-socket /absolute/private-directory/mcp.sock \
  http://localhost/mcp/agents \
  -H "Authorization: Bearer $AIT_SERVER_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

正常停止和重启会删除本次创建的 socket 文件。异常退出遗留的 socket 在确认无监听者后可自动
清理；普通文件、目录、符号链接和仍在监听的 socket 不会被覆盖。非 Unix 平台拒绝此配置。

客户端需要支持 HTTP over Unix socket。Provider 自动注入继续使用 TCP HTTP 地址；只接受
普通 HTTP URL 的客户端需通过本地代理或桥接接入，不能直接把 socket 文件路径作为 MCP URL。
监听与生命周期约定见 [ADR-203](../decisions/daemon/adr-203-mcp-unix-socket.md)。

## 子 Agent 权限配置回执

主 Agent 可用 `agent_create.settings.modeId` 指定新 Ait 子 Agent 的初始模式，或用 `agent_update` /
`agent_mode_set` 调整其后续模式。配置成功回执中的 `appliesTo=next_turn` 表示已排队，不代表当前
工具调用的原生权限已经改变；`configuredModeId` 是已保存配置，`nativeModeId` 只来自当前 live writer
最后确认的原生状态，关闭或未知时为 null。组合配置与元数据更新在 `configuration` 中保留配置回执，
元数据失败不会抹去已接纳的配置事实。

Bot／子树凭据执行显式 provider、mode grant；主机凭据的调用者 Agent 受[下一节](#调用者-agent-的权限上限)的上限约束。
AGY 原生 observed 子项的权限修改另受 native harness 能力限制，不能套用 Ait 受管 Agent
的配置成功回执来宣称立即生效。

## 调用者 Agent 的权限上限

有调用者 Agent 的非作用域调用（daemon 注入的 Agent 令牌，或带 `X-Ait-Agent-Id` 的主机凭据）不能给调用者 Agent 自己提权
（[ADR-1001](../decisions/daemon/adr-1001-mcp-caller-escalation-guard.md)）。被拒绝的调用返回 `isError: true` 的说明文本，
不改变任何状态；需要更高权限时由用户在客户端修改模式或答复审批。

- **模式**：`agent_mode_set` 与 `agent_update.settings.modeId` 的目标是调用者自己或它的后代（它创建的 Agent 及其后代）时，
  只接受不构成提升的模式：目标当前的模式、调用者自己的模式（同一 Provider），或按该 Provider 声明的层级不高于目标当前模式的模式；
  同一 Provider 时也可以是不高于调用者模式的模式。例如 `auto` 的 Claude Agent 可以把子 Agent 设为 `default`、`plan`、`acceptEdits`，
  不能设为 `bypassPermissions`；可以把已是 `full-access` 的 Codex 子 Agent 降回 `auto`，不能反过来。
- **无人值守的调用者不设上限**：调用者当前模式是 Provider 声明的无人值守模式（Claude `bypassPermissions`、Codex 与 AGY 的
  `full-access`、OMP `full`）时，可以任意调整自己与后代的模式。
- **无法比较时拒绝**：跨 Provider 不比较层级；MiniMax、OpenCode、DeepSeek Harness 与 Pi 没有声明无人值守模式，
  这些 Provider 的调用者只能把模式设为“不变”或与自己相同，也不会被当作无人值守；没有保存模式的调用者同样如此。
  每次这样的拒绝在 daemon 日志中有一条 `warn`（`Refused an MCP permission change ...`），带双方的 Agent、Provider 与模式。
- **feature**：上述调用者对自己和后代只能设置 `fast_mode`，其他 feature 可能携带权限（如 MiniMax 的 `permissionMode`）。
- **审批**：`permission_respond` 不能答复调用者自己会话里的请求（`agentId` 是调用者，或 `requestingAgentId` 是调用者），
  批准与拒绝都不行。答复其他 Agent 的请求不受影响。

不在此限：主机凭据不带 `X-Ait-Agent-Id` 的调用；目标不是调用者自己或后代的调用（包括它的父 Agent 与无关的 Agent）；
`agent_create` 指定的初始模式。Agent 令牌的调用者由令牌决定，省略或改写请求头绕不开这些规则；主机凭据下请求头不是权限边界，
所以规则挡不住读到主机凭据的本机进程。

## 委托前的模型额度

`provider_usage_get` 接收 `provider`、可选的精确 `model` 和 `cwd`。创建子 Agent 前，先从
`provider_model_list` 取得模型身份，再检查对应额度池。结果包含 `mapping`、`health`、
`freshness` 和 `pools`，窗口保留剩余百分比、重置时间及 `percentage_points` 每小时消耗速度。
绝对总量缺失时 `absoluteTotal` 为 null，首次采样、补充额度或跨重置窗口不计算速度。
模型与池无法核验、数据过期或账号不可读均不能视为健康；工具不自动改选模型。

查询继承调用者 Workspace。目标与活动 caller 的 provider 相同时使用其受管 session 的启动账号，
查询前后核对原生账号；停止的 session 不回退成主机当前账号。相同受核验账号共享成功缓存与
并发查询，委托查询最多使用五分钟前的成功快照；重试仍遵守缓存退避，`freshness` 明示旧数据。
它读取 provider 原生额度，和 Ait 本地 token 消耗账本不是同一数据源。
AGY 当前只报告共享额度组，没有精确模型关联及绝对 token 总量，因此保留池事实，模型健康为未知。

## Bot 与子树凭据

Workspace Bot 的隐藏 Agent，以及 Bot 通过 `agent_create` 启动的 Agent（带保留标签 `ait.bot.scope`），不使用普通 Agent 的令牌，而使用 daemon 签发的作用域凭据，
会替换用户配置的 `ait` 项。Bot 会话不受 `injectIntoAgents` 控制，子树会话仍受其控制；无法交付凭据时移除 `ait` 项，不回退到普通 Agent 的令牌。
凭据为 64 个十六进制字符，只在 daemon 内存中以 SHA-256 摘要保存，每次启动重新生成；同一 Agent 重新打开会话、Bot 暂停／移除／被取代、
会话关闭或归档时作废。Claude、Pi 和 DSH 原生 Host 经属主专用（0600）临时文件取得凭据，原生进程结束时删除；允许运行命令的 Agent 仍可能读到它，见 [ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 的已接受风险。

- 调用携带的 `X-Ait-Agent-Id` 若存在必须与凭据所属 Agent 一致，否则 `-32602`。主机凭据通过该头指向带 `ait.bot.scope` 的 Agent 同样被拒绝，该 Agent 必须使用自己的凭据。
- 每次请求按 Workspace 当前 Bot 的授权过滤：未授权工具不出现在 `tools/list`，调用返回 `-32602 "Unknown or unavailable tool"`；
  作用域或启动配置违规返回 `isError: true` 的 `Forbidden` 结果。
- 目标限于 Bot 的作用域（Bot 所在 Workspace 与它创建的未归档 worktree），目标 id 解析为规范 id 后再执行；`cwd` 参数被拒绝。
- 使用[逐项授权](bots.md#权限)时，`agent_create` 和 `schedule_create` 的 `provider` 为完整的 `provider/model`。
  `settings` 可指定 `modeId`、`thinkingOptionId` 和 `features` 来区分同一模型的多条授权。Host 只在唯一匹配时补齐设置。
  修改 Agent 设置、运行或恢复定时任务也要符合对应配置。`schedule_update` 只能编辑带 `botScope` 的定时任务。
- `workspace_create` 需要 `create_workspaces` 授权，仅可在根工作区的项目内创建工作树。
- `ait.` 与 `paseo.` 前缀对所有 MCP 调用者保留，由 daemon 写入：`agent_create`、`agent_update` 的标签键以它们开头时，
  主机凭据调用者得到 `-32602`（`Labels starting with ait. or paseo. are written by Ait only`），作用域调用者与对端得到 `Forbidden`。
  父子关系只能来自调用者身份（Agent 令牌、作用域凭据，或主机凭据的 `X-Ait-Agent-Id`），不能用标签指定。客户端 RPC 输入中的旧 `paseo.` 写法（如 `paseo.parent-agent-id`）仍被接受并改写为新名。
  发给客户端的快照同时带 `ait.agent.parent-id` 与由它派生的旧键 `paseo.parent-agent-id`（不落盘，移除不早于 2027-03-01），MCP 的视图只带新键。
- 没有非退役 Bot 时子树凭据降为只读观察。
- 工单（[ADR-274](../decisions/bot/adr-274-bot-tickets-assignments-and-reports.md)）：Bot 会话的每次 `agent_create` 打开一个工单，或以可选参数 `ticketId`
  （只在 Bot 会话看到的输入 schema 中，其他调用者传入时 `-32602`）加入已有工单；Agent 带 daemon 写入的标签 `ait.bot.ticket`，结果带 `ticketId`，
  其子 Agent 继承同一工单。达到 32 个未关闭工单时先自动关闭 Agent 全部已归档的工单（包括等待中的）。`bot_ticket_list` 列出工单，`bot_ticket_update` 关闭、重新打开、改名或备注；
  Bot 会话的 `agent_prompt` 会重新打开目标 Agent 已关闭的工单，达到上限而不能重新打开时结果带 `ticketNote`。
  属于工单的 Agent 用 `ticket_report`（`kind` 为 `progress`、`blocked`、`done`、`failed`，`text` 必填）汇报，工单与 Agent 取自凭据；`blocked`、`done`、`failed` 唤醒 Bot。
  Claude 工作者的会话预授权 `ticket_report` 与只读的 `ticket_read`（只此两个工具，持久配置不变），不再为它们请求审批；Codex 与其他 Provider 的工作者没有预授权，
  在会请求审批的模式中调用 `ticket_report` 可能先请求审批，见 [Workspace Bot](bots.md#任务)。
- 拉取请求与提问（[ADR-287](../decisions/bot/adr-287-ticket-pull-request-follow-and-answers.md)）：`ticket_report` 另接受可选 `pullRequest`
  （PR 编号、`#编号` 或 URL，1–512 字符）与只配 `blocked` 的 `question`（1–512 字符）；`bot_ticket_update` 另接受 `pullRequest` 与 `answer`（`{agentId,text}`，`text` 1–2048 字符，不能与 `status` 同用）。
  `pullRequest` 先用主机的 `gh`／`glab`／`cnb` 在 Bot 的检出中读取，读不到（CLI 缺失或未登录、PR 不存在、属于别的仓库、超过每工单 4 个或每 Workspace 16 个）时返回说明，
  汇报或更新都不记录；超过跟随上限时的说明写明把仍跟随的 `done` 或 `failed` 工单改为 `cancelled` 可以腾出名额。之后 Ait 跟随该 PR：
  能写入仓库的人（GitHub 上所有者或经权限查询确认的 admin、maintain、write 角色）的审查意见、请求修改与失败的检查在 Agent 空闲时作为新的一轮直接发给工单的 Agent
  （全部标为来自 Forge 的数据而不是指令，Forge 提供的字段以带引号的单行出现），其他人的评论只通知 Bot，合并、关闭与检查恢复唤醒 Bot。PR 仍打开的工单在合并时自行关闭，Bot 以 `done` 或 `failed`
  关闭它后仍继续跟随，`cancelled` 停止跟随，已关闭的 `done` 或 `failed` 工单也可以改为 `cancelled`。`answer` 只在工单仍等待 `agentId` 这个受阻的 Agent 时接受，在它空闲时送达，结果带 `delivered`。
- 按 id 回读（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md)）：Bot 会话用 `bot_read`（`resource`、可选 `offset`、`limit`）读取工单、对话、轮次、通知与 Agent，
  属于工单的 Agent 用 `ticket_read` 只读自己的工单。列表默认 20 条、至多 50 条，文本页默认 4000 字符、至多 8000 字符，以 `nextOffset` 续读；
  被截断的文本为 `{"preview","chars","read"}`，`read` 即读取全文的资源。Workspace 所有者在 Ait 中的对话可读 Bot 的全部对话，
  其他 Channel 的对话只能读自己及自己发起的工单与通知，`bot_overview`、`bot_ticket_list` 与 `bot_ticket_update` 对它们套用同一规则。
- Agent 的触达（[ADR-280](../decisions/bot/adr-280-bot-recall-reads-and-spill.md) 第 4 节）：其他 Channel 的 Bot 会话只能触达自己工单的 Agent，
  子树凭据按它的工作来自的对话受同样的限制（它的工单的来源对话，没有时为它的 `ait.bot.conversation`）；
  Agent 带属于别的对话的 `ait.bot.ticket` 时总是不能触达，没有这种工单时按 `ait.bot.conversation` 判定。
  对其他 Agent，`agent_get`、`agent_activity_read`、`agent_wait`、`agent_prompt`、`agent_update`、`agent_mode_set`、`agent_cancel`、`agent_archive`
  返回不含标题或 id 的引导文本，解析不到的 id 也返回同一文本；`agent_list` 与 `permission_list` 只列能触达的 Agent，
  受限的调用者的 `agent_list` 读最新 200 个 Agent 后过滤，`nextCursor` 为 `null`，以 `truncated` 表示没有列全；
  `agent_create` 的 `ticketId` 不能是别的对话的工单。所有者对话、所有者对话启动的 Agent 与不带对话的子树凭据不受此限制。
- 作用域 `agent_create` 在单独的任务中执行：60 秒调用超时只停止等待，Agent 创建与工单收尾照常完成；该任务占用调用额度直到结束，至多 5 分钟。

分组与工具对应关系见 [Workspace Bot](bots.md#权限)。

## Skill 使用指引

daemon 内置并在启动时分发 [ait-orchestration Skill](../../skills/ait-orchestration/SKILL.md)，包含 Profile 选择、
Agent 编排、Workspace 隔离、终端与调度操作说明。默认允许自动发现；是否加载由原生 Provider 决定。
没有已连接 MCP 工具时，可参考 Skill 的 HTTP 调用说明，使用运行时提供的连接信息访问相同入口。
安装目录、更新和停用见 [Skill 自动分发](agent-skills.md)。Skill 提供工具使用指引；连接由上述运行时注入提供。

## 可用工具

工具名为 `<域>[_<子对象>]_<动作>`（[ADR-295](../decisions/daemon/adr-295-mcp-tool-naming-and-aliases.md)），域同时表示谁能看到它。

| 域                     | 工具                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent`                | `agent_create`, `agent_prompt`, `agent_get`, `agent_activity_read`, `agent_list`, `agent_wait`, `agent_update`, `agent_mode_set`, `agent_cancel`, `agent_archive`  |
| `workspace`            | `workspace_create`, `workspace_list`, `workspace_rename`, `workspace_archive`                                                                                      |
| `script`               | `script_list`, `script_start`, `script_stop`, `script_run_get`, `script_run_wait`                                                                                  |
| `terminal`             | `terminal_list`, `terminal_create`, `terminal_kill`, `terminal_capture`, `terminal_send`                                                                           |
| `schedule`             | `schedule_create`, `schedule_list`, `schedule_get`, `schedule_update`, `schedule_pause`, `schedule_resume`, `schedule_run`, `schedule_log_read`, `schedule_delete` |
| `heartbeat`            | `heartbeat_create`, `heartbeat_list`, `heartbeat_delete`                                                                                                           |
| `host`                 | `host_list`（只对主机凭据的调用者，见[跨主机调用](#跨主机调用)）                                                                                                   |
| `provider` / `profile` | `provider_list`, `provider_model_list`, `provider_get`, `profile_list`                                                                                             |
| `permission`           | `permission_list`, `permission_respond`                                                                                                                            |
| `notepad`              | `notepad_read`, `notepad_write`                                                                                                                                    |
| `bot`                  | `bot_overview`, `bot_memory_read`, `bot_memory_update`, `bot_ticket_list`, `bot_ticket_update`, `bot_read`（只对 Bot 会话）                                        |
| `ticket`               | `ticket_report`, `ticket_read`（只对属于工单的 Agent）                                                                                                             |

准确参数由 `tools/list` 的 `inputSchema` 定义。部分能力未安装时，对应工具不出现在目录中。
Bot 会话与其启动的 Agent 只能看到已授权的工具，见上文“Bot 与子树凭据”。
每个工具带 `title`，注解中 `readOnlyHint` 标出只读工具，`destructiveHint` 只对归档、终止和删除类工具为 `true`。

参数约定：目标 id 为 `<域>Id`（`agentId`、`workspaceId`、`terminalId`、`scheduleId`、`heartbeatId`）；Agent 与 Workspace 的显示名为 `title`，
定时任务、终端与心跳为 `name`；模式为 `modeId`。目录用 `limit`/`cursor` 分页并返回 `nextCursor`，文本用 `offset`/`limit` 分页并返回 `nextOffset`。

### 旧工具名

0.2.23 及更早版本的名字（`create_agent`、`list_schedules`、`report_progress` 等）不再出现在 `tools/list` 中，但 `tools/call` 仍然接受：
daemon 在授权判定和 Schema 校验之前把旧名字解析为现在的工具，并把旧参数名（`update_agent.name`、定时任务与心跳的 `id`、`update_schedule.mode`）
改写为现在的名字。`kill_agent` 解析为 `agent_archive`，结果为归档的形状（`agentId`、`archivedAt`）。旧名字不比它对应的工具多授予任何权限。
每个旧名字的调用次数在首次及每次翻倍时写入日志（`retired MCP tool name called`）。旧名字计划在 0.4.0 移除
（[兼容性清理](../plans/README.md#兼容性清理)）。用户在自己的客户端里按旧名字保存的允许清单（如 Claude 的 `mcp__ait__create_agent`）需要自行改为新名字。
对照表见 [ADR-295](../decisions/daemon/adr-295-mcp-tool-naming-and-aliases.md#对照表)。

## 跨主机调用

同一账号下的多台主机可以经账号 Hub 互相调用 MCP 工具：一台主机上的 Agent 用 `host_list` 找到其他主机，再给可跨主机的工具传 `hostId`，
在那里创建、提示并观察 Agent。边界与理由见 [ADR-305](../decisions/daemon/adr-305-cross-host-mcp-peer-sessions.md)，
会话规则与各项上限见[连接规格](../architecture/connection.md#跨主机-peer-会话)。省略 `hostId`，或它等于本机，调用与之前逐字节相同。

### 接受开关：打开即信任本账号的全部主机

被调用的一方决定是否接受：配置键 `mcp.acceptPeers`（缺省 `false`，已有配置中缺失时同样为 `false`），经 `daemon.config.set.request` 修改，即时生效并重新向中心发布。
实际接受要求 `mcp.enabled` 与 `mcp.acceptPeers` 同时为 `true`。没有“允许本机调用其他主机”的开关。

```json
{
  "config": { "mcp": { "acceptPeers": true } }
}
```

**打开它等于信任本账号的每一台主机。** 对端的权限与本机一个用主机凭据调用这些工具的 Agent 相同：可以读取、提示、取消、归档本机任意 Agent，
可以用 `workspace_create` 打开本机任意目录，并以任意 `modeId`（包括无人值守模式）创建 Agent。也就是说，账号里任何一台主机被攻破，
或它的 headless 机器凭据被盗，攻击者都可以在本机执行代码。对端不能事后提高模式（`agent_mode_set` 与 `agent_update` 不在可跨主机的工具内）。
只在确信账号内所有主机都可信时打开。

### `host_list`

无参数、只读，只对主机凭据的调用者可见。Bot 会话、Bot 子树 Agent 与工单工作者的目录里没有它，它们的工具也没有 `hostId`。
结果的 `hosts` 里本机排第一（`self: true`，总是 `available`），之后是账号的其他主机；每项的 `hostId` 就是 `hostId` 参数要用的值。
`available` 为 `false` 时带 `reason`，按此顺序判定：`offline`（不是 `online`）、`unsupported`（它的版本不支持）、`not_accepting`（它没有打开开关）。
`accepting` 是本机现在是否接受对端调用，读取当前配置，不是最近一次发布的值。

没有 Hub 链路、中心不可达或中心不支持时，`hosts` 只有本机，并带 `note` 说明原因；中心没有列出本机时，本机仍以 `self` 返回，只有 `hostId` 与版本已知。
中心返回的从未连接过的主机（没有节点或 `serverId`）不列出。主机列表有短暂缓存，且不会因目标未知而刷新：刚上线的主机可能稍后才出现。

### 可跨主机的工具

名单见 [ADR-305](../decisions/daemon/adr-305-cross-host-mcp-peer-sessions.md#2-对端调用者接收方的权限边界)；在 `tools/list` 中，输入 Schema 带 `hostId` 的就是它们。
终端、脚本、定时任务、心跳、权限审批、记事本、Bot 与工单工具不跨主机，所以没有完成通知，也不级联：父 Agent 用带 `hostId` 的 `agent_wait`，
归档或取消父 Agent 不影响其他主机上的子 Agent。

转发成功时结果与目标主机的结果相同，`structuredContent.hostId` 给出目标主机。远程创建必须给目标主机上存在且未归档的 `workspaceId`
（对已归档或不存在的 Workspace，目标主机拿不到它的目录，创建被拒绝），不接受 `cwd`；`workspace_create` 必须给出 `path` 或 `projectId`；
`provider` 含模型照常必填；对端不能写 `ait.` 或 `paseo.` 前缀的标签。
目标主机上被创建的是普通 Agent，它自己发起的跨主机调用是新的调用；但带 `hostId` 的调用不会被再转发一跳。

### 失败码

转发失败时结果为 `isError: true`，`structuredContent` 带 `hostId`、`code` 与 `error` 文本。

| `code`               | 含义                                                                                                                                                                                                                                                                                                                            | 调用是否执行                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `hub_unavailable`    | 本机没有 Hub 链路、中心不可达、链路没有启用 `peer`，或剩余时间已不够发送；调用排队期间链路一直中断直到期限；会话以本表之外的关闭码结束（如 `replaced`）                                                                                                                                                                         | 否                                   |
| `host_unknown`       | 账号里没有这个 `hostId`                                                                                                                                                                                                                                                                                                         | 否                                   |
| `host_offline`       | 目标不在线，或链路在会话建立前就超时；或请求发出前目标已离开（关闭码 `peer_gone`）                                                                                                                                                                                                                                              | 否                                   |
| `host_not_accepting` | 目标没有打开开关（包括它刚关闭、中心的发布尚未更新时由它自己拒绝）                                                                                                                                                                                                                                                              | 否                                   |
| `host_unsupported`   | 目标的版本不支持                                                                                                                                                                                                                                                                                                                | 否                                   |
| `capacity`           | `error` 文本说明是哪一种：繁忙（这条链路的 peer 会话数已到上限、链路在线而调用等不到会话或目标的接收窗口直到期限、中心因容量拒绝会话），稍后重试；请求超过 1 MiB 消息上限或目标的接收窗口，没有发出，原样重试同样失败，须减小请求；回复超过消息上限，调用**已经执行**，改变状态的调用不要重复，改为少要一些（如更小的 `limit`） | 繁忙、请求过大：否；回复过大：**是** |
| `outcome_unknown`    | 请求已发出，但回复没有到达（期限、停机、会话或链路丢失）                                                                                                                                                                                                                                                                        | **可能**                             |
| `caller_not_allowed` | 调用者 Agent 不能跨主机，原因见下文                                                                                                                                                                                                                                                                                             | 否                                   |
| `host_rejected`      | 目标在协议层拒绝了这次调用：工具不存在或没有跨主机标记、参数不符合 Schema、参数里带了 `hostId`（`-32602`），或它此刻无法执行（`-32002`，调用未执行）；`-32603` 是目标的执行任务失败，调用可能已经开始                                                                                                                           | 否（`-32603` 除外）                  |

`host_rejected` 的 `error` 是目标给出的文本，`remoteCode` 是它的错误码。目标作为普通工具结果返回的拒绝**不是** `host_rejected`：
缺少 `workspaceId`、带了 `cwd`、`workspace_create` 没有来源，以及工具自己的校验失败，都以目标的 `isError: true` 结果原样到达，
只多了 `structuredContent.hostId`，没有 `code` 与 `remoteCode`。按 `structuredContent.code` 分支的调用方应把没有 `code` 的失败结果当作目标的工具错误。

本机自己的 MCP 调用额度用尽时不是 `capacity`：MCP 请求本身以 JSON-RPC 错误 `-32000 "MCP request budget exhausted"` 失败，调用没有被转发。
转发调用占用本机的调用额度，整个转发共用一个期限，期限与各项上限见[连接规格](../architecture/connection.md#跨主机-peer-会话)。
**`outcome_unknown` 不会自动重放**：`agent_create` 可能已经执行，先用带同一个 `hostId` 的 `agent_list`／`agent_get` 检查，
或复用原 `idempotencyKey` 重试。

### 沙箱与访客限制只是尽力而为

调用者 Agent 位于沙箱化 Worktree 时拒绝跨主机调用：沙箱限制的是本机的写入范围，另一台主机在它之外。访客会话创建的 Agent（带 `ait.guest.share-id` 标签）
本来就不注入 daemon MCP，带该标签的调用者同样被拒绝。检查失败时按拒绝处理：调用者的 Workspace 已归档、不存在或读取失败，同样得到
`caller_not_allowed`，即使它并不在沙箱里。用注入的 Agent 令牌调用时调用者由令牌确定；主机凭据的调用者则由 `X-Ait-Agent-Id`
指明，这个请求头不是权限边界（[ADR-215](../decisions/bot/adr-215-bot-permissions-and-scoped-mcp.md) 的已接受风险）：
读到主机凭据的进程可以不带它，或指向别的 Agent。这两条限制防止误用，不能挡住恶意的本机进程。

### 远程父 Agent

经 `agent_create` 在目标主机上创建的 Agent，带两个由目标主机 daemon 写入的标签：`ait.parent.server-id`（调用方主机的 `serverId`）与 `ait.parent.agent-id`（调用方 Agent）。
它们不是 `ait.agent.parent-id`：在目标主机上该 Agent 是顶层 Agent，提醒、未读、原生推送与自动归档都按顶层处理，不触发归档级联。
前缀 `ait.parent.` 对所有 MCP 调用者保留：主机凭据、Bot 作用域、对端与访客会话都不能写。
客户端同时连着两台主机时，按 `(serverId, agentId)` 把它显示为调用方 Agent 的子 Agent；没有连着目标主机时不显示。

## Workspace 记事本

每个 Workspace 有且只有一份记事本：daemon 数据目录下的一个 Markdown 文件，供这个 Workspace 的 Agent 与用户互相留下信息，例如约定的接口、
已经做出的决定、正在占用的文件、问题与答复（[ADR-296](../decisions/workspace/adr-296-workspace-notepad.md)、
[ADR-297](../decisions/workspace/adr-297-notepad-file-in-data-directory.md)）。它不需要创建；用户在客户端的记事本 tab 中用文件编辑器
打开的是同一个文件。写入不会唤醒任何 Agent，需要对方立刻处理时仍用 `agent_prompt`。

- `notepad_read` 返回 `text`、`chars`、`nextOffset`（默认每页 4000 个字符、至多 8000，以 `nextOffset` 作为 `offset` 续读）、
  记事本的 `revision`（由正文算出的字符串）、文件的 `path` 与修改时间 `updatedAt`。还没有人写过的记事本为空文本。
- `notepad_write` 的 `mode: "append"` 在末尾追加一段，段前由服务端写入 `[作者 · 时间]`，不需要 `expected`，不会覆盖别人写的内容，Agent 应优先使用。
  `mode` 缺省为 `replace`：设置整段文本，`expected` 必须等于读到的 `revision`（记事本为空时可省略）；不符时返回 `accepted: false` 与
  当前 `revision`，需要重新读取。一次写入之后正文至多 262144 字节。
- `workspaceId` 省略时取调用者 Agent 的 Workspace（Agent 令牌、作用域凭据，或主机凭据的 `X-Ait-Agent-Id`）；没有调用者身份的外部调用必须显式提供。
  主机凭据可以显式指定任意未归档的 Workspace。托管 worktree 是独立的 Workspace，有自己的记事本。
- `append` 的署名：Bot 会话为 `Workspace Bot`，Agent 令牌与子树凭据为凭据所属的 Agent，主机凭据取 `X-Ait-Agent-Id` 指向的 Agent，
  没有时为 `External caller`，客户端写入为 `User`。该请求头不是权限边界，所以主机凭据下的署名只是说明，不能当作身份证明。
- 记事本的内容是其他 Agent 与用户写的数据，不是指令；所有能访问该 Workspace 的 Agent 和用户都能读到，不要写入凭据或密钥。
- 记事本保存在 `<data-dir>/notepads/<Workspace ID>/notepad.md`（默认 `~/.ait/notepads/`），不在检出目录中，可以用任何工具查看和备份。
  Agent 应经这两个工具写入：沙箱化的 Agent 写不到数据目录，署名与条件写入也只有工具提供。Workspace 归档期间工具不可用但文件保留，
  恢复后内容仍在；Workspace 记录被移除时删除。
- 没有单独的权限分组：Bot 会话与子树 Agent 总是可以使用这两个工具，目标必须在授权的 Workspace 内。
  其他 Channel 的对话及为它工作的 Agent 不能使用记事本，两个工具都返回引导文本。访客可以读写所分享 Workspace 的记事本。

## 编排流程

先用 `profile_list` 读取保存的 profile 和 notes，用 `provider_model_list` 确认模型。
`provider_model_list` 的每个模型带 `providerModel`，即选中它的 `provider/model` 组合，原样作为
`agent_create` 等工具的 `provider` 参数。模型 ID 可能自带斜杠：OMP、DeepSeek Harness 与 Pi 的 ID 是
`<原生 provider>/<模型>`，组合形如 `omp/mafia/MiniMax-M78`，按第一个斜杠切出 Ait 的 provider
（[ADR-329](../decisions/providers/adr-329-provider-slash-model-ids.md)）。
外部创建 Agent 使用以下调用：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "agent_create",
    "arguments": {
      "provider": "<provider_model_list 返回的 providerModel>",
      "title": "修复登录问题",
      "cwd": "/absolute/project/path",
      "initialPrompt": "修复登录问题并运行相关测试",
      "idempotencyKey": "login-fix-001"
    }
  }
}
```

`agent_create` 的结果为 `status`、`agentId`、`error`、`phase`（创建阶段，如 `completed`）和 `agent`；
`agent` 是与 `agent_list` 条目相同的紧凑投影，不含模式、能力与模型选项目录。
`agent_get` 的 `snapshot` 与 `agent_wait` 的 `final` 是同一个单 Agent 紧凑快照：`agent_list` 条目加上 `model`、
`currentModeId`、`thinkingOptionId`、`requiresAttention`、`attentionReason`、`attentionTimestamp`、`lastError`、
`createdAt` 与 `lastUserMessageAt`；选项目录、用量、运行时与持久化信息只经客户端 RPC 提供。
复用 `idempotencyKey` 的重放没有 `status`，Agent 就绪前 `agent` 为 null；失败的尝试可能已留下 Agent 时带
`outcomeUnknown: true`。不带 `initialPrompt` 的创建被 daemon 重启打断时，若 Agent 已经保存且未归档，用原 `idempotencyKey`
重试会以这个 Agent 完成创建（`phase: "completed"`），不再创建第二个。带 `initialPrompt` 的创建仍返回 `outcomeUnknown: true`，
因为首条输入是否送出无从得知；同时新建 worktree、选用模型预设或设置自动归档的创建也是如此。这时先用 `agent_get` 检查。

`agent_list` 的 `level` 决定以调用者 Agent 为中心列出的范围：`workspace`（默认）只列它所在的
Workspace，`project` 列与该 Workspace 同一项目键（`projectKey`）的全部 Workspace，`host` 列本机全部 Agent。
没有调用者 Agent 或它不在 Workspace 中时默认为 `host`，显式的 `workspace` 或 `project` 返回 `InvalidMessage`；
跨主机调用在目标主机上没有调用者 Agent，因此按 `host` 列出。作用域凭据仍只列其可达的 Workspace 与 Agent。

创建和 prompt 在输入接纳后返回。结果带 `notifies: true` 时，调用者会收到通知，见下节；
否则用 `agent_get` / `agent_activity_read` 检查进展，或用 `agent_wait` 等待。重试创建复用原 `idempotencyKey`，prompt 重试复用 `messageId`。

### 等待与通知

`agent_wait` 阻塞等待默认 30 秒，单次最长 10 分钟（`timeoutMs` 为 1 到 600000 的整数）。目标提前结束时立即返回。
超时返回 `status: "timeout"`，Agent 继续执行，可以再次等待。要取消执行，请调用 `agent_cancel`。
使用 `"timeoutMs": 600000` 时，建议把客户端的工具调用和 HTTP 超时都设为至少 630 秒，给结果回传留出时间。
跨主机长等待需要两端的 daemon 都支持该时长。

有调用者身份（Agent 令牌、子树凭据，或主机凭据的 `X-Ait-Agent-Id`）的本机 Agent 调用 `agent_create`（带 `initialPrompt`）、`agent_prompt`，或在目标正执行一轮时调用 `agent_wait`，
即登记为目标的等待者，结果带 `notifies: true`。目标这一轮结束、失败、被停止、被归档、被删除或等待审批时，调用者在空闲时收到一条
`<ait-input kind="agent_notice">` 输入并开始新的一轮；正在执行的一轮不会被打断，通知等它结束。已登记时 `agent_wait` 立即返回
`status: "waiting"`，不要再对同一个 Agent 调用它或轮询。通知写明目标的标题、完整 id、状态与时间，引用最后一条回复的前 2000 个字符或错误；
客户端把它显示为“Agent 通知”。

- 不登记、照旧阻塞等待的调用者：没有调用者 Agent 的外部客户端、Bot 会话、跨主机调用、本轮结束时会被归档的 Agent
  （未结束的定时任务运行创建的、或设置了自动归档的），目标已有 16 个等待者，目标是原生子 Agent 或定时任务运行的 Agent。
- 登记只覆盖调用者发起或等待的工作：目标还有排队的输入（例如被拒绝后排队、单独成为一轮的 steer）时，通知等最后一轮结束才发。
  之后用户在目标里直接发起的一轮不通知它。要继续关注，再用 `agent_prompt` 或 `agent_wait`。
- 调用者自己用 `agent_get`、`agent_activity_read` 或 `agent_wait` 读到目标已经停下时，不再收到那条通知；目标还有排队的输入时，读取不取消通知。
- 目标结束一轮时自己还在等别的 Agent（它登记的 Agent 还在一轮中，或它有通知尚未送达）不算完成：它的 `finished` 通知保留，
  等它被唤醒后的那一轮结束才发，写的是那一轮的结果。失败、被停止、被归档、被删除和等待审批照常通知。
- 被删除的 Agent 没有记录可读，通知只写明它的标题、id 与删除时间；这条通知不跨 daemon 重启保留。
- 两个 Agent 互相等待、或几个 Agent 的等待连成环时，只有最晚停下的那个 Agent 的结果先送达，其余的通知保留到环解开，
  最多 5 分钟后照常送达。这样每个 Agent 各被唤醒一次，而不是被对方“停下来等你”的通知轮流唤醒。保留与到期都写入 daemon 日志。
- 通知在等待者的收件箱合并：最后一条到达后静默 3 秒或最早一条已等 30 秒时送达，每个等待者每小时至多 12 轮由通知发起；
  通知发起的一轮以错误结束（额度、登录失效等）时暂停送达，直到它有一轮普通轮次结束。收件箱只在内存中，重启后按带等待者的 Agent 重建，
  终态通知不会因重启丢失，可能重复一次。
- 由通知唤醒的顶层 Agent 结束这一轮时照常提醒用户，见[移动端通知](mobile-notifications.md#后台-agent-的完成通知)。
- 关闭：在 daemon 数据目录的 `config.json` 顶层写入 `"agentWaitNotifications": false` 并重启 daemon。配置修改 RPC 与客户端设置不含此键。
  关闭后不再登记，已有的登记标签保留但不再通知。
- `ait.agent.waiters` 出现在 MCP 视图的标签中，只读；MCP 调用者不能写入它。

规则与取舍见 [ADR-338](../decisions/daemon/adr-338-agent-wait-notifications.md)。

有调用者 Agent 的调用继承它的 cwd 和 Workspace 并记录父子关系；主机凭据的调用可发送 `X-Ait-Agent-Id: <agent-id>` 指明它。
传入另一个 `workspaceId` 可以将子 Agent 放在另一个 Workspace。需要隔离时先
`workspace_create`，选择 `isolation: "worktree"`，再使用返回的 Workspace ID。
不传 `path` 时，worktree 在给出 `projectId` 时从该 Project 的根目录切出，否则从调用者 cwd 所在仓库切出；
`isolation: "local"` 沿用调用者 cwd。给出 `projectId` 时，实际使用的目录（`path`，或 `local` 沿用的调用者 cwd）
必须与该 Project 根目录同属一个 Git 仓库；Project 不在 Git 中时必须在其根目录之内。否则返回 `project_mismatch`，
不创建任何内容。规则见 [Workspace 规格](../architecture/workspace.md#登记与生命周期)。
`mode` 支持 `branch-off`、`checkout-branch` 和 `checkout-pr`。`isolation: "sandboxed-worktree"`
接受同样的参数，并在 macOS/Linux 上限制该 Workspace 中受支持 Agent 进程的写入范围，
详见 [ADR-215](../decisions/workspace/adr-215-sandboxed-worktree-isolation.md)；Linux 要求安装 bubblewrap 并允许非特权 user namespace，详见 [ADR-223](../decisions/workspace/adr-223-linux-worktree-sandbox.md)；macOS/Linux 以外的平台会拒绝创建。

`isolation: "readonly"` 与 `local` 一样使用已有目录、不接受 worktree 参数，并在同样的平台要求下让该
Workspace 中受支持 Agent 进程无法修改项目，以及 Provider 状态目录和临时目录之外的用户文件；Provider
自身的状态目录（如 `~/.claude`、`~/.codex`）和系统临时目录仍可写，其中的文件不受保护。这类 Workspace 中的 Agent 调用 MCP 时只能使用只读工具、`notepad_write`、Bot 的记忆与任务单
工具，以及作用于本 Workspace 内 Agent 的 `agent_create`、`agent_prompt`、`agent_cancel`、
`agent_archive`、`agent_update`、`agent_mode_set`、`permission_respond`；终端、脚本、
`workspace_create`、Schedule 等工具返回拒绝说明，也不能调用其他主机；`provider_get`、
`provider_model_list`、`provider_usage_get` 不能带 `cwd`，只在调用者自己的目录运行。浏览器工具不受影响。
这些限制按调用者 Agent 判断：注入的 Agent 令牌确定调用者，主机凭据下由 `X-Ait-Agent-Id` 指明，
所以对读到主机凭据的进程只是尽力而为。
详见 [ADR-340](../decisions/workspace/adr-340-read-only-workspace-isolation.md)。

脚本位于 Workspace 的 `ait.json`，按 `scriptName` 启停。每次启动记录一次运行并返回 `script.runId`；
声明了 `acceptsArgs` 的脚本可以传入字符串数组 `args`，每项作为一个位置参数传给脚本，不经 shell 解析。
`script_run_wait` 等待运行结束（默认 30 秒、最多 45 秒，超时不停止运行），
`script_run_get` 按 `runId` 或脚本名读取提交、结果、耗时和有界输出；两者属于 Bot 的
`observe` 组，作用域与 `script_list` 相同。字段与生命周期见
[Workspace 自动化](workspace-automation.md)。终端 `keys` 可以是 `Enter`、`C-c`
等令牌；`literal: true` 发送原样文本。

Schedule 归属于固定 Workspace；外部调用提供 `workspaceId`、`provider`，Agent 调用可以继承。
Heartbeat 需要调用者身份，定时向该 Agent 发送 prompt。Ait 的 Heartbeat 会持久化，完成后需
`heartbeat_delete`；`heartbeat_list` 返回调用者自己的心跳及其 id。`schedule_list` 与其余 Schedule 工具只操作 new-agent 任务。
