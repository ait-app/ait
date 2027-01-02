# AGY 编排、原生子代理与 Orchestrator 完整支持

[0.3.3 发布记录](../../CHANGELOG.md#033---2026-12-01)已列出原生子代理、
Orchestrator 阶段、额度查询和 [`/btw`](../operations/btw.md#provider-接入)。
活动子项权限变更、迟到交接的显示顺序、并发身份隔离与重启、升级回退和 AGY 多端 UI 验收仍待完成或验证。
运行中的 Switchyard 会话不在测试或重启范围内。

## 必需能力

- AGY 支持 Ait 的 `/btw` 旁支问答；使用经过实测的原生 side-question 能力与既有生命周期，
  不另起 writer 并发接管主 conversation，取消旁支不得取消主任务。
- ACP 主通道负责轮次首条输入（含图片）、MCP、审批及轮次结算。主会话的[轮中插话](../decisions/providers/adr-1174-agy-harness-root-steering.md)
  与原生子会话观测、引导和停止使用[同进程扩展](../decisions/providers/adr-331-agy-owned-harness-observation.md)。
  插话可带文本附件和图片，必须沿用本轮配置。配置尚未就绪时保留排队输入。
  扩展默认开启，连接或观测失败时按[运行期规则](../decisions/providers/adr-1165-agy-harness-runtime-gating.md)降级。
  只读 SQLite／protobuf 可补恢复信息，不另起 writer 接管同一会话。
- AGY 实际调用 Ait provider 查询、创建、读取、活动、等待、引导和取消工具；会话 caller、Workspace、
  权限独立，覆盖恢复与 daemon 重启。原生子项继承根 MCP 身份时，保留真实授权 owner，不能凭标题或
  时间接近改挂 Ait 子树。
- 原生自身委托使用 invoke_subagent；指定 provider/model 或需要 Ait 生命周期时使用 Ait 工具。
  原生身份、递归父子关系、独立历史、状态与终态进入统一 registry；工具完成不等于子项完成。
- Orchestrator 按 execution ID、step indices、原始角色对及实际生成模型关联。实时流优先，恢复补录
  不重复事件和用量；worker 改写后的 planModel、PLANNER_RESPONSE 名称和助手文字均不能独立定角色。
- 主 Agent 能指定子代理能力与权限；区分创建前限制、请求配置、原生有效配置及生效时点。运行中修改
  单项权限必须经过其原生 harness，不能用修改全局权限代替。
- 委托前能查询目标 provider/model 对应额度池的总量单位、剩余、重置、近期消耗速度和新鲜度。
  模型共享额度池明确标注；原生未报告的绝对 token 总量和无法核验的模型关联返回未知。

## AGY 设计与验收责任

所有前端美学、设计、文案和交互变更须由 AGY 拍板并验收。已批准的规则：

- 模型菜单展示配置，保留 Orchestrator；双方配置可信时显示规划模型／执行模型，只在原生写入确认后
  开放编辑。只读区标题为“编排角色”，去除重复的“AGY 配置”说明，沿用菜单底色。运行事实单独显示
  阶段和已验证模型名称，失效显示阶段未知。
- 交接使用“转入执行／回到规划”，按原生执行身份去重，显示为左对齐的紧凑活动行。
  连续交接默认折叠为一行，可展开全部记录；正文、工具、思考和错误打断归组。旧历史使用相同展示投影，
  不删除原始事实，不使用全宽分隔线或大留白。迟到记录按原生顺序补录并保持滚动位置；不自造复核阶段，
  不增加子代理胶囊。这一修订由 AGY 于 2026-12-02 定稿。
- 原生和 Ait 子代理复用现有 registry、胶囊和控制组件。Shell 与辅助进程不增加胶囊；正式 Ait 子代理
  即使内部使用 headless 仍正常显示。
- 审批显示在实际请求者视图，子项显示等待输入；归属无法确认属于发布阻塞。复用组件、主题与响应式
  布局，不另建平行面板或颜色体系；Plan 权限模式与规划角色分别表述。

权限和额度新增交互需继续由 AGY 审定，不能把后端候选字段提前做成可用操作。

## 当前已知限制

- AGY 已验收合成数据的组件预览，见[后续修复验证](#后续修复验证2026-12-02)。
  完整应用的 Web、iOS／Android 和读屏验收仍缺记录。
- [原生交接用例](../../crates/provider/antigravity/src/harness/orchestration/handoffs/tests.rs)覆盖元数据迟到时多次交接的排序和去重。
  迟到的交接仍可能显示在 ACP 新阶段正文之后。按原生顺序插入交接并保持阅读位置的工作尚未完成。
- [AGY 1.6.2 实测](https://github.com/ait-app/ait/pull/1205)已覆盖主会话轮中插话、`/btw` 和子项发现与历史读取。
  AGY 1.6.4 已实测[命令执行中插话](https://github.com/ait-app/ait/pull/1264)、[等待 `schedule` 时图文插话和取消后续发](https://github.com/ait-app/ait/pull/1265)。
  这两版仍缺子项引导与停止、Orchestrator 阶段切换的实测记录。
- [先审批后提问](../operations/antigravity.md#提问)已在 AGY 1.6.4 配合本地模拟模型时验证。提问到达时撤回同一步骤未答审批仅有
  [合成帧用例](../../crates/provider/antigravity/src/acp/tests/questions.rs)，仍缺真实子代理提问和迟到答复的验收记录。
- [AGY 离线用例](../../crates/provider/antigravity/src/tests/mcp.rs)已覆盖模拟重启后重新绑定
  [会话令牌](../decisions/daemon/adr-1080-per-agent-mcp-tokens.md)。仍需在真实 daemon 重启前后核对各 Workspace
  并发委托时的调用者、权限和工具可用性，尤其是原生子项继承根身份的情况。升级回退仍待验收。
- [空闲回收](../decisions/providers/adr-1282-idle-acp-transport-release.md)后，下次输入会恢复原会话并重建同进程扩展。
  [AGY 1.6.4 离线探针](https://github.com/ait-app/ait/pull/1282)只验证了空会话关闭与恢复。
  需在有委托历史的会话中核对重连后的子树、权限和工具可用性，与 daemon 重启分开验收。
- AGY 1.5.15 原生子代理审批转发缺陷已在 1.5.16 修复；旧 daemon 的自动拒绝策略仍需通过更新 daemon
  才能修复。原生 CLI 升级不会替换已运行的旧进程。操作说明见[Antigravity](../operations/antigravity.md)。
- 本机 1.5.16 对指定 child 的 permissionPreset 更新明确返回
  `failed_precondition: conversation-scoped permissions are not enabled`。未找到正式启用入口；创建时
  define_subagent 的工具能力限制可用，但不能据此宣称活动子项审批模式可修改。
- [账号额度](../operations/antigravity.md#账号额度)改用 `agy usage`，已知低于 1.5.22 的版本跳过查询。
  原生响应提供共享池百分比，没有绝对 token 总量或精确 model ID 关联；不能把模型目录条目
  当作额度充足的证明。第三方模型额度耗尽不会使 Gemini 额度同步归零。

## 已取得的隔离证据（2026-12-01）

- 前端已通过类型检查及 134 项定向单测，协议 20 项与客户端审批 6 项测试通过。AGY 的 Web 构建
  请求当时被权限机制拒绝，未执行真实页面验收。
- 只读恢复通过已知原生数据库实测；恢复数据与实时流产生相同的交接 key、payload 和纳秒时间戳，
  同一映射器接续及重启后去重回归通过。没有启动模型或写入原生数据库。
- 实际 AgentManager／Timeline 验证子工具完成记录只写入子项一次，父会话正常完成。测试最初错误地
  使用 observed Agent ID 读取物理存储，已改用真实绑定的子项 scope；没有降低完成记录断言。
- `/btw` 原生禁工具 side-question 与标准 runner 的冻结上下文、两轮追问实测通过；每次使用独立
  auxiliary root，不恢复主 conversation，侧进程收尾后保留 Ait 问答历史。
- 自有 ACP 实测 define_subagent 三项工具开关为 false：子项实际目录不含 MCP、原生子代理调用、
  命令和写编辑工具；父项仍可调用只读 MCP。子项仍有部分资源、网络、消息、图像等原生工具，
  因此 EnableWriteTools=false 不能被称为“完全只读”或“无副作用”。
- 二号隔离 daemon 上六条委托路线均取得实际创建、父子身份、活动与完成证据；原生→原生首轮因
  等待审批超时失败，保留失败记录，后续独立新轮次补测成功。原生→Ait 保留真实授权 owner 作为
  Ait parent，原生工具返回的目标 Agent ID 已交叉核验，未按标题或时间改挂树。
- 真实图片输入测试在默认权限下提交纯红 PNG，原生模型识别为 RED，并保留输入图片的时间线记录。
- 账号额度二次采样在同一重置窗口内返回消耗速度；该速率是全账号观测，不声称仅来自本测试。
- AGY 1.5.16 原生子代理审批经 ACP 到达；只批准临时 workspace 内的 `pwd` 后完成。
- 同一父进程发现两个原生子项，能引导及取消一个；兄弟获批后完成，父会话继续。未重启活动会话。
- Orchestrator 原生 `exit_plan_mode` 后由执行模型写入、读取临时文件；新消息重新由规划模型生成。
  execution ID、step indices、原始模型对及生成模型已交叉核对。最小字段录制样本覆盖两次交接和去重，
  不含提示词、工具参数、签名或账号内容；该样本的回归通过不等于完整 UI 验收。
- 原生 child `cliSettings.agentMode=PLAN` 写入收到接纳回执，但后续有效权限没有证实变化；不能以此
  开放“立即修改子项权限”。同轮自动回审尚未取得真实证据。

测试覆盖率未测量（未请求）；已运行的定向测试和实时测试分别记录，完整发布门槛仍未满足。

## 后续修复验证（2026-12-02）

- 修复命令归属预检阻断 `/btw`：Provider 不参与原生命令归属且不支持目录查询时，v2 返回“不适用”，
  GUI 继续走既有旁支问答；真正的查询错误仍上报。运行时两项契约及输入框八项旁支回归通过。
- 连续阶段交接在展示投影中归组，保留原始记录和首项身份；正文、工具、思考与错误打断归组。
  本次编排、组件及文案单测 62 项、既有消息流回归 66 项通过。
- AGY 读取并通过深色中文的折叠态、展开态与模型菜单三张 PNG，Chromium 组件测试通过。
  这是生产组件的合成数据预览，Provider 图标使用替身，不代表完整应用端到端、真机或读屏验收。
  原有完整发布门槛及未覆盖项继续保留。

## 验收与发布门槛

以下是原计划的整体验收条件。六条委托路线已有隔离实测记录，其余各项仍需逐条核对真实证据。

1. 六条委托路线：AGY→原生、AGY→Ait、原生→原生、原生→Ait、Ait 创建的 AGY→原生、Ait→Ait。
2. 子树发现、独立历史、终态、引导与停止；停止一项不误停兄弟或父会话；并发 MCP 身份隔离、递归
   权限限制、恢复和重启后的工具可用。
3. Orchestrator 规划→执行→新用户消息返回规划，事实与原生字段一致、配置不变；同轮回审先真实触发，
   未触发分支只能注明 fixture，不声称端到端通过。
4. 图片、执行阶段及原生子代理审批；拒绝、取消、断线和迟到答复；schema 不匹配、迟到元数据、恢复
   补录、未知模型和用量去重。权限及额度状态不得误报。
5. AGY 完成桌面／窄屏 Web、iOS、Android，深浅主题、中英文、键盘、VoiceOver／TalkBack 和滚动稳定性
   验收；普通单模型、其他 Provider、Profile／Preset 和旧 host/client 定向回归。
6. 升级、活动会话处理和回退步骤验证完成。缺失接口、无法确认归属、故障降级或只有 fixture 均不能
   替代必需能力；未知原生权限功能不能以全局配置变更绕过。

测试归行为所属 crate；只运行改动和直接相关测试及适用的 npm run verify，不运行全 Rust workspace
测试或覆盖率。具体验证结果、版本、命令与未覆盖平台进入 PR；覆盖率未请求时标为未测量。
