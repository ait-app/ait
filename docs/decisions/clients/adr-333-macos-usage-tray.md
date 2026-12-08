---
id: ADR-333
status: accepted
date: 2026-12-02
amends:
  - clients/adr-223-desktop-workspace-windows.md
paths:
  - apps/desktop
  - apps/mobile/src/desktop
---

# ADR-333：macOS 套餐状态栏与 WidgetKit 快照

## 背景

用户需要不打开工作区就能查看所有在线设备上的套餐额度，并把关注的套餐放在桌面。
套餐百分比不是可累加的调用账本。同一账号可能出现在多台设备，不能将这些百分比相加。

## 决策

主进程拥有状态栏和专用额度面板；通过应用 origin 检查的最早存活窗口复用已有 Host 连接读取
`provider.usage.list`，其他窗口不重复采集。只传递经校验的展示字段，不传凭据、账号标签、原始错误
或对话。发布 IPC 仅接受应用顶层 frame；面板有独立 sandbox preload，只能读快照和发起固定的操作。

macOS 关闭最后一个应用窗口时隐藏保活，连接和后台刷新继续；显式退出仍走既有生命周期。
采集窗口销毁后由剩余最早窗口接管。菜单栏只显示 Ait 图标，不用某个套餐的百分比代表所有设备。
面板按稳定 Host/Provider 身份持久保存供 Widget 展示的固定项；固定设备离线
时不静默换成另一套餐。

原生 Swift 仅实现 WidgetKit 所需的系统适配、视图与快照读写，不改变 Rust 业务实现语言。
主进程经签名桥把脱敏 JSON 原子写入 Team ID 限定的 App Group；同团队签名、启用沙箱的 Widget
扩展只读该快照，不持有凭据，不直接连网。主程序、桥、扩展一并打包；扩展单独签名，不能继承
Electron 的通用 helper 权限。使用 Team ID 前缀的 macOS App Group，不向用户要求独立 Open API Key。

Widget 按系统时间线调度刷新，不能承诺实时。快照和重置窗口失效时显示未知／需要更新，
不以旧数字冒充当前额度。小号跟随固定项，中号显示固定项及另一套餐；点击经 `ait://usage` 打开面板。

## 后果

关闭最后窗口会保留 renderer 的内存和连接。Ait 退出后 Widget 不独立更新；恢复应用后继续读取。
菜单栏开发不依赖签名，Widget 注册与 App Group 访问的最终验收需要有效 Apple 签名及 macOS 14+。
中心 Open API 已提供相同类别的套餐快照，但独立 API Key 与桌面登录不同；现有登录用户继续复用
Host RPC，不引入第二套凭据管理。具体语义见 [Provider 规格](../../architecture/provider.md#账号用量)，
打包与验收见 [Apple 构建说明](../../operations/apple-builds.md#桌面-widget)。
