---
id: ADR-1086
status: accepted
date: 2026-12-16
amends:
  - providers/adr-1040-embedded-ait-agent.md
paths:
  - crates/provider/ait
  - packages/protocol/src/provider-manifest.ts
  - apps/mobile/src/agent-controls/ait-labels.ts
---

# ADR-1086：按轮次确定 AIT Agent 的文件和命令审批权限

- 修订 [ADR-1040](adr-1040-embedded-ait-agent.md) 的工具审批规则。

## 背景

逐次审批可以让用户检查每次修改，但一项跨文件任务会反复打断用户。允许文件修改和允许执行主机命令的风险不同。
文件工具受工作目录和路径检查约束，Bash 则以主机用户权限运行，能访问项目外文件和网络。用户需要分别决定是否授权这两类操作。

## 决策

由 `provider-ait` 校验模式，在每轮开始时固定工具集和审批策略。缺省使用 `review`，未知模式拒绝启动。
更改模式从下一轮生效，不代替当前轮次待处理的批准。项目指令、对话摘要和模型输出均不能改变授权。

- `read-only` 和 `plan` 只注册文件浏览、读取与搜索工具。`plan` 额外要求模型提出实施和验证步骤。
- `review` 对文件修改和 Bash 逐次询问。`acceptEdits` 仅自动批准 `write_file` 和 `edit_file`，每条 Bash 命令仍需确认。
- 只有 `yolo` 还自动批准 `bash`。主机目录与客户端内置清单将其标记为高风险的无人值守模式，客户端在选项说明中提示主机权限范围。

自动批准按工具名逐项匹配，保留 Pi 的变更操作声明，并通过原审批接口记录决定。新增工具不会自动获得免确认权限。
文件版本校验、执行前后检查点和中断后不重放工具的规则继续适用。

## 后果

用户可在可信项目里减少确认次数。选择 YOLO 后，命令可能在用户查看前完成，切换模式或停止会话无法撤销已发生的修改。
所有模式仍拒绝要求操作系统强制写入隔离的工作区。具体工具限制见 [AIT Agent 规格](../../architecture/providers/README.md#ait-agent)
和[操作说明](../../operations/ait-agent.md#choose-a-mode)。
