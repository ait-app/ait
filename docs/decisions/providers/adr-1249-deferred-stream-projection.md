---
id: ADR-1249
status: accepted
date: 2026-12-25
amends:
  - providers/adr-125-durable-timeline-projection-pages.md
paths:
  - crates/provider/runtime/src/storage.rs
  - crates/provider/runtime/src/storage/timeline.rs
  - crates/provider/runtime/src/storage/timeline
---

# ADR-1249：流式增量的展示投影延迟到读取或完成时

## 背景

[ADR-125](adr-125-durable-timeline-projection-pages.md) 让每个流式增量在自己的事务里维护展示索引。
展示组保存累计文本，所以每来一个片段都要重写整条回复，写入量随回复长度平方增长。实测一条由 3000 个
片段组成的约 60 KB 回复，数据库写盘 274 MB；八个 Agent 各以每秒 50 个片段流式输出时，55% 的 CPU
花在写增量上，其中约三分之一是重新编译 SQL。流式输出期间客户端靠事件更新，很少读取分页。

## 决策

1. 增量提交时只写 `progress` 源行，提交后照旧发布事件。展示索引允许落后于增量行。
2. 分页读取和写入完成条目之前，在同一事务里先补齐：`display_sources` 最大 seq 之后的增量行按顺序投影，
   相邻文本片段在内存中合并后只写一次。只有增量行可以落后，完成条目仍在写入事务内投影，
   因此该最大 seq 就是续点，不需要新的状态或 schema 变更。
3. 历史替换、epoch、游标和合并规则不变；每个增量仍独立提交，先提交后发布。
4. provider 的 SQLite 连接缓存编译好的语句，并启用 `SQLITE_DBCONFIG_ENABLE_QPSG`。内置的 SQLite 带
   STAT4，默认在绑定值影响查询计划时重新编译，“某 Agent 最新一行”这类查询几乎每次都会触发。
   查询计划从此不参考绑定值，新查询应由索引本身保证计划合适。

## 未采用的方案

把排队中的相邻文本增量合并成一个事件，可再少写约四分之一。它会丢掉被合并增量的 observation 标识，
削弱重复投递的检查，也改变单次排空的事件预算，本次不采用。

## 后果

流式输出后首次读取分页要补投影，3000 个未读片段约需 18 ms，此后与以前相同。较早的 daemon 打开停在流式
中途的数据库时不会补齐落后的增量行；降级后该 Agent 的展示可能缺少这段文本，源行不受影响。

## Test coverage

未测量覆盖率。定向测试比较未读、重开、被工具打断和完成后的分页与完整投影一致，并检查展示组边界；
另一项测试确认缓存语句换绑定值后不重新编译。
