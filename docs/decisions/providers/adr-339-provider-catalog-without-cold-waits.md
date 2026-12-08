---
id: ADR-339
status: accepted
date: 2026-12-04
amends:
  - providers/adr-091-independent-session-execution.md
  - providers/adr-275-shared-model-catalog-refresh.md
paths:
  - crates/provider/runtime
  - bins/daemon
  - apps/mobile/src/data/providers-snapshot.ts
  - apps/mobile/src/hooks/use-providers-snapshot.ts
  - apps/mobile/src/screens/settings/providers-section.tsx
---

# ADR-339：Provider 目录不让用户等待冷发现

- 后续修订：[ADR-343](adr-343-persisted-provider-catalog.md)（初始条目优先取磁盘保存的同 scope 条目）。
- 修订说明（2026-12-05）：多个目录同时冷启动时，本决策加剧了三个缺陷，现状见
  [Provider 规格](../../architecture/provider.md)。待发现上限使快照读取和刷新失败，客户端把整批 Provider
  标为错误；排队时间计入 30 秒期限，快的 Provider 也报超时；快照轮询按 60 秒年龄重新发现，慢 Provider
  拖住的 scope 不收敛。现在快照读取与刷新在上限已满时照常应答，期限只计原生工作，快照读取不再按年龄
  重新发现，新 scope 只借用 `ready` 条目；客户端打开入口总是刷新失败的 Provider，刷新请求失败时只把
  没有模型的 Provider 标为错误。

- 修订：[ADR-091](adr-091-independent-session-execution.md) 中“快照读取立即返回当前缓存或 loading”：
  daemon 启动即发现 home 目录，新目录的首个快照可借用已发现的条目。
  [ADR-275](adr-275-shared-model-catalog-refresh.md) 第 2 条“打开入口即刷新”：只刷新超过 60 秒的条目；
  其第 3 条“失败保留最近可用候选”扩展到 loading 条目。

## 背景

Catalog 只在客户端请求时才开始发现。daemon 刚启动，或第一次打开某个目录时，所有 Provider 都是
`loading`，模型列表为空，选择器要等原生发现（数秒到数十秒）完成才能用。每个 Workspace 是独立的目录
scope，因此进入每个新 Workspace 都会再等一遍。daemon 重启会清空缓存，客户端虽然在磁盘上留着上次的目录，
但只在发现失败时才拿出来用，loading 期间不用。与此同时，每次打开选择器都会触发一次原生重新发现，
即使几秒前刚发现过。

## 决策

1. **启动预热**：daemon 组装好执行 worker 后立即为 home scope 排入一次快照读取，在后台发现全部 Provider，
   不等待结果；排入失败时只记日志，之后照常按需发现。只预热 home，不预热各 Workspace 目录：
   新目录由第 2 条直接得到可用条目，不需要为每个目录各启动一批原生进程。
2. **新 scope 借用已发现条目**：创建新的目录 scope 时，每个 Provider 的初始条目优先复制 home scope
   已发现的条目，没有时复制其他 scope 中最近一次发现的，都没有才是 `loading`。复制的条目不算该 scope
   已发现，读取会立刻启动该目录自己的发现，所以它出现在快照的 `refreshing` 中，并随完成推送被替换。
   按目录变化的模型（例如项目级配置）在这次发现完成后才出现。单个 Provider 的 models/modes/features 查询
   仍等待该目录自己的发现，不读取复制的条目。
3. **客户端在 loading 期间保留上次的目录**：快照中某个 Provider 为 loading 且没有模型时，客户端先用内存
   中同一 scope 的上一份结果，其次用磁盘缓存的条目，并把该 Provider 并入 `refreshing`。这样的合成结果和
   失败时保留的一样，不写回磁盘缓存，也不与 Host 内容哈希关联。
4. **打开入口按年龄刷新**：选择器等入口打开时，只对发现时间早于 60 秒（与 daemon 条目有效期相同）的
   Provider 发起原生刷新。年龄用 Host 的 `generatedAt` 减去该条目的 `fetchedAt`，再加上客户端收到快照后
   经过的本地时间，所以 Host 与客户端的时钟偏差不影响判断；时间缺失时视为过期。显式重试（Provider
   设置页的重试、选择器内的重试）不受这一限制，总是重新发现。

## 后果

daemon 启动后，第一次打开选择器时 home 目录通常已发现完毕；打开新 Workspace 时立即显示已知模型，
随后在后台按目录更新。daemon 重启期间客户端继续显示上次的目录。短时间内反复打开选择器不会再启动原生进程。

代价：daemon 每次启动都会为所有已启用的 Provider 启动一次原生发现，即使这次没有客户端连接。新目录的
首个快照可能来自 home 或其他目录，在该目录自己的发现完成前，按目录不同的模型会缺失或多出。这与已有的
60 秒缓存过期后先返回旧条目、再在后台更新的行为同类。

协议、SDK 和持久化格式都不变；旧客户端仍能解码借用的条目（`status` 为已发现时的值，Provider 列在
`refreshing` 中）。
