# 用 Ait 开发 Ait：产品缺口

本仓库已成为 Ait 的第一个客户：[`ait.json`](../../ait.json) 在新 Worktree 中克隆 `target/`，
`verify` 脚本把改动文件映射到格式、lint、受影响测试和文档检查，CI 调用同一个
[`scripts/verify.mjs`](../../scripts/verify.mjs)。以下四项仍待处理。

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
   [PR 面板](../decisions/workspace/adr-1089-pull-request-actions.md)合并时核对 PR 的 URL，同一 PR 的头提交仍可能变化。
   [本地运行记录](../operations/workspace-automation.md#脚本)只在 daemon 内存中，重启或归档即丢失。
   需决定如何持久化、如何确认验证覆盖了待合并的提交，以及是否作为合并门禁。
2. **没有构建缓存原语。** `AIT_SOURCE_CHECKOUT_PATH` 总指向主检出，而主检出常常最旧。
   [种子脚本](../../scripts/seed-worktree-target.mjs)自己遍历 `git worktree list`，比较工具链、卷和新旧，还要清除工作区 crate 的 fingerprint，
   否则 Cargo 可能把其他分支的产物当作最新。应在配置中声明缓存目录，由 daemon 选择来源并克隆；
   “来源兼容”的判定（工具链、卷、新旧）和失效规则依赖构建工具，需先决定 daemon 承担多少。
3. **配置来源可能与分支不一致。** 分支缺少 `ait.json` 时，新 Worktree 会[从来源检出复制配置](../operations/workspace-automation.md#新-worktree-中的配置来源)，
   形成未跟踪文件，其中引用的脚本可能不存在。仍需决定是否停止复制、仅复制未提交的本地配置，或在列表中标明来源。
   [Super Workspace](../architecture/workspace.md#登记与生命周期) 的 setup 与 teardown 分别读取各成员检出中的配置，核对来源时应逐个成员检查。
4. **移动端无法通过终端接口停止或重启脚本。** [移动端](../../apps/mobile/src/screens/workspace/scripts/use-workspace-script-actions.ts)将脚本的逻辑标识 `terminalId` 传给 `killTerminal`，无法停止脚本进程。
   [菜单测试](../../apps/mobile/src/screens/workspace/scripts/workspace-scripts-menu-pages.test.tsx)模拟了脚本已停止的状态。重启还要等 daemon 实际报告停止，才能再次启动。
   应改用 `workspace.script.stop.request`，或决定让脚本运行在真实终端中。验收时确认原进程组已退出，重启只启动一次。

已关闭：脚本输出捕获与读取、运行记录与等待、脚本参数（[ADR-229](../decisions/workspace/adr-229-workspace-script-runs.md)），
归档时运行 `teardown`（[ADR-230](../decisions/workspace/adr-230-worktree-teardown.md)），
`ait.json` 操作文档与 `AIT_*` 环境变量（[Workspace 自动化](../operations/workspace-automation.md)）。
本仓库的 `ait.json` 仍把 `verify` 输出重定向到 `.tmp/verify.log`，以兼容尚未升级的 daemon；
升级后可改为 `"command": "node scripts/verify.mjs \"$@\"", "acceptsArgs": true`。

## 尚未验证

- `sandboxed-worktree` 下的 Agent 运行 `verify`：Cargo 和 npm 需要写入 Worktree 之外的缓存，可能被拒绝。

GitHub Actions 上的实际运行已确认：2026-11-10 推送 main（`7d110395`）的 CI 运行成功。
