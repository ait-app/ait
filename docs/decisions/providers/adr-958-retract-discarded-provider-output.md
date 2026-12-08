---
id: ADR-958
status: accepted
date: 2026-12-05
supersedes: []
amends:
  - providers/adr-040-native-session-import-refresh-context.md
paths:
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/runtime/src/storage/timeline.rs
  - crates/provider/runtime/src/service/agent_manager/streaming.rs
  - crates/provider/claude/src/streaming.rs
---

# ADR-958：Provider 撤回已流出的输出

## 背景

Claude Code 收到一条无法解析的工具调用回复（`stop_reason` 为 `tool_use` 却没有工具调用块）时，会丢弃整条回复并重试：
被丢弃的回复不写入原生 transcript，stream-json 先在重试提示（meta user 记录）的 `retracted_message_uuids` 里列出它的
assistant 记录 uuid，下一条回复再在 `supersedes` 里重复一遍。拒答后的回退也用 `supersedes` 指明被替换的记录。

Ait 在收到 assistant 记录时就把条目提交到 Timeline，没有撤回途径。2026-12-05 的一次会话里，模型在被丢弃的回复中编造了
后台任务通知和一致性门禁通过的结论；原生 transcript 里没有这条回复，模型此后也看不到它，Ait 却一直显示，用户无法分辨。

`AgentTurnEvent::History` 能整体替换 Timeline，但它要求完整的原生历史。Claude 的 JSONL 和实时流并不一一对应
（例如后台任务通知在 JSONL 里是 `attachment` 记录），用 JSONL 重建会顺带丢掉实时流里正确的条目。

## 决策

- `provider-core` 的 `AgentTurnEvent` 增加 `Retracted(Vec<String>)`：Provider 丢弃了已流出的输出，列出要撤回条目的 `key`。
  未知 key 被忽略，所以 adapter 可以列出一条记录可能产生的全部 key，不必确认每个都已发出。
- 运行时把它交给 `Timeline::retract`：同一事务内把整代当前行存入 `retired_entries`，删除这些 key 的已提交行（`entries`）
  与增量行（`progress`），换新 epoch 并清除展示投影；提交后发布 `agent.timeline.replacement`。其余行保留原 seq。
  没有命中任何行时不换 epoch、不发事件。
- Claude adapter 按 assistant 记录 uuid 记下本轮各记录产生的条目 key。收到 `retracted_message_uuids` 或 `supersedes` 时
  发出 `Retracted`，同时移除这些记录中仍在运行的工具，并清空本轮的最终回复文本，被丢弃的回复不再作为本轮结果。
  同一批记录第二次出现时已无记录，不重复撤回。
- 撤回只覆盖父 Agent 自己的 Timeline。子 Agent 的 sidechain 记录本来就不进入父 Timeline，原生子 Agent 的事件转换继续忽略撤回。

本决策修订 [ADR-040](adr-040-native-session-import-refresh-context.md) 的“分代操作只适用于 Provider 拥有的完整原生历史刷新”：
Provider 撤回指定条目也走分代替换。普通 append 仍禁止改写已保存条目。

## 后果

被 Claude Code 丢弃的回复从 Ait 中消失，Ait 显示的内容与原生 transcript 和模型实际看到的上下文一致。
每次撤回让客户端重新读取当前一代，旧游标失效；这类撤回很少发生，代价与 refresh 相同。
退休代仍无清理接口，每次撤回都会多存一份当前行。旧客户端已支持 `agent.timeline.replacement`，无需升级；
需要升级 Host daemon。其他 Provider 尚未发出 `Retracted`。
