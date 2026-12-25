# Claude Code

在运行 Rust daemon 的机器上安装并登录 Claude Code：

```sh
claude --version
claude auth login
claude auth status
```

启动应用后，在新建 Agent 时选择 **Claude Code**。模型和推理等级来自本机 CLI。
默认使用 `default` 审批模式；工具授权和 Claude 的提问会出现在同一会话中。

如果桌面进程找不到命令，在启动 daemon 或 `npm run dev:desktop` 前设置：

```sh
export AIT_SERVER_CLAUDE_BIN=/absolute/path/to/claude
```

可用 `CLAUDE_CONFIG_DIR` 选择 Claude 自身的配置目录。认证信息继续由 Claude Code 保存；
无需在 Ait 配置 API key。默认加载 Claude 用户、项目和本地设置以及 CLAUDE.md、技能和 MCP。

通过 WebSocket 创建时使用 `config.provider: "claude"`，例如：

```json
{
  "config": {
    "provider": "claude",
    "cwd": "/absolute/project",
    "model": "sonnet",
    "modeId": "default"
  }
}
```

先通过 `workspace.open.request` 打开工作目录，再发送 `agent.create.request`。
后续发送、等待、取消、审批与历史查询沿用已有 Agent 接口。
可选 `modeId`：`default`、`plan`、`acceptEdits`、`auto`、`bypassPermissions`。
省略 `model` 和 `thinkingOptionId` 时使用 Claude 默认配置。
模型列表中的 `defaultThinkingOptionId` 是 Claude Code 对该模型实际采用的推理等级（通过 `get_settings` 逐个查询，
包含 Claude 自身设置的影响），应用新建 Agent 时据此预选；不支持该查询的旧版 CLI 没有这个字段。

模型/模式切换在下一轮生效；服务重启或取消后继续使用同一原生 Session UUID。
fast mode 和关闭思考按 CLI 模型列表中的 `supportsFastMode`、`supportsThinkingOff` 展示；旧版 CLI 没有报告的，
以及不在列表中的模型，按 `resolvedModel` 或模型 ID 对应的官方模型判断。

运行中发送消息的处理见[轮次规格](../architecture/turn.md#输入)：RPC 缺省中断当前轮次，
MCP `agent_prompt` 缺省 steer，`queue` 等当前轮次结束。`messageId` 用于幂等重试，必须在重试时保持内容和投递方式不变。
语音占用期间，新文本不会打断语音；已接收消息的重试仍返回原有结果。

支持图片、文本附件、MCP 配置、精确工具预授权、原生持久授权和提问。
令牌、费用与上下文用量来自 CLI，账户额度通过已有 OAuth 登录只读查询；API key 登录
或额度接口不可用时显示 unavailable，不估算订阅余量，也不自动刷新凭据。

`agent.rewind.request` 的 `mode` 可为 `conversation`、`files` 或 `both`。会话回退会创建
原生分支并保留原始历史；文件回退只恢复 Claude 原生检查点跟踪的文件。`both` 先恢复
文件再切换会话，后一步失败时文件恢复不会自动撤销。`/rewind [message-id]` 可恢复指定
检查点的文件，省略 ID 时选择最近的可用检查点。

你自己发起的对话每轮结束后，Claude Code 会预测下一条提示词，以灰色文字显示在空的输入框中；
按 Tab 或点按输入框下方的提示即可填入，不会自动发送。每条预测是一次额外的模型请求；Claude Code 在对话刚开始、
提示缓存未命中或预测不合格时不给出，所以不是每轮都有。
该功能可在 **设置 → 主机 → 智能体 → 建议后续提示词**（daemon 配置 `promptSuggestions`，默认开启）关闭，
关闭后客户端立即不再显示建议，已启动的会话要到下次启动才停止向 Claude Code 索取预测。由其他 Agent、定时任务或 Bot 启动的 Agent 不索取预测。Ait 在索取预测的会话中设置
`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true`，因此 Claude Code 自己的 `promptSuggestionEnabled` 设置不起作用。

子 Agent、后台任务和 Workflow 使用独立时间线，父轮次完成后仍可接收子任务输出。
子任务由原生父子关系确认身份，关闭或丢失进程后不会继续显示为运行中。

完整边界见 [ADR-052](../decisions/providers/adr-052-native-provider-capabilities.md)，当前验证状态见
[能力补齐清单](../archive/plans/provider-parity.md)和[验证报告](../archive/reports/providers/provider-parity.md)。
[初版报告](../archive/reports/providers/claude-code-provider.md)保留初次接入时的历史数据。
