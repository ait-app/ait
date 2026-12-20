---
id: ADR-1159
status: accepted
date: 2026-12-20
amends:
  - clients/adr-212-packaged-daemon-name-aitd.md
paths:
  - bins/daemon
  - .github/workflows
  - apps/desktop
  - apps/mobile
  - packaging
  - scripts
---

# ADR-1159：Cargo 构建的 daemon 可执行文件也命名为 aitd

- 修订：[ADR-212](adr-212-packaged-daemon-name-aitd.md) 第 2 条（Cargo bin target 与构建产物名）

## 背景

ADR-212 让发行包里的可执行文件统一为 `aitd`，但 Cargo bin target 仍为 `daemon`，
构建产物是 `target/<profile>/daemon`。打包、AUR、开发脚本和文档都要在两个名字之间换算，
从源码构建的用户拿到的文件名也与发行版不同。

## 决策

- `bins/daemon` 的 `[[bin]]` 名改为 `aitd`，构建产物为 `target/<profile>/aitd`，
  与桌面包、独立归档内的可执行文件同名。
- Cargo package 名与目录保持 `daemon`/`bins/daemon`：`cargo build -p daemon --bin aitd`。
- 发布流程从 `bins/daemon/Cargo.toml` 读取 bin 名，改名前的不可变标签仍构建 `daemon`。
- ADR-212 的其余规则（CLI 显示名、归档文件名、协议标识）不变。

## 影响

- 引用 `target/<profile>/daemon` 的本地脚本、`AITD_BIN` 设置需要改为 `aitd`。
- 集成测试使用 `CARGO_BIN_EXE_aitd`。
