---
id: ADR-1278
status: accepted
date: 2026-12-30
amends:
  - workspace/adr-1269-layerfs-worktrees.md
  - providers/adr-1092-turn-changes.md
paths:
  - crates/model/src/workspace/git.rs
  - crates/model/src/workspace/worktrees.rs
  - crates/filesystem/src/git/local/turn_changes.rs
  - crates/filesystem/src/git/local/worktrees
  - crates/metadata/src/worktrees
  - crates/provider/runtime/src/service/agent_manager
  - crates/provider/runtime/src/service/agent_execution
  - crates/api/src/connection
  - packages/protocol/src/workspace-turn.ts
  - apps/mobile/src/agent-stream/turn-changes
---

# ADR-1278：LayerFS 工作树按轮次保存检查点，可回滚和分叉

## 背景

[ADR-1092](../providers/adr-1092-turn-changes.md) 在 Git 工作树根目录比较轮次前后的文件，只留下补丁，不能回到某一轮的文件。
LayerFS 工作树每 2 分钟才保存一次（[ADR-1269](adr-1269-layerfs-worktrees.md)），进程意外结束会丢掉最近一轮，
等待审批时已写出的文件也不受保护。LayerFS 的检查点保存整个目录，耗时几十毫秒，足以在每一轮的两端各做一次；
但回滚要先卸载再重新挂载，目录里不能有正在运行的程序，而原生 Agent 会话空闲时仍以它为工作目录。

## 决策

1. 工作树观察接口的终值除文件清单外可带检查点 `{ backend, commit }`，并增加“立即保存”。LayerFS 工作树在新一轮输入之前和
   终态结算时各保存一次，净改动由这两个检查点比较得出；请求用户审批时、以及没有写入记录的轮次结束时，在后台另存一次，
   不让审批或终态等待。其他目录仍按 ADR-1092 用私有 Git 对象比较，没有检查点。保存失败不改变输入或轮次的结果。
2. 检查点写进原有的 `ait/turn-changes` v1 条目的可选字段 `checkpoint`，不升版本，旧客户端忽略它。条目只是引用，
   文件属于 LayerFS，随工作树删除。
3. 新增 `workspace.turn.rewind.request` 和 `workspace.turn.fork.request`，Host 以 feature `workspace-turn-checkpoints-v1` 声明。
   `metadata` 决定 Workspace 是否允许并负责登记，`filesystem` 经托管工作树端口执行，`provider` 负责让 Agent 停下，由 `api` 组合。
   提交号只接受十六进制文本，并且必须在该工作树的 LayerFS 历史中。
4. 回滚替换整个 checkout 的文件，包括 Git 忽略的文件，因此先暂停使用这个 checkout 的所有 Workspace：有轮次在运行就以
   `workspace_busy` 拒绝，否则关闭空闲的原生会话，期间到达的输入排队，结束后由下一条输入恢复会话。
   当前文件必须先存成检查点，存不下就不回滚。Git 的 `HEAD`、分支和对话不变。
5. Ait 不替用户结束终端和脚本。它们占用目录时回滚失败，提示先关闭。
6. 分叉建立一个新的 LayerFS 工作树和 Workspace：文件取自检查点，新分支从来源当前的 `HEAD` 开始，因此检查点之后的提交
   显示为待撤销的改动。新 Workspace 沿用来源的 Project、写入限制、基础分支和“等待信任”状态，来源不变，可以在 Agent 运行时进行。
7. 只读、已归档的 Workspace 和 super workspace 自身不能回滚或分叉。分享的访客需要整台 Host 或 Project 范围的
   `operate` 或 `collaborator` 角色。

## 后果

- 每一轮最多多等两次保存。仓库被其他 LayerFS 操作占用时最多等 5 秒，然后放弃这一次检查点。
- 回滚前自动保存的检查点不出现在 Timeline 中，客户端只能回到某一轮的结尾。
- 分叉后的 setup 读取检查点中的 `ait.json`，与在来源 Workspace 中重新运行 setup 的信任范围相同。
- 忽略文件会随回滚恢复，但不计入改动清单。经 Git 过滤器转换的文件只保留统计，不保留补丁。
- 重叠的轮次仍不比较，只各自保存结尾；没有文件改动的轮次不显示操作入口。
