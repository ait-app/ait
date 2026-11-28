---
id: ADR-323
status: accepted
date: 2026-11-29
amends:
  - bot/adr-321-github-app-review-channel.md
paths:
  - crates/bot/src/channels/github.rs
  - crates/bot/src/state
---

# ADR-323：每个 PR 只审阅最新提交

## 背景

推新提交后，上一版代码的审阅仍可能在排队、准备检出或执行。继续运行旧任务会消耗模型额度，
也可能把过期结果发到 PR。

## 决策

评论和指派触发时，Host 查询 GitHub 的当前 PR，固定该次审阅比较的 base/head。同一 PR 的查询与接纳串行执行。相同 head 的重复
请求复用已有轮次。收到 head 更新或接纳新 head 的请求时，Host 取消同一 Channel、仓库和 PR 下
的旧任务。新请求等待旧检出或执行任务结束后再开始。收到 head 更新只取消旧任务，新任务由现有
的评论和指派入口触发。

每次发布前都重新核对 GitHub 当前的 head。过期结果跳过发布，状态评论保留旧任务的记录。取消后
回收临时检出。重启时根据已保存的 PR 状态核对旧队列。
