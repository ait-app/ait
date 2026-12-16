---
id: ADR-1040
status: accepted
date: 2026-12-12
amends:
  - providers/adr-270-provider-crate-family.md
paths:
  - crates/provider/ait
  - crates/provider/builtin
  - crates/provider/core/src/ports/agent_session.rs
  - crates/provider/runtime/src/rpc/agent_execution
  - crates/provider/runtime/src/service/agent_manager/controls.rs
  - packages/protocol/src/messages.ts
  - packages/client/src/daemon-client.ts
  - apps/mobile/src/components/ait-connections.tsx
---

# ADR-1040：在 daemon 内运行 AIT Agent，由工作区主机管理模型连接

- 后续修订：[ADR-1086](adr-1086-ait-agent-tool-modes.md) 按模式区分文件修改与主机命令的审批权限，保留逐次审批作为默认值。
- 修订 [ADR-270](adr-270-provider-crate-family.md) 的装配依赖图，`provider-builtin` 增加第九个 adapter `provider-ait`。

## 背景

现有 Pi adapter 依赖用户安装的 CLI，凭证和会话历史也由 CLI 管理。用户希望安装 Ait 后只需连接模型就能开始工作。
把这个入口放到现有 Pi 名下会让同一个 Provider 对应两种会话格式和两套凭证来源，恢复历史时难以判断该启动哪种运行时。

模型连接还引入了主机上的长期密钥。客户端会同步 Provider 目录、配置与 Agent 记录。把密钥放入其中任意一种数据，
都会让只需显示模型名称的客户端也收到凭证。

## 决策

### 独立的进程内 adapter

`provider-builtin` 将 `provider-ait` 注册为 `ait-agent`。原有的 `pi` 继续使用外部 CLI。
只有新 adapter 依赖同一 pi-rust 修订的 `pi-embedded`、`pi-ai` 和 `pi-agent`。
它负责工具、流式事件与检查点的转换，运行时和 daemon 仍通过 `provider-core` 的端口与它交互。
这样 Pi 的事件和存储格式可以随适配器升级，客户端继续使用已有的时间线和审批协议。

### 按主机管理模型连接

设置页通过 `provider.connection.request` 管理连接，运行时按 Provider 将操作交给
`AgentClient::model_connections`。没有实现该能力的 adapter 默认返回不支持。
客户端仅在测试和保存时提供密钥。主机负责访问模型端点，响应只包含公开的连接和模型信息。
每台主机只有一个外层 AIT Agent，内部可以保存多个具名连接，各自指定协议、地址和密钥。
客户端用模型的公开元数据按连接 UUID 分组，先显示用户起的名称，再在该连接下选择模型。
新增连接时名称不能重复。更改配置时，客户端提交原连接的 `replaceId`
和重新输入的密钥。主机核对原连接后原子替换，分配新的连接 UUID，避免把已保存的密钥转发到另一个地址。
旧连接沿用 OpenAI Chat Completions。保存、刷新或删除后，该 Provider 在各工作区的模型目录缓存失效。

主机缓存模型列表，只有显式刷新才会重新查询已保存的连接。刷新失败保留原列表。
自动发现的模型以连接 UUID 和上游模型 ID 派生本地 UUID，避免列表重新排序或不同供应商使用同名模型时切换目标。
首个手动指定的模型沿用连接 UUID，使旧会话在刷新列表后仍能选中原模型。模型失效时由用户重新选择，不自动切换连接。

### 会话恢复和工具授权

适配器为每个活动会话取得独占写入权，并校验检查点的会话 ID 和工作目录。每轮根据当前连接和权限模式重新构造工具集。
只读模式仅注册文件浏览、读取和搜索工具。审批模式下，写入和 Bash 都需要对本次调用单独授权。
文件替换还须核对读取时的版本，避免等待批准期间的修改被覆盖。

进程可能在命令已生效、结果尚未落盘时退出。恢复时保留已经记录的结果，将未确认的执行标为结果未知，
不重放输入、审批或工具调用。下一轮从新的用户输入开始。

## 后果

用户无需安装额外的 Agent，daemon 二进制承担嵌入式运行时的依赖。主机的私有连接文件以明文保存密钥，
检查点也可能包含文件内容和命令输出，备份需要相同保护。

文件工具以工作目录句柄限制访问范围。获批的 Bash 以主机用户权限运行，可访问项目外文件和网络，
输出会发往模型端点。取消、超时或命令退出时由 `provider-native` 清理进程组，已经发生的修改无法撤销。
要求操作系统强制写入隔离的工作区拒绝启动该 adapter。

当前行为见 [AIT Agent 规格](../../architecture/providers/README.md#ait-agent)，
配置与主机权限见 [操作说明](../../operations/ait-agent.md)。
