---
id: ADR-1001
status: accepted
date: 2026-12-09
amends:
  - daemon/adr-148-daemon-mcp.md
  - bot/adr-215-bot-permissions-and-scoped-mcp.md
  - daemon/adr-338-agent-wait-notifications.md
paths:
  - crates/api/src/mcp
  - crates/api/src/mcp.rs
---

# ADR-1001：MCP 调用者 Agent 不能自行提权，`ait.`／`paseo.` 标签对全部调用者保留

- 关系：修订 [ADR-148](adr-148-daemon-mcp.md)（主机凭据的 Agent 工具增加按调用者 Agent 生效的三条规则）；
  修订 [ADR-215](../bot/adr-215-bot-permissions-and-scoped-mcp.md) 第 3 节的保留标签范围（作用域调用者另外不能写 `paseo.` 前缀）；
  修订 [ADR-338](adr-338-agent-wait-notifications.md) 中“主机凭据调用者仍可传旧写法”一条（现在拒绝，客户端 RPC 不变）。
  `X-Ait-Agent-Id` 不是权限边界这一点（ADR-215 的已接受风险、
  [ADR-340](../workspace/adr-340-read-only-workspace-isolation.md) 第 13 条）不变。
- 后续修订：[ADR-1080](adr-1080-per-agent-mcp-tokens.md) 让注入的凭据自带调用者：第 1 条的“主机凭据调用”包括 Agent 令牌，
  第 11 条的尽力而为只剩 daemon token 一条路径。
- 来源：Paseo 0.20.0（#11862）在 Agent MCP 工具上执行调用方谱系、模式上限与保留标签规则，
  0.20.2（#12446）把模式上限收窄为只防自我提权。
- 行为现状见 [MCP 规格](../../architecture/mcp.md#不变量)与 [MCP 手册](../../operations/mcp.md#调用者-agent-的权限上限)。

## 背景

模式上限此前只存在于作用域凭据（ADR-215）。普通 Agent 拿到的是共享的主机级令牌，于是：

- 处于需要审批的模式的 Agent 可以用 `agent_mode_set` 或 `agent_update` 把自己改成无人值守模式，
  或者先创建子 Agent 再把它改高；MiniMax、OpenCode 与 DeepSeek Harness 的权限不在模式里而在 feature
  里，同样可以经 `agent_update.settings.features` 改动。
- 它可以用 `permission_respond` 答复自己会话里正在等待用户的权限请求。
- 主机凭据调用者只被拒绝 `ait.bot.`、`ait.parent.`、`ait.agent.` 与 `ait.schedule-` 四个前缀，而 ADR-338
  保留了对旧写法的接受：传 `paseo.parent-agent-id` 会被运行时改写成 `ait.agent.parent-id`，等于可以伪造
  父子关系。下面的谱系判断依赖这个标签，所以它必须先封住。

## 决策

### 适用范围

1. 规则 2、3 只对**指明了调用者 Agent 的主机凭据调用**生效，即带 `X-Ait-Agent-Id` 的调用；daemon 注入的
   `ait` 配置总是带着它。不带该请求头的调用（用户自己的脚本与客户端）、对端主机的调用都没有调用者 Agent，
   不受影响。作用域凭据不在此列：它的模式是授权里每个 Provider 的单一模式，也拿不到 `permission_respond`。
2. 目标 Agent 先解析一次，后续 RPC 使用解析出的规范 id，前缀或标题不会在判断之后再解析成另一个 Agent。

### 模式上限

3. 目标是调用者自己或它的后代时才判断。后代沿快照的 `parentAgentId` 向上查找（观测子 Agent 取经过校验的
   观测关系，受管子 Agent 取 `ait.agent.parent-id`），至多 32 层；查不到头的链只可能是环，按调用者的后代处理。
4. 调用者当前模式被它的 Provider 声明为无人值守（模式目录中的 `isUnattended`）时不设上限。
5. 其余调用者只能给目标一个**可以证明不构成提升**的模式：目标当前的模式；调用者自己的模式（同一 Provider）；
   或按 Provider 自己声明的层级（`planning` < `safe` < `moderate` < `dangerous`，无人值守最高）不高于目标当前
   模式的模式，同一 Provider 时也可以是不高于调用者模式的模式。
6. 层级只在声明了无人值守模式的目录中采信。MiniMax 与 OpenCode 的 adapter 照搬原生模式名，除 `plan` 外
   一律标为 `moderate`，权限另由 feature 决定；DeepSeek Harness 的模式是没有层级的预设，Pi 没有模式。
   这些目录里的模式无法比较，只接受“不变”和“与调用者相同”。跨 Provider 不比较层级：
   层级是每个 adapter 各自的声明，不是统一刻度。调用者没有保存模式时按原生默认运行，同样不能为任何提升作保。
7. 无法比较即拒绝，并以 `warn` 记录调用者、目标、双方 Provider 与模式、请求的模式，供排查误拒。
8. 这类调用者对自己和后代只能设置 `fast_mode` 这一个 feature，与作用域调用者的规则相同：其余 feature 可能
   携带权限，而 feature 的含义对入口不透明。

### 自批

9. `permission_respond` 的目标会话是调用者自己时拒绝：`agentId` 解析到调用者，或 `requestingAgentId` 是调用者
   （它作为原生子执行发起、经所有者 writer 答复的请求）。拒绝的是任何答复而不只是批准：答复载荷是各 Provider
   的原生形状，入口无法可靠区分批准与拒绝。答复其他 Agent 的请求照旧。

### 保留标签

10. `agent_create` 与 `agent_update` 的标签键以 `ait.` 或 `paseo.` 开头时，对主机凭据、作用域凭据与对端主机
    一律拒绝，三类调用者共用一个判断。两个前缀整体保留后不再需要先按运行时的改写结果判断。错误形状沿用
    各自原有的：主机凭据得到 `-32602`，作用域调用者与对端得到 `Forbidden` 结果。客户端 RPC 不变，仍可带
    父标签创建 Agent，旧写法仍被改写；`paseo.open-agent-tab.*` 由客户端经 RPC 写入，不经 MCP。

### 这是尽力而为

11. 与只读 Workspace 的调用者规则一样，这些规则认的是请求头指明的 Agent，而持有主机凭据的进程可以不带它，
    或指向别的 Agent。它们挡住的是模型直接用注入的工具给自己放行：处于需要审批的模式时，Agent 只能经注入的
    工具到达这个接口，请求头由 daemon 写入，模型改不了；绕过它需要先运行命令，而运行命令受该模式的审批约束。

## 未决定的事项

以下都需要产品决策，本 ADR 不改变现状：

- **创建不设上限。** 主机凭据的 `agent_create`、`schedule_create` 与 `schedule_update` 仍可指定任意模式，
  所以需要审批的 Agent 仍能创建一个无人值守的子 Agent。Paseo 0.20.0 曾在创建上执行跨 Provider 上限，
  0.20.2 因为误拦受控模式下的跨 Provider 创建而放宽；作用域凭据按 Provider＋模式白名单的同类误拦也未处理。
- **谱系之外不判断。** 祖先、兄弟、无关 Agent 与其他 Workspace 的 Agent 不在规则之内：子 Agent 可以改父 Agent
  的模式，也可以答复父 Agent 的请求（Paseo 只允许答复后代的请求）。这属于跨 Workspace 与跨谱系的隔离策略。
- **没有层级声明的 Provider。** MiniMax、OpenCode、DeepSeek Harness 与 Pi 的调用者无法被认定为无人值守，
  因而不能经 MCP 提升后代；要放开需要各 adapter 声明 `isUnattended` 与层级。

## 后果

- 需要审批的父 Agent 不能再经 MCP 把子 Agent 调成无人值守，需要时由用户在客户端修改；无人值守的父 Agent 不受影响。
- 主机凭据调用者写自定义的 `ait.*` 标签或旧的 `paseo.*` 写法会得到 `-32602`，需要改用其他键名；
  `ait.bot.` 与 `ait.parent.` 的拒绝从 `Forbidden` 结果变为同一个 `-32602`。
- 新增 Provider 或模式时，没有 `isUnattended` 与层级声明的模式对这条规则是不可比较的。
- 没有存储或协议变更，回退本变更即恢复原行为。
