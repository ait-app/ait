# Antigravity CLI

Ait 的 `antigravity` Provider 使用 Google 官方 AGY CLI，主会话通过官方 ACP（`agy acp`）运行，
支持 ACP 的旧版也可使用，推荐 **AGY 1.5.16 或更新版本**以获得原生子代理审批转发，
以及 1.5.15 已提供的后台任务、子代理与取消收尾修复。
仅安装 Antigravity IDE 不足以启动这个 Provider。

## 安装与登录

macOS / Linux 的官方安装：

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

Homebrew：

```bash
brew install --cask antigravity-cli
```

Windows 的官方安装和企业认证配置见
[Google 安装文档](https://antigravity.google/docs/cli/install/)。
安装后先在终端运行 `agy`，完成原生登录，再在 Ait 选择 Antigravity。
Ait 使用 CLI 的缓存认证；登录信息不进入 Ait Provider snapshot 或 persistence handle。

创建/恢复会话和配置变更后的重连，会先用只读的 `agy models` 检查缓存认证。
检查失败时直接返回错误，避免启动可能打开浏览器的会话进程。
未登录或登录失效时，聊天、模型列表和额度页会直接提示 Provider 未登录，创建请求返回
`provider_sign_in_required`。请手动在终端运行 `agy` 完成登录，再回到 Ait 重试。
排队的消息会先按启动重试规则等待约 30 秒，因为开机后桌面钥匙串可能稍后才解锁。
Linux 上 AGY 把登录存在桌面钥匙串（Secret Service）中，按 `service=gemini`、`username=antigravity`
查找。主机异常断电可能让条目留下、查找属性丢失，AGY 因此报告未登录；重新登录即可重建条目。
该检查使用本次调用的原生环境和工作目录，不保存结果。重新登录后可直接重试。
额度刷新不做这项检查：它使用的 `agy usage` 子命令在登录不可用时直接报错，不会打开浏览器
（见[账号额度](#账号额度)）。

daemon 默认检查 PATH，其次检查官方 `~/.local/bin/agy`、Windows 的
`%LOCALAPPDATA%\agy\bin\agy.exe`、`HOMEBREW_PREFIX/bin/agy`、
`/opt/homebrew/bin/agy`、`/usr/local/bin/agy` 与 Linux Homebrew 目录。
因此桌面应用的 PATH 未包含终端安装目录时仍能发现标准安装。

非标准安装可在启动 daemon 前指定路径：

```bash
export AIT_SERVER_ANTIGRAVITY_BIN="/custom/path/agy"
```

显式路径不可用时 Provider 显示 unavailable，不切换到其他安装。
不按版本号禁用 Provider：只读检查 `agy acp --help` 成功后可继续发现模型，具体能力由会话握手确认。
完全不支持 ACP 的 CLI 需要升级；命令无法启动时同时提示检查安装，避免把启动故障一律归因于版本。
Ait 不自动安装或升级 CLI。

## ACP 运行状态

主会话全部通过 `agy acp` 运行，不再保留 headless 主会话兼容路径。
旧版可继续多轮文本对话和其握手声明支持的功能。缺少图片能力时，只拒绝带图输入并提示升级，
纯文本仍可发送；缺少恢复能力时，当前会话仍可继续，聊天中提示恢复和配置切换需要升级。
配置切换因恢复能力缺失而被拒绝时，保留原连接和原配置，不丢弃仍可用的对话。
版本低于 1.5.15 或无法确认版本时，遇到 shell/子代理调用或取消操作会显示对应升级提示；
旧版可能提前结束后台任务所在轮次，因此其完成状态和用量可能不完整。提示只进入显示时间线，不注入模型输入。
普通命令和其他工具缺少结束状态时，Ait 仍将本轮标为失败。
若看到工具结果未确认的提示，先查看本轮工具卡，核对进程、文件或远端操作的实际状态，再决定是否重试。
这条提示本身不表示额度耗尽或登录失效，Ait 不会自动重发输入。
复现时可从设置的「应用诊断」[导出故障证据](diagnostics.md)。
无 `transport` 标记的旧会话 handle 会按原原生 conversation UUID 直接通过 ACP 恢复，不重放历史，
恢复后累计用量从新的 ACP 轮次起算。

1.5.18 的真实测试发现原生 ACP 不返回子代理 `conversation_id` 与 `log_uri`；
子代理执行本身正常，卡片只展示原生实际返回的信息。
结构化摘要生成仍使用隔离、禁止工具的 headless `--json-schema` 调用；
账号额度使用只读子命令 `agy usage --output-format json`，不增加轮询。
协议切换不承诺消除个人订阅的条款风险。

已录制 Linux x86_64 / AGY 1.5.18 的多轮、配置切换、关闭恢复、图片、文件工具、原生子代理交互，
脱敏后在 adapter 测试中离线回放；补充 smoke 确认普通模式审批拒绝、取消、shell 输出与退出码、
子代理写入文件及后台 shell 在关联 prompt 完成前结束。macOS 和 Windows 的真机验收尚未完成。
旧版兼容另实测 Linux x86_64 / AGY 1.5.13 与 1.5.15 的三轮文本对话和关闭后恢复；
这不表示 1.5.13 的后台任务和子代理收尾问题已修复。
录制测试默认跳过，需显式指定已登录的官方测试程序与私有录制输出路径；见
[原生 ACP 测试](../../crates/provider/antigravity/src/acp/tests/native.rs)和
[录制回放操作说明](provider-replay.md)。

## 原生扩展能力

`/btw` 侧问答、Orchestrator 阶段和原生子代理的观测与控制不在 ACP 内，由 Ait 连接自己启动的 AGY
进程提供。这些扩展默认开启，不再按版本号或可执行文件内嵌的 protobuf 描述符做预检；
即使 AGY 刚升级到新版本，也会正常尝试连接。

只有在运行期实际捕获错误时（例如私有日志未输出 HTTP 端口、回环连接失败、根会话身份校验失败、
事件流异常断开、`/btw` 模型映射或隔离校验失败、子项控制被拒或失败），Ait 才会记录告警日志并关闭
受影响的扩展能力。主 ACP 会话仍照常使用，且不会自动重发输入。

可选的 SQLite 历史恢复仍会在需要时有界读取 CLI 内嵌的 `codeium_common.proto` 以解析模型枚举；
读取失败只跳过该次恢复，不影响实时扩展。核对某个 CLI 文件的模型枚举是否仍可解析，可运行默认跳过的
`installed_native_model_descriptor_parses`（用 `AIT_AGY_TEST_BIN` 指定文件，不发起模型轮次）。

## 执行模式与会话

| 模式                      | 原生行为                                                   |
| ------------------------- | ---------------------------------------------------------- |
| Local Permissions（默认） | 保留本机 AGY 权限规则；需要审批时显示原生允许与拒绝选项    |
| Accept Edits              | 原生 `accept-edits` 模式，允许编辑；需要审批的命令询问用户 |
| Plan                      | 原生 `plan` 模式                                           |
| Full Access               | `--dangerously-skip-permissions`，全部工具调用自动批准     |

需要审批时，Ait 暂停该工具并显示 AGY 提供的选项，等待用户选择。
选项数量、名称和授权范围以本次 AGY 请求为准，例如仅允许一次、记住允许或拒绝；
用户选中的原生选项原样回传 AGY，不把一次允许扩展成 Full Access，也不由 Ait 改写全局权限文件。
AGY 本地规则已经允许或拒绝的操作继续由 AGY 自行处理。
取消、关闭、会话故障或轮次结束会撤回未决审批，过期选择不能用于后续工具调用。
无人值守 Bot 仍由 runtime 拒绝交互审批，不等待用户。
权限边界见 [ADR-325](../decisions/providers/adr-325-antigravity-interactive-permissions.md)。

AGY 1.5.15 在原生子代理需要工具审批或提问时，可能停在等待状态而不向父 ACP 客户端转发请求。
这是原生 CLI 的转发缺陷，不代表登录失效。1.5.16 已修复，见
[官方更新记录](https://antigravity.google/docs/changelog.md)。升级后新建会话会启动新版进程；
已有会话需在旧原生进程关闭后恢复，单纯关闭聊天界面再打开不保证重启原生进程。
已运行的旧进程不会随二进制替换自动升级。不要将切换 Full Access 当作修复。

在沙箱化 Worktree（`sandbox: worktree_writes`）中，交互会话进程（含取消或切换配置后的重连）受外层
Seatbelt / `bubblewrap` 写入隔离约束：允许写入当前 worktree、Git 目录及 `~/.gemini/antigravity-cli`，
但该目录下的 `builtin`、`hooks.json`、`plugins`、`settings.json` 与整个 `~/.gemini/config` 保持只读；
启动参数追加 ACP 支持的 `--sandbox=false`，避免与外层沙箱嵌套冲突；不修改全局配置。
ACP 参数见[官方说明](https://antigravity.google/docs/ide/extensions/acp)。

ACP 工具卡片保留原生状态和错误。交互审批被拒绝后，Ait 显示普通权限拒绝信息卡片；
原生正常结束时，即使没有文字回复也正常结束本轮。原生认证、连接或协议故障仍显示失败。
开发服务器与常驻定时任务可以跨轮运行，见 [AGY 1.5.15 更新记录](https://antigravity.google/docs/changelog.md)。
AGY 明确将 `run_command`（非空 `CommandLine`）或 `schedule`（非空 `CronExpression`）标记为
`IsDaemon: true` 且已开始运行时，正常结束本轮只确认启动，卡片不会预填退出码。
同一连接稍后收到退出结果时，原卡片会更新，即使已进入下一轮。
仅设置 `WaitMsBeforeAsync` 的普通后台命令与一次性 `schedule` 定时器（`DurationSeconds`）
会由 AGY 保持本轮打开直至结束，运行期间同进程 harness 会将后台任务与等待状态实时投影到
`runtimeInfo.extra.backgroundTasks`（在输入框上方胶囊与运行页脚显示等待原因，提示可直接插话）。
关闭或重连后，Ait 无法继续从旧连接获取退出结果。

AGY 的 stderr 与 RPC 错误会做有界分类诊断，仅公开权限、登录、额度、模型/API 或协议失败说明；
原始诊断不进入 Ait 日志或快照。更详细的原生日志位于 `~/.gemini/antigravity-cli/log/`，
incident 导出默认从该目录采集，可通过 `AIT_DIAGNOSTICS_ANTIGRAVITY_LOG_DIR` 覆盖。

模型和思考等级分开选择。`agy models` 把每个模型的每个 effort 各列一条记录
（如 `gemini-test-high` 与 `Gemini Test (High)`）；ID 以 `-<effort>` 结尾且标签以对应的
`(<Effort>)` 结尾的记录归并为一个模型，effort 成为该模型的思考等级选项，
按 low、medium、high、xhigh、max 排列。其余记录保持为单独的模型，没有思考等级。

ACP 根据原生配置选项设置模型、思考等级和模式，并复核整份最终快照；
若后续选项导致已选模型或等级变化，拒绝发送本轮输入并保留原配置。
模型列表不报告默认 effort，Ait 以该模型在原生列表中的第一条变体作为选择器默认思考等级。
所选模型不提供的等级在发送前拒绝，并提示重新选择。
分组之前保存的完整 slug（如 `gemini-test-high`）仍然有效：按模型加 effort 解析，
显式选择的思考等级优先于 slug 中的 effort；运行信息显示归并后的模型和实际使用的等级。

会话支持多轮文本和图片、工具进度、累计 token 用量与 conversation ID 恢复；
模型或模式修改在下轮开始前通过同一 conversation ID 重启原生连接。
读写、编辑、shell 和子代理步骤使用对应的工具卡片；
MCP 调用按 `mcp__<server>__<tool>` 显示实际工具及其参数，不显示 AGY 的 `call_mcp_tool` 包装，
原生子代理时间线里的 MCP 调用仍显示原始包装；
编辑卡片展示原生参数里的 Target/Replacement 文本，多处替换时每处一个 hunk；
写入卡片在原生没有返回写入内容、编辑卡片在参数缺失或格式不符时，只展示文件路径；
参数很大时，写入和编辑卡片仍保留类型和路径，命令卡片保留命令；各文本字段按 32 KiB 截断，
多处替换的 diff 按 64 KiB 截断，截断处都附截断提示。

Ait 关闭或重启不会删除原生 conversation，已存 Ait 时间线也会保留。
需要在终端继续时使用会话页面的恢复命令：

```bash
agy --conversation <conversation-id>
```

取消发送 `session/cancel`，等待关联 prompt 的原生终态。在 AGY 1.5.15 及更新版本上，
原生确认 `stopReason: "cancelled"` 后 Ait 将取消的工具卡显示为中性的 `canceled` 状态，
并吸收连接上迟到的旧工具收尾更新而不污染下一轮；若有排队后续输入则直接复用当前 `agy acp`
连接与同进程 harness，无后续任务且会话完全空闲时自动回收该空闲进程；
取消超时、旧版（低于 1.5.15）或进程提前退出时则回收连接并显示失败，下一条用户消息仍可重连。
原生错误、协议错误和进程崩溃同样会回收连接，避免重复结束事件；发送失败的消息不会自动重发。
Windows ACP 的真实取消行为尚未验证。关闭仍会回收拥有的原生进程。

支持 `session/resume` 的 AGY 会话在完全空闲（无进行中轮次、无排队输入、无待处理审批或提问、
无运行中的 `IsDaemon: true` 命令或定时任务，且同进程 harness 后台任务与子代理已结算或超过 5 秒
收尾宽限）时，Ait 会发送 `session/close` 并回收 `agy acp` 子进程，同时保留 Agent 的 `idle` 状态、
会话注册、累计用量与持久 conversation UUID，避免长驻空闲进程占用原生实例或阻塞外部切号与升级。
下一条用户输入到来时，Ait 会按同一 conversation UUID 自动通过 `session/resume` 重新连回原对话
并重新接入同进程 harness（缺少 `session/resume` 能力的旧版 CLI 保持连接不释放）。

## 提问

AGY 调用 `ask_question` 时，Ait 弹出与 Claude Code、Codex 相同的提问卡片，等待用户回答后本轮继续。
每个原生问题对应一个问题：单选和多选沿用 AGY 给出的选项文字，带选项的问题可以改填自由回答，
没有选项的问题只有输入框。AGY 不为问题提供标题，多个问题的标签依次为 Q1、Q2……。
回答按 AGY 的选项标识和自由回答字段回传；关闭卡片表示跳过全部问题，AGY 继续本轮且不显示权限拒绝卡片。
取消、关闭会话或轮次结束会撤回未回答的提问。提问卡片无法展示的表单会被拒绝，AGY 改为在聊天中以文字提问。

`PreToolUse` hook 对 `ask_question` 返回 `ask` 时，AGY 先请求审批，批准后再提问，Ait 依次显示两张卡片。
同一步骤的提问到达时，尚未回答的审批自动撤回，其他工具的审批不受影响。这一流程需要 AGY 1.6.4 或更新版本；
实测 1.6.2 在权限检查后既不请求审批也不提问，本轮会一直等待，只能取消。

AGY 只对声明支持表单的 ACP 客户端发送提问表单，Ait 在主会话初始化时声明；`/btw` 侧问答禁用工具，不声明。
表单格式取自 AGY 1.5.22；不发送表单的旧版仍在聊天中以文字提问。无人值守 Bot 由 runtime 拒绝交互请求，
提问按全部跳过处理。离线测试使用同一格式的合成帧，浏览器回归为
`apps/mobile/e2e/browser/acp-provider-questions.spec.ts`；真实 CLI 的验收使用默认跳过的
`native_question_reaches_acp`（需要已登录的 AGY 与 `AIT_AGY_TEST_BIN`、`AIT_AGY_TEST_MODEL`）。

## 账号额度

Ait 使用同一个 AGY 安装的 `agy usage --output-format json` 读取原生账号额度。
这个子命令从 agy 1.5.22 起提供，输出与 `agy --print /usage --output-format json` 相同。
Ait 不使用后者：print 模式在静默刷新登录失败或超时（例如暂时连不上 Google 的令牌接口）时，
会自行打开浏览器要求重新登录，后台刷新每次重试都会再弹一次；`agy usage` 在同样情况下只报错退出。
每次读取前 Ait 先查询 `agy --version`；早于 1.5.22 的 agy 不查询额度，用量卡片不显示 Antigravity，
升级 agy 后恢复。
主机用量使用 daemon 的登录环境；活动会话用量使用该会话的启动环境和工作目录，
不会替换为主机账号。账号身份取自原生 OAuth token 文件中的账号与认证方式，只以摘要形式在内存中比较；
主机快照按该文件内容区分登录，按 [Provider 规格](../architecture/provider.md#账号用量)的活动规则复用，
同时到达的读取共用一次查询，读取失败时保留同一账号上次成功的额度。手动刷新会绕过缓存。
未登录时不缓存，每次读取都重新查询。

用量卡片分别保留原生模型组的 5 小时和每周窗口、剩余百分比与重置时间。
原生 JSON 省略零值：缺少剩余比例的窗口按已用尽显示；重置时间为 Unix 纪元（未设置）时不显示重置时间。
这些窗口是账号的共享配额，与对话的累计 token 计数不同；不会从 token 计数推算余额。
原生响应没有账号名称或套餐时，Ait 不猜测这些信息。

可在同一主机终端执行上面的命令检查原生返回。该内置命令不发起模型轮次，
不创建 conversation；认证继续由 AGY 管理。没有额度窗口时显示不可用，
查询超时或响应不符合原生命令结构时显示读取失败，不转发原始错误体。
停止或尚未启动的会话仍需先启动或恢复，才能查询其当前账号。

验证和兼容范围见 [账号额度接入报告](../archive/reports/providers/antigravity-account-quota-2026-10-14.md)。

## 当前接口范围

文本、文本附件和 PNG/JPEG/GIF/WebP 图片支持。ACP 直接发送原生图片块，
同时将图片保存到 daemon 数据目录的私有 `agents/provider-images`，供历史消息预览和关闭后恢复；
不把图片写到工作区，也不更改原生权限。实际读图仍受所选模型能力和 AGY 原生权限约束。

单轮 JSON schema、system prompt、stdio 与 SSE 的会话级 MCP 配置、
导入前分页预览与 rewind 尚未接入。
活跃轮次的轮中插话（纯文本、文本附件、图文混排及纯图片）在同进程 harness 已连接时经
`SendUserCascadeMessage`（携带本轮锁存的 ACP `cascadeConfig` 与原生 `media`）直接提交，
在等待后台命令或 `schedule` 定时器期间也可立即唤醒模型而不打断后台任务（见 ADR-1174）；
启动受管进程时自动注入 `ANTIGRAVITY_SERVER_CSRF_TOKEN` 以通过 AGY 1.6+ 的本地校验。
仅在 harness 断开、`cascadeConfig` 尚未就绪或目标不支持图片/结构化输出约束时退回排队队列。
原生历史列举与导入通过官方 ACP 的 `session/list` 与 `session/load` 完成（自动过滤 Ait 辅助摘要会话）；
从 AGY 1.6.4 起，新的 headless 运行（`agy -p` 与 `--input-format stream-json`）不在列表中，
在 AGY 交互终端或 ACP 会话中继续发送一轮后才可导入；
缺少 `list`/`load` 能力的旧版 CLI 自动降级为不支持导入，日常打开已有会话仍保留 Ait 本地时间线而不重复回放。
不支持的输入与配置在发送前拒绝，保留具体输入错误原因；图片无法保存时提示检查磁盘空间和目录权限。
HTTP 的会话级 MCP（包括 daemon 自动注入的 `ait`）经 ACP 交付，范围和版本限制见
[MCP 手册](mcp.md#provider-自动注入)。AGY 自身已配置的工具与 MCP 仍由原生 CLI 加载。

设计见 [ADR-087](../decisions/providers/adr-087-antigravity-cli-provider.md)、
[ACP 迁移决策](../decisions/providers/adr-312-antigravity-acp-migration.md) 与
[MCP 交付决策](../decisions/providers/adr-320-antigravity-agent-mcp-over-acp.md)，
验证见 [报告](../archive/reports/providers/antigravity-cli.md)。
