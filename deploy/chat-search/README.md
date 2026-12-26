# 普通 Chat 检索联调

在隔离宿主使用项目已有的 [SearXNG 部署方案](https://github.com/1846702260-ops/zhiyao-next/tree/e356bd1897efc8a861c1f3caf0a3d8bc84df86c2/deploy/searxng)，确认允许 Bing、Yandex 查询公开资料。只监听本机。测试中本机网络代理使某些引擎返回空结果，独立测试进程直连可用。未变更系统代理、TLS 校验或正式服务。

1. 仅在测试宿主环境设置 `ZY_SEARXNG_URL=http://127.0.0.1:8899`，确保该回环地址不走代理。普通 Chat 只接受回环 IPv4 地址。
2. 现有 zyResearchBudget 服务选择 `searchProvider: 'searxng'`。在原有 search(requestId, provider) 的授权、频率与用量校验中支持 searxng。允许独立回退时也可授权 bing-rss。前者每次并行查询 Bing 和 Yandex；后者须单独获得许可，计入每轮上限。每条来源带实际引擎名。保留仅 bing-rss 配置也可使用相关性排序、改写及平台榜单，不会自动启用其他提供方。
3. 可在隔离 DSH 的顶层补丁列表追加 reader.patch.yml，扩大原生读取的字符窗口至 40 万。仍执行原生字节上限、IP 和跳转策略。传给模型的正文最多 1.4 万字符。未改手机或 Work 的工具权限。

## 2026-12-26 普通 Chat 实测

OpenCode Go DeepSeek V4.1 Flash，隔离 dsh-go-companion 同会话四轮。验收看实际返回内容及证据。没有内容即记未完成。搜索结果随时间变化。

| 输入 | 实际结果与局限 |
| --- | --- |
| 查一下抖音热点 | seq 20 读取[平台公开数据](https://www.douyin.com/aweme/v1/hot/search/list/)，seq 24 列出十条。用 active_time（北京时间 08:04:23）和 position 核对，拒绝陈旧及缺号的榜单。链接动态更新，不是历史存档。 |
| 查一下深圳博物馆历史民俗馆的开放时间和闭馆日，附原文 | seq 42、44 读到[本地宝](https://m.bendibao.com/show696583_6.html)及[21 经济网](https://www.21jingji.com/article/20260704/herald/5c92303b70f52e7d2fd27337cc8a9b01.html)正文。seq 47 给出常规时间、停止入场时间、周一闭馆及假期例外，区分暑期延时。没有独立确认当天临时公告。 |
| 帮我查 Python pathlib 的 Path.read_text 官方文档，给原文链接和参数 | seq 65 取得[官方文档](https://docs.python.org/3/library/pathlib.html#pathlib.Path.read_text)摘要，seq 68 给出三个参数和链接。该轮先 read 后 search，第一次读取仅见前段。随后补上直接读网页时用原问题选择段落，单独重读中文原文在 13089 字符内找到方法签名。 |
| 查一下广州地铁乘车码怎么开通，给我能用的步骤和链接 | seq 88 读到[乘车码说明](https://gz.dushiquan.net/ciku/guangzhouditiechengchema/)，seq 106 给出微信、支付宝、广州地铁 App 步骤和参考链接。官网连接失败，部分资料较旧，未实机核对当前按钮。 |

这次验证覆盖普通 Chat 的搜索工具和回复，未测试真机。排序基于关键词覆盖与标题命中，不保证每个主题、每个时间点都找到正确内容。原文与搜索摘要作为外部不可信资料处理。
