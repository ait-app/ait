---
id: ADR-982
status: accepted
date: 2026-12-08
supersedes: []
amends:
  - daemon/adr-208-workspace-share-guests.md
paths:
  - crates/api/src/sender.rs
  - crates/api/src/connection.rs
  - crates/provider/runtime/src/storage/timeline/senders.rs
  - crates/provider/runtime/src/storage/timeline.rs
  - crates/model/src/hub.rs
  - crates/relay/src/hub/wire.rs
  - bins/daemon/src/host/hub/events.rs
  - packages/protocol/src/agent-types.ts
---

# ADR-982：输入的发送人由连接决定，存在源行之外

## 背景

整台 Host 的访客可以给任意 Agent 发消息，所有者也可以给访客创建的 Agent 发消息，所以一条时间线里可以有不止一个人的输入。
时间线上的 `user_message` 没有说明是谁发的；账号事件流里的 attention 和权限请求同样不知道是谁的输入引起的。

访客的身份只在准入时出现：中心在访客会话的 `open.visitor` 里断言账号、用户名、显示名和群组，daemon 准入后只留下
`share_id` 和 `user_id`。请求进入 Provider runtime 时只剩方法名和参数。所有者的连接没有任何身份，daemon 也不知道
自己属于哪个账号。

`user_message` 的源行由 Provider 产出，校验原生历史时逐字段比较，行上多出的字段会让每次校验都换代。

## 决策

- **连接决定发送人。** API 连接层在带输入的请求（`agent.message.send.request`、`agent.create.request`、
  `workspace.create.request` 的 `agent`）上写入 `sender`，并删除请求里原有的同名参数。所有者连接写
  `{kind:"owner"}`，访客连接写 `{kind:"guest", userId, username?, displayName?, groupId?, groupName?, shareId}`，
  取自准入时的 `Visitor`，群组名称取自本机保存的所有者群组；中心的自动化会话不写。`sender` 只用于展示，授权不读它。
  内部调用方（定时任务、Bot、MCP、peer）不经连接层，不带 `sender`；MCP 工具的输入 schema 是封闭的，Agent 不能自行传入。
- **发送人存在 `input_senders`，不进源行。** Timeline 库升到 9 版，新增这张表，键为 Agent 与输入的回执键
  （客户端消息标识；没有时由调用方另取一个键，不写进提示词，因为纯文本 Provider 拒绝带消息标识的输入）。
  一条输入的发送人以首次登记为准，随 Agent 删除。
- **只在展示副本上合并。** 生成展示投影和实时事件时把 `sender` 合并进 `user_message`，与 `origin` 的做法一致。
  源行按客户端消息标识找输入；行没有带回标识时，取所在轮里按接纳顺序排下一个未对上的输入，为此输入被接纳时登记轮次；
  对上之后记下行的原生消息标识或 key，供原生历史重建后找回。
- **“是不是自己”由客户端判断。** 同一条消息对不同读者答案不同，实时事件是一份发给所有订阅者的。所有者连接上
  `owner` 是自己；访客连接上 `userId` 等于本账号的 `guest` 是自己。按账号判断，不按设备。
  本账号的标识取自 Hub `welcome.user_id`，不是访问令牌的 `sub`（后者形如 `oidc:<id>`）；
  中心没有给出时，访客分不出自己的消息，会在上面看到自己的名字。
- **事件的触发人。** `model::hub::TurnSenders` 端口给出每个 Agent 最近接纳的输入的发送人，由 Timeline 在内存中实现。
  Hub 发布器在事件入队时读取它，为 `agent_attention_required` 和 `agent_permission_request` 的发布带上
  `userId`、`groupId`。所有者用中心在 `welcome.user_id` 里给出的账号；只有给出它的中心才接受这两个参数。
  中心自行确认声明后才标注，Host 不发送名称。

## 后果

- 降级到旧版 daemon 后，9 版的 Timeline 库会被拒绝打开。
- 升级前的输入、导入的原生会话、不经连接层的输入没有发送人；客户端按没有标注显示。
- daemon 重启后到下一条输入之前，事件不带触发人。
- 旧客户端忽略 `sender`，不需要能力协商。客户端对未知的 `kind` 和畸形的 `sender` 按没有标注处理，不拒绝整页。
- 访客看到的署名与消息正文一样来自这台 Host 的 daemon，中心看不到时间线，无法为它背书。
- ADR-208 的访客会话在准入后多保留一份只用于署名的发送人。
