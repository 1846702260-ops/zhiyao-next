# 知遥（ZY）iOS 构建与交付说明

E 侧（iOS 原生标识与打包）。本文件是**最小、独立、可审核**的手动构建方案，复用原版
`tooling/ios` 既有路径，不引入新的构建系统、不启用任何上游/发布/定时工作流。

## 0. 改了什么（相对固定基线 `d8eb914`）

只改 iOS 原生标识，**不碰产品功能、不碰 Dart（D 侧）、不碰 URL scheme/MethodChannel 契约**：

| 项 | 原值 | 知遥值 |
| --- | --- | --- |
| 主 Bundle ID | `io.github.ccch1mneyyy.dshgo` | `ai.chimneys.zhiyao` |
| 四个扩展 ID | `…dshgo.{ShareExtension,CompanionWidget,PhoneRunner,RunnerTests}` | `ai.chimneys.zhiyao.{同名}`（均以主 id 开头） |
| App Group | `group.io.github.ccch1mneyyy.dshgo` | `group.ai.chimneys.zhiyao` |
| Keychain companion | `$(AppIdentifierPrefix)…dshgo.companion-widget` | `$(AppIdentifierPrefix)ai.chimneys.zhiyao.companion-widget` |
| 显示名 | `DSH Go` | `知遥` |
| CFBundleName | `dsh_app` | `zhiyao` |
| 用户可见文案（iOS 原生硬编码） | `DSH Go`（20 文件 46 处） | 中文句内 `知遥` / 英文句 `ZhiYao` |
| 图标（4 套 appiconset + 4 套 launch） | 原作者鲸鱼 | 原创占位"知遥"（待主人正式素材替换） |

**保留不动（跨 D 契约 / 内部能力）**：URL scheme `dshgo`（Dart 20+ 文件共用深链）、
MethodChannel `dsh/…`、MIME `application/vnd.dshgo+json`、文件扩展名 `.dshgo`、
框架内部 id 命名空间以外的产物名。门禁见 `tooling/ios/check-brand.py`（**32 项**断言）。

**文案分工（避免 D/E 同时改同一处）**：Dart/ARB 侧文案归 D；`app/ios` 原生硬编码文案归 E。
取值规则与 D 的 ARB 保持一致 —— 中文语境 `知遥`、英文语境 `ZhiYao`。`Localizable.strings`
的 key 已随 Swift 调用点同步改（`"ZhiYao is working"` / `"Ask ZhiYao"` / `"Ask ZhiYao ${text}"`），
否则运行时取不到译文、只会回落英文 key。
保留 `DSH` 一词（引擎/协议名，如权限说明"Connects to DSH hosts"），只改品牌名 `DSH Go`。

> 图标是**临时占位**：主人将亲自提供正式图标与启动动画；本方案保留 `Assets.xcassets`
> 的替换入口（四个 `*.appiconset` 各一张 1024 PNG，替换即生效）。

## 1. 前置（macOS）

- macOS + Xcode 26（CI 用 26.6）；`xcode-select --install` 后确认 `xcodebuild -version`
- Flutter 3.47.x（`flutter --version`）
- Python 3.11+（`prepare-engine.sh` 要求）
- 首次出包需网络（下载固定 NodeMobile / runtime 组合，`prepare-engine.sh` 自带 SHA256 校验）

## 2. 一条命令

```sh
tooling/ios/zhiyao-build.sh
```

它按顺序做：

1. `check-brand.py` —— 静态品牌门禁（32 项；不过就不往下走）
2. `prepare-engine.sh` —— 固定 NodeMobile 24.22.1 + runtime.zip + native addons（带 SHA256）
3. `flutter pub get`
4. `check-archive.sh` —— `xcodebuild archive`（Release、no-codesign）+ 产物内部校验 + 打 `Payload` 成 IPA
5. 收产物为人名：`build/zhiyao/ZhiYao-unsigned.ipa` + `.sha256` + `archive-info.txt`

任意平台（含 Linux）可只跑门禁：`tooling/ios/zhiyao-build.sh --gate-only`。

## 3. 产物

```
build/zhiyao/
├── ZhiYao-unsigned.ipa          # 未签名 IPA（≈10–13MB，随全量运行时）
├── ZhiYao-unsigned.ipa.sha256   # shasum -a 256
├── archive-info.txt             # 构建时间/主机/大小/sha/顶层结构
├── brand-gate.json              # 32 项品牌一致性结果
└── runner-tmp/Runner.xcarchive  # 中间归档（可删）
```

**未签名**：LiveContainer / SideStore / AltStore 或 Xcode 仍需按各自证书重签后再装；
真机核心流程（启动 / 模型对话 / 工具 / 伙伴入口）需在真机实测，不能以模拟器等同真机。

## 4. 签名与 App Group 的现实约束

`app/ios/README.md` 已给出口径，这里重申并具体到知遥：

- 免费 Apple 账号（Personal Team）每次签名 7 天、最多 3 台设备、不能用推送。
- **App Group** 在免费账号能否注册未实测。若不能：主 app 仍可运行，`ShareExtension`
  （分享入口）与跨扩展共享会不可用 —— 这属"能力降级"，不是"编译失败"。按任务书
  "不能用破坏扩展能力换取编译通过"，本方案**保留** ShareExtension 与三份 entitlements，
  是否在免费签名下去掉分享入口由主人按实际签名结果决定，不在此擅自裁剪。
- 若 Bundle ID 被占用：三处要一起改（两个 app target 的 `PRODUCT_BUNDLE_IDENTIFIER`、
  对应 entitlements 的 App Group、`ShareInbox.swift` 的 `group`）；`check-brand.py` 会兜住。

## 4b. 可审核：文案替换的完整台账

`tooling/ios/_apply-brand-strings.py` 是**一次性**替换脚本，保留在库内是为审计：
它把 46 处替换逐条写成 `(文件, 原文, 新文, 期望次数)`，任何一处没按预期命中就整体
不写入并报错。复核时不必读 diff 猜意图，直接看这张表即可。它**不参与构建**，也不被
`zhiyao-build.sh` 调用。

## 5. 不擅自做 / 未验证

- 不启用仓库 Actions、不云构建、不付费外呼（任务书硬约束）。
- 本机（Linux）**无 Xcode，未编译**：`swift` 仅做语法/一致性静态检查；真实编译与归档只能
  在 macOS 上由上面脚本完成。
- 图标未经 `actool` 编译、`Assets.car` 与 `CFBundleIcons` 只在真实产物里成立。
- 真机签名 / LiveContainer 导入 / 真机核心流程：`未验`，需 macOS + 设备。
