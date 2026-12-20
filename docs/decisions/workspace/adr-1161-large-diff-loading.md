---
id: ADR-1161
status: accepted
date: 2026-12-20
amends:
  - workspace/adr-071-checkout-diff-syntax-highlighting.md
paths:
  - crates/filesystem
---

# ADR-1161：大 Diff 批量读取快照、按文件复用，超预算时按文件降级

## 背景

[ADR-071](adr-071-checkout-diff-syntax-highlighting.md) 让 checkout adapter 为每个文件分别
`git show` 比较两侧的完整快照，再逐个文件解析；快照缓存最多 32 项。新增的
`checkout_diff` benchmark（`cargo bench -p filesystem --bench checkout_diff`）显示：

- 一个 Git 子进程的启动加上 `run_bounded` 的轮询等待是每个文件的主要耗时，150 个文件就要几十秒。
- 超过 32 个文件后缓存每轮都被挤掉，订阅每 200 ms 的轮询都把全部快照重新读取、解析一遍，
  并在此期间占住 Checkout 锁，前台的状态和 Diff 请求只能排队。
- 编码超过输出预算的快照要先完成全部高亮，再去掉 token、最后整体清空为 `diffTooLarge`，
  所以“慢”和“直接拒绝”常常同时出现。未跟踪文件每轮每个文件一个 `git diff --no-index` 进程。

## 决策

- 一次 Diff 的全部已提交快照由两个 `git cat-file` 进程读取：`--batch-check` 把 `rev:path`
  解析成完整对象名与大小，`--batch` 只读取不超过 1 MiB 且尚未缓存的 blob。快照缓存改以对象名为键，
  不同提交中的同一内容共用一项。各文件的解析在同一个阻塞任务内用至多 8 个 scoped 线程并行。
- adapter 记住每个文件解析与高亮后的结果，键为 cwd、旧侧不可变 revision、新侧 revision
  （工作树为空）与该文件的 patch 文本。patch 外的行就是旧侧快照的内容，因此键相同时 token 仍然有效；
  轮询只处理 patch 变化的文件。备忘录按最近使用淘汰，约 32 MiB。
- 未跟踪文件的 patch 并行生成；文件的大小、修改时间（Unix 上还有 inode 与 ctime）不变且读取时
  修改时间已早于 2 秒，就复用上一次的 patch。文件数和原始输出上限不变。
- 所有行文本的两倍超过输出预算时跳过高亮：token 会重复每行文本，这样的快照必然要去掉 token。
- RPC 预算检查的前两步不变：整体超预算先去掉 token。去掉后仍超预算时，从最大的文件开始把 hunks
  换成既有的 `too_large` 状态，保留路径与增删统计，直到快照能放进预算；只有文件列表本身就超预算时
  才清空文件并返回 `diffTooLarge`。此条取代 ADR-071 中“完整快照仍超预算时清空文件内容”。

## 后果

协议不变，客户端已有的单文件 `too_large` 提示覆盖新的降级结果：过大的快照仍能浏览大多数文件，
被折叠的是最大的那些。首次加载的成本降为少量 Git 进程加并行解析，未变化的轮询不再读取快照或解析。
备忘录与未跟踪缓存使 adapter 常驻内存增加，上限分别约 32 MiB 和 16 MiB。工作树模式下
`ignoreWhitespace` 掩盖的空白变化不进入键，相关行的 token 由逐行一致性检查兜底。
