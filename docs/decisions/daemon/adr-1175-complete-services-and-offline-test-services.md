---
id: ADR-1175
status: accepted
date: 2026-12-21
amends:
  - daemon/adr-100-crate-level-service-installation.md
  - providers/adr-249-omp-adapter-crate.md
paths:
  - crates/api
  - bins/daemon
  - scripts
---

# ADR-1175：API 只接受完整服务，测试使用离线服务

- 修订：[ADR-100](adr-100-crate-level-service-installation.md) 中"`api::Services` 仅包含七个可选的
  crate 级服务"与"精简 host 可以没有业务服务"；[ADR-249](../providers/adr-249-omp-adapter-crate.md)
  第 5 条的依赖守卫。
- 范围：`api::Services`、API 的 transport composition、`api` 的测试入口与依赖守卫。
- 修订说明（2026-12-21）：决策 1 的后续已完成，各 crate 的 `dispatch::State` 直接持有服务，
  [`model::Runtime`](../../../crates/model/src/runtime.rs) 的 `run*` 与 `Context::call`/`rpc` 直接接收服务，
  不再有"未安装时返回 `unsupported_capability`"的路径。

## 背景

生产 daemon 一直安装全部业务服务。`api::Services` 的每个字段仍是 `Option`，`Services::default()`
组合出没有业务服务的 host，只有 api 与 daemon 的测试在用。API 的组合因此到处按服务是否存在分支，
各 crate 的 `dispatch::State` 与 `Runtime::run*` 也保留了"未安装时返回 `unsupported_capability`"的
路径，生产环境走不到。

## 决策

1. `api::Services` 的 bot、metadata、filesystem、provider、schedule、browser、terminal、voice
   字段改为必需，去掉 `Default`；`wait_observer` 仍可选。API 的 transport composition
   （`composition::Parts`、目录与自动化事件、创建回执、终端活动）不再按服务是否存在分支。
   各 crate `dispatch::State` 暂时仍以 `Some` 接收这些服务，后续按 crate 去掉其 `Option`，
   最后让 `Runtime::run*` 直接接收服务。
2. `api` 在 `test-support` feature 下公开 `api::testing`：以文件存储和不接触原生程序、网络或
   PTY 的桩构造全部业务服务（`services`、`services_with` 及各服务的构造函数）。`api` 只在该
   feature 下依赖 `persistence`。api 的单元测试直接使用它；api 的集成测试经 `api` 对自身的
   dev 依赖、daemon 的测试经 dev 依赖启用该 feature。测试替换要验证的服务，其余沿用这套服务。
3. 依赖守卫允许 `api → persistence` 只由 `test-support` 启用，并允许一个包以 dev 边依赖自身、
   仅启用自己的 `test-support`；其他自依赖仍视为违规。`--all-targets` 会为 `api` 启用该
   feature，验证脚本因此另以 `--lib` 检查 `api` 的生产配置。

## 后果与验证

不再有"缺服务的 host"：断言该组合行为的测试改为断言已安装服务的真实结果。已安装服务有
常驻后台任务（如 Git 观察与终端维护）共享 API 的 task tracker，测试改为等待各自操作的结果，
而不是等待 tracker 清空。能力 feature 的测试按离线 Forge 安装的适配器断言其标记。

验证覆盖 api 的单元与集成测试、daemon 的测试与依赖守卫、`scripts/verify.test.mjs`。
