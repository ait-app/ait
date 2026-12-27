# Linux/macOS 无人值守 daemon

中心需要支持 device authorization 和 Hub serve（声明全部 `hub_features`），并开启 `DEVICE_AUTH_ENABLED`、
配置机器授权签名与回执密钥；旧中心仅支持 Relay 业务连接时不能使用当前客户端。Linux 的 systemd、
macOS 的 launchd 安装与管理由外部脚本负责。

## 获取 daemon

从 0.1.8 起，每个正式版和 beta 的 GitHub Release 附带独立归档
`Ait-VERSION-daemon-linux-x64.tar.gz` 与 `Ait-VERSION-daemon-macos-arm64.tar.gz`，正式版同步到
国内 COS 镜像；内含可执行文件 `aitd`（0.1.29 及更早版本为 `ait-daemon`，升级时需同步更新
systemd/launchd 等服务配置中的路径）。下载、校验、安装与 systemd/launchd 示例见官网
[独立 daemon](https://ait-app.com/zh/docs/daemon/) 文档，发布方式见 [发布说明](releasing.md)。
[dev build 预发布](https://github.com/ait-app/ait/releases/tag/dev) 也附带同名格式的
`Ait-<构建标识>-daemon-<平台>.tar.gz`，对应 main 最新一次成功构建。macOS dev build 归档未公证，
用浏览器下载后需在解压目录执行 `xattr -d com.apple.quarantine aitd` 才能运行。

Linux 独立归档不包含 `bwrap`。使用沙箱化 Worktree 前需通过系统包管理器安装 `bubblewrap >= 0.8.0`，
并允许非特权 user namespace；详见 [Linux 沙箱说明](../decisions/workspace/adr-223-linux-worktree-sandbox.md)。

下文命令使用归档中的 `aitd`；从源码构建时，将 `aitd` 替换为 `./target/release/aitd`。

## Arch Linux / AUR

在 x86_64 Arch 上，`aitd-bin` 和 `aitd-git` 二选一（例如 `paru -S aitd-bin`）。
前者使用正式版独立 daemon 归档，只有 `aitd` 和许可证，不包含 Electron 或前端；
后者跟踪 `main`，仅用 Cargo 编译 daemon，不运行 npm。两者由 pacman 管理
`/usr/bin/aitd`、许可证和 `/usr/lib/systemd/user/aitd.service`，可以与 `ait-bin` 或
`ait-git` 桌面包并存；桌面内置 daemon 仍由桌面应用管理。

安装和升级不会自动启用、启动或重启服务。完成下文授权后手动启用：

```sh
systemctl --user enable --now aitd.service
systemctl --user status aitd.service
journalctl --user -u aitd.service -f
# 升级软件包后，让运行中的进程使用新版：
systemctl --user restart aitd.service
# 停用：
systemctl --user disable --now aitd.service
```

需要开机后不登录也运行时，以该用户执行 `loginctl enable-linger "$USER"`（可能需要管理员授权），
再启用用户服务。服务工作目录为用户主目录，读取可选的 `~/.config/ait/daemon.env`；
数据目录和监听地址沿用 daemon 默认值，也可在该文件设置 `AIT_SERVER_DATA_DIR`、
`AIT_SERVER_LISTEN`。环境文件使用 `KEY=value`，不加 `export`，路径填写绝对路径；
不要依赖 shell 的 `$HOME` 或 `~` 展开。含凭据时设为仅用户可读。
CLI 不自动读取这个服务环境文件；执行 login/status 时要传入同一数据目录。
卸载前先停用服务；卸载包不会删除主目录下的数据、凭据或环境文件。

### 从桌面包或旧 ait-daemon.service 迁移

1. 在桌面设置关闭「管理内置守护进程」，停止原来使用同一数据目录的 daemon。
   如果已有自定义服务，执行 `systemctl --user disable --now ait-daemon.service`。
2. 记录旧服务的 `--data-dir`、监听地址、环境文件和 drop-in；保留原数据目录及凭据。
   把旧命令行中的设置转为 `~/.config/ait/daemon.env` 中的环境变量，例如
   `AIT_SERVER_DATA_DIR=/home/你的用户名/.ait-server-desktop` 与 `AIT_SERVER_LISTEN=127.0.0.1:7316`。
   原有环境文件可继续使用；自定义 drop-in 需检查后迁移到新服务，不能直接假定生效。
3. 检查桌面自启动对旧服务的 `Wants=`/`After=` 等引用，按需改为 `aitd.service`，避免旧服务被再次拉起。
4. 安装一种独立 daemon 包，再执行 `systemctl --user enable --now aitd.service`，查看日志确认启动。
   桌面端通过已有直连或在线服务连接它。不要同时启动共享数据目录的两个实例，否则会争抢 `instance.lock`。

## 登录与运行

以运行服务的相同账号和数据目录完成一次授权。默认数据目录为 `~/.ait`（已有 `~/.ait-server-desktop` 或 `~/.ait-server` 时依次沿用），可通过
`--data-dir` 或 `AIT_SERVER_DATA_DIR` 指定。login/logout 之前先用既有脚本停止同目录 daemon。

```sh
aitd login --name build-linux
```

`aitd login` 优先读取本机保存的机器凭据并向中心续期，成功时无需再次打开浏览器。
只有没有凭据、凭据已过期或中心明确拒绝授权时，才发起新的网页授权。网络或服务故障
保留凭据及恢复请求，可稍后重试；不会因为暂时断网而清除登录。

需要主动重新授权时执行 `aitd login --force`；配合 `--token-stdin` 可替换旧的未完成授权。
该选项放弃旧请求的恢复并开始新授权，不删除机器身份或工作区数据。

需要网页授权时，终端显示所选官方入口的网页地址和验证码。在任意设备的浏览器登录原有账号，输入验证码，核对机器并确认。
可以新建 Host，也可以显式选择已有未绑定 Host；不会按名字合并机器。

也可在网页 Host 详情签发一次性接入 JWT，通过 stdin 输入：

```sh
aitd login --token-stdin --name build-linux
```

stdin 读取到 EOF。脚本可以把已有秘密输入流连接到该命令。也支持 `--token '<JWT>'`，参数可能进入
shell 历史或进程列表，脚本优先使用 stdin。两种 token 参数互斥；错误 token 不触发网页登录。

首次 `run` 在未设置 `AIT_SERVER_TOKEN` 时自动生成 `<data-dir>/local-api.token`，
权限为 `0600`，后续启动复用。显式环境变量优先，但不会覆盖文件；长度/字符规则与
[普通 daemon](daemon.md) 相同。这是本地连接凭据，不是网页接入 JWT 或机器 access JWT。
既有脚本的启动命令改为：

```sh
aitd run
```

未显式断开时，再次启动 `aitd run` 会读取已保存的 refresh token，恢复未完成的刷新并自动连接，
不需要再次登录。若授权确实失效，状态变为 `reauthorization_required`；可以通过下文 API 写入新授权，
或先停止服务再执行 `aitd login`。后台运行不会自动打开交互登录。

默认监听 `127.0.0.1:7316`，无需显示器、桌面应用或持续的 SSH 会话。没有 `service install` 子命令。
直接 `aitd`、`aitd run` 与 Desktop 启动使用同一流程。`--headless` 已删除，既有脚本需移除该参数。
未登录时本地 API 正常运行并报告 `unauthorized`，授权写入后自动发布。
现有 listen/config/log-level/web-origin 参数继续可用。

### 官方入口

`aitd` 从运行所在主机探测大陆和海外入口，优先使用服务端推荐的可达入口。两个入口均未返回推荐时，
优先使用可达的大陆入口。机器授权、续期和 Hub 使用同一个入口，进程重启后重新探测。本地 API
可在离线时使用。`AIT_CENTER_URL` 可显式指定中心，常用于本地联调。通过 systemd 或 launchd 运行时，
需分别给 CLI 和服务进程设置相同的覆盖值。

## 运行中的授权与统一断开

以下 HTTP 接口都要求 `Authorization: Bearer <本地 API token>`，沿用 daemon 的 Host/Origin 校验：

| 接口                               | 行为                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| `GET /api/device/authorization`    | 身份、管理阶段/绑定、Hub 在线状态；`relay` 字段只为兼容保留，恒为离线；不含秘密 |
| `PUT /api/device/authorization`    | 持久化授权交接，202 表示已接受，随后异步领取凭据并发布                          |
| `DELETE /api/device/authorization` | 断开 Hub、停止续租并清除机器凭据，204                                           |

授权请求有三种形态，`request_id` 必须为每次新交接生成唯一 UUID，重试使用原 ID：

```json
{ "kind": "enrollment", "token": "<一次性接入 JWT>", "request_id": "<UUID>" }
```

已在中心批准的 Web/device flow 可交接
`{kind:"device_code", device_code, user_code, request_id, expires_at, interval}`。
`expires_at` 是原授权截止时间（RFC 3339），不能延长；`interval` 为中心返回的轮询秒数。
客户端只发起 `/v1/auth/device/authorize` 并经用户账号批准 `/v1/auth/device/approve`，不领取机器 refresh token；
daemon 保存 pending 后领取，网络中断可使用原 ID 恢复。

已有机器凭据可交接
`{kind:"credential", request_id, refresh_token, refresh_expires_at, binding}`，
其中 `binding` 包含 `node_id/host_id/server_id/grant_id`，`server_id` 必须与当前 daemon 匹配。
refresh 凭据交接后只能由该 daemon 轮换。HTTP/API 返回值及状态查询均不回传这些秘密。

WebSocket/Hub 客户端协商 `publication.status.request`、`publication.authorize.request`、
`publication.stop.request` 后可执行同样的操作；authorize 参数是
`{authorization: <上述请求>, mode?: "explicit" | "initial"}`。默认显式登录；`initial` 只允许自动初始化从未授权、
从未断开的 daemon，由 daemon 原子检查条件，避免自动授权覆盖并发断开。成功响应是脱敏的 publication 状态。
授权写入后自动连接，不需要 start/resume。运行中的 daemon 拒绝直接 `PUT /api/hub/control`。

`DELETE /api/hub/control` 也执行相同的完整断开。0.4.0 已移除 Relay control 接口，
旧脚本请改用 `DELETE /api/device/authorization` 或 `publication.stop.request`。
登录产生一份机器授权与节点会话，供 Hub 链路使用；main 与 bulk 链路的票据分别领取，不可互换。
断开会取消取票、注册、续租、刷新，关闭 Hub 链路及数据通道，清除已保存和内存中的机器凭据、
enrollment/device code 与待恢复请求。仅保留机器身份和不含秘密的 `disconnected` 标记；重启和
Desktop 自动同步不会重新授权。重新连接需要显式授权，或停止 daemon 后执行 `aitd login`。
本地 API token、任务和工作区数据保留。Desktop 退出/账号退出本身不触发这个断开操作。

断开时尝试关闭中心会话及撤销机器授权，每项最多等 5 秒；中心不可达不阻止本地凭据清除。
若中心撤销未完成，旧会话按租约失效，必要时在 Host 页面撤销；尚未领取的授权不会再继续领取。
持久化失败返回错误并在当前进程内保持断开，修复磁盘后需重试断开，不能将失败视为已永久清除。

## 恢复、查看与退出

```sh
aitd status --json
```

status 不要求本地 API token，不创建文件，不争用运行中服务的凭据锁。输出稳定 ID、是否存在
凭据以及带时间戳的非秘密 runtime 缓存快照，其中包含运行时已选的官方入口；`runtime_process_alive` 表示快照记录的进程是否仍存在
（PID 可能被复用，非 Unix 平台为 `null`）。缓存不是即时在线证明；鉴权后的本地
`GET /api/device/authorization` 查看实时 Hub 与管理状态，`GET /api/hub/control` 查看 Hub。

授权成功后保存 `<data-dir>/device/.env`，权限 `0600`，目录 `0700`。文件是私有凭据 snapshot，
不要编辑、共享、复制到另一安装或提交到 Git。access JWT 只存内存，刷新 token 自动轮换。
Web/enrollment 的中断可重新执行不带 token 的 `aitd login` 恢复原请求；尚未完成的 refresh
由 `aitd run` 恢复。保留 pending UUID，不能手动改 ID 后重试旧 refresh token。
中心回执恢复窗口为 10 分钟；已消费的 device code 即使超过批准期限，仍使用原请求 ID 向中心尝试恢复。
初次领取受原凭据期限约束，无法恢复时需要重新授权。

网络故障及非授权类协议错误（例如网络登录页重定向、非 JSON 响应）自动指数退避重连：注册/续租/刷新的退避等待上限为 30 秒，Hub 重新取票和授权领取为 60 秒。
Web/device code 轮询还会遵守中心指定的最小间隔。
连接任务启动不清零退避，握手在线才恢复初始间隔；Hub 物理续连另有 250 毫秒到 8 秒的退避。
短期 access JWT 被拒绝时关闭远程通道并刷新一次，新 JWT 或 refresh 仍被拒绝才要求重新登录。
恢复后的 JWT 被原先拒绝它的端点接受后，可再次自动处理后续拒绝；持续取票拒绝不会因续租成功而无限刷新。
JWT 或租约到期先关闭远程通道；运行冲突等待旧租约释放并每 30 秒重试；失效授权和持久化失败停止远程
管理，本地服务继续供诊断。排除冲突/磁盘错误后用既有脚本重启。运行中的服务也可通过授权 API 接收新凭据。
停止服务保留 grant，释放本次节点会话；它不会撤销长期机器授权或删除本机任务数据。

```sh
# 先通过既有脚本停止 daemon，再执行：
aitd logout
```

logout 尝试中心撤销并清除本地凭据。中心不可达、或初次领取结果未知时，CLI 提示在网页 Host
详情补做撤销。网页撤销使机器授权失效，daemon 随之关闭 Hub 链路；普通网页登录退出不撤销机器授权。
桌面/手机可以完整断开 Host，也可以显式重新授权；节点租约始终由 daemon 自行维护。

早期协议、数据库差异与部署验收见[历史设计](../archive/plans/linux-headless-device-auth.md)；
当前统一发布边界见 [ADR-201](../decisions/daemon/adr-201-daemon-owned-publication.md)。

## 机器名称与平台

首次登录默认使用系统 hostname，读取失败回退为 `ait-daemon`。后续登录（包括 `--force`）
保留本地名称，只有显式 `--name` 才修改授权请求的名称。恢复未完成请求时保持原请求内容。
网页和在线发现统一使用中心 Host 名称；已有 Host 的名称由网页修改，不会被重启或本地
`--name` 覆盖。系统 hostname 单独记录为主机元数据，稳定身份仍是 server_id。
Linux 上报 `linux`，macOS 上报 `darwin`，与桌面端一致。

此版本需要先部署支持注册字段 `hostname` 和 `ait-daemon` client_id 的中心版本；中心
只接受 `ait-daemon`，旧版 daemon 需要升级。
