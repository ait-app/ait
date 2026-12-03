# 关键数据结构

本目录按概念说明 Ait 的关键数据结构：它是什么、由谁持有、存在哪里、经过哪几层投影到达客户端，
以及读代码时容易混淆的同名类型。组件边界与生效约束仍以[架构概览](../README.md)和各现行规格为准。

每页只写标识、层次、关键字段分组和不变量。完整字段、默认值与序列化细节以所链接的源码为准，本目录不逐字段复制。

| 概念                        | 一句话定义                                                      | 持久位置（daemon 数据目录下）     |
| --------------------------- | --------------------------------------------------------------- | --------------------------------- |
| [Host](host.md)             | 一台运行 daemon 的机器，即一个数据目录；全部业务数据的所有者    | `server-id` 与整个数据目录        |
| [Client](client.md)         | 连到 Host 的一方；Host 一侧只有连接，没有客户端记录             | 无                                |
| [Hub](hub.md)               | 账号中心提供的在线通道；Client 与 Host 各自连到中心，由中心转发 | 无（票据与链路状态只在内存）      |
| [Project](project.md)       | 主机上登记的一个根目录，Workspace 的分组与共享配置的载体        | `projects/projects.json`          |
| [Workspace](workspace.md)   | Project 之下的一个具体工作目录（checkout、worktree 或普通目录） | `projects/workspaces.json`        |
| [Agent](agent.md)           | 一份带版本的、不含密钥的执行配置预设                            | `catalog.sqlite3`                 |
| [Session](session.md)       | 某个 Provider 在某个目录中的一次可恢复的运行实例及其对话        | `agents/agents.json`              |
| [Timeline](timeline.md)     | 一个 Session 的对话在 Ait 一侧的持久展示记录与输入收据          | `agents/timeline.sqlite3`         |
| [模型预设](model-preset.md) | 某个 Provider 之下一组命名的模型、思考等级与角色选择            | daemon 配置，或 Provider 的原生库 |
| [Bot](bot.md)               | 挂在一个 Workspace 上的常驻助手及其 Channel、对话、工单         | `workspace-bots/`                 |
| [Schedule](schedule.md)     | 属于一个 Workspace 的定时任务及其运行历史                       | `schedules/schedules.json`        |

其余名词的一句话定义和一词多义的情况见[术语](glossary.md)。

## 关系

```text
Client ──直连，或经 Hub──> Host（一个 daemon 数据目录）
                 ├── Project ──1:N──> Workspace
                 │                       ├──1:N──> Session ──1:1──> Timeline
                 │                       │            └──父子──> Session
                 │                       ├──0..1──> Bot ──> 隐藏 Session、工单 ──> Session
                 │                       └──1:N──> Schedule ──每次触发──> Session
                 ├── Agent 目录（预设及其修订，另有一个全局默认项）
                 └── 模型预设（按 Provider；由 Session 按身份引用）
```

- 所有标识都只在一台 Host 内有意义，客户端引用任何记录时都要带上 Host 的 `serverId`。
- Client 可以直连 Host，也可以经 [Hub](hub.md) 在线连接。两种方式到达 daemon 后走同一套准入与分发，
  下面这些记录不区分连接是怎么来的。
- Workspace 通过 `projectId` 属于且只属于一个 Project；多个 Workspace 可以共享同一个 Project。
- Session 通过可空的 `workspaceId` 归属 Workspace，另外自带 `cwd`。目录相同不代表归属相同：
  Workspace 的活动状态只按 `workspaceId` 汇总。
- Session 之间有父子关系：一类是经编排接口创建的受管子 Session，一类是从原生 Provider 观测到的只读子 Session。
- Bot 和 Schedule 都不是 Session，它们是独立的记录，通过引用 Session 来完成执行。
- Agent 目录目前是独立的：Session 不保存 Agent 的标识或修订，它直接保存 Provider 名称和一份
  会话配置。两者的对应关系见 [Agent](agent.md#与-session-的关系)。Session 真正引用的是模型预设。

## 命名约定

本目录的用词与源码中的类型名不完全一致，原因是源码沿用了 Paseo 的命名：

| 本目录的用词 | 源码与协议中的名字                                                                      |
| ------------ | --------------------------------------------------------------------------------------- |
| Agent        | 目录预设：`domain::agent`、`AgentId`、`agent.configure`、`agent.get`、`agent.list`      |
| Session      | 运行实例：`PersistedAgentRuntimeRecord`、`agentId`、`agent.*.request`、客户端的 `Agent` |

也就是说，源码、线路协议、其他文档和界面里凡是说到“一个正在运行的 Agent”，在本目录都叫 Session。
两组 RPC 方法只差一个 `.request` 后缀（`agent.get` 读预设，`agent.get.request` 读 Session），不要按前缀归类。

源码中还有若干名字里带 Session、但不是本目录所说 Session 的类型，见 [Session](session.md#容易混淆的名称)。

## 每页的结构

1. 定义与标识：概念的边界，标识的格式和分配方式。
2. 层次：持久记录、进程内状态、线路投影、客户端模型各是哪个类型，在哪个 crate。
3. 关键字段：按用途分组，只列理解结构所必需的字段。
4. 不变量与生命周期：创建、归档、删除时结构上发生什么。
