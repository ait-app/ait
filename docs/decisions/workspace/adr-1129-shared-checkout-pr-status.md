---
id: ADR-1129
status: accepted
date: 2026-12-19
amends:
  - workspace/adr-324-checkout-status-push-from-runtime-cache.md
paths:
  - bins/daemon
  - crates/filesystem/src/workspace_runtime.rs
  - crates/filesystem/src/workspace_runtime
  - crates/filesystem/src/forge
  - apps/mobile/src/git
  - packages/client
  - packages/protocol
---

# ADR-1129：Workspace 目录和 PR 面板共享 Host 的当前 PR 观测

## 背景

[ADR-324](adr-324-checkout-status-push-from-runtime-cache.md) 让后台轮询结果到达 PR 面板。
面板主动刷新时，只有发起查询的客户端得到结果。此时另一个客户端读到的 Workspace 摘要仍可能停留在
上次轮询，较早开始的轮询还可能在主动刷新后才返回。客户端共用查询只能解决同一连接内的显示问题。

## 决策

- 扩展 ADR-324 第 3、4 条。Host 为目录服务与当前 PR 查询装配同一个运行时缓存。两条路径都提交完整结果，
  由它产生目录摘要，并按原规则报告变化。列表无需携带检查详情，RPC 和推送仍能提供完整的检查标识与耗时。
- 面板首次读取可以通过可选的 `preferCached` 共用一次在途查询，或复用一个基础轮询间隔内的成功观测。
  默认请求保持实时查询语义，保证旧客户端、手动刷新、重连和操作后的读取能越过缓存。
  提前读到相同值不会延后原定轮询。
- 同一规范化目录中，分支、HEAD 或远端变化会撤销旧观测。主动刷新取代更早的读取，只有仍有效的读取可以
  更新目录和推送。成功写入后撤销旧读取的发布资格。合并、关闭等写操作仍在执行前向 Forge 重新核对目标。

## 后果

一台客户端主动刷新的变化可到达其他订阅者。Host 在前台查询时需要额外读取本地 Git 身份，以免在文件事件
到达前复用旧分支的结果。Workspace 徽标只读取目录摘要。旧 Host 忽略可选字段，面板继续实时查询，
目录摘要可能要等下一轮后台轮询才会更新。
