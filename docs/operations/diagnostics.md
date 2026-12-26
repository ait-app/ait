# 故障诊断与证据导出

在设置的「应用诊断」中运行诊断，点击导出按钮保存 `.txt` 文件。桌面和浏览器下载文件，
Android / iOS 打开系统分享面板。将文件作为附件交给开发者，无须把长文本粘贴进聊天。
报告仍可以复制；离线主机会标明未连接，桌面本地日志仍可收集。

## 按症状排查

先记下发生时间、目标主机和刚才的操作。涉及远程连接时，尽量在目标主机本地重复一次，确认故障是否只在远程出现。

| 症状                           | 第一步                                                                            | 继续排查                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 主机显示离线                   | 确认 daemon 在运行，再分别检查机器授权和 Hub 连接。状态缓存可能过期。             | [Hub 状态](relay-diagnostics.md#先检查状态)、[恢复登录](authing-client-login.md)                     |
| 手机能看到主机却打不开会话     | 检查业务会话的日志。文件下载走独立链路，下载成功不能证明会话可用。                | [日志与链路](relay-diagnostics.md#当前日志与链路)                                                    |
| Agent 启动失败                 | 在运行 daemon 的主机上核对 Provider 启动命令和登录状态，再按失败时间查日志。      | [Provider 配置](daemon.md#provider-与扩展能力)、[Harness 日志](#harness-日志来源)                    |
| Bot 没有回报任务结果           | 确认 Bot 已启用，查看设置页“最近的通知”中的唤醒状态和未送达原因。                 | [通知与唤醒](bots.md#通知与唤醒)                                                                     |
| 定时任务没有执行               | 检查触发时主机和 daemon 是否运行，再查暂停状态、下次触发时间和运行历史。          | [任务管理](schedules.md#管理)                                                                        |
| 远程桌面黑屏或连不上           | 已连接但黑屏时核对录屏权限和选中的屏幕。仅公网连接失败时检查中继。                | [系统权限](remote-desktop.md#系统权限和屏幕选择)、[公网中继](remote-desktop.md#公网中继)             |
| Workspace 脚本找不到或启动失败 | 找不到时核对当前检出目录下的 `ait.json`。能找到时对照运行记录检查工作目录与环境。 | [配置位置](workspace-automation.md#文件位置与读取规则)、[执行环境](workspace-automation.md#执行环境) |

## 自动证据

运行中的 daemon 会记录 WARN/ERROR、RPC 错误和原生 Provider 操作／回合失败。
证据位于 daemon 数据目录的 `diagnostics/incident-<uuid>.txt`，包含故障 ID、UTC 时间窗口、
Ait 版本、系统架构、请求 ID／安全错误类别、Harness 版本与可用日志片段。
应用诊断附带当前采集与最近 3 份证据；更早且未过期的文件仍在该目录。

连续错误最多每 30 秒触发一次后台采集，同一窗口的错误共享证据。最近事件最多 128 项，
事件覆盖、采集队列丢弃及保存失败都有计数。报告缓存 30 秒；刷新过于频繁可能得到同一份。
后台维护会补采窗口内较晚到达的错误。故障发生后应尽快导出，以免被时效／容量上限淘汰。

保留上限同时为 **7 天、20 份、5 MiB**；单份最多 **256 KiB**。自动清理只作用于 Ait
自己生成的证据，不会删除 Harness 日志。导出的用户文件不在自动清理范围内。

## Harness 日志来源

Provider 的错误回报进入 daemon 日志。`Native provider diagnostic` 记录 Provider、操作、
来源、公共错误分类、数字原生错误码、HTTP 状态和可空的原生重试标记；
`Native provider turn failed` 记录最终失败及 Agent、turn 标识。
相同诊断每个原生连接最多每 30 秒记录一次，重复次数通过 `suppressed` 汇总。
日志和界面使用安全分类文案，不写入任意原生错误包或 stderr 原文。

导出的 incident 同样保留上述分类、来源、状态码和重试／重复次数，以及可用的
`error_kind`、`os_error` 系统错误信息。DeepSeek Harness 的本机 HTTP 失败进一步标记
`source=http_connect`（建立连接）、`http_send`（发送请求／等待响应头）或
`http_body`（读取响应正文）。这些请求连接 daemon 本机的回环 Host，不能仅凭
“Check your network” 文案判断手机网络故障；认证 URL、cookie 和响应正文不会被记录。

最终失败会在聊天中保留错误通知，与 `lastError` 和失败事件使用相同文案。
原生正在重试的错误只记录诊断，不误报为最终失败；取消和正常操作拒绝不会生成失败通知。
Codex 模型目录刷新失败标记 `source=model_catalog`、`operation=model/list`，
保留告警但不作为会话执行失败原因；普通执行超时仍按原方式记录。
错误通知在原生历史刷新和 daemon 重启后继续保留。未识别错误仍需结合原生日志排查。

| Harness          | 默认来源                                                  | 覆盖变量                                   |
| ---------------- | --------------------------------------------------------- | ------------------------------------------ |
| OpenCode         | 使用已配置的 executable 执行 `debug paths log`            | `AIT_DIAGNOSTICS_OPENCODE_LOG_DIR`         |
| Codex            | `CODEX_HOME/log`，未设置时 `$HOME/.codex/log`             | `AIT_DIAGNOSTICS_CODEX_LOG_DIR`            |
| Claude           | `CLAUDE_CONFIG_DIR/debug`，未设置时 `$HOME/.claude/debug` | `AIT_DIAGNOSTICS_CLAUDE_LOG_DIR`           |
| DeepSeek Harness | 无默认目录，明确显示 unavailable                          | `AIT_DIAGNOSTICS_DEEPSEEK_HARNESS_LOG_DIR` |
| Antigravity      | `$HOME/.gemini/antigravity-cli/log`                       | `AIT_DIAGNOSTICS_ANTIGRAVITY_LOG_DIR`      |
| Pi               | 无默认目录，明确显示 unavailable                          | `AIT_DIAGNOSTICS_PI_LOG_DIR`               |

`AIT_SERVER_<PROVIDER>_BIN` 同时控制相应 CLI 版本探测；未设置时使用 PATH 中的
`opencode`、`codex`、`claude`、`dsh`、`agy`、`pi`。环境变量在 daemon 启动时读取，修改后重启。
覆盖目录必须是专用日志目录，不应指向项目根目录或凭据目录。

最多扫描 1024 个目录项，选最近修改的 3 个 `.log` / `.txt` 普通文件，分别读取末尾
64 KiB。仅保留故障前 5 分钟到采集时刻之间的时间戳行。ISO 时间戳的偏移统一为 UTC，
没有时区的 ISO 时间按 UTC 解释。AGY 的 glog 前缀（如 `I1124 23:28:53.123456`）
按主机本地时区解释，年份仅取 incident 窗口跨越的本地年份；有歧义的本地时间被省略。
无时间戳的续行、会话 JSONL、符号链接不会被收集。其他格式可能没有匹配记录，
不能据此认定没有发生错误。

## 资源预算拒绝

桌面主进程的 Hub 日志进入应用持久日志。连接记录包含来源、原因、`generation` 和恢复的
`recoveryMs`；相同重试按倍增次数汇总，恢复记录保留最终 `retryCount`。
`Subscription cleanup completed` 的耗时与尝试次数区分短暂拥堵和清理期限到期。
超过清理总期限触发的重连标记 `cleanup_deadline`，不能与原生执行超时混为一谈。

单连接请求以请求 ID 关联三个阶段：`queue_ms` 是入站 worker 排队时间，`execution_ms` 是
分发执行时间；`RPC response delivery` 的 `response_queue_ms` 和 `write_ms` 分别表示出站排队及
实际传输写入。已异步接纳的 Provider 操作，其原生执行耗时继续查看 Provider 诊断，
不能把接纳耗时当作模型执行时间。审批的 `pending_confirmation` 表示缺少结果证据，
`request_timeout` 与 `transport_interrupted` 分别定位等待到期和传输中断；明确拒绝保留原 RPC 类别。
采样尚未完成时的监控不可用不代表业务连接失效。

`Resource budget exhausted` 记录具体的 `resource`、`limit`、`available`，大消息还记录
`requested`。`short_jobs` 是 daemon 共享短任务额度（3）；`terminal_jobs` 是终端任务额度（4）；
`message_assembly_bytes` 是全局大消息组装字节预算；`push_registrations` 是推送登记数量限制。
`message_allocation` 表示内存分配失败，只记录申请字节数，不把它混同为配置额度不足。

RPC 错误保留方法、请求 ID、订阅余量和任务余量。无请求编号的心跳、推送及终端事件也记录
`method` 上下文；二进制终端帧另带 `opcode`。连接请求队列拒绝记录 `resource=capability_queue`、
`capability_lane` 和 `queue_capacity`。自动故障证据保留这些字段，不记录请求正文或推送凭据。
`subscription_releases` 表示正在等待的订阅释放操作达到 32 个；`subscription_release_queue`
表示释放请求无法进入能力组队列。

## 原生语音退出

daemon 日志中的 `Voice resources released` 在取消和清理之前记录关闭来源。通过
`agent_id`、`voice_id` 和时间关联同一次语音；`native` 标识原生语音，
`playback_queue`、`pending_acknowledgments`、`oldest_ack_ms` 和 `input_idle_ms`
保留关闭前的队列及等待状态。

| `reason`                                                   | 关闭入口                              |
| ---------------------------------------------------------- | ------------------------------------- |
| `client_stop` / `client_abort`                             | 客户端关闭语音模式或提交中止请求      |
| `connection_dropped`                                       | 所属物理连接被释放                    |
| `target_replaced`                                          | 语音切换到另一个 Agent                |
| `input_timeout` / `playback_ack_timeout`                   | 输入等待或播放确认超时                |
| `native_input_queue_full` / `native_input_closed`          | 麦克风输入队列已满或被关闭            |
| `playback_queue_full`                                      | 下行播放队列溢出                      |
| `native_closed` / `native_failed` / `native_output_closed` | Provider 报告结束、失败或关闭输出通道 |

Codex Provider 另外记录 `Codex realtime media stopped`，区分 `caller_cancelled`、
`peer_ended`、`data_channel_closed`、`data_channel_closing`、`data_channel_error`、
`data_channel_stream_ended` 和 `media_io_failed`。媒体后台任务保留 Agent 和原生会话的
span；`Codex realtime audio I/O stopped` 的 `stage` 区分麦克风和下行播放。
`Codex realtime stop requested` 记录随后向原生会话发送停止请求的清理步骤。

排查时先找最早的关闭来源，再看后续清理日志；原生时间线中的 `ended` 只表示最终状态。
这些日志不记录音频、转写文本、SDP 或任意原生错误包。语音错误以固定的 `reason` 和
`retryable` 字段记录为 WARN，正常停止记录为 INFO；自动证据沿用现有 WARN/ERROR 采集规则。

## 分享与排查

报告会删除常见凭据／提示词字段所在行、隐藏 URL、邮箱和常见用户目录；桌面日志在客户端
导出前再次脱敏。可先在诊断窗口检查内容，再分享附件。没有自动上传、账号授权或自动建 Issue。

若报告显示 unavailable / truncated / timeout，可据此判断缺失来源，而不是将其误认为
“检查通过”。进程立即崩溃／强杀、未写入日志的前端错误及仅输出到 stderr 的内容不保证
被保留。对于这类问题仍需平台崩溃报告或复现步骤。
