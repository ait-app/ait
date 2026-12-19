# MiniMax Code

AIT 使用 MiniMax Code 官方 ACP 接口，Provider 名称为 **MiniMax Code**，标识为
`minimax-code`。这是 Paseo 使用的接入方式；`mmx` 多媒体/API CLI 是另一个程序。

## 安装与登录

使用 Node.js 22.19–22.x 或 24–26.x，安装当前最新版并完成原生登录：

```sh
npm install --global @minimax-ai/code@latest --include=optional
mcode --version
mcode login
```

当前验证版本为 **0.8.2**（2026-12-05 本机安装版本）。如果 npm 阻止安装脚本，
MiniMax Code 的 SQLite 组件需要显式允许；支持 `--allow-scripts` 的 npm 可执行：

```sh
npm install --global @minimax-ai/code@latest --include=optional --ignore-scripts=false \
  --allow-scripts=@minimax-ai/code,better-sqlite3
```

重新启动包含此实现的 AIT daemon，刷新 Provider 目录，选择 MiniMax Code 创建会话。
模型、思考等级、工作模式和权限选项取自已登录的原生程序。
`Default`/`Plan` 是工作模式，`Permissions` 是原生工具审批策略，两者分别设置。
原生模型目录把每个模型按推理变体分别列出（如 `M3`、`M3 · thinking`，值为
`m:minimax:MiniMax-M3:v:` 与 `m:minimax:MiniMax-M3:v:thinking`），思考等级又是另一个
只对部分变体提供的选项。AIT 把三者拆成三个控件：

| AIT 控件                         | 原生选择                                           |
| -------------------------------- | -------------------------------------------------- |
| 模型选择器                       | 每个模型只列一次，不带变体                         |
| Thinking 开关（`thinking_mode`） | 开为推理变体，关为非推理变体（值以 `:v:` 结尾）    |
| 思考强度选择器                   | 该模型的变体提供的原生思考等级，选项 ID 就是原生值 |

Thinking 开关是与 `permissionMode` 并列的功能项，当前模型另一侧变体不存在或已知被原生拒绝时不出现。
以 `mcode 0.7.7` 为例：`M3` 有开关、没有思考等级；`M3.1-Flash` 提供
Default/Low/Medium/High/Xhigh/Max 等级、没有开关。

- 未设置开关时，AIT 优先保持当前变体。所选变体被原生拒绝时依次尝试该模型的其他变体，
  开关要求的变体被拒绝时也一样，会话不会因此失败。
- 思考强度只在推理变体上生效：开关关闭时忽略已保存的等级，开关打开时该变体不提供的等级
  会被拒绝。
- 运行中的会话修改开关后下一轮生效，开关先显示已保存的值。
- 此前保存的思考选项 `off`、`thinking`、`thinking:<等级>` 仍按原含义选择变体和等级，
  显式设置开关时以开关为准。旧会话保存的完整原生模型值仍按原值应用，运行时信息只报告
  拆分后的模型与思考等级。
- 不使用 `:v:` 标记的模型值保持原样，没有开关，思考选项就是原生思考等级。
- 标题等辅助摘要经 `mcode exec` 生成，没有开关：选了思考等级就用 `thinking` 变体，不选则用模型本身。

模型目录会在临时原生会话中验证每个变体，并分别读取该变体确认的思考等级。
验证不发送提示词、不执行工具，也不修改原生默认模型或权限；整轮验证最多 30 秒。
全部变体被拒绝的模型标为不可选；传输断开或超时仍作为发现失败处理。
adapter 在进程内记下每个变体被原生接受还是拒绝：另一侧变体被拒绝的模型不显示开关。
新会话的功能列表在临时会话中确认尚未选过的另一侧变体（多一次 `session/set_config_option`）；
运行中的会话不额外探测，回退时记下被拒绝的变体并隐藏开关；已知被拒绝的变体排到其他变体之后再尝试。
这份记录在模型目录重新验证时更新。

`mcode` 0.7.1 至 0.7.7 列出的非 thinking 版 `M3.1-Flash` 在
`session/set_config_option` 返回 `Invalid model reasoning`。AIT 根据实际确认结果
不为它显示开关，不硬编码模型黑名单，也不擅自替换用户所选模型。

daemon 默认从 PATH 查找 `mcode`。自定义安装位置使用：

```sh
export AIT_SERVER_MINIMAX_CODE_BIN=/absolute/path/to/mcode
```

该变量只填写可执行文件路径；会话启动时 adapter 会追加 `acp`，不经过 shell。
宿主继承原生环境；不要把凭据写入仓库或作为启动参数提交。

## 订阅用量

在设置中选择对应的 Host，打开「用量」查看 MiniMax Code 套餐、剩余额度、重置时间和
Credits。不限 5 小时额度的套餐只显示周额度。未登录或未订阅时不显示卡片，
剩余为零时仍显示。工具栏摘要默认使用第一个有百分比的窗口。

订阅查询使用该 Host 上 npm 安装的 `@minimax-ai/code` 自带的账号查询接口
（已验证 `mcode 0.8.8`），与交互界面的 `/usage` 读取同一份数据。查询不发送提示词。
若看不到卡片，先在同一台 Host、同一用户和 profile 下启动 `mcode`，输入 `/usage`
核对登录和订阅。若原生读数正常，请确认 daemon 能找到 Node.js，且 `mcode` 直接指向
npm 包的 `cli.js`，可以是符号链接。自定义包装脚本和没有该运行时接口的版本无法查询额度。

会话详情只显示启动时能确认的登录。登录状态变化后，旧会话不会展示新账号的额度；
重新启动该会话后再查看。主机用量可以直接刷新。

## 已接入能力

- 原生模型与推理等级、Default/Plan 模式和独立权限选择。
- 文本/图片输入、流式回答、推理、工具进度、审批和原生 token 用量。
- 运行中选择「引导」时，Ait 通过 `mcode/session/steer` 把普通文本追加到当前回合。
  按每次 ACP 握手声明的扩展判断支持情况。旧版未声明此方法、原生明确拒绝、正在等待审批或回答、
  消息含图片或附件、发送斜杠命令时，Ait 都会保留完整输入，等当前回合结束后发送。
  若回执超时或无法确认是否送达，Ait 不会自动重发。
- `ask_user` 问卷以提问弹窗呈现：每个原生步骤对应一个问题，保留原生顺序、步骤标题和选项说明，
  自由填写项并入同一个问题；回答按原生字段返回，工具调用详情不再另行渲染问卷。
- 停止原生回合及受管进程清理；原生错误脱敏后保留在 AIT 中。
- AIT 会话关闭/重启后恢复 MiniMax Code 原生上下文和 AIT 展示历史。
- 在新会话启动时传入 MCP servers 与附加 system prompt；这些启动配置不能在同一
  原生进程内切换。

当前不提供 MiniMax Code 外部会话导入、回退或实时语音。
本次也没有启用任意自定义 ACP provider 的动态注册。

## 验证入口

离线测试不访问模型服务：

```sh
cargo test --locked -p provider-minimax
```

真实测试需要已经登录的原生程序，会调用模型并在临时目录执行测试任务：

```sh
AIT_TEST_MINIMAX_CODE_BIN="$(command -v mcode)" \
  cargo test --locked -p provider-minimax --lib tests::live -- --ignored --nocapture
```

浏览器真实联调使用独立的临时 daemon 和工作区，不连接正在使用的 AIT 服务：

```sh
AIT_TEST_MINIMAX_CODE_BIN="$(command -v mcode)" \
  npm exec --workspace=@ait/mobile -- playwright test --project=real-provider \
  e2e/browser/minimax-code.real.spec.ts
```

[设计决策](../decisions/providers/adr-197-minimax-code-acp.md) ·
[本次验证](../archive/reports/providers/minimax-code-acp-2026-10-28.md)
