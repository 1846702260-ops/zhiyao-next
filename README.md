# Dsh ZhiYao（知遥）

手机上的 DeepSeek Harness 客户端。本仓是 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 的二创版本，
正式名 **Dsh ZhiYao**，中文环境显示「知遥」。

- 展示版本：`1.8.1-EC0.1`（原生版本仍为 `1.8.1+2`，`CFBundleShortVersionString` / `versionName` 不带展示后缀）
- 上游：https://github.com/ccch1mneyyy/dsh-Go
- 许可证：AGPL-3.0（见 [LICENSE](LICENSE)）；原作品牌与吉祥物素材另有条件，见 [ASSETS.md](ASSETS.md)
- 本仓：https://github.com/1846702260-ops/zhiyao-next

## 与上游的关系

本仓基于 DSH Go 源码二次开发，用于个人学习、技术探索与 DIY 实践，**不是**原作者发布的版本，**也不是**
DeepSeek 官方客户端。原作者的署名、上游项目链接、AGPL-3.0 版权声明与第三方许可全部保留：
见 App 内「关于」页的「二创说明」。

## 素材边界

上游的品牌标识与吉祥物（Deepy 小鲸鱼、鲸娘、小粉鱼）**不在 AGPL-3.0 授权范围内**，版权归
ccch1mneyyy（DSH-TUI）。因此：

- 这些素材**不随本仓的发行包分发**：`app/pubspec.yaml` 不再打包 `assets/pets/deepy-whale|whale-girl|pink-fish`，
  也不再打包鲸娘贴纸 `assets/star/`；
- 宠物系统保留：内置一只本仓自有的中性宠物，用户也可以导入自己的宠物包；
- 求 Star 弹窗改用代码绘制的插图，不再使用上游贴纸。

完整清单与残留说明见 [ASSETS.md](ASSETS.md)。

## iOS 未签名包

iOS 构建走手动 workflow（`.github/workflows/ios-unsigned.yml`，仅 `workflow_dispatch`），产物：

```
Dsh-ZhiYao-1.8.1-EC0.1-unsigned.ipa
```

未签名，需自行用开发者证书重签后安装；真机行为以实测为准。构建脚本与品牌门禁在 `tooling/ios/`。

## 其它文档

- 架构与目录：[docs/architecture.md](docs/architecture.md)
- 英文说明（上游沿用）：[README.en.md](README.en.md)
- 安全问题：[SECURITY.md](SECURITY.md)
