# Ait

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg" />
  <img src="assets/brand/logo.svg" alt="Ait logo" width="96" height="96" />
</picture>

**搭建你和团队自己的 Agent Cloud——连接多台主机上的编程 Agent，让它们随时在线、跨端可访、互相编排。**

简体中文 · [English](README.en.md)

Ait 帮助你把分散在个人电脑、办公室工作站和无头服务器上的编程 Agent（Codex、Claude Code、OpenCode、DeepSeek Harness、Antigravity、Pi、Oh My Pi、MiniMax Code 等）接入统一的在线 Hub 通道。
无需为工作电脑或服务器配置公网 IP 或端口转发，你和团队就能随时通过桌面端、手机、Web 或外部聊天入口访问、调度并协作操作这些 Agent；同时，代码、文件、模型账号与执行环境始终保留在你自己的主机上。

[下载安装](https://github.com/ait-app/ait/releases) · [更新记录](CHANGELOG.md)

## 核心能力

- **多机组网与随时远程接入**：通过 Hub 中央通道将 macOS/Linux 工作电脑与无头服务器（`aitd`）连成自己的 Agent Cloud。无论设备是否在同一个网络，都能从另一台电脑（含 Windows）、iOS、Android 或 [Web 客户端](https://aitapp.cn/) 实时查看任务进度、发送消息、浏览文件与 Git 变更、操作终端并处理权限审批。
- **跨主机 Peer 编排**：同一账号下的在线主机可经 Hub 建立 `peer` 会话，让一台主机上的 Agent 直接发现并编排其他主机上的 Agent（创建会话、下发提示词、等待完成），把单机助手变成跨机器协同工作的 Agent 网络。见[跨主机 MCP 调用](docs/operations/mcp.md#跨主机调用)。
- **群组与资源分享协作**：把本机上的单个 Workspace、Project 或整台 Host 的访问权限按范围开放给群组或指定成员。访客经 Hub 接入协作，主机侧独立校验授权并支持随时撤销。见[分享与访客权限](docs/architecture/share.md)。
- **Workspace Bot 外部触达**：为工作区配置常驻 Bot，接入飞书、Lark、微信、Telegram、QQ、GitHub 或 Webhook 等外部渠道。即使不打开 Ait 客户端，也能随时唤醒 Agent、委派子任务并接收执行回执。见[Workspace Bot 手册](docs/operations/bots.md)。
- **免费本机单机管理**：无需登录 Ait 账号即可在单机上免费使用，统一管理多个编程 Agent、项目、Git worktree、文件变更、终端与定时任务。模型与账号完全沿用各 Agent 自己的配置。

## 使用形态

- **单机本地使用（免费）**：不登录账号即可在 macOS / Linux 本机管理多个编程 Agent。
- **在线 Agent Cloud 服务**：登录在线服务（默认 `https://aitapp.cn/api`），即可使用跨网络远程接入、多机在线组网、跨主机 Peer 与群组分享等云端能力。即使停止在线服务，本机项目与 Agent 数据仍完全保留并可继续本地使用。
- **团队与企业私有化部署**：客户端与 daemon 支持接入自建 Hub 服务地址；面向小团队、工作室及中大型企业，Ait 提供商业化私有化部署方案（默认闭源交付，亦可根据企业需求提供源代码授权交付），让整个 Agent Cloud 运行在自有内网。

## 开始使用

### 1. 安装并上线你的第一台主机

#### 桌面端（内置 daemon）

1. 从 [GitHub Releases](https://github.com/ait-app/ait/releases) 下载适合系统的桌面安装包：macOS Apple Silicon、Linux x86_64 或 Windows x64。
2. 在 macOS/Linux 主机上安装并完成所需编程 Agent 的认证，确保各 Agent 可独立运行。
3. 启动 Ait，在欢迎页、**Settings → App → Online Service** 或 **Add Host → Online Service** 中通过浏览器完成统一登录（邮箱、Google 或微信）。

macOS 和 Linux 桌面安装包内置 daemon，登录后默认授权本机 daemon 自动上线并维护续租；退出客户端账号不会撤销机器授权。Windows 桌面端作为客户端连接远端主机，不在本机运行 daemon。
Linux 的 deb、rpm 和 Arch 包自动依赖 `bubblewrap >= 0.8.0`；AppImage、tar.gz 用户使用沙箱化 Worktree 前需自行安装该依赖，并允许非特权 user namespace。

Arch Linux 用户也可以从 AUR 安装：[`ait-bin`](https://aur.archlinux.org/packages/ait-bin) 为正式版预编译包，[`ait-git`](https://aur.archlinux.org/packages/ait-git) 在本机从 `main` 源码编译，两者任选其一（例如 `paru -S ait-bin`）。

#### 无头服务器（独立 `aitd`）

没有桌面环境的 Linux/macOS 服务器或云主机，可使用 Release 中的独立 daemon 归档（可执行文件 `aitd`）、AUR 中的 `aitd-bin` / `aitd-git`（可与桌面包并存，需手动启用用户服务，见[Arch Linux / AUR 说明](docs/operations/headless-daemon.md#arch-linux--aur)），或从源码构建：

```sh
cargo build --locked --release -p daemon --bin daemon
./target/release/daemon login
./target/release/daemon run
```

先在主机上安装并认证需要的 Agent。首次登录按终端提示完成网页授权，之后 daemon 自行续租和重连。
默认数据目录为 `~/.ait`（未创建时依次沿用已有的 `~/.ait-server-desktop`、`~/.ait-server`），默认监听 `127.0.0.1:7316`；本地 API token 会自动生成并保存。长期运行可交给 systemd 或 launchd，详见[无人值守 daemon 指南](docs/operations/headless-daemon.md)。

### 2. 从其他设备随时接入

1. 在另一台电脑、Android、iOS 应用或 [Web 客户端](https://aitapp.cn/) 登录同一账户。
2. 在主机列表中选择在线主机，即可经 Hub 通道连接，继续对话、查看代码变更、操作终端或处理审批。

两端只需能访问在线服务，无需处于同一局域网，也无需开放主机入站端口；在线业务与文件下载均经 Hub 通道传输（大文件下载按需走独立 bulk 链路），Agent 与项目文件始终留在主机上。
如果此前在主机连接设置中显式停止了同步，重新授权即可恢复上线；远程访问期间主机及 daemon 需保持运行。Android 和 iOS 仅作为客户端连接主机，不在手机上运行 daemon。登录、退出与凭据恢复见[统一登录](docs/operations/authing-client-login.md)。

### 3. 扩展为多机与团队 Agent Cloud

- **多机 Peer 互联**：在多台主机上接入同一账户，并按需开启接收跨主机调用，Agent 即可通过 `host_list` 与跨主机 MCP 工具协同调度其他在线主机，见[跨主机调用](docs/operations/mcp.md#跨主机调用)。
- **团队分享与群组**：在主机上选择要开放的 Workspace、Project 或 Host 分享给群组或成员，实现多人协作，见[分享规格](docs/architecture/share.md)。
- **外部消息入口**：为工作区启用 Workspace Bot 并绑定飞书、Lark、微信、Telegram、GitHub 等平台，见[Bot 手册](docs/operations/bots.md)。

## 本地开发

准备 Git、Node.js 26、npm、CMake、系统 C/C++ 构建工具，以及 [rust-toolchain.toml](rust-toolchain.toml) 指定的 Rust 工具链。
仓库提供可选的 Nix 开发环境，运行 `nix develop` 可进入包含 Rust、Node.js 和构建工具的环境。

在仓库根目录运行：

```bash
npm ci
npm run dev:desktop
```

开发入口会构建共享包、Rust daemon 和 Electron 主进程，再启动界面与桌面应用。

需要单独运行后台服务时：

```bash
export AIT_SERVER_TOKEN="$(openssl rand -hex 32)"
cargo run -p daemon --bin daemon -- --listen 127.0.0.1:7316
```

客户端连接时填写主机地址、端口 `7316` 和上述 `AIT_SERVER_TOKEN` 的值。`127.0.0.1` 仅允许本机连接。

移动端与 Web 的开发方式见[客户端开发指南](apps/mobile/README.md)；更多配置、架构和发布资料见[文档索引](docs/README.md)。
参与开发时请遵循[仓库规范](AGENTS.md)和 [Rust 规范](docs/policy/rust.md)；CI 检查列表见 [CI 配置](.github/workflows/ci.yml)。

## 许可证与致谢

Ait 采用 [Apache License 2.0](LICENSE)。客户端最初基于 [Paseo](paseo/README.md)，并在此基础上持续开发；
来源、修改范围与版权声明见 [Paseo 来源说明](paseo/README.md)及 [NOTICE](third-party/paseo/NOTICE)。
第三方代码保留各自的许可证与版权声明。
