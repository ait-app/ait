# Google Play 内部测试与 CI 发布

[Release Ait](../../.github/workflows/release.yml) 的 `android-play` job 在每个稳定标签
发布时，于 GitHub 托管的 Ubuntu runner 上构建签名 AAB，并以 `completed` 状态提交到
Google Play 的内部测试轨道。包名固定为 `dev.ait.mobile`。构建和提交不调用 EAS，也不需要 `EXPO_TOKEN`。
移动端仍使用 Expo SDK；`expo prebuild` 只在 runner 本地生成 Android 工程。
设计见 [ADR-175](../decisions/clients/adr-175-android-play-gradle-release.md) 和
[ADR-234](../decisions/clients/adr-234-play-internal-in-release-workflow.md)。

AAB 不能直接安装。上传后，`android-apk` job 从 Play 下载 Google 签名的 universal APK，
附加到草稿 GitHub Release，见[站外 APK](#站外-apk)。

## 从 EAS 迁移

已有 Play 应用、测试者名单和服务账号可继续使用。迁移需要把原有上传 keystore 和
Play 服务账号 JSON 配置到 GitHub Secrets，并设置版本号基数。不要生成新的上传 key
来代替已经在 Play 登记的 key。iOS 已迁移到 Xcode Cloud；当前移动端 CI 不使用 EAS。
历史 `EXPO_TOKEN` 或 EAS 项目凭据是否仍被手动流程使用，应在清理前核实。

若原上传 keystore 只保存在 EAS，可在已登录 Expo 的终端一次性导出。
从仓库根目录执行以下命令，首次运行时 `npx` 会按需下载指定版本的 EAS CLI。

```bash
cd apps/mobile
npx eas-cli@28.5.0 credentials --platform android
```

选择 `dev.ait.mobile` 的现有 production / production-play 凭据，下载 keystore 并记录
alias 和密码。这只是凭据迁移；新 CI 无需登录 Expo。

## GitHub 配置

在仓库 Settings → Secrets and variables → Actions 添加以下 Secrets：

| Secret                             | 内容                                                            |
| ---------------------------------- | --------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`          | Play 已登记的上传 keystore 文件的 base64                        |
| `ANDROID_KEYSTORE_PASSWORD`        | keystore 密码                                                   |
| `ANDROID_KEY_ALIAS`                | 上传 key 的别名                                                 |
| `ANDROID_KEY_PASSWORD`             | key 密码；PKCS12 通常与 keystore 密码相同                       |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | 有 Ait 测试轨道发布权限的服务账号完整 JSON，原文而非 base64     |
| `ANDROID_GOOGLE_SERVICES_JSON`     | Firebase 中 `dev.ait.mobile` 应用的 `google-services.json` 原文 |

例如，在 macOS 上直接把文件传给 GitHub CLI，不将内容写入仓库或终端输出：

```bash
base64 < /absolute/path/upload.keystore | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64 --repo ait-app/ait
gh secret set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON --repo ait-app/ait < /absolute/path/play-service-account.json
gh secret set ANDROID_GOOGLE_SERVICES_JSON --repo ait-app/ait < /absolute/path/google-services.json
```

其余三个 Secrets 可在 GitHub 页面填写，或使用 `gh secret set NAME --repo ait-app/ait`
交互输入。keystore、密码与服务账号 JSON 不进入 Git、日志、聊天或 issue。
以上 Secrets 每次发布都需要；缺失时 job 失败，不回退 debug 签名。
`ANDROID_GOOGLE_SERVICES_JSON` 缺失的后果最隐蔽：缺少它的包能正常安装，但拿不到 FCM token，
后台推送永远无法送达。workflow 在 prebuild 后校验其中包含 `dev.ait.mobile`，
且 Gradle 应用了 Google services 插件，否则失败。它必须与 daemon／中心
`AIT_FCM_SERVICE_ACCOUNT_FILE` 属于同一个 Firebase 项目。

在 **Variables** 中配置 `ANDROID_PLAY_VERSION_CODE_BASE`：迁移时将它设置为
Play 历史最大 `versionCode`，后续保持不变。新应用可以不设置，默认为 `0`。
例如 Play 中已有最大值 `47`：

```bash
gh variable set ANDROID_PLAY_VERSION_CODE_BASE --repo ait-app/ait --body 47
```

版本号计算为：

```text
versionCode = ANDROID_PLAY_VERSION_CODE_BASE + GITHUB_RUN_NUMBER × 100 + GITHUB_RUN_ATTEMPT
```

运行编号取自 `release.yml`，其计数已超过此前独立工作流，切换后无需调整基数。
每次新运行及重跑均分配不同版本号，每个 run 最多支持 99 次 attempt，结果不得超过
Play 的 `2100000000` 上限。`versionName` 保持仓库版本不变。计数只写入 runner 生成的
`android/app/build.gradle`，不修改仓库、iOS 版本或 EAS 远端计数器。

## 首次配置 Play

1. 在 Play Console 创建 Ait 应用，并在内部测试的测试者页面配置名单。首个上传包的包名
   必须为 `dev.ait.mobile`。参见 [内部测试说明](https://support.google.com/googleplay/android-developer/answer/9845334)。
2. 在 Google Cloud 项目启用 **Google Play Android Developer API**，创建或复用发布服务
   账号，并取得 JSON 密钥。无需为此授予 Cloud 项目管理员权限，也无需关联 Play 开发者
   账号与 Cloud 项目。参见 [API 入门](https://developers.google.com/android-publisher/getting_started)。
3. 在 Play Console「用户和权限」邀请服务账号邮箱，只添加 Ait 应用，授予「查看应用信息」
   和「将应用发布到测试轨道」。CI 不维护测试者名单，无需管理员、财务或正式版发布权限。
4. 将服务账号 JSON 配置为上述 GitHub Secret。若旧 JSON 仅保存在 EAS 且无法取回，
   为同一服务账号创建新 JSON key；旧 EAS/iOS 凭据无需变更。
5. 对尚未通过 Console 初始化的应用，上传 action 会失败，因为它要求包名已存在于 Play。
   此时从该次运行的 `android-play-aab` artifact 下载 AAB，手动上传至内部测试草稿，
   按提示配置 Play App Signing 和首轮发布。已有 Play 版本的应用跳过此步。

CI 使用 [upload-google-play](https://github.com/r0adkll/upload-google-play) 直接调用 Play
Developer API，上传轨道固定为 `internal`，没有 production 或 internal sharing 入口。

## 发布时机

推送稳定标签 `vX.Y.Z` 或手动运行 `release.yml` 时，`android-play` job 都会构建并提交给
内部测试者，没有只构建或草稿选项。job 使用标签源码（或显式指定的 `source_commit`），并
检查标签版本与仓库版本一致。含 `-` 的预发布标签（如 `vX.Y.Z-beta.N`）不进入 Play。

手动重跑同一版本或旧标签同样会上传：新运行的 `versionCode` 更高，因此旧标签的构建会
成为内部测试的最新版本。只想修复桌面资产时，在原运行中重跑对应 job，不要重跑全部 job；
发布工具的修复必须用 `gh workflow run` 加载，这种重跑无法避开 Play 上传。

`android-play` 与桌面构建并行，不是 GitHub Release 的前置条件，且设置了
`continue-on-error`：Play 失败不会影响 Release 或整次运行的结论，因此需要查看该 job 的
状态和运行摘要。`ait-release` 编排会等整次运行结束，包括这个 job。

运行摘要记录源码 commit、版本、实际 `versionCode` 和构建结果。
`android-play-aab` artifact 保留 14 天，包含签名 `.aab`、`BUILD-INFO.json`、
从该 AAB 提取的 `mapping.txt` 和 `SHA256SUMS`。若 AGP 在 AAB 中提供 `r8.json`，也会
提取并纳入校验和；较旧 AGP 缺少此文件时，Play 使用映射文件或 DEX 特征评估优化情况。
下载解压后验证：

```bash
sha256sum --check SHA256SUMS
```

## 构建与签名

runner 执行 `npm ci` → `npm run build:ui-deps` → `expo prebuild --platform android --clean`
→ `gradlew :app:bundleRelease`。使用 Java 17、Node 26、`APP_VARIANT=production` 和
`AIT_ANDROID_HERMES_O0=1`。AGP 的 `android.injected.signing.*` 属性将 release 签名覆盖为
上传 keystore；构建结束始终清理临时 keystore。

发布只构建 `arm64-v8a,armeabi-v7a` 两种 ARM ABI，保留 APK 校验要求的 64 位和 32 位
设备支持，跳过 x86 模拟器架构。Gradle daemon 使用 6 GiB 最大堆和 1 GiB Metaspace，
通过单个 `-Dorg.gradle.jvmargs` 参数传入；Gradle worker 上限为 4。

runner 安装 ccache，React Native 的 application CMake 自动检测它，用于应用和
autolinked codegen 的 C/C++ 编译；独立 CMake 工程是否使用缓存取决于各依赖自身配置。
缓存目录为 `$RUNNER_TEMP/android-ccache`，上限 2 GB，通过编译器内容校验避免 NDK
安装时间变化导致失效。工作流恢复兼容缓存后清零统计，构建结束把命中统计写入 job 摘要；
即使 Gradle 失败，也保存已完成的编译，且保存发生在 Play 上传之前。

Gradle 和 ccache 都允许 tag 构建写入缓存。ccache key 按 runner 系统、架构、依赖锁文件
及运行次数区分，依赖变化时仍可回退并由 ccache 检查具体编译输入。
[GitHub 缓存作用域](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache)
只允许恢复当前 ref 或默认分支的缓存，不同 tag 不能直接共享。因此同 tag 重试可以复用缓存；
从默认分支发起的 `workflow_dispatch` 可为后续 tag 提供缓存，首次冷构建仍需完整编译。

提交前使用固定版本及 SHA-256 的 bundletool 检查结构与 manifest，使用 jarsigner 验证
上传签名，核对包名、版本、实际 `versionCode` 和非 debug 属性。校验通过后保留原始 AAB
字节并生成校验和，上传 action 只提交本次通过校验的那一个 AAB。

AAB 使用 **上传密钥** 签名，Google Play 安装包和站外 APK 都由 **Play App Signing 的应用签名密钥**
签名，两种凭据不同。

### R8 与 DEX 优化

`apps/mobile/app.config.js` 的 `expo-build-properties.android` 启用
`enableMinifyInReleaseBuilds` 和 `enableShrinkResourcesInReleaseBuilds`。
`with-android-release-optimization` 插件将生成工程的默认规则切换为
`proguard-android-optimize.txt`，保留应用和依赖自身的规则。不要手改生成的 Android 工程，
下次 `expo prebuild --clean` 会重新生成它。

Play CI 在 Gradle 构建前检查这两个开关、R8 full mode 和默认规则。缺少配置的旧标签会
在构建前失败，应使用包含这些配置的源码发布。构建后要求 AAB 自身包含有效的 R8
`BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map`；缺失或空映射会阻止
产物收集和 Play 上传。映射随原始 AAB 上传，并在 artifact 中另存，供崩溃还原使用。

PR CI 的 `test:mobile-release` 对安装的 Expo 模板实际运行配置插件，并验证 Play 产物
检查会拒绝缺失或损坏的映射。此检查不能代替 Release 真机验收：首次开启 R8 后，应先
通过内部测试验证冷启动、登录、主机连接、Agent 会话、通知和原生模块。
如需修复反射或 JNI 兼容性，只添加必要的保留规则，避免整包 `-keep` 或全局关闭优化。
实际 DEX 指标以新 AAB 的 Play Console 结果为准，不承诺固定混淆百分比。
参见 [DEX 指标](https://developer.android.com/google/play/vitals/code-optimization)和
[R8 配置](https://developer.android.com/topic/performance/app-optimization/enable-app-optimization)。

见 [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756)。

## 站外 APK

Play 处理完上传的 AAB 后，会用应用签名密钥生成 universal APK。`android-play` 提交成功后，
`android-apk` job 通过 Play Developer API 的 `generatedApks` 最多等待 15 分钟，下载该
`versionCode` 的 APK，检查包名、`versionName`、实际 `versionCode`、ARM 架构以及签名证书
与 Play 报告的一致。它等待 GitHub Release job 完成，把 `Ait-VERSION-android.apk` 附加到
**草稿** Release，并替换 `SHA256SUMS` 中对应的一行。

- Play 生成的 APK 可能含多个签名证书（v3.1 密钥轮换、v3.2 混合 PQC 签名等），另有 Play 的
  Source Stamp。`apksigner` 的签名者标签随 build-tools 版本变化，因此读取全部证书 SHA-256 行、
  排除 Source Stamp，并要求 Play 报告的证书在其中。
- 只重跑 `android-apk` job 即可重试 APK，不会重新构建或再次提交 Play。
- Release 已经正式发布时不再附加，只给出警告；重跑 Release job 会保留已附加的 APK。
- 该 job 设置 `continue-on-error`，APK 失败不影响 Release 或整次运行的结论。
- `ait-release` 等整次运行结束后才发布，因此 APK 会在发布前就位；它不镜像 APK 到 COS。
- 服务账号若因权限不足收到 403，在 Play Console 为它补充下载应用签名产物所需的权限后重跑。
- APK 与 `SHA256SUMS` 依次上传；若中途失败，重跑 `android-apk` job 恢复一致，再重跑其他 job。
- 0.1.x 的 GitHub APK 使用其他签名，已安装的用户需卸载后才能安装新 APK；此后 GitHub 与
  Google Play 安装的版本可以互相覆盖更新。

## 重试与验收

- 构建或校验失败：不会上传到 Play，修复后重跑。
- 上传权限或签名错误：检查服务账号的 Play 应用权限，以及 keystore 是否匹配 Play 登记的
  upload certificate。服务账号 JSON 用于 API 身份认证，不能替代签名 keystore。
- 应用仅允许草稿：下载本次 artifact 的 AAB，在 Console 手动完成首次发布，再重跑 job。
- 版本号已使用或低于已发布版本：检查迁移基数；不要降低它。较旧 run 在新 run 上传后
  重跑可能仍然版本过低，此时发布新的补丁版本，或对该标签重新运行 `release.yml`。
- 超时、取消或上传结果不明：先在 Play Console 按实际 `versionCode` 查明是否已接收，
  再决定是否重跑。重跑会重新构建并分配新版本号，不会自动复用旧 AAB。
- 只重跑 Android：在运行页面重跑 `android-play` job，或执行
  `gh run rerun <run-id> --repo ait-app/ait --job <job-id>`。

Gradle 构建最多 120 分钟，上传最多 30 分钟，整个 job 最多 150 分钟；Play 各次提交串行。
在 Console 发布内部测试后，用测试者账号打开 opt-in 链接并从 Google Play 安装。
检查冷启动、浏览器登录返回、主机连接、消息收发和会话恢复，记录设备、Android 版本及
`versionCode`。Google 签名版本无法覆盖 0.1.x 的 GitHub APK，应先处理需要保留的本地数据。

个人账号后续申请正式发布的测试要求见
[Google 官方说明](https://support.google.com/googleplay/android-developer/answer/14151465)。
本流程只覆盖内部测试；Android SDK 构建和 Play 真机验收需在配置凭据后实际运行。
