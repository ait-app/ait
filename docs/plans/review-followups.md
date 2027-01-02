# 审查遗留事项

三次代码审查和一次文档整理中确认、但尚未处理的条目。已修复的条目及其回归测试留在原清单：
[2026-11-02 与 2026-11-13 仓库审查](../archive/plans/repository-review-2026-11-02.md)、
[2026-11-03 daemon 审查](../archive/plans/daemon-review-2026-11-03.md)、
[2026-11-10 文档后续事项](../archive/plans/docs-followups-2026-11-10.md)。

下列条目保留触发条件和建议做法，实际影响仍需结合运行环境验证。
修复后从本页删除该项，修复与回归测试写进 PR 描述。

## 需要先确认

- [ ] **OpenCode（待确认）：恢复后的子会话通知可能使回合失败。**
      `reload` 在同一连接上加载子会话；回合中来自这些子会话的 `session/update` 只接受命令或
      配置更新，`usage_update` 等会使回合失败，子会话的权限请求在 `capture` 与 `poll_idle`
      中也会被拒绝。需先用真实 OpenCode 确认加载后是否会发送这些通知。
      2026-11-04：本机 OpenCode 为 2.0.32，早于 ADR-206 所需的子会话扩展版本，不能据此关闭该项。
      2026-11-10：本机 OpenCode 已升级到 2.2.5，晚于 ADR-206 引用的 2.1.4 子会话事件，版本不再是阻碍。
      [真实 CLI 用例](../../crates/provider/opencode/src/tests/installed/subagents.rs)在子项完成后恢复父会话并继续对话。
      [空闲重连用例](../../crates/provider/opencode/src/session/tests.rs)覆盖有活动子项时延后回收。仍需捕获
      [`reload`](../../crates/provider/opencode/src/session.rs) 后以子会话 ID 发来的更新或权限请求，区别于 `opencode/session/child_update`。

- [ ] **（待确认）被拒访客可能在下一次结果中被重新放行。**
      [Host](../../crates/api/src/shares.rs) 每次用中心的新结果替换 `book.denied`，被拒授权又已从发布的
      `visitors` 中移除。[现有用例](../../crates/api/src/shares/tests.rs)覆盖首次拒绝。需在分享仍有效时，
      核对下一次结果不再列出该访客后，中心是否仍为其路由会话，以及 Host 是否会再次准入。

## 2026-11-13 仓库审查

### 定时任务

- [ ] **定时任务的运行记录不会裁剪，文档可能超过存储上限后无法再写。**
      `crates/schedule/src/engine.rs` 只限制单个任务的运行数量（4096），不裁剪历史；一次运行最多
      保留 64 KiB 输出。所有任务共用一份[存储文档](../../crates/persistence/src/storage/schedule.rs)，结算写入超过 16 MiB 时返回 `Error::Conflict`。
      [结算重试](../../crates/schedule/src/service/tests/durability.rs)能处理暂时的写入失败，但不会缩减历史。持续超限时运行停在 `Running`，
      删除与更改执行目标受阻。暂停或修改提示词仍可在写入未超限时保存。
      建议：保存冲突时丢弃最旧的已结算运行（含输出）后重试一次。

- [ ] **一条损坏的定时任务记录会让 daemon 无法启动。**
      `Engine::open` 是全有或全无：提示超过 64 KiB、`maxRuns` 为 0、Agent id 不是 UUID 或
      时区无法解析的记录会让整个打开失败，错误经 `Schedules::spawn` 冒泡到 daemon 启动，
      此时 API 尚未起来，没有任何修复入口。
      建议：隔离这一条记录（标记为已结束）并保留其余记录。

### Provider 运行时与适配器

- [ ] **权限答复在追问失败时不会送达 Provider。**
      `crates/provider/runtime/src/service/agent_manager/controls.rs` 先解析追问、再把追问答复
      投递给 Provider，最后才调用 `respond_permission`。追问投递失败（队列忙、Provider 拒绝）
      时提前返回，Provider 永远收不到这次权限答复，Agent 会一直停在 `permission` 状态。
      建议：先答复 Provider，再投递追问；追问失败不应跳过答复。

- [ ] **lane 的阻塞任务异常退出时缺少清理。**
      [lane.rs](../../crates/provider/runtime/src/service/agent_execution/lane.rs) 在
      `spawn_blocking` 任务未能返回 `ExecutionState` 时直接退出循环，跳过 `close` 与路由释放，
      持久状态可能停在 `Running`。普通轮询错误会记录日志并继续运行。
      建议在任务异常退出时也能回收路由并核对原生会话状态。

- [ ] **`agent.items.close.request` 会吞掉归档失败。**
      `crates/provider/runtime/src/rpc/agent_runtime.rs` 用 `filter_map` 丢弃归档错误，答复里
      的 `agents` 列表因此可能短于请求的 id；调用方无法区分「没有可关闭的」和「关闭失败」。
      同一路径还直接使用请求里的原始 id，而目录查询支持前缀解析，短 id 会静默关闭不到任何东西。
      建议：先解析 id，再逐个报告失败。

- [ ] **归档后可能保留路由别名和历史标记。**
      [作用域查询](../../crates/provider/runtime/src/service/agent_execution/routing/mutation.rs)调用 `Owners::agent` 时会补入缺失的路由别名。
      若没有对应的 lane 执行清理，别名可能一直保留。
      [历史状态](../../crates/provider/runtime/src/service/agent_manager/execution.rs)已改为 `history_states`，
      包含完整加载标记和[分页读取状态](../../crates/provider/runtime/src/service/agent_manager/pagination.rs)。
      硬删除和会话回退会使历史状态失效，普通归档没有对应清理。
      建议让作用域查询只读，归档时清理内存中的历史状态，保留已落盘的 Timeline。

- [ ] **排队输入的 Agent 列表被截断在 1024 个。**
      `crates/provider/runtime/src/storage/timeline/inbox.rs` 的 `queued_agents` 用
      `ORDER BY agent LIMIT 1024`。[后台扫描](../../crates/provider/runtime/src/service/agent_execution/routing.rs)每次从头读取。
      如果前 1024 个 Agent 持续有排队输入，排在后面且没有活跃 lane 的 Agent 可能一直得不到唤醒。
      [会话启动重试](../decisions/providers/adr-1207-queued-input-start-retry-status.md)只处理已经尝试启动的输入，无法覆盖未被扫描到的 Agent。
      建议：对身份查询分页，或去掉该上限（它不读取提示正文）。

- [ ] **DSH 的 `cancel_turn` 在回合真正结束前就返回。**
      [DSH 原生会话](../../crates/provider/deepseek-harness/src/native/session.rs)收到 `session/cancel` 回执后仍需
      对应回合的 `turn/end` 才能正常结算。[取消用例](../../crates/provider/deepseek-harness/src/native/tests/session.rs)会补发该事件。
      [自主回合用例](../../crates/provider/deepseek-harness/src/native/tests/autonomous.rs)覆盖原生后台回合中止后撤回等待中的输入，
      同样提供了 `turn/end`。仍需覆盖只收到取消回执的情况。此时 `self.active` 可能一直保留，
      [排队输入触发的中断](../../crates/provider/runtime/src/service/agent_manager/delivery.rs)会因 `interruption_requested` 跳过重试，后续轮次无法启动。
      建议：在有界超时内等待回合结束，超时后清空 `self.active` 并给出取消事件。

- [ ] **ACP 未答复的权限请求被丢弃，却告诉宿主已经解决。**
      `crates/provider/native/src/acp_streaming.rs` 的 `settle` 把待答复的权限请求直接转成
      `PermissionResolved` 事件，没有给原生会话发送 ACP 答复；原生若在权限未决时中止了回合，
      它的请求 id 永远收不到答复。OpenCode 适配器发送 `cancelled` 才是正确做法。
      建议：结算前先撤回待答复的权限。

### 持久化

- [ ] **创建回执永不淘汰。**
      `crates/persistence/src/storage/creation.rs` 的 `put` 只写入不删除，回执随 daemon 存活时间单调增长。
      2026-11-27：回执已迁入 SQLite 并按 id 写入，原清单中“每次创建重写整个文件”不再成立；仍没有淘汰。
      建议：给回执加上淘汰策略，并在写入时顺带清理过期项。

## 2026-11-03 daemon 审查

- [ ] **等待循环没有整体超时。**
      [语音](../../bins/daemon/src/host/voice.rs)与[定时任务](../../bins/daemon/src/host/schedule.rs)仍可能无限期等待轮次结束。
      界面的“立即运行”已改为启动后应答。[任务本身与 MCP 的 `schedule_run`](../architecture/schedule.md#不变量与生命周期)仍可能一直等待用户回答。
      2026-11-04：保留已有取消令牌机制；还需明确语音与定时任务各自的上限、超时是否取消
      Agent 回合，以及用户可配置方式，不能以任意固定时限中断合法的长任务。

## 2026-11-10 文档整理

由执行整理的 Agent 对照源码提出，尚未经第二人核实。

- [ ] **四份现行规格未经熟悉该领域的人审阅。**
      [provider](../architecture/provider.md)、[workspace](../architecture/workspace.md)、
      [bot](../architecture/bot.md) 与[连接](../architecture/connection.md)各约 30 条不变量，由 Agent 逐条对照源码写成，
      只抽查过少数常量。在被当作权威之前需要逐份审阅。
- [ ] **ADR 元数据中的推断值。**
      仍需复核从 Git 历史推断的日期及所属路径。ADR-107 的导入规则与 ADR-116 的可见性规则适用于整个 crates 目录。
      [ADR-175](../decisions/clients/adr-175-android-play-gradle-release.md) 与
      [ADR-111](../decisions/daemon/adr-111-domain-values-and-server-protocol.md) 分别明确取代 ADR-172 和 ADR-038，保留这两项的 superseded 状态。
