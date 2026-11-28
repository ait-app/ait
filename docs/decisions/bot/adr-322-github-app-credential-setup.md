---
id: ADR-322
status: accepted
date: 2026-11-29
amends:
  - bot/adr-321-github-app-review-channel.md
paths:
  - apps/mobile/src/bots/github-channel-form.tsx
  - bins/daemon/src/host/bot.rs
  - crates/bot/src/channels/github
  - crates/persistence/src/storage/bot.rs
  - packages/protocol/src/bot
---

# ADR-322：GitHub App 私钥导入与安装发现

## 背景

ADR-321 的环境变量配置需要操作者管理 daemon 的启动环境，并手动查找 GitHub 安装 ID。Desktop
内置 daemon 使用受限环境，常规 Channel 配置因此需要独立的启动流程。

## 决策

支持 `bot.channel.github.configure.request` 的 Host 接受所有者提交的 Client ID 和上传或粘贴的
RSA PEM。Host 用 Client ID 签 GitHub App JWT，并逐个查询绑定仓库的安装。所有仓库必须属于同一个
安装。签发 installation token 和校验 webhook 时继续使用查得的数字 Installation ID。

Host 在独立的私有凭据目录保存 PEM。每次换钥产生独立版本，确认新的 Channel 记录持久化后回收旧
版本。Channel 只保存限制在本 Channel 内的引用。PEM 不出现在 RPC 响应、Bot catalog 或 center
端点签发请求中。删除 Channel 时回收其私钥文件。

## 后果

现有 App ID 和环境变量引用继续生效。新版表单打开旧 Channel 时可以沿用原凭据，也可以替换为导入的
PEM。旧 Host 使用原有表单。已绑定的安装身份保持稳定，另一个安装需要另建 Channel。
