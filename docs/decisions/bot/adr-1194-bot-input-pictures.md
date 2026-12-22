---
id: ADR-1194
status: accepted
date: 2026-12-22
supersedes: []
amends:
  - bot/adr-292-rich-media-channel-delivery.md
paths:
  - crates/bot
  - crates/domain/src/bot.rs
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/core/src/protocol/prompt.rs
  - crates/provider/native/src/images.rs
  - crates/provider/runtime/src/rpc/agent_execution/bot.rs
  - crates/provider/runtime/src/service/bot_execution.rs
  - apps/mobile/src/bots
  - packages/protocol/src/bot
  - docs/operations/bots.md
---

# ADR-1194：Bot 输入携带图片，按会话能力内联或只给路径

## 背景

[ADR-292](adr-292-rich-media-channel-delivery.md) 让 Bot 的回复能在 Telegram、飞书、Lark 与 QQ 发出原生图片，但入站仍是纯文本：
Bot 标签页不能附加图片，外部 Channel 收到的图片被丢弃或只留下占位文字。Provider 运行时的输入本身支持内联图片，
但各适配器对不支持图片的模型的处理是拒绝整条输入，Bot 的轮次会因此失败。

## 决策

- `Turn` 新增 `images`，每项为 `{path, mimeType}`，为空时不写入。一条输入至多 8 张图片，单张 10 MiB，合计 40 MiB；
  类型按文件头判断，只接受 PNG、JPEG、GIF 与 WebP。有图片时正文可以为空，去重时图片记录与正文一同比较。
- 图片在接纳前写入 `<data>/agents/provider-images/bot`，以内容的 SHA-256 命名。选 Provider 图片目录是因为它已经是
  客户端预览、沙箱内 Agent 与出站图片投递（ADR-292）共同可读的位置；轮次因此只需保存路径，
  Bot 可以把同一路径交给它启动的 Agent，也可以在回复中原样发回。单独的子目录使这些文件只归 Bot 所有：
  外部 Channel 对任意发送者开放（[ADR-290](adr-290-open-channel-senders.md)），所以该目录有 1 GiB 的总量上限，
  写入前淘汰最旧的文件；Provider 自己的图片与 timeline 引用同名文件，不能按同样方式淘汰。
  Provider 适配器把内联图片投影到 timeline 时，先在该子目录中查找内容相同的同名文件并直接引用，
  否则同一张图片会在没有上限的根目录下再存一份；子目录名由 `provider-core` 提供，Bot 与适配器共用。
- `bot.message.send.request` 新增可选的 `images`（`{data, mimeType}`，base64）。`Bots` 在请求进入 Bot worker 之前
  把它们存为文件并替换为记录，worker 与持久化只见到记录；客户端不能指定 Host 上的路径。
  Host 以 `workspace-bot-images-v1` 宣告该能力。
- Telegram、飞书、Lark 与 QQ 在消息通过原有接纳规则后下载图片并随消息接纳；读不到的图片不阻止消息，
  正文注明未能读取的张数。下载留在接收循环内，使轮次只保存已落盘的文件而不保存平台的资源标识与凭据；
  代价是下载期间该 Channel 不读取其他消息，因此一条消息的图片共用 20 秒期限，
  已接纳的重投消息与注定被拒绝的消息不下载。微信、iMessage 与 Webhook 保持文本。
- 图片路径总是写入输入信封受信任的 `source.images`。图片内容另以内联形式随 `Action::Send.images` 交给 Provider 运行时，
  运行时用新增的端口方法 `AgentSession::accepts_images` 询问会话，不接受时去掉内联图片。
  该方法默认回答否，各适配器的回答与自身 `start_input` 的判断共用同一条件。
  编码后超过 5 MiB 的图片不内联，只给路径：这是模型接口中最小的单图限制，而路径对有文件工具的会话同样可用。
  这延续 [ADR-299](../providers/adr-299-runtime-reads-adapter-capabilities.md) 的方向：由适配器声明能力，运行时据此决定，Bot 不按 Provider 名称分支。

## 考虑过的替代方案

- 把图片存在 Bot 存储根内：出站投递与客户端预览都只允许读取 Provider 图片目录，需要再开放一个目录或复制文件。
- 让 Bot 在发送前自行判断 Provider 是否支持图片：Bot 不持有会话，只能按 Provider 名称猜测，且模型可在会话中更换。
- 直接内联并在适配器拒绝后去掉图片重试：一次拒绝在部分适配器上会关闭会话，重试的投递语义也不确定。

## 后果

- 支持图片的会话直接看到图片；其余会话只拿到路径，轮次不会因图片失败。会话无法判断时（原生 Host 上的 DeepSeek Harness）按不支持处理。
- 带图片的轮次写入后，旧 daemon 无法加载 Bot 存储。
- Bot 的图片目录有上限并按时间淘汰，旧轮次的图片路径可能不再指向文件，引用它的 timeline 预览随之失效；
  仍在排队的轮次执行时图片已被淘汰的，正文注明未能读取。Provider 图片目录的其余部分不受影响。
- 该上限不约束 Provider 自己的会话记录：Bot 处理过的内联图片仍由 Provider 保存，对任意发送者开放的 Channel 需要留意。
- 把下载移到执行阶段可以完全解除对接收循环的占用，但需要在轮次中保存平台资源标识，本决策未采用。
- 飞书与 Lark 下载消息图片需要应用具备 `im:message:readonly` 等权限，扫码创建的应用目前没有申请；缺少时图片按未能读取处理。
- ADR-292 中“入站图片消息仍按现有文本入站模型处理”不再成立，其余决策不变。
