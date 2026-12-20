---
id: ADR-1143
status: accepted
date: 2026-12-20
amends:
  - workspace/adr-215-sandboxed-worktree-isolation.md
  - workspace/adr-223-linux-worktree-sandbox.md
paths:
  - crates/domain/src/workspace/sandbox.rs
  - crates/provider/native/src/sandbox.rs
  - crates/provider/native/src/sandbox/seatbelt.rs
  - crates/provider/native/src/sandbox/linux.rs
  - crates/provider/runtime/src/service/agent_manager.rs
  - crates/provider/runtime/src/service/agent_manager/confinement.rs
  - bins/daemon/src/host.rs
---

# ADR-1143：沙箱化 Agent 不可读取 daemon 数据目录

## 背景

ADR-215 和 ADR-223 的沙箱只限制写入：macOS profile 以 `(allow default)` 开头，只拒绝 `file-write*`；
Linux 保留整个宿主根目录的只读视图。两者都不限制读取。沙箱内 Agent 因此能读取 daemon 数据目录里的
`local-api.token`、Bot 与 Hub 凭据以及 Timeline 数据库，并可用主机级令牌创建不在沙箱中的 Agent，
越过写入边界。ADR-956 只在文件工具适配器内拒绝这些路径，不约束原生 Agent 及其子进程。

## 决策

1. `WriteConfinement` 可选携带 daemon 数据目录；daemon 组装 `AgentManager` 时通过
   `with_data_directory` 注入，分叉出的管理器继承同一路径。仅沙箱化 Workspace 的启动使用它，
   未沙箱化 Workspace 和其他不设 confinement 的启动不受影响。
2. 平台策略解析数据目录的真实路径后把它记入 `WritePolicy::hidden`，并保留用户内容子树：
   `worktrees`、`uploads`、`agents/provider-images`、`notepads`，这些路径及其内部始终可读；
   位于隐藏树内的可写目录树（例如用户把 Provider 状态放在数据目录中）和显式揭示的文件同样可读。
   新增需要沙箱内 Agent 读取的数据目录内容时必须扩展这份例外列表。
3. macOS 在现有写入规则之后追加 `(deny file-read* (subpath <hidden>))`，再对可读子树追加
   `(allow file-read* (subpath ...))`、对可读文件追加 `(literal ...)`。Seatbelt 以最后匹配的规则为准，
   因此隐藏目录被拒绝而例外仍可访问；写入规则不变。
4. Linux 在最后为隐藏区域生成互不重叠的掩码：可读条目的祖先保持可见，位于可读子树或文件之内的条目跳过，
   其余目录以 `--tmpfs` 覆盖、文件以 `--ro-bind /dev/null` 覆盖。掩码路径若是符号链接则拒绝启动，
   避免把掩码落到链接目标上。
5. 本次只处理沙箱内原生进程的读取边界，不改变 daemon 的 IPC 或令牌分发方式。

## 后果

- 沙箱化 Workspace 的 Agent 无法读取 `local-api.token`、Bot 与 Hub 凭据和 Timeline 数据库；
  仍能读取工作区、上传文件、Provider 图片和记事本。
- 数据目录新增用户内容类型时若忘记加入例外列表，沙箱内 Agent 将无法读取它；这是有意的失败方向。
- Linux 上数据目录的隐藏区域出现符号链接时，沙箱启动会失败而不是跟随链接。
- 已运行的 Agent 需要重启并由新 daemon 启动后才带读取限制。
