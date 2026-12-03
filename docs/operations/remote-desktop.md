# 远程桌面

在被控的 macOS 或 Linux 电脑上打开 Ait Desktop，启动内置 daemon。使用在线账号时，把这台主机同步到自己的账号。局域网也可以直接连接已配对的 daemon。

在控制端的 Ait Desktop 或 Ait Web 中，先打开「设置 → 关于 → 测试功能」。这个开关默认关闭。开启后，在「设置 → 主机 → 目标主机 → 连接 → 远程桌面」选择查看或请求控制。浏览器需要 HTTPS 或 localhost。

两端核对八位请求码，被控端点击共享后开始传输。共享期间被控端可以点击停止，控制端可以结束会话。使用键鼠控制时，Shift+Escape 将焦点交还本地界面。被控端锁屏会取消等待批准的请求，并结束正在进行的共享。解锁后需要重新请求并批准。

在 macOS 的系统设置中，给 Ait 授予屏幕录制权限。要接受键鼠控制，还需给 Ait 授予辅助功能权限。首次授权后按系统提示重新启动 Ait。

Linux 通过系统 D-Bus 监听当前图形登录会话。自动结束共享依赖锁屏程序向 logind 上报状态，GNOME 和 KDE Plasma 都支持。如果使用不向 logind 上报的自定义锁屏程序，请在锁屏前点击「停止共享」。X11 控制需要 XTEST 扩展和 `libxcb-xtest.so.0` 运行库。Wayland 需要 PipeWire 和支持 ScreenCast、RemoteDesktop 的 portal。请求控制时在系统选择器中选择同一块显示器。多屏主机上，如果 Ait 无法确认视频来自哪块屏幕，可以改为「查看屏幕」。

## 公网中继

被控端的 daemon 使用机器凭据向已发布主机所属的账号中心请求 `POST /v1/node-sessions/{id}/desktop-ice`。账号中心签发限时 TURN 用户名和密码，查看端和被控端自动使用。ICE 服务不可用时仍可通过可达的直连候选地址建立连接。

Ait 的日本中继为 `jp1.stdin.in`。在已包含签发端点的账号中心控制面配置下列环境变量。

| 环境变量                  | 配置                                                                         |
| ------------------------- | ---------------------------------------------------------------------------- |
| `AIT_DESKTOP_STUN_URL`    | `stun:jp1.stdin.in:3478`                                                     |
| `AIT_DESKTOP_TURN_URLS`   | `turn:jp1.stdin.in:3478?transport=udp,turns:jp1.stdin.in:3478?transport=tcp` |
| `AIT_DESKTOP_TURN_SECRET` | 由控制面的受保护环境注入与 coturn 匹配的 REST 签名密钥                       |

两个 URL 监听同一个端口。前者使用 UDP，后者使用 TCP 上的 TLS。两条路径上的 WebRTC 媒体均加密。中继服务器需允许所配置的 UDP 媒体端口范围。

自托管时也可在被控端的 Electron 主进程显式设置这三个变量并重启应用。本地配置优先，主进程签发一小时有效的凭据，查看端仅收到临时用户名和密码。
