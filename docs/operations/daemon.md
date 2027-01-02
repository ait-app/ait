# daemon：启动、配置与连接

`aitd` 是 Ait 唯一的 Rust 服务入口。它负责 Project/Workspace、原生 Provider 会话、
Git/文件、终端、语音、调度和浏览器能力。源码边界见 [当前架构](../architecture/README.md)。
标准 MCP 客户端通过 `/mcp/agents` 使用编排工具，配置和用法见 [MCP 手册](mcp.md)。

## 启动与配置

```sh
cargo run -p daemon --bin aitd -- --listen 127.0.0.1:7316
```

所有启动方式优先从 `AIT_SERVER_TOKEN` 读取凭据，要求 32–256 字节可见 ASCII、无空格。
未配置时自动生成并复用 `<data-dir>/local-api.token`（0600）；Desktop 使用同一个 token。
不从命令行、URL、TOML 或 `.env` 自动加载服务凭据。

| 参数                   | 环境变量                | 默认值                                 |
| ---------------------- | ----------------------- | -------------------------------------- |
| `--data-dir`           | `AIT_SERVER_DATA_DIR`   | `~/.ait`，见下文旧目录查找顺序         |
| `--listen`             | `AIT_SERVER_LISTEN`     | `127.0.0.1:7316`                       |
| `--mcp-socket`         | `AIT_SERVER_MCP_SOCKET` | 不监听 Unix socket                     |
| `--config`             | 无                      | `<data-dir>/config.toml`，不存在则跳过 |
| `--log-level`          | `AIT_SERVER_LOG_LEVEL`  | `info`                                 |
| `--web-origin`，可重复 | 无                      | 无额外浏览器来源                       |

启动配置优先级为命令行、环境变量、TOML、默认值。目录不接受 TOML 覆盖。
空或只含空白的 `AIT_SERVER_DATA_DIR` 视为未设置，`HOME` 同理：此时须显式指定数据目录。
显式 `--config` 指定的文件必须存在，未知字段和无效内容会拒绝启动：

```toml
listen = "127.0.0.1:7316"
# macOS / Linux 可选；路径须为绝对路径，父目录须存在。
# mcp_socket = "/absolute/private-directory/mcp.sock"
log_level = "info"
web_origins = ["http://localhost:8081", "http://127.0.0.1:8081"]
```

daemon 加载配置后把进程工作目录切到数据目录，启动它的目录此后可以删除：子进程继承工作目录，
目录消失后它们无法启动。相对的 `--data-dir` 与 `--config` 仍按启动目录解析；运行中才读取的路径
（如 `AIT_SERVER_*_BIN`）须写绝对路径。未带 `cwd` 的 Provider 用量查询以数据目录为缺省目录。

支持 IPv4、IPv6、具体网络地址和通配监听；端口 `0` 用于隔离测试。通配监听的客户端使用
具体地址连接。桌面 Host 设置保存监听 IP/端口，环境变量可覆盖设置。
浏览器页面来源须显式配置 HTTP loopback origin，包含端口且不带路径。

`--mcp-socket` 在现有 TCP 监听之外增加 MCP 专用 Unix socket，使用 `0600` 权限及相同 Bearer
鉴权。socket 上只暴露 `/mcp/agents`，连接示例和清理规则见 [MCP 手册](mcp.md#unix-socket-监听)。

`AIT_SERVER_*` 是兼容名称。未显式指定数据目录时，独立 daemon 与桌面依次使用已存在的
`~/.ait`、`~/.ait-server-desktop`、`~/.ait-server`；都不存在时创建 `~/.ait`，旧目录不会被移动
（[ADR-216](../decisions/clients/adr-216-default-data-directory-ait.md)）。开发桌面默认使用 `.tmp/ait/server`，开发 Web 默认使用 `.tmp/app/server`。
`AITD_BIN` 可指定已构建的 daemon；新默认构建产物为 `target/debug/aitd`。

桌面启动内置 daemon 时按白名单透传 Provider 启动环境：八个 `AIT_SERVER_*_BIN`
（`CODEX`、`CLAUDE`、`ANTIGRAVITY`、`OPENCODE`、`DEEPSEEK_HARNESS`、`PI`、`OMP`、`MINIMAX_CODE`）
以及 `AIT_SERVER_DEEPSEEK_HARNESS_PROFILE`、`AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT`，取值原样保留。
其余 `AIT_SERVER_*`（监听、数据目录、日志、token 等）仍被剥离，由桌面显式注入自身配置；
非 `AIT_SERVER_` 前缀的环境不受影响。独立启动的 daemon 直接读取进程环境，不经过该白名单。

### Git 工作树子命令

在「设置 → 对应主机 → 工作区 → Git 工作树」中选择 Git（默认，配置值 `worktree`）、LayerFS（`layerfs`）或 cow（`cow`）。
选择 cow 时，Host 用 `git cow` 执行工作树操作。例如，`git worktree list --porcelain` 会变为 `git cow list --porcelain`。
保存后下一次操作生效，无需重启。

选择 LayerFS（配置值 `layerfs`）会启用 LayerFS 工作树后端（支持 Linux 与 macOS）。daemon 已包含 `git-layerfs` 库，因此只需在本机 `PATH` 中安装原版官方 `layerfs`（2.0.1 及以上），无需安装 `git layerfs` 命令；自行安装的 `git layerfs` 与 Ait 各用各的数据，互不管理对方的工作树。Ait 会在 `<worktrees>/.layerfs` 下维护独立的 LayerFS home 与按仓库隔离的 Store，启动时自动重挂已有工作树（最多等 20 秒，之后在后台继续，不妨碍 daemon 启动），后台定期保存工作区检查点并在仓库空闲后压缩 Store；当某个工作区完成构建并回到空闲状态（无运行中的 Agent、脚本、初始化或前台终端任务）后，daemon 会在后台自动把该工作区中干净的源码与构建／依赖缓存共享给同一仓库后续新建的工作树，无需任何额外设置或手动操作，也不会在构建进行中采样半成品。即使之后把配置切回 `worktree`，已创建的 LayerFS 工作树仍会按元数据安全卸载和清理。单条 `layerfs` 命令超过 120 秒（保存和压缩为 15 分钟）会被终止并报错；卸载失败，或读不到系统挂载表时，删除会停下来，保留文件。LayerFS 2.0.1 的进程意外结束后，工作树恢复到最近一次检查点（每 2 分钟一次，以及工作区转为空闲后的去抖保存）；若此后有过提交或暂存，则改为检出 `HEAD`，检查点里被覆盖的未提交文件另存到仓库的 `.git/layerfs/saved`。

LayerFS 工作树在「设置 → 对应主机 → 存储」中显示为共享去重存储，界面不写后端名称。页面顶部的「共享工作区存储」汇总逻辑总大小、实际磁盘占用、去重节省空间与可回收空间；这些工作树的大小直接取自 LayerFS，不遍历挂载点。「压缩回收空间」会保存工作树、临时卸载空闲的工作树、压缩各 Store，再重新挂载；正在使用的工作树会跳过并提示。「健康检查」对各 Store 执行 `store doctor`。界面只显示不含后端细节的消息；检查或压缩失败时，在 daemon 日志中搜索 `LayerFS Store` 可以找到出错的 Store 和原文。Linux 主机周期轮询空闲且干净的 LayerFS 工作树时，若 Git 元数据与 LayerFS 状态都没有变化，会沿用上次结果，减少在挂载点上启动 Git 子进程。

选择 LayerFS 后，不在 Git 中的项目也能新建「隔离工作区」和「沙箱化隔离工作区」：Ait 为项目目录建立写时复制的副本，Agent 只改副本。完成后在 Workspace 标题栏菜单中选择「应用改动回原目录」；原目录中的同一文件也改过时，会先列出冲突，确认后才覆盖。首次创建需要读入整个目录，大目录会较慢。归档会删除副本，未应用的改动随之丢失，原目录不受影响。即使之后切回 Git，已有的隔离工作区仍可应用改动和归档。

在 LayerFS 工作树中，Agent 每一轮开始和结束时、以及请求审批时也会保存检查点。有文件改动的轮次在对话的改动卡片中提供「回滚文件到此轮」和「从此轮分叉工作区」。回滚会替换工作区里的全部文件（包括 Git 忽略的文件），不改变 Git 提交和对话；如果提示有程序仍在使用目录，请先关闭该工作区的终端和脚本再重试。

也可以通过 `daemon.config.set.request` 发送 `{"config":{"gitWorktreeSubcommand":"layerfs"}}`。
配置也接受其他子命令名（省略 `git` 和参数），只能这样设置。使用 cow 或其他子命令前，请先确认该主机上的 Git 能找到它，且它兼容 `worktree` 的参数和 `list --porcelain` 输出格式。
这项设置只影响 daemon 发起的工作树操作，终端和项目脚本中的命令保持原样。

### MCP 配置与跨主机接受

`mcp.acceptPeers` 经 `daemon.config.set.request` 修改，即时生效。它缺省为 `false`：打开后同账号其他主机上的 Agent 可以调用本机的部分 MCP 工具，
等于信任账号内的每一台主机，并且要求 `mcp.enabled` 同时为 `true`。daemon 在每条新的 Hub 链路上以及每次变化后向中心发布是否接受。含义、风险与排查见
[MCP 手册](mcp.md#跨主机调用)。

### Hub 事件与中心原生通知

发布 Hub serve 后，daemon 根据 `welcome.center_methods` 自动上报已提交事件及
project / workspace / agent 轻量目录。重试记录保存在数据目录的 `hub/publications.json`，
与认证的中心地址及 node session 隔离。详细边界见
[ADR-181](../decisions/daemon/adr-181-hub-host-publication.md)。

客户端完成 Hub access 的设备注册、前台心跳和事件订阅，且中心已配置 APNs / FCM 后，
设置 `AIT_SERVER_HUB_NOTIFICATIONS=true`（或 `1`）并重启 daemon，将新事件的原生通知
交给中心。独立启动默认值为 false，继续使用在 daemon 上注册的 token；Desktop 启动内置 daemon 时默认设为 true。`false` / `0`
显式关闭，其他值拒绝启动。已有 journal 事件保留入队时的投递决策。

## 身份、数据与关闭

同一数据目录由 `instance.lock` 的 OS 文件锁排他管理。`server-id` 是原子保存的稳定身份，
`instance_id` 每次启动变化；身份损坏会拒绝启动。Unix 新建目录使用 0700 权限。

当前 Project/Workspace 位于 `projects/`，Agent runtime 与时间线位于 `agents/`。
具体数据归属由能力包维护，不把目录记录和原生 Provider 历史视为同一个存储。
旧版本留下的 `catalog.sqlite3` 与 `catalog-v1-backup-*.sqlite3` 不再被读取，可以删除。旧实现的 Project 数据格式不由当前 daemon 自动转换。

SIGINT、SIGTERM 和关闭 RPC 会停止接纳新连接、释放订阅、回收所属 Provider/终端资源，
再释放实例锁。重启 RPC 在同一进程中重新组装服务。桌面只停止自己创建的 daemon 子进程。
开启 **Host → Daemon → Keep daemon running after quit** 后，退出时 daemon 继续运行，连接信息写入
数据目录的 `desktop-daemon.json`（0600，含访问 token）；下次启动经认证与 PID 校验后重新接管，
见 [ADR-128](../decisions/clients/adr-128-desktop-daemon-keep-running.md)。
「立即重启以更新」不受该开关影响，总是把仍存活的 daemon 交给更新后的应用，运行中的 Agent 与终端不会因更新中断；
交接后 60 秒内应用仍未开始退出（例如 macOS 的 Squirrel 一直没有取到更新包）时，应用不安装更新直接重新启动并接管该 daemon，
`main.log` 记录 `restart to update never began quitting`，更新留待下次安装；
新版本接管的若是旧版本启动的 daemon，会每 30 秒确认一次没有 `running`／`initializing` 的 Agent、也没有活动状态为 `working` 的终端，
确认空闲后才在同一地址与 token 上换用新二进制，查询失败按忙碌处理，见 [ADR-341](../decisions/clients/adr-341-desktop-daemon-survives-app-updates.md)。

从 0.3.24 或更早版本升级时，先确认主机已换用 0.3.25 或更高版本的 daemon，再重启已有的沙箱 Agent。
只有新 daemon 启动的进程才受[数据目录读取限制](../decisions/workspace/adr-1143-sandbox-daemon-state-read-boundary.md)保护。
仅重启桌面应用可能仍在使用原进程。

日志使用 `daemon ready listen=...` 表示监听就绪；客户端仍需通过认证握手确认服务可用。
桌面就绪探测超时或断线不会关闭仍存活的 daemon；重试启动会连接同一进程，显式停止或重启仍有效。
跨桌面会话接管失败时保留交接记录供重试，不启动竞争进程，见 [ADR-207](../decisions/clients/adr-207-desktop-daemon-readiness-ownership.md)。

### 从 0.3.x 及更早版本升级到 0.4.0

1. 停止使用该数据目录的 daemon 并备份整个目录。若启用了退出后继续运行，先确认 daemon 已停止。
2. 先用 0.3.30 打开同一数据目录。逐个打开需要从 `.ait-notebook.md` 导入内容的 Workspace 记事本，
   确认正文已保存到数据目录。启动一次只能完成 Agent 与旧 Bot 的清理，不能代替打开记事本。
3. 按[项目配置迁移说明](workspace-automation.md#文件位置与读取规则)整理 `ait.json`，正常关闭 0.3.30。
   如果有 `agents/agents.json`，检查它是带 `agents` 数组的对象。先更新客户端，再更新 Host。
4. 若 0.4.0 报 `invalid Agent runtime registry`，先保留原文件。若顶层仍是数组，回到升级前的备份，
   用 0.3.30 完成上述步骤。若已是对象，请按文件损坏排查，避免清空或手工覆盖记录。

其他变更见 [0.4.0 变更日志](../../CHANGELOG.md#040---2026-12-27)，包括 [MCP 调用迁移](mcp.md#旧工具名)和 OpenCode 最低版本。

## HTTP 与浏览器认证

| Endpoint                      | 认证                                   | 行为                             |
| ----------------------------- | -------------------------------------- | -------------------------------- |
| `GET /healthz`                | 无                                     | 存活检查                         |
| `GET /readyz`                 | 无                                     | ready 时 200，draining 时 503    |
| `GET /v1/server/info`         | Bearer                                 | 身份、监听地址、版本、能力和预算 |
| `GET /v1/ws`                  | Bearer，或浏览器一次性票据             | WebSocket 升级                   |
| `POST /v1/auth/ws-ticket`     | Bearer 与已允许的 Origin               | 浏览器 WebSocket 一次性票据      |
| `GET /api/files/download`     | 一次性文件 token；保留 visitor binding | 完整文件流，token 单次消费       |
| `OPTIONS /api/files/download` | 已允许的 Host/Origin                   | 下载 GET 预检，不消费 token      |

```sh
curl http://127.0.0.1:7316/readyz
curl -H "Authorization: Bearer $AIT_SERVER_TOKEN" http://127.0.0.1:7316/v1/server/info
```

路由检查 Host 和 Origin，拒绝重复认证头。浏览器 transport 先交换短时一次性票据，
再通过 WebSocket 子协议发送票据；服务 Bearer 不放入 URL。文件下载使用文件接口单独
签发的一次性 token。桌面通过主进程 transport bridge 提供认证。

来自其他机器的直连（来源地址不是回环）在握手中提出 `permessage-deflate` 时，daemon 接受并压缩不小于 1 KiB 的帧；
是否提出由客户端平台的 WebSocket 实现决定，没有配置项。本机连接不压缩，经同机反向代理或 SSH 转发到达的连接也按本机处理。
经在线服务（Hub）到达的会话在中心支持 `deflate` 且客户端能解压时，由 daemon 压缩不小于 1 KiB 的消息，同样没有配置项。
消息上限与错误不变，规则见[连接规格](../architecture/connection.md#http-入口与鉴权)。

浏览器下载的 GET/OPTIONS 复用现有 Host/Origin 校验，只向明确允许的来源返回精确 CORS，
仅允许 GET 与 Authorization 请求头，不使用通配来源、cookies 或 credentials 放宽。
被拒绝的来源与 OPTIONS 不消费 grant；实际 GET 仍使用原有一次性 token/visitor 校验，
无效、过期或已消费 token 仍返回 403。其他路由的 Bearer 要求不变。
这是 [ADR-239](../decisions/providers/adr-239-persisted-timeline-export-downloads.md)
对 ADR-049 换票端点专属 CORS 规则的限定扩展，而不是新的通用下载认证系统。

独立 Web 开发入口：

```sh
npm run dev:mobile
```

脚本构建共享 UI 依赖和 daemon，启动 Expo Web，并配置两个本机页面来源。
连接表单填写实际服务地址和 token。更多说明见 [移动端与 Web](../../apps/mobile/README.md)。

## WebSocket 与能力

功能 crate 通过一个完整服务安装，`implemented_capabilities` 汇总全部功能 crate 声明的方法。
基础连接与 relay 方法始终可用；业务后端的安装、认证和模型状态由调用结果与诊断表达。
组装边界见 [ADR-100](../decisions/daemon/adr-100-crate-level-service-installation.md)。

客户端首先发送 hello，协商协议与所需方法：

```json
{
  "type": "hello",
  "client_id": "local-client",
  "protocol": { "major": 1, "min_minor": 0, "max_minor": 0 },
  "capabilities": ["server.info", "connection.ping"],
  "required_capabilities": []
}
```

响应 `type=server_info` 包含连接身份、协商结果和服务信息。`info.capabilities` 表示可协商
方法；`info.implemented_capabilities` 表示组件已声明处理器的方法；行为版本由 feature 标记区分。
不要用历史报告中的数量判断当前能力。未知 required capability 拒绝握手；未协商的方法
不能调用。已登记占位方法返回 `not_implemented`，未知方法返回 `method_not_found`。

```json
{ "type": "request", "request_id": "r1", "method": "connection.ping", "params": { "nonce": "n1" } }
```

```json
{ "type": "response", "request_id": "r1", "result": { "nonce": "n1" } }
```

订阅归物理连接所有，断开时释放。`subscription.release.request` 幂等释放本连接订阅；
重连需重新订阅。输入幂等键由具体创建/发送方法定义，`request_id` 只关联响应。
终端使用对应 binary frame，浏览器回传使用对应 response envelope，不能替换为普通 RPC。

公开的 `server.*`、`server_info` 和 HTTP 路径保留协议拼写。
方法名称和消息方向由各 Rust 组件声明，通过功能 crate 的 `capabilities::implemented_methods`
汇总；公共元数据类型见 `crates/model/src/methods.rs`。SDK 与适配器见
[客户端说明](../../packages/client/README.md)和 [协议说明](../../packages/protocol/README.md)。

## Provider 与扩展能力

- Codex 使用本机 `codex app-server`；`AIT_SERVER_CODEX_BIN` 覆盖程序路径。
- [CodexCloud](../architecture/providers/README.md#codexcloud) 使用同一个可执行文件。用 Host 账号通过
  ChatGPT 登录 Codex，确认 `codex exec --help` 列出 `--cloud` 和 `--env`。新建 Agent 时选择
  **CodexCloud**，在发送第一条消息前选择模型，或保留 **Cloud default** 让云端选择。
  如果只看到默认项，请在 Host 上确认 `codex exec --help` 列出 `--model`，且 `codex debug models` 能返回模型目录。
  如果云端账号无法使用指定的模型，可在草稿里重新选择。已启动的云端线程沿用原模型，换模型请新建 Agent。
  在“云端环境”中可自动识别 GitHub 仓库，或填入账号可访问的已保存环境 ID。
  SDK 可通过 `listProviderModels("codex-cloud", { cwd })` 获取候选项，创建 Agent 时在 `model` 中传入模型 ID。
  在 `featureValues.environmentId` 填写环境 ID，省略或传 `auto` 时自动识别。
  super workspace 会额外使用一轮核对所有成员，请确保云端有权读取每个仓库。提交前先推送需要的代码，
  云端修改不会自动写回本地。
- [Claude Code](claude-code.md)使用本机认证与原生会话；`AIT_SERVER_CLAUDE_BIN` 覆盖路径。
- [DeepSeek Harness](deepseek-harness.md)默认使用原生 Web Host；设置 `AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT=acp` 时改用 stdio ACP。
- [OpenCode](https://opencode.ai/docs/) 需要 2.x（最低 2.0.25）。按官方方式安装，如 `npm install -g @opencode/cli`，
  在 Host 上用 `opencode --version` 检查版本。`AIT_SERVER_OPENCODE_BIN` 可覆盖程序路径。
  用 `opencode auth login` 配置 CLI 登录，配额查询不再直接读取旧 `auth.json`。
  详见 [OpenCode 适配器](../architecture/providers/README.md#opencode)。
- [Antigravity CLI](antigravity.md)使用官方或 Homebrew 安装的 AGY；`AIT_SERVER_ANTIGRAVITY_BIN` 覆盖路径。
- [Pi](pi.md)使用本机 `pi --mode rpc`；`AIT_SERVER_PI_BIN` 覆盖程序路径。
- [Oh My Pi](oh-my-pi.md)每个 Agent 运行一个官方 `omp --mode rpc-ui` 进程，直接使用原生 RPC；`AIT_SERVER_OMP_BIN` 覆盖程序路径。
- [MiniMax Code](minimax-code.md)使用官方 `mcode acp`；`AIT_SERVER_MINIMAX_CODE_BIN` 覆盖程序路径。
- 上述 `AIT_SERVER_*_BIN` 与 DeepSeek Harness 的 `PROFILE`/`TRANSPORT` 覆盖由桌面按白名单
  透传给内置 daemon（见[启动与配置](#启动与配置)）；其余 `AIT_SERVER_*` 环境不会进入内置 daemon。
- [语音与听写](speech.md)默认使用离线模型，也支持文档列出的远端后端。
- GitHub/Forge 操作使用当前机器上的 Git、`gh`、`glab` 或 `cnb`。

原生 Provider 凭据由对应程序保存。Ait 连接 token 与 Provider 凭据用途不同。
更多行为边界见 [分类 ADR](../decisions/README.md)，验证范围见 [报告索引](../archive/reports/README.md)。

Linux 无人值守运行支持 `aitd login` 和 `aitd run`，
接入条件与命令见 [无人值守 daemon](headless-daemon.md)。

## 用量账本

每台 Host 在 `<data_dir>/agents/usage.sqlite3` 记录它发起的 Provider（harness）调用，以及可获得的请求级 token 用量，
设计见 [ADR-246](../decisions/providers/adr-246-harness-usage-ledger.md)，规格见 [Provider 规格](../architecture/provider.md#harness-用量账本)。

- **启动与关闭**：账本在启动时打开，把上次运行遗留的 `running` 调用标记为 `interrupted`；关闭时写完队列再退出。
  文件无法打开时 daemon 记录 error 日志并继续运行但不记录，此时 `provider.usage.ledger.request` 返回 `unsupported_capability`。
  账本写入失败只记日志，不影响或延迟轮次。
- **保留期**：明细行（`calls`、`requests`）保留 90 天，`daily_usage` 日汇总（UTC 日）无限期保留。
  按 `outcome` 分组只读明细行，因此只覆盖 90 天窗口；`missing_calls` 等其他计数来自日汇总。
- **隐私**：不记录提示词或输出文本、文件路径和凭据；数据留在本机，不进入 Hub outbox，也不上传。
- **可信度标记**：调用的 `usage_status` 为 `exact`（每个请求都是 `request` 边界且完整）、`lower_bound`（可能漏记）或
  `missing`（无请求或 Provider 不上报）；请求的 `boundary` 为 `request`、`turn` 或 `cumulative_delta`。
  失败、取消或被中断的调用可能丢失进行中的请求，因此永远不是 `exact`：有请求时为 `lower_bound`，没有时为 `missing`。
  应用对含 `lower_bound` 或 `missing` 调用的数值显示“≥”。

### 各适配器的精度

| Provider                | 边界               | 说明                                                                                                            |
| ----------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Claude                  | `request`          | 含子 Agent 帧（有则计入）                                                                                       |
| Codex                   | `request`          | `input` 已扣除缓存读写；`cache_write` 取 `cacheWriteInputTokens`，缺失时为 0；子 Agent 线程在父轮次运行期间计入 |
| Pi、OMP                 | `request`          |                                                                                                                 |
| MiniMax                 | `turn`             | 整轮合计                                                                                                        |
| Antigravity             | `cumulative_delta` | 累计值求差；进程重启后的第一轮只作基线，该调用显示为 `missing`                                                  |
| OpenCode、ACP、DeepSeek | `missing`          | 只有调用次数                                                                                                    |
| 摘要与标题调用          | `missing`          | 只有调用次数                                                                                                    |

### 已知限制

- Claude 在轮次结束后才到达的后台子 Agent 帧不计入；Codex 子 Agent 线程在父轮次结束后才上报的用量同样不计入。
- OMP 子 Agent 的 token 不计入。
- 心跳提示沿用该 Agent 自己的来源（通常为 `user`）；定时任务创建的 Agent 来源为 `schedule`，按标签查找。
- MiniMax 与 Antigravity 的缓存语义按其上报原样映射，缓存可能与 `input` 重叠。
- Pi 的一个分段在接近显示事件上限时可能被丢弃，并记录警告。

### 查询与客户端

`provider.usage.ledger.request` 按 `from`（含）和 `to`（不含，毫秒）汇总，范围最长 400 天，
`groupBy` 取 `provider`、`model`、`source`、`outcome` 或 `day`。客户端读取 `features.providerUsageLedger`
协商；SDK 为 `DaemonClient.listUsageLedger`。应用的 Usage 对话框 → History 标签页显示 24 小时 / 7 天 / 30 天，
汇总所有 Host，不可达的 Host 单独列出；Host 设置页显示 30 天合计。

## 统一发布与本地 API 凭据

直接启动、`aitd run` 和 Desktop 内置 daemon 使用同一发布流程：daemon 持有机器授权，
自行注册节点、续租与重连。未登录时仍提供本地 API。在线业务只使用 Hub，下载使用独立 Relay。

本地 API token 的生成与覆盖规则见[启动与配置](#启动与配置)。机器授权的登录、运行中交接、
状态查询、完整断开和恢复统一见[无人值守 daemon](headless-daemon.md#运行中的授权与统一断开)。
显式断开会清除机器授权，重启不自动上线；本地 API token、任务和工作区数据保留。
