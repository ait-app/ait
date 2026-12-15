---
id: ADR-1062
status: accepted
date: 2026-12-15
amends:
  - providers/adr-192-codex-incremental-history-projection.md
  - providers/adr-125-durable-timeline-projection-pages.md
  - providers/adr-133-cached-timeline-first.md
paths:
  - crates/provider/core
  - crates/provider/runtime
  - crates/provider/codex
  - apps/mobile/src/agent-stream/chat-outline
---

# ADR-1062：Codex 按需读取展示历史，独立恢复原生会话

## 背景

已登记的 Agent 在重启后第一次接收输入时会先回放所有历史。一段长会话的第 46 页使展示条目累计超过
32 MiB，导致排队输入被拒绝。Codex 持有继续推理所需的原生会话。仅提高阈值仍会让下一次发送的等待时间
和内存开销随历史长度增长。客户端虽已有分页协议，原生读取却一直要等到最后一页才能返回。

## 决策

1. 修订 [ADR-192](adr-192-codex-incremental-history-projection.md) 的决策 2 至 6。
   Provider 通过能力声明选择独立恢复与只读分页。Codex 恢复已登记会话时省略 turns，
   运行时允许同一 Agent 的历史读取与原生输入并行。待提交的 rewind 替换仍需核对完整原生历史。
   保留输入回执和重试规则，历史读取不会触发补发。
2. 取消累计展示字节上限。adapter 在可展示的窗口边界停下，私有游标绑定线程、下一页令牌、
   位置和页码，跨请求检查顺序。语音关联跨页时一起投影。只在首个请求明确不支持分页时回退到普通历史。
   传输、单条、单次读取和客户端响应的资源限制继续生效。
3. 扩展 [ADR-125](adr-125-durable-timeline-projection-pages.md) 的存储索引。
   Timeline schema v9 在当前代次保存续读游标。部分窗口预留更小的正整数序号，
   向前补页和推进游标在同一事务提交，已有序号保持不变，也不发送旧记录的实时事件。
   代次或起点变化时拒绝迟到的补页。尾部并发追加不影响向前补页。
4. 扩展 [ADR-133](adr-133-cached-timeline-first.md) 的缓存校验语义。
   最近窗口校验完成后即可清除刷新提示。只有客户端请求越过已存起点时才继续向前读取。
   同一 Agent 的分页请求共享读取锁和已存游标。网页版自动请求的大纲使用已存提示词索引，随补页更新。
   历史的完整性校验仍用于导入、刷新、搜索和分叉。

## 后果

通常打开会话只需最新窗口，未查看的历史留在 Codex。没有共同起点的最新窗口会使旧缓存退役并通知客户端换代。
旧版 daemon 无法直接打开升级后的 Timeline 数据库。已保存的原生游标失效时，读取会报告错误并保留现有缓存，
可以显式刷新。旧版 Codex 回退和要求完整历史的操作仍有与会话长度相关的开销。
