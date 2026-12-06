---
id: ADR-965
status: accepted
date: 2026-12-06
paths:
  - crates/provider/native/src/configuration.rs
  - crates/provider/runtime/src/service/provider_catalog/draft.rs
  - apps/mobile/src/composer/computer-use.tsx
  - apps/mobile/src/screens/workspace/workspace-draft-agent-config.ts
---

# ADR-965：工作区 Agent 操作所属主机的桌面

## 背景

用户可以从手机、Web 或另一台电脑打开工作区。为 Agent 开启桌面操作时，界面需要明确指出哪台机器的应用会收到输入。用户在一个草稿里的选择也不应自动授予下一个 Agent 同样的能力。

## 决策

目标始终是运行该工作区 Agent 的主机。支持的 adapter 在草稿功能发现时检查驱动和主机环境，客户端展示主机名称。用户为单个 Agent 开启后，创建请求携带现有的 stdio MCP 配置。Provider 在主机上启动 Cua Driver，工具调用沿用已有的权限和时间线。恢复会话时依据已保存的 Agent 配置显示目标。

## 后果

Codex 的 MCP 子进程需要显式继承 Linux 图形会话环境变量。配置只保存命令和参数，桌面会话环境值由主机在运行时传递。主机仍须具备操作系统要求的辅助功能、输入或截屏权限，发现驱动与会话并不代表这些权限已经授予。
