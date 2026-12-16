---
id: ADR-1080
status: accepted
date: 2026-12-16
amends:
  - daemon/adr-148-daemon-mcp.md
  - providers/adr-202-agent-mcp-injection.md
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - daemon/adr-1001-mcp-caller-escalation-guard.md
  - workspace/adr-340-read-only-workspace-isolation.md
paths:
  - crates/api/src/mcp
  - crates/api/src/mcp.rs
  - crates/provider/runtime/src/service/agent_mcp
  - crates/provider/runtime/src/service/agent_mcp.rs
  - crates/provider/runtime/src/ports/mcp_scope.rs
  - bins/daemon/src/host.rs
---

# ADR-1080：注入的 Agent MCP 使用每个会话一个的 Agent 令牌，调用者由令牌决定

- 关系：修订 [ADR-202](../providers/adr-202-agent-mcp-injection.md)（进程级的 MCP 专用令牌改为每个会话一个的 Agent 令牌，
  “身份继续使用 `X-Ait-Agent-Id`”改为身份来自令牌）；修订 [ADR-148](adr-148-daemon-mcp.md)（MCP 路由多一种凭据，
  `X-Ait-Agent-Id` 只在 daemon token 下是可任意填写的上下文）；修订
  [ADR-215](../bot/adr-215-bot-permissions-and-scoped-mcp.md)（“用户启动的 Agent 使用共享令牌”不再成立，已接受风险本身不变）；
  修订 [ADR-1001](adr-1001-mcp-caller-escalation-guard.md) 第 1、11 条与
  [ADR-340](../workspace/adr-340-read-only-workspace-isolation.md) 第 13 条（按调用者生效的规则对注入的凭据确定生效）。
- 来源：Paseo #12599 把 `/mcp/agents` 从 daemon 级共享令牌加 `callerAgentId` 查询参数改为每个 Agent 一个的内存能力令牌。
- 行为现状见 [MCP 规格](../../architecture/mcp.md#调用方)与 [MCP 手册](../../operations/mcp.md#provider-自动注入)。

## 背景

ADR-202 让 daemon 每次启动生成一个 MCP 专用令牌，注入到所有普通 Agent 的会话，并附一个 `X-Ait-Agent-Id` 请求头。
MCP 路由把这个令牌等同于 daemon token：调用者是 Host，请求头只是它自己填写的上下文。于是：

- 任何一个 Agent 的会话配置、临时 MCP 配置文件或进程环境泄漏，等于泄漏了这台 Host 上所有 Agent 的凭据，
  有效期到 daemon 重启为止。
- 持有令牌的 Agent 可以把请求头改成别的 Agent，以对方的 Workspace、父子关系和署名调用。
- 它也可以不带请求头，成为“没有调用者 Agent 的 Host 级调用”。ADR-1001 的不自我提权、ADR-340 的只读 Workspace
  限制和跨主机调用的沙箱限制都只对有调用者的调用生效，所以这些规则只能声明为尽力而为。

作用域凭据（ADR-215）已经是每个 Agent 一个、由凭据决定身份；缺的是普通 Agent 的那一半。

## 决策

### 签发与寿命

1. 运行时在为普通 Agent（没有 Bot 归属，也不带 Bot 作用域标签）打开一个要注入的会话时签发一个 Agent 令牌，
   它只指向这个 Agent。不注入的会话不签发：策略关闭、用户自己配置了 `ait` 项、只读历史、adapter 不支持。
2. 令牌是 `ait-agent-` 前缀加 64 个十六进制字符（两个 v4 UUID），只在 daemon 内存中以 SHA-256 摘要索引，
   不进入 Agent 记录、原生持久句柄或日志。前缀使它与同为 64 个十六进制字符的作用域凭据可以区分。
3. 令牌归会话的绑定所有，绑定释放即作废，没有单独的撤销调用：会话关闭、归档、打开失败、被重新打开的会话取代、
   daemon 退出都走同一条路径。这与作用域凭据“新签发使旧的失效”不同，是有意的：同一个 Agent 的几个令牌互不取代，
   一次失败或被替换的打开不会让仍在运行的会话失去凭据，也就不需要按 Agent 撤销时的先后顺序约定。
4. 登记表归 provider 运行时（`provider::service::agent_mcp::tokens`），daemon 的组合根把同一个登记表交给运行时和 API；
   API 只解析，不签发。它不进 Bot 的 `Scopes`：令牌与 Bot 无关，没有安装 Bot 服务的 daemon 同样需要它。
   `McpScopes` 端口的回答相应从 `Shared` 改名为 `Unscoped`。

### 认证与身份

5. MCP 路由依次尝试 daemon token、Agent 令牌、作用域凭据。Agent 令牌解析为新的 `Principal::Agent`：
   工具目录与 Host 级相同（包括 `host_list` 与 `hostId` 路由），调用者 Agent 固定为令牌所属的 Agent。
6. `X-Ait-Agent-Id` 存在时必须与令牌一致，否则 `-32602 "Caller does not match credential"`，与作用域凭据相同；
   省略时仍以令牌所属的 Agent 为调用者。按调用者生效的规则因此对注入的凭据确定生效，不能靠改写或省略请求头绕开。
7. 注入的配置仍然带 `X-Ait-Agent-Id`。它不再承担身份，保留是为了不改各 adapter 的交付形状和已有的诊断；
   是否去掉留给以后，去掉不需要再改路由。
8. 带 Bot 作用域标签的 Agent 不会得到 Agent 令牌；路由仍对这种情况拒绝（“Bot-scoped agents must use their own
   credential”），与 daemon token 指向它时相同。
9. 进程级的共享令牌直接删除，没有兼容期：它只存在于内存，升级必然重启 daemon，所有会话在重新打开时得到新令牌。
   `Api::with_agent_mcp_token` 改为 `Api::with_agent_tokens`。

## 没有改变的事

- **工具范围没有收窄。** 普通 Agent 仍然拿到 Host 的全部工具：可以提示、取消、归档别的 Agent，可以在别的 Workspace
  创建 Agent。本 ADR 只保证“它是谁”不可伪造，不决定“它能动谁”；谱系与 Workspace 之外的隔离仍是 ADR-1001 的未决事项，
  需要产品决策。Paseo 在同一次改动里把工具策略也绑到令牌上，Ait 对应的收窄只存在于作用域凭据。
- **daemon token 下请求头仍是声明。** 用户的脚本、CLI 和外部客户端照旧用 daemon token，可以填任意调用者或不填。
- **daemon token 仍在 Agent 可达范围内。** 能运行命令的 Agent 读得到 `local-api.token`，读到后就是 Host 级调用者
  （ADR-215 的已接受风险，[未完成计划](../../plans/README.md)中的“daemon 凭据隔离”）。所以这些规则仍不是沙箱；
  变化在于绕过它们不再只需改一个请求头，而要先运行命令，运行命令受该 Agent 模式的审批约束。
- **令牌仍可能被同用户的进程读到。** Claude、Pi 与 DSH 原生 Host 经属主专用（0600）临时文件交付。泄漏的令牌只代表
  那一个 Agent，并在其会话结束时失效。

## 后果

- 一个 Agent 的凭据泄漏不再波及其他 Agent，也不再在会话结束后继续有效。
- 记事本署名、父子标签、等待者登记等由调用者派生的记录，在 Agent 令牌下是可信的；daemon token 下仍只是说明。
- 测试不能再用一个预先知道的令牌断言注入结果：共享的注入检查（`provider::testing::agent_mcp`）改为用登记表解析
  收到的令牌，并断言会话关闭后它失效。
- 没有存储或协议变更，回退本变更即恢复共享令牌。
