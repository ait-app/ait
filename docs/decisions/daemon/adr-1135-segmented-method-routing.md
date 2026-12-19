---
id: ADR-1135
status: accepted
date: 2026-12-19
amends:
  - daemon/adr-093-consumable-request-context.md
paths:
  - crates/api
  - crates/bot
  - crates/browser
  - crates/filesystem
  - crates/metadata
  - crates/model
  - crates/provider/runtime
  - crates/relay
  - crates/schedule
  - crates/terminal
  - crates/voice
---

# ADR-1135：按方法名分段逐级路由请求

- 背景：ADR-093 让每个入口依次尝试 `&mut Option<Context>`，各入口再用完整方法名列表或
  `METHODS` 成员判断是否处理。同一归属因此在声明、入口判断和执行分支里各写一遍，
  未匹配的请求最坏要经过全部入口。用户要求先取出 `context.request.method`，分段后按前缀
  逐级分配，不在底层整串匹配，并推广到整个系统的 dispatch。
- 范围：修订 ADR-093 的分发方式；方法名、消息方向、capability 协商、校验顺序、worker 归属
  和跨能力收尾不变。

## 决策

`model::methods::namespace` 去掉 `.request` 后缀并切出第一段，`model::methods::split` 再切下一段。
API 校验通过后只按命名空间（必要时加第二段）选出唯一所属组件：工作区带 Agent 创建、
工作区／Project／worktree 归档、share 与 rules、publication（安装发布控制时也接管
`relay.stop`）、relay、schedule、bot、browser、voice、filesystem（`checkout`、`directory`、
`file`、`forge`、`fs`、`github`）、provider（`agent`、`provider`）、terminal，其余基础连接、
daemon、server、session、project、workspace 等命名空间归 metadata。没有所属组件的命名空间
返回 `not_implemented`。

各 crate 的 `dispatch` 和 API 的组合入口改为接收已路由的 `Context`，返回投递错误
`QueueError`。crate 内同样按后续段选择分支，分支再按剩余段选择处理函数；filesystem 的
checkout、forge、files 执行函数也改为分段匹配。所属命名空间下的未知方法按原请求 ID 回复
`method_not_found`，由于校验已拒绝未注册名称，正常请求不会到达这里。

删除 `DispatchError`、`Context::assert_unhandled` 和各入口重复的完整方法名列表；
`METHODS` 只用于能力发现、协议校验和 worker 选择，不再决定执行分支。

## 后果与验证

新增方法只需在所属组件声明并在对应分段下加一个分支；新增命名空间还需在 API 路由中登记。
路由不分配内存，只做常数次切分。尚未改写的组件内部执行表（如 bot、provider、metadata 各
service 的方法匹配）仍按完整名称匹配，可在后续改动中按同一方式分段。

测试覆盖：每个已声明请求都路由到声明它的组件并且不落到 `method_not_found`；未知命名空间
没有所属组件并只回复一次 `not_implemented`；`relay.stop` 随发布控制切换归属；工作区组合请求
先于 metadata；投递失败立即传播；分段工具的边界情况。daemon 进程测试继续验证完整 WebSocket 路径。
