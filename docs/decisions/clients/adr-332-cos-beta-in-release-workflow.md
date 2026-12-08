---
id: ADR-332
status: accepted
date: 2026-12-02
amends:
  - clients/adr-165-macos-ait-server-updates.md
  - clients/adr-236-google-signed-apk-release-asset.md
paths:
  - .github/workflows
  - scripts/cos-release.mjs
  - apps/desktop/src/features/app-update-mirror.ts
---

# ADR-332：Release 工作流镜像 COS 并更新 beta 通道

- 后续修订：[ADR-334](adr-334-cos-upload-workflow.md) 把 `cos-beta` job 移到独立的 `cos-upload.yml` 工作流，由 `release.yml` 启动。

## 背景

[ADR-165](adr-165-macos-ait-server-updates.md) 把 COS 镜像与 `latest-macos.json` 交给 ait-realease
发布编排。工作流成功后，维护者还要在持有 COS 密钥的本机运行一次编排，国内下载和 macOS beta
通道才会出现新版本；该编排仓库不公开，无法由 CI 直接调用。
[ADR-236](adr-236-google-signed-apk-release-asset.md) 记录的“`ait-release` 不镜像 APK 到 COS”
也已不是现状。维护者决定由工作流自己完成 COS 的 beta 分发。

## 决策

- `release.yml` 增加最后一个 job `cos-beta`，由 `scripts/cos-release.mjs` 执行，只处理稳定标签。
- 文件取自本次 GitHub Release 本身并按其 `SHA256SUMS` 校验：DMG、ZIP、两份 blockmap、
  两个独立 daemon 归档，以及 Release 已附带时的 Google 签名 APK。对象路径、响应头和元数据
  与 ait-realease 相同，编排重跑时会复用这些对象，两个入口可以互为补救。
- `v<version>/` 下的对象不可覆盖：同名对象的大小或 SHA-256 不同时保留原对象并失败；
  桶启用或暂停版本控制时拒绝上传，因为此时 COS 不保证防覆盖头生效。
- 全部桌面文件匿名可下载后，才改写 `latest-macos.json` 的 `channels.beta`。稳定版本、
  手动下载入口和 `channels.latest` 保持原值，也不把 beta 回退到更旧的版本；
  稳定通道推广仍由 ait-realease 的 `promote` 负责。APK 在清单之后镜像，失败不影响 beta 通道。
- `cos-beta` 等待 `android-apk` 结束但不要求它成功，不进入其它 job 的 `needs`，并设置
  `continue-on-error`：ait-realease 在整次运行不成功时停止，COS 故障不能阻塞 GitHub 发布。
- GitHub Secrets 新增 `COS_SECRET_ID` 和 `COS_SECRET_KEY`，只暴露给上传步骤。读取草稿
  Release 需要 `contents: write`；安装依赖时不运行包脚本，脚本自行签名请求，不引入 COS SDK。
- `latest-macos.json` 是读出、修改再写回，job 级并发组让不同标签的更新串行。
- macOS 客户端把 COS 当作下载的后备：经 AIT Server 文件路由的更新下载失败后，用同一份清单
  直接从 `download.aitapp.cn/v<version>/` 再下载一次，摘要校验不变。ADR-165 中由服务端
  `307` 选择镜像的首次下载保持不变；Linux 和 Windows 的安装包不在 COS，不参与。

## 后果

稳定版构建完成后，国内镜像和 beta 通道无需本机操作即可更新。beta 指针更新时 GitHub Release
通常仍是草稿，而 AIT Server 把境外已知地区的下载跳转到 GitHub。带有后备下载的客户端此时改从
COS 取得同一文件；更早的客户端在正式发布前下载更新会得到 404，因此草稿仍应尽快转为正式发布。
客户端因此内置了 COS 下载域名，更换域名时旧客户端只剩服务端路由。整次运行多等待 Play 处理和
APK 附加的时间。

公开仓库的 GitHub 多保存一份 COS 写入密钥，其 CAM 策略应只允许版本目录上传和
`latest-macos.json` 读写。同版本重建不能替换 COS 上已有的文件，`cos-beta` 会失败并保留
原对象。操作步骤见[发布指南](../../operations/releasing.md#cos-镜像与-beta-通道)。
