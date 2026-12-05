---
id: ADR-342
status: accepted
date: 2026-12-05
paths:
    - crates/filesystem/src/git/local/worktrees.rs
    - crates/filesystem/src/git/local/worktrees/include.rs
---

# ADR-342：新建 worktree 按 `.worktreeinclude` 复制被忽略的本地文件

## 背景

托管 worktree 只有 Git 跟踪的文件，`.env` 这类被忽略的本地文件不会出现，用户只能手动复制，
或在 setup 里写复制脚本；而 setup 和 Agent 首次启动时往往已经需要它们。Paseo 0.15.0 引入
`.worktreeinclude`，0.19.0 又禁止 fork PR 的 worktree 复制本地文件，因为 fork 的代码未经审查，
setup 或 Agent 一运行就能读走密钥。

## 决策

1. 源 checkout 根目录的 `.worktreeinclude` 用 gitignore 语法选文件；只有 Git 在源 checkout 中忽略的
   文件可被复制，跟踪文件和未被忽略的未跟踪文件都不复制。被整体忽略的目录（如 `node_modules/`）
   只在某条规则写到该目录或其中路径时才遍历；裸名字（如 `.env`）不进入被忽略的目录。
2. 复制在 `LocalManagedWorktrees::create` 中、`git worktree add` 之后同步完成，早于 Workspace 登记、
   setup、终端和首个 Agent 启动；之后不再同步。目标已存在的文件保留不覆盖。
3. 目标路径的上级目录中出现符号链接或非目录时创建失败并移除新 worktree，避免被跟踪的符号链接把写入
   引到 worktree 之外。源中的符号链接按其指向的常规文件复制，被整体复制的目录中的符号链接目录不进入。
4. 带 `untrusted_repository` 的变更请求（fork PR）不复制。恢复归档 worktree 也不复制：适配器拿不到
   该 worktree 是否来自 fork，信任记录只在 Workspace 记录中。

## 后果

- 复制逻辑只在 filesystem 适配器内，不新增端口或协议字段；没有 `.worktreeinclude` 时只多一次文件读取。
- 有 `.worktreeinclude` 时多一次 `git status --ignored=matching`，其输出上限 16 MiB。
- 恢复的 worktree 需要用户重新放入本地文件，或由 setup 准备。
