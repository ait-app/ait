# Ait Desktop

Electron desktop app for Ait. Release versions follow the root workspace release.
Dev builds display `YYYY-MM-DD-<8-character hash>` using the UTC build date.
Git installs display `git-YYYY-MM-DD-<8-character hash>` using the source commit date,
including when building a checkout at a release tag. Desktop and daemon share this identity.
Installer and updater metadata use a date-based SemVer (`2026.10.25-gabcdef01` for dev builds,
`2026.10.25-git.gabcdef01` for Git), without the workspace release number.
`AIT_BUILD_VERSION` supplies an explicit build identity; official releases set `RELEASE_TAG`.
Builds without Git metadata must supply one of these variables.

Run `npm run verify:release` at the repository root to check that desktop, mobile,
Web, local package manifests and lockfiles match the Rust workspace release.
The display name is Ait. Release builds use Ait's `dev.ait.desktop` application ID.
Ait uses its own profile directories and the `ait://` link protocol.

Official releases build this app for Linux x64, macOS arm64 and Windows x64.
Linux and macOS bundle only `resources/bin/aitd` (the Cargo `daemon` binary); Windows ships without a daemon.
No legacy daemon, worker or CLI shim is shipped. See [release operations](../../docs/operations/releasing.md).

macOS checks for updates through AIT Server at `https://aitapp.cn/api/v1/updates/macos/`.
The server routes versioned downloads to COS or GitHub by region. Stable and beta retain
their existing channels; Linux and Windows use the GitHub provider. See
[the update source decision](../../docs/decisions/clients/adr-165-macos-ait-server-updates.md).

从仓库根目录运行 `npm run build:dmg` 生成包含 Rust daemon 的本地 macOS 安装包。
正式签名、公证及产物路径见 [Apple 构建说明](../../docs/operations/apple-builds.md)。

从仓库根目录运行 `npm run build:windows` 构建 Windows x64 版本，输出到
`apps/desktop/release/Ait-<version>-windows-x64-setup.exe` 和
`apps/desktop/release/Ait-<version>-windows-x64.zip`。ZIP 解压后运行 `Ait.exe`。
在 macOS/Linux 上交叉构建时仅输出未签名 ZIP，不依赖 Wine 或 Intel NSIS 工具；
EXE 的 Ait 图标与版本资源由 JavaScript 写入。安装包和代码签名请在 Windows 上构建。
Windows 包不包含 Rust daemon，不构建 Rust，不自动创建或启动默认本地主机，也不展示
内置 daemon 管理入口；通过账号、TCP 或 SSH 连接远端主机。账号与桌面功能继续使用
Electron 主进程。该命令不发布产物；未配置 Windows 代码签名证书时生成未签名构建。
参见 [Windows 客户端边界](../../docs/decisions/clients/adr-184-windows-desktop-without-daemon.md)。
[Release 工作流](../../.github/workflows/release.yml)的 Windows job 在 Windows runner 上构建并运行
`node apps/desktop/e2e/windows-startup.e2e.mjs`，验证打包后的客户端可在没有 daemon 的情况下进入欢迎页。

The bundled daemon owns machine authorization, Host registration, renewal and Hub reconnects, just like
standalone `aitd run`. Desktop approves a device authorization once and hands it to the daemon;
signing out or closing Desktop does not revoke it. Explicit host disconnection closes both Hub and Relay,
clears the shared machine authorization, and requires a fresh login even after restart.
When no `AIT_SERVER_TOKEN` is inherited, Desktop
uses the daemon's private persisted `local-api.token`. See [daemon publication](../../docs/decisions/daemon/adr-201-daemon-owned-publication.md).

## Local development

### macOS 套餐额度与桌面 Widget

打开 Ait 并登录在线账号后，点击菜单栏的 Ait 飞鸟图标，打开额度面板。菜单栏只显示图标，不显示单个套餐的百分比。
设备下拉框首次打开时选择「所有在线设备」，按机器分组列出套餐。选一台机器后，面板显示它的全部套餐，并在下次打开或重启 Ait 时恢复选择。所选机器离线期间暂时显示全部，重新上线后恢复筛选。手动选回「所有在线设备」也会保存。点套餐旁的「固定」可让桌面 Widget 展示该套餐。
主窗口关闭后继续后台更新，通过菜单栏或 `Cmd+Q` 显式退出。Widget 不会在 Ait 退出后独立联网刷新。

macOS 14 或更新版本：安装签名版 Ait 到 Applications，至少打开一次，然后在桌面空白处右键 →
「编辑小组件」→ 搜索 Ait → 添加小号或中号。点击 Widget 打开额度面板，也可用 `open 'ait://usage'`。
右键菜单栏图标，选择「添加桌面小组件」可查看添加方法。面板高度随内容变化，超出屏幕时滚动。
在 Ait「设置 → 通用 → 语言」切换语言后，面板和右键菜单立即更新。桌面 Widget 在系统下次刷新时使用同一语言，小组件图库的名称和说明跟随 macOS。
数据过期时显示需要更新，不显示旧额度为当前值。

`npm run dev:desktop` 可验证菜单栏面板，但不会注册 Widget 扩展；原生编译和签名入口见
[Apple 构建说明](../../docs/operations/apple-builds.md)。

From the repository root, run `npm ci` and `npm run dev:desktop`. The launcher builds
shared packages, the daemon and Electron main process before starting the app.
See the [root development guide](../../README.md#本地开发) for prerequisites.

### Multiple windows

Use File → New Window (`Cmd/Ctrl+Shift+N`) to open another window. In the sidebar,
right-click a Workspace or use its three-dot menu and choose “Open in new window”
to open that Workspace on the same Host. Windows share the account and existing daemon;
their current navigation and layouts remain independent. Saved layouts merge by Workspace,
and shared chat drafts refresh after another window saves or the window gains focus.
See [the window state decision](../../docs/decisions/clients/adr-223-desktop-workspace-windows.md).

After building desktop main, `node apps/desktop/e2e/multi-window.e2e.mjs` checks native
window creation, Workspace routing and concurrent persistence in an isolated profile.

### Settings regression against Rust

With the desktop development server running, run:

```sh
EXPO_DEV_URL=http://localhost:8082 npm run test:e2e:settings-rust --workspace=@ait/desktop
```

The test launches a separate Electron profile and Rust data directory, visits all 19 settings pages,
checks project details, Skills and Agent profile editors, saves host and terminal configuration,
and opens the native Provider settings. It removes its temporary data when finished.
The daemon binary defaults to `target/debug/daemon`; set `AITD_BIN` to use another build.

### Server listen settings

Settings → Host → Overview → Daemon edits the built-in daemon's IP and port.
The fields save on blur or Enter; the current listener appears in the existing Status row.
The desktop saves `settings.daemon.listen` in Electron's `userData/desktop-settings.json`
and reads it when starting the daemon. Saving does not interrupt the current daemon.
The hint below Listen address directs users to Restart daemon below. For the local built-in
daemon, that action relaunches the owned process with the saved settings and updates its connection
to the new listener; remote hosts retain their service restart RPC.
The default is `127.0.0.1:0`; port `0` selects an available port. IPv4, IPv6, wildcard
and LAN addresses are supported. `AIT_SERVER_LISTEN` overrides the saved setting.

With the development server running, `npm run test:e2e:server-listen --workspace=@ait/desktop`
checks the form, persisted configuration and connection recovery across three desktop launches.
See [the implementation report](../../docs/archive/reports/clients/desktop-server-listen.md) for validation.

### Remote desktop

Sign in to the same account in Ait Desktop on two macOS or Linux computers. Enable **Settings →
About → Experimental features** on the controlling computer. Open **Settings → Online Service →
Remote desktop**, select the other computer, and request to view or control its screen.
Someone at the target approves the request unless unattended access is enabled in its permission
settings. See [system permissions and account TURN setup](../../docs/operations/remote-desktop.md).

The Linux end-to-end test starts two independent Electron processes on separate Xvfb screens with separate
profiles and connects them to a real account center. Build the client SDK and Electron main. Install Xvfb,
`xvfb-run`, `xauth`, `dbus-daemon`, `gdbus` and Python 3 with the `dbus` and `gi` modules. From
this directory, point `AIT_TEST_DESKTOP_ACCOUNT_CENTER` at an isolated loopback center supporting
desktop access connections. Supply an access token for a disposable account with no other online
devices on standard input.

```sh
export AIT_TEST_DESKTOP_ACCOUNT_CENTER=http://127.0.0.1:3000
xvfb-run -a -s '-screen 0 1280x720x24 -nolisten tcp' sh -c '
  export AIT_TEST_XVFB_DISPLAY="$DISPLAY"
  unset WAYLAND_DISPLAY
  exec python3 e2e/remote-desktop-logind.py node e2e/remote-desktop.e2e.mjs
' < /path/to/test-account-token
```

Both processes discover each other and send keyboard and pointer input in opposite directions.
The fixture uses a private D-Bus and logind session to exercise approval, rejection, unattended
access, view-only input, screen changes, session locking and loss of the lock monitor.
With TURN enabled at the account center, set `AIT_TEST_DESKTOP_TURN=1` to require a relay, or
`AIT_TEST_DESKTOP_TURN=tls` to require a TURN-over-TLS relay candidate.

### Remote Workspace browser

The built-in browser connects directly for the local daemon's Workspaces. For all other
Workspaces, every destination goes through the corresponding daemon, including public,
LAN, link-local and loopback addresses. DNS resolution also happens on that daemon.
Online Hub, direct TCP and SSH connections use authenticated daemon transports;
remote profiles never fall back to client networking. Update both Electron and the remote
daemon. Browser profiles are isolated by Host and connection target.

After building `target/debug/daemon` and desktop main, run the focused network test:

```sh
env -u ELECTRON_RUN_AS_NODE npm exec --workspace=@ait/desktop -- electron e2e/browser-relay-network.e2e.mjs
```

It uses temporary profiles, a real daemon and a local relay fixture to verify Chromium
proxy selection, authenticated relay and TCP forwarding, a 200 KB response and reconnection.
See [ADR-186](../../docs/decisions/clients/adr-186-workspace-browser-egress.md).

### Coexistence with Paseo

Ait uses its own Electron profile and `ait://` links. Desktop overrides now use `AIT_*`
(for example `AIT_ELECTRON_USER_DATA_DIR`, `AIT_ELECTRON_FLAGS`, `AIT_TEST_APP_NAME`,
`AIT_DISABLE_SINGLE_INSTANCE_LOCK`, `AIT_DESKTOP_WINDOW_CONTROLS`, `AIT_DEBUG` and
`AIT_SHELL_ENV_TIMEOUT_MS`); the old Paseo variables are ignored. The developer launcher
uses `.tmp/ait/` and the web build uses `AIT_WEB_PLATFORM=electron`.

Remote SSH connects to the remote Ait Rust daemon at loopback port 7316 by default.
Use `ssh://user@host:22?daemonPort=7316` to specify ports, and enter the daemon Bearer
token in the separate token field. Existing SSH connections without a token must be added
again. The desktop's embedded local daemon can still use an automatically allocated port.

Skills install into `ait-<name>` directories and only Ait-marked directories are managed.
Paseo skills and `paseo-auto-stash:` entries are retained. See
[ADR-056](../../docs/decisions/clients/adr-056-paseo-coexistence.md) for upgrade behavior.
