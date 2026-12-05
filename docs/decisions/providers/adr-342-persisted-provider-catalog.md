---
id: ADR-342
status: accepted
date: 2026-12-05
amends:
  - providers/adr-339-provider-catalog-without-cold-waits.md
paths:
  - crates/provider/runtime
  - bins/daemon
---

# ADR-342：Provider 目录落盘，daemon 重启后沿用

- 修订：[ADR-339](adr-339-provider-catalog-without-cold-waits.md) 的启动预热与新 scope 借用：
  初始条目优先取磁盘上同一 scope 保存的条目。

## 背景

Catalog 只在内存里。daemon 重启（包括应用更新）后，第一次快照里所有 Provider 都是 `loading`，
模型列表为空，直到启动预热的原生发现完成，这要数秒到数十秒。ADR-339 让客户端在这段时间沿用自己
磁盘上的旧目录，但这只对已经缓存过的客户端有效：新连接的设备、Bot 和 MCP 调用方仍然看到空列表，
新目录 scope 也无从借用。Paseo 0.18.0（#10992）为同样的问题把发现的模型目录写进磁盘。

## 决策

1. **保存成功发现的条目**：每次某个 Provider 在某个 scope 下发现结果为 `ready`，Host 把该条目
   （与快照中的条目相同，含 `fetchedAt`）写入数据目录的 `agents/provider-catalog.json`。
   `unavailable`、`error` 和超时不写入，也不删除已保存的条目，磁盘上保留最近一次可用的模型。
   内容（不计 `fetchedAt`）未变时不重写文件。
2. **格式与上限**：文件为 `{"version":1,"scopes":[{"cwd":null|"<规范化 cwd>","savedAt":<毫秒>,
   "entries":{"<provider>":<条目>}}]}`，最多 16 个 scope（与内存上限相同），超出时淘汰保存时间最早的。
   写入经同目录临时文件原子替换；并发写入按序号丢弃较旧的内容。版本不符、超过 16 MiB 或无法解析的
   文件在启动时按空处理，下一次成功发现会重写它。
3. **启动时作为初始条目**：daemon 启动时读取文件。创建 scope 时，每个 Provider 的初始条目依次取：
   该 scope 保存的条目、本进程其他 scope 已发现的条目（ADR-339 第 2 条）、home scope 保存的条目，
   都没有才是 `loading`。保存的条目与借用的一样不算已发现：读取会立刻启动本目录发现，Provider 出现在
   `refreshing` 中，单个 Provider 的模型、模式、功能查询仍等待本次发现。只保存已注册 adapter 的条目
   才会被使用。
4. 功能列表不保存，它总是等本次发现。

## 后果

daemon 重启后第一次快照就带有上次的模型，`snapshotHash` 与重启前相同（哈希不含 `fetchedAt`），
已缓存的客户端会收到 `notModified`。随后启动预热和按需发现照常替换这些条目。

代价：原生 Provider 升级或配置变化后，重启后的头几秒仍显示旧模型，直到本次发现完成；这和 60 秒有效期
过后先返回旧条目的行为相同。数据目录多一个文件，内容是模型和模式列表，不含凭据。

协议与 SDK 不变；`generation` 仍是每个进程新生成的标识。
