# Dsh ZhiYao（知遥）

手机上的 DeepSeek Harness 客户端。本仓是 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 的二创版本，
正式名 **Dsh ZhiYao**，中文环境显示「知遥」。

| | |
|---|---|
| 当前候选源码 | `2.1.0-EC0.20`（原生 `2.1.0+28`，`CFBundleShortVersionString` / `versionName` 不带展示后缀） |
| 上游正式版 | [DSH Go `v2.1.0`](https://github.com/ccch1mneyyy/dsh-Go/tree/v2.1.0)（`605d8742`） |
| 许可证 | AGPL-3.0（[LICENSE](LICENSE)）；原作品牌与吉祥物素材另有条件，见 [ASSETS.md](ASSETS.md) |
| 本仓 | https://github.com/1846702260-ops/zhiyao-next |
| iOS 发行 | 私有仓 [zhiyao-next-releases](https://github.com/1846702260-ops/zhiyao-next-releases/releases) |

## 用途与范围

本仓用于个人学习、技术探索与 DIY 实践：在上游 DSH Go 的基础上做定制化改造（品牌、界面、
中文文案、构建链），并自行出 iOS 未签名包。

**这不是原作者发布的版本，也不是 DeepSeek 官方客户端。** 原作者的署名、上游项目链接、
AGPL-3.0 版权声明与第三方许可全部保留：见 App 内「关于 → 二创说明」与「官方渠道」页
（后者只列原作官方渠道，本仓源码与发行不冒充官方）。

## 下载 iOS 包

发行包放在**私有**仓的 Releases，需要 GitHub 登录且对该仓有权限：

- 发行仓：https://github.com/1846702260-ops/zhiyao-next-releases
- 当前已发行资产：`Dsh-ZhiYao-EC0.19-B27-unsigned.ipa` + 同名 `.ipa.sha256`。B28 为待发行联合候选（以实际 Releases 为准）；**不再上传 ZIP**。CI 外层归档留在构建/极空间流程，不作为 Release 资产；历史 Release 资产保留、不重打包，仅展示标题简化。
- 展示标题与命名：`Dsh ZhiYao EC<二创版本> · B<内部构建号>`，测试包标“（测试包）”，非预发行保留“（未签名 IPA）”。新 IPA 命名 `Dsh-ZhiYao-EC<二创版本>-B<Build>-unsigned.ipa` + 同名 `.ipa.sha256`；上游版本写入更新日志/归档信息。历史：`1.9.0-EC0.5` B6 为最后一版正式发行，`1.9.0-EC0.8` B9 为已验收候选，EC0.11 B12/B13、EC0.12 B14/B15、EC0.13 B16 与 EC0.14 B17 均为测试包；B18 因 bridge 打包清单缺少 `lib/zy-life/*.js` 已撤回；B19 为联合真机候选，B20 在 B19 上加 Codex 5 个五页 UI 提交；B21 在 B20 上加 Codex UI 后续提交（底栏拖动预览、聊天＋相册/文件/通话面板、抽屉状态灯与骨架屏等）；B22 为 EC0.15 浏览器候选（B21 + Codex 浏览器/自主调度候选 `9bf0d138`，见下）；B23 为 EC0.16 统一测试包（统一 rc.4 引擎 + Chat 主控/原生 Work 回执候选 `5d2126e3b`，未真机验收，见下）；B24 为 EC0.16 统一收口候选（A 统一候选 `ddf17f29`，合入 C 浏览器收口、D Goals/Chat 收口、E MemOS 同版补丁与后台管理，未真机验收，见下）；B25 为 EC0.17 身份/人格与 Chat 收口候选（A1/A 独立签核 `d4b3cc8e`，已有真机反馈、尚非整体验收通过，见下）；B26 为 EC0.18 真机反馈修复测试包（已有真机反馈，见下）；B27 为 EC0.19 真机反馈收口测试包；B28 为 EC0.20 新一轮联合候选（主Chat真实交付、双视口、目标与调度、自由交互空间及C侧五页 UI）。
- 形态：**未签名** IPA。安装前需自行用开发者证书重签（Sideloadly / Xcode / TrollStore 等），
  签名证书与描述文件不进仓库、也不随包提供
- 校验：下载后用 `.sha256` 比对，或 `shasum -a 256 Dsh-ZhiYao-*.ipa`

构建产物同时会作为该次 Actions run 的 artifact 保留一段时间；持久下载以 Release 为准，
不发版覆盖旧资产。

## 源码与版本对应

版本规则：展示版本 = `上游正式版本-EC二创版本`，原生数字字段只写上游正式版本与构建号。
每个发行版在发行说明里写明对应源码 commit。

| 发行版本 | 源码 |
|---|---|
| `Dsh ZhiYao EC0.20 · B28（联合测试候选）` | 分支 `release/b28-ec020`：固定功能候选 `9291311b`（集合 A 主控与真实成果交付、A1目标调度、A2空间、C已完成UI；待正式构建/主人真机验证） |
| `Dsh ZhiYao EC0.19 · B27（真机反馈修复，待主人验证）` | 分支 `release/b27-ec019`：固定功能候选 `49443fbc`（原生Chat主控/公开检索、增长与目标、九层记忆与精准遗忘、重连/历史/审批、按需能力手册、浏览器关闭语义；版本注册仍只改五个版本文件） |
| `Dsh ZhiYao EC0.18 · B26（真机反馈修复候选，待主人最终验证）` | 分支 `release/b26-ec018`：固定功能候选 `d8b59ff0`（主聊天唯一绑定、动态/点子/目标独立后台路由、目标真实回读、宠物/审批、同步与外观修复；版本注册仅改版本/发行元数据） |
| `Dsh ZhiYao EC0.17 · B25（身份/人格与 Chat 收口候选，已有真机反馈，尚非整体验收通过）` | 分支 `release/b25-ec017`：固定功能候选 `d4b3cc8e`（A1/A 独立签核；SOUL/MEMORY 主人身份与抽屉、原生六层 MemOS、Chat 等待/工具/停止与原生选字；版本注册提交仅改版本/发行元数据） |
| `Dsh ZhiYao EC0.16 · B24（统一收口候选，未真机验收）` | 分支 `release/b24-ec016`：固定候选 `ddf17f29`（A 统一候选；含 C 浏览器收口、D Goals/Chat 收口、E MemOS 同版补丁与后台管理） |
| `Dsh ZhiYao EC0.16 · B23（统一测试包，未真机验收）` | 分支 `cand/ec016-unified-b23`：固定候选 `01f910f7`（统一 rc.4 引擎，Chat 主控/原生 Work 回执与浏览器、动态/点子/目标；未合 C 后续 UI） |
| `Dsh ZhiYao EC0.15 · B22（浏览器候选，未真机验收）` | 分支 `cand/ec015-browser-b22`：B21 `fa270df90` + Codex `codex/muse-browser@9bf0d138`（受控 Chromium/noVNC 观看、接管/交还/停止，模型计划绑定原生 Work 与浏览器工具/证据，Chat 原生 Work 派活） |
| `Dsh ZhiYao EC0.14 · B21（联合真机候选，未真机验收）` | 分支 `cand/ec014-ui-b21`：B20 `cbcdef773` + Codex `codex/bottom-slide@a115f3bea`（五页/抽屉/聊天 UI 后续提交，仅 `app/`，新增 `photo_manager`） |
| `Dsh ZhiYao EC0.14 · B20（联合真机候选，未真机验收）` | 分支 `cand/ec014-ui-b20`：B19 联合候选 `ffc03d08f` + Codex 五页 UI 5 提交 `7da5a9dd0`（五页安全区/宠物、聊天与工作统一顶栏、左抽屉移除伙伴小屋入口、底栏与输入框下移、聊天渐变玻璃与悬浮底栏） |
| `Dsh ZhiYao EC0.14 · B19（联合真机候选，未真机验收）` | 分支 `cand/ec014-growth-joint`：E EC0.14 UI @ `a7618b4d` + D 自主成长 `e356bd18` + bridge package 补 `lib/zy-life/*.js`；三页接 zy-life 真实接口、空态按服务状态显示 |
| `Dsh ZhiYao EC0.14 · B17（体验候选，未真机验收）` | 分支 `e/ec014-ui-wip` @ `8c98c4c72`（五页导航/双主题/宠物迁移/长会话分页与恢复，合入 D `12ad487dc`；旧壳测试 86 项未修、真机公网未验） |
| `Dsh ZhiYao EC0.13 · B16（测试包，未真机验收）` | 分支 `e/ec013-integration`（在 B15 上集成 zy-control-v1 Chat 控制链、任务状态与独立 Work/标准 Work peer 隔离修复） |
| `Dsh ZhiYao EC0.12 · B14（测试包，未真机验收）` | 分支 `e/zy-core-ec012` @ `bf3c8f70f`（Build13 固定基线 + D 统一人格/Work 独立选模/Full 核心保护；唯一 MemOS） |
| `Dsh ZhiYao EC0.12 · B15（测试包，未真机验收）` | 分支 `e/ec012-ux`（在 B14 上集成任务卡状态刷新、裸 ID 移除、流式反馈、Chat 状态追问、主人关系提示与 Chat 预设探测复用，以及 Work 会话来源标识/来源筛选/回到原聊天） |
| `Dsh ZhiYao EC0.11 · B13（测试包，固定出包基线）` | 分支 `e/zy-core-b03-build13` @ `ca44a734`（Chat 接 DSH 会话底座、独立选模不写 Host 默认、muse-tasks 桥、正式陈知遥人格、唯一 MemOS；已替代 B12） |
| `Dsh ZhiYao EC0.11 · B12（测试包，已被 B13 替代）` | 分支 `e/zy-core-b03-merge` @ `fed29277d`（Chat 接 DSH 会话底座、自然语言交办确认；历史保留） |
| `Dsh ZhiYao EC0.9 · B10（测试包，未正式发行）` | 分支 `e/ec09-upstream`（整合上游 `v2.1.0` 固定提交 `605d8742` + EC0.8 全部二创成果：Cloudflare 云主机、Chat 独立选模、输入框修复、三页/宠物/品牌） |
| `Dsh ZhiYao EC0.8 · B9（测试包，已验收候选，未正式发行）` | `e/ec08-cloud-client` @ `0ee34063`（Cloudflare 自有云主机客户端、Chat 独立选模、输入框对齐） |
| `Dsh ZhiYao EC0.6 · B7（未签名 IPA，验收候选，未正式发行）` | 分支 `release/ec0.6` @ 源码 `66953bbc` + 版本收口（聊天/工作草稿隔离、仅显式发送、顶栏避让/一按回底/长回复首行/独立聊天；不合上游 v1.9.1/v1.9.2） |
| `Dsh ZhiYao EC0.5 · B6（未签名 IPA，最后一版正式发行）` | 分支 `release/ec0.5`（整合上游 `v1.9.0` + EC0.4 的 UI/隐私定制 + 本轮真机反馈修正与定向回归） |
| `Dsh ZhiYao EC0.4 · B5（未签名 IPA）` | 分支 `d/ec04-ui` @ `daaee8b`（三页 UI、镜像抽屉、快捷栏、上游 1.8.2 整合） |
| `Dsh ZhiYao EC0.3 · B4（未签名 IPA）` | 分支 `release/ec0.3`（账号/设备授权、长按保存、记忆卡复制、共享记忆 + 三页导航、镜像抽屉、快捷栏） |
| `Dsh ZhiYao EC0.2 · B3（未签名 IPA）` | 分支 `release/ec0.2` @ `efb455fb`（私有账号、已授权主机的共享记忆） |
| `Dsh ZhiYao EC0.1 · B2（未签名 IPA）` | 分支 `e/integration-182`（整合上游 `v1.8.2` + EC0.1 品牌整改）；已发包装配于 `b76eb9f3a` |
| `1.8.1-EC0.1`（源码候选，未出包） | `e/ec01-brand` @ `c4355e7` |
| `1.8.1`（首个可装包） | `main` @ `9b0ac08` |

默认分支 `main` 目前只保留上游基线快照与手动构建入口，不含 EC 线的业务改动；
`1.9.0-EC0.6` 的候选源码在上表的 `release/ec0.6` 分支，最后一版正式发行为 `release/ec0.5`。发行源码若尚未合并回 `main`，
上表的分支与 commit 为准。

## 与上游的差异（摘要）

- 品牌：正式名 Dsh ZhiYao、中文「知遥」；上游品牌图形与吉祥物不随包分发（见下）
- 素材：`assets/pets/deepy-whale|whale-girl|pink-fish` 与鲸娘贴纸 `assets/star/` 不打包；
  内置两套本仓自有宠物 `spark-3d`（原创立体小星，公开默认/私有包缺失时的回退）及 `spark`（原像素小星），
  宠物系统与用户自建宠物包导入保留
- 图标：使用本仓自制主图标，保留上游的四套图标切换机制
- 求 Star 弹窗：代码绘制插图，不用上游贴纸；星标验证仍只认上游 stargazers，入口跳上游项目页
- 隐私：不默认上传个人内容与遥测；自动接待、串门记忆等对外分享按用户明确选择开启

完整清单与残留说明见 [ASSETS.md](ASSETS.md)。

## 构建

iOS（未签名，需 macOS + Xcode；先切到对应发行的源码分支，例如 `git checkout release/ec0.5`）：

默认 Android 运行时使用 DSH `0.3.0-rc.4` 和 Node.js `24.22.3`。版本入口在 `runtime/build-runtime.sh`，npm 依赖固定在 `runtime/locks/`。

```bash
# 本地：先装 Flutter 3.x，再
bash tooling/ios/zhiyao-build.sh          # 产物 build/zhiyao/Dsh-ZhiYao-EC<二创版本>-B<Build>-unsigned.ipa
python3 tooling/ios/check-brand.py        # 品牌/素材/命名门禁
```

云端：`.github/workflows/ios-unsigned.yml`，仅 `workflow_dispatch`，`macos-26` 单 job。
构建前会校验引擎与 SDK 版本、跑品牌门禁，产物含 `.sha256` 与 `archive-info.txt`。

Android 与上游一致（`docs/release.md`）；本仓不发布 Android 包。

## 其它文档

- 架构与目录：[docs/architecture.md](docs/architecture.md)
- 英文说明（上游沿用）：[README.en.md](README.en.md)
- 安全问题：[SECURITY.md](SECURITY.md)
