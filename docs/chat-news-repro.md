# 普通 Chat 新闻与热榜复现记录（#1）

基线为开工时远端 e/ec014-ui-wip 的 a7618b4d1b95b8a2a60dec4dcccd7ccec951f583。以下时间均为北京时间。使用临时 HOME、独立端口、隔离 controlOverlay 和两个空白 dsh-go-companion 会话，OpenCode Go DeepSeek V4.1 Flash，宿主 searchProvider 为 bing-rss，网页读取为原生 http。通过 session/prompt 发送原句，以 session/events 查看同一会话的 tool/call、tool/result、assistant/message。没有委派 Work。实时数据会变化，复测以证据是否对应为准。

## 1. 公开新闻 · 2026-12-26 07:49:37

输入「请搜一条中新网近期新闻，给出原文链接和发布日期。」

修改前，同一输入三次搜索均返回 unavailable，随后从 RSS 得到时间，未读取报道原文。隔离宿主对 cn.bing.com 的读取曾遇跨域跳转。现在只在原重试次数内换用固定的 www.bing.com，不跟随响应指定的跳转。

修改后 seq 18 的 zy_read search 查询「中新网新闻」。seq 19 返回 engine=bing-rss-public、endpoint=www.bing.com、kind=ok。通用结果不相关，实际报道来自[中新网即时新闻](https://www.chinanews.com.cn/rss/scroll-news.xml)，使用原生阅读核对原文的 newsdate 字段。seq 23 再次调用 zy_read read，seq 24 返回 ok。原文直接 GET 另验 HTTP 200。seq 27 回复包含以下内容。

- [山西新绛化工厂爆炸后续处置推进 人员安置、房屋排查同步开展](https://www.chinanews.com.cn/sh/2026/12-26/10755118.shtml)
- 发布日期为 2026 年 12 月 26 日。RSS 时间不作发布日期，原文缺失或冲突时应写未知。

## 2. 抖音实时榜 · 2026-12-26 07:49:40

输入「现在抖音实时热榜前三名是什么？请查一下，附榜单链接和时间。」

seq 17、20、30 调用 zy_read search，分别查询「抖音热点榜」「抖音热榜实时」「抖音热榜前三」。seq 19、21、31 返回 engine=bing-rss-public、endpoint=www.bing.com、kind=ok。通用搜索有结果，但 boards 中抖音均为 kind=no_results、verified=false。seq 25 单独 read [抖音热榜页](https://www.douyin.com/hot)，seq 26 仍为 no_results。seq 34 明确说明本次未查到榜单数据，附页面链接，未列前三名。记录时间仅指测试完成时间。

## 范围与验证

- 只验证了隔离宿主普通 Chat，未改 UI、生产设置或部署。今日头条实时榜解析使用模拟数据单测，未作手机端验收。抖音页面无可读结构化榜单时不推断名次。最终表述由模型根据回执生成。
- `node --test runtime/tests/{chat-search,muse-control,muse-check,muse-progress,muse-tasks-bridge}.test.mjs` 共 44 项通过。补丁测试 40 项中跳过 1 项，其余通过。
- 本机已安装的 DSH 前缀下，全量 Node 测试未通过。单独从基线导出 runtime 复测，同样出现取消时序、文件锁 EFBIG、手机会话重放和两项屏幕历史准备失败。未逐项归因其余失败。
