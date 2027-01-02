# 远程 Workspace 打开性能：剩余工作

仓库中仍缺少实网打开耗时基线。改造前调用链、估算和旧 Relay 分析见
[原方案](../archive/plans/remote-workspace-open-performance.md)。原方案没有实网性能采样。

## 已有实现

- Provider 发现、只读查询与按 Agent 保序的执行已隔离，见
  [ADR-091](../decisions/providers/adr-091-independent-session-execution.md)。
- 目标 Workspace 读取与缓存/事件衔接见
  [ADR-126](../decisions/workspace/adr-126-workspace-target-read.md)。
- 持久化展示索引和页级读取见
  [ADR-125](../decisions/providers/adr-125-durable-timeline-projection-pages.md)。
  [按需分页](../decisions/providers/adr-1062-codex-on-demand-history.md)已修订 [Codex 增量投影](../decisions/providers/adr-192-codex-incremental-history-projection.md)的读取规则。
- [客户端](../../apps/mobile/src/timeline/fetch-agent-timeline-page.ts)可先显示已保存的 Timeline 页，
  再按 `historyNeedsRefresh` 后台校验，见 [ADR-133](../decisions/providers/adr-133-cached-timeline-first.md)。
  已登记的 Codex、Claude Code、Oh My Pi、DeepSeek Harness 原生 Host 和 OpenCode 会话可在历史加载期间接收输入。
  打开时校验最近窗口，向前翻到缓存起点才补读更早的记录。无缓存时首屏仍需等待原生读取，见
  [缓存读取测试](../../crates/provider/runtime/src/service/agent_execution/tests/concurrency/cached_timeline.rs)。
- [Web 分页用例](../../apps/mobile/src/agent-stream/strategy-web.browser.test.tsx)覆盖补页后顶部工具行合并、原阅读行标识变化的场景。
  若新增内容仍未使视口离开历史起点，客户端可能继续请求下一页。采样时应记录一次上翻实际触发的请求数，原生端单独核对。
- daemon 启动时预热 home 目录的模型列表，新目录先复用已知条目，再后台刷新。
  重启后优先使用同一目录的落盘记录，见 [ADR-339](../decisions/providers/adr-339-provider-catalog-without-cold-waits.md)
  与 [ADR-343](../decisions/providers/adr-343-persisted-provider-catalog.md)。
- 在线业务已统一到 Hub；新的采样不再测旧 Relay 配对或 Yamux 回退，见
  [ADR-204](../decisions/clients/adr-204-hub-only-online-business-transport.md)。

## 待完成

- [ ] 在实际 TCP、SSH、Hub 连接上采集打开瀑布，分别记录首次连接、在线切换、恢复和冷缓存。
- [ ] 分开测量完整导入、已登记会话无缓存时的首次打开和缓存命中后的重开。分别记录首屏、最近窗口校验、向前补页和模型目录预热的耗时。
      [OpenCode](../../crates/provider/opencode/src/history.rs) 仍需接收完整 ACP 回放，[Oh My Pi](../../crates/provider/omp/src/history/reader.rs) 仍需扫描文件建立分支索引。
- [ ] 根据实测决定标题和 Git 状态渐进呈现、目录增量分页的优先级。
      Linux 上未改动的 LayerFS 工作树可[复用侧栏 Git 摘要](../decisions/workspace/adr-1279-layerfs-storage-usage-and-compaction.md)。
      采样时区分摘要复用和完整读取，避免把轮询时的缓存命中计作首次打开。
- [x] 本地线路预算测试覆盖目录规模、每页返回条目与响应字节：目录读取见
      [Workspace 规格](../architecture/workspace.md#登记与生命周期)，Agent 目录与 Timeline 页见
      [Provider 规格](../architecture/provider.md#时间线与历史投影)。
- [ ] 每页的存储读取与投影量（SQLite 解码行数）尚未计量；预算测试只测响应，不代替实网采样。
- [ ] 补充 Linux daemon 与 Windows 远端客户端的相关验收；Windows 不构建或运行内置 daemon。

已完成并发改造清单里的远程采样及平台检查合并到这里，原记录见
[Paseo 并发改造](../archive/plans/paseo-agent-concurrency.md#实施结果与待验收项)。

## 测量与验收

使用 release/profile build，开发模式单列。[离线 Chromium 测量](https://github.com/ait-app/ait/pull/1203)记录了首次打开和切回工作区的交互延迟（INP）。
每个场景每版只有 2–8 个样本，报告的是中位数，无法据此判断远程内容何时可读或是否达到下列 p95 目标。

| 维度   | 核心场景                                                |
| ------ | ------------------------------------------------------- |
| 连接   | TCP、SSH、Hub；首次连接、已在线、断线恢复、原生端回前台 |
| 缓存   | 内存、持久化、首次导入；daemon 重启前后                 |
| 规模   | 10 / 200 / 1000 Workspace；100 / 1 万 / 10 万历史事件   |
| 网络   | RTT 20 / 100 / 200 ms；5 / 20 Mbps；丢包另列            |
| 并发   | 其他 Agent 创建/运行、慢 discovery、终端和文件传输      |
| 客户端 | Desktop、Web、Android、iOS，按实际支持的连接方式        |

每个核心场景至少 30 次，报告 p50/p95、失败率、字节数、读取/投影规模和主线程长任务。
记录源码提交、平台、原生 Provider 版本和缓存条件；不能从 30 次样本稳定推断 p99。

原方案的建议目标仍需用基线校准：已在线且内存命中时，桌面框架 p95 ≤ 200 ms、可读缓存内容
p95 ≤ 500 ms；RTT 100 ms、5 Mbps 且历史已持久化时，从协议 ready 到内容显示 p95 ≤ 1 秒。
这些是验收目标，不是当前实测结果。首次原生导入与 Hub 建连单列，空白等待、失败率和内容一致性不得退化。
