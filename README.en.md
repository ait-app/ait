# Ait

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg" />
  <img src="assets/brand/logo.svg" alt="Ait logo" width="96" height="96" />
</picture>

**Build your own Agent Cloud — connect coding agents across your machines so they are always online, reachable from anywhere, and able to orchestrate one another.**

[简体中文](README.md) · English

Ait connects coding agents running on your laptops, workstations, and headless servers — including Codex, Claude Code, OpenCode, DeepSeek Harness, Antigravity, Pi, Oh My Pi, and MiniMax Code — through a unified online Hub.
With no public IP or router port forwarding required on your hosts, you and your team can reach, coordinate, and collaborate on your agents from desktop, mobile, web, or external chat channels, while code, files, model credentials, and execution stay on your own machines.

[Download](https://github.com/ait-app/ait/releases) · [Changelog](CHANGELOG.md)

## What you can do

- **Multi-host networking and remote access**: Connect macOS/Linux desktop hosts and standalone headless servers (`aitd`) into your own Agent Cloud via the Hub. Reach any online host across networks from another computer (including Windows), iOS, Android, or the [web client](https://aitapp.cn/) to check progress, send prompts, review files and Git changes, use terminals, and handle approvals.
- **Cross-host Peer orchestration**: Online hosts under the same account can open `peer` sessions over the Hub, letting an agent on one host discover and orchestrate agents on other hosts (create sessions, prompt them, and wait for results). See [Cross-host MCP calls](docs/operations/mcp.md#跨主机调用).
- **Groups and scoped sharing**: Expose a Workspace, a Project, or an entire Host to a group or selected recipients. Visitors connect through the Hub while the host independently verifies authorization and can revoke access at any time. See [Sharing](docs/architecture/share.md).
- **Workspace Bot external channels**: Attach a persistent Workspace Bot connected to Feishu, Lark, WeChat, Telegram, QQ, GitHub, or Webhooks so you can wake agents, delegate tasks, and receive results without opening the Ait client. See the [Workspace Bot guide](docs/operations/bots.md).
- **Free local multi-agent management**: Use Ait locally on a single machine with no Ait account required — run multiple coding agents side by side, manage projects and Git worktrees, inspect diffs, use terminals, and run schedules. Models and accounts continue to use each agent's own configuration.

## Deployment and service options

- **Local single-host use (Free)**: Manage multiple coding agents locally on macOS or Linux without signing in.
- **Online Agent Cloud service**: Sign in to the online service (default `https://aitapp.cn/api`) for cross-network remote access, multi-host networking, cross-host Peer orchestration, and group sharing. Stopping online sync leaves your local projects and agent data intact for local use.
- **Private deployment for teams and enterprises**: Both clients and daemons can connect to a self-hosted Hub address. Commercial private deployment options are available for small teams, studios, and enterprises (closed-source binary/container delivery by default, with full source-code licensing available on request) to run the entire Agent Cloud inside private infrastructure.

## Getting started

### 1. Bring your first host online

#### Desktop app (bundled daemon)

1. Download the desktop installer for your system from [GitHub Releases](https://github.com/ait-app/ait/releases): macOS Apple Silicon, Linux x86_64, or Windows x64.
2. On your macOS/Linux host, install the coding agents you need and complete their authentication so each runs on its own.
3. Launch Ait and sign in through the browser (email, Google, or WeChat) via the welcome page, **Settings → App → Online Service**, or **Add Host → Online Service**.

The macOS and Linux desktop installers bundle the daemon and authorize it by default after sign-in so it stays online and renews its lease automatically; signing out of the client does not revoke the machine's authorization. The Windows desktop app is a client that connects to remote hosts and does not run a daemon locally.
The Linux deb, rpm, and Arch packages depend on `bubblewrap >= 0.8.0` automatically; AppImage and tar.gz users must install it themselves and allow unprivileged user namespaces before using sandboxed worktrees.

Arch Linux users can also install from the AUR: [`ait-bin`](https://aur.archlinux.org/packages/ait-bin) is the prebuilt release package, and [`ait-git`](https://aur.archlinux.org/packages/ait-git) builds from `main` locally (for example `paru -S ait-bin`).

#### Headless servers (standalone `aitd`)

For Linux/macOS servers without a desktop environment, use the standalone daemon archive from Releases (executable `aitd`), install `aitd-bin` or `aitd-git` from the AUR (can coexist with the desktop package; requires manual user-service activation, see the [Arch Linux / AUR guide](docs/operations/headless-daemon.md#arch-linux--aur)), or build from source:

```sh
cargo build --locked --release -p daemon --bin daemon
./target/release/daemon login
./target/release/daemon run
```

Install and authenticate the agents you need on the host first. On first sign-in, follow the terminal prompts to complete web authorization; after that the daemon renews its lease and reconnects on its own.
The default data directory is `~/.ait` (falling back to an existing `~/.ait-server-desktop` or `~/.ait-server`, in that order), and the daemon listens on `127.0.0.1:7316` by default; a local API token is generated and saved automatically. For long-running use, hand it to systemd or launchd; see the [headless daemon guide](docs/operations/headless-daemon.md).

### 2. Connect from any device

1. Sign in to the same account on another computer, the Android or iOS app, or the [web client](https://aitapp.cn/).
2. Pick an online host to connect over the Hub and continue conversations, inspect changes, use terminals, or approve actions.

Both sides only need to reach the online service — no shared LAN or inbound host ports required. Online traffic and file downloads run over the Hub (large downloads use a dedicated bulk link when available), while agents and project files remain on your host.
If you previously stopped sync explicitly, reauthorize the host in its connection settings; the host and daemon must stay running for remote access. Android and iOS act as clients only and do not run a daemon on the phone. For sign-in, sign-out, and credential recovery, see [Unified sign-in](docs/operations/authing-client-login.md).

### 3. Expand into a multi-host and team Agent Cloud

- **Cross-host Peer orchestration**: Connect multiple hosts to the same account and opt in to accepting peer calls so agents can discover and orchestrate peers via `host_list` and cross-host MCP tools. See [Cross-host MCP calls](docs/operations/mcp.md#跨主机调用).
- **Team sharing and groups**: Share a Workspace, Project, or Host with a group or specific members for collaborative operation. See [Sharing](docs/architecture/share.md).
- **External chat channels**: Enable Workspace Bot and connect Feishu, Lark, WeChat, Telegram, GitHub, and other channels. See the [Workspace Bot guide](docs/operations/bots.md).

## Local development

Install Git, Node.js 26, npm, CMake, a system C/C++ toolchain, and the Rust toolchain pinned in [rust-toolchain.toml](rust-toolchain.toml).
The repository provides an optional Nix development environment: run `nix develop` to enter a shell with Rust, Node.js, and the build tools.

From the repository root, run:

```bash
npm ci
npm run dev:desktop
```

The dev entry point builds the shared packages, the Rust daemon, and the Electron main process, then starts the UI and the desktop app.

To run the daemon on its own:

```bash
export AIT_SERVER_TOKEN="$(openssl rand -hex 32)"
cargo run -p daemon --bin daemon -- --listen 127.0.0.1:7316
```

When connecting a client, enter the host address, port `7316`, and the value of `AIT_SERVER_TOKEN` above. `127.0.0.1` accepts local connections only.

For mobile and web development, see the [client development guide](apps/mobile/README.md);
for configuration, architecture, and release material, see the [documentation index](docs/README.md).
Contributors should follow the [repository guidelines](AGENTS.md) and the [Rust style guide](docs/policy/rust.md); for the list of CI checks, see the [CI configuration](.github/workflows/ci.yml).

Most project documentation is written in Simplified Chinese.

## License and acknowledgements

Ait is licensed under the [Apache License 2.0](LICENSE). The client was originally based on [Paseo](paseo/README.md) and has been developed further since;
for its origin, the scope of changes, and copyright notices, see the [Paseo origin notes](paseo/README.md) and [NOTICE](third-party/paseo/NOTICE).
Third-party code keeps its own licenses and copyright notices.
