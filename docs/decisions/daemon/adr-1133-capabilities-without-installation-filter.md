---
id: ADR-1133
status: accepted
date: 2026-12-19
amends:
  - daemon/adr-095-component-method-declarations.md
  - daemon/adr-100-crate-level-service-installation.md
  - daemon/adr-108-relay-rpc-and-metadata-connection-methods.md
paths:
  - crates/api
  - crates/bot
  - crates/browser
  - crates/filesystem
  - crates/metadata
  - crates/provider/runtime
  - crates/schedule
  - crates/terminal
  - crates/voice
  - bins/daemon
---

# ADR-1133：能力清单与 feature 不再按服务安装筛选

- 修订：[ADR-095](adr-095-component-method-declarations.md) 与
  [ADR-100](adr-100-crate-level-service-installation.md) 中的 `installed_methods(bool)` 接口，
  以及 [ADR-108](adr-108-relay-rpc-and-metadata-connection-methods.md) 中精简 host 的能力集合。

## 背景

ADR-100 让 `api::Services` 保留七个可选的 crate 级服务，各 crate 用 `installed_methods(bool)`
返回全量或空方法集合，API 再按 `is_some()` 汇总 `implemented_capabilities` 与 `features`。
唯一的生产调用点 daemon 的 `compose_services` 总是把全部服务写成 `Some`，组装失败时启动
直接失败而不会退化。仓库中没有精简 host 的二进制，这类组合只出现在测试里。
因此这些筛选在生产环境中恒为真，只增加了接口和测试负担。

## 决策

1. 删除各功能 crate 的 `installed_methods(bool)` 与 API 的 `installed_capabilities`。
   `ServerInfo.implemented_capabilities` 直接取 `capabilities::implemented_methods()`，即全部
   组件声明的方法、基础连接方法与 relay、publication、shares 方法；`capabilities` 为它加上
   `connection.single.v1`。两者都不随宿主组装变化。
2. `features` 中只表示服务存在的标记改为常量列表，平台相关的沙箱与只读标记按编译目标区分。
   取决于实际适配器或运行时的标记仍按组装结果判断：Forge 适配器的 `forge-gitlab-v1`、
   `forge-cnb-v1`，以及终端宿主可用时的 `terminal-host-v1`（ADR-345）。
3. `api::Services` 的字段类型暂不改变。测试仍可以组装部分服务；缺少服务的请求在分发时
   由各 crate 返回业务错误，不再在能力协商阶段被筛掉。

## 后果与验证

方法目录只有一份来源，各 crate 不再维护空集合分支，测试不再枚举安装组合。
测试宿主缺少某项服务时也会声明该服务的方法，客户端调用后得到 `not_implemented`
或该 crate 的业务错误。生产 daemon 的方法与 feature 集合保持不变，由 daemon 进程测试
`catalog` 验证。MCP 目录按 `implemented_capabilities` 过滤工具的逻辑保留，在生产环境中
等价于不过滤。
