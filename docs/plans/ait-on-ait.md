# 用 Ait 开发 Ait：产品缺口

本仓库已成为 Ait 的第一个客户：[`ait.json`](../../ait.json) 在新 Worktree 缺少 `target/` 时尝试写时复制，
`verify` 脚本把改动文件映射到格式、lint、受影响测试和文档检查，CI 调用同一个
[`scripts/verify.mjs`](../../scripts/verify.mjs)。

## 范围语义

| `--scope`        | 使用者       | Rust 测试范围             | UI 范围                |
| ---------------- | ------------ | ------------------------- | ---------------------- |
| `owners`（默认） | 本地         | 拥有改动文件的 crate      | 改动涉及的客户端或包   |
| `closure`        | Pull Request | 上述 crate 及其全部依赖方 | 只要涉及 UI 就运行全部 |
| `all`            | 推送 main    | 整个 workspace            | 全部                   |

各范围的 clippy 都覆盖依赖方，只编译不运行测试，因此本地仍遵守[仓库约定](../../AGENTS.md)的测试范围。

## 缺口

按对“任务到已验证合并”闭环的影响排序。

1. **本地脚本验证尚未关联 PR。** 脚本运行已有记录（提交、是否有未提交改动、结果、耗时、有界输出），
   Agent 可以带参数启动并等待结束，见 [ADR-229](../decisions/workspace/adr-229-workspace-script-runs.md)。
   [GitHub 评审页](../decisions/workspace/adr-1192-github-review.md)合并时已核对 PR 编号、URL 和头提交，提交变化后需要重新确认。
   [本地运行记录](../operations/workspace-automation.md#运行记录)只在 daemon 内存中，重启或归档即丢失。
   仍需决定如何保留验证结果、如何确认本地受测代码与待合并提交一致，以及是否将验证通过作为合并条件。
2. **其他工作树后端的缓存复用仍依赖项目脚本。** [LayerFS](../decisions/workspace/adr-1280-automatic-layerfs-build-cache-sharing.md) 已在工作树空闲后自动共享构建缓存，同仓库的新 LayerFS 工作树可直接继承，无需配置。
   [种子脚本](../../scripts/seed-worktree-target.mjs)保留已有的 `target/`。缺少该目录时，它仍需选择同卷、工具链匹配的来源，
   并清除工作区 crate 的指纹，避免误用其他分支的产物。其他后端是否允许项目声明缓存目录，以及来源选择和失效规则由谁负责，仍需决定。
3. **配置来源可能与分支不一致。** 分支缺少 `ait.json` 时，新 Worktree 会[从来源检出复制配置](../operations/workspace-automation.md#新-worktree-中的配置来源)，
   形成未跟踪文件，其中引用的脚本可能不存在。[项目设置](../../apps/mobile/src/screens/project-settings-screen.tsx)已能提示 `setup` 相对 HEAD 的未提交改动，
   仍无法据此判断目标分支是否自带配置。需决定是否停止复制、仅复制未提交的本地配置，或在列表中标明来源。
   [Super Workspace](../architecture/workspace.md#登记与生命周期) 的 setup 与 teardown 分别读取各成员检出中的配置，核对来源时应逐个成员检查。

已关闭：脚本输出捕获与读取、运行记录与等待、脚本参数（[ADR-229](../decisions/workspace/adr-229-workspace-script-runs.md)），
归档时运行 `teardown`（[ADR-230](../decisions/workspace/adr-230-worktree-teardown.md)），
`ait.json` 操作文档与 `AIT_*` 环境变量（[Workspace 自动化](../operations/workspace-automation.md)）。
本仓库的 `ait.json` 仍把 `verify` 输出重定向到 `.tmp/verify.log`，以兼容尚未升级的 daemon；
升级后可改为 `"command": "node scripts/verify.mjs \"$@\"", "acceptsArgs": true`。

## 尚未验证

- [移动端](../../apps/mobile/src/screens/workspace/scripts/use-workspace-script-actions.ts)对带 `runId` 的脚本已调用 `stopWorkspaceScript`，仅在没有 `runId` 时回退到终端接口。
  [菜单用例](../../apps/mobile/src/screens/workspace/scripts/workspace-scripts-menu-pages.test.tsx)覆盖受管脚本停止，重启用例仍模拟终端停止。
  用真实 daemon 从移动端停止和重启受管脚本，确认原进程组退出、收到停止状态后只启动一次。
- `sandboxed-worktree` 下的 Agent 运行 `verify`：Cargo 和 npm 需要写入 Worktree 之外的缓存，可能被拒绝。

GitHub Actions 上的实际运行已确认：2026-11-10 推送 main（`7d110395`）的 CI 运行成功。
