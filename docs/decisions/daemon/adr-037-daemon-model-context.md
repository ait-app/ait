---
id: ADR-037
status: accepted
date: 2026-09-25
amends:
  - daemon/adr-033-daemon-terminal.md
  - daemon/adr-036-daemon-crate-dispatch.md
  - providers/adr-031-daemon-provider.md
  - workspace/adr-029-daemon-metadata.md
  - workspace/adr-030-daemon-filesystem.md
paths:
  - crates/model
  - crates/api
---

# ADR-037：公共 Context 与具体 crate 分发

> 后续修订：[ADR-038](adr-038-daemon-protocol-dependencies.md) 将 protocol 的直接
> workspace 依赖收敛为 model；下表已同步这一边界。
> [ADR-093](adr-093-consumable-request-context.md) 随后改为 `Option<Context>` 逐级处理请求，
> API 不再提前选择业务能力组。
> [ADR-1154](adr-1154-owned-context-resources.md) 让 Context 持有 `Arc<Runtime>` 与
> `Outbound` 句柄，不再借用，去掉生命周期参数。

- 授权：用户要求直接使用 Tokio 简化分发，随后明确要求把 Context 放入公共结构层，删除因
  Context 定义在 api 而引入的 Host trait。
- 范围：独立 server；修订 ADR-036 的 Host 边界及 ADR-029、ADR-030、ADR-031、ADR-033
  对能力 crate 的 Tokio 依赖限制。不改变 Message、Session、Run 领域语义。

## 公共结构与依赖方向

新增 `model`，只依赖 Serde、thiserror、Tokio 和 Tokio-util，不依赖任何 workspace
crate，也不依赖 HTTP/WebSocket 库。它拥有：

- `Request` 与具体 `Context`：请求 ID、method、params、Runtime、Outbound 和连接剩余订阅额度。
- `Runtime`：公共 ServerInfo、准入锁、任务追踪、取消、生命周期意图与既有并发预算。
- `Outbound`：有界消息/字节队列和 Text/Binary 数据帧；持有字节 permit 直到 socket 写完成。
- 公共响应信封、稳定错误码、版本/预算/ServerInfo 与订阅释放 DTO。

Context 不携带 API Shared，也不聚合所有业务服务与连接状态。每个能力 crate 以自己的具体
`dispatch::State` 持有服务，以自己的 connection 类型持有观察者、presence 或上传状态。
这些 State 共享同一个 `Arc<Runtime>`；分发接收具体 Context/State/connection，不使用 Host、
async-trait、boxed future、Any/TypeMap、动态 handler registry 或回调路由。

| Crate                | 允许的直接 workspace 依赖        |
| -------------------- | -------------------------------- |
| model、domain        | 无                               |
| metadata             | model                            |
| filesystem、terminal | model、metadata                  |
| provider             | model、domain、metadata          |
| protocol             | model                            |
| api                  | model、protocol 与四个能力 crate |
| daemon               | 当前独立 server crates           |

metadata/filesystem/provider/terminal 可以直接使用 Tokio。model 的 Runtime 属于运行时
基础结构，并非纯领域模型；domain 保持无 Tokio，protocol 不直接使用 Tokio。依赖守卫覆盖
普通、dev、build、optional 和 target-specific 依赖，并拒绝 model 对业务或 API 的反向边。

## 分发与所有权

API 完成协商、方向和 capability 检查后，先进入所属 crate 的 dispatcher，再由 crate 选择组
和具体业务执行。原 API 内的 Session/labels/daemon、checkout/file、Agent runtime/execution、
Terminal 连接逻辑迁入对应 crate。API 保留 HTTP/WS、认证、握手、物理连接循环与装配。
文件 HTTP 下载入口仍在 API，文件分块读取和二进制预览在 filesystem。

各 crate 直接在 Tokio 上执行。普通阻塞任务通过公共 Runtime 接纳，移入 blocking 池后继续
持有任务跟踪和 permit，即使响应 future 被丢弃也必须 drain。Agent 完成等待继续由 provider
接纳并追踪；Terminal 保留独立阻塞预算和后台 reconciliation。

需要跨能力收尾时返回明确的数据结果：metadata 请求释放某个订阅，API 依次释放四类连接
状态后回应；provider 完成 Agent 关闭后返回 Terminal IDs，API 调用 terminal 完成关闭并发送
合并响应。没有把宿主函数包装成 trait 或闭包传回能力 crate。provider 在执行 Agent 关闭前
仍检查 Terminal 能力是否安装。

daemon 状态与诊断同样通过明确的 `DaemonSnapshot` 收尾请求，由 API 调用 Provider 既有
可用性接口，再将类型化快照交给 metadata 生成结果；metadata 不引入 provider 依赖。

普通结果/错误发送由 Context/Outbound 统一处理；Workspace update、标签/checkout 订阅激活
和初始 status 继续在响应成功入队后发生。连接剩余额度在 API 按全部订阅种类计算，具体 crate
负责同目标订阅替换规则。通用 release 幂等地移除各类观察者。原错误、JSON 字段、方法和
能力安装规则保持兼容。

公共类型由 metadata/protocol 旧路径重导出，业务错误转换移到定义业务错误的 crate，避免
model 引用具体服务。API 将公共 Frame 转换成 axum WebSocket Message；model 不依赖 axum。

## 2026-09-26：后台 diff 轮询预算

Paseo 订阅回归暴露了多个 diff 观察者在固定周期内竞争单个短任务 permit 时，后一个观察者
可能持续错过更新的问题。Runtime 增加容量为 1 的 `checkout_poll_jobs`，供 filesystem 的
后台 diff 观察者公平等待；普通请求继续使用原有 `jobs`，Terminal 预算不变。
这增加一个有界后台阻塞任务执行通道，避免轮询队列占满前台请求的准入许可。

订阅释放或服务取消会撤销尚未取得 permit 的等待。已经开始的 blocking diff 保留 permit
和任务追踪直到执行结束；完成后检查取消令牌，已取消则丢弃快照。同一 Checkout 服务仍使用原有互斥锁，
资源隔离不承诺对该服务的前台操作完全无需等待。协议和 crate 依赖方向保持不变。
确定性的争用、取消、前台资源隔离及真实 Git 回归见
[Server Paseo 测试扩展](../../archive/reports/daemon/server-paseo-tests.md)。

## 2026-10-10：目录订阅读取预算

ADR-081 的变更驱动目录订阅原本等待共享的 `jobs` 许可（容量 1）。一次 Workspace 改名会
同时唤醒 metadata 和 provider 的目录订阅；只要某个订阅读取正持有许可，同时到达的普通
请求就在 `try_acquire` 准入时得到可重试的 `resource_exhausted`。客户端会退避重试，但
进程测试 `websocket_directory_streams_keep_sequences_ownership_and_reconnect_checkpoints`
不重试，约每五次失败一次。

Runtime 增加容量为 1 的 `directory_poll_jobs`。metadata 与 provider 的目录订阅读取通过
`Runtime::run_directory_read` 在该预算上排队，不再占用前台 `jobs`；同一服务的互斥锁继续
保证读取与前台操作有序。等待可被停机取消，已开始的读取保留任务追踪。普通请求的准入
语义、错误码与重试性保持不变。确定性回归测试覆盖读取占用预算时前台请求仍被接纳、
第二个读取排队而非失败，以及停机取消等待中的读取。

## 验证

迁移已有队列和公共 RPC 测试到 model；新增已开始的阻塞任务在响应取消后仍保留预算和追踪
的回归。原 WebSocket/进程测试验证订阅额度与释放、事件顺序、跨能力关闭、二进制传输和
shutdown drain。命令、覆盖率和限制见[实施报告](../../archive/reports/daemon/model-context.md)。
