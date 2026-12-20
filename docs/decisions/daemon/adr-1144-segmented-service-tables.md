---
id: ADR-1144
status: accepted
date: 2026-12-20
amends:
  - daemon/adr-1135-segmented-method-routing.md
paths:
  - crates/api
  - crates/bot
  - crates/metadata
  - crates/model
  - crates/provider/runtime
---

# ADR-1144：bot、provider、metadata 内部执行表按方法分段匹配

- 后续修订：[ADR-1162](adr-1162-segmented-events-and-closed-operations.md) 把 terminal、schedule、voice 与 provider 剩余的整名匹配改为分段或封闭枚举，并让客户端事件按命名空间路由。
- 背景：ADR-1135 让请求按方法名分段逐级路由到组件，但 bot 的执行表、provider 的
  `Operation::parse` 与 Agent 目录表、metadata 各 rpc `execute` 仍通过 `as_str()` 整串匹配。
  用户要求把这些组件内部的分发也改为逐段匹配。
- 范围：只改组件内部的匹配方式与函数签名；方法名、消息方向、能力协商、worker 归属、错误码不变。

## 决策

- metadata：每个 rpc `execute`（daemon 的 `lifecycle`／`execute`／`snapshot`、directory、
  GitHub projects、workspace state、automation、notepad、labels、worktrees、recovery、editor）
  接收未消费的 `&Method`，从根段开始逐段匹配。业务执行表从根段匹配，因此 dispatch 不再为
  automation 和 labels 预先消费 `workspace`。`Completion::DaemonSnapshot` 携带 `Method`。
  automation 订阅快照直接调用 `rpc::status`，不再构造方法名。
- bot：`Bots::execute` 接收 `impl Into<Method>`（完整名称），按 `bot.<资源>` 匹配；
  `bot.channel.<平台>.*` 的接入流程归独立的 channel 表，其余请求把 `Method` 本身交给状态 worker
  （`Operation::Rpc(Method, Value)`）。`State::execute` 按资源分成 Bot、channel、conversation、
  webhook、记录几张表；`bot.turn.cancel` 并入 worker 表，冻结后仍可执行，`apply` 中的整串特例删除。
- provider：`Operation::parse` 按根段选择 `agent`、`provider` 或仅限主机的 `internal` 表，
  再匹配后续段；Agent 目录表同样从 `agent` 段开始匹配。主机内部命令仍以字符串传入，
  用新增的 `model::methods::routable` 去掉 `.request` 后缀（不分配内存）再分段。
  `Operation::as_str` 仍是规范名称的唯一来源。

## 后果与验证

组件内部不再有整串方法名匹配表，新增方法只需在对应段下加一个分支。没有 `.request` 后缀的
名称与带后缀的名称匹配同一分支，与 `Method` 的约定一致；客户端名称在入口校验时已限定为注册名称。

测试覆盖：`routable` 只去掉 `.request`；provider 每个已声明方法都能解析且 `as_str` 回到原名，
多出或缺少的段返回 `method_not_found`；bot 状态表对多出段、错误根段返回 `method_not_found`；
bot、metadata、provider 现有单元测试与 API 连接路由测试通过。
