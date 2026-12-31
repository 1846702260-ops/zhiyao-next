# 知遥（ZY）iOS 构建与交付说明

E 侧（iOS 原生标识与打包）。本文件是**最小、独立、可审核**的手动构建方案，复用原版
`tooling/ios` 既有路径，不引入新的构建系统、不启用任何上游/发布/定时工作流。

## 0. 改了什么（相对固定基线 `d8eb914`）

只改 iOS 原生标识，**不碰产品功能、不碰 Dart（D 侧）、不碰 URL scheme/MethodChannel 契约**：

| 项 | 原值 | 知遥值 |
| --- | --- | --- |
| 主 Bundle ID | `io.github.ccch1mneyyy.dshgo` | `io.github.1846702260-ops.zhiyao` |
| 四个扩展 ID | `…dshgo.{ShareExtension,CompanionWidget,PhoneRunner,RunnerTests}` | `io.github.1846702260-ops.zhiyao.{同名}`（均以主 id 开头） |
| App Group | `group.io.github.ccch1mneyyy.dshgo` | `group.io.github.1846702260-ops.zhiyao` |
| Keychain companion | `$(AppIdentifierPrefix)…dshgo.companion-widget` | `$(AppIdentifierPrefix)io.github.1846702260-ops.zhiyao.companion-widget` |
| 显示名（默认） | `DSH Go` | `ZhiYao` |
| 显示名（zh-Hans） | `DSH Go` | `知遥`（`zh-Hans.lproj/InfoPlist.strings` 覆盖） |
| 扩展显示名 | `DSH Go` | `知遥`（扩展没有注册任何 lproj 资源，只能单一值） |
| CFBundleName | `dsh_app` | `zhiyao` |
| 用户可见文案（iOS 原生硬编码） | `DSH Go`（20 文件 46 处） | 中文句内 `知遥` / 英文句 `ZhiYao` |
| 图标（4 套 appiconset + 4 套 launch） | 原作者鲸鱼 | 原创占位"知遥"（待主人正式素材替换） |

**命名空间为什么是 `io.github.1846702260-ops`**：按 #132 `7563233103` 裁决，不采用
`ai.chimneys`（我们不拥有该域名），因此用**不声称拥有域名**的 GitHub owner 形式。
它不是注册域名，只是反 DNS 风格的唯一前缀。

**显示名方案 B**（同裁决）：`Info.plist` 默认 `ZhiYao`，中文环境由
`Runner/zh-Hans.lproj/InfoPlist.strings` 的 `"CFBundleDisplayName" = "知遥";` 覆盖。
该文件本来就在 pbxproj 里注册过（`PBXFileReference`，`zh-Hans.lproj/InfoPlist.strings`），
加一条 key 即可，不需要改工程结构。

> 扩展（ShareExtension / CompanionWidget）**没有**任何 `*.lproj` 资源注册，也没注册
> `InfoPlist.strings`。给它们加本地化要动 pbxproj 的 `PBXVariantGroup` + `Resources`
> 阶段，本机无法编译验证，手写错误会直接让构建失败 —— 故扩展保持单一值 `知遥`。
> 结果：中文环境下主 app 与扩展都显示"知遥"（一致）；英文环境下主 app 显示 `ZhiYao`、
> 扩展仍显示"知遥"（已知差异，如实登记，不假称已本地化）。

**保留不动（跨 D 契约 / 内部能力）**：URL scheme `dshgo`（Dart 20+ 文件共用深链）、
MethodChannel `dsh/…`、MIME `application/vnd.dshgo+json`、文件扩展名 `.dshgo`。
门禁见 `tooling/ios/check-brand.py`（**32 项**断言）。

**文案分工（避免 D/E 同时改同一处）**：Dart/ARB 侧文案归 D；`app/ios` 原生硬编码文案归 E。
取值规则与 D 的 ARB 一致 —— 中文语境 `知遥`、英文语境 `ZhiYao`。`Localizable.strings`
的 key 已随 Swift 调用点同步改（`"ZhiYao is working"` / `"Ask ZhiYao"` / `"Ask ZhiYao ${text}"`），
否则运行时取不到译文、只会回落英文 key。
保留 `DSH` 一词（引擎/协议名，如权限说明"Connects to DSH hosts"），只改品牌名 `DSH Go`。

> 图标是**临时占位**：主人将亲自提供正式图标与启动动画；本方案保留 `Assets.xcassets`
> 的替换入口（四个 `*.appiconset` 各一张 1024 PNG，替换即生效）。不为此停工。

## 1. 前置（macOS）

完整引擎不只靠"下个包"：native addon 由 Xcode 编，phone runner 要 Rust，
iSH guest 要 llvm/lld + meson/ninja。

| 组件 | 版本 / 要求 | 用途 |
| --- | --- | --- |
| macOS + Xcode | **26.6**（`/Applications/Xcode_26.6.app`） | 唯一能跑 Xcode 的地方 |
| Flutter | **3.47.7**（SHA256 `dd9da574…`） | 与 `app/ios/README.md`、上游 `ios-compile.yml` 一致 |
| Python | 3.11+ | `prepare-engine.sh` |
| Rust（rustup） | 按 `rust-toolchain.toml` 锁定 | `build-phone-self-runner.sh` 编 CoreDevice 库 |
| `brew install llvm lld` + meson 1.7.2 / ninja 1.11.1.4 | — | iSH guest（`DshGuest` / `DshGuestBridge`） |
| 网络（首次） | — | 下载固定 NodeMobile 24.22.1 + runtime 组合，`prepare-engine.sh` 自带 SHA256 校验 |

`zhiyao-build.sh` 会在第 2 步逐项检查上面这些，缺哪个直接报出该装什么，不会半路失败。

## 2. 一条命令

```sh
tooling/ios/zhiyao-build.sh
```

它按顺序做：

1. `check-brand.py` —— 静态品牌门禁（32 项；不过就不往下走）
2. 工具链前置检查（Xcode / Flutter / Rust / iSH 工具 / PlistBuddy / macOS）
3. `prepare-engine.sh` —— 固定 NodeMobile 24.22.1 + `runtime.zip` + native addon 源码（带 SHA256）
4. `build-guest-addon.sh iphoneos` —— 编 `DshGuest` / `DshGuestBridge`
   （**"可选 guest"是运行时可选，不是构建时可省**；`check-archive.sh` 硬性要求这两个
   framework 在包内，不编就直接失败）
5. `flutter pub get` → `flutter gen-l10n`
   —— 生成后若 `app/lib/l10n/gen` 有改动，说明入库的生成物与 ARB 不同步，**立即失败**
   并列出被改的文件（只改 ARB 不重生成，打出来的包里还是旧文案）
6. `check-archive.sh` —— `xcodebuild archive`（Release、no-codesign）+ 产物内部断言
   （引擎五个 framework、`dsh-phone-core` 身份串、Dart snapshot、`kernel_blob.bin` 禁入、
   NativeAssets 清单、dyld 依赖、框架外无散落 `.dylib/.so/.node`）
7. 收产物并**从 IPA 里把标识读回**：bundle id、默认显示名、`zh-Hans/InfoPlist.strings`、
   每个 `.appex` 的 id —— 这是真正交出去的那个文件，签名工具和 SideStore 只认它
8. 写 `archive-info.txt`（含 Xcode/Flutter/NodeMobile 版本与各 framework 体积，**仅记录**）

任意平台（含 Linux）可只跑门禁：`tooling/ios/zhiyao-build.sh --gate-only`。

## 2b. 手动 workflow

`.github/workflows/ios-unsigned.yml`：单 job、`workflow_dispatch` 手动触发、
`permissions: contents: read`、`timeout-minutes: 60`、`runs-on: macos-26`、
`DEVELOPER_DIR` 与 `FLUTTER_VERSION` 同上游锁定。

- **没有** `push` / `schedule` / `release` 触发，没有 matrix，没有 secrets，没有生产凭据
- 仓库 Actions 当前**关闭**（`GET /repos/…/actions/permissions` → `{"enabled": false}`，
  运行数 0）；文件存在不等于启用，也不会自动跑
- 构建逻辑全在 `tooling/ios/zhiyao-build.sh`，云端与本地跑同一条命令

**为什么 main 上也有这个文件**：GitHub 的 `workflow_dispatch` 要求默认分支存在同名
workflow，UI 才给得出 "Run workflow" 按钮。所以 main 单独放了一份（只这一个 yml，
不含任何业务代码），与被构建的候选分支逐字节一致，合成时不会冲突。被构建的代码
来自 `inputs.ref`，**不是 main**。

**ref 是硬校验**：必须是 40 位小写十六进制 commit SHA（分支名会在排队期间漂移，
产物就不可复现）；checkout 后还会 `git rev-parse HEAD` 比对，不一致直接失败。

**Flutter 身份校验**：用官方 `releases_macos.json` 里 3.47.7 的 framework revision
`abaf9c523780a608bd46686fd5e53740a07077f8` 校验解压后的 SDK（`git -C … rev-parse HEAD`）。
官方不提供 zip 的 sha256，早前写的 `FLUTTER_SHA256` 是臆造值，会让 `shasum -c` 必然失败，已删除。

**pipefail**：Build 步骤显式 `set -o pipefail`。原来 `if ! bash … | tee` 取的是 `tee`
的退出码，构建失败会被吞成成功，artifact 缺失却不报错。

**未启用、未 dispatch**，等主人批准（费用与 runner 可用性未核，见 §5）。

## 2c. 在 Linux 上先跑通非 Xcode 部分（E 实测配方）

裁决要求"不要用纯字符串检查替代编译"。以下是**已在 Linux 实跑过**的步骤，
D 侧可直接复用，用来在上 macOS 之前把 Dart 侧问题修干净，省构建轮次。

```bash
# 1) 装与上游锁定的 SDK（隔离目录，不动系统 /opt/flutter）
cd /opt/sdk
curl -sSL -O https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.7-stable.tar.xz
tar xf flutter_linux_3.47.7-stable.tar.xz
git -C flutter rev-parse HEAD    # 应为 abaf9c523780a608bd46686fd5e53740a07077f8

export PATH=/opt/sdk/flutter/bin:$PATH
export PUB_CACHE=/opt/pubcache   # 隔离包缓存，别污染 ~/.pub-cache
export CI=true                   # 关掉交互与遥测提示

# 2) 依赖与本地化
cd app && flutter pub get
flutter gen-l10n
git status --porcelain -- lib/l10n/gen   # 必须为空，否则提交生成结果

# 3) 真编译检查（这就是"实际编译记录"）
flutter analyze --no-fatal-infos

# 4) 跑测试要带字体，否则全部 loading 失败（不是代码问题）
apt-get install -y fonts-noto-cjk fonts-noto-cjk-extra
export DSH_TEST_FONT_DIR=/usr/share/fonts/opentype/noto
flutter test test/update/ --reporter compact
```

实测结果（`e9381c2`，即 D `c18a7d8` + E 修复的集成树）：
`pub get` 成功；`gen-l10n` 后 0 差异；`flutter analyze` → **No issues found**（14.9s）。

`DSH_TEST_FONT_DIR` 是 `test/support/test_fonts.dart` 读的环境变量，默认
`/usr/share/fonts/noto-cjk`。Debian/Ubuntu 的 `fonts-noto-cjk` 只装 Regular+Bold，
`NotoSansCJK-Light.ttc` 在 `fonts-noto-cjk-extra` 里且落在 `opentype/noto`，
所以直接指向那个目录，不要改测试代码。

## 3. 产物

```
build/zhiyao/
├── ZhiYao-unsigned.ipa          # 未签名 IPA（大小见下）
├── ZhiYao-unsigned.ipa.sha256   # shasum -a 256
├── archive-info.txt             # 时间/主机/Xcode/Flutter/NodeMobile/大小构成/sha
├── brand-gate.json              # 32 项品牌一致性结果
└── runner-tmp/Runner.xcarchive  # 中间归档（可删）
```

**体积不设门槛**：包内是完整运行时（NodeMobile + `runtime.zip` + 五个引擎 framework +
可选 guest），本来就不小。主人提供的原版 IPA 约 **137MB**，仅作量级参考。
`archive-info.txt` 记录各部分体积供比对，但**没有任何"必须小于 N MB"的断言** ——
不会为了数字好看去裁引擎。`build/` 已在 `.gitignore`，产物不入库。

**未签名**：LiveContainer / SideStore / AltStore 或 Xcode 仍需按各自证书重签后再装；
真机核心流程（启动 / 模型对话 / 工具 / 伙伴入口）需在真机实测，不能以模拟器等同真机。

## 4. 签名与 App Group 的现实约束

`app/ios/README.md` 已给出口径，这里重申并具体到知遥：

- 免费 Apple 账号（Personal Team）每次签名 7 天、最多 3 台设备、不能用推送。
- **App Group** 在免费账号能否注册未实测。若不能：主 app 仍可运行，`ShareExtension`
  （分享入口）与跨扩展共享会不可用 —— 这属"能力降级"，不是"编译失败"。按任务书
  "不能用破坏扩展能力换取编译通过"，本方案**保留** ShareExtension 与三份 entitlements，
  是否在免费签名下去掉分享入口由主人按实际签名结果决定，不在此擅自裁剪。
- 若 Bundle ID 被占用：三处要一起改（`PRODUCT_BUNDLE_IDENTIFIER`、entitlements 的
  App Group、`ShareInbox.swift` 的 `group`）；`check-brand.py` 会兜住。

## 4b. 可审核：文案替换的完整台账

`tooling/ios/_apply-brand-strings.py` 是**一次性**替换脚本，保留在库内是为审计：
它把 46 处替换逐条写成 `(文件, 原文, 新文, 期望次数)`，任何一处没按预期命中就整体
不写入并报错。复核时不必读 diff 猜意图，直接看这张表即可。它**不参与构建**，也不被
`zhiyao-build.sh` 调用。

## 5. 不擅自做 / 未验证

- 不启用仓库 Actions、不云构建、不付费外呼（任务书硬约束）。
- **实际费用与 runner 可用性未核**：macOS runner 按 10× 倍率计费，单次预计 15–25 分钟
  （含 Rust 与 iSH 首次编译，冷缓存下可能更久），需主人自行核对免费额度或接受计费。
- **已实测（Linux，真实 SDK 3.47.7 / Dart 3.13.5）**：`pub get`、`gen-l10n`
  （提交后 0 差异）、`flutter analyze` → No issues found、`check-brand.py` 32/32。
- **未实测**：Xcode 编译 / `actool` / `xcodebuild archive` / 代码签名 / IPA 产出——
  Linux 没有 Xcode，这些只能在 macOS 上完成。`check-archive.sh` 的产物级断言
  （bundle id、显示名、zh-Hans、xcent）一次都没在 macOS 上跑过。
- 图标未经 `actool` 编译、`Assets.car` 与 `CFBundleIcons` 只在真实产物里成立。
- 显示名方案 B 的**运行时表现未验**：`zh-Hans` 覆盖是否按预期生效，只能在真机/模拟器上
  看桌面与分享面板的实际文字。
- Rust / iSH / meson 版本组合能否真编过：照上游 `ios-compile.yml` 抄的，未自测。
- 真机签名 / LiveContainer 导入 / 真机核心流程：`未验`，需 macOS + 设备。
