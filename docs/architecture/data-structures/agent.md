# Agent

Agent 是一份带版本的执行配置预设：用哪种驱动、哪个模型、引用哪条凭据。它只描述“用什么来跑”，
不代表任何正在运行的东西，也不保证对应的执行适配器已经安装。正在运行的实例是 [Session](session.md)。

> 源码和线路协议中，`Agent` 这个词大多数时候指的是本目录所说的 Session。本页说的 Agent 只对应
> `domain::agent`、`AgentId` 和不带 `.request` 后缀的 `agent.*` 方法，见[命名约定](README.md#命名约定)。

## 标识

- `agent_id`：UUID，由 [`AgentId`](../../../crates/domain/src/lib.rs) 表示，创建时由服务端分配，拒绝全零值。
- `revision`：从 1 开始的正整数。一个 Agent 的每次编辑都追加一条新修订，旧修订不改写也不删除。
- 引用一份确定的配置需要 `(agent_id, revision)` 两者；只给 `agent_id` 读到的是当前头部修订。

## 层次

| 层       | 类型                                             | 位置                                                                                  |
| -------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 领域值   | `AgentConfig`、`AgentSnapshot`、`AgentTarget`    | [`domain::agent`](../../../crates/domain/src/agent.rs)                                |
| 目录端口 | `AgentCatalog`                                   | [`provider::ports::agent`](../../../crates/provider/runtime/src/ports/agent.rs)       |
| 应用服务 | `Agents`                                         | [`provider::service::agents`](../../../crates/provider/runtime/src/service/agents.rs) |
| 存储     | `SqliteCatalog`                                  | [`provider::storage`](../../../crates/provider/runtime/src/storage/agents.rs)         |
| 线路 DTO | `Agent`、`Config`、`Receipt`、`DefaultSelection` | [`provider::protocol::agent`](../../../crates/provider/runtime/src/protocol/agent.rs) |

线路上的 `Agent` 就是 `AgentSnapshot` 的字符串化版本：领域层用 `AgentId`、`Revision`、`Driver`、
`CredentialRef` 这些构造时即校验的类型，线路层用字符串和整数，并拒绝未知字段。
这组结构的字段名在线路上是 snake_case，与 Session 一侧的 camelCase 不同。

## 关键字段

配置 `AgentConfig`，每次编辑都是整份替换，没有局部更新：

- `name`：显示名，1 到 255 字节，不能全是空白或含控制字符。
- `driver`：配置的格式种类，目前只有 `codex`。它说明配置按哪种格式解释，不是“该驱动可执行”的断言。
- `model`：显式的模型标识，只做结构校验（长度与字符集），不向 Provider 查询是否存在，也不会被默认值悄悄替换。
- `credential_ref`：可选，形如 `env:AIT_SERVER_CREDENTIAL_<NAME>` 的环境变量引用。
- `enabled`：是否可以被选用。

修订 `AgentSnapshot` 在配置之外只多三项：`id`、`revision`、`recorded_at`（Unix 毫秒）。

## 不变量

- **不存密钥。** 配置里只能出现凭据的引用，线路 DTO 拒绝未知字段，所以无法夹带原始凭据字段。
  引用在将来的执行边界才解析，目录读取从不解析。
- **修订不可变。** `agent_revisions` 表上的触发器拒绝更新和删除；`agents` 表只保存每个 Agent 的头部修订号。
- **编辑带前置条件。** `AgentTarget` 只有两种形态：`Create`，或携带调用方观察到的修订号的 `Update`。
  头部已经前进时编辑被拒绝，因此不存在“后写覆盖”。
- **写入带回执。** 每次配置或默认项变更都携带调用方提供的幂等键，并与结果在同一事务中写入回执表。
  相同键加相同内容重放时返回最初的回执（即使之后又有别的编辑），相同键加不同内容则冲突。
- **默认项是显式的。** 全局默认 Agent 是单独的一行，初始为空、版本为 0，不会隐式回退到“第一个 Agent”。
  更改默认项按版本号做比较并交换；被选为默认的 Agent 不能被禁用。

## 存储

Agent 目录存在数据目录下的 `catalog.sqlite3`，由 daemon 打开并在使用期间持有数据目录的实例租约。
表结构定义在 [`storage/agents.rs`](../../../crates/provider/runtime/src/storage/agents.rs)：
`agents`（头部指针）、`agent_revisions`（不可变修订）、`agent_default`（单行默认项）和两张回执表。

## 与 Session 的关系

目前两者在数据上没有连接：

- 创建 Session 的请求携带的是 Provider 名称和一份会话配置，Session 记录里没有 `agent_id` 或修订号字段。
- 随仓库发布的客户端不调用 `agent.configure`、`agent.get`、`agent.list` 和 `agent.default.*`；
  这组方法已由 daemon 安装并对外声明，仓库内的调用方只有测试。

另外不要把 Agent 与 **Provider 模型预设**混淆。后者是某个 Provider 之下的一组模型角色与思考等级的组合，
由 Session 记录中的 `modelPreset` 引用，规则见 [Provider 规格](../provider.md#模型预设)。
