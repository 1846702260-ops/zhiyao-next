# 品牌与吉祥物素材

DSH Go 的源码以 AGPL-3.0 发布（见 [LICENSE](LICENSE)），但下面这些品牌和美术素材**不在 AGPL-3.0 授权范围内**。它们的版权归 ccch1mneyyy（DSH-TUI）所有，保留所有权利。

你可以为了构建、测试和运行本仓库而使用它们。如果你以修改版或衍生作品的身份再发布，请换成自己的名称和素材。

## 本仓（Dsh ZhiYao）的发行边界

本仓是二创发行方，按上面这条执行：**下面这些素材不进入本仓的发行包**，`app/pubspec.yaml` 已经不再列出它们，
因此 IPA/APK 里没有这些文件（源码文件仍保留在本仓，供构建上游原版、对照与权利人使用）：

| 不再分发的素材 | 原位置 | 替代 |
|---|---|---|
| Deepy 小鲸鱼宠物包 | `app/assets/pets/deepy-whale/` | `app/assets/pets/spark-3d/` 与 `app/assets/pets/spark/`（本仓自有，见下） |
| 鲸娘宠物包 | `app/assets/pets/whale-girl/` | 同上 |
| 小粉鱼宠物包 | `app/assets/pets/pink-fish/` | 同上 |
| 鲸娘求 Star 贴纸、满月贴纸 | `app/assets/star/star_whale.webp`、`star_month1.webp` | 代码绘制的星星插图（`app/lib/ui/star/star_prompt_dialog.dart`） |

宠物系统本身保留：内置本仓自有的中性宠物「小星」像素版（`app/assets/pets/spark/`，
`app/tool/make_spark_pet.py` 程序绘制）和 3D 版（`app/assets/pets/spark-3d/`，
`app/tool/make_spark_3d_pet.py` 原创三维隐式曲面、光照及逐帧渲染），无上游图形，随源码以 AGPL-3.0 发布。
公开源码只含主人默认宠物的两个文本占位 (`app/assets/owner/default-pet.zip`、`app/assets/owner/default-pet-3d.zip`)，不含任何主人私有素材；个人发行可在签名前以本人授权 ZIP 注入。原生安装只在同 ID 不存在时发生，保留原许可、现有用户选择与禁用；默认依次选择主人私有 3D 包、原版包；缺包/无效再用 3D 小星。
用户也仍然可以导入自己的宠物包；原作署名、上游链接与许可声明全部保留在 App 内与 README。

### 仍随包分发、但不在 AGPL 内的内容（记录在案）

| 项 | 位置 | 现状与理由 |
|---|---|---|
| DeepSeek 官方鲸尾图标及其二创（聊天等待指示） | `app/assets/whale/` | 非 AGPL-3.0。保留用于指示「本应用连接的是 DeepSeek 服务」的指名性使用；替换等于重做聊天指示动画，本轮按最小处理未动。**待权利人/主人裁示是否替换。** |
| 启动动画里的上游字标 `DSH Go` | `app/lib/state/app_info.dart` 的 `launchWordmark`（代码绘制，非图片素材） | 按 #7619866717 / #7624127225「暂不更换动画」保留，属于原作品牌展示。它不是图片素材，但同样不因暂缓更换而视为已获授权。**待裁示。** |
| 主图标（iOS 桌面/设置/通知用的默认图标） | `app/ios/Runner/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png` | **已替换**：1.8.2-EC0.1 起用本项目自制的正式主图标（主人提供原图，只做等比与格式转换，未改构图）。版权归本项目，随源码以 AGPL-3.0 发布。 |
| 备用图标（Night / Frost / Ink）与启动图标 | `AppIcon{Night,Frost,Ink}.appiconset/`、`LaunchIcon*.imageset/`、`LaunchImage.imageset/`；Android `app/android/app/src/main/res/mipmap-*/`、鸿蒙 `app/ohos/**/media/` | 仍是上游 DSH Go 的品牌图形，本轮按「只换主图标、不扩展变体」未替换；本仓只发 iOS 包，Android/鸿蒙图标不在发行范围内。 |

`app/assets/companion/` 是伙伴小屋的 Live2D **运行时**（HTML/JS/CSS），不是角色模型；模型仍按下面的约定
单独下载，不随包分发。

| 素材 | 位置 | 来源 |
|---|---|---|
| DSH Go 品牌标识（鱼尾与气泡） | `app/assets/brand/`；由它生成的 `app/lib/ui/shell/brand_glyph.g.dart`、启动图标 `app/android/app/src/main/res/mipmap-*/`、`drawable/ic_launcher_*`，鸿蒙的 `app/ohos/AppScope/resources/base/media/`、`app/ohos/entry/src/main/resources/base/media/`（`tooling/ohos/make-launcher-icons.py`） | DSH Go 自己的品牌图形 |
| Deepy 小鲸鱼（像素鲸鱼桌宠） | 源文件 `app/tool/pet_src/deepy-whale/`；宠物包 `app/assets/pets/deepy-whale/` | DSH-TUI 的吉祥物。源文件按 [Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) 的主题包格式制作，只沿用了它的格式 |
| 小粉鱼（半身桌宠） | 原图与构建脚本 `app/tool/pet_src/pink-fish/`；宠物包 `app/assets/pets/pink-fish/` | ccch1mneyyy 用 AI 生成的原创形象；动画帧由 GPT 生图在原图上逐帧绘制 |
| 鲸娘（像素鲸鱼娘表情） | 源文件 `app/tool/pet_src/whale-girl/`（`index.html` 是 https://dshtui.com/pets/whale-girl-emoji/ 原页面，里面有事件对应关系和逐帧时长）；宠物包 `app/assets/pets/whale-girl/`；求 Star 弹窗的贴纸 `app/assets/star/star_whale.webp`、满月纪念贴纸 `app/assets/star/star_month1.webp` | DSH-TUI 的吉祥物，最初发布在 dshtui.com |

鲸鱼尾巴图形（`app/assets/whale/`，源文件 `app/tool/whale_src/`）：其中一个是 DeepSeek 的官方图标，版权和商标归 DeepSeek 所有，仅用于表明本应用连接的是 DeepSeek 服务；其余几张是基于它的二创。它们同样不在 AGPL-3.0 授权范围内。如果权利人提出要求，我们会替换。

这些鲸鱼形象是 DSH-TUI 自己的非官方形象，和 DeepSeek 没有关系，也不代表 DeepSeek。

go.chimneys.ai 首页（`site/home/`）由社区开发者 ClayGao233 / 采云师烧饼制作，网页本身的来源和使用条件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。其中的 `dist/assets/dsh-go.svg`（`app/assets/brand/tile.svg` 的副本）、`dist/assets/dsh-go-pop.svg`（由品牌图形改出的立体版）、`dist/assets/author/share.png`（`docs/assets/social-preview.png` 的副本）和功能展示图里的品牌图形、鲸娘形象同样适用本页的条件。

仓库首页 README 用到的展示素材 `docs/assets/`（首图、社交预览图、桌宠动图、社群二维码）同样适用本页的条件：可以随本仓库一起查看和转载介绍，不要用在你自己发布的产品上。

宠物包由 `app/tool/make_pet_pack.py` 从 `app/tool/pet_src/` 生成，品牌图形的代码由 `app/tool/make_brand_mark.py` 从 `app/assets/brand/` 生成。工具脚本本身和其他源码一样，以 AGPL-3.0 发布。

伙伴小屋的 Live2D 素材不在这个仓库和 APK 里：Cubism Core（Live2D 专有许可）、Cubism Web Framework（Live2D Open Software License）和角色模型都打成单独的素材包，用时才放进手机，见 [docs/design/companion.md](docs/design/companion.md)。模型的作者和授权写在素材包的 `character.json` 里，App 菜单底部原样显示。

第三方的代码、字体、图标和运行时组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 端上语音模型

语音通话的判停模型放在 `app/android/app/src/main/assets/speech/`，随 APK 打包，按各自的许可证使用，不受上面的品牌素材限制。
要重新下载并校验，运行 `python3 app/tool/fetch_speech_models.py`。

| 文件 / 版本 | 固定来源 | SHA256 | 许可 |
|---|---|---|---|
| `silero_vad.onnx` / Silero VAD v6.2 | [snakers4/silero-vad, be95df9](https://raw.githubusercontent.com/snakers4/silero-vad/be95df9152c0d7618fa1edfeb296fc3dae32376f/src/silero_vad/data/silero_vad.onnx) | `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3` | MIT；同目录 `silero-LICENSE.txt` |
| `smart-turn-v3.2-cpu.onnx` / smart-turn v3.2 int8 | [pipecat-ai/smart-turn-v3, f766f81](https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx) | `2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f` | BSD-2-Clause；同目录 `smart-turn-LICENSE.txt` |

前端按 [smart-turn 的官方推理示例](https://github.com/pipecat-ai/smart-turn/blob/main/inference.py)
使用 Whisper 8 秒特征，含补齐后的波形标准化 `do_normalize=True`。
Android / JVM 的 ONNX Runtime 均固定 1.27.0（MIT）。
