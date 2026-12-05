---
id: ADR-956
status: accepted
date: 2026-12-05
paths:
  - crates/filesystem/src/files/local.rs
  - crates/filesystem/src/files/local/daemon_state.rs
---

# ADR-956：文件工具拒绝访问 daemon 数据目录

## 背景

文件工具（浏览、读写、订阅、搜索、新建、重命名、复制、删除）只把路径限制在请求的工作区根之内。
工作区根是家目录，或任何包含数据目录的祖先时，`local-api.token`、Bot 凭据、Timeline 数据库等 daemon
自身状态都落在可读范围内，任何能调用文件方法的客户端都能取走它们。Paseo 0.19.0（#11452）出于同样原因
禁止客户端访问 daemon 自己的状态目录。

## 决策

- `LocalFiles` 把数据目录解析为规范路径。请求路径解析符号链接之后若落在数据目录内，一律拒绝，
  错误为 `Access to daemon state is not allowed`；数据目录或其子目录也不能作为工作区根。
- 例外只有存放用户内容的 `worktrees/`（托管 worktree 的 checkout）与 `uploads/`（客户端上传的文件）。
- 删除、重命名、复制的目标若包含数据目录，同样拒绝，以免整体删掉 daemon 状态或把它复制到可读位置。
- 列目录与搜索跳过被拒绝的条目，不报错。

## 后果

- 规则在文件适配器内统一生效，新增文件方法只要经过同一作用域检查就自动受保护。
- 数据目录下新增需要让文件工具访问的用户内容时，必须显式加入例外列表并更新本 ADR。
- 指向数据目录的符号链接无法通过文件工具打开或删除，只能在本机处理。
