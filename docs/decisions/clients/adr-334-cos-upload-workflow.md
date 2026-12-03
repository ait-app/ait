---
id: ADR-334
status: accepted
date: 2026-12-03
amends:
  - clients/adr-332-cos-beta-in-release-workflow.md
paths:
  - .github/workflows
---

# ADR-334：COS 上传拆分为独立工作流

## 背景

[ADR-332](adr-332-cos-beta-in-release-workflow.md) 把 COS 镜像放在 `release.yml` 的最后一个 job
`cos-beta`。整次发布运行因此要等上传结束，COS 写入密钥留在构建工作流里；该 job 设置了
`continue-on-error`，失败时运行仍显示成功。补救只能重跑原运行中的 job，沿用旧的工作流提交，
且受 GitHub 重跑期限限制；重新触发同一标签则会重建桌面并再次提交移动端。
维护者决定把 COS 上传移出主发布工作流。

## 决策

- 新增 `cos-upload.yml`（Upload Release to COS），只有 `workflow_dispatch` 一个入口，输入一个
  稳定标签。它承接 ADR-332 的 `cos-beta` job：文件来源与校验、版本目录不可覆盖、beta 指针规则、
  密钥只暴露给上传步骤、并发组 `release-cos-manifest` 都不变。其它标签在第一步被拒绝。
- `release.yml` 不再读取 COS 密钥，也不运行 `cos-release.mjs`。它的最后一个 job `cos-upload`
  在 Release job 成功、`android-apk` 结束后，用本次运行的 ref 启动上传工作流并传入标签。
  该 job 只有 `actions: write`，仍设置 `continue-on-error`，不进入其它 job 的 `needs`。
- 用 `workflow_dispatch` 而不是 `workflow_run` 衔接：标签作为输入显式传入，上传与发布运行使用
  同一 ref 的工作流文件和工具，手动补做与自动启动走同一条路径。`workflow_run` 只使用默认分支的
  工作流文件，也拿不到手动发布运行输入的标签。
- 上传工作流不设置 `continue-on-error`，分发失败就是该运行失败。运行名包含标签，便于按标签查找。

## 后果

发布运行启动上传后即结束，不再等待 COS；COS 的结果在 `Upload Release to COS` 的运行里。
对已有 Release 补做分发不需要重建：`gh workflow run cos-upload.yml --ref main -f tag=vX.Y.Z`
使用所选 ref 的工具，不受重跑期限限制。发布工作流多出一个持有 `actions: write` 的 job。

ait-realease 此前等待整次发布运行，并按 job 名读取 `cos-beta` 的结论、给出 `gh run rerun --job`
提示，稳定推广前只检查运行中的 `release.yml`。拆分后它需要改为查找并等待同一标签的上传运行，
否则会在上传完成前复核 COS，或与上传运行同时改写 `latest-macos.json`。
操作步骤见[发布指南](../../operations/releasing.md#cos-镜像与-beta-通道)。
