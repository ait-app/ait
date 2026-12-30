---
id: ADR-1092
status: accepted
date: 2026-12-16
paths:
  - crates/model/src/workspace/git.rs
  - crates/filesystem/src/git/local/turn_changes.rs
  - crates/provider/runtime/src/service/agent_manager
  - crates/provider/runtime/src/storage/timeline.rs
  - crates/provider/runtime/src/storage/timeline/pagination.rs
  - apps/mobile/src/agent-stream/turn-changes
  - apps/mobile/src/panels/diff-panel.tsx
---

# ADR-1092：轮次结束时记录 Git 工作树的净改动

- 后续修订：[ADR-1278](../workspace/adr-1278-layerfs-turn-checkpoints-and-rewind.md) 在 LayerFS 工作树中用检查点比较轮次两端，子目录中的轮次也记录，条目增加可选的 `checkpoint`。

## 背景

工具记录只能说明 Provider 报告了哪些操作。脚本和格式化工具可以改写任意文件，同一行也可能反复编辑或还原。
客户端只拿到一页历史时还会漏掉前面的操作。用查看时的 Git diff 补齐，会把后续编辑混进来，轮内已经提交的修改也可能消失。

## 决策

- daemon 将文件系统实现的工作树观察接口交给 Provider 运行时。运行时在向原生会话发送新一轮输入之前取基线，
  仅当本轮报告编辑、写入、Shell 或终端输入时，在完成、取消或失败时取终值，避免把纯对话期间的后台写入记入 Timeline。
  追加到同一轮的输入沿用已有基线。每个执行通道共用同一观察器。
- 比较两端的磁盘内容。用临时索引和对象目录表示工作树，保留用户原有的暂存状态。
  禁用钩子、文件系统监视器、分离索引和配置的外部过滤器。脏文件需要过滤器转换时放弃观察。
  同一路径上有重叠轮次时放弃该组观察。采样失败不改变输入或轮次的结果。
- 沿用 Timeline 的版本化 plugin 条目。宿主在终态事件之前追加一条 `ait/turn-changes` v1，
  记录相对路径、增删行数、新增和删除标志以及可用的补丁。完整历史换代时跟随原生轮次或相邻原生记录，
  两者均已消失就丢弃。分页换代时只将新窗口内能按轮次标识匹配的摘要移入新一代。旧客户端可忽略此条目。
- 客户端在运行中沿用工具估算。结束后以完整观察替换工作区内的估算，空列表表示没有净变化。
  点击卡片只展示对应轮次留下的补丁。补丁缺失时提示不可用。

## 后果

每轮最多增加两次有时限的本地观察。忽略文件、嵌套仓库和子模块不在比较范围内。
没有可识别工具记录的写入可能漏报。常见敏感文件名只保留统计，其他文件的补丁仍可能包含敏感内容。
外部编辑器和其他进程同期写入的内容也可能进入这份记录。补丁与其他 Timeline 内容具有相同的可见范围和保存周期。
已结束的旧轮次无法补采基线。非 Git 目录、原生自主发起的轮次和观察不可用的情形继续依赖工具记录。
