---
id: ADR-340
status: accepted
date: 2026-12-04
amends:
  - workspace/adr-215-sandboxed-worktree-isolation.md
  - workspace/adr-223-linux-worktree-sandbox.md
paths:
  - crates/domain/src/workspace/sandbox.rs
  - crates/domain/src/workspace/records.rs
  - crates/domain/src/workspace/protocol
  - crates/metadata/src/directory
  - crates/metadata/src/worktrees/service/worktrees.rs
  - crates/provider/native/src/sandbox.rs
  - crates/provider/native/src/sandbox
  - crates/provider/runtime/src/service/agent_manager/confinement.rs
  - crates/api/src/mcp
  - crates/api/src/capabilities.rs
  - packages/protocol/src/messages.ts
  - apps/mobile/src/screens/new-workspace
---

# ADR-340：只读 Workspace 隔离级别

- 关系：在 [ADR-215](adr-215-sandboxed-worktree-isolation.md) 的写入沙箱和
  [ADR-223](adr-223-linux-worktree-sandbox.md) 的 Linux 后端上增加第二个隔离级别；记录与描述符的
  编码、MCP `isolation` 取值、跨主机调用的拒绝范围和 Linux 挂载顺序以本 ADR 为准，其余不变。

- 后续修订：[ADR-1080](../daemon/adr-1080-per-agent-mcp-tokens.md) 让注入的凭据自带调用者，第 13 条的尽力而为只剩
  daemon token 一条路径。

## 背景

`sandboxed-worktree` 把 Agent 的写入限制在一个新建的 worktree 内。审查、排查和问答这类任务不需要
写入任何项目文件，也不需要 worktree：用户希望 Agent 直接读当前 checkout（包括未提交的改动），并且
由操作系统保证它改不了这台主机上的项目和用户文件。Provider 自带的只读模式只约束各自的工具，
原生进程及其子进程不受内核限制。

## 决策

### 建模

1. `WorkspaceSandbox` 增加 `read_only`。它只能用于已有目录（directory source），`worktree_writes`
   只能用于新建 worktree；两种错配都在 `metadata` 中以业务错误拒绝，不创建记录也不执行 Git。
   只读级别不新增 Workspace kind，`kind` 仍是 `local_checkout` 或 `directory`。
2. `WriteConfinement` 携带级别与 Workspace 根（优先 `worktreeRoot`，否则 `cwd`）。
   `WritePolicy::read_only(root)` 不开放任何项目位置，并把 `root` 列为受保护路径；之后加入、且严格位于
   `root` 之内的可写位置（Provider 状态目录、`TMPDIR`、`~/.claude.json*` 前缀）登记为重新开放，
   与 `root` 相等的位置保持只读。这样把 home 目录作为只读 Workspace 打开时 Provider 仍能保存会话，
   而位于共享临时目录或 Provider 状态目录内的项目不会因为外层放行而可写。
3. Provider 状态目录和临时目录仍可写，范围与 ADR-215 相同（包括其中受保护的配置条目）：没有它们
   Agent 无法保存会话、刷新凭据或运行 shell。“只读”指项目与用户文件，不是整个文件系统。

### 记录与线路编码

4. 已发布的 daemon 把记录中的 `sandbox`、已发布的客户端把描述符中的 `sandbox` 解析为只含
   `worktree_writes` 的封闭枚举；出现新取值时，前者整份 Registry 加载失败，后者整份 Workspace 列表
   解析失败。因此记录与描述符用 `domain::workspace::sandbox::split` 编码：`worktree_writes` 仍写在
   `sandbox`，`read_only` 写成独立的 `readOnly: true`，两者都缺省表示不受限；同时出现时取更严格的
   `read_only`。代价与 ADR-215 第 2 条相同：降级到旧 daemon 后只读 Workspace 的 Agent 不受限运行，
   旧客户端把它显示为普通本地 Workspace。
5. 创建请求方向不需要拆分：directory source 新增可选的 `sandbox: "read_only"`，worktree source 仍只
   接受 `worktree_writes`。旧 daemon 会忽略该字段并创建不受限的 Workspace，所以客户端只在主机声明
   `workspace-readonly-v1` 时提供“只读”选项并发送该字段；该 feature 的声明条件与
   `workspace-sandbox-v1` 相同。记住的选项在不支持的主机上降级为 `local`，Schedule 表单同样以
   `local` 作为初始值。
6. MCP `workspace_create` 接受 `isolation: "readonly"`：与 `local` 一样使用已有目录，不接受任何
   worktree 参数，并写入 `sandbox: "read_only"`。

### 按目录隐式选择 Workspace

7. 只读 Workspace 与同一目录上的普通 Workspace 共用 `cwd`。`workspace.open` 按目录复用或恢复最早的
   Workspace 时跳过只读 Workspace：没有指定 Workspace 的调用方要的是可写的本地 Workspace，
   只读 Workspace 只能按 id 进入。`sandboxed-worktree` 的目录是它独有的，不受影响。

### 后端

8. macOS：profile 在“保护”之后的重新开放块中同时输出重新开放的目录树（`subpath`）和前缀
   （`prefix`），再对其中的受保护条目输出拒绝规则。只读根因此覆盖 `/private/tmp`、
   `/private/var/folders` 和 `TMPDIR` 的放行。Seatbelt 按写入所指的路径匹配，不检查被重命名目录的
   后代：根位于可写位置内时，Agent 可以重命名根的某个祖先，在新路径下修改项目后再改回原名。所以
   保护块还以 `literal` 拒绝只读根的每一级祖先（`/` 除外）。`literal` 只匹配目录本身，在这些目录中
   新建条目不受影响。
9. Linux：重新开放的目录树在只读根之后重新绑定，会覆盖此前为受保护条目的祖先建立的挂载点，
   所以在重新开放之后对这些祖先再绑定一次，然后重新只读绑定受保护条目。前缀不需要挂载：
   每个前缀已经位于某个可写目录树内（ADR-223 的 Claude 配置目录迁移）。只读根位于 `/tmp` 等可写
   目录树内时，它的祖先由既有的挂载点规则固定，不能重命名。
10. 嵌套沙箱的处理、失败关闭、Provider 覆盖范围与 ADR-215 相同：Codex 固定 `danger-full-access`，
    Claude Code 关闭内置 Bash sandbox，未声明 `supports_write_confinement` 的 Provider 拒绝启动。

### MCP 调用者

11. 操作系统沙箱只约束 Agent 自己的进程树。daemon 的 MCP 工具可以在沙箱之外执行命令，或把工作交给
    另一个 Workspace 里不受限的 Agent，所以只读 Workspace 中的调用者（Agent，或以该 Workspace 为根的
    Bot 会话）只能使用：目录中标为只读的工具；只写 daemon 自有协作记录的 `notepad_write`、
    `ticket_report`、`bot_ticket_update`、`bot_memory_update`；放置在自身 Workspace 的 `agent_create`；
    以及目标 Agent 位于自身 Workspace 的 `agent_prompt`、`agent_cancel`、`agent_archive`、
    `agent_update`、`agent_mode_set`、`permission_respond`。其余工具（终端、脚本、Workspace 与
    Schedule 的创建和修改等）返回带指引的拒绝。浏览器工具作用于页面而不是主机文件，不在此限。
    `provider_get`、`provider_model_list`、`provider_usage_get` 虽是只读工具，但会在 `cwd` 指定的目录
    启动不受限的 Provider 进程并加载该目录的项目配置，Agent 可以先在临时目录写好配置再让 daemon 在
    沙箱外执行；因此只读调用者带 `cwd` 调用它们时被拒绝，不带时使用调用者自己的目录，那里它写不了。
    调用者 Agent 的 Workspace 已归档或不存在时，非只读工具同样拒绝，与跨主机调用的判断一致；Bot
    会话的根不一定是存活的 Workspace，此时不限制。
12. 跨主机调用的拒绝范围（ADR-215 的 `caller_not_allowed`）扩展到只读 Workspace 的调用者。
13. 与其他按调用者生效的规则一样，这是尽力而为：`X-Ait-Agent-Id` 不是权限边界，持有主机凭据的
    进程可以不带它调用。它防的是 Agent 在写入失败后顺手用 MCP 工具绕过，不防恶意进程。

## 已知缺口

- ADR-215 列出的缺口全部适用：`open`、`osascript` 和经 Mach lookup 访问的系统服务，共享的
  `/private/tmp`、`/private/var/folders`（Linux 为 `/tmp`、`/var/tmp`），Provider 状态目录中未受保护的
  可执行内容，以及不受限的辅助进程（模型与命令发现、用量查询、摘要生成）。
- macOS 上，Provider 状态目录内嵌套的受保护条目（如 OMP 的 `agent/config.yml`）仍可以通过重命名其
  父目录绕过，Linux 由挂载点阻止。这是 ADR-215 的既有缺口，本 ADR 只固定只读根的祖先：对受保护
  条目的祖先一律以 `literal` 拒绝会连带拒绝创建尚不存在的父目录，需要先像 Linux 一样预建目录。
- 沙箱化 worktree 的调用者仍可对自己可写的 worktree 使用 Provider 查询工具，属于上面“不受限的辅助
  进程”缺口。
- 只读只限制 Agent 进程。用户在客户端中的文件编辑、终端、脚本和 Git 操作不受限制。
- 同一目录上的普通 Workspace 不继承只读级别。
- Workspace 根为 `/` 时所有写入（包括设备文件）都被拒绝，Agent 无法运行；未做特殊处理。
- 没有向 Agent 注入“当前 Workspace 只读”的提示词，Agent 从写入失败和 MCP 拒绝文案得知。

## 后果与验证

只读级别随 Workspace 记录持久化，描述符以 `readOnly` 暴露；受支持 Provider 的交互进程读取不受限，
项目与用户文件的写入由内核拒绝。

验证覆盖：`split` 编码的往返、冲突与未知取值；记录和描述符在旧字段上的兼容；只读 policy 的保护与
重新开放规则；`metadata` 对两种错配和不支持平台的拒绝，以及按目录打开时跳过只读 Workspace；
profile 渲染；macOS 集成测试在生成的 profile 下运行 `/bin/sh`，断言项目内的创建、追加、删除、
`mkdir` 和 `.git` 写入、同级目录与 `$HOME` 写入失败，读取成功，真实仓库中 `git status`、`diff`、
`log` 可用而 `add`、`checkout -b`、`stash` 失败，位于系统临时目录内的项目保持只读且其祖先不能被
重命名，以及把 home 作为 Workspace 时状态目录可写而其受保护配置不可写；Linux 集成测试在真实
bubblewrap 下覆盖项目、同级目录与 home 的写入拒绝、状态与临时文件写入、`/tmp` 内的项目及其祖先的
重命名、home 作为 Workspace 时重新开放后的祖先挂载点；MCP 测试覆盖只读调用者被拒绝与放行的工具、
带 `cwd` 的 Provider 查询、Workspace 已归档的调用者、Bot 会话、不受影响的普通调用者和跨主机拒绝。
