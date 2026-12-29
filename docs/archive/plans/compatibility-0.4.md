# 0.4.0 兼容性清理计划

> 2026-12-27 归档。0.4.0 计划内的清理已落实，以下保留原始计划和验收条件。
> 现行行为见[变更日志](../../../CHANGELOG.md#040---2026-12-27)和[升级步骤](../../operations/daemon.md#从-03x-及更早版本升级到-040)。
> 防止误删托管工作树、兼容旧客户端等保护已转入 [0.5.0 计划](../../plans/compatibility-0.5.md)。

以下是拟移除项。发布前需逐项核对使用方和升级路径，未满足移除条件的项目单独延期。
[客户端旧标签](../../plans/compatibility-0.5.md)另有时间和客户端版本限制。

## 移除范围

- 计划在 **0.4.0 移除 `paseo.json` 兼容**。目前缺少 `ait.json` 时 daemon 仍[读取旧文件](../../operations/workspace-automation.md#文件位置与读取规则)。
  删除 `LEGACY_PROJECT_CONFIG_FILE_NAME`、读取回退、新 Worktree 的配置复制回退、访客写保护中的旧文件名及对应测试。
  同步操作手册，给 [ADR-062](../../decisions/clients/adr-062-ait-runtime-paths.md) 等记录该回退的 ADR 加修订说明。
  CHANGELOG 写明迁移方式，可在项目设置中保存一次写入 `ait.json`，或直接重命名文件。
- 计划在 **0.4.0 移除[旧 MCP 工具名](../../operations/mcp.md#旧工具名)**：删除
  [`catalog.rs`](../../../crates/api/src/mcp/catalog.rs) 中的别名、旧参数名改写和调用计数日志及对应测试，
  给 [ADR-295](../../decisions/daemon/adr-295-mcp-tool-naming-and-aliases.md) 加修订说明。
- 计划在 **0.4.0 清理从 Paseo 照搬的协议文件**：[`workspace.rs`](../../../crates/domain/src/workspace/protocol/workspace.rs)
  与 [`records.rs`](../../../crates/domain/src/workspace/records.rs) 去掉仍被接受的旧线上取值，
  逐个变体的 `rename` 改为 `rename_all`，`is_paseo_owned_worktree` 等 Paseo 命名与兼容字段一并改名或删除，
  并用协议测试固定新的线上格式。
- 计划在 **0.4.0 移除一次性数据迁移**，从更早版本直接升级到 0.4.0 的数据不再自动转换：
  - `agents.json` 的旧裸数组格式，以及读取已存记录时把 `paseo.` 标签键改写为新名
    （[`status.rs`](../../../crates/persistence/src/storage/agent_runtime/status.rs)，
    给 [ADR-288](../../decisions/daemon/adr-288-deferred-agent-status-writes.md) 加修订说明）。
    客户端 RPC 与快照中的旧标签兼容不在这批迁移中，移除条件见[计划索引](../../plans/compatibility-0.5.md)。
  - 新记事本从检出目录的 `.ait-notebook.md` 导入初始内容
    （[`notepad/service.rs`](../../../crates/metadata/src/notepad/service.rs) 与
    [`storage/notepad.rs`](../../../crates/persistence/src/storage/notepad.rs)，
    给 [ADR-297](../../decisions/workspace/adr-297-notepad-file-in-data-directory.md) 加修订说明）。
  - 启动时丢弃 v1 多 Bot 存储 `<data>/bots` 中的隐藏 Agent
    （[`bot::legacy`](https://github.com/ait-app/ait/blob/d6a678d713644d9321d33f4e5dfee24cb754c48e/crates/bot/src/legacy.rs) 及 daemon 中的调用）。
  - 删除对应测试，CHANGELOG 写明需先经过一个 0.3.x 版本启动一次完成迁移。
- 计划在 **0.4.0 移除 OpenCode 1.x 支持**，只保留 2.0.25 及以上。删除前按当时的发布情况再确认一次
  （2026-11 npm 上 `opencode-ai` 的 latest 仍是 1.19.6）。
  删除 [`launcher.rs`](../../../crates/provider/opencode/src/launcher.rs) 的 1.x 分支
  （`agent`/`prompt` 旧配置键、关闭 question 工具、跳过启动锁）和 `supported` 的 1.x 判断，
  [`quota.rs`](../../../crates/provider/opencode/src/quota.rs) 的旧 `auth.json` 读取，
  [`observation.rs`](https://github.com/ait-app/ait/blob/d6a678d713644d9321d33f4e5dfee24cb754c48e/crates/provider/opencode/src/observation.rs) 只给 1.18 的只读补充观测，
  以及对应测试和“需要 1.x 或 2.x”的提示文字。
  给 [ADR-115](../../decisions/providers/adr-115-opencode-acp-provider.md)、
  [ADR-143](../../decisions/providers/adr-143-opencode-2-0-25-compatibility.md)、
  [ADR-159](../../decisions/providers/adr-159-opencode-acp-native-observation.md) 等记录 1.x 行为的 ADR 加修订说明。

## 发布前验收

- [ ] 用只有旧配置的项目完成迁移，核对新 Worktree 的脚本和访客写保护。
- [ ] 对照客户端允许清单和公开文档核对新 MCP 工具名，用新名称执行调用。
- [ ] 用支持范围内的客户端验证协议往返，覆盖旧取值的拒绝行为。
- [ ] 在数据副本上先启动支持迁移的 0.3.x，再升级，核对 Agent、记事本和 Bot 数据。发布说明写明中间版本要求。
- [ ] 核对 OpenCode 可安装版本，验证最低支持版本的启动、会话恢复和额度读取。
